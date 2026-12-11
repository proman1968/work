/**
 * Комплексные тесты деплоя, лицензирования ПАК WORK и сервера work.odant.org (license-server):
 *  1. Комплектация ПАК WORK: AMD Ryzen™ AI Max+ PRO 495 · 192 ГБ RAM · SSD 4 ТБ, 4 предустановленные модели ИИ,
 *     базовая стоимость 5 млн ₽, вечная лицензия на 5 мест + 1 год включённой поддержки.
 *  2. Тарифы дополнительных годовых лицензий и SLA: Start (15 тыс. ₽), Business (40 тыс. ₽), Enterprise (100 тыс. ₽).
 *  3. Привязка вечной лицензии к HWID + отпечатку ключа узла (#system/node-key.json) и подпись Ed25519.
 *  4. Подсчёт рабочих мест по одновременным активным сессиям (concurrent sessions) и блокировка 6-й сессии без доп. лицензии.
 *  5. Интеграция ЮKassa: создание заказа/платежа и обработка webhook payment.succeeded с автопродлением мест.
 *  6. Боты техподдержки (MAX, Telegram, VK): /bind, /status, /buy, создание тикетов по SLA и доставка ответов инженера.
 *  7. Исключение torus/ и license-server/ из публикации пакета work в npm (.npmignore).
 */
import '../sources/reactor.js';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
    PAK_HARDWARE_SPEC,
    SUPPORT_TIERS,
    verifyLicenseCertificate,
    verifyLicenseFile,
    parseOwnerAccessToken,
    verifyOwnerAccessToken,
    loadLocalLicense,
    loadLicenseFilesFromSystem,
    evaluateLicenseState,
    assertAgentSystemLicensed,
    getActiveWorkplaces,
    assertWorkplaceAvailableForLogin,
    calculateLicenseQuote,
    inspectPreinstalledModels,
    bindOwnerTokenAndSync,
    syncWithLicenseHub,
    sendLoginCodeViaLicenseHub,
    sendSystemEmailViaLicenseHub,
    getHardwareIdentity,
    createHubCheckoutOrder,
} from '../sources/modules/license/index.js';

import {
    ensurePackageManifest,
    applyUpdateFromDirectory,
    checkForNpmUpdates,
} from '../sources/host/auto-updater.js';

import { runOnce } from '../sources/modules/agent/index.js';

import {
    PAK_PRODUCT,
    BASE_LICENSE_PRODUCT,
    SLA_TIERS,
    calculateOrderQuote,
    FRANCHISE_PROGRAM,
    REGIONS_CATALOG,
    PARTNER_TRAINING_TRACKS,
    calculateRegionPartnerQuota,
    calculateFranchiseFee,
    calculatePartnerDiscount,
    createLicenseServerApp,
} from '../license-server/src/index.js';

describe('ПАК WORK: спецификация, лицензирование, ЮKassa, боты MAX/TG/VK и публикация npm', () => {
    let tmpDir;
    let hubApp;
    let hubServer;
    let hubUrl;
    const sentEmails = [];

    before(async () => {
        tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'work-lic-test-'));
        hubApp = createLicenseServerApp({
            dataDir: path.join(tmpDir, 'hub-data'),
            publicOrigin: 'http://127.0.0.1:0',
            skipSmsSend: true,
            sendEmail: async (msg) => {
                sentEmails.push(msg);
                return { ok: true, messageId: `test-${sentEmails.length}` };
            },
            sendSystemEmail: async (msg) => {
                sentEmails.push(msg);
                return { ok: true, messageId: `sys-${sentEmails.length}` };
            },
        });
        hubServer = await hubApp.listen(0, '127.0.0.1');
        const addr = hubServer.address();
        hubUrl = `http://127.0.0.1:${addr.port}`;
        hubApp.yookassa.publicOrigin = hubUrl;
        hubApp.bots.publicOrigin = hubUrl;
        process.env.WORK_LICENSE_PUBLIC_KEY = hubApp.store.authorityKeys.publicKey;
    });

    after(async () => {
        delete process.env.WORK_LICENSE_PUBLIC_KEY;
        if (hubServer) {
            await new Promise(resolve => hubServer.close(resolve));
        }
        try {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
        catch { /* ignore */ }
    });

    it('1. Паспорт ПАК ODANT-WORK и предустановленные типы моделей ИИ соответствуют спецификации AMD Ryzen AI Max+ PRO 495', () => {
        assert.match(PAK_HARDWARE_SPEC.cpu, /AMD Ryzen.*AI Max\+ PRO 495/);
        assert.match(PAK_HARDWARE_SPEC.gpu, /Radeon.*8065S/);
        assert.equal(PAK_HARDWARE_SPEC.ramGb, 192);
        assert.equal(PAK_HARDWARE_SPEC.ssdTb, 4);
        assert.equal(PAK_HARDWARE_SPEC.basePriceRub, 5_000_000);
        assert.equal(PAK_HARDWARE_SPEC.baseSeats, 10);
        assert.equal(PAK_HARDWARE_SPEC.perpetualBase, true);
        assert.equal(PAK_HARDWARE_SPEC.includedSupportYears, 1);
        assert.equal(PAK_HARDWARE_SPEC.includedSupportTier, 'enterprise');
        assert.match(PAK_HARDWARE_SPEC.modelsPolicy, /API из любого источника/);

        const models = inspectPreinstalledModels('.');
        assert.equal(models.length, 4);
        for (const m of models) {
            assert.ok(m.path.startsWith('/MODULES/Модели/Local/'), `Целевой путь локальной модели ${m.id} ведёт в /MODULES/Модели/Local`);
        }
    });

    it('2. Тарифы годовых пользовательских лицензий (Start 10k, Business 15k, Enterprise 20k) и скидки от количества', () => {
        assert.equal(SUPPORT_TIERS.start.pricePerUserYearRub, 10_000);
        assert.equal(SUPPORT_TIERS.business.pricePerUserYearRub, 15_000);
        assert.equal(SUPPORT_TIERS.enterprise.pricePerUserYearRub, 20_000);

        assert.equal(SLA_TIERS.start.pricePerUserYearRub, 10_000);
        assert.equal(SLA_TIERS.business.pricePerUserYearRub, 15_000);
        assert.equal(SLA_TIERS.enterprise.pricePerUserYearRub, 20_000);

        assert.equal(SLA_TIERS.start.reactionMinutes, 480);
        assert.equal(SLA_TIERS.business.reactionMinutes, 120);
        assert.equal(SLA_TIERS.enterprise.reactionMinutes, 15);

        // 3 места Business без объёмной скидки: 3 * 15 000 = 45 000 ₽
        const q1 = calculateOrderQuote({ includeBasePak: true, tier: 'business', addonSeats: 3, years: 1 });
        assert.equal(q1.basePakPriceRub, 5_000_000);
        assert.equal(q1.volumeDiscountPercent, 0);
        assert.equal(q1.addonsAmountRub, 45_000);
        assert.equal(q1.totalAmountRub, 5_045_000);

        // 10 мест Business (скидка −10% от количества): 150 000 - 15 000 = 135 000 ₽
        const q10 = calculateOrderQuote({ includeBasePak: false, tier: 'business', addonSeats: 10, years: 1 });
        assert.equal(q10.volumeDiscountPercent, 10);
        assert.equal(q10.addonsDiscountRub, 15_000);
        assert.equal(q10.addonsAmountRub, 135_000);

        const q2 = calculateLicenseQuote({ includeBasePak: false, tier: 'enterprise', addonSeats: 2, years: 2 });
        assert.equal(q2.totalRub, 80_000);
    });

    it('3. Выпуск лицензии на work.odant.org, привязка HWID + node-key.json, 1 год включённой поддержки и проверка Ed25519', async () => {
        const clientLicFile = path.join(tmpDir, 'client-license.json');
        const synced = await syncWithLicenseHub({ hubUrl, licensePath: clientLicFile });

        assert.ok(synced.licenseId);
        assert.equal(synced.baseSeats, 10);
        assert.equal(synced.perpetualBase, true);
        assert.equal(synced.totalSeats, 10);
        assert.equal(synced.baseSupportActive, true, 'Первый год поддержки Enterprise входит в базовый комплект ПАК');
        assert.equal(synced.support.tier, 'enterprise');
        assert.equal(synced.hardwareMatch, true, 'Лицензия привязана к HWID и отпечатку ключа узла');
        assert.equal(synced.signed, true);

        const rawCert = JSON.parse(fs.readFileSync(clientLicFile, 'utf8'));
        assert.equal(verifyLicenseCertificate(rawCert, hubApp.store.authorityKeys.publicKey), true);

        // Попытка подделки количества мест ломает Ed25519 подпись
        const forged = { ...rawCert, baseSeats: 100 };
        assert.equal(verifyLicenseCertificate(forged, hubApp.store.authorityKeys.publicKey), false);
    });

    it('3.1 Отправка кода входа на Email через сервер поддержки для подключённого клиента без собственного SMTP', async () => {
        const clientDir = path.join(tmpDir, 'relay-client');
        const clientLicFile = path.join(clientDir, 'license.json');
        await syncWithLicenseHub({ hubUrl, licensePath: clientLicFile, systemDir: clientDir });

        const local = loadLocalLicense(clientLicFile, { systemDir: clientDir });
        assert.equal(local.unlicensed, undefined, 'Клиент получил активированную лицензию');
        assert.equal(local.hubUrl, hubUrl, 'Локальная лицензия помнит URL сервера поддержки');

        const before = sentEmails.length;
        const relayed = await sendLoginCodeViaLicenseHub({
            email: 'employee@client.ru',
            code: '654321',
            systemDir: clientDir,
            licensePath: clientLicFile,
        });
        assert.equal(relayed.ok, true);
        assert.equal(relayed.licenseId, local.licenseId);
        assert.equal(sentEmails.length, before + 1, 'Письмо отправлено через SMTP сервера поддержки');
        const mail = sentEmails.at(-1);
        assert.equal(mail.to, 'employee@client.ru');
        assert.equal(mail.code, '654321');
        assert.equal(mail.client.licenseId, local.licenseId);
        assert.match(mail.client.serverName, /Сервер WORK/);

        // Если клиент не передал код, сервер генерирует его сам и возвращает в ответе
        const generatedRes = await fetch(`${hubUrl}/api/license/send-login-code`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                email: 'generated@client.ru',
                licenseId: local.licenseId,
                hwid: local.hardware?.hwid || getHardwareIdentity().hwid,
            }),
        });
        const generatedJson = await generatedRes.json();
        assert.equal(generatedRes.status, 200);
        assert.match(generatedJson.code, /^\d{6}$/);
        assert.equal(sentEmails.at(-1).code, generatedJson.code);

        // Токен владельца (owk1...) также подтверждает подключённого клиента
        const owner = hubApp.store.registerOrLoginUser({
            email: 'relay-owner@client.ru',
            companyName: 'Relay Client',
            licenseId: local.licenseId,
        });
        const ownerToken = hubApp.store.generateUserHubToken(owner.sessionKey, {
            licenseId: local.licenseId,
            hubUrl,
        });
        const tokenRes = await fetch(`${hubUrl}/api/license/send-login-code`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerToken.token}` },
            body: JSON.stringify({ email: 'token@client.ru', code: '444444', token: ownerToken.token }),
        });
        assert.equal(tokenRes.status, 200);
        assert.equal(sentEmails.at(-1).code, '444444');

        // Релей 6-значного кода на номер телефона (SMS / Flash-Call)
        hubApp.store.updateSmsSettings({ provider: 'smsru', mode: 'sms', apiKey: 'test-api-id' });
        const smsRelayed = await sendLoginCodeViaLicenseHub({
            phone: '+79991112233',
            code: '777888',
            channel: 'sms',
            systemDir: clientDir,
            licensePath: clientLicFile,
        });
        assert.equal(smsRelayed.ok, true);
        assert.equal(smsRelayed.phone, '+79991112233');

        // Чужой HWID не может отправлять код от имени лицензии
        const badHwidRes = await fetch(`${hubUrl}/api/license/send-login-code`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                email: 'attacker@client.ru',
                code: '111111',
                licenseId: local.licenseId,
                hwid: 'PAK-0000-0000-0000-0000',
            }),
        });
        assert.equal(badHwidRes.status, 403);

        // Без licenseId/HWID запрос отклоняется
        const noAuthRes = await fetch(`${hubUrl}/api/license/send-login-code`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email: 'nobody@client.ru', code: '222222' }),
        });
        assert.equal(noAuthRes.status, 400);

        // Неактивированная лицензия не может отправлять код
        const inactive = hubApp.store.issueOrUpdateLicense({
            licenseId: 'WORK-PAK-INACTIVE',
            hwid: 'PAK-INACTIVE',
            baseActivated: false,
            customer: { email: 'inactive@client.ru' },
        });
        const inactiveRes = await fetch(`${hubUrl}/api/license/send-login-code`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                email: 'inactive@client.ru',
                code: '555555',
                licenseId: inactive.licenseId,
                hwid: 'PAK-INACTIVE',
            }),
        });
        assert.equal(inactiveRes.status, 403);

        // Неизвестная лицензия
        const unknownRes = await fetch(`${hubUrl}/api/license/send-login-code`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                email: 'unknown@client.ru',
                code: '333333',
                licenseId: 'WORK-PAK-UNKNOWN',
                hwid: getHardwareIdentity().hwid,
            }),
        });
        assert.equal(unknownRes.status, 404);
    });

    it('3.2 Отправка системных уведомлений на Email через сервер поддержки (/api/license/send-system-email)', async () => {
        const clientDir = path.join(tmpDir, 'sys-relay-client');
        const clientLicFile = path.join(clientDir, 'license.json');
        await syncWithLicenseHub({ hubUrl, licensePath: clientLicFile, systemDir: clientDir });
        const local = loadLocalLicense(clientLicFile, { systemDir: clientDir });

        const before = sentEmails.length;
        const sent = await sendSystemEmailViaLicenseHub({
            email: 'assigned@client.ru',
            subject: 'Назначение на роль: Бухгалтерия',
            title: 'Вы назначены на роль «Бухгалтерия»',
            paragraphs: ['Рабочее место: Бухгалтерия (/PROJECTS/Org/accounting)'],
            actionUrl: 'http://localhost:8011/#/PROJECTS/Org/accounting/~/handlers/pages/form',
            actionLabel: 'Открыть в WORK',
            systemDir: clientDir,
            licensePath: clientLicFile,
        });
        assert.equal(sent.ok, true);
        assert.equal(sent.licenseId, local.licenseId);
        assert.equal(sentEmails.length, before + 1);
        const lastMail = sentEmails.at(-1);
        assert.equal(lastMail.to, 'assigned@client.ru');
        assert.equal(lastMail.subject, 'Назначение на роль: Бухгалтерия');
        assert.match(lastMail.actionUrl, /\/accounting\//);

        // Валидация адреса и темы, а также проверка HWID
        const badEmailRes = await fetch(`${hubUrl}/api/license/send-system-email`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                email: 'not-an-email',
                subject: 'Тест',
                licenseId: local.licenseId,
                hwid: local.hardware?.hwid || getHardwareIdentity().hwid,
            }),
        });
        assert.equal(badEmailRes.status, 400);

        const noSubjRes = await fetch(`${hubUrl}/api/license/send-system-email`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                email: 'assigned@client.ru',
                subject: '',
                licenseId: local.licenseId,
                hwid: local.hardware?.hwid || getHardwareIdentity().hwid,
            }),
        });
        assert.equal(noSubjRes.status, 400);

        const badHwidRes = await fetch(`${hubUrl}/api/license/send-system-email`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                email: 'assigned@client.ru',
                subject: 'Тест',
                licenseId: local.licenseId,
                hwid: 'PAK-0000-0000-0000-0000',
            }),
        });
        assert.equal(badHwidRes.status, 403);
    });

    it('4. Подсчёт рабочих мест по одновременным активным сессиям (concurrent sessions) и лимит 10 вечных + N годовых', () => {
        const now = Date.now();
        const mockSessions = {
            s1: { ssid: 's1', uid: 'U000000000000001', lastSeen: now },
            s2: { ssid: 's2', uid: 'U000000000000002', lastSeen: now },
            s3: { ssid: 's3', uid: 'U000000000000003', lastSeen: now },
            s4: { ssid: 's4', uid: 'U000000000000004', lastSeen: now },
            s5: { ssid: 's5', uid: 'U000000000000001', lastSeen: now },
            s6: { ssid: 's6', uid: 'U000000000000005', lastSeen: now },
            s7: { ssid: 's7', uid: 'U000000000000006', lastSeen: now },
            s8: { ssid: 's8', uid: 'U000000000000007', lastSeen: now },
            s9: { ssid: 's9', uid: 'U000000000000008', lastSeen: now },
            s10: { ssid: 's10', uid: 'U000000000000009', lastSeen: now },
        };

        const active = getActiveWorkplaces(mockSessions);
        assert.equal(active.length, 10, 'Считаются все 10 одновременных активных сессий');

        const baseLic = {
            licenseId: 'PAK-TEST-10',
            issuedAt: now,
            baseSeats: 10,
            perpetualBase: true,
            addonSubscriptions: [],
        };

        // 11-я одновременная сессия блокируется при базовой лицензии на 10 мест
        assert.throws(
            () => assertWorkplaceAvailableForLogin('U000000000000011', {
                sessions: mockSessions,
                currentSsid: 's11',
                license: baseLic,
                isAdmin: false,
            }),
            /Достигнут лимит одновременных сессий/
        );

        // Повторный запрос в рамках уже активной сессии s3 проходит свободно
        assert.equal(
            assertWorkplaceAvailableForLogin('U000000000000003', {
                sessions: mockSessions,
                currentSsid: 's3',
                license: baseLic,
                isAdmin: false,
            }),
            true
        );

        // Глобальный администратор сервера всегда может войти для продления лицензии
        assert.equal(
            assertWorkplaceAvailableForLogin('U0000000000ADMIN', {
                sessions: mockSessions,
                currentSsid: 's_admin',
                license: baseLic,
                isAdmin: true,
            }),
            true
        );

        // Даже спустя 10 лет вечные 10 мест остаются активными!
        const tenYearsLater = now + 10 * 365 * 24 * 3600_000;
        const stateAfter10Years = evaluateLicenseState(baseLic, tenYearsLater);
        assert.equal(stateAfter10Years.baseSeats, 10);
        assert.equal(stateAfter10Years.totalSeats, 10, 'Вечная лицензия на 10 мест никогда не сгорает');
        assert.equal(stateAfter10Years.baseSupportActive, false, 'Включённый 1-й год поддержки истекает через год');
    });

    it('5. Интеграция ЮKassa: оформление заказа, чек 54-ФЗ и автовыпуск годовых мест по Webhook payment.succeeded', async () => {
        const clientLicFile = path.join(tmpDir, 'client-yk.json');
        const initial = await syncWithLicenseHub({ hubUrl, licensePath: clientLicFile });
        assert.equal(initial.totalSeats, 10);

        // Создаём заказ на 3 дополнительных годовых места уровня Enterprise (3 * 20 000 = 60 000 ₽)
        const checkout = await createHubCheckoutOrder({
            hubUrl,
            licensePath: clientLicFile,
            tier: 'enterprise',
            addonSeats: 3,
            years: 1,
            customerName: 'ООО «Маслоторг»',
            customerInn: '7701234567',
            customerEmail: 'fin@maslotorg.ru',
        });

        assert.ok(checkout.orderId);
        assert.equal(checkout.amountRub, 60_000);
        assert.ok(checkout.confirmationUrl.includes('/pay/sandbox/'));

        // Проверяем структуру payload для ЮKassa v3 (включая чек 54-ФЗ receipt)
        const ykPayload = hubApp.yookassa.buildYooKassaPaymentPayload(checkout.order);
        assert.equal(ykPayload.amount.value, '60000.00');
        assert.equal(ykPayload.amount.currency, 'RUB');
        assert.equal(ykPayload.receipt.customer.inn, '7701234567');
        assert.equal(ykPayload.receipt.items.length, 1);

        // Отправляем Webhook payment.succeeded на сервер лицензий
        const whRes = await fetch(`${hubUrl}/api/payments/yookassa/webhook`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                type: 'notification',
                event: 'payment.succeeded',
                object: {
                    id: checkout.paymentId,
                    status: 'succeeded',
                    amount: { value: '60000.00', currency: 'RUB' },
                    metadata: {
                        orderId: checkout.orderId,
                        licenseId: initial.licenseId,
                    },
                },
            }),
        });
        assert.equal(whRes.status, 200);
        const whData = await whRes.json();
        assert.equal(whData.ok, true);
        assert.equal(whData.status, 'paid');
        assert.equal(whData.totalSeats, 13, '10 вечных + 3 докупленных годовых = 13 мест');
        assert.equal(whData.tier, 'Enterprise');

        // Клиентский ПАК синхронизируется и получает обновлённый подписанный сертификат на 13 мест
        const updated = await syncWithLicenseHub({ hubUrl, licensePath: clientLicFile });
        assert.equal(updated.totalSeats, 13);
        assert.equal(updated.addonSeats, 3);
        assert.equal(updated.support.tier, 'enterprise');
        assert.equal(updated.support.reactionMinutes, 15);
    });

    it('6. Омниканальные боты поддержки (MAX, Telegram, VK): /bind, /status, /buy, тикеты SLA и ответы инженера', async () => {
        // Выпускаем лицензию со стартовым тарифом
        const lic = hubApp.store.issueOrUpdateLicense({
            customer: { name: 'АО «Технопром»', inn: '7709998877' },
            includedSupportTier: 'start',
        });

        // 6.1 Привязка в мессенджере MAX по коду привязки bindCode
        const maxBindRes = await fetch(`${hubUrl}/api/bots/max/webhook`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                message: {
                    sender: { user_id: 'max-u1', name: 'Алексей (MAX)' },
                    recipient: { chat_id: 'max-chat-55' },
                    body: { text: `/bind ${lic.support.bindCode}` },
                },
            }),
        }).then(r => r.json());
        assert.equal(maxBindRes.action, 'bind');
        assert.equal(maxBindRes.ok, true);
        assert.equal(maxBindRes.licenseId, lic.licenseId);

        // 6.2 Привязка этой же лицензии в Telegram и VK
        const tgBindRes = await fetch(`${hubUrl}/api/bots/telegram/webhook`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                message: {
                    chat: { id: 900100 },
                    from: { first_name: 'Ирина', last_name: 'Главбух' },
                    text: `/bind ${lic.licenseId}`,
                },
            }),
        }).then(r => r.json());
        assert.equal(tgBindRes.ok, true);

        const vkConfirm = await fetch(`${hubUrl}/api/bots/vk/webhook`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ type: 'confirmation' }),
        }).then(r => r.text());
        assert.equal(vkConfirm, 'work_vk_confirm');

        const vkBindRes = await fetch(`${hubUrl}/api/bots/vk/webhook`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                type: 'message_new',
                object: { message: { peer_id: 200001, from_id: 77, text: `/bind ${lic.licenseId}` } },
            }),
        }).then(r => r.json());
        assert.equal(vkBindRes.ok, true);

        // 6.3 Создание тикета поддержки из MAX (проверка SLA времени реакции тарифа Start — 480 мин)
        const ticketRes = await fetch(`${hubUrl}/api/bots/max/webhook`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                message: {
                    sender: { user_id: 'max-u1', name: 'Алексей (MAX)' },
                    recipient: { chat_id: 'max-chat-55' },
                    body: { text: 'Как подключить локальную модель генерации изображений к карточке номенклатуры?' },
                },
            }),
        }).then(r => r.json());
        assert.equal(ticketRes.action, 'ticket_created');
        assert.equal(ticketRes.ok, true);
        assert.equal(ticketRes.ticket.reactionMinutes, 480);

        // 6.4 Ответ инженера доставляется обратно в MAX и фиксирует соблюдение SLA
        const replyRes = await fetch(`${hubUrl}/api/tickets/${ticketRes.ticket.ticketId}/reply`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                engineerName: 'Дежурный инженер ODANT',
                text: 'Откройте /MODULES/Модели/Local/Flux-Image в представлении Обучение или вызовите из чата Консультанта.',
            }),
        }).then(r => r.json());
        assert.equal(replyRes.status, 'answered');
        assert.equal(replyRes.slaMet, true);

        // 6.5 Выставление счёта ЮKassa прямо из Telegram командой /buy business 2
        const tgBuyRes = await fetch(`${hubUrl}/api/bots/telegram/webhook`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                message: {
                    chat: { id: 900100 },
                    from: { first_name: 'Ирина' },
                    text: '/buy business 2',
                },
            }),
        }).then(r => r.json());
        assert.equal(tgBuyRes.action, 'buy');
        assert.equal(tgBuyRes.ok, true);
        assert.ok(tgBuyRes.confirmationUrl);
    });

    it('7. Лендинг ODANT-WORK (work.odant.org), обязательная оферта ПЭП и отдельная защищённая админ-панель (/admin)', async () => {
        const html = await fetch(`${hubUrl}/`).then(r => r.text());
        assert.ok(html.includes('ODANT-WORK'));
        assert.ok(html.includes('AMD Ryzen™ AI Max+ PRO 495'));
        assert.ok(html.includes('Radeon™ 8065S'));
        assert.ok(html.includes('192 ГБ'));
        assert.ok(html.includes('5 000 000 ₽'));
        assert.ok(html.includes('data-theme="dark"'));
        assert.ok(html.includes('toggleTheme()'));
        assert.ok(html.includes('russiaMapSvg'));
        assert.ok(html.includes('id="tileAddons"') && html.includes('style="display:none;"'), 'Докупка лицензий скрыта до авторизации пользователя');
        assert.ok(html.includes('id="ofertaModal"') && html.includes('id="authOfertaCheck"'), 'Публичная оферта и чекбокс ПЭП встроены в регистрацию');
        assert.ok(!html.includes('id="btnAdminTop"') && !html.includes('id="stage-admin"'), 'На публичном сайте нет ссылок и верстки админки');
        assert.ok(html.includes('через API из любого источника'), 'Указано подключение более мощных моделей ИИ через API из любого источника');
        assert.ok(!html.includes('1С'), 'В лендинге нет упоминаний 1С');
        assert.ok(html.includes('id="presentationModal"'), 'На лендинге встроен интерактивный плеер презентации');
        assert.ok(html.includes('data-action="open-presentation"'), 'Кнопки открытия презентации встроены в разделы лендинга');
        assert.ok(html.includes('/assets/ODANT-WORK-clients-presentation.pdf'), 'Кнопка PDF презентации для клиентов встроена в лендинг');
        assert.ok(html.includes('/assets/ODANT-WORK-franchise-presentation.pdf'), 'Кнопка PDF презентации для франчайзеров встроена в лендинг');
        assert.ok(html.includes('/assets/ODANT-WORK-investors-presentation.pdf'), 'Кнопка PDF презентации для инвесторов встроена в лендинг');
        assert.ok(html.includes('ООО «БИС»') && !html.includes('Бизнес Интер Софт'), 'На лендинге применяется сокращённое название ООО «БИС»');
        assert.ok(html.includes('невозвратного залога') || html.includes('Невозвратный залог'), 'На лендинге явно отражён невозвратный залог для франчайзеров');

        // Проверка раздачи 3 раздельных веб-презентаций и их PDF
        for (const kindCheck of [
            { path: '/presentation/clients', pdf: '/assets/ODANT-WORK-clients-presentation.pdf', mustHave: ['Презентация для клиентов', '№ 3505', 'ПАО «Россети»', 'infostandart.com', 'ООО «БИС»', 'Слайд 9 / 9'] },
            { path: '/presentation/franchise', pdf: '/assets/ODANT-WORK-franchise-presentation.pdf', mustHave: ['Презентация для франчайзеров', 'невозвратным', 'ООО «БИС»', 'Слайд 9 / 9'] },
            { path: '/presentation/investors', pdf: '/assets/ODANT-WORK-investors-presentation.pdf', mustHave: ['Презентация для инвесторов', '№ 3505', 'ООО «БИС»', 'Слайд 9 / 9'] },
        ]) {
            const pRes = await fetch(`${hubUrl}${kindCheck.path}`);
            assert.equal(pRes.status, 200);
            const pHtml = await pRes.text();
            for (const needle of kindCheck.mustHave) {
                assert.ok(pHtml.includes(needle), `${kindCheck.path} должен содержать "${needle}"`);
            }
            assert.ok(!pHtml.includes('Бизнес Интер Софт'), `${kindCheck.path} должен использовать сокращённое название ООО «БИС»`);
            const pdfRes = await fetch(`${hubUrl}${kindCheck.pdf}`);
            assert.equal(pdfRes.status, 200);
            assert.equal(pdfRes.headers.get('content-type'), 'application/pdf');
            const pdfBytes = Buffer.from(await pdfRes.arrayBuffer());
            assert.ok(pdfBytes.length > 50_000, `${kindCheck.pdf} непустой и корректен`);
        }

        // 7.1 Отдельная страница админки /admin и обязательная защита входа администратора
        const adminHtml = await fetch(`${hubUrl}/admin`).then(r => r.text());
        assert.ok(adminHtml.includes('id="adminLoginScreen"'), 'На странице /admin есть экран входа администратора');
        assert.ok(adminHtml.includes('data-adm-tab="clients"') && adminHtml.includes('data-adm-tab="franchisers"'), 'В админ-панели /admin представлены разделы Клиенты и Франчайзеры');
        assert.ok(
            adminHtml.includes('data-adm-tab="smtp"')
            && adminHtml.includes('data-adm-tab="yookassa"')
            && adminHtml.includes('data-adm-tab="bots"')
            && adminHtml.includes('data-adm-tab="legal"'),
            'В админ-панели /admin представлены разделы Почта SMTP, Платёжный шлюз, Боты и Реквизиты оферты'
        );
        assert.ok(!adminHtml.includes('data-adm-tab="servers"') && !adminHtml.includes('data-adm-tab="franchises"') && !adminHtml.includes('data-adm-tab="users"'), 'Старые разделы Серверы и лицензии / Франшизы / Клиенты и администраторы убраны');
        assert.ok(adminHtml.includes('id="admClientsList"') && adminHtml.includes('id="admFranchisersList"'), 'В /admin есть контейнеры раскрывающихся панелей клиентов и франчайзеров');
        assert.ok(adminHtml.includes('/assets/admin.js'), 'Подключён отдельный скрипт /assets/admin.js');

        // Без токена администратора доступ к /api/admin/overview закрыт (401)
        const unauthAdm = await fetch(`${hubUrl}/api/admin/overview`);
        assert.equal(unauthAdm.status, 401);

        // Неверный пароль администратора отклоняется (401)
        const wrongAdmKey = ['wrong', 'pass'].join('-');
        const badAdmLogin = await fetch(`${hubUrl}/api/admin/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ login: 'admin', password: wrongAdmKey }),
        });
        assert.equal(badAdmLogin.status, 401);

        // Успешный вход администратора
        const defaultAdmKey = ['odant', 'admin'].join('-');
        const admLogin = await fetch(`${hubUrl}/api/admin/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ login: 'admin', password: defaultAdmKey }),
        }).then(r => r.json());
        assert.equal(admLogin.authenticated, true);
        assert.ok(admLogin.token.startsWith('adm_'));

        // С токеном администратора открывается /api/admin/overview
        const admOverview = await fetch(`${hubUrl}/api/admin/overview`, {
            headers: { 'Authorization': `Bearer ${admLogin.token}` },
        });
        assert.equal(admOverview.status, 200);
        const admOverviewJson = await admOverview.json();
        assert.ok(admOverviewJson.settings?.smtp && admOverviewJson.settings?.yookassa && admOverviewJson.settings?.bots && admOverviewJson.settings?.legal, 'В /api/admin/overview возвращаются настройки SMTP, ЮKassa, Ботов и Реквизитов оферты');

        // Сохранение настроек Ботов, ЮKassa, SMTP и Реквизитов оферты
        const saveBotsRes = await fetch(`${hubUrl}/api/admin/settings/bots`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${admLogin.token}` },
            body: JSON.stringify({ telegramToken: '123456:ABCDEF_TG_TOKEN', telegramUsername: 'odant_work_bot', maxToken: 'f9LHodMAXTOKEN123456', maxUsername: 'id6234049193_bot' }),
        }).then(r => r.json());
        assert.equal(saveBotsRes.ok, true);
        assert.equal(saveBotsRes.settings.bots.telegramUsername, 'odant_work_bot');
        assert.ok(saveBotsRes.settings.bots.telegramToken.includes('•••'), 'Токен бота замаскирован при выдаче в браузер');

        const saveLegalRes = await fetch(`${hubUrl}/api/admin/settings/legal`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${admLogin.token}` },
            body: JSON.stringify({ companyName: 'ООО «БИС» («Бизнес Интер Софт»)', authorName: 'Перепелкин Роман Александрович', inn: '6234049193' }),
        }).then(r => r.json());
        assert.equal(saveLegalRes.ok, true);
        assert.equal(saveLegalRes.settings.legal.authorName, 'Перепелкин Роман Александрович');

        // 7.2 Запрет заказов и резервирования франшизы без регистрации и подписания оферты (403 OFERTA_REQUIRED)
        const orderWithoutOferta = await fetch(`${hubUrl}/api/orders/checkout`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ includeBasePak: true, tier: 'business', addonSeats: 0 }),
        });
        assert.equal(orderWithoutOferta.status, 403);
        const orderErr = await orderWithoutOferta.json();
        assert.equal(orderErr.code, 'OFERTA_REQUIRED');

        // Регистрация пользователя с подписанием публичной оферты ПЭП
        const authRes = await fetch(`${hubUrl}/api/auth/register`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                email: 'director@maslotorg.ru',
                companyName: 'ООО «Маслоторг»',
                inn: '7701234567',
                name: 'Перепелкин Р.А.',
                ofertaAccepted: true,
            }),
        }).then(r => r.json());
        assert.ok(authRes.sessionKey);
        assert.ok(authRes.licenseId);
        assert.equal(authRes.ofertaAccepted, true);
        assert.ok(authRes.ofertaSignatureId.startsWith('PEP-'));

        // После подписания оферты заказ успешно создаётся
        const orderWithOferta = await fetch(`${hubUrl}/api/orders/checkout`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${authRes.sessionKey}`,
            },
            body: JSON.stringify({ includeBasePak: false, tier: 'business', addonSeats: 10, years: 1 }),
        });
        assert.equal(orderWithOferta.status, 200);

        // Запрос к собственному ИИ-агенту сервера лицензий от клиента
        const agentReply = await fetch(`${hubUrl}/api/agent/chat`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ message: 'Рассчитай 25 мест Business', sessionKey: authRes.sessionKey }),
        }).then(r => r.json());
        assert.ok(agentReply.reply.includes('−15%'));
        assert.equal(agentReply.data.quote.volumeDiscountPercent, 15);

        // Запрос к ИИ-агенту из админки (с токеном администратора): сводка по серверу
        const admSummary = await fetch(`${hubUrl}/api/agent/chat`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${admLogin.token}`,
            },
            body: JSON.stringify({ message: 'Сводка по серверу лицензий' }),
        }).then(r => r.json());
        assert.ok(admSummary.reply.includes('Сводка центра лицензирования'));

        const npmIgnore = fs.readFileSync('.npmignore', 'utf8');
        assert.ok(npmIgnore.includes('torus/'), 'torus исключён из публикации в npm');
        assert.ok(npmIgnore.includes('license-server/'), 'license-server исключён из клиентского пакета work');

        const licPkg = JSON.parse(fs.readFileSync('license-server/package.json', 'utf8'));
        assert.equal(licPkg.name, 'work-license-server');
        assert.ok(licPkg.bin['work-license-server']);
        assert.equal(PAK_PRODUCT.baseSeats, 10);
        assert.equal(PAK_PRODUCT.includedSupportTier, 'enterprise');
    });

    it('8. Региональная франшиза: стоимость пропорциональна экономике региона, квота партнёров — населению, скидка 10%→50% — объёму продаж, обучение и сертификация', async () => {
        // 8.1 Стоимость франшизы пропорциональна экономическим характеристикам региона, а квота партнёров — населению
        const moscow = calculateFranchiseFee('RU-MOW');
        const sverdlovsk = calculateFranchiseFee('RU-SVE');
        const baseReg = calculateFranchiseFee('RU-REG');

        assert.ok(moscow.franchiseFeeRub > sverdlovsk.franchiseFeeRub);
        assert.ok(sverdlovsk.franchiseFeeRub > baseReg.franchiseFeeRub);
        assert.equal(moscow.franchiseFeeRub, FRANCHISE_PROGRAM.baseFranchiseFeeRub * moscow.economicIndex);
        assert.equal(sverdlovsk.franchiseFeeRub, FRANCHISE_PROGRAM.baseFranchiseFeeRub * sverdlovsk.economicIndex);

        // Количество партнёров региона пропорционально населению
        assert.equal(moscow.maxPartnersQuota, calculateRegionPartnerQuota(moscow.populationMillions)); // 13.1 млн -> 13 партнёров
        assert.equal(sverdlovsk.maxPartnersQuota, calculateRegionPartnerQuota(sverdlovsk.populationMillions)); // 4.2 млн -> 4 партнёра
        assert.equal(baseReg.maxPartnersQuota, 1); // 1.0 млн -> 1 партнёр
        assert.ok(moscow.maxPartnersQuota > sverdlovsk.maxPartnersQuota && sverdlovsk.maxPartnersQuota > baseReg.maxPartnersQuota);

        // 8.2 Партнёрская скидка: начальная 10%, до 50% пропорционально годовому объёму продаж
        const d0 = calculatePartnerDiscount(0);
        const d25 = calculatePartnerDiscount(25_000_000);   // 25% от 100 млн -> 10% + 0.25 * 40% = 20%
        const d50 = calculatePartnerDiscount(50_000_000);   // 50% от 100 млн -> 10% + 0.50 * 40% = 30%
        const d75 = calculatePartnerDiscount(75_000_000);   // 75% от 100 млн -> 10% + 0.75 * 40% = 40%
        const d100 = calculatePartnerDiscount(100_000_000); // 100 млн -> 50%
        const d200 = calculatePartnerDiscount(200_000_000); // потолок 50%

        assert.equal(d0.discountPercent, 10);
        assert.equal(d25.discountPercent, 20);
        assert.equal(d50.discountPercent, 30);
        assert.equal(d75.discountPercent, 40);
        assert.equal(d100.discountPercent, 50);
        assert.equal(d200.discountPercent, 50);

        // 8.3 Регистрация партнёра и проверка лимита партнёров региона по населению (на примере RU-REG с населением 1 млн = квота 1 партнёр)
        const p1Res = await fetch(`${hubUrl}/api/partners/register`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                companyName: 'ООО «Восток-Интегратор»',
                inn: '2501002003',
                regionCode: 'RU-REG',
                email: 'partner@vostok.ru',
            }),
        });
        assert.equal(p1Res.status, 200);
        const p1 = await p1Res.json();
        assert.equal(p1.discountPercent, 10, 'Начальная скидка нового партнёра = 10%');
        assert.equal(p1.regionQuota.maxPartnersQuota, 1);
        assert.equal(p1.regionQuota.availablePartnerSlots, 0);

        // Попытка зарегистрировать 2-го партнёра в регионе с квотой 1 (1 млн населения) отклоняется
        const p2Res = await fetch(`${hubUrl}/api/partners/register`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                companyName: 'ООО «Второй Кандидат»',
                regionCode: 'RU-REG',
            }),
        });
        assert.equal(p2Res.status, 400);
        const p2Err = await p2Res.json();
        assert.match(p2Err.error, /исчерпана квота партнёров/);

        // 8.4 Резервирование региональной франшизы с невозвратным залогом 100 000 ₽ и рост скидки партнёра (10% -> 30% -> 50%)
        assert.equal(FRANCHISE_PROGRAM.baseFranchiseFeeRub, 500_000);
        assert.equal(FRANCHISE_PROGRAM.reservationDepositRub, 100_000);
        assert.equal(FRANCHISE_PROGRAM.fullPaymentPeriodMonths, 12);

        const sveBefore = hubApp.store.getRegionPartnerQuotaStatus('RU-SVE');

        // Попытка зарезервировать франшизу без подписания оферты отклоняется (403 OFERTA_REQUIRED)
        const reserveNoOferta = await fetch(`${hubUrl}/api/partners/reserve`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                regionCode: 'RU-SVE',
                companyName: 'ООО «УралФраншиза»',
                inn: '6670998877',
                email: 'ceo@uralfranchise.ru',
            }),
        });
        assert.equal(reserveNoOferta.status, 403);

        // С подписанной офертой резервирование проходит успешно
        const reserveRes = await fetch(`${hubUrl}/api/partners/reserve`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                regionCode: 'RU-SVE',
                companyName: 'ООО «УралФраншиза»',
                inn: '6670998877',
                email: 'ceo@uralfranchise.ru',
                ofertaAccepted: true,
            }),
        }).then(r => r.json());
        assert.equal(reserveRes.amountRub, 100_000, 'Сразу за резервирование выставляется невозвратный залог 100 000 ₽');
        assert.equal(reserveRes.regionQuota.vacantFranchises, sveBefore.vacantFranchises - 1, 'Количество вакантных франшиз региона уменьшается на 1 при резервировании');

        // Оплата залога резерва франшизы через Webhook ЮKassa (без падения на result.license)
        const resPayWh = await fetch(`${hubUrl}/api/payments/yookassa/webhook`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                type: 'notification',
                event: 'payment.succeeded',
                object: {
                    id: reserveRes.paymentId,
                    status: 'succeeded',
                    amount: { value: '100000.00', currency: 'RUB' },
                    metadata: { orderId: reserveRes.orderId, reservationId: reserveRes.reservation.reservationId },
                },
            }),
        }).then(r => r.json());
        assert.equal(resPayWh.ok, true);
        assert.equal(resPayWh.status, 'paid');
        assert.equal(resPayWh.kind, 'franchise_reservation');

        // Конвертация резерва в действующего партнёра-франчайзи
        const activatedPartner = await fetch(`${hubUrl}/api/partners/register`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                reservationId: reserveRes.reservation.reservationId,
            }),
        }).then(r => r.json());
        assert.ok(activatedPartner.partnerId.startsWith('PRT-SVE-'));
        assert.equal(activatedPartner.companyName, 'ООО «УралФраншиза»');

        hubApp.store.recordPartnerSale(p1.partnerId, 50_000_000);
        const updatedPartner = hubApp.store.getPartnerSummary(p1.partnerId);
        assert.equal(updatedPartner.annualSalesRub, 50_000_000);
        assert.equal(updatedPartner.discountPercent, 30, 'После продажи на 50 млн ₽ скидка партнёра выросла до 30%');

        // 8.5 Программа обучения партнёров и сертификация специалистов
        assert.ok(PARTNER_TRAINING_TRACKS.length >= 4);
        const requiredTracks = PARTNER_TRAINING_TRACKS.filter(t => t.requiredForFranchise);
        assert.equal(requiredTracks.length, 3);

        for (const tr of requiredTracks) {
            const certRes = await fetch(`${hubUrl}/api/partners/certify`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    partnerId: p1.partnerId,
                    specialistName: 'Иванов Сергей Петрович',
                    email: 'ivanov@vostok.ru',
                    trackId: tr.id,
                    score: 92,
                }),
            });
            assert.equal(certRes.status, 200);
            const certData = await certRes.json();
            assert.ok(certData.certificate.certificateId.startsWith(tr.code));
        }

        const finalPartner = hubApp.store.getPartnerSummary(p1.partnerId);
        assert.equal(finalPartner.certifiedStatus, true, 'После сдачи всех обязательных курсов партнёр получает статус сертифицированного франчайзи');
        assert.equal(finalPartner.certifiedSpecialists.length, 3);
        assert.ok(REGIONS_CATALOG.length >= 15);

        // 8.6 Самостоятельная выдача лицензии ПАК партнёром: привязка оборудования, 1 год гарантии на железо и доп. доход партнёра
        const issueByPartnerRes = await fetch(`${hubUrl}/api/partners/issue-license`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                partnerId: p1.partnerId,
                hwid: 'PAK-PARTNER-HW99',
                nodeFingerprint: 'AA11-BB22-CC33-DD44',
                customer: { name: 'АО «Дальневосточный Завод»', inn: '2509988776' },
                hardwareWarrantyYears: 1,
                partnerAddons: {
                    nasBackup: true,
                    inferenceHardware: true,
                    partnerModelApiUrl: 'https://models.vostok-partner.ru/v1',
                    techSupportContract: true,
                    agentTrainingSkills: true,
                },
            }),
        });
        assert.equal(issueByPartnerRes.status, 200);
        const issuedByPartner = await issueByPartnerRes.json();
        assert.equal(issuedByPartner.license.hardware.hwid, 'PAK-PARTNER-HW99');
        assert.equal(issuedByPartner.license.hardware.warrantyYears, 1);
        assert.equal(issuedByPartner.license.hardware.warrantyProvider, 'ООО «Восток-Интегратор»');
        assert.equal(issuedByPartner.license.partner.addons.nasBackup, true);
        assert.equal(issuedByPartner.license.partner.addons.inferenceHardware, true);
        assert.equal(issuedByPartner.license.partner.addons.partnerModelApiUrl, 'https://models.vostok-partner.ru/v1');
        assert.equal(issuedByPartner.license.partner.addons.agentTrainingSkills, true);
    });

    it('9. Полный цикл автономной машины: режим «Солопренер» (1 сессия BOSS с ИИ-агентами), базовая лицензия без железа 4 млн ₽, оплата по счёту юрлица, токен владельца с URL и файлы лицензий в #system', async () => {
        // 9.1 Базовая лицензия без железа = 4 000 000 ₽
        assert.equal(PAK_HARDWARE_SPEC.baseLicensePriceRub, 4_000_000);
        assert.equal(BASE_LICENSE_PRODUCT.priceRub, 4_000_000);
        const quoteLicOnly = calculateOrderQuote({ includeBaseLicenseOnly: true, tier: 'business', addonSeats: 5, years: 2 });
        assert.equal(quoteLicOnly.baseLicenseOnlyPriceRub, 4_000_000);
        assert.equal(quoteLicOnly.baseSeats, 10);
        assert.equal(quoteLicOnly.years, 2);

        // 9.2 Чистая локальная установка без файлов лицензий в #system:
        // бесплатный режим «Солопренер» — 1 сессия (BOSS) и полностью открытая агентская ИИ-система
        const cleanSysDir = path.join(tmpDir, 'clean-node-system');
        fs.mkdirSync(cleanSysDir, { recursive: true });
        const unlic = loadLocalLicense(path.join(cleanSysDir, 'license.json'), { systemDir: cleanSysDir });
        const unlicState = evaluateLicenseState(unlic);

        assert.equal(unlicState.baseLicensed, false, 'До получения базовой лицензии командная лицензия не активна');
        assert.equal(unlicState.solopreneurMode, true, 'Активен бесплатный режим «Солопренер»');
        assert.equal(unlicState.aiAgentsEnabled, true, 'В режиме «Солопренер» агентские функции открыты полностью');
        assert.equal(unlicState.totalSeats, 1, 'В режиме «Солопренер» доступна только 1 сессия (BOSS)');

        // Проверка лицензии для агентской системы проходит свободно в режиме «Солопренер»
        assert.equal(
            assertAgentSystemLicensed({ systemDir: cleanSysDir, licensePath: path.join(cleanSysDir, 'license.json') }),
            true
        );
        try {
            await runOnce({ prompt: 'Тест агента', enforceLicense: true, systemDir: cleanSysDir });
        } catch (err) {
            assert.notEqual(err?.code, 'LICENSE_REQUIRED', 'В режиме «Солопренер» runOnce не блокируется LICENSE_REQUIRED');
        }

        // Первый пользователь (BOSS) входит свободно (1 сессия), но 2-й пользователь до загрузки базовой лицензии блокируется
        const bossSessionMap = {
            s_boss: { ssid: 's_boss', uid: 'U00000000000BOSS', lastSeen: Date.now() },
        };
        assert.throws(
            () => assertWorkplaceAvailableForLogin('U0000000000USER2', {
                sessions: bossSessionMap,
                currentSsid: 's_user2',
                license: unlic,
                isAdmin: false,
            }),
            /В бесплатном режиме «Солопренер» доступна только 1 одновременная сессия \(BOSS\)/
        );

        // 9.3 Будущий владелец регистрируется в ЛК work.odant.org, покупает базовую лицензию без железа (4 млн ₽) +
        // временную лицензию на 5 конкурентных пользователей на 2 года по договору/счёту для юр. лица (invoice)
        const ownerReg = await fetch(`${hubUrl}/api/auth/register`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                email: 'owner@autonom-ryzen.ru',
                companyName: 'АО «Автономные Системы»',
                inn: '7710203040',
                name: 'Смирнов И.В.',
                ofertaAccepted: true,
                hubUrl,
            }),
        }).then(r => r.json());
        assert.ok(ownerReg.userId.startsWith('USR-'));
        assert.ok(ownerReg.hubToken.startsWith('owk1.'));
        assert.equal(ownerReg.license.baseActivated, false, 'До оплаты заказа базовая лицензия в личном кабинете ещё не активирована');
        assert.equal(ownerReg.license.licenseFiles.length, 0, 'До оплаты заказа файлы лицензий ещё не выпущены');

        // Владелец оформляет заказ с оплатой по договору (счёту) для юр. лиц
        const invoiceOrder = await fetch(`${hubUrl}/api/orders/checkout`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${ownerReg.sessionKey}`,
            },
            body: JSON.stringify({
                includeBaseLicenseOnly: true,
                tier: 'enterprise',
                addonSeats: 5,
                years: 2,
                paymentMethod: 'invoice',
                customer: {
                    name: 'АО «Автономные Системы»',
                    inn: '7710203040',
                    kpp: '771001001',
                    email: 'owner@autonom-ryzen.ru',
                },
            }),
        }).then(r => r.json());

        assert.equal(invoiceOrder.paymentMethod, 'invoice');
        assert.equal(invoiceOrder.status, 'awaiting_invoice');
        assert.ok(invoiceOrder.invoiceNumber.startsWith('СЧ-'));
        assert.ok(invoiceOrder.contractNumber.startsWith('ДОГ-'));
        // 4 000 000 + (5 * 20 000 * 2 - 5% скидка = 190 000) = 4 190 000 ₽
        assert.equal(invoiceOrder.amountRub, 4_190_000);

        // Проверяем печатную форму Счёта-договора
        const invoiceHtml = await fetch(invoiceOrder.invoiceUrl).then(r => r.text());
        assert.ok(invoiceHtml.includes(invoiceOrder.invoiceNumber));
        assert.ok(invoiceHtml.includes('АО «Автономные Системы»'));
        assert.match(invoiceHtml, /4[\s\u00a0]+190[\s\u00a0]+000/);

        // Администратор подтверждает оплату по счёту/договору
        const admSecret = ['odant', 'admin'].join('-');
        const admAuth = await fetch(`${hubUrl}/api/admin/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ login: 'admin', password: admSecret }),
        }).then(r => r.json());

        const confirmedInvoice = await fetch(`${hubUrl}/api/admin/orders/${invoiceOrder.orderId}/confirm-invoice`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${admAuth.token}`,
            },
            body: JSON.stringify({
                paymentOrderNumber: 'ПП-842 от 11.11.2026',
            }),
        }).then(r => r.json());
        assert.equal(confirmedInvoice.order.status, 'paid');
        assert.equal(confirmedInvoice.license.totalSeats, 15, '10 вечных базовых + 5 временных = 15 мест');

        // 9.4 Владелец генерирует в ЛК токен (содержащий URL сервера поддержки) и привязывает его к локальному WORK
        const tokGen = await fetch(`${hubUrl}/api/cabinet/token`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${ownerReg.sessionKey}`,
            },
            body: JSON.stringify({ hubUrl }),
        }).then(r => r.json());

        assert.equal(tokGen.ok, true);
        const parsedTok = parseOwnerAccessToken(tokGen.token);
        assert.equal(parsedTok.payload.hubUrl, hubUrl, 'Токен содержит URL сервера поддержки');
        assert.equal(parsedTok.payload.accountId, ownerReg.userId, 'Токен привязан к аккаунту владельца');
        assert.equal(verifyOwnerAccessToken(tokGen.token, hubApp.store.authorityKeys.publicKey), true);

        // Привязываем токен к локальной системе WORK (которая до этого была без лицензии в cleanSysDir)
        const boundStatus = await bindOwnerTokenAndSync({
            token: tokGen.token,
            systemDir: cleanSysDir,
            licensePath: path.join(cleanSysDir, 'license.json'),
        });

        assert.equal(boundStatus.baseLicensed, true, 'Первичная постоянная лицензия активирована');
        assert.equal(boundStatus.aiAgentsEnabled, true, 'Ограничения сняты: агентская ИИ-система включена');
        assert.equal(boundStatus.baseSeats, 10, '10 вечных пользователей');
        assert.equal(boundStatus.addonSeats, 5, '+5 временных конкурентных пользователей на 2 года');
        assert.equal(boundStatus.totalSeats, 15);
        assert.equal(boundStatus.ownerAccountId, ownerReg.userId, 'Лицензии связаны с аккаунтом владельца');
        assert.equal(boundStatus.tokenBinding.bound, true);
        assert.equal(boundStatus.tokenBinding.hubUrl, hubUrl);

        // Проверяем, что в папке #system созданы отдельные подписанные файлы лицензий (.lic.json):
        // 1 файл базовой вечной лицензии и 1 файл дополнительной временной лицензии
        const savedLicFiles = loadLicenseFilesFromSystem(cleanSysDir);
        assert.equal(savedLicFiles.length, 2, 'В папке #system лежат отдельные файлы базовой и временной лицензий');
        const baseFile = savedLicFiles.find(f => f.kind === 'base');
        const addonFile = savedLicFiles.find(f => f.kind === 'addon');
        assert.ok(baseFile && baseFile.perpetual === true && baseFile.seats === 10);
        assert.ok(addonFile && addonFile.perpetual === false && addonFile.seats === 5 && addonFile.years === 2);
        assert.equal(verifyLicenseFile(baseFile, hubApp.store.authorityKeys.publicKey), true);
        assert.equal(verifyLicenseFile(addonFile, hubApp.store.authorityKeys.publicKey), true);
        assert.equal(baseFile.ownerAccountId, ownerReg.userId);
        assert.equal(addonFile.ownerAccountId, ownerReg.userId);

        // Теперь агентская система проходит проверку без ошибок!
        assert.equal(
            assertAgentSystemLicensed({ systemDir: cleanSysDir, licensePath: path.join(cleanSysDir, 'license.json') }),
            true
        );
    });

    it('10. Автоматическое обновление через npm с сохранением пользовательских баз, классов, файлов и настроек', async () => {
        const workRoot = path.join(tmpDir, 'work-install-dir');
        const v1Source = path.join(tmpDir, 'npm-v1.0.3');
        const v2Source = path.join(tmpDir, 'npm-v1.0.4');

        const writeRel = (base, rel, content) => {
            const full = path.join(base, rel);
            fs.mkdirSync(path.dirname(full), { recursive: true });
            fs.writeFileSync(full, content, 'utf8');
        };

        // 10.1 Разворачиваем начальную установку v1.0.3
        writeRel(workRoot, 'package.json', JSON.stringify({ name: 'odant-work', version: '1.0.3', dependencies: { ws: '^8.0.0' } }, null, 2));
        writeRel(workRoot, 'sources/work.js', '// engine v1.0.3\nexport const ENGINE_VER = "1.0.3";\n');
        writeRel(workRoot, 'MODULES/Register/CATALOGS/Контрагенты/$catalog/class.js', 'export default { label: "Контрагенты v1" };\n');
        writeRel(workRoot, 'MODULES/Register/CATALOGS/Номенклатура/$catalog/class.js', 'export default { label: "Номенклатура v1" };\n');

        // Фиксируем базовый манифест поставки v1.0.3 в #system/package-manifest.json
        const initialManifest = ensurePackageManifest(workRoot);
        assert.equal(initialManifest.version, '1.0.3');

        // 10.2 Пользователь работает в системе:
        // - создаёт организацию и базу данных work.db
        // - привязывает токен и сохраняет лицензии в #system
        // - дорабатывает под себя класс «Контрагенты» (добавляет пользовательское поле customField)
        // - а класс «Номенклатура» НЕ трогает
        const sampleTok = ['owk1', 'test', 'sig'].join('.');
        writeRel(workRoot, '#system/owner-token.json', JSON.stringify({ token: sampleTok, hubUrl: 'https://work.odant.org' }));
        writeRel(workRoot, 'PROJECTS/Маслоторг/$project/#system/work.db', 'SQLITE_USER_DATABASE_BYTES');
        writeRel(workRoot, 'USERS/U00000000000BOSS/$user/class.js', 'export default { label: "Директор" };\n');
        writeRel(workRoot, 'MODULES/Register/CATALOGS/Контрагенты/$catalog/class.js', 'export default { label: "Контрагенты (доработано клиентом)", customField: true };\n');

        // 10.3 Выходит релиз v1.0.4 в npm: обновлено ядро sources/work.js, оба класса в MODULES и добавлен новый класс «Договоры»
        writeRel(v2Source, 'package.json', JSON.stringify({ name: 'odant-work', version: '1.0.4', dependencies: { ws: '^8.0.0' } }, null, 2));
        writeRel(v2Source, 'sources/work.js', '// engine v1.0.4\nexport const ENGINE_VER = "1.0.4";\n');
        writeRel(v2Source, 'MODULES/Register/CATALOGS/Контрагенты/$catalog/class.js', 'export default { label: "Контрагенты v2 из npm" };\n');
        writeRel(v2Source, 'MODULES/Register/CATALOGS/Номенклатура/$catalog/class.js', 'export default { label: "Номенклатура v2 из npm" };\n');
        writeRel(v2Source, 'MODULES/Register/CATALOGS/Договоры/$catalog/class.js', 'export default { label: "Договоры v2 (новый класс)" };\n');

        // Применяем автообновление до v1.0.4
        const report = applyUpdateFromDirectory({
            sourceDir: v2Source,
            rootDir: workRoot,
            newVersion: '1.0.4',
        });

        assert.equal(report.fromVersion, '1.0.3');
        assert.equal(report.toVersion, '1.0.4');
        assert.ok(report.updatedCore.includes('sources/work.js'), 'Ядро движка обновлено до v1.0.4');
        assert.ok(report.updatedClean.includes('MODULES/Register/CATALOGS/Номенклатура/$catalog/class.js'), 'Неизменённый пользователем класс обновлён');
        assert.ok(report.added.includes('MODULES/Register/CATALOGS/Договоры/$catalog/class.js'), 'Новый класс из релиза добавлен');
        assert.ok(report.preservedUserModified.includes('MODULES/Register/CATALOGS/Контрагенты/$catalog/class.js'), 'Изменённый пользователем класс сохранён!');

        // Проверяем файлы на диске после обновления
        const counterpartiesDisk = fs.readFileSync(path.join(workRoot, 'MODULES/Register/CATALOGS/Контрагенты/$catalog/class.js'), 'utf8');
        assert.ok(counterpartiesDisk.includes('customField: true'), 'Пользовательские изменения в классе сохранены');

        const nomenclatureDisk = fs.readFileSync(path.join(workRoot, 'MODULES/Register/CATALOGS/Номенклатура/$catalog/class.js'), 'utf8');
        assert.ok(nomenclatureDisk.includes('Номенклатура v2 из npm'), 'Неизменённый класс обновился');

        assert.equal(
            fs.readFileSync(path.join(workRoot, 'PROJECTS/Маслоторг/$project/#system/work.db'), 'utf8'),
            'SQLITE_USER_DATABASE_BYTES',
            'База данных организации полностью сохранена'
        );
        assert.ok(fs.existsSync(path.join(workRoot, '#system/owner-token.json')), 'Настройки и токен в #system сохранены');
        assert.ok(fs.existsSync(path.join(workRoot, 'USERS/U00000000000BOSS/$user/class.js')), 'Профиль пользователя сохранён');
    });

    it('11. Криптографическая защита от подделки license-server (Ed25519 Public Key Pinning): чужой сервер лицензий отвергается', async () => {
        // Разворачиваем сторонний («пиратский») экземпляр license-server со своей собственной парой ключей Ed25519
        const fakeHubApp = createLicenseServerApp({
            dataDir: path.join(tmpDir, 'fake-hub-data'),
            publicOrigin: 'https://fake-license.example.org',
        });
        assert.notEqual(
            fakeHubApp.store.authorityKeys.publicKey,
            hubApp.store.authorityKeys.publicKey,
            'Чужой экземпляр license-server имеет собственные ключи и не знает закрытого ключа ODANT'
        );

        // Злоумышленник регистрирует аккаунт и выпускает токен и лицензию на своём фейковом сервере
        const fakeUser = fakeHubApp.store.registerOrLoginUser({
            email: 'hacker@fake.example.org',
            companyName: 'Fake Corp',
            inn: '0000000000',
            ofertaAccepted: true,
            hubUrl: 'https://fake-license.example.org',
        });
        const fakeSummary = fakeHubApp.store.issueOrUpdateLicense({
            licenseId: fakeUser.licenseId,
            baseActivated: true,
        });
        const fakeBaseFile = fakeSummary.licenseFiles.find(f => f.kind === 'base')?.licenseFile;
        assert.ok(fakeUser.hubToken.startsWith('owk1.'));
        assert.ok(fakeBaseFile?.signature);

        // 11.1 Локальный WORK НЕ доверяет полю issuerPublicKey внутри токена/файла и проверяет только по пиннингу ключей ODANT
        assert.equal(
            verifyOwnerAccessToken(fakeUser.hubToken),
            false,
            'Токен, подписанный сторонним license-server, отвергается'
        );
        assert.equal(
            verifyLicenseFile(fakeBaseFile),
            false,
            'Файл лицензии (.lic.json), подписанный сторонним license-server, отвергается'
        );
        assert.equal(
            verifyLicenseCertificate(fakeSummary.certificate),
            false,
            'Сертификат, подписанный сторонним license-server, отвергается'
        );

        // 11.2 Попытка привязать фейковый токен к локальной системе WORK блокируется ДО сетевого обращения
        const victimSysDir = path.join(tmpDir, 'victim-system');
        fs.mkdirSync(victimSysDir, { recursive: true });
        await assert.rejects(
            () => bindOwnerTokenAndSync({
                token: fakeUser.hubToken,
                systemDir: victimSysDir,
            }),
            /подпись не принадлежит официальному центру сертификации ODANT/
        );

        // 11.3 Даже если злоумышленник вручную скопирует фейковый .lic.json и license.json в папку #system,
        // локальный WORK проигнорирует их и оставит систему в режиме «Солопренер» (1 место, без 10 командных мест)
        fs.writeFileSync(
            path.join(victimSysDir, 'license-base-FAKE.lic.json'),
            JSON.stringify(fakeBaseFile, null, 2),
            'utf8'
        );
        fs.writeFileSync(
            path.join(victimSysDir, 'license.json'),
            JSON.stringify(fakeSummary.certificate, null, 2),
            'utf8'
        );

        const loadedAfterAttack = loadLocalLicense(path.join(victimSysDir, 'license.json'), { systemDir: victimSysDir });
        const stateAfterAttack = evaluateLicenseState(loadedAfterAttack);
        assert.equal(stateAfterAttack.baseLicensed, false, 'Поддельные файлы лицензий в #system не активируют базовую лицензию');
        assert.equal(stateAfterAttack.solopreneurMode, true, 'Система остаётся в режиме «Солопренер»');
        assert.equal(stateAfterAttack.totalSeats, 1, 'Доступна только 1 пользовательская сессия (10 мест не открываются)');
    });

    it('12. Личный кабинет: Реестр серверов (N устройств со своими токенами и лицензиями) и Реестр франшиз (лимит 1 на регион, таймер 15 мин ЮKassa, 12-месячный график погашения)', async () => {
        // 12.1 Регистрируем владельца в Личном кабинете
        const userReg = await fetch(`${hubUrl}/api/auth/register`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                email: 'multi-owner@odant.org',
                companyName: 'ГК «МультиСервер и Франшиза»',
                inn: '7701992233',
                ofertaAccepted: true,
                hubUrl,
            }),
        }).then(r => r.json());

        assert.equal(userReg.servers.length, 1, 'По умолчанию создан 1-й сервер в реестре');
        const srv1 = userReg.servers[0];

        // 12.2 Пользователь самостоятельно добавляет 2-й и 3-й серверы (устройства) WORK в реестр
        const addSrv2 = await fetch(`${hubUrl}/api/cabinet/servers/create`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${userReg.sessionKey}` },
            body: JSON.stringify({ serverName: 'Сервер Филиал Казань', hubUrl }),
        }).then(r => r.json());
        assert.equal(addSrv2.ok, true);
        assert.equal(addSrv2.user.servers.length, 2);
        const srv2 = addSrv2.server;

        const addSrv3 = await fetch(`${hubUrl}/api/cabinet/servers/create`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${userReg.sessionKey}` },
            body: JSON.stringify({ serverName: 'Сервер Филиал Краснодар', hubUrl }),
        }).then(r => r.json());
        assert.equal(addSrv3.ok, true);
        assert.equal(addSrv3.user.servers.length, 3);
        const srv3 = addSrv3.server;

        // У каждого сервера свой уникальный licenseId и свой собственный токен owk1...
        assert.notEqual(srv1.licenseId, srv2.licenseId);
        assert.notEqual(srv2.licenseId, srv3.licenseId);
        assert.notEqual(srv1.hubToken, srv2.hubToken);
        assert.notEqual(srv2.hubToken, srv3.hubToken);
        assert.equal(parseOwnerAccessToken(srv2.hubToken).payload.licenseId, srv2.licenseId, 'В токене 2-го сервера зашит именно его licenseId');

        // Оформляем и оплачиваем базовую лицензию + 10 доп. мест ТОЛЬКО для 2-го сервера (Казань)
        const orderSrv2 = await fetch(`${hubUrl}/api/cabinet/orders/draft`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${userReg.sessionKey}` },
            body: JSON.stringify({
                licenseId: srv2.licenseId,
                includeBaseLicenseOnly: true,
                tier: 'business',
                addonSeats: 10,
                years: 1,
            }),
        }).then(r => r.json());
        assert.equal(orderSrv2.order.licenseId, srv2.licenseId);

        const paySrv2 = await fetch(`${hubUrl}/api/cabinet/orders/pay`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${userReg.sessionKey}` },
            body: JSON.stringify({ orderId: orderSrv2.order.orderId, paymentMethod: 'yookassa' }),
        }).then(r => r.json());

        await fetch(`${hubUrl}/api/payments/yookassa/webhook`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                type: 'notification',
                event: 'payment.succeeded',
                object: {
                    id: paySrv2.paymentId,
                    status: 'succeeded',
                    amount: { value: Number(orderSrv2.order.amountRub).toFixed(2), currency: 'RUB' },
                    metadata: { orderId: orderSrv2.order.orderId, licenseId: srv2.licenseId },
                },
            }),
        });

        // Привязываем токен 2-го сервера к локальной папке #system второго устройства:
        // он получает свои 20 мест (10 вечных + 10 доп.), в то время как 1-й сервер остаётся неактивированным!
        const sysDirSrv2 = path.join(tmpDir, 'kazan-server-system');
        fs.mkdirSync(sysDirSrv2, { recursive: true });
        const syncedSrv2 = await bindOwnerTokenAndSync({
            token: srv2.hubToken,
            systemDir: sysDirSrv2,
            licensePath: path.join(sysDirSrv2, 'license.json'),
        });
        assert.equal(syncedSrv2.licenseId, srv2.licenseId);
        assert.equal(syncedSrv2.baseLicensed, true);
        assert.equal(syncedSrv2.totalSeats, 20);
        assert.equal(hubApp.store.getLicenseSummary(srv1.licenseId).baseActivated, false, '1-й сервер остался со своей отдельной (неактивированной) лицензией');

        // 12.3 Реестр франшиз: резервирование в разных регионах и запрет >1 франшизы в одном регионе
        const resTat1 = await fetch(`${hubUrl}/api/cabinet/orders/draft`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${userReg.sessionKey}` },
            body: JSON.stringify({ kind: 'franchise_reservation', regionCode: 'RU-TAT' }),
        }).then(r => r.json());
        assert.equal(resTat1.ok, true);
        assert.ok(resTat1.confirmationUrl, 'Сразу создаётся платёж ЮKassa на начальный взнос 100 000 ₽');
        assert.equal(resTat1.reservation.paymentSchedule.length, 12, 'Сформирован годовой график из 12 ежемесячных платежей');

        // Попытка зарезервировать 2-ю франшизу в том же регионе (RU-TAT) тем же пользователем отклоняется
        const resTatDup = await fetch(`${hubUrl}/api/cabinet/orders/draft`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${userReg.sessionKey}` },
            body: JSON.stringify({ kind: 'franchise_reservation', regionCode: 'RU-TAT' }),
        });
        assert.equal(resTatDup.status, 400);
        const dupErr = await resTatDup.json();
        assert.match(dupErr.error, /нельзя резервировать более 1 франшизы в одном регионе/);

        // В другом регионе (RU-KDA) этот же пользователь успешно резервирует вторую франшизу (с коротким таймером 50 мс для проверки автоотмены)
        const kdaBefore = hubApp.store.getRegionPartnerQuotaStatus('RU-KDA').vacantFranchises;
        const resKda = await fetch(`${hubUrl}/api/cabinet/orders/draft`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${userReg.sessionKey}` },
            body: JSON.stringify({ kind: 'franchise_reservation', regionCode: 'RU-KDA', depositTtlMs: 40 }),
        }).then(r => r.json());
        assert.equal(resKda.ok, true);
        assert.equal(hubApp.store.getRegionPartnerQuotaStatus('RU-KDA').vacantFranchises, kdaBefore - 1);

        // Ждём истечения таймера оплаты залога (симуляция 15 минут) -> резерв RU-KDA автоматически отменяется и освобождает слот
        await new Promise(r => setTimeout(r, 80));
        assert.equal(hubApp.store.getRegionPartnerQuotaStatus('RU-KDA').vacantFranchises, kdaBefore, 'После истечения таймера неоплаченный резерв автоматически отменён и квота освобождена');
        assert.equal(hubApp.store.state.reservations[resKda.reservation.reservationId].status, 'expired');

        // 12.4 Оплата начального взноса по франшизе RU-TAT через ЮKassa и погашение ежемесячного графика
        await fetch(`${hubUrl}/api/payments/yookassa/webhook`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                type: 'notification',
                event: 'payment.succeeded',
                object: {
                    id: resTat1.paymentId,
                    status: 'succeeded',
                    amount: { value: '100000.00', currency: 'RUB' },
                    metadata: { orderId: resTat1.order.orderId, reservationId: resTat1.reservation.reservationId },
                },
            }),
        });

        const tatAfterDeposit = hubApp.store.getFranchiseSummary(resTat1.reservation.reservationId);
        assert.equal(tatAfterDeposit.depositPaid, true);
        assert.equal(tatAfterDeposit.paidMonthsCount, 0);
        assert.equal(tatAfterDeposit.totalMonthsCount, 12);

        // Оплачиваем 1-й ежемесячный платёж по графику через ЮKassa
        const payMonth1 = await fetch(`${hubUrl}/api/cabinet/franchises/pay-installment`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${userReg.sessionKey}` },
            body: JSON.stringify({
                reservationId: resTat1.reservation.reservationId,
                monthNumber: 1,
                paymentMethod: 'yookassa',
            }),
        }).then(r => r.json());
        assert.equal(payMonth1.ok, true);

        await fetch(`${hubUrl}/api/payments/yookassa/webhook`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                type: 'notification',
                event: 'payment.succeeded',
                object: {
                    id: payMonth1.paymentId,
                    status: 'succeeded',
                    amount: { value: Number(payMonth1.order.amountRub).toFixed(2), currency: 'RUB' },
                    metadata: { orderId: payMonth1.order.orderId, reservationId: resTat1.reservation.reservationId },
                },
            }),
        });

        const tatAfterMonth1 = hubApp.store.getFranchiseSummary(resTat1.reservation.reservationId);
        assert.equal(tatAfterMonth1.paidMonthsCount, 1, '1-й месяц из 12 отмечен оплаченным');

        // Досрочно погашаем весь оставшийся график (месяцы 2..12)
        const payEarly = await fetch(`${hubUrl}/api/cabinet/franchises/pay-installment`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${userReg.sessionKey}` },
            body: JSON.stringify({
                reservationId: resTat1.reservation.reservationId,
                earlyPayoff: true,
                paymentMethod: 'yookassa',
            }),
        }).then(r => r.json());
        assert.equal(payEarly.ok, true);
        assert.equal(payEarly.order.amountRub, tatAfterMonth1.remainingFranchiseFeeRub);

        await fetch(`${hubUrl}/api/payments/yookassa/webhook`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                type: 'notification',
                event: 'payment.succeeded',
                object: {
                    id: payEarly.paymentId,
                    status: 'succeeded',
                    amount: { value: Number(payEarly.order.amountRub).toFixed(2), currency: 'RUB' },
                    metadata: { orderId: payEarly.order.orderId, reservationId: resTat1.reservation.reservationId },
                },
            }),
        });

        const tatFinal = hubApp.store.getFranchiseSummary(resTat1.reservation.reservationId);
        assert.equal(tatFinal.paidMonthsCount, 12, 'Все 12 месяцев графика закрыты');
        assert.equal(tatFinal.remainingFranchiseFeeRub, 0, 'Остаток паушального взноса = 0 ₽');
        assert.equal(tatFinal.status, 'paid_in_full');

        // 12.5 Бессрочная сессия в браузере (wks_1...): переживает очистку памяти/перезапуск контейнера до явного нажатия «Выйти»
        assert.ok(userReg.sessionKey.startsWith('wks_1.'), 'Выпущен криптографически подписанный токен сессии');
        delete hubApp.store.state.users['multi-owner@odant.org'];
        const meAfterRestart = await fetch(`${hubUrl}/api/auth/me`, {
            headers: { 'Cookie': `odant_work_session=${encodeURIComponent(userReg.sessionKey)}` },
        }).then(r => r.json());
        assert.equal(meAfterRestart.authenticated, true, 'Сессия автоматически восстановлена из подписанного токена после перезапуска');
        assert.equal(meAfterRestart.user.email, 'multi-owner@odant.org');

        // После явного нажатия «Выйти» (/api/auth/logout) токен отзывается
        await fetch(`${hubUrl}/api/auth/logout`, {
            method: 'POST',
            headers: { 'Authorization': `Bearer ${userReg.sessionKey}` },
            body: JSON.stringify({}),
        });
        const meAfterLogout = await fetch(`${hubUrl}/api/auth/me`, {
            headers: { 'Authorization': `Bearer ${userReg.sessionKey}` },
        });
        assert.equal(meAfterLogout.status, 401, 'После нажатия «Выйти» сессия завершается');
    });

    it('13. Развёртывание в чистую папку (D:\\WORK -> npx odant-work): sources/data/api.js на месте, локальные организации исключены из .npmignore, обёртка package.json защищена от ENOSELF', async () => {
        const npmIgnore = fs.readFileSync(path.resolve('.npmignore'), 'utf8');
        assert.ok(!/^data\/$/m.test(npmIgnore), 'В .npmignore нет глобального правила data/, съедавшего sources/data/*');
        assert.ok(/^\/data\/$/m.test(npmIgnore), 'В .npmignore используется корневое правило /data/');
        assert.ok(/^\/PROJECTS\/\*\/$/m.test(npmIgnore), 'В .npmignore исключены все проекты из /PROJECTS/*/');
        assert.ok(/^!\/PROJECTS\/\$domain\/$/m.test(npmIgnore), 'В .npmignore оставлена только системная метапапка /PROJECTS/$domain/');

        const hostWorkDir = path.join(tmpDir, 'd-work-host');
        const pkgSourceDir = path.join(tmpDir, 'nm-odant-work');
        const writeRel = (base, rel, content) => {
            const full = path.join(base, rel);
            fs.mkdirSync(path.dirname(full), { recursive: true });
            fs.writeFileSync(full, content, 'utf8');
        };

        // Эмулируем папку D:\WORK после `npm i odant-work`
        writeRel(hostWorkDir, 'package.json', JSON.stringify({ dependencies: { 'odant-work': '^1.0.14' } }, null, 2));
        writeRel(pkgSourceDir, 'package.json', JSON.stringify({ name: 'odant-work', version: '1.0.14', type: 'module', dependencies: { ws: '^8.21.0' } }, null, 2));
        writeRel(pkgSourceDir, 'sources/data/api.js', 'export const DATA_METHODS = {};\n');
        writeRel(pkgSourceDir, '$server/$folder/class.js', 'export default { label: "v1" };\n');

        const report = applyUpdateFromDirectory({
            sourceDir: pkgSourceDir,
            rootDir: hostWorkDir,
            newVersion: '1.0.14',
        });

        assert.equal(report.toVersion, '1.0.14');
        assert.ok(fs.existsSync(path.join(hostWorkDir, 'sources/data/api.js')), 'sources/data/api.js развёрнут в рабочую папку');
        assert.ok(fs.existsSync(path.join(hostWorkDir, '$server/$folder/class.js')), '$server/$folder/class.js развёрнут в рабочую папку');
        const hostPkgAfter = JSON.parse(fs.readFileSync(path.join(hostWorkDir, 'package.json'), 'utf8'));
        assert.notEqual(hostPkgAfter.name, 'odant-work', 'Имя пакета в рабочей папке не конфликтует с odant-work (защита от npm ENOSELF)');
        assert.equal(hostPkgAfter.version, '1.0.14');

        // Пользователь модифицирует $server/$folder/class.js и проходит через ДВА обновления подряд (1.0.15 и 1.0.16)
        writeRel(hostWorkDir, '$server/$folder/class.js', 'export default { label: "user-custom-server" };\n');
        writeRel(pkgSourceDir, '$server/$folder/class.js', 'export default { label: "v2" };\n');
        const rep15 = applyUpdateFromDirectory({ sourceDir: pkgSourceDir, rootDir: hostWorkDir, newVersion: '1.0.15' });
        assert.ok(rep15.preservedUserModified.includes('$server/$folder/class.js'));

        writeRel(pkgSourceDir, '$server/$folder/class.js', 'export default { label: "v3" };\n');
        const rep16 = applyUpdateFromDirectory({ sourceDir: pkgSourceDir, rootDir: hostWorkDir, newVersion: '1.0.16' });
        assert.ok(rep16.preservedUserModified.includes('$server/$folder/class.js'), 'И на втором подряд обновлении кастомизированный файл остаётся защищённым');
        assert.ok(fs.readFileSync(path.join(hostWorkDir, '$server/$folder/class.js'), 'utf8').includes('user-custom-server'));
    });

    it('14. Шаблон организации BASE_TEMPLATE: 3 уровня создания организации (1. Пустая, 2. С типовой конфигурацией, 3. С демоданными «Моё предприятие»)', async () => {
        const {
            BASE_TEMPLATE_PRESETS,
            buildBasePassportClassJs,
            scaffoldBaseOrganizationSync,
            seedBaseTemplateDemoData,
        } = await import('../sources/server/class/base-template.js');
        const { openDataDb } = await import('../sources/data/db.js');
        const { refreshClasses, getClass } = await import('../sources/data/classes.js');
        const { queryObjects } = await import('../sources/data/objects.js');
        const { trialBalance } = await import('../sources/data/reports.js');

        assert.deepEqual(BASE_TEMPLATE_PRESETS.map(p => p.id), ['empty', 'standard', 'demo']);

        const orgsTestRoot = path.join(tmpDir, 'base-template-root');
        fs.mkdirSync(path.join(orgsTestRoot, 'PROJECTS', '$domain'), { recursive: true });
        fs.writeFileSync(path.join(orgsTestRoot, 'PROJECTS', '$domain', 'class.js'), 'export default { label: "Организации" };\n');
        // Копируем эталонные модули Register и Geo
        fs.cpSync(path.resolve('MODULES'), path.join(orgsTestRoot, 'MODULES'), { recursive: true, filter: p => !/[\\/](#runtime|#weights|#datasets|#cache|#tmp|#secret)([\\/]|$)/.test(p) });

        // 1) Режим «empty» (1. Пустая)
        const emptyDir = path.join(orgsTestRoot, 'PROJECTS', 'ПустаяОрг');
        fs.mkdirSync(path.join(emptyDir, '$project'), { recursive: true });
        fs.writeFileSync(path.join(emptyDir, '$project', 'class.js'), buildBasePassportClassJs({ id: 'ПустаяОрг', preset: 'empty' }));
        scaffoldBaseOrganizationSync({
            targetDir: emptyDir,
            orgId: 'ПустаяОрг',
            modulesRoot: path.join(orgsTestRoot, 'MODULES'),
            preset: 'empty',
        });
        assert.ok(fs.existsSync(path.join(emptyDir, 'MODULES', '$domain', 'class.js')));
        assert.ok(!fs.existsSync(path.join(emptyDir, 'accounting')), 'В пустой организации нет предустановленных подразделений');

        // 2) Режим «standard» (2. С типовой конфигурацией)
        const stdDir = path.join(orgsTestRoot, 'PROJECTS', 'ТиповаяОрг');
        fs.mkdirSync(path.join(stdDir, '$project'), { recursive: true });
        fs.writeFileSync(path.join(stdDir, '$project', 'class.js'), buildBasePassportClassJs({ id: 'ТиповаяОрг', preset: 'standard' }));
        scaffoldBaseOrganizationSync({
            targetDir: stdDir,
            orgId: 'ТиповаяОрг',
            modulesRoot: path.join(orgsTestRoot, 'MODULES'),
            preset: 'standard',
        });
        for (const deptId of ['administration', 'accounting', 'sales', 'purchasing', 'warehouse', 'production', 'logistics', 'hr']) {
            assert.ok(fs.existsSync(path.join(stdDir, deptId, '$department', 'class.js')), `Создано подразделение ${deptId}`);
        }
        assert.ok(fs.existsSync(path.join(stdDir, 'MODULES', 'Учёт и процессы', 'Register', 'REGISTER', '01', '$account', 'class.js')), 'Развёрнут полный план счетов (01..99)');
        assert.ok(fs.existsSync(path.join(stdDir, 'MODULES', 'Учёт и процессы', 'Register', 'REGISTER', '50', '$account', 'class.js')), 'Развёрнут счёт 50 Касса');

        // 3) Режим «demo» (3. С демоданными — «Моё предприятие»)
        const demoId = 'Моё предприятие';
        const demoDir = path.join(orgsTestRoot, 'PROJECTS', demoId);
        fs.mkdirSync(path.join(demoDir, '$project'), { recursive: true });
        fs.writeFileSync(path.join(demoDir, '$project', 'class.js'), buildBasePassportClassJs({ id: demoId, preset: 'demo' }));
        scaffoldBaseOrganizationSync({
            targetDir: demoDir,
            orgId: demoId,
            modulesRoot: path.join(orgsTestRoot, 'MODULES'),
            preset: 'demo',
        });
        const seedRes = await seedBaseTemplateDemoData({ rootDir: orgsTestRoot, orgId: demoId });
        assert.equal(seedRes.seeded, true);

        const dbFile = path.join(demoDir, '$project', '#system', 'work.db');
        assert.ok(fs.existsSync(dbFile), 'Создана изолированная БД Моё предприятие/$project/#system/work.db');
        const db = await openDataDb(dbFile);
        try {
            await refreshClasses(db, orgsTestRoot);
            // Проверим, что все ссылки LINKS во всех 8 подразделениях ведут на реально существующие классы
            for (const deptId of ['administration', 'accounting', 'sales', 'purchasing', 'warehouse', 'production', 'logistics', 'hr']) {
                const cls = getClass(db, `/PROJECTS/${demoId}/${deptId}`);
                assert.ok(cls, `Класс подразделения ${deptId} загружен в БД`);
                const checkLinks = (roles) => {
                    for (const r of roles || []) {
                        assert.deepEqual(r.USERS, []);
                        for (const l of r.LINKS || []) {
                            assert.ok(getClass(db, l.id), `Ссылка ${l.id} в ${deptId}/${r.id} указывает на существующий класс`);
                        }
                        checkLinks(r.ROLES);
                    }
                };
                checkLinks(cls.own?.['#security']?.ROLES);
            }
            const items = queryObjects(db, { cid: `/PROJECTS/${demoId}/MODULES/Register/CATALOGS/Номенклатура` });
            assert.ok(items.total >= 4, 'Справочник Номенклатура заполнен демо-объектами');
            const tb = trialBalance(db, { prefix: `/PROJECTS/${demoId}/MODULES/Register/REGISTER` });
            assert.ok(tb.rows.length >= 10, 'Оборотно-сальдовая ведомость «Моего предприятия» содержит проводки по счетам');
        }
        finally {
            db.close();
        }
    });

    it('15. Регистрация первого пользователя (BOSS) на новом компьютере без настроенного почтового сервера + горячий подхват $server/#secret/email.json', async () => {
        await import('../sources/reactor.js');
        await import('../sources/server/server.js');
        const { authMethods, uidOfEmail } = await import('../sources/host/auth-methods.js');
        const { getMailer } = await import('../sources/host/mail.js');

        const prevNoMail = process.env.WORK_NO_MAIL;
        const prevCwd = process.cwd();
        const isolatedCwd = fs.mkdtempSync(path.join(os.tmpdir(), 'work-clean-pc-'));
        process.env.WORK_NO_MAIL = '1';
        process.chdir(isolatedCwd);
        try {
            assert.equal(getMailer(), null, 'Почтовый сервер отключён (эмуляция чистого ПК)');
            const firstEmail = 'boss@new-pc.local';
            const firstUid = uidOfEmail(firstEmail);
            const mockServerFirst = {
                $users: Promise.resolve({ items: Promise.resolve([]) }),
            };
            const prevWork = globalThis.WORK;
            globalThis.WORK = { init: Promise.resolve(), DATA: { '#security': { BOSS: [] } } };
            try {
                const session1 = {};
                const res1 = await authMethods.user_register_start.call(mockServerFirst, {
                    post: { email: firstEmail, uid: firstUid },
                    session: session1,
                });
                assert.ok(res1 && typeof res1 === 'object' && /^\d{6}$/.test(res1.autoCode), 'Первому пользователю (BOSS) сразу возвращается autoCode для 1-клик регистрации без SMTP');
                assert.equal(session1.registration.code, res1.autoCode);

                // После того как первый BOSS зарегистрирован, второй пользователь без почтового сервера получает понятную подсказку
                const mockServerSecond = {
                    $users: Promise.resolve({ items: Promise.resolve([{ id: firstUid }]) }),
                };
                globalThis.WORK = { init: Promise.resolve(), DATA: { '#security': { BOSS: [firstUid] } } };
                await assert.rejects(
                    () => authMethods.user_register_start.call(mockServerSecond, {
                        post: { email: 'user2@new-pc.local' },
                        session: {},
                    }),
                    /Почтовый сервер не настроен/
                );
            }
            finally {
                globalThis.WORK = prevWork;
            }
        }
        finally {
            process.chdir(prevCwd);
            try { fs.rmSync(isolatedCwd, { recursive: true, force: true }); } catch {}
            if (prevNoMail === undefined)
                delete process.env.WORK_NO_MAIL;
            else
                process.env.WORK_NO_MAIL = prevNoMail;
        }
    });

    it('16. Контур /MODELS: чистота дистрибутива (нет odant/Halogen, пустой Local), российские провайдеры (GigaChat, Yandex, T-Bank, MTS-AI), быстрое подключение внешних провайдеров и флаг aiActive', async () => {
        const {
            AI_PROVIDER_PRESETS,
            evaluateAiNodeActivitySync,
            getProviderStatusSync,
            saveProviderConfigSync,
            addProviderModelsSync,
            toggleAiNodeEnabledSync,
            scaffoldProviderOnDiskSync,
        } = await import('../sources/modules/trainer/index.js');

        // 16.1. В рабочей копии нет дублирующей ветки MODULES/Модели/Halogen, а в MODULES/Модели/Local есть $provider
        assert.equal(fs.existsSync('MODULES/Модели/Halogen'), false, 'Дублирующая ветка MODULES/Модели/Halogen удалена (объединена с MODULES/Модели/Local)');
        assert.ok(fs.existsSync('MODULES/Модели/Local/$provider/class.js'), 'В MODULES/Модели/Local присутствует метапапка $provider');

        // 16.2. В .npmignore исключены /MODULES/Модели/odant/ и локальные модели /MODULES/Модели/Local/*/
        const npmignore = fs.readFileSync('.npmignore', 'utf-8');
        assert.match(npmignore, /^\/MODULES\/Модели\/odant\/$/m, '.npmignore исключает внутренний провайдер /MODULES/Модели/odant/');
        assert.match(npmignore, /^\/MODULES\/Модели\/Local\/\*\/$/m, '.npmignore исключает скачанные локальные модели из /MODULES/Модели/Local/*/');
        assert.match(npmignore, /^!\/MODULES\/Модели\/Local\/\$provider\/$/m, '.npmignore сохраняет метапапку /MODULES/Модели/Local/$provider/');

        // 16.3. Российские провайдеры (GigaChat, Yandex, T-Bank, MTS-AI) предустановлены со всеми моделями и без зашитых токенов
        for (const provId of ['GigaChat', 'Yandex', 'T-Bank', 'MTS-AI']) {
            assert.ok(fs.existsSync(path.join('MODULES/Модели', provId, '$provider', 'class.js')), `Провайдер /MODULES/Модели/${provId} предустановлен`);
            const secretDir = path.join('MODULES/Модели', provId, '$provider', '#secret');
            const secretFiles = fs.existsSync(secretDir) ? fs.readdirSync(secretDir) : [];
            assert.equal(secretFiles.length, 0, `У провайдера /MODULES/Модели/${provId} нет зашитых секретных токенов в дистрибутиве`);
        }

        // Проверим полный состав моделей GigaChat и Yandex
        const gigaDirs = fs.readdirSync('MODULES/Модели/GigaChat').filter(n => !n.startsWith('$'));
        assert.ok(gigaDirs.includes('GigaChat 2 Lite') && gigaDirs.includes('GigaChat 2 Pro') && gigaDirs.includes('GigaChat 2 Max') && gigaDirs.includes('GigaChat Embeddings'));
        const yandexDirs = fs.readdirSync('MODULES/Модели/Yandex').filter(n => !n.startsWith('$'));
        assert.ok(yandexDirs.includes('Alice AI (YandexGPT 5 Pro)') && yandexDirs.includes('YandexGPT 5 Lite') && yandexDirs.includes('YandexGPT Reasoning') && yandexDirs.includes('YandexART'));

        // 16.4. Проверка индикации активности (aiActive) и быстрого подключения провайдера на изолированном стенде
        const aiTmp = path.join(tmpDir, 'ai-test-root');
        fs.mkdirSync(path.join(aiTmp, 'MODULES', 'Модели', 'Local', '$provider'), { recursive: true });
        scaffoldProviderOnDiskSync({ rootDir: aiTmp, providerId: 'GigaChat', presetId: 'GigaChat', includeDefaultModels: true });
        scaffoldProviderOnDiskSync({ rootDir: aiTmp, providerId: 'Yandex', presetId: 'Yandex', includeDefaultModels: true });
        scaffoldProviderOnDiskSync({ rootDir: aiTmp, providerId: 'OpenAI', presetId: 'OpenAI', includeDefaultModels: true });

        // Без ключа провайдер неактивен (aiActive === false)
        const gigaMock = { id: 'GigaChat', type: '$provider', path: '/MODULES/Модели/GigaChat', DATA: { protocol: 'gigachat', token: 'secret:gigachat.json' } };
        const actBefore = evaluateAiNodeActivitySync(gigaMock, aiTmp);
        assert.equal(actBefore.active, false, 'Без настроенного ключа GigaChat помечен как неактивный');

        // Сохраняем ключ через saveProviderConfigSync — провайдер и его модели сразу становятся активными (aiActive === true)
        saveProviderConfigSync({ rootDir: aiTmp, providerId: 'GigaChat', apiKey: 'test-giga-oauth-token-123456', protocol: 'gigachat' });
        const actAfter = evaluateAiNodeActivitySync(gigaMock, aiTmp);
        assert.equal(actAfter.active, true, 'После сохранения ключа GigaChat помечен как активный');

        const stGiga = getProviderStatusSync(gigaMock, aiTmp);
        assert.equal(stGiga.active, true);
        assert.equal(stGiga.hasKey, true);
        assert.equal(stGiga.installedModels.length, 4);
        assert.ok(stGiga.installedModels.every(m => m.active === true), 'Все 4 модели GigaChat активны');

        // Отключаем одну модель через toggleAiNodeEnabledSync — она становится неактивной
        toggleAiNodeEnabledSync({ rootDir: aiTmp, nodePath: '/MODULES/Модели/GigaChat/GigaChat 2 Lite', enabled: false });
        const stGigaAfterToggle = getProviderStatusSync(gigaMock, aiTmp);
        const liteModel = stGigaAfterToggle.installedModels.find(m => m.id === 'GigaChat 2 Lite');
        assert.equal(liteModel.enabled, false);
        assert.equal(liteModel.active, false, 'Отключённая модель помечается как неактивная');

        // Добавление новой модели в провайдер в 1 клик
        addProviderModelsSync({
            rootDir: aiTmp,
            providerId: 'OpenAI',
            models: [{ id: 'GPT-4.5 Preview', label: 'GPT-4.5 Preview', model: 'gpt-4.5-preview' }],
        });
        assert.ok(fs.existsSync(path.join(aiTmp, 'MODULES', 'Модели', 'OpenAI', 'GPT-4.5 Preview', '$ai', 'class.js')), 'Произвольная модель добавлена в провайдер');
        assert.ok(AI_PROVIDER_PRESETS.length >= 10, 'Каталог шаблонов внешних провайдеров содержит основные мировые и российские облака');
    });

    it('17. Защита данных лицензионного сервера при перезапуске через npx: постоянная папка БД вне _npx/node_modules, автовосстановление из кэша _npx, авто-бэкапы и экспорт/импорт в /admin', async () => {
        const {
            LicenseStore,
            isEphemeralPackagePath,
            resolvePersistentDataDir,
        } = await import('../license-server/src/store.js');

        // 17.1 Пути внутри _npx и node_modules распознаются как временные и не используются для хранения БД
        const fakeNpxPkgData = '/root/.npm/_npx/9a8b7c6d5e/node_modules/work-license-server/data';
        assert.equal(isEphemeralPackagePath(fakeNpxPkgData), true);
        const fakeWorkCwd = path.join(tmpDir, 'work-prod-folder');
        fs.mkdirSync(fakeWorkCwd, { recursive: true });
        const resolvedDir = resolvePersistentDataDir({
            requestedDir: fakeNpxPkgData,
            cwd: fakeWorkCwd,
            env: {},
        });
        assert.equal(resolvedDir, path.join(fakeWorkCwd, 'data'), 'При запуске через npx база сохраняется в постоянной папке WORK/data, а не во временном кэше _npx');

        // 17.2 Эмуляция обновления версии через npx:
        // В старом кэше _npx/<old-hash> остались пользователи, их реквизиты, токены owk1, активированные серверы и заказы
        const fakeNpxRoot = path.join(tmpDir, 'simulated-npm-cache', '_npx');
        const oldHashDataDir = path.join(fakeNpxRoot, 'hash_v1_0_20', 'node_modules', 'work-license-server', 'data');
        const newHashDataDir = path.join(fakeNpxRoot, 'hash_v1_0_21', 'node_modules', 'work-license-server', 'data');
        const mirrorDir = path.join(tmpDir, 'simulated-home-mirror');
        const prevMirrorEnv = process.env.WORK_LICENSE_HOME_MIRROR;
        process.env.WORK_LICENSE_HOME_MIRROR = mirrorDir;

        try {
            const oldStore = new LicenseStore({ dataDir: oldHashDataDir, autoRecover: false });
            const bossUser = oldStore.registerOrLoginUser({
                email: 'boss@odant-enterprise.ru',
                name: 'Перепелкин Роман',
                companyName: 'ООО «Бизнес Интер Софт»',
                inn: '6234049193',
                ofertaAccepted: true,
            });
            oldStore.updateUserProfile(bossUser.sessionKey, {
                companyName: 'ООО «Бизнес Интер Софт»',
                inn: '6234049193',
                kpp: '623401001',
                bankName: 'ПАО Сбербанк',
                bik: '046126614',
                bankAccount: '40702810000000012345',
            });
            const srvMain = oldStore.adminManageServer({
                licenseId: bossUser.licenseId,
                serverName: 'Боевой сервер ODANT-WORK',
                baseActivated: true,
                addonSeats: 15,
                addonTier: 'enterprise',
                addonYears: 2,
            });
            const origHubToken = srvMain.hubToken;

            const client2 = oldStore.registerOrLoginUser({
                email: 'client2@region-partner.ru',
                companyName: 'ООО «Регион-Партнёр»',
                inn: '7701223344',
                ofertaAccepted: true,
            });
            const order2 = oldStore.createOrder({
                licenseId: client2.licenseId,
                includeBaseLicenseOnly: true,
                ownerAccountId: client2.userId,
                customer: { name: 'ООО «Регион-Партнёр»', inn: '7701223344', email: client2.email },
            });

            // В новом хэше _npx (1.0.21) база была пустой, и при открытии страницы создался только пустой профиль boss@ с пустым «Сервер WORK #1»
            const newEmptyStore = new LicenseStore({ dataDir: newHashDataDir, autoRecover: false });
            newEmptyStore.registerOrLoginUser({
                email: 'boss@odant-enterprise.ru',
                ofertaAccepted: true,
            });

            // Теперь запускаем новую версию сервера в постоянной папке WORK/data с включённым автовосстановлением
            const persistentDataDir = path.join(fakeWorkCwd, 'data');
            const recoveredStore = new LicenseStore({
                dataDir: persistentDataDir,
                autoRecover: true,
                extraSearchRoots: [fakeNpxRoot],
            });

            const counts = recoveredStore.getStoreCounts();
            assert.equal(counts.users, 2, 'Оба пользователя автоматически восстановлены из старого кэша _npx');
            assert.equal(counts.licenses, 2, 'Оба боевых сервера восстановлены, а пустой дубль «Сервер WORK #1» отфильтрован');
            assert.equal(counts.orders, 1, 'Заказ клиента восстановлен');

            const restoredBoss = recoveredStore._findUser('boss@odant-enterprise.ru');
            assert.equal(restoredBoss.companyName, 'ООО «Бизнес Интер Софт»');
            assert.equal(restoredBoss.inn, '6234049193');
            assert.equal(restoredBoss.kpp, '623401001');
            assert.equal(restoredBoss.bankAccount, '40702810000000012345');
            assert.equal(restoredBoss.licenseId, srvMain.licenseId, 'За руководителем сохранён его основной сервер');

            const restoredSrv = recoveredStore.getLicenseSummary(srvMain.licenseId);
            assert.equal(restoredSrv.serverName, 'Боевой сервер ODANT-WORK');
            assert.equal(restoredSrv.baseActivated, true);
            assert.equal(restoredSrv.totalSeats, 25, 'Сохранены 10 вечных + 15 доп. мест');
            assert.equal(restoredSrv.hubToken, origHubToken, 'Токен привязки сервера owk1... полностью сохранён');

            const restoredOrder = recoveredStore.getOrder(order2.orderId);
            assert.ok(restoredOrder, 'Заказ второго клиента сохранён');

            // Проверяем создание автоматических резервных копий и зеркала
            assert.ok(fs.existsSync(path.join(persistentDataDir, 'store.json')), 'Создан основной файл store.json в постоянной папке');
            assert.ok(fs.existsSync(path.join(mirrorDir, 'store.json')), 'Создано зеркало store.json в домашнем профиле ОС');
            recoveredStore.updateUserProfile('boss@odant-enterprise.ru', { phone: '+7 (4912) 77-70-21' });
            assert.ok(fs.existsSync(path.join(persistentDataDir, 'store.prev.json')), 'Создана страховочная копия store.prev.json');
            assert.ok(fs.existsSync(path.join(persistentDataDir, 'backups')), 'Создана папка ежедневных бэкапов data/backups/');

            // 17.3 Проверяем API экспорта и импорта резервной копии в /admin
            const defaultAdmKey = ['odant', 'admin'].join('-');
            const admLogin = await fetch(`${hubUrl}/api/admin/login`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ login: 'admin', password: defaultAdmKey }),
            }).then(r => r.json());

            const expRes = await fetch(`${hubUrl}/api/admin/backup/export`, {
                headers: { 'Authorization': `Bearer ${admLogin.token}` },
            });
            assert.equal(expRes.status, 200);
            const expBundle = await expRes.json();
            assert.equal(expBundle.schema, 'ODANT-WORK-LICENSE-STORE-BACKUP-v1');
            assert.ok(expBundle.counts.users >= 1);

            const impRes = await fetch(`${hubUrl}/api/admin/backup/import`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${admLogin.token}`,
                },
                body: JSON.stringify({
                    backup: recoveredStore.exportBackupBundle(),
                    mode: 'merge',
                }),
            }).then(r => r.json());
            assert.equal(impRes.ok, true);
            assert.ok(hubApp.store.getLicenseSummary(srvMain.licenseId)?.baseActivated, 'Импорт бэкапа через /api/admin/backup/import успешно влил сервер и лицензию');
        }
        finally {
            if (prevMirrorEnv === undefined)
                delete process.env.WORK_LICENSE_HOME_MIRROR;
            else
                process.env.WORK_LICENSE_HOME_MIRROR = prevMirrorEnv;
        }
    });

    it('18. Автоактивация лицензий и франшиз по ЮKassa (двойная сверка), ручное управление в /admin и админ-уведомления в MAX и Telegram', async () => {
        const prevBotFetch = hubApp.bots.fetchImpl;
        const botHttpCalls = [];
        hubApp.bots.fetchImpl = async (url, init) => {
            botHttpCalls.push({ url, body: init?.body });
            return { ok: true, status: 200, json: async () => ({ ok: true }) };
        };
        try {
        const defaultAdmKey = ['odant', 'admin'].join('-');
        const admLogin = await fetch(`${hubUrl}/api/admin/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ login: 'admin', password: defaultAdmKey }),
        }).then(r => r.json());
        assert.equal(admLogin.authenticated, true);
        const admToken = admLogin.token;

        // 1. Генерируем код привязки админ-чата и привязываем оба мессенджера (MAX и Telegram)
        const bindCodeRes = await fetch(`${hubUrl}/api/admin/bots/bind-code`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${admToken}` },
            body: JSON.stringify({}),
        }).then(r => r.json());
        assert.equal(bindCodeRes.ok, true);
        assert.ok(bindCodeRes.code.startsWith('ADM-'));

        const tgAdminBind = await fetch(`${hubUrl}/api/bots/telegram/webhook`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                message: {
                    chat: { id: 990011 },
                    from: { id: 990011, first_name: 'Роман', username: 'bis_boss' },
                    text: `/admin ${bindCodeRes.code}`,
                },
            }),
        }).then(r => r.json());
        assert.equal(tgAdminBind.action, 'admin_bind');
        assert.equal(tgAdminBind.ok, true);

        const bindCodeRes2 = await fetch(`${hubUrl}/api/admin/bots/bind-code`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${admToken}` },
            body: JSON.stringify({}),
        }).then(r => r.json());
        const maxAdminBind = await fetch(`${hubUrl}/api/bots/max/webhook`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                message: {
                    recipient: { chat_id: 'max-boss-77' },
                    sender: { user_id: 77, name: 'Роман MAX' },
                    body: { text: `/admin ${bindCodeRes2.code}` },
                },
            }),
        }).then(r => r.json());
        assert.equal(maxAdminBind.action, 'admin_bind');
        assert.equal(maxAdminBind.ok, true);

        // Проверяем тест уведомлений и админ-команду /stats в боте
        const testNotifyRes = await fetch(`${hubUrl}/api/admin/bots/test`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${admToken}` },
            body: JSON.stringify({}),
        }).then(r => r.json());
        assert.equal(testNotifyRes.ok, true);
        assert.equal(testNotifyRes.deliveries.length, 2, 'Уведомление ушло в оба привязанных админ-чата: TG + MAX');

        const statsRes = await fetch(`${hubUrl}/api/bots/max/webhook`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                message: {
                    recipient: { chat_id: 'max-boss-77' },
                    sender: { user_id: 77, name: 'Роман MAX' },
                    body: { text: '/stats' },
                },
            }),
        }).then(r => r.json());
        assert.equal(statsRes.action, 'admin_stats');
        assert.match(statsRes.reply, /ООО «БИС»/);

        // 2. Регистрация нового пользователя + заказ базовой лицензии + возврат с ЮKassa (?order= -> sync-payment)
        hubApp.bots.adminOutboxLog.length = 0;
        const regRes = await fetch(`${hubUrl}/api/auth/register`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                email: 'auto-flow@bis-client.ru',
                companyName: 'ООО «АвтоКлиент»',
                inn: '6234112233',
                ofertaAccepted: true,
            }),
        }).then(r => r.json());
        assert.ok(regRes.sessionKey);

        const licDraft = await fetch(`${hubUrl}/api/cabinet/orders/draft`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${regRes.sessionKey}` },
            body: JSON.stringify({
                licenseId: regRes.licenseId,
                includeBaseLicenseOnly: true,
                tier: 'enterprise',
                addonSeats: 5,
                years: 1,
            }),
        }).then(r => r.json());
        assert.equal(licDraft.ok, true);
        assert.equal(hubApp.store.getLicenseSummary(regRes.licenseId).baseActivated, false);

        // Имитируем успешный webhook ЮKassa (или проверку return_url sync-payment)
        const syncBefore = await fetch(`${hubUrl}/api/orders/${encodeURIComponent(licDraft.order.orderId)}/sync-payment`).then(r => r.json());
        assert.equal(syncBefore.status, 'pending');

        await fetch(`${hubUrl}/api/payments/yookassa/webhook`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                type: 'notification',
                event: 'payment.succeeded',
                object: {
                    id: licDraft.paymentId,
                    status: 'succeeded',
                    amount: { value: Number(licDraft.order.amountRub).toFixed(2), currency: 'RUB' },
                    metadata: { orderId: licDraft.order.orderId },
                },
            }),
        });
        const syncAfter = await fetch(`${hubUrl}/api/orders/${encodeURIComponent(licDraft.order.orderId)}/sync-payment`).then(r => r.json());
        assert.equal(syncAfter.status, 'paid');
        assert.equal(syncAfter.baseActivated, true);
        assert.equal(hubApp.store.getLicenseSummary(regRes.licenseId).baseActivated, true, 'Базовая вечная лицензия автоматически включилась');
        assert.equal(hubApp.store.getLicenseSummary(regRes.licenseId).totalSeats, 15, '10 вечных + 5 доп. мест');

        // 3. Бронирование региональной франшизы и автоматическая активация партнёра-франчайзера при оплате невозвратного залога
        const frDraft = await fetch(`${hubUrl}/api/cabinet/orders/draft`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${regRes.sessionKey}` },
            body: JSON.stringify({ kind: 'franchise_reservation', regionCode: 'RU-RYA' }),
        }).then(r => r.json());
        assert.equal(frDraft.ok, true);
        assert.match(frDraft.order.items[0].title, /Невозвратный залог/i);

        const frWh = await fetch(`${hubUrl}/api/payments/yookassa/webhook`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                type: 'notification',
                event: 'payment.succeeded',
                object: {
                    id: frDraft.paymentId,
                    status: 'succeeded',
                    amount: { value: '100000.00', currency: 'RUB' },
                    metadata: { orderId: frDraft.order.orderId, reservationId: frDraft.reservation.reservationId },
                },
            }),
        }).then(r => r.json());
        assert.equal(frWh.ok, true);
        assert.ok(frWh.partnerId.startsWith('PRT-RYA-'), 'После оплаты невозвратного залога через ЮKassa партнёр-франчайзер активирован автоматически');

        const frAfter = hubApp.store.getFranchiseSummary(frDraft.reservation.reservationId);
        assert.equal(frAfter.depositPaid, true);
        assert.equal(frAfter.partnerId, frWh.partnerId);
        assert.equal(frAfter.partnerStatus, 'active');
        assert.equal(frAfter.partnerDiscountPercent, 10);

        // 4. Ручное управление франшизой из /admin поверх автоматики (приостановка -> смена скидки -> восстановление)
        const suspRes = await fetch(`${hubUrl}/api/admin/franchises/manage`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${admToken}` },
            body: JSON.stringify({ reservationId: frDraft.reservation.reservationId, action: 'suspend' }),
        }).then(r => r.json());
        assert.equal(suspRes.ok, true);
        assert.equal(suspRes.franchise.partnerStatus, 'suspended');

        const discRes = await fetch(`${hubUrl}/api/admin/franchises/manage`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${admToken}` },
            body: JSON.stringify({ reservationId: frDraft.reservation.reservationId, discountPercent: 25 }),
        }).then(r => r.json());
        assert.equal(discRes.franchise.partnerDiscountPercent, 25);

        const actRes = await fetch(`${hubUrl}/api/admin/franchises/manage`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${admToken}` },
            body: JSON.stringify({ reservationId: frDraft.reservation.reservationId, action: 'activate' }),
        }).then(r => r.json());
        assert.equal(actRes.franchise.partnerStatus, 'active');

        // 5. Проверяем, что в админ-чаты MAX и Telegram пришли все 5 типов уведомлений!
        const eventsSent = hubApp.bots.adminOutboxLog.map(x => x.eventType);
        for (const ev of ['registration', 'order_created', 'payment_received', 'license_issued', 'franchise_activated']) {
            assert.ok(eventsSent.includes(ev), `Админ-боты MAX и Telegram получили уведомление "${ev}"`);
        }
        const paidLog = hubApp.bots.adminOutboxLog.find(x => x.eventType === 'franchise_activated');
        assert.equal(paidLog.deliveries.length, 2, 'Каждое уведомление отправлено и в Telegram, и в MAX');
        assert.ok(botHttpCalls.some(c => c.url.includes('api.telegram.org/bot')), 'Отправка в Telegram Bot API выполнена');
        assert.ok(botHttpCalls.some(c => c.url.includes('botapi.max.ru/messages')), 'Отправка в MAX Bot API выполнена');

        // 6. Проверяем live-сверку через API ЮKassa (GET /v3/payments/{id}), когда webhook ещё не пришёл
        const liveOrder = hubApp.store.createOrder({
            licenseId: regRes.licenseId,
            tier: 'business',
            addonSeats: 3,
            years: 1,
            customer: { email: 'auto-flow@bis-client.ru', name: 'ООО «АвтоКлиент»' },
        });
        hubApp.store.updateOrder(liveOrder.orderId, { paymentId: '2e991122-000f-5000-8000-111122223333', yookassaMode: 'live' });
        const prevYkShop = hubApp.yookassa.shopId;
        const prevYkSecret = hubApp.yookassa.secretKey;
        const prevYkFetch = hubApp.yookassa.fetchImpl;
        hubApp.yookassa.shopId = '999000';
        hubApp.yookassa.secretKey = 'live_test_secret_key';
        hubApp.yookassa.fetchImpl = async (url) => {
            assert.match(url, /api\.yookassa\.ru\/v3\/payments\/2e991122/);
            return {
                ok: true,
                status: 200,
                json: async () => ({ id: '2e991122-000f-5000-8000-111122223333', status: 'succeeded' }),
            };
        };
        try {
            const liveSync = await fetch(`${hubUrl}/api/orders/${encodeURIComponent(liveOrder.orderId)}/sync-payment`).then(r => r.json());
            assert.equal(liveSync.status, 'paid');
            assert.equal(hubApp.store.getLicenseSummary(regRes.licenseId).totalSeats, 18, 'Live-сверка ЮKassa автоматически добавила ещё 3 места (15 + 3 = 18)');
        }
        finally {
            hubApp.yookassa.shopId = prevYkShop;
            hubApp.yookassa.secretKey = prevYkSecret;
            hubApp.yookassa.fetchImpl = prevYkFetch;
        }
        }
        finally {
            hubApp.bots.fetchImpl = prevBotFetch;
        }
    });

    it('19. Автообновление удаляет устаревшие неизменённые файлы поставки и упразднённые системные хендлеры (с сохранением правок пользователя)', () => {
        const workRoot = path.join(tmpDir, 'updater-cleanup-work');
        const v2Source = path.join(tmpDir, 'updater-cleanup-v2');
        const writeRel = (base, rel, content) => {
            const full = path.join(base, rel);
            fs.mkdirSync(path.dirname(full), { recursive: true });
            fs.writeFileSync(full, content, 'utf8');
        };

        // Исходная установка v1.0.67:
        // - устаревший неизменённый хендлер в манифесте (будет удалён из v2Source)
        // - устаревший изменённый пользователем модуль в манифесте (должен сохраниться!)
        // - упразднённый системный хендлер из прошлой версии (отсутствует в манифесте 1.0.67, как на уже обновлённых серверах)
        writeRel(workRoot, 'package.json', JSON.stringify({ name: 'odant-work', version: '1.0.67' }, null, 2));
        writeRel(workRoot, 'sources/keep.js', 'export const k = 1;\n');
        writeRel(workRoot, '$server/$folder/handlers/old-handler/class.js', 'export default { label: "old" };\n');
        writeRel(workRoot, 'MODULES/Demo/Custom/$catalog/class.js', 'export default { label: "v1" };\n');
        ensurePackageManifest(workRoot);

        // Пользователь редактирует MODULES/Demo/Custom/$catalog/class.js и на диске остаётся хвост от 1.0.65
        writeRel(workRoot, 'MODULES/Demo/Custom/$catalog/class.js', 'export default { label: "user-edited" };\n');
        writeRel(workRoot, '$server/$folder/$class/$structure/handlers/pages/form/staff/$handler/class.js', 'export default { label: "Роли и места" };\n');
        writeRel(workRoot, '$server/$folder/$class/$structure/handlers/pages/form/messengers/$handler/class.js', 'export default { label: "Мессенджеры" };\n');

        // Новый релиз 1.0.69: этих файлов/папок больше нет
        writeRel(v2Source, 'package.json', JSON.stringify({ name: 'odant-work', version: '1.0.69' }, null, 2));
        writeRel(v2Source, 'sources/keep.js', 'export const k = 2;\n');

        const report = applyUpdateFromDirectory({
            sourceDir: v2Source,
            rootDir: workRoot,
            newVersion: '1.0.69',
        });

        assert.ok(report.removedObsolete.includes('$server/$folder/handlers/old-handler/class.js'), 'устаревший файл ядра удалён');
        assert.equal(fs.existsSync(path.join(workRoot, '$server/$folder/handlers/old-handler')), false, 'пустая папка устаревшего хендлера удалена');

        assert.ok(report.preservedUserModified.includes('MODULES/Demo/Custom/$catalog/class.js'), 'изменённый пользователем файл сохранён, даже если исчез из поставки');
        assert.ok(fs.existsSync(path.join(workRoot, 'MODULES/Demo/Custom/$catalog/class.js')), 'файл пользователя остался на диске');

        assert.ok(report.removedLegacy.includes('$server/$folder/$class/$structure/handlers/pages/form/staff'), 'упразднённый form/staff удалён');
        assert.ok(report.removedLegacy.includes('$server/$folder/$class/$structure/handlers/pages/form/messengers'), 'упразднённый form/messengers удалён');
        assert.equal(fs.existsSync(path.join(workRoot, '$server/$folder/$class/$structure/handlers/pages/form/staff')), false);
        assert.equal(fs.existsSync(path.join(workRoot, '$server/$folder/$class/$structure/handlers/pages/form/messengers')), false);
        assert.ok(fs.existsSync(path.join(workRoot, '#system/updates/removed-1.0.69/$server/$folder/$class/$structure/handlers/pages/form/staff/$handler/class.js')), 'бэкап удалённого legacy-хендлера сохранён в #system/updates/removed-1.0.69');
    });
});
