/**
 * Ссылки ролей (`$role`, `#security.LINKS`) на модули и прикладные классы.
 *
 * Каждая `$role` хранит `#security: { BOSS?, USERS?, LINKS }`.
 * По иерархии `$role` действует монотонное сужение сверху вниз: эффективные права
 * дочерней `$role` равны пересечению (минимуму) её прав и эффективных прав всех
 * родительских `$role` вверх до ближайшего `$project`.
 * Ссылка на модуль или группу классов распространяется на всё их поддерево с возможностью
 * точечного сужения или запрета (`none`) на дочерних классах.
 * Реестр строится лениво обходом структур и сбрасывается при save() любой структуры.
 */
import fsp from 'node:fs/promises';
import path from 'node:path';
import { FS } from '../index.js';
import { DEV_MODE } from '../../host/config.js';
import * as POLICY from './policy.js';
import * as WORKPLACES from './workplaces.js';
import { isModuleType } from '../class/module-status.js';

/** Типы, на которые ссылки не действуют (структура видна по своим правилам). */
export const NO_LINK_TYPES = new Set(['$structure', '$group', '$user', '$project', '$server']);
/** Внутри плагина лежат шаблонные классы, а не рабочие: LINKS контейнера пользователей на них не действуют. */
export function isInsidePluginItem(item) {
    for (let cur = item; cur; cur = cur.$parent || cur.parent) {
        if (isModuleType(cur.type))
            return true;
    }
    return false;
}
const isNoLinkNode = (cls) => NO_LINK_TYPES.has(cls?.type) || cls?.DATA?.isStructure === true;

/** Допустимая цель LINKS: рабочие классы/группы проекта, не плагины, их шаблоны и структуры. */
export function isAllowedLinkTarget(item) {
    if (!item)
        return true;
    return !(isModuleType(item.type) || isInsidePluginItem(item) || isNoLinkNode(item));
}

/**
 * Оставить в сохраняемых LINKS только ссылки на рабочие классы (не на плагины и их шаблоны).
 */
export async function sanitizeLinks(links) {
    const arr = Array.isArray(links) ? links : [];
    if (!arr.length || !globalThis.WORK?.get_item)
        return arr;
    const out = [];
    for (const l of arr) {
        let item = null;
        try {
            item = await globalThis.WORK.get_item(l?.id).catch(() => null);
            if (Array.isArray(item))
                item = item.at(-1);
        }
        catch { item = null; }
        if (item && !isAllowedLinkTarget(item))
            continue;
        out.push(l);
    }
    return out;
}

const SKIP_DIRS = new Set(['node_modules', '.git', '.svn', 'sources', 'oda', 'tests', 'docs', 'torus', 'DATA', 'INDEX', 'logs']);

let setsCache = null;
let structCache = null;

/** Сбросить реестр (после save структуры). */
export function reset() {
    setsCache = null;
    structCache = null;
}

/**
 * Собрать цепочку наборов `LINKS` от верхней `$role` (прямо под `$project`)
 * вниз к данной структуре `g` (включительно). Для не-`$role` структур с `LINKS`
 * возвращает массив из одного элемента `[links]`.
 */
export async function roleLinksChain(g) {
    if (!g)
        return [];
    await g.init;
    if (g.DATA?.isRole !== true) {
        const own = WORKPLACES.normalizeSecurity(g.DATA?.['#security']).links;
        return own.length ? [own] : [];
    }
    const chain = [];
    for (let cur = g; cur instanceof FS.$class; cur = cur.$parent) {
        await cur.init;
        if (cur.DATA?.isRole !== true)
            break;
        chain.unshift(WORKPLACES.normalizeSecurity(cur.DATA?.['#security']).links);
    }
    return chain;
}

/**
 * Все наборы ссылок структур/ролей:
 * `[{ structure, isRole, chain, links }]`, где `links` — эффективные ссылки с учётом
 * монотонного сужения по цепочке родительских `$role`.
 */
async function collectSets() {
    if (setsCache)
        return setsCache;
    const out = [];
    const structs = new Set();
    const root = process.cwd();
    const stack = [''];
    while (stack.length) {
        const rel = stack.pop();
        let entries;
        try {
            entries = await fsp.readdir(path.join(root, rel), { withFileTypes: true });
        }
        catch { continue; }
        for (const e of entries) {
            if (!e.isDirectory() || e.name.startsWith('.'))
                continue;
            if (SKIP_DIRS.has(e.name)
                && (e.name !== 'DATA' && e.name !== 'INDEX' || rel.split('/').some(s => s.startsWith('$'))))
                continue;
            const sub = rel ? rel + '/' + e.name : e.name;
            // Любая метапапка может описывать структуру (`$server`, `$project`, `$role`, `$user`, …):
            // отбираем по цепочке типа, а не по списку имён контейнеров.
            if (e.name[0] === '$' && e.name !== '$folder' && e.name !== '$file') {
                const segs = rel.split('/').filter(Boolean);
                if (segs.some(s => s.startsWith('$')))
                    continue;
                const clsPath = '/' + segs.join('/');
                try {
                    let g = await globalThis.WORK.get_item(clsPath);
                    if (Array.isArray(g))
                        g = g.at(-1);
                    if (!(g instanceof FS.$class))
                        continue;
                    await g.init;
                    if (!(await g.type_chain).includes('$structure'))
                        continue;
                    // LINKS обычного `$user` не самостоятельны: его права на личные классы задаёт
                    // контейнер пользователей (`usersContainer`) общей матрицей на всех дочерних `$user`.
                    if (g.DATA?.isUser === true && g.DATA?.usersContainer !== true)
                        continue;
                    structs.add(clsPath);
                    const isRole = g.DATA?.isRole === true;
                    const chain = await roleLinksChain(g);
                    if (chain.length && chain.at(-1).length) {
                        const effective = WORKPLACES.effectiveLinksForChain(chain);
                        out.push({ structure: clsPath, isRole, chain, links: effective });
                    }
                }
                catch { /* нет доступа */ }
                continue;
            }
            stack.push(sub);
        }
    }
    setsCache = out;
    structCache = [...structs];
    return out;
}

async function collectStructures() {
    if (!structCache)
        await collectSets();
    return structCache || [];
}

/** Ссылки, эффективно покрывающие путь (с учётом монотонного сужения по цепочке ролей и запретов `none`). */
export async function covering(clsPath) {
    const p = String(clsPath || '');
    if (!p.startsWith('/'))
        return [];
    const out = [];
    for (const set of await collectSets()) {
        const eff = WORKPLACES.resolveLinkInChain(set.chain, p);
        if (!eff || eff.denied || eff.access === 'none')
            continue;
        out.push({
            structure: set.structure,
            place: null,
            id: eff.link.id,
            access: eff.access,
            ...(eff.link.scope ? { scope: eff.link.scope } : {}),
        });
    }
    return out;
}

const rank = WORKPLACES.ACCESS_RANK;

function takeRank(best, level) {
    if (!level || level === 'none')
        return best;
    return (rank[level] || 0) > (rank[best] || 0) ? level : best;
}

/**
 * Уровень доступа по ссылкам ролей (без прямых назначений):
 * 'read' | 'write' | 'create' | 'delete' | 'admin' | null.
 * Внутри цепочки `$role` действует монотонное сужение сверху вниз и правило наиболее специфичного пути;
 * между разными `$role` одного пользователя права объединяются по максимуму.
 */
export async function linkLevel(cls, params = {}) {
    if (isNoLinkNode(cls))
        return null;
    if (params?.session?.twinRoleOnly) {
        const fromPath = WORKPLACES.normNodePath(params.session?.twinCall?.fromPath || '');
        if (!fromPath || fromPath === '/')
            return null;
        for (const set of await collectSets()) {
            if (WORKPLACES.normNodePath(set.structure) !== fromPath)
                continue;
            const eff = WORKPLACES.resolveLinkInChain(set.chain, cls.path);
            return eff && !eff.denied && eff.access !== 'none' ? eff.access : null;
        }
        return null;
    }
    const seenStruct = new Map();
    let best = null;
    for (const { structure, access } of await covering(cls.path)) {
        if (!seenStruct.has(structure)) {
            seenStruct.set(structure, (async () => {
                const g = await structureItem(structure);
                if (!g)
                    return null;
                await g.init?.catch?.(() => null);
                let roles = await g.roles(params).catch(() => []);
                if (!roles.length)
                    return null;
                const directUser = typeof g.isDirectRoleUser === 'function'
                    ? await g.isDirectRoleUser(params).catch(() => false)
                    : false;
                const vacant = g.DATA?.isRole === true && !WORKPLACES.hasRoleUser(g.DATA?.['#security']);
                return { roles, directUser, vacant, isRole: g.DATA?.isRole === true };
            })());
        }
        const s = await seenStruct.get(structure);
        if (!s)
            continue;
        if (s.roles.includes('BOSS')) {
            best = takeRank(best, WORKPLACES.hasAccess(access, 'write') ? 'admin' : access);
        }
        else if (!s.isRole || s.directUser || s.vacant) {
            best = takeRank(best, access);
        }
        else if (s.roles.length) {
            // Вышестоящий USER родительской роли видит подчинённую роль (как минимум чтение)
            best = takeRank(best, 'read');
        }
    }
    return best;
}

/**
 * Доступ пользователя к прикладному классу ('admin'|'delete'|'create'|'write'|'read'|null):
 * прямые назначения плюс ссылки ролей (кроме структурных типов).
 */
export async function dataAccess(cls, params = {}) {
    if (DEV_MODE && !params?.session?.twinRoleOnly)
        return 'admin';
    if (params?.session?.twinRoleOnly)
        return await linkLevel(cls, params);
    return takeRank(await directAccess(cls, params), await linkLevel(cls, params));
}

/** Доступ по назначениям самого класса (BOSS унаследованный сверху или объявленная роль в class.js), без ссылок ролей. */
export async function directAccess(cls, params = {}) {
    let best = null;
    const subject = WORKPLACES.buildSubject(cls.constructor.resolveUid(params), params);
    const roles = await cls.roles(params);
    const declared = cls._declaredRolesSync();
    for (const r of roles) {
        if (r === 'BOSS')
            best = takeRank(best, 'admin');
        else if (declared[r] && WORKPLACES.matchesUserList(cls._roleIds(r, declared), subject))
            best = takeRank(best, 'delete');
        else if (declared[r])
            best = takeRank(best, 'read');
    }
    return best;
}

async function structureItem(p) {
    let g;
    try {
        g = await globalThis.WORK.get_item(p);
    }
    catch {
        return null;
    }
    if (Array.isArray(g))
        g = g.at(-1);
    return g instanceof FS.$class ? g : null;
}

/**
 * Ссылки ролей на класс, его предков и его поддерево — с отношением пользователя
 * к каждой, для видимости данных по scope (sources/data/scope.js).
 */
export async function scopeLinks(cls, params = {}, minAccessLevel = 'read') {
    if (isNoLinkNode(cls))
        return [];
    const p = String(cls.path || '').replace(/\/+$/, '');
    if (!p.startsWith('/'))
        return [];
    const out = [];
    const seen = new Map();
    for (const set of await collectSets()) {
        const eff = WORKPLACES.resolveLinkInChain(set.chain, p);
        const subLinks = set.links.filter(l => l.id.startsWith(p + '/') && l.access !== 'none');
        if ((!eff || eff.denied || eff.access === 'none') && !subLinks.length)
            continue;

        if (!seen.has(set.structure)) {
            seen.set(set.structure, (async () => {
                const g = await structureItem(set.structure);
                if (!g)
                    return null;
                await g.init?.catch?.(() => null);
                let roles = await g.roles(params).catch(() => []);
                if (!roles.length)
                    return null;
                const directUser = typeof g.isDirectRoleUser === 'function'
                    ? await g.isDirectRoleUser(params).catch(() => false)
                    : false;
                const vacant = g.DATA?.isRole === true && !WORKPLACES.hasRoleUser(g.DATA?.['#security']);
                return { roles, directUser, vacant, isRole: g.DATA?.isRole === true };
            })());
        }
        const s = await seen.get(set.structure);
        if (!s)
            continue;

        const relations = [];
        if (s.roles.includes('BOSS'))
            relations.push({ relation: 'boss', downgrade: false });
        else if (!s.isRole || s.directUser || s.vacant)
            relations.push({ relation: 'member', downgrade: false });
        else if (s.roles.length)
            relations.push({ relation: 'ancestor', downgrade: true });
        if (!relations.length)
            continue;

        for (const { relation, downgrade } of relations) {
            const reqForDenied = downgrade ? 'read' : minAccessLevel;
            if (eff && !eff.denied && eff.access !== 'none') {
                const deniedPaths = WORKPLACES.deniedSubpathsInSet(set.links, p, reqForDenied);
                out.push({
                    structure: set.structure,
                    place: null,
                    id: eff.link.id,
                    access: downgrade ? 'read' : eff.access,
                    scope: eff.link.scope ?? null,
                    places: [],
                    labels: {},
                    relation,
                    ...(deniedPaths.length ? { deniedPaths } : {}),
                });
            }
            for (const sl of subLinks) {
                const slAccess = downgrade ? 'read' : sl.access;
                const effAccess = eff && !eff.denied && eff.access !== 'none' ? (downgrade ? 'read' : eff.access) : null;
                if (effAccess && (rank[effAccess] || 0) >= (rank[slAccess] || 0) && (eff.link.scope ?? null) === (sl.scope ?? null))
                    continue;
                const deniedPaths = WORKPLACES.deniedSubpathsInSet(set.links, sl.id, reqForDenied);
                out.push({
                    structure: set.structure,
                    place: null,
                    id: sl.id,
                    access: slAccess,
                    scope: sl.scope ?? null,
                    places: [],
                    labels: {},
                    relation,
                    ...(deniedPaths.length ? { deniedPaths } : {}),
                });
            }
        }
    }
    return out;
}

/**
 * Видимость элемента прикладного класса или модуля по ссылкам ролей:
 * класс/модуль, его файлы и DATA. Секреты (`#secret`), ленты и зоны ссылки не открывают.
 * Плюс каркас вверх: предок ссылки виден как SYSTEM/NESTED, но его DATA/INDEX/LOGS закрыты.
 */
export async function grants(cls, item, params) {
    if (isNoLinkNode(cls))
        return false;
    const area = cls.areaOf(item).kind;
    try {
        if ((await linkLevel(cls, params)) != null) {
            if (area !== POLICY.AREA.SYSTEM && area !== POLICY.AREA.DATA && area !== POLICY.AREA.INDEX && area !== POLICY.AREA.NESTED)
                return false;
            return true;
        }
    }
    catch { return false; }
    if (area !== POLICY.AREA.SYSTEM && area !== POLICY.AREA.NESTED)
        return false;
    try {
        return await isLinkAncestor(cls.path, params, item?.path);
    }
    catch { return false; }
}

/**
 * Путь — строгий предок какой-то разрешённой ссылки, элемент — на цепочке к ней,
 * и у пользователя есть роль в `$role` ссылки. Даёт только каркас для цепочек.
 */
export async function isLinkAncestor(clsPath, params = {}, itemPath = null) {
    const p = String(clsPath || '');
    if (!p.startsWith('/') || p === '/')
        return false;
    const item = itemPath == null ? p : String(itemPath);
    for (const set of await collectSets()) {
        const match = set.links.some(l => {
            if (l.access === 'none' || !l.id.startsWith(p + '/'))
                return false;
            return item === p || l.id === item || l.id.startsWith(item + '/') || item.startsWith(l.id + '/');
        });
        if (!match)
            continue;
        if (params?.session?.twinRoleOnly) {
            const fromPath = WORKPLACES.normNodePath(params.session?.twinCall?.fromPath || '');
            if (WORKPLACES.normNodePath(set.structure) === fromPath)
                return true;
            continue;
        }
        const g = await structureItem(set.structure);
        if (!g)
            continue;
        try {
            await g.init?.catch?.(() => null);
            if ((await g.roles(params)).length)
                return true;
        }
        catch { /* нет */ }
    }
    return false;
}

/** Запись в прикладной класс по ссылкам (уровень `write` и выше, или заданный `requiredLevel`). */
export async function grantsWrite(cls, params, requiredLevel = 'write') {
    if (isNoLinkNode(cls))
        return false;
    try {
        const level = await linkLevel(cls, params);
        return WORKPLACES.hasAccess(level, requiredLevel);
    }
    catch { return false; }
}

/**
 * Каркас дерева вверх от роли пользователя: если у пользователя есть назначение
 * во вложенной `$role` (или `$project`) S, то предки S ($domain, $project, $role) видны
 * пользователю как транзитный каркас дерева (SYSTEM/NESTED), не открывая чужие ветки, MODULES и формы.
 */
export async function isStructureAncestor(cls, item, params = {}) {
    if (!cls || (!['$domain', '$project', '$structure'].includes(cls.type) && cls.DATA?.isStructure !== true))
        return false;
    if (item?.type === '$plugin' || item?.type === '$module' || (item?.type === '$domain' && (item?.id === 'PLUGINS' || item?.id === 'MODULES')))
        return false;
    const area = cls.areaOf(item).kind;
    if (area !== POLICY.AREA.SYSTEM && area !== POLICY.AREA.NESTED)
        return false;
    const p = String(cls.path || '');
    if (!p.startsWith('/') || p === '/')
        return false;
    const itemPath = item?.path ? String(item.path) : p;
    for (const sPath of await collectStructures()) {
        if (!sPath.startsWith(p + '/'))
            continue;
        if (itemPath !== p && sPath !== itemPath && !sPath.startsWith(itemPath + '/'))
            continue;
        const g = await structureItem(sPath);
        if (!g)
            continue;
        try {
            await g.init?.catch?.(() => null);
            if ((await g.roles(params)).length)
                return true;
        }
        catch { /* нет */ }
    }
    return false;
}
