/**
 * Тесты учёта чистого активного времени работы агента (без пауз ожидания)
 * и подсистемы ИИ-разбора задач (`review.js`, `task-review`, `ui/docs.js`).
 */
import '../sources/reactor.js';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { $server } from '../sources/server/server.js';
import { runLoop } from '../sources/modules/agent/loop.js';
import {
    seedTimingFromItems,
    beginActiveSegment,
    pauseActiveSegment,
    checkpointActiveSegment,
} from '../sources/modules/agent/session.js';
import {
    getReviewPoints,
    getReviewOptions,
    startReview,
    buildReviewPrompt,
} from '../sources/modules/agent/review.js';
import {
    computeWorkTiming,
    computeStats,
    itemWorkDuration,
} from '../$server/$folder/$file/$task/handlers/pages/form/file/$handler/ui/docs.js';
import {
    fmtTimerClock,
    fmtWorkDuration,
} from '../$server/$folder/$file/$task/handlers/pages/form/file/$handler/ui/util.js';

const ROOT = path.resolve(import.meta.dirname, '..');

describe('ui/docs + ui/util: чистое время работы и форматирование', () => {
    it('fmtTimerClock и fmtWorkDuration корректно форматируют интервалы', () => {
        assert.equal(fmtTimerClock(0), '00:00');
        assert.equal(fmtTimerClock(65_000), '01:05');
        assert.equal(fmtTimerClock(3661_000), '1:01:01');
        assert.equal(fmtWorkDuration(0), '');
        assert.equal(fmtWorkDuration(450), '450мс');
        assert.equal(fmtWorkDuration(12_000), '12с');
        assert.equal(fmtWorkDuration(490_000), '8м 10с');
        assert.equal(fmtWorkDuration(4500_000), '1ч 15м');
    });

    it('computeWorkTiming: фолбэк для старых задач суммирует ходы и листовые инструменты без двойного счёта субагента', () => {
        const body = {
            status: 'idle',
            items: [
                { id: 'u1', type: 'user', time: 1000, content: 'Привет' },
                {
                    id: 'a1',
                    type: 'assistant',
                    time: 1100,
                    durationMs: 2000,
                    tools: [
                        { id: 't1', name: 'read', status: 'ok', durationMs: 500 },
                        {
                            id: 't2',
                            name: 'task',
                            status: 'ok',
                            durationMs: 99999, // контейнер субагента — не дублируется с его внутренними шагами
                            items: [
                                { id: 'su1', type: 'user', time: 1200, content: 'Подзадача' },
                                {
                                    id: 'sa1',
                                    type: 'assistant',
                                    time: 1300,
                                    durationMs: 3000,
                                    tools: [{ id: 'st1', name: 'ls', status: 'ok', durationMs: 400 }],
                                },
                            ],
                        },
                    ],
                },
            ],
        };
        const t = computeWorkTiming(body, 10000, false);
        assert.equal(t.isFallback, true);
        assert.equal(t.modelMs, 5000);
        assert.equal(t.toolsMs, 900);
        assert.equal(t.activeMs, 5900);
        assert.equal(t.runActiveMs, 5900);
        assert.equal(itemWorkDuration(body.items[1]), 5900);
    });

    it('computeWorkTiming и computeStats: живая дельта тикает только при running и НЕ тикает при waiting', () => {
        const body = {
            status: 'running',
            timing: {
                activeMs: 10_000,
                runActiveMs: 4_000,
                startedAt: 50_000,
            },
            items: [
                { id: 'a1', type: 'assistant', durationMs: 3000, tools: [{ id: 't1', name: 'read', durationMs: 1000 }] },
            ],
        };
        const runningStats = computeStats(body, 100000, 55_000, true);
        assert.equal(runningStats.timingFallback, false);
        assert.equal(runningStats.activeMs, 15_000);
        assert.equal(runningStats.runActiveMs, 9_000);
        assert.equal(runningStats.modelMs, 3000);
        assert.equal(runningStats.toolsMs, 1000);

        const waitingBody = { ...body, status: 'waiting', timing: { activeMs: 15_000, runActiveMs: 9_000, startedAt: 0 } };
        const waitingStats = computeStats(waitingBody, 100000, 999_000, false);
        assert.equal(waitingStats.activeMs, 15_000);
        assert.equal(waitingStats.runActiveMs, 9_000);
    });
});

describe('session + loop: исключение пауз ожидания из времени работы', () => {
    it('beginActiveSegment / pauseActiveSegment / checkpointActiveSegment корректно считают отрезки', () => {
        const body = { items: [{ id: 'a1', type: 'assistant', durationMs: 1200 }] };
        assert.equal(seedTimingFromItems(body.items), 1200);

        beginActiveSegment(body, 1000, { resetRun: true });
        assert.equal(body.timing.activeMs, 1200);
        assert.equal(body.timing.runActiveMs, 0);
        assert.equal(body.timing.startedAt, 1000);

        checkpointActiveSegment(body, 2500);
        assert.equal(body.timing.activeMs, 2700);
        assert.equal(body.timing.runActiveMs, 1500);
        assert.equal(body.timing.startedAt, 2500);

        // Пауза на ожидание человека
        const dt = pauseActiveSegment(body, 4000);
        assert.equal(dt, 1500);
        assert.equal(body.timing.activeMs, 4200);
        assert.equal(body.timing.runActiveMs, 3000);
        assert.equal(body.timing.startedAt, 0);

        // Повторный pause идемпотентен и ничего не прибавляет
        assert.equal(pauseActiveSegment(body, 50_000), 0);
        assert.equal(body.timing.activeMs, 4200);
    });

    it('runLoop вычитает время host.wait внутри tool.run из entry.durationMs', async () => {
        const items = [{ id: 'u1', type: 'user', time: Date.now(), content: 'спроси' }];
        let turn = 0;
        const llm = {
            name: 'mock',
            contextTokens: 32000,
            async *stream() {
                turn++;
                if (turn === 1) {
                    yield { type: 'tool_calls', calls: [{ id: 'c1', name: 'ask_mock', arguments: {} }] };
                    yield { type: 'finish', reason: 'tool_calls' };
                    return;
                }
                yield 'Готово';
                yield { type: 'finish', reason: 'stop' };
            },
        };
        const askTool = {
            name: 'ask_mock',
            readonly: true,
            parameters: { type: 'object', properties: {} },
            async run(_args, ctx) {
                await ctx.host.wait({ kind: 'question', call: 'c1', item: ctx.turn.id, question: 'Подтверди?' });
                return 'ok';
            },
        };
        const host = {
            mode: 'auto',
            save: async () => {},
            wait: async () => {
                await new Promise(r => setTimeout(r, 90));
                return { content: 'да' };
            },
        };
        const res = await runLoop({ llm, system: 'sys', items, tools: [askTool], host });
        assert.equal(res.status, 'done');
        const entry = items.find(i => i.type === 'assistant' && i.tools?.length)?.tools?.[0];
        assert.ok(entry, 'вызов ask_mock должен быть в ленте');
        assert.ok(entry.durationMs < 60, `ожидание (~90мс) должно быть вычтено из durationMs, получили ${entry.durationMs}мс`);
    });
});

describe('review.js: права, точки запуска и старт сессии ИИ-разбора', () => {
    const ROOT_BOSS = 'B000000000000001';
    const PROJ_BOSS = 'P000000000000002';
    const ROLE_USER = 'R000000000000003';
    const OTHER_USER = 'U000000000000004';
    let tmp, prevCwd, prevWork;

    function write(rel, content) {
        const full = path.join(tmp, rel);
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, content, 'utf-8');
    }

    before(async () => {
        prevCwd = process.cwd();
        prevWork = globalThis.WORK;
        tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'work-review-test-'));

        write('$server/class.js', `export default { label: 'WORK', isServer: true, '#security': { USER: '${ROOT_BOSS}' } }`);
        write('$server/$folder/class.js', `export default {}`);
        write('$server/$folder/$class/class.js', `export default {}`);
        write('$server/$folder/$class/ai/AGENT.md', 'SYSTEM');
        write('$server/$folder/$class/ai/config.js', `export default { model: '/MODULES/Модели/Mock/Main' }`);
        write('$server/$folder/$class/$structure/class.js', `export default { isStructure: true }`);
        write('$server/$folder/$class/$structure/$project/class.js', `export default { isProject: true, db: true }`);
        write('$server/$folder/$class/$structure/$role/class.js', `export default { isRole: true }`);
        write('$server/$folder/$file/class.js', `export default {}`);
        write('$server/$folder/$file/$task/class.js', fs.readFileSync(path.join(ROOT, '$server/$folder/$file/$task/class.js'), 'utf-8'));

        write('MODULES/$domain/class.js', `export default { label: 'Модули' }`);
        write('MODULES/Модели/$domain/class.js', `export default { label: 'Модели' }`);
        write('MODULES/Модели/Mock/$provider/class.js', `export default { label: 'Mock' }`);
        write('MODULES/Модели/Mock/Main/$ai/class.js', `export default {
            label: 'Main LLM',
            capabilities: ['chat'],
            aiActive: true,
            default: true,
            async *streamChat() { yield 'ok'; yield { type: 'finish', reason: 'stop' }; }
        }`);

        write(`USERS/${ROOT_BOSS}/$user/class.js`, `export default { label: 'Root Boss' }`);
        write(`USERS/${PROJ_BOSS}/$user/class.js`, `export default { label: 'Project Boss' }`);
        write(`USERS/${ROLE_USER}/$user/class.js`, `export default { label: 'Role User' }`);
        write(`USERS/${OTHER_USER}/$user/class.js`, `export default { label: 'Other User' }`);

        write('ORG/$project/class.js', `export default {
            label: 'Тест-проект',
            isProject: true,
            db: true,
            '#security': { USER: '${PROJ_BOSS}' }
        }`);
        write('ORG/Бухгалтер/$role/class.js', `export default {
            label: 'Бухгалтер',
            isRole: true,
            '#security': { USER: '${ROLE_USER}' }
        }`);

        const taskBody = {
            type: 'task',
            version: 2,
            title: 'Справка по ОСВ',
            status: 'error',
            model: '/MODULES/Модели/Mock/Main',
            owner: ROLE_USER,
            role: 'USER',
            contextPath: '/ORG/Бухгалтер',
            rolePath: '/ORG/Бухгалтер',
            created: 1000,
            updated: 5000,
            timing: { activeMs: 4200, runActiveMs: 4200, startedAt: 0 },
            items: [
                { id: 'u1', type: 'user', time: 1000, content: 'Сделай справку по ОСВ' },
                { id: 'a1', type: 'assistant', time: 2000, durationMs: 3200, usage: { prompt: 1000, completion: 200, total: 1200 }, tools: [
                    { id: 'c1', name: 'query', status: 'error', durationMs: 1000, error: 'Неверное поле аналитики' },
                ] },
                { id: 'e1', type: 'error', time: 4500, content: 'Не удалось собрать ОСВ' },
            ],
        };
        write(`ORG/$project/task/2026-12-10/1799000000001.${ROLE_USER}.task`, JSON.stringify(taskBody, null, 2));

        process.chdir(tmp);
        globalThis.WORK = new $server();
        await globalThis.WORK.init;
    });

    after(async () => {
        process.chdir(prevCwd);
        globalThis.WORK = prevWork;
        await fsp.rm(tmp, { recursive: true, force: true }).catch(() => {});
    });

    const sess = uid => ({ uid, principal: Object.freeze({ kind: 'user', id: uid }) });

    it('buildReviewPrompt формирует компактную сводку и отмечает активную задачу', () => {
        const promptText = buildReviewPrompt({
            taskPath: '/ORG/$project/task/2026-12-10/1.task',
            nodePath: '/ORG/Бухгалтер',
            isRunning: true,
            note: 'Неверные цифры в мае',
            body: {
                title: 'ОСВ 1012',
                status: 'running',
                model: '/MODULES/Модели/Mock/Main',
                timing: { activeMs: 12000, runActiveMs: 5000, startedAt: 1000 },
                items: [
                    { id: 'a1', type: 'assistant', durationMs: 4000, usage: { prompt: 500, completion: 100, total: 600 }, tools: [
                        { id: 't1', name: 'query', status: 'error', error: 'Ошибка запроса', durationMs: 500 },
                    ] },
                ],
            },
            now: 6000,
        });
        assert.match(promptText, /`task-review`/);
        assert.match(promptText, /ОСВ 1012/);
        assert.match(promptText, /задача не завершена/);
        assert.match(promptText, /Неверные цифры в мае/);
        assert.match(promptText, /query: Ошибка запроса/);
        assert.doesNotMatch(promptText, /"items":/);
    });

    it('getReviewOptions: рядовой USER роли и посторонний не имеют доступа; владелец проекта видит свой проект; USER корня видит / и проект', async () => {
        const taskFile = await globalThis.WORK.get_item(`/ORG/$project/task/2026-12-10/1799000000001.${ROLE_USER}.task`);
        assert.ok(taskFile);

        const roleUserPts = await getReviewPoints(taskFile, sess(ROLE_USER));
        assert.deepEqual(roleUserPts, []);

        const otherPts = await getReviewPoints(taskFile, sess(OTHER_USER));
        assert.deepEqual(otherPts, []);

        const projOpts = await getReviewOptions(taskFile, { session: sess(PROJ_BOSS) });
        assert.equal(projOpts.allowed, true);
        assert.deepEqual(projOpts.points.map(p => p.path), ['/ORG']);

        const rootOpts = await getReviewOptions(taskFile, { session: sess(ROOT_BOSS) });
        assert.equal(rootOpts.allowed, true);
        assert.deepEqual(rootOpts.points.map(p => p.path), ['/', '/ORG']);
    });

    it('startReview создаёт новую задачу разбора в выбранной точке в режиме auto и запускает её', async () => {
        const taskFile = await globalThis.WORK.get_item(`/ORG/$project/task/2026-12-10/1799000000001.${ROLE_USER}.task`);

        await assert.rejects(
            startReview(taskFile, { session: sess(ROLE_USER) }),
            /Доступ запрещён/
        );

        const res = await startReview(taskFile, {
            session: sess(ROOT_BOSS),
            post: JSON.stringify({
                targetPath: '/',
                model: '/MODULES/Модели/Mock/Main',
                note: 'Упала аналитика в ОСВ',
            }),
        });
        assert.equal(res.ok, true);
        assert.equal(res.nodePath, '/');
        assert.ok(res.taskPath.endsWith('.task'));

        const created = await globalThis.WORK.get_item(res.taskPath);
        assert.ok(created);
        const body = JSON.parse(await created.load({ encoding: 'utf-8' }));
        assert.equal(body.mode, 'auto');
        assert.equal(body.reviewOf, taskFile.path);
        assert.match(body.title, /^ИИ разбор: /);
        assert.ok(body.items.some(i => i.type === 'user' && i.content.includes('task-review') && i.content.includes('Упала аналитика в ОСВ')));
    });
});
