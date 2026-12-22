/**
 * Роли (`$role`): делегирование через `#security` (`USER`, `LINKS`),
 * монотонное сужение сверху вниз, RWCD, псевдо-субъекты USERS/GUESTS и удалённые субъекты /NODES.
 */
import '../sources/reactor.js';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { $server } from '../sources/server/server.js';
import { closeIndexDb } from '../sources/host/index-db.js';
import { closeDataDb } from '../sources/data/db.js';
import { invoke } from '../sources/server/access/gateway.js';
import * as WORKPLACES from '../sources/server/access/workplaces.js';
import * as LINKS from '../sources/server/access/links.js';

const ADMIN = 'WA000000000001', BOSS = 'WB000000000001', USER1 = 'WU000000000001', USER2 = 'WU000000000002', NOBODY = 'WN000000000001';
let tmp, prev, prevDev;
const as = uid => ({ session: { uid, principal: { kind: 'user', id: uid } } });

function write(rel, content) {
    const full = path.join(tmp, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, 'utf-8');
}

const FIELDS = `METADATA: { FIELDS: [{ id: 'name', required: true }] }`;

before(async () => {
    prev = process.cwd();
    prevDev = process.env.WORK_DEV;
    delete process.env.WORK_DEV;
    tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'work-links-'));
    write('$server/class.js', `export default { label: 'WORK', '#security': { BOSS: ['${ADMIN}'] } }`);
    for (const p of ['$server/$folder', '$server/$folder/$class', '$server/$folder/$file'])
        write(p + '/class.js', 'export default {}');
    write('$server/$folder/$class/$structure/class.js', `export default { isStructure: true }`);
    write('$server/$folder/$class/$structure/$project/class.js', `export default { isProject: true, db: true }`);
    write('$server/$folder/$class/$structure/$role/class.js', `export default { isRole: true }`);
    write('$server/$folder/$file/$data/class.js', `export default { isDataFile: true, METADATA: { FIELDS: [{ id: 'name' }] } }`);
    for (const [uid, label] of [[ADMIN, 'Админ'], [BOSS, 'Руководитель'], [USER1, 'Продавец'], [USER2, 'Руководитель отдела'], [NOBODY, 'Чужой']])
        write(`USERS/${uid}/$user/class.js`, `export default { label: '${label}' }`);

    write('PROJECTS/Org/$project/class.js', `export default { label: 'Орг', '#security': { BOSS: ['${BOSS}'] } }`);
    write('PROJECTS/Org/sales/$role/class.js', `export default {
        label: 'Продажи',
        '#security': {
            BOSS: '${USER2}',
            LINKS: [
                { id: '/DATA/OPERATIONS', access: 'create' },
                { id: '/DATA/REGISTER/62', access: 'read' },
                { id: '/OTHER', access: 'read' },
            ],
        },
    }`);
    write('PROJECTS/Org/sales/seller/$role/class.js', `export default {
        label: 'Продавец',
        '#security': {
            USERS: ['${USER1}'],
            LINKS: [
                { id: '/DATA/OPERATIONS', access: 'create' },
                { id: '/OTHER', access: 'read' },
            ],
        },
    }`);
    write('DATA/OPERATIONS/$operation/class.js', `export default { label: 'Операции', ${FIELDS} }`);
    write('DATA/REGISTER/$register/class.js', `export default { label: 'Журнал' }`);
    write('DATA/REGISTER/62/$account/class.js', `export default { label: 'Расчёты' }`);
    write('OTHER/$class/class.js', `export default { label: 'Другой класс', ${FIELDS} }`);
    process.chdir(tmp);
    globalThis.WORK = new $server();
    await globalThis.WORK.init;
    LINKS.reset();
});

after(async () => {
    await new Promise(r => setTimeout(r, 300));
    await closeDataDb();
    closeIndexDb();
    process.chdir(prev);
    if (prevDev !== undefined)
        process.env.WORK_DEV = prevDev;
    try { await fsp.rm(tmp, { recursive: true, force: true }); } catch { /* windows */ }
});

describe('роли ($role): делегирование #security (USERS + LINKS)', () => {
    it('data_access: сужение сверху вниз, изоляция невыбранных ссылок, BOSS/ADMIN', async () => {
        const ops = await WORK.get_item('/DATA/OPERATIONS');
        const acc = await WORK.get_item('/DATA/REGISTER/62');
        const other = await WORK.get_item('/OTHER');
        assert.equal(await ops.data_access(as(USER1)), 'create', 'делегированная ссылка роли');
        assert.equal(await acc.data_access(as(USER1)), null, 'не выбранная у дочерней роли ссылка не наследуется автоматически');
        assert.equal(await other.data_access(as(USER1)), 'read');
        assert.equal(await acc.data_access(as(USER2)), 'read', 'старшая роль видит свою ссылку');
        assert.equal(await other.data_access(as(NOBODY)), null);
        assert.equal(await ops.data_access(as(NOBODY)), null);
        assert.equal(await ops.data_access(as(ADMIN)), 'admin');
    });

    it('назначение USER на $role даёт роль USER, а role_access_info отдаёт дерево родителя', async () => {
        const seller = await WORK.get_item('/PROJECTS/Org/sales/seller');
        assert.deepEqual(await seller.roles(as(USER1)), ['USER']);
        assert.deepEqual(await seller.roles(as(USER2)), ['BOSS'], 'BOSS старшей роли управляет дочерней');
        assert.deepEqual(await seller.roles(as(BOSS)), ['BOSS']);
        assert.deepEqual(await seller.roles(as(NOBODY)), []);

        const info = await invoke(seller, 'role_access_info', as(USER2));
        assert.equal(info.isRole, true);
        assert.equal(info.canManage, true);
        assert.equal(info.user, USER1);
        assert.ok(info.effectiveLinks.some(l => l.id === '/DATA/OPERATIONS' && l.access === 'create'));
    });

    it('create-ссылка позволяет создавать объекты, read-ссылка запрещает запись', async () => {
        const ops = await WORK.get_item('/DATA/OPERATIONS');
        const created = await ops.db_create({ post: { name: 'Сделка' }, ...as(USER1) });
        assert.ok(created?.id);
        const other = await WORK.get_item('/OTHER');
        assert.equal(await other.data_access(as(USER1)), 'read');
    });

    it('смена #security через save сразу меняет права', async () => {
        const seller = await WORK.get_item('/PROJECTS/Org/sales/seller');
        const other = await WORK.get_item('/OTHER');
        const sales = await WORK.get_item('/PROJECTS/Org/sales');
        await sales.save({
            post: `{ label: 'Продажи', '#security': { BOSS: '${USER2}', LINKS: [{ id: '/DATA/OPERATIONS', access: 'create' }, { id: '/DATA/REGISTER/62', access: 'read' }, { id: '/OTHER', access: 'write' }] } }`,
            ...as(ADMIN),
        });
        await seller.save({
            post: `{ label: 'Продавец', '#security': { USERS: ['${USER1}'], LINKS: [{ id: '/DATA/OPERATIONS', access: 'create' }, { id: '/OTHER', access: 'write' }] } }`,
            ...as(ADMIN),
        });
        LINKS.reset();
        assert.equal(await other.data_access(as(USER1)), 'write');
    });

    it('псевдо-субъекты USERS и GUESTS в #security.USERS роли', async () => {
        write('PROJECTS/Org/public_role/$role/class.js', `export default {
            label: 'Публичная роль',
            '#security': {
                USERS: ['GUESTS'],
                LINKS: [{ id: '/DATA/REGISTER/62', access: 'read' }],
            },
        }`);
        (await WORK.get_item('/PROJECTS/Org'))?.reset?.();
        LINKS.reset();
        const pub = await WORK.get_item('/PROJECTS/Org/public_role');
        assert.deepEqual(await pub.roles({}), ['USER']);
        assert.deepEqual(await pub.roles(as(NOBODY)), ['USER']);
        assert.equal(WORKPLACES.isOpenToGuests(pub.DATA['#security']), true);
    });

    it('4-уровневая модель RWCD: R / W / C / D', async () => {
        const rUid = 'WR000000000001', wUid = 'WW000000000001', cUid = 'WC000000000001', dUid = 'WD000000000001';
        for (const u of [rUid, wUid, cUid, dUid])
            write(`USERS/${u}/$user/class.js`, `export default { label: '${u}' }`);
        write('DATA/ITEMS/$catalog/class.js', `export default { label: 'Товары', ${FIELDS} }`);
        write('PROJECTS/Org/r_role/$role/class.js', `export default { label: 'R', '#security': { USERS: ['${rUid}'], LINKS: [{ id: '/DATA/ITEMS', access: 'read' }] } }`);
        write('PROJECTS/Org/w_role/$role/class.js', `export default { label: 'W', '#security': { USERS: ['${wUid}'], LINKS: [{ id: '/DATA/ITEMS', access: 'write' }] } }`);
        write('PROJECTS/Org/c_role/$role/class.js', `export default { label: 'C', '#security': { USERS: ['${cUid}'], LINKS: [{ id: '/DATA/ITEMS', access: 'create' }] } }`);
        write('PROJECTS/Org/d_role/$role/class.js', `export default { label: 'D', '#security': { USERS: ['${dUid}'], LINKS: [{ id: '/DATA/ITEMS', access: 'delete' }] } }`);
        (await WORK.get_item('/PROJECTS/Org'))?.reset?.();
        (await WORK.get_item('/DATA'))?.reset?.();
        LINKS.reset();

        const items = await WORK.get_item('/DATA/ITEMS');
        assert.equal(await items.data_access(as(rUid)), 'read');
        assert.equal(await items.data_access(as(wUid)), 'write');
        assert.equal(await items.data_access(as(cUid)), 'create');
        assert.equal(await items.data_access(as(dUid)), 'delete');

        await assert.rejects(() => items.db_create({ post: { name: 'X' }, ...as(wUid) }), /Доступ запрещён/);
        const obj = await items.db_create({ post: { name: 'Товар 1' }, ...as(cUid) });
        assert.ok(obj?.id);
        await assert.rejects(() => items.db_delete({ id: obj.id, ...as(cUid) }), /Доступ запрещён/);
        await items.db_delete({ id: obj.id, ...as(dUid) });
    });

    it('удалённые субъекты из /NODES: сервер целиком, пользователь и подразделение с другого сервера', () => {
        const list = ['/NODES/Partner', '/NODES/Partner/USERS/U42', '/NODES/Partner/PROJECTS/OrgX/sales'];
        assert.equal(WORKPLACES.matchesUserList(list, { remoteNodePath: '/NODES/Partner', remoteActor: 'U99' }), true);
        assert.equal(WORKPLACES.matchesUserList(['/NODES/Partner/USERS/U42'], { remoteNodePath: '/NODES/Partner', remoteActor: 'U42' }), true);
        assert.equal(WORKPLACES.matchesUserList(['/NODES/Partner/USERS/U42'], { remoteNodePath: '/NODES/Partner', remoteActor: 'U99' }), false);
        assert.equal(WORKPLACES.matchesUserList(['/NODES/Partner/PROJECTS/OrgX/sales'], { remoteNodePath: '/NODES/Partner', remoteFromPath: '/PROJECTS/OrgX/sales/cashier' }), true);
    });

    it('buildSubject: actorId удалённого узла имеет приоритет, actor «uid@node» даёт uid', () => {
        const withId = WORKPLACES.buildSubject('', {
            session: { principal: { kind: 'node', id: 'N1', nodePath: '/NODES/N1', actorId: 'U7', actor: 'U7@N1' } },
        });
        assert.equal(withId.remoteActor, 'U7', 'actorId — канонический идентификатор субъекта');
        const onlyActor = WORKPLACES.buildSubject('', {
            session: { principal: { kind: 'node', id: 'N1', actor: 'U8@N1' } },
        });
        assert.equal(onlyActor.remoteActor, 'U8', 'fallback actor срезает суффикс @node для сопоставления с /NODES/.../USERS');
    });
});
