/**
 * Формы учёта на методах учётного ядра (`db_*`): объекты, карточка счёта, журнал, ОСВ,
 * состав виртуального справочника — логика на моках (без браузера).
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { installWorkImportHooks } from './helpers/work-import.js';

// Браузерные спецификаторы клиентских lib (/~/, /$server/, /oda/) → файлы репозитория в Node-тестах
installWorkImportHooks();

const defs = [];
globalThis.ODA = (def) => { defs.push(def); return def; };
globalThis.WORK = {};

await import('../$server/$folder/lib/class-picker/class-picker.js');
const objectsMeta = (await import('../$server/$folder/$class/$data/handlers/pages/form/objects/$handler/class.js')).default;
const objects = objectsMeta.component;
const postings = (await import('../PLUGINS/Accounting/REGISTER/$register/$folder/$class/$data/$register/$account/handlers/pages/form/postings/$handler/class.js')).default.component;
const journal = (await import('../PLUGINS/Accounting/REGISTER/$register/handlers/pages/form/journal/$handler/class.js')).default.component;
const sheet = (await import('../PLUGINS/Accounting/REGISTER/$register/handlers/pages/form/sheet/$handler/class.js')).default.component;
const virtual = (await import('../PLUGINS/Accounting/CATALOGS/$catalog/$folder/$class/$data/$catalog/$virtual/handlers/pages/form/virtual/$handler/class.js')).default.component;
await import('../oda/components/inputs/link/link.js');

function host(proto, calls, extra = {}) {
    const h = Object.assign(Object.create(proto), {
        rows: [], columns: [], schema: null, editing: null, names: {},
        from: '', to: '', filters: {}, slots: [],
        total: { debit: 0, credit: 0 },
        $: () => extra.form || null,
    }, extra.self || {});
    h.$item = {
        body: Promise.resolve(extra.body || {}),
        logs: async params => (extra.logs ? extra.logs(params) : []),
        fetch: async (method, params, post) => {
            calls.push({ method, params, post });
            return extra.fetch ? extra.fetch(method, params, post) : null;
        },
    };
    return h;
}

const FIELDS = [
    { id: 'name', label: 'Название' },
    { id: 'client', label: 'Клиент', type: 'Link', catalog: '/DATA/CATALOGS/C' },
];

/** Ответ db_schema: поля ядра (нормализованные типы), семейство, лист, правила. */
const SCHEMA = (family = 'catalog', extra = {}) => ({ schema: {
    label: 'Операции', family, type: family === 'operation' ? '$operation' : '$catalog', leaf: true,
    fields: [{ id: 'name', label: 'Название', type: 'string' }, { id: 'client', label: 'Клиент', type: 'link', target: '/DATA/CATALOGS/C' }],
    postings: family === 'operation' ? [{ id: 'main' }] : [],
    ...extra,
}, errors: [] });

describe('форма объектов', () => {
    it('exports: мета, компонент ссылки и регистрация Link в editor-form', async () => {
        assert.ok(defs.find(d => d.is === 'item-object-editor')?.template.includes('oda-editor-form'));
        assert.ok(objects.imports.includes('editor-form'));
        const link = defs.find(d => d.is === 'oda-link-input');
        assert.ok(link, 'oda-link-input определён');
        assert.equal(typeof link.pick, 'function');
        const ef = fs.readFileSync(path.resolve(import.meta.dirname, '../oda/components/layouts/editor-form/editor-form.js'), 'utf-8');
        const map = fs.readFileSync(path.resolve(import.meta.dirname, '../oda/components/structure/controls-map.js'), 'utf-8');
        const controls = fs.readFileSync(path.resolve(import.meta.dirname, '../oda/components/structure/controls.js'), 'utf-8');
        assert.ok(ef.includes("'Link'"), 'Link в EDITOR_FIELD_TYPES');
        assert.ok(ef.includes('controls-map.js'), 'editor-form берёт карту из controls-map.js');
        assert.ok(map.includes("link: 'oda-link-input'"), 'link в общей карте CONTROLS');
        assert.ok(controls.includes('inputs/link/link.js'), 'импорт редактора в controls.js');
    });

    it('схема — db_schema: типы ядра в типы редактора, у операции первой — дата', async () => {
        const h = host(objects, [], { fetch: m => (m === 'db_schema' ? SCHEMA('operation', { fields: [
            { id: 'name', type: 'string' }, { id: 'client', type: 'link', target: '/C', required: true },
            { id: 'sum', type: 'money' }, { id: 'kind', type: 'enum', values: ['a', { id: 'b', label: 'Бэ' }] },
            { id: 'lines', type: 'table', fields: [{ id: 'qty', type: 'number' }] }, { id: 'time', type: 'datetime' },
        ] }) : null) });
        await h.loadSchema();
        assert.deepEqual(h.columns.map(c => [c.id, c.type]), [['name', 'String'], ['client', 'Link'], ['sum', 'Number'], ['kind', 'Select'], ['lines', 'Table']],
            'поле time ядра не показывается — дата операции отдельно');
        assert.equal(h.columns[1].catalog, '/C');
        assert.equal(h.columns[1].required, true);
        assert.deepEqual(h.columns[3].options, [{ value: 'a', label: 'a' }, { value: 'b', label: 'Бэ' }]);
        assert.deepEqual(h.columns[4].columns, [{ id: 'qty', label: 'qty', type: 'Number' }]);
        assert.deepEqual(h.schema.FIELDS[0], { id: 'time', label: 'Дата', type: 'Date', required: true });
        assert.equal(h.isOperation, true);
        assert.equal(h.hasPostings, true);
        assert.equal(h.canCreate, true);
    });

    it('справочник: attached грузит весь список сразу, ссылки — названиями из names', async () => {
        const calls = [];
        const h = host(objects, calls, {
            fetch: (method) => {
                if (method === 'db_schema')
                    return SCHEMA();
                if (method === 'db_query')
                    return { total: 1, items: [{ id: 'a1', status: 'active', version: 2, time: 1, body: { name: 'Оп', client: 'c9' } }], names: { c9: 'Альфа' } };
                if (method === 'db_read')
                    return { id: 'a1', status: 'active', version: 2, body: { name: 'Оп', client: 'c9' } };
                return null;
            },
        });
        await h.attached();
        assert.deepEqual(calls.find(c => c.method === 'db_query').params, { limit: 200, order: '-time' }, 'справочник — без периода');
        assert.deepEqual(h.tableRows, [{ id: 'a1', status: 'active', version: 2, name: 'Оп', client: 'Альфа' }]);
        assert.deepEqual(h.tableMetadata.map(c => [c.id, c.type]), [['name', 'String'], ['client', 'String']], 'ссылки в таблице — текстом');
        await h.select({ id: 'a1' });
        assert.deepEqual(h.editing, { name: 'Оп', client: 'c9', id: 'a1', status: 'active', version: 2 });
        assert.deepEqual(h.entries, [], 'у справочника проводок нет');
    });

    it('операции: дата и статус в таблице, период пакета, проводки в окне', async () => {
        const calls = [];
        const t = new Date(2026, 9, 14, 10).getTime();
        const h = host(objects, calls, {
            fetch: (method, params) => {
                if (method === 'db_schema')
                    return SCHEMA('operation');
                if (method === 'db_query')
                    return { items: [{ id: 'o1', status: 'registered', version: 3, time: t, body: { name: 'Продажа', lines: [{}, {}] } }], names: {} };
                if (method === 'db_read')
                    return { id: params.id, status: 'registered', version: 3, time: t, body: { name: 'Продажа' } };
                if (method === 'db_entries')
                    return [{ debit: '/DATA/REGISTER/62', credit: '/DATA/REGISTER/90', amount: 1500 }];
                if (method === 'db_preview')
                    return { entries: [], errors: [{ field: 'правило «main»', message: 'нет суммы' }] };
                return null;
            },
        });
        await h.loadSchema();
        await h.onPackets({ detail: { value: { period: { start: '2026-10-01', end: '2026-10-14' } } } });
        assert.deepEqual(calls.find(c => c.method === 'db_query').params, { limit: 200, order: '-time', from: '2026-10-01', to: '2026-10-14' });
        assert.deepEqual(h.tableMetadata.map(c => c.id), ['name', 'time', 'client', 'state']);
        assert.equal(h.tableMetadata[0].stickyLeft, true);
        assert.equal(h.tableRows[0].time, '2026-10-14');
        assert.equal(h.tableRows[0].state, 'проведена');
        await h.select({ id: 'o1' });
        assert.equal(h.editing.time, '2026-10-14');
        assert.equal(h.entryText(h.entries[0]), `Дт 62 — Кт 90: ${(1500).toLocaleString('ru-RU', { minimumFractionDigits: 2 })}`);
        h.$item.fetch = async (method, params) => {
            calls.push({ method, params });
            if (method === 'db_read')
                return { id: 'o2', status: 'draft', version: 1, time: t, body: {} };
            if (method === 'db_preview')
                return { entries: [], errors: [{ field: 'правило «main»', message: 'нет суммы' }] };
            return null;
        };
        await h.select({ id: 'o2' });
        assert.ok(calls.some(c => c.method === 'db_preview' && c.params.id === 'o2'), 'черновик — предпросмотр');
        assert.equal(h.entryText(h.entries[0]), 'правило «main»: нет суммы');
    });

    it('действия по статусу: черновик, проведённая, отменённая', () => {
        const h = host(objects, []);
        h.schema = { family: 'operation', FIELDS: [] };
        h.editing = { time: '2026-10-14' };
        assert.deepEqual([h.canSave, h.canRemove, h.canRegister, h.canCancel], [true, false, true, false], 'новая');
        h.editing = { id: 'o', status: 'draft' };
        assert.deepEqual([h.canSave, h.canRemove, h.canRegister, h.canCancel], [true, true, true, false], 'черновик');
        h.editing = { id: 'o', status: 'registered' };
        assert.deepEqual([h.canSave, h.canRemove, h.canRegister, h.canCancel], [true, false, false, true], 'проведённая');
        h.editing = { id: 'o', status: 'cancelled' };
        assert.deepEqual([h.canSave, h.canRemove, h.canRegister, h.canCancel], [false, false, false, false], 'отменённая');
        h.schema = { family: 'catalog', FIELDS: [] };
        h.editing = { id: 'c', status: 'active' };
        assert.deepEqual([h.canSave, h.canRemove, h.canRegister, h.canCancel], [true, true, false, false], 'справочник');
    });

    it('save: создание, правка черновика и исправление проведённой — db_create / db_update / db_correct', async () => {
        const calls = [];
        const h = host(objects, calls, { fetch: (m) => (m === 'db_create' ? { id: 'n1', status: 'active', version: 1 } : { id: 'x', status: 'draft', version: 5 }) });
        const last = () => calls.filter(c => c.method !== 'db_query').at(-1);
        h.schema = { family: 'catalog', FIELDS: [{ id: 'name' }] };
        h.editing = { name: 'Новая' };
        assert.equal(await h.save(), true);
        assert.deepEqual(last(), { method: 'db_create', params: {}, post: { name: 'Новая' } });
        assert.deepEqual([h.editing.id, h.editing.version], ['n1', 1], 'ответ записи — в редактор');

        h.schema = { family: 'operation', FIELDS: [{ id: 'time' }, { id: 'name' }] };
        h.editing = { id: 'x', status: 'draft', version: 4, time: '2026-10-14', name: 'Оп' };
        await h.save();
        assert.deepEqual(last(), { method: 'db_update', params: { replace: true, id: 'x', version: 4, time: '2026-10-14' }, post: { name: 'Оп' } },
            'дата операции — параметром, не в теле');
        h.editing = { id: 'x', status: 'registered', version: 6, time: '2026-10-14', name: 'Оп' };
        await h.save();
        assert.equal(last().method, 'db_correct');
        h.editing = { id: 'x', status: 'cancelled' };
        assert.equal(await h.save(), false, 'отменённая не сохраняется');
    });

    it('удалить, провести (несохранённое — сначала сохранить), отменить операцию', async () => {
        const calls = [];
        const h = host(objects, calls, {
            fetch: (m, p) => {
                if (m === 'db_create')
                    return { id: 'n1', status: 'draft', version: 1 };
                if (m === 'db_register')
                    return { id: p.id, status: 'registered', version: 2 };
                if (m === 'db_read')
                    return { id: p.id, status: 'registered', version: 2, time: 0, body: { name: 'Оп' } };
                if (m === 'db_query')
                    return { items: [], names: {} };
                return null;
            },
        });
        WORK.showConfirm = async () => 'ok';
        h.schema = { family: 'catalog', FIELDS: [{ id: 'name' }] };
        h.editing = { id: 'c1', status: 'active', version: 3, name: 'Старая' };
        assert.equal(await h.removeObject(), true);
        assert.deepEqual(calls.find(c => c.method === 'db_delete'), { method: 'db_delete', params: { id: 'c1', version: 3 }, post: undefined });
        WORK.showConfirm = async () => { throw new Error('cancel'); };
        assert.equal(await h.removeObject(), false, 'отмена подтверждения не удаляет');

        calls.length = 0;
        h.schema = { family: 'operation', POSTINGS: [{}], FIELDS: [{ id: 'time' }, { id: 'name' }] };
        h.editing = { time: '2026-10-14', name: 'Оп' };
        h.snapshot();
        assert.equal(await h.post(), true);
        const acts = calls.filter(c => !['db_query', 'db_read'].includes(c.method));
        assert.deepEqual(acts.map(c => c.method), ['db_create', 'db_register', 'db_entries', 'db_print_list'], 'новую — создать, провести, показать проводки и формы печати');
        assert.deepEqual(acts[1].params, { id: 'n1', version: 1, time: '2026-10-14' });
        assert.equal(h.editing.status, 'registered');

        WORK.showConfirm = async () => 'ok';
        calls.length = 0;
        assert.equal(await h.cancelOperation(), true);
        assert.equal(calls.find(c => c.method === 'db_cancel')?.params.id, 'n1');
    });

    it('печать: формы сохранённой операции — кнопки, форма открывается в новом окне', async () => {
        const calls = [];
        const h = host(objects, calls, {
            fetch: (m, p) => {
                if (m === 'db_read')
                    return { id: p.id, status: 'registered', version: 1, time: 0, body: {} };
                if (m === 'db_print_list')
                    return [{ name: 'Накладная', label: 'Товарная накладная', source: '/DATA/OPERATIONS/S' }];
                if (m === 'db_print')
                    return { name: p.name, html: '<p>Накладная</p>' };
                return null;
            },
        });
        h.schema = { family: 'operation', POSTINGS: [], FIELDS: [] };
        await h.select({ id: 'o1' });
        assert.deepEqual(h.printForms.map(f => f.name), ['Накладная']);
        assert.deepEqual(calls.find(c => c.method === 'db_print_list').params, { id: 'o1' });

        const written = [];
        const win = { document: { open() {}, write: x => written.push(x), close() {} }, focus() {}, close() { written.push('closed'); } };
        globalThis.window = { open: () => win };
        try {
            await h.printForm('Накладная');
            assert.deepEqual(written, ['<p>Накладная</p>']);
            assert.deepEqual(calls.find(c => c.method === 'db_print').params, { id: 'o1', name: 'Накладная' });
            h.$item.fetch = async () => { throw new Error('нет шаблона'); };
            await h.printForm('Накладная');
            assert.equal(written.at(-1), 'closed', 'ошибка — окно закрыто');
            assert.match(h.error, /нет шаблона/);
        }
        finally {
            delete globalThis.window;
        }
        h.editing = { time: '2026-10-14' };
        await h.loadPrints();
        assert.deepEqual(h.printForms, [], 'у нового объекта форм нет');
    });
    it('форма объектов доступна классам данных, листьям без реквизитов и при сбое db_schema; скрыта у счёта и виртуального справочника', async () => {
        const ctx = (own, schema) => ({ METADATA: { FIELDS: own }, db_schema: async () => ({ schema }) });
        assert.equal(await objectsMeta.allowUse(ctx([{ id: 'a' }], null)), true, 'собственные поля');
        assert.equal(await objectsMeta.allowUse(ctx([], { family: 'operation', type: '$operation', fields: [{ id: 'sum' }] })), true, 'поля группы операций');
        assert.equal(await objectsMeta.allowUse(ctx([], { family: 'catalog', type: '$registry', fields: [{ id: 'name' }] })), true);
        assert.equal(await objectsMeta.allowUse(ctx([], { family: 'catalog', type: '$catalog', leaf: true, fields: [] })), true, 'лист справочника без реквизитов');
        assert.equal(await objectsMeta.allowUse(ctx([], { family: 'other', type: '$data', leaf: false, fields: [] })), true, 'класс данных $data');
        const virtObjectsOverride = (await import('../PLUGINS/Accounting/CATALOGS/$catalog/$folder/$class/$data/$catalog/$virtual/handlers/pages/form/objects/$handler/class.js')).default;
        assert.equal(virtObjectsOverride.enabled, false, 'виртуальный справочник отключает objects через enabled: false — у него своя форма virtual');
        assert.equal(await objectsMeta.allowUse(ctx([], { family: 'account', type: '$account', fields: [] })), false);
        assert.equal(await objectsMeta.allowUse({ METADATA: { FIELDS: [] }, db_schema: async () => { throw new Error('нет доступа'); } }), true, 'при сбое db_schema вид не скрывается молча (fail-open)');
    });
    it('список объектов только для чтения: правка ячеек идёт через редактор', () => {
        assert.match(objects.template, /<oda-table[^>]*\breadonly\b/, 'таблица списка readonly');
    });

    it('раскладка: пакет главной панелью сверху (только у операций), ряд списка под ним', () => {
        assert.ok(objects.template.includes('oda-packets'), 'пакет в разметке');
        assert.ok(/<oda-packets[^>]*~if="packetsStart && isOperation"/.test(objects.template), 'пакет — у операций');
        assert.ok(objects.imports.includes('oda//packets'), 'пакет подключён импортом');
        const style = objects.template.match(/<style>([\s\S]*?)<\/style>/)[1];
        assert.ok(/--vertical[\s\S]*?--flex/.test(style.split('.list')[0]), 'хост — вертикальный');
        assert.ok(/\.body\s*\{[^}]*@apply --horizontal[^}]*flex: 1[^}]*overflow: hidden/.test(style),
            'ряд под пакетом: horizontal flex с overflow hidden');
        assert.ok(objects.template.indexOf('<oda-packets') < objects.template.indexOf('class="body"'), 'пакет над рядом');
        assert.ok(/<oda-packets[^>]*\bno-flex\b/.test(objects.template), 'панель натуральной высоты');
    });

    it('редактор — отдельное модальное окно с действиями по статусу', () => {
        const editor = defs.find(d => d.is === 'item-object-editor');
        assert.ok(editor, 'item-object-editor определён');
        for (const label of ['oda-editor-form', 'Сохранить', 'Удалить', 'Провести', 'Отменить', 'Закрыть'])
            assert.ok(editor.template.includes(label), label);
        assert.ok(editor.template.includes('owner.entries'), 'проводки в окне');
        assert.ok(!objects.template.includes('class="side"'), 'боковая панель убрана');
    });

    it('save: снимок отправленных данных, ввод во время запроса остаётся dirty', async () => {
        let done;
        const pending = new Promise(resolve => { done = resolve; });
        const h = host(objects, [], { fetch: () => pending });
        h.schema = { FIELDS: [{ id: 'name' }] };
        h.editing = { name: 'Отправлено' };
        h.snapshot();
        const saving = h.save();
        h.editing.name = 'Позже';
        done({});
        assert.equal(await saving, true);
        assert.equal(h.isDirty(), true, 'ввод во время запроса не стал чистым');
    });

    it('dirty: возврат к исходным значениям — чисто', () => {
        const h = host(objects, []);
        h.schema = { title: 'Операции', FIELDS: [{ id: 'name' }, { id: 'client' }] };
        h.editing = { id: '1.X', name: 'Оп', client: null };
        h.snapshot();
        assert.equal(h.isDirty(), false);
        h.editing.name = 'Новая';
        assert.equal(h.isDirty(), true);
        h.editing.name = 'Оп';
        h.editing.client = '';
        assert.equal(h.isDirty(), false, 'null/undefined/"" эквивалентны');
        h.editing.id = '2.X';
        h.editing.version = 7;
        assert.equal(h.isDirty(), false, 'служебные id и версия не влияют');
    });

    it('заголовок окна: класс и имя объекта', () => {
        const h = host(objects, []);
        h.schema = { title: 'Операции', FIELDS: [{ id: 'name' }] };
        h.editing = { id: '1.X', name: 'Оп' };
        assert.equal(h.editorTitle, 'Операции · Оп');
        h.editing = {};
        assert.equal(h.editorTitle, 'Операции · новый объект');
        h.schema = { FIELDS: [{ id: 'name' }] };
        assert.equal(h.editorTitle, 'новый объект');
    });

    it('границы полосы — от самой ранней операции до самой поздней, не раньше сегодня', async () => {
        const calls = [];
        const early = new Date(2026, 8, 30, 12).getTime(), late = new Date(2999, 0, 2, 12).getTime();
        const h = host(objects, calls, { fetch: (m, p) => (m === 'db_query' ? { items: [{ time: p.order === 'time' ? early : late }] } : null) });
        await h.loadRange();
        assert.deepEqual(calls.map(c => c.params.order).sort(), ['-time', 'time']);
        assert.equal(h.packetsStart, '2026-09-30');
        assert.equal(h.packetsEnd, '2999-01-02');
        h.$item.fetch = async () => ({ items: [] });
        await h.loadRange();
        assert.match(h.packetsStart, /^\d{4}-\d{2}-\d{2}$/);
        assert.equal(h.packetsStart, h.packetsEnd, 'операций нет — сегодня');
    });

    it('операции: attached грузит схему и границы, строки — только по событию пакета', async () => {
        const calls = [];
        const h = host(objects, calls, { fetch: m => (m === 'db_schema' ? SCHEMA('operation') : { items: [] }) });
        await h.attached();
        assert.equal(h.columns.length, 2);
        assert.ok(h.packetsStart);
        assert.equal(calls.filter(c => c.method === 'db_query' && c.params.limit === 200).length, 0, 'attached не дублирует выборку пакета');
    });

    it('дефолтный период «Сегодня» хранится в storage по точке', () => {
        assert.deepEqual(objects.packetsKey, { $def: 'now', $type: String, $save: true },
            'ключ относителен — дефолт не залипает на вчерашней дате');
    });

    it('отбор списка: поиск, статус, поля (Select/Boolean), страницы и восстановление удалённого', async () => {
        const calls = [];
        const h = host(objects, calls, {
            fetch: (m, p) => {
                if (m === 'db_schema')
                    return SCHEMA('catalog', { fields: [
                        { id: 'name', label: 'Название', type: 'string' },
                        { id: 'kind', label: 'Вид', type: 'enum', values: ['oil', 'fuel'] },
                        { id: 'active_flag', label: 'Активен', type: 'boolean' },
                    ] });
                if (m === 'db_query')
                    return { total: 450, items: [{ id: 'c1', status: p.status || 'active', version: 2, body: { name: 'А' } }], names: {} };
                if (m === 'db_restore')
                    return { id: p.id, status: 'active', version: 3 };
                return null;
            },
        });
        await h.loadSchema();
        assert.deepEqual(h.filterableFields.map(f => f.id), ['kind', 'active_flag']);
        await h.onSearch('  масло ');
        await h.filterStatus('deleted');
        await h.setFieldFilter('kind', 'oil');
        await h.setFieldFilter('active_flag', '1');
        await h.setPage(2);
        const q = calls.filter(c => c.method === 'db_query').at(-1).params;
        assert.deepEqual(q, {
            limit: 200, offset: 200, order: '-time',
            search: 'масло', status: 'deleted',
            where: JSON.stringify({ kind: 'oil', active_flag: 1 }),
        });
        assert.equal(h.pageText, '201–400 из 450');

        h.editing = { id: 'c1', status: 'deleted', version: 2, name: 'А' };
        assert.equal(h.canRestore, true);
        assert.equal(h.canSave, false);
        assert.equal(await h.restoreObject(), true);
        assert.equal(calls.find(c => c.method === 'db_restore')?.params.id, 'c1');
        assert.equal(h.editing.status, 'active');
    });

    it('группа классов: колонка вида, выбор листа при создании и запись в класс-лист', async () => {
        const calls = [];
        const leafCalls = [];
        globalThis.WORK.get_item = async (p) => ({
            path: p,
            fetch: async (m, params, post) => {
                leafCalls.push({ path: p, method: m, params, post });
                if (m === 'db_schema')
                    return SCHEMA('operation', { cid: 'op.sale', path: p, label: 'Покупателю', leaf: true,
                        fields: [{ id: 'name', type: 'string' }, { id: 'lines', type: 'table', fields: [{ id: 'qty', type: 'number' }] }] });
                if (m === 'db_create')
                    return { id: 'o9', status: 'draft', version: 1 };
                if (m === 'db_preview')
                    return { entries: [{ debit: 'acc.62', credit: 'acc.90', amount: 200, debit_analytics: { counterparty: 'c1' } }],
                        errors: [], names: { classes: { 'acc.62': '62 Расчёты', 'acc.90': '90 Выручка' }, objects: { c1: 'ООО «Альфа»' } } };
                return null;
            },
        });
        try {
            const h = host(objects, calls, {
                fetch: (m) => {
                    if (m === 'db_schema')
                        return {
                            ...SCHEMA('operation', { leaf: false, label: 'Реализация' }),
                            leaves: [
                                { cid: 'op.sale', path: '/DATA/OPERATIONS/Реализация/Покупателю', label: 'Покупателю' },
                                { cid: 'op.ret', path: '/DATA/OPERATIONS/Реализация/Возврат', label: 'Возврат' },
                            ],
                            classes: {
                                'op.sales': { cid: 'op.sales', path: '/DATA/OPERATIONS/Реализация', label: 'Реализация', leaf: false },
                                'op.sale': { cid: 'op.sale', path: '/DATA/OPERATIONS/Реализация/Покупателю', label: 'Покупателю', leaf: true },
                                'op.ret': { cid: 'op.ret', path: '/DATA/OPERATIONS/Реализация/Возврат', label: 'Возврат', leaf: true },
                            },
                        };
                    if (m === 'db_query')
                        return { total: 1, items: [{ id: 'o1', cid: 'op.sale', status: 'registered', version: 1, time: 0, body: { name: 'Р-1' } }], names: {} };
                    return null;
                },
            });
            await h.loadSchema();
            await h.reload();
            assert.equal(h.canCreate, true, 'в группе с листьями создание доступно');
            assert.equal(h.showLeafSelect, true);
            assert.equal(h.showClassCol, true);
            assert.deepEqual(h.tableMetadata.map(c => c.id), ['name', 'time', 'client', 'state', 'cls']);
            assert.equal(h.tableMetadata[0].stickyLeft, true);
            assert.equal(h.tableMetadata.at(-1).label, 'Группа');
            assert.equal(h.tableMetadata.at(-1).stickyRight, true);
            assert.equal(h.tableRows[0].cls, 'Покупателю');
            assert.equal(h.tableRows[0].group, 'Покупателю');

            await h.selectLeaf('op.sale');
            assert.equal(h.activeSchema.title, 'Покупателю');
            h.editing = { time: '2026-10-20', name: 'Р-2', lines: [{ qty: '' }, { qty: 5 }, {}] };
            assert.deepEqual(h.postData(), { name: 'Р-2', lines: [{ qty: 5 }] }, 'пустые строки таблицы отброшены');
            await h.previewDraft();
            assert.equal(h.entryText(h.entries[0]), `Дт 62 Расчёты (ООО «Альфа») — Кт 90 Выручка: ${rub(200)}`);
            assert.equal(await h.save(), true);
            assert.equal(leafCalls.find(c => c.method === 'db_create')?.path, '/DATA/OPERATIONS/Реализация/Покупателю');
        }
        finally {
            delete globalThis.WORK.get_item;
        }
    });

    it('промежуточный справочник: колонка Группа с путём хранения, дерево классов для Новый и множественный выбор с allowList', async () => {
        const deletedIds = [];
        globalThis.WORK.get_item = async (p) => ({
            path: p,
            fetch: async (m, params) => {
                if (m === 'db_delete') {
                    deletedIds.push({ path: p, id: params?.id });
                    return { id: params?.id, status: 'deleted' };
                }
                return null;
            },
        });
        try {
            const h = host(objects, [], {
                fetch: (m) => {
                    if (m === 'db_schema')
                        return {
                            ...SCHEMA('catalog', { cid: '/DATA/CATALOGS/Номенклатура', path: '/DATA/CATALOGS/Номенклатура', leaf: false, label: 'Номенклатура' }),
                            leaves: [
                                { cid: '/DATA/CATALOGS/Номенклатура/Прайс/Оборудование', path: '/DATA/CATALOGS/Номенклатура/Прайс/Оборудование', label: 'Оборудование', count: 10 },
                                { cid: '/DATA/CATALOGS/Номенклатура/Прайс/Услуги/1. Предпроектное обследование', path: '/DATA/CATALOGS/Номенклатура/Прайс/Услуги/1. Предпроектное обследование', label: '1. Предпроектное обследование', count: 8 },
                            ],
                            classes: {
                                '/DATA/CATALOGS/Номенклатура': { cid: '/DATA/CATALOGS/Номенклатура', path: '/DATA/CATALOGS/Номенклатура', parent: '/DATA/CATALOGS', label: 'Номенклатура', leaf: false },
                                '/DATA/CATALOGS/Номенклатура/Прайс': { cid: '/DATA/CATALOGS/Номенклатура/Прайс', path: '/DATA/CATALOGS/Номенклатура/Прайс', parent: '/DATA/CATALOGS/Номенклатура', label: 'Прайс', leaf: false },
                                '/DATA/CATALOGS/Номенклатура/Прайс/Оборудование': { cid: '/DATA/CATALOGS/Номенклатура/Прайс/Оборудование', path: '/DATA/CATALOGS/Номенклатура/Прайс/Оборудование', parent: '/DATA/CATALOGS/Номенклатура/Прайс', label: 'Оборудование', leaf: true, count: 10 },
                                '/DATA/CATALOGS/Номенклатура/Прайс/Услуги': { cid: '/DATA/CATALOGS/Номенклатура/Прайс/Услуги', path: '/DATA/CATALOGS/Номенклатура/Прайс/Услуги', parent: '/DATA/CATALOGS/Номенклатура/Прайс', label: 'Услуги', leaf: false },
                                '/DATA/CATALOGS/Номенклатура/Прайс/Услуги/1. Предпроектное обследование': { cid: '/DATA/CATALOGS/Номенклатура/Прайс/Услуги/1. Предпроектное обследование', path: '/DATA/CATALOGS/Номенклатура/Прайс/Услуги/1. Предпроектное обследование', parent: '/DATA/CATALOGS/Номенклатура/Прайс/Услуги', label: '1. Предпроектное обследование', leaf: true, count: 8 },
                            },
                        };
                    if (m === 'db_query')
                        return {
                            total: 2,
                            items: [
                                { id: 'i1', cid: '/DATA/CATALOGS/Номенклатура/Прайс/Оборудование', status: 'active', version: 1, body: { name: 'Видеокарта' } },
                                { id: 'i2', cid: '/DATA/CATALOGS/Номенклатура/Прайс/Услуги/1. Предпроектное обследование', status: 'active', version: 1, body: { name: 'Обследование' } },
                            ],
                            names: {},
                        };
                    return null;
                },
            });
            await h.loadSchema();
            await h.reload();

            // 1. Колонка «Группа» справа показывает относительный путь места хранения
            assert.equal(h.tableMetadata.at(-1).id, 'cls');
            assert.equal(h.tableMetadata.at(-1).label, 'Группа');
            assert.equal(h.tableRows[0].cls, 'Прайс/Оборудование');
            assert.equal(h.tableRows[1].cls, 'Прайс/Услуги/1. Предпроектное обследование');

            // 2. Дерево подклассов для диалога «Выберите класс для создания объекта»
            const tree = h.buildClassTree();
            assert.equal(tree.length, 1);
            assert.equal(tree[0].label, 'Прайс');
            assert.equal(tree[0].leaf, false);
            assert.deepEqual(tree[0].children.map(c => ({ label: c.label, leaf: c.leaf, count: c.count })), [
                { label: 'Оборудование', leaf: true, count: 10 },
                { label: 'Услуги', leaf: false, count: 0 },
            ]);
            assert.equal(tree[0].children[1].children[0].label, '1. Предпроектное обследование');
            assert.equal(tree[0].children[1].children[0].leaf, true);
            assert.equal(tree[0].children[1].children[0].count, 8);

            // 3. Одиночный vs множественный выбор и allowList
            h.selectedRows = [h.tableRows[0]];
            h.focusedRow = h.tableRows[0];
            h._syncFocusedItem();
            assert.equal(h.focusedItem?.id, 'i1');
            assert.deepEqual(h.focusedButtons.map(b => [b.id, b.disabled]), [
                ['copy', false],
                ['open', false],
                ['delete', false],
            ]);

            h.selectedRows = [h.tableRows[0], h.tableRows[1]];
            h._syncFocusedItem();
            assert.equal(Array.isArray(h.focusedItem), true);
            assert.equal(h.focusedItem.length, 2);
            assert.deepEqual(h.focusedButtons.map(b => [b.id, b.disabled, Boolean(b.allowList)]), [
                ['copy', true, false],
                ['open', true, false],
                ['delete', false, true],
            ]);

            // Пакетное удаление всех выбранных строк по кнопке «Удалить»
            await h.deleteRow();
            assert.deepEqual(deletedIds, [
                { path: '/DATA/CATALOGS/Номенклатура/Прайс/Оборудование', id: 'i1' },
                { path: '/DATA/CATALOGS/Номенклатура/Прайс/Услуги/1. Предпроектное обследование', id: 'i2' },
            ]);
        }
        finally {
            delete globalThis.WORK.get_item;
        }
    });

    it('состояние и траектория объекта справочника в окне и переходы к счёту и операции', async () => {
        const opened = [];
        globalThis.WORK.get_item = async p => ({ path: p });
        globalThis.window = { execute: (t, nav) => opened.push({ path: t.path, nav }) };
        try {
            const h = host(objects, [], {
                fetch: (m, p) => {
                    if (m === 'db_schema')
                        return SCHEMA('catalog');
                    if (m === 'db_read')
                        return { id: p.id, status: 'active', version: 1, body: { name: 'Альфа' } };
                    if (m === 'db_trajectory')
                        return {
                            closing: [{ account: 'acc.62', slot: 'counterparty', debit: 1200, credit: 0, qty: 0 }],
                            items: [{ time: 1000, op_id: 'op1', op_cid: 'op.sale', account: 'acc.62', corr: 'acc.90', debit: 1200, credit: 0, balance: 1200 }],
                            names: {
                                objects: { op1: 'Реализация Р-001' },
                                classes: { 'acc.62': '62 Расчёты', 'op.sale': 'Покупателю' },
                                paths: { 'acc.62': '/DATA/REGISTER/62', 'op.sale': '/DATA/OPERATIONS/Реализация/Покупателю' },
                            },
                        };
                    return null;
                },
            });
            await h.loadSchema();
            await h.select({ id: 'c1' });
            assert.equal(h.objectBalances.length, 1);
            assert.equal(h.objectBalances[0].label, '62 Расчёты');
            assert.equal(h.objectBalances[0].balance, `${rub(1200)} Дт`);
            assert.equal(h.trajectory.length, 1);
            assert.equal(h.trajectory[0].op, 'Реализация Р-001');
            await h.openBalanceAccount(h.objectBalances[0]);
            await h.openTrajectoryOp(h.trajectory[0]);
            assert.deepEqual(opened, [
                { path: '/DATA/REGISTER/62', nav: { view: 'postings', filters: { counterparty: 'c1' } } },
                { path: '/DATA/OPERATIONS/Реализация/Покупателю', nav: { view: 'objects', id: 'op1' } },
            ]);
        }
        finally {
            delete globalThis.window;
            delete globalThis.WORK.get_item;
        }
    });

    it('структурированные ошибки полей (DataError.errors → fieldErrors) и поддержка полей типа File', async () => {
        const calls = [];
        const h = host(objects, calls, {
            fetch: (m, p, post) => {
                if (m === 'db_schema') {
                    return {
                        schema: {
                            cid: 'cat.docs', path: '/DATA/CATALOGS/DOCS', label: 'Документы', family: 'catalog', type: '$catalog', leaf: true,
                            fields: [
                                { id: 'name', label: 'Название', type: 'string', required: true },
                                { id: 'scan', label: 'Скан', type: 'file' },
                            ],
                            postings: [],
                        },
                        errors: [],
                    };
                }
                if (m === 'db_create') {
                    if (!post?.name) {
                        const err = new Error('Документы: данные не прошли проверку:\n  — name: обязательное поле');
                        err.errors = [{ field: 'name', message: 'обязательное поле' }];
                        throw err;
                    }
                    return { id: 'd1', status: 'active', version: 1 };
                }
                return null;
            },
        });
        await h.loadSchema();
        assert.equal(h.columns.find(c => c.id === 'scan')?.type, 'File');

        h.editing = { name: '', scan: { name: 'contract.pdf', size: 1024 } };
        assert.equal(await h.save(), false);
        assert.deepEqual(h.fieldErrors, { name: 'обязательное поле' });

        h.editing.name = 'Договор №1';
        assert.equal(await h.save(), true);
        assert.deepEqual(h.fieldErrors, {});
        assert.equal(calls.find(c => c.method === 'db_create')?.post?.scan, 'contract.pdf');
    });
});

const rub = v => Number(v).toLocaleString('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

describe('карточка счёта (form/postings)', () => {
    /** Ответ db_schema счёта: аналитика-ссылка и обычное поле. */
    const ASCHEMA = { schema: { family: 'account', fields: [
        { id: 'counterparty', label: 'Контрагент', type: 'link', target: '/DATA/CATALOGS/C', analytic: true },
        { id: 'note', label: 'Примечание', type: 'string' },
    ] }, errors: [] };
    const CARD = {
        account: '/DATA/REGISTER/62', label: 'Расчёты',
        opening: { debit: 200, credit: 0 },
        turnover: { debit: 1000, credit: 700 },
        closing: { debit: 500, credit: 0 },
        total: 2,
        items: [
            { time: 100, op_id: 'o1', op_cid: '/DATA/OPERATIONS/SALE', side: 'debit', debit: 1000, credit: 0, qty: 0,
                analytics: { counterparty: '9.Y' }, corr: '/DATA/REGISTER/90', balance: 1200 },
            { time: 200, op_id: 'o2', op_cid: '/DATA/OPERATIONS/PAY', side: 'credit', debit: 0, credit: 700, qty: 0,
                analytics: { counterparty: '9.Y' }, corr: '/DATA/REGISTER/51', balance: 500, storno: false },
        ],
        names: { objects: { '9.Y': 'Альфа', o1: 'Продажа 1' }, classes: { '/DATA/REGISTER/90': 'Продажи', '/DATA/OPERATIONS/PAY': 'Оплата' }, paths: {} },
    };

    it('слоты аналитик — из db_schema, фильтр — analytics JSON в db_card', async () => {
        const calls = [];
        const h = host(postings, calls, { fetch: m => (m === 'db_schema' ? ASCHEMA : m === 'db_card' ? CARD : null) });
        await h.loadSlots();
        assert.deepEqual(h.slots, [{ id: 'counterparty', label: 'Контрагент', type: 'Link', catalog: '/DATA/CATALOGS/C', placeholder: 'Контрагент' }]);
        h.from = '2026-01-01';
        h.to = ' 2026-12-31 ';
        h.filters = { counterparty: '9.Y', other: '' };
        await h.reload();
        const q = calls.find(c => c.method === 'db_card');
        assert.deepEqual(q.params, { limit: 500, from: '2026-01-01', to: '2026-12-31', analytics: JSON.stringify({ counterparty: '9.Y' }) });
    });

    it('строки: аналитики и операции названиями, корр. счёт кодом и названием, сальдо со стороной', async () => {
        const h = host(postings, [], { fetch: m => (m === 'db_schema' ? ASCHEMA : m === 'db_card' ? CARD : null) });
        await h.attached();
        const rows = h.displayRows;
        assert.deepEqual(rows.map(r => r.slots), [['Альфа'], ['Альфа']]);
        assert.deepEqual(rows.map(r => r.op), ['Продажа 1', 'Оплата'], 'нет названия операции — класс');
        assert.deepEqual(rows.map(r => r.corr), ['90 Продажи', '51']);
        assert.deepEqual(rows.map(r => r.bal), [`${rub(1200)} Дт`, `${rub(500)} Дт`]);
        assert.equal(rows[0].credit, '', 'нулевая сторона пуста');
        assert.equal(h.openingText, `${rub(200)} Дт`);
        assert.equal(h.closingText, `${rub(500)} Дт`);
        assert.equal(h.countText, '', 'все строки на странице');
    });

    it('ошибка сервера видна, данные сброшены', async () => {
        const h = host(postings, [], { fetch: () => { throw new Error('счёт не найден'); } });
        await h.reload();
        assert.equal(h.error, 'счёт не найден');
        assert.deepEqual(h.items, []);
    });

    it('переход в карточку счёта (applyNav) и клик по операции / корр. счёту', async () => {
        const opened = [];
        globalThis.WORK.get_item = async p => ({ path: p });
        globalThis.window = { execute: (t, nav) => opened.push({ path: t.path, nav }) };
        try {
            const calls = [];
            const cardWithPaths = {
                ...CARD,
                names: { ...CARD.names, paths: { '/DATA/OPERATIONS/SALE': '/DATA/OPERATIONS/SALE', '/DATA/REGISTER/90': '/DATA/REGISTER/90' } },
            };
            const h = host(postings, calls, { fetch: m => (m === 'db_schema' ? ASCHEMA : m === 'db_card' ? cardWithPaths : null) });
            await h.applyNav({ from: '2026-03-01', to: '2026-03-31', unit: 'u1', filters: { counterparty: '9.Y' } });
            assert.deepEqual(calls.at(-1).params, {
                limit: 500, from: '2026-03-01', to: '2026-03-31', unit: 'u1', analytics: JSON.stringify({ counterparty: '9.Y' }),
            });
            await h.openOperation(h.displayRows[0]);
            await h.openCorr(h.displayRows[0]);
            assert.deepEqual(opened, [
                { path: '/DATA/OPERATIONS/SALE', nav: { view: 'objects', id: 'o1' } },
                { path: '/DATA/REGISTER/90', nav: { view: 'postings', from: '2026-03-01', to: '2026-03-31', unit: 'u1' } },
            ]);
        }
        finally {
            delete globalThis.window;
            delete globalThis.WORK.get_item;
        }
    });

    it('Экран 2 ODANT (Анализ счёта): перестановка слотов аналитик ↑↓, субаналитики, переключатель Сумма/Количество и переход в Обороты', async () => {
        const calls = [];
        const MULTI_SCHEMA = { schema: { family: 'account', fields: [
            { id: 'warehouse', label: 'Склад', type: 'link', target: '/DATA/CATALOGS/W', analytic: true },
            { id: 'item', label: 'Номенклатура', type: 'link', target: '/DATA/CATALOGS/I', analytic: true },
        ] }, errors: [] };
        const ANALYSIS_SHEET = {
            rows: [
                { account: '/DATA/REGISTER/41', label: 'Товары', level: 1, leaf: true, key: { item: 'i1', warehouse: 'w1' },
                    opening: { debit: 100, credit: 0 }, turnover: { debit: 500, credit: 200 }, closing: { debit: 400, credit: 0 },
                    qty: { opening: 2, debit: 10, credit: 4, closing: 8 } },
                { account: '/DATA/REGISTER/41', label: 'Товары', level: 1, leaf: true, key: { item: 'i2', warehouse: 'w1' },
                    opening: { debit: 0, credit: 0 }, turnover: { debit: 300, credit: 0 }, closing: { debit: 300, credit: 0 },
                    qty: { opening: 0, debit: 6, credit: 0, closing: 6 } },
            ],
            total: {
                opening: { debit: 100, credit: 0 }, turnover: { debit: 800, credit: 200 }, closing: { debit: 700, credit: 0 },
                qty: { opening: 2, debit: 16, credit: 4, closing: 14 },
            },
            names: { objects: { i1: 'Масло 5W-40', i2: 'Фильтр', w1: 'Основной склад' }, classes: {}, paths: {} },
        };
        const TURNOVERS_RES = {
            account: '/DATA/REGISTER/41', label: 'Товары', groupBy: 'quarter',
            opening: { debit: 100, credit: 0, net: 100 },
            groups: [{ key: '2026-Q1', label: '1 кв. 2026 г.', debit: 500, credit: 200, turnover: 300, balance: 400, count: 2 }],
            closing: { debit: 500, credit: 200, turnover: 300, net: 400 },
            total: 2,
            items: [],
            names: ANALYSIS_SHEET.names,
        };
        const h = host(postings, calls, {
            fetch: m => (m === 'db_schema' ? MULTI_SCHEMA : m === 'db_sheet' ? ANALYSIS_SHEET : m === 'db_turnovers' ? TURNOVERS_RES : CARD),
        });
        await h.attached();
        assert.deepEqual(h.activeSlots, ['warehouse', 'item']);

        // Переключаемся в Экран 2 (Анализ счёта) и меняем порядок слотов аналитики
        await h.setMode('analysis');
        await h.moveSlot(1, -1); // поднимаем 'item' выше 'warehouse'
        assert.deepEqual(h.slots.map(s => s.id), ['item', 'warehouse']);
        assert.deepEqual(h.activeSlots, ['item', 'warehouse']);

        // Задаём фильтр по субаналитике: kind:oil
        await h.setSubFilter('item', 'kind:oil');
        const lastSheetCall = calls.filter(c => c.method === 'db_sheet').at(-1);
        assert.equal(lastSheetCall.params.by, JSON.stringify(['item', 'warehouse']));
        assert.equal(lastSheetCall.params.subanalytics, JSON.stringify({ item: { kind: { contains: 'oil' } } }));

        // Проверка режима значений: Сумма vs Количество
        assert.equal(h.analysisRows[0].close_debit, rub(400));
        h.setValueMode('qty');
        assert.equal(h.analysisRows[0].close_debit, '8');
        assert.equal(h.analysisTotals.close_debit, '14');

        // Быстрый фильтр по строке аналитики
        h.analysisQuery = 'масло';
        assert.equal(h.analysisRows.length, 1);
        assert.ok(h.analysisRows[0].label.includes('Масло 5W-40'));

        // Переход по кнопке «Обороты» на выбранной аналитике в Экран 3 (turnovers)
        await h.openTurnoversFromAnalysis(h.analysisRows[0]);
        assert.equal(h.mode, 'turnovers');
        assert.equal(h.filters.item, 'i1');
    });

    it('Экран 3 ODANT (Двухпанельные Обороты счёта) и Экран 4 (Сборная карточка проводки)', async () => {
        const calls = [];
        const TURNS = {
            account: '/DATA/REGISTER/62', label: 'Расчёты', groupBy: 'quarter',
            opening: { debit: 200, credit: 0, net: 200 },
            groups: [
                { key: '2026-Q1', label: '1 кв. 2026 г.', debit: 1000, credit: 700, turnover: 300, balance: 500, count: 2 },
                { key: '2026-Q2', label: '2 кв. 2026 г.', debit: 400, credit: 0, turnover: 400, balance: 900, count: 1 },
            ],
            closing: { debit: 1400, credit: 700, turnover: 700, net: 900 },
            total: 3,
            items: [
                { entry: 101, time: 100, groupKey: '2026-Q1', op_id: 'o1', op_cid: '/DATA/OPERATIONS/SALE', debit: 1000, credit: 0, corr: '/DATA/REGISTER/90', balance: 1200 },
                { entry: 102, time: 200, groupKey: '2026-Q1', op_id: 'o2', op_cid: '/DATA/OPERATIONS/PAY', debit: 0, credit: 700, corr: '/DATA/REGISTER/51', balance: 500 },
                { entry: 103, time: 300, groupKey: '2026-Q2', op_id: 'o3', op_cid: '/DATA/OPERATIONS/SALE', debit: 400, credit: 0, corr: '/DATA/REGISTER/90', balance: 900 },
            ],
            names: CARD.names,
        };
        const ENTRY_101 = {
            entry: 101, time: 100, amount: 1000, qty: 0, storno: false,
            operation: { id: 'o1', cid: '/DATA/OPERATIONS/SALE', path: '/DATA/OPERATIONS/SALE', title: 'Продажа 1' },
            debit: { account: '/DATA/REGISTER/62', label: '62 Расчёты', amount: 1000, analytics: [{ id: 'counterparty', label: 'Контрагент', title: 'Альфа' }] },
            credit: { account: '/DATA/REGISTER/90', label: '90 Продажи', amount: 1000, analytics: [] },
        };
        const h = host(postings, calls, {
            fetch: m => (m === 'db_schema' ? ASCHEMA : m === 'db_turnovers' ? TURNS : m === 'db_entry' ? ENTRY_101 : CARD),
        });
        await h.applyNav({ mode: 'turnovers', groupBy: 'quarter' });
        assert.equal(h.mode, 'turnovers');
        assert.equal(h.turnoverGroups.length, 2);
        assert.equal(h.selectedGroupKey, '2026-Q1', 'по умолчанию выбран первый период');
        assert.equal(h.turnoverDocs.length, 2, 'правая таблица показывает документы выбранного квартала');
        assert.equal(h.turnoverDocs[0].corrDir, 'со сч. 90 Продажи');
        assert.equal(h.turnoverDocs[1].corrDir, 'на сч. 51');

        // Клик по 2 кварталу переключает список документов справа
        h.selectGroup('2026-Q2');
        assert.equal(h.turnoverDocs.length, 1);
        assert.equal(h.turnoverDocs[0].entry, 103);

        // Открытие сборной карточки проводки (Экран 4)
        const card = await h.openEntry(101);
        assert.equal(card.entry, 101);
        assert.equal(h.entryCard.debit.analytics[0].title, 'Альфа');
        assert.equal(h.entryCard.credit.label, '90 Продажи');
        h.closeEntry();
        assert.equal(h.entryCard, null);
    });
});

describe('журнал проводок (form/journal)', () => {
    const JOURNAL = {
        total: 3,
        sum: { amount: 1000, qty: 0 },
        items: [
            { time: 300, op_id: 'o2', op_cid: '/DATA/OPERATIONS/SALE', debit: '/DATA/REGISTER/62', credit: '/DATA/REGISTER/90', amount: -500,
                debit_analytics: { counterparty: 'c1' }, credit_analytics: {}, storno: true },
            { time: 200, op_id: 'o1', op_cid: '/DATA/OPERATIONS/SALE', debit: '/DATA/REGISTER/62', credit: '/DATA/REGISTER/90', amount: 1500,
                qty: 2, doc_qty: 2000, doc_unit: 'л', debit_analytics: { counterparty: 'c1' }, credit_analytics: {}, storno: false },
        ],
        names: {
            objects: { o1: 'Продажа 1', o2: 'o2', c1: 'Альфа' },
            classes: { '/DATA/REGISTER/62': 'Расчёты', '/DATA/REGISTER/90': 'Продажи', '/DATA/OPERATIONS/SALE': 'Продажа' },
            paths: { '/DATA/REGISTER/62': '/DATA/REGISTER/62', '/DATA/OPERATIONS/SALE': '/DATA/OPERATIONS/SALE' },
        },
    };

    it('db_journal: новые сверху, фильтры периода, счёта, класса операций и «только действующие»', async () => {
        const calls = [];
        const h = host(journal, calls, { fetch: m => (m === 'db_journal' ? JOURNAL : null) });
        await h.reload();
        assert.deepEqual(calls[0].params, { limit: 500, desc: true });
        Object.assign(h, { from: '2026-01-01', to: '2026-12-31', account: '/DATA/REGISTER/62', opClass: '/DATA/OPERATIONS/SALE', effective: true });
        await h.reload();
        assert.deepEqual(calls[1].params, {
            limit: 500, desc: true, from: '2026-01-01', to: '2026-12-31', account: '/DATA/REGISTER/62', op_cid: '/DATA/OPERATIONS/SALE', effective: true,
        });
    });

    it('строки: названия, аналитики, сторно, количество документа, итог и «из N»', async () => {
        const h = host(journal, [], { fetch: m => (m === 'db_journal' ? JOURNAL : null) });
        await h.reload();
        const [storno, sale] = h.displayRows;
        assert.equal(storno.op, 'Продажа', 'у операции без названия ядро отдаёт id — показываем класс');
        assert.equal(sale.op, 'Продажа 1');
        assert.deepEqual([sale.debit, sale.credit, sale.debitAnalytics, sale.creditAnalytics], ['62 Расчёты', '90 Продажи', 'Альфа', '']);
        assert.deepEqual([storno.status, storno.storno, storno.amount], ['сторно', true, rub(-500)]);
        assert.equal(sale.qty, '2000 л');
        assert.equal(h.money(h.sum.amount), rub(1000));
        assert.equal(h.countText, 'Записей: 2 из 3');
    });

    it('клик открывает счёт и класс операции по пути из names', async () => {
        const opened = [];
        globalThis.WORK.get_item = async p => ({ path: p });
        globalThis.window = { execute: t => opened.push(t.path) };
        try {
            const h = host(journal, [], { fetch: () => JOURNAL });
            await h.reload();
            await h.openOperation(h.displayRows[1]);
            await h.openAccount(h.displayRows[1], 'debit');
            await h.openAccount(h.displayRows[1], 'credit');
            assert.deepEqual(opened, ['/DATA/OPERATIONS/SALE', '/DATA/REGISTER/62', '/DATA/REGISTER/90'], 'без пути — cid');
        }
        finally {
            delete globalThis.window;
            delete globalThis.WORK.get_item;
        }
    });
});

describe('ОСВ (form/sheet)', () => {
    const SHEET = {
        rows: [
            { account: '/DATA/REGISTER/62', label: 'Расчёты', level: 0, leaf: false,
                opening: { debit: 1000, credit: 0 }, turnover: { debit: 400, credit: 600 }, closing: { debit: 800, credit: 0 } },
            { account: '/DATA/REGISTER/62/01', label: 'Покупатели', level: 1, leaf: true,
                opening: { debit: 1000, credit: 0 }, turnover: { debit: 0, credit: 600 }, closing: { debit: 400, credit: 0 } },
            { account: '/DATA/REGISTER/62/01', label: 'Покупатели', level: 2, leaf: true, key: { counterparty: 'c1' },
                opening: { debit: 1000, credit: 0 }, turnover: { debit: 0, credit: 600 }, closing: { debit: 400, credit: 0 } },
        ],
        total: { opening: { debit: 1000, credit: 1000 }, turnover: { debit: 400, credit: 1000 }, closing: { debit: 800, credit: 1400 } },
        names: { objects: { c1: 'Альфа' }, classes: {}, paths: { '/DATA/REGISTER/62/01': '/DATA/REGISTER/62/01' } },
    };

    it('db_sheet: период, счёт, разворот по слотам — JSON-списком', async () => {
        const calls = [];
        const h = host(sheet, calls, { fetch: () => SHEET });
        await h.reload();
        assert.deepEqual(calls[0].params, {});
        Object.assign(h, { from: '2026-02-01', to: '2026-02-28', account: '/DATA/REGISTER/62', by: 'counterparty, item' });
        await h.reload();
        assert.deepEqual(calls[1].params, { from: '2026-02-01', to: '2026-02-28', account: '/DATA/REGISTER/62', by: '["counterparty","item"]' });
    });

    it('строки: код и название счёта, отступ уровня, строка разворота — объекты аналитик; итог', async () => {
        const h = host(sheet, [], { fetch: () => SHEET });
        await h.reload();
        const rows = h.displayRows;
        assert.deepEqual(rows.map(r => r.label), ['62 Расчёты', '01 Покупатели', 'Альфа']);
        assert.deepEqual(rows.map(r => r.indent), [0, 16, 32]);
        assert.deepEqual(rows.map(r => r.detail), [false, false, true]);
        assert.deepEqual([rows[0].open_debit, rows[0].open_credit, rows[0].close_debit], [rub(1000), '', rub(800)]);
        assert.equal(h.totals.close_credit, rub(1400));
    });

    it('слоты разворота из db_schema и переход из строки ОСВ в карточку счёта с аналитикой', async () => {
        const opened = [];
        globalThis.WORK.get_item = async p => ({ path: p });
        globalThis.window = { execute: (t, nav) => opened.push({ path: t.path, nav }) };
        try {
            const h = host(sheet, [], {
                fetch: m => (m === 'db_schema'
                    ? { slots: [{ id: 'counterparty', label: 'Контрагент' }] }
                    : SHEET),
            });
            h.from = '2026-02-01';
            h.to = '2026-02-28';
            h.unit = 'u1';
            await h.attached();
            assert.deepEqual(h.slots, [{ id: 'counterparty', label: 'Контрагент' }]);
            await h.open(h.displayRows[2]); // строка разворота с key: { counterparty: 'c1' }
            assert.deepEqual(opened, [{
                path: '/DATA/REGISTER/62/01',
                nav: { view: 'postings', from: '2026-02-01', to: '2026-02-28', unit: 'u1', filters: { counterparty: 'c1' } },
            }]);
            opened.length = 0;
            h.selectRow(h.displayRows[1]);
            await h.openTurnovers();
            await h.openAnalysis();
            await h.openPostings();
            assert.deepEqual(opened.map(o => o.nav.mode), ['turnovers', 'analysis', 'card'], 'кнопки нижней панели Обороты | Анализ | Проводки');
            assert.ok(sheet.template.includes('<oda-packets'), 'шкала периодов oda-packets сверху ОСВ');
            assert.ok(journal.template.includes('<oda-packets'), 'шкала периодов oda-packets сверху журнала');
            assert.ok(postings.template.includes('<oda-packets'), 'шкала периодов oda-packets сверху формы счёта');
        }
        finally {
            delete globalThis.window;
            delete globalThis.WORK.get_item;
        }
    });

    it('название представления «Обороты», блокировка нижних сервисов (нет выбора / нет проводок / нет аналитик) и dblclick в Анализ или Обороты', async () => {
        const sheetMeta = (await import('../PLUGINS/Accounting/REGISTER/$register/handlers/pages/form/sheet/$handler/class.js')).default;
        assert.equal(sheetMeta.label, 'Обороты');

        const opened = [];
        globalThis.WORK.get_item = async p => ({ path: p });
        globalThis.window = { execute: (t, nav) => opened.push({ path: t.path, nav }) };
        try {
            const SHEET_MIX = {
                rows: [
                    { account: '/DATA/REGISTER/51', label: '51 Расчётные счета', level: 0, leaf: true, hasAnalytics: false,
                        opening: { debit: 0, credit: 0 }, turnover: { debit: 500, credit: 200 }, closing: { debit: 300, credit: 0 } },
                    { account: '/DATA/REGISTER/62', label: '62 Покупатели', level: 0, leaf: true, hasAnalytics: true,
                        opening: { debit: 0, credit: 0 }, turnover: { debit: 1000, credit: 400 }, closing: { debit: 600, credit: 0 } },
                    { account: '/DATA/REGISTER/99', label: '99 Пустой счёт', level: 0, leaf: true, hasAnalytics: false,
                        opening: { debit: 0, credit: 0 }, turnover: { debit: 0, credit: 0 }, closing: { debit: 0, credit: 0 } },
                ],
                total: { opening: { debit: 0, credit: 0 }, turnover: { debit: 1500, credit: 600 }, closing: { debit: 900, credit: 0 } },
                names: { objects: {}, classes: {}, paths: { '/DATA/REGISTER/51': '/DATA/REGISTER/51', '/DATA/REGISTER/62': '/DATA/REGISTER/62', '/DATA/REGISTER/99': '/DATA/REGISTER/99' } },
            };
            const h = host(sheet, [], { fetch: () => SHEET_MIX });
            await h.reload();
            const serviceIds = ['turnovers', 'analysis', 'postings'];
            const statesOf = () => serviceIds.map(id => [id, h.isToolDisabled({ id })]);

            // 1. Счёт не выбран -> все нижние сервисы disabled
            assert.equal(h.selectedRow, null);
            assert.equal(h.focusedItem, null);
            assert.deepEqual(statesOf(), [
                ['turnovers', true],
                ['analysis', true],
                ['postings', true],
            ]);

            // 2. Счёт без проводок -> все нижние сервисы disabled
            h.selectRow(h.displayRows[2]);
            await new Promise(r => setTimeout(r, 10));
            assert.deepEqual(statesOf(), [
                ['turnovers', true],
                ['analysis', true],
                ['postings', true],
            ]);
            await h.open(h.displayRows[2]);
            assert.equal(opened.length, 0, 'по счёту без проводок переход не выполняется');

            // 3. Счёт 51 (есть проводки, нет аналитик) -> Анализ disabled, 2-й клик ведёт в Обороты
            h.selectRow(h.displayRows[0]);
            await new Promise(r => setTimeout(r, 10));
            assert.deepEqual(statesOf(), [
                ['turnovers', false],
                ['analysis', true],
                ['postings', false],
            ]);
            await h.open(h.displayRows[0]);
            assert.equal(opened.at(-1)?.path, '/DATA/REGISTER/51');
            assert.equal(opened.at(-1)?.nav?.view, 'turnovers');
            assert.equal(opened.at(-1)?.nav?.mode, 'turnovers');

            // 4. Счёт 62 (есть проводки и есть аналитики) -> все 3 сервиса активны, 2-й клик ведёт в Анализ
            h.selectRow(h.displayRows[1]);
            await new Promise(r => setTimeout(r, 10));
            assert.deepEqual(statesOf(), [
                ['turnovers', false],
                ['analysis', false],
                ['postings', false],
            ]);
            await h.open(h.displayRows[1]);
            assert.equal(opened.at(-1)?.path, '/DATA/REGISTER/62');
            assert.equal(opened.at(-1)?.nav?.view, 'analysis');
            assert.equal(opened.at(-1)?.nav?.mode, 'analysis');
        }
        finally {
            delete globalThis.window;
            delete globalThis.WORK.get_item;
        }
    });
});

describe('состав виртуального справочника (form/virtual)', () => {
    const MEMBERS = {
        cid: '/DATA/CATALOGS/CLIENTS', label: 'Клиенты', slot: 'counterparty',
        registry: { cid: '/DATA/CATALOGS/K', path: '/DATA/CATALOGS/K', label: 'Контрагенты' },
        items: [
            { id: '1.X', title: 'Иван', balance: { debit: 300, credit: 0, qty: 0 }, ext: { id: 'e1', body: { until: 'завтра', vip: true } } },
            { id: '2.X', title: 'Пётр', balance: { debit: 0, credit: 50, qty: 2 }, ext: null },
        ],
    };
    const SCHEMA_V = { schema: { overlay: [{ id: 'until', label: 'До', type: 'string' }, { id: 'vip', type: 'boolean' }] }, errors: [] };

    it('db_members на дату, колонки расширений из db_schema, сальдо со стороной', async () => {
        const calls = [];
        const h = host(virtual, calls, { fetch: m => (m === 'db_schema' ? SCHEMA_V : m === 'db_members' ? MEMBERS : null) });
        h.at = '2026-02-01';
        await h.attached();
        assert.deepEqual(calls.find(c => c.method === 'db_members').params, { at: '2026-02-01' });
        assert.deepEqual(h.slots, [{ id: 'until', label: 'До' }, { id: 'vip', label: 'vip' }]);
        assert.deepEqual(h.displayRows, [
            { id: '1.X', name: 'Иван', balance: `${rub(300)} Дт`, qty: '', slots: ['завтра', 'да'] },
            { id: '2.X', name: 'Пётр', balance: `${rub(50)} Кт`, qty: '2', slots: ['', ''] },
        ]);
    });

    it('правка расширения: нет записи — db_create с ext_of, есть — db_update с версией; только текущий состав', async () => {
        const calls = [];
        const members = structuredClone(MEMBERS);
        members.items[0].ext.version = 3;
        const h = host(virtual, calls, { self: { fields: [] }, fetch: m => (m === 'db_schema' ? SCHEMA_V : m === 'db_members' ? members : { id: 'x' }) });
        await h.attached();
        assert.deepEqual(h.fields.map(f => [f.id, f.type]), [['until', 'String'], ['vip', 'Boolean']]);
        assert.equal(h.canEdit, true);
        assert.equal(h.startEdit({ id: '2.X' }), true);
        assert.deepEqual(h.editing, { id: '2.X', title: 'Пётр', ext: null, data: {} });
        h.editing.data.until = '2026-03-01';
        h.editing.data.extra = 'не поле';
        assert.equal(await h.saveExt(), true);
        assert.deepEqual(calls.at(-1), { method: 'db_create', params: { ext_of: '2.X' }, post: { until: '2026-03-01' } });
        h.startEdit({ id: '1.X' });
        h.editing.data.until = '';
        assert.equal(await h.saveExt(), true);
        assert.deepEqual(calls.at(-1), { method: 'db_update', params: { id: 'e1', replace: true, version: 3 }, post: { vip: true } },
            'очищенное поле уходит из тела');
        h.at = '2026-01-01';
        assert.equal(h.canEdit, false, 'состав на прошлую дату — только просмотр');
    });

    it('ошибка сохранения расширения видна, окно не закрывается', async () => {
        const h = host(virtual, [], { self: { fields: [{ id: 'until' }] }, fetch: m => (m === 'db_members' ? MEMBERS : null) });
        await h.reload();
        h.startEdit({ id: '2.X' });
        h.$item.fetch = async () => { throw new Error('until — не дата'); };
        assert.equal(await h.saveExt(), false);
        assert.equal(h.error, 'until — не дата');
    });

    it('клик открывает реестр-источник', async () => {
        const opened = [];
        globalThis.WORK.get_item = async p => ({ path: p });
        globalThis.window = { execute: (t, nav) => opened.push({ path: t.path, nav }) };
        try {
            const h = host(virtual, [], { fetch: m => (m === 'db_members' ? MEMBERS : null) });
            await h.reload();
            await h.open(h.displayRows[0]);
            assert.deepEqual(opened, [{ path: '/DATA/CATALOGS/K', nav: { view: 'objects', id: '1.X' } }]);
        }
        finally {
            delete globalThis.window;
            delete globalThis.WORK.get_item;
        }
    });
});

describe('архитектура представлений формы (VIEW по ролям), $handler счетов и Ведомость', () => {
    it('компактная кнопка Консультант (bootstrap:robot) и сервисная панель item-tools в подвале work-form', () => {
        const formSrc = fs.readFileSync(path.resolve(import.meta.dirname, '../$server/$folder/handlers/pages/form/$handler/class.js'), 'utf-8');
        const svgSrc = fs.readFileSync(path.resolve(import.meta.dirname, '../oda/tools/icons/lib/svg/odant.svg'), 'utf-8');
        assert.match(formSrc, /id="consultantBtn"[^>]*icon="[^"]*bootstrap:robot[^"]*"/, 'кнопка Консультант с иконкой ИИ-бота');
        assert.match(formSrc, /~if="showConsultantBtn"[^>]*id="consultantBtn"/, 'кнопка «Спросить агента» в шапке формы (скрыта только в modal)');
        assert.ok(!/canOpenDataPage|openDataPage/.test(formSrc), 'в шапке work-form нет лишней кнопки Данные');
        assert.ok(!/id="consultantBtn"[^>]*label="Консультант"/.test(formSrc), 'без громоздкой текстовой метки Консультант');
        assert.match(formSrc, /id="classTreeToggleBtn"[^>]*icon="icons:tree-structure"/, 'кнопка-тогл дерева классов перед вкладками формы');
        assert.match(formSrc, /hideLeftTabs:\s*true/, 'левая полоса селектора с одной вкладкой скрыта в work-form');
        assert.match(formSrc, /id="formToolbar"[^>]*slot="main-top"[^>]*~show="hasToolbar"/, 'верхний тулбар представления в slot="main-top" по ширине представления');
        assert.match(formSrc, /slot name="tool-left"/, 'левая зона тулбара');
        assert.match(formSrc, /slot name="tool-center"/, 'центральная зона тулбара');
        assert.match(formSrc, /slot name="tool-right"/, 'правая зона тулбара');
        assert.match(formSrc, /slot="footer"[^>]*~show="hasFooter"/, 'футер формы виден только при наличии содержимого (hasFooter)');
        assert.match(formSrc, /<item-tools[^>]*:\$item="focusedItem"[^>]*filter="service"[^>]*show-labels>/, 'сервисная панель focusedItem с подписями в футере');
        assert.match(svgSrc, /<symbol id="calendar"/, 'иконка odant:calendar для кнопки Обороты определена в odant.svg');
    });

    it('представления Ведомости: двухслойный заголовок, прижатый футер, без лишней панели инпутов и закостыленных кнопок', () => {
        assert.ok(sheet.template.includes('class="head-wrap"'), 'двухслойный заголовок head-wrap');
        assert.ok(sheet.template.includes('class="head-top"'), 'верхний ярус заголовка (На начало / За период / На конец)');
        assert.ok(sheet.template.includes('class="grid-body"'), 'прокручиваемое тело таблицы отдельно от прижатого футера');
        assert.ok(!sheet.template.includes('class="bar"'), 'между пакетировщиком и таблицей нет лишней панели инпутов');
        assert.ok(!sheet.template.includes('class="footer-nav"'), 'закостыленные кнопки внизу Ведомости убраны');
        assert.equal(sheet.rowLabel({ account: '/PLUGINS/Accounting/REGISTER/19', label: '19 НДС по приобретённым ценностям' }), '19 НДС по приобретённым ценностям');
        assert.equal(sheet.rowLabel({ account: '/PLUGINS/Accounting/REGISTER/68/01', label: '68.01 НДФЛ' }), '68.01 НДФЛ');
        assert.equal(sheet.rowLabel({ account: '/PLUGINS/Accounting/REGISTER/Технический', label: 'Технический (корреспондент)' }), 'Технический (корреспондент)');
    });

    it('пакетировщик oda-packets в отчётах строится только по реально существующим периодам (res.range) и сбрасывает устаревший внедиапазонный период', async () => {
        const calls = [];
        const h = host(sheet, calls, {
            fetch: (m) => (m === 'db_sheet' ? {
                rows: [{ account: '/PLUGINS/Accounting/REGISTER/51', label: '51 Расчётные счета', level: 0, leaf: true, opening: { debit: 0, credit: 0 }, turnover: { debit: 100, credit: 0 }, closing: { debit: 100, credit: 0 } }],
                total: { opening: { debit: 0, credit: 0 }, turnover: { debit: 100, credit: 0 }, closing: { debit: 100, credit: 0 } },
                range: { start: '2026-02-01', end: '2026-10-05', days: ['2026-02-01', '2026-05-20', '2026-10-05'] },
                names: {},
            } : null),
        });
        h.from = '2021-01-01';
        h.to = '2021-12-31';
        h.packetsKey = '2021*';
        h._packetFiltered = true;
        await h.reload();
        assert.equal(h.packetsStart, '2026-02-01', 'нижняя граница пакета — первая реальная проводка');
        assert.equal(h.packetsEnd, '2026-10-05', 'верхняя граница пакета — последняя реальная проводка');
        assert.deepEqual(h.packetDays, ['2026-02-01', '2026-05-20', '2026-10-05'], 'список дат с данными передаётся в oda-packets');
        assert.equal(h.packetsKey, '*', 'несуществующий 2021 год автоматически сброшен на Все (*)');
        assert.equal(h.from, '');
        assert.equal(h.to, '');

        // Если выбран текущий период (например, 4 кв. 2026 г. или now), который идёт после первой проводки (to >= r.start),
        // период НЕ сбрасывается и передаётся в db_sheet для отображения входящего сальдо На начало!
        calls.length = 0;
        h.from = '2026-10-01';
        h.to = '2026-12-31';
        h.packetsKey = '2026-q4*';
        h._packetFiltered = true;
        await h.reload();
        assert.equal(h.from, '2026-10-01', 'период 4 кв. 2026 г. не сброшен');
        assert.equal(h.to, '2026-12-31');
        assert.equal(h.packetsKey, '2026-q4*');
        assert.equal(calls.length, 1, 'повторного сброса на Весь период нет');
        assert.deepEqual(calls[0].params, { from: '2026-10-01', to: '2026-12-31' });
    });

    it('Обороты, Анализ, стандартная вьюха объекта (form/object с allowTools: false) и вкладки в футере work-form', async () => {
        const objectMeta = (await import('../$server/$folder/$class/$data/handlers/pages/form/objects/object/$handler/class.js')).default;
        const objectView = objectMeta.component;
        const formSrc = fs.readFileSync(path.resolve(import.meta.dirname, '../$server/$folder/handlers/pages/form/$handler/class.js'), 'utf-8');

        // 1. Хендлер редактора объекта имеет allowTools: false и является стандартной вьюхой
        assert.equal(objectMeta.allowTools, false, 'у хендлера редактора объектов allowTools: false');
        assert.equal(objectView.isObjectView, true);
        assert.ok(objectView.template.includes('oda-editor-form'), 'стандартная вьюха объекта содержит oda-editor-form');
        assert.ok(formSrc.includes('allowTools === false'), 'work-form скрывает верхний тулбар при allowTools: false');

        // 2. В футере work-form сервисные кнопки берутся только от $focusedItem (#focusedTools), а не от $item (#mainTools), и справа есть вкладки formTabs
        assert.ok(!formSrc.includes('id="mainTools"'), 'сервисные кнопки от $item формы (#mainTools) убраны из футера');
        assert.ok(formSrc.includes('id="focusedTools"'), 'сервисные кнопки от $focusedItem (#focusedTools) в футере');
        assert.ok(formSrc.includes('class="form-tabs-bar"'), 'полоса вкладок formTabs справа на футере');
        assert.ok(formSrc.includes('openInForm('), 'переходы внутри формы открываются на вкладках внутри текущей work-form');

        // 3. На view "Обороты" выбор группировок сделан дропдауном в filter-strip, а последним полем добавлена кнопка-иконка проводки без текста
        assert.ok(!postings.template.includes('class="group-panel"'), 'боковая панель радиокнопок группировки убрана');
        assert.ok(postings.template.includes('title="Группировать"'), 'выбор группировок вынесен дропдауном');
        assert.ok(postings.template.includes('class="entry-icon-btn"'), 'кнопка проводки последним полем (только иконка без текста)');

        // 4. На view "Анализ" нет левой панели (.analysis-side), а в начале таблицы идут колонки по числу привязанных аналитических справочников (analysisSlots)
        assert.ok(!postings.template.includes('class="analysis-side"'), 'левая панель в Анализе убрана');
        assert.ok(!postings.template.includes('class="slot-card"'), 'устаревшие карточки слотов убраны');
        assert.ok(!postings.template.includes('class="analysis-toolbar"'), 'лишняя верхняя панель над таблицей Анализа убрана');
        assert.ok(postings.template.includes('~for="analysisSlots"'), 'колонки по числу привязанных аналитических справочников');

        const calls = [];
        const h = host(postings, calls, {
            fetch: (m) => {
                if (m === 'db_schema') {
                    return {
                        schema: {
                            family: 'account',
                            fields: [{ id: 'item', label: 'Материал', type: 'link', target: '/DATA/CATALOGS/ITEMS', analytic: true }],
                        },
                        slots: [{
                            id: 'item',
                            label: 'Материал',
                            target: '/DATA/CATALOGS/ITEMS',
                            fields: [
                                { id: 'item', spec: 'item', slotId: 'item', fieldId: 'name', label: 'Наименование', slotLabel: 'Материал', isObject: true, type: 'link', options: [{ value: 'i1', label: 'Сервер' }] },
                                { id: 'item.unit', spec: 'item.unit', slotId: 'item', fieldId: 'unit', label: 'Ед. изм.', slotLabel: 'Материал', isObject: false, type: 'string', options: [{ value: 'шт', label: 'шт' }] },
                            ],
                        }],
                    };
                }
                if (m === 'db_sheet')
                    return { rows: [], total: {}, names: {} };
                return null;
            },
        });
        await h.loadSlots();
        h.mode = 'analysis';
        assert.equal(h.analyticFeatures.length, 2);
        assert.deepEqual(h.analyticFeatures.map(f => f.label), ['Наименование', 'Ед. изм.']);
        await h.setFeatureValue(h.analyticFeatures[1], 'шт');
        let lastCall = calls.filter(c => c.method === 'db_sheet').at(-1);
        assert.equal(lastCall.params.subanalytics, JSON.stringify({ item: { unit: 'шт' } }));
        assert.equal(lastCall.params.by, JSON.stringify(['item']));
        await h.toggleSlot('item.unit', true);
        lastCall = calls.filter(c => c.method === 'db_sheet').at(-1);
        assert.equal(lastCall.params.by, JSON.stringify(['item', 'item.unit']));

        // 5. Отсутствие двойной загрузки при открытии представления с пакетировщиком и _initialNav
        const openCalls = [];
        const hOpen = host(postings, openCalls, {
            self: { _initialNav: { mode: 'turnovers', from: '2026-01-01', to: '2026-12-31', packetsKey: '2026*' } },
            fetch: (m) => {
                if (m === 'db_schema')
                    return { schema: { family: 'account', fields: [] }, slots: [] };
                if (m === 'db_scope')
                    return { all: true, units: [] };
                if (m === 'db_turnovers')
                    return {
                        account: '/DATA/REGISTER/70', label: '70', groupBy: 'quarter',
                        opening: { debit: 0, credit: 0 }, groups: [], closing: { debit: 0, credit: 0 }, total: 0, items: [],
                        range: { start: '2014-01-01', end: '2026-04-15', days: ['2014-01-09', '2026-04-15'] },
                        names: {},
                    };
                return null;
            },
        });
        await hOpen.attached();
        await hOpen.onPackets({ detail: { value: { selected: { name: '2026' }, period: { start: '2026-01-01', end: '2026-12-31' } } } });
        assert.equal(openCalls.filter(c => c.method === 'db_turnovers').length, 1, 'представление с пакетировщиком при открытии загружается ровно 1 раз');
    });

    it('$handler Счетов (turnovers, analysis, postings) объявлены как сервисные представления с порядком 1..3', async () => {
        const turnoversMeta = (await import('../PLUGINS/Accounting/REGISTER/$register/$folder/$class/$data/$register/$account/handlers/pages/form/turnovers/$handler/class.js')).default;
        const analysisMeta = (await import('../PLUGINS/Accounting/REGISTER/$register/$folder/$class/$data/$register/$account/handlers/pages/form/analysis/$handler/class.js')).default;
        const postingsMeta = (await import('../PLUGINS/Accounting/REGISTER/$register/$folder/$class/$data/$register/$account/handlers/pages/form/postings/$handler/class.js')).default;
        const turnoversView = turnoversMeta.component;
        const analysisView = analysisMeta.component;

        assert.equal(turnoversMeta.label, 'Обороты');
        assert.equal(turnoversMeta.service, true);
        assert.equal(turnoversMeta.order, 1);
        assert.equal(turnoversView.mode, 'turnovers');

        assert.equal(analysisMeta.label, 'Анализ');
        assert.equal(analysisMeta.service, true);
        assert.equal(analysisMeta.order, 2);
        assert.equal(analysisView.mode, 'analysis');

        assert.equal(postingsMeta.label, 'Проводки');
        assert.equal(postingsMeta.service, true);
        assert.equal(postingsMeta.order, 3);
    });

    it('фильтрация списка VIEW (handlers //form) строго соответствует роли (BOSS / USER на $role / без прав)', async () => {
        await import('../sources/reactor.js');
        const { $server } = await import('../sources/server/server.js');
        const { createDemoWorkRoot } = await import('./helpers/demo-org.js');
        const prevWork = globalThis.WORK;
        const prevCwd = process.cwd();
        const tmpRoot = createDemoWorkRoot(['Маслоторг']);
        process.chdir(tmpRoot);
        globalThis.WORK = new $server();
        try {
            const reg = await WORK.get_item('/PROJECTS/Маслоторг/Accounting/REGISTER');
            const acc = await WORK.get_item('/PROJECTS/Маслоторг/Accounting/REGISTER/19');
            const sales = await WORK.get_item('/PROJECTS/Маслоторг/sales');

            const viewsOf = async (item, role) => {
                const root = await item.handlers({ path: '//form', role });
                return (root?.items || [])
                    .filter(i => i.type === '$handler' && i.usable !== false && !i.hidden)
                    .sort((a, b) => (a.order ?? 99) - (b.order ?? 99))
                    .map(i => i.id);
            };

            assert.deepEqual(await viewsOf(reg, 'BOSS'), ['system', 'search', 'journal', 'sheet'], 'Журнал проводок: у BOSS базовые виды первыми (Система, Поиск), затем отчёты');
            assert.deepEqual(await viewsOf(reg, 'MEMBER'), ['search', 'journal', 'sheet'], 'Журнал проводок: у не-BOSS Поиск и рабочие виды без Системы');

            assert.deepEqual(await viewsOf(acc, 'BOSS'), ['system', 'search', 'turnovers', 'analysis', 'postings'], 'Счёт: у BOSS базовые (Система, Поиск), затем Обороты, Анализ, Проводки');
            assert.deepEqual(await viewsOf(acc, 'MEMBER'), ['search', 'turnovers', 'analysis', 'postings'], 'Счёт: у не-BOSS Поиск, Обороты, Анализ, Проводки без Системы');

            const modNode = await WORK.get_item('/PLUGINS/Accounting');
            assert.deepEqual(await viewsOf(modNode, 'BOSS'), ['system', 'search'], 'Модуль: у BOSS Система и Поиск (с Файлами внутри)');
            assert.deepEqual(await viewsOf(modNode, 'MEMBER'), ['search'], 'Модуль: у не-BOSS Поиск, системные настройки скрыты');

            const accBossRoot = await acc.handlers({ path: '//form', role: 'BOSS' });
            const serviceIds = (accBossRoot?.items || [])
                .filter(i => i.service)
                .sort((a, b) => (a.order ?? 99) - (b.order ?? 99))
                .map(i => i.id);
            assert.deepEqual(serviceIds, ['turnovers', 'analysis', 'postings'], 'сервисные $handler счёта для подвала формы');

            assert.deepEqual(await viewsOf(sales, 'BOSS'), ['chat', 'system', 'search', 'calendar', 'email'], 'Роль ($role): у BOSS 5 представлений формы $structure (базовые первыми: Чат, Система, Поиск)');
            assert.deepEqual(await viewsOf(sales, 'USER'), ['chat', 'system', 'search', 'calendar', 'email'], 'Роль ($role): у назначенного USER доступны рабочие виды и Система (для управления ai/ и дочерними ролями)');

            const sysMeta = (await import('../$server/$folder/handlers/pages/form/system/$handler/class.js')).default;
            assert.equal(sysMeta.layout, 'sidebar', 'в представлении Система разделы расположены в левом боковом меню (layout: sidebar)');

            const pagesOf = async (item, role) => {
                const root = await item.handlers({ path: '/pages', role });
                return (root?.items || [])
                    .filter(i => i.type === '$handler' && i.usable !== false)
                    .map(i => i.id);
            };
            for (const r of ['BOSS', 'USER']) {
                const pIds = await pagesOf(sales, r);
                assert.ok(!pIds.includes('data'), `Устаревшая страница pages/data удалена (получено: ${pIds.join(', ')})`);
                assert.ok(pIds.includes('form') && pIds.includes('explorer'), `Доступны страницы form и explorer (получено: ${pIds.join(', ')})`);
            }
            const salesSys = await sales.handlers({ path: '//form/system', role: 'BOSS' });
            const salesSysIds = (salesSys?.items || []).map(i => i.id);
            assert.ok(salesSysIds.includes('structure'), 'в Системе есть единая вкладка Структура (structure)');
            assert.ok(salesSysIds.includes('actions'), 'в Системе есть вкладка Действия (actions) при наличии доступных действий');
        }
        finally {
            globalThis.WORK = prevWork;
            process.chdir(prevCwd);
            const { closeIndexDb } = await import('../sources/host/index-db.js');
            closeIndexDb();
            try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* занято на Windows */ }
        }
    });

    it('ускорение form/objects: пустой days[] из db_schema не делает 2 лишних db_query в loadRange, а _reloadSeq отсекает устаревший ответ', async () => {
        const calls = [];
        const h = host(objects, calls, {
            fetch: (m) => {
                if (m === 'db_schema')
                    return { ...SCHEMA('operation'), days: [] };
                return null;
            },
        });
        await h.attached();
        assert.equal(calls.filter(c => c.method === 'db_query').length, 0, 'при пришедшем days:[] в db_schema лишние запросы границ не шлются');
        assert.match(h.packetsStart, /^\d{4}-\d{2}-\d{2}$/);
        assert.equal(h.packetsStart, h.packetsEnd);
    });

    it('form/object: onLayoutChanged игнорирует bubbling layout-changed вложенных компонентов и читает detail.value.dirty', async () => {
        const objectMeta = (await import('../$server/$folder/$class/$data/handlers/pages/form/objects/object/$handler/class.js')).default;
        const vm = {
            _layoutDirty: false,
            _dirtyTick: 0,
            notified: 0,
            _notifyForm() { this.notified++; },
        };
        objectMeta.component.onLayoutChanged.call(vm, { detail: { value: { headers: [[1, 2, 3]], tracks: '150px' } } });
        assert.equal(vm._layoutDirty, false, 'событие вложенного компонента (его свойство layout) не взводит dirty');
        assert.equal(vm._dirtyTick, 0, 'чужое событие не перерисовывает форму');
        assert.equal(vm.notified, 0);
        objectMeta.component.onLayoutChanged.call(vm, { detail: { value: { dirty: true } } });
        assert.equal(vm._layoutDirty, true, 'событие самой формы с dirty=true взводит dirty');
        assert.equal(vm._dirtyTick, 1);
        assert.equal(vm.notified, 1);
        objectMeta.component.onLayoutChanged.call(vm, { detail: { value: { dirty: false } } });
        assert.equal(vm._layoutDirty, false, 'событие самой формы с dirty=false снимает dirty');
        assert.equal(vm._dirtyTick, 2);
    });

    it('системность UI: allowSave по активному виду, верхняя кнопка Save, незастревающие кнопки внизу, кликабельные ссылки, контекстное меню объекта и вкладки проводника', async () => {
        const objectsMeta = (await import('../$server/$folder/$class/$data/handlers/pages/form/objects/$handler/class.js')).default;
        const objectMeta = (await import('../$server/$folder/$class/$data/handlers/pages/form/objects/object/$handler/class.js')).default;
        const structExplorer = (await import('../$server/$folder/$class/$structure/handlers/pages/explorer/$handler/class.js')).default.component;
        const baseExplorer = (await import('../$server/$folder/lib/explorer/explorer.js')).default;
        const formSrc = fs.readFileSync(path.resolve(import.meta.dirname, '../$server/$folder/handlers/pages/form/$handler/class.js'), 'utf-8');

        assert.equal(objectsMeta.allowSave, false, 'у табличного представления Объекты (form/objects) allowSave: false');
        assert.equal(objectMeta.allowSave, true, 'у представления Объект (form/object) allowSave: true');
        assert.ok(!formSrc.includes('onObjectSave()'), 'дублирующая кнопка Save внизу формы объекта убрана (живёт сверху в шапке)');
        assert.ok(formSrc.includes('.save-btn-wrap[hidden]') && formSrc.includes('display: none !important'), 'кнопка Save скрыта из потока (display: none), когда редактировать нельзя');
        assert.ok(formSrc.includes('~show="allowSave"') && formSrc.includes(':disabled="saving || !allowSave || !isViewChanged"') && formSrc.includes(':success-invert="isViewChanged && !saveError"'), 'кнопка Save видна при allowSave всегда (disabled без изменений), активируется при изменениях и снова гаснет после сохранения');
        assert.ok(!formSrc.includes('visibility: hidden'), 'в шапке формы нет скрытой через visibility заглушки кнопки Save');
        assert.ok(formSrc.includes('cur === vc') && formSrc.includes('cur = cur.activeControl'), 'syncFromView игнорирует фоновые вызовы от неактивных вкладок (проверка по цепочке activeControl)');
        assert.ok(formSrc.includes('<item-node-explorer no-flex :deep="headerCrumbDeep" :$item="headerPoint" @node-tap="onHeaderNodeTap($event)"></item-node-explorer>'), 'шапка формы привязана к headerPoint и шлёт клик по крошке в главное дерево (onHeaderNodeTap); глубина крошек динамическая (headerCrumbDeep)');
        assert.ok(formSrc.includes('get headerCrumbDeep()') && formSrc.includes("path.includes('/history/')"), 'исторический/датированный файл в шапке — крошки свёрнуты (headerCrumbDeep=0)');
        assert.ok(!formSrc.includes('isTaskForm'), 'в универсальном work-form нет ветвлений по конкретным формам/расширениям');
        assert.ok(formSrc.includes('allowSearch: false') && formSrc.includes('showSize: false') && formSrc.includes('hideRoots: 1'), 'дерево классов формы (#formClassTree): без поиска, без размеров файлов и с всегда раскрытым корнем (hideRoots: 1)');
        assert.ok(!formSrc.includes('syncTreeToPath'), 'выбор класса внутри формы не меняет фокус главного навигационного дерева (автосинхронизация главного дерева удалена)');
        const nodeSrc = fs.readFileSync(path.resolve(import.meta.dirname, '../$server/$folder/lib/node/node.js'), 'utf-8');
        assert.ok(nodeSrc.includes('!($item instanceof CORE.$class)'), 'в дереве у классов не отображается размер папки/файла (.size), только objectCount');
        assert.deepEqual(objects.getFocusedServices(), [], 'в табличном представлении form/objects кнопки объекта внизу не застревают');

        // Проводник: корень сервера виден администратору (hideTops: 0), вкладки Организации и Модули убраны из левой панели,
        // внизу есть панель закладок открытых форм (bookmarksBar) с сохранением в localStorage и раскрытием дерева (revealPath)
        assert.equal(baseExplorer.hideTops, 0, 'корневой элемент сервера WORK виден администратору в дереве');
        const prevWorkUid = globalThis.WORK.uid;
        globalThis.WORK.uid = 'U_BOSS';
        let availSections = [];
        try {
            availSections = await Object.getOwnPropertyDescriptor(structExplorer, 'available').get.call({
                $item: {
                    type: '$server',
                    items: Promise.resolve([
                        { id: 'PROJECTS', type: '$domain' },
                        { id: 'USERS', type: '$user' },
                        { id: 'NODES', type: '$node' },
                        { id: 'MODULES', type: '$domain' },
                        { id: 'SYSTEM', type: '$folder' },
                    ]),
                },
            });
        }
        finally {
            globalThis.WORK.uid = prevWorkUid;
        }
        assert.deepEqual(availSections.map(s => s.id), ['PROJECTS', 'USERS', 'NODES', 'MODULES'], 'слева автоматически добавляются все доступные разделы-классы $server в порядке дерева без SYSTEM');
        assert.ok(baseExplorer.template.includes('id="bookmarksBar"'), 'внизу проводника есть панель закладок открытых форм (#bookmarksBar)');
        assert.equal(typeof baseExplorer._saveBookmarksState, 'function', 'закладки открытых форм сохраняются в localStorage');
        assert.equal(typeof baseExplorer._restoreBookmarksState, 'function', 'закладки открытых форм восстанавливаются при входе');
        assert.equal(typeof baseExplorer.revealInTree, 'function', 'явный переход к узлу в дереве доступен через explorer.revealInTree');
        const loadPageSrc = String(baseExplorer.load_page || '');
        assert.ok(!loadPageSrc.includes('syncTreeToPath') && !loadPageSrc.includes('revealInTree'), 'открытие формы и переключение вкладок (load_page) больше не ищет узел в главном дереве');
        const treeSrc = fs.readFileSync(path.resolve(import.meta.dirname, '../$server/$folder/lib/tree/tree.js'), 'utf-8');
        assert.ok(treeSrc.includes('async revealPath('), 'item-tree поддерживает revealPath для раскрытия цепочки предков и фокусировки');

        // Кликабельные ссылки и контекстное меню строки объекта
        const openedTabs = [];
        let shownMenu = null;
        globalThis.WORK.get_item = async p => ({ path: p, short: p });
        globalThis.WORK.showMenu = async (params) => { shownMenu = params; };
        try {
            const calls = [];
            const h = host(objects, calls, {
                self: {
                    $form: {
                        openInForm: async (t, nav) => openedTabs.push({ path: t.path, nav }),
                    },
                },
                fetch: (m) => {
                    if (m === 'db_schema')
                        return SCHEMA('operation');
                    if (m === 'db_query')
                        return { items: [{ id: 'op1', time: '2026-10-25', status: 'draft', body: { name: 'Акт № 54', client: 'c1' } }], names: { c1: 'ИП Трушин' } };
                    return null;
                },
            });
            await h.loadSchema();
            await h.reload();

            const clientCol = h.tableMetadata.find(c => c.id === 'client');
            assert.equal(clientCol?.isLinkCol, true, 'колонка Link помечена isLinkCol для рендера синей гиперссылкой');
            const timeCol = h.tableMetadata.find(c => c.id === 'time');
            assert.equal(timeCol?.isDateCol, true, 'колонка Дата помечена isDateCol для календарного фильтра');

            await h.onCellLinkClick({ detail: { row: h.tableRows[0], column: { field: clientCol } } });
            assert.equal(openedTabs.length, 1, 'клик по синей ссылке открывает связанный объект во вкладке');
            assert.equal(openedTabs[0].path, '/DATA/CATALOGS/C');
            assert.equal(openedTabs[0].nav.view, 'objects/object');
            assert.equal(openedTabs[0].nav.id, 'c1');

            await h.onRowContextMenu({ detail: { row: h.tableRows[0], originalEvent: {} } });
            assert.ok(shownMenu, 'правый клик на строке объекта открывает контекстное меню объекта');
            assert.equal(shownMenu.TITLE.label, 'объект: Акт № 54');
            assert.equal(shownMenu.mode, 'tools');
            assert.deepEqual(shownMenu.customTools.map(t => t.id), ['create', 'copy', 'open', 'delete']);
        }
        finally {
            delete globalThis.WORK.get_item;
            delete globalThis.WORK.showMenu;
        }

        // Единый системный контрол дерева выбора класса (class-picker.js) используется и в objects.js («+ Новый»), и в prompt-bar.js («Создать операцию»)
        const { buildClassTree, resolveDataRootPath, formatNewObjectLabel } = await import('../$server/$folder/lib/class-picker/class-picker.js');
        const promptBarSrc = fs.readFileSync(path.resolve(import.meta.dirname, '../$server/$folder/lib/prompt-bar/prompt-bar.js'), 'utf-8');
        assert.ok(promptBarSrc.includes('pickClassFromTree'), 'prompt-bar использует единый pickClassFromTree (item-class-picker)');
        assert.ok(promptBarSrc.includes("title: 'Создать операцию'"), 'при создании операции из чата заголовок окна — «Создать операцию»');

        assert.equal(resolveDataRootPath('/PROJECTS/Деловая сфера/PLUGINS/Accounting/OPERATIONS/Платёжное поручение'), '/PROJECTS/Деловая сфера/PLUGINS/Accounting/OPERATIONS');
        assert.equal(resolveDataRootPath('/PROJECTS/Маслоторг/PLUGINS/Accounting/OPERATIONS/Реализация/Покупателю'), '/PROJECTS/Маслоторг/PLUGINS/Accounting/OPERATIONS');
        assert.equal(resolveDataRootPath('/PROJECTS/Деловая сфера/PLUGINS/Accounting/CATALOGS/Субъекты'), '/PROJECTS/Деловая сфера/PLUGINS/Accounting/CATALOGS');
        assert.equal(formatNewObjectLabel('Платёжное поручение'), 'Новое платёжное поручение');
        assert.equal(formatNewObjectLabel('Доверенность'), 'Новая доверенность');
        assert.equal(formatNewObjectLabel('Авансовый отчёт'), 'Новый авансовый отчёт');

        const opTree = buildClassTree({
            classes: [
                { path: '/PROJECTS/Маслоторг/PLUGINS/Accounting/OPERATIONS/Реализация/Покупателю', label: 'Покупателю', count: 7 },
                { path: '/PROJECTS/Маслоторг/PLUGINS/Accounting/OPERATIONS/Реализация/Возврат от покупателя', label: 'Возврат от покупателя', count: 1 },
                { path: '/PROJECTS/Маслоторг/PLUGINS/Accounting/OPERATIONS/Платежи/Покупателю', label: 'Покупателю', count: 3 },
            ],
            defaultIcon: 'carbon:task-complete',
            defaultType: '$operation',
        });
        assert.equal(opTree.length, 2, 'операции сгруппированы в дерево по веткам внутри OPERATIONS');
        assert.equal(opTree[0].label, 'Платежи');
        assert.equal(opTree[0].leaf, false);
        assert.equal(opTree[0].children[0].label, 'Покупателю');
        assert.equal(opTree[1].label, 'Реализация');
        assert.equal(opTree[1].leaf, false);
        assert.deepEqual(opTree[1].children.map(c => c.label), ['Возврат от покупателя', 'Покупателю']);

        // Проверка активности Save на новом объекте и динамического изменения заголовка вкладки по мере редактирования
        const objectView = (await import('../$server/$folder/$class/$data/handlers/pages/form/objects/object/$handler/class.js')).default.component;
        let lastTabLabel = '';
        const objHost = host(objectView, [], {
            self: {
                $form: {
                    updateActiveTabLabel: (lbl) => { lastTabLabel = lbl; },
                },
            },
            fetch: (m) => {
                if (m === 'db_schema') {
                    return {
                        schema: {
                            cid: '/PROJECTS/Деловая сфера/PLUGINS/Accounting/OPERATIONS/Платёжное поручение',
                            path: '/PROJECTS/Деловая сфера/PLUGINS/Accounting/OPERATIONS/Платёжное поручение',
                            label: 'Платёжное поручение',
                            title: 'Платёжное поручение',
                            type: '$operation',
                            family: 'operation',
                            leaf: true,
                            fields: [
                                { id: 'num', label: 'Номер', type: 'string' },
                                { id: 'recipient', label: 'Получатель', type: 'link', targetPath: '/PROJECTS/Деловая сфера/PLUGINS/Accounting/CATALOGS/Субъекты' },
                                { id: 'sum', label: 'Сумма', type: 'money' },
                            ],
                        },
                    };
                }
                return null;
            },
        });
        await objHost.loadSchema();
        await objHost.initFromNav({ create: true });
        assert.equal(objHost.isChanged, true, 'на форме нового объекта сразу активна кнопка Save');
        assert.equal(objHost.documentTitle, 'Новое платёжное поручение', 'начальный заголовок вкладки нового объекта');

        objHost.editing.num = '34';
        objHost.editing.time = '2060-03-22';
        objHost.editing.recipient = '1.SUBJ';
        objHost.onFormInput({ detail: { value: { id: 'recipient', value: '1.SUBJ', label: 'Пенсионный фонд' } } });
        assert.equal(objHost.documentTitle, 'Платёжное поручение №34 от 22.03.2060 - Пенсионный фонд');
        assert.equal(lastTabLabel, 'Платёжное поручение №34 от 22.03.2060 - Пенсионный фонд');

        // Синхронизация периода пакетировщика между представлениями одной формы (Оборотка → Анализ счёта)
        const fakeForm = {
            formPeriod: null,
            setFormPeriod(p) {
                this.formPeriod = { ...p };
            },
        };
        const sheetCalls = [];
        const sheetHost = host(sheet, sheetCalls, {
            self: { $form: fakeForm },
            fetch: (m) => (m === 'db_sheet' ? {
                rows: [{ account: '/PLUGINS/Accounting/REGISTER/62', label: '62 Покупатели', level: 0, leaf: true, hasAnalytics: true, opening: { debit: 0, credit: 0 }, turnover: { debit: 500, credit: 0 }, closing: { debit: 500, credit: 0 } }],
                total: { opening: { debit: 0, credit: 0 }, turnover: { debit: 500, credit: 0 }, closing: { debit: 500, credit: 0 } },
                range: { start: '2024-01-10', end: '2026-10-20', days: ['2024-01-10', '2025-05-15', '2026-10-20'] },
                names: {},
            } : null),
        });
        await sheetHost.attached();
        await sheetHost.onPackets({
            detail: {
                value: {
                    selected: { name: '2025', mask: '2025*' },
                    period: { start: '2025-01-01', end: '2025-12-31' },
                    value: '2025*',
                },
            },
        });
        assert.equal(sheetHost.packetsKey, '2025*');
        assert.deepEqual(fakeForm.formPeriod, { packetsKey: '2025*', from: '2025-01-01', to: '2025-12-31' });

        const analysisCalls = [];
        const analysisHost = host(postings, analysisCalls, {
            self: { mode: 'analysis', $form: fakeForm },
            fetch: (m) => {
                if (m === 'db_schema')
                    return { schema: { family: 'account', fields: [{ id: 'counterparty', label: 'Контрагент', type: 'link', target: '/PLUGINS/Accounting/CATALOGS/Субъекты', analytic: true }] }, slots: [] };
                if (m === 'db_sheet')
                    return {
                        rows: [],
                        total: { opening: { debit: 0, credit: 0 }, turnover: { debit: 0, credit: 0 }, closing: { debit: 0, credit: 0 } },
                        range: { start: '2024-01-10', end: '2026-10-20', days: ['2024-01-10', '2026-10-20'] },
                        names: {},
                    };
                return null;
            },
        });
        await analysisHost.attached();
        assert.equal(analysisHost.packetsKey, '2025*', 'открытый в той же форме Анализ счёта унаследовал выбранный год 2025* из Оборотки');
        assert.equal(analysisHost.from, '2025-01-01');
        assert.equal(analysisHost.to, '2025-12-31');
        const sheetReq = analysisCalls.find(c => c.method === 'db_sheet');
        assert.equal(sheetReq?.params?.from, '2025-01-01', 'запрос db_sheet в Анализе сразу ушёл за выбранный период 2025 г.');
        assert.equal(sheetReq?.params?.to, '2025-12-31');

        // Сохранение и восстановление состояния тогла показа дерева классов в форме для каждого корневого класса
        assert.ok(formSrc.includes('_classTreeStorageKey('), 'work-form формирует ключ сохранения дерева классов по корневому классу');
        assert.ok(formSrc.includes('_loadSavedClassTreeClosed('), 'work-form восстанавливает состояние дерева классов из localStorage');
        assert.ok(formSrc.includes('_saveClassTreeClosed('), 'work-form сохраняет состояние дерева классов в localStorage при переключении');

        // Архитектура файлового хранилища: артефакты задач .task сохраняются в папку задачи (.<id>.task/), без ролевых подпапок и $work
        const commonSrc = fs.readFileSync(path.resolve(import.meta.dirname, '../sources/modules/agent/tools/work/common.js'), 'utf-8');
        assert.ok(commonSrc.includes('function isTaskArtifactTarget('), 'writeFile определяет рабочие артефакты задачи и направляет их в ctx.task.storage_folder');
        const panelSrc = fs.readFileSync(path.resolve(import.meta.dirname, '../$server/$folder/$file/$task/handlers/pages/form/file/$handler/ui/panel.js'), 'utf-8');
        assert.ok(panelSrc.includes("typeof this.$item?.save_file === 'function'"), 'вложения, прикреплённые в диалоге задачи, сохраняются в папку самой задачи .task');

        // 1. Строчный стиль полей «Заголовок: Значение» в oda-editor-form-field без fieldset
        const editorFormSrc = fs.readFileSync(path.resolve(import.meta.dirname, '../oda/components/layouts/editor-form/editor-form.js'), 'utf-8');
        assert.ok(!editorFormSrc.includes('<fieldset'), 'в oda-editor-form-field убрана обёртка <fieldset>');
        assert.ok(editorFormSrc.includes('class="field-row"'), 'строчные поля оформлены в строку .field-row (Заголовок: Значение)');
        assert.ok(editorFormSrc.includes('class="field-block"'), 'табличные и структурные поля оформлены блоком .field-block с заголовком над таблицей');

        // 2. Автонумератор операций с обнулением по году (nextOperationNumber / db_next_number) и порядок полей [Дата, Номер, ...реквизиты, Комментарий, ...Таблицы]
        const numCalls = [];
        const numHost = host(objectView, numCalls, {
            fetch: (m, p) => {
                if (m === 'db_schema') {
                    return {
                        schema: {
                            cid: '/PLUGINS/Accounting/OPERATIONS/Реализация/Покупателю',
                            path: '/PLUGINS/Accounting/OPERATIONS/Реализация/Покупателю',
                            label: 'Покупателю',
                            family: 'operation',
                            type: '$operation',
                            leaf: true,
                            numerator: { enabled: true, field: 'doc_number', reset: 'year', pad: 0, prefix: '' },
                            fields: [
                                { id: 'comment', label: 'Комментарий', type: 'text' },
                                { id: 'client', label: 'Покупатель', type: 'link', target: '/PLUGINS/Accounting/CATALOGS/Клиенты', required: true },
                                { id: 'doc_number', label: 'Номер документа', type: 'string' },
                                { id: 'lines', label: 'Товары', type: 'table', fields: [{ id: 'item', label: 'Номенклатура', type: 'link', target: '/PLUGINS/Accounting/CATALOGS/Номенклатура' }] },
                            ],
                        },
                    };
                }
                if (m === 'db_next_number') {
                    const yr = String(p?.time || '').slice(0, 4);
                    return { number: yr === '2025' ? '15' : '1', field: 'doc_number', reset: 'year' };
                }
                return null;
            },
        });
        await numHost.loadSchema();
        assert.deepEqual(
            numHost.schema.FIELDS.map(f => f.id),
            ['time', 'doc_number', 'client', 'comment', 'lines'],
            'в форме операции Дата и Номер стоят первыми на одной строке, Комментарий — после реквизитов, Таблица — внизу'
        );
        await numHost.initFromNav({ create: true, initialData: { time: '2025-05-20' } });
        assert.equal(numHost.editing.doc_number, '15', 'при создании операции автоматически подставлен следующий номер за 2025 год');
        // При смене даты на новый 2026 год номер автоматически обнуляется (пересчитывается на 1)
        numHost.editing.time = '2026-01-10';
        numHost.onFormInput({ detail: { value: { id: 'time', value: '2026-01-10' } } });
        await new Promise(r => setTimeout(r, 10));
        assert.equal(numHost.editing.doc_number, '1', 'при смене года в дате операции нумератор обнулился с началом нового года');

        // 3. Модальный подбор одного или нескольких объектов при нажатии «+ Новый» в табличном поле (oda-table-input)
        const tableInputSrc = fs.readFileSync(path.resolve(import.meta.dirname, '../oda/components/inputs/table-input/table-input.js'), 'utf-8');
        assert.ok(tableInputSrc.includes('openCatalogPickerDialog'), 'oda-table-input вызывает модальное окно подбора объектов при нажатии + Новый');
        const pickerDef = defs.find(d => d.is === 'oda-table-link-picker');
        assert.ok(pickerDef, 'модальный компонент подбора oda-table-link-picker зарегистрирован');
        const buildRows = globalThis.__workCatalogPicker?.buildTableRowsFromPicked;
        assert.equal(typeof buildRows, 'function');
        const cols = [
            { id: 'item', label: 'Номенклатура', type: 'link', catalog: '/PLUGINS/Accounting/CATALOGS/Номенклатура' },
            { id: 'unit', label: 'Единица', type: 'string' },
            { id: 'qty', label: 'Количество', type: 'number' },
            { id: 'price', label: 'Цена', type: 'number' },
        ];
        const createdRows = buildRows(cols, cols[0], [
            { id: 'i1', name: 'Масло 10W-40', body: { base_unit: 'канистра', price: 3200 } },
            { id: 'i2', name: 'Масло 5W-30', body: { base_unit: 'бочка', price: 45000 } },
        ]);
        assert.equal(createdRows.length, 2, 'множественный подбор в модальном окне сразу создаёт 2 строки в таблице');
        assert.deepEqual(createdRows[0], { item: 'i1', unit: 'канистра', price: 3200 });
        assert.deepEqual(createdRows[1], { item: 'i2', unit: 'бочка', price: 45000 });

        // 4. Иерархическая раскладка и защита от наезда полей (LayoutTreeModel, block-row horizontal, единый отступ слева --form-label-width, выключенный draggable вне designMode и изоляция по layerId)
        const layoutDesignerSrc = fs.readFileSync(path.resolve(import.meta.dirname, '../oda/components/layouts/layout-designer/layout-designer.js'), 'utf-8');
        assert.ok(editorFormSrc.includes('export function fieldSizingStyle('), 'fieldSizingStyle сохранён для совместимости');
        assert.ok(editorFormSrc.includes('LayoutTreeModel'), 'oda-editor-form использует иерархическую модель LayoutTreeModel');
        assert.ok(editorFormSrc.includes("'block-row': !isVerticalBlock") && editorFormSrc.includes('horizontal: !isVerticalBlock'), 'горизонтальные блоки используют horizontal с flex-wrap');
        assert.ok(editorFormSrc.includes('class="children-box"'), 'структурные поля используют собственный групповой контейнер');
        assert.ok(layoutDesignerSrc.includes('n.layerId === target?.layerId'), 'перемещение полей разрешено только внутри своего слоя (layerId)');
        assert.ok(editorFormSrc.includes('--form-label-width'), 'поля у левого края выравниваются по единой ширине колонки подписей без лесенки');
        assert.ok(editorFormSrc.includes("return this.designMode ? 'true' : 'false'"), 'draggable выключен вне режима дизайна');

        // 5. Проведённая операция на форме объекта — только для чтения (isReadonly: true), а отмена проводки возвращает редактирование
        numHost.editing = { id: 'op_reg', status: 'registered', version: 2, time: '2026-01-10', doc_number: '1' };
        numHost.binderParents = [{ id: 'inv_1', title: 'Счёт №10 от 09.01.2026', date: '2026-01-09', sum: 50000 }];
        numHost.binderChildren = [];
        assert.equal(numHost.isReadonly, true, 'проведённая операция открыта в режиме только для чтения');
        assert.equal(numHost.canSave, false, 'проведённая операция не редактируется напрямую без отмены проводки');
        assert.equal(numHost.canCancel, true, 'у проведённой операции доступна отмена проводки');

        // 6. Сервисы в подвале операции (Проведен, Подшивка, Печать) и кликабельные ссылки в режиме readonly
        const services = numHost.getFocusedServices();
        assert.deepEqual(services.map(s => s.id), ['cancel', 'binder', 'print'], 'в подвале операции отображаются сервисы Проведен, Подшивка и Печать');
        assert.equal(services.find(s => s.id === 'binder')?.label, 'Подшивка (1)');
        assert.equal(services.find(s => s.id === 'print')?.label, 'Печать');
        assert.ok(defs.some(d => d.is === 'oda-doc-binder'), 'модальный компонент подшивки oda-doc-binder зарегистрирован');
        assert.ok(defs.some(d => d.is === 'oda-print-dialog'), 'модальный компонент печати и настройки шаблона oda-print-dialog зарегистрирован');

        const linkInputDef = defs.find(d => d.is === 'oda-link-input');
        assert.ok(linkInputDef, 'oda-link-input зарегистрирован');
        const linkInst = Object.create(linkInputDef);
        linkInst.readonly = true;
        linkInst.disabled = false;
        linkInst.resolved = 'subj_1';
        linkInst.value = 'subj_1';
        linkInst.text = 'Скоморохов Д.С.';
        linkInst.field = { id: 'recipient', type: 'Link', catalog: '/PROJECTS/Бизнес Интер Софт/PLUGINS/Accounting/CATALOGS/Субъекты' };
        assert.equal(linkInst.inputDisabled, false, 'при наличии разрешённой ссылки в режиме readonly инпут не заблокирован, чтобы принимать клик');
        assert.equal(linkInst.locked, true, 'в режиме readonly поле заперто от ввода текста');
        let openedLinkNav = null;
        linkInst.domHost = {
            localName: 'work-form',
            async openInForm(target, nav) {
                openedLinkNav = { path: target.path, nav };
            },
        };
        const prevGetItem = WORK.get_item;
        WORK.get_item = async p => ({ path: p });
        try {
            await linkInst.openLinkedObject();
            assert.deepEqual(openedLinkNav, {
                path: '/PROJECTS/Бизнес Интер Софт/PLUGINS/Accounting/CATALOGS/Субъекты',
                nav: { view: 'objects/object', id: 'subj_1', label: 'Скоморохов Д.С.' },
            }, 'клик по ссылке в режиме readonly открывает карточку связанного объекта во вкладке формы');
        }
        finally {
            WORK.get_item = prevGetItem;
        }

        numHost.editing = { id: 'op_reg', status: 'cancelled', version: 3, time: '2026-01-10', doc_number: '1' };
        assert.equal(numHost.isReadonly, false, 'после отмены проводки операция снова доступна для редактирования');
        assert.equal(numHost.canSave, true, 'после отмены проводки операцию можно редактировать и сохранять');
        assert.equal(numHost.canRegister, true, 'после отмены проводки операцию можно снова провести');
    });
});
