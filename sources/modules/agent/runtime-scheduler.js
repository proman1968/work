// @ts-check
/**
 * Единый планировщик ресурсов рантайма агента (НЕ путать с scheduler.js — расписаниями узлов):
 *  - очередь LLM-вызовов с приоритетами interactive > subagent > batch (фоновые прогоны — batch);
 *  - для локального движка (:8731) учитывает слоты KV и занятость /health + /cache,
 *    резервирует слот под интерактивный запрос и притормаживает пакетные;
 *  - для облачных провайдеров — адаптивный параллелизм с backpressure на 429/перегрузку;
 *  - ограничитель медиа-операций (sharp/рендер PDF) и контроль давления по памяти.
 *
 * Модуль не зависит от дерева WORK и может использоваться как из ядра агента,
 * так и из data-модулей $ai через глобальный планировщик.
 */
import os from 'node:os';
import { log } from './log.js';
import { isLocalBaseUrl } from './util.js';

export const LLM_PRIORITY = Object.freeze({
    interactive: 0,
    subagent: 1,
    batch: 2,
});

const PRIORITY_ORDER = ['interactive', 'subagent', 'batch'];
const CLOUD_PENALTY_MS = 15_000;
const ENGINE_CACHE_MS = 2_000;
const MEDIA_PRESSURE_WAIT_MS = 3_000;

function normPriority(p) {
    const s = String(p || '').trim().toLowerCase();
    return s in LLM_PRIORITY ? s : 'interactive';
}

/** Локальная ли модель (встроенный движок или локальный HTTP-провайдер). */
export function isLocalAi(ai) {
    if (!ai || typeof ai !== 'object')
        return false;
    const proto = String(ai.protocol || ai.DATA?.protocol || '').toLowerCase();
    if (proto === 'halogen' || proto === 'local')
        return true;
    const base = String(ai.baseUrl || ai.DATA?.baseUrl || '').trim();
    if (base && /:8731(\/|$)/.test(base))
        return true;
    return isLocalBaseUrl(base);
}

function aiBaseUrl(ai) {
    if (!ai || typeof ai !== 'object')
        return '';
    return String(ai.baseUrl || ai.DATA?.baseUrl || '').trim();
}

/** Снимок памяти процесса/системы. */
export function defaultResourceProbe() {
    const mem = process.memoryUsage?.() || { rss: 0 };
    let free = 0;
    let total = 0;
    try {
        free = Number(os.freemem()) || 0;
        total = Number(os.totalmem()) || 0;
    }
    catch { /* ignore */ }
    const rss = Number(mem.rss) || 0;
    const freeRatio = total > 0 ? free / total : 1;
    const pressure = (total > 0 && free < 256 * 1024 * 1024 && freeRatio < 0.08) || rss > 3.5 * 1024 * 1024 * 1024;
    return { rss, free, total, freeRatio, pressure };
}

async function fetchJson(url, timeoutMs = 800) {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok)
        return null;
    return res.json().catch(() => null);
}

/** Лёгкий зонд локального движка: /health + /cache. */
async function defaultEngineProbe(meta) {
    const origin = String(meta?.origin || '').trim();
    if (!origin || !/^https?:\/\//i.test(origin))
        return null;
    if ((process.env.NODE_TEST_CONTEXT || process.env.WORK_TEST) && !meta?.forceProbe)
        return null;
    const [health, cache] = await Promise.all([
        fetchJson(origin + '/health').catch(() => null),
        fetchJson(origin + '/cache').catch(() => null),
    ]);
    if (!health && !cache)
        return { online: false, queued: 0, usageRatio: 0, busyRegions: 0, kvSlots: 0 };
    const pool = cache?.pool && typeof cache.pool === 'object' ? cache.pool : (cache || {});
    const queued = Number(health?.queued ?? health?.queue ?? 0) || 0;
    const usageRatio = Number(pool.usage_ratio ?? pool.usageRatio ?? 0) || 0;
    const busyRegions = Number(pool.busy_regions ?? pool.busyRegions ?? 0) || 0;
    const heldRegions = Number(pool.held_regions ?? pool.heldRegions ?? 0) || 0;
    const kvSlots = Number(health?.kv_slots ?? health?.kvSlots ?? health?.slots ?? cache?.kv_slots ?? cache?.kvSlots ?? pool.slots ?? 0) || 0;
    return {
        online: Boolean(health || cache),
        queued,
        longestWaitS: Number(health?.longest_wait_s ?? health?.longestWaitS ?? 0) || 0,
        usageRatio,
        busyRegions,
        heldRegions,
        kvSlots,
    };
}

export class RuntimeScheduler {
    constructor(opts = {}) {
        this.engineProbe = typeof opts.engineProbe === 'function' ? opts.engineProbe : defaultEngineProbe;
        this.resourceProbe = typeof opts.resourceProbe === 'function' ? opts.resourceProbe : defaultResourceProbe;
        this.cloudMax = Math.max(1, Number(opts.cloudMax) || 2);
        this.localSlotsDefault = Math.max(1, Number(opts.localSlots) || 2);
        this.mediaMax = Math.max(1, Number(opts.mediaConcurrency) || 2);
        this.reserveInteractive = opts.reserveInteractive !== false;
        this.engineCacheMs = Math.max(0, Number(opts.engineCacheMs) || ENGINE_CACHE_MS);
        this._queues = { interactive: [], subagent: [], batch: [] };
        this._active = 0;
        this._activeBy = { interactive: 0, subagent: 0, batch: 0 };
        this._mediaQueue = [];
        this._mediaActive = 0;
        this._mediaWeights = new Map();
        this._cloudPenaltyUntil = 0;
        this._engineCache = new Map();
        this._retryTimer = null;
        this._mediaRetryTimer = null;
        this._mediaPressureSince = 0;
    }

    reset() {
        this._queues = { interactive: [], subagent: [], batch: [] };
        this._active = 0;
        this._activeBy = { interactive: 0, subagent: 0, batch: 0 };
        this._mediaQueue = [];
        this._mediaActive = 0;
        this._mediaWeights.clear();
        this._cloudPenaltyUntil = 0;
        this._engineCache.clear();
        if (this._retryTimer)
            clearTimeout(this._retryTimer);
        if (this._mediaRetryTimer)
            clearTimeout(this._mediaRetryTimer);
        this._retryTimer = null;
        this._mediaRetryTimer = null;
        this._mediaPressureSince = 0;
    }

    memoryState() {
        try {
            return this.resourceProbe() || defaultResourceProbe();
        }
        catch {
            return defaultResourceProbe();
        }
    }

    memoryPressure() {
        return Boolean(this.memoryState().pressure);
    }

    async engineState(meta = {}) {
        const origin = String(meta.origin || '').trim();
        if (!origin) {
            if (meta.local)
                return { online: false, queued: 0, usageRatio: 0, busyRegions: 0, kvSlots: 0 };
            return null;
        }
        const now = Date.now();
        const cached = this._engineCache.get(origin);
        if (cached && now - cached.at < this.engineCacheMs)
            return cached.state;
        let state = null;
        try {
            state = await this.engineProbe(meta);
        }
        catch (e) {
            log.debug('runtime-scheduler.engine', e);
            state = null;
        }
        if (state)
            this._engineCache.set(origin, { state, at: now });
        return state;
    }

    async localSlots(meta) {
        const st = await this.engineState(meta);
        const slots = Number(st?.kvSlots) || 0;
        return slots > 0 ? slots : this.localSlotsDefault;
    }

    cloudLimit() {
        return Date.now() < this._cloudPenaltyUntil ? 1 : this.cloudMax;
    }

    reportLlmError(err, meta = {}) {
        const msg = String(err?.message || err?.code || err || '');
        if (!meta.local && /429|rate.?limit|too many requests|overloaded|503/i.test(msg)) {
            this._cloudPenaltyUntil = Date.now() + CLOUD_PENALTY_MS;
        }
    }

    _canStart(priority, meta, maxOverride = null) {
        if (maxOverride == null)
            return true;
        if (this._active >= maxOverride)
            return false;
        if (!meta.local || priority === 'interactive' || !this.reserveInteractive || maxOverride <= 1)
            return true;
        const nonInteractive = this._activeBy.subagent + this._activeBy.batch;
        if (nonInteractive >= maxOverride - 1)
            return false;
        return true;
    }

    _pickNext() {
        for (const priority of PRIORITY_ORDER) {
            const q = this._queues[priority];
            if (!q.length)
                continue;
            for (let i = 0; i < q.length; i++) {
                const item = q[i];
                if (item.cancelled)
                    continue;
                const max = item.meta.local ? item.max : this.cloudLimit();
                if (this._canStart(priority, item.meta, max) && !item.blockedByEngine) {
                    q.splice(i, 1);
                    return item;
                }
            }
        }
        return null;
    }

    _scheduleRetry(delay = 600) {
        if (this._retryTimer)
            return;
        this._retryTimer = setTimeout(() => {
            this._retryTimer = null;
            this._drain();
        }, delay);
        this._retryTimer.unref?.();
    }

    _drain() {
        while (true) {
            const item = this._pickNext();
            if (!item) {
                const hasQueued = PRIORITY_ORDER.some(p => this._queues[p].some(x => !x.cancelled));
                if (hasQueued) {
                    const blocked = PRIORITY_ORDER.some(p => this._queues[p].some(x => !x.cancelled && x.blockedByEngine));
                    if (blocked)
                        this._scheduleRetry(650);
                }
                return;
            }
            const priority = item.priority;
            this._active++;
            this._activeBy[priority]++;
            let released = false;
            const release = () => {
                if (released)
                    return;
                released = true;
                this._active = Math.max(0, this._active - 1);
                this._activeBy[priority] = Math.max(0, this._activeBy[priority] - 1);
                this._drain();
            };
            item.resolve(release);
        }
    }

    async _maxFor(meta) {
        if (!meta.local)
            return this.cloudLimit();
        return this.localSlots(meta);
    }

    async _isBatchBlockedByEngine(meta) {
        if (!meta.local)
            return false;
        const st = await this.engineState(meta);
        if (!st)
            return false;
        return (Number(st.queued) || 0) > 0
            || (Number(st.usageRatio) || 0) > 0.85
            || (Number(st.busyRegions) || 0) > 0;
    }

    /**
     * Занять слот LLM. Возвращает функцию освобождения.
     * @param {'interactive'|'subagent'|'batch'} priority
     * @param {{ local?: boolean, ai?: any, origin?: string, signal?: AbortSignal }} [meta]
     * @returns {Promise<() => void>}
     */
    async acquireLlmSlot(priority = 'interactive', meta = {}) {
        const p = normPriority(priority);
        const local = meta.local != null ? Boolean(meta.local) : isLocalAi(meta.ai);
        const origin = String(meta.origin || '').trim()
            || (() => { try { return new URL(aiBaseUrl(meta.ai)).origin; } catch { return ''; } })();
        const info = { ...meta, local, origin };
        if (info.signal?.aborted)
            throw Object.assign(new Error('aborted'), { name: 'AbortError' });
        const max = await this._maxFor(info);
        const blocked = p === 'batch' ? await this._isBatchBlockedByEngine(info) : false;
        return new Promise((resolve, reject) => {
            const task = { priority: p, meta: info, max, blockedByEngine: blocked, resolve, cancelled: false, onAbort: null };
            const remove = () => {
                const idx = this._queues[p].indexOf(task);
                if (idx >= 0)
                    this._queues[p].splice(idx, 1);
                task.cancelled = true;
                if (info.signal && task.onAbort)
                    info.signal.removeEventListener?.('abort', task.onAbort);
            };
            if (info.signal) {
                task.onAbort = () => {
                    remove();
                    reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
                };
                info.signal.addEventListener?.('abort', task.onAbort, { once: true });
            }
            const wrappedResolve = release => {
                if (info.signal && task.onAbort)
                    info.signal.removeEventListener?.('abort', task.onAbort);
                resolve(release);
            };
            task.resolve = wrappedResolve;
            this._queues[p].push(task);
            if (blocked) {
                // Не держим общий поток: проверяем занятость движка перед стартом пакетного вызова
                const recheck = async () => {
                    while (!task.cancelled && this._queues[p].includes(task)) {
                        const stillBlocked = await this._isBatchBlockedByEngine(info);
                        task.blockedByEngine = stillBlocked;
                        if (!stillBlocked) {
                            this._drain();
                            return;
                        }
                        await new Promise(r => setTimeout(r, 650));
                    }
                };
                recheck().catch(() => {});
            }
            // Разрешаем старт, когда слоты появятся; для локального движка max может обновиться из /cache
            if (local) {
                this._maxFor(info).then(freshMax => {
                    task.max = freshMax;
                    this._drain();
                }).catch(() => {});
            }
            this._drain();
        });
    }

    /** Обёртка async-generator потока LLM: слот захватывается на всё время стрима. */
    async *scheduleStream(priority, meta, source) {
        const p = normPriority(priority);
        const local = meta?.local != null ? Boolean(meta.local) : isLocalAi(meta?.ai);
        const info = { ...(meta || {}), local };
        const release = await this.acquireLlmSlot(p, info);
        let failed = null;
        try {
            yield* source;
        }
        catch (e) {
            failed = e;
            this.reportLlmError(e, info);
            throw e;
        }
        finally {
            release();
        }
    }

    /** Выполнить произвольную LLM-операцию под слотом (удобно для тестов/пайплайна). */
    async runLlm(priority, meta, fn) {
        const release = await this.acquireLlmSlot(priority, meta);
        try {
            return await fn();
        }
        catch (e) {
            this.reportLlmError(e, { ...(meta || {}), local: meta?.local != null ? Boolean(meta.local) : isLocalAi(meta?.ai) });
            throw e;
        }
        finally {
            release();
        }
    }

    // ---- Медиа-операции (sharp/рендер PDF) ----
    _mediaCanStart(weight) {
        const max = this.mediaMax;
        if (this._mediaActive <= 0)
            return true;
        return this._mediaActive + weight <= max;
    }

    _drainMedia() {
        while (this._mediaQueue.length) {
            const task = this._mediaQueue[0];
            if (task.cancelled) {
                this._mediaQueue.shift();
                continue;
            }
            const pressure = this.memoryPressure();
            const now = Date.now();
            if (pressure) {
                if (!this._mediaPressureSince)
                    this._mediaPressureSince = now;
                if (now - this._mediaPressureSince < MEDIA_PRESSURE_WAIT_MS) {
                    if (!this._mediaRetryTimer) {
                        this._mediaRetryTimer = setTimeout(() => {
                            this._mediaRetryTimer = null;
                            this._drainMedia();
                        }, 250);
                        this._mediaRetryTimer.unref?.();
                    }
                    return;
                }
            }
            else {
                this._mediaPressureSince = 0;
            }
            if (!this._mediaCanStart(task.weight)) {
                if (!this._mediaRetryTimer) {
                    // ждём освобождения слота (release вызовет _drainMedia)
                }
                return;
            }
            this._mediaQueue.shift();
            this._mediaActive += 1;
            this._mediaWeights.set(task, task.weight);
            let released = false;
            const release = () => {
                if (released)
                    return;
                released = true;
                this._mediaActive = Math.max(0, this._mediaActive - 1);
                this._mediaWeights.delete(task);
                this._drainMedia();
            };
            task.resolve(release);
        }
    }

    /** Занять медиа-слот (по умолчанию 2 параллельных лёгких операции; тяжёлый PDF — вес 2). */
    async acquireMediaSlot({ weight = 1, signal } = {}) {
        if (signal?.aborted)
            throw Object.assign(new Error('aborted'), { name: 'AbortError' });
        const w = Math.max(1, Math.min(this.mediaMax, Number(weight) || 1));
        return new Promise((resolve, reject) => {
            const task = { weight: w, resolve: null, cancelled: false, onAbort: null };
            const remove = () => {
                const idx = this._mediaQueue.indexOf(task);
                if (idx >= 0)
                    this._mediaQueue.splice(idx, 1);
                task.cancelled = true;
                if (signal && task.onAbort)
                    signal.removeEventListener?.('abort', task.onAbort);
            };
            if (signal) {
                task.onAbort = () => {
                    remove();
                    reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
                };
                signal.addEventListener?.('abort', task.onAbort, { once: true });
            }
            task.resolve = release => {
                if (signal && task.onAbort)
                    signal.removeEventListener?.('abort', task.onAbort);
                resolve(release);
            };
            this._mediaQueue.push(task);
            this._drainMedia();
        });
    }

    async withMediaSlot(fn, opts = {}) {
        const release = await this.acquireMediaSlot(opts);
        try {
            return await fn();
        }
        finally {
            release();
        }
    }

    stats() {
        return {
            llmActive: this._active,
            llmActiveBy: { ...this._activeBy },
            llmQueued: {
                interactive: this._queues.interactive.length,
                subagent: this._queues.subagent.length,
                batch: this._queues.batch.length,
            },
            mediaActive: this._mediaActive,
            mediaQueued: this._mediaQueue.length,
        };
    }
}

/** Глобальный планировщик процесса WORK. */
export const runtimeScheduler = new RuntimeScheduler();

export default runtimeScheduler;
