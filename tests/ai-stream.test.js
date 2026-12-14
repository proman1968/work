import '../sources/reactor.js';
import { Readable } from 'node:stream';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import aiDef, { resolveKey, gigachatToken, toGigaChatMessages } from '../$server/$folder/$class/$ai/class.js';

function sseLine(obj) {
    return 'data: ' + JSON.stringify(obj) + '\n';
}

let lastBody;
function installWork(chunks) {
    async function* fakeRes() {
        for (const c of chunks)
            yield Buffer.from(c);
    }
    globalThis.WORK = {
        https: {
            request(_opts, cb) {
                queueMicrotask(() => cb(Object.assign(fakeRes(), { statusCode: 200 })));
                return { on() {}, setTimeout() {}, destroy() {}, write(b) { lastBody = JSON.parse(b); }, end() {} };
            },
        },
    };
}

async function collect(ai, opts) {
    let out = '';
    const events = [];
    for await (const t of aiDef.streamChat.call(ai, opts))
        if (typeof t === 'string')
            out += t;
        else
            events.push(t);
    return { out, events };
}

const ai = {
    protocol: 'openai',
    baseUrl: 'https://x.test/v1/chat',
    model: 'm',
};
const messages = [{ role: 'user', content: 'hi' }];

describe('streamChat SSE: рваные чанки собираются без потерь', () => {
    it('строка, разорванная границей чанка, не глотается', async () => {
        const l1 = sseLine({ choices: [{ delta: { content: 'display:flex;' } }] });
        const l2 = sseLine({ choices: [{ delta: { content: 'padding: 16px;' } }] });
        const l3 = 'data: [DONE]\n';
        const all = l1 + l2 + l3;
        // рвём в неудобных местах: внутри JSON и внутри префикса
        const chunks = [all.slice(0, 10), all.slice(10, 25), all.slice(25, 41), all.slice(41)];
        installWork(chunks);
        assert.equal((await collect(ai, { messages })).out, 'display:flex;padding: 16px;');
    });

    it('многобайтный символ, разрезанный границей чанка, не портится', async () => {
        const all = Buffer.from(sseLine({ choices: [{ delta: { content: 'Расчёты' } }] }) + 'data: [DONE]\n');
        const cut = all.indexOf(Buffer.from('ё')) + 1; // посередине двухбайтного «ё»
        async function* fakeRes() { yield all.subarray(0, cut); yield all.subarray(cut); }
        globalThis.WORK = { https: { request(_o, cb) { queueMicrotask(() => cb(Object.assign(fakeRes(), { statusCode: 200 }))); return { on() {}, setTimeout() {}, destroy() {}, write() {}, end() {} }; } } };
        assert.equal((await collect(ai, { messages })).out, 'Расчёты');
    });

    it('целые строки по чанкам — поведение без изменений', async () => {
        installWork([
            sseLine({ choices: [{ delta: { content: 'a' } }] }),
            sseLine({ choices: [{ delta: { content: 'b' } }] }),
            'data: [DONE]\n',
        ]);
        assert.equal((await collect(ai, { messages })).out, 'ab');
    });
});

describe('streamChat: usage и токены кэша провайдера', () => {
    const usageOf = async usage => {
        installWork([sseLine({ choices: [{ delta: { content: 'ок' } }] }), sseLine({ usage }), 'data: [DONE]\n']);
        return (await collect(ai, { messages })).events.find(e => e.type === 'usage');
    };

    it('OpenAI: prompt_tokens — полный размер запроса, cached_tokens из prompt_tokens_details', async () => {
        const u = await usageOf({ prompt_tokens: 1000, completion_tokens: 20, total_tokens: 1020, prompt_tokens_details: { cached_tokens: 800 } });
        assert.equal(u.type, 'usage');
        assert.equal(u.prompt_tokens, 1000);
        assert.equal(u.completion_tokens, 20);
        assert.equal(u.total_tokens, 1020);
        assert.equal(u.cached_tokens, 800);
        assert.ok(u.ttftMs >= 1 && u.tokPerSec > 0);
    });

    it('DeepSeek: prompt_cache_hit_tokens; без кэша — cached_tokens: 0', async () => {
        assert.equal((await usageOf({ prompt_tokens: 500, completion_tokens: 5, prompt_cache_hit_tokens: 300, prompt_cache_miss_tokens: 200 })).cached_tokens, 300);
        const none = await usageOf({ prompt_tokens: 500, completion_tokens: 5 });
        assert.equal(none.cached_tokens, 0);
        assert.equal(none.total_tokens, 505);
    });

    it('Anthropic-поля: input_tokens без кэша → полный размер = input + чтение + запись кэша', async () => {
        const u = await usageOf({ input_tokens: 100, cache_read_input_tokens: 800, cache_creation_input_tokens: 50, output_tokens: 7 });
        assert.equal(u.prompt_tokens, 950);
        assert.equal(u.cached_tokens, 800);
        assert.equal(u.completion_tokens, 7);
        assert.equal(u.total_tokens, 957);
    });

    it('prompt_tokens имеет приоритет над input_tokens (шлюз уже суммировал кэш)', async () => {
        const u = await usageOf({ prompt_tokens: 900, input_tokens: 100, cache_read_input_tokens: 800, completion_tokens: 3 });
        assert.equal(u.prompt_tokens, 900);
        assert.equal(u.cached_tokens, 800);
    });
});

describe('streamChat: нативные tool_calls', () => {
    it('явный maxOutput задаёт лимит ответа, а не размер контекста', async () => {
        installWork(['data: [DONE]\n']);
        await collect(ai, { messages, maxOutput: 8192 });
        assert.equal(lastBody.max_tokens, 8192);
    });
    it('параллельные вызовы собираются по index, отдаются одним событием', async () => {
        installWork([
            sseLine({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'ls', arguments: '{"pa' } }] } }] }),
            sseLine({ choices: [{ delta: { tool_calls: [{ index: 1, id: 'c2', function: { name: 'read', arguments: '{"path":"/B"}' } }] } }] }),
            sseLine({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'th":"/A"}' } }] } }] }),
            sseLine({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] }),
            'data: [DONE]\n',
        ]);
        const tools = [{ type: 'function', function: { name: 'ls', parameters: { type: 'object', properties: {} } } }];
        const { events } = await collect(ai, { messages, tools });
        assert.deepEqual(lastBody.tools, tools);
        const tc = events.find(e => e.type === 'tool_calls');
        assert.deepEqual(tc.calls, [
            { id: 'c1', name: 'ls', arguments: { path: '/A' } },
            { id: 'c2', name: 'read', arguments: { path: '/B' } },
        ]);
    });

    it('конец ответа: finish_reason и [DONE] — событие finish; обрыв — done:false', async () => {
        installWork([sseLine({ choices: [{ delta: { content: 'a' }, finish_reason: 'length' }] }), 'data: [DONE]\n']);
        let fin = (await collect(ai, { messages })).events.find(e => e.type === 'finish');
        assert.equal(fin.reason, 'length');
        assert.equal(fin.done, true);
        installWork([sseLine({ choices: [{ delta: { content: 'a' } }] })]);
        fin = (await collect(ai, { messages })).events.find(e => e.type === 'finish');
        assert.equal(fin.reason, null);
        assert.equal(fin.done, false);
    });

    it('ошибка в SSE-потоке — исключение, а не тишина', async () => {
        installWork([sseLine({ error: { message: 'boom' } })]);
        await assert.rejects(() => collect(ai, { messages }), /boom/);
    });
});

describe('ключи моделей', () => {
    it('литерал / env: / secret: вверх по родителям', async () => {
        assert.equal(await resolveKey({}, 'sk-1'), 'sk-1');
        process.env.WORK_TEST_KEY = 'k-env';
        assert.equal(await resolveKey({}, 'env:WORK_TEST_KEY'), 'k-env');
        const provider = { read_secret: async ({ filename }) => filename === 'odant.json' ? { apiKey: 'k-sec' } : {} };
        const model = { read_secret: async () => ({}), $parent: provider };
        assert.equal(await resolveKey(model, 'secret:odant.json'), 'k-sec');
        await assert.rejects(() => resolveKey(model, 'secret:none.json'), /нет секрета/);
    });

    it('GigaChat: ключ из secret, запасной env GIGACHAT_KEY, иначе понятная ошибка', async () => {
        const prev = process.env.GIGACHAT_KEY;
        try {
            delete process.env.GIGACHAT_KEY;
            const provider = { read_secret: async ({ filename }) => filename === 'gigachat.json' ? { token: 'k-sec' } : {} };
            const model = { token: 'secret:gigachat.json', read_secret: async () => ({}), $parent: provider };
            assert.equal(await gigachatToken(model), 'k-sec');
            const bare = { token: 'secret:gigachat.json', read_secret: async () => ({}) };
            await assert.rejects(() => gigachatToken(bare), /нет секрета/);
            process.env.GIGACHAT_KEY = 'k-env';
            assert.equal(await gigachatToken(bare), 'k-env');
            assert.equal(await gigachatToken(model), 'k-sec');
            delete process.env.GIGACHAT_KEY;
            await assert.rejects(() => gigachatToken({ token: '' }), /не задан ключ/);
        }
        finally {
            if (prev === undefined)
                delete process.env.GIGACHAT_KEY;
            else
                process.env.GIGACHAT_KEY = prev;
        }
    });

    it('в коде шаблона GigaChat и Local нет зашитого ключа', async () => {
        const { AI_PROVIDER_PRESETS, buildProviderClassScripts } = await import('../sources/modules/trainer/index.js');
        const preset = AI_PROVIDER_PRESETS.find(p => p.id === 'GigaChat');
        const giga = buildProviderClassScripts(preset);
        assert.match(giga.providerScript, /secret:gigachat\.json/);
        const { default: localDef } = await import('../MODELS/Local/$provider/$folder/$class/$ai/class.js');
        assert.equal(localDef.protocol, 'local');
    });

    it('GigaChat: tool_calls → function_call, tool → function', () => {
        const out = toGigaChatMessages([
            { role: 'user', content: 'x' },
            { role: 'assistant', content: '', tool_calls: [{ id: 'a', type: 'function', function: { name: 'ls', arguments: '{"path":"/"}' } }] },
            { role: 'tool', tool_call_id: 'a', content: 'ok' },
        ]);
        assert.deepEqual(out[1].function_call, { name: 'ls', arguments: { path: '/' } });
        assert.deepEqual(out[2], { role: 'function', name: 'ls', content: 'ok' });
    });
});


// ── F28 (final 8.21): потолки тел и буферов ответа провайдера ──────────────

describe('F28: память не отдана провайдеру — потолки тел и SSE-буфера', () => {
    function installStatus(statusCode, chunks) {
        // Readable: и события on('data'/'end') (ветка ошибки), и async-итерация (SSE)
        const fakeRes = () => {
            const res = Readable.from(chunks.map(c => Buffer.isBuffer(c) ? c : Buffer.from(c)));
            res.statusCode = statusCode;
            return res;
        };
        globalThis.WORK = {
            https: {
                request(_opts, cb) {
                    queueMicrotask(() => cb(fakeRes()));
                    return { on() {}, setTimeout() {}, destroy() {}, write(b) { lastBody = JSON.parse(b); }, end() {} };
                },
            },
        };
    }

    it('тело ошибки 500 сверх 64 КБ — обрезано, а не скопировано целиком', async () => {
        installStatus(500, ['x'.repeat(200 * 1024)]);
        await assert.rejects(
            () => collect(ai, { messages }),
            e => /stream error 500/.test(e.message) && /обрезано на 64 КБ/.test(e.message) && e.message.length < 70_000,
            'гигантское тело ошибки прошло в сообщение целиком');
    });

    it('тело ошибки 500 короткое — целиком, без пометки об обрезке', async () => {
        installStatus(503, ['плата не оплачена']);
        await assert.rejects(
            () => collect(ai, { messages }),
            e => /stream error 503: плата не оплачена$/.test(e.message),
            'короткое тело ошибки искажено');
    });

    it('SSE-поток без переводов строк сверх 1 МБ — обрыв, а не вечный рост буфера', async () => {
        installStatus(200, ['data: ' + 'x'.repeat(2 * 1024 * 1024)]);
        await assert.rejects(
            () => collect(ai, { messages }),
            /строка потока превысила 1 МБ/,
            'поток без переводов строк не оборван');
    });

    it('JSON-ответ (generateImage) больше 16 МБ — отказ, а не копирование', async () => {
        // generateImage → httpsPostJson: чужой гигабайтный «ответ» не оседает в памяти
        installStatus(200, ['{"junk":"' + 'z'.repeat(20 * 1024 * 1024) + '}']);
        const imageAi = { protocol: 'openai', baseUrl: 'https://x.test', model: 'm', apiKey: 'sk-test', capabilities: 'image' };
        await assert.rejects(
            () => aiDef.generateImage.call(imageAi, { prompt: 'кот' }),
            /тело ответа больше 16 МБ/,
            'гигабайтный JSON-ответ принят');
    });

    it('SSE-поток anthropic без переводов строк — тот же потолок', async () => {
        installStatus(200, ['data: ' + 'y'.repeat(2 * 1024 * 1024)]);
        const anthropicAi = { protocol: 'anthropic', baseUrl: 'https://x.test/v1/messages', model: 'm', apiKey: 'sk-test' };
        await assert.rejects(
            () => collect(anthropicAi, { messages }),
            /строка потока превысила 1 МБ/,
            'anthropic-поток без переводов строк не оборван');
    });

    // ── R7 (8.35): оставшиеся пути чтения тела провайдера — тоже с потолком ──

    it('речь (speak): бинарный ответ больше 32 МБ — обрыв, а не копирование в память', async () => {
        installStatus(200, [Buffer.alloc(33 * 1024 * 1024, 1)]);
        const tts = { protocol: 'openai', baseUrl: 'https://x.test', model: 'm', apiKey: 'sk-test', capabilities: 'tts' };
        await assert.rejects(
            () => aiDef.speak.call(tts, { text: 'прочти' }),
            /ответ превысил 32 МБ/,
            'гигантский «WAV» скопирован в память');
    });

    it('list_remote: JSON-ответ больше 16 МБ — отказ, а не копирование', async () => {
        installStatus(200, ['{"junk":"' + 'z'.repeat(20 * 1024 * 1024) + '}']);
        const listAi = { protocol: 'openai', baseUrl: 'https://x.test', model: 'm', apiKey: 'sk-test' };
        const res = await aiDef.list_remote.call(listAi, {});
        assert.match(res.error, /list_remote: не удалось/);
        assert.ok(res.tried.some(u => /JSON-ответ превысил 16 МБ/.test(String(u))), 'потолок не сработал: ' + JSON.stringify(res.tried));
    });

    it('gigachat auth: ответ больше 16 МБ — обрыв, а не копирование', async () => {
        // свой фек-транспорт: gigachat пишет form-urlencoded (scope=…), а не JSON
        const fakeRes = () => {
            const res = Readable.from([Buffer.from('{"junk":"' + 'y'.repeat(20 * 1024 * 1024) + '"}')]);
            res.statusCode = 200;
            return res;
        };
        globalThis.WORK = {
            https: { request(_o, cb) { queueMicrotask(() => cb(fakeRes())); return { on() {}, setTimeout() {}, destroy() {}, write() {}, end() {} }; } },
        };
        const giga = { protocol: 'gigachat', baseUrl: 'https://x.test/v1/chat/completions', authUrl: 'https://a.x.test', model: 'm', token: 'k', scope: 'x' };
        await assert.rejects(
            () => collect(giga, { messages }),
            /GigaChat auth: ответ превысил 16 МБ/,
            'гигантский auth-ответ скопирован в память');
    });

    it('streamChat передаёт точный Content-Length в байтах UTF-8 (без chunked POST для bubo.exe/halogen)', async () => {
        let seenOpts = null;
        let seenPayload = '';
        async function* fakeRes() {
            yield Buffer.from(sseLine({ choices: [{ delta: { content: 'Привет!' } }] }) + 'data: [DONE]\n');
        }
        globalThis.WORK = {
            http: {
                request(opts, cb) {
                    seenOpts = opts;
                    queueMicrotask(() => cb(Object.assign(fakeRes(), { statusCode: 200 })));
                    return { on() {}, setTimeout() {}, destroy() {}, write(b) { seenPayload += String(b); }, end() {} };
                },
            },
        };
        const halogenAi = {
            protocol: 'halogen',
            baseUrl: 'http://127.0.0.1:8731/v1/chat/completions',
            model: 'halogen-qwen3.8-flash-next',
        };
        const res = await collect(halogenAi, { messages: [{ role: 'user', content: 'Привет! Представься коротко.' }] });
        assert.equal(res.out, 'Привет!');
        assert.equal(seenOpts.headers['Content-Length'], Buffer.byteLength(seenPayload, 'utf-8'));
        assert.ok(seenOpts.headers['Content-Length'] > seenPayload.length, 'Content-Length должен считаться в байтах UTF-8');
    });

    it('streamChat при пустом post ({}) берёт messages из params', async () => {
        let seenBody = null;
        async function* fakeRes() {
            yield Buffer.from(sseLine({ choices: [{ delta: { content: 'Ок' } }] }) + 'data: [DONE]\n');
        }
        globalThis.WORK = {
            http: {
                request(_opts, cb) {
                    queueMicrotask(() => cb(Object.assign(fakeRes(), { statusCode: 200 })));
                    return { on() {}, setTimeout() {}, destroy() {}, write(b) { seenBody = JSON.parse(b); }, end() {} };
                },
            },
        };
        const halogenAi = {
            protocol: 'halogen',
            baseUrl: 'http://127.0.0.1:8731/v1/chat/completions',
            model: 'halogen-qwen3.8-flash-next',
        };
        let out = '';
        for await (const t of aiDef.streamChat.call(halogenAi, { messages: [{ role: 'user', content: 'Тест' }] }, {}))
            if (typeof t === 'string') out += t;
        assert.equal(out, 'Ок');
        assert.deepEqual(seenBody.messages, [{ role: 'user', content: 'Тест' }]);
    });

    it('streamChat отдаёт tool_progress и метрики скорости (ttftMs, tokPerSec) при стриминге tool_calls', async () => {
        async function* fakeRes() {
            yield Buffer.from(sseLine({ choices: [{ delta: { content: 'Добавляю логику игры в файл.' } }] }));
            yield Buffer.from(sseLine({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'write', arguments: '{"path":"/$server/сапёр.html",' } }] } }] }));
            yield Buffer.from(sseLine({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '"content":"<html>...</html>"}' } }] } }] }));
            yield Buffer.from(sseLine({
                choices: [{ delta: {}, finish_reason: 'tool_calls' }],
                timings: { predicted_per_second: 64.2, prompt_per_second: 1450.5, cache_n: 120 },
                usage: { prompt_tokens: 300, completion_tokens: 45, total_tokens: 345 },
            }) + 'data: [DONE]\n');
        }
        globalThis.WORK = {
            http: {
                request(_opts, cb) {
                    queueMicrotask(() => cb(Object.assign(fakeRes(), { statusCode: 200 })));
                    return { on() {}, setTimeout() {}, destroy() {}, write() {}, end() {} };
                },
            },
        };
        const events = [];
        for await (const ev of aiDef.streamChat.call(
            { protocol: 'halogen', baseUrl: 'http://127.0.0.1:8731/v1/chat/completions', model: 'halogen-qwen3.8-flash-next' },
            { messages: [{ role: 'user', content: 'сделай сапёр' }] }
        )) {
            events.push(ev);
        }
        const tp = events.find(e => e?.type === 'tool_progress');
        assert.ok(tp, 'должно прийти событие tool_progress при стриминге tool_calls');
        assert.equal(tp.name, 'write');
        assert.ok(tp.chars > 0);
        const usage = events.find(e => e?.type === 'usage');
        assert.ok(usage, 'должно прийти событие usage');
        assert.equal(usage.tokPerSec, 64.2);
        assert.equal(usage.promptTokPerSec, 1450.5);
        assert.ok(usage.ttftMs >= 1);
    });
});
