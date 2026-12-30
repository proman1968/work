/**
 * Сводка по heap без записи гигабайтного файла: стримит `v8.getHeapSnapshot()` и считает
 * число узлов и self_size по (тип, имя) — топ по размеру и по количеству, плюс итоги по типам.
 * Для удалённой диагностики утечек (метод `$server.heap_summary`): снимок на сервере не скачать,
 * а агрегаты влезают в ответ и позволяют сравнить «до/после» под нагрузкой.
 */
import fs from 'node:fs';
import v8 from 'node:v8';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { setHeapSnapshotBusy } from './heap-guard.js';

const MB = 1048576;
export const HEAP_SUMMARY_LAST = 'heap-summary-last.json';

/**
 * Компактная версия сводки для файла/ответа (влезает в лимит MCP 24 КБ): топ-15 по размеру и
 * количеству, имена обрезаны до 80 символов (в именах бывают целые исходники class.js).
 */
export function compactHeapSummary(sum, { top = 15, nameMax = 80 } = {}) {
    if (!sum || typeof sum !== 'object')
        return null;
    const trim = (e) => ({ type: e.type, name: String(e.name ?? '').slice(0, nameMax), count: e.count, sizeMb: e.sizeMb });
    return {
        savedAt: sum.savedAt || null,
        uptimeSec: sum.uptimeSec ?? null,
        ms: sum.ms ?? null,
        totalNodes: sum.totalNodes,
        totalSizeMb: sum.totalSizeMb,
        types: Array.isArray(sum.types) ? sum.types.slice(0, 12) : [],
        topBySize: Array.isArray(sum.topBySize) ? sum.topBySize.slice(0, top).map(trim) : [],
        topByCount: Array.isArray(sum.topByCount) ? sum.topByCount.slice(0, top).map(trim) : [],
    };
}
const NAME_LOOKUP = '"nodes":[';
const STRINGS_LOOKUP = '"strings":[';

/**
 * Разобрать поток heap-снимка (JSON v8) и вернуть агрегаты.
 * @param {AsyncIterable|Readable} stream
 * @param {{ top?: number }} [opts]
 */
export async function summarizeHeapStream(stream, { top = 25 } = {}) {
    const decoder = new StringDecoder('utf8');
    let buf = '';
    let phase = 'header'; // header → nodes → skip → strings → done
    let idxType = 0, idxName = 1, idxSize = 3, fieldCount = 7;
    let types = [];
    const agg = new Map(); // `${typeIdx}:${nameIdx}` → { t, n, c, s }
    let totalNodes = 0;
    let totalSize = 0;
    let record = [];
    let strIndex = 0;
    const needNames = new Set();
    const nameByIdx = new Map();

    const finishNodes = (nTop) => {
        const entries = [...agg.values()].sort((a, b) => b.s - a.s).slice(0, nTop);
        const byCount = [...agg.values()].sort((a, b) => b.c - a.c).slice(0, nTop);
        for (const e of entries)
            needNames.add(e.n);
        for (const e of byCount)
            needNames.add(e.n);
    };

    const consumeNodesText = (text, complete) => {
        const parts = text.split(',');
        if (!complete)
            parts.pop(); // хвост может быть обрезан на границе чанка
        for (const p of parts) {
            const t = p.trim();
            if (!t)
                continue;
            record.push(Number(t));
            if (record.length === fieldCount) {
                const tt = record[idxType], nn = record[idxName], ss = record[idxSize];
                if (Number.isFinite(tt) && Number.isFinite(nn) && Number.isFinite(ss)) {
                    totalNodes++;
                    totalSize += ss;
                    const key = tt + ':' + nn;
                    let a = agg.get(key);
                    if (!a)
                        agg.set(key, a = { t: tt, n: nn, c: 0, s: 0 });
                    a.c++;
                    a.s += ss;
                }
                record = [];
            }
        }
    };

    for await (const chunk of stream) {
        buf += typeof chunk === 'string' ? chunk : decoder.write(chunk);
        let progressed = true;
        while (progressed && phase !== 'done') {
            progressed = false;
            if (phase === 'header') {
                const m = buf.indexOf(NAME_LOOKUP);
                if (m < 0) {
                    if (buf.length > 1_000_000)
                        buf = buf.slice(-64);
                    break;
                }
                let json = buf.slice(0, m).trim().replace(/,\s*$/, '');
                let meta = null;
                try { meta = JSON.parse(json + '}').snapshot?.meta; }
                catch { meta = null; }
                if (meta?.node_fields) {
                    fieldCount = meta.node_fields.length;
                    idxType = Math.max(0, meta.node_fields.indexOf('type'));
                    idxName = Math.max(0, meta.node_fields.indexOf('name'));
                    idxSize = Math.max(0, meta.node_fields.indexOf('self_size'));
                    types = Array.isArray(meta.node_types?.[0]) ? meta.node_types[0] : [];
                }
                buf = buf.slice(m + NAME_LOOKUP.length);
                phase = 'nodes';
                progressed = true;
            }
            else if (phase === 'nodes') {
                const cut = buf.indexOf(']');
                const seg = cut >= 0 ? buf.slice(0, cut) : buf;
                consumeNodesText(seg, cut >= 0);
                if (cut >= 0) {
                    buf = buf.slice(cut + 1);
                    finishNodes(Math.max(25, top * 3));
                    phase = 'skip';
                    progressed = true;
                }
                else {
                    // оставляем только хвост последнего незавершённого числа
                    const lastComma = buf.lastIndexOf(',');
                    buf = lastComma >= 0 ? buf.slice(lastComma + 1) : buf;
                    break;
                }
            }
            else if (phase === 'skip') {
                const m = buf.indexOf(STRINGS_LOOKUP);
                if (m < 0) {
                    if (buf.length > 1_000_000)
                        buf = buf.slice(-64);
                    break;
                }
                buf = buf.slice(m + STRINGS_LOOKUP.length);
                phase = 'strings';
                progressed = true;
            }
            else if (phase === 'strings') {
                let i = 0;
                let consumed = 0;
                const n = buf.length;
                while (i < n) {
                    const ch = buf[i];
                    if (ch === ' ' || ch === '\n' || ch === '\r' || ch === '\t' || ch === ',') { i++; consumed = i; continue; }
                    if (ch === ']') { phase = 'done'; buf = buf.slice(i + 1); break; }
                    if (ch !== '"') { i++; continue; }
                    let j = i + 1;
                    let closed = -1;
                    while (j < n) {
                        const c = buf[j];
                        if (c === '\\') { j += 2; continue; }
                        if (c === '"') { closed = j; break; }
                        j++;
                    }
                    if (closed < 0)
                        break; // строка не завершена — ждём следующий чанк
                    if (needNames.has(strIndex)) {
                        try { nameByIdx.set(strIndex, JSON.parse(buf.slice(i, closed + 1))); }
                        catch { /* ignore */ }
                        needNames.delete(strIndex);
                    }
                    strIndex++;
                    i = closed + 1;
                    consumed = i;
                    // Все нужные имена уже собраны — дальше строки не читаем.
                    if (needNames.size === 0)
                        break;
                }
                buf = buf.slice(consumed);
                if (needNames.size === 0 && phase !== 'done') {
                    // все имена найдены — прекращаем чтение потока
                    phase = 'done';
                }
                break;
            }
        }
        if (phase === 'done')
            break;
    }

    const nameOf = (n) => {
        const v = nameByIdx.get(n);
        return v === undefined ? `#${n}` : v;
    };
    const typeTotals = new Map();
    for (const a of agg.values()) {
        const tn = types[a.t] || 'unknown';
        const tt = typeTotals.get(tn) || { type: tn, count: 0, size: 0 };
        tt.count += a.c;
        tt.size += a.s;
        typeTotals.set(tn, tt);
    }
    const fmt = (e, byCount = false) => ({
        type: types[e.t] || 'unknown',
        name: nameOf(e.n),
        count: e.c,
        sizeMb: Math.round(e.s / MB * 10) / 10,
        ...(byCount ? { selfKb: e.c ? Math.round(e.s / e.c / 1024 * 10) / 10 : 0 } : {}),
    });
    return {
        totalNodes,
        totalSizeMb: Math.round(totalSize / MB * 10) / 10,
        types: [...typeTotals.values()]
            .sort((a, b) => b.size - a.size)
            .slice(0, 12)
            .map(t => ({ type: t.type, count: t.count, sizeMb: Math.round(t.size / MB * 10) / 10 })),
        topBySize: [...agg.values()].sort((a, b) => b.s - a.s).slice(0, top).map(e => fmt(e)),
        topByCount: [...agg.values()].sort((a, b) => b.c - a.c).slice(0, top).map(e => fmt(e, true)),
    };
}

let _running = false;

/**
 * Снять сводку по heap текущего процесса (стрим без записи файла-снимка; event loop блокируется
 * на время разбора). Результат дополнительно сохраняется в `.data/heap-summary-last.json`:
 * разбор 1 ГБ heap занимает ~1.5–2 мин, клиент MCP может отвалиться по таймауту — результат
 * всё равно можно забрать файлом (read '/.data/heap-summary-last.json').
 */
export async function heapSummary({ top = 25, stream, dir = path.join(process.cwd(), '.data'), persist = true } = {}) {
    if (_running)
        throw new Error('heap_summary уже выполняется');
    _running = true;
    setHeapSnapshotBusy(dir, true);
    const startedAt = Date.now();
    try {
        const res = await summarizeHeapStream(stream || v8.getHeapSnapshot(), { top });
        const out = { ...res, ms: Date.now() - startedAt, savedAt: new Date().toISOString(), uptimeSec: Math.round(process.uptime()) };
        if (persist) {
            try {
                fs.mkdirSync(dir, { recursive: true });
                const file = path.join(dir, HEAP_SUMMARY_LAST);
                fs.writeFileSync(file, JSON.stringify(compactHeapSummary(out), null, 1), 'utf8');
            }
            catch { /* сохранение — не повод ронять сводку */ }
        }
        return out;
    }
    finally {
        setHeapSnapshotBusy(dir, false);
        _running = false;
    }
}
