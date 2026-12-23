/**
 * Встроенный прокси-браузер WORK (`/_web/<token>/...`):
 *  - работает на том же сервере WORK, но обрабатывается ДО загрузки cookie-сессии WORK (`ssid`);
 *  - изолируется в клиентском <iframe sandbox="allow-scripts allow-forms allow-popups"> (origin: null);
 *  - все исходящие запросы идут через `net-guard` (resolvePublicUrl + защита от SSRF на каждом хопе);
 *  - серверный Cookie Jar хранится в памяти процесса по `uid` (кнопка «Очистить cookies» в UI);
 *  - при отсутствии живого UI (фоновая задача / боковой Консультант) — read-only DOM-fallback через linkedom.
 */
import { randomBytes } from 'node:crypto';
import { parseHTML } from 'linkedom';
import { guardedRequest, planRedirectHop } from '../../host/net-guard.js';
import { buildBridgeScript } from './bridge-script.js';
import { log } from '../agent/log.js';
import { decodeHttpBuffer, encodeInCharset, charsetFromContentType } from '../../host/charset.js';

const MAX_PROXY_BYTES = 15 * 1024 * 1024;
const PROXY_TIMEOUT_MS = 25_000;
// Входящий URL (?u=..., browser_open, connect.js): максимум 8192 символа.
const MAX_URL_LENGTH = 8192;
// Серверные Location-редиректы не проходят через ?u=, поэтому допускаем более длинные OAuth2/OIDC-адреса.
const MAX_REDIRECT_URL_LENGTH = 16384;
// Бюджет закодированного target URL в ?u=... (10 КБ): request line + заголовки браузера укладываются
// в maxHeaderSize сервера (128 КБ в http-server.js) и не дают 431 до обработчика.
const MAX_ENCODED_URL_LENGTH = 10240;
// Цепочка OAuth2/OIDC (сайт → redirect → IdP → login → callback → целевая) бывает длиннее 6 переходов.
const MAX_REDIRECTS = 15;
const PROXY_TTL_MS = 12 * 60 * 60 * 1000;
const MAX_PROXY_SESSIONS = 500;
const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const FORWARD_REQUEST_HEADERS = ['content-type', 'accept', 'x-requested-with', 'x-csrf-token', 'x-xsrf-token'];
// Дополнительные заголовки прокси-браузера, снимаемые при уходе на другой origin
// (общие authorization/cookie/proxy-authorization снимает planRedirectHop из net-guard).
const SENSITIVE_PROXY_HEADERS = [
    'x-requested-with', 'x-csrf-token', 'x-xsrf-token', 'origin', 'referer',
];

/** Сессии прокси-токенов: token -> { token, uid, taskPath, bridgeSecret, lastUrl, lastTitle, createdAt } */
const PROXY_BY_TOKEN = new Map();
/** Индекс по ключу (uid, taskPath): `${uid}::${taskPath}` -> token */
const PROXY_BY_TASK = new Map();
/** In-memory Cookie Jar по uid: uid -> Map<domainKey, Array<{ name, value, domain, path, secure, expires }>> */
const USER_COOKIE_JARS = new Map();
/** Ожидающие RPC-команды в живой UI: reqId -> { resolve, reject, timer, uid, taskPath } */
const PENDING_RPC = new Map();
/** Последнее состояние браузера по ключу `${uid}::${taskPath}`: { url, title, proxyUrl, token, bridgeSecret, updatedAt } */
const TASK_BROWSER_STATE = new Map();
/** Отметка живых UI-вкладок «Браузер»: `${uid}::${taskPath}` -> lastSeenMs */
const ACTIVE_UI_CLIENTS = new Map();

function stateKeyOf(uid, taskPath) {
    return `${String(uid || 'anon')}::${String(taskPath || '/')}`;
}

function gcProxyState(now = Date.now()) {
    for (const [tok, sess] of PROXY_BY_TOKEN.entries()) {
        if (now - (sess.createdAt || 0) > PROXY_TTL_MS) {
            PROXY_BY_TOKEN.delete(tok);
            PROXY_BY_TASK.delete(stateKeyOf(sess.uid, sess.taskPath));
        }
    }
    while (PROXY_BY_TOKEN.size >= MAX_PROXY_SESSIONS) {
        const oldest = PROXY_BY_TOKEN.entries().next().value;
        if (!oldest) break;
        PROXY_BY_TOKEN.delete(oldest[0]);
        PROXY_BY_TASK.delete(stateKeyOf(oldest[1].uid, oldest[1].taskPath));
    }
    for (const [k, st] of TASK_BROWSER_STATE.entries()) {
        if (now - (st?.updatedAt || 0) > PROXY_TTL_MS)
            TASK_BROWSER_STATE.delete(k);
    }
    for (const [k, ts] of ACTIVE_UI_CLIENTS.entries()) {
        if (now - ts > PROXY_TTL_MS)
            ACTIVE_UI_CLIENTS.delete(k);
    }
}

function originOfUrl(raw) {
    try {
        const u = new URL(String(raw || ''));
        return (u.protocol === 'http:' || u.protocol === 'https:') ? u.origin : '';
    }
    catch {
        return '';
    }
}

function markFailedUrl(err, url) {
    if (err && typeof err === 'object') {
        try {
            Object.defineProperty(err, 'failedUrl', { value: url, enumerable: false, configurable: true });
        }
        catch { /* ignore */ }
    }
    return err;
}

/**
 * Безопасный для логов/ошибок вид URL: origin + усечённый путь, query/hash и длинные сегменты пути скрыты
 * (OAuth-callback/токены в пути не попадают в лог и HTML ошибки).
 */
export function maskUrlForDiagnostics(raw) {
    const s = String(raw || '');
    let shown;
    try {
        const u = new URL(s);
        if (u.protocol !== 'http:' && u.protocol !== 'https:') {
            shown = `${u.protocol}…`;
        }
        else {
            const segs = u.pathname.split('/').filter(Boolean).slice(0, 4)
                .map(seg => seg.length > 24 ? '…' : seg);
            shown = `${u.origin}/${segs.join('/')}`
                + (u.search && u.search.length > 1 ? '?…' : '')
                + (u.hash && u.hash.length > 1 ? '#…' : '');
        }
    }
    catch {
        const q = s.indexOf('?');
        const h = s.indexOf('#');
        let cut = s.length;
        if (q >= 0) cut = Math.min(cut, q);
        if (h >= 0) cut = Math.min(cut, h);
        const head = s.slice(0, cut).replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/?#]*@/i, '$1…@');
        shown = head + (q >= 0 ? '?…' : '') + (h >= 0 ? '#…' : '');
    }
    return shown.length > 160 ? shown.slice(0, 159) + '…' : shown;
}

/** Бюджет длины target URL после encodeURIComponent (для ?u=... и заголовка X-Work-Proxy-Url). */
export function assertProxyUrlBudget(raw) {
    const s = String(raw || '');
    const encodedLength = encodeURIComponent(s).length;
    if (encodedLength > MAX_ENCODED_URL_LENGTH)
        throw new Error(`адрес слишком длинный после кодирования (${maskUrlForDiagnostics(s)}): ${encodedLength} больше лимита ${MAX_ENCODED_URL_LENGTH}`);
    return s;
}

function escapeHtml(raw) {
    return String(raw ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

export function assertPublicPageUrl(raw, { maxLength = MAX_URL_LENGTH } = {}) {
    const s = String(raw || '').trim();
    if (!s)
        throw new Error('нужен адрес страницы (http/https)');
    if (maxLength > 0 && s.length > maxLength)
        throw new Error(`адрес слишком длинный (${maskUrlForDiagnostics(s)}): длина ${s.length} больше лимита ${maxLength}`);
    let url;
    try {
        url = new URL(s);
    }
    catch {
        throw new Error('недопустимый адрес: ' + maskUrlForDiagnostics(s).slice(0, 120));
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:')
        throw new Error('разрешены только http и https, получено: ' + url.protocol);
    if (url.username || url.password)
        throw new Error('адрес с учётными данными не допускается');
    return url.href;
}

export function pageHost(href) {
    try {
        return new URL(href).host;
    }
    catch {
        return String(href || '');
    }
}

export function ensureProxySession({ uid = 'anon', taskPath = '/' } = {}) {
    const u = String(uid || 'anon');
    const tp = String(taskPath || '/');
    const key = stateKeyOf(u, tp);
    const existingTok = PROXY_BY_TASK.get(key);
    if (existingTok && PROXY_BY_TOKEN.has(existingTok))
        return PROXY_BY_TOKEN.get(existingTok);
    gcProxyState();
    const token = randomBytes(18).toString('hex');
    const bridgeSecret = randomBytes(16).toString('hex');
    const sess = {
        token,
        uid: u,
        taskPath: tp,
        bridgeSecret,
        lastUrl: '',
        lastTitle: '',
        charset: 'utf-8',
        createdAt: Date.now(),
    };
    PROXY_BY_TOKEN.set(token, sess);
    PROXY_BY_TASK.set(key, token);
    return sess;
}

export function getProxySession(token) {
    return PROXY_BY_TOKEN.get(String(token || '')) || null;
}

export function proxyUrlOf(token, targetUrl) {
    return `/_web/${encodeURIComponent(token)}/?u=${encodeURIComponent(String(targetUrl || ''))}`;
}

// ── Cookie Jar (в памяти, по uid) ──────────────────────────────────────────────

function jarOf(uid) {
    const u = String(uid || 'anon');
    let jar = USER_COOKIE_JARS.get(u);
    if (!jar)
        USER_COOKIE_JARS.set(u, jar = new Map());
    return jar;
}

export function clearUserCookies(uid) {
    const u = String(uid || 'anon');
    USER_COOKIE_JARS.delete(u);
    return { ok: true };
}

function domainMatches(cookieDomain, host) {
    const cd = String(cookieDomain || '').toLowerCase().replace(/^\./, '');
    const h = String(host || '').toLowerCase();
    if (!cd)
        return false;
    return h === cd || h.endsWith('.' + cd);
}

function parseSetCookieLine(rawLine, reqUrl) {
    const parts = String(rawLine || '').split(';').map(p => p.trim()).filter(Boolean);
    if (!parts.length)
        return null;
    const eq = parts[0].indexOf('=');
    if (eq <= 0)
        return null;
    const name = parts[0].slice(0, eq).trim();
    const value = parts[0].slice(eq + 1).trim();
    if (!name)
        return null;
    const u = new URL(reqUrl);
    let domain = u.hostname.toLowerCase();
    let hostOnly = true;
    let cookiePath = '/';
    let secure = false;
    let expires = 0;
    for (let i = 1; i < parts.length; i++) {
        const kv = parts[i];
        const idx = kv.indexOf('=');
        const k = (idx >= 0 ? kv.slice(0, idx) : kv).trim().toLowerCase();
        const v = idx >= 0 ? kv.slice(idx + 1).trim() : '';
        if (k === 'domain' && v) {
            const clean = v.toLowerCase().replace(/^\./, '');
            if (domainMatches(clean, u.hostname)) {
                domain = clean;
                hostOnly = false;
            }
        }
        else if (k === 'path' && v.startsWith('/')) {
            cookiePath = v;
        }
        else if (k === 'secure') {
            secure = true;
        }
        else if (k === 'max-age') {
            const sec = Number(v);
            if (Number.isFinite(sec))
                expires = Date.now() + sec * 1000;
        }
        else if (k === 'expires' && !expires) {
            const ts = Date.parse(v);
            if (Number.isFinite(ts))
                expires = ts;
        }
    }
    return { name, value, domain, hostOnly, path: cookiePath, secure, expires };
}

export function storeSetCookies(uid, reqUrl, setCookieHeader) {
    if (!setCookieHeader)
        return;
    const lines = Array.isArray(setCookieHeader) ? setCookieHeader : [setCookieHeader];
    const jar = jarOf(uid);
    const now = Date.now();
    for (const line of lines) {
        const c = parseSetCookieLine(line, reqUrl);
        if (!c)
            continue;
        const list = jar.get(c.domain) || [];
        const filtered = list.filter(x => !(x.name === c.name && x.path === c.path) && (!x.expires || x.expires > now));
        if (!c.expires || c.expires > now)
            filtered.push(c);
        jar.set(c.domain, filtered);
    }
}

export function getCookieHeader(uid, reqUrl) {
    const jar = USER_COOKIE_JARS.get(String(uid || 'anon'));
    if (!jar || !jar.size)
        return '';
    let u;
    try { u = new URL(reqUrl); }
    catch { return ''; }
    const now = Date.now();
    const host = u.hostname.toLowerCase();
    const pathname = u.pathname || '/';
    const isHttps = u.protocol === 'https:';
    const pairs = [];
    for (const [dom, list] of jar.entries()) {
        if (!domainMatches(dom, host))
            continue;
        for (const c of list) {
            if (c.expires && c.expires <= now)
                continue;
            if (c.hostOnly && host !== c.domain)
                continue;
            if (c.secure && !isHttps)
                continue;
            if (!pathname.startsWith(c.path || '/'))
                continue;
            pairs.push(`${c.name}=${c.value}`);
        }
    }
    return pairs.join('; ');
}

// ── Запрос с ручными редиректами, CookieJar и net-guard ───────────────────────

export async function proxyFetchWithJar(uid, rawUrl, opts = {}) {
    let method = String(opts.method || 'GET').toUpperCase();
    let body = opts.body ?? undefined;
    let target = assertPublicPageUrl(rawUrl, { maxLength: opts.maxUrlLength || MAX_URL_LENGTH });
    // Origin исходного документа (страницы в iframe): на кросс-доменном редиректе не подменяем его
    // origin'ом целевого домена, иначе обходится CSRF-проверка Origin на принимающей стороне.
    let syntheticOrigin = originOfUrl(opts.origin) || new URL(target).origin;
    const extraHeaders = { ...(opts.headers || {}) };
    const netOpts = opts.netOpts || {};
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
        const cookieHdr = getCookieHeader(uid, target);
        const headers = {
            'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
            accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,application/json;q=0.8,*/*;q=0.7',
            'accept-language': 'ru-RU,ru;q=0.9,en-US;q=0.8,en;q=0.7',
            ...extraHeaders,
            ...(cookieHdr ? { cookie: cookieHdr } : {}),
        };
        // SPA-авторизация проверяет Origin на мутирующих запросах: подставляем origin исходного документа,
        // никогда не пробрасывая Origin/Cookie самого WORK.
        if (MUTATING_METHODS.has(method) && syntheticOrigin)
            headers.origin = syntheticOrigin;
        const res = await guardedRequest(target, {
            method,
            headers,
            body,
            maxBytes: opts.maxBytes || MAX_PROXY_BYTES,
            timeoutMs: opts.timeoutMs || PROXY_TIMEOUT_MS,
            followRedirects: false,
            signal: opts.signal,
            ...netOpts,
        });
        storeSetCookies(uid, res.url || target, res.headers['set-cookie']);
        const loc = res.headers.location;
        if (res.status >= 300 && res.status < 400 && loc) {
            let next;
            try {
                next = new URL(loc, res.url || target);
            }
            catch {
                throw new Error('Некорректный адрес перенаправления');
            }
            try {
                assertPublicPageUrl(next.href, { maxLength: MAX_REDIRECT_URL_LENGTH });
            }
            catch (err) {
                throw markFailedUrl(err, next.href);
            }
            const crossOrigin = next.origin !== new URL(target).origin;
            // Общая с net-guard политика 3xx: 307/308 с телом на другой origin — отказ,
            // смена origin снимает чувствительные заголовки, 301/302/303+ иначе переводят в GET.
            let plan;
            try {
                plan = planRedirectHop({
                    status: res.status,
                    crossOrigin,
                    nextOrigin: next.origin,
                    method,
                    hasBody: Boolean(body && body.length),
                    headers: extraHeaders,
                    sensitiveHeaders: SENSITIVE_PROXY_HEADERS,
                });
            }
            catch (err) {
                throw markFailedUrl(err, next.href);
            }
            method = plan.method;
            if (plan.dropBody)
                body = undefined;
            for (const k of plan.dropHeaders)
                delete extraHeaders[k];
            // Синтетический Origin — тоже снятый на кросс-доменном переходе заголовок (как в net-guard):
            // не подставляем его заново, в т.ч. на сохраняющем метод 307/308 без тела.
            if (crossOrigin)
                syntheticOrigin = '';
            target = next.href;
            continue;
        }
        return { ...res, finalUrl: res.url || target };
    }
    throw new Error('Слишком много перенаправлений');
}

// ── Переписывание HTML / CSS для работы в прокси ───────────────────────────────

function absHttpUrl(raw, base) {
    const s = String(raw || '').trim();
    if (!s || s.startsWith('#') || /^(?:data:|blob:|mailto:|tel:|javascript:)/i.test(s))
        return '';
    if (s.startsWith('/_web/'))
        return '';
    try {
        const u = new URL(s, base);
        return (u.protocol === 'http:' || u.protocol === 'https:') ? u.href : '';
    }
    catch {
        return '';
    }
}

function rewriteSrcset(val, token, baseUrl) {
    return String(val || '').split(',').map(part => {
        const trimmed = part.trim();
        if (!trimmed)
            return '';
        const ws = trimmed.search(/\s/);
        const u = ws > 0 ? trimmed.slice(0, ws) : trimmed;
        const rest = ws > 0 ? trimmed.slice(ws) : '';
        const abs = absHttpUrl(u, baseUrl);
        return abs ? (proxyUrlOf(token, abs) + rest) : trimmed;
    }).filter(Boolean).join(', ');
}

export function rewriteCssUrls(css, token, baseUrl) {
    return String(css || '').replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi, (all, q, raw) => {
        const abs = absHttpUrl(raw, baseUrl);
        if (!abs)
            return all;
        return `url("${proxyUrlOf(token, abs)}")`;
    });
}

export function rewriteHtmlForProxy(html, { token, targetUrl, bridgeSecret, status = 0, proxyError = '' }) {
    let s = String(html || '');
    // Срезаем meta CSP/X-Frame-Options и integrity/nonce
    s = s.replace(/<meta\b[^>]*http-equiv\s*=\s*["']?(?:content-security-policy|x-frame-options)["']?[^>]*>/gi, '');
    s = s.replace(/\s+(?:integrity|nonce)\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');
    // Страница перекодируется в UTF-8: убираем старую мету кодировки, чтобы браузер не переключился обратно
    s = s.replace(/<meta\b(?![^>]*http-equiv)[^>]*\bcharset\s*=\s*["']?[^"'>\s]+["']?[^>]*>/gi, '<meta charset="utf-8">');
    s = s.replace(/(<meta\b[^>]*http-equiv\s*=\s*["']?content-type["']?[^>]*content\s*=\s*["'][^"']*charset\s*=\s*)[a-z0-9._-]+/gi, '$1utf-8');

    // Переписываем атрибуты href, src, action, poster
    s = s.replace(/\b(href|src|action|poster)\s*=\s*("([^"]*)"|'([^']*)')/gi, (all, attrName, _q, dq, sq) => {
        const raw = dq !== undefined ? dq : (sq !== undefined ? sq : '');
        const abs = absHttpUrl(raw, targetUrl);
        if (!abs)
            return all;
        const proxied = proxyUrlOf(token, abs).replace(/"/g, '&quot;');
        return `${attrName}="${proxied}"`;
    });
    s = s.replace(/\bsrcset\s*=\s*("([^"]*)"|'([^']*)')/gi, (all, _q, dq, sq) => {
        const raw = dq !== undefined ? dq : (sq !== undefined ? sq : '');
        const next = rewriteSrcset(raw, token, targetUrl).replace(/"/g, '&quot;');
        return `srcset="${next}"`;
    });
    // Убираем target="_blank" чтобы клики оставались внутри песочницы
    s = s.replace(/\btarget\s*=\s*["']?_blank["']?/gi, 'target="_self"');

    const bridgeTag = buildBridgeScript({ token, targetUrl, bridgeSecret, status, proxyError });
    if (/<head\b[^>]*>/i.test(s))
        return s.replace(/<head\b[^>]*>/i, m => m + '\n' + bridgeTag);
    if (/<html\b[^>]*>/i.test(s))
        return s.replace(/<html\b[^>]*>/i, m => m + '\n<head>' + bridgeTag + '</head>');
    return bridgeTag + '\n' + s;
}

// ── HTTP-обработчик /_web/<token>/... (ДО чтения ssid!) ────────────────────────

function parseRawUrlFromProxyRequest(reqUrl, token, sess, referer) {
    const prefix = `/_web/${token}`;
    const qIdx = reqUrl.indexOf('?');
    const pathname = qIdx >= 0 ? reqUrl.slice(0, qIdx) : reqUrl;
    const query = qIdx >= 0 ? reqUrl.slice(qIdx + 1) : '';
    const params = new URLSearchParams(query);
    const explicit = params.get('u');
    if (explicit)
        return explicit;
    // Относительный путь SPA / подресурса (например, /_web/<token>/assets/main.js)
    const tail = pathname.slice(prefix.length) || '/';
    let base = sess.lastUrl || '';
    if (referer) {
        try {
            const refU = new URL(referer).searchParams.get('u');
            if (refU)
                base = refU;
        }
        catch { /* ignore */ }
    }
    if (!base)
        throw new Error('Не указан целевой адрес ?u=');
    params.delete('u');
    const qs = params.toString();
    return new URL(tail + (qs ? '?' + qs : ''), base).href;
}

const STRIP_RESPONSE_HEADERS = new Set([
    'set-cookie', 'set-cookie2', 'x-frame-options', 'content-security-policy',
    'content-security-policy-report-only', 'cross-origin-opener-policy',
    'cross-origin-embedder-policy', 'cross-origin-resource-policy',
    'content-length', 'content-encoding', 'transfer-encoding', 'connection',
    'access-control-allow-origin', 'access-control-allow-credentials',
]);

export async function handleWebProxyHttp(request, response, readBody, opts = {}) {
    const rawReqUrl = String(request.url || '/');
    const reqPath = rawReqUrl.split('?')[0];
    const m = reqPath.match(/^\/_web\/([a-f0-9]+)(\/.*)?$/i);
    if (!m)
        return false;
    const token = m[1];
    const sess = getProxySession(token);
    if (!sess) {
        response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff' });
        response.end('Прокси-сессия не найдена или устарела');
        return true;
    }
    if (request.method === 'OPTIONS') {
        response.writeHead(204, {
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Methods': 'GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS',
            'Access-Control-Allow-Headers': 'Content-Type, Accept, X-Requested-With, X-CSRF-Token, X-XSRF-Token',
            'X-Content-Type-Options': 'nosniff',
        });
        response.end();
        return true;
    }
    let targetUrl;
    let maxUrlLength = MAX_URL_LENGTH;
    try {
        const rawTarget = parseRawUrlFromProxyRequest(rawReqUrl, token, sess, request.headers?.referer);
        // Прямой пользовательский ?u= ограничен 8192; повторное открытие уже разрешённого сервером
        // URL (длинный OAuth2-редирект из состояния задачи/сессии) допускается до лимита редиректа.
        const savedUrl = (sess.taskPath ? getTaskBrowserState(sess.uid, sess.taskPath)?.url : '') || sess.lastUrl || '';
        const repeatEntry = Boolean(savedUrl && String(rawTarget || '').trim() === savedUrl);
        if (repeatEntry)
            maxUrlLength = MAX_REDIRECT_URL_LENGTH;
        targetUrl = assertPublicPageUrl(rawTarget, { maxLength: maxUrlLength });
        assertProxyUrlBudget(targetUrl);
    }
    catch (err) {
        response.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff' });
        response.end(String(err?.message || err));
        return true;
    }

    try {
        const method = String(request.method || 'GET').toUpperCase();
        // Состояние задачи (текущий URL/заголовок) обновляем только по навигации документа в iframe,
        // а не по XHR/fetch-запросам страницы, возвращающим HTML-фрагменты.
        const fetchDest = String(request.headers?.['sec-fetch-dest'] || '').toLowerCase();
        const fetchMode = String(request.headers?.['sec-fetch-mode'] || '').toLowerCase();
        const isTopDocument = fetchDest
            ? ['document', 'iframe', 'frame'].includes(fetchDest)
            : (!fetchMode || fetchMode === 'navigate');
        let reqBody;
        const reqCt = String(request.headers['content-type'] || '');
        // Браузер отправляет форму в UTF-8 (страница уже отдана с charset=utf-8),
        // а сайт может ждать свою исходную кодировку (например windows-1251) — перекодируем обратно.
        if (method !== 'GET' && method !== 'HEAD' && typeof readBody === 'function') {
            reqBody = await readBody(request, MAX_PROXY_BYTES);
            const targetCharset = sess.charset || 'utf-8';
            if (reqBody && /application\/x-www-form-urlencoded/i.test(reqCt) && targetCharset !== 'utf-8' && Buffer.isBuffer(reqBody))
                reqBody = encodeInCharset(reqBody.toString('utf-8'), targetCharset);
        }
        const fwdHeaders = {};
        for (const name of FORWARD_REQUEST_HEADERS) {
            const val = request.headers[name];
            if (val == null || val === '')
                continue;
            fwdHeaders[name] = Array.isArray(val) ? val.join(', ') : String(val);
        }

        const res = await proxyFetchWithJar(sess.uid, targetUrl, {
            method,
            headers: fwdHeaders,
            body: reqBody,
            origin: originOfUrl(sess.lastUrl) || originOfUrl(targetUrl),
            maxUrlLength,
            netOpts: opts.netOpts,
        });
        const finalUrl = res.finalUrl || targetUrl;
        try {
            assertProxyUrlBudget(finalUrl);
        }
        catch (err) {
            throw markFailedUrl(err, finalUrl);
        }
        const ct = String(res.headers['content-type'] || 'application/octet-stream');
        const outHeaders = {
            'X-Content-Type-Options': 'nosniff',
            'Referrer-Policy': 'no-referrer',
            'Cache-Control': 'no-store',
            'Access-Control-Allow-Origin': '*',
            'X-Work-Proxy-Url': encodeURIComponent(finalUrl),
        };
        for (const [k, v] of Object.entries(res.headers || {})) {
            const lk = k.toLowerCase();
            if (!STRIP_RESPONSE_HEADERS.has(lk) && v != null)
                outHeaders[k] = Array.isArray(v) ? v.join(', ') : String(v);
        }

        let payload = res.body;
        if (/text\/html|application\/xhtml\+xml/i.test(ct)) {
            const decoded = decodeHttpBuffer(res.body, ct, { html: true });
            const html = decoded.text;
            sess.charset = decoded.charset || 'utf-8';
            const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
            const title = titleMatch ? titleMatch[1].replace(/\s+/g, ' ').trim() : '';
            if (isTopDocument) {
                sess.lastUrl = finalUrl;
                if (title)
                    sess.lastTitle = title;
                if (sess.taskPath) {
                    TASK_BROWSER_STATE.set(stateKeyOf(sess.uid, sess.taskPath), {
                        url: finalUrl,
                        title: title || sess.lastTitle || pageHost(finalUrl),
                        proxyUrl: proxyUrlOf(sess.token, finalUrl),
                        token: sess.token,
                        bridgeSecret: sess.bridgeSecret,
                        updatedAt: Date.now(),
                    });
                }
            }
            const rewritten = rewriteHtmlForProxy(html, {
                token: sess.token,
                targetUrl: finalUrl,
                bridgeSecret: sess.bridgeSecret,
                status: res.status || 200,
            });
            payload = Buffer.from(rewritten, 'utf-8');
            outHeaders['content-type'] = 'text/html; charset=utf-8';
        }
        else if (/text\/css/i.test(ct)) {
            const cssCharset = charsetFromContentType(ct) || sess.charset || 'utf-8';
            const decodedCss = decodeHttpBuffer(res.body, `text/css; charset=${cssCharset}`, { html: false }).text;
            const rewrittenCss = rewriteCssUrls(decodedCss, sess.token, finalUrl);
            payload = Buffer.from(rewrittenCss, 'utf-8');
            outHeaders['content-type'] = 'text/css; charset=utf-8';
        }
        else if (/text\/(?:javascript|plain)|application\/(?:javascript|x-javascript|ecmascript)/i.test(ct)) {
            const headerCharset = charsetFromContentType(ct);
            const cs = headerCharset || sess.charset || 'utf-8';
            if (cs !== 'utf-8') {
                const decoded = decodeHttpBuffer(res.body, `text/plain; charset=${cs}`, { html: false }).text;
                payload = Buffer.from(decoded, 'utf-8');
                outHeaders['content-type'] = String(ct).replace(/charset\s*=\s*["']?[a-z0-9._-]+/i, 'charset=utf-8') + (/charset\s*=/i.test(ct) ? '' : '; charset=utf-8');
            }
        }

        response.writeHead(res.status || 200, outHeaders);
        response.end(method === 'HEAD' ? undefined : payload);
    }
    catch (err) {
        const msg = String(err?.message || err);
        const failedUrl = err?.failedUrl || targetUrl;
        const safeUrl = maskUrlForDiagnostics(failedUrl);
        log.warn('web-proxy.http', safeUrl, msg);
        const code = /внутренняя сеть|недопустимый/i.test(msg) ? 403 : 502;
        const escaped = escapeHtml(msg);
        const escapedUrl = escapeHtml(safeUrl);
        const errorHtml = `<!doctype html><html><head><meta charset="utf-8"><title>Не удалось загрузить страницу</title></head><body style="font-family:sans-serif;padding:24px;color:#334155"><h3>Не удалось загрузить страницу</h3><p>${escaped}</p><p style="font-size:12px;opacity:.75">${escapedUrl}</p></body></html>`;
        const rewritten = rewriteHtmlForProxy(errorHtml, {
            token: sess.token,
            // В скрипт-мост не передаём ни сырой, ни замаскированный URL: иначе UI/browser_ping
            // сохранят «…»-заглушку в состоянии задачи; в тексте ошибки уже есть безопасный вид.
            targetUrl: '',
            bridgeSecret: sess.bridgeSecret,
            status: code,
            proxyError: msg,
        });
        response.writeHead(code, { 'Content-Type': 'text/html; charset=utf-8', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' });
        response.end(rewritten);
    }
    return true;
}

// ── Серверный read-only DOM-fallback (linkedom) для фона и бокового Консультанта ──

export function extractDomSnapshotFromHtml(html, finalUrl) {
    const { document } = parseHTML(String(html || ''));
    const title = String(document.title || '').replace(/\s+/g, ' ').trim();
    const lines = [];
    const seen = new Set();
    let totalChars = 0;
    let refIdx = 0;
    const clean = s => String(s || '').replace(/\s+/g, ' ').trim();
    const push = l => {
        if (!l || totalChars >= 15000)
            return;
        totalChars += l.length + 1;
        lines.push(l);
    };
    const walk = (node) => {
        if (!node || totalChars >= 15000)
            return;
        if (node.nodeType === 3) {
            const t = clean(node.nodeValue);
            if (t && t.length > 1 && !seen.has(t)) {
                seen.add(t);
                push(t);
            }
            return;
        }
        if (node.nodeType !== 1)
            return;
        const tag = String(node.tagName || '').toUpperCase();
        if (['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'HEAD', 'SVG'].includes(tag))
            return;
        if (node.hasAttribute?.('hidden'))
            return;
        const styleAttr = String(node.getAttribute?.('style') || '');
        if (/(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)\b/i.test(styleAttr))
            return;
        if (tag === 'INPUT' && String(node.getAttribute?.('type') || '').toLowerCase() === 'hidden')
            return;
        const role = String(node.getAttribute?.('role') || '').toLowerCase();
        if ((tag === 'A' && node.getAttribute?.('href')) || ['BUTTON', 'INPUT', 'TEXTAREA', 'SELECT'].includes(tag) || ['button', 'link'].includes(role)) {
            refIdx++;
            const lbl = clean(node.getAttribute?.('aria-label') || node.getAttribute?.('title') || node.getAttribute?.('placeholder') || node.textContent || '');
            if (tag === 'INPUT') {
                const tp = (node.getAttribute?.('type') || 'text').toLowerCase();
                push(`[${refIdx}] input(${tp})${lbl ? ` "${lbl.slice(0, 80)}"` : ''}`);
            }
            else if (tag === 'A') {
                const href = absHttpUrl(node.getAttribute?.('href'), finalUrl);
                if (lbl) seen.add(lbl);
                push(`[${refIdx}] link "${(lbl || href).slice(0, 80)}"${href ? ' -> ' + href.slice(0, 120) : ''}`);
            }
            else {
                if (lbl) seen.add(lbl);
                push(`[${refIdx}] ${tag.toLowerCase()} "${lbl.slice(0, 80)}"`);
            }
            return;
        }
        for (const ch of node.childNodes || [])
            walk(ch);
    };
    if (document.body)
        walk(document.body);
    return { title, url: finalUrl, text: lines.join('\n'), refsCount: refIdx };
}

export async function fetchDomFallback(uid, targetUrl, opts = {}) {
    // Повторный серверный запрос идёт по уже разрешённому URL (в т.ч. после длинного редиректа),
    // поэтому символический лимит — как у Location-редиректа, а бюджет ?u=... проверяется до и после.
    const startUrl = assertProxyUrlBudget(assertPublicPageUrl(targetUrl, { maxLength: MAX_REDIRECT_URL_LENGTH }));
    const res = await proxyFetchWithJar(uid, startUrl, {
        netOpts: opts.netOpts,
        signal: opts.signal,
        maxUrlLength: MAX_REDIRECT_URL_LENGTH,
    });
    const status = Number(res.status) || 0;
    const finalUrl = assertProxyUrlBudget(res.finalUrl || startUrl);
    const ct = String(res.headers['content-type'] || '');
    const decoded = decodeHttpBuffer(res.body, ct, { html: /html/i.test(ct) });
    const raw = decoded.text;
    if (status >= 500) {
        const snippet = raw.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);
        throw new Error('Сайт ответил ошибкой HTTP ' + status + (snippet ? ': ' + snippet : ''));
    }
    if (!/html/i.test(ct)) {
        return {
            title: pageHost(finalUrl),
            url: finalUrl,
            text: raw.slice(0, 15000),
            refsCount: 0,
            status,
        };
    }
    return { ...extractDomSnapshotFromHtml(raw, finalUrl), status };
}

// ── Состояние браузера задачи и RPC к открытому UI (microchat-browser) ────────

export function noteBrowserClientAlive(uidOrTaskPath, maybeTaskPath) {
    const uid = String(maybeTaskPath !== undefined ? uidOrTaskPath : 'anon');
    const tp = String(maybeTaskPath !== undefined ? maybeTaskPath : uidOrTaskPath);
    if (!tp)
        return;
    ACTIVE_UI_CLIENTS.set(stateKeyOf(uid, tp), Date.now());
    // Вкладка «Браузер» только что смонтировалась: продлеваем ожидание уже отправленной
    // команды (первый browser_open), чтобы она не ушла в DOM-fallback по короткому таймауту.
    for (const p of PENDING_RPC.values()) {
        if (p.uid === uid && p.taskPath === tp && typeof p.onClientAlive === 'function')
            p.onClientAlive();
    }
}

export function isBrowserClientAlive(uidOrTaskPath, maybeTaskPath, maxAgeMs = 45_000) {
    const hasUid = typeof maybeTaskPath === 'string';
    const uid = hasUid ? uidOrTaskPath : 'anon';
    const tp = hasUid ? maybeTaskPath : uidOrTaskPath;
    const age = typeof maybeTaskPath === 'number' ? maybeTaskPath : maxAgeMs;
    const ts = ACTIVE_UI_CLIENTS.get(stateKeyOf(uid, tp));
    return Boolean(ts && (Date.now() - ts) < age);
}

export function getTaskBrowserState(uidOrTaskPath, maybeTaskPath) {
    const hasUid = typeof maybeTaskPath === 'string';
    const uid = hasUid ? uidOrTaskPath : 'anon';
    const tp = hasUid ? maybeTaskPath : uidOrTaskPath;
    return TASK_BROWSER_STATE.get(stateKeyOf(uid, tp)) || null;
}

export function updateTaskBrowserState(uidOrTaskPath, taskPathOrPatch, maybePatch) {
    const hasUid = typeof taskPathOrPatch === 'string';
    const uid = hasUid ? uidOrTaskPath : 'anon';
    const taskPath = hasUid ? taskPathOrPatch : uidOrTaskPath;
    const patch = (hasUid ? maybePatch : taskPathOrPatch) || {};
    if (!taskPath)
        return null;
    const key = stateKeyOf(uid, taskPath);
    const prev = TASK_BROWSER_STATE.get(key) || {};
    const next = { ...prev, ...patch, updatedAt: Date.now() };
    TASK_BROWSER_STATE.set(key, next);
    return next;
}

export function resolveBrowserRpc(reqId, payload, uid = null) {
    const p = PENDING_RPC.get(String(reqId || ''));
    if (!p)
        return false;
    if (uid != null && String(uid) !== p.uid)
        return false;
    PENDING_RPC.delete(String(reqId));
    clearTimeout(p.timer);
    if (payload?.url || payload?.title) {
        updateTaskBrowserState(p.uid, p.taskPath, {
            ...(payload.url ? { url: payload.url } : {}),
            ...(payload.title ? { title: payload.title } : {}),
        });
    }
    if (payload?.ok)
        p.resolve(payload.result);
    else
        p.reject(new Error(payload?.error || 'Браузер не выполнил команду'));
    return true;
}

export async function dispatchBrowserRpc(ctx, op, args = {}, { timeoutMs = 8000 } = {}) {
    const taskPath = String(ctx?.task?.path || '');
    const uid = String(ctx?.session?.uid || 'anon');
    const emit = ctx?.host?.emit;
    if (!taskPath || typeof emit !== 'function')
        return { handledByUi: false };

    const sess = ensureProxySession({ uid, taskPath });
    const reqId = randomBytes(8).toString('hex');
    const startedAt = Date.now();
    const activeAtStart = isBrowserClientAlive(uid, taskPath);
    // Первый browser_open часто открывает вкладку «Браузер» с нуля: короткий стартовый
    // таймаут, а при появлении вкладки (noteBrowserClientAlive) продлеваем его до полного.
    const initialWait = activeAtStart ? timeoutMs : (op === 'open' ? Math.min(timeoutMs, 3000) : 1500);

    return new Promise((resolve, reject) => {
        const entry = {
            uid,
            taskPath,
            timer: null,
            resolve: (result) => resolve({ handledByUi: true, result }),
            reject,
        };
        let extended = activeAtStart;
        const arm = (ms) => {
            entry.timer = setTimeout(() => {
                PENDING_RPC.delete(reqId);
                resolve({ handledByUi: false });
            }, ms);
        };
        entry.onClientAlive = () => {
            if (extended)
                return;
            extended = true;
            clearTimeout(entry.timer);
            arm(Math.max(1000, timeoutMs - (Date.now() - startedAt)));
        };
        arm(initialWait);
        PENDING_RPC.set(reqId, entry);
        try {
            emit({
                field: 'browser_cmd',
                reqId,
                op,
                args,
                token: sess.token,
                bridgeSecret: sess.bridgeSecret,
                proxyUrl: args?.url ? proxyUrlOf(sess.token, args.url) : undefined,
            });
        }
        catch (err) {
            clearTimeout(entry.timer);
            PENDING_RPC.delete(reqId);
            reject(err);
        }
    });
}
