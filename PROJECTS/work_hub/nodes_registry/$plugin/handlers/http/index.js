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
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PAGE_DIR = path.resolve(__dirname, '..', 'pages', 'catalog');
const PAGE_FILE = path.join(PAGE_DIR, 'index.html');
const ASSETS_DIR = path.join(PAGE_DIR, 'assets');
const MIME_BY_EXT = Object.freeze({
    '.css': 'text/css; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.ico': 'image/x-icon',
});

function sendJson(res, status, data) {
    res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Work-Owner-Token',
    });
    res.end(JSON.stringify(data, null, 2));
}

function sendAsset(res, method, relPath) {
    const clean = String(relPath || '').replace(/\\/g, '/').replace(/^\/+/, '');
    if (!clean || clean.includes('..') || clean.includes('\0'))
        return sendJson(res, 404, { ok: false, error: 'Файл не найден' });
    const full = path.resolve(ASSETS_DIR, clean);
    if (!full.startsWith(path.resolve(ASSETS_DIR) + path.sep) || !fs.existsSync(full) || !fs.statSync(full).isFile())
        return sendJson(res, 404, { ok: false, error: 'Файл не найден' });
    const buf = fs.readFileSync(full);
    res.writeHead(200, {
        'Content-Type': MIME_BY_EXT[path.extname(full).toLowerCase()] || 'application/octet-stream',
        'Content-Length': String(buf.length),
        'Cache-Control': process.env.WORK_DEV ? 'no-cache' : 'public, max-age=3600',
    });
    res.end(method === 'HEAD' ? '' : buf);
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
    const rawPath = url.pathname;
    const item = ctx.item || ctx.targetItem;
    try {
        // Публичная страница-плагин каталога сети NODES: handlers/pages/catalog/
        if (method === 'GET' || method === 'HEAD') {
            if ((pathname === '/nodes' || pathname === '/catalog') && rawPath !== '/nodes/' && rawPath !== '/catalog/') {
                res.writeHead(302, { Location: `${pathname}/${url.search || ''}`, 'Cache-Control': 'no-cache' });
                res.end();
                return true;
            }
            if (pathname === '/' || pathname === '/nodes' || pathname === '/catalog' || pathname === '/nodes/index.html' || pathname === '/index.html') {
                if (!fs.existsSync(PAGE_FILE)) {
                    sendJson(res, 404, { ok: false, error: 'Страница каталога NODES не найдена' });
                    return true;
                }
                const html = fs.readFileSync(PAGE_FILE, 'utf-8');
                res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
                res.end(method === 'HEAD' ? '' : html);
                return true;
            }
            if (pathname.startsWith('/nodes/assets/')) {
                sendAsset(res, method, pathname.slice('/nodes/assets/'.length));
                return true;
            }
            if (pathname.startsWith('/assets/')) {
                sendAsset(res, method, pathname.slice('/assets/'.length));
                return true;
            }
        }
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
