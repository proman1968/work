/**
 * Компиляция class.js без data:-ESM кэша (быстрый путь new Function) + весовые LRU-кэши AST merge:
 * регрессии утечек памяти — data:-модули Node не выгружает, а LIMIT по числу записей не ограничивал
 * суммарный размер 2048 полных Babel AST.
 */
import '../sources/reactor.js';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { FS } from '../sources/server/index.js';
import { $server } from '../sources/server/server.js';

describe('importScript: new Function путь и ESM-fallback', () => {
    it('export default объект с геттерами — быстрый путь (без data:-модуля)', async () => {
        const proto = await FS.$folder.importScript(`export default { a: 1, get b(){ return this.a + 1; } }`, '/TEST');
        assert.equal(proto.a, 1);
        assert.equal(proto.b, 2);
    });

    it('модульный код с const/return и top-level await', async () => {
        const proto = await FS.$folder.importScript(`const v = await Promise.resolve(3);\nexport default { v, d: v * 2 };`);
        assert.equal(proto.v, 3);
        assert.equal(proto.d, 6);
    });

    it('динамический import() внутри метода работает в new Function', async () => {
        const proto = await FS.$folder.importScript(`export default { async probe(){ const m = await import('node:fs'); return typeof m.existsSync; } }`);
        assert.equal(await proto.probe(), 'function');
    });

    it('статический import — fallback на data:-URL (работает как раньше)', async () => {
        const proto = await FS.$folder.importScript(`import fs from 'node:fs';\nexport default { ok: typeof fs.existsSync === 'function' };`);
        assert.equal(proto.ok, true);
    });

    it('шаблон/комментарий со строкой «export default» до настоящего экспорта не ломает компиляцию', async () => {
        const src = 'const tpl = `\nexport default { fake: 1 }\n`;\nexport default { tpl, real: 2 };';
        const proto = await FS.$folder.importScript(src);
        assert.equal(proto.real, 2);
        assert.ok(proto.tpl.includes('export default { fake: 1 }'), 'содержимое шаблона не изменено');
    });

    it('export default{} без пробела и с комментарием; top-level this как в ESM (undefined)', async () => {
        const a = await FS.$folder.importScript('export default{a:1}');
        assert.equal(a.a, 1);
        const b = await FS.$folder.importScript('export default /*c*/ { b: 2 }');
        assert.equal(b.b, 2);
        const c = await FS.$folder.importScript('export default { topThisUndef: this === undefined }');
        assert.equal(c.topThisUndef, true, 'strict-режим как в ESM');
    });

    it('реальный $server/class.js дерева компилируется и отдаёт свои поля', async () => {
        const fs = await import('node:fs');
        const raw = fs.readFileSync('$server/class.js', 'utf8');
        const proto = await FS.$folder.importScript(raw, '/$server/class.js');
        assert.equal(proto.isServer, true);
        assert.ok(proto.ACCESS && proto.ACCESS.heap_summary === 'admin');
    });

    it('реэкспорт/именованный export не ломает fallback', async () => {
        const proto = await FS.$folder.importScript(`export const x = 1;\nexport default { y: 2 };`);
        assert.equal(proto.y, 2);
    });
});

describe('merge AST-кэши: весовой LRU', () => {
    it('_mergeLruSetW вытесняет по весу и по числу записей, _mergeLruDelete корректирует вес', () => {
        const map = new Map();
        $server._mergeLruSetW(map, 'a', { v: 1 }, 10, 50, 120);
        $server._mergeLruSetW(map, 'b', { v: 2 }, 10, 50, 120);
        $server._mergeLruSetW(map, 'c', { v: 3 }, 10, 50, 120); // 150 > 120 → вытесняется a
        assert.deepEqual([...map.keys()], ['b', 'c']);
        assert.equal(map.__weight, 100);
        $server._mergeLruSetW(map, 'd', { v: 4 }, 2, 10, 1000); // лимит записей 2 → вытесняется b
        assert.deepEqual([...map.keys()], ['c', 'd']);
        assert.equal(map.__weight, 60);
        assert.equal($server._mergeLruDelete(map, 'c'), true);
        assert.equal(map.__weight, 10);
        assert.equal($server._mergeLruDelete(map, 'nope'), false);
    });

    it('clearMergeCache и частичная инвалидация синхронизируют веса', () => {
        const map = new Map();
        $server._mergeLruSetW(map, 'p1', { ast: 1 }, 10, 40, 1000);
        $server._mergeLruSetW(map, 'p2', { ast: 2 }, 10, 30, 1000);
        assert.equal(map.__weight, 70);
        $server.clearMergeCache(map);
        assert.equal(map.size, 0);
        assert.equal(map.__weight, 0);
        assert.equal(map.__weights.size, 0, 'служебные веса тоже очищены');

        // частичная инвалидация через $server: вес удалённой записи вычитается
        const saved = { prefix: $server.__merge_prefix_cache__, files: $server.__file_ast_cache__, pairs: $server.__merge_pairs__ };
        $server.__file_ast_cache__ = new Map();
        $server.__merge_prefix_cache__ = new Map();
        $server.__merge_pairs__ = new Map();
        try {
            $server._mergeLruSetW($server.__file_ast_cache__, '/X/a/class.js', { sig: '1:10', ast: {} }, 10, 20, 1000);
            $server._mergeLruSetW($server.__file_ast_cache__, '/Y/b/class.js', { sig: '1:10', ast: {} }, 10, 30, 1000);
            assert.equal($server.__file_ast_cache__.__weight, 50);
            const removed = $server.invalidateMergeCaches(['/X']);
            assert.equal(removed, 1);
            assert.equal($server.__file_ast_cache__.size, 1);
            assert.equal($server.__file_ast_cache__.__weight, 30, 'вес оставшейся записи');
            assert.deepEqual([...$server.__file_ast_cache__.keys()], ['/Y/b/class.js']);
        }
        finally {
            $server.__merge_prefix_cache__ = saved.prefix;
            $server.__file_ast_cache__ = saved.files;
            $server.__merge_pairs__ = saved.pairs;
        }
    });

    it('константы кэшей ограничены (AST по числу и весу)', () => {
        assert.ok($server.MERGE_PREFIX_LIMIT <= 512);
        assert.ok($server.MERGE_PREFIX_WEIGHT <= 8 * 1024 * 1024);
        assert.ok($server.MERGE_FILE_AST_LIMIT <= 1024);
        assert.ok($server.MERGE_FILE_AST_WEIGHT <= 8 * 1024 * 1024);
        assert.ok($server.MERGE_PAIR_WEIGHT <= 8 * 1024 * 1024);
    });

    it('supervisor_status отдаёт размеры кэшей (диагностика роста памяти)', async () => {
        const { serverMetricsMethods } = await import('../sources/server/class/metrics.js');
        const ctx = { assertAccess: async () => {}, constructor: $server };
        const st = await serverMetricsMethods.supervisor_status.call(ctx, {});
        assert.ok(st.caches && typeof st.caches.mergePrefix === 'number', 'caches.mergePrefix');
        assert.equal(typeof st.caches.mergeFileAst, 'number');
        assert.equal(typeof st.caches.scriptCache, 'number');
    });
});
