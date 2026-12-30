/**
 * Read-only методы телеметрии сервера (`$server`): последние снимки живости, хвост журнала метрик,
 * статус надзора/автозапуска и heap-снимок для разбора утечек.
 * Источник — sources/host/metrics.js (`.data/work-metrics.log`). Снимки обезличены (без uid, путей и секретов),
 * поэтому уровень доступа — READ; heap-снимок содержит данные памяти процесса — только BOSS.
 */
import fs from 'node:fs';
import path from 'node:path';
import v8 from 'node:v8';
import { $class } from '../class.js';
import { rootSystemPath } from '../../host/system-dir.js';
import { heapGuardConfig, writeHeapSnapshot, pruneHeapSnapshots } from '../../host/heap-guard.js';
import { heapSummary } from '../../host/heap-summary.js';
import {
    metricsRing, metricsCounters, metricsIntervalMs, metricsStatus, readMetricsTail, rootMetricsLogPath, METRICS_RING_MAX,
} from '../../host/metrics.js';

export const serverMetricsMethods = {
    /** Последние снимки телеметрии: память/GC, CPU, узлы дерева, задержка event loop, WS-сокеты и буферы, счётчики активности. */
    async metrics_snapshot(params = {}) {
        await this.assertAccess(params, this.constructor.ACCESS_LEVEL.READ);
        const limit = Math.max(1, Math.min(METRICS_RING_MAX, Number(params?.limit) || 60));
        const { counters, timings } = metricsCounters();
        const status = metricsStatus();
        return {
            intervalMs: metricsIntervalMs(),
            enabled: status.enabled,
            disabledReason: status.disabledReason,
            startedAt: status.startedAt,
            samples: metricsRing().slice(-limit),
            counters,
            timings,
        };
    },

    /** Хвост JSONL-журнала метрик (`.data/work-metrics.log`) — для разбора после зависания/перезапуска. */
    async metrics_log_tail(params = {}) {
        await this.assertAccess(params, this.constructor.ACCESS_LEVEL.READ);
        const lines = Math.max(1, Math.min(500, Number(params?.lines) || 100));
        return { lines: readMetricsTail(rootMetricsLogPath(), lines) };
    },

    /**
     * Состояние надзора (watchdog), автозапуска и диагностики процесса (READ; без путей и секретов).
     * Отвечает на вопросы «кто запустил/перезапустит сервер», «работает ли телеметрия и охрана heap».
     */
    async supervisor_status(params = {}) {
        await this.assertAccess(params, this.constructor.ACCESS_LEVEL.READ);
        let autostart = null;
        try {
            const f = rootSystemPath(process.cwd(), 'autostart.json');
            if (fs.existsSync(f)) {
                const c = JSON.parse(fs.readFileSync(f, 'utf8'));
                autostart = {
                    type: c?.type || null,
                    serviceName: c?.serviceName || null,
                    taskName: c?.taskName || null,
                };
            }
        }
        catch { autostart = null; }
        const inspectArg = process.execArgv.find(a => String(a).startsWith('--inspect'));
        const heapArg = process.execArgv.find(a => String(a).startsWith('--max-old-space-size'));
        return {
            watchdog: process.env.WORK_WATCHDOG === '1',
            pid: process.pid,
            uptimeSec: Math.round(process.uptime()),
            inspect: Boolean(inspectArg),
            maxOldSpaceMb: heapArg ? Number(String(heapArg).split('=')[1]) || null : null,
            heapGuardPct: heapGuardConfig().pct || null,
            metrics: metricsStatus(),
            autostart,
        };
    },

    /**
     * Снять heap-снимок процесса в `.data/` (только BOSS корня; синхронно, кратко блокирует event loop).
     * Возвращает имя файла (без абсолютного пути), размер и время снятия.
     */
    async heap_snapshot(params = {}) {
        const uid = $class.resolveUid(params);
        if (!uid)
            throw new Error('Доступ запрещён');
        const roles = await this.roles(params).catch(() => []);
        if (!roles.includes('BOSS'))
            throw new Error('Доступ запрещён');
        const dir = path.join(process.cwd(), '.data');
        const keep = Math.max(1, Math.min(10, Number(params?.keep) || 3));
        const startedAt = Date.now();
        const snap = writeHeapSnapshot(dir, startedAt);
        try { pruneHeapSnapshots(dir, keep); } catch { /* ignore */ }
        const m = process.memoryUsage();
        let heapLimitMb = null;
        try { heapLimitMb = Math.round(v8.getHeapStatistics().heap_size_limit / 1048576); } catch { heapLimitMb = null; }
        return {
            ok: true,
            file: snap.name,
            sizeMb: snap.sizeMb,
            ms: Date.now() - startedAt,
            heapUsedMb: Math.round(m.heapUsed / 1048576),
            heapLimitMb,
        };
    },

    /**
     * Сводка по heap процесса без записи гигабайтного файла (BOSS): стримит v8.getHeapSnapshot()
     * и отдаёт топ типов/имён по размеру и количеству — для сравнения «до/после» удалённо.
     * Блокирует event loop на время разбора (busy-маркер защищает от health-check watchdog).
     */
    async heap_summary(params = {}) {
        const uid = $class.resolveUid(params);
        if (!uid)
            throw new Error('Доступ запрещён');
        const roles = await this.roles(params).catch(() => []);
        if (!roles.includes('BOSS'))
            throw new Error('Доступ запрещён');
        const top = Math.max(5, Math.min(100, Number(params?.top) || 25));
        const summary = await heapSummary({ top });
        return { ok: true, ...summary };
    },
};
