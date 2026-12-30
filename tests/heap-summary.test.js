/**
 * heap_summary (sources/host/heap-summary.js): стрим-разбор heap-снимка v8 без записи файла —
 * агрегаты по типу/имени (топ по размеру и количеству), границы чанков, busy-маркер.
 * Плюс: уровень доступа heap_summary/autostart_* в шлюзе, sanitizeRestartEnv для restart_server.
 */
import '../sources/reactor.js';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { summarizeHeapStream, heapSummary, compactHeapSummary } from '../sources/host/heap-summary.js';
import { $server } from '../sources/server/server.js';
import { sanitizeRestartEnv } from '../sources/server/server.js';
import { serverMetricsMethods } from '../sources/server/class/metrics.js';
import { serverAutostartMethods } from '../sources/server/class/autostart.js';

function makeSnapshotJson() {
    const fields = ['type', 'name', 'id', 'self_size', 'edge_count', 'trace_node_id', 'detachedness'];
    const types = [['hidden', 'object', 'closure'], 'string', 'number', 'number', 'number', 'number', 'number'];
    const strings = ['', 'root', 'Foo', 'Bar', 'Baz'];
    const nodes = [
        [1, 2, 1, 400000, 0, 0, 0],
        [1, 2, 2, 600000, 0, 0, 0],
        [1, 3, 3, 200000, 0, 0, 0],
        [2, 4, 4, 100000, 0, 0, 0],
    ].flat();
    return JSON.stringify({
        snapshot: { meta: { node_fields: fields, node_types: types, edge_fields: ['type', 'name_or_index', 'to_node'], edge_types: [['context', 'element'], 'string', 'number'] } },
        nodes,
        edges: [],
        strings,
    });
}

async function* chunked(text, size) {
    for (let i = 0; i < text.length; i += size)
        yield text.slice(i, i + size);
}

describe('heap_summary: агрегаты по heap без файла', () => {
    it('summarizeHeapStream: считает узлы/размер по (тип, имя), устойчив к границам чанков', async () => {
        const json = makeSnapshotJson();
        const res = await summarizeHeapStream(chunked(json, 7), { top: 5 });
        assert.equal(res.totalNodes, 4);
        assert.equal(res.totalSizeMb, 1.2, 'суммарный self_size 1.3 млн байт');
        assert.equal(res.topBySize[0].name, 'Foo');
        assert.equal(res.topBySize[0].type, 'object');
        assert.equal(res.topBySize[0].count, 2);
        assert.equal(res.topBySize[0].sizeMb, 1);
        assert.equal(res.topBySize[1].name, 'Bar');
        assert.equal(res.topBySize[2].name, 'Baz');
        assert.equal(res.topBySize[2].type, 'closure');
        assert.equal(res.types[0].type, 'object');
        assert.equal(res.types[0].count, 3);
        const byCount = res.topByCount[0];
        assert.equal(byCount.name, 'Foo', 'топ по количеству');
        assert.equal(byCount.count, 2);
    });

    it('summarizeHeapStream: пустой/битый заголовок не роняет разбор (агрегаты пустые)', async () => {
        const res = await summarizeHeapStream(chunked(JSON.stringify({ snapshot: {}, nodes: [], strings: [] }), 5));
        assert.equal(res.totalNodes, 0);
        assert.deepEqual(res.topBySize, []);
        assert.deepEqual(res.types, []);
    });

    it('heapSummary: busy-маркер ставится на время и снимается после (и при ошибке потока)', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'work-hsum-'));
        try {
            let sawBusy = false;
            async function* probing() {
                sawBusy = fs.existsSync(path.join(dir, 'heap-snapshot.busy'));
                yield* chunked(makeSnapshotJson(), 11);
            }
            const res = await heapSummary({ top: 3, dir, stream: probing() });
            assert.equal(sawBusy, true, 'во время разбора маркер есть');
            assert.equal(fs.existsSync(path.join(dir, 'heap-snapshot.busy')), false, 'после — снят');
            assert.equal(res.totalNodes, 4);
            assert.equal(typeof res.ms, 'number');
            const saved = JSON.parse(fs.readFileSync(path.join(dir, 'heap-summary-last.json'), 'utf8'));
            assert.equal(saved.totalNodes, 4, 'результат сохранён в .data/heap-summary-last.json');
            assert.equal(saved.topBySize[0].name, 'Foo');
            assert.ok(saved.savedAt && saved.uptimeSec >= 0, 'метка времени и uptime для сравнения серий');
            // при ошибке потока файл результата не перезаписывается
            const before = fs.readFileSync(path.join(dir, 'heap-summary-last.json'), 'utf8');

            async function* failing() { yield '{"snapshot"'; throw new Error('поток оборван'); }
            await assert.rejects(() => heapSummary({ dir, stream: failing() }), /поток оборван/);
            assert.equal(fs.existsSync(path.join(dir, 'heap-snapshot.busy')), false, 'при ошибке маркер тоже снят');
            assert.equal(fs.readFileSync(path.join(dir, 'heap-summary-last.json'), 'utf8'), before, 'старый результат сохранён при ошибке');
        }
        finally {
            try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
        }
    });

    it('summarizeHeapStream: Buffer-чанки с разрывом UTF-8 и экранированные строки имён', async () => {
        const json = makeSnapshotJson().replace('"Baz"', '"Кириллица\\"квота\\""');
        const buf = Buffer.from(json, 'utf8');
        async function* buffers() {
            for (let i = 0; i < buf.length; i += 5)
                yield buf.subarray(i, i + 5); // режем посреди многобайтовых символов
        }
        const res = await summarizeHeapStream(buffers(), { top: 5 });
        assert.equal(res.totalNodes, 4);
        assert.ok(res.topBySize.some(e => e.name === 'Кириллица"квота"'), 'имя с экранированием декодировано');
    });

    it('heapSummary: реальный v8.getHeapSnapshot (топ по типам) и отказ параллельному запуску', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'work-hsum-real-'));
        try {
            const res = await heapSummary({ top: 8, dir });
            assert.ok(res.totalNodes > 100, 'реальный процесс имеет тысячи узлов heap');
            assert.ok(res.totalSizeMb > 1);
            assert.ok(res.types.length > 0 && res.types[0].sizeMb > 0);
            let release;
            const gate = new Promise(r => { release = r; });
            async function* slow() { yield '{"snapshot"'; await gate; }
            const p1 = heapSummary({ dir, stream: slow() });
            await assert.rejects(() => heapSummary({ dir, stream: chunked(makeSnapshotJson(), 9) }), /уже выполняется/);
            release();
            await p1;
        }
        finally {
            try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
        }
    });

    it('compactHeapSummary: топ-15, имена обрезаны (влезает в лимит MCP), структура сохранена', () => {
        const big = {
            savedAt: 'x', uptimeSec: 10, ms: 5, totalNodes: 100, totalSizeMb: 1,
            types: Array.from({ length: 20 }, (_, i) => ({ type: 't' + i, count: 1, sizeMb: 1 })),
            topBySize: Array.from({ length: 20 }, (_, i) => ({ type: 'object', name: 'A'.repeat(500), count: i, sizeMb: i })),
            topByCount: Array.from({ length: 20 }, (_, i) => ({ type: 'array', name: 'B'.repeat(500), count: i, sizeMb: i })),
        };
        const c = compactHeapSummary(big);
        assert.equal(c.types.length, 12);
        assert.equal(c.topBySize.length, 15);
        assert.equal(c.topByCount.length, 15);
        assert.equal(c.topBySize[0].name.length, 80, 'имя обрезано до 80');
        assert.equal(c.totalNodes, 100);
        assert.ok(JSON.stringify(c, null, 1).length < 24000, 'компактная сводка влезает в лимит MCP');
        assert.equal(compactHeapSummary(null), null);
    });

    it('шлюз: heap_summary/heap_summary_last/autostart_* — только BOSS; методы объявлены на $server', async () => {
        const { MEMBERS, LEVEL } = await import('../sources/server/access/gateway.js');
        assert.equal(MEMBERS.heap_summary, LEVEL.BOSS);
        assert.equal(MEMBERS.heap_summary_last, LEVEL.BOSS);
        assert.equal(MEMBERS.autostart_install, LEVEL.BOSS);
        assert.equal(MEMBERS.autostart_status, LEVEL.BOSS, 'status делает синхронные OS-запросы — только BOSS');
        assert.ok($server.prototype.heap_summary);
        assert.ok($server.prototype.autostart_status);
        assert.ok($server.prototype.autostart_install);
        const ctx = { roles: async () => [], constructor: { ACCESS_LEVEL: { READ: 'read' } }, assertAccess: async () => {} };
        assert.ok($server.prototype.heap_summary_last);
        await assert.rejects(() => serverMetricsMethods.heap_summary.call(ctx, {}), /Доступ запрещён/);
        await assert.rejects(() => serverMetricsMethods.heap_summary_last.call(ctx, {}), /Доступ запрещён/);
        await assert.rejects(() => serverAutostartMethods.autostart_install.call(ctx, { type: 'run' }), /Доступ запрещён/);
        await assert.rejects(() => serverAutostartMethods.autostart_status.call(ctx, {}), /Доступ запрещён/);
    });

    it('sanitizeRestartEnv: белый список несекретных WORK_*-флагов', () => {
        const env = sanitizeRestartEnv({
            WORK_HEAP_MB: 8192,
            WORK_INSPECT: '1',
            WORK_DEV: 'false',
            PATH: '/evil',
            NODE_OPTIONS: '--require x',
            WORK_SECRET_KEY: 'topsecret',
            WORK_BAD: 'x'.repeat(500),
            work_lower: '1',
            WORK_EMPTY: '',
        });
        assert.deepEqual(env, { WORK_HEAP_MB: '8192', WORK_INSPECT: '1', WORK_DEV: 'false' });
        assert.equal('WORK_SECRET_KEY' in env, false, 'секреты не попадают в restart-request/argv');
        assert.deepEqual(sanitizeRestartEnv(null), {});
        assert.deepEqual(sanitizeRestartEnv('x'), {});
    });
});
