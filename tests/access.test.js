import '../sources/reactor.js';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { FS } from '../sources/server/index.js';
import { $server } from '../sources/server/server.js';
import * as POLICY from '../sources/server/access/policy.js';
import * as REFS from '../sources/server/access/refs.js';
import { closeIndexDb } from '../sources/host/index-db.js';

/**
 * Модель доступа «Точки × Роли × Ленты» (sources/server/access):
 * зона = папка роли (собственная и унаследованная по ~), вне зон — система;
 * ADMIN меняет всё и видит секреты, BOSS видит систему и логи вниз по дереву;
 * остальные пишут только в свою зону где назначены;
 * лента точки — системным ролям целиком, остальным свои записи;
 * лента пользователя открывает то, на что указывает.
 */

let tmp;
let prevCwd;

function write(rel, content) {
    const full = path.join(tmp, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, 'utf-8');
}

const as = (uid, role) => ({ session: { uid }, role });

before(async () => {
    prevCwd = process.cwd();
    tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'work-access-'));
    write('$server/class.js', `export default { label: 'WORK-ACCESS', '#security': { BOSS: ['w1'] } }`);
    write('$server/$folder/class.js', `export default {}`);
    write('$server/$folder/$class/class.js', `export default {}`);
    write('$server/$folder/$file/class.js', `export default {}`);
    write('$server/$folder/$file/$md/class.js', `export default {}`);
    for (const u of ['a1', 'b1', 'w1', 'u1', 'u2', 'c1'])
        write(`USERS/${u}/$user/class.js`, `export default { label: '${u}' }`);
    write('ORG/$class/class.js', `export default { label: 'ORG', ROLES: { WORKER: { label: 'Сотрудник' } }, '#security': { BOSS: ['b1'], WORKER: ['u2'] } }`);
    write('ORG/$class/BOSS/plan.md', '# План руководителя');
    write('ORG/$class/$folder/WORKER/instr.md', '# Инструкция для исполнителей ниже');
    write('ORG/$class/$folder/BOSS/order.md', '# Распоряжение руководителям ниже');
    write('ORG/DEPT/$class/class.js', `export default {
    label: 'DEPT',
    ROLES: { WORKER: { label: 'Сотрудник' }, CUSTOMER: { label: 'Покупатель' } },
    '#security': { WORKER: ['u1'], CUSTOMER: ['c1'] }
}`);
    write('ORG/DEPT/$class/WORKER/work.md', 'рабочий файл');
    write('ORG/DEPT/$class/BOSS/boss.md', 'файл руководителя отдела');
    write('ORG/DEPT/$class/CUSTOMER/price.md', 'прайс');
    write('ORG/DEPT/$class/readme.md', 'о подразделении');
    process.chdir(tmp);
    globalThis.WORK = new $server();
});

after(async () => {
    closeIndexDb();
    process.chdir(prevCwd);
    try { await fsp.rm(tmp, { recursive: true, force: true }); } catch { /* занято */ }
});

describe('policy: чистые правила', () => {
    it('область — первая папка после последнего $-сегмента', () => {
        const roles = ['BOSS', 'WORKER', 'CUSTOMER'];
        assert.deepEqual(POLICY.areaOfPath('/A/$class/WORKER/x.md', '/A', roles), { kind: 'zone', role: 'WORKER' });
        assert.deepEqual(POLICY.areaOfPath('/A/$class/$folder/$class/$structure/BOSS/x.md', '/A', roles), { kind: 'zone', role: 'BOSS' });
        assert.deepEqual(POLICY.areaOfPath('/A/$class/logs/2026-01-01/1.u.logs', '/A', roles), { kind: 'logs' });
        assert.deepEqual(POLICY.areaOfPath('/A/$class/#secret/k.json', '/A', roles), { kind: 'secret' });
        assert.deepEqual(POLICY.areaOfPath('/A/$class/handlers/x.md', '/A', roles), { kind: 'system' });
        assert.deepEqual(POLICY.areaOfPath('/A/plain/x.md', '/A', roles), { kind: 'system' });
        assert.deepEqual(POLICY.areaOfPath('/A/$class/CUSTOMER/p.md', '/A', roles), { kind: 'zone', role: 'CUSTOMER' });
    });

    it('чтение и запись по ролям', () => {
        const R = POLICY.normalizeRoles({ WORKER: {}, CUSTOMER: {}, BUYER: { external: true } });
        const zone = r => ({ kind: 'zone', role: r });
        assert.equal(POLICY.canRead(R.WORKER, zone('WORKER')), true);
        assert.equal(POLICY.canRead(R.WORKER, zone('BOSS')), false);
        assert.equal(POLICY.canRead(R.WORKER, { kind: 'system' }), true);
        assert.equal(POLICY.canRead(R.WORKER, { kind: 'logs' }), false, 'не-BOSS не видит ленту точки');
        assert.equal(POLICY.canRead(R.WORKER, { kind: 'logs' }, { ownEntry: true }), true, 'но видит свои записи');
        assert.equal(POLICY.canRead(R.BOSS, zone('WORKER')), true, 'BOSS видит всё');
        assert.equal(POLICY.canRead(R.BOSS, { kind: 'secret' }), true, 'BOSS видит и секреты');
        assert.equal(POLICY.canRead(R.CUSTOMER, zone('CUSTOMER')), true);
        assert.equal(POLICY.canRead(R.BUYER, { kind: 'files' }), false, 'external-роль не читает файлы точки');
        assert.equal(POLICY.canRead(R.BUYER, { kind: 'system' }), true, 'external-роль читает систему точки');
        assert.equal(POLICY.canWrite(R.WORKER, zone('WORKER'), { local: true }), true);
        assert.equal(POLICY.canWrite(R.WORKER, { kind: 'system' }, { local: true }), false);
        assert.equal(POLICY.canWrite(R.BUYER, { kind: 'files' }, { local: true }), false, 'external-роль не пишет в файлы точки');
        assert.equal(POLICY.canWrite(R.BOSS, zone('BOSS'), { local: false }), true, 'BOSS пишет в своей точке и ниже');
        assert.equal(POLICY.canWrite(R.BOSS, { kind: 'system' }), true);
    });

    it('normalizeRoles: BOSS + прикладные, мусор отбрасывается', () => {
        const R = POLICY.normalizeRoles({ CUSTOMER: { label: 'Покупатель', color: 'green', scope: 'bad', write: 'all' }, lower: {}, BOSS: { label: 'Шеф', principals: ['user', 'node'] } });
        assert.equal(R.CUSTOMER.label, 'Покупатель');
        assert.equal(R.CUSTOMER.color, 'green');
        assert.equal(R.CUSTOMER.scope, undefined, 'полей поведения больше нет');
        assert.deepEqual(R.CUSTOMER.principals, ['user', 'node']);
        assert.equal(R.BOSS.label, 'Шеф');
        assert.deepEqual(R.BOSS.principals, ['user'], 'системная роль BOSS — только пользователи');
        assert.equal(R.lower, undefined);
        assert.ok(POLICY.isSystemRole('BOSS') && !POLICY.isSystemRole('WORKER') && !POLICY.isSystemRole('CUSTOMER'));
    });
});

describe('ядро: canSee / canWrite по модели', () => {
    it('прикладная роль видит систему, свою зону и унаследованную зону, но не зону BOSS', async () => {
        const dept = await WORK.get_item('/ORG/DEPT');
        const meta = dept.meta_folder;
        const p = as('u1');
        assert.equal(await dept.canSee(await meta.get_item('WORKER/work.md'), p), true);
        assert.equal(await dept.canSee(await meta.get_item('readme.md'), p), true, 'система точки');
        assert.equal(await dept.canSee(await meta.get_item('BOSS/boss.md'), p), false, 'зона BOSS закрыта');
        assert.equal(await dept.canSee(await meta.get_item('CUSTOMER/price.md'), p), false, 'зона CUSTOMER закрыта');
        const instr = await WORK.get_item('/ORG/DEPT/$class/$folder/WORKER/instr.md');
        assert.ok(instr, 'инструкция из $folder/WORKER вышестоящего класса видна по наследованию');
        assert.equal(await dept.canSee(instr, p), true, 'видит унаследованную зону WORKER');
        const order = await WORK.get_item('/ORG/DEPT/$class/$folder/BOSS/order.md');
        assert.equal(await dept.canSee(order, p), false, 'унаследованная зона BOSS закрыта');
    });

    it('BOSS вышестоящей точки видит и меняет всё ниже по дереву', async () => {
        const dept = await WORK.get_item('/ORG/DEPT');
        const org = await WORK.get_item('/ORG');
        assert.deepEqual(await dept.roles(as('b1')), ['BOSS'], 'BOSS наследуется вниз');
        assert.equal(await dept.canSee(await dept.meta_folder.get_item('WORKER/work.md'), as('b1')), true);
        const deptBoss = await dept.meta_folder._get_next_item('BOSS', FS.$folder);
        assert.equal(await dept.canWrite(deptBoss, as('b1', 'BOSS')), true, 'BOSS родителя управляет и дочерним отделом');
        const orgBoss = await org.meta_folder._get_next_item('BOSS', FS.$folder);
        assert.equal(await org.canWrite(orgBoss, as('b1', 'BOSS')), true, 'в ORG назначен');
        const orgDist = await org.meta_folder.get_item('$folder/BOSS/order.md');
        assert.equal(await org.canWrite(orgDist, as('b1', 'BOSS')), true, 'распределяемый слой $folder/BOSS — тоже своя зона');
    });

    it('прикладная роль вышестоящей точки не видит нижестоящую (роли действуют в своей точке)', async () => {
        const dept = await WORK.get_item('/ORG/DEPT');
        assert.deepEqual(await dept.roles(as('u2')), []);
        assert.equal(await dept.canSee(await dept.meta_folder.get_item('readme.md'), as('u2')), false);
    });

    it('BOSS корня WORK (он же $structure) пишет в системные пути своей точки, обычная роль — нет', async () => {
        // Корень WORK — это $server, наследник $structure, поэтому BOSS корня обязан проходить
        // туда, куда пишется .task промпта с корня (/$server/task), и системные пути /$server.
        const L = FS.$class.ACCESS_LEVEL;
        const task = await WORK.meta_folder._get_next_item('task', FS.$folder);
        assert.deepEqual(await WORK.roles(as('w1')), ['BOSS'], 'w1 назначен BOSS корня в $server/class.js');
        assert.equal(await WORK.canWrite(task, as('w1', 'BOSS')), true, 'BOSS корня пишет в /$server/task');
        await WORK.assertAccess({ ...as('w1', 'BOSS'), filename: 'prompt.task' }, L.WRITE, task);
        await WORK.assertAccess(as('w1', 'BOSS'), L.WRITE, WORK);
        assert.equal(await WORK.canWrite(task, as('u1', 'WORKER')), false, 'обычная роль не пишет в системные метаданные корня');
        await assert.rejects(
            WORK.assertAccess({ ...as('u1', 'WORKER'), filename: 'prompt.task' }, L.WRITE, task),
            /Доступ запрещён/,
        );
        await assert.rejects(
            WORK.assertAccess({ ...as('w1', 'WORKER'), filename: 'prompt.task' }, L.WRITE, task),
            /Доступ запрещён/,
            'принудительный role=WORKER не обходит ограничения системных путей',
        );
    });

    it('work_zone через шлюз: возвращает единое хранилище точки, рабочие файлы доступны на запись, а системные метаданные защищены от не-BOSS', async () => {
        const { invoke, canRead } = await import('../sources/server/access/gateway.js');
        const dept = await WORK.get_item('/ORG/DEPT');
        const storage = await invoke(dept, 'work_zone', { role: 'WORKER', session: { uid: 'u1' } });
        assert.equal(storage.path, dept.storage_folder.path, 'work_zone возвращает единое хранилище (meta_folder) без подпапки роли');
        assert.equal(await canRead(storage, { session: { uid: 'u1' } }), true);
        // Сотрудник может сохранять обычные файлы в общее хранилище подразделения
        assert.equal(await dept.canWrite(storage, { ...as('u1', 'WORKER'), filename: 'contract.docx', folder: 'docx' }), true);
        // Но НЕ может менять системные метаданные (class.js, readme.md, $folder/..., handlers/..., #secret/...)
        assert.equal(await dept.canWrite(storage, { ...as('u1', 'WORKER'), filename: 'class.js' }), false, 'не-BOSS не может менять class.js');
        assert.equal(await dept.canWrite(storage, { ...as('u1', 'WORKER'), filename: 'readme.md' }), false, 'не-BOSS не может менять системный readme.md');
        assert.equal(await dept.canWrite(storage, { ...as('u1', 'WORKER'), folder: '$folder', filename: 'class.js' }), false, 'не-BOSS не может менять слои $folder');
        assert.equal(await dept.canWrite(storage, { ...as('u1', 'WORKER'), folder: 'handlers', filename: 'hack.js' }), false, 'не-BOSS не может писать в handlers');
        assert.equal(await dept.canWrite(storage, { ...as('u1', 'WORKER'), folder: '#secret', filename: 'k.json' }), false, 'не-BOSS не может писать в #secret');
    });

    it('прикладная роль CUSTOMER: назначение, зона, запись', async () => {
        const dept = await WORK.get_item('/ORG/DEPT');
        const declared = await dept.declared_roles;
        assert.ok(declared.CUSTOMER, 'роль объявлена в ROLES class.js');
        assert.deepEqual(await dept.roles(as('c1')), ['CUSTOMER']);
        const price = await dept.meta_folder.get_item('CUSTOMER/price.md');
        assert.equal(await dept.canSee(price, as('c1')), true);
        assert.equal(await dept.canSee(await dept.meta_folder.get_item('WORKER/work.md'), as('c1')), false);
        const zone = await dept.work_zone({ role: 'CUSTOMER' });
        assert.equal(await dept.canWrite(zone, as('c1', 'CUSTOMER')), true);
        const members = await dept.members({ role: 'CUSTOMER' });
        assert.deepEqual(members.map(u => u.id), ['c1']);
    });

    it('лента открывает то, на что указывает запись', async () => {
        const dept = await WORK.get_item('/ORG/DEPT');
        const boss = await dept.meta_folder.get_item('BOSS/boss.md');
        assert.equal(await dept.canSee(boss, as('u1')), false);
        await REFS.addRow('u1', { time: Date.now(), path: boss.path });
        assert.equal(await dept.canSee(boss, as('u1')), true, 'после записи в ленте u1');
        assert.equal(await dept.canSee(boss, as('c1')), false, 'другим — нет');
    });

    it('лента точки: USER видит только свои записи, BOSS — все', async () => {
        const dept = await WORK.get_item('/ORG/DEPT');
        write('ORG/DEPT/$class/logs/2026-01-01/1.x.logs', JSON.stringify({ time: 1, sender: 'u1', content: 'моё' }));
        write('ORG/DEPT/$class/logs/2026-01-01/2.x.logs', JSON.stringify({ time: 2, sender: 'zz', content: 'чужое' }));
        dept.reset();
        dept.meta_folder.reset();
        const mine = await WORK.get_item('/ORG/DEPT/$class/logs/2026-01-01/1.x.logs');
        const other = await WORK.get_item('/ORG/DEPT/$class/logs/2026-01-01/2.x.logs');
        assert.equal(await dept.canSee(mine, as('u1')), true);
        assert.equal(await dept.canSee(other, as('u1')), false);
        assert.equal(await dept.canSee(other, as('b1')), true);
    });

    it('save_message: нельзя вложить то, чего не видишь', async () => {
        const dept = await WORK.get_item('/ORG/DEPT');
        const secret = '/ORG/$class/BOSS/plan.md';
        await assert.rejects(
            dept.save_message({ ...as('u1', 'WORKER'), message: 'смотри', includes: [secret] }),
            /Доступ запрещён/,
        );
    });

    it('документооборот подразделения: изоляция ленты по узлу, chatSource = this.path, запрет свалки в /USERS и адресация получателям', async () => {
        const dept = await WORK.get_item('/ORG/DEPT');
        const u1Cab = await WORK.get_item('/USERS/u1');
        const u2Cab = await WORK.get_item('/USERS/u2');

        // 1. chatSource всегда возвращает сам открытый узел (без подмены на /USERS/<uid>)
        assert.equal(await dept.chatSource(as('u1', 'WORKER')), '/ORG/DEPT', 'WORKER -> лента подразделения');
        assert.equal(await dept.chatSource(as('b1', 'BOSS')), '/ORG/DEPT', 'BOSS -> лента подразделения');
        assert.equal(await dept.chatSource({ ...as('b1', 'BOSS'), local: true }), '/ORG/DEPT', 'BOSS с local: true -> лог подразделения');

        // 2. Отправка сообщения в подразделении с получателем u2 пишет в подразделение и получателю u2,
        //    НЕ сваливая копию в личный кабинет автора u1
        const msg = 'Документ согласован #' + Date.now();
        await dept.save_message({ ...as('u1', 'WORKER'), message: msg, receivers: ['u2'] });

        const deptRowsLocal = await dept.read_log_bodies({ role: 'BOSS', session: { uid: 'b1' }, local: true });
        const deptRowsBossDialog = await dept.read_log_bodies({ role: 'BOSS', session: { uid: 'b1' }, feedMode: 'dialog' });
        const u1Rows = await u1Cab.read_log_bodies({ session: { uid: 'u1' } });
        const u2Rows = await u2Cab.read_log_bodies({ session: { uid: 'u2' } });

        assert.ok(deptRowsLocal.some(r => r.content === msg && r.sender === 'u1'), 'в Местном логе подразделения запись видна');
        assert.ok(!deptRowsBossDialog.some(r => r.content === msg), 'в личном Диалоге BOSS чужая запись u1 не мешается');
        assert.ok(!u1Rows.some(r => r.content === msg), 'запись подразделения НЕ сваливается в личный кабинет автора u1');
        assert.ok(u2Rows.some(r => r.content === msg && r.sender === 'u1' && r.receivers?.includes('u2')), 'прямому получателю u2 запись доставлена');

        // 3. При просмотре чужого профиля /USERS/u2 пользователь u1 не видит приватные записи u2
        await u2Cab.save_message({ ...as('u2', 'WORKER'), message: 'Личная заметка u2 #' + Date.now() });
        const visibleForU1OnU2 = await u2Cab.read_log_bodies({ session: { uid: 'u1' } });
        assert.ok(!visibleForU1OnU2.some(r => String(r.content || '').startsWith('Личная заметка u2')), 'чужой пользователь не видит личные заметки владельца профиля');
    });
});

describe('RAG: проекции точки', () => {
    it('документы слоёв видны по виртуальному пути; зоны фильтруются ролью', async () => {
        const store = await import('../sources/modules/rag/store.js');
        const { scopeDocs, invalidateLayers } = await import('../sources/modules/rag/scope.js');
        await store.open();
        const put = (p) => store.upsertDoc({ path: p, kind: 'file', hash: 'h:' + p, mtime: 1, class_dir: '', title: p });
        put('/ORG/$class/$folder/WORKER/instr.md');
        put('/ORG/$class/$folder/BOSS/order.md');
        put('/ORG/DEPT/$class/WORKER/work.md');
        put('/ORG/DEPT/$class/BOSS/boss.md');
        put('/ORG/DEPT/$class/readme.md');
        invalidateLayers();
        const dept = await WORK.get_item('/ORG/DEPT');
        const declared = await dept.declared_roles;
        const workerDocs = await scopeDocs(dept, declared.WORKER, 'u1');
        const vpaths = workerDocs.map(d => d.virtual).sort();
        assert.ok(vpaths.includes('/ORG/DEPT/$class/WORKER/work.md'), 'своя зона');
        assert.ok(vpaths.includes('/ORG/DEPT/$class/readme.md'), 'система');
        assert.ok(vpaths.includes('/ORG/DEPT/$class/$folder/WORKER/instr.md'), 'унаследованная зона — виртуальный путь в точке');
        assert.ok(!vpaths.some(p => p.includes('/BOSS/')), 'зоны BOSS нет');
        const bossDocs = await scopeDocs(dept, declared.BOSS, 'b1');
        assert.ok(bossDocs.some(d => d.virtual.endsWith('/BOSS/boss.md')));
    });
});

describe('RAG: чанкер', () => {
    it('разделы по заголовкам, размер и перекрытие', async () => {
        const { chunkText } = await import('../sources/modules/rag/chunker.js');
        const para = 'Предложение номер один. '.repeat(20);
        const text = '# Раздел\n\n' + para + '\n\n' + para + '\n\n## Подраздел\n\nКороткий текст подраздела для проверки.';
        const chunks = chunkText(text, { max: 300, overlap: 50, min: 10 });
        assert.ok(chunks.length >= 3);
        assert.ok(chunks.every(c => c.text.length <= 360), 'размер с учётом перекрытия');
        assert.equal(chunks[0].heading, 'Раздел');
        assert.equal(chunks.at(-1).heading, 'Раздел › Подраздел');
        assert.ok(chunks.every(c => c.start >= 0 && c.end > c.start));
    });
});
