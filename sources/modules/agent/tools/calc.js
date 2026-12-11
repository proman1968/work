// @ts-check
/**
 * Детерминированный вычислитель по таблицам и файлам WORK (`eval_data`).
 * Выполняет JS-код без доступа к ФС, сети и процессу: отдельный worker_threads
 * с лимитом памяти (128 МБ), жёстким таймаутом (10 с) и vm-контекстом без eval/wasm.
 * Файлы читаются в основном потоке с правами пользователя (callAs) и помечаются untrusted.
 */
import { Worker } from 'node:worker_threads';
import { assertZipSafe } from '../../../server/zip-guard.js';
import { spreadsheetToData } from '../../office/index.js';
import { fileAt, TABLE_MAX_BYTES } from './docs.js';
import { callAs, markUntrustedByPaths } from './work.js';

export const CALC_TIMEOUT_MS = 10_000;
export const CALC_MAX_MEMORY_MB = 128;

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
export function runCalcInWorker({ code, files = {}, data = null, rows = null, rawRows = null, text = null, lines = null, timeoutMs = CALC_TIMEOUT_MS, maxMemoryMb = CALC_MAX_MEMORY_MB }) {
    const src = String(code ?? '').trim();
    if (!src)
        return Promise.reject(new Error('eval_data: пустой код'));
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
            finish(new Error(`eval_data: превышен лимит времени (${ms} мс)`));
        }, ms);

        worker.once('message', msg => {
            worker.terminate().catch(() => {});
            if (msg?.ok)
                finish(null, msg);
            else
                finish(new Error('eval_data: ' + (msg?.error || 'ошибка выполнения')));
        });
        worker.once('error', err => {
            worker.terminate().catch(() => {});
            const rawMsg = String(err?.message || err);
            const msg = /memory limit|heap out of memory/i.test(rawMsg)
                ? `превышен лимит памяти (${mem} МБ)`
                : rawMsg;
            finish(new Error('eval_data: ' + msg));
        });
        worker.once('exit', exitCode => {
            if (!settled) {
                const reason = exitCode === 0 ? 'поток завершился без ответа' : `превышен лимит памяти (${mem} МБ) или аварийная остановка (код ${exitCode})`;
                finish(new Error('eval_data: ' + reason));
            }
        });
    });
}

async function loadCalcFile(workPath, ctx, sheet) {
    const file = await fileAt(workPath, ctx);
    await markUntrustedByPaths([file?.path], ctx);
    const ext = String(file.ext || String(workPath).split('.').pop() || '').toLowerCase();
    const buf = await callAs(file, 'load', { encoding: null }, ctx);
    if (!Buffer.isBuffer(buf))
        throw new Error('eval_data: файл не читается: ' + workPath);
    if (buf.length > TABLE_MAX_BYTES)
        throw new Error('eval_data: файл больше ' + Math.round(TABLE_MAX_BYTES / 1048576) + ' МБ');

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
            throw new Error('eval_data: некорректный JSON в ' + workPath + ': ' + (e?.message || e));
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
            const entries = args.path
                ? [[String(args.path), String(args.path)], ...normalizeFilesArg(args.files)]
                : normalizeFilesArg(args.files);
            if (entries.length > 10)
                throw new Error('eval_data: максимум 10 файлов за один вызов');

            const loaded = Object.create(null);
            for (const [alias, workPath] of entries) {
                loaded[alias] = await loadCalcFile(workPath, ctx, args.sheet);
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

            const res = await runCalcInWorker({
                code: args.code,
                files: loaded,
                data,
                rows,
                rawRows,
                text,
                lines,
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
];
