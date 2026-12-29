/**
 * Комплексные тесты деплоя, лицензирования ПАК WORK и сервера лицензий license.odant.org:
 *  1. Комплектация пака «Бизнес»: AMD Ryzen™ AI Max+ PRO 495 · 192 ГБ RAM · SSD 4 ТБ, 4 предустановленные модели ИИ,
 *     атомарные цены: годовая лицензия 16 000 ₽, вечное место 400 000 ₽ (25 годовых), инсталляция 100 000 ₽; пак «от» 4,7 млн ₽.
 *  2. Тарифы поддержки SLA (отдельный атом): Start 5 000 ₽, Business 10 000 ₽, Enterprise 15 000 ₽ за место в год;
 *     годовое место «всё включено» 21 / 26 / 31 тыс. ₽; паки «Старт / Бизнес / Корпорация»; скидки от объёма на докупку мест.
 *  3. Привязка вечной лицензии к HWID + отпечатку ключа узла (#system/node-key.json) и подпись Ed25519.
 *  4. Подсчёт рабочих мест по одновременным активным сессиям (concurrent sessions) и блокировка лишних сессий без доп. лицензии.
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
} from '../PLUGINS/licensing/$plugin/lib/catalog.js';
import { createTestSupportHubApp as createLicenseServerApp } from './helpers/support-hub-app.js';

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
        assert.equal(PAK_HARDWARE_SPEC.basePriceRub, 4_700_000);
        assert.equal(PAK_HARDWARE_SPEC.baseSeats, 10);
        assert.equal(PAK_HARDWARE_SPEC.perpetualBase, true);
        assert.equal(PAK_HARDWARE_SPEC.includedSupportYears, 1);
        assert.equal(PAK_HARDWARE_SPEC.includedSupportTier, 'enterprise');
        assert.match(PAK_HARDWARE_SPEC.modelsPolicy, /API из любого источника/);

        const models = inspectPreinstalledModels('.');
        assert.equal(models.length, 4);
        for (const m of models) {
            assert.ok(m.path.startsWith('/MODELS/Local/'), `Целевой путь локальной модели ${m.id} ведёт в /MODELS/Local`);
        }
    });

    it('2. Атомарные цены (лицензия 16k + поддержка 5/10/15k = 21/26/31k), вечное место 400k, паки и скидки от количества', () => {
        // Поддержка — отдельный атом; годовое место «всё включено» = лицензия + поддержка.
        assert.equal(SUPPORT_TIERS.start.supportPricePerUserYearRub, 5_000);
        assert.equal(SUPPORT_TIERS.business.supportPricePerUserYearRub, 10_000);
        assert.equal(SUPPORT_TIERS.enterprise.supportPricePerUserYearRub, 15_000);
        assert.equal(SUPPORT_TIERS.start.pricePerUserYearRub, 21_000);
        assert.equal(SUPPORT_TIERS.business.pricePerUserYearRub, 26_000);
        assert.equal(SUPPORT_TIERS.enterprise.pricePerUserYearRub, 31_000);
        assert.equal(SUPPORT_TIERS.enterprise.licensePricePerUserYearRub, 16_000);

        assert.equal(SLA_TIERS.start.pricePerUserYearRub, 21_000);
        assert.equal(SLA_TIERS.business.pricePerUserYearRub, 26_000);
        assert.equal(SLA_TIERS.enterprise.pricePerUserYearRub, 31_000);
        assert.equal(SLA_TIERS.business.supportPricePerUserYearRub, 10_000);

        assert.equal(SLA_TIERS.start.reactionMinutes, 480);
        assert.equal(SLA_TIERS.business.reactionMinutes, 120);
        assert.equal(SLA_TIERS.enterprise.reactionMinutes, 15);

        // «Бизнес» с железом «от»: 600 000 платформа + 100 000 инсталляция + 10 × 400 000 вечные места = 4 700 000 ₽
        const q1 = calculateOrderQuote({ includeBasePak: true, tier: 'business', addonSeats: 3, years: 1 });
        assert.equal(q1.basePakPriceRub, 4_700_000);
        assert.equal(q1.hardwareAmountRub, 600_000);
        assert.equal(q1.installationAmountRub, 100_000);
        assert.equal(q1.baseSeats, 10);
        assert.equal(q1.volumeDiscountPercent, 0);
        assert.equal(q1.addonsAmountRub, 78_000); // 3 × 26 000
        assert.equal(q1.totalAmountRub, 4_778_000);

        // 10 мест Business (скидка −10% от количества): 260 000 - 26 000 = 234 000 ₽
        const q10 = calculateOrderQuote({ includeBasePak: false, tier: 'business', addonSeats: 10, years: 1 });
        assert.equal(q10.volumeDiscountPercent, 10);
        assert.equal(q10.addonsDiscountRub, 26_000);
        assert.equal(q10.addonsAmountRub, 234_000);

        // Вечные места идут по 400 000 ₽; продление поддержки — N мест × тариф × годы.
        const qPerp = calculateOrderQuote({ includeBaseLicenseOnly: true, perpetualSeats: 5, tier: 'business' });
        assert.equal(qPerp.perpetualSeats, 5);
        assert.equal(qPerp.volumeDiscountPercent, 5);
        assert.equal(qPerp.perpetualAmountRub, 1_900_000); // 5 × 400 000 − 5%
        const qSupport = calculateOrderQuote({ supportRenewalSeats: 10, supportTier: 'enterprise', supportYears: 1 });
        assert.equal(qSupport.supportRenewalAmountRub, 150_000);

        const q2 = calculateLicenseQuote({ includeBasePak: false, tier: 'enterprise', addonSeats: 2, years: 2 });
        assert.equal(q2.totalRub, 124_000); // 2 × 31 000 × 2

        // Продление поддержки (N мест × тариф × годы) и докупка вечных мест на отдельной лицензии.
        // Базовая поддержка — Start: после истечения продления Enterprise активный тариф должен вернуться к Start.
        const atomsLic = hubApp.store.issueOrUpdateLicense({
            serverName: 'Тест атомов',
            baseActivated: true,
            includedSupportTier: 'start',
            customer: { name: 'ООО «Атомы»', email: 'atoms@test.ru' },
        });
        const renewed = hubApp.store.grantSupportRenewal(atomsLic.licenseId, {
            tier: 'enterprise', seats: 3, years: 1, orderId: 'ORD-ATOMS-SUP',
        });
        assert.equal(renewed.activeSupportRenewals.length, 1, 'Продление поддержки учтено');
        assert.equal(renewed.support.tier, 'enterprise', 'Активное продление поднимает уровень SLA');
        hubApp.store.state.licenses[atomsLic.licenseId].supportRenewals[0].expiresAt = Date.now() - 1000;
        const afterRenewalExpiry = hubApp.store.getLicenseSummary(atomsLic.licenseId);
        assert.notEqual(afterRenewalExpiry.support.tier, 'enterprise', 'После истечения продления уровень SLA не остаётся завышенным');
        const perpOrder = hubApp.store.createOrder({
            licenseId: atomsLic.licenseId,
            perpetualSeats: 2,
            tier: 'business',
            customer: { name: 'ООО «Атомы»', email: 'atoms@test.ru' },
        });
        assert.equal(perpOrder.amountRub, 800_000, '2 вечных места × 400 000 ₽ без скидки');
        const perpDone = hubApp.store.completePaidOrder(perpOrder.orderId, { paymentId: 'pay-atoms-perp' });
        assert.equal(perpDone.license.baseSeats, 12, '10 базовых + 2 вечных места');

        // Ценовая целостность: клиентские hardwarePriceRub/includeInstallation из тела запроса игнорируются.
        const tamperOrder = hubApp.store.createOrder({
            includeBasePak: true,
            hardwarePriceRub: 0,
            includeInstallation: false,
            customer: { name: 'ООО «Цена»', email: 'price@test.ru' },
        });
        assert.equal(tamperOrder.amountRub, 4_700_000, 'Цена железа и инсталляции — только серверный прайс каталога');

        // Истёкшая базовая поддержка (без активных продлений) не оставляет уровень SLA завышенным.
        const expLic = hubApp.store.issueOrUpdateLicense({
            serverName: 'Истёкшая поддержка',
            baseActivated: true,
            customer: { name: 'ООО «Срок»', email: 'term@test.ru' },
        });
        hubApp.store.state.licenses[expLic.licenseId].support.includedUntil = Date.now() - 1000;
        const expSummary = hubApp.store.getLicenseSummary(expLic.licenseId);
        assert.equal(expSummary.support.active, false, 'Активных периодов поддержки нет');
        assert.equal(expSummary.support.tier, 'start', 'Без активной поддержки уровень SLA не остаётся Enterprise');
    });

    it('2.1. /api/catalog отдаёт атомарные цены, паки «Старт/Бизнес/Корпорация», хаб-подписки и тарифы API моделей', async () => {
        const res = await fetch(`${hubUrl}/api/catalog`);
        assert.equal(res.status, 200);
        const data = await res.json();
        assert.equal(data.pricing.perpetualSeatRub, 400_000);
        assert.equal(data.pricing.installationRub, 100_000);
        assert.equal(data.pricing.annualLicensePerSeatRub, 16_000);
        const packs = Object.fromEntries((data.packs || []).map(p => [p.id, p]));
        assert.equal(packs.start.priceFromRub, 1_700_000);
        assert.equal(packs.start.licenseOnlyPriceRub, 1_200_000);
        assert.equal(packs.business.priceFromRub, 4_700_000);
        assert.equal(packs.business.licenseOnlyPriceRub, 4_000_000);
        assert.equal(packs.corporate.priceFromRub, 11_850_000);
        assert.equal(packs.corporate.licenseOnlyPriceRub, 8_000_000);
        const ent = (data.slaTiers || []).find(t => t.id === 'enterprise');
        assert.equal(ent.supportPricePerUserYearRub, 15_000);
        assert.equal(ent.pricePerUserYearRub, 31_000);
        assert.equal((data.hubSubscriptions || []).find(s => s.id === 'extra-subdomain').priceRub, 500);
        assert.equal((data.hubSubscriptions || []).find(s => s.id === 'cloud-backup').status, 'planned');
        assert.equal((data.modelApiTariffs || []).length, 3);
        assert.equal(data.oferta.version, 'ODANT-WORK-OFERTA-2026.2');
        assert.equal((data.oferta.sections || []).length, 7);
    });

    it('3. Выпуск лицензии на work.odant.org, привязка HWID + node-key.json, 1 год включённой поддержки и проверка Ed25519', async () => {
        const clientLicFile = path.join(tmpDir, 'client-license.json');
        // База не активируется синхронизацией: активация — оплатой или явным выпуском админом.
        const first = await syncWithLicenseHub({ hubUrl, licensePath: clientLicFile });
        assert.ok(first.licenseId);
        assert.equal(first.baseLicensed, false, 'до оплаты/выпуска база не активна');
        hubApp.store.adminManageServer({ licenseId: first.licenseId, baseActivated: true });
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
        const first = await syncWithLicenseHub({ hubUrl, licensePath: clientLicFile, systemDir: clientDir });
        hubApp.store.adminManageServer({ licenseId: first.licenseId, baseActivated: true });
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
        // Имя сервера — имя устройства (hostname), а не обезличенное «Сервер WORK».
        assert.ok(String(mail.client.serverName || '').trim(), 'имя сервера передано в письмо');
        assert.doesNotMatch(mail.client.serverName, /^Сервер WORK$/);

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
        assert.equal(generatedJson.ok, true);
        assert.match(sentEmails.at(-1).code, /^\d{6}$/);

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
        const first = await syncWithLicenseHub({ hubUrl, licensePath: clientLicFile, systemDir: clientDir });
        hubApp.store.adminManageServer({ licenseId: first.licenseId, baseActivated: true });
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
        const first = await syncWithLicenseHub({ hubUrl, licensePath: clientLicFile });
        hubApp.store.adminManageServer({ licenseId: first.licenseId, baseActivated: true });
        const initial = await syncWithLicenseHub({ hubUrl, licensePath: clientLicFile });
        assert.equal(initial.totalSeats, 10);

        // Создаём заказ на 3 дополнительных годовых места уровня Enterprise (3 × 31 000 = 93 000 ₽)
        const order = hubApp.store.createOrder({
            licenseId: initial.licenseId,
            tier: 'enterprise',
            addonSeats: 3,
            years: 1,
            customer: {
                name: 'ООО «Маслоторг»',
                inn: '7701234567',
                email: 'fin@maslotorg.ru',
            },
        });
        const checkout = await hubApp.yookassa.createPaymentForOrder(order);
        checkout.order = hubApp.store.getOrder(order.orderId);
        checkout.orderId = order.orderId;
        checkout.amountRub = order.amountRub;

        assert.ok(checkout.orderId);
        assert.equal(checkout.amountRub, 93_000);
        assert.ok(checkout.confirmationUrl.includes('/pay/sandbox/'));

        // Проверяем структуру payload для ЮKassa v3 (включая чек 54-ФЗ receipt)
        const ykPayload = hubApp.yookassa.buildYooKassaPaymentPayload(checkout.order);
        assert.equal(ykPayload.amount.value, '93000.00');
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
                    amount: { value: '93000.00', currency: 'RUB' },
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
                text: 'Откройте /MODELS/Local/Flux-Image в представлении Обучение или вызовите из чата Консультанта.',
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

    it('7. Лендинг ODANT-WORK (PLUGINS/landing), пакет work (.npmignore) и параметры ПАК', async () => {
        const landingSrc = fs.readFileSync(
            'PLUGINS/landing/$plugin/$folder/$class/$structure/$server/handlers/pages/landing/$handler/class.js',
            'utf8'
        );
        assert.ok(landingSrc.includes('ODANT-WORK'));
        assert.ok(landingSrc.includes('ООО «БИС»'));

        // Запрет заказов без авторизации (401) и успешный заказ после подписания оферты
        const orderWithoutAuth = await fetch(`${hubUrl}/api/orders/checkout`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ includeBasePak: true, tier: 'business', addonSeats: 0 }),
        });
        assert.equal(orderWithoutAuth.status, 401);

        const authRes = hubApp.store.registerOrLoginUser({
            email: 'director@maslotorg.ru',
            companyName: 'ООО «Маслоторг»',
            inn: '7701234567',
            name: 'Перепелкин Р.А.',
            ofertaAccepted: true,
        });
        assert.ok(authRes.sessionKey);
        assert.ok(authRes.licenseId);
        assert.equal(authRes.ofertaAccepted, true);
        assert.ok(authRes.ofertaSignatureId.startsWith('PEP-'));

        const orderWithOferta = await fetch(`${hubUrl}/api/orders/checkout`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${authRes.sessionKey}`,
            },
            body: JSON.stringify({ includeBasePak: false, tier: 'business', addonSeats: 10, years: 1 }),
        });
        assert.equal(orderWithOferta.status, 200);

        const npmIgnore = fs.readFileSync('.npmignore', 'utf8');
        assert.ok(npmIgnore.includes('torus/'), 'torus исключён из публикации в npm');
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
        const d25 = calculatePartnerDiscount(12_500_000);   // 25% от 50 млн -> 10% + 0.25 * 40% = 20%
        const d50 = calculatePartnerDiscount(25_000_000);   // 50% от 50 млн -> 10% + 0.50 * 40% = 30%
        const d75 = calculatePartnerDiscount(37_500_000);   // 75% от 50 млн -> 10% + 0.75 * 40% = 40%
        const d100 = calculatePartnerDiscount(50_000_000);  // 50 млн -> 50%
        const d200 = calculatePartnerDiscount(100_000_000); // потолок 50%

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

        // База скидки партнёра — только лицензии на места: для пака «Бизнес» (4,7 млн) это 4 млн ₽ без железа (600k) и инсталляции (100k).
        const partnerPackOrder = hubApp.store.createOrder({
            includeBasePak: true,
            partnerId: p1.partnerId,
            customer: { name: 'ООО «Клиент Партнёра»', inn: '7701234567', email: 'client@vostok.ru' },
        });
        assert.equal(partnerPackOrder.amountRub, 4_700_000);
        assert.equal(partnerPackOrder.licenseAmountRub, 4_000_000);
        assert.equal(partnerPackOrder.partnerMarginRub, 400_000, 'Скидка 10% считается только от лицензий, без железа и инсталляции');
        const partnerPackDone = hubApp.store.completePaidOrder(partnerPackOrder.orderId, { paymentId: 'pay-partner-pack' });
        assert.equal(partnerPackDone.partner.annualSalesRub, 4_000_000, 'В годовой объём партнёра (порог 50 млн) идёт только 4 млн лицензий, без железа и инсталляции');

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
        const uralUser = hubApp.store.registerOrLoginUser({
            email: 'ceo@uralfranchise.ru',
            companyName: 'ООО «УралФраншиза»',
            inn: '6670998877',
            ofertaAccepted: false,
            hubUrl,
        });
        const reserveNoOferta = await fetch(`${hubUrl}/api/partners/reserve`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${uralUser.sessionKey}` },
            body: JSON.stringify({
                regionCode: 'RU-SVE',
                companyName: 'ООО «УралФраншиза»',
                inn: '6670998877',
                email: 'ceo@uralfranchise.ru',
            }),
        });
        assert.equal(reserveNoOferta.status, 403);

        // С подписанной офертой резервирование проходит успешно
        hubApp.store.state.users['ceo@uralfranchise.ru'].ofertaAccepted = true;
        const reserveRes = await fetch(`${hubUrl}/api/partners/reserve`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${uralUser.sessionKey}` },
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

        // 4 млн лицензий от пака выше + 46 млн = порог 50 млн ₽ продаж лицензий.
        hubApp.store.recordPartnerSale(p1.partnerId, 46_000_000);
        const updatedPartner = hubApp.store.getPartnerSummary(p1.partnerId);
        assert.equal(updatedPartner.annualSalesRub, 50_000_000);
        assert.equal(updatedPartner.discountPercent, 50, 'После продажи лицензий на 50 млн ₽ скидка партнёра достигла 50%');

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
        const ownerReg = hubApp.store.registerOrLoginUser({
            email: 'owner@autonom-ryzen.ru',
            companyName: 'АО «Автономные Системы»',
            inn: '7710203040',
            name: 'Смирнов И.В.',
            ofertaAccepted: true,
            hubUrl,
        });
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
        // 4 000 000 + (5 × 31 000 × 2 − 5% скидка = 294 500) = 4 294 500 ₽
        assert.equal(invoiceOrder.amountRub, 4_294_500);

        // Проверяем печатную форму Счёта-договора
        const invUrl = invoiceOrder.invoiceUrl.startsWith('http') ? invoiceOrder.invoiceUrl : `${hubUrl}${invoiceOrder.invoiceUrl}`;
        const invoiceHtml = await fetch(invUrl, {
            headers: { 'Authorization': `Bearer ${ownerReg.sessionKey}` },
        }).then(r => r.text());
        assert.ok(invoiceHtml.includes(invoiceOrder.invoiceNumber));
        assert.ok(invoiceHtml.includes('АО «Автономные Системы»'));
        assert.match(invoiceHtml, /4[\s\u00a0]+294[\s\u00a0]+500/);

        // Администратор подтверждает оплату по счёту/договору
        const confirmedInvoice = hubApp.store.confirmInvoicePayment(invoiceOrder.orderId, {
            paymentOrderNumber: 'ПП-842 от 11.11.2026',
        });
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
        const userReg = hubApp.store.registerOrLoginUser({
            email: 'multi-owner@odant.org',
            companyName: 'ГК «МультиСервер и Франшиза»',
            inn: '7701992233',
            ofertaAccepted: true,
            hubUrl,
        });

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

        // В другом регионе (RU-KDA) этот же пользователь успешно резервирует вторую франшизу (с коротким таймером для проверки автоотмены)
        const kdaBefore = hubApp.store.getRegionPartnerQuotaStatus('RU-KDA').vacantFranchises;
        const resKda = await fetch(`${hubUrl}/api/cabinet/orders/draft`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${userReg.sessionKey}` },
            body: JSON.stringify({ kind: 'franchise_reservation', regionCode: 'RU-KDA', depositTtlMs: 500 }),
        }).then(r => r.json());
        assert.equal(resKda.ok, true);
        assert.equal(hubApp.store.getRegionPartnerQuotaStatus('RU-KDA').vacantFranchises, kdaBefore - 1);

        // Ждём истечения таймера оплаты залога (симуляция 15 минут) -> резерв RU-KDA автоматически отменяется и освобождает слот
        await new Promise(r => setTimeout(r, 700));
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
            buildTemplateDepartments,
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
        // Копируем эталонные плагины Accounting и Geo
        fs.cpSync(path.resolve('PLUGINS'), path.join(orgsTestRoot, 'PLUGINS'), { recursive: true, filter: p => !/[\\/](#runtime|#weights|#datasets|#cache|#tmp|#secret)([\\/]|$)/.test(p) });

        // 1) Режим «empty» (1. Пустая)
        const emptyDir = path.join(orgsTestRoot, 'PROJECTS', 'ПустаяОрг');
        fs.mkdirSync(path.join(emptyDir, '$project'), { recursive: true });
        fs.writeFileSync(path.join(emptyDir, '$project', 'class.js'), buildBasePassportClassJs({ id: 'ПустаяОрг', preset: 'empty' }));
        scaffoldBaseOrganizationSync({
            targetDir: emptyDir,
            orgId: 'ПустаяОрг',
            modulesRoot: path.join(orgsTestRoot, 'PLUGINS'),
            preset: 'empty',
        });
        assert.ok(!fs.existsSync(path.join(emptyDir, 'PLUGINS')), 'В проекте нет промежуточного контейнера PLUGINS');
        assert.ok(!fs.existsSync(path.join(emptyDir, 'Accounting')), 'В пустой организации нет подключённых плагинов');
        assert.ok(!fs.existsSync(path.join(emptyDir, 'accounting')), 'В пустой организации нет предустановленных подразделений');

        // 2) Режим «standard» (2. С типовой конфигурацией)
        const stdDir = path.join(orgsTestRoot, 'PROJECTS', 'ТиповаяОрг');
        fs.mkdirSync(path.join(stdDir, '$project'), { recursive: true });
        fs.writeFileSync(path.join(stdDir, '$project', 'class.js'), buildBasePassportClassJs({ id: 'ТиповаяОрг', preset: 'standard' }));
        scaffoldBaseOrganizationSync({
            targetDir: stdDir,
            orgId: 'ТиповаяОрг',
            modulesRoot: path.join(orgsTestRoot, 'PLUGINS'),
            preset: 'standard',
        });
        for (const deptId of ['administration', 'finance', 'sales', 'purchasing', 'warehouse', 'production', 'logistics', 'hr']) {
            assert.ok(fs.existsSync(path.join(stdDir, deptId, '$role', 'class.js')), `Создано подразделение ${deptId}`);
        }
        assert.ok(fs.existsSync(path.join(stdDir, 'Accounting', '$plugin', 'class.js')), 'Копия плагина установлена напрямую в проект');
        assert.ok(fs.existsSync(path.join(stdDir, 'REGISTER', '01', '$account', 'class.js')), 'Рабочий класс счёта 01 спроецирован в корень проекта');
        assert.ok(fs.existsSync(path.join(stdDir, 'REGISTER', '50', '$account', 'class.js')), 'Рабочий класс счёта 50 Касса спроецирован в корень проекта');

        // 3) Режим «demo» (3. С демоданными — «Моё предприятие»)
        const demoId = 'Моё предприятие';
        const demoDir = path.join(orgsTestRoot, 'PROJECTS', demoId);
        fs.mkdirSync(path.join(demoDir, '$project'), { recursive: true });
        fs.writeFileSync(path.join(demoDir, '$project', 'class.js'), buildBasePassportClassJs({ id: demoId, preset: 'demo' }));
        scaffoldBaseOrganizationSync({
            targetDir: demoDir,
            orgId: demoId,
            modulesRoot: path.join(orgsTestRoot, 'PLUGINS'),
            preset: 'demo',
        });
        const seedRes = await seedBaseTemplateDemoData({ rootDir: orgsTestRoot, orgId: demoId });
        assert.equal(seedRes.seeded, true);

        const dbFile = path.join(demoDir, '$project', '#system', 'work.db');
        assert.ok(fs.existsSync(dbFile), 'Создана изолированная БД Моё предприятие/$project/#system/work.db');
        const db = await openDataDb(dbFile);
        try {
            await refreshClasses(db, orgsTestRoot);
            // Проверим, что все ссылки LINKS ролей ведут на реально существующие рабочие классы проекта
            for (const dept of buildTemplateDepartments(demoId)) {
                const checkRole = (role, at) => {
                    for (const l of role?.LINKS || [])
                        assert.ok(getClass(db, l.id), `Ссылка ${l.id} в ${at} указывает на существующий рабочий класс`);
                    for (const child of role?.ROLES || [])
                        checkRole(child, `${at}/${child.id}`);
                };
                checkRole(dept.data?.['#security']?.ROLES?.[0], dept.id);
            }
            for (const deptId of ['administration', 'finance', 'sales', 'purchasing', 'warehouse', 'production', 'logistics', 'hr']) {
                const cls = getClass(db, `/PROJECTS/${demoId}/${deptId}`);
                assert.ok(cls, `Роль ${deptId} загружена в БД`);
            }
            const items = queryObjects(db, { cid: `/PROJECTS/${demoId}/CATALOGS/Номенклатура` });
            assert.ok(items.total >= 4, 'Справочник Номенклатура заполнен демо-объектами');
            const tb = trialBalance(db, { prefix: `/PROJECTS/${demoId}/REGISTER` });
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

    it('16. Контур /MODELS: чистота дистрибутива (только Local без весов, без odant/Halogen и без предустановленных облаков), быстрое подключение провайдеров из пресетов и флаг aiActive', async () => {
        const {
            AI_PROVIDER_PRESETS,
            evaluateAiNodeActivitySync,
            getProviderStatusSync,
            saveProviderConfigSync,
            addProviderModelsSync,
            toggleAiNodeEnabledSync,
            scaffoldProviderOnDiskSync,
        } = await import('../sources/modules/trainer/index.js');

        // 16.1. В рабочей копии нет дублирующей ветки MODELS/Halogen, а в MODELS/Local есть $provider
        assert.equal(fs.existsSync('MODELS/Halogen'), false, 'Дублирующая ветка MODELS/Halogen удалена (объединена с MODELS/Local)');
        assert.ok(fs.existsSync('MODELS/Local/$provider/class.js'), 'В MODELS/Local присутствует метапапка $provider');

        // 16.2. В .npmignore исключены все провайдеры кроме Local/$provider (и $domain)
        const npmignore = fs.readFileSync('.npmignore', 'utf-8');
        assert.match(npmignore, /^\/MODELS\/\*\/$/m, '.npmignore исключает все дочерние каталоги /MODELS/*/');
        assert.match(npmignore, /^!\/MODELS\/\$domain\/$/m, '.npmignore сохраняет /MODELS/$domain/');
        assert.match(npmignore, /^\/MODELS\/Local\/\*\/$/m, '.npmignore исключает скачанные локальные модели из /MODELS/Local/*/');
        assert.match(npmignore, /^!\/MODELS\/Local\/\$provider\/$/m, '.npmignore сохраняет метапапку /MODELS/Local/$provider/');

        // 16.3. В репозитории и дистрибутиве предустановлен только провайдер Local (без облачных провайдеров);
        // облачные провайдеры (GigaChat, Yandex, T-Bank, MTS-AI и др.) доступны в каталоге пресетов и разворачиваются по кнопке «+»
        for (const provId of ['GigaChat', 'Yandex', 'T-Bank', 'MTS-AI']) {
            assert.equal(fs.existsSync(path.join('MODELS', provId)), false, `Облачный провайдер /MODELS/${provId} убран из предустановки`);
            assert.ok(AI_PROVIDER_PRESETS.some(p => p.id === provId), `Пресет ${provId} сохранён в каталоге шаблонов`);
        }

        // 16.4. Проверка индикации активности (aiActive) и быстрого подключения провайдера на изолированном стенде
        const aiTmp = path.join(tmpDir, 'ai-test-root');
        fs.mkdirSync(path.join(aiTmp, 'MODELS', 'Local', '$provider'), { recursive: true });
        scaffoldProviderOnDiskSync({ rootDir: aiTmp, providerId: 'GigaChat', presetId: 'GigaChat', includeDefaultModels: true });
        scaffoldProviderOnDiskSync({ rootDir: aiTmp, providerId: 'Yandex', presetId: 'Yandex', includeDefaultModels: true });
        scaffoldProviderOnDiskSync({ rootDir: aiTmp, providerId: 'OpenAI', presetId: 'OpenAI', includeDefaultModels: true });

        // Без ключа провайдер неактивен (aiActive === false)
        const gigaMock = { id: 'GigaChat', type: '$provider', path: '/MODELS/GigaChat', DATA: { protocol: 'gigachat', token: 'secret:gigachat.json' } };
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
        toggleAiNodeEnabledSync({ rootDir: aiTmp, nodePath: '/MODELS/GigaChat/GigaChat 2 Lite', enabled: false });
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
        assert.ok(fs.existsSync(path.join(aiTmp, 'MODELS', 'OpenAI', 'GPT-4.5 Preview', '$ai', 'class.js')), 'Произвольная модель добавлена в провайдер');
        assert.ok(AI_PROVIDER_PRESETS.length >= 10, 'Каталог шаблонов внешних провайдеров содержит основные мировые и российские облака');
    });

    it('17. Защита данных лицензионного сервера при перезапуске через npx: постоянная папка БД вне _npx/node_modules, автовосстановление из кэша _npx, авто-бэкапы и экспорт/импорт в /admin', async () => {
        const {
            LicenseStore,
            isEphemeralPackagePath,
            resolvePersistentDataDir,
        } = await import('../PLUGINS/licensing/$plugin/lib/store.js');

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

            // 17.3 Проверяем экспорт и импорт резервной копии в store
            const expBundle = hubApp.store.exportBackupBundle();
            assert.equal(expBundle.schema, 'ODANT-WORK-LICENSE-STORE-BACKUP-v1');
            assert.ok(expBundle.counts.users >= 1);

            const impRes = hubApp.store.importBackupBundle(recoveredStore.exportBackupBundle(), { mode: 'merge' });
            assert.equal(impRes.ok, true);
            assert.ok(hubApp.store.getLicenseSummary(srvMain.licenseId)?.baseActivated, 'Импорт бэкапа успешно влил сервер и лицензию');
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
        hubApp.store.updateBotsSettings({
            telegramToken: '123456:ABCDEF_TG_TOKEN',
            telegramUsername: 'odant_work_bot',
            maxToken: 'f9LHodMAXTOKEN123456',
            maxUsername: 'id6234049193_bot',
        });
        hubApp.bots.telegramBotSecret = '123456:ABCDEF_TG_TOKEN';
        hubApp.bots.maxBotSecret = 'f9LHodMAXTOKEN123456';
        hubApp.bots.fetchImpl = async (url, init) => {
            botHttpCalls.push({ url, body: init?.body });
            return { ok: true, status: 200, json: async () => ({ ok: true }) };
        };
        try {
        // 1. Генерируем код привязки админ-чата и привязываем оба мессенджера (MAX и Telegram)
        const bindCodeRes = hubApp.store.createAdminBotBindCode();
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

        const bindCodeRes2 = hubApp.store.createAdminBotBindCode();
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
        const testNotifyRes = await hubApp.bots.notifyAdmins('test', { text: 'Тестовое уведомление' });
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
        const regRes = hubApp.store.registerOrLoginUser({
            email: 'auto-flow@bis-client.ru',
            companyName: 'ООО «АвтоКлиент»',
            inn: '6234112233',
            ofertaAccepted: true,
        });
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

        // 4. Ручное управление франшизой поверх автоматики (приостановка -> смена скидки -> восстановление)
        const suspRes = hubApp.store.adminManageFranchise(frDraft.reservation.reservationId, { action: 'suspend' });
        assert.equal(suspRes.ok, true);
        assert.equal(suspRes.franchise.partnerStatus, 'suspended');

        const discRes = hubApp.store.adminManageFranchise(frDraft.reservation.reservationId, { discountPercent: 25 });
        assert.equal(discRes.franchise.partnerDiscountPercent, 25);

        const actRes = hubApp.store.adminManageFranchise(frDraft.reservation.reservationId, { action: 'activate' });
        assert.equal(actRes.franchise.partnerStatus, 'active');

        // 5. Проверяем, что в админ-чаты MAX и Telegram пришли ключевые уведомления
        const eventsSent = hubApp.bots.adminOutboxLog.map(x => x.eventType);
        for (const ev of ['order_created', 'payment_received', 'license_issued', 'franchise_activated']) {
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

        // Новый релиз 1.0.69: этих файлов/папок больше нет; декларативный список упразднённых путей в $server/removed-paths.json
        writeRel(v2Source, 'package.json', JSON.stringify({ name: 'odant-work', version: '1.0.69' }, null, 2));
        writeRel(v2Source, 'sources/keep.js', 'export const k = 2;\n');
        writeRel(v2Source, '$server/removed-paths.json', fs.readFileSync(path.resolve(import.meta.dirname, '..', '$server', 'removed-paths.json'), 'utf8'));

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
        assert.ok(fs.existsSync(path.join(workRoot, '$server/#system/updates/removed-1.0.69/$server/$folder/$class/$structure/handlers/pages/form/staff/$handler/class.js')), 'бэкап удалённого legacy-хендлера сохранён в $server/#system/updates/removed-1.0.69');
    });

    it('20. Миграция домена поддержки на https://license.odant.org: автообновление hubUrl/hubToken и понятная диагностика HTML вместо JSON', async () => {
        const { LicenseStore } = await import('../PLUGINS/licensing/$plugin/lib/store.js');
        const { createOwnerAccessToken } = await import('../PLUGINS/licensing/$plugin/lib/crypto.js');
        const storeDir = path.join(tmpDir, 'hub-domain-migrate');

        // 1. Создаём store без явного publicOrigin — дефолт должен быть https://license.odant.org
        const store1 = new LicenseStore({ dataDir: storeDir, publicOrigin: '', autoRecover: false });
        assert.equal(store1.getEffectiveHubUrl(), 'https://license.odant.org');
        const u = store1.registerOrLoginUser({ email: 'migrate@odant.org', companyName: 'Тест Миграции', ofertaAccepted: true });
        assert.equal(u.hubUrl, 'https://license.odant.org');

        // Имитируем старую запись в БД со старым доменом work.odant.org и старым owk1-токеном
        const rawLic = store1.state.licenses[u.licenseId];
        const prevTokenId = rawLic.hubTokenId;
        const prevSecret = rawLic.hubTokenSecret;
        const legacyTok = createOwnerAccessToken({
            hubUrl: 'https://work.odant.org',
            accountId: u.userId,
            email: u.email,
            licenseId: rawLic.licenseId,
            tokenId: prevTokenId,
            secret: prevSecret,
        }, store1.authorityKeys);
        rawLic.hubUrl = 'https://work.odant.org';
        rawLic.hubToken = legacyTok.token;
        store1.state.users[u.email].hubUrl = 'https://work.odant.org';
        store1.state.users[u.email].hubToken = legacyTok.token;
        store1._save();

        // Переоткрываем store — _resignAllWithAuthority обязан перевести hubUrl и hubToken на https://license.odant.org с сохранением tokenId/secret
        const store2 = new LicenseStore({ dataDir: storeDir, publicOrigin: '', autoRecover: false });
        const servers = store2.listUserServers(u.email);
        assert.equal(servers.length, 1);
        assert.equal(servers[0].hubUrl, 'https://license.odant.org');
        const parsedAfter = parseOwnerAccessToken(servers[0].hubToken);
        assert.equal(parsedAfter.payload.hubUrl, 'https://license.odant.org');
        assert.equal(parsedAfter.payload.tokenId, prevTokenId, 'tokenId сохранён при переподписи');
        assert.equal(parsedAfter.payload.secret, prevSecret, 'secret сохранён при переподписи');

        // 2. Диагностика HTML-ответа (например, редирект на лендинг) при bindOwnerTokenAndSync
        const htmlSysDir = path.join(tmpDir, 'html-resp-sys');
        fs.mkdirSync(htmlSysDir, { recursive: true });
        const htmlFetch = async () => ({
            ok: true,
            status: 200,
            headers: new Headers({ 'content-type': 'text/html; charset=utf-8' }),
            text: async () => '<!DOCTYPE html><html><body>Landing</body></html>',
        });
        await assert.rejects(
            () => bindOwnerTokenAndSync({
                token: legacyTok.token,
                systemDir: htmlSysDir,
                trustedPublicKey: store1.authorityKeys.publicKey,
                fetchImpl: htmlFetch,
            }),
            (err) => {
                assert.match(err.message, /HTML-страницу вместо JSON/);
                assert.match(err.message, /https:\/\/work\.odant\.org/);
                assert.doesNotMatch(err.message, /Unexpected token '<'/);
                return true;
            }
        );
    });
});
