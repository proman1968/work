/**
 * oda-tabs: список открытых вкладок (шеврон в правом углу полосы вкладок) и контекстное меню вкладки.
 * В приложении ODA.menuTag подменён на item-menu (контекстное меню WORK), которое плоский
 * список items не рисует — окно открывалось пустым (затемнялся только фон). Поэтому меню
 * вкладок обязано само создавать oda-menu-list.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const SRC = path.resolve(import.meta.dirname, '../oda/components/layouts/tabs/tabs.js');
const defs = [];
const fakeODA = (d) => { defs.push(d); return d; };
new Function('ODA', fs.readFileSync(SRC, 'utf-8'))(fakeODA);

const host = defs.find(d => d.is === 'oda-tabs');

function mountTabs(items = [{ label: 'Журнал' }, { label: 'Qwen3.8-Flash-Next', dirty: true }]) {
    const inst = Object.create(host);
    Object.assign(inst, {
        items: items.map(i => ({ ...i })),
        focusedIndex: 1,
        allowList: true,
        allowClose: false,
        allowContextMenu: true,
    });
    return inst;
}

function withMenuSpies(fn) {
    const created = [];
    let shown = null;
    fakeODA.menuTag = 'item-menu';
    fakeODA.createComponent = (id, props) => { const el = { id, ...props }; created.push(el); return el; };
    fakeODA.showMenu = async (params, anchor) => { shown = { params, anchor }; };
    return Promise.resolve()
        .then(() => fn(created, () => shown))
        .finally(() => {
            delete fakeODA.createComponent;
            delete fakeODA.showMenu;
            delete fakeODA.menuTag;
        });
}

describe('oda-tabs: меню открытых вкладок', () => {
    it('шеврон открывает явный oda-menu-list, а не item-menu (иначе пустое окно)', async () => {
        const inst = mountTabs();
        const anchor = { tagName: 'ODA-BUTTON' };
        let shown;
        await withMenuSpies((created, getShown) => inst.openTabsMenu({ currentTarget: anchor }).then(() => {
            shown = getShown();
            assert.equal(created.length, 1, 'меню создано один раз');
            assert.equal(created[0].id, 'oda-menu-list');
        }));
        assert.deepEqual(shown.params.menu.items.map(i => i.label), ['Журнал', '● Qwen3.8-Flash-Next']);
        assert.equal(shown.params.menu.value, 1, 'текущая вкладка отмечена');
        assert.equal(shown.anchor, anchor);
    });

    it('пункт меню выбирает вкладку, а «Закрыть все» виден только при закрываемых вкладках', async () => {
        const inst = mountTabs();
        const selected = [];
        inst.selectTab = (idx) => selected.push(idx);
        inst.closeAll = () => selected.push('all');
        await withMenuSpies(async (created) => {
            await inst.openTabsMenu({ currentTarget: { tagName: 'ODA-BUTTON' } });
            const items = created[0].items;
            assert.equal(items.length, 2, 'без closable — только сами вкладки');
            items[0].execute();
            assert.deepEqual(selected, [0]);
        });

        const closableTabs = mountTabs();
        closableTabs.items.forEach(i => { i.closable = true; });
        closableTabs.selectTab = () => {};
        let closedAll = false;
        closableTabs.closeAll = () => { closedAll = true; };
        await withMenuSpies(async (created) => {
            await closableTabs.openTabsMenu({ currentTarget: { tagName: 'ODA-BUTTON' } });
            const items = created[0].items;
            const all = items.find(i => i.value === '__close_all__');
            assert.ok(all, 'пункт «Закрыть все»');
            all.execute();
            assert.equal(closedAll, true);
        });
    });

    it('контекстное меню вкладки тоже рисуется oda-menu-list', async () => {
        const inst = mountTabs();
        inst.items.forEach(i => { i.closable = true; });
        const e = { clientX: 10, clientY: 20, preventDefault() {}, stopPropagation() {} };
        let shown;
        await withMenuSpies(async (created, getShown) => {
            await inst._openTabContextMenu(1, e);
            shown = getShown();
            assert.equal(created[0].id, 'oda-menu-list');
        });
        const values = shown.params.menu.items.map(i => i.value);
        assert.deepEqual(values, ['close', 'others', 'right', 'all']);
    });
});

describe('oda-tabs: группы, fixed-группа и аккордеон', () => {
    const mountGrouped = (items, focusedIndex = 0) => {
        const inst = mountTabs(items);
        inst.allowClose = true;
        inst.focusedIndex = focusedIndex;
        inst.collapsedGroups = [];
        return inst;
    };

    it('pinned-вкладки — отдельная fixed-группа первой, с иконкой закрепления и без крестика', () => {
        const inst = mountGrouped([
            { label: 'Проект', icon: 'carbon:rocket', group: 'structure', groupLabel: 'Структура', groupColor: '#2563eb', groupIcon: 'odant:structure', groupOrder: 10 },
            { label: 'Проект 2', icon: 'carbon:rocket', group: 'structure', groupLabel: 'Структура', groupColor: '#2563eb', groupIcon: 'odant:structure', groupOrder: 10 },
            { label: 'Закреплённая', icon: 'carbon:image', pinned: true, group: 'files', groupLabel: 'Файлы', groupColor: '#d97706', groupIcon: 'carbon:document-multiple-01', groupOrder: 50 },
        ], 0);
        inst._collapseOtherGroupsForIndex(0, { force: true });
        const entries = inst.displayEntries;
        assert.equal(entries[0].kind, 'group');
        assert.equal(entries[0].group, '__pinned__');
        assert.equal(entries[0].fixed, true);
        assert.equal(entries[0].closable, false);
        assert.equal(entries[0].icon, '', 'у группы закрепов нет иконки');
        assert.equal(entries[0].firstGroup, true);
        assert.equal(entries[1].kind, 'tab');
        assert.equal(entries[1].tab.pinned, true);
        assert.equal(entries[1].inGroup, true);
        assert.equal(entries[1].fixed, true, 'вкладка fixed-группы помечена fixed (скруглённый внешний торец группы)');
        assert.equal(entries[1].groupEnd, true);
        assert.equal(entries[2].kind, 'group', 'после fixed-группы сразу следующая группа (без перемычки)');
        assert.equal(entries[2].group, 'structure');
        assert.equal(entries[2].icon, 'odant:structure');
        assert.equal(entries[2].firstGroup, false);
        assert.equal(entries[entries.length - 1].kind, 'group-close');
    });

    it('все группы — контейнеры, между группами ставятся разделители', () => {
        const inst = mountGrouped([
            { label: 'Проект', group: 'structure', groupLabel: 'Структура', groupColor: '#2563eb', groupOrder: 10 },
            { label: 'Файл', icon: 'icons:document', group: 'files', groupLabel: 'Файлы', groupColor: '#d97706', groupOrder: 50 },
            { label: 'Счёт', icon: 'carbon:wallet', group: 'data', groupLabel: 'Данные', groupColor: '#059669', groupOrder: 20 },
            { label: 'Счёт 2', icon: 'carbon:wallet', group: 'data', groupLabel: 'Данные', groupColor: '#059669', groupOrder: 20 },
        ], 0);
        inst._collapseOtherGroupsForIndex(0, { force: true });
        const kinds = inst.displayEntries.map(e => e.kind).join(',');
        assert.equal(kinds, 'group,tab,group-close,group,group,tab,group-close', 'группы без перемычек; одиночные группы тоже контейнеры');
    });

    it('иконка группы при отсутствии metadata — иконка группы по умолчанию; свёрнутая показывает count', () => {
        const inst = mountGrouped([
            { label: 'Файл', icon: 'icons:document', group: 'files', groupLabel: 'Файлы', groupColor: '#d97706', groupOrder: 50 },
            { label: 'Файл 2', icon: 'icons:document', group: 'files', groupLabel: 'Файлы', groupColor: '#d97706', groupOrder: 50 },
            { label: 'Проект', icon: 'carbon:rocket', group: 'structure', groupLabel: 'Структура', groupColor: '#2563eb', groupOrder: 10 },
        ], 2);
        inst._collapseOtherGroupsForIndex(2, { force: true });
        const entries = inst.displayEntries;
        const filesHeader = entries.find(e => e.kind === 'group' && e.group === 'files');
        assert.equal(filesHeader.icon, 'carbon:document-multiple-01', 'fallback — иконка группы Файлы по умолчанию (файл лежит в своей группе)');
        assert.equal(filesHeader.collapsed, true, 'неактивная группа свёрнута аккордеоном');
        assert.equal(filesHeader.count, 2);
        assert.equal(entries.some(e => e.kind === 'tab' && e.tab?.label === 'Файл'), false, 'вкладки свёрнутой группы скрыты');
    });

    it('одиночная группа (count===1) — контейнер группы с одной вкладкой, аккордеон её не сворачивает', () => {
        const inst = mountGrouped([
            { label: 'Файл', icon: 'icons:document', group: 'files', groupLabel: 'Файлы', groupColor: '#d97706', groupOrder: 50 },
            { label: 'Проект', icon: 'carbon:rocket', group: 'structure', groupLabel: 'Структура', groupColor: '#2563eb', groupOrder: 10 },
            { label: 'Проект 2', icon: 'carbon:rocket', group: 'structure', groupLabel: 'Структура', groupColor: '#2563eb', groupOrder: 10 },
        ], 1);
        // Фокус на Структуре; Файлы — одиночная группа и не должна схлопнуться в пилюлю.
        inst._collapseOtherGroupsForIndex(1, { force: true });
        assert.equal(inst.collapsedGroups.includes('files'), false, 'одиночная группа Файлы не добавлена в свёрнутые');
        const entries = inst.displayEntries;
        assert.ok(entries.some(e => e.kind === 'group' && e.group === 'files'), 'одиночная группа рисуется контейнером (плашкой группы)');
        assert.ok(entries.find(e => e.kind === 'tab' && e.tab?.label === 'Файл'), 'вкладка лежит внутри контейнера своей группы');
        assert.ok(entries.find(e => e.kind === 'group-close' && e.group === 'files'), 'у открытой одиночной группы есть контрол закрытия в конце');
        // При явном сворачивании группа показывает только шапку со счётчиком.
        inst.collapsedGroups = ['files'];
        const entries2 = inst.displayEntries;
        assert.ok(entries2.some(e => e.kind === 'group' && e.group === 'files'), 'свёрнутая одиночная группа — шапка контейнера');
        assert.equal(entries2.some(e => e.kind === 'tab' && e.tab?.label === 'Файл'), false, 'вкладка свёрнутой группы скрыта');
        assert.equal(entries2.some(e => e.kind === 'group-close' && e.group === 'files'), false, 'у свёрнутой группы нет крестика в конце');
    });

    it('раскрытие группы сворачивает остальные, fixed-группа не сворачивается; выбор вкладки закрепляет группу', () => {
        const inst = mountGrouped([
            { label: 'Закреплённая', icon: 'carbon:image', pinned: true, group: 'files', groupLabel: 'Файлы', groupColor: '#d97706', groupOrder: 50 },
            { label: 'Файл', icon: 'icons:document', group: 'files', groupLabel: 'Файлы', groupColor: '#d97706', groupOrder: 50 },
            { label: 'Файл 2', icon: 'icons:document', group: 'files', groupLabel: 'Файлы', groupColor: '#d97706', groupOrder: 50 },
            { label: 'Проект', icon: 'carbon:rocket', group: 'structure', groupLabel: 'Структура', groupColor: '#2563eb', groupOrder: 10 },
        ], 3);
        inst._collapseOtherGroupsForIndex(3, { force: true });
        assert.equal(inst.collapsedGroups.includes('files'), true, 'Файлы свёрнуты при активной Структуре');
        inst.toggleGroup('files');
        assert.equal(inst.collapsedGroups.includes('files'), false, 'Файлы раскрыты');
        assert.equal(inst.collapsedGroups.includes('structure'), true, 'Структура свернулась (аккордеон)');
        assert.equal(inst.collapsedGroups.includes('__pinned__'), false, 'fixed-группа осталась открытой');
        inst.toggleGroup('__pinned__');
        assert.equal(inst.collapsedGroups.includes('__pinned__'), true, 'fixed-группа сворачивается вручную');
        inst.toggleGroup('structure');
        assert.equal(inst.collapsedGroups.includes('__pinned__'), true, 'аккордеон не разворачивает fixed-группу');
        assert.equal(inst.collapsedGroups.includes('files'), true, 'раскрытие Структуры свернуло Файлы');
    });

    it('крестик группы шлёт group-close только для незакреплённой группы', () => {
        const inst = mountGrouped([{ label: 'Проект', group: 'structure', groupLabel: 'Структура', groupColor: '#2563eb', order: 10, groupOrder: 10 }], 0);
        const events = [];
        inst.dispatchEvent = (ev) => { events.push(ev); };
        inst.requestCloseGroup('structure');
        inst.requestCloseGroup('__pinned__');
        assert.equal(events.length, 1);
        assert.equal(events[0].type, 'group-close');
        assert.equal(events[0].detail.group, 'structure');
    });
});
