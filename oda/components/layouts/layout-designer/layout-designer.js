/**
 * oda-layout-designer — иерархическая модель раскладки форм и компоненты дизайнера.
 *
 * Архитектура:
 * - Дерево узлов: `root` → `block` (horizontal/vertical), `group` (вложенные группы/подгруппы),
 *   `tabs` / `tab` (вкладки), `header` (разделительный заголовок) и `field` (поле METADATA).
 * - Персональные правки сохраняются как последовательность действий (`actions`) и состояний (`states`)
 *   поверх исходной раскладки из METADATA/LAYOUT: новые поля из METADATA автоматически подхватываются
 *   и не теряются при обновлении схемы класса.
 * - Drag & Drop по 4 сторонам (`left` / `right` / `top` / `bottom`) на границах полей, групп и блоков.
 */
import { Reactor } from '../../../../sources/reactor.js';

export const LAYOUT_STORAGE_PREFIX = 'work.form.layout.v3:';

const COMPACT_FIELD_RE = /^(time|date|doc_date|valid_from|until|num|number|doc_num|doc_number|order_number|in_num|doc_n|num_d|invoice_n|sum|amount|total|price|qty|count|nds|nds_rate|nds_sum|vat|vat_sum|inn|kpp|ogrn|okpo|okato|oktmo|bik|priority|order|turn|status|phone|tel|email|code|personnel_number|salary)$/i;
const FULL_WIDTH_FIELD_RE = /^(comment|descript|description|base|reason|purpose|content|note|notes|address|legal_address|fact_address|actual_address|postal_address|details|requisites|rekvizity)$/i;

export function inferFieldSpan(field) {
    if (!field || typeof field !== 'object')
        return 12;
    const explicit = Number(field.span || field.colSpan);
    if (explicit >= 1 && explicit <= 12)
        return Math.round(explicit);
    if (field.kind === 'divider' || field.kind === 'header')
        return 12;
    if (field.kind === 'spacer')
        return 4;
    const type = String(field.type || 'String');
    const id = String(field.id || '').trim();
    if (type === 'Table' || type === 'Text' || type === 'Struct' || Boolean(field.children?.length))
        return 12;
    if (FULL_WIDTH_FIELD_RE.test(id))
        return 12;
    if (type === 'Date' || type === 'DateTime' || type === 'Number' || type === 'Boolean' || type === 'Color' || COMPACT_FIELD_RE.test(id))
        return 4;
    return 6;
}

export function fieldMinWidthPx(node, isRowStart = false) {
    if (!node || typeof node !== 'object')
        return 260;
    const t = node.itemType;
    if (t === 'group' || t === 'tabs' || t === 'tab' || t === 'header' || t === 'divider')
        return 280;
    if (t === 'block') {
        const kids = (node.items || []).filter(k => !k.hidden);
        if (!kids.length)
            return 220;
        if (node.align === 'top' || node.align === 'bottom')
            return Math.max(...kids.map((k, idx) => fieldMinWidthPx(k, idx === 0)));
        // В горизонтальном блоке минимум не меньше суммы минимумов детей? Чтобы не запирать перенос —
        // каждый ребёнок сам имеет свой minWidth и блок разрешает flex-wrap.
        return Math.max(220, Math.min(...kids.map(k => fieldMinWidthPx(k, true))));
    }
    const f = node.field || {};
    const type = String(f.type || 'String');
    const id = String(f.id || '').trim();
    const span = Number(node.span) || inferFieldSpan(f);
    if (type === 'Table' || type === 'Text' || type === 'Struct' || Boolean(f.children?.length) || FULL_WIDTH_FIELD_RE.test(id) || span >= 12)
        return 0; // растягивается на 100%
    const labelReserve = isRowStart ? 165 : 105;
    if (type === 'Boolean')
        return labelReserve + 48;
    if (type === 'Date' || type === 'DateTime')
        return labelReserve + 125;
    if (type === 'Number' || COMPACT_FIELD_RE.test(id) || span <= 4)
        return labelReserve + 110;
    return labelReserve + 150;
}

export function isFullWidthNode(node) {
    if (!node)
        return true;
    const t = node.itemType;
    if (t === 'group' || t === 'tabs' || t === 'tab' || t === 'header' || t === 'divider')
        return true;
    if (t === 'block')
        return true;
    const f = node.field;
    if (!f)
        return false;
    const type = String(f.type || 'String');
    const id = String(f.id || '').trim();
    return type === 'Table' || type === 'Text' || type === 'Struct' || Boolean(f.children?.length) || FULL_WIDTH_FIELD_RE.test(id) || Number(node.span) >= 12;
}

export function isVerticalStretchNode(node) {
    if (!node)
        return false;
    if (node.itemType === 'field' || !node.itemType) {
        return node.field?.type === 'Table';
    }
    if (node.itemType === 'group' || node.itemType === 'tab') {
        return (node.items || []).some(c => !c.hidden && isVerticalStretchNode(c));
    }
    if (node.itemType === 'tabs') {
        const active = node.focusedTab || (node.items || []).find(c => !c.hidden);
        return Boolean(active && isVerticalStretchNode(active));
    }
    if (node.itemType === 'block') {
        return (node.items || []).some(c => !c.hidden && isVerticalStretchNode(c));
    }
    return false;
}

export function readDesignSettings(layoutKey) {
    if (!layoutKey || typeof localStorage === 'undefined')
        return { actions: [], states: {} };
    try {
        const raw = localStorage.getItem(LAYOUT_STORAGE_PREFIX + layoutKey);
        if (!raw)
            return { actions: [], states: {} };
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object')
            return { actions: [], states: {} };
        return {
            actions: Array.isArray(parsed.actions) ? parsed.actions : [],
            states: parsed.states && typeof parsed.states === 'object' ? parsed.states : {},
        };
    } catch {
        return { actions: [], states: {} };
    }
}

export function writeDesignSettings(layoutKey, settings) {
    if (!layoutKey || typeof localStorage === 'undefined')
        return;
    try {
        if (!settings || ((!settings.actions || !settings.actions.length) && (!settings.states || !Object.keys(settings.states).length))) {
            localStorage.removeItem(LAYOUT_STORAGE_PREFIX + layoutKey);
            return;
        }
        localStorage.setItem(LAYOUT_STORAGE_PREFIX + layoutKey, JSON.stringify({
            actions: Array.isArray(settings.actions) ? settings.actions : [],
            states: settings.states && typeof settings.states === 'object' ? settings.states : {},
        }));
    } catch { /* ignore */ }
}

/**
 * Инспектор выбранного узла для oda-property-grid: лёгкий Reactor-фасад с $public-свойствами,
 * делегирующими напрямую в LayoutNode (без перегрузки самого дерева реактивными обёртками).
 */
export class LayoutNodeInspector extends Reactor {
    constructor(node) {
        super();
        this._node = node;
        const props = {
            label: {
                $public: true,
                $cat: 'Основные',
                $type: String,
                get: () => this._node.label,
                set: (v) => { this._node.label = v; },
            },
            hidden: {
                $public: true,
                $cat: 'Основные',
                $type: Boolean,
                $readonly: Boolean(this._node.field?.required),
                get: () => this._node.hidden,
                set: (v) => { this._node.hidden = v; },
            },
            span: {
                $public: true,
                $cat: 'Размеры и положение',
                $type: Number,
                min: 1,
                max: 12,
                step: 1,
                get: () => this._node.span,
                set: (v) => { this._node.span = v; },
            },
        };
        if (node.itemType === 'block') {
            props.align = {
                $public: true,
                $cat: 'Размеры и положение',
                $list: [
                    { id: 'left', label: 'Горизонтально (слева направо)' },
                    { id: 'top', label: 'Вертикально (сверху вниз)' },
                ],
                get: () => (this._node.align === 'top' || this._node.align === 'bottom') ? 'top' : 'left',
                set: (v) => { this._node.align = v; },
            };
        }
        if (node.itemType === 'group') {
            props.collapsed = {
                $public: true,
                $cat: 'Группа',
                $type: Boolean,
                get: () => this._node.collapsed,
                set: (v) => { this._node.collapsed = v; },
            };
            props.textColor = {
                $public: true,
                $cat: 'Группа',
                $type: String,
                get: () => this._node.textColor,
                set: (v) => { this._node.textColor = v; },
            };
        }
        const built = Reactor.proto2props(props);
        this[R].props = built;
        Object.defineProperties(this, built);
    }
}

/**
 * Узел иерархической раскладки (`root`, `block`, `group`, `tabs`, `tab`, `header`, `divider`, `field`).
 */
export class LayoutNode {
    constructor({ name, itemType = '', label = '', span = 6, align = '', field = null, owner = null, root = null, icon = '', items = [] }) {
        this._name = String(name || '');
        this._itemType = itemType || '';
        this._baseLabel = String(label || '');
        this._baseSpan = Number(span) || 6;
        this._baseAlign = align || '';
        this._baseCollapsed = false;
        this._field = field || null;
        this._owner = owner || null;
        this._root = root || this;
        this._icon = icon || '';
        this._items = [];
        this._focusedTab = null;
        this._expanded = true;

        for (const childData of items) {
            if (childData instanceof LayoutNode) {
                childData._owner = this;
                childData._root = this._root;
                this._items.push(childData);
            }
        }
    }

    get inspector() {
        return this._inspector ??= new LayoutNodeInspector(this);
    }

    get name() { return this._name; }
    get itemType() { return this._itemType; }
    get field() { return this._field; }
    get owner() { return this._owner; }
    set owner(v) { this._owner = v; }
    get root() { return this._root; }
    get items() { return this._items; }
    get icon() {
        if (this._icon)
            return this._icon;
        switch (this._itemType) {
            case 'group': return 'icons:folder-open';
            case 'block': return (this.align === 'top' || this.align === 'bottom') ? 'icons:view-agenda' : 'icons:view-column';
            case 'tabs': return 'icons:tab';
            case 'tab': return 'icons:tab';
            case 'header': return 'editor:title';
            case 'divider': return 'icons:remove';
            default:
                if (this._field?.type === 'Table') return 'icons:grid-on';
                if (this._field?.type === 'Struct') return 'icons:account-tree';
                return 'editor:short-text';
        }
    }

    get _state() {
        const host = this._root?._model || this._root;
        return host?._settings?.states?.[this._name] || null;
    }

    _setState(prop, val) {
        const host = this._root?._model || this._root;
        if (!host?._settings)
            return;
        host._settings.states ??= {};
        host._settings.states[this._name] ??= {};
        host._settings.states[this._name][prop] = val;
        host._persist();
    }

    get label() {
        const s = this._state?.label;
        if (s !== undefined && s !== null && String(s) !== '')
            return String(s);
        return this._baseLabel || this._field?.label || this._name || 'ROOT';
    }
    set label(v) {
        const next = String(v ?? '').trim();
        this._setState('label', next);
    }

    get hidden() {
        if (this._field?.required)
            return false;
        if (typeof this._state?.hidden === 'boolean')
            return this._state.hidden;
        return false;
    }
    set hidden(v) {
        if (this._field?.required)
            return;
        this._setState('hidden', Boolean(v));
    }

    get span() {
        const s = Number(this._state?.span);
        if (Number.isFinite(s) && s >= 1 && s <= 12)
            return Math.round(s);
        return this._baseSpan || 6;
    }
    set span(v) {
        const n = Number(v);
        if (!Number.isFinite(n))
            return;
        this._setState('span', Math.max(1, Math.min(12, Math.round(n))));
    }

    get align() {
        return this._state?.align || this._baseAlign || 'left';
    }
    set align(v) {
        if (!['left', 'right', 'top', 'bottom'].includes(v))
            return;
        this._setState('align', v);
    }

    get collapsed() {
        if (typeof this._state?.collapsed === 'boolean')
            return this._state.collapsed;
        return this._baseCollapsed;
    }
    set collapsed(v) {
        this._setState('collapsed', Boolean(v));
    }

    get textColor() {
        return this._state?.textColor || '';
    }
    set textColor(v) {
        this._setState('textColor', String(v || '').trim());
    }

    get focusedTab() {
        if (this._itemType !== 'tabs')
            return null;
        if (this._focusedTab && this._items.includes(this._focusedTab) && !this._focusedTab.hidden)
            return this._focusedTab;
        this._focusedTab = this._items.find(t => !t.hidden) || this._items[0] || null;
        return this._focusedTab;
    }
    set focusedTab(tab) {
        if (this._itemType === 'tabs' && (!tab || this._items.includes(tab)))
            this._focusedTab = tab;
    }

    get treeExpanded() {
        return this._expanded;
    }
    set treeExpanded(v) {
        this._expanded = Boolean(v);
    }

    get layerId() {
        let cur = this._owner;
        while (cur) {
            if (cur === this._root)
                return 'ROOT';
            if (cur._itemType === 'field' && cur._field?.type === 'Struct')
                return cur._name;
            cur = cur._owner;
        }
        return 'ROOT';
    }

    isAncestorOf(other) {
        let cur = other;
        while (cur) {
            if (cur === this)
                return true;
            cur = cur._owner;
        }
        return false;
    }

    findNode(name) {
        if (!name)
            return null;
        if (this._name === name)
            return this;
        for (const child of this._items) {
            const hit = child.findNode(name);
            if (hit)
                return hit;
        }
        return null;
    }
}

/**
 * Корневая модель раскладки: строит исходное дерево из fields + defaultLayout,
 * накатывает лог actions + states и сохраняет изменения.
 */
export class LayoutTreeModel {
    constructor({ fields = [], defaultLayout = null, layoutKey = '', onChange = null }) {
        this.fields = Array.isArray(fields) ? fields : [];
        this.defaultLayout = defaultLayout;
        this.layoutKey = String(layoutKey || '');
        this.onChange = typeof onChange === 'function' ? onChange : null;
        this._settings = readDesignSettings(this.layoutKey);
        this._seq = 0;
        this.root = null;
        this.rebuild();
    }

    _nextName(prefix) {
        let idx = ++this._seq;
        while (this.root?.findNode(`${prefix}${idx}`))
            idx = ++this._seq;
        return `${prefix}${idx}`;
    }

    _persist() {
        writeDesignSettings(this.layoutKey, this._settings);
        this.onChange?.();
    }

    _buildFieldNode(f, spanOverride) {
        const span = Number.isFinite(Number(spanOverride)) && Number(spanOverride) >= 1
            ? Math.min(12, Math.max(1, Math.round(Number(spanOverride))))
            : inferFieldSpan(f);
        const node = new LayoutNode({
            name: f.id,
            itemType: '',
            label: f.label || f.id,
            span,
            field: f,
            root: this.root,
        });
        if (Array.isArray(f.children) && f.children.length) {
            const subNodes = this._packIntoRows(f.children.map(c => this._buildFieldNode(c)));
            for (const sub of subNodes) {
                sub._owner = node;
                node._items.push(sub);
            }
        }
        return node;
    }

    _packIntoRows(nodes) {
        const out = [];
        let row = [];
        let rowSum = 0;
        const flush = () => {
            if (!row.length)
                return;
            if (row.length === 1) {
                out.push(row[0]);
            } else {
                const blk = new LayoutNode({
                    name: this._nextName('block'),
                    itemType: 'block',
                    label: 'Строка',
                    align: 'left',
                    span: 12,
                    root: this.root,
                });
                for (const item of row) {
                    item._owner = blk;
                    blk._items.push(item);
                }
                out.push(blk);
            }
            row = [];
            rowSum = 0;
        };

        for (const node of nodes) {
            const full = isFullWidthNode(node);
            const span = Math.max(1, Math.min(12, Number(node.span) || 6));
            if (full || span >= 12) {
                flush();
                out.push(node);
                continue;
            }
            if (rowSum + span > 12 && row.length)
                flush();
            row.push(node);
            rowSum += span;
            if (rowSum >= 12)
                flush();
        }
        flush();
        return out;
    }

    _buildInitialTree() {
        this._seq = 0;
        this.root = new LayoutNode({
            name: 'ROOT',
            itemType: 'root',
            label: 'Форма',
            span: 12,
            root: null,
        });
        this.root._root = this.root;
        this.root._model = this;

        const byId = new Map(this.fields.map(f => [f.id, f]));
        const usedIds = new Set();

        const buildFromLayoutSpec = (items) => {
            const result = [];
            for (const item of items) {
                if (!item || typeof item !== 'object')
                    continue;
                const kind = item.kind || item.itemType || (item.id ? 'field' : '');
                if (kind === 'group' || kind === 'block' || kind === 'tabs' || kind === 'tab') {
                    const node = new LayoutNode({
                        name: item.name || item.id || this._nextName(kind),
                        itemType: kind,
                        label: item.label || (kind === 'tab' ? 'Вкладка' : 'Группа'),
                        span: item.span || 12,
                        align: item.align || (kind === 'block' ? 'left' : ''),
                        root: this.root,
                    });
                    const children = buildFromLayoutSpec(Array.isArray(item.items) ? item.items : []);
                    const packed = kind === 'block' ? children : this._packIntoRows(children);
                    for (const c of packed) {
                        c._owner = node;
                        node._items.push(c);
                    }
                    result.push(node);
                } else if (kind === 'header' || kind === 'divider' || kind === 'spacer') {
                    result.push(new LayoutNode({
                        name: item.id || item.name || this._nextName(kind),
                        itemType: kind,
                        label: item.label || (kind === 'header' ? 'Раздел' : ''),
                        span: kind === 'divider' || kind === 'header' ? 12 : (item.span || 4),
                        root: this.root,
                    }));
                } else {
                    const f = byId.get(item.id || item.name);
                    if (!f || usedIds.has(f.id))
                        continue;
                    usedIds.add(f.id);
                    const fieldCopy = item.label && item.label !== f.label ? { ...f, label: item.label } : f;
                    result.push(this._buildFieldNode(fieldCopy, item.span));
                }
            }
            return result;
        };

        let rawSpec = null;
        if (Array.isArray(this.defaultLayout))
            rawSpec = this.defaultLayout;
        else if (this.defaultLayout && typeof this.defaultLayout === 'object') {
            if (Array.isArray(this.defaultLayout.ROOT))
                rawSpec = this.defaultLayout.ROOT;
            else if (Array.isArray(this.defaultLayout.items))
                rawSpec = this.defaultLayout.items;
        }

        const initialNodes = rawSpec ? buildFromLayoutSpec(rawSpec) : [];
        for (const f of this.fields) {
            if (!usedIds.has(f.id)) {
                usedIds.add(f.id);
                initialNodes.push(this._buildFieldNode(f));
            }
        }

        const packed = this._packIntoRows(initialNodes);
        for (const node of packed) {
            node._owner = this.root;
            this.root._items.push(node);
        }
    }

    rebuild() {
        this._buildInitialTree();
        for (const act of this._settings.actions || [])
            this._applyAction(act, false);
    }

    _detachNode(node) {
        const owner = node?._owner;
        if (!owner)
            return;
        const idx = owner._items.indexOf(node);
        if (idx >= 0)
            owner._items.splice(idx, 1);
        node._owner = null;

        // Автосхлопывание: блок с одним элементом заменяется самим элементом; пустой блок/tabs удаляются
        if (owner._itemType === 'block') {
            if (owner._items.length === 1) {
                const sole = owner._items[0];
                const grand = owner._owner;
                if (grand) {
                    const gIdx = grand._items.indexOf(owner);
                    if (gIdx >= 0) {
                        grand._items.splice(gIdx, 1, sole);
                        sole._owner = grand;
                    }
                }
            } else if (owner._items.length === 0) {
                this._detachNode(owner);
            }
        } else if (owner._itemType === 'tabs' && owner._items.length === 0) {
            this._detachNode(owner);
        }
    }

    _applyAction(act, record = true) {
        if (!act || typeof act !== 'object')
            return null;
        let created = null;

        switch (act.action) {
            case 'addBlock': {
                const target = this.root.findNode(act.target);
                const itemNodes = (act.items || [])
                    .map(n => this.root.findNode(n))
                    .filter(Boolean)
                    .filter(n => n !== target && !n.isAncestorOf(target) && n.layerId === target?.layerId);
                if (!target || !target._owner || !itemNodes.length)
                    return null;

                const align = ['left', 'right', 'top', 'bottom'].includes(act.align) ? act.align : 'left';
                const targetOwner = target._owner;
                const targetIdx = targetOwner._items.indexOf(target);
                if (targetIdx < 0)
                    return null;

                // Если бросили внутрь вкладки (tab) или пустой/прямо в group: добавляем внутрь контейнера
                if ((target._itemType === 'tab' || target._itemType === 'group') && act.inside) {
                    for (const m of itemNodes) {
                        this._detachNode(m);
                        m._owner = target;
                        target._items.push(m);
                    }
                    created = target;
                    break;
                }

                // Оборачиваем перемещённые и цель в новый блок (как в LayoutItem.addBlock)
                const blockName = act.blockName || this._nextName('block');
                const block = new LayoutNode({
                    name: blockName,
                    itemType: 'block',
                    label: align === 'top' || align === 'bottom' ? 'Колонка' : 'Строка',
                    align,
                    span: 12,
                    owner: targetOwner,
                    root: this.root,
                });

                // Если переносимых элементов несколько — сохраняем их относительный порядок в подблоке
                let insertList = itemNodes;
                if (itemNodes.length > 1) {
                    const subName = act.subBlockName || this._nextName('block');
                    const sub = new LayoutNode({
                        name: subName,
                        itemType: 'block',
                        label: 'Блок',
                        align,
                        span: 6,
                        owner: block,
                        root: this.root,
                    });
                    for (const m of itemNodes) {
                        this._detachNode(m);
                        m._owner = sub;
                        sub._items.push(m);
                    }
                    insertList = [sub];
                } else {
                    this._detachNode(itemNodes[0]);
                }

                // Пересчитываем индекс цели (после detach он мог сместиться)
                const curOwner = target._owner;
                const curIdx = curOwner._items.indexOf(target);
                if (curIdx < 0)
                    return null;
                block._owner = curOwner;
                curOwner._items.splice(curIdx, 1, block);

                const ordered = (align === 'left' || align === 'top')
                    ? [...insertList, target]
                    : [target, ...insertList];
                for (const child of ordered) {
                    child._owner = block;
                    block._items.push(child);
                }
                created = block;
            } break;

            case 'group': {
                const rawNodes = (act.items || [])
                    .map(n => this.root.findNode(n))
                    .filter(Boolean);
                if (!rawNodes.length)
                    return null;
                const layer = rawNodes[0].layerId;
                const nodes = rawNodes.filter(n => n.layerId === layer && !rawNodes.some(other => other !== n && other.isAncestorOf(n)));
                const anchor = nodes[0];
                const anchorOwner = anchor?._owner;
                if (!anchorOwner)
                    return null;
                const anchorIdx = anchorOwner._items.indexOf(anchor);
                const grpName = act.groupName || this._nextName('group');
                const grp = new LayoutNode({
                    name: grpName,
                    itemType: 'group',
                    label: act.label || 'Группа',
                    span: 12,
                    owner: anchorOwner,
                    root: this.root,
                });
                anchorOwner._items.splice(anchorIdx, 0, grp);
                for (const n of nodes) {
                    this._detachNode(n);
                    n._owner = grp;
                    grp._items.push(n);
                }
                created = grp;
            } break;

            case 'ungroup': {
                const target = this.root.findNode(act.target);
                if (!target || !target._owner || !['group', 'block'].includes(target._itemType))
                    return null;
                const owner = target._owner;
                const idx = owner._items.indexOf(target);
                if (idx < 0)
                    return null;
                const kids = [...target._items];
                target._items.length = 0;
                for (const k of kids)
                    k._owner = owner;
                owner._items.splice(idx, 1, ...kids);
                created = kids[0] || owner;
            } break;

            case 'addTab': {
                let target = this.root.findNode(act.target);
                if (!target)
                    return null;
                // Если добавляют вкладку не на group/tabs — сначала оборачиваем в группу
                if (target._itemType !== 'group' && target._itemType !== 'tabs') {
                    const anchorOwner = target._owner;
                    if (!anchorOwner)
                        return null;
                    const idx = anchorOwner._items.indexOf(target);
                    const grp = new LayoutNode({
                        name: act.groupName || this._nextName('group'),
                        itemType: 'group',
                        label: target.label || 'Группа',
                        span: 12,
                        owner: anchorOwner,
                        root: this.root,
                    });
                    anchorOwner._items.splice(idx, 1, grp);
                    target._owner = grp;
                    grp._items.push(target);
                    target = grp;
                }
                let tabs = target._itemType === 'tabs' ? target : target._items.find(i => i._itemType === 'tabs');
                if (!tabs) {
                    const existing = [...target._items];
                    target._items.length = 0;
                    tabs = new LayoutNode({
                        name: act.tabsName || this._nextName('tabs'),
                        itemType: 'tabs',
                        label: 'Вкладки',
                        span: 12,
                        owner: target,
                        root: this.root,
                    });
                    target._items.push(tabs);
                    if (existing.length) {
                        const t1 = new LayoutNode({
                            name: act.firstTabName || this._nextName('tab'),
                            itemType: 'tab',
                            label: act.firstTabLabel || 'Вкладка 1',
                            span: 12,
                            owner: tabs,
                            root: this.root,
                        });
                        for (const c of existing) {
                            c._owner = t1;
                            t1._items.push(c);
                        }
                        tabs._items.push(t1);
                    }
                }
                const tabNum = tabs._items.length + 1;
                const newTab = new LayoutNode({
                    name: act.tabName || this._nextName('tab'),
                    itemType: 'tab',
                    label: act.label || `Вкладка ${tabNum}`,
                    span: 12,
                    owner: tabs,
                    root: this.root,
                });
                tabs._items.push(newTab);
                tabs.focusedTab = newTab;
                created = newTab;
            } break;

            case 'removeTab': {
                const tab = this.root.findNode(act.target);
                if (!tab || tab._itemType !== 'tab' || !tab._owner)
                    return null;
                const tabs = tab._owner;
                const grp = tabs._owner;
                const kids = [...tab._items];
                tab._items.length = 0;
                this._detachNode(tab);
                if (grp && kids.length) {
                    const baseIdx = grp._items.indexOf(tabs);
                    for (const k of kids)
                        k._owner = grp;
                    grp._items.splice(baseIdx >= 0 ? baseIdx + 1 : grp._items.length, 0, ...kids);
                }
                created = tabs.focusedTab || grp;
            } break;

            case 'addDivider':
            case 'addHeader': {
                const target = this.root.findNode(act.target) || this.root;
                const owner = target === this.root ? this.root : (target._itemType === 'group' || target._itemType === 'tab' ? target : target._owner);
                if (!owner)
                    return null;
                const itemType = act.action === 'addHeader' ? 'header' : 'divider';
                const node = new LayoutNode({
                    name: act.itemName || this._nextName(itemType),
                    itemType,
                    label: act.label || (itemType === 'header' ? 'Раздел' : ''),
                    span: 12,
                    owner,
                    root: this.root,
                });
                if (target !== owner && owner._items.includes(target)) {
                    owner._items.splice(owner._items.indexOf(target) + 1, 0, node);
                } else {
                    owner._items.push(node);
                }
                created = node;
            } break;
        }

        if (record && created) {
            this._settings.actions.push(act);
            this._persist();
        }
        return created;
    }

    addBlock({ target, items, align, inside = false }) {
        const names = (items || []).map(i => typeof i === 'string' ? i : i?.name).filter(Boolean);
        const targetName = typeof target === 'string' ? target : target?.name;
        if (!targetName || !names.length)
            return null;
        const blockName = this._nextName('block');
        const subBlockName = names.length > 1 ? this._nextName('block') : undefined;
        return this._applyAction({
            action: 'addBlock',
            target: targetName,
            items: names,
            align,
            inside: Boolean(inside),
            blockName,
            subBlockName,
        }, true);
    }

    group(items, label = 'Группа') {
        const names = (items || []).map(i => typeof i === 'string' ? i : i?.name).filter(Boolean);
        if (!names.length)
            return null;
        return this._applyAction({
            action: 'group',
            items: names,
            label,
            groupName: this._nextName('group'),
        }, true);
    }

    ungroup(target) {
        const targetName = typeof target === 'string' ? target : target?.name;
        if (!targetName)
            return null;
        return this._applyAction({ action: 'ungroup', target: targetName }, true);
    }

    addTab(target, label) {
        const targetName = typeof target === 'string' ? target : target?.name;
        if (!targetName)
            return null;
        return this._applyAction({
            action: 'addTab',
            target: targetName,
            label,
            groupName: this._nextName('group'),
            tabsName: this._nextName('tabs'),
            firstTabName: this._nextName('tab'),
            tabName: this._nextName('tab'),
        }, true);
    }

    removeTab(tab) {
        const targetName = typeof tab === 'string' ? tab : tab?.name;
        if (!targetName)
            return null;
        return this._applyAction({ action: 'removeTab', target: targetName }, true);
    }

    addHeader(target, label = 'Раздел') {
        const targetName = typeof target === 'string' ? target : target?.name;
        return this._applyAction({
            action: 'addHeader',
            target: targetName || 'ROOT',
            label,
            itemName: this._nextName('header'),
        }, true);
    }

    addDivider(target) {
        const targetName = typeof target === 'string' ? target : target?.name;
        return this._applyAction({
            action: 'addDivider',
            target: targetName || 'ROOT',
            itemName: this._nextName('divider'),
        }, true);
    }

    reset() {
        this._settings = { actions: [], states: {} };
        this._persist();
        this.rebuild();
    }
}

/** Вычислить сторону drop ('left'|'right'|'top'|'bottom') относительно элемента по pointer/drag-событию. */
export function detectDropAlign(el, e) {
    if (!el || !e)
        return '';
    const rect = el.getBoundingClientRect?.();
    if (!rect || rect.width <= 0 || rect.height <= 0)
        return '';
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const w = rect.width;
    const h = rect.height;
    const min = Math.min(w, h) / 2;
    if (w > h) {
        if (x < min) return 'left';
        if (x > w - min) return 'right';
        if (y < min) return 'top';
        return 'bottom';
    }
    if (y < min) return 'top';
    if (y > h - min) return 'bottom';
    if (x < min) return 'left';
    return 'right';
}

ODA({
    is: 'oda-layout-designer-tree-node',
    imports: 'oda//icon',
    template: /*html*/`
        <style>
            :host {
                @apply --vertical;
                user-select: none;
            }
            .tree-row {
                @apply --horizontal;
                align-items: center;
                gap: 4px;
                padding: 3px 6px;
                border-radius: 4px;
                cursor: pointer;
                position: relative;
                min-width: 0;
                font-size: 12px;
            }
            .tree-row:hover {
                background: var(--accent-soft);
            }
            .tree-row.selected {
                background: color-mix(in oklch, var(--accent-color) 16%, var(--content-background));
                color: var(--accent-color);
                font-weight: 600;
            }
            .tree-row.hidden-node {
                opacity: 0.48;
            }
            .tree-row.drop-top::before {
                content: ""; position: absolute; top: 0; left: 0; right: 0; height: 2px; background: var(--success-color, #16a34a); z-index: 2;
            }
            .tree-row.drop-bottom::after {
                content: ""; position: absolute; bottom: 0; left: 0; right: 0; height: 2px; background: var(--success-color, #16a34a); z-index: 2;
            }
            .tree-row.drop-left::before {
                content: ""; position: absolute; top: 0; bottom: 0; left: 0; width: 3px; background: var(--success-color, #16a34a); z-index: 2;
            }
            .tree-row.drop-right::after {
                content: ""; position: absolute; top: 0; bottom: 0; right: 0; width: 3px; background: var(--success-color, #16a34a); z-index: 2;
            }
            .exp {
                @apply --no-flex;
                width: 16px;
                height: 16px;
                display: inline-flex;
                align-items: center;
                justify-content: center;
                opacity: 0.7;
            }
            .lbl {
                @apply --flex;
                min-width: 0;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }
            .vis-btn {
                @apply --no-flex;
                opacity: 0.65;
                cursor: pointer;
            }
            .vis-btn:hover {
                opacity: 1;
                color: var(--accent-color);
            }
            .tree-children {
                @apply --vertical;
                padding-left: 14px;
            }
        </style>
        <div class="tree-row"
            ~class="{ selected: isSelected, 'hidden-node': node?.hidden, 'drop-top': dropDirection === 'top', 'drop-bottom': dropDirection === 'bottom', 'drop-left': dropDirection === 'left', 'drop-right': dropDirection === 'right' }"
            :draggable="Boolean(node && node.itemType !== 'root')"
            @tap.stop="onRowTap($event)"
            @dragstart.stop="onDragStart($event)"
            @dragend="onDragEnd()"
            @dragover="onDragOver($event)"
            @dragleave="onDragLeave()"
            @drop="onDrop($event)">
            <span class="exp" @tap.stop="toggleExpand()">
                <oda-icon ~if="hasKids" :icon="node?.treeExpanded ? 'icons:chevron-right:90' : 'icons:chevron-right'" icon-size="14"></oda-icon>
            </span>
            <oda-icon :icon="node?.icon || 'editor:short-text'" icon-size="14" style="flex-shrink:0; opacity:0.75;"></oda-icon>
            <span class="lbl" :title="node?.label">{{node?.label}}</span>
            <oda-icon ~if="canToggleHidden" class="vis-btn" :icon="node?.hidden ? 'icons:visibility-off' : 'icons:visibility'" icon-size="14"
                :title="node?.hidden ? 'Показать на форме' : 'Скрыть с формы'" @tap.stop="toggleHidden()"></oda-icon>
        </div>
        <div class="tree-children" ~if="hasKids && node?.treeExpanded">
            <oda-layout-designer-tree-node ~for="node?.items" :node="$for.item" :designer></oda-layout-designer-tree-node>
        </div>
    `,
    node: null,
    designer: null,
    get hasKids() {
        return Boolean(this.node?.items?.length);
    },
    get isSelected() {
        return Boolean(this.node && this.designer?.selectedNodes?.includes(this.node));
    },
    get canToggleHidden() {
        return Boolean(this.node && this.node.itemType !== 'root' && !this.node.field?.required);
    },
    get dropDirection() {
        const d = this.designer?.dropInfo;
        if (!d || d.target !== this.node)
            return '';
        return d.align || '';
    },
    toggleExpand() {
        if (this.node) {
            this.node.treeExpanded = !this.node.treeExpanded;
            this.designer?.notifyLayoutTick?.();
        }
    },
    toggleHidden() {
        if (!this.canToggleHidden)
            return;
        this.node.hidden = !this.node.hidden;
        this.designer?.notifyLayoutTick?.();
    },
    onRowTap(e) {
        if (this.node)
            this.designer?.selectLayoutNode?.(this.node, Boolean(e?.ctrlKey || e?.metaKey));
    },
    onDragStart(e) {
        if (!this.node || this.node.itemType === 'root') {
            e?.preventDefault?.();
            return;
        }
        this.designer?.beginDragNode?.(this.node, e);
    },
    onDragEnd() {
        this.designer?.endDragNode?.();
    },
    onDragOver(e) {
        if (!this.node || this.node.itemType === 'root')
            return;
        this.designer?.hoverDragNode?.(this.node, e.currentTarget, e);
    },
    onDragLeave() {
        this.designer?.leaveDragNode?.(this.node);
    },
    onDrop(e) {
        if (!this.node || this.node.itemType === 'root')
            return;
        this.designer?.dropOnNode?.(this.node, e);
    },
});
