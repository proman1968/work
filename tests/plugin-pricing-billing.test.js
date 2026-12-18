import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

import {
    DEFAULT_COMMISSION_RATE,
    normalizePricingPolicy,
    computePricingQuote,
    computePricingSplit,
    signPluginAuthorship,
    verifyPluginAuthorship,
    evaluatePluginLicenseState,
    publishProjectModuleToRoot,
    packModuleZip,
    unpackModuleBundle,
} from '../sources/modules/marketplace/index.js';
import { createMarketplaceHub } from '../PROJECTS/work_hub/marketplace/$plugin/lib/hub.js';
import { createBillingHub, evaluateSubscriptionGrace } from '../PROJECTS/work_hub/billing/$plugin/lib/billing.js';

function mkTempDir(prefix = 'work-billing-test-') {
    return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

const DAY_MS = 24 * 60 * 60 * 1000;

test('1. Тарифная политика: дефолт 100 ₽/мес за проект, 1-й проект бесплатно, сплит 70/30 и годовая скидка', () => {
    assert.equal(DEFAULT_COMMISSION_RATE, 0.30);
    const def = normalizePricingPolicy({});
    assert.equal(def.model, 'subscription');
    assert.equal(def.period, 'month');
    assert.equal(def.unit, 'per_project');
    assert.equal(def.price, 100);
    assert.equal(def.freeProjects, 1);
    assert.equal(def.trialDays, 0);

    // Минимальная цена авторского плагина — 100 ₽, 0 ₽ только для официальных
    assert.equal(normalizePricingPolicy({ price: 50 }).price, 100);
    assert.equal(normalizePricingPolicy({ price: 0 }, { allowFree: true }).price, 0);

    const q1 = computePricingQuote({}, { projects: 1 });
    assert.equal(q1.amount, 0, 'Первый проект бесплатно');
    assert.equal(q1.billableProjects, 0);
    const q2 = computePricingQuote({}, { projects: 2 });
    assert.equal(q2.billableProjects, 1);
    assert.equal(q2.amount, 100);
    assert.equal(q2.authorShare, 70, 'Автору 70%');
    assert.equal(q2.platformShare, 30, 'Платформе 30%');

    const yearly = computePricingQuote({ model: 'subscription', period: 'year', unit: 'per_project', freeProjects: 0, price: 100, yearlyDiscountPercent: 10 }, { projects: 1 });
    assert.equal(yearly.amount, 1080, '1200 ₽ минус 10% годовой скидки');
    assert.equal(yearly.authorShare, 756);
    assert.equal(yearly.platformShare, 324);

    const oneTime = computePricingQuote({ model: 'one_time', unit: 'per_project', freeProjects: 0, price: 2500 }, { projects: 3 });
    assert.equal(oneTime.amount, 7500);
    const split = computePricingSplit(1000, 0.30, 0.25);
    assert.equal(split.authorShare, 700);
    assert.equal(split.platformShare, 300);
    assert.equal(split.partnerShare, 75);
    assert.equal(split.platformNetShare, 225);
});

test('2. Лицензия плагина: бесплатный порог, слоты проектов, grace-буфер и мягкая деградация', () => {
    const now = 1_800_000_000_000;
    const pricing = { model: 'subscription', period: 'month', unit: 'per_project', freeProjects: 1, price: 100 };
    const free = evaluatePluginLicenseState({ pricing, projectsUsed: 1, now });
    assert.equal(free.state, 'free');
    assert.equal(free.allowed, true);

    const needPay = evaluatePluginLicenseState({ pricing, projectsUsed: 2, now });
    assert.equal(needPay.state, 'payment_required');
    assert.equal(needPay.allowed, false);

    const lic = { moduleId: 'demo', perpetual: false, maxProjects: 2, expiresAt: now - 2 * DAY_MS, graceUntil: now + 5 * DAY_MS };
    const grace = evaluatePluginLicenseState({ pricing, license: lic, projectsUsed: 2, now });
    assert.equal(grace.state, 'grace');
    assert.equal(grace.allowed, true);
    assert.equal(grace.grace, true);

    const expired = evaluatePluginLicenseState({ pricing, license: lic, projectsUsed: 2, now: now + 6 * DAY_MS });
    assert.equal(expired.state, 'expired');
    assert.equal(expired.allowed, false);
    assert.match(expired.message, /данные пользователя сохранены/);

    const paid = { moduleId: 'demo', perpetual: true, maxProjects: 2 };
    assert.equal(evaluatePluginLicenseState({ pricing, license: paid, projectsUsed: 2, now }).state, 'licensed');
    const overLimit = evaluatePluginLicenseState({ pricing, license: paid, projectsUsed: 3, now });
    assert.equal(overLimit.state, 'limit_exceeded');
    assert.equal(overLimit.allowed, false);

    // Пробный период
    const trialPricing = { model: 'subscription', period: 'month', unit: 'per_project', freeProjects: 0, trialDays: 14, price: 100 };
    const trial = { moduleId: 'demo', trialUntil: now + 10 * DAY_MS, perpetual: false };
    assert.equal(evaluatePluginLicenseState({ pricing: trialPricing, license: trial, projectsUsed: 2, now }).state, 'trial');
});

test('3. Подпись авторства node-key.json, пакет .$plugin с pricing/requires и публикация Проект → корень', async () => {
    const tmp = mkTempDir('work-author-');
    try {
        const modDir = path.join(tmp, 'PROJECTS', 'Org', 'MyPlugin');
        const metaDir = path.join(modDir, '$plugin');
        fs.mkdirSync(metaDir, { recursive: true });
        fs.writeFileSync(path.join(metaDir, 'class.js'), `export default { label: 'Мой плагин', version: '1.0.0', pricing: { model: 'subscription', period: 'month', unit: 'per_project', freeProjects: 1, price: 300 }, requires: ['base-plugin'] };\n`, 'utf-8');
        fs.writeFileSync(path.join(metaDir, 'readme.md'), '# Мой плагин\n', 'utf-8');

        const author = signPluginAuthorship({ pluginId: 'my-plugin', version: '1.0.0', classObj: { pricing: { model: 'subscription', period: 'month', unit: 'per_project', freeProjects: 1, price: 300 } }, rootDir: tmp, ownerAccountId: 'ACC-1' });
        assert.equal(verifyPluginAuthorship(author), true);
        assert.equal(verifyPluginAuthorship({ ...author, ownerAccountId: 'ACC-2' }), false);
        assert.ok(fs.existsSync(path.join(tmp, '#system', 'node-key.json')) || fs.existsSync(path.join(tmp, '#system', 'node-key.json')));

        const packed = packModuleZip(modDir, {
            moduleId: 'my-plugin', version: '1.0.0', label: 'Мой плагин', pricing: { model: 'subscription', period: 'month', unit: 'per_project', freeProjects: 1, price: 300 }, requires: ['base-plugin'], author,
        });
        assert.match(packed.archiveFilename, /\.\$plugin$/);
        const unpackDir = path.join(tmp, 'unpacked');
        const unpacked = unpackModuleBundle(packed.zipBuffer, unpackDir);
        assert.equal(unpacked.pricing.price, 300);
        assert.deepEqual(unpacked.requires, ['base-plugin']);
        assert.equal(unpacked.author.nodeFingerprint, author.nodeFingerprint);

        const rootMods = path.join(tmp, 'PLUGINS');
        const pub = await publishProjectModuleToRoot({
            projectModuleDir: modDir,
            modulesRootDir: rootMods,
            modulesRootPath: '/PLUGINS',
            targetGroup: '',
            targetId: 'my-plugin',
        });
        assert.equal(pub.ok, true);
        assert.equal(pub.targetPath, '/PLUGINS/my-plugin');
        assert.equal(pub.pricing.price, 300);
        assert.equal(pub.pricing.freeProjects, 1);
        assert.deepEqual(pub.requires, ['base-plugin']);
        assert.equal(verifyPluginAuthorship(pub.author), true);
        const publishedRaw = fs.readFileSync(path.join(pub.targetDir, '$plugin', 'class.js'), 'utf-8');
        assert.ok(publishedRaw.includes('pricing'));
        assert.ok(publishedRaw.includes('author'));
        assert.equal(fs.existsSync(path.join(pub.targetDir, '$plugin', '#system')), false);
    }
    finally {
        fs.rmSync(tmp, { recursive: true, force: true });
    }
});

test('4. work-market: 70/30, подписка/бесплатный слот, 14-дневный холд роялти и возврат сторно', async () => {
    const tmp = mkTempDir('work-market-pricing-');
    const hub = createMarketplaceHub({
        dataDir: path.join(tmp, 'hub'),
        allowAutoGenerateKey: true,
        commissionRate: 0.30,
        royaltyHoldDays: 14,
        graceDays: 7,
    });
    try {
        const makeModule = (id, pricing) => {
            const dir = path.join(tmp, id);
            fs.mkdirSync(path.join(dir, '$plugin'), { recursive: true });
            fs.writeFileSync(path.join(dir, '$plugin', 'class.js'), `export default { label: '${id}', version: '1.0.0' };\n`, 'utf-8');
            const packed = packModuleZip(dir, { moduleId: id, version: '1.0.0', label: id, pricing, folderName: id });
            hub.publishModule({
                moduleId: id,
                label: id,
                version: '1.0.0',
                pricing,
                bundleBase64: packed.zipBase64,
                authorAccountId: 'ACC-AUTHOR',
                authorName: 'Автор',
            });
        };
        makeModule('paid-sub', { model: 'subscription', period: 'month', unit: 'per_project', freeProjects: 0, price: 300 });
        makeModule('free-first', { model: 'subscription', period: 'month', unit: 'per_project', freeProjects: 1, price: 300 });

        hub.creditWallet({ accountId: 'ACC-BUYER', amount: 1000 });
        const bought = hub.buyModule({ moduleId: 'paid-sub', buyerAccountId: 'ACC-BUYER', projects: 1 });
        assert.equal(bought.walletBalance, 700);
        assert.equal(bought.commissionAmount, 90, 'Комиссия 30%');
        assert.equal(bought.authorAmount, 210, 'Автору 70%');
        assert.equal(bought.license.maxProjects, 1);
        assert.equal(bought.license.licenseType, 'subscription');
        assert.equal(hub.getWalletBalance('ACC-AUTHOR'), 0, 'Роялти автора на 14-дневном холде');
        assert.equal(hub.getHeldBalance('ACC-AUTHOR'), 210);
        hub.releaseRoyaltyHolds({ now: Date.now() + 15 * DAY_MS });
        assert.equal(hub.getHeldBalance('ACC-AUTHOR'), 0);
        assert.equal(hub.getWalletBalance('ACC-AUTHOR'), 210, 'После холда роялти доступны автору');

        // Бесплатный слот (первый проект бесплатно)
        hub.creditWallet({ accountId: 'ACC-FREE', amount: 10 });
        const free = hub.buyModule({ moduleId: 'free-first', buyerAccountId: 'ACC-FREE', projects: 1 });
        assert.equal(free.walletBalance, 10);
        assert.equal(free.license.licenseType, 'free');
        assert.equal(free.license.maxProjects, 1);
        assert.equal(free.license.perpetual, true);

        // Возврат в пределах холда — сторно (покупателю возвращена вся сумма)
        hub.creditWallet({ accountId: 'ACC-REF', amount: 1000 });
        const boughtRef = hub.buyModule({ moduleId: 'paid-sub', buyerAccountId: 'ACC-REF', projects: 1 });
        assert.equal(hub.getWalletBalance('ACC-REF'), 700);
        const refunded = hub.refundPurchase({ purchaseId: boughtRef.purchaseId, reason: 'Запрос в поддержку' });
        assert.equal(refunded.status, 'refunded');
        assert.equal(hub.getWalletBalance('ACC-REF'), 1000, 'Сторно возвращает покупателю полную сумму');
    }
    finally {
        hub.close();
        fs.rmSync(tmp, { recursive: true, force: true });
    }
});

test('5. work-billing: двойная запись 70/30, холд, возврат сторно, подписки, автопродление и grace-буфер', async () => {
    const tmp = mkTempDir('work-billing-hub-');
    const hub = createBillingHub({
        dataDir: path.join(tmp, 'billing'),
        commissionRate: 0.30,
        royaltyHoldDays: 14,
        graceDays: 7,
    });
    try {
        const topup = hub.createTopupOrder({ accountId: 'ACC-1', amount: 5000, paymentMethod: 'invoice' });
        hub.confirmTopup(topup.topupId);
        assert.equal(hub.getWalletBalance('ACC-1'), 5000);

        const ch = hub.charge({ accountId: 'ACC-1', amount: 1000, authorAccountId: 'AUTH-1', moduleId: 'plugin-x', title: 'Покупка plugin-x' });
        assert.equal(hub.getWalletBalance('ACC-1'), 4000);
        assert.equal(ch.authorShare, 700);
        assert.equal(ch.platformShare, 300);
        assert.equal(hub.getWalletBalance('AUTH-1'), 0);
        assert.equal(hub.getHeldBalance('AUTH-1'), 700);
        assert.equal(hub.getPlatformCommissionTotal(), 300);

        const rel = hub.releaseRoyaltyHolds({ now: Date.now() + 15 * DAY_MS });
        assert.equal(rel.releasedAmount, 700);
        assert.equal(hub.getWalletBalance('AUTH-1'), 700);

        // Возврат в пределах холда
        const chRef = hub.charge({ accountId: 'ACC-1', amount: 300, authorAccountId: 'AUTH-1', moduleId: 'plugin-y' });
        assert.equal(hub.getWalletBalance('ACC-1'), 3700);
        const ref = hub.refundCharge({ chargeId: chRef.chargeId, reason: 'Возврат' });
        assert.equal(ref.status, 'refunded');
        assert.equal(hub.getWalletBalance('ACC-1'), 4000);

        // Строго предоплатно: без средств — INSUFFICIENT_FUNDS
        assert.throws(() => hub.charge({ accountId: 'ACC-EMPTY', amount: 100, authorAccountId: 'AUTH-1' }), /Недостаточно средств/);

        // Подписка: списание, автопродление, нехватка средств → past_due + grace
        hub.creditWallet({ accountId: 'ACC-SUB', amount: 600 });
        const sub = hub.subscribe({
            accountId: 'ACC-SUB',
            moduleId: 'plugin-sub',
            authorAccountId: 'AUTH-2',
            pricing: { model: 'subscription', period: 'month', unit: 'per_project', freeProjects: 0, price: 500 },
            projects: 1,
        });
        assert.equal(sub.status, 'active');
        assert.equal(hub.getWalletBalance('ACC-SUB'), 100);
        const now = Date.now();
        const renewal = hub.runRenewals({ now: now + 31 * DAY_MS });
        assert.equal(renewal.results[0].status, 'past_due');
        const summary = hub.getWalletSummary('ACC-SUB');
        assert.equal(summary.subscriptions[0].status, 'past_due');
        const graceUntil = summary.subscriptions[0].graceUntil;
        assert.ok(graceUntil > now + 31 * DAY_MS);
        assert.equal(evaluateSubscriptionGrace({ expiresAt: now + 30 * DAY_MS, graceUntil, now: now + 33 * DAY_MS, graceDays: 7 }).grace, true);
        assert.equal(evaluateSubscriptionGrace({ expiresAt: now + 30 * DAY_MS, graceUntil, now: now + 45 * DAY_MS, graceDays: 7 }).expired, true);

        // Пополнение и успешное продление
        hub.creditWallet({ accountId: 'ACC-SUB', amount: 500 });
        const renewal2 = hub.runRenewals({ now: now + 32 * DAY_MS });
        assert.equal(renewal2.results[0].status, 'charged');
        assert.equal(hub.getWalletBalance('ACC-SUB'), 100);

        // Вывод средств с HITL: минимум 1 000 ₽, резерв и сторно при отклонении
        assert.throws(() => hub.createWithdrawal({ accountId: 'AUTH-1', amount: 100, requisites: { details: 'СБП +79001234567' } }), /Минимальная сумма вывода/);
        hub.creditWallet({ accountId: 'AUTH-1', amount: 1000 });
        const w2 = hub.createWithdrawal({ accountId: 'AUTH-1', amount: 1000, requisites: { details: 'Самозанятый, СБП' } });
        assert.equal(w2.status, 'pending');
        assert.equal(hub.getWalletBalance('AUTH-1'), 700);
        const rejected = hub.resolveWithdrawal({ withdrawalId: w2.withdrawalId, approve: false, adminNote: 'Уточните реквизиты' });
        assert.equal(rejected.status, 'rejected');
        assert.equal(rejected.balance, 1700);
    }
    finally {
        hub.close();
        fs.rmSync(tmp, { recursive: true, force: true });
    }
});

test('6. work-billing HTTP API: /api/billing/* и /api/wallet/* (пополнение администратором и сводка кошелька)', async () => {
    const tmp = mkTempDir('work-billing-http-');
    const hub = createBillingHub({ dataDir: path.join(tmp, 'billing') });
    const server = http.createServer((req, res) => {
        hub.handleHttpRequest(req, res, { allowDevHeaderAccount: true, allowAdminHeader: true }).catch(err => {
            res.writeHead(500);
            res.end(String(err?.message || err));
        });
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    try {
        const creditRes = await fetch(`${base}/api/billing/credit`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ accountId: 'ACC-HTTP', amount: 1500, title: 'Тестовое пополнение' }),
        });
        const creditJson = await creditRes.json();
        assert.equal(creditJson.ok, true);
        assert.equal(creditJson.balance, 1500);

        const sumRes = await fetch(`${base}/api/billing/summary`, { headers: { 'x-work-account-id': 'ACC-HTTP' } });
        const sumJson = await sumRes.json();
        assert.equal(sumJson.ok, true);
        assert.equal(sumJson.balance, 1500);
        assert.equal(sumJson.transactions.length, 1);

        const walletRes = await fetch(`${base}/api/wallet/summary`, { headers: { 'x-work-account-id': 'ACC-HTTP' } });
        const walletJson = await walletRes.json();
        assert.equal(walletJson.balance, 1500);

        const topupRes = await fetch(`${base}/api/wallet/topup`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-work-account-id': 'ACC-HTTP' },
            body: JSON.stringify({ amount: 500, paymentMethod: 'invoice' }),
        });
        const topupJson = await topupRes.json();
        assert.equal(topupJson.ok, true);
        assert.equal(topupJson.status, 'pending');
    }
    finally {
        await new Promise(resolve => server.close(resolve));
        hub.close();
        fs.rmSync(tmp, { recursive: true, force: true });
    }
});
