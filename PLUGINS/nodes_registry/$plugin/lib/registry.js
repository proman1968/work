/**
 * Централизованный реестр серверов WORK для подключения партнёров в сеть NODES.
 *
 * Возможности:
 *  - регистрация сервера WORK (nodeId, origin, Ed25519 publicKey, fingerprint, ИНН, видимость);
 *  - heartbeat и поиск партнёров (private / by_invite / public);
 *  - подписанная Хабом Ed25519-аттестация ключей сервера (защита от подмены ключа);
 *  - двусторонние заявки на подключение и подтверждение с автодобавлением в NODES.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

export const NODES_REGISTRY_PROTOCOL = 'WORK-NODES-REGISTRY-v1';
export const NODES_ATTEST_PROTOCOL = 'WORK-NODE-ATTEST-v1';
export const VISIBILITY_MODES = Object.freeze(['private', 'by_invite', 'public']);

export function normalizeOrigin(raw = '') {
    const s = String(raw || '').trim();
    if (!s)
        return '';
    try {
        const u = new URL(s);
        if (u.protocol !== 'https:' && u.protocol !== 'http:')
            return '';
        if (!u.host)
            return '';
        return `${u.protocol}//${u.host}`.replace(/\/+$/, '');
    }
    catch {
        return '';
    }
}

export function normalizeVisibility(v = 'private') {
    const s = String(v || 'private').trim().toLowerCase();
    return VISIBILITY_MODES.includes(s) ? s : 'private';
}

/** Отпечаток ключа по тому же алгоритму, что и work-node (SHA-256, 16 байт hex группами). */
export function fingerprintOf(publicKeyB64 = '') {
    try {
        const hex = crypto.createHash('sha256')
            .update(Buffer.from(String(publicKeyB64), 'base64'))
            .digest('hex')
            .slice(0, 32)
            .toUpperCase();
        return hex.match(/.{4}/g)?.join('-') || '';
    }
    catch {
        return '';
    }
}

export function isValidEd25519PublicKey(publicKeyB64 = '') {
    try {
        const key = crypto.createPublicKey({
            key: Buffer.from(String(publicKeyB64), 'base64'),
            format: 'der',
            type: 'spki',
        });
        return key.asymmetricKeyType === 'ed25519';
    }
    catch {
        return false;
    }
}

export function canonicalJson(value) {
    if (value === null || typeof value !== 'object')
        return JSON.stringify(value);
    if (Array.isArray(value))
        return '[' + value.map(canonicalJson).join(',') + ']';
    const keys = Object.keys(value).sort();
    return '{' + keys.map(k => JSON.stringify(k) + ':' + canonicalJson(value[k])).join(',') + '}';
}

export function verifyAuthorityKeyPair(keyObj) {
    if (!keyObj?.privateKey || !keyObj?.publicKey)
        return { ok: false, error: 'Отсутствует privateKey или publicKey' };
    try {
        const priv = crypto.createPrivateKey({
            key: Buffer.from(keyObj.privateKey, 'base64'),
            format: 'der',
            type: 'pkcs8',
        });
        const pub = crypto.createPublicKey({
            key: Buffer.from(keyObj.publicKey, 'base64'),
            format: 'der',
            type: 'spki',
        });
        const probe = Buffer.from('work-hub-authority-key-verify', 'utf8');
        const sig = crypto.sign(null, probe, priv);
        const valid = crypto.verify(null, probe, pub, sig);
        return { ok: valid, error: valid ? '' : 'Подпись не совпала с публичным ключом' };
    }
    catch (err) {
        return { ok: false, error: String(err?.message || err) };
    }
}

/**
 * Загрузить корневой ключ Хаба для аттестации узлов и подписи лицензий.
 * Ищет ключ плагина licensing сервера поддержки; если его нет (dev/тесты) — создаёт локальный.
 */
export function loadAuthorityKeyPair({ projectDir = '', dataDir = '', autoGenerate = true } = {}) {
    const candidates = [];
    if (process.env.WORK_HUB_AUTHORITY_KEY_FILE)
        candidates.push(process.env.WORK_HUB_AUTHORITY_KEY_FILE);
    if (projectDir) {
        candidates.push(path.join(projectDir, 'licensing', '$plugin', '#system', 'license-store', 'authority-key.json'));
    }
    const rootDir = globalThis.WORK?.real_dir || process.cwd();
    candidates.push(path.join(rootDir, 'license-server', 'data', 'authority-key.json'));
    if (dataDir)
        candidates.push(path.join(dataDir, 'authority-key.json'));

    for (const file of candidates) {
        try {
            if (!file || !fs.existsSync(file))
                continue;
            const parsed = JSON.parse(fs.readFileSync(file, 'utf-8'));
            if (verifyAuthorityKeyPair(parsed).ok) {
                return {
                    privateKey: parsed.privateKey,
                    publicKey: parsed.publicKey,
                    source: file,
                    persistent: true,
                };
            }
        }
        catch { /* пробуем следующий */ }
    }
    if (!autoGenerate)
        throw new Error('Ключ центра сертификации сервера поддержки не найден');
    const pair = crypto.generateKeyPairSync('ed25519');
    const keyObj = {
        privateKey: pair.privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64'),
        publicKey: pair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
        created: Date.now(),
    };
    let target = '';
    if (dataDir) {
        fs.mkdirSync(dataDir, { recursive: true });
        target = path.join(dataDir, 'authority-key.json');
        try { fs.writeFileSync(target, JSON.stringify(keyObj, null, 2), { mode: 0o600 }); } catch { target = ''; }
    }
    return { ...keyObj, source: target, persistent: Boolean(target) };
}

function signCanonical(privateKeyB64, payload) {
    const priv = crypto.createPrivateKey({
        key: Buffer.from(privateKeyB64, 'base64'),
        format: 'der',
        type: 'pkcs8',
    });
    return crypto.sign(null, Buffer.from(canonicalJson(payload), 'utf8'), priv).toString('base64');
}

export function verifyNodeAttestation(attestation, issuerPublicKeyB64 = '') {
    if (!attestation || typeof attestation !== 'object' || !attestation.signature)
        return { ok: false, error: 'Аттестация отсутствует или не подписана' };
    const payload = { ...attestation };
    delete payload.signature;
    const pubKey = issuerPublicKeyB64 || payload.issuerPublicKey || '';
    if (!isValidEd25519PublicKey(pubKey))
        return { ok: false, error: 'Некорректный публичный ключ издателя аттестации' };
    try {
        const pub = crypto.createPublicKey({
            key: Buffer.from(String(pubKey), 'base64'),
            format: 'der',
            type: 'spki',
        });
        const valid = crypto.verify(
            null,
            Buffer.from(canonicalJson(payload), 'utf8'),
            pub,
            Buffer.from(String(attestation.signature), 'base64'),
        );
        return valid ? { ok: true } : { ok: false, error: 'Подпись аттестации недействительна' };
    }
    catch (err) {
        return { ok: false, error: String(err?.message || err) };
    }
}

export function createNodesRegistryHub({
    dataDir,
    dbPath = '',
    projectDir = '',
    authorityKeyFile = '',
    issuer = globalThis.WORK?.DATA?.publicUrl || process.env.WORK_PUBLIC_ORIGIN || process.env.PUBLIC_ORIGIN || 'ODANT-WORK',
    now = () => Date.now(),
} = {}) {
    if (!dataDir && !dbPath)
        throw new Error('Не указана директория реестра узлов (dataDir)');
    if (dataDir)
        fs.mkdirSync(dataDir, { recursive: true });
    const stateFile = dataDir ? path.join(dataDir, 'nodes-registry.json') : '';
    let db = null;
    if (dbPath) {
        fs.mkdirSync(path.dirname(dbPath), { recursive: true });
        db = new DatabaseSync(dbPath);
        db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
        db.exec('CREATE TABLE IF NOT EXISTS hub_nodes_registry_state (id INTEGER PRIMARY KEY CHECK (id = 1), state_json TEXT NOT NULL, updated_at INTEGER NOT NULL)');
    }

    let state = { nodes: {}, requests: {}, links: {} };
    try {
        if (db) {
            const row = db.prepare('SELECT state_json FROM hub_nodes_registry_state WHERE id = 1').get();
            if (row?.state_json)
                state = { nodes: {}, requests: {}, links: {}, ...JSON.parse(row.state_json) };
            else if (stateFile && fs.existsSync(stateFile))
                state = { nodes: {}, requests: {}, links: {}, ...JSON.parse(fs.readFileSync(stateFile, 'utf-8')) };
        }
        else if (stateFile && fs.existsSync(stateFile))
            state = { nodes: {}, requests: {}, links: {}, ...JSON.parse(fs.readFileSync(stateFile, 'utf-8')) };
    }
    catch { /* начинаем с пустого реестра */ }

    function save() {
        if (db) {
            db.prepare('INSERT INTO hub_nodes_registry_state (id, state_json, updated_at) VALUES (1, ?, ?) ON CONFLICT(id) DO UPDATE SET state_json = excluded.state_json, updated_at = excluded.updated_at')
                .run(JSON.stringify(state), now());
            return;
        }
        const tmp = `${stateFile}.tmp-${process.pid}-${Date.now()}`;
        fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
        fs.renameSync(tmp, stateFile);
    }

    let authorityCache = null;
    function getAuthority() {
        if (authorityCache)
            return authorityCache;
        if (authorityKeyFile && fs.existsSync(authorityKeyFile)) {
            const parsed = JSON.parse(fs.readFileSync(authorityKeyFile, 'utf-8'));
            if (verifyAuthorityKeyPair(parsed).ok) {
                authorityCache = { privateKey: parsed.privateKey, publicKey: parsed.publicKey, source: authorityKeyFile };
                return authorityCache;
            }
        }
        // В боевом проекте ключ аттестации — единый ключ плагина licensing; локальную генерацию не допускаем.
        authorityCache = loadAuthorityKeyPair({ projectDir, dataDir, autoGenerate: !projectDir });
        return authorityCache;
    }

    function issueAttestation(node) {
        const auth = getAuthority();
        const payload = {
            protocol: NODES_ATTEST_PROTOCOL,
            issuer,
            issuerPublicKey: auth.publicKey,
            nodeId: node.nodeId,
            origin: node.origin,
            publicKey: node.publicKey,
            fingerprint: node.fingerprint,
            label: node.label || '',
            inn: node.inn || '',
            issuedAt: now(),
            expiresAt: now() + 365 * 24 * 60 * 60 * 1000,
        };
        return { ...payload, signature: signCanonical(auth.privateKey, payload) };
    }

    function publicNode(node) {
        return {
            nodeId: node.nodeId,
            serverId: node.nodeId,
            origin: node.origin,
            publicOrigin: node.origin,
            publicKey: node.publicKey,
            fingerprint: node.fingerprint,
            nodeFingerprint: node.fingerprint,
            label: node.label || '',
            serverName: node.label || '',
            inn: node.inn || '',
            scope: node.scope || '',
            visibility: node.visibility,
            discoverable: node.visibility === 'public',
            status: node.status || 'active',
            registeredAt: node.registeredAt || null,
            lastSeenAt: node.lastSeenAt || null,
            attestation: issueAttestation(node),
        };
    }

    function registerNode(input = {}) {
        const publicKey = String(input.publicKey || input.nodePublicKey || '').trim();
        const origin = normalizeOrigin(input.origin || input.publicOrigin || '');
        let nodeId = String(input.nodeId || input.serverId || input.serverName || '').trim();
        if (!isValidEd25519PublicKey(publicKey))
            throw new Error('Некорректный публичный ключ Ed25519 узла');
        if (!origin)
            throw new Error('Некорректный адрес origin узла');
        if (!nodeId)
            nodeId = origin;
        const fingerprint = fingerprintOf(publicKey);
        if (input.fingerprint && String(input.fingerprint).toUpperCase() !== fingerprint)
            throw new Error('Отпечаток не совпадает с публичным ключом узла');
        const existing = state.nodes[nodeId];
        if (existing && existing.publicKey !== publicKey && !input.rotateKey)
            throw new Error('Публичный ключ узла уже зарегистрирован под другим значением');
        const visibilitySource = input.visibility !== undefined && input.visibility !== null && input.visibility !== ''
            ? input.visibility
            : (input.discoverable === true ? 'public' : 'private');
        const visibility = normalizeVisibility(visibilitySource);
        const node = {
            ...(existing || {}),
            nodeId,
            origin,
            publicKey,
            fingerprint,
            label: String(input.label || input.serverName || existing?.label || nodeId).trim(),
            ownerAccountId: String(input.ownerAccountId || existing?.ownerAccountId || '').trim(),
            licenseId: String(input.licenseId || existing?.licenseId || '').trim(),
            inn: String(input.inn || existing?.inn || '').trim(),
            scope: String(input.scope || existing?.scope || '').trim(),
            contact: String(input.contact || existing?.contact || '').trim(),
            visibility,
            status: existing && existing.publicKey !== publicKey ? 'key_changed' : (input.status || existing?.status || 'active'),
            registeredAt: existing?.registeredAt || now(),
            lastSeenAt: input.heartbeat ? now() : (existing?.lastSeenAt || now()),
            updatedAt: now(),
        };
        state.nodes[nodeId] = node;
        save();
        return { ok: true, node: publicNode(node), attestation: publicNode(node).attestation };
    }

    function heartbeat(input = {}) {
        const nodeId = String(input.nodeId || input.serverId || '').trim();
        const node = state.nodes[nodeId];
        if (!node)
            throw new Error(`Узел «${nodeId}» не зарегистрирован в реестре`);
        if (input.publicKey && String(input.publicKey) !== node.publicKey)
            throw new Error('Публичный ключ узла не совпадает с зарегистрированным');
        if (input.fingerprint && String(input.fingerprint).toUpperCase() !== node.fingerprint)
            throw new Error('Отпечаток узла не совпадает');
        node.lastSeenAt = now();
        node.status = node.status === 'key_changed' ? node.status : 'active';
        save();
        return { ok: true, node: publicNode(node) };
    }

    function searchNodes({ query = '', visibility = '', includePrivate = false, requesterNodeId = '' } = {}) {
        const q = String(query || '').trim().toLowerCase();
        const items = Object.values(state.nodes)
            .filter(n => n.status === 'active')
            .filter(n => {
                if (n.visibility === 'public')
                    return true;
                if (includePrivate)
                    return true;
                if (n.visibility === 'by_invite') {
                    if (!requesterNodeId)
                        return true;
                    return Object.values(state.links || {}).some(l =>
                        l.status === 'active' && ((l.fromNodeId === requesterNodeId && l.toNodeId === n.nodeId) || (l.toNodeId === requesterNodeId && l.fromNodeId === n.nodeId)));
                }
                return n.nodeId === requesterNodeId;
            })
            .filter(n => !visibility || n.visibility === visibility)
            .filter(n => !q
                || n.nodeId.toLowerCase().includes(q)
                || n.label.toLowerCase().includes(q)
                || n.origin.toLowerCase().includes(q)
                || n.inn.toLowerCase().includes(q))
            .map(publicNode);
        return { ok: true, nodes: items, servers: items };
    }

    function getNode(nodeId) {
        const node = state.nodes[String(nodeId || '').trim()];
        if (!node)
            throw new Error(`Узел «${nodeId}» не найден в реестре`);
        return { ok: true, node: publicNode(node) };
    }

    function requestConnection({ fromNodeId, toNodeId, message = '' } = {}) {
        const from = state.nodes[String(fromNodeId || '').trim()];
        const to = state.nodes[String(toNodeId || '').trim()];
        if (!from || !to)
            throw new Error('Оба узла должны быть зарегистрированы в реестре');
        if (from.nodeId === to.nodeId)
            throw new Error('Нельзя запросить подключение к самому себе');
        const existing = Object.values(state.requests || {}).find(r =>
            r.status === 'pending' && r.fromNodeId === from.nodeId && r.toNodeId === to.nodeId);
        if (existing)
            return { ok: true, request: existing, alreadyPending: true };
        const request = {
            requestId: `req-${crypto.randomBytes(8).toString('hex')}`,
            fromNodeId: from.nodeId,
            toNodeId: to.nodeId,
            message: String(message || '').slice(0, 1000),
            status: 'pending',
            createdAt: now(),
        };
        state.requests[request.requestId] = request;
        save();
        return { ok: true, request };
    }

    function confirmConnection({ requestId, nodeId, approve = true } = {}) {
        const request = state.requests[String(requestId || '').trim()];
        if (!request)
            throw new Error(`Заявка «${requestId}» не найдена`);
        const callerNodeId = String(nodeId || '').trim();
        if (!callerNodeId)
            throw new Error('Не указан nodeId подтверждающего узла');
        if (request.toNodeId !== callerNodeId)
            throw new Error('Подтвердить заявку может только принимающий узел');
        if (request.status !== 'pending')
            throw new Error(`Заявка уже в статусе «${request.status}»`);
        request.status = approve ? 'approved' : 'rejected';
        request.resolvedAt = now();
        let link = null;
        if (approve) {
            const linkId = `${request.fromNodeId}::${request.toNodeId}`;
            link = {
                linkId,
                fromNodeId: request.fromNodeId,
                toNodeId: request.toNodeId,
                nodeA: request.fromNodeId,
                nodeB: request.toNodeId,
                status: 'active',
                createdAt: now(),
            };
            state.links[linkId] = link;
        }
        save();
        const from = state.nodes[request.fromNodeId];
        const to = state.nodes[request.toNodeId];
        return {
            ok: true,
            request,
            link,
            approve: Boolean(approve),
            peers: approve ? [publicNode(from), publicNode(to)] : [],
        };
    }

    function listLinks({ nodeId = '' } = {}) {
        const id = String(nodeId || '').trim();
        const items = Object.values(state.links || {}).filter(l => !id || l.fromNodeId === id || l.toNodeId === id);
        return { ok: true, links: items };
    }

    function listRequests({ status = '' } = {}) {
        const items = Object.values(state.requests || {})
            .filter(r => !status || r.status === status)
            .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
        return { ok: true, requests: items };
    }

    function stats() {
        const nodes = Object.values(state.nodes);
        return {
            ok: true,
            protocol: NODES_REGISTRY_PROTOCOL,
            total: nodes.length,
            public: nodes.filter(n => n.visibility === 'public').length,
            byInvite: nodes.filter(n => n.visibility === 'by_invite').length,
            private: nodes.filter(n => n.visibility === 'private').length,
            pendingRequests: Object.values(state.requests || {}).filter(r => r.status === 'pending').length,
            links: Object.values(state.links || {}).length,
        };
    }

    return {
        state,
        save,
        getAuthority,
        issueAttestation,
        verifyAttestation: (att) => verifyNodeAttestation(att, getAuthority().publicKey),
        registerNode,
        heartbeat,
        searchNodes,
        getNode,
        requestConnection,
        confirmConnection,
        listLinks,
        listRequests,
        stats,
        close: () => { /* состояние сохраняется на диск при каждой записи */ },
    };
}
