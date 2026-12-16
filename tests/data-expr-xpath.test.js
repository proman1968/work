import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateExpr as ev, compile, ExprError, validateMetadataExpressions } from '../sources/data/expr.js';
import { compileFieldExpression as compileExpr } from '../oda/components/layouts/editor-form/field-expression.js';
import def from '../$server/$folder/$class/$ai/class.js';

describe('язык выражений WORK: XPath-подобный синтаксис', () => {
    it('поля @, вложенность, подъём .., индексация и wildcard коллекций', () => {
        assert.equal(ev('@цена * @количество', { цена: 10, количество: 3 }), 30);
        assert.equal(ev('@адрес/@город', { адрес: { город: 'Москва' } }), 'Москва');
        assert.deepEqual(ev('@цены/*/@значение', { цены: [{ значение: 1 }, { значение: 2 }] }), [1, 2]);
        assert.equal(ev("@слово['с пробелом']", { слово: { 'с пробелом': 'да' } }), 'да');
        const rows = { строки: [{ цена: 2 }, { цена: 5 }] };
        assert.equal(ev('sum(@строки/*/@цена)', rows), 7);
        assert.equal(ev('count(@строки/*/@цена)', rows), 2);
        assert.deepEqual(ev('@строки/*/@цена', rows), [2, 5]);
        assert.equal(ev('../@поле', { поле: 1 }, {}, { stack: [{ поле: 9 }, { поле: 1 }] }), 9);
    });

    it('for $r in ... return ... и агрегаты', () => {
        const data = {
            товары: [
                { цена: 100, количество: 2 },
                { цена: 50, количество: 4 },
            ],
        };
        assert.equal(ev('sum(for $r in @товары/* return $r/@цена * $r/@количество)', data), 400);
        assert.equal(ev('sum(@товары/*/@цена)', data), 150);
        assert.equal(ev('count(@товары/*)', data), 2);
        assert.equal(ev('sum(for $r in @товары/* return @цена)', data), 150, 'в теле for текущий контекст — строка');
        assert.deepEqual(ev('for $r in @товары/* return $r/@цена', data), [100, 50]);
    });

    it('STATIC, INFO, PARENT — именованные корни', () => {
        const staticValues = { 'наценка': 0.25 };
        assert.equal(ev('@себестоимость * STATIC/@наценка', { себестоимость: 200 }, {}, { static: staticValues }), 50);
        assert.equal(ev('if (INFO/@isLocal) then concat(INFO/@baseUrl, "/local") else PARENT/@url',
            {}, {}, { info: { isLocal: true, baseUrl: 'http://x' }, parent: { url: 'http://p' } }), 'http://x/local');
        // вложенный путь в INFO
        assert.equal(ev('INFO/@launchPassport/@engine', {}, {}, { info: { launchPassport: { engine: 'llama' } } }), 'llama');
    });

    it('операторы: if/then/else, and/or/not, div/mod, =/!=, ||/concat', () => {
        assert.equal(ev('if (@сумма > 100) then @сумма div 2 else @сумма mod 3', { сумма: 150 }), 75);
        assert.equal(ev('10 div 4'), 2.5);
        assert.equal(ev('10 mod 4'), 2);
        assert.equal(ev('@a and not @b', { a: true, b: false }), true);
        assert.equal(ev('@a or @b', { a: false, b: true }), true);
        assert.equal(ev("@kind = 'опт'", { kind: 'опт' }), true);
        assert.equal(ev("@kind != 'опт'", { kind: 'розница' }), true);
        assert.equal(ev("'Счёт № ' || @n", { n: 15 }), 'Счёт № 15');
        assert.equal(ev("concat('a', '-', @n)", { n: 2 }), 'a-2');
        assert.equal(ev('string-length(@s)', { s: 'привет' }), 6);
        assert.equal(ev('exists(@a)', { a: 1 }), true);
        assert.equal(ev('empty(@a)', {}), true);
        assert.equal(ev('empty(@a)', { a: 0 }), false);
        assert.equal(ev('not(@flag)', { flag: false }), true);
        assert.equal(ev('if (@d != 0) then 10 div @d else 0', { d: 0 }), 0, 'ветка else ленивая');
    });

    it('безопасность: прототипы и глобалы недоступны', () => {
        assert.equal(ev('@constructor', {}), undefined);
        assert.equal(ev('@__proto__', {}), undefined);
        assert.equal(ev("INFO/@['constructor']", {}, {}, { info: {} }), undefined);
        assert.throws(() => ev('evil(@x)', { x: 1 }), ExprError);
    });

    it('compile: names и calls для проверки схемы', () => {
        const c = compile('round(@сумма * STATIC/@наценка, 2) + @итог');
        assert.deepEqual([...c.names].sort(), ['итог', 'сумма']);
        assert.deepEqual([...c.calls].sort(), ['round']);
        const loop = compile('sum(for $r in @товары/* return $r/@цена * @количество)');
        assert.ok(loop.names.has('товары'));
        assert.ok(loop.rowNames.has('количество'), 'поле строки внутри for — rowNames');
        assert.deepEqual([...loop.calls], ['sum']);
        const staticCompiled = compile('@цена * STATIC/@наценка');
        assert.deepEqual([...staticCompiled.staticNames], ['наценка']);
        const bad = validateMetadataExpressions({
            FIELDS: [{ id: 'цена', expression: '@нет_поля * 2' }, { id: 'сумма', expression: 'sum(@цена)' }],
            STATIC: [{ id: 'наценка', expression: '"строка"' }],
        });
        assert.equal(bad.length, 1);
        assert.match(bad[0].message, /неизвестное поле/);
        assert.deepEqual(validateMetadataExpressions({
            FIELDS: [{ id: 'цена', expression: '@цена * STATIC/@наценка' }],
            STATIC: [{ id: 'наценка' }],
        }), []);
        const cross = validateMetadataExpressions({
            FIELDS: [
                { id: 'товары', type: 'Table', fields: [{ id: 'цена' }] },
                { id: 'скидки', type: 'Table', fields: [{ id: 'процент' }] },
                { id: 'итого', expression: 'sum(for $r in @товары/* return $r/@процент)' },
            ],
        });
        assert.equal(cross.length, 1);
        assert.match(cross[0].message, /неизвестное поле строки «процент»/);
    });
});

describe('клиентский evaluator editor-form на новом движке', () => {
    it('compileFieldExpression возвращает null для некорректного выражения, валидное компилируется', () => {
        assert.equal(compileExpr('@a + '), null);
        assert.ok(compileExpr('@a + 1'));
    });

    it('$ai STATIC-поля: все expression/when компилируются новым языком', () => {
        const statics = def.METADATA?.STATIC || [];
        assert.ok(statics.length > 5);
        for (const f of statics) {
            for (const key of ['expression', 'when']) {
                if (typeof f[key] === 'string' && f[key].trim())
                    assert.doesNotThrow(() => compile(f[key]), `${f.id}.${key}: ${f[key]}`);
            }
        }
    });
});
