/**
 * Характер действий методов (EFFECTS/effect), карточка подтверждения и purpose,
 * а также поля METADATA с multiple/optionsFrom.
 */
import '../sources/reactor.js';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as GATEWAY from '../sources/server/access/gateway.js';
import { decide, resolveApprovalScope } from '../sources/modules/agent/permissions.js';
import { workTools } from '../sources/modules/agent/tools/work.js';
import { runLoop, toSchema, toolNeedsPurpose, isValidPurpose, normalizePurpose } from '../sources/modules/agent/loop.js';
import { importWorkModule } from './helpers/work-import.js';

function scripted(steps) {
    let i = 0;
    return {
        name: 'mock', contextTokens: 100000,
        async *stream() {
            const step = steps[i++];
            if (!step)
                throw new Error('сценарий кончился');
            if (step.text)
                yield step.text;
            if (step.calls)
                yield { type: 'tool_calls', calls: step.calls.map((c, k) => ({ id: 'c' + i + '_' + k, name: c.name, arguments: c.args || {} })) };
            yield { type: 'usage', prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 };
        },
    };
}

function mkHost(extra = {}) {
    return { mode: 'auto', signal: new AbortController().signal, allowed: new Set(), async save() {}, emit() {}, ...extra };
}

describe('декларативный характер действий методов', () => {
    it('gateway.resolveMember возвращает effect из EFFECTS class.js и из $method (wrapper.$effect)', async () => {
        const item = {
            DATA: { EFFECTS: { probe_method: 'probe' }, ACCESS: { read_method: 'read' } },
            async probe_method() {},
            async read_method() {},
        };
        assert.equal(GATEWAY.resolveMember(item, 'probe_method')?.effect, 'probe');
        assert.equal(GATEWAY.resolveMember(item, 'read_method')?.effect, undefined);

        const methodItem = { DATA: {}, async chat() {} };
        const fn = methodItem.chat;
        Object.defineProperty(fn, '$effect', { value: 'outbound', enumerable: false, configurable: true });
        assert.equal(GATEWAY.resolveMember(methodItem, 'chat')?.effect, 'outbound');

        const { resolveMember } = GATEWAY;
        assert.equal(resolveMember(item, 'nonexistent'), null);
        assert.equal(resolveMember(item, '_private'), null);
    });

    it('$ai объявляет EFFECTS и metadata: probe у test_model, outbound у chat, multiple/optionsFrom у полей', async () => {
        const ai = (await import('../$server/$folder/$class/$ai/class.js')).default;
        const chat = (await import('../$server/$folder/$class/$ai/methods/chat/$method/class.js')).default;
        assert.equal(chat.effect, 'outbound');
        assert.equal(ai.EFFECTS.test_model, 'probe');
        assert.equal(ai.EFFECTS.streamChat, 'outbound');
        assert.equal(ai.EFFECTS.generateImage, 'outbound');
        const fields = Object.fromEntries((ai.METADATA.STATIC || []).map(f => [f.id, f]));
        assert.equal(fields.capabilities?.multiple, true);
        assert.equal(fields.efforts?.multiple, true);
        assert.notEqual(fields.capabilities?.allowOther, true);
        assert.notEqual(fields.efforts?.allowOther, true);
        assert.equal(fields.effort?.optionsFrom, 'efforts');
        assert.equal(fields.effort?.allowOther, false);
        assert.equal(fields.effort?.list, undefined);
        assert.equal(typeof ai.test_model, 'function');

        const provider = (await import('../$server/$folder/$class/$provider/class.js')).default;
        for (const method of ['list_remote', 'get_remote_model', 'create_inherit_list', 'test_connection'])
            assert.equal(provider.EFFECTS?.[method], 'outbound', '$provider.' + method + ' — внешний вызов');

        // test_model отправляет только фиксированный короткий probe без данных пользователя
        let seen = null;
        const ctx = {
            model: 'demo-model',
            DATA: { model: 'demo-model' },
            streamChat(options) {
                seen = options;
                return (async function* () {
                    yield 'OK';
                })();
            },
        };
        const res = await ai.test_model.call(ctx, { prompt: 'СЕКРЕТ ПОЛЬЗОВАТЕЛЯ', text: 'чужое', messages: [{ role: 'user', content: 'данные' }] });
        assert.equal(res.ok, true);
        assert.equal(res.text, 'OK');
        assert.equal(seen.prompt, 'ping');
        assert.equal(seen.maxOutput, 16);
        assert.ok(!JSON.stringify(seen).includes('СЕКРЕТ ПОЛЬЗОВАТЕЛЯ'));
        assert.ok(!JSON.stringify(seen).includes('данные'));
    });
});

describe('запрос подтверждения: эффекты call, проверка существования до карточки', () => {
    const callTool = workTools.find(t => t.name === 'call');
    const path = '/MODELS/odant/Qwen3.8-27B-FP8';

    function withFakeWork(fn) {
        const prev = globalThis.WORK;
        const item = {
            path,
            DATA: {
                EFFECTS: {
                    test_model: 'probe',
                    chat: 'outbound',
                    write_something: 'write',
                    boss_probe: 'probe',
                },
                ACCESS: { diagnose: 'read', boss_probe: 'admin' },
                AUTO_FIX: {},
            },
            async init() {},
            async test_model() { return 'pong'; },
            async chat() { return 'ответ'; },
            async write_something() { return 'записано'; },
            async boss_probe() { return 'admin'; },
            async diagnose() { return { ok: true, findings: [] }; },
        };
        globalThis.WORK = {
            async get_item(p) {
                return p === path ? item : null;
            },
        };
        return Promise.resolve()
            .then(() => fn(item))
            .finally(() => { globalThis.WORK = prev; });
    }

    it('probe/read выполняются без подтверждения; chat (outbound) — ask/noAlways/risk с показом текста, а не «изменение системы»', async () => {
        await withFakeWork(async () => {
            const host = { mode: 'auto', allowed: new Set() };
            const probe = await decide(callTool, { path, method: 'test_model', args: {} }, { host });
            assert.equal(probe.verdict, 'allow');
            assert.equal((await callTool.permission({ path, method: 'test_model', args: {} }, { host }))?.verdict, 'allow');

            const chatArgs = { prompt: 'Ответь одним словом: OK', maxOutput: 16 };
            const chat = await decide(callTool, { path, method: 'chat', args: chatArgs }, { host });
            assert.equal(chat.verdict, 'ask');
            assert.equal(chat.noAlways, true);
            assert.equal(chat.risk, 'outbound');
            assert.match(chat.reason, /внешн/i);
            assert.doesNotMatch(chat.reason, /изменение системы/i);
            const perm = await callTool.permission({ path, method: 'chat', args: chatArgs }, { host });
            assert.equal(perm.verdict, 'ask');
            assert.equal(perm.noAlways, true);
            assert.equal(perm.risk, 'outbound');

            const diag = await decide(callTool, { path, method: 'diagnose', args: {} }, { host });
            assert.equal(diag.verdict, 'allow');

            // probe не обходит права: admin-метод с effect probe всё равно требует подтверждения
            const bossProbe = await decide(callTool, { path, method: 'boss_probe', args: {} }, { host });
            assert.equal(bossProbe.verdict, 'ask');
            assert.equal(bossProbe.noAlways, true);

            // ask_agent(mode: ask) — только READ: probe с уровнем CALL отклоняется до карточки
            const twinHost = { mode: 'auto', allowed: new Set() };
            const twinCtx = { host: twinHost, session: { twinCall: { mode: 'ask' } } };
            const twinProbe = await decide(callTool, { path, method: 'test_model', args: {} }, twinCtx);
            assert.equal(twinProbe.verdict, 'deny');
            assert.match(twinProbe.reason, /режиме чтения/);

            // isReadOnlyAction не считает пробу безопасным чтением при запрете twinCall/BOSS
            const { isReadOnlyAction } = await import('../sources/modules/agent/tools/work/common.js');
            assert.equal(await isReadOnlyAction(callTool, { path, method: 'test_model', args: {} }, { host }), true);
            assert.equal(await isReadOnlyAction(callTool, { path, method: 'test_model', args: {} }, twinCtx), false);
            assert.equal(await isReadOnlyAction(callTool, { path, method: 'boss_probe', args: {} }, { host }), false);
        });
    });

    it('запись в защищённый путь — ask system; отсутствующий метод/путь — deny до карточки; у call нет общего scope', async () => {
        await withFakeWork(async () => {
            const host = { mode: 'auto', allowed: new Set() };
            const write = await decide(callTool, { path, method: 'write_something', args: {} }, { host });
            assert.equal(write.verdict, 'ask');
            assert.equal(write.noAlways, true);
            assert.equal(write.risk, 'system');
            assert.match(write.reason, /изменение системы/);

            const missingMethod = await decide(callTool, { path, method: 'nope', args: {} }, { host });
            assert.equal(missingMethod.verdict, 'deny');
            assert.match(missingMethod.reason, /недоступен/);
            assert.equal(missingMethod.noAlways, undefined);

            const missingPath = await decide(callTool, { path: '/MODELS/nope', method: 'chat', args: {} }, { host });
            assert.equal(missingPath.verdict, 'deny');
            assert.match(missingPath.reason, /не найдено/);

            const scope = resolveApprovalScope(callTool, { path: '/BOX', method: 'save' }, {});
            assert.equal(scope.noAlways, true);
            assert.equal(scope.key, null, 'у call нет общего scope на весь инструмент');
            const allowedHost = { mode: 'auto', allowed: new Set(['call']) };
            const writeCall = await decide(callTool, { path, method: 'write_something', args: {} }, { host: allowedHost });
            assert.equal(writeCall.verdict, 'ask', 'общее «call» в allowed не даёт разрешения на запись');
            assert.equal(writeCall.noAlways, true);
            const probeCall = await decide(callTool, { path, method: 'test_model', args: {} }, { host: allowedHost });
            assert.equal(probeCall.verdict, 'allow', 'probe разрешён по своим правам, без общего scope');
        });
    });
});

describe('purpose в вызовах, требующих подтверждения', () => {
    it('toSchema добавляет purpose инструментам, которые могут запросить подтверждение, и не трогает readonly', () => {
        const danger = { name: 'danger', risk: 'danger', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } };
        const readonly = { name: 'read', readonly: true, parameters: { type: 'object', properties: {} } };
        const plan = { name: 'todo_write', planSafe: true, parameters: { type: 'object', properties: {} } };
        assert.equal(toolNeedsPurpose(danger), true);
        assert.equal(toolNeedsPurpose(readonly), false);
        assert.equal(toolNeedsPurpose(plan), false);
        const ds = toSchema(danger).function.parameters;
        assert.equal(ds.properties.purpose.type, 'string');
        assert.ok(ds.required.includes('purpose') && ds.required.includes('path'));
        assert.equal(toSchema(readonly).function.parameters.properties.purpose, undefined);
        assert.equal(toSchema(plan).function.parameters.properties.purpose, undefined);
        assert.equal(isValidPurpose(''), false);
        assert.equal(isValidPurpose('...'), false);
        assert.equal(isValidPurpose('ок'), false);
        assert.equal(isValidPurpose('сохранить отчёт'), true);
        assert.equal(normalizePurpose('  сохранить   отчёт  '), 'сохранить отчёт');
    });

    it('runLoop: без осмысленного purpose карточка не показывается — ошибка агенту; с purpose — wait получает purpose и risk', async () => {
        const danger = { name: 'danger', risk: 'danger', parameters: { type: 'object', properties: {} }, run: () => 'сделано' };

        const asked1 = [];
        const items1 = [{ id: 'u', type: 'user', content: 'x' }];
        await runLoop({
            llm: scripted([{ calls: [{ name: 'danger', args: {} }] }, { text: 'итог' }]),
            system: 'S', items: items1, tools: [danger],
            host: mkHost({ wait: async req => { asked1.push(req); return { accept: true }; } }),
        });
        assert.equal(asked1.length, 0, 'карточка без purpose не показывается');
        assert.equal(items1[1].tools[0].status, 'error');
        assert.match(items1[1].tools[0].error, /purpose/i);

        const asked2 = [];
        const items2 = [{ id: 'u', type: 'user', content: 'x' }];
        await runLoop({
            llm: scripted([{ calls: [{ name: 'danger', args: { purpose: 'сделать важное дело' } }] }, { text: 'итог' }]),
            system: 'S', items: items2, tools: [danger],
            host: mkHost({ wait: async req => { asked2.push(req); return { accept: true }; } }),
        });
        assert.equal(asked2.length, 1);
        assert.equal(asked2[0].purpose, 'сделать важное дело');
        assert.equal(asked2[0].risk, 'danger');
        assert.equal(items2[1].tools[0].status, 'ok');
        assert.equal(items2[1].tools[0].purpose, 'сделать важное дело');
    });
});

describe('форма: multiple и optionsFrom', () => {
    it('requisites: чтение терпимо к массивам, хранение строкой из list, устаревшие значения и зависимый effort очищаются', async () => {
        const { default: handler } = await importWorkModule('$server/$folder/$class/handlers/pages/form/system/requisites/$handler/class.js');
        const compDef = handler.component;
        const listeners = new Map();
        let bodyData = {
            label: 'Модель',
            capabilities: ['vision', 'old_cap', 'vision'],
            efforts: ['low', 'high'],
            effort: 'removed',
            chosen: ['low', 'removed'],
        };
        let savedPayload = null;
        const fakeItem = {
            path: '/MODELS/p/m', short: '/MODELS/p/m', id: 'm', label: 'Модель',
            DATA: { label: 'Модель' },
            get metadata() {
                return Promise.resolve({
                    STATIC: [
                        { id: 'label', label: 'Название', type: 'String' },
                        { id: 'capabilities', label: 'Возможности', type: 'String', multiple: true, list: ['vision', 'tools'] },
                        { id: 'efforts', label: 'Уровни рассуждений', type: 'String', multiple: true, list: ['off', 'low', 'high'] },
                        { id: 'effort', label: 'Уровень по умолчанию', type: 'String', optionsFrom: 'efforts', allowOther: false },
                        { id: 'chosen', label: 'Выбранные уровни', type: 'String', multiple: true, optionsFrom: 'efforts' },
                    ],
                });
            },
            get body() { return Promise.resolve({ ...bodyData }); },
            listen(ev, fn) { const set = listeners.get(ev) || new Set(); set.add(fn); listeners.set(ev, set); },
            unlisten(ev, fn) { listeners.get(ev)?.delete(fn); },
            fire(ev) { for (const fn of [...(listeners.get(ev) || [])]) fn(); },
            async save(payload) { savedPayload = payload; bodyData = { ...bodyData, ...payload }; },
        };
        const vm = Object.create(null);
        for (const [k, desc] of Object.entries(Object.getOwnPropertyDescriptors(compDef))) {
            if (k === '$item') continue;
            Object.defineProperty(vm, k, desc);
        }
        vm.$form = { syncFromView() {} };
        vm.$subviewHost = { refreshHeader() {} };
        vm.$ = () => null;
        vm.$item = fakeItem;
        compDef.$item.set.call(vm, fakeItem, null);
        await new Promise(r => setTimeout(r, 30));

        assert.equal(vm.editing.capabilities, 'vision, old_cap', 'массив прочитан строкой через запятую');
        assert.equal(vm.editing.efforts, 'low, high');
        assert.equal(vm.editing.effort, '', 'значение вне источника очищено при чтении');
        assert.equal(vm.editing.chosen, 'low', 'multiple + optionsFrom фильтрует токены по источнику, а не очищает всё');

        // Источник efforts изменился — несоответствие effort не сохраняется, устаревший тег capabilities отбрасывается
        vm.editing.efforts = 'low';
        vm.editing.effort = 'high';
        vm.editing.chosen = 'low, high';
        vm.editing.capabilities = 'vision, old_cap';
        vm.onFormInput();
        await vm.save();
        assert.ok(savedPayload, 'save вызван');
        assert.equal(savedPayload.capabilities, 'vision');
        assert.equal(savedPayload.efforts, 'low');
        assert.equal(savedPayload.effort, '');
        assert.equal(savedPayload.chosen, 'low', 'multiple + optionsFrom: выпавшее значение не сохраняется');

        // Пустой источник: multiple + optionsFrom очищается при сохранении, даже если изменение пришло не из UI-события
        vm.editing.efforts = '';
        vm.editing.chosen = 'low';
        vm.onFormInput();
        await vm.save();
        assert.equal(savedPayload.chosen, '', 'пустой источник очищает multiple + optionsFrom при сохранении');
        vm.detached();
    });
});
