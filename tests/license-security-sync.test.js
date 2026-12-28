/**
 * Безопасность и целостность лицензий:
 *  - ключ подписи Хаба недоступен через RPC-шлюз (внутренний `_`-метод), но доступен sibling-плагину;
 *  - синхронизация базовых лицензий (replaceExisting) не удаляет лицензии плагинов
 *    (`license-plugin-*` и прежний префикс `license-module-*`, имя до v1.0.184).
 */
import '../sources/reactor.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import * as GATEWAY from '../sources/server/access/gateway.js';
import {
    LICENSE_FILE_PROTOCOL,
    PAK_HARDWARE_SPEC,
    canonicalLicenseFileString,
    saveLicenseFilesToSystem,
    isModuleLicenseFileName,
    moduleLicenseFileName,
} from '../sources/modules/license/index.js';

function makeKeys() {
    const pair = crypto.generateKeyPairSync('ed25519');
    return {
        publicKey: pair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
        privateKey: pair.privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64'),
    };
}

function signLicenseFileObj(fileObj, keys) {
    const priv = crypto.createPrivateKey({
        key: Buffer.from(keys.privateKey, 'base64'),
        format: 'der',
        type: 'pkcs8',
    });
    const payload = canonicalLicenseFileString(fileObj);
    const signature = crypto.sign(null, Buffer.from(payload, 'utf8'), priv).toString('base64');
    return { ...fileObj, issuerPublicKey: keys.publicKey, signature };
}

test('ключ подписи Хаба: закрыт от RPC-шлюза, доступен sibling-вызову', async () => {
    const def = (await import('../PLUGINS/licensing/$plugin/class.js')).default;
    assert.equal(def.ACCESS.licensing_hub_signing_key, undefined, 'запись licensing_hub_signing_key удалена из ACCESS');
    const item = { ...def, DATA: { ACCESS: def.ACCESS } };
    assert.equal(typeof item._licensing_hub_signing_key, 'function', 'внутренний метод доступен sibling-плагину напрямую');
    assert.equal(GATEWAY.resolveMember(item, 'licensing_hub_signing_key'), null, 'прежнее имя недоступно через шлюз');
    assert.equal(GATEWAY.resolveMember(item, '_licensing_hub_signing_key'), null, 'внутренний `_`-метод недоступен через шлюз');
});

test('синхронизация базовых лицензий не удаляет лицензии плагинов', () => {
    const keys = makeKeys();
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'work-lic-sync-'));
    try {
        const pluginFile = path.join(tmp, moduleLicenseFileName('mod-1'));
        const oldPrefixFile = path.join(tmp, 'license-module-old.lic.json');
        const staleBase = path.join(tmp, 'license-base-STALE.lic.json');
        fs.writeFileSync(pluginFile, JSON.stringify({ moduleId: 'mod-1' }));
        fs.writeFileSync(oldPrefixFile, JSON.stringify({ moduleId: 'old' }));
        fs.writeFileSync(staleBase, JSON.stringify({ fileId: 'STALE', kind: 'base' }));
        const base = signLicenseFileObj({
            protocol: LICENSE_FILE_PROTOCOL,
            fileId: 'F1',
            kind: 'base',
            licenseId: 'WORK-PAK-TEST',
            ownerAccountId: 'acc-1',
            ownerEmail: 'boss@example.org',
            issuer: 'license.odant.org',
            issuedAt: Date.now(),
            perpetual: true,
            seats: 10,
            tier: 'enterprise',
            aiAgentsEnabled: true,
            hardware: { hwid: 'PAK-TEST', nodeFingerprint: '', sku: PAK_HARDWARE_SPEC.sku },
            customer: { name: 'ODANT', inn: '', email: 'boss@example.org' },
        }, keys);
        const saved = saveLicenseFilesToSystem([base], tmp, { trustedPublicKey: keys.publicKey, replaceExisting: true });
        assert.equal(saved.length, 1, 'базовый файл сохранён');
        assert.ok(fs.existsSync(pluginFile), 'лицензия плагина license-plugin-* сохраняется при синхронизации');
        assert.ok(fs.existsSync(oldPrefixFile), 'файл прежнего префикса license-module-* сохраняется при синхронизации');
        assert.equal(fs.existsSync(staleBase), false, 'устаревший базовый файл заменяется');
        assert.ok(fs.existsSync(path.join(tmp, 'license-base-F1.lic.json')), 'новый базовый файл на месте');
    }
    finally {
        fs.rmSync(tmp, { recursive: true, force: true });
    }
});

test('isModuleLicenseFileName различает префиксы лицензий плагинов и базовых', () => {
    assert.ok(isModuleLicenseFileName('license-plugin-a.lic.json'));
    assert.ok(isModuleLicenseFileName('license-module-a.lic.json'));
    assert.equal(isModuleLicenseFileName('license-base-a.lic.json'), false);
    assert.equal(isModuleLicenseFileName('license-addon-a.lic.json'), false);
    assert.equal(isModuleLicenseFileName('license-plugin-a.json'), false);
    assert.equal(isModuleLicenseFileName(''), false);
});

test('отвязка токена удаляет базовые лицензии, но сохраняет покупки плагинов', async () => {
    const { unbindOwnerToken } = await import('../sources/modules/license/index.js');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'work-lic-unbind-'));
    const prevCwd = process.cwd();
    try {
        process.chdir(tmp);
        const sysDir = path.join(tmp, '#system');
        fs.mkdirSync(sysDir, { recursive: true });
        fs.writeFileSync(path.join(sysDir, 'owner-token.json'), JSON.stringify({ token: 'owk1.x.y', hubUrl: 'https://license.odant.org' }));
        fs.writeFileSync(path.join(sysDir, 'license.json'), JSON.stringify({ licenseId: 'L1' }));
        fs.writeFileSync(path.join(sysDir, 'license-base-L1.lic.json'), JSON.stringify({ fileId: 'B1', kind: 'base' }));
        fs.writeFileSync(path.join(sysDir, 'license-addon-S1.lic.json'), JSON.stringify({ fileId: 'S1', kind: 'addon' }));
        fs.writeFileSync(path.join(sysDir, 'license-plugin-mod.lic.json'), JSON.stringify({ moduleId: 'mod' }));
        fs.writeFileSync(path.join(sysDir, 'license-module-old.lic.json'), JSON.stringify({ moduleId: 'old' }));
        unbindOwnerToken({ systemDir: sysDir });
        assert.equal(fs.existsSync(path.join(sysDir, 'owner-token.json')), false, 'привязка удалена');
        assert.equal(fs.existsSync(path.join(sysDir, 'license.json')), false, 'сертификат удалён');
        assert.equal(fs.existsSync(path.join(sysDir, 'license-base-L1.lic.json')), false, 'базовый файл удалён');
        assert.equal(fs.existsSync(path.join(sysDir, 'license-addon-S1.lic.json')), false, 'addon файл удалён');
        assert.ok(fs.existsSync(path.join(sysDir, 'license-plugin-mod.lic.json')), 'покупка плагина сохранена');
        assert.ok(fs.existsSync(path.join(sysDir, 'license-module-old.lic.json')), 'прежний префикс плагин-лицензий сохранён');
    }
    finally {
        process.chdir(prevCwd);
        fs.rmSync(tmp, { recursive: true, force: true });
    }
});
