/**
 * Подсистема безопасности, ролей (`$role`), делегирования (`LINKS`) и секретов (`$class`).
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
import { isModuleType } from './module-status.js';
import { structureItemRank } from './structure-order.js';
import { bumpSecurityCacheEpoch, securityCacheEpoch } from '../access/cache-epoch.js';

const ACCESS_DENIED = 'Доступ запрещён';

/**
 * Краткоживущий per-request кэш проверок безопасности (roles / _isWorkBoss / allowAccess).
 * Инвалидируется немедленно при любом изменении прав (`bumpSecurityCacheEpoch`) и по TTL (2с),
 * поэтому безопасен даже если вызывающий код переиспользует один и тот же объект `params`.
 */
const _REQ_SEC_CACHE = new WeakMap();
function getReqSecCache(params) {
    if (!params || typeof params !== 'object')
        return null;
    const now = Date.now();
    let entry = _REQ_SEC_CACHE.get(params);
    if (!entry || entry.epoch !== securityCacheEpoch() || (now - entry.at) > 2000) {
        entry = { epoch: securityCacheEpoch(), at: now, isWorkBoss: undefined, roles: new Map(), allowAccess: new Map() };
        _REQ_SEC_CACHE.set(params, entry);
    }
    return entry;
}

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
    return { filename, key: key || fieldId, format: filename.endsWith('.js') ? 'js' : 'json' };
}

/**
 * Каноническая спецификация секретного поля METADATA.STATIC:
 * все секретные статические свойства любого класса хранятся в `<meta>/#system/class.js`
 * под ключом `field.id`. Старый формат `field.secret` даёт запасной `fallback` —
 * оттуда значение читается до первого сохранения.
 */
export function resolveStaticSecretSpec(field) {
    if (!field?.id)
        return null;
    if (!field.secret && field.isSecret !== true)
        return null;
    const canonical = { filename: 'class.js', key: field.id, format: 'js' };
    if (field.secret) {
        const oldSpec = parseStaticSecretSpec(field.secret, field.id);
        if (oldSpec)
            return { ...canonical, fallback: oldSpec };
    }
    return canonical;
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
            color: item.DATA?.color || '',
            type,
            family: FAMILY[type] || '',
        };
    }
    const basePath = resolveBasePath(pathStr);
    if (basePath || String(pathStr).startsWith('/PLUGINS/') || String(pathStr).startsWith('/MODULES/')) {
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
                const color = own.color || peerOwn.color || '';
                return { label, icon, color, type, family: FAMILY[type] || '' };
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
        color: item.DATA?.color || '',
        type,
        family: FAMILY[type] || '',
    };
}

/** Кэш нормализованных ROLES по объекту DATA (DATA пересобирается при reset/init). */
const declaredRolesCache = new WeakMap();

export const classSecurityMethods = {
    /** Объявленные роли точки: встроенная BOSS + ROLES из class.js (по `~`). */
    get declared_roles() {
        return Promise.resolve(this.init).then(() => this._declaredRolesSync());
    },

    /** declared_roles по уже собранному DATA (без init). */
    _declaredRolesSync() {
        const data = this.DATA;
        if (!data || typeof data !== 'object')
            return POLICY.normalizeRoles(null);
        const hit = declaredRolesCache.get(data);
        if (hit && hit.rawRoles === data.ROLES)
            return hit.roles;
        const roles = POLICY.normalizeRoles(data.ROLES);
        declaredRolesCache.set(data, { rawRoles: data.ROLES, roles });
        return roles;
    },

    /** uid, назначенные на роль локально в #security (`USERS` для `$role` или `roleId` для прикладных ролей `$class`). */
    _roleIds(roleId, declared = this._declaredRolesSync()) {
        if (roleId === 'LINKS' || roleId === 'ROLES')
            return [];
        const security = this.DATA?.['#security'];
        if (!security)
            return [];
        const isRole = this.DATA?.isRole === true;
        const isStruct = this._isStructNodeSync();
        if (roleId === 'USER') {
            if (isStruct) {
                if (isRole)
                    return WORKPLACES.normalizeStructureUsers(security, { isRole: true });
                return [];
            }
            const raw = security.USER;
            return Array.isArray(raw) ? raw.filter(v => typeof v === 'string') : (typeof raw === 'string' && raw ? [raw] : []);
        }
        if (roleId === 'BOSS' && isStruct) {
            const u = WORKPLACES.normalizeStructureBoss(security, { isRole });
            return u ? [u] : [];
        }
        if (!declared[roleId])
            return [];
        const list = security[roleId];
        return Array.isArray(list) ? list.filter(v => typeof v === 'string') : [];
    },

    _isStructNodeSync() {
        return Boolean(
            this === globalThis.WORK
            || this.DATA?.isStructure === true
            || this.DATA?.isProject === true
            || this.DATA?.isServer === true
            || this.DATA?.isRole === true
        );
    },

    /** Все активные заместители точки (журнал `#system/delegations.json`). */
    _activeDelegatesSync(now = new Date()) {
        return WORKPLACES.normalizeDelegationRecords(this.DATA?.['#delegates'])
            .filter(r => WORKPLACES.delegateRecordStatus(r, now) === 'active')
            .map(r => WORKPLACES.normalizeDelegate(r))
            .filter(Boolean);
    },

    _activeDelegateSync(now = new Date()) {
        return this._activeDelegatesSync(now)[0] || null;
    },

    /** Записи замещений точки с вычисленным статусом (для UI и проверок). */
    _delegationsSync(now = new Date()) {
        return WORKPLACES.delegateRecordsOfNode(this, now);
    },

    /**
     * Пользователи, которых нет смысла назначать заместителями этой точки:
     * фактический ответственный узла (включая унаследованного) и ответственные вышестоящих `$server`/`$project`.
     */
    async _delegationOwnerUids() {
        await this.init;
        const ids = new Set();
        const addUser = (raw) => {
            const u = typeof raw === 'string' ? raw.trim() : '';
            if (!u || WORKPLACES.isPseudoUser(u) || WORKPLACES.isNodeSubject(u) || WORKPLACES.isRemoteSubject(u))
                return;
            ids.add(u);
        };
        const addDirect = (node) => {
            if (!node)
                return;
            const val = WORKPLACES.normalizeStructureUser(node.DATA?.['#security'], { isRole: node.DATA?.isRole === true });
            addUser(val);
        };
        addDirect(this);
        const eff = await this.effectiveOwner().catch(() => null);
        if (eff?.uid)
            addUser(eff.uid);
        for (let p = this.$parent; p instanceof FS.$class; p = p.$parent) {
            await p.init?.catch?.(() => {});
            if (p.DATA?.isRole === true)
                continue;
            if (p._isStructNodeSync?.())
                addDirect(p);
        }
        if (globalThis.WORK && globalThis.WORK !== this)
            addDirect(globalThis.WORK);
        return [...ids];
    },

    /** Основная запись для старого API: активная, иначе ближайшая запланированная. */
    _primaryDelegateSync(now = new Date()) {
        const list = this._delegationsSync(now);
        return list.find(r => r.status === 'active') || list.find(r => r.status === 'scheduled') || null;
    },

    async _matchesStructureDirect(subject, { includeDelegate = true, visited = new Set() } = {}) {
        await this.init;
        const isRole = this.DATA?.isRole === true;
        const direct = WORKPLACES.normalizeStructureBoss(this.DATA?.['#security'], { isRole });
        if (direct) {
            if (WORKPLACES.matchesUser(direct, subject))
                return { matched: true, viaDelegate: false };
            if (WORKPLACES.isNodeSubject(direct)) {
                const normTarget = WORKPLACES.normNodePath(direct);
                if (!visited.has(normTarget)) {
                    visited.add(normTarget);
                    let target = await globalThis.WORK?.get_item?.(normTarget).catch(() => null);
                    if (Array.isArray(target))
                        target = target.at(-1);
                    if (target instanceof FS.$class && typeof target._matchesStructureWithInheritance === 'function') {
                        const sub = await target._matchesStructureWithInheritance(subject, { includeDelegate, visited });
                        if (sub?.matched)
                            return sub;
                    }
                }
            }
        }
        if (includeDelegate) {
            for (const del of this._activeDelegatesSync()) {
                if (WORKPLACES.matchesUser(del.user, subject))
                    return { matched: true, viaDelegate: true };
            }
        }
        return { matched: false, viaDelegate: false };
    },

    /** Прямое членство в списке USERS роли (исполнители, не BOSS). */
    async _matchesRoleUsersDirect(subject, { includeDelegate = true, visited = new Set() } = {}) {
        await this.init;
        if (this.DATA?.isRole !== true)
            return { matched: false, viaDelegate: false };
        const security = this.DATA?.['#security'] || {};
        const users = WORKPLACES.normalizeStructureUsers(security, { isRole: true });
        if (users.length && WORKPLACES.matchesUserList(users, subject))
            return { matched: true, viaDelegate: false };
        if (this.DATA?.allowAllUsers === true && subject && typeof subject === 'object' && subject.uid && !subject.remoteNodeId)
            return { matched: true, viaDelegate: false };
        return { matched: false, viaDelegate: false };
    },

    async _matchesStructureWithInheritance(subject, { includeDelegate = true, visited = new Set() } = {}) {
        await this.init;
        const selfPath = WORKPLACES.normNodePath(this.path || '/');
        visited.add(selfPath);
        const directMatch = await this._matchesStructureDirect(subject, { includeDelegate, visited });
        if (directMatch.matched)
            return directMatch;
        const isRole = this.DATA?.isRole === true;
        const directVal = WORKPLACES.normalizeStructureUser(this.DATA?.['#security'], { isRole });
        // Если назначение задано явно (и не совпало), наследование вверх для роли не подменяет его
        if (directVal)
            return { matched: false, viaDelegate: false };
        for (let p = this.$parent; p instanceof FS.$class; p = p.$parent) {
            await p.init;
            if (isRole && p.DATA?.isRole !== true) {
                // Вакантная роль проваливается вверх к владельцу проекта/сервера
                const pm = await p._matchesStructureDirect(subject, { includeDelegate, visited });
                if (pm.matched)
                    return pm;
                if (p.DATA?.isProject === true || p.DATA?.db === true)
                    break;
                continue;
            }
            const pm = await p._matchesStructureDirect(subject, { includeDelegate, visited });
            if (pm.matched)
                return pm;
            const pDirect = WORKPLACES.normalizeStructureUser(p.DATA?.['#security'], { isRole: p.DATA?.isRole === true });
            if (pDirect)
                return { matched: false, viaDelegate: false };
        }
        if (globalThis.WORK && globalThis.WORK !== this) {
            const wm = await globalThis.WORK._matchesStructureDirect?.(subject, { includeDelegate, visited });
            if (wm?.matched)
                return wm;
        }
        return { matched: false, viaDelegate: false };
    },

    /** Класс — структура (`$structure` или наследник: `$server`, `$project`, `$role`, `$user`). */
    async _isStructure() {
        try {
            return (await this.type_chain).includes('$structure');
        }
        catch {
            return false;
        }
    },

    /** Назначен ли субъект напрямую в этой роли: BOSS (включая заместителя) или член списка USERS. */
    async isDirectRoleUser(params = {}) {
        await this.init;
        if (this.DATA?.isRole !== true)
            return false;
        const uid = this.constructor.resolveUid(params);
        const subject = WORKPLACES.buildSubject(uid, params);
        const m = await this._matchesStructureDirect(subject, { includeDelegate: true });
        if (m.matched)
            return true;
        const mu = await this._matchesRoleUsersDirect(subject);
        return mu.matched;
    },

    /**
     * Является ли субъект BOSS этой роли (прямой BOSS или его активный заместитель).
     * Собственный BOSS роли управляет `USERS` своей роли и дочерними ролями,
     * но не меняет собственного `BOSS` и собственные `LINKS`.
     */
    async isOwnRoleBoss(params = {}) {
        await this.init;
        if (this.DATA?.isRole !== true)
            return false;
        const uid = this.constructor.resolveUid(params);
        if (!uid)
            return false;
        const subject = WORKPLACES.buildSubject(uid, params);
        const m = await this._matchesStructureDirect(subject, { includeDelegate: true });
        return m.matched;
    },

    /**
     * Является ли субъект руководителем родительской роли (или владельцем проекта/сервера)
     * относительно данного узла `$role` — имеет право менять `#security` (`BOSS`, `LINKS`)
     * и удалять этот узел `$role`. Собственный BOSS роли меняет только `USERS` своей роли
     * и управляет дочерними `$role` под собой.
     */
    async isParentRoleManager(params = {}) {
        if (this._isSysSession(params))
            return true;
        if (globalThis.WORK && await this._isWorkBoss(params))
            return true;
        await this.init;
        const uid = this.constructor.resolveUid(params);
        if (!uid)
            return false;
        const subject = WORKPLACES.buildSubject(uid, params);
        // Проверяем владельца (USER + активные заместители) на предках ($project / $server)
        for (let p = this.$parent; p instanceof FS.$class; p = p.$parent) {
            await p.init;
            if (p.DATA?.isRole === true)
                continue;
            const m = await p._matchesStructureDirect(subject, { includeDelegate: true });
            if (m.matched)
                return true;
        }
        if (this.DATA?.isRole !== true)
            return false;
        // Проверяем USER (и активных заместителей) на строго вышестоящих $role до границы ближайшего $project
        for (let p = this.$parent; p instanceof FS.$class; p = p.$parent) {
            await p.init;
            if (p.DATA?.isRole !== true)
                break;
            const m = await p._matchesStructureDirect(subject, { includeDelegate: true });
            if (m.matched)
                return true;
        }
        return false;
    },

    /**
     * Может ли текущий пользователь менять `#security.BOSS` этого узла (и `LINKS`/`USERS`).
     * На `$role` это вышестоящий BOSS (собственный BOSS роли меняет только `USERS`).
     * На `$project`/`$server` — вышестоящий BOSS; на корне `/` — реальный BOSS корня (замена).
     * Заместитель НЕ может менять `BOSS` на самой замещаемой точке.
     */
    async canManageUser(params = {}) {
        if (this._isSysSession(params))
            return true;
        await this.init;
        if (this.DATA?.isRole === true)
            return this.isParentRoleManager(params);
        const uid = this.constructor.resolveUid(params);
        if (!uid)
            return false;
        const subject = WORKPLACES.buildSubject(uid, params);
        const isRootServer = this === globalThis.WORK
            || (WORKPLACES.normNodePath(this.path || '/') === '/' && (this.DATA?.isServer === true || this.DATA?.isStructure === true));
        if (isRootServer) {
            const own = await this._matchesStructureDirect(subject, { includeDelegate: false });
            return own.matched;
        }
        // Владелец (включая активных заместителей) строго вышестоящих $project / $server
        for (let p = this.$parent; p instanceof FS.$class; p = p.$parent) {
            await p.init;
            if (p.DATA?.isRole === true)
                continue;
            const pm = await p._matchesStructureDirect(subject, { includeDelegate: true });
            if (pm.matched)
                return true;
        }
        if (globalThis.WORK && globalThis.WORK !== this) {
            const wm = await globalThis.WORK._matchesStructureDirect?.(subject, { includeDelegate: true });
            if (wm?.matched)
                return true;
        }
        return false;
    },

    /**
     * Может ли текущий пользователь управлять временным замещением на этой точке.
     * Доступно только реальному `USER` точки или реальному `USER` предка (без цепочек через замещение).
     */
    async canManageDelegate(params = {}) {
        if (this._isSysSession(params))
            return true;
        await this.init;
        if (!this._isStructNodeSync() || this.DATA?.isUser === true || this.DATA?.usersContainer === true)
            return false;
        const uid = this.constructor.resolveUid(params);
        if (!uid || params?.session?.principal?.kind === 'node')
            return false;
        const subject = WORKPLACES.buildSubject(uid, params);
        // Проверяем без учёта замещений: только реальный USER самой точки или её предков вверх до корня
        for (let cur = this; cur instanceof FS.$class; cur = cur.$parent) {
            await cur.init;
            if (!cur._isStructNodeSync())
                continue;
            const m = await cur._matchesStructureDirect(subject, { includeDelegate: false });
            if (m.matched)
                return true;
        }
        if (globalThis.WORK && globalThis.WORK !== this) {
            const wm = await globalThis.WORK._matchesStructureDirect?.(subject, { includeDelegate: false });
            if (wm?.matched)
                return true;
        }
        return false;
    },

    /**
     * Эффективный назначенный субъект структуры (с учётом ссылок на `$structure` и проваливания вверх при вакантной роли).
     * Возвращает `{ uid, inherited, fromPath, fromLabel?, viaStructure?, viaStructureLabel?, fromBoss, cycle?, brokenLink? }`.
     */
    async effectiveOwner(visited = new Set()) {
        await this.init;
        const isRole = this.DATA?.isRole === true;
        const selfPath = WORKPLACES.normNodePath(this.path || '/');
        const selfLabel = this.DATA?.label || this.label || this.id || (selfPath === '/' ? 'WORK' : selfPath);
        if (visited.has(selfPath))
            return { uid: null, inherited: false, fromPath: selfPath, fromLabel: selfLabel, fromBoss: !isRole, cycle: true };
        visited.add(selfPath);

        const direct = WORKPLACES.normalizeStructureBoss(this.DATA?.['#security'], { isRole });
        if (direct) {
            if (isRole && WORKPLACES.isNodeSubject(direct)) {
                const normTarget = WORKPLACES.normNodePath(direct);
                let target = await globalThis.WORK?.get_item?.(normTarget).catch(() => null);
                if (Array.isArray(target))
                    target = target.at(-1);
                if (target instanceof FS.$class && typeof target.effectiveOwner === 'function') {
                    const targetLabel = target.DATA?.label || target.label || target.id || normTarget;
                    const sub = await target.effectiveOwner(visited);
                    return {
                        uid: sub?.uid || null,
                        directValue: direct,
                        viaStructure: normTarget,
                        viaStructureLabel: targetLabel,
                        inherited: false,
                        fromPath: sub?.fromPath || normTarget,
                        fromLabel: sub?.fromLabel || targetLabel,
                        fromBoss: Boolean(sub?.fromBoss),
                        ...(sub?.cycle ? { cycle: true } : {}),
                    };
                }
                return {
                    uid: null,
                    directValue: direct,
                    viaStructure: normTarget,
                    inherited: false,
                    fromPath: selfPath,
                    fromLabel: selfLabel,
                    fromBoss: false,
                    brokenLink: true,
                };
            }
            return { uid: direct, inherited: false, fromPath: selfPath, fromLabel: selfLabel, fromBoss: !isRole };
        }

        for (let p = this.$parent; p instanceof FS.$class; p = p.$parent) {
            await p.init;
            if (p.DATA?.isRole === true) {
                if (!isRole)
                    continue;
                const upDirect = WORKPLACES.normalizeStructureUser(p.DATA?.['#security'], { isRole: true });
                if (upDirect) {
                    const sub = await p.effectiveOwner(visited);
                    return {
                        ...(sub || {}),
                        inherited: true,
                        inheritedFromPath: p.path || '',
                        inheritedFromLabel: p.DATA?.label || p.label || p.id || p.path || '',
                        fromPath: sub?.fromPath || p.path || '',
                        fromLabel: sub?.fromLabel || p.DATA?.label || p.label || p.id || '',
                        fromBoss: Boolean(sub?.fromBoss),
                    };
                }
                continue;
            }
            const upBoss = WORKPLACES.normalizeStructureBoss(p.DATA?.['#security'], { isRole: false });
            if (upBoss && !WORKPLACES.isPseudoUser(upBoss)) {
                const pPath = p.path || '/';
                const pLabel = p.DATA?.label || p.label || p.id || (pPath === '/' ? 'WORK' : pPath);
                return {
                    uid: upBoss,
                    inherited: true,
                    inheritedFromPath: pPath,
                    inheritedFromLabel: pLabel,
                    fromPath: pPath,
                    fromLabel: pLabel,
                    fromBoss: true,
                };
            }
            if (isRole && (p.DATA?.isProject === true || p.DATA?.db === true))
                break;
        }
        if (globalThis.WORK && globalThis.WORK !== this) {
            await globalThis.WORK.init?.catch?.(() => {});
            const rootUid = WORKPLACES.normalizeStructureBoss(globalThis.WORK.DATA?.['#security'], { isRole: false });
            if (rootUid && !WORKPLACES.isPseudoUser(rootUid)) {
                const wLabel = globalThis.WORK.DATA?.label || globalThis.WORK.label || 'WORK';
                return {
                    uid: rootUid,
                    inherited: true,
                    inheritedFromPath: '/',
                    inheritedFromLabel: wLabel,
                    fromPath: '/',
                    fromLabel: wLabel,
                    fromBoss: true,
                };
            }
        }
        return { uid: null, inherited: true, fromPath: '', fromLabel: '', fromBoss: false };
    },

    /** Эффективный назначенный пользователь роли `$role` (обратная точка вызова для старого имени). */
    async effectiveRoleUser() {
        await this.init;
        if (this.DATA?.isRole !== true)
            return { uid: null, inherited: false, fromPath: '', fromBoss: false };
        return this.effectiveOwner();
    },

    /** На классе назначен хотя бы один пользователь (`USER` / замещение или прикладная роль). */
    hasAssignments() {
        const declared = this._declaredRolesSync();
        if (Object.keys(declared).some(id => this._roleIds(id, declared).length > 0))
            return true;
        if (this._activeDelegateSync())
            return true;
        return WORKPLACES.hasStructureAssignments(this.DATA?.['#security'], { isRole: this.DATA?.isRole === true });
    },

    /** Назначен ли структурный узел `nodePath` как `USER` этой роли. */
    async hasNodeRole(nodePath) {
        if (!nodePath || !(await this._isStructure()))
            return false;
        await this.init;
        const u = WORKPLACES.normalizeStructureUser(this.DATA?.['#security'], { isRole: this.DATA?.isRole === true });
        return WORKPLACES.matchesUser(u, { nodePath, nodeOnly: true });
    },

    /** Получить список ролей текущего пользователя в классе (`BOSS` и/или `USER` на `$role`). */
    async roles(params = {}) {
        await this.init;
        const twinFrom = params?.session?.twinCall?.fromPath || '';
        const twinOnly = Boolean(params?.session?.twinRoleOnly);
        const reqCache = getReqSecCache(params);
        const cacheKey = reqCache ? `${this.path || this.id || ''}|${twinOnly ? '1' : '0'}|${twinFrom}` : '';
        if (reqCache && reqCache.roles.has(cacheKey))
            return [...reqCache.roles.get(cacheKey)];
        const isRole = this.DATA?.isRole === true;
        const isStruct = this._isStructNodeSync();
        const finish = (list) => {
            if (reqCache)
                reqCache.roles.set(cacheKey, list);
            return [...list];
        };
        if (twinOnly && twinFrom) {
            const same = WORKPLACES.normNodePath(twinFrom) === WORKPLACES.normNodePath(this.path || '');
            if (same && isRole)
                return finish(['USER']);
            const u = WORKPLACES.normalizeStructureUser(this.DATA?.['#security'], { isRole });
            if (WORKPLACES.matchesUser(u, { nodePath: twinFrom, nodeOnly: true }))
                return finish(['USER']);
            const users = WORKPLACES.normalizeStructureUsers(this.DATA?.['#security'], { isRole: true });
            if (WORKPLACES.matchesUserList(users, { nodePath: twinFrom, nodeOnly: true }))
                return finish(['USER']);
            return finish([]);
        }
        // Контейнер пользователей: общая матрица LINKS действует на всех дочерних `$user`
        // (как `$project` для `$role`), а корневой BOSS управляет установкой и доступом.
        if (this.DATA?.usersContainer === true) {
            if (this._isSysSession(params))
                return finish(['BOSS']);
            const uid = this.constructor.resolveUid(params);
            if (!uid || params?.session?.principal?.kind === 'node')
                return finish([]);
            if (globalThis.WORK && await this._isWorkBoss(params))
                return finish(['BOSS']);
            return finish(['USER']);
        }
        const uid = this.constructor.resolveUid(params);
        const subject = WORKPLACES.buildSubject(uid, params);
        const declared = this._declaredRolesSync();
        if (!uid) {
            const guestRoles = [];
            if (isRole) {
                const sec = this.DATA?.['#security'];
                if (WORKPLACES.isOpenToGuests(sec) || WORKPLACES.matchesUserList(WORKPLACES.normalizeStructureUsers(sec, { isRole: true }), null))
                    guestRoles.push('USER');
            }
            return finish(guestRoles);
        }
        const roles = [];
        // 1. Встроенная роль BOSS: прямой BOSS/заместитель точки или BOSS вышестоящей структуры (включая родительские $role).
        for (const id of Object.keys(declared)) {
            if (id === 'BOSS' && isStruct) {
                const selfMatch = await this._matchesStructureDirect(subject, { includeDelegate: true });
                if (selfMatch.matched) {
                    roles.push(id);
                    continue;
                }
                for (let p = this.$parent; p; p = p.$parent) {
                    if (!(p instanceof FS.$class))
                        continue;
                    await p.init;
                    const pm = await p._matchesStructureDirect(subject, { includeDelegate: true });
                    if (pm.matched) {
                        roles.push(id);
                        break;
                    }
                }
                continue;
            }
            if (isRole && id === 'USER') {
                const um = await this._matchesRoleUsersDirect(subject, { includeDelegate: false });
                if (um.matched) {
                    roles.push(id);
                    continue;
                }
            }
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
                if (p._isStructNodeSync()) {
                    if (p.DATA?.isRole === true)
                        continue;
                    const pm = await p._matchesStructureDirect(subject, { includeDelegate: true });
                    if (pm.matched) {
                        roles.push(id);
                        break;
                    }
                    continue;
                }
                const pd = p._declaredRolesSync();
                if (pd[id] && p._roleIds(id, pd).includes(uid)) {
                    roles.push(id);
                    break;
                }
            }
        }
        // 2. Членство USERS на $role (список исполнителей + allowAllUsers/USERS/GUESTS).
        if (isRole) {
            const matchedRoleUser = (await this._matchesRoleUsersDirect(subject)).matched;
            if (matchedRoleUser && !roles.includes('USER'))
                roles.push('USER');
        }
        const principal = params.session?.principal;
        if (principal?.kind === 'node') {
            const claimed = principal.roles?.length ? new Set(principal.roles) : null;
            return finish(POLICY.orderRoles(roles.filter(r =>
                (r === 'USER' || (declared[r]?.principals || []).includes('node')) && (!claimed || claimed.has(r))), declared));
        }
        return finish(POLICY.orderRoles(roles, declared));
    },

    /**
     * Является ли узел транзитным для текущего пользователя (виден в дереве только как
     * навигационный путь к назначенной дочерней `$role`, без собственного назначения).
     * Для транзитного узла открытие форм запрещено.
     */
    async isTransitOnly(params = {}) {
        if (this._isSysSession(params))
            return false;
        const uid = this.constructor.resolveUid(params);
        if (!uid)
            return false;
        if (globalThis.WORK && await this._isWorkBoss(params))
            return false;
        await this.init;
        if (this.id === uid || this.DATA?.usersContainer === true || this.DATA?.isUser === true)
            return false;
        const isStruct = await this._isStructure();
        const isContainer = this.DATA?.container === true;
        if (!isStruct && !isContainer)
            return false;
        const roles = await this.roles(params).catch(() => []);
        if (roles.length > 0)
            return false;
        return true;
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

    /** Единое файловое хранилище точки — метапапка класса. */
    async work_zone(params = {}) {
        const role = params.role;
        if (role && (!POLICY.isRoleId(role) || POLICY.RESERVED_ZONE_NAMES.includes(role)))
            throw new Error('work_zone: недопустимое имя роли «' + role + '»');
        return this.storage_folder;
    },

    /** Доступ пользователя к классу ('admin'|'delete'|'create'|'write'|'read'|null). */
    async data_access(params = {}) {
        if (await this.isModuleBlocked())
            return null;
        return LINKS.dataAccess(this, params);
    },

    /**
     * Цепочки ссылок для дерева `explorer`:
     * - у `$role`: эффективные (суженные сверху вниз) делегированные рабочие классы;
     * - у `$project` (для `BOSS`): все активные рабочие классы проекта.
     */
    async link_tree(params = {}) {
        if (!(await this._isStructure()))
            return [];
        await this.init;
        // Личный кабинет `$user`: доступные рабочие классы — из общей матрицы LINKS контейнера пользователей.
        if (this.DATA?.isUser === true && this.DATA?.usersContainer !== true) {
            let container = null;
            for (let p = this.$parent; p instanceof FS.$class; p = p.$parent) {
                await p.init?.catch?.(() => {});
                if (p.DATA?.usersContainer === true) {
                    container = p;
                    break;
                }
            }
            if (!container)
                return [];
            const links = WORKPLACES.normalizeSecurity(container.DATA?.['#security']).links;
            if (!links.length)
                return [];
            const eff = new Map();
            for (const l of links) {
                let target = null;
                try {
                    target = await globalThis.WORK?.get_item(l.id).catch(() => null);
                    if (Array.isArray(target))
                        target = target.at(-1);
                }
                catch { target = null; }
                if (target && !LINKS.isAllowedLinkTarget(target))
                    continue;
                eff.set(l.id, { access: l.access, via: [container.path] });
            }
            return this._linkTrie(eff, container.path);
        }
        const roles = await this.roles(params).catch(() => []);
        const boss = DEV_MODE || roles.includes('BOSS') || await this._isWorkBoss(params).catch(() => false);
        if (!roles.length && !boss)
            return [];
        const eff = new Map();
        const rank = WORKPLACES.ACCESS_RANK;
        const add = (id, access, via, extra = {}) => {
            const cur = eff.get(id);
            if (cur && (rank[access] || 0) <= (rank[cur.access] || 0))
                cur.via.push(...via.filter(v => !cur.via.includes(v)));
            else
                eff.set(id, { access, via: [...new Set([...(cur?.via || []), ...via])], ...extra });
        };

        if (this.DATA?.isRole === true) {
            const chain = await LINKS.roleLinksChain(this);
            const effective = WORKPLACES.effectiveLinksForChain(chain);
            for (const l of effective) {
                let target = null;
                try {
                    target = await globalThis.WORK?.get_item(l.id).catch(() => null);
                    if (Array.isArray(target))
                        target = target.at(-1);
                }
                catch { target = null; }
                if (target && !LINKS.isAllowedLinkTarget(target))
                    continue;
                add(l.id, l.access, [this.path], {
                    ownAccess: l.ownAccess,
                    parentAccess: l.parentAccess,
                    cappedByParent: l.cappedByParent,
                });
            }
            return this._linkTrie(eff);
        }

        if (this.DATA?.isProject === true && boss)
            return this._delegatableSourceTree(params);

        // Если у не-`$role` структуры есть прямые LINKS (например, в юнит-тестах)
        const ownLinks = WORKPLACES.normalizeSecurity(this.DATA?.['#security']).links;
        if (ownLinks.length) {
            for (const l of ownLinks)
                add(l.id, l.access, [null]);
            return this._linkTrie(eff);
        }
        return [];
    },

    /**
     * Дерево рабочих классов проекта (для UI делегирования `staff` и витрины `$project`).
     * Для дочерней `$role` ограничивается эффективным деревом её родительской `$role`.
     */
    async _delegatableSourceTree(params = {}) {
        await this.init;
        const parent = this.$parent;
        if (parent instanceof FS.$class) {
            await parent.init;
            if (parent.DATA?.isRole === true) {
                const chain = await LINKS.roleLinksChain(parent);
                const effective = WORKPLACES.effectiveLinksForChain(chain);
                const eff = new Map();
                for (const l of effective)
                    eff.set(l.id, { access: l.access, via: [parent.path] });
                return this._linkTrie(eff);
            }
        }
        // Родитель — $project (или корень): собираем все классы данных и модули ближайшего проекта (+ глобальные активные модули)
        let proj = null;
        for (let cur = this; cur instanceof FS.$class; cur = cur.$parent) {
            await cur.init;
            if (cur.DATA?.isProject === true || cur.DATA?.db === true || cur.DATA?.usersContainer === true) {
                proj = cur;
                break;
            }
        }
        const roots = [];
        const collectKids = async (node, maxAccess = 'delete') => {
            // В LINKS контейнера /USERS попадают только рабочие классы: плагины и их шаблоны не включаем.

            const items = ((await node.items) || []).filter(c => c instanceof FS.$class
                && !LINKS.NO_LINK_TYPES.has(c.type)
                && !c.DATA?.isStructure
                && !isModuleType(c.type)
                && !LINKS.isInsidePluginItem(c));
            const out = [];
            for (const child of items) {
                await child.init?.catch?.(() => {});
                if (typeof child.isModuleBlocked === 'function' && await child.isModuleBlocked().catch(() => false))
                    continue;
                const children = await collectKids(child, maxAccess);
                const isDomain = child.DATA?.container === true || (!child.DATA?.objects && !child.DATA?.allowCheck && !children.length);
                if (isDomain && !children.length)
                    continue;
                out.push({
                    path: child.path,
                    label: child.DATA?.label || child.id,
                    icon: child.DATA?.icon || DEFAULT_LINK_ICONS[child.type] || '',
                    color: child.DATA?.color || '',
                    type: child.type || '',
                    access: maxAccess,
                    rank: structureItemRank(child),
                    children,
                });
            }
            out.sort((a, b) => (a.rank - b.rank)
                || String(a.label).localeCompare(String(b.label), 'ru'));
            return out;
        };
        if (proj) {
            const projItems = await collectKids(proj, 'delete');
            roots.push(...projItems);
        }
        return roots;
    },

    /** Информация о доступе и делегировании роли для вкладки «Система → Пользователи» (`staff`). */
    async role_access_info(params = {}) {
        await this.init;
        const isRole = this.DATA?.isRole === true;
        const isSys = this._isSysSession(params);
        const roles = await this.roles(params).catch(() => []);
        const isBoss = isSys || roles.includes('BOSS') || await this._isWorkBoss(params).catch(() => false);
        const canManage = await this.canManageUser(params).catch(() => false);
        const isOwnRoleBoss = isRole ? await this.isOwnRoleBoss(params).catch(() => false) : false;
        const canManageUsers = isRole ? (canManage || isOwnRoleBoss) : false;
        const canManageDelegate = await this.canManageDelegate(params).catch(() => false);
        const sec = WORKPLACES.normalizeSecurity(this.DATA?.['#security']);
        const delegations = this._delegationsSync();
        const delegateInfo = this._primaryDelegateSync();
        const delegationExcludeUsers = await this._delegationOwnerUids().catch(() => []);
        if (!isRole && this.DATA?.usersContainer === true) {
            const ownLinks = sec.links || [];
            const effectiveLinks = WORKPLACES.effectiveLinksForChain(ownLinks.length ? [ownLinks] : []);
            const canManageLinks = isSys || await this._isWorkBoss(params).catch(() => false);
            const parentTree = canManageLinks ? await this._delegatableSourceTree(params) : [];
            return {
                isRole: false,
                supportsLinks: true,
                isBoss,
                canManage: canManageLinks,
                canManageUsers,
                canManageDelegate,
                user: null,
                effectiveUser: null,
                delegate: null,
                delegations,
                delegationExcludeUsers,
                ownLinks,
                effectiveLinks,
                parentTree,
            };
        }
        if (!isRole) {
            const effectiveUser = await this.effectiveOwner().catch(() => null);
            return {
                isRole: false,
                isBoss,
                canManage,
                canManageUsers,
                canManageDelegate,
                user: effectiveUser?.inherited ? null : (effectiveUser?.uid || null),
                effectiveUser,
                delegate: delegateInfo,
                delegations,
                delegationExcludeUsers,
                ownLinks: [],
                effectiveLinks: [],
                parentTree: [],
            };
        }
        const chain = await LINKS.roleLinksChain(this);
        const effectiveLinks = WORKPLACES.effectiveLinksForChain(chain);
        const effectiveUser = await this.effectiveRoleUser();
        const parentTree = canManage || roles.includes('USER')
            ? await this._delegatableSourceTree(params)
            : [];
        const secRaw = this.DATA?.['#security'];
        const directBoss = WORKPLACES.normalizeStructureBoss(secRaw, { isRole: true });
        const directUsers = WORKPLACES.normalizeStructureUsers(secRaw, { isRole: true });
        return {
            isRole: true,
            isBoss,
            canManage,
            canManageUsers,
            canManageDelegate,
            user: directBoss || directUsers[0] || null,
            boss: directBoss,
            users: directUsers,
            effectiveUser,
            delegate: delegateInfo,
            delegations,
            delegationExcludeUsers,
            ownLinks: sec.links,
            effectiveLinks,
            parentTree,
        };
    },

    /** Добавить/отозвать временное замещение (`#system/delegations.json`) на структуре. */
    async delegate_update(params = {}) {
        const { saveNodeDelegate } = await import('../../modules/agent/node-rules.js');
        return saveNodeDelegate(this, params);
    },

    /** Полное организационное дерево структур от текущего узла для вкладки «Система → Пользователи» (`staff`). */
    async staff_tree(params = {}) {
        await this.init;
        await this.assertAccess?.(params, FS.$class.ACCESS_LEVEL.READ);
        const isSys = this._isSysSession(params);
        const isWorkBoss = isSys || await this._isWorkBoss(params).catch(() => false);
        const seen = new Set();

        const buildNode = async (node) => {
            await node.init?.catch?.(() => {});
            const nodePath = node.path || '/';
            if (seen.has(nodePath))
                return null;
            seen.add(nodePath);

            const isServer = node === globalThis.WORK || nodePath === '/';
            const isRole = node.DATA?.isRole === true;
            const isProject = !isServer && !isRole && node.DATA?.isProject === true;
            const nodeRoles = await node.roles(params).catch(() => []);
            const isNodeBoss = isSys || isWorkBoss || nodeRoles.includes('BOSS');
            const canManage = await node.canManageUser(params).catch(() => false);
            const canManageUsers = isRole ? (canManage || await node.isOwnRoleBoss?.(params).catch(() => false)) : false;
            const canManageDelegate = await node.canManageDelegate(params).catch(() => false);
            const canCreateChild = isSys || isNodeBoss;

            const directUser = WORKPLACES.normalizeStructureBoss(node.DATA?.['#security'], { isRole });
            const directUsers = WORKPLACES.normalizeStructureUsers(node.DATA?.['#security'], { isRole: true });
            const effectiveUser = await node.effectiveOwner().catch(() => null);
            const delegations = typeof node._delegationsSync === 'function'
                ? node._delegationsSync()
                : [];
            const delegate = typeof node._primaryDelegateSync === 'function'
                ? node._primaryDelegateSync()
                : null;

            let createTargetPath = nodePath;
            let createTargetNode = node;
            const rawChildren = [];
            if (isServer) {
                const topKids = (await node.items) || [];
                for (const c of topKids) {
                    if (!(c instanceof FS.$class))
                        continue;
                    await c.init?.catch?.(() => {});
                    if (c.DATA?.isProject === true) {
                        rawChildren.push(c);
                        continue;
                    }
                    if (!c.DATA?.usersContainer && !c.DATA?.isStructure) {
                        if (c.DATA?.archiveType && createTargetPath === nodePath) {
                            createTargetPath = c.path || nodePath;
                            createTargetNode = c;
                        }
                        const subKids = (await c.items) || [];
                        for (const sc of subKids) {
                            if (!(sc instanceof FS.$class))
                                continue;
                            await sc.init?.catch?.(() => {});
                            if (sc.DATA?.isProject === true) {
                                if (createTargetPath === nodePath) {
                                    createTargetPath = c.path || nodePath;
                                    createTargetNode = c;
                                }
                                rawChildren.push(sc);
                            }
                        }
                    }
                }
            }
            else {
                const kids = (await node.items) || [];
                for (const c of kids) {
                    if (!(c instanceof FS.$class))
                        continue;
                    await c.init?.catch?.(() => {});
                    if (c.DATA?.isRole === true || c.DATA?.isProject === true)
                        rawChildren.push(c);
                }
            }

            const childKinds = [];
            if (canCreateChild && createTargetNode && typeof createTargetNode.allowed_child_types !== 'undefined') {
                const allowed = await Promise.resolve(createTargetNode.allowed_child_types).catch(() => []) || [];
                for (const t of allowed) {
                    const tf = await globalThis.WORK?.$folder?.find_item?.(t, item => item.id?.[0] === '$').catch(() => null);
                    await tf?.init?.catch?.(() => {});
                    const td = tf?.DATA || {};
                    const tIsRole = td.isRole === true;
                    const tIsProj = td.isProject === true || (Boolean(createTargetNode.DATA?.archiveType) && createTargetNode.DATA.archiveType === t);
                    if (!tIsRole && !tIsProj)
                        continue;
                    childKinds.push({
                        type: t,
                        label: tIsProj ? (isServer ? 'Проект' : 'Подпроект') : (isRole ? 'Подроль' : 'Роль'),
                        icon: td.icon || (tIsProj ? 'carbon:rocket' : 'odant:structure'),
                        requireHuman: tIsProj,
                    });
                }
                childKinds.sort((a, b) => (a.requireHuman === b.requireHuman ? 0 : (a.requireHuman ? 1 : -1)));
            }

            rawChildren.sort((a, b) => {
                const ar = a.DATA?.isRole === true ? 0 : 1;
                const br = b.DATA?.isRole === true ? 0 : 1;
                if (ar !== br)
                    return ar - br;
                return String(a.DATA?.label || a.label || a.id || '').localeCompare(
                    String(b.DATA?.label || b.label || b.id || ''),
                    'ru'
                );
            });

            const children = [];
            for (const c of rawChildren) {
                const visible = isSys || await c.canSee(c, params).catch(() => false);
                if (!visible)
                    continue;
                const childOut = await buildNode(c);
                if (childOut)
                    children.push(childOut);
            }

            return {
                path: nodePath,
                id: node.id || '',
                label: node.DATA?.label || node.label || node.id || (isServer ? 'WORK' : ''),
                icon: node.DATA?.icon || (isServer ? '/logo.png' : (isRole ? 'icons:supervisor-account' : 'social:domain')),
                color: node.DATA?.color || '',
                type: node.type || '',
                isServer,
                isProject,
                isRole,
                canManage,
                canManageUsers,
                canManageDelegate,
                canCreateChild,
                createTargetPath,
                childKinds,
                user: directUser,
                users: directUsers,
                effectiveUser,
                delegate,
                delegations,
                children,
            };
        };

        const root = await buildNode(this);

        // Дерево доступных для выбора структур (текущий корневой проект + цепочка вверх до WORK, без чужих проектов)
        const buildSelectable = async () => {
            if (!globalThis.WORK)
                return null;
            let topProj = null;
            for (let cur = this; cur instanceof FS.$class; cur = cur.$parent) {
                await cur.init?.catch?.(() => {});
                if (cur.DATA?.isProject === true)
                    topProj = cur;
            }
            const collectStruct = async (node, restrictToChild = null) => {
                await node.init?.catch?.(() => {});
                const np = node.path || '/';
                const isSrv = node === globalThis.WORK || np === '/';
                const isR = node.DATA?.isRole === true;
                const isPr = !isSrv && !isR && node.DATA?.isProject === true;
                const eff = await node.effectiveOwner().catch(() => null);
                const kids = [];
                if (restrictToChild) {
                    const ch = await collectStruct(restrictToChild, null);
                    if (ch)
                        kids.push(ch);
                }
                else {
                    const raw = [];
                    if (isSrv) {
                        const topKids = (await node.items) || [];
                        for (const c of topKids) {
                            if (!(c instanceof FS.$class))
                                continue;
                            await c.init?.catch?.(() => {});
                            if (c.DATA?.isProject === true)
                                raw.push(c);
                            else if (!c.DATA?.usersContainer && !c.DATA?.modulesContainer && !c.DATA?.modelsContainer && !c.DATA?.isNodesContainer && !c.DATA?.isRegistry && !c.DATA?.isStructure) {
                                const sub = (await c.items) || [];
                                for (const sc of sub) {
                                    if (sc instanceof FS.$class) {
                                        await sc.init?.catch?.(() => {});
                                        if (sc.DATA?.isProject === true)
                                            raw.push(sc);
                                    }
                                }
                            }
                        }
                    }
                    else {
                        const sub = (await node.items) || [];
                        for (const c of sub) {
                            if (!(c instanceof FS.$class))
                                continue;
                            await c.init?.catch?.(() => {});
                            if (c.DATA?.isRole === true || c.DATA?.isProject === true)
                                raw.push(c);
                        }
                    }
                    raw.sort((a, b) => {
                        const ar = a.DATA?.isRole === true ? 0 : 1;
                        const br = b.DATA?.isRole === true ? 0 : 1;
                        if (ar !== br)
                            return ar - br;
                        return String(a.DATA?.label || a.label || a.id || '').localeCompare(String(b.DATA?.label || b.label || b.id || ''), 'ru');
                    });
                    for (const c of raw) {
                        const visible = isSys || await c.canSee(c, params).catch(() => false);
                        if (!visible)
                            continue;
                        const ch = await collectStruct(c, null);
                        if (ch)
                            kids.push(ch);
                    }
                }
                return {
                    path: np,
                    id: node.id || '',
                    label: node.DATA?.label || node.label || node.id || (isSrv ? 'WORK' : ''),
                    icon: node.DATA?.icon || (isSrv ? '/logo.png' : (isR ? 'icons:supervisor-account' : 'social:domain')),
                    color: node.DATA?.color || '',
                    isServer: isSrv,
                    isProject: isPr,
                    isRole: isR,
                    effectiveUser: eff,
                    children: kids,
                };
            };
            if (this === globalThis.WORK || !topProj)
                return collectStruct(globalThis.WORK, null);
            return collectStruct(globalThis.WORK, topProj);
        };
        const selectableStructures = await buildSelectable().catch(() => null);
        const allUsers = [];
        try {
            const usersRoot = await globalThis.WORK?.$users;
            const uItems = usersRoot ? ((await usersRoot.items) || []) : [];
            for (const u of uItems) {
                if (!u || !u.id || u.id[0] === '$')
                    continue;
                await u.init?.catch?.(() => {});
                if (u.DATA?.disabled === true || u.DATA?.enabled === false || u.DATA?.blocked === true)
                    continue;
                allUsers.push({
                    id: u.id,
                    label: u.DATA?.label || u.label || u.id,
                    email: u.DATA?.email || '',
                    icon: u.DATA?.icon || '',
                });
            }
            allUsers.sort((a, b) => String(a.label).localeCompare(String(b.label), 'ru'));
        }
        catch { /* ignore */ }
        return { root, selectableStructures, allUsers };
    },

    /**
     * Полное дерево структуры класса для единой вкладки «Система → Структура» (`form/system/structure`):
     * включает все дочерние классы узла по правилам вложенности, выбор BOSS для всех `$structure`,
     * настройки доступа (`LINKS` и доступ ролей) для классов и плагинов и допустимые типы для кнопки `+`.
     */
    async is_real_boss(params = {}) {
        const { assertRealBoss } = await import('./archive.js');
        return assertRealBoss(this, params).then(() => true).catch(() => false);
    },

    async structure_tree(params = {}) {
        await this.init;
        await this.assertAccess?.(params, FS.$class.ACCESS_LEVEL.READ);
        const isSys = this._isSysSession(params);
        const isWorkBoss = isSys || await this._isWorkBoss(params).catch(() => false);
        const rootRoles = await this.roles(params).catch(() => []);
        const isRootBoss = isSys || isWorkBoss || rootRoles.includes('BOSS');
        const seen = new Set();
        const typeMetaCache = new Map();
        const lazyNodePath = typeof params.nodePath === 'string' ? params.nodePath.trim() : '';
        const metaOnly = params.metaOnly === true || params.metaOnly === '1' || params.metaOnly === 'true';
        let batchPaths = null;
        if (params.nodePaths) {
            if (Array.isArray(params.nodePaths))
                batchPaths = params.nodePaths.map(p => String(p || '').trim()).filter(Boolean);
            else if (typeof params.nodePaths === 'string') {
                const raw = params.nodePaths.trim();
                try {
                    const parsed = raw.startsWith('[') ? JSON.parse(raw) : raw.split(',');
                    if (Array.isArray(parsed))
                        batchPaths = parsed.map(p => String(p || '').trim()).filter(Boolean);
                }
                catch {
                    batchPaths = raw.split(',').map(p => p.trim()).filter(Boolean);
                }
            }
        }
        const maxDepth = Number.isFinite(Number(params.depth))
            ? Math.max(0, Math.min(12, Math.trunc(Number(params.depth))))
            : (lazyNodePath ? 1 : (metaOnly ? 0 : 2));

        const { canCreateOnNode } = await import('./create-helpers.js');

        const getTypeMeta = async (typeId) => {
            if (!typeId)
                return {};
            if (typeMetaCache.has(typeId))
                return typeMetaCache.get(typeId);
            const tf = await globalThis.WORK?.$folder?.find_item?.(typeId, item => item.id?.[0] === '$').catch(() => null);
            await tf?.init?.catch?.(() => {});
            const td = tf?.DATA || {};
            const info = {
                type: typeId,
                label: td.label || typeId,
                icon: td.icon || 'odant:class',
                abstract: td.abstract === true,
                isProject: td.isProject === true,
                isRole: td.isRole === true,
                isStructure: td.isStructure === true || td.isProject === true || td.isRole === true,
                isPlugin: td.category !== undefined || td.mcp === true || td.isModule === true,
            };
            typeMetaCache.set(typeId, info);
            return info;
        };

        const isExcludedRootBranch = (c) => Boolean(
            c.DATA?.modulesContainer
            || c.DATA?.modelsContainer
            || c.DATA?.isNodesContainer
            || c.DATA?.isRegistry
            || c.DATA?.isNodeRoot
            || c.DATA?.isMountedRemote
        );

        const listVisibleClassChildren = async (node, isSrvNode) => {
            const rawChildren = [];
            const kids = (await node.items) || [];
            for (const c of kids) {
                if (!(c instanceof FS.$class) || c instanceof FS.$handler)
                    continue;
                if (!c.id || c.id[0] === '$' || c.id[0] === '#' || c.id[0] === '.')
                    continue;
                await c.init?.catch?.(() => {});
                if (c.DATA?.usersContainer && !isSrvNode)
                    continue;
                // В «Структуре» контейнер пользователей показывает плагины и классы; сами `$user` — в своей вкладке.
                if (node.DATA?.usersContainer === true && c.DATA?.isUser === true && c.DATA?.usersContainer !== true)
                    continue;
                if (isSrvNode && isExcludedRootBranch(c))
                    continue;
                if (c.DATA?.isNodeRoot || c.DATA?.isMountedRemote)
                    continue;
                const visible = isSys || await c.canSee(c, params).catch(() => false);
                if (!visible)
                    continue;
                rawChildren.push(c);
            }

            const sortRank = (c) => structureItemRank(c);
            rawChildren.sort((a, b) => {
                const ra = sortRank(a);
                const rb = sortRank(b);
                if (ra !== rb)
                    return ra - rb;
                return String(a.DATA?.label || a.label || a.id || '').localeCompare(
                    String(b.DATA?.label || b.label || b.id || ''),
                    'ru'
                );
            });
            return rawChildren;
        };

        const buildNode = async (node, depth = 0, limitDepth = maxDepth) => {
            if (!node || depth > 12)
                return null;
            await node.init?.catch?.(() => {});
            const nodePath = node.path || '/';
            if (seen.has(nodePath))
                return null;
            seen.add(nodePath);

            const isServer = node === globalThis.WORK || nodePath === '/';
            const isRole = node.DATA?.isRole === true;
            const isProject = !isServer && !isRole && node.DATA?.isProject === true;
            const isStructure = Boolean(isServer || isRole || isProject || node.DATA?.isStructure === true);
            const isContainer = Boolean(node.DATA?.container === true || node.DATA?.modulesContainer === true || node.DATA?.usersContainer === true);
            const isPlugin = Boolean(!isStructure && !isContainer && (node.DATA?.category !== undefined || node.DATA?.mcp === true || node.DATA?.isModule === true));
            const isAccessTarget = Boolean(!isStructure && !node.DATA?.usersContainer && !node.DATA?.container);
            const disabled = Boolean(node.DATA?.disabled === true || node.DATA?.enabled === false);

            const nodeRoles = await node.roles(params).catch(() => []);
            const isNodeBoss = isSys || isWorkBoss || nodeRoles.includes('BOSS');
            const canManage = isStructure ? await node.canManageUser(params).catch(() => false) : false;
            const canManageDelegate = isStructure ? await node.canManageDelegate(params).catch(() => false) : false;
            const canCreatePerm = isSys || await canCreateOnNode(node, params).catch(() => false);
            const canToggleEnabled = Boolean(!isStructure && !isContainer && node.DATA?.allowDisable !== false && node.DATA?.allowCheck !== false && isNodeBoss && typeof node.set_disabled === 'function');

            let directUser = null;
            let directUsers = [];
            let effectiveUser = null;
            let delegate = null;
            let delegations = [];
            if (isStructure) {
                directUser = WORKPLACES.normalizeStructureBoss(node.DATA?.['#security'], { isRole });
                directUsers = WORKPLACES.normalizeStructureUsers(node.DATA?.['#security'], { isRole: true });
                effectiveUser = await node.effectiveOwner().catch(() => null);
                delegations = typeof node._delegationsSync === 'function' ? node._delegationsSync() : [];
                delegate = typeof node._primaryDelegateSync === 'function' ? node._primaryDelegateSync() : null;
            }

            const childKinds = [];
            if (canCreatePerm && typeof node.allowed_child_types !== 'undefined') {
                const allowed = await Promise.resolve(node.allowed_child_types).catch(() => []) || [];
                for (const t of allowed) {
                    const meta = await getTypeMeta(t);
                    if (meta.abstract)
                        continue;
                    childKinds.push({
                        type: t,
                        label: meta.isProject ? (isServer ? 'Проект' : 'Подпроект')
                            : (meta.isRole ? (isRole ? 'Подроль' : 'Роль') : meta.label),
                        icon: meta.icon,
                        requireHuman: meta.isProject,
                        isStructure: meta.isStructure,
                        isPlugin: meta.isPlugin,
                    });
                }
                childKinds.sort((a, b) => {
                    const ra = a.isStructure ? 0 : (a.isPlugin ? 1 : 2);
                    const rb = b.isStructure ? 0 : (b.isPlugin ? 1 : 2);
                    if (ra !== rb)
                        return ra - rb;
                    return String(a.label).localeCompare(String(b.label), 'ru');
                });
            }

            const skipChildren = Boolean(metaOnly || (batchPaths && batchPaths.length > 0));
            const rawChildren = skipChildren ? [] : await listVisibleClassChildren(node, isServer);
            const children = [];
            const expandDeep = !skipChildren && depth < limitDepth;
            if (expandDeep) {
                for (const c of rawChildren) {
                    const childOut = await buildNode(c, depth + 1, limitDepth);
                    if (childOut)
                        children.push(childOut);
                }
            }

            return {
                path: nodePath,
                id: node.id || '',
                label: node.DATA?.label || node.label || node.id || (isServer ? 'WORK' : ''),
                icon: node.DATA?.icon || (isServer ? '/logo.png' : (isRole ? 'icons:supervisor-account' : (isStructure ? 'social:domain' : 'odant:class'))),
                color: node.DATA?.color || '',
                type: node.type || '',
                isServer,
                isProject,
                isRole,
                isStructure,
                isContainer,
                isPlugin,
                isAccessTarget,
                structureRank: structureItemRank(node),
                disabled,
                canManage,
                canManageDelegate,
                canToggleEnabled,
                canCreateChild: Boolean(canCreatePerm && childKinds.length > 0),
                createTargetPath: nodePath,
                childKinds,
                user: directUser,
                users: directUsers,
                effectiveUser,
                delegate,
                delegations,
                hasChildren: rawChildren.length > 0,
                childrenLoaded: expandDeep,
                children,
            };
        };

        if (batchPaths && batchPaths.length) {
            const meta = {};
            for (const p of batchPaths.slice(0, 200)) {
                let target = p === '/' ? globalThis.WORK : await globalThis.WORK?.get_item?.(p).catch(() => null);
                if (Array.isArray(target))
                    target = target.at(-1);
                if (!target || !(target instanceof FS.$class))
                    continue;
                const canRead = isSys || await target.canSee?.(target, params).catch(() => false);
                if (!canRead)
                    continue;
                seen.delete(target.path || p);
                const built = await buildNode(target, 0, 0);
                if (built) {
                    meta[built.path || p] = built;
                    if (p && built.path && p !== built.path)
                        meta[p] = built;
                }
            }
            return { meta };
        }

        if (lazyNodePath) {
            let subNode = lazyNodePath === '/' ? globalThis.WORK : await globalThis.WORK?.get_item?.(lazyNodePath).catch(() => null);
            if (Array.isArray(subNode))
                subNode = subNode.at(-1);
            if (!subNode || !(subNode instanceof FS.$class))
                return { root: null, children: [] };
            await subNode.assertAccess?.(params, FS.$class.ACCESS_LEVEL.READ);
            const built = await buildNode(subNode, 0, 1);
            return { root: built, children: built?.children || [] };
        }

        const root = await buildNode(this, 0, maxDepth);

        // Роли текущего проекта (для настройки доступа к классам/плагинам со стороны владельца)
        const rolesInScope = [];
        const collectRoles = async (ownerNode, depth = 0) => {
            if (!ownerNode || depth > 8)
                return;
            const sub = (await ownerNode.items) || [];
            for (const c of sub) {
                if (!(c instanceof FS.$class) || c instanceof FS.$handler)
                    continue;
                await c.init?.catch?.(() => {});
                if (c.DATA?.isRole === true) {
                    const sec = WORKPLACES.normalizeSecurity(c.DATA?.['#security']);
                    const chain = await LINKS.roleLinksChain(c).catch(() => []);
                    const effLinks = WORKPLACES.effectiveLinksForChain(chain);
                    const canM = await c.canManageUser(params).catch(() => false);
                    rolesInScope.push({
                        path: c.path || '',
                        label: c.DATA?.label || c.label || c.id || '',
                        icon: c.DATA?.icon || 'icons:supervisor-account',
                        color: c.DATA?.color || '',
                        depth,
                        ownLinks: sec.links || [],
                        effectiveLinks: effLinks || [],
                        canManage: canM,
                    });
                    await collectRoles(c, depth + 1);
                }
            }
        };
        let roleScopeRoot = null;
        for (let cur = this; cur instanceof FS.$class; cur = cur.$parent) {
            await cur.init?.catch?.(() => {});
            if (cur.DATA?.isProject === true) {
                roleScopeRoot = cur;
                break;
            }
        }
        if (!roleScopeRoot && this === globalThis.WORK)
            roleScopeRoot = this;
        if (roleScopeRoot && !this.DATA?.isRole)
            await collectRoles(roleScopeRoot, 0);

        const roleAccess = (this.DATA?.isRole === true || this.DATA?.usersContainer === true)
            ? await this.role_access_info(params).catch(() => null)
            : null;

        let staffAux = { selectableStructures: null, allUsers: [] };
        if (metaOnly) {
            // Быстрый режим для UI на <item-tree>: список пользователей из корневого контейнера без обхода всех проектов
            try {
                const usersRoot = await globalThis.WORK?.$users;
                const uKids = usersRoot ? ((await usersRoot.items) || []) : [];
                const allUsers = [];
                for (const u of uKids) {
                    if (!u || !u.id || u.id[0] === '$')
                        continue;
                    await u.init?.catch?.(() => {});
                    if (u.DATA?.disabled === true || u.DATA?.enabled === false || u.DATA?.blocked === true)
                        continue;
                    allUsers.push({
                        id: u.id,
                        path: u.path || '',
                        label: u.DATA?.label || u.label || u.id,
                        email: u.DATA?.email || '',
                        icon: u.DATA?.icon || '',
                    });
                }
                allUsers.sort((a, b) => String(a.label).localeCompare(String(b.label), 'ru'));
                staffAux = { selectableStructures: null, allUsers };
            }
            catch { /* ignore */ }
        }
        else if (root?.isStructure || roleScopeRoot) {
            staffAux = await this.staff_tree(params).catch(() => ({ selectableStructures: null, allUsers: [] }));
        }

        let canInstallPlugin = false;
        let systemModules = [];
        if (isRootBoss && !this.DATA?.isRole && (this.DATA?.isProject === true || this === globalThis.WORK || this.DATA?.modulesContainer === true)) {
            const staffCtx = typeof this.agent_staff_context === 'function'
                ? await this.agent_staff_context(params).catch(() => null)
                : null;
            if (Array.isArray(staffCtx?.systemModules) && staffCtx.systemModules.length) {
                canInstallPlugin = true;
                systemModules = staffCtx.systemModules;
            }
        }

        return {
            root,
            selectableStructures: staffAux.selectableStructures || null,
            allUsers: staffAux.allUsers || [],
            rolesInScope,
            roleAccess,
            canInstallPlugin,
            systemModules,
        };
    },

    /** Базовый контейнер рабочей точки (проект или `/USERS`) для корней `link_tree` без обёрток контейнера. */
    async _linkBasePath() {
        for (let cur = this; cur instanceof FS.$class; cur = cur.$parent) {
            if (cur !== this)
                await cur.init?.catch?.(() => {});
            const d = cur.DATA || {};
            if (d.usersContainer === true || d.isProject === true || d.db === true) {
                const p = String(cur.path || '').replace(/\/+$/, '');
                return p && p !== '/' ? p : '';
            }
        }
        return '';
    },

    /** Собрать цепочки ссылок от корней типов (включая модули и всё дочернее поддерево прилинкованного класса, с учётом переопределений RWCD и `none`). */
    async _linkTrie(eff, basePath = null) {
        const rank = WORKPLACES.ACCESS_RANK;
        const base = String(basePath ?? await this._linkBasePath() ?? '').replace(/\/+$/, '');
        const baseSegs = base ? base.split('/').filter(Boolean) : [];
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
            let isDirectModuleTarget = false;
            const idSegs = id.split('/').filter(Boolean);
            const modIdx = idSegs.lastIndexOf('PLUGINS') >= 0 ? idSegs.lastIndexOf('PLUGINS') : idSegs.lastIndexOf('MODULES');
            if (modIdx >= 0 && modIdx < idSegs.length - 1) {
                const baseModPrefix = '/' + idSegs.slice(0, modIdx + 1).join('/');
                const tailSegs = idSegs.slice(modIdx + 1);
                for (let k = 1; k <= Math.min(2, tailSegs.length); k++) {
                    const candPath = baseModPrefix + '/' + tailSegs.slice(0, k).join('/');
                    let candItem = await globalThis.WORK?.get_item(candPath).catch(() => null);
                    if (Array.isArray(candItem))
                        candItem = candItem.at(-1);
                    if (candItem && isModuleType(candItem.type)) {
                        if (typeof candItem.isModuleBlocked === 'function' && await candItem.isModuleBlocked()) {
                            modPrefix = '__BLOCKED__';
                            break;
                        }
                        resolvedItems.set(candPath, candItem);
                        modPrefix = candPath;
                        restPath = tailSegs.slice(k).join('/');
                        if (!restPath)
                            isDirectModuleTarget = true;
                        break;
                    }
                }
            }
            else if (idSegs.length >= 3) {
                // Плоские плагины внутри проекта (/PROJECTS/<proj>/<plugin>/...): корень ссылки — сам плагин
                let acc = '';
                for (let i = 0; i < idSegs.length; i++) {
                    acc += '/' + idSegs[i];
                    let candItem = await globalThis.WORK?.get_item(acc).catch(() => null);
                    if (Array.isArray(candItem))
                        candItem = candItem.at(-1);
                    if (candItem && isModuleType(candItem.type)) {
                        if (typeof candItem.isModuleBlocked === 'function' && await candItem.isModuleBlocked()) {
                            modPrefix = '__BLOCKED__';
                            break;
                        }
                        resolvedItems.set(acc, candItem);
                        modPrefix = acc;
                        restPath = idSegs.slice(i + 1).join('/');
                        if (!restPath)
                            isDirectModuleTarget = true;
                        break;
                    }
                }
            }
            if (modPrefix === '__BLOCKED__')
                continue;
            if (isDirectModuleTarget) {
                let n = byPath.get(id);
                if (!n) {
                    n = { path: id, label: id.split('/').pop(), icon: '', color: '', type: '', access: e.access, via: [...(e.via || [])], objectCount: 0, children: [] };
                    byPath.set(id, n);
                    roots.push(n);
                }
                else if ((rank[e.access] || 0) >= (rank[n.access] || 0)) {
                    n.access = e.access;
                    n.via = [...new Set([...(n.via || []), ...(e.via || [])])];
                }
                targetPaths.push([id, e]);
                continue;
            }
            let segs = modPrefix ? restPath.split('/').filter(Boolean) : idSegs;
            let prefix = modPrefix || '', parent = null;
            if (!modPrefix && baseSegs.length && idSegs.length > baseSegs.length
                && baseSegs.every((s, i) => idSegs[i] === s)) {
                segs = idSegs.slice(baseSegs.length);
                prefix = base;
            }
            if (!segs.length)
                continue;
            segs.forEach((seg, i) => {
                prefix += '/' + seg;
                let n = byPath.get(prefix);
                if (!n) {
                    n = { path: prefix, label: seg, icon: '', color: '', type: '', access: 'read', via: [], objectCount: 0, children: [] };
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
                kids = ((await parentItem.items) || []).filter(c => c instanceof FS.$class && !LINKS.NO_LINK_TYPES.has(c.type) && !c.DATA?.isStructure);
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
                        color: '',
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
                    if (meta.color)
                        n.color = meta.color;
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

    /** Проверить требуемый уровень доступа RWCD к данным класса ('read'|'write'|'create'|'delete'). */
    async _assertDataAccess(requiredLevel = 'write', params = {}) {
        if (params.session?.$user === globalThis.WORK)
            return globalThis.WORK?.id || 'system';
        const uid = this.constructor.resolveUid(params);
        if (DEV_MODE && !params?.session?.twinRoleOnly)
            return uid || globalThis.WORK?.id || 'dev';
        if (!params?.session?.twinRoleOnly && (!uid || !(await this.canSee(this, params))))
            throw new Error(ACCESS_DENIED);
        const level = await this.data_access(params);
        if (!WORKPLACES.hasAccess(level, requiredLevel))
            throw new Error(ACCESS_DENIED);
        return uid || 'agent';
    },

    /** Право писать объекты точки (уровень W и выше). */
    async _assertDataWrite(params = {}) {
        return this._assertDataAccess('write', params);
    },

    _secretPath(filename) {
        if (!this.meta_folder || !filename)
            return null;
        return this.meta_folder.dir + '/#system/' + filename;
    },

    _fallbackSecretPath(filename) {
        if (!this.meta_folder || !filename)
            return null;
        return this.meta_folder.dir + '/#secret/' + filename;
    },

    /** Прочитать закрытый слой составного class.js (`<meta>/#system/class.js`, с мягким fallback на `#secret/class.js`). */
    async _loadSystemClassData() {
        for (const p of [this._secretPath('class.js'), this._fallbackSecretPath('class.js')]) {
            if (!p || !fs.existsSync(p))
                continue;
            try {
                const raw = fs.readFileSync(p, { encoding: 'utf-8' });
                if (!raw || !raw.trim())
                    continue;
                let obj = null;
                const stripped = raw.trim().replace(/^export\s+default\s+/i, '').replace(/;\s*$/, '');
                try {
                    obj = JSON.parse(stripped);
                }
                catch {
                    if (typeof this.constructor?.importScript === 'function')
                        obj = await this.constructor.importScript(raw, (this.path || '') + '/#system/class.js');
                }
                if (obj && typeof obj === 'object' && !Array.isArray(obj))
                    return obj;
            }
            catch (e) {
                console.warn('[WORK] _loadSystemClassData:', e.message);
            }
        }
        return {};
    },

    /** Прочитать журнал замещений `<meta>/#system/delegations.json`. */
    async _loadDelegateRecords(security = null) {
        const file = this._secretPath('delegations.json');
        if (file && fs.existsSync(file)) {
            try {
                const raw = fs.readFileSync(file, 'utf-8');
                const parsed = raw && raw.trim() ? JSON.parse(raw) : [];
                return WORKPLACES.normalizeDelegationRecords(parsed);
            }
            catch (e) {
                console.warn('[WORK] delegations.json:', e.message);
            }
        }
        return [];
    },

    /** Сохранить журнал замещений в `<meta>/#system/delegations.json` (единый источник истины). */
    async _saveDelegateRecords(records, params = {}) {
        const list = WORKPLACES.normalizeDelegationRecords(records);
        const post = JSON.stringify(list, null, 2) + '\n';
        let saved = false;
        if (this.meta_folder && typeof this.meta_folder._get_next_item === 'function') {
            const sysFolder = await this.meta_folder._get_next_item('#system', FS.$folder);
            if (sysFolder && typeof sysFolder.save_file === 'function') {
                await sysFolder.save_file({
                    ...params,
                    session: undefined,
                    sender: params?.session?.uid || params?.sender,
                    ignore_save_logs: true,
                    filename: 'delegations.json',
                    post,
                });
                saved = true;
            }
        }
        if (!saved) {
            const dst = this._secretPath('delegations.json');
            if (!dst)
                throw new Error('Нет закрытого слоя #system для журнала замещений');
            fs.mkdirSync(dst.replace(/[\\/][^\\/]+$/, ''), { recursive: true });
            fs.writeFileSync(dst, post, 'utf-8');
        }
        bumpSecurityCacheEpoch();
        if (this.DATA)
            this.DATA['#delegates'] = list;
        this.meta_folder?.reset?.();
        return list;
    },

    /** Подмешать закрытый слой `#system/class.js` (`#security`, локальный `publicUrl`) и журнал замещений в серверный `DATA`. */
    async _mergeSystemClassData(target) {
        if (!target || typeof target !== 'object')
            return target;
        const sysData = await this._loadSystemClassData();
        if (sysData && typeof sysData === 'object') {
            if (sysData['#security'] && typeof sysData['#security'] === 'object')
                target['#security'] = { ...sysData['#security'] };
            if (!target.publicUrl && typeof sysData.publicUrl === 'string' && sysData.publicUrl.trim())
                target.publicUrl = sysData.publicUrl.trim();
        }
        target['#delegates'] = await this._loadDelegateRecords();
        return target;
    },

    /** Сохранить патч в закрытый слой составного class.js (`<meta>/#system/class.js`). */
    async _saveSystemClassPatch(patch = {}, params = {}) {
        if (!patch || typeof patch !== 'object')
            return false;
        const prev = await this._loadSystemClassData().catch(() => ({}));
        const next = { ...(prev && typeof prev === 'object' ? prev : {}) };
        for (const [k, v] of Object.entries(patch)) {
            if (v === undefined)
                delete next[k];
            else
                next[k] = v;
        }
        const post = `export default ${JSON.stringify(next, null, 2)};\n`;
        if (this.meta_folder && typeof this.meta_folder._get_next_item === 'function') {
            const sysFolder = await this.meta_folder._get_next_item('#system', FS.$folder);
            if (sysFolder && typeof sysFolder.save_file === 'function') {
                await sysFolder.save_file({
                    ...params,
                    session: undefined,
                    sender: params?.session?.uid || params?.sender,
                    ignore_save_logs: true,
                    filename: 'class.js',
                    post,
                });
                bumpSecurityCacheEpoch();
                return true;
            }
        }
        const dst = this._secretPath('class.js');
        if (dst) {
            fs.mkdirSync(dst.replace(/[\\/][^\\/]+$/, ''), { recursive: true });
            fs.writeFileSync(dst, post, 'utf-8');
            bumpSecurityCacheEpoch();
            return true;
        }
        return false;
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
        return roles.some(r => {
            const roleObj = declared[r] || (r === 'USER' ? { id: 'USER', label: 'Пользователь роли', principals: ['user', 'node'] } : null);
            return POLICY.canRead(roleObj, area, opts);
        });
    },

    /** Видимость элемента (чтение). */
    async canSee(item, params = {}) {
        const twinRoleOnly = Boolean(params?.session?.twinRoleOnly);
        if (DEV_MODE && !twinRoleOnly) return true;
        if (twinRoleOnly) {
            if (!item || typeof item !== 'object') return false;
            if (this._isSystemItem(item)) return true;
            if (this.areaOf(item).kind === POLICY.AREA.SECRET) return false;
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
        if (await LINKS.grants(this, item, params))
            return true;
        if (await LINKS.isStructureAncestor(this, item, params))
            return true;
        const roles = await this.roles(params);
        const isModNode = isModuleType(this.type)
            || isModuleType(item?.type)
            || this.DATA?.modulesContainer === true
            || item?.DATA?.modulesContainer === true
            || (this.type === '$domain' && (this.id === 'PLUGINS' || this.id === 'MODULES'))
            || (item?.type === '$domain' && (item?.id === 'PLUGINS' || item?.id === 'MODULES'));
        if (isModNode && !roles.includes(this.constructor.ROLES.BOSS) && !(uid && (await this.allBosses).some(u => u?.id === uid))) {
            const directAccess = this === item && this.hasAssignments() && this._readableByRoles(item, roles, uid);
            if (!directAccess)
                return false;
        }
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
            const rel = [params.folder, params.filename].filter(Boolean).join('/');
            const target = rel && item.path ? item.path.replace(/\/+$/, '') + '/' + rel : item.path;
            const protectedTarget = POLICY.isSystemMetaPath(target, this.path)
                || POLICY.isExecutablePath(target, this.path)
                || POLICY.isAgentControlPath(target, this.path);
            if (protectedTarget) return false;
            if (roles.includes('USER') && this.DATA?.isRole === true && this.areaOf(item).kind === POLICY.AREA.FILES)
                return true;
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
        if ((!params.role || params.role === this.constructor.ROLES.BOSS)
            && globalThis.WORK && await this._isWorkBoss(params))
            return true;
        if (this._isSystemItem(item))
            return false;
        const roles = await this.roles(params);
        const role = params.role || roles[0] || '';
        if (!role || !roles.includes(role)) {
            if (protectedTarget)
                return false;
            return LINKS.grantsWrite(this, params);
        }
        const declared = this._declaredRolesSync();
        const roleObj = declared[role] || (role === 'USER' ? { id: 'USER', label: 'Пользователь роли', principals: ['user', 'node'] } : null);
        const isRoleNode = this.DATA?.isRole === true;
        const roleAiEditable = isRoleNode && role === 'USER' && POLICY.isRoleEditableAiPath(target, this.path);
        // Создание дочерней роли внутри $role (item === this) разрешено BOSS роли и вышестоящему BOSS
        const roleCreateChild = isRoleNode && role === 'USER' && item === this && !rel;
        if (role !== this.constructor.ROLES.BOSS && protectedTarget && !roleAiEditable && !roleCreateChild)
            return false;
        const local = role === 'USER'
            ? isRoleNode && roles.includes('USER')
            : WORKPLACES.matchesUserList(this._roleIds(role, declared), uid);
        const targetArea = rel && item.path === this.meta_folder?.path
            ? POLICY.areaOfPath(target, this.path, Object.keys(declared))
            : this.areaOf(item);
        if (roleCreateChild)
            return true;
        if (POLICY.canWrite(roleObj, targetArea, {
            local,
            executable: protectedTarget,
            roleAiEditable,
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

    /** Сводка ролевого контекста пользователя (BOSS корня, BOSS проекта, назначение на `$role`). */
    async _roleSummary(params = {}) {
        if (this._isSysSession(params)) {
            return { hasInternal: true, hasExternal: false, isWorkBoss: true, isUnitBoss: true, hasAnyRole: true };
        }
        const uid = this.constructor.resolveUid(params);
        if (!uid) {
            return { hasInternal: false, hasExternal: false, isWorkBoss: false, isUnitBoss: false, hasAnyRole: false };
        }
        let hasInternal = false;
        let isWorkBoss = false;
        let isUnitBoss = false;
        let hasAnyRole = false;

        const inspectNode = async (node, isRoot = false) => {
            const r = await Promise.resolve(node?.roles?.(params)).catch(() => []) || [];
            if (!r.length)
                return;
            hasAnyRole = true;
            hasInternal = true;
            if (r.includes(this.constructor.ROLES.BOSS)) {
                if (isRoot)
                    isWorkBoss = true;
                else
                    isUnitBoss = true;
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
            if (isUnitBoss && hasInternal)
                break;
            if (depth >= 8)
                continue;
            const sub = await Promise.resolve(node.items).catch(() => []) || [];
            for (const s of sub) {
                if (!s || s.id?.[0] === '$')
                    continue;
                if (s.meta_folder && typeof s.init?.then === 'function')
                    await s.init.catch(() => {});
                if (s.type === '$structure' || s.DATA?.isStructure || s.DATA?.isRole || s.DATA?.isProject)
                    stack.push({ node: s, depth: depth + 1 });
            }
        }
        return { hasInternal, hasExternal: false, isWorkBoss, isUnitBoss, hasAnyRole };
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
        return Boolean(uid);
    },

    /**
     * Сводка ролевого контекста текущего пользователя (для UI профиля, Консультанта и explorer).
     * Пользователь без назначений (`isUnassigned`) работает в собственном личном кабинете `/USERS/<uid>`.
     */
    async my_scope(params = {}) {
        const uid = this.constructor.resolveUid(params);
        const sum = await this._roleSummary(params);
        const isUnassigned = Boolean(uid && !sum.hasAnyRole && !sum.isWorkBoss);
        return {
            uid: uid || '',
            ...sum,
            isUnassigned,
        };
    },

    _hasRootBossOnlyAncestor(node) {
        for (let cur = node; cur && cur instanceof FS.$folder; cur = cur.$parent) {
            if (cur.DATA?.rootBossOnly === true && (!cur.$parent || !cur.$parent.$parent))
                return true;
        }
        return false;
    },

    async _hasAccessibleChild(node, params, depth = 0, visited = new Set(), skipSelfVisited = false) {
        if (!node || depth > 12)
            return false;
        const nodeKey = node.path || node.real_dir || node.id || '';
        if (!skipSelfVisited && nodeKey && visited.has(nodeKey))
            return false;
        if (nodeKey)
            visited.add(nodeKey);
        const items = await Promise.resolve(node.items).catch(() => []);
        for (const i of items || []) {
            if (!i || i.isMetaFolder || i instanceof FS.$handler)
                continue;
            const id = String(i.id || '');
            if (!id || id[0] === '$' || id[0] === '#' || id[0] === '.')
                continue;
            if (i instanceof FS.$class) {
                if (await i.allowAccess(params, visited, depth + 1))
                    return true;
            }
            else if (!(i instanceof FS.$file) && depth < 2 && await this._hasAccessibleChild(i, params, depth + 1, visited)) {
                return true;
            }
        }
        return false;
    },

    async allowAccess(params, _visited = null, _depth = 0) {
        const isSysSession = this._isSysSession(params);
        await this.init;
        if (this.DATA?.usersContainer === true) {
            return this._canAccessUsersContainer(params);
        }
        if (_depth > 16)
            return false;
        const reqCache = getReqSecCache(params);
        const cacheKey = this.path || this.real_dir || this.id || '';
        if (reqCache && cacheKey && reqCache.allowAccess.has(cacheKey))
            return reqCache.allowAccess.get(cacheKey);
        const visited = _visited || new Set();
        if (cacheKey && visited.has(cacheKey))
            return false;
        if (cacheKey)
            visited.add(cacheKey);
        const remember = (val) => {
            if (reqCache && cacheKey && _depth === 0)
                reqCache.allowAccess.set(cacheKey, Boolean(val));
            return Boolean(val);
        };
        if (this._hasRootBossOnlyAncestor(this)) {
            if (isSysSession)
                return remember(true);
            if (params?.session?.principal?.kind === 'node')
                return remember(false);
            if (await this._isWorkBoss(params))
                return remember(true);
            // Корневой модуль может быть делегирован роли через LINKS
            return remember(await LINKS.grants(this, this, params));
        }
        if (this.DATA?.container === true && !this.hasAssignments()) {
            if (isSysSession)
                return remember(true);
            if (params?.session?.principal?.kind === 'node')
                return remember(false);
            const uid = this.constructor.resolveUid(params);
            if (uid && (await this.allBosses).some(u => u?.id === uid))
                return remember(true);
            return remember(await this._hasAccessibleChild(this, params, _depth, visited, true));
        }
        let result = await this.canSee(this, params);
        if (!result && _depth < 16) {
            const items = await Promise.resolve(this.items).catch(() => []);
            for (const i of items || []) {
                if (!i || i.isMetaFolder || i instanceof FS.$handler)
                    continue;
                const id = String(i.id || '');
                if (!id || id[0] === '$' || id[0] === '#' || id[0] === '.')
                    continue;
                if (i instanceof FS.$class && await i.allowAccess(params, visited, _depth + 1)) {
                    result = true;
                    break;
                }
            }
        }
        return remember(result);
    },

    /** Проверка BOSS на корневом WORK. */
    async _isWorkBoss(params = {}) {
        if (params?.session?.twinRoleOnly) return false;
        if (!globalThis.WORK) return false;
        const reqCache = getReqSecCache(params);
        if (reqCache && reqCache.isWorkBoss !== undefined)
            return reqCache.isWorkBoss;
        const res = await globalThis.WORK.roles?.(params).then(r => r.includes(this.constructor.ROLES.BOSS));
        if (reqCache)
            reqCache.isWorkBoss = Boolean(res);
        return Boolean(res);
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

    /** Прочитать секрет/конфиг из #system (fallback: прежний #secret). Требует BOSS. */
    async read_secret(params = {}) {
        await this.assertAccess(params, this.constructor.ACCESS_LEVEL.BOSS);
        const filename = params.filename;
        if (!filename)
            throw new Error('Не указано имя файла');
        if (!/^[\p{L}\p{N}_.-]+$/u.test(filename) || filename.includes('..'))
            throw new Error('Имя файла секрета: буквы, цифры, точка и дефис, без обхода каталогов');
        for (const p of [this._secretPath(filename), this._fallbackSecretPath(filename)]) {
            if (!p || !fs.existsSync(p))
                continue;
            try {
                const raw = fs.readFileSync(p, { encoding: 'utf-8' });
                if (filename.endsWith('.js')) {
                    const stripped = raw.trim().replace(/^export\s+default\s+/i, '').replace(/;\s*$/, '');
                    try {
                        return JSON.parse(stripped);
                    }
                    catch {
                        if (typeof this.constructor?.importScript === 'function')
                            return await this.constructor.importScript(raw) || {};
                        throw new Error('Не удалось разобрать ' + filename);
                    }
                }
                return JSON.parse(raw);
            }
            catch (e) {
                console.warn('[WORK] read_secret:', e.message);
            }
        }
        return {};
    },

    /** Сохранить секрет/конфиг в #system через save_file. Требует BOSS. */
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
        const secretFolder = await this.meta_folder._get_next_item('#system', FS.$folder);
        const body = (typeof params.post === 'object' && !Buffer.isBuffer(params.post) && !params.post?.path)
            ? (params.filename.endsWith('.js')
                ? `export default ${JSON.stringify(params.post, null, 2)};\n`
                : JSON.stringify(params.post, null, 2))
            : params.post;
        const saved = await secretFolder.save_file({ ...params, post: body });
        if (this.DATA?.isAi === true || this.DATA?.protocol !== undefined) {
            import('../../modules/agent/index.js')
                .then(m => m.invalidateAiAvailabilityCache?.({ clearRuntimeError: true }))
                .catch(() => {});
            globalThis.WORK?.constructor?.broadcastAiStatusChanged?.({ path: this.path, reason: 'secret_saved' });
        }
        return saved;
    },

    /** Прочитать одно секретное поле METADATA.STATIC (`isSecret`/`secret`) с fallback на старый файл. */
    async read_static_secret(params = {}) {
        const fieldId = String(params.field || params.id || '').trim();
        if (!fieldId)
            return '';
        const curData = (await this.import?.().catch(() => null)) || this.DATA || {};
        const list = Array.isArray(curData?.METADATA?.STATIC) ? curData.METADATA.STATIC : [];
        const f = list.find(x => x?.id === fieldId);
        if (!f) {
            const cls = await this.read_secret({ ...params, filename: 'class.js' }).catch(() => ({}));
            const val = cls && typeof cls === 'object' ? cls[fieldId] : '';
            return val == null ? '' : String(val);
        }
        const spec = resolveStaticSecretSpec(f);
        if (!spec)
            return '';
        const classSecrets = await this.read_secret({ ...params, filename: 'class.js' }).catch(() => ({}));
        const hasOwnKey = Boolean(classSecrets && typeof classSecrets === 'object' && Object.prototype.hasOwnProperty.call(classSecrets, spec.key));
        let rawVal = hasOwnKey ? classSecrets[spec.key] : '';
        if (!hasOwnKey && spec.fallback) {
            const fspec = spec.fallback;
            const oldSec = await this.read_secret({ ...params, filename: fspec.filename }).catch(() => ({}));
            if (oldSec && typeof oldSec === 'object') {
                const keys = [fspec.key, f.alias, 'value', 'token', 'apiKey', 'url', 'webhookUrl'];
                for (const k of keys) {
                    if (k && oldSec[k] != null && String(oldSec[k]).trim() !== '') {
                        rawVal = oldSec[k];
                        break;
                    }
                }
            }
            else if (typeof oldSec === 'string' && oldSec) {
                rawVal = oldSec;
            }
        }
        if ((rawVal == null || rawVal === '') && !hasOwnKey) {
            const openVal = curData?.[f.id];
            if (openVal != null && String(openVal).trim() !== '' && !/^secret:/i.test(String(openVal).trim()))
                rawVal = openVal;
        }
        return rawVal == null ? '' : String(rawVal);
    },

    /** Прочитать значения секретных полей METADATA.STATIC для вкладки «Свойства» (только BOSS). */
    async static_secrets_get(params = {}) {
        await this.assertAccess(params, this.constructor.ACCESS_LEVEL.BOSS);
        const curData = (await this.import?.().catch(() => null)) || this.DATA || {};
        const list = Array.isArray(curData?.METADATA?.STATIC) ? curData.METADATA.STATIC : [];
        const values = {};
        const classSecrets = await this.read_secret({ ...params, filename: 'class.js' }).catch(() => ({}));
        const fileCache = new Map();
        for (const f of list) {
            const spec = resolveStaticSecretSpec(f);
            if (!spec)
                continue;
            const hasOwnKey = Boolean(classSecrets && typeof classSecrets === 'object' && Object.prototype.hasOwnProperty.call(classSecrets, spec.key));
            let rawVal = hasOwnKey ? classSecrets[spec.key] : '';
            // Значения, сохранённые до единого хранения STATIC-секретов в #system/class.js.
            if (!hasOwnKey && spec.fallback) {
                const fspec = spec.fallback;
                if (!fileCache.has(fspec.filename)) {
                    let data = {};
                    try { data = await this.read_secret({ ...params, filename: fspec.filename }) || {}; }
                    catch { data = {}; }
                    fileCache.set(fspec.filename, data);
                }
                const sec = fileCache.get(fspec.filename);
                if (sec && typeof sec === 'object') {
                    const keys = [fspec.key, f.alias, 'value', 'token', 'apiKey', 'url', 'webhookUrl'];
                    for (const k of keys) {
                        if (k && sec[k] != null && String(sec[k]).trim() !== '') {
                            rawVal = sec[k];
                            break;
                        }
                    }
                }
                else if (typeof sec === 'string') {
                    rawVal = sec;
                }
            }
            if ((rawVal == null || rawVal === '') && !hasOwnKey && typeof curData?.[f.id] === 'string' && !/^secret:/i.test(curData[f.id].trim())) {
                rawVal = curData[f.id];
            }
            if ((rawVal == null || rawVal === '') && typeof curData?.[f.id] === 'string' && /^secret:/i.test(curData[f.id].trim())) {
                const refSpec = parseStaticSecretSpec(curData[f.id].trim(), f.id);
                if (refSpec) {
                    if (!fileCache.has(refSpec.filename)) {
                        let refData = {};
                        try {
                            refData = await this.read_secret({ ...params, filename: refSpec.filename }) || {};
                        }
                        catch { refData = {}; }
                        fileCache.set(refSpec.filename, refData);
                    }
                    const refSec = fileCache.get(refSpec.filename);
                    rawVal = refSec && typeof refSec === 'object'
                        ? (refSec[refSpec.key] ?? refSec.value ?? refSec.apiKey ?? refSec.token ?? refSec.key ?? '')
                        : (typeof refSec === 'string' ? refSec : '');
                }
            }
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
        if (role === 'USER' && this.DATA?.isRole === true)
            return this._localRole('USER');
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
            const seen = new Set();
            const out = [];
            if (this.DATA?.isRole === true) {
                for (const u of await this._localRole('USER')) {
                    if (u?.id && !seen.has(u.id)) {
                        seen.add(u.id);
                        out.push(u);
                    }
                }
            }
            const declared = this._declaredRolesSync();
            const lists = await Promise.all(
                Object.keys(declared)
                    .filter(id => id !== this.constructor.ROLES.BOSS)
                    .map(id => this._localRole(id))
            );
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
