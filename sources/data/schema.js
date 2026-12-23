/**
 * Схема класса данных, собранная по единому механизму наследования (ветка `$folder` + `types` + `ancestor` + сам класс),
 * и её проверка.
 *
 * Правила слияния слоёв (от слабого к сильному: ветки `$folder` предков → оригинал `ancestor` → примеси `types` → собственный `$folder` → сам класс):
 *   - FIELDS   — слияние по id: более сильный слой уточняет свойства поля, новые поля — в конец;
 *                `removed: true` убирает унаследованное поле; поле с `to_inherit: false`
 *                действует только в своём классе;
 *   - POSTINGS — слияние по id: debit/credit и их analytics уточняются по ключам;
 *                `removed: true` убирает унаследованное правило;
 *   - OVERLAY  — поля записей-расширений виртуального справочника (как FIELDS);
 *   - AUTO_REGISTER, SOURCE — ближайшее определённое значение;
 *   - STATIC   — статические свойства класса (из слоёв `$folder` и собственного слоя).
 *
 * Если поле ссылается на класс-структуру ($struct):
 *   - при `table: false` (по умолчанию) тип поля — `'struct'` (вложенный объект со всеми полями структуры, рекурсивно);
 *   - при `table: true` тип поля — `'table'` (массив объектов этой структуры).
 * Если поле ссылается на справочник ($catalog, $virtual) — тип поля `'link'`.
 */
import { getClass, ancestors, descendants, isLeaf, classesGeneration } from './classes.js';
import { compile, BUILTIN_FUNCTIONS, validateMetadataExpressions } from './expr.js';
import { FIELD_TYPES } from './field-types.js';
import { formatFio } from './fio.js';
import { structureSubtypesSync } from '../server/class/scaffold.js';

/** Семейство типа класса: схема наследуется внутри семейства. */
export const FAMILY = Object.freeze({
    $catalog: 'catalog', $registry: 'catalog', $virtual: 'catalog',
    $struct: 'struct',
    $operation: 'operation',
    $account: 'account', $register: 'account',
    ...Object.fromEntries(structureSubtypesSync().map(t => [t, 'structure'])),
    $structure: 'structure', $project: 'structure',
    $plugin: 'module',
    $module: 'module',
});

export { FIELD_TYPES };
const TYPE_ALIASES = { timestamp: 'datetime', time: 'datetime', bool: 'boolean', int: 'integer', ref: 'link', array: 'table', structure: 'struct' };

/** Функции, которые ядро проведения передаёт в выражения правил. */
export const RULE_FUNCTIONS = Object.freeze(['norm', 'coef', 'unit_cost']);

/** Нормализованный тип поля ('' — неизвестный). */
export function fieldType(raw) {
    const t = String(raw ?? 'string').trim().toLowerCase();
    const n = TYPE_ALIASES[t] || t;
    return FIELD_TYPES.includes(n) ? n : '';
}

function clone(v) {
    return v === undefined ? undefined : structuredClone(v);
}

/** Слияние списков по id. inherited — признак слоя предка по Parent (учёт to_inherit:false). */
function mergeById(base, layer, inherited, mergeItem) {
    const out = base;
    for (const raw of Array.isArray(layer) ? layer : []) {
        if (!raw || typeof raw !== 'object' || !raw.id)
            continue;
        if (inherited && raw.to_inherit === false)
            continue;
        const id = String(raw.id);
        const i = out.findIndex(x => x.id === id);
        if (raw.removed) {
            if (i >= 0)
                out.splice(i, 1);
            continue;
        }
        if (i >= 0)
            out[i] = mergeItem(out[i], raw);
        else
            out.push(mergeItem({}, raw));
    }
    return out;
}

function mergeField(prev, raw) {
    const f = { ...prev, ...clone(raw), id: String(raw.id) };
    const prevSub = prev.FIELDS ?? prev.fields;
    const rawSub = raw.FIELDS ?? raw.fields;
    if (Array.isArray(prevSub) && Array.isArray(rawSub)) {
        f.FIELDS = mergeById(clone(prevSub), rawSub, false, mergeField);
        delete f.fields;
    }
    delete f.to_inherit;
    delete f.removed;
    return f;
}

function mergeSide(prev, raw) {
    if (!raw)
        return prev;
    return {
        ...prev,
        ...clone(raw),
        analytics: { ...(prev?.analytics || {}), ...(clone(raw.analytics) || {}) },
    };
}

function mergeRule(prev, raw) {
    const r = { ...prev, ...clone(raw), id: String(raw.id) };
    r.debit = mergeSide(prev.debit, raw.debit);
    r.credit = mergeSide(prev.credit, raw.credit);
    if (r.quantity !== undefined && r.qty === undefined)
        r.qty = r.quantity;
    delete r.quantity;
    delete r.removed;
    delete r.to_inherit;
    return r;
}

/** Путь организации ($project) или проекта ($project), внутри которых находится класс (или '' для корня). */
export function classBasePath(db, cid) {
    const chain = ancestors(db, cid, { self: true });
    for (let i = chain.length - 1; i >= 0; i--) {
        if (chain[i].type === '$project' || chain[i].own?.usersContainer === true)
            return chain[i].path;
    }
    return '';
}

function getDbCache(db) {
    let byDb = cache.get(db);
    if (!byDb || byDb.gen !== classesGeneration(db)) {
        byDb = { gen: classesGeneration(db), map: new Map(), ancByBase: new Map(), typeByBase: new Map() };
        cache.set(db, byDb);
    }
    return byDb;
}

/** Карта «ссылка слоя types (шаблон плагина) → рабочий класс проекта» в контексте базы. */
function typeMapForBase(db, basePath) {
    const byDb = getDbCache(db);
    if (byDb.typeByBase.has(basePath))
        return byDb.typeByBase.get(basePath);
    const map = new Map();
    for (const localCid of descendants(db, basePath, { self: false })) {
        const cls = getClass(db, localCid);
        for (const ref of ownTypes(cls?.own)) {
            if (!map.has(ref))
                map.set(ref, localCid);
        }
    }
    byDb.typeByBase.set(basePath, map);
    return map;
}

function ancestorMapForBase(db, basePath) {
    const byDb = getDbCache(db);
    let ancMap = byDb.ancByBase.get(basePath);
    if (ancMap)
        return ancMap;
    ancMap = new Map();
    const descCids = descendants(db, basePath, { self: false });
    for (const localCid of descCids) {
        let cur = getClass(db, localCid);
        const seen = new Set([localCid]);
        while (cur) {
            const rawAnc = cur.own?.ancestor ?? cur.own?.METADATA?.ancestor;
            if (typeof rawAnc !== 'string' || !rawAnc.trim())
                break;
            const ancCid = rawAnc.trim();
            if (seen.has(ancCid))
                break;
            seen.add(ancCid);
            if (!ancMap.has(ancCid))
                ancMap.set(ancCid, localCid);
            cur = getClass(db, ancCid);
        }
    }
    byDb.ancByBase.set(basePath, ancMap);
    return ancMap;
}

/**
 * Разрешить ссылку на класс в контексте организации ($project) или проекта ($project):
 * если внутри `basePath` есть класс, продолжающий `refPath` через `ancestor`, используется он;
 * иначе — указанный путь `refPath`.
 */
export function resolveInBase(db, basePath, refPath) {
    const ref = String(refPath ?? '').trim();
    if (!ref || !basePath || !ref.startsWith('/') || ref === basePath || ref.startsWith(basePath + '/'))
        return ref;
    return ancestorMapForBase(db, basePath).get(ref) || ref;
}

/**
 * Разрешить ссылку данных (поле-ссылка, счёт проводки, источник виртуального справочника)
 * в контексте проекта: шаблон плагина (`/PLUGINS/...` или его копия в проекте) адресует
 * рабочий класс проекта, связанный с шаблоном через `types` (или `ancestor`).
 */
export function resolveWorkingRefInBase(db, basePath, refPath) {
    const ref = String(refPath ?? '').trim();
    if (!ref || !basePath || !ref.startsWith('/'))
        return ref;
    const resolved = resolveInBase(db, basePath, ref);
    const byType = typeMapForBase(db, basePath);
    return byType.get(resolved) || byType.get(ref) || resolved;
}

/**
 * Найти продолжаемый класс по явной ссылке `ancestor` в `class.js`.
 */
export function findAncestor(db, cls) {
    if (!cls)
        return null;
    const explicit = cls.own?.ancestor ?? cls.own?.METADATA?.ancestor;
    if (typeof explicit === 'string' && explicit.trim()) {
        const hit = getClass(db, explicit.trim());
        if (hit && hit.cid !== cls.cid)
            return hit;
    }
    return null;
}

/** Цепочка явных ссылок `ancestor` от дальнего к ближнему (без самого `cls`). */
function ancestorChain(db, cls) {
    const chain = [];
    const seen = new Set([cls?.cid]);
    let cur = cls;
    while (cur) {
        const anc = findAncestor(db, cur);
        if (!anc || seen.has(anc.cid))
            break;
        seen.add(anc.cid);
        chain.unshift(anc);
        cur = anc;
    }
    return chain;
}

/** Цепочка типа из веток `$folder/$class` предков (и их `ancestor`), иначе `['$class', type]`. */
function resolveTypeChain(db, cls) {
    const type = cls?.type;
    if (!type || type === '$class')
        return ['$class'];
    const parents = ancestors(db, cls.cid, { self: false });
    for (const p of parents) {
        for (const pa of ancestorChain(db, p)) {
            const hit = pa.branch?.chains?.[type];
            if (Array.isArray(hit) && hit.length)
                return hit;
        }
        const hit = p.branch?.chains?.[type];
        if (Array.isArray(hit) && hit.length)
            return hit;
    }
    return ['$class', type];
}

/** Слои `class.js` из ветки `$folder/$class` узла `node` вдоль `steps`. */
function branchLayers(node, steps, axis, inherited, isMixin = false) {
    const layers = node?.branch?.layers;
    if (!layers || typeof layers !== 'object')
        return [];
    const out = [];
    for (let i = 1; i <= steps.length; i++) {
        const branchKey = steps.slice(0, i).join('/');
        const own = layers[branchKey];
        if (own && typeof own === 'object') {
            out.push({
                key: `${node.cid}|${branchKey}`,
                axis,
                cid: node.cid,
                path: node.path,
                type: node.type,
                branchKey,
                own,
                inherited,
                isMixin,
            });
        }
    }
    return out;
}

/** Список ссылок `types` (миксинов) из собственного слоя класса. */
function ownTypes(own) {
    const raw = own?.types ?? own?.TYPES ?? own?.METADATA?.types ?? own?.METADATA?.TYPES;
    return Array.isArray(raw) ? raw.map(x => String(x || '').trim()).filter(Boolean) : [];
}

/**
 * Отключён ли плагин-источник примеси (`disabled: true` на корне плагина или его копии).
 * Слой отключённого плагина не применяется к рабочему классу, данные при этом сохраняются.
 */
function isDisabledByPluginAncestor(db, cls) {
    const seen = new Set();
    for (let cur = cls; cur && !seen.has(cur.cid); cur = getClass(db, cur.parent)) {
        seen.add(cur.cid);
        if (cur.own?.disabled === true && cur.own?.allowDisable !== false)
            return true;
    }
    return false;
}

/**
 * Нормализовать поле (рекурсивно для структур $struct и табличных полей table: true).
 */
function normalizeField(db, f, basePath = '', seenStructs = new Set()) {
    const rawType = String(f.type ?? '').trim();
    const normType = fieldType(f.type);
    const isTable = f.table === true || normType === 'table';
    const pathFromType = rawType.startsWith('/') ? rawType : '';
    const rawRef = String(f.struct ?? f.target ?? f.catalog ?? pathFromType).trim();
    const refPath = rawRef ? resolveWorkingRefInBase(db, basePath, rawRef) : '';
    const refCls = (db && refPath) ? getClass(db, refPath) : null;
    const isStruct = refCls?.type === '$struct' || normType === 'struct' || Boolean(f.struct);

    if (isStruct) {
        let baseFields = [];
        if (refCls?.type === '$struct' && !seenStructs.has(refCls.cid)) {
            const nextSeen = new Set(seenStructs);
            nextSeen.add(refCls.cid);
            const structSchema = classSchema(db, refCls.cid, nextSeen);
            baseFields = (structSchema?.fields || []).map(clone);
        }
        const localRaw = (Array.isArray(f.FIELDS) ? f.FIELDS : Array.isArray(f.fields) ? f.fields : []).filter(x => x && x.id);
        const merged = localRaw.length
            ? mergeById(baseFields, localRaw, false, mergeField).map(x => normalizeField(db, { ...x, id: String(x.id) }, basePath, seenStructs))
            : baseFields;
        const out = {
            ...f,
            type: isTable ? 'table' : 'struct',
            table: isTable,
            fields: merged,
        };
        if (refCls)
            out.struct = refCls.cid;
        else if (refPath)
            out.struct = refPath;
        delete out.FIELDS;
        delete out.catalog;
        delete out.target;
        out.label ??= f.id;
        return out;
    }

    if (isTable) {
        const sub = (Array.isArray(f.FIELDS) ? f.FIELDS : Array.isArray(f.fields) ? f.fields : [])
            .filter(x => x && x.id).map(x => normalizeField(db, { ...x, id: String(x.id) }, basePath, seenStructs));
        const out = { ...f, type: 'table', table: true, fields: sub };
        delete out.FIELDS;
        out.label ??= f.id;
        return out;
    }

    if (normType === 'link' || pathFromType) {
        const out = { ...f, type: 'link', target: refCls ? refCls.cid : refPath };
        delete out.catalog;
        delete out.FIELDS;
        out.label ??= f.id;
        return out;
    }

    const out = { ...f, type: normType || 'string' };
    if (!normType)
        out.unknownType = String(f.type);
    delete out.FIELDS;
    out.label ??= f.id;
    return out;
}

const cache = new WeakMap();

/** Нормализовать LAYOUT: массив → { ROOT: [...] }, объект слоёв → { [layer]: [...] }. */
function normalizeLayout(raw) {
    if (!raw)
        return null;
    const normList = (arr) => (Array.isArray(arr) ? arr : [])
        .filter(x => x && typeof x === 'object' && x.id)
        .map(x => {
            const item = { id: String(x.id) };
            if (x.kind && ['field', 'header', 'divider', 'spacer'].includes(String(x.kind)))
                item.kind = String(x.kind);
            if (x.label !== undefined && x.label !== null && String(x.label) !== '')
                item.label = String(x.label);
            if (Number.isFinite(Number(x.span)))
                item.span = Math.max(2, Math.min(12, Math.round(Number(x.span))));
            if (x.hidden === true)
                item.hidden = true;
            return item;
        });
    if (Array.isArray(raw)) {
        const list = normList(raw);
        return list.length ? { ROOT: list } : null;
    }
    if (typeof raw === 'object') {
        const out = {};
        for (const [layer, arr] of Object.entries(raw)) {
            const list = normList(arr);
            if (list.length)
                out[String(layer)] = list;
        }
        return Object.keys(out).length ? out : null;
    }
    return null;
}

/**
 * Схема класса по единому механизму наследования:
 * ветки `$folder` предков → продолжаемый `ancestor` → примеси `types` → собственный `$folder` и сам класс.
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} ref путь класса
 * @param {Set<string>} [seenStructs] защита от циклов вложенных структур
 * @returns {{cid, path, type, family, label, icon, leaf, ancestor: string|null, types: string[],
 *            fields: object[], postings: object[], overlay: object[], autoRegister: boolean,
 *            source: object|null, layout: object|null, static: object[], layers: object[]} | null}
 */
export function classSchema(db, ref, seenStructs = new Set(), seenMixins = new Set()) {
    const cls = getClass(db, ref);
    if (!cls)
        return null;
    const byDb = getDbCache(db);
    if (!seenMixins.size) {
        const hit = byDb.map.get(cls.cid);
        if (hit)
            return hit;
    }

    const family = FAMILY[cls.type] || 'other';
    const basePath = classBasePath(db, cls.cid);
    const steps = resolveTypeChain(db, cls);
    const selfAncChain = ancestorChain(db, cls);
    const parentList = ancestors(db, cls.cid, { self: false });

    const rawLayers = [];

    // 1. Ветки $folder предков цепочки ancestor самого класса (сверху вниз)
    for (const anc of selfAncChain) {
        for (const ap of ancestors(db, anc.cid, { self: false })) {
            for (const apAnc of ancestorChain(db, ap))
                rawLayers.push(...branchLayers(apAnc, steps, 'branch', true));
            rawLayers.push(...branchLayers(ap, steps, 'branch', true));
        }
    }

    // 2. Ветки $folder предков самого класса (от корня к родителю; локальный предок перекрывает ancestor-предка)
    for (const p of parentList) {
        for (const pAnc of ancestorChain(db, p))
            rawLayers.push(...branchLayers(pAnc, steps, 'branch', true));
        rawLayers.push(...branchLayers(p, steps, 'branch', true));
    }

    // 3. Оригиналы цепочки ancestor (от дальнего к ближнему: собственная ветка $folder + корень метапапки)
    for (const anc of selfAncChain) {
        rawLayers.push(...branchLayers(anc, steps, 'ancestor', false));
        rawLayers.push({
            key: `${anc.cid}|self`,
            axis: 'ancestor',
            cid: anc.cid,
            path: anc.path,
            type: anc.type,
            branchKey: null,
            own: anc.own || {},
            inherited: false,
            isMixin: false,
        });
    }

    // 4. Примеси types (из цепочки ancestor и самого класса; сильнее родительского ancestor)
    const baseKeys = new Set(rawLayers.map(l => l.key));
    const typeRefs = [];
    for (const layer of [...selfAncChain, cls]) {
        for (const t of ownTypes(layer.own)) {
            const resolved = resolveInBase(db, basePath, t);
            if (!typeRefs.includes(resolved) && resolved !== cls.cid)
                typeRefs.push(resolved);
        }
    }
    const nextMixins = new Set(seenMixins);
    nextMixins.add(cls.cid);
    for (const tRef of typeRefs) {
        const tCls = getClass(db, tRef);
        if (!tCls || nextMixins.has(tCls.cid))
            continue;
        if (isDisabledByPluginAncestor(db, tCls))
            continue;
        const mixSchema = classSchema(db, tCls.cid, seenStructs, nextMixins);
        for (const ml of mixSchema?.layers || []) {
            if (!baseKeys.has(ml.key))
                rawLayers.push({ ...ml, axis: 'types', inherited: true, isMixin: true });
        }
    }

    // 5. Собственная ветка $folder узла (действует на сам узел и потомков) и собственный слой class.js
    rawLayers.push(...branchLayers(cls, steps, 'self', false));
    rawLayers.push({
        key: `${cls.cid}|self`,
        axis: 'self',
        cid: cls.cid,
        path: cls.path,
        type: cls.type,
        branchKey: null,
        own: cls.own || {},
        inherited: false,
        isMixin: false,
    });

    // Дедупликация по (cid, branchKey|self): оставляем последнее (наиболее сильное) вхождение
    const sequence = [];
    const seenKeys = new Set();
    for (let i = rawLayers.length - 1; i >= 0; i--) {
        const l = rawLayers[i];
        if (!seenKeys.has(l.key)) {
            seenKeys.add(l.key);
            sequence.unshift(l);
        }
    }

    const NUM_FIELD_CANDIDATES = ['num', 'doc_number', 'order_number', 'number', 'doc_num'];
    let fields = [], postings = [], overlay = [], staticFields = [];
    let autoRegister = false, source = null, norms = null, numerator = null, layout = null, icon = '', byOwner = false;
    for (const layer of sequence) {
        const own = layer.own || {};
        const meta = own.METADATA || {};
        fields = mergeById(fields, meta.FIELDS, layer.inherited, mergeField);
        postings = mergeById(postings, meta.POSTINGS, layer.inherited, mergeRule);
        overlay = mergeById(overlay, own.OVERLAY ?? meta.OVERLAY, layer.inherited, mergeField);
        if (Array.isArray(meta.STATIC))
            staticFields = mergeById(staticFields, meta.STATIC, false, mergeField);
        if (typeof own.AUTO_REGISTER === 'boolean')
            autoRegister = own.AUTO_REGISTER;
        if (typeof own.byOwner === 'boolean')
            byOwner = own.byOwner;
        if (own.SOURCE && typeof own.SOURCE === 'object')
            source = { ...(source || {}), ...clone(own.SOURCE) };
        if (own.NORMS !== undefined)
            norms = clone(own.NORMS);
        if (typeof own.icon === 'string' && own.icon)
            icon = own.icon;
        const rawLayout = own.LAYOUT ?? meta.LAYOUT;
        if (rawLayout === false) {
            layout = null;
        }
        else {
            const normLay = normalizeLayout(rawLayout);
            if (normLay)
                layout = { ...(layout || {}), ...normLay };
        }
        const rawNum = own.NUMERATOR ?? meta.NUMERATOR;
        if (rawNum === false)
            numerator = { enabled: false };
        else if (rawNum && typeof rawNum === 'object')
            numerator = { ...(numerator || {}), ...clone(rawNum) };
    }

    const staticValues = {};
    const staticIds = new Set(staticFields
        .filter(f => f?.id && !f.secret && !f.isSecret && String(f.type || '').toLowerCase() !== 'password')
        .map(f => f.id));
    for (const layer of sequence) {
        const own = layer.own || {};
        for (const id of staticIds) {
            if (Object.hasOwn(own, id) && typeof own[id] !== 'function')
                staticValues[id] = clone(own[id]);
        }
    }

    let resolvedNumerator = null;
    if (family === 'operation') {
        const baseNum = numerator || { enabled: true, reset: 'year', pad: 0, prefix: '' };
        if (baseNum.enabled !== false) {
            let numFieldId = baseNum.field || '';
            if (!numFieldId || !fields.some(f => f.id === numFieldId)) {
                const existing = fields.find(f => NUM_FIELD_CANDIDATES.includes(f.id));
                numFieldId = existing ? existing.id : '';
            }
            if (!numFieldId && numerator && baseNum.autoField !== false) {
                numFieldId = baseNum.field || 'num';
                fields.unshift({ id: numFieldId, label: baseNum.label || 'Номер', type: 'string' });
            }
            if (numFieldId) {
                resolvedNumerator = {
                    enabled: true,
                    field: numFieldId,
                    reset: ['year', 'quarter', 'month', 'day', 'never'].includes(baseNum.reset) ? baseNum.reset : 'year',
                    pad: Math.max(0, Number(baseNum.pad) || 0),
                    prefix: String(baseNum.prefix || ''),
                    scope: baseNum.scope === 'root' ? 'root' : 'class',
                };
            }
        }
        else {
            resolvedNumerator = { enabled: false };
        }
    }

    // Если виртуальный справочник вложен в реальный справочник ($catalog) и не задал SOURCE.registry явно —
    // его реестром-источником по умолчанию служит ближайший родительский справочник.
    if (cls.type === '$virtual' && source && !source.registry) {
        for (let i = parentList.length - 1; i >= 0; i--) {
            if (parentList[i].type === '$catalog' && parentList[i].parent) {
                source.registry = parentList[i].cid;
                break;
            }
        }
    }

    // Привязываем ссылки на счета и источники виртуального справочника к контексту $project / $project
    if (basePath) {
        postings = postings.map(r => ({
            ...r,
            debit: r.debit?.account ? { ...r.debit, account: resolveWorkingRefInBase(db, basePath, r.debit.account) } : r.debit,
            credit: r.credit?.account ? { ...r.credit, account: resolveWorkingRefInBase(db, basePath, r.credit.account) } : r.credit,
        }));
        if (source) {
            if (source.registry)
                source.registry = resolveWorkingRefInBase(db, basePath, source.registry);
            if (source.account)
                source.account = resolveWorkingRefInBase(db, basePath, source.account);
        }
    }

    const directAnc = findAncestor(db, cls);
    // Класс является листом, если у него нет дочерних классов в текущем дереве И у его прямого Ancestor нет дочерних классов
    const leaf = isLeaf(db, cls.cid) && (!directAnc || isLeaf(db, directAnc.cid));

    const schema = {
        cid: cls.cid,
        path: cls.path,
        type: cls.type,
        family,
        label: cls.label,
        icon,
        leaf,
        abstract: Boolean(cls.own?.abstract),
        byOwner,
        ancestor: directAnc ? directAnc.cid : null,
        types: typeRefs,
        fields: fields.map(f => normalizeField(db, f, basePath, seenStructs)),
        postings,
        overlay: overlay.map(f => normalizeField(db, f, basePath, seenStructs)),
        autoRegister,
        numerator: resolvedNumerator,
        source,
        norms,
        layout,
        static: staticFields,
        staticValues,
        layers: sequence,
    };
    if (!seenMixins.size)
        byDb.map.set(cls.cid, schema);
    return schema;
}

/** Поля-аналитики счёта (Link с analytic: true). */
export function analyticSlots(schema) {
    return schema.fields.filter(f => f.analytic && f.type === 'link');
}

/** Заголовок объекта по схеме: поле name, иначе ФИО, иначе первое строковое. */
export function objectTitle(schema, body = {}) {
    if (body.name)
        return String(body.name);
    if (body.fio && typeof body.fio === 'object') {
        const fioName = formatFio(body.fio, 'Именительный');
        if (fioName)
            return fioName;
    }
    const f = schema?.fields.find(x => (x.type === 'string' || x.type === 'text') && body[x.id]);
    return f ? String(body[f.id]) : '';
}

/**
 * Проверка схемы класса. Для листа операций — полнота правил проводок:
 * оба счёта существуют, это листья-счета, выражения разбираются и ссылаются
 * на известные поля, все аналитики счетов сопоставлены.
 * @returns {string[]} ошибки (пусто — схема корректна)
 */
export function checkSchema(db, ref) {
    const s = classSchema(db, ref);
    if (!s)
        return [`класс ${ref} не найден`];
    const errors = [];
    const at = `${s.path}`;
    for (const tRef of s.types || []) {
        if (!getClass(db, tRef))
            errors.push(`${at}: тип-миксин (types) ${tRef} не найден`);
    }
    const checkFields = (list, where) => {
        const ids = new Set();
        for (const f of list) {
            if (ids.has(f.id))
                errors.push(`${at}: поле «${where}${f.id}» объявлено дважды`);
            ids.add(f.id);
            if (f.unknownType)
                errors.push(`${at}: поле «${where}${f.id}» — неизвестный тип «${f.unknownType}»`);
            if (f.type === 'link') {
                if (!f.target)
                    errors.push(`${at}: поле-ссылка «${where}${f.id}» без целевого класса (target)`);
                else if (!getClass(db, f.target))
                    errors.push(`${at}: поле-ссылка «${where}${f.id}» — класс ${f.target} не найден`);
            }
            if (f.type === 'struct' || f.type === 'table') {
                if (f.struct) {
                    const sc = getClass(db, f.struct);
                    if (!sc)
                        errors.push(`${at}: поле «${where}${f.id}» — структура ${f.struct} не найдена`);
                    else if (sc.type !== '$struct')
                        errors.push(`${at}: поле «${where}${f.id}» — класс ${f.struct} не является структурой ($struct)`);
                }
                if (!f.fields.length)
                    errors.push(`${at}: ${f.type === 'table' ? 'табличная часть' : 'структура'} «${where}${f.id}» без полей`);
                checkFields(f.fields, `${where}${f.id}.`);
            }
        }
    };
    checkFields(s.fields, '');
    checkFields(s.overlay, 'overlay.');
    for (const e of validateMetadataExpressions({ FIELDS: s.fields, STATIC: s.static }))
        errors.push(`${at}: поле «${e.field}» — ${e.key}: ${e.message}`);

    if (s.layout && typeof s.layout === 'object') {
        const rootFieldIds = new Set(s.fields.map(f => f.id));
        rootFieldIds.add('time');
        for (const [layerName, items] of Object.entries(s.layout)) {
            if (!Array.isArray(items))
                continue;
            let allowedIds = layerName === 'ROOT' ? rootFieldIds : null;
            if (!allowedIds) {
                const sub = s.fields.find(f => f.id === layerName && (f.type === 'struct' || f.type === 'table'));
                if (sub)
                    allowedIds = new Set((sub.fields || []).map(x => x.id));
            }
            for (const item of items) {
                const kind = item.kind || 'field';
                if (kind === 'field' && allowedIds && !allowedIds.has(item.id))
                    errors.push(`${at}: LAYOUT[${layerName}] ссылается на неизвестное поле «${item.id}»`);
            }
        }
    }

    if (s.family === 'operation' && s.leaf)
        for (const rule of s.postings)
            errors.push(...checkRule(db, s, rule));
    return errors;
}

function checkRule(db, s, rule) {
    const errors = [];
    const at = `${s.path}: правило «${rule.id}»`;
    const top = new Set(s.fields.map(f => f.id));
    let rowFields = null;
    if (rule.each) {
        const table = s.fields.find(f => f.id === rule.each);
        if (!table || table.type !== 'table')
            errors.push(`${at}: each — «${rule.each}» не табличная часть`);
        else
            rowFields = new Set(table.fields.map(f => f.id));
    }
    const known = new Set([...BUILTIN_FUNCTIONS, ...RULE_FUNCTIONS]);
    const allNested = new Set();
    const collectNested = (list) => {
        for (const f of list || []) {
            if (f?.id)
                allNested.add(f.id);
            collectNested(f?.fields || []);
        }
    };
    collectNested(s.fields);
    const rowScope = rowFields || allNested;
    const checkExpr = (src, what) => {
        let c;
        try {
            c = compile(src);
        }
        catch (e) {
            errors.push(`${at}: ${what} — ${e.message}`);
            return;
        }
        for (const name of c.names || []) {
            if (name === 'row' && rowFields)
                continue;
            if (!top.has(name))
                errors.push(`${at}: ${what} — неизвестное поле «${name}»`);
        }
        for (const name of c.rowNames || []) {
            if (!rowScope.has(name))
                errors.push(`${at}: ${what} — неизвестное поле строки «${name}»`);
        }
        for (const fn of c.calls || []) {
            if (!known.has(fn))
                errors.push(`${at}: ${what} — неизвестная функция ${fn}()`);
        }
    };

    if (rule.amount === undefined && rule.qty === undefined)
        errors.push(`${at}: нет ни суммы (amount), ни количества (qty)`);
    for (const key of ['amount', 'qty', 'qty2', 'unit', 'item', 'when']) {
        if (rule[key] !== undefined && rule[key] !== '')
            checkExpr(rule[key], key);
    }
    if (rule.unit && !rule.item)
        errors.push(`${at}: единица (unit) без номенклатуры (item) — коэффициент к базовой единице не определить`);
    for (const side of ['debit', 'credit']) {
        const acc = rule[side]?.account;
        const name = side === 'debit' ? 'дебет' : 'кредит';
        if (!acc) {
            errors.push(`${at}: не задан счёт (${name})`);
            continue;
        }
        const accSchema = classSchema(db, acc);
        if (!accSchema) {
            errors.push(`${at}: счёт ${acc} (${name}) не найден`);
            continue;
        }
        if (accSchema.type !== '$account')
            errors.push(`${at}: ${acc} (${name}) — не счёт`);
        else if (!accSchema.leaf)
            errors.push(`${at}: ${acc} (${name}) — не лист, проводка возможна только на субсчёт`);
        const map = rule[side].analytics || {};
        const accSlots = analyticSlots(accSchema);
        const hasRequiredSlots = accSlots.some(x => x.required === true);
        for (const slot of accSlots) {
            if (map[slot.id] === undefined || map[slot.id] === '') {
                if (slot.optional === true || (hasRequiredSlots && slot.required !== true))
                    continue;
                errors.push(`${at}: аналитика «${slot.id}» счёта ${accSchema.label} (${name}) не сопоставлена`);
            }
            else
                checkExpr(map[slot.id], `аналитика ${name} «${slot.id}»`);
        }
        for (const key of Object.keys(map)) {
            if (!accSlots.some(f => f.id === key))
                errors.push(`${at}: у счёта ${accSchema.label} нет аналитики «${key}» (${name})`);
        }
    }
    return errors;
}
