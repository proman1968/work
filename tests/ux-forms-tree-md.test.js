import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf-8');

describe('UX: дерево, node-explorer, кнопка Save и редактор Markdown', () => {
    it('главное дерево не синхронизируется при load_page, а revealInTree явно выбирает секцию и узел', async () => {
        const prevODA = globalThis.ODA;
        globalThis.ODA = globalThis.ODA || (() => {});
        let explorer;
        try {
            explorer = (await import('../$server/$folder/lib/explorer/explorer.js')).default;
        }
        finally {
            if (prevODA === undefined)
                delete globalThis.ODA;
            else
                globalThis.ODA = prevODA;
        }
        const loadSrc = String(explorer.load_page || '');
        assert.ok(!loadSrc.includes('syncTreeToPath') && !loadSrc.includes('revealInTree'), 'load_page не дёргает главное дерево');

        const shown = [];
        const selected = [];
        const baseTree = {
            $item: { short: '/' },
            hidden: false,
            revealPath: async (p) => { shown.push(['base', p]); },
        };
        const projectsTree = {
            $item: { short: '/PROJECTS' },
            hidden: true,
            revealPath: async (p) => { shown.push(['projects', p]); },
        };
        const trees = [projectsTree, baseTree];
        const drawer = {
            closed: true,
            selectControl(fn) {
                const ctrl = trees.find(fn) || null;
                selected.push(ctrl);
                for (const t of trees)
                    t.hidden = t !== ctrl;
                return ctrl;
            },
        };
        const host = {
            visibleMode: 'main',
            left_drawer: drawer,
            $: () => null,
            $$: (sel) => (sel === 'item-tree' ? trees : []),
            _resolveDataRootPath: () => '',
            revealInTree: explorer.revealInTree,
        };

        await host.revealInTree('/PROJECTS/Org');
        assert.equal(selected.at(-1), projectsTree, 'выбрана секция с корнем /PROJECTS');
        assert.equal(drawer.closed, false, 'левая панель раскрывается');
        assert.deepEqual(shown.at(-1), ['projects', '/PROJECTS/Org'], 'раскрывается узел в дереве секции');

        await host.revealInTree('/docs/faq.md');
        assert.equal(selected.at(-1), baseTree, 'для корневых файлов выбрана секция WORK (базовое дерево)');
        assert.deepEqual(shown.at(-1), ['base', '/docs/faq.md']);

        await host.revealInTree('/');
        assert.equal(selected.at(-1), baseTree, 'корень WORK раскрывается в базовом дереве');
        assert.deepEqual(shown.at(-1), ['base', '/']);
    });

    it('node-explorer: клик по узлу (включая раскрытых предков) шлёт node-tap, узлы компактны и одной высоты', async () => {
        const ne = (await import('../$server/$folder/lib/node-explorer/node-explorer.js')).default;
        assert.ok(ne.template.includes('compact') && ne.template.includes('is-explorer'), 'item-node в node-explorer компактный');
        assert.ok(ne.template.includes('@tap="onNodeTap($for.item)"'), 'клик по строке узла обрабатывается onNodeTap');
        assert.ok(ne.template.includes('@tap.stop="expand($for.item)"'), 'шеврон по-прежнему раскрывает цепочку предков');

        const fired = [];
        const inst = {
            allowFocus: true,
            focusedItem: null,
            setFocus: ne.setFocus,
            onNodeTap: ne.onNodeTap,
            fire: (name, value) => fired.push([name, value]),
        };
        const item = { id: 'docs', short: '/docs' };
        inst.onNodeTap(item);
        assert.equal(inst.focusedItem, item);
        assert.deepEqual(fired, [['node-tap', item]]);
    });

    it('work-form: клик по крошке вызывает explorer.revealInTree с путём узла', async () => {
        const wfSrc = read('$server/$folder/handlers/pages/form/$handler/class.js');
        assert.ok(wfSrc.includes('onHeaderNodeTap(e)'), 'обработчик клика по node-explorer в шапке');
        assert.ok(wfSrc.includes('@node-tap="onHeaderNodeTap($event)"'), 'шапка слушает node-tap от item-node-explorer');
        assert.ok(wfSrc.includes("explorer?.revealInTree?.(path)"), 'вызов явного перехода к узлу главного дерева');
        assert.ok(wfSrc.includes("stateKey || item?.short || item?.path"), 'путь узла берётся из _stateKey/short/path');
    });

    it('$file: кастомный fileControl имеет приоритет над текстовым Ace-редактором и делегирует save/allowSave/isChanged', async () => {
        const fileSrc = read('$server/$folder/$file/handlers/pages/form/file/$handler/class.js')
            .replace(/^import\s+.*$/m, '')
            .replace(/export\s+default\s+/, 'return ');
        const fileMeta = new Function(fileSrc)();
        const comp = fileMeta.component;
        assert.ok(comp.template.includes('~if="useTextViewer"'), 'текстовый Ace-редактор только когда нет кастомного fileControl');
        assert.ok(comp.template.includes('~if="!useTextViewer"') && comp.template.includes('~is="fileControl"'), 'кастомный fileControl рендерится вместо Ace');
        assert.ok(comp.template.includes('@mode-change="_onViewerChanged"'), 'смена режима просмотр/редактирование обновляет шапку');

        const control = {
            allowSave: true,
            canEdit: true,
            isChanged: true,
            isDirty: () => true,
            body: '# Исходник',
            save: () => 'saved',
        };
        const mdInst = Object.create(comp);
        mdInst.fileControl = 'oda-md-viewer';
        mdInst.$item = { DATA: { isTextFile: true }, isChanged: false };
        mdInst.$ = (sel) => (sel === 'oda-md-viewer' ? control : null);
        assert.equal(mdInst.hasCustomControl, true);
        assert.equal(mdInst.useTextViewer, false, 'для .md не должен рендериться текстовый Ace-редактор');
        assert.equal(mdInst.viewerControl, control);
        assert.equal(mdInst.allowSave, true);
        assert.equal(mdInst.isChanged, true);
        assert.equal(mdInst.isDirty(), true);
        assert.equal(mdInst.body, '# Исходник');
        assert.equal(mdInst.save(), 'saved');

        const textInst = Object.create(comp);
        textInst.fileControl = comp.fileControl;
        textInst.$item = { DATA: { isTextFile: true }, isChanged: false };
        const textViewer = { allowSave: true, canEdit: true, isChanged: false, isDirty: () => false, body: 'txt' };
        textInst.$ = (sel) => (sel === 'oda-text-file-viewer' ? textViewer : null);
        assert.equal(textInst.useTextViewer, true, 'обычный текстовый файл остаётся в Ace-редакторе');
        assert.equal(textInst.allowSave, true);

        const binInst = Object.create(comp);
        binInst.fileControl = comp.fileControl;
        binInst.$item = { DATA: { isTextFile: false }, isChanged: false };
        binInst.$ = () => null;
        assert.equal(binInst.useTextViewer, false);
        assert.equal(binInst.allowSave, false, 'без редактора Save недоступен');
    });

    it('$md: просмотр по умолчанию, кнопка «Редактировать/Просмотр» в top-panel, общее состояние файла и raw-сохранение', async () => {
        const mdSrc = read('$server/$folder/$file/$md/handlers/pages/form/file/$handler/class.js');
        const stateSrc = read('$server/$folder/lib/text-file-state.js');
        assert.ok(mdSrc.includes("is: 'oda-md-viewer'"));
        assert.ok(mdSrc.includes("fileControl: 'oda-md-viewer'"), 'md использует собственный fileControl');
        assert.ok(!mdSrc.includes('allowSave: true'), 'md не объявляет allowSave жёстко — право берётся из can_write/редактора');
        assert.ok(mdSrc.includes('applyTextFileState(mdViewer)'), '$md использует общее состояние текстового файла без дублирования');
        assert.ok(!mdSrc.includes('async _readText(') && !mdSrc.includes('async _askConflict(') && !mdSrc.includes('async save('), 'в $md нет копии механизма text-file-viewer');
        assert.ok(mdSrc.includes('mountToolbarSlots(formHost)'), 'кнопка режима монтируется в штатный top-panel формы');
        assert.ok(mdSrc.includes("title: 'Редактировать'") && mdSrc.includes("'Просмотр' : 'Редактировать'"), 'подписи кнопки Редактировать/Просмотр');
        assert.ok(mdSrc.includes('toggleEditMode()') && mdSrc.includes('editMode = !this.editMode'), 'режим редактирования переключается');
        assert.ok(mdSrc.includes(':viewer-value="previewValue"'), 'превью получает подготовленный текст, редактор — исходный');
        assert.ok(mdSrc.includes('fixWorkMdLinks') && mdSrc.includes('fixMdHistoryLinks'));
        assert.ok(stateSrc.includes('async save()') && stateSrc.includes('this.$item.save(value)'), 'сохраняется значение редактора (shared state)');
        assert.ok(stateSrc.includes("item.fetch('can_write')"), 'право записи проверяется через can_write (shared state)');

        const markdownSrc = read('oda/components/editors/markdown/markdown.js');
        assert.ok(markdownSrc.includes('viewerValue'), 'oda-markdown поддерживает отдельный viewerValue для превью');
        const markdownReadme = read('oda/components/editors/markdown/readme.md');
        assert.ok(markdownReadme.includes('viewerValue'), 'контракт oda-markdown в readme описывает viewerValue');
    });
});
