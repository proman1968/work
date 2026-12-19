/**
 * HTTP API централизованного реестра серверов NODES:
 *   GET  /api/network/servers?query=&visibility=  — поиск партнёрских серверов;
 *   POST /api/network/publish                     — регистрация/обновление сервера (с токеном владельца);
 *   POST /api/network/heartbeat                   — подтверждение активности узла;
 *   GET  /api/network/attest/:nodeId              — подписанная Хабом аттестация ключа;
 *   POST /api/network/request                     — заявка на подключение;
 *   POST /api/network/confirm                     — подтверждение заявки;
 *   GET  /api/network/links/:nodeId               — активные связи узла;
 *   GET  /api/network/stats                       — сводка реестра.
 * Публичный каталог сети — $handler-страница `handlers/pages/catalog/` (public: true, маршрут с page: 'catalog').
 */
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/** Найти соседний плагин licensing проекта WORK HUB. */
async function findLicensingItem(item) {
    let project = item;
    while (project && project.DATA?.workHub !== true && project.$parent)
        project = project.$parent;
    if (!project || project.DATA?.workHub !== true)
        return null;
    const kids = (await Promise.resolve(project.children).catch(() => [])) || [];
    for (const kid of kids) {
        if (!kid)
            continue;
        await kid.init?.catch?.(() => null);
        if (kid.DATA?.licensingHub === true || kid.id === 'licensing')
            return kid;
    }
    return null;
}

/** Проверить токен владельца owk1 из запроса публикации и принадлежность лицензии/аккаунта. */
async function verifyPublishOwner(item, token, body = {}) {
    const raw = String(token || '').trim();
    if (!raw)
        throw Object.assign(new Error('Для публикации нужен токен владельца (owk1…)'), { statusCode: 401 });
    const licensing = await findLicensingItem(item);
    const metaDir = licensing?.meta_folder?.real_dir;
    if (!metaDir)
        throw Object.assign(new Error('Плагин licensing не найден — проверка владельца невозможна'), { statusCode: 503 });
    const dir = path.join(metaDir, '#system', 'license-store');
    const libDir = path.join(metaDir, 'lib');
    const cryptoMod = await import(pathToFileURL(path.join(libDir, 'crypto.js')).href);
    const storeMod = await import(pathToFileURL(path.join(libDir, 'store.js')).href);
    const store = new storeMod.LicenseStore({ dataDir: dir, autoRecover: false });
    let parsed;
    try { parsed = cryptoMod.parseOwnerAccessToken(raw); }
    catch (err) { throw Object.assign(new Error(String(err?.message || err)), { statusCode: 401 }); }
    if (!cryptoMod.verifyOwnerAccessToken(raw, store.authorityKeys?.publicKey || '')) {
        throw Object.assign(new Error('Токен владельца недействителен (подпись не совпала)'), { statusCode: 401 });
    }
    const payload = parsed.payload || {};
    const accountId = String(payload.accountId || '');
    const email = String(payload.email || '').toLowerCase();
    const owner = Object.values(store.state?.users || {}).find(u => u
        && ((accountId && String(u.userId || '') === accountId)
            || (email && String(u.email || '').toLowerCase() === email)));
    if (!owner) {
        throw Object.assign(new Error('Владелец из токена не найден в личном кабинете'), { statusCode: 403 });
    }
    const licId = String(body.licenseId || payload.licenseId || '').trim();
    if (licId) {
        const lic = store.state?.licenses?.[licId];
        if (!lic) {
            throw Object.assign(new Error(`Лицензия ${licId} не найдена`), { statusCode: 404 });
        }
        const licAccount = String(lic.ownerAccountId || '');
        const licEmail = String(lic.ownerEmail || '').toLowerCase();
        if ((accountId && licAccount && licAccount !== accountId)
            || (email && licEmail && licEmail !== email)
            || (!licAccount && !licEmail && licAccount !== accountId)) {
            throw Object.assign(new Error('Лицензия принадлежит другому владельцу'), { statusCode: 403 });
        }
        if (body.nodeFingerprint && lic.nodeFingerprint
            && String(lic.nodeFingerprint).toUpperCase() !== String(body.nodeFingerprint).toUpperCase()) {
            throw Object.assign(new Error('Отпечаток узла не совпадает с привязанной лицензией'), { statusCode: 403 });
        }
        if (body.nodePublicKey && lic.nodePublicKey && String(lic.nodePublicKey) !== String(body.nodePublicKey)) {
            throw Object.assign(new Error('Публичный ключ узла не совпадает с привязанной лицензией'), { statusCode: 403 });
        }
    }
    return { ownerAccountId: accountId || String(owner.userId || ''), licenseId: licId };
}

function sendJson(res, status, data) {
    res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Work-Owner-Token',
    });
    res.end(JSON.stringify(data, null, 2));
}

async function readJsonBody(req, maxBytes = 4 * 1024 * 1024) {
    const chunks = [];
    let size = 0;
    for await (const ch of req) {
        size += ch.length;
        if (size > maxBytes)
            throw new Error('Request body too large');
        chunks.push(ch);
    }
    const raw = Buffer.concat(chunks).toString('utf8').trim();
    return raw ? JSON.parse(raw) : {};
}

export async function handleHttp(req, res, ctx = {}) {
    const method = String(req.method || 'GET').toUpperCase();
    if (method === 'OPTIONS') {
        res.writeHead(204, {
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
            'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Work-Owner-Token',
        });
        res.end();
        return true;
    }
    const hostHeader = String(req.headers['x-forwarded-host'] || req.headers.host || 'localhost').split(',')[0].trim();
    const url = new URL(req.url || '/', `https://${hostHeader}`);
    const pathname = decodeURIComponent(url.pathname).replace(/\/+$/, '') || '/';
    const item = ctx.item || ctx.targetItem;
    try {
        const { getHub } = await import('../../class.js');
        const hub = await getHub(item);
        if ((method === 'GET' || method === 'POST') && pathname === '/api/network/servers') {
            const body = method === 'POST' ? await readJsonBody(req) : {};
            // Приватные узлы не отдаём анонимному HTTP-каталогу (all=1/includePrivate игнорируются).
            return sendJson(res, 200, hub.searchNodes({
                query: body.query || url.searchParams.get('query') || url.searchParams.get('q') || '',
                visibility: body.visibility || url.searchParams.get('visibility') || '',
                requesterNodeId: body.nodeId || body.serverId || url.searchParams.get('nodeId') || '',
                includePrivate: false,
            }));
        }
        if (method === 'POST' && (pathname === '/api/network/publish' || pathname === '/api/network/register')) {
            const body = await readJsonBody(req);
            const authHdr = String(req.headers.authorization || '');
            const bearer = authHdr.toLowerCase().startsWith('bearer ') ? authHdr.slice(7).trim() : '';
            const token = bearer || req.headers['x-work-owner-token'] || body.token || body.ownerToken || '';
            const owner = await verifyPublishOwner(item, token, body);
            return sendJson(res, 200, hub.registerNode({
                nodeId: body.nodeId || body.serverId,
                origin: body.origin || body.publicOrigin,
                publicKey: body.publicKey || body.nodePublicKey,
                fingerprint: body.fingerprint || body.nodeFingerprint,
                label: body.label || body.serverName,
                inn: body.inn,
                scope: body.scope,
                visibility: body.visibility || (body.discoverable === true ? 'public' : undefined),
                heartbeat: body.heartbeat === true,
                ownerAccountId: owner.ownerAccountId,
                licenseId: owner.licenseId,
            }));
        }
        if (method === 'POST' && pathname === '/api/network/heartbeat') {
            const body = await readJsonBody(req);
            return sendJson(res, 200, hub.heartbeat(body));
        }
        const attMatch = pathname.match(/^\/api\/network\/attest\/(.+)$/);
        if (method === 'GET' && attMatch) {
            return sendJson(res, 200, hub.getNode(decodeURIComponent(attMatch[1])));
        }
        if (method === 'POST' && pathname === '/api/network/attest') {
            const body = await readJsonBody(req);
            return sendJson(res, 200, hub.getNode(body.nodeId));
        }
        if (method === 'POST' && pathname === '/api/network/request') {
            return sendJson(res, 200, hub.requestConnection(await readJsonBody(req)));
        }
        if (method === 'POST' && pathname === '/api/network/confirm') {
            return sendJson(res, 200, hub.confirmConnection(await readJsonBody(req)));
        }
        if (method === 'GET' && pathname === '/api/network/links') {
            return sendJson(res, 200, hub.listLinks({ nodeId: url.searchParams.get('nodeId') || '' }));
        }
        if (method === 'GET' && pathname === '/api/network/stats') {
            return sendJson(res, 200, hub.stats());
        }
        if (method === 'GET' && pathname === '/api/network/verify') {
            const body = { attestation: JSON.parse(url.searchParams.get('attestation') || '{}') };
            return sendJson(res, 200, hub.verifyAttestation(body.attestation));
        }
        return sendJson(res, 404, { ok: false, error: 'Метод реестра NODES не найден' });
    }
    catch (err) {
        return sendJson(res, err?.statusCode || 400, { ok: false, error: String(err?.message || err) });
    }
}
