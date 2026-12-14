/**
 * Серверный модуль службы поддержки и встроенного Remote Desktop в WORK (sources/modules/support/index.js).
 *
 * Связывает локальный WORK с узлом поддержки (ODANT или франчайзера) по федерации `/NODES` (`work-node/2`)
 * или HTTP API `work.odant.org`, хранит обращения в канонических `.task` личного кабинета пользователя
 * (с обобщённым атрибутом `channel: 'support'`) и индексе SQLite `support_tickets`, использует очередь
 * отложенной доставки (`node_outbox`) и NAT Relay Mailbox, и рассылает обновления по WebSocket (`support:update`).
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DEV_MODE } from '../../host/config.js';
import { getVersionStatus } from '../../host/auto-updater.js';
import { dataDb, tx } from '../../data/db.js';
import { serverId } from '../../host/server-id.js';
import { nodeFetch } from '../nodes/outbound.js';
import { findNode, listNodes, fetchCard, ensureNodeInRegistry } from '../nodes/registry.js';
import { selfOrigin } from '../nodes/identity.js';
import { enqueueNodeDelivery, mailboxPull, dispatchRelayEnvelope } from '../nodes/outbox.js';
import {
    DEFAULT_LICENSE_HUB_URL,
    loadOwnerTokenBinding,
    loadLocalLicense,
    getHardwareIdentity,
} from '../license/index.js';

import { rootSystemDir } from '../../host/system-dir.js';

const SUPPORT_STORE_FILE = 'support-tickets.json';

export const STATUS_LABELS = Object.freeze({
    queued: 'Ожидает отправки',
    open: 'Принято',
    in_progress: 'В работе',
    answered: 'Готово',
    closed: 'Закрыт',
});

function parseBody(params = {}) {
    if (params.post && typeof params.post === 'string') {
        try { return JSON.parse(params.post); }
        catch { return {}; }
    }
    if (params.post && typeof params.post === 'object')
        return params.post;
    return params;
}

function parseJsonSafe(raw, fallback) {
    try { return raw ? JSON.parse(raw) : fallback; }
    catch { return fallback; }
}

function resolveRootDir(storage) {
    return path.resolve(storage?.dir || globalThis.WORK?.real_dir || globalThis.WORK?.dir || process.cwd());
}

function resolveSystemDir(storage) {
    return rootSystemDir(resolveRootDir(storage));
}

function resolveRootFromSystemDir(systemDir) {
    const dir = path.resolve(systemDir || rootSystemDir(process.cwd()));
    // <root>/$server/#system → <root>
    const parent = path.dirname(dir);
    return path.basename(parent).startsWith('$') ? path.dirname(parent) : parent;
}

function sqlRowToStoreRecord(r) {
    const msgs = parseJsonSafe(r.messages, []);
    const aiSummary = parseJsonSafe(r.ai_summary, {});
    const techContext = parseJsonSafe(r.tech_context, {});
    const remote = parseJsonSafe(r.remote_state, {});
    const cached = {
        ticketId: r.ticket_id,
        status: r.status || 'open',
        userId: r.owner_uid || '',
        userName: r.owner_name || '',
        userEmail: r.owner_email || '',
        aiSummary: aiSummary && Object.keys(aiSummary).length ? aiSummary : undefined,
        techContext: techContext && Object.keys(techContext).length ? techContext : undefined,
        messages: Array.isArray(msgs) ? msgs : [],
        remote: remote && Object.keys(remote).length ? remote : undefined,
        createdAt: Number(r.created_at || 0),
        updatedAt: Number(r.updated_at || 0),
    };
    const lastReadByUid = {};
    if (r.owner_uid && Number(r.last_read_at || 0) > 0)
        lastReadByUid[r.owner_uid] = Number(r.last_read_at);
    return {
        ticketId: r.ticket_id,
        ticketAccessKey: r.access_key || '',
        targetNodeId: r.target_node_id || '',
        targetOrigin: r.target_origin || '',
        hubUrl: r.hub_url || '',
        createdByUid: r.owner_uid || '',
        createdByName: r.owner_name || '',
        createdByEmail: r.owner_email || '',
        createdAt: Number(r.created_at || 0),
        lastReadByUid,
        cached,
    };
}

/** Разовая миграция прежнего support-tickets.json в единый индекс SQLite + .task (после миграции файл удаляется). */
async function migrateJsonTicketsIfPresent(systemDir, rootDir) {
    const file = path.join(systemDir, SUPPORT_STORE_FILE);
    if (!fs.existsSync(file))
        return;
    try {
        const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
        const list = Array.isArray(raw?.tickets) ? raw.tickets : [];
        const db = await dataDb('', rootDir);
        for (const rec of list) {
            if (!rec?.ticketId) continue;
            const t = rec.cached || { ticketId: rec.ticketId, status: 'open', messages: [] };
            const ownerUid = String(rec.createdByUid || t.userId || '');
            const lastRead = Number(rec.lastReadByUid?.[ownerUid] || 0);
            const now = Date.now();
            db.prepare(`
                INSERT OR IGNORE INTO support_tickets (
                    ticket_id, owner_uid, owner_name, owner_email, target_node_id, target_origin,
                    hub_url, access_key, status, category, severity, ai_summary, tech_context,
                    messages, remote_state, unread_count, last_read_at, created_at, updated_at, synced_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `).run(
                rec.ticketId,
                ownerUid,
                String(rec.createdByName || t.userName || ''),
                String(rec.createdByEmail || t.userEmail || ''),
                String(rec.targetNodeId || ''),
                String(rec.targetOrigin || ''),
                String(rec.hubUrl || ''),
                String(rec.ticketAccessKey || ''),
                String(t.status || 'open'),
                String(t.aiSummary?.category || ''),
                String(t.aiSummary?.severity || ''),
                JSON.stringify(t.aiSummary || {}),
                JSON.stringify(t.techContext || {}),
                JSON.stringify(Array.isArray(t.messages) ? t.messages : []),
                JSON.stringify(t.remote || {}),
                0,
                lastRead,
                Number(rec.createdAt || t.createdAt || now),
                Number(t.updatedAt || now),
                now
            );
            syncSupportTicketTaskSync(rootDir, ownerUid, t);
        }
        fs.unlinkSync(file);
    }
    catch { /* ignore */ }
}

/**
 * Каноническая `.task`-запись обращения в личном кабинете пользователя с обобщённым полем `channel: 'support'`.
 * Использует формат `items` (`{ type, content }`), совместимый с `session.js`; корневой путь берётся из `WORK.DATA.users`.
 */
function syncSupportTicketTaskSync(rootDir, uid, ticket) {
    if (!uid || !ticket?.ticketId)
        return '';
    const cleanUid = String(uid).trim();
    if (!/^[A-Za-z0-9_-]{2,64}$/.test(cleanUid))
        return '';
    const usersRel = String(globalThis.WORK?.DATA?.users || '').replace(/^\/+/, '').trim();
    if (!usersRel)
        return '';
    try {
        const userDir = path.join(rootDir, usersRel, cleanUid);
        if (!fs.existsSync(userDir))
            return '';
        const metaEntry = fs.readdirSync(userDir, { withFileTypes: true }).find(e => e.isDirectory() && e.name.startsWith('$'));
        if (!metaEntry)
            return '';
        const createdMs = Number(ticket.createdAt || Date.now());
        const day = new Date(createdMs).toISOString().slice(0, 10);
        const taskDir = path.join(userDir, metaEntry.name, 'task', day);
        fs.mkdirSync(taskDir, { recursive: true });
        const fileName = `${createdMs}.${cleanUid}.task`;
        const fullPath = path.join(taskDir, fileName);
        const firstMsg = Array.isArray(ticket.messages) && ticket.messages[0]?.text ? String(ticket.messages[0].text) : '';
        const title = `Обращение ${ticket.ticketId}` + (firstMsg ? `: ${firstMsg.replace(/\s+/g, ' ').trim().slice(0, 72)}` : '');
        const taskBody = {
            type: 'task',
            version: 2,
            channel: 'support',
            ticketId: ticket.ticketId,
            name: title,
            prompt: firstMsg,
            owner: cleanUid,
            created: createdMs,
            updated: Number(ticket.updatedAt || Date.now()),
            status: String(ticket.status || 'open'),
            category: String(ticket.aiSummary?.category || ''),
            severity: String(ticket.aiSummary?.severity || ''),
            remote: ticket.remote || null,
            messages: Array.isArray(ticket.messages) ? ticket.messages : [],
            items: (Array.isArray(ticket.messages) ? ticket.messages : []).map(m => ({
                type: (m.from === 'support' || m.role === 'engineer' || m.isAi) ? 'assistant' : 'user',
                author: m.author || '',
                content: String(m.text || ''),
                time: Number(m.time || createdMs),
                attachments: Array.isArray(m.attachments) ? m.attachments : [],
            })),
        };
        const tmp = `${fullPath}.${process.pid}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify(taskBody, null, 2), 'utf8');
        fs.renameSync(tmp, fullPath);
        return fullPath;
    }
    catch {
        return '';
    }
}

async function readLocalTicketsStore(systemDir = rootSystemDir(process.cwd())) {
    const rootDir = resolveRootFromSystemDir(systemDir);
    await migrateJsonTicketsIfPresent(systemDir, rootDir);
    try {
        const db = await dataDb('', rootDir);
        const rows = db.prepare('SELECT * FROM support_tickets ORDER BY created_at DESC, updated_at DESC').all();
        return { tickets: rows.map(sqlRowToStoreRecord) };
    }
    catch {
        return { tickets: [] };
    }
}

function resolveHubUrl(systemDir = rootSystemDir(process.cwd()), override = '') {
    if (override)
        return String(override).replace(/\/+$/, '');
    if (process.env.WORK_SUPPORT_HUB_URL)
        return String(process.env.WORK_SUPPORT_HUB_URL).replace(/\/+$/, '');
    const binding = loadOwnerTokenBinding(systemDir);
    if (binding?.hubUrl)
        return String(binding.hubUrl).replace(/\/+$/, '');
    const lic = loadLocalLicense(undefined, { systemDir });
    if (lic?.hubUrl)
        return String(lic.hubUrl).replace(/\/+$/, '');
    return String(DEFAULT_LICENSE_HUB_URL).replace(/\/+$/, '');
}

async function resolveUserContext(storage, params = {}) {
    const uid = storage?.constructor?.resolveUid?.(params) || '';
    if (!uid)
        throw new Error('Требуется вход в систему WORK');
    const roles = typeof storage?.roles === 'function'
        ? await storage.roles(params).catch(() => [])
        : [];
    const isBoss = Boolean(DEV_MODE || roles.includes('BOSS'));

    let userName = uid;
    let userEmail = '';
    try {
        const uItem = await globalThis.WORK?.get_item?.(`/USERS/${uid}`).catch(() => null);
        if (uItem) {
            await uItem.init?.catch?.(() => {});
            userName = uItem.DATA?.label || uItem.label || uid;
            userEmail = uItem.DATA?.email || '';
        }
    }
    catch { /* ignore */ }
    return { uid, isBoss, userName: String(userName || uid), userEmail: String(userEmail || '') };
}

function saveLocalTicketMedia(systemDir, ticketId, attachments = []) {
    if (!Array.isArray(attachments) || !attachments.length)
        return [];
    const safeTicket = String(ticketId || '').replace(/[^a-zA-Z0-9_-]/g, '_');
    const dir = path.join(systemDir, 'support-media', safeTicket);
    fs.mkdirSync(dir, { recursive: true });
    const out = [];
    for (const att of attachments.slice(0, 8)) {
        if (!att) continue;
        if (att.id && !att.dataBase64 && !att.dataUrl) {
            out.push(att);
            continue;
        }
        const raw = String(att.dataBase64 || att.dataUrl || '');
        if (!raw) continue;
        let mime = String(att.mime || 'application/octet-stream');
        let b64 = raw;
        const m = /^data:([^;,]+);base64,(.+)$/s.exec(raw);
        if (m) {
            mime = m[1] || mime;
            b64 = m[2];
        }
        const buf = Buffer.from(b64, 'base64');
        if (!buf.length || buf.length > 25 * 1024 * 1024)
            continue;
        const ext = mime.includes('png') ? 'png'
            : (mime.includes('jpeg') || mime.includes('jpg')) ? 'jpg'
            : mime.includes('webm') ? 'webm'
            : mime.includes('mp4') ? 'mp4'
            : 'bin';
        const fileId = att.id ? path.basename(String(att.id)) : `loc_${Date.now()}_${crypto.randomBytes(4).toString('hex')}.${ext}`;
        fs.writeFileSync(path.join(dir, fileId), buf);
        out.push({
            id: fileId,
            name: String(att.name || fileId).slice(0, 140),
            mime,
            kind: mime.startsWith('video/') ? 'video' : (mime.startsWith('image/') ? 'image' : 'file'),
            size: buf.length,
        });
    }
    return out;
}

function readLocalTicketMedia(systemDir, ticketId, fileId) {
    const safeTicket = String(ticketId || '').replace(/[^a-zA-Z0-9_-]/g, '_');
    const safeFile = path.basename(String(fileId || '').trim());
    if (!safeTicket || !safeFile)
        return null;
    const full = path.join(systemDir, 'support-media', safeTicket, safeFile);
    if (!fs.existsSync(full))
        return null;
    const ext = path.extname(safeFile).toLowerCase();
    const mime = ext === '.png' ? 'image/png'
        : (ext === '.jpg' || ext === '.jpeg') ? 'image/jpeg'
        : ext === '.webm' ? 'video/webm'
        : ext === '.mp4' ? 'video/mp4'
        : 'application/octet-stream';
    const buf = fs.readFileSync(full);
    return {
        ok: true,
        mime,
        dataUrl: `data:${mime};base64,${buf.toString('base64')}`,
    };
}

async function upsertSupportTicketSql(rootDir, {
    ticket,
    ownerUid = '',
    ownerName = '',
    ownerEmail = '',
    targetNodeId = '',
    targetOrigin = '',
    hubUrl = '',
    accessKey = '',
    lastReadAt = 0,
    unreadCount = 0,
} = {}) {
    if (!ticket?.ticketId) return;
    const db = await dataDb('', rootDir).catch(() => null);
    if (!db) return;
    const now = Date.now();
    const existing = db.prepare('SELECT * FROM support_tickets WHERE ticket_id = ?').get(ticket.ticketId);
    const msgs = Array.isArray(ticket.messages) ? ticket.messages : parseJsonSafe(existing?.messages, []);
    const effOwnerUid = ownerUid || existing?.owner_uid || ticket.userId || '';
    const effLastRead = Math.max(Number(lastReadAt || 0), Number(existing?.last_read_at || 0));
    const computedUnread = unreadCount || msgs.filter(m =>
        (m.from === 'support' || m.role === 'engineer' || m.isAi) && Number(m.time || 0) > effLastRead
    ).length;

    db.prepare(`
        INSERT OR REPLACE INTO support_tickets (
            ticket_id, owner_uid, owner_name, owner_email, target_node_id, target_origin,
            hub_url, access_key, status, category, severity, ai_summary, tech_context,
            messages, remote_state, unread_count, last_read_at, created_at, updated_at, synced_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
        ticket.ticketId,
        effOwnerUid,
        String(ownerName || existing?.owner_name || ticket.userName || ''),
        String(ownerEmail || existing?.owner_email || ticket.userEmail || ''),
        String(targetNodeId || existing?.target_node_id || ''),
        String(targetOrigin || existing?.target_origin || ''),
        String(hubUrl || existing?.hub_url || ''),
        String(accessKey || existing?.access_key || ''),
        String(ticket.status || existing?.status || 'open'),
        String(ticket.aiSummary?.category || existing?.category || ''),
        String(ticket.aiSummary?.severity || existing?.severity || ''),
        JSON.stringify(ticket.aiSummary || parseJsonSafe(existing?.ai_summary, {})),
        JSON.stringify(ticket.techContext || parseJsonSafe(existing?.tech_context, {})),
        JSON.stringify(msgs),
        JSON.stringify(ticket.remote || {}),
        computedUnread,
        effLastRead,
        Number(ticket.createdAt || existing?.created_at || now),
        Number(ticket.updatedAt || now),
        now
    );
    syncSupportTicketTaskSync(rootDir, effOwnerUid, ticket);
}

/**
 * Разослать обновление тикета поддержки в открытые браузерные вкладки по WebSocket (`support:update`).
 * Спец-тред `dm:$support|` больше не используется (общение ведётся через штатный вид `form/support`).
 */
async function emitSupportChatUpdate(uid, {
    ticketId = '',
    status = 'open',
} = {}) {
    if (!uid) return;
    try {
        const { broadcastChatEvent } = await import('../../host/websocket.js');
        broadcastChatEvent([uid], {
            type: 'support:update',
            ticketId,
            status,
            statusLabel: STATUS_LABELS[status] || status,
        });
    }
    catch { /* ignore */ }
}

/**
 * Определить и автоматически подключить в `/NODES` узел поддержки WORK (франчайзера или головной узел ODANT).
 */
export async function resolveAndEnsureSupportNode(storage, { fetchImpl = globalThis.fetch, forceRefresh = false } = {}) {
    const systemDir = resolveSystemDir(storage);
    // 1. Явный узел поддержки из env (наивысший приоритет, удобно для стендов и тестов)
    const envUrl = String(process.env.WORK_SUPPORT_NODE_URL || '').trim();
    const envId = String(process.env.WORK_SUPPORT_NODE_ID || '').trim().toUpperCase();
    if (envUrl) {
        try {
            let card = null;
            if (envId && !forceRefresh) {
                const existing = await findNode(envId).catch(() => null);
                if (existing?.status === 'active')
                    return existing;
            }
            card = await fetchCard(envUrl, { trusted: true });
            const node = await ensureNodeInRegistry(card, {
                label: card.label || 'Служба поддержки ODANT-WORK',
                supportRole: 'central',
            });
            return node;
        }
        catch { /* fallback to /NODES or hub */ }
    }

    // 2. Если узел поддержки уже добавлен в /NODES (и не просят принудительно обновить)
    if (!forceRefresh) {
        const nodes = await listNodes().catch(() => []);
        const existingSupport = nodes.find(n => n.status === 'active' && n.item?.DATA?.supportRole);
        if (existingSupport)
            return existingSupport;
    }

    // 3. Спросить каталог work.odant.org (`/api/support/resolve-node`) — он вернёт либо узел франчайзера, либо ODANT
    if (process.env.WORK_SUPPORT_HUB_URL && !process.env.WORK_SUPPORT_NODE_URL) {
        // В явном режиме HTTP-хаба (например, тест с мок-хабом без WORK-узла) не навязываем внешний хост
        return null;
    }
    const hubUrl = resolveHubUrl(systemDir);
    const binding = loadOwnerTokenBinding(systemDir);
    const lic = loadLocalLicense(undefined, { systemDir });
    try {
        const res = await fetchImpl(`${hubUrl}/api/support/resolve-node`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                ownerToken: binding?.token || '',
                licenseId: lic?.unlicensed ? '' : (lic?.licenseId || ''),
                serverId,
            }),
            signal: AbortSignal.timeout(4000),
        });
        if (!res.ok) return null;
        const data = await res.json().catch(() => ({}));
        const sn = data?.supportNode;
        if (!sn?.origin) return null;

        let card = sn;
        if (!sn.publicKey || !sn.id) {
            card = await fetchCard(sn.origin, { trusted: true });
        }
        return await ensureNodeInRegistry(card, {
            label: sn.label || card.label || (sn.isFranchiser ? 'Поддержка партнёра ODANT-WORK' : 'Служба поддержки ODANT-WORK'),
            supportRole: sn.isFranchiser ? 'franchiser' : 'central',
            supportPath: sn.supportPath || card.supportPath || '',
        });
    }
    catch {
        return null;
    }
}

const _remoteSupportPathCache = new Map();

async function resolveRemoteSupportPath(node) {
    const explicit = String(node?.supportPath || '').trim();
    if (explicit)
        return explicit;
    const key = String(node?.host_id || node?.origin || '').trim();
    if (key && _remoteSupportPathCache.has(key))
        return _remoteSupportPathCache.get(key);
    if (node?.origin) {
        try {
            const card = await fetchCard(node.origin, { trusted: true });
            const found = String(card?.supportPath || '').trim();
            if (found) {
                if (key) _remoteSupportPathCache.set(key, found);
                await ensureNodeInRegistry(card, { supportPath: found }).catch(() => {});
                return found;
            }
        }
        catch { /* ignore */ }
    }
    return '/';
}

export async function createSupportTicketFromWork(storage, params = {}, { fetchImpl = globalThis.fetch } = {}) {
    const { uid, userName, userEmail } = await resolveUserContext(storage, params);
    const body = parseBody(params);
    const text = String(body.text || '').trim();
    const attachments = Array.isArray(body.attachments) ? body.attachments : [];
    const keyframes = Array.isArray(body.keyframes) ? body.keyframes : [];
    if (!text && !attachments.length)
        throw new Error('Опишите проблему или приложите скриншот / видео');

    const rootDir = resolveRootDir(storage);
    const systemDir = rootSystemDir(rootDir);
    const hubUrl = resolveHubUrl(systemDir, body.hubUrl);
    const binding = loadOwnerTokenBinding(systemDir);
    const lic = loadLocalLicense(undefined, { systemDir });
    const hw = getHardwareIdentity();
    const ver = getVersionStatus({ rootDir });

    const techContext = body.includeTech !== false
        ? {
            ...(body.techContext && typeof body.techContext === 'object' ? body.techContext : {}),
            version: ver.runningVersion,
            diskVersion: ver.diskVersion,
            serverId: hw.serverId,
            hwid: hw.hwid,
        }
        : null;

    const payload = {
        ownerToken: binding?.token || '',
        licenseId: lic?.unlicensed ? '' : (lic?.licenseId || ''),
        serverId: hw.serverId,
        clientNodeId: serverId,
        clientOrigin: selfOrigin(),
        serverName: storage?.DATA?.label || storage?.label || 'WORK',
        customerName: lic?.customer?.name || binding?.email || storage?.DATA?.label || 'Сервер WORK',
        userId: uid,
        userName: body.userName || userName,
        userEmail: body.userEmail || userEmail || binding?.email || '',
        text: text || 'Скриншот / запись проблемы без текстового описания',
        techContext,
        attachments,
        keyframes,
    };

    // Пробуем федеративный узел поддержки в /NODES (если настроен или разрешён)
    const supportNode = body.hubUrl ? null : await resolveAndEnsureSupportNode(storage, { fetchImpl }).catch(() => null);
    let ticket = null;
    let accessKey = '';
    let queuedOffline = false;

    if (supportNode && supportNode.status === 'active' && supportNode.origin) {
        const targetPath = await resolveRemoteSupportPath(supportNode);
        try {
            const res = await nodeFetch(
                { host_id: supportNode.host_id, origin: supportNode.origin },
                {
                    path: targetPath,
                    method: 'support_desk_ingest',
                    post: payload,
                    actor: uid,
                    actorLabel: payload.userName,
                    enroll: true,
                    timeoutMs: 20_000,
                }
            );
            if (res?.ticket)
                ticket = res.ticket;
        }
        catch {
            // Сеть/узел временно недоступен — ставим в Outbox-очередь, чтобы не потерять обращение!
            const localId = 'TCK-Q-' + crypto.randomBytes(3).toString('hex').toUpperCase();
            const now = Date.now();
            const localAtts = saveLocalTicketMedia(systemDir, localId, attachments);
            ticket = {
                ticketId: localId,
                status: 'queued',
                tierName: lic?.support?.tierName || 'Поддержка WORK',
                customerName: payload.customerName,
                userId: uid,
                userName: payload.userName,
                userEmail: payload.userEmail,
                techContext,
                attachments: localAtts,
                createdAt: now,
                updatedAt: now,
                messages: [{
                    from: 'client',
                    author: payload.userName,
                    userId: uid,
                    text: payload.text,
                    attachments: localAtts,
                    time: now,
                }],
            };
            await enqueueNodeDelivery({
                targetId: supportNode.host_id,
                targetOrigin: supportNode.origin,
                targetPath,
                method: 'support_desk_ingest',
                body: { ...payload, ticketId: localId },
                actor: uid,
                actorLabel: payload.userName,
                meta: { enroll: true, ticketId: localId, ownerUid: uid },
                rootDir,
            });
            queuedOffline = true;
        }
    }
    else {
        // Режим HTTP-хаба work.odant.org
        const res = await fetchImpl(`${hubUrl}/api/support/tickets`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
            signal: AbortSignal.timeout(15000),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.ticket)
            throw new Error(data.error || `Сервер поддержки ответил HTTP ${res.status}`);
        ticket = data.ticket;
        accessKey = String(ticket.ticketAccessKey || '');
    }

    const sanitized = { ...ticket };
    delete sanitized.ticketAccessKey;
    const now = Date.now();

    // Сохраняем локальную копию вложений для быстрого офлайн-доступа в кабинете пользователя
    saveLocalTicketMedia(systemDir, sanitized.ticketId, attachments);

    await upsertSupportTicketSql(rootDir, {
        ticket: sanitized,
        ownerUid: uid,
        ownerName: payload.userName,
        ownerEmail: payload.userEmail,
        targetNodeId: supportNode?.host_id || '',
        targetOrigin: supportNode?.origin || '',
        hubUrl,
        accessKey,
        lastReadAt: now,
    });

    const stLabel = STATUS_LABELS[sanitized.status] || 'Принято';
    await emitSupportChatUpdate(uid, {
        ticketId: sanitized.ticketId,
        status: sanitized.status,
        author: 'Служба поддержки ODANT-WORK',
        text: `Обращение ${sanitized.ticketId} (${stLabel}):\n${payload.text}`,
        eventKind: 'created',
        aiSummary: sanitized.aiSummary,
    });

    return {
        ok: true,
        queued: queuedOffline,
        ticket: { ...sanitized, unreadCount: 0, own: true },
    };
}

const _bgSyncPromises = new Map();
const _bgSyncLastAt = new Map();

async function syncSupportHubs(systemDir, byHub, fetchImpl, timeoutMs = 4000) {
    let syncError = '';
    const syncedById = new Map();
    await Promise.allSettled([...byHub.entries()].map(async ([hubUrl, recs]) => {
        try {
            const res = await fetchImpl(`${hubUrl}/api/support/tickets/sync`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    tickets: recs.map(r => ({ ticketId: r.ticketId, ticketAccessKey: r.ticketAccessKey })),
                }),
                signal: AbortSignal.timeout(timeoutMs),
            });
            const data = await res.json().catch(() => ({}));
            if (res.ok && Array.isArray(data.tickets)) {
                for (const t of data.tickets) {
                    if (t?.ticketId) syncedById.set(t.ticketId, t);
                }
            }
            else if (!res.ok) {
                syncError = data.error || `HTTP ${res.status}`;
            }
        }
        catch (err) {
            syncError = String(err?.message || err);
        }
    }));
    if (syncedById.size) {
        await applySyncedTicketsToLocal(resolveRootFromSystemDir(systemDir), systemDir, syncedById);
    }
    return { syncedById, syncError };
}

async function applySyncedTicketsToLocal(rootDir, systemDir, syncedById) {
    if (!syncedById.size) return;
    const latestStore = await readLocalTicketsStore(systemDir);
    const chatEvents = [];

    for (const rec of latestStore.tickets) {
        const fresh = rec?.ticketId ? syncedById.get(rec.ticketId) : null;
        if (!fresh) continue;

        const prev = rec.cached || {};
        const prevMsgs = Array.isArray(prev.messages) ? prev.messages : [];
        const freshMsgs = Array.isArray(fresh.messages) ? fresh.messages : [];
        const uid = rec.createdByUid;

        if (prev.status && fresh.status && prev.status !== fresh.status) {
            chatEvents.push({
                uid,
                ticketId: fresh.ticketId,
                status: fresh.status,
                author: fresh.assignedSupportName || 'Служба поддержки ODANT-WORK',
                text: `Статус обращения ${fresh.ticketId} изменён: ${STATUS_LABELS[fresh.status] || fresh.status}`,
                eventKind: 'status',
                aiSummary: fresh.aiSummary,
                remote: fresh.remote,
            });
        }

        if (freshMsgs.length > prevMsgs.length) {
            const added = freshMsgs.slice(prevMsgs.length);
            for (const m of added) {
                if (m.from === 'support' || m.role === 'engineer' || m.isAi) {
                    chatEvents.push({
                        uid,
                        ticketId: fresh.ticketId,
                        status: fresh.status,
                        author: m.author || 'Служба поддержки ODANT-WORK',
                        text: `[${fresh.ticketId} · ${STATUS_LABELS[fresh.status] || fresh.status}] ${m.author || 'Поддержка'}:\n${m.text}`,
                        eventKind: m.isAi ? 'ai_reply' : 'reply',
                        aiSummary: fresh.aiSummary,
                        remote: fresh.remote,
                    });
                }
            }
        }

        rec.cached = fresh;
        await upsertSupportTicketSql(rootDir, {
            ticket: fresh,
            ownerUid: uid,
            ownerName: rec.createdByName,
            ownerEmail: rec.createdByEmail,
            targetNodeId: rec.targetNodeId,
            targetOrigin: rec.targetOrigin,
            hubUrl: rec.hubUrl,
            accessKey: rec.ticketAccessKey,
            lastReadAt: Number(rec.lastReadByUid?.[uid] || 0),
        });
    }

    for (const ev of chatEvents)
        await emitSupportChatUpdate(ev.uid, ev);
}

/**
 * Синхронизировать открытые тикеты с федеративным узлом поддержки `/NODES` и NAT Relay Mailbox.
 */
export async function syncSupportUpdatesFromNodes(storage, { timeoutMs = 4000 } = {}) {
    const rootDir = resolveRootDir(storage);
    const systemDir = rootSystemDir(rootDir);
    const store = await readLocalTicketsStore(systemDir);
    const nodeRecs = store.tickets.filter(r => r && r.targetNodeId);
    if (!nodeRecs.length)
        return { ok: true, updated: 0 };

    const byNode = new Map();
    for (const rec of nodeRecs) {
        const nid = String(rec.targetNodeId).toUpperCase();
        if (!byNode.has(nid)) byNode.set(nid, []);
        byNode.get(nid).push(rec);
    }

    const syncedById = new Map();
    for (const [nid, recs] of byNode.entries()) {
        const node = await findNode(nid).catch(() => null);
        const origin = node?.origin || recs[0]?.targetOrigin || '';
        if (!origin) continue;

        // 1. Забираем конверты из NAT Relay Mailbox (если у нас нет белого IP)
        try {
            const pulled = await nodeFetch(
                { host_id: nid, origin },
                { path: '/', method: 'node_relay_pull', params: { limit: 30 }, enroll: true, timeoutMs }
            );
            const items = Array.isArray(pulled?.items) ? pulled.items : [];
            const ackIds = [];
            for (const item of items) {
                if (item.kind === 'support_ticket_update' && item.payload?.post?.ticket) {
                    const t = item.payload.post.ticket;
                    if (t?.ticketId) syncedById.set(t.ticketId, t);
                    ackIds.push(item.id);
                }
                else if (item.kind === 'rpc_envelope') {
                    await dispatchRelayEnvelope(item.payload, { signature: item.signature, fromNode: item.fromNode }).catch(() => {});
                    ackIds.push(item.id);
                }
            }
            if (ackIds.length) {
                await nodeFetch(
                    { host_id: nid, origin },
                    { path: '/', method: 'node_relay_pull', post: { ackIds }, enroll: true, timeoutMs }
                ).catch(() => {});
            }
        }
        catch { /* relay optional */ }

        // 2. Дельта-выборка тикетов с узла поддержки по work-node/2
        try {
            const minUpdated = recs.reduce((m, r) => Math.min(m, Number(r.cached?.updatedAt || r.createdAt || 0)), Date.now());
            const targetPath = await resolveRemoteSupportPath({ host_id: nid, origin });
            const delta = await nodeFetch(
                { host_id: nid, origin },
                {
                    path: targetPath,
                    method: 'support_desk_delta',
                    params: { clientNodeId: serverId, since: Math.max(0, minUpdated - 5000) },
                    enroll: true,
                    timeoutMs,
                }
            );
            for (const t of delta?.tickets || []) {
                if (t?.ticketId) syncedById.set(t.ticketId, t);
            }
        }
        catch { /* ignore transient error */ }
    }

    if (syncedById.size)
        await applySyncedTicketsToLocal(rootDir, systemDir, syncedById);
    return { ok: true, updated: syncedById.size };
}

function triggerBackgroundSupportSync(storage, systemDir, byHub, fetchImpl) {
    const key = systemDir;
    const now = Date.now();
    if (_bgSyncPromises.has(key) || now - (_bgSyncLastAt.get(key) || 0) < 15_000)
        return;
    _bgSyncLastAt.set(key, now);
    const p = Promise.allSettled([
        byHub.size ? syncSupportHubs(systemDir, byHub, fetchImpl, 4000) : Promise.resolve(),
        syncSupportUpdatesFromNodes(storage, { timeoutMs: 4000 }),
    ])
        .catch(() => ({}))
        .finally(() => { _bgSyncPromises.delete(key); });
    _bgSyncPromises.set(key, p);
}

export async function listSupportTicketsForWork(storage, params = {}, { fetchImpl = globalThis.fetch } = {}) {
    const { uid, isBoss } = await resolveUserContext(storage, params);
    const rootDir = resolveRootDir(storage);
    const systemDir = rootSystemDir(rootDir);
    const defaultHubUrl = resolveHubUrl(systemDir);
    const store = await readLocalTicketsStore(systemDir);

    const visibleRecs = store.tickets.filter(rec => rec && (isBoss || rec.createdByUid === uid));
    if (!visibleRecs.length) {
        return { ok: true, tickets: [], unreadTotal: 0, remoteRequests: 0, isBoss, hubUrl: defaultHubUrl };
    }

    const byHub = new Map();
    for (const rec of visibleRecs) {
        if (rec.targetNodeId) continue;
        const u = String(rec.hubUrl || defaultHubUrl).replace(/\/+$/, '');
        if (!byHub.has(u)) byHub.set(u, []);
        byHub.get(u).push(rec);
    }

    const bgMode = params?.sync === 'background' || params?.cached === true || params?.cached === '1';
    let syncError = '';
    let syncedById = new Map();
    if (bgMode) {
        triggerBackgroundSupportSync(storage, systemDir, byHub, fetchImpl);
    }
    else {
        const [hubRes] = await Promise.all([
            byHub.size ? syncSupportHubs(systemDir, byHub, fetchImpl, 4000) : Promise.resolve({ syncedById: new Map(), syncError: '' }),
            syncSupportUpdatesFromNodes(storage, { timeoutMs: 4000 }).catch(() => ({})),
        ]);
        syncedById = hubRes.syncedById || new Map();
        syncError = hubRes.syncError || '';
    }

    const refreshedStore = await readLocalTicketsStore(systemDir);
    const refreshedVisible = refreshedStore.tickets.filter(rec => rec && (isBoss || rec.createdByUid === uid));
    let unreadTotal = 0;
    let remoteRequests = 0;
    const tickets = [];

    for (const rec of refreshedVisible) {
        const fresh = syncedById.get(rec.ticketId);
        const t = fresh || rec.cached || { ticketId: rec.ticketId, status: 'open', messages: [] };
        const lastRead = Number(rec.lastReadByUid?.[uid] || 0);
        const unreadCount = (t.messages || []).filter(m =>
            (m.from === 'support' || m.role === 'engineer' || m.isAi) && Number(m.time || 0) > lastRead
        ).length;
        unreadTotal += unreadCount;
        if (t.remote?.state === 'requested')
            remoteRequests++;
        tickets.push({
            ...t,
            unreadCount,
            own: rec.createdByUid === uid,
            createdByUid: rec.createdByUid,
            createdByName: rec.createdByName || t.userName || rec.createdByUid,
        });
    }

    tickets.sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0));
    return {
        ok: true,
        tickets,
        unreadTotal,
        remoteRequests,
        isBoss,
        hubUrl: defaultHubUrl,
        ...(syncError ? { syncError } : {}),
    };
}

async function findAuthorizedRecord(systemDir, ticketId, uid, isBoss) {
    const store = await readLocalTicketsStore(systemDir);
    const rec = store.tickets.find(r => r?.ticketId === ticketId);
    if (!rec)
        throw new Error('Обращение не найдено на этом сервере');
    if (!isBoss && rec.createdByUid !== uid)
        throw new Error('Нет доступа к чужому обращению');
    return { store, rec };
}

export async function replySupportTicketFromWork(storage, params = {}, { fetchImpl = globalThis.fetch } = {}) {
    const { uid, isBoss, userName } = await resolveUserContext(storage, params);
    const body = parseBody(params);
    const ticketId = String(body.ticketId || params.ticketId || '').trim();
    const text = String(body.text || '').trim();
    const attachments = Array.isArray(body.attachments) ? body.attachments : [];
    if (!ticketId)
        throw new Error('Не указан номер обращения');
    if (!text && !attachments.length)
        throw new Error('Введите сообщение или приложите файл');

    const rootDir = resolveRootDir(storage);
    const systemDir = rootSystemDir(rootDir);
    const { store, rec } = await findAuthorizedRecord(systemDir, ticketId, uid, isBoss);
    const now = Date.now();
    let updatedTicket = null;

    if (rec.targetNodeId) {
        const node = await findNode(rec.targetNodeId).catch(() => null);
        const origin = node?.origin || rec.targetOrigin || '';
        const targetPath = await resolveRemoteSupportPath({ host_id: rec.targetNodeId, origin });
        const postBody = {
            ticketId,
            from: 'client',
            author: userName,
            userId: uid,
            text,
            attachments,
        };
        try {
            const res = await nodeFetch(
                { host_id: rec.targetNodeId, origin },
                {
                    path: targetPath,
                    method: 'support_desk_reply',
                    post: postBody,
                    actor: uid,
                    actorLabel: userName,
                    enroll: true,
                    timeoutMs: 15_000,
                }
            );
            updatedTicket = res?.ticket || null;
        }
        catch {
            await enqueueNodeDelivery({
                targetId: rec.targetNodeId,
                targetOrigin: origin,
                targetPath,
                method: 'support_desk_reply',
                body: postBody,
                actor: uid,
                actorLabel: userName,
                meta: { enroll: true, ticketId, ownerUid: uid },
                rootDir,
            });
            const cur = rec.cached || { ticketId, status: 'open', messages: [] };
            cur.messages = [...(cur.messages || []), { from: 'client', author: userName, userId: uid, text, queued: true, time: now }];
            cur.updatedAt = now;
            updatedTicket = cur;
        }
    }
    else {
        const hubUrl = resolveHubUrl(systemDir, rec.hubUrl);
        const res = await fetchImpl(`${hubUrl}/api/support/tickets/${encodeURIComponent(ticketId)}/message`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                ticketAccessKey: rec.ticketAccessKey,
                author: userName,
                userId: uid,
                text,
                attachments,
            }),
            signal: AbortSignal.timeout(15000),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.ticket)
            throw new Error(data.error || `Ошибка отправки сообщения (HTTP ${res.status})`);
        updatedTicket = data.ticket;
    }

    rec.cached = updatedTicket;
    rec.lastReadByUid ??= {};
    rec.lastReadByUid[uid] = now;
    await upsertSupportTicketSql(rootDir, {
        ticket: updatedTicket,
        ownerUid: rec.createdByUid,
        ownerName: rec.createdByName,
        ownerEmail: rec.createdByEmail,
        targetNodeId: rec.targetNodeId,
        targetOrigin: rec.targetOrigin,
        hubUrl: rec.hubUrl,
        accessKey: rec.ticketAccessKey,
        lastReadAt: now,
    });

    if (body.fromChat !== true) {
        await emitSupportChatUpdate(rec.createdByUid || uid, {
            ticketId,
            status: updatedTicket.status,
            author: userName,
            text: `[${ticketId}] ${userName}:\n${text}`,
            eventKind: 'client_reply',
        });
    }

    return { ok: true, ticket: { ...updatedTicket, unreadCount: 0, own: rec.createdByUid === uid } };
}

export async function markSupportTicketRead(storage, params = {}) {
    const { uid, isBoss } = await resolveUserContext(storage, params);
    const body = parseBody(params);
    const ticketId = String(body.ticketId || params.ticketId || '').trim();
    const rootDir = resolveRootDir(storage);
    const systemDir = rootSystemDir(rootDir);
    await migrateJsonTicketsIfPresent(systemDir, rootDir);
    const now = Date.now();

    const db = await dataDb('', rootDir).catch(() => null);
    if (db) {
        if (ticketId)
            db.prepare('UPDATE support_tickets SET unread_count = 0, last_read_at = ? WHERE ticket_id = ?').run(now, ticketId);
        else if (isBoss)
            db.prepare('UPDATE support_tickets SET unread_count = 0, last_read_at = ?').run(now);
        else
            db.prepare('UPDATE support_tickets SET unread_count = 0, last_read_at = ? WHERE owner_uid = ?').run(now, uid);
    }
    return { ok: true };
}

export async function fetchSupportMediaFromWork(storage, params = {}, { fetchImpl = globalThis.fetch } = {}) {
    const { uid, isBoss } = await resolveUserContext(storage, params);
    const ticketId = String(params.ticketId || '').trim();
    const file = path.basename(String(params.file || '').trim());
    if (!ticketId || !file)
        throw new Error('Не указаны параметры медиафайла');
    const systemDir = resolveSystemDir(storage);
    const { rec } = await findAuthorizedRecord(systemDir, ticketId, uid, isBoss);

    // 1. Локальный кэш
    const local = readLocalTicketMedia(systemDir, ticketId, file);
    if (local) return local;

    // 2. Узел поддержки в /NODES
    if (rec.targetNodeId) {
        const node = await findNode(rec.targetNodeId).catch(() => null);
        const origin = node?.origin || rec.targetOrigin || '';
        if (origin) {
            const targetPath = await resolveRemoteSupportPath({ host_id: rec.targetNodeId, origin });
            return nodeFetch(
                { host_id: rec.targetNodeId, origin },
                { path: targetPath, method: 'support_desk_media', params: { ticketId, file }, enroll: true, timeoutMs: 15_000 }
            );
        }
    }

    // 3. HTTP-хаб work.odant.org
    const hubUrl = resolveHubUrl(systemDir, rec.hubUrl);
    const url = `${hubUrl}/api/support/media/${encodeURIComponent(ticketId)}/${encodeURIComponent(file)}?key=${encodeURIComponent(rec.ticketAccessKey)}`;
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(15000) });
    if (!res.ok)
        throw new Error(`Не удалось загрузить вложение (HTTP ${res.status})`);
    const mime = res.headers.get('content-type') || 'application/octet-stream';
    const buf = Buffer.from(await res.arrayBuffer());
    return {
        ok: true,
        mime,
        dataUrl: `data:${mime};base64,${buf.toString('base64')}`,
    };
}

export async function relaySupportRemoteFromWork(storage, params = {}, { fetchImpl = globalThis.fetch } = {}) {
    const { uid, isBoss, userName } = await resolveUserContext(storage, params);
    const body = parseBody(params);
    const ticketId = String(body.ticketId || params.ticketId || '').trim();
    if (!ticketId)
        throw new Error('Не указан номер обращения');
    const systemDir = resolveSystemDir(storage);
    const { rec } = await findAuthorizedRecord(systemDir, ticketId, uid, isBoss);

    if (rec.targetNodeId) {
        const node = await findNode(rec.targetNodeId).catch(() => null);
        const origin = node?.origin || rec.targetOrigin || '';
        if (origin) {
            const targetPath = await resolveRemoteSupportPath({ host_id: rec.targetNodeId, origin });
            return nodeFetch(
                { host_id: rec.targetNodeId, origin },
                {
                    path: targetPath,
                    method: 'support_desk_remote',
                    post: { ...body, ticketId, side: 'client' },
                    actor: uid,
                    actorLabel: userName,
                    enroll: true,
                    timeoutMs: 15_000,
                }
            );
        }
    }

    const hubUrl = resolveHubUrl(systemDir, rec.hubUrl);
    const payload = { ...body, ticketAccessKey: rec.ticketAccessKey };
    delete payload.ticketId;

    const res = await fetchImpl(`${hubUrl}/api/support/remote/${encodeURIComponent(ticketId)}/client`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(15000),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok)
        throw new Error(data.error || `Ошибка сигналинга Remote Desktop (HTTP ${res.status})`);
    return data;
}

/**
 * Принять прямой push обновления тикета от узла поддержки по work-node/2.
 */
export async function receiveSupportNodePush(storage, params = {}, post) {
    if (!DEV_MODE && params?.session?.principal?.kind !== 'node' && !params?.session?.uid)
        throw new Error('Доступ запрещён');
    const body = (post && typeof post === 'object' && !Buffer.isBuffer(post)) ? post : parseBody(params);
    const ticket = body.ticket;
    if (!ticket?.ticketId)
        throw new Error('Не передан тикет');
    const rootDir = resolveRootDir(storage);
    const systemDir = rootSystemDir(rootDir);
    const map = new Map([[ticket.ticketId, ticket]]);
    await applySyncedTicketsToLocal(rootDir, systemDir, map);
    return { ok: true, ticketId: ticket.ticketId };
}

/**
 * Аналитика обращений для личного кабинета пользователя (или всей организации для BOSS).
 */
export async function getSupportAnalytics(storage, params = {}) {
    const { uid, isBoss } = await resolveUserContext(storage, params);
    const rootDir = resolveRootDir(storage);
    const systemDir = rootSystemDir(rootDir);
    const scopeAll = isBoss && params.scope === 'all';
    const statusFilter = String(params.status || '').trim();
    const categoryFilter = String(params.category || '').trim();
    const q = String(params.q || params.query || '').trim().toLowerCase();

    const listRes = await listSupportTicketsForWork(storage, { ...params, sync: 'background' });
    const raw = (listRes.tickets || []).filter(t => scopeAll || t.own || t.createdByUid === uid);

    const byStatus = { queued: 0, open: 0, in_progress: 0, answered: 0, closed: 0 };
    const byCategory = {};
    let totalReactionMs = 0;
    let reactionCount = 0;

    for (const t of raw) {
        const st = t.status || 'open';
        byStatus[st] = (byStatus[st] || 0) + 1;
        const cat = t.aiSummary?.category || 'Без категории';
        byCategory[cat] = (byCategory[cat] || 0) + 1;
        if (t.firstReplyAt && t.createdAt) {
            totalReactionMs += Math.max(0, t.firstReplyAt - t.createdAt);
            reactionCount++;
        }
    }

    const filtered = raw.filter(t => {
        if (statusFilter && statusFilter !== 'all' && t.status !== statusFilter)
            return false;
        if (categoryFilter && categoryFilter !== 'all' && (t.aiSummary?.category || 'Без категории') !== categoryFilter)
            return false;
        if (q) {
            const hay = [
                t.ticketId,
                t.createdByName,
                t.aiSummary?.category,
                t.aiSummary?.rootCause,
                t.aiSummary?.engineerSummary,
                ...(t.messages || []).map(m => m.text),
            ].join(' ').toLowerCase();
            if (!hay.includes(q)) return false;
        }
        return true;
    });

    // Проверим активный узел поддержки и локальную Outbox-очередь
    const nodes = await listNodes().catch(() => []);
    const supportNode = nodes.find(n => n.item?.DATA?.supportRole) || null;
    const db = await dataDb('', rootDir).catch(() => null);
    const queuedOutbox = db
        ? Number(db.prepare("SELECT COUNT(*) AS c FROM node_outbox WHERE status = 'queued'").get()?.c || 0)
        : 0;

    return {
        ok: true,
        isBoss,
        scope: scopeAll ? 'all' : 'mine',
        tickets: filtered,
        stats: {
            total: raw.length,
            byStatus,
            byCategory,
            avgReactionMin: reactionCount ? Math.round(totalReactionMs / reactionCount / 60_000) : 0,
            queuedOutbox,
        },
        supportNode: supportNode ? {
            host_id: supportNode.host_id,
            label: supportNode.label,
            origin: supportNode.origin,
            status: supportNode.status,
            role: supportNode.item?.DATA?.supportRole || 'central',
        } : null,
        systemDir,
    };
}

/**
 * ИИ-анализ накопленных обращений пользователя (или компании для BOSS).
 */
export async function analyzeUserTicketsWithAi(storage, params = {}) {
    const analytics = await getSupportAnalytics(storage, params);
    const tickets = (analytics.tickets || []).slice(0, 40);
    if (!tickets.length)
        return { ok: true, analysis: 'Пока нет обращений для анализа.' };

    const digest = tickets.map(t => ({
        ticketId: t.ticketId,
        status: STATUS_LABELS[t.status] || t.status,
        createdAt: new Date(t.createdAt || Date.now()).toISOString().slice(0, 16),
        category: t.aiSummary?.category || '',
        severity: t.aiSummary?.severity || '',
        module: t.aiSummary?.module || t.techContext?.focusedPath || '',
        problem: String(t.messages?.[0]?.text || '').slice(0, 260),
        rootCause: t.aiSummary?.rootCause || '',
    }));

    try {
        const { findFirstAvailableChatModel } = await import('../agent/index.js');
        const modelPath = await findFirstAvailableChatModel().catch(() => '');
        if (modelPath) {
            const mItem = await globalThis.WORK?.get_item?.(modelPath).catch(() => null);
            if (mItem && typeof mItem.streamChat === 'function') {
                const chunks = [];
                for await (const ch of mItem.streamChat({
                    system: 'Ты аналитик эксплуатации ODANT-WORK. Проанализируй историю обращений в поддержку, выдели повторяющиеся проблемы, затронутые разделы, частые ошибки пользователей и дай 3–5 конкретных рекомендаций по устранению причин.',
                    messages: [{ role: 'user', content: JSON.stringify(digest, null, 2) }],
                    maxTokens: 1200,
                    temperature: 0.2,
                })) {
                    if (typeof ch === 'string') chunks.push(ch);
                    else if (ch?.text) chunks.push(ch.text);
                    else if (ch?.delta) chunks.push(ch.delta);
                }
                const text = chunks.join('').trim();
                if (text)
                    return { ok: true, model: mItem.DATA?.label || modelPath, analysis: text };
            }
        }
    }
    catch { /* fallback */ }

    const topCats = Object.entries(analytics.stats.byCategory || {}).sort((a, b) => b[1] - a[1]);
    const lines = [
        `Проанализировано обращений: ${tickets.length}.`,
        `По статусам: Принято — ${analytics.stats.byStatus.open || 0}, В работе — ${analytics.stats.byStatus.in_progress || 0}, Готово — ${analytics.stats.byStatus.answered || 0}, Закрыто — ${analytics.stats.byStatus.closed || 0}.`,
        topCats.length ? `Основные темы: ${topCats.slice(0, 4).map(([k, v]) => `${k} (${v})`).join(', ')}.` : '',
        'Для глубокого ИИ-разбора подключите чат-модель в /MODELS.',
    ].filter(Boolean);
    return { ok: true, model: 'summary', analysis: lines.join('\n') };
}

export async function exportSupportTickets(storage, params = {}) {
    const analytics = await getSupportAnalytics(storage, params);
    const fmt = String(params.format || 'csv').toLowerCase();
    if (fmt === 'json') {
        return {
            ok: true,
            format: 'json',
            filename: `support-tickets-${new Date().toISOString().slice(0, 10)}.json`,
            content: JSON.stringify(analytics.tickets, null, 2),
        };
    }
    const escCsv = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const header = ['Номер', 'Статус', 'Дата', 'Автор', 'Категория ИИ', 'Критичность', 'Описание', 'Причина (ИИ)'];
    const rows = analytics.tickets.map(t => [
        t.ticketId,
        STATUS_LABELS[t.status] || t.status,
        t.createdAt ? new Date(t.createdAt).toLocaleString('ru-RU') : '',
        t.createdByName || t.userName || '',
        t.aiSummary?.category || '',
        t.aiSummary?.severity || '',
        t.messages?.[0]?.text || '',
        t.aiSummary?.rootCause || '',
    ].map(escCsv).join(';'));
    return {
        ok: true,
        format: 'csv',
        filename: `support-tickets-${new Date().toISOString().slice(0, 10)}.csv`,
        content: '\uFEFF' + [header.map(escCsv).join(';'), ...rows].join('\r\n'),
    };
}

let _supportDaemonTimer = null;

export function startSupportSyncDaemon({ intervalMs = 15_000 } = {}) {
    if (_supportDaemonTimer) return _supportDaemonTimer;
    setTimeout(() => {
        if (globalThis.WORK)
            resolveAndEnsureSupportNode(globalThis.WORK).catch(() => {});
    }, 6000).unref?.();
    _supportDaemonTimer = setInterval(async () => {
        try {
            if (!globalThis.WORK) return;
            await syncSupportUpdatesFromNodes(globalThis.WORK, { timeoutMs: 4000 });
        }
        catch { /* ignore */ }
    }, Math.max(5000, Number(intervalMs) || 15_000));
    _supportDaemonTimer.unref?.();
    return _supportDaemonTimer;
}

export const SUPPORT_METHODS = Object.freeze({
    support_list: {
        level: 'user',
        fn: async function (p = {}) { return listSupportTicketsForWork(this, p); },
    },
    support_create: {
        level: 'user',
        fn: async function (p = {}) { return createSupportTicketFromWork(this, p); },
    },
    support_reply: {
        level: 'user',
        fn: async function (p = {}) { return replySupportTicketFromWork(this, p); },
    },
    support_mark_read: {
        level: 'user',
        fn: async function (p = {}) { return markSupportTicketRead(this, p); },
    },
    support_media: {
        level: 'user',
        fn: async function (p = {}) { return fetchSupportMediaFromWork(this, p); },
    },
    support_remote: {
        level: 'user',
        fn: async function (p = {}) { return relaySupportRemoteFromWork(this, p); },
    },
    support_node_push: {
        level: 'user',
        fn: async function (p = {}, post) { return receiveSupportNodePush(this, p, post); },
    },
    support_analytics: {
        level: 'user',
        fn: async function (p = {}) { return getSupportAnalytics(this, p); },
    },
    support_ai_analyze: {
        level: 'user',
        fn: async function (p = {}) { return analyzeUserTicketsWithAi(this, p); },
    },
    support_export: {
        level: 'user',
        fn: async function (p = {}) { return exportSupportTickets(this, p); },
    },
    support_sync_node: {
        level: 'admin',
        fn: async function () { return resolveAndEnsureSupportNode(this, { forceRefresh: true }); },
    },
});
