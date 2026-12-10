/**
 * Протокол мультиплексированного исходящего wss:// туннеля WORK.
 *
 * Поток сообщений поверх WebSocket (JSON-фреймы с base64-чанками тела):
 *  1. Сервер → Клиент: { type: 'challenge', nonce }
 *  2. Клиент → Сервер: { type: 'auth', serverId, nodePublicKey, signature, token?, slug? }
 *  3. Сервер → Клиент: { type: 'ready', slug, publicUrl } | { type: 'error', error }
 *  4. HTTP-запрос (Сервер → Клиент):
 *       { type: 'http.req', streamId, method, path, headers, end? }
 *       { type: 'http.req.chunk', streamId, dataB64, end? }
 *  5. HTTP-ответ (Клиент → Сервер):
 *       { type: 'http.res.head', streamId, status, headers }
 *       { type: 'http.res.chunk', streamId, dataB64, end? }
 *  6. Отмена / keepalive:
 *       { type: 'http.abort', streamId, reason? }
 *       { type: 'ping', ts } / { type: 'pong', ts }
 */
import crypto from 'node:crypto';

export const TUNNEL_PROTOCOL_VERSION = 1;
export const TUNNEL_CHUNK_SIZE = 64 * 1024;
export const TUNNEL_MAX_BODY_BYTES = 50 * 1024 * 1024;
export const TUNNEL_REQUEST_TIMEOUT_MS = 60_000;

export const HOP_BY_HOP_HEADERS = Object.freeze(new Set([
    'connection',
    'keep-alive',
    'proxy-authenticate',
    'proxy-authorization',
    'te',
    'trailer',
    'transfer-encoding',
    'upgrade',
]));

export function sanitizeHeaders(rawHeaders = {}, extra = {}) {
    const out = {};
    for (const [k, v] of Object.entries(rawHeaders || {})) {
        const lk = String(k).toLowerCase();
        if (HOP_BY_HOP_HEADERS.has(lk) || v === undefined)
            continue;
        out[lk] = v;
    }
    for (const [k, v] of Object.entries(extra || {})) {
        if (v !== undefined && v !== '')
            out[String(k).toLowerCase()] = v;
    }
    return out;
}

export function buildChallengeInput({ nonce, serverId, nodePublicKey }) {
    return `WORK-TUNNEL-v${TUNNEL_PROTOCOL_VERSION}:${String(nonce || '')}:${String(serverId || '')}:${String(nodePublicKey || '')}`;
}

export function signTunnelChallenge({ nonce, serverId, nodePublicKey, privateKeyB64 }) {
    const priv = crypto.createPrivateKey({
        key: Buffer.from(privateKeyB64, 'base64'),
        format: 'der',
        type: 'pkcs8',
    });
    const input = buildChallengeInput({ nonce, serverId, nodePublicKey });
    return crypto.sign(null, Buffer.from(input, 'utf8'), priv).toString('base64');
}

export function verifyTunnelChallenge({ nonce, serverId, nodePublicKey, signature }) {
    if (!nonce || !nodePublicKey || !signature)
        return false;
    try {
        const pub = crypto.createPublicKey({
            key: Buffer.from(nodePublicKey, 'base64'),
            format: 'der',
            type: 'spki',
        });
        const input = buildChallengeInput({ nonce, serverId, nodePublicKey });
        return crypto.verify(null, Buffer.from(input, 'utf8'), pub, Buffer.from(signature, 'base64'));
    }
    catch {
        return false;
    }
}

export function encodeFrame(obj) {
    return JSON.stringify(obj);
}

export function decodeFrame(raw) {
    try {
        const text = typeof raw === 'string' ? raw : Buffer.from(raw).toString('utf8');
        const parsed = JSON.parse(text);
        return (parsed && typeof parsed === 'object' && typeof parsed.type === 'string') ? parsed : null;
    }
    catch {
        return null;
    }
}
