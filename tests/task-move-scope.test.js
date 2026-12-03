import '../sources/reactor.js';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

import { $server } from '../sources/server/server.js';
import { setAdminCheck } from '../sources/modules/agent/system.js';
import { runLoop } from '../sources/modules/agent/loop.js';
import { classifyOutOfScope, checkOutOfScopeForMove } from '../sources/modules/agent/scope.js';
import { getBody, approve, stop as stopTask, isFirstTurnOfTask, prompt as taskPrompt } from '../sources/modules/agent/session.js';
import { createEnv } from '../sources/modules/agent/index.js';
import { closeBaseDb } from '../sources/data/db.js';
import * as LOGS from '../sources/server/logs.js';
import * as CHAT from '../sources/server/chat-threads.js';
import { waitingKind, attentionText } from '../$server/$folder/$file/$task/handlers/pages/form/file/$handler/ui/voice-policy.js';

function writeFileSyncMk(p, data) {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, data, 'utf-8');
}

describe('Перенос/ответвление задач и границы контекста (scope + session + loop + UI)', () => {
    let tmp, root, prevCwd;
    let orgDir, accDir, whDir;

    before(async () => {
        prevCwd = process.cwd();
        const tempRoot = path.join(process.env.TEMP || os.tmpdir(), 'opencode');
        await fsp.mkdir(tempRoot, { recursive: true });
        tmp = await fsp.mkdtemp(path.join(tempRoot, 'task-move-'));
        root = path.join(tmp, 'work');

        // Каркас WORK: $server, модели, организации, подразделения
        writeFileSyncMk(path.join(root, '$server/class.js'), `export default { '#security': { BOSS: ['BOSS000000000001'] } }`);
        for (const p of [
            '$server/$folder',
            '$server/$folder/$class',
            '$server/$folder/$class/$structure',
            '$server/$folder/$class/$structure/$base',
            '$server/$folder/$file',
            '$server/$folder/$file/$task',
        ]) {
            writeFileSyncMk(path.join(root, p, 'class.js'), 'export default {}');
        }
        writeFileSyncMk(path.join(root, '$server/$folder/$file/$task/class.js'),
            fs.readFileSync(path.join(prevCwd, '$server/$folder/$file/$task/class.js'), 'utf-8'));

        writeFileSyncMk(path.join(root, 'USERS/BOSS000000000001/$user/class.js'), `export default { label: 'Супер Босс' }`);
        writeFileSyncMk(path.join(root, 'USERS/USER000000000001/$user/class.js'), `export default { label: 'Бухгалтер' }`);
        writeFileSyncMk(path.join(root, 'MODULES/Модели/test/mock/$ai/class.js'), `export default { label: 'Mock AI', capabilities: ['chat'] }`);

        orgDir = path.join(root, 'PROJECTS/Маслоторг');
        accDir = path.join(orgDir, 'Бухгалтерия');
        whDir = path.join(orgDir, 'Склад');
        writeFileSyncMk(path.join(orgDir, '$base/class.js'), `export default { label: 'ООО Маслоторг', '#security': { BOSS: ['BOSS000000000001'], USER: ['USER000000000001'] } }`);
        writeFileSyncMk(path.join(orgDir, 'MODULES/Учёт/$module/class.js'), `export default { label: 'Учёт' }`);
        writeFileSyncMk(path.join(accDir, '$structure/class.js'), `export default { label: 'Бухгалтерия', '#security': { BOSS: ['BOSS000000000001'], USER: ['USER000000000001'] } }`);
        writeFileSyncMk(path.join(whDir, '$structure/class.js'), `export default { label: 'Склад', '#security': { BOSS: ['BOSS000000000001'] } }`);
        writeFileSyncMk(path.join(root, 'NODES/node2/$node/class.js'), `export default { label: 'Второй сервер', '#security': { BOSS: ['BOSS000000000001'] } }`);

        process.chdir(root);
        globalThis.WORK = new $server();
        setAdminCheck(s => s?.uid === 'BOSS000000000001');
    });

    after(async () => {
        setAdminCheck(null);
        await closeBaseDb('/PROJECTS/Маслоторг').catch(() => {});
        await closeBaseDb('').catch(() => {});
        process.chdir(prevCwd);
        for (let i = 0; i < 30; i++) {
            try { await fsp.rm(tmp, { recursive: true, force: true }); return; }
            catch { await new Promise(r => setTimeout(r, 100)); }
        }
    });

    it('classifyOutOfScope и checkOutOfScopeForMove: системные, глобальные и кросс-узловые вызовы', async () => {
        const acc = await WORK.get_item('/PROJECTS/Маслоторг/Бухгалтерия');
        const bossSession = { uid: 'BOSS000000000001' };
        const userSession = { uid: 'USER000000000001' };

        // В корне WORK переносить нечего
        const inRoot = await classifyOutOfScope({ name: 'shell', system: true }, { command: 'ps' }, { place: WORK, session: bossSession });
        assert.equal(inRoot, null);

        // В Бухгалтерии shell -> перенос в '/'
        const sysHit = await checkOutOfScopeForMove({ name: 'shell', system: true, label: 'Команда' }, { command: 'ps' }, { place: acc, session: bossSession });
        assert.equal(sysHit.targetPath, '/');
        assert.equal(sysHit.allowed, true);
        assert.equal(sysHit.targetRole, 'BOSS');

        // Для обычного пользователя прав на WORK нет -> allowed: false
        const sysDenied = await checkOutOfScopeForMove({ name: 'shell', system: true }, { command: 'ps' }, { place: acc, session: userSession });
        assert.equal(sysDenied.targetPath, '/');
        assert.equal(sysDenied.allowed, false);

        // Чтение вверх своей организации и общих модулей разрешено на месте
        const readUpOrg = await classifyOutOfScope({ name: 'read', readonly: true }, { path: '/PROJECTS/Маслоторг/MODULES/Учёт' }, { place: acc, session: userSession });
        assert.equal(readUpOrg, null);
        const readUpGlobal = await classifyOutOfScope({ name: 'ls', readonly: true }, { path: '/MODULES' }, { place: acc, session: userSession });
        assert.equal(readUpGlobal, null);

        // Запись в /$server или /MODULES из Бухгалтерии -> '/'
        const writeSrv = await classifyOutOfScope({ name: 'update_class', risk: 'write' }, { path: '/$server/$folder' }, { place: acc, session: bossSession });
        assert.equal(writeSrv.targetPath, '/');
        const writeMod = await classifyOutOfScope({ name: 'write', risk: 'write' }, { path: '/MODULES/a.txt' }, { place: acc, session: bossSession });
        assert.equal(writeMod.targetPath, '/');

        // Обращение к соседнему подразделению Склад -> Склад
        const crossWh = await checkOutOfScopeForMove({ name: 'ls', readonly: true }, { path: '/PROJECTS/Маслоторг/Склад' }, { place: acc, session: bossSession });
        assert.equal(crossWh.targetPath, '/PROJECTS/Маслоторг/Склад');
        assert.equal(crossWh.allowed, true);
        const crossWhDenied = await checkOutOfScopeForMove({ name: 'ls', readonly: true }, { path: '/PROJECTS/Маслоторг/Склад' }, { place: acc, session: userSession });
        assert.equal(crossWhDenied.allowed, false);

        // Обращение к узлу сети /NODES/node2 -> /NODES/node2
        const nodeHit = await checkOutOfScopeForMove({ name: 'read', readonly: true }, { path: '/NODES/node2' }, { place: acc, session: bossSession });
        assert.equal(nodeHit.targetPath, '/NODES/node2');
        assert.equal(nodeHit.allowed, true);
    });

    it('runLoop: перехватывает системный инструмент в Бухгалтерии, при отказе не выполняет и оставляет на месте', async () => {
        const acc = await WORK.get_item('/PROJECTS/Маслоторг/Бухгалтерия');
        const bossSession = { uid: 'BOSS000000000001' };
        let shellRan = false;
        const tools = [{
            name: 'shell',
            system: true,
            label: 'Команда',
            parameters: { type: 'object', properties: { command: { type: 'string' } } },
            async run() { shellRan = true; return 'ok'; },
        }];
        const waits = [];
        const items = [{ id: 'u1', type: 'user', time: 1000, content: 'какие процессы' }];
        let step = 0;
        const llm = {
            name: 'mock',
            async *stream() {
                step++;
                if (step === 1) {
                    yield { type: 'tool_calls', calls: [{ id: 'c1', name: 'shell', arguments: { command: 'ps' } }] };
                }
                else {
                    yield 'Перенос отменён, остаёмся в Бухгалтерии.';
                }
            },
        };
        const res = await runLoop({
            llm,
            system: 'test',
            items,
            tools,
            host: {
                mode: 'auto',
                signal: new AbortController().signal,
                allowed: new Set(),
                async save() {},
                emit() {},
                async wait(req) {
                    waits.push(req);
                    return { accept: false, content: 'не переносить' };
                },
            },
            ctx: { session: bossSession, place: acc, role: 'BOSS' },
        });
        assert.equal(res.status, 'done');
        assert.equal(shellRan, false);
        assert.equal(waits.length, 1);
        assert.equal(waits[0].kind, 'move');
        assert.equal(waits[0].targetPath, '/');
        assert.equal(items[1].tools[0].status, 'denied');
    });

    it('runLoop: субагент и автономный запуск без host.wait получают строгий отказ без переноса', async () => {
        const acc = await WORK.get_item('/PROJECTS/Маслоторг/Бухгалтерия');
        const bossSession = { uid: 'BOSS000000000001' };
        let shellRan = false;
        const tools = [{
            name: 'shell',
            system: true,
            parameters: { type: 'object', properties: {} },
            async run() { shellRan = true; return 'ok'; },
        }];

        // Автономный запуск (нет host.wait)
        const itemsHeadless = [{ id: 'u1', type: 'user', time: 1000, content: 'ps' }];
        let s1 = 0;
        await runLoop({
            llm: { async *stream() { s1++; if (s1 === 1) yield { type: 'tool_calls', calls: [{ id: 'c1', name: 'shell', arguments: {} }] }; else yield 'отказ'; } },
            system: 'test',
            items: itemsHeadless,
            tools,
            host: { mode: 'auto', signal: new AbortController().signal, allowed: new Set(), async save() {}, emit() {} },
            ctx: { session: bossSession, place: acc, role: 'BOSS' },
        });
        assert.equal(shellRan, false);
        assert.equal(itemsHeadless[1].tools[0].status, 'denied');
        assert.match(itemsHeadless[1].tools[0].error, /автономном/i);

        // Субагент (depth = 1)
        const itemsSub = [{ id: 'u1', type: 'user', time: 1000, content: 'ps' }];
        let s2 = 0;
        await runLoop({
            llm: { async *stream() { s2++; if (s2 === 1) yield { type: 'tool_calls', calls: [{ id: 'c1', name: 'shell', arguments: {} }] }; else yield 'отказ субагента'; } },
            system: 'test',
            items: itemsSub,
            tools,
            depth: 1,
            host: { mode: 'auto', signal: new AbortController().signal, allowed: new Set(), async save() {}, emit() {}, async wait() { throw new Error('wait не должен вызываться'); } },
            ctx: { session: bossSession, place: acc, role: 'BOSS' },
        });
        assert.equal(shellRan, false);
        assert.equal(itemsSub[1].tools[0].status, 'denied');
        assert.match(itemsSub[1].tools[0].error, /Субагент/);
    });

    it('isFirstTurnOfTask: различает 1-й шаг (move) и 2-й+ шаг (fork)', () => {
        assert.equal(isFirstTurnOfTask({ items: [{ id: 'u1', type: 'user', content: 'ps' }, { id: 'a1', type: 'assistant', content: '', tools: [{ id: 'c1', status: 'waiting' }] }] }), true);
        assert.equal(isFirstTurnOfTask({
            items: [
                { id: 'u1', type: 'user', content: 'баланс' },
                { id: 'a1', type: 'assistant', content: 'Сальдо 100.' },
                { id: 'u2', type: 'user', content: 'теперь проверь сервер' },
                { id: 'a2', type: 'assistant', content: '', tools: [{ id: 'c2', status: 'waiting' }] },
            ],
        }), false);
    });

    it('approve(move) переносит задачу 1-го шага (move) в WORK, удаляя из Бухгалтерии логи и chat_messages', async () => {
        const acc = await WORK.get_item('/PROJECTS/Маслоторг/Бухгалтерия');
        const uid = 'BOSS000000000001';
        const session = { uid, send() {} };

        // Создаём вложение и задачу в Бухгалтерии
        const taskBody = {
            type: 'task',
            version: 2,
            name: 'проверка процессов',
            created: Date.now(),
            role: 'BOSS',
            status: 'waiting',
            waiting: {
                kind: 'move',
                item: 'a1',
                call: 'call_move_1',
                targetPath: '/',
                targetLabel: 'WORK',
                targetRole: 'BOSS',
                reason: 'Системная зона',
            },
            items: [
                { id: 'u1', type: 'user', time: Date.now(), content: 'какие процессы запущены' },
                {
                    id: 'a1',
                    type: 'assistant',
                    time: Date.now(),
                    content: '',
                    tools: [{
                        id: 'call_move_1',
                        name: 'shell',
                        args: { command: 'ps' },
                        status: 'waiting',
                        moveRequest: { targetPath: '/', targetLabel: 'WORK', targetRole: 'BOSS', reason: 'Системная зона' },
                    }],
                },
            ],
        };
        const logRes = await acc.save_file({
            filename: 'проверка процессов.task',
            post: JSON.stringify(taskBody, null, 2),
            role: 'BOSS',
            skip_file_handler: true,
            session,
            sender: uid,
            encoding: 'utf-8',
        });
        const oldPath = logRes.logFullPath || logRes.path;
        assert.ok(oldPath.includes('Бухгалтерия'));
        await CHAT.sendMessage(acc, { uid, kind: 'twin', message: 'какие процессы запущены', taskPath: oldPath, session });

        const oldFile = await WORK.get_item(oldPath);
        const res = await approve(oldFile, { session, call: 'call_move_1', accept: true });
        assert.equal(res.ok, true);
        assert.equal(res.moved.mode, 'move');
        assert.equal(res.moved.targetNodePath, '/');
        assert.ok(!res.moved.newPath.includes('Бухгалтерия'));

        // Исходный файл и записи в Бухгалтерии удалены
        assert.equal(fs.existsSync(oldFile.real_dir), false);
        const accLogs = await LOGS.loadBodies(acc, { day: new Date().toLocalDay() });
        assert.equal(accLogs.some(r => r.path === oldPath), false);
        const threadList = await CHAT.listMessages(acc, { uid, kind: 'twin' });
        assert.equal(threadList.messages.some(m => m.taskPath === oldPath), false);

        // Новая задача создана в корне WORK в зоне BOSS и содержит перенесённую историю
        const newFile = await WORK.get_item(res.moved.newPath);
        assert.ok(newFile);
        const newBody = await getBody(newFile);
        assert.equal(newBody.role, 'BOSS');
        assert.equal(newBody.contextPath, '/');
        assert.equal(newBody.items[0].content, 'какие процессы запущены');
        await stopTask(newFile, { session }).catch(() => {});
    });

    it('approve(move) на 2-м+ шаге (fork) сохраняет исходную задачу в Бухгалтерии и создаёт новую в WORK', async () => {
        const acc = await WORK.get_item('/PROJECTS/Маслоторг/Бухгалтерия');
        const uid = 'BOSS000000000001';
        const session = { uid, send() {} };

        const taskBody = {
            type: 'task',
            version: 2,
            name: 'бухгалтерия и сервер',
            created: Date.now() - 10000,
            role: 'BOSS',
            status: 'waiting',
            waiting: {
                kind: 'move',
                item: 'a2',
                call: 'call_move_2',
                targetPath: '/',
                targetLabel: 'WORK',
                targetRole: 'BOSS',
                reason: 'Системная зона',
            },
            items: [
                { id: 'u1', type: 'user', time: Date.now() - 10000, content: 'покажи баланс' },
                { id: 'a1', type: 'assistant', time: Date.now() - 9000, content: 'Баланс: 500 000 руб.' },
                { id: 'u2', type: 'user', time: Date.now(), content: 'а теперь проверь какие процессы запущены' },
                {
                    id: 'a2',
                    type: 'assistant',
                    time: Date.now(),
                    content: '',
                    tools: [{
                        id: 'call_move_2',
                        name: 'shell',
                        args: { command: 'ps' },
                        status: 'waiting',
                        moveRequest: { targetPath: '/', targetLabel: 'WORK', targetRole: 'BOSS', reason: 'Системная зона' },
                    }],
                },
            ],
        };
        const logRes = await acc.save_file({
            filename: 'бухгалтерия и сервер.task',
            post: JSON.stringify(taskBody, null, 2),
            role: 'BOSS',
            skip_file_handler: true,
            session,
            sender: uid,
            encoding: 'utf-8',
        });
        const oldPath = logRes.logFullPath || logRes.path;
        const oldFile = await WORK.get_item(oldPath);

        const res = await approve(oldFile, { session, call: 'call_move_2', accept: true });
        assert.equal(res.ok, true);
        assert.equal(res.moved.mode, 'fork');
        assert.equal(res.moved.targetNodePath, '/');

        // Исходная задача ОСТАЛАСЬ в Бухгалтерии с бухгалтерским ответом и ссылкой на новую задачу
        assert.equal(fs.existsSync(oldFile.real_dir), true);
        const updatedOld = await getBody(oldFile);
        assert.equal(updatedOld.status, 'idle');
        assert.ok(updatedOld.items.some(i => i.type === 'assistant' && String(i.content).includes(res.moved.newPath)));

        // Новая задача в WORK содержит краткую выжимку и последний запрос
        const newFile = await WORK.get_item(res.moved.newPath);
        assert.ok(newFile);
        const newBody = await getBody(newFile);
        assert.equal(newBody.contextPath, '/');
        assert.match(newBody.items[0].content, /а теперь проверь какие процессы запущены/);
        assert.match(newBody.items[0].content, /продолжение диалога/);
        await stopTask(newFile, { session }).catch(() => {});
    });

    it('move_task tool: проверяет права, отказывает без прав и ставит ожидание при наличии прав', async () => {
        const { metaTools } = await import('../sources/modules/agent/tools/meta.js');
        const moveTool = metaTools.find(t => t.name === 'move_task');
        assert.ok(moveTool);

        const acc = await WORK.get_item('/PROJECTS/Маслоторг/Бухгалтерия');
        // Пользователь без прав BOSS на WORK -> отказ без host.wait
        let waitCalled = false;
        const noAccessRes = await moveTool.run(
            { target_path: '/', reason: 'проверить сервер' },
            {
                place: acc,
                session: { uid: 'USER000000000001' },
                entry: { id: 'e1' },
                turn: { id: 't1' },
                host: { async save() {}, async wait() { waitCalled = true; return { accept: true }; } },
            }
        );
        assert.equal(waitCalled, false);
        assert.match(noAccessRes.error, /escalate/);

        // Админ с правами BOSS -> вызывает host.wait(kind='move') и отклонение корректно обрабатывается
        const waits = [];
        const entry = { id: 'e2', name: 'move_task' };
        const denyRes = await moveTool.run(
            { target_path: '/', reason: 'проверить процессы' },
            {
                place: acc,
                session: { uid: 'BOSS000000000001' },
                entry,
                turn: { id: 't2' },
                host: {
                    async save() {},
                    async wait(req) {
                        waits.push(req);
                        return { accept: false };
                    },
                },
            }
        );
        assert.equal(waits.length, 1);
        assert.equal(waits[0].kind, 'move');
        assert.equal(waits[0].targetPath, '/');
        assert.equal(entry.status, 'denied');
        assert.match(denyRes, /отклонён/i);
    });

    it('UI и voice-policy: корректно обрабатывают waiting.kind=move и исправления chat-item/chat.js', () => {
        assert.equal(waitingKind({ status: 'waiting', waiting: { kind: 'move' } }), 'move');
        assert.match(attentionText({ moveRequest: { targetLabel: 'WORK' } }, 'move'), /перенести задачу в WORK/i);

        const chatItemSrc = fs.readFileSync(path.join(prevCwd, '$server/$folder/lib/chat-item/chat-item.js'), 'utf-8');
        assert.ok(!chatItemSrc.includes('default="bootstrap:robot"'), 'статический default="bootstrap:robot" не должен перекрывать аватар пользователя');
        assert.ok(chatItemSrc.includes(':default="isAgentSender ? \'bootstrap:robot\' : \'\'"'));

        const chatSrc = fs.readFileSync(path.join(prevCwd, '$server/$folder/$class/$structure/handlers/pages/form/chat/$handler/class.js'), 'utf-8');
        assert.ok(chatSrc.includes('hasVisibleRowPayload'), 'пустые записи логов должны отфильтровываться');
        assert.ok(chatSrc.includes('work-task-moved') && chatSrc.includes('openMovedTask'));
    });

    it('самоудаление/перенос текущего узла и создание соседа переносятся вверх, а филиалы и update_class самого узла остаются на месте', async () => {
        const org = await WORK.get_item('/PROJECTS/Маслоторг');
        const acc = await WORK.get_item('/PROJECTS/Маслоторг/Бухгалтерия');
        const bossSession = { uid: 'BOSS000000000001' };

        // 1. Удаление/перенос самого текущего проекта изнутри него переносится в `/` (WORK), а dry_run остаётся на месте
        const dryDel = await classifyOutOfScope({ name: 'delete_class', risk: 'danger' }, { path: '/PROJECTS/Маслоторг', dry_run: true }, { place: org, session: bossSession });
        assert.equal(dryDel, null);
        const delOrg = await checkOutOfScopeForMove({ name: 'delete_class', risk: 'danger' }, { path: '/PROJECTS/Маслоторг' }, { place: org, session: bossSession });
        assert.equal(delOrg?.targetPath, '/');
        assert.equal(delOrg?.allowed, true);
        const movOrg = await checkOutOfScopeForMove({ name: 'move_class', risk: 'danger' }, { path: '/PROJECTS/Маслоторг', new_id: 'Новое' }, { place: org, session: bossSession });
        assert.equal(movOrg?.targetPath, '/');

        // 2. Редактирование метаданных самого текущего узла (update_class) остаётся на месте (Q6)
        const updOrg = await classifyOutOfScope({ name: 'update_class', risk: 'write' }, { path: '/PROJECTS/Маслоторг', label: 'ООО Маслоторг' }, { place: org, session: bossSession });
        assert.equal(updOrg, null);

        // 3. Создание дочернего филиала ($project) или подразделения ($department) внутри текущего проекта остаётся на месте (Q2)
        const createChildProj = await classifyOutOfScope({ name: 'create_class', risk: 'write' }, { parent: '/PROJECTS/Маслоторг', id: 'filial', type: '$project' }, { place: org, session: bossSession });
        assert.equal(createChildProj, null);
        const createChildDept = await classifyOutOfScope({ name: 'create_class', risk: 'write' }, { parent: '/PROJECTS/Маслоторг', id: 'sales', type: '$department' }, { place: org, session: bossSession });
        assert.equal(createChildDept, null);

        // 4. Создание нового проекта в /PROJECTS изнутри существующего проекта переносится в `/` (Q2)
        const createSiblingProj = await checkOutOfScopeForMove({ name: 'create_class', risk: 'write' }, { parent: '/PROJECTS', id: 'new_org', type: '$project' }, { place: org, session: bossSession });
        assert.equal(createSiblingProj?.targetPath, '/');

        // 5. Из дочернего подразделения: удаление себя -> в организацию; удаление организации -> в WORK; создание соседа -> в организацию
        const delDept = await checkOutOfScopeForMove({ name: 'delete_class', risk: 'danger' }, { path: '/PROJECTS/Маслоторг/Бухгалтерия' }, { place: acc, session: bossSession });
        assert.equal(delDept?.targetPath, '/PROJECTS/Маслоторг');
        const delParentOrg = await checkOutOfScopeForMove({ name: 'delete_class', risk: 'danger' }, { path: '/PROJECTS/Маслоторг' }, { place: acc, session: bossSession });
        assert.equal(delParentOrg?.targetPath, '/');
        const createSiblingDept = await checkOutOfScopeForMove({ name: 'create_class', risk: 'write' }, { parent: '/PROJECTS/Маслоторг', id: 'hr', type: '$department' }, { place: acc, session: bossSession });
        assert.equal(createSiblingDept?.targetPath, '/PROJECTS/Маслоторг');
    });

    it('permissions (Q3) и устойчивость удалённого .task (Q5): noAlways для risk:danger и чистая остановка при исчезновении папки задачи', async () => {
        const { decide, resolveApprovalScope } = await import('../sources/modules/agent/permissions.js');
        const { approve, explainCall, invalidateTasksUnder } = await import('../sources/modules/agent/session.js');

        const dangerTool = { name: 'delete_class', risk: 'danger', label: 'Удаление класса', parameters: { type: 'object', properties: {} }, run: async () => 'ok' };
        const d1 = await decide(dangerTool, { path: '/BOX' }, { host: { mode: 'auto', allowed: new Set(['delete_class']) } });
        assert.equal(d1.verdict, 'ask');
        assert.equal(d1.noAlways, true);
        assert.equal(resolveApprovalScope(dangerTool, {}, {}).noAlways, true);

        // Если папка .task уже удалена с диска — approve и explainCall возвращают понятную ошибку без ENOENT-дампа
        const ghostTask = {
            path: '/PROJECTS/Ghost/$project/task/2026-12-03/1.BOSS000000000001.task',
            short: '/PROJECTS/Ghost/$project/task/2026-12-03/1.BOSS000000000001.task',
            dir: path.join(tmp, 'NON_EXISTENT_PROJECT', '$project', 'task', '2026-12-03', '1.BOSS000000000001.task'),
            load: async () => { throw new Error('ENOENT'); },
        };
        const bossSession = { uid: 'BOSS000000000001' };
        const appRes = await approve(ghostTask, { call: 'c1', accept: true, session: bossSession });
        assert.equal(appRes.ok, false);
        assert.match(appRes.error, /удален/i);
        const expRes = await explainCall(ghostTask, { call: 'c1', session: bossSession });
        assert.equal(expRes.ok, false);
        assert.match(expRes.error, /удален/i);
        assert.equal(typeof invalidateTasksUnder, 'function');
    });
});
