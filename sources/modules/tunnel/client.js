/**
 * Нативный исходящий wss:// клиент туннеля для локальных инсталляций WORK.
 * Не требует сторонних бинарников: держит WebSocket-соединение к хабу,
 * авторизуется парой ключей #system/node-key.json и проксирует входящие HTTP-потоки
 * в локальный HTTP-сервер WORK.
 */
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import https from 'node:https';
import { WebSocket } from 'ws';
import { LOCAL_ORIGIN } from '../../host/config.js';
import { serverId } from '../../host/server-id.js';
import { serverKeys } from '../nodes/identity.js';
import {
    TUNNEL_CHUNK_SIZE,
    TUNNEL_MAX_BODY_BYTES,
    sanitizeHeaders,
    signTunnelChallenge,
    encodeFrame,
    decodeFrame,
} from './protocol.js';

import { findRootSystemFile } from '../../host/system-dir.js';

let customConfigPath = '';
let activeClient = null;

export function getTunnelConfigPath() {
    if (customConfigPath)
        return path.resolve(customConfigPath);
    if (process.env.WORK_TUNNEL_CONFIG)
        return path.resolve(process.env.WORK_TUNNEL_CONFIG);
    return findRootSystemFile(process.cwd(), 'tunnel.json');
}

export function setTunnelConfigPath(p = '') {
    customConfigPath = p ? String(p) : '';
}

export function defaultTunnelConfig() {
    return {
        enabled: false,
        hubUrl: '',
        slug: '',
        localOrigin: LOCAL_ORIGIN,
    };
}

export function readTunnelConfig() {
    const filePath = getTunnelConfigPath();
    try {
        const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
        return {
            enabled: Boolean(raw?.enabled),
            hubUrl: String(raw?.hubUrl || '').trim().replace(/\/+$/, ''),
            slug: String(raw?.slug || '').trim().toLowerCase(),
            localOrigin: String(raw?.localOrigin || LOCAL_ORIGIN).trim().replace(/\/+$/, ''),
        };
    }
    catch {
        return defaultTunnelConfig();
    }
}

export function writeTunnelConfig(patch = {}) {
    const prev = readTunnelConfig();
    const next = {
        enabled: patch.enabled !== undefined ? Boolean(patch.enabled) : prev.enabled,
        hubUrl: patch.hubUrl !== undefined ? String(patch.hubUrl || '').trim().replace(/\/+$/, '') : prev.hubUrl,
        slug: patch.slug !== undefined ? String(patch.slug || '').trim().toLowerCase() : prev.slug,
        localOrigin: patch.localOrigin !== undefined
            ? String(patch.localOrigin || LOCAL_ORIGIN).trim().replace(/\/+$/, '')
            : prev.localOrigin,
    };
    const filePath = getTunnelConfigPath();
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n', 'utf8');
    fs.renameSync(tmp, filePath);
    return next;
}

function toWebSocketUrl(hubUrl) {
    const clean = String(hubUrl || '').trim().replace(/\/+$/, '');
    if (!clean)
        return '';
    if (clean.startsWith('ws://') || clean.startsWith('wss://'))
        return clean.endsWith('/api/tunnel/connect') ? clean : `${clean}/api/tunnel/connect`;
    const wsBase = clean.replace(/^https:\/\//i, 'wss://').replace(/^http:\/\//i, 'ws://');
    return `${wsBase}/api/tunnel/connect`;
}

function readOwnerTokenString() {
    try {
        const raw = JSON.parse(fs.readFileSync(findRootSystemFile(process.cwd(), 'owner-token.json'), 'utf8'));
        return String(raw?.token || '').trim();
    }
    catch {
        return '';
    }
}

export class WorkTunnelClient {
    constructor({
        hubUrl,
        localOrigin = LOCAL_ORIGIN,
        token = '',
        slug = '',
        keys = null,
        nodeServerId = '',
        reconnect = true,
        pingIntervalMs = 25_000,
    } = {}) {
        this.hubUrl = String(hubUrl || '').trim();
        this.localOrigin = String(localOrigin || LOCAL_ORIGIN).trim().replace(/\/+$/, '');
        this.token = String(token || '');
        this.requestedSlug = String(slug || '').trim().toLowerCase();
        this._keys = keys;
        this._serverId = nodeServerId;
        this.reconnect = Boolean(reconnect);
        this.pingIntervalMs = pingIntervalMs;

        this.ws = null;
        this.state = 'stopped'; // stopped | connecting | ready | reconnecting
        this.publicUrl = '';
        this.assignedSlug = '';
        this.lastError = '';
        this.connectedAt = 0;
        this._stopped = true;
        this._retryMs = 1000;
        this._retryTimer = null;
        this._pingTimer = null;
        this._streams = new Map();
        this._readyWaiters = [];
    }

    getStatus() {
        return {
            state: this.state,
            hubUrl: this.hubUrl,
            slug: this.assignedSlug || this.requestedSlug,
            publicUrl: this.publicUrl,
            lastError: this.lastError,
            connectedAt: this.connectedAt ? new Date(this.connectedAt).toISOString() : '',
            activeStreams: this._streams.size,
        };
    }

    start() {
        this._stopped = false;
        this._connect();
        return this;
    }

    waitUntilReady(timeoutMs = 10_000) {
        if (this.state === 'ready')
            return Promise.resolve(this.getStatus());
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error(`Таймаут подключения туннеля (${this.lastError || this.state})`)), timeoutMs);
            this._readyWaiters.push({
                resolve: (v) => { clearTimeout(timer); resolve(v); },
                reject: (e) => { clearTimeout(timer); reject(e); },
            });
        });
    }

    stop() {
        this._stopped = true;
        this.state = 'stopped';
        if (this._retryTimer) clearTimeout(this._retryTimer);
        if (this._pingTimer) clearInterval(this._pingTimer);
        this._retryTimer = null;
        this._pingTimer = null;
        for (const s of this._streams.values()) {
            try { s.req?.destroy(); } catch { /* ignore */ }
        }
        this._streams.clear();
        if (this.ws) {
            try { this.ws.close(); } catch { /* ignore */ }
            this.ws = null;
        }
        const err = new Error('Туннель остановлен');
        for (const w of this._readyWaiters.splice(0)) w.reject(err);
    }

    _send(frame) {
        if (this.ws && this.ws.readyState === WebSocket.OPEN)
            this.ws.send(encodeFrame(frame));
    }

    _connect() {
        if (this._stopped)
            return;
        const wsUrl = toWebSocketUrl(this.hubUrl);
        if (!wsUrl) {
            this.lastError = 'Не задан hubUrl для туннеля';
            this.state = 'stopped';
            return;
        }
        this.state = 'connecting';
        this.lastError = '';
        const ws = new WebSocket(wsUrl);
        this.ws = ws;

        ws.on('message', (data) => {
            const frame = decodeFrame(data);
            if (!frame)
                return;
            this._onFrame(frame);
        });

        ws.on('close', () => {
            if (this._pingTimer) {
                clearInterval(this._pingTimer);
                this._pingTimer = null;
            }
            for (const s of this._streams.values()) {
                try { s.req?.destroy(); } catch { /* ignore */ }
            }
            this._streams.clear();
            if (this._stopped)
                return;
            if (this.reconnect) {
                this.state = 'reconnecting';
                const delay = this._retryMs;
                this._retryMs = Math.min(30_000, this._retryMs * 2);
                this._retryTimer = setTimeout(() => this._connect(), delay);
                this._retryTimer.unref?.();
            }
            else {
                this.state = 'stopped';
            }
        });

        ws.on('error', (err) => {
            this.lastError = err?.message || 'WebSocket error';
        });
    }

    _onFrame(frame) {
        if (frame.type === 'challenge') {
            const keys = this._keys || serverKeys();
            const sid = this._serverId || serverId();
            const sig = signTunnelChallenge({
                nonce: frame.nonce,
                serverId: sid,
                nodePublicKey: keys.publicKey,
                privateKeyB64: keys.privateKey,
            });
            this._send({
                type: 'auth',
                serverId: sid,
                nodePublicKey: keys.publicKey,
                signature: sig,
                token: this.token || readOwnerTokenString(),
                slug: this.requestedSlug,
            });
            return;
        }
        if (frame.type === 'ready') {
            this.state = 'ready';
            this.assignedSlug = String(frame.slug || this.requestedSlug);
            this.publicUrl = String(frame.publicUrl || '');
            this.connectedAt = Date.now();
            this._retryMs = 1000;
            this._pingTimer = setInterval(() => this._send({ type: 'ping', ts: Date.now() }), this.pingIntervalMs);
            this._pingTimer.unref?.();
            for (const w of this._readyWaiters.splice(0)) w.resolve(this.getStatus());
            return;
        }
        if (frame.type === 'error') {
            this.lastError = String(frame.error || 'Ошибка авторизации туннеля');
            for (const w of this._readyWaiters.splice(0)) w.reject(new Error(this.lastError));
            return;
        }
        if (frame.type === 'ping') {
            this._send({ type: 'pong', ts: frame.ts });
            return;
        }
        if (frame.type === 'http.req') {
            this._handleHttpReq(frame);
            return;
        }
        if (frame.type === 'http.req.chunk') {
            const st = this._streams.get(frame.streamId);
            if (!st)
                return;
            if (frame.dataB64) {
                const buf = Buffer.from(frame.dataB64, 'base64');
                st.receivedBytes += buf.length;
                if (st.receivedBytes > TUNNEL_MAX_BODY_BYTES) {
                    st.req.destroy();
                    this._streams.delete(frame.streamId);
                    this._send({ type: 'http.abort', streamId: frame.streamId, reason: 'body_limit' });
                    return;
                }
                st.req.write(buf);
            }
            if (frame.end)
                st.req.end();
            return;
        }
        if (frame.type === 'http.abort') {
            const st = this._streams.get(frame.streamId);
            if (st) {
                try { st.req?.destroy(); } catch { /* ignore */ }
                this._streams.delete(frame.streamId);
            }
        }
    }

    _handleHttpReq(frame) {
        const streamId = String(frame.streamId || '');
        if (!streamId)
            return;
        const target = new URL(this.localOrigin);
        const mod = target.protocol === 'https:' ? https : http;
        const headers = sanitizeHeaders(frame.headers, {
            host: target.host,
            'x-forwarded-host': frame.headers?.host || '',
            'x-forwarded-proto': 'https',
        });
        const localReq = mod.request({
            protocol: target.protocol,
            hostname: target.hostname,
            port: target.port || (target.protocol === 'https:' ? 443 : 80),
            method: frame.method || 'GET',
            path: frame.path || '/',
            headers,
        }, (localRes) => {
            this._send({
                type: 'http.res.head',
                streamId,
                status: localRes.statusCode || 200,
                headers: sanitizeHeaders(localRes.headers),
            });
            localRes.on('data', (chunk) => {
                for (let off = 0; off < chunk.length; off += TUNNEL_CHUNK_SIZE) {
                    const part = chunk.subarray(off, off + TUNNEL_CHUNK_SIZE);
                    this._send({ type: 'http.res.chunk', streamId, dataB64: part.toString('base64'), end: false });
                }
            });
            localRes.on('end', () => {
                this._send({ type: 'http.res.chunk', streamId, dataB64: '', end: true });
                this._streams.delete(streamId);
            });
            localRes.on('error', () => {
                this._send({ type: 'http.abort', streamId, reason: 'local_res_error' });
                this._streams.delete(streamId);
            });
        });

        localReq.on('error', (err) => {
            this._send({
                type: 'http.res.head',
                streamId,
                status: 502,
                headers: { 'content-type': 'text/plain; charset=utf-8' },
            });
            this._send({
                type: 'http.res.chunk',
                streamId,
                dataB64: Buffer.from(`Локальный сервер недоступен: ${err?.message || 'error'}`, 'utf8').toString('base64'),
                end: true,
            });
            this._streams.delete(streamId);
        });

        this._streams.set(streamId, { req: localReq, receivedBytes: 0 });
        if (frame.end)
            localReq.end();
    }
}

export function startTunnelFromConfig() {
    const cfg = readTunnelConfig();
    if (activeClient) {
        activeClient.stop();
        activeClient = null;
    }
    if (!cfg.enabled || !cfg.hubUrl)
        return null;
    activeClient = new WorkTunnelClient({
        hubUrl: cfg.hubUrl,
        localOrigin: cfg.localOrigin || LOCAL_ORIGIN,
        slug: cfg.slug,
    });
    activeClient.start();
    return activeClient;
}

export function getTunnelStatus() {
    const cfg = readTunnelConfig();
    return {
        config: cfg,
        runtime: activeClient ? activeClient.getStatus() : { state: 'stopped', activeStreams: 0 },
    };
}

export const TUNNEL_METHODS = Object.freeze({
    tunnel_status: { level: 'admin' },
    tunnel_configure: { level: 'admin' },
});
