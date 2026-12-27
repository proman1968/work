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
    PROMISE_NUDGE, PROMISE_NUDGE_LAST, PLAN_NUDGE, PROMISE_MAX_CHARS, PROMISE_RETRIES, INSURANCE_TURNS_MAX,
    isPromiseOnlyTurn, raiseEffortOf, resolveTurnEffort, SELF_CHECK_NUDGE,
} from '../sources/modules/agent/loop.js';
import { calcTools, runCalcInWorker } from '../sources/modules/agent/tools/calc.js';
import { decide } from '../sources/modules/agent/permissions.js';
import { classifyOutOfScope } from '../sources/modules/agent/scope.js';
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

    it('transform_file: пишет результат строкой и { content, summary }, соблюдает лимиты и защиту памяти', async () => {
        const transform = calcTools.find(t => t.name === 'transform_file');
        const writeTool = workTools.find(t => t.name === 'write');
        const readTool = workTools.find(t => t.name === 'read');
        assert.ok(transform && !transform.readonly && transform.risk === 'write');

        const wctx = { session: { uid: USER, principal: { kind: 'user', id: USER } }, place: null, entry: {} };
        const writeRes = await writeTool.run({ path: '/ORG/in.xml', content: '<root><tariff>377.8</tariff><sum>100</sum></root>' }, wctx);
        const inPath = String(writeRes).match(/(\/[^\s]+\.xml)/)?.[1] || '/ORG/in.xml';
        const ctx = { session: { uid: USER }, role: 'BOSS', entry: {} };

        const out1 = JSON.parse(await transform.run({
            path: inPath,
            output_path: '/ORG/out.xml',
            code: "return text.replace('377.8', '384.75');",
        }, ctx));
        assert.equal(out1.ok, true);
        assert.match(out1.path, /out\.xml$/);
        assert.ok(out1.bytes > 0);
        assert.equal(ctx.entry.path, out1.path, 'карточка вызова получает фактический путь записи');
        assert.match(await readTool.run({ path: out1.path }, { ...ctx, entry: {} }), /<tariff>384\.75<\/tariff>/);

        const out2 = JSON.parse(await transform.run({
            data: { items: [1, 2, 3] },
            output_path: '/ORG/out2.txt',
            code: `
                const total = sum(data.items);
                return { content: 'total=' + total, summary: { count: data.items.length, total } };
            `,
        }, ctx));
        assert.equal(out2.ok, true);
        assert.deepEqual(out2.summary, { count: 3, total: 6 });
        assert.match(await readTool.run({ path: out2.path }, { ...ctx, entry: {} }), /total=6/);

        // документ .md подписывается так же, как write/append/edit
        const mdOut = JSON.parse(await transform.run({
            data: { title: 'Отчёт' },
            output_path: '/ORG/report.md',
            code: "return '# ' + data.title + '\\n\\nтело';",
        }, ctx));
        const mdText = await readTool.run({ path: mdOut.path }, { ...ctx, entry: {} });
        assert.match(mdText, /work-doc-signature:start/);
        assert.match(mdText, /Подготовлено в WORK/);

        await assert.rejects(() => transform.run({
            path: inPath, output_path: '/ORG/bad.txt', code: 'return 42;',
        }, ctx), /должен вернуть строку/);
        await assert.rejects(() => transform.run({
            path: inPath, output_path: '/ORG/$class/BOSS/ai/memory.md', code: 'return "x";',
        }, ctx), /только инструментом memory/);
        // несериализуемый summary проверяется до записи: файл не должен появиться
        await assert.rejects(() => transform.run({
            path: inPath, output_path: '/ORG/nonserial.txt', code: "return { content: 'x', summary: { big: 1n } };",
        }, ctx), /summary должен быть JSON-сериализуемым/);
        await assert.rejects(() => readTool.run({ path: '/ORG/nonserial.txt' }, { ...ctx, entry: {} }), /не найдено/);
        await assert.rejects(() => transform.run({
            path: inPath, output_path: '/ORG/too-big.txt', code: "return 'a'.repeat(26 * 1024 * 1024);",
        }, ctx), /результат больше 25/);
    });

    it('transform_file: вход читается по правилам чтения, запись — только в свой узел (конус роли)', async () => {
        const transform = calcTools.find(t => t.name === 'transform_file');
        const rolePlace = {
            path: '/PROJECTS/Org/Role', DATA: { isRole: true },
            $parent: { path: '/PROJECTS/Org', DATA: { isProject: true }, $parent: { path: '/PROJECTS', DATA: {} } },
        };
        const ctx = { place: rolePlace, session: { uid: USER } };
        // общий вход из PLUGINS проекта (вверх/общая ветка) и запись в свой узел — можно
        assert.equal(await classifyOutOfScope(transform, {
            path: '/PROJECTS/Org/PLUGINS/Data/tariff.xml',
            output_path: '/PROJECTS/Org/Role/out.xml',
        }, ctx), null);
        // вход из ядра — это чтение, а не изменение системы
        assert.equal(await classifyOutOfScope(transform, {
            path: '/sources/data.xml',
            output_path: '/PROJECTS/Org/Role/out.xml',
        }, ctx), null);
        // запись за пределами своего узла — запрещена
        const denied = await classifyOutOfScope(transform, {
            path: '/PROJECTS/Org/Role/in.xml',
            output_path: '/PROJECTS/Org/PLUGINS/Data/out.xml',
        }, ctx);
        assert.equal(denied.action, 'deny');
    });

    it('transform_file: политика прав — plan запрещает, защищённый путь требует подтверждения', async () => {
        const transform = calcTools.find(t => t.name === 'transform_file');
        const planVerdict = await decide(transform, { output_path: '/ORG/out.xml', purpose: 'пересчитать льготы' }, { host: { mode: 'plan' } });
        assert.equal(planVerdict.verdict, 'deny');
        const autoVerdict = await decide(transform, { output_path: '/ORG/out.xml', purpose: 'пересчитать льготы' }, { host: { mode: 'auto' } });
        assert.equal(autoVerdict.verdict, 'allow');
        const protectedVerdict = await decide(transform, { output_path: '/sources/hack.js', purpose: 'пересчитать льготы' }, { host: { mode: 'auto' } });
        assert.equal(protectedVerdict.verdict, 'ask');
        assert.equal(protectedVerdict.risk, 'system');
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
                    yield { type: 'tool_calls', calls: [{ id: 'c' + turnIdx, name: 'big', arguments: { step: turnIdx } }] };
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
        const docShots = await normalizeShots([{ png: PNG_1X1, label: 'pdf · стр 1', kind: 'document' }]);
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

    it('детектор повторов: memory(recall) — предупреждение, блокировка на 3-й и circuit breaker с готовым текстом', async () => {
        let callsMade = 0;
        const memoryTool = {
            name: 'memory', risk: 'write',
            parameters: { type: 'object', properties: { action: { type: 'string' }, scope: { type: 'string' } } },
            outbound: args => args?.action === 'remember' || args?.action === 'forget',
            permission: args => args?.action === 'recall' ? { verdict: 'allow' } : null,
            run: () => { callsMade++; return 'память места: запись'; },
        };
        const log = [];
        const llm = {
            name: 'mock', contextTokens: 100_000,
            async *stream(req) {
                log.push(req);
                const n = log.length;
                yield 'Задача завершена.';
                yield { type: 'tool_calls', calls: [{ id: 'm' + n, name: 'memory', arguments: { action: 'recall', scope: 'place' } }] };
                yield { type: 'usage', prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 };
            },
        };
        const items = [{ id: 'u', type: 'user', content: 'тарифы' }];
        const res = await runLoop({ llm, system: 'S', items, tools: [memoryTool], host: host() });
        assert.equal(res.status, 'done');
        assert.equal(res.content, 'Задача завершена.');
        assert.equal(log.length, 4, 'цикл прерван после 2 подряд заблокированных ходов, а не крутится до 60 шагов');
        const asst = items.filter(i => i.type === 'assistant');
        assert.equal(asst.length, 4);
        assert.equal(asst[0].tools[0].status, 'ok');
        assert.equal(asst[1].tools[0].status, 'ok');
        assert.match(asst[1].tools[0].result, /уже выполнялся ранее/);
        assert.equal(asst[2].tools[0].status, 'error');
        assert.match(asst[2].tools[0].error, /Предотвращено зацикливание/);
        assert.equal(asst[3].tools[0].status, 'error');
        assert.match(asst[3].tools[0].error, /Предотвращено зацикливание/);
        assert.equal(callsMade, 2, '3-й и 4-й вызовы не выполняли tool.run');
    });

    it('детектор повторов: todo_write без текста — после 2 блокировок финальный ход без инструментов', async () => {
        let callsMade = 0;
        const todoTool = {
            name: 'todo_write', planSafe: true,
            parameters: { type: 'object', properties: {} },
            run: () => { callsMade++; return 'план обновлён: 0/1 выполнено'; },
        };
        const log = [];
        const todos = [{ content: 'Шаг 1', status: 'in_progress' }];
        const llm = {
            name: 'mock', contextTokens: 100_000,
            async *stream(req) {
                log.push(req);
                const n = log.length;
                if (n <= 4)
                    yield { type: 'tool_calls', calls: [{ id: 't' + n, name: 'todo_write', arguments: { todos } }] };
                else
                    yield 'Финальный итог без инструментов';
                yield { type: 'usage', prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 };
            },
        };
        const items = [{ id: 'u', type: 'user', content: 'сделай' }];
        const res = await runLoop({ llm, system: 'S', items, tools: [todoTool], host: host() });
        assert.equal(res.status, 'done');
        assert.equal(res.content, 'Финальный итог без инструментов');
        assert.equal(log.length, 5, '5-й ход — финальный без инструментов');
        assert.ok(!log[4].tools || log[4].tools.length === 0, 'на финальном ходу инструменты не передаются');
        const asst = items.filter(i => i.type === 'assistant');
        assert.equal(asst[2].tools[0].status, 'error');
        assert.equal(asst[3].tools[0].status, 'error');
        assert.equal(callsMade, 2);
    });

    it('детектор повторов: polling agent_status не блокируется — штатный опрос дочерней задачи', async () => {
        let callsMade = 0;
        const statusTool = {
            name: 'agent_status', readonly: true,
            parameters: { type: 'object', properties: { path: { type: 'string' } } },
            run: () => { callsMade++; return 'running'; },
        };
        const log = [];
        const llm = {
            name: 'mock', contextTokens: 100_000,
            async *stream(req) {
                log.push(req);
                const n = log.length;
                if (n <= 5)
                    yield { type: 'tool_calls', calls: [{ id: 's' + n, name: 'agent_status', arguments: { path: '/child' } }] };
                else
                    yield 'готово';
                yield { type: 'usage', prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 };
            },
        };
        const items = [{ id: 'u', type: 'user', content: 'дождись дочерней задачи' }];
        const res = await runLoop({ llm, system: 'S', items, tools: [statusTool], host: host() });
        assert.equal(res.status, 'done');
        assert.equal(res.content, 'готово');
        assert.equal(callsMade, 5, 'все 5 опросов выполнены');
        const asst = items.filter(i => i.type === 'assistant');
        assert.ok(asst.every(a => !a.tools || a.tools.every(t => t.status === 'ok')), 'опросы не помечены ошибкой зацикливания');
    });

    it('детектор повторов: большой результат (> RESULT_MAX) всё равно блокируется на 3-й повтор', async () => {
        let callsMade = 0;
        const bigRead = {
            name: 'big_read', readonly: true,
            parameters: { type: 'object', properties: {} },
            run: () => { callsMade++; return 'X'.repeat(30000); },
        };
        const log = [];
        const llm = {
            name: 'mock', contextTokens: 100_000,
            async *stream(req) {
                log.push(req);
                const n = log.length;
                if (n <= 3)
                    yield { type: 'tool_calls', calls: [{ id: 'b' + n, name: 'big_read', arguments: {} }] };
                else
                    yield 'итог';
                yield { type: 'usage', prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 };
            },
        };
        const items = [{ id: 'u', type: 'user', content: 'читай' }];
        await runLoop({ llm, system: 'S', items, tools: [bigRead], host: host() });
        const asst = items.filter(i => i.type === 'assistant');
        assert.equal(asst[0].tools[0].status, 'ok');
        assert.equal(asst[1].tools[0].status, 'ok');
        assert.match(asst[1].tools[0].result, /уже выполнялся ранее/);
        assert.equal(asst[2].tools[0].status, 'error');
        assert.match(asst[2].tools[0].error, /Предотвращено зацикливание/);
        assert.equal(callsMade, 2);
    });

    it('детектор повторов: успешная запись сбрасывает счётчики для последующих чтений', async () => {
        let reads = 0;
        let writes = 0;
        const readTool = { name: 'peek', readonly: true, parameters: { type: 'object', properties: {} }, run: () => { reads++; return 'state'; } };
        const writeTool = { name: 'poke', risk: 'write', parameters: { type: 'object', properties: {} }, run: () => { writes++; return 'ok'; } };
        const pattern = ['peek', 'peek', 'poke', 'peek'];
        const log = [];
        const llm = {
            name: 'mock', contextTokens: 100_000,
            async *stream(req) {
                log.push(req);
                const n = log.length;
                if (n <= pattern.length)
                    yield { type: 'tool_calls', calls: [{ id: 'p' + n, name: pattern[n - 1], arguments: {} }] };
                else
                    yield 'готово';
                yield { type: 'usage', prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 };
            },
        };
        const items = [{ id: 'u', type: 'user', content: 'тест' }];
        const res = await runLoop({ llm, system: 'S', items, tools: [readTool, writeTool], host: host() });
        assert.equal(res.status, 'done');
        const asst = items.filter(i => i.type === 'assistant');
        assert.equal(asst[0].tools[0].status, 'ok');
        assert.match(asst[1].tools[0].result, /уже выполнялся ранее/);
        assert.equal(asst[2].tools[0].status, 'ok');
        assert.equal(asst[3].tools[0].status, 'ok', 'после записи тот же readonly-вызов снова считается первым');
        assert.equal(reads, 3);
        assert.equal(writes, 1);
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

describe('loop.js: ход-обещание без вызовов, план и уровень рассуждений', () => {
    const peek = { name: 'peek', readonly: true, parameters: { type: 'object', properties: {} }, run: () => 'данные' };
    const usage = { type: 'usage', prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 };
    const mockLlm = (script, extra = {}) => {
        const llm = {
            name: 'mock', contextTokens: 100_000, log: [], ...extra,
            async *stream(req) {
                llm.log.push(req);
                yield* script(llm.log.length, req);
                yield usage;
            },
        };
        return llm;
    };

    it('ход-обещание без вызовов не завершает задачу: скрытая подсказка, подъём effort и продолжение', async () => {
        const retries = [];
        const llm = mockLlm(function* (n) {
            if (n === 1 || n === 3)
                yield { type: 'tool_calls', calls: [{ id: 'p' + n, name: 'peek', arguments: {} }] };
            else if (n === 2)
                yield 'Разберусь с правилом округления и проверю остатки.';
            else
                yield 'Готово: пересчитано, файл записан.';
        }, { efforts: ['off', 'low', 'medium', 'high'] });
        const items = [{ id: 'u', type: 'user', content: 'пересчитай льготы' }];
        const res = await runLoop({
            llm, system: 'S', items, tools: [peek], effort: 'off',
            host: host({ effort: 'off', noteRetry: r => retries.push(r) }),
        });
        assert.equal(res.status, 'done');
        assert.equal(res.content, 'Готово: пересчитано, файл записан.');
        assert.equal(llm.log.length, 4, 'ход-обещание продолжен, а не принят за итог');
        assert.equal(llm.log[1].effort, 'off');
        assert.equal(llm.log[2].effort, 'low', 'автопродолжение поднимает рассуждения на один шаг');
        assert.equal(llm.log[2].messages.at(-1).content, PROMISE_NUDGE);
        assert.ok(!items.some(i => i.type === 'assistant' && /Разберусь/.test(i.content || '')), 'ход-обещание не остаётся в ленте');
        assert.deepEqual(retries.map(r => r.reason), ['promise']);
    });

    it('короткий итоговый ответ без вызовов — штатный финал; результаты и закрытый план тоже финал', async () => {
        const llm = mockLlm(function* (n) {
            if (n === 1)
                yield { type: 'tool_calls', calls: [{ id: 'a1', name: 'peek', arguments: {} }] };
            else
                yield 'Готово, файл записан.';
        });
        const items = [{ id: 'u', type: 'user', content: 'сделай' }];
        const res = await runLoop({ llm, system: 'S', items, tools: [peek], host: host() });
        assert.equal(res.status, 'done');
        assert.equal(llm.log.length, 2, 'итоговый ответ не продолжает цикл');

        // есть результаты задачи — даже «проверю» считается итогом
        const llm2 = mockLlm(function* (n) {
            if (n === 1)
                yield { type: 'tool_calls', calls: [{ id: 'b1', name: 'peek', arguments: {} }] };
            else
                yield 'Проверю ещё раз.';
        });
        const items2 = [{ id: 'u', type: 'user', content: 'сделай' }];
        const res2 = await runLoop({
            llm: llm2, system: 'S', items: items2, tools: [peek],
            host: host({ getResults: () => [{ path: '/ORG/out.xml' }], getTodos: () => [{ content: 'шаг', status: 'completed' }] }),
        });
        assert.equal(res2.status, 'done');
        assert.equal(llm2.log.length, 2);
    });

    it('лимит автопродолжений: 2 попытки с разными подсказками, затем финал', async () => {
        const llm = mockLlm(function* (n) {
            if (n === 1)
                yield { type: 'tool_calls', calls: [{ id: 'c1', name: 'peek', arguments: {} }] };
            else
                yield 'Теперь проверю детали.';
        });
        const items = [{ id: 'u', type: 'user', content: 'сделай' }];
        const res = await runLoop({ llm, system: 'S', items, tools: [peek], host: host() });
        assert.equal(res.status, 'done');
        assert.equal(res.content, 'Теперь проверю детали.');
        assert.equal(llm.log.length, 1 + 1 + PROMISE_RETRIES);
        assert.equal(llm.log[2].messages.at(-1).content, PROMISE_NUDGE);
        assert.equal(llm.log[3].messages.at(-1).content, PROMISE_NUDGE_LAST);
    });

    it('мягкая подсказка todo_write после 3 результативных ходов без плана — один раз на прогон', async () => {
        const retries = [];
        const llm = mockLlm(function* (n) {
            if (n <= 4)
                yield { type: 'tool_calls', calls: [{ id: 'd' + n, name: 'peek', arguments: { step: n } }] };
            else
                yield 'Готово.';
        });
        const items = [{ id: 'u', type: 'user', content: 'многошаговая задача' }];
        await runLoop({ llm, system: 'S', items, tools: [peek], host: host({ getTodos: () => [], noteRetry: r => retries.push(r) }) });
        const withPlan = llm.log.filter(r => r.messages.some(m => m.content === PLAN_NUDGE));
        assert.equal(withPlan.length, 1, 'подсказка плана даётся один раз');
        assert.ok(llm.log[3].messages.some(m => m.content === PLAN_NUDGE), 'подсказка приходит на 4-м ходу');
        assert.deepEqual(retries.map(r => r.reason), ['plan']);
    });

    it('финальный ход без инструментов (мягкий дедлайн субагента): обещание не продолжает', async () => {
        const llm = mockLlm(function* () {
            yield 'Проверю остальное и подведу итог.';
        });
        const items = [
            { id: 'u', type: 'user', content: 'найди' },
            { id: 'a', type: 'assistant', content: 'смотрю', tools: [{ id: 't1', name: 'peek', args: {}, status: 'ok', result: 'данные' }] },
        ];
        const res = await runLoop({ llm, system: 'S', items, tools: [], depth: 1, maxTurns: 1, host: host() });
        assert.equal(res.status, 'done');
        assert.equal(llm.log.length, 1, 'без инструментов автопродолжение не запускается');
    });

    it('режим plan: текстовый план без вызовов — штатный финал, автопродолжение не толкает к действиям', async () => {
        const llm = mockLlm(function* (n) {
            if (n === 1)
                yield { type: 'tool_calls', calls: [{ id: 'f1', name: 'peek', arguments: {} }] };
            else
                yield 'Сначала проверю тарифы, теперь пересчитаю льготы и верну XML.';
        });
        const items = [{ id: 'u', type: 'user', content: 'составь план пересчёта' }];
        const res = await runLoop({ llm, system: 'S', items, tools: [peek], host: host({ mode: 'plan' }) });
        assert.equal(res.status, 'done');
        assert.equal(llm.log.length, 2, 'в plan текстовый план — финал');
        assert.ok(!llm.log.some(r => r.messages.some(m => m.content === PROMISE_NUDGE || m.content === PROMISE_NUDGE_LAST)));
    });

    it('бюджет страховочных ходов: не больше 4 на прогон, самопроверка сверх бюджета не даётся', async () => {
        const llm = mockLlm(function* (n) {
            if (n % 2 === 1)
                yield { type: 'tool_calls', calls: [{ id: 'e' + n, name: 'peek', arguments: { step: n } }] };
            else
                yield 'Теперь проверю следующий блок.';
        });
        const items = [{ id: 'u', type: 'user', content: 'сделай' }];
        const res = await runLoop({
            llm, system: 'S', items, tools: [peek],
            host: host({ getTodos: () => [{ content: 'шаг', status: 'in_progress' }] }),
        });
        assert.equal(res.status, 'done');
        const nudges = llm.log.filter(r => r.messages.some(m => m.content === PROMISE_NUDGE || m.content === PROMISE_NUDGE_LAST)).length;
        assert.equal(nudges, INSURANCE_TURNS_MAX);
        assert.equal(llm.log.length, 10, 'после исчерпания бюджета цикл завершается');
        assert.ok(!llm.log.some(r => r.messages.some(m => String(m.content).startsWith(SELF_CHECK_NUDGE))), 'самопроверка сверх бюджета не даётся');
    });

    it('isPromiseOnlyTurn: длина, итоговые маркеры, отсутствие работы, результаты и закрытый план', async () => {
        const worked = [{ id: 'a', type: 'assistant', content: '', tools: [{ id: 't', name: 'peek', status: 'ok' }] }];
        const turn = content => ({ id: 'x', type: 'assistant', content });
        assert.equal(isPromiseOnlyTurn(turn('Разберусь с округлением и проверю остатки.'), [...worked, turn('Разберусь с округлением и проверю остатки.')], host()), true);
        assert.equal(isPromiseOnlyTurn(turn('Проверю '.repeat(120)), worked, host()), false, 'длинный текст — не обещание');
        assert.ok(PROMISE_MAX_CHARS < 'Проверю '.repeat(120).length);
        assert.equal(isPromiseOnlyTurn(turn('Готово, проверю файл ещё раз.'), worked, host()), false, 'итоговый маркер');
        assert.equal(isPromiseOnlyTurn(turn('Разберусь с задачей.'), [turn('Разберусь с задачей.')], host()), false, 'работа ещё не шла');
        assert.equal(isPromiseOnlyTurn(turn('Разберусь с задачей.'), worked, host({ getResults: () => [{ path: '/f' }] })), false);
        assert.equal(isPromiseOnlyTurn(turn('Разберусь с задачей.'), worked, host({ getTodos: () => [{ content: 'шаг', status: 'completed' }] })), false);
    });

    it('raiseEffortOf и resolveTurnEffort: подъём на шаг и инфинитивы в авто-выборе сложности', async () => {
        assert.equal(raiseEffortOf('off', ['off', 'low', 'medium', 'high']), 'low');
        assert.equal(raiseEffortOf('low', ['off', 'low', 'medium', 'high']), 'medium');
        assert.equal(raiseEffortOf('high', ['off', 'low', 'medium', 'high']), 'high', 'выше доступного не поднимаем');
        assert.equal(raiseEffortOf('off', ['low', 'medium']), 'low');
        const items = [{ id: 'u', type: 'user', content: 'Надо поменять тарифы и пересчитать льготы, вернуть файл xml' }];
        assert.equal(resolveTurnEffort(undefined, items, 0, ['off', 'low', 'medium', 'high']), 'medium');
        assert.equal(resolveTurnEffort(undefined, [{ id: 'u', type: 'user', content: 'привет' }], 0, ['off', 'low', 'medium', 'high']), 'low');
        assert.equal(resolveTurnEffort('off', items, 0, ['off', 'low', 'medium', 'high']), 'off', 'явный выбор не переопределяется');
    });
});
