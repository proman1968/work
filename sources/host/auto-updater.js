// Модуль установки и безопасного автоматического обновления ODANT-WORK через npm
// (sources/host/auto-updater.js).
//
// Ключевые гарантии при обновлении:
//  1. Пользовательские базы данных (*.db*, .data/, .index/, .RAG/), системная папка
//     (#system/, #secret/, config.json, .env*), профили пользователей (USERS/<uid>/),
//     организации (ORGANIZATIONS/<Org>/), веса моделей (#weights/, #adapters/)
//     и рабочие файлы в зонах (DATA, ADMIN, BOSS, USER, work, logs, history) НИКОГДА не перезаписываются
//     и не удаляются.
//  2. Все поставляемые с пакетом классы, модули и хендлеры отслеживаются по контрольным суммам SHA-256
//     в манифесте базовой поставки (#system/package-manifest.json).
//  3. Если пользователь изменил любой класс или файл из поставки (sha256 на диске отличается от
//     эталонного хеша предыдущей версии в манифесте) — пользовательский файл СОХРАНЯЕТСЯ нетронутым,
//     а новая эталонная версия из пакета складывается рядом в #system/updates/upstream-<version>/
//     для возможного сравнения.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { spawn } from 'node:child_process';
import { needsTreeMigration, migrateTreeSync, rewriteWorkPaths } from './tree-migration.js';
import { hasExcludeFromDistroFlagSync } from '../modules/marketplace/index.js';
import { findRootContainersByFlagSync } from '../server/class/scaffold.js';
import { findRootSystemFile, rootSystemPath } from './system-dir.js';
import { MODELS_WORK_ROOT } from '../modules/trainer/paths.js';

const MODELS_DIR = MODELS_WORK_ROOT.slice(1);

export const PACKAGE_NAME = 'odant-work';
export const DEFAULT_NPM_REGISTRY = process.env.WORK_NPM_REGISTRY || 'https://registry.npmjs.org';
export const DEFAULT_CHECK_INTERVAL_MINUTES = 10;
export const MIN_CHECK_INTERVAL_MINUTES = 1;
export const MAX_CHECK_INTERVAL_MINUTES = 24 * 60;
export const DEFAULT_CHECK_INTERVAL_MS = DEFAULT_CHECK_INTERVAL_MINUTES * 60_000;

/**
 * Нормализовать период проверки обновлений в минутах: 1…1440.
 * Пустое, нулевое или некорректное значение → fallback (по умолчанию 10 минут).
 */
export function normalizeCheckIntervalMinutes(value, fallback = DEFAULT_CHECK_INTERVAL_MINUTES) {
    const n = Number(value);
    if (!Number.isFinite(n) || n <= 0)
        return fallback;
    return Math.min(MAX_CHECK_INTERVAL_MINUTES, Math.max(MIN_CHECK_INTERVAL_MINUTES, Math.round(n)));
}

/**
 * Разобрать период проверки: явный intervalMs → WORK_UPDATE_INTERVAL_MINUTES → состояние WORK.
 * Возвращает { minutes, ms, source }, где source: 'explicit' | 'env' | 'state' | 'default'.
 */
export function resolveCheckInterval({ intervalMs, checkIntervalMinutes, env = process.env, hasStateInterval = true } = {}) {
    const explicit = Number(intervalMs);
    if (Number.isFinite(explicit) && explicit > 0)
        return { minutes: Math.round(explicit / 60_000), ms: explicit, source: 'explicit' };
    const envValue = env?.WORK_UPDATE_INTERVAL_MINUTES;
    if (envValue !== undefined && envValue !== '') {
        const envNumber = Number(envValue);
        if (Number.isFinite(envNumber) && envNumber > 0) {
            const minutes = normalizeCheckIntervalMinutes(envNumber);
            return { minutes, ms: minutes * 60_000, source: 'env' };
        }
    }
    const n = Number(checkIntervalMinutes);
    const valid = hasStateInterval && Number.isFinite(n) && n > 0;
    const minutes = normalizeCheckIntervalMinutes(checkIntervalMinutes);
    return { minutes, ms: minutes * 60_000, source: valid ? 'state' : 'default' };
}

/**
 * Период следующей проверки в миллисекундах (см. resolveCheckInterval).
 */
export function resolveCheckIntervalMs(options = {}) {
    return resolveCheckInterval(options).ms;
}

const MANIFEST_FILE_NAME = 'package-manifest.json';
const STATE_FILE_NAME = 'auto-update.json';
const RUNNING_VERSIONS = new Map();

// Состояние демона проверки обновлений (объявлено здесь, чтобы saveAutoUpdateState мог пересоздать таймер).
let updateTimer = null;
let updateBootTimer = null;
let updateStopped = false;
let updateDaemonRoot = '';
let updateReschedule = null;
let updateScheduledPeriodMs = null;
let updateStateWatchPath = '';
let updateStateWatchListener = null;

/**
 * Сравнить две semver-версии (например, "1.0.4" и "1.0.3").
 * Возвращает 1 если a > b, -1 если a < b, 0 если равны.
 */
export function compareSemver(a = '0.0.0', b = '0.0.0') {
    const parse = (v) => String(v || '0.0.0')
        .trim()
        .replace(/^v/i, '')
        .split('-')[0]
        .split('.')
        .map(n => Number.parseInt(n, 10) || 0);
    const pa = parse(a);
    const pb = parse(b);
    for (let i = 0; i < 3; i++) {
        if ((pa[i] || 0) > (pb[i] || 0)) return 1;
        if ((pa[i] || 0) < (pb[i] || 0)) return -1;
    }
    return 0;
}

/**
 * Вычислить SHA-256 файла.
 */
export function sha256File(filePath) {
    const buf = fs.readFileSync(filePath);
    return crypto.createHash('sha256').update(buf).digest('hex');
}

/**
 * Вычислить SHA-256 буфера или строки.
 */
export function sha256Buffer(data) {
    return crypto.createHash('sha256').update(data).digest('hex');
}

/**
 * Нормализовать относительный путь к POSIX-формату без ведущего слэша.
 */
export function normalizeRelPath(relPath) {
    return String(relPath || '')
        .replace(/\\/g, '/')
        .replace(/^\/+/, '');
}

/**
 * Проверить, относится ли относительный путь к защищённым пользовательским данным
 * (базы, #system, настройки, секреты, организации, пользователи, рабочие файлы, веса ИИ).
 */
export function isProtectedUserPath(relPath) {
    const rel = normalizeRelPath(relPath);
    if (!rel) return true;

    // 1. Системные папки, секреты, конфигурация хоста и окружение
    if (rel === '#system' || rel.startsWith('#system/') || rel.includes('/#system/'))
        return true;
    if (rel === '#secret' || rel.startsWith('#secret/') || rel.includes('/#secret/'))
        return true;
    if (rel === 'config.json' || rel === '.env' || rel.startsWith('.env.'))
        return true;

    // 2. Базы данных SQLite, хранилище лицензионного сервера, полнотекстовые и векторные индексы
    if (rel === '.data' || rel.startsWith('.data/'))
        return true;
    if (rel === 'data' || rel.startsWith('data/'))
        return true;
    if (rel === '.index' || rel.startsWith('.index/'))
        return true;
    if (rel.includes('/.RAG/') || rel.endsWith('/.RAG'))
        return true;
    if (/\.(db|db-wal|db-shm|sqlite|sqlite3)$/i.test(rel))
        return true;

    // 3. Веса локальных моделей ИИ, датасеты и обученные адаптеры LoRA,
    //    а также промежуточные загрузки, кэш и рантайм (не входят в базовую поставку)
    if (
        rel.includes('/#weights/') || rel.includes('/#datasets/') || rel.includes('/#adapters/')
        || rel.includes('/#downloads/') || rel.includes('/#cache/') || rel.includes('/#runtime/')
        || rel.includes('/#tmp/')
    )
        return true;
    if (/\.(safetensors|gguf|hgn|hnpw|part|bin|pt|pth|onnx)$/i.test(rel))
        return true;

    // 4. Профили зарегистрированных пользователей (кроме системных метапапок с «$»)
    if (rel.startsWith('USERS/') && !rel.split('/')[1]?.startsWith('$'))
        return true;

    // 5. Организации и проекты пользователей (кроме системных метапапок ORGANIZATIONS/$domain и PROJECTS/$domain)
    if (rel.startsWith('ORGANIZATIONS/') && !rel.startsWith('ORGANIZATIONS/$domain/') && rel !== 'ORGANIZATIONS/$domain')
        return true;
    if (rel.startsWith('PROJECTS/') && !rel.startsWith('PROJECTS/$domain/') && rel !== 'PROJECTS/$domain')
        return true;

    // 6. Примонтированные внешние узлы федерации и установленные плагины (кроме их системных $-метапапок)
    const relSegs = rel.split('/');
    if (relSegs[0] === 'NODES' && relSegs[1] && !relSegs[1].startsWith('$'))
        return true;
    if (relSegs[0] === 'PLUGINS' && relSegs[1] && !relSegs[1].startsWith('$'))
        return true;

    // 7. Рабочие зоны классов, логи, история и задачи пользователей
    if (/\/\$[^/]+\/(DATA|ADMIN|USER|BOSS|work|task|xlsx|docx|pdf|pptx)\//.test('/' + rel))
        return true;
    if (rel.includes('/logs/') || rel.includes('/history/'))
        return true;

    return false;
}

/**
 * Проверить, является ли файл частью системного ядра (движок сервера и фреймворк ODA),
 * которое должно обновляться до новой версии релиза всегда.
 */
const CORE_ROOT_SCRIPTS = new Set([
    'run.mjs',
    'package.json',
    'package-lock.json',
    'start.bat',
    'stop.bat',
    'autostart.bat',
    'start.sh',
    'stop.sh',
    'autostart.sh',
    'scripts/watchdog.mjs',
    'scripts/autostart.mjs',
    'scripts/runtime-config.mjs',
]);

export function isCoreEnginePath(relPath, absRoot = process.cwd()) {
    const rel = normalizeRelPath(relPath);
    if (CORE_ROOT_SCRIPTS.has(rel))
        return true;
    if (rel.startsWith('sources/') || rel.startsWith('oda/') || rel.startsWith('vendor/'))
        return true;
    for (const container of findRootContainersByFlagSync(absRoot, 'usersContainer')) {
        if (rel.startsWith(`${container.id}/${container.metaName}/`) || rel === `${container.id}/${container.metaName}`)
            return true;
    }
    // Системные UI-хендлеры и базовые прототипы ИИ обновляются вместе с движком
    if (rel.startsWith('$server/$folder/handlers/') || rel.startsWith('$server/$folder/$class/handlers/') || rel.startsWith('$server/$folder/$class/$module/') || rel.startsWith('$server/$folder/$file/') || rel.startsWith('$server/$folder/lib/'))
        return true;
    const parts = rel.split('/');
    if (parts[0] === '$server' && parts[1] === '$folder' && parts[2] === '$class' && parts.includes('handlers'))
        return true;
    return false;
}

const TRACKED_ROOTS = [
    'run.mjs',
    'package.json',
    'package-lock.json',
    'start.bat',
    'stop.bat',
    'autostart.bat',
    'start.sh',
    'stop.sh',
    'autostart.sh',
    'scripts/watchdog.mjs',
    'scripts/autostart.mjs',
    'scripts/runtime-config.mjs',
    'sources',
    'oda',
    '$server',
    'PLUGINS',
    'MODULES',
    MODELS_DIR,
    'NODES/$node',
    'USERS',
    'PROJECTS/$domain',
];

export function isExcludedFromPackageManifest(relPath, absRoot = process.cwd()) {
    const relNorm = normalizeRelPath(relPath);
    const segs = relNorm.split('/').filter(Boolean);
    if (!segs.length)
        return true;
    if (segs[0] === 'deploy')
        return true;
    // Все дочерние плагины в PLUGINS/* не входят в базовый дистрибутив (остаётся только системная $-метапапка)
    if (segs[0] === 'PLUGINS' && segs[1] && !segs[1].startsWith('$'))
        return true;
    // Пользовательские плагины/классы в /USERS не входят в базовый манифест (только метапапка USERS/$*)
    if (segs[0] === 'USERS' && segs[1] && !segs[1].startsWith('$'))
        return true;
    // В /MODELS/ базовый манифест содержит только метапапку $domain и провайдер Local/$provider
    // (без прочих провайдеров, скачанных весов и локального рантайма)
    if (segs[0] === MODELS_DIR && segs[1] && !segs[1].startsWith('$')) {
        if (segs[1] !== 'Local')
            return true;
        if (segs[2] && !segs[2].startsWith('$'))
            return true;
    }
    if (segs[0] === 'MODULES' && segs[1] === 'Модели') {
        if (segs[2] === 'odant' || segs[2] === 'Halogen')
            return true;
        if (segs[2] === 'Local' && segs[3] && !segs[3].startsWith('$'))
            return true;
    }
    if (hasExcludeFromDistroFlagSync(absRoot, relPath))
        return true;
    return false;
}

/**
 * Собрать карту { [relPath]: sha256 } всех отслеживаемых файлов поставки в директории.
 */
export function scanTrackedFiles(rootDir = '.') {
    const absRoot = path.resolve(rootDir);
    const files = {};

    const walk = (absPath) => {
        if (!fs.existsSync(absPath))
            return;
        const stat = fs.statSync(absPath);
        const rel = normalizeRelPath(path.relative(absRoot, absPath));
        if (!rel) return;

        if (
            rel.startsWith('node_modules/')
            || rel.startsWith('.git/')
            || rel.startsWith('.svn/')
            || rel.includes('/.venv/')
            || isExcludedFromPackageManifest(rel, absRoot)
            || isProtectedUserPath(rel)
        ) {
            return;
        }

        if (stat.isDirectory()) {
            for (const entry of fs.readdirSync(absPath)) {
                walk(path.join(absPath, entry));
            }
        }
        else if (stat.isFile()) {
            files[rel] = sha256File(absPath);
        }
    };

    for (const item of TRACKED_ROOTS) {
        walk(path.join(absRoot, item));
    }
    return files;
}

/**
 * Прочитать текущую версию из package.json (или #system/package-manifest.json, если в корне лежит package.json хост-проекта).
 */
export function readLocalPackageVersion(rootDir = '.') {
    const absRoot = path.resolve(rootDir);
    try {
        const pkgPath = path.join(absRoot, 'package.json');
        if (fs.existsSync(pkgPath)) {
            const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
            if (pkg.version)
                return String(pkg.version);
        }
    }
    catch { /* ignore */ }
    try {
        const manifestPath = findRootSystemFile(absRoot, MANIFEST_FILE_NAME);
        if (fs.existsSync(manifestPath)) {
            const raw = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
            if (raw?.version)
                return String(raw.version);
        }
    }
    catch { /* ignore */ }
    try {
        const nmPkgPath = path.join(absRoot, 'node_modules', PACKAGE_NAME, 'package.json');
        if (fs.existsSync(nmPkgPath)) {
            const nmPkg = JSON.parse(fs.readFileSync(nmPkgPath, 'utf8'));
            if (nmPkg?.version)
                return String(nmPkg.version);
        }
    }
    catch { /* ignore */ }
    return '1.0.0';
}

/**
 * Прочитать или инициализировать манифест базовой поставки (#system/package-manifest.json).
 */
export function ensurePackageManifest(rootDir = '.') {
    const absRoot = path.resolve(rootDir);
    const readPath = findRootSystemFile(absRoot, MANIFEST_FILE_NAME);
    const manifestPath = rootSystemPath(absRoot, MANIFEST_FILE_NAME);
    if (fs.existsSync(readPath)) {
        try {
            const raw = JSON.parse(fs.readFileSync(readPath, 'utf8'));
            if (raw && typeof raw.files === 'object')
                return raw;
        }
        catch { /* пересоздадим ниже */ }
    }

    const version = readLocalPackageVersion(absRoot);
    const files = scanTrackedFiles(absRoot);
    const manifest = {
        packageName: PACKAGE_NAME,
        version,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        files,
    };
    fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
    return manifest;
}

/**
 * Прочитать или создать состояние автообновления (#system/auto-update.json).
 */
export function loadAutoUpdateState(rootDir = '.') {
    const statePath = findRootSystemFile(rootDir, STATE_FILE_NAME);
    const defaults = {
        enabled: true,
        packageName: PACKAGE_NAME,
        registryUrl: DEFAULT_NPM_REGISTRY,
        checkIntervalMinutes: DEFAULT_CHECK_INTERVAL_MINUTES,
        lastCheckAt: null,
        lastUpdateAt: null,
        lastVersionFrom: null,
        lastVersionTo: null,
        latestAvailableVersion: null,
        updateAvailable: false,
        lastError: null,
        lastReport: null,
    };
    try {
        if (fs.existsSync(statePath)) {
            const parsed = JSON.parse(fs.readFileSync(statePath, 'utf8'));
            const merged = { ...defaults, ...parsed };
            // Прежний updater_configure писал checkIntervalHours, который демон не читал.
            // Переводим его в минуты, если минут ещё нет.
            if (parsed.checkIntervalMinutes === undefined && parsed.checkIntervalHours !== undefined)
                merged.checkIntervalMinutes = normalizeCheckIntervalMinutes(Number(parsed.checkIntervalHours) * 60);
            else
                merged.checkIntervalMinutes = normalizeCheckIntervalMinutes(merged.checkIntervalMinutes);
            return merged;
        }
    }
    catch { /* ignore */ }
    return defaults;
}

/**
 * Действующий период проверки обновлений: минуты, мс и источник ('env' | 'state' | 'default').
 * Учитывает WORK_UPDATE_INTERVAL_MINUTES и фактическое наличие настройки в #system/auto-update.json.
 */
export function getEffectiveCheckInterval(rootDir = '.', { env = process.env, state } = {}) {
    const current = state || loadAutoUpdateState(rootDir);
    const statePath = findRootSystemFile(rootDir, STATE_FILE_NAME);
    let hasStateInterval = false;
    try {
        if (fs.existsSync(statePath)) {
            const parsed = JSON.parse(fs.readFileSync(statePath, 'utf8'));
            const minutesRaw = Number(parsed.checkIntervalMinutes);
            const hoursRaw = Number(parsed.checkIntervalHours);
            hasStateInterval = (parsed.checkIntervalMinutes !== undefined && Number.isFinite(minutesRaw) && minutesRaw > 0)
                || (parsed.checkIntervalMinutes === undefined && parsed.checkIntervalHours !== undefined && Number.isFinite(hoursRaw) && hoursRaw > 0);
        }
    }
    catch { /* повреждённый файл — считаем, что настройки нет */ }
    return resolveCheckInterval({ checkIntervalMinutes: current.checkIntervalMinutes, env, hasStateInterval });
}

/**
 * Сохранить состояние автообновления (#system/auto-update.json).
 */
export function saveAutoUpdateState(patch = {}, rootDir = '.') {
    const absRoot = path.resolve(rootDir);
    const statePath = rootSystemPath(absRoot, STATE_FILE_NAME);
    const current = loadAutoUpdateState(absRoot);
    const next = { ...current, ...patch };
    if (Object.prototype.hasOwnProperty.call(patch, 'checkIntervalMinutes')) {
        next.checkIntervalMinutes = normalizeCheckIntervalMinutes(patch.checkIntervalMinutes);
        delete next.checkIntervalHours;
    }
    const json = JSON.stringify(next, null, 2);
    fs.mkdirSync(path.dirname(statePath), { recursive: true });
    const tmp = `${statePath}.${process.pid}.tmp`;
    try {
        fs.writeFileSync(tmp, json, 'utf8');
        fs.renameSync(tmp, statePath);
    }
    catch {
        fs.writeFileSync(statePath, json, 'utf8');
        try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ }
    }
    // Изменение периода через updater_configure/UI применяется сразу, а не после текущего ожидания.
    // Во время самой проверки updateTimer пуст — пересоздастся штатно в scheduleNext().
    if (updateTimer && updateReschedule && absRoot === updateDaemonRoot)
        updateReschedule();
    return next;
}

/**
 * Запомнить (при первом обращении) и вернуть версию пакета, с которой стартовал текущий процесс.
 */
export function getRunningVersion(rootDir = '.') {
    const absRoot = path.resolve(rootDir);
    if (!RUNNING_VERSIONS.has(absRoot))
        RUNNING_VERSIONS.set(absRoot, readLocalPackageVersion(absRoot));
    return RUNNING_VERSIONS.get(absRoot);
}

/**
 * Текущий статус версий (без сетевого запроса):
 * запущенная в памяти, версия на диске и последняя известная из npm.
 */
export function getVersionStatus({ rootDir = '.' } = {}) {
    const absRoot = path.resolve(rootDir);
    const runningVersion = getRunningVersion(absRoot);
    const diskVersion = readLocalPackageVersion(absRoot);
    const state = loadAutoUpdateState(absRoot);
    const npmVersion = state.latestAvailableVersion ? String(state.latestAvailableVersion) : '';

    let latestVersion = runningVersion;
    if (compareSemver(diskVersion, latestVersion) > 0)
        latestVersion = diskVersion;
    if (npmVersion && compareSemver(npmVersion, latestVersion) > 0)
        latestVersion = npmVersion;

    const updateAvailable = compareSemver(latestVersion, runningVersion) > 0;
    const needsDownload = Boolean(npmVersion && compareSemver(npmVersion, diskVersion) > 0);
    return {
        packageName: state.packageName || PACKAGE_NAME,
        runningVersion,
        diskVersion,
        latestVersion,
        npmVersion: npmVersion || null,
        updateAvailable,
        needsDownload,
        checkedAt: state.lastCheckAt || null,
        lastError: state.lastError || null,
    };
}

/**
 * Проверить наличие более свежей версии пакета odant-work в npm registry.
 */
export async function checkForNpmUpdates({
    rootDir = '.',
    registryUrl,
    packageName,
    fetchImpl = globalThis.fetch,
} = {}) {
    const absRoot = path.resolve(rootDir);
    const runningVersion = getRunningVersion(absRoot);
    const state = loadAutoUpdateState(absRoot);
    const pkgName = packageName || state.packageName || PACKAGE_NAME;
    const regUrl = String(registryUrl || state.registryUrl || DEFAULT_NPM_REGISTRY).replace(/\/+$/, '');
    const currentVersion = readLocalPackageVersion(absRoot);
    const now = Date.now();

    const metaUrl = `${regUrl}/${encodeURIComponent(pkgName)}/latest`;
    const res = await fetchImpl(metaUrl, {
        headers: { 'Accept': 'application/json', 'Cache-Control': 'no-cache' },
    });
    if (!res.ok) {
        const errText = await res.text().catch(() => '');
        const errMsg = `npm registry (${metaUrl}) ответил HTTP ${res.status}: ${errText.slice(0, 160)}`;
        saveAutoUpdateState({ lastCheckAt: now, lastError: errMsg }, absRoot);
        throw new Error(errMsg);
    }

    const meta = await res.json();
    const npmVersion = String(meta.version || currentVersion);
    let latestVersion = npmVersion;
    if (compareSemver(currentVersion, latestVersion) > 0)
        latestVersion = currentVersion;
    const diskNeedsUpdate = compareSemver(npmVersion, currentVersion) > 0;
    const updateAvailable = compareSemver(latestVersion, runningVersion) > 0 || diskNeedsUpdate;
    const tarballUrl = String(meta.dist?.tarball || '');
    const shasum = String(meta.dist?.shasum || '');

    const updatedState = saveAutoUpdateState({
        lastCheckAt: now,
        latestAvailableVersion: npmVersion,
        updateAvailable,
        lastError: null,
    }, absRoot);

    return {
        packageName: pkgName,
        runningVersion,
        currentVersion,
        diskVersion: currentVersion,
        latestVersion,
        npmVersion,
        diskNeedsUpdate,
        updateAvailable,
        tarballUrl,
        shasum,
        checkedAt: now,
        state: updatedState,
    };
}

/**
 * Минимальный парсер POSIX ustar / pax tar-архива (для распаковки npm .tgz без внешних утилит).
 */
export function extractTgzBufferToDir(tgzBuffer, targetDir) {
    const tarBuf = zlib.gunzipSync(tgzBuffer);
    fs.mkdirSync(targetDir, { recursive: true });
    let offset = 0;
    let paxPathOverride = null;

    while (offset + 512 <= tarBuf.length) {
        const header = tarBuf.subarray(offset, offset + 512);
        // Пустой блок — конец архива
        let allZero = true;
        for (let i = 0; i < 512; i++) {
            if (header[i] !== 0) { allZero = false; break; }
        }
        if (allZero) break;

        const readStr = (start, len) => {
            const slice = header.subarray(start, start + len);
            const zeroIdx = slice.indexOf(0);
            return (zeroIdx >= 0 ? slice.subarray(0, zeroIdx) : slice).toString('utf8');
        };

        const name = readStr(0, 100);
        const sizeOctal = readStr(124, 12).trim();
        const size = Number.parseInt(sizeOctal || '0', 8) || 0;
        const typeFlag = String.fromCharCode(header[156] || 48);
        const prefix = readStr(345, 155);
        let fullName = prefix ? `${prefix}/${name}` : name;
        if (paxPathOverride) {
            fullName = paxPathOverride;
            paxPathOverride = null;
        }

        const dataStart = offset + 512;
        const dataEnd = dataStart + size;
        const blocks = Math.ceil(size / 512);
        offset = dataStart + blocks * 512;

        // PAX extended header ('x')
        if (typeFlag === 'x') {
            const paxText = tarBuf.subarray(dataStart, dataEnd).toString('utf8');
            for (const line of paxText.split('\n')) {
                const m = line.match(/^\d+\s+path=(.+)$/);
                if (m) paxPathOverride = m[1];
            }
            continue;
        }

        // Убираем стандартный префикс npm-тарбола `package/`
        const rel = normalizeRelPath(fullName.replace(/^package\//, ''));
        if (!rel || rel.includes('..')) continue;

        const outPath = path.join(targetDir, rel);
        if (typeFlag === '5') {
            fs.mkdirSync(outPath, { recursive: true });
        }
        else if (typeFlag === '0' || typeFlag === '\0' || typeFlag === '') {
            fs.mkdirSync(path.dirname(outPath), { recursive: true });
            fs.writeFileSync(outPath, tarBuf.subarray(dataStart, dataEnd));
        }
    }
}

/**
 * Прочитать декларативный список упразднённых системных путей из `removed-paths.json`
 * в корневой метапапке релиза (без зашитых имён типов в ядре).
 */
function readRemovedSystemPaths(absSource, absRoot) {
    for (const base of [absSource, absRoot]) {
        if (!base || !fs.existsSync(base))
            continue;
        try {
            const metaDir = fs.readdirSync(base, { withFileTypes: true })
                .find(d => d.isDirectory() && d.name.startsWith('$') && fs.existsSync(path.join(base, d.name, 'removed-paths.json')));
            if (!metaDir)
                continue;
            const raw = JSON.parse(fs.readFileSync(path.join(base, metaDir.name, 'removed-paths.json'), 'utf-8'));
            if (Array.isArray(raw))
                return raw.filter(x => typeof x === 'string' && x.trim());
        }
        catch { /* ignore */ }
    }
    return [];
}

function pruneEmptyParents(targetPath, absRoot) {
    let cur = path.dirname(targetPath);
    const rootWithSep = absRoot.endsWith(path.sep) ? absRoot : absRoot + path.sep;
    while (cur !== absRoot && cur.startsWith(rootWithSep)) {
        try {
            if (!fs.existsSync(cur)) {
                cur = path.dirname(cur);
                continue;
            }
            if (fs.readdirSync(cur).length === 0) {
                fs.rmdirSync(cur);
                cur = path.dirname(cur);
            }
            else {
                break;
            }
        }
        catch {
            break;
        }
    }
}

/**
 * Применить новую версию пакета из распакованной директории `sourceDir` к рабочей директории `rootDir`,
 * гарантируя полное сохранение пользовательских баз, настроек, файлов и изменённых пользователем классов.
 */
export function applyUpdateFromDirectory({
    sourceDir,
    rootDir = '.',
    newVersion = '',
} = {}) {
    const absRoot = path.resolve(rootDir);
    const absSource = path.resolve(sourceDir);
    if (!fs.existsSync(absSource))
        throw new Error(`Директория обновления не найдена: ${absSource}`);

    const oldManifest = ensurePackageManifest(absRoot);
    const oldVersion = oldManifest.version || readLocalPackageVersion(absRoot);
    const targetVersion = newVersion || readLocalPackageVersion(absSource) || oldVersion;

    const report = {
        fromVersion: oldVersion,
        toVersion: targetVersion,
        appliedAt: Date.now(),
        updatedCore: [],
        updatedClean: [],
        added: [],
        removedObsolete: [],
        removedLegacy: [],
        preservedUserModified: [],
        skippedProtected: [],
        dependenciesChanged: false,
    };

    // Если пакет использует новую групповую раскладку (MODELS), сначала безопасно
    // мигрируем старое дерево на диске и ключи oldManifest.files, чтобы пользовательские
    // изменения в старых путях сохранились и корректно сверились с эталоном.
    try {
        const sourceHasGroupedLayout = fs.existsSync(path.join(absSource, MODELS_DIR)) || fs.existsSync(path.join(absSource, 'MODULES', 'Модели'));
        if (sourceHasGroupedLayout && needsTreeMigration(absRoot)) {
            report.treeMigration = migrateTreeSync(absRoot);
            if (oldManifest?.files && typeof oldManifest.files === 'object') {
                const remapped = {};
                for (const [k, v] of Object.entries(oldManifest.files)) {
                    const nextKey = normalizeRelPath(rewriteWorkPaths('/' + normalizeRelPath(k)));
                    remapped[nextKey] = v;
                }
                oldManifest.files = remapped;
            }
        }
    }
    catch { /* ignore */ }

    const newManifestFiles = {};
    const seenInSource = new Set();
    const seenInSourceLower = new Set();
    const upstreamBackupRoot = rootSystemPath(absRoot, 'updates', `upstream-${targetVersion}`);
    const removedBackupRoot = rootSystemPath(absRoot, 'updates', `removed-${targetVersion}`);

    // Проверим, изменились ли dependencies в package.json
    let oldPkg = null;
    let newPkg = null;
    try {
        if (fs.existsSync(path.join(absRoot, 'package.json')))
            oldPkg = JSON.parse(fs.readFileSync(path.join(absRoot, 'package.json'), 'utf8'));
        if (fs.existsSync(path.join(absSource, 'package.json')))
            newPkg = JSON.parse(fs.readFileSync(path.join(absSource, 'package.json'), 'utf8'));
        if (oldPkg && newPkg && JSON.stringify(oldPkg.dependencies || {}) !== JSON.stringify(newPkg.dependencies || {})) {
            report.dependenciesChanged = true;
        }
    }
    catch { /* ignore */ }
    const isHostWrapperPkg = Boolean(
        oldPkg && (
            (oldPkg.name && oldPkg.name !== PACKAGE_NAME)
            || (!oldPkg.name && oldPkg.dependencies?.[PACKAGE_NAME])
        )
    );

    const walkSource = (currSourceDir) => {
        for (const entry of fs.readdirSync(currSourceDir)) {
            const srcFile = path.join(currSourceDir, entry);
            const rel = normalizeRelPath(path.relative(absSource, srcFile));
            if (!rel || rel.startsWith('node_modules/') || rel.startsWith('.git/') || rel.startsWith('.svn/'))
                continue;
            if (isExcludedFromPackageManifest(rel, absRoot))
                continue;

            const stat = fs.statSync(srcFile);
            if (stat.isDirectory()) {
                walkSource(srcFile);
                continue;
            }
            if (!stat.isFile())
                continue;

            seenInSource.add(rel);
            seenInSourceLower.add(rel.toLowerCase());

            const dstFile = path.join(absRoot, rel);
            let newBuf = fs.readFileSync(srcFile);
            if (rel === 'package.json' && isHostWrapperPkg && newPkg) {
                const mergedPkg = {
                    ...newPkg,
                    name: oldPkg.name || 'odant-work-workspace',
                    dependencies: {
                        ...(newPkg.dependencies || {}),
                        ...(oldPkg.dependencies?.[PACKAGE_NAME] ? { [PACKAGE_NAME]: `^${targetVersion}` } : {}),
                    },
                };
                newBuf = Buffer.from(JSON.stringify(mergedPkg, null, 2) + '\n', 'utf8');
            }
            const newHash = sha256Buffer(newBuf);

            // 1. Защищённые пользовательские данные никогда не перезаписываются, если уже существуют
            if (isProtectedUserPath(rel)) {
                if (fs.existsSync(dstFile)) {
                    report.skippedProtected.push(rel);
                    continue;
                }
                fs.mkdirSync(path.dirname(dstFile), { recursive: true });
                fs.writeFileSync(dstFile, newBuf);
                report.added.push(rel);
                continue;
            }

            // Фиксируем эталонный хеш файла новой версии в манифесте
            newManifestFiles[rel] = newHash;

            // 2. Если файла ещё нет на диске — добавляем
            if (!fs.existsSync(dstFile)) {
                fs.mkdirSync(path.dirname(dstFile), { recursive: true });
                fs.writeFileSync(dstFile, newBuf);
                report.added.push(rel);
                continue;
            }

            const diskHash = sha256File(dstFile);

            // 3. Ядро движка (sources/, oda/, run.mjs, package.json) обновляется всегда
            if (isCoreEnginePath(rel, absRoot)) {
                if (diskHash !== newHash) {
                    fs.mkdirSync(path.dirname(dstFile), { recursive: true });
                    fs.writeFileSync(dstFile, newBuf);
                    report.updatedCore.push(rel);
                }
                continue;
            }

            // 4. Классы, модули и файлы дерева: проверяем, менял ли их пользователь!
            let baselineHash = oldManifest.files?.[rel];
            if (!baselineHash && process.platform === 'win32' && oldManifest.files) {
                const relLow = rel.toLowerCase();
                const matchKey = Object.keys(oldManifest.files).find(k => k.toLowerCase() === relLow);
                if (matchKey)
                    baselineHash = oldManifest.files[matchKey];
            }
            const isModifiedByUser = !baselineHash || (diskHash !== baselineHash);

            if (isModifiedByUser) {
                // Пользователь менял этот класс/файл — НЕ затираем его работу и сохраняем прежний baselineHash,
                // чтобы и при последующих обновлениях этот файл оставался защищённым!
                if (baselineHash)
                    newManifestFiles[rel] = baselineHash;
                report.preservedUserModified.push(rel);
                if (diskHash !== newHash) {
                    try {
                        const upstreamCopy = path.join(upstreamBackupRoot, rel);
                        fs.mkdirSync(path.dirname(upstreamCopy), { recursive: true });
                        fs.writeFileSync(upstreamCopy, newBuf);
                    }
                    catch { /* на Windows длинные пути бэкапа не должны срывать обновление */ }
                }
                continue;
            }

            // 5. Файл не менялся пользователем — безопасно обновляем до новой версии
            if (diskHash !== newHash) {
                fs.mkdirSync(path.dirname(dstFile), { recursive: true });
                fs.writeFileSync(dstFile, newBuf);
                report.updatedClean.push(rel);
            }
        }
    };

    walkSource(absSource);

    // Удаляем устаревшие файлы прошлой поставки, исчезнувшие из нового релиза
    // (только если файл не защищён и не был изменён пользователем, либо относится к системному ядру)
    for (const [rawOldRel, oldHash] of Object.entries(oldManifest.files || {})) {
        const rel = normalizeRelPath(rawOldRel);
        if (!rel)
            continue;
        const stillInSource = seenInSource.has(rel)
            || (process.platform === 'win32' && seenInSourceLower.has(rel.toLowerCase()));
        if (stillInSource || isProtectedUserPath(rel))
            continue;
        const dstFile = path.join(absRoot, rel);
        if (!fs.existsSync(dstFile))
            continue;
        try {
            const stat = fs.statSync(dstFile);
            if (!stat.isFile())
                continue;
            const diskHash = sha256File(dstFile);
            if (isCoreEnginePath(rel, absRoot) || (oldHash && diskHash === oldHash)) {
                fs.rmSync(dstFile, { force: true });
                pruneEmptyParents(dstFile, absRoot);
                report.removedObsolete.push(rel);
            }
            else {
                // Пользователь менял удалённый из поставки файл — сохраняем на диске и в манифесте
                if (oldHash)
                    newManifestFiles[rel] = oldHash;
                report.preservedUserModified.push(rel);
            }
        }
        catch { /* ignore */ }
    }

    // Разовая зачистка упразднённых системных папок (из декларативного removed-paths.json релиза)
    for (const removedRel of readRemovedSystemPaths(absSource, absRoot)) {
        const rel = normalizeRelPath(removedRel);
        if (!rel || isProtectedUserPath(rel))
            continue;
        const legacyAbs = path.join(absRoot, rel);
        const inSourceAbs = path.join(absSource, rel);
        if (!fs.existsSync(legacyAbs) || fs.existsSync(inSourceAbs))
            continue;
        try {
            const backupAbs = path.join(removedBackupRoot, rel);
            fs.mkdirSync(path.dirname(backupAbs), { recursive: true });
            fs.cpSync(legacyAbs, backupAbs, { recursive: true });
            fs.rmSync(legacyAbs, { recursive: true, force: true });
            pruneEmptyParents(legacyAbs, absRoot);
            report.removedLegacy.push(rel);
            const relLow = rel.toLowerCase();
            const prefix = relLow + '/';
            for (const k of Object.keys(newManifestFiles)) {
                const kl = normalizeRelPath(k).toLowerCase();
                if (kl === relLow || kl.startsWith(prefix))
                    delete newManifestFiles[k];
            }
        }
        catch { /* ignore */ }
    }

    // Сохраняем обновлённый манифест поставки
    const nextManifest = {
        packageName: PACKAGE_NAME,
        version: targetVersion,
        createdAt: oldManifest.createdAt || Date.now(),
        updatedAt: Date.now(),
        files: newManifestFiles,
    };
    const manifestPath = rootSystemPath(absRoot, MANIFEST_FILE_NAME);
    fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
    fs.writeFileSync(manifestPath, JSON.stringify(nextManifest, null, 2), 'utf8');

    saveAutoUpdateState({
        lastUpdateAt: report.appliedAt,
        lastVersionFrom: oldVersion,
        lastVersionTo: targetVersion,
        latestAvailableVersion: targetVersion,
        updateAvailable: false,
        lastError: null,
        lastReport: report,
    }, absRoot);

    return report;
}

/**
 * Проверить наличие новой версии в npm, скачать .tgz и применить обновление.
 */
export async function checkAndApplyNpmUpdate({
    rootDir = '.',
    registryUrl,
    packageName,
    fetchImpl = globalThis.fetch,
    installDeps = false,
} = {}) {
    const check = await checkForNpmUpdates({ rootDir, registryUrl, packageName, fetchImpl });
    if (!check.diskNeedsUpdate) {
        if (compareSemver(check.latestVersion, check.runningVersion) > 0) {
            return {
                updated: true,
                alreadyOnDisk: true,
                ...check,
            };
        }
        return {
            updated: false,
            ...check,
        };
    }
    if (!check.tarballUrl) {
        throw new Error(`В ответе npm registry отсутствует ссылка на архив релиза ${check.latestVersion}`);
    }

    const cacheBust = (Date.now().toString(36));
    const tgzUrl = check.tarballUrl + (check.tarballUrl.includes('?') ? '&' : '?') + 't=' + cacheBust;
    const tgzRes = await fetchImpl(tgzUrl);
    if (!tgzRes.ok) {
        throw new Error(`Не удалось скачать пакет обновления (${check.tarballUrl}): HTTP ${tgzRes.status}`);
    }
    const arrayBuf = await tgzRes.arrayBuffer();
    const tgzBuf = Buffer.from(arrayBuf);

    if (check.shasum) {
        const actualSha1 = crypto.createHash('sha1').update(tgzBuf).digest('hex');
        if (actualSha1.toLowerCase() !== check.shasum.toLowerCase()) {
            throw new Error(`Контрольная сумма пакета npm не совпала (ожидалась ${check.shasum}, получена ${actualSha1})`);
        }
    }

    const absRoot = path.resolve(rootDir);
    const stagingDir = path.join(os.tmpdir(), `ow-upd-${Date.now().toString(36)}`);
    try {
        extractTgzBufferToDir(tgzBuf, stagingDir);
        const report = applyUpdateFromDirectory({
            sourceDir: stagingDir,
            rootDir: absRoot,
            newVersion: check.latestVersion,
        });

        if (installDeps && report.dependenciesChanged) {
            let missingDep = false;
            try {
                const { createRequire } = await import('node:module');
                const pkg = JSON.parse(fs.readFileSync(path.join(absRoot, 'package.json'), 'utf8'));
                const req = createRequire(path.join(absRoot, 'package.json'));
                for (const dep of Object.keys(pkg.dependencies || {})) {
                    try { req.resolve(dep); }
                    catch { missingDep = true; break; }
                }
            }
            catch {
                missingDep = true;
            }
            if (missingDep) {
                try {
                    await new Promise((resolve, reject) => {
                        let stderr = '';
                        const p = spawn('npm', ['i', '--omit=dev', '--no-audit', '--no-fund'], {
                            cwd: absRoot,
                            shell: true,
                            stdio: ['ignore', 'ignore', 'pipe'],
                        });
                        p.stderr?.on('data', d => { stderr += String(d); if (stderr.length > 4000) stderr = stderr.slice(-4000); });
                        p.on('close', code => code === 0 ? resolve() : reject(new Error(`npm i exited with ${code}${stderr ? `: ${stderr.trim()}` : ''}`)));
                        p.on('error', reject);
                    });
                }
                catch (err) {
                    // Если в работающем процессе на Windows заблокированы нативные модули,
                    // новый процесс при старте через run.mjs сам доустановит недостающие зависимости.
                    console.warn('[auto-updater] отложенная установка зависимостей на старт:', err?.message || err);
                }
            }
        }

        return {
            updated: true,
            ...check,
            report,
        };
    }
    finally {
        try {
            fs.rmSync(stagingDir, { recursive: true, force: true });
        }
        catch { /* ignore */ }
    }
}

/**
 * Остановить демон проверки обновлений (если запущен).
 */
export function stopAutoUpdateDaemon() {
    updateStopped = true;
    updateDaemonRoot = '';
    updateReschedule = null;
    updateScheduledPeriodMs = null;
    if (updateStateWatchPath && updateStateWatchListener)
        fs.unwatchFile(updateStateWatchPath, updateStateWatchListener);
    updateStateWatchPath = '';
    updateStateWatchListener = null;
    if (updateBootTimer) {
        clearTimeout(updateBootTimer);
        updateBootTimer = null;
    }
    if (updateTimer) {
        clearTimeout(updateTimer);
        updateTimer = null;
    }
}

// ---------------------------------------------------------------------------
// Обновление приватного Node-рантайма (инсталляторная раскладка bin/node.json).
// Патчи pinned-мажора доставляются автоматически; мажоры — только новым инсталлятором.
// Системный Node (mode:"system") и установка без node.json (npm/npx) не затрагиваются.
// ---------------------------------------------------------------------------

export const DEFAULT_NODE_DIST_BASE = process.env.WORK_NODE_DIST_BASE || 'https://nodejs.org/dist';

/** Имя ZIP-поставки Node для Windows x64 (version с префиксом `v`). */
export function nodeZipName(version) {
    return `node-${version}-win-x64.zip`;
}

/**
 * Выбрать актуальный релиз pinned-мажора из `dist/index.json` (массив `{ version, files }`).
 * Берётся максимальная версия `v<channel>.*`, у которой есть `win-x64-zip`. null — если нет.
 */
export function selectNodeRelease(index, channel = '26') {
    const list = Array.isArray(index) ? index : [];
    const prefix = `v${String(channel).replace(/^v/i, '')}.`;
    let best = null;
    for (const item of list) {
        const version = String(item?.version || '');
        if (!version.startsWith(prefix))
            continue;
        const files = Array.isArray(item?.files) ? item.files : [];
        if (!files.includes('win-x64-zip'))
            continue;
        if (!best || compareSemver(version, best.version) > 0)
            best = { version, zip: nodeZipName(version) };
    }
    return best;
}

/** Разобрать `SHASUMS256.txt` (`<sha256>  <filename>`) в объект filename → sha256. */
export function parseShasums256(text) {
    const out = {};
    for (const line of String(text || '').split(/\r?\n/)) {
        const m = line.trim().match(/^([0-9a-f]{64})\s+(.+)$/i);
        if (m)
            out[m[2].trim()] = m[1].toLowerCase();
    }
    return out;
}

/** Проверить SHA-256 буфера ZIP против ожидаемого значения. */
export function verifyNodeZip(buffer, expectedSha256) {
    if (!expectedSha256)
        return false;
    return sha256Buffer(buffer) === String(expectedSha256).toLowerCase();
}

/** Каталог bin инсталляторной раскладки: `<workRoot>/../bin`. */
function runtimeBinDirOf(workRoot) {
    return path.resolve(workRoot, '..', 'bin');
}

/** Распаковать ZIP Node в каталог версии (Win: tar.exe + выравнивание вложенной папки). Injectable для тестов. */
async function extractNodeZipDefault(zipBuffer, targetDir, version) {
    const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'work-node-'));
    try {
        const zipFile = path.join(tmpBase, 'node.zip');
        fs.writeFileSync(zipFile, zipBuffer);
        const extractDir = path.join(tmpBase, 'x');
        fs.mkdirSync(extractDir, { recursive: true });
        await new Promise((resolve, reject) => {
            const p = spawn('tar.exe', ['-xf', zipFile, '-C', extractDir], { windowsHide: true, stdio: 'ignore' });
            p.on('close', code => code === 0 ? resolve() : reject(new Error(`tar.exe exited ${code}`)));
            p.on('error', reject);
        });
        // ZIP содержит вложенную папку node-vX-win-x64 — переносим её содержимое в targetDir.
        const inner = path.join(extractDir, `node-${version}-win-x64`);
        const src = fs.existsSync(inner) ? inner : extractDir;
        fs.mkdirSync(targetDir, { recursive: true });
        for (const name of fs.readdirSync(src))
            fs.renameSync(path.join(src, name), path.join(targetDir, name));
    }
    finally {
        fs.rmSync(tmpBase, { recursive: true, force: true });
    }
}

/** Обновить junction `bin/node/current` → активная версия (Windows). Ошибка — наружу, не глотаем. */
function pointCurrentJunction(binDir, targetDir) {
    const current = path.join(binDir, 'node', 'current');
    try { fs.rmSync(current, { force: true, recursive: true }); } catch { /* ignore */ }
    if (process.platform === 'win32')
        fs.symlinkSync(targetDir, current, 'junction');
    else
        fs.symlinkSync(targetDir, current, 'dir');
}

/** Удалить старые версии Node, оставив активную и одну предыдущую (откат). */
function pruneOldNodeVersions(binDir, activeVersion) {
    const nodeRoot = path.join(binDir, 'node');
    let dirs = [];
    try { dirs = fs.readdirSync(nodeRoot).filter(d => d !== 'current' && /^\d+\.\d+\.\d+$/.test(d)); }
    catch { return; }
    dirs.sort((a, b) => compareSemver(b, a));
    const keep = new Set([activeVersion, dirs.find(d => d !== activeVersion)].filter(Boolean));
    for (const d of dirs) {
        if (keep.has(d))
            continue;
        try { fs.rmSync(path.join(nodeRoot, d), { recursive: true, force: true }); } catch { /* ignore */ }
    }
}

/**
 * Проверить и применить патч приватного Node-рантайма: nodejs.org index.json → последний релиз
 * pinned-мажора → ZIP + SHASUMS256 → проверка SHA-256 → распаковка side-by-side → переключение
 * node.json + junction current → spawn `autostart.mjs reregister` (перерегистрация владельца).
 * Только mode:"private"; system/npm-npx пропускаются. Мажор не меняется (channel фиксирован).
 */
export async function checkAndApplyNodeRuntimeUpdate({
    workRoot,
    channel,
    fetchImpl = globalThis.fetch,
    extractZipImpl = extractNodeZipDefault,
    spawnImpl = spawn,
    distBase = DEFAULT_NODE_DIST_BASE,
} = {}) {
    const binDir = runtimeBinDirOf(workRoot);
    const nodeJsonPath = path.join(binDir, 'node.json');
    let cfg = null;
    try {
        let text = fs.readFileSync(nodeJsonPath, 'utf8');
        if (text.charCodeAt(0) === 0xFEFF)
            text = text.slice(1); // UTF-8 BOM (PowerShell 5.1)
        cfg = JSON.parse(text);
    }
    catch { cfg = null; }
    if (!cfg || cfg.mode !== 'private')
        return { skipped: true, reason: 'нет приватного рантайма (node.json mode != private)' };

    const ch = String(channel ?? cfg.channel ?? '26').replace(/^v/i, '');
    const currentVersion = String(cfg.version || '0.0.0');
    const base = String(distBase).replace(/\/+$/, '');
    const indexRes = await fetchImpl(`${base}/index.json`);
    if (!indexRes.ok)
        throw new Error(`nodejs.org index.json ответил HTTP ${indexRes.status}`);
    const index = await indexRes.json();
    const release = selectNodeRelease(index, ch);
    if (!release)
        return { updated: false, reason: `нет релизов канала ${ch} с win-x64-zip` };
    if (compareSemver(release.version, currentVersion) <= 0)
        return { updated: false, currentVersion, latestVersion: release.version };

    const versionDir = release.version.replace(/^v/i, '');
    const zipRes = await fetchImpl(`${base}/${release.version}/${release.zip}`);
    if (!zipRes.ok)
        throw new Error(`скачивание ${release.zip}: HTTP ${zipRes.status}`);
    const zipBuffer = Buffer.from(await zipRes.arrayBuffer());
    const sumsRes = await fetchImpl(`${base}/${release.version}/SHASUMS256.txt`);
    if (!sumsRes.ok)
        throw new Error(`SHASUMS256.txt: HTTP ${sumsRes.status}`);
    const sums = parseShasums256(await sumsRes.text());
    const expected = sums[release.zip];
    if (!verifyNodeZip(zipBuffer, expected))
        throw new Error(`контрольная сумма ${release.zip} не совпала (ожидалась ${expected})`);

    const targetDir = path.join(binDir, 'node', versionDir);
    await extractZipImpl(zipBuffer, targetDir, release.version);

    const nextCfg = {
        ...cfg,
        channel: ch,
        version: versionDir,
        path: `node/${versionDir}`,
        sha256: expected,
        updatedAt: new Date().toISOString(),
    };
    fs.writeFileSync(nodeJsonPath, JSON.stringify(nextCfg, null, 2) + '\n', 'utf8');
    pointCurrentJunction(binDir, targetDir);
    pruneOldNodeVersions(binDir, versionDir);

    // Перерегистрация автозапуска под новый node (служба/задача). Системный режим не трогаем.
    const autostartScript = fs.existsSync(path.join(workRoot, 'scripts', 'autostart.mjs'))
        ? path.join(workRoot, 'scripts', 'autostart.mjs')
        : path.join(workRoot, 'node_modules', 'odant-work', 'scripts', 'autostart.mjs');
    try {
        const child = spawnImpl(process.execPath, [autostartScript, 'reregister', `--root=${workRoot}`], {
            cwd: workRoot, stdio: 'ignore', detached: true, windowsHide: true,
        });
        child.unref?.();
    }
    catch { /* ignore */ }

    return { updated: true, version: versionDir, previousVersion: currentVersion, sha256: expected };
}

/**
 * Запустить фоновую периодическую проверку обновлений из npm (по умолчанию каждые 10 мин, только проверка).
 * Интервал пересчитывается после каждой проверки и при изменении состояния (в т.ч. ручной правке
 * #system/auto-update.json через слежение за файлом), поэтому перезапуск сервера не нужен.
 */
export function startAutoUpdateDaemon({
    rootDir = '.',
    intervalMs,
    runOnStart = true,
    autoApply = process.env.WORK_AUTO_APPLY === '1',
    fetchImpl = globalThis.fetch,
    stateWatchIntervalMs = 5_000,
} = {}) {
    getRunningVersion(rootDir);
    ensurePackageManifest(rootDir);
    stopAutoUpdateDaemon();
    updateStopped = false;
    const runCheck = async () => {
        try {
            const cur = loadAutoUpdateState(rootDir);
            if (!cur.enabled) return;
            if (autoApply) {
                await checkAndApplyNpmUpdate({ rootDir, fetchImpl, installDeps: true });
                await checkAndApplyNodeRuntimeUpdate({ workRoot: rootDir, fetchImpl }).catch(err =>
                    console.warn('[auto-updater] node runtime:', err?.message || err));
            }
            else
                await checkForNpmUpdates({ rootDir, fetchImpl });
        }
        catch (err) {
            console.warn('[auto-updater]', err?.message || err);
        }
    };
    if (runOnStart) {
        updateBootTimer = setTimeout(() => {
            updateBootTimer = null;
            void runCheck();
        }, 5_000);
        updateBootTimer.unref?.();
    }
    const computePeriodMs = () => {
        const state = loadAutoUpdateState(rootDir);
        return resolveCheckIntervalMs({ intervalMs, checkIntervalMinutes: state.checkIntervalMinutes });
    };
    const scheduleNext = () => {
        if (updateStopped) return;
        const period = computePeriodMs();
        updateScheduledPeriodMs = period;
        updateTimer = setTimeout(async () => {
            updateTimer = null;
            updateScheduledPeriodMs = null;
            if (updateStopped) return;
            await runCheck();
            scheduleNext();
        }, period);
        updateTimer.unref?.();
    };
    updateDaemonRoot = path.resolve(rootDir);
    updateReschedule = () => {
        if (updateStopped || !updateTimer) return;
        clearTimeout(updateTimer);
        updateTimer = null;
        updateScheduledPeriodMs = null;
        scheduleNext();
    };
    scheduleNext();
    // Ручная правка auto-update.json мимо saveAutoUpdateState: fs.watchFile переживает атомарную
    // замену файла (rename). Пересоздаём таймер только если действующий период реально изменился,
    // чтобы не сбивать отсчёт на каждом обновлении lastCheckAt.
    if (stateWatchIntervalMs > 0) {
        updateStateWatchPath = findRootSystemFile(rootDir, STATE_FILE_NAME);
        updateStateWatchListener = () => {
            if (updateStopped || !updateTimer) return;
            if (computePeriodMs() === updateScheduledPeriodMs) return;
            updateReschedule();
        };
        fs.watchFile(updateStateWatchPath, { interval: stateWatchIntervalMs, persistent: false }, updateStateWatchListener);
    }
    return updateTimer;
}
