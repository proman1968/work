import * as http from 'node:http';
import * as http2 from 'node:http2';
import * as fs from 'node:fs';
import { spawn } from 'node:child_process';
import process from 'node:process';
import * as mime from 'mime-types';
import * as zlib from 'node:zlib';
import { pipeline, Readable } from 'node:stream';
import multiparty from 'multiparty';
import { createHash } from 'node:crypto';
import { PORT, TLSPORT, TLSHOST, LOCAL_ORIGIN, HOST, DEV_MODE, MAX_BODY_BYTES, MAX_UPLOAD_BYTES } from './config.js';
import * as CORE from '../server/index.js';
import { $server } from '../server/server.js';
import * as GATEWAY from '../server/access/gateway.js';
import { markUpload } from '../server/upload-mark.js';
import { dispatchModuleHttp, isSessionAllowedForHost } from './http-routes.js';
import { pickTildeSingle } from './tilde-single.js';
export { pickTildeSingle } from './tilde-single.js';
import { rememberTrustedOrigin } from './websocket.js';

/** Активное содержимое из пользовательских зон (html/svg/xml/js) — в песочнице: нельзя исполнить на нашем домене. */
const ACTIVE_TYPE = /^(text\/html|image\/svg\+xml|application\/xhtml\+xml|text\/xml|application\/xml|application\/javascript|text\/javascript)/i;
const SYSTEM_PREFIX = /^\/(\$server|sources|oda)(\/|$)/;
/** Песочница пользовательского HTML: без allow-same-origin — уникальный непрозрачный источник. */
export const SANDBOX_CSP = 'sandbox allow-scripts allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox allow-downloads';

/**
 * Безопасный мост кликов по WORK-ссылкам для пользовательских .html в песочнице:
 * скрипт не получает доступ к родителю (sandbox не ослабляется), валидирует WORK-путь
 * и отправляет postMessage { type:'work:open-link', href, path, view } родительскому UI.
 */
export function injectWorkLinkBridge(html) {
    const src = String(html ?? '');
    if (!src || src.includes('data-work-link-bridge'))
        return src;
    const bridge = `<script data-work-link-bridge="1">(function(){try{if(window.__workLinkBridgeBound)return;window.__workLinkBridgeBound=true;`
        + `function parseTarget(raw){if(!raw||/^(javascript|mailto|data|blob|tel):/i.test(raw))return null;`
        + `var url;try{url=new URL(raw,document.baseURI||location.href);}catch(e){return null;}`
        + `var rawStr=String(raw).trim();`
        + `if(/^(https?:)?\\/\\//i.test(rawStr)){try{if(url.origin!==new URL(document.baseURI||location.href).origin)return null;}catch(e){return null;}}`
        + `var path='';try{path=decodeURIComponent(url.pathname||'');}catch(e){path=url.pathname||'';}`
        + `var view='';var m=path.match(/^(.*?)\\/~\\/handlers\\/(?:pages\\/)?form\\/?(?:index\\.html)?$/i);`
        + `if(m){path=m[1]||'/';view=String(url.searchParams.get('view')||'');}`
        + `if(!path||path.charAt(0)!=='/'||path.charAt(1)==='/'||path.indexOf('..')!==-1)return null;`
        + `var seg=path.slice(1).split('/')[0];`
        + `if(!/^\\$[\\w-]+$/.test(seg)&&!/^[A-Z][A-Z0-9_.-]+$/.test(seg)&&!/^(sources|oda|docs|rules|scripts|tests)$/.test(seg))return null;`
        + `return {path:path,view:view};}`
        + `document.addEventListener('click',function(e){var a=e.target&&e.target.closest?e.target.closest('a[href]'):null;if(!a)return;`
        + `var raw=a.getAttribute('href')||'';var t=parseTarget(raw);if(!t)return;e.preventDefault();e.stopPropagation();`
        + `try{window.parent.postMessage({type:'work:open-link',href:raw,path:t.path,view:t.view},'*');}catch(err){}},true);`
        + `}catch(err){}})();<\/script>`;
    const idx = src.toLowerCase().lastIndexOf('</body>');
    return idx >= 0 ? src.slice(0, idx) + bridge + src.slice(idx) : src + bridge;
}

function isLoopback(request) {
    const a = String(request.socket?.remoteAddress || '');
    return a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1';
}

function isSecure(request) {
    return !!request.socket?.encrypted || String(request.headers?.['x-forwarded-proto'] || '').split(',')[0].trim() === 'https';
}

/** Cookie сессии: HttpOnly, SameSite=Lax (не уходит с кросс-сайтовыми POST/подзапросами), Secure по TLS. */
function sessionCookie(session, request) {
    return `ssid=${session.ssid}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${30 * 24 * 3600}` + (isSecure(request) ? '; Secure' : '');
}

/** Файл пользовательских данных (не системный код/UI) — отдаётся с sandbox для активных типов. */
function isUserContent(item) {
    const path = String(item?.path || '');
    if (SYSTEM_PREFIX.test(path))
        return false;
    try {
        const owner = item.$owner || item.$class;
        const kind = owner?.areaOf?.(item)?.kind;
        return kind !== 'system';
    }
    catch {
        return true;
    }
}

async function readBody(request, limit) {
    const chunks = [];
    let size = 0;
    for await (const chunk of request) {
        size += chunk.length;
        if (size > limit)
            throw new Error('Тело запроса больше допустимого размера');
        chunks.push(chunk);
    }
    return Buffer.concat(chunks);
}

const COMPRESS_MAX = 8 * 1024 * 1024;
const STATIC_CACHE = 'must-revalidate, public, max-age=3600';
/** В dev — всегда ревалидация (304 по ETag дешёв), правки видны сразу. */
const DEV_CACHE = 'no-cache';
const STATIC_PATH = /\.(m?js|css|svg|png|jpe?g|gif|webp|ico|wasm|map|woff2?|ttf|mp3)$/i;
/**
 * Медиа-статика, которую браузер запрашивает сам (иконки push-уведомлений, badge, favicon, манифест,
 * шрифты). Её отсутствие — не ошибка сервера и не повод писать в лог: отвечаем тихим 404.
 */
const MISSING_ASSET_PATH = /\.(png|jpe?g|gif|webp|avif|svg|ico|webmanifest|woff2?|ttf|otf|mp3|wav|mp4)$/i;

/** ETag тела файла: собранная строка — хеш содержимого, файл на диске — размер+mtime. */
function etagOf(item, result) {
    if (typeof result === 'string')
        return '"' + createHash('sha1').update(result).digest('base64url').slice(0, 20) + '"';
    const st = item?.stat;
    if (st?.mtimeMs)
        return 'W/"' + st.size.toString(36) + '-' + Math.floor(st.mtimeMs).toString(36) + '"';
    return null;
}

function resolveFileContentType(item) {
    // Типизатор `$ext` главнее системного mime (кастомные расширения / JSON-типы)
    const fromType = item?.contentType || item?.DATA?.contentType;
    if (fromType)
        return fromType;
    return mime.contentType(item?.id) || 'text/plain';
}

/** JSON / text/* — строка; иначе байты (octet-stream, video, office…). */
function parsePostBody(buffer, contentType) {
    if (contentType === 'application/json')
        return JSON.parse(buffer.toString('utf-8'));
    if (!contentType || contentType.startsWith('text/'))
        return buffer.toString('utf-8');
    return buffer;
}

function isStaticAssetType(mime_type) {
    const t = String(mime_type || '').split(';')[0].trim();
    return t === 'image/svg+xml'
        || t === 'text/css'
        || t === 'application/javascript'
        || t === 'text/javascript'
        || t === 'application/wasm';
}

function createBodyEncoder(acceptEncoding, size = 0) {
    if (size > COMPRESS_MAX)
        return null;
    if (/\bbr\b/.test(acceptEncoding)) {
        return {
            encoding: 'br',
            stream: zlib.createBrotliCompress({
                params: {
                    [zlib.constants.BROTLI_PARAM_QUALITY]: size > 256 * 1024 ? 1 : 4,
                    [zlib.constants.BROTLI_PARAM_SIZE_HINT]: size,
                },
            }),
        };
    }
    if (/\bgzip\b/.test(acceptEncoding))
        return { encoding: 'gzip', stream: zlib.createGzip({ level: size > 256 * 1024 ? 1 : 4 }) };
    if (/\bdeflate\b/.test(acceptEncoding))
        return { encoding: 'deflate', stream: zlib.createDeflate({ level: size > 256 * 1024 ? 1 : 4 }) };
    return null;
}

function isFileBodyMethod(method) {
    return !method || method === 'load' || method === 'script';
}

function classifyServerErrorCode(error, session) {
    if (typeof error?.code === 'string' && error.code)
        return error.code;
    const msg = String(error?.message || error || '');
    if (/item[s]?\s+"[^"]*"\s+not found|\benoent\b/i.test(msg))
        return 'NOT_FOUND';
    if (/нет доступа|доступ запрещ/i.test(msg)) {
        if (session && !session.uid && session.wasReset)
            return 'SESSION_RESET';
        return 'ACCESS_DENIED';
    }
    return '';
}

function sendErrorResponse(response, error, session = null) {
    if (DEV_MODE) {
        console.error('[WORK]', error);
    }
    if (response.headersSent) {
        if (!response.writableEnded)
            response.end();
        return;
    }
    try {
        const headers = {
            'Content-Type': 'text/plain; charset=utf-8',
            'X-Content-Type-Options': 'nosniff',
        };
        const errCode = classifyServerErrorCode(error, session);
        if (errCode)
            headers['X-Work-Error-Code'] = errCode;
        if (session && !session.ephemeral) {
            headers['X-Work-Session-State'] = session.uid
                ? 'authenticated'
                : (session.wasReset ? 'reset' : 'anonymous');
        }
        if (Array.isArray(error?.errors) && error.errors.length) {
            try {
                headers['X-Work-Errors'] = encodeURIComponent(JSON.stringify(error.errors));
            }
            catch { /* ignore */ }
        }
        response.writeHead(400, headers);
        response.end(error?.toString?.() ?? String(error));
    }
    catch (err) {
        console.error(err);
    }
}

function onListenError(port, err) {
    if (err.code === 'EADDRINUSE') {
        console.error(`Port ${port} is already in use.`);
        console.error(`Stop the other process (netstat -ano | findstr :${port}) or set WORK_PORT in .env`);
        process.exit(1);
    }
    throw err;
}

export function shouldAutoOpenBrowser(env = process.env, execArgv = process.execArgv, argv = process.argv) {
    if (env.WORK_NO_BROWSER === '1' || env.WORK_OPEN_BROWSER === '0' || env.WORK_TEST || env.CI || env.NODE_TEST_CONTEXT)
        return false;
    if (Array.isArray(execArgv) && execArgv.some(a => a === '--test' || a.startsWith('--test-')))
        return false;
    if (Array.isArray(argv) && argv.some(a => /[\\/]tests[\\/]/i.test(String(a)) || /\.test\.m?js$/i.test(String(a))))
        return false;
    if (env.WORK_OPEN_BROWSER === '1' || env.WORK_OPEN_BROWSER === 'true')
        return true;
    if (Array.isArray(argv) && argv.includes('--open'))
        return true;
    return false;
}

export function openBrowser(url) {
    try {
        if (process.platform === 'win32') {
            const cp = spawn('cmd', ['/c', 'start', '""', url], { detached: true, stdio: 'ignore', windowsHide: true });
            cp.unref?.();
        }
        else if (process.platform === 'darwin') {
            const cp = spawn('open', [url], { detached: true, stdio: 'ignore' });
            cp.unref?.();
        }
        else {
            const cp = spawn('xdg-open', [url], { detached: true, stdio: 'ignore' });
            cp.unref?.();
        }
    }
    catch { /* ignore */ }
}

// Запас под прокси-браузер /_web/: входящий URL до 8192 символов в худшем случае (3-байтовые UTF-8,
// encodeURIComponent даёт до 9 символов на символ) занимает ~74 КБ; плюс заголовки браузера — 128 КБ.
// Стандартных 16 КБ мало: иначе 431 приходит раньше обработчика прокси и не даёт вернуть понятную 400.
export const MAX_HTTP_HEADER_SIZE = 128 * 1024;

export function startServers(requestHandler) {
    const httpServer = http.createServer({ maxHeaderSize: MAX_HTTP_HEADER_SIZE }, requestHandler);
    httpServer.on('error', (err) => onListenError(PORT, err));
    httpServer.listen({ port: PORT }, () => {
        console.log(`Server running at ${LOCAL_ORIGIN}/`);
        if (shouldAutoOpenBrowser())
            openBrowser(`${LOCAL_ORIGIN}/`);
    });

    let httpsServer;
    if (process?.env?.WORK_TLS_CERT && process?.env?.WORK_TLS_KEY) {
        try {
            const options = {
                key: fs.readFileSync(process.env.WORK_TLS_KEY),
                cert: fs.readFileSync(process.env.WORK_TLS_CERT),
                allowHTTP1: true,
                maxHeaderSize: MAX_HTTP_HEADER_SIZE,
                maxHeaderListSize: MAX_HTTP_HEADER_SIZE,
            };
            delete process.env.WORK_TLS_CERT;
            delete process.env.WORK_TLS_KEY;
            httpsServer = http2.createSecureServer(options, requestHandler);
            httpsServer.listen({ port: TLSPORT }, () => {
                const localTlsOrigin = `https://${TLSHOST}:${TLSPORT}`;
                console.log(`TLS Server running at ${localTlsOrigin}/`);
                console.log(`to launch: ${localTlsOrigin}/root/~/handlers//explorer/`);
            });
        }
        catch (e) {
            console.error(e);
        }
    }

    return { httpServer, httpsServer };
}

export function parseCookies(request) {
    const list = {};
    const cookieHeader = request.headers?.cookie;
    if (!cookieHeader) return list;

    cookieHeader.split(`;`).forEach(function (cookie) {
        let [name, ...rest] = cookie.split(`=`);
        name = name?.trim();
        if (!name) return;
        const value = rest.join(`=`).trim();
        if (!value) return;
        try {
            list[name] = decodeURIComponent(value);
        }
        catch {
            list[name] = value;
        }
    });
    return list;
}

function requestBody(params, request) {
    return params.post ?? request?.post;
}

/**
 * Вызов метода элемента из HTTP — только через шлюз доступа (access/gateway.js):
 * объявленные методы/геттеры, проверка уровня до вызова, CSRF для изменений, без сеттеров.
 */
export function execItemMethod(item, method, params, request) {
    if (!(item instanceof CORE.$folder))
        return item;

    method ||= item[request.method];
    if (!method)
        return item;

    return GATEWAY.invoke(item, method, params, {
        transport: 'http',
        request,
        post: requestBody(params, request),
    });
}

const SLOW_REQUEST_LOG_MS = Number(process.env.WORK_SLOW_REQUEST_MS) || 5000;
const SLOW_REQUEST_IGNORE_RE = /^\/(~bridge|~computer|_web)\/|\?(prompt|stream|export_distro|download|save_file|save_files|agent_run|mcp_call|test_connection)\b/i;

/**
 * Найти публичную `$handler`-страницу `pages/<name>` на самом корне `$server` (слой `~`).
 * Если плагин активен и поставляет её, гость на `/` получает эту страницу вместо экрана входа WORK.
 */
async function findRootPublicPageHandler(rootItem, pageName) {
    if (!rootItem || !pageName)
        return null;
    try {
        const raw = await rootItem.get_item(`~/handlers/pages/${pageName}`);
        const list = (Array.isArray(raw) ? raw : (raw ? [raw] : [])).filter(Boolean);
        const picked = pickTildeSingle(list);
        const handler = picked?.type === '$handler' ? picked : null;
        if (!handler)
            return null;
        await handler.init?.catch?.(() => null);
        if (handler.DATA?.enabled === false || handler.DATA?.public !== true)
            return null;
        return handler;
    }
    catch {
        return null;
    }
}

/** Представление кабинета по умолчанию для перехода из «Лицензия → Открыть личный кабинет». */
export const CABINET_MY_SERVERS_VIEW = 'support/my-servers';

/** Допустимый путь представления формы (без спецсимволов и ведущих слешей). */
function safeCabinetView(raw, fallback = CABINET_MY_SERVERS_VIEW) {
    const v = String(raw || '').trim().replace(/^\/+|\/+$/g, '');
    return v && /^[A-Za-z0-9_\-/]+$/.test(v) ? v : fallback;
}

/**
 * URL личного кабинета пользователя `$user` в explorer с открытым представлением формы
 * и параметрами приходящего сервера (`hwid`, `serverName`, `returnUrl`).
 */
export function buildCabinetExplorerUrl(uid, view = CABINET_MY_SERVERS_VIEW, params = null) {
    const id = String(uid || '').trim();
    if (!id)
        return '';
    const qs = new URLSearchParams();
    const src = params instanceof URLSearchParams
        ? params
        : (params && typeof params === 'object' ? new URLSearchParams(params) : null);
    if (src) {
        for (const key of ['hwid', 'serverName', 'returnUrl']) {
            const val = src.get(key);
            if (val)
                qs.set(key, val);
        }
    }
    const q = qs.toString();
    const hashView = safeCabinetView(view);
    const userSegment = encodeURIComponent(id).replace(/%40/gi, '@');
    return `/~/handlers//explorer/index.html${q ? '?' + q : ''}#/USERS/${userSegment}/~/handlers/pages/form?view=${hashView}`;
}

export function createRequestHandler() {
    return async function request_handler(request, response) {
    const reqStartedAt = Date.now();
    const rawReqUrl = String(request?.url || '');
    if (!process.env.NODE_TEST_CONTEXT && !SLOW_REQUEST_IGNORE_RE.test(rawReqUrl)) {
        response.once?.('finish', () => {
            const dur = Date.now() - reqStartedAt;
            if (dur >= SLOW_REQUEST_LOG_MS) {
                let decoded = rawReqUrl;
                try { decoded = decodeURIComponent(rawReqUrl); } catch { /* ignore */ }
                console.warn(`[WORK][slow] ${request.method || 'GET'} ${decoded} -> ${response.statusCode} (${dur} ms)`);
            }
        });
    }

    let item;
    let session;
    try {
        // DEV отключает проверки прав — только для запросов с этой же машины
        if (DEV_MODE && !isLoopback(request)) {
            response.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
            response.end('WORK_DEV: доступ только с localhost');
            return;
        }
        const reqPath = String(request.url).split('?')[0];
        // Встроенный прокси-браузер (/_web/<token>/...): изолирован до OPTIONS и до загрузки ssid
        if (reqPath.startsWith('/_web/')) {
            const { handleWebProxyHttp } = await import('../modules/web-proxy/index.js');
            if (await handleWebProxyHttp(request, response, readBody))
                return;
        }
        // CORS не разрешён: предзапросы с чужих сайтов получают пустой ответ без разрешений;
        // для десктопного Office (WebDAV без Origin) возвращаем заголовки DAV
        if (request.method === 'OPTIONS') {
            const headers = { 'X-Content-Type-Options': 'nosniff' };
            if (!request.headers?.origin) {
                headers['DAV'] = '1, 2';
                headers['MS-Author-Via'] = 'DAV';
                headers['Allow'] = 'OPTIONS, GET, HEAD, PUT, PROPFIND, LOCK, UNLOCK';
            }
            response.writeHead(204, headers);
            response.end();
            return;
        }
        // Виртуальные хосты и изолированные HTTP-точки модулей — до чтения cookie-сессии WORK
        const preRoute = await dispatchModuleHttp(request, response, {
            phase: 'preSession',
            readBody,
            maxBodyBytes: MAX_BODY_BYTES,
        });
        if (preRoute.handled)
            return;
        if (reqPath === '/mcp') {
            const { handleMcp } = await import('../modules/mcp/server.js');
            await handleMcp(request, response);
            return;
        }
        // 9.9: протокол A2A (/.well-known/agent.json, /a2a) и REST/SDK для встраивания (/api/agent, /sdk/work-agent.js)
        if (reqPath === '/.well-known/agent.json' || reqPath === '/a2a' || reqPath === '/api/agent' || reqPath === '/sdk/work-agent.js') {
            const { handleA2aHttp } = await import('../modules/a2a/server.js');
            if (await handleA2aHttp(request, response))
                return;
        }
        // 9.12: агент-«мост» на компьютере пользователя (/~bridge/register, /~bridge/poll, /~bridge/result)
        if (reqPath.startsWith('/~bridge/')) {
            const { handleBridgeHttp } = await import('../modules/bridge/hub.js');
            if (await handleBridgeHttp(request, response))
                return;
        }
        const sessionAllowed = isSessionAllowedForHost(request.headers?.host || '', reqPath);
        const cookies = sessionAllowed ? parseCookies(request) : {};
        // Подписанный запрос узла сети WORK — эфемерная сессия субъекта-узла (без cookie)
        if (request.headers['work-signature']) {
            const { verifyNodeRequest } = await import('../modules/nodes/inbound.js');
            session = await verifyNodeRequest(request);
        }
        else if (!sessionAllowed) {
            session = { ssid: '', uid: '', ephemeral: true, sockets: {} };
        }
        else {
            session = $server.get_session(cookies.ssid);
            session.ip = request.socket?.remoteAddress;
            WORK.constructor.enforceSessionEnabled?.(session);
            rememberTrustedOrigin(session, request);
        }
        const reqWsid = String(request.headers['x-work-wsid'] || '').trim();
        if (reqWsid && session?.uid && session.sockets && !session.sockets[reqWsid]) {
            const { attachSocketToSession, notifyUserOnline } = await import('./websocket.js');
            if (attachSocketToSession(reqWsid, session))
                notifyUserOnline(session);
        }
        const url = new URL(`https://${request.headers.host || HOST}` + request.url);
        let path = decodeURIComponent(url.pathname);
        if (path.includes('\0'))
            throw new Error('Недопустимый путь');

        // HTTP-точки модулей на основном домене (с передачей сессии WORK) — до разбора дерева
        const sessionRoute = await dispatchModuleHttp(request, response, {
            phase: 'withSession',
            session,
            readBody,
            maxBodyBytes: MAX_BODY_BYTES,
        });
        if (sessionRoute.handled)
            return;

        // Возврат со страницы входа провайдера (OAuth подключения агента) — до разбора дерева
        if (path === '/oauth/callback') {
            const { callback } = await import('../modules/agent/connections.js');
            const html = await callback(Object.fromEntries(url.searchParams), session);
            response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
            response.end(html);
            return;
        }

        // Публичная карточка узла сети WORK (ключ, адрес, объявленные роли, известные узлы)
        if (path === '/.well-known/work-node') {
            const { wellKnown } = await import('../modules/nodes/identity.js');
            response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-cache', 'Access-Control-Allow-Origin': '*' });
            response.end(JSON.stringify(await wellKnown()));
            return;
        }

        // Компьютер агента: страница просмотра, скриншот, takeover, клиент noVNC — до разбора дерева
        if (path.startsWith('/~computer/') || path.startsWith('/~/lib/novnc/')) {
            const { handleComputerHttp } = await import('../modules/sandbox/vnc-proxy.js');
            if (await handleComputerHttp(request, response, url, readBody))
                return;
        }

        // шаги `@свойство` — только разрешённые на чтение члены
        GATEWAY.assertPathProps(path);
        const pathSteps = CORE.$folder.parsePathSteps(path);
        const tildeStepIdx = pathSteps.findIndex(s => s && s[0] === '~');
        const tildeContextPath = tildeStepIdx >= 0
            ? (pathSteps.slice(0, tildeStepIdx).filter(Boolean).join('/') ? '/' + pathSteps.slice(0, tildeStepIdx).filter(Boolean).join('/') : '/')
            : '';
        item = await WORK.get_item(path, 0, undefined, { session });

        const { method, params } = Array.from(url.searchParams).reduce(
            (res, [k, v], i) => {
                if (i === 0 && !v) {
                    res.method = k;
                }
                else {
                    res.params[k] = v;
                }
                return res;
            }, { method: '', params: {} }
        );
        if (path === '/' && item === WORK && !method) {
            // Гость корня `/` получает публичную страницу `pages/landing`, если её поставляет
            // активный плагин (в том числе с query-параметрами); авторизованный пользователь идёт в WORK.
            if (!session?.uid) {
                const landing = await findRootPublicPageHandler(WORK, 'landing');
                if (landing) {
                    const html = WORK.getIndexForPage(landing, WORK);
                    const m = String(request.method || 'GET').toUpperCase();
                    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
                    response.end(m === 'HEAD' ? '' : html);
                    return;
                }
            }
            // Авторизованный вход из «Открыть личный кабинет» (view/hwid/returnUrl) — сразу в explorer
            // к форме пользователя с нужным представлением (по умолчанию «Мои серверы»).
            const qView = String(url.searchParams.get('view') || '').trim();
            const hasCabinetIntent = Boolean(qView || url.searchParams.get('hwid') || url.searchParams.get('returnUrl'));
            if (session?.uid && hasCabinetIntent) {
                const target = buildCabinetExplorerUrl(session.uid, qView || CABINET_MY_SERVERS_VIEW, url.searchParams);
                if (target) {
                    response.writeHead(302, { Location: target, 'Cache-Control': 'no-store' });
                    response.end();
                    return;
                }
            }
            response.writeHead(302, { Location: encodeURI(`/index.html`) });
            response.end();
            return;
        }



        // подписка сокета на изменения пути (reset → {path}) — после успешного ответа (доступ проверен);
        // статика UI (модули, стили, иконки) — не данные
        const subscribe = (res) => {
            const events = session.sockets?.[request.headers['x-work-wsid']]?.events;
            if (!events)
                return;
            if (!STATIC_PATH.test(path))
                events.add(path);
            const walk = (node, depth = 0) => {
                if (!node || typeof node !== 'object' || depth > 5)
                    return;
                if (Array.isArray(node)) {
                    for (const el of node)
                        walk(el, depth);
                    return;
                }
                if (typeof node.path === 'string' && node.path && !STATIC_PATH.test(node.path) && !node.logsFilePath)
                    events.add(node.path);
                if (Array.isArray(node.items)) {
                    for (const ch of node.items)
                        walk(ch, depth + 1);
                }
            };
            if (res && (method === 'info' || !method || path.endsWith('/@items')))
                walk(res, 0);
        };
        params.session = session;
        // Для запросов вида /<узел>/~/handlers/... пробрасываем живой целевой узел в $context;
        // строковый $context из query-параметров отбрасываем.
        if (tildeContextPath) {
            const ctxRaw = tildeContextPath === '/'
                ? WORK
                : await WORK.get_item(tildeContextPath, 0, undefined, { session }).catch(() => null);
            const ctxNode = Array.isArray(ctxRaw) ? ctxRaw.at(-1) : ctxRaw;
            if (ctxNode instanceof CORE.$folder)
                params.$context = ctxNode;
            else
                delete params.$context;
        }
        else if (!(params.$context instanceof CORE.$folder)) {
            delete params.$context;
        }
        if (item?.constructor === CORE.$file && ['LOCK', 'UNLOCK', 'PROPFIND', 'PUT'].includes(String(request.method || '').toUpperCase())) {
            const { handleOfficeWebDav } = await import('../modules/office/index.js');
            if (await handleOfficeWebDav(request, response, session, item, readBody, MAX_UPLOAD_BYTES))
                return;
        }
        if (item == null){
            if(!path.includes('/@')){
                if(path === '/index.html'){
                    // explorer для пользователя без ролей (`isUnassigned`) сам открывает его личный
                    // кабинет `/USERS/<uid>`; сохраняются левая панель, профиль и выход
                    response.writeHead(302, {
                        Location: encodeURI(`/~/handlers//${'explorer'}/index.html`),
                    });
                    response.end();
                    return;
                }
                // Браузер сам тянет иконки уведомлений/manifest по ссылкам из sw.js — отсутствие
                // такой статики не ошибка: отдаём тихий 404, не засоряя лог «[WORK] Error».
                if (MISSING_ASSET_PATH.test(path)) {
                    response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
                    response.end('Not found');
                    return;
                }
                throw new Error(`item${path.includes('*') ? 's' : ''} "${path}" not found`);
            }

            response.writeHead(200, {"Content-Type": "text/html"});
            response.end('');
            return;
        }
        let result;
        if (Array.isArray(item)) {
            let items = await Promise.all(item);
            if (items.length > 0) {
                const _items = await GATEWAY.visibleOnly(items, params);
                if (_items.length === 0) {
                    throw new Error('Нет доступа.')
                }
                items = _items;
            }
            if (path.includes('~') && items.map(f => f.id).unique().length === 1) {
                item = pickTildeSingle(items);
                // readme.md из ~ читается сборкой (сырой вид, load, script — одна сборка);
                // остальное как раньше: mergeFiles без метода, иначе штатный разбор ниже.
                if (item.constructor === CORE.$file && items[0]?.id === 'readme.md' && isFileBodyMethod(method)) {
                    result = await $server.mergeTextFiles(items);
                }
                else if (!method) {
                    if (item.constructor === CORE.$file) {
                        result = await $server.mergeFiles(items);
                    }
                }
            }
            else {
                result = items.map(async item => {
                    return execItemMethod(item, method || 'info', params, request) || item
                });
                result = await Promise.all(result);
            }
        } else if (item instanceof CORE.$class) {
            const hasAccess = await item.allowAccess(params);
            if (!hasAccess) {
                throw new Error('Нет доступа');
            }
        }
        if(!result){
            if (item instanceof CORE.$folder) {
                if (item.constructor === CORE.$folder && !method && path.slice(-1) === '/') { // redirect folder to index.html
                    response.writeHead(302, { Location: encodeURI(path + 'index.html') });
                    response.end();
                    return;
                }
                let range = item.constructor === CORE.$file && request.method === 'GET' && isFileBodyMethod(method)
                    ? request.headers.range : undefined;
                if(range){
                    // частичная отдача — те же права, что у download (кроме публичных ассетов корня)
                    const isPublicRootAsset = item.path === '/sw.js' || item.path === '/favicon.ico' || item.path === '/logo.png';
                    if (!isPublicRootAsset)
                        await item.assertAccess(params, CORE.$class.ACCESS_LEVEL.READ);
                    const fileSize = Number(item.size) || 0;
                    const parts = String(range).replace(/bytes=/, "").split("-");
                    const start = parseInt(parts[0], 10);
                    let end = parts[1] ? parseInt(parts[1], 10) : fileSize - 1;
                    end = Math.max(0, Math.min(end, fileSize - 1));
                    if (!Number.isInteger(start) || start < 0 || start >= fileSize || !Number.isInteger(end) || end < start) {
                        response.writeHead(416, { 'Content-Range': `bytes */${fileSize}`, 'X-Content-Type-Options': 'nosniff' });
                        response.end();
                        return;
                    }
                    const chunksize = (end - start) + 1;
                    const file = fs.createReadStream(item.dir, { start, end });

                        // Устанавливаем заголовки для частичного контента
                    response.writeHead(206, {
                        'Content-Range': `bytes ${start}-${end}/${fileSize}`,
                        'Accept-Ranges': 'bytes',
                        'Content-Length': chunksize,
                        'Content-Type': resolveFileContentType(item)
                    });

                    // Стримим файл
                    file.pipe(response);
                    return;
                }
                else{
                    // if(item.constructor === CORE.$file && path.includes('/@'))
                    //     method = 'info'
                    if (request.method === 'POST'){
                        const contentType = (request.headers['content-type'] || '').split(';')[0];
                        if (contentType === 'multipart/form-data') {
                            const promise = new Promise((resolve , reject) => {
                                var form = new multiparty.Form({ maxFilesSize: MAX_UPLOAD_BYTES, maxFieldsSize: 20 * 1024 * 1024 });
                                form.parse(request, (err, fields, files)=>{
                                    if (err) {
                                        reject(err);
                                        return;
                                    }

                                    if (fields?.metadata?.[0]) {
                                        params.metadata = JSON.parse(fields.metadata[0]);
                                    }
                                    // Текст сообщения: поле формы или (legacy) файл message
                                    if (fields?.message?.[0] != null && params.message == null)
                                        params.message = String(fields.message[0]);

                                    params.post = {};

                                    // помечаем объекты файлов формы: только им save_file доверяет post.path (upload-mark.js)
                                    for (const list of [files?.file, files?.url, files?.message])
                                        if (Array.isArray(list))
                                            for (const f of list)
                                                markUpload(f);

                                    if (files?.file) {
                                        params.post.files = files.file;
                                    }

                                    if (files?.url) {
                                        params.post.urls = files.url;
                                    }

                                    if (files?.message?.[0]) {
                                        params.post.message = files.message[0];
                                    }

                                    request.post = params.post;
                                    resolve(true)
                                });

                            })

                            await promise;
                        }
                        else if (method === 'trainer_transfer_import_tar') {
                            const { Readable } = await import('node:stream');
                            params.stream = request.rawBody ? Readable.from(request.rawBody) : request;
                            params.contentLength = Number(request.headers['content-length']) || 0;
                        }
                        else {
                            const body = request.rawBody ?? await readBody(request, MAX_BODY_BYTES);
                            params.post = parsePostBody(body, contentType);
                            request.post = params.post;
                        }
                    }
                    if(path.includes('~')){
                        let steps = path.split('/');
                        steps.pop();
                        if(steps.last === '~')
                            params.hasTilde = true;
                    }
                    // Собранный выше результат из ~ (readme merge) не пересчитывать:
                    // превью (load) и сырой вид получают одну сборку. Остальное как раньше.
                    const readmeMerged = path.includes('~') && item.id === 'readme.md'
                        && typeof result === 'string' && result !== '';
                    if (!readmeMerged && item.constructor === CORE.$file && request.method !== 'POST' && isFileBodyMethod(method)) {
                        const symRaw = params.symbols || params.symbol;
                        if (symRaw && path.startsWith('/oda/tools/icons/lib/svg/') && path.endsWith('.svg') && item.real_dir) {
                            const { extractSvgSymbols } = await import('./svg-symbols.js');
                            result = await extractSvgSymbols(item.real_dir, String(symRaw)) ?? item.download(params);
                        }
                        else {
                            result = item.download(params);
                        }
                    }
                    else if (result == null)
                        result = execItemMethod(item, method, params, request)
                }
            }
            else
                result = item;
        }


        if (result?.then)
            result = await result;

        if (reqWsid && session?.uid && session.sockets && !session.sockets[reqWsid]) {
            const { attachSocketToSession, notifyUserOnline } = await import('./websocket.js');
            if (attachSocketToSession(reqWsid, session))
                notifyUserOnline(session);
        }


        if (Array.isArray(result))
            result = await GATEWAY.visibleOnly(result, params);
        else if (result instanceof CORE.$folder && result !== item && !(await GATEWAY.canRead(result, params)))
            throw new Error('Нет доступа');

        const header = { "Content-Type": "application/json", "X-Content-Type-Options": "nosniff" };
        subscribe(result);
        // if (method === 'load_icon') {
        //     header['Content-Type'] = params.ext === 'png' ? 'image/png' : 'image/svg+xml';
        // }
        // else
        if (item instanceof CORE.$class && method === 'load')
            header["Content-Type"] = 'application/javascript; charset=utf-8';
        else if (item?.constructor === CORE.$file) {
            if (method === 'download') {
                const safeAscii = String(item.id || 'file').replace(/[^\x20-\x7E]|[\r\n"\\;]/g, '_');
                header["Content-Type"] = "application/octet-stream";
                header["Content-Disposition"] = `attachment; filename="${safeAscii}"; filename*=UTF-8''${encodeURIComponent(String(item.id || 'file'))}`;
                header["Cache-Control"] = 'no-cache';
            }
            else if (isFileBodyMethod(method)) {
                const onError = (err) => {
                    if (err) {
                        response.end(err.toString());
                    }
                };
                let mime_type = resolveFileContentType(item);
                if(mime_type){
                    header["Content-Type"] = mime_type;
                    if (isStaticAssetType(mime_type)) {
                        const isVendorStatic = path.startsWith('/oda/tools/icons/')
                            || path.includes('/lib/mermaid')
                            || path.includes('/lib/mathjax')
                            || path.includes('/lib/highlight')
                            || path.includes('/lib/markdown-wasm');
                        header["Cache-Control"] = isVendorStatic ? STATIC_CACHE : DEV_CACHE;
                    }
                }
                else
                    header["Content-Type"] = 'text/plain';
                // пользовательское активное содержимое (html/svg/js из зон) — в песочнице без allow-same-origin:
                // скрипты работают (презентации, отчёты), но в изолированном источнике — без доступа
                // к окну WORK, cookie сессии и API от имени пользователя
                if (ACTIVE_TYPE.test(header["Content-Type"]) && isUserContent(item)) {
                    header['Content-Security-Policy'] = SANDBOX_CSP;
                    header['Cache-Control'] = 'no-cache';
                }
                if (typeof result === 'string' && /^(?:text\/html|application\/xhtml\+xml)/i.test(String(header['Content-Type'] || '')) && isUserContent(item))
                    result = injectWorkLinkBridge(result);

                // ETag/304: повторная загрузка модулей и файлов — без тела
                const etag = request.method === 'GET' ? etagOf(item, result) : null;
                if (etag) {
                    header['ETag'] = etag;
                    header['Cache-Control'] ??= 'no-cache';
                    const inm = String(request.headers['if-none-match'] || '');
                    if (inm && inm.split(/\s*,\s*/).includes(etag)) {
                        result?.destroy?.();
                        delete header['Content-Type'];
                        response.writeHead(304, header);
                        response.end();
                        return;
                    }
                }

                // размер — тела ответа: у сборки слоёв (~) это строка, не файл последнего слоя
                const size = typeof result === 'string' ? Buffer.byteLength(result) : (Number(item.size) || 0);
                const packed = createBodyEncoder(request.headers['accept-encoding'] || '', size);
                if (packed) {
                    header["Content-Encoding"] = packed.encoding;
                    if (sessionAllowed && !session.ephemeral && cookies.ssid !== session.ssid)
                        header['Set-Cookie'] = sessionCookie(session, request);
                    response.writeHead(200, header);
                    const source = result?.pipe ? result : Readable.from(result);
                    pipeline(source, packed.stream, response, onError);
                    return;
                }
                if (size)
                    header['Content-Length'] = size;
            }
            else if (Buffer.isBuffer(result)) {
                // method вроде ?tts — сырой WAV, не JSON.stringify(Buffer)
                header["Content-Type"] = "audio/wav";
            }
            else {
                result = JSON.stringify(result, null, +params.space || 2);
            }
        }
        else if (Buffer.isBuffer(result)) {
            if (method === 'export_archive' || (result.length >= 4 && result[0] === 0x50 && result[1] === 0x4b)) {
                const rawName = String(params.filename || `${item?.id || 'archive'}.zip`);
                const safeAscii = rawName.replace(/[^\x20-\x7E]|[\r\n"\\;]/g, '_');
                header["Content-Type"] = "application/zip";
                header["Content-Disposition"] = `attachment; filename="${safeAscii}"; filename*=UTF-8''${encodeURIComponent(rawName)}`;
                header["Cache-Control"] = "no-cache";
            }
            else {
                header["Content-Type"] = "audio/wav";
            }
        }
        else if (result && typeof result.pipe === 'function') {
            if (method === 'trainer_transfer_export_tar') {
                const rawName = String(params.filename || 'work-local-models.tar');
                const safeAscii = rawName.replace(/[^\x20-\x7E]|[\r\n"\\;]/g, '_');
                header["Content-Type"] = "application/x-tar";
                header["Content-Disposition"] = `attachment; filename="${safeAscii}"; filename*=UTF-8''${encodeURIComponent(rawName)}`;
                header["Cache-Control"] = "no-cache";
                if (Number(params.contentLength) > 0)
                    header["Content-Length"] = Number(params.contentLength);
            }
            else if (method === 'export_distro' || /\.zip$/i.test(String(params.filename || ''))) {
                const rawName = String(params.filename || 'odant-work-distro.zip');
                const safeAscii = rawName.replace(/[^\x20-\x7E]|[\r\n"\\;]/g, '_');
                header["Content-Type"] = "application/zip";
                header["Content-Disposition"] = `attachment; filename="${safeAscii}"; filename*=UTF-8''${encodeURIComponent(rawName)}`;
                header["Cache-Control"] = "no-cache";
            }
            else {
                header["Content-Type"] = "application/octet-stream";
            }
        }
        else if (typeof result === 'object') {
            result = JSON.stringify(result, null, +params.space || 2);
        }
        else if(typeof result === 'string'){

            header["Content-Type"] = "text/html";
            // result = result?.toString?.();
        }
        else{
            result = result?.toString?.();
        }
        if (sessionAllowed && !session.ephemeral && cookies.ssid !== session.ssid) {
            header['Set-Cookie'] = sessionCookie(session, request);
        }

        if (result){
            response.writeHead(200, header);
                if(result.pipe){
                    response.on('close', () => {
                        if (!response.writableEnded)
                            result.destroy?.();
                    });
                    result.pipe(response);
                    result.on('error', (err) => {
                        console.error('File stream error:', err);
                        if (!response.headersSent)
                            response.writeHead(500, { 'Content-Type': 'text/plain' });
                        if (!response.writableEnded)
                            response.end('Server error');
                    });
                }
            else
                response.end(result);
        }
        else {
            // null/undefined → 200 с телом 'null', чтобы клиентский response.json() не падал
            response.writeHead(200, header);
            response.end('null');
        }
    }
    catch (e) {
        sendErrorResponse(response, e, session);
    }
    };
}