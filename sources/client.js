import "../oda/oda.js";
import "../oda/components/containers/containers.js";
import * as CORE from "./client/index.js";
import { Reactor } from "./reactor.js";
class WORK_ServerError extends Error {
    constructor(message, { status = 0, code = '', sessionState = '' } = {}) {
        super(message);
        this.name = 'WORK_ServerError';
        this.status = status;
        this.code = code;
        this.sessionState = sessionState;
    }
}
window.CORE = CORE;
ODA({is: 'item-control',
    $item: {
        $def: null,
        // set(n) {
        //     n?.addEventListener?.('changed', e => {
        //         // this.isChanged = true;
        //         this.render();
        //     })
        // }
        set(n) { /* значение кэширует Reactor.set; подписка на изменения — в attached() */ },
    },
    /** Плагин-источник формы (передаётся work-form/work-subview-container по pluginPath). */
    pluginSource: {
        $def: null,
        set(n) { /* значение кэширует Reactor.set */ },
    },
    get isChanged(){
        return this.$item?.isChanged;
    },
    $handler: Object,
    iconSize: 24,
    save() {
        return this.$item?.save();
    },
    $public:{
        get icon(){
            return this.$item?.icon;
        },
        get label(){
            return this.$item?.label;
        }
    },
    get $saveKey(){
        return this.$item?.short
    }
});
const _ODA = ODA;
globalThis.ODA = function(prototype, url){
    if(prototype.is)
        return _ODA(prototype);
    prototype.is = 'item-' + (prototype.id || url.split('/').pop().split('.').shift());
    return WORK(prototype)
}
for(let key in _ODA){
    globalThis.ODA[key] = _ODA[key]
}
globalThis.WORK = function (prototype = {}){
    if(!Array.isArray(prototype.extends))
        prototype.extends = (prototype.extends || '').split(',').map(i=>i.trim()).filter(Boolean);
    else
        prototype.extends = prototype.extends.filter(i => typeof i === 'string').map(i => i.trim()).filter(Boolean);
    if (!prototype.extends.includes('item-control'))
        prototype.extends.unshift('item-control');
    return ODA(prototype);
}
WORK.genGUID = CORE.$item.genGUID;
WORK.$item = CORE.$item;
WORK.wsEvents ??= new EventTarget();
WORK.aiEvents ??= new EventTarget();
WORK.ServerError = WORK_ServerError;
WORK.classifyError = function (err) {
    if (!err)
        return 'transient';
    const code = String(err.code || '').toUpperCase();
    const msg = String(err.message || err || '');
    if (code === 'SESSION_RESET')
        return 'session';
    if (code === 'NOT_FOUND' || err.status === 404 || /item[s]?\s+"[^"]*"\s+not found|\benoent\b|не найден|удален|удалён/i.test(msg))
        return 'not_found';
    if (code === 'ACCESS_DENIED' || err.status === 403 || /нет доступа|доступ запрещ|access denied|forbidden/i.test(msg))
        return 'access';
    return 'transient';
};
/** Контракт: fetch_item → $item (info) или reject с типизированной ошибкой. */
WORK.fetch_item = function (path = '/', method = 'info', params = {}) {
    method = method || 'info';
    let url = location.origin + path;
    return WORK.fetch(url, method, params).then(data => {
        WORK.lastGetItemError = null;
        return WORK.__bind(data, path);
    }).catch(error => {
        WORK.lastGetItemError = error;
        throw error;
    });
};
/** Контракт: get_item → всегда $item (info) или null. Контент файла — явно 'load' или item.load(). */
WORK.get_item = function (path = '/', method = 'info', params = {}) {
    return WORK.fetch_item(path, method, params).catch(() => null);
};
let fetches = {};
const DEFAULT_GET_TIMEOUT_MS = 30_000;
const DEFAULT_POST_TIMEOUT_MS = 120_000;

WORK.fetch = function (url, method = '', params = {}, postObject) {
    const origUrl = url;
    const origPostObject = postObject;
    const rawParams = (params && typeof params === 'object') ? params : {};
    let { contentType, timeoutMs, signal: externalSignal, _sessionRetried, ...queryParams } = rawParams;
    url = encodeURI(url + (method ? '?' + method : ''));
    url += Object.keys(queryParams).reduce((res, p) => {
        let val = queryParams[p];
        if (val !== undefined && val !== null && val !== '')
            res += ((res || method) ? '&' : '?') + encodeURIComponent(p) + '=' + encodeURIComponent(val);
        return res;
    }, '');
    let options = { method: 'GET' };
    options.headers = {
        'X-WORK-WSID': WORK.wsid
    };
    const isBinaryUpload = Boolean(postObject && ((typeof FormData !== 'undefined' && postObject instanceof FormData) || postObject instanceof ArrayBuffer));
    if (postObject) {
        if (!contentType && !(typeof FormData !== 'undefined' && postObject instanceof FormData)) {
            if (postObject instanceof ArrayBuffer)
                contentType = 'application/octet-stream';
            else if (typeof postObject === 'object') {
                postObject = JSON.stringify(postObject);
                contentType = 'application/json';
            }
            else if (typeof postObject === 'string')
                contentType = 'text/plain';
        }
        else if (typeof FormData !== 'undefined' && postObject instanceof FormData)
            contentType = '';
        options.method = 'POST';
        options.body = postObject;

        if (contentType)
            options.headers['Content-Type'] = contentType;
    }

    const effectiveTimeout = timeoutMs !== undefined
        ? Number(timeoutMs)
        : (isBinaryUpload ? 0 : (postObject ? DEFAULT_POST_TIMEOUT_MS : DEFAULT_GET_TIMEOUT_MS));

    const bypassDedup = Boolean(postObject || externalSignal || timeoutMs !== undefined || _sessionRetried);
    const runFetch = () => new Promise((resolve, reject) => {
        queueMicrotask(async () => {
            let controller = null;
            let timerId = null;
            let timedOut = false;
            const onExternalAbort = () => {
                try { controller?.abort(); } catch { /* ignore */ }
            };
            if (typeof AbortController !== 'undefined' && ((Number.isFinite(effectiveTimeout) && effectiveTimeout > 0) || externalSignal)) {
                controller = new AbortController();
                options = { ...options, signal: controller.signal };
                if (externalSignal) {
                    if (externalSignal.aborted)
                        controller.abort();
                    else
                        externalSignal.addEventListener?.('abort', onExternalAbort, { once: true });
                }
                if (Number.isFinite(effectiveTimeout) && effectiveTimeout > 0) {
                    timerId = setTimeout(() => {
                        timedOut = true;
                        try { controller.abort(); } catch { /* ignore */ }
                    }, effectiveTimeout);
                }
            }
            try {
                let response = await fetch(url, options);
                switch (response.status) {
                    case 204: {
                        // 204 No Content — нет тела для парсинга
                        resolve(null);
                    } break;
                    case 302:
                    case 200: {
                        let content_type_header = response.headers.get('Content-Type');
                        let res = content_type_header ? content_type_header.split(';')[0] : content_type_header;
                        switch (res) {
                            case 'application/x.odant.async':
                            case 'application/x.odant.async+json':
                            case 'text/x-json':
                            case 'application/json':
                                resolve(await response.json());
                                break;
                            case 'text/cmd':
                            case 'text/css':
                            case 'text/csv':
                            case 'text/javascript':
                            case 'application/javascript':
                            case 'text/php':
                            case 'text/html':
                            case 'text/plain':
                            case 'text/xml':
                            case 'text/msg':
                            case 'text/markdown':
                            case 'text/calendar':
                            case 'image/svg+xml':
                                resolve(await response.text());
                                break;
                            default: {
                                resolve(await response.blob());
                            }
                        }
                    } break;
                    default: {
                        let text = await response.text();
                        const errCode = String(response.headers?.get?.('X-Work-Error-Code') || '').trim();
                        const sessionState = String(response.headers?.get?.('X-Work-Session-State') || '').trim();
                        const isAuthMethod = /^(user_login_|user_exit|user_register_)/.test(String(method || ''));
                        const isSessionDesync = Boolean(
                            !isAuthMethod
                            && !_sessionRetried
                            && WORK.uid
                            && !WORK._accountDisabled
                            && (errCode === 'SESSION_RESET'
                                || ((errCode === 'ACCESS_DENIED' || /нет доступа|доступ запрещ/i.test(text))
                                    && (sessionState === 'reset' || sessionState === 'anonymous')))
                        );
                        const nowMs = Date.now();
                        const canSilentRelogin = !WORK._lastSilentReloginAt || (nowMs - WORK._lastSilentReloginAt >= 5000);
                        if (isSessionDesync && canSilentRelogin) {
                            WORK._lastSilentReloginAt = nowMs;
                            let relogged = false;
                            try {
                                await WORK.login(true);
                                relogged = true;
                            }
                            catch {
                                // перелогин не удался — вернём исходную ошибку
                            }
                            if (relogged) {
                                try {
                                    const retried = await WORK.fetch(origUrl, method, { ...rawParams, _sessionRetried: true }, origPostObject);
                                    resolve(retried);
                                    return;
                                }
                                catch (retryErr) {
                                    // Пробрасываем актуальную ошибку повторного запроса (например реальный 403/404)
                                    reject(retryErr);
                                    return;
                                }
                            }
                        }
                        const err = new WORK_ServerError(text, { status: response.status, code: errCode, sessionState });
                        const rawErrors = response.headers?.get?.('X-Work-Errors');
                        if (rawErrors) {
                            try { err.errors = JSON.parse(decodeURIComponent(rawErrors)); } catch { /* ignore */ }
                        }
                        throw err;
                    }
                }
            }
            catch (e) {
                if (timedOut) {
                    const tErr = new Error('Превышено время ожидания ответа сервера');
                    tErr.code = 'TIMEOUT';
                    reject(tErr);
                }
                else
                    reject(e);
            }
            finally {
                if (timerId)
                    clearTimeout(timerId);
                if (externalSignal)
                    externalSignal.removeEventListener?.('abort', onExternalAbort);
                if (!bypassDedup) {
                    fetches[url] = undefined;
                    delete fetches[url];
                }
            }
        });
    });
    if (bypassDedup)
        return runFetch();
    return fetches[url] ??= runFetch();
};

WORK.__bind = function (data, path = '') {
    if (typeof data === 'object' && data !== null) {
        if (Array.isArray(data))
            return data.map(d => WORK.__bind(d))
        // Запись лога (содержит logsFilePath) — не дескриптор узла дерева:
        // нельзя превращать её в CORE.$file по data.path, иначе затирается кэш самого файла и теряются поля лога
        if ((data?.type || data?.path) && !data?.logsFilePath) {
            if (!data.type) {
                const id = data.id || data.path?.split('/').pop() || '';
                data = {...data, id, type: id.includes('.') ? '$file' : '$folder'};
            }
            let key =  (path || data.path || (data.id + ':' + data.type)) + (data.reply?':reply':'');
            let item = CORE.$item.ITEMS[key];
            if (!item) {
                item = CORE.$item.ITEMS[key] = Reactor.activate(new (CORE[data.type] || CORE.$class)(data));
                WORK._subscribeWsPath?.(item.short || key);
            } else {
                Object.assign(item.DATA ??= {}, data);
                delete item.body;
            }
            for (let list of CORE.$item.LISTS) {
                let items = data[list];
                // пустой список из ответа — тоже знание (детей нет): без этого дерево
                // перезапрашивало бы @items у каждого пустого узла
                if (Array.isArray(items)) {
                    item[list] = WORK.__bind(items);
                }
            }
            return item;
        }
    }
    return Reactor.activate(data);
}



// Всплывающие окна — ODA (oda/components/containers): WORK подставляет свою оболочку item-popover и меню item-menu
ODA.popoverTag = 'item-popover';
ODA.menuTag = 'item-menu';
// Оболочки всплывающих окон WORK нужны на любой странице (диалоги/меню), не только в explorer/work-form.
for (const shellUrl of ['/~/lib//popover.js', '/~/lib//menu.js']) {
    import(shellUrl)
        .then((mod) => {
            const def = mod?.default;
            if (def && typeof def === 'object')
                return globalThis.ODA?.(def, shellUrl);
        })
        .catch((err) => console.warn('[ui shells]', shellUrl, err?.message || err));
}
for (const name of ['showPopover', 'showModal', 'showDialog', 'showMenu', 'showConfirm', 'showDropdown', 'showPrompt',
    'toast', 'notify', 'notifyError',
    'CancelError', 'popovers', 'popoverResolvers', 'closePopup', 'dismissTo', 'dismissToModal', 'dismissAbove', 'findPopover'])
    WORK[name] = ODA[name];

// Подавление нативного контекстного меню браузера везде, кроме полей ввода и выделенного текста
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('contextmenu', (e) => {
        if (e.defaultPrevented)
            return;
        const path = typeof e.composedPath === 'function' ? e.composedPath() : [e.target];
        const isEditableEl = (el) => {
            if (!el || typeof el !== 'object')
                return false;
            const tag = String(el.tagName || el.localName || '').toLowerCase();
            if (tag === 'input' || tag === 'textarea' || tag === 'select'
                || tag.endsWith('-input') || tag.startsWith('editor-')
                || tag === 'oda-text' || tag === 'oda-input' || tag === 'oda-textarea' || tag === 'work-prompt-bar')
                return true;
            if (el.isContentEditable)
                return true;
            const ce = el.getAttribute?.('contenteditable');
            return ce != null && ce !== 'false';
        };
        let isEditable = path.some(isEditableEl);
        if (!isEditable && typeof document.elementFromPoint === 'function') {
            let root = document;
            let hit = root.elementFromPoint(e.clientX, e.clientY);
            for (let i = 0; i < 12 && hit; i++) {
                if (isEditableEl(hit)) {
                    isEditable = true;
                    break;
                }
                const next = hit.shadowRoot?.elementFromPoint?.(e.clientX, e.clientY);
                if (!next || next === hit)
                    break;
                hit = next;
            }
        }
        if (!isEditable) {
            let act = document.activeElement;
            for (let i = 0; i < 12 && act; i++) {
                if (isEditableEl(act)) {
                    isEditable = true;
                    break;
                }
                act = act.shadowRoot?.activeElement || null;
            }
        }
        // if (!isEditable) {
        //     const sel = typeof window.getSelection === 'function' ? String(window.getSelection() || '').trim() : '';
        //     if (!sel)
        //         e.preventDefault();
        // }
    });
}
WORK.clearSessionCache = function () {
    for (const item of Object.values(CORE.$item.ITEMS)) {
        Reactor.cleanupDeps(item);
        if (item[R]?.cache)
            item[R].cache = {};
        for (const list of CORE.$item.LISTS)
            delete item[list];
    }
    for (const key of Object.keys(CORE.$item.ITEMS))
        delete CORE.$item.ITEMS[key];
};

WORK.syncAuthUI = async function () {
    WORK.USER = WORK.uid ? await WORK.get_$user(WORK.uid) : undefined;
    CORE.$file?.primeCurrentUserLabel?.();
    const explorer = window.explorer;
    if (!explorer)
        return;
    explorer._refreshLeftButtons?.();
    explorer.render?.();
};

/** Событие auth для подписчиков в той же вкладке + BroadcastChannel для других. */
WORK.authEvents ??= (typeof EventTarget !== 'undefined') ? new EventTarget() : null;

/**
 * Предпочитаемая роль на всё приложение: localStorage + рассылка окнам
 * (родитель и iframe), как авторизация. Эффективная роль каждого элемента
 * пересчитывается через item.syncRole().
 */
WORK.ROLE_KEY = 'work-role';
WORK.preferredRole = '';
try {
    globalThis.localStorage?.removeItem(WORK.ROLE_KEY);
}
catch {}
WORK.setPreferredRole = function (role) {
    role = String(role || '');
    WORK.preferredRole = role;
    try { globalThis.localStorage?.setItem(WORK.ROLE_KEY, role); } catch {}
    try { WORK.ROLE_CHANNEL?.postMessage({ role }); } catch {}
    Promise.resolve(WORK.applyRoleToItems()).finally(() => {
        try { WORK.authEvents?.dispatchEvent?.(new CustomEvent('role', { detail: { role } })); } catch {}
    });
};
WORK.applyRoleToItems = function () {
    const jobs = [];
    try {
        for (const item of Object.values(CORE.$item.ITEMS))
            if (item?.role && typeof item.syncRole === 'function')
                jobs.push(item.syncRole().catch(() => {}));
    } catch {}
    return Promise.all(jobs);
};
if (typeof BroadcastChannel !== 'undefined') {
    WORK.ROLE_CHANNEL ??= new BroadcastChannel(WORK.ROLE_KEY);
    WORK.ROLE_CHANNEL.addEventListener('message', (e) => {
        const role = String(e.data?.role || '');
        WORK.preferredRole = role;
        try { globalThis.localStorage?.setItem(WORK.ROLE_KEY, role); } catch {}
        Promise.resolve(WORK.applyRoleToItems()).finally(() => {
            try { WORK.authEvents?.dispatchEvent?.(new CustomEvent('role', { detail: { role } })); } catch {}
        });
    });
}
WORK.notifyAuth = function (payload = {}) {
    try { WORK.AUTH_CHANNEL?.postMessage(payload); } catch {}
    try {
        WORK.authEvents?.dispatchEvent(new CustomEvent('auth', { detail: payload }));
    } catch {}
};

WORK.onAuthChanged = function (payload = {}) {
    if (WORK._authReloading)
        return;
    const credUid = WORK.credentials?.uid || '';
    const newUid = payload.uid || '';
    if ((payload.reason === 'login' || payload.reason === 'register') && newUid && (!credUid || newUid === credUid)) {
        WORK.uid = newUid;
        WORK.syncAuthUI();
        try {
            WORK.authEvents?.dispatchEvent(new CustomEvent('auth', { detail: payload }));
        } catch {}
        return;
    }
    if (payload.reason === 'disabled') {
        WORK.clearSessionCache?.();
        WORK.uid = '';
        WORK.USER = undefined;
        WORK._accountDisabled = true;
        WORK._loginError = new Error('Учётная запись отключена администратором');
        WORK._loginPromise = null;
        WORK.syncAuthUI();
        try {
            WORK.authEvents?.dispatchEvent(new CustomEvent('auth', { detail: { uid: '', reason: 'disabled' } }));
            WORK.authEvents?.dispatchEvent(new CustomEvent('login-state', { detail: { pending: false, error: WORK._loginError, uid: '' } }));
        } catch {}
        return;
    }
    if (payload.reason === 'logout' && !newUid && !credUid) {
        WORK.uid = '';
        WORK.USER = undefined;
        WORK.syncAuthUI();
        try {
            WORK.authEvents?.dispatchEvent(new CustomEvent('auth', { detail: { uid: '', reason: 'logout' } }));
        } catch {}
        return;
    }
    WORK._authReloading = true;
    WORK.clearSessionCache();
    WORK.uid = newUid;
    WORK.USER = undefined;
    location.reload();
};

if (typeof BroadcastChannel !== 'undefined') {
    WORK.AUTH_CHANNEL ??= new BroadcastChannel('work-auth');
    WORK.AUTH_CHANNEL.addEventListener('message', (e) => {
        if (e.data)
            WORK.onAuthChanged(e.data);
    });
}

WORK.login = async function(force = false){
        let secure = ODA.LocalStorage.create('work-secure');
        let nextCreds = secure.getItem('credentials');
        let nextUid = nextCreds?.uid || '';
        if (!force && WORK._accountDisabled && WORK._disabledUid && WORK._disabledUid === nextUid) {
            return Promise.reject(WORK._loginError || new Error('Учётная запись отключена администратором'));
        }
        if (force || (WORK._disabledUid && WORK._disabledUid !== nextUid)) {
            WORK._accountDisabled = false;
            WORK._disabledUid = '';
        }
        if (window.top && window.top !== window) {
            try {
                if (force && typeof window.top.WORK?.login === 'function') {
                    const res = await window.top.WORK.login(true);
                    WORK.credentials = window.top.WORK.credentials || nextCreds;
                    WORK.uid = window.top.WORK.uid || '';
                    WORK.USER = window.top.WORK.USER;
                    WORK.userSettings = window.top.WORK.userSettings || WORK.userSettings;
                    WORK._userSettingsLoaded = Boolean(window.top.WORK._userSettingsLoaded);
                    WORK._loginError = null;
                    return res;
                }
                if (!force && window.top.WORK?.uid && (!nextUid || window.top.WORK.uid === nextUid)) {
                    WORK.credentials = window.top.WORK.credentials || nextCreds;
                    WORK.uid = window.top.WORK.uid;
                    WORK.USER = window.top.WORK.USER;
                    WORK.userSettings = window.top.WORK.userSettings || WORK.userSettings;
                    WORK._userSettingsLoaded = Boolean(window.top.WORK._userSettingsLoaded);
                    WORK._loginError = null;
                    return "Вход выполнен";
                }
                if (!force && window.top.WORK?._loginPromise && window.top.WORK?._loginTargetUid === nextUid) {
                    const res = await window.top.WORK._loginPromise;
                    WORK.credentials = window.top.WORK.credentials;
                    WORK.uid = window.top.WORK.uid || '';
                    WORK.USER = window.top.WORK.USER;
                    WORK.userSettings = window.top.WORK.userSettings || WORK.userSettings;
                    WORK._userSettingsLoaded = Boolean(window.top.WORK._userSettingsLoaded);
                    WORK._loginError = null;
                    return res;
                }
            }
            catch (err) {
                if (!err || err.name === 'SecurityError') { /* cross-origin fallback */ }
                else {
                    WORK._loginError = err;
                    throw err;
                }
            }
        }
        if ((!force || WORK._loginInProgress) && WORK._loginPromise && WORK._loginTargetUid === nextUid)
            return WORK._loginPromise;
        WORK._loginTargetUid = nextUid;
        WORK._loginError = null;
        WORK._loginInProgress = true;
        try {
            WORK.authEvents?.dispatchEvent?.(new CustomEvent('login-state', { detail: { pending: true, error: null } }));
        } catch {}
        const run = (async () => {
            try {
                WORK.credentials = nextCreds;
                let KEY = secure.getItem('KEY');
                let uid = WORK.credentials?.uid;
                if(uid && KEY){
                    const wsidBeforeLogin = WORK.wsid || '';
                    if (WORK.uid && WORK.uid !== uid)
                        await WORK.removeCurrentPushSubscription?.();
                    let challengeId = crypto.randomUUID();
                    const challenge = await WORK.fetch("/", 'user_login_start', { uid, challengeId});
                    KEY = Uint8Array.from(atob(KEY), c => c.charCodeAt(0));
                    let privateKey = await crypto.subtle.importKey("pkcs8", KEY, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, true, ["sign"]);
                    let signature = await crypto.subtle.sign({ name: "RSASSA-PKCS1-v1_5" }, privateKey, new TextEncoder().encode(challenge));
                    signature = WORK.arrayBufferToBase64(signature);
                    let pendingInviteToken = '';
                    try { pendingInviteToken = sessionStorage.getItem('work.pendingInviteToken') || ''; } catch { /* ignore */ }
                    const res = await WORK.fetch("/", 'user_login_finish' ,  { uid, time: WORK.credentials.time, challengeId}, {signature, ...(pendingInviteToken ? { inviteToken: pendingInviteToken } : {})});
                    if (pendingInviteToken) {
                        try { sessionStorage.removeItem('work.pendingInviteToken'); } catch { /* ignore */ }
                    }
                    const prevUid = WORK.uid || '';
                    const authChanged = !WORK._authNotifiedOnce || prevUid !== uid;
                    WORK.uid = uid;
                    WORK._accountDisabled = false;
                    WORK._disabledUid = '';
                    WORK._loginError = null;
                    WORK._anonExitSynced = false;
                    if (prevUid !== uid) {
                        for (const item of Object.values(CORE.$item.ITEMS || {})) {
                            if (item?.[R]?.cache)
                                item[R].cache = {};
                            delete item?.items;
                            item?.reset?.();
                        }
                    }
                    if (authChanged || !WORK.USER)
                        await WORK.syncAuthUI();
                    const isWsAlive = Boolean(WORK.connected || WORK._ws?.readyState === 1);
                    const isSelfOnline = Boolean(isWsAlive || WORK.USER?.DATA?.online);
                    const ownMatches = Object.values(CORE.$item.ITEMS || {}).filter(
                        i => i && (i === WORK.USER || (WORK.USER?.short && i.short === WORK.USER.short) || (i.id === uid && i.DATA?.isUser))
                    );
                    for (const ownTreeUser of ownMatches) {
                        Object.assign(ownTreeUser.DATA ??= {}, { online: isSelfOnline });
                        Reactor.invalidate(ownTreeUser, 'DATA');
                        Reactor.invalidate(ownTreeUser, 'online');
                        ownTreeUser.increaseVersion?.();
                        ownTreeUser.fire?.('changed', { path: ownTreeUser.short || WORK.USER?.short, initiator: uid, online: isSelfOnline });
                    }
                    window.explorer?._refreshLeftButtons?.();
                    await WORK.loadUserSettings?.();
                    WORK.loadPluginClients?.().catch(() => {});
                    WORK.refreshChatUnread?.();
                    if (WORK.wsid && WORK.wsid !== wsidBeforeLogin && typeof WORK.fetch === 'function')
                        (WORK.USER?.fetch ? WORK.USER.fetch('info', { reset: 1 }) : WORK.fetch('/', 'chat_unread_summary')).catch(() => {});
                    if (authChanged) {
                        WORK._authNotifiedOnce = true;
                        WORK.notifyAuth?.({ uid, reason: 'login' });
                    }
                    return res;
                }
                const hadAuth = Boolean(WORK.uid);
                const authChanged = !WORK._authNotifiedOnce || hadAuth;
                if (WORK.uid)
                    await WORK.removeCurrentPushSubscription?.();
                WORK.uid = '';
                WORK._pushSyncedUid = '';
                WORK._loginError = null;
                WORK.USER = undefined;
                WORK.userSettings = { chatSound: true, aiModel: '', pinnedUsers: [] };
                WORK._userSettingsLoaded = false;
                WORK.chatUnread = { total: 0, byThread: {}, byNode: {}, byPeer: {} };
                if (hadAuth || !WORK._anonExitSynced) {
                    WORK._anonExitSynced = true;
                    await WORK.fetch("/", 'user_exit', {}, {}).catch(() => {});
                }
                if (authChanged) {
                    await WORK.syncAuthUI();
                    WORK._authNotifiedOnce = true;
                    WORK.notifyAuth?.({ uid: '', reason: 'logout' });
                }
            }
            catch (err) {
                const errText = String(err?.message || err || '');
                if (/отключена администратором|account_disabled/i.test(errText)) {
                    WORK._accountDisabled = true;
                    WORK._disabledUid = nextUid;
                    WORK.uid = '';
                    WORK.USER = undefined;
                    WORK._loginError = new Error('Учётная запись отключена администратором');
                    WORK.syncAuthUI();
                    try {
                        WORK.authEvents?.dispatchEvent(new CustomEvent('auth', { detail: { uid: '', reason: 'disabled' } }));
                    } catch {}
                }
                else {
                    WORK._loginError = err;
                }
                if (WORK._loginPromise === run)
                    WORK._loginPromise = null;
                throw err;
            }
            finally {
                WORK._loginInProgress = false;
                try {
                    WORK.authEvents?.dispatchEvent?.(new CustomEvent('login-state', {
                        detail: { pending: false, error: WORK._loginError || null, uid: WORK.uid || '' }
                    }));
                } catch {}
            }
        })();
        WORK._loginPromise = run;
        return run;
}
WORK.applyChatReadLocal = function ({ threadId = '', kind = '', nodePath = '', peerId = '' } = {}) {
    const u = WORK.chatUnread;
    if (!u)
        return;
    let delta = 0;
    if (threadId && u.byThread?.[threadId]) {
        delta = Number(u.byThread[threadId]) || 0;
        delete u.byThread[threadId];
    }
    const normNode = nodePath ? String(nodePath).replace(/\/+$/, '') || '/' : '';
    if ((kind === 'twin' || normNode) && normNode && u.byNode?.[normNode]) {
        const prevNode = Number(u.byNode[normNode]) || 0;
        const drop = delta > 0 ? Math.min(prevNode, delta) : prevNode;
        if (!delta) delta = drop;
        const nextNode = prevNode - drop;
        if (nextNode > 0) u.byNode[normNode] = nextNode;
        else delete u.byNode[normNode];
    }
    if ((kind === 'dm' || peerId) && peerId && u.byPeer?.[peerId]) {
        const prevPeer = Number(u.byPeer[peerId]) || 0;
        const drop = delta > 0 ? Math.min(prevPeer, delta) : prevPeer;
        if (!delta) delta = drop;
        const nextPeer = prevPeer - drop;
        if (nextPeer > 0) u.byPeer[peerId] = nextPeer;
        else delete u.byPeer[peerId];
    }
    if (delta > 0)
        u.total = Math.max(0, (Number(u.total) || 0) - delta);
    WORK.chatEvents ??= new EventTarget();
    WORK.chatEvents.dispatchEvent(new CustomEvent('chat:read', { detail: { threadId, kind, nodePath: normNode, peerId } }));
};
WORK.refreshChatUnread = async function () {
    if (!WORK.uid || typeof WORK.fetch !== 'function')
        return null;
    try {
        const res = await WORK.fetch('/', 'chat_unread_summary');
        if (res && typeof res === 'object') {
            WORK.chatUnread = res;
            WORK.chatEvents ??= new EventTarget();
            WORK.chatEvents.dispatchEvent(new CustomEvent('chat:read', { detail: res }));
        }
        return res;
    }
    catch {
        return null;
    }
};
WORK.requestNotificationPermission = async function () {
    let result = false;
    switch (Notification.permission) {
        case 'granted': { result = true; } break;
        case 'default': {
            const permission = await Notification.requestPermission();
            result = permission === 'granted';
        } break;
    }
    return result;
}
WORK.getPublicVapid = async function () {
    let key = await WORK.fetch("/", 'get_public_vapid');
    key = WORK.urlBase64ToUint8Array(key);
    return WORK.arrayBufferToBase64(key);
}
function getPushDeviceId() {
    try {
        let id = globalThis.localStorage?.getItem('work.push.deviceId') || '';
        if (!id) {
            id = globalThis.crypto?.randomUUID?.() || (Date.now().toString(36) + '-' + Math.random().toString(36).slice(2));
            globalThis.localStorage?.setItem('work.push.deviceId', id);
        }
        return id;
    }
    catch {
        return '';
    }
}
WORK.storePushSubscription = function (subscription) {
    const sub = typeof subscription?.toJSON === 'function' ? subscription.toJSON() : { ...(subscription || {}) };
    const deviceId = getPushDeviceId();
    let replaceEndpoint = '';
    try { replaceEndpoint = globalThis.localStorage?.getItem('work.push.endpoint') || ''; } catch {}
    const payload = {
        ...sub,
        ...(deviceId ? { deviceId } : {}),
        ...(replaceEndpoint && replaceEndpoint !== sub.endpoint ? { replaceEndpoint } : {}),
    };
    try {
        if (sub.endpoint)
            globalThis.localStorage?.setItem('work.push.endpoint', sub.endpoint);
    } catch {}
    return WORK.fetch("/", 'store_push_subscription', {}, payload);
}
WORK.removePushSubscription = function (subscription) {
    const sub = typeof subscription?.toJSON === 'function' ? subscription.toJSON() : { ...(subscription || {}) };
    const deviceId = getPushDeviceId();
    try { globalThis.localStorage?.removeItem('work.push.endpoint'); } catch {}
    return WORK.fetch("/", 'remove_push_subscription', {}, { ...sub, ...(deviceId ? { deviceId } : {}) });
}
WORK.userSettings = { chatSound: true, aiModel: '', pinnedUsers: [] };
WORK._userSettingsLoaded = false;
WORK._applyUserSettings = function (next, { broadcast = false } = {}) {
    if (!next || typeof next !== 'object')
        return WORK.userSettings;
    WORK.userSettings = {
        ...WORK.userSettings,
        ...next,
        chatSound: next.chatSound !== false,
        aiModel: typeof next.aiModel === 'string' ? next.aiModel : (WORK.userSettings?.aiModel || ''),
        pinnedUsers: Array.isArray(next.pinnedUsers)
            ? [...new Set(next.pinnedUsers.map(x => String(x || '').trim()).filter(Boolean))]
            : (Array.isArray(WORK.userSettings?.pinnedUsers) ? WORK.userSettings.pinnedUsers : []),
    };
    if (WORK.USER?.DATA)
        WORK.USER.DATA.settings = { ...WORK.userSettings };
    if (broadcast) {
        try { WORK._settingsChannel?.postMessage?.(WORK.userSettings); } catch {}
    }
    try {
        WORK.authEvents?.dispatchEvent?.(new CustomEvent('user-settings', { detail: WORK.userSettings }));
    } catch {}
    return WORK.userSettings;
};
if (typeof BroadcastChannel !== 'undefined') {
    try {
        WORK._settingsChannel ??= new BroadcastChannel('work-user-settings');
        WORK._settingsChannel.addEventListener('message', (e) => {
            if (e.data && typeof e.data === 'object')
                WORK._applyUserSettings(e.data, { broadcast: false });
        });
    } catch {}
}
WORK.loadUserSettings = async function () {
    if (!WORK.uid || typeof WORK.fetch !== 'function')
        return WORK.userSettings;
    try {
        const res = await WORK.fetch('/', 'user_settings_get');
        if (res && typeof res === 'object') {
            WORK._userSettingsLoaded = true;
            WORK._applyUserSettings(res, { broadcast: false });
        }
    }
    catch { /* ignore */ }
    return WORK.userSettings;
};
WORK.saveUserSettings = async function (patch = {}) {
    if (!patch || typeof patch !== 'object')
        return WORK.userSettings;
    WORK._applyUserSettings(patch, { broadcast: true });
    if (!WORK.uid || typeof WORK.fetch !== 'function')
        return WORK.userSettings;
    try {
        const saved = await WORK.fetch('/', 'user_settings_save', {}, patch);
        if (saved && typeof saved === 'object') {
            WORK._userSettingsLoaded = true;
            WORK._applyUserSettings(saved, { broadcast: true });
        }
    }
    catch (err) {
        console.warn('[user-settings] save', err?.message || err);
    }
    return WORK.userSettings;
};
WORK._visibleTasks = new Set();
WORK.setTaskPresence = function (taskPath, visible) {
    const p = String(taskPath || '').replace(/\/+$/, '');
    if (!p)
        return;
    if (visible)
        WORK._visibleTasks.add(p);
    else
        WORK._visibleTasks.delete(p);
    try {
        if (WORK._ws?.readyState === 1)
            WORK._ws.send(JSON.stringify({ type: 'task.presence', path: p, visible: Boolean(visible) }));
    }
    catch { /* ignore */ }
};
/** Перед выходом убрать подписку у прежнего uid, иначе следующий пользователь получит его push. */
WORK.removeCurrentPushSubscription = async function () {
    if (!WORK.uid || !navigator.serviceWorker || typeof Notification === 'undefined' || Notification.permission !== 'granted')
        return;
    try {
        const reg = await navigator.serviceWorker.ready;
        const sub = await reg.pushManager.getSubscription();
        if (sub)
            await WORK.removePushSubscription(sub);
    }
    catch (e) { console.warn('[push] unsubscribe user', e); }
};
WORK.urlBase64ToUint8Array = function(base64String){
    const padding = '='.repeat((4 - base64String.length % 4) % 4);
    const base64 = (base64String + padding)
      .replace(/\-/g, '+')
      .replace(/_/g, '/');
    const rawData = window.atob(base64);
    const outputArray = new Uint8Array(rawData.length);
    for (let i = 0; i < rawData.length; ++i) {
      outputArray[i] = rawData.charCodeAt(i);
    }
    return outputArray;
}
WORK.arrayBufferToBase64 = function(buffer) {
    let binary = '';
    const bytes = new Uint8Array(buffer);
    for (let i = 0; i < bytes.byteLength; i++) {
        binary += String.fromCharCode(bytes[i]);
    }
    return window.btoa(binary);
}



WORK._pendingWsPaths = new Set();
WORK._subscribeWsPath = function (p) {
    if (!p || typeof p !== 'string' || WORK._ws?.readyState !== 1)
        return;
    WORK._pendingWsPaths.add(p);
    if (WORK._subWsTimer)
        return;
    WORK._subWsTimer = setTimeout(() => {
        WORK._subWsTimer = null;
        const list = [...WORK._pendingWsPaths];
        WORK._pendingWsPaths.clear();
        if (list.length && WORK._ws?.readyState === 1) {
            try { WORK._ws.send(JSON.stringify(list)); } catch { /* ignore */ }
        }
    }, 30);
};

class WebSocketEvents {
    id = '';
    constructor() {
        try{
            let ws = window.location.protocol === 'http:'?'ws://':'wss://'
            this.socket = new WebSocket(ws + window.location.host + '/ws');
            this.socket.onopen = this.onopen.bind(this.socket);
            this.socket.onclose = this.onclose.bind(this.socket);
            this.socket.onerror = this.onerror.bind(this.socket);
            this.socket.onmessage = this.onmessage;
            // Отслеживаем сокет сразу (в т.ч. в состоянии CONNECTING): иначе реконнект-таймер,
            // сработав до onopen, видел WORK._ws=null и плодил второй сокет (гонка дублей).
            WORK._ws = this.socket;

        }
        catch(e){
            console.error(e)
        }
    }
    onopen(e) {
        WORK._ws = this;
        const keys = new Set();
        for (const [k, it] of Object.entries(CORE.$item.ITEMS || {})) {
            if (k) keys.add(k);
            if (it?.short) keys.add(it.short);
        }
        this.send(JSON.stringify([...keys]));
        for (const tp of WORK._visibleTasks || []) {
            try { this.send(JSON.stringify({ type: 'task.presence', path: tp, visible: true })); } catch {}
        }
        WORK.connected = true;
        WORK._wsRejectReason = '';
        WORK._wsOriginRetried = false;
        window.explorer?._refreshLeftButtons?.();
        WORK.wsEvents ??= new EventTarget();
        WORK.wsEvents.dispatchEvent(new CustomEvent('ws:connect'));
        let credUid = '';
        try { credUid = ODA.LocalStorage.create('work-secure').getItem('credentials')?.uid || ''; } catch {}
        if (!WORK._accountDisabled && (!WORK.uid || (credUid && WORK.uid !== credUid)))
            WORK.login().catch(() => {});
    }
    onclose(e) {
        if (WORK._ws === this)
            WORK._ws = null;
        WORK.connected = false;
        WORK.wsid = '';
        if (!WORK.uid)
            WORK._loginPromise = null;
        window.explorer?._refreshLeftButtons?.();
        WORK.wsEvents ??= new EventTarget();
        WORK.wsEvents.dispatchEvent(new CustomEvent('ws:close', { detail: { code: e?.code } }));
        if (e?.code === 4403 || e?.code === 4401) {
            WORK._wsRejectReason = String(e?.reason || e?.code);
            window.explorer?._refreshLeftButtons?.();
            console.warn('[ws] соединение отклонено сервером:', e.code, e.reason || '');
            // Однократная тихая попытка после завершения первичного HTTP-запроса/входа (чтобы сессия успела запомнить origin за прокси)
            if (e?.code === 4403 && e?.reason !== 'account_disabled' && !WORK._wsOriginRetried) {
                WORK._wsOriginRetried = true;
                clearTimeout(WORK._wsReconnectTimer);
                WORK._wsReconnectTimer = setTimeout(() => {
                    WORK._wsReconnectTimer = 0;
                    if (!WORK._ws || WORK._ws.readyState > 1)
                        new WebSocketEvents();
                }, 600);
            }
            return;
        }
        const attempt = Number(WORK._wsReconnectAttempts) || 0;
        const delays = [3000, 6000, 12000, 30000];
        const delay = delays[Math.min(attempt, delays.length - 1)];
        WORK._wsReconnectAttempts = attempt + 1;
        clearTimeout(WORK._wsReconnectTimer);
        WORK._wsReconnectTimer = setTimeout(() => {
            WORK._wsReconnectTimer = 0;
            if (!WORK._ws || WORK._ws.readyState > 1)
                new WebSocketEvents();
        }, delay);
        // console.log('Close webSocket connection');
    }
    onerror(e) {
        // console.error('Error in webSocket connection', e);
        this.close();
    }
    async onmessage(e) {
        let data = e.data;
        try{
            data = JSON.parse(data);
        }
        catch {
            // non-JSON websocket payload — ignore
        }
        try { WORK.wsEvents?.dispatchEvent?.(new CustomEvent('ws:message', { detail: data })); } catch { /* ignore */ }
        switch(data?.type){
            case 'connect':{
                WORK.wsid = this.id = data.wsid;
                WORK.connected = true;
                WORK._wsReconnectAttempts = 0;
                window.explorer?._refreshLeftButtons?.();
                const serverAuthed = data.authenticated !== undefined ? Boolean(data.authenticated) : true;
                const serverUid = String(data.sessionUid || '');
                const sessionDesynced = Boolean(
                    WORK.uid && (data.sessionReset === true || !serverAuthed || (serverUid && serverUid !== WORK.uid))
                );
                WORK.wsEvents ??= new EventTarget();
                WORK.wsEvents.dispatchEvent(new CustomEvent('ws:connect', {
                    detail: {
                        authenticated: serverAuthed,
                        sessionReset: data.sessionReset === true,
                        sessionDesynced,
                    },
                }));
                if (sessionDesynced && !WORK._accountDisabled) {
                    const nowMs = Date.now();
                    if (!WORK._lastSilentReloginAt || (nowMs - WORK._lastSilentReloginAt >= 5000)) {
                        WORK._lastSilentReloginAt = nowMs;
                        WORK.login(true)
                            .then(() => {
                                WORK.wsEvents?.dispatchEvent?.(new CustomEvent('ws:session-restored'));
                            })
                            .catch(() => {});
                    }
                }
                else if (WORK.uid && typeof WORK.fetch === 'function') {
                    WORK.refreshChatUnread?.().catch(() => {});
                }
                else if (!WORK._accountDisabled) {
                    WORK.login().catch(() => {});
                }
            } break;
            case 'ai-status-changed': {
                WORK.aiEvents ??= new EventTarget();
                WORK.aiEvents.dispatchEvent(new CustomEvent('ai-status-changed', { detail: data }));
                WORK.wsEvents ??= new EventTarget();
                WORK.wsEvents.dispatchEvent(new CustomEvent('ai-status-changed', { detail: data }));
            } break;
            case 'user-settings': {
                if (data.settings && (!WORK.uid || data.uid === WORK.uid))
                    WORK._applyUserSettings?.(data.settings, { broadcast: false });
            } break;
            case 'auth-changed': {
                WORK.onAuthChanged(data);
            } break;
            case 'push':{
                ODA.showMessage(data.message);
            } break;
            case 'chat.start':
            case 'chat.delta':
            case 'chat.done':
            case 'chat.error':
            case 'chat.clear_stream':
            case 'task.delta':
            case 'task.title':
            case 'task.state': {
                if(!data.path)
                    return;
                let item = CORE.$item.ITEMS[data.path];
                if(!item)
                    item = Object.values(CORE.$item.ITEMS).find(i=>i.short === data.path);
                const busy = data.type === 'chat.start' ? true : data.type === 'chat.done' ? false : undefined;
                if (busy !== undefined) {
                    WORK.chatPending ??= {};
                    WORK.chatPending[data.path] = busy;
                    if (item) item.chatPending = busy;
                }
                if(item)
                    item.fire(data.type, data);
                if (data.type === 'task.state' || data.type === 'task.title' || data.type === 'task.delta') {
                    WORK.chatEvents ??= new EventTarget();
                    WORK.chatEvents.dispatchEvent(new CustomEvent(data.type, { detail: data }));
                }
            } break;
            case 'task.moved': {
                WORK.chatEvents ??= new EventTarget();
                if (data.oldPath || data.path) {
                    const p = data.oldPath || data.path;
                    let item = CORE.$item.ITEMS[p];
                    if (!item)
                        item = Object.values(CORE.$item.ITEMS).find(i => i.short === p || i.path === p);
                    if (item)
                        item.fire('task.moved', data);
                }
                WORK.chatEvents.dispatchEvent(new CustomEvent('task.moved', { detail: data }));
            } break;
            case 'node.deleted': {
                WORK.chatEvents ??= new EventTarget();
                const delPath = String(data.path || '').replace(/\/+$/, '');
                const parentPath = String(data.parentPath || '/').replace(/\/+$/, '') || '/';
                if (delPath) {
                    for (const [k, item] of Object.entries(CORE.$item.ITEMS || {})) {
                        const ip = String(item?.short || item?.path || k).replace(/\/+$/, '');
                        if (ip === delPath || ip.startsWith(delPath + '/')) {
                            try { item.fire?.('node.deleted', data); } catch { /* ignore */ }
                            delete CORE.$item.ITEMS[k];
                        }
                    }
                    const parentItem = CORE.$item.ITEMS[parentPath] || (parentPath === '/' ? CORE.$item.ITEMS[''] : null);
                    if (parentItem) {
                        const LISTS = parentItem.constructor.LISTS || CORE.$item.LISTS;
                        for (const key of LISTS) {
                            delete parentItem[key];
                            Reactor.invalidate(parentItem, key);
                        }
                        // «есть дети» мог устареть, если удалили последнего потомка
                        if (parentItem.DATA && typeof parentItem.DATA === 'object')
                            delete parentItem.DATA.hasItems;
                        parentItem.increaseVersion?.();
                        Reactor.invalidate(parentItem, 'DATA');
                        parentItem.fire?.('changed');
                    }
                }
                WORK.chatEvents.dispatchEvent(new CustomEvent('node.deleted', { detail: data }));
            } break;
            case 'chat:message':
            case 'chat:edit':
            case 'chat:delete':
            case 'chat:action':
            case 'chat:read':
            case 'chat:task_pins':
            case 'chat:schedules':
            case 'feed:appended':
            case 'support:update':
            case 'search:overview': {
                WORK.chatEvents ??= new EventTarget();
                if (data.type === 'chat:message' && data.message?.sender !== WORK.uid) {
                    WORK.chatUnread ??= { total: 0, byThread: {}, byNode: {}, byPeer: {} };
                    if (data.threadId)
                        WORK.chatUnread.byThread[data.threadId] = (WORK.chatUnread.byThread[data.threadId] || 0) + 1;
                    if (data.kind === 'twin' && data.nodePath) {
                        const np = String(data.nodePath).replace(/\/+$/, '') || '/';
                        WORK.chatUnread.byNode[np] = (WORK.chatUnread.byNode[np] || 0) + 1;
                    }
                    else if (data.kind === 'dm' && data.message?.sender) {
                        const peer = String(data.message.sender);
                        WORK.chatUnread.byPeer[peer] = (WORK.chatUnread.byPeer[peer] || 0) + 1;
                    }
                    WORK.chatUnread.total = (WORK.chatUnread.total || 0) + 1;
                }
                else if (data.type === 'chat:read' && data.threadId && (!data.uid || data.uid === WORK.uid)) {
                    WORK.applyChatReadLocal?.(data);
                    break;
                }
                WORK.chatEvents.dispatchEvent(new CustomEvent(data.type, { detail: data }));
            } break;
            default:{
                if(!("path" in data)){
                    console.log('web-socket-event', data)
                    return;
                }

                const matched = [];
                const seen = new Set();
                if (CORE.$item.ITEMS[data.path]) {
                    matched.push(CORE.$item.ITEMS[data.path]);
                    seen.add(CORE.$item.ITEMS[data.path]);
                }
                for (const i of Object.values(CORE.$item.ITEMS || {})) {
                    if (i && !seen.has(i) && (i.short === data.path || i.path === data.path)) {
                        matched.push(i);
                        seen.add(i);
                    }
                }
                for (const item of matched) {
                    if (typeof data.online === 'boolean') {
                        const d = (item.DATA ??= {});
                        d.online = data.online;
                        if (typeof data.onlineTabs === 'number')
                            d.onlineTabs = data.onlineTabs;
                        if (typeof data.lastSeen === 'number')
                            d.lastSeen = data.lastSeen;
                        if (item[R]?.__data__) {
                            item[R].__data__.online = data.online;
                            if (typeof data.onlineTabs === 'number')
                                item[R].__data__.onlineTabs = data.onlineTabs;
                            if (typeof data.lastSeen === 'number')
                                item[R].__data__.lastSeen = data.lastSeen;
                        }
                        Reactor.invalidate(item, 'DATA');
                        Reactor.invalidate(item, 'online');
                        Reactor.invalidate(item, 'onlineTabs');
                        Reactor.invalidate(item, 'lastSeen');
                        item.increaseVersion();
                        try {
                            WORK.authEvents?.dispatchEvent?.(new CustomEvent('user-online', { detail: { item, path: data.path, online: data.online, onlineTabs: data.onlineTabs, lastSeen: data.lastSeen } }));
                        } catch {}
                        continue;
                    }
                    const LISTS = item.constructor.LISTS || CORE.$item.LISTS;
                    for(let key of LISTS){
                        delete item[key];
                        Reactor.invalidate(item, key);
                    }
                    // «есть дети» мог устареть (создан/удалён потомок) — дерево перепроверит по items
                    if (item.DATA)
                        delete item.DATA.hasItems;
                    // версия — до fire: слушатели changed делают load(), а его URL (и дедуп WORK.fetch) включает версию;
                    // старый порядок склеивал reload с висящим прежним запросом и отдавал устаревший JSON
                    item.increaseVersion();
                    if (item.DATA?.isUser && !item.DATA?.usersContainer && !WORK._roleRefresh.has(item)) {
                        WORK._roleRefresh.add(item);
                        item.fetch('info').then(() => {
                            Reactor.invalidate(item, 'DATA');
                            Reactor.invalidate(item, 'online');
                            item.increaseVersion();
                            item.fire('changed', data);
                        }).catch(() => { }).finally(() => WORK._roleRefresh.delete(item));
                    }
                    // роли пользователей и флаги безопасности (roleIds, hasSecurity, icon, label) приходят в info:
                    // подтянуть свежие данные и уведомить дерево один раз (без двойного fire('changed'))
                    if (item.DATA?.roleIds && !(item instanceof CORE.$user) && !WORK._roleRefresh.has(item)) {
                        WORK._roleRefresh.add(item);
                        item.fetch('info').then(() => {
                            for (const key of ['admins', 'bosses', 'users', 'guests', 'icon', 'label']) {
                                delete item[key];
                                Reactor.invalidate(item, key);
                            }
                            item.increaseVersion();
                            item.fire('changed', data);
                        }).catch(() => {
                            item.fire('changed', data);
                        }).finally(() => WORK._roleRefresh.delete(item));
                        continue;
                    }
                    item.fire('changed', data);
                }
            }
        }
    }
}

WORK.get_$user = function (uid = WORK.uid){
    return WORK.get_item('/USERS//' + uid);
}

WORK.$users = function (){
    return WORK.get_item('/USERS/*');
}


WORK.top = (() => {
    let top = window;
    let parent = window.parent;
    while (parent && parent.WORK && parent !== top) {
        top = parent;
        parent = parent.parent;
    }
    return top;
})();
/** Действия UI активных плагинов: декларация приходит с сервера, исполнение — из клиентского входа плагина. */
WORK.pluginActions = WORK.pluginActions || new Map();
WORK.registerPluginAction = function(id, handler) {
    const key = String(id || '').trim();
    if (!key || !handler)
        return;
    WORK.pluginActions.set(key, handler);
};
WORK.getPluginActionMeta = function(id, item, ctx) {
    const handler = WORK.pluginActions?.get?.(String(id || ''));
    if (!handler)
        return null;
    const fn = typeof handler === 'function' ? null : handler.meta;
    if (typeof fn !== 'function')
        return null;
    try { return fn.call(handler, { item, action: handler, form: ctx }) || null; }
    catch { return null; }
};
/** Общие слоты UI для плагинов: оверлей проводника и динамические кнопки левой панели. */
WORK.ui = WORK.ui || {};
WORK.ui._explorer = function() {
    try { return window.explorer || window.top?.explorer || null; } catch { return null; }
};
WORK.ui.setOverlay = function(id, element) {
    const exp = WORK.ui._explorer();
    if (!exp || typeof exp.setPluginOverlay !== 'function')
        return false;
    return exp.setPluginOverlay(id, element) || false;
};
WORK.ui.clearOverlay = function(id) {
    const exp = WORK.ui._explorer();
    return exp?.clearPluginOverlay?.(id) || false;
};
WORK.ui.setExplorerAction = function(id, action) {
    const exp = WORK.ui._explorer();
    if (!exp || typeof exp.setPluginAction !== 'function')
        return false;
    return exp.setPluginAction(id, action) || false;
};
WORK.ui.clearExplorerAction = function(id) {
    const exp = WORK.ui._explorer();
    return exp?.clearPluginAction?.(id) || false;
};
/** Загрузить клиентские входы активных корневых плагинов (`$plugin/client.js`) в верхнем окне. */
WORK.loadPluginClients = async function() {
    if (typeof window === 'undefined' || window !== WORK.top)
        return [];
    if (!WORK.uid || typeof WORK.fetch !== 'function')
        return [];
    if (WORK._pluginClientsPromise)
        return WORK._pluginClientsPromise;
    const promise = (async () => {
        const list = await WORK.fetch('/', 'plugin_clients');
        const loaded = [];
        for (const plugin of Array.isArray(list) ? list : []) {
            if (!plugin?.url)
                continue;
            try {
                const mod = await import(plugin.url);
                loaded.push({ ...plugin, module: mod });
            }
            catch (err) {
                console.warn('[plugin client]', plugin.id, err);
            }
        }
        return loaded;
    })();
    WORK._pluginClientsPromise = promise;
    promise.catch(() => {
        if (WORK._pluginClientsPromise === promise)
            WORK._pluginClientsPromise = null;
    });
    return promise;
};

if (WORK.top === window) {
    // 9.11: сервис-воркер — при старте (офлайн-экран навигации и установленное приложение PWA),
    // не только при включении уведомлений; без сети регистрация повторится при загрузке онлайн
    try {
        navigator.serviceWorker?.register('/sw.js').catch?.(err => console.warn('[sw] register', err));
    }
    catch (err) { console.warn('[sw] register', err); }
    /** Кнопка в задаче вызывает с user gesture; при входе уже выданное разрешение переиспользуется. */
    WORK.enableTaskNotifications = async function (ask = true) {
        if (!WORK.uid || !navigator.serviceWorker || typeof Notification === 'undefined')
            return false;
        // Запрашиваем разрешение до первого await — браузер требует прямого пользовательского действия.
        const permission = ask ? await WORK.requestNotificationPermission() : Notification.permission === 'granted';
        if (!permission)
            return false;
        try {
            const reg = await navigator.serviceWorker.register('/sw.js');
            const vapid = await WORK.getPublicVapid();
            let subscription = await reg.pushManager.getSubscription();
            const valid = subscription && (!subscription.expirationTime || Date.now() < subscription.expirationTime)
                && subscription.options?.applicationServerKey
                && WORK.arrayBufferToBase64(subscription.options.applicationServerKey) === vapid;
            if (!valid) {
                if (subscription)
                    await subscription.unsubscribe();
                subscription = await reg.pushManager.subscribe({ userVisibleOnly: true,
                    applicationServerKey: WORK.urlBase64ToUint8Array(vapid) });
            }
            // Даже действующую подписку привязываем к текущему uid после входа/рестарта.
            await WORK.storePushSubscription(subscription);
            WORK._pushSyncedUid = WORK.uid;
            return true;
        }
        catch (err) { console.warn('[push] subscription', err); return false; }
    };
    setTimeout(() => {
        if (WORK.uid && WORK._pushSyncedUid !== WORK.uid)
            WORK.enableTaskNotifications(false);
        WORK.loadPluginClients?.().catch(() => {});
    }, 3000);
    WORK.authEvents?.addEventListener('auth', e => {
        if (e.detail?.uid && WORK._pushSyncedUid !== e.detail.uid)
            WORK.enableTaskNotifications(false);
    });
}
let _renderCanvas = null;
function getRenderCanvas()  {
    return _renderCanvas ??= document.createElement('canvas');
}
WORK.renderText = async (element, backgroundColor) => {
    const LINE_HEIGHT_COEF = 0.15;
    const canvas = getRenderCanvas();
    const offset = {
        x: element.offsetLeft,
        y: element.offsetTop,
        width: element.offsetWidth,
        height: element.offsetHeight
    };
    const rect = element.getBoundingClientRect();
    const coef = Math.min(offset.width / rect.width, offset.height / rect.height);
    const el_x = rect.x * coef;
    const el_y = rect.y * coef;
    const el_w = rect.width * coef;
    const el_h = rect.height * coef;
    canvas.width = el_w;
    canvas.height = el_h;
    const ctx = canvas.getContext('2d');
    if (backgroundColor) {
        ctx.fillStyle = backgroundColor;
        ctx.fillRect(0, 0, canvas.width, canvas.height);
    }
    else {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
    }

    const walker = document.createTreeWalker(
        element,
        NodeFilter.SHOW_TEXT,
        {
            acceptNode: (node) => {
                if (node.textContent.trim().length === 0) {
                    return NodeFilter.FILTER_REJECT;
                }
                return NodeFilter.FILTER_ACCEPT;
            }
        }
    );

    while (walker.nextNode()) {
        const node = walker.currentNode;
        const styles = window.getComputedStyle(node.parentElement);

        ctx.font = `${styles.fontWeight} ${styles.fontSize} /${styles.lineHeight} ${styles.fontFamily}`;
        ctx.fillStyle = styles.color;
        ctx.textBaseline = 'top';

        const text = node.textContent;

        let lastTop = null;
        let lineText = '';
        let lineRects = [];

        for (let i = 0; i < text.length; i++) {
            const charRange = document.createRange();
            charRange.setStart(node, i);
            charRange.setEnd(node, i + 1);

            const rawCharRect = charRange.getBoundingClientRect();
            const charRect = { x: 0, y: 0, left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
            for (const k in rawCharRect) {
                charRect[k] = rawCharRect[k] * coef;
            }

            if (charRect.width > 0 && charRect.height > 0) {
                if (lastTop !== null && Math.abs(charRect.top - lastTop) > 1) {
                    if (lineText && lineRects[0]) {
                        const x = lineRects[0].left - el_x;
                        const y = lineRects[0].top - el_y + lineRects[0].height * LINE_HEIGHT_COEF;
                        ctx.fillText(lineText, x, y);
                    }

                    lineText = text[i];
                    lineRects = [charRect];
                } else {
                    lineText += text[i];
                    lineRects.push(charRect);
                }

                lastTop = charRect.top;
            }
        }

        if (lineText && lineRects[0]) {
            const x = lineRects[0].left - el_x;
            const y = lineRects[0].top - el_y + lineRects[0].height * LINE_HEIGHT_COEF;
            ctx.fillText(lineText, x, y);
        }
        const img = new Image();
        const promise = new Promise((resolve, reject) => {
            img.onload = () => {
                resolve(img);
            };
            img.onerror = (err) => {
                reject(err);
            }
        });
        img.src = canvas.toDataURL();
        return promise;
    }
}
WORK.renderSVG = async (svg) => {
    const svgClone = svg.cloneNode(true);
    const useEl = svgClone.querySelector('use');
    if (useEl) {
        const [href, iconId] = useEl.href.baseVal.split('#');
        if (iconId) {
            const response = await fetch(href);
            const libText = await response.text();

            const parser = new DOMParser();
            const libDoc = parser.parseFromString(libText, 'image/svg+xml');

            const iconNode = libDoc.getElementById(iconId);

            const importedIconNode = svgClone.ownerDocument.importNode(iconNode, true);

            let defs = svgClone.querySelector('defs');
            if (!defs) {
                defs = svgClone.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'defs');
                svgClone.insertBefore(defs, svgClone.firstChild);
            }
            defs.appendChild(importedIconNode);

            useEl.href.baseVal = `#${iconId}`;
        }
    }
    const imageEl = svgClone.querySelector('image');
    if (imageEl) {
        const src = imageEl.href.baseVal;
        const response = await fetch(src);
        const blob = await response.blob();
        const reader = new FileReader();
        const dataUrl = await new Promise((resolve, reject) => {
            reader.onload = () => resolve(reader.result);
            reader.onerror = () => reject(reader.error);
            reader.readAsDataURL(blob);
        });
        imageEl.href.baseVal = dataUrl;
        await new Promise((resolve, reject) => {
            imageEl.onload = () => resolve(imageEl);
            imageEl.onerror = (err) => reject(err);
        });
    }
    const dataUrl = 'data:image/svg+xml,' + encodeURIComponent(new XMLSerializer().serializeToString(svgClone));
    const img = new Image();
    img.style.objectFit = 'cover';
    const promise = new Promise((resolve, reject) => {
        img.onload = () =>  resolve(img);
        img.onerror = (err) => reject(err);
    });
    img.src = dataUrl;
    return promise;
}
/** Элементы, у которых идёт обновление ролей (не читать произвольные свойства реактивного элемента — это запрос на сервер). */
WORK._roleRefresh = new WeakSet();
/** Пользователи по uid: общий список /USERS (один запрос), недостающих — добор по одному. */
WORK.usersByIds = async function (ids) {
    if (!ids?.length)
        return [];
    let all = [];
    try {
        all = (await WORK.users) || [];
    }
    catch { all = []; }
    const byId = new Map(all.map(u => [u.id, u]));
    const out = [];
    for (const id of ids) {
        let u = byId.get(id);
        if (!u)
            u = await WORK.get_item('/USERS//' + id);
        if (u)
            out.push(u);
    }
    return out;
}
Object.defineProperty(WORK, 'users', {
    get(){ //todo надо сбрасывать при появлении новых пользователей на сервере
        return WORK._users ??= new AsyncPromise(async _=>{
            const cached = CORE.$item.ITEMS['/USERS'];
            if (cached && Array.isArray(cached[R]?.cache?.items))
                return cached[R].cache.items;
            let res = await WORK.get_item('/USERS', 'info', { deep: 1 });
            if (Array.isArray(res?.[R]?.cache?.items))
                return res[R].cache.items;
            return res?.items || res?.children || [];
        });
    }
})



new WebSocketEvents();
