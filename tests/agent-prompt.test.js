/**
 * Кэш-дружественный контекст (hardening 2.1): стабильный system первым, изменчивая часть среды — отдельным сообщением
 * в конце; история между ходами остаётся неизменным префиксом (на этом держится prompt cache провайдера).
 */
import '../sources/reactor.js';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runLoop, toMessages, splitSystem, systemText, maybeCompact, resolveTurnEffort, pickAllowedEffort, createThinkSplitter, VOLATILE_HEAD, EMPTY_NUDGE } from '../sources/modules/agent/loop.js';
import { estimateTokens } from '../sources/modules/agent/util.js';
import { stableToolOrder } from '../sources/modules/agent/index.js';
import { listing, metaTools } from '../sources/modules/agent/tools/meta.js';

function scripted(steps, log = []) {
    let i = 0;
    return {
        name: 'mock', contextTokens: 100000, requests: log,
        async *stream(req) {
            log.push(req);
            const step = steps[i++];
            if (!step)
                throw new Error('сценарий кончился на шаге ' + i);
            if (step.text)
                yield step.text;
            if (step.calls)
                yield { type: 'tool_calls', calls: step.calls.map((c, k) => ({ id: 'c' + i + '_' + k, name: c.name, arguments: c.args || {} })) };
            yield { type: 'usage', prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 };
        },
    };
}

const host = (extra = {}) => ({ mode: 'auto', signal: new AbortController().signal, allowed: new Set(), async save() {}, emit() {}, ...extra });
const PARAMS = { type: 'object', properties: {} };
const ls = { name: 'ls', readonly: true, parameters: PARAMS, run: () => 'a\nb' };

describe('splitSystem / toMessages', () => {
    it('строка — только стабильная часть; части — stable первым system, volatile отдельным user в конце', () => {
        assert.deepEqual(splitSystem('S'), { stable: 'S', volatile: '' });
        assert.deepEqual(splitSystem({ stable: 'A', volatile: 'B' }), { stable: 'A', volatile: 'B' });
        assert.deepEqual(splitSystem(undefined), { stable: '', volatile: '' });
        assert.equal(systemText({ stable: 'A', volatile: 'B' }), 'A\n\nB');
        assert.equal(systemText('A'), 'A');
        const items = [{ id: 'u', type: 'user', content: 'привет' }];
        const plain = toMessages('S', items);
        assert.deepEqual(plain, [{ role: 'system', content: 'S' }, { role: 'user', content: 'привет' }]);
        const split = toMessages({ stable: 'STABLE', volatile: 'Сейчас: 10:00' }, items);
        assert.deepEqual(split, [
            { role: 'system', content: 'STABLE' },
            { role: 'user', content: 'привет' },
            { role: 'user', content: VOLATILE_HEAD + 'Сейчас: 10:00' },
        ]);
        assert.ok(VOLATILE_HEAD.includes('не реплика пользователя'));
    });

    it('только одно сообщение system — первым (шаблоны моделей не терпят system посреди диалога)', () => {
        const items = [
            { id: 'u', type: 'user', content: 'x' },
            { id: 'a', type: 'assistant', content: '', tools: [{ id: 't', name: 'ls', args: {}, status: 'ok', result: 'ok' }] },
        ];
        const msgs = toMessages({ stable: 'S', volatile: 'V' }, items);
        assert.equal(msgs.filter(m => m.role === 'system').length, 1);
        assert.equal(msgs[0].role, 'system');
        assert.equal(msgs.at(-1).content, VOLATILE_HEAD + 'V');
    });

    it('служебное сообщение — перед скриншотами, пустое volatile — не добавляется', () => {
        const items = [
            { id: 'u', type: 'user', content: 'x' },
            { id: 'a', type: 'assistant', content: '', tools: [{ id: 't', name: 'computer_screenshot', args: {}, status: 'ok', result: 'экран', images: [{ url: 'data:image/png;base64,AAAA', label: 'экран' }] }] },
        ];
        const msgs = toMessages({ stable: 'S', volatile: 'V' }, items, new Map());
        assert.equal(msgs.at(-2).content, VOLATILE_HEAD + 'V');
        assert.ok(Array.isArray(msgs.at(-1).content), 'скриншоты — последним сообщением');
        assert.equal(toMessages({ stable: 'S', volatile: '' }, items, new Map()).filter(m => String(m.content).startsWith(VOLATILE_HEAD)).length, 0);
    });
});

describe('runLoop: префикс контекста между ходами', () => {
    it('stable не меняется, volatile меняется — всё до служебного сообщения идентично между запросами', async () => {
        const log = [];
        let n = 0;
        const items = [{ id: 'u', type: 'user', content: 'что в BOX' }];
        await runLoop({
            llm: scripted([{ calls: [{ name: 'ls' }] }, { calls: [{ name: 'ls' }] }, { text: 'готово' }], log),
            system: async () => ({ stable: 'СТАБИЛЬНАЯ ЧАСТЬ', volatile: 'Сейчас: 10:0' + (n++) }),
            items, tools: [ls], host: host(),
        });
        assert.equal(log.length, 3);
        const tails = log.map(r => r.messages.at(-1));
        assert.ok(tails.every(t => t.role === 'user' && t.content.startsWith(VOLATILE_HEAD)));
        assert.deepEqual(tails.map(t => t.content.slice(VOLATILE_HEAD.length)), ['Сейчас: 10:00', 'Сейчас: 10:01', 'Сейчас: 10:02']);
        const bodies = log.map(r => r.messages.slice(0, -1));
        assert.equal(bodies[0][0].content, 'СТАБИЛЬНАЯ ЧАСТЬ');
        for (let i = 1; i < bodies.length; i++)
            assert.deepEqual(bodies[i].slice(0, bodies[i - 1].length), bodies[i - 1], 'запрос ' + i + ': префикс прошлого хода изменился');
        assert.ok(bodies[2].length > bodies[0].length, 'история растёт только в конце');
    });

    it('строка system (разовые вызовы) работает как раньше: без служебного сообщения', async () => {
        const log = [];
        await runLoop({ llm: scripted([{ text: 'ок' }], log), system: 'S', items: [{ id: 'u', type: 'user', content: 'x' }], tools: [], host: host() });
        assert.deepEqual(log[0].messages.map(m => m.role), ['system', 'user']);
    });

    it('подсказка после пустого хода идёт после служебного сообщения; оценка system учитывает обе части', async () => {
        const noted = [];
        const log = [];
        let first = true;
        const llm = {
            name: 'mock', contextTokens: 100000,
            async *stream(req) {
                log.push(req);
                if (first) { first = false; yield { type: 'usage', prompt_tokens: 1, completion_tokens: 0, total_tokens: 1 }; return; }
                yield 'ок';
            },
        };
        const system = { stable: 'стабильная часть', volatile: 'изменчивая часть' };
        await runLoop({ llm, system, items: [{ id: 'u', type: 'user', content: 'x' }], tools: [], host: host({ noteContext: c => noted.push(c) }) });
        const second = log[1].messages;
        assert.equal(second.at(-1).content, EMPTY_NUDGE);
        assert.equal(second.at(-2).content, VOLATILE_HEAD + 'изменчивая часть');
        assert.equal(noted[0].system, estimateTokens(systemText(system)));
    });

    it('сжатие контекста принимает system по частям', async () => {
        const llm = scripted([{ text: 'сводка' }]);
        const items = [{ id: 'u', type: 'user', content: 'коротко' }, { id: 'a', type: 'assistant', content: 'ок' }];
        assert.equal(await maybeCompact({ llm, items, host: host(), system: { stable: 'S', volatile: 'V' } }), false);
    });
});

describe('детерминированный порядок инструментов', () => {
    it('listing навыков/субагентов: показ по имени независимо от порядка чтения, набор первых max не меняется', () => {
        const mk = names => new Map(names.map(n => [n, { name: n, meta: { description: 'описание ' + n }, body: '' }]));
        const out = listing(mk(['zeta', 'alpha', 'mid']));
        assert.deepEqual(out.split('\n').map(l => l.split(':')[0]), ['- alpha', '- mid', '- zeta']);
        assert.equal(out, listing(mk(['mid', 'zeta', 'alpha'])));
        assert.deepEqual(listing(mk(['c', 'b', 'a']), 2).split('\n').map(l => l.split(':')[0]), ['- a', '- b'], 'сначала сортируются по имени, затем берутся первые max (a, b)');
    });

    it('stableToolOrder: по имени, не зависит от входного порядка, вход не мутируется', () => {
        const names = ['svc_b_x', 'mcp_a_z', 'svc_a_y', 'mcp_a_a'];
        const a = stableToolOrder(names.map(name => ({ name })));
        const b = stableToolOrder([...names].reverse().map(name => ({ name })));
        assert.deepEqual(a.map(t => t.name), ['mcp_a_a', 'mcp_a_z', 'svc_a_y', 'svc_b_x']);
        assert.deepEqual(b.map(t => t.name), a.map(t => t.name));
        const input = names.map(name => ({ name }));
        stableToolOrder(input);
        assert.deepEqual(input.map(t => t.name), names);
    });
});

describe('управление effort моделью и субагентами, потоковый <think> и изоляция субагентов', () => {
    it('resolveTurnEffort: автоопределение по сложности задачи и уважение выбора модели', () => {
        const shortMsg = [{ id: 'u', type: 'user', content: 'Привет! Как дела?' }];
        assert.equal(resolveTurnEffort(undefined, shortMsg, 0), 'low');
        assert.equal(resolveTurnEffort(undefined, shortMsg, 1), 'low');
        assert.equal(resolveTurnEffort('off', shortMsg, 0), 'off');
        const analysisMsg = [{ id: 'u', type: 'user', content: 'Проанализируй обороты по счёту 62 и рассчитай итог' }];
        assert.equal(resolveTurnEffort(undefined, analysisMsg, 0), 'medium');
        const archMsg = [{ id: 'u', type: 'user', content: 'Спроектируй архитектуру модуля и проведи комплексный рефакторинг' }];
        assert.equal(resolveTurnEffort(undefined, archMsg, 0), 'high');
        assert.equal(resolveTurnEffort('high', shortMsg, 0), 'high', 'явный выбор модели не понижается');
        // Для модели со списком efforts: ['low', 'medium', 'xhigh'] (например Qwen3.8 27b) выбор всегда строго из списка
        const qwenEfforts = ['low', 'medium', 'xhigh'];
        assert.equal(resolveTurnEffort(undefined, archMsg, 0, qwenEfforts), 'xhigh', 'high приводится к xhigh из списка модели');
        assert.equal(resolveTurnEffort('high', shortMsg, 0, qwenEfforts), 'xhigh');
        assert.equal(resolveTurnEffort('off', shortMsg, 0, qwenEfforts), 'low', 'off приводится к минимальному допустимому low');
        assert.equal(resolveTurnEffort(undefined, analysisMsg, 0, qwenEfforts), 'medium');
        assert.equal(pickAllowedEffort('xhigh', ['off', 'low', 'medium', 'high']), 'high');
    });

    it('createThinkSplitter: потоковое отделение <think>…</think> в reasoning без утечки в content', () => {
        let content = '';
        let reasoning = '';
        const sp = createThinkSplitter(c => { content += c; }, r => { reasoning += r; });
        for (const ch of ['  <th', 'ink>\nшаг 1: ', 'проверить данные</th', 'ink>\nГотовый ответ'])
            sp.push(ch);
        sp.flush();
        assert.equal(reasoning, 'шаг 1: проверить данные');
        assert.equal(content, 'Готовый ответ');
    });

    it('todo_write переключает effort текущего цикла, а субагент task получает свой effort и не ломает todos/noteContext родителя', async () => {
        const log = [];
        const subLog = [];
        const noted = [];
        let currentEffort;
        let todos = [];
        const todoTool = metaTools.find(t => t.name === 'todo_write');
        const taskTool = metaTools.find(t => t.name === 'task');
        const h = host({
            setEffort: v => { currentEffort = v; },
            getTodos: () => todos,
            setTodos: v => { todos = v; },
            noteContext: c => noted.push(c),
        });
        const subLlm = scripted([{ text: 'Отчёт субагента' }], subLog);
        const env = {
            agents: new Map([['explore', { name: 'explore', meta: { tools: 'readonly', effort: 'low' }, body: 'Исследователь' }]]),
            skills: new Map(),
            config: { subagentModel: '/MODULES/Модели/sub' },
            loadImage: async () => null,
            llmFor: async () => subLlm,
            makeSystemParts: async () => ({ stable: 'SUB', volatile: '' }),
            makeTools: async () => [ls],
        };
        const mainLlm = scripted([
            {
                calls: [
                    { name: 'todo_write', args: { todos: [{ content: 'Собрать данные', status: 'in_progress' }, { content: 'Сделать вывод', status: 'pending' }], effort: 'high' } },
                    { name: 'task', args: { agent: 'explore', prompt: 'Найди файлы', effort: 'medium' } },
                ],
            },
            {
                calls: [
                    { name: 'todo_write', args: { todos: [{ content: 'Собрать данные', status: 'completed' }, { content: 'Сделать вывод', status: 'completed' }], effort: 'low' } },
                ],
            },
            { text: 'Итог готов' },
        ], log);
        const items = [{ id: 'u', type: 'user', content: 'Выполни задачу' }];
        const res = await runLoop({
            llm: mainLlm,
            system: 'MAIN',
            items,
            tools: [ls, todoTool, taskTool],
            host: h,
            ctx: { env },
        });
        assert.equal(res.status, 'done');
        assert.equal(log[0].effort, 'low', 'первый ход обычной реплики — low');
        assert.equal(log[1].effort, 'high', 'после todo_write(effort=high) следующий ход идёт с high');
        assert.equal(log[2].effort, 'low', 'после todo_write(effort=low) финальный ход идёт с low');
        assert.equal(subLog.length, 1, 'субагент выполнился за 1 ход без ложной [Самопроверки] по открытым todos родителя');
        assert.equal(subLog[0].effort, 'medium', 'субагент получил effort=medium от вызывающей модели');
        assert.equal(noted.length, 3, 'noteContext вызывался только для 3 ходов родителя, субагент его не перезаписывал');
    });
});

describe('ленивая подгрузка групп инструментов (tools_enable) для экономии стартового контекста', () => {
    it('на первом ходе отправляются только ядро и tools_enable; после tools_enable открывается группа dev', async () => {
        const { inferInitialGroups } = await import('../sources/modules/agent/tools/tool-groups.js');
        const { estimateTokens } = await import('../sources/modules/agent/util.js');
        const log = [];
        const dummy = (name, extra = {}) => ({
            name,
            description: 'Инструмент ' + name + ' ' + 'x'.repeat(120),
            parameters: { type: 'object', properties: { p: { type: 'string', description: 'параметр' } } },
            readonly: true,
            run: async () => name + ':ok',
            ...extra,
        });
        const allTools = [
            dummy('ls'), dummy('read'), dummy('write'), dummy('task'), dummy('skill'), dummy('ask_user'),
            dummy('grep'), dummy('git_status'), dummy('apply_patch'),
            dummy('browser_open'), dummy('browser_snapshot'),
            dummy('describe_class'), dummy('find_objects'),
            dummy('os_info'), dummy('shell'),
        ];
        const llm = scripted([
            { calls: [{ name: 'tools_enable', args: { groups: ['dev'] } }] },
            { calls: [{ name: 'git_status', args: {} }] },
            { text: 'Статус проверен' },
        ], log);
        const items = [{ id: 'u1', type: 'user', content: 'Привет!' }];
        const res = await runLoop({
            llm,
            system: 'MAIN',
            items,
            tools: allTools,
            lazyTools: true,
            initialToolGroups: inferInitialGroups({ place: { path: '/' }, items }),
            host: host(),
        });
        assert.equal(res.status, 'done');
        assert.equal(log.length, 3);
        const turn0Names = (log[0].tools || []).map(s => s.function.name);
        assert.ok(turn0Names.includes('ls') && turn0Names.includes('tools_enable'), 'в стартовом наборе есть ядро и tools_enable: ' + turn0Names.join(','));
        assert.ok(!turn0Names.includes('git_status') && !turn0Names.includes('browser_open') && !turn0Names.includes('os_info'),
            'тяжёлые группы не уходят в первый запрос: ' + turn0Names.join(','));
        const turn1Names = (log[1].tools || []).map(s => s.function.name);
        assert.ok(turn1Names.includes('git_status') && turn1Names.includes('grep'), 'после tools_enable(dev) инструменты группы dev появились на следующем ходе');
        assert.ok(!turn1Names.includes('browser_open'), 'незапрошенные группы остались скрыты');
        assert.ok(estimateTokens(log[0].tools) < estimateTokens(allTools.map(t => ({ type: 'function', function: t }))),
            'размер стартовых схем меньше полного набора');
    });
});

describe('сторожок деградации потока (эмодзи-хвост и зацикливание)', () => {
    it('detectStreamDegeneration и runLoop обрезают хвост случайных эмодзи, сохраняя полезный текст', async () => {
        const { detectStreamDegeneration } = await import('../sources/modules/agent/loop.js');
        assert.equal(detectStreamDegeneration('Обычный ответ с парой смайлов 😊 👍'), null);
        const spam = 'Итог: в организации 3 отдела.\n' + '🌿 📂 💡 🚀 🎯 🔑 ⚙️ 📊 🧭 📌 📅 💼 🏷️ 🧩 🛠️ 📈 📚 📝 🎉 '.repeat(2);
        const cleaned = detectStreamDegeneration(spam);
        assert.equal(cleaned, 'Итог: в организации 3 отдела.');

        const loopStream = {
            name: 'mock', contextTokens: 100000,
            async *stream() {
                yield 'Итог по делу: всё готово.';
                yield '🌿📂💡🚀🎯🔑⚙️📊🧭📌📅💼🏷️🧩🛠️📈📚📝🎉🔥';
                yield 'это не должно попасть';
            },
        };
        const res = await runLoop({
            llm: loopStream,
            system: 'MAIN',
            items: [{ id: 'u1', type: 'user', content: 'что тут' }],
            tools: [ls],
            host: host(),
        });
        assert.equal(res.status, 'done');
        assert.equal(res.content, 'Итог по делу: всё готово.');
    });
});

describe('aiLayers / loadDocs: чтение слоёв не шлёт WS reset по дереву', () => {
    it('aiLayers и loadDocs чистят кэш только локально (localOnly), без WS-уведомлений и reset предков', async () => {
        await import('../sources/server/index.js');
        const { $server } = await import('../sources/server/server.js');
        const { aiLayers, loadDocs } = await import('../sources/modules/agent/resources.js');
        const W = globalThis.WORK || new $server();
        globalThis.WORK = W;
        await W.init;
        const sent = [];
        const fakeSess = {
            uid: 'TEST_AI_LAYERS',
            sockets: {
                s1: {
                    events: ['', '/$server', '/$server/$folder/$class/ai', '/$server/$folder/$class/ai/skills'],
                    ws: { readyState: 1, send(msg) { sent.push(msg); } },
                },
            },
        };
        $server.sessions['__test_ai_layers'] = fakeSess;
        try {
            const layers = await aiLayers(W);
            assert.ok(layers.length > 0, 'найдены слои ai/');
            await loadDocs(W, 'skills');
            await new Promise(r => setTimeout(r, 150));
            assert.equal(sent.length, 0, 'чтение aiLayers/loadDocs не должно рассылать WS-сбросы: ' + sent.join(','));
        }
        finally {
            delete $server.sessions['__test_ai_layers'];
        }
    });
});
