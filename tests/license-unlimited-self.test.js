/**
 * Безлимитная Ed25519-лицензия сервера Хаба (unlimited): подпись, каноническая строка,
 * доверие локальному ключу `#system/hub-authority.json`, чтение и расчёт мест.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {
    LICENSE_PROTOCOL,
    PAK_HARDWARE_SPEC,
    canonicalLicenseString,
    signLicenseCertificate,
    verifyLicenseCertificate,
    saveLocalLicense,
    loadLocalLicense,
    evaluateLicenseState,
    resolveTrustedAuthorityKeys,
} from '../sources/modules/license/index.js';

function makeKeys() {
    const pair = crypto.generateKeyPairSync('ed25519');
    return {
        publicKey: pair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
        privateKey: pair.privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64'),
    };
}

test('unlimited: каноническая строка и подпись', () => {
    const keys = makeKeys();
    const base = {
        protocol: LICENSE_PROTOCOL,
        licenseId: 'WORK-PAK-HUB-SELF',
        issuedAt: 1700000000000,
        issuer: 'work.odant.org',
        customer: { name: 'WORK HUB', inn: '', email: 'boss@example.org' },
        hardware: { hwid: 'PAK-TEST', nodeFingerprint: 'AAAA-BBBB', sku: PAK_HARDWARE_SPEC.sku },
        baseSeats: 0,
        unlimited: true,
        perpetualBase: true,
        addonSubscriptions: [],
    };
    assert.match(canonicalLicenseString(base), /"unlimited":true/);
    const finite = { ...base, unlimited: false };
    assert.ok(!canonicalLicenseString(finite).includes('unlimited'), 'обычная лицензия не меняет каноническую строку');
    const signed = signLicenseCertificate(base, keys.privateKey, keys.publicKey);
    assert.equal(verifyLicenseCertificate(signed, keys.publicKey), true);
    assert.equal(verifyLicenseCertificate({ ...signed, unlimited: false }, keys.publicKey), false, 'подмена unlimited ломает подпись');
});

test('unlimited: loadLocalLicense и evaluateLicenseState дают безлимит и снимают лимит мест', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'work-self-license-'));
    const prev = process.cwd();
    try {
        process.chdir(tmp);
        const keys = makeKeys();
        const sysDir = path.join(tmp, '#system');
        fs.mkdirSync(sysDir, { recursive: true });
        fs.writeFileSync(path.join(sysDir, 'hub-authority.json'), JSON.stringify({ publicKey: keys.publicKey }), 'utf-8');
        assert.ok(resolveTrustedAuthorityKeys().includes(keys.publicKey), 'ядро доверяет локальному ключу Хаба');
        const lic = {
            protocol: LICENSE_PROTOCOL,
            licenseId: 'WORK-PAK-HUB-SELF',
            issuedAt: Date.now(),
            issuer: 'work.odant.org',
            customer: { name: 'WORK HUB', inn: '', email: '' },
            hardware: { hwid: 'PAK-TEST-HWID', nodeFingerprint: 'AAAA-BBBB', sku: PAK_HARDWARE_SPEC.sku },
            baseSeats: 0,
            unlimited: true,
            baseActivated: true,
            perpetualBase: true,
            addonSubscriptions: [],
            support: { tier: 'enterprise', includedUntil: Date.now() + 365 * 24 * 3600_000, ticketsUsed: 0, bindCode: '' },
            hubUrl: 'https://license.odant.org',
        };
        const signed = signLicenseCertificate(lic, keys.privateKey, keys.publicKey);
        saveLocalLicense(signed, path.join(sysDir, 'license.json'));
        const loaded = loadLocalLicense();
        assert.equal(loaded.unlimited, true);
        assert.equal(loaded.signatureValid, true);
        const state = evaluateLicenseState(loaded);
        assert.equal(state.baseLicensed, true);
        assert.equal(state.unlimited, true);
        assert.equal(state.totalSeats, Number.MAX_SAFE_INTEGER);
    }
    finally {
        process.chdir(prev);
        fs.rmSync(tmp, { recursive: true, force: true });
    }
});
