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
    saveLicenseFilesToSystem,
    canonicalLicenseFileString,
    LICENSE_FILE_PROTOCOL,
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
