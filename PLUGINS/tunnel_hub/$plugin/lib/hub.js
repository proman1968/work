/**
 * Серверное ядро Control-Plane шлюза туннелей WORK (`/PLUGINS/tunnel_hub`):
 *  - единый источник истины — объекты рабочего класса `$catalog` «Туннели» в таблице `objects` (`work.db`, `byOwner: true`);
 *  - управление ключом ES256 (ECDSA P-256) и публикация RFC 7517 JWKS для кластера Piko в Kubernetes;
 *  - проверка подписи узла Ed25519 (`node-key.json`) и лицензии плагина `WORK-MOD-LIC-v1` (с 7-дневным grace);
 *  - реестр поддоменов (`slug`), стоп-лист системных имён и 30-дневный карантин после окончания подписки;
 *  - выпуск короткоживущих ES256 JWT (`piko.endpoints: [slug]`) и временных HMAC-ключей `coturn` (TURN REST API);
 *  - принудительный отзыв сессии через Admin API `Piko` и раздача проверенных по SHA-256 бинарников `piko`.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

export const TUNNEL_SESSION_PROTOCOL = 'WORK-TUNNEL-SESSION-v1';
export const MODULE_LICENSE_PROTOCOL = 'WORK-MOD-LIC-v1';
export const MODULE_GRACE_MS = 7 * 24 * 60 * 60 * 1000;
export const SLUG_QUARANTINE_MS = 30 * 24 * 60 * 60 * 1000;
export const SESSION_SIGNATURE_WINDOW_MS = 5 * 60 * 1000;
export const DEFAULT_JWT_TTL_SEC = 3600;
export const DEFAULT_TURN_TTL_SEC = 12 * 3600;
export const DEFAULT_CATALOG_CID = '/USERS/Туннели';

export const SUPPORTED_PLATFORMS = Object.freeze([
    'win32-x64',
    'linux-x64',
    'linux-arm64',
    'darwin-arm64',
    'darwin-x64',
]);

export const RESERVED_SLUGS = Object.freeze(new Set([
    'admin', 'api', 'app', 'assets', 'auth', 'autoconfig', 'autodiscover',
    'billing', 'bot', 'bots', 'cabinet', 'cdn', 'chat', 'cilium', 'cloud',
    'connect', 'console', 'control', 'coturn', 'dashboard', 'db', 'dev',
    'dns', 'docs', 'edge', 'email', 'files', 'ftp', 'gateway', 'git',
    'grafana', 'health', 'help', 'host', 'hub', 'imap', 'ingress', 'internal',
    'jwks', 'k8s', 'kubernetes', 'landing', 'license', 'licensing', 'local',
    'localhost', 'login', 'mail', 'market', 'marketplace', 'media', 'metrics',
    'mirror', 'models', 'monitor', 'mx', 'network', 'node', 'nodes', 'ns1', 'ns2',
    'oauth', 'odant', 'office', 'pay', 'payments', 'piko', 'plugins', 'pop',
    'portal', 'prometheus', 'proxy', 'public', 'relay', 'registry', 'remote',
    'root', 'router', 's3', 'sandbox', 'sec', 'security', 'server', 'servers',
    'smtp', 'ssh', 'sso', 'staging', 'static', 'status', 'store', 'stun', 'stuns',
    'support', 'sys', 'system', 'test', 'ticket', 'tickets', 'tls', 'token',
    'tunnel', 'tunnels', 'turn', 'turns', 'update', 'updates', 'upload',
    'users', 'video', 'vpn', 'wallet', 'web', 'webhook', 'webhooks', 'webrtc',
    'work', 'ws', 'wss', 'www',
]));

const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{1,30}[a-z0-9])$/;

function base64UrlEncode(buf) {
    return Buffer.from(buf)
        .toString('base64')
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/g, '');
}

function base64UrlDecode(str) {
    const norm = String(str || '').replace(/-/g, '+').replace(/_/g, '/');
    const pad = norm.length % 4 === 0 ? '' : '='.repeat(4 - (norm.length % 4));
    return Buffer.from(norm + pad, 'base64');
}

export function normalizeSlug(raw = '') {
    return String(raw || '').trim().toLowerCase();
}

export function validateSlug(raw = '') {
    const slug = normalizeSlug(raw);
    if (!slug)
        return { ok: false, slug: '', error: 'Поддомен не указан' };
    if (!SLUG_RE.test(slug) || slug.includes('--'))
        return { ok: false, slug, error: 'Поддомен должен содержать от 3 до 32 символов (латиница a-z, цифры 0-9 и одиночный дефис внутри)' };
    if (RESERVED_SLUGS.has(slug))
        return { ok: false, slug, error: `Поддомен «${slug}» зарезервирован системой` };
    return { ok: true, slug, error: '' };
}

export function fingerprintOfEd25519(publicKeyB64 = '') {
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

export function buildSessionSignatureInput({ serverId = '', requestedSlug = '', timestamp = 0 } = {}) {
    return `${TUNNEL_SESSION_PROTOCOL}:${String(serverId || '')}:${normalizeSlug(requestedSlug)}:${Number(timestamp || 0)}`;
}

export function signSessionRequest({ serverId = '', requestedSlug = '', timestamp = Date.now(), privateKeyB64 = '' } = {}) {
    const priv = crypto.createPrivateKey({
        key: Buffer.from(String(privateKeyB64), 'base64'),
        format: 'der',
        type: 'pkcs8',
    });
    const input = buildSessionSignatureInput({ serverId, requestedSlug, timestamp });
    return crypto.sign(null, Buffer.from(input, 'utf8'), priv).toString('base64');
}

export function verifySessionRequestSignature({ serverId = '', requestedSlug = '', timestamp = 0, nodePublicKey = '', signature = '', now = Date.now() } = {}) {
    if (!serverId || !nodePublicKey || !signature || !timestamp)
        return { ok: false, error: 'Неполные параметры подписи запроса сессии' };
    const ts = Number(timestamp);
    if (!Number.isFinite(ts) || Math.abs(Number(now) - ts) > SESSION_SIGNATURE_WINDOW_MS)
        return { ok: false, error: 'Истекло окно времени подписи запроса (проверьте системные часы сервера)' };
    try {
        const pub = crypto.createPublicKey({
            key: Buffer.from(String(nodePublicKey), 'base64'),
            format: 'der',
            type: 'spki',
        });
        if (pub.asymmetricKeyType !== 'ed25519')
            return { ok: false, error: 'Ожидается публичный ключ узла Ed25519' };
        const input = buildSessionSignatureInput({ serverId, requestedSlug, timestamp: ts });
        const valid = crypto.verify(null, Buffer.from(input, 'utf8'), pub, Buffer.from(String(signature), 'base64'));
        return valid ? { ok: true, error: '' } : { ok: false, error: 'Неверная Ed25519-подпись узла' };
    }
    catch (err) {
        return { ok: false, error: `Ошибка проверки ключа узла: ${err?.message || err}` };
    }
}

/** Загрузить или сгенерировать ключевую пару ES256 (ECDSA P-256) для подписи JWT шлюза Piko. */
export function loadOrCreateEs256KeyPair(dataDir) {
    fs.mkdirSync(dataDir, { recursive: true });
    const filePath = path.join(dataDir, 'jwt-signing-key.json');
    if (fs.existsSync(filePath)) {
        try {
            const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
            if (raw?.kid && raw?.privateKeyPem && raw?.publicKeyJwk) {
                const priv = crypto.createPrivateKey(raw.privateKeyPem);
                const pub = crypto.createPublicKey({ key: raw.publicKeyJwk, format: 'jwk' });
                return { kid: String(raw.kid), privateKey: priv, publicKey: pub, publicKeyJwk: raw.publicKeyJwk };
            }
        }
        catch { /* пересоздаём при повреждении */ }
    }
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const jwk = publicKey.export({ format: 'jwk' });
    const kid = 'thub-' + crypto.createHash('sha256')
        .update(`${jwk.x}.${jwk.y}`)
        .digest('hex')
        .slice(0, 16);
    const saved = {
        kid,
        alg: 'ES256',
        createdAt: Date.now(),
        privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }),
        publicKeyJwk: { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y },
    };
    const tmp = `${filePath}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(saved, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, filePath);
    return { kid, privateKey, publicKey, publicKeyJwk: saved.publicKeyJwk };
}

/** Подписать ES256 JWT (RFC 7518 IEEE P1363 R||S) для Piko (`piko.endpoints: [slug]`). */
export function signEs256Jwt(payload, keyPair) {
    const header = { alg: 'ES256', typ: 'JWT', kid: keyPair.kid };
    const headB64 = base64UrlEncode(JSON.stringify(header));
    const bodyB64 = base64UrlEncode(JSON.stringify(payload));
    const input = `${headB64}.${bodyB64}`;
    const sig = crypto.sign('sha256', Buffer.from(input, 'utf8'), {
        key: keyPair.privateKey,
        dsaEncoding: 'ieee-p1363',
    });
    return `${input}.${base64UrlEncode(sig)}`;
}

/** Проверить ES256 JWT по публичному JWK из JWKS (для самопроверки и тестов). */
export function verifyEs256Jwt(token, jwks) {
    const parts = String(token || '').split('.');
    if (parts.length !== 3)
        return { ok: false, error: 'Некорректный формат JWT' };
    try {
        const header = JSON.parse(base64UrlDecode(parts[0]).toString('utf8'));
        const payload = JSON.parse(base64UrlDecode(parts[1]).toString('utf8'));
        if (header.alg !== 'ES256')
            return { ok: false, error: `Неподдерживаемый алгоритм ${header.alg}` };
        const keys = Array.isArray(jwks?.keys) ? jwks.keys : [];
        const jwk = keys.find(k => !header.kid || k.kid === header.kid) || keys[0];
        if (!jwk)
            return { ok: false, error: 'Ключ kid не найден в JWKS' };
        const pub = crypto.createPublicKey({ key: jwk, format: 'jwk' });
        const valid = crypto.verify(
            'sha256',
            Buffer.from(`${parts[0]}.${parts[1]}`, 'utf8'),
            { key: pub, dsaEncoding: 'ieee-p1363' },
            base64UrlDecode(parts[2]),
        );
        if (!valid)
            return { ok: false, error: 'Подпись JWT не прошла проверку' };
        const nowSec = Math.floor(Date.now() / 1000);
        if (payload.exp && Number(payload.exp) < nowSec)
            return { ok: false, error: 'Срок действия JWT истёк' };
        return { ok: true, header, payload };
    }
    catch (err) {
        return { ok: false, error: String(err?.message || err) };
    }
}

/** Сформировать временные учётные данные TURN REST API (coturn --use-auth-secret). */
export function buildTurnIceServers({ turnHost = '', turnSharedSecret = '', serverId = '', now = Date.now(), ttlSec = DEFAULT_TURN_TTL_SEC } = {}) {
    const host = String(turnHost || '').trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '').split(':')[0];
    const secret = String(turnSharedSecret || '').trim();
    if (!host || !secret)
        return [];
    const expSec = Math.floor(Number(now) / 1000) + Math.max(300, Number(ttlSec) || DEFAULT_TURN_TTL_SEC);
    const safeSub = String(serverId || 'work').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 32) || 'work';
    const username = `${expSec}:${safeSub}`;
    const credential = crypto.createHmac('sha1', secret).update(username).digest('base64');
    return [
        { urls: `stun:${host}:3478` },
        {
            urls: [
                `turn:${host}:3478?transport=udp`,
                `turn:${host}:3478?transport=tcp`,
                `turns:${host}:443?transport=tcp`,
            ],
            username,
            credential,
        },
    ];
}

function canonicalModuleLicensePayload(lic = {}) {
    const extras = {};
    if (lic.maxProjects !== undefined && lic.maxProjects !== null)
        extras.maxProjects = Math.max(0, Math.round(Number(lic.maxProjects) || 0));
    if (lic.licenseType !== undefined)
        extras.licenseType = String(lic.licenseType || '');
    if (lic.period !== undefined && lic.period !== null)
        extras.period = String(lic.period || 'month');
    if (lic.unit !== undefined && lic.unit !== null)
        extras.unit = String(lic.unit || 'per_project');
    if (lic.autoRenew !== undefined)
        extras.autoRenew = lic.autoRenew === true;
    if (lic.trialUntil !== undefined && lic.trialUntil !== null)
        extras.trialUntil = Number(lic.trialUntil) || 0;
    if (lic.graceUntil !== undefined && lic.graceUntil !== null)
        extras.graceUntil = Number(lic.graceUntil) || 0;
    if (lic.pricing !== undefined && lic.pricing !== null && typeof lic.pricing === 'object')
        extras.pricing = lic.pricing;
    return JSON.stringify({
        protocol: lic.protocol || MODULE_LICENSE_PROTOCOL,
        licenseId: String(lic.licenseId || ''),
        moduleId: String(lic.moduleId || ''),
        ownerAccountId: String(lic.ownerAccountId || ''),
        nodeFingerprint: String(lic.nodeFingerprint || ''),
        price: Number(lic.price || 0),
        currency: String(lic.currency || 'RUB'),
        perpetual: lic.perpetual !== false,
        issuedAt: Number(lic.issuedAt || 0),
        expiresAt: lic.expiresAt ? Number(lic.expiresAt) : null,
        ...extras,
    });
}

/** Проверить лицензию `WORK-MOD-LIC-v1` для плагина `tunnel` (включая trial и 7-дневный grace). */
export function evaluateTunnelModuleLicense(lic, { authorityPublicKeys = [], ownerAccountId = '', nodeFingerprint = '', expectedModuleId = 'tunnel', now = Date.now() } = {}) {
    if (!lic || typeof lic !== 'object' || !lic.signature)
        return { valid: false, reason: 'Отсутствует подписанная лицензия плагина tunnel (WORK-MOD-LIC-v1)' };
    if (String(lic.moduleId || '').toLowerCase() !== String(expectedModuleId).toLowerCase())
        return { valid: false, reason: `Лицензия выдана для другого плагина (${lic.moduleId || '?'})` };
    const keys = (Array.isArray(authorityPublicKeys) ? authorityPublicKeys : [authorityPublicKeys]).filter(Boolean);
    if (!keys.length)
        return { valid: false, reason: 'На сервере поддержки не найден публичный ключ центра лицензирования' };
    const payload = canonicalModuleLicensePayload(lic);
    const sigBuf = Buffer.from(String(lic.signature), 'base64');
    let sigValid = false;
    for (const pubB64 of keys) {
        try {
            const pub = crypto.createPublicKey({ key: Buffer.from(String(pubB64), 'base64'), format: 'der', type: 'spki' });
            if (crypto.verify(null, Buffer.from(payload, 'utf8'), pub, sigBuf)) {
                sigValid = true;
                break;
            }
        }
        catch { /* следующий ключ */ }
    }
    if (!sigValid)
        return { valid: false, reason: 'Подпись лицензии плагина не прошла криптографическую проверку' };
    if (ownerAccountId && lic.ownerAccountId && String(lic.ownerAccountId) !== String(ownerAccountId))
        return { valid: false, reason: 'Лицензия плагина принадлежит другому аккаунту владельца' };
    if (nodeFingerprint && lic.nodeFingerprint && String(lic.nodeFingerprint).toUpperCase() !== String(nodeFingerprint).toUpperCase())
        return { valid: false, reason: 'Отпечаток узла не совпадает с привязанной лицензией плагина' };

    const time = Number(now) || Date.now();
    if (lic.trialUntil && Number(lic.trialUntil) >= time && (!lic.expiresAt || Number(lic.expiresAt) >= time))
        return { valid: true, grace: false, trial: true, expiresAt: Number(lic.trialUntil), graceUntil: null };

    if (lic.expiresAt && Number(lic.expiresAt) <= time) {
        const exp = Number(lic.expiresAt);
        const graceUntil = Number(lic.graceUntil || 0) || (exp + MODULE_GRACE_MS);
        if (time <= graceUntil)
            return { valid: true, grace: true, trial: false, expiresAt: exp, graceUntil };
        return { valid: false, expired: true, expiresAt: exp, graceUntil, reason: 'Срок подписки и 7-дневный grace-период плагина истекли' };
    }
    return {
        valid: true,
        grace: false,
        trial: false,
        expiresAt: lic.expiresAt ? Number(lic.expiresAt) : null,
        graceUntil: lic.graceUntil ? Number(lic.graceUntil) : null,
    };
}

function ensureObjectsTables(db) {
    db.exec(`
        CREATE TABLE IF NOT EXISTS objects (
            id      TEXT PRIMARY KEY,
            cid     TEXT NOT NULL,
            status  TEXT NOT NULL,
            time    INTEGER NOT NULL,
            author  TEXT,
            owner   TEXT,
            place   TEXT,
            unit    TEXT,
            ext_of  TEXT,
            version INTEGER NOT NULL DEFAULT 1,
            created INTEGER NOT NULL,
            updated INTEGER NOT NULL,
            body    TEXT NOT NULL DEFAULT '{}'
        );
        CREATE INDEX IF NOT EXISTS objects_cid_time ON objects(cid, time);
        CREATE INDEX IF NOT EXISTS objects_cid_owner ON objects(cid, owner);
        CREATE TABLE IF NOT EXISTS object_versions (
            id         TEXT NOT NULL,
            version    INTEGER NOT NULL,
            valid_from INTEGER NOT NULL,
            author     TEXT,
            status     TEXT NOT NULL,
            body       TEXT NOT NULL,
            PRIMARY KEY (id, version)
        ) WITHOUT ROWID;
    `);
}

function parseBody(raw) {
    try {
        const obj = typeof raw === 'string' ? JSON.parse(raw) : raw;
        return (obj && typeof obj === 'object') ? obj : {};
    }
    catch {
        return {};
    }
}

export function createTunnelHub({
    dataDir,
    db = null,
    dbPath = '',
    migrateDb = null,
    catalogCid = DEFAULT_CATALOG_CID,
    readSettings = null,
    writeSettings = null,
    authorityPublicKeys = [],
    issuer = 'ODANT-WORK-TUNNEL-HUB',
    fetchImpl = globalThis.fetch,
} = {}) {
    fs.mkdirSync(dataDir, { recursive: true });
    const signingKeys = loadOrCreateEs256KeyPair(dataDir);
    const ownsDb = !db;
    const activeDb = db || (() => {
        fs.mkdirSync(path.dirname(dbPath), { recursive: true });
        const d = new DatabaseSync(dbPath);
        d.exec('PRAGMA journal_mode = WAL;');
        if (typeof migrateDb === 'function')
            migrateDb(d);
        return d;
    })();
    if (!db && typeof migrateDb !== 'function')
        ensureObjectsTables(activeDb);

    // Запасное локальное состояние для автономного запуска без дерева классов (тесты)
    let localFallbackSettings = {};

    function normalizeSettings(src = {}) {
        return {
            tunnelBaseDomain: String(src.tunnelBaseDomain ?? process.env.WORK_TUNNEL_BASE_DOMAIN ?? '').trim().toLowerCase().replace(/^\.+|\.+$/g, ''),
            pikoConnectUrl: String(src.pikoConnectUrl ?? process.env.WORK_PIKO_CONNECT_URL ?? '').trim().replace(/\/+$/, ''),
            pikoAdminUrl: String(src.pikoAdminUrl ?? process.env.WORK_PIKO_ADMIN_URL ?? '').trim().replace(/\/+$/, ''),
            pikoAdminToken: String(src.pikoAdminToken ?? process.env.WORK_PIKO_ADMIN_TOKEN ?? '').trim(),
            turnHost: String(src.turnHost ?? process.env.WORK_TURN_HOST ?? '').trim(),
            turnSharedSecret: String(src.turnSharedSecret ?? process.env.WORK_TURN_SHARED_SECRET ?? '').trim(),
            jwtTtlSec: Math.max(300, Number(src.jwtTtlSec) || DEFAULT_JWT_TTL_SEC),
            turnTtlSec: Math.max(600, Number(src.turnTtlSec) || DEFAULT_TURN_TTL_SEC),
            binaries: (src.binaries && typeof src.binaries === 'object') ? src.binaries : {},
        };
    }

    function readConfig() {
        const ext = typeof readSettings === 'function' ? (readSettings() || {}) : localFallbackSettings;
        return normalizeSettings(ext);
    }

    async function writeConfig(patch = {}) {
        const cur = readConfig();
        const next = normalizeSettings({
            ...cur,
            ...(patch.tunnelBaseDomain !== undefined ? { tunnelBaseDomain: patch.tunnelBaseDomain } : {}),
            ...(patch.pikoConnectUrl !== undefined ? { pikoConnectUrl: patch.pikoConnectUrl } : {}),
            ...(patch.pikoAdminUrl !== undefined ? { pikoAdminUrl: patch.pikoAdminUrl } : {}),
            ...(patch.pikoAdminToken !== undefined ? { pikoAdminToken: patch.pikoAdminToken } : {}),
            ...(patch.turnHost !== undefined ? { turnHost: patch.turnHost } : {}),
            ...(patch.turnSharedSecret !== undefined ? { turnSharedSecret: patch.turnSharedSecret } : {}),
            ...(patch.jwtTtlSec !== undefined ? { jwtTtlSec: patch.jwtTtlSec } : {}),
            ...(patch.turnTtlSec !== undefined ? { turnTtlSec: patch.turnTtlSec } : {}),
            ...(patch.binaries && typeof patch.binaries === 'object' ? { binaries: { ...cur.binaries, ...patch.binaries } } : {}),
        });
        if (typeof writeSettings === 'function')
            await writeSettings(next);
        else
            localFallbackSettings = next;
        return next;
    }

    function getPublicConfig() {
        const cfg = readConfig();
        return {
            tunnelBaseDomain: cfg.tunnelBaseDomain,
            pikoConnectUrl: cfg.pikoConnectUrl || (cfg.tunnelBaseDomain ? `https://connect.${cfg.tunnelBaseDomain}` : ''),
            pikoAdminConfigured: Boolean(cfg.pikoAdminUrl),
            turnHost: cfg.turnHost || (cfg.tunnelBaseDomain ? `turn.${cfg.tunnelBaseDomain}` : ''),
            turnConfigured: Boolean((cfg.turnHost || cfg.tunnelBaseDomain) && cfg.turnSharedSecret),
            jwtTtlSec: cfg.jwtTtlSec,
            turnTtlSec: cfg.turnTtlSec,
            jwksKid: signingKeys.kid,
            binaries: Object.fromEntries(Object.entries(cfg.binaries || {}).map(([plat, b]) => [plat, {
                version: String(b?.version || ''),
                sha256: String(b?.sha256 || '').toLowerCase(),
                hasLocalFile: Boolean(b?.filePath && fs.existsSync(b.filePath)),
                url: String(b?.url || ''),
            }])),
        };
    }

    function getAdminConfig() {
        const cfg = readConfig();
        return {
            ...getPublicConfig(),
            pikoAdminUrl: cfg.pikoAdminUrl,
        };
    }

    function getJwks() {
        return {
            keys: [
                {
                    ...signingKeys.publicKeyJwk,
                    kid: signingKeys.kid,
                    alg: 'ES256',
                    use: 'sig',
                },
            ],
        };
    }

    function loadCatalogRows() {
        const rows = activeDb.prepare(`
            SELECT id, cid, owner, author, version, created, updated, body
            FROM objects
            WHERE cid = ? AND status = 'active'
            ORDER BY updated DESC
        `).all(catalogCid);
        const out = [];
        for (const r of rows) {
            const b = parseBody(r.body);
            const slug = normalizeSlug(b.slug);
            if (!slug)
                continue;
            out.push({
                objectId: r.id,
                owner: r.owner || r.author || '',
                version: Number(r.version) || 1,
                created: Number(r.created) || 0,
                updated: Number(r.updated) || 0,
                slug,
                serverId: String(b.serverId || ''),
                label: String(b.label || slug),
                accountId: String(b.accountId || ''),
                nodePublicKey: String(b.nodePublicKey || ''),
                nodeFingerprint: String(b.nodeFingerprint || ''),
                status: String(b.status || 'active'),
                operatorOverride: Boolean(b.operatorOverride),
                operatorBlocked: Boolean(b.operatorBlocked),
                licenseExpiresAt: b.licenseExpiresAt ? Number(b.licenseExpiresAt) : null,
                quarantineUntil: b.quarantineUntil ? Number(b.quarantineUntil) : null,
                agentVersion: String(b.agentVersion || ''),
                lastSeenAt: Number(b.lastSeenAt) || 0,
            });
        }
        return out;
    }

    function findRowBySlug(slug) {
        const clean = normalizeSlug(slug);
        if (!clean)
            return null;
        return loadCatalogRows().find(r => r.slug === clean) || null;
    }

    function upsertCatalogRecord(rec, now = Date.now()) {
        const cfg = readConfig();
        const slug = normalizeSlug(rec.slug);
        const existing = findRowBySlug(slug);
        const objectId = existing?.objectId || `tun_${slug}`;
        const owner = String(rec.owner || existing?.owner || rec.accountId || '');
        const publicUrl = cfg.tunnelBaseDomain ? `https://${slug}.${cfg.tunnelBaseDomain}` : '';
        const body = {
            slug,
            serverId: String(rec.serverId || existing?.serverId || ''),
            label: String(rec.label || existing?.label || slug),
            accountId: String(rec.accountId || existing?.accountId || ''),
            publicUrl,
            nodePublicKey: String(rec.nodePublicKey || existing?.nodePublicKey || ''),
            nodeFingerprint: String(rec.nodeFingerprint || existing?.nodeFingerprint || ''),
            status: String(rec.status || existing?.status || 'active'),
            operatorOverride: Boolean(rec.operatorOverride ?? existing?.operatorOverride),
            operatorBlocked: Boolean(rec.operatorBlocked ?? existing?.operatorBlocked),
            licenseExpiresAt: rec.licenseExpiresAt !== undefined ? rec.licenseExpiresAt : (existing?.licenseExpiresAt ?? null),
            quarantineUntil: rec.quarantineUntil !== undefined ? rec.quarantineUntil : (existing?.quarantineUntil ?? null),
            agentVersion: String(rec.agentVersion || existing?.agentVersion || ''),
            lastSeenAt: Number(rec.lastSeenAt ?? existing?.lastSeenAt ?? 0),
        };
        const bodyJson = JSON.stringify(body);
        if (existing) {
            const nextVer = existing.version + 1;
            activeDb.prepare(`
                UPDATE objects
                SET owner = ?, version = ?, updated = ?, body = ?
                WHERE id = ?
            `).run(owner, nextVer, now, bodyJson, objectId);
            activeDb.prepare(`
                INSERT OR REPLACE INTO object_versions (id, version, valid_from, author, status, body)
                VALUES (?, ?, ?, ?, 'active', ?)
            `).run(objectId, nextVer, now, owner, bodyJson);
        }
        else {
            activeDb.prepare(`
                INSERT INTO objects (id, cid, status, time, author, owner, place, unit, ext_of, version, created, updated, body)
                VALUES (?, ?, 'active', ?, ?, ?, NULL, NULL, NULL, 1, ?, ?, ?)
            `).run(objectId, catalogCid, now, owner, owner, now, now, bodyJson);
            activeDb.prepare(`
                INSERT OR REPLACE INTO object_versions (id, version, valid_from, author, status, body)
                VALUES (?, 1, 0, ?, 'active', ?)
            `).run(objectId, owner, bodyJson);
        }
        try {
            const rowidRow = activeDb.prepare('SELECT rowid FROM objects WHERE id = ?').get(objectId);
            if (rowidRow?.rowid) {
                const ftsText = [slug, body.serverId, body.label, body.accountId, publicUrl, body.status].filter(Boolean).join(' ');
                activeDb.prepare('DELETE FROM objects_fts WHERE rowid = ?').run(rowidRow.rowid);
                activeDb.prepare('INSERT INTO objects_fts (rowid, text) VALUES (?, ?)').run(rowidRow.rowid, ftsText);
            }
        }
        catch { /* fts отсутствует только в кастомных внешних моках */ }
        return formatRow(findRowBySlug(slug), cfg);
    }

    function deleteCatalogRecordBySlug(slug) {
        const existing = findRowBySlug(slug);
        if (!existing)
            return false;
        activeDb.prepare('DELETE FROM object_versions WHERE id = ?').run(existing.objectId);
        try {
            const rowidRow = activeDb.prepare('SELECT rowid FROM objects WHERE id = ?').get(existing.objectId);
            if (rowidRow?.rowid)
                activeDb.prepare('DELETE FROM objects_fts WHERE rowid = ?').run(rowidRow.rowid);
        }
        catch { /* fts не создан в минимальном тестовом режиме */ }
        activeDb.prepare('DELETE FROM objects WHERE id = ?').run(existing.objectId);
        return true;
    }

    function formatRow(row, cfg = readConfig()) {
        if (!row)
            return null;
        const base = cfg.tunnelBaseDomain;
        return {
            objectId: row.objectId,
            slug: row.slug,
            serverId: row.serverId,
            label: row.label || row.slug,
            ownerAccountId: row.accountId,
            ownerUid: row.owner,
            nodeFingerprint: row.nodeFingerprint,
            status: row.status,
            operatorOverride: Boolean(row.operatorOverride),
            operatorBlocked: Boolean(row.operatorBlocked),
            licenseExpiresAt: row.licenseExpiresAt || null,
            quarantineUntil: row.quarantineUntil || null,
            agentVersion: row.agentVersion || '',
            publicUrl: base ? `https://${row.slug}.${base}` : '',
            lastSeenAt: row.lastSeenAt || 0,
            createdAt: row.created || 0,
            updatedAt: row.updated || 0,
        };
    }

    /** Перевести просроченные подписки в 30-дневный карантин и освободить карантин после истечения 30 дней. */
    function sweepQuarantine(now = Date.now()) {
        const rows = loadCatalogRows();
        for (const row of rows) {
            if (row.operatorOverride)
                continue;
            if (row.status === 'quarantine' && row.quarantineUntil && Number(row.quarantineUntil) < now) {
                deleteCatalogRecordBySlug(row.slug);
                continue;
            }
            if (row.status === 'active' && row.licenseExpiresAt) {
                const graceEnd = Number(row.licenseExpiresAt) + MODULE_GRACE_MS;
                if (now > graceEnd) {
                    const qUntil = graceEnd + SLUG_QUARANTINE_MS;
                    if (now > qUntil) {
                        deleteCatalogRecordBySlug(row.slug);
                    }
                    else {
                        upsertCatalogRecord({ ...row, status: 'quarantine', quarantineUntil: qUntil }, now);
                    }
                }
            }
        }
    }

    function generateAutoSlug(serverId = '', nodeFingerprint = '') {
        const seed = crypto.createHash('sha256')
            .update(`${serverId}:${nodeFingerprint}`)
            .digest('hex')
            .slice(0, 8);
        const base = `srv-${seed}`;
        const existing = findRowBySlug(base);
        if (!existing || existing.serverId === serverId)
            return base;
        return `srv-${seed}-${crypto.randomBytes(2).toString('hex')}`;
    }

    async function kickPikoEndpoint(slug) {
        // В Piko v0.10.x нет admin-эндпоинта принудительного разрыва upstream-соединения.
        // Отзыв доступа обеспечивается двумя механизмами:
        //  1) Piko сам отключает upstream по истечении JWT (disable_disconnect_on_expiry: false);
        //  2) клиентский менеджер /PLUGINS/tunnel останавливает агент при отказе в продлении сессии.
        // Здесь только проверяем фактическое состояние endpoint через admin status API (HS256 JWT).
        const cfg = readConfig();
        const revocation = { mechanism: 'jwt_expiry', maxDelaySec: cfg.jwtTtlSec };
        if (!cfg.pikoAdminUrl || !cfg.pikoAdminToken || typeof fetchImpl !== 'function')
            return { attempted: false, ok: false, connected: null, revocation };
        try {
            const nowSec = Math.floor(Date.now() / 1000);
            const head = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
            const body = base64UrlEncode(JSON.stringify({ iss: 'work-tunnel-hub', iat: nowSec, exp: nowSec + 60 }));
            const sig = crypto.createHmac('sha256', cfg.pikoAdminToken).update(`${head}.${body}`).digest('base64url');
            const res = await fetchImpl(`${cfg.pikoAdminUrl}/status/upstream/endpoints`, {
                headers: { Authorization: `Bearer ${head}.${body}.${sig}` },
            });
            if (!res?.ok)
                return { attempted: true, ok: false, connected: null, status: res?.status || 0, revocation };
            const map = await res.json().catch(() => null);
            // Piko возвращает map[endpointID]count подключённых upstream.
            const connected = (map && typeof map === 'object' && !Array.isArray(map))
                ? Number(map[slug]) > 0
                : null;
            return { attempted: true, ok: true, connected, revocation };
        }
        catch (err) {
            return { attempted: true, ok: false, connected: null, error: String(err?.message || err), revocation };
        }
    }

    function isOwnedBy(row, ownerAccountId = '', ownerUid = '') {
        if (!row)
            return false;
        if (ownerAccountId && row.accountId && row.accountId === ownerAccountId)
            return true;
        if (ownerUid && row.owner && row.owner === ownerUid)
            return true;
        return false;
    }

    async function reserveOrSwitchSlug({
        ownerAccountId,
        ownerUid = '',
        serverId,
        requestedSlug = '',
        label = '',
        nodePublicKey = '',
        nodeFingerprint = '',
        licenseExpiresAt = null,
        now = Date.now(),
    }) {
        if (!ownerAccountId && !ownerUid)
            throw Object.assign(new Error('Не указан аккаунт владельца (ownerAccountId)'), { statusCode: 401 });
        if (!serverId)
            throw Object.assign(new Error('Не указан идентификатор сервера (serverId)'), { statusCode: 400 });

        sweepQuarantine(now);

        const all = loadCatalogRows();
        const prevByServer = all.find(r => r.serverId === serverId && isOwnedBy(r, ownerAccountId, ownerUid)) || null;
        let slug = normalizeSlug(requestedSlug);
        if (!slug) {
            slug = prevByServer ? prevByServer.slug : generateAutoSlug(serverId, nodeFingerprint);
        }
        const check = validateSlug(slug);
        if (!check.ok)
            throw Object.assign(new Error(check.error), { statusCode: 400 });

        const existing = findRowBySlug(slug);
        if (existing && !isOwnedBy(existing, ownerAccountId, ownerUid)) {
            if (existing.status === 'quarantine' && existing.quarantineUntil && Number(existing.quarantineUntil) >= now) {
                throw Object.assign(
                    new Error(`Поддомен «${slug}» удерживается в 30-дневном карантине за прежним владельцем`),
                    { statusCode: 409, code: 'SLUG_IN_QUARANTINE' },
                );
            }
            throw Object.assign(new Error(`Поддомен «${slug}» уже занят другим сервером`), { statusCode: 409, code: 'SLUG_TAKEN' });
        }
        if (existing && existing.status === 'suspended') {
            // Rename/переподтверждение ДОПУСТИМО только для собственной прежней записи сервера;
            // переход на чужую (или иного сервера того же владельца) suspended-запись запрещён,
            // чтобы не разрушить прежнюю запись сервера. Операторская блокировка запрещает всегда.
            const ownPrev = Boolean(prevByServer && prevByServer.slug === existing.slug);
            if (existing.operatorBlocked || !ownPrev) {
                throw Object.assign(new Error(`Туннель «${slug}» заблокирован оператором`), { statusCode: 403, code: 'TUNNEL_SUSPENDED' });
            }
        }
        if (prevByServer && prevByServer.status === 'suspended' && prevByServer.operatorBlocked) {
            throw Object.assign(new Error(`Туннель «${prevByServer.slug}» заблокирован оператором`), { statusCode: 403, code: 'TUNNEL_SUSPENDED' });
        }
        // Собственная suspended (без операторской блокировки) переименовывается/переподтверждается с сохранением
        // статуса; реактивацию выполняет licensing через setTunnelStatus по подписке.
        const keepSuspended = Boolean((existing && existing.status === 'suspended') || (prevByServer && prevByServer.status === 'suspended'));

        // Прежний поддомен этого сервера освобождается при любой смене имени, включая
        // перенос имени, уже закреплённого за другим сервером того же владельца:
        // у serverId должна оставаться ровно одна активная запись реестра.
        if (prevByServer && prevByServer.slug !== slug) {
            deleteCatalogRecordBySlug(prevByServer.slug);
            await kickPikoEndpoint(prevByServer.slug);
        }

        if (existing) {
            return upsertCatalogRecord({
                ...existing,
                slug,
                serverId,
                accountId: ownerAccountId || existing.accountId,
                owner: ownerUid || existing.owner || ownerAccountId,
                label: label || existing.label,
                nodePublicKey: nodePublicKey || existing.nodePublicKey,
                nodeFingerprint: nodeFingerprint || existing.nodeFingerprint,
                status: keepSuspended ? 'suspended' : 'active',
                quarantineUntil: null,
                licenseExpiresAt: licenseExpiresAt ?? existing.licenseExpiresAt,
            }, now);
        }

        return upsertCatalogRecord({
            slug,
            serverId,
            label: label || slug,
            accountId: ownerAccountId,
            owner: ownerUid || ownerAccountId,
            nodePublicKey,
            nodeFingerprint,
            status: keepSuspended ? 'suspended' : 'active',
            operatorOverride: false,
            licenseExpiresAt,
            quarantineUntil: null,
            agentVersion: '',
            lastSeenAt: 0,
        }, now);
    }

    async function issueSession({
        ownerAccountId,
        ownerUid = '',
        serverId,
        nodePublicKey,
        timestamp,
        signature,
        requestedSlug = '',
        label = '',
        moduleLicense = null,
        platform = '',
        agentVersion = '',
        authorityKeysOverride = null,
        now = Date.now(),
    } = {}) {
        const sigRes = verifySessionRequestSignature({
            serverId,
            requestedSlug,
            timestamp,
            nodePublicKey,
            signature,
            now,
        });
        if (!sigRes.ok)
            throw Object.assign(new Error(sigRes.error), { statusCode: 401, code: 'INVALID_NODE_SIGNATURE' });

        const nodeFingerprint = fingerprintOfEd25519(nodePublicKey);
        sweepQuarantine(now);

        const currentByServer = loadCatalogRows().find(r => r.serverId === serverId) || null;
        if (currentByServer && currentByServer.status === 'suspended') {
            throw Object.assign(new Error(`Туннель «${currentByServer.slug}» приостановлен (подписка или оператор)`), { statusCode: 403, code: 'TUNNEL_SUSPENDED' });
        }

        const hasOperatorOverride = Boolean(currentByServer && currentByServer.operatorOverride && isOwnedBy(currentByServer, ownerAccountId, ownerUid));
        let licEval = { valid: true, grace: false, trial: false, expiresAt: null, graceUntil: null };
        if (!hasOperatorOverride) {
            licEval = evaluateTunnelModuleLicense(moduleLicense, {
                authorityPublicKeys: authorityKeysOverride || authorityPublicKeys,
                ownerAccountId,
                nodeFingerprint,
                expectedModuleId: 'tunnel',
                now,
            });
            if (!licEval.valid) {
                if (licEval.expired && currentByServer && isOwnedBy(currentByServer, ownerAccountId, ownerUid)) {
                    const qUntil = (Number(licEval.graceUntil) || now) + SLUG_QUARANTINE_MS;
                    upsertCatalogRecord({
                        ...currentByServer,
                        status: 'quarantine',
                        quarantineUntil: qUntil,
                    }, now);
                    await kickPikoEndpoint(currentByServer.slug);
                }
                throw Object.assign(new Error(licEval.reason || 'Нет действующей лицензии плагина tunnel'), { statusCode: 402, code: 'LICENSE_REQUIRED' });
            }
        }

        const cfg = readConfig();
        if (!cfg.tunnelBaseDomain)
            throw Object.assign(new Error('На сервере поддержки ещё не настроен базовый домен туннелей (tunnelBaseDomain)'), { statusCode: 503 });

        const record = await reserveOrSwitchSlug({
            ownerAccountId,
            ownerUid,
            serverId,
            requestedSlug,
            label,
            nodePublicKey,
            nodeFingerprint,
            // Срок как backstop-очистка осиротевших записей (sweep: active→grace→quarantine→30d); suspended и
            // записи без срока sweep не трогает — истечение подписки ведёт licensing через suspended.
            licenseExpiresAt: licEval.expiresAt,
            now,
        });

        const updated = upsertCatalogRecord({
            ...findRowBySlug(record.slug),
            lastSeenAt: now,
            agentVersion: agentVersion || record.agentVersion,
        }, now);

        const nowSec = Math.floor(Number(now) / 1000);
        const expSec = nowSec + cfg.jwtTtlSec;
        const jwt = signEs256Jwt({
            iss: issuer,
            sub: serverId,
            owner: ownerAccountId,
            iat: nowSec,
            nbf: nowSec - 15,
            exp: expSec,
            jti: 'tjwt_' + crypto.randomBytes(10).toString('hex'),
            piko: {
                endpoints: [updated.slug],
            },
        }, signingKeys);

        const effectiveTurnHost = cfg.turnHost || `turn.${cfg.tunnelBaseDomain}`;
        const iceServers = buildTurnIceServers({
            turnHost: effectiveTurnHost,
            turnSharedSecret: cfg.turnSharedSecret,
            serverId,
            now,
            ttlSec: cfg.turnTtlSec,
        });

        const connectUrl = cfg.pikoConnectUrl || `https://connect.${cfg.tunnelBaseDomain}`;
        const binInfo = platform && cfg.binaries?.[platform]
            ? {
                platform,
                version: String(cfg.binaries[platform].version || ''),
                sha256: String(cfg.binaries[platform].sha256 || '').toLowerCase(),
                downloadPath: `/api/tunnel/binary/${encodeURIComponent(platform)}`,
            }
            : null;

        return {
            ok: true,
            slug: updated.slug,
            publicUrl: `https://${updated.slug}.${cfg.tunnelBaseDomain}`,
            connectUrl,
            jwt,
            expiresAt: expSec * 1000,
            grace: Boolean(licEval.grace),
            graceUntil: licEval.graceUntil || null,
            iceServers,
            binary: binInfo,
        };
    }

    function listTunnels({ ownerAccountId = '', ownerUid = '' } = {}) {
        sweepQuarantine();
        const cfg = readConfig();
        const rows = loadCatalogRows();
        const filtered = (ownerAccountId || ownerUid)
            ? rows.filter(r => isOwnedBy(r, ownerAccountId, ownerUid))
            : rows;
        return filtered.map(r => formatRow(r, cfg));
    }

    async function releaseSlug({ ownerAccountId = '', ownerUid = '', slug, isAdmin = false } = {}) {
        const clean = normalizeSlug(slug);
        const row = findRowBySlug(clean);
        if (!row)
            throw Object.assign(new Error(`Туннель «${clean}» не найден`), { statusCode: 404 });
        if (!isAdmin && !isOwnedBy(row, ownerAccountId, ownerUid))
            throw Object.assign(new Error('Нет прав на управление чужим туннелем'), { statusCode: 403 });
        deleteCatalogRecordBySlug(clean);
        const kick = await kickPikoEndpoint(clean);
        return { ok: true, slug: clean, kicked: kick.ok, revocation: kick.revocation };
    }

    async function setTunnelStatus({ slug, status, operatorOverride = undefined, operatorBlocked = undefined, quarantineDays = 30, now = Date.now() } = {}) {
        const clean = normalizeSlug(slug);
        const row = findRowBySlug(clean);
        if (!row)
            throw Object.assign(new Error(`Туннель «${clean}» не найден`), { statusCode: 404 });
        const allowed = ['active', 'suspended', 'quarantine'];
        const nextStatus = status ? String(status).toLowerCase() : row.status;
        if (!allowed.includes(nextStatus))
            throw Object.assign(new Error(`Недопустимый статус: ${nextStatus}`), { statusCode: 400 });
        const nextOverride = operatorOverride !== undefined ? Boolean(operatorOverride) : row.operatorOverride;
        // Явный признак операторской блокировки: операторский «Блок» ставит true, «Вкл»/active снимает;
        // licensing (без параметра) сохраняет текущее значение и не перебивает операторскую блокировку.
        const nextBlocked = operatorBlocked !== undefined
            ? Boolean(operatorBlocked)
            : (nextStatus === 'active' ? false : Boolean(row.operatorBlocked));
        const qUntil = nextStatus === 'quarantine'
            ? now + Math.max(1, Number(quarantineDays) || 30) * 24 * 60 * 60 * 1000
            : null;
        const saved = upsertCatalogRecord({
            ...row,
            status: nextStatus,
            operatorOverride: nextOverride,
            operatorBlocked: nextBlocked,
            quarantineUntil: qUntil,
        }, now);
        let kick = { attempted: false, ok: false, revocation: { mechanism: 'jwt_expiry', maxDelaySec: readConfig().jwtTtlSec } };
        if (nextStatus !== 'active')
            kick = await kickPikoEndpoint(clean);
        return {
            ok: true,
            tunnel: saved,
            kick,
            revocation: kick.revocation,
        };
    }

    function grantOperatorTunnel({ slug, serverId, ownerAccountId, ownerUid = '', label = '', now = Date.now() } = {}) {
        const check = validateSlug(slug);
        if (!check.ok)
            throw Object.assign(new Error(check.error), { statusCode: 400 });
        if (!serverId || !ownerAccountId)
            throw Object.assign(new Error('Укажите serverId и ownerAccountId'), { statusCode: 400 });
        const existing = findRowBySlug(check.slug);
        const saved = upsertCatalogRecord({
            ...(existing || {}),
            slug: check.slug,
            serverId: String(serverId),
            accountId: String(ownerAccountId),
            owner: ownerUid || existing?.owner || String(ownerAccountId),
            label: String(label || existing?.label || check.slug),
            status: 'active',
            operatorOverride: true,
            operatorBlocked: false,
            quarantineUntil: null,
        }, now);
        return { ok: true, tunnel: saved };
    }

    function stats() {
        sweepQuarantine();
        const all = loadCatalogRows();
        const recentThreshold = Date.now() - 2 * 3600_000;
        return {
            total: all.length,
            active: all.filter(r => r.status === 'active').length,
            onlineRecent: all.filter(r => r.status === 'active' && Number(r.lastSeenAt) >= recentThreshold).length,
            quarantine: all.filter(r => r.status === 'quarantine').length,
            suspended: all.filter(r => r.status === 'suspended').length,
            overrides: all.filter(r => Boolean(r.operatorOverride)).length,
        };
    }

    function getBinaryManifest() {
        const cfg = readConfig();
        const items = {};
        for (const plat of SUPPORTED_PLATFORMS) {
            const b = cfg.binaries?.[plat];
            if (!b?.sha256)
                continue;
            items[plat] = {
                platform: plat,
                version: String(b.version || ''),
                sha256: String(b.sha256 || '').toLowerCase(),
                downloadPath: `/api/tunnel/binary/${plat}`,
            };
        }
        return { ok: true, platforms: items };
    }

    function resolveBinary(platform = '') {
        const plat = String(platform || '').trim().toLowerCase();
        if (!SUPPORTED_PLATFORMS.includes(plat))
            throw Object.assign(new Error(`Неподдерживаемая платформа: ${plat}`), { statusCode: 400 });
        const cfg = readConfig();
        const entry = cfg.binaries?.[plat];
        if (!entry || !entry.sha256)
            throw Object.assign(new Error(`Бинарник агента piko для платформы ${plat} ещё не загружен на сервер`), { statusCode: 404 });
        if (entry.filePath && fs.existsSync(entry.filePath)) {
            return {
                mode: 'file',
                filePath: path.resolve(entry.filePath),
                sha256: String(entry.sha256).toLowerCase(),
                version: String(entry.version || ''),
                fileName: plat.startsWith('win32') ? 'piko.exe' : 'piko',
            };
        }
        if (entry.url && /^https?:\/\//i.test(entry.url)) {
            return {
                mode: 'redirect',
                url: String(entry.url),
                sha256: String(entry.sha256).toLowerCase(),
                version: String(entry.version || ''),
            };
        }
        throw Object.assign(new Error(`Файл бинарника piko (${plat}) недоступен на сервере`), { statusCode: 404 });
    }

    /** Загрузить бинарник агента piko (base64) в #system/binaries и обновить манифест. */
    async function uploadBinary({ platform = '', version = '', dataB64 = '' } = {}) {
        const plat = String(platform || '').trim().toLowerCase();
        if (!SUPPORTED_PLATFORMS.includes(plat))
            throw Object.assign(new Error(`Неподдерживаемая платформа: ${plat}`), { statusCode: 400 });
        const raw = String(dataB64 || '');
        if (!raw)
            throw Object.assign(new Error('Не передано содержимое бинарника (dataB64)'), { statusCode: 400 });
        if (raw.length > 96 * 1024 * 1024)
            throw Object.assign(new Error('Бинарник слишком большой (лимит 72 МБ)'), { statusCode: 413 });
        const buf = Buffer.from(raw, 'base64');
        if (!buf.length || buf.length > 72 * 1024 * 1024)
            throw Object.assign(new Error('Некорректный размер бинарника'), { statusCode: 400 });
        const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
        const binDir = path.join(dataDir, 'binaries');
        fs.mkdirSync(binDir, { recursive: true });
        const fileName = plat.startsWith('win32') ? 'piko.exe' : `piko-${plat}`;
        const filePath = path.join(binDir, fileName);
        const tmp = `${filePath}.tmp-${process.pid}`;
        fs.writeFileSync(tmp, buf, { mode: 0o755 });
        fs.renameSync(tmp, filePath);
        await writeConfig({
            binaries: {
                [plat]: { version: String(version || ''), sha256, filePath },
            },
        });
        return { ok: true, platform: plat, version: String(version || ''), sha256, size: buf.length };
    }

    function close() {
        if (ownsDb && activeDb)
            activeDb.close();
    }

    return {
        db: activeDb,
        close,
        signingKeys,
        getJwks,
        getPublicConfig,
        getAdminConfig,
        writeConfig,
        issueSession,
        reserveOrSwitchSlug,
        releaseSlug,
        listTunnels,
        setTunnelStatus,
        grantOperatorTunnel,
        stats,
        getBinaryManifest,
        resolveBinary,
        uploadBinary,
        sweepQuarantine,
    };
}
