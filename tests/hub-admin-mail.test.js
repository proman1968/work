/**
 * Регрессионные тесты тракта «админка хаба + почта/SMS»:
 * ручной выпуск без бесплатной базы, релей кода входа для непривязанных клиентов с лимитами,
 * провайдер МТС Exolve, маскированные настройки SMTP клиента и проводка RPC админки.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { LicenseStore } from '../PLUGINS/licensing/$plugin/lib/store.js';
import { sendHubOtpSms, isSmsConfigured, normalizePhone } from '../PLUGINS/licensing/$plugin/lib/sms.js';
import { createTestSupportHubApp } from './helpers/support-hub-app.js';

const ROOT = process.cwd();

test('заказ создаёт лицензию с неактивной базой: активация только оплатой или выпуском админом', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'work-order-leak-'));
    try {
        const store = new LicenseStore({ dataDir: tmpDir, autoRecover: false });
        const order = store.createOrder({
            includeBaseLicenseOnly: true,
            serverName: 'Сервер заказа',
            hwid: 'HWID-ORDER-0001',
            customer: { email: 'order@example.com', name: 'ООО Заказ' },
        });
        assert.ok(order?.orderId || order?.order?.orderId, 'заказ создан');
        const lic = Object.values(store.state.licenses).find(l => l.hardware?.hwid === 'HWID-ORDER-0001');
        assert.ok(lic, 'лицензия сервера создана заказом');
        assert.equal(lic.baseActivated, false, 'база не активна до оплаты');
        // Явный выпуск админом активирует базу
        const managed = store.adminManageServer({ licenseId: lic.licenseId, baseActivated: true });
        assert.equal(managed.baseActivated, true, 'админ может активировать базу вручную');
    }
    finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test('authorizeConnectedClient: непривязанный клиент допускается только с allowUnbound и по HWID', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'work-unbound-'));
    try {
        const store = new LicenseStore({ dataDir: tmpDir, autoRecover: false });
        assert.throws(
            () => store.authorizeConnectedClient({ hwid: 'HWID-NEW-0001' }),
            (err) => err?.statusCode === 400,
            'без allowUnbound прежний контракт сохранён',
        );
        const client = store.authorizeConnectedClient({ hwid: 'hwid-new-0001' }, { allowUnbound: true });
        assert.equal(client.unbound, true);
        assert.equal(client.hwid, 'HWID-NEW-0001');
        assert.equal(client.licenseId, '');
        assert.throws(
            () => store.authorizeConnectedClient({ hwid: '' }, { allowUnbound: true }),
            (err) => err?.statusCode === 400,
            'без HWID непривязанный клиент не допускается',
        );
    }
    finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test('хаб шлёт код входа непривязанному клиенту по HWID: лимит 5 на адрес и 10 на HWID в час', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'work-relay-'));
    const sent = [];
    const hubApp = createTestSupportHubApp({
        dataDir: path.join(tmpDir, 'hub'),
        publicOrigin: 'http://127.0.0.1:0',
        autoRecover: false,
        sendEmail: async ({ to, code }) => { sent.push({ to, code }); return { ok: true }; },
    });
    const server = await hubApp.listen(0, '127.0.0.1');
    const hubUrl = `http://127.0.0.1:${server.address().port}`;
    const post = (body) => fetch(`${hubUrl}/api/license/send-login-code`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    }).then(async r => ({ status: r.status, data: await r.json().catch(() => ({})) }));
    try {
        const first = await post({ email: 'boss@example.com', hwid: 'HWID-RELAY-0001' });
        assert.equal(first.status, 200, 'непривязанный клиент получил код через хаб');
        assert.equal(sent.length, 1);
        assert.match(sent[0].code, /^\d{6}$/);
        // 5 писем на адрес в час: шестое отклоняется (квоту адреса не выжигает исчерпанный клиент)
        for (let i = 0; i < 4; i++)
            assert.equal((await post({ email: 'boss@example.com', hwid: 'HWID-RELAY-0001' })).status, 200);
        assert.equal((await post({ email: 'boss@example.com', hwid: 'HWID-RELAY-0001' })).status, 429);
        // 10 запросов на HWID в час (шестой уже списан проверкой выше): пятый новый адрес отклоняется
        for (let i = 0; i < 4; i++)
            assert.equal((await post({ email: `user${i}@example.com`, hwid: 'HWID-RELAY-0001' })).status, 200);
        assert.equal((await post({ email: 'user4@example.com', hwid: 'HWID-RELAY-0001' })).status, 429);
        assert.equal((await post({ email: 'extra@example.com', hwid: 'HWID-RELAY-0001' })).status, 429);
        // Другой HWID не ограничен лимитом первого
        assert.equal((await post({ email: 'other@example.com', hwid: 'HWID-RELAY-0002' })).status, 200);
    }
    finally {
        server.closeAllConnections?.();
        await new Promise(resolve => server.close(resolve));
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test('POST /api/license/sync без токена: новая лицензия не активирована до оплаты', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'work-sync-http-'));
    const hubApp = createTestSupportHubApp({
        dataDir: path.join(tmpDir, 'hub'),
        publicOrigin: 'http://127.0.0.1:0',
        autoRecover: false,
        sendEmail: async () => ({ ok: true }),
    });
    const server = await hubApp.listen(0, '127.0.0.1');
    const hubUrl = `http://127.0.0.1:${server.address().port}`;
    const post = (body) => fetch(`${hubUrl}/api/license/sync`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    }).then(r => r.json());
    try {
        const created = await post({ hwid: 'HWID-SYNC-HTTP-01', serverName: 'Сервер sync' });
        assert.equal(created.baseActivated, false, 'sync без токена не выдаёт активную базу');
        hubApp.store.adminManageServer({ licenseId: created.licenseId, baseActivated: true });
        const updated = await post({ licenseId: created.licenseId, hwid: 'HWID-SYNC-HTTP-01' });
        assert.equal(updated.baseActivated, true, 'повторный sync не деактивирует базу');
    }
    finally {
        server.closeAllConnections?.();
        await new Promise(resolve => server.close(resolve));
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test('неизвестный licenseId + известный hwid не деактивирует чужую базу (sync и заказ)', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'work-deact-'));
    const hubApp = createTestSupportHubApp({
        dataDir: path.join(tmpDir, 'hub'),
        publicOrigin: 'http://127.0.0.1:0',
        autoRecover: false,
        sendEmail: async () => ({ ok: true }),
    });
    const server = await hubApp.listen(0, '127.0.0.1');
    const hubUrl = `http://127.0.0.1:${server.address().port}`;
    try {
        const created = await fetch(`${hubUrl}/api/license/sync`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ hwid: 'HWID-VICTIM-0001', serverName: 'Сервер жертвы' }),
        }).then(r => r.json());
        hubApp.store.adminManageServer({ licenseId: created.licenseId, baseActivated: true });
        // Атака: неизвестный licenseId + hwid активированной лицензии
        const attacked = await fetch(`${hubUrl}/api/license/sync`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ licenseId: 'WORK-PAK-NONEXISTENT', hwid: 'HWID-VICTIM-0001' }),
        }).then(r => r.json());
        assert.equal(attacked.licenseId, created.licenseId);
        assert.equal(attacked.baseActivated, true, 'sync не гасит активированную базу по чужому hwid');
        // Заказ с неизвестным licenseId и известным hwid тоже не деактивирует базу
        const order = hubApp.store.createOrder({
            licenseId: 'WORK-PAK-NONEXISTENT',
            hwid: 'HWID-VICTIM-0001',
            tier: 'business',
            addonSeats: 1,
            years: 1,
            customer: { email: 'attacker@example.com' },
        });
        assert.ok(order?.orderId);
        assert.equal(hubApp.store.state.licenses[created.licenseId].baseActivated, true, 'заказ не гасит базу');
    }
    finally {
        server.closeAllConnections?.();
        await new Promise(resolve => server.close(resolve));
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test('регистровый вариант licenseId и bindCode не создают активированную базу-дубль', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'work-case-'));
    const hubApp = createTestSupportHubApp({
        dataDir: path.join(tmpDir, 'hub'),
        publicOrigin: 'http://127.0.0.1:0',
        autoRecover: false,
        sendEmail: async () => ({ ok: true }),
    });
    const server = await hubApp.listen(0, '127.0.0.1');
    const hubUrl = `http://127.0.0.1:${server.address().port}`;
    const post = (body) => fetch(`${hubUrl}/api/license/sync`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    }).then(r => r.json());
    try {
        const created = await post({ hwid: 'HWID-CASE-0001', serverName: 'Сервер регистра' });
        hubApp.store.adminManageServer({ licenseId: created.licenseId, baseActivated: true });
        const bindCode = hubApp.store.state.licenses[created.licenseId].support?.bindCode;
        assert.ok(bindCode, 'bindCode существует');
        const countBefore = Object.keys(hubApp.store.state.licenses).length;
        const viaCase = await post({ licenseId: created.licenseId.toLowerCase(), hwid: 'HWID-ATTACKER-OWN' });
        assert.equal(viaCase.licenseId, created.licenseId, 'регистровый вариант резолвится в существующую запись');
        assert.equal(viaCase.baseActivated, true, 'состояние базы сохранено');
        const viaBind = await post({ licenseId: bindCode, hwid: 'HWID-ATTACKER-OWN2' });
        assert.equal(viaBind.licenseId, created.licenseId, 'bindCode резолвится в существующую запись');
        assert.equal(Object.keys(hubApp.store.state.licenses).length, countBefore, 'дубли лицензий не созданы');
    }
    finally {
        server.closeAllConnections?.();
        await new Promise(resolve => server.close(resolve));
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test('МТС Exolve: SendSMS с Bearer-ключом и номером отправителя; flash-call не поддерживается', async () => {
    const testKey = ['exolve', 'test', 'key'].join('-');
    assert.equal(isSmsConfigured({ provider: 'exolve', apiKey: testKey, sender: 'ODANT' }), true);
    assert.equal(isSmsConfigured({ provider: 'exolve', apiKey: testKey }), false, 'без отправителя шлюз не настроен');
    const calls = [];
    const fetchImpl = async (url, opts) => {
        calls.push({ url, opts });
        return {
            ok: true,
            status: 200,
            json: async () => ({ message_id: '439166538239448536' }),
        };
    };
    const res = await sendHubOtpSms({
        phone: '+79991234567',
        code: '123456',
        config: { provider: 'exolve', apiKey: testKey, sender: 'ODANT-WORK' },
        fetchImpl,
    });
    assert.equal(res.provider, 'exolve');
    assert.equal(res.messageId, '439166538239448536');
    assert.equal(calls[0].url, 'https://api.exolve.ru/messaging/v1/SendSMS');
    assert.equal(calls[0].opts.headers.Authorization, `Bearer ${testKey}`);
    const body = JSON.parse(calls[0].opts.body);
    assert.equal(body.number, 'ODANT-WORK');
    assert.equal(body.destination, '79991234567');
    assert.match(body.text, /123456/);
    await assert.rejects(
        () => sendHubOtpSms({
            phone: '+79991234567',
            code: '123456',
            mode: 'flashcall',
            config: { provider: 'exolve', apiKey: testKey, sender: 'S' },
            fetchImpl,
        }),
        /только SMS/,
    );
    assert.equal(normalizePhone('89991234567'), '+79991234567');
});

test('настройки SMTP клиента: маскированный get и сохранение без затирания пароля', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'work-mail-cfg-'));
    const prevCwd = process.cwd();
    process.chdir(tmpDir);
    try {
        const { getMaskedMailSettings, writeMailConfig, getMailer } = await import('../sources/host/mail.js');
        assert.equal(getMaskedMailSettings().passSet, false, 'без файла настроек пароль не задан');
        const saved = writeMailConfig({ host: 'smtp.example.com', port: 465, secure: true, user: 'noreply@example.com', pass: 'secret1' });
        assert.equal(saved.passSet, true);
        assert.ok(!('pass' in saved), 'пароль не возвращается наружу');
        const kept = writeMailConfig({ host: 'smtp2.example.com', pass: '' });
        assert.equal(kept.host, 'smtp2.example.com');
        assert.equal(kept.passSet, true, 'пустой пароль не затирает сохранённый');
        const raw = JSON.parse(fs.readFileSync(path.join(tmpDir, '#system', 'mail.json'), 'utf-8'));
        assert.equal(raw.auth.pass, 'secret1');
        assert.ok(getMailer()?.transport, 'транспорт подхватывает новый файл без рестарта');
    }
    finally {
        process.chdir(prevCwd);
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test('mail_settings_* зарегистрированы в шлюзе и резолвятся на уровне BOSS', async () => {
    const { createDemoWorkRoot } = await import('./helpers/demo-org.js');
    await import('../sources/reactor.js');
    const { $server } = await import('../sources/server/server.js');
    const { resolveMember, MEMBERS } = await import('../sources/server/access/gateway.js');
    const tmpRoot = createDemoWorkRoot(['Маслоторг']);
    const prevCwd = process.cwd();
    const prevWork = globalThis.WORK;
    process.chdir(tmpRoot);
    globalThis.WORK = new $server();
    try {
        for (const m of ['mail_settings_get', 'mail_settings_save', 'mail_settings_test']) {
            assert.equal(MEMBERS[m], 'admin', `${m} зарегистрирован в MEMBERS шлюза`);
            assert.ok(resolveMember(globalThis.WORK, m), `${m} резолвится шлюзом на живом узле`);
        }
    }
    finally {
        globalThis.WORK = prevWork;
        process.chdir(prevCwd);
        const { closeIndexDb } = await import('../sources/host/index-db.js');
        closeIndexDb();
        fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
});

test('sync без токена не активирует базу новой лицензии; пустой секрет не затирает сохранённый на хабе', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'work-sync-leak-'));
    try {
        const store = new LicenseStore({ dataDir: tmpDir, autoRecover: false });
        const summary = store.issueOrUpdateLicense({
            hwid: 'HWID-SYNC-0001',
            serverName: 'Сервер sync',
            baseActivated: false,
        });
        assert.equal(summary.baseActivated, false);
        // Повторный sync существующей лицензии не деактивирует и не активирует базу сам
        store.adminManageServer({ licenseId: summary.licenseId, baseActivated: true });
        const again = store.issueOrUpdateLicense({ licenseId: summary.licenseId, hwid: 'HWID-SYNC-0001' });
        assert.equal(again.baseActivated, true, 'состояние базы сохраняется при обновлениях');
        // Пустые секреты в настройках хаба не затирают сохранённые
        const smtpPass = ['secret', 'smtp', '1'].join('-');
        const smsKey = ['secret', 'key', '1'].join('-');
        store.updateSmtpSettings({ host: 'smtp.example.com', user: 'u@example.com', pass: smtpPass });
        store.updateSmtpSettings({ pass: '' });
        assert.equal(store.getSmtpConfig().pass, smtpPass, 'пустой pass не затирает секрет');
        store.updateSmsSettings({ provider: 'exolve', apiKey: smsKey, sender: 'ODANT' });
        store.updateSmsSettings({ apiKey: '' });
        assert.equal(store.getSmsConfig().apiKey, smsKey, 'пустой apiKey не затирает секрет');
    }
    finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test('RPC админки и форма «Почта» подключены к серверным методам', () => {
    const pluginSrc = fs.readFileSync(path.join(ROOT, 'PLUGINS/licensing/$plugin/class.js'), 'utf-8');
    for (const rpc of ['support_manage_server', 'support_mail_settings_get', 'support_mail_settings_save', 'support_test_email', 'support_test_sms'])
        assert.ok(pluginSrc.includes(`async ${rpc}(`), `RPC ${rpc} объявлен в плагине`);
    const serverSrc = fs.readFileSync(path.join(ROOT, 'sources/server/server.js'), 'utf-8');
    for (const m of ['mail_settings_get', 'mail_settings_save', 'mail_settings_test'])
        assert.ok(serverSrc.includes(`async ${m}(`), `метод ${m} объявлен в ядре`);
    const mailForm = path.join(ROOT, '$server/$folder/$class/$structure/$server/handlers/pages/form/system/mail/$handler/class.js');
    assert.ok(fs.existsSync(mailForm), 'форма «Система → Почта» существует');
    const formSrc = fs.readFileSync(mailForm, 'utf-8');
    assert.ok(formSrc.includes("fetch('mail_settings_get')") && formSrc.includes("fetch('mail_settings_save'") && formSrc.includes("fetch('mail_settings_test'"), 'форма вызывает методы настроек почты');
});
