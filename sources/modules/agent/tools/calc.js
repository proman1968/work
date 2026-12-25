// @ts-check
/**
 * Детерминированный вычислитель по таблицам и файлам WORK (`eval_data`)
 * и преобразование больших файлов с записью результата (`transform_file`).
 * Выполняет JS-код без доступа к ФС, сети и процессу: отдельный worker_threads
 * с лимитом памяти (128 МБ / 256 МБ), жёстким таймаутом (10 с / 15 с) и vm-контекстом
 * без eval/wasm. Файлы читаются в основном потоке с правами пользователя (callAs)
 * и помечаются untrusted; запись transform_file идёт штатным writeFile WORK.
 */
import { Worker } from 'node:worker_threads';
import { assertZipSafe } from '../../../server/zip-guard.js';
import { spreadsheetToData } from '../../office/index.js';
import { fileAt, TABLE_MAX_BYTES } from './docs.js';
import { absPath, callAs, fileAt as existingFileAt, markUntrustedByPaths, realPathOf, target, trackWrite, writeFile } from './work/common.js';
import { assertNotMemory, shouldInvalidate } from './work/fs.js';
import { buildDocSignature, hasAgentDocContext, isSignableDocPath, signDocumentText } from '../doc-signature.js';
import { beforeWrite } from '../undo.js';
import { lineDiff } from '../diff.js';
import { invalidateWorkCaches } from '../../../host/watch.js';

export const CALC_TIMEOUT_MS = 10_000;
export const CALC_MAX_MEMORY_MB = 128;
export const TRANSFORM_TIMEOUT_MS = 15_000;
export const TRANSFORM_MAX_MEMORY_MB = 256;
export const TRANSFORM_MAX_BYTES = TABLE_MAX_BYTES;

const TABLE_EXTS = new Set(['xlsx', 'xls', 'xlsm', 'ods', 'csv', 'tsv']);

const WORKER_SCRIPT = `'use strict';
const { parentPort, workerData } = require('node:worker_threads');
const vm = require('node:vm');

function num(v, def = 0) {
    if (v === '' || v === null || v === undefined) return def;
    if (typeof v === 'number') return Number.isFinite(v) ? v : def;
    const s = String(v).replace(/[\\s\\u00A0]+/g, '').replace(',', '.');
    if (!s) return def;
    const n = Number(s);
    return Number.isFinite(n) ? n : def;
}

function round(n, digits = 2) {
    const x = num(n, NaN);
    if (!Number.isFinite(x)) return 0;
    const d = Math.max(0, Math.min(10, Math.trunc(Number(digits) || 0)));
    const f = 10 ** d;
    return Math.round((x + (x >= 0 ? Number.EPSILON : -Number.EPSILON)) * f) / f;
}

function sum(arr, fn) {
    if (!Array.isArray(arr)) return 0;
    let total = 0;
    for (let i = 0; i < arr.length; i++) {
        const item = arr[i];
        const v = typeof fn === 'function' ? fn(item, i) : (typeof fn === 'string' ? item?.[fn] : item);
        total += num(v, 0);
    }
    return Number(total.toPrecision(14));
}

function groupBy(arr, keyOrFn) {
    const out = Object.create(null);
    if (!Array.isArray(arr)) return out;
    for (let i = 0; i < arr.length; i++) {
        const item = arr[i];
        const k = String(typeof keyOrFn === 'function' ? keyOrFn(item, i) : (item?.[keyOrFn] ?? ''));
        if (!out[k]) out[k] = [];
        out[k].push(item);
    }
    return out;
}

function sortBy(arr, keyOrFn, desc = false) {
    if (!Array.isArray(arr)) return [];
    const copy = arr.slice();
    const get = (item, i) => typeof keyOrFn === 'function' ? keyOrFn(item, i) : (typeof keyOrFn === 'string' ? item?.[keyOrFn] : item);
    copy.sort((a, b) => {
        const va = get(a);
        const vb = get(b);
        if (va === vb) return 0;
        if (typeof va === 'number' && typeof vb === 'number') return desc ? vb - va : va - vb;
        const sa = String(va ?? '');
        const sb = String(vb ?? '');
        return desc ? sb.localeCompare(sa, 'ru') : sa.localeCompare(sb, 'ru');
    });
    return copy;
}

function fmt(n, digits = 2) {
    const x = round(n, digits);
    return x.toLocaleString('ru-RU', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

try {
    const payload = workerData && typeof workerData === 'object' ? workerData : {};
    const logs = [];
    const logFn = (...args) => {
        if (logs.length >= 100) return;
        const line = args.map(a => typeof a === 'string' ? a : JSON.stringify(a)).join(' ');
        logs.push(line.slice(0, 400));
    };
    const sandbox = {
        files: payload.files || {},
        data: payload.data ?? null,
        rows: payload.rows ?? null,
        rawRows: payload.rawRows ?? null,
        text: payload.text ?? null,
        lines: payload.lines ?? null,
        num,
        round,
        sum,
        groupBy,
        sortBy,
        fmt,
        console: Object.freeze({ log: logFn, warn: logFn, info: logFn }),
        Math, Number, String, Boolean, Array, Object, Map, Set, Date, RegExp, JSON, Intl,
        isNaN, isFinite, parseInt, parseFloat,
    };
    const ctx = vm.createContext(sandbox, { codeGeneration: { strings: false, wasm: false } });
    const wrapped = '(function(){"use strict";\\n' + String(payload.code || '') + '\\n})()';
    const result = vm.runInContext(wrapped, ctx, { timeout: Number(payload.timeoutMs) || 10000 });
    parentPort.postMessage({ ok: true, result: result === undefined ? null : result, emptyReturn: result === undefined, logs });
} catch (err) {
    parentPort.postMessage({ ok: false, error: String(err && err.message ? err.message : err) });
}
`;

/** Выполнить JS-код в изолированном worker_threads + vm с таймаутом и лимитом памяти. */
export function runCalcInWorker({ code, files = {}, data = null, rows = null, rawRows = null, text = null, lines = null, timeoutMs = CALC_TIMEOUT_MS, maxMemoryMb = CALC_MAX_MEMORY_MB, label = 'eval_data' }) {
    const tag = String(label || 'eval_data');
    const src = String(code ?? '').trim();
    if (!src)
        return Promise.reject(new Error(tag + ': пустой код'));
    const ms = Math.max(100, Math.min(60_000, Number(timeoutMs) || CALC_TIMEOUT_MS));
    const mem = Math.max(32, Math.min(512, Number(maxMemoryMb) || CALC_MAX_MEMORY_MB));

    return new Promise((resolve, reject) => {
        let settled = false;
        const worker = new Worker(WORKER_SCRIPT, {
            eval: true,
            workerData: { code: src, files, data, rows, rawRows, text, lines, timeoutMs: ms },
            resourceLimits: {
                maxOldGenerationSizeMb: mem,
                maxYoungGenerationSizeMb: Math.max(16, Math.floor(mem / 4)),
            },
        });
        const finish = (err, val) => {
            if (settled)
                return;
            settled = true;
            clearTimeout(timer);
            if (err)
                reject(err);
            else
                resolve(val);
        };
        const timer = setTimeout(() => {
            worker.terminate().catch(() => {});
            finish(new Error(`${tag}: превышен лимит времени (${ms} мс)`));
        }, ms);

        worker.once('message', msg => {
            worker.terminate().catch(() => {});
            if (msg?.ok)
                finish(null, msg);
            else
                finish(new Error(tag + ': ' + (msg?.error || 'ошибка выполнения')));
        });
        worker.once('error', err => {
            worker.terminate().catch(() => {});
            const rawMsg = String(err?.message || err);
            const msg = /memory limit|heap out of memory/i.test(rawMsg)
                ? `превышен лимит памяти (${mem} МБ)`
                : rawMsg;
            finish(new Error(tag + ': ' + msg));
        });
        worker.once('exit', exitCode => {
            if (!settled) {
                const reason = exitCode === 0 ? 'поток завершился без ответа' : `превышен лимит памяти (${mem} МБ) или аварийная остановка (код ${exitCode})`;
                finish(new Error(tag + ': ' + reason));
            }
        });
    });
}

async function loadCalcFile(workPath, ctx, sheet, label = 'eval_data') {
    const tag = String(label || 'eval_data');
    const file = await fileAt(workPath, ctx);
    await markUntrustedByPaths([file?.path], ctx);
    const ext = String(file.ext || String(workPath).split('.').pop() || '').toLowerCase();
    const buf = await callAs(file, 'load', { encoding: null }, ctx);
    if (!Buffer.isBuffer(buf))
        throw new Error(tag + ': файл не читается: ' + workPath);
    if (buf.length > TABLE_MAX_BYTES)
        throw new Error(tag + ': файл больше ' + Math.round(TABLE_MAX_BYTES / 1048576) + ' МБ');

    if (TABLE_EXTS.has(ext)) {
        assertZipSafe(buf);
        const parsed = spreadsheetToData(buf, ext, sheet);
        return {
            kind: 'table',
            path: file.path,
            sheet: parsed.sheet,
            sheets: parsed.sheets,
            columns: parsed.columns,
            rows: parsed.rows,
            rawRows: parsed.grid,
        };
    }
    const text = buf.toString('utf-8');
    if (ext === 'json') {
        try {
            return { kind: 'json', path: file.path, data: JSON.parse(text) };
        }
        catch (e) {
            throw new Error(tag + ': некорректный JSON в ' + workPath + ': ' + (e?.message || e));
        }
    }
    return { kind: 'text', path: file.path, text, lines: text.replace(/\r\n/g, '\n').split('\n') };
}

function normalizeFilesArg(filesArg) {
    if (!filesArg)
        return [];
    if (typeof filesArg === 'string')
        return [[filesArg, filesArg]];
    if (Array.isArray(filesArg))
        return filesArg.filter(Boolean).map(p => [String(p), String(p)]);
    if (typeof filesArg === 'object')
        return Object.entries(filesArg).filter(([, p]) => Boolean(p)).map(([k, p]) => [String(k), String(p)]);
    return [];
}

/** Загрузить исходные файлы (path/files) и разложить данные для кода воркера. */
async function loadCalcInputs(args, ctx, label = 'eval_data') {
    const entries = args.path
        ? [[String(args.path), String(args.path)], ...normalizeFilesArg(args.files)]
        : normalizeFilesArg(args.files);
    if (entries.length > 10)
        throw new Error(label + ': максимум 10 файлов за один вызов');

    const loaded = Object.create(null);
    for (const [alias, workPath] of entries) {
        loaded[alias] = await loadCalcFile(workPath, ctx, args.sheet, label);
    }

    let data = args.data ?? null;
    let rows = null;
    let rawRows = null;
    let text = null;
    let lines = null;
    const keys = Object.keys(loaded);
    if (keys.length === 1) {
        const single = loaded[keys[0]];
        if (single.kind === 'table') {
            if (data === null) data = single;
            rows = single.rows;
            rawRows = single.rawRows;
        }
        else if (single.kind === 'json') {
            if (data === null) data = single.data;
        }
        else {
            if (data === null) data = single;
            text = single.text;
            lines = single.lines;
        }
    }
    else if (keys.length > 1 && data === null) {
        data = loaded;
    }
    return { loaded, data, rows, rawRows, text, lines };
}

/** Записать результат transform_file штатным writeFile WORK (история, undo, снятие external-метки). */
async function saveTransformedFile(outputPath, content, ctx) {
    const req = absPath(outputPath, ctx);
    const existing = await existingFileAt(outputPath, ctx);
    let before = null;
    if (existing)
        before = await callAs(existing, 'load', { encoding: 'utf-8' }, ctx).catch(() => null);
    const pre = await beforeWrite(existing);
    const log = await writeFile(outputPath, content, ctx);
    const real = realPathOf(log, req);
    {
        const { unmarkExternal } = await import('../../../server/external-source.js');
        unmarkExternal(real);
    }
    if (ctx?.entry) {
        ctx.entry.path = real;
        ctx.entry.snapshot = log?.logFullPath || log?.path || undefined;
        if (log?.mediaKind)
            ctx.entry.mediaKind = log.mediaKind;
        // diff для больших файлов не считаем: он не нужен и дорог
        if (typeof before === 'string' && content.length <= 512 * 1024)
            ctx.entry.diff = lineDiff(before, content);
    }
    await trackWrite(ctx, real, log, pre);
    if (shouldInvalidate(real))
        await invalidateWorkCaches(real);
    return real;
}

export const calcTools = [
    {
        name: 'eval_data',
        readonly: true,
        description: 'Точные расчёты, агрегации, группировки и сверки по таблицам (.xls/.xlsx/.ods/.csv/.tsv) и JSON/текстовым файлам WORK в изолированном JS-движке (без ФС и сети, лимит 10с / 128 МБ). Используй вместо подсчёта чисел в уме. Возвращай итог через `return ...`. В коде доступны: `files` (по ключам/путям), для одного файла также `data`, `rows` (объекты по заголовкам 1-й строки), `rawRows` (2D-массив с 0-й строки), `text`, `lines`; хелперы: `num(v, def=0)`, `round(n, digits=2)`, `sum(arr, fn)`, `groupBy(arr, keyOrFn)`, `sortBy(arr, keyOrFn, desc)`, `fmt(n, digits=2)`.',
        parameters: {
            type: 'object',
            properties: {
                code: { type: 'string', description: 'Тело JS-функции; верни результат через `return ...`' },
                path: { type: 'string', description: 'WORK-путь таблицы/файла (для одного файла)' },
                files: { description: 'Если файлов несколько: массив WORK-путей или объект { alias: "WORK-путь" }' },
                sheet: { type: 'string', description: 'Имя листа таблицы (по умолчанию первый)' },
                data: { description: 'Произвольные JSON-данные, передаваемые в `data` (если файл не нужен)' },
            },
            required: ['code'],
        },
        async run(args, ctx) {
            const { loaded, data, rows, rawRows, text, lines } = await loadCalcInputs(args, ctx, 'eval_data');
            const res = await runCalcInWorker({
                code: args.code,
                files: loaded,
                data,
                rows,
                rawRows,
                text,
                lines,
                label: 'eval_data',
            });
            const out = {
                ok: true,
                result: res.result,
                ...(res.emptyReturn ? { note: 'код не вернул значение (добавь return ...)' } : {}),
                ...(res.logs?.length ? { logs: res.logs } : {}),
            };
            return JSON.stringify(out, null, 2);
        },
    },
    {
        name: 'transform_file',
        risk: 'write',
        target: target('output_path'),
        scopeWritePaths: args => args?.output_path ? [String(args.output_path)] : [],
        scopeReadPaths: args => [
            ...(args?.path ? [String(args.path)] : []),
            ...normalizeFilesArg(args?.files).map(([, p]) => String(p)),
        ],
        description: 'Создать или перезаписать файл WORK результатом JS-преобразования других файлов (XML, JSON, CSV, текст, таблицы) в изолированном движке (без ФС и сети; лимиты: 15 с / 256 МБ, результат до 25 МБ). Верни из кода строку (новое содержимое) или объект { content: "...", summary: {...} } — content записывается в output_path, summary возвращается кратким итогом. В коде доступны `files`, для одного файла — `data`, `rows`, `rawRows`, `text`, `lines` и хелперы num/round/sum/groupBy/sortBy/fmt. Используй для пересчёта и сборки больших файлов целиком без ручной правки и без прогона содержимого через контекст.',
        parameters: {
            type: 'object',
            properties: {
                code: { type: 'string', description: 'Тело JS-функции; верни строку (новое содержимое файла) или объект { content, summary }' },
                output_path: { type: 'string', description: 'WORK-путь создаваемого или перезаписываемого файла' },
                path: { type: 'string', description: 'WORK-путь исходного файла (для одного файла)' },
                files: { description: 'Если исходных файлов несколько: массив WORK-путей или объект { alias: "WORK-путь" }' },
                sheet: { type: 'string', description: 'Имя листа таблицы (по умолчанию первый)' },
                data: { description: 'Произвольные JSON-данные, передаваемые в `data`' },
            },
            required: ['code', 'output_path'],
        },
        async run(args, ctx) {
            const outputPath = String(args.output_path || '').trim();
            if (!outputPath)
                throw new Error('transform_file: не указан output_path — WORK-путь создаваемого файла');
            const req = absPath(outputPath, ctx);
            assertNotMemory(req);
            const { loaded, data, rows, rawRows, text, lines } = await loadCalcInputs(args, ctx, 'transform_file');
            const res = await runCalcInWorker({
                code: args.code,
                files: loaded,
                data,
                rows,
                rawRows,
                text,
                lines,
                timeoutMs: TRANSFORM_TIMEOUT_MS,
                maxMemoryMb: TRANSFORM_MAX_MEMORY_MB,
                label: 'transform_file',
            });
            const raw = res.result;
            let content = null;
            let summary = null;
            if (typeof raw === 'string') {
                content = raw;
            }
            else if (raw && typeof raw === 'object' && !Array.isArray(raw) && typeof raw.content === 'string') {
                content = raw.content;
                if (raw.summary !== undefined && raw.summary !== null)
                    summary = raw.summary;
            }
            else {
                throw new Error('transform_file: код должен вернуть строку (новое содержимое файла) или объект { content, summary }');
            }
            // документы .md/.html/.htm подписываются так же, как write/append/edit
            if (isSignableDocPath(req) && hasAgentDocContext(ctx))
                content = signDocumentText(content, await buildDocSignature(ctx), req);
            const bytes = Buffer.byteLength(content, 'utf-8');
            if (bytes > TRANSFORM_MAX_BYTES)
                throw new Error('transform_file: результат больше ' + Math.round(TRANSFORM_MAX_BYTES / 1048576) + ' МБ (' + bytes + ' байт) — сократи или разбей на части');
            // проверяем сериализуемость summary ДО записи, чтобы не вернуть ошибку после уже выполненной записи
            if (summary !== null) {
                try {
                    JSON.stringify(summary);
                }
                catch (e) {
                    throw new Error('transform_file: summary должен быть JSON-сериализуемым: ' + (e?.message || e));
                }
            }
            const real = await saveTransformedFile(outputPath, content, ctx);
            return JSON.stringify({
                ok: true,
                path: real,
                bytes,
                ...(summary !== null ? { summary } : {}),
                ...(res.logs?.length ? { logs: res.logs } : {}),
            }, null, 2);
        },
    },
];
