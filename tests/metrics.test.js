/**
 * Телеметрия живости сервера (sources/host/metrics.js + методы $server metrics_snapshot/metrics_log_tail):
 * счётчики/тайминги, форма снимка, WS-статистика, запись JSONL с ротацией, кольцо, чтение хвоста, методы.
 */
import '../sources/reactor.js';
import { it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { $server } from '../sources/server/server.js';
import {
    metricsInc, metricsTiming, metricsCounters, takeMetricsSample, collectWsStats, collectTreeStats,
    appendMetricsLine, readMetricsTail, sampleMetrics, metricsRing, startMetrics, stopMetrics,
    resetMetricsForTests, METRICS_RING_MAX, metricsStatus, markMetricsDisabled, ENGINE_TIMEOUT_MS,
} from '../sources/host/metrics.js';
import { serverMetricsMethods } from '../sources/server/class/metrics.js';

it('metricsInc/metricsTiming: счётчики копятся, снимок забирает дельту и обнуляет её', () => {
    resetMetricsForTests();
    metricsInc('wsConnect');
    metricsInc('wsConnect', 2);
    metricsInc('watchEvents');
    metricsTiming('userActiveTasks', 12);
    metricsTiming('userActiveTasks', 8);
    const c = metricsCounters();
    assert.equal(c.counters.wsConnect, 3);
    assert.equal(c.timings.userActiveTasks.count, 2);
    assert.equal(c.timings.userActiveTasks.ms, 20);

    const sample = takeMetricsSample(1_700_000_000_000);
    assert.equal(sample.counters.wsConnect, 3, 'снимок несёт дельту интервала');
    assert.equal(sample.counters.watchEvents, 1);
    assert.equal(typeof sample.mem.rss, 'number');
    assert.equal(typeof sample.heapLimitMb, 'number');
    assert.ok(sample.iso.startsWith('2023-11-14'));
    assert.ok(sample.ws && typeof sample.ws.sessionsTotal === 'number');
    assert.ok(sample.cpu && typeof sample.cpu.pct === 'number' && typeof sample.cpu.user === 'number', 'CPU процесса за интервал');
    assert.ok(sample.tree === null || typeof sample.tree.nodes === 'number', 'сводка по дереву в памяти');

    const next = takeMetricsSample(1_700_000_030_000);
    assert.deepEqual(next.counters, {}, 'после снимка счётчики интервала обнулены');
    assert.equal(typeof next.cpu.pct, 'number', 'CPU-дельта считается между снимками');
    resetMetricsForTests();
});

it('collectWsStats: считает сессии, OPEN/мёртвые сокеты и неотправленные буферы (топ)', () => {
    const sessions = {
        a: { uid: 'U1', sockets: { s1: { ws: { readyState: 1, bufferedAmount: 0 } }, s2: { ws: { readyState: 1, bufferedAmount: 2048 } } } },
        b: { uid: 'U2', sockets: { s3: { ws: { readyState: 3, bufferedAmount: 100 } } } },
        c: { uid: 'U3', sockets: {} },
    };
    const st = collectWsStats(sessions);
    assert.equal(st.sessionsTotal, 3);
    assert.equal(st.sessionsWithSockets, 2);
    assert.equal(st.sockets, 3);
    assert.equal(st.open, 2);
    assert.equal(st.dead, 1);
    assert.equal(st.bufferedSum, 2148);
    assert.equal(st.bufferedMax, 2048);
    assert.equal(st.topBuffered[0].buffered, 2048);
    assert.equal('uid' in st.topBuffered[0], false, 'снимок обезличен — uid в топе буферов нет');
    assert.deepEqual(collectWsStats(null), {
        sessionsTotal: 0, sessionsWithSockets: 0, sockets: 0, open: 0, dead: 0,
        bufferedSum: 0, bufferedMax: 0, topBuffered: [],
    });
});

it('collectTreeStats: считает живые узлы и слоты __items__ без имён (с потолком обхода)', () => {
    const leaf = { __items__: { a: { __items__: {} }, b: { __items__: {} } } };
    const root = { __items__: { leaf, plain: null } };
    const st = collectTreeStats(root);
    assert.equal(st.nodes, 4, 'корень + leaf + два ребёнка');
    assert.equal(st.entries, 4, 'слоты __items__: leaf, plain, a, b');
    assert.equal(st.capped, undefined);
    assert.equal(collectTreeStats(null), null);
    const capped = collectTreeStats(root, 1);
    assert.equal(capped.capped, true, 'обход ограничен потолком');
    assert.ok(!JSON.stringify(st).includes('leaf'), 'сводка обезличена — без имён и путей');
});

it('appendMetricsLine/readMetricsTail: JSONL пишется, ротация по размеру, хвост читается', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'work-metrics-'));
    const file = path.join(dir, 'work-metrics.log');
    try {
        assert.equal(appendMetricsLine(file, '{"n":1,"pad":"aaaaaaaaaa"}', 10_000), true);
        assert.equal(appendMetricsLine(file, '{"n":2,"pad":"bbbbbbbbbb"}', 10_000), true);
        assert.equal(appendMetricsLine(file, '{"n":3,"pad":"cccccccccc"}', 10_000), true);
        assert.deepEqual(readMetricsTail(file, 2).map(l => JSON.parse(l).n), [2, 3]);
        assert.deepEqual(readMetricsTail(file, 500).map(l => JSON.parse(l).n), [1, 2, 3]);

        // ротация: файл превысил потолок — уезжает в .1, новый начинается с нуля
        appendMetricsLine(file, '{"n":4,"pad":"dddddddddd"}', 10);
        const kept = readMetricsTail(file, 10).map(l => JSON.parse(l).n);
        assert.deepEqual(kept, [4], 'после ротации в основном файле — новый снимок');
        const rotated = readMetricsTail(file + '.1', 10).map(l => JSON.parse(l).n);
        assert.deepEqual(rotated, [1, 2, 3], 'ротированный журнал сохранён в .1');
        assert.deepEqual(readMetricsTail(path.join(dir, 'нет.log'), 5), [], 'нет файла — пустой список');
    }
    finally {
        try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
});

it('sampleMetrics: снимок идёт в кольцо и в файл; кольцо ограничено; start/stop управляют записью', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'work-metrics-'));
    const file = path.join(dir, 'work-metrics.log');
    try {
        resetMetricsForTests();
        const s1 = await sampleMetrics(Date.now());
        assert.ok(s1.t && s1.ws, 'снимок сформирован');
        assert.ok(Array.isArray(metricsRing()));
        // без startMetrics файл не пишется
        assert.equal(fs.existsSync(file), false);

        startMetrics({ intervalMs: 1000, filePath: file, maxBytes: 10_000 });
        // первый тик выполняется сразу при старте (асинхронно — ждём записи в файл)
        const deadline = Date.now() + 3000;
        let lines = [];
        while (Date.now() < deadline) {
            lines = readMetricsTail(file, 10);
            if (lines.length >= 1)
                break;
            await new Promise(r => setTimeout(r, 25));
        }
        assert.ok(lines.length >= 1, 'телеметрия пишется в файл');
        const parsed = JSON.parse(lines.at(-1));
        assert.ok(parsed.t && parsed.mem && parsed.ws && typeof parsed.loop === 'object', 'строка — валидный снимок с event-loop гистограммой');
        stopMetrics();
        resetMetricsForTests();
    }
    finally {
        try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
});

it('методы $server metrics_snapshot/metrics_log_tail: READ-уровень, обезличенный хвост без путей', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'work-metrics-'));
    const file = path.join(dir, 'work-metrics.log');
    try {
        const { MEMBERS, LEVEL } = await import('../sources/server/access/gateway.js');
        assert.equal(MEMBERS.metrics_snapshot, LEVEL.READ, 'метод шлюза — READ (снимки обезличены)');
        assert.equal(MEMBERS.metrics_log_tail, LEVEL.READ, 'метод шлюза — READ (хвост обезличен)');
        assert.equal(MEMBERS.supervisor_status, LEVEL.READ, 'статус надзора — READ (без путей и секретов)');
        assert.equal(MEMBERS.heap_snapshot, LEVEL.BOSS, 'heap-снимок процесса — только BOSS');
        resetMetricsForTests();
        startMetrics({ intervalMs: 1000, filePath: file, maxBytes: 10_000 });
        await new Promise(r => setTimeout(r, 150));
        stopMetrics();
        let levels = [];
        const ctx = {
            assertAccess: async (_p, level) => { levels.push(level); },
            constructor: { ACCESS_LEVEL: { READ: 'read' } },
        };
        const snap = await serverMetricsMethods.metrics_snapshot.call(ctx, { limit: 5 });
        assert.deepEqual(levels, ['read'], 'проверка доступа запрошена на уровне READ');
        assert.ok(Array.isArray(snap.samples) && snap.samples.length >= 1);
        assert.ok(snap.samples.length <= 5);
        assert.equal(snap.intervalMs, 1000);
        assert.equal(snap.enabled, true, 'телеметрия запущена');
        assert.equal(typeof snap.startedAt, 'number');
        assert.equal(snap.disabledReason, null);
        assert.ok(snap.counters && snap.timings);

        const tail = await serverMetricsMethods.metrics_log_tail.call(ctx, { lines: 1 });
        assert.equal(tail.lines.length, 1);
        assert.equal(tail.file, undefined, 'метод не отдаёт абсолютный путь сервера');
        assert.ok(JSON.parse(tail.lines[0]).t);

        let denied = 0;
        const badCtx = { assertAccess: async () => { denied++; throw new Error('Доступ запрещён'); }, constructor: { ACCESS_LEVEL: { READ: 'read' } } };
        await assert.rejects(() => serverMetricsMethods.metrics_snapshot.call(badCtx, {}));
        assert.equal(denied, 1, 'метод уважает проверку доступа');
        assert.equal(METRICS_RING_MAX, 240);
        assert.ok($server.prototype.metrics_snapshot, 'метод объявлен на прототипе $server');
        assert.ok($server.prototype.metrics_log_tail, 'метод log_tail объявлен на прототипе $server');
    }
    finally {
        stopMetrics();
        resetMetricsForTests();
        try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
});

it('статус телеметрии: причина отключения видна в metrics_snapshot; таймаут статуса движка конечен', async () => {
    resetMetricsForTests();
    markMetricsDisabled('WORK_METRICS=0');
    const st = metricsStatus();
    assert.equal(st.enabled, false);
    assert.equal(st.disabledReason, 'WORK_METRICS=0');
    const ctx = {
        assertAccess: async () => {},
        constructor: { ACCESS_LEVEL: { READ: 'read' } },
    };
    const snap = await serverMetricsMethods.metrics_snapshot.call(ctx, { limit: 1 });
    assert.equal(snap.intervalMs, 0);
    assert.equal(snap.enabled, false);
    assert.equal(snap.disabledReason, 'WORK_METRICS=0', 'видно, почему телеметрия не стартовала');
    assert.ok(ENGINE_TIMEOUT_MS > 0 && ENGINE_TIMEOUT_MS <= 5000, 'ожидание статуса движка ограничено');
    resetMetricsForTests();
});

it('supervisor_status: READ-метод отдаёт надзор/автозапуск/диагностику без путей; heap_snapshot — только BOSS', async () => {
    const levels = [];
    const ctx = {
        assertAccess: async (_p, level) => { levels.push(level); },
        constructor: { ACCESS_LEVEL: { READ: 'read' } },
        roles: async () => [],
    };
    const st = await serverMetricsMethods.supervisor_status.call(ctx, {});
    assert.deepEqual(levels, ['read']);
    assert.equal(typeof st.watchdog, 'boolean');
    assert.equal(typeof st.pid, 'number');
    assert.equal(typeof st.inspect, 'boolean');
    assert.ok(st.metrics && typeof st.metrics.enabled === 'boolean');
    assert.ok(!JSON.stringify(st).includes(':\\'), 'без абсолютных путей');

    await assert.rejects(
        () => serverMetricsMethods.heap_snapshot.call(ctx, {}),
        /Доступ запрещён/,
        'без сессии — отказ',
    );
    await assert.rejects(
        () => serverMetricsMethods.heap_snapshot.call(ctx, { session: { principal: { id: 'u1' } } }),
        /Доступ запрещён/,
        'не-BOSS — отказ',
    );
    assert.ok($server.prototype.heap_snapshot, 'метод объявлен на прототипе $server');
    assert.ok($server.prototype.supervisor_status, 'метод объявлен на прототипе $server');
});
