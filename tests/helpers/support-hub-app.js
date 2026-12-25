/**
 * Тестовая HTTP-обёртка вокруг боевого плагина `PLUGINS/licensing/$plugin` (`createWorkSupportHub`).
 * Заменяет удалённый legacy `license-server/src/server.js` в автотестах.
 */
import http from 'node:http';
import { createWorkSupportHub } from '../../PLUGINS/licensing/$plugin/lib/http-router.js';

export function createTestSupportHubApp(options = {}) {
    const hub = createWorkSupportHub(options);
    const server = http.createServer(async (req, res) => {
        try {
            if (options.enableNetworkRoutes) {
                const u = new URL(req.url || '/', 'http://127.0.0.1');
                if ((req.method === 'GET' || req.method === 'POST') && u.pathname === '/api/network/servers') {
                    const chunks = [];
                    for await (const c of req) chunks.push(c);
                    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
                    const authTok = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim() || body.token || '';
                    const servers = hub.store.searchNetworkServers({
                        query: body.query ?? u.searchParams.get('q') ?? '',
                        token: authTok,
                        licenseId: body.licenseId || '',
                        nodeFingerprint: body.nodeFingerprint || '',
                        hwid: body.hwid || '',
                    });
                    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
                    res.end(JSON.stringify({ ok: true, servers }));
                    return;
                }
                if (req.method === 'POST' && u.pathname === '/api/network/publish') {
                    const chunks = [];
                    for await (const c of req) chunks.push(c);
                    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
                    const authTok = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim() || body.token || '';
                    const out = hub.store.updateServerNetwork({ ...body, token: authTok });
                    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
                    res.end(JSON.stringify(out));
                    return;
                }
            }
            await hub.handleHttpRequest(req, res);
        }
        catch (err) {
            if (!res.headersSent) {
                res.writeHead(err?.statusCode || 500, { 'Content-Type': 'application/json; charset=utf-8' });
                res.end(JSON.stringify({ ok: false, error: String(err?.message || err) }));
            }
        }
    });

    return {
        ...hub,
        server,
        listen(port = 0, host = '127.0.0.1') {
            return new Promise((resolve, reject) => {
                server.once('error', reject);
                server.listen(port, host, () => {
                    server.off('error', reject);
                    const addr = server.address();
                    const actualOrigin = `http://${host}:${addr.port}`;
                    if (!options.publicOrigin || String(options.publicOrigin).endsWith(':0')) {
                        hub.store.publicOrigin = actualOrigin;
                        if (hub.yookassa) hub.yookassa.publicOrigin = actualOrigin;
                        if (hub.bots) hub.bots.publicOrigin = actualOrigin;
                    }
                    resolve(server);
                });
            });
        },
        close() {
            hub.store?.close?.();
            return new Promise((resolve) => server.close(() => resolve()));
        },
    };
}
