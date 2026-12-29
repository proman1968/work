/**
 * Read-only методы телеметрии сервера (`$server`): последние снимки живости и хвост журнала метрик.
 * Источник — sources/host/metrics.js (`.data/work-metrics.log`). Снимки обезличены (без uid, путей и секретов),
 * поэтому уровень доступа — READ.
 */
import { metricsRing, metricsCounters, metricsIntervalMs, readMetricsTail, rootMetricsLogPath, METRICS_RING_MAX } from '../../host/metrics.js';

export const serverMetricsMethods = {
    /** Последние снимки телеметрии: память/GC, CPU, узлы дерева, задержка event loop, WS-сокеты и буферы, счётчики активности. */
    async metrics_snapshot(params = {}) {
        await this.assertAccess(params, this.constructor.ACCESS_LEVEL.READ);
        const limit = Math.max(1, Math.min(METRICS_RING_MAX, Number(params?.limit) || 60));
        const { counters, timings } = metricsCounters();
        return {
            intervalMs: metricsIntervalMs(),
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
};
