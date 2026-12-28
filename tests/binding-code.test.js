/**
 * Автопривязка сервера по e-mail-коду (блок 1.4 портала): код генерирует и проверяет ХАБ
 * (хэш + TTL + лимит попыток), клиент вводит e-mail и код из письма — без ручной вставки owk1-токена.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fingerprint } from '../sources/modules/nodes/identity.js';

test('код привязки: генерирует хаб, хранится хэшем в памяти, TTL, лимит попыток, успех гасит код', async () => {
    const { LicenseStore } = await import('../PLUGINS/licensing/$plugin/lib/store.js');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'work-bindcode-'));
    try {
        const store = new LicenseStore({ dataDir: tmp, autoRecover: false });
        store.registerOrLoginUser({ email: 'bind@example.com' });
        assert.throws(() => store.requestBindingCode({ email: 'nobody@example.com' }), /не найден/);
        const req = store.requestBindingCode({ email: 'bind@example.com' });
        assert.match(req.code, /^\d{6}$/);
        const rec = store._bindingCodes['bind@example.com'];
        assert.ok(rec.hash && !JSON.stringify(rec).includes(req.code), 'код хранится только хэшем в памяти');
        assert.equal(store.state.bindingCodes, undefined, 'коды не попадают в персистентный state');
        const wrong = req.code === '000000' ? '111111' : '000000';
        assert.throws(() => store.verifyBindingCode({ email: 'bind@example.com', code: wrong }), /Неверный код/);
        assert.equal(store._bindingCodes['bind@example.com'].attempts, 1);
        for (let i = 0; i < 4; i++) {
            try { store.verifyBindingCode({ email: 'bind@example.com', code: wrong }); } catch { /* считаем попытки */ }
        }
        assert.equal(store._bindingCodes['bind@example.com'], undefined, 'после 5 попыток код гасится');
        assert.throws(() => store.verifyBindingCode({ email: 'bind@example.com', code: req.code }), /не запрашивался/);
        const req2 = store.requestBindingCode({ email: 'bind@example.com' });
        assert.equal(store.verifyBindingCode({ email: 'bind@example.com', code: req2.code }).ok, true);
        assert.equal(store._bindingCodes['bind@example.com'], undefined, 'успешная проверка гасит код');
        const req3 = store.requestBindingCode({ email: 'bind@example.com' });
        store._bindingCodes['bind@example.com'].expiresAt = Date.now() - 1;
        assert.throws(() => store.verifyBindingCode({ email: 'bind@example.com', code: req3.code }), /истёк/);
        // Сброс кода (например, при сбое отправки письма)
        store.requestBindingCode({ email: 'bind@example.com' });
        store.dropBindingCode('bind@example.com');
        assert.equal(store._bindingCodes['bind@example.com'], undefined);
    }
    finally {
        fs.rmSync(tmp, { recursive: true, force: true });
    }
});

test('HTTP привязки по e-mail-коду: анти-энумерация, код не сжигается на ошибках валидации, привязка и рабочий токен', async () => {
    const { createWorkSupportHub } = await import('../PLUGINS/licensing/$plugin/lib/http-router.js');
    const http = await import('node:http');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'work-bindcode-http-'));
    let sent = null;
    const hub = createWorkSupportHub({
        dataDir: path.join(tmp, 'hub'),
        publicOrigin: 'https://license.odant.org',
        sendEmail: async ({ to, code }) => { sent = { to, code }; },
    });
    hub.store.registerOrLoginUser({ email: 'http@example.com' });
    const server = http.createServer((req, res) => {
        hub.handleHttpRequest(req, res).catch(e => { res.writeHead(500); res.end(String(e?.message || e)); });
    });
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${server.address().port}`;
    const post = (p, body) => fetch(`${base}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    try {
        // Неизвестный адрес: одинаковый 200-ответ, письмо не отправляется (анти-энумерация)
        const rUnknown = await post('/api/license/binding-code/request', { email: 'nobody@example.com' }).then(r => r.json());
        assert.equal(rUnknown.ok, true);
        assert.equal(sent, null, 'письмо неизвестному адресу не отправлено');
        const r1 = await post('/api/license/binding-code/request', { email: 'http@example.com' }).then(r => r.json());
        assert.equal(r1.ok, true);
        assert.ok(!JSON.stringify(r1).includes(sent.code), 'код не возвращается в HTTP-ответе');
        assert.equal(sent.to, 'http@example.com');
        assert.match(sent.code, /^\d{6}$/);
        // Отсутствует HWID: 400, код НЕ сжигается
        const rNoHwid = await post('/api/license/binding-code/verify', { email: 'http@example.com', code: sent.code });
        assert.equal(rNoHwid.status, 400);
        // Несогласованный отпечаток узла отклоняется
        const pair = crypto.generateKeyPairSync('ed25519');
        const pub = pair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
        const rBadFp = await post('/api/license/binding-code/verify', { email: 'http@example.com', code: sent.code, hwid: 'PAK-BIND-0001', nodePublicKey: pub, nodeFingerprint: 'FAKE-FP' });
        assert.equal(rBadFp.status, 400);
        // Неверный код: 401 с обобщённым текстом (код ещё жив — первая попытка)
        const wrong = sent.code === '000000' ? '111111' : '000000';
        const rBad = await post('/api/license/binding-code/verify', { email: 'http@example.com', code: wrong, hwid: 'PAK-BIND-0001' });
        assert.equal(rBad.status, 401);
        const badJson = await rBad.json();
        assert.match(badJson.error, /Неверный или просроченный код/);
        // Верный код (после ошибок валидации он не сгорел): привязка и рабочий токен
        const r2 = await post('/api/license/binding-code/verify', {
            email: 'http@example.com', code: sent.code, hwid: 'PAK-BIND-0001', serverName: 'Сервер по коду',
            nodePublicKey: pub, nodeFingerprint: fingerprint(pub),
        }).then(r => r.json());
        assert.equal(r2.ok, true);
        assert.ok(String(r2.token || '').startsWith('owk1.'), 'хаб выдал токен привязки');
        const sync = await hub.store.syncByOwnerToken({ token: r2.token, hwid: 'PAK-BIND-0001' });
        assert.equal(sync.ok, true, 'выданный токен рабочий');
        assert.equal(sync.licenseId, r2.licenseId);
        // Повторное использование кода невозможно
        const r3 = await post('/api/license/binding-code/verify', { email: 'http@example.com', code: sent.code, hwid: 'PAK-BIND-0001' });
        assert.equal(r3.status, 401, 'код одноразовый');
    }
    finally {
        server.close();
        try { hub.store.close?.(); } catch { /* ignore */ }
        try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
        catch { /* WAL */ }
    }
});

test('безопасность привязки: чужой HWID и отозванная лицензия отклоняются, лицензия владельца не меняется', async () => {
    const { createWorkSupportHub } = await import('../PLUGINS/licensing/$plugin/lib/http-router.js');
    const http = await import('node:http');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'work-bindcode-sec-'));
    let sent = null;
    const hub = createWorkSupportHub({
        dataDir: path.join(tmp, 'hub'),
        publicOrigin: 'https://license.odant.org',
        sendEmail: async ({ to, code }) => { sent = { to, code }; },
    });
    // Владелец A с активированной лицензией и привязанным HWID
    hub.store.registerOrLoginUser({ email: 'owner-a@example.com' });
    const ensA = hub.store.ensureUserServerByHwid('owner-a@example.com', { hwid: 'PAK-VICTIM-0001', serverName: 'Сервер A' });
    hub.store.adminManageServer({ licenseId: ensA.server.licenseId, baseActivated: true });
    // Злоумышленник B со своим аккаунтом
    hub.store.registerOrLoginUser({ email: 'owner-b@example.com' });
    const server = http.createServer((req, res) => {
        hub.handleHttpRequest(req, res).catch(e => { res.writeHead(500); res.end(String(e?.message || e)); });
    });
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${server.address().port}`;
    const post = (p, body) => fetch(`${base}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    try {
        await post('/api/license/binding-code/request', { email: 'owner-b@example.com' });
        const rHijack = await post('/api/license/binding-code/verify', { email: 'owner-b@example.com', code: sent.code, hwid: 'PAK-VICTIM-0001' });
        assert.equal(rHijack.status, 409, 'чужой HWID отклоняется');
        const licA = hub.store.state.licenses[ensA.server.licenseId];
        assert.equal(licA.baseActivated, true, 'база владельца не деактивирована');
        assert.equal(licA.ownerEmail, 'owner-a@example.com', 'владелец лицензии не переписан');
        // Чужой HWID нельзя захватить и через ensure-маршрут
        await assert.rejects(
            Promise.resolve().then(() => hub.store.ensureUserServerByHwid('owner-b@example.com', { hwid: 'PAK-VICTIM-0001' })),
            (err) => err?.statusCode === 409,
        );
        // Отозванную лицензию нельзя привязать повторно (и токен не выдаётся)
        hub.store.revokeLicense(ensA.server.licenseId);
        await post('/api/license/binding-code/request', { email: 'owner-a@example.com' });
        const rRevoked = await post('/api/license/binding-code/verify', { email: 'owner-a@example.com', code: sent.code, hwid: 'PAK-VICTIM-0001' });
        assert.equal(rRevoked.status, 409, 'отозванная лицензия не привязывается');
        assert.equal(hub.store.getLicenseSummary(ensA.server.licenseId).hubToken, '', 'токен отозванной лицензии скрыт в сводке');
    }
    finally {
        server.close();
        try { hub.store.close?.(); } catch { /* ignore */ }
        try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
        catch { /* WAL */ }
    }
});

test('клиент: привязка по e-mail-коду сохраняет токен и лицензии без ручной вставки', async () => {
    const { requestBindingCode, bindWithEmailCode, loadOwnerTokenBinding } = await import('../sources/modules/license/index.js');
    const { createOwnerAccessToken } = await import('../PLUGINS/licensing/$plugin/lib/crypto.js');
    const pair = (await import('node:crypto')).generateKeyPairSync('ed25519');
    const keys = {
        publicKey: pair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
        privateKey: pair.privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64'),
    };
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'work-bindcode-client-'));
    const prevCwd = process.cwd();
    try {
        process.chdir(tmp);
        const sysDir = path.join(tmp, '#system');
        fs.mkdirSync(sysDir, { recursive: true });
        const tokData = createOwnerAccessToken({
            hubUrl: 'https://hub.example.test', accountId: 'ACC-1', email: 'o@example.org',
            licenseId: 'L1', serverName: 'Сервер', issuedAt: Date.now(),
        }, { privateKey: keys.privateKey, publicKey: keys.publicKey });
        const calls = [];
        const json = (obj, ok = true, status = 200) => ({ ok, status, headers: { get: () => 'application/json' }, text: async () => JSON.stringify(obj) });
        const fetchImpl = async (url, opts) => {
            calls.push(url);
            const body = JSON.parse(opts.body || '{}');
            if (url.endsWith('/api/license/binding-code/request'))
                return json({ ok: true, email: 'o@example.org' });
            if (url.endsWith('/api/license/binding-code/verify')) {
                if (body.code !== '123456')
                    return { ok: false, status: 401, headers: { get: () => 'application/json' }, text: async () => JSON.stringify({ error: 'Неверный код привязки' }) };
                return json({ ok: true, token: tokData.token, licenseId: 'L1' });
            }
            if (url.endsWith('/api/license/sync-by-token'))
                return json({ ok: true, canonicalHubUrl: 'https://hub.example.test', licenseFiles: [], moduleSync: false });
            return { ok: false, status: 404, headers: { get: () => 'text/plain' }, text: async () => 'not found' };
        };
        const req = await requestBindingCode({ email: 'o@example.org', hubUrl: 'https://hub.example.test', fetchImpl });
        assert.equal(req.ok, true);
        await assert.rejects(
            bindWithEmailCode({ email: 'o@example.org', code: '000000', hubUrl: 'https://hub.example.test', systemDir: sysDir, trustedPublicKey: keys.publicKey, fetchImpl }),
            /отклонил код привязки/,
        );
        const status = await bindWithEmailCode({ email: 'o@example.org', code: '123456', hubUrl: 'https://hub.example.test', systemDir: sysDir, trustedPublicKey: keys.publicKey, fetchImpl });
        assert.ok(status && typeof status === 'object', 'статус лицензии возвращён');
        assert.ok(loadOwnerTokenBinding(sysDir)?.token?.startsWith('owk1.'), 'привязка токена сохранена автоматически');
        assert.ok(calls.some(u => u.includes('/binding-code/verify')));
        assert.ok(calls.some(u => u.includes('/sync-by-token')), 'после кода выполняется штатная синхронизация токена');
    }
    finally {
        process.chdir(prevCwd);
        fs.rmSync(tmp, { recursive: true, force: true });
    }
});
