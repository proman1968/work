import * as fs from 'node:fs';
import path from 'node:path';
import { $class } from './class.js';
import { DEV_MODE } from '../host/config.js';
import { classSystemPath } from '../host/system-dir.js';

const LAST_SEEN_PERSIST_INTERVAL_MS = 30_000;
const _presenceCache = new Map(); // uid -> { ts, writtenAt }

/**
 * Отображаемое имя пользователя: реальное ФИО, если оно есть, иначе полный e-mail
 * (обрезок адреса до `@` не считается именем).
 */
export function userDisplayLabel(user) {
    const d = user?.DATA || {};
    if (d.usersContainer === true)
        return String(d.label || user?.name || '');
    const email = String(d.email || '').trim();
    const local = email.includes('@') ? email.slice(0, email.indexOf('@')) : '';
    const s = (v) => String(v || '').trim();
    const label = s(d.label);
    const name = s(d.name);
    const surname = s(d.surname);
    const patronymic = s(d.patronymic);
    const anonymous = (v) => {
        if (!v)
            return true;
        const low = v.toLowerCase();
        if (low === 'пользователь')
            return true;
        if (email && low === email.toLowerCase())
            return true;
        if (local && low === local.toLowerCase())
            return true;
        return false;
    };
    if (surname || patronymic) {
        if (label && !anonymous(label))
            return label;
        const fio = [surname, name, patronymic].filter(Boolean).join(' ').trim();
        return fio || email || label || name || String(user?.id || '');
    }
    if (!anonymous(label))
        return label;
    if (!anonymous(name))
        return name;
    return email || label || name || String(user?.id || user?.path || '');
}

function resolveUserMetaDir(userOrId) {
    if (userOrId && typeof userOrId === 'object') {
        if (userOrId.meta_folder?.real_dir)
            return userOrId.meta_folder.real_dir;
        if (userOrId.real_dir && userOrId.type)
            return path.join(userOrId.real_dir, userOrId.type);
    }
    const uid = typeof userOrId === 'string' ? userOrId.trim() : String(userOrId?.id || '').trim();
    const usersRel = String(globalThis.WORK?.DATA?.users || '').replace(/^\/+/, '');
    if (!uid || !usersRel || !globalThis.WORK?.real_dir)
        return '';
    const userDir = path.join(globalThis.WORK.real_dir, usersRel, uid);
    try {
        if (fs.existsSync(userDir)) {
            const meta = fs.readdirSync(userDir).find(f => f.startsWith('$'));
            if (meta)
                return path.join(userDir, meta);
        }
    }
    catch { /* ignore */ }
    return '';
}

function activeSessionsList() {
    return Object.values(globalThis.WORK?.constructor?.sessions || {});
}

export function recordUserLastSeen(userOrId, ts = Date.now(), { force = false } = {}) {
    const uid = typeof userOrId === 'string' ? userOrId.trim() : String(userOrId?.id || '').trim();
    if (!uid || !Number.isFinite(ts) || ts <= 0)
        return;
    const prev = _presenceCache.get(uid) || { ts: 0, writtenAt: 0 };
    const nextTs = Math.max(prev.ts || 0, Math.trunc(ts));
    const now = Date.now();
    const shouldWrite = force || (now - (prev.writtenAt || 0) >= LAST_SEEN_PERSIST_INTERVAL_MS);
    _presenceCache.set(uid, { ts: nextTs, writtenAt: shouldWrite ? now : (prev.writtenAt || 0) });
    if (!shouldWrite)
        return;
    const metaDir = resolveUserMetaDir(userOrId);
    const file = classSystemPath(metaDir, 'presence.json');
    if (!file)
        return;
    fs.promises.mkdir(path.dirname(file), { recursive: true })
        .then(() => fs.promises.writeFile(file, JSON.stringify({ lastSeen: nextTs }) + '\n', 'utf-8'))
        .catch(() => {});
}

export function getUserLastSeenSync(user) {
    const uid = String(user?.id || '').trim();
    if (!uid)
        return 0;
    let memMax = 0;
    for (const s of activeSessionsList()) {
        if (s?.uid !== uid)
            continue;
        if (Object.keys(s.sockets || {}).length > 0)
            memMax = Math.max(memMax, Date.now());
        else if (s.lastSeen)
            memMax = Math.max(memMax, Number(s.lastSeen) || 0);
    }
    const cached = _presenceCache.get(uid);
    if (cached)
        return Math.max(memMax, cached.ts || 0);
    let diskTs = 0;
    try {
        const metaDir = resolveUserMetaDir(user);
        const file = classSystemPath(metaDir, 'presence.json');
        if (file && fs.existsSync(file)) {
            const parsed = JSON.parse(fs.readFileSync(file, 'utf-8'));
            if (Number.isFinite(parsed?.lastSeen) && parsed.lastSeen > 0)
                diskTs = Math.trunc(parsed.lastSeen);
        }
    }
    catch { /* ignore */ }
    _presenceCache.set(uid, { ts: diskTs, writtenAt: diskTs ? Date.now() : 0 });
    return Math.max(memMax, diskTs);
}

export function countUserOnlineTabsSync(uid) {
    if (!uid)
        return 0;
    let tabs = 0;
    for (const s of activeSessionsList()) {
        if (s?.uid !== uid || !s.sockets)
            continue;
        for (const sock of Object.values(s.sockets)) {
            if (!sock?.ws || sock.ws.readyState === 1 || sock.ws.readyState === 0)
                tabs++;
        }
    }
    return tabs;
}

export class $user extends $class {
    /** Активна ли учётная запись пользователя (false = отключён супер-админом через disabled: true). */
    _ownUserEnabledSync() {
        return !this._ownClassDisabledSync();
    }

    get $public() {
        return {
            get label() {
                return userDisplayLabel(this);
            },
            get online() {
                if (this.DATA?.usersContainer === true)
                    return undefined;
                if (!this._ownUserEnabledSync())
                    return false;
                return countUserOnlineTabsSync(this.id) > 0;
            },
            get onlineTabs() {
                if (this.DATA?.usersContainer === true)
                    return undefined;
                if (!this._ownUserEnabledSync())
                    return 0;
                return countUserOnlineTabsSync(this.id);
            },
            get lastSeen() {
                if (this.DATA?.usersContainer === true)
                    return undefined;
                return getUserLastSeenSync(this);
            },
            get disabled() {
                return !this._ownUserEnabledSync();
            },
            get allowCheck() {
                return this.DATA?.usersContainer !== true;
            },
            get enabled() {
                return this._ownUserEnabledSync();
            },
            get usersContainer() {
                return this.DATA?.usersContainer === true ? true : undefined;
            },
            get isUser() {
                return this.DATA?.usersContainer === true ? undefined : true;
            },
            icon: {
                get() {
                    let icon = this.DATA?.icon;
                    const pngPath = `./USERS/${this.id}/$user/icon.png`;
                    if (!icon && fs.existsSync(pngPath))
                        icon = `/USERS//${this.id}/$user/icon.png`;
                    if (!icon) {
                        icon = this.label.split(' ');
                        while (icon.length > 2)
                            icon.pop();
                        icon = icon.map(s => s[0]);
                        icon = icon.join('');
                        icon = '@:' + icon.toUpperCase();
                    }
                    return icon || 'fontawesome:s-puzzle-piece';
                },
            },
        };
    }

    /** Быстрое включение/отключение пользователя супер-админом (BOSS корня WORK `/`). */
    async set_enabled(params = {}) {
        await globalThis.WORK.assertAccess(params, $class.ACCESS_LEVEL.BOSS);
        await this.init;
        if (this.DATA?.usersContainer === true)
            throw new Error('Нельзя отключить общий раздел пользователей');
        const nextDisabled = params.disabled !== undefined
            ? (params.disabled === true || params.disabled === 'true' || params.disabled === 1 || params.disabled === '1')
            : (params.enabled === false || params.enabled === 'false' || params.enabled === 0 || params.enabled === '0');
        const rootSec = globalThis.WORK?.DATA?.['#security'] || {};
        const rootBossRaw = rootSec.USER ?? rootSec.BOSS;
        const rootBossUid = Array.isArray(rootBossRaw) ? String(rootBossRaw[0] || '') : String(rootBossRaw || '');
        if (nextDisabled && rootBossUid && this.id === rootBossUid)
            throw new Error('Нельзя отключить корневого руководителя WORK');
        if (nextDisabled && params?.session?.uid && params.session.uid === this.id)
            throw new Error('Нельзя отключить собственную учётную запись');
        const res = await super.set_enabled({ ...params, role: $class.ROLES.BOSS, disabled: nextDisabled, enabled: !nextDisabled });
        if (nextDisabled && globalThis.$server) {
            globalThis.$server.broadcastAuthChangedForUid?.(this.id, { reason: 'disabled' });
            for (const session of Object.values(globalThis.$server.sessions || {})) {
                if (session.uid !== this.id)
                    continue;
                for (const sock of Object.values(session.sockets || {})) {
                    try { sock?.ws?.close?.(4403, 'account_disabled'); } catch { /* ignore */ }
                }
            }
            globalThis.$server.clearAllSessionsForUid?.(this.id);
        }
        return res;
    }

    async writeOwnSettings(patch = {}) {
        await this.init;
        const metaDir = this.meta_folder?.real_dir;
        if (!metaDir)
            throw new Error('Не найдена папка профиля');
        const ownFile = path.join(metaDir, 'class.js');
        let ownObj = {};
        if (fs.existsSync(ownFile)) {
            try {
                ownObj = (await this.constructor.importScript(fs.readFileSync(ownFile, 'utf-8'), this.path)) || {};
            }
            catch { ownObj = {}; }
        }
        const cur = (ownObj.settings && typeof ownObj.settings === 'object' && !Array.isArray(ownObj.settings))
            ? { ...ownObj.settings }
            : {};
        if ('chatSound' in patch)
            cur.chatSound = patch.chatSound !== false;
        if ('aiModel' in patch)
            cur.aiModel = typeof patch.aiModel === 'string' ? patch.aiModel.trim().slice(0, 512) : '';
        if ('pinnedUsers' in patch) {
            cur.pinnedUsers = Array.isArray(patch.pinnedUsers)
                ? [...new Set(patch.pinnedUsers.map(x => String(x || '').trim()).filter(x => x && x !== this.id))]
                : [];
        }
        for (const [k, v] of Object.entries(patch)) {
            if (k === 'chatSound' || k === 'aiModel' || k === 'pinnedUsers' || k === '__proto__' || k === 'constructor' || k === 'prototype')
                continue;
            if (!/^[a-zA-Z0-9_-]{1,64}$/.test(k))
                continue;
            if (v === null || v === undefined)
                delete cur[k];
            else if (typeof v === 'boolean' || typeof v === 'number' || typeof v === 'string')
                cur[k] = typeof v === 'string' ? v.slice(0, 1024) : v;
        }
        const nextSettings = { chatSound: cur.chatSound !== false, aiModel: cur.aiModel || '', ...cur };
        ownObj.settings = nextSettings;
        const post = 'export default ' + this.constructor.toScript(ownObj) + '\n';
        await fs.promises.mkdir(metaDir, { recursive: true });
        await fs.promises.writeFile(ownFile, post, 'utf8');
        this.reset();
        await this.init;
        if (this.DATA)
            this.DATA.settings = nextSettings;
        return nextSettings;
    }

    async computeTreeSubtitle() {
        return '';
    }

    async allowAccess(params) {
        await this.init;
        if (this.DATA?.usersContainer === true)
            return super.allowAccess(params);
        if (DEV_MODE || !params?.session || params.session.$user === globalThis.WORK)
            return true;
        // профили пользователей закрыты для узлов сети и анонимных запросов
        if (params?.session?.principal?.kind === 'node')
            return false;
        const uid = this.constructor.resolveUid(params);
        if (!uid)
            return false;
        if (this.id === uid)
            return true;
        if (globalThis.WORK && await this._isWorkBoss(params))
            return true;
        if (!this._ownUserEnabledSync())
            return false;
        const { visibleContacts } = await import('./chat-threads.js');
        const contacts = await visibleContacts(this, params);
        return contacts.some(c => c.id === this.id);
    }
}
$user.type_chain = Object.create(null);
