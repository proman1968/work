/**
 * Шлюз вызова методов элементов извне (HTTP, агент, узлы сети).
 * Снаружи доступно только объявленное: метод/геттер ядра из реестра MEMBERS с уровнем доступа,
 * методы из class.js (DATA, `$method`) — уровень из `ACCESS` class.js, по умолчанию `call`.
 * Сеттеры, внутренние (`_…`, `#…`) и служебные члены недоступны никогда.
 *
 * Уровни:
 *  - public — без проверок (вход, регистрация, публичный ключ push);
 *  - user   — только вошедший субъект;
 *  - read   — право чтения элемента (canSee; для класса — allowAccess: он сам или вложенный виден);
 *  - call   — read + защита от CSRF (методы class.js / `$method` проверяют остальное сами);
 *  - write  — вошедший субъект + защита от CSRF; точное право записи проверяет сам метод;
 *  - boss   — защита от CSRF + BOSS.
 */
import { getPublicOrigin } from '../../host/config.js';
import { FS } from '../index.js';
import { DEV_MODE } from '../../host/config.js';
import { audit } from './audit.js';
import { DATA_METHODS } from '../../data/api.js';
import { TRAINER_METHODS } from '../../modules/trainer/index.js';
import { LICENSE_METHODS } from '../../modules/license/index.js';
import { SUPPORT_METHODS } from '../../modules/support/index.js';
import { NODE_FEDERATION_METHODS } from '../../modules/nodes/outbox.js';
import { NOTIFY_METHODS } from '../../modules/notify/index.js';
import { INVITE_METHODS } from './invites.js';
import { HTTP_ROUTE_METHODS } from '../../host/http-routes.js';

export const LEVEL = Object.freeze({ PUBLIC: 'public', AUTH: 'user', READ: 'read', CALL: 'call', WRITE: 'write', BOSS: 'admin' });

const ACCESS_DENIED = 'Доступ запрещён';

const L = LEVEL;
/** Реестр членов ядра, доступных снаружи. Всё, чего здесь нет, у классов ядра вызвать нельзя. */
export const MEMBERS = Object.freeze({
    // вход и публичное
    user_register_start: L.PUBLIC, user_register_process: L.PUBLIC, user_register_finish: L.PUBLIC,
    user_login_start: L.PUBLIC, user_login_finish: L.PUBLIC, user_exit: L.PUBLIC,
    user_login_appeal_challenge: L.PUBLIC, user_appeal_disabled: L.PUBLIC,
    user_bind_phone_start: L.AUTH, user_bind_phone_finish: L.AUTH,
    get_public_vapid: L.PUBLIC, support_contact_info: L.PUBLIC,
    // чтение
    info: L.READ, load: L.READ, download: L.READ, read_text: L.READ, get_imports: L.READ, office_load: L.READ, can_write: L.READ,
    get_schema: L.READ, services_schema: L.READ, handlers: L.READ, manifest: L.READ,
    find_text: L.READ, find_item: L.READ, readme_merged: L.READ,
    semantic_search: L.READ, search: L.READ, query_objects: L.READ, rag_status: L.READ,
    logs: L.READ, logs_dates: L.READ, log_files: L.READ, read_log_bodies: L.READ,
    read_log_entry: L.READ, log_index: L.READ, chatSource: L.READ,
    chat_thread_open: L.CALL, chat_threads_list: L.READ, chat_messages_list: L.READ,
    chat_send: L.CALL, chat_mark_read: L.CALL, chat_action: L.WRITE, chat_edit: L.CALL, chat_delete: L.CALL, chat_unread_summary: L.AUTH, visible_contacts: L.AUTH, my_scope: L.AUTH,
    chat_tasks_panel: L.READ, chat_task_pin: L.CALL, user_active_tasks: L.AUTH,
    mail_accounts: L.READ, mail_list: L.READ, mail_read: L.READ,
    mail_draft_save: L.WRITE, mail_send: L.WRITE, mail_state: L.WRITE, mail_refresh: L.WRITE,
    calendar_list: L.READ, calendar_save: L.WRITE,
    agent_rules_list: L.READ, agent_rule_save: L.WRITE, agent_schedule_save: L.WRITE, agent_proactivity_save: L.WRITE, agent_audit_run: L.WRITE, agent_escalation_decide: L.WRITE, agent_approvals_batch: L.WRITE,
    agent_system_get: L.READ, agent_system_save: L.WRITE, agent_mcp_get: L.READ, agent_mcp_save: L.WRITE, agent_mcp_inspect: L.READ, agent_docs_list: L.READ, agent_doc_save: L.WRITE, agent_doc_toggle: L.WRITE, agent_doc_remove: L.WRITE, agent_skills_registry: L.READ, agent_skill_transfer: L.WRITE, static_secrets_get: L.BOSS, agent_available_classes: L.READ, agent_structures_list: L.READ, agent_network_nodes: L.READ, agent_staff_context: L.READ, agent_base_module_install: L.BOSS, agent_base_class_create: L.BOSS, agent_tasks_list: L.READ,
    security_update: L.WRITE, delegate_update: L.WRITE,
    roles: L.READ, is_real_boss: L.READ, members: L.READ, is_data_type: L.READ, reset: L.READ,
    work_zone: L.READ, role_access_info: L.READ, staff_tree: L.READ, structure_tree: L.READ,
    data_access: L.READ, link_tree: L.READ, search_tree: L.AUTH, smart_search: L.AUTH, ai_overview: L.AUTH,
    voice_config: L.READ, dot_look: L.READ, voice_speak: L.CALL, voice_transcribe: L.CALL, voice_interim: L.CALL, voice_set_prefs: L.AUTH,
    // геттеры (свойства и списки)
    size: L.READ, METADATA: L.READ, type: L.READ, type_chain: L.READ, label: L.READ, icon: L.READ,
    id: L.READ, name: L.READ, path: L.READ, short: L.READ, online: L.READ, onlineTabs: L.READ, lastSeen: L.READ, lastModified: L.READ,
    isInherit: L.READ, isCustom: L.READ, time: L.READ, history: L.READ, status: L.READ,
    items: L.READ, entries: L.READ, files: L.READ, folders: L.READ, children: L.READ,
    users: L.READ, bosses: L.READ,
    allBosses: L.READ, assignedUsers: L.READ, declared_roles: L.READ, data_types: L.READ, messengerBot: L.READ,
    inherit_ancestor: L.READ, ancestor: L.READ, tilde: L.READ, contentType: L.READ,
    $parent: L.READ, $owner: L.READ, $class: L.READ, $folder: L.READ, $users: L.READ,
    types: L.READ, system_types: L.READ, allowed_child_types: L.READ,
    // вошедший
    proxy: L.AUTH, node_grants: L.AUTH, mcp_token_create: L.AUTH, mcp_token_list: L.AUTH, mcp_token_revoke: L.AUTH,
    store_push_subscription: L.AUTH, remove_push_subscription: L.AUTH, agent_default_model: L.AUTH, agent_chat_models: L.AUTH, agent_ai_status: L.AUTH,
    user_settings_get: L.AUTH, user_settings_save: L.AUTH,
    agent_task_prepare: L.AUTH, user_secrets_list: L.AUTH, user_secrets_delete: L.AUTH,
    user_permissions_list: L.AUTH, user_permissions_delete: L.AUTH,
    // сеть WORK
    network_graph: L.READ, remote: L.WRITE, node_add: L.BOSS, node_refresh: L.BOSS,
    network_discover: L.BOSS, network_publish: L.BOSS,
    // запись (точное право — внутри метода)
    save_file: L.WRITE, save_files: L.WRITE, save_includes: L.WRITE, save_message: L.WRITE, office_save: L.WRITE,
    append_log_includes: L.WRITE, save: L.WRITE, edit: L.WRITE, edit_file: L.WRITE,
    ensure_folder: L.WRITE, create: L.WRITE, create_specs: L.READ, create_inherit_candidates: L.READ, create_user: L.BOSS, write_to_stream: L.WRITE, close_write_stream: L.WRITE,
    plugin_clients: L.AUTH, plugin_actions: L.AUTH, call_ice_servers: L.AUTH,
    restore_from_history: L.WRITE,
    // учётное ядро (sources/data/api.js): точное право — внутри метода
    ...Object.fromEntries(Object.entries(DATA_METHODS).map(([name, m]) => [name, m.level])),
    // локальные модели Hugging Face и дообучение Unsloth (sources/modules/trainer/index.js)
    ...Object.fromEntries(Object.entries(TRAINER_METHODS).map(([name, m]) => [name, m.level])),
    // лицензирование ПАК WORK (sources/modules/license/index.js)
    ...Object.fromEntries(Object.entries(LICENSE_METHODS).map(([name, m]) => [name, m.level])),
    // служба поддержки и Remote Desktop (sources/modules/support/index.js) и федерация /NODES (outbox.js)
    ...Object.fromEntries(Object.entries(SUPPORT_METHODS).map(([name, m]) => [name, m.level])),
    ...Object.fromEntries(Object.entries(NODE_FEDERATION_METHODS).map(([name, m]) => [name, m.level])),
    // каналы уведомлений Telegram / MAX (sources/modules/notify/index.js)
    ...Object.fromEntries(Object.entries(NOTIFY_METHODS).map(([name, m]) => [name, m.level])),
    // одноразовые приглашения пользователей на рабочие места (sources/server/access/invites.js)
    ...Object.fromEntries(Object.entries(INVITE_METHODS).map(([name, m]) => [name, m.level])),
    // виртуальные хосты и HTTP/WS-точки модулей (sources/host/http-routes.js)
    ...Object.fromEntries(Object.entries(HTTP_ROUTE_METHODS).map(([name, m]) => [name, m.level])),
    send_push_notification: L.WRITE,
    // администрирование
    delete: L.BOSS, npm: L.BOSS, restart_normal: L.BOSS, restart_server: L.BOSS, read_secret: L.BOSS,
    save_secret: L.BOSS, clear_rag: L.BOSS, security_log: L.BOSS, agent_panel: L.BOSS,
    set_enabled: L.BOSS, set_disabled: L.BOSS, export_archive: L.BOSS, import_archive: L.BOSS,
    export_class: L.BOSS, inspect_archive: L.BOSS, update_from_archive: L.BOSS, create_from_archive: L.BOSS,
    delete_log_entry: L.WRITE,
    distro_info: L.READ, export_distro: L.READ, version_status: L.READ, version_update_restart: L.BOSS,
    metrics_snapshot: L.READ, metrics_log_tail: L.READ, supervisor_status: L.READ, heap_snapshot: L.BOSS, heap_summary: L.BOSS, heap_summary_last: L.BOSS,
    autostart_status: L.BOSS, autostart_install: L.BOSS,
    sms_settings_get: L.BOSS, sms_settings_save: L.BOSS, sms_settings_test: L.BOSS,
    mail_settings_get: L.BOSS, mail_settings_save: L.BOSS, mail_settings_test: L.BOSS,
});

/** Никогда не вызываются снаружи, даже если объявлены в class.js. */
const DENY = new Set([
    'constructor', 'prototype', '__proto__', 'then', 'toJSON', 'valueOf', 'toString', 'hasOwnProperty',
    'init', 'inherit', 'importScript', 'execute', 'assertAccess', 'canSee', 'canWrite', 'allowAccess',
    'areaOf', 'resolveZone', 'fire', 'listen', 'unlisten', 'debounce', 'async', 'DATA', 'ACCESS',
    'signIn', 'get_session', 'sessions', 'settings', 'fs', 'fsp', 'http', 'https', 'mime',
    'real_dir', 'real_source', 'dir', 'write_streams', 'keys', 'credentials', 'pageHTML', 'testerHTML',
    'principalId', 'isRegistry',
]);

const NAME_RE = /^[A-Za-z$][\w$]*$/;

let coreProtos = null;
function isCoreProto(proto) {
    if (!coreProtos) {
        coreProtos = new Set();
        for (const C of [FS.$folder, FS.$class, FS.$file, FS.$handler, FS.$trigger, FS.$method, FS.$timer, FS.$user, FS.$node, globalThis.$server])
            if (C?.prototype)
                coreProtos.add(C.prototype);
        let p = FS.$folder?.prototype && Object.getPrototypeOf(FS.$folder.prototype);
        while (p && p !== Object.prototype) {
            coreProtos.add(p);
            p = Object.getPrototypeOf(p);
        }
    }
    return coreProtos.has(proto);
}

const EFFECT_VALUES = new Set(['read', 'probe', 'outbound', 'write']);

/** Декларативный характер действия метода из метаданных класса (`EFFECTS`) или `$method` (`effect`). */
function normalizeEffect(value) {
    const effect = String(value || '').trim().toLowerCase();
    return EFFECT_VALUES.has(effect) ? effect : null;
}

function declaredEffect(item, name, fn) {
    return normalizeEffect(item?.DATA?.EFFECTS?.[name])
        || normalizeEffect(fn?.$effect)
        || null;
}

/**
 * Найти член элемента и его уровень доступа.
 * @returns {{kind: 'method'|'getter'|'value', level: string, effect?: string, call: Function} | null}
 */
export function resolveMember(item, name) {
    if (typeof name !== 'string' || !NAME_RE.test(name) || name[0] === '_' || DENY.has(name))
        return null;
    let owner = item;
    let desc;
    while (owner && !desc) {
        desc = Object.getOwnPropertyDescriptor(owner, name);
        if (!desc)
            owner = Object.getPrototypeOf(owner);
    }
    if (!desc) {
        // члены class.js, отдаваемые через Reactor-прокси (нет дескриптора на цепочке)
        let value;
        try { value = item?.[name]; } catch { value = undefined; }
        if (typeof value !== 'function' || name[0] === '$' || MEMBERS[name])
            return null;
        const declared = item?.DATA?.ACCESS?.[name];
        const level = Object.values(LEVEL).includes(declared) ? declared : L.CALL;
        const autoFix = item?.DATA?.AUTO_FIX?.[name] === true;
        const effect = declaredEffect(item, name, value);
        return { kind: 'method', level, autoFix, ...(effect ? { effect } : {}), call: (params, post) => value.call(item, params, post) };
    }
    const own = owner === item;
    let level = MEMBERS[name];
    // 7.2б (S4 / R11): если class.js переопределил собственным методом имя из MEMBERS с уровнем READ
    // (например get_schema / members) без явного ACCESS: { [name]: 'read' } — это прикладной вызов CALL, а не чтение ядра
    if (level === L.READ && (own || !isCoreProto(owner)) && typeof desc.value === 'function') {
        const declared = item?.DATA?.ACCESS?.[name];
        level = Object.values(LEVEL).includes(declared) ? declared : L.CALL;
    }
    if (!level) {
        if (own || !isCoreProto(owner)) {
            // методы из class.js (DATA / $method) и прикладных подклассов
            if (name[0] === '$')
                return null;
            const declared = item?.DATA?.ACCESS?.[name];
            level = Object.values(LEVEL).includes(declared) ? declared : (desc.get ? L.READ : L.CALL);
        }
        // геттер ядра — чтение (результат снаружи всё равно фильтруется по правам); методы — только из реестра
        else if (desc.get && name[0] !== '$')
            level = L.READ;
        else
            return null;
    }
    if (typeof desc.value === 'function') {
        const autoFix = Boolean((own || !isCoreProto(owner)) && item?.DATA?.AUTO_FIX?.[name] === true);
        const effect = declaredEffect(item, name, desc.value);
        return { kind: 'method', level, autoFix, ...(effect ? { effect } : {}), call: (params, post) => desc.value.call(item, params, post) };
    }
    if (desc.get)
        return { kind: 'getter', level, call: () => desc.get.call(item) };
    if ('value' in desc && own && MEMBERS[name])
        return { kind: 'value', level, call: () => desc.value };
    return null;
}

function stripDefaultPort(hostVal) {
    const s = String(hostVal || '').trim().toLowerCase();
    if (!s)
        return '';
    return s.replace(/:(?:80|443)$/, '');
}

function isLoopbackRemote(request) {
    const addr = String(request?.socket?.remoteAddress || request?.connection?.remoteAddress || '').trim();
    return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

/** Запрос пришёл со своей страницы: клиент WORK всегда шлёт X-WORK-WSID; кросс-сайт так не может без CORS. */
export function isSameOriginRequest(request) {
    const h = request?.headers;
    if (!h)
        return true; // не HTTP (внутренний вызов)
    const site = String(h['sec-fetch-site'] || '').trim().toLowerCase();
    if (site && site !== 'same-origin' && site !== 'none')
        return false;
    const rawHost = String(h.host || h[':authority'] || '').trim();
    const fwdHost = String(h['x-forwarded-host'] || '').split(',')[0].trim();
    const normHost = stripDefaultPort(rawHost);
    const normFwd = stripDefaultPort(fwdHost);
    const isProxied = isLoopbackRemote(request) || Boolean(h['x-forwarded-proto'] && h['x-work-wsid'] !== undefined);
    const isSameSiteWithWsid = Boolean(site === 'same-origin' && h['x-work-wsid'] !== undefined);
    let matchesPublic = false;
    const pub = getPublicOrigin();
    if (pub && h['x-work-wsid'] !== undefined) {
        try {
            const pubHost = stripDefaultPort(new URL(pub).host);
            if (h.origin) {
                matchesPublic = stripDefaultPort(new URL(h.origin).host) === pubHost;
            }
        } catch { /* ignore */ }
    }
    if (h.origin) {
        try {
            const originHost = stripDefaultPort(new URL(h.origin).host);
            const matchesHost = Boolean(normHost && originHost === normHost);
            const matchesFwd = Boolean(isProxied && normFwd && originHost === normFwd);
            if (!matchesHost && !matchesFwd && !isSameSiteWithWsid && !matchesPublic)
                return false;
        }
        catch { return false; }
    }
    return !!(h['x-work-wsid'] !== undefined || site === 'same-origin' || h.origin);
}

function deny(item, name, params, reason) {
    audit('deny', { path: item?.path, method: name, reason, params });
    if (reason === 'csrf')
        console.warn(`[security] CSRF deny on ${item?.path || '/'}?${name}`);
    throw new Error(ACCESS_DENIED);
}

/** Может ли субъект читать элемент (для фильтрации списков и проверки уровня read). */
export async function canRead(item, params) {
    if (!(item instanceof FS.$folder))
        return true;
    if (item instanceof FS.$class)
        return !!(await item.allowAccess(params));
    try {
        await item.assertAccess(params, FS.$class.ACCESS_LEVEL.READ);
        return true;
    }
    catch {
        return false;
    }
}

/** Проверить уровень до вызова. */
export async function authorize(item, name, level, params, ctx = {}) {
    const uid = FS.$class.resolveUid(params);
    const needsCsrf = level === L.CALL || level === L.WRITE || level === L.BOSS;
    // подписанный запрос узла сети — намерение доказано подписью, cookie не участвуют
    const signed = params?.session?.principal?.kind === 'node';
    if (needsCsrf && ctx.transport === 'http' && !signed && !isSameOriginRequest(ctx.request))
        deny(item, name, params, 'csrf');
    switch (level) {
        case L.PUBLIC:
            return;
        case L.AUTH:
            if (!DEV_MODE && !uid && params?.session)
                deny(item, name, params, 'anonymous');
            return;
        case L.READ:
        case L.CALL:
            if (!(await canRead(item, params)))
                deny(item, name, params, 'read');
            return;
        case L.WRITE:
            if (!DEV_MODE && !uid && params?.session && params.session.$user !== globalThis.WORK)
                deny(item, name, params, 'anonymous');
            return;
        case L.BOSS:
            try {
                await item.assertAccess(params, FS.$class.ACCESS_LEVEL.BOSS);
            }
            catch {
                deny(item, name, params, 'admin');
            }
            audit('admin', { path: item?.path, method: name, params });
            return;
        default:
            deny(item, name, params, 'level');
    }
}

/**
 * Вызвать член элемента от имени субъекта params.session.
 * @param {object} item
 * @param {string} name Метод или свойство
 * @param {object} params Параметры вызова (session, role, …)
 * @param {object} [ctx] {transport: 'http'|'agent'|'node', request, post}
 */
export async function invoke(item, name, params = {}, ctx = {}) {
    if ('skipAccess' in params)
        delete params.skipAccess;   // внутренний флаг ядра (query/read_link), извне не задаётся
    const member = resolveMember(item, name);
    if (!member) {
        if (name && name in (item || {}))
            deny(item, name, params, 'not exposed');
        throw new Error(`Unknown method "${name}" for:<br>${item?.path}`);
    }
    await authorize(item, name, member.level, params, ctx);
    return member.call(params, ctx.post);
}

/** Проверить шаги пути `@свойство` (get_item отдаёт item[prop]) — только разрешённые на чтение. */
export function assertPathProps(path) {
    for (const raw of String(path || '').split('/')) {
        if (raw[0] !== '@')
            continue;
        const name = raw.slice(1);
        if (!name)
            continue;
        if (!NAME_RE.test(name) || name[0] === '_' || DENY.has(name))
            throw new Error(ACCESS_DENIED);
        const level = MEMBERS[name];
        if (level) {
            if (level !== L.READ && level !== L.PUBLIC)
                throw new Error(ACCESS_DENIED);
            continue;
        }
        // не объявленный метод ядра — запрещён; геттер — чтение; иное имя — ребёнок `@…` или член class.js
        if (coreMemberKind(name) === 'method')
            throw new Error(ACCESS_DENIED);
    }
}

function coreMemberKind(name) {
    for (const C of [FS.$class, FS.$file, FS.$user, FS.$node, globalThis.$server]) {
        let p = C?.prototype;
        while (p && p !== Object.prototype) {
            const d = Object.getOwnPropertyDescriptor(p, name);
            if (d)
                return d.get ? 'getter' : 'method';
            p = Object.getPrototypeOf(p);
        }
    }
    return null;
}

/** Оставить в списке только видимое субъекту (в режиме отладки DEV_MODE — видно всё, кроме фильтра ролей/allowUse у $handler). */
export async function visibleOnly(list, params) {
    if (!Array.isArray(list))
        return list;
    if (DEV_MODE || !params?.session) {
        if (!list.some(it => it instanceof FS.$handler))
            return list;
        const out = [];
        for (const it of list) {
            if (it instanceof FS.$handler && !params?._forHandlersMerge) {
                if (!(await it._roleAllowed(params)))
                    continue;
                if (!(await it._usable(params?.$context, params)))
                    continue;
            }
            out.push(it);
        }
        return out;
    }
    const out = [];
    for (const it of list)
        if (await canRead(it, params))
            out.push(it);
    return out;
}
