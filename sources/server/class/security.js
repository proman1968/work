/**
 * Подсистема безопасности, ролей, рабочих мест, ссылок и секретов ($class).
 */
import * as fs from 'node:fs';
import { FS } from '../index.js';
import { DEV_MODE } from '../../host/config.js';
import * as POLICY from '../access/policy.js';
import * as REFS from '../access/refs.js';
import * as LINKS from '../access/links.js';
import * as WORKPLACES from '../access/workplaces.js';
import { classObjectCount, dataStore, resolveBasePath } from '../../data/api.js';
import { getClass } from '../../data/classes.js';
import { FAMILY } from '../../data/schema.js';

const ACCESS_DENIED = 'Доступ запрещён';

/** Разобрать спецификацию секрета поля METADATA.STATIC (`'1c.json#url'` | `'1c.json'` | `true`). */
export function parseStaticSecretSpec(secretProp, fieldId) {
    if (!secretProp)
        return null;
    const raw = secretProp === true
        ? `secrets.json#${fieldId}`
        : String(secretProp).trim().replace(/^secret\??:/i, '');
    if (!raw)
        return null;
    const [filename, key] = raw.split('#');
    if (!filename || !/^[\p{L}\p{N}_.-]+$/u.test(filename) || filename.includes('..'))
        throw new Error('Имя файла секрета: буквы, цифры, точка и дефис, без обхода каталогов');
    return { filename, key: key || fieldId };
}

const DEFAULT_LINK_ICONS = {
    $catalog: 'carbon:catalog',
    $virtual: 'carbon:filter',
    $operation: 'carbon:task-complete',
    $account: 'carbon:data-base',
    $register: 'lineawesome:journal-whills-solid',
    $struct: 'carbon:data-structured',
    $module: 'odant:module',
    $domain: 'odant:domain',
};

async function fastLinkNodeMeta(pathStr, item) {
    if (item && item[R]?.cache?.init && item[R]?.__data__ && Object.keys(item[R].__data__).length) {
        const type = item.type || '';
        return {
            label: item.DATA?.label || item.name || item.id || pathStr,
            icon: item.DATA?.icon || DEFAULT_LINK_ICONS[type] || '',
            type,
            family: FAMILY[type] || '',
        };
    }
    const basePath = resolveBasePath(pathStr);
    if (basePath || String(pathStr).startsWith('/MODULES/')) {
        try {
            const db = await dataStore(basePath);
            const cls = getClass(db, pathStr);
            const ancPath = cls?.own?.ancestor;
            const peerCls = ancPath ? getClass(db, ancPath) : null;
            if (cls || peerCls) {
                const own = cls?.own || {};
                const peerOwn = peerCls?.own || {};
                const type = item?.type || cls?.type || peerCls?.type || '';
                const label = own.label || peerOwn.label || cls?.label || peerCls?.label || item?.name || pathStr.split('/').pop();
                let icon = own.icon || peerOwn.icon || '';
                if (!icon && peerCls) {
                    for (let p = peerCls.parent; p; ) {
                        const anc = getClass(db, p);
                        if (anc?.own?.icon && anc.type === type) {
                            icon = anc.own.icon;
                            break;
                        }
                        p = anc?.parent;
                    }
                }
                icon ||= DEFAULT_LINK_ICONS[type] || '';
                return { label, icon, type, family: FAMILY[type] || '' };
            }
        }
        catch { /* fallback to item.init */ }
    }
    if (!item) {
        item = await globalThis.WORK.get_item(pathStr);
        if (Array.isArray(item))
            item = item.at(-1);
    }
    if (!item)
        return null;
    await item.init;
    const type = item.type || '';
    return {
        label: item.DATA?.label || item.name || pathStr,
        icon: item.DATA?.icon || DEFAULT_LINK_ICONS[type] || '',
        type,
        family: FAMILY[type] || '',
    };
}

/** Кэш нормализованных ROLES по объекту DATA (DATA пересобирается при reset/init). */
const declaredRolesCache = new WeakMap();

export const classSecurityMethods = {
    /**
     * Объявленные роли точки: встроенная BOSS + `ROLES` из class.js (по `~`)
     * + прикладные роли (должности) из `#security.ROLES`.
     */
    get declared_roles() {
        return Promise.resolve(this.init).then(() => this._declaredRolesSync());
    },

    /** declared_roles по уже собранному DATA (без init). */
    _declaredRolesSync() {
        const data = this.DATA;
        if (!data || typeof data !== 'object')
            return POLICY.normalizeRoles(null);
        const secRoles = data['#security']?.ROLES;
        const hit = declaredRolesCache.get(data);
        if (hit && hit.rawRoles === data.ROLES && hit.secRoles === secRoles)
            return hit.roles;
        const roles = POLICY.normalizeRoles(data.ROLES, secRoles);
        declaredRolesCache.set(data, { rawRoles: data.ROLES, secRoles, roles });
        return roles;
    },

    /** uid, назначенные на роль локально в #security (ключ — id роли или trail рабочего места). */
    _roleIds(roleId, declared = this._declaredRolesSync()) {
        if (roleId === 'LINKS' || roleId === 'ROLES')
            return [];
        const security = this.DATA?.['#security'];
        if (!security || !declared[roleId])
            return [];
        if (declared[roleId].place)
            return WORKPLACES.placeUsersByTrail(security, roleId);
        const list = security[roleId];
        return Array.isArray(list) ? list.filter(v => typeof v === 'string') : [];
    },

    /** Класс — подразделение ($structure или наследник: $project, $server). */
    async _isStructure() {
        try {
            return (await this.type_chain).includes('$structure');
        }
        catch {
            return false;
        }
    },

    /** На классе назначен хотя бы один пользователь (любая роль или место). */
    hasAssignments() {
        const declared = this._declaredRolesSync();
        return Object.keys(declared).some(id => this._roleIds(id, declared).length > 0)
            || WORKPLACES.hasPlaceAssignments(this.DATA?.['#security']);
    },

    /** Назначено ли подразделение nodePath в какую-либо роль (#security.ROLES) этого узла. */
    async hasNodeRole(nodePath) {
        if (!nodePath || !(await this._isStructure()))
            return false;
        await this.init;
        return WORKPLACES.nodePlaceTrails(this.DATA?.['#security'], nodePath).length > 0;
    },

    /** Получить список ролей текущего пользователя в классе. */
    async roles(params = {}) {
        await this.init;
        const twinFrom = params?.session?.twinCall?.fromPath || '';
        const sec = this.DATA?.['#security'];
        if (params?.session?.twinRoleOnly && twinFrom) {
            return WORKPLACES.nodePlaceTrails(sec, twinFrom);
        }
        const uid = this.constructor.resolveUid(params);
        const subject = WORKPLACES.buildSubject(uid, params);
        const declared = this._declaredRolesSync();
        if (!uid) {
            const guestRoles = [];
            for (const id of Object.keys(declared)) {
                if (WORKPLACES.matchesUserList(this._roleIds(id, declared), null))
                    guestRoles.push(id);
            }
            return POLICY.orderRoles(guestRoles, declared);
        }
        const roles = [];
        for (const id of Object.keys(declared)) {
            if (WORKPLACES.matchesUserList(this._roleIds(id, declared), subject)) {
                roles.push(id);
                continue;
            }
            if (!POLICY.isSystemRole(id))
                continue;
            for (let p = this.$parent; p; p = p.$parent) {
                if (!(p instanceof FS.$class))
                    continue;
                await p.init;
                const pd = p._declaredRolesSync();
                if (pd[id] && p._roleIds(id, pd).includes(uid)) {
                    roles.push(id);
                    break;
                }
            }
        }
        if (twinFrom) {
            for (const t of WORKPLACES.nodePlaceTrails(sec, twinFrom)) {
                if (!roles.includes(t))
                    roles.push(t);
            }
        }
        const principal = params.session?.principal;
        if (principal?.kind === 'node') {
            const claimed = principal.roles?.length ? new Set(principal.roles) : null;
            return POLICY.orderRoles(roles.filter(r =>
                (declared[r]?.principals || []).includes('node') && (!claimed || claimed.has(r))), declared);
        }
        return POLICY.orderRoles(roles, declared);
    },

    /** Идентификатор субъекта, которым является этот класс ($user — uid, $node — id сервера). */
    get principalId() {
        return this.id;
    },

    /** Роль назначена пользователю в этой точке (а не унаследована сверху). */
    async hasLocalRole(params = {}, role = params.role) {
        const uid = this.constructor.resolveUid(params);
        if (!role)
            return false;
        await this.init;
        return WORKPLACES.matchesUserList(this._roleIds(role), uid);
    },

    /** Единое файловое хранилище точки — метапапка класса без деления на подпапки ролей. */
    async work_zone(params = {}) {
        const role = params.role;
        if (role && (!POLICY.isRoleId(role) || POLICY.RESERVED_ZONE_NAMES.includes(role)))
            throw new Error('work_zone: недопустимое имя роли «' + role + '»');
        return this.storage_folder;
    },

    /** @deprecated используй work_zone */
    get_storage(params) {
        return this.work_zone(params);
    },

    /** Доступ пользователя к классу ('admin'|'write'|'read'|null). */
    async data_access(params = {}) {
        if (await this.isModuleBlocked())
            return null;
        return LINKS.dataAccess(this, params);
    },

    /** Цепочки ссылок подразделения для дерева. */
    async link_tree(params = {}) {
        if (!(await this._isStructure()))
            return [];
        await this.init;
        const sec = this.DATA?.['#security'];
        const { common, places } = WORKPLACES.normalizeSecurity(sec);
        const roles = await this.roles(params).catch(() => []);
        const boss = DEV_MODE || roles.includes('BOSS') || await this._isWorkBoss(params).catch(() => false);
        if (!roles.length && !boss)
            return [];
        const uid = this.constructor.resolveUid(params);
        const subject = WORKPLACES.buildSubject(uid, params);
        const rank = WORKPLACES.ACCESS_RANK;
        const eff = new Map();
        const add = (id, access, via) => {
            const cur = eff.get(id);
            if (cur && (rank[access] || 0) <= (rank[cur.access] || 0))
                cur.via.push(...via.filter(v => !cur.via.includes(v)));
            else
                eff.set(id, { access, via: [...new Set([...(cur?.via || []), ...via])] });
        };
        if (boss) {
            for (const l of common)
                add(l.id, l.access === 'none' ? 'none' : (WORKPLACES.hasAccess(l.access, 'write') ? 'admin' : 'read'), [null]);
            for (const { node, trail } of WORKPLACES.walkPlaces(places)) {
                const via = [WORKPLACES.trailKey(trail)];
                for (const l of node.LINKS)
                    add(l.id, l.access === 'none' ? 'none' : (WORKPLACES.hasAccess(l.access, 'write') ? 'admin' : 'read'), via);
            }
        }
        else {
            const declared = this._declaredRolesSync();
            if (roles.some(r => r === 'BOSS' || !declared[r]?.external)) {
                for (const l of common)
                    add(l.id, l.access, [null]);
            }
            for (const [id, e] of WORKPLACES.placeLinksFor(sec, subject, { bossAll: false }))
                add(id, e.access, e.via);
        }
        return this._linkTrie(eff);
    },

    /** Собрать цепочки ссылок от корней типов (включая всё дочернее поддерево прилинкованного класса, с учётом переопределений RWCD и `none`). */
    async _linkTrie(eff) {
        const rank = WORKPLACES.ACCESS_RANK;
        const byPath = new Map();
        const resolvedItems = new Map();
        const explicitPaths = new Map();
        const deniedPaths = new Set();
        const roots = [];
        const targetPaths = [];
        for (const [id, e] of eff) {
            if (e.access === 'none') {
                deniedPaths.add(id);
                continue;
            }
            explicitPaths.set(id, e);
            let modPrefix = '';
            let restPath = '';
            const mBase = /^((?:\/PROJECTS\/[^/]+)?\/MODULES)\/(.+)$/.exec(id);
            if (mBase) {
                const tailSegs = mBase[2].split('/').filter(Boolean);
                for (let k = 1; k <= Math.min(2, tailSegs.length); k++) {
                    const candPath = mBase[1] + '/' + tailSegs.slice(0, k).join('/');
                    let candItem = await globalThis.WORK?.get_item(candPath).catch(() => null);
                    if (Array.isArray(candItem))
                        candItem = candItem.at(-1);
                    if (candItem && (candItem.type === '$module' || candItem.type === '$provider' || candItem.type === '$mcp')) {
                        if (typeof candItem.isModuleBlocked === 'function' && await candItem.isModuleBlocked()) {
                            modPrefix = '__BLOCKED__';
                            break;
                        }
                        modPrefix = candPath;
                        restPath = tailSegs.slice(k).join('/');
                        break;
                    }
                }
            }
            if (modPrefix === '__BLOCKED__')
                continue;
            const segs = modPrefix ? restPath.split('/').filter(Boolean) : id.split('/').filter(Boolean);
            let prefix = modPrefix || '', parent = null;
            segs.forEach((seg, i) => {
                prefix += '/' + seg;
                let n = byPath.get(prefix);
                if (!n) {
                    n = { path: prefix, label: seg, icon: '', type: '', access: 'read', via: [], objectCount: 0, children: [] };
                    byPath.set(prefix, n);
                    if (parent)
                        parent.children.push(n);
                    else
                        roots.push(n);
                }
                if (i === segs.length - 1 && (rank[e.access] || 0) >= (rank[n.access] || 0)) {
                    n.access = e.access;
                    n.via = [...new Set([...(n.via || []), ...(e.via || [])])];
                }
                parent = n;
            });
            targetPaths.push([id, e]);
        }

        const expandSubtree = async (parentNode, parentItem, inherited) => {
            if (!parentNode || !parentItem)
                return;
            let kids = [];
            try {
                kids = ((await parentItem.items) || []).filter(c => c instanceof FS.$class && !LINKS.NO_LINK_TYPES.has(c.type));
            }
            catch { kids = []; }
            for (const child of kids) {
                const childPath = child.path;
                if (!childPath)
                    continue;
                if (deniedPaths.has(childPath))
                    continue;
                resolvedItems.set(childPath, child);
                const explicit = explicitPaths.get(childPath);
                let cn = byPath.get(childPath);
                if (!cn) {
                    cn = {
                        path: childPath,
                        label: child.id,
                        icon: '',
                        type: '',
                        access: explicit ? explicit.access : inherited.access,
                        via: [...(explicit ? explicit.via : (inherited.via || []))],
                        objectCount: 0,
                        children: [],
                    };
                    byPath.set(childPath, cn);
                    parentNode.children.push(cn);
                }
                else {
                    if (!explicit && (rank[inherited.access] || 0) > (rank[cn.access] || 0))
                        cn.access = inherited.access;
                    cn.via = [...new Set([...(cn.via || []), ...(inherited.via || [])])];
                    if (!parentNode.children.includes(cn))
                        parentNode.children.push(cn);
                }
                await expandSubtree(cn, child, { access: cn.access, via: cn.via });
            }
        };

        for (const [id, e] of targetPaths) {
            const targetNode = byPath.get(id);
            if (!targetNode)
                continue;
            try {
                let targetItem = resolvedItems.get(id) || await globalThis.WORK.get_item(id);
                if (Array.isArray(targetItem))
                    targetItem = targetItem.at(-1);
                if (targetItem) {
                    resolvedItems.set(id, targetItem);
                    await expandSubtree(targetNode, targetItem, { access: targetNode.access || e.access, via: targetNode.via?.length ? targetNode.via : e.via });
                }
            }
            catch { /* ignore */ }
        }

        for (const n of byPath.values()) {
            try {
                let t = resolvedItems.get(n.path);
                if (Array.isArray(t))
                    t = t.at(-1);
                const meta = await fastLinkNodeMeta(n.path, t);
                if (meta) {
                    n.label = meta.label || n.label;
                    n.icon = meta.icon || '';
                    n.type = meta.type || '';
                    if (meta.family)
                        n.family = meta.family;
                }
                const cnt = await classObjectCount(n.path, n.type);
                if (cnt > 0)
                    n.objectCount = cnt;
            }
            catch { /* сегмент как есть */ }
        }
        const sort = (arr) => {
            arr.sort((a, b) => String(a.label).localeCompare(String(b.label), 'ru'));
            arr.forEach(n => sort(n.children));
        };
        sort(roots);
        return roots;
    },

    /** Дерево прикладных ролей подразделения с назначениями и ссылками. */
    async places(params = {}) {
        if (!(await this._isStructure()))
            return { common: [], commonTree: [], places: [] };
        await this.init;
        const uid = this.constructor.resolveUid(params);
        const roles = await this.roles(params).catch(() => []);
        const cacheKey = `_places:${uid || ''}:${roles.join(',')}`;
        if (this[R]?.cache?.[cacheKey])
            return this[R].cache[cacheKey];
        const promise = (async () => {
        const sec = this.DATA?.['#security'];
        const { common, places } = WORKPLACES.normalizeSecurity(sec);
        const mine = new Set(WORKPLACES.memberTrailKeys(sec, uid));
        const boss = roles.includes('BOSS');
        const seen = new Map();
        const describe = async (id) => {
            if (!seen.has(id)) {
                seen.set(id, (async () => {
                    try {
                        return await fastLinkNodeMeta(id, null);
                    }
                    catch {
                        return null;
                    }
                })());
            }
            return seen.get(id);
        };
        const toEff = (links, via) => {
            const rank = WORKPLACES.ACCESS_RANK;
            const eff = new Map();
            for (const l of links) {
                const cur = eff.get(l.id);
                if (!cur || (rank[l.access] || 0) > (rank[cur.access] || 0))
                    eff.set(l.id, { access: l.access, via });
            }
            return eff;
        };
        const outCommon = [];
        for (const l of common)
            outCommon.push({ id: l.id, access: l.access, ...(await describe(l.id) || {}) });
        const walk = async (nodes, trail = []) => {
            const out = [];
            for (const node of nodes) {
                const t = [...trail, node.id];
                const key = WORKPLACES.trailKey(t);
                const links = [];
                for (const l of node.LINKS)
                    links.push({ id: l.id, access: l.access, ...(await describe(l.id) || {}) });
                out.push({
                    id: node.id, label: node.label, icon: node.icon,
                    ...(node.external ? { external: true } : {}),
                    users: [...node.USERS], links,
                    tree: await this._linkTrie(toEff(node.LINKS, [key])),
                    mine: mine.has(key),
                    inherited: mine.size > 0 && !mine.has(key)
                        && [...mine].some(m => key.startsWith(m + '/')),
                    bossView: boss && !mine.has(key),
                    roles: await walk(node.ROLES, t),
                });
            }
            return out;
        };
        return { common: outCommon, commonTree: await this._linkTrie(toEff(common, [null])), places: await walk(places) };
        })();
        if (this[R]?.cache)
            this[R].cache[cacheKey] = promise;
        return promise;
    },

    /** Проверить требуемый уровень доступа RWCD к данным класса ('read'|'write'|'create'|'delete'). */
    async _assertDataAccess(requiredLevel = 'write', params = {}) {
        if (params.session?.$user === globalThis.WORK)
            return globalThis.WORK?.id || 'system';
        const uid = this.constructor.resolveUid(params);
        if (DEV_MODE)
            return uid || globalThis.WORK?.id || 'dev';
        if (!uid || !(await this.canSee(this, params)))
            throw new Error(ACCESS_DENIED);
        const level = await this.data_access(params);
        if (!WORKPLACES.hasAccess(level, requiredLevel))
            throw new Error(ACCESS_DENIED);
        return uid;
    },

    /** Право писать объекты точки (уровень W и выше). */
    async _assertDataWrite(params = {}) {
        return this._assertDataAccess('write', params);
    },

    _secretPath(filename) {
        if (!this.meta_folder || !filename)
            return null;
        return this.meta_folder.dir + '/#secret/' + filename;
    },

    _legacySecretPath(filename) {
        if (!this.meta_folder || !filename)
            return null;
        return this.meta_folder.dir + '/#system/' + filename;
    },

    /** Область элемента внутри этой точки (access/policy.js). */
    areaOf(item) {
        if (!item || typeof item !== 'object' || item === this || item.path === this.path)
            return { kind: POLICY.AREA.SYSTEM };
        if (item.path && item.path === this.meta_folder?.path)
            return { kind: POLICY.AREA.FILES };
        const itemClass = item.$class ?? item.$owner;
        if (itemClass && itemClass !== this && itemClass.path !== this.path)
            return { kind: POLICY.AREA.NESTED };
        return POLICY.areaOfPath(item.path, this.path, Object.keys(this._declaredRolesSync()));
    },

    /** Зона элемента: имя роли для зоны, иначе SYSTEM | DATA | INDEX | LOGS | SECRET | NESTED. */
    resolveZone(item) {
        if (!item || typeof item !== 'object')
            return null;
        const area = this.areaOf(item);
        return area.kind === POLICY.AREA.ZONE ? area.role : area.kind.toUpperCase();
    },

    /** Видимость по ролям пользователя в этой точке (без ленты). */
    _readableByRoles(item, roles, uid) {
        if (!roles?.length)
            return false;
        const declared = this._declaredRolesSync();
        const area = this.areaOf(item);
        const opts = area.kind === POLICY.AREA.LOGS ? this._logOwnership(item, uid) : {};
        return roles.some(r => POLICY.canRead(declared[r], area, opts));
    },

    /** Видимость элемента (чтение). */
    async canSee(item, params = {}) {
        const twinRoleOnly = Boolean(params?.session?.twinRoleOnly);
        if (DEV_MODE && !twinRoleOnly) return true;
        if (twinRoleOnly) {
            if (!item || typeof item !== 'object') return false;
            if (this._isSystemItem(item)) return true;
            if (await LINKS.grants(this, item, params)) return true;
            const roles = await this.roles(params);
            if (!roles.length) return false;
            return this._readableByRoles(item, roles, null);
        }
        if (!item || typeof item !== 'object') return true;

        const uid = this.constructor.resolveUid(params);
        if (!uid && this._isSystemPath(item))
            return true;
        if (uid) {
            if (params.session?.principal?.kind === 'node') {
                await this.init;
                if (this.principalId === uid)
                    return item === this || this.areaOf(item).kind === POLICY.AREA.LOGS;
            }
            else if (this.id === uid) return true;
            if (globalThis.WORK && await this._isWorkBoss(params))
                return true;
        }
        if (this._isSystemItem(item))
            return true;
        if (this._hasRootBossOnlyAncestor(item) || this._hasRootBossOnlyAncestor(this))
            return false;
        if (this.areaOf(item).kind === POLICY.AREA.SECRET)
            return false;
        const isUserSession = Boolean(uid && params.session?.principal?.kind !== 'node');
        if (isUserSession && (this.DATA?.allowAllUsers === true || item?.DATA?.allowAllUsers === true)) {
            if (!(item instanceof FS.$class) || item === this || item.DATA?.allowAllUsers === true || !item.hasAssignments?.())
                return true;
        }
        if (this.DATA?.container === true && !this.hasAssignments() && (item === this || !(item instanceof FS.$class))) {
            if (isUserSession && await this._hasAccessibleChild(item, params))
                return true;
        }
        const roles = await this.roles(params);
        const isModNode = this.type === '$module'
            || item?.type === '$module'
            || (this.type === '$domain' && this.id === 'MODULES')
            || (item?.type === '$domain' && item?.id === 'MODULES');
        if (isModNode && !roles.includes(this.constructor.ROLES.BOSS) && !(uid && (await this.allBosses).some(u => u?.id === uid))) {
            const directAccess = this === item && this.hasAssignments() && this._readableByRoles(item, roles, uid);
            if (!directAccess)
                return false;
        }
        if (await LINKS.grants(this, item, params))
            return true;
        if (await LINKS.isStructureAncestor(this, item, params))
            return true;
        if (!this.hasAssignments() && !roles.length) {
            const parent = this.$parent;
            if (parent && await parent.canSee(item, params))
                return true;
            return uid ? this._visibleViaFeed(uid, item) : false;
        }
        if (this._readableByRoles(item, roles, uid))
            return true;
        return uid ? this._visibleViaFeed(uid, item) : false;
    },

    /** Показано пользователю записью в его ленте (path/includes). */
    async _visibleViaFeed(uid, item) {
        try {
            return await REFS.visible(uid, item?.path);
        }
        catch {
            return false;
        }
    },

    /** Право записи (при отсутствии params.role использует сильнейшую роль пользователя в точке). */
    async canWrite(item, params = {}) {
        const twinRoleOnly = Boolean(params?.session?.twinRoleOnly);
        if (DEV_MODE && !twinRoleOnly) return true;
        if (!item || typeof item !== 'object') return false;
        if (twinRoleOnly) {
            const roles = await this.roles(params);
            if (!roles.length) return false;
            const rel = [params.folder, params.filename].filter(Boolean).join('/');
            const target = rel && item.path ? item.path.replace(/\/+$/, '') + '/' + rel : item.path;
            const protectedTarget = POLICY.isSystemMetaPath(target, this.path)
                || POLICY.isExecutablePath(target, this.path)
                || POLICY.isAgentControlPath(target, this.path);
            if (protectedTarget) return false;
            return LINKS.grantsWrite(this, params);
        }
        const uid = this.constructor.resolveUid(params);
        if (!uid) return false;
        const rel = [params.folder, params.filename].filter(Boolean).join('/');
        const target = rel && item.path ? item.path.replace(/\/+$/, '') + '/' + rel : item.path;
        const protectedTarget = POLICY.isSystemMetaPath(target, this.path)
            || POLICY.isExecutablePath(target, this.path)
            || POLICY.isAgentControlPath(target, this.path);
        if (this.id === uid && params.session?.principal?.kind !== 'node' && !protectedTarget)
            return true;
        // Руководитель корня WORK проходит и по системным путям ($server, sources, oda),
        // но только когда он действует от своего имени: принудительная не-BOSS роль проверяется ниже.
        if ((!params.role || params.role === this.constructor.ROLES.BOSS)
            && globalThis.WORK && await this._isWorkBoss(params))
            return true;
        if (this._isSystemItem(item))
            return false;
        const roles = await this.roles(params);
        const role = params.role || roles[0] || '';
        if (!role || !roles.includes(role))
            return false;
        const declared = this._declaredRolesSync();
        if (role !== this.constructor.ROLES.BOSS && protectedTarget)
            return false;
        const local = WORKPLACES.matchesUserList(this._roleIds(role, declared), uid);
        const targetArea = rel && item.path === this.meta_folder?.path
            ? POLICY.areaOfPath(target, this.path, Object.keys(declared))
            : this.areaOf(item);
        if (POLICY.canWrite(declared[role], targetArea, {
            local,
            executable: protectedTarget,
        }))
            return true;
        if (protectedTarget)
            return false;
        return LINKS.grantsWrite(this, params);
    },

    /** Единая проверка доступа (бросает при отказе): read → canSee, write → canWrite, BOSS → BOSS точки или корня. */
    async assertAccess(params = {}, level = this.constructor.ACCESS_LEVEL.READ, folder) {
        if (DEV_MODE && !params?.session?.twinRoleOnly) return;
        if (!params?.session) return;
        if (params.session?.$user === globalThis.WORK && !params?.session?.twinRoleOnly) return;
        const uid = this.constructor.resolveUid(params);
        const L = this.constructor.ACCESS_LEVEL;
        const ROLES = this.constructor.ROLES;
        if (!uid && level !== L.READ)
            throw new Error(ACCESS_DENIED);
        const roleIsBoss = !params.role || params.role === ROLES.BOSS;
        if (roleIsBoss && globalThis.WORK && await this._isWorkBoss(params))
            return;
        switch (level) {
            case L.READ:
                if (!(await this.canSee(folder || this, params)))
                    throw new Error(ACCESS_DENIED);
                break;
            case L.WRITE:
                if (!(await this.canWrite(folder || this, params)))
                    throw new Error(ACCESS_DENIED);
                break;
            case L.BOSS: {
                if (params.role && params.role !== ROLES.BOSS)
                    throw new Error(ACCESS_DENIED);
                if (globalThis.WORK && await this._isWorkBoss(params))
                    return;
                const roles = await this.roles(params).catch(() => []);
                if (roles.includes(ROLES.BOSS))
                    return;
                throw new Error(ACCESS_DENIED);
            }
            default:
                throw new Error(ACCESS_DENIED);
        }
    },

    /** Есть ли у субъекта хотя бы одна внутренняя роль сотрудника (BOSS или не-external должность), а не только внешняя. */
    async _roleSummary(params = {}) {
        if (this._isSysSession(params)) {
            return { hasInternal: true, hasExternal: false, isWorkBoss: true, isUnitBoss: true, hasAnyRole: true };
        }
        const uid = this.constructor.resolveUid(params);
        if (!uid) {
            return { hasInternal: false, hasExternal: false, isWorkBoss: false, isUnitBoss: false, hasAnyRole: false };
        }
        let hasInternal = false;
        let hasExternal = false;
        let isWorkBoss = false;
        let isUnitBoss = false;
        let hasAnyRole = false;

        const inspectNode = async (node, isRoot = false) => {
            const r = await Promise.resolve(node?.roles?.(params)).catch(() => []) || [];
            if (!r.length)
                return;
            hasAnyRole = true;
            const decl = node._declaredRolesSync?.() || {};
            if (r.includes(this.constructor.ROLES.BOSS)) {
                hasInternal = true;
                if (isRoot)
                    isWorkBoss = true;
                else
                    isUnitBoss = true;
            }
            for (const id of r) {
                if (id === this.constructor.ROLES.BOSS || !decl[id]?.external)
                    hasInternal = true;
                else
                    hasExternal = true;
            }
        };

        if (globalThis.WORK)
            await inspectNode(globalThis.WORK, true);

        const dom = await globalThis.WORK?.get_item?.('/PROJECTS').catch(() => null);
        const roots = dom ? ((await Promise.resolve(dom.items).catch(() => [])) || []).filter(b => b && b.id?.[0] !== '$') : [];
        const stack = roots.map(node => ({ node, depth: 0 }));
        while (stack.length) {
            const { node, depth } = stack.pop();
            await inspectNode(node, false);
            if (isUnitBoss && hasInternal && hasExternal)
                break;
            if (depth >= 5)
                continue;
            const sub = await Promise.resolve(node.items).catch(() => []) || [];
            for (const s of sub) {
                if (s && (s.type === '$structure' || s.DATA?.isDepartment) && s.id?.[0] !== '$')
                    stack.push({ node: s, depth: depth + 1 });
            }
        }
        return { hasInternal, hasExternal, isWorkBoss, isUnitBoss, hasAnyRole };
    },

    async _hasInternalWorkRole(params = {}) {
        const sum = await this._roleSummary(params);
        return sum.hasInternal;
    },

    _isSysSession(params) {
        return DEV_MODE || !params?.session || params.session.$user === globalThis.WORK;
    },

    async _canAccessUsersContainer(params = {}) {
        if (this._isSysSession(params))
            return true;
        if (params?.session?.principal?.kind === 'node')
            return false;
        const uid = this.constructor.resolveUid(params);
        if (!uid)
            return false;
        const sum = await this._roleSummary(params);
        // Внутренние сотрудники и неназначенные пользователи видят /USERS; внешние (external-only) — нет
        return sum.hasInternal || !sum.hasExternal;
    },

    /** Сводка ролевого контекста текущего пользователя (для UI профиля и Консультанта). */
    async my_scope(params = {}) {
        const uid = this.constructor.resolveUid(params);
        const sum = await this._roleSummary(params);
        return {
            uid: uid || '',
            ...sum,
            isUnassigned: Boolean(uid && !sum.hasAnyRole && !sum.isWorkBoss),
        };
    },

    _hasRootBossOnlyAncestor(node) {
        for (let cur = node; cur && cur instanceof FS.$folder; cur = cur.$parent) {
            if (cur.DATA?.rootBossOnly === true && (!cur.$parent || !cur.$parent.$parent))
                return true;
        }
        return false;
    },

    async _hasAccessibleChild(node, params, depth = 0) {
        if (!node || depth > 3)
            return false;
        const items = await Promise.resolve(node.items).catch(() => []);
        for (const i of items || []) {
            if (!i || i.isMetaFolder || i.id?.[0] === '$')
                continue;
            if (i instanceof FS.$class) {
                if (await i.allowAccess(params))
                    return true;
            }
            else if (depth < 3 && await this._hasAccessibleChild(i, params, depth + 1)) {
                return true;
            }
        }
        return false;
    },

    async allowAccess(params) {
        const isSysSession = this._isSysSession(params);
        await this.init;
        // Раздел /USERS (usersContainer): виден внутренним и неназначенным пользователям; скрыт от external-only и гостей
        if (this.DATA?.usersContainer === true) {
            return this._canAccessUsersContainer(params);
        }
        // Корневой контейнер с rootBossOnly (например /MODULES): виден в дереве и API только BOSS корня WORK
        if (this._hasRootBossOnlyAncestor(this)) {
            if (isSysSession)
                return true;
            if (params?.session?.principal?.kind === 'node')
                return false;
            return Boolean(await this._isWorkBoss(params));
        }
        // Домен-контейнер (например /PROJECTS, /MODULES): виден только BOSS или при наличии хотя бы одного доступного потомка
        if (this.DATA?.container === true && !this.hasAssignments()) {
            if (isSysSession)
                return true;
            if (params?.session?.principal?.kind === 'node')
                return false;
            const uid = this.constructor.resolveUid(params);
            if (uid && (await this.allBosses).some(u => u?.id === uid))
                return true;
            return this._hasAccessibleChild(this, params);
        }
        let result = await this.canSee(this, params);
        if (!result) {
            const items = await this.items;
            for (const i of items) {
                if (i instanceof FS.$class && await i.allowAccess(params)) {
                    result = true;
                    break;
                }
            }
        }
        return result;
    },

    /**
     * Проверка BOSS на корневом WORK (в том числе на самом корне: это $server,
     * который тоже наследует $structure). Рекурсии нет — roles() читает #security
     * напрямую и не вызывает canWrite/assertAccess/_isWorkBoss.
     */
    async _isWorkBoss(params = {}) {
        if (params?.session?.twinRoleOnly) return false;
        if (!globalThis.WORK) return false;
        return globalThis.WORK.roles?.(params).then(r => r.includes(this.constructor.ROLES.BOSS));
    },

    /** Системный путь ($server, sources, oda, корень WORK). */
    _isSystemPath(item) {
        const p = item?.path ?? '';
        if (!p) return true;
        if (['/$server', '/sources', '/oda'].some(s => p.startsWith(s))) return true;
        return false;
    },

    _isSystemItem(item) {
        if (!item) return false;
        if (item === globalThis.WORK) return true;
        return this._isSystemPath(item);
    },

    /**
     * Прочитать секрет из #secret (fallback: #system). Требует BOSS.
     * @param {object} [params]
     * @param {string} params.filename Имя файла секрета
     * @returns {Promise<object>} Объект секрета
     */
    async read_secret(params = {}) {
        await this.assertAccess(params, this.constructor.ACCESS_LEVEL.BOSS);
        const filename = params.filename;
        if (!filename)
            throw new Error('Не указано имя файла');
        if (!/^[\p{L}\p{N}_.-]+$/u.test(filename) || filename.includes('..'))
            throw new Error('Имя файла секрета: буквы, цифры, точка и дефис, без обхода каталогов');
        for (const p of [this._secretPath(filename), this._legacySecretPath(filename)]) {
            if (!p || !fs.existsSync(p))
                continue;
            try {
                return JSON.parse(fs.readFileSync(p, { encoding: 'utf-8' }));
            }
            catch (e) {
                console.warn('[WORK] read_secret:', e.message);
            }
        }
        return {};
    },

    /**
     * Сохранить секрет в #secret через save_file. Требует BOSS.
     * @param {object} [params]
     * @param {string} params.filename Имя файла секрета
     * @param {object|string} params.post Содержимое секрета
     * @returns {Promise<object>} Результат сохранения
     */
    async save_secret(params = {}) {
        await this.assertAccess(params, this.constructor.ACCESS_LEVEL.BOSS);
        if (!params.filename)
            throw new Error('Не указано имя файла');
        if (!/^[\p{L}\p{N}_.-]+$/u.test(params.filename) || params.filename.includes('..'))
            throw new Error('Имя файла секрета: буквы, цифры, точка и дефис, без обхода каталогов');
        if (params.post == null)
            throw new Error('Не указано тело файла');
        if (!this.meta_folder)
            throw new Error('Нет метапапки класса');
        const secretFolder = await this.meta_folder._get_next_item('#secret', FS.$folder);
        const body = (typeof params.post === 'object' && !Buffer.isBuffer(params.post) && !params.post?.path)
            ? JSON.stringify(params.post, null, 2)
            : params.post;
        return secretFolder.save_file({ ...params, post: body });
    },

    /** Прочитать значения секретных полей METADATA.STATIC для вкладки «Свойства» (только BOSS). */
    async static_secrets_get(params = {}) {
        await this.assertAccess(params, this.constructor.ACCESS_LEVEL.BOSS);
        const curData = (await this.import?.().catch(() => null)) || this.DATA || {};
        const list = Array.isArray(curData?.METADATA?.STATIC) ? curData.METADATA.STATIC : [];
        const values = {};
        const fileCache = new Map();
        for (const f of list) {
            if (!f?.id || !f.secret)
                continue;
            const spec = parseStaticSecretSpec(f.secret, f.id);
            if (!spec)
                continue;
            if (!fileCache.has(spec.filename)) {
                let data = {};
                try {
                    data = await this.read_secret({ ...params, filename: spec.filename }) || {};
                }
                catch { data = {}; }
                fileCache.set(spec.filename, data);
            }
            const sec = fileCache.get(spec.filename);
            const rawVal = sec && typeof sec === 'object'
                ? (sec[spec.key] ?? (f.alias ? sec[f.alias] : undefined) ?? '')
                : (typeof sec === 'string' ? sec : '');
            values[f.id] = rawVal == null ? '' : String(rawVal);
        }
        return {
            values,
            hasTest: typeof (this.test_connection || this.DATA?.test_connection) === 'function',
        };
    },

    /** Назначенные пользователи класса по роли. */
    async members(params = {}) {
        const { role, inherited } = params;
        const ROLES = this.constructor.ROLES;
        if (role === ROLES.BOSS)
            return inherited ? this.allBosses : this.bosses;
        if (role && (await this.declared_roles)[role])
            return this._localRole(role);
        return this.assignedUsers;
    },

    /** Пользователи роли, назначенные локально в #security. */
    _localRole(role) {
        return Promise.resolve(this.init).then(async () => {
            const ids = [...this._roleIds(role)];
            if (!ids.length) return [];
            const usersRoot = await globalThis.WORK.$users;
            const result = [];
            for (const id of ids) {
                if (WORKPLACES.isPseudoUser(id)) continue;
                const user = await usersRoot.get_item('//' + id);
                if (user)
                    result.push(user);
            }
            return result;
        });
    },

    get users() {
        return Promise.resolve(this.init).then(async () => {
            const declared = this._declaredRolesSync();
            const lists = await Promise.all(
                Object.keys(declared)
                    .filter(id => id !== this.constructor.ROLES.BOSS)
                    .map(id => this._localRole(id))
            );
            const seen = new Set();
            const out = [];
            for (const u of lists.flat()) {
                if (!u?.id || seen.has(u.id))
                    continue;
                seen.add(u.id);
                out.push(u);
            }
            return out;
        });
    },

    get bosses() {
        return this._localRole(this.constructor.ROLES.BOSS);
    },

    get allBosses() {
        return Promise.all([Promise.resolve(this.$parent?.allBosses), this._localRole(this.constructor.ROLES.BOSS)])
            .then(([parents, local]) => {
                const seen = new Set((parents || []).map(u => u?.id));
                return [...(parents || []), ...local.filter(u => !seen.has(u.id))];
            });
    },

    get assignedUsers() {
        return Promise.all([
            Promise.resolve(this.allBosses),
            Promise.resolve(this.users),
        ]).then(([bosses, users]) => {
            const all = [...bosses, ...users];
            const seen = new Set();
            return all.filter(u => {
                if (!u?.id || seen.has(u.id))
                    return false;
                const enabled = typeof u._ownUserEnabledSync === 'function'
                    ? u._ownUserEnabledSync()
                    : (u.DATA?.enabled !== false && u.DATA?.blocked !== true);
                if (!enabled)
                    return false;
                seen.add(u.id);
                return true;
            });
        });
    },
};
