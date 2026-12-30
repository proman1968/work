/**
 * Защита от исчерпания heap (OOM): при превышении порога `WORK_HEAP_GUARD_PCT` (например 85)
 * снимает heap-снимок в `.data/` (диагностика утечки), а под watchdog пишет `restart-request.json`
 * и завершает процесс с кодом 75 — watchdog поднимает сервер заново с backoff. Без watchdog только
 * логирует и снимает снимок (сервер не роняем).
 *
 * Анти-цикл: не чаще раза в `WORK_HEAP_GUARD_COOLDOWN_MS`; время последнего срабатывания
 * сохраняется в `.data/heap-guard.json`, поэтому переживает перезапуск процесса (иначе при
 * стойком превышении порога получился бы цикл «снимок → exit 75 → рестарт → снимок»).
 */
import fs from 'node:fs';
import path from 'node:path';
import v8 from 'node:v8';
import { rootSystemPath } from './system-dir.js';

export const HEAP_GUARD_EXIT_CODE = 75;
const DEFAULT_COOLDOWN_MS = 10 * 60_000;
const HEAP_SNAPSHOT_RE = /^heap-.*\.heapsnapshot$/;
const GUARD_STATE_NAME = 'heap-guard.json';
const BUSY_NAME = 'heap-snapshot.busy';

/** Путь busy-маркера снимка: пока он есть (и pid жив) — watchdog не считает паузу health-check сбоем. */
export function heapSnapshotBusyPath(dir = path.join(process.cwd(), '.data')) {
    return path.join(dir, BUSY_NAME);
}

/** Поставить/снять busy-маркер длительной операции со снимком heap (writeHeapSnapshot / heap_summary). */
export function setHeapSnapshotBusy(dir = path.join(process.cwd(), '.data'), busy = true) {
    try {
        const p = heapSnapshotBusyPath(dir);
        if (busy) {
            fs.mkdirSync(dir, { recursive: true });
            fs.writeFileSync(p, String(process.pid), 'utf8');
        }
        else
            fs.rmSync(p, { force: true });
    }
    catch { /* ignore */ }
}

let _lastGuardAt = 0;
let _busy = false;

/** Настройки охраны heap из окружения; pct=0 — охрана выключена. */
export function heapGuardConfig(env = process.env) {
    const pct = Number(env.WORK_HEAP_GUARD_PCT);
    return {
        pct: Number.isFinite(pct) && pct > 0 && pct < 100 ? pct : 0,
        cooldownMs: Math.max(10_000, Number(env.WORK_HEAP_GUARD_COOLDOWN_MS) || DEFAULT_COOLDOWN_MS),
        restart: env.WORK_WATCHDOG === '1' || env.WORK_HEAP_GUARD_RESTART === '1',
    };
}

/** Доля занятого heap в лимите процесса (%), null — данных нет. */
export function heapPercentOf(sample) {
    const used = Number(sample?.mem?.heapUsed);
    const limit = Number(sample?.heapLimitMb);
    if (!Number.isFinite(used) || !Number.isFinite(limit) || limit <= 0)
        return null;
    return Math.round(used / limit * 1000) / 10;
}

/** Снять heap-снимок в каталог (по умолчанию `.data/`). Синхронно, кратко блокирует event loop. */
export function writeHeapSnapshot(dir = path.join(process.cwd(), '.data'), now = Date.now()) {
    fs.mkdirSync(dir, { recursive: true });
    // busy-маркер: снимок синхронно блокирует event loop (десятки секунд на ГБ heap) —
    // watchdog не должен принять эту паузу за зависание и убить процесс посреди снимка.
    setHeapSnapshotBusy(dir, true);
    try {
        const file = path.join(dir, `heap-${new Date(now).toISOString().replace(/[:.]/g, '-')}.heapsnapshot`);
        v8.writeHeapSnapshot(file);
        let sizeMb = null;
        try { sizeMb = Math.round(fs.statSync(file).size / 1048576); }
        catch { sizeMb = null; }
        return { file, name: path.basename(file), sizeMb };
    }
    finally {
        setHeapSnapshotBusy(dir, false);
    }
}

/** Оставить последние `keep` снимков heap-*, остальные удалить (диск не растёт бесконечно). */
export function pruneHeapSnapshots(dir = path.join(process.cwd(), '.data'), keep = 3) {
    try {
        if (!fs.existsSync(dir))
            return 0;
        const names = fs.readdirSync(dir).filter(n => HEAP_SNAPSHOT_RE.test(n)).sort();
        const extra = names.length - Math.max(1, keep);
        if (extra <= 0)
            return 0;
        let removed = 0;
        for (const name of names.slice(0, extra)) {
            try { fs.unlinkSync(path.join(dir, name)); removed++; }
            catch { /* файл занят — пропускаем */ }
        }
        return removed;
    }
    catch {
        return 0;
    }
}

function readGuardState(dir) {
    try {
        const j = JSON.parse(fs.readFileSync(path.join(dir, GUARD_STATE_NAME), 'utf8'));
        return Number(j?.at) || 0;
    }
    catch {
        return 0;
    }
}

function writeGuardState(dir, at, pct) {
    try {
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, GUARD_STATE_NAME), JSON.stringify({ at, pct }), 'utf8');
    }
    catch { /* ignore */ }
}

/** Сброс состояния для тестов. */
export function resetHeapGuardForTests() {
    _lastGuardAt = 0;
    _busy = false;
}

/**
 * Проверить порог heap по снимку телеметрии. Возвращает результат срабатывания или null.
 * opts: { env, now, dir, persist, snapshot(dir, now), restartFn(ctx) } — подменяются в тестах.
 */
export function checkHeapGuard(sample, opts = {}) {
    const env = opts.env || process.env;
    const now = opts.now || Date.now();
    const cfg = heapGuardConfig(env);
    if (!cfg.pct)
        return null;
    const pct = heapPercentOf(sample);
    if (pct === null || pct < cfg.pct)
        return null;
    const dir = opts.dir || path.join(process.cwd(), '.data');
    const persist = opts.persist !== false;
    if (persist && !_lastGuardAt)
        _lastGuardAt = readGuardState(dir);
    if (_busy || (now - _lastGuardAt < cfg.cooldownMs))
        return null;
    _busy = true;
    _lastGuardAt = now;
    if (persist)
        writeGuardState(dir, now, pct);
    const result = { pct, threshold: cfg.pct, restarted: false, snapshot: null };
    try {
        try {
            const write = opts.snapshot || writeHeapSnapshot;
            result.snapshot = write(dir, now);
            try { pruneHeapSnapshots(dir, 3); } catch { /* ignore */ }
        }
        catch (e) {
            result.snapshotError = String(e?.message || e).slice(0, 160);
        }
        if (cfg.restart) {
            result.restarted = true;
            if (typeof opts.restartFn === 'function') {
                opts.restartFn({ pct, now, snapshot: result.snapshot, dir });
            }
            else {
                const reqFile = rootSystemPath(process.cwd(), 'restart-request.json');
                fs.mkdirSync(path.dirname(reqFile), { recursive: true });
                fs.writeFileSync(reqFile, JSON.stringify({ env: {}, reason: 'heap_guard', pct, time: now }), 'utf8');
                setTimeout(() => { try { process.exit(HEAP_GUARD_EXIT_CODE); } catch { /* ignore */ } }, 300);
            }
        }
        else {
            console.warn(`[WORK][heap-guard] heap ${pct}% лимита (порог ${cfg.pct}%) — снимок: ${result.snapshot?.name || 'не снят'}`);
        }
    }
    finally {
        _busy = false;
    }
    return result;
}
