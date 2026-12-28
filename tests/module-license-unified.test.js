/**
 * Единый контур лицензий плагинов (блок 1.3 портала):
 *  - протокол WORK-MOD-LIC-v2: kind входит в подпись; старые v1-файлы валидны;
 *  - saveLicenseFilesToSystem маршрутизирует kind:module (свой протокол и имя файла),
 *    не удаляет покупки плагинов при replaceExisting.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {
    MODULE_LICENSE_PROTOCOL,
    MODULE_LICENSE_PROTOCOL_V2,
    canonicalModuleLicenseString,
    signModuleLicense,
    verifyModuleLicense,
    moduleLicenseFileName,
    saveModuleLicenseFile,
    saveLicenseFilesToSystem,
    canonicalLicenseFileString,
    LICENSE_FILE_PROTOCOL,
    LICENSE_METHODS,
    PAK_HARDWARE_SPEC,
} from '../sources/modules/license/index.js';

function makeKeys() {
    const pair = crypto.generateKeyPairSync('ed25519');
    return {
        publicKey: pair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
        privateKey: pair.privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64'),
    };
}

const MODULE_INPUT = {
    moduleId: 'mod-test',
    ownerAccountId: 'ACC-1',
    nodeFingerprint: 'AAAA-BBBB',
    price: 100,
    currency: 'RUB',
    perpetual: false,
    issuedAt: 1700000000000,
    expiresAt: 1700000000000 + 30 * 24 * 3600 * 1000,
    maxProjects: 1,
    licenseType: 'subscription',
    period: 'month',
    unit: 'per_project',
    autoRenew: true,
};

test('протокол v1 не меняется: kind не подписан, старые файлы валидны', () => {
    const keys = makeKeys();
    const lic = signModuleLicense(MODULE_INPUT, keys.privateKey, keys.publicKey);
    assert.equal(lic.protocol, MODULE_LICENSE_PROTOCOL);
    assert.ok(!canonicalModuleLicenseString(lic).includes('"kind"'), 'v1 каноническая строка без kind');
    assert.equal(verifyModuleLicense(lic, keys.publicKey), true);
});

test('протокол v2: kind подписан, подмена moduleId/протокола ломает подпись', () => {
    const keys = makeKeys();
    const lic = signModuleLicense({ ...MODULE_INPUT, protocol: MODULE_LICENSE_PROTOCOL_V2 }, keys.privateKey, keys.publicKey);
    assert.equal(lic.protocol, MODULE_LICENSE_PROTOCOL_V2);
    assert.match(canonicalModuleLicenseString(lic), /"kind":"module"/);
    assert.equal(verifyModuleLicense(lic, keys.publicKey), true);
    assert.equal(verifyModuleLicense({ ...lic, moduleId: 'mod-other' }, keys.publicKey), false, 'подмена moduleId ломает подпись');
    assert.equal(verifyModuleLicense({ ...lic, protocol: MODULE_LICENSE_PROTOCOL }, keys.publicKey), false, 'даунгрейд протокола ломает подпись');
    assert.equal(verifyModuleLicense({ ...lic, signature: '' }, keys.publicKey), false);
});

test('saveLicenseFilesToSystem: module-лицензии сохраняются под своим именем и переживают replaceExisting', () => {
    const keys = makeKeys();
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'work-mod-save-'));
    try {
        const baseObj = {
            protocol: LICENSE_FILE_PROTOCOL,
            fileId: 'B1',
            kind: 'base',
            licenseId: 'WORK-PAK-T',
            ownerAccountId: 'ACC-1',
            ownerEmail: 'o@example.org',
            issuer: 'license.odant.org',
            issuedAt: Date.now(),
            perpetual: true,
            seats: 10,
            tier: 'enterprise',
            aiAgentsEnabled: true,
            hardware: { hwid: 'PAK-T', nodeFingerprint: '', sku: PAK_HARDWARE_SPEC.sku },
            customer: { name: 'ODANT', inn: '', email: 'o@example.org' },
        };
        const priv = crypto.createPrivateKey({ key: Buffer.from(keys.privateKey, 'base64'), format: 'der', type: 'pkcs8' });
        baseObj.signature = crypto.sign(null, Buffer.from(canonicalLicenseFileString(baseObj), 'utf8'), priv).toString('base64');
        baseObj.issuerPublicKey = keys.publicKey;
        const modLic = signModuleLicense({ ...MODULE_INPUT, protocol: MODULE_LICENSE_PROTOCOL_V2 }, keys.privateKey, keys.publicKey);
        // Существующая покупка плагина и устаревший базовый файл
        fs.writeFileSync(path.join(tmp, moduleLicenseFileName('old-mod')), JSON.stringify({ moduleId: 'old-mod' }));
        fs.writeFileSync(path.join(tmp, 'license-base-STALE.lic.json'), JSON.stringify({ fileId: 'STALE', kind: 'base' }));
        const saved = saveLicenseFilesToSystem([baseObj, { licenseFile: modLic }], tmp, { trustedPublicKey: keys.publicKey, replaceExisting: true });
        assert.equal(saved.length, 2);
        assert.ok(fs.existsSync(path.join(tmp, moduleLicenseFileName('mod-test'))), 'module-лицензия сохранена под license-plugin-<id>');
        assert.ok(fs.existsSync(path.join(tmp, 'license-base-B1.lic.json')), 'базовый файл сохранён');
        assert.ok(fs.existsSync(path.join(tmp, moduleLicenseFileName('old-mod'))), 'прежняя покупка плагина не удалена');
        assert.equal(fs.existsSync(path.join(tmp, 'license-base-STALE.lic.json')), false, 'устаревший базовый файл заменён');
        const parsed = JSON.parse(fs.readFileSync(path.join(tmp, moduleLicenseFileName('mod-test')), 'utf8'));
        assert.equal(parsed.protocol, MODULE_LICENSE_PROTOCOL_V2);
        assert.equal(verifyModuleLicense(parsed, keys.publicKey), true);
    }
    finally {
        fs.rmSync(tmp, { recursive: true, force: true });
    }
});

test('saveLicenseFilesToSystem: module-лицензия с чужой подписью отвергается', () => {
    const keys = makeKeys();
    const alien = makeKeys();
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'work-mod-untrusted-'));
    try {
        const modLic = signModuleLicense({ ...MODULE_INPUT, protocol: MODULE_LICENSE_PROTOCOL_V2 }, alien.privateKey, alien.publicKey);
        assert.throws(
            () => saveLicenseFilesToSystem([{ licenseFile: modLic }], tmp, { trustedPublicKey: keys.publicKey }),
            (err) => err?.code === 'UNTRUSTED_MODULE_LICENSE',
        );
    }
    finally {
        fs.rmSync(tmp, { recursive: true, force: true });
    }
});

test('syncByOwnerToken доставляет module-лицензии владельца через injected provider; отзыв базы не удаляет покупки', async () => {
    const { LicenseStore } = await import('../PLUGINS/licensing/$plugin/lib/store.js');
    const keys = makeKeys();
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'work-mod-sync-'));
    try {
        const modLic = signModuleLicense({ ...MODULE_INPUT, protocol: MODULE_LICENSE_PROTOCOL_V2 }, keys.privateKey, keys.publicKey);
        const store = new LicenseStore({
            dataDir: tmp,
            autoRecover: false,
            moduleLicenseProvider: async () => [modLic],
        });
        store.registerOrLoginUser({ email: 'mod@example.com' });
        const ens = store.ensureUserServerByHwid('mod@example.com', { hwid: 'PAK-MOD-0001', serverName: 'Мод' });
        const res = await store.syncByOwnerToken({ token: ens.server.hubToken, hwid: 'PAK-MOD-0001' });
        assert.equal(res.ok, true);
        assert.equal(res.moduleSync, true, 'хаб сообщает об авторитетном списке покупок');
        const modFile = res.licenseFiles.find(f => f.kind === 'module');
        assert.ok(modFile, 'module-лицензия доставлена по sync');
        assert.equal(modFile.fileName, moduleLicenseFileName('mod-test'));
        assert.equal(modFile.licenseFile.protocol, MODULE_LICENSE_PROTOCOL_V2);
        // Отзыв базовой лицензии: покупки плагинов продолжают доставляться
        store.revokeLicense(ens.server.licenseId);
        const rev = await store.syncByOwnerToken({ token: ens.server.hubToken, hwid: 'PAK-MOD-0001' });
        assert.equal(rev.revoked, true);
        assert.ok(rev.licenseFiles.some(f => f.kind === 'module'), 'покупки плагинов доставляются и при отзыве базы');
        assert.equal(rev.licenseFiles.filter(f => f.kind === 'base').length, 0, 'базовые файлы отозванной лицензии не выдаются');
    }
    finally {
        fs.rmSync(tmp, { recursive: true, force: true });
    }
});

test('сбой провайдера покупок: moduleSync=false, базовая синхронизация не страдает, покупки не снимаются', async () => {
    const { LicenseStore } = await import('../PLUGINS/licensing/$plugin/lib/store.js');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'work-mod-provider-fail-'));
    try {
        const store = new LicenseStore({
            dataDir: tmp,
            autoRecover: false,
            moduleLicenseProvider: async () => { throw new Error('БД маркетплейса заблокирована'); },
        });
        store.registerOrLoginUser({ email: 'fail@example.com' });
        const ens = store.ensureUserServerByHwid('fail@example.com', { hwid: 'PAK-FAIL-0001', serverName: 'Сбой' });
        const res = await store.syncByOwnerToken({ token: ens.server.hubToken, hwid: 'PAK-FAIL-0001' });
        assert.equal(res.ok, true, 'базовая синхронизация работает при сбое маркетплейса');
        assert.equal(res.moduleSync, false, 'сбойный список не авторитетен — клиент не снимает покупки');
        assert.equal(res.licenseFiles.filter(f => f.kind === 'module').length, 0);
    }
    finally {
        fs.rmSync(tmp, { recursive: true, force: true });
    }
});

test('новые внутренние методы закрыты от RPC-шлюза, но доступны sibling-вызову', async () => {
    await import('../sources/reactor.js');
    const GATEWAY = await import('../sources/server/access/gateway.js');
    const licDef = (await import('../PLUGINS/licensing/$plugin/class.js')).default;
    const mpDef = (await import('../PLUGINS/marketplace/$plugin/class.js')).default;
    const licItem = { ...licDef, DATA: { ACCESS: licDef.ACCESS } };
    const mpItem = { ...mpDef, DATA: { ACCESS: mpDef.ACCESS } };
    assert.equal(typeof licItem._issueModuleLicense, 'function', 'выпускател доступен sibling-плагину');
    assert.equal(typeof mpItem._moduleLicensesForOwner, 'function', 'агрегатор доступен sibling-плагину');
    assert.equal(GATEWAY.resolveMember(licItem, '_issueModuleLicense'), null);
    assert.equal(GATEWAY.resolveMember(mpItem, '_moduleLicensesForOwner'), null);
    assert.equal(licDef.ACCESS._issueModuleLicense, undefined);
    assert.equal(mpDef.ACCESS._moduleLicensesForOwner, undefined);
});

test('возвращённая покупка не доставляется синхронизацией (refund терминален)', async () => {
    const { createMarketplaceHub } = await import('../PLUGINS/marketplace/$plugin/lib/hub.js');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'work-mod-refund-'));
    try {
        const hub = createMarketplaceHub({ dataDir: tmp, allowAutoGenerateKey: true, requireModeration: false });
        const seed = await hub.seedOfficialCatalog({ modulesRootDir: path.resolve('PLUGINS'), absRepoRoot: process.cwd(), defaultPrice: 100 });
        const moduleId = seed.seeded[0].moduleId;
        hub.creditWallet({ accountId: 'ACC-BUYER', amount: 1000 });
        const bought = hub.buyModule({ moduleId, buyerAccountId: 'ACC-BUYER' });
        assert.ok(bought.purchaseId);
        assert.equal(hub.getOwnerModuleLicenses('ACC-BUYER').length, 1, 'действующая покупка доставляется');
        hub.refundPurchase({ purchaseId: bought.purchaseId, reason: 'возврат' });
        assert.deepEqual(hub.getOwnerModuleLicenses('ACC-BUYER'), [], 'сторно покупки терминально для доставки');
        assert.throws(() => hub.downloadModule({ moduleId, requesterAccountId: 'ACC-BUYER' }), /приобрести/, 'возвращённая покупка не даёт права на скачивание');
        // Повторная покупка после возврата — новая сделка (новый purchaseId, новая лицензия)
        const rebought = hub.buyModule({ moduleId, buyerAccountId: 'ACC-BUYER' });
        assert.ok(rebought.purchaseId && rebought.purchaseId !== bought.purchaseId, 'повторная покупка — новый purchaseId');
        assert.ok(!rebought.alreadyOwned, 'возвращённая покупка не считается «уже куплено»');
        const delivered = hub.getOwnerModuleLicenses('ACC-BUYER');
        assert.equal(delivered.length, 1, 'доставляется только новая действующая покупка');
        assert.notEqual(delivered[0].licenseId, bought.license.licenseId, 'новая лицензия');
        hub.close();
    }
    finally {
        try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
        catch { /* временный каталог может остаться при занятом WAL */ }
    }
});

test('миграция: старое inline-UNIQUE покупок заменяется частичным индексом, история возвратов сохраняется', async () => {
    const { createMarketplaceHub } = await import('../PLUGINS/marketplace/$plugin/lib/hub.js');
    const { DatabaseSync } = await import('node:sqlite');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'work-mod-migrate-'));
    try {
        const legacy = new DatabaseSync(path.join(tmp, 'marketplace.db'));
        legacy.exec(`
            CREATE TABLE purchases (
                purchase_id TEXT PRIMARY KEY,
                module_id TEXT NOT NULL,
                buyer_account_id TEXT NOT NULL,
                buyer_node_fingerprint TEXT DEFAULT '',
                author_account_id TEXT NOT NULL,
                price INTEGER NOT NULL,
                commission_amount INTEGER NOT NULL,
                author_amount INTEGER NOT NULL,
                license_json TEXT NOT NULL,
                created_at INTEGER NOT NULL,
                UNIQUE(module_id, buyer_account_id)
            );
            ALTER TABLE purchases ADD COLUMN status TEXT NOT NULL DEFAULT 'active';
            ALTER TABLE purchases ADD COLUMN refunded_at INTEGER;
            INSERT INTO purchases VALUES ('PUR-OLD', 'mod-x', 'ACC-B', '', 'ACC-A', 100, 30, 70, '{}', 1, 'refunded', 2);
        `);
        legacy.close();
        const hub = createMarketplaceHub({ dataDir: tmp, allowAutoGenerateKey: true, requireModeration: false });
        hub.close();
        const check = new DatabaseSync(path.join(tmp, 'marketplace.db'), { readOnly: true });
        const sql = String(check.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'purchases'").get()?.sql || '');
        assert.ok(!/UNIQUE\s*\(\s*module_id\s*,\s*buyer_account_id\s*\)/i.test(sql), 'inline-UNIQUE удалён миграцией');
        const idx = check.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'purchases_active_unique'").get();
        assert.ok(idx, 'частичный уникальный индекс действующих покупок создан');
        const row = check.prepare("SELECT status FROM purchases WHERE purchase_id = 'PUR-OLD'").get();
        assert.equal(row?.status, 'refunded', 'история возврата сохранена');
        check.close();
    }
    finally {
        try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
        catch { /* временный каталог может остаться при занятом WAL */ }
    }
});

test('клиентская привязка: moduleSync снимает возвращённые покупки; чужая module-подпись не блокирует базовую синхронизацию', async () => {
    const { bindOwnerTokenAndSync } = await import('../sources/modules/license/index.js');
    const { createOwnerAccessToken } = await import('../PLUGINS/licensing/$plugin/lib/crypto.js');
    const keys = makeKeys();
    const alien = makeKeys();
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'work-mod-bind-'));
    const prevCwd = process.cwd();
    try {
        process.chdir(tmp);
        const sysDir = path.join(tmp, '#system');
        fs.mkdirSync(sysDir, { recursive: true });
        // Локальные покупки: действующая и возвращённая (хаб её больше не доставляет)
        fs.writeFileSync(path.join(sysDir, moduleLicenseFileName('mod-test')), JSON.stringify({ moduleId: 'mod-test' }));
        fs.writeFileSync(path.join(sysDir, moduleLicenseFileName('refunded-mod')), JSON.stringify({ moduleId: 'refunded-mod' }));
        const tokData = createOwnerAccessToken({
            hubUrl: 'https://hub.example.test',
            accountId: 'ACC-1',
            email: 'o@example.org',
            licenseId: 'L1',
            serverName: 'Сервер',
            issuedAt: Date.now(),
        }, { privateKey: keys.privateKey, publicKey: keys.publicKey });
        const baseObj = {
            protocol: LICENSE_FILE_PROTOCOL,
            fileId: 'B1',
            kind: 'base',
            licenseId: 'L1',
            ownerAccountId: 'ACC-1',
            ownerEmail: 'o@example.org',
            issuer: 'hub.example.test',
            issuedAt: Date.now(),
            perpetual: true,
            seats: 10,
            tier: 'enterprise',
            aiAgentsEnabled: true,
            hardware: { hwid: 'PAK-BIND', nodeFingerprint: '', sku: PAK_HARDWARE_SPEC.sku },
            customer: { name: 'ODANT', inn: '', email: 'o@example.org' },
        };
        const priv = crypto.createPrivateKey({ key: Buffer.from(keys.privateKey, 'base64'), format: 'der', type: 'pkcs8' });
        baseObj.signature = crypto.sign(null, Buffer.from(canonicalLicenseFileString(baseObj), 'utf8'), priv).toString('base64');
        baseObj.issuerPublicKey = keys.publicKey;
        const goodMod = signModuleLicense({ ...MODULE_INPUT, protocol: MODULE_LICENSE_PROTOCOL_V2 }, keys.privateKey, keys.publicKey);
        const alienMod = signModuleLicense({ ...MODULE_INPUT, moduleId: 'alien-mod', protocol: MODULE_LICENSE_PROTOCOL_V2 }, alien.privateKey, alien.publicKey);
        const response = {
            ok: true,
            canonicalHubUrl: 'https://hub.example.test',
            moduleSync: true,
            licenseFiles: [baseObj, { licenseFile: goodMod }, { licenseFile: alienMod }],
        };
        const fetchImpl = async () => ({
            ok: true,
            status: 200,
            headers: { get: () => 'application/json' },
            text: async () => JSON.stringify(response),
        });
        await bindOwnerTokenAndSync({ token: tokData.token, systemDir: sysDir, trustedPublicKey: keys.publicKey, fetchImpl });
        assert.ok(fs.existsSync(path.join(sysDir, 'license-base-B1.lic.json')), 'базовая лицензия сохранена несмотря на чужую module-подпись');
        assert.ok(fs.existsSync(path.join(sysDir, moduleLicenseFileName('mod-test'))), 'действующая покупка сохранена');
        assert.equal(fs.existsSync(path.join(sysDir, moduleLicenseFileName('refunded-mod'))), false, 'возвращённая покупка снята по авторитетному списку');
        assert.equal(fs.existsSync(path.join(sysDir, moduleLicenseFileName('alien-mod'))), false, 'чужая module-подпись не сохранена');
    }
    finally {
        process.chdir(prevCwd);
        fs.rmSync(tmp, { recursive: true, force: true });
    }
});

test('billing: past_due не продлевает лицензию; ok:false renewer не считается продлением; мьютекс параллельных продлений', async () => {
    const { createBillingHub } = await import('../PLUGINS/billing/$plugin/lib/billing.js');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'work-bill-guards-'));
    try {
        const calls = [];
        const hub = createBillingHub({
            dataDir: tmp,
            licenseRenewer: async (p) => { calls.push(p); return { ok: false, reason: 'no_purchase' }; },
        });
        // Нехватка средств → past_due: renewer не вызывается, лицензия не продлевается
        const sub = await hub.subscribe({ accountId: 'ACC-POOR', moduleId: 'plugin-y', pricing: { model: 'subscription', period: 'month', unit: 'per_project', freeProjects: 0, price: 500 }, projects: 1 });
        assert.equal(sub.status, 'past_due');
        assert.equal(sub.licenseRenewed, false);
        assert.equal(calls.length, 0, 'past_due не перевыпускает лицензию');
        // Успешное списание, но renewer вернул ok:false → licenseRenewed false
        hub.creditWallet({ accountId: 'ACC-OK', amount: 500 });
        const sub2 = await hub.subscribe({ accountId: 'ACC-OK', moduleId: 'plugin-z', pricing: { model: 'subscription', period: 'month', unit: 'per_project', freeProjects: 0, price: 500 }, projects: 1 });
        assert.equal(sub2.status, 'active');
        assert.equal(sub2.licenseRenewed, false, 'ok:false renewer не считается продлением');
        assert.equal(calls.length, 1);
        // Мьютекс: параллельные runRenewals не списывают дважды
        const slowHub = createBillingHub({
            dataDir: path.join(tmp, 'mtx'),
            licenseRenewer: async () => { await new Promise(r => setTimeout(r, 60)); return { ok: true }; },
        });
        slowHub.creditWallet({ accountId: 'ACC-MTX', amount: 2000 });
        await slowHub.subscribe({ accountId: 'ACC-MTX', moduleId: 'plugin-m', authorAccountId: 'AUTH-M', pricing: { model: 'subscription', period: 'month', unit: 'per_project', freeProjects: 0, price: 500 }, projects: 1 });
        const future = Date.now() + 31 * 24 * 3600 * 1000;
        const [r1, r2] = await Promise.all([slowHub.runRenewals({ now: future }), slowHub.runRenewals({ now: future })]);
        const skipped = [r1, r2].filter(r => r.skipped === 'in_flight');
        assert.equal(skipped.length, 1, 'второй параллельный вызов пропущен мьютексом');
        const processed = [r1, r2].find(r => !r.skipped);
        assert.equal(processed.results[0].status, 'charged');
        assert.equal(slowHub.getWalletBalance('ACC-MTX'), 1000, 'списание ровно одно');
        slowHub.close();
        hub.close();
    }
    finally {
        try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
        catch { /* WAL */ }
    }
});

test('billing: доля партнёра при автопродлении уходит конкретному партнёру', async () => {
    const { createBillingHub } = await import('../PLUGINS/billing/$plugin/lib/billing.js');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'work-bill-partner-'));
    try {
        const hub = createBillingHub({ dataDir: tmp, partnerShareRate: 0.1 });
        hub.creditWallet({ accountId: 'ACC-P', amount: 1000 });
        await hub.subscribe({ accountId: 'ACC-P', moduleId: 'plugin-p', authorAccountId: 'AUTH-P', partnerAccountId: 'PART-1', pricing: { model: 'subscription', period: 'month', unit: 'per_project', freeProjects: 0, price: 500 }, projects: 1 });
        const before = hub.getWalletBalance('PART-1');
        await hub.runRenewals({ now: Date.now() + 31 * 24 * 3600 * 1000 });
        assert.ok(hub.getWalletBalance('PART-1') > before, 'партнёр получил долю при продлении');
        hub.close();
    }
    finally {
        try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
        catch { /* WAL */ }
    }
});

test('marketplace: продление не деградирует вечную лицензию; ручной выпуск не перетирает оплаченную покупку', async () => {
    const { createMarketplaceHub } = await import('../PLUGINS/marketplace/$plugin/lib/hub.js');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'work-mp-guards-'));
    try {
        const hub = createMarketplaceHub({ dataDir: tmp, allowAutoGenerateKey: true, requireModeration: false });
        const seed = await hub.seedOfficialCatalog({ modulesRootDir: path.resolve('PLUGINS'), absRepoRoot: process.cwd(), defaultPrice: 100 });
        const moduleId = seed.seeded[0].moduleId;
        hub.creditWallet({ accountId: 'ACC-BUYER', amount: 1000 });
        const bought = hub.buyModule({ moduleId, buyerAccountId: 'ACC-BUYER' });
        assert.equal(bought.license.perpetual, true, 'разовая покупка вечна');
        const renewed = await hub.renewModuleLicense({ accountId: 'ACC-BUYER', moduleId, periodEnd: Date.now() + 30 * 24 * 3600 * 1000 });
        assert.equal(renewed.ok, false);
        assert.equal(renewed.reason, 'not_subscription_license', 'вечная лицензия не деградирует продлением');
        assert.equal(hub.getOwnerModuleLicenses('ACC-BUYER')[0].perpetual, true);
        await assert.rejects(
            hub.recordManualModuleLicense({ moduleId, buyerAccountId: 'ACC-BUYER', years: 1 }),
            /оплаченная покупка/,
            'ручной выпуск не перетирает оплаченную покупку',
        );
        hub.close();
    }
    finally {
        try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
        catch { /* WAL */ }
    }
});

test('недоверенный базовый файл: код ошибки UNTRUSTED_LICENSE_FILE', () => {
    const keys = makeKeys();
    const alien = makeKeys();
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'work-lic-errcode-'));
    try {
        const baseObj = {
            protocol: LICENSE_FILE_PROTOCOL,
            fileId: 'B2',
            kind: 'base',
            licenseId: 'L2',
            perpetual: true,
            seats: 10,
            hardware: { hwid: 'PAK-X', nodeFingerprint: '', sku: PAK_HARDWARE_SPEC.sku },
            customer: { name: '', inn: '', email: '' },
        };
        const priv = crypto.createPrivateKey({ key: Buffer.from(alien.privateKey, 'base64'), format: 'der', type: 'pkcs8' });
        baseObj.signature = crypto.sign(null, Buffer.from(canonicalLicenseFileString(baseObj), 'utf8'), priv).toString('base64');
        assert.throws(
            () => saveLicenseFilesToSystem([baseObj], tmp, { trustedPublicKey: keys.publicKey }),
            (err) => err?.code === 'UNTRUSTED_LICENSE_FILE',
        );
    }
    finally {
        fs.rmSync(tmp, { recursive: true, force: true });
    }
});

test('billing: продление подписки вызывает перевыпуск лицензии (licenseRenewer)', async () => {
    const { createBillingHub } = await import('../PLUGINS/billing/$plugin/lib/billing.js');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'work-bill-renew-'));
    try {
        const calls = [];
        const hub = createBillingHub({
            dataDir: tmp,
            licenseRenewer: async (p) => { calls.push(p); return { ok: true }; },
        });
        hub.creditWallet({ accountId: 'ACC-S', amount: 1200 });
        const pricing = { model: 'subscription', period: 'month', unit: 'per_project', freeProjects: 0, price: 500 };
        const sub = await hub.subscribe({ accountId: 'ACC-S', moduleId: 'plugin-x', authorAccountId: 'AUTH', pricing, projects: 1 });
        assert.equal(sub.status, 'active');
        assert.equal(sub.licenseRenewed, true, 'оформление подписки перевыпускает лицензию');
        assert.equal(calls.length, 1);
        assert.equal(calls[0].moduleId, 'plugin-x');
        assert.ok(calls[0].periodEnd > Date.now());
        const now = Date.now();
        const renewal = await hub.runRenewals({ now: now + 31 * 24 * 3600 * 1000 });
        assert.equal(renewal.results[0].status, 'charged');
        assert.equal(renewal.results[0].licenseRenewed, true, 'автопродление перевыпускает лицензию');
        assert.equal(calls.length, 2);
        assert.ok(calls[1].periodEnd > calls[0].periodEnd, 'новый срок больше прежнего');
        hub.close();
    }
    finally {
        try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
        catch { /* WAL */ }
    }
});

test('marketplace: продление перевыпускает лицензию подписки; ручной выпуск создаёт покупку с нулевой суммой', async () => {
    const { createMarketplaceHub } = await import('../PLUGINS/marketplace/$plugin/lib/hub.js');
    const { pushModuleToMarketplace } = await import('../sources/modules/marketplace/index.js');
    const { createOwnerAccessToken } = await import('../PLUGINS/licensing/$plugin/lib/crypto.js');
    const { saveOwnerTokenBinding } = await import('../sources/modules/license/index.js');
    const http = await import('node:http');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'work-mp-renew-'));
    const hub = createMarketplaceHub({ dataDir: path.join(tmp, 'hub'), allowAutoGenerateKey: true, requireModeration: false });
    const server = http.createServer((req, res) => {
        hub.handleHttpRequest(req, res).catch(e => { res.writeHead(500); res.end(String(e?.message || e)); });
    });
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    const hubUrl = `http://127.0.0.1:${server.address().port}`;
    try {
        const hubKeys = hub.getKeys();
        const authorRoot = path.join(tmp, 'author');
        fs.mkdirSync(path.join(authorRoot, '#system'), { recursive: true });
        const authorToken = createOwnerAccessToken({ hubUrl, accountId: 'ACC-AUTHOR', email: 'author@example.org', issuedAt: Date.now() }, { privateKey: hubKeys.privateKey, publicKey: hubKeys.publicKey });
        saveOwnerTokenBinding(authorToken.token, { systemDir: path.join(authorRoot, '#system'), trustedPublicKey: hubKeys.publicKey });
        const modDir = path.join(authorRoot, 'MODULES', 'Sub', 'SubBot');
        fs.mkdirSync(path.join(modDir, '$module'), { recursive: true });
        fs.writeFileSync(path.join(modDir, '$module', 'class.js'), 'export default { label: \'SubBot\', marketplace: { forSale: true, version: \'1.0.0\' } };\n');
        fs.writeFileSync(path.join(modDir, '$module', 'readme.md'), '# SubBot\n\nПодписочный модуль для теста продления.\n');
        const push = await pushModuleToMarketplace({
            moduleDir: modDir, relPath: 'Sub/SubBot', hubUrl, rootDir: authorRoot,
            overrides: { pricing: { model: 'subscription', period: 'month', unit: 'per_project', freeProjects: 0, price: 100 } },
        });
        assert.equal(push.ok, true);
        const moduleId = push.module.moduleId;
        hub.creditWallet({ accountId: 'ACC-BUYER', amount: 1000 });
        const bought = hub.buyModule({ moduleId, buyerAccountId: 'ACC-BUYER' });
        assert.equal(bought.license.licenseType, 'subscription');
        const newEnd = Date.now() + 60 * 24 * 3600 * 1000;
        const renewed = await hub.renewModuleLicense({ accountId: 'ACC-BUYER', moduleId, periodEnd: newEnd, amount: 100 });
        assert.equal(renewed.ok, true);
        assert.equal(renewed.license.expiresAt, newEnd, 'лицензия продлена до нового срока');
        assert.equal(renewed.license.licenseType, 'subscription');
        const delivered = hub.getOwnerModuleLicenses('ACC-BUYER');
        assert.equal(delivered[0].expiresAt, newEnd, 'синхронизация доставляет продлённую лицензию');
        // Ручной выпуск администратором: другой аккаунт, нулевая сумма
        const manual = await hub.recordManualModuleLicense({ moduleId, buyerAccountId: 'ACC-MANUAL', years: 1, unit: 'per_project', maxProjects: 3 });
        assert.equal(manual.ok, true);
        assert.equal(manual.license.price, 0);
        assert.equal(manual.license.licenseType, 'manual');
        assert.equal(manual.license.maxProjects, 3);
        assert.ok(manual.license.expiresAt > Date.now());
        const manualDelivered = hub.getOwnerModuleLicenses('ACC-MANUAL');
        assert.equal(manualDelivered.length, 1, 'ручная лицензия доставляется синхронизацией');
        // Повторный ручной выпуск обновляет существующую покупку, не плодит дубли
        const manual2 = await hub.recordManualModuleLicense({ moduleId, buyerAccountId: 'ACC-MANUAL', years: 2 });
        assert.equal(manual2.alreadyOwned, true);
        assert.equal(hub.getOwnerModuleLicenses('ACC-MANUAL').length, 1);
    }
    finally {
        server.close();
        hub.close();
        try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
        catch { /* WAL */ }
    }
});

test('per_server: лицензия плагина с чужим отпечатком не действует на этом сервере', async () => {
    const { checkModuleLicenseSync, getHardwareIdentity } = await import('../sources/modules/license/index.js');
    const keys = makeKeys();
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'work-mod-perserver-'));
    const prevCwd = process.cwd();
    try {
        process.chdir(tmp);
        const sysDir = path.join(tmp, '#system');
        fs.mkdirSync(sysDir, { recursive: true });
        const hw = getHardwareIdentity();
        const freshInput = { ...MODULE_INPUT, issuedAt: Date.now(), expiresAt: Date.now() + 30 * 24 * 3600 * 1000 };
        const alienLic = signModuleLicense({ ...freshInput, unit: 'per_server', nodeFingerprint: 'CHURCH-FP', protocol: MODULE_LICENSE_PROTOCOL_V2 }, keys.privateKey, keys.publicKey);
        saveModuleLicenseFile(alienLic, { systemDir: sysDir, trustedPublicKey: keys.publicKey });
        const bad = checkModuleLicenseSync('mod-test', { systemDir: sysDir, trustedPublicKey: keys.publicKey });
        assert.equal(bad.valid, false, 'чужой отпечаток per_server отклоняется');
        assert.match(bad.reason, /другому серверу/);
        const ownLic = signModuleLicense({ ...freshInput, unit: 'per_server', nodeFingerprint: hw.nodeFingerprint, protocol: MODULE_LICENSE_PROTOCOL_V2 }, keys.privateKey, keys.publicKey);
        saveModuleLicenseFile(ownLic, { systemDir: sysDir, trustedPublicKey: keys.publicKey });
        const good = checkModuleLicenseSync('mod-test', { systemDir: sysDir, trustedPublicKey: keys.publicKey });
        assert.equal(good.valid, true, 'свой отпечаток per_server действует');
    }
    finally {
        process.chdir(prevCwd);
        fs.rmSync(tmp, { recursive: true, force: true });
    }
});

test('trial якорится к старту и истекает; без записанного старта пробного периода нет', async () => {
    const { evaluatePluginLicenseState } = await import('../sources/modules/marketplace/index.js');
    const DAY = 24 * 3600 * 1000;
    const now = Date.now();
    const pricing = { model: 'subscription', period: 'month', unit: 'per_project', freeProjects: 0, price: 100, trialDays: 14 };
    // Лицензия выдана 20 дней назад, trialUntil не записан: trial 14 дней истёк
    const lic = { issuedAt: now - 20 * DAY, maxProjects: 1 };
    const st = evaluatePluginLicenseState({ pricing, license: lic, projectsUsed: 1, now });
    assert.notEqual(st.state, 'trial', 'вечный trial исправлен');
    // Свежая лицензия: trial активен
    const fresh = evaluatePluginLicenseState({ pricing, license: { issuedAt: now - 2 * DAY, maxProjects: 1 }, projectsUsed: 1, now });
    assert.equal(fresh.state, 'trial');
    // Без лицензии и без записанного старта trial не возникает
    const noAnchor = evaluatePluginLicenseState({ pricing, license: null, projectsUsed: 1, now });
    assert.notEqual(noAnchor.state, 'trial');
    // Явный старт работает
    const explicit = evaluatePluginLicenseState({ pricing, license: null, projectsUsed: 1, now, trialStartedAt: now - 2 * DAY });
    assert.equal(explicit.state, 'trial');
});

test('license_install принимает лицензию плагина (kind:module)', async () => {
    const keys = makeKeys();
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'work-mod-install-'));
    const prevCwd = process.cwd();
    try {
        process.chdir(tmp);
        const sysDir = path.join(tmp, '#system');
        fs.mkdirSync(sysDir, { recursive: true });
        fs.writeFileSync(path.join(sysDir, 'hub-authority.json'), JSON.stringify({ publicKey: keys.publicKey }));
        const modLic = signModuleLicense({ ...MODULE_INPUT, protocol: MODULE_LICENSE_PROTOCOL_V2 }, keys.privateKey, keys.publicKey);
        await LICENSE_METHODS.license_install.fn({ certificate: modLic });
        assert.ok(fs.existsSync(path.join(sysDir, moduleLicenseFileName('mod-test'))), 'лицензия плагина установлена');
    }
    finally {
        process.chdir(prevCwd);
        fs.rmSync(tmp, { recursive: true, force: true });
    }
});
