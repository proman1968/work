/**
 * Модель BOSS + USERS:
 *  - BOSS (0..1 на $server/$project/$role) управляет точкой и дочерними;
 *  - USERS (список на $role) — исполнители без прав управления структурой;
 *  - USERS не наследуются в дочерние роли, BOSS роли действует вертикально вниз;
 *  - задачи роли изолированы по автору для USERS, BOSS роли видит все;
 *  - object_shares — точечный доступ владельца к своему объекту (read/write).
 */
import '../sources/reactor.js';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { $server } from '../sources/server/server.js';
import { invoke } from '../sources/server/access/gateway.js';
import { closeIndexDb } from '../sources/host/index-db.js';
import { closeDataDb } from '../sources/data/db.js';
import { listNodeTasks, saveNodeSecurity } from '../sources/modules/agent/node-rules.js';

const ADMIN = 'SA000000000001';
const ROLE_BOSS = 'SB000000000001';
const U1 = 'SU000000000001';
const U2 = 'SU000000000002';
const U3 = 'SU000000000003';
const U4 = 'SU000000000004';
const PROJ_BOSS = 'SP000000000001';
let tmp, prev;
const as = uid => ({ session: { uid, principal: { kind: 'user', id: uid } } });
const NOTES = '/PROJECTS/P/data/NOTES';
function write(rel, content) {
    const full = path.join(tmp, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, 'utf-8');
}
const cls = (rel, type, body) => write(`${rel}/${type}/class.js`, `export default ${body}`);

before(async () => {
    prev = process.cwd();
    delete process.env.WORK_DEV;
    tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'work-boss-users-'));
    write('$server/class.js', `export default { label: 'WORK', '#security': { BOSS: '${ADMIN}' } }`);
    for (const p of ['$server/$folder', '$server/$folder/$class', '$server/$folder/$file'])
        write(p + '/class.js', 'export default {}');
    write('$server/$folder/$class/$structure/class.js', 'export default { isStructure: true }');
    write('$server/$folder/$class/$structure/$project/class.js', 'export default { isProject: true, db: true }');
    write('$server/$folder/$class/$structure/$role/class.js', 'export default { isRole: true }');
    write('$server/$folder/$class/$data/class.js', 'export default { objects: true }');
    write('$server/$folder/$class/$data/$catalog/class.js', 'export default { label: "Справочник", objects: true }');
    for (const uid of [ADMIN, ROLE_BOSS, U1, U2, U3, U4, PROJ_BOSS])
        write(`USERS/${uid}/$user/class.js`, `export default { label: '${uid}' }`);

    cls('PROJECTS/P', '$project', `{ label: 'Проект P', '#security': { BOSS: '${PROJ_BOSS}' } }`);
    cls('PROJECTS/P/data/NOTES', '$catalog', `{ label: 'Заметки', byOwner: true, METADATA: { FIELDS: [{ id: 'name', required: true }] } }`);
    cls('PROJECTS/P/Team', '$role', `{
        label: 'Менеджеры',
        '#security': {
            BOSS: '${ROLE_BOSS}',
            USERS: ['${U1}', '${U2}'],
            LINKS: [{ id: '${NOTES}', access: 'delete' }],
        },
    }`);
    cls('PROJECTS/P/Team/Junior', '$role', `{
        label: 'Джуниор',
        '#security': { USERS: ['${U3}'], LINKS: [{ id: '${NOTES}', access: 'delete' }] },
    }`);

    process.chdir(tmp);
    globalThis.WORK = new $server();
    await globalThis.WORK.init;
});

after(async () => {
    await new Promise(r => setTimeout(r, 200));
    try { await closeDataDb(); } catch { /* ignore */ }
    try { closeIndexDb(); } catch { /* ignore */ }
    process.chdir(prev);
    try { await fsp.rm(tmp, { recursive: true, force: true }); } catch { /* windows */ }
});

describe('BOSS и USERS', () => {
    it('роль: BOSS управляет точкой, USERS работают по LINKS, но не управляют ролью', async () => {
        const team = await WORK.get_item('/PROJECTS/P/Team');
        const junior = await WORK.get_item('/PROJECTS/P/Team/Junior');
        assert.deepEqual(await team.roles(as(ROLE_BOSS)), ['BOSS']);
        assert.deepEqual(await team.roles(as(U1)), ['USER']);
        assert.deepEqual(await team.roles(as(U3)), [], 'U3 не назначен в родительскую роль');
        assert.deepEqual(await junior.roles(as(ROLE_BOSS)), ['BOSS'], 'BOSS родительской роли действует в дочерней');
        assert.deepEqual(await junior.roles(as(U3)), ['USER']);
        assert.deepEqual(await junior.roles(as(U1)), [], 'USERS родительской роли не наследуются вниз');

        const notes = await WORK.get_item(NOTES);
        assert.equal(await notes.data_access(as(U1)), 'delete', 'участник USERS работает по LINKS роли');
        assert.equal(await notes.data_access(as(ROLE_BOSS)), 'admin', 'BOSS роли имеет права руководителя');

        // USERS не может менять структуру/назначать дочерние роли, а BOSS — может
        await assert.rejects(
            saveNodeSecurity(junior, { post: JSON.stringify({ security: { BOSS: U2 } }), ...as(U1) }),
            /Доступ запрещён/,
        );
        const saved = await saveNodeSecurity(junior, { post: JSON.stringify({ security: { BOSS: U2 } }), ...as(ROLE_BOSS) });
        assert.equal(saved.ok, true);
        assert.equal(junior.DATA['#security'].BOSS, U2);
        // USERS редактируются отдельно и сохраняются
        const saved2 = await saveNodeSecurity(junior, { post: JSON.stringify({ security: { USERS: [U3, U4] } }), ...as(ROLE_BOSS) });
        assert.deepEqual(saved2.security.USERS, [U3, U4]);
    });

    it('задачи роли: участник USERS видит только свои, BOSS роли — все', async () => {
        const team = await WORK.get_item('/PROJECTS/P/Team');
        const task = (name) => JSON.stringify({ type: 'task', version: 2, name, items: [{ type: 'user', content: name }] });
        await team.save_file({ filename: `t1.task`, post: task('Задача U1'), skip_file_handler: true, ...as(U1) });
        await team.save_file({ filename: `t2.task`, post: task('Задача U2'), skip_file_handler: true, ...as(U2) });
        const t1 = await listNodeTasks(team, as(U1));
        assert.deepEqual(t1.tasks.map(t => t.title), ['Задача U1'], 'U1 видит только свою задачу');
        const t2 = await listNodeTasks(team, as(U2));
        assert.deepEqual(t2.tasks.map(t => t.title), ['Задача U2'], 'U2 видит только свою задачу');
        const all = await listNodeTasks(team, as(ROLE_BOSS));
        assert.deepEqual(all.tasks.map(t => t.title).sort(), ['Задача U1', 'Задача U2'], 'BOSS роли видит все задачи');
    });

    it('object_shares: владелец делится объектом (read/write), получатель видит только открытый объект', async () => {
        const notes = await WORK.get_item(NOTES);
        // U1 и U2 — в разных ролях? в этой же роли; byOwner всё равно ограничивает их своими объектами
        const n1 = await invoke(notes, 'db_create', { post: { name: 'Моя заметка' }, ...as(U1) });
        const n2 = await invoke(notes, 'db_create', { post: { name: 'Чужая заметка' }, ...as(U2) });
        assert.deepEqual((await invoke(notes, 'db_query', as(U2))).items.map(o => o.id), [n2.id]);

        // U1 делится своим объектом с U2 на чтение
        const share = await invoke(notes, 'db_share', { id: n1.id, uid: U2, access: 'read', ...as(U1) });
        assert.equal(share.ok, true);
        const seen = await invoke(notes, 'db_query', as(U2));
        assert.ok(seen.items.some(o => o.id === n1.id), 'U2 видит объект, которым с ним поделились');
        assert.ok(seen.items.some(o => o.id === n2.id));
        assert.equal((await invoke(notes, 'db_read', { id: n1.id, ...as(U2) })).id, n1.id);
        await assert.rejects(invoke(notes, 'db_update', { id: n1.id, post: { name: 'Попытка' }, ...as(U2) }), /не найден|Доступ/);

        // на запись: U2 может изменить объект U1
        await invoke(notes, 'db_share', { id: n1.id, uid: U2, access: 'write', ...as(U1) });
        const upd = await invoke(notes, 'db_update', { id: n1.id, post: { name: 'Изменено U2' }, ...as(U2) });
        assert.equal(upd.body.name, 'Изменено U2');

        // отзыв: снова не видит
        await invoke(notes, 'db_unshare', { id: n1.id, uid: U2, ...as(U1) });
        await assert.rejects(invoke(notes, 'db_read', { id: n1.id, ...as(U2) }), /не найден/);
        // чужой объект нельзя расшарить (U2 не владелец n2? он владелец; проверим U1 не может расшарить n2)
        await assert.rejects(invoke(notes, 'db_share', { id: n2.id, uid: U3, ...as(U1) }), /Доступ запрещён|не найден/);
    });

    it('роль: USERS не сохраняет class.js, собственный BOSS меняет только USERS (не BOSS и не LINKS)', async () => {
        const team = await WORK.get_item('/PROJECTS/P/Team');
        await team.init;
        // USERS не управляет свойствами class.js роли
        await assert.rejects(
            team.save({ post: `{ label: 'Захват роли' }`, ...as(U1) }),
            /Доступ запрещён/
        );
        // Собственный BOSS роли меняет USERS своей роли
        const res = await saveNodeSecurity(team, {
            post: JSON.stringify({ security: { USERS: [U1] } }),
            skipNotifications: true,
            ...as(ROLE_BOSS),
        });
        assert.equal(res.ok, true);
        assert.deepEqual(res.security.USERS, [U1]);
        assert.equal(res.security.BOSS, ROLE_BOSS, 'BOSS роли сохранён');
        // Собственный BOSS роли не меняет BOSS роли и её LINKS
        await assert.rejects(
            saveNodeSecurity(team, { post: JSON.stringify({ security: { BOSS: U2 } }), skipNotifications: true, ...as(ROLE_BOSS) }),
            /Доступ запрещён/
        );
        await assert.rejects(
            saveNodeSecurity(team, { post: JSON.stringify({ security: { LINKS: [] } }), skipNotifications: true, ...as(ROLE_BOSS) }),
            /Доступ запрещён/
        );
        await saveNodeSecurity(team, { post: JSON.stringify({ security: { USERS: [U1, U2] } }), skipNotifications: true, ...as(ROLE_BOSS) });
    });
});
