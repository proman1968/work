import * as fs from 'node:fs';
import path from 'node:path';
import { $class } from './class.js';
import { DEV_MODE } from '../host/config.js';

export class $user extends $class {
    /** Активна ли учётная запись пользователя (false = отключён супер-админом). */
    _ownUserEnabledSync() {
        const now = Date.now();
        if (this._ownUserEnabledCache && now - this._ownUserEnabledCache.ts < 1500)
            return this._ownUserEnabledCache.val;
        let val = this.DATA?.enabled !== false && this.DATA?.blocked !== true;
        try {
            const ownFile = path.join(this.real_dir, '$user', 'class.js');
            if (fs.existsSync(ownFile)) {
                const txt = fs.readFileSync(ownFile, 'utf-8');
                val = !(/\benabled\s*:\s*false\b/.test(txt) || /\bblocked\s*:\s*true\b/.test(txt));
            }
        }
        catch { /* ignore */ }
        this._ownUserEnabledCache = { val, ts: now };
        return val;
    }

    get $public() {
        return {
            get online() {
                return !!Object.values(globalThis.$server?.sessions || {})?.find(u => u.uid === this.id);
            },
            get enabled() {
                return this._ownUserEnabledSync();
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
        const nextEnabled = !(params.enabled === false || params.enabled === 'false' || params.enabled === 0 || params.enabled === '0');
        if (!nextEnabled && params?.session?.uid && params.session.uid === this.id)
            throw new Error('Нельзя отключить собственную учётную запись');
        const ownFile = path.join(this.real_dir, '$user', 'class.js');
        let ownObj = {};
        if (fs.existsSync(ownFile)) {
            try {
                const raw = fs.readFileSync(ownFile, 'utf-8');
                ownObj = (await this.constructor.importScript(raw, this.path)) || {};
            }
            catch { ownObj = {}; }
        }
        delete ownObj.blocked;
        if (nextEnabled)
            delete ownObj.enabled;
        else
            ownObj.enabled = false;
        const post = 'export default ' + this.constructor.toScript(ownObj) + '\n';
        await this.meta_folder.save_file({
            ...params,
            role: $class.ROLES.BOSS,
            filename: 'class.js',
            post,
            ignore_save_logs: true,
        });
        this._ownUserEnabledCache = null;
        this.reset();
        await this.init;
        if (this.DATA)
            this.DATA.enabled = nextEnabled;
        if (!nextEnabled && globalThis.$server) {
            // Уведомляем открытые вкладки пользователя, рвём активные сокеты и чистим HTTP-сессии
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
        return { enabled: nextEnabled };
    }

    async allowAccess(params) {
        // WORK_DEV снимает все проверки видимости — и доступ к кабинету тоже (как canSee/canWrite)
        if (DEV_MODE)
            return true;
        // профили пользователей видны пользователям сервера, но не узлам сети
        if (params?.session?.principal?.kind === 'node')
            return false;
        return params?.session?.$user?.id;
    }
}
$user.type_chain = Object.create(null);
