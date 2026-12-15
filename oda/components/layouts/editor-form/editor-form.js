import '../../structure/controls.js';
import '../../structure/property-grid/property-grid.js';
import '../../menus/menu-list/menu-list.js';
import '../../icon/icon.js';
import '../../button/button.js';
import { Reactor } from '../../../../sources/reactor.js';
import { CONTROLS, controlOf } from '../../structure/controls-map.js';
import {
    LayoutTreeModel,
    inferFieldSpan,
    fieldMinWidthPx,
    isFullWidthNode,
    isVerticalStretchNode,
    detectDropAlign,
} from '../layout-designer/layout-designer.js';

/** Типы полей (паритет FORM_SPEC_TYPES + Table как текстовый, DateTime с временем, File, Button). */
export const EDITOR_FIELD_TYPES = ['String', 'Password', 'Url', 'Email', 'Tel', 'Text', 'Number', 'Date', 'DateTime', 'Boolean', 'Color', 'Select', 'Radio', 'Table', 'Link', 'Struct', 'File', 'Button'];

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
    button: 'Button',
});

const _exprCache = new Map();

export function compileFieldExpression(expr) {
    const src = String(expr ?? '').trim();
    if (!src)
        return null;
    if (_exprCache.has(src))
        return _exprCache.get(src);
    let fn = null;
    try {
        fn = new Function('$ctx', `with ($ctx) { return (${src}); }`);
    }
    catch {
        fn = null;
    }
    if (_exprCache.size > 500)
        _exprCache.clear();
    _exprCache.set(src, fn);
    return fn;
}

export function evaluateFieldExpression(expr, { data = null, computed = null, context = null, fieldIds = [] } = {}) {
    const fn = compileFieldExpression(expr);
    if (!fn)
        return undefined;
    try {
        const ctx = Object.create(null);
        for (const id of fieldIds) {
            if (id)
                ctx[id] = undefined;
        }
        if (data && typeof data === 'object') {
            for (const k of Object.keys(data))
                ctx[k] = data[k];
        }
        if (computed && typeof computed === 'object') {
            for (const k of Object.keys(computed))
                ctx[k] = computed[k];
        }
        ctx['$' + 'data'] = data || {};
        ctx.$computed = computed || {};
        ctx.$item = context?.$item || null;
        ctx.$parent = context?.$parent || null;
        ctx.$info = context?.$info || null;
        ctx.Math = Math;
        ctx.Number = Number;
        ctx.String = String;
        ctx.Boolean = Boolean;
        ctx.Array = Array;
        ctx.Object = Object;
        ctx.JSON = JSON;
        ctx.Date = Date;
        return fn(ctx);
    }
    catch {
        return undefined;
    }
}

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

/** Значения списка поля (массив, строка с разделителями | / ; / , или объект) → массив строк. */
export function listValuesOf(list) {
    if (list == null || list === '')
        return [];
    let raw;
    if (Array.isArray(list))
        raw = list.map(item => item && typeof item === 'object' ? (item.value ?? item.id ?? item.label ?? '') : item);
    else if (typeof list === 'string')
        raw = list.split(list.includes('|') ? '|' : (list.includes(';') ? ';' : ','));
    else if (typeof list === 'object')
        raw = Object.keys(list);
    else
        return [];
    const out = [];
    for (const item of raw) {
        const s = String(item ?? '').trim();
        if (s && !out.includes(s))
            out.push(s);
    }
    return out;
}

/** Значение многозначного поля (строка через запятую или массив) → массив уникальных непустых строк. */
export function parseCommaList(value) {
    if (value == null)
        return [];
    const raw = Array.isArray(value) ? value : String(value).split(',');
    const out = [];
    for (const item of raw) {
        const s = String(item ?? '').trim();
        if (s && !out.includes(s))
            out.push(s);
    }
    return out;
}

/** Нормализовать многозначное поле в строку через запятую (trim, без дублей, при needList — строго из списка). */
export function normalizeMultipleValue(value, allowedList, allowOther = false) {
    const tokens = parseCommaList(value);
    const allowed = listValuesOf(allowedList);
    const strict = !allowOther && allowed.length > 0;
    const out = [];
    for (const token of tokens) {
        if (strict && !allowed.includes(token))
            continue;
        if (!out.includes(token))
            out.push(token);
    }
    return out.join(', ');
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
    if (!f || typeof f !== 'object' || f.enabled === false)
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
    if (f.multiple === true)
        field.multiple = true;
    if (typeof f.optionsFrom === 'string' && f.optionsFrom.trim())
        field.optionsFrom = f.optionsFrom.trim();
    if (typeof f.expression === 'string' && f.expression.trim())
        field.expression = f.expression.trim();
    if (typeof f.when === 'string' && f.when.trim())
        field.when = f.when.trim();
    if (typeof f.icon === 'string' && f.icon.trim())
        field.icon = f.icon.trim();
    if (typeof f.method === 'string' && f.method.trim())
        field.method = f.method.trim();
    if (typeof f.dialogImports === 'string' && f.dialogImports.trim())
        field.dialogImports = f.dialogImports.trim();
    if (typeof f.dialogComponent === 'string' && f.dialogComponent.trim())
        field.dialogComponent = f.dialogComponent.trim();
    if (typeof f.dialogTitle === 'string' && f.dialogTitle.trim())
        field.dialogTitle = f.dialogTitle.trim();
    if (f.errorInvert === true)
        field.errorInvert = true;
    if (f._busy === true)
        field._busy = true;
    const cat = typeof f.catalog === 'string' && f.catalog.trim()
        ? f.catalog.trim()
        : (typeof (f.targetPath || f.target) === 'string' && (f.targetPath || f.target).trim() ? (f.targetPath || f.target).trim() : (typeof f.type === 'string' && f.type.startsWith('/') ? f.type : ''));
    if (cat)
        field.catalog = cat;
    if (f.analytic === true)
        field.analytic = true;
    if (f.allowOther !== undefined)
        field.allowOther = Boolean(f.allowOther);
    const rawList = f.list !== undefined ? f.list : ((type !== 'Select' && type !== 'Radio') ? (f.items ?? f.options) : undefined);
    if (rawList !== undefined && rawList !== null && rawList !== '') {
        field.list = rawList;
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

function flexItemStyle(child, isVertical = false) {
    if (!child || isVertical)
        return { width: '100%', minWidth: '0' };
    const minW = fieldMinWidthPx(child, false);
    const customMax = parseInt(child.maxWidth || '', 10);
    const maxW = (Number.isFinite(customMax) && customMax > 0 && !child.fullWidth)
        ? `min(100%, ${customMax}px)`
        : '100%';
    if (!minW || isFullWidthNode(child))
        return { flex: '1 1 100%', minWidth: '100%', maxWidth: maxW };
    return {
        flex: `1 1 ${minW}px`,
        minWidth: `min(100%, ${minW}px)`,
        maxWidth: maxW,
    };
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
            @apply --horizontal;
            flex-wrap: wrap;
            align-items: stretch;
            align-content: flex-start;
            gap: var(--form-gap-row, 8px) var(--form-gap-col, 14px);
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
                :drag-tick="dragTick"
                :is-row-start="$for.index === 0"
                ~style="rootChildStyle($for.item)"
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
    data: {
        $def: {},
        set() {
            this.notifyExpressionTick?.();
        },
    },
    context: {
        $def: null,
        set() {
            this.notifyExpressionTick?.();
        },
    },
    fieldErrors: null,
    evalTick: 0,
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
                this.dragTick++;
            }
        },
    },
    layoutKey: '',
    deferLayoutSave: false,
    layoutVersion: 0,
    dragTick: 0,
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
        const defer = Boolean(this.deferLayoutSave);
        if (!this._treeModel || this._treeModelFields !== fields || this._treeModelKey !== key || this._treeModelDef !== def || this._treeModelDefer !== defer) {
            this._treeModelFields = fields;
            this._treeModelKey = key;
            this._treeModelDef = def;
            this._treeModelDefer = defer;
            this._treeModel = new LayoutTreeModel({
                fields,
                defaultLayout: def,
                layoutKey: key,
                deferPersist: defer,
                onChange: () => {
                    this.layoutVersion++;
                    if (defer)
                        this.fire('layout-changed', { dirty: Boolean(this._treeModel?.isDirty) });
                },
            });
        }
        return this._treeModel;
    },
    get isLayoutDirty() {
        void this.layoutVersion;
        return Boolean(this._treeModel?.isDirty);
    },
    exportLayout() {
        return this._treeModel?.exportLayout?.() || null;
    },
    commitLayout() {
        const res = this._treeModel?.commitLayout?.() || null;
        this.layoutVersion++;
        return res;
    },
    get rootNode() {
        void this.layoutVersion;
        return this.treeModel?.root || null;
    },
    get visibleRootNodes() {
        void this.layoutVersion;
        void this.evalTick;
        void this.context;
        const nodes = this.rootNode?.items || [];
        return nodes.filter(n => this.isNodeVisible(n));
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

    rootChildStyle(node) {
        return flexItemStyle(node, false);
    },
    isNodeStretch(node) {
        return isVerticalStretchNode(node);
    },

    notifyLayoutTick() {
        this.layoutVersion++;
    },
    notifyExpressionTick() {
        this.evalTick++;
        this.invalidate?.('computedValues', 'visibleRootNodes');
        this._walkNodeElements?.(ne => ne.invalidate?.('visibleChildren', 'activeTabChildren'));
        for (const f of this.getFieldComponents?.() || [])
            f.invalidate?.('fieldDisplayValue', 'visibleSubNodes', 'controlValue', 'controlList', 'controlDisabled', 'controlReadonly', 'controlHint');
    },
    _collectEffectiveFields() {
        const list = this.fields || [];
        const tm = this.treeModel;
        if (!tm?.root)
            return list;
        return list.map(f => {
            const node = tm.root.findNode(f.id);
            if (!node)
                return f;
            const expr = node.expression;
            const when = node.when;
            const method = node.buttonMethod;
            const icon = node.buttonIcon;
            if (expr === f.expression && when === f.when && method === f.method && icon === f.icon)
                return f;
            return {
                ...f,
                ...(expr ? { expression: expr } : {}),
                ...(when ? { when } : {}),
                ...(method ? { method } : {}),
                ...(icon ? { icon } : {}),
            };
        });
    },
    get computedValues() {
        void this.evalTick;
        void this.layoutVersion;
        void this.context;
        void this.metadata;
        const data = this.data;
        const fields = this._collectEffectiveFields();
        const fieldIds = fields.map(f => f?.id).filter(Boolean);
        const computed = Object.create(null);
        if (!fields.length)
            return computed;
        this._appliedDefaultsMap ??= new WeakMap();
        let applied = (data && typeof data === 'object') ? this._appliedDefaultsMap.get(data) : null;
        if (data && typeof data === 'object' && !applied) {
            applied = new Set();
            this._appliedDefaultsMap.set(data, applied);
        }
        for (const f of fields) {
            if (!f?.id || !f.expression)
                continue;
            if (f.readonly === true) {
                const val = evaluateFieldExpression(f.expression, { data, computed, context: this.context, fieldIds });
                if (val !== undefined)
                    computed[f.id] = val;
            }
            else if (!this.readonly && data && typeof data === 'object' && applied && !applied.has(f.id)) {
                applied.add(f.id);
                const missing = !Object.prototype.hasOwnProperty.call(data, f.id) || data[f.id] === undefined;
                if (missing) {
                    const val = evaluateFieldExpression(f.expression, { data, computed, context: this.context, fieldIds });
                    if (val !== undefined)
                        data[f.id] = val;
                }
            }
        }
        return computed;
    },
    getFieldDisplayValue(field, dataObj) {
        if (!field?.id)
            return undefined;
        const d = dataObj || this.data;
        if (field.readonly === true && field.expression) {
            const c = this.computedValues;
            if (field.id in c)
                return c[field.id];
        }
        return d?.[field.id];
    },
    findFieldById(id) {
        if (!id)
            return null;
        return (this._collectEffectiveFields() || []).find(f => f?.id === id) || null;
    },
    /** Допустимый список зависимого поля (`optionsFrom`): выбранные значения поля-источника. */
    resolveFieldOptions(field) {
        void this.evalTick;
        if (!field?.optionsFrom)
            return field?.list;
        return parseCommaList(this.data?.[field.optionsFrom]);
    },
    /** Подсказка зависимого поля при пустом источнике (иначе пустая строка). */
    resolveFieldOptionsHint(field) {
        void this.evalTick;
        if (!field?.optionsFrom)
            return '';
        const list = this.resolveFieldOptions(field) || [];
        if (list.length)
            return '';
        const source = this.findFieldById(field.optionsFrom);
        return 'Сначала выберите значения в поле «' + String(source?.label || field.optionsFrom) + '»';
    },
    /** После изменения поля-источника очистить зависимые значения, выпавшие из допустимого списка. */
    clearDependentFields(sourceId) {
        const data = this.data;
        if (!sourceId || !data || typeof data !== 'object')
            return false;
        let changed = false;
        const allowed = parseCommaList(data[sourceId]);
        for (const f of this._collectEffectiveFields() || []) {
            if (!f?.optionsFrom || f.optionsFrom !== sourceId || !f.id)
                continue;
            if (f.multiple === true) {
                const cur = parseCommaList(data[f.id]);
                const nextTokens = cur.filter(t => allowed.includes(t));
                if (nextTokens.length !== cur.length) {
                    data[f.id] = normalizeMultipleValue(nextTokens, f.list, f.allowOther === true);
                    changed = true;
                }
            }
            else {
                const cur = String(data[f.id] ?? '').trim();
                if (cur && !allowed.includes(cur)) {
                    data[f.id] = '';
                    changed = true;
                }
            }
        }
        return changed;
    },
    isFieldHiddenByWhen(field) {
        if (this.designMode || !field?.when)
            return false;
        void this.evalTick;
        void this.layoutVersion;
        void this.context;
        const fields = this._collectEffectiveFields();
        const fieldIds = fields.map(f => f?.id).filter(Boolean);
        const res = evaluateFieldExpression(field.when, {
            data: this.data,
            computed: this.computedValues,
            context: this.context,
            fieldIds,
        });
        return !res;
    },
    isNodeVisible(node) {
        if (!node || node.hidden)
            return false;
        if (this.designMode)
            return true;
        if ((!node.itemType || node.itemType === 'field') && node.field) {
            const eff = {
                ...node.field,
                ...(node.when ? { when: node.when } : {}),
            };
            return !this.isFieldHiddenByWhen(eff);
        }
        return true;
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

    _walkNodeElements(fn) {
        const walk = (host) => {
            if (!host?.$$)
                return;
            for (const ne of host.$$('oda-editor-form-node')) {
                fn(ne);
                walk(ne);
                const fld = ne.$?.('oda-editor-form-field');
                if (fld)
                    walk(fld);
            }
        };
        walk(this);
    },

    _syncAllDragStates() {
        this._walkNodeElements((ne) => {
            const node = ne.node;
            ne.toggleAttribute('allow', Boolean(this.isNodeDropAllowed(node)));
            ne.toggleAttribute('denied', Boolean(this.isNodeDropDenied(node)));
            const fld = ne.$?.('oda-editor-form-field');
            const cbox = fld?.$?.('.children-box');
            if (cbox) {
                const lid = fld.structLayerId;
                cbox.toggleAttribute('allow', Boolean(fld.field?.type === 'Struct' && this.isLayerDropAllowed(lid)));
                cbox.toggleAttribute('denied', Boolean(fld.field?.type === 'Struct' && this.isLayerDropDenied(lid)));
            }
            for (const tabBtn of ne.$$?.('.tab-btn[data-tab-name]') || []) {
                const tn = tabBtn.getAttribute('data-tab-name');
                const tabNode = (node?.items || []).find(t => t.name === tn);
                tabBtn.toggleAttribute('allow', Boolean(tabNode && this.isNodeDropAllowed(tabNode)));
                tabBtn.toggleAttribute('denied', Boolean(tabNode && this.isNodeDropDenied(tabNode)));
            }
        });
    },

    _setActiveDropEl(el, align = '') {
        if (this._lastDropEl && this._lastDropEl !== el) {
            this._lastDropEl.removeAttribute('drop-to');
            this._lastDropEl.removeAttribute('drag-over');
        }
        this._lastDropEl = el && align ? el : null;
        if (el && align) {
            el.setAttribute('drop-to', align);
            el.setAttribute('drag-over', '');
        }
        else if (el) {
            el.removeAttribute('drop-to');
            el.removeAttribute('drag-over');
        }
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
        this._setActiveDropEl(null, '');
        this._syncAllDragStates();
        this.dragTick++;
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
        this._setActiveDropEl(null, '');
        this._syncAllDragStates();
        this.dragTick++;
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
        return !list.some(c => !c.hidden);
    },

    hoverDragNode(targetNode, el, e) {
        if (!this.designMode || !targetNode || !this.dragNodes?.length)
            return;
        e?.stopPropagation?.();
        if (!this.canDropOn(targetNode)) {
            if (e?.dataTransfer)
                e.dataTransfer.dropEffect = 'none';
            this._setActiveDropEl(null, '');
            if (this.dropInfo?.target || this.dropInfo?.align) {
                this.dropInfo = { target: null, align: '' };
                this.dragTick++;
            }
            return;
        }
        e?.preventDefault?.();
        if (e?.dataTransfer)
            e.dataTransfer.dropEffect = 'move';
        const align = (this._isEmptyContainer(targetNode) || targetNode.itemType === 'tab') ? 'inside' : detectDropAlign(el, e);
        this._setActiveDropEl(el, align);
        if (align && (this.dropInfo?.target !== targetNode || this.dropInfo?.align !== align)) {
            this.dropInfo = { target: targetNode, align };
            this.dragTick++;
        }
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
        this._setActiveDropEl(null, '');
        if (this.dropInfo?.target) {
            this.dropInfo = { target: null, align: '' };
            this.dragTick++;
        }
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
        if (this.dropInfo?.target === targetNode) {
            this._setActiveDropEl(null, '');
            this.dropInfo = { target: null, align: '' };
            this.dragTick++;
        }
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
        if (typeof ODA.showDropdown !== 'function')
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
        await customElements.whenDefined('oda-editor-form-design-popover');
        const anchor = this._menuPoint(e);
        const target = node || this.rootNode;
        if (target && target.itemType !== 'root' && !this.selectedNodes.includes(target))
            this.selectedNodes = [target];
        const panel = ODA.createComponent('oda-editor-form-design-popover', {
            designer: this,
            node: target,
        });
        try {
            await ODA.showDropdown(panel, {
                TITLE: { label: this._nodeMenuTitle(target) },
                allowClose: true,
            }, anchor);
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
            const walkNodes = (host) => {
                const nodeEls = host?.$$?.('oda-editor-form-node') || [];
                for (const ne of nodeEls) {
                    const sub = ne.$?.('.block-row, .block-col, .group-body, .tab-content');
                    if (sub)
                        containers.push(sub);
                    const fld = ne.$?.('oda-editor-form-field');
                    const childBox = fld?.$?.('.children-box');
                    if (childBox)
                        containers.push(childBox);
                    walkNodes(ne);
                    if (fld)
                        walkNodes(fld);
                }
            };
            walkNodes(this);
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
        void this.evalTick;
        void this.layoutVersion;
        void this.context;
        const errors = {};
        for (const f of this._collectEffectiveFields()) {
            if (!f?.required || f.readonly === true || f.enabled === false)
                continue;
            if (String(f.type || '').trim().toLowerCase() === 'button')
                continue;
            if (this.isFieldHiddenByWhen(f))
                continue;
            if (isEmpty(this.data?.[f.id]))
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
            for (const f of el.$$?.('oda-editor-form-field') || []) {
                out.push(f);
                walkNode(f);
            }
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
            padding: 3px 6px;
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
            outline: 1px dashed color-mix(in oklch, var(--accent-color) 50%, transparent);
            outline-offset: -1px;
            border-radius: 0;
            cursor: grab;
        }
        :host(.node-selected) {
            outline: 2px solid var(--accent-color);
            outline-offset: -1px;
            border-radius: 0;
            background: var(--accent-soft);
        }
        :host([drop-to="left"])::before {
            content: ""; position: absolute; top: 0; bottom: 0; left: 0; width: 2px; z-index: 10; pointer-events: none;
            background: var(--success-color, #16a34a);
        }
        :host([drop-to="right"])::after {
            content: ""; position: absolute; top: 0; bottom: 0; right: 0; width: 2px; z-index: 10; pointer-events: none;
            background: var(--success-color, #16a34a);
        }
        :host([drop-to="top"])::before {
            content: ""; position: absolute; top: 0; left: 0; right: 0; height: 2px; z-index: 10; pointer-events: none;
            background: var(--success-color, #16a34a);
        }
        :host([drop-to="bottom"])::after {
            content: ""; position: absolute; bottom: 0; left: 0; right: 0; height: 2px; z-index: 10; pointer-events: none;
            background: var(--success-color, #16a34a);
        }
        :host([drop-to="inside"]) {
            outline: 2px solid var(--success-color, #16a34a) !important;
            outline-offset: -1px;
            background: color-mix(in oklch, var(--success-color, #16a34a) 18%, transparent) !important;
        }
        :host([allow]) {
            background: color-mix(in oklch, var(--success-color, #16a34a) 12%, transparent) !important;
        }
        :host([allow][drag-over]) {
            background: color-mix(in oklch, var(--success-color, #16a34a) 16%, transparent) !important;
        }
        :host([denied]) {
            background: color-mix(in oklch, var(--error-color, #dc2626) 13%, transparent) !important;
            cursor: not-allowed !important;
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
            @apply --horizontal;
            flex-wrap: wrap;
            align-items: stretch;
            align-content: flex-start;
            padding: 10px;
            gap: var(--form-gap-row, 8px) var(--form-gap-col, 14px);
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
            @apply --horizontal;
            flex-wrap: wrap;
            align-items: stretch;
            align-content: flex-start;
            padding: 10px 4px 4px;
            gap: var(--form-gap-row, 8px) var(--form-gap-col, 14px);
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
        <oda-editor-form-node ~for="visibleChildren"
            :node="$for.item"
            :data="data"
            :field-errors="fieldErrors"
            :readonly="readonly"
            :design-mode="designMode"
            :designer="designer"
            :layout-version="layoutVersion"
            :drag-tick="dragTick"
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
                :drag-tick="dragTick"
                :is-row-start="$for.index === 0"
                ~style="childFlexStyle($for.item, $for.index === 0)"
                ~class="{ flex: isChildStretch($for.item) }"></oda-editor-form-node>
            <div class="empty-drop-zone" ~if="designMode && !visibleChildren.length" @contextmenu.prevent.stop="openSelfMenu($event)">Пустая группа — перетащите элемент или откройте меню ПКМ</div>
        </div>
    </div>

    <!-- Режим вкладок -->
    <div ~if="node?.itemType === 'tabs'" class="vertical flex" style="min-width: 0;">
        <div class="tabs-strip" @contextmenu.prevent.stop="openSelfMenu($event)">
            <div class="tab-btn" ~for="visibleChildren" ~class="{ active: activeTab === $for.item }"
                :data-tab-name="$for.item.name"
                :allow="isTabDropAllowed($for.item)"
                :denied="isTabDropDenied($for.item)"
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
                :drag-tick="dragTick"
                :is-row-start="$for.index === 0"
                ~style="childFlexStyle($for.item, $for.index === 0)"
                ~class="{ flex: isChildStretch($for.item) }"></oda-editor-form-node>
            <div class="empty-drop-zone" ~if="designMode && !activeTabChildren.length" @contextmenu.prevent.stop="openTabMenu(activeTab, $event)">Пустая вкладка — перетащите элемент или откройте меню ПКМ</div>
        </div>
    </div>

    <!-- Заголовок / разделитель / отступ -->
    <div ~if="node?.itemType === 'header'" class="header-box" ~style="{ color: node?.textColor || '' }">{{node?.label}}</div>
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
        :layout-version="layoutVersion"
        :drag-tick="dragTick"></oda-editor-form-field>
    `,
    node: null,
    data: null,
    fieldErrors: null,
    readonly: false,
    designMode: false,
    designer: null,
    layoutVersion: 0,
    dragTick: 0,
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
        void this.layoutVersion;
        const f = this.node?.field;
        if (!f)
            return null;
        const label = (this.node.label && this.node.label !== f.label) ? this.node.label : f.label;
        const expression = this.node.expression || f.expression || '';
        const when = this.node.when || f.when || '';
        const method = this.node.buttonMethod || f.method || '';
        const icon = this.node.buttonIcon || f.icon || '';
        if (label === f.label && expression === (f.expression || '') && when === (f.when || '') && method === (f.method || '') && icon === (f.icon || ''))
            return f;
        return {
            ...f,
            label,
            ...(expression ? { expression } : {}),
            ...(when ? { when } : {}),
            ...(method ? { method } : {}),
            ...(icon ? { icon } : {}),
        };
    },
    get isVerticalBlock() {
        return this.node?.align === 'top' || this.node?.align === 'bottom';
    },
    get visibleChildren() {
        void this.layoutVersion;
        void this.designer?.evalTick;
        void this.designer?.context;
        const list = this.node?.items || [];
        return list.filter(c => this.designer?.isNodeVisible ? this.designer.isNodeVisible(c) : !c.hidden);
    },
    get activeTab() {
        void this.layoutVersion;
        return this.node?.focusedTab || this.visibleChildren[0] || null;
    },
    get activeTabChildren() {
        void this.layoutVersion;
        void this.designer?.evalTick;
        void this.designer?.context;
        const list = this.activeTab?.items || [];
        return list.filter(c => this.designer?.isNodeVisible ? this.designer.isNodeVisible(c) : !c.hidden);
    },
    get effectiveLabelPos() {
        void this.layoutVersion;
        return this.node?.effectiveLabelPosition || 'left';
    },
    dropTo: {
        $attr: true,
        get() {
            void this.dragTick;
            const d = this.designer?.dropInfo;
            if (!this.designMode || !d || d.target !== this.node)
                return '';
            return d.align || '';
        },
    },
    allow: {
        $type: Boolean,
        $attr: true,
        get() {
            void this.dragTick;
            return Boolean(this.designer?.isNodeDropAllowed?.(this.node));
        },
    },
    denied: {
        $type: Boolean,
        $attr: true,
        get() {
            void this.dragTick;
            return Boolean(this.designer?.isNodeDropDenied?.(this.node));
        },
    },
    dragOver: {
        $type: Boolean,
        $attr: true,
        get() {
            void this.dragTick;
            const d = this.designer?.dropInfo;
            return Boolean(this.designMode && d && d.target === this.node && d.align);
        },
    },
    hiddenNode: {
        $type: Boolean,
        $attr: true,
        get() {
            void this.layoutVersion;
            return Boolean(this.designMode && this.node?.hidden);
        },
    },
    draggable: {
        $attr: true,
        get() {
            return this.designMode ? 'true' : 'false';
        },
    },

    $observers: {
        _syncDragAttrs(dragTick, designMode) {
            void dragTick;
            void designMode;
            const d = this.dropTo;
            if (d)
                this.setAttribute('drop-to', d);
            else
                this.removeAttribute('drop-to');
            this.toggleAttribute('allow', Boolean(this.allow));
            this.toggleAttribute('denied', Boolean(this.denied));
            this.toggleAttribute('drag-over', Boolean(this.dragOver));
        },
    },
    onRender() {
        this.classList.toggle('designing', Boolean(this.designMode));
        this.classList.toggle('node-selected', Boolean(this.designMode && this.designer?.selectedNodes?.includes(this.node)));
        this.setAttribute('draggable', this.designMode ? 'true' : 'false');
        this.toggleAttribute('hidden-node', Boolean(this.hiddenNode));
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
        void isStart;
        return flexItemStyle(child, this.isVerticalBlock);
    },
    isChildStretch(child) {
        return isVerticalStretchNode(child);
    },
    isTabDropAllowed(tab) {
        void this.dragTick;
        return Boolean(this.designer?.isNodeDropAllowed?.(tab));
    },
    isTabDropDenied(tab) {
        void this.dragTick;
        return Boolean(this.designer?.isNodeDropDenied?.(tab));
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
        dragleave(e) {
            if (!this.designMode || !this.node)
                return;
            const rel = e?.relatedTarget;
            if (rel && (this === rel || this.contains?.(rel) || this.shadowRoot?.contains?.(rel)))
                return;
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
        :host([design-mode]) .field-control,
        :host([design-mode]) .field-row .editor-box,
        :host([design-mode]) .field-block > .editor-box > :not(.children-box) {
            pointer-events: none;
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
            @apply --horizontal;
            flex-wrap: wrap;
            align-items: stretch;
            align-content: flex-start;
            padding: 8px 10px;
            border: 1px solid var(--border-color);
            border-radius: 4px;
            gap: var(--form-gap-row, 8px) var(--form-gap-col, 14px);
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
        .field-button-row {
            @apply --horizontal;
            align-items: center;
            gap: 8px;
            width: 100%;
            min-height: 32px;
            box-sizing: border-box;
        }
        .field-action-btn {
            border: 1px solid var(--border-color, #cbd5e1);
            border-radius: var(--control-radius, 6px);
            padding: 5px 12px;
            background: var(--content-background);
            color: var(--content-color);
            font-size: 13px;
            font-weight: 500;
            box-shadow: var(--elevation-1, 0 1px 2px rgba(0, 0, 0, 0.05));
        }
    </style>
    <div class="field-button-row" ~if="isButtonField">
        <oda-button class="field-action-btn"
            :icon="field?.icon"
            :hide-icon="!field?.icon"
            :icon-size="18"
            :label="label"
            :title="field?.hint || label"
            :error-invert="Boolean(field?.errorInvert)"
            :disabled="Boolean(!designMode && (readonly || field?.disabled || field?._busy))"
            @tap.stop="onActionTap($event)"></oda-button>
    </div>
    <div class="field-row" ~if="!isButtonField && !isBlockField" ~class="{ invalid: hasError, multiline: field?.type === 'Text', 'label-top': labelPos === 'top' }">
        <label class="field-label" :title="label" ~style="{ color: labelColor }">{{label}}<span class="req" ~if="required"> *</span>:</label>
        <div class="editor-box">
            <div class="field-control" ~is="editor" :value="controlValue" @value-changed="onFieldValueChanged($event)" :field :meta="field" :list="controlList" :at="data?.time || ''" :allow-other="controlAllowOther" :borderless="false" dense no-header :readonly="controlReadonly" :disabled="controlDisabled"></div>
            <div class="field-hint" ~if="controlHint && !serverError">{{controlHint}}</div>
            <div class="field-error" ~if="serverError">{{serverError}}</div>
        </div>
    </div>
    <div class="field-block" ~if="!isButtonField && isBlockField" ~class="{ invalid: hasError }">
        <div class="block-header" ~style="{ cursor: children?.length ? 'pointer' : 'default', color: labelColor }" @click="children?.length && (expanded = !expanded)">
            <oda-icon ~if="children?.length" :icon="expanded ? 'icons:chevron-right:90' : 'icons:chevron-right'" icon-size="18"></oda-icon>
            <span>{{label}}<span class="req" ~if="required"> *</span></span>
        </div>
        <div class="editor-box">
            <div ~if="field?.type !== 'Struct'" class="flex" ~is="editor" :value="controlValue" @value-changed="onFieldValueChanged($event)" :field :meta="field" :list="controlList" :at="data?.time || ''" :allow-other="controlAllowOther" :borderless="false" no-header :readonly="controlReadonly" :disabled="controlDisabled"></div>
            <div ~if="children?.length && expanded" class="children-box" :allow="isStructAllow" :denied="isStructDenied">
                <oda-editor-form-node ~for="visibleSubNodes"
                    :node="$for.item"
                    :data="subData"
                    :field-errors="fieldErrors"
                    :readonly="readonly"
                    :design-mode="designMode"
                    :designer="designer"
                    :layout-version="layoutVersion"
                    :drag-tick="dragTick"
                    :is-row-start="$for.index === 0"
                    ~style="subChildFlexStyle($for.item)"></oda-editor-form-node>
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
    designMode: {
        $def: false,
        $type: Boolean,
        $attr: true,
    },
    designer: null,
    layoutVersion: 0,
    dragTick: 0,
    labelPos: 'left',
    pathPrefix: '',
    expanded: true,

    subChildFlexStyle(child) {
        return flexItemStyle(child, false);
    },
    get labelColor() {
        void this.layoutVersion;
        return this.node?.textColor || '';
    },
    get structLayerId() {
        return this.node?.name || this.fullPath || this.field?.id || '';
    },
    get isStructAllow() {
        void this.dragTick;
        return Boolean(this.field?.type === 'Struct' && this.designer?.isLayerDropAllowed?.(this.structLayerId));
    },
    get isStructDenied() {
        void this.dragTick;
        return Boolean(this.field?.type === 'Struct' && this.designer?.isLayerDropDenied?.(this.structLayerId));
    },

    get isButtonField() {
        return this.field?.type === 'Button';
    },
    get isBlockField() {
        const t = this.field?.type;
        return t === 'Table' || t === 'Struct' || Boolean(this.children?.length);
    },
    get fieldDisplayValue() {
        void this.designer?.evalTick;
        void this.designer?.context;
        void this.layoutVersion;
        if (this.designer?.getFieldDisplayValue)
            return this.designer.getFieldDisplayValue(this.field, this.data);
        return this.data?.[this.field?.id];
    },
    get controlValue() {
        void this.designer?.evalTick;
        void this.layoutVersion;
        const raw = this.fieldDisplayValue;
        return this.field?.multiple === true ? parseCommaList(raw) : raw;
    },
    get controlList() {
        void this.designer?.evalTick;
        if (this.field?.optionsFrom)
            return this.designer?.resolveFieldOptions?.(this.field) || [];
        return this.field?.list;
    },
    get controlDisabled() {
        if (this.field?.disabled)
            return true;
        if (this.field?.optionsFrom) {
            void this.designer?.evalTick;
            return !(this.controlList || []).length;
        }
        return false;
    },
    get controlReadonly() {
        return Boolean(this.readonly || this.field?.readonly || this.field?.disabled || (this.field?.optionsFrom && this.controlDisabled));
    },
    get controlHint() {
        void this.designer?.evalTick;
        if (this.field?.optionsFrom) {
            const hint = this.designer?.resolveFieldOptionsHint?.(this.field);
            if (hint)
                return hint;
        }
        return this.field?.hint || '';
    },
    get controlAllowOther() {
        if (this.field?.optionsFrom && this.field?.allowOther === undefined)
            return false;
        if (this.field?.allowOther !== undefined)
            return !!this.field.allowOther;
        return this.editor === 'oda-combobox-input' ? true : !!this.field?.other;
    },
    onActionTap(e) {
        if (this.designMode || this.readonly || this.field?.disabled || this.field?._busy)
            return;
        const detail = { field: this.field, node: this.node, data: this.data, originalEvent: e };
        this.fire('field-action', detail);
        this.designer?.fire?.('field-action', detail);
    },
    get visibleSubNodes() {
        void this.layoutVersion;
        void this.designer?.evalTick;
        void this.designer?.context;
        const list = this.node?.items || [];
        return list.filter(n => this.designer?.isNodeVisible ? this.designer.isNodeVisible(n) : !n.hidden);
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
        let val = e.detail ? e.detail.value : (ctrl?.type === 'checkbox' ? ctrl.checked : ctrl?.value);
        if (this.field?.multiple === true) {
            // В форме сохраняем и чипы вне list (с предупреждением); строгую фильтрацию по list делает сохранение
            val = normalizeMultipleValue(val, this.controlList, true);
        }
        if (this.data && this.field?.id) {
            const cur = this.data[this.field.id];
            if (cur === val || (this.field?.multiple === true && val === '' && (cur == null || cur === '')))
                return;
            this.data[this.field.id] = val;
            const dependentsChanged = this.designer?.clearDependentFields?.(this.field.id);
            this.designer?.notifyExpressionTick?.();
            this.fire('change', { id: this.field.id, value: val, label: ctrl?.text || '', dependentsChanged: Boolean(dependentsChanged) });
        }
    },
});

const KEEP_POPOVER_OPEN = '__keep_open__';

/**
 * Реактивный адаптер узла раскладки (`LayoutNode`) для штатного `oda-property-grid`.
 * Правки свойств применяются к узлу на лету и уведомляют форму и сам property-grid.
 */
class LayoutNodeInspector extends Reactor {
    constructor(node, designer, onChange) {
        super();
        this._node = node || null;
        this._designer = designer || null;
        this._onChange = onChange || null;
    }
    get nodeType() {
        return this._node?.itemType || '';
    }
    get isRoot() {
        return !this._node || this._node.itemType === 'root';
    }
    get isContainer() {
        return this.isRoot || ['block', 'group', 'tabs', 'tab'].includes(this.nodeType);
    }
    get canRename() {
        return !this.isRoot && this.nodeType !== 'divider' && this.nodeType !== 'spacer';
    }
    get canResize() {
        return !this.isRoot && !['header', 'divider', 'group', 'tabs', 'tab'].includes(this.nodeType);
    }
    get hasLabelProps() {
        return this.isContainer || !['header', 'divider', 'spacer'].includes(this.nodeType);
    }
    get hasColorProp() {
        return !this.isRoot && !['divider', 'spacer', 'block', 'tabs', 'tab'].includes(this.nodeType);
    }
    get canToggleHide() {
        return !this.isRoot && !['header', 'divider', 'spacer'].includes(this.nodeType) && !this._node?.field?.required;
    }
    _emitChange(syncTitle = false) {
        this._designer?.notifyLayoutTick?.();
        this._onChange?.(syncTitle);
        this.fire('changed');
    }
    get $public() {
        return {
            label: {
                $label: 'Подпись',
                $type: String,
                $order: 10,
                $hidden: o => !o.canRename,
                get() {
                    return this._node?.label || '';
                },
                set(v) {
                    if (!this._node)
                        return;
                    this._node.label = String(v ?? '');
                    this._emitChange(true);
                },
            },
            widthMode: {
                $label: 'Ширина',
                $type: String,
                $order: 20,
                allowEmpty: false,
                $list: { auto: 'Авто', full: 'На всю строку', custom: 'Своя (px)' },
                $hidden: o => !o.canResize,
                get() {
                    return this._node?.widthMode || 'auto';
                },
                set(v) {
                    const n = this._node;
                    if (!n)
                        return;
                    if (v === 'auto') {
                        n.fullWidth = false;
                        n.minWidth = '';
                        n.maxWidth = '';
                    }
                    else if (v === 'full') {
                        n.fullWidth = true;
                        n.minWidth = '';
                        n.maxWidth = '';
                    }
                    else if (v === 'custom') {
                        n.fullWidth = false;
                        if (!n.minWidth)
                            n.minWidth = `${fieldMinWidthPx(n, false) || 240}px`;
                    }
                    Reactor.invalidate(this, 'minWidthPx');
                    Reactor.invalidate(this, 'maxWidthPx');
                    this._emitChange(false);
                },
            },
            minWidthPx: {
                $label: 'Мин. ширина (px)',
                $type: Number,
                $order: 21,
                min: 60,
                max: 1200,
                step: 10,
                $hidden: o => !o.canResize || o.widthMode !== 'custom',
                get() {
                    const num = parseInt(this._node?.minWidth || '', 10);
                    return Number.isFinite(num) && num > 0 ? num : undefined;
                },
                set(v) {
                    const n = this._node;
                    if (!n)
                        return;
                    n.fullWidth = false;
                    n.minWidth = (v !== undefined && v !== null && String(v).trim() !== '' && Number(v) > 0) ? `${Math.round(Number(v))}px` : '';
                    this._emitChange(false);
                },
            },
            maxWidthPx: {
                $label: 'Макс. ширина (px)',
                $type: Number,
                $order: 22,
                min: 80,
                max: 1600,
                step: 10,
                $hidden: o => !o.canResize || o.widthMode !== 'custom',
                get() {
                    const num = parseInt(this._node?.maxWidth || '', 10);
                    return Number.isFinite(num) && num > 0 ? num : undefined;
                },
                set(v) {
                    const n = this._node;
                    if (!n)
                        return;
                    n.maxWidth = (v !== undefined && v !== null && String(v).trim() !== '' && Number(v) > 0) ? `${Math.round(Number(v))}px` : '';
                    this._emitChange(false);
                },
            },
            blockAlign: {
                $label: 'Направление',
                $type: String,
                $order: 25,
                allowEmpty: false,
                $list: { left: 'В строку', top: 'В колонку' },
                $hidden: o => o.nodeType !== 'block',
                get() {
                    const a = this._node?.align;
                    return (a === 'top' || a === 'bottom') ? 'top' : 'left';
                },
                set(v) {
                    if (!this._node)
                        return;
                    this._node.align = v === 'top' ? 'top' : 'left';
                    this._emitChange(true);
                },
            },
            collapsed: {
                $label: 'Свёрнута',
                $type: Boolean,
                $order: 26,
                $hidden: o => o.nodeType !== 'group',
                get() {
                    return Boolean(this._node?.collapsed);
                },
                set(v) {
                    if (!this._node)
                        return;
                    this._node.collapsed = Boolean(v);
                    this._emitChange(false);
                },
            },
            labelPosition: {
                $label: 'Положение подписи',
                $type: String,
                $order: 30,
                allowEmpty: false,
                $list: o => o.isRoot
                    ? { left: 'Слева', top: 'Сверху' }
                    : { inherit: 'Наследовать', left: 'Слева', top: 'Сверху' },
                $hidden: o => !o.hasLabelProps,
                get() {
                    const own = this._node?.ownLabelPosition || '';
                    if (own)
                        return own;
                    return this.isRoot ? 'left' : 'inherit';
                },
                set(v) {
                    if (!this._node)
                        return;
                    this._node.labelPosition = v === 'inherit' ? '' : v;
                    this._emitChange(false);
                },
            },
            labelAlign: {
                $label: 'Выравнивание',
                $type: String,
                $order: 40,
                allowEmpty: false,
                $list: o => o.isRoot
                    ? { left: 'Слева', right: 'Справа' }
                    : { inherit: 'Наследовать', left: 'Слева', right: 'Справа' },
                $hidden: o => !o.hasLabelProps,
                get() {
                    const own = this._node?.ownLabelAlign || '';
                    if (own)
                        return own;
                    return this.isRoot ? 'left' : 'inherit';
                },
                set(v) {
                    if (!this._node)
                        return;
                    this._node.labelAlign = v === 'inherit' ? '' : v;
                    this._emitChange(false);
                },
            },
            labelWidth: {
                $label: 'Ширина подписи',
                $type: String,
                $order: 50,
                $placeholder: o => o.isRoot ? 'auto или 160px' : 'как у родителя',
                $hidden: o => !o.hasLabelProps,
                get() {
                    return this._node?.ownLabelWidth || '';
                },
                set(v) {
                    if (!this._node)
                        return;
                    this._node.labelWidth = String(v ?? '').trim();
                    this._emitChange(false);
                },
            },
            textColor: {
                $label: 'Цвет подписи',
                $type: String,
                $fieldType: 'color',
                $order: 60,
                $hidden: o => !o.hasColorProp,
                get() {
                    return this._node?.textColor || '';
                },
                set(v) {
                    if (!this._node)
                        return;
                    this._node.textColor = String(v ?? '').trim();
                    this._emitChange(false);
                },
            },
            expression: {
                $label: 'Выражение (expression)',
                $type: String,
                $order: 62,
                $placeholder: 'JS-выражение, напр. qty * price',
                $hidden: o => o.nodeType !== 'field' || o._node?.field?.type === 'Button',
                get() {
                    return this._node?.expression || '';
                },
                set(v) {
                    if (!this._node)
                        return;
                    this._node.expression = String(v ?? '').trim();
                    this._emitChange(false);
                },
            },
            when: {
                $label: 'Условие показа (when)',
                $type: String,
                $order: 64,
                $placeholder: 'JS-условие, напр. Boolean($info?.isLocal)',
                $hidden: o => o.nodeType !== 'field',
                get() {
                    return this._node?.when || '';
                },
                set(v) {
                    if (!this._node)
                        return;
                    this._node.when = String(v ?? '').trim();
                    this._emitChange(false);
                },
            },
            buttonMethod: {
                $label: 'Метод / действие',
                $type: String,
                $order: 66,
                $hidden: o => o.nodeType !== 'field' || o._node?.field?.type !== 'Button',
                get() {
                    return this._node?.buttonMethod || '';
                },
                set(v) {
                    if (!this._node)
                        return;
                    this._node.buttonMethod = String(v ?? '').trim();
                    this._emitChange(false);
                },
            },
            buttonIcon: {
                $label: 'Иконка кнопки',
                $type: String,
                $order: 68,
                $hidden: o => o.nodeType !== 'field' || o._node?.field?.type !== 'Button',
                get() {
                    return this._node?.buttonIcon || '';
                },
                set(v) {
                    if (!this._node)
                        return;
                    this._node.buttonIcon = String(v ?? '').trim();
                    this._emitChange(false);
                },
            },
            density: {
                $label: 'Плотность',
                $type: String,
                $order: 70,
                allowEmpty: false,
                $list: o => o.isRoot
                    ? { compact: 'Компактная', normal: 'Обычная', spacious: 'Свободная' }
                    : { inherit: 'Наследовать', compact: 'Компактная', normal: 'Обычная', spacious: 'Свободная' },
                $hidden: o => !o.isContainer,
                get() {
                    const own = this._node?.ownDensity || '';
                    if (own)
                        return own;
                    return this.isRoot ? 'normal' : 'inherit';
                },
                set(v) {
                    if (!this._node)
                        return;
                    this._node.density = v === 'inherit' ? '' : v;
                    this._emitChange(false);
                },
            },
            hidden: {
                $label: 'Скрыть',
                $type: Boolean,
                $order: 80,
                $hidden: o => !o.canToggleHide,
                get() {
                    return Boolean(this._node?.hidden);
                },
                set(v) {
                    if (!this._node)
                        return;
                    this._node.hidden = Boolean(v);
                    this._emitChange(false);
                },
            },
        };
    }
}

ODA({
    is: 'oda-editor-form-design-popover',
    template: /*html*/`
    <style>
        :host {
            @apply --vertical;
            width: 310px;
            max-width: calc(100vw - 24px);
            box-sizing: border-box;
            background: var(--content-background);
            color: var(--content-color);
        }
        oda-property-grid {
            max-height: 46vh;
            flex-shrink: 0;
            border-bottom: none;
        }
        oda-menu-list {
            min-width: 0;
            max-width: none;
        }
    </style>
    <oda-property-grid ~if="subMenu === '' && inspector" :inspected="inspector"></oda-property-grid>
    <oda-menu-list :items="menuItems" :icon-size="18"></oda-menu-list>
    `,
    designer: null,
    node: {
        $def: null,
        set() {
            this.subMenu = '';
            this.tick++;
            this._rebuildInspector();
        },
    },
    inspector: null,
    subMenu: '',
    tick: 0,

    attached() {
        if (!this.inspector)
            this._rebuildInspector();
    },

    get targetNode() {
        void this.tick;
        return this.node || this.designer?.rootNode || null;
    },

    _rebuildInspector() {
        const target = this.node || this.designer?.rootNode || null;
        this.inspector = target
            ? Reactor.activate(new LayoutNodeInspector(target, this.designer, (syncTitle) => {
                this.tick++;
                if (syncTitle)
                    this._syncPopoverTitle();
            }))
            : null;
    },

    _syncPopoverTitle() {
        const pop = this.parentElement;
        if (!pop || !this.designer?._nodeMenuTitle)
            return;
        if (this.subMenu === 'add')
            pop.TITLE = { label: 'Добавить элемент' };
        else if (this.subMenu === 'hidden')
            pop.TITLE = { label: 'Скрытые элементы' };
        else
            pop.TITLE = { label: this.designer._nodeMenuTitle(this.targetNode) };
    },

    /** Вызывается из oda-menu-list.pick(): навигация и подменю оставляют поповер открытым, действия закрывают его. */
    close(val) {
        if (val === KEEP_POPOVER_OPEN)
            return;
        this.parentElement?.close?.(val);
    },

    selectTarget(next) {
        const t = next || this.designer?.rootNode || null;
        this.subMenu = '';
        this.node = t;
        if (t && t.itemType !== 'root' && this.designer)
            this.designer.selectedNodes = [t];
        this._syncPopoverTitle();
    },

    get menuItems() {
        void this.tick;
        const target = this.targetNode;
        const tm = this.designer?.treeModel;
        if (!target || !tm)
            return [];

        if (this.subMenu === 'add') {
            const inside = target.itemType === 'root' || ['group', 'tab', 'block'].includes(target.itemType);
            const add = (fn) => () => {
                const created = fn();
                if (created && created.itemType !== 'root' && this.designer)
                    this.designer.selectedNodes = [created];
            };
            return [
                {
                    label: 'Назад',
                    icon: 'icons:arrow-back',
                    value: KEEP_POPOVER_OPEN,
                    execute: () => { this.subMenu = ''; this._syncPopoverTitle(); },
                },
                { group: 'Контейнеры', label: 'Группа', icon: 'icons:folder-open', execute: add(() => tm.addContainer({ target, kind: 'group', label: 'Группа', inside })) },
                { group: 'Контейнеры', label: 'Колонка', icon: 'icons:view-agenda', execute: add(() => tm.addContainer({ target, kind: 'block', align: 'top', label: 'Колонка', inside })) },
                { group: 'Контейнеры', label: 'Строка', icon: 'icons:view-column', execute: add(() => tm.addContainer({ target, kind: 'block', align: 'left', label: 'Строка', inside })) },
                { group: 'Контейнеры', label: 'Вкладки', icon: 'icons:tab', execute: add(() => tm.addContainer({ target, kind: 'tabs', label: 'Вкладки', inside })) },
                { group: 'Элементы', label: 'Заголовок', icon: 'editor:title', execute: add(() => tm.addHeader(target, 'Раздел')) },
                { group: 'Элементы', label: 'Разделитель', icon: 'icons:remove', execute: add(() => tm.addDivider(target)) },
                { group: 'Элементы', label: 'Пустой отступ', icon: 'icons:space-bar', execute: add(() => tm.addSpacer(target, 4)) },
            ];
        }

        if (this.subMenu === 'hidden') {
            const hiddenNodes = tm.getHiddenNodes();
            const items = [
                {
                    label: 'Назад',
                    icon: 'icons:arrow-back',
                    value: KEEP_POPOVER_OPEN,
                    execute: () => { this.subMenu = ''; this._syncPopoverTitle(); },
                },
            ];
            if (hiddenNodes.length) {
                items.push({
                    group: 'Скрытые элементы',
                    label: `Показать все (${hiddenNodes.length})`,
                    icon: 'icons:visibility',
                    execute: () => {
                        for (const n of hiddenNodes)
                            n.hidden = false;
                        this.designer?.notifyLayoutTick?.();
                    },
                });
                for (const n of hiddenNodes) {
                    items.push({
                        group: 'Скрытые элементы',
                        label: n.label || n.name,
                        icon: n.icon || 'icons:visibility',
                        execute: () => {
                            n.hidden = false;
                            this.designer?.notifyLayoutTick?.();
                        },
                    });
                }
            }
            return items;
        }

        const items = [];
        const isRoot = target.itemType === 'root';
        const nodeType = target.itemType || '';

        if (!isRoot) {
            if (target.owner && target.owner.itemType !== 'root') {
                items.push({
                    group: 'Действия',
                    label: `Контейнер: ${target.owner.label}`,
                    icon: target.owner.icon || 'icons:view-column',
                    value: KEEP_POPOVER_OPEN,
                    execute: () => this.selectTarget(target.owner),
                });
            }
            items.push({
                group: 'Действия',
                label: 'Раскладка всей формы',
                icon: 'icons:dashboard',
                value: KEEP_POPOVER_OPEN,
                execute: () => this.selectTarget(this.designer.rootNode),
            });

            const siblings = (target.owner?.items || []).filter(c => !c.hidden);
            const idx = siblings.indexOf(target);
            if (idx > 0) {
                items.push({
                    group: 'Действия',
                    label: 'Выше / левее',
                    icon: 'icons:arrow-upward',
                    execute: () => tm.moveOrder(target, 'up'),
                });
            }
            if (idx >= 0 && idx < siblings.length - 1) {
                items.push({
                    group: 'Действия',
                    label: 'Ниже / правее',
                    icon: 'icons:arrow-downward',
                    execute: () => tm.moveOrder(target, 'down'),
                });
            }

            const sel = (this.designer.selectedNodes || []).filter(n => n && n.itemType !== 'root');
            const toGroup = sel.includes(target) && sel.length > 1 ? sel : [target];
            items.push({
                group: 'Действия',
                label: toGroup.length > 1 ? `Сгруппировать (${toGroup.length})` : 'Поместить в группу',
                icon: 'fontawesome:s-object-group',
                execute: () => {
                    const grp = tm.group(toGroup, 'Группа');
                    if (grp)
                        this.designer.selectedNodes = [grp];
                },
            });

            if (nodeType !== 'group') {
                items.push({
                    group: 'Действия',
                    label: 'Обернуть во вкладки',
                    icon: 'icons:tab',
                    execute: () => {
                        const tab = tm.addTab(target);
                        if (tab)
                            this.designer.selectedNodes = [tab];
                    },
                });
            }
            if (nodeType === 'group' || nodeType === 'tabs' || nodeType === 'tab') {
                items.push({
                    group: 'Действия',
                    label: 'Добавить вкладку',
                    icon: 'icons:add',
                    execute: () => {
                        const tab = tm.addTab(target);
                        if (tab)
                            this.designer.selectedNodes = [tab];
                    },
                });
            }
            if (nodeType === 'block' || nodeType === 'group') {
                items.push({
                    group: 'Действия',
                    label: 'Разгруппировать',
                    icon: 'fontawesome:s-object-ungroup',
                    execute: () => {
                        const next = tm.ungroup(target);
                        this.designer.selectedNodes = next && next.itemType !== 'root' ? [next] : [];
                    },
                });
            }
            const tabToRemove = nodeType === 'tab' ? target : (nodeType === 'tabs' ? target.focusedTab : null);
            if (tabToRemove) {
                items.push({
                    group: 'Действия',
                    label: `Удалить вкладку «${tabToRemove.label}»`,
                    icon: 'icons:delete',
                    execute: () => tm.removeTab(tabToRemove),
                });
            }
            const canRemove = ['header', 'divider', 'spacer'].includes(nodeType)
                || ((nodeType === 'block' || nodeType === 'group') && !(target.items || []).some(c => !c.hidden));
            if (canRemove) {
                items.push({
                    group: 'Действия',
                    label: 'Удалить элемент',
                    icon: 'icons:delete',
                    execute: () => {
                        const next = tm.removeNode(target);
                        this.designer.selectedNodes = next && next.itemType !== 'root' ? [next] : [];
                    },
                });
            }
        }

        items.push({
            group: 'Действия',
            label: 'Добавить элемент…',
            icon: 'icons:add-box',
            value: KEEP_POPOVER_OPEN,
            execute: () => { this.subMenu = 'add'; this._syncPopoverTitle(); },
        });

        const hiddenNodes = tm.getHiddenNodes();
        if (hiddenNodes.length) {
            items.push({
                group: 'Действия',
                label: `Скрытые элементы (${hiddenNodes.length})…`,
                icon: 'icons:visibility',
                value: KEEP_POPOVER_OPEN,
                execute: () => { this.subMenu = 'hidden'; this._syncPopoverTitle(); },
            });
        }

        items.push({
            group: 'Действия',
            label: 'Сбросить дизайн',
            icon: 'carbon:reset',
            execute: () => this.designer.resetLayout(),
        });

        return items;
    },
});

