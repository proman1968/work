/**
 * Единый ledger: при активном billing покупки/возвраты маркетплейса идут через ledger billing
 * (один кошелёк work-wallet, двойная запись, холд роялти и сторно — в billing).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { packModuleZip } from '../sources/modules/marketplace/index.js';
import { createMarketplaceHub } from '../PLUGINS/marketplace/$plugin/lib/hub.js';
import { createBillingHub } from '../PLUGINS/billing/$plugin/lib/billing.js';

const DAY_MS = 24 * 60 * 60 * 1000;

test('маркетплейс на ledger billing: покупка → холд роялти в billing, возврат → сторно billing, один баланс', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'work-single-ledger-'));
    const dbPath = path.join(tmp, 'work.db');
    const billing = createBillingHub({
        dataDir: path.join(tmp, 'billing'),
        dbPath,
        tablePrefix: 'hub_billing_',
        royaltyHoldDays: 14,
    });
    const market = createMarketplaceHub({
        dataDir: path.join(tmp, 'market'),
        dbPath,
        tablePrefix: 'hub_marketplace_',
        allowAutoGenerateKey: true,
        commissionRate: 0.30,
        royaltyHoldDays: 14,
        billingLedger: billing,
    });
    try {
        const dir = path.join(tmp, 'paid-sub');
        fs.mkdirSync(path.join(dir, '$plugin'), { recursive: true });
        fs.writeFileSync(path.join(dir, '$plugin', 'class.js'), "export default { label: 'paid-sub', version: '1.0.0' };\n", 'utf-8');
        const pricing = { model: 'subscription', period: 'month', unit: 'per_project', freeProjects: 0, price: 300 };
        const packed = packModuleZip(dir, { moduleId: 'paid-sub', version: '1.0.0', label: 'paid-sub', pricing, folderName: 'paid-sub' });
        market.publishModule({
            moduleId: 'paid-sub',
            label: 'paid-sub',
            version: '1.0.0',
            pricing,
            bundleBase64: packed.zipBase64,
            authorAccountId: 'ACC-AUTHOR',
            authorName: 'Автор',
        });
        // Кошелёк пополняется в billing — маркетплейс видит тот же баланс (единый ledger)
        billing.creditWallet({ accountId: 'ACC-BUYER', amount: 1000, title: 'Пополнение' });
        assert.equal(market.getWalletBalance('ACC-BUYER'), 1000, 'маркетплейс читает баланс из billing');
        const bought = market.buyModule({ moduleId: 'paid-sub', buyerAccountId: 'ACC-BUYER', projects: 1 });
        assert.equal(bought.walletBalance, 700);
        assert.equal(billing.getWalletBalance('ACC-BUYER'), 700, 'списание прошло в ledger billing');
        assert.equal(bought.commissionAmount, 90);
        assert.equal(bought.authorAmount, 210);
        assert.ok(bought.chargeId, 'закупка оформлена списанием billing');
        assert.equal(billing.getHeldBalance('ACC-AUTHOR'), 210, 'роялти автора на холде в billing');
        assert.equal(market.getHeldBalance('ACC-AUTHOR'), 210);
        // В маркетплейсовом (старом) ledger записей нет — всё в billing
        const billingDash = billing.getAdminDashboard();
        assert.equal(billingDash.charges.length, 1);
        assert.equal(billingDash.charges[0].module_id, 'paid-sub');
        const marketDash = market.getAdminDashboard();
        assert.equal(marketDash.singleLedger, 'billing');
        assert.equal(marketDash.wallets.find(w => w.accountId === 'ACC-BUYER')?.balance, 700);
        // Созревшие роялти выводятся на баланс автора
        billing.releaseRoyaltyHolds({ now: Date.now() + 15 * DAY_MS });
        assert.equal(billing.getWalletBalance('ACC-AUTHOR'), 210);
        assert.equal(billing.getHeldBalance('ACC-AUTHOR'), 0);
        // Возврат покупки — сторно в billing, покупателю вернулась полная сумма
        const refunded = market.refundPurchase({ purchaseId: bought.purchaseId, reason: 'Возврат' });
        assert.equal(refunded.status, 'refunded');
        assert.equal(billing.getWalletBalance('ACC-BUYER'), 1000, 'сторно billing вернуло покупателю 300 ₽');
    }
    finally {
        try { market.close(); } catch { /* ignore */ }
        try { billing.close(); } catch { /* ignore */ }
        try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); } catch { /* WAL */ }
    }
});

test('переход на единый ledger: старые проводки/холды маркетплейса переносятся в billing, старая покупка возвращается сторно в billing', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'work-legacy-ledger-'));
    const dbPath = path.join(tmp, 'work.db');
    const marketDir = path.join(tmp, 'market');
    const addModule = (hub) => {
        const dir = path.join(tmp, 'paid-sub');
        fs.mkdirSync(path.join(dir, '$plugin'), { recursive: true });
        fs.writeFileSync(path.join(dir, '$plugin', 'class.js'), "export default { label: 'paid-sub', version: '1.0.0' };\n", 'utf-8');
        const pricing = { model: 'subscription', period: 'month', unit: 'per_project', freeProjects: 0, price: 300 };
        const packed = packModuleZip(dir, { moduleId: 'paid-sub', version: '1.0.0', label: 'paid-sub', pricing, folderName: 'paid-sub' });
        hub.publishModule({
            moduleId: 'paid-sub', label: 'paid-sub', version: '1.0.0', pricing,
            bundleBase64: packed.zipBase64, authorAccountId: 'ACC-AUTHOR', authorName: 'Автор',
        });
    };
    // 1. До единого ledger: автономный маркетплейс со своим ledger
    const oldMarket = createMarketplaceHub({
        dataDir: marketDir, dbPath, tablePrefix: 'hub_marketplace_',
        allowAutoGenerateKey: true, commissionRate: 0.30, royaltyHoldDays: 14,
    });
    let oldPurchaseId = '';
    try {
        addModule(oldMarket);
        oldMarket.creditWallet({ accountId: 'ACC-OLD', amount: 1000, title: 'Пополнение (старый ledger)' });
        const bought = oldMarket.buyModule({ moduleId: 'paid-sub', buyerAccountId: 'ACC-OLD', projects: 1 });
        oldPurchaseId = bought.purchaseId;
        assert.equal(oldMarket.getWalletBalance('ACC-OLD'), 700);
        assert.equal(oldMarket.getHeldBalance('ACC-AUTHOR'), 210);
    }
    finally {
        oldMarket.close();
    }
    // 2. Включаем billing: маркетплейс делегирует ledger billing, старые данные импортированы
    const billing = createBillingHub({ dataDir: path.join(tmp, 'billing'), dbPath, tablePrefix: 'hub_billing_', royaltyHoldDays: 14 });
    const market = createMarketplaceHub({
        dataDir: marketDir, dbPath, tablePrefix: 'hub_marketplace_',
        allowAutoGenerateKey: true, commissionRate: 0.30, royaltyHoldDays: 14, billingLedger: billing,
    });
    try {
        assert.equal(billing.getWalletBalance('ACC-OLD'), 700, 'баланс старого кошелька перенесён в billing');
        assert.equal(billing.getHeldBalance('ACC-AUTHOR'), 210, 'холд роялти перенесён в billing');
        // Старая покупка (charge_id пуст) возвращается сторно в billing — без блокировок и потери денег
        const refunded = market.refundPurchase({ purchaseId: oldPurchaseId, reason: 'Возврат старой покупки' });
        assert.equal(refunded.status, 'refunded');
        assert.equal(billing.getWalletBalance('ACC-OLD'), 1000, 'покупателю вернулись 300 ₽ (сторно в billing)');
        assert.equal(billing.getHeldBalance('ACC-AUTHOR'), 0, 'холд роялти сторнирован');
        // Повторный возврат идемпотентен
        assert.equal(market.refundPurchase({ purchaseId: oldPurchaseId }).alreadyRefunded, true);
    }
    finally {
        try { market.close(); } catch { /* ignore */ }
        try { billing.close(); } catch { /* ignore */ }
        try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); } catch { /* WAL */ }
    }
});
