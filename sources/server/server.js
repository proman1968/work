import * as http from "node:http";
import * as https from "node:https";
import * as fs from "node:fs";
import * as path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import * as mime from "mime-types";
import * as fsp from "node:fs/promises";
import { $class, $folder, $user } from './index.js';
import { recordUserLastSeen } from './user.js';
import { MERGE } from '../host/babel-merge.js';
import { installPackageSpawn } from '../host/package-install.js';
import { authMethods } from '../host/auth-methods.js';
import { vapidKeys } from '../host/vapid.js';
import {
    getPublicVapid,
    storePushSubscription,
    removePushSubscription,
    sendPushNotification,
} from '../host/push.js';
import { DEV_MODE } from "../host/config.js";
import { serverId } from "../host/server-id.js";
import { guardedGet } from "../host/net-guard.js";
import { tlsAgentFor } from "../host/tls-ca.js";
import { rootSystemPath } from "../host/system-dir.js";
import { sendWsRaw, isWsSockOpen } from "../host/ws-send.js";
import { serverDistroMethods } from "./class/distro.js";
import { serverMetricsMethods } from "./class/metrics.js";
import { serverAutostartMethods } from "./class/autostart.js";

/** Белый список env-ключей, безопасных для удалённого перезапуска (без секретов вроде WORK_SECRET_KEY). */
const RESTART_ENV_ALLOW = new Set([
    'WORK_HEAP_MB', 'WORK_INSPECT', 'WORK_INSPECT_PORT',
    'WORK_HEAP_GUARD_PCT', 'WORK_HEAP_GUARD_COOLDOWN_MS', 'WORK_HEAP_GUARD_RESTART',
    'WORK_HEALTHCHECK', 'WORK_HEALTHCHECK_MS', 'WORK_HEALTHCHECK_TIMEOUT_MS', 'WORK_HEALTHCHECK_FAILS', 'WORK_HEALTHCHECK_GRACE_MS',
    'WORK_METRICS', 'WORK_METRICS_MS', 'WORK_DEV', 'WORK_DEV_READONLY', 'WORK_PORT', 'WORK_WATCH_LOG',
]);

/**
 * Разрешённые переменные окружения для удалённого перезапуска (`restart_server({ env })`):
 * только белый список несекретных `WORK_*` флагов (строки разумной длины).
 */
export function sanitizeRestartEnv(env) {
    const out = {};
    if (!env || typeof env !== 'object')
        return out;
    for (const [k, v] of Object.entries(env)) {
        if (!RESTART_ENV_ALLOW.has(k))
            continue;
        const s = String(v ?? '');
        if (!s || s.length > 200)
            continue;
        out[k] = s;
    }
    return out;
}

/**
 * Ядро агента (sources/modules/agent) для слоёв дерева: class.js грузятся как data:-модули
 * и не могут импортировать относительные пути — берут ядро отсюда.
 */
globalThis.WORK_AGENT ??= () => import('../modules/agent/session.js');
globalThis.WORK_AGENT_CORE ??= () => import('../modules/agent/index.js');
globalThis.WORK_MCP ??= () => import('../modules/agent/mcp-pool.js');
globalThis.WORK_EXTENSIONS ??= () => import('../modules/agent/extensions.js');
globalThis.WORK_MARKETPLACE ??= () => import('../modules/marketplace/index.js');
/** Коннекторы LAN для методов class.js (data:-модули не поддерживают относительные импорты). */
globalThis.WORK_LAN ??= () => import('../modules/lan/connectors.js');
/** Триггеры агента на сохранение файлов (ai/triggers/*.md); WORK_TRIGGERS=0 — выключить. */
globalThis.WORK_AGENT_TRIGGERS ??= process.env.WORK_TRIGGERS === '0' ? null
    : (file, params) => import('../modules/agent/triggers.js').then(m => m.onSave(file, params)).catch(e => console.warn('[trigger]', e.message));

/**
 * Подготовка файлов данных перед записью (сейчас — .task): перехват секретов из сообщения
 * в личный #system пользователя и безопасные name/title без логинов и паролей.
 */
globalThis.WORK_DATA_SAVE_PREPARE ??= async ({ ext, body, params, uid }) => {
    if (ext !== 'task' || !body || typeof body !== 'object')
        return;
    const US = await import('../modules/agent/user-secrets.js');
    const owner = String(params?.session?.uid || uid || '');
    const raw = String(body.prompt ?? '') || String((body.items || []).find(i => i?.type === 'user' && i.content)?.content ?? '');
    if (!raw)
        return;
    let prep;
    try {
        prep = await US.prepareMessage(owner, raw);
    }
    catch {
        prep = { text: raw, name: US.deriveSafeTaskName(raw, []), records: [] };
    }
    if (prep.text && prep.text !== raw) {
        if (body.prompt != null)
            body.prompt = prep.text;
        for (const it of body.items || []) {
            if (it?.type === 'user' && typeof it.content === 'string')
                it.content = prep.text;
        }
    }
    const credRe = /(?:парол[ья]?|password|passwd|pwd|логин|login|secret:)/i;
    const looksCred = credRe.test(raw) || US.containsSecretRef(raw) || credRe.test(String(body.name || '')) || credRe.test(String(body.title || ''));
    if (looksCred) {
        const safeName = prep.name && prep.name !== 'Задача' ? prep.name : US.deriveSafeTaskName(prep.text || raw, prep.records || []);
        if (!body.name || credRe.test(String(body.name)) || String(body.name).includes(raw) || raw.length <= 80)
            body.name = safeName;
        if (!body.title || credRe.test(String(body.title)) || String(body.title).includes(raw))
            body.title = safeName;
    }
};

/** Прототип HTTP/WS-сессии (`$server.sessions[ssid]` / `params.session`). */
const sessionProto = {
    /** Отправить JSON только в сокеты этой сессии. */
    send(data) {
        const payload = JSON.stringify(data);
        for (const sock of Object.values(this.sockets || {}))
            sendWsRaw(sock, payload);
    },
};

/**
 * Системные папки и файлы корня WORK, которые в дереве проводника группируются
 * внутри виртуальной системной папки `/SYSTEM` (сохраняя свои нативные пути `/oda`, `/sources`, …).
 */
export const ROOT_SYSTEM_IDS = new Set([
    'oda',
    'sources',
    'scripts',
    'rules',
    'torus',
    'AGENTS.md',
    'config.json',
    'favicon.ico',
    'logo.png',
    'package.json',
    'progress.md',
    'run.mjs',
    'sw.js',
]);

/**
 * Служебные каталоги и файлы разработки/рантайма в корне проекта, которые полностью
 * скрываются из дерева проводника WORK (но остаются доступными по прямому пути при необходимости).
 */
export const ROOT_HIDDEN_IDS = new Set([
    'node_modules',
    'tests',
    'data',
    'root',
    'package-lock.json',
    'eslint.config.js',
    'jsconfig.json',
    'publish.cmd',
    'test_tts.wav',
    'current_session.json',
    'opencode.json',
    'opencode_session.json',
    'model_start.json',
]);

export function isRootHiddenId(id) {
    const s = String(id || '');
    if (!s) return true;
    if (ROOT_HIDDEN_IDS.has(s)) return true;
    if (/\.(log|tgz)$/i.test(s)) return true;
    return false;
}

export class $system_folder extends $folder {
    get id() {
        return 'SYSTEM';
    }
    get label() {
        return 'SYSTEM';
    }
    get icon() {
        return 'carbon:settings';
    }
    get rootSection() {
        return true;
    }
    get showTreeCount() {
        return true;
    }
    get dir() {
        return '.';
    }
    get real_dir() {
        return '.';
    }
    get type() {
        return '$folder';
    }
    get inherit_ancestor() {
        return Promise.resolve(null);
    }
    _collect_own() {
        if (!this.parent)
            return [];
        const rootOwn = this.parent._collect_own();
        return rootOwn.filter(f => f !== this && ROOT_SYSTEM_IDS.has(f.id));
    }
    async _hasItems() {
        return true;
    }
    async delete() {
        throw new Error('Системная папка SYSTEM не может быть удалена');
    }
}

export class $server extends $class {
    parent = null;
    path = '';
    dir = '.';
    _collect_own() {
        const files = super._collect_own();
        if (!files.some(f => f.id === 'SYSTEM')) {
            const sys = $system_folder.build('SYSTEM', this);
            files.push(sys);
            if (this[R]?.cache?._own_files && !this[R].cache._own_files.some(f => f.id === 'SYSTEM'))
                this[R].cache._own_files.push(sys);
        }
        return files;
    }
    get items() {
        return new AsyncPromise(async () => {
            const entries = await this.entries;
            return (entries || []).filter(f => {
                if (f.id[0] === '$' || f.id[0] === '.')
                    return false;
                if (f instanceof $class)
                    return true;
                if (f.id === 'SYSTEM')
                    return true;
                if (ROOT_SYSTEM_IDS.has(f.id) || isRootHiddenId(f.id))
                    return false;
                return true;
            });
        });
    }
    get fs(){
        return fs
    }
    get fsp(){
        return fsp
    }
    get http(){
        return http
    }
    get https(){
        return https
    }
    /** WORK.tls_agent(ai) → https.Agent с корнем из #system/certs (GigaChat) или undefined; геттер — не вызывается через API. */
    get tls_agent(){
        return tlsAgentFor
    }
    get system_types(){
        return '$server, $user, $handler, $trigger, $timer'
    }
    /**
     * Отправить WebSocket сообщение всем подключённым сокетам.
     * @param {object} data — объект, который будет сериализован в JSON
     */
    wsSend(data) {
        const payload = JSON.stringify(data);
        for (const session of Object.values(this.constructor.sessions)) {
            for (const id in session.sockets)
                sendWsRaw(session.sockets[id], payload);
        }
    }

    get types(){
        const type_scan = (dir)=>{
            let children = fs.readdirSync(dir);
            children = children.filter(f=>f[0] === '$' && f !== '$file');
            children = [...children, ...children.map(f=>type_scan(dir + '/' + f))]
            return children;
        }

        let types = type_scan(this.$folder.dir).flat(Infinity);
        types.unshift('$folder')
        return types;
    }
    /**
     * Получить HTML публичной страницы (превью ссылок). Только для вошедших; внутренние адреса запрещены.
     * @param {object} params
     * @param {string} params.url Адрес страницы (http/https)
     * @param {boolean} [params.meta] Вернуть HTML страницы
     * @returns {Promise<string|undefined>} HTML
     */
    async proxy(params = {url: '', meta: false}) {
        if (!$class.resolveUid(params) && params.session?.$user !== this)
            throw new Error('Доступ запрещён');
        if(params.meta){
            const res = await guardedGet(params.url, { maxBytes: 2 * 1024 * 1024, timeoutMs: 10_000 });
            return res.body.toString('utf-8');
        }
    }
    get $folder(){
        return $folder.build('$folder', this.meta_folder);
    }
    get $users(){
        const usersPath = String(this.DATA?.users || 'USERS').replace(/^\/+/, '');
        return this._get_next_item(usersPath, $user);
    }
    get id(){
        return serverId;
    }
    get label(){
        return 'WORK';
    }
    get icon(){
        return '/sources/odant.png';
    }

    async npm(p = {module: ""}){
        await this.assertAccess(p, $class.ACCESS_LEVEL.BOSS);
        if (!/^(@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*(@[a-z0-9][\w.^~=-]*)?$/i.test(String(p.module || '')))
            throw new Error('npm: недопустимое имя пакета');
        const _result = await installPackageSpawn(p.module, './node_modules', {
            save: true
        });
        return `Installation "${p.module}" completed successfully!`;
    }
    async get_public_vapid() {
        return getPublicVapid(vapidKeys);
    }
    async support_contact_info() {
        const { getPublicSupportContact } = await import('../host/sms.js');
        return { contact: getPublicSupportContact() };
    }
    async sms_settings_get(params = {}) {
        await this.assertAccess(params, $class.ACCESS_LEVEL.BOSS);
        const { getMaskedSmsSettings } = await import('../host/sms.js');
        return getMaskedSmsSettings();
    }
    async sms_settings_save(params = {}) {
        await this.assertAccess(params, $class.ACCESS_LEVEL.BOSS);
        const { writeSmsConfig } = await import('../host/sms.js');
        const body = (params.post && typeof params.post === 'object') ? params.post : params;
        return writeSmsConfig(body);
    }
    async sms_settings_test(params = {}) {
        await this.assertAccess(params, $class.ACCESS_LEVEL.BOSS);
        const { sendViaSmsProvider, normalizePhone } = await import('../host/sms.js');
        const body = (params.post && typeof params.post === 'object') ? params.post : params;
        const phone = normalizePhone(body.phone || '');
        if (!phone)
            throw new Error('Укажите корректный номер телефона для проверки (например, +79991234567)');
        const code = String(Math.floor(100000 + Math.random() * 900000));
        const res = await sendViaSmsProvider({
            phone,
            code,
            message: `Тестовое сообщение ODANT-WORK (${code})`,
            ip: params.request?.socket?.remoteAddress || '',
        });
        return { ok: true, phone, ...res };
    }
    async mail_settings_get(params = {}) {
        await this.assertAccess(params, $class.ACCESS_LEVEL.BOSS);
        const { getMaskedMailSettings } = await import('../host/mail.js');
        return getMaskedMailSettings();
    }
    async mail_settings_save(params = {}) {
        await this.assertAccess(params, $class.ACCESS_LEVEL.BOSS);
        const { writeMailConfig } = await import('../host/mail.js');
        const body = (params.post && typeof params.post === 'object') ? params.post : params;
        return writeMailConfig(body);
    }
    async mail_settings_test(params = {}) {
        await this.assertAccess(params, $class.ACCESS_LEVEL.BOSS);
        const { getMailer } = await import('../host/mail.js');
        const body = (params.post && typeof params.post === 'object') ? params.post : params;
        const to = String(body.to || '').trim();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to))
            throw new Error('Укажите корректный email для проверки (например, owner@example.com)');
        const mailer = getMailer();
        if (!mailer?.transport)
            throw new Error('SMTP не настроен: заполните настройки почты и сохраните их');
        await mailer.transport.sendMail({
            from: `"ODANT-WORK" <${mailer.fromUser || 'noreply@localhost'}>`,
            to,
            subject: 'Проверка почты ODANT-WORK',
            text: 'Тестовое письмо: локальный SMTP настроен корректно.',
        });
        return { ok: true, message: `Тестовое письмо отправлено на ${to}` };
    }
    async http_routes_get(params = {}) {
        await this.assertAccess(params, $class.ACCESS_LEVEL.BOSS);
        const { readHttpRoutesConfig } = await import('../host/http-routes.js');
        return readHttpRoutesConfig();
    }
    async http_routes_save(params = {}) {
        await this.assertAccess(params, $class.ACCESS_LEVEL.BOSS);
        const { writeHttpRoutesConfig } = await import('../host/http-routes.js');
        const body = (params.post && typeof params.post === 'object') ? params.post : params;
        return writeHttpRoutesConfig(body);
    }
    async store_push_subscription(params) {
        this._assertPushSubject(params);
        const endpoint = params.post?.endpoint;
        if (typeof endpoint !== 'string' || !/^https:\/\//i.test(endpoint))
            throw new Error('push: endpoint должен быть https');
        return storePushSubscription(params);
    }
    async remove_push_subscription(params) {
        this._assertPushSubject(params);
        return removePushSubscription(params);
    }
    async send_push_notification(params) {
        // только вошедший пользователь (или ядро); получатели — корректные uid (без '.' и '..')
        if (!$class.resolveUid(params) && params.session?.$user !== this)
            throw new Error('Доступ запрещён');
        const list = typeof params.receivers === 'string' ? params.receivers.split(',') : (params.receivers || []);
        const validUid = s => /^[\w.-]{1,64}$/.test(s) && !/^\.+$/.test(s) && !s.includes('..');
        if (list.some(r => !validUid(String(r?.id || r).trim())))
            throw new Error('push: недопустимый получатель');
        return sendPushNotification(params, (o) => this.remove_push_subscription({ ...o, session: { uid: o.session.uid } }));
    }
    _assertPushSubject(params) {
        const uid = String(params?.session?.uid || '');
        if (!uid || !/^[\w.-]{1,64}$/.test(uid) || /^\.+$/.test(uid) || uid.includes('..'))
            throw new Error('push: требуется вход');
    }

    async _resolveSelfUserItem(params = {}) {
        const callerUid = $class.resolveUid(params);
        if (!callerUid)
            throw new Error('Требуется вход');
        const requestedUid = String(params.uid || params.post?.uid || '').trim();
        let targetUid = callerUid;
        if (requestedUid && requestedUid !== callerUid) {
            const roles = await this.roles(params).catch(() => []);
            if (!roles.includes('BOSS'))
                throw new Error('Доступ запрещён');
            targetUid = requestedUid;
        }
        const usersRoot = await this.$users;
        const list = await usersRoot?.items;
        const found = Array.isArray(list) ? list.find(u => u?.id === targetUid) : null;
        return found || await usersRoot?.get_item?.(targetUid).catch(() => null) || null;
    }

    async user_settings_get(params = {}) {
        const uItem = await this._resolveSelfUserItem(params);
        if (!uItem)
            return { chatSound: true, aiModel: '', pinnedUsers: [] };
        await uItem.init;
        const raw = uItem.DATA?.settings;
        return {
            chatSound: raw?.chatSound !== false,
            aiModel: typeof raw?.aiModel === 'string' ? raw.aiModel : '',
            pinnedUsers: Array.isArray(raw?.pinnedUsers) ? raw.pinnedUsers.map(String).filter(Boolean) : [],
            ...(raw && typeof raw === 'object' ? raw : {}),
            ...(raw?.chatSound === undefined ? { chatSound: true } : {}),
            ...(Array.isArray(raw?.pinnedUsers) ? { pinnedUsers: raw.pinnedUsers.map(String).filter(Boolean) } : { pinnedUsers: [] }),
        };
    }

    async user_settings_save(params = {}) {
        const uItem = await this._resolveSelfUserItem(params);
        if (!uItem || typeof uItem.writeOwnSettings !== 'function')
            throw new Error('Профиль пользователя не найден');
        const patch = (params.post && typeof params.post === 'object' && !Array.isArray(params.post)) ? { ...params.post } : {};
        delete patch.uid;
        const nextSettings = await uItem.writeOwnSettings(patch);
        const { broadcastUserSettings } = await import('../host/websocket.js');
        broadcastUserSettings(uItem.id, nextSettings);
        return nextSettings;
    }

    /** UID владельца настроек: себе — всегда, чужой — только BOSS. */
    async _resolveSettingsUid(params = {}) {
        const callerUid = $class.resolveUid(params);
        if (!callerUid)
            throw new Error('Требуется вход');
        const requested = String(params.uid || params.post?.uid || '').trim();
        if (!requested || requested === callerUid)
            return callerUid;
        const roles = await this.roles(params).catch(() => []);
        if (!roles.includes('BOSS'))
            throw new Error('Доступ запрещён');
        return requested;
    }

    /** Подготовка реплики пользователя: перехват секретов в #system ЛК и безопасное имя задачи. */
    async agent_task_prepare(params = {}) {
        const post = params.post && typeof params.post === 'object' && !Array.isArray(params.post) ? params.post : {};
        const text = String(params.text ?? post.text ?? params.prompt ?? post.prompt ?? '');
        const uid = $class.resolveUid(params) || '';
        const US = await import('../modules/agent/user-secrets.js');
        if (!uid) {
            const name = US.deriveSafeTaskName(text, []);
            return { ok: true, text, name, title: name, records: [] };
        }
        const prepared = await US.prepareMessage(uid, text);
        return { ok: true, text: prepared.text, name: prepared.name, title: prepared.title, records: prepared.records };
    }

    /** Сохранённые секреты пользователя (метаданные без значений). */
    async user_secrets_list(params = {}) {
        const uid = await this._resolveSettingsUid(params);
        const US = await import('../modules/agent/user-secrets.js');
        return { uid, secrets: await US.listSecrets(uid) };
    }

    async user_secrets_delete(params = {}) {
        const uid = await this._resolveSettingsUid(params);
        const id = String(params.id ?? params.post?.id ?? '').trim();
        if (!id)
            return { ok: false, error: 'не указан id секрета' };
        const US = await import('../modules/agent/user-secrets.js');
        return US.deleteSecret(uid, id);
    }

    /** Долгоиграющие разрешения пользователя (личные, для ИИ-агента). */
    async user_permissions_list(params = {}) {
        const uid = await this._resolveSettingsUid(params);
        const UP = await import('../modules/agent/user-permissions.js');
        return { uid, grants: await UP.list(uid) };
    }

    async user_permissions_delete(params = {}) {
        const uid = await this._resolveSettingsUid(params);
        const key = String(params.key ?? params.post?.key ?? '').trim();
        if (!key)
            return { ok: false, error: 'не указан ключ разрешения' };
        const UP = await import('../modules/agent/user-permissions.js');
        return UP.remove(uid, key);
    }

    /** Клиентские входы активных корневых плагинов (`$plugin/client.js`). */
    async plugin_clients(params = {}) {
        const uid = $class.resolveUid(params);
        if (!uid)
            throw new Error('Требуется вход');
        const { activePluginsFor } = await import('./class/plugin-layers.js');
        const entries = await activePluginsFor(this).catch(() => []);
        const out = [];
        for (const entry of entries) {
            const plugin = entry?.plugin;
            const metaDir = plugin?.meta_folder?.real_dir || '';
            if (!plugin || !metaDir || !fs.existsSync(path.join(metaDir, 'client.js')))
                continue;
            out.push({
                id: String(entry.id || plugin.id || ''),
                label: plugin.label || plugin.id || '',
                path: plugin.path || '',
                url: encodeURI(`${plugin.path || ''}/~/client.js`),
            });
        }
        return out;
    }

    /** Декларативные действия UI из `uiActions` активных корневых плагинов. */
    async plugin_actions(params = {}) {
        const uid = $class.resolveUid(params);
        if (!uid)
            throw new Error('Требуется вход');
        const surface = String(params.surface || '').trim();
        if (!surface)
            return [];
        const { activePluginsFor } = await import('./class/plugin-layers.js');
        const entries = await activePluginsFor(this).catch(() => []);
        const out = [];
        for (const entry of entries) {
            const plugin = entry?.plugin;
            if (!plugin)
                continue;
            try { await plugin.init; } catch { /* слой мог ещё не собраться */ }
            const defs = plugin.DATA?.uiActions;
            if (!Array.isArray(defs))
                continue;
            for (const def of defs) {
                if (!def || typeof def !== 'object' || def.enabled === false)
                    continue;
                if (String(def.surface || '') !== surface)
                    continue;
                const id = String(def.id || '').trim();
                if (!id)
                    continue;
                out.push({
                    id,
                    surface,
                    label: String(def.label || ''),
                    title: String(def.title || def.label || ''),
                    icon: String(def.icon || ''),
                    order: Number(def.order ?? 100),
                    pluginId: String(entry.id || plugin.id || ''),
                    pluginPath: plugin.path || '',
                });
            }
        }
        out.sort((a, b) => (a.order - b.order) || String(a.label).localeCompare(String(b.label), 'ru'));
        return out;
    }

    get pageHTML() {
        return fs.readFileSync('./sources/page.html', {encoding: 'utf-8'});
    }
    getIndexForPage(folder, context){
        let handler = folder;
        let page = handler;
        // Поднимаемся к корневому handler внутри pages (структура handlers/pages/<page>[/<view>[/<subview>...]]).
        const relParts = [];
        while (page?.parent && page.parent.id !== 'pages' && page.parent.id !== 'handlers') {
            relParts.unshift(page.id);
            page = page.parent;
        }
        if (!page?.parent || page.parent.id !== 'pages')
            throw new Error('Страница обработчика не найдена');
        context ??= page.parent?.$parent;
        if(!context)
            throw new Error('Context not found')
        let text = fs.readFileSync('./sources/page.html', {encoding: 'utf-8'});
        const escAttr = (v) => String(v ?? '').replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
        text = text.replaceAll('{item_path}', context.short || '/');
        text = text.replaceAll('{item_icon_path}', `${context.path}/~/icon.png`);
        text = text.replaceAll('{handler}', page.id);
        text = text.replaceAll('{view_name}', relParts.join('/'));
        text = text.replaceAll('{handler-type}', page.parent.id);
        text = text.replaceAll('{server-label}', this.label);
        text = text.replaceAll('{server-icon}', this.icon);
        text = text.replaceAll('{dev_mode}', DEV_MODE ? 'true' : 'false');
        text = text.replaceAll('{public_page}', page.DATA?.public === true ? 'true' : 'false');

        let title = page.DATA?.title || context.label;
        if (!page.DATA?.title)
            title += ` [${page.label}]`;
        text = text.replaceAll('{title}', escAttr(title));
        text = text.replaceAll('{description}', escAttr(page.DATA?.description || 'ODANT-WORK'));
        return text;
    }

    get testerHTML() {
        return fs.readFileSync('./sources/tester.html', {encoding: 'utf-8'});
    }
    getIndexForTest(file){
        let text = this.testerHTML;
        text = text.replaceAll('{script_path}', file.short || '');
        let title = 'TEST';
        title += ` [${file.short}]`;
        text = text.replaceAll('{title}', title);
        return text;
    }
    /** Сессии по ssid. Без прототипа: ssid из cookie не может попасть в Object.prototype. */
    static sessions = Object.create(null);
    /** Сессия без активности дольше этого срока (и без открытых сокетов) удаляется. */
    static SESSION_IDLE_MS = 14 * 24 * 3600_000;
    static #gcAt = 0;

    /** Криптостойкий идентификатор сессии (192 бита). */
    static newSessionId() {
        return randomBytes(24).toString('base64url');
    }

    /** Строка — идентификатор формата newSessionId (32 символа base64url). */
    static isSessionId(ssid) {
        return typeof ssid === 'string' && /^[A-Za-z0-9_-]{32}$/.test(ssid);
    }

    /**
     * Сессия по ssid из cookie.
     * Неизвестный ssid в формате сервера (после перезапуска сессии в памяти пропали) принимается как
     * анонимная сессия: параллельные запросы открытой страницы попадают в одну сессию, и двухшаговый
     * вход (login_start → login_finish) не рвётся. От фиксации защищает signIn: при входе ssid меняется.
     * Иной ssid (не нашего формата) — новая сессия с серверным идентификатором.
     */
    static get_session(ssid = '') {
        let session = ssid && Object.hasOwn(this.sessions, ssid) ? this.sessions[ssid] : null;
        if (!session) {
            const unknownServerSsid = Boolean(ssid && this.isSessionId(ssid));
            const id = unknownServerSsid ? ssid : this.newSessionId();
            session = this.sessions[id] = Object.assign(Object.create(sessionProto), {
                ssid: id,
                sockets: {},
                created: Date.now(),
                ...(unknownServerSsid ? { wasReset: true } : {}),
            });
        }
        session.lastSeen = Date.now();
        if (session.uid)
            recordUserLastSeen(session.uid, session.lastSeen);
        this.#gcSessions();
        return session;
    }

    /**
     * Убрать из сессии сокеты, которые уже не OPEN (закрытые/оборванные/без ws).
     * Возвращает число живых сокетов; мёртвые не держат сессию и не копят буферы.
     */
    static pruneSessionSockets(session) {
        let live = 0;
        for (const [id, sock] of Object.entries(session?.sockets || {})) {
            if (isWsSockOpen(sock))
                live++;
            else
                delete session.sockets[id];
        }
        return live;
    }

    static #gcSessions() {
        const now = Date.now();
        if (now - this.#gcAt < 10 * 60_000)
            return;
        this.#gcAt = now;
        for (const [id, s] of Object.entries(this.sessions)) {
            const live = this.pruneSessionSockets(s);
            const idle = now - (s.lastSeen || s.created || 0);
            if (idle > this.SESSION_IDLE_MS && !live)
                delete this.sessions[id];
        }
    }

    /**
     * Вход в сессию после успешной проверки (подпись ключа / регистрация):
     * субъект сессии + новый ssid (старый, известный до входа, больше не действует).
     */
    static signIn(session, account) {
        if (account && typeof account._ownUserEnabledSync === 'function' && !account._ownUserEnabledSync())
            throw new Error('Учётная запись отключена администратором');
        const old = session.ssid;
        const id = this.newSessionId();
        if (old && this.sessions[old] === session)
            delete this.sessions[old];
        session.ssid = id;
        this.sessions[id] = session;
        delete session.wasReset;
        session.uid = account.id;
        session.id = account.id;
        session.$user = account;
        session.principal = Object.freeze({ kind: 'user', id: account.id });
        session.isAccountEnabled = () => account._ownUserEnabledSync();
        recordUserLastSeen(account, Date.now(), { force: true });
        return session;
    }

    static enforceSessionEnabled(session) {
        if (!session?.uid || typeof session.isAccountEnabled !== 'function' || session.isAccountEnabled())
            return true;
        for (const sock of Object.values(session.sockets || {})) {
            try { sock?.ws?.close?.(4403, 'account_disabled'); } catch { /* ignore */ }
        }
        this.clearAllSessionsForUid(session.uid);
        return false;
    }

    static clearSessionAuth(session) {
        if (!session)
            return;
        delete session.uid;
        delete session.id;
        delete session.$user;
        delete session.principal;
        delete session.credentials;
        delete session.challenge;
        delete session.registration;
    }
    /** Сброс аутентификации во всех HTTP-сессиях с данным uid. */
    static clearAllSessionsForUid(uid) {
        if (!uid)
            return;
        for (const session of Object.values(this.sessions)) {
            if (session.uid === uid)
                this.clearSessionAuth(session);
        }
    }

    /** WS: смена auth (login/logout/register) — перезагрузка UI во всех вкладках сессии. */
    static broadcastAuthChanged(payload, sessions) {
        const message = JSON.stringify({ type: 'auth-changed', ...payload });
        const list = sessions ?? Object.values(this.sessions);
        for (const session of list) {
            if (!session?.sockets)
                continue;
            for (const sock of Object.values(session.sockets))
                sendWsRaw(sock, message);
        }
    }

    static broadcastAuthChangedToSession(session, payload) {
        if (session)
            this.broadcastAuthChanged(payload, [session]);
    }

    /** WS: обновление статуса доступности ИИ (изменение /MODELS, ключа провайдера или статуса модели). */
    static broadcastAiStatusChanged(payload = {}) {
        const message = JSON.stringify({ type: 'ai-status-changed', ts: Date.now(), ...payload });
        for (const session of Object.values(this.sessions)) {
            if (!session?.sockets)
                continue;
            for (const sock of Object.values(session.sockets))
                sendWsRaw(sock, message);
        }
    }

    static broadcastAuthChangedForUid(uid, payload) {
        if (!uid) {
            this.broadcastAuthChanged(payload);
            return;
        }
        const sessions = Object.values(this.sessions).filter(s => s.uid === uid);
        this.broadcastAuthChanged(payload, sessions);
    }
    /** Кэш готовых строковых результатов сборки по списку слоёв (`real_dir` через `;`). */
    static merges = {};
    /** LRU-кэш разобранных AST файлов слоёв (`class.js`): absPath → { sig, ast }. */
    static __file_ast_cache__ = new Map();
    /** LRU-кэш префиксных сборок AST сверху вниз: absPaths.join(';') → { paths, sigs, ast, code? }. */
    static __merge_prefix_cache__ = new Map();
    /** LRU-кэш попарных merge по хэшам содержимого (прямые вызовы mergeScripts). */
    static __merge_pairs__ = new Map();
    static MERGE_FILE_AST_LIMIT = 1024;
    static MERGE_FILE_AST_WEIGHT = 8 * 1024 * 1024;
    static MERGE_PREFIX_LIMIT = 512;
    static MERGE_PREFIX_WEIGHT = 6 * 1024 * 1024;
    static MERGE_PAIR_LIMIT = 512;
    static MERGE_PAIR_WEIGHT = 8 * 1024 * 1024;
    static MERGE_CHAIN_LIMIT = 256;

    static _mergeLruGet(map, key) {
        if (!(map instanceof Map) || !map.has(key))
            return undefined;
        const val = map.get(key);
        map.delete(key);
        map.set(key, val);
        return val;
    }

    /** Полный сброс весового LRU (включая служебные веса) — единая точка для .clear(). */
    static clearMergeCache(map) {
        if (!(map instanceof Map))
            return;
        map.clear();
        map.__weights?.clear?.();
        map.__weight = 0;
    }

    /**
     * LRU с учётом веса записи (символов исходника): AST-кэши merge ограничиваем и числом
     * записей, и суммарным весом — иначе 2048 полных Babel AST раздували heap на сотни МБ.
     */
    static _mergeLruSetW(map, key, val, limit, weight, maxWeight = 0) {
        if (!(map instanceof Map))
            return val;
        if (!(map.__weights instanceof Map)) {
            map.__weights = new Map();
            map.__weight = 0;
        }
        if (map.has(key)) {
            map.__weight = Math.max(0, (map.__weight || 0) - (map.__weights.get(key) || 0));
            map.__weights.delete(key);
            map.delete(key);
        }
        const w = Math.max(1, Math.round(Number(weight) || 1));
        map.set(key, val);
        map.__weights.set(key, w);
        map.__weight = (map.__weight || 0) + w;
        const max = Number(limit) || 0;
        const cap = Number(maxWeight) || 0;
        while (map.size > 1 && ((max > 0 && map.size > max) || (cap > 0 && map.__weight > cap))) {
            const oldest = map.keys().next().value;
            map.__weight = Math.max(0, map.__weight - (map.__weights.get(oldest) || 0));
            map.__weights.delete(oldest);
            map.delete(oldest);
        }
        return val;
    }

    /** Удалить запись из весового LRU с корректировкой суммы весов. */
    static _mergeLruDelete(map, key) {
        if (!(map instanceof Map) || !map.has(key))
            return false;
        if (map.__weights instanceof Map) {
            map.__weight = Math.max(0, (map.__weight || 0) - (map.__weights.get(key) || 0));
            map.__weights.delete(key);
        }
        map.delete(key);
        return true;
    }

    static _mergeSigSize(sig) {
        const parts = String(sig || '').split(':');
        const n = Number(parts[parts.length - 1]);
        return Number.isFinite(n) && n > 0 ? n : 1;
    }

    static _mergeFileSig(abs) {
        try {
            const st = fs.statSync(abs);
            return st.isFile() ? `${st.mtimeMs}:${st.size}` : null;
        }
        catch {
            return null;
        }
    }

    static _rememberChainMerge(key, code) {
        if (!this.merges || typeof this.merges !== 'object')
            this.merges = {};
        if (!Object.prototype.hasOwnProperty.call(this.merges, key)
            && Object.keys(this.merges).length >= this.MERGE_CHAIN_LIMIT) {
            const oldest = Object.keys(this.merges)[0];
            if (oldest)
                delete this.merges[oldest];
        }
        this.merges[key] = code;
    }

    /** Путь затронут изменением: сам файл или любой файл внутри удалённого каталога. */
    static _mergeTargetHit(targets, p) {
        const abs = path.resolve(p);
        if (targets.has(abs))
            return true;
        for (const target of targets) {
            const prefix = target.endsWith(path.sep) ? target : target + path.sep;
            if (abs.startsWith(prefix))
                return true;
        }
        return false;
    }

    /**
     * Точечная инвалидация кэшей сборки слоёв по изменившимся файлам/каталогам.
     * Без аргументов (undefined/null) — полный сброс всех merge-хранилищ.
     * Пустой массив — merge-хранилища не трогаются (вызывающий сам сбрасывает
     * только побочные кэши, например при сохранении секретов).
     * @param {string|object|Array<string|object>} [files]
     * @returns {number} сколько записей удалено
     */
    static invalidateMergeCaches(files) {
        const rawList = Array.isArray(files) ? files : (files === undefined || files === null ? null : [files]);
        // undefined/null — полный сброс; пустой массив — только побочные кэши, без merge-хранилищ.
        if (Array.isArray(rawList) && rawList.length === 0)
            return 0;
        const targets = rawList
            ? new Set(rawList
                .map(f => typeof f === 'string' ? f : (f?.real_dir || f?.path || ''))
                .filter(Boolean)
                .map(f => path.resolve(f)))
            : null;
        let removed = 0;
        if (!targets) {
            removed += Object.keys(this.merges || {}).length;
            removed += this.__merge_pairs__?.size || 0;
            removed += this.__file_ast_cache__?.size || 0;
            removed += this.__merge_prefix_cache__?.size || 0;
            this.merges = {};
            for (const m of [this.__merge_pairs__, this.__file_ast_cache__, this.__merge_prefix_cache__])
                this.clearMergeCache(m);
            return removed;
        }
        if (this.__file_ast_cache__ instanceof Map) {
            for (const key of [...this.__file_ast_cache__.keys()]) {
                if (this._mergeTargetHit(targets, key)) {
                    this._mergeLruDelete(this.__file_ast_cache__, key);
                    removed++;
                }
            }
        }
        if (this.__merge_prefix_cache__ instanceof Map) {
            for (const [key, rec] of [...this.__merge_prefix_cache__.entries()]) {
                const paths = Array.isArray(rec?.paths) ? rec.paths : key.split(';').map(p => path.resolve(p));
                if (paths.some(p => this._mergeTargetHit(targets, p))) {
                    this._mergeLruDelete(this.__merge_prefix_cache__, key);
                    removed++;
                }
            }
        }
        if (this.merges && typeof this.merges === 'object') {
            for (const key of Object.keys(this.merges)) {
                if (!this.merges[key]) {
                    delete this.merges[key];
                    continue;
                }
                const parts = key.split(';').filter(Boolean);
                if (parts.some(p => this._mergeTargetHit(targets, p))) {
                    delete this.merges[key];
                    removed++;
                }
            }
        }
        return removed;
    }

    /**
     * Сборка наследных readme.md по ~ (как class.js, но конкатенацией, без babel):
     * свой слой первым, дальше маркер и предки от ближнего к корню.
     * Без кэша: readme правятся часто, сборка обязана видеть правку сразу.
     * @param {Array} [files] Слои readme.md из ~ (корень→SELF)
     * @returns {Promise<string>} Собранный текст
     */
    static async mergeTextFiles(files = []){
        const layers = [];
        const seen = new Set();
        for (const f of files || []) {
            const key = f?.real_dir || f?.path;
            if (!key || seen.has(key))
                continue;
            seen.add(key);
            if (typeof f.read_text !== 'function')
                continue;
            const text = String(await f.read_text() || '').trim();
            if (text)
                layers.push(text);
        }
        if (!layers.length)
            return '';
        if (layers.length === 1)
            return layers[0];
        const self = layers[layers.length - 1];
        const ancestors = layers.slice(0, -1).reverse();
        const mark = '\n\n---\n\nНАСЛЕДУЕТСЯ ОТ\n===\n\n---\n\n';
        return self + mark + ancestors.join(mark);
    }

    static async _fallbackMergeFiles(entries, chainKey, reset = false) {
        if (reset && this.merges && Object.prototype.hasOwnProperty.call(this.merges, chainKey))
            delete this.merges[chainKey];
        let body = '';
        for (const file of entries) {
            let next = await fsp.readFile(file.real_dir, { encoding: 'utf-8' });
            if (body)
                next = this.mergeScripts(body, next);
            body = next;
        }
        this._rememberChainMerge(chainKey, body);
        return body;
    }

    static async mergeFiles(files = [], reset = false){
        const entries = [];
        const seen = new Set();
        for (const file of files || []) {
            const raw = file?.real_dir;
            if (!raw || seen.has(raw))
                continue;
            seen.add(raw);
            entries.push(file);
        }
        if (!entries.length)
            return '';
        const chainKey = entries.map(f => f.real_dir).join(';');
        if (entries[0].ext !== 'js')
            return '';
        const absPaths = entries.map(f => path.resolve(f.real_dir));
        if (reset)
            this.invalidateMergeCaches(absPaths);
        const sigs = [];
        for (const abs of absPaths) {
            const sig = this._mergeFileSig(abs);
            if (!sig)
                return this._fallbackMergeFiles(entries, chainKey, reset);
            sigs.push(sig);
        }

        // 1. Ищем самый длинный валидный префикс цепочки сверху вниз.
        let prefixLen = 0;
        let baseAst = null;
        for (let k = absPaths.length; k >= 1; k--) {
            const keyK = absPaths.slice(0, k).join(';');
            const rec = this._mergeLruGet(this.__merge_prefix_cache__, keyK);
            if (!rec || !Array.isArray(rec.paths) || rec.paths.length !== k || !Array.isArray(rec.sigs))
                continue;
            let valid = true;
            for (let i = 0; i < k; i++) {
                if (rec.paths[i] !== absPaths[i] || rec.sigs[i] !== sigs[i]) {
                    valid = false;
                    break;
                }
            }
            if (!valid)
                continue;
            if (k === absPaths.length) {
                let code = rec.code;
                if (code === undefined) {
                    try {
                        code = MERGE.generateAst(rec.ast);
                    }
                    catch {
                        return this._fallbackMergeFiles(entries, chainKey, false);
                    }
                    rec.code = code;
                }
                this._rememberChainMerge(chainKey, code);
                return code;
            }
            prefixLen = k;
            baseAst = rec.ast;
            break;
        }

        // 2. Домерживаем только хвост цепочки на уровне AST.
        try {
            let ast = baseAst;
            for (let i = prefixLen; i < absPaths.length; i++) {
                const abs = absPaths[i];
                let fileRec = this._mergeLruGet(this.__file_ast_cache__, abs);
                if (!fileRec || fileRec.sig !== sigs[i]) {
                    const raw = await fsp.readFile(abs, 'utf-8');
                    const parsed = MERGE.parseScriptAst(raw);
                    fileRec = { sig: sigs[i], ast: parsed };
                    this._mergeLruSetW(this.__file_ast_cache__, abs, fileRec, this.MERGE_FILE_AST_LIMIT, raw.length, this.MERGE_FILE_AST_WEIGHT);
                }
                ast = ast ? MERGE.mergeAsts(ast, fileRec.ast) : fileRec.ast;
                if (i < absPaths.length - 1) {
                    const keyI = absPaths.slice(0, i + 1).join(';');
                    const wI = sigs.slice(0, i + 1).reduce((acc, s) => acc + this._mergeSigSize(s), 0);
                    this._mergeLruSetW(this.__merge_prefix_cache__, keyI, {
                        paths: absPaths.slice(0, i + 1),
                        sigs: sigs.slice(0, i + 1),
                        ast,
                    }, this.MERGE_PREFIX_LIMIT, wI, this.MERGE_PREFIX_WEIGHT);
                }
            }
            const code = MERGE.generateAst(ast);
            const wAll = sigs.reduce((acc, s) => acc + this._mergeSigSize(s), 0);
            this._mergeLruSetW(this.__merge_prefix_cache__, absPaths.join(';'), {
                paths: [...absPaths],
                sigs: [...sigs],
                ast,
                code,
            }, this.MERGE_PREFIX_LIMIT, wAll, this.MERGE_PREFIX_WEIGHT);
            this._rememberChainMerge(chainKey, code);
            return code;
        }
        catch {
            return this._fallbackMergeFiles(entries, chainKey, false);
        }
    }

    /**
     * Кэш попарных merge по хэшам содержимого (LRU).
     * Цепочки разных классов делят общий префикс глобальных слоёв —
     * с кэшем пар babel-парсинг префикса выполняется один раз,
     * для конкретного класса парсится только финальная пара (префикс + SELF).
     */
    static mergeScripts(code1, code2) {
        const key = createHash('sha1').update(code1).update('\u0000').update(code2).digest('base64');
        const hit = this._mergeLruGet(this.__merge_pairs__, key);
        if (hit !== undefined)
            return hit;
        const result = MERGE.mergeScripts(code1, code2);
        this._mergeLruSetW(this.__merge_pairs__, key, result, this.MERGE_PAIR_LIMIT, String(result).length, this.MERGE_PAIR_WEIGHT);
        return result;
    }
    static getSettings(item){
        let mata_folder = item.meta_folder;
        let data = fs.readFileSync(mata_folder.dir + '/#system/settings.json', {encoding: 'utf-8'});
        data = JSON.parse(data)
        return data;
    }
    static get http(){
        return http;
    }
    static get https(){
        return https;
    }
    static get mime(){
        return mime;
    }
    /**
     * Назначения запрашивающего узла сети на нашем сервере: точки и роли (для его реестра).
     * Доступно только подписанному запросу узла.
     * @param {object} params
     * @returns {Promise<Array<{point, label, role, roleLabel}>>} Назначения
     */
    async node_grants(params = {}) {
        const principal = params.session?.principal;
        if (principal?.kind !== 'node')
            throw new Error('Доступ запрещён');
        const out = [];
        const seen = new Set();
        const addGrant = (point, label, role, roleLabel) => {
            const key = `${point || '/'}::${role}`;
            if (seen.has(key))
                return;
            seen.add(key);
            out.push({ point: point || '/', label, role, roleLabel });
        };
        try {
            const store = await import('../modules/rag/store.js');
            if (await store.open()) {
                for (const row of store.assignmentsOf(principal.id)) {
                    try {
                        let cls = row.class_path === '/' ? this : await this.get_item(row.class_path);
                        if (Array.isArray(cls))
                            cls = cls[0];
                        if (!cls?.declared_roles)
                            continue;
                        const declared = await cls.declared_roles;
                        const role = declared[row.role];
                        if (!role?.principals?.includes('node') || !cls._roleIds(row.role, declared).includes(principal.id))
                            continue;
                        addGrant(cls.path || '/', cls.label, row.role, role.label);
                    }
                    catch { /* точка удалена */ }
                }
            }
        }
        catch { /* без RAG — обход дерева ниже */ }

        const walkClasses = async (cls, depth = 0) => {
            if (!cls || depth > 5 || !(cls instanceof $class))
                return;
            try {
                await cls.init;
                const declared = cls._declaredRolesSync();
                for (const [roleId, roleDef] of Object.entries(declared)) {
                    if (!roleDef?.principals?.includes('node'))
                        continue;
                    if (cls._roleIds(roleId, declared).includes(principal.id))
                        addGrant(cls.path || '/', cls.label, roleId, roleDef.label || roleId);
                }
                const kids = (await cls.items) || [];
                for (const k of kids) {
                    if (k instanceof $class && k.type !== '$node' && k.type !== '$user')
                        await walkClasses(k, depth + 1);
                }
            }
            catch { /* ignore */ }
        };
        await walkClasses(this, 0);
        return out;
    }
    /**
     * Журнал безопасности за день: входы, отказы в доступе, действия BOSS, запросы узлов.
     * @param {object} [params]
     * @param {string} [params.day] Дата YYYY-MM-DD (по умолчанию сегодня, UTC)
     * @param {number} [params.limit] Максимум записей
     * @returns {Promise<Array>} Записи по убыванию времени
     */
    async security_log(params = {}){
        await this.assertAccess(params, $server.ACCESS_LEVEL.BOSS);
        const { readAudit } = await import('./access/audit.js');
        return readAudit(params.day || undefined, Math.min(5000, Number(params.limit) || 500));
    }
    /**
     * Панель наблюдаемости агентов (9.3, BOSS): задачи в работе и ожидающие человека,
     * стоимость за день и месяц (по пользователям), последние записи журнала безопасности,
     * песочницы. Данные одним вызовом — рисует UI и докладывает агент (инструмент panel).
     * @param {object} [params]
     * @returns {Promise<object>} сводка
     */
    async agent_panel(params = {}) {
        await this.assertAccess(params, $server.ACCESS_LEVEL.BOSS);
        const out = { time: new Date().toISOString() };
        // задачи: незаконченные .task (в работе / ждут человека)
        try {
            const { findPendingTasks } = await import('../modules/agent/recovery.js');
            const found = await findPendingTasks('.', 2000);
            out.tasks = {
                running: found.filter(t => t.status === 'running').map(t => t.path),
                waiting: found.filter(t => t.status === 'waiting').map(t => t.path),
            };
        }
        catch (e) { out.tasks = { error: String(e?.message || e).slice(0, 120) }; }
        // стоимость: сегодня и месяц (по всем и по пользователям)
        try {
            const { usageTotals, usageByUser } = await import('../modules/agent/cost.js');
            const day = out.time.slice(0, 10);
            out.cost = {
                day: await usageTotals({ day }),
                month: await usageTotals({ month: day }),
                byUserDay: await usageByUser({ day }),
                byUserMonth: await usageByUser({ month: day }),
            };
        }
        catch (e) { out.cost = { error: String(e?.message || e).slice(0, 120) }; }
        // журнал безопасности: последние записи сегодня + счётчики по событиям
        try {
            const { readAudit } = await import('./access/audit.js');
            const rows = await readAudit(out.time.slice(0, 10), 20);
            const counts = {};
            for (const r of rows)
                counts[r.event] = (counts[r.event] || 0) + 1;
            out.audit = { last: (rows || []).slice(0, 10).map(r => ({ time: r.time, event: r.event, subject: r.subject, tool: r.tool, verdict: r.verdict, outcome: r.outcome })), counts };
        }
        catch (e) { out.audit = { error: String(e?.message || e).slice(0, 120) }; }
        // песочницы: все контейнеры (Docker недоступен — так и скажем)
        try {
            const { listComputers } = await import('../modules/sandbox/manager.js');
            const { dockerAvailable, getDocker } = await import('../modules/sandbox/driver.js');
            const ok = await dockerAvailable();
            out.sandbox = ok.ok
                ? { computers: (await listComputers(await getDocker(), null)).map(c => ({ name: c.name, owner: c.owner, state: c.state, image: c.image })) }
                : { unavailable: String(ok.error || 'Docker недоступен').slice(0, 120) };
        }
        catch (e) { out.sandbox = { error: String(e?.message || e).slice(0, 120) }; }
        return out;
    }
    /**
     * Перезапустить сервер в обычном режиме (без WORK_DEV).
     * Проверка — явно здесь, а не через assertAccess: в режиме отладки
     * assertAccess ничего не проверяет. Только вошедший BOSS корня;
     * узлы сети не проходят (у BOSS принципал только user).
     * Перезапуск одноразовый: режим никуда не записывается.
     * @param {object} [params]
     * @returns {Promise<boolean>} true — перезапуск запланирован
     */
    async restart_normal(params = {}) {
        const uid = $class.resolveUid(params);
        if (!uid)
            throw new Error('Доступ запрещён');
        const roles = await this.roles(params).catch(() => []);
        if (!roles.includes('BOSS'))
            throw new Error('Доступ запрещён');
        if (!DEV_MODE)
            throw new Error('Сервер уже работает в обычном режиме');
        if (process.env.WORK_WATCHDOG === '1') {
            const reqFile = rootSystemPath(this.dir || process.cwd(), 'restart-request.json');
            fs.mkdirSync(path.dirname(reqFile), { recursive: true });
            fs.writeFileSync(reqFile, JSON.stringify({ env: { WORK_DEV: 'false' }, reason: 'restart_normal', time: Date.now() }), 'utf8');
            setTimeout(() => process.exit(75), 1000).unref?.();
            return true;
        }
        const { spawn } = await import('node:child_process');
        const env = { ...process.env, WORK_DEV: 'false' };
        // отладочные флаги не должны пережить перезапуск
        delete env.NODE_OPTIONS;
        const helper = `
            const fs = await import('node:fs');
            const path = await import('node:path');
            const { spawn } = await import('node:child_process');
            const pid = Number(process.argv[1]);
            const cwd = process.argv[2];
            for (let i = 0; i < 300; i++) {
                try { process.kill(pid, 0); }
                catch { break; }
                await new Promise(r => setTimeout(r, 200));
            }
            const log = fs.openSync(path.join(cwd, 'work-restart.log'), 'a');
            const child = spawn(process.execPath, ['run.mjs'], {
                cwd, env: JSON.parse(process.argv[3]),
                detached: true, stdio: ['ignore', log, log],
            });
            child.unref();
        `;
        spawn(process.execPath, ['--input-type=module', '-e', helper,
            String(process.pid), process.cwd(), JSON.stringify(env)], {
            detached: true, stdio: 'ignore', env,
        }).unref();
        setTimeout(() => process.exit(0), 1000).unref?.();
        return true;
    }

    /**
     * Получить статус версии WORK (запущенная, на диске, последняя в npm).
     * Если передан check=1 и пользователь — BOSS корня, выполняет мгновенную проверку npm.
     */
    async version_status(params = {}) {
        const rootDir = this.dir || process.cwd();
        const uid = $class.resolveUid(params);
        const roles = uid ? await this.roles(params).catch(() => []) : [];
        const canUpdate = Boolean(uid && roles.includes('BOSS'));
        const { checkForNpmUpdates, getVersionStatus } = await import('../host/auto-updater.js');
        let checkError = null;
        if (params.check && params.check !== '0' && params.check !== 'false' && canUpdate) {
            try {
                await checkForNpmUpdates({ rootDir });
            }
            catch (err) {
                checkError = String(err?.message || err);
            }
        }
        const status = getVersionStatus({ rootDir });
        return {
            ...status,
            canUpdate,
            ...(checkError ? { checkError } : {}),
        };
    }

    /**
     * При наличии новой версии скачать и применить её из npm (с сохранением данных и правок),
     * затем перезапустить сервер уже в новой версии. Доступно только BOSS корневого WORK.
     */
    async version_update_restart(params = {}) {
        const uid = $class.resolveUid(params);
        if (!uid)
            throw new Error('Доступ запрещён');
        const roles = await this.roles(params).catch(() => []);
        if (!roles.includes('BOSS'))
            throw new Error('Доступ запрещён');

        if (this._versionUpdateInFlight)
            return this._versionUpdateInFlight;

        const run = (async () => {
            const rootDir = path.resolve(this.dir || process.cwd());
            const { checkAndApplyNpmUpdate, getVersionStatus } = await import('../host/auto-updater.js');
            const before = getVersionStatus({ rootDir });
            let applyResult = null;
            if (before.needsDownload || !before.updateAvailable) {
                applyResult = await checkAndApplyNpmUpdate({ rootDir, installDeps: true });
            }
            const after = getVersionStatus({ rootDir });
            if (!after.updateAvailable && !applyResult?.updated) {
                return {
                    restarted: false,
                    updated: false,
                    status: after,
                };
            }

            const localRunMjs = path.join(rootDir, 'run.mjs');
            const extraArgs = process.argv.slice(2);
            const entryArgs = fs.existsSync(localRunMjs)
                ? [localRunMjs, ...extraArgs]
                : (process.argv.slice(1).length ? process.argv.slice(1) : ['run.mjs']);
            const delayMs = await this._scheduleProcessRestart({ cwd: rootDir, entryArgs, delayMs: params.delayMs });
            return {
                restarted: true,
                updated: true,
                fromVersion: before.runningVersion,
                toVersion: after.latestVersion,
                delayMs,
                status: after,
            };
        })();
        this._versionUpdateInFlight = run;
        try {
            return await run;
        }
        catch (err) {
            console.error('[version_update_restart]', err);
            throw err;
        }
        finally {
            if (this._versionUpdateInFlight === run)
                this._versionUpdateInFlight = null;
        }
    }

    async _scheduleProcessRestart({ cwd = process.cwd(), entryArgs, delayMs: rawDelay, env: rawEnv } = {}) {
        const delayMs = Math.max(1500, Math.min(10000, Number(rawDelay) || 2500));
        const extraEnv = sanitizeRestartEnv(rawEnv);
        if (process.env.WORK_WATCHDOG === '1') {
            const reqFile = rootSystemPath(cwd, 'restart-request.json');
            fs.mkdirSync(path.dirname(reqFile), { recursive: true });
            fs.writeFileSync(reqFile, JSON.stringify({
                reason: 'server_restart', time: Date.now(),
                ...(Object.keys(extraEnv).length ? { env: extraEnv } : {}),
            }), 'utf8');
            setTimeout(() => process.exit(75), delayMs).unref?.();
            return delayMs;
        }
        const { spawn } = await import('node:child_process');
        const env = { ...process.env, ...extraEnv };
        delete env.NODE_OPTIONS;
        const args = Array.isArray(entryArgs) && entryArgs.length
            ? entryArgs
            : (process.argv.slice(1).length ? process.argv.slice(1) : ['run.mjs']);
        const helper = `
            const fs = await import('node:fs');
            const path = await import('node:path');
            const { spawn } = await import('node:child_process');
            const pid = Number(process.argv[1]);
            const cwd = process.argv[2];
            const env = JSON.parse(process.argv[3]);
            const entryArgs = JSON.parse(process.argv[4]);
            for (let i = 0; i < 300; i++) {
                try { process.kill(pid, 0); }
                catch { break; }
                await new Promise(r => setTimeout(r, 200));
            }
            const log = fs.openSync(path.join(cwd, 'work-restart.log'), 'a');
            const child = spawn(process.execPath, entryArgs, {
                cwd, env, detached: true, stdio: ['ignore', log, log],
            });
            child.unref();
        `;
        spawn(process.execPath, ['--input-type=module', '-e', helper,
            String(process.pid), cwd, JSON.stringify(env), JSON.stringify(args)], {
            detached: true, stdio: 'ignore', env,
        }).unref();
        setTimeout(() => process.exit(0), delayMs).unref?.();
        return delayMs;
    }

    /**
     * Отложенный штатный перезапуск процесса WORK (например после правки ядра sources/).
     * Работает как в DEV_MODE, так и в обычном режиме; доступен только BOSS корневого WORK.
     */
    async restart_server(params = {}) {
        const uid = $class.resolveUid(params);
        if (!uid)
            throw new Error('Доступ запрещён');
        const roles = await this.roles(params).catch(() => []);
        if (!roles.includes('BOSS'))
            throw new Error('Доступ запрещён');
        const extraEnv = sanitizeRestartEnv(params.env);
        const delayMs = await this._scheduleProcessRestart({ delayMs: params.delayMs, env: extraEnv });
        return { scheduled: true, delayMs, env: Object.keys(extraEnv) };
    }
}
$server.type_chain = Object.create(null);
Object.assign($server.prototype, authMethods, serverDistroMethods, serverMetricsMethods, serverAutostartMethods);
globalThis.$server = $server;
