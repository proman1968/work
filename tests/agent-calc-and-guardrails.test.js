/**
 * Тесты доработок агентской системы WORK:
 * - eval_data (изолированный worker_threads + vm, лимит времени и памяти, точный расчёт ОСВ);
 * - компактный read_table (TSV по умолчанию, очистка IEEE-754 хвостов, честная пагинация под бюджет);
 * - микросжатие только с MICRO_COMPACT_AT (0.50) + сохранение >= KEEP_FULL_TURNS (6) полных ходов;
 * - разделение картинок screen / document (PDF из read не переотправляется как скриншот пользователя);
 * - детектор зацикливания чтения, бюджеты/таймаут/circuit-breaker task, учёт ретраев length и телеметрия.
 */
import '../sources/reactor.js';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { $server } from '../sources/server/server.js';
import { closeIndexDb } from '../sources/host/index-db.js';
import { closeDataDb } from '../sources/data/db.js';
import {
    runLoop, toMessages, normalizeShots, collectShots, collectDocumentImages,
    KEEP_FULL_TURNS, MICRO_COMPACT_AT, OLD_RESULT_MAX, LENGTH_NUDGE,
} from '../sources/modules/agent/loop.js';
import { calcTools, runCalcInWorker } from '../sources/modules/agent/tools/calc.js';
import { docTools, formatTableWindow } from '../sources/modules/agent/tools/docs.js';
import { workTools } from '../sources/modules/agent/tools/work.js';
import { metaTools, SUBAGENT_MAX_OUTPUT, SUBAGENT_MAX_TURNS, SUBAGENT_SOFT_DEADLINE_NUDGE } from '../sources/modules/agent/tools/meta.js';
import { resetScopeCache } from '../sources/modules/agent/tools/services.js';
import { cleanFloatCell } from '../sources/modules/office/index.js';
import { computeStats } from '../$server/$folder/$file/$task/handlers/pages/form/file/$handler/ui/docs.js';

const PNG_1X1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
const host = (extra = {}) => ({ mode: 'auto', signal: new AbortController().signal, allowed: new Set(), async save() {}, emit() {}, ...extra });

describe('eval_data: изоляция, лимиты и точный расчёт таблиц', () => {
    it('блокирует доступ к process, require, fs, eval и new Function', async () => {
        const res = await runCalcInWorker({
            code: `
                let fnBlocked = false;
                try { new Function('return 1')(); } catch { fnBlocked = true; }
                let evalBlocked = false;
                try { eval('1+1'); } catch { evalBlocked = true; }
                return {
                    hasProcess: typeof process !== 'undefined',
                    hasRequire: typeof require !== 'undefined',
                    hasFetch: typeof fetch !== 'undefined',
                    fnBlocked,
                    evalBlocked,
                    calc: sum([{ v: '1 200,50' }, { v: '300.25' }], 'v'),
                };
            `,
        });
        assert.equal(res.result.hasProcess, false);
        assert.equal(res.result.hasRequire, false);
        assert.equal(res.result.hasFetch, false);
        assert.equal(res.result.fnBlocked, true);
        assert.equal(res.result.evalBlocked, true);
        assert.equal(res.result.calc, 1500.75);
    });

    it('останавливает бесконечный цикл по таймауту (worker.terminate)', async () => {
        const t0 = Date.now();
        await assert.rejects(
            runCalcInWorker({ code: 'while (true) {}', timeoutMs: 250 }),
            /превышен лимит времени/,
        );
        assert.ok(Date.now() - t0 < 2500, 'таймаут сработал быстро');
    });

    it('останавливает перерасход памяти (resourceLimits) без падения процесса', async () => {
        await assert.rejects(
            runCalcInWorker({
                code: 'const arr = []; while (true) arr.push(new Array(100000).fill("x"));',
                maxMemoryMb: 32,
                timeoutMs: 5000,
            }),
            /лимит|памяти|времени|остановка/i,
        );
    });

    it('cleanFloatCell убирает IEEE-754 хвосты, сохраняя коды/версии/обычные числа', () => {
        assert.equal(cleanFloatCell('121743.16999999993'), '121743.17');
        assert.equal(cleanFloatCell('9113722.139999993'), '9113722.14');
        assert.equal(cleanFloatCell('-29163.169999999925'), '-29163.17');
        assert.equal(cleanFloatCell(1068680.8000000007), '1068680.8');
        assert.equal(cleanFloatCell('1.0.149'), '1.0.149');
        assert.equal(cleanFloatCell('7700000001'), '7700000001');
        assert.equal(cleanFloatCell('3.14159265'), '3.14159265');
    });

    it('read_table (TSV по умолчанию, json опция) и честная пагинация под charBudget', () => {
        const rows = Array.from({ length: 30 }, (_, i) => ({
            'Дом': `Дом №${i + 1}`,
            'Начислено': cleanFloatCell(1000 + i + 0.16999999993),
            'Оплачено': '900',
        }));
        const tsv = formatTableWindow({
            sheet: 'Лист_1', sheets: ['Лист_1'], columns: ['Дом', 'Начислено', 'Оплачено'],
            rows, offset: 0, limit: 200, charBudget: 600,
        });
        assert.match(tsv, /# Лист: Лист_1 \| Всего строк: 30/);
        assert.match(tsv, /hasMore=true \| nextOffset=/);
        assert.match(tsv, /eval_data/);
        assert.match(tsv, /1000\.17\t900/);

        const nextOff = Number(tsv.match(/nextOffset=(\d+)/)[1]);
        assert.ok(nextOff > 1 && nextOff < 30);

        const jsonOut = JSON.parse(formatTableWindow({
            sheet: 'Лист_1', sheets: ['Лист_1'], columns: ['Дом', 'Начислено', 'Оплачено'],
            rows, offset: nextOff, limit: 200, format: 'json', charBudget: 20000,
        }));
        assert.equal(jsonOut.offset, nextOff);
        assert.equal(jsonOut.returned, 30 - nextOff);
        assert.equal(jsonOut.hasMore, false);
        assert.equal(jsonOut.nextOffset, null);
    });
});

describe('eval_data + read_table на реальном дереве WORK (контрольный кейс ОСВ)', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'work-calc-'));
    const USER = 'U000000000000001';
    const write = (rel, data) => {
        const p = path.join(tmp, rel);
        fs.mkdirSync(path.dirname(p), { recursive: true });
        fs.writeFileSync(p, data);
    };
    let prevWork;
    let prevCwd;
    let WORK;
    let testXlsxPath = '';

    before(async () => {
        prevWork = globalThis.WORK;
        prevCwd = process.cwd();
        for (const p of ['$server/$folder', '$server/$folder/$class', '$server/$folder/$file'])
            write(p + '/class.js', 'export default {}');
        write('$server/class.js', `export default { label: 'WORK', '#security': { BOSS: ['${USER}'] } }`);
        write(`USERS/${USER}/$user/class.js`, `export default { label: 'Аналитик' }`);
        write('ORG/$class/class.js', `export default {
            label: 'Организация', ROLES: { BOSS: { label: 'Руководитель' } },
            '#security': { BOSS: ['${USER}'] },
        }`);

        // Создаём .xlsx с реальной многоуровневой структурой ОСВ 62 (6 строк шапки, группы, внегрупповые дома, 10 мес., 62.02, Итого)
        const months = ['Январь 26', 'Февраль 26', 'Март 26', 'Апрель 26', 'Май 26', 'Июнь 26', 'Июль 26', 'Август 26', 'Сентябрь 26', 'Октябрь 26'];
        const aoa = [
            ['ООО "Управление МКД"', '', '', '', '', '', '', '', ''],
            ['Оборотно-сальдовая ведомость по счету 62', '', '', '', '', '', '', '', ''],
            ['Отбор: Население', '', '', '', '', '', '', '', ''],
            ['Счет', 'Сальдо на начало', '', 'Обороты за период', '', 'Сальдо на конец', '', 'Разница Д', 'Разница'],
            ['Контрагенты', 'Дебет', 'Кредит', 'Дебет', 'Кредит', 'Дебет', 'Кредит', '', ''],
            ['Период', '', '', '', '', '', '', '', ''],
        ];
        const houseDefs = [
            { group: 'ТСЖ "Вектор"', name: 'Новочеркасский б-р д.11', begD: 1000000, begC: 0, m4: 10000000.12, m5: 9800000.05 },
            { group: 'ТСЖ "Вектор"', name: 'Новочеркасский б-р д.15', begD: 2000000, begC: 0, m4: 12000000.03, m5: 11500000.02 },
            { group: '', name: 'Население МКД', begD: 0, begC: 1502435.57, m4: 664682.19, m5: 516625.07 },
            { group: '', name: 'ул. Маленковская д.10', begD: 0, begC: 175031.94, m4: 486672.56, m5: 444030.57 },
        ];
        const totalD4 = houseDefs.reduce((s, h) => s + h.m4 * 10, 0) + 175031.94;
        const totalD5 = houseDefs.reduce((s, h) => s + h.m5 * 10, 0) + 175031.94;
        aoa.push(['62', '3000000', '1677467.51', String(totalD4.toFixed(2)), String(totalD5.toFixed(2)), '', '', '', '']);
        aoa.push(['62.01', '3000000', '1677467.51', String((totalD4 - 175031.94).toFixed(2)), String((totalD5 - 175031.94).toFixed(2)), '', '', '', '']);
        aoa.push(['Население', '3000000', '1677467.51', String((totalD4 - 175031.94).toFixed(2)), String((totalD5 - 175031.94).toFixed(2)), '', '', '', '']);
        aoa.push(['ТСЖ "Вектор"', '3000000', '', '220000001.5', '213000000.7', '', '', '', '']);
        for (const h of houseDefs) {
            aoa.push([h.name, String(h.begD || ''), String(h.begC || ''), String((h.m4 * 10).toFixed(2)), String((h.m5 * 10).toFixed(2)), '', '', '', '']);
            for (let mi = 0; mi < months.length; mi++) {
                aoa.push(['Обороты за ' + months[mi], '', '', mi === 2 ? String(h.m4 - 0.00000000007) : String(h.m4), String(h.m5), '', '', '', '']);
            }
        }
        aoa.push(['62.02', '', '', '175031.94', '175031.94', '', '', '', '']);
        aoa.push(['Население', '', '', '175031.94', '175031.94', '', '', '', '']);
        aoa.push(['ул. Маленковская д.10', '', '', '175031.94', '175031.94', '', '', '', '']);
        aoa.push(['Обороты за Январь 26', '', '', '175031.94', '175031.94', '', '', '', '']);
        aoa.push(['Итого', '', '', String(totalD4.toFixed(2)), String(totalD5.toFixed(2)), '', '', '', '']);

        process.chdir(tmp);
        WORK = new $server();
        globalThis.WORK = WORK;
        await WORK.init;
        const wt = workTools.find(t => t.name === 'write_table');
        const wtRes = await wt.run(
            { path: '/ORG/осв62.xlsx', sheets: { 'Лист_1': aoa } },
            { session: { uid: USER, principal: { kind: 'user', id: USER } }, place: null, entry: {} },
        );
        const m = String(wtRes).match(/(\/ORG\/\S+\.xlsx)/);
        testXlsxPath = m ? m[1] : '/ORG/$class/BOSS/осв62.xlsx';
    });

    after(async () => {
        globalThis.WORK = prevWork;
        try { await closeIndexDb(); } catch {}
        try { await closeDataDb(); } catch {}
        process.chdir(prevCwd);
        fs.rmSync(tmp, { recursive: true, force: true });
    });

    it('eval_data точно сводит месяцы и дома (включая внегрупповые и 62.02), а ход помечается untrusted', async () => {
        const evalTool = calcTools.find(t => t.name === 'eval_data');
        const readTableTool = docTools.find(t => t.name === 'read_table');
        const entry = {};
        const ctx = {
            session: { uid: USER },
            role: 'BOSS',
            entry,
        };
        const tsvPreview = await readTableTool.run({ path: testXlsxPath, offset: 0, limit: 25 }, { ...ctx, entry: {} });
        assert.match(tsvPreview, /# Лист: Лист_1/);
        assert.match(tsvPreview, /hasMore=true \| nextOffset=25/);

        const out = JSON.parse(await evalTool.run({
            path: testXlsxPath,
            code: `
                const byMonth = {};
                const houses = [];
                for (let i = 0; i < rawRows.length; i++) {
                    const r = rawRows[i];
                    const name = String(r[0] || '').trim();
                    if (/^Обороты за /i.test(name)) {
                        const m = name.replace(/^Обороты за\\s+/i, '');
                        if (!byMonth[m]) byMonth[m] = { k4: 0, k5: 0 };
                        byMonth[m].k4 = round(byMonth[m].k4 + num(r[3]), 2);
                        byMonth[m].k5 = round(byMonth[m].k5 + num(r[4]), 2);
                    } else if (i + 1 < rawRows.length && /^Обороты за /i.test(String(rawRows[i + 1][0] || ''))) {
                        houses.push({ name, k4: num(r[3]), k5: num(r[4]) });
                    }
                }
                const mSum4 = round(sum(Object.values(byMonth), 'k4'), 2);
                const mSum5 = round(sum(Object.values(byMonth), 'k5'), 2);
                const hSum4 = round(sum(houses, 'k4'), 2);
                const totalRow = rawRows.find(r => r[0] === 'Итого');
                return {
                    houseCount: houses.length,
                    mSum4,
                    mSum5,
                    hSum4,
                    expectedTotal4: num(totalRow[3]),
                    reconciled: mSum4 === num(totalRow[3]) && hSum4 === num(totalRow[3]),
                };
            `,
        }, ctx));

        assert.equal(out.ok, true);
        assert.equal(out.result.houseCount, 5); // 4 дома 62.01 + 1 строка 62.02
        assert.equal(out.result.reconciled, true);
        assert.equal(out.result.mSum4, out.result.expectedTotal4);
        assert.equal(out.result.hSum4, out.result.expectedTotal4);
        assert.equal(entry.untrusted, undefined, 'своя таблица не помечает ход untrusted');
    });
});

describe('loop.js: микросжатие, screen vs document, детектор циклов, length и task', () => {
    it('toMessages: при 13 ходах сохраняет >= KEEP_FULL_TURNS (6) свежих ходов, а при microCompact=false не режет вообще', () => {
        const items = [{ id: 'u0', type: 'user', content: 'задача' }];
        for (let k = 0; k < 13; k++) {
            items.push({
                id: 'a' + k,
                type: 'assistant',
                content: '',
                tools: [{ id: 't' + k, name: 'ls', args: {}, status: 'ok', result: 'R'.repeat(3000) }],
            });
        }
        const noShrink = toMessages('SYS', items, null, { microCompact: false });
        const noShrinkTools = noShrink.filter(m => m.role === 'tool');
        assert.equal(noShrinkTools.length, 13);
        assert.ok(noShrinkTools.every(m => m.content.length === 3000), 'ни один результат не урезан до порога 50%');

        const withShrink = toMessages('SYS', items, null, { microCompact: true });
        const shrinkTools = withShrink.filter(m => m.role === 'tool');
        const fullCount = shrinkTools.filter(m => m.content.length === 3000).length;
        const clippedCount = shrinkTools.filter(m => m.content.length <= OLD_RESULT_MAX + 60 && m.content.length < 3000).length;
        assert.ok(fullCount >= KEEP_FULL_TURNS, `должно остаться минимум ${KEEP_FULL_TURNS} полных ходов, осталось ${fullCount}`);
        assert.equal(clippedCount, 6, 'ступень обрезки 0..5, остальные 6..12 (7 ходов) полные');
    });

    it('runLoop: микросжатие не срабатывает пока usage < 50% окна (сохраняет KV-кэш)', async () => {
        const log = [];
        let turnIdx = 0;
        const bigTool = { name: 'big', readonly: true, parameters: { type: 'object', properties: {} }, run: () => 'Z'.repeat(2500) };
        const llm = {
            name: 'mock',
            contextTokens: 100_000,
            async *stream(req) {
                log.push(req);
                turnIdx++;
                if (turnIdx <= 9)
                    yield { type: 'tool_calls', calls: [{ id: 'c' + turnIdx, name: 'big', arguments: {} }] };
                else
                    yield 'готово';
                // usage = 20 000 (< 50 000 = MICRO_COMPACT_AT * 100k)
                yield { type: 'usage', prompt_tokens: 20_000, completion_tokens: 10, total_tokens: 20_010 };
            },
        };
        const items = [{ id: 'u', type: 'user', content: 'тест' }];
        await runLoop({ llm, system: 'S', items, tools: [bigTool], host: host() });
        const lastReqTools = log.at(-1).messages.filter(m => m.role === 'tool');
        assert.equal(lastReqTools.length, 9);
        assert.ok(lastReqTools.every(m => m.content.length === 2500), 'при 20% контекста микросжатие не режет старые результаты');
    });

    it('картинки document (PDF из read) уходят только на следующий ход и не путаются со скриншотами пользователя', async () => {
        const docShots = normalizeShots([{ png: PNG_1X1, label: 'pdf · стр 1', kind: 'document' }]);
        assert.equal(docShots[0].kind, 'document');

        const itemsAfterRead = [
            { id: 'u1', type: 'user', content: 'посмотри pdf' },
            { id: 'a1', type: 'assistant', content: '', tools: [{ id: 't1', name: 'read', args: { pages: '1' }, status: 'ok', result: 'стр 1', images: docShots }] },
        ];
        const msgsNextTurn = toMessages('SYS', itemsAfterRead, new Map());
        const docMsg = msgsNextTurn.at(-1);
        assert.equal(docMsg.role, 'user');
        assert.match(docMsg.content[0].text, /загруженные инструментом read — не новое сообщение пользователя/);
        assert.doesNotMatch(docMsg.content[0].text, /Скриншоты экрана компьютера/);
        assert.equal(collectShots(itemsAfterRead).length, 0);
        assert.equal(collectDocumentImages(itemsAfterRead).length, 1);

        // После ответа модели (новый assistant-ход) document-картинки больше не переотправляются
        const itemsAfterReply = [
            ...itemsAfterRead,
            { id: 'a2', type: 'assistant', content: 'PDF прочитан.' },
        ];
        const msgsLater = toMessages('SYS', itemsAfterReply, new Map());
        assert.ok(!msgsLater.some(m => Array.isArray(m.content) && m.content.some(p => p.type === 'image_url')));
    });

    it('детектор зацикливания чтения предупреждает на 2-й раз, блокирует на 3-й и советует eval_data после >6 окон', async () => {
        let callsMade = 0;
        const readTableMock = {
            name: 'read_table', readonly: true,
            parameters: { type: 'object', properties: { path: { type: 'string' }, offset: { type: 'number' }, limit: { type: 'number' } } },
            run: args => { callsMade++; return `window:${args.offset}:${args.limit}`; },
        };
        const log = [];
        let step = 0;
        const llm = {
            name: 'mock', contextTokens: 100_000,
            async *stream(req) {
                log.push(req);
                step++;
                if (step <= 3) {
                    yield { type: 'tool_calls', calls: [{ id: 'c' + step, name: 'read_table', arguments: { path: '/f.xls', offset: 0, limit: 50 } }] };
                }
                else if (step === 4) {
                    // 7 разных окон за один ход -> 7-й получит подсказку про eval_data
                    yield {
                        type: 'tool_calls',
                        calls: [1, 2, 3, 4, 5, 6, 7].map(i => ({ id: 'w' + i, name: 'read_table', arguments: { path: '/big.xls', offset: i * 10, limit: 10 } })),
                    };
                }
                else {
                    yield 'готово';
                }
                yield { type: 'usage', prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 };
            },
        };
        const items = [{ id: 'u', type: 'user', content: 'читай' }];
        await runLoop({ llm, system: 'S', items, tools: [readTableMock], host: host() });

        const r1 = items[1].tools[0];
        const r2 = items[2].tools[0];
        const r3 = items[3].tools[0];
        assert.equal(r1.status, 'ok');
        assert.equal(r2.status, 'ok');
        assert.match(r2.result, /уже был прочитан ранее/);
        assert.equal(r3.status, 'error');
        assert.match(r3.error, /Предотвращено зацикливание/);
        assert.equal(callsMade, 2 + 7, '3-й дубль не вызывал tool.run');

        const seventh = items[4].tools[6];
        assert.match(seventh.result, /eval_data/);
    });

    it('finish === length фиксирует retry в noteRetry, добавляет LENGTH_NUDGE и понижает effort до low', async () => {
        const log = [];
        const retries = [];
        let step = 0;
        const llm = {
            name: 'mock',
            contextTokens: 100_000,
            efforts: ['low', 'medium', 'high'],
            async *stream(req) {
                log.push(req);
                step++;
                if (step === 1) {
                    yield { type: 'reasoning', text: 'очень долго думаю...' };
                    yield { type: 'usage', prompt_tokens: 500, completion_tokens: 32000, total_tokens: 32500 };
                    yield { type: 'finish', reason: 'length' };
                    return;
                }
                yield 'краткий итог';
                yield { type: 'usage', prompt_tokens: 520, completion_tokens: 20, total_tokens: 540 };
                yield { type: 'finish', reason: 'stop' };
            },
        };
        const res = await runLoop({
            llm,
            system: 'S',
            items: [{ id: 'u', type: 'user', content: 'Сделай отчёт' }],
            tools: [],
            effort: 'high',
            host: host({ noteRetry: r => retries.push(r) }),
        });
        assert.equal(res.status, 'done');
        assert.equal(res.content, 'краткий итог');
        assert.equal(retries.length, 1);
        assert.equal(retries[0].reason, 'length');
        assert.equal(retries[0].input, 500);
        assert.equal(retries[0].output, 32000);
        assert.equal(log[1].effort, 'low');
        assert.equal(log[1].messages.at(-1).content, LENGTH_NUDGE);

        // Проверим computeStats на телеметрии retries + clipped
        const stats = computeStats({
            title: 'Тест',
            model: '/MODELS/Local/Qwen',
            items: [
                { id: 'u', type: 'user', time: 1000, content: 'x' },
                { id: 'a', type: 'assistant', time: 1010, durationMs: 200, usage: { prompt: 520, completion: 20, total: 540 }, tools: [{ id: 't', name: 'read_table', clipped: true }] },
            ],
            retries: { count: 1, durationMs: 5000, input: 500, output: 32000 },
        });
        assert.equal(stats.clipped, 1);
        assert.equal(stats.retries.count, 1);
        assert.equal(stats.input, 1020);
        assert.equal(stats.output, 32020);
        assert.equal(stats.total, 33040);
    });

    it('task: потолок maxOutput (12288), дефолт 20 ходов, таймаут и circuit-breaker после 2 провалов', async () => {
        assert.equal(SUBAGENT_MAX_TURNS, 20);
        assert.equal(SUBAGENT_MAX_OUTPUT, 12288);

        const taskTool = metaTools.find(t => t.name === 'task');
        const subReqs = [];
        const slowLlm = {
            name: 'mock-big',
            contextTokens: 100_000,
            maxOutput: 65536,
            async *stream(req) {
                subReqs.push(req);
                // имитируем зависание до abort
                await new Promise((_, reject) => {
                    req.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
                });
            },
        };
        const env = {
            agents: new Map([['analyst', { name: 'analyst', meta: { tools: 'readonly' }, body: 'Аналитик' }]]),
            makeSystemParts: async () => ({ stable: 'S', volatile: '' }),
            makeTools: async () => [],
            config: { subagentTimeoutMs: 120 },
        };
        const breaker = { consecutiveFailures: 0 };
        const parentCtx = { env, depth: 0, entry: {}, host: host(), tools: [], runLoop, llm: slowLlm, taskBreaker: breaker };

        const r1 = await taskTool.run({ agent: 'analyst', prompt: 'задача 1' }, { ...parentCtx, entry: {} });
        assert.match(String(r1.error || ''), /таймауту/);
        assert.equal(subReqs[0].maxOutput, 12288, 'maxOutput субагента ограничен 12288');
        assert.equal(breaker.consecutiveFailures, 1);

        const r2 = await taskTool.run({ agent: 'analyst', prompt: 'задача 2' }, { ...parentCtx, entry: {} });
        assert.match(String(r2.error || ''), /таймауту/);
        assert.equal(breaker.consecutiveFailures, 2);

        const r3 = await taskTool.run({ agent: 'analyst', prompt: 'задача 3' }, { ...parentCtx, entry: {} });
        assert.match(String(r3.error || ''), /уже 2 раза подряд/);
        assert.equal(subReqs.length, 4, '3-й вызов task заблокирован без запуска модели; каждый таймаут делает основной и финальный ход');
    });

    it('task: мягкий дедлайн ~80% timeoutMs — финальный ход без инструментов «подведи итог по найденному»', async () => {
        const taskTool = metaTools.find(t => t.name === 'task');
        const reqs = [];
        const llm = {
            name: 'mock-soft',
            contextTokens: 100_000,
            async *stream(req) {
                reqs.push(req);
                if (reqs.length === 1) {
                    await new Promise((_, reject) => {
                        if (req.signal?.aborted)
                            return reject(new Error('aborted'));
                        req.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
                    });
                    return;
                }
                yield 'Итог по найденному';
                yield { type: 'finish', reason: 'stop' };
            },
        };
        const env = {
            agents: new Map([['analyst', { name: 'analyst', meta: { tools: 'readonly' }, body: 'Аналитик' }]]),
            makeSystemParts: async () => ({ stable: 'S', volatile: '' }),
            makeTools: async () => [{
                name: 'probe', readonly: true, parameters: { type: 'object', properties: {} },
                run: () => 'x',
            }],
            config: { subagentTimeoutMs: 160 },
        };
        const entry = { items: [] };
        let saves = 0;
        const parentCtx = {
            env, depth: 0, entry, tools: [], runLoop, llm,
            host: host({ save: async () => { saves++; } }),
            taskBreaker: { consecutiveFailures: 0 },
        };
        const result = await taskTool.run({ agent: 'analyst', prompt: 'исследуй' }, parentCtx);
        assert.match(String(result), /Итог по найденному/, 'итог финального хода вернулся как результат');
        assert.equal(reqs.length, 2, 'после мягкого дедлайна выполнен финальный ход');
        assert.equal(reqs[0].tools?.length, 1, 'в основном ходе инструменты были доступны');
        assert.equal((reqs[1].tools || []).length, 0, 'в финальном ходе инструменты отключены');
        assert.ok(JSON.stringify(reqs[1].messages).includes('подведи итог'), 'модель получила наставление подвести итог');
        assert.ok(entry.items.some(i => i.type === 'user' && i.content === SUBAGENT_SOFT_DEADLINE_NUDGE), 'наставление сохранено в ленте субагента');
        assert.ok(saves >= 2, 'лента сохранена перед запуском и при мягком дедлайне');
    });

    it('task web без активного поискового плагина сразу возвращает структурированный отказ без запуска модели', async () => {
        const taskTool = metaTools.find(t => t.name === 'task');
        const prevWork = globalThis.WORK;
        const pluginsRoot = { items: Promise.resolve([]) };
        const place = {
            path: '/',
            get_item: async (name) => (name === 'PLUGINS' ? pluginsRoot : null),
        };
        globalThis.WORK = place;
        try {
            resetScopeCache();
            let loopCalled = 0;
            const env = {
                agents: new Map([['web', { name: 'web', meta: { tools: 'readonly', requiresPlugins: ['search'] }, body: 'Исследователь' }]]),
                makeTools: async () => [],
            };
            const ctx = {
                env, depth: 0, entry: { items: [] }, tools: [], place,
                host: host(),
                runLoop: async () => { loopCalled++; return { status: 'done', content: 'ok' }; },
                llm: {},
            };
            const res = await taskTool.run({ agent: 'web', prompt: 'найди' }, ctx);
            assert.equal(res.ok, false);
            assert.equal(res.reason, 'no_search_plugin');
            assert.equal(res.code, 'no_search_plugin');
            assert.equal(res.installed.length, 0);
            assert.match(res.error, /поисковых плагинов не установлено/);
            assert.match(res.hint, /marketplace_catalog/);
            assert.equal(loopCalled, 0, 'модель не запускалась');

            pluginsRoot.items = Promise.resolve([{
                id: 'OffSearch',
                path: '/PLUGINS/OffSearch',
                import: async () => ({ label: 'Выключенный поиск', SCHEMA: { search: {} }, capabilities: ['search'], disabled: true }),
            }]);
            resetScopeCache();
            const res2 = await taskTool.run({ agent: 'web', prompt: 'найди' }, { ...ctx, entry: { items: [] } });
            assert.equal(res2.ok, false);
            assert.equal(res2.reason, 'no_search_plugin');
            assert.equal(res2.installed.length, 1);
            assert.match(res2.error, /установлен, но отключён или не настроен/);
            assert.match(res2.error, /Выключенный поиск/);
            assert.equal(loopCalled, 0, 'модель не запускалась и при отключённом плагине');
        }
        finally {
            globalThis.WORK = prevWork;
            resetScopeCache();
        }
    });
});
