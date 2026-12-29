/**
 * Публичный URL сервера через «Шлюз туннелей WORK» (tunnel_hub) и благо подписки:
 * - slug из имени сервера (транслит + суффикс), резерв без подписки (suspended), active при подписке;
 * - операторская блокировка не перебивается; при истечении подписки — снова suspended, slug сохраняется;
 * - лицензия плагина tunnel доставляется в синке только при активной подписке;
 * - hostname/os сервера сохраняются из payload синка.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function makeFakeTunnelHub(base = 'work.odant.org') {
    const rows = [];
    const hub = {
        rows,
        getPublicConfig: () => ({ tunnelBaseDomain: base }),
        listTunnels: ({ ownerAccountId } = {}) => rows
            .filter(r => !ownerAccountId || r.ownerAccountId === ownerAccountId)
            .map(r => ({ ...r, publicUrl: `https://${r.slug}.${base}` })),
        reserveOrSwitchSlug: async ({ ownerAccountId, serverId, requestedSlug, label }) => {
            const existing = rows.find(r => r.slug === requestedSlug);
            if (existing && existing.ownerAccountId !== ownerAccountId) {
                const e = new Error('taken');
                e.code = 'SLUG_TAKEN';
                throw e;
            }
            if (existing && existing.status === 'suspended') {
                const e = new Error('suspended');
                e.code = 'TUNNEL_SUSPENDED';
                throw e;
            }
            const row = existing || { slug: requestedSlug, ownerAccountId, serverId, label: label || requestedSlug, status: 'active' };
            Object.assign(row, { serverId, label: label || row.label, status: 'active' });
            if (!existing)
                rows.push(row);
            return { ...row };
        },
        setTunnelStatus: async ({ slug, status }) => {
            const row = rows.find(r => r.slug === slug);
            if (!row) {
                const e = new Error('not found');
                e.statusCode = 404;
                throw e;
            }
            row.status = status;
            return { ok: true, tunnel: { ...row } };
        },
    };
    return hub;
}

test('tunnel-url: slug из имени сервера — транслит + суффикс, допустимый шлюзом', async () => {
    const { buildServerSlug, isSubscriptionActive } = await import('../PLUGINS/licensing/$plugin/lib/tunnel-url.js');
    const slug = buildServerSlug('Офис Москва', 'WORK-PAK-524FBA09');
    assert.match(slug, /^[a-z0-9](?:[a-z0-9-]{1,30}[a-z0-9])$/, 'slug соответствует SLUG_RE шлюза');
    assert.ok(slug.startsWith('ofis-moskva-'), 'транслит имени сервера');
    assert.equal(buildServerSlug('Офис Москва', 'WORK-PAK-524FBA09'), slug, 'slug детерминирован для сервера');
    assert.notEqual(buildServerSlug('Офис Москва', 'WORK-PAK-00000001'), slug, 'разные серверы — разные суффиксы');
    assert.equal(isSubscriptionActive({ revoked: false, baseActivated: false, addonSeats: 0 }), false);
    assert.equal(isSubscriptionActive({ revoked: false, baseActivated: true, addonSeats: 0 }), true);
    assert.equal(isSubscriptionActive({ revoked: false, baseActivated: false, addonSeats: 2 }), true);
    assert.equal(isSubscriptionActive({ revoked: true, baseActivated: true, addonSeats: 2 }), false);
});

test('tunnel-url: резерв без подписки (suspended), active при подписке, операторская блокировка и истечение', async () => {
    const { LicenseStore } = await import('../PLUGINS/licensing/$plugin/lib/store.js');
    const { ensureServerTunnelUrl } = await import('../PLUGINS/licensing/$plugin/lib/tunnel-url.js');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'work-tunnel-url-'));
    const store = new LicenseStore({ dataDir: path.join(tmp, 'hub'), dbPath: path.join(tmp, 'work.db'), publicOrigin: 'https://license.odant.org' });
    try {
        store.registerOrLoginUser({ email: 'owner@example.com', companyName: 'ООО Владелец' });
        const created = store.createUserServer('owner@example.com', { serverName: 'Офис Москва', hwid: 'PAK-AAAA-0001' });
        const licenseId = created.server.licenseId;
        const tunnelHub = makeFakeTunnelHub();
        const lic = () => store.state.licenses[licenseId];

        // 1. Без подписки: URL резервируется (suspended), проброса нет.
        const r1 = await ensureServerTunnelUrl({ tunnelHub, store, license: lic(), summary: store.getLicenseSummary(licenseId) });
        assert.equal(r1.status, 'suspended');
        assert.match(r1.publicUrl, /^https:\/\/[a-z0-9-]+\.work\.odant\.org$/);
        assert.equal(tunnelHub.rows.length, 1);
        assert.equal(tunnelHub.rows[0].status, 'suspended');
        assert.equal(tunnelHub.rows[0].slug, r1.slug);

        // 2. Активация базы: тот же slug становится active.
        store.adminManageServer({ licenseId, baseActivated: true });
        const r2 = await ensureServerTunnelUrl({ tunnelHub, store, license: lic(), summary: store.getLicenseSummary(licenseId) });
        assert.equal(r2.slug, r1.slug, 'slug сохраняется за сервером');
        assert.equal(r2.status, 'active');
        assert.equal(tunnelHub.rows[0].status, 'active');
        assert.equal(tunnelHub.rows.length, 1, 'вторая запись не создаётся');

        // 3. Оператор заблокировал (suspended при нашем ранее применённом active) — не перебиваем.
        tunnelHub.rows[0].status = 'suspended';
        const r3 = await ensureServerTunnelUrl({ tunnelHub, store, license: lic(), summary: store.getLicenseSummary(licenseId) });
        assert.equal(tunnelHub.rows[0].status, 'suspended', 'операторская блокировка сохранена');
        assert.equal(r3.status, 'suspended');

        // 4. Истечение подписки: active → suspended, slug сохраняется.
        tunnelHub.rows[0].status = 'active';
        store.adminManageServer({ licenseId, baseActivated: false });
        const r4 = await ensureServerTunnelUrl({ tunnelHub, store, license: lic(), summary: store.getLicenseSummary(licenseId) });
        assert.equal(r4.slug, r1.slug, 'slug не меняется при истечении подписки');
        assert.equal(r4.status, 'suspended');
        assert.equal(tunnelHub.rows[0].status, 'suspended');
    }
    finally {
        try { store.close(); } catch { /* ignore */ }
        try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); } catch { /* WAL */ }
    }
});

test('syncByOwnerToken: hostname/os сервера, лицензия tunnel только при подписке, хук URL', async () => {
    const { LicenseStore } = await import('../PLUGINS/licensing/$plugin/lib/store.js');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'work-tunnel-sync-'));
    const syncCalls = [];
    const store = new LicenseStore({
        dataDir: path.join(tmp, 'hub'),
        dbPath: path.join(tmp, 'work.db'),
        publicOrigin: 'https://license.odant.org',
        moduleLicenseProvider: async () => [
            { moduleId: 'tunnel', signature: 'sig-tunnel', nodeFingerprint: '' },
            { moduleId: 'other', signature: 'sig-other', nodeFingerprint: '' },
        ],
        serverSyncProvider: async (payload) => { syncCalls.push(payload.summary.licenseId); },
    });
    try {
        store.registerOrLoginUser({ email: 'sync@example.com', companyName: 'ООО Синк' });
        const created = store.createUserServer('sync@example.com', { serverName: 'Сервер', hwid: 'PAK-BBBB-0002' });
        const licenseId = created.server.licenseId;
        const token = created.server.hubToken;

        const members = (res) => (res.licenseFiles || []).map(f => f.fileName);
        // Подписка не активна: tunnel не доставляется, прочие модули — да.
        const s1 = await store.syncByOwnerToken({ token, hwid: 'PAK-BBBB-0002', serverName: 'OFFICE-PC', hostname: 'OFFICE-PC', os: 'win32', serverId: '' });
        assert.equal(s1.ok, true);
        assert.ok(!members(s1).includes('license-plugin-tunnel.lic.json'), 'tunnel не доставляется без подписки');
        assert.ok(members(s1).includes('license-plugin-other.lic.json'), 'прочие модульные лицензии доставляются');
        const sum = store.getLicenseSummary(licenseId);
        assert.equal(sum.serverName, 'OFFICE-PC', 'имя сервера — имя устройства из синка');
        assert.equal(sum.hostname, 'OFFICE-PC');
        assert.equal(sum.os, 'win32');
        assert.ok(syncCalls.includes(licenseId), 'хук синка (URL через шлюз) вызван');

        // Подписка активна: tunnel доставляется.
        store.adminManageServer({ licenseId, baseActivated: true });
        const s2 = await store.syncByOwnerToken({ token, hwid: 'PAK-BBBB-0002', serverName: 'OFFICE-PC', hostname: 'OFFICE-PC', os: 'win32' });
        assert.ok(members(s2).includes('license-plugin-tunnel.lic.json'), 'tunnel доставляется при активной подписке');
    }
    finally {
        try { store.close(); } catch { /* ignore */ }
        try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); } catch { /* WAL */ }
    }
});
