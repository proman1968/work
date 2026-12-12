import * as fs from 'node:fs';
import path from 'node:path';
import { $class } from './class.js';
import { DEV_MODE } from '../host/config.js';

export class $user extends $class {
    /** Активна ли учётная запись пользователя (false = отключён супер-админом через disabled: true). */
    _ownUserEnabledSync() {
        return !this._ownClassDisabledSync();
    }

    get $public() {
        return {
            get online() {
                if (!this._ownUserEnabledSync())
                    return false;
                return Object.values(globalThis.$server?.sessions || {}).some(
                    s => s?.uid === this.id && Object.keys(s.sockets || {}).length > 0
                );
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
