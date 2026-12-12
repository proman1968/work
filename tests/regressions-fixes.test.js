/**
 * Регрессионные тесты по 5 контурам исправлений:
 *  1) Автокомпактизация, кириллица, фоллбэк сжимателя, аварийное сжатие при context_length_exceeded и автоповтор при finish=length.
 *  2) Синхронизация кнопки «Разрешить» (approve, applyOffline с проверкой callId, always только при accept).
 *  3) Чтение .pdf/.doc без бинарного мусора, запрет CSV-парсинга OLE, табличное заполнение .docx.
 *  4) Коннектор 1С MCP: нормализация URL веб-клиента (/ru_RU/), 3 обязательных поля (url, login, password), безопасный старт без настроек.
 *  5) Сертификат Минцифры в песочнице и бандле.
 */
process.env.WORK_TEST = '1';
process.env.WORK_NO_BROWSER = '1';
process.env.WORK_PREWARM = '0';
process.env.WORK_RAG = '0';
process.env.WORK_WATCH = '0';
process.env.WORK_RECOVER = '0';
process.env.WORK_SCHEDULE = '0';
process.env.WORK_NOTIFY = '0';
process.env.WORK_SWEEP = '0';
process.env.WORK_RESUME_DOWNLOADS = '0';

import '../sources/reactor.js';
globalThis.ODA ??= function () {};
import '../sources/server/index.js';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import AdmZip from 'adm-zip';

import { estimateTokens } from '../sources/modules/agent/util.js';
import { runLoop, maybeCompact, parseContextOverflow } from '../sources/modules/agent/loop.js';
import { approve } from '../sources/modules/agent/session.js';
import { parseSpreadsheet, extractOfficeOrPdfTextAsync, buildDocumentBuffer } from '../sources/modules/office/index.js';
import { fillDocx } from '../sources/modules/agent/tools/docs.js';
import { normalize1COdataUrl } from '../sources/modules/mcp-1c/server.js';
import { $server } from '../sources/server/server.js';
import { getPublicOrigin, normalizePublicOrigin } from '../sources/host/config.js';
import { sameOrigin } from '../sources/host/websocket.js';
import { listSupportTicketsForWork } from '../sources/modules/support/index.js';
import * as LOGS from '../sources/server/logs.js';
import os from 'node:os';

globalThis.WORK ??= new $server();

const ROOT = path.resolve(import.meta.dirname, '..');

function makeHost(extra = {}) {
    return { mode: 'auto', signal: new AbortController().signal, allowed: new Set(), async save() {}, emit() {}, ...extra };
}

describe('1. Контекст, автокомпактизация и maxOutput', () => {
    it('estimateTokens: ASCII сохраняет 3.2, кириллица оценивается плотнее (без занижения)', () => {
        assert.equal(estimateTokens('x'.repeat(3200)), 1000);
        const ruTokens = estimateTokens('а'.repeat(2000));
        assert.ok(ruTokens >= 900, 'кириллица должна оцениваться плотнее: ' + ruTokens);
    });

    it('maybeCompact: при отказе compactModel переключается на fallbackLlm и ограничивает транскрипт его окном', async () => {
        const items = [
            { id: 'u1', type: 'user', content: 'задача 1', time: 1 },
            { id: 'a1', type: 'assistant', content: 'ответ 1 '.repeat(150), time: 2 },
            { id: 'u2', type: 'user', content: 'задача 2', time: 3 },
            { id: 'a2', type: 'assistant', content: 'ответ 2', time: 4, usage: { prompt: 80000 } },
            { id: 'u3', type: 'user', content: 'задача 3', time: 5 },
        ];
        const compactModel = {
            name: 'compact-broken',
            contextTokens: 8000,
            async *stream() { throw new Error('compactModel переполнена'); },
        };
        const mainReqs = [];
        const fallbackLlm = {
            name: 'main',
            contextTokens: 100000,
            maxOutput: 8192,
            async *stream(req) {
                mainReqs.push(req);
                yield 'Краткая сводка';
            },
        };
        const ok = await maybeCompact({
            llm: compactModel,
            fallbackLlm,
            items,
            host: makeHost(),
            system: 'S',
            contextTokens: 100000,
        });
        assert.equal(ok, true);
        assert.equal(mainReqs.length, 1);
        assert.ok(items.some(i => i.type === 'summary' && i.content.includes('Краткая сводка')));
    });

    it('runLoop: при ошибке prompt exceeds the 200000-token context сужает лимит, сжимает историю и повторяет ход', async () => {
        const items = [
            { id: 'u1', type: 'user', content: 'первый шаг', time: 1 },
            { id: 'a1', type: 'assistant', content: 'большой ответ 1', time: 2 },
            { id: 'u2', type: 'user', content: 'второй шаг', time: 3 },
        ];
        let step = 0;
        const llm = {
            name: 'mock-halogen',
            contextTokens: 262144,
            efforts: ['off', 'low', 'medium', 'high'],
            async *stream(req) {
                step++;
                const hasSummary = req.messages.some(m => typeof m.content === 'string' && m.content.includes('[Сводка'));
                if (step === 1) {
                    throw new Error('LLM halogen-qwen3.8-flash-next stream error 400: {"error":{"message":"prompt exceeds the 200000-token context","code":"context_length_exceeded"}}');
                }
                if (step === 2) {
                    yield 'Сводка истории';
                    return;
                }
                assert.ok(hasSummary, 'повторный запрос должен идти со сжатой сводкой');
                yield 'Готово после сжатия';
            },
        };
        const res = await runLoop({
            llm,
            items,
            tools: [],
            host: makeHost(),
            system: 'S',
        });
        assert.equal(res.status, 'done');
        assert.equal(res.content, 'Готово после сжатия');
        assert.equal(llm.contextTokens, 200000);
        assert.equal(parseContextOverflow('exceeds the 200000-token context')?.limit, 200000);
    });

    it('runLoop: при пустом ответе с finish=length автоматически снижает effort и повторяет ход', async () => {
        const items = [{ id: 'u1', type: 'user', content: 'проанализируй сложную задачу', time: 1 }];
        const effortsUsed = [];
        let call = 0;
        const llm = {
            name: 'mock-think',
            contextTokens: 200000,
            efforts: ['off', 'low', 'medium', 'high'],
            async *stream(req) {
                call++;
                effortsUsed.push(req.effort);
                if (call === 1) {
                    yield { type: 'reasoning', content: 'очень длинное рассуждение...' };
                    yield { type: 'finish', done: true, reason: 'length' };
                    return;
                }
                yield 'Итоговый ответ';
            },
        };
        const res = await runLoop({
            llm,
            items,
            tools: [],
            host: makeHost({ effort: 'high' }),
            system: 'S',
        });
        assert.equal(res.status, 'done');
        assert.equal(res.content, 'Итоговый ответ');
        assert.equal(effortsUsed.length, 2);
        assert.equal(effortsUsed[0], 'high');
        assert.equal(effortsUsed[1], 'medium');
    });
});

describe('2. Кнопка «Разрешить» и согласования', () => {
    it('runLoop: always=true при отклонении (accept=false) не сохраняет scope в host.allowed', async () => {
        const allowed = new Set();
        let step = 0;
        const tool = {
            name: 'danger_act',
            risk: 'write',
            parameters: { type: 'object', properties: {} },
            async run() { return 'ok'; },
        };
        const llm = {
            name: 'mock',
            contextTokens: 50000,
            async *stream() {
                step++;
                if (step === 1) {
                    yield { type: 'tool_calls', calls: [{ id: 'c1', name: 'danger_act', arguments: {} }] };
                    return;
                }
                yield 'отклонено';
            },
        };
        const h = makeHost({
            mode: 'ask',
            allowed,
            async wait() { return { accept: false, always: true, content: 'нельзя' }; },
        });
        const items = [{ id: 'u1', type: 'user', content: 'выполни', time: 1 }];
        const res = await runLoop({ llm, items, tools: [tool], host: h, system: 'S' });
        assert.equal(res.status, 'done');
        assert.equal(allowed.has('danger_act'), false);
    });

    it('approve: офлайн не подтверждает несовпадающий callId и идемпотентен для уже обработанного вызова', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'work-approve-test-'));
        const taskPath = path.join(dir, 't.task');
        const body = {
            version: 2,
            id: 't.task',
            status: 'waiting',
            waiting: { kind: 'approval', item: 'a1', call: 'call_current' },
            items: [
                {
                    id: 'a1',
                    type: 'assistant',
                    content: '',
                    tools: [
                        { id: 'call_old', name: 'write', status: 'ok', result: 'ok' },
                        { id: 'call_current', name: 'shell', status: 'approval', reason: 'test' },
                    ],
                },
            ],
        };
        fs.writeFileSync(taskPath, JSON.stringify(body), 'utf-8');
        const fakeFile = {
            id: '1000.TESTUID1.task',
            dir: taskPath,
            path: '/USERS/TESTUID1/task/1000.TESTUID1.task',
            DATA: { owner: 'TESTUID1' },
            async load() { return fs.readFileSync(taskPath, 'utf-8'); },
            async save_file({ post }) { fs.writeFileSync(taskPath, typeof post === 'string' ? post : JSON.stringify(post), 'utf-8'); },
        };
        try {
            const oldRes = await approve(fakeFile, { call: 'call_old', accept: true, session: { uid: 'TESTUID1' } });
            assert.equal(oldRes.ok, true, JSON.stringify(oldRes));
            assert.equal(oldRes.alreadyHandled, true);
            const after = JSON.parse(fs.readFileSync(taskPath, 'utf-8'));
            assert.equal(after.waiting?.call, 'call_current', 'ожидание call_current не должно быть тронуто кликом по call_old');

            const mismatchRes = await approve(fakeFile, { call: 'call_unknown', accept: true, session: { uid: 'TESTUID1' } });
            assert.equal(mismatchRes.ok, false);
            assert.equal(mismatchRes.stale, true);
        }
        finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });
});

describe('3. Документы (.doc, .pdf, .docx)', () => {
    it('parseSpreadsheet: отклоняет бинарный OLE2 (.doc) вместо бесконечного CSV-парсинга', () => {
        const ole = Buffer.from([0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1, 0x00, 0x00]);
        assert.throws(() => parseSpreadsheet(ole, 'doc'), /двоичный формат OLE/);
    });

    it('extractOfficeOrPdfTextAsync: читает кириллический whitepaper.pdf и отказывает на пустом PDF-скане', async () => {
        const pdfBuf = fs.readFileSync(path.join(ROOT, 'whitepaper.pdf'));
        const text = await extractOfficeOrPdfTextAsync(pdfBuf, 'pdf');
        assert.ok(text.includes('WORK'), 'текст whitepaper.pdf должен извлекаться');
        const emptyPdf = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF', 'ascii');
        await assert.rejects(() => extractOfficeOrPdfTextAsync(emptyPdf, 'pdf'), /текстового слоя/);
    });

    it('fillDocx: заполняет пустые правые ячейки табличного бланка без {{плейсхолдеров}}', () => {
        const buf = buildDocumentBuffer({
            html: '<table><tr><td>Полное наименование</td><td></td></tr><tr><td>ИНН</td><td>—</td></tr></table>',
        });
        const filledBuf = fillDocx(buf, {
            'Полное наименование': 'ООО «Восток»',
            'ИНН': '7701234567',
        });
        const zip = new AdmZip(filledBuf);
        const xml = zip.getEntry('word/document.xml').getData().toString('utf-8');
        assert.ok(xml.includes('ООО «Восток»'));
        assert.ok(xml.includes('7701234567'));
    });
});

describe('4. Коннектор 1С MCP и URL', () => {
    it('normalize1COdataUrl: отрезает /ru_RU/ и приводит веб-клиентский адрес к /odata/standard.odata/', () => {
        assert.equal(
            normalize1COdataUrl('https://1c.example.com/base/ru_RU/'),
            'https://1c.example.com/base/odata/standard.odata/'
        );
        assert.equal(
            normalize1COdataUrl('https://1c.example.com/base/odata/standard.odata'),
            'https://1c.example.com/base/odata/standard.odata/'
        );
    });

    it('sources/modules/mcp-1c/server.js: без настроек не падает и отдаёт статус-инструмент 1c_status', async () => {
        const res = await new Promise((resolve, reject) => {
            const p = spawn('node', [path.join(ROOT, 'sources/modules/mcp-1c/server.js')], {
                env: { ...process.env, ONEC_URL: '', ONEC_LOGIN: '', ONEC_PASSWORD: '' },
            });
            let out = '';
            p.stdout.on('data', d => {
                out += d;
                for (const line of out.split('\n').filter(Boolean)) {
                    try {
                        const j = JSON.parse(line);
                        if (j.id === 2) {
                            p.kill();
                            resolve(j);
                        }
                    }
                    catch { /* partial */ }
                }
            });
            p.on('error', reject);
            p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } }) + '\n');
            p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }) + '\n');
            setTimeout(() => { p.kill(); reject(new Error('timeout')); }, 5000);
        });
        assert.equal(res.result.tools[0].name, '1c_status');
    });

    it('у /PLUGINS/1C определены 3 обязательных поля (url, login, password)', async () => {
        await WORK.init;
        const mod1c = await WORK.get_item('/PLUGINS/1C');
        assert.equal(mod1c.type, '$plugin');
        const form = await mod1c.mcp_connection_get({ session: { $user: WORK } });
        assert.equal(form.hasForm, true);
        assert.deepEqual(
            form.fields.map(f => ({ id: f.id, required: f.required })),
            [
                { id: 'url', required: true },
                { id: 'login', required: true },
                { id: 'password', required: true },
            ]
        );
    });
});

describe('5. WebSocket publicUrl, /sw.js доступ, кэш support_list и курсорная пагинация логов', () => {
    it('getPublicOrigin / sameOrigin: учитывают WORK.DATA.publicUrl и приватные прокси-подсети, но режут cross-site', () => {
        assert.equal(normalizePublicOrigin('https://yuri.odant.org/extra/'), 'https://yuri.odant.org');
        const prevData = WORK.DATA;
        WORK.DATA = { ...(prevData || {}), publicUrl: 'https://yuri.odant.org/chat' };
        try {
            assert.equal(getPublicOrigin(), 'https://yuri.odant.org');
            assert.equal(sameOrigin({
                headers: { origin: 'https://yuri.odant.org', host: '127.0.0.1:8001' },
                socket: { remoteAddress: '10.0.0.5' },
            }), true, 'publicUrl в WORK.DATA разрешает Origin прокси даже без X-Forwarded-Host');
            assert.equal(sameOrigin({
                headers: { origin: 'https://yuri.odant.org', host: '172.18.0.2:8001', 'sec-fetch-site': 'same-origin' },
                socket: { remoteAddress: '172.18.0.1' },
            }), true, 'частная Docker-подсеть с Sec-Fetch-Site: same-origin разрешена');
            assert.equal(sameOrigin({
                headers: { origin: 'https://evil.example', host: '127.0.0.1:8001', 'sec-fetch-site': 'cross-site' },
                socket: { remoteAddress: '127.0.0.1' },
            }), false, 'cross-site отклонён всегда');
        }
        finally {
            WORK.DATA = prevData;
        }
    });

    it('WORK (класс $server) объявляет статическое поле publicUrl в схеме', async () => {
        await WORK.init;
        const fields = WORK.METADATA?.STATIC || [];
        assert.ok(fields.some(f => f?.id === 'publicUrl'), 'в METADATA.STATIC корня WORK должно быть поле publicUrl');
    });

    it('download(/sw.js): отдаёт /sw.js без прав BOSS (не 400)', async () => {
        await WORK.init;
        const sw = await WORK.get_item('/sw.js');
        assert.ok(sw, '/sw.js должен существовать в корне');
        const stream = await sw.download({ session: { uid: '', $user: null } });
        assert.ok(stream && typeof stream.destroy === 'function');
        stream.destroy();
    });

    it('support_list с sync=background: возвращает кэш мгновенно без ожидания внешнего хаба', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'work-sup-bg-'));
        try {
            fs.mkdirSync(path.join(dir, '#system'), { recursive: true });
            fs.writeFileSync(path.join(dir, '#system', 'support-tickets.json'), JSON.stringify({
                tickets: [{
                    ticketId: 'T-1',
                    ticketAccessKey: 'k1',
                    hubUrl: 'https://slow-hub.invalid',
                    createdByUid: 'U1',
                    createdByName: 'U1',
                    createdAt: 1000,
                    lastReadByUid: { U1: 500 },
                    cached: {
                        ticketId: 'T-1',
                        status: 'answered',
                        createdAt: 1000,
                        messages: [{ from: 'support', text: 'Ответ', time: 900 }],
                    },
                }],
            }), 'utf-8');
            const fakeStorage = {
                dir,
                constructor: { resolveUid: p => String(p?.session?.uid || '') },
                async roles() { return []; },
                async get_item() { return null; },
            };
            const slowFetch = () => new Promise(resolve => setTimeout(() => resolve({ ok: true, json: async () => ({ tickets: [] }) }), 3000));
            const t0 = Date.now();
            const res = await listSupportTicketsForWork(fakeStorage, { session: { uid: 'U1' }, sync: 'background' }, { fetchImpl: slowFetch });
            const took = Date.now() - t0;
            assert.equal(res.ok, true);
            assert.equal(res.tickets.length, 1);
            assert.equal(res.unreadTotal, 1);
            assert.ok(took < 500, `sync=background должен отвечать мгновенно (занял ${took}мс)`);
        }
        finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    it('logs.loadFeedWindow: курсорная пагинация limit/before/after по SQLite без чтения всех дней', async () => {
        await WORK.init;
        const fp = `/__TEST_FEED_${Date.now()}`;
        const storage = { path: fp, short: fp, type: '$structure' };
        const base = Date.UTC(2026, 11, 1, 10, 0, 0);
        for (let i = 0; i < 10; i++) {
            const t = base + i * 60_000;
            await LOGS.saveDataLogRow(storage, {
                time: t,
                sender: 'U1',
                message: `msg-${i}`,
                post: JSON.stringify({ time: t, sender: 'U1', content: `msg-${i}` }),
            });
        }
        const page1 = await LOGS.loadFeedWindow(storage, { limit: 4 });
        assert.equal(page1.rows.length, 4);
        assert.equal(page1.hasMore, true);
        assert.deepEqual(page1.rows.map(r => r.content), ['msg-6', 'msg-7', 'msg-8', 'msg-9']);

        const oldest1 = page1.rows[0];
        const page2 = await LOGS.loadFeedWindow(storage, { limit: 4, beforeTime: oldest1.time, beforeId: oldest1.logId });
        assert.equal(page2.rows.length, 4);
        assert.equal(page2.hasMore, true);
        assert.deepEqual(page2.rows.map(r => r.content), ['msg-2', 'msg-3', 'msg-4', 'msg-5']);

        const newest = page1.rows[page1.rows.length - 1];
        const t10 = base + 10 * 60_000;
        await LOGS.saveDataLogRow(storage, {
            time: t10,
            sender: 'U1',
            message: 'msg-10',
            post: JSON.stringify({ time: t10, sender: 'U1', content: 'msg-10' }),
        });
        const delta = await LOGS.loadFeedWindow(storage, { afterTime: newest.time, afterId: newest.logId, limit: 10 });
        assert.equal(delta.rows.length, 1);
        assert.equal(delta.rows[0].content, 'msg-10');
    });

    it('form/system/modules: reload() не вызывает reset() (иначе цикл WS changed -> reload -> ?reset)', async () => {
        const { default: modHandler } = await import('../$server/$folder/$class/$structure/$project/handlers/pages/form/system/modules/$handler/class.js');
        const comp = modHandler.component;
        let resetCalls = 0;
        const prevWork = globalThis.WORK;
        const modRoot = {
            path: '/PROJECTS/Восток/MODULES',
            reset() { resetCalls++; },
            listen() {},
            unlisten() {},
        };
        globalThis.WORK = {
            get_item: async (p) => (p === modRoot.path ? modRoot : null),
        };
        try {
            const ctx = {
                $item: {
                    path: '/PROJECTS/Восток',
                    reset() { resetCalls++; },
                    fetch: async (m) => (m === 'agent_staff_context' ? { systemModules: [], modRootPath: modRoot.path } : null),
                },
                $handler: {},
                get isModuleItem() { return false; },
                modulesRoot: null,
                systemModules: [],
                modRootPath: '',
                loading: false,
                error: '',
            };
            await comp.reload.call(ctx);
            assert.equal(resetCalls, 0, 'reload() для $project не должен вызывать reset() на MODULES или $item');
            assert.equal(ctx.modulesRoot, modRoot);
            assert.equal(ctx.loading, false);

            const modCtx = {
                $item: {
                    path: '/PROJECTS/Восток/MODULES/Учёт/Register',
                    reset() { resetCalls++; },
                },
                $handler: { isModuleSelf: true },
                get isModuleItem() { return true; },
                modulesRoot: null,
                systemModules: [],
                modRootPath: '',
                loading: false,
                error: '',
            };
            await comp.reload.call(modCtx);
            assert.equal(resetCalls, 0, 'reload() для $module не должен вызывать reset() на $item');
            assert.equal(modCtx.modulesRoot, modCtx.$item);
            assert.equal(modCtx.loading, false);
        }
        finally {
            globalThis.WORK = prevWork;
        }
    });

    it('PLUGINS показывает плоские $plugin (1C, 2GIS, Bitrix24, Ozon, Wildberries, YandexMarket) с category в главном дереве', async () => {
        await import('../sources/reactor.js');
        const { $server } = await import('../sources/server/server.js');
        const prevWork = globalThis.WORK;
        globalThis.WORK = new $server();
        try {
            await WORK.init;
            const plugs = await WORK.get_item('/PLUGINS');
            const plugsInfo = await plugs.info({ deep: 1, tree: 'main' });
            const ids = (plugsInfo.items || []).map(i => i.id);
            for (const id of ['1C', '2GIS', 'Bitrix24', 'Ozon', 'Wildberries', 'YandexMarket']) {
                assert.ok(ids.includes(id), `PLUGINS должен содержать ${id} (получено: ${ids.join(', ')})`);
            }
        }
        finally {
            globalThis.WORK = prevWork;
        }
    });

    it('installBaseModule, createBaseClass и tree-migration: плоские плагины в проекте без категорий и с иконками', async () => {
        const fs = await import('node:fs');
        const os = await import('node:os');
        const path = await import('node:path');
        await import('../sources/reactor.js');
        const { $server } = await import('../sources/server/server.js');
        const { installBaseModule, getNodeStaffContext, createBaseClass } = await import('../sources/modules/agent/node-rules.js');
        const { rewriteWorkPaths, needsTreeMigration, migrateTreeSync } = await import('../sources/host/tree-migration.js');
        const { createDemoWorkRoot } = await import('./helpers/demo-org.js');

        // 1. rewriteWorkPaths переводит старые пути /MODULES/... и /MODULES/Модели/... в /PLUGINS/... и /MODELS/...
        assert.equal(
            rewriteWorkPaths("ancestor: '/MODULES/Учёт и процессы/Register'"),
            "ancestor: '/PLUGINS/Register'"
        );
        assert.equal(
            rewriteWorkPaths("ancestor: '/MODULES/Модели/odant/Qwen3'"),
            "ancestor: '/MODELS/odant/Qwen3'"
        );
        assert.equal(
            rewriteWorkPaths("'/PROJECTS/Demo/MODULES/Учёт и процессы/Register/CATALOGS/Клиенты'"),
            "'/PROJECTS/Demo/PLUGINS/Register/CATALOGS/Клиенты'"
        );
        assert.equal(
            rewriteWorkPaths("'/PROJECTS/Demo/PLUGINS/1C'"),
            "'/PROJECTS/Demo/PLUGINS/1C'"
        );

        const tmp = createDemoWorkRoot([{ id: 'FlatProj', bossUid: 'U1' }]);
        const prevCwd = process.cwd();
        const prevWork = globalThis.WORK;
        try {
            process.chdir(tmp);
            globalThis.WORK = new $server();
            await WORK.init;
            const proj = await WORK.get_item('/PROJECTS/FlatProj');
            const asBoss = { session: { uid: 'U1', $user: { id: 'U1', path: '/USERS/U1' } } };

            // 2. installBaseModule кладёт 1C плоско в /PROJECTS/FlatProj/PLUGINS/1C с иконкой и русским label
            const inst = await installBaseModule(proj, { ...asBoss, post: JSON.stringify({ moduleId: '1C' }) });
            assert.equal(inst.ok, true);
            assert.equal(inst.path, '/PROJECTS/FlatProj/PLUGINS/1C');
            assert.equal(fs.existsSync(path.join(tmp, 'PROJECTS', 'FlatProj', 'PLUGINS', 'Коннекторы')), false);
            const proj1c = await WORK.get_item('/PROJECTS/FlatProj/PLUGINS/1C');
            assert.ok(proj1c, '1C установлен плоско в /PROJECTS/FlatProj/PLUGINS/1C');
            const info1c = await proj1c.info({ deep: 0 });
            assert.equal(info1c.icon, 'carbon:data-share');
            assert.equal(info1c.label, '1С:Предприятие (MCP OData)');

            // 3. getNodeStaffContext отмечает 1C как installed: true
            const ctx = await getNodeStaffContext(proj, asBoss);
            const item1c = ctx.systemModules.find(m => m.id === '1C');
            assert.ok(item1c, '1C есть в systemModules');
            assert.equal(item1c.installed, true, 'установленный плоский плагин отмечен installed: true');

            // 4. createBaseClass создаёт свой плагин прямо в /PROJECTS/FlatProj/PLUGINS и справочник внутри него
            const newMod = await createBaseClass(proj, { ...asBoss, post: JSON.stringify({ parentPath: '/PROJECTS/FlatProj/PLUGINS', id: 'CustomMod', label: 'Мой плагин', type: '$plugin' }) });
            assert.equal(newMod.path, '/PROJECTS/FlatProj/PLUGINS/CustomMod');
            const newCat = await createBaseClass(proj, { ...asBoss, post: JSON.stringify({ parentPath: '/PROJECTS/FlatProj/PLUGINS/CustomMod', id: 'Items', label: 'Элементы', type: '$catalog' }) });
            assert.equal(newCat.path, '/PROJECTS/FlatProj/PLUGINS/CustomMod/Items');

            // 5. migrateTreeSync переносит старую вложенную структуру проекта на плоскую PLUGINS/$plugin
            const legDir = path.join(tmp, 'PROJECTS', 'LegacyProj', 'MODULES', 'Учёт и процессы', 'Register', '$module');
            fs.mkdirSync(legDir, { recursive: true });
            fs.writeFileSync(path.join(legDir, 'class.js'), "export default { ancestor: '/MODULES/Учёт и процессы/Register' };\n", 'utf8');
            fs.mkdirSync(path.join(tmp, 'PROJECTS', 'LegacyProj', '$project'), { recursive: true });
            fs.writeFileSync(path.join(tmp, 'PROJECTS', 'LegacyProj', '$project', 'class.js'), "export default { label: 'Legacy' };\n", 'utf8');
            assert.equal(needsTreeMigration(tmp), true);
            migrateTreeSync(tmp);
            assert.equal(fs.existsSync(path.join(tmp, 'PROJECTS', 'LegacyProj', 'PLUGINS', 'Register', '$plugin', 'class.js')), true);
            assert.equal(fs.existsSync(path.join(tmp, 'PROJECTS', 'LegacyProj', 'MODULES')), false);
            assert.equal(needsTreeMigration(tmp), false);
        }
        finally {
            process.chdir(prevCwd);
            globalThis.WORK = prevWork;
            try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ }
        }
    });

    it('work-form _computeTabLabel: не возвращает [object Promise] для $item с _onEmpty', async () => {
        const captured = {};
        const prevOda = globalThis.ODA;
        globalThis.ODA = (spec) => { if (spec?.is) captured[spec.is] = spec; };
        try {
            await import(`../$server/$folder/handlers/pages/form/$handler/class.js?t=${Date.now()}`);
        }
        finally {
            globalThis.ODA = prevOda;
        }
        const comp = captured['work-form'];
        assert.ok(comp && typeof comp._computeTabLabel === 'function', 'work-form должен зарегистрироваться через ODA');
        let onEmptyHits = 0;
        const fakeItem = new Proxy({
            id: '1C',
            short: '/PROJECTS/Org/MODULES/1C',
            DATA: { label: '1С:Предприятие (MCP OData)' },
            get label() { return this.DATA.label; },
        }, {
            get(t, k) {
                if (k in t) return Reflect.get(t, k);
                if (typeof k === 'string') {
                    onEmptyHits++;
                    return Promise.resolve(null);
                }
                return undefined;
            },
        });
        assert.equal(comp._computeTabLabel(fakeItem, { id: 'system' }), '1С:Предприятие (MCP OData)');
        assert.equal(onEmptyHits, 0, '_computeTabLabel не должен обращаться к отсутствующим полям $item (уходит в _onEmpty)');

        const noDataLabel = new Proxy({
            id: 'Org',
            short: '/PROJECTS/Org',
            DATA: {},
            label: 'Организация',
        }, {
            get(t, k) {
                if (k in t) return Reflect.get(t, k);
                if (typeof k === 'string') {
                    onEmptyHits++;
                    return Promise.resolve(null);
                }
                return undefined;
            },
        });
        assert.equal(comp._computeTabLabel(noDataLabel, { id: 'chat' }), 'Организация');
        assert.equal(onEmptyHits, 0);
    });

    it('requisites / $class.save: toScript не ломается на bound-функциях, а save пишет только отличия (без дублирования $project)', async () => {
        const { $class: ClientClass } = await import('../sources/client/class.js');
        const { classScriptStatics } = await import('../sources/server/class/script.js');

        // 1. ClientClass.toScript пропускает bound/native-функции (из ODA/Reactor Proxy) и сохраняет валидный JS для стрелочных/анонимных функций
        const objWithFns = {
            label: 'Проект 1',
            boundMethod: (function demo() { return 1; }).bind({}),
            arrowFn: (x) => x + 1,
            anonFn: function (x) { return x * 2; },
            shorthand(x) { return x - 1; },
        };
        const clientScript = ClientClass.toScript(objWithFns);
        assert.ok(!clientScript.includes('[native code]'), 'bound/native функции не должны попадать в скрипт');
        const parsed = await WORK.constructor.importScript('export default ' + clientScript);
        assert.equal(parsed?.label, 'Проект 1');
        assert.equal(parsed?.arrowFn?.(2), 3);
        assert.equal(parsed?.anonFn?.(3), 6);
        assert.equal(parsed?.shorthand?.(5), 4);

        // 2. getDifference не падает при old=null/undefined/getter и не оставляет пустой METADATA: {}
        const oldWithNullAndGetter = {
            meta: null,
            get status() { return undefined; },
            METADATA: {
                STATIC: [{ id: 'inn', label: 'ИНН', type: 'string' }],
                STATIC_LAYOUT: [{ id: 'inn', kind: 'field', span: 3 }],
            },
        };
        const nextVal = {
            meta: { a: 1 },
            status: { ok: true },
            METADATA: {
                STATIC: [{ id: 'inn', label: 'ИНН', type: 'string' }],
                STATIC_LAYOUT: [{ id: 'inn', kind: 'field', span: 3 }],
            },
            label: 'Проект 1',
        };
        const pruned = classScriptStatics.pruneMeta(nextVal, oldWithNullAndGetter);
        const diff = classScriptStatics.getDifference(pruned, oldWithNullAndGetter);
        assert.deepEqual(diff.meta, { a: 1 });
        assert.deepEqual(diff.status, { ok: true });
        assert.equal(diff.label, 'Проект 1');
        assert.equal('METADATA' in diff, false, 'неизменённая METADATA не должна попадать в diff как пустой объект');

        // 3. $class.save() на проекте без собственного class.js (и без $distr_folder) пишет только изменённое поле
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'work-proj-save-'));
        const prevCwd = process.cwd();
        const prevWork = globalThis.WORK;
        try {
            fs.symlinkSync(path.join(prevCwd, '$server'), path.join(tmp, '$server'), 'junction');
            fs.cpSync(path.join(prevCwd, 'PROJECTS', '$domain'), path.join(tmp, 'PROJECTS', '$domain'), { recursive: true });
            fs.mkdirSync(path.join(tmp, 'PROJECTS', 'EmptyProj', '$project', '#system'), { recursive: true });
            process.chdir(tmp);
            const srv = new $server();
            globalThis.WORK = srv;
            await srv.init;
            const proj = await srv.get_item('/PROJECTS/EmptyProj');
            await proj.init;
            const rawBody = await proj.constructor.importScript(await proj.load());
            const payload = Object.defineProperties({}, Object.getOwnPropertyDescriptors(rawBody));
            payload.label = 'Проект 1';
            payload.inn = '7701234567';
            const post = ClientClass.toScript(payload);
            await proj.save({ post });
            const savedFile = path.join(tmp, 'PROJECTS', 'EmptyProj', '$project', 'class.js');
            assert.ok(fs.existsSync(savedFile), 'class.js должен создаться при сохранении реквизитов');
            const savedText = fs.readFileSync(savedFile, 'utf8');
            const savedObj = await proj.constructor.importScript(savedText);
            assert.equal(savedObj.label, 'Проект 1');
            assert.equal(savedObj.inn, '7701234567');
            assert.equal('isProject' in savedObj, false, 'поля типа $project не должны дублироваться в class.js проекта');
            assert.equal('METADATA' in savedObj, false, 'неизменённая METADATA типа $project не должна дублироваться');
        }
        finally {
            process.chdir(prevCwd);
            globalThis.WORK = prevWork;
            try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ }
        }
    });
});
