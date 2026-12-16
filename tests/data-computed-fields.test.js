import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { openDataDb } from '../sources/data/db.js';
import { refreshClasses } from '../sources/data/classes.js';
import { classSchema } from '../sources/data/schema.js';
import { createObject, readObject, updateObject } from '../sources/data/objects.js';
import { DataError } from '../sources/data/errors.js';

let tmp, db;

function cls(rel, type, body) {
    const full = path.join(tmp, rel, type, 'class.js');
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, `export default ${body}`, 'utf-8');
}

before(async () => {
    tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'work-computed-fields-'));
    cls('DATA/CATALOGS', '$catalog', `{ label: 'Справочники' }`);
    cls('DATA/CATALOGS/PRICES', '$catalog', `{
        label: 'Цены',
        наценка: 0.2,
        METADATA: {
            STATIC: [{ id: 'наценка', label: 'Наценка', type: 'Number' }],
            FIELDS: [
                { id: 'себестоимость', label: 'Себестоимость', type: 'Number' },
                { id: 'цена', label: 'Цена', type: 'Number', readonly: true, expression: '@себестоимость * STATIC/@наценка' },
                { id: 'итог', label: 'Итог', type: 'Number', readonly: true, expression: 'round(@цена * 2, 2)' },
                { id: 'заметка', label: 'Заметка', type: 'String', expression: "'по умолчанию'" },
                { id: 'товары', label: 'Товары', type: 'Table', table: true, fields: [
                    { id: 'цена', label: 'Цена', type: 'Number' },
                    { id: 'количество', label: 'Количество', type: 'Number' },
                    { id: 'сумма', label: 'Сумма', type: 'Number', readonly: true, expression: '@цена * @количество' },
                ] },
                { id: 'всего', label: 'Всего', type: 'Number', readonly: true, expression: 'sum(@товары/*/@сумма)' },
            ],
        },
    }`);
    cls('DATA/CATALOGS/BAD', '$catalog', `{
        label: 'Ошибка',
        METADATA: { FIELDS: [
            { id: 'x', type: 'Number' },
            { id: 'y', type: 'Number', readonly: true, expression: '@x * ' },
        ] },
    }`);
    db = await openDataDb(':memory:');
    const res = await refreshClasses(db, tmp);
    assert.deepEqual(res.problems, []);
});

after(async () => {
    db?.close();
    try { await fsp.rm(tmp, { recursive: true, force: true }); } catch { /* windows */ }
});

describe('вычисляемые поля объектов (expression в METADATA.FIELDS)', () => {
    it('schema.staticValues собирает значения статических свойств класса', () => {
        const schema = classSchema(db, '/DATA/CATALOGS/PRICES');
        assert.equal(schema.staticValues['наценка'], 0.2);
    });

    it('readonly expression пересчитывается при создании и сохранении, editable — значение по умолчанию', () => {
        const op = createObject(db, { cid: '/DATA/CATALOGS/PRICES', body: { себестоимость: 100 } });
        assert.equal(op.body.цена, 20);
        assert.equal(op.body.итог, 40);
        assert.equal(op.body.заметка, 'по умолчанию');
        updateObject(db, { id: op.id, body: { себестоимость: 50 } });
        const next = readObject(db, op.id);
        assert.equal(next.body.цена, 10);
        assert.equal(next.body.итог, 20);
        assert.equal(next.body.заметка, 'по умолчанию', 'ручное/сохранённое значение не перезаписывается');
        updateObject(db, { id: op.id, body: { заметка: 'ручная' } });
        assert.equal(readObject(db, op.id).body.заметка, 'ручная');
    });

    it('вложенные Struct/Table: выражения строк и агрегат по таблице', () => {
        const op = createObject(db, {
            cid: '/DATA/CATALOGS/PRICES',
            body: { себестоимость: 10, товары: [{ цена: 5, количество: 2 }, { цена: 3, количество: 4 }] },
        });
        assert.deepEqual(op.body.товары.map(r => r.сумма), [10, 12]);
        assert.equal(op.body.всего, 22);
    });

    it('синтаксическая ошибка в выражении — структурированная DataError с полем', () => {
        assert.throws(
            () => createObject(db, { cid: '/DATA/CATALOGS/BAD', body: { x: 1 } }),
            err => err instanceof DataError && err.errors.some(e => e.field === 'y' && /выражение/.test(e.message)),
        );
    });
});
