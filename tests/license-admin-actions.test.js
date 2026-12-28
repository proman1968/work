/**
 * Административные действия контура лицензирования (этап 1 портала):
 *  - явная активация базы (новая лицензия без baseActivated неактивна);
 *  - отзыв лицензии: подпись в сертификате, отказ синхронизации/авторизации, пустые файлы;
 *  - отзыв и перевыпуск токена привязки;
 *  - сторно оплаченного заказа (откат базы/подписок, идемпотентность);
 *  - зеркальность канонических строк клиента и хаба для флага отзыва.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { LicenseStore, mergeStoreStates } from '../PLUGINS/licensing/$plugin/lib/store.js';
import { verifyCertificate, canonicalLicenseString as serverCanonical } from '../PLUGINS/licensing/$plugin/lib/crypto.js';
import { canonicalLicenseString as clientCanonical, evaluateLicenseState, saveLocalLicense, loadLocalLicense, LICENSE_METHODS } from '../sources/modules/license/index.js';

const ROOT = process.cwd();

function mkStore() {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'work-lic-admin-'));
    const store = new LicenseStore({ dataDir: tmpDir, autoRecover: false });
    return { store, tmpDir };
}

test('явная активация: новая лицензия без baseActivated неактивна, ручной выпуск с активацией и безлимитом работает', () => {
    const { store, tmpDir } = mkStore();
    try {
        const draft = store.issueOrUpdateLicense({ serverName: 'Черновик', ownerEmail: 'boss@example.org' });
        assert.equal(draft.baseActivated, false, 'без явного решения база не активируется');
        assert.equal(draft.licenseFiles.find(f => f.kind === 'base'), undefined, 'неактивная база не получает файл');

        const manual = store.issueOrUpdateLicense({
            serverName: 'Портал',
            ownerEmail: 'boss@example.org',
            baseActivated: true,
            unlimited: true,
            includedSupportTier: 'enterprise',
            customer: { name: 'ODANT', email: 'boss@example.org' },
        });
        assert.equal(manual.baseActivated, true);
        assert.equal(manual.certificate.unlimited, true);
        assert.ok(manual.licenseFiles.find(f => f.kind === 'base'), 'активированная база получает файл');

        // Дополнение подписки к несуществующей лицензии не активирует базу молча
        const addonOnly = store.grantAddonSubscription('WORK-PAK-ADDON-ONLY', { tier: 'business', seats: 2, years: 1 });
        assert.equal(addonOnly.baseActivated, false);
        assert.equal(addonOnly.addonSeats, 2);
    }
    finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test('канонические строки клиента и хаба зеркальны для отзыва; подмена отзыва ломает подпись', () => {
    const { store, tmpDir } = mkStore();
    try {
        const issued = store.issueOrUpdateLicense({ serverName: 'S', ownerEmail: 'o@example.org', baseActivated: true });
        store.revokeLicense(issued.licenseId, { reason: 'тест' });
        const lic = store.state.licenses[issued.licenseId];
        assert.equal(clientCanonical(lic), serverCanonical(lic), 'клиент и хаб подписывают одинаковую строку');
        assert.match(clientCanonical(lic), /"revoked":true/);
        assert.equal(verifyCertificate(lic, store.authorityKeys.publicKey), true);
        assert.equal(verifyCertificate({ ...lic, revoked: false }, store.authorityKeys.publicKey), false, 'снятие отзыва ломает подпись');
        // Старые сертификаты без отзыва не меняют каноническую строку
        const plain = store.issueOrUpdateLicense({ serverName: 'P', ownerEmail: 'p@example.org' });
        assert.ok(!clientCanonical(plain.certificate).includes('revoked'));
    }
    finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test('отзыв лицензии: синхронизация и авторизация запрещены, файлы не выдаются, управление заблокировано', async () => {
    const { store, tmpDir } = mkStore();
    try {
        store.registerOrLoginUser({ email: 'owner@example.com', companyName: 'ООО Тест' });
        const ens = store.ensureUserServerByHwid('owner@example.com', { hwid: 'PAK-AAAA-BBBB', serverName: 'Офис' });
        const licenseId = ens.server.licenseId;
        const token = ens.server.hubToken;
        store.adminManageServer({ licenseId, baseActivated: true });
        assert.equal((await store.syncByOwnerToken({ token, hwid: 'PAK-AAAA-BBBB' })).ok, true);

        const revoked = store.revokeLicense(licenseId, { reason: 'нарушение оферты' });
        assert.equal(revoked.ok, true);
        assert.equal(revoked.license.revoked, true);
        assert.deepEqual(revoked.license.licenseFiles, [], 'отозванная лицензия не получает файлов');
        assert.equal(revoked.license.baseActivated, false);
        assert.equal(revoked.license.totalSeats, 1);

        // Отзыв доводится до клиента: синхронизация возвращает подписанный отзыв и пустые файлы
        const syncRevoked = await store.syncByOwnerToken({ token, hwid: 'PAK-AAAA-BBBB' });
        assert.equal(syncRevoked.ok, true);
        assert.equal(syncRevoked.revoked, true);
        assert.deepEqual(syncRevoked.licenseFiles, [], 'отозванная лицензия не получает файлов');
        assert.equal(syncRevoked.certificate.revoked, true);
        assert.equal(syncRevoked.baseActivated, false);
        // Сырая запись и сводка согласованы: база деактивирована
        assert.equal(store.state.licenses[licenseId].baseActivated, false);
        // Перевыпуск токена отозванной лицензии запрещён (единая точка для ЛК и админки)
        assert.throws(() => store.generateUserHubToken('owner@example.com', { licenseId }),
            (err) => err?.statusCode === 409);
        // Авторизация по паре licenseId+HWID отказывает 403
        assert.throws(() => store.authorizeConnectedClient({ licenseId, hwid: 'PAK-AAAA-BBBB' }),
            (err) => err?.statusCode === 403);
        // Повторный отзыв идемпотентен
        assert.equal(store.revokeLicense(licenseId).alreadyRevoked, true);
        // Выпуск и управление по отозванной лицензии запрещены
        assert.throws(() => store.issueOrUpdateLicense({ licenseId, hwid: 'PAK-AAAA-BBBB' }),
            (err) => err?.statusCode === 409);
        assert.throws(() => store.adminManageServer({ licenseId, baseActivated: true }));
    }
    finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test('отзыв токена без отзыва лицензии: старый токен не работает, перевыпуск восстанавливает синхронизацию', async () => {
    const { store, tmpDir } = mkStore();
    try {
        store.registerOrLoginUser({ email: 'owner@example.com' });
        const ens = store.ensureUserServerByHwid('owner@example.com', { hwid: 'PAK-CCCC-DDDD', serverName: 'Офис' });
        const licenseId = ens.server.licenseId;
        const oldToken = ens.server.hubToken;
        store.adminManageServer({ licenseId, baseActivated: true });

        store.revokeHubToken(licenseId);
        await assert.rejects(store.syncByOwnerToken({ token: oldToken, hwid: 'PAK-CCCC-DDDD' }),
            (err) => err?.statusCode === 401);
        assert.equal(store.getLicenseSummary(licenseId).revoked, false, 'лицензия не отозвана');

        const rotated = store.generateUserHubToken('owner@example.com', { licenseId });
        assert.ok(rotated.token.startsWith('owk1.'));
        assert.notEqual(rotated.token, oldToken);
        assert.equal((await store.syncByOwnerToken({ token: rotated.token, hwid: 'PAK-CCCC-DDDD' })).ok, true);
    }
    finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test('сторно оплаченного заказа: откат базы и подписок, идемпотентность, только для paid', () => {
    const { store, tmpDir } = mkStore();
    try {
        const reg = store.registerOrLoginUser({ email: 'buyer@example.com', companyName: 'ООО Покупатель' });
        const created = store.createOrder({
            licenseId: reg.licenseId,
            includeBaseLicenseOnly: true,
            tier: 'enterprise',
            addonSeats: 5,
            years: 1,
            customer: { name: 'ООО Покупатель', email: 'buyer@example.com' },
            ownerAccountId: reg.user?.userId || '',
        });
        const orderId = created.order?.orderId || created.orderId;
        assert.ok(orderId);
        assert.throws(() => store.reversePaidOrder(orderId), /только для оплаченных/);

        store.completePaidOrder(orderId, { paymentId: 'pay-1' });
        const paid = store.getLicenseSummary(reg.licenseId);
        assert.equal(paid.baseActivated, true);
        assert.equal(paid.addonSeats, 5);

        const storno = store.reversePaidOrder(orderId, { reason: 'возврат по заявлению' });
        assert.equal(storno.ok, true);
        assert.equal(storno.order.status, 'refunded');
        assert.ok(storno.order.refundedAt);
        assert.equal(storno.license.baseActivated, false, 'база деактивирована сторно');
        assert.equal(storno.license.addonSeats, 0, 'подписки заказа отозваны');
        assert.equal(storno.license.licenseFiles.find(f => f.kind === 'base'), undefined);

        const again = store.reversePaidOrder(orderId);
        assert.equal(again.alreadyProcessed, true, 'сторно идемпотентно');
        assert.equal(store.state.orders[orderId].status, 'refunded');
    }
    finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test('RPC админки объявлены в плагине и закрыты уровнем admin', () => {
    const src = fs.readFileSync(path.join(ROOT, 'PLUGINS/licensing/$plugin/class.js'), 'utf-8');
    for (const rpc of ['support_rotate_token', 'support_revoke_license', 'support_revoke_token', 'support_reverse_order', 'support_issue_license']) {
        assert.ok(src.includes(`async ${rpc}(`), `RPC ${rpc} объявлен`);
        assert.ok(src.includes(`${rpc}: 'admin'`), `RPC ${rpc} в ACCESS на уровне admin`);
    }
});

test('повторная оплата после сторно не реактивирует заказ; отмена сторнированного недоступна', () => {
    const { store, tmpDir } = mkStore();
    try {
        const reg = store.registerOrLoginUser({ email: 'rebuy@example.com' });
        const created = store.createOrder({
            licenseId: reg.licenseId,
            includeBaseLicenseOnly: true,
            tier: 'enterprise',
            addonSeats: 5,
            years: 1,
            customer: { email: 'rebuy@example.com' },
        });
        const orderId = created.order?.orderId || created.orderId;
        store.completePaidOrder(orderId, { paymentId: 'pay-1' });
        store.reversePaidOrder(orderId, { reason: 'возврат' });
        // Повторный webhook / return-url / подтверждение счёта
        const again = store.completePaidOrder(orderId, { paymentId: 'pay-2' });
        assert.equal(again.alreadyProcessed, true);
        assert.equal(again.refunded, true);
        const lic = store.getLicenseSummary(reg.licenseId);
        assert.equal(lic.baseActivated, false, 'база не реактивирована повторной оплатой');
        assert.equal(lic.addonSeats, 0, 'подписки не восстановлены повторной оплатой');
        assert.equal(store.state.orders[orderId].status, 'refunded');
        assert.throws(() => store.cancelOrder(orderId), /сторнирован/);
    }
    finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test('сторно пополнения кошелька запрещено до биллинга; удаление сервера не затирает сторно', () => {
    const { store, tmpDir } = mkStore();
    try {
        store.state.orders['ORD-TOPUP'] = { orderId: 'ORD-TOPUP', kind: 'wallet_topup', status: 'paid', amountRub: 500, licenseId: '', createdAt: Date.now() };
        assert.throws(() => store.reversePaidOrder('ORD-TOPUP'), /биллинге/);

        const reg = store.registerOrLoginUser({ email: 'del@example.com' });
        const created = store.createOrder({ licenseId: reg.licenseId, tier: 'business', addonSeats: 1, years: 1, customer: { email: 'del@example.com' } });
        const orderId = created.order?.orderId || created.orderId;
        store.completePaidOrder(orderId);
        store.reversePaidOrder(orderId);
        store.deleteUserServer('del@example.com', { licenseId: reg.licenseId });
        assert.equal(store.state.orders[orderId].status, 'refunded', 'сторно-история сохранена после удаления сервера');
    }
    finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test('клиентский оценщик: отозванный сертификат переводит сервер в «Солопренер»', () => {
    const { store, tmpDir } = mkStore();
    const prevCwd = process.cwd();
    try {
        process.chdir(tmpDir);
        const issued = store.issueOrUpdateLicense({ serverName: 'S', ownerEmail: 'o@example.org', baseActivated: true, baseSeats: 10 });
        store.grantAddonSubscription(issued.licenseId, { tier: 'business', seats: 3, years: 1 });
        store.revokeLicense(issued.licenseId);
        const cert = store.state.licenses[issued.licenseId];
        const state = evaluateLicenseState(cert, Date.now(), { trustedPublicKey: store.authorityKeys.publicKey });
        assert.equal(state.revoked, true);
        assert.equal(state.baseLicensed, false);
        assert.equal(state.solopreneurMode, true);
        assert.equal(state.totalSeats, 1, 'остаётся 1 сессия владельца');
        assert.equal(state.addonSeats, 0, 'доп. места отозванной лицензии не считаются');
    }
    finally {
        process.chdir(prevCwd);
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test('отзыв безлимитной лицензии: 1 сессия в немедленном и персистентном путях', () => {
    const { store, tmpDir } = mkStore();
    const prevCwd = process.cwd();
    try {
        process.chdir(tmpDir);
        const issued = store.issueOrUpdateLicense({ serverName: 'U', ownerEmail: 'u@example.org', baseActivated: true, unlimited: true });
        store.revokeLicense(issued.licenseId);
        const cert = store.state.licenses[issued.licenseId];
        assert.equal(cert.unlimited, true, 'факт безлимита сохранён в истории записи');
        const immediate = evaluateLicenseState(cert, Date.now(), { trustedPublicKey: store.authorityKeys.publicKey });
        assert.equal(immediate.solopreneurMode, true);
        assert.equal(immediate.unlimited, false, 'безлимит не обходит отзыв');
        assert.equal(immediate.totalSeats, 1);
        const sysDir = path.join(tmpDir, '#system');
        saveLocalLicense(cert, path.join(sysDir, 'license.json'));
        const loaded = loadLocalLicense(path.join(sysDir, 'license.json'), { systemDir: sysDir, trustedPublicKey: store.authorityKeys.publicKey });
        const persistent = evaluateLicenseState(loaded, Date.now(), { trustedPublicKey: store.authorityKeys.publicKey });
        assert.equal(persistent.solopreneurMode, true);
        assert.equal(persistent.unlimited, false);
        assert.equal(persistent.totalSeats, 1);
    }
    finally {
        process.chdir(prevCwd);
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test('mergeStoreStates: отзыв монотонен, refunded терминален, отозванная лицензия не вычищается как дубль', () => {
    const active = {
        licenses: { L1: { licenseId: 'L1', serverName: 'Сервер WORK #1', baseActivated: true, unlimited: true, updatedAt: 100, addonSubscriptions: [{ id: 'S1', status: 'revoked', seats: 2 }] } },
        orders: { O1: { orderId: 'O1', status: 'paid', paidAt: 100 } },
        users: {},
    };
    const revoked = {
        licenses: { L1: { licenseId: 'L1', serverName: 'Сервер WORK #1', baseActivated: false, revoked: true, revokedAt: 200, updatedAt: 200, addonSubscriptions: [{ id: 'S1', status: 'active', seats: 2 }] } },
        orders: { O1: { orderId: 'O1', status: 'refunded', refundedAt: 200 } },
        users: {},
    };
    for (const [a, b] of [[active, revoked], [revoked, active]]) {
        const merged = mergeStoreStates(a, b);
        assert.equal(merged.licenses.L1.revoked, true, 'отзыв монотонен при слиянии');
        assert.equal(merged.licenses.L1.baseActivated, false, 'активация не воскрешается слиянием');
        assert.equal(merged.licenses.L1.addonSubscriptions[0].status, 'revoked', 'отзыв подписки монотонен');
        assert.equal(merged.orders.O1.status, 'refunded', 'сторно терминально при слиянии');
    }
    const users = { 'u@x.com': { email: 'u@x.com', userId: 'U1', licenseId: 'L-KEEP' } };
    const lics = {
        'L-KEEP': { licenseId: 'L-KEEP', serverName: 'Рабочий', ownerAccountId: 'U1', baseActivated: true, updatedAt: 100 },
        'L-REV': { licenseId: 'L-REV', serverName: 'Сервер WORK #1', ownerAccountId: 'U1', baseActivated: false, revoked: true, revokedAt: 150, updatedAt: 150 },
    };
    const merged3 = mergeStoreStates({ licenses: lics, orders: {}, users }, { licenses: {}, orders: {}, users: {} });
    assert.ok(merged3.licenses['L-REV'], 'отозванная лицензия не удаляется как пустой дубль');
});

test('ЛК: отозванный сервер без токена; повторный вход не перевыпускает токен отозванной лицензии', () => {
    const { store, tmpDir } = mkStore();
    try {
        const reg = store.registerOrLoginUser({ email: 'lk@example.com' });
        const licenseId = reg.licenseId;
        store.revokeLicense(licenseId);
        const servers = store.listUserServers('lk@example.com');
        const srv = servers.find(s => s.licenseId === licenseId);
        assert.equal(srv.revoked, true);
        assert.equal(srv.hubToken, '', 'токен отозванного сервера не показывается в ЛК');
        // Гасим токен и входим заново — токен не должен возрождаться
        store.revokeHubToken(licenseId);
        const user = store.state.users['lk@example.com'];
        user.hubToken = '';
        user.hubTokenId = '';
        user.hubTokenSecret = '';
        store.registerOrLoginUser({ email: 'lk@example.com' });
        assert.equal(store.state.users['lk@example.com'].hubToken, '', 'вход не перевыпускает токен отозванной лицензии');
    }
    finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test('персистентный путь: отозванный сертификат после перезагрузки — «Солопренер», без аддонов', () => {
    const { store, tmpDir } = mkStore();
    const prevCwd = process.cwd();
    try {
        process.chdir(tmpDir);
        const issued = store.issueOrUpdateLicense({ serverName: 'S', ownerEmail: 'o@example.org', baseActivated: true });
        store.grantAddonSubscription(issued.licenseId, { tier: 'business', seats: 3, years: 1 });
        store.revokeLicense(issued.licenseId);
        const cert = store.state.licenses[issued.licenseId];
        const sysDir = path.join(tmpDir, '#system');
        saveLocalLicense(cert, path.join(sysDir, 'license.json'));
        const loaded = loadLocalLicense(path.join(sysDir, 'license.json'), { systemDir: sysDir, trustedPublicKey: store.authorityKeys.publicKey });
        assert.equal(loaded.revoked, true, 'отзыв пробрасывается при персистентном чтении');
        assert.equal(loaded.baseActivated, false);
        assert.deepEqual(loaded.addonSubscriptions, [], 'фантомные аддоны не считаются');
        const state = evaluateLicenseState(loaded, Date.now(), { trustedPublicKey: store.authorityKeys.publicKey });
        assert.equal(state.solopreneurMode, true);
        assert.equal(state.totalSeats, 1);
        assert.equal(state.addonSeats, 0);
    }
    finally {
        process.chdir(prevCwd);
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test('license_install не воскрешает отозванный сертификат', async () => {
    const { store, tmpDir } = mkStore();
    const prevCwd = process.cwd();
    try {
        process.chdir(tmpDir);
        const sysDir = path.join(tmpDir, '#system');
        fs.mkdirSync(sysDir, { recursive: true });
        // Клиент доверяет локальному ключу хаба из #system/hub-authority.json
        fs.writeFileSync(path.join(sysDir, 'hub-authority.json'), JSON.stringify({ publicKey: store.authorityKeys.publicKey }));
        const issued = store.issueOrUpdateLicense({ serverName: 'S', ownerEmail: 'o@example.org', baseActivated: true });
        store.revokeLicense(issued.licenseId);
        const cert = store.state.licenses[issued.licenseId];
        await LICENSE_METHODS.license_install.fn({ certificate: cert });
        const loaded = loadLocalLicense(undefined, { systemDir: sysDir, trustedPublicKey: store.authorityKeys.publicKey });
        assert.equal(loaded.revoked, true);
        assert.equal(loaded.baseActivated, false, 'установка отозванного сертификата не активирует базу');
        const state = evaluateLicenseState(loaded, Date.now(), { trustedPublicKey: store.authorityKeys.publicKey });
        assert.equal(state.solopreneurMode, true);
        assert.equal(state.totalSeats, 1);
    }
    finally {
        process.chdir(prevCwd);
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test('сторно базы работает после синхронизации клиента (baseOrderId сохраняется)', async () => {
    const { store, tmpDir } = mkStore();
    try {
        store.registerOrLoginUser({ email: 'sync@example.com' });
        const ens = store.ensureUserServerByHwid('sync@example.com', { hwid: 'PAK-SYNC-0001', serverName: 'Синк' });
        const licenseId = ens.server.licenseId;
        const created = store.createOrder({ licenseId, includeBaseLicenseOnly: true, tier: 'enterprise', addonSeats: 2, years: 1, customer: { email: 'sync@example.com' } });
        const orderId = created.order?.orderId || created.orderId;
        store.completePaidOrder(orderId, { paymentId: 'pay-sync' });
        // Типовой поток: клиент синхронизируется при старте и периодически
        const synced = await store.syncByOwnerToken({ token: ens.server.hubToken, hwid: 'PAK-SYNC-0001' });
        assert.equal(synced.ok, true);
        assert.equal(store.state.licenses[licenseId].baseOrderId, orderId, 'baseOrderId переживает синхронизацию');
        const storno = store.reversePaidOrder(orderId, { reason: 'возврат после синка' });
        assert.equal(storno.license.baseActivated, false, 'база деактивирована сторно после синхронизации');
        assert.equal(storno.license.addonSeats, 0);
    }
    finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test('заказ и оплата по отозванной лицензии запрещены; франшизное сторно — отдельный этап', () => {
    const { store, tmpDir } = mkStore();
    try {
        const reg = store.registerOrLoginUser({ email: 'revord@example.com' });
        const created = store.createOrder({ licenseId: reg.licenseId, tier: 'business', addonSeats: 1, years: 1, customer: { email: 'revord@example.com' } });
        const orderId = created.order?.orderId || created.orderId;
        store.revokeLicense(reg.licenseId);
        assert.throws(() => store.completePaidOrder(orderId), (err) => err?.statusCode === 409);
        assert.throws(() => store.createOrder({ licenseId: reg.licenseId, tier: 'business', addonSeats: 1, years: 1 }), (err) => err?.statusCode === 409);
        store.state.orders['ORD-FR'] = { orderId: 'ORD-FR', kind: 'franchise_reservation', status: 'paid', amountRub: 100000, licenseId: '', createdAt: Date.now() };
        assert.throws(() => store.reversePaidOrder('ORD-FR'), /франшиз/);
    }
    finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test('отозванный сервер с аддонами удаляется из ЛК и исчезает из каталога сети', () => {
    const { store, tmpDir } = mkStore();
    try {
        store.registerOrLoginUser({ email: 'net@example.com' });
        const ens = store.ensureUserServerByHwid('net@example.com', { hwid: 'PAK-NET-0001', serverName: 'Сеть' });
        const licenseId = ens.server.licenseId;
        store.issueOrUpdateLicense({ licenseId, publicOrigin: 'https://work.odant.org', nodeFingerprint: 'AAAA-BBBB-CCCC', discoverable: true });
        store.grantAddonSubscription(licenseId, { tier: 'business', seats: 2, years: 1 });
        assert.ok(store.searchNetworkServers({}).some(s => s.licenseId === licenseId), 'опубликованный сервер виден в каталоге');
        store.revokeLicense(licenseId);
        assert.equal(store.state.licenses[licenseId].network.discoverable, false, 'отзыв снимает публикацию');
        assert.ok(!store.searchNetworkServers({}).some(s => s.licenseId === licenseId), 'отозванный сервер не публикуется');
        const del = store.deleteUserServer('net@example.com', { licenseId });
        assert.equal(del.ok, true, 'отозванный сервер с отозванными аддонами удаляется');
    }
    finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});
