/**
 * Портальный вход клиента WORK HUB:
 *  - my_scope отдаёт portalPath только неназначенному пользователю (isUnassigned);
 *  - /USERS скрывает чужие учётки от неназначенного (видны только он сам и супер-босс);
 *  - плагин cabinet доступен всем вошедшим (allowAllUsers) и делегирует client_* профильным плагинам;
 *  - ensureClientAccount создаёт пустой профиль без выпуска лицензии (первый вход нового клиента).
 */
import '../sources/reactor.js';
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { $server } from '../sources/server/server.js';
import { visibleOnly } from '../sources/server/access/gateway.js';
import { closeIndexDb } from '../sources/host/index-db.js';
import { closeDataDb } from '../sources/data/db.js';
import { setHttpRoutesConfigPath, resetHttpRoutesCache } from '../sources/host/http-routes.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const ADMIN = 'SA000000000001', U1 = 'SN000000000001', U2 = 'SJ000000000001';
let tmp, prev;
const as = uid => ({ session: { uid, principal: { kind: 'user', id: uid } } });

function write(rel, content) {
    const full = path.join(tmp, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, 'utf-8');
}

before(async () => {
    prev = process.cwd();
    delete process.env.WORK_DEV;
    tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'work-portal-cabinet-'));
    write('$server/class.js', `export default { label: 'WORK', '#security': { BOSS: ['${ADMIN}'] } }`);
    for (const p of ['$server/$folder', '$server/$folder/$class', '$server/$folder/$file'])
        write(p + '/class.js', 'export default {}');
    write('$server/$folder/$class/$structure/class.js', 'export default { isStructure: true }');
    write('$server/$folder/$class/$structure/$role/class.js', 'export default { isRole: true }');
    write('USERS/$user/class.js', `export default { label: 'Пользователи', usersContainer: true, allowTypes: '$user' }`);
    for (const uid of [ADMIN, U1, U2])
        write(`USERS/${uid}/$user/class.js`, `export default { label: '${uid}' }`);
    write('$server/#system/http-routes.json', JSON.stringify({ primaryHost: 'license.odant.org', portalPath: '/PROJECTS/work_hub/cabinet', routes: [] }, null, 2));
    process.chdir(tmp);
    globalThis.WORK = new $server();
    await globalThis.WORK.init;
});

after(async () => {
    await new Promise(r => setTimeout(r, 200));
    try { await closeDataDb(); } catch { /* ignore */ }
    try { closeIndexDb(); } catch { /* ignore */ }
    resetHttpRoutesCache();
    setHttpRoutesConfigPath('');
    process.chdir(prev);
    try { await fsp.rm(tmp, { recursive: true, force: true }); } catch { /* windows */ }
});

test('my_scope: portalPath отдаётся только неназначенному пользователю', async () => {
    setHttpRoutesConfigPath(path.join(tmp, '$server', '#system', 'http-routes.json'));
    resetHttpRoutesCache();
    const unassigned = await globalThis.WORK.my_scope(as(U1));
    assert.equal(unassigned.isUnassigned, true);
    assert.equal(unassigned.portalPath, '/PROJECTS/work_hub/cabinet');
    const boss = await globalThis.WORK.my_scope(as(ADMIN));
    assert.equal(boss.isUnassigned, false);
    assert.equal(boss.portalPath, undefined, 'BOSS не получает портальный редирект');
});

test('/USERS: неназначенный видит только себя и супер-босса, чужие скрыты', async () => {
    const users = await globalThis.WORK.get_item('/USERS');
    const kids = await users.items;
    const vis = await visibleOnly(kids, as(U1));
    const ids = vis.map(k => k.id);
    assert.ok(ids.includes(U1), 'своя учётка видна');
    assert.ok(ids.includes(ADMIN), 'супер-босс WORK виден');
    assert.ok(!ids.includes(U2), 'чужая учётка скрыта');
});

test('плагин cabinet: allowAllUsers и делегирование client_* профильным плагинам', async () => {
    const mod = (await import('../PROJECTS/work_hub/cabinet/$plugin/class.js')).default;
    assert.equal(mod.allowAllUsers, true);
    assert.equal(mod.cabinetHub, true);
    assert.equal(mod.ACCESS.client_my_licenses, 'user');
    const calls = [];
    const mk = (flag, name) => ({ DATA: { [flag]: true }, async [name](params, post) { calls.push([name, params?.session?.uid, post]); return { ok: true }; } });
    const fake = {
        _delegate: mod._delegate,
        $parent: {
            children: [
                mk('licensingHub', 'client_my_licenses'),
                mk('billingHub', 'client_wallet'),
                mk('marketplaceHub', 'client_marketplace_catalog'),
            ],
        },
    };
    await mod.client_my_licenses.call(fake, as(U1));
    await mod.client_wallet.call(fake, as(U1));
    await mod.client_marketplace_catalog.call(fake, as(U1));
    assert.deepEqual(calls.map(c => c[0]), ['client_my_licenses', 'client_wallet', 'client_marketplace_catalog']);
    assert.ok(calls.every(c => c[1] === U1), 'делегирование сохраняет сессию пользователя');
});

test('explorer: isUnassigned открывает портальную форму из portalPath; сотрудник — нет', async () => {
    globalThis.ODA ??= def => def;
    const mod = (await import('../$server/$folder/lib/explorer/explorer.js')).default;
    const executed = [];
    const prevWindow = globalThis.window;
    const prevWork = globalThis.WORK;
    try {
        globalThis.window = { ...(prevWindow && typeof prevWindow === 'object' ? prevWindow : {}), execute: async (item, nav) => { executed.push([item, nav]); } };
        const h = Object.create(mod);
        h.left_drawer = { closed: false };
        globalThis.WORK = {
            uid: 'U1',
            fetch: async () => ({ uid: 'U1', isUnassigned: true, portalPath: '/PROJECTS/work_hub/cabinet' }),
            get_item: async (p) => (p === '/PROJECTS/work_hub/cabinet' ? { type: '$plugin', path: p } : null),
        };
        await h._loadPortalScope();
        assert.equal(h._unassigned, true);
        assert.equal(h._portalPath, '/PROJECTS/work_hub/cabinet');
        assert.equal(await h.openPortal(), true);
        assert.equal(executed.length, 1);
        assert.equal(executed[0][0].path, '/PROJECTS/work_hub/cabinet');
        // Сотрудник с ролью: портальная форма автоматически не открывается
        globalThis.WORK = {
            uid: 'B1',
            fetch: async () => ({ uid: 'B1', isUnassigned: false }),
            get_item: async () => null,
        };
        await h._loadPortalScope();
        assert.equal(h._unassigned, false);
        assert.equal(h._portalPath, '');
        assert.equal(await h.openPortal(), false);
    }
    finally {
        globalThis.WORK = prevWork;
        globalThis.window = prevWindow;
    }
});

test('ensureClientAccount: создаёт пустой профиль клиента без выпуска лицензии', async () => {
    const { LicenseStore } = await import('../PROJECTS/work_hub/licensing/$plugin/lib/store.js');
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'work-hub-ensure-client-'));
    try {
        const store = new LicenseStore({ dataDir: dir, autoRecover: false, publicOrigin: 'http://127.0.0.1' });
        const before = Object.keys(store.state.licenses || {}).length;
        const u = store.ensureClientAccount({ email: 'new-client@example.ru', hubAccountId: 'USR-NEW0000001', name: 'Новый Клиент' });
        assert.ok(u, 'профиль создан');
        assert.equal(u.email, 'new-client@example.ru');
        assert.equal(u.userId, 'USR-NEW0000001');
        assert.equal(Object.keys(store.state.licenses || {}).length, before, 'лицензия не выдаётся автоматически');
        assert.equal(store.ensureClientAccount({ email: 'new-client@example.ru' }), u, 'повторный вызов идемпотентен');
        assert.equal(store.ensureClientAccount({ email: '' }), null, 'без email/hubAccountId профиль не создаётся');
        store.close();
    }
    finally {
        await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
});
