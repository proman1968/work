/**
 * Реестр узлов сети WORK — класс `/NODES`, узел — дочерний класс типа `$node`:
 *   host_id, origin, publicKey (закреплён при добавлении), fingerprint, status, announce,
 *   remote (карточка узла: роли, объявленные на нём; назначения нашего сервера у него),
 *   ROLES — роли удалённого сервера: в локальном классе узла на них назначаются наши
 *   представители (`#security.CUSTOMERS: [uid]` — представитель по закупкам у этого узла).
 */
import crypto from 'node:crypto';
import { fingerprint, PROTOCOL, wellKnown, serverKeys } from './identity.js';
import { serverId } from '../../host/server-id.js';
import { guardedRequest } from '../../host/net-guard.js';

const CARD_MAX = 1024 * 1024;
let cache = null;

export function invalidateRegistry() {
    cache = null;
}

async function registryRoot() {
    let root = await globalThis.WORK.get_item('/NODES');
    if (Array.isArray(root))
        root = root[0];
    return root || null;
}

/** Узлы реестра: [{item, host_id, label, origin, publicKey, fingerprint, status, announce}]. */
export async function listNodes() {
    if (cache && Date.now() - cache.at < 60_000)
        return cache.list;
    const root = await registryRoot();
    const list = [];
    if (root) {
        const { FS } = await import('../../server/index.js');
        for (const child of (await root.items) || []) {
            if (!(child instanceof FS.$class))
                continue;
            await child.init;
            const d = child.DATA || {};
            if (!d.host_id)
                continue;
            list.push({
                item: child,
                host_id: String(d.host_id).toUpperCase(),
                label: d.label || child.id,
                origin: d.origin || '',
                publicKey: d.publicKey || '',
                fingerprint: d.fingerprint || (d.publicKey ? fingerprint(d.publicKey) : ''),
                status: d.status || (d.publicKey ? 'active' : 'pending'),
                announce: !!d.announce,
                supportPath: d.supportPath || '',
            });
        }
    }
    cache = { at: Date.now(), list };
    return list;
}

export async function findNode(hostId) {
    const id = String(hostId || '').toUpperCase();
    return (await listNodes()).find(n => n.host_id === id) || null;
}

/**
 * Карточка узла извне: оставляем только ожидаемые типы (строки; роли — массив объектов со строковыми полями).
 * Всё прочее (в т.ч. вложенные объекты в label) отбрасывается до сохранения в class.js узла.
 */
export function sanitizeCard(card) {
    const str = v => typeof v === 'string' || typeof v === 'number' ? String(v) : '';
    const roles = (Array.isArray(card?.roles) ? card.roles : [])
        .filter(r => r && typeof r === 'object' && !Array.isArray(r))
        .map(r => ({ id: str(r.id).slice(0, 64), label: str(r.label).slice(0, 200) }));
    const peers = (Array.isArray(card?.peers) ? card.peers : [])
        .filter(p => typeof p === 'string')
        .map(p => p.slice(0, 300));
    return {
        ...card,
        label: str(card?.label).slice(0, 200),
        ...(card?.supportPath ? { supportPath: str(card.supportPath).slice(0, 200) } : {}),
        roles,
        peers,
    };
}

/**
 * Получить карточку узла по адресу (только для ADMIN: адрес может быть в локальной сети).
 *
 * F19 (final 8.13): запрос идёт через guardedRequest — тело читается потоком с потолком
 * CARD_MAX (гигантский ответ не оседает в памяти, соединение рвётся), схема — только http/https,
 * адрес без учётных данных. trusted: адрес из реестра/администратора — узлы могут жить
 * в локальной сети, частные адреса разрешены; недоверенный (peers чужих карточек в
 * networkGraph) — частные адреса отрезаны (SSRF: чужая карточка не водит наш сервер
 * по внутренней сети), DNS каждого шага проверяется.
 * @param {string} origin
 * @param {{trusted?: boolean}} [opts]
 */
export async function fetchCard(origin, { trusted = false } = {}) {
    let url;
    try {
        url = new URL('/.well-known/work-node', String(origin));
    }
    catch {
        throw new Error('Недопустимый адрес узла');
    }
    if (url.protocol !== 'https:' && url.protocol !== 'http:')
        throw new Error('Адрес узла: только http/https');
    const res = await guardedRequest(url, {
        method: 'GET',
        maxBytes: CARD_MAX,
        timeoutMs: 10_000,
        maxRedirects: 0,
        ...(trusted ? { isPrivate: () => false } : {}), // реестровые узлы — LAN легальны
    });
    if (res.status !== 200)
        throw new Error('Узел не ответил карточкой: HTTP ' + res.status);
    const text = String(res.body || '');
    if (text.length > CARD_MAX)
        throw new Error('Карточка узла слишком большая');
    let card;
    try {
        card = JSON.parse(text);
    }
    catch {
        throw new Error('Узел прислал не-JSON карточку');
    }
    if (card?.protocol !== PROTOCOL || !/^[0-9A-F]{15}$/i.test(card.id || '') || !card.publicKey)
        throw new Error('Это не узел WORK (' + PROTOCOL + ')');
    card.fingerprint = fingerprint(card.publicKey);
    card.origin = new URL(url).origin;
    return sanitizeCard(card);
}

function rolesFrom(card) {
    const out = {};
    for (const r of card?.roles || [])
        if (/^[A-Z][A-Z0-9_]*$/.test(r?.id || '') && r.id !== 'BOSS')
            out[r.id] = { label: r.label || r.id };
    return out;
}

async function createNodeRecord(root, id, data, params = {}) {
    const { $class } = (await import('../../server/index.js')).FS;
    const post = 'export default ' + $class.toScript(data);
    await root.create({ ...params, id, type: '$node', post });
    invalidateRegistry();
}

/**
 * Добавить или обновить узел в реестре по готовой проверенной карточке (без ручного шага).
 * При совпадении host_id и смене publicKey узел переводится в status = 'key_changed' (защита от подмены).
 */
export async function ensureNodeInRegistry(card = {}, {
    label = '',
    announce = false,
    supportRole = '',
    supportPath = '',
    autoEnrolled = false,
    forceUpdateOrigin = true,
} = {}) {
    const hostId = String(card.id || card.host_id || card.serverId || '').trim().toUpperCase();
    const pubKey = String(card.publicKey || card.nodePublicKey || '').trim();
    if (!/^[0-9A-F]{15}$/.test(hostId) || !pubKey)
        throw new Error('Некорректная карточка узла для регистрации');
    if (hostId === serverId)
        return null;
    const root = await registryRoot();
    if (!root)
        throw new Error('Реестр узлов сети недоступен');

    const fp = fingerprint(pubKey);
    const cleanOrigin = card.origin ? (() => {
        try { return new URL(String(card.origin)).origin; } catch { return ''; }
    })() : '';
    const cleanSupportPath = String(supportPath || card.supportPath || '').trim();
    const existing = await findNode(hostId);
    if (existing) {
        await existing.item.init;
        const d = existing.item.DATA || {};
        if (d.publicKey && d.publicKey !== pubKey) {
            const next = { ...d, status: 'key_changed' };
            delete next.id;
            const { $class } = (await import('../../server/index.js')).FS;
            await existing.item.save({ post: $class.toScript(next) });
            invalidateRegistry();
            return { ...existing, status: 'key_changed', keyChanged: true };
        }
        const needUpdate = (forceUpdateOrigin && cleanOrigin && d.origin !== cleanOrigin)
            || (supportRole && d.supportRole !== supportRole)
            || (cleanSupportPath && d.supportPath !== cleanSupportPath)
            || (label && d.label !== label);
        if (needUpdate) {
            const next = {
                ...d,
                ...(cleanOrigin ? { origin: cleanOrigin } : {}),
                ...(label ? { label } : {}),
                ...(supportRole ? { supportRole } : {}),
                ...(cleanSupportPath ? { supportPath: cleanSupportPath } : {}),
                status: d.status || 'active',
            };
            delete next.id;
            const { $class } = (await import('../../server/index.js')).FS;
            await existing.item.save({ post: $class.toScript(next) });
            invalidateRegistry();
        }
        return await findNode(hostId);
    }

    const { safeNodeName } = await import('../../server/safe-node-name.js');
    let hostLabel = '';
    if (cleanOrigin) {
        try { hostLabel = new URL(cleanOrigin).host; } catch { /* ignore */ }
    }
    const baseName = safeNodeName(label || card.label || hostLabel || hostId) || hostId;
    const id = baseName;
    const data = {
        label: label || card.label || id,
        host_id: hostId,
        origin: cleanOrigin,
        publicKey: pubKey,
        fingerprint: fp,
        status: 'active',
        announce: Boolean(announce),
        autoEnrolled: Boolean(autoEnrolled),
        ...(supportRole ? { supportRole } : {}),
        ...(cleanSupportPath ? { supportPath: cleanSupportPath } : {}),
        added: Date.now(),
        remote: { label: card.label || label || id, roles: card.roles || [], peers: card.peers || [], at: Date.now() },
        ROLES: rolesFrom(card),
    };
    await createNodeRecord(root, id, data);
    return await findNode(hostId);
}

/**
 * Автоузел локального сервера поддержки в /NODES: сам сервер с публичной карточкой и ключом
 * (нужен для аттестаций и графа сети). Идемпотентно: повторный вызов обновляет запись.
 */
export async function ensureSelfNodeInRegistry({ label = 'Сервер поддержки', origin = '', announce = true } = {}) {
    const root = await registryRoot();
    if (!root)
        return { ok: false, skipped: true, reason: 'Контейнер узлов сети не найден' };
    const pub = serverKeys().publicKey;
    const fp = fingerprint(pub);
    const sid = String(serverId || '').toUpperCase();
    let cleanOrigin = '';
    try { cleanOrigin = origin ? new URL(origin).origin : ''; }
    catch { cleanOrigin = ''; }
    const { $class } = (await import('../../server/index.js')).FS;
    const existing = await findNode(sid);
    if (existing) {
        await existing.item.init;
        const d = existing.item.DATA || {};
        const next = {
            ...d,
            label: d.label || label,
            origin: cleanOrigin || d.origin || '',
            publicKey: pub,
            fingerprint: fp,
            status: d.status || 'active',
            announce: d.announce ?? Boolean(announce),
            self: true,
        };
        const changed = next.origin !== d.origin || next.publicKey !== d.publicKey || next.fingerprint !== d.fingerprint
            || next.announce !== d.announce || next.label !== d.label;
        if (changed) {
            delete next.id;
            await existing.item.save({ post: $class.toScript(next) });
            invalidateRegistry();
        }
        return { ok: true, path: existing.item.path, created: false, updated: changed, hostId: sid, fingerprint: fp };
    }
    const { safeNodeName } = await import('../../server/safe-node-name.js');
    const id = safeNodeName(label) || sid;
    const kids = (await Promise.resolve(root.items).catch(() => [])) || [];
    const sameId = kids.find(k => k?.id === id);
    if (sameId) {
        await sameId.init;
        const next = {
            ...(sameId.DATA || {}),
            label,
            host_id: sid,
            origin: cleanOrigin,
            publicKey: pub,
            fingerprint: fp,
            status: 'active',
            announce: Boolean(announce),
            self: true,
            added: sameId.DATA?.added || Date.now(),
        };
        delete next.id;
        await sameId.save({ post: $class.toScript(next) });
        invalidateRegistry();
        return { ok: true, path: sameId.path, created: false, updated: true, hostId: sid, fingerprint: fp };
    }
    await createNodeRecord(root, id, {
        label,
        host_id: sid,
        origin: cleanOrigin,
        publicKey: pub,
        fingerprint: fp,
        status: 'active',
        announce: Boolean(announce),
        self: true,
        added: Date.now(),
    });
    return { ok: true, path: `${root.path || ''}/${id}`, created: true, updated: false, hostId: sid, fingerprint: fp };
}

function canonicalJson(value) {
    if (value === null || typeof value !== 'object')
        return JSON.stringify(value);
    if (Array.isArray(value))
        return '[' + value.map(canonicalJson).join(',') + ']';
    return '{' + Object.keys(value).sort().map(k => JSON.stringify(k) + ':' + canonicalJson(value[k])).join(',') + '}';
}

/** Проверить подписанную Хабом аттестацию ключа узла (WORK-NODE-ATTEST-v1). */
export function verifyHubNodeAttestation(attestation, trustedPublicKey = '') {
    if (!attestation || typeof attestation !== 'object' || !attestation.signature)
        return { ok: false, error: 'Аттестация отсутствует' };
    const payload = { ...attestation };
    delete payload.signature;
    const issuerKey = String(trustedPublicKey || payload.issuerPublicKey || '');
    if (!issuerKey)
        return { ok: false, error: 'Не указан публичный ключ издателя' };
    try {
        const key = crypto.createPublicKey({ key: Buffer.from(issuerKey, 'base64'), format: 'der', type: 'spki' });
        const valid = crypto.verify(null, Buffer.from(canonicalJson(payload), 'utf8'), key, Buffer.from(String(attestation.signature), 'base64'));
        return valid ? { ok: true, payload } : { ok: false, error: 'Подпись аттестации недействительна' };
    }
    catch (err) {
        return { ok: false, error: String(err?.message || err) };
    }
}

/** Получить аттестацию узла из реестра сервера поддержки по его nodeId. */
export async function fetchHubNodeAttestation(nodeId, { hubUrl = '', trustedPublicKey = '' } = {}) {
    let base = String(hubUrl || '').replace(/\/+$/, '');
    if (!base) {
        const { discoverNetworkServers } = await import('../license/index.js');
        const res = await discoverNetworkServers({ query: '' });
        base = String(res.hubUrl || '').replace(/\/+$/, '');
    }
    if (!base)
        throw new Error('Адрес реестра сервера поддержки не настроен');
    const res = await guardedRequest(`${base}/api/network/attest/${encodeURIComponent(String(nodeId))}`, {
        method: 'GET',
        maxBytes: 512 * 1024,
        timeoutMs: 10_000,
        maxRedirects: 0,
    });
    const data = JSON.parse(res.body.toString('utf-8'));
    const attestation = data?.node?.attestation || data?.attestation || null;
    return { ...data, attestation, verification: attestation ? verifyHubNodeAttestation(attestation, trustedPublicKey) : { ok: false, error: 'Аттестация не выдана' } };
}

/**
 * Добавить узел: карточка по адресу → сверка отпечатка ключа администратором → класс в /NODES.
 * @param {object} root Класс реестра
 * @param {object} params {origin, fingerprint (подтверждение), label?, announce?, attestation?}
 */
export async function addNode(root, params = {}) {
    const opts = (params.post && typeof params.post === 'object' && !Buffer.isBuffer(params.post))
        ? { ...params.post, ...params }
        : params;
    const card = await fetchCard(opts.origin, { trusted: true }); // адрес от администратора (LAN легальна)
    if (card.id.toUpperCase() === serverId)
        throw new Error('Это наш собственный сервер');
    const wantFp = String(opts.fingerprint || '').trim().toUpperCase();
    if (!wantFp || wantFp !== card.fingerprint)
        return {
            confirm: true,
            fingerprintMismatch: Boolean(wantFp && wantFp !== card.fingerprint),
            card: { id: card.id, label: card.label, origin: card.origin, fingerprint: card.fingerprint, roles: card.roles },
        };
    const existing = await findNode(card.id);
    if (existing)
        throw new Error('Узел уже в реестре: ' + existing.item.path);
    let hubAttestation = null;
    if (opts.attestation && typeof opts.attestation === 'object') {
        const verified = verifyHubNodeAttestation(opts.attestation, opts.trustedPublicKey || '');
        if (!verified.ok)
            throw new Error('Аттестация сервера поддержки недействительна: ' + verified.error);
        if (verified.payload?.fingerprint && verified.payload.fingerprint !== card.fingerprint)
            throw new Error('Аттестация относится к другому публичному ключу узла');
        hubAttestation = opts.attestation;
    }
    const { safeNodeName } = await import('../../server/safe-node-name.js');
    const id = safeNodeName(opts.label || new URL(card.origin).host) || card.id;
    const data = {
        label: opts.label || card.label || id,
        host_id: card.id.toUpperCase(),
        origin: card.origin,
        publicKey: card.publicKey,
        fingerprint: card.fingerprint,
        status: 'active',
        announce: !!opts.announce,
        added: Date.now(),
        ...(hubAttestation ? { hubAttestation, attestationVerifiedAt: Date.now() } : {}),
        remote: { label: card.label, roles: card.roles || [], peers: card.peers || [], at: Date.now() },
        ROLES: rolesFrom(card),
    };
    await createNodeRecord(root, id, data, params);
    return { added: (root.path || '') + '/' + id, fingerprint: card.fingerprint };
}

export async function discoverHubNodes(params = {}) {
    const { discoverNetworkServers } = await import('../license/index.js');
    const query = String(params.query || params.q || params.post?.query || '').trim();
    const res = await discoverNetworkServers({ query });
    const known = await listNodes();
    const byId = new Map(known.map(n => [String(n.host_id || '').toUpperCase(), n]));
    const byFp = new Map(known.map(n => [String(n.fingerprint || '').toUpperCase(), n]));
    const selfFp = fingerprint(serverKeys().publicKey);
    const selfRow = (res.servers || []).find(s =>
        (s.serverId && s.serverId.toUpperCase() === serverId)
        || (s.fingerprint && s.fingerprint.toUpperCase() === selfFp)
    ) || null;
    const items = (res.servers || [])
        .filter(s => !(s.serverId && s.serverId.toUpperCase() === serverId) && !(s.fingerprint && s.fingerprint.toUpperCase() === selfFp))
        .map(s => {
            const matched = (s.serverId && byId.get(s.serverId.toUpperCase())) || (s.fingerprint && byFp.get(s.fingerprint.toUpperCase())) || null;
            return {
                ...s,
                connected: Boolean(matched),
                nodePath: matched?.item?.path || '',
            };
        });
    return {
        hubUrl: res.hubUrl,
        publicOrigin: res.publicOrigin || '',
        selfServerId: serverId,
        selfFingerprint: selfFp,
        selfPublished: Boolean(selfRow?.discoverable),
        items,
    };
}

export async function publishHubNode(params = {}) {
    const body = (params.post && typeof params.post === 'object' && !Buffer.isBuffer(params.post)) ? params.post : params;
    const { publishNetworkServer } = await import('../license/index.js');
    return publishNetworkServer({
        discoverable: body.discoverable !== false && body.discoverable !== 'false',
        publicOrigin: body.publicOrigin || '',
        serverName: body.serverName || '',
    });
}

/**
 * Обновить карточку узла. Смена ключа не принимается молча: узел блокируется (key_changed)
 * до решения администратора.
 */
export async function refreshNode(item, params = {}) {
    await item.init;
    const d = item.DATA || {};
    const card = await fetchCard(d.origin, { trusted: true }); // адрес из реестра (добавлен администратором)
    const patch = { remote: { label: card.label, roles: card.roles || [], peers: card.peers || [], at: Date.now() } };
    if (card.id.toUpperCase() !== String(d.host_id).toUpperCase())
        patch.status = 'id_changed';
    else if (card.publicKey !== d.publicKey)
        patch.status = 'key_changed';
    patch.ROLES = { ...(d.ROLES || {}), ...rolesFrom(card) };
    try {
        const { nodeFetch } = await import('./outbound.js');
        if ((patch.status || d.status) === 'active')
            patch.remote.grants = await nodeFetch({ ...d }, { path: '/', method: 'node_grants' });
    }
    catch (e) {
        patch.remote.grantsError = e.message;
    }
    const next = { ...d, ...patch };
    delete next.id;
    const { $class } = (await import('../../server/index.js')).FS;
    await item.save({ ...params, post: $class.toScript(next) });
    invalidateRegistry();
    return { status: next.status, remote: next.remote };
}

/**
 * Граф сети для визуализации: мы, узлы реестра, их объявленные соседи (до depth шагов).
 * @returns {Promise<{nodes: Array, edges: Array}>}
 */
export async function networkGraph({ depth = 2 } = {}) {
    const self = await wellKnown();
    const nodes = new Map([[self.id, { id: self.id, label: self.label, origin: self.origin, self: true, status: 'self', level: 0 }]]);
    const edges = [];
    const seenEdge = new Set();
    const edge = (from, to, kind) => {
        const key = [from, to].sort().join('|') + kind;
        if (from === to || seenEdge.has(key))
            return;
        seenEdge.add(key);
        edges.push({ from, to, kind });
    };
    let frontier = [];
    for (const n of await listNodes()) {
        nodes.set(n.host_id, { id: n.host_id, label: n.label, origin: n.origin, status: n.status, known: true, path: n.item.path, level: 1 });
        edge(self.id, n.host_id, 'peer');
        frontier.push({ ...n, trusted: true }); // реестровые узлы добавлены администратором (LAN легальна)
    }
    for (let level = 2; level <= Math.max(1, Math.min(3, Number(depth) || 2)) && frontier.length; level++) {
        const next = [];
        await Promise.all(frontier.slice(0, 50).map(async n => {
            let card;
            try {
                // peers чужих карточек — недоверенные адреса (F19): частная сеть отрезана
                card = await fetchCard(n.origin, { trusted: !!n.trusted });
            }
            catch (e) {
                const v = nodes.get(n.host_id || n.id);
                if (v)
                    v.error = e.message;
                return;
            }
            for (const p of card.peers || []) {
                const pid = String(p.id || '').toUpperCase();
                if (!/^[0-9A-F]{15}$/.test(pid))
                    continue;
                if (!nodes.has(pid)) {
                    nodes.set(pid, { id: pid, label: p.label || pid, origin: p.origin, status: 'remote', level });
                    next.push({ id: pid, origin: p.origin });
                }
                edge(card.id.toUpperCase(), pid, 'peer');
            }
        }));
        frontier = next;
    }
    return { nodes: [...nodes.values()], edges };
}
