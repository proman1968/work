import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { importWorkModule } from './helpers/work-import.js';
import classDef from '../$server/$folder/$class/class.js';
const handler = (await importWorkModule('$server/$folder/$class/handlers/pages/form/system/requisites/$handler/class.js')).default;

function makeVm(overrides = {}) {
    const compDef = handler.component;
    const vm = Object.create(null);
    for (const [k, desc] of Object.entries(Object.getOwnPropertyDescriptors(compDef))) {
        if (k === '$item') continue;
        Object.defineProperty(vm, k, desc);
    }
    vm.$form = { syncFromView() {} };
    vm.$subviewHost = { refreshHeader() {} };
    vm._dirty = false;
    vm._layoutDirty = false;
    vm._saving = false;
    vm.canEdit = true;
    vm.designMode = false;
    vm.fieldsMode = false;
    vm.schema = null;
    vm.editing = null;
    vm.metaModel = null;
    vm.metaTick = 0;
    vm.selectedUid = '';
    vm.inspector = null;
    vm.expandedNodes = { STATIC: true, FIELDS: true };
    vm.showHiddenFields = false;
    vm.mobileProps = false;
    vm.addDialog = null;
    return Object.assign(vm, overrides);
}

describe('requisites: режим «Поля», кнопки и сохранение метаданных', () => {
    it('allowUse всегда true; headerActions: «Дизайн» и «Поля», взаимоисключающие тогглы', async () => {
        assert.equal(await handler.allowUse(), true);
        const vm = makeVm({ schema: { FIELDS: [{ id: 'label' }] }, metaLoaded: true });
        let acts = vm.headerActions;
        assert.deepEqual(acts.map(a => a.label), ['Дизайн', 'Поля']);
        vm.designMode = true;
        acts = vm.headerActions;
        assert.deepEqual(acts.map(a => [a.id, a.label]), [['design', 'Готово']]);
        vm.designMode = false;
        vm.fieldsMode = true;
        acts = vm.headerActions;
        assert.deepEqual(acts.map(a => [a.id, a.label]), [['fields', 'Готово']]);
        assert.equal(vm.allowSave, true);
    });

    it('пустой класс: «Поля» доступны, обычный режим без schema', () => {
        const vm = makeVm({ schema: null, editing: null, metaLoaded: true });
        const acts = vm.headerActions;
        assert.deepEqual(acts.map(a => a.id), ['fields']);
        assert.equal(acts[0].label, 'Поля');
    });

    it('дерево режима «Поля»: ветки STATIC/FIELDS, группы унаследованных/собственных, выбор и инспектор', async () => {
        const state = {
            baseline: {
                STATIC: [{ id: 'наценка', label: 'Наценка', type: 'Number' }],
                FIELDS: [{ id: 'цена', label: 'Цена', type: 'Number' }],
            },
            own: { STATIC: [], FIELDS: [] },
            effective: {
                STATIC: [{ id: 'наценка', label: 'Наценка', type: 'Number' }],
                FIELDS: [{ id: 'цена', label: 'Цена', type: 'Number' }],
            },
        };
        const vm = makeVm();
        vm.$item = {
            path: '/DATA/PRICES',
            get body() { return Promise.resolve({ METADATA: { FIELDS: [{ id: 'цена' }] } }); },
            fetch: async (method) => method === 'metadata_state' ? state : null,
        };
        await vm._loadMetaState();
        assert.equal(vm.metaModel instanceof Object, true);
        const rows = vm.treeRows;
        assert.equal(rows[0].label, 'STATIC');
        assert.ok(rows.some(r => r.rowType === 'group' && r.label.startsWith('Унаследованные')));
        assert.ok(rows.some(r => r.rowType === 'group' && r.label.startsWith('Собственные')));
        const row = rows.find(r => r.rowType === 'field' && r.node.id === 'цена');
        vm.onTreeRowTap(row);
        assert.equal(vm.selectedUid, 'FIELDS/цена');
        assert.ok(vm.inspector);
        assert.equal(vm.inspector.$public.label.get(), 'Цена');
        assert.equal(vm.inspector.$public.id.$readonly(), true);
    });

    it('конфликт внешних изменений: несохранённая модель помечается, выбор «перечитать» отменяет сохранение', async () => {
        const state = {
            baseline: { STATIC: [], FIELDS: [{ id: 'цена', label: 'Цена', type: 'Number' }] },
            own: { STATIC: [], FIELDS: [] },
            effective: { STATIC: [], FIELDS: [{ id: 'цена', label: 'Цена', type: 'Number' }] },
        };
        let saved = false;
        const prevWork = globalThis.WORK;
        globalThis.WORK = { notify: () => {}, notifyError: () => {}, DEV_MODE: true };
        try {
            const vm = makeVm({ fieldsMode: true });
            vm.$item = {
                path: '/DATA/PRICES',
                get body() { return Promise.resolve({ METADATA: { FIELDS: [{ id: 'цена' }] } }); },
                fetch: async (m) => m === 'metadata_state' ? state : null,
                save: async () => { saved = true; return true; },
                increaseVersion() {},
                fire() {},
            };
            await vm._loadMetaState();
            vm.metaModel.setProperty('FIELDS/цена', 'expression', '@цена * 2');
            vm._handleExternalChanged();
            await new Promise(r => setTimeout(r, 140));
            assert.equal(vm.metaConflict, true, 'конфликт с внешним изменением class.js зафиксирован');
            vm._askMetaConflict = async () => 'reload';
            await vm.save();
            assert.equal(saved, false, 'при выборе «перечитать» сохранение не отправляет устаревшие данные');
            assert.equal(vm.metaConflict, false);
            assert.equal(vm.metaModel.isDirty(), false);
        }
        finally {
            globalThis.WORK = prevWork;
        }
    });

    it('сохранение: правки модели уходят в payload.METADATA.FIELDS/STATIC через item.save; синтаксическая ошибка блокирует', async () => {
        const state = {
            baseline: {
                STATIC: [{ id: 'наценка', label: 'Наценка', type: 'Number' }],
                FIELDS: [{ id: 'цена', label: 'Цена', type: 'Number' }],
            },
            own: { STATIC: [], FIELDS: [] },
            effective: {
                STATIC: [{ id: 'наценка', label: 'Наценка', type: 'Number' }],
                FIELDS: [{ id: 'цена', label: 'Цена', type: 'Number' }],
            },
        };
        let saved = null;
        const toasts = [];
        const prevWork = globalThis.WORK;
        globalThis.WORK = { notify: t => toasts.push(t), notifyError: t => toasts.push(t), DEV_MODE: true };
        try {
            const vm = makeVm({ fieldsMode: true });
            const bodyObj = { label: 'Цены', METADATA: { FIELDS: [{ id: 'цена', label: 'Цена', type: 'Number' }] }, метод() {} };
            vm.$item = {
                path: '/DATA/PRICES',
                DATA: {},
                get body() { return Promise.resolve(bodyObj); },
                async fetch(method) { return method === 'metadata_state' ? state : null; },
                async save(payload) { saved = payload; return true; },
                increaseVersion() {},
                fire() {},
            };
            await vm._loadMetaState();
            vm.metaModel.setProperty('FIELDS/цена', 'label', 'Цена продажи');
            assert.equal(vm.isDirty(), true);
            // синтаксическая ошибка expression блокирует сохранение
            vm.metaModel.setProperty('FIELDS/цена', 'expression', '@x * ');
            await assert.rejects(() => vm.save(), /Ошибка выражений/);
            assert.equal(saved, null);
            vm.metaModel.setProperty('FIELDS/цена', 'expression', '@цена * STATIC/@наценка');
            await vm.save();
            assert.ok(saved, 'save вызван');
            assert.equal(saved.METADATA.FIELDS.find(f => f.id === 'цена').label, 'Цена продажи');
            assert.equal(saved.METADATA.FIELDS.find(f => f.id === 'цена').expression, '@цена * STATIC/@наценка');
            assert.equal(saved.METADATA.FIELDS.find(f => f.id === 'наценка'), undefined);
            assert.equal(saved.METADATA.STATIC.find(f => f.id === 'наценка').label, 'Наценка');
            assert.equal(typeof saved.метод, 'function', 'методы class.js сохранены');
            assert.equal(vm.metaModel.isDirty(), false);
        }
        finally {
            globalThis.WORK = prevWork;
        }
    });
});

describe('requisites: исходное состояние не взводит Save', () => {
    const schema = {
        FIELDS: [
            { id: 'label', type: 'string' },
            { id: 'tags', type: 'string', multiple: true },
            { id: 'bank_accounts', type: 'table', fields: [{ id: 'bank', type: 'string' }] },
        ],
    };

    it('снимок канонизирует многозначные поля и пустую таблицу', () => {
        const vm = makeVm({ schema });
        const a = vm._snapOf({ label: 'X', tags: ['A', 'B'], bank_accounts: [] });
        const b = vm._snapOf({ label: 'X', tags: 'A, B' });
        assert.equal(a, b, 'массив/строка multiple и отсутствующая таблица дают одинаковый снимок');
    });

    it('onLayoutChanged игнорирует чужое bubbling-событие layout-changed и читает detail.value.dirty', () => {
        const vm = makeVm({ schema, editing: { label: 'X', tags: 'A, B', bank_accounts: [] } });
        vm._initialSnap = vm._snapOf(vm.editing);
        vm.onLayoutChanged({ detail: { value: { headers: [[1, 2, 3]] } } });
        assert.equal(vm._layoutDirty, false, 'событие от вложенного компонента (его свойство layout) не взводит dirty');
        assert.equal(vm.isDirty(), false, 'Save остаётся неактивен после открытия');
        vm.onLayoutChanged({ detail: { value: { dirty: true } } });
        assert.equal(vm._layoutDirty, true, 'событие самой формы с dirty=true взводит dirty');
        assert.equal(vm.isDirty(), true);
        vm.onLayoutChanged({ detail: { value: { dirty: false } } });
        assert.equal(vm._layoutDirty, false, 'событие самой формы с dirty=false снимает dirty');
    });

    it('onFormInput сверяет снимок: начальное заполнение не dirty, правка и возврат значения работают', () => {
        const vm = makeVm({ schema, editing: { label: 'X', tags: ['A', 'B'], bank_accounts: [] } });
        vm._initialSnap = vm._snapOf(vm.editing);
        vm.onFormInput();
        assert.equal(vm._dirty, false, 'служебное событие без отличий от снимка не активирует Save');
        vm.editing.label = 'Y';
        vm.onFormInput();
        assert.equal(vm._dirty, true, 'реальное изменение активирует Save');
        assert.equal(vm.isDirty(), true);
        vm.editing.label = 'X';
        vm.onFormInput();
        assert.equal(vm._dirty, false, 'возврат к исходному значению гасит Save');
        assert.equal(vm.isDirty(), false);
    });
});

describe('requisites: браузерная загрузка обработчика', () => {
    it('field-designer импортируется абсолютным путём /~/lib/..., доступным по HTTP', () => {
        const src = fs.readFileSync(
            new URL('../$server/$folder/$class/handlers/pages/form/system/requisites/$handler/class.js', import.meta.url),
            'utf-8',
        );
        assert.ok(src.includes("from '/~/lib/field-designer/field-schema.js'"));
        assert.ok(src.includes("from '/~/lib/field-designer/field-inspector.js'"));
        assert.ok(!src.includes('../../../../../../../lib/field-designer/'));
    });
});

describe('$class.metadata_state: собственный и базовый слои', () => {
    it('возвращает effective/own/baseline (FIELDS/STATIC) по файлам класса', async () => {
        const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'work-meta-state-'));
        try {
            const dir = path.join(tmp, '$catalog');
            await fsp.mkdir(dir, { recursive: true });
            await fsp.writeFile(path.join(dir, 'class.js'), `export default {
                label: 'Цены',
                наценка: 0.2,
                METADATA: { FIELDS: [{ id: 'цена', label: 'Цена', expression: '@x' }], STATIC: [{ id: 'наценка', label: 'Наценка', type: 'Number' }] },
            };\n`, 'utf-8');
            const fake = {
                real_dir: tmp,
                type: '$catalog',
                path: '/DATA/PRICES',
                DATA: {},
                constructor: {
                    importScript(raw) {
                        const src = String(raw).replace(/^export\s+default\s+/, '').replace(/;\s*$/, '');
                        return Promise.resolve(new Function(`"use strict"; return (${src});`)());
                    },
                },
                import: async () => ({
                    METADATA: {
                        FIELDS: [{ id: 'цена', label: 'Цена', expression: '@x' }],
                        STATIC: [{ id: 'наценка', label: 'Наценка', type: 'Number' }],
                    },
                }),
                get_item: async () => [],
                loadMergedBaseline: async () => ({
                    METADATA: {
                        FIELDS: [{ id: 'базовое', label: 'Базовое' }],
                        STATIC: [{ id: 'база_стат', label: 'База', type: 'String' }],
                    },
                }),
            };
            const res = await classDef.metadata_state.call(fake);
            assert.deepEqual(res.effective.FIELDS.map(f => f.id), ['цена']);
            assert.deepEqual(res.own.FIELDS.map(f => f.id), ['цена']);
            assert.deepEqual(res.baseline.FIELDS.map(f => f.id), ['базовое']);
            assert.deepEqual(res.own.STATIC.map(f => f.id), ['наценка']);
            assert.deepEqual(res.baseline.STATIC.map(f => f.id), ['база_стат']);
        }
        finally {
            await fsp.rm(tmp, { recursive: true, force: true }).catch(() => {});
        }
    });
});
