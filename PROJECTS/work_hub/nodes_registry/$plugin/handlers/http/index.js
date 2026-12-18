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
            return sendJson(res, 200, hub.searchNodes({
                query: body.query || url.searchParams.get('query') || url.searchParams.get('q') || '',
                visibility: body.visibility || url.searchParams.get('visibility') || '',
                requesterNodeId: body.nodeId || body.serverId || url.searchParams.get('nodeId') || '',
                includePrivate: body.all === true || url.searchParams.get('all') === '1',
            }));
        }
        if (method === 'POST' && (pathname === '/api/network/publish' || pathname === '/api/network/register')) {
            const body = await readJsonBody(req);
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
        return sendJson(res, 400, { ok: false, error: String(err?.message || err) });
    }
}
