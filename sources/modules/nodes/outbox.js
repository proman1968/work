/**
 * Надёжная отложенная доставка сообщений и обращений между узлами сети WORK (Outbox)
 * и транзитный почтовый ящик (Relay Mailbox) для серверов за NAT без белого IP.
 */
import crypto from 'node:crypto';
import { dataDb, tx } from '../../data/db.js';
import { serverId } from '../../host/server-id.js';
import { nodeFetch } from './outbound.js';
import { findNode, listNodes } from './registry.js';
import { sign, verify } from './identity.js';

const RETRY_DELAYS_MS = [15_000, 30_000, 60_000, 120_000, 300_000, 600_000];

function rootDirOf(storage) {
    return storage?.dir || globalThis.WORK?.real_dir || globalThis.WORK?.dir || process.cwd();
}

function isReachableOrigin(origin = '') {
    const raw = String(origin || '').trim();
    if (!raw) return false;
    try {
        const u = new URL(raw);
        return u.protocol === 'https:' || u.protocol === 'http:';
    }
    catch {
        return false;
    }
}

function parseJson(raw, fallback) {
    try { return raw ? JSON.parse(raw) : fallback; }
    catch { return fallback; }
}

/**
 * Поставить межсерверный вызов в локальную исходящую очередь (Outbox).
 */
export async function enqueueNodeDelivery({
    targetId = '',
    targetOrigin = '',
    targetPath = '/',
    method = '',
    params = {},
    body = null,
    actor = '',
    actorLabel = '',
    roles = [],
    meta = {},
    rootDir = '',
} = {}) {
    if (!method)
        throw new Error('enqueueNodeDelivery: не указан method');
    const db = await dataDb('', rootDir || rootDirOf());
    const now = Date.now();
    const id = 'obx_' + crypto.randomBytes(10).toString('hex');
    const bodyStr = body == null ? '' : (typeof body === 'string' ? body : JSON.stringify(body));

    db.prepare(`
        INSERT INTO node_outbox (
            id, target_id, target_origin, target_path, method, params, body,
            actor, actor_label, roles, status, attempts, next_try_at, last_error, meta, created, updated
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', 0, ?, '', ?, ?, ?)
    `).run(
        id,
        String(targetId || '').toUpperCase(),
        String(targetOrigin || ''),
        String(targetPath || '/'),
        String(method),
        JSON.stringify(params || {}),
        bodyStr,
        String(actor || ''),
        String(actorLabel || ''),
        JSON.stringify(Array.isArray(roles) ? roles : []),
        now,
        JSON.stringify(meta || {}),
        now,
        now
    );
    return { id, status: 'queued', created: now };
}

export async function listNodeOutbox({ status = '', limit = 50, rootDir = '' } = {}) {
    const db = await dataDb('', rootDir || rootDirOf());
    const lim = Math.max(1, Math.min(200, Number(limit) || 50));
    const rows = status
        ? db.prepare('SELECT * FROM node_outbox WHERE status = ? ORDER BY created DESC LIMIT ?').all(status, lim)
        : db.prepare('SELECT * FROM node_outbox ORDER BY created DESC LIMIT ?').all(lim);
    return rows.map(r => ({
        ...r,
        params: parseJson(r.params, {}),
        roles: parseJson(r.roles, []),
        meta: parseJson(r.meta, {}),
    }));
}

/**
 * Положить подписанный конверт в транзитный Relay Mailbox на публичном узле (для адресата за NAT).
 */
export async function mailboxEnqueue({
    toNode = '',
    fromNode = '',
    kind = 'envelope',
    payload = null,
    signature = '',
    rootDir = '',
} = {}) {
    const to = String(toNode || '').trim().toUpperCase();
    const from = String(fromNode || '').trim().toUpperCase();
    if (!/^[0-9A-F]{15}$/.test(to) || !/^[0-9A-F]{15}$/.test(from))
        throw new Error('mailboxEnqueue: некорректный идентификатор узла');
    const db = await dataDb('', rootDir || rootDirOf());
    const id = 'mbx_' + crypto.randomBytes(10).toString('hex');
    const now = Date.now();
    const payloadStr = typeof payload === 'string' ? payload : JSON.stringify(payload || {});
    db.prepare(`
        INSERT INTO node_relay_mailbox (id, to_node, from_node, kind, payload, signature, created, delivered_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, NULL)
    `).run(id, to, from, String(kind || 'envelope'), payloadStr, String(signature || ''), now);
    return { ok: true, id, toNode: to, created: now };
}

/**
 * Забрать недоставленные конверты для узла `forNode` (и по желанию подтвердить получение `ackIds`).
 */
export async function mailboxPull({ forNode = '', limit = 50, ackIds = [], rootDir = '' } = {}) {
    const target = String(forNode || '').trim().toUpperCase();
    if (!/^[0-9A-F]{15}$/.test(target))
        throw new Error('mailboxPull: некорректный идентификатор узла');
    const db = await dataDb('', rootDir || rootDirOf());
    const now = Date.now();
    if (Array.isArray(ackIds) && ackIds.length) {
        const cleanIds = ackIds.map(x => String(x || '').trim()).filter(Boolean).slice(0, 100);
        if (cleanIds.length) {
            tx(db, () => {
                const stmt = db.prepare('UPDATE node_relay_mailbox SET delivered_at = ? WHERE id = ? AND to_node = ? AND delivered_at IS NULL');
                for (const id of cleanIds)
                    stmt.run(now, id, target);
            });
        }
    }
    const lim = Math.max(1, Math.min(100, Number(limit) || 50));
    const rows = db.prepare(`
        SELECT id, to_node, from_node, kind, payload, signature, created
        FROM node_relay_mailbox
        WHERE to_node = ? AND delivered_at IS NULL
        ORDER BY created ASC
        LIMIT ?
    `).all(target, lim);
    return rows.map(r => ({
        id: r.id,
        toNode: r.to_node,
        fromNode: r.from_node,
        kind: r.kind,
        payload: parseJson(r.payload, r.payload),
        signature: r.signature,
        created: r.created,
    }));
}

async function resolveDefaultRelayNode() {
    const nodes = await listNodes().catch(() => []);
    return nodes.find(n => n.status === 'active' && isReachableOrigin(n.origin) && n.item?.DATA?.supportRole)
        || nodes.find(n => n.status === 'active' && isReachableOrigin(n.origin))
        || null;
}

/**
 * Попытаться доставить накопленные записи из `node_outbox`.
 */
export async function processNodeOutbox({
    rootDir = '',
    fetchNodeImpl = nodeFetch,
    resolveRelayImpl = resolveDefaultRelayNode,
    onDelivered = null,
    limit = 20,
} = {}) {
    const dir = rootDir || rootDirOf();
    const db = await dataDb('', dir);
    const now = Date.now();
    const due = db.prepare(`
        SELECT * FROM node_outbox
        WHERE status = 'queued' AND next_try_at <= ?
        ORDER BY created ASC
        LIMIT ?
    `).all(now, Math.max(1, Math.min(50, Number(limit) || 20)));

    if (!due.length)
        return { processed: 0, delivered: 0, deferred: 0 };

    let delivered = 0;
    let deferred = 0;

    for (const row of due) {
        const params = parseJson(row.params, {});
        const roles = parseJson(row.roles, []);
        const meta = parseJson(row.meta, {});
        let post = row.body ? parseJson(row.body, row.body) : undefined;
        let targetNode = row.target_id ? await findNode(row.target_id).catch(() => null) : null;
        const origin = targetNode?.origin || row.target_origin || '';
        const targetId = targetNode?.host_id || row.target_id;

        let deliveredRes = null;
        let lastErr = '';

        // 1. Прямая доставка, если у получателя известен достижимый HTTP(S) origin
        if (targetId && isReachableOrigin(origin)) {
            try {
                deliveredRes = await fetchNodeImpl(
                    { host_id: targetId, origin },
                    {
                        path: row.target_path || '/',
                        method: row.method,
                        params,
                        post,
                        actor: row.actor || undefined,
                        actorLabel: row.actor_label || undefined,
                        roles,
                        enroll: Boolean(meta.enroll),
                        timeoutMs: 12_000,
                    }
                );
            }
            catch (err) {
                lastErr = String(err?.message || err);
            }
        }

        // 2. Если адресат за NAT (нет origin) или прямой канал недоступен — кладём конверт в Relay Mailbox
        if (deliveredRes === null && targetId && meta.allowRelay !== false) {
            try {
                const relay = await resolveRelayImpl(targetId);
                if (relay && relay.host_id !== targetId && isReachableOrigin(relay.origin)) {
                    const envelope = {
                        fromNode: serverId,
                        toNode: targetId,
                        targetPath: row.target_path || '/',
                        method: row.method,
                        params,
                        post,
                        actor: row.actor || '',
                        actorLabel: row.actor_label || '',
                        roles,
                        created: row.created,
                    };
                    const envelopeJson = JSON.stringify(envelope);
                    const sig = sign(envelopeJson);
                    await fetchNodeImpl(
                        { host_id: relay.host_id, origin: relay.origin },
                        {
                            path: '/',
                            method: 'node_relay_enqueue',
                            post: {
                                toNode: targetId,
                                fromNode: serverId,
                                kind: 'rpc_envelope',
                                payload: envelopeJson,
                                signature: sig,
                            },
                            enroll: true,
                            timeoutMs: 12_000,
                        }
                    );
                    deliveredRes = { ok: true, relayedVia: relay.host_id };
                }
            }
            catch (relayErr) {
                lastErr = lastErr ? `${lastErr}; relay: ${relayErr?.message || relayErr}` : String(relayErr?.message || relayErr);
            }
        }

        const attemptNow = Date.now();
        if (deliveredRes !== null) {
            db.prepare(`
                UPDATE node_outbox
                SET status = 'delivered', attempts = attempts + 1, last_error = '', updated = ?
                WHERE id = ?
            `).run(attemptNow, row.id);
            delivered++;
            if (typeof onDelivered === 'function') {
                await onDelivered({ ...row, params, meta }, deliveredRes).catch(() => {});
            }
            else if (meta.ticketId && meta.ownerUid) {
                await applyOutboxTicketSuccess(db, meta, deliveredRes).catch(() => {});
            }
        }
        else {
            const nextAttempts = Number(row.attempts || 0) + 1;
            const delay = RETRY_DELAYS_MS[Math.min(RETRY_DELAYS_MS.length - 1, nextAttempts - 1)];
            db.prepare(`
                UPDATE node_outbox
                SET attempts = ?, next_try_at = ?, last_error = ?, updated = ?
                WHERE id = ?
            `).run(nextAttempts, attemptNow + delay, (lastErr || 'Узел недоступен').slice(0, 500), attemptNow, row.id);
            deferred++;
        }
    }
    return { processed: due.length, delivered, deferred };
}

async function applyOutboxTicketSuccess(db, meta, res) {
    if (res?.ticket?.ticketId) {
        const t = res.ticket;
        const oldId = meta.ticketId;
        const now = Date.now();
        const cur = db.prepare('SELECT * FROM support_tickets WHERE ticket_id = ?').get(oldId);
        if (cur) {
            const msgs = Array.isArray(t.messages) ? t.messages : parseJson(cur.messages, []);
            tx(db, () => {
                if (t.ticketId !== oldId) {
                    db.prepare('DELETE FROM support_tickets WHERE ticket_id = ?').run(oldId);
                    db.prepare(`
                        INSERT OR REPLACE INTO support_tickets (
                            ticket_id, owner_uid, owner_name, owner_email, target_node_id, target_origin,
                            hub_url, access_key, status, category, severity, ai_summary, tech_context,
                            messages, remote_state, unread_count, last_read_at, created_at, updated_at, synced_at
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    `).run(
                        t.ticketId,
                        cur.owner_uid,
                        cur.owner_name,
                        cur.owner_email,
                        cur.target_node_id,
                        cur.target_origin,
                        cur.hub_url,
                        String(t.ticketAccessKey || cur.access_key || ''),
                        String(t.status || 'open'),
                        String(t.aiSummary?.category || cur.category || ''),
                        String(t.aiSummary?.severity || cur.severity || ''),
                        JSON.stringify(t.aiSummary || {}),
                        cur.tech_context,
                        JSON.stringify(msgs),
                        JSON.stringify(t.remote || {}),
                        Number(cur.unread_count || 0),
                        Number(cur.last_read_at || 0),
                        Number(t.createdAt || cur.created_at),
                        now,
                        now
                    );
                }
                else {
                    db.prepare(`
                        UPDATE support_tickets
                        SET status = ?, messages = ?, ai_summary = ?, category = ?, severity = ?, updated_at = ?, synced_at = ?
                        WHERE ticket_id = ?
                    `).run(
                        String(t.status || 'open'),
                        JSON.stringify(msgs),
                        JSON.stringify(t.aiSummary || {}),
                        String(t.aiSummary?.category || cur.category || ''),
                        String(t.aiSummary?.severity || cur.severity || ''),
                        now,
                        now,
                        oldId
                    );
                }
            });
        }
    }
}

/**
 * Распаковать и применить входящий конверт из Relay Mailbox (с проверкой подписи отправителя).
 */
export async function dispatchRelayEnvelope(envelopeObj, { signature = '', fromNode = '', verifySender = true } = {}) {
    const raw = typeof envelopeObj === 'string' ? envelopeObj : JSON.stringify(envelopeObj || {});
    const env = typeof envelopeObj === 'string' ? parseJson(envelopeObj, null) : envelopeObj;
    if (!env || typeof env !== 'object')
        throw new Error('Некорректный формат конверта');
    const senderId = String(env.fromNode || fromNode || '').toUpperCase();
    if (verifySender && signature) {
        const senderNode = await findNode(senderId).catch(() => null);
        if (senderNode?.publicKey && !verify(raw, signature, senderNode.publicKey))
            throw new Error('Подпись транзитного конверта не сошлась');
    }
    const target = env.targetPath && env.targetPath !== '/'
        ? await globalThis.WORK?.get_item?.(env.targetPath).catch(() => null)
        : globalThis.WORK;
    const item = Array.isArray(target) ? target.at(-1) : target;
    if (!item || typeof item[env.method] !== 'function')
        return { skipped: true, reason: 'method unavailable' };
    const senderNode = await findNode(senderId).catch(() => null);
    const session = {
        ephemeral: true,
        ssid: 'relay:' + senderId,
        sockets: {},
        uid: senderId,
        principal: Object.freeze({
            kind: 'node',
            id: senderId,
            nodePath: senderNode?.item?.path || '',
            actorId: env.actor || '',
            actor: env.actor ? `${env.actor}@${senderId}` : undefined,
            actorLabel: env.actorLabel || undefined,
            roles: Object.freeze(Array.isArray(env.roles) ? env.roles : []),
        }),
    };
    return item[env.method]({ ...(env.params || {}), post: env.post, session }, env.post);
}

let _outboxTimer = null;
let _outboxBusy = false;

export function startNodeOutboxWorker({ intervalMs = 15_000 } = {}) {
    if (_outboxTimer) return _outboxTimer;
    _outboxTimer = setInterval(async () => {
        if (_outboxBusy) return;
        _outboxBusy = true;
        try {
            await processNodeOutbox();
        }
        catch { /* retry next tick */ }
        finally { _outboxBusy = false; }
    }, Math.max(5000, Number(intervalMs) || 15_000));
    _outboxTimer.unref?.();
    return _outboxTimer;
}

export const NODE_FEDERATION_METHODS = Object.freeze({
    node_relay_enqueue: {
        level: 'user',
        fn: async function (params = {}, post) {
            const p = params?.session?.principal;
            if (p?.kind !== 'node' && !params?.session?.uid)
                throw new Error('Доступ запрещён');
            const body = (post && typeof post === 'object' && !Buffer.isBuffer(post)) ? post : (params.post && typeof params.post === 'object' ? params.post : params);
            return mailboxEnqueue({
                toNode: body.toNode,
                fromNode: p?.id || body.fromNode || serverId,
                kind: body.kind || 'envelope',
                payload: body.payload,
                signature: body.signature || '',
                rootDir: this?.dir || '',
            });
        },
    },
    node_relay_pull: {
        level: 'user',
        fn: async function (params = {}, post) {
            const p = params?.session?.principal;
            if (p?.kind !== 'node')
                throw new Error('Доступ запрещён');
            const body = (post && typeof post === 'object' && !Buffer.isBuffer(post)) ? post : (params.post && typeof params.post === 'object' ? params.post : {});
            const ackIds = Array.isArray(body.ackIds) ? body.ackIds : (Array.isArray(params.ackIds) ? params.ackIds : []);
            const items = await mailboxPull({
                forNode: p.id,
                limit: params.limit || body.limit || 50,
                ackIds,
                rootDir: this?.dir || '',
            });
            return { ok: true, items };
        },
    },
    node_chat_deliver: {
        level: 'user',
        fn: async function (params = {}, post) {
            const p = params?.session?.principal;
            if (p?.kind !== 'node')
                throw new Error('Доступ запрещён');
            const body = (post && typeof post === 'object' && !Buffer.isBuffer(post)) ? post : (params.post && typeof params.post === 'object' ? params.post : params);
            const targetUid = String(body.toUid || '').trim();
            const text = String(body.text || '').trim();
            if (!targetUid || !text)
                throw new Error('Не указан получатель или текст сообщения');
            const { postRemoteNodeChatEvent } = await import('../../server/chat-threads.js');
            const saved = await postRemoteNodeChatEvent(targetUid, {
                fromNodeId: p.id,
                fromNodeLabel: body.fromNodeLabel || p.id,
                fromActor: p.actorId || body.fromUid || '',
                fromName: p.actorLabel || body.fromName || p.actor || p.id,
                text,
                meta: body.meta || {},
            });
            return { ok: true, message: saved };
        },
    },
    node_outbox_list: {
        level: 'admin',
        fn: async function (params = {}) {
            const items = await listNodeOutbox({
                status: params.status || '',
                limit: params.limit || 50,
                rootDir: this?.dir || '',
            });
            return { ok: true, items };
        },
    },
});
