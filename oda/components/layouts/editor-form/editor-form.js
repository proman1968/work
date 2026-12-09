import '../../structure/controls.js';
import '../../icon/icon.js';
import '../../structure/property-grid/property-grid.js';
import { CONTROLS, controlOf } from '../../structure/controls-map.js';
import {
    LayoutTreeModel,
    inferFieldSpan,
    fieldMinWidthPx,
    isFullWidthNode,
    isVerticalStretchNode,
    detectDropAlign,
} from '../layout-designer/layout-designer.js';

/** Типы полей (паритет FORM_SPEC_TYPES + Table как текстовый, DateTime с временем, File). */
export const EDITOR_FIELD_TYPES = ['String', 'Password', 'Url', 'Email', 'Tel', 'Text', 'Number', 'Date', 'DateTime', 'Boolean', 'Color', 'Select', 'Radio', 'Table', 'Link', 'Struct', 'File'];

const WORK_FIELD_TYPE_MAP = Object.freeze({
    string: 'String',
    password: 'Password',
    url: 'Url',
    email: 'Email',
    tel: 'Tel',
    text: 'Text',
    number: 'Number',
    money: 'Number',
    integer: 'Number',
    int: 'Number',
    boolean: 'Boolean',
    bool: 'Boolean',
    color: 'Color',
    date: 'Date',
    datetime: 'DateTime',
    timestamp: 'DateTime',
    time: 'DateTime',
    select: 'Select',
    enum: 'Select',
    radio: 'Radio',
    table: 'Table',
    array: 'Table',
    link: 'Link',
    ref: 'Link',
    struct: 'Struct',
    structure: 'Struct',
    file: 'File',
});

function normalizeEditorType(f) {
    if (f?.table === true)
        return 'Table';
    if (EDITOR_FIELD_TYPES.includes(f?.type))
        return f.type;
    const raw = String(f?.type || '').trim();
    if (raw.startsWith('/'))
        return 'Link';
    return WORK_FIELD_TYPE_MAP[raw.toLowerCase()] || 'String';
}

/** Умная дефолтная ширина поля в 12-колоночной сетке (как в классическом ODANT). */
export function defaultFieldSpan(field) {
    return inferFieldSpan(field);
}

/** Минимальные ограничения и эластичность элемента сетки по описанию поля. */
export function fieldSizingStyle(item) {
    if (!item || typeof item !== 'object')
        return { minWidth: '100%', flex: '1 1 100%', maxWidth: '100%' };
    const f = item.field || item;
    const span = Number(item.span) || inferFieldSpan(f);
    if (isFullWidthNode({ itemType: item.kind === 'header' || item.kind === 'divider' ? item.kind : '', span, field: f }))
        return { minWidth: '100%', flex: '1 1 100%', maxWidth: '100%' };
    const minW = fieldMinWidthPx({ field: f, span }, false);
    return {
        minWidth: minW ? `min(100%, ${minW}px)` : '100%',
        flex: `${span} 1 ${minW || 240}px`,
        maxWidth: '100%',
    };
}

function cleanField(f, seen) {
    if (!f || typeof f !== 'object')
        return null;
    const id = String(f.id || '').trim();
    if (!id || seen.has(id))
        return null;
    seen.add(id);
    const rawType = String(f.type || '').trim().toLowerCase();
    const type = normalizeEditorType(f);
    const field = {
        id,
        label: String(f.label || id).trim(),
        type,
        required: f.required === true,
        placeholder: String(f.placeholder || ''),
    };
    if (typeof f.hint === 'string' && f.hint.trim())
        field.hint = f.hint.trim();
    if (f.secret)
        field.secret = f.secret;
    if (rawType === 'money' || f.formatMoney === true)
        field.formatMoney = true;
    if (f.width !== undefined)
        field.width = f.width;
    if (f.span || f.colSpan)
        field.span = inferFieldSpan(f);
    if (f.disabled === true)
        field.disabled = true;
    if (f.readonly === true)
        field.readonly = true;
    const cat = typeof f.catalog === 'string' && f.catalog.trim()
        ? f.catalog.trim()
        : (typeof (f.targetPath || f.target) === 'string' && (f.targetPath || f.target).trim() ? (f.targetPath || f.target).trim() : (typeof f.type === 'string' && f.type.startsWith('/') ? f.type : ''));
    if (cat)
        field.catalog = cat;
    if (f.analytic === true)
        field.analytic = true;
    const rawList = f.list !== undefined ? f.list : ((type !== 'Select' && type !== 'Radio') ? (f.items ?? f.options) : undefined);
    if (rawList !== undefined && rawList !== null && rawList !== '') {
        field.list = rawList;
        if (f.allowOther !== undefined)
            field.allowOther = Boolean(f.allowOther);
    }
    if (type === 'Select' || type === 'Radio') {
        const rawOpts = Array.isArray(f.options) ? f.options : (Array.isArray(f.values) ? f.values : (Array.isArray(f.items) ? f.items : (Array.isArray(f.list) ? f.list : [])));
        field.options = rawOpts
            .map(o => o && typeof o === 'object' ? { value: o.value ?? o.id ?? '', label: o.label ?? o.value ?? o.id ?? '', desc: o.desc || '' } : { value: String(o ?? ''), label: String(o ?? '') })
            .filter(o => o && String(o.value ?? '').trim() !== '')
            .map(o => ({
                value: String(o.value).trim(),
                label: String(o.label || o.value).trim(),
                desc: String(o.desc || ''),
            }));
        if (!field.options.length)
            return null;
        if (f.other && typeof f.other === 'object') {
            field.other = {
                value: String(f.other.value ?? '').trim(),
                label: String(f.other.label || 'Свой ответ').trim(),
            };
        }
        else if (f.other === true) {
            field.other = { value: '', label: 'Свой ответ' };
        }
    }
    const rawChildren = Array.isArray(f.children) ? f.children : (type === 'Struct' && Array.isArray(f.fields) ? f.fields : null);
    if (rawChildren) {
        const childSeen = new Set();
        field.children = rawChildren.map(c => cleanField(c, childSeen)).filter(Boolean);
    }
    const rawCols = type === 'Table' ? (Array.isArray(f.columns) ? f.columns : (Array.isArray(f.fields) ? f.fields : null)) : null;
    if (rawCols) {
        const colSeen = new Set();
        field.columns = rawCols.map(c => {
            const clean = cleanField(c, colSeen);
            if (!clean)
                return null;
            if (typeof c?.calc === 'string' && c.calc.trim())
                clean.calc = c.calc.trim();
            if (c?.total === true)
                clean.total = true;
            if (c?.readonly === true)
                clean.readonly = true;
            return clean;
        }).filter(Boolean);
    }
    return field;
}

/**
 * Канонические поля из metadata. Входы:
 * - массив полей
 * - { title, fields: [...] } (parseFormSpec / normalizeFormSpec)
 * - { FIELDS: [...] } / { STATIC: [...] } / объект с METADATA
 * kind: 'auto' (STATIC при наличии, иначе FIELDS) | 'static' | 'fields'.
 */
export function normalizeEditorFields(meta, kind = 'auto') {
    let title = '';
    let list = [];
    if (Array.isArray(meta)) {
        list = meta;
    }
    else if (meta && typeof meta === 'object') {
        title = String(meta.title || meta.label || '');
        if (Array.isArray(meta.fields))
            list = meta.fields;
        else if (Array.isArray(meta.STATIC) && (kind !== 'fields') && (kind === 'static' || meta.STATIC.length || !Array.isArray(meta.FIELDS)))
            list = meta.STATIC;
        else if (Array.isArray(meta.FIELDS))
            list = meta.FIELDS;
        else if (meta.METADATA && typeof meta.METADATA === 'object') {
            const md = meta.METADATA;
            if (kind === 'static')
                list = Array.isArray(md.STATIC) ? md.STATIC : (Array.isArray(md.FIELDS) ? md.FIELDS : []);
            else if (kind === 'fields')
                list = Array.isArray(md.FIELDS) ? md.FIELDS : [];
            else if (Array.isArray(md.STATIC) && md.STATIC.length)
                list = md.STATIC;
            else if (Array.isArray(md.FIELDS))
                list = md.FIELDS;
            else if (Array.isArray(md.fields))
                list = md.fields;
            else
                list = Object.entries(md).map(([id, d]) => Object.assign({ id }, d));
        }
        else {
            const entries = Object.entries(meta).filter(([k]) => !['title', 'label'].includes(k));
            if (entries.length && entries.every(([, d]) => d && typeof d === 'object' && 'type' in d))
                list = entries.map(([id, d]) => Object.assign({ id }, d));
        }
    }
    const seen = new Set();
    const fields = (Array.isArray(list) ? list : []).map(f => cleanField(f, seen)).filter(Boolean);
    return { title, fields };
}

function isEmpty(v) {
    return v === undefined || v === null || (typeof v === 'string' && !v.trim());
}

ODA({
    is: 'oda-editor-form',
    template: /*html*/`
    <style>
        :host {
            @apply --vertical;
            @apply --flex;
            width: 100%;
            min-height: 0;
            min-width: 0;
            overflow: hidden;
            box-sizing: border-box;
            @apply --light;
        }
        .form-title {
            @apply --no-flex;
            font-size: 14px;
            font-weight: 700;
            padding: 8px 14px 2px;
        }
        .designer-toolbar {
            @apply --horizontal;
            @apply --no-flex;
            align-items: center;
            flex-wrap: wrap;
            gap: 6px;
            padding: 6px 12px;
            background: var(--subtle-background);
            border-bottom: 1px solid var(--accent-color);
            font-size: 12px;
        }
        .designer-title {
            font-weight: 700;
            color: var(--accent-color);
            margin-right: 4px;
        }
        .designer-btn {
            display: inline-flex;
            align-items: center;
            gap: 4px;
            padding: 3px 9px;
            font-size: 12px;
            font-weight: 600;
            border: 1px solid var(--border-color);
            border-radius: 5px;
            background: var(--content-background);
            color: var(--content-color);
            cursor: pointer;
        }
        .designer-btn:hover:not(:disabled) {
            border-color: var(--accent-color);
            background: var(--accent-soft);
            color: var(--accent-color);
        }
        .designer-btn:disabled {
            opacity: 0.45;
            cursor: default;
        }
        .designer-workspace {
            @apply --flex;
            min-height: 0;
            min-width: 0;
            overflow: hidden;
        }
        .designer-side {
            @apply --vertical;
            @apply --no-flex;
            width: 240px;
            min-width: 180px;
            max-width: 300px;
            border-right: 1px solid var(--border-color);
            background: var(--content-background);
            overflow: hidden;
        }
        .designer-side.right {
            width: 260px;
            border-right: none;
            border-left: 1px solid var(--border-color);
        }
        .side-header {
            @apply --horizontal;
            @apply --no-flex;
            align-items: center;
            justify-content: space-between;
            padding: 6px 10px;
            font-size: 11.5px;
            font-weight: 700;
            color: var(--muted-color);
            background: var(--subtle-background);
            border-bottom: 1px solid var(--subtle-border);
            text-transform: uppercase;
            letter-spacing: 0.03em;
        }
        .side-scroll {
            @apply --vertical;
            @apply --flex;
            min-height: 0;
            overflow: auto;
            padding: 6px;
        }
        .canvas-scroll {
            @apply --vertical;
            @apply --flex;
            min-height: 0;
            min-width: 0;
            overflow-x: hidden;
            overflow-y: auto;
            padding: 8px 14px;
            gap: 8px;
            box-sizing: border-box;
        }
        .root-nodes {
            @apply --vertical;
            @apply --flex;
            gap: 8px;
            width: 100%;
            min-height: 0;
            box-sizing: border-box;
        }
        @media (max-width: 900px) {
            .designer-side.right {
                display: none;
            }
        }
        @media (max-width: 680px) {
            .designer-side {
                display: none;
            }
        }
    </style>
    <div class="form-title" ~if="title && !hideTitle">{{title}}</div>
    <div class="designer-toolbar" ~if="designMode">
        <span class="designer-title">Дизайнер формы:</span>
        <button type="button" class="designer-btn" :disabled="!canGroupSelected" title="Объединить выбранные элементы в группу (Ctrl+клик — мультивыбор)" @tap="groupSelected()">+ Группа</button>
        <button type="button" class="designer-btn" :disabled="!canUngroupSelected" title="Разгруппировать выбранную группу или блок" @tap="ungroupSelected()">Разгруппировать</button>
        <button type="button" class="designer-btn" :disabled="!primarySelected || primarySelected.itemType === 'root'" title="Добавить вкладку" @tap="addTabToSelected()">+ Вкладка</button>
        <button type="button" class="designer-btn" title="Добавить заголовок раздела" @tap="addHeaderToSelected()">+ Метка</button>
        <button type="button" class="designer-btn" title="Добавить разделитель" @tap="addDividerToSelected()">+ Разделитель</button>
        <button type="button" class="designer-btn" ~if="canToggleSelectedVisibility" @tap="toggleSelectedVisibility()">{{primarySelected?.hidden ? 'Показать' : 'Скрыть'}}</button>
        <div class="flex"></div>
        <button type="button" class="designer-btn" @tap="resetLayout()">По умолчанию</button>
        <button type="button" class="designer-btn" @tap="designMode = false">Готово</button>
    </div>
    <div class="designer-workspace" ~class="{ horizontal: designMode, vertical: !designMode }">
        <div class="designer-side" ~if="designMode && rootNode">
            <div class="side-header">
                <span>Структура</span>
            </div>
            <div class="side-scroll">
                <oda-layout-designer-tree-node :node="rootNode" :designer="this"></oda-layout-designer-tree-node>
            </div>
        </div>
        <div class="canvas-scroll" ~style="{ '--form-label-width': labelColumnWidth }">
            <div class="root-nodes">
                <oda-editor-form-node ~for="visibleRootNodes"
                    :node="$for.item"
                    :data="data"
                    :field-errors="fieldErrors"
                    :readonly="readonly"
                    :design-mode="designMode"
                    :designer="this"
                    :layout-version="layoutVersion"
                    :is-row-start="true"
                    ~class="{ flex: isNodeStretch($for.item) }"></oda-editor-form-node>
            </div>
        </div>
        <div class="designer-side right" ~if="designMode">
            <div class="side-header">
                <span>Свойства</span>
            </div>
            <div class="side-scroll" style="padding: 0;">
                <oda-property-grid ~if="primarySelected" :inspected="primarySelected.inspector" style="flex: 1;"></oda-property-grid>
                <div ~if="!primarySelected" style="padding: 12px; color: var(--muted-color); font-size: 12px;">Выберите поле, группу или блок для настройки свойств.</div>
            </div>
        </div>
    </div>
    `,
    $pdp: {
        get formDesigner() {
            return this;
        },
    },
    metadata: null,
    data: {},
    fieldErrors: null,
    readonly: {
        $def: false,
        $type: Boolean,
        $attr: true,
    },
    hideTitle: {
        $def: false,
        $type: Boolean,
        $attr: true,
    },
    designMode: {
        $def: false,
        $type: Boolean,
        $attr: true,
        set(n) {
            if (!n) {
                this.selectedNodes = [];
                this.dropInfo = { target: null, align: '' };
                this.dragNodes = [];
            }
        },
    },
    layoutKey: '',
    layoutVersion: 0,
    selectedNodes: [],
    dragNodes: [],
    dropInfo: { target: null, align: '' },

    attached() {
        if (typeof ResizeObserver === 'function' && !this._ro) {
            this._ro = new ResizeObserver(() => this._syncRowStarts());
            this._ro.observe(this);
        }
        this._syncRowStarts();
    },
    detached() {
        this._ro?.disconnect?.();
        this._ro = null;
    },
    onRender() {
        this._syncRowStarts();
    },
    $listeners: {
        resize() {
            this._syncRowStarts();
        },
    },

    get effectiveLayoutKey() {
        return this.layoutKey || this.metadata?.path || this.metadata?.cid || this.metadata?.title || '';
    },
    get spec() {
        if (this._specSrc !== this.metadata) {
            this._specSrc = this.metadata;
            this._specCache = normalizeEditorFields(this.metadata);
        }
        return this._specCache;
    },
    get title() {
        return this.spec?.title || '';
    },
    get fields() {
        return this.spec?.fields || [];
    },
    get defaultLayoutSpec() {
        return this.metadata?.LAYOUT || this.metadata?.layout || this.metadata?.METADATA?.LAYOUT || null;
    },
    get treeModel() {
        void this.layoutVersion;
        const fields = this.fields;
        const key = this.effectiveLayoutKey;
        const def = this.defaultLayoutSpec;
        if (!this._treeModel || this._treeModelFields !== fields || this._treeModelKey !== key || this._treeModelDef !== def) {
            this._treeModelFields = fields;
            this._treeModelKey = key;
            this._treeModelDef = def;
            this._treeModel = new LayoutTreeModel({
                fields,
                defaultLayout: def,
                layoutKey: key,
                onChange: () => { this.layoutVersion++; },
            });
        }
        return this._treeModel;
    },
    get rootNode() {
        void this.layoutVersion;
        return this.treeModel?.root || null;
    },
    get visibleRootNodes() {
        void this.layoutVersion;
        const nodes = this.rootNode?.items || [];
        return this.designMode ? nodes : nodes.filter(n => !n.hidden);
    },
    get primarySelected() {
        return this.selectedNodes?.[0] || null;
    },
    get canGroupSelected() {
        return (this.selectedNodes || []).some(n => n && n.itemType !== 'root');
    },
    get canUngroupSelected() {
        const s = this.primarySelected;
        return Boolean(s && (s.itemType === 'group' || s.itemType === 'block'));
    },
    get canToggleSelectedVisibility() {
        const s = this.primarySelected;
        return Boolean(s && s.itemType !== 'root' && !s.field?.required);
    },
    get labelColumnWidth() {
        let maxLen = 10;
        const walk = (nodes) => {
            for (const n of nodes || []) {
                if (n.hidden)
                    continue;
                if (n.field && n.field.type !== 'Table' && n.field.type !== 'Struct') {
                    const lbl = String(n.label || n.field.label || n.field.id || '').trim();
                    const len = lbl.length + (n.field.required ? 3 : 1);
                    if (len > maxLen)
                        maxLen = len;
                }
                if (n.items?.length)
                    walk(n.items);
            }
        };
        walk(this.rootNode?.items || []);
        const px = Math.min(185, Math.max(115, Math.round(maxLen * 7.2 + 12)));
        return `${px}px`;
    },

    isNodeStretch(node) {
        return isVerticalStretchNode(node);
    },

    notifyLayoutTick() {
        this.layoutVersion++;
    },

    selectLayoutNode(node, multi = false) {
        if (!node)
            return;
        if (!multi || !this.selectedNodes?.length) {
            this.selectedNodes = [node];
            return;
        }
        const firstLayer = this.selectedNodes[0]?.layerId;
        if (node.layerId !== firstLayer || node.itemType === 'root') {
            this.selectedNodes = [node];
            return;
        }
        if (this.selectedNodes.includes(node))
            this.selectedNodes = this.selectedNodes.filter(x => x !== node);
        else
            this.selectedNodes = [...this.selectedNodes, node];
    },

    beginDragNode(node, e) {
        if (!this.designMode || !node || node.itemType === 'root') {
            e?.preventDefault?.();
            return;
        }
        if (!this.selectedNodes.includes(node))
            this.selectedNodes = [node];
        this.dragNodes = [...this.selectedNodes];
        this.dropInfo = { target: null, align: '' };
        try {
            if (e?.dataTransfer) {
                e.dataTransfer.effectAllowed = 'move';
                e.dataTransfer.setData('text/plain', node.name || '');
            }
        } catch { /* ignore */ }
    },

    endDragNode() {
        this.dragNodes = [];
        this.dropInfo = { target: null, align: '' };
    },

    canDropOn(targetNode) {
        if (!this.designMode || !targetNode || !this.dragNodes?.length)
            return false;
        if (targetNode.itemType === 'root')
            return false;
        const src = this.dragNodes;
        if (src.some(s => s === targetNode || s.isAncestorOf(targetNode)))
            return false;
        return src[0].layerId === targetNode.layerId;
    },

    hoverDragNode(targetNode, el, e) {
        if (!this.canDropOn(targetNode))
            return;
        e?.preventDefault?.();
        e?.stopPropagation?.();
        const align = detectDropAlign(el, e);
        if (align && (this.dropInfo?.target !== targetNode || this.dropInfo?.align !== align)) {
            this.dropInfo = { target: targetNode, align };
        }
    },

    leaveDragNode(targetNode) {
        if (this.dropInfo?.target === targetNode)
            this.dropInfo = { target: null, align: '' };
    },

    dropOnNode(targetNode, e) {
        e?.preventDefault?.();
        e?.stopPropagation?.();
        const align = this.dropInfo?.target === targetNode ? this.dropInfo.align : detectDropAlign(e?.currentTarget, e);
        const dragged = [...(this.dragNodes || [])];
        this.endDragNode();
        if (!this.canDropOn(targetNode) && (!dragged.length || !targetNode))
            return;
        if (dragged.some(s => s === targetNode || s.isAncestorOf(targetNode)))
            return;
        if (dragged[0]?.layerId !== targetNode.layerId)
            return;
        const created = this.treeModel.addBlock({
            target: targetNode,
            items: dragged,
            align: align || 'left',
            inside: targetNode.itemType === 'tab',
        });
        if (created)
            this.selectedNodes = [created];
    },

    groupSelected() {
        const items = (this.selectedNodes || []).filter(n => n && n.itemType !== 'root');
        if (!items.length)
            return;
        const label = typeof prompt === 'function' ? prompt('Название группы:', 'Группа') : 'Группа';
        if (label === null)
            return;
        const grp = this.treeModel.group(items, String(label).trim() || 'Группа');
        if (grp)
            this.selectedNodes = [grp];
    },

    ungroupSelected() {
        const s = this.primarySelected;
        if (!s || (s.itemType !== 'group' && s.itemType !== 'block'))
            return;
        const next = this.treeModel.ungroup(s);
        this.selectedNodes = next && next.itemType !== 'root' ? [next] : [];
    },

    addTabToSelected() {
        const s = this.primarySelected;
        if (!s || s.itemType === 'root')
            return;
        const label = typeof prompt === 'function' ? prompt('Название новой вкладки:', '') : '';
        if (label === null)
            return;
        const tab = this.treeModel.addTab(s, String(label).trim() || undefined);
        if (tab)
            this.selectedNodes = [tab];
    },

    addHeaderToSelected() {
        const lbl = typeof prompt === 'function' ? prompt('Текст заголовка / метки:', 'Раздел') : 'Раздел';
        if (!lbl)
            return;
        const node = this.treeModel.addHeader(this.primarySelected || this.rootNode, String(lbl).trim());
        if (node)
            this.selectedNodes = [node];
    },

    addDividerToSelected() {
        const node = this.treeModel.addDivider(this.primarySelected || this.rootNode);
        if (node)
            this.selectedNodes = [node];
    },

    toggleSelectedVisibility() {
        const s = this.primarySelected;
        if (!s || s.itemType === 'root' || s.field?.required)
            return;
        s.hidden = !s.hidden;
        this.layoutVersion++;
    },

    resetLayout() {
        this.selectedNodes = [];
        this.treeModel?.reset?.();
    },

    _syncRowStarts() {
        const run = () => {
            const containers = [this.$?.('.root-nodes')].filter(Boolean);
            const nodeEls = this.$$?.('oda-editor-form-node') || [];
            for (const ne of nodeEls) {
                const sub = ne.$?.('.block-row, .block-col, .group-body');
                if (sub)
                    containers.push(sub);
            }
            for (const box of containers) {
                const kids = [...(box.children || [])].filter(el => el.offsetParent !== null);
                if (!kids.length)
                    continue;
                let baseLeft = null;
                let prevTop = null;
                for (let i = 0; i < kids.length; i++) {
                    const el = kids[i];
                    const left = el.offsetLeft;
                    const top = el.offsetTop;
                    if (baseLeft === null || left < baseLeft)
                        baseLeft = left;
                    const isStart = i === 0 || Math.abs(left - baseLeft) <= 10 || (prevTop !== null && top > prevTop + 10);
                    el.isRowStart = isStart;
                    if (isStart)
                        el.setAttribute('data-row-start', '');
                    else
                        el.removeAttribute('data-row-start');
                    prevTop = top;
                }
            }
        };
        run();
        if (typeof requestAnimationFrame === 'function')
            requestAnimationFrame(run);
    },

    /** Снимок значений (не сама data — безопасно отдавать наружу). */
    get result() {
        return Object.assign({}, this.data || {});
    },
    /** Ошибки required: { fieldId: message }. Пусто — валидно. */
    get errors() {
        const errors = {};
        for (const f of this.fields) {
            if (f.required && isEmpty(this.data?.[f.id]))
                errors[f.id] = 'Обязательное поле';
        }
        return errors;
    },
    get isValid() {
        return !Object.keys(this.errors).length;
    },
    getFieldComponents() {
        const out = [];
        const walkNode = (el) => {
            if (!el)
                return;
            for (const f of el.$$?.('oda-editor-form-field') || [])
                out.push(f);
            for (const child of el.$$?.('oda-editor-form-node') || [])
                walkNode(child);
        };
        walkNode(this);
        return out;
    },
    validate() {
        for (const f of this.getFieldComponents())
            f.$?.('.field-control')?.validate?.();
        return this.isValid;
    },
});

ODA({
    is: 'oda-editor-form-node',
    imports: 'oda//icon',
    template: /*html*/`
    <style>
        :host {
            @apply --vertical;
            position: relative;
            min-width: 0;
            box-sizing: border-box;
            --item-label-width: auto;
        }
        :host([data-row-start]) {
            --item-label-width: var(--form-label-width, 155px);
        }
        :host([hidden-node]) {
            opacity: 0.45;
        }
        :host(.designing) {
            outline: 1px dashed color-mix(in oklch, var(--accent-color) 55%, transparent);
            border-radius: 4px;
            padding: 3px;
            cursor: grab;
        }
        :host(.selected) {
            outline: 2px solid var(--accent-color);
            background: color-mix(in oklch, var(--accent-color) 7%, var(--content-background));
        }
        :host([drop-to="left"])::before {
            content: ""; position: absolute; top: 0; bottom: 0; left: 0; width: 3px; z-index: 5; background: var(--success-color, #16a34a);
        }
        :host([drop-to="right"])::after {
            content: ""; position: absolute; top: 0; bottom: 0; right: 0; width: 3px; z-index: 5; background: var(--success-color, #16a34a);
        }
        :host([drop-to="top"])::before {
            content: ""; position: absolute; top: 0; left: 0; right: 0; height: 3px; z-index: 5; background: var(--success-color, #16a34a);
        }
        :host([drop-to="bottom"])::after {
            content: ""; position: absolute; bottom: 0; left: 0; right: 0; height: 3px; z-index: 5; background: var(--success-color, #16a34a);
        }
        .block-row {
            @apply --horizontal;
            flex-wrap: wrap;
            align-items: stretch;
            gap: 8px 14px;
            width: 100%;
            min-width: 0;
            box-sizing: border-box;
        }
        .block-col {
            @apply --vertical;
            gap: 8px;
            width: 100%;
            min-width: 0;
            box-sizing: border-box;
        }
        .group-box {
            @apply --vertical;
            border: 1px solid var(--subtle-border, var(--border-color));
            border-radius: 6px;
            background: var(--content-background);
            min-width: 0;
            box-sizing: border-box;
        }
        .group-head {
            @apply --horizontal;
            align-items: center;
            gap: 6px;
            padding: 6px 10px;
            font-size: 13px;
            font-weight: 700;
            color: var(--content-color);
            background: var(--subtle-background);
            border-bottom: 1px solid var(--subtle-border);
            cursor: pointer;
            user-select: none;
        }
        .group-box.collapsed .group-head {
            border-bottom: none;
        }
        .group-body {
            @apply --vertical;
            padding: 10px;
            gap: 8px;
            min-width: 0;
        }
        .tabs-strip {
            @apply --horizontal;
            @apply --no-flex;
            align-items: center;
            gap: 4px;
            border-bottom: 1px solid var(--border-color);
            padding: 0 4px;
            flex-wrap: wrap;
        }
        .tab-btn {
            @apply --horizontal;
            align-items: center;
            gap: 6px;
            padding: 6px 12px;
            font-size: 12.5px;
            font-weight: 600;
            border: 1px solid transparent;
            border-bottom: none;
            border-radius: 6px 6px 0 0;
            cursor: pointer;
            color: var(--muted-color);
            background: transparent;
            user-select: none;
        }
        .tab-btn.active {
            background: var(--content-background);
            color: var(--accent-color);
            border-color: var(--border-color);
            margin-bottom: -1px;
            padding-bottom: 7px;
        }
        .tab-close {
            font-size: 11px;
            opacity: 0.6;
        }
        .tab-close:hover {
            opacity: 1;
            color: var(--error-color);
        }
        .tab-content {
            @apply --vertical;
            padding: 10px 4px 4px;
            gap: 8px;
            min-width: 0;
        }
        .header-box {
            font-size: 13.5px;
            font-weight: 700;
            color: var(--content-color);
            padding: 6px 2px 3px;
            border-bottom: 1px solid var(--border-color);
        }
        .divider-box {
            height: 1px;
            margin: 6px 0;
            background: var(--border-color);
        }
        .design-tag {
            @apply --horizontal;
            align-items: center;
            gap: 4px;
            font-size: 10.5px;
            font-weight: 600;
            color: var(--accent-color);
            padding: 1px 4px 2px;
            user-select: none;
        }
    </style>

    <!-- Режим блока (horizontal / vertical) -->
    <div ~if="node?.itemType === 'block'"
        ~class="{ 'block-col': isVerticalBlock, vertical: isVerticalBlock, 'block-row': !isVerticalBlock, horizontal: !isVerticalBlock, flex: true }">
        <div class="design-tag" ~if="designMode && isVerticalBlock">
            <oda-icon icon="icons:view-agenda" icon-size="12"></oda-icon>
            <span>{{node?.label}}</span>
        </div>
        <oda-editor-form-node ~for="visibleChildren"
            :node="$for.item"
            :data="data"
            :field-errors="fieldErrors"
            :readonly="readonly"
            :design-mode="designMode"
            :designer="designer"
            :layout-version="layoutVersion"
            :is-row-start="isVerticalBlock || $for.index === 0"
            ~style="childFlexStyle($for.item, isVerticalBlock || $for.index === 0)"
            ~class="{ flex: isChildStretch($for.item) }"></oda-editor-form-node>
    </div>

    <!-- Режим группы / подгруппы -->
    <div ~if="node?.itemType === 'group'" class="group-box flex" ~class="{ collapsed: node?.collapsed }">
        <div class="group-head" ~style="{ color: node?.textColor || '' }" @tap.stop="toggleGroupCollapse()">
            <oda-icon :icon="node?.collapsed ? 'icons:chevron-right' : 'icons:expand-more'" icon-size="16"></oda-icon>
            <span>{{node?.label}}</span>
        </div>
        <div class="group-body flex" ~if="!node?.collapsed">
            <oda-editor-form-node ~for="visibleChildren"
                :node="$for.item"
                :data="data"
                :field-errors="fieldErrors"
                :readonly="readonly"
                :design-mode="designMode"
                :designer="designer"
                :layout-version="layoutVersion"
                :is-row-start="true"
                ~class="{ flex: isChildStretch($for.item) }"></oda-editor-form-node>
        </div>
    </div>

    <!-- Режим вкладок -->
    <div ~if="node?.itemType === 'tabs'" class="vertical flex" style="min-width: 0;">
        <div class="tabs-strip">
            <div class="tab-btn" ~for="visibleChildren" ~class="{ active: activeTab === $for.item }"
                @tap.stop="selectTab($for.item)">
                <span>{{$for.item.label}}</span>
                <span ~if="designMode" class="tab-close" title="Удалить вкладку" @tap.stop="removeTab($for.item)">✕</span>
            </div>
            <button ~if="designMode" type="button" class="tab-btn" title="Добавить вкладку" @tap.stop="addTab()">+</button>
        </div>
        <div class="tab-content flex" ~if="activeTab">
            <oda-editor-form-node ~for="activeTabChildren"
                :node="$for.item"
                :data="data"
                :field-errors="fieldErrors"
                :readonly="readonly"
                :design-mode="designMode"
                :designer="designer"
                :layout-version="layoutVersion"
                :is-row-start="true"
                ~class="{ flex: isChildStretch($for.item) }"></oda-editor-form-node>
        </div>
    </div>

    <!-- Заголовок / разделитель -->
    <div ~if="node?.itemType === 'header'" class="header-box">{{node?.label}}</div>
    <div ~if="node?.itemType === 'divider'" class="divider-box"></div>

    <!-- Обычное поле или Struct -->
    <oda-editor-form-field ~if="isFieldNode"
        class="flex"
        :field="effectiveField"
        :data="data"
        :field-errors="fieldErrors"
        :readonly="readonly"
        :node="node"
        :design-mode="designMode"
        :designer="designer"
        :layout-version="layoutVersion"></oda-editor-form-field>
    `,
    node: null,
    data: null,
    fieldErrors: null,
    readonly: false,
    designMode: false,
    designer: null,
    layoutVersion: 0,
    isRowStart: {
        $type: Boolean,
        $attr: true,
        $def: false,
    },

    get isFieldNode() {
        const t = this.node?.itemType;
        return Boolean(this.node && (!t || t === 'field') && this.node.field);
    },
    get effectiveField() {
        const f = this.node?.field;
        if (!f)
            return null;
        if (this.node.label && this.node.label !== f.label)
            return { ...f, label: this.node.label };
        return f;
    },
    get isVerticalBlock() {
        return this.node?.align === 'top' || this.node?.align === 'bottom';
    },
    get visibleChildren() {
        void this.layoutVersion;
        const list = this.node?.items || [];
        return this.designMode ? list : list.filter(c => !c.hidden);
    },
    get activeTab() {
        void this.layoutVersion;
        return this.node?.focusedTab || this.visibleChildren[0] || null;
    },
    get activeTabChildren() {
        void this.layoutVersion;
        const list = this.activeTab?.items || [];
        return this.designMode ? list : list.filter(c => !c.hidden);
    },
    dropTo: {
        $attr: true,
        get() {
            const d = this.designer?.dropInfo;
            if (!this.designMode || !d || d.target !== this.node)
                return '';
            return d.align || '';
        },
    },
    hiddenNode: {
        $attr: true,
        get() {
            return Boolean(this.designMode && this.node?.hidden);
        },
    },
    draggable: {
        $attr: true,
        get() {
            return this.designMode ? 'true' : 'false';
        },
    },

    onRender() {
        this.classList.toggle('designing', Boolean(this.designMode));
        this.classList.toggle('selected', Boolean(this.designMode && this.designer?.selectedNodes?.includes(this.node)));
    },

    childFlexStyle(child, isStart) {
        if (!child || this.isVerticalBlock)
            return { width: '100%', minWidth: '0' };
        const span = Math.max(1, Math.min(12, Number(child.span) || 6));
        const minW = fieldMinWidthPx(child, Boolean(isStart));
        if (!minW || isFullWidthNode(child))
            return { flex: '1 1 100%', minWidth: '100%', maxWidth: '100%' };
        return {
            flex: `${span} 1 ${minW}px`,
            minWidth: `min(100%, ${minW}px)`,
            maxWidth: '100%',
        };
    },
    isChildStretch(child) {
        return isVerticalStretchNode(child);
    },
    toggleGroupCollapse() {
        if (!this.node)
            return;
        this.node.collapsed = !this.node.collapsed;
        this.designer?.notifyLayoutTick?.();
    },
    selectTab(tab) {
        if (!this.node || !tab)
            return;
        this.node.focusedTab = tab;
        if (this.designMode)
            this.designer?.selectLayoutNode?.(tab, false);
        this.designer?.notifyLayoutTick?.();
    },
    addTab() {
        if (this.node)
            this.designer?.treeModel?.addTab?.(this.node);
    },
    removeTab(tab) {
        if (tab)
            this.designer?.treeModel?.removeTab?.(tab);
    },

    $listeners: {
        click(e) {
            if (!this.designMode || !this.node)
                return;
            e.stopPropagation();
            this.designer?.selectLayoutNode?.(this.node, Boolean(e.ctrlKey || e.metaKey));
        },
        dragstart(e) {
            if (!this.designMode || !this.node) {
                e?.preventDefault?.();
                return;
            }
            e.stopPropagation();
            this.designer?.beginDragNode?.(this.node, e);
        },
        dragend() {
            this.designer?.endDragNode?.();
        },
        dragover(e) {
            if (!this.designMode || !this.node)
                return;
            this.designer?.hoverDragNode?.(this.node, this, e);
        },
        dragleave() {
            if (this.designMode && this.node)
                this.designer?.leaveDragNode?.(this.node);
        },
        drop(e) {
            if (!this.designMode || !this.node)
                return;
            this.designer?.dropOnNode?.(this.node, e);
        },
    },
});

ODA({
    is: 'oda-editor-form-field',
    template: /*html*/`
    <style>
        :host {
            @apply --horizontal;
            width: 100%;
            min-width: 0;
            box-sizing: border-box;
        }
        .field-row {
            display: flex;
            flex-direction: row;
            align-items: center;
            gap: 6px;
            width: 100%;
            min-width: 0;
            font-size: 13px;
            box-sizing: border-box;
        }
        .field-row.multiline {
            align-items: flex-start;
        }
        .field-row.multiline .field-label {
            padding-top: 5px;
        }
        .field-label {
            flex: 0 0 auto;
            width: var(--item-label-width, auto);
            min-width: var(--item-label-width, auto);
            max-width: var(--item-label-width, 185px);
            font-size: 13px;
            font-weight: 500;
            color: light-dark(#374151, #cbd5e1);
            white-space: nowrap;
            overflow: hidden;
            text-overflow: ellipsis;
            user-select: none;
            line-height: 1.35;
        }
        .editor-box {
            @apply --vertical;
            flex: 1 1 110px;
            min-width: 0;
            overflow: hidden;
        }
        .field-block > .editor-box {
            flex: 1 1 auto;
            min-height: 0;
            min-width: 0;
            overflow: visible;
        }
        .field-control {
            width: 100%;
            min-width: 0;
            min-height: 28px;
            box-sizing: border-box;
        }
        .field-row.invalid .field-control {
            border-color: var(--error-color, #dc2626) !important;
        }
        .field-block {
            @apply --vertical;
            @apply --flex;
            gap: 4px;
            width: 100%;
            min-width: 0;
            min-height: 0;
            margin-top: 2px;
            box-sizing: border-box;
        }
        .block-header {
            @apply --horizontal;
            @apply --no-flex;
            align-items: center;
            gap: 4px;
            font-size: 13.5px;
            font-weight: 700;
            color: var(--accent-color, #1d4ed8);
            padding: 2px 0;
            user-select: none;
        }
        .children-box {
            @apply --vertical;
            padding: 8px 10px;
            border: 1px solid var(--border-color);
            border-radius: 4px;
            gap: 8px;
            width: 100%;
            box-sizing: border-box;
        }
        .req {
            color: var(--error-color, #dc2626);
        }
        .field-error {
            color: var(--error-color, #dc2626);
            font-size: smaller;
            padding: 2px 4px 0;
        }
        .field-hint {
            color: var(--muted-color, #6b7280);
            font-size: 11.5px;
            line-height: 1.35;
            padding: 2px 4px 0;
        }
    </style>
    <div class="field-row" ~if="!isBlockField" ~class="{ invalid: hasError, multiline: field?.type === 'Text' }">
        <label class="field-label" :title="label">{{label}}<span class="req" ~if="required"> *</span>:</label>
        <div class="editor-box">
            <div class="field-control" ~is="editor" :value="data?.[field.id]" @value-changed="onFieldValueChanged($event)" :field :meta="field" :list="field?.list" :at="data?.time || ''" :allow-other="field?.allowOther !== undefined ? !!field.allowOther : (editor === 'oda-combobox-input' ? true : !!field.other)" :borderless="false" dense no-header :readonly="Boolean(readonly || field?.readonly || field?.disabled)" :disabled="Boolean(field?.disabled)"></div>
            <div class="field-hint" ~if="field?.hint && !serverError">{{field.hint}}</div>
            <div class="field-error" ~if="serverError">{{serverError}}</div>
        </div>
    </div>
    <div class="field-block" ~if="isBlockField" ~class="{ invalid: hasError }">
        <div class="block-header" ~style="{ cursor: children?.length ? 'pointer' : 'default' }" @click="children?.length && (expanded = !expanded)">
            <oda-icon ~if="children?.length" :icon="expanded ? 'icons:chevron-right:90' : 'icons:chevron-right'" icon-size="18"></oda-icon>
            <span>{{label}}<span class="req" ~if="required"> *</span></span>
        </div>
        <div class="editor-box">
            <div ~if="field?.type !== 'Struct'" class="flex" ~is="editor" :value="data?.[field.id]" @value-changed="onFieldValueChanged($event)" :field :meta="field" :list="field?.list" :at="data?.time || ''" :allow-other="field?.allowOther !== undefined ? !!field.allowOther : (editor === 'oda-combobox-input' ? true : !!field.other)" :borderless="false" no-header :readonly="Boolean(readonly || field?.readonly || field?.disabled)" :disabled="Boolean(field?.disabled)"></div>
            <div ~if="children?.length && expanded" class="children-box">
                <oda-editor-form-node ~for="visibleSubNodes"
                    :node="$for.item"
                    :data="subData"
                    :field-errors="fieldErrors"
                    :readonly="readonly"
                    :design-mode="designMode"
                    :designer="designer"
                    :layout-version="layoutVersion"
                    :is-row-start="true"></oda-editor-form-node>
            </div>
            <div class="field-error" ~if="serverError">{{serverError}}</div>
        </div>
    </div>
    `,
    field: null,
    data: null,
    fieldErrors: null,
    readonly: {
        $def: false,
        $type: Boolean,
        $attr: true,
    },
    node: null,
    designMode: false,
    designer: null,
    layoutVersion: 0,
    pathPrefix: '',
    expanded: true,

    get isBlockField() {
        const t = this.field?.type;
        return t === 'Table' || t === 'Struct' || Boolean(this.children?.length);
    },
    get visibleSubNodes() {
        void this.layoutVersion;
        const list = this.node?.items || [];
        return this.designMode ? list : list.filter(n => !n.hidden);
    },
    get fullPath() {
        const id = this.field?.id || '';
        return this.pathPrefix && id ? `${this.pathPrefix}.${id}` : id;
    },
    get serverError() {
        const map = this.fieldErrors;
        if (!map || typeof map !== 'object')
            return '';
        const fp = this.fullPath;
        const id = this.field?.id || '';
        if (fp && map[fp])
            return String(map[fp]);
        if (id && map[id])
            return String(map[id]);
        if (fp) {
            const bracket = fp + '[';
            const sub = [];
            for (const [k, v] of Object.entries(map)) {
                if (k.startsWith(bracket) && v)
                    sub.push(`${k.slice(fp.length)}: ${v}`);
            }
            if (sub.length)
                return sub.join('; ');
        }
        return '';
    },
    get subData() {
        if (!this.data || typeof this.data !== 'object')
            return {};
        if (this.field?.type === 'Struct' && this.field.id) {
            if (!this.data[this.field.id] || typeof this.data[this.field.id] !== 'object' || Array.isArray(this.data[this.field.id]))
                this.data[this.field.id] = {};
            return this.data[this.field.id];
        }
        return this.data;
    },
    get editor() {
        return controlOf(CONTROLS, this.field);
    },
    get label() {
        return this.field?.label || this.field?.id || '';
    },
    get required() {
        return this.field?.required === true;
    },
    get children() {
        return this.field?.children || [];
    },
    get hasError() {
        return !!this.serverError || (this.required && isEmpty(this.data?.[this.field?.id]));
    },
    onFieldValueChanged(e) {
        if (!this.isConnected || this.readonly || this.field?.readonly || this.field?.disabled)
            return;
        e.stopPropagation();
        const ctrl = e.currentTarget;
        const val = e.detail ? e.detail.value : (ctrl?.type === 'checkbox' ? ctrl.checked : ctrl?.value);
        if (this.data && this.field?.id) {
            if (this.data[this.field.id] === val)
                return;
            this.data[this.field.id] = val;
            this.fire('change', { id: this.field.id, value: val, label: ctrl?.text || '' });
        }
    },
});
