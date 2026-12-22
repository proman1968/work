/**
 * Центр экосистемы WORK HUB: миграция исходного хранилища лицензионного сервера
 * в проект WORK HUB, единая проекция данных в work.db проекта, маршруты виртуальных хостов
 * и шаблоны reverse-proxy.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {
    readHttpRoutesConfig,
    writeHttpRoutesConfig,
} from '../../host/http-routes.js';

import { PORT as WORK_PORT } from '../../host/config.js';

export const WORK_HUB_PROTOCOL = 'WORK-HUB-v1';
export const WORK_HUB_PRIMARY_HOST = 'license.odant.org';
export const WORK_HUB_LANDING_HOST = 'work.odant.org';
export const WORK_HUB_ALIAS_HOSTS = Object.freeze([
    'work.odant.org',
    'license.odant.org',
    'support.odant.org',
    'market.odant.org',
    'billing.odant.org',
]);

const HUB_OBSOLETE_PAGES = new Set(['cabinet', 'showcase', 'catalog']);
const HUB_OBSOLETE_ROUTE_IDS = new Set([
    'work-cabinet', 'support-root', 'support-cabinet', 'marketplace-showcase', 'market-root',
    'nodes-registry-catalog', 'billing-host', 'billing-root',
]);
const HUB_ALIAS_API_HOSTS = new Set(['support.odant.org', 'market.odant.org', 'billing.odant.org']);

/** Маршрут удалённой публичной страницы/прежнего активатора, подлежащий очистке при миграции. */
function isObsoleteHubRoute(route) {
    const id = String(route?.id || '');
    if (HUB_OBSOLETE_ROUTE_IDS.has(id) || HUB_OBSOLETE_PAGES.has(String(route?.page || '')))
        return true;
    // Корневые HTML-маршруты прежних алиас-доменов (кроме landing) больше не публикуются
    const host = String(route?.host || '').trim().toLowerCase();
    return HUB_ALIAS_API_HOSTS.has(host) && String(route?.pathPrefix || '/') === '/' && route?.page !== 'landing';
}

const DAY_MS = 24 * 60 * 60 * 1000;

function safeReadJson(file) {
    try {
        return JSON.parse(fs.readFileSync(file, 'utf-8'));
    }
    catch {
        return null;
    }
}

function verifyAuthorityKeyPair(keyObj) {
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
        const probe = Buffer.from('work-hub-migration-key-verify', 'utf-8');
        const sig = crypto.sign(null, probe, priv);
        return { ok: crypto.verify(null, probe, pub, sig), error: '' };
    }
    catch (err) {
        return { ok: false, error: String(err?.message || err) };
    }
}

async function initItem(item) {
    if (!item)
        return null;
    await Promise.resolve(item.init).catch(() => null);
    return item;
}

async function childrenOf(item) {
    if (!item)
        return [];
    const raw = await Promise.resolve(item.children).catch(() => []);
    return Array.isArray(raw) ? raw : [];
}

/** Найти узел проекта WORK HUB по метаданным (без привязки к пути). */
export async function findWorkHubProject(rootItem = globalThis.WORK, projectPath = '') {
    if (!rootItem)
        return null;
    if (projectPath) {
        const direct = await rootItem.get_item?.(projectPath).catch(() => null);
        const item = Array.isArray(direct) ? direct.at(-1) : direct;
        if (item)
            return initItem(item);
    }
    if (rootItem.DATA?.workHub === true)
        return initItem(rootItem);
    const roots = await childrenOf(rootItem);
    for (const branch of roots) {
        if (!branch)
            continue;
        await initItem(branch);
        if (branch.DATA?.workHub === true)
            return branch;
        if (branch.DATA?.isRole === true)
            continue;
        const kids = await childrenOf(branch);
        for (const child of kids) {
            if (!child)
                continue;
            await initItem(child);
            if (child.DATA?.workHub === true)
                return child;
        }
    }
    return null;
}

/** Найти дочерний плагин проекта WORK HUB по метаданному признаку. */
export async function findProjectHubItem(projectItem, flag) {
    const kids = await childrenOf(projectItem);
    for (const kid of kids) {
        if (!kid)
            continue;
        await initItem(kid);
        if (kid.DATA?.[flag] === true)
            return kid;
    }
    return null;
}

async function resolveHubTargets(projectItem) {
    const flags = {
        landing: 'publicPage',
        licensing: 'licensingHub',
        billing: 'billingHub',
        marketplace: 'marketplaceHub',
        support: 'supportHubPlugin',
        nodes: 'nodesRegistryHub',
    };
    const targets = {};
    for (const [key, flag] of Object.entries(flags)) {
        const item = await findProjectHubItem(projectItem, flag);
        if (item?.path)
            targets[key] = item.path;
    }
    if (projectItem?.path) {
        if (!targets.licensing)
            targets.licensing = `${projectItem.path}/licensing`;
        if (!targets.billing)
            targets.billing = `${projectItem.path}/billing`;
        if (!targets.marketplace)
            targets.marketplace = `${projectItem.path}/marketplace`;
        if (!targets.support)
            targets.support = `${projectItem.path}/support`;
        if (!targets.landing)
            targets.landing = `${projectItem.path}/landing`;
        if (!targets.nodes)
            targets.nodes = `${projectItem.path}/nodes_registry`;
    }
    return targets;
}

const API_GROUPS = Object.freeze({
    licensing: ['/api/license', '/api/orders', '/api/payments', '/api/auth', '/api/cabinet', '/api/catalog', '/api/quote', '/api/oferta', '/api/partners', '/pay/sandbox'],
    billing: ['/api/billing', '/api/wallet'],
    marketplace: ['/api/marketplace'],
    support: ['/api/support', '/api/tickets', '/api/bots', '/api/remote-relay', '/api/agent'],
    nodes: ['/api/network'],
});

function routeId(hostKey, prefix) {
    const norm = String(prefix || '/').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'root';
    return `workhub-${hostKey}-${norm}`.slice(0, 64);
}

function makeRoute({ id, host, pathPrefix, target, handler = 'handlers/http/index.js', page = '' }) {
    return {
        id,
        host,
        pathPrefix,
        target,
        handler,
        ...(page ? { page } : {}),
        enabled: true,
        isolateSession: true,
    };
}

/**
 * Сформировать таблицу маршрутов виртуальных хостов WORK HUB:
 *   work.odant.org        / -> landing, API-префиксы -> профильные плагины;
 *   license.odant.org     API-префиксы -> профильные плагины (основной хост WORK);
 *   support/market/billing -> алиасы.
 */
export async function buildWorkHubRoutes(projectItem, opts = {}) {
    const targets = opts.targets || await resolveHubTargets(projectItem);
    const hosts = {
        landing: WORK_HUB_LANDING_HOST,
        primary: WORK_HUB_PRIMARY_HOST,
        support: opts.supportHost || 'support.odant.org',
        marketplace: opts.marketplaceHost || 'market.odant.org',
        billing: opts.billingHost || 'billing.odant.org',
    };
    const routes = [];
    const seen = new Set();
    const add = (hostKey, host, prefix, target, page = '') => {
        if (!target || !host)
            return;
        const id = routeId(hostKey, prefix);
        const key = `${host}|${prefix}`;
        if (seen.has(key))
            return;
        seen.add(key);
        routes.push(makeRoute({ id, host, pathPrefix: prefix, target, page }));
    };

    // Публичным остаётся только landing (work.odant.org) и API-алиасы /api/*.
    // Корень license.odant.org (интерфейс WORK) публичные страницы не перехватывает:
    // на нём открывается интерфейс WORK, в том числе «Личный кабинет» через portalPath.
    add('work', hosts.landing, '/', targets.landing, 'landing');
    for (const [group, prefixes] of Object.entries(API_GROUPS)) {
        for (const prefix of prefixes) {
            if (group === 'billing' && prefix === '/api/wallet' && !targets.billing)
                continue;
            add('work', hosts.landing, prefix, targets[group]);
        }
    }
    // Основной хост WORK HUB: публичные API профильных плагинов
    for (const [group, prefixes] of Object.entries(API_GROUPS)) {
        for (const prefix of prefixes)
            add('primary', hosts.primary, prefix, targets[group]);
    }
    // Алиасы прежних доменов — только тихие API-маршруты, без публичных страниц
    for (const prefix of API_GROUPS.licensing)
        add('support', hosts.support, prefix, targets.licensing);
    for (const prefix of [...API_GROUPS.support, ...API_GROUPS.billing, ...API_GROUPS.marketplace, ...API_GROUPS.nodes])
        add('support', hosts.support, prefix, targets[prefix === '/api/network' ? 'nodes' : prefix === '/api/marketplace' ? 'marketplace' : prefix === '/api/billing' || prefix === '/api/wallet' ? 'billing' : 'support']);
    for (const prefix of API_GROUPS.marketplace)
        add('market', hosts.marketplace, prefix, targets.marketplace);
    for (const prefix of ['/api/wallet', '/api/billing'])
        add('market', hosts.marketplace, prefix, targets.billing);
    for (const prefix of API_GROUPS.billing)
        add('billing', hosts.billing, prefix, targets.billing);
    return routes;
}

/** Шаблоны reverse-proxy (nginx и Caddy) с сохранением Host, WebSocket и потоковой отдачей. */
export function buildReverseProxyTemplates({
    upstream = `127.0.0.1:${WORK_PORT || 8001}`,
    primaryHost = WORK_HUB_PRIMARY_HOST,
    httpPort = 80,
    httpsPort = 443,
} = {}) {
    const hosts = `${primaryHost} work.odant.org market.odant.org support.odant.org billing.odant.org`;
    const nginx = `# WORK HUB reverse-proxy (nginx). Путь: /etc/nginx/sites-available/work-hub.conf
map $http_upgrade $connection_upgrade_workhub {
    default upgrade;
    ''      close;
}

server {
    listen ${httpPort};
    listen [::]:${httpPort};
    server_name ${hosts};
    return 301 https://$host$request_uri;
}

server {
    listen ${httpsPort} ssl http2;
    listen [::]:${httpsPort} ssl http2;
    server_name ${hosts};
    # ssl_certificate / ssl_certificate_key — wildcard-сертификат *.odant.org

    client_max_body_size 0;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-Forwarded-Host $host;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection $connection_upgrade_workhub;

    # Потоковая отдача тяжёлых пакетов моделей и докачка по Range без буферизации
    proxy_buffering off;
    proxy_request_buffering off;
    proxy_read_timeout 3600s;
    proxy_send_timeout 3600s;

    location / {
        proxy_pass http://${upstream};
    }
}
`;
    const httpHosts = [primaryHost, 'work.odant.org', 'market.odant.org', 'support.odant.org', 'billing.odant.org']
        .map(h => `http://${h}`)
        .join(', ');
    const caddy = `# WORK HUB reverse-proxy (Caddyfile)
${httpHosts} {
    redir https://{host}{uri} permanent
}

${hosts.replace(/ /g, ', ')} {
    reverse_proxy ${upstream} {
        header_up Host {host}
        header_up X-Real-IP {remote_host}
        header_up X-Forwarded-For {remote_host}
        header_up X-Forwarded-Proto {scheme}
        header_up X-Forwarded-Host {host}
        flush_interval -1
    }
    request_body {
        max_size 0
    }
}
`;
    return { nginx, caddy };
}

/** Записать шаблоны reverse-proxy в каталог deploy/ (для чеклиста переключения). */
export function writeReverseProxyTemplates(rootDir = process.cwd(), opts = {}) {
    const templates = buildReverseProxyTemplates(opts);
    const dir = path.join(rootDir, 'deploy');
    fs.mkdirSync(dir, { recursive: true });
    const nginxFile = path.join(dir, 'work-hub.nginx.conf');
    const caddyFile = path.join(dir, 'work-hub.Caddyfile');
    fs.writeFileSync(nginxFile, templates.nginx, 'utf-8');
    fs.writeFileSync(caddyFile, templates.caddy, 'utf-8');
    return { ...templates, nginxFile, caddyFile };
}

function addNpxLicenseCandidates(out, npxDir) {
    try {
        if (!npxDir || !fs.existsSync(npxDir))
            return;
        for (const ent of fs.readdirSync(npxDir, { withFileTypes: true })) {
            if (!ent.isDirectory())
                continue;
            const dataDir = path.join(npxDir, ent.name, 'node_modules', 'work-license-server', 'data');
            if (fs.existsSync(dataDir))
                out.push(dataDir);
        }
    }
    catch { /* каталог кэша недоступен */ }
}

/** Найти папку с исходными данными лицензионного сервера (локально, включая кэш npx и домашнее зеркало). */
export function resolveSourceDataDir(rootDir = process.cwd(), explicit = '') {
    const candidates = [];
    if (explicit)
        candidates.push(explicit);
    if (process.env.WORK_LICENSE_DATA_DIR)
        candidates.push(process.env.WORK_LICENSE_DATA_DIR);
    const home = os.homedir();
    if (home)
        candidates.push(path.join(home, '.odant-work-license', 'data'));
    if (process.platform !== 'win32') {
        const homeRoot = path.join('/', 'home');
        try {
            if (fs.existsSync(homeRoot)) {
                for (const ent of fs.readdirSync(homeRoot, { withFileTypes: true })) {
                    if (ent.isDirectory())
                        candidates.push(path.join(homeRoot, ent.name, '.odant-work-license', 'data'));
                }
            }
        }
        catch { /* /home недоступен */ }
    }
    candidates.push(
        path.join(rootDir, 'license-server', 'data'),
        path.join(rootDir, 'data'),
        path.join(rootDir, '#system', 'license-server'),
    );
    if (home) {
        addNpxLicenseCandidates(candidates, path.join(home, '.npm', '_npx'));
        addNpxLicenseCandidates(candidates, path.join(home, '.npm-cache', '_npx'));
    }
    if (process.env.LOCALAPPDATA)
        addNpxLicenseCandidates(candidates, path.join(process.env.LOCALAPPDATA, 'npm-cache', '_npx'));
    if (process.env.APPDATA) {
        addNpxLicenseCandidates(candidates, path.join(process.env.APPDATA, 'npm-cache', '_npx'));
        candidates.push(path.join(process.env.APPDATA, 'npm', 'node_modules', 'work-license-server', 'data'));
    }
    for (const dir of candidates) {
        if (!dir)
            continue;
        const abs = path.resolve(dir);
        if (fs.existsSync(abs) && (fs.existsSync(path.join(abs, 'store.json')) || fs.existsSync(path.join(abs, 'authority-key.json'))))
            return abs;
    }
    return '';
}

/**
 * Забрать состояние лицензионного сервера через его API:
 *   POST /api/admin/login -> токен администратора /admin
 *   GET  /api/admin/backup/export -> { state, dataDir, authorityPublicKey }
 */
export async function fetchRemoteLicenseBackup({
    remoteUrl = '',
    adminLogin = '',
    adminPassword = '',
    adminToken = '',
    fetchImpl = globalThis.fetch,
} = {}) {
    const base = String(remoteUrl || '').trim().replace(/\/+$/, '');
    if (!base)
        throw new Error('Не указан адрес сервера поддержки (remoteUrl)');
    if (typeof fetchImpl !== 'function')
        throw new Error('fetch недоступен на сервере');
    let token = String(adminToken || '').trim();
    if (!token) {
        if (!adminLogin || !adminPassword)
            throw new Error('Для подключения к работающему серверу по API укажите логин и пароль администратора /admin');
        const loginRes = await fetchImpl(`${base}/api/admin/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ login: adminLogin, password: adminPassword }),
        });
        const loginData = await loginRes.json().catch(() => ({}));
        if (!loginRes.ok || !loginData?.token)
            throw new Error(`Не удалось войти в /admin на ${base}: ${loginData?.error || loginRes.status}`);
        token = String(loginData.token);
    }
    const res = await fetchImpl(`${base}/api/admin/backup/export`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}` },
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok)
        throw new Error(`Сервер ${base} не отдал резервную копию: ${data?.error || res.status}`);
    const state = data?.state && typeof data.state === 'object' ? data.state : (data?.users || data?.licenses ? data : null);
    if (!state)
        throw new Error(`Сервер ${base} вернул некорректный формат резервной копии`);
    return {
        remoteUrl: base,
        dataDir: String(data?.dataDir || ''),
        authorityPublicKey: String(data?.authorityPublicKey || ''),
        counts: data?.counts || null,
        state,
    };
}

function keyOfEntity(entity, record, index = 0) {
    if (!record || typeof record !== 'object')
        return String(index);
    // У объектов из work.db бизнес-поля лежат в body; у плоских записей проекции — на верхнем уровне.
    const body = record.body && typeof record.body === 'object' && !Array.isArray(record.body) ? record.body : null;
    const r = body
        ? { ...body, ...Object.fromEntries(Object.entries(record).filter(([k, v]) => k !== 'body' && v !== undefined && v !== null && v !== '')) }
        : record;
    switch (entity) {
        case 'clients': return String(r.accountId || r.email || record.id || index);
        case 'servers': return String(r.serverId || r.licenseId || r.nodeFingerprint || record.id || index);
        case 'licenses': return String(r.licenseId || r.id || index);
        case 'orders': return String(r.orderId || r.id || index);
        case 'partners': return String(r.partnerId || r.id || index);
        case 'tickets': return String(r.ticketId || r.id || index);
        default: return String(r.id || r.accountId || r.moduleId || index);
    }
}

/** Записи каталога «Серверы»: явные записи каталога сети + серверы из лицензий (каждый сервер — лицензия с serverName). */
export function mapHubStateToServers(state = {}) {
    const out = new Map();
    const push = (id, rec) => {
        const key = String(id || '').trim();
        if (!key)
            return;
        if (!out.has(key))
            out.set(key, { ...rec, serverId: key });
    };
    for (const s of Object.values(state.networkServers || state.servers || {})) {
        if (!s || typeof s !== 'object')
            continue;
        const id = String(s.serverId || s.id || s.nodeFingerprint || s.licenseId || '');
        push(id, {
            label: String(s.label || s.title || s.serverName || id || ''),
            accountId: String(s.accountId || s.ownerAccountId || ''),
            publicOrigin: String(s.publicOrigin || s.origin || ''),
            nodeFingerprint: String(s.nodeFingerprint || s.fingerprint || ''),
            hwid: String(s.hwid || ''),
            status: String(s.status || 'active'),
            lastSeenAt: String(s.lastSeenAt || s.updatedAt || ''),
        });
    }
    for (const l of Object.values(state.licenses || {})) {
        if (!l || typeof l !== 'object')
            continue;
        const id = String(l.serverId || l.licenseId || '');
        if (!id || out.has(id))
            continue;
        push(id, {
            label: String(l.serverName || l.label || id),
            accountId: String(l.ownerAccountId || l.accountId || ''),
            publicOrigin: String(l.network?.publicOrigin || l.publicOrigin || l.hubUrl || ''),
            nodeFingerprint: String(l.nodeFingerprint || ''),
            hwid: String(l.hwid || ''),
            status: String(l.status || 'active'),
            lastSeenAt: String(l.lastSeenAt || l.updatedAt || l.issuedAt || ''),
        });
    }
    return [...out.values()];
}

/** Преобразовать состояние хранилища лицензионного сервера в записи каталогов/счетов work.db проекта. */
export function mapHubStateToWorkDbRecords(state = {}) {
    const accounts = Object.values(state.accounts || state.users || {}).map(a => ({
        accountId: String(a.accountId || a.id || a.email || ''),
        email: String(a.email || ''),
        phone: String(a.phone || ''),
        organization: String(a.organization || a.companyName || ''),
        inn: String(a.inn || ''),
        contactName: String(a.contactName || a.name || ''),
        ofertaAccepted: Boolean(a.ofertaAcceptedAt || a.ofertaAccepted),
        createdAt: String(a.createdAt || ''),
    })).filter(r => r.accountId);

    const servers = mapHubStateToServers(state);

    const licenses = Object.values(state.licenses || {}).map(l => ({
        licenseId: String(l.licenseId || l.id || ''),
        accountId: String(l.ownerAccountId || l.accountId || ''),
        sku: String(l.sku || l.plan || ''),
        kind: String(l.kind || (l.perpetual ? 'base' : 'addon')),
        seats: Number(l.seats || l.totalSeats || 0),
        perpetual: Boolean(l.perpetual),
        status: String(l.status || 'active'),
        expiresAt: String(l.expiresAt || ''),
    })).filter(r => r.licenseId);

    const orders = Object.values(state.orders || {}).map(o => ({
        orderId: String(o.orderId || o.id || ''),
        accountId: String(o.accountId || ''),
        kind: String(o.kind || o.orderType || 'license'),
        amount: Number(o.totalAmount ?? o.amount ?? 0),
        paymentMethod: String(o.paymentMethod || 'yookassa'),
        paymentId: String(o.paymentId || ''),
        invoiceNumber: String(o.invoiceNumber || ''),
        status: String(o.status || 'pending'),
        createdAt: String(o.createdAt || ''),
    })).filter(r => r.orderId);

    const partners = Object.values(state.partners || {}).map(p => ({
        partnerId: String(p.partnerId || p.id || ''),
        accountId: String(p.accountId || ''),
        company: String(p.company || p.organization || ''),
        region: String(p.regionName || p.region || ''),
        status: String(p.status || 'active'),
        discountPct: Number(p.discountPct || 0),
        createdAt: String(p.createdAt || ''),
    })).filter(r => r.partnerId);

    const tickets = Object.values(state.tickets || {}).map(t => ({
        ticketId: String(t.ticketId || t.id || ''),
        accountId: String(t.accountId || ''),
        channel: String(t.channel || 'work'),
        subject: String(t.subject || t.title || ''),
        slaTier: String(t.slaTier || t.sla || 'Start'),
        status: String(t.status || 'open'),
        engineerName: String(t.engineerName || ''),
        createdAt: String(t.createdAt || ''),
    })).filter(r => r.ticketId);

    const wallets = Object.values(state.wallets || state.billingWallets || {}).map(w => ({
        accountId: String(w.accountId || w.id || ''),
        amount: Number(w.amount ?? w.balance ?? 0),
        heldAmount: Number(w.heldAmount ?? w.hold ?? 0),
    })).filter(r => r.accountId);

    const modules = Object.values(state.modules || state.catalog || {}).map(m => ({
        moduleId: String(m.moduleId || m.id || ''),
        label: String(m.label || m.title || ''),
        kind: String(m.kind || 'plugin'),
        version: String(m.version || '1.0.0'),
        price: Number(m.price || 0),
        category: String(m.category || ''),
        summary: String(m.summary || ''),
        status: String(m.status || 'active'),
        authorAccountId: String(m.authorAccountId || m.author_account_id || ''),
        authorName: String(m.authorName || m.author_name || ''),
        official: Boolean(m.official),
    })).filter(r => r.moduleId);

    return {
        clients: accounts,
        servers,
        licenses,
        orders,
        partners,
        tickets,
        billing_wallets: wallets,
        marketplace_modules: modules,
    };
}

async function collectDataItems(parent, out = new Map()) {
    const kids = await childrenOf(parent);
    for (const kid of kids) {
        if (!kid)
            continue;
        const kidId = String(kid.id || '');
        if ((kidId && (kidId[0] === '$' || kidId[0] === '.' || kidId[0] === '#' || kidId === 'node_modules')) || kid.type === '$file')
            continue;
        await initItem(kid);
        const entity = kid.DATA?.hubEntity;
        if (entity && !out.has(entity))
            out.set(entity, kid);
        if (kid.DATA?.isProject === true || kid.DATA?.isRole === true)
            continue;
        if (kid.DATA?.workHub === true || kid.DATA?.hubEntity)
            continue;
        await collectDataItems(kid, out);
    }
    return out;
}

async function callDataMethod(item, method, params) {
    if (typeof item?.[method] === 'function')
        return item[method](params);
    if (typeof globalThis.WORK?.get_item === 'function' && item.path) {
        const fresh = await globalThis.WORK.get_item(item.path).catch(() => null);
        if (fresh && typeof fresh[method] === 'function')
            return fresh[method](params);
    }
    throw new Error(`Метод ${method} недоступен`);
}

/**
 * Синхронизировать состояние хранилища WORK HUB с классами данных проекта work.db.
 * Идемпотентно: существующие записи сопоставляются по бизнес-ключу.
 */
export async function syncWorkHubProjectWorkDb(projectItem, params = {}) {
    const payload = (params.post && typeof params.post === 'object' && !Array.isArray(params.post))
        ? { ...params, ...params.post }
        : params;
    const session = params.session;
    let state = payload.state;
    if (!state) {
        const targets = await resolveHubTargets(projectItem);
        const rootDir = globalThis.WORK?.real_dir || process.cwd();
        const licensingItem = targets.licensing
            ? await globalThis.WORK?.get_item?.(targets.licensing).catch(() => null)
            : null;
        const dataDir = licensingItem?.meta_folder?.real_dir
            ? path.join(licensingItem.meta_folder.real_dir, '#system', 'license-store')
            : path.join(rootDir, 'data');
        state = safeReadJson(path.join(dataDir, 'store.json')) || {};
    }
    const records = mapHubStateToWorkDbRecords(state);
    const dataItems = await collectDataItems(projectItem);
    const report = { ok: true, collections: {} };
    for (const [entity, list] of Object.entries(records)) {
        const item = dataItems.get(entity);
        if (!item) {
            report.collections[entity] = { skipped: true, reason: 'класс данных не найден', planned: list.length };
            continue;
        }
        const col = { planned: list.length, created: 0, existing: 0, failed: 0, errors: [] };
        let existingObjects = [];
        try {
            const res = await callDataMethod(item, 'db_query', { session, limit: 100000 });
            existingObjects = Array.isArray(res?.items) ? res.items : [];
        }
        catch (err) {
            col.queryError = String(err?.message || err);
        }
        const existingByKey = new Map();
        for (const obj of existingObjects) {
            const key = keyOfEntity(entity, obj);
            existingByKey.set(key, obj);
        }
        for (let i = 0; i < list.length; i += 1) {
            const record = list[i];
            const key = keyOfEntity(entity, record, i);
            if (existingByKey.has(key)) {
                col.existing += 1;
                continue;
            }
            try {
                await callDataMethod(item, 'db_create', { post: record, session });
                col.created += 1;
            }
            catch (err) {
                col.failed += 1;
                if (col.errors.length < 10)
                    col.errors.push(`${key}: ${String(err?.message || err)}`);
            }
        }
        report.collections[entity] = col;
    }
    report.summary = Object.fromEntries(Object.entries(report.collections).map(([k, v]) => [k, { planned: v.planned, created: v.created, existing: v.existing, failed: v.failed }]));
    return report;
}

/**
 * Лишние узлы WORK HUB: прежние каталоги Клиенты/Партнёры, старые счета, прежняя роль
 * «Личный кабинет»/«Клиент» и удалённые публичные страницы (cabinet/showcase/catalog) в плагинах,
 * проекте и ролях. Имена метапапок ($project/$plugin/$role) определяются по самому дереву.
 */
function removedHubStalePaths(fsMod, pathMod, projectDir, metaDir) {
    const projectMeta = pathMod.basename(String(metaDir || '').replace(/[\\/]+$/, ''));
    const metaOf = (nodeDir, fallback = '') => {
        try {
            return fsMod.readdirSync(nodeDir, { withFileTypes: true })
                .find(e => e.isDirectory() && e.name.startsWith('$') && e.name !== '$folder' && e.name !== '$file')?.name || fallback;
        }
        catch { return fallback; }
    };
    const pluginMeta = name => {
        const meta = metaOf(pathMod.join(projectDir, name));
        return meta ? `${name}/${meta}` : '';
    };
    let roleMeta = '';
    for (const roleName of ['Директор Хаба', 'Модератор Маркетплейса', 'Биллинг и Лицензии', 'Поддержка и Партнёры', 'Личный кабинет']) {
        roleMeta = metaOf(pathMod.join(projectDir, roleName));
        if (roleMeta)
            break;
    }
    const rolePath = (roleName, sub) => (roleMeta ? `${roleName}/${roleMeta}/${sub}` : '');
    return [
        'Клиенты', 'Партнёры', 'REGISTER/Кошельки work-wallet', 'REGISTER/Комиссия маркетплейса',
        'Личный кабинет',
        projectMeta && `${projectMeta}/handlers/pages/cabinet`,
        projectMeta && `${projectMeta}/handlers/pages/catalog`,
        projectMeta && `${projectMeta}/handlers/pages/showcase`,
        projectMeta && `${projectMeta}/handlers/pages/landing`,
        pluginMeta('licensing') && `${pluginMeta('licensing')}/handlers/pages/cabinet`,
        pluginMeta('marketplace') && `${pluginMeta('marketplace')}/handlers/pages/showcase`,
        pluginMeta('nodes_registry') && `${pluginMeta('nodes_registry')}/handlers/pages/catalog`,
        // Прежние рабочие места лежали в корне метапапки плагина — после переезда в `$plugin/$folder/...` удаляются.
        pluginMeta('billing') && `${pluginMeta('billing')}/handlers/pages/form/billing-desk`,
        pluginMeta('licensing') && `${pluginMeta('licensing')}/handlers/pages/form/support-desk`,
        pluginMeta('nodes_registry') && `${pluginMeta('nodes_registry')}/handlers/pages/form/nodes-desk`,
        pluginMeta('marketplace') && `${pluginMeta('marketplace')}/handlers/pages/form/marketplace-hub`,
        // Плагин-прослойка «Личный кабинет» упразднён: кабинет собирается из профильных плагинов по `LINKS`.
        'cabinet',
        pluginMeta('landing') && `${pluginMeta('landing')}/handlers/pages/landing`,
        rolePath('Директор Хаба', 'handlers/pages/cabinet'),
        rolePath('Директор Хаба', 'handlers/pages/catalog'),
        rolePath('Директор Хаба', 'handlers/pages/showcase'),
        rolePath('Директор Хаба', 'handlers/pages/landing'),
        rolePath('Модератор Маркетплейса', 'handlers/pages/showcase'),
        rolePath('Биллинг и Лицензии', 'handlers/pages/cabinet'),
        rolePath('Поддержка и Партнёры', 'handlers/pages/catalog'),
    ].filter(Boolean);
}

/**
 * Удалить лишние узлы WORK HUB (каталоги Клиенты/Партнёры, дубли счетов REGISTER,
 * прежнюю роль «Личный кабинет» и удалённые публичные страницы) и уведомить клиентов.
 */
export async function cleanupRemovedHubPaths(projectItem) {
    const fsMod = await import('node:fs');
    const pathMod = await import('node:path');
    const metaDir = projectItem?.meta_folder?.real_dir || '';
    const projectDir = metaDir ? pathMod.resolve(metaDir, '..') : '';
    const report = { ok: true, removed: [], missing: [] };
    if (!projectDir || !fsMod.existsSync(projectDir))
        return { ...report, ok: false, error: 'Каталог проекта WORK HUB не найден' };
    const projectPath = String(projectItem?.path || '').replace(/\/+$/, '');
    const stale = removedHubStalePaths(fsMod, pathMod, projectDir, metaDir);
    for (const rel of stale) {
        const abs = pathMod.join(projectDir, ...rel.split('/'));
        if (!fsMod.existsSync(abs)) {
            report.missing.push(rel);
            continue;
        }
        try {
            fsMod.rmSync(abs, { recursive: true, force: true });
            report.removed.push(rel);
            const workPath = `${projectPath}/${rel}`;
            const parentPath = workPath.split('/').slice(0, -1).join('/') || '/';
            try {
                const ws = await import('../../host/websocket.js');
                ws.broadcastNodeDeleted?.(workPath, parentPath);
            }
            catch { /* сокеты недоступны */ }
        }
        catch (err) {
            report.ok = false;
            report.errors = report.errors || [];
            report.errors.push(`${rel}: ${String(err?.message || err)}`);
        }
    }
    if (report.removed.length) {
        try {
            const kids = await Promise.resolve(projectItem?.children || projectItem?.items || []).catch(() => []) || [];
            for (const kid of kids)
                kid?.reset?.();
        }
        catch { /* ignore */ }
        try { projectItem?.reset?.(); } catch { /* ignore */ }
    }
    return report;
}

/**
 * Перенести клиентов и партнёров WORK HUB в штатные узлы `$user` в /USERS/:
 * uid = первые 16 hex SHA-256 от email (как при входе WORK); существующие профили не затираются,
 * только дополняются привязкой hubAccountId/организацией/признаком партнёра.
 */
export async function syncHubAccountsToUsers(rootItem, state = {}) {
    const root = rootItem || globalThis.WORK;
    const report = { ok: true, created: 0, updated: 0, skipped: 0, users: [] };
    if (!root)
        return { ...report, ok: false, error: 'Корень WORK недоступен' };
    const fs = await import('node:fs');
    const path = await import('node:path');
    const crypto = await import('node:crypto');
    const userMetaName = '$' + 'user';
    const rootDir = root.real_dir || process.cwd();
    const usersRel = String(root.DATA?.users || 'USERS').replace(/^\/+/, '');
    const uidOfEmail = email => crypto.createHash('sha256').update(String(email || '').trim().toLowerCase(), 'utf8').digest('hex').slice(0, 16).toUpperCase();
    const accountsMap = (state.accounts && Object.keys(state.accounts).length) ? state.accounts : (state.users || {});
    const accounts = Object.values(accountsMap);
    const partners = Object.values(state.partners || {});
    const partnerAccounts = new Set(partners.map(p => String(p?.accountId || '').trim()).filter(Boolean));
    const writtenUids = new Set();
    for (const a of accounts) {
        if (!a || typeof a !== 'object')
            continue;
        const email = String(a.email || '').trim().toLowerCase();
        const hubAccountId = String(a.accountId || a.id || a.userId || email || '').trim();
        if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
            report.skipped += 1;
            continue;
        }
        const uid = uidOfEmail(email);
        try {
            const dir = path.join(rootDir, usersRel, uid, userMetaName);
            const file = path.join(dir, 'class.js');
            const exists = fs.existsSync(file);
            const oldText = exists ? fs.readFileSync(file, 'utf-8') : '';
            const propRe = (key) => new RegExp(`((?:^|[,{\\s])["']?${key}["']?\\s*:\\s*)(["'])((?:\\\\.|(?!\\2).)*)\\2`, 'm');
            const hasProp = (txt, key) => new RegExp(`(?:^|[,{\\s])["']?${key}["']?\\s*:`).test(txt);
            const hasKeys = hasProp(oldText, 'keys');
            const hasLabel = hasProp(oldText, 'label');
            const emailPrefix = email.includes('@') ? email.split('@')[0].toLowerCase() : '';
            const genericLabel = (val) => {
                const s = String(val || '').trim();
                if (!s)
                    return true;
                const low = s.toLowerCase();
                return low === 'пользователь' || (emailPrefix && low === emailPrefix);
            };
            const anonymousName = (val) => {
                const s = String(val || '').trim();
                if (!s)
                    return true;
                return s.toLowerCase() === email || genericLabel(s);
            };
            const readProp = (txt, key) => {
                const m = propRe(key).exec(txt);
                return m ? m[3] : '';
            };
            const oldLabel = readProp(oldText, 'label');
            const oldName = readProp(oldText, 'name');
            const rawContact = String(a.contactName || a.name || '').trim();
            const contact = anonymousName(rawContact) ? '' : rawContact;
            const org = String(a.organization || a.companyName || '').trim();
            const inn = String(a.inn || '').trim();
            const partner = partnerAccounts.has(hubAccountId) || partnerAccounts.has(email);
            const labelValue = contact || (!anonymousName(oldName) ? oldName.trim() : '') || email;
            const needsLabelFix = !hasLabel || genericLabel(oldLabel);
            const needsNameFix = Boolean(oldName) && anonymousName(oldName);
            if (exists && hasKeys && !needsLabelFix && !needsNameFix) {
                // Профиль реального пользователя с ключами/настройками и нормальным именем не трогаем.
                report.skipped += 1;
                continue;
            }
            let body = '';
            if (exists && oldText) {
                body = oldText;
                if (needsLabelFix) {
                    body = hasLabel
                        ? body.replace(propRe('label'), (m, pre) => `${pre}${JSON.stringify(labelValue)}`)
                        : body.replace(/(export\s+default\s*\{)/, `$1\n    label: ${JSON.stringify(labelValue)},`);
                }
                if (needsNameFix) {
                    const hasName = hasProp(body, 'name');
                    const nameValue = contact || '';
                    if (hasName)
                        body = body.replace(propRe('name'), (m, pre) => `${pre}${JSON.stringify(nameValue)}`);
                    else if (contact)
                        body = body.replace(/(export\s+default\s*\{)/, `$1\n    name: ${JSON.stringify(contact)},`);
                }
                if (body === oldText)
                    body = '';
            }
            else {
                const data = {
                    label: labelValue,
                    name: contact || '',
                    email,
                    ...(a.phone ? { phone: String(a.phone) } : {}),
                    hubAccountId: hubAccountId || '',
                    ...(org ? { organization: org } : {}),
                    ...(inn ? { inn } : {}),
                    isPartner: Boolean(partner),
                };
                body = `export default ${JSON.stringify(data, null, 4)};\n`;
            }
            if (body && body !== oldText) {
                fs.mkdirSync(dir, { recursive: true });
                fs.writeFileSync(file, body, 'utf-8');
                writtenUids.add(uid);
                if (exists) report.updated += 1; else report.created += 1;
                report.users.push({ uid, email, hubAccountId, partner });
            }
            else {
                report.skipped += 1;
            }
        }
        catch (err) {
            report.skipped += 1;
            report.warnings = report.warnings || [];
            report.warnings.push(`${email}: ${String(err?.message || err)}`);
        }
    }
    // Сбросить кэши сборки слоёв и живые узлы /USERS/<uid>, чтобы подписи обновились без перезапуска сервера
    if (writtenUids.size) {
        try {
            const { invalidateWorkCaches } = await import('../../host/watch.js');
            for (const uid of writtenUids) {
                try {
                    await invalidateWorkCaches(`/${usersRel}/${uid}`);
                }
                catch { /* следующий запрос перечитает узел */ }
            }
        }
        catch { /* вне сервера (тесты) кэши не подняты */ }
    }
    return report;
}

/**
 * Синхронизировать перенесённые секреты SMTP (`mail.json`) и ЮKassa (`store.json`)
 * в настройки плагина licensing штатным методом класса (`save()`), без прямой записи `#system/class.js`.
 * Несекретные поля SMTP/ЮKassa объявлены в METADATA.STATIC как optional; фактические значения
 * SMTP хранятся в `license-store/mail.json`, ЮKassa — в `store.json`.
 */
async function syncLicensingPluginSettings(licensingItem, { mail = null, storeState = {}, session = null } = {}) {
    if (!licensingItem)
        return { ok: false, fields: [], error: 'Плагин licensing не найден' };
    const patch = {};
    if (mail && typeof mail === 'object') {
        const pass = mail.auth?.pass || mail.pass || '';
        if (pass)
            patch.smtpPass = String(pass);
    }
    const yk = storeState?.settings?.yookassa || storeState?.portalSettings?.yookassa || storeState?.yookassa || {};
    if (yk.shopId)
        patch.yookassaShopId = String(yk.shopId);
    if (yk.secretKey)
        patch.yookassaSecretKey = String(yk.secretKey);
    const fields = Object.keys(patch).filter(k => String(patch[k] || '').trim() !== '');
    if (!fields.length)
        return { ok: true, fields };
    if (typeof licensingItem.save !== 'function')
        return { ok: false, fields: [], skipped: 'Метод save() плагина licensing недоступен' };
    try {
        await licensingItem.save({ session, post: JSON.stringify(patch) });
        return { ok: true, fields };
    }
    catch (err) {
        return { ok: false, fields: [], error: String(err?.message || err) };
    }
}

/** Записать маршруты WORK HUB в конфигурацию виртуальных хостов. */
export async function activateWorkHubRoutes(rootItem, projectItem, params = {}) {
    let current = {};
    try {
        const raw = await rootItem?.http_routes_get?.(params);
        current = raw && typeof raw === 'object' ? raw : readHttpRoutesConfig();
    }
    catch {
        current = readHttpRoutesConfig();
    }
    const routes = await buildWorkHubRoutes(projectItem, params);
    const existing = Array.isArray(current.routes) ? current.routes : [];
    // Прежние маршруты WORK HUB и удалённые публичные страницы (cabinet/showcase/catalog)
    // заменяются актуальным набором целиком — публичным остаётся только landing и API-алиасы
    const byId = new Map(existing
        .filter(r => !String(r?.id || '').startsWith('workhub-') && !isObsoleteHubRoute(r))
        .map(r => [r.id, r]));
    for (const route of routes)
        byId.set(route.id, route);
    // Убираем прежние дубли по host+pathPrefix, уступившие новым маршрутам
    const dedup = new Map();
    for (const route of byId.values()) {
        const key = `${route.host}|${route.pathPrefix}`;
        if (dedup.has(key) && route.id.startsWith('workhub-'))
            dedup.set(key, route);
        else if (!dedup.has(key))
            dedup.set(key, route);
    }
    // Портальная точка клиента без назначений: клиентская роль (`portalRole`), в которую
    // форма «Личный кабинет» приходит из профильных плагинов (licensing, billing, marketplace)
    // через `LINKS`; explorer открывает её вкладкой.
    const portalRole = await findProjectHubItem(projectItem, 'portalRole');
    const portalPath = String(params.portalPath || portalRole?.path || '').trim();
    const { portalPath: _prevPortalPath, ...baseCurrent } = (current && typeof current === 'object') ? current : {};
    const next = {
        ...baseCurrent,
        primaryHost: params.primaryHost || WORK_HUB_PRIMARY_HOST,
        ...(portalPath ? { portalPath } : {}),
        routes: [...dedup.values()],
    };
    try {
        if (typeof rootItem?.http_routes_save === 'function')
            return await rootItem.http_routes_save({ ...params, post: next });
        return writeHttpRoutesConfig(next);
    }
    catch {
        return writeHttpRoutesConfig(next);
    }
}

/** Проверить наличие файлов HTTP-обработчиков у маршрутов (self-test перед переключением). */
function selfTestRoutes(rootDir, routes) {
    const checked = [];
    for (const route of routes) {
        const segments = String(route.target || '').split('/').filter(Boolean);
        const dir = path.join(rootDir, ...segments);
        const handlerParts = String(route.handler || 'handlers/http/index.js').split('/');
        let exists = fs.existsSync(path.join(dir, ...handlerParts));
        if (!exists && fs.existsSync(dir)) {
            try {
                for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
                    if (ent.isDirectory() && fs.existsSync(path.join(dir, ent.name, ...handlerParts))) {
                        exists = true;
                        break;
                    }
                }
            }
            catch { /* проверка ниже вернёт false */ }
        }
        checked.push({ id: route.id, host: route.host, pathPrefix: route.pathPrefix, target: route.target, handlerPresent: exists });
    }
    return {
        ok: checked.every(r => r.handlerPresent),
        total: checked.length,
        present: checked.filter(r => r.handlerPresent).length,
        missing: checked.filter(r => !r.handlerPresent).map(r => r.id),
        checked,
    };
}

/**
 * Выдать самому серверу Хаба безлимитную Ed25519-лицензию (`unlimited: true`) в `#system/license.json`:
 * свободная регистрация клиентов на витрине не расходует рабочие места, ключ подписи — ключ Хаба.
 * Идемпотентно: если в `#system/license.json` уже действует безлимитная лицензия, файл не перезаписывается.
 */
export async function ensureSelfUnlimitedLicense(rootItem, licensingItem) {
    const rootDir = rootItem?.real_dir || globalThis.WORK?.real_dir || process.cwd();
    const sysDir = path.join(rootDir, '#system');
    const licenseFile = path.join(sysDir, 'license.json');
    const out = { ok: false, written: false, already: false, licenseId: '', error: '' };
    try {
        if (!licensingItem || typeof licensingItem.licensing_hub_signing_key !== 'function')
            throw new Error('Плагин licensing недоступен');
        const keyRes = await licensingItem.licensing_hub_signing_key();
        const privateKey = String(keyRes?.privateKey || '');
        const publicKey = String(keyRes?.publicKey || '');
        if (!privateKey || !publicKey)
            throw new Error('Ключ подписи Хаба не найден');
        const licMod = await import('../license/index.js');
        const now = Date.now();
        const current = licMod.loadLocalLicense(licenseFile, { systemDir: sysDir, trustedPublicKey: publicKey });
        if (current?.unlimited === true && current?.baseActivated !== false) {
            const st = licMod.evaluateLicenseState(current, now, { trustedPublicKey: publicKey });
            if (st?.baseLicensed)
                return { ...out, ok: true, already: true, licenseId: String(current.licenseId || '') };
        }
        let ownerEmail = '';
        try {
            const userMetaName = '$' + 'user';
            const usersRel = String(rootItem?.DATA?.users || 'USERS').replace(/^\/+/, '');
            const { normalizeStructureBoss } = await import('../../server/access/workplaces.js');
            const uid = String(normalizeStructureBoss(rootItem?.DATA?.['#security'], { isRole: false }) || '').trim();
            const uf = uid ? path.join(rootDir, usersRel, uid, userMetaName, 'class.js') : '';
            if (uf && fs.existsSync(uf)) {
                const txt = fs.readFileSync(uf, 'utf-8');
                const m = /email\s*:\s*["']([^"']+)["']/.exec(txt);
                if (m)
                    ownerEmail = m[1];
            }
        }
        catch { /* email владельца необязателен */ }
        const hw = licMod.getHardwareIdentity();
        const license = {
            protocol: licMod.LICENSE_PROTOCOL,
            licenseId: 'WORK-PAK-HUB-SELF',
            issuedAt: now,
            issuer: 'work.odant.org',
            customer: { name: 'WORK HUB', inn: '', email: ownerEmail },
            hardware: { hwid: hw.hwid, nodeFingerprint: hw.nodeFingerprint, sku: licMod.PAK_HARDWARE_SPEC.sku },
            baseSeats: 0,
            unlimited: true,
            baseActivated: true,
            perpetualBase: true,
            addonSubscriptions: [],
            support: {
                tier: 'enterprise',
                includedUntil: now + 365 * 24 * 3600_000,
                ticketsUsed: 0,
                bindCode: '',
            },
            hubUrl: `https://${WORK_HUB_PRIMARY_HOST}`,
            ownerAccountId: '',
            ownerEmail,
        };
        const signed = licMod.signLicenseCertificate(license, privateKey, publicKey);
        licMod.saveLocalLicense(signed, licenseFile);
        return { ...out, ok: true, written: true, licenseId: license.licenseId };
    }
    catch (err) {
        return { ...out, error: String(err?.message || err) };
    }
}

/**
 * Временное действие «Миграция WORK HUB»: одним вызовом переносит данные и ключ
 * исходного лицензионного сервера в проект WORK HUB, заполняет work.db, включает маршруты
 * и возвращает шаблоны reverse-proxy и отчёт сверки.
 */
export async function runWorkHubMigration(rootItem = globalThis.WORK, params = {}) {
    const payload = (params.post && typeof params.post === 'object' && !Array.isArray(params.post))
        ? { ...params, ...params.post }
        : params;
    const dryRun = payload.dryRun === true;
    const overwrite = payload.overwrite === true;
    const projectItem = await findWorkHubProject(rootItem, payload.projectPath || '');
    if (!projectItem)
        throw new Error('Проект WORK HUB не найден в дереве сервера');
    const rootDir = rootItem?.real_dir || globalThis.WORK?.real_dir || process.cwd();

    let sourceFsDir = resolveSourceDataDir(rootDir, payload.sourceDir || '');
    let sourceMode = '';
    let sourceLabel = '';
    let remoteBundle = null;
    let storeState = null;
    let srcKeyObj = null;
    let srcKeyFile = '';
    let srcMailFile = '';

    if (sourceFsDir) {
        sourceMode = 'local';
        sourceLabel = sourceFsDir;
        storeState = safeReadJson(path.join(sourceFsDir, 'store.json')) || null;
        const keyCandidate = path.join(sourceFsDir, 'authority-key.json');
        if (fs.existsSync(keyCandidate)) {
            srcKeyFile = keyCandidate;
            srcKeyObj = safeReadJson(keyCandidate);
        }
        const mailCandidate = path.join(sourceFsDir, 'mail.json');
        if (fs.existsSync(mailCandidate))
            srcMailFile = mailCandidate;
    }
    else if (String(payload.remoteUrl || '').trim()) {
        remoteBundle = await fetchRemoteLicenseBackup({
            remoteUrl: payload.remoteUrl,
            adminLogin: payload.adminLogin || payload.login || '',
            adminPassword: payload.adminPassword || payload.password || '',
            adminToken: payload.adminToken || '',
        });
        sourceMode = 'remote';
        sourceLabel = remoteBundle.remoteUrl + (remoteBundle.dataDir ? ' (' + remoteBundle.dataDir + ')' : '');
        storeState = remoteBundle.state;
        // Старый сервер обычно работает на этой же машине: забираем ключ и почту прямо из его dataDir.
        if (remoteBundle.dataDir && fs.existsSync(remoteBundle.dataDir)) {
            sourceFsDir = remoteBundle.dataDir;
            const keyCandidate = path.join(sourceFsDir, 'authority-key.json');
            if (fs.existsSync(keyCandidate)) {
                srcKeyFile = keyCandidate;
                srcKeyObj = safeReadJson(keyCandidate);
            }
            const mailCandidate = path.join(sourceFsDir, 'mail.json');
            if (fs.existsSync(mailCandidate))
                srcMailFile = mailCandidate;
        }
    }
    else {
        throw new Error('Исходное хранилище лицензионного сервера не найдено. Укажите локальную папку или адрес работающего сервера поддержки');
    }
    if (!storeState || typeof storeState !== 'object')
        storeState = {};

    const licensingItem = await findProjectHubItem(projectItem, 'licensingHub');
    const targetDataDir = licensingItem?.meta_folder?.real_dir
        ? path.join(licensingItem.meta_folder.real_dir, '#system', 'license-store')
        : path.join(projectItem.meta_folder?.real_dir || rootDir, '#system', 'license-store');

    const dstStore = path.join(targetDataDir, 'store.json');
    const dstKey = path.join(targetDataDir, 'authority-key.json');
    const dstMail = path.join(targetDataDir, 'mail.json');

    const report = {
        ok: true,
        protocol: WORK_HUB_PROTOCOL,
        dryRun,
        projectPath: projectItem.path || '',
        sourceDir: sourceLabel,
        sourceMode,
        remoteUrl: remoteBundle?.remoteUrl || '',
        targetDataDir,
        migrated: { store: false, authorityKey: false, mail: false },
        skipped: [],
        warnings: [],
        backupDir: '',
        authorityKeyVerified: false,
        counts: { accounts: 0, servers: 0, licenses: 0, orders: 0, partners: 0, tickets: 0 },
        workDb: null,
        pluginSettings: null,
        marketplace: null,
        routes: null,
        selfTest: null,
        hubAuthorityKey: false,
        selfLicense: null,
        selfNode: null,
        proxy: buildReverseProxyTemplates({ upstream: payload.upstream || undefined }),
    };

    report.counts = {
        accounts: Object.keys(storeState.accounts || storeState.users || {}).length,
        servers: mapHubStateToServers(storeState).length,
        licenses: Object.keys(storeState.licenses || {}).length,
        orders: Object.keys(storeState.orders || {}).length,
        partners: Object.keys(storeState.partners || {}).length,
        tickets: Object.keys(storeState.tickets || {}).length,
    };

    if (srcKeyObj) {
        const keyCheck = verifyAuthorityKeyPair(srcKeyObj);
        report.authorityKeyVerified = keyCheck.ok;
        if (!keyCheck.ok)
            throw new Error('Некорректный authority-key.json: ' + keyCheck.error);
    }
    else {
        report.warnings.push('authority-key.json не найден: перенос ключа подписи пропущен, укажите локальную папку данных license-server');
        report.skipped.push('authority-key.json не найден');
    }

    if (!dryRun) {
        fs.mkdirSync(targetDataDir, { recursive: true });
        const backupRoot = projectItem.meta_folder?.real_dir || targetDataDir;
        const workDbFile = path.join(backupRoot, '#system', 'work.db');
        if (fs.existsSync(dstStore) || fs.existsSync(dstKey) || fs.existsSync(workDbFile)) {
            const backupDir = path.join(backupRoot, '#system', 'work-hub-backups', String(Date.now()));
            fs.mkdirSync(backupDir, { recursive: true });
            for (const file of [dstStore, dstKey, dstMail, workDbFile]) {
                if (fs.existsSync(file))
                    fs.copyFileSync(file, path.join(backupDir, path.basename(file)));
            }
            report.backupDir = backupDir;
        }
        if (fs.existsSync(dstStore) && !overwrite) {
            report.skipped.push('store.json уже существует в целевом хранилище');
        }
        else {
            fs.writeFileSync(dstStore, JSON.stringify(storeState, null, 2), 'utf-8');
            report.migrated.store = true;
        }
        if (srcKeyObj && (!fs.existsSync(dstKey) || overwrite)) {
            if (srcKeyFile)
                fs.copyFileSync(srcKeyFile, dstKey);
            else
                fs.writeFileSync(dstKey, JSON.stringify(srcKeyObj, null, 2), 'utf-8');
            report.migrated.authorityKey = true;
        }
        // Публичный ключ Хаба для ядра: им проверяются локальные безлимитная лицензия и токены owk1
        let hubPublicKey = String(srcKeyObj?.publicKey || '');
        if (!hubPublicKey && fs.existsSync(dstKey)) {
            try {
                hubPublicKey = String(JSON.parse(fs.readFileSync(dstKey, 'utf-8'))?.publicKey || '');
            }
            catch { hubPublicKey = ''; }
        }
        if (hubPublicKey) {
            const hubKeyFile = path.join(rootDir, '#system', 'hub-authority.json');
            fs.mkdirSync(path.dirname(hubKeyFile), { recursive: true });
            fs.writeFileSync(hubKeyFile, JSON.stringify({ publicKey: hubPublicKey, updatedAt: Date.now() }, null, 2), 'utf-8');
            report.hubAuthorityKey = true;
        }
        if (srcMailFile && fs.existsSync(srcMailFile) && (!fs.existsSync(dstMail) || overwrite)) {
            fs.copyFileSync(srcMailFile, dstMail);
            report.migrated.mail = true;
        }
        let mailJson = null;
        try {
            mailJson = fs.existsSync(dstMail) ? JSON.parse(fs.readFileSync(dstMail, 'utf-8')) : null;
        }
        catch { mailJson = null; }
        const settingsRes = await syncLicensingPluginSettings(licensingItem, { mail: mailJson, storeState, session: params.session });
        report.pluginSettings = settingsRes;
        if (settingsRes && settingsRes.ok === false && settingsRes.error)
            report.warnings.push('Настройки плагина licensing не синхронизированы: ' + settingsRes.error);
        report.workDb = await syncWorkHubProjectWorkDb(projectItem, {
            session: params.session,
            state: storeState,
        });
        report.users = await syncHubAccountsToUsers(rootItem, storeState);
        report.cleanup = await cleanupRemovedHubPaths(projectItem);
        report.selfLicense = await ensureSelfUnlimitedLicense(rootItem, licensingItem);
        if (!report.selfLicense.ok)
            report.warnings.push('Безлимитная лицензия сервера не выдана: ' + report.selfLicense.error);
        try {
            const nodesMod = await import('../nodes/registry.js');
            report.selfNode = await nodesMod.ensureSelfNodeInRegistry({
                label: 'WORK HUB',
                origin: `https://${WORK_HUB_PRIMARY_HOST}`,
            });
        }
        catch (err) {
            report.warnings.push('Автоузел NODES «WORK HUB» не создан: ' + String(err?.message || err));
        }
        const marketplaceItem = await findProjectHubItem(projectItem, 'marketplaceHub');
        if (marketplaceItem && typeof marketplaceItem.hub_seed_official === 'function' && payload.seedMarketplace === true) {
            try {
                report.marketplace = await marketplaceItem.hub_seed_official({
                    session: params.session,
                    defaultPrice: 0,
                });
            }
            catch (err) {
                report.warnings.push('Официальный каталог Маркетплейса не наполнен: ' + String(err?.message || err));
            }
        }
        const saved = await activateWorkHubRoutes(rootItem, projectItem, {
            session: params.session,
            ...(payload.hosts || {}),
        });
        report.routes = { primaryHost: saved?.primaryHost || WORK_HUB_PRIMARY_HOST, count: saved?.routes?.length || 0, routes: saved?.routes || [] };
        report.selfTest = selfTestRoutes(rootDir, saved?.routes || []);
        report.ok = Boolean(report.selfTest?.ok);
    }
    else {
        const routes = await buildWorkHubRoutes(projectItem, payload.hosts || {});
        report.routes = { primaryHost: WORK_HUB_PRIMARY_HOST, count: routes.length, routes };
        report.selfTest = selfTestRoutes(rootDir, routes);
        report.workDb = {
            dryRun: true,
            collections: Object.fromEntries(Object.entries(mapHubStateToWorkDbRecords(storeState)).map(([k, v]) => [k, { planned: v.length }])),
        };
    }
    return report;
}

/**
 * Диагностика WORK HUB для единого контура `diagnose()`: неработающие плагины, маршруты,
 * единая база work.db, остатки прежних каталогов и несинхронизированные пользователи.
 */
export async function diagnoseWorkHub(projectItem, params = {}) {
    const nodePath = projectItem?.path || '';
    const findings = [];
    const projectDir = projectItem?.meta_folder?.real_dir ? path.resolve(projectItem.meta_folder.real_dir, '..') : '';
    try {
        const children = await childrenOf(projectItem);
        const targets = await resolveHubTargets(projectItem);
        for (const kid of children) {
            if (!kid)
                continue;
            await initItem(kid);
            if (kid.DATA?.workHub !== true || kid.DATA?.disabled === true)
                continue;
            if (kid.moduleStatus === 'red') {
                findings.push({
                    code: 'hub_plugin_red_' + String(kid.id || '').toLowerCase().replace(/[^a-z0-9_]+/g, '_'),
                    kind: 'defect',
                    severity: 'critical',
                    path: kid.path || nodePath,
                    message: `Плагин WORK HUB «${kid.DATA?.label || kid.id}» включён, но не работает${kid.moduleStatusReason ? ': ' + kid.moduleStatusReason : ''}.`,
                });
            }
        }
        const cfg = readHttpRoutesConfig();
        const hubRoutes = (cfg.routes || []).filter(r => String(r.id || '').startsWith('workhub-'));
        if (!hubRoutes.length || cfg.primaryHost !== WORK_HUB_PRIMARY_HOST) {
            findings.push({
                code: 'hub_routes_inactive',
                kind: 'defect',
                severity: 'normal',
                path: nodePath,
                message: 'Маршруты WORK HUB не активированы в #system/http-routes.json — выполните «Миграция WORK HUB».',
                fix: { method: 'work_hub_activate_routes', args: {}, safe: true },
            });
        }
        if ((cfg.routes || []).some(r => isObsoleteHubRoute(r))) {
            findings.push({
                code: 'hub_old_page_routes',
                kind: 'anomaly',
                severity: 'normal',
                path: nodePath,
                message: 'В #system/http-routes.json остались маршруты удалённых публичных страниц или корней алиас-доменов — публичным остаётся только landing и API /api/*; выполните «Миграция WORK HUB».',
                fix: { method: 'work_hub_activate_routes', args: {}, safe: true },
            });
        }
        const portalRole = await findProjectHubItem(projectItem, 'portalRole');
        const expectedPortalPath = String(portalRole?.path || '').trim();
        const cfgPortalPath = String(cfg.portalPath || '').trim();
        if (cfgPortalPath && (cfgPortalPath.endsWith('/cabinet') || (expectedPortalPath && cfgPortalPath !== expectedPortalPath))) {
            findings.push({
                code: 'hub_old_portal_path',
                kind: 'anomaly',
                severity: 'normal',
                path: nodePath,
                message: 'В #system/http-routes.json portalPath ведёт в удалённый плагин cabinet — портальная точка клиента должна быть ролью «Клиент»; выполните «Миграция WORK HUB».',
                fix: { method: 'work_hub_activate_routes', args: {}, safe: true },
            });
        }
        if (projectDir) {
            if (!fs.existsSync(path.join(projectDir, '#system', 'work.db'))) {
                findings.push({
                    code: 'hub_work_db_missing',
                    kind: 'defect',
                    severity: 'normal',
                    path: nodePath,
                    message: 'Не найдена единая база проекта WORK HUB (#system/work.db).',
                });
            }
            const stalePaths = removedHubStalePaths(fs, path, projectDir, projectItem?.meta_folder?.real_dir || '');
            let staleIndex = 0;
            for (const rel of stalePaths) {
                if (fs.existsSync(path.join(projectDir, ...rel.split('/')))) {
                    staleIndex += 1;
                    findings.push({
                        code: 'hub_stale_path_' + rel.toLowerCase().replace(/[^a-z0-9_]+/g, '_') + '_' + staleIndex,
                        kind: 'anomaly',
                        severity: 'low',
                        path: nodePath,
                        message: `В проекте WORK HUB остался лишний узел «${rel}» — выполните «Миграция WORK HUB» для очистки.`,
                    });
                }
            }
        }
        try {
            const rootDir = globalThis.WORK?.real_dir || process.cwd();
            const licensingItem = targets.licensing
                ? await globalThis.WORK?.get_item?.(targets.licensing).catch(() => null)
                : null;
            const dataDir = licensingItem?.meta_folder?.real_dir
                ? path.join(licensingItem.meta_folder.real_dir, '#system', 'license-store')
                : '';
            const state = dataDir ? safeReadJson(path.join(dataDir, 'store.json')) : null;
            if (state) {
                const accounts = Object.values((state.accounts && Object.keys(state.accounts).length) ? state.accounts : (state.users || {}));
                const usersRel = String(globalThis.WORK?.DATA?.users || 'USERS').replace(/^\/+/, '');
                const userMetaName = '$' + 'user';
                let missing = 0;
                let generic = 0;
                for (const a of accounts) {
                    const email = String(a?.email || '').trim().toLowerCase();
                    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
                        continue;
                    const uid = crypto.createHash('sha256').update(email, 'utf8').digest('hex').slice(0, 16).toUpperCase();
                    const file = path.join(rootDir, usersRel, uid, userMetaName, 'class.js');
                    if (!fs.existsSync(file)) {
                        missing += 1;
                        continue;
                    }
                    const txt = fs.readFileSync(file, 'utf-8');
                    const lm = /(^|[,{\s])["']?label["']?\s*:\s*(["'])((?:\\.|(?!\2).)*)\2/m.exec(txt);
                    const labelVal = lm ? lm[3].trim().toLowerCase() : '';
                    const prefix = email.includes('@') ? email.split('@')[0].toLowerCase() : '';
                    // Полный e-mail — штатная подпись неназванного пользователя; «без подписи» — пусто, 'Пользователь' или обрезок до @.
                    if (!lm || !labelVal || labelVal === 'пользователь' || (prefix && labelVal === prefix))
                        generic += 1;
                }
                if (missing || generic) {
                    findings.push({
                        code: 'hub_users_not_synced',
                        kind: 'defect',
                        severity: 'normal',
                        path: nodePath,
                        message: `Профили клиентов в контейнере пользователей не синхронизированы (нет: ${missing}, без подписи: ${generic}) — выполните «Миграция WORK HUB».`,
                        fix: { method: 'work_hub_migrate', args: { dryRun: false }, safe: false },
                    });
                }
            }
        }
        catch { /* проверка пользователей необязательна */ }
    }
    catch (err) {
        findings.push({
            code: 'hub_diagnose_error',
            kind: 'defect',
            severity: 'low',
            path: nodePath,
            message: 'Ошибка диагностики WORK HUB: ' + String(err?.message || err),
        });
    }
    return { ok: true, path: nodePath, findings };
}

/** Сводка состояния WORK HUB (для автономных ИИ-ролей и диагностики). */
export async function getWorkHubStatus(projectItem, params = {}) {
    const rootItem = globalThis.WORK;
    const targets = await resolveHubTargets(projectItem);
    const routesCfg = readHttpRoutesConfig();
    const hubRoutes = (routesCfg.routes || []).filter(r => String(r.id || '').startsWith('workhub-'));
    const children = await childrenOf(projectItem);
    const roles = [];
    for (const kid of children) {
        if (!kid)
            continue;
        await initItem(kid);
        if (kid.DATA?.isRole === true)
            roles.push({ path: kid.path, label: kid.DATA?.label || kid.id, autonomyMode: kid.DATA?.autonomyMode || '' });
    }
    return {
        ok: true,
        protocol: WORK_HUB_PROTOCOL,
        projectPath: projectItem.path || '',
        targets,
        hosts: {
            primary: WORK_HUB_PRIMARY_HOST,
            landing: WORK_HUB_LANDING_HOST,
            aliases: [...WORK_HUB_ALIAS_HOSTS],
        },
        routes: { primaryHost: routesCfg.primaryHost || '', count: hubRoutes.length },
        roles,
        dayMs: DAY_MS,
    };
}
