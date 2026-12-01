import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { MERGE } from '../sources/host/babel-merge.js';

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
});
