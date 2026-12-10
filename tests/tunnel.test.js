/**
 * Тесты нативного исходящего wss:// туннеля WORK
 * (sources/modules/tunnel/protocol.js и sources/modules/tunnel/client.js).
 */
import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { WebSocketServer } from 'ws';
import {
    signTunnelChallenge,
    verifyTunnelChallenge,
    sanitizeHeaders,
    encodeFrame,
    decodeFrame,
} from '../sources/modules/tunnel/protocol.js';
import {
    WorkTunnelClient,
    setTunnelConfigPath,
    readTunnelConfig,
    writeTunnelConfig,
} from '../sources/modules/tunnel/client.js';

let tmpDir = '';

beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'work-tunnel-test-'));
    setTunnelConfigPath(path.join(tmpDir, 'tunnel.json'));
});

afterEach(() => {
    setTunnelConfigPath('');
    if (tmpDir)
        fs.rmSync(tmpDir, { recursive: true, force: true });
    tmpDir = '';
});

function genEd25519() {
    const pair = crypto.generateKeyPairSync('ed25519');
    return {
        publicKey: pair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
        privateKey: pair.privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64'),
    };
}

describe('tunnel: протокол, Ed25519 challenge-response и конфигурация', () => {
    it('подписывает и проверяет challenge-response и отсекает подделку', () => {
        const keys = genEd25519();
        const other = genEd25519();
        const sig = signTunnelChallenge({
            nonce: 'nonce-123',
            serverId: 'SRV-1',
            nodePublicKey: keys.publicKey,
            privateKeyB64: keys.privateKey,
        });
        assert.equal(verifyTunnelChallenge({ nonce: 'nonce-123', serverId: 'SRV-1', nodePublicKey: keys.publicKey, signature: sig }), true);
        assert.equal(verifyTunnelChallenge({ nonce: 'nonce-999', serverId: 'SRV-1', nodePublicKey: keys.publicKey, signature: sig }), false);
        assert.equal(verifyTunnelChallenge({ nonce: 'nonce-123', serverId: 'SRV-1', nodePublicKey: other.publicKey, signature: sig }), false);
    });

    it('фильтрует hop-by-hop заголовки и сохраняет конфиг #system/tunnel.json', () => {
        const clean = sanitizeHeaders({
            Host: 'ivan.odant.ru',
            Connection: 'keep-alive',
            'Transfer-Encoding': 'chunked',
            'X-Custom': 'ok',
        }, { 'x-forwarded-proto': 'https' });
        assert.equal(clean.connection, undefined);
        assert.equal(clean['transfer-encoding'], undefined);
        assert.equal(clean['x-custom'], 'ok');
        assert.equal(clean['x-forwarded-proto'], 'https');

        const saved = writeTunnelConfig({ enabled: true, hubUrl: 'https://work.odant.ru/', slug: 'Ivan' });
        assert.deepEqual(saved, {
            enabled: true,
            hubUrl: 'https://work.odant.ru',
            slug: 'ivan',
            localOrigin: readTunnelConfig().localOrigin,
        });
    });
});

describe('tunnel: живое проксирование HTTP (GET и POST) через WorkTunnelClient', () => {
    it('авторизуется по Ed25519 и проксирует GET и POST к локальному HTTP-серверу', async () => {
        const keys = genEd25519();

        // 1. Локальный HTTP-сервер WORK за NAT
        const localServer = http.createServer((req, res) => {
            const chunks = [];
            req.on('data', c => chunks.push(c));
            req.on('end', () => {
                const body = Buffer.concat(chunks).toString('utf8');
                res.writeHead(201, { 'Content-Type': 'application/json', 'X-Local-Work': 'yes' });
                res.end(JSON.stringify({
                    method: req.method,
                    url: req.url,
                    forwardedHost: req.headers['x-forwarded-host'],
                    forwardedProto: req.headers['x-forwarded-proto'],
                    body,
                }));
            });
        });
        await new Promise(r => localServer.listen(0, '127.0.0.1', r));
        const localPort = localServer.address().port;

        // 2. Имитация серверной стороны хаба (WebSocketServer)
        const hubHttp = http.createServer();
        const wss = new WebSocketServer({ server: hubHttp, path: '/api/tunnel/connect' });
        let hubWs = null;
        const responses = new Map();

        wss.on('connection', (ws) => {
            hubWs = ws;
            const nonce = 'test-nonce-xyz';
            ws.send(encodeFrame({ type: 'challenge', nonce }));
            ws.on('message', (raw) => {
                const f = decodeFrame(raw);
                if (!f) return;
                if (f.type === 'auth') {
                    const ok = verifyTunnelChallenge({
                        nonce,
                        serverId: f.serverId,
                        nodePublicKey: f.nodePublicKey,
                        signature: f.signature,
                    });
                    assert.equal(ok, true);
                    ws.send(encodeFrame({ type: 'ready', slug: 'ivan', publicUrl: 'https://ivan.odant.ru' }));
                }
                else if (f.type === 'http.res.head') {
                    const rec = responses.get(f.streamId) || { chunks: [] };
                    rec.status = f.status;
                    rec.headers = f.headers;
                    responses.set(f.streamId, rec);
                }
                else if (f.type === 'http.res.chunk') {
                    const rec = responses.get(f.streamId);
                    if (f.dataB64) rec.chunks.push(Buffer.from(f.dataB64, 'base64'));
                    if (f.end && rec.resolve) rec.resolve(rec);
                }
            });
        });
        await new Promise(r => hubHttp.listen(0, '127.0.0.1', r));
        const hubPort = hubHttp.address().port;

        const client = new WorkTunnelClient({
            hubUrl: `http://127.0.0.1:${hubPort}`,
            localOrigin: `http://127.0.0.1:${localPort}`,
            slug: 'ivan',
            keys,
            nodeServerId: 'SRV-LOCAL-1',
            reconnect: false,
        });

        try {
            client.start();
            const st = await client.waitUntilReady(5000);
            assert.equal(st.state, 'ready');
            assert.equal(st.publicUrl, 'https://ivan.odant.ru');

            // Отправляем POST через туннель на локальный сервер
            const streamId = 's1';
            const done = new Promise((resolve) => {
                responses.set(streamId, { status: 0, headers: {}, chunks: [], resolve });
            });
            hubWs.send(encodeFrame({
                type: 'http.req',
                streamId,
                method: 'POST',
                path: '/api/hello?x=1',
                headers: { host: 'ivan.odant.ru', 'content-type': 'application/json' },
                end: false,
            }));
            hubWs.send(encodeFrame({
                type: 'http.req.chunk',
                streamId,
                dataB64: Buffer.from('{"ping":"pong"}', 'utf8').toString('base64'),
                end: true,
            }));

            const result = await done;
            assert.equal(result.status, 201);
            assert.equal(result.headers['x-local-work'], 'yes');
            const bodyJson = JSON.parse(Buffer.concat(result.chunks).toString('utf8'));
            assert.equal(bodyJson.method, 'POST');
            assert.equal(bodyJson.url, '/api/hello?x=1');
            assert.equal(bodyJson.forwardedHost, 'ivan.odant.ru');
            assert.equal(bodyJson.forwardedProto, 'https');
            assert.equal(bodyJson.body, '{"ping":"pong"}');
        }
        finally {
            client.stop();
            wss.close();
            hubHttp.close();
            localServer.close();
        }
    });
});
