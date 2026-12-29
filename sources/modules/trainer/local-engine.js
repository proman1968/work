/**
 * Встроенный нейросетевой движок локальных моделей `/MODELS/Local/*` (`localStreamChat`).
 *
 * Запускает реальный инференс по скачанным весам `.safetensors` через постоянный PyTorch-воркер
 * (`worker/local_infer_worker.py`, zero-copy `mmap` + `KV-Cache`) и токенизатор `@huggingface/transformers`.
 * Для компактных моделей автоматически формирует лаконичный системный промпт (и при вопросах по учёту/структуре
 * подмешивает точные факты из живой БД `work.db`), обеспечивая мгновенный отклик без внешних серверов.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { dataStore } from '../../data/api.js';
import { classesOfType } from '../../data/classes.js';
import { roleMetaNameSync } from '../../server/class/scaffold.js';
import { classSchema } from '../../data/schema.js';
import { trialBalance } from '../../data/reports.js';
import { ensureHalogenBackendRunning, recordHalogenSessionHandle, stopHalogenBackend } from './halogen.js';
import { inspectWeightsDirectorySync, modelWeightsDir, resolveModelWeightsDirSync, localRuntimeSearchDirs, localRootDir, localRuntimeDir } from './paths.js';
import { loadTrainerNetworkSettings, createNetworkFetch } from './downloader.js';

const money = v => Number(v || 0).toLocaleString('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const _tokenizerCache = new Map();
let _workerProc = null;
let _workerReady = false;
const _pendingRequests = new Map();

export const LOCAL_IDLE_TIMEOUT_MS = Number(process.env.WORK_LOCAL_AI_IDLE_MS) || (30 * 60 * 1000);
let _lastActivityAt = 0;
let _idleTimer = null;

function isHaloHighMemHost(totalRamGb, rootDir = process.cwd()) {
    const ram = Number(totalRamGb) || (os.totalmem() / (1024 ** 3));
    if (ram >= 120)
        return true;
    // На Windows Strix Halo UMA (например, 160 ГБ GPU + 32 ГБ ОС) os.totalmem() видит только CPU-часть (31.7 ГБ).
    // Если процессор Ryzen AI Max / Strix Halo или на диске развёрнута Flash-модель (>40 ГБ) — не выгружаем основную модель.
    try {
        const cpuModel = String(os.cpus()?.[0]?.model || '');
        if (/Ryzen\s+AI\s+Max|Strix\s+Halo/i.test(cpuModel))
            return true;
        const { hasFlash } = detectInstalledHotModelsForWarmup(rootDir);
        if (hasFlash)
            return true;
    }
    catch { /* ignore */ }
    return false;
}

export function touchLocalEngineActivity(totalRamGb) {
    _lastActivityAt = Date.now();
    if (_idleTimer) {
        clearTimeout(_idleTimer);
        _idleTimer = null;
    }
    if (!isHaloHighMemHost(totalRamGb)) {
        _idleTimer = setTimeout(() => {
            _idleTimer = null;
            if (_pendingRequests.size === 0) {
                releaseLocalEngineMemory();
            }
        }, LOCAL_IDLE_TIMEOUT_MS);
        _idleTimer.unref?.();
    }
}

export function getLocalEngineStatus({ totalRamGb, halogenOnline = false } = {}) {
    const highMem = isHaloHighMemHost(totalRamGb);
    const workerAlive = Boolean(_workerProc && !_workerProc.killed);
    const running = workerAlive || Boolean(halogenOnline);
    const idleTimeoutMin = Math.round(LOCAL_IDLE_TIMEOUT_MS / 60000);
    return {
        running,
        workerAlive,
        halogenOnline: Boolean(halogenOnline),
        mode: highMem ? 'always-on' : 'on-demand',
        modeLabel: highMem
            ? (running ? 'В памяти постоянно (Halo 128–192 ГБ, автовыгрузка диффузии по простою 10 мин)' : 'Готов к запуску (Halo 128–192 ГБ)')
            : (running ? `В памяти (автовыгрузка через ${idleTimeoutMin} мин простоя)` : `Автозапуск по запросу (выгрузка через ${idleTimeoutMin} мин)`),
        idleTimeoutMin: highMem ? 0 : idleTimeoutMin,
        lastActivityAt: _lastActivityAt,
    };
}

export function releaseLocalEngineMemory() {
    if (_idleTimer) {
        clearTimeout(_idleTimer);
        _idleTimer = null;
    }
    closeInferWorker();
    _tokenizerCache.clear();
    let haloStopped = false;
    try {
        const res = stopHalogenBackend();
        haloStopped = Boolean(res?.stopped);
    }
    catch { /* ignore */ }
    return {
        ok: true,
        released: true,
        haloStopped,
    };
}

function resolveWeightsDir(ai, rootDir = process.cwd()) {
    const modelId = String(ai?.id || ai?.label || ai?.model || 'Local-Model').split('/').pop();
    const configured = ai?.weightsDir || ai?.DATA?.weightsDir || '';
    return resolveModelWeightsDirSync(rootDir, modelId, configured);
}

function hasSafetensorsAndTokenizer(weightsDir) {
    if (!fs.existsSync(weightsDir))
        return false;
    try {
        const files = fs.readdirSync(weightsDir);
        const hasTokenizer = files.includes('tokenizer.json');
        const hasConfig = files.includes('config.json');
        const hasWeights = files.some(f => f.endsWith('.safetensors') && !f.endsWith('.part'));
        return hasTokenizer && hasConfig && hasWeights;
    }
    catch {
        return false;
    }
}

async function getTokenizer(weightsDir) {
    if (_tokenizerCache.has(weightsDir))
        return _tokenizerCache.get(weightsDir);
    const { PreTrainedTokenizer } = await import('@huggingface/transformers');
    const tjPath = path.join(weightsDir, 'tokenizer.json');
    const tj = JSON.parse(fs.readFileSync(tjPath, 'utf-8'));
    const tok = new PreTrainedTokenizer(tj, {
        eos_token: '<|im_end|>',
        bos_token: '<|endoftext|>',
    });
    _tokenizerCache.set(weightsDir, tok);
    return tok;
}

function runtimeRoot(rootDir = process.cwd()) {
    return path.resolve(localRuntimeDir(rootDir));
}

function runtimeVenvPython(rootDir = process.cwd()) {
    const rt = runtimeRoot(rootDir);
    return os.platform() === 'win32'
        ? path.join(rt, 'venv', 'Scripts', 'python.exe')
        : path.join(rt, 'venv', 'bin', 'python');
}

function isValidRuntimeVenv(rootDir = process.cwd()) {
    const rt = runtimeRoot(rootDir);
    const venvDir = path.join(rt, 'venv');
    const venvPy = runtimeVenvPython(rootDir);
    return fs.existsSync(venvPy) && fs.existsSync(path.join(venvDir, 'pyvenv.cfg'));
}

function venvPythonCandidates(rootDir = process.cwd()) {
    const sub = os.platform() === 'win32' ? path.join('venv', 'Scripts', 'python.exe') : path.join('venv', 'bin', 'python');
    const rtVenvs = localRuntimeSearchDirs(rootDir).map(d => path.join(d, sub));
    const rel = os.platform() === 'win32'
        ? ['.venv/Scripts/python.exe', 'venv/Scripts/python.exe', 'MODELS/Local/.venv/Scripts/python.exe', 'MODULES/Модели/Local/.venv/Scripts/python.exe']
        : ['.venv/bin/python', 'venv/bin/python', 'MODELS/Local/.venv/bin/python', 'MODULES/Модели/Local/.venv/bin/python'];
    return [...new Set([runtimeVenvPython(rootDir), ...rtVenvs, ...rel.map(r => path.resolve(rootDir, r))])];
}

function execText(cmd, args = [], timeoutMs = 4000) {
    return new Promise(resolve => {
        let out = '';
        let done = false;
        const finish = (ok) => {
            if (!done) {
                done = true;
                resolve(ok ? out : '');
            }
        };
        try {
            const p = spawn(cmd, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
            const t = setTimeout(() => { p.kill(); finish(false); }, timeoutMs);
            p.stdout.on('data', d => { out += String(d); });
            p.on('error', () => { clearTimeout(t); finish(false); });
            p.on('close', code => { clearTimeout(t); finish(code === 0); });
        }
        catch {
            finish(false);
        }
    });
}

/** Известные расположения python.exe вне PATH (установщики Python, реестр Windows, uv, conda). */
async function knownPythonPaths(rootDir = process.cwd()) {
    const out = [];
    const rt = runtimeRoot(rootDir);
    if (os.platform() !== 'win32') {
        const candidates = [
            path.join(rt, 'python', 'bin', 'python3'),
            path.join(rt, 'python', 'bin', 'python'),
            '/usr/bin/python3',
            '/usr/local/bin/python3',
        ];
        return candidates.filter(p => fs.existsSync(p));
    }

    const pushIf = p => {
        if (p && fs.existsSync(p) && !/\\WindowsApps\\/i.test(p))
            out.push(p);
    };
    const scanDir = (base, pattern) => {
        if (!base)
            return;
        try {
            for (const dir of fs.readdirSync(base)) {
                if (pattern.test(dir)) {
                    pushIf(path.join(base, dir, 'python.exe'));
                    pushIf(path.join(base, dir, 'bin', 'python.exe'));
                }
            }
        }
        catch { /* нет папки */ }
    };

    // 1. Внутренний #runtime/python (если ставился без venv)
    scanDir(path.join(rt, 'python'), /.*/);
    pushIf(path.join(rt, 'python', 'python.exe'));

    // 2. Реестр Windows (PythonCore)
    for (const rootKey of ['HKCU\\SOFTWARE\\Python\\PythonCore', 'HKLM\\SOFTWARE\\Python\\PythonCore', 'HKLM\\SOFTWARE\\WOW6432Node\\Python\\PythonCore']) {
        const regOut = await execText('reg', ['query', rootKey, '/s', '/v', 'ExecutablePath'], 3000);
        for (const line of regOut.split(/\r?\n/)) {
            const m = /ExecutablePath\s+REG_SZ\s+(.+)$/i.exec(line.trim());
            if (m)
                pushIf(m[1].trim());
        }
    }

    // 3. Типичные папки установки Python / uv / Conda / Scoop
    const localApp = process.env.LOCALAPPDATA || '';
    const userProf = process.env.USERPROFILE || os.homedir();
    scanDir(path.join(localApp, 'Programs', 'Python'), /^Python/i);
    scanDir(path.join(localApp, 'uv', 'python'), /^cpython/i);
    scanDir('C:\\Program Files', /^Python/i);
    scanDir('C:\\Program Files (x86)', /^Python/i);
    scanDir('C:\\', /^Python\d+/i);
    for (const c of [
        path.join(userProf, 'miniconda3', 'python.exe'),
        path.join(userProf, 'anaconda3', 'python.exe'),
        'C:\\ProgramData\\miniconda3\\python.exe',
        'C:\\ProgramData\\anaconda3\\python.exe',
        path.join(userProf, 'scoop', 'apps', 'python', 'current', 'python.exe'),
    ])
        pushIf(c);

    // 4. where.exe python (без WindowsApps-заглушки)
    const whereOut = await execText('where.exe', ['python'], 2000);
    for (const line of whereOut.split(/\r?\n/))
        pushIf(line.trim());

    return [...new Set(out)];
}

/**
 * Пробный запуск кандидата: проверяет не только код возврата 0,
 * но и что фактический sys.executable не является заглушкой Microsoft Store (WindowsApps).
 */
function probePython(cmd, extraArgs = []) {
    return new Promise(resolve => {
        let out = '';
        let done = false;
        const finish = ok => {
            if (!done) {
                done = true;
                resolve(ok);
            }
        };
        try {
            const p = spawn(cmd, [...extraArgs, '-c', 'import sys; print(sys.executable)'], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
            const t = setTimeout(() => {
                p.kill();
                finish(false);
            }, 7000);
            p.stdout.on('data', d => { out += String(d); });
            p.on('error', () => {
                clearTimeout(t);
                finish(false);
            });
            p.on('close', code => {
                clearTimeout(t);
                const exe = out.trim();
                if (code !== 0 || !exe || /\\WindowsApps\\/i.test(exe))
                    finish(false);
                else
                    finish(true);
            });
        }
        catch {
            finish(false);
        }
    });
}

let _pythonCmd = null;
let _pythonResolving = null;

function resetPythonCache() {
    _pythonCmd = null;
    _pythonResolving = null;
}

/**
 * Найти рабочий интерпретатор Python: #runtime/venv / .venv проекта → команды из PATH и py -3
 * (с отсеиванием заглушки WindowsApps) → реестр Windows и известные папки установки.
 * Если Python не найден нигде — возвращает null (НЕ подставляет заглушку Store).
 * @returns {Promise<{ cmd: string, args: string[] } | null>}
 */
function resolvePythonCommandAsync(rootDir = process.cwd()) {
    if (_pythonCmd)
        return Promise.resolve(_pythonCmd);
    _pythonResolving ??= (async () => {
        for (const v of venvPythonCandidates(rootDir)) {
            if (fs.existsSync(v) && await probePython(v, [])) {
                _pythonCmd = { cmd: v, args: [] };
                return _pythonCmd;
            }
        }
        const known = await knownPythonPaths(rootDir);
        const candidates = [
            { cmd: 'python', args: [] },
            { cmd: 'python3', args: [] },
            ...(os.platform() === 'win32' ? [{ cmd: 'py', args: ['-3'] }] : []),
            ...known.map(cmd => ({ cmd, args: [] })),
        ];
        for (const c of candidates) {
            if (await probePython(c.cmd, c.args)) {
                _pythonCmd = c;
                return _pythonCmd;
            }
        }
        _pythonResolving = null;
        return null;
    })();
    return _pythonResolving;
}

function hasTorchWeightsSync(weightsDir) {
    if (!weightsDir || !fs.existsSync(weightsDir))
        return false;
    try {
        return fs.readdirSync(weightsDir).some(f => /\.(safetensors|bin|pt|pth)$/i.test(f) && !f.endsWith('.part'));
    }
    catch {
        return false;
    }
}

function scanOnnxFilesSync(dirPath, depth = 0, out = []) {
    if (!dirPath || depth > 6 || !fs.existsSync(dirPath))
        return out;
    try {
        for (const ent of fs.readdirSync(dirPath, { withFileTypes: true })) {
            if (ent.name.startsWith('.') || ent.name === '__pycache__')
                continue;
            const full = path.join(dirPath, ent.name);
            if (ent.isFile() && ent.name.toLowerCase().endsWith('.onnx') && !ent.name.endsWith('.part'))
                out.push(full);
            else if (ent.isDirectory())
                scanOnnxFilesSync(full, depth + 1, out);
        }
    }
    catch { /* ignore */ }
    return out;
}

function hasOnnxModelSync(weightsDir) {
    return scanOnnxFilesSync(weightsDir).length > 0;
}

function isPiperOnnxDirSync(weightsDir) {
    const onnxFiles = scanOnnxFilesSync(weightsDir);
    return onnxFiles.some(f => fs.existsSync(`${f}.json`));
}

function isKokoroDirSync(weightsDir) {
    if (!weightsDir || !fs.existsSync(weightsDir))
        return false;
    try {
        const files = fs.readdirSync(weightsDir);
        const hasPth = files.some(f => /^kokoro.*\.pth$/i.test(f) && !f.endsWith('.part'));
        return hasPth && files.includes('config.json');
    }
    catch {
        return false;
    }
}

function isSileroTtsDirSync(weightsDir) {
    if (!weightsDir || !fs.existsSync(weightsDir))
        return false;
    try {
        const files = fs.readdirSync(weightsDir);
        return files.some(f => /^(v\d+(?:_\d+)?_ru|ru_v\d+|v\d+_cis_base(?:_nostress)?|silero.*)\.pt$/i.test(f) && !f.endsWith('.part'));
    }
    catch {
        return false;
    }
}

/** Единая логика «capabilities модели → модальность для подготовки среды Python». */
export function pythonModalityForCapabilities(capabilities = [], modality = '', repoId = '') {
    const capsLow = (Array.isArray(capabilities) ? capabilities : []).map(c => String(c).toLowerCase());
    const mod = String(modality || '').toLowerCase();
    if (capsLow.includes('rerank') || /rerank/i.test(String(repoId || '')))
        return 'rerank';
    if (capsLow.includes('music'))
        return 'music';
    if (capsLow.includes('tts'))
        return 'tts';
    if (capsLow.includes('stt') || capsLow.includes('asr'))
        return 'stt';
    if (capsLow.includes('video') || mod === 'video')
        return 'video';
    if (capsLow.includes('image'))
        return 'image';
    if (capsLow.includes('embeddings') || mod === 'embed')
        return 'embed';
    return 'llm';
}

export function packagesForModality(modality = 'llm', weightsDir = '') {
    const mod = String(modality || 'llm').toLowerCase();
    if (mod === 'embed' || mod === 'embedding' || mod === 'rerank')
        return ['torch', 'transformers', 'safetensors', 'accelerate'];
    if (mod === 'video' || mod === 'text-to-video')
        return ['torch', 'diffusers', 'accelerate', 'pillow', 'transformers', 'safetensors', 'imageio', 'imageio-ffmpeg'];
    if (mod === 'image' || mod === 'text-to-image')
        return ['torch', 'diffusers', 'accelerate', 'pillow', 'transformers', 'safetensors'];
    if ((mod === 'tts' || mod === 'voice') && isPiperOnnxDirSync(weightsDir))
        return ['piper-tts', 'onnxruntime'];
    if ((mod === 'tts' || mod === 'voice') && isSileroTtsDirSync(weightsDir))
        return ['torch'];
    if ((mod === 'tts' || mod === 'voice') && isKokoroDirSync(weightsDir))
        return ['torch', 'kokoro', 'soundfile'];
    if (mod === 'music' || mod === 'text-to-audio')
        return ['torch', 'transformers', 'accelerate', 'safetensors', 'soundfile'];
    if (mod === 'tts' || mod === 'voice')
        return ['torch', 'qwen-tts', 'soundfile', 'transformers', 'accelerate', 'safetensors'];
    if (mod === 'stt' || mod === 'asr' || mod === 'audio')
        return ['torch', 'qwen-asr', 'soundfile', 'transformers', 'accelerate', 'safetensors'];
    return ['torch', 'safetensors'];
}

function makePythonMissingError(detail = '') {
    const isOffline = /fetch failed|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ECONNREFUSED|network|Не удалось скачать uv/i.test(String(detail || ''));
    const msg = isOffline
        ? 'Не удалось автоматически подготовить среду Python: нет доступа к сети для первичной загрузки изолированного рантайма (MODELS/Local/$provider/#runtime/). Подключите интернет один раз или перенесите готовую папку #runtime с другой машины.'
        : ('Не удалось автоматически подготовить среду Python' + (detail ? `: ${detail}` : '.'));
    const err = new Error(msg);
    err.pythonMissing = true;
    err.offline = isOffline;
    err.missingDeps = ['torch', 'transformers', 'accelerate', 'safetensors'];
    return err;
}

let _autoProvisionOverride = null;
/** Хук для детерминированных модульных тестов без реального выхода в PyPI/GitHub. */
export function _setAutoProvisionForTest(fn) {
    _autoProvisionOverride = typeof fn === 'function' ? fn : null;
}

async function ensureInferWorker(hint = {}) {
    if (_workerProc && !_workerProc.killed)
        return _workerProc;

    let py = await resolvePythonCommandAsync();
    if (!py) {
        if (process.env.WORK_DISABLE_AUTO_PYTHON === '1' && !_autoProvisionOverride)
            throw makePythonMissingError('автоустановка отключена (WORK_DISABLE_AUTO_PYTHON=1)');
        const pkgs = packagesForModality(hint?.modality || 'llm', hint?.weightsDir || '');
        const prov = await ensurePythonForModality(hint?.modality || 'llm', {
            weightsDir: hint?.weightsDir || '',
            extraPackages: pkgs,
        });
        if (!prov?.ok)
            throw makePythonMissingError(prov?.error || '');
        py = await resolvePythonCommandAsync();
        if (!py)
            throw makePythonMissingError('интерпретатор не обнаружен после установки');
    }

    const scriptPath = path.resolve(import.meta.dirname, './worker/local_infer_worker.py');
    const proc = spawn(py.cmd, [...py.args, scriptPath], {
        windowsHide: true,
        env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' },
        stdio: ['pipe', 'pipe', 'pipe'],
    });
    proc.unref?.();
    proc.stdout?.unref?.();
    proc.stderr?.unref?.();
    proc.stdin?.unref?.();
    _workerProc = proc;
    _workerReady = false;

    let buf = '';
    proc.stdout.on('data', chunk => {
        buf += String(chunk);
        const lines = buf.split(/\r?\n/);
        buf = lines.pop() || '';
        for (const line of lines) {
            if (!line.trim())
                continue;
            try {
                const msg = JSON.parse(line);
                if (msg.event === 'ready') {
                    _workerReady = true;
                    continue;
                }
                const req = _pendingRequests.get(msg.id);
                if (req)
                    req.onMessage(msg);
            }
            catch { /* ignore non-JSON */ }
        }
    });

    // stderr не JSON-протокол: держим кольцевой буфер для диагностики падений (нехватка пакетов, заглушка Store и т.п.)
    const stderrTail = [];
    proc.stderr.on('data', chunk => {
        stderrTail.push(String(chunk));
        if (stderrTail.length > 16)
            stderrTail.shift();
    });

    const failAll = (errText) => {
        for (const req of _pendingRequests.values())
            req.onMessage({ event: 'error', error: errText });
        _pendingRequests.clear();
        _workerProc = null;
        _workerReady = false;
    };

    proc.on('error', err => failAll(String(err?.message || err)));
    proc.on('close', code => {
        if (code !== 0 && _pendingRequests.size > 0) {
            const tail = stderrTail.join('').trim().slice(-800);
            failAll(`Процесс локального инференса завершился (код ${code})${tail ? ': ' + tail : ''}`);
        }
        _workerProc = null;
        _workerReady = false;
    });

    return proc;
}

function extractConversationTurns(messages = []) {
    const turns = [];
    for (const m of messages) {
        if (m?.role !== 'user' && m?.role !== 'assistant')
            continue;
        const raw = typeof m.content === 'string'
            ? m.content
            : Array.isArray(m.content)
                ? m.content.map(p => p?.text || '').join('\n')
                : '';
        // Убираем громоздкие служебные инструкции агентского цикла из последнего сообщения
        const clean = raw
            .split(/\n<system-reminder>|\n\[Контекст среды/i)[0]
            .replace(/^\[Контекст:[^\]]*\]\s*/i, '')
            .trim();
        if (clean)
            turns.push({ role: m.role, content: clean });
    }
    return turns.slice(-6);
}

async function buildCompactGrounding(question, basePath = '') {
    const q = String(question || '').toLowerCase();
    const facts = [];
    const resolvedBase = String(basePath || '').trim();
    if (!resolvedBase)
        return '';

    try {
        const db = await dataStore(resolvedBase);

        // Новый формат промпта разделяет label/тип/путь; старый «... форме: «X» (путь: ...)» тоже распознаётся.
        let formLabel = '';
        let formPath = '';
        const formNew = question.match(/Проконсультируй по открытой форме\.\s*label:\s*«([^»]+)»;\s*(?:тип:\s*([^;]+);\s*)?путь:\s*([^;]+?)(?=;|\.\s|$)/i);
        if (formNew) {
            formLabel = formNew[1];
            formPath = formNew[3].trim();
        }
        else {
            const formOld = question.match(/Проконсультируй по открытой форме:\s*«([^»]+)»\s*\(путь:\s*([^,)]+)/i);
            if (formOld) {
                formLabel = formOld[1];
                formPath = formOld[2].trim();
            }
        }
        if (formPath) {
            const schema = classSchema(db, formPath);
            if (schema) {
                const flds = (schema.fields || []).map(f => `${f.label || f.id} (${f.id}: ${f.type})`).join(', ');
                facts.push(`Открыта форма «${formLabel}» (${formPath}, тип ${schema.type}). Поля: ${flds || 'нет'}.`);
            }
        }

        const projName = resolvedBase.split('/').filter(Boolean).pop() || resolvedBase;
        if (/организац|подразделен|модул|структур|доступн|систем|отдел/i.test(q)) {
            const roleType = roleMetaNameSync();
            const structs = (roleType ? classesOfType(db, roleType) : []).map(s => `${s.label} (${s.path})`).join(', ');
            facts.push(
                `Данные системы WORK: проект «${projName}» (${resolvedBase}, тип $project). ` +
                `Роли/подразделения: ${structs || 'нет'}.`
            );
        }

        if (/счет|счёт|осв|ведомост|сальдо|оборот|баланс|остат|проводк|журнал|ндс|товар|деньг/i.test(q)) {
            const tb = trialBalance(db, {});
            if (tb?.rows?.length) {
                const top = tb.rows.filter(r => r.level === 0).map(r => {
                    const code = String(r.account || '').split('/').pop();
                    const close = r.closing.debit > 0 ? `Дт ${money(r.closing.debit)}` : r.closing.credit > 0 ? `Кт ${money(r.closing.credit)}` : '0';
                    return `сч. ${code} (${r.label}): сальдо ${close}`;
                }).join('; ');
                facts.push(`Итоги ОСВ «${projName}»: ${top}. Общий оборот Дт ${money(tb.total.turnover.debit)} = Кт ${money(tb.total.turnover.credit)} руб.`);
            }
        }
    }
    catch { /* ignore */ }

    return facts.join('\n');
}

function buildChatMlPrompt(turns, grounding = '', enableThinking = false) {
    let sys = 'Ты — умный и лаконичный ИИ-ассистент платформы WORK. Всегда отвечай грамотно и по делу на русском языке.';
    if (grounding)
        sys += `\nИспользуй точные данные системы:\n${grounding}`;

    let prompt = `<|im_start|>system\n${sys}<|im_end|>\n`;
    for (const t of turns) {
        prompt += `<|im_start|>${t.role}\n${t.content}<|im_end|>\n`;
    }
    prompt += `<|im_start|>assistant\n`;
    if (!enableThinking)
        prompt += `<think>\n\n</think>\n\n`;
    return prompt;
}

export function closeInferWorker() {
    if (_workerProc && !_workerProc.killed) {
        try { _workerProc.kill(); } catch { /* ignore */ }
    }
    _workerProc = null;
    _workerReady = false;
}

/**
 * Потоковая генерация ответа локальной модели (`streamChat` для `/MODELS/Local/*`).
 */
export async function* localStreamChat(ai, body = {}, options = {}) {
    touchLocalEngineActivity();
    const weightsDir = resolveWeightsDir(ai);

    if (hasSafetensorsAndTokenizer(weightsDir)) {
        const messages = Array.isArray(body?.messages) ? body.messages : [];
        const turns = extractConversationTurns(messages);
        const lastQuestion = turns.filter(t => t.role === 'user').at(-1)?.content || '';
        const grounding = await buildCompactGrounding(lastQuestion, options?.basePath || body?.basePath || '');
        const tokenizer = await getTokenizer(weightsDir);
        const enableThinking = Boolean(options?.effort && options.effort !== 'off');
        const promptText = buildChatMlPrompt(turns.length ? turns : [{ role: 'user', content: 'Привет!' }], grounding, enableThinking);
        const inputIds = Array.from(tokenizer.encode(promptText), Number);

        const runOnce = async function* () {
            if (
                !_autoProvisionOverride
                && Date.now() > _rocmUpgradeCooldownUntil
                && isStrixHaloGfx1151Host()
                && !hasRocmGfx1151InVenvSync()
            ) {
                await ensurePythonForModality('llm', { weightsDir, upgradeRocmGfx1151: true }).catch(() => null);
            }
            const proc = await ensureInferWorker({ modality: 'llm', weightsDir });
            proc.stdout?.ref?.();
            const reqId = 'req_' + crypto.randomUUID().slice(0, 8);

            const queue = [];
            let notify = null;
            let finished = false;
            let workerErr = null;
            let missingDeps = null;
            let workerDevice = '';
            let workerLoadMs = 0;

            _pendingRequests.set(reqId, {
                onMessage(msg) {
                    if (msg.event === 'token') {
                        queue.push(msg.token);
                    }
                    else if (msg.event === 'done') {
                        if (msg.device)
                            workerDevice = String(msg.device);
                        if (msg.loadMs != null)
                            workerLoadMs = Number(msg.loadMs) || 0;
                        finished = true;
                    }
                    else if (msg.event === 'error') {
                        workerErr = msg.error || 'Ошибка локального инференса';
                        if (Array.isArray(msg.missingDeps) && msg.missingDeps.length)
                            missingDeps = msg.missingDeps;
                        finished = true;
                    }
                    if (notify) {
                        const r = notify;
                        notify = null;
                        r();
                    }
                },
            });

            const payload = JSON.stringify({
                id: reqId,
                weightsDir,
                inputIds,
                maxNewTokens: Math.min(384, Number(body?.max_tokens) || 256),
                temperature: Number(body?.temperature ?? 0.5),
                eosTokenIds: [151645, 151643],
            }) + '\n';

            proc.stdin.write(payload);

            const tStart = Date.now();
            let tFirstToken = 0;
            const generatedIds = [];
            let prevDecoded = '';

            try {
                while (!finished || queue.length > 0) {
                    if (queue.length === 0) {
                        await new Promise(resolve => { notify = resolve; });
                    }
                    while (queue.length > 0) {
                        tFirstToken ||= Date.now();
                        const tokId = queue.shift();
                        generatedIds.push(tokId);
                        const fullDecoded = tokenizer.decode(generatedIds, { skip_special_tokens: true });
                        if (fullDecoded.endsWith('\uFFFD'))
                            continue;
                        if (fullDecoded.length > prevDecoded.length) {
                            const delta = fullDecoded.slice(prevDecoded.length);
                            prevDecoded = fullDecoded;
                            yield delta;
                        }
                    }
                }
                if (workerErr) {
                    const e = new Error(workerErr);
                    if (missingDeps)
                        e.missingDeps = missingDeps;
                    throw e;
                }
                const finalDecoded = tokenizer.decode(generatedIds, { skip_special_tokens: true });
                if (finalDecoded.length > prevDecoded.length)
                    yield finalDecoded.slice(prevDecoded.length);
            }
            finally {
                _pendingRequests.delete(reqId);
                if (_pendingRequests.size === 0)
                    proc.stdout?.unref?.();
            }

            const sessionRes = recordHalogenSessionHandle({
                keep: options?.halogenKeep || options?.sessionKeep,
                from: options?.halogenFrom || options?.sessionFrom,
                messages,
                tokens: inputIds.length,
            });
            const cachedTokens = sessionRes.cachedTokens ? Math.min(inputIds.length, sessionRes.cachedTokens) : 0;
            const now = Date.now();
            const ttftMs = tFirstToken ? Math.max(1, tFirstToken - tStart) : Math.max(1, now - tStart);
            const decodeMs = tFirstToken ? Math.max(1, now - tFirstToken) : ttftMs;
            const tokPerSec = generatedIds.length > 0 && decodeMs > 0 ? +((generatedIds.length * 1000) / decodeMs).toFixed(1) : 0;

            yield {
                type: 'usage',
                prompt_tokens: inputIds.length,
                completion_tokens: generatedIds.length,
                total_tokens: inputIds.length + generatedIds.length,
                cached_tokens: cachedTokens,
                ttftMs,
                decodeMs,
                ...(workerDevice ? { device: workerDevice } : {}),
                ...(workerLoadMs > 0 ? { loadMs: workerLoadMs } : {}),
                ...(tokPerSec > 0 ? { tokPerSec } : {}),
                ...(sessionRes.fromStatus ? { halogen_from: sessionRes.fromStatus } : {}),
            };
            yield {
                type: 'finish',
                reason: 'stop',
                done: true,
            };
        };

        try {
            yield* runOnce();
        }
        catch (err) {
            if (Array.isArray(err?.missingDeps) && err.missingDeps.length && (process.env.WORK_DISABLE_AUTO_PYTHON !== '1' || _autoProvisionOverride)) {
                const prov = await ensurePythonForModality('llm', { weightsDir, extraPackages: err.missingDeps });
                if (!prov?.ok)
                    throw new Error(prov?.error || err.message);
                yield* runOnce();
            }
            else {
                throw err;
            }
        }
        return;
    }

    const wInsp = inspectWeightsDirectorySync(weightsDir);
    if (wInsp.incompatibleOnPlatform) {
        throw new Error(wInsp.incompatibleReason);
    }

    const rawAiCaps = ai?.capabilities ?? ai?.DATA?.capabilities;
    const aiCaps = (Array.isArray(rawAiCaps)
        ? rawAiCaps
        : String(rawAiCaps || '').split(/[\s,]+/)).map(c => String(c).trim().toLowerCase()).filter(Boolean);
    const aiMod = String(ai?.modality || ai?.DATA?.modality || '').toLowerCase();
    const nonChatCap = aiCaps.find(c => ['music', 'tts', 'stt', 'asr', 'image', 'video', 'embeddings', 'rerank'].includes(c));
    if ((nonChatCap && !aiCaps.includes('chat')) || ['image', 'video', 'embed', 'rerank', 'tts', 'stt', 'music'].includes(aiMod)) {
        throw new Error(`Эта модель (${nonChatCap || aiMod}) не предназначена для текстового чата — используйте соответствующий режим в её карточке.`);
    }

    if (wInsp.hasGguf || wInsp.hasBuboManifest || ai?.protocol === 'halogen' || ai?.DATA?.protocol === 'halogen') {
        const backend = await ensureHalogenBackendRunning({
            baseUrl: ai?.baseUrl || ai?.DATA?.baseUrl,
            ai,
        });
        if (!backend.ready) {
            throw new Error(backend.reason || 'Сервер локального ИИ (:8731) не запущен.');
        }
        const rawBase = String(ai?.baseUrl || ai?.DATA?.baseUrl || '').trim();
        const targetUrl = /^https?:\/\//i.test(rawBase)
            ? rawBase
            : `${backend.origin || 'http://127.0.0.1:8731'}/v1/chat/completions`;
        const streamHttp = options?.streamHttp
            || (typeof ai?.streamChat === 'function' ? (h, p) => ai.streamChat.call(h, p, {}) : null)
            || globalThis.WORK?.streamAiHttpChat;
        if (typeof streamHttp !== 'function') {
            throw new Error('HTTP-транспорт модели ИИ не инициализирован; повторите запрос через карточку модели.');
        }
        const httpAi = {
            ...(ai?.DATA && typeof ai.DATA === 'object' ? ai.DATA : {}),
            ...(ai && typeof ai === 'object' ? ai : {}),
            protocol: 'halogen',
            baseUrl: targetUrl,
            $parent: null,
        };
        const mergedParams = {
            ...(body && typeof body === 'object' ? body : {}),
            ...(options && typeof options === 'object' ? options : {}),
        };
        yield* streamHttp(httpAi, mergedParams);
        return;
    }

    if (wInsp.pendingDownload) {
        throw new Error('Загрузка весов модели ещё не завершена (проверьте вкладку «Модели» в /MODELS/Local).');
    }

    if (wInsp.hasReadyWeights) {
        if (!wInsp.hasSafetensors) {
            throw new Error(`Веса модели уже скачаны (формат: ${wInsp.weightFormat || 'other'}), но для локального текстового чата требуются .safetensors + tokenizer.json.`);
        }
        throw new Error('Веса модели (.safetensors) скачаны, но в $ai/#weights отсутствует config.json или tokenizer.json.');
    }

    throw new Error('Файлы весов модели ещё не скачаны в $ai/#weights (откройте /MODELS/Local для установки).');
}

async function runWorkerOpOnce(payload, timeoutMs = 120000) {
    touchLocalEngineActivity();
    const proc = await ensureInferWorker({
        modality: payload?.op === 'check_deps' ? 'llm' : (payload?.op || 'llm'),
        weightsDir: payload?.weightsDir || '',
    });
    proc.stdout?.ref?.();
    const reqId = 'op_' + crypto.randomUUID().slice(0, 8);
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
            _pendingRequests.delete(reqId);
            if (_pendingRequests.size === 0)
                proc.stdout?.unref?.();
            reject(new Error(`Локальный движок (${payload.op}): таймаут ${Math.round(timeoutMs / 1000)}с`));
        }, timeoutMs);
        _pendingRequests.set(reqId, {
            onMessage(msg) {
                if (msg.event === 'result') {
                    clearTimeout(timer);
                    _pendingRequests.delete(reqId);
                    if (_pendingRequests.size === 0)
                        proc.stdout?.unref?.();
                    resolve(msg.data || {});
                }
                else if (msg.event === 'error') {
                    clearTimeout(timer);
                    _pendingRequests.delete(reqId);
                    if (_pendingRequests.size === 0)
                        proc.stdout?.unref?.();
                    const err = new Error(msg.error || 'Ошибка локального движка');
                    if (Array.isArray(msg.missingDeps))
                        err.missingDeps = msg.missingDeps;
                    reject(err);
                }
            },
        });
        proc.stdin.write(JSON.stringify({ id: reqId, ...payload }) + '\n');
    });
}

export const AMD_ROCM_GFX1151_WHL_INDEX = 'https://repo.amd.com/rocm/whl/gfx1151/';
export const ROCM_GFX1151_TORCH_VERSION = '2.10.0+rocm7.13.0';
export const ROCM_GFX1151_SDK_VERSION = '7.13.0';

let _rocmUpgradeCooldownUntil = 0;

/**
 * Определить, работает ли сервер на машине AMD Strix Halo (`gfx1151` — Ryzen AI Max+ 395 / 495, Radeon 8060S / 8065S).
 */
export function isStrixHaloGfx1151Host(rootDir = process.cwd()) {
    if (process.env.WORK_ROCM_GFX1151 === '1')
        return true;
    if (process.env.WORK_ROCM_GFX1151 === '0' || process.env.WORK_DISABLE_AUTO_PYTHON === '1' || process.env.NODE_TEST_CONTEXT)
        return false;
    const platform = os.platform();
    if (platform !== 'win32' && platform !== 'linux')
        return false;
    try {
        const cpuModel = String(os.cpus()?.[0]?.model || '');
        if (/Ryzen\s+AI\s+Max|\b(395|495|390|385)\b|Strix\s+Halo|Radeon\s+80[56]0S/i.test(cpuModel))
            return true;
        const rt = runtimeRoot(rootDir);
        if (
            fs.existsSync(path.join(rt, 'bubo', 'bin', 'bubo.exe'))
            || fs.existsSync(path.join(rt, 'bubo', 'bubo.exe'))
            || fs.existsSync(path.join(rt, 'bubo', 'runtime', 'rocm-10.0.0-gfx1151'))
        ) {
            return true;
        }
        if (/AMD|Ryzen/i.test(cpuModel) && os.totalmem() >= 90 * (1024 ** 3))
            return true;
    }
    catch { /* ignore */ }
    return false;
}

/**
 * Проверить, установлены ли уже в `#runtime/venv` GPU-библиотеки AMD ROCm для `gfx1151`.
 */
export function hasRocmGfx1151InVenvSync(rootDir = process.cwd()) {
    const rt = runtimeRoot(rootDir);
    const venvDir = path.join(rt, 'venv');
    if (!fs.existsSync(venvDir))
        return false;
    if (fs.existsSync(path.join(venvDir, '.rocm-gfx1151-ok')))
        return true;
    const sitePkgs = os.platform() === 'win32'
        ? path.join(venvDir, 'Lib', 'site-packages')
        : path.join(venvDir, 'lib', 'python3.11', 'site-packages');
    return (
        fs.existsSync(path.join(sitePkgs, '_rocm_sdk_libraries_gfx1151'))
        || fs.existsSync(path.join(sitePkgs, 'rocm_sdk_libraries_gfx1151'))
    );
}

async function runWorkerOp(payload, timeoutMs = 120000) {
    // На машинах Strix Halo (gfx1151) автоматически апгрейдим CPU-only torch до GPU ROCm 7.13 (Radeon 8060S/8065S),
    // чтобы все локальные PyTorch-модели (Qwen3-0.6B/4B, Qwen3-ASR 1.7B, Z-Image-Turbo 6B, BGE-M3, BGE-Reranker)
    // работали в едином быстром движке на iGPU.
    const op = String(payload?.op || 'llm');
    const usesOnnxFastPath = (op === 'tts' && isPiperOnnxDirSync(payload?.weightsDir || ''));
    if (
        op !== 'check_deps'
        && op !== 'status'
        && !usesOnnxFastPath
        && !_autoProvisionOverride
        && Date.now() > _rocmUpgradeCooldownUntil
        && isStrixHaloGfx1151Host()
        && !hasRocmGfx1151InVenvSync()
    ) {
        await ensurePythonForModality(op, {
            weightsDir: payload?.weightsDir || '',
            upgradeRocmGfx1151: true,
        }).catch(() => null);
    }

    try {
        return await runWorkerOpOnce(payload, timeoutMs);
    }
    catch (err) {
        if (
            payload?.op !== 'check_deps'
            && Array.isArray(err?.missingDeps) && err.missingDeps.length
            && (process.env.WORK_DISABLE_AUTO_PYTHON !== '1' || _autoProvisionOverride)
        ) {
            const prov = await ensurePythonForModality(payload?.op || 'llm', {
                weightsDir: payload?.weightsDir || '',
                extraPackages: err.missingDeps,
            });
            if (!prov?.ok)
                throw new Error(prov?.error || err.message);
            return await runWorkerOpOnce(payload, timeoutMs);
        }
        throw err;
    }
}

function assertLocalWeightsReady(ai) {
    const weightsDir = resolveWeightsDir(ai);
    const wInsp = inspectWeightsDirectorySync(weightsDir);
    if (wInsp.incompatibleOnPlatform)
        throw new Error(wInsp.incompatibleReason);
    if (!wInsp.exists || (!wInsp.hasReadyWeights && !wInsp.hasSafetensors && !wInsp.hasConfig && !hasOnnxModelSync(weightsDir)))
        throw new Error('Файлы весов модели ещё не скачаны в $ai/#weights.');
    return weightsDir;
}

export async function localEmbed(ai, params = {}) {
    const weightsDir = assertLocalWeightsReady(ai);
    const raw = params.input ?? params.text ?? params.post ?? '';
    const input = Array.isArray(raw) ? raw.map(String) : [String(raw)];
    const res = await runWorkerOp({ op: 'embed', weightsDir, input }, 180000);
    return {
        object: 'list',
        model: String(ai?.model || ai?.id || 'local-embed'),
        data: (res.embeddings || []).map((embedding, index) => ({ object: 'embedding', index, embedding })),
        dimensions: res.dimensions || 0,
        device: res.device || '',
        loadMs: Number(res.loadMs) || 0,
        genMs: Number(res.genMs || res.durationMs) || 0,
        durationMs: Number(res.genMs || res.durationMs) || 0,
    };
}

export async function localRerank(ai, params = {}) {
    const weightsDir = assertLocalWeightsReady(ai);
    const query = String(params.query || '').trim();
    const documents = Array.isArray(params.documents) ? params.documents : [];
    const res = await runWorkerOp({
        op: 'rerank',
        weightsDir,
        query,
        documents,
        topN: Number(params.top_n || params.topN) || 0,
    }, 180000);
    return {
        model: String(ai?.model || ai?.id || 'local-rerank'),
        results: res.results || [],
        device: res.device || '',
        loadMs: Number(res.loadMs) || 0,
        genMs: Number(res.genMs || res.durationMs) || 0,
        durationMs: Number(res.genMs || res.durationMs) || 0,
    };
}

function assertDiffusersModelIndex(weightsDir) {
    if (!fs.existsSync(path.join(weightsDir, 'model_index.json'))) {
        throw new Error(
            'В папке весов модели отсутствует model_index.json (конфигурация пайплайна Diffusers). '
            + 'Скачанный файл является одиночным чекпоинтом (ComfyUI / single-file / GGUF) без VAE и текстового энкодера '
            + 'и не может запускаться автономно. Установите полноценную Diffusers-модель из каталога '
            + '(например Z-Image-Turbo, Lightricks/LTX-Video или Wan2.1-T2V).'
        );
    }
}

export async function localGenerateImage(ai, params = {}) {
    const weightsDir = assertLocalWeightsReady(ai);
    assertDiffusersModelIndex(weightsDir);
    const prompt = String(params.prompt || params.post || '').trim();
    if (!prompt)
        throw new Error('generateImage: пустой prompt');
    const isTurbo = /z-image|turbo|schnell/i.test(weightsDir) || /z-image|turbo|schnell/i.test(String(ai?.model || ai?.id || ''));
    const defaultSteps = isTurbo ? 4 : 8;
    const res = await runWorkerOp({
        op: 'image',
        weightsDir,
        prompt,
        size: String(params.size || '512x512'),
        steps: Number(params.steps) || defaultSteps,
        seed: params.seed != null ? Number(params.seed) : 42,
    }, 360000);
    return {
        mime: res.mime || 'image/png',
        base64: res.base64,
        model: String(ai?.model || ai?.id || 'local-image'),
        device: res.device || '',
        loadMs: Number(res.loadMs) || 0,
        genMs: Number(res.genMs || res.durationMs) || 0,
        durationMs: Number(res.genMs || res.durationMs) || 0,
    };
}

export async function localGenerateVideo(ai, params = {}) {
    const weightsDir = assertLocalWeightsReady(ai);
    assertDiffusersModelIndex(weightsDir);
    const prompt = String(params.prompt || params.post || '').trim();
    if (!prompt)
        throw new Error('generateVideo: пустой prompt');
    const isLtx = /ltx/i.test(weightsDir) || /ltx/i.test(String(ai?.model || ai?.id || ''));
    const res = await runWorkerOp({
        op: 'video',
        weightsDir,
        prompt,
        size: String(params.size || (isLtx ? '512x320' : '480x320')),
        numFrames: Math.max(9, Math.min(121, Number(params.numFrames || params.frames) || 17)),
        fps: Math.max(8, Math.min(30, Number(params.fps) || 16)),
        steps: Math.max(4, Math.min(50, Number(params.steps) || (isLtx ? 12 : 18))),
        seed: params.seed != null ? Number(params.seed) : 42,
    }, 600000);
    return {
        mime: res.mime || 'video/mp4',
        base64: res.base64,
        frames: Number(res.frames) || 0,
        fps: Number(res.fps) || 16,
        model: String(ai?.model || ai?.id || 'local-video'),
        device: res.device || '',
        loadMs: Number(res.loadMs) || 0,
        genMs: Number(res.genMs || res.durationMs) || 0,
        durationMs: Number(res.genMs || res.durationMs) || 0,
    };
}

export async function localGenerateMusic(ai, params = {}) {
    const weightsDir = assertLocalWeightsReady(ai);
    const prompt = String(params.prompt || params.post || '').trim();
    if (!prompt)
        throw new Error('generateMusic: пустой prompt');
    const durationSec = Math.max(2, Math.min(30, Number(params.durationSec || params.duration) || 8));
    const res = await runWorkerOp({
        op: 'music',
        weightsDir,
        prompt,
        durationSec,
        ...(params.seed != null ? { seed: Number(params.seed) } : {}),
    }, 360000);
    return {
        mime: res.mime || 'audio/wav',
        audioBase64: res.audioBase64,
        sampleRate: Number(res.sampleRate) || 32000,
        model: String(ai?.model || ai?.id || 'local-music'),
        device: res.device || '',
        loadMs: Number(res.loadMs) || 0,
        genMs: Number(res.genMs || res.durationMs) || 0,
        durationMs: Number(res.genMs || res.durationMs) || 0,
    };
}

export async function localSpeak(ai, params = {}) {
    const weightsDir = assertLocalWeightsReady(ai);
    const text = String(params.text ?? params.post ?? '').trim().slice(0, 1500);
    if (!text)
        throw new Error('speak: пустой текст');
    const res = await runWorkerOp({
        op: 'tts',
        weightsDir,
        text,
        language: String(params.language || ai?.language || 'Russian'),
        instructions: String(params.instructions || ai?.instructions || '').trim(),
        voice: String(params.voice || ai?.voice || 'serena'),
        primaryFile: String(ai?.primaryFile || ai?.DATA?.primaryFile || ''),
        ...(params.seed != null ? { seed: Number(params.seed) } : {}),
        ...(params.refAudioBase64 ? { refAudioBase64: String(params.refAudioBase64) } : {}),
        ...(params.refText ? { refText: String(params.refText) } : {}),
    }, 240000);
    const buf = Buffer.from(res.audioBase64 || '', 'base64');
    buf.loadMs = Number(res.loadMs) || 0;
    buf.genMs = Number(res.genMs || res.durationMs) || 0;
    buf.ttsKind = res.ttsKind || '';
    buf.instructUsed = res.instructUsed || '';
    buf.device = res.device || '';
    return buf;
}

export async function localTranscribe(ai, params = {}) {
    const weightsDir = assertLocalWeightsReady(ai);
    const audio = Buffer.isBuffer(params.audio) ? params.audio : null;
    if (!audio?.length)
        throw new Error('transcribe: нет аудио');
    const res = await runWorkerOp({
        op: 'stt',
        weightsDir,
        audioBase64: audio.toString('base64'),
        language: String(params.language || ai?.language || 'Russian'),
    }, 240000);
    return {
        text: String(res.text || '').trim(),
        model: String(ai?.model || ai?.id || 'local-stt'),
        device: res.device || '',
        loadMs: Number(res.loadMs) || 0,
        genMs: Number(res.genMs || res.durationMs) || 0,
        durationMs: Number(res.genMs || res.durationMs) || 0,
    };
}

export async function localDecide(ai, params = {}) {
    const state = String(params.state ?? '').trim();
    const questions = params.questions && typeof params.questions === 'object' ? params.questions : {};
    const prompt = `Ответь строго в JSON по схеме ключей ${JSON.stringify(Object.keys(questions))}.\nВопросы: ${JSON.stringify(questions)}\nКонтекст: ${state}`;
    let out = '';
    for await (const ch of localStreamChat(ai, { messages: [{ role: 'user', content: prompt }], max_tokens: 160, temperature: 0.1 }, { effort: 'off' })) {
        if (typeof ch === 'string')
            out += ch;
    }
    try {
        const m = /\{[\s\S]*\}/.exec(out);
        return { answers: m ? JSON.parse(m[0]) : {}, raw: out.trim(), model: String(ai?.model || ai?.id || 'local-decide') };
    }
    catch {
        return { answers: {}, raw: out.trim(), model: String(ai?.model || ai?.id || 'local-decide') };
    }
}

export async function checkLocalPythonDeps() {
    const py = await resolvePythonCommandAsync();
    if (!py) {
        return {
            pythonMissing: true,
            error: 'На этом ПК не установлена среда Python.',
            packages: {
                torch: false,
                transformers: false,
                diffusers: false,
                accelerate: false,
                pillow: false,
                soundfile: false,
                'qwen-tts': false,
                'qwen-asr': false,
            },
            cuda: false,
            deviceName: 'Python не установлен',
        };
    }
    try {
        return await runWorkerOp({ op: 'check_deps' }, 15000);
    }
    catch (e) {
        return { error: String(e?.message || e), pythonMissing: Boolean(e?.pythonMissing), packages: {}, cuda: false, deviceName: 'CPU' };
    }
}

const ALLOWED_PYTHON_DEPS = new Set([
    'torch',
    'torchaudio',
    'rocm-sdk-core',
    'rocm-sdk-libraries-gfx1151',
    'transformers',
    'diffusers',
    'accelerate',
    'pillow',
    'soundfile',
    'qwen-tts',
    'qwen-asr',
    'piper-tts',
    'kokoro',
    'imageio',
    'imageio-ffmpeg',
    'sentencepiece',
    'safetensors',
    'onnxruntime',
    'onnxruntime-directml',
    'numpy',
]);

function buildProxyEnv(rootDir = process.cwd()) {
    const netCfg = loadTrainerNetworkSettings(rootDir);
    const proxy = String(netCfg?.proxyUrl || '').trim();
    return {
        proxyUrl: proxy,
        env: {
            ...process.env,
            PYTHONUTF8: '1',
            PYTHONIOENCODING: 'utf-8',
            ...(proxy ? { HTTPS_PROXY: proxy, HTTP_PROXY: proxy } : {}),
        },
    };
}

function runSpawnCapture(cmd, args, timeoutMs = 900000, env = process.env, onLine = null) {
    return new Promise((resolve) => {
        const proc = spawn(cmd, args, { windowsHide: true, env, stdio: ['ignore', 'pipe', 'pipe'] });
        let out = '';
        let err = '';
        let timedOut = false;
        const emitChunk = (chunk) => {
            if (typeof onLine !== 'function')
                return;
            const lines = String(chunk || '').split(/[\r\n]+/);
            for (const line of lines) {
                const clean = line.replace(/\u001b\[[0-9;]*m/g, '').trim();
                if (clean) {
                    try { onLine(clean); } catch { /* ignore */ }
                }
            }
        };
        const t = setTimeout(() => {
            timedOut = true;
            proc.kill();
        }, timeoutMs);
        proc.stdout?.on('data', d => {
            out += String(d);
            if (out.length > 12000) out = out.slice(-12000);
            emitChunk(d);
        });
        proc.stderr?.on('data', d => {
            err += String(d);
            if (err.length > 12000) err = err.slice(-12000);
            emitChunk(d);
        });
        proc.on('error', e => { clearTimeout(t); resolve({ ok: false, code: -1, out, err: String(e?.message || e) }); });
        proc.on('close', code => {
            clearTimeout(t);
            resolve({ ok: !timedOut && code === 0, code: code ?? -1, out: out.trim(), err: (timedOut ? 'Таймаут операции. ' : '') + err.trim() });
        });
    });
}

/**
 * Имя и адрес релиза uv для платформы и архитектуры: Windows — zip с `uv.exe`, Linux — tar.gz с бинарником `uv`.
 * Неподдерживаемая платформа — null (uv не бутстрапится, остаётся системный Python с проверкой pip).
 */
export function uvReleaseAssetFor(platform = os.platform(), arch = process.arch) {
    const arm = arch === 'arm64' || arch === 'aarch64';
    if (platform === 'win32') {
        const triple = arm ? 'aarch64-pc-windows-msvc' : 'x86_64-pc-windows-msvc';
        return { kind: 'zip', url: `https://github.com/astral-sh/uv/releases/latest/download/uv-${triple}.zip`, file: 'uv.exe' };
    }
    if (platform === 'linux') {
        const triple = arm ? 'aarch64-unknown-linux-gnu' : 'x86_64-unknown-linux-gnu';
        return { kind: 'tar.gz', url: `https://github.com/astral-sh/uv/releases/latest/download/uv-${triple}.tar.gz`, file: 'uv' };
    }
    return null;
}

function findFileInDir(dir, name, depth = 3) {
    if (!dir || depth < 0 || !fs.existsSync(dir))
        return '';
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return ''; }
    for (const e of entries) {
        if (e.isFile() && e.name === name)
            return path.join(dir, e.name);
    }
    for (const e of entries) {
        if (!e.isDirectory())
            continue;
        const found = findFileInDir(path.join(dir, e.name), name, depth - 1);
        if (found)
            return found;
    }
    return '';
}

/** Распаковать Linux-архив релиза uv (tar.gz) и положить исполняемый бинарник `uv` в `uvDir/uv`. */
export async function extractUvFromLinuxTarGz(buf, uvDir) {
    if (!Buffer.isBuffer(buf) || !buf.length)
        throw new Error('Пустой архив uv');
    const zlib = await import('node:zlib');
    const { Readable } = await import('node:stream');
    const { extractTarStream } = await import('./tar-stream.js');
    const tarBuf = zlib.gunzipSync(buf);
    await extractTarStream(Readable.from(tarBuf), uvDir);
    // В релизе бинарник лежит внутри папки дистрибутива (`uv-<triple>/uv`) — поднимаем на верхний уровень.
    const found = findFileInDir(uvDir, 'uv', 3);
    if (!found)
        throw new Error('Архив uv не содержит бинарник uv');
    const dest = path.join(uvDir, 'uv');
    if (path.resolve(found) !== path.resolve(dest))
        fs.copyFileSync(found, dest);
    try { fs.chmodSync(dest, 0o755); } catch { /* ФС без chmod */ }
    return dest;
}

async function ensureUvBinary(rootDir = process.cwd()) {
    const rt = runtimeRoot(rootDir);
    const uvDir = path.join(rt, 'uv');
    const isWin = os.platform() === 'win32';
    const uvExe = path.join(uvDir, isWin ? 'uv.exe' : 'uv');
    if (fs.existsSync(uvExe))
        return uvExe;
    const sysUv = await execText(isWin ? 'where.exe' : 'which', ['uv'], 2000);
    const first = sysUv.split(/\r?\n/).map(s => s.trim()).find(Boolean);
    if (first && fs.existsSync(first))
        return first;

    const asset = uvReleaseAssetFor(os.platform(), process.arch);
    if (!asset)
        return '';

    const { proxyUrl } = buildProxyEnv(rootDir);
    const netFetch = createNetworkFetch({ proxyUrl });
    fs.mkdirSync(uvDir, { recursive: true });
    const resp = await netFetch(asset.url, { redirect: 'follow', signal: AbortSignal.timeout(180000) });
    if (!resp.ok)
        throw new Error(`Не удалось скачать uv (${resp.status})`);
    const buf = Buffer.from(await resp.arrayBuffer());
    if (asset.kind === 'tar.gz')
        return extractUvFromLinuxTarGz(buf, uvDir);

    const { default: AdmZip } = await import('adm-zip');
    const zip = new AdmZip(buf);
    for (const entry of zip.getEntries()) {
        if (!entry.isDirectory && /(^|\/)uv\.exe$/i.test(entry.entryName)) {
            fs.writeFileSync(uvExe, entry.getData());
            break;
        }
    }
    if (!fs.existsSync(uvExe))
        throw new Error('Архив uv не содержит uv.exe');
    return uvExe;
}

/** Проверить, что у интерпретатора есть pip (`-m pip --version`). */
async function pythonHasPip(cmd, args = []) {
    try {
        const r = await runSpawnCapture(cmd, [...args, '-m', 'pip', '--version'], 15000);
        return Boolean(r?.ok);
    }
    catch {
        return false;
    }
}

/**
 * Автоматически развернуть изолированный Python 3.11 + venv внутри MODELS/Local/$provider/#runtime/.
 * Не требует прав администратора и не зависит от Microsoft Store.
 */
export async function ensureLocalPythonRuntime(rootDir = process.cwd()) {
    const existing = await resolvePythonCommandAsync(rootDir);
    const venvPy = runtimeVenvPython(rootDir);
    const uvBinaryName = os.platform() === 'win32' ? 'uv.exe' : 'uv';
    if (existing && isValidRuntimeVenv(rootDir) && await probePython(venvPy, [])) {
        const uvPath = path.join(runtimeRoot(rootDir), 'uv', uvBinaryName);
        return { ok: true, python: venvPy, uv: fs.existsSync(uvPath) ? uvPath : '' };
    }

    const rt = runtimeRoot(rootDir);
    const pyDir = path.join(rt, 'python');
    const venvDir = path.join(rt, 'venv');
    fs.mkdirSync(rt, { recursive: true });
    if (fs.existsSync(venvDir) && !isValidRuntimeVenv(rootDir)) {
        try { fs.rmSync(venvDir, { recursive: true, force: true }); }
        catch { /* ignore */ }
    }
    const { env: proxyEnv } = buildProxyEnv(rootDir);

    let uv = '';
    let uvErr = '';
    try {
        uv = await ensureUvBinary(rootDir);
    }
    catch (e) {
        uvErr = String(e?.message || e);
        if (!existing)
            throw e;
    }

    if (uv) {
        // Всегда предпочитаем управляемый изолированный Python 3.11 (совместим со всеми AI-колесами: torch, onnxruntime-directml, qwen-tts, diffusers),
        // чтобы не зависеть от системного Python 3.13/3.14 или лаунчера `py.exe`.
        let managedOk = false;
        try {
            if (fs.existsSync(pyDir) && fs.readdirSync(pyDir).some(d => /^cpython-3\.11/i.test(d)))
                managedOk = true;
        }
        catch { /* ignore */ }
        if (!managedOk) {
            const inst = await runSpawnCapture(uv, ['python', 'install', '3.11', '--install-dir', pyDir], 600000, {
                ...proxyEnv,
                UV_PYTHON_INSTALL_DIR: pyDir,
            });
            managedOk = inst.ok;
            if (!managedOk && !existing)
                throw new Error('uv python install: ' + (inst.err || inst.out || `код ${inst.code}`));
        }

        let venvOk = false;
        if (managedOk) {
            const env = { ...proxyEnv, UV_PYTHON_INSTALL_DIR: pyDir };
            const venvRes = await runSpawnCapture(uv, ['venv', venvDir, '--python', '3.11', '--python-preference', 'only-managed', '--seed', '--clear'], 180000, env);
            venvOk = venvRes.ok && isValidRuntimeVenv(rootDir);
            if (!venvOk && !existing)
                throw new Error('uv venv: ' + (venvRes.err || venvRes.out || `код ${venvRes.code}`));
        }
        if (!venvOk && existing) {
            const realExe = (await execText(existing.cmd, [...existing.args, '-c', 'import sys; print(sys.executable)'], 5000)).trim() || existing.cmd;
            const venvRes = await runSpawnCapture(uv, ['venv', venvDir, '--python', realExe, '--seed', '--clear'], 180000, proxyEnv);
            if ((!venvRes.ok || !isValidRuntimeVenv(rootDir)))
                throw new Error('uv venv: ' + (venvRes.err || venvRes.out || `код ${venvRes.code}`));
        }
        if (!isValidRuntimeVenv(rootDir))
            throw makePythonMissingError('Не удалось создать изолированное окружение Python (#runtime/venv)');
        resetPythonCache();
        return { ok: true, python: venvPy, uv };
    }

    if (existing) {
        const mk = await runSpawnCapture(existing.cmd, [...existing.args, '-m', 'venv', venvDir], 120000, proxyEnv);
        if (mk.ok && isValidRuntimeVenv(rootDir)) {
            // В venv может не быть pip (Debian/Ubuntu без ensurepip): пробуем доустановить и не отдаём «пустую» среду как готовую.
            let pipOk = await pythonHasPip(venvPy);
            if (!pipOk) {
                await runSpawnCapture(venvPy, ['-m', 'ensurepip', '--upgrade'], 120000, proxyEnv);
                pipOk = await pythonHasPip(venvPy);
            }
            if (pipOk) {
                resetPythonCache();
                return { ok: true, python: venvPy, uv: '' };
            }
        }
        // Системный Python без pip/venv: честная ошибка с подсказкой вместо «тихого ok»
        // (иначе установка пакетов падает сырым `No module named pip`).
        if (!(await pythonHasPip(existing.cmd, existing.args))) {
            const hint = `Не удалось создать изолированную среду Python: системный ${existing.cmd} без pip/venv`
                + (uvErr ? ` (uv не загружен: ${uvErr})` : '')
                + '. Установите пакеты python3-venv и python3-pip либо обеспечьте доступ к GitHub для загрузки uv.';
            throw new Error(hint);
        }
        return { ok: true, python: existing.cmd, args: existing.args, uv: '' };
    }

    throw makePythonMissingError();
}

let _pythonProvisionPromise = null;
let _pythonProvisionState = {
    active: false,
    stage: '',
    packages: [],
    startedAt: 0,
    lastError: '',
};

export function getPythonProvisionState() {
    return { ..._pythonProvisionState };
}

function summarizeInstallActivityLine(line = '') {
    const s = String(line || '').trim();
    if (!s)
        return '';
    let m = /^(?:Downloading|Getting|Fetching)\s+([a-zA-Z0-9_.-]+)(?:\s*\(([^)]+)\))?/i.exec(s);
    if (m)
        return `скачивание ${m[1]}${m[2] ? ' (' + m[2] + ')' : ''}`;
    m = /^(?:Prepared|Building)\s+(.+)$/i.exec(s);
    if (m)
        return `распаковка (${m[1]})`;
    m = /^(?:Installed|Installing)\s+(.+)$/i.exec(s);
    if (m)
        return `установка (${m[1]})`;
    m = /^Resolved\s+(.+)$/i.exec(s);
    if (m)
        return `проверены зависимости (${m[1]})`;
    m = /^Collecting\s+([a-zA-Z0-9_.-]+)/i.exec(s);
    if (m)
        return `загрузка ${m[1]}`;
    return '';
}

/**
 * Собрать полный набор Python-пакетов сразу для ВСЕХ уже скачанных локальных моделей в `MODELS/Local/*`,
 * чтобы в продакшене первичная подготовка среды ставила всё за один проход без повторных пауз при переключении моделей.
 */
export function collectPackagesForAllInstalledModelsSync(rootDir = process.cwd()) {
    const out = new Set();
    const localDir = localRootDir(rootDir);
    if (!fs.existsSync(localDir))
        return [];
    try {
        for (const ent of fs.readdirSync(localDir, { withFileTypes: true })) {
            if (!ent.isDirectory() || ent.name.startsWith('$') || ent.name.startsWith('#') || ent.name.startsWith('.'))
                continue;
            const aiDir = path.join(localDir, ent.name, '$ai');
            const weightsDir = path.join(aiDir, '#weights');
            if (!fs.existsSync(weightsDir))
                continue;
            const wInsp = inspectWeightsDirectorySync(weightsDir);
            if (!wInsp.hasReadyWeights)
                continue;
            let mod = '';
            const classFile = path.join(aiDir, 'class.js');
            if (fs.existsSync(classFile)) {
                try {
                    const raw = fs.readFileSync(classFile, 'utf-8');
                    if (/"music"/i.test(raw)) mod = 'music';
                    else if (/"tts"/i.test(raw)) mod = 'tts';
                    else if (/"(stt|asr)"/i.test(raw)) mod = 'stt';
                    else if (/"video"/i.test(raw)) mod = 'video';
                    else if (/"(image|text-to-image)"/i.test(raw)) mod = 'image';
                    else if (/"rerank"/i.test(raw)) mod = 'rerank';
                    else if (/"(embeddings|embed)"/i.test(raw)) mod = 'embed';
                }
                catch { /* ignore */ }
            }
            if (!mod) {
                const low = ent.name.toLowerCase();
                if (low.includes('musicgen') || low.includes('audioldm')) mod = 'music';
                else if (low.includes('tts') || low.includes('piper')) mod = 'tts';
                else if (low.includes('asr') || low.includes('whisper')) mod = 'stt';
                else if (low.includes('video') || low.includes('wan') || low.includes('ltx')) mod = 'video';
                else if (low.includes('image') || low.includes('flux') || low.includes('sd')) mod = 'image';
                else if (low.includes('rerank')) mod = 'rerank';
                else if (low.includes('bge') || low.includes('embed')) mod = 'embed';
                else mod = 'llm';
            }
            for (const pkg of packagesForModality(mod, weightsDir))
                out.add(pkg);
        }
    }
    catch { /* ignore */ }
    return [...out];
}

export async function installLocalPythonDeps(packages = [], { rootDir = process.cwd(), upgradeRocmGfx1151 = false } = {}) {
    let clean = [...new Set((Array.isArray(packages) ? packages : [packages])
        .map(s => String(s || '').trim().toLowerCase())
        .filter(p => ALLOWED_PYTHON_DEPS.has(p)))];

    // Всегда разворачиваем изолированный #runtime/venv, чтобы не зависеть от системного Python и прав администратора
    let uv = '';
    const venvPy = runtimeVenvPython(rootDir);
    if (!isValidRuntimeVenv(rootDir) || !(await probePython(venvPy, []))) {
        try {
            _pythonProvisionState = {
                active: true,
                stage: 'Развёртывание изолированной среды Python 3.11…',
                packages: clean,
                startedAt: _pythonProvisionState.startedAt || Date.now(),
                lastError: '',
            };
            const rt = await ensureLocalPythonRuntime(rootDir);
            uv = rt.uv || '';
        }
        catch (e) {
            const msg = makePythonMissingError(String(e?.message || e)).message;
            _pythonProvisionState = { active: false, stage: '', packages: [], startedAt: 0, lastError: msg };
            return { ok: false, error: msg };
        }
    }

    const py = await resolvePythonCommandAsync(rootDir);
    if (!py)
        return { ok: false, error: makePythonMissingError().message };

    if (!clean.length)
        clean = ['torch', 'transformers', 'accelerate', 'safetensors'];

    const usesOnnxOnly = (clean.some(p => p.startsWith('onnxruntime')) || clean.includes('piper-tts')) && !clean.includes('torch') && !upgradeRocmGfx1151;
    if (!usesOnnxOnly && !clean.includes('torch') && clean.some(p => p !== 'safetensors' && p !== 'numpy'))
        clean.unshift('torch');

    if (!uv) {
        const localUv = path.join(runtimeRoot(rootDir), 'uv', os.platform() === 'win32' ? 'uv.exe' : 'uv');
        if (fs.existsSync(localUv))
            uv = localUv;
        else
            uv = await ensureUvBinary(rootDir).catch(() => '');
    }

    const { env: proxyEnv } = buildProxyEnv(rootDir);
    // Без uv установка идёт через `python -m pip`: если pip нет — пробуем ensurepip, иначе понятная ошибка вместо сырого `No module named pip`.
    if (!uv && !(await pythonHasPip(py.cmd, py.args))) {
        await runSpawnCapture(py.cmd, [...py.args, '-m', 'ensurepip', '--upgrade'], 120000, proxyEnv);
        if (!(await pythonHasPip(py.cmd, py.args))) {
            const msg = `Не удалось подготовить Python-пакеты (${clean.join(', ')}): у интерпретатора ${py.cmd} нет pip. Установите пакеты python3-venv и python3-pip либо обеспечьте доступ к GitHub для загрузки uv.`;
            _pythonProvisionState = { active: false, stage: '', packages: clean, startedAt: 0, lastError: msg };
            return { ok: false, packages: clean, error: msg };
        }
    }
    const rtDir = runtimeRoot(rootDir);
    fs.mkdirSync(rtDir, { recursive: true });
    const ovrFile = path.join(rtDir, 'uv-overrides.txt');

    const alreadyHasRocm = hasRocmGfx1151InVenvSync(rootDir);
    const wantRocmGfx1151 = (upgradeRocmGfx1151 || alreadyHasRocm || isStrixHaloGfx1151Host(rootDir))
        && (clean.includes('torch') || alreadyHasRocm)
        && Date.now() > _rocmUpgradeCooldownUntil;

    const runInstallAttempt = async (useRocm) => {
        const overrides = [
            'transformers>=4.57.3,<4.58.0',
            'accelerate>=1.12.0',
        ];
        let installList = [...clean];
        let indexArgs = [];
        if (useRocm) {
            overrides.push(
                `torch==${ROCM_GFX1151_TORCH_VERSION}`,
                `torchaudio==${ROCM_GFX1151_TORCH_VERSION}`,
            );
            installList = installList.flatMap(p => p === 'torch'
                ? [
                    `torch==${ROCM_GFX1151_TORCH_VERSION}`,
                    `torchaudio==${ROCM_GFX1151_TORCH_VERSION}`,
                    `rocm-sdk-core==${ROCM_GFX1151_SDK_VERSION}`,
                    `rocm-sdk-libraries-gfx1151==${ROCM_GFX1151_SDK_VERSION}`,
                ]
                : [p]);
            indexArgs = [
                '--extra-index-url', AMD_ROCM_GFX1151_WHL_INDEX,
                '--index-strategy', 'unsafe-best-match',
            ];
        }
        else if (os.platform() === 'linux' && clean.includes('torch')) {
            // На обычном Linux без GPU-индекса фиксируем лёгкий CPU-индекс PyTorch (вместо 2.8 ГБ NVIDIA CUDA)
            indexArgs = ['--extra-index-url', 'https://download.pytorch.org/whl/cpu'];
        }
        try { fs.writeFileSync(ovrFile, overrides.join('\n') + '\n', 'utf-8'); }
        catch { /* ignore */ }

        const baseStage = useRocm
            ? `Установка GPU-ускорения AMD ROCm (gfx1151 iGPU) и пакетов (${clean.join(', ')})`
            : `Автоматическая установка пакетов (${clean.join(', ')})`;
        const attemptStart = Date.now();
        let currentDetail = 'подключение к репозиторию пакетов…';
        const updateLiveStage = () => {
            const elapsedSec = Math.max(1, Math.round((Date.now() - attemptStart) / 1000));
            _pythonProvisionState = {
                ..._pythonProvisionState,
                active: true,
                stage: `${baseStage} — ${currentDetail} (⏱ ${elapsedSec} с)`,
                packages: clean,
            };
        };
        updateLiveStage();
        const liveTimer = setInterval(updateLiveStage, 1000);
        liveTimer.unref?.();
        const onLine = (line) => {
            const summary = summarizeInstallActivityLine(line);
            if (summary) {
                currentDetail = summary;
                updateLiveStage();
            }
        };

        try {
            if (uv && isValidRuntimeVenv(rootDir)) {
                const ovrArgs = fs.existsSync(ovrFile) ? ['--override', ovrFile] : [];
                return await runSpawnCapture(uv, ['pip', 'install', '--python', venvPy, '--upgrade', ...ovrArgs, ...indexArgs, ...installList], 900000, proxyEnv, onLine);
            }
            const pipIndexArgs = useRocm ? ['--extra-index-url', AMD_ROCM_GFX1151_WHL_INDEX] : indexArgs;
            return await runSpawnCapture(py.cmd, [...py.args, '-m', 'pip', 'install', '--upgrade', '--progress-bar', 'off', ...pipIndexArgs, ...installList], 900000, proxyEnv, onLine);
        }
        finally {
            clearInterval(liveTimer);
        }
    };

    let res = await runInstallAttempt(wantRocmGfx1151);
    if (!res.ok && wantRocmGfx1151) {
        // Если индекс AMD ROCm временно недоступен — ставим кулдаун, НО НИКОГДА не перезаписываем уже установленный ROCm venv на CPU-torch.
        _rocmUpgradeCooldownUntil = Date.now() + 30 * 60 * 1000;
        if (!upgradeRocmGfx1151 && !alreadyHasRocm)
            res = await runInstallAttempt(false);
    }

    if (res.ok) {
        if (wantRocmGfx1151 && Date.now() > _rocmUpgradeCooldownUntil) {
            try {
                fs.writeFileSync(path.join(rtDir, 'venv', '.rocm-gfx1151-ok'), ROCM_GFX1151_TORCH_VERSION, 'utf-8');
            }
            catch { /* ignore */ }
        }
        closeInferWorker();
        resetPythonCache();
        _pythonProvisionState = { active: false, stage: '', packages: [], startedAt: 0, lastError: '' };
        return { ok: true, packages: clean, rocmGfx1151: wantRocmGfx1151 && Date.now() > _rocmUpgradeCooldownUntil, log: res.out };
    }
    const rawErr = (res.err || res.out || `Установка завершилась с кодом ${res.code}`).trim();
    const isOffline = /Failed to fetch|Temporary failure|ConnectionError|ConnectTimeout|ENOTFOUND|network/i.test(rawErr);
    const finalErr = isOffline
        ? `Нет доступа к сети для автоматической установки пакетов (${clean.join(', ')}). Подключите интернет один раз или перенесите готовую папку MODELS/Local/$provider/#runtime/.`
        : rawErr;
    _pythonProvisionState = { active: false, stage: '', packages: [], startedAt: 0, lastError: finalErr };
    return { ok: false, packages: clean, error: finalErr };
}

/**
 * Единая сериализованная точка автоподготовки Python 3.11 + нужных библиотек под модальность модели.
 * Если параллельно пришло несколько вызовов — все они ждут одну общую установку (до 10 минут).
 */
export async function ensurePythonForModality(modality = 'llm', { weightsDir = '', extraPackages = [], upgradeRocmGfx1151 = false, rootDir = process.cwd() } = {}) {
    if (_autoProvisionOverride)
        return _autoProvisionOverride(modality, { weightsDir, extraPackages, upgradeRocmGfx1151, rootDir });

    const allInstalledPkgs = (!process.env.NODE_TEST_CONTEXT && !_autoProvisionOverride)
        ? collectPackagesForAllInstalledModelsSync(rootDir)
        : [];
    const targetPkgs = [...new Set([
        ...packagesForModality(modality, weightsDir),
        ...allInstalledPkgs,
        ...(Array.isArray(extraPackages) ? extraPackages : []),
    ])];

    const runTask = async () => {
        _pythonProvisionState = {
            active: true,
            stage: upgradeRocmGfx1151
                ? 'Установка GPU-ускорения AMD ROCm (gfx1151 iGPU) для PyTorch…'
                : `Подготовка среды Python (${targetPkgs.join(', ')})…`,
            packages: targetPkgs,
            startedAt: Date.now(),
            lastError: '',
        };
        try {
            return await installLocalPythonDeps(targetPkgs, { rootDir, upgradeRocmGfx1151 });
        }
        finally {
            if (_pythonProvisionState.active) {
                _pythonProvisionState = { ..._pythonProvisionState, active: false, stage: '' };
            }
        }
    };

    if (_pythonProvisionPromise) {
        await _pythonProvisionPromise.catch(() => null);
    }
    const p = runTask();
    _pythonProvisionPromise = p;
    try {
        return await p;
    }
    finally {
        if (_pythonProvisionPromise === p)
            _pythonProvisionPromise = null;
    }
}

/**
 * Шаг после установки модели из Маркетплейса: подготовить среду Python под её модальность
 * (`capabilities`/`modality` карточки модели), чтобы модель заработала сразу.
 */
export async function ensureModelPythonRuntime({ targetDir = '', moduleId = '', rootDir = process.cwd() } = {}) {
    try {
        if (!targetDir)
            return { ok: false, error: 'Не указана папка установленной модели' };
        let metaDir = '';
        try {
            const meta = fs.readdirSync(targetDir, { withFileTypes: true }).find(e => e.isDirectory() && e.name.startsWith('$'));
            if (meta)
                metaDir = meta.name;
        }
        catch { /* ignore */ }
        if (!metaDir)
            return { ok: false, error: 'В папке установленной модели нет метапапки класса' };
        const classFile = path.join(targetDir, metaDir, 'class.js');
        let clsObj = null;
        let raw = '';
        if (fs.existsSync(classFile)) {
            raw = fs.readFileSync(classFile, 'utf-8');
            // Штатный разбор class.js (любое JS-оформление: одинарные кавычки, комментарии), затем JSON-fallback.
            try {
                const importScript = globalThis.FS?.$class?.importScript;
                if (typeof importScript === 'function') {
                    const parsed = await importScript.call(globalThis.FS.$class, raw, classFile);
                    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed))
                        clsObj = parsed;
                }
            }
            catch { clsObj = null; }
            if (!clsObj) {
                try { clsObj = JSON.parse(raw.replace(/^[^{]*/, '').replace(/;\s*$/, '')); }
                catch { clsObj = null; }
            }
        }
        const caps = Array.isArray(clsObj?.capabilities) ? clsObj.capabilities : [];
        const clsModality = typeof clsObj?.modality === 'string' ? clsObj.modality : '';
        let modality = pythonModalityForCapabilities(caps, clsModality, moduleId);
        if (!caps.length && !clsModality) {
            // Нестрогий разбор, если class.js не разобрался: capabilities/modality в одинарных или двойных кавычках.
            const has = (re) => re.test(raw);
            if (has(/['"]music['"]/i)) modality = 'music';
            else if (has(/['"]tts['"]/i)) modality = 'tts';
            else if (has(/['"](stt|asr)['"]/i)) modality = 'stt';
            else if (has(/['"]video['"]/i)) modality = 'video';
            else if (has(/['"](image|text-to-image)['"]/i)) modality = 'image';
            else if (has(/['"](embeddings|embed)['"]/i)) modality = 'embed';
            else if (has(/['"]rerank['"]/i)) modality = 'rerank';
        }
        const weightsDir = path.join(targetDir, metaDir, '#weights');
        const prov = await ensurePythonForModality(modality, { weightsDir, rootDir });
        if (prov && prov.ok === false)
            return { ok: false, error: prov.error || 'не удалось подготовить среду Python' };
        return { ok: true, skipped: false, ...(prov || {}) };
    }
    catch (e) {
        return { ok: false, error: String(e?.message || e) };
    }
}

let _warmupPromise = null;
let _warmupState = { active: false, startedAt: 0, finishedAt: 0, warmed: [], error: '' };

export function getLocalWarmupState() {
    return { ..._warmupState };
}

export async function getLoadedLocalModelsStatus(rootDir = process.cwd()) {
    const workerAlive = Boolean(_workerProc && !_workerProc.killed && _workerReady);
    if (!workerAlive) {
        return {
            workerAlive: false,
            cuda: hasRocmGfx1151InVenvSync(rootDir),
            deviceName: '',
            loadedModels: [],
        };
    }
    try {
        const res = await runWorkerOpOnce({ op: 'status' }, 3500);
        return {
            workerAlive: true,
            cuda: Boolean(res?.cuda),
            deviceName: String(res?.deviceName || ''),
            freeRamGb: Number(res?.freeRamGb) || 0,
            loadedModels: Array.isArray(res?.loadedModels) ? res.loadedModels : [],
        };
    }
    catch {
        return {
            workerAlive,
            cuda: hasRocmGfx1151InVenvSync(rootDir),
            deviceName: '',
            loadedModels: [],
        };
    }
}

function detectInstalledHotModelsForWarmup(rootDir = process.cwd()) {
    const localDir = localRootDir(rootDir);
    if (!fs.existsSync(localDir))
        return { hasFlash: false, hot: [] };
    let hasFlash = false;
    const hot = [];
    try {
        for (const ent of fs.readdirSync(localDir, { withFileTypes: true })) {
            if (!ent.isDirectory() || ent.name.startsWith('$') || ent.name.startsWith('#') || ent.name.startsWith('.'))
                continue;
            const aiDir = path.join(localDir, ent.name, '$ai');
            const weightsDir = path.join(aiDir, '#weights');
            if (!fs.existsSync(weightsDir))
                continue;
            const wInsp = inspectWeightsDirectorySync(weightsDir);
            if (!wInsp.hasReadyWeights || wInsp.incompatibleOnPlatform)
                continue;
            const classFile = path.join(aiDir, 'class.js');
            let raw = '';
            let enabled = true;
            if (fs.existsSync(classFile)) {
                try {
                    raw = fs.readFileSync(classFile, 'utf-8');
                    if (/"enabled"\s*:\s*false/i.test(raw))
                        enabled = false;
                }
                catch { /* ignore */ }
            }
            if (!enabled)
                continue;
            if (ent.name === 'Qwen3.8-Flash-Next' || wInsp.hasGguf || wInsp.hasBuboManifest || /"protocol"\s*:\s*"halogen"/i.test(raw)) {
                hasFlash = true;
                continue;
            }
            const hay = `${ent.name} ${raw}`.toLowerCase();
            let mod = 'llm';
            if (/"music"/i.test(raw) || hay.includes('musicgen') || hay.includes('audioldm')) mod = 'music';
            else if (/"video"/i.test(raw) || /\b(ltx|wan2|hunyuan[-_.]?video|cogvideo)\b/.test(hay)) mod = 'video';
            else if (/"(image|text-to-image)"/i.test(raw) || hay.includes('z-image') || hay.includes('flux')) mod = 'image';
            else if (/"(tts|voice)"/i.test(raw) || hay.includes('silero') || hay.includes('tts') || hay.includes('kokoro') || hay.includes('piper')) mod = 'tts';
            else if (/"(stt|asr)"/i.test(raw) || hay.includes('asr') || hay.includes('whisper')) mod = 'stt';
            else if (/"rerank"/i.test(raw) || hay.includes('rerank')) mod = 'rerank';
            else if (/"(embeddings|embed)"/i.test(raw) || hay.includes('bge-m3') || hay.includes('embed')) mod = 'embed';
            if (mod === 'image' || mod === 'video' || mod === 'music')
                continue; // тяжёлая диффузия грузится по требованию и выгружается через 10 мин простоя
            hot.push({ id: ent.name, modality: mod, weightsDir });
        }
    }
    catch { /* ignore */ }
    // Приоритет прогрева: быстрые классификатор/RAG/речь -> LLM 4B
    const prio = { embed: 1, rerank: 2, tts: 3, stt: 4, llm: 5 };
    hot.sort((a, b) => (prio[a.modality] || 9) - (prio[b.modality] || 9));
    return { hasFlash, hot };
}

/**
 * Неблокирующий фоновый прогрев при старте сервера WORK:
 *  1) Запускает/прогревает `Qwen3.8-Flash-Next` в `Halowin Bubo` (Always-Hot);
 *  2) Если развёрнута Python-среда, последовательно прогревает горячие модели (`0.6B`, `4B`, `ASR`, `BGE-M3`, `BGE-Reranker`, `Silero`).
 */
export async function warmupLocalAiSuite({ rootDir = process.cwd() } = {}) {
    if (process.env.NODE_TEST_CONTEXT || process.env.WORK_DISABLE_AUTO_WARMUP === '1')
        return { skipped: true };
    if (_warmupPromise)
        return _warmupPromise;

    const run = async () => {
        _warmupState = { active: true, startedAt: Date.now(), finishedAt: 0, warmed: [], error: '' };
        try {
            const { hasFlash, hot } = detectInstalledHotModelsForWarmup(rootDir);
            if (hasFlash) {
                try {
                    const be = await ensureHalogenBackendRunning({ rootDir, waitTimeoutMs: 240000 });
                    if (be?.ready)
                        _warmupState.warmed.push('Qwen3.8-Flash-Next');
                }
                catch { /* не роняем сервер при холодном старте */ }
            }
            if (hot.length && process.env.WORK_DISABLE_AUTO_PYTHON !== '1') {
                const py = await resolvePythonCommandAsync(rootDir).catch(() => null);
                if (py) {
                    for (const item of hot) {
                        await new Promise(r => setTimeout(r, 300).unref?.());
                        try {
                            const res = await runWorkerOp({
                                op: 'warmup',
                                modality: item.modality,
                                weightsDir: item.weightsDir,
                            }, 180000);
                            if (res?.ok && !res?.skipped)
                                _warmupState.warmed.push(item.id);
                        }
                        catch { /* прогрев не должен блокировать остальные модели */ }
                    }
                }
            }
        }
        catch (e) {
            _warmupState.error = String(e?.message || e);
        }
        finally {
            _warmupState.active = false;
            _warmupState.finishedAt = Date.now();
        }
        return { ..._warmupState };
    };

    _warmupPromise = run().finally(() => {
        _warmupPromise = null;
    });
    return _warmupPromise;
}

export const localEngine = Object.freeze({
    streamChat: localStreamChat,
    embed: localEmbed,
    rerank: localRerank,
    generateImage: localGenerateImage,
    generateVideo: localGenerateVideo,
    generateMusic: localGenerateMusic,
    speak: localSpeak,
    transcribe: localTranscribe,
    decide: localDecide,
    checkDeps: checkLocalPythonDeps,
    installDeps: installLocalPythonDeps,
    ensureForModality: ensurePythonForModality,
    getProvisionState: getPythonProvisionState,
    getLoadedStatus: getLoadedLocalModelsStatus,
    warmupSuite: warmupLocalAiSuite,
    getWarmupState: getLocalWarmupState,
});
