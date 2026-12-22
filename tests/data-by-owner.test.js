/**
 * Системное владение объектами классов данных (byOwner + owner):
 * миграция owner = author, фильтрация «только свои» для обычного пользователя,
 * запрет подмены владельца, передача владельца BOSS/админом и ролью с scope 'all',
 * scope: 'own' ссылок рабочих мест также проверяет owner.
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
import * as LINKS from '../sources/server/access/links.js';
import { closeIndexDb } from '../sources/host/index-db.js';
import { closeDataDb, openDataDb, migrate, MIGRATIONS } from '../sources/data/db.js';
import { scopeGrants, entryGrants, entryCond, hasExplicitAllScope } from '../sources/data/scope.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const ADMIN = 'SA000000000001', U1 = 'SN000000000001', U2 = 'SJ000000000001', M1 = 'SS000000000001', NOBODY = 'SM000000000001';
let tmp, prev;
const as = uid => ({ session: { uid, principal: { kind: 'user', id: uid } } });
const NOTES = '/DATA/CATALOGS/NOTES';
const OWNED = '/DATA/CATALOGS/OWNED';

function write(rel, content) {
    const full = path.join(tmp, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, 'utf-8');
}
const copy = rel => {
    if (rel === 'DATA/$domain/class.js') {
        write(rel, `export default { label: 'Данные' }`);
        return;
    }
    const src = rel.startsWith('DATA/') ? 'PLUGINS/Accounting/' + rel.slice(5) : rel;
    write(rel, fs.readFileSync(path.join(ROOT, src), 'utf-8'));
};
const cls = (rel, type, body) => write(`${rel}/${type}/class.js`, `export default ${body}`);
const item = p => WORK.get_item(p);
const ids = res => res.items.map(o => o.id).sort();

const LINKS_USER = `[
    { id: '${NOTES}', access: 'delete' },
    { id: '${OWNED}', access: 'delete', scope: 'own' },
    { id: '/DATA/CATALOGS/SUBJECTS', access: 'read', scope: 'all' }]`;

before(async () => {
    prev = process.cwd();
    delete process.env.WORK_DEV;
    tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'work-data-by-owner-'));
    write('$server/class.js', `export default { label: 'WORK', '#security': { BOSS: ['${ADMIN}'] } }`);
    for (const p of ['$server/$folder', '$server/$folder/$class', '$server/$folder/$file'])
        write(p + '/class.js', 'export default {}');
    write('$server/$folder/$class/$structure/class.js', `export default { isStructure: true }`);
    write('$server/$folder/$class/$structure/$project/class.js', `export default { isProject: true, db: true }`);
    write('$server/$folder/$class/$structure/$role/class.js', `export default { isRole: true }`);
    for (const uid of [ADMIN, U1, U2, M1, NOBODY])
        write(`USERS/${uid}/$user/class.js`, `export default { label: '${uid}' }`);
    copy('DATA/$domain/class.js');
    copy('DATA/CATALOGS/$catalog/$folder/$class/$data/$catalog/class.js');
    cls('BASE/ORG', '$structure', `{ label: 'Орг' }`);
    cls('BASE/ORG/u1', '$role', `{ label: 'U1', '#security': { USERS: ['${U1}'], LINKS: ${LINKS_USER} } }`);
    cls('BASE/ORG/u2', '$role', `{ label: 'U2', '#security': { USERS: ['${U2}'], LINKS: ${LINKS_USER} } }`);
    cls('BASE/ORG/allview', '$role', `{ label: 'Полный обзор', '#security': { USERS: ['${M1}'], LINKS: [{ id: '${NOTES}', access: 'delete', scope: 'all' }] } }`);
    cls('DATA/CATALOGS', '$catalog', `{ label: 'Справочники' }`);
    cls('DATA/CATALOGS/SUBJECTS', '$catalog', `{ label: 'Субъекты', METADATA: { FIELDS: [{ id: 'name', required: true }] } }`);
    cls('DATA/CATALOGS/NOTES', '$catalog', `{ label: 'Заметки', byOwner: true, METADATA: { FIELDS: [{ id: 'name', required: true }] } }`);
    cls('DATA/CATALOGS/OWNED', '$catalog', `{ label: 'Свои по ссылке', METADATA: { FIELDS: [{ id: 'name', required: true }] } }`);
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
    try { await fsp.rm(tmp, { recursive: true, force: true }); } catch { /* windows */ }
});

describe('byOwner: миграция и права', () => {
    it('миграция 11: колонка owner и бэкфилл owner = author', async () => {
        const { DatabaseSync } = await import('node:sqlite');
        const db = new DatabaseSync(':memory:');
        for (const m of MIGRATIONS.slice(0, 10))
            db.exec(m);
        db.exec('PRAGMA user_version = 10');
        db.prepare("INSERT INTO objects (id, cid, status, time, author, version, created, updated, body) VALUES ('o1', '/D', 'active', 1, 'u1', 1, 1, 1, '{}')").run();
        migrate(db);
        const row = db.prepare("SELECT owner, author FROM objects WHERE id = 'o1'").get();
        assert.equal(row.owner, 'u1', 'owner существующих объектов = author');
        assert.equal(row.author, 'u1');
        const cols = db.prepare('PRAGMA table_info(objects)').all().map(c => c.name);
        assert.ok(cols.includes('owner'));
        db.close();
    });

    it('scope: own в ссылках проверяет owner (а не только author)', async () => {
        const db = await openDataDb(':memory:');
        const { syncClasses } = await import('../sources/data/classes.js');
        syncClasses(db, [
            ['/BASE/N', '$structure', 'N'], ['/D/OPS', '$operation', 'Операции'],
        ].map(([p, type, label]) => ({ cid: p, path: p, type, label, own: {} })));
        const op = { cid: '/D/OPS', path: '/D/OPS', type: '$operation' };
        const link = x => ({ structure: '/BASE/N', place: 'sales', id: '/D/OPS', access: 'write', scope: null, relation: 'member', places: ['sales'], ...x });
        assert.deepEqual(scopeGrants(db, op, [link({ scope: 'own' })], { uid: 'u' }), [{ owner: 'u' }]);
        db.close();
    });

    let n1, n2, adminNote;

    it('создание: обычный пользователь получает owner = uid, даже если передал чужого; админ может назначить owner', async () => {
        const notes = await item(NOTES);
        n1 = await invoke(notes, 'db_create', { post: { name: 'Заметка 1' }, owner: U2, ...as(U1) });
        n2 = await invoke(notes, 'db_create', { post: { name: 'Заметка 2' }, ...as(U2) });
        assert.equal(n1.owner, U1, 'обычный пользователь не может подменить owner при создании');
        assert.equal(n1.author, U1);
        assert.equal(n2.owner, U2);
        adminNote = await invoke(notes, 'db_create', { post: { name: 'Заметка админа' }, owner: U1, ...as(ADMIN) });
        assert.equal(adminNote.owner, U1, 'BOSS/админ может задать владельца');
        assert.equal(adminNote.author, ADMIN);
    });

    it('выборка и чтение: byOwner показывает только свои объекты; BOSS/админ и scope: all видят все', async () => {
        const notes = await item(NOTES);
        assert.deepEqual(ids(await invoke(notes, 'db_query', as(U1))), [n1.id, adminNote.id].sort(), 'U1 видит свои (в т.ч. назначенную админом)');
        assert.deepEqual(ids(await invoke(notes, 'db_query', as(U2))), [n2.id], 'U2 видит только свои');
        assert.deepEqual(ids(await invoke(notes, 'db_query', as(ADMIN))), [n1.id, n2.id, adminNote.id].sort(), 'BOSS/админ видит все');
        await assert.rejects(invoke(notes, 'db_read', { id: n2.id, ...as(U1) }), /не найден/);
        const allView = await invoke(notes, 'db_query', as(M1));
        assert.deepEqual(ids(allView), [n1.id, n2.id, adminNote.id].sort(), 'роль с явным scope all видит все объекты byOwner');
        assert.equal((await invoke(notes, 'db_scope', as(M1))).canAssignOwner, true, 'db_scope: роль scope all может назначать владельца');
        assert.equal((await invoke(notes, 'db_scope', as(U1))).canAssignOwner, false, 'db_scope: обычный пользователь не назначает владельца');
        await assert.rejects(invoke(notes, 'db_query', as(NOBODY)), /Доступ запрещён/, 'пользователь без ссылок доступа не получает');
    });

    it('изменение: обычный пользователь не меняет owner; админ передаёт владельца', async () => {
        const notes = await item(NOTES);
        const upd = await invoke(notes, 'db_update', { id: n1.id, post: { name: 'Заметка 1 (правка)' }, owner: U2, ...as(U1) });
        assert.equal(upd.owner, U1, 'клиент не может передать owner');
        assert.equal(upd.body.name, 'Заметка 1 (правка)');
        await assert.rejects(invoke(notes, 'db_update', { id: n2.id, post: { name: 'чужая' }, ...as(U1) }), /не найден/);
        const moved = await invoke(notes, 'db_update', { id: n1.id, post: {}, owner: U2, ...as(ADMIN) });
        assert.equal(moved.owner, U2, 'админ передал владельца U2');
        assert.deepEqual(ids(await invoke(notes, 'db_query', as(U1))), [adminNote.id], 'U1 больше не видит переданную заметку');
        assert.deepEqual(ids(await invoke(notes, 'db_query', as(U2))), [n2.id, n1.id].sort(), 'U2 теперь видит свою новую заметку');
        await assert.rejects(invoke(notes, 'db_delete', { id: n1.id, ...as(U1) }), /не найден/);

        // Роль с явным scope: 'all' и правом записи может передать владельца и создать объект на другого
        const back = await invoke(notes, 'db_update', { id: n1.id, post: {}, owner: U1, ...as(M1) });
        assert.equal(back.owner, U1, 'роль со scope all передала владельца обратно U1');
        const byM1 = await invoke(notes, 'db_create', { post: { name: 'От роли all' }, owner: U2, ...as(M1) });
        assert.equal(byM1.owner, U2, 'роль со scope all создала объект с заданным владельцем');
        assert.ok(ids(await invoke(notes, 'db_query', as(U1))).includes(n1.id));
        assert.ok(!ids(await invoke(notes, 'db_query', as(U2))).includes(n1.id));
    });

    it('byOwner: проводки и отчёты фильтруются по владельцу операции (entryCond не смотрит на e.author)', () => {
        const grants = entryGrants([{ owner: 'u1' }], 'operation');
        const [sql, args] = entryCond(grants);
        assert.match(sql, /EXISTS \(SELECT 1 FROM objects x WHERE x\.id = e\.op_id AND x\.owner = \?\)/);
        assert.doesNotMatch(sql, /\be\.author\b/, 'автор проводки/операции не даёт видимости чужой операции');
        assert.deepEqual(args, ['u1']);
    });

    it('hasExplicitAllScope: только явный scope all/admin с нужным уровнем (не обычный справочный default)', async () => {
        const db = await openDataDb(':memory:');
        const { syncClasses } = await import('../sources/data/classes.js');
        syncClasses(db, [
            ['/BASE/N', '$structure', 'N'], ['/D/OPS', '$operation', 'Операции'], ['/D/OPS/SALE', '$operation', 'Продажа'],
        ].map(([p, type, label]) => ({ cid: p, path: p, type, label, own: {} })));
        const op = { cid: '/D/OPS', path: '/D/OPS', type: '$operation' };
        const link = x => ({ structure: '/BASE/N', place: 'sales', id: '/D/OPS', access: 'write', scope: null, relation: 'member', places: ['sales'], ...x });
        assert.equal(hasExplicitAllScope(db, op, [link()], 'write'), false, 'без scope — не даёт менять владельца');
        assert.equal(hasExplicitAllScope(db, op, [link({ scope: 'all' })], 'write'), true);
        assert.equal(hasExplicitAllScope(db, op, [link({ scope: 'all', access: 'read' })], 'write'), false, 'нужен уровень записи');
        assert.equal(hasExplicitAllScope(db, op, [link({ relation: 'admin' })], 'read'), true);
        assert.equal(hasExplicitAllScope(db, op, [link({ id: '/D/OPS/SALE', scope: 'all' })], 'read'), true, 'ссылка scope all на дочернюю ветку тоже даёт право владельца');
        db.close();
    });

    it('форма объектов: смена владельца (scope all) делает форму dirty и сохраняется через db_update', async () => {
        globalThis.ODA ??= def => def;
        const mod = (await import('../$server/$folder/$class/$data/handlers/pages/form/objects/$handler/class.js')).default;
        const notes = await item(NOTES);
        const fetchAs = uid => (m, p = {}, post) => invoke(notes, m, {
            ...Object.fromEntries(Object.entries(p).map(([k, v]) => [k, String(v)])),
            ...(post !== undefined ? { post: JSON.stringify(post) } : {}),
            ...as(uid),
        });
        const h = Object.create(mod.component || mod);
        h.$item = { fetch: fetchAs(M1) };
        h._notifyForm = () => {};
        h._dirtyTick = 0;
        await h.loadSchema();
        await h.loadScope();
        assert.equal(h.byOwner, true, 'форма знает режим byOwner');
        assert.equal(h.scopeAll, true, 'роль scope all — полный обзор');
        const row = await fetchAs(M1)('db_read', { id: n1.id });
        h.editing = h.rowOf(row);
        h.snapshot();
        assert.equal(h.isDirty(), false);
        h.setOwner(U2);
        assert.equal(h.ownerValue, U2);
        assert.equal(h.isDirty(), true, 'смена владельца делает форму dirty');
        const saved = await h.save();
        assert.equal(saved, true, h.error || '');
        assert.equal(h.editing.owner, U2, 'владелец сохранён через db_update');
        assert.equal(h.isDirty(), false);
        // Обычный пользователь не может назначить владельца через редактор
        const h2 = Object.create(mod.component || mod);
        h2.$item = { fetch: fetchAs(U1) };
        h2._notifyForm = () => {};
        h2._dirtyTick = 0;
        await h2.loadSchema();
        await h2.loadScope();
        assert.equal(h2.canAssignOwner, false, 'обычный пользователь не назначает владельца');
        // UI берёт право на владельца из db_scope.canAssignOwner (в т. ч. scope all на ветке, когда all === false)
        const h3 = Object.create(mod.component || mod);
        h3.$item = { fetch: async (m) => (m === 'db_scope' ? { all: false, byOwner: true, canAssignOwner: true, units: [], contexts: [] } : null) };
        h3._notifyForm = () => {};
        h3._dirtyTick = 0;
        h3.editing = { id: 'x', owner: U1 };
        await h3.loadScope();
        assert.equal(h3.canAssignOwner, true, 'canAssignOwner из db_scope включает выбор владельца в форме');
        // вернуть владельца U1 (для следующих проверок)
        await invoke(notes, 'db_update', { id: n1.id, post: {}, owner: U1, ...as(ADMIN) });
    });

    it('без byOwner: scope own ссылки тоже фильтрует по owner', async () => {
        const owned = await item(OWNED);
        const o1 = await invoke(owned, 'db_create', { post: { name: 'Своя' }, ...as(U1) });
        const o2 = await invoke(owned, 'db_create', { post: { name: 'Чужая' }, ...as(U2) });
        assert.equal(o1.owner, U1);
        assert.deepEqual(ids(await invoke(owned, 'db_query', as(U1))), [o1.id]);
        assert.deepEqual(ids(await invoke(owned, 'db_query', as(U2))), [o2.id]);
    });
});
