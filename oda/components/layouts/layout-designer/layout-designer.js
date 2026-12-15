/**
 * oda-layout-designer — иерархическая модель раскладки форм.
 *
 * Архитектура:
 * - Дерево узлов: `root` → `block` (horizontal/vertical), `group` (вложенные группы/подгруппы),
 *   `tabs` / `tab` (вкладки), `header` (разделительный заголовок), `divider`, `field` (поле METADATA).
 * - Персональные правки сохраняются как последовательность действий (`actions`) и состояний (`states`)
 *   поверх исходной раскладки из METADATA/LAYOUT: новые поля из METADATA автоматически подхватываются
 *   и не теряются при обновлении схемы класса.
 * - Drag & Drop по 4 сторонам (`left` / `right` / `top` / `bottom`) и контекстное меню на каждом контейнере.
 */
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
    if (type === 'Date' || type === 'DateTime' || type === 'Number' || type === 'Boolean' || type === 'Color' || type === 'Button' || COMPACT_FIELD_RE.test(id))
        return 4;
    return 6;
}

export function fieldMinWidthPx(node, isRowStart = false) {
    if (!node || typeof node !== 'object')
        return 260;
    const t = node.itemType;
    if (t === 'group' || t === 'tabs' || t === 'tab' || t === 'header' || t === 'divider')
        return 0;
    if (node.fullWidth === true)
        return 0;
    const customMin = parseInt(node.minWidth || '', 10);
    if (Number.isFinite(customMin) && customMin > 0)
        return customMin;
    if (t === 'block') {
        const kids = (node.items || []).filter(k => !k.hidden);
        if (!kids.length)
            return 220;
        if (kids.some(k => isFullWidthNode(k)))
            return 0;
        if (node.align === 'top' || node.align === 'bottom')
            return Math.max(...kids.map((k, idx) => fieldMinWidthPx(k, idx === 0)));
        return Math.max(220, Math.min(...kids.map(k => fieldMinWidthPx(k, false))));
    }
    const f = node.field || {};
    const type = String(f.type || 'String');
    const id = String(f.id || '').trim();
    const span = Number(node.span) || inferFieldSpan(f);
    if (type === 'Table' || type === 'Text' || type === 'Struct' || Boolean(f.children?.length) || FULL_WIDTH_FIELD_RE.test(id) || span >= 12)
        return 0;
    if (type === 'Boolean')
        return 210;
    if (type === 'Button')
        return 190;
    if (type === 'Date' || type === 'DateTime')
        return 260;
    if (type === 'Number' || type === 'Color' || COMPACT_FIELD_RE.test(id) || span <= 4)
        return 240;
    return isRowStart ? 300 : 300;
}

export function isFullWidthNode(node) {
    if (!node)
        return true;
    const t = node.itemType;
    if (t === 'group' || t === 'tabs' || t === 'tab' || t === 'header' || t === 'divider')
        return true;
    if (node.fullWidth === true)
        return true;
    if (node.minWidth || node.maxWidth)
        return false;
    if (t === 'block') {
        const kids = (node.items || []).filter(k => !k.hidden);
        return kids.some(k => isFullWidthNode(k));
    }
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
    if (node.itemType === 'field' || !node.itemType)
        return node.field?.type === 'Table';
    if (node.itemType === 'group' || node.itemType === 'tab')
        return (node.items || []).some(c => !c.hidden && isVerticalStretchNode(c));
    if (node.itemType === 'tabs') {
        const active = node.focusedTab || (node.items || []).find(c => !c.hidden);
        return Boolean(active && isVerticalStretchNode(active));
    }
    if (node.itemType === 'block')
        return (node.items || []).some(c => !c.hidden && isVerticalStretchNode(c));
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

        for (const childData of items) {
            if (childData instanceof LayoutNode) {
                childData._owner = this;
                childData._root = this._root;
                this._items.push(childData);
            }
        }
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
        if (val === undefined || val === null || val === '') {
            if (host._settings.states[this._name]) {
                delete host._settings.states[this._name][prop];
                if (!Object.keys(host._settings.states[this._name]).length)
                    delete host._settings.states[this._name];
            }
            host._persist();
            return;
        }
        host._settings.states[this._name] ??= {};
        host._settings.states[this._name][prop] = val;
        host._persist();
    }

    _inheritedProp(prop, fallback = '') {
        let cur = this;
        while (cur) {
            const v = cur._state?.[prop];
            if (v !== undefined && v !== null && v !== '')
                return v;
            cur = cur._owner;
        }
        return fallback;
    }

    get ownLabelWidth() {
        const v = this._state?.labelWidth;
        return v !== undefined && v !== null ? String(v).trim() : '';
    }
    get labelWidth() {
        return this.ownLabelWidth;
    }
    get effectiveLabelWidth() {
        return String(this._inheritedProp('labelWidth', '') || '');
    }
    set labelWidth(v) {
        if (v === undefined || v === null || String(v).trim() === '') {
            this._setState('labelWidth', undefined);
            return;
        }
        const s = String(v).trim().toLowerCase();
        if (s === 'auto') {
            this._setState('labelWidth', 'auto');
            return;
        }
        const num = parseInt(s, 10);
        if (Number.isFinite(num) && num > 0) {
            const clamped = Math.max(40, Math.min(480, num));
            this._setState('labelWidth', `${clamped}px`);
        }
    }

    get ownLabelPosition() {
        const v = this._state?.labelPosition;
        return v === 'left' || v === 'top' ? v : '';
    }
    get labelPosition() {
        return this.ownLabelPosition;
    }
    get effectiveLabelPosition() {
        return this._inheritedProp('labelPosition', 'left');
    }
    set labelPosition(v) {
        if (!v) {
            this._setState('labelPosition', undefined);
            return;
        }
        if (v === 'left' || v === 'top')
            this._setState('labelPosition', v);
    }

    get ownLabelAlign() {
        const v = this._state?.labelAlign;
        return v === 'left' || v === 'right' ? v : '';
    }
    get labelAlign() {
        return this.ownLabelAlign;
    }
    get effectiveLabelAlign() {
        return this._inheritedProp('labelAlign', 'left');
    }
    set labelAlign(v) {
        if (!v) {
            this._setState('labelAlign', undefined);
            return;
        }
        if (v === 'left' || v === 'right')
            this._setState('labelAlign', v);
    }

    get ownDensity() {
        const v = this._state?.density;
        return ['compact', 'normal', 'spacious'].includes(v) ? v : '';
    }
    get density() {
        return this.ownDensity;
    }
    get effectiveDensity() {
        return this._inheritedProp('density', 'normal');
    }
    set density(v) {
        if (!v) {
            this._setState('density', undefined);
            return;
        }
        if (['compact', 'normal', 'spacious'].includes(v))
            this._setState('density', v);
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

    get fullWidth() {
        return this._state?.fullWidth === true;
    }
    set fullWidth(v) {
        this._setState('fullWidth', v ? true : undefined);
    }

    get minWidth() {
        const v = this._state?.minWidth;
        return v !== undefined && v !== null ? String(v).trim() : '';
    }
    set minWidth(v) {
        if (v === undefined || v === null || String(v).trim() === '') {
            this._setState('minWidth', undefined);
            return;
        }
        const num = parseInt(String(v).trim(), 10);
        if (Number.isFinite(num) && num > 0) {
            const clamped = Math.max(60, Math.min(1200, num));
            this._setState('minWidth', `${clamped}px`);
        }
    }

    get maxWidth() {
        const v = this._state?.maxWidth;
        return v !== undefined && v !== null ? String(v).trim() : '';
    }
    set maxWidth(v) {
        if (v === undefined || v === null || String(v).trim() === '') {
            this._setState('maxWidth', undefined);
            return;
        }
        const num = parseInt(String(v).trim(), 10);
        if (Number.isFinite(num) && num > 0) {
            const clamped = Math.max(80, Math.min(1600, num));
            this._setState('maxWidth', `${clamped}px`);
        }
    }

    get widthMode() {
        if (this.fullWidth)
            return 'full';
        if (this.minWidth || this.maxWidth)
            return 'custom';
        return 'auto';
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

    get expression() {
        if (this._state && 'expression' in this._state)
            return String(this._state.expression || '');
        return String(this._field?.expression || '');
    }
    set expression(v) {
        const s = String(v ?? '').trim();
        const base = String(this._field?.expression || '').trim();
        this._setState('expression', s === base ? undefined : s);
    }

    get when() {
        if (this._state && 'when' in this._state)
            return String(this._state.when || '');
        return String(this._field?.when || '');
    }
    set when(v) {
        const s = String(v ?? '').trim();
        const base = String(this._field?.when || '').trim();
        this._setState('when', s === base ? undefined : s);
    }

    get buttonMethod() {
        if (this._state && 'method' in this._state)
            return String(this._state.method || '');
        return String(this._field?.method || '');
    }
    set buttonMethod(v) {
        const s = String(v ?? '').trim();
        const base = String(this._field?.method || '').trim();
        this._setState('method', s === base ? undefined : s);
    }

    get buttonIcon() {
        if (this._state && 'icon' in this._state)
            return String(this._state.icon || '');
        return String(this._field?.icon || '');
    }
    set buttonIcon(v) {
        const s = String(v ?? '').trim();
        const base = String(this._field?.icon || '').trim();
        this._setState('icon', s === base ? undefined : s);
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

    get layerId() {
        let cur = this._owner;
        while (cur) {
            if (cur === this._root)
                return 'ROOT';
            if ((!cur._itemType || cur._itemType === 'field') && cur._field?.type === 'Struct')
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
    constructor({ fields = [], defaultLayout = null, layoutKey = '', deferPersist = false, onChange = null }) {
        this.fields = Array.isArray(fields) ? fields : [];
        this.defaultLayout = defaultLayout;
        this.layoutKey = String(layoutKey || '');
        this.deferPersist = Boolean(deferPersist);
        this.onChange = typeof onChange === 'function' ? onChange : null;
        this._settings = this.deferPersist
            ? {
                actions: [],
                states: (defaultLayout && typeof defaultLayout === 'object' && !Array.isArray(defaultLayout) && defaultLayout.states && typeof defaultLayout.states === 'object')
                    ? JSON.parse(JSON.stringify(defaultLayout.states))
                    : {},
            }
            : readDesignSettings(this.layoutKey);
        this._dirty = false;
        this._seq = 0;
        this.root = null;
        this.rebuild();
    }

    get isDirty() {
        return Boolean(this._dirty);
    }

    _nextName(prefix) {
        let idx = ++this._seq;
        while (this.root?.findNode(`${prefix}${idx}`))
            idx = ++this._seq;
        return `${prefix}${idx}`;
    }

    _persist() {
        this._dirty = true;
        if (!this.deferPersist)
            writeDesignSettings(this.layoutKey, this._settings);
        this.onChange?.();
    }

    exportLayout() {
        const serialize = (nodes) => (nodes || []).map(n => {
            if (!n)
                return null;
            if (n.itemType === 'group' || n.itemType === 'block' || n.itemType === 'tabs' || n.itemType === 'tab') {
                return {
                    kind: n.itemType,
                    name: n.name,
                    ...(n._baseLabel ? { label: n._baseLabel } : {}),
                    ...(n._baseSpan && n._baseSpan !== 12 ? { span: n._baseSpan } : {}),
                    ...(n._baseAlign ? { align: n._baseAlign } : {}),
                    items: serialize(n._items),
                };
            }
            if (n.itemType === 'header' || n.itemType === 'divider' || n.itemType === 'spacer') {
                return {
                    kind: n.itemType,
                    name: n.name,
                    ...(n._baseLabel ? { label: n._baseLabel } : {}),
                    ...(n._baseSpan ? { span: n._baseSpan } : {}),
                };
            }
            return {
                id: n.field?.id || n.name,
                ...(n._baseSpan ? { span: n._baseSpan } : {}),
            };
        }).filter(Boolean);
        const items = serialize(this.root?._items || []);
        const states = this._settings?.states && Object.keys(this._settings.states).length
            ? JSON.parse(JSON.stringify(this._settings.states))
            : undefined;
        return states ? { items, states } : items;
    }

    commitLayout() {
        const exported = this.exportLayout();
        this.defaultLayout = exported;
        this._settings = {
            actions: [],
            states: (exported && !Array.isArray(exported) && exported.states)
                ? JSON.parse(JSON.stringify(exported.states))
                : {},
        };
        this._dirty = false;
        if (this.layoutKey)
            writeDesignSettings(this.layoutKey, null);
        this.rebuild();
        return exported;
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
            const subNodes = f.children.map(c => this._buildFieldNode(c));
            for (const sub of subNodes) {
                sub._owner = node;
                node._items.push(sub);
            }
        }
        return node;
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
                    for (const c of children) {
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

        for (const node of initialNodes) {
            node._owner = this.root;
            this.root._items.push(node);
        }
    }

    rebuild() {
        this._buildInitialTree();
        for (const act of this._settings.actions || [])
            this._applyAction(act, false);
    }

    getHiddenNodes() {
        const list = [];
        const walk = (node) => {
            for (const c of node?._items || []) {
                if (c.hidden && c.itemType !== 'root')
                    list.push(c);
                if (c._items?.length)
                    walk(c);
            }
        };
        walk(this.root);
        return list;
    }

    _detachNode(node) {
        const owner = node?._owner;
        if (!owner)
            return;
        const idx = owner._items.indexOf(node);
        if (idx >= 0)
            owner._items.splice(idx, 1);
        node._owner = null;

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

                if ((target._itemType === 'tab' || target._itemType === 'group' || target._itemType === 'block') && act.inside) {
                    const targetIsVert = target._itemType === 'block' && (target.align === 'top' || target.align === 'bottom');
                    for (const m of itemNodes) {
                        this._detachNode(m);
                        m._owner = target;
                        target._items.push(m);
                    }
                    if (targetIsVert && !target._items.length)
                        target.align = 'top';
                    created = target;
                    break;
                }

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
            case 'addSpacer':
            case 'addHeader': {
                const target = this.root.findNode(act.target) || this.root;
                const owner = target === this.root ? this.root : (target._itemType === 'group' || target._itemType === 'tab' || target._itemType === 'block' ? target : target._owner);
                if (!owner)
                    return null;
                const itemType = act.action === 'addHeader' ? 'header' : (act.action === 'addSpacer' ? 'spacer' : 'divider');
                const node = new LayoutNode({
                    name: act.itemName || this._nextName(itemType),
                    itemType,
                    label: act.label || (itemType === 'header' ? 'Раздел' : (itemType === 'spacer' ? 'Отступ' : '')),
                    span: itemType === 'spacer' ? (act.span || 4) : 12,
                    owner,
                    root: this.root,
                });
                if (target !== owner && owner._items.includes(target))
                    owner._items.splice(owner._items.indexOf(target) + 1, 0, node);
                else
                    owner._items.push(node);
                created = node;
            } break;

            case 'addContainer': {
                const target = this.root.findNode(act.target) || this.root;
                const isContainerTarget = target === this.root || target._itemType === 'group' || target._itemType === 'tab' || target._itemType === 'block';
                const owner = (act.inside && isContainerTarget) ? target : (target._owner || this.root);
                const kind = ['group', 'block', 'tabs'].includes(act.kind) ? act.kind : 'group';
                const align = kind === 'block' ? (['left', 'right', 'top', 'bottom'].includes(act.align) ? act.align : 'left') : '';
                const defaultLabel = kind === 'group'
                    ? 'Группа'
                    : (kind === 'tabs' ? 'Вкладки' : (align === 'top' || align === 'bottom' ? 'Колонка' : 'Строка'));
                const node = new LayoutNode({
                    name: act.containerName || this._nextName(kind),
                    itemType: kind,
                    label: act.label || defaultLabel,
                    span: 12,
                    align,
                    owner,
                    root: this.root,
                });
                if (kind === 'tabs') {
                    const tab1 = new LayoutNode({
                        name: act.firstTabName || this._nextName('tab'),
                        itemType: 'tab',
                        label: act.firstTabLabel || 'Вкладка 1',
                        span: 12,
                        owner: node,
                        root: this.root,
                    });
                    node._items.push(tab1);
                    node.focusedTab = tab1;
                }
                if (!act.inside && target !== owner && owner._items.includes(target))
                    owner._items.splice(owner._items.indexOf(target) + 1, 0, node);
                else
                    owner._items.push(node);
                created = node;
            } break;

            case 'removeNode': {
                const target = this.root.findNode(act.target);
                if (!target || !target._owner || target === this.root)
                    return null;
                const removableDecor = ['header', 'divider', 'spacer'].includes(target._itemType);
                const removableEmptyContainer = ['group', 'block', 'tabs'].includes(target._itemType) && target._items.length === 0;
                if (!removableDecor && !removableEmptyContainer)
                    return null;
                const owner = target._owner;
                const idx = owner._items.indexOf(target);
                if (idx >= 0)
                    owner._items.splice(idx, 1);
                target._owner = null;
                created = owner;
            } break;

            case 'moveOrder': {
                const target = this.root.findNode(act.target);
                const owner = target?._owner;
                if (!target || !owner)
                    return null;
                const list = owner._items;
                const idx = list.indexOf(target);
                if (idx < 0)
                    return null;
                let nextIdx = idx;
                if (act.dir === 'up') nextIdx = Math.max(0, idx - 1);
                else if (act.dir === 'down') nextIdx = Math.min(list.length - 1, idx + 1);
                else if (act.dir === 'top') nextIdx = 0;
                else if (act.dir === 'bottom') nextIdx = list.length - 1;
                if (nextIdx === idx)
                    return target;
                list.splice(idx, 1);
                list.splice(nextIdx, 0, target);
                created = target;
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

    addSpacer(target, span = 4) {
        const targetName = typeof target === 'string' ? target : target?.name;
        return this._applyAction({
            action: 'addSpacer',
            target: targetName || 'ROOT',
            span,
            itemName: this._nextName('spacer'),
        }, true);
    }

    addContainer({ target = 'ROOT', kind = 'group', label = '', align = 'left', inside = true } = {}) {
        const targetName = typeof target === 'string' ? target : (target?.name || 'ROOT');
        return this._applyAction({
            action: 'addContainer',
            target: targetName,
            kind,
            label,
            align,
            inside: Boolean(inside),
            containerName: this._nextName(kind),
            firstTabName: kind === 'tabs' ? this._nextName('tab') : undefined,
        }, true);
    }

    removeNode(target) {
        const targetName = typeof target === 'string' ? target : target?.name;
        if (!targetName)
            return null;
        return this._applyAction({ action: 'removeNode', target: targetName }, true);
    }

    moveOrder(target, dir = 'up') {
        const targetName = typeof target === 'string' ? target : target?.name;
        if (!targetName)
            return null;
        return this._applyAction({ action: 'moveOrder', target: targetName, dir }, true);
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
    if (h > w * 1.5) {
        const vertZone = Math.min(72, Math.max(24, h * 0.22), h * 0.4);
        if (y < vertZone) return 'top';
        if (y > h - vertZone) return 'bottom';
        return x < w / 2 ? 'left' : 'right';
    }
    const sideZone = Math.min(90, Math.max(28, w * 0.22), w * 0.4);
    if (x < sideZone) return 'left';
    if (x > w - sideZone) return 'right';
    return y < h / 2 ? 'top' : 'bottom';
}
