import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import '../sources/reactor.js';
import { MERGE } from '../sources/host/babel-merge.js';
import { $server } from '../sources/server/server.js';
import { invalidateWorkCaches } from '../sources/host/watch.js';

async function evalMerged(code) {
    const url = 'data:text/javascript;base64,' + Buffer.from(code, 'utf-8').toString('base64');
    return (await import(url)).default;
}

describe('MERGE.mergeScripts (глубокое слияние class.js с компонентами)', () => {
    it('сливает метаданные и вложенный component: более близкий слой перекрывает поля и методы', async () => {
        const base = `
            const fmt = (v) => '[' + v + ']';
            export default {
                label: 'Свойства',
                order: 10,
                allowUse($ctx) { return Boolean($ctx); },
                component: {
                    imports: 'oda//icon',
                    template: '<div>base</div>',
                    get title() { return fmt(this.label); },
                    save() { return 'base-save'; },
                    extra() { return 'kept'; },
                }
            };
        `;
        const child = `
            export default {
                label: 'Реквизиты',
                component: {
                    save() { return 'child-save'; },
                }
            };
        `;
        const merged = MERGE.mergeScripts(base, child);
        const mod = await evalMerged(merged);
        assert.equal(mod.label, 'Реквизиты');
        assert.equal(mod.order, 10);
        assert.equal(mod.allowUse({}), true);
        assert.equal(mod.component.imports, 'oda//icon');
        assert.equal(mod.component.template, '<div>base</div>');
        assert.equal(mod.component.save(), 'child-save');
        assert.equal(mod.component.extra(), 'kept');
        assert.equal(mod.component.title, '[undefined]');
    });

    it('дедуплицирует одноимённые top-level объявления и импорты без SyntaxError', async () => {
        const base = `
            import { a, b } from './mod.js';
            import './side.js';
            const HELPER = 1;
            function calc(x) { return x + HELPER; }
            export default { v: calc(1) };
        `;
        const child = `
            import { b, c } from './mod.js';
            import './side.js';
            const HELPER = 10;
            function calc(x) { return x * HELPER; }
            export default { w: calc(2) };
        `;
        const merged = MERGE.mergeScripts(base, child);
        // Не должно быть дублирующего объявления HELPER/calc/b и side-effect импорта
        assert.equal((merged.match(/const HELPER/g) || []).length, 1);
        assert.equal((merged.match(/function calc/g) || []).length, 1);
        assert.equal((merged.match(/\.\/side\.js/g) || []).length, 1);
        assert.match(merged, /import\s*\{\s*a\s*\}\s*from\s*['"]\.\/mod\.js['"]/);
        assert.match(merged, /import\s*\{\s*b,\s*c\s*\}\s*from\s*['"]\.\/mod\.js['"]/);
    });

    it('нормализует ключи (foo: / "foo": / get foo() / set foo() / foo(){})', async () => {
        const base = `
            export default {
                'allowUse': true,
                get value() { return this._v ?? 1; },
                set value(v) { this._v = v; },
                mode: 'old',
            };
        `;
        const child = `
            export default {
                allowUse($ctx) { return $ctx === 'ok'; },
                get value() { return (this._v ?? 0) + 100; },
                get mode() { return 'getter-mode'; },
            };
        `;
        const merged = MERGE.mergeScripts(base, child);
        const mod = await evalMerged(merged);
        assert.equal(typeof mod.allowUse, 'function');
        assert.equal(mod.allowUse('ok'), true);
        assert.equal(mod.allowUse('no'), false);
        // парный setter из предка сохранён, getter перекрыт
        mod.value = 5;
        assert.equal(mod.value, 105);
        // getter перекрыл обычное свойство предка без дублирования
        assert.equal(mod.mode, 'getter-mode');
    });

    it('сливает массивы объектов по id, не схлопывает объекты без id и дедуплицирует примитивы', async () => {
        const base = `
            export default {
                roles: ['BOSS'],
                fields: [{ id: 'name', label: 'Имя' }, { id: 'code', label: 'Код' }],
                items: [{ a: 1 }, { b: 2 }],
            };
        `;
        const child = `
            export default {
                roles: ['BOSS', 'ADMIN'],
                fields: [{ id: 'name', required: true }],
                items: [{ c: 3 }],
            };
        `;
        const merged = MERGE.mergeScripts(base, child);
        const mod = await evalMerged(merged);
        assert.deepEqual(mod.roles, ['BOSS', 'ADMIN']);
        assert.deepEqual(mod.fields, [
            { id: 'name', label: 'Имя', required: true },
            { id: 'code', label: 'Код' },
        ]);
        assert.deepEqual(mod.items, [{ a: 1 }, { b: 2 }, { c: 3 }]);
    });

    it('mergeAsts/generateAst не мутируют входные и кэшированные AST', async () => {
        const base = await MERGE.parseScriptAst(`export default { a: 1, nested: { x: 1 } };`);
        const child = await MERGE.parseScriptAst(`export default { b: 2, nested: { y: 2 } };`);
        const beforeBase = JSON.stringify(base);
        const beforeChild = JSON.stringify(child);
        const merged = MERGE.mergeAsts(base, child);
        const mergedBeforeGenerate = JSON.stringify(merged);
        MERGE.generateAst(merged);
        assert.equal(JSON.stringify(base), beforeBase, 'AST предка не изменён');
        assert.equal(JSON.stringify(child), beforeChild, 'AST ребёнка не изменён');
        assert.equal(JSON.stringify(merged), mergedBeforeGenerate, 'generate не мутирует готовый AST');
        const mod = await evalMerged(MERGE.generateAst(merged));
        assert.deepEqual(mod, { a: 1, b: 2, nested: { x: 1, y: 2 } });
    });
});

describe('кэш префиксной сборки class.js', () => {
    const tmpDirs = [];
    after(() => {
        for (const dir of tmpDirs) {
            try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
        }
    });
    const makeFile = (dir, name, content) => {
        const file = path.join(dir, name);
        fs.writeFileSync(file, content, 'utf-8');
        return { real_dir: file, ext: 'js' };
    };
    const makeDir = () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'work-merge-cache-'));
        tmpDirs.push(dir);
        return dir;
    };
    const keyOf = (...items) => items.map(i => path.resolve(i.real_dir)).join(';');
    const spyMerge = () => {
        const counts = { parse: 0, merge: 0, generate: 0 };
        const orig = {
            parse: MERGE.parseScriptAst,
            merge: MERGE.mergeAsts,
            generate: MERGE.generateAst,
        };
        MERGE.parseScriptAst = function (...args) {
            counts.parse++;
            return orig.parse.apply(this, args);
        };
        MERGE.mergeAsts = function (...args) {
            counts.merge++;
            return orig.merge.apply(this, args);
        };
        MERGE.generateAst = function (...args) {
            counts.generate++;
            return orig.generate.apply(this, args);
        };
        return {
            counts,
            restore() {
                MERGE.parseScriptAst = orig.parse;
                MERGE.mergeAsts = orig.merge;
                MERGE.generateAst = orig.generate;
            },
        };
    };

    it('кэширует префиксы сверху вниз, не перечитывая общие A/B для веток C и D', async () => {
        const dir = makeDir();
        const A = makeFile(dir, 'a.js', `export default { a: 1, shared: { x: 1 } };`);
        const B = makeFile(dir, 'b.js', `export default { b: 2, shared: { y: 2 } };`);
        const C = makeFile(dir, 'c.js', `export default { c: 3 };`);
        const D = makeFile(dir, 'd.js', `export default { d: 4 };`);
        $server.invalidateMergeCaches();
        const spy = spyMerge();
        try {
            const codeABC = await $server.mergeFiles([A, B, C]);
            assert.deepEqual(await evalMerged(codeABC), { a: 1, b: 2, c: 3, shared: { x: 1, y: 2 } });
            assert.deepEqual(spy.counts, { parse: 3, merge: 2, generate: 1 }, 'A/B/C разобраны и слиты по разу');

            const codeABD = await $server.mergeFiles([A, B, D]);
            assert.deepEqual(await evalMerged(codeABD), { a: 1, b: 2, d: 4, shared: { x: 1, y: 2 } });
            assert.deepEqual(spy.counts, { parse: 4, merge: 3, generate: 2 }, 'D домержен к готовому A/B без повторного разбора A/B');

            const countsBeforeCached = { ...spy.counts };
            assert.equal(await $server.mergeFiles([A, B, C]), codeABC, 'готовый C берётся из кэша');
            assert.deepEqual(spy.counts, countsBeforeCached, 'повторная цепочка не запускает Babel');

            // Расширение A/B/C новым слоем использует кэшированный AST C как префикс.
            const E = makeFile(dir, 'e.js', `export default { e: 5 };`);
            const astKey = keyOf(A, B, C);
            const cached = $server.__merge_prefix_cache__.get(astKey);
            const astSnapshot = JSON.stringify(cached.ast);
            const codeABCE = await $server.mergeFiles([A, B, C, E]);
            assert.deepEqual(await evalMerged(codeABCE), { a: 1, b: 2, c: 3, e: 5, shared: { x: 1, y: 2 } });
            assert.equal(JSON.stringify(cached.ast), astSnapshot, 'кэшированный AST префикса не изменён');
            assert.equal(await $server.mergeFiles([A, B, C]), codeABC, 'старая ветка A/B/C осталась корректной');
        }
        finally {
            spy.restore();
            $server.invalidateMergeCaches();
        }
    });

    it('LRU: горячий общий префикс не вытесняется потоком новых листьев', async () => {
        const dir = makeDir();
        const A = makeFile(dir, 'a.js', `export default { a: 1 };`);
        const B = makeFile(dir, 'b.js', `export default { b: 2 };`);
        const C = makeFile(dir, 'c.js', `export default { c: 3 };`);
        const oldPrefixLimit = $server.MERGE_PREFIX_LIMIT;
        const oldAstLimit = $server.MERGE_FILE_AST_LIMIT;
        $server.MERGE_PREFIX_LIMIT = 4;
        $server.MERGE_FILE_AST_LIMIT = 64;
        $server.invalidateMergeCaches();
        try {
            await $server.mergeFiles([A, B]);
            for (let i = 0; i < 8; i++) {
                const L = makeFile(dir, `leaf-${i}.js`, `export default { leaf${i}: ${i} };`);
                await $server.mergeFiles([A, B, L]);
            }
            assert.ok($server.__merge_prefix_cache__.has(keyOf(A, B)), 'префикс A/B остался в LRU');
            assert.ok($server.__merge_prefix_cache__.size <= 4, 'размер LRU ограничен');

            const spy = spyMerge();
            try {
                const before = { ...spy.counts };
                await $server.mergeFiles([A, B, C]);
                assert.deepEqual({
                    parse: spy.counts.parse - before.parse,
                    merge: spy.counts.merge - before.merge,
                    generate: spy.counts.generate - before.generate,
                }, { parse: 1, merge: 1, generate: 1 }, 'A/B взяты из горячего LRU-префикса');
            }
            finally { spy.restore(); }
        }
        finally {
            $server.MERGE_PREFIX_LIMIT = oldPrefixLimit;
            $server.MERGE_FILE_AST_LIMIT = oldAstLimit;
            $server.invalidateMergeCaches();
        }
    });

    it('точечная инвалидация удаляет только затронутые файлы и префиксы', async () => {
        const dir = makeDir();
        const A = makeFile(dir, 'a.js', `export default { a: 1 };`);
        const B = makeFile(dir, 'b.js', `export default { b: 2 };`);
        const C = makeFile(dir, 'c.js', `export default { c: 3 };`);
        const D = makeFile(dir, 'd.js', `export default { d: 4 };`);
        $server.invalidateMergeCaches();
        try {
            await $server.mergeFiles([A, B, C]);
            await $server.mergeFiles([A, B, D]);
            assert.ok($server.__merge_prefix_cache__.has(keyOf(A, B)));
            assert.ok($server.__merge_prefix_cache__.has(keyOf(A, B, C)));
            assert.ok($server.__merge_prefix_cache__.has(keyOf(A, B, D)));
            assert.ok(Object.values($server.merges).every(v => v !== undefined), 'нет «пустых» ключей в merges');

            $server.invalidateMergeCaches([D.real_dir]);
            assert.ok($server.__merge_prefix_cache__.has(keyOf(A, B)), 'A/B не затронут');
            assert.ok($server.__merge_prefix_cache__.has(keyOf(A, B, C)), 'A/B/C не затронут');
            assert.ok(!$server.__merge_prefix_cache__.has(keyOf(A, B, D)), 'A/B/D удалён');
            assert.ok(!$server.__file_ast_cache__.has(path.resolve(D.real_dir)), 'AST D удалён');
            assert.ok(Object.values($server.merges).every(v => v !== undefined), 'merges без undefined');

            const spy = spyMerge();
            try {
                const codeC = await $server.mergeFiles([A, B, C]);
                assert.deepEqual(await evalMerged(codeC), { a: 1, b: 2, c: 3 });
                assert.deepEqual(spy.counts, { parse: 0, merge: 0, generate: 0 }, 'C полностью из кэша');

                const codeD = await $server.mergeFiles([A, B, D]);
                assert.deepEqual(await evalMerged(codeD), { a: 1, b: 2, d: 4 });
                assert.deepEqual(spy.counts, { parse: 1, merge: 1, generate: 1 }, 'A/B не перечитывались, домержен только D');
            }
            finally { spy.restore(); }

            // Внешняя правка отслеживается по mtime: цепочка пересобирается только после изменения C.
            fs.writeFileSync(C.real_dir, `export default { c: 30, changed: true };`, 'utf-8');
            const spy2 = spyMerge();
            try {
                const codeC2 = await $server.mergeFiles([A, B, C]);
                assert.deepEqual(await evalMerged(codeC2), { a: 1, b: 2, c: 30, changed: true });
                assert.deepEqual(spy2.counts, { parse: 1, merge: 1, generate: 1 }, 'пересобран только изменённый хвост');
            }
            finally { spy2.restore(); }
        }
        finally {
            $server.invalidateMergeCaches();
        }
    });

    it('watch.invalidateWorkCaches чистит статические кэши класса, а не экземпляра', async () => {
        const dir = fs.mkdtempSync(path.join(process.cwd(), '.tmp-watch-merge-'));
        tmpDirs.push(dir);
        const A = makeFile(dir, 'a.js', `export default { a: 1 };`);
        const B = makeFile(dir, 'b.js', `export default { b: 2 };`);
        const oldWork = globalThis.WORK;
        $server.invalidateMergeCaches();
        try {
            await $server.mergeFiles([A, B]);
            assert.ok($server.__merge_prefix_cache__.size > 0);
            globalThis.WORK = {
                constructor: $server,
                __items__: {},
                get_item: async () => null,
            };
            const rel = path.relative(process.cwd(), A.real_dir).replace(/\\/g, '/');
            await invalidateWorkCaches('/' + rel);
            assert.ok(!$server.__merge_prefix_cache__.has(keyOf(A)), 'префикс A удалён');
            assert.ok(!$server.__merge_prefix_cache__.has(keyOf(A, B)), 'префикс A/B удалён');
            assert.ok(!$server.__file_ast_cache__.has(path.resolve(A.real_dir)), 'AST A удалён');
            assert.ok($server.__file_ast_cache__.has(path.resolve(B.real_dir)), 'AST B не тронут');
            assert.ok(Object.values($server.merges).every(v => v !== undefined), 'в merges нет undefined');

            // Пустой/корневой путь — полный сброс (как раньше), а не no-op.
            await $server.mergeFiles([A, B]);
            assert.ok($server.__merge_prefix_cache__.size > 0);
            await invalidateWorkCaches('');
            assert.equal($server.__merge_prefix_cache__.size, 0, 'пустой путь сбрасывает префиксы');
            assert.equal($server.__file_ast_cache__.size, 0, 'пустой путь сбрасывает AST-кэш');
            assert.deepEqual(Object.keys($server.merges), [], 'пустой путь сбрасывает merges');
            await invalidateWorkCaches('/');
            assert.equal($server.__merge_prefix_cache__.size, 0);
        }
        finally {
            globalThis.WORK = oldWork;
            $server.invalidateMergeCaches();
        }
    });

    it('file-AST LRU, сброс по каталогу, reset=true и семантика пустого списка', async () => {
        const dir = makeDir();
        const sub = path.join(dir, 'sub');
        fs.mkdirSync(sub, { recursive: true });
        const A = makeFile(sub, 'a.js', `export default { a: 1 };`);
        const B = makeFile(sub, 'b.js', `export default { b: 2 };`);
        const C = makeFile(sub, 'c.js', `export default { c: 3 };`);
        const oldAstLimit = $server.MERGE_FILE_AST_LIMIT;
        $server.MERGE_FILE_AST_LIMIT = 2;
        $server.invalidateMergeCaches();
        try {
            const codeABC = await $server.mergeFiles([A, B, C]);
            assert.deepEqual(await evalMerged(codeABC), { a: 1, b: 2, c: 3 });
            assert.equal($server.__file_ast_cache__.size, 2, 'file-AST LRU ограничен');
            assert.ok(!$server.__file_ast_cache__.has(path.resolve(A.real_dir)), 'старейший AST A вытеснен');
            assert.ok($server.__file_ast_cache__.has(path.resolve(C.real_dir)), 'свежий AST C в кэше');

            // Инвалидация по каталогу удаляет все вложенные файлы из всех merge-кэшей.
            $server.invalidateMergeCaches([sub]);
            assert.equal($server.__file_ast_cache__.size, 0, 'AST файлов каталога удалены');
            assert.equal($server.__merge_prefix_cache__.size, 0, 'префиксы с файлами каталога удалены');
            assert.deepEqual(Object.keys($server.merges), [], 'строковые сборки каталога удалены');

            // reset=true пересобирает цепочку заново; пустой список — no-op.
            const spy = spyMerge();
            try {
                const code = await $server.mergeFiles([A, B], true);
                assert.deepEqual(await evalMerged(code), { a: 1, b: 2 });
                assert.deepEqual(spy.counts, { parse: 2, merge: 1, generate: 1 }, 'reset пересобрал с нуля');
                const before = { ...spy.counts };
                assert.equal($server.invalidateMergeCaches([]), 0, 'пустой список ничего не удаляет');
                await $server.mergeFiles([A, B]);
                assert.deepEqual(spy.counts, before, 'кэш после пустого списка сохранён');
                await $server.mergeFiles([A, B], true);
                assert.deepEqual(spy.counts, { parse: 4, merge: 2, generate: 2 }, 'повторный reset снова пересобрал');
            }
            finally { spy.restore(); }
        }
        finally {
            $server.MERGE_FILE_AST_LIMIT = oldAstLimit;
            $server.invalidateMergeCaches();
        }
    });

    it('mergeScripts LRU удерживает лимит попарного кэша', async () => {
        const oldLimit = $server.MERGE_PAIR_LIMIT;
        $server.MERGE_PAIR_LIMIT = 2;
        $server.invalidateMergeCaches();
        try {
            const pairs = [
                [`export default { a: 1 };`, `export default { b: 1 };`],
                [`export default { a: 2 };`, `export default { b: 2 };`],
                [`export default { a: 3 };`, `export default { b: 3 };`],
            ];
            for (const [c1, c2] of pairs) {
                const merged = $server.mergeScripts(c1, c2);
                assert.equal((await evalMerged(merged)).a, Number(/\{ a: (\d+)/.exec(c1)[1]));
            }
            assert.equal($server.__merge_pairs__.size, 2, 'лимит пар соблюдён');
            // Самая старая пара вытеснена, свежие две — в кэше.
            const first = $server.mergeScripts(pairs[0][0], pairs[0][1]);
            assert.ok(typeof first === 'string' && first.length > 0);
            assert.equal($server.__merge_pairs__.size, 2);
        }
        finally {
            $server.MERGE_PAIR_LIMIT = oldLimit;
            $server.invalidateMergeCaches();
        }
    });
});
