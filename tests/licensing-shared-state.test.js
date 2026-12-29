/**
 * Межпроцессная согласованность хранилища лицензий: HTTP-сервер хаба и MCP-сервер — разные процессы
 * с отдельными экземплярами LicenseStore над одной work.db. Каждый публичный метод перечитывает
 * состояние из БД, если его изменил другой процесс (иначе токены/активации теряются и sync даёт 401).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

test('два экземпляра LicenseStore над одной work.db видят изменения друг друга (токен, активация, sync)', async () => {
    const { LicenseStore } = await import('../PLUGINS/licensing/$plugin/lib/store.js');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'work-lic-shared-'));
    const dbPath = path.join(tmp, 'work.db');
    const sharedDir = path.join(tmp, 'hub');
    const storeA = new LicenseStore({ dataDir: sharedDir, dbPath, publicOrigin: 'https://license.odant.org' });
    const storeB = new LicenseStore({ dataDir: sharedDir, dbPath, publicOrigin: 'https://license.odant.org' });
    try {
        // A регистрирует пользователя и сервер (выпускает токен)
        storeA.registerOrLoginUser({ email: 'shared@example.com', companyName: 'ООО Общий' });
        const srv = storeA.createUserServer('shared@example.com', { serverName: 'Сервер', hwid: 'PAK-SHARE-0001' });
        const token = srv.server.hubToken;
        const licenseId = srv.server.licenseId;
        assert.ok(String(token).startsWith('owk1.'));

        // B (другой процесс) не имеет этих записей в своей памяти, но обязан увидеть их из БД
        const syncB = await storeB.syncByOwnerToken({ token, hwid: 'PAK-SHARE-0001', serverName: 'Сервер' });
        assert.equal(syncB.ok, true, 'токен, выпущенный в процессе A, принимается процессом B');
        assert.equal(syncB.licenseId, licenseId);
        assert.equal(syncB.baseActivated, false);

        // Активация в процессе B видна процессу A (и наоборот — sync отдаёт активную лицензию)
        storeB.adminManageServer({ licenseId, baseActivated: true });
        assert.equal(storeA.getLicenseSummary(licenseId).baseActivated, true, 'активация из B видна в A');
        assert.ok(storeA.getLicenseSummary(licenseId).baseSeats > 0);
        const syncA = await storeA.syncByOwnerToken({ token, hwid: 'PAK-SHARE-0001', serverName: 'Сервер' });
        assert.equal(syncA.baseActivated, true, 'sync в процессе A отдаёт активированную лицензию');
        assert.ok((syncA.licenseFiles || []).length > 0, 'sync отдаёт файл базовой лицензии');

        // Перевыпуск токена в A: старый токен отвергается в B, новый — принимается
        const rotated = storeA.generateUserHubToken('shared@example.com', { licenseId });
        await assert.rejects(() => storeB.syncByOwnerToken({ token, hwid: 'PAK-SHARE-0001' }), /отозван|перевыпущен/);
        const syncB2 = await storeB.syncByOwnerToken({ token: rotated.token, hwid: 'PAK-SHARE-0001', serverName: 'Сервер' });
        assert.equal(syncB2.ok, true, 'перевыпущенный в A токен принимается в B');
    }
    finally {
        try { storeA.close(); } catch { /* ignore */ }
        try { storeB.close(); } catch { /* ignore */ }
        try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); } catch { /* WAL */ }
    }
});
