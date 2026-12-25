#!/usr/bin/env node
/**
 * E2E-проверка туннеля WORK с НАСТОЯЩИМ бинарником Piko (не мок).
 *
 * Проверяет сквозной тракт: tunnel_hub (ES256 JWT/JWKS) → piko server (upstream/proxy/admin)
 * → piko agent (клиентский менеджер /PLUGINS/tunnel) → локальный HTTP/WS-сервер WORK.
 *
 * Использование:
 *   node scripts/tunnel-e2e.mjs --bin /path/to/piko
 *   PIKO_BIN=/path/to/piko node scripts/tunnel-e2e.mjs
 *
 * Бинарник можно получить: node scripts/fetch-piko-binaries.mjs --platforms linux-x64
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { WebSocket, WebSocketServer } from 'ws';

import { migrate as migrateWorkDb } from '../sources/data/db.js';
import { signModuleLicense } from '../sources/modules/license/index.js';
import { createTunnelHub, signSessionRequest } from '../PLUGINS/tunnel_hub/$plugin/lib/hub.js';
import { createTunnelAgentManager } from '../PLUGINS/tunnel/$plugin/lib/manager.js';

const args = process.argv.slice(2);
const getArg = (flag, fallback) => {
    const idx = args.indexOf(flag);
    return (idx >= 0 && args[idx + 1]) ? args[idx + 1] : fallback;
};
const pikoBin = getArg('--bin', process.env.PIKO_BIN || '');
if (!pikoBin || !fs.existsSync(pikoBin)) {
    console.error('[tunnel-e2e] Укажите существующий бинарник Piko: --bin /path/to/piko (или PIKO_BIN).');
    console.error('[tunnel-e2e] Получить: node scripts/fetch-piko-binaries.mjs --platforms linux-x64');
    process.exit(1);
}

const PROXY_PORT = 18000;
const UPSTREAM_PORT = 18001;
const ADMIN_PORT = 18002;
const GOSSIP_PORT = 18003;
const LOCAL_PORT = 18080;
const HUB_PORT = 18090;
const ADMIN_SECRET = 'e2e-admin-hmac-secret';
const SLUG = 'e2e-box';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'work-tunnel-e2e-'));
const children = [];
const servers = [];
let failed = false;

function check(name, ok, extra = '') {
    console.log(`${ok ? '✔' : '✖'} ${name}${extra ? ' — ' + extra : ''}`);
    if (!ok) failed = true;
}

function genEd25519() {
    const pair = crypto.generateKeyPairSync('ed25519');
    return {
        publicKey: pair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
        privateKey: pair.privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64'),
    };
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

function adminJwt() {
    const b64url = b => Buffer.from(b).toString('base64url');
    const head = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
    const nowSec = Math.floor(Date.now() / 1000);
    const body = b64url(JSON.stringify({ iss: 'work-tunnel-e2e', iat: nowSec, exp: nowSec + 120 }));
    const sig = crypto.createHmac('sha256', ADMIN_SECRET).update(`${head}.${body}`).digest('base64url');
    return `${head}.${body}.${sig}`;
}

async function waitHttp(url, timeoutMs = 15000, headers = {}) {
    const t0 = Date.now();
    while (Date.now() - t0 < timeoutMs) {
        try {
            const res = await fetch(url, { headers });
            if (res.ok) return true;
        } catch { /* ещё не поднялся */ }
        await sleep(200);
    }
    return false;
}

try {
    // 1. Control-Plane: tunnel_hub с реальной SQLite и ключами.
    const authority = genEd25519();
    const nodeKeys = genEd25519();
    const hub = createTunnelHub({
        dataDir: path.join(tmp, 'hub'),
        dbPath: path.join(tmp, 'work.db'),
        migrateDb: migrateWorkDb,
        authorityPublicKeys: [authority.publicKey],
        issuer: 'https://support.e2e.local',
    });
    await hub.writeConfig({
        tunnelBaseDomain: 'tunnel.local',
        pikoConnectUrl: `http://127.0.0.1:${UPSTREAM_PORT}`,
        pikoAdminUrl: `http://127.0.0.1:${ADMIN_PORT}`,
        pikoAdminToken: ADMIN_SECRET,
        jwtTtlSec: 3600,
    });
    const jwksPath = path.join(tmp, 'jwks.json');
    fs.writeFileSync(jwksPath, JSON.stringify(hub.getJwks(), null, 2));
    check('tunnel_hub: JWKS создан', fs.existsSync(jwksPath));

    // 2. Piko server с file:// JWKS.
    const pikoConfig = [
        'proxy:',
        `  bind_addr: "127.0.0.1:${PROXY_PORT}"`,
        '  timeout: 0s',
        '  http:',
        '    read_timeout: 0s',
        '    write_timeout: 0s',
        'upstream:',
        `  bind_addr: "127.0.0.1:${UPSTREAM_PORT}"`,
        '  auth:',
        '    jwks:',
        `      endpoint: "file://${jwksPath}"`,
        '      cache_ttl: 1s',
        '    disable_disconnect_on_expiry: false',
        'admin:',
        `  bind_addr: "127.0.0.1:${ADMIN_PORT}"`,
        '  auth:',
        `    hmac_secret_key: "${ADMIN_SECRET}"`,
        'cluster:',
        `  gossip:`,
        `    bind_addr: "127.0.0.1:${GOSSIP_PORT}"`,
        '  abort_if_join_fails: false',
        '',
    ].join('\n');
    const pikoConfigPath = path.join(tmp, 'piko.yaml');
    fs.writeFileSync(pikoConfigPath, pikoConfig);
    const pikoProc = spawn(pikoBin, ['server', '--config.path', pikoConfigPath], { stdio: ['ignore', 'pipe', 'pipe'] });
    children.push(pikoProc);
    let pikoErr = '';
    pikoProc.stderr.on('data', c => { pikoErr += String(c); });
    const pikoUp = await waitHttp(`http://127.0.0.1:${ADMIN_PORT}/health`, 15000, { Authorization: `Bearer ${adminJwt()}` });
    check('piko server: /health отвечает', pikoUp, pikoUp ? '' : pikoErr.slice(-300));
    if (!pikoUp) throw new Error('piko server не поднялся');

    // 3. Локальный «WORK»: HTTP + WebSocket echo.
    const localSrv = http.createServer((req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, path: req.url, host: req.headers.host || '' }));
    });
    const wss = new WebSocketServer({ server: localSrv });
    wss.on('connection', ws => ws.on('message', m => ws.send(`echo:${m}`)));
    await new Promise(r => localSrv.listen(LOCAL_PORT, '127.0.0.1', r));
    servers.push(localSrv);

    // 4. Мини-HTTP-адаптер tunnel_hub (session + binary manifest) для клиентского менеджера.
    const hubSrv = http.createServer(async (req, res) => {
        if (req.method === 'POST' && req.url === '/api/tunnel/session') {
            let body = '';
            for await (const c of req) body += c;
            try {
                const p = JSON.parse(body);
                const lic = signModuleLicense({
                    moduleId: 'tunnel',
                    ownerAccountId: 'USR-E2E',
                    perpetual: true,
                    price: 0,
                    issuedAt: Date.now() - 1000,
                }, authority.privateKey, authority.publicKey);
                const out = await hub.issueSession({
                    ownerAccountId: 'USR-E2E',
                    ownerUid: 'u_e2e',
                    serverId: p.serverId,
                    nodePublicKey: p.nodePublicKey,
                    timestamp: p.timestamp,
                    signature: p.signature,
                    requestedSlug: p.slug,
                    moduleLicense: lic,
                });
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify(out));
            }
            catch (err) {
                res.writeHead(err?.statusCode || 500, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: false, code: err?.code || '', error: String(err?.message || err) }));
            }
            return;
        }
        res.writeHead(404); res.end();
    });
    await new Promise(r => hubSrv.listen(HUB_PORT, '127.0.0.1', r));
    servers.push(hubSrv);

    // 5. Клиентский менеджер с настоящим агентом.
    const mgr = createTunnelAgentManager({
        systemDir: path.join(tmp, 'client'),
        localOrigin: `http://127.0.0.1:${LOCAL_PORT}`,
    });
    const timestamp = Date.now();
    const signature = signSessionRequest({
        serverId: 'SRV-E2E',
        requestedSlug: SLUG,
        timestamp,
        privateKeyB64: nodeKeys.privateKey,
    });
    check('подпись сессии создана', Boolean(signature));
    const st = await mgr.start({
        hubUrl: `http://127.0.0.1:${HUB_PORT}`,
        ownerToken: 'owk1.e2e.token',
        serverId: 'SRV-E2E',
        nodeKeys,
        requestedSlug: SLUG,
        binaryPath: pikoBin,
        syncPublicUrl: false,
        proxyUrl: '',
    });
    check('менеджер: агент запущен', st.state === 'running' && st.pid > 0, `pid=${st.pid}`);

    // 6. Ждём регистрации upstream в Piko.
    // Node fetch (undici) игнорирует заголовок Host, поэтому обращаемся к proxy через node:http.
    const proxyGet = (path, host) => new Promise((resolve, reject) => {
        const r = http.request({ host: '127.0.0.1', port: PROXY_PORT, path, headers: { Host: host } }, res => {
            let body = '';
            res.on('data', c => { body += c; });
            res.on('end', () => resolve({ status: res.statusCode, body }));
        });
        r.on('error', reject);
        r.end();
    });
    let registered = false;
    for (let i = 0; i < 40 && !registered; i++) {
        await sleep(250);
        try {
            const r = await proxyGet('/', `${SLUG}.tunnel.local`);
            if (r.status === 200) registered = true;
        } catch { /* ещё подключается */ }
    }
    check('piko: upstream зарегистрирован (proxy отвечает)', registered);
    if (!registered)
        console.log('[tunnel-e2e] stderr агента:\n' + (mgr.getStatus().lastStderr || '(пусто)'));

    // 7. HTTP через туннель.
    const httpRes = await proxyGet('/some/path?x=1', `${SLUG}.tunnel.local`);
    const httpJson = JSON.parse(httpRes.body || 'null');
    check('HTTP через туннель', httpRes.status === 200 && httpJson?.ok === true && httpJson?.path === '/some/path?x=1', JSON.stringify(httpJson));

    // 8. WebSocket через туннель.
    const wsOk = await new Promise((resolve) => {
        const ws = new WebSocket(`ws://127.0.0.1:${PROXY_PORT}/`, { headers: { Host: `${SLUG}.tunnel.local` } });
        const timer = setTimeout(() => { try { ws.close(); } catch {} resolve(false); }, 8000);
        ws.on('open', () => ws.send('ping'));
        ws.on('message', m => {
            clearTimeout(timer);
            const ok = String(m) === 'echo:ping';
            try { ws.close(); } catch {}
            resolve(ok);
        });
        ws.on('error', () => { clearTimeout(timer); resolve(false); });
    });
    check('WebSocket через туннель', wsOk);

    // 9. Отзыв доступа: блокировка slug (механизм — истечение JWT, без мгновенного evict).
    const blocked = await hub.setTunnelStatus({ slug: SLUG, status: 'suspended' });
    check('отзыв: статус suspended', blocked?.tunnel?.status === 'suspended');
    check('отзыв: механизм jwt_expiry', blocked?.revocation?.mechanism === 'jwt_expiry', `maxDelay=${blocked?.revocation?.maxDelaySec}s`);

    await mgr.stop();
    check('менеджер: агент остановлен', mgr.getStatus().state === 'stopped');
    hub.close();
}
catch (err) {
    failed = true;
    console.error('[tunnel-e2e] Ошибка:', err?.message || err);
}
finally {
    for (const c of children) { try { c.kill('SIGTERM'); } catch {} }
    for (const s of servers) { try { s.close(); } catch {} }
    await sleep(500);
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
}

console.log(failed ? '\n[tunnel-e2e] FAIL' : '\n[tunnel-e2e] PASS');
process.exit(failed ? 1 : 0);
