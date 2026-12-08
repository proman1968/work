/**
 * Области поиска.
 *  - Проекция точки: физические папки, питающие её `~` (слои _tilde_layers + их цепочки
 *    inherit_ancestor), с виртуальной базой слоя. Документ слоя виден в точке по пути
 *    `база/относительный путь`; при совпадении относительного пути побеждает ближний слой.
 *  - Область документа — по политике доступа (access/policy.js), та же, что в canSee.
 *  - Контексты пользователя: (точка, роль) с весом близости — активная роль в точке,
 *    своя лента, другие роли в точке, точки на расстоянии 1…n по дереву.
 */
import { CONFIG } from './config.js';
import { DEV_MODE } from '../../host/config.js';
import * as store from './store.js';
import * as REFS from '../../server/access/refs.js';
import * as POLICY from '../../server/access/policy.js';
import { workPathOf } from './extract.js';
import { isTaskStorageSegment, taskOwnerUidFromPath } from '../agent/task-digest.js';

const LAYER_TTL = 5 * 60_000;
const layerCache = new Map();
const scopeCache = new Map();

/** Владелец кабинета/системный просмотр: видно всё, кроме секретов (их нет в индексе). */
export const OWNER_ROLE = Object.freeze({ id: 'OWNER', label: 'Владелец' });

export function invalidateLayers() {
    layerCache.clear();
    scopeCache.clear();
}

/**
 * Виртуальная база слоя внутри точки: слой вышестоящего класса (`/ORG/$class/$folder`)
 * виден в точке как `/ORG/DEPT/$class/$folder` — по этому пути файл открывается
 * с правами точки (как при навигации по ~).
 */
function splitLayerDir(dir) {
    const segs = dir.split('/').filter(Boolean);
    const i = segs.findIndex(s => s[0] === '$');
    return i < 0
        ? { owner: dir, tail: [] }
        : { owner: segs.length && i ? '/' + segs.slice(0, i).join('/') : '', tail: segs.slice(i + 1) };
}

/** База слоя в точке: метапапка точки + типизирующий хвост папки ($folder/$class/…). */
function baseInPoint(dir, cls) {
    const metaPath = cls.meta_folder?.path;
    const { tail } = splitLayerDir(dir);
    if (!metaPath)
        return dir;
    return tail.length ? metaPath + '/' + tail.join('/') : metaPath;
}

/**
 * Физические слои точки, ближний первым: [{dir, base}].
 * Слой — папка из ~ и цепочки наследования; собирается в folder.js (resolveLayerDirs).
 * @param {object} cls $class-точка
 */
export async function layersOf(cls) {
    const key = cls.path;
    const hit = layerCache.get(key);
    if (hit && Date.now() - hit.at < LAYER_TTL)
        return hit.layers;
    const layers = [];
    let rawDirs = [];
    try {
        rawDirs = await cls.resolveLayerDirs();
    }
    catch { /* нет слоёв */ }
    for (const raw of rawDirs) {
        const dir = workPathOf(raw);
        layers.push({ dir, base: baseInPoint(dir, cls), order: layers.length });
    }
    // Ближний первым: сама точка → вышестоящие классы по дереву → корневые типы;
    // при равенстве — более специфичный тип (длиннее хвост), затем порядок сборки ~.
    const own = cls.path || '';
    const proximity = (dir) => {
        const { owner, tail } = splitLayerDir(dir);
        const d = owner === own || owner.startsWith(own + '/') ? 0 : treeDistance(owner, own);
        return [d, -tail.length];
    };
    for (const l of layers)
        l.key = proximity(l.dir);
    layers.sort((a, b) => (a.key[0] - b.key[0]) || (a.key[1] - b.key[1]) || (a.order - b.order));
    layerCache.set(key, { at: Date.now(), layers });
    return layers;
}

function parseMeta(doc) {
    if (doc._meta !== undefined)
        return doc._meta;
    try {
        doc._meta = doc.meta ? JSON.parse(doc.meta) : null;
    }
    catch {
        doc._meta = null;
    }
    return doc._meta;
}

function hasHiddenScopeSegment(segs) {
    for (let i = 0; i < segs.length; i++) {
        const s = segs[i];
        if (s[0] === '$')
            return true;
        if (s[0] === '.') {
            if (isTaskStorageSegment(s) && segs[i + 1] !== 'history')
                continue;
            return true;
        }
    }
    return false;
}

export function isTaskOwnerAllowed(role, area, doc, uid) {
    if (!role)
        return false;
    if (role.id === 'BOSS' || role.id === 'OWNER')
        return true;
    const isTask = doc?.kind === 'task' || Boolean(taskOwnerUidFromPath(doc?.path));
    if (!isTask)
        return true;
    if (area?.kind === POLICY.AREA.FILES) {
        if (!uid)
            return false;
        const meta = parseMeta(doc);
        const owner = String(meta?.owner || taskOwnerUidFromPath(doc?.path) || '').toUpperCase();
        return Boolean(owner && owner === String(uid).toUpperCase());
    }
    return true;
}

function readable(role, area, doc, uid) {
    if (area.kind === POLICY.AREA.LOGS && !POLICY.seesFullFeed(role))
        return POLICY.isOwnLogRow(parseMeta(doc), uid);
    if (!POLICY.canRead(role, area, { logsContainer: false }))
        return false;
    return isTaskOwnerAllowed(role, area, doc, uid);
}

/**
 * Документы, видимые в точке через роль: [{path, hash, kind, title, meta, virtual, area, rank}].
 * @param {object} cls Точка
 * @param {object} role Нормализованная роль (или OWNER_ROLE)
 * @param {string} [uid]
 */
export async function scopeDocs(cls, role, uid) {
    const gen = store.currentGeneration();
    const cacheKey = cls.path + '|' + role.id + '|' + (uid || '');
    const hit = scopeCache.get(cacheKey);
    if (hit && hit.gen === gen)
        return hit.docs;
    const declared = await cls.declared_roles;
    const roleIds = Object.keys(declared);
    const out = new Map();
    const push = (doc, virtual, key, rank, area) => {
        if (out.has(key))
            return;
        if (!readable(role, area, doc, uid))
            return;
        out.set(key, { ...doc, virtual, area, rank, point: cls.path || '/' });
    };
    // собственное дерево точки вне метапапки (обычные папки класса) — система точки
    const ownDir = workPathOf(cls.real_dir);
    for (const doc of store.docsByClassDir(ownDir)) {
        const rel = doc.path.slice(ownDir.length + 1);
        const segs = rel.split('/');
        if (hasHiddenScopeSegment(segs))
            continue;
        push(doc, (cls.path || '') + '/' + rel, 'own:' + rel, 0, { kind: POLICY.AREA.SYSTEM });
    }
    const layers = await layersOf(cls);
    layers.forEach((layer, rank) => {
        for (const doc of store.docsUnder(layer.dir)) {
            const rel = doc.path.slice(layer.dir.length + 1);
            const segs = rel.split('/');
            if (hasHiddenScopeSegment(segs))
                continue;
            push(doc, layer.base + '/' + rel, rel, rank + 1, POLICY.areaOfSegments(segs, roleIds));
        }
    });
    const docs = [...out.values()];
    scopeCache.set(cacheKey, { gen, docs });
    if (scopeCache.size > 500)
        scopeCache.delete(scopeCache.keys().next().value);
    return docs;
}

/** Документы ленты пользователя: цели записей кабинета (снимки) — как есть, по физическому пути. */
export async function feedDocs(uid, onMissing) {
    const targets = await REFS.targetsOf(uid);
    const paths = targets.map(t => t.target);
    const docs = store.docsByPaths(paths);
    if (onMissing) {
        const found = new Set(docs.map(d => d.path));
        for (const p of paths)
            if (!found.has(p))
                onMissing(p);
    }
    return docs.map(d => ({ ...d, virtual: d.path, area: { kind: POLICY.AREA.SYSTEM }, rank: 0, feed: true }));
}

function segsOf(path) {
    return String(path || '').split('/').filter(Boolean);
}

/** Расстояние по дереву организации между путями классов. */
export function treeDistance(a, b) {
    const x = segsOf(a);
    const y = segsOf(b);
    let i = 0;
    while (i < x.length && i < y.length && x[i] === y[i])
        i++;
    return (x.length - i) + (y.length - i);
}

/**
 * Проверка вертикального конуса контекста от basePointPath:
 * если basePointPath находится внутри /PROJECTS/<Орг>[/<Подразделение>...],
 * разрешены только дочерние элементы («вниз») и предки/общие модули («вверх»),
 * а соседние организации и соседние подразделения («влево-вправо») исключаются.
 */
export function inVerticalCone(targetPath, basePointPath) {
    const baseSegs = segsOf(basePointPath);
    if ((baseSegs[0] !== 'PROJECTS') || baseSegs.length < 2)
        return true;
    const orgId = baseSegs[1];
    if (!orgId || orgId[0] === '$' || orgId[0] === '.' || orgId === '~')
        return true;
    const cone = [baseSegs[0], orgId];
    if (baseSegs.length >= 3 && baseSegs[2] !== 'MODULES') {
        for (let i = 2; i < baseSegs.length; i++) {
            const s = baseSegs[i];
            if (!s || s[0] === '$' || s[0] === '.' || s === '~')
                break;
            cone.push(s);
        }
    }
    const segs = segsOf(targetPath);
    if ((segs[0] !== 'PROJECTS') || segs.length < 2)
        return true;
    const orgSeg = segs[1];
    if (orgSeg[0] === '$' || orgSeg[0] === '.' || orgSeg === '~')
        return true;
    if (segs[0] !== cone[0] || orgSeg !== cone[1])
        return false;
    if (cone.length > 2 && segs.length >= 3 && segs[2] !== 'MODULES') {
        for (let i = 2; i < cone.length && i < segs.length; i++) {
            const s = segs[i];
            if (s[0] === '$' || s[0] === '.' || s === '~')
                return true;
            if (s !== cone[i])
                return false;
        }
    }
    return true;
}

/**
 * Контексты поиска от точки.
 * @param {object} point Элемент, от которого ищут
 * @param {object} params session, role, rings
 * @returns {Promise<Array<{cls, role, weight, distance, kind}>>}
 */
export async function buildContexts(point, params = {}) {
    const WORK = globalThis.WORK;
    const { FS } = await import('../../server/index.js');
    const W = CONFIG.search.weights;
    const session = params.session;
    const system = !session || session.$user === WORK;
    const uid = FS.$class.resolveUid(params);
    const P = point instanceof FS.$class ? point : (point.$class || WORK);
    const contexts = [];
    const seen = new Set();
    const add = (cls, role, weight, distance, kind) => {
        const key = cls.path + '|' + role.id;
        if (seen.has(key))
            return;
        seen.add(key);
        contexts.push({ cls, role, weight, distance, kind });
    };
    const rolesAt = async (cls) => {
        const declared = await cls.declared_roles;
        if (system || DEV_MODE)
            return [OWNER_ROLE];
        if (uid && cls.id === uid)
            return [OWNER_ROLE];
        let ids = await cls.roles(params);
        if (!ids.length) {
            if (!cls.hasAssignments?.() && cls.$parent) {
                // точка без назначений — действуют права ближайшей назначенной выше
                // (как pass-through в canSee): её роли, но область этой точки
                for (let p = cls.$parent; p && !ids.length; p = p.$parent) {
                    if (!(p instanceof FS.$class))
                        continue;
                    await p.init;
                    if (p.hasAssignments?.())
                        ids = (await p.roles(params)).filter(r => POLICY.isSystemRole(r));
                }
            }
        }
        const active = params.role && ids.includes(params.role) ? params.role : ids[0];
        return [active, ...ids.filter(r => r !== active)].filter(Boolean).map(r => declared[r]).filter(Boolean);
    };
    const pointRoles = await rolesAt(P);
    pointRoles.forEach((role, i) => add(P, role, i ? W.pointOther : W.point, 0, 'point'));

    let cabinet = null;
    if (uid && !system && params.includeCabinet !== false) {
        try {
            // кабинет субъекта: у узла сети — его класс в /NODES (только лента отношений)
            cabinet = session.principal?.kind === 'node'
                ? null
                : await WORK.get_item('/USERS//' + uid);
            if (Array.isArray(cabinet))
                cabinet = cabinet[0];
        }
        catch { cabinet = null; }
        if (cabinet && cabinet.path !== P.path)
            add(cabinet, OWNER_ROLE, W.cabinet, 0, 'cabinet');
    }

    const rings = Math.max(0, Math.min(8, Number(params.rings ?? CONFIG.search.rings)));
    const coneBase = params.contextPoint || P.path || '/';
    if (rings > 0) {
        await store.open();
        const candidates = new Map();
        const consider = (path) => {
            const p = path === '/' ? '' : path;
            if (p === (P.path || '') || candidates.has(p))
                return;
            if (!inVerticalCone(p || '/', coneBase))
                return;
            const d = treeDistance(p, P.path);
            if (d >= 1 && d <= rings)
                candidates.set(p, d);
        };
        if (uid && !system)
            for (const a of store.assignmentsOf(uid))
                consider(a.class_path);
        // охват вниз — если в точке есть системная роль (или системный просмотр)
        if (pointRoles.some(r => POLICY.isSystemRole(r.id)))
            for (const c of store.classesBelow(P.path || '/', 400))
                consider(c);
        const sorted = [...candidates.entries()].sort((a, b) => a[1] - b[1]);
        for (const [path, d] of sorted) {
            if (contexts.length >= CONFIG.search.maxContexts)
                break;
            let cls;
            try {
                cls = path ? await WORK.get_item(path) : WORK;
                if (Array.isArray(cls))
                    cls = cls[0];
            }
            catch { cls = null; }
            if (!(cls instanceof FS.$class) || (cabinet && cls.path === cabinet.path))
                continue;
            const roles = await rolesAt(cls);
            const decay = Math.pow(W.ringDecay, d);
            roles.forEach((role, i) => add(cls, role, decay * (i ? W.ringOther : 1), d, 'ring'));
        }
    }
    return { contexts, uid, system, P, cabinet };
}

/** Вес слоя: собственный/ближний выше унаследованного. */
export function layerWeight(rank) {
    const W = CONFIG.search.weights;
    return Math.max(W.layerMin, Math.pow(W.layerDecay, rank));
}
