import '../../structure/controls.js';
import '../../icon/icon.js';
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
    const raw = String(f?.type || '').trim();
    let norm = 'String';
    if (EDITOR_FIELD_TYPES.includes(f?.type))
        norm = f.type;
    else if (raw.startsWith('/'))
        norm = 'Link';
    else if (raw)
        norm = WORK_FIELD_TYPE_MAP[raw.toLowerCase()] || 'String';
    if (f?.secret && (!raw || norm === 'String'))
        return 'Password';
    return norm;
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

const GROUP_COLOR_CHOICES = [
    { label: 'По умолчанию', value: '' },
    { label: 'Акцент темы', value: 'var(--accent-color)' },
    { label: 'Синий', value: 'light-dark(#1d4ed8, #60a5fa)' },
    { label: 'Зелёный', value: 'light-dark(#15803d, #4ade80)' },
    { label: 'Оранжевый', value: 'light-dark(#c2410c, #fb923c)' },
    { label: 'Фиолетовый', value: 'light-dark(#7e22ce, #c084fc)' },
    { label: 'Красный', value: 'light-dark(#b91c1c, #f87171)' },
];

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
            background: var(--light-background);
            color: var(--light-color, var(--content-color));
        }
        .form-title {
            @apply --no-flex;
            font-size: 14px;
            font-weight: 700;
            padding: 8px 14px 2px;
        }
        .canvas-scroll {
            @apply --vertical;
            @apply --flex;
            min-height: 0;
            min-width: 0;
            overflow-x: hidden;
            overflow-y: auto;
            padding: var(--form-pad, 10px 14px);
            gap: var(--form-gap-row, 8px);
            box-sizing: border-box;
        }
        .root-nodes {
            @apply --vertical;
            @apply --flex;
            gap: var(--form-gap-row, 8px);
            width: 100%;
            min-height: 0;
            box-sizing: border-box;
        }
    </style>
    <div class="form-title" ~if="title && !hideTitle">{{title}}</div>
    <div class="canvas-scroll" ~style="canvasStyle" @contextmenu.prevent.stop="onCanvasContextMenu($event)" @dragover="hoverRootDrag($event)" @drop="dropOnRoot($event)">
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
    light: {
        $def: true,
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
    get autoLabelColumnWidth() {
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
    get labelColumnWidth() {
        void this.layoutVersion;
        const own = this.rootNode?.ownLabelWidth;
        if (own && own !== 'auto')
            return own;
        if (own === 'auto')
            return 'auto';
        return this.autoLabelColumnWidth;
    },
    get canvasStyle() {
        void this.layoutVersion;
        const root = this.rootNode;
        const lw = this.labelColumnWidth;
        const ownLw = root?.ownLabelWidth || '';
        const lAlign = root?.effectiveLabelAlign || 'left';
        const density = root?.effectiveDensity || 'normal';
        const densityMap = {
            compact: { row: '4px', col: '10px', pad: '6px 10px' },
            normal: { row: '8px', col: '14px', pad: '10px 14px' },
            spacious: { row: '14px', col: '20px', pad: '14px 18px' },
        }[density] || { row: '8px', col: '14px', pad: '10px 14px' };
        const st = {
            '--form-label-width': lw,
            '--form-label-align': lAlign,
            '--item-label-align': lAlign,
            '--form-gap-row': densityMap.row,
            '--form-gap-col': densityMap.col,
            '--form-pad': densityMap.pad,
        };
        if (ownLw && ownLw !== 'auto') {
            st['--item-label-width'] = ownLw;
            st['--item-label-max-width'] = ownLw;
        }
        else if (ownLw === 'auto') {
            st['--item-label-width'] = 'auto';
            st['--item-label-max-width'] = 'none';
        }
        return st;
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
            return this.dragNodes[0]?.layerId === 'ROOT';
        const src = this.dragNodes;
        if (src.some(s => s === targetNode || s.isAncestorOf(targetNode)))
            return false;
        return src[0].layerId === targetNode.layerId;
    },

    isNodeDropAllowed(targetNode) {
        if (!this.designMode || !this.dragNodes?.length || !targetNode || targetNode.itemType === 'root')
            return false;
        if (this.dragNodes.includes(targetNode))
            return false;
        return this.canDropOn(targetNode);
    },

    isNodeDropDenied(targetNode) {
        if (!this.designMode || !this.dragNodes?.length || !targetNode || targetNode.itemType === 'root')
            return false;
        if (this.dragNodes.includes(targetNode))
            return false;
        return !this.canDropOn(targetNode);
    },

    isLayerDropAllowed(layerId) {
        if (!this.designMode || !this.dragNodes?.length || !layerId)
            return false;
        return this.dragNodes[0]?.layerId === layerId;
    },

    isLayerDropDenied(layerId) {
        if (!this.designMode || !this.dragNodes?.length || !layerId)
            return false;
        return this.dragNodes[0]?.layerId !== layerId;
    },

    _isEmptyContainer(node) {
        if (!node || !['group', 'tab', 'block'].includes(node.itemType))
            return false;
        const list = node.items || [];
        return this.designMode ? list.length === 0 : !list.some(c => !c.hidden);
    },

    hoverDragNode(targetNode, el, e) {
        if (!this.designMode || !targetNode || !this.dragNodes?.length)
            return;
        e?.stopPropagation?.();
        if (!this.canDropOn(targetNode)) {
            if (e?.dataTransfer)
                e.dataTransfer.dropEffect = 'none';
            if (this.dropInfo?.target || this.dropInfo?.align)
                this.dropInfo = { target: null, align: '' };
            return;
        }
        e?.preventDefault?.();
        if (e?.dataTransfer)
            e.dataTransfer.dropEffect = 'move';
        const align = this._isEmptyContainer(targetNode) ? 'inside' : detectDropAlign(el, e);
        if (align && (this.dropInfo?.target !== targetNode || this.dropInfo?.align !== align))
            this.dropInfo = { target: targetNode, align };
    },

    hoverRootDrag(e) {
        if (!this.designMode || !this.dragNodes?.length)
            return;
        if (this.dragNodes[0]?.layerId !== 'ROOT') {
            if (e?.dataTransfer)
                e.dataTransfer.dropEffect = 'none';
            return;
        }
        e?.preventDefault?.();
        if (e?.dataTransfer)
            e.dataTransfer.dropEffect = 'move';
        if (this.dropInfo?.target)
            this.dropInfo = { target: null, align: '' };
    },

    dropOnRoot(e) {
        if (!this.designMode || !this.dragNodes?.length)
            return;
        e?.preventDefault?.();
        const dragged = [...(this.dragNodes || [])];
        this.endDragNode();
        if (!dragged.length || dragged[0]?.layerId !== 'ROOT')
            return;
        const last = (this.visibleRootNodes || []).at(-1);
        if (last && !dragged.includes(last) && !dragged.some(s => s.isAncestorOf(last))) {
            const created = this.treeModel.addBlock({ target: last, items: dragged, align: 'bottom', inside: false });
            if (created)
                this.selectedNodes = [created];
        }
    },

    leaveDragNode(targetNode) {
        if (this.dropInfo?.target === targetNode)
            this.dropInfo = { target: null, align: '' };
    },

    dropOnNode(targetNode, e) {
        e?.stopPropagation?.();
        const align = this.dropInfo?.target === targetNode ? this.dropInfo.align : detectDropAlign(e?.currentTarget, e);
        const dragged = [...(this.dragNodes || [])];
        const can = this.canDropOn(targetNode);
        this.endDragNode();
        if (!can || !dragged.length || !targetNode)
            return;
        e?.preventDefault?.();
        const inside = align === 'inside' || targetNode.itemType === 'tab' || this._isEmptyContainer(targetNode);
        const created = this.treeModel.addBlock({
            target: targetNode,
            items: dragged,
            align: inside ? 'bottom' : (align || 'left'),
            inside,
        });
        if (created)
            this.selectedNodes = [created];
    },

    async _ensureContainers() {
        if (typeof ODA.showMenu !== 'function')
            await import('../../containers/containers.js');
    },

    async _promptText(title, value = '') {
        await this._ensureContainers();
        if (typeof ODA.showPrompt === 'function') {
            try {
                const res = await ODA.showPrompt(title, { value });
                return res;
            } catch {
                return null;
            }
        }
        if (typeof prompt === 'function')
            return prompt(title, value);
        return null;
    },

    _menuPoint(e) {
        return e ? { clientX: e.clientX || 0, clientY: e.clientY || 0, target: e.target } : undefined;
    },

    onCanvasContextMenu(e) {
        if (!this.designMode)
            return;
        this.openDesignMenu(this.rootNode, e);
    },

    _calcMaxLabelWidth(node) {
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
        walk(node?.items || (node ? [node] : []));
        return Math.min(320, Math.max(100, Math.round(maxLen * 7.4 + 14)));
    },

    _nodeMenuTitle(target) {
        if (!target || target.itemType === 'root')
            return 'Раскладка формы';
        switch (target.itemType) {
            case 'block': {
                const isVert = target.align === 'top' || target.align === 'bottom';
                return `${isVert ? 'Колонка' : 'Строка'}: ${target.label}`;
            }
            case 'group': return `Группа: ${target.label}`;
            case 'tabs': return 'Вкладки';
            case 'tab': return `Вкладка: ${target.label}`;
            case 'header': return `Заголовок: ${target.label}`;
            case 'divider': return 'Разделитель';
            case 'spacer': return 'Пустой отступ';
            default: return `Поле: ${target.label}`;
        }
    },

    _labelWidthHint(node) {
        if (!node)
            return '';
        const own = node.ownLabelWidth;
        const eff = node.effectiveLabelWidth;
        if (own === 'auto')
            return 'Авто (задано здесь)';
        if (own)
            return `${own} (задано здесь)`;
        if (eff === 'auto')
            return 'Авто (наследуется)';
        if (eff)
            return `${eff} (наследуется)`;
        return node.itemType === 'root' ? `Авто (${this.autoLabelColumnWidth})` : 'Как у родителя';
    },

    async openDesignMenu(node, e) {
        if (!this.designMode)
            return;
        await this._ensureContainers();
        const anchor = this._menuPoint(e);
        const target = node || this.rootNode;
        if (target && target.itemType !== 'root' && !this.selectedNodes.includes(target))
            this.selectedNodes = [target];

        const items = [];
        const isRoot = !target || target.itemType === 'root';
        const isContainer = isRoot || ['block', 'group', 'tabs', 'tab'].includes(target.itemType);

        if (!isRoot) {
            if (target.owner && target.owner.itemType !== 'root') {
                items.push({
                    group: 'Навигация',
                    label: `Контейнер: ${target.owner.label}`,
                    icon: target.owner.icon || 'icons:view-column',
                    execute: () => setTimeout(() => this.openDesignMenu(target.owner, anchor), 20),
                });
            }
            items.push({
                group: 'Навигация',
                label: 'Раскладка всей формы…',
                icon: 'icons:dashboard',
                execute: () => setTimeout(() => this.openDesignMenu(this.rootNode, anchor), 20),
            });

            if (target.itemType !== 'divider' && target.itemType !== 'spacer') {
                items.push({
                    group: 'Элемент',
                    label: 'Переименовать…',
                    icon: 'editor:mode-edit',
                    execute: async () => {
                        const next = await this._promptText('Название элемента', target.label || '');
                        if (next !== null && String(next).trim()) {
                            target.label = String(next).trim();
                            this.layoutVersion++;
                        }
                    },
                });
            }

            if (target.itemType !== 'header' && target.itemType !== 'divider') {
                items.push({
                    group: 'Элемент',
                    label: `Ширина (${target.span}/12)…`,
                    icon: 'icons:aspect-ratio',
                    execute: () => setTimeout(() => this._openSpanMenu(target, anchor), 20),
                });
            }

            if (target.itemType === 'block') {
                const isVert = target.align === 'top' || target.align === 'bottom';
                items.push({
                    group: 'Контейнер',
                    label: isVert ? 'Направление: в строку (ряд)' : 'Направление: в колонку',
                    icon: isVert ? 'icons:view-column' : 'icons:view-agenda',
                    execute: () => {
                        target.align = isVert ? 'left' : 'top';
                        this.layoutVersion++;
                    },
                });
                if (target.items?.length) {
                    items.push({
                        group: 'Контейнер',
                        label: 'Выровнять ширину детей…',
                        icon: 'icons:view-module',
                        execute: () => setTimeout(() => this._openColumnsMenu(target, anchor), 20),
                    });
                }
                items.push({
                    group: 'Контейнер',
                    label: 'Разгруппировать блок',
                    icon: 'fontawesome:s-object-ungroup',
                    execute: () => {
                        const next = this.treeModel.ungroup(target);
                        this.selectedNodes = next && next.itemType !== 'root' ? [next] : [];
                    },
                });
                if (!target.items?.length) {
                    items.push({
                        group: 'Контейнер',
                        label: 'Удалить пустой блок',
                        icon: 'icons:delete',
                        execute: () => {
                            const next = this.treeModel.removeNode(target);
                            this.selectedNodes = next && next.itemType !== 'root' ? [next] : [];
                        },
                    });
                }
            }

            if (target.itemType === 'group') {
                items.push({
                    group: 'Группа',
                    label: target.collapsed ? 'Развернуть по умолчанию' : 'Свернуть по умолчанию',
                    icon: target.collapsed ? 'icons:expand-more' : 'icons:chevron-right',
                    execute: () => {
                        target.collapsed = !target.collapsed;
                        this.layoutVersion++;
                    },
                });
                items.push({
                    group: 'Группа',
                    label: 'Цвет заголовка…',
                    icon: 'editor:format-color-fill',
                    execute: () => setTimeout(() => this._openColorMenu(target, anchor), 20),
                });
                if (target.items?.length) {
                    items.push({
                        group: 'Группа',
                        label: 'Выровнять ширину детей…',
                        icon: 'icons:view-module',
                        execute: () => setTimeout(() => this._openColumnsMenu(target, anchor), 20),
                    });
                }
                items.push({
                    group: 'Группа',
                    label: '+ Добавить вкладку…',
                    icon: 'icons:tab',
                    execute: async () => {
                        const lbl = await this._promptText('Название вкладки', '');
                        if (lbl === null)
                            return;
                        const tab = this.treeModel.addTab(target, String(lbl).trim() || undefined);
                        if (tab)
                            this.selectedNodes = [tab];
                    },
                });
                items.push({
                    group: 'Группа',
                    label: 'Разгруппировать группу',
                    icon: 'fontawesome:s-object-ungroup',
                    execute: () => {
                        const next = this.treeModel.ungroup(target);
                        this.selectedNodes = next && next.itemType !== 'root' ? [next] : [];
                    },
                });
                if (!target.items?.length) {
                    items.push({
                        group: 'Группа',
                        label: 'Удалить пустую группу',
                        icon: 'icons:delete',
                        execute: () => {
                            const next = this.treeModel.removeNode(target);
                            this.selectedNodes = next && next.itemType !== 'root' ? [next] : [];
                        },
                    });
                }
            }

            if (target.itemType === 'tabs' || target.itemType === 'tab') {
                const tabTarget = target.itemType === 'tab' ? target : target.focusedTab;
                if (tabTarget) {
                    items.push({
                        group: 'Вкладки',
                        label: `Переименовать вкладку «${tabTarget.label}»…`,
                        icon: 'editor:mode-edit',
                        execute: async () => {
                            const lbl = await this._promptText('Название вкладки', tabTarget.label || '');
                            if (lbl !== null && String(lbl).trim()) {
                                tabTarget.label = String(lbl).trim();
                                this.layoutVersion++;
                            }
                        },
                    });
                }
                items.push({
                    group: 'Вкладки',
                    label: '+ Добавить вкладку…',
                    icon: 'icons:add',
                    execute: async () => {
                        const lbl = await this._promptText('Название вкладки', '');
                        if (lbl === null)
                            return;
                        const tab = this.treeModel.addTab(target, String(lbl).trim() || undefined);
                        if (tab)
                            this.selectedNodes = [tab];
                    },
                });
                if (tabTarget?.items?.length) {
                    items.push({
                        group: 'Вкладки',
                        label: 'Выровнять ширину детей…',
                        icon: 'icons:view-module',
                        execute: () => setTimeout(() => this._openColumnsMenu(tabTarget, anchor), 20),
                    });
                }
                if (tabTarget) {
                    items.push({
                        group: 'Вкладки',
                        label: `Удалить вкладку «${tabTarget.label}»`,
                        icon: 'icons:delete',
                        execute: () => {
                            this.treeModel.removeTab(tabTarget);
                        },
                    });
                }
            }
        }

        if (isContainer) {
            items.push({
                group: 'Оформление',
                label: 'Ширина подписей (labelWidth)…',
                hint: this._labelWidthHint(target),
                icon: 'editor:format-indent-increase',
                execute: () => setTimeout(() => this._openLabelWidthMenu(target, anchor), 20),
            });
            items.push({
                group: 'Оформление',
                label: 'Свойства оформления…',
                hint: 'Положение и выравнивание подписей, плотность',
                icon: 'icons:tune',
                execute: () => setTimeout(() => this._openStyleMenu(target, anchor), 20),
            });
            if (isRoot && target?.items?.length) {
                items.push({
                    group: 'Оформление',
                    label: 'Выровнять ширину верхних элементов…',
                    icon: 'icons:view-module',
                    execute: () => setTimeout(() => this._openColumnsMenu(target, anchor), 20),
                });
            }
        }
        else if (target.itemType !== 'header' && target.itemType !== 'divider' && target.itemType !== 'spacer') {
            items.push({
                group: 'Оформление',
                label: 'Оформление подписи…',
                hint: this._labelWidthHint(target),
                icon: 'icons:tune',
                execute: () => setTimeout(() => this._openStyleMenu(target, anchor), 20),
            });
        }

        if (!isRoot) {
            const siblings = target.owner?.items || [];
            const idx = siblings.indexOf(target);
            if (idx > 0) {
                items.push({
                    group: 'Действия',
                    label: 'Переместить выше / левее',
                    icon: 'icons:arrow-upward',
                    execute: () => { this.treeModel.moveOrder(target, 'up'); },
                });
            }
            if (idx >= 0 && idx < siblings.length - 1) {
                items.push({
                    group: 'Действия',
                    label: 'Переместить ниже / правее',
                    icon: 'icons:arrow-downward',
                    execute: () => { this.treeModel.moveOrder(target, 'down'); },
                });
            }

            const groupCandidates = (this.selectedNodes || []).filter(n => n && n.itemType !== 'root');
            const toGroup = groupCandidates.includes(target) && groupCandidates.length > 1 ? groupCandidates : [target];
            items.push({
                group: 'Действия',
                label: toGroup.length > 1 ? `Сгруппировать выделенные (${toGroup.length})…` : 'Поместить в группу…',
                icon: 'fontawesome:s-object-group',
                execute: async () => {
                    const lbl = await this._promptText('Название группы', 'Группа');
                    if (lbl === null)
                        return;
                    const grp = this.treeModel.group(toGroup, String(lbl).trim() || 'Группа');
                    if (grp)
                        this.selectedNodes = [grp];
                },
            });

            if (target.itemType !== 'group') {
                items.push({
                    group: 'Действия',
                    label: '+ Обернуть во вкладки…',
                    icon: 'icons:tab',
                    execute: async () => {
                        const lbl = await this._promptText('Название новой вкладки', '');
                        if (lbl === null)
                            return;
                        const tab = this.treeModel.addTab(target, String(lbl).trim() || undefined);
                        if (tab)
                            this.selectedNodes = [tab];
                    },
                });
            }

            if (['header', 'divider', 'spacer'].includes(target.itemType)) {
                items.push({
                    group: 'Действия',
                    label: 'Удалить элемент',
                    icon: 'icons:delete',
                    execute: () => {
                        const next = this.treeModel.removeNode(target);
                        this.selectedNodes = next && next.itemType !== 'root' ? [next] : [];
                    },
                });
            }
            else if (!target.field?.required) {
                items.push({
                    group: 'Действия',
                    label: target.hidden ? 'Показать элемент' : 'Скрыть элемент',
                    icon: target.hidden ? 'icons:visibility' : 'icons:visibility-off',
                    execute: () => {
                        target.hidden = !target.hidden;
                        this.layoutVersion++;
                    },
                });
            }
        }

        items.push({
            group: 'Добавить',
            label: '+ Добавить в раскладку…',
            hint: 'Группа, колонка, строка, вкладки, заголовок, отступ',
            icon: 'icons:add-box',
            execute: () => setTimeout(() => this._openAddMenu(target, anchor), 20),
        });

        const hiddenNodes = this.treeModel.getHiddenNodes();
        if (hiddenNodes.length) {
            items.push({
                group: 'Форма',
                label: `Показать скрытые (${hiddenNodes.length})…`,
                icon: 'icons:visibility',
                execute: () => setTimeout(() => this._openHiddenMenu(anchor), 20),
            });
        }
        items.push({
            group: 'Форма',
            label: 'Вернуть дизайн по умолчанию',
            icon: 'carbon:reset',
            execute: () => this.resetLayout(),
        });
        items.push({
            group: 'Форма',
            label: 'Завершить настройку',
            icon: 'icons:check',
            execute: () => { this.designMode = false; },
        });

        try {
            await ODA.showMenu({
                TITLE: { label: this._nodeMenuTitle(target) },
                iconSize: 18,
                items,
            }, anchor);
        } catch (err) {
            if (!(ODA.CancelError && err instanceof ODA.CancelError))
                console.warn(err);
        }
    },

    async _openStyleMenu(node, anchor) {
        if (!node)
            return;
        const posLabels = { left: 'Слева', top: 'Сверху' };
        const alignLabels = { left: 'По левому краю', right: 'По правому краю' };
        const densityLabels = { compact: 'Компактная', normal: 'Обычная', spacious: 'Свободная' };
        const isContainer = node.itemType === 'root' || ['block', 'group', 'tabs', 'tab'].includes(node.itemType);

        const items = [
            {
                label: 'Ширина подписей (labelWidth)…',
                hint: this._labelWidthHint(node),
                icon: 'editor:format-indent-increase',
                execute: () => setTimeout(() => this._openLabelWidthMenu(node, anchor), 20),
            },
            {
                label: 'Расположение подписей…',
                hint: node.ownLabelPosition
                    ? `${posLabels[node.ownLabelPosition]} (задано здесь)`
                    : `${posLabels[node.effectiveLabelPosition] || 'Слева'} (${node.itemType === 'root' ? 'по умолчанию' : 'наследуется'})`,
                icon: 'icons:vertical-align-top',
                execute: () => setTimeout(() => this._openLabelPosMenu(node, anchor), 20),
            },
            {
                label: 'Выравнивание подписей…',
                hint: node.ownLabelAlign
                    ? `${alignLabels[node.ownLabelAlign]} (задано здесь)`
                    : `${alignLabels[node.effectiveLabelAlign] || 'По левому краю'} (${node.itemType === 'root' ? 'по умолчанию' : 'наследуется'})`,
                icon: 'editor:format-align-right',
                execute: () => setTimeout(() => this._openLabelAlignMenu(node, anchor), 20),
            },
        ];
        if (isContainer) {
            items.push({
                label: 'Плотность отступов…',
                hint: node.ownDensity
                    ? `${densityLabels[node.ownDensity]} (задано здесь)`
                    : `${densityLabels[node.effectiveDensity] || 'Обычная'} (${node.itemType === 'root' ? 'по умолчанию' : 'наследуется'})`,
                icon: 'icons:view-compact',
                execute: () => setTimeout(() => this._openDensityMenu(node, anchor), 20),
            });
        }
        items.push({
            group: 'Назад',
            label: '← К меню элемента',
            icon: 'icons:arrow-back',
            execute: () => setTimeout(() => this.openDesignMenu(node, anchor), 20),
        });
        try {
            await ODA.showMenu({ TITLE: { label: `Оформление: ${node.label}` }, iconSize: 18, items }, anchor);
        } catch (err) {
            if (!(ODA.CancelError && err instanceof ODA.CancelError))
                console.warn(err);
        }
    },

    async _openLabelWidthMenu(node, anchor) {
        if (!node)
            return;
        const isRoot = node.itemType === 'root';
        const autoFitPx = this._calcMaxLabelWidth(node);
        const presets = [100, 120, 140, 160, 180, 210, 240];
        const items = [];
        if (!isRoot) {
            items.push({
                label: 'Как у родителя (сбросить)',
                hint: 'Наследовать сверху',
                value: '',
                execute: () => { node.labelWidth = ''; this.layoutVersion++; },
            });
        }
        items.push({
            label: 'Авто (по строке)',
            hint: 'Ширина по первому полю в строке',
            value: 'auto',
            execute: () => { node.labelWidth = 'auto'; this.layoutVersion++; },
        });
        items.push({
            label: `Одинаковая по самому длинному (${autoFitPx} px)`,
            hint: 'Зафиксировать для всех потомков',
            icon: 'icons:straighten',
            execute: () => { node.labelWidth = `${autoFitPx}px`; this.layoutVersion++; },
        });
        for (const px of presets) {
            items.push({
                group: 'Фиксированная ширина (наследуется)',
                label: `${px} px`,
                value: `${px}px`,
                execute: () => { node.labelWidth = `${px}px`; this.layoutVersion++; },
            });
        }
        items.push({
            group: 'Другое',
            label: 'Своё значение (px)…',
            icon: 'editor:mode-edit',
            execute: async () => {
                const cur = parseInt(node.effectiveLabelWidth || this.autoLabelColumnWidth, 10) || 160;
                const val = await this._promptText('Ширина подписей в px (40–480)', String(cur));
                if (val !== null && String(val).trim()) {
                    node.labelWidth = String(val).trim();
                    this.layoutVersion++;
                }
            },
        });
        try {
            await ODA.showMenu({
                TITLE: { label: `Ширина подписей: ${node.label}` },
                value: node.ownLabelWidth || '',
                iconSize: 18,
                items,
            }, anchor);
        } catch (err) {
            if (!(ODA.CancelError && err instanceof ODA.CancelError))
                console.warn(err);
        }
    },

    async _openLabelPosMenu(node, anchor) {
        if (!node)
            return;
        const isRoot = node.itemType === 'root';
        const items = [];
        if (!isRoot) {
            items.push({
                label: 'Как у родителя (сбросить)',
                value: '',
                execute: () => { node.labelPosition = ''; this.layoutVersion++; },
            });
        }
        items.push({
            label: 'Слева от поля',
            value: 'left',
            execute: () => { node.labelPosition = 'left'; this.layoutVersion++; },
        });
        items.push({
            label: 'Сверху над полем',
            value: 'top',
            execute: () => { node.labelPosition = 'top'; this.layoutVersion++; },
        });
        try {
            await ODA.showMenu({
                TITLE: { label: `Расположение подписей: ${node.label}` },
                value: node.ownLabelPosition || (isRoot ? 'left' : ''),
                iconSize: 18,
                items,
            }, anchor);
        } catch (err) {
            if (!(ODA.CancelError && err instanceof ODA.CancelError))
                console.warn(err);
        }
    },

    async _openLabelAlignMenu(node, anchor) {
        if (!node)
            return;
        const isRoot = node.itemType === 'root';
        const items = [];
        if (!isRoot) {
            items.push({
                label: 'Как у родителя (сбросить)',
                value: '',
                execute: () => { node.labelAlign = ''; this.layoutVersion++; },
            });
        }
        items.push({
            label: 'По левому краю',
            value: 'left',
            execute: () => { node.labelAlign = 'left'; this.layoutVersion++; },
        });
        items.push({
            label: 'По правому краю',
            value: 'right',
            execute: () => { node.labelAlign = 'right'; this.layoutVersion++; },
        });
        try {
            await ODA.showMenu({
                TITLE: { label: `Выравнивание подписей: ${node.label}` },
                value: node.ownLabelAlign || (isRoot ? 'left' : ''),
                iconSize: 18,
                items,
            }, anchor);
        } catch (err) {
            if (!(ODA.CancelError && err instanceof ODA.CancelError))
                console.warn(err);
        }
    },

    async _openDensityMenu(node, anchor) {
        if (!node)
            return;
        const isRoot = node.itemType === 'root';
        const items = [];
        if (!isRoot) {
            items.push({
                label: 'Как у родителя (сбросить)',
                value: '',
                execute: () => { node.density = ''; this.layoutVersion++; },
            });
        }
        items.push({
            label: 'Компактная',
            value: 'compact',
            execute: () => { node.density = 'compact'; this.layoutVersion++; },
        });
        items.push({
            label: 'Обычная',
            value: 'normal',
            execute: () => { node.density = 'normal'; this.layoutVersion++; },
        });
        items.push({
            label: 'Свободная',
            value: 'spacious',
            execute: () => { node.density = 'spacious'; this.layoutVersion++; },
        });
        try {
            await ODA.showMenu({
                TITLE: { label: `Плотность: ${node.label}` },
                value: node.ownDensity || (isRoot ? 'normal' : ''),
                iconSize: 18,
                items,
            }, anchor);
        } catch (err) {
            if (!(ODA.CancelError && err instanceof ODA.CancelError))
                console.warn(err);
        }
    },

    async _openAddMenu(target, anchor) {
        const ref = target || this.rootNode;
        const inside = ref === this.rootNode || ['group', 'tab', 'block'].includes(ref.itemType);
        const items = [
            {
                group: 'Контейнеры',
                label: '+ Группа…',
                icon: 'icons:folder-open',
                execute: async () => {
                    const lbl = await this._promptText('Название группы', 'Группа');
                    if (lbl === null)
                        return;
                    const n = this.treeModel.addContainer({ target: ref, kind: 'group', label: String(lbl).trim() || 'Группа', inside });
                    if (n)
                        this.selectedNodes = [n];
                },
            },
            {
                group: 'Контейнеры',
                label: '+ Колонка (вертикальный блок)',
                icon: 'icons:view-agenda',
                execute: () => {
                    const n = this.treeModel.addContainer({ target: ref, kind: 'block', align: 'top', label: 'Колонка', inside });
                    if (n)
                        this.selectedNodes = [n];
                },
            },
            {
                group: 'Контейнеры',
                label: '+ Строка (горизонтальный блок)',
                icon: 'icons:view-column',
                execute: () => {
                    const n = this.treeModel.addContainer({ target: ref, kind: 'block', align: 'left', label: 'Строка', inside });
                    if (n)
                        this.selectedNodes = [n];
                },
            },
            {
                group: 'Контейнеры',
                label: '+ Вкладки',
                icon: 'icons:tab',
                execute: () => {
                    const n = this.treeModel.addContainer({ target: ref, kind: 'tabs', label: 'Вкладки', inside });
                    if (n)
                        this.selectedNodes = [n];
                },
            },
            {
                group: 'Элементы',
                label: '+ Заголовок (метка)…',
                icon: 'editor:title',
                execute: async () => {
                    const lbl = await this._promptText('Текст заголовка / метки', 'Раздел');
                    if (lbl && String(lbl).trim()) {
                        const n = this.treeModel.addHeader(ref, String(lbl).trim());
                        if (n)
                            this.selectedNodes = [n];
                    }
                },
            },
            {
                group: 'Элементы',
                label: '+ Разделитель',
                icon: 'icons:remove',
                execute: () => {
                    const n = this.treeModel.addDivider(ref);
                    if (n)
                        this.selectedNodes = [n];
                },
            },
            {
                group: 'Элементы',
                label: '+ Пустой отступ',
                icon: 'icons:space-bar',
                execute: () => {
                    const n = this.treeModel.addSpacer(ref, 4);
                    if (n)
                        this.selectedNodes = [n];
                },
            },
        ];
        try {
            await ODA.showMenu({ TITLE: { label: 'Добавить в раскладку' }, iconSize: 18, items }, anchor);
        } catch (err) {
            if (!(ODA.CancelError && err instanceof ODA.CancelError))
                console.warn(err);
        }
    },

    async _openColumnsMenu(container, anchor) {
        if (!container?.items?.length)
            return;
        const setCols = (cols) => {
            if (container.itemType === 'block')
                container.align = cols === 1 ? 'top' : 'left';
            const span = Math.max(1, Math.round(12 / cols));
            for (const c of container.items) {
                if (c.itemType === 'header' || c.itemType === 'divider')
                    continue;
                c.span = span;
            }
            this.layoutVersion++;
        };
        const items = [
            { label: '1 в ряд (на всю ширину)', icon: 'icons:view-agenda', execute: () => setCols(1) },
            { label: '2 колонки (6/12)', icon: 'icons:view-column', execute: () => setCols(2) },
            { label: '3 колонки (4/12)', icon: 'icons:view-column', execute: () => setCols(3) },
            { label: '4 колонки (3/12)', icon: 'icons:view-module', execute: () => setCols(4) },
            {
                group: 'Сброс',
                label: 'Автоширина по типу полей',
                icon: 'carbon:reset',
                execute: () => {
                    for (const c of container.items) {
                        if (c.field)
                            c.span = inferFieldSpan(c.field);
                    }
                    this.layoutVersion++;
                },
            },
        ];
        try {
            await ODA.showMenu({ TITLE: { label: `Колонки: ${container.label}` }, iconSize: 18, items }, anchor);
        } catch (err) {
            if (!(ODA.CancelError && err instanceof ODA.CancelError))
                console.warn(err);
        }
    },

    async _openSpanMenu(node, anchor) {
        const spans = [2, 3, 4, 5, 6, 8, 9, 12];
        const items = [
            {
                label: 'Шире (+2)',
                icon: 'icons:add',
                execute: () => { node.span = Math.min(12, node.span + 2); this.layoutVersion++; },
            },
            {
                label: 'Узже (−2)',
                icon: 'icons:remove',
                execute: () => { node.span = Math.max(1, node.span - 2); this.layoutVersion++; },
            },
            {
                label: 'Чуть шире (+1)',
                icon: 'icons:add',
                execute: () => { node.span = Math.min(12, node.span + 1); this.layoutVersion++; },
            },
            {
                label: 'Чуть уже (−1)',
                icon: 'icons:remove',
                execute: () => { node.span = Math.max(1, node.span - 1); this.layoutVersion++; },
            },
            ...spans.map(s => ({
                group: 'Точная ширина',
                label: s === 12 ? 'На всю строку (12/12)' : `${s} из 12`,
                value: s,
                execute: () => { node.span = s; this.layoutVersion++; },
            })),
        ];
        try {
            await ODA.showMenu({ TITLE: { label: `Ширина: ${node.label}` }, value: node.span, iconSize: 18, items }, anchor);
        } catch (err) {
            if (!(ODA.CancelError && err instanceof ODA.CancelError))
                console.warn(err);
        }
    },

    async _openColorMenu(node, anchor) {
        const items = GROUP_COLOR_CHOICES.map(c => ({
            label: c.label,
            value: c.value,
            execute: () => { node.textColor = c.value; this.layoutVersion++; },
        }));
        try {
            await ODA.showMenu({ TITLE: { label: `Цвет заголовка: ${node.label}` }, value: node.textColor || '', iconSize: 18, items }, anchor);
        } catch (err) {
            if (!(ODA.CancelError && err instanceof ODA.CancelError))
                console.warn(err);
        }
    },

    async _openHiddenMenu(anchor) {
        const hiddenNodes = this.treeModel.getHiddenNodes();
        if (!hiddenNodes.length)
            return;
        const items = [
            {
                label: `Показать все (${hiddenNodes.length})`,
                icon: 'icons:visibility',
                execute: () => {
                    for (const n of hiddenNodes)
                        n.hidden = false;
                    this.layoutVersion++;
                },
            },
            ...hiddenNodes.map(n => ({
                group: 'Скрытые элементы',
                label: n.label || n.name,
                icon: n.icon || 'icons:visibility',
                execute: () => {
                    n.hidden = false;
                    this.layoutVersion++;
                },
            })),
        ];
        try {
            await ODA.showMenu({ TITLE: { label: 'Скрытые элементы' }, iconSize: 18, items }, anchor);
        } catch (err) {
            if (!(ODA.CancelError && err instanceof ODA.CancelError))
                console.warn(err);
        }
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
        :host(.node-selected) {
            outline: 2px solid var(--accent-color);
            background: var(--accent-soft);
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
        :host([drop-to="inside"]) {
            outline: 2px solid var(--success-color, #16a34a) !important;
            background: color-mix(in oklch, var(--success-color, #16a34a) 18%, transparent) !important;
        }
        :host([allow]) {
            background: color-mix(in oklch, var(--success-color, #16a34a) 11%, transparent);
            border-radius: 4px;
        }
        :host([allow][drag-over]) {
            background: color-mix(in oklch, var(--success-color, #16a34a) 17%, transparent);
        }
        :host([denied]) {
            background: color-mix(in oklch, var(--error-color, #dc2626) 13%, transparent);
            outline-color: color-mix(in oklch, var(--error-color, #dc2626) 55%, transparent);
            cursor: not-allowed !important;
            border-radius: 4px;
        }
        .block-row {
            @apply --horizontal;
            flex-wrap: wrap;
            align-items: stretch;
            gap: var(--form-gap-row, 8px) var(--form-gap-col, 14px);
            width: 100%;
            min-width: 0;
            box-sizing: border-box;
        }
        .block-col {
            @apply --vertical;
            gap: var(--form-gap-row, 8px);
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
            gap: var(--form-gap-row, 8px);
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
        .tab-btn[allow] {
            background: color-mix(in oklch, var(--success-color, #16a34a) 13%, transparent);
            border-color: var(--success-color, #16a34a);
        }
        .tab-btn[denied] {
            background: color-mix(in oklch, var(--error-color, #dc2626) 13%, transparent);
            cursor: not-allowed;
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
            gap: var(--form-gap-row, 8px);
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
        .spacer-box {
            min-height: 28px;
            width: 100%;
            box-sizing: border-box;
        }
        .spacer-box.designing {
            border: 1px dashed var(--subtle-border, var(--border-color));
            border-radius: 4px;
            display: flex;
            align-items: center;
            justify-content: center;
            font-size: 11px;
            color: var(--muted-color);
        }
        .empty-drop-zone {
            border: 1px dashed var(--subtle-border, var(--border-color));
            border-radius: 4px;
            padding: 10px 12px;
            font-size: 12px;
            color: var(--muted-color);
            text-align: center;
            user-select: none;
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
        <div class="design-tag" ~if="designMode && isVerticalBlock" @contextmenu.prevent.stop="openSelfMenu($event)">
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
        <div class="empty-drop-zone flex" ~if="designMode && !visibleChildren.length" @contextmenu.prevent.stop="openSelfMenu($event)">Пустой блок — перетащите элемент или откройте меню ПКМ</div>
    </div>

    <!-- Режим группы / подгруппы -->
    <div ~if="node?.itemType === 'group'" class="group-box flex" ~class="{ collapsed: node?.collapsed }">
        <div class="group-head" ~style="{ color: node?.textColor || '' }" @tap.stop="toggleGroupCollapse()" @contextmenu.prevent.stop="openSelfMenu($event)">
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
            <div class="empty-drop-zone" ~if="designMode && !visibleChildren.length" @contextmenu.prevent.stop="openSelfMenu($event)">Пустая группа — перетащите элемент или откройте меню ПКМ</div>
        </div>
    </div>

    <!-- Режим вкладок -->
    <div ~if="node?.itemType === 'tabs'" class="vertical flex" style="min-width: 0;">
        <div class="tabs-strip" @contextmenu.prevent.stop="openSelfMenu($event)">
            <div class="tab-btn" ~for="visibleChildren" ~class="{ active: activeTab === $for.item }"
                :allow="designer?.isNodeDropAllowed?.($for.item)"
                :denied="designer?.isNodeDropDenied?.($for.item)"
                @tap.stop="selectTab($for.item)"
                @contextmenu.prevent.stop="openTabMenu($for.item, $event)"
                @dragover="hoverTabDrag($for.item, $event)"
                @dragleave="leaveTabDrag($for.item)"
                @drop="dropOnTab($for.item, $event)">
                <span>{{$for.item.label}}</span>
                <span ~if="designMode" class="tab-close" title="Удалить вкладку" @tap.stop="removeTab($for.item)">✕</span>
            </div>
            <button ~if="designMode" type="button" class="tab-btn" title="Добавить вкладку" @tap.stop="addTab()">+</button>
        </div>
        <div class="tab-content flex" ~if="activeTab"
            @dragover="hoverTabDrag(activeTab, $event)"
            @drop="dropOnTab(activeTab, $event)">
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
            <div class="empty-drop-zone" ~if="designMode && !activeTabChildren.length" @contextmenu.prevent.stop="openTabMenu(activeTab, $event)">Пустая вкладка — перетащите элемент или откройте меню ПКМ</div>
        </div>
    </div>

    <!-- Заголовок / разделитель / отступ -->
    <div ~if="node?.itemType === 'header'" class="header-box">{{node?.label}}</div>
    <div ~if="node?.itemType === 'divider'" class="divider-box"></div>
    <div ~if="node?.itemType === 'spacer'" class="spacer-box" ~class="{ designing: designMode }">{{designMode ? 'Пустой отступ' : ''}}</div>

    <!-- Обычное поле или Struct -->
    <oda-editor-form-field ~if="isFieldNode"
        class="flex"
        :field="effectiveField"
        :data="data"
        :field-errors="fieldErrors"
        :readonly="readonly"
        :node="node"
        :label-pos="effectiveLabelPos"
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
    get effectiveLabelPos() {
        void this.layoutVersion;
        return this.node?.effectiveLabelPosition || 'left';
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
    allow: {
        $attr: true,
        get() {
            return Boolean(this.designer?.isNodeDropAllowed?.(this.node));
        },
    },
    denied: {
        $attr: true,
        get() {
            return Boolean(this.designer?.isNodeDropDenied?.(this.node));
        },
    },
    dragOver: {
        $attr: true,
        get() {
            const d = this.designer?.dropInfo;
            return Boolean(this.designMode && d && d.target === this.node && d.align);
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
        this.classList.toggle('node-selected', Boolean(this.designMode && this.designer?.selectedNodes?.includes(this.node)));
        this._syncCascadeCss();
    },
    _syncCascadeCss() {
        const n = this.node;
        const ownLw = n?.ownLabelWidth || '';
        const ownAlign = n?.ownLabelAlign || '';
        const ownDensity = n?.ownDensity || '';
        if (ownLw && ownLw !== 'auto') {
            this.style.setProperty('--form-label-width', ownLw);
            this.style.setProperty('--item-label-width', ownLw);
            this.style.setProperty('--item-label-max-width', ownLw);
        }
        else if (ownLw === 'auto') {
            this.style.setProperty('--form-label-width', 'auto');
            this.style.setProperty('--item-label-width', 'auto');
            this.style.setProperty('--item-label-max-width', 'none');
        }
        else {
            this.style.removeProperty('--form-label-width');
            this.style.removeProperty('--item-label-width');
            this.style.removeProperty('--item-label-max-width');
        }
        if (ownAlign)
            this.style.setProperty('--item-label-align', ownAlign);
        else
            this.style.removeProperty('--item-label-align');
        if (ownDensity) {
            const map = {
                compact: { row: '4px', col: '10px' },
                normal: { row: '8px', col: '14px' },
                spacious: { row: '14px', col: '20px' },
            }[ownDensity];
            if (map) {
                this.style.setProperty('--form-gap-row', map.row);
                this.style.setProperty('--form-gap-col', map.col);
            }
        }
        else {
            this.style.removeProperty('--form-gap-row');
            this.style.removeProperty('--form-gap-col');
        }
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
    openSelfMenu(e) {
        if (this.designMode && this.node)
            this.designer?.openDesignMenu?.(this.node, e);
    },
    openTabMenu(tab, e) {
        if (this.designMode && tab)
            this.designer?.openDesignMenu?.(tab, e);
    },
    hoverTabDrag(tab, e) {
        if (!this.designMode || !tab)
            return;
        this.designer?.hoverDragNode?.(tab, e?.currentTarget || this, e);
    },
    leaveTabDrag(tab) {
        if (this.designMode && tab)
            this.designer?.leaveDragNode?.(tab);
    },
    dropOnTab(tab, e) {
        if (this.designMode && tab)
            this.designer?.dropOnNode?.(tab, e);
    },

    $listeners: {
        click(e) {
            if (!this.designMode || !this.node)
                return;
            e.stopPropagation();
            this.designer?.selectLayoutNode?.(this.node, Boolean(e.ctrlKey || e.metaKey));
        },
        contextmenu(e) {
            if (!this.designMode || !this.node)
                return;
            e.preventDefault();
            e.stopPropagation();
            this.designer?.openDesignMenu?.(this.node, e);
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
        .field-row.label-top {
            flex-direction: column;
            align-items: stretch;
            gap: 3px;
        }
        .field-row.label-top .field-label {
            width: 100%;
            min-width: 0;
            max-width: 100%;
            text-align: left;
        }
        .field-row.label-top .editor-box {
            flex: 0 0 auto;
            width: 100%;
        }
        .field-row.multiline {
            align-items: flex-start;
        }
        .field-row.multiline .field-label {
            padding-top: 5px;
        }
        .field-row.label-top.multiline .field-label {
            padding-top: 0;
        }
        .field-label {
            flex: 0 0 auto;
            width: var(--item-label-width, auto);
            min-width: var(--item-label-width, auto);
            max-width: var(--item-label-max-width, var(--item-label-width, 185px));
            text-align: var(--item-label-align, left);
            font-size: 13px;
            font-weight: 500;
            color: color-mix(in oklch, var(--content-color) 82%, transparent);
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
            color: var(--accent-color);
            padding: 2px 0;
            user-select: none;
        }
        .children-box {
            @apply --vertical;
            padding: 8px 10px;
            border: 1px solid var(--border-color);
            border-radius: 4px;
            gap: var(--form-gap-row, 8px);
            width: 100%;
            box-sizing: border-box;
        }
        .children-box[allow] {
            background: color-mix(in oklch, var(--success-color, #16a34a) 9%, transparent);
            border-color: var(--success-color, #16a34a);
        }
        .children-box[denied] {
            background: color-mix(in oklch, var(--error-color, #dc2626) 11%, transparent);
            border-color: var(--error-color, #dc2626);
            cursor: not-allowed;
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
    <div class="field-row" ~if="!isBlockField" ~class="{ invalid: hasError, multiline: field?.type === 'Text', 'label-top': labelPos === 'top' }">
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
            <div ~if="children?.length && expanded" class="children-box" :allow="isStructAllow" :denied="isStructDenied">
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
    labelPos: 'left',
    pathPrefix: '',
    expanded: true,

    get structLayerId() {
        return this.node?.name || this.fullPath || this.field?.id || '';
    },
    get isStructAllow() {
        return Boolean(this.field?.type === 'Struct' && this.designer?.isLayerDropAllowed?.(this.structLayerId));
    },
    get isStructDenied() {
        return Boolean(this.field?.type === 'Struct' && this.designer?.isLayerDropDenied?.(this.structLayerId));
    },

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
