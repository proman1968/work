import '../sources/reactor.js';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { dataDb, closeBaseDb } from '../sources/data/db.js';
import { closeIndexDb } from '../sources/host/index-db.js';
import { createSchedule, toggleSchedule, listSchedules } from '../sources/modules/agent/scheduler.js';
import { getUserActiveTasks, saveNodeSchedule } from '../sources/modules/agent/node-rules.js';
import { MEMBERS, LEVEL } from '../sources/server/access/gateway.js';
import { $server } from '../sources/server/server.js';

const ROOT_CWD = process.cwd();
let tmpDir = '';
let prevWork = null;

function writeFile(rel, content) {
    const full = path.join(tmpDir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, 'utf-8');
}

function writeTask(rel, body) {
    writeFile('PROJECTS/Org/$project/task/' + rel, JSON.stringify(body, null, 2));
}

function roleStorage() {
    return {
        id: 'roleA',
        path: '/PROJECTS/Org/roleA',
        short: '/PROJECTS/Org/roleA',
        type: '$role',
        DATA: { isRole: true, label: 'Роль A' },
        items: Promise.resolve([]),
        constructor: { resolveUid: (p) => p?.session?.uid || '' },
    };
}

describe('глобальная лента активных задач пользователя (user_active_tasks)', () => {
    before(async () => {
        tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'work-user-tasks-'));
        process.chdir(tmpDir);
        prevWork = globalThis.WORK;
        globalThis.WORK = {
            dir: tmpDir,
            real_dir: tmpDir,
            DATA: { users: 'USERS' },
            get_item: async () => null,
            roles: async () => ['BOSS'],
        };
        writeFile('$server/class.js', 'export default { isSystem: true };\n');
        writeFile('$server/$folder/$class/$structure/class.js', 'export default { isStructure: true };\n');
        writeFile('$server/$folder/$class/$structure/$role/class.js', 'export default { isRole: true };\n');
        writeFile('PROJECTS/Org/$project/class.js', `export default {
    label: "Org",
    "#security": { "BOSS": ["U2"] }
};\n`);
        writeFile('PROJECTS/Org/roleA/$role/class.js', `export default {
    label: "Роль A",
    isRole: true,
    "#security": { "USERS": ["U1"] }
};\n`);
        writeFile('USERS/U1/$user/class.js', 'export default { label: "Пользователь 1", isUser: true };\n');
        writeFile('USERS/U2/$user/class.js', 'export default { label: "Пользователь 2", isUser: true };\n');
        writeFile('USERS/U1/$user/task/2026-12-21/201.U1.task', JSON.stringify({
            title: 'В личном кабинете',
            status: 'needs_review',
            authorUid: 'U1',
            updated: 5000,
            created: 1766000000000,
        }));
        const role = '/PROJECTS/Org/roleA';
        writeTask('2026-12-20/101.U1.task', { title: 'Запущенная в роли', status: 'running', authorUid: 'U1', rolePath: role, updated: 3000, created: 1766000000000 });
        writeTask('2026-12-20/102.U1.task', { title: 'Ждёт проверки', status: 'needs_review', authorUid: 'U1', rolePath: role, updated: 2000, created: 1766000000000 });
        writeTask('2026-12-20/103.U1.task', { title: 'Ждёт ответа', status: 'waiting', authorUid: 'U1', rolePath: role, updated: 1000, created: 1766000000000 });
        writeTask('2026-12-20/104.U2.task', { title: 'Чужая активная', status: 'running', authorUid: 'U2', rolePath: role, updated: 9000, created: 1766000000000 });
        writeTask('2026-12-20/105.U1.task', { title: 'Закреплённая готовая', status: 'idle', authorUid: 'U1', rolePath: role, updated: 4000, created: 1766000000000 });
        writeTask('2026-12-20/106.U1.task', { title: 'Проверка и пин', status: 'needs_review', authorUid: 'U1', rolePath: role, updated: 2500, created: 1766000000000 });
        writeTask('2026-12-20/107.U1.task', { title: 'Задача проекта', status: 'running', authorUid: 'U1', updated: 1500, created: 1766000000000 });
        writeTask('2026-12-20/108.U1.task', { title: 'Старая готовая', status: 'idle', authorUid: 'U1', rolePath: role, updated: 500, created: 1766000000000 });
        writeTask('2026-12-20/109.U1.task', { title: 'Задача участника', status: 'running', participants: ['U1'], rolePath: role, updated: 1200, created: 1766000000000 });

        const db = await dataDb('/PROJECTS/Org', tmpDir);
        db.prepare('INSERT INTO task_pins (node_path, task_path, pinned_by, title, created) VALUES (?, ?, ?, ?, ?)')
            .run(role, '/PROJECTS/Org/task/2026-12-20/105.U1.task', 'U1', 'Закреплённая готовая', 10);
        db.prepare('INSERT INTO task_pins (node_path, task_path, pinned_by, title, created) VALUES (?, ?, ?, ?, ?)')
            .run(role, '/PROJECTS/Org/task/2026-12-20/106.U1.task', 'U1', 'Проверка и пин', 11);
        db.prepare('INSERT INTO task_pins (node_path, task_path, pinned_by, title, created) VALUES (?, ?, ?, ?, ?)')
            .run(role, '/PROJECTS/Org/task/2026-12-20/104.U2.task', 'U1', 'Чужая закреплённая', 12);

        const sched1 = await createSchedule({
            uid: 'U1',
            nodePath: role,
            label: 'Ежедневная роль',
            prompt: 'Проверь роль',
            rule: { every: 60 },
        });
        const sched2 = await createSchedule({
            uid: 'U1',
            nodePath: '/PROJECTS/Org',
            label: 'Выключенная',
            prompt: 'Проверь проект',
            rule: { every: 90 },
        });
        await toggleSchedule({ id: sched2.id, enabled: false });
        await createSchedule({
            uid: 'U2',
            nodePath: role,
            label: 'Чужая регулярная',
            prompt: 'Не показывать',
            rule: { every: 120 },
        });
        assert.ok(sched1.id && sched2.id);
    });

    after(async () => {
        closeIndexDb();
        await closeBaseDb('/PROJECTS/Org', tmpDir).catch(() => {});
        await closeBaseDb('', tmpDir).catch(() => {});
        process.chdir(ROOT_CWD);
        try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
        globalThis.WORK = prevWork;
    });

    it('собирает только свои задачи по точкам: порядок групп и задач, пин-дедуп, счётчики без расписаний', async () => {
        const storage = { constructor: { resolveUid: (p) => p?.session?.uid || '' } };
        const res = await getUserActiveTasks(storage, { session: { uid: 'U1' }, uid: 'U2' });
        assert.ok(Array.isArray(res.groups));
        assert.deepEqual(res.groups.map(g => g.pointPath), [
            '/USERS/U1',
            '/PROJECTS/Org/roleA',
            '/PROJECTS/Org',
        ], 'группы: сначала точки с needs_review, затем по свежести');
        assert.equal(res.groups[0].label, 'Личный кабинет');
        assert.equal(res.groups[1].label, 'Роль A');
        assert.equal(res.groups[2].label, 'Org');

        const roleGroup = res.groups[1];
        const rolePaths = roleGroup.tasks.map(t => t.path.split('/').pop());
        assert.deepEqual(rolePaths, [
            '106.U1.task',
            '102.U1.task',
            '101.U1.task',
            '109.U1.task',
            '103.U1.task',
            '105.U1.task',
        ], 'внутри группы: needs_review → running → waiting → закреплённые');
        assert.equal(roleGroup.tasks.find(t => t.path.endsWith('106.U1.task')).pinned, true);
        assert.equal(roleGroup.tasks.find(t => t.path.endsWith('102.U1.task')).pinned, false);
        assert.equal(roleGroup.tasks[0].title, 'Проверка и пин');

        const allPaths = res.groups.flatMap(g => g.tasks.map(t => t.path));
        assert.ok(!allPaths.some(p => p.endsWith('104.U2.task')), 'чужая активная задача не попадает, даже если закреплена');
        assert.ok(!allPaths.some(p => p.endsWith('108.U1.task')), 'готовая незакреплённая не попадает');
        assert.ok(!allPaths.some(p => p.includes('/task/') && p.endsWith('104.U2.task')));
        assert.equal(allPaths.length, new Set(allPaths).size, 'задачи без дублей');

        assert.deepEqual(res.counts, { active: 7, pinned: 2, total: 8 }, 'total без дублей и без расписаний');
        assert.equal(res.pinned.length, 2);
        assert.ok(res.pinned.every(t => t.pinned === true));

        assert.equal(res.schedules.length, 2, 'расписания всех точек владельца, включая выключенные');
        assert.ok(res.schedules.every(s => s.uid === 'U1'), 'чужие расписания не попадают');
        assert.equal(res.schedules.filter(s => s.enabled).length, 1);
        assert.equal(res.schedules.filter(s => !s.enabled).length, 1);
        assert.ok(res.schedules.some(s => s.label === 'Выключенная' && s.enabled === false));
        assert.ok(res.schedules.every(s => typeof s.next === 'number'));
        assert.equal(typeof res.schedules[0].last_error, 'string');
    });

    it('доступ только свои данные: uid из сессии игнорирует uid в параметрах; пустая сессия — пусто', async () => {
        assert.equal(MEMBERS.user_active_tasks, LEVEL.AUTH, 'уровень доступа — AUTH');
        const storage = { constructor: { resolveUid: (p) => p?.session?.uid || '' } };
        const res = await getUserActiveTasks(storage, { session: { uid: 'U1' }, uid: 'U2', post: { uid: 'U2' } });
        assert.ok(res.groups.every(g => !g.tasks.some(t => t.path.endsWith('104.U2.task'))));
        assert.ok(res.schedules.every(s => s.uid === 'U1'));
        const empty = await getUserActiveTasks(storage, { uid: 'U2' });
        assert.deepEqual(empty, { groups: [], pinned: [], schedules: [], approvals: [], counts: { active: 0, pinned: 0, total: 0 } });
    });

    it('мутации расписаний (save/toggle/delete) рассылают WS-событие chat:schedules владельцу', async () => {
        const sent = [];
        const prevSessions = $server.sessions;
        $server.sessions = {
            s1: { $user: { id: 'U1' }, sockets: { a: { ws: { readyState: 1, send: raw => sent.push(JSON.parse(raw)) } } } },
            s2: { $user: { id: 'U2' }, sockets: { b: { ws: { readyState: 1, send: raw => sent.push(JSON.parse(raw)) } } } },
        };
        const storage = roleStorage();
        try {
            const created = await saveNodeSchedule(storage, {
                session: { uid: 'U1', $user: globalThis.WORK },
                skipAuditTask: true,
                post: { label: 'WS расписание', prompt: 'Проверь', rule: { every: 60 } },
            });
            assert.ok(created.id);
            assert.ok(sent.some(e => e.type === 'chat:schedules' && e.action === 'save' && e.uid === 'U1' && e.nodePath === '/PROJECTS/Org/roleA'), 'save разослан');

            sent.length = 0;
            await saveNodeSchedule(storage, {
                session: { uid: 'U1', $user: globalThis.WORK },
                skipAuditTask: true,
                post: { toggle: true, id: created.id, enabled: false },
            });
            assert.ok(sent.some(e => e.type === 'chat:schedules' && e.action === 'toggle' && e.uid === 'U1'), 'toggle разослан');

            sent.length = 0;
            await saveNodeSchedule(storage, {
                session: { uid: 'U1', $user: globalThis.WORK },
                skipAuditTask: true,
                post: { delete: true, id: created.id },
            });
            assert.ok(sent.some(e => e.type === 'chat:schedules' && e.action === 'delete' && e.uid === 'U1'), 'delete разослан');
            const left = await listSchedules({ uid: 'U1' });
            assert.ok(!left.some(s => s.id === created.id), 'расписание удалено');
        }
        finally {
            $server.sessions = prevSessions;
        }
    });
});
