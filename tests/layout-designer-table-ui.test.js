import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');

function installDomGlobals() {
    if (!globalThis.EventTarget) {
        globalThis.EventTarget = class {};
    }
    if (!globalThis.localStorage) {
        const store = new Map();
        globalThis.localStorage = {
            getItem: k => (store.has(k) ? store.get(k) : null),
            setItem: (k, v) => store.set(k, String(v)),
            removeItem: k => store.delete(k),
            clear: () => store.clear(),
        };
    }
    if (!globalThis.ODA) {
        const defs = [];
        globalThis.ODA = (def) => { defs.push(def); return def; };
        globalThis.ODA.defs = defs;
    }
}

describe('Иерархический дизайнер раскладки, навигация таблицы и правки UI', () => {
    it('LayoutTreeModel строит дерево из STATIC_LAYOUT, сохраняет actions+states и подхватывает новые поля METADATA', async () => {
        installDomGlobals();
        const { LayoutTreeModel, LAYOUT_STORAGE_PREFIX } = await import('../oda/components/layouts/layout-designer/layout-designer.js');
        const key = 'test:project-req';
        localStorage.removeItem(LAYOUT_STORAGE_PREFIX + key);

        const fields = [
            { id: 'label', label: 'Название', type: 'String', required: true },
            { id: 'full_name', label: 'Полное наименование', type: 'String' },
            { id: 'inn', label: 'ИНН', type: 'String' },
            { id: 'kpp', label: 'КПП', type: 'String' },
            { id: 'bank_accounts', label: 'Расчётные счета', type: 'Table' },
        ];
        const defaultLayout = [
            { id: 'label', kind: 'field', span: 5 },
            { id: 'full_name', kind: 'field', span: 7 },
            { id: 'inn', kind: 'field', span: 6 },
            { id: 'kpp', kind: 'field', span: 6 },
            { id: 'bank_accounts', kind: 'field', span: 12 },
        ];

        const m1 = new LayoutTreeModel({ fields, defaultLayout, layoutKey: key });
        assert.equal(m1.root.items[0].itemType, 'block', 'первая строка label+full_name упакована в горизонтальный блок');
        assert.deepEqual(m1.root.items[0].items.map(i => i.name), ['label', 'full_name']);

        // Перетаскиваем kpp на верхнюю границу label (top) -> вертикальный подблок [kpp, label] внутри строки
        const kppNode = m1.root.findNode('kpp');
        const labelNode = m1.root.findNode('label');
        const createdBlock = m1.addBlock({ target: labelNode, items: [kppNode], align: 'top' });
        assert.ok(createdBlock);
        assert.equal(createdBlock.align, 'top');
        assert.deepEqual(createdBlock.items.map(i => i.name), ['kpp', 'label']);

        // Группируем createdBlock + full_name во вложенную группу и добавляем вкладки
        const grp = m1.group([createdBlock, m1.root.findNode('full_name')], 'Реквизиты шапки');
        assert.equal(grp.itemType, 'group');
        assert.equal(grp.label, 'Реквизиты шапки');
        const subTab = m1.addTab(grp, 'Дополнительно');
        assert.equal(subTab.itemType, 'tab');

        // Переименовываем и скрываем необязательное поле через states
        const inn = m1.root.findNode('inn');
        inn.label = 'ИНН организации';
        inn.hidden = true;
        // Обязательное поле label нельзя скрыть
        m1.root.findNode('label').hidden = true;
        assert.equal(m1.root.findNode('label').hidden, false);

        // Проверяем восстановление на новой схеме с добавленным полем `ogrn`
        const fieldsV2 = [
            ...fields,
            { id: 'ogrn', label: 'ОГРН', type: 'String' },
        ];
        const m2 = new LayoutTreeModel({ fields: fieldsV2, defaultLayout, layoutKey: key });
        assert.ok(m2.root.findNode('ogrn'), 'новое поле METADATA автоматически подхватилось поверх сохранённых actions');
        assert.equal(m2.root.findNode('inn').label, 'ИНН организации');
        assert.equal(m2.root.findNode('inn').hidden, true);
        const restoredGrp = m2.root.items.find(i => i.itemType === 'group');
        assert.ok(restoredGrp, 'группа восстановилась из последовательности actions');
        assert.equal(restoredGrp.items[0].itemType, 'tabs', 'вложенные вкладки восстановились');

        // Проверяем getHiddenNodes (список скрытых элементов для контекстного меню «Показать скрытые»)
        assert.deepEqual(m2.getHiddenNodes().map(n => n.name), ['inn']);

        m2.reset();
        assert.equal(m2.root.findNode('inn').hidden, false);
        localStorage.removeItem(LAYOUT_STORAGE_PREFIX + key);
    });

    it('METADATA.STATIC базового $class и $project не содержат служебных color и disabled', async () => {
        const baseClass = (await import('../$server/$folder/$class/class.js')).default;
        const baseIds = (baseClass.METADATA?.STATIC || []).map(f => f.id);
        assert.deepEqual(baseIds, ['label']);

        const projClass = (await import('../$server/$folder/$class/$structure/$project/class.js')).default;
        const layoutIds = (projClass.METADATA?.STATIC_LAYOUT || []).map(f => f.id);
        assert.equal(layoutIds.includes('color'), false);
        assert.equal(layoutIds.includes('disabled'), false);
    });

    it('Контракты UI: круглая Save с visibility, светлый фокус таблицы, фильтр 10px, кнопки block-input, flex-редактор и Tab-навигация', async () => {
        const formSrc = fs.readFileSync(path.join(ROOT, '$server/$folder/handlers/pages/form/$handler/class.js'), 'utf-8');
        assert.ok(formSrc.includes('.save-btn-wrap[data-save-hidden]'), 'место кнопки Save всегда зарезервировано в шапке');
        assert.ok(formSrc.includes('visibility: hidden;'), 'кнопка Save скрывается через visibility: hidden без скачка панели');
        assert.ok(formSrc.includes('class="save-btn"') && formSrc.includes('border-radius: 50%') && formSrc.includes('padding: 4px;'), 'кнопка Save круглая с padding: 4px');

        const stylesSrc = fs.readFileSync(path.join(ROOT, 'oda/tools/styles/styles.js'), 'utf-8');
        assert.ok(stylesSrc.includes('--selected-color: var(--content-color);') && stylesSrc.includes('--selected-filter: none;'), 'токены --selected адаптивны для светлой и тёмной темы без затемнения');

        const editorSrc = fs.readFileSync(path.join(ROOT, 'oda/components/layouts/editor-form/editor-form.js'), 'utf-8');
        assert.equal(editorSrc.includes('designer-side'), false, 'боковые панели структуры и свойств убраны из редактора');
        assert.equal(editorSrc.includes('designer-toolbar'), false, 'верхний тулбар дизайнера убран из редактора');
        assert.ok(editorSrc.includes('openDesignMenu(') && editorSrc.includes('node-selected'), 'настройки контейнеров работают через контекстное меню и .node-selected');

        const rowSrc = fs.readFileSync(path.join(ROOT, 'oda/components/table/row.js'), 'utf-8');
        assert.equal(rowSrc.includes('--selected-background'), false, 'тёмный --selected-background убран из oda-table-row');
        assert.ok(rowSrc.includes('--row-surface: var(--accent-soft)') && rowSrc.includes('--row-color: var(--content-color)'), 'фокусная строка имеет мягкий фон и контрастный цвет текста');

        const headerSrc = fs.readFileSync(path.join(ROOT, 'oda/components/table/column-header.js'), 'utf-8');
        assert.ok(headerSrc.includes(':icon-size="10"'), 'иконка фильтра в шапке таблицы уменьшена в 2 раза до 10px');

        const blockSrc = fs.readFileSync(path.join(ROOT, 'oda/components/inputs/block/block.js'), 'utf-8');
        assert.ok(blockSrc.includes('border: 1px solid var(--border-color)') && blockSrc.includes('icon-size="18"'), 'кнопки управления в oda-block-input оформлены кнопками с рамкой и иконкой 18px');

        const reqSrc = fs.readFileSync(path.join(ROOT, '$server/$folder/$class/handlers/pages/form/system/requisites/$handler/class.js'), 'utf-8');
        assert.equal(reqSrc.includes('max-width: 980px'), false, 'в форме реквизитов снято ограничение ширины 980px');
        assert.ok(reqSrc.includes('class="req-scroll vertical flex"'), 'контейнер формы использует flex-классы');

        const tableInputSrc = fs.readFileSync(path.join(ROOT, 'oda/components/inputs/table-input/table-input.js'), 'utf-8');
        assert.equal(tableInputSrc.includes('max-height: 320px'), false, 'у oda-table-input снят потолок 320px для flex-растяжения');

        const tableSrc = fs.readFileSync(path.join(ROOT, 'oda/components/table/table.js'), 'utf-8');
        assert.ok(tableSrc.includes('navigateCell(fromCell, step = 1)'), 'oda-table реализует navigateCell');
        const cellSrc = fs.readFileSync(path.join(ROOT, 'oda/components/table/cell.js'), 'utf-8');
        assert.ok(cellSrc.includes('get isEditable()') && cellSrc.includes('focusControl(') && cellSrc.includes("e.key === 'Tab'"), 'oda-table-cell поддерживает isEditable, focusControl и Tab-навигацию');
        assert.ok(cellSrc.includes("e.key === 'Enter'") && cellSrc.includes('this.table.focusedRow = raw(this.row.data)'), 'oda-table-cell синхронизирует focusedRow при фокусировке и поддерживает Enter');

        // Извлекаем логику navigateCell и проверяем проход по редактируемым ячейкам и перенос между строками
        const fnMatch = tableSrc.match(/navigateCell\(fromCell,\s*step\s*=\s*1\)\s*\{[\s\S]*?return Boolean\(target\?\.focusControl\?\.\(true\)\);\s*\}/);
        assert.ok(fnMatch, 'тело navigateCell извлекается для unit-проверки');
        const navigateCell = new Function('fromCell', 'step = 1', fnMatch[0].replace(/^navigateCell\([^)]*\)\s*\{/, '').slice(0, -1));

        const focusedCalls = [];
        const makeCell = (editable, id) => ({
            id,
            isEditable: editable,
            focusControl(sel) { focusedCalls.push({ id, sel }); return true; },
        });
        const r1c1 = makeCell(true, 'r1c1');
        const r1c2 = makeCell(false, 'r1c2-ro');
        const r1c3 = makeCell(true, 'r1c3');
        const r2c1 = makeCell(true, 'r2c1');
        const r2c2 = makeCell(true, 'r2c2');
        const mockRows = [
            { row: { isGroup: false }, shadowRoot: { querySelectorAll: () => [r1c1, r1c2, r1c3] } },
            { row: { isGroup: true }, shadowRoot: { querySelectorAll: () => [makeCell(true, 'grp')] } },
            { row: { isGroup: false }, shadowRoot: { querySelectorAll: () => [r2c1, r2c2] } },
        ];
        const mockTable = {
            shadowRoot: { querySelectorAll: () => mockRows },
            navigateCell,
        };
        assert.equal(mockTable.navigateCell(r1c1, 1), true);
        assert.equal(focusedCalls.at(-1).id, 'r1c3', 'Tab пропускает readonly ячейку');
        assert.equal(mockTable.navigateCell(r1c3, 1), true);
        assert.equal(focusedCalls.at(-1).id, 'r2c1', 'Tab с конца первой строки переходит на первую доступную ячейку второй строки');
        assert.equal(mockTable.navigateCell(r2c1, -1), true);
        assert.equal(focusedCalls.at(-1).id, 'r1c3', 'Shift+Tab с начала второй строки возвращается на последнюю доступную ячейку первой');
        assert.equal(mockTable.navigateCell(r2c2, 1), false, 'на последней редактируемой ячейке таблицы Tab уходит наружу');
    });
});
