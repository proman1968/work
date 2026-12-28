import '../sources/reactor.js';
import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDataDb, closeBaseDb } from '../sources/data/db.js';
import { dbForThreadStorage } from '../sources/server/chat-threads.js';
import { generateAutoTaskTitle, isConversationalFillerTitle, needsTaskTitleBackfill, cleanTaskTitle, resolveTaskDisplayTitle, setTaskTitle } from '../sources/modules/agent/session.js';
import { getChatTasksPanel, toggleChatTaskPin, syncTaskPinTitle } from '../sources/modules/agent/node-rules.js';
import { metaTools } from '../sources/modules/agent/tools/meta.js';
import { toolGroupOf } from '../sources/modules/agent/tools/tool-groups.js';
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
            dir: tmpDir,
            real_dir: tmpDir,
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
            const panelSched = panel.schedules.find(s => s.id === schedId);
            assert.ok(typeof panelSched.next === 'number' && panelSched.next > 0, 'next расписания в панели — число мс > 0 (не NaN)');
            assert.equal(typeof panelSched.last_error, 'string', 'last_error отдаётся строкой (snake_case для UI)');
            assert.ok(typeof sched.next === 'number' && sched.next > 0, 'createSchedule отдаёт next числом мс');
            assert.equal(panel.counts.total, panel.active.length + panel.pinned.length + panel.schedules.length);

            // Открепляем
            await toggleChatTaskPin(orgStorage, { taskPath: fakeTaskPath, pinned: false, session: { uid: 'U1' } });
            const panel2 = await getChatTasksPanel(orgStorage, { session: { uid: 'U1' } });
            assert.equal(panel2.pinned.length, 0);
        }
        finally {
            if (schedId) await cancelSchedule({ uid: 'U1', id: schedId });
            await closeBaseDb('/PROJECTS/PinOrg', tmpDir).catch(() => {});
            globalThis.WORK = prevWork;
            if (prevDir !== undefined && globalThis.WORK)
                globalThis.WORK.dir = prevDir;
        }
    });

    it('set_task_title в стартовом ядре, распознаёт фразы-филлеры и синхронизирует task_pins', async () => {
        const setTool = metaTools.find(t => t.name === 'set_task_title');
        assert.ok(setTool, 'инструмент set_task_title присутствует в metaTools');
        assert.equal(setTool.planSafe, true);
        assert.equal(toolGroupOf('set_task_title'), null, 'set_task_title всегда в стартовом ядре');
        assert.equal(cleanTaskTitle('«Выгрузка базы 1С».'), 'Выгрузка базы 1С');
        assert.equal(isConversationalFillerTitle('Да, попробую'), true);
        assert.equal(isConversationalFillerTitle('Хорошо, продолжайте! 😊'), true);
        assert.equal(isConversationalFillerTitle('Хорошо, продолжу'), true);
        assert.equal(isConversationalFillerTitle('Хорошо, продолжим обсуждение...'), true);
        assert.equal(isConversationalFillerTitle('Конечно, вот продолжение'), true);
        assert.equal(isConversationalFillerTitle('Выгрузка остатков 1С'), false);
        assert.equal(isConversationalFillerTitle('скачай базу 1С'), false);
        assert.equal(resolveTaskDisplayTitle({
            title: 'Хорошо, продолжим обсуждение...',
            name: 'скачай базу 1С',
            items: [{ type: 'user', content: 'скачай базу 1С' }, { type: 'assistant', content: 'Понял, остановился.' }],
        }), 'скачай базу 1С');
        assert.equal(resolveTaskDisplayTitle({
            title: 'Хорошо, продолжу',
            items: [
                { type: 'user', content: 'Проверь начисления по сотрудникам в 1С' },
                { type: 'assistant', content: 'Готово' },
                { type: 'user', content: 'Хорошо, продолжай' },
            ],
        }), 'Проверь начисления по сотрудникам в 1С');
        assert.equal(needsTaskTitleBackfill({
            title: 'Да, попробую',
            items: [{ type: 'user', content: 'Да, попробую' }, { type: 'assistant', content: 'Вот карта объектов 1С' }],
        }), true);
        assert.equal(needsTaskTitleBackfill({
            title: 'Хорошо, продолжим обсуждение...',
            titleByAgent: true,
            items: [{ type: 'user', content: 'скачай базу 1С' }, { type: 'assistant', content: 'Понял, остановился.' }],
        }), true);
        assert.equal(needsTaskTitleBackfill({
            title: 'Анализ базы 1С',
            titleByAgent: true,
            items: [{ type: 'user', content: 'Да, попробую' }, { type: 'assistant', content: 'Вот карта объектов 1С' }],
        }), false);

        const rejectedFiller = await setTaskTitle(null, 'Хорошо, продолжу', null, { byAgent: true });
        assert.equal(rejectedFiller.ok, false, 'агент не может поставить разговорную отписку заголовком');

        const llmTitle = await generateAutoTaskTitle({
            classifierModel: async () => null,
            resolveLlm: async () => ({
                async *stream() {
                    yield '«Сверка начислений по сотрудникам»';
                },
            }),
        }, 'Да, попробую');
        assert.equal(llmTitle, 'Сверка начислений по сотрудникам');

        const prevWork = globalThis.WORK;
        const fakeTaskPath = '/PROJECTS/PinSyncOrg/task/2026-12-09/200.U1.task';
        let currentTitle = 'Да, попробую';
        const orgStorage = {
            id: 'PinSyncOrg',
            path: '/PROJECTS/PinSyncOrg',
            short: '/PROJECTS/PinSyncOrg',
            type: '$project',
            dir: tmpDir,
            real_dir: tmpDir,
            items: Promise.resolve([]),
            assertAccess: async () => {},
            constructor: { resolveUid: () => 'U1' },
        };
        globalThis.WORK = {
            dir: tmpDir,
            real_dir: tmpDir,
            get_item: async (p) => {
                if (p === '/PROJECTS/PinSyncOrg') return orgStorage;
                if (p === fakeTaskPath) {
                    return {
                        id: '200.U1.task',
                        path: fakeTaskPath,
                        short: fakeTaskPath,
                        ext: 'task',
                        async load() {
                            return JSON.stringify({ title: currentTitle, status: 'idle', updated: 6000 });
                        },
                    };
                }
                return null;
            },
            roles: async () => ['BOSS'],
        };
        try {
            // Даже если клиент передал устаревший title, пин сохраняет живой title задачи
            currentTitle = 'Выгрузка базы 1С';
            await toggleChatTaskPin(orgStorage, { taskPath: fakeTaskPath, pinned: true, title: 'Да, попробую', session: { uid: 'U1' } });
            const panel1 = await getChatTasksPanel(orgStorage, { session: { uid: 'U1' } });
            assert.equal(panel1.pinned[0].title, 'Выгрузка базы 1С');

            // После переименования задачи syncTaskPinTitle обновляет task_pins.title
            currentTitle = 'Сверка регистров 1С';
            const updated = await syncTaskPinTitle(fakeTaskPath, 'Сверка регистров 1С', '/PROJECTS/PinSyncOrg');
            assert.equal(updated, 1);
            const db = await dbForThreadStorage(orgStorage, 'twin');
            const row = db.prepare('SELECT title FROM task_pins WHERE task_path = ?').get(fakeTaskPath);
            assert.equal(row?.title, 'Сверка регистров 1С');

            // Старая задача с испорченным заголовком-филлером в файле и в task_pins восстанавливается в панели
            const brokenPath = '/PROJECTS/PinSyncOrg/task/2026-12-09/201.U1.task';
            const prevGetItem = globalThis.WORK.get_item;
            globalThis.WORK.get_item = async (p) => {
                if (p === brokenPath) {
                    return {
                        id: '201.U1.task',
                        path: brokenPath,
                        short: brokenPath,
                        ext: 'task',
                        async load() {
                            return JSON.stringify({
                                title: 'Хорошо, продолжим обсуждение...',
                                name: 'скачай базу 1С',
                                status: 'waiting',
                                updated: 7000,
                                items: [{ type: 'user', content: 'скачай базу 1С' }, { type: 'assistant', content: 'Понял, остановился.' }],
                            });
                        },
                    };
                }
                return prevGetItem(p);
            };
            db.prepare('INSERT INTO task_pins (node_path, task_path, pinned_by, title, created) VALUES (?, ?, ?, ?, ?)')
                .run('/PROJECTS/PinSyncOrg', brokenPath, 'U1', 'Хорошо, продолжим обсуждение...', 7000);
            const panelFixed = await getChatTasksPanel(orgStorage, { session: { uid: 'U1' } });
            const fixedPinned = panelFixed.pinned.find(p => p.path === brokenPath);
            const fixedActive = panelFixed.active.find(p => p.path === brokenPath);
            assert.equal(fixedPinned?.title, 'скачай базу 1С');
            assert.equal(fixedActive?.title, 'скачай базу 1С');
            const fixedRow = db.prepare('SELECT title FROM task_pins WHERE task_path = ?').get(brokenPath);
            assert.equal(fixedRow?.title, 'скачай базу 1С');
        }
        finally {
            await closeBaseDb('/PROJECTS/PinSyncOrg', tmpDir).catch(() => {});
            globalThis.WORK = prevWork;
        }
    });
});
