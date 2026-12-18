/**
 * Чистые помощники редактора полей класса (режим «Поля» в форме «Свойства»):
 * реестр свойств дескриптора, категории, генерация id, слияние унаследованных/собственных полей,
 * рабочая модель переопределений и построение дерева.
 * Без ODA/DOM — используется обработчиком формы и тестами.
 */
import { validateMetadataExpressions } from '/sources/data/expr.js';
import { EDITOR_FIELD_TYPES, DATA_FIELD_TYPES } from '/sources/data/field-types.js';

export { EDITOR_FIELD_TYPES, DATA_FIELD_TYPES };
export const FIELD_TYPES = EDITOR_FIELD_TYPES;

/** Типы для диалога добавления поля: STATIC — типы форм/редактора, FIELDS — канонические типы схемы данных. */
export function fieldTypesFor(kind) {
    return kind === 'STATIC' ? EDITOR_FIELD_TYPES : DATA_FIELD_TYPES;
}

export const FIELD_CATEGORIES = Object.freeze([
    'Основные',
    'Значение и список',
    'Поведение и вычисления',
    'Отображение',
    'Связи',
    'Действия',
    'Прочее',
]);

const TYPE_SELECT = Object.fromEntries(EDITOR_FIELD_TYPES.map(t => [t, t]));
const DATA_TYPE_SELECT = Object.fromEntries(DATA_FIELD_TYPES.map(t => [t, t]));

/**
 * Реестр свойств дескриптора поля/статического свойства.
 * editor: string | text | number | boolean | select | icon | tags | expression | json | secret
 */
export const FIELD_PROPERTY_REGISTRY = Object.freeze({
    id: { category: 'Основные', label: 'Идентификатор (id)', editor: 'string', order: 10 },
    label: { category: 'Основные', label: 'Подпись (label)', editor: 'string', order: 20 },
    type: { category: 'Основные', label: 'Тип', editor: 'select', order: 30 },
    placeholder: { category: 'Основные', label: 'Подсказка в поле', editor: 'string', order: 40 },
    hint: { category: 'Основные', label: 'Пояснение', editor: 'text', order: 50 },

    list: { category: 'Значение и список', label: 'Список значений', editor: 'tags', order: 110 },
    items: { category: 'Значение и список', label: 'Варианты (items)', editor: 'tags', order: 120 },
    values: { category: 'Значение и список', label: 'Значения (values)', editor: 'tags', order: 130 },
    options: { category: 'Значение и список', label: 'Варианты (options, JSON)', editor: 'json', order: 140 },
    other: { category: 'Значение и список', label: 'Свой вариант (other)', editor: 'json', order: 150 },
    optionsFrom: { category: 'Значение и список', label: 'Зависит от поля', editor: 'string', order: 160 },
    allowOther: { category: 'Значение и список', label: 'Разрешить своё значение', editor: 'boolean', order: 170 },
    multiple: { category: 'Значение и список', label: 'Множественное', editor: 'boolean', order: 180 },
    table: { category: 'Значение и список', label: 'Табличное (массив строк)', editor: 'boolean', order: 190 },

    required: { category: 'Поведение и вычисления', label: 'Обязательное', editor: 'boolean', order: 210 },
    optional: { category: 'Поведение и вычисления', label: 'Необязательное (не красит статус)', editor: 'boolean', order: 215 },
    readonly: { category: 'Поведение и вычисления', label: 'Только чтение', editor: 'boolean', order: 220 },
    disabled: { category: 'Поведение и вычисления', label: 'Отключено (disabled)', editor: 'boolean', order: 230 },
    enabled: { category: 'Поведение и вычисления', label: 'Включено (enabled)', editor: 'boolean', order: 240 },
    secret: { category: 'Поведение и вычисления', label: 'Секрет (secret)', editor: 'secret', order: 250 },
    isSecret: { category: 'Поведение и вычисления', label: 'Секретное (isSecret)', editor: 'boolean', order: 260 },
    when: { category: 'Поведение и вычисления', label: 'Условие показа (when)', editor: 'expression', order: 270 },
    expression: { category: 'Поведение и вычисления', label: 'Выражение (expression)', editor: 'expression', order: 280 },
    calc: { category: 'Поведение и вычисления', label: 'Вычисление колонки (calc)', editor: 'expression', order: 290 },
    total: { category: 'Поведение и вычисления', label: 'Итог по колонке (total)', editor: 'boolean', order: 300 },
    to_inherit: { category: 'Поведение и вычисления', label: 'Наследовать потомкам (to_inherit)', editor: 'boolean', order: 310 },

    span: { category: 'Отображение', label: 'Ширина в сетке (span)', editor: 'number', order: 410 },
    colSpan: { category: 'Отображение', label: 'Ширина колонки (colSpan)', editor: 'number', order: 420 },
    width: { category: 'Отображение', label: 'Ширина (width)', editor: 'number', order: 430 },
    icon: { category: 'Отображение', label: 'Иконка', editor: 'icon', order: 440 },
    formatMoney: { category: 'Отображение', label: 'Формат денег', editor: 'boolean', order: 450 },
    money: { category: 'Отображение', label: 'Денежный (money)', editor: 'boolean', order: 460 },
    errorInvert: { category: 'Отображение', label: 'Инверсия ошибки', editor: 'boolean', order: 470 },
    description: { category: 'Отображение', label: 'Описание', editor: 'text', order: 480 },

    catalog: { category: 'Связи', label: 'Справочник (catalog)', editor: 'string', order: 510 },
    targetPath: { category: 'Связи', label: 'Целевой класс (targetPath)', editor: 'string', order: 520 },
    target: { category: 'Связи', label: 'Цель ссылки (target)', editor: 'string', order: 530 },
    struct: { category: 'Связи', label: 'Структура (struct)', editor: 'string', order: 540 },
    analytic: { category: 'Связи', label: 'Аналитика (analytic)', editor: 'boolean', order: 550 },

    method: { category: 'Действия', label: 'Метод (method)', editor: 'string', order: 610 },
    dialogImports: { category: 'Действия', label: 'Импорт диалога (dialogImports)', editor: 'string', order: 620 },
    dialogComponent: { category: 'Действия', label: 'Компонент диалога (dialogComponent)', editor: 'string', order: 630 },
    dialogTitle: { category: 'Действия', label: 'Заголовок диалога (dialogTitle)', editor: 'string', order: 640 },
});

export const STRUCTURAL_KEYS = Object.freeze(new Set(['fields', 'FIELDS', 'columns', 'children', 'removed']));

export function clonePlain(value) {
    if (value === null || typeof value !== 'object')
        return value;
    if (Array.isArray(value))
        return value.map(clonePlain);
    const out = {};
    for (const [k, v] of Object.entries(value)) {
        if (typeof v === 'function')
            continue;
        out[k] = clonePlain(v);
    }
    return out;
}

export function listOf(raw) {
    if (Array.isArray(raw))
        return raw;
    if (Array.isArray(raw?.fields))
        return raw.fields;
    if (Array.isArray(raw?.FIELDS))
        return raw.FIELDS;
    return [];
}

/** Ключ массива вложенных полей дескриптора ('fields' | 'FIELDS' | 'columns'). */
export function childArrayKey(desc) {
    if (!desc || typeof desc !== 'object')
        return '';
    if (Array.isArray(desc.fields))
        return 'fields';
    if (Array.isArray(desc.FIELDS))
        return 'FIELDS';
    if (Array.isArray(desc.columns))
        return 'columns';
    return '';
}

export function childListOf(desc) {
    const key = childArrayKey(desc);
    return key ? desc[key] : [];
}

/** Убрать из списка поля с removed:true (действие удаления унаследованного поля). */
export function dropRemovedFields(list) {
    const out = [];
    for (const raw of Array.isArray(list) ? list : []) {
        if (!raw || typeof raw !== 'object')
            continue;
        if (raw.removed === true)
            continue;
        const f = clonePlain(raw);
        const key = childArrayKey(f);
        if (key)
            f[key] = dropRemovedFields(f[key]);
        out.push(f);
    }
    return out;
}

/** Слияние слоёв по id (как в sources/data/schema.js mergeById/mergeField). */
export function mergeFieldList(baseList, ownList, { keepRemoved = false } = {}) {
    const out = (Array.isArray(baseList) ? baseList : []).map(clonePlain);
    for (const raw of Array.isArray(ownList) ? ownList : []) {
        if (!raw || typeof raw !== 'object' || !raw.id)
            continue;
        const id = String(raw.id);
        const i = out.findIndex(x => String(x?.id) === id);
        if (raw.removed === true) {
            if (keepRemoved) {
                if (i >= 0)
                    out[i] = { ...clonePlain(raw), id };
                else
                    out.push({ ...clonePlain(raw), id });
            }
            else if (i >= 0)
                out.splice(i, 1);
            continue;
        }
        if (i >= 0)
            out[i] = mergeField(out[i], raw, keepRemoved);
        else
            out.push(mergeField({}, raw, keepRemoved));
    }
    return out;
}

function mergeField(prev, raw, keepRemoved = false) {
    const f = { ...clonePlain(prev), ...clonePlain(raw), id: String(raw.id) };
    const baseKey = childArrayKey(prev);
    const rawKey = childArrayKey(raw);
    if (baseKey && rawKey) {
        const merged = mergeFieldList(prev[baseKey], raw[rawKey], { keepRemoved });
        delete f.fields;
        delete f.FIELDS;
        delete f.columns;
        f[baseKey] = merged;
    }
    delete f.removed;
    return f;
}

/** Нормализация эффективных метаданных из ответа metadata_state. */
export function normalizeMetadataState(state) {
    const list = (raw) => listOf(raw).map(clonePlain);
    return {
        effective: { FIELDS: list(state?.effective?.FIELDS), STATIC: list(state?.effective?.STATIC) },
        own: { FIELDS: list(state?.own?.FIELDS), STATIC: list(state?.own?.STATIC) },
        baseline: {
            FIELDS: dropRemovedFields(list(state?.baseline?.FIELDS)),
            STATIC: dropRemovedFields(list(state?.baseline?.STATIC)),
        },
    };
}

/* ---------- id поля ---------- */

/** id из имени: буквы (включая русские) сохраняются, пробелы/знаки → _, нижний регистр (snake_case). */
export function toFieldId(name) {
    const raw = String(name ?? '').normalize('NFKC').trim();
    if (!raw)
        return '';
    const lower = raw.toLowerCase();
    let out = '';
    let lastUnderscore = false;
    for (const ch of lower) {
        if (/[\p{L}\p{N}]/u.test(ch)) {
            out += ch;
            lastUnderscore = false;
        }
        else if (!lastUnderscore && out) {
            out += '_';
            lastUnderscore = true;
        }
    }
    out = out.replace(/_+$/g, '');
    if (!out)
        return '';
    if (/^[\p{N}]/u.test(out))
        out = '_' + out;
    return out;
}

export function isValidFieldId(id) {
    return /^[_\p{L}][_\p{L}\p{N}]*$/u.test(String(id ?? ''));
}

/** Проверка имени/ид при добавлении поля. */
export function validateNewField({ name, id, existing = [], selfId = '' }) {
    const label = String(name ?? '').trim();
    if (!label)
        return { ok: false, error: 'Укажите имя поля' };
    const fieldId = String(id ?? '').trim();
    if (!fieldId)
        return { ok: false, error: 'Не удалось получить id поля' };
    if (!isValidFieldId(fieldId))
        return { ok: false, error: 'id должен начинаться с буквы или _ и содержать только буквы, цифры и _' };
    const lowerLabel = label.toLowerCase();
    const lowerId = fieldId.toLowerCase();
    for (const item of existing || []) {
        if (!item)
            continue;
        if (item.id && String(item.id) === fieldId && String(item.id) !== selfId)
            return { ok: false, error: `Поле с id «${fieldId}» уже существует` };
        if (item.id && String(item.id).toLowerCase() === lowerId && String(item.id).toLowerCase() !== String(selfId).toLowerCase())
            return { ok: false, error: `Поле с id «${item.id}» уже существует` };
        if (item.label && String(item.label).trim().toLowerCase() === lowerLabel && String(item.id) !== selfId)
            return { ok: false, error: `Поле с именем «${label}» уже существует` };
    }
    return { ok: true, id: fieldId, label };
}

/* ---------- рабочая модель ---------- */

export class FieldMetadataModel {
    constructor(rawState) {
        const st = normalizeMetadataState(rawState);
        this.baseline = st.baseline;
        this.own = st.own;
        this.ownSnapshot = JSON.stringify(st.own);
        this.newPaths = new Set();
        this.lastRenameUid = '';
        this._treeCache = null;
    }

    invalidate() {
        this._treeCache = null;
    }

    isDirty() {
        return JSON.stringify(this.own) !== this.ownSnapshot;
    }

    markSaved() {
        this.ownSnapshot = JSON.stringify(this.own);
        this.newPaths.clear();
        this.invalidate();
    }

    effectiveList(kind) {
        return mergeFieldList(this.baseline[kind], this.own[kind]);
    }

    /** Полное эффективное дерево (для отображения/проверки выражений). */
    effectiveMetadata() {
        return {
            FIELDS: this.effectiveList('FIELDS'),
            STATIC: this.effectiveList('STATIC'),
        };
    }

    /** Эффективные метаданные для сохранения: маркеры removed:true сохраняются для class.save. */
    saveMetadata() {
        return {
            FIELDS: mergeFieldList(this.baseline.FIELDS, this.own.FIELDS, { keepRemoved: true }),
            STATIC: mergeFieldList(this.baseline.STATIC, this.own.STATIC, { keepRemoved: true }),
        };
    }

    /** Все существующие поля обеих ветвей для проверки уникальности и подсказок. */
    existingFields() {
        const out = [];
        for (const kind of ['STATIC', 'FIELDS']) {
            const walk = (list) => {
                for (const f of list || []) {
                    if (!f?.id)
                        continue;
                    out.push({ kind, id: f.id, label: f.label || f.id });
                    walk(childListOf(f));
                }
            };
            walk(this.effectiveList(kind));
            // скрытые/удалённые тоже занимают имя/id
            const ownWalk = (list) => {
                for (const f of list || []) {
                    if (!f?.id)
                        continue;
                    if (f.removed === true || f.enabled === false)
                        out.push({ kind, id: f.id, label: f.label || f.id });
                    walkOwnChildren(f, ownWalk);
                }
            };
            ownWalk(this.own[kind]);
        }
        return out;
    }

    /* --- построение дерева --- */

    getTree({ showHidden = false } = {}) {
        this._treeCache ??= {};
        const key = showHidden ? 'hidden' : 'visible';
        if (this._treeCache[key])
            return this._treeCache[key];
        const result = {
            STATIC: this._buildKind('STATIC', showHidden),
            FIELDS: this._buildKind('FIELDS', showHidden),
        };
        this._treeCache[key] = result;
        return result;
    }

    _buildKind(kind, showHidden) {
        const effective = this.effectiveList(kind);
        const baselineList = this.baseline[kind] || [];
        const ownList = this.own[kind] || [];
        const nodes = [];
        const seen = new Set();
        const buildChildren = (effList, baseList, ownList, path, depth, parent) => {
            const out = [];
            const baseById = new Map((baseList || []).filter(x => x?.id).map(x => [String(x.id), x]));
            const ownById = new Map((ownList || []).filter(x => x?.id).map(x => [String(x.id), x]));
            const ordered = [];
            const inheritedEff = [];
            const ownEff = [];
            for (const eff of effList || []) {
                if (!eff?.id)
                    continue;
                const id = String(eff.id);
                const baseDesc = baseById.get(id) || null;
                const ownDesc = ownById.get(id) || null;
                (baseDesc ? inheritedEff : ownEff).push({ eff, baseDesc, ownDesc });
            }
            for (const item of [...inheritedEff, ...ownEff])
                ordered.push(item);
            for (const { eff, baseDesc, ownDesc } of ordered) {
                const id = String(eff.id);
                const hidden = eff.enabled === false;
                if (hidden && !showHidden)
                    continue;
                const nodePath = [...path, id];
                const uid = `${kind}/${nodePath.join('/')}`;
                seen.add(uid);
                const node = {
                    uid,
                    kind,
                    id,
                    label: eff.label || id,
                    descriptor: eff,
                    baseDesc,
                    ownDesc,
                    inherited: Boolean(baseDesc),
                    overridden: Boolean(baseDesc && ownDesc),
                    disabled: hidden,
                    removed: false,
                    depth,
                    path: nodePath,
                    parentUid: parent?.uid || '',
                    parentKind: kind,
                    childKey: childArrayKey(baseDesc) || childArrayKey(eff) || 'fields',
                    children: [],
                };
                const baseChildList = baseDesc ? childListOf(baseDesc) : [];
                const ownChildList = ownDesc ? childListOf(ownDesc) : [];
                const effChildList = childListOf(eff);
                if (effChildList.length || baseChildList.length || ownChildList.length)
                    node.children = buildChildren(effChildList, baseChildList, ownChildList, nodePath, depth + 1, node);
                nodes.push(node);
                out.push(node);
            }
            if (showHidden) {
                // удалённые унаследованные/собственные поля, помеченные removed:true в собственном слое
                for (const [id, ownEntry] of ownById) {
                    if (ownEntry.removed !== true)
                        continue;
                    const nodePath = [...path, id];
                    const uid = `${kind}/${nodePath.join('/')}`;
                    if (seen.has(uid))
                        continue;
                    const baseDesc = baseById.get(id) || null;
                    const node = {
                        uid,
                        kind,
                        id,
                        label: ownEntry.label || baseDesc?.label || id,
                        descriptor: clonePlain(baseDesc || ownEntry),
                        baseDesc,
                        ownDesc: ownEntry,
                        inherited: Boolean(baseDesc),
                        overridden: Boolean(baseDesc),
                        disabled: false,
                        removed: true,
                        depth,
                        path: nodePath,
                        parentUid: parent?.uid || '',
                        parentKind: kind,
                        childKey: childArrayKey(baseDesc) || 'fields',
                        children: [],
                    };
                    nodes.push(node);
                    out.push(node);
                }
            }
            return out;
        };
        const rootNodes = buildChildren(effective, baselineList, ownList, [], 0, null);
        return rootNodes;
    }

    allNodes(showHidden = true) {
        const tree = this.getTree({ showHidden });
        const out = [];
        const walk = list => {
            for (const n of list || []) {
                out.push(n);
                walk(n.children);
            }
        };
        walk(tree.STATIC);
        walk(tree.FIELDS);
        return out;
    }

    findNode(uid, showHidden = true) {
        if (!uid)
            return null;
        return this.allNodes(showHidden).find(n => n.uid === uid) || null;
    }

    /* --- работа с собственным слоем --- */

    _ownListFor(kind) {
        return this.own[kind];
    }

    _descendOwn(kind, path, create = false, basePathDesc = null) {
        const list = this._ownListFor(kind);
        let currentList = list;
        let currentEntry = null;
        for (let i = 0; i < path.length; i++) {
            const id = String(path[i]);
            let entry = currentList.find(x => x && String(x.id) === id);
            if (!entry) {
                if (!create)
                    return null;
                entry = { id };
                currentList.push(entry);
            }
            currentEntry = entry;
            if (i < path.length - 1) {
                let key = childArrayKey(entry);
                if (!key) {
                    key = this._baseChildKey(kind, path.slice(0, i + 1), basePathDesc) || 'fields';
                    entry[key] = [];
                }
                currentList = entry[key];
            }
        }
        return currentEntry;
    }

    _baseChildKey(kind, path, fallbackDesc = null) {
        // найти базовый дескриптор по пути
        let list = this.baseline[kind] || [];
        let desc = null;
        for (const id of path) {
            desc = (list || []).find(x => x && String(x.id) === String(id)) || null;
            if (!desc)
                return '';
            list = childListOf(desc);
        }
        return childArrayKey(desc) || childArrayKey(fallbackDesc) || 'fields';
    }

    _ensureOwnEntry(node, create = true) {
        const baseDesc = node.baseDesc;
        const list = this._ownListFor(node.kind);
        // рекурсивно создаём/находим цепочку
        let currentList = list;
        let entry = null;
        for (let i = 0; i < node.path.length; i++) {
            const id = String(node.path[i]);
            entry = currentList.find(x => x && String(x.id) === id);
            if (!entry) {
                if (!create)
                    return null;
                entry = { id };
                currentList.push(entry);
            }
            if (i < node.path.length - 1) {
                const baseChildKey = this._baseChildKey(node.kind, node.path.slice(0, i + 1), baseDesc);
                let key = childArrayKey(entry) || baseChildKey || 'fields';
                if (!Array.isArray(entry[key])) {
                    // если в записи был другой ключ, оставляем его и создаём нужный
                    entry[key] = Array.isArray(entry[key]) ? entry[key] : [];
                }
                currentList = entry[key];
            }
        }
        return entry;
    }

    _cleanupEmptyOwn(kind, path) {
        const list = this._ownListFor(kind);
        const chain = [];
        let currentList = list;
        for (let i = 0; i < path.length; i++) {
            const id = String(path[i]);
            const idx = currentList.findIndex(x => x && String(x.id) === id);
            if (idx < 0)
                return;
            const entry = currentList[idx];
            chain.push({ list: currentList, idx, entry, path: path.slice(0, i + 1) });
            if (i < path.length - 1) {
                const key = childArrayKey(entry);
                if (!key || !Array.isArray(entry[key]))
                    return;
                currentList = entry[key];
            }
        }
        for (let i = chain.length - 1; i >= 0; i--) {
            const { list: l, idx, entry, path: entryPath } = chain[i];
            const isNew = this.newPaths.has(this.pathKey(kind, entryPath));
            const keys = Object.keys(entry).filter(k => k !== 'id');
            if (!isNew && (!keys.length || (keys.length === 1 && Array.isArray(entry[keys[0]]) && !entry[keys[0]].length)))
                l.splice(idx, 1);
        }
    }

    pathKey(kind, path) {
        return `${kind}/${(path || []).join('/')}`;
    }

    isNew(uid) {
        const node = this.findNode(uid);
        if (!node)
            return false;
        return this.newPaths.has(this.pathKey(node.kind, node.path));
    }

    /* --- свойства --- */

    getProperty(uid, key) {
        const node = this.findNode(uid);
        if (!node)
            return undefined;
        const d = node.descriptor || {};
        if (key === 'enabled')
            return d.enabled !== false;
        if (key === 'list' || key === 'items' || key === 'values') {
            const v = d[key];
            if (Array.isArray(v))
                return v.map(x => typeof x === 'object' ? String(x.value ?? x.id ?? x.label ?? '') : String(x));
            if (typeof v === 'string' && v.trim())
                return v.split(',').map(s => s.trim()).filter(Boolean);
            if (v && typeof v === 'object')
                return Object.keys(v);
            return [];
        }
        if (key === 'options' || key === 'other')
            return d[key] === undefined ? '' : JSON.stringify(d[key], null, 2);
        if (key === 'secret') {
            if (d.secret === true)
                return 'true';
            if (d.secret === false)
                return 'false';
            return d.secret ?? '';
        }
        if (key === 'id')
            return node.id;
        if (key === 'type') {
            const raw = String(d.type ?? '').trim();
            if (!raw)
                return '';
            const lower = raw.toLowerCase();
            const display = {
                string: 'String', text: 'Text', number: 'Number', money: 'Money', integer: 'Integer',
                boolean: 'Boolean', date: 'Date', datetime: 'DateTime', enum: 'Enum',
                select: 'Select', link: 'Link', struct: 'Struct', table: 'Table', file: 'File',
                button: 'Button', password: 'Password', url: 'Url', email: 'Email', tel: 'Tel',
                color: 'Color', radio: 'Radio',
            };
            return display[lower] || raw;
        }
        return d[key];
    }

    isPropertyReadonly(uid, key) {
        const node = this.findNode(uid);
        if (!node)
            return true;
        if (node.removed)
            return true;
        if (key === 'id')
            return node.inherited || !this.isNew(uid);
        return false;
    }

    isPropertyOverridden(uid, key) {
        const node = this.findNode(uid);
        if (!node || !node.inherited)
            return false;
        const own = node.ownDesc || this._ownEntryForNode(node);
        if (!own)
            return false;
        if (key === 'enabled')
            return Object.hasOwn(own, 'enabled');
        return Object.hasOwn(own, key);
    }

    _ownEntryForNode(node) {
        if (!node)
            return null;
        return this._descendOwn(node.kind, node.path, false);
    }

    setProperty(uid, key, value) {
        const node = this.findNode(uid);
        if (!node || node.removed)
            return false;
        if (key === 'id')
            return this.renameNode(uid, value);
        if (this.isPropertyReadonly(uid, key))
            return false;
        const baseDesc = node.baseDesc;
        const entry = this._ensureOwnEntry(node, true);
        if (!entry)
            return false;
        const setVal = (v) => {
            if (v === undefined)
                delete entry[key];
            else
                entry[key] = v;
        };
        switch (key) {
            case 'enabled':
                if (value === false)
                    entry.enabled = false;
                else if (baseDesc && baseDesc.enabled !== false)
                    delete entry.enabled;
                else if (!node.inherited)
                    delete entry.enabled;
                else
                    entry.enabled = true;
                break;
            case 'required':
            case 'optional':
            case 'readonly':
            case 'disabled':
            case 'multiple':
            case 'allowOther':
            case 'analytic':
            case 'formatMoney':
            case 'errorInvert':
            case 'total':
            case 'table':
            case 'to_inherit':
            case 'isSecret':
            case 'money':
                setVal(Boolean(value));
                break;
            case 'span':
            case 'colSpan':
            case 'width': {
                const n = value === '' || value === undefined || value === null ? undefined : Number(value);
                setVal(Number.isFinite(n) ? n : undefined);
                break;
            }
            case 'secret': {
                const s = String(value ?? '').trim();
                if (s === 'true')
                    entry.secret = true;
                else if (s === 'false' || s === '')
                    delete entry.secret;
                else
                    entry.secret = s;
                break;
            }
            case 'list':
            case 'items':
            case 'values':
                entry[key] = Array.isArray(value)
                    ? value.map(v => String(v ?? '').trim()).filter(Boolean)
                    : String(value ?? '').split(',').map(s => s.trim()).filter(Boolean);
                break;
            case 'options':
            case 'other': {
                if (value === '' || value === undefined || value === null) {
                    delete entry[key];
                    break;
                }
                try {
                    const parsed = typeof value === 'string' ? JSON.parse(value) : value;
                    if (parsed === null || parsed === undefined)
                        delete entry[key];
                    else
                        entry[key] = parsed;
                }
                catch { /* некорректный JSON не применяем */ }
                break;
            }
            default:
                setVal(value === '' && key !== 'placeholder' && key !== 'hint' && key !== 'expression' && key !== 'when' && key !== 'calc' ? undefined : value);
        }
        if (this._isOnlyId(entry))
            this._cleanupEmptyOwn(node.kind, node.path);
        this.invalidate();
        return true;
    }

    _isOnlyId(entry) {
        if (!entry)
            return true;
        return Object.keys(entry).every(k => k === 'id');
    }

    resetProperty(uid, key) {
        const node = this.findNode(uid);
        if (!node || !node.inherited)
            return false;
        const entry = this._ownEntryForNode(node);
        if (!entry)
            return false;
        delete entry[key];
        this._cleanupEmptyOwn(node.kind, node.path);
        this.invalidate();
        return true;
    }

    resetAllOverrides(uid) {
        const node = this.findNode(uid);
        if (!node || !node.inherited)
            return false;
        const removed = this._removeOwnEntry(node.kind, node.path);
        this.invalidate();
        return removed;
    }

    _removeOwnEntry(kind, path) {
        const list = this._ownListFor(kind);
        let currentList = list;
        const chain = [];
        for (let i = 0; i < path.length; i++) {
            const id = String(path[i]);
            const idx = currentList.findIndex(x => x && String(x.id) === id);
            if (idx < 0)
                return false;
            const entry = currentList[idx];
            chain.push({ list: currentList, idx, entry });
            if (i < path.length - 1) {
                const key = childArrayKey(entry);
                if (!key || !Array.isArray(entry[key]))
                    return false;
                currentList = entry[key];
            }
        }
        const last = chain[chain.length - 1];
        last.list.splice(last.idx, 1);
        for (let i = chain.length - 2; i >= 0; i--) {
            const { list: l, idx, entry } = chain[i];
            const keys = Object.keys(entry).filter(k => k !== 'id');
            if (!keys.length || (keys.length === 1 && Array.isArray(entry[keys[0]]) && !entry[keys[0]].length))
                l.splice(idx, 1);
        }
        return true;
    }

    disableField(uid) {
        const node = this.findNode(uid);
        if (!node || node.removed)
            return false;
        const entry = this._ensureOwnEntry(node, true);
        if (!entry)
            return false;
        entry.enabled = false;
        this.invalidate();
        return true;
    }

    enableField(uid) {
        const node = this.findNode(uid);
        if (!node)
            return false;
        const entry = this._ownEntryForNode(node);
        if (!entry)
            return false;
        delete entry.enabled;
        this._cleanupEmptyOwn(node.kind, node.path);
        this.invalidate();
        return true;
    }

    removeInheritedField(uid) {
        const node = this.findNode(uid);
        if (!node || !node.inherited || node.removed)
            return false;
        const entry = this._ensureOwnEntry(node, true);
        if (!entry)
            return false;
        entry.removed = true;
        this.invalidate();
        return true;
    }

    restoreInheritedField(uid) {
        const node = this.findNode(uid);
        if (!node || !node.removed)
            return false;
        const entry = this._ownEntryForNode(node);
        if (!entry)
            return false;
        delete entry.removed;
        this._cleanupEmptyOwn(node.kind, node.path);
        this.invalidate();
        return true;
    }

    removeOwnField(uid) {
        const node = this.findNode(uid);
        if (!node || node.inherited)
            return false;
        const key = this.pathKey(node.kind, node.path);
        for (const p of [...this.newPaths]) {
            if (p === key || p.startsWith(key + '/'))
                this.newPaths.delete(p);
        }
        const removed = this._removeOwnEntry(node.kind, node.path);
        this.invalidate();
        return removed;
    }

    renameNode(uid, rawNewId) {
        const node = this.findNode(uid);
        if (!node || node.inherited || !this.isNew(uid))
            return false;
        const newId = String(rawNewId ?? '').trim();
        if (!isValidFieldId(newId) || newId === node.id)
            return false;
        const others = this.existingFields().filter(x => !(x.id === node.id && x.kind === node.kind));
        const check = validateNewField({ name: node.label, id: newId, existing: others, selfId: node.id });
        if (!check.ok)
            return false;
        const entry = this._ensureOwnEntry(node, true);
        if (!entry)
            return false;
        const oldPathKey = this.pathKey(node.kind, node.path);
        entry.id = newId;
        const newPath = [...node.path.slice(0, -1), newId];
        this.newPaths.delete(oldPathKey);
        this.newPaths.add(this.pathKey(node.kind, newPath));
        this.lastRenameUid = `${node.kind}/${newPath.join('/')}`;
        this.invalidate();
        return true;
    }

    addField({ kind = 'FIELDS', parentUid = '', name, type = 'String', tabular = false, id = null }) {
        const label = String(name ?? '').trim();
        const fieldId = String(id ?? toFieldId(label)).trim();
        const check = validateNewField({ name: label, id: fieldId, existing: this.existingFields() });
        if (!check.ok)
            return { ok: false, error: check.error };
        const descriptor = { id: fieldId, label, type: tabular ? 'Table' : (type || 'String') };
        if (tabular) {
            descriptor.type = 'Table';
            descriptor.table = true;
            descriptor.fields = [];
        }
        let list;
        const parentNode = parentUid ? this.findNode(parentUid) : null;
        if (parentNode) {
            const baseKey = parentNode.baseDesc ? childArrayKey(parentNode.baseDesc) : '';
            const key = baseKey || childArrayKey(parentNode.descriptor) || 'fields';
            const entry = this._ensureOwnEntry(parentNode, true);
            if (!Array.isArray(entry[key]))
                entry[key] = [];
            list = entry[key];
        }
        else {
            list = this._ownListFor(kind);
        }
        list.push(descriptor);
        const newPath = parentNode
            ? [...parentNode.path, fieldId]
            : [fieldId];
        this.newPaths.add(this.pathKey(kind, newPath));
        this.invalidate();
        return { ok: true, uid: `${kind}/${newPath.join('/')}`, descriptor };
    }

    /* --- подсказки для редактора выражений --- */

    suggestionsFor(uid) {
        const suggestions = [];
        const add = (value, caption, meta) => suggestions.push({ value, caption, meta });
        for (const root of ['STATIC/', 'INFO/', 'PARENT/'])
            add(root, root.endsWith('/') ? root.slice(0, -1) : root, 'корень');
        for (const fn of ['sum(', 'count(', 'avg(', 'min(', 'max(', 'round(', 'abs(', 'coalesce(', 'concat(', 'string-length(', 'exists(', 'empty(', 'if (', 'for $r in ', 'and ', 'or ', 'not ', 'div ', 'mod ', 'then ', 'else ', 'return '])
            add(fn, fn, 'функция/слово');
        const seen = new Set();
        const walk = (node) => {
            const d = node.descriptor || {};
            if (!d.id)
                return;
            if (node.kind === 'STATIC') {
                const val = `STATIC/@${d.id}`;
                if (!seen.has(val)) {
                    seen.add(val);
                    add(val, `${node.label} (${d.id})`, 'STATIC');
                }
            }
            else if (!node.parentUid) {
                const val = `@${d.id}`;
                if (!seen.has(val)) {
                    seen.add(val);
                    add(val, `${node.label} (${d.id})`, 'поле');
                }
            }
            for (const ch of node.children || [])
                walk(ch);
        };
        const tree = this.getTree({ showHidden: false });
        for (const n of tree.STATIC || [])
            walk(n);
        for (const n of tree.FIELDS || [])
            walk(n);
        return suggestions;
    }

    /* --- прочие ключи --- */

    getExtraKeys(uid) {
        const node = this.findNode(uid);
        if (!node)
            return {};
        const d = node.descriptor || {};
        const out = {};
        for (const [k, v] of Object.entries(d)) {
            if (STRUCTURAL_KEYS.has(k) || Object.hasOwn(FIELD_PROPERTY_REGISTRY, k))
                continue;
            out[k] = v;
        }
        return out;
    }

    getExtraJson(uid) {
        const extra = this.getExtraKeys(uid);
        return Object.keys(extra).length ? JSON.stringify(extra, null, 2) : '';
    }

    setExtraJson(uid, text) {
        const node = this.findNode(uid);
        if (!node || node.removed)
            return false;
        const src = String(text ?? '').trim();
        let parsed = {};
        if (src) {
            try { parsed = JSON.parse(src); }
            catch { return false; }
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
                return false;
        }
        const oldExtra = this.getExtraKeys(uid);
        const entry = this._ensureOwnEntry(node, true);
        if (!entry)
            return false;
        for (const k of Object.keys(oldExtra)) {
            if (!(k in parsed))
                delete entry[k];
        }
        for (const [k, v] of Object.entries(parsed)) {
            if (STRUCTURAL_KEYS.has(k) || Object.hasOwn(FIELD_PROPERTY_REGISTRY, k))
                continue;
            entry[k] = v;
        }
        this._cleanupEmptyOwn(node.kind, node.path);
        this.invalidate();
        return true;
    }
}

function walkOwnChildren(field, fn) {
    const key = childArrayKey(field);
    if (key)
        fn(field[key]);
}

/* ---------- свойства для oda-property-grid ---------- */

/**
 * Список дескрипторов для FieldDescriptorInspector: { [key]: { $label, $cat, $order, $type/$fieldType/$control, get, set, ... } }
 */
export function buildInspectorProperties(model, uid) {
    const out = {};
    const ctxOf = (obj) => ({
        model: obj?._model || model,
        uid: obj?._uid ?? uid,
    });
    for (const [key, def] of Object.entries(FIELD_PROPERTY_REGISTRY)) {
        const prop = {
            $label: def.label,
            $cat: def.category,
            $order: def.order,
            $type: String,
            get() {
                const c = ctxOf(this);
                return c.model.getProperty(c.uid, key);
            },
            set(v) {
                const c = ctxOf(this);
                c.model.setProperty(c.uid, key, v);
            },
            $readonly: (obj) => {
                const c = ctxOf(obj);
                return c.model.isPropertyReadonly(c.uid, key);
            },
        };
        switch (def.editor) {
            case 'boolean':
                prop.$type = Boolean;
                break;
            case 'number':
                prop.$type = Number;
                prop.step = 1;
                break;
            case 'select':
                prop.$type = String;
                prop.$list = def.list;
                prop.allowEmpty = false;
                break;
            case 'icon':
                prop.$fieldType = 'icon';
                break;
            case 'tags':
                prop.$type = String;
                prop.$fieldType = 'tags';
                break;
            case 'json':
                prop.$control = 'oda-code-input';
                prop.$mode = 'json';
                break;
            case 'expression':
                prop.$control = 'work-expression-input';
                prop.$suggestions = (obj) => {
                    const c = ctxOf(obj);
                    return c.model.suggestionsFor(c.uid);
                };
                prop.$placeholder = 'напр. @цена * STATIC/@наценка';
                break;
            case 'text':
                prop.$fieldType = 'text';
                break;
            case 'secret':
            default:
                prop.$type = String;
                break;
        }
        if (key === 'type') {
            prop.$list = (obj) => {
                const c = ctxOf(obj);
                const node = c.model.findNode(c.uid);
                return node?.kind === 'STATIC' ? TYPE_SELECT : DATA_TYPE_SELECT;
            };
        }
        out[key] = prop;
    }
    out.extra = {
        $label: 'Прочие ключи (JSON)',
        $cat: 'Прочее',
        $order: 900,
        $type: String,
        $control: 'oda-code-input',
        $mode: 'json',
        $placeholder: '{ "ключ": значение }',
        get() {
            const c = ctxOf(this);
            return c.model.getExtraJson(c.uid);
        },
        set(v) {
            const c = ctxOf(this);
            c.model.setExtraJson(c.uid, v);
        },
        $readonly: (obj) => {
            const c = ctxOf(obj);
            const node = c.model.findNode(c.uid);
            return Boolean(node?.removed);
        },
    };
    return out;
}

/** Плоский список переопределённых свойств узла для UI сброса. */
export function overriddenProperties(model, uid) {
    const node = model.findNode(uid);
    if (!node || !node.inherited)
        return [];
    const own = node.ownDesc || (model._ownEntryForNode ? model._ownEntryForNode(node) : null);
    if (!own)
        return [];
    const out = [];
    for (const key of Object.keys(FIELD_PROPERTY_REGISTRY)) {
        if (key === 'id')
            continue;
        if (key === 'enabled') {
            if (Object.hasOwn(own, 'enabled'))
                out.push({ key, label: FIELD_PROPERTY_REGISTRY[key].label });
            continue;
        }
        if (Object.hasOwn(own, key))
            out.push({ key, label: FIELD_PROPERTY_REGISTRY[key].label });
    }
    if (node.ownDesc) {
        for (const key of Object.keys(node.ownDesc)) {
            if (STRUCTURAL_KEYS.has(key) || Object.hasOwn(FIELD_PROPERTY_REGISTRY, key))
                continue;
            out.push({ key, label: key, extra: true });
        }
    }
    return out;
}

/** Проверка выражений в дескрипторах (для блокировки сохранения); та же серверная проверка, что в checkSchema. */
export function validateExpressionsInMetadata(metadata) {
    return validateMetadataExpressions(metadata).map(e => `${e.field}.${e.key}: ${e.message}`);
}

/** Можно ли добавлять вложенное поле (контейнер Struct/Table или уже есть дети). */
export function canHaveChildren(descriptor, node = null) {
    if (!descriptor || typeof descriptor !== 'object')
        return false;
    const t = String(descriptor.type || '').trim().toLowerCase();
    if (descriptor.table === true || t === 'table' || t === 'struct')
        return true;
    if (Array.isArray(descriptor.fields) || Array.isArray(descriptor.FIELDS) || Array.isArray(descriptor.columns))
        return true;
    return Boolean(node?.children?.length);
}

/** Список известных дополнительных корней/полей для тестов/подсказок. */
export const EXPRESSION_ROOTS = Object.freeze(['STATIC', 'INFO', 'PARENT']);
