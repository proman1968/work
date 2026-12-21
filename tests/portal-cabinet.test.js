/**
 * Портальный вход клиента WORK HUB:
 *  - my_scope отдаёт portalPath только неназначенному пользователю (isUnassigned);
 *  - /USERS скрывает чужие учётки от неназначенного (видны только он сам и супер-босс);
 *  - роль «Клиент» делегирует профильные плагины (licensing, billing, marketplace), а billing
 *    делегирует обращение в поддержку из «Кошелька» в licensing;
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
        write(`USERS/${uid}/$user/class.js`, `export default { label: '${uid === U1 ? 'g.shmonov' : uid}', email: '${uid === U1 ? 'g.shmonov@example.ru' : `${uid}@example.ru`}' }`);
    write('$server/#system/http-routes.json', JSON.stringify({ primaryHost: 'license.odant.org', portalPath: '/PROJECTS/work_hub/Клиент', routes: [] }, null, 2));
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
    assert.equal(unassigned.portalPath, '/PROJECTS/work_hub/Клиент');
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

test('роль «Клиент»: LINKS на профильные плагины; billing делегирует обращение в поддержку', async () => {
    const roleSrc = fs.readFileSync(path.join(ROOT, 'PROJECTS/work_hub/Клиент/$role/class.js'), 'utf-8');
    assert.match(roleSrc, /portalRole:\s*true/);
    for (const plugin of ['licensing', 'billing', 'marketplace'])
        assert.match(roleSrc, new RegExp(`/PROJECTS/work_hub/${plugin}`), `роль «Клиент» видит плагин ${plugin}`);
    assert.equal(fs.existsSync(path.join(ROOT, 'PROJECTS/work_hub/cabinet')), false, 'плагин-прослойка cabinet упразднён');
    const mod = (await import('../PROJECTS/work_hub/billing/$plugin/class.js')).default;
    assert.equal(mod.ACCESS.client_ticket_create, 'user');
    const calls = [];
    const fake = {
        $parent: {
            DATA: { workHub: true },
            children: [{
                DATA: { licensingHub: true },
                async client_ticket_create(params, post) {
                    calls.push([params?.session?.uid, post]);
                    return { ok: true, ticket: { ticketId: 'TCK-1' } };
                },
            }],
        },
    };
    const res = await mod.client_ticket_create.call(fake, as(U1), { subject: 'Вопрос по оплате' });
    assert.equal(res.ok, true);
    assert.deepEqual(calls, [[U1, { subject: 'Вопрос по оплате' }]], 'делегирование сохраняет сессию пользователя');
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
            fetch: async () => ({ uid: 'U1', isUnassigned: true, portalPath: '/PROJECTS/work_hub/Клиент' }),
            get_item: async (p) => (p === '/PROJECTS/work_hub/Клиент' ? { type: '$role', path: p } : null),
        };
        await h._loadPortalScope();
        assert.equal(h._unassigned, true);
        assert.equal(h._portalPath, '/PROJECTS/work_hub/Клиент');
        assert.equal(await h.openPortal(), true);
        assert.equal(executed.length, 1);
        assert.equal(executed[0][0].path, '/PROJECTS/work_hub/Клиент');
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

test('client_my_servers: сервер и его лицензия приходят одним ответом (второй слой «Моих серверов»)', async () => {
    const mod = (await import('../PROJECTS/work_hub/licensing/$plugin/class.js')).default;
    const fake = {
        _clientContext: async () => ({
            email: 'client@example.ru',
            accountId: 'ACC-1',
            user: { userId: 'ACC-1' },
            store: {
                listUserServers: () => [{
                    licenseId: 'LIC-1', serverName: 'Офис', baseSku: 'PAK', baseSeats: 10, addonSeats: 2, totalSeats: 12,
                    baseActivated: true, issuedAt: 1700000000000, hardware: { hwid: 'HW-1' }, hwidBound: true,
                    baseSupportUntil: 1800000000000, support: { active: true, tierName: 'Бизнес', ticketsRemaining: 5 },
                    customer: { name: 'ООО Клиент' }, certificate: { unlimited: false }, hubUrl: 'https://work.odant.org', hubToken: 'owk1.test',
                }],
            },
        }),
    };
    const res = await mod.client_my_servers.call(fake, {});
    assert.equal(res.ok, true);
    const s = res.servers[0];
    assert.equal(s.sku, 'PAK');
    assert.equal(s.baseSeats, 10);
    assert.equal(s.addonSeats, 2);
    assert.equal(s.totalSeats, 12);
    assert.equal(s.unlimited, false);
    assert.equal(s.issuedAt, 1700000000000);
    assert.equal(s.hwid, 'HW-1');
    assert.equal(s.hwidBound, true);
    assert.equal(s.supportActive, true);
    assert.equal(s.supportTier, 'Бизнес');
    assert.equal(s.supportUntil, 1800000000000);
    assert.equal(s.supportRemaining, 5);
    assert.equal(s.customerName, 'ООО Клиент');
    assert.equal(s.hubToken, 'owk1.test');
});

test('userDisplayLabel: неназванный пользователь показывается полным e-mail, а не обрезком до @', async () => {
    const { userDisplayLabel } = await import('../sources/server/user.js');
    assert.equal(userDisplayLabel({ DATA: { label: 'g.shmonov', email: 'g.shmonov@example.ru' } }), 'g.shmonov@example.ru');
    assert.equal(userDisplayLabel({ DATA: { label: 'Пользователь', name: 'g.shmonov', email: 'g.shmonov@example.ru' } }), 'g.shmonov@example.ru');
    assert.equal(userDisplayLabel({ DATA: { label: 'Иван Петров', email: 'ivan@example.ru' } }), 'Иван Петров');
    assert.equal(userDisplayLabel({ DATA: { label: 'ivan', surname: 'Петров', name: 'Иван', email: 'ivan@example.ru' } }), 'Петров Иван');
    assert.equal(userDisplayLabel({ DATA: { label: 'Помощник', email: 'help@example.ru' } }), 'Помощник', 'реальное имя не подменяется');
    const { userDisplayLabel: clientLabel } = await import('../sources/client/user.js');
    for (const u of [
        { DATA: { label: 'g.shmonov', email: 'g.shmonov@example.ru' } },
        { DATA: { label: 'Пользователь', name: 'g.shmonov', email: 'g.shmonov@example.ru' } },
        { DATA: { label: 'Иван Петров', email: 'ivan@example.ru' } },
        { DATA: { label: 'ivan', surname: 'Петров', name: 'Иван', email: 'ivan@example.ru' } },
        { DATA: { label: '', name: '', email: 'noname@example.ru' } },
        { DATA: { label: 'Пользователи', usersContainer: true } },
    ])
        assert.equal(clientLabel(u), userDisplayLabel(u), 'клиентское правило подписи совпадает с серверным');
    const user = await globalThis.WORK.get_item('/USERS/' + U1);
    const info = await user.info();
    assert.equal(info.label, 'g.shmonov@example.ru', '$user.info отдаёт полный e-mail вместо обрезка до @');
    assert.equal(user.label, 'g.shmonov@example.ru', 'живой узел $user отдаёт полный e-mail');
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
