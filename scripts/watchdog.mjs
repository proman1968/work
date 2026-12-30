#!/usr/bin/env node
/**
 * Фоновый супервизор (watchdog) процесса ODANT-WORK:
 *  - --start  : запустить watchdog в фоне (detached, без консоли) и дождаться порта WORK
 *  - --stop   : поставить маркер ручной остановки (#system/work.stopped), остановить сервис/задачу ОС, watchdog и сервер
 *  - --run    : цикл супервизора (перезапуск при падении с backoff, поддержка #system/restart-request.json)
 *  - --boot   : запуск супервизора из автозагрузки ОС (сбрасывает старый маркер остановки)
 *  - --status : вывести статус процесса, watchdog и порта
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import childProcess from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { rootSystemDir } from '../sources/host/system-dir.js';
import { resolveNodeRuntime, resolveAutostartConfig, wrapperPathOf } from './runtime-config.mjs';

export const RESTART_EXIT_CODE = 75;
const MAX_LOG_BYTES = 10 * 1024 * 1024;
const BACKOFF_MS = [3000, 5000, 10000, 20000, 30000];
const HEALTHY_RUN_MS = 60_000;

export function resolveWorkRoot(explicitRoot = '') {
    if (explicitRoot)
        return path.resolve(explicitRoot);
    return path.resolve(process.cwd());
}

function readJsonVersion(file) {
    try {
        return String(JSON.parse(fs.readFileSync(file, 'utf8'))?.version || '');
    }
    catch {
        return '';
    }
}

export function resolveEntryScript(workRoot, { pkgRoot = path.resolve(import.meta.dirname, '..') } = {}) {
    const localRun = path.join(workRoot, 'run.mjs');
    const pkgRun = path.join(pkgRoot, 'run.mjs');
    // Watchdog запущен из пакета odant-work, установленного отдельно от рабочей папки
    // (node_modules родительского портала / npx): если версия пакета отличается от версии
    // поставки в workRoot (#system/package-manifest.json), запускаем run.mjs пакета —
    // он сам синхронизирует рабочую директорию через applyUpdateFromDirectory().
    if (workRoot !== pkgRoot && fs.existsSync(pkgRun)) {
        const pkgVersion = readJsonVersion(path.join(pkgRoot, 'package.json'));
        const manifestFile = path.join(rootSystemDir(workRoot), 'package-manifest.json');
        const altManifestFile = path.join(workRoot, '#system', 'package-manifest.json');
        const installedVersion = readJsonVersion(fs.existsSync(manifestFile) ? manifestFile : altManifestFile);
        if (pkgVersion && installedVersion !== pkgVersion)
            return pkgRun;
    }
    if (fs.existsSync(localRun))
        return localRun;
    if (fs.existsSync(pkgRun))
        return pkgRun;
    const nmRun = path.join(workRoot, 'node_modules', 'odant-work', 'run.mjs');
    if (fs.existsSync(nmRun))
        return nmRun;
    return localRun;
}

export function resolveWorkPort(workRoot, env = process.env) {
    try {
        const cfgFile = path.join(workRoot, 'config.json');
        if (fs.existsSync(cfgFile)) {
            const cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
            const p = Number(cfg?.PORT);
            if (Number.isInteger(p) && p > 0)
                return p;
        }
    }
    catch { /* ignore */ }
    const envPort = Number(env.WORK_PORT);
    return (Number.isInteger(envPort) && envPort > 0) ? envPort : 8001;
}

export function pathsOf(workRoot) {
    const sysDir = rootSystemDir(workRoot);
    return {
        sysDir,
        watchdogPid: path.join(sysDir, 'watchdog.pid'),
        runPid: path.join(sysDir, 'run.pid'),
        stoppedMarker: path.join(sysDir, 'work.stopped'),
        restartRequest: path.join(sysDir, 'restart-request.json'),
        logFile: path.join(sysDir, 'work-server.log'),
    };
}

/**
 * Параметры health-check живого процесса (ловим зависание event loop, а не только выход):
 * по умолчанию включён — раз в минуту HTTP-пинг, 3 неудачи подряд → принудительный перезапуск;
 * после старта процесса даётся пауза graceMs на загрузку. `WORK_HEALTHCHECK=0` — выключить.
 */
export function resolveHealthCheckConfig(env = process.env) {
    const off = env.WORK_HEALTHCHECK === '0' || env.WORK_HEALTHCHECK === 'false';
    const intervalMs = Math.max(5000, Number(env.WORK_HEALTHCHECK_MS) || 60_000);
    const graceRaw = env.WORK_HEALTHCHECK_GRACE_MS;
    const graceMs = graceRaw !== undefined && graceRaw !== '' && Number.isFinite(Number(graceRaw))
        ? Math.max(0, Number(graceRaw))
        : 60_000;
    return {
        enabled: !off,
        intervalMs,
        timeoutMs: Math.min(intervalMs, Math.max(500, Number(env.WORK_HEALTHCHECK_TIMEOUT_MS) || 5000)),
        fails: Math.max(1, Math.min(20, Number(env.WORK_HEALTHCHECK_FAILS) || 3)),
        graceMs,
    };
}

/**
 * Флаги node для дочернего процесса из окружения watchdog:
 * `WORK_INSPECT=1` → `--inspect=127.0.0.1:<WORK_INSPECT_PORT||9229>` (NODE_OPTIONS watchdog вырезает),
 * `WORK_HEAP_MB=8192` → `--max-old-space-size=8192`.
 */
export function buildChildNodeArgs(env = process.env) {
    const args = [];
    if (env.WORK_INSPECT === '1' || env.WORK_INSPECT === 'true') {
        const port = Number(env.WORK_INSPECT_PORT) || 9229;
        args.push(`--inspect=127.0.0.1:${port}`);
    }
    const heapMb = Number(env.WORK_HEAP_MB);
    if (Number.isInteger(heapMb) && heapMb >= 512 && heapMb <= 65536)
        args.push(`--max-old-space-size=${heapMb}`);
    return args;
}

/**
 * Решение супервизора после выхода ребёнка:
 * 'stop' — штатная остановка (маркер work.stopped); 'restart-now' — запрошен перезапуск
 * (restart-request.json или код 75); 'restart' — перезапуск с backoff (в т.ч. код 0 без маркера
 * остановки: сервер не должен «исчезать» и лежать до ручного старта).
 */
export function classifyExit({ exitCode, exitSignal = null, stopped = false, restartRequest = false, restartReason = '' } = {}) {
    if (stopped)
        return 'stop';
    // Перезапуск по охране heap — с backoff, как аварийный (антицикл при стойком превышении порога).
    if (restartRequest && restartReason === 'heap_guard')
        return 'restart';
    if (restartRequest || exitCode === RESTART_EXIT_CODE)
        return 'restart-now';
    return 'restart';
}

/**
 * Идёт ли сейчас снятие heap-снимка (.data/heap-snapshot.busy с pid процесса): в это время
 * event loop намеренно заблокирован, health-check паузу не штрафует. Устаревший маркер мёртвого pid убирается.
 */
export function isHeapSnapshotBusy(workRoot = resolveWorkRoot(), { expectedPid = 0, maxAgeMs = 10 * 60_000 } = {}) {
    try {
        const f = path.join(workRoot, '.data', 'heap-snapshot.busy');
        if (!fs.existsSync(f))
            return false;
        const st = fs.statSync(f);
        const pid = Number(String(fs.readFileSync(f, 'utf8')).trim());
        const invalid = !Number.isInteger(pid) || pid <= 0 || (expectedPid && pid !== expectedPid);
        const stale = invalid
            || (Date.now() - st.mtimeMs > maxAgeMs)
            || !isPidAlive(pid);
        if (stale) {
            try { fs.rmSync(f, { force: true }); } catch { /* ignore */ }
            return false;
        }
        return true;
    }
    catch {
        return false;
    }
}

export function isPidAlive(pid) {
    const n = Number(pid);
    if (!Number.isInteger(n) || n <= 0)
        return false;
    try {
        process.kill(n, 0);
        return true;
    }
    catch (err) {
        return err?.code === 'EPERM';
    }
}

export function readPidFile(filePath) {
    try {
        if (!fs.existsSync(filePath))
            return 0;
        const raw = fs.readFileSync(filePath, 'utf8').trim();
        if (!raw)
            return 0;
        if (raw.startsWith('{')) {
            const parsed = JSON.parse(raw);
            const pid = Number(parsed?.pid);
            return Number.isInteger(pid) && pid > 0 ? pid : 0;
        }
        const pid = Number(raw);
        return Number.isInteger(pid) && pid > 0 ? pid : 0;
    }
    catch {
        return 0;
    }
}

export function isPortOpen(port, host = '127.0.0.1', timeoutMs = 1000) {
    return new Promise((resolve) => {
        const sock = net.createConnection({ host, port });
        let done = false;
        const finish = (v) => {
            if (done)
                return;
            done = true;
            try { sock.destroy(); } catch { /* ignore */ }
            resolve(v);
        };
        sock.setTimeout(timeoutMs);
        sock.once('connect', () => finish(true));
        sock.once('timeout', () => finish(false));
        sock.once('error', () => finish(false));
    });
}

export function checkHttpReady(port, host = '127.0.0.1', timeoutMs = 1500) {
    return new Promise((resolve) => {
        const req = http.get({ host, port, path: '/favicon.ico', timeout: timeoutMs }, (res) => {
            res.resume();
            resolve(res.statusCode > 0 && res.statusCode < 500);
        });
        req.on('timeout', () => { req.destroy(); resolve(false); });
        req.on('error', () => resolve(false));
    });
}

function rotateLogIfNeeded(logFile) {
    try {
        if (!fs.existsSync(logFile))
            return;
        const st = fs.statSync(logFile);
        if (st.size < MAX_LOG_BYTES)
            return;
        const prev = logFile + '.1';
        try { fs.rmSync(prev, { force: true }); } catch { /* ignore */ }
        fs.renameSync(logFile, prev);
    }
    catch { /* ignore */ }
}

function appendLog(logFile, msg) {
    try {
        fs.mkdirSync(path.dirname(logFile), { recursive: true });
        rotateLogIfNeeded(logFile);
        fs.appendFileSync(logFile, `[${new Date().toISOString()}] ${msg}\n`, 'utf8');
    }
    catch { /* ignore */ }
}

function listPortListeningPids(port) {
    const outPids = new Set();
    if (!port)
        return outPids;
    try {
        if (process.platform === 'win32') {
            const out = childProcess.execSync(`netstat -ano | findstr :${port}`, {
                encoding: 'utf8',
                stdio: ['ignore', 'pipe', 'ignore'],
            });
            for (const line of out.split(/\r?\n/)) {
                const m = line.trim().match(new RegExp(`:${port}\\s+\\S+\\s+LISTENING\\s+(\\d+)$`, 'i'));
                const pid = m ? Number(m[1]) : 0;
                if (Number.isInteger(pid) && pid > 0 && pid !== process.pid)
                    outPids.add(pid);
            }
        }
        else {
            const cmds = [
                `lsof -tiTCP:${port} -sTCP:LISTEN`,
                `fuser ${port}/tcp`,
            ];
            for (const cmd of cmds) {
                try {
                    const out = childProcess.execSync(cmd, {
                        encoding: 'utf8',
                        stdio: ['ignore', 'pipe', 'ignore'],
                    });
                    for (const tok of out.split(/\s+/)) {
                        const pid = Number(tok.trim());
                        if (Number.isInteger(pid) && pid > 0 && pid !== process.pid)
                            outPids.add(pid);
                    }
                    if (outPids.size)
                        break;
                }
                catch { /* try next */ }
            }
        }
    }
    catch { /* ignore */ }
    return outPids;
}

async function terminatePid(pid, timeoutMs = 5000) {
    if (!isPidAlive(pid) || pid === process.pid)
        return true;
    try {
        process.kill(pid, 'SIGTERM');
    }
    catch { /* ignore */ }
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        if (!isPidAlive(pid))
            return true;
        await new Promise(r => setTimeout(r, 150));
    }
    try {
        if (process.platform === 'win32')
            childProcess.execSync(`taskkill /PID ${pid} /T /F`, { stdio: 'ignore' });
        else
            process.kill(pid, 'SIGKILL');
    }
    catch { /* ignore */ }
    return !isPidAlive(pid);
}

function stopSystemAutostartUnitIfRunning(workRoot) {
    try {
        if (process.platform === 'linux' && fs.existsSync('/run/systemd/system')) {
            for (const cmd of [
                'systemctl is-active --quiet odant-work && systemctl stop odant-work',
                'systemctl --user is-active --quiet odant-work && systemctl --user stop odant-work',
            ]) {
                try { childProcess.execSync(cmd, { stdio: 'ignore' }); } catch { /* ignore */ }
            }
        }
        else if (process.platform === 'win32') {
            // Owner-aware: служба WinSW останавливается через SCM, задача - через Планировщик.
            const cfg = resolveAutostartConfig(workRoot);
            if (cfg?.type === 'service') {
                const wrapper = wrapperPathOf(workRoot);
                try { childProcess.execSync(`"${wrapper}" stop`, { stdio: 'ignore' }); } catch { /* ignore */ }
            }
            try {
                childProcess.execSync('schtasks /End /TN "ODANT-WORK"', { stdio: 'ignore' });
            }
            catch { /* ignore */ }
        }
        else if (process.platform === 'darwin') {
            // LaunchAgent с KeepAlive сам перезапустит watchdog — снимаем задачу на время ручной остановки
            // (plist остаётся на диске и снова загрузится при следующем входе в систему).
            const plist = path.join(os.homedir(), 'Library', 'LaunchAgents', 'org.odant.work.plist');
            if (fs.existsSync(plist)) {
                try { childProcess.execSync(`launchctl unload "${plist}"`, { stdio: 'ignore' }); } catch { /* ignore */ }
            }
        }
    }
    catch { /* ignore */ }
}

export function backoffForAttempt(attempt) {
    const idx = Math.max(0, Math.min(BACKOFF_MS.length - 1, attempt));
    return BACKOFF_MS[idx];
}

export async function runSupervisor({ workRoot = resolveWorkRoot(), boot = false } = {}) {
    const p = pathsOf(workRoot);
    fs.mkdirSync(p.sysDir, { recursive: true });

    // Приватный рантайм (bin/node.json): prepend каталог node в PATH дочернего сервера,
    // чтобы run.mjs/автообновление находили npm. Нет node.json (npm/npx) — пустой env, прежнее поведение.
    const runtimeEnv = resolveNodeRuntime(workRoot).env;

    const existingWatchdog = readPidFile(p.watchdogPid);
    if (existingWatchdog && existingWatchdog !== process.pid && isPidAlive(existingWatchdog)) {
        appendLog(p.logFile, `[watchdog] уже запущен (pid=${existingWatchdog}), дубликат завершён.`);
        return 0;
    }

    if (boot || !fs.existsSync(p.stoppedMarker)) {
        try { fs.rmSync(p.stoppedMarker, { force: true }); } catch { /* ignore */ }
    }
    try { fs.rmSync(p.restartRequest, { force: true }); } catch { /* ignore */ }

    fs.writeFileSync(p.watchdogPid, JSON.stringify({
        pid: process.pid,
        cwd: workRoot,
        startedAt: new Date().toISOString(),
    }), 'utf8');

    const cleanupPidFile = () => {
        try {
            if (readPidFile(p.watchdogPid) === process.pid)
                fs.rmSync(p.watchdogPid, { force: true });
        }
        catch { /* ignore */ }
    };

    let currentChild = null;
    let stopping = false;
    const handleSignal = (sig) => {
        stopping = true;
        appendLog(p.logFile, `[watchdog] получен сигнал ${sig}, остановка сервера.`);
        try {
            fs.writeFileSync(p.stoppedMarker, JSON.stringify({ pid: process.pid, reason: sig, time: Date.now() }), 'utf8');
        }
        catch { /* ignore */ }
        if (currentChild && !currentChild.killed) {
            try { currentChild.kill('SIGTERM'); } catch { /* ignore */ }
        }
    };
    process.on('SIGINT', () => handleSignal('SIGINT'));
    process.on('SIGTERM', () => handleSignal('SIGTERM'));

    let nextExtraEnv = {};
    let attempt = 0;

    try {
        while (!stopping) {
            if (fs.existsSync(p.stoppedMarker)) {
                appendLog(p.logFile, '[watchdog] найден маркер ручной остановки work.stopped, выход.');
                break;
            }

            // Пересчёт на каждой итерации: после синхронизации из пакета версия манифеста
            // совпадёт с версией пакета и следующий запуск пойдёт уже из локального run.mjs.
            const entryScript = resolveEntryScript(workRoot);
            rotateLogIfNeeded(p.logFile);
            const logFd = fs.openSync(p.logFile, 'a');
            const startedAt = Date.now();
            const childEnv = {
                ...process.env,
                ...runtimeEnv,
                ...nextExtraEnv,
                WORK_WATCHDOG: '1',
            };
            delete childEnv.NODE_OPTIONS;
            nextExtraEnv = {};

            appendLog(p.logFile, `[watchdog] старт сервера: ${entryScript} (attempt=${attempt})`);

            let exitCode = 0;
            let exitSignal = null;
            const hc = resolveHealthCheckConfig(process.env);
            const hcPort = resolveWorkPort(workRoot);
            let healthTimer = null;
            try {
                await new Promise((resolve) => {
                    const child = childProcess.spawn(process.execPath, [...buildChildNodeArgs(childEnv), entryScript], {
                        cwd: workRoot,
                        env: childEnv,
                        windowsHide: true,
                        stdio: ['ignore', logFd, logFd],
                    });
                    currentChild = child;
                    let exited = false;
                    let healthKills = 0;
                    if (hc.enabled) {
                        let checking = false;
                        healthTimer = setInterval(async () => {
                            if (checking || exited || healthKills > 0 || stopping || fs.existsSync(p.stoppedMarker))
                                return;
                            if (Date.now() - startedAt < hc.graceMs)
                                return;
                            if (isHeapSnapshotBusy(workRoot, { expectedPid: child.pid })) {
                                healthKills = 0;
                                return;
                            }
                            checking = true;
                            let ok = false;
                            try { ok = await checkHttpReady(hcPort, '127.0.0.1', hc.timeoutMs); }
                            finally { checking = false; }
                            if (exited || stopping || fs.existsSync(p.stoppedMarker))
                                return;
                            // Снимок мог начаться, пока шёл таймаут проверки — пауза не сбой.
                            if (isHeapSnapshotBusy(workRoot, { expectedPid: child.pid })) {
                                healthKills = 0;
                                return;
                            }
                            if (ok) {
                                healthKills = 0;
                                return;
                            }
                            healthKills++;
                            if (healthKills < hc.fails)
                                return;
                            healthKills = 0;
                            appendLog(p.logFile, `[watchdog] health-check: сервер не ответил ${hc.fails} проверок подряд (порт ${hcPort}) — принудительный перезапуск`);
                            try { child.kill('SIGTERM'); } catch { /* ignore */ }
                            const hard = setTimeout(() => {
                                try { if (!exited) child.kill('SIGKILL'); } catch { /* ignore */ }
                            }, 5000);
                            hard.unref?.();
                        }, hc.intervalMs);
                        healthTimer.unref?.();
                    }
                    child.once('exit', (code, sig) => {
                        exited = true;
                        exitCode = code ?? 1;
                        exitSignal = sig || null;
                        currentChild = null;
                        resolve();
                    });
                    child.once('error', (err) => {
                        exited = true;
                        appendLog(p.logFile, `[watchdog] ошибка запуска child: ${err?.message || err}`);
                        exitCode = 1;
                        currentChild = null;
                        resolve();
                    });
                });
            }
            finally {
                if (healthTimer)
                    clearInterval(healthTimer);
                try { fs.closeSync(logFd); } catch { /* ignore */ }
            }

            const hasRestartReq = fs.existsSync(p.restartRequest);
            let req = null;
            if (hasRestartReq) {
                try { req = JSON.parse(fs.readFileSync(p.restartRequest, 'utf8')); }
                catch { req = null; }
            }
            const decision = classifyExit({
                exitCode,
                exitSignal,
                stopped: Boolean(stopping || fs.existsSync(p.stoppedMarker)),
                restartRequest: hasRestartReq,
                restartReason: req?.reason || '',
            });
            if (decision === 'stop') {
                appendLog(p.logFile, '[watchdog] остановка подтверждена (work.stopped).');
                break;
            }

            // Штатный запрос перезапуска из UI (restart_normal / version_update_restart) или код 75
            if (decision === 'restart-now') {
                if (hasRestartReq) {
                    if (req?.env && typeof req.env === 'object')
                        nextExtraEnv = req.env;
                    try { fs.rmSync(p.restartRequest, { force: true }); } catch { /* ignore */ }
                    appendLog(p.logFile, `[watchdog] штатный перезапуск (reason=${req?.reason || '-'}, code=${exitCode}, sig=${exitSignal || '-'})`);
                }
                else
                    appendLog(p.logFile, `[watchdog] перезапуск по коду ${RESTART_EXIT_CODE}`);
                attempt = 0;
                await new Promise(r => setTimeout(r, 400));
                continue;
            }

            // Сюда попадает и выход по охране heap (reason=heap_guard): запрос снимаем, перезапуск с backoff.
            if (hasRestartReq) {
                if (req?.env && typeof req.env === 'object')
                    nextExtraEnv = req.env;
                try { fs.rmSync(p.restartRequest, { force: true }); } catch { /* ignore */ }
            }
            const livedMs = Date.now() - startedAt;
            if (livedMs >= HEALTHY_RUN_MS)
                attempt = 0;
            const waitMs = backoffForAttempt(attempt);
            attempt++;
            appendLog(p.logFile, `[watchdog] аварийное завершение (reason=${req?.reason || '-'}, code=${exitCode}, sig=${exitSignal || '-'}, uptime=${Math.round(livedMs / 1000)}с). Перезапуск через ${Math.round(waitMs / 1000)}с...`);
            await new Promise(r => setTimeout(r, waitMs));
        }
    }
    finally {
        cleanupPidFile();
    }
    return 0;
}

export async function startDetached({ workRoot = resolveWorkRoot(), timeoutMs = 35_000 } = {}) {
    const p = pathsOf(workRoot);
    const port = resolveWorkPort(workRoot);
    fs.mkdirSync(p.sysDir, { recursive: true });
    try { fs.rmSync(p.stoppedMarker, { force: true }); } catch { /* ignore */ }

    const existingWatchdog = readPidFile(p.watchdogPid);
    const existingServer = readPidFile(p.runPid);
    // Уже под надзором: не плодим второй watchdog, а ждём, пока сервер ответит (если он завис —
    // живой watchdog сам перезапустит его по health-check).
    if (existingWatchdog && isPidAlive(existingWatchdog)) {
        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline) {
            if (await checkHttpReady(port, '127.0.0.1', 1500)) {
                console.log(`ODANT-WORK уже запущен: http://localhost:${port}/ (watchdog PID ${existingWatchdog}, сервер PID ${existingServer || '?'})`);
                return { alreadyRunning: true, port, watchdogPid: existingWatchdog, serverPid: existingServer };
            }
            await new Promise(r => setTimeout(r, 400));
        }
        console.error(`ODANT-WORK: watchdog PID ${existingWatchdog} жив, но сервер на порту ${port} не ответил за ${Math.round(timeoutMs / 1000)}с. Проверьте лог: ${p.logFile}`);
        return { alreadyRunning: true, timeout: true, port, watchdogPid: existingWatchdog };
    }

    const watchdogScript = path.resolve(import.meta.dirname, 'watchdog.mjs');
    const child = childProcess.spawn(process.execPath, [watchdogScript, '--run', `--root=${workRoot}`], {
        cwd: workRoot,
        env: { ...process.env, WORK_WATCHDOG: '1' },
        detached: true,
        windowsHide: true,
        stdio: 'ignore',
    });
    child.unref();

    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        await new Promise(r => setTimeout(r, 400));
        if (await checkHttpReady(port)) {
            const srvPid = readPidFile(p.runPid);
            const wdPid = readPidFile(p.watchdogPid) || child.pid;
            console.log(`ODANT-WORK запущен в фоне: http://localhost:${port}/ (сервер PID ${srvPid || '?'}, watchdog PID ${wdPid})`);
            console.log(`Лог сервера: ${p.logFile}`);
            return { alreadyRunning: false, port, watchdogPid: wdPid, serverPid: srvPid };
        }
    }
    console.error(`ODANT-WORK не ответил на порту ${port} за ${Math.round(timeoutMs / 1000)}с. Проверьте лог: ${p.logFile}`);
    return { alreadyRunning: false, timeout: true, port };
}

export async function stopWork({ workRoot = resolveWorkRoot() } = {}) {
    const p = pathsOf(workRoot);
    const port = resolveWorkPort(workRoot);
    fs.mkdirSync(p.sysDir, { recursive: true });
    fs.writeFileSync(p.stoppedMarker, JSON.stringify({ pid: process.pid, time: Date.now(), reason: 'stop-command' }), 'utf8');
    try { fs.rmSync(p.restartRequest, { force: true }); } catch { /* ignore */ }

    stopSystemAutostartUnitIfRunning(workRoot);

    const wdPid = readPidFile(p.watchdogPid);
    if (wdPid && isPidAlive(wdPid))
        await terminatePid(wdPid, 4000);
    try { fs.rmSync(p.watchdogPid, { force: true }); } catch { /* ignore */ }

    const srvPid = readPidFile(p.runPid);
    if (srvPid && isPidAlive(srvPid))
        await terminatePid(srvPid, 6000);

    for (const pid of listPortListeningPids(port))
        await terminatePid(pid, 4000);

    try { fs.rmSync(p.runPid, { force: true }); } catch { /* ignore */ }

    const stillBusy = await isPortOpen(port, '127.0.0.1', 500);
    if (stillBusy) {
        console.warn(`Предупреждение: порт ${port} всё ещё занят.`);
        return false;
    }
    console.log(`ODANT-WORK остановлен (порт ${port} свободен).`);
    return true;
}

export async function printStatus({ workRoot = resolveWorkRoot() } = {}) {
    const p = pathsOf(workRoot);
    const port = resolveWorkPort(workRoot);
    const wdPid = readPidFile(p.watchdogPid);
    const srvPid = readPidFile(p.runPid);
    const wdAlive = isPidAlive(wdPid);
    const srvAlive = isPidAlive(srvPid);
    const portOpen = await isPortOpen(port);
    console.log(`Каталог WORK: ${workRoot}`);
    console.log(`Порт ${port}: ${portOpen ? 'СЛУШАЕТ' : 'свободен'}`);
    console.log(`Сервер (${p.runPid}): ${srvAlive ? `работает (PID ${srvPid})` : 'остановлен'}`);
    console.log(`Watchdog (${p.watchdogPid}): ${wdAlive ? `работает (PID ${wdPid})` : 'остановлен'}`);
    console.log(`Маркер остановки: ${fs.existsSync(p.stoppedMarker) ? 'да' : 'нет'}`);
    const cfg = resolveAutostartConfig(workRoot);
    console.log(`Автозапуск: ${cfg?.type || 'не настроен (legacy)'}`);
}

const isMain = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (isMain) {
    const args = process.argv.slice(2);
    const rootArg = args.find(a => a.startsWith('--root='))?.slice(7) || '';
    const workRoot = resolveWorkRoot(rootArg);
    if (args.includes('--stop')) {
        const ok = await stopWork({ workRoot });
        process.exit(ok ? 0 : 1);
    }
    else if (args.includes('--status')) {
        await printStatus({ workRoot });
    }
    else if (args.includes('--run') || args.includes('--boot')) {
        const code = await runSupervisor({ workRoot, boot: args.includes('--boot') });
        process.exit(code);
    }
    else {
        const res = await startDetached({ workRoot });
        process.exit(res?.timeout ? 1 : 0);
    }
}
