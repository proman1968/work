/**
 * Единая база проекта WORK HUB (`$project/#system/work.db`): licensing, billing и marketplace
 * хранят состояние в одном файле (таблицы с префиксами), данные прежних отдельных БД переносятся.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createBillingHub } from '../PROJECTS/work_hub/billing/$plugin/lib/billing.js';
import { createMarketplaceHub } from '../PROJECTS/work_hub/marketplace/$plugin/lib/hub.js';
import { LicenseStore } from '../PROJECTS/work_hub/licensing/$plugin/lib/store.js';
import { packModuleZip } from '../sources/modules/marketplace/index.js';

test('Единая work.db: licensing, billing и marketplace в одном файле, перенос прежних баз', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'work-hub-udb-'));
    try {
        // 1. Прежние отдельные хранилища с данными
        const billingDir = path.join(tmp, 'billing', '#system', 'billing');
        const oldBilling = createBillingHub({ dataDir: billingDir });
        const topup = oldBilling.createTopupOrder({ accountId: 'ACC-1', amount: 5000, paymentMethod: 'invoice' });
        oldBilling.confirmTopup(topup.topupId);
        oldBilling.close();

        const marketDir = path.join(tmp, 'marketplace', '#system', 'marketplace');
        const oldMarket = createMarketplaceHub({ dataDir: marketDir, allowAutoGenerateKey: true, requireModeration: false });
        const modDir = path.join(tmp, 'mod-a');
        fs.mkdirSync(path.join(modDir, '$plugin'), { recursive: true });
        fs.writeFileSync(path.join(modDir, '$plugin', 'class.js'), "export default { label: 'mod-a', version: '1.0.0' };\n", 'utf-8');
        const packed = packModuleZip(modDir, { moduleId: 'mod-a', version: '1.0.0', label: 'mod-a', folderName: 'mod-a' });
        oldMarket.publishModule({
            moduleId: 'mod-a',
            label: 'mod-a',
            version: '1.0.0',
            bundleBase64: packed.zipBase64,
            authorAccountId: 'ACC-AUTHOR',
            authorName: 'Автор',
        });
        oldMarket.creditWallet({ accountId: 'ACC-BUYER', amount: 1000 });
        oldMarket.close();

        const licenseDir = path.join(tmp, 'licensing', '#system', 'license-store');
        const oldStore = new LicenseStore({ dataDir: licenseDir, autoRecover: false });
        const issued = oldStore.issueOrUpdateLicense({ serverName: 'SRV-1', ownerEmail: 'owner@example.org' });

        // 2. Единая work.db проекта
        const workDb = path.join(tmp, 'work_hub', '$project', '#system', 'work.db');

        const billing = createBillingHub({ dataDir: billingDir, dbPath: workDb });
        assert.equal(billing.dbPath, path.resolve(workDb));
        assert.equal(billing.getWalletBalance('ACC-1'), 5000, 'баланс перенесён из billing.db');
        const t2 = billing.createTopupOrder({ accountId: 'ACC-2', amount: 100 });
        billing.confirmTopup(t2.topupId);
        billing.close();

        const market = createMarketplaceHub({ dataDir: marketDir, dbPath: workDb, allowAutoGenerateKey: true, requireModeration: false });
        assert.equal(market.dbPath, path.resolve(workDb));
        assert.equal(market.getWalletBalance('ACC-BUYER'), 1000, 'кошелёк витрины перенесён из marketplace.db');
        assert.ok(market.listCatalog().items.some(m => m.moduleId === 'mod-a'), 'товары витрины перенесены');
        market.close();

        const store = new LicenseStore({ dataDir: licenseDir, dbPath: workDb, autoRecover: false });
        assert.ok(store.state.licenses[issued.licenseId], 'лицензии перенесены в work.db');
        store.issueOrUpdateLicense({ serverName: 'SRV-2', ownerEmail: 'owner2@example.org' });

        // 3. Все три плагина пишут в таблицы единого work.db
        const raw = new DatabaseSync(workDb, { readOnly: true });
        const tables = raw.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map(r => r.name);
        assert.ok(tables.includes('hub_billing_ledger_entries'), 'таблицы биллинга в work.db');
        assert.ok(tables.includes('hub_marketplace_modules'), 'таблицы маркетплейса в work.db');
        assert.ok(tables.includes('hub_licensing_state'), 'состояние licensing в work.db');
        const row = raw.prepare('SELECT state_json FROM hub_licensing_state WHERE id = 1').get();
        const parsed = JSON.parse(row.state_json);
        assert.equal(Object.keys(parsed.licenses).length, 2, 'состояние licensing сохранено в work.db');
        raw.close();

        // 4. Повторный старт без store.json читает состояние licensing из work.db
        for (const name of ['store.json', 'store.prev.json']) {
            const f = path.join(licenseDir, name);
            if (fs.existsSync(f))
                fs.unlinkSync(f);
        }
        const store2 = new LicenseStore({ dataDir: licenseDir, dbPath: workDb, autoRecover: false });
        assert.equal(Object.keys(store2.state.licenses).length, 2, 'состояние licensing читается из work.db');
        store.close();
        store2.close();
    }
    finally {
        try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
        catch { /* временный каталог может остаться при занятом WAL */ }
    }
});
