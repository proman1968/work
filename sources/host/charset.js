// @ts-check
/**
 * Определение и перекодировка кодировок HTTP-ответов (HTML/текст).
 *
 * Сервер и прокси не должны жёстко трактовать тело как UTF-8: сайты (например garant.ru)
 * отдают `windows-1251`. Источник кодировки: `Content-Type: charset=…`, затем
 * `<meta charset>` / `<meta http-equiv="Content-Type">`, иначе UTF-8.
 */

const LABEL_MAP = {
    'cp1251': 'windows-1251',
    'win1251': 'windows-1251',
    'win-1251': 'windows-1251',
    'windows-1251': 'windows-1251',
    '1251': 'windows-1251',
    'koi8r': 'koi8-r',
    'koi8-r': 'koi8-r',
    'cp866': 'ibm866',
    'ibm866': 'ibm866',
    'utf8': 'utf-8',
    'utf-8': 'utf-8',
};

function normalizeLabel(label) {
    const raw = String(label || '').trim().toLowerCase().replace(/["']/g, '');
    if (!raw)
        return '';
    return LABEL_MAP[raw] || raw;
}

/** Кодировка из заголовка Content-Type (пустая строка, если не указана). */
export function charsetFromContentType(contentType) {
    const m = String(contentType || '').match(/charset\s*=\s*["']?([a-z0-9._-]+)/i);
    return m ? normalizeLabel(m[1]) : '';
}

/** Кодировка из <meta charset> / <meta http-equiv="Content-Type"> в начале HTML. */
export function sniffHtmlCharset(buf) {
    if (!buf)
        return '';
    const head = Buffer.isBuffer(buf) ? buf.subarray(0, 4096).toString('latin1') : String(buf).slice(0, 4096);
    const m1 = head.match(/<meta\b[^>]*\bcharset\s*=\s*["']?\s*([a-z0-9._-]+)/i);
    if (m1)
        return normalizeLabel(m1[1]);
    const m2 = head.match(/<meta\b[^>]*http-equiv\s*=\s*["']?content-type["']?[^>]*content\s*=\s*["'][^"']*charset\s*=\s*([a-z0-9._-]+)/i);
    return m2 ? normalizeLabel(m2[1]) : '';
}

/** Поддерживает ли TextDecoder метку. */
export function supportedCharset(label) {
    const enc = normalizeLabel(label);
    if (!enc)
        return false;
    try {
        new TextDecoder(enc);
        return true;
    }
    catch {
        return false;
    }
}

/**
 * Декодировать буфер в строку с учётом заголовка/HTML-меты.
 * @param {Buffer|string} body
 * @param {string} [contentType]
 * @param {{ html?: boolean }} [opts]
 * @returns {{ text: string, charset: string }}
 */
export function decodeHttpBuffer(body, contentType = '', opts = {}) {
    if (typeof body === 'string')
        return { text: body, charset: 'utf-8' };
    const buf = Buffer.isBuffer(body) ? body : Buffer.from(body || '');
    // BOM UTF-8/UTF-16 имеет приоритет
    if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf)
        return { text: new TextDecoder('utf-8').decode(buf), charset: 'utf-8' };
    const html = opts.html === undefined
        ? /text\/html|application\/xhtml\+xml/i.test(String(contentType || ''))
        : Boolean(opts.html);
    let charset = charsetFromContentType(contentType);
    if (!charset && html) {
        const sniffed = sniffHtmlCharset(buf);
        if (sniffed)
            charset = sniffed;
    }
    if (!charset)
        charset = 'utf-8';
    if (!supportedCharset(charset)) {
        // Неизвестная метка — пробуем HTML-meta, иначе UTF-8
        const sniffed = html ? sniffHtmlCharset(buf) : '';
        charset = sniffed && supportedCharset(sniffed) ? sniffed : 'utf-8';
    }
    const decoder = new TextDecoder(charset, { fatal: false });
    return { text: decoder.decode(buf), charset };
}

/** Таблица символов для однобайтовых кодировок (windows-1251) для обратного кодирования. */
const REVERSE_TABLES = new Map();
function reverseTable(charset) {
    let table = REVERSE_TABLES.get(charset);
    if (table)
        return table;
    table = new Map();
    try {
        const dec = new TextDecoder(charset, { fatal: false });
        for (let i = 0; i < 256; i++) {
            const ch = dec.decode(Uint8Array.of(i));
            if (ch && ch !== '\uFFFD' && !table.has(ch))
                table.set(ch, i);
        }
    }
    catch { /* ignore */ }
    REVERSE_TABLES.set(charset, table);
    return table;
}

/**
 * Закодировать строку в нужную кодировку (для отправки форм на cp1251-сайты).
 * Для UTF-8 и неизвестных кодировок — обычный Buffer.from(..., 'utf-8').
 */
export function encodeInCharset(text, charset) {
    const enc = normalizeLabel(charset);
    if (!enc || enc === 'utf-8')
        return Buffer.from(String(text ?? ''), 'utf-8');
    const table = reverseTable(enc);
    if (!table.size)
        return Buffer.from(String(text ?? ''), 'utf-8');
    const out = [];
    for (const ch of String(text ?? '')) {
        const code = table.get(ch);
        if (code != null) {
            out.push(code);
        }
        else {
            const bytes = Buffer.from(ch, 'utf-8');
            for (const b of bytes) out.push(b);
        }
    }
    return Buffer.from(out);
}

/** TextDecoder поддерживает полноценный cp1251 только со сборкой ICU; проверим один раз. */
export function hasFullIcuCharsetSupport() {
    try {
        return new TextDecoder('windows-1251').decode(Uint8Array.of(0xCF, 0xF0, 0xE8, 0xE2, 0xE5, 0xF2)) === 'Привет';
    }
    catch {
        return false;
    }
}
