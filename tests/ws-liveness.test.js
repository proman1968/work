/**
 * Живость WebSocket-соединений и потолок буферов:
 * heartbeat ping/pong обрывает half-open сокеты, переполненный буфер не копит память,
 * GC сессий убирает мёртвые сокеты, findUserPoints кэшируется.
 */
import '../sources/reactor.js';
import { it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { $server } from '../sources/server/server.js';
import { WS_MAX_BUFFERED_BYTES, sendWsRaw, isWsSockOpen } from '../sources/host/ws-send.js';
import { wsHeartbeatTick, attachWebSocket, onWebSocketConnect, resolveWsHeartbeatMs, WS_HEARTBEAT_INTERVAL_MS } from '../sources/host/websocket.js';
import { findUserPoints, clearFindUserPointsCache } from '../sources/modules/notify/index.js';

it('sendWsRaw: не открыт — false, переполненный буфер и сбой отправки — terminate', () => {
    const sent = [];
    const terms = [];
    const mk = (bufferedAmount, throwOnSend = false) => ({
        ws: {
            readyState: 1,
            bufferedAmount,
            send: (m) => { if (throwOnSend) throw new Error('send failed'); sent.push(m); },
            terminate: () => terms.push(1),
        },
    });
    assert.equal(isWsSockOpen({ ws: { readyState: 1 } }), true);
    assert.equal(sendWsRaw({ ws: { readyState: 0 } }, 'x'), false, 'не OPEN — не шлём');
    assert.equal(sendWsRaw({}, 'x'), false, 'без ws — не шлём');
    assert.equal(sendWsRaw(mk(10), 'a'), true);
    assert.equal(sent.join(''), 'a');
    assert.equal(sendWsRaw(mk(WS_MAX_BUFFERED_BYTES + 1), 'b'), false, 'переполненный буфер — отказ');
    assert.equal(terms.length, 1, 'переполненный сокет оборван');
    assert.equal(sendWsRaw(mk(0, true), 'c'), false, 'сбой send — отказ');
    assert.equal(terms.length, 2, 'сорванный сокет оборван');
    assert.equal(sent.join(''), 'a', 'в переполненный/сорванный сокет ничего не ушло');
});

it('wsHeartbeatTick: первый такт — ping, молчание — terminate', () => {
    let pings = 0;
    let terms = 0;
    const ws = { isWorkAlive: true, ping: () => pings++, terminate: () => terms++ };
    const wss = { clients: new Set([ws]) };
    wsHeartbeatTick(wss);
    assert.equal(pings, 1, 'живому клиенту отправлен ping');
    assert.equal(ws.isWorkAlive, false, 'до pong клиент помечен неотвечающим');
    assert.equal(terms, 0);
    wsHeartbeatTick(wss);
    assert.equal(pings, 1, 'молчащему ping не шлём повторно');
    assert.equal(terms, 1, 'молчащий (half-open) сокет оборван');
});

it('resolveWsHeartbeatMs: валидный env — берётся, мусор и слишком малое — штатные 30 с', () => {
    assert.equal(resolveWsHeartbeatMs(undefined), WS_HEARTBEAT_INTERVAL_MS);
    assert.equal(resolveWsHeartbeatMs(''), WS_HEARTBEAT_INTERVAL_MS);
    assert.equal(resolveWsHeartbeatMs('abc'), WS_HEARTBEAT_INTERVAL_MS, 'не число — штатный интервал');
    assert.equal(resolveWsHeartbeatMs('-5'), WS_HEARTBEAT_INTERVAL_MS, 'отрицательное не даёт busy-loop');
    assert.equal(resolveWsHeartbeatMs('1'), WS_HEARTBEAT_INTERVAL_MS, 'слишком частый ping — штатный интервал');
    assert.equal(resolveWsHeartbeatMs('250'), 250);
});

it('VNC-сокет получает liveness до маршрутизации: pong не даёт heartbeat его оборвать', () => {
    const handlers = {};
    const terms = [];
    const ws = { on(ev, fn) { handlers[ev] = fn; }, close() {}, send() {}, terminate() { terms.push(1); } };
    onWebSocketConnect(ws, { url: '/~computer/main/vnc', headers: {} });
    assert.equal(ws.isWorkAlive, true, 'liveness выставлен до ветки VNC');
    assert.equal(typeof handlers.pong, 'function', 'pong-обработчик зарегистрирован и для VNC');
    const wss = { clients: new Set([ws]) };
    wsHeartbeatTick(wss);
    assert.equal(ws.isWorkAlive, false);
    handlers.pong();
    assert.equal(ws.isWorkAlive, true, 'pong зрителя возвращает признак жизни');
    wsHeartbeatTick(wss);
    assert.equal(terms.length, 0, 'VNC-сокет с pong не оборван heartbeat-ом');
});

it('pruneSessionSockets: удаляет закрытые и без-ws сокеты, живые оставляет', () => {
    const session = {
        sockets: {
            a: { ws: { readyState: 1 } },
            b: { ws: { readyState: 3 } },
            c: {},
            d: { ws: { readyState: 2 } },
        },
    };
    assert.equal($server.pruneSessionSockets(session), 1);
    assert.deepEqual(Object.keys(session.sockets), ['a']);
    assert.equal($server.pruneSessionSockets({ sockets: {} }), 0);
    assert.equal($server.pruneSessionSockets(null), 0);
});

it('heartbeat в живом сервере: отвечающий pong клиент живёт, молчащий — обрывается', async () => {
    const http = await import('node:http');
    const WebSocket = await import('ws');
    const prevEnv = process.env.WORK_WS_HEARTBEAT_MS;
    process.env.WORK_WS_HEARTBEAT_MS = '250';
    const srv = http.createServer(() => {});
    attachWebSocket(srv);
    await new Promise(r => srv.listen(0, '127.0.0.1', r));
    const url = 'ws://127.0.0.1:' + srv.address().port;
    const opened = [];
    try {
        const silent = new WebSocket.WebSocket(url, { autoPong: false });
        opened.push(silent);
        const closedCode = await new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('молчащий клиент не оборван')), 5000);
            silent.on('close', (code) => { clearTimeout(timer); resolve(code || 1006); });
            silent.on('error', () => { /* close придёт следом */ });
        });
        assert.ok([1005, 1006].includes(closedCode), 'сервер оборвал молчащего клиента: ' + closedCode);

        const alive = new WebSocket.WebSocket(url);
        opened.push(alive);
        const pings = await new Promise((resolve, reject) => {
            let n = 0;
            const timer = setTimeout(() => reject(new Error('ping не пришёл')), 5000);
            alive.on('ping', () => { if (++n >= 2) { clearTimeout(timer); resolve(n); } });
            alive.on('error', reject);
        });
        assert.ok(pings >= 2, 'сервер шлёт ping живым соединениям');
        assert.equal(alive.readyState, WebSocket.WebSocket.OPEN, 'отвечающий pong клиент не оборван');
    }
    finally {
        for (const ws of opened) { try { ws.terminate(); } catch { /* уже */ } }
        if (prevEnv === undefined)
            delete process.env.WORK_WS_HEARTBEAT_MS;
        else
            process.env.WORK_WS_HEARTBEAT_MS = prevEnv;
        srv.close();
        srv.closeAllConnections?.();
    }
});

it('findUserPoints: кэш на TTL, параллельные делят обход, смена эпохи прав — немедленный сброс', async () => {
    const origReaddir = fs.promises.readdir;
    let calls = 0;
    fs.promises.readdir = async (...args) => { calls++; return origReaddir.apply(fs.promises, args); };
    const { bumpSecurityCacheEpoch } = await import('../sources/server/access/cache-epoch.js');
    const uid = 'U_CACHE_TEST_' + Date.now();
    try {
        clearFindUserPointsCache();
        const first = await findUserPoints(uid);
        const walkCalls = calls;
        assert.ok(walkCalls > 0, 'первый вызов обходит дерево');
        const second = await findUserPoints(uid);
        assert.equal(calls, walkCalls, 'повторный вызов в пределах TTL — из кэша');
        assert.deepEqual(second, first);

        clearFindUserPointsCache();
        calls = 0;
        const [a, b] = await Promise.all([findUserPoints(uid), findUserPoints(uid)]);
        assert.equal(calls, walkCalls, 'параллельные вызовы делят один обход');
        assert.deepEqual(a, b);
        assert.deepEqual(a, first);

        // смена прав (security_update/сохранение #security) увеличивает эпоху — кэш невалиден сразу
        calls = 0;
        bumpSecurityCacheEpoch();
        const after = await findUserPoints(uid);
        assert.ok(calls > 0, 'после смены эпохи прав — новый обход без ожидания TTL');
        assert.deepEqual(after, first);
    }
    finally {
        fs.promises.readdir = origReaddir;
        clearFindUserPointsCache();
    }
});
