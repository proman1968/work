/**
 * Подключения пользователя к внешним сервисам (Google, Яндекс, Microsoft, GitHub, произвольный API по токену).
 *
 * Принцип: регистрация и вход — только руками пользователя. Агент просит подключение (connect_service),
 * человек в карточке сам вводит данные / входит на сайте провайдера (OAuth2 + PKCE); пароли и токены
 * не проходят через модель и не пишутся в ленту задачи. Хранилище — секреты пользователя
 * (зашифрованы AES-256-GCM, см. host/secret-box.js; ключ — WORK_SECRET_KEY или производный от #system/node-key.json):
 *   USERS/<uid>/$user/#secret/connections/<name>.json
 * OAuth-клиент (client_id/secret) — общий для системы (#system/oauth/<provider>.json, настраивает админ)
 * или свой у пользователя (вводит в карточке подключения).
 * Обратный адрес OAuth: <origin>/oauth/callback (обрабатывает http-server до разбора дерева).
 */
import { log } from './log.js';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import net from 'node:net';
import { isPrivateAddress } from '../../host/net-guard.js';
import { findRootSystemFile } from '../../host/system-dir.js';
import * as SB from '../../host/secret-box.js';

export const CATEGORIES = ['mail', 'calendar', 'drive', 'messenger', 'crm', 'code', 'custom'];

export const PROVIDERS = {
    google: {
        label: 'Google',
        categories: ['mail', 'calendar', 'drive'],
        auth_url: 'https://accounts.google.com/o/oauth2/v2/auth',
        token_url: 'https://oauth2.googleapis.com/token',
        base_url: 'https://www.googleapis.com',
        console: 'https://console.cloud.google.com/apis/credentials',
        extra: { access_type: 'offline', prompt: 'consent', include_granted_scopes: 'true' },
        scopes: {
            calendar: 'https://www.googleapis.com/auth/calendar.events',
            'calendar.readonly': 'https://www.googleapis.com/auth/calendar.readonly',
            gmail: 'https://www.googleapis.com/auth/gmail.send',
            'gmail.readonly': 'https://www.googleapis.com/auth/gmail.readonly',
            drive: 'https://www.googleapis.com/auth/drive.file',
            tasks: 'https://www.googleapis.com/auth/tasks',
            contacts: 'https://www.googleapis.com/auth/contacts.readonly',
        },
    },
    yandex: {
        label: 'Яндекс',
        categories: ['mail', 'calendar', 'drive'],
        auth_url: 'https://oauth.yandex.ru/authorize',
        token_url: 'https://oauth.yandex.ru/token',
        base_url: 'https://cloud-api.yandex.net',
        console: 'https://oauth.yandex.ru/client/new',
        scopes: {
            disk: 'cloud_api:disk.read cloud_api:disk.write',
            'disk.readonly': 'cloud_api:disk.read',
            calendar: 'calendar:all',
            mail: 'mail:imap_full mail:smtp',
            info: 'login:info login:email',
        },
    },
    microsoft: {
        label: 'Microsoft',
        categories: ['mail', 'calendar', 'drive'],
        auth_url: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize',
        token_url: 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
        base_url: 'https://graph.microsoft.com/v1.0',
        console: 'https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps',
        scopes: {
            calendar: 'Calendars.ReadWrite offline_access',
            mail: 'Mail.Send offline_access',
            'mail.readonly': 'Mail.Read offline_access',
            files: 'Files.ReadWrite offline_access',
        },
    },
    github: {
        label: 'GitHub',
        categories: ['code'],
        auth_url: 'https://github.com/login/oauth/authorize',
        token_url: 'https://github.com/login/oauth/access_token',
        base_url: 'https://api.github.com',
        console: 'https://github.com/settings/developers',
        scopes: { repo: 'repo', issues: 'repo', gist: 'gist' },
    },
    gitlab: {
        label: 'GitLab',
        categories: ['code'],
        auth_url: 'https://gitlab.com/oauth/authorize',
        token_url: 'https://gitlab.com/oauth/token',
        base_url: 'https://gitlab.com/api/v4',
        console: 'https://gitlab.com/-/user_settings/applications',
        scopes: { api: 'api', read_api: 'read_api', read_repository: 'read_repository' },
    },
    slack: {
        label: 'Slack',
        categories: ['messenger'],
        auth_url: 'https://slack.com/oauth/v2/authorize',
        token_url: 'https://slack.com/api/oauth.v2.access',
        base_url: 'https://slack.com/api',
        console: 'https://api.slack.com/apps',
        scopes: { chat: 'chat:write', channels: 'channels:read channels:history', users: 'users:read' },
    },
    telegram: {
        label: 'Telegram Bot API',
        categories: ['messenger'],
        mode: 'token',
        base_url: 'https://api.telegram.org',
        docs: 'https://core.telegram.org/bots/api',
        scopes: {},
    },
    hubspot: {
        label: 'HubSpot CRM',
        categories: ['crm'],
        auth_url: 'https://app.hubspot.com/oauth/authorize',
        token_url: 'https://api.hubapi.com/oauth/v1/token',
        base_url: 'https://api.hubapi.com',
        console: 'https://app.hubspot.com/developer',
        scopes: {
            contacts: 'crm.objects.contacts.read crm.objects.contacts.write',
            'contacts.readonly': 'crm.objects.contacts.read',
            deals: 'crm.objects.deals.read crm.objects.deals.write',
            companies: 'crm.objects.companies.read',
        },
    },
    bitrix24: {
        label: 'Битрикс24 CRM',
        categories: ['crm', 'messenger'],
        mode: 'token',
        docs: 'https://apidocs.bitrix24.ru/',
        scopes: {},
    },
    amocrm: {
        label: 'amoCRM',
        categories: ['crm'],
        mode: 'token',
        docs: 'https://www.amocrm.ru/developers/content/crm_platform/platform-abilities',
        scopes: {},
    },
    notion: {
        label: 'Notion',
        categories: ['drive'],
        auth_url: 'https://api.notion.com/v1/oauth/authorize',
        token_url: 'https://api.notion.com/v1/oauth/token',
        base_url: 'https://api.notion.com/v1',
        console: 'https://www.notion.com/my-integrations',
        scopes: {},
    },
    token: {
        label: 'API по токену',
        categories: ['custom'],
        mode: 'token',
        scopes: {},
    },
};

const NAME = /^[a-z0-9][a-z0-9._-]{0,40}$/i;
const PENDING = new Map();
const PENDING_TTL = 15 * 60_000;

function root() {
    return process.cwd();
}

function userDir(uid, sub = '#system') {
    if (!uid || !/^[\w-]+$/.test(String(uid)))
        throw new Error('подключения доступны после входа в систему');
    return path.join(root(), 'USERS', String(uid), '$user', sub, 'connections');
}

/** Каталог личного #system пользователя (без привязки к подключениям). */
export function userSystemDir(uid, sub = '#system') {
    return path.dirname(userDir(uid, sub));
}

function file(uid, name, sub = '#system') {
    if (!NAME.test(String(name || '')))
        throw new Error('имя подключения: латиница, цифры, . _ - (например google)');
    return path.join(userDir(uid, sub), name + '.json');
}

/** Назначение ключа и владелец записи (AAD): файл нельзя подсунуть другому пользователю/имени. */
const BOX = (uid, name) => ({ info: 'work-connections', aad: String(uid) + '/' + String(name) });

/**
 * Прочитать подключение. Записи шифруются (host/secret-box.js); открытый JSON старого формата читается
 * и сразу перешифровывается. Нет файла → null; нельзя расшифровать → ошибка с понятной причиной.
 */
async function read(uid, name) {
    let parsed;
    try {
        parsed = JSON.parse(await fs.promises.readFile(file(uid, name), 'utf-8'));
    }
    catch {
        try {
            parsed = JSON.parse(await fs.promises.readFile(file(uid, name, '#secret'), 'utf-8'));
        }
        catch {
            return null;
        }
    }
    if (!SB.isSealed(parsed)) {
        await write(uid, name, parsed).catch(() => { /* миграция отложится до следующего чтения */ });
        return parsed;
    }
    try {
        const { value, rekey } = await SB.open(parsed, BOX(uid, name));
        if (rekey)
            await write(uid, name, value).catch(() => { /* перешифровка отложится */ });
        return value;
    }
    catch (e) {
        throw new Error('подключение «' + name + '» не расшифровать: ' + e.message + ' — попросите подключить аккаунт заново (connect_service)', { cause: e });
    }
}

async function write(uid, name, data) {
    await fs.promises.mkdir(userDir(uid), { recursive: true });
    const tmp = file(uid, name) + '.tmp';
    const sealed = await SB.seal(data, BOX(uid, name));
    await fs.promises.writeFile(tmp, JSON.stringify(sealed, null, 2), { encoding: 'utf-8', mode: 0o600 });
    await fs.promises.rename(tmp, file(uid, name));
}

/** OAuth-клиент системы для провайдера (админ): #system/oauth/<provider>.json { client_id, client_secret }. */
function appClient(provider) {
    try {
        return JSON.parse(fs.readFileSync(findRootSystemFile(root(), 'oauth', provider + '.json'), 'utf-8'));
    }
    catch {
        return null;
    }
}

export function scopesOf(provider, scopes = []) {
    const map = PROVIDERS[provider]?.scopes || {};
    return [...new Set((Array.isArray(scopes) ? scopes : String(scopes || '').split(/[\s,]+/))
        .filter(Boolean).flatMap(s => String(map[s] || s).split(/\s+/)))];
}

/** Публичные сведения о подключениях (без секретов). */
export async function list(uid) {
    let names = [];
    try {
        names = (await fs.promises.readdir(userDir(uid))).filter(f => f.endsWith('.json')).map(f => f.slice(0, -5));
    }
    catch (e) { log.debug('connections.list', e); /* нет подключений */ }
    const out = [];
    for (const name of names) {
        let c;
        try {
            c = await read(uid, name);
        }
        catch (e) {
            console.warn('[connections]', e.message);
            continue;
        }
        if (!c)
            continue;
        out.push({
            name, provider: c.provider, label: PROVIDERS[c.provider]?.label || c.provider, type: c.type,
            base_url: c.base_url, scopes: c.scopes || [], connected: c.connected,
            expires: c.expires_at ? new Date(c.expires_at).toISOString() : undefined,
            refreshable: !!c.refresh_token,
        });
    }
    return out;
}

/** Нужно ли пользователю вводить свой OAuth-клиент (у системы нет настроенного). */
export function needsClient(provider) {
    const p = PROVIDERS[provider];
    return !!p && p.mode !== 'token' && !appClient(provider);
}

/**
 * 9.9: каталог готовых подключений (почта, календарь, диск, мессенджеры, CRM, код, произвольный API).
 * @param {string} [category] фильтр по категории (mail | calendar | drive | messenger | crm | code | custom)
 */
export function catalog(category) {
    const cat = category ? String(category).trim().toLowerCase() : '';
    const out = [];
    for (const [id, p] of Object.entries(PROVIDERS)) {
        const cats = p.categories || ['custom'];
        if (cat && !cats.includes(cat))
            continue;
        out.push({
            provider: id,
            label: p.label,
            categories: cats,
            auth: p.mode === 'token' ? 'token' : 'oauth2',
            base_url: p.base_url || null,
            scopes: Object.keys(p.scopes || {}),
            ready: !needsClient(id),
            docs: p.docs || p.console || null,
        });
    }
    return out;
}

/**
 * Начать подключение (вызывается из карточки задачи, не моделью).
 * token: сразу сохранить. OAuth: вернуть auth_url для окна входа; по возврату — onDone().
 */
export async function start({ uid, name, provider, scopes, base_url, token, header, client_id, client_secret, origin, onDone }) {
    const p = PROVIDERS[provider];
    if (!p)
        throw new Error('неизвестный провайдер ' + provider + '; есть: ' + Object.keys(PROVIDERS).join(', '));
    name ||= provider;
    file(uid, name); // проверка имени и uid
    if (p.mode === 'token') {
        const effBase = base_url || p.base_url;
        if (!token)
            throw new Error('нужен токен');
        if (!/^https?:\/\//i.test(String(effBase || '')))
            throw new Error('нужен базовый URL API (https://…)');
        await write(uid, name, { type: 'token', provider, token: String(token), header: header || 'Authorization', base_url: effBase, scopes: [], connected: Date.now() });
        onDone?.();
        return { ok: true, connected: name };
    }
    const app = appClient(provider) || {};
    // 7.2б (S5): пользовательский client_id никогда не смешивается с системным app.client_secret
    const client = client_id
        ? { client_id: String(client_id), client_secret: client_secret ? String(client_secret) : undefined }
        : { client_id: app.client_id, client_secret: app.client_secret };
    if (!client.client_id)
        return { ok: false, need_client: true, console: p.console, error: 'нет OAuth-клиента: создайте его в ' + p.console + ' и введите client_id/secret' };
    if (!/^https?:\/\//.test(String(origin || '')))
        throw new Error('нет origin для обратного адреса');
    const state = crypto.randomBytes(18).toString('base64url');
    const verifier = crypto.randomBytes(32).toString('base64url');
    const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
    const redirect_uri = origin.replace(/\/+$/, '') + '/oauth/callback';
    const scope = scopesOf(provider, scopes);
    const q = new URLSearchParams({
        response_type: 'code', client_id: client.client_id, redirect_uri, state,
        code_challenge: challenge, code_challenge_method: 'S256',
        ...(scope.length ? { scope: scope.join(' ') } : {}),
        ...(p.extra || {}),
    });
    for (const [k, v] of PENDING)
        if (v.expires < Date.now())
            PENDING.delete(k);
    PENDING.set(state, { uid, name, provider, scope, base_url: base_url || p.base_url, client, verifier, redirect_uri, onDone, expires: Date.now() + PENDING_TTL });
    return { ok: true, auth_url: p.auth_url + '?' + q, redirect_uri };
}

async function tokenRequest(p, body) {
    const res = await fetch(p.token_url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body: new URLSearchParams(body),
        signal: AbortSignal.timeout(20000),
    });
    const text = await res.text();
    let json;
    try {
        json = JSON.parse(text);
    }
    catch {
        json = Object.fromEntries(new URLSearchParams(text));
    }
    if (!res.ok || json?.error)
        throw new Error((json?.error_description || json?.error || ('HTTP ' + res.status)) + '');
    return json;
}

/** /oauth/callback?code&state → HTML ответа окну входа. */
export async function callback(query = {}, session = null) {
    const pend = PENDING.get(String(query.state || ''));
    const page = (ok, msg) => `<!doctype html><meta charset="utf-8"><title>WORK</title>
<body style="font-family:system-ui,sans-serif;display:flex;align-items:center;justify-content:center;height:90vh;text-align:center">
<div><h2>${ok ? '✅ Подключено' : '⚠️ Не подключено'}</h2><p>${String(msg).replace(/[<>&]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c]))}</p><p>Окно можно закрыть — агент продолжит работу.</p></div>
<script>try{window.opener&&window.opener.postMessage({workOAuth:${ok ? 'true' : 'false'}},'*')}catch(e){};${ok ? 'setTimeout(()=>window.close(),1500)' : ''}</script></body>`;
    if (!pend || pend.expires < Date.now())
        return page(false, 'Сессия входа устарела — нажмите «Подключить» ещё раз.');
    // 7.2б (S5): если в браузере открыта сессия другого пользователя — не привязывать чужой OAuth-аккаунт
    if (session?.uid && String(session.uid) !== String(pend.uid))
        return page(false, 'Сессия браузера принадлежит другому пользователю — войдите под своим аккаунтом.');
    PENDING.delete(String(query.state));
    if (query.error)
        return page(false, 'Провайдер ответил: ' + query.error);
    const p = PROVIDERS[pend.provider];
    try {
        const t = await tokenRequest(p, {
            grant_type: 'authorization_code', code: String(query.code || ''), redirect_uri: pend.redirect_uri,
            client_id: pend.client.client_id, ...(pend.client.client_secret ? { client_secret: pend.client.client_secret } : {}),
            code_verifier: pend.verifier,
        });
        await write(pend.uid, pend.name, {
            type: 'oauth2', provider: pend.provider, base_url: pend.base_url, scopes: pend.scope,
            access_token: t.access_token, refresh_token: t.refresh_token,
            expires_at: t.expires_in ? Date.now() + Number(t.expires_in) * 1000 : undefined,
            client_id: pend.client.client_id, client_secret: pend.client.client_secret, token_url: p.token_url,
            connected: Date.now(),
        });
        try {
            pend.onDone?.();
        }
        catch (e) { log.debug('connections.oauth', e); /* задача могла закончиться */ }
        return page(true, (p.label || pend.provider) + ': доступ выдан (' + (pend.scope.join(', ') || 'базовый') + ').');
    }
    catch (e) {
        return page(false, 'Обмен кода на токен не удался: ' + e.message);
    }
}

/** Заголовки авторизации подключения (обновляет истёкший OAuth-токен). */
export async function authHeaders(uid, name) {
    const c = await read(uid, name);
    if (!c)
        throw new Error('нет подключения «' + name + '» — попроси пользователя подключить (connect_service)');
    if (c.type === 'token')
        return { headers: { [c.header || 'Authorization']: (c.header && c.header !== 'Authorization') ? c.token : ('Bearer ' + c.token) }, base_url: c.base_url };
    if (c.expires_at && c.expires_at < Date.now() + 60_000) {
        if (!c.refresh_token)
            throw new Error('доступ к «' + name + '» истёк — нужно подключить заново (connect_service)');
        const t = await tokenRequest({ token_url: c.token_url || PROVIDERS[c.provider]?.token_url }, {
            grant_type: 'refresh_token', refresh_token: c.refresh_token, client_id: c.client_id,
            ...(c.client_secret ? { client_secret: c.client_secret } : {}),
        });
        c.access_token = t.access_token;
        if (t.refresh_token)
            c.refresh_token = t.refresh_token;
        c.expires_at = t.expires_in ? Date.now() + Number(t.expires_in) * 1000 : undefined;
        await write(uid, name, c);
    }
    return { headers: { Authorization: 'Bearer ' + c.access_token }, base_url: c.base_url };
}

export async function remove(uid, name) {
    await fs.promises.unlink(file(uid, name)).catch(() => {});
    return true;
}

/**
 * Быстрая предпроверка адреса (по тексту). Окончательную проверку — DNS, закрепление IP, каждый редирект —
 * делает guardedRequest (host/net-guard.js).
 */
export function assertPublicUrl(u) {
    let url;
    try {
        url = new URL(u);
    }
    catch {
        throw new Error('некорректный URL: ' + u);
    }
    if (!/^https?:$/.test(url.protocol))
        throw new Error('только http(s)');
    const h = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal') || h === '0.0.0.0' || h === '::1'
        || /^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h) || /^169\.254\./.test(h)
        || /^172\.(1[6-9]|2\d|3[01])\./.test(h) || /^f[cd][0-9a-f]{2}:/.test(h) || /^fe80:/.test(h))
        throw new Error('адрес во внутренней сети запрещён: ' + h);
    if (net.isIP(h) && isPrivateAddress(h))
        throw new Error('адрес во внутренней сети запрещён: ' + h);
    return url;
}
