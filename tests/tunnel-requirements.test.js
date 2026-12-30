/**
 * Приёмка требований docs/tunnel-requirements.md (пп. 3.1–3.3, 3.5):
 *  - идемпотентное решение автозапуска/автостопа (decideTunnelAutoAction) и персистентное намерение BOSS;
 *  - операторская блокировка (operatorBlocked) не перебивается активацией подписки, в т.ч. для записи,
 *    зарезервированной сразу suspended; legacy-эвристика сохранена;
 *  - rename собственной suspended-записи (без операторской блокировки) сохраняет статус;
 *  - sweep не удаляет suspended / записи без licenseExpiresAt; issueSession не задаёт срок;
 *  - tunnel и tunnel_hub исключены из дистрибутива.
 */
import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

import { isExcludedFromDistro } from '../sources/server/class/distro.js';
import { signModuleLicense } from '../sources/modules/license/index.js';
import { migrate as migrateWorkDb, closeDataDb } from '../sources/data/db.js';
import { createTunnelHub, signSessionRequest as hubSignSession } from '../PLUGINS/tunnel_hub/$plugin/lib/hub.js';
import { createTunnelAgentManager, decideTunnelAutoAction } from '../PLUGINS/tunnel/$plugin/lib/manager.js';
import { ensureServerTunnelUrl } from '../PLUGINS/licensing/$plugin/lib/tunnel-url.js';

function genEd25519() {
    const pair = crypto.generateKeyPairSync('ed25519');
    return {
        publicKey: pair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
        privateKey: pair.privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64'),
    };
}

describe('3.1 Автозапуск/автостоп: решение и персистентное намерение BOSS', () => {
    it('decideTunnelAutoAction: stop при выключенном/без лицензии/ручной остановке; start когда валидно и не запущен; none когда работает', () => {
        assert.equal(decideTunnelAutoAction({ disabled: true, licValid: true, state: 'stopped' }), 'stop');
        assert.equal(decideTunnelAutoAction({ licValid: false, state: 'running' }), 'stop');
        assert.equal(decideTunnelAutoAction({ licValid: true, manualIntent: 'stop', state: 'stopped' }), 'stop');
        assert.equal(decideTunnelAutoAction({ licValid: true, manualIntent: 'stop', state: 'running' }), 'stop');
        assert.equal(decideTunnelAutoAction({ licValid: true, state: 'stopped' }), 'start');
        assert.equal(decideTunnelAutoAction({ licValid: true, state: 'error' }), 'start');
        assert.equal(decideTunnelAutoAction({ licValid: true, state: 'running' }), 'none');
        assert.equal(decideTunnelAutoAction({ licValid: true, state: 'starting' }), 'none');
        // grace: licValid=true (буфер) → не останавливаем
        assert.equal(decideTunnelAutoAction({ licValid: true, state: 'running' }), 'none');
    });

    it('намерение BOSS переживает пересоздание менеджера (персистентно в #system/state.json)', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'work-tunnel-intent-'));
        try {
            const m1 = createTunnelAgentManager({ systemDir: dir });
            assert.equal(m1.getManualIntent(), null);
            m1.setManualIntent('stop');
            const m2 = createTunnelAgentManager({ systemDir: dir });
            assert.equal(m2.getManualIntent(), 'stop', 'ручная остановка подавляет автозапуск после перезапуска');
            m2.setManualIntent('start');
            assert.equal(createTunnelAgentManager({ systemDir: dir }).getManualIntent(), 'start');
            m2.setManualIntent(null);
            assert.equal(createTunnelAgentManager({ systemDir: dir }).getManualIntent(), null);
        }
        finally {
            try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
        }
    });
});

describe('3.2–3.3 Шлюз: операторская блокировка, rename suspended, sweep и срок issueSession', () => {
    let tmpDir = '';
    let hub = null;
    const authority = genEd25519();
    const node = genEd25519();

    beforeEach(async () => {
        tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'work-tunnel-req-'));
        hub = createTunnelHub({
            dataDir: path.join(tmpDir, 'system'),
            dbPath: path.join(tmpDir, 'work.db'),
            migrateDb: migrateWorkDb,
            authorityPublicKeys: [authority.publicKey],
            issuer: 'https://support.example.org',
            fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({}) }),
        });
        await hub.writeConfig({ tunnelBaseDomain: 'tunnel.example.org' });
    });

    afterEach(async () => {
        await closeDataDb().catch(() => {});
        if (tmpDir) { try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ } }
        tmpDir = ''; hub = null;
    });

    const reserve = (slug, serverId = 'SRV-001') => hub.reserveOrSwitchSlug({
        ownerAccountId: 'USR-OWNER1', ownerUid: 'u_ivan', serverId, requestedSlug: slug, label: slug,
    });
    const rowOf = (slug) => hub.listTunnels({}).find(r => r.slug === slug);

    it('операторская блокировка записи, зарезервированной suspended, не перебивается активацией подписки', async () => {
        await reserve('acme-rsv');
        await hub.setTunnelStatus({ slug: 'acme-rsv', status: 'suspended' }); // резерв без подписки
        await hub.setTunnelStatus({ slug: 'acme-rsv', status: 'suspended', operatorBlocked: true }); // операторский «Блок»
        assert.equal(rowOf('acme-rsv').operatorBlocked, true);

        const license = { licenseId: 'LIC-1', ownerAccountId: 'USR-OWNER1', serverName: 'Acme', network: { serverId: 'SRV-001', tunnelSlug: 'acme-rsv', tunnelStatus: 'suspended' } };
        const store = { state: { licenses: { 'LIC-1': license } }, getLicenseSummary: () => ({ baseActivated: true, addonSeats: 0, ownerAccountId: 'USR-OWNER1', serverName: 'Acme' }), _save() {} };
        const tunnelHub = {
            listTunnels: (p) => hub.listTunnels(p || {}),
            reserveOrSwitchSlug: (p) => hub.reserveOrSwitchSlug(p),
            setTunnelStatus: (p) => hub.setTunnelStatus(p),
            getPublicConfig: () => hub.getPublicConfig(),
        };
        const res = await ensureServerTunnelUrl({ tunnelHub, store, license, summary: { baseActivated: true, addonSeats: 0, ownerAccountId: 'USR-OWNER1', serverName: 'Acme' } });
        assert.equal(res.status, 'suspended', 'licensing не активирует операторски заблокированную запись');
        assert.equal(rowOf('acme-rsv').status, 'suspended');
    });

    it('без операторской блокировки активация подписки переводит suspended в active', async () => {
        await reserve('acme-free');
        await hub.setTunnelStatus({ slug: 'acme-free', status: 'suspended' });
        const license = { licenseId: 'LIC-2', ownerAccountId: 'USR-OWNER1', serverName: 'Acme', network: { serverId: 'SRV-002', tunnelSlug: 'acme-free', tunnelStatus: 'suspended' } };
        const store = { state: { licenses: { 'LIC-2': license } }, getLicenseSummary: () => ({ baseActivated: true, ownerAccountId: 'USR-OWNER1', serverName: 'Acme' }), _save() {} };
        const tunnelHub = {
            listTunnels: (p) => hub.listTunnels(p || {}),
            reserveOrSwitchSlug: (p) => hub.reserveOrSwitchSlug(p),
            setTunnelStatus: (p) => hub.setTunnelStatus(p),
            getPublicConfig: () => hub.getPublicConfig(),
        };
        const res = await ensureServerTunnelUrl({ tunnelHub, store, license, summary: { baseActivated: true, ownerAccountId: 'USR-OWNER1', serverName: 'Acme' } });
        assert.equal(res.status, 'active');
        assert.equal(rowOf('acme-free').status, 'active');
    });

    it('rename собственной suspended (без блокировки) сохраняет статус; операторски заблокированную переименовать нельзя', async () => {
        await reserve('acme-old');
        await hub.setTunnelStatus({ slug: 'acme-old', status: 'suspended' });
        const renamed = await hub.reserveOrSwitchSlug({ ownerAccountId: 'USR-OWNER1', ownerUid: 'u_ivan', serverId: 'SRV-001', requestedSlug: 'acme-new', label: 'new' });
        assert.equal(renamed.slug, 'acme-new');
        assert.equal(rowOf('acme-new').status, 'suspended', 'rename не реактивирует suspended');
        assert.equal(rowOf('acme-old'), undefined, 'прежний slug освобождён');

        await hub.setTunnelStatus({ slug: 'acme-new', status: 'suspended', operatorBlocked: true });
        await assert.rejects(
            () => hub.reserveOrSwitchSlug({ ownerAccountId: 'USR-OWNER1', ownerUid: 'u_ivan', serverId: 'SRV-001', requestedSlug: 'acme-x', label: 'x' }),
            /TUNNEL_SUSPENDED|заблокирован/,
        );
    });

    it('sweep не удаляет suspended и записи без licenseExpiresAt; срок issueSession — только backstop', async () => {
        await reserve('acme-susp');
        await hub.setTunnelStatus({ slug: 'acme-susp', status: 'suspended' });
        await reserve('acme-noterm', 'SRV-NOTERM');
        const t0 = Date.now();
        const modLicense = signModuleLicense({ moduleId: 'tunnel', ownerAccountId: 'USR-OWNER1', perpetual: false, price: 500, issuedAt: t0 - 1000, expiresAt: t0 + 3600_000 }, authority.privateKey, authority.publicKey);
        const sig = hubSignSession({ serverId: 'SRV-003', requestedSlug: 'acme-sess', timestamp: t0, privateKeyB64: node.privateKey });
        await hub.issueSession({ ownerAccountId: 'USR-OWNER1', ownerUid: 'u_ivan', serverId: 'SRV-003', nodePublicKey: node.publicKey, timestamp: t0, signature: sig, requestedSlug: 'acme-sess', moduleLicense: modLicense, now: t0 });
        assert.ok(rowOf('acme-sess').licenseExpiresAt, 'issueSession пишет срок как backstop-очистку');

        hub.sweepQuarantine(t0 + 400 * 24 * 3600 * 1000);
        assert.ok(rowOf('acme-susp'), 'suspended не удалён sweep');
        assert.ok(rowOf('acme-noterm'), 'запись без срока не удалена sweep');
        assert.equal(rowOf('acme-sess'), undefined, 'осиротевшая active-запись со сроком очищена backstop после grace+карантина');
    });
});

describe('3.5 Дистрибутив: tunnel и tunnel_hub исключены', () => {
    it('isExcludedFromDistro для обоих плагинов', () => {
        assert.equal(isExcludedFromDistro('PLUGINS/tunnel/$plugin/class.js'), true);
        assert.equal(isExcludedFromDistro('PLUGINS/tunnel_hub/$plugin/class.js'), true);
    });
});
