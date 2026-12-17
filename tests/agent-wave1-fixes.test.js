import '../sources/reactor.js';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { pathToFileURL } from 'node:url';
import { $server } from '../sources/server/server.js';
import { closeIndexDb } from '../sources/host/index-db.js';
import { closeDataDb } from '../sources/data/db.js';

import { maybeCompact } from '../sources/modules/agent/loop.js';
import { inferInitialGroups } from '../sources/modules/agent/tools/tool-groups.js';
import { parseJSDocFromSource } from '../sources/modules/ai-schema.js';
import { schema as schemaTool, call as callTool } from '../sources/modules/agent/tools/work/data.js';
import * as GATEWAY from '../sources/server/access/gateway.js';
import { updateClass } from '../sources/modules/agent/tools/work/classes.js';
import { importWorkModule } from './helpers/work-import.js';
import { mustItem, describeClass } from '../sources/modules/agent/tools/work/common.js';
import { $class as ClientClass } from '../sources/client/class.js';
import { $user as ClientUser } from '../sources/client/user.js';
import { MERGE } from '../sources/host/babel-merge.js';
import { webTools, resetServiceRegistry, resetSearchCooldown } from '../sources/modules/agent/tools/services.js';

describe('Волна 1: maybeCompact (срез внутри хода, защита от пустого пересжатия и обрыва length)', () => {
    it('не пересжимает впустую одиночный summary, если до lastUser нет новых элементов', async () => {
        let llmCalls = 0;
        const llm = {
            name: 'mock',
            contextTokens: 4000,
            async *stream() {
                llmCalls++;
                yield 'новая сводка';
            },
        };
        const bigResult = 'x'.repeat(25000);
        const items = [
            { id: 's1', type: 'summary', time: 100, content: 'Сводка шага 1' },
            { id: 'u2', type: 'user', time: 200, content: 'Установи лимиты' },
            { id: 'a1', type: 'assistant', time: 300, content: '', tools: [{ id: 't1', name: 'read', args: {}, status: 'ok', result: bigResult }] },
            { id: 'a2', type: 'assistant', time: 400, content: '', tools: [{ id: 't2', name: 'call', args: {}, status: 'ok', result: bigResult }] },
        ];
        let saved = 0;
        const host = { signal: null, async save() { saved++; } };
        const compacted = await maybeCompact({ llm, items, host, system: 'sys', contextTokens: 4000 });
        assert.equal(compacted, true, 'должен сработать emergencyShrink');
        assert.equal(llmCalls, 0, 'не должен вызывать LLM-сводчик для пересжатия одного лишь summary');
        assert.equal(items.filter(i => i.type === 'summary').length, 1, 'не должен плодить повторные summary');
        assert.ok(saved >= 1);
    });

    it('при раздутом текущем ходе сворачивает ранние assistant-шаги, сохраняя lastUser и 2 свежих хода', async () => {
        const prompts = [];
        const llm = {
            name: 'mock',
            contextTokens: 4000,
            async *stream({ messages }) {
                prompts.push(messages[1]?.content || '');
                yield 'Сжатая сводка ранних шагов текущего хода.';
                yield { type: 'finish', reason: 'stop', done: true };
            },
        };
        const big = 'y'.repeat(12000);
        const items = [
            { id: 's1', type: 'summary', time: 100, content: 'Прежняя сводка' },
            { id: 'u2', type: 'user', time: 200, content: 'Главная цель пользователя' },
            { id: 'a1', type: 'assistant', time: 300, content: 'шаг 1', tools: [{ id: 't1', name: 'ls', args: {}, status: 'ok', result: big }] },
            { id: 'a2', type: 'assistant', time: 400, content: 'шаг 2', tools: [{ id: 't2', name: 'read', args: {}, status: 'ok', result: big }] },
            { id: 'a3', type: 'assistant', time: 500, content: 'шаг 3', tools: [{ id: 't3', name: 'info', args: {}, status: 'ok', result: 'ok3' }] },
            { id: 'a4', type: 'assistant', time: 600, content: 'шаг 4', tools: [{ id: 't4', name: 'call', args: {}, status: 'ok', result: 'ok4' }] },
        ];
        const host = { signal: null, async save() {} };
        const compacted = await maybeCompact({ llm, items, host, system: 'sys', contextTokens: 4000 });
        assert.equal(compacted, true);
        assert.equal(prompts.length, 1);
        assert.match(prompts[0], /Главная цель пользователя/, 'сводчик должен видеть цель текущего хода');
        assert.equal(items.find(i => i.id === 'u2').compacted, undefined, 'lastUser должен остаться живым');
        assert.equal(items.find(i => i.id === 's1').compacted, true, 'старый summary помечен compacted');
        assert.equal(items.find(i => i.id === 'a1').compacted, true, 'ранний a1 свернут');
        assert.equal(items.find(i => i.id === 'a2').compacted, true, 'ранний a2 свернут');
        assert.equal(items.find(i => i.id === 'a3').compacted, undefined, 'свежий a3 сохранён');
        assert.equal(items.find(i => i.id === 'a4').compacted, undefined, 'свежий a4 сохранён');
        const liveSummaries = items.filter(i => !i.compacted && i.type === 'summary');
        assert.equal(liveSummaries.length, 1);
        assert.equal(liveSummaries[0].content, 'Сжатая сводка ранних шагов текущего хода.');
        assert.ok(liveSummaries[0].time < items.find(i => i.id === 'a3').time, 'mid-turn summary.time должен быть раньше a3 для хронологии UI');
        assert.ok(liveSummaries[0].compactedAt >= liveSummaries[0].time, 'compactedAt фиксирует реальный момент сжатия');
    });

    it('отбрасывает сводку при finish=length и повторяет с расширенным maxOutput (4096 → 8192)', async () => {
        const seenMaxOut = [];
        const llm = {
            name: 'thinking-model',
            contextTokens: 4000,
            async *stream({ maxOutput }) {
                seenMaxOut.push(maxOutput);
                if (seenMaxOut.length === 1) {
                    yield 'label: Qwen3.8-27B-F';
                    yield { type: 'finish', reason: 'length', done: true };
                    return;
                }
                yield 'Полная сводка: label Qwen3.8-27B-FP8, метапапка $ai/class.js.';
                yield { type: 'finish', reason: 'stop', done: true };
            },
        };
        const items = [
            { id: 'u1', type: 'user', time: 100, content: 'Ход 1 ' + 'a'.repeat(16000) },
            { id: 'a1', type: 'assistant', time: 200, content: 'Ответ 1' },
            { id: 'u2', type: 'user', time: 300, content: 'Ход 2' },
            { id: 'a2', type: 'assistant', time: 400, content: 'Ответ 2' },
        ];
        const host = { signal: null, async save() {} };
        const compacted = await maybeCompact({ llm, items, host, system: 'sys', contextTokens: 4000 });
        assert.equal(compacted, true);
        assert.deepEqual(seenMaxOut, [4096, 8192]);
        const note = items.find(i => i.type === 'summary');
        assert.ok(note);
        assert.match(note.content, /Полная сводка/);
        assert.doesNotMatch(note.content, /Qwen3\.8-27B-F$/);
    });
});

describe('Волна 1: inferInitialGroups, parseJSDocFromSource, ClientClass.LISTS, requisites live-refresh', () => {
    it('inferInitialGroups включает classes при запросе настройки лимитов/параметров/свойств', () => {
        const g = inferInitialGroups({
            items: [{ type: 'user', content: 'Надо запросить через провайдер характеристики модели и установить правильные лимиты' }],
        });
        assert.equal(g.has('classes'), true);
    });

    it('parseJSDocFromSource извлекает summary и params из кода class.js', () => {
        const src = `export default {
            /**
             * Запросить детали модели.
             * @param {object} params
             * @param {string} params.model — ID модели
             * @returns {Promise<object>} детали
             */
            async get_remote_model(params = {}) {}
        };`;
        const docs = parseJSDocFromSource(src);
        assert.ok(docs.get_remote_model);
        assert.match(docs.get_remote_model.description, /Запросить детали модели/);
        assert.equal(docs.get_remote_model.params.model?.type, 'string');
        assert.equal(docs.get_remote_model.params.model?.required, true);
    });

    it('$class.LISTS и $user.LISTS на клиенте включают body и metadata для сброса кэша по WS', () => {
        assert.ok(ClientClass.LISTS.includes('body'));
        assert.ok(ClientClass.LISTS.includes('metadata'));
        assert.ok(ClientUser.LISTS.includes('body'));
        assert.ok(ClientUser.LISTS.includes('metadata'));
        assert.ok(ClientUser.LISTS.includes('online'));
    });

    it('requisites/$handler/class.js подписывается на changed и обновляет поля на экране без затирания dirty-ввода', async () => {
        const { default: handler } = await importWorkModule('$server/$folder/$class/handlers/pages/form/system/requisites/$handler/class.js');
        const compDef = handler.component;
        const listeners = new Map();
        let bodyData = { label: 'Qwen3.8', model: 'qwen-id', maxTokens: 0, capabilities: [] };
        const fakeItem = {
            path: '/MODELS/odant/Qwen3.8',
            short: '/MODELS/odant/Qwen3.8',
            id: 'Qwen3.8',
            label: 'Qwen3.8',
            DATA: { label: 'Qwen3.8' },
            get metadata() {
                return Promise.resolve({
                    STATIC: [
                        { id: 'label', label: 'Название', type: 'string' },
                        { id: 'model', label: 'ID', type: 'String' },
                        { id: 'maxTokens', label: 'Макс. контекст', type: 'Number' },
                        { id: 'capabilities', label: 'Возможности', type: 'String', multiple: true, list: ['vision', 'functions', 'effort'] },
                    ],
                });
            },
            get body() {
                return Promise.resolve({ ...bodyData });
            },
            listen(ev, fn) {
                const set = listeners.get(ev) || new Set();
                set.add(fn);
                listeners.set(ev, set);
            },
            unlisten(ev, fn) {
                listeners.get(ev)?.delete(fn);
            },
            fire(ev) {
                for (const fn of [...(listeners.get(ev) || [])])
                    fn();
            },
        };

        const vm = Object.create(null);
        for (const [k, desc] of Object.entries(Object.getOwnPropertyDescriptors(compDef))) {
            if (k === '$item') continue;
            Object.defineProperty(vm, k, desc);
        }
        vm.$form = { syncFromView() {} };
        vm.$subviewHost = { refreshHeader() {} };
        vm.$item = fakeItem;
        compDef.$item.set.call(vm, fakeItem, null);
        await new Promise(r => setTimeout(r, 20));
        assert.equal(vm.editing.maxTokens, 0);

        // Внешнее обновление (например, update_class от агента → WS → item.fire('changed'))
        const hadWork = Object.prototype.hasOwnProperty.call(globalThis, 'WORK');
        const prevWork = globalThis.WORK;
        const toasts = [];
        globalThis.WORK = {
            notify: (text) => toasts.push(String(text)),
            notifyError: (text) => toasts.push(String(text)),
        };
        bodyData = { label: 'Qwen3.8', model: 'qwen-id', maxTokens: 262144, capabilities: ['vision', 'functions', 'effort'] };
        fakeItem.fire('changed');
        await new Promise(r => setTimeout(r, 120));
        assert.equal(vm.editing.maxTokens, 262144, 'чистая форма должна сразу показать обновлённый maxTokens');
        assert.equal(vm.editing.capabilities, 'vision, functions, effort');

        // Если пользователь начал редактировать вручную (dirty), внешнее событие не должно затирать ввод
        vm.editing.maxTokens = 131072;
        vm.onFormInput();
        assert.equal(vm.isDirty(), true);
        bodyData = { label: 'Qwen3.8', model: 'qwen-id', maxTokens: 500000, capabilities: ['vision'] };
        fakeItem.fire('changed');
        await new Promise(r => setTimeout(r, 120));
        assert.equal(vm.editing.maxTokens, 131072, 'dirty-ввод пользователя не затёрт');
        assert.ok(toasts.some(t => /обновлены на сервере/i.test(t)), 'предупреждение о внешнем обновлении показано тостом');
        if (hadWork) globalThis.WORK = prevWork;
        else delete globalThis.WORK;

        vm.detached();
        assert.equal(listeners.get('changed')?.size || 0, 0, 'отписка при detached');
    });
});

describe('Волна 1: песочница WORK (update_class values, подсказки read, schema params, $ai.chat, $provider.get_remote_model, TWIN_ASK_DENY)', () => {
    let tmpDir;
    let prevCwd;
    let prevWork;
    let prevServer;
    let mockServer;
    let mockPort;

    before(async () => {
        mockServer = http.createServer((req, res) => {
            if (req.url === '/v1/models') {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ data: [{ id: 'vllm/Qwen/Qwen3.8-27B-FP8' }] }));
                return;
            }
            if (req.url === '/v1/models/vllm%2FQwen%2FQwen3.8-27B-FP8' || req.url === '/v1/models/vllm/Qwen/Qwen3.8-27B-FP8') {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({
                    id: 'vllm/Qwen/Qwen3.8-27B-FP8',
                    max_model_len: 262144,
                    max_output_tokens: 32768,
                    supports_vision: true,
                    supports_tools: true,
                    supported_efforts: ['low', 'medium', 'xhigh'],
                }));
                return;
            }
            res.writeHead(404);
            res.end('not found');
        });
        await new Promise(resolve => mockServer.listen(0, '127.0.0.1', resolve));
        mockPort = mockServer.address().port;

        tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'work-wave1-'));
        fs.mkdirSync(path.join(tmpDir, '$server'), { recursive: true });
        fs.writeFileSync(path.join(tmpDir, '$server', 'class.js'), `export default { label: 'WORK', '#security': { USER: 'BOSS1' } };\n`, 'utf-8');
        fs.symlinkSync(path.resolve('$server', '$folder'), path.join(tmpDir, '$server', '$folder'), 'junction');
        fs.mkdirSync(path.join(tmpDir, 'USERS', 'BOSS1', '$user'), { recursive: true });
        fs.writeFileSync(path.join(tmpDir, 'USERS', 'BOSS1', '$user', 'class.js'), `export default { label: 'Босс' };\n`, 'utf-8');
        fs.mkdirSync(path.join(tmpDir, 'MODELS', '$domain'), { recursive: true });
        fs.writeFileSync(path.join(tmpDir, 'MODELS', '$domain', 'class.js'), `export default { label: 'Модели' };\n`, 'utf-8');
        fs.mkdirSync(path.join(tmpDir, 'MODELS', 'testprov', '$provider'), { recursive: true });
        fs.writeFileSync(path.join(tmpDir, 'MODELS', 'testprov', '$provider', 'class.js'), `export default {
    label: 'testprov',
    protocol: 'openai',
    baseUrl: 'http://127.0.0.1:${mockPort}/v1/chat/completions',
};\n`, 'utf-8');
        fs.mkdirSync(path.join(tmpDir, 'MODELS', 'testprov', 'DemoModel', '$ai'), { recursive: true });
        fs.writeFileSync(path.join(tmpDir, 'MODELS', 'testprov', 'DemoModel', '$ai', 'class.js'), `export default {
    label: 'DemoModel',
    model: 'vllm/Qwen/Qwen3.8-27B-FP8',
    version: 1,
};\n`, 'utf-8');

        prevCwd = process.cwd();
        prevWork = globalThis.WORK;
        prevServer = globalThis.$server;
        process.chdir(tmpDir);
        $server.merges = {};
        $server.sessions = {};
        globalThis.WORK = new $server();
        await globalThis.WORK.init;
    });

    after(async () => {
        if (mockServer) await new Promise(r => mockServer.close(r));
        await new Promise(r => setTimeout(r, 150));
        await closeDataDb().catch(() => {});
        try { closeIndexDb(); } catch {}
        globalThis.WORK = prevWork;
        globalThis.$server = prevServer;
        if (prevCwd) process.chdir(prevCwd);
        fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    const bossCtx = {
        cwd: '/',
        role: 'BOSS',
        session: { uid: 'BOSS1', isBoss: true },
        place: { path: '/' },
    };

    it('update_class({ values }) обновляет METADATA.STATIC, блокирует секреты и неизвестные поля', async () => {
        const res = await updateClass.run({
            path: '/MODELS/testprov/DemoModel',
            values: {
                maxTokens: 262144,
                maxOutput: 32768,
                capabilities: ['vision', 'functions', 'effort'],
                efforts: ['low', 'medium', 'xhigh'],
                effort: 'medium',
            },
        }, bossCtx);
        assert.match(res, /values \(maxTokens, maxOutput, capabilities, efforts, effort\)/);

        const item = await WORK.get_item('/MODELS/testprov/DemoModel');
        const data = await item.import();
        assert.equal(data.maxTokens, 262144);
        assert.equal(data.maxOutput, 32768);
        assert.equal(data.capabilities, 'vision, functions, effort');
        assert.equal(data.efforts, 'low, medium, xhigh');
        assert.equal(data.effort, 'medium');

        await assert.rejects(
            () => updateClass.run({ path: '/MODELS/testprov/DemoModel', values: { effort: 'ultra' } }, bossCtx),
            /недопустимое значение/i
        );
        await assert.rejects(
            () => updateClass.run({ path: '/MODELS/testprov/DemoModel', values: { nonexistent: 1 } }, bossCtx),
            /неизвестное статическое свойство/i
        );
        await assert.rejects(
            () => updateClass.run({ path: '/MODELS/testprov', values: { apiKey: 'demo-placeholder' } }, bossCtx),
            /секретное поле/i
        );
    });

    it('mustItem и describeClass дают подсказки по метапапке и update_class({ values })', async () => {
        await assert.rejects(
            () => mustItem('/MODELS/testprov/DemoModel/class.js', bossCtx),
            /\/MODELS\/testprov\/DemoModel\/\$ai\/class\.js.*update_class/
        );
        const item = await WORK.get_item('/MODELS/testprov/DemoModel');
        const desc = await describeClass(item, bossCtx);
        assert.match(desc, /статические свойства \(правка через update_class/);
        assert.match(desc, /maxTokens/);
    });

    it('schema инструмент показывает параметры методов из params и $method (chat)', async () => {
        const out = await schemaTool.run({ path: '/MODELS/testprov/DemoModel' }, bossCtx);
        assert.match(out, /- chat\([^)]*prompt\?: string/);
        assert.match(out, /- refresh_from_provider\(\) — Обновить параметры текущей модели/);
        const provOut = await schemaTool.run({ path: '/MODELS/testprov' }, bossCtx);
        assert.match(provOut, /- get_remote_model\(model: string\) — Запросить детали конкретной модели/);
        assert.match(provOut, /- list_remote\(refresh\?: boolean\)/);

        // Декларативный характер действий доходит через шлюз до политики: chat — outbound, test_model — probe
        const model = await WORK.get_item('/MODELS/testprov/DemoModel');
        await model.init;
        assert.equal(GATEWAY.resolveMember(model, 'chat')?.effect, 'outbound');
        assert.equal(GATEWAY.resolveMember(model, 'test_model')?.effect, 'probe');
        const liveCtx = { cwd: '/', role: 'BOSS', session: bossCtx.session, place: { path: '/' } };
        assert.equal((await callTool.permission({ path: '/MODELS/testprov/DemoModel', method: 'test_model', args: {} }, liveCtx))?.verdict, 'allow');
        const chatPerm = await callTool.permission({ path: '/MODELS/testprov/DemoModel', method: 'chat', args: { prompt: 'OK' } }, liveCtx);
        assert.equal(chatPerm?.verdict, 'ask');
        assert.equal(chatPerm?.noAlways, true);
        assert.equal(chatPerm?.risk, 'outbound');
    });

    it('$ai.streamChat валидирует пустые сообщения и принимает prompt/message', async () => {
        const item = await WORK.get_item('/MODELS/testprov/DemoModel');
        await item.init;
        const gen = item.streamChat({});
        await assert.rejects(() => gen.next(), /не переданы сообщения/);
    });

    it('$provider.get_remote_model и list_remote защищены от подмены baseUrl и path traversal; refresh_from_provider/test_connection имеют уровень BOSS (admin) в GATEWAY и обновляют кэш load/import', async () => {
        const prov = await WORK.get_item('/MODELS/testprov');
        await prov.init;
        assert.equal(GATEWAY.resolveMember(prov, 'test_connection')?.level, GATEWAY.LEVEL.BOSS, 'test_connection должен иметь уровень BOSS (admin) в шлюзе');
        // list_remote игнорирует внешний baseUrl, _allowBaseUrlOverride и инъекцию $provider/$ai
        const listRes = await prov.list_remote({
            baseUrl: 'http://127.0.0.1:1/evil',
            _allowBaseUrlOverride: true,
            $provider: { baseUrl: 'http://127.0.0.1:1/evil' },
            $ai: { baseUrl: 'http://127.0.0.1:1/evil' },
            refresh: true,
        });
        assert.equal(listRes.error, undefined, 'list_remote должен использовать сохранённый baseUrl провайдера');
        assert.ok(listRes.baseUrl.includes(`127.0.0.1:${mockPort}`));
        // Path traversal и query/fragment отклоняются
        const trav = await prov.get_remote_model({ model: '../../secret?x=1' });
        assert.equal(trav.ok, false);
        assert.match(trav.error, /некорректный|недопустимый/i);
        const dotdot = await prov.get_remote_model({ model: 'a/../b' });
        assert.equal(dotdot.ok, false);
        // Внешний baseUrl и инъекция $provider/$ai игнорируются
        const noSsrf = await prov.get_remote_model({
            model: 'vllm/Qwen/Qwen3.8-27B-FP8',
            baseUrl: 'http://127.0.0.1:1/evil',
            $provider: { baseUrl: 'http://127.0.0.1:1/evil' },
            $ai: { baseUrl: 'http://127.0.0.1:1/evil' },
        });
        assert.equal(noSsrf.ok, true, 'внешний params.baseUrl проигнорирован');
        assert.equal(noSsrf.detail?.maxTokens, 262144);
        assert.equal('raw' in noSsrf, false, 'сырой нефильтрованный ответ не возвращается');

        // Сбросим ранее записанные значения в 0, чтобы проверить обновление именно от провайдера
        await updateClass.run({
            path: '/MODELS/testprov/DemoModel',
            values: { maxTokens: 0, maxOutput: 0, capabilities: [], efforts: [] },
        }, bossCtx);
        const item = await WORK.get_item('/MODELS/testprov/DemoModel');
        await item.init;
        assert.equal(GATEWAY.resolveMember(item, 'refresh_from_provider')?.level, GATEWAY.LEVEL.BOSS, 'refresh_from_provider должен иметь уровень BOSS (admin) в шлюзе');

        // Не-BOSS получает отказ доступа в refresh_from_provider и test_connection
        await assert.rejects(
            () => item.refresh_from_provider({ session: { uid: 'GUEST_USER' } }),
            /Доступ запрещён|авториз/i
        );
        await assert.rejects(
            () => prov.test_connection({ session: { uid: 'GUEST_USER' } }),
            /Доступ запрещён|авториз/i
        );

        const sent = [];
        globalThis.$server.sessions = {
            s1: {
                sockets: {
                    w1: {
                        events: new Set(['/MODELS/testprov/DemoModel']),
                        ws: { send: msg => sent.push(JSON.parse(msg)) },
                    },
                },
            },
        };
        const res = await item.refresh_from_provider({ session: bossCtx.session });
        assert.equal(res.ok, true);
        assert.equal(res.updated.maxTokens, 262144);
        assert.equal(res.updated.maxOutput, 32768);
        assert.equal(res.updated.efforts, 'low, medium, xhigh');
        assert.ok(res.updated.capabilities.includes('vision'));
        assert.ok(res.updated.capabilities.includes('functions'));
        assert.ok(res.updated.capabilities.includes('effort'));
        assert.ok(sent.some(m => m.path === '/MODELS/testprov/DemoModel'), 'refresh_from_provider должен разослать WS-событие по узлу');

        // Кэш слияния ($server.merges) сброшен — повторные item.load() и item.import() отдают новые значения
        const reloadedSrc = await item.load();
        assert.match(reloadedSrc, /262144/, 'item.load() должен видеть обновлённый maxTokens (кэш merges сброшен)');
        const reloadedData = await item.import();
        assert.equal(reloadedData.maxTokens, 262144);
        assert.equal(reloadedData.maxOutput, 32768);
    });

    it('ask_agent(mode: ask) декларативно вырезает memory, planSafe-интерактивные и пишущие инструменты, а call разрешает только READ', async () => {
        const { createEnv } = await import('../sources/modules/agent/index.js');
        const askSession = { uid: 'BOSS1', isBoss: true, twinCall: { mode: 'ask', fromPath: '/', depth: 1 } };
        const env = await createEnv({
            place: globalThis.WORK,
            session: askSession,
            role: 'BOSS',
        });
        const tools = await env.makeTools(null, 1);
        const names = new Set(tools.map(t => t.name));
        for (const forbidden of ['memory', 'save_skill', 'write', 'connect_service', 'move_task', 'ask_user', 'set_task_title'])
            assert.equal(names.has(forbidden), false, forbidden + ' не должно быть в ask');
        assert.equal(names.has('read'), true, 'readonly read доступен');
        assert.equal(names.has('web_fetch'), true, 'web_fetch доступен в ask');
        assert.equal(names.has('call'), true, 'call доступен (ограничен READ)');

        // call в mode: ask отклоняет мутирующий метод (refresh_from_provider), но пропускает READ (list_remote)
        const askCtx = { cwd: '/', role: 'BOSS', session: askSession, place: { path: '/' } };
        const permMut = await callTool.permission({ path: '/MODELS/testprov/DemoModel', method: 'refresh_from_provider', args: {} }, askCtx);
        assert.equal(permMut?.verdict, 'deny');
        await assert.rejects(
            () => callTool.run({ path: '/MODELS/testprov/DemoModel', method: 'refresh_from_provider', args: {} }, askCtx),
            /режиме чтения ask_agent/
        );
        const permRead = await callTool.permission({ path: '/MODELS/testprov', method: 'list_remote', args: {} }, askCtx);
        assert.equal(permRead?.verdict, 'allow');
    });

    it('Волна 2: MERGE.mergeScripts не дублирует комментарии на нескольких слоях наследования', () => {
        const layer1 = `
const A = 1; // F28: inline comment A
const B = 2; // F28: inline comment B

/**
 * Документация функции helper.
 * @param {string} x — вход
 * @returns {string}
 */
export function helper(x) { return x; }

export default {
    /**
     * Метод foo.
     * @returns {number}
     */
    foo() { return A + B; },
};
`;
        let merged = layer1;
        for (let i = 0; i < 4; i++) {
            merged = MERGE.mergeScripts(merged, `export default { layer${i}: ${i} };`);
        }
        assert.equal((merged.match(/F28: inline comment A/g) || []).length, 1, 'inline-комментарий A ровно 1 раз после 4 слоёв');
        assert.equal((merged.match(/F28: inline comment B/g) || []).length, 1, 'inline-комментарий B ровно 1 раз после 4 слоёв');
        assert.equal((merged.match(/Документация функции helper/g) || []).length, 1, 'JSDoc helper ровно 1 раз');
        assert.equal((merged.match(/Метод foo/g) || []).length, 1, 'JSDoc foo ровно 1 раз');
        // Проверяем, что JSDoc остался привязан к методу foo и разбирается парсером
        const docs = parseJSDocFromSource(merged);
        assert.match(docs.foo?.description || '', /Метод foo/);
    });

    it('Волна 2: web_search ставит cooldown после anti-bot challenge и не долбит заблокированный движок повторно', async () => {
        fs.mkdirSync(path.join(tmpDir, 'PLUGINS', '$domain'), { recursive: true });
        fs.writeFileSync(path.join(tmpDir, 'PLUGINS', '$domain', 'class.js'), `export default { label: 'Плагины', modulesContainer: true };\n`, 'utf-8');
        fs.mkdirSync(path.join(tmpDir, 'PLUGINS', 'FlakySearch', '$plugin'), { recursive: true });
        fs.writeFileSync(path.join(tmpDir, 'PLUGINS', 'FlakySearch', '$plugin', 'class.js'), `export default {
    label: 'FlakySearch',
    capabilities: ['search'],
    ACCESS: { search: 'read' },
    SCHEMA: { search: { readonly: true, description: 'Поиск' } },
    async search() {
        globalThis.__flakySearchHits = (globalThis.__flakySearchHits || 0) + 1;
        throw new Error('DuckDuckGo HTML challenge 202');
    },
};\n`, 'utf-8');

        globalThis.__flakySearchHits = 0;
        resetServiceRegistry();
        resetSearchCooldown();
        globalThis.WORK.reset();
        const searchTool = webTools.find(t => t.name === 'web_search');
        const r1 = await searchTool.run({ query: 'Qwen3.8-27B' }, bossCtx);
        assert.equal(globalThis.__flakySearchHits, 1, 'первый вызов сходил в сервис 1 раз');
        assert.match(r1.error, /DuckDuckGo HTML challenge 202/);
        assert.match(r1.error, /cooldown.*web_fetch/i);

        const r2 = await searchTool.run({ query: 'Qwen3.8-27B context' }, bossCtx);
        assert.equal(globalThis.__flakySearchHits, 1, 'второй вызов пропустил заблокированный движок без повторного запроса');
        assert.match(r2.error, /временно пропущен \(cooldown/);

        resetSearchCooldown();
        delete globalThis.__flakySearchHits;
    });
});
