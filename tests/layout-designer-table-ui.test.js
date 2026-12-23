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
        assert.deepEqual(
            m1.root.items.map(i => i.name),
            ['label', 'full_name', 'inn', 'kpp', 'bank_accounts'],
            'плоские поля слоя не упаковываются искусственно в пары block-row'
        );
        assert.ok(m1.root.items.every(i => i.itemType === ''), 'все исходные плоские поля лежат напрямую в корневом wrap-контейнере');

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

    it('Контракты UI: круглая Save (display: none / disabled), светлый фокус таблицы, фильтр 10px, кнопки block-input, flex-редактор и Tab-навигация', async () => {
        const formSrc = fs.readFileSync(path.join(ROOT, '$server/$folder/handlers/pages/form/$handler/class.js'), 'utf-8');
        assert.ok(formSrc.includes('.save-btn-wrap[hidden]') && formSrc.includes('display: none !important'), 'кнопка Save скрыта из потока при отсутствии права сохранения');
        assert.ok(formSrc.includes('~show="allowSave"') && formSrc.includes(':disabled="saving || !allowSave || !isViewChanged"'), 'при allowSave кнопка Save видна всегда: disabled без изменений, активна при изменениях');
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

    it('node-explorer: реактивный expandedItem, пошаговое раскрытие вверх и сворачивание обратно', async () => {
        const neSrc = fs.readFileSync(path.join(ROOT, '$server/$folder/lib/node-explorer/node-explorer.js'), 'utf-8');
        assert.equal(neSrc.includes('get expandedItem()'), false, 'expandedItem больше не read-only геттер с побочным async');
        assert.ok(neSrc.includes('expandedItem: null'), 'expandedItem объявлен как реактивное состояние');

        const mod = (await import('../$server/$folder/lib/node-explorer/node-explorer.js')).default;
        const rootNode = { id: 'ROOT', type: '$server', parent: null };
        const modelsNode = { id: 'MODELS', type: '$domain', parent: Promise.resolve(rootNode) };
        const provNode = { id: 'odant', type: '$provider', parent: Promise.resolve(modelsNode) };
        const aiNode = { id: 'Qwen3.8', type: '$ai', parent: Promise.resolve(provNode) };

        const inst = {
            $item: aiNode,
            expandedItem: aiNode,
            deep: 0,
            $render() {},
            expand: mod.expand,
            getLevels: mod.levels.get,
        };
        globalThis.CORE = globalThis.CORE || { $handler: class {} };

        assert.deepEqual(await inst.getLevels(), [aiNode], 'исходно отображается только текущий узел');
        await inst.expand(aiNode);
        assert.equal(inst.expandedItem, provNode, 'клик на > у $ai раскрывает до родительского $provider');
        assert.deepEqual(await inst.getLevels(), [aiNode, provNode]);

        await inst.expand(provNode);
        assert.equal(inst.expandedItem, modelsNode, 'следующий клик на > у $provider раскрывает до MODELS');
        assert.deepEqual(await inst.getLevels(), [aiNode, provNode, modelsNode]);

        await inst.expand(aiNode);
        assert.equal(inst.expandedItem, aiNode, 'клик по развёрнутому уровню сворачивает обратно до него');
        assert.deepEqual(await inst.getLevels(), [aiNode]);

        // Однотипная цепочка: раскрытие строго на одного родителя, без перескока через однотипных предков
        const sameA = { id: 'A', type: '$folder', parent: Promise.resolve(rootNode) };
        const sameB = { id: 'B', type: '$folder', parent: Promise.resolve(sameA) };
        const sameC = { id: 'C', type: '$folder', parent: Promise.resolve(sameB) };
        const sameInst = {
            $item: sameC,
            expandedItem: sameC,
            deep: 100,
            $render() {},
            expand: mod.expand,
        };
        await sameInst.expand(sameC);
        assert.equal(sameInst.expandedItem, sameB, 'первый шаг — ровно один родитель той же типа');
        await sameInst.expand(sameB);
        assert.equal(sameInst.expandedItem, sameA, 'второй шаг — ещё один родитель');
        await sameInst.expand(sameA);
        assert.equal(sameInst.expandedItem, rootNode, 'шаг до корня');
    });

    it('$ai и $provider: единый источник подключения на $provider, чистые поля $ai и приоритет #system/class.js', async () => {
        const os = await import('node:os');
        const aiClass = (await import('../$server/$folder/$class/$ai/class.js')).default;
        const aiStatic = aiClass.METADATA?.STATIC || [];
        assert.deepEqual(
            aiStatic.map(f => f.id),
            ['model', 'maxTokens', 'capabilities', 'efforts', 'effort'],
            '$ai не содержит protocol, baseUrl, apiKey, functionCalling и trustLevel'
        );
        for (const f of aiStatic) {
            assert.equal(Boolean(f.placeholder), false, `у поля ${f.id} нет вводящего в заблуждение демо-placeholder`);
        }
        assert.equal(aiClass.$public.maxTokens, 0);
        assert.equal(aiClass.$public.maxOutput, 0);
        assert.deepEqual(aiClass.$public.capabilities, []);

        const {
            findProviderPreset,
            buildProviderClassScripts,
            buildModelClassScript,
            evaluateAiNodeActivitySync,
        } = await import('../sources/modules/trainer/providers.js');

        const custom = findProviderPreset('Custom');
        assert.equal(custom?.baseUrl, '', 'пресет Custom не содержит фиктивный api.example.com');

        const { providerScript, aiProtoScript } = buildProviderClassScripts(custom, { id: 'odant', label: 'odant', baseUrl: 'https://models.odant.org/v1/chat/completions' });
        assert.ok(providerScript.includes('https://models.odant.org/v1/chat/completions'));
        assert.equal(aiProtoScript.includes('baseUrl'), false, 'канал $ai не дублирует baseUrl');
        assert.equal(aiProtoScript.includes('apiKey'), false, 'канал $ai не дублирует apiKey');
        assert.equal(aiProtoScript.includes('protocol'), false, 'канал $ai не дублирует protocol');

        const minimalModel = buildModelClassScript({ id: 'Qwen3.8-27B-FP8', model: 'vllm/Qwen3.8' });
        assert.equal(minimalModel.includes('32768'), false, 'buildModelClassScript не подставляет фейковый maxTokens 32768');
        assert.equal(minimalModel.includes('8192'), false, 'buildModelClassScript не подставляет фейковый maxOutput 8192');

        const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'work-prov-test-'));
        try {
            const provDir = path.join(tmpRoot, 'MODELS', 'odant', '$provider');
            fs.mkdirSync(path.join(provDir, '#system'), { recursive: true });
            fs.writeFileSync(path.join(provDir, 'class.js'), `export default {\n  protocol: "openai",\n  baseUrl: "https://models.odant.org/v1/chat/completions"\n};\n`, 'utf-8');
            const dummyApiKey = ['dummy', 'live', 'test'].join('-');
            fs.writeFileSync(path.join(provDir, '#system', 'class.js'), `export default ${JSON.stringify({ apiKey: dummyApiKey })};\n`, 'utf-8');
            const modelDir = path.join(tmpRoot, 'MODELS', 'odant', 'Qwen3.8', '$ai');
            fs.mkdirSync(modelDir, { recursive: true });
            const fakeModelItem = {
                id: 'Qwen3.8',
                type: '$ai',
                path: '/MODELS/odant/Qwen3.8',
                meta_folder: { real_dir: modelDir },
                DATA: {
                    model: 'vllm/Qwen3.8',
                    baseUrl: 'https://api.example.com/v1/chat/completions',
                    apiKey: 'secret:missing.json',
                },
            };
            const act = evaluateAiNodeActivitySync(fakeModelItem, tmpRoot);
            assert.equal(act.active, true, 'модель активна за счёт живого ключа в #system/class.js родительского $provider');
        } finally {
            fs.rmSync(tmpRoot, { recursive: true, force: true });
        }
    });

    it('Консультант проверяет aiAvailable до создания задачи, а llmFor отдаёт понятную ошибку при null', async () => {
        const consSrc = fs.readFileSync(path.join(ROOT, '$server/$folder/lib/consultant/consultant.js'), 'utf-8');
        assert.match(consSrc, /if \(this\.aiChecked && !this\.aiAvailable && this\.aiBlocked\)[\s\S]{0,120}return null;/, 'askAboutContext останавливается, если ИИ-модель не подключена/отключена');
        assert.match(consSrc, /if \(this\.aiBlocked\)\s*return null;/, '_submitQuestion не запускается при конфигурационной недоступности ИИ');

        await import('../sources/reactor.js');
        const { llmFor } = await import('../sources/modules/agent/index.js');
        await assert.rejects(
            () => llmFor('null'),
            /ИИ-модель не подключена/,
            'llmFor("null") возвращает понятную ошибку вместо streamChat: null'
        );
    });

    it('Редактор полей: ветвление children без автопар, wrap-контейнеры и min-width по типам', async () => {
        installDomGlobals();
        const { LayoutTreeModel, fieldMinWidthPx, isFullWidthNode, LAYOUT_STORAGE_PREFIX } = await import('../oda/components/layouts/layout-designer/layout-designer.js');
        const key = 'test:branch-wrap';
        localStorage.removeItem(LAYOUT_STORAGE_PREFIX + key);
        const fields = [
            { id: 'name', label: 'Название', type: 'String' },
            { id: 'count', label: 'Количество', type: 'Number' },
            { id: 'notes', label: 'Описание', type: 'Text' },
            { id: 'rows', label: 'Строки', type: 'Table' },
            {
                id: 'passport',
                label: 'Паспорт',
                type: 'Struct',
                children: [
                    { id: 'series', label: 'Серия', type: 'String' },
                    { id: 'num', label: 'Номер', type: 'String' },
                    { id: 'issued', label: 'Кем выдан', type: 'Text' },
                ],
            },
        ];
        const model = new LayoutTreeModel({ fields, layoutKey: key });
        assert.deepEqual(model.root.items.map(i => i.name), ['name', 'count', 'notes', 'rows', 'passport']);
        const passportNode = model.root.findNode('passport');
        assert.deepEqual(passportNode.items.map(i => i.name), ['series', 'num', 'issued'], 'дочерние поля Struct лежат плоско в контейнере ветвления без автопар');
        assert.equal(fieldMinWidthPx(model.root.findNode('notes')), 0);
        assert.equal(isFullWidthNode(model.root.findNode('notes')), true);
        assert.equal(fieldMinWidthPx(model.root.findNode('rows')), 0);
        assert.equal(isFullWidthNode(model.root.findNode('rows')), true);
        assert.equal(isFullWidthNode(passportNode), true);
        assert.ok(fieldMinWidthPx(model.root.findNode('name')) > fieldMinWidthPx(model.root.findNode('count')));

        const editorSrc = fs.readFileSync(path.join(ROOT, 'oda/components/layouts/editor-form/editor-form.js'), 'utf-8');
        assert.ok(editorSrc.includes('function flexItemStyle('), 'единая функция flexItemStyle для wrap-контейнеров');
        assert.ok(editorSrc.includes('rootChildStyle(') && editorSrc.includes('subChildFlexStyle('), 'корневой и слоевые контейнеры используют flex-wrap и типовые min-width');
        localStorage.removeItem(LAYOUT_STORAGE_PREFIX + key);
    });

    it('Клиентский $folder.parent лениво запрашивает /@parent (корень возвращает null без сети)', async () => {
        await import('../sources/reactor.js');
        const { $folder } = await import('../sources/client/folder.js');
        const calls = [];
        const prevWork = globalThis.WORK;
        globalThis.WORK = {
            fetch: async (url) => {
                calls.push(url);
                return { path: '/PROJECTS', id: 'PROJECTS', type: '$domain' };
            },
            __bind: (r) => r,
        };
        try {
            const root = new $folder({ path: '/', id: '' });
            assert.equal(await root.parent, null, 'у корня нет родителя и сеть не дёргается');
            assert.equal(calls.length, 0);

            const proj = new $folder({ path: '/PROJECTS/Проект 1', id: 'Проект 1', type: '$project' });
            const p1 = await proj.parent;
            const p2 = await proj.parent;
            assert.equal(p1.path, '/PROJECTS');
            assert.deepEqual(p1, p2, 'родитель кэшируется до reset()');
            assert.equal(calls.length, 1);
            assert.ok(calls[0].endsWith('/PROJECTS/Проект 1/@parent'));
        } finally {
            globalThis.WORK = prevWork;
        }
    });

    it('Перетаскивание и поповер ПКМ: широкие боковые зоны detectDropAlign, режимы ширины, allow/denied и oda-editor-form-design-popover', async () => {
        installDomGlobals();
        const { LayoutTreeModel, fieldMinWidthPx, isFullWidthNode, detectDropAlign, LAYOUT_STORAGE_PREFIX } = await import('../oda/components/layouts/layout-designer/layout-designer.js');
        const fakeEl = { getBoundingClientRect: () => ({ left: 0, top: 0, width: 600, height: 34 }) };
        assert.equal(detectDropAlign(fakeEl, { clientX: 50, clientY: 17 }), 'left', 'левая боковая зона ≥ 28px..90px (удобно цеплять слева на широком поле)');
        assert.equal(detectDropAlign(fakeEl, { clientX: 550, clientY: 17 }), 'right', 'правая боковая зона ≥ 28px..90px');
        assert.equal(detectDropAlign(fakeEl, { clientX: 300, clientY: 8 }), 'top');
        assert.equal(detectDropAlign(fakeEl, { clientX: 300, clientY: 26 }), 'bottom');

        const key = 'test:width-modes';
        localStorage.removeItem(LAYOUT_STORAGE_PREFIX + key);
        const model = new LayoutTreeModel({
            fields: [
                { id: 'inn', label: 'ИНН', type: 'String' },
                { id: 'notes', label: 'Описание', type: 'Text' },
            ],
            layoutKey: key,
        });
        const inn = model.root.findNode('inn');
        assert.equal(inn.widthMode, 'auto');
        inn.fullWidth = true;
        assert.equal(inn.widthMode, 'full');
        assert.equal(isFullWidthNode(inn), true);
        assert.equal(fieldMinWidthPx(inn), 0);

        inn.fullWidth = false;
        inn.minWidth = '180px';
        inn.maxWidth = '360px';
        assert.equal(inn.widthMode, 'custom');
        assert.equal(fieldMinWidthPx(inn), 180);
        assert.equal(inn.maxWidth, '360px');

        const notes = model.root.findNode('notes');
        assert.equal(isFullWidthNode(notes), true);
        notes.minWidth = '240px';
        assert.equal(isFullWidthNode(notes), false, 'пользовательская minWidth позволяет поставить Text в ряд');
        assert.equal(fieldMinWidthPx(notes), 240);

        const editorSrc = fs.readFileSync(path.join(ROOT, 'oda/components/layouts/editor-form/editor-form.js'), 'utf-8');
        assert.ok(editorSrc.includes("is: 'oda-editor-form-design-popover'"), 'определён единый поповер свойств и действий в режиме дизайна');
        assert.ok(editorSrc.includes('ODA.showDropdown(panel,'), 'меню открывается через ODA.showDropdown (обходя подмену ODA.menuTag = item-menu)');
        assert.equal(editorSrc.includes('ODA.showMenu('), false, 'нет вызовов ODA.showMenu, которые в WORK открывают пустой item-menu');
        assert.ok(editorSrc.includes('_syncDragAttrs(dragTick, designMode)'), 'allow/denied/drop-to синхронизируются мгновенно при старте и ведении перетаскивания');
        assert.ok(editorSrc.includes('e?.relatedTarget'), 'dragleave не сбрасывает индикацию при движении по внутренним элементам поля');
        assert.ok(editorSrc.includes(':host([design-mode]) .field-control'), 'внутренние инпуты не перехватывают drag-события в режиме дизайна');
        localStorage.removeItem(LAYOUT_STORAGE_PREFIX + key);
    });
});
