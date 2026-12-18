/**
 * Таблица виртуальных хостов и серверных HTTP/WS-точек модулей WORK.
 *
 * Конфигурация хранится в `#system/http-routes.json` (изменяется только владельцем корня).
 * Установка модуля сама по себе ничего наружу не открывает: обработчик `handlers/http/`
 * запускается только при явной привязке домена и префикса в таблице маршрутов.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { getPublicOrigin } from './config.js';
import { findRootSystemFile } from './system-dir.js';

const DEFAULT_HANDLER = 'handlers/http/index.js';
const SAFE_HANDLER_RE = /^[A-Za-z0-9._/-]+\.(?:m?js)$/;
const SUBDOMAIN_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

let customConfigPath = '';
let cachedConfig = null;
let cachedMtime = -1;
let cachedMissingAt = 0;
const MISSING_TTL_MS = 1000;
const moduleCache = new Map();

export function getHttpRoutesConfigPath() {
    if (customConfigPath)
        return path.resolve(customConfigPath);
    if (process.env.WORK_HTTP_ROUTES_FILE)
        return path.resolve(process.env.WORK_HTTP_ROUTES_FILE);
    return findRootSystemFile(process.cwd(), 'http-routes.json');
}

/** Переопределить путь файла конфигурации (для тестов). */
export function setHttpRoutesConfigPath(filePath = '') {
    customConfigPath = filePath ? String(filePath) : '';
    resetHttpRoutesCache();
}

export function resetHttpRoutesCache() {
    cachedConfig = null;
    cachedMtime = -1;
    cachedMissingAt = 0;
    moduleCache.clear();
}

/** Привести заголовок Host к имени хоста в нижнем регистре без порта. */
export function normalizeHost(raw = '') {
    let s = String(raw || '').trim().toLowerCase();
    if (!s || /[\s/\\@\0]/.test(s))
        return '';
    if (s.startsWith('[')) {
        const end = s.indexOf(']');
        if (end < 0)
            return '';
        return s.slice(0, end + 1);
    }
    const colon = s.indexOf(':');
    if (colon >= 0)
        s = s.slice(0, colon);
    s = s.replace(/\.+$/, '');
    if (!s || s.includes('..') || !/^[a-z0-9.-]+$/.test(s))
        return '';
    return s;
}

/** Нормализовать шаблон хоста в правиле маршрута (`odant.ru`, `*.odant.ru` или `*`). */
export function normalizeHostPattern(raw = '') {
    const s = String(raw || '').trim().toLowerCase();
    if (!s)
        return '';
    if (s === '*')
        return '*';
    if (s.startsWith('*.')) {
        const suffix = normalizeHost(s.slice(2));
        if (!suffix || !suffix.includes('.'))
            return '';
        return '*.' + suffix;
    }
    return normalizeHost(s);
}

/** Нормализовать префикс пути URL (`/`, `/api/license`). */
export function normalizePathPrefix(raw = '/') {
    let s = String(raw || '/').trim();
    if (!s)
        return '/';
    if (!s.startsWith('/'))
        s = '/' + s;
    if (s.includes('\0') || s.includes('..') || s.includes('\\'))
        return '';
    if (s.length > 1)
        s = s.replace(/\/+$/, '');
    return s || '/';
}

/** Проверить и нормализовать путь целевого узла в дереве WORK. */
export function normalizeTargetPath(raw = '') {
    let s = String(raw || '').trim();
    if (!s)
        return '';
    if (!s.startsWith('/'))
        s = '/' + s;
    if (s.includes('\0') || s.includes('\\'))
        return '';
    const segs = s.split('/').filter(Boolean);
    if (!segs.length || segs.some(seg => seg === '.' || seg === '..' || seg === '~'))
        return '';
    return '/' + segs.join('/');
}

/** Проверить и нормализовать относительный путь файла обработчика внутри метапапки. */
export function normalizeHandlerPath(raw = DEFAULT_HANDLER) {
    let s = String(raw || DEFAULT_HANDLER).trim().replace(/^\/+/, '');
    if (!s)
        s = DEFAULT_HANDLER;
    if (s.includes('\0') || s.includes('..') || s.includes('\\') || !SAFE_HANDLER_RE.test(s))
        return '';
    return s;
}

/** Проверить и нормализовать относительный путь портального перенаправления. */
export function normalizePortalPath(raw = '') {
    const s = String(raw || '').trim();
    if (!s)
        return '';
    if (!s.startsWith('/') || s.startsWith('//') || s.includes('\0') || s.includes('\\'))
        return '';
    return s;
}

export function normalizeRouteEntry(raw = {}, index = 0) {
    const host = normalizeHostPattern(raw.host);
    const pathPrefix = normalizePathPrefix(raw.pathPrefix ?? '/');
    const target = normalizeTargetPath(raw.target);
    const handler = normalizeHandlerPath(raw.handler ?? DEFAULT_HANDLER);
    const page = String(raw.page || '').trim();
    if (!host)
        throw new Error(`Маршрут #${index + 1}: некорректный host`);
    if (!pathPrefix)
        throw new Error(`Маршрут #${index + 1}: некорректный pathPrefix`);
    if (!target)
        throw new Error(`Маршрут #${index + 1}: некорректный target`);
    if (!handler)
        throw new Error(`Маршрут #${index + 1}: некорректный handler`);
    if (page && !/^[A-Za-z0-9._-]+$/.test(page))
        throw new Error(`Маршрут #${index + 1}: некорректная страница`);
    const id = String(raw.id || `route-${index + 1}`).trim().slice(0, 64) || `route-${index + 1}`;
    return {
        id,
        enabled: raw.enabled !== false,
        host,
        pathPrefix,
        target,
        handler,
        ...(page ? { page } : {}),
        isolateSession: raw.isolateSession === true,
    };
}

export function defaultHttpRoutesConfig() {
    return {
        primaryHost: '',
        portalPath: '',
        routes: [],
    };
}

export function normalizeHttpRoutesConfig(raw = {}) {
    const primaryHost = raw?.primaryHost ? normalizeHost(raw.primaryHost) : '';
    if (raw?.primaryHost && !primaryHost)
        throw new Error('Некорректный primaryHost');
    const portalPath = raw?.portalPath ? normalizePortalPath(raw.portalPath) : '';
    if (raw?.portalPath && !portalPath)
        throw new Error('portalPath должен быть относительным путём, начинающимся с "/"');
    const list = Array.isArray(raw?.routes) ? raw.routes : [];
    const routes = list.map((entry, idx) => normalizeRouteEntry(entry, idx));
    return { primaryHost, portalPath, routes };
}

export function readHttpRoutesConfig() {
    const filePath = getHttpRoutesConfigPath();
    const now = Date.now();
    if (!cachedConfig && cachedMissingAt && (now - cachedMissingAt) < MISSING_TTL_MS)
        return defaultHttpRoutesConfig();
    try {
        const st = fs.statSync(filePath);
        if (cachedConfig && cachedMtime === st.mtimeMs)
            return cachedConfig;
        const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
        cachedConfig = normalizeHttpRoutesConfig(parsed);
        cachedMtime = st.mtimeMs;
        cachedMissingAt = 0;
        return cachedConfig;
    }
    catch (err) {
        if (err?.code === 'ENOENT') {
            cachedConfig = null;
            cachedMtime = -1;
            cachedMissingAt = now;
            return defaultHttpRoutesConfig();
        }
        return defaultHttpRoutesConfig();
    }
}

export function writeHttpRoutesConfig(data = {}) {
    const normalized = normalizeHttpRoutesConfig(data);
    const filePath = getHttpRoutesConfigPath();
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmpPath = `${filePath}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(tmpPath, JSON.stringify(normalized, null, 2) + '\n', 'utf8');
    fs.renameSync(tmpPath, filePath);
    try {
        cachedMtime = fs.statSync(filePath).mtimeMs;
    }
    catch {
        cachedMtime = -1;
    }
    cachedConfig = normalized;
    cachedMissingAt = 0;
    return normalized;
}

/** Определить основной хост WORK (из http-routes.json либо PUBLIC_ORIGIN). */
export function resolvePrimaryHost(config = readHttpRoutesConfig()) {
    if (config?.primaryHost)
        return config.primaryHost;
    const pub = getPublicOrigin();
    if (!pub)
        return '';
    try {
        return normalizeHost(new URL(pub).host);
    }
    catch {
        return '';
    }
}

/**
 * Проверить совпадение хоста с шаблоном:
 *  - точный хост: rank 3
 *  - одноуровневый wildcard `*.domain`: rank 2 + извлечённый `subdomain`
 *  - `*`: rank 1
 */
function matchHostPattern(pattern, host) {
    if (!pattern || !host)
        return null;
    if (pattern === host)
        return { rank: 3, subdomain: '' };
    if (pattern.startsWith('*.')) {
        const suffix = pattern.slice(2);
        const tail = '.' + suffix;
        if (!host.endsWith(tail))
            return null;
        const sub = host.slice(0, -tail.length);
        if (!sub || sub.includes('.') || !SUBDOMAIN_RE.test(sub))
            return null;
        return { rank: 2, subdomain: sub };
    }
    if (pattern === '*')
        return { rank: 1, subdomain: '' };
    return null;
}

function matchPathPrefix(prefix, pathname) {
    if (prefix === '/')
        return true;
    return pathname === prefix || pathname.startsWith(prefix + '/');
}

/**
 * Проверить, настроен ли внешний домен в http-routes.json (`primaryHost` или активные маршруты без wildcard `*`).
 * Используется проверкой sameOrigin WebSocket за reverse-proxy.
 */
export function isConfiguredOriginHost(hostHeader, config = readHttpRoutesConfig()) {
    const host = normalizeHost(hostHeader);
    if (!host)
        return false;
    const primary = resolvePrimaryHost(config);
    if (primary && host === primary)
        return true;
    const routes = config?.routes;
    if (!Array.isArray(routes) || !routes.length)
        return false;
    for (const route of routes) {
        if (!route || route.enabled === false || !route.host || route.host === '*')
            continue;
        if (matchHostPattern(route.host, host))
            return true;
    }
    return false;
}

/** Подобрать наиболее специфичный включённый маршрут для (Host, pathname). */
export function matchHttpRoute(hostHeader, pathname = '/', config = readHttpRoutesConfig()) {
    const routes = config?.routes;
    if (!Array.isArray(routes) || !routes.length)
        return null;
    const host = normalizeHost(hostHeader);
    if (!host)
        return null;
    const primary = resolvePrimaryHost(config);
    const isPrimary = Boolean(primary && host === primary);
    const cleanPath = String(pathname || '/').split('?')[0] || '/';
    let best = null;
    for (const route of routes) {
        if (!route?.enabled)
            continue;
        // Основной хост WORK никогда не перехватывается wildcard-шаблонами (*.domain или *)
        if (isPrimary && route.host !== host)
            continue;
        const hm = matchHostPattern(route.host, host);
        if (!hm)
            continue;
        if (!matchPathPrefix(route.pathPrefix, cleanPath))
            continue;
        const score = hm.rank * 100000 + route.pathPrefix.length;
        if (!best || score > best.score) {
            best = { score, route, host, subdomain: hm.subdomain };
        }
    }
    return best ? { route: best.route, host: best.host, subdomain: best.subdomain } : null;
}

/**
 * Разрешена ли cookie-сессия WORK (`ssid`) на указанном Host.
 * На маршрутах с `isolateSession: true` и на сторонних хостах (при заданном `primaryHost`) — запрещена.
 */
export function isSessionAllowedForHost(hostHeader, pathname = '/', config = readHttpRoutesConfig()) {
    const match = matchHttpRoute(hostHeader, pathname, config);
    if (match?.route?.isolateSession)
        return false;
    const primary = resolvePrimaryHost(config);
    if (!primary)
        return true;
    const host = normalizeHost(hostHeader);
    if (!host)
        return false;
    return host === primary || LOOPBACK_HOSTS.has(host);
}

/** Найти физический файл обработчика через штатную сборку слоёв `~`. */
export async function resolveRouteHandlerFile(route, rootItem = globalThis.WORK) {
    if (!rootItem || !route?.target)
        return null;
    const targetItem = await rootItem.get_item(route.target);
    if (!targetItem)
        return null;
    await targetItem.init;
    if (targetItem.DATA?.disabled === true)
        return null;
    const tildePath = `${route.target}/~/${route.handler || DEFAULT_HANDLER}`;
    let fileItem = await rootItem.get_item(tildePath);
    if (Array.isArray(fileItem))
        fileItem = fileItem.at(-1);
    if (!fileItem?.dir)
        return null;
    const fullPath = path.resolve(fileItem.dir);
    const rootDir = path.resolve(rootItem.dir || process.cwd());
    const rel = path.relative(rootDir, fullPath);
    if (rel.startsWith('..') || path.isAbsolute(rel))
        return null;
    return { targetItem, fileItem, fullPath };
}

/** Загрузить и закэшировать ES-модуль обработчика по `fullPath + mtimeMs`. */
export async function loadRouteModule(route, rootItem = globalThis.WORK) {
    const resolved = await resolveRouteHandlerFile(route, rootItem);
    if (!resolved)
        return null;
    const st = fs.statSync(resolved.fullPath);
    const cacheKey = `${resolved.fullPath}:${st.mtimeMs}`;
    let mod = moduleCache.get(cacheKey);
    if (!mod) {
        const href = `${pathToFileURL(resolved.fullPath).href}?v=${st.mtimeMs}`;
        mod = await import(href);
        moduleCache.set(cacheKey, mod);
    }
    return { mod, targetItem: resolved.targetItem, fullPath: resolved.fullPath };
}

/**
 * Диспетчеризация HTTP-запроса в обработчик модуля.
 * `phase: 'preSession'` запускается до чтения `ssid` для изолированных маршрутов;
 * `phase: 'withSession'` запускается после чтения `ssid` для маршрутов с сессией WORK.
 */
export async function dispatchModuleHttp(request, response, opts = {}) {
    const config = opts.config || readHttpRoutesConfig();
    if (!config?.routes?.length)
        return { handled: false, match: null };
    const hostHeader = request.headers?.host || '';
    const url = new URL(`https://${normalizeHost(hostHeader) || 'localhost'}${request.url || '/'}`);
    const pathname = decodeURIComponent(url.pathname);
    const match = matchHttpRoute(hostHeader, pathname, config);
    if (!match)
        return { handled: false, match: null };

    const phase = opts.phase || 'preSession';
    const isolated = match.route.isolateSession || !isSessionAllowedForHost(hostHeader, pathname, config);
    if (phase === 'preSession' && !isolated)
        return { handled: false, match };
    if (phase === 'withSession' && isolated)
        return { handled: false, match };

    if (match.route.page) {
        const clean = pathname.replace(/\/+$/, '') || '/';
        const prefix = String(match.route.pathPrefix || '/').replace(/\/+$/, '') || '/';
        if (prefix !== '/' && pathname === prefix) {
            response.writeHead(302, { Location: `${prefix}/${url.search || ''}`, 'Cache-Control': 'no-cache' });
            response.end();
            return { handled: true, match };
        }
        const isDoc = prefix === '/'
            ? (clean === '/' || clean === '/index.html')
            : (clean === prefix || clean === `${prefix}/index.html`);
        if (!isDoc)
            return { handled: false, match };
        const rootItem = opts.rootItem || globalThis.WORK;
        const targetItem = await rootItem?.get_item?.(match.route.target).catch(() => null);
        const resolvedTarget = Array.isArray(targetItem) ? targetItem.at(-1) : targetItem;
        if (!resolvedTarget)
            return { handled: false, match };
        await resolvedTarget.init?.catch?.(() => null);
        const rawHandler = await resolvedTarget.get_item?.('~/handlers//' + match.route.page).catch(() => null);
        const list = Array.isArray(rawHandler) ? rawHandler : (rawHandler ? [rawHandler] : []);
        const handlerItem = list.filter(el => el?.type === '$handler').at(-1) || null;
        if (!handlerItem || typeof rootItem.getIndexForPage !== 'function')
            return { handled: false, match };
        await handlerItem.init?.catch?.(() => null);
        if (isolated && handlerItem.DATA?.public !== true)
            return { handled: false, match };
        const html = rootItem.getIndexForPage(handlerItem, resolvedTarget);
        const method = String(request.method || 'GET').toUpperCase();
        response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
        response.end(method === 'HEAD' ? '' : html);
        return { handled: true, match };
    }

    const loaded = await loadRouteModule(match.route, opts.rootItem || globalThis.WORK);
    const fn = loaded?.mod?.handleHttp || loaded?.mod?.default?.handleHttp;
    if (typeof fn !== 'function')
        return { handled: false, match };

    const ctx = {
        route: match.route,
        host: match.host,
        subdomain: match.subdomain,
        url,
        pathname,
        item: loaded.targetItem,
        WORK: opts.rootItem || globalThis.WORK,
        session: isolated ? null : (opts.session || null),
        isolated,
        readBody: opts.readBody,
        maxBodyBytes: opts.maxBodyBytes,
    };
    const res = await fn(request, response, ctx);
    const handled = res === true || response.headersSent || response.writableEnded;
    return { handled, match };
}

/** Диспетчеризация WebSocket `upgrade` в обработчик модуля. */
export async function dispatchModuleUpgrade(request, socket, head, opts = {}) {
    const config = opts.config || readHttpRoutesConfig();
    const hostHeader = request.headers?.host || '';
    const url = new URL(`https://${normalizeHost(hostHeader) || 'localhost'}${request.url || '/'}`);
    const pathname = decodeURIComponent(url.pathname);
    const match = matchHttpRoute(hostHeader, pathname, config);
    const isolated = Boolean(match?.route?.isolateSession) || !isSessionAllowedForHost(hostHeader, pathname, config);

    if (match) {
        const loaded = await loadRouteModule(match.route, opts.rootItem || globalThis.WORK);
        const fn = loaded?.mod?.handleUpgrade || loaded?.mod?.default?.handleUpgrade;
        if (typeof fn === 'function') {
            const ctx = {
                route: match.route,
                host: match.host,
                subdomain: match.subdomain,
                url,
                pathname,
                item: loaded.targetItem,
                WORK: opts.rootItem || globalThis.WORK,
                session: isolated ? null : (opts.session || null),
                isolated,
            };
            const res = await fn(request, socket, head, ctx);
            if (res === true || socket.destroyed)
                return { handled: true, blocked: false, match };
        }
    }
    if (isolated)
        return { handled: false, blocked: true, match };
    return { handled: false, blocked: false, match };
}

/**
 * Портальный редирект для вошедшего пользователя без назначений в дереве структур.
 * Не использует встроенных ролей — опирается только на штатный `my_scope`.
 */
export async function resolvePortalRedirect(session, opts = {}) {
    const config = opts.config || readHttpRoutesConfig();
    if (!config?.portalPath || !session?.uid)
        return '';
    const rootItem = opts.rootItem || globalThis.WORK;
    if (typeof rootItem?.my_scope !== 'function')
        return '';
    const scope = await rootItem.my_scope({ session }).catch(() => null);
    if (scope?.isUnassigned === true)
        return config.portalPath;
    return '';
}

export const HTTP_ROUTE_METHODS = Object.freeze({
    http_routes_get: { level: 'admin' },
    http_routes_save: { level: 'admin' },
});
