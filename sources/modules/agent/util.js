// @ts-check
/**
 * Общие мелочи ядра агента: id, обрезка, оценка токенов, фронтматтер.
 */

/** Снимок вида /.имя/history/дата/файл — имя файла до /.имя/history/. */
const SNAPSHOT_RE = /\/\.([^/]+)\/history\/\d{4}-\d{2}-\d{2}\/[^/]+$/;

/**
 * Снимки из результата вызова call → save_files: JSON-строка { includes: [...] }.
 * Только снимки (/history/), живой путь файла сюда не попадает.
 */
/** Снимки из результата вызова в ленте.
 * @param {Entry} entry
 * @returns {string[]}
 */
export function callSnapshots(entry) {
    if (entry?.name !== 'call' || entry?.status !== 'ok')
        return [];
    if (String(entry?.args?.method || '') !== 'save_files')
        return [];
    let r = entry.result;
    if (typeof r === 'string') {
        try {
            r = JSON.parse(r);
        }
        catch {
            return [];
        }
    }
    const inc = r?.includes;
    if (!Array.isArray(inc))
        return [];
    return inc.map(String).filter(s => SNAPSHOT_RE.test(s));
}

/** Имя файла по пути снимка (то, что перед /.имя/history/). */
/** Имя файла снимка из WORK-пути.
 * @param {string} snapshot
 * @returns {string}
 */
export function snapshotName(snapshot) {
    const m = String(snapshot || '').match(SNAPSHOT_RE);
    return m ? m[1] : String(snapshot || '').split('/').pop();
}

/** guid элемента ленты/вызова. */
/** Короткий идентификатор (лента, вызовы).
 * @returns {string}
 */
export function genId() {
    const uuid = globalThis.crypto?.randomUUID?.();
    if (uuid)
        return uuid;
    return 'b' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
}

/** Обрезка длинного текста с пометкой (голова + хвост — хвост часто самый полезный). */
/** Урезать текст до лимита с хвостом-пометкой.
 * @param {any} text
 * @param {number} [max]
 * @returns {string}
 */
export function clip(text, max = 20000) {
    const s = String(text ?? '');
    if (s.length <= max)
        return s;
    const head = Math.floor(max * 0.8);
    const tail = max - head;
    return s.slice(0, head) + '\n\n[… обрезано ' + (s.length - max) + ' символов …]\n\n' + s.slice(-tail);
}

/**
 * Замаскировать секретные поля в аргументах вызова для карточки подтверждения (рекурсивно).
 * Используется и встроенным агентом (session.js), и MCP-сервером (mcp/server.js).
 */
export function maskSensitiveArgs(value, depth = 0) {
    if (depth > 5 || value == null || typeof value !== 'object')
        return value;
    if (Array.isArray(value))
        return value.slice(0, 50).map(v => maskSensitiveArgs(v, depth + 1));
    const out = {};
    for (const [k, v] of Object.entries(value).slice(0, 80)) {
        if (/(api[-_]?key|token|password|passwd|secret|authorization|cookie|credential|private[-_]?key)/i.test(String(k || ''))) {
            out[k] = v == null || v === '' ? v : '***';
            continue;
        }
        out[k] = maskSensitiveArgs(v, depth + 1);
    }
    return out;
}

/** Грубая оценка токенов (ASCII ~3.2 символа/токен, кириллица/Unicode ~2.0 символа/токен). */
/** Оценка токенов текста/структуры.
 * @param {any} value
 * @returns {number}
 */
export function estimateTokens(value) {
    const s = typeof value === 'string' ? value : JSON.stringify(value ?? '');
    if (!s)
        return 0;
    let nonAscii = 0;
    for (let i = 0; i < s.length; i++) {
        if (s.charCodeAt(i) > 127)
            nonAscii++;
    }
    if (!nonAscii)
        return Math.ceil(s.length / 3.2);
    const ascii = s.length - nonAscii;
    return Math.ceil(ascii / 3.2 + nonAscii / 2.0);
}

/** Результат инструмента → текст для модели. Богатый результат { text, images } → text (картинки кладутся рядом, см. loop.js). */
/** Текст из результата инструмента/вызова (объекты — JSON, строки — как есть).
 * @param {any} value
 * @returns {string}
 */
export function resultText(value) {
    if (value == null)
        return 'ok';
    if (typeof value === 'string')
        return value;
    if (Buffer.isBuffer?.(value))
        return '[бинарные данные ' + value.length + ' байт]';
    if (typeof value === 'object' && !Array.isArray(value) && typeof value.text === 'string' && value.images !== undefined)
        return value.text;
    try {
        return JSON.stringify(value, null, 2);
    }
    catch {
        return String(value);
    }
}

/**
 * Markdown с YAML-фронтматтером (подмножество: `key: value`, списки `[a, b]`).
 * @returns {{ meta: object, body: string }}
 */
/** Разобрать markdown с фронтматтером (значения: строки, числа, булевы, списки).
 * @param {string} text
 * @returns {{ meta: { [key: string]: any }, body: string }}
 */
export function parseFrontmatter(text) {
    const s = String(text ?? '').replace(/^\uFEFF/, '');
    const m = s.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
    if (!m)
        return { meta: {}, body: s.trim() };
    const meta = {};
    for (const line of m[1].split(/\r?\n/)) {
        const kv = line.match(/^\s*([\w-]+)\s*:\s*(.*)$/);
        if (!kv)
            continue;
        /** @type {any} */
        let v = kv[2].trim();
        if (/^\[.*\]$/.test(v))
            v = v.slice(1, -1).split(',').map(x => unquote(x.trim())).filter(Boolean);
        else if (v === 'true' || v === 'false')
            v = v === 'true';
        else if (/^-?\d+(\.\d+)?$/.test(v))
            v = Number(v);
        else
            v = unquote(v);
        meta[kv[1]] = v;
    }
    return { meta, body: s.slice(m[0].length).trim() };
}

function unquote(v) {
    return v.replace(/^(['"])(.*)\1$/, '$2');
}

/** Собрать markdown с фронтматтером. */
/** Собрать markdown с фронтматтером.
 * @param {{ [key: string]: any }} meta
 * @param {string} body
 * @returns {string}
 */
export function stringifyFrontmatter(meta, body) {
    const lines = Object.entries(meta || {})
        .filter(([, v]) => v != null && v !== '')
        .map(([k, v]) => k + ': ' + (Array.isArray(v) ? '[' + v.join(', ') + ']' : String(v).replace(/\n/g, ' ')));
    return '---\n' + lines.join('\n') + '\n---\n\n' + String(body || '').trim() + '\n';
}

/** Экранировать литеральный закрывающий тег внутри данных <transcript>…</transcript>. */
export function escapeTranscriptText(text) {
    return String(text ?? '').replace(/<\/transcript/gi, '&lt;/transcript');
}

/** Адрес локальный (данные не покидают сервер): пустой baseUrl или localhost/LAN. */
export function isLocalBaseUrl(url) {
    const s = String(url || '').trim();
    if (!s)
        return true; // встроенная/локальная модель без baseUrl
    try {
        const host = new URL(s).hostname.toLowerCase();
        return host === 'localhost' || host === '::1' || host === '[::1]'
            || /^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host)
            || /^172\.(1[6-9]|2\d|3[01])\./.test(host) || /^169\.254\./.test(host);
    }
    catch {
        return false; // кривой адрес — не признаём локальным (fail-closed)
    }
}

/** Ошибка отказа в доступе (текст ядра WORK). */
/** Ошибка «Доступ запрещён» (права ядра).
 * @param {any} e
 * @returns {boolean}
 */
export function isAccessDenied(e) {
    return /access denied|доступ|ACCESS_DENIED|forbidden/i.test(String(e?.message || e));
}

/**
 * Ошибка авторизации/API-ключа (401/403/virtual key/api key/неверный ключ).
 * Важно: не ловит русское «подключиться»/«подключение» — там «ключ» внутри слова.
 */
export function isAuthErrorMessage(err) {
    const msg = String(err?.message || err || '');
    return /401|403|virtual key|api[\s_-]?key|invalid[\s_-]?key|(?:^|[^a-zа-яё])ключ(?:[^a-zа-яё]|$)/iu.test(msg);
}

/** Временная сетевая/транспортная/ресурсная ошибка (движок оборвал запрос, таймаут, 413 и т.п.). */
export function isTransientEngineError(err) {
    const text = String(err?.message || err?.code || err || '');
    return Boolean(err?.transient)
        || /ECONNRESET|ECONNREFUSED|ECONNABORTED|EPIPE|ETIMEDOUT|ENOTFOUND|fetch failed|socket hang up|network|timeout|таймаут|413|payload too large|request entity too large|too large|ENGINE_REQUEST_RESET|context.{0,20}(exceed|overflow|too long)|memory|heap|out of memory|ENOMEM/i.test(text);
}

/** Временная перегрузка/rate limit провайдера. */
export function isRateLimitError(err) {
    const text = String(err?.message || err?.code || err || '');
    return /429|rate.?limit|too many requests|overloaded|503|service unavailable/i.test(text);
}

/** Отмена по сигналу стопа. */
export class StopError extends Error {
    constructor() {
        super('остановлено пользователем');
        this.name = 'StopError';
    }
}

/** Бросить StopError, если сигнал уже прерван.
 * @param {AbortSignal} [signal]
 * @returns {void}
 */
export function throwIfStopped(signal) {
    if (signal?.aborted)
        throw new StopError();
}
