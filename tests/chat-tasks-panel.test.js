import '../sources/reactor.js';
import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDataDb } from '../sources/data/db.js';
import { generateAutoTaskTitle } from '../sources/modules/agent/session.js';
import { getChatTasksPanel, toggleChatTaskPin } from '../sources/modules/agent/node-rules.js';
import { createSchedule, cancelSchedule } from '../sources/modules/agent/scheduler.js';
import { indexDb } from '../sources/host/index-db.js';

describe('chat-tasks-panel: закрепления (task_pins), расписания и генерация заголовка', () => {
    let tmpDir;

    beforeEach(() => {
        tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'work-pins-'));
    });

    afterEach(() => {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    it('generateAutoTaskTitle использует эвристический fallback без classifierModel', async () => {
        const title = await generateAutoTaskTitle({}, 'Пожалуйста, сделай подробный отчёт по продажам за третий квартал и выгрузи таблицу');
        assert.ok(title.length >= 3 && title.length <= 60);
        assert.ok(!/^пожалуйста/i.test(title), 'вводное слово убрано: ' + title);
    });

    it('миграция task_pins в work.db создаёт таблицу и индекс', async () => {
        const db = await openDataDb(path.join(tmpDir, 'test.db'));
        try {
            const tbl = db.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name='task_pins'`).get();
            assert.equal(tbl?.name, 'task_pins');
            db.prepare('INSERT INTO task_pins (node_path, task_path, pinned_by, title, created) VALUES (?, ?, ?, ?, ?)')
                .run('/PROJECTS/Org', '/PROJECTS/Org/task/2026-12-08/1.U1.task', 'U1', 'Тестовая задача', 1000);
            const row = db.prepare('SELECT * FROM task_pins WHERE node_path = ?').get('/PROJECTS/Org');
            assert.equal(row.title, 'Тестовая задача');
            assert.equal(row.pinned_by, 'U1');
        }
        finally {
            db.close();
        }
    });

    it('getChatTasksPanel и toggleChatTaskPin работают с активными, закреплёнными и периодическими задачами', async () => {
        const prevWork = globalThis.WORK;
        const fakeTaskPath = '/PROJECTS/PinOrg/task/2026-12-08/100.U1.task';
        const missingTaskPath = '/PROJECTS/PinOrg/task/2026-12-08/999.U1.task';
        const fakeTasks = new Map([
            [fakeTaskPath, {
                id: '100.U1.task',
                path: fakeTaskPath,
                short: fakeTaskPath,
                ext: 'task',
                async load() {
                    return JSON.stringify({ title: 'Сверка НДС', status: 'waiting', updated: 5000 });
                },
            }],
        ]);
        globalThis.WORK = {
            get_item: async (p) => fakeTasks.get(p) || null,
            roles: async () => ['BOSS'],
        };
        const prevDir = globalThis.WORK.dir;
        const orgStorage = {
            id: 'PinOrg',
            path: '/PROJECTS/PinOrg',
            short: '/PROJECTS/PinOrg',
            type: '$project',
            dir: tmpDir,
            real_dir: tmpDir,
            items: Promise.resolve([]),
            assertAccess: async () => {},
            constructor: { resolveUid: () => 'U1' },
        };
        let schedId = '';
        try {
            // Создаём расписание для этого узла
            await indexDb();
            const sched = await createSchedule({
                uid: 'U1',
                nodePath: '/PROJECTS/PinOrg',
                label: 'Ежедневная сверка',
                prompt: 'Проверь остатки',
                rule: { at: '09:00' },
            });
            schedId = sched.id;

            // Закрепляем живую задачу и несуществующую (должна автоочиститься при чтении)
            await toggleChatTaskPin(orgStorage, { taskPath: fakeTaskPath, pinned: true, session: { uid: 'U1' } });
            await toggleChatTaskPin(orgStorage, { taskPath: missingTaskPath, pinned: true, title: 'Удалённая', session: { uid: 'U1' } });

            const panel = await getChatTasksPanel(orgStorage, { session: { uid: 'U1' } });
            assert.equal(panel.pinned.length, 1, 'битый пин удалился, живой остался');
            assert.equal(panel.pinned[0].path, fakeTaskPath);
            assert.equal(panel.pinned[0].title, 'Сверка НДС');
            assert.equal(panel.pinned[0].status, 'waiting');
            assert.equal(panel.active.length, 1, 'waiting задача попала и в Активные');
            assert.ok(panel.schedules.some(s => s.id === schedId), 'расписание попало в Периодические');
            assert.equal(panel.counts.total, panel.active.length + panel.pinned.length + panel.schedules.length);

            // Открепляем
            await toggleChatTaskPin(orgStorage, { taskPath: fakeTaskPath, pinned: false, session: { uid: 'U1' } });
            const panel2 = await getChatTasksPanel(orgStorage, { session: { uid: 'U1' } });
            assert.equal(panel2.pinned.length, 0);
        }
        finally {
            if (schedId) await cancelSchedule({ uid: 'U1', id: schedId });
            globalThis.WORK = prevWork;
            if (prevDir !== undefined && globalThis.WORK)
                globalThis.WORK.dir = prevDir;
        }
    });
});
