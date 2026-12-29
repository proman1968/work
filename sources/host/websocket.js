import { log } from '../modules/agent/log.js';
import * as WebSocket from 'ws';
import { parseCookies } from './http-server.js';
import { getPublicOrigin } from './config.js';
import { dispatchModuleUpgrade, isConfiguredOriginHost } from './http-routes.js';
import { $server } from '../server/server.js';
import { recordUserLastSeen } from '../server/user.js';
import { sendWsRaw } from './ws-send.js';
import { metricsInc } from './metrics.js';

/** F24 (final 8.17): потолок WS-сообщения (подписки — маленькие JSON; RFB-клиент шлёт события мыши/клавиатуры). */
export const WS_MAX_PAYLOAD = 1024 * 1024;

/** Интервал серверного ping: half-open соединение (сон, обрыв сети) не живёт дольше двух тиков. */
export const WS_HEARTBEAT_INTERVAL_MS = 30_000;

/** Проверенный интервал heartbeat из env (невалидное/слишком малое значение → штатные 30 с). */
export function resolveWsHeartbeatMs(raw = process.env.WORK_WS_HEARTBEAT_MS) {
    const n = Number(raw);
    return Number.isFinite(n) && n >= 200 ? n : WS_HEARTBEAT_INTERVAL_MS;
}

/**
 * Один такт heartbeat: у кого не было pong с прошлого такта — terminate; остальным — ping.
 * Экспортировано для теста.
 */
export function wsHeartbeatTick(wsServer) {
    for (const ws of wsServer?.clients || []) {
        if (ws.isWorkAlive === false) {
            metricsInc('wsTerminate');
            try { ws.terminate?.(); } catch { /* уже закрыт */ }
            continue;
        }
        ws.isWorkAlive = false;
        try { ws.ping?.(); } catch { /* уже закрыт */ }
    }
}

function startWsHeartbeat(wsServer, intervalMs) {
    const timer = setInterval(() => wsHeartbeatTick(wsServer), intervalMs);
    timer.unref?.();
    wsServer.on?.('close', () => clearInterval(timer));
    return timer;
}

function isLoopOrPrivateProxyAddr(rawAddr) {
    const addr = String(rawAddr || '').trim().replace(/^::ffff:/i, '');
    if (!addr)
        return false;
    if (addr === '127.0.0.1' || addr === '::1' || addr === 'localhost')
        return true;
    // RFC1918 / Docker / локальные сети прокси (10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, fc00::/7, fe80::/10)
    if (/^10\./.test(addr) || /^192\.168\./.test(addr))
        return true;
    const m172 = /^172\.(\d+)\./.exec(addr);
    if (m172 && Number(m172[1]) >= 16 && Number(m172[1]) <= 31)
        return true;
    if (/^(?:fc|fd|fe8|fe9|fea|feb)/i.test(addr))
        return true;
    return false;
}

const MAX_TRUSTED_ORIGINS = 12;

function stripWsOriginHost(s) {
    return String(s || '').trim().toLowerCase().replace(/:(?:80|443)$/, '');
}

/**
 * Запомнить внешний домен, с которого пользователь легитимно загружает страницу/API в этой сессии
 * (только при Sec-Fetch-Site: same-origin | none). Нужно за reverse-proxy, который переписывает Host
 * без X-Forwarded-Host и не передаёт Sec-Fetch-Site при WebSocket-рукопожатии.
 */
export function rememberTrustedOrigin(session, req) {
    if (!session || session.ephemeral)
        return '';
    const h = req?.headers;
    if (!h)
        return '';
    const site = String(h['sec-fetch-site'] || '').trim().toLowerCase();
    if (site !== 'same-origin' && site !== 'none')
        return '';
    let host = '';
    for (const candidate of [h.origin, h.referer]) {
        const raw = String(candidate || '').trim();
        if (!raw)
            continue;
        try {
            host = stripWsOriginHost(new URL(raw).host);
            if (host)
                break;
        }
        catch { /* ignore */ }
    }
    if (!host && site === 'none') {
        const fwd = String(h['x-forwarded-host'] || h['x-original-host'] || h['x-host'] || '').split(',')[0].trim();
        const direct = String(h.host || h[':authority'] || '').trim();
        host = stripWsOriginHost(fwd || direct);
    }
    if (!host)
        return '';
    if (!(session.trustedOrigins instanceof Set))
        session.trustedOrigins = new Set();
    if (!session.trustedOrigins.has(host) && session.trustedOrigins.size >= MAX_TRUSTED_ORIGINS) {
        const oldest = session.trustedOrigins.values().next().value;
        if (oldest)
            session.trustedOrigins.delete(oldest);
    }
    session.trustedOrigins.add(host);
    return host;
}

/**
 * Origin WS/HTTP-запроса должен совпадать с нашим хостом (F24): кросс-сайтовый
 * захват — чужая страница в браузере вошедшего открывает ws://нас, браузер шлёт
 * cookie сессии, и страница получает подписки и экран компьютера. Без Origin
 * (не-браузерные клиенты) — пропускаем.
 */
export function sameOrigin(req) {
    const origin = String(req?.headers?.origin || '').trim();
    if (!origin)
        return true;
    try {
        const fetchSite = String(req?.headers?.['sec-fetch-site'] || '').trim().toLowerCase();
        if (fetchSite === 'cross-site')
            return false;
        const strip = stripWsOriginHost;
        const normLoop = h => h.replace(/^127\.0\.0\.1(?=:|$)/, 'localhost').replace(/^\[::1\](?=:|$)/, 'localhost');
        const oHost = strip(new URL(origin).host);
        const hHost = strip(req?.headers?.host || req?.headers?.[':authority'] || '');
        if (hHost && (oHost === hHost || normLoop(oHost) === normLoop(hHost)))
            return true;
        const parseForwardedHost = (raw) => {
            const m = String(raw || '').match(/\bhost\s*=\s*"?([^";,\s]+)"?/i);
            return m ? strip(m[1]) : '';
        };
        const fwd = strip(String(req?.headers?.['x-forwarded-host'] || req?.headers?.['x-original-host'] || req?.headers?.['x-host'] || '').split(',')[0])
            || parseForwardedHost(req?.headers?.forwarded);
        const addr = String(req?.socket?.remoteAddress || req?.connection?.remoteAddress || '').trim();
        const isProxyNet = isLoopOrPrivateProxyAddr(addr);
        const hasProxyHint = Boolean(req?.headers?.['x-forwarded-proto'] || req?.headers?.['cf-ray'] || req?.headers?.['x-real-ip'] || req?.headers?.['x-forwarded-for']);
        if (fwd && (isProxyNet || hasProxyHint) && oHost === fwd)
            return true;
        // Reverse proxy (Nginx/Cloudflare/tunnel) может переписывать Host без X-Forwarded-Host:
        // если соединение от прокси (loopback/частная подсеть или прокси-заголовки) и браузер подтвердил Sec-Fetch-Site: same-origin, пускаем.
        if ((isProxyNet || hasProxyHint) && fetchSite === 'same-origin')
            return true;
        const pubRaw = getPublicOrigin();
        if (pubRaw) {
            try {
                if (oHost === strip(new URL(String(pubRaw)).host))
                    return true;
            } catch { /* ignore */ }
        }
        if (isConfiguredOriginHost(oHost))
            return true;
        // Домен, уже подтверждённый в текущей cookie-сессии запросами с Sec-Fetch-Site: same-origin | none
        try {
            const ssid = parseCookies(req)?.ssid;
            const sess = ssid ? allSessions().find(s => s?.ssid === ssid) : null;
            if (sess?.trustedOrigins instanceof Set && sess.trustedOrigins.has(oHost))
                return true;
        }
        catch { /* ignore */ }
        return false;
    }
    catch {
        return false;
    }
}

const allSessions = () => Object.values($server?.sessions || {});

/** Уведомить сессии о смене presence пользователя (online).
 *  F24: анонимным сессиям (без вошедшего) местоположение людей не рассылаем.
 *  Экспортировано для теста фильтра. */
export function broadcastUserPath(user) {
    if (!user?.short)
        return;
    const message = JSON.stringify({
        path: user.short,
        initiator: user.id,
        online: Boolean(user.online),
        onlineTabs: Number(user.onlineTabs || 0),
        lastSeen: Number(user.lastSeen || 0),
    });
    for (const session of allSessions()) {
        if (!session?.$user)
            continue; // анонимная сессия — без присутствия
        for (const sock of Object.values(session.sockets || {})) {
            sendWsRaw(sock, message);
        }
    }
}

/**
 * Адресная отправка события только открытым сокетам конкретной сессии.
 * @param {object} session
 * @param {object} payload
 */
export function sendToSession(session, payload) {
    if (!session?.sockets || !payload || typeof payload !== 'object')
        return;
    const raw = JSON.stringify(payload);
    for (const sock of Object.values(session.sockets)) {
        sendWsRaw(sock, raw);
    }
}

/**
 * Адресная рассылка событий мессенджера (chat:message, chat:read)
 * только активным сокетам указанных пользователей.
 * @param {Iterable<string>} uids
 * @param {object} payload
 */
export function broadcastChatEvent(uids, payload) {
    const targets = new Set([...(uids || [])].filter(Boolean));
    if (!targets.size || !payload || typeof payload !== 'object')
        return;
    const raw = JSON.stringify(payload);
    for (const session of allSessions()) {
        const uid = session?.$user?.id;
        if (!uid || !targets.has(uid))
            continue;
        for (const sock of Object.values(session.sockets || {})) {
            sendWsRaw(sock, raw);
        }
    }
}

export function attachSocketToSession(wsid, targetSession) {
    const clean = typeof wsid === 'string' ? wsid.trim() : '';
    if (!clean || !targetSession || !targetSession.sockets)
        return false;
    const existing = targetSession.sockets[clean];
    if (existing) {
        existing.session = targetSession;
        return false;
    }
    for (const s of allSessions()) {
        const sock = s?.sockets?.[clean];
        if (!sock)
            continue;
        if (s.uid && targetSession.uid && s.uid !== targetSession.uid)
            return false;
        delete s.sockets[clean];
        sock.session = targetSession;
        targetSession.sockets[clean] = sock;
        return true;
    }
    return false;
}

export function notifyUserOnline(session, userOverride = null, { forcePersist = false } = {}) {
    const user = userOverride || session?.$user;
    if (!user)
        return;
    recordUserLastSeen(user, Date.now(), { force: forcePersist });
    const r = globalThis.R || Symbol.for('R');
    if (user[r]?.cache) {
        delete user[r].cache.online;
        delete user[r].cache.onlineTabs;
        delete user[r].cache.lastSeen;
    }
    user.online = undefined;
    user.onlineTabs = undefined;
    user.lastSeen = undefined;
    broadcastUserPath(user);
}

export function isTaskVisibleToUser(uid, taskPath) {
    if (!uid || !taskPath)
        return false;
    const norm = String(taskPath).replace(/\/+$/, '');
    for (const session of allSessions()) {
        if (session?.uid !== uid)
            continue;
        for (const sock of Object.values(session.sockets || {})) {
            if (sock?.ws?.readyState !== 1)
                continue;
            if (sock.visibleTasks?.has?.(norm))
                return true;
        }
    }
    return false;
}

export function broadcastUserSettings(uid, settings) {
    if (!uid || !settings || typeof settings !== 'object')
        return;
    const raw = JSON.stringify({ type: 'user-settings', uid, settings });
    for (const session of allSessions()) {
        if (session?.uid !== uid)
            continue;
        for (const sock of Object.values(session.sockets || {})) {
            sendWsRaw(sock, raw);
        }
    }
}

/** Разослать активным сессиям событие удаления узла/класса дерева. */
export function broadcastNodeDeleted(nodePath, parentPath = '/') {
    const clean = String(nodePath || '').replace(/\/+$/, '');
    if (!clean || clean === '/')
        return;
    const parentClean = String(parentPath || '/').replace(/\/+$/, '') || '/';
    const raw = JSON.stringify({ type: 'node.deleted', path: clean, parentPath: parentClean });
    for (const session of allSessions()) {
        if (!session?.uid)
            continue;
        for (const sock of Object.values(session.sockets || {})) {
            sendWsRaw(sock, raw);
        }
    }
}

/** Разослать активным сессиям событие обновления узла/контейнера дерева (без проверки подписки). */
export function broadcastNodeChanged(nodePath) {
    const clean = String(nodePath || '').replace(/\/+$/, '') || '/';
    const raw = JSON.stringify({ type: 'node.changed', path: clean });
    for (const session of allSessions()) {
        if (!session?.uid)
            continue;
        for (const sock of Object.values(session.sockets || {})) {
            sendWsRaw(sock, raw);
        }
    }
}

export function onWebSocketConnect(ws, request) {
    // F24: чужой origin — не подключаемся вовсе (ни подписки, ни экран компьютера)
    if (!sameOrigin(request)) {
        console.warn('[ws] отклонён 4403 чужой origin:', {
            origin: request?.headers?.origin || '',
            host: request?.headers?.host || request?.headers?.[':authority'] || '',
            forwardedHost: request?.headers?.['x-forwarded-host'] || request?.headers?.['x-original-host'] || request?.headers?.forwarded || '',
            forwardedProto: request?.headers?.['x-forwarded-proto'] || '',
            secFetchSite: request?.headers?.['sec-fetch-site'] || '',
            remoteAddress: request?.socket?.remoteAddress || request?.connection?.remoteAddress || '',
            publicOrigin: getPublicOrigin(),
        });
        try { ws.close(4403, 'чужой origin'); } catch (e) { log.debug('ws.origin', e); /* уже закрыт */ }
        return;
    }
    // Liveness для ВСЕХ сокетов этого WS-сервера (включая VNC): pong возвращает признак жизни.
    ws.isWorkAlive = true;
    ws.on('pong', () => { ws.isWorkAlive = true; });
    metricsInc('wsConnect');
    ws.on('close', () => metricsInc('wsClose'));
    // Экран компьютера (RFB через docker exec) — отдельный обработчик, не подписка на пути
    try {
        if (/^\/~computer\//.test(String(request?.url || '').split('?')[0])) {
            import('../modules/sandbox/vnc-proxy.js')
                .then(m => m.handleVncSocket(ws, request))
                .catch(() => { try { ws.close(4411, 'VNC недоступен'); } catch (e) { log.debug('ws.vnc', e); /* уже */ } });
            return;
        }
    }
    catch (e) { log.debug('ws.upgrade', e); /* обычный путь подписки */ }
    const cookies = parseCookies(request);
    let session = $server.get_session(cookies.ssid);
    let wsid = $server.genGUID();
    const sock = { ws, events: new Set(), visibleTasks: new Set(), session };
    session.sockets[wsid] = sock;
    ws.send(JSON.stringify({
        type: 'connect',
        wsid,
        authenticated: Boolean(session.uid),
        sessionUid: session.uid || '',
        sessionReset: Boolean(!session.uid && session.wasReset),
    }));
    if (session.uid)
        notifyUserOnline(session);
    ws.on('message', async (message) => {
        try {
            const activeSession = sock.session || session;
            let str = new TextDecoder('utf-8').decode(message);
            let events = JSON.parse(str);
            if (events && typeof events === 'object' && !Array.isArray(events)) {
                if (events.type === 'task.presence') {
                    const curSock = activeSession.sockets?.[wsid];
                    if (curSock) {
                        curSock.visibleTasks ??= new Set();
                        const p = typeof events.path === 'string' ? events.path.replace(/\/+$/, '').slice(0, 2048) : '';
                        if (p && events.visible)
                            curSock.visibleTasks.add(p);
                        else if (p)
                            curSock.visibleTasks.delete(p);
                        else if (!events.visible)
                            curSock.visibleTasks.clear();
                    }
                }
                return;
            }
            if (!Array.isArray(events))
                return;
            const { assertPathProps, canRead } = await import('../server/access/gateway.js');
            // подписка на события пути — только если путь виден субъекту сессии
            for (const path of events.slice(0, 200)) {
                if (typeof path !== 'string' || path.length > 2048)
                    continue;
                try {
                    assertPathProps(path);
                    let item = await globalThis.WORK.get_item(path);
                    if (Array.isArray(item))
                        item = item.at(-1);
                    if (!item || !(await canRead(item, { session: activeSession })))
                        continue;
                    activeSession.sockets?.[wsid]?.events.add(path);
                }
                catch (e) { log.debug('ws.subscribe', e); /* нет пути или доступа — не подписываем */ }
            }
        }
        catch (e) {
            console.error(e);
        }
    });
    ws.on('close', () => {
        const activeSession = sock.session || session;
        const hadUser = activeSession.$user;
        if (activeSession.sockets?.[wsid]) {
            activeSession.sockets[wsid] = undefined;
            delete activeSession.sockets[wsid];
        }
        if (hadUser) {
            const hasMore = Object.keys(activeSession.sockets || {}).length > 0;
            notifyUserOnline(activeSession, hadUser, { forcePersist: !hasMore });
        }
    });
    // F24: слишком большое сообщение (и прочие ошибки сокета) — не роняют процесс
    ws.on('error', e => log.debug('ws.error', e));
}

function bindServerUpgrade(server, wss) {
    server.on('upgrade', async (request, socket, head) => {
        try {
            const cookies = parseCookies(request);
            const session = cookies.ssid ? globalThis.WORK?.constructor?.get_session?.(cookies.ssid) : null;
            const res = await dispatchModuleUpgrade(request, socket, head, { session });
            if (res.handled)
                return;
            if (res.blocked) {
                socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
                socket.destroy();
                return;
            }
        }
        catch (err) {
            log.debug('ws.module-upgrade', err);
            try {
                socket.write('HTTP/1.1 500 Internal Server Error\r\nConnection: close\r\n\r\n');
                socket.destroy();
            }
            catch { /* ignore */ }
            return;
        }
        wss.handleUpgrade(request, socket, head, (ws) => {
            wss.emit('connection', ws, request);
        });
    });
}

export function attachWebSocket(httpServer, httpsServer) {
    const heartbeatMs = resolveWsHeartbeatMs();
    // F24: maxPayload — гигантский кадр от клиента не оседает в памяти
    const wsServer = new WebSocket.WebSocketServer({ noServer: true, maxPayload: WS_MAX_PAYLOAD });
    wsServer.on('connection', onWebSocketConnect);
    startWsHeartbeat(wsServer, heartbeatMs);
    bindServerUpgrade(httpServer, wsServer);

    if (httpsServer) {
        const wssServer = new WebSocket.WebSocketServer({ noServer: true, maxPayload: WS_MAX_PAYLOAD });
        wssServer.on('connection', onWebSocketConnect);
        startWsHeartbeat(wssServer, heartbeatMs);
        bindServerUpgrade(httpsServer, wssServer);
    }
}
