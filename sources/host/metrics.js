/**
 * Телеметрия живости сервера WORK (`sources/host/metrics.js`).
 *
 * Каждые N секунд (по умолчанию 30, `WORK_METRICS_MS`) снимает дешёвый снимок состояния процесса:
 * память/GC (process.memoryUsage + v8.getHeapStatistics), CPU за интервал (process.cpuUsage),
 * число живых узлов дерева в памяти (__items__, без имён), задержку event loop (monitorEventLoopDelay),
 * WS-сессии/сокеты и их неотправленные буферы, активные handles/requests, счётчики фоновой активности
 * (watch, планировщик, аудит, лента задач) и статус локального движка. Снимки пишутся JSONL-строками
 * в операционный журнал корня `.data/work-metrics.log` (канон п. 41: операционные файлы $server — в `.data/`,
 * рядом с server-errors.log; ротация по размеру) и держатся в кольцевом буфере памяти.
 * Снимки обезличены: без uid, путей и секретов — поэтому читаются read-only методами `$server`
 * `metrics_snapshot`/`metrics_log_tail` (READ) и по файлу на диске. Отключение: `WORK_METRICS=0`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import v8 from 'node:v8';
import { checkHeapGuard } from './heap-guard.js';

export const METRICS_INTERVAL_MS = 30_000;
export const METRICS_RING_MAX = 240;
export const METRICS_MAX_BYTES = 10 * 1024 * 1024;
export const METRICS_LOG_NAME = 'work-metrics.log';

const _counters = Object.create(null);
const _timings = Object.create(null);
const _ring = [];
let _timer = null;
let _loopDelay = null;
let _intervalMs = 0;
let _filePath = '';
let _maxBytes = METRICS_MAX_BYTES;
let _lastCpu = null;
let _startedAt = 0;
let _disabledReason = '';

/** Отметить, почему телеметрия не запущена (WORK_TEST / WORK_METRICS=0) — видно в metrics_snapshot. */
export function markMetricsDisabled(reason) {
    _disabledReason = String(reason || '');
}

/** Статус сбора телеметрии: запущен ли, с какого времени, причина отключения. */
export function metricsStatus() {
    return {
        enabled: _intervalMs > 0,
        intervalMs: _intervalMs,
        startedAt: _startedAt || null,
        disabledReason: _disabledReason || null,
    };
}

/** Учесть событие фоновой активности (connect/close/terminate, события watch, тики и т.п.). */
export function metricsInc(name, n = 1) {
    _counters[name] = (_counters[name] || 0) + n;
}

/** Учесть длительность операции (накопительно: count + суммарные мс). */
export function metricsTiming(name, ms) {
    const t = _timings[name] || (_timings[name] = { count: 0, ms: 0 });
    t.count++;
    t.ms += Math.max(0, Number(ms) || 0);
}

/** Текущие счётчики и тайминги (накопительно). */
export function metricsCounters() {
    const timings = {};
    for (const [k, v] of Object.entries(_timings))
        timings[k] = { count: v.count, ms: Math.round(v.ms) };
    return { counters: { ..._counters }, timings };
}

/** Путь к журналу метрик в операционном каталоге корня `.data/`. */
export function rootMetricsLogPath() {
    return _filePath || path.join(process.cwd(), '.data', METRICS_LOG_NAME);
}

/** Кольцевой буфер последних снимков. */
export function metricsRing() {
    return _ring.slice();
}

/** Интервал сэмплирования (мс); 0 — метрики ещё не запущены. */
export function metricsIntervalMs() {
    return _intervalMs;
}

/** Сброс состояния для тестов. */
export function resetMetricsForTests() {
    for (const k of Object.keys(_counters)) delete _counters[k];
    for (const k of Object.keys(_timings)) delete _timings[k];
    _ring.length = 0;
    if (_timer) clearInterval(_timer);
    _timer = null;
    if (_loopDelay) { try { _loopDelay.disable(); } catch { /* ignore */ } }
    _loopDelay = null;
    _intervalMs = 0;
    _filePath = '';
    _maxBytes = METRICS_MAX_BYTES;
    _lastCpu = null;
    _startedAt = 0;
    _disabledReason = '';
    _engineCache = null;
}

/** Сводка по WS-сессиям и сокетам ядра ($server.sessions). */
export function collectWsStats(sessions = globalThis.WORK?.constructor?.sessions) {
    let sessionsTotal = 0;
    let sessionsWithSockets = 0;
    let sockets = 0;
    let open = 0;
    let dead = 0;
    let bufferedSum = 0;
    let bufferedMax = 0;
    const top = [];
    for (const s of Object.values(sessions || {})) {
        sessionsTotal++;
        const list = Object.values(s?.sockets || {});
        if (!list.length)
            continue;
        sessionsWithSockets++;
        for (const sock of list) {
            sockets++;
            const ws = sock?.ws;
            const state = ws?.readyState;
            if (state === 1)
                open++;
            else
                dead++;
            const buf = Number(ws?.bufferedAmount || 0);
            bufferedSum += buf;
            if (buf > bufferedMax)
                bufferedMax = buf;
            if (buf > 0)
                top.push({ buffered: buf, state: state ?? -1 });
        }
    }
    top.sort((a, b) => b.buffered - a.buffered);
    return {
        sessionsTotal,
        sessionsWithSockets,
        sockets,
        open,
        dead,
        bufferedSum,
        bufferedMax,
        topBuffered: top.slice(0, 5),
    };
}

function histogramMs(hist) {
    if (!hist || !hist.count)
        return null;
    return {
        mean: Math.round(hist.mean / 1e5) / 10,
        p99: Math.round(hist.percentile(99) / 1e5) / 10,
        max: Math.round(hist.max / 1e5) / 10,
        count: hist.count,
    };
}

/** CPU процесса за интервал между снимками (user/system мс и доля от wall-clock в %). */
function collectCpuUsage(now) {
    try {
        const u = process.cpuUsage();
        const prev = _lastCpu;
        _lastCpu = { t: now, user: u.user, system: u.system };
        if (!prev)
            return { user: 0, system: 0, pct: 0 };
        const dt = Math.max(1, now - prev.t);
        const user = Math.max(0, Math.round((u.user - prev.user) / 1000));
        const system = Math.max(0, Math.round((u.system - prev.system) / 1000));
        return { user, system, pct: Math.round((user + system) / dt * 100) };
    }
    catch {
        return null;
    }
}

/** Сводка по дереву в памяти: число узлов и слотов __items__ (без имён и путей). */
export function collectTreeStats(root = globalThis.WORK, maxNodes = 20000) {
    if (!root || typeof root !== 'object')
        return null;
    const seen = new Set();
    const stack = [root];
    let nodes = 0;
    let entries = 0;
    let capped = false;
    while (stack.length) {
        const node = stack.pop();
        if (!node || typeof node !== 'object' || seen.has(node))
            continue;
        seen.add(node);
        nodes++;
        if (nodes > maxNodes) {
            capped = true;
            break;
        }
        let items = null;
        try { items = node.__items__; } catch { items = null; }
        if (!items || typeof items !== 'object')
            continue;
        for (const key of Object.keys(items)) {
            entries++;
            const child = items[key];
            if (child && typeof child === 'object')
                stack.push(child);
        }
    }
    return capped ? { nodes, entries, capped } : { nodes, entries };
}

/** Снять один снимок (без записи на диск). Счётчики интервала попадают в снимок и обнуляются. */
export function takeMetricsSample(now = Date.now()) {
    const cpu = collectCpuUsage(now);
    let tree = null;
    try { tree = collectTreeStats(); } catch { tree = null; }
    let mem = null;
    try {
        const m = process.memoryUsage();
        mem = {
            rss: Math.round(m.rss / 1048576),
            heapUsed: Math.round(m.heapUsed / 1048576),
            heapTotal: Math.round(m.heapTotal / 1048576),
            external: Math.round((m.external || 0) / 1048576),
            arrayBuffers: Math.round((m.arrayBuffers || 0) / 1048576),
        };
    }
    catch { /* ignore */ }
    let heapLimitMb = null;
    try { heapLimitMb = Math.round(v8.getHeapStatistics().heap_size_limit / 1048576); }
    catch { /* ignore */ }
    let loop = null;
    if (_loopDelay) {
        loop = histogramMs(_loopDelay);
        try { _loopDelay.reset(); } catch { /* ignore */ }
    }
    const counters = { ..._counters };
    for (const k of Object.keys(_counters)) delete _counters[k];
    let handles = null;
    let requests = null;
    try {
        handles = typeof process._getActiveHandles === 'function' ? process._getActiveHandles().length : null;
        requests = typeof process._getActiveRequests === 'function' ? process._getActiveRequests().length : null;
    }
    catch { /* ignore */ }
    return {
        t: now,
        iso: new Date(now).toISOString(),
        uptimeSec: Math.round(process.uptime()),
        mem,
        heapLimitMb,
        cpu,
        tree,
        loop,
        handles,
        requests,
        ws: collectWsStats(),
        counters,
    };
}

/** Дописать строку JSONL в журнал метрик с ротацией по размеру (`<file>.1`). */
export function appendMetricsLine(filePath, line, maxBytes = METRICS_MAX_BYTES) {
    try {
        const dir = path.dirname(filePath);
        if (!fs.existsSync(dir))
            fs.mkdirSync(dir, { recursive: true });
        let size = 0;
        try { size = fs.statSync(filePath).size; } catch { size = 0; }
        if (size >= maxBytes) {
            let rotated = false;
            try {
                try { fs.unlinkSync(filePath + '.1'); } catch { /* ещё нет */ }
                fs.renameSync(filePath, filePath + '.1');
                rotated = true;
            }
            catch { /* Windows: файл занят читателем — ниже обрежем, чтобы журнал не рос без предела */ }
            if (!rotated) {
                try { fs.truncateSync(filePath, 0); } catch { /* ignore */ }
            }
        }
        fs.appendFileSync(filePath, line + '\n', 'utf8');
        return true;
    }
    catch {
        return false;
    }
}

/** Последние N строк JSONL-журнала метрик (читает только хвост файла, не весь журнал). */
export function readMetricsTail(filePath, lines = 100) {
    try {
        const st = fs.statSync(filePath);
        if (!st.size)
            return [];
        const chunk = 512 * 1024;
        const start = Math.max(0, st.size - chunk);
        const buf = Buffer.alloc(st.size - start);
        const fd = fs.openSync(filePath, 'r');
        try { fs.readSync(fd, buf, 0, buf.length, start); }
        finally { fs.closeSync(fd); }
        let text = buf.toString('utf8');
        if (start > 0) {
            const nl = text.indexOf('\n');
            text = nl >= 0 ? text.slice(nl + 1) : '';
        }
        text = text.trimEnd();
        if (!text)
            return [];
        const all = text.split('\n');
        const n = Math.max(1, Math.min(500, Number(lines) || 100));
        return all.slice(-n);
    }
    catch {
        return [];
    }
}

const ENGINE_CACHE_MS = 5 * 60_000;
export const ENGINE_TIMEOUT_MS = 3000;
let _engineCache = null;

/**
 * Статус локального движка с таймаутом: зависший импорт/статус не должен останавливать запись
 * снимков телеметрии (иначе при деградации теряется вся диагностика инцидента).
 */
async function collectEngineInfo(now = Date.now()) {
    if (_engineCache && now - _engineCache.at < ENGINE_CACHE_MS)
        return _engineCache.value;
    let value = null;
    let timedOut = false;
    let timer = null;
    try {
        const timeout = new Promise(resolve => {
            timer = setTimeout(() => { timedOut = true; resolve(null); }, ENGINE_TIMEOUT_MS);
            timer.unref?.();
        });
        const m = await Promise.race([import('../modules/trainer/local-engine.js'), timeout]);
        const st = m?.getLocalEngineStatus?.({});
        if (st)
            value = { mode: st.mode, running: st.running, workerAlive: st.workerAlive, idleTimeoutMin: st.idleTimeoutMin, lastActivityAt: st.lastActivityAt };
    }
    catch { /* движок недоступен */ }
    finally {
        if (timer)
            clearTimeout(timer);
    }
    if (timedOut)
        metricsInc('metricsEngineTimeouts');
    _engineCache = { at: now, value };
    return value;
}

/** Снять снимок, дополнить статусом движка, положить в кольцо и дописать в файл. */
export async function sampleMetrics(now = Date.now()) {
    const sample = takeMetricsSample(now);
    let engine = null;
    try { engine = await collectEngineInfo(now); } catch { engine = null; }
    if (engine)
        sample.engine = engine;
    _ring.push(sample);
    if (_ring.length > METRICS_RING_MAX)
        _ring.splice(0, _ring.length - METRICS_RING_MAX);
    if (_filePath && !appendMetricsLine(_filePath, JSON.stringify(sample), _maxBytes))
        metricsInc('metricsWriteFails');
    try { checkHeapGuard(sample); } catch { /* охрана heap не должна ронять телеметрию */ }
    return sample;
}

/** Запустить периодическую телеметрию (идемпотентно). */
export function startMetrics({ intervalMs, filePath, maxBytes } = {}) {
    if (_timer)
        return _timer;
    _intervalMs = Math.max(1000, Number(intervalMs) || Number(process.env.WORK_METRICS_MS) || METRICS_INTERVAL_MS);
    _startedAt = Date.now();
    _disabledReason = '';
    _filePath = filePath || rootMetricsLogPath();
    _maxBytes = Number(maxBytes) || METRICS_MAX_BYTES;
    try {
        _loopDelay = monitorEventLoopDelay({ resolution: 20 });
        _loopDelay.enable();
    }
    catch { _loopDelay = null; }
    const tick = () => { sampleMetrics().catch(() => {}); };
    _timer = setInterval(tick, _intervalMs);
    _timer.unref?.();
    tick();
    return _timer;
}

export function stopMetrics() {
    if (_timer)
        clearInterval(_timer);
    _timer = null;
    if (_loopDelay) { try { _loopDelay.disable(); } catch { /* ignore */ } }
    _loopDelay = null;
}
