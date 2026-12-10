/**
 * Нативный чистый JS-парсер таблиц `.xls` (только чтение):
 *  1) Двоичный OLE2 / Compound File Binary (CFB) с потоком Excel BIFF8 / BIFF5 (`Workbook` / `Book`);
 *  2) HTML-таблицы, сохранённые с расширением `.xls` (частые выгрузки 1С и банков);
 *  3) SpreadsheetML XML (Excel 2003 XML `<Workbook><Worksheet>...`).
 *
 * Ноль внешних нативных зависимостей; используется `DOMParser` из `linkedom`.
 */
import { DOMParser } from 'linkedom';

const MAX_OLE_STREAM_BYTES = 64 * 1024 * 1024;
const ENDOFCHAIN = 0xFFFFFFFE;
const FREESECT = 0xFFFFFFFF;
const FATSECT = 0xFFFFFFFD;
const DIFSECT = 0xFFFFFFFC;

/** Таблица Windows-1251 для байтов 0x80..0xFF (гарантированная кириллица даже без ICU). */
const CP1251_HIGH = [
    0x0402, 0x0403, 0x201A, 0x0453, 0x201E, 0x2026, 0x2020, 0x2021, 0x20AC, 0x2030, 0x0409, 0x2039, 0x040A, 0x040C, 0x040B, 0x040F,
    0x0452, 0x2018, 0x2019, 0x201C, 0x201D, 0x2022, 0x2013, 0x2014, 0x0098, 0x2122, 0x0459, 0x203A, 0x045A, 0x045C, 0x045B, 0x045F,
    0x00A0, 0x040E, 0x045E, 0x0408, 0x00A4, 0x0490, 0x00A6, 0x00A7, 0x0401, 0x00A9, 0x0404, 0x00AB, 0x00AC, 0x00AD, 0x00AE, 0x0407,
    0x00B0, 0x00B1, 0x0406, 0x0456, 0x0491, 0x00B5, 0x00B6, 0x00B7, 0x0451, 0x2116, 0x0454, 0x00BB, 0x0458, 0x0405, 0x0455, 0x0457,
    0x0410, 0x0411, 0x0412, 0x0413, 0x0414, 0x0415, 0x0416, 0x0417, 0x0418, 0x0419, 0x041A, 0x041B, 0x041C, 0x041D, 0x041E, 0x041F,
    0x0420, 0x0421, 0x0422, 0x0423, 0x0424, 0x0425, 0x0426, 0x0427, 0x0428, 0x0429, 0x042A, 0x042B, 0x042C, 0x042D, 0x042E, 0x042F,
    0x0430, 0x0431, 0x0432, 0x0433, 0x0434, 0x0435, 0x0436, 0x0437, 0x0438, 0x0439, 0x043A, 0x043B, 0x043C, 0x043D, 0x043E, 0x043F,
    0x0440, 0x0441, 0x0442, 0x0443, 0x0444, 0x0445, 0x0446, 0x0447, 0x0448, 0x0449, 0x044A, 0x044B, 0x044C, 0x044D, 0x044E, 0x044F,
];

const CODEPAGE_LABELS = {
    866: 'ibm866',
    1250: 'windows-1250',
    1251: 'windows-1251',
    1252: 'windows-1252',
    1253: 'windows-1253',
    1254: 'windows-1254',
    1255: 'windows-1255',
    1256: 'windows-1256',
    1257: 'windows-1257',
    1258: 'windows-1258',
    20866: 'koi8-r',
    65001: 'utf-8',
};

const decoderCache = new Map();

function decodeCp1251Bytes(bytes) {
    let out = '';
    for (let i = 0; i < bytes.length; i++) {
        const b = bytes[i];
        out += b < 0x80 ? String.fromCharCode(b) : String.fromCharCode(CP1251_HIGH[b - 0x80]);
    }
    return out;
}

function decodeByCodepage(bytes, codepage = 1251) {
    if (!bytes || !bytes.length)
        return '';
    if (codepage === 1200)
        return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('utf16le');
    if (codepage === 1251)
        return decodeCp1251Bytes(bytes);
    const label = CODEPAGE_LABELS[codepage];
    if (label) {
        try {
            let dec = decoderCache.get(label);
            if (!dec) {
                dec = new TextDecoder(label);
                decoderCache.set(label, dec);
            }
            return dec.decode(bytes);
        }
        catch { /* fallback */ }
    }
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('latin1');
}

function decodeTextBuffer(buf) {
    if (!Buffer.isBuffer(buf) || !buf.length)
        return '';
    if (buf.length >= 2 && buf[0] === 0xFF && buf[1] === 0xFE)
        return buf.subarray(2).toString('utf16le');
    if (buf.length >= 2 && buf[0] === 0xFE && buf[1] === 0xFF) {
        const swapped = Buffer.allocUnsafe(buf.length - 2);
        for (let i = 2; i + 1 < buf.length; i += 2) {
            swapped[i - 2] = buf[i + 1];
            swapped[i - 1] = buf[i];
        }
        return swapped.toString('utf16le');
    }
    if (buf.length >= 3 && buf[0] === 0xEF && buf[1] === 0xBB && buf[2] === 0xBF)
        return buf.subarray(3).toString('utf-8');

    const probe = buf.subarray(0, Math.min(buf.length, 2048)).toString('latin1');
    const encMatch = probe.match(/(?:charset\s*=\s*["']?|encoding\s*=\s*["'])([a-z0-9._-]+)/i);
    const declared = encMatch ? encMatch[1].toLowerCase() : '';
    if (declared === 'windows-1251' || declared === 'cp1251')
        return decodeCp1251Bytes(buf);
    if (declared === 'koi8-r')
        return decodeByCodepage(buf, 20866);
    if (declared === 'ibm866' || declared === 'cp866')
        return decodeByCodepage(buf, 866);

    const utf8 = buf.toString('utf-8');
    // Если много символов замены U+FFFD и нет валидного UTF-8 — пробуем CP1251 (типично для старых 1С)
    const badCount = (utf8.match(/\uFFFD/g) || []).length;
    if (badCount > 2 && badCount * 40 > Math.min(utf8.length, 4096))
        return decodeCp1251Bytes(buf);
    return utf8;
}

// ============================================================================
// 1. OLE2 COMPOUND FILE BINARY (CFB) РИДЕР
// ============================================================================

export function isOle2Buffer(buf) {
    return Buffer.isBuffer(buf) && buf.length >= 8
        && buf[0] === 0xD0 && buf[1] === 0xCF && buf[2] === 0x11 && buf[3] === 0xE0
        && buf[4] === 0xA1 && buf[5] === 0xB1 && buf[6] === 0x1A && buf[7] === 0xE1;
}

function readOle2Streams(buf) {
    if (!isOle2Buffer(buf) || buf.length < 512)
        throw new Error('Некорректный заголовок OLE2');

    const sectorShift = buf.readUInt16LE(30);
    const miniSectorShift = buf.readUInt16LE(32);
    if (sectorShift < 7 || sectorShift > 16 || miniSectorShift < 4 || miniSectorShift > sectorShift)
        throw new Error('Некорректные параметры секторов OLE2');

    const sectorSize = 1 << sectorShift;
    const miniSectorSize = 1 << miniSectorShift;
    const dirFirstSector = buf.readUInt32LE(48);
    const miniStreamCutoff = buf.readUInt32LE(56) || 4096;
    const miniFatFirstSector = buf.readUInt32LE(60);
    const miniFatCount = buf.readUInt32LE(64);
    const difatFirstSector = buf.readUInt32LE(68);
    const difatCount = buf.readUInt32LE(72);

    const sectorOffset = (secId) => (secId + 1) * sectorSize;
    const readSector = (secId) => {
        const off = sectorOffset(secId);
        if (secId < 0 || off < 0 || off >= buf.length)
            return null;
        return buf.subarray(off, Math.min(buf.length, off + sectorSize));
    };

    // 1. DIFAT -> список FAT-секторов
    const fatSectors = [];
    for (let i = 0; i < 109; i++) {
        const sec = buf.readUInt32LE(76 + i * 4);
        if (sec !== FREESECT && sec !== ENDOFCHAIN)
            fatSectors.push(sec);
    }
    let difatSec = difatFirstSector;
    const seenDifat = new Set();
    const entriesPerDifat = (sectorSize >>> 2) - 1;
    for (let step = 0; step < difatCount && difatSec !== ENDOFCHAIN && difatSec !== FREESECT; step++) {
        if (seenDifat.has(difatSec))
            break;
        seenDifat.add(difatSec);
        const s = readSector(difatSec);
        if (!s || s.length < sectorSize)
            break;
        for (let i = 0; i < entriesPerDifat; i++) {
            const sec = s.readUInt32LE(i * 4);
            if (sec !== FREESECT && sec !== ENDOFCHAIN)
                fatSectors.push(sec);
        }
        difatSec = s.readUInt32LE(entriesPerDifat * 4);
    }

    // 2. FAT (таблица переходов секторов)
    const entriesPerSec = sectorSize >>> 2;
    const fat = [];
    for (const sec of fatSectors) {
        const s = readSector(sec);
        if (!s)
            continue;
        const count = Math.min(entriesPerSec, s.length >>> 2);
        for (let i = 0; i < count; i++)
            fat.push(s.readUInt32LE(i * 4));
    }

    const readChain = (startSec, stopAfterBytes = MAX_OLE_STREAM_BYTES) => {
        const chunks = [];
        let total = 0;
        let sec = startSec;
        const seen = new Set();
        while (sec !== ENDOFCHAIN && sec !== FREESECT && sec !== FATSECT && sec !== DIFSECT && sec < fat.length) {
            if (seen.has(sec))
                break;
            seen.add(sec);
            const s = readSector(sec);
            if (!s)
                break;
            chunks.push(s);
            total += s.length;
            if (total > MAX_OLE_STREAM_BYTES)
                throw new Error('Поток OLE2 превышает допустимый размер');
            if (total >= stopAfterBytes)
                break;
            sec = fat[sec];
        }
        return Buffer.concat(chunks);
    };

    // 3. Каталог потоков (Directory)
    const dirBuf = readChain(dirFirstSector);
    const entries = [];
    for (let off = 0; off + 128 <= dirBuf.length; off += 128) {
        const nameLen = dirBuf.readUInt16LE(off + 64);
        const type = dirBuf[off + 66];
        if (type === 0)
            continue;
        const byteLen = Math.max(0, Math.min(64, nameLen) - 2);
        const name = dirBuf.subarray(off, off + byteLen).toString('utf16le');
        const startSector = dirBuf.readUInt32LE(off + 116);
        const sizeLow = dirBuf.readUInt32LE(off + 120);
        const sizeHigh = sectorSize >= 4096 ? dirBuf.readUInt32LE(off + 124) : 0;
        const size = sizeLow + sizeHigh * 0x100000000;
        entries.push({ name, type, startSector, size });
    }

    const root = entries.find(e => e.type === 5) || entries[0];
    let miniStream = Buffer.alloc(0);
    const miniFat = [];
    if (root && root.startSector !== ENDOFCHAIN && root.startSector !== FREESECT && root.size > 0) {
        miniStream = readChain(root.startSector, Math.min(MAX_OLE_STREAM_BYTES, root.size + sectorSize)).subarray(0, root.size);
        if (miniFatCount > 0 && miniFatFirstSector !== ENDOFCHAIN && miniFatFirstSector !== FREESECT) {
            const mfBuf = readChain(miniFatFirstSector, miniFatCount * sectorSize + sectorSize);
            for (let off = 0; off + 4 <= mfBuf.length; off += 4)
                miniFat.push(mfBuf.readUInt32LE(off));
        }
    }

    const readMiniChain = (startSec, size) => {
        const chunks = [];
        let total = 0;
        let sec = startSec;
        const seen = new Set();
        while (sec !== ENDOFCHAIN && sec !== FREESECT && sec < miniFat.length && total < size) {
            if (seen.has(sec))
                break;
            seen.add(sec);
            const off = sec * miniSectorSize;
            if (off < 0 || off >= miniStream.length)
                break;
            chunks.push(miniStream.subarray(off, Math.min(miniStream.length, off + miniSectorSize)));
            total += miniSectorSize;
            sec = miniFat[sec];
        }
        return Buffer.concat(chunks).subarray(0, size);
    };

    const streams = new Map();
    for (const e of entries) {
        if (e.type !== 2 || !e.name)
            continue;
        if (e.size > MAX_OLE_STREAM_BYTES)
            throw new Error(`Поток «${e.name}» превышает допустимый размер`);
        const data = e.size === 0
            ? Buffer.alloc(0)
            : (e.size < miniStreamCutoff && miniStream.length && miniFat.length
                ? readMiniChain(e.startSector, e.size)
                : readChain(e.startSector, e.size + sectorSize).subarray(0, e.size));
        streams.set(e.name.toLowerCase(), data);
    }
    return streams;
}

// ============================================================================
// 2. BIFF8 / BIFF5 ПАРСЕР EXCEL
// ============================================================================

const BUILTIN_DATE_FMT_IDS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 45, 46, 47]);

function isDateNumberFormat(numFmtId, customFormats) {
    if (BUILTIN_DATE_FMT_IDS.has(numFmtId))
        return true;
    const raw = customFormats.get(numFmtId);
    if (!raw)
        return false;
    // Убираем литералы в кавычках, экранированные символы и секции цвета [Red]
    const cleaned = String(raw)
        .replace(/"[^"]*"/g, '')
        .replace(/\\./g, '')
        .replace(/\[[^\]]*\]/g, '')
        .toLowerCase();
    return /(?:y{2,4}|m{2,4}|d{1,4}|г{2,4}|д{1,2})/.test(cleaned) && !/[#0]/.test(cleaned.replace(/[hms]\.?0+/g, ''));
}

function hasTimeComponent(numFmtId, customFormats) {
    if (numFmtId === 18 || numFmtId === 19 || numFmtId === 20 || numFmtId === 21 || numFmtId === 22 || numFmtId === 45 || numFmtId === 46 || numFmtId === 47)
        return true;
    const raw = customFormats.get(numFmtId);
    if (!raw)
        return false;
    const cleaned = String(raw).replace(/"[^"]*"/g, '').replace(/\[[^\]]*\]/g, '').toLowerCase();
    return /[hsчс]/.test(cleaned);
}

function formatExcelDate(serial, date1904 = false, includeTime = false) {
    if (!Number.isFinite(serial) || serial < 0 || serial > 2958465)
        return serial;
    const baseMs = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30);
    // Учёт исторического високосного 29.02.1900 в Excel (serial 60)
    const adj = (!date1904 && serial < 60) ? serial + 1 : serial;
    const totalSeconds = Math.round(adj * 86400);
    const ms = baseMs + totalSeconds * 1000;
    const d = new Date(ms);
    if (Number.isNaN(d.getTime()))
        return serial;
    const pad = (n) => String(n).padStart(2, '0');
    const datePart = `${pad(d.getUTCDate())}.${pad(d.getUTCMonth() + 1)}.${d.getUTCFullYear()}`;
    const frac = serial - Math.floor(serial);
    if (includeTime || frac > 1e-6)
        return `${datePart} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
    return datePart;
}

function decodeRkNumber(rk) {
    const isDiv100 = (rk & 1) !== 0;
    const isInt = (rk & 2) !== 0;
    let val;
    if (isInt) {
        val = rk >> 2; // знаковый сдвиг 30-битного целого
    }
    else {
        const tmp = Buffer.alloc(8);
        tmp.writeUInt32LE(0, 0);
        tmp.writeUInt32LE((rk & 0xFFFFFFFC) >>> 0, 4);
        val = tmp.readDoubleLE(0);
    }
    if (isDiv100)
        val = Math.round((val / 100) * 1e12) / 1e12;
    return val;
}

/** Чтение BIFF-записей из потока: массив `{ id, offset, data }`. */
function readBiffRecords(stream) {
    const records = [];
    let pos = 0;
    while (pos + 4 <= stream.length) {
        const id = stream.readUInt16LE(pos);
        const len = stream.readUInt16LE(pos + 2);
        const start = pos + 4;
        const end = Math.min(stream.length, start + len);
        records.push({ id, offset: pos, data: stream.subarray(start, end) });
        pos = end;
        if (pos <= start && len === 0 && id === 0)
            break;
    }
    return records;
}

/** Прочитать короткую или длинную BIFF8-строку из одиночной записи. */
function readBiffString(buf, off, lenBytes, isBiff8, codepage) {
    if (off + lenBytes > buf.length)
        return { text: '', next: buf.length };
    const charCount = lenBytes === 1 ? buf[off] : buf.readUInt16LE(off);
    let pos = off + lenBytes;
    if (!isBiff8) {
        const slice = buf.subarray(pos, Math.min(buf.length, pos + charCount));
        return { text: decodeByCodepage(slice, codepage), next: pos + slice.length };
    }
    if (pos >= buf.length)
        return { text: '', next: pos };
    const flags = buf[pos++];
    const isUtf16 = (flags & 0x01) !== 0;
    const hasExt = (flags & 0x04) !== 0;
    const hasRich = (flags & 0x08) !== 0;
    let richRuns = 0;
    let extBytes = 0;
    if (hasRich && pos + 2 <= buf.length) {
        richRuns = buf.readUInt16LE(pos);
        pos += 2;
    }
    if (hasExt && pos + 4 <= buf.length) {
        extBytes = buf.readUInt32LE(pos);
        pos += 4;
    }
    const byteLen = isUtf16 ? charCount * 2 : charCount;
    const slice = buf.subarray(pos, Math.min(buf.length, pos + byteLen));
    const text = isUtf16
        ? slice.toString('utf16le')
        : slice.toString('latin1');
    pos += slice.length + richRuns * 4 + extBytes;
    return { text, next: Math.min(buf.length, pos) };
}

/**
 * Разбор таблицы общих строк SST (0x00FC) с учётом записей CONTINUE (0x003C).
 * Спецификация MS-XLS: при переходе в новый CONTINUE внутри символьной части
 * первый байт CONTINUE — новый флаг сжатия (0 = Latin1, 1 = UTF-16LE).
 */
function parseSstRecords(records, startIdx) {
    const chunks = [records[startIdx].data];
    let idx = startIdx + 1;
    while (idx < records.length && records[idx].id === 0x003C) {
        chunks.push(records[idx].data);
        idx++;
    }
    if (!chunks[0] || chunks[0].length < 8)
        return { strings: [], nextIdx: idx - 1 };

    const uniqueCount = chunks[0].readUInt32LE(4);
    let ci = 0;
    let pos = 8;

    const ensureChunk = () => {
        while (ci < chunks.length && pos >= chunks[ci].length) {
            ci++;
            pos = 0;
        }
        return ci < chunks.length;
    };

    const readBytesRaw = (n) => {
        const out = Buffer.allocUnsafe(n);
        let written = 0;
        while (written < n && ensureChunk()) {
            const avail = chunks[ci].length - pos;
            const take = Math.min(n - written, avail);
            chunks[ci].copy(out, written, pos, pos + take);
            pos += take;
            written += take;
        }
        return written === n ? out : out.subarray(0, written);
    };

    const skipBytesRaw = (n) => {
        let left = n;
        while (left > 0 && ensureChunk()) {
            const avail = chunks[ci].length - pos;
            const take = Math.min(left, avail);
            pos += take;
            left -= take;
        }
    };

    const strings = [];
    const safeCount = Math.min(uniqueCount, 2_000_000);
    for (let s = 0; s < safeCount; s++) {
        if (!ensureChunk())
            break;
        const hdr = readBytesRaw(3);
        if (hdr.length < 3)
            break;
        const charCount = hdr.readUInt16LE(0);
        const flags = hdr[2];
        let isUtf16 = (flags & 0x01) !== 0;
        const hasExt = (flags & 0x04) !== 0;
        const hasRich = (flags & 0x08) !== 0;

        let richRuns = 0;
        let extBytes = 0;
        if (hasRich) {
            const b = readBytesRaw(2);
            if (b.length === 2) richRuns = b.readUInt16LE(0);
        }
        if (hasExt) {
            const b = readBytesRaw(4);
            if (b.length === 4) extBytes = b.readUInt32LE(0);
        }

        let text = '';
        let charsLeft = charCount;
        while (charsLeft > 0) {
            if (pos >= chunks[ci].length) {
                ci++;
                pos = 0;
                if (ci >= chunks.length)
                    break;
                // Первый байт новой CONTINUE-записи внутри текста — новый флаг кодировки
                const contFlags = chunks[ci][pos++];
                isUtf16 = (contFlags & 0x01) !== 0;
            }
            const step = isUtf16 ? 2 : 1;
            const availChars = Math.floor((chunks[ci].length - pos) / step);
            if (availChars <= 0) {
                pos = chunks[ci].length;
                continue;
            }
            const takeChars = Math.min(charsLeft, availChars);
            const slice = chunks[ci].subarray(pos, pos + takeChars * step);
            text += isUtf16 ? slice.toString('utf16le') : slice.toString('latin1');
            pos += takeChars * step;
            charsLeft -= takeChars;
        }

        if (richRuns > 0)
            skipBytesRaw(richRuns * 4);
        if (extBytes > 0)
            skipBytesRaw(extBytes);
        strings.push(text);
    }

    return { strings, nextIdx: idx - 1 };
}

function parseBiffWorkbook(stream, ext, { maxRows = 2000, maxCols = 52 } = {}) {
    const records = readBiffRecords(stream);
    if (!records.length)
        throw new Error('Поток Excel .xls пуст или повреждён');

    let isBiff8 = true;
    let codepage = 1251;
    let date1904 = false;
    let sst = [];
    const customFormats = new Map();
    const xfNumFmt = [];
    const boundSheets = [];

    // Считываем глобальный субпоток книги (Workbook Globals)
    let inGlobals = false;
    for (let i = 0; i < records.length; i++) {
        const rec = records[i];
        if (rec.id === 0x0809 && rec.data.length >= 4) {
            const ver = rec.data.readUInt16LE(0);
            const dt = rec.data.readUInt16LE(2);
            if (dt === 0x0005) {
                isBiff8 = ver >= 0x0600;
                inGlobals = true;
            }
            else if (inGlobals) {
                break;
            }
            else {
                // Одиночный лист без Workbook Globals (BIFF4/BIFF5)
                isBiff8 = ver >= 0x0600;
                boundSheets.push({ name: 'Лист1', offset: rec.offset, sheetType: 0 });
                break;
            }
            continue;
        }
        if (!inGlobals)
            continue;
        if (rec.id === 0x000A) // EOF globals
            break;
        if (rec.id === 0x002F) // FILEPASS
            throw new Error('Файл .xls защищён паролем (шифрование Excel не поддерживается)');
        if (rec.id === 0x0042 && rec.data.length >= 2) {
            codepage = rec.data.readUInt16LE(0);
        }
        else if (rec.id === 0x0022 && rec.data.length >= 2) {
            date1904 = rec.data.readUInt16LE(0) === 1;
        }
        else if (rec.id === 0x041E && rec.data.length >= 3) {
            const fmtId = rec.data.readUInt16LE(0);
            const { text } = readBiffString(rec.data, 2, isBiff8 ? 2 : 1, isBiff8, codepage);
            customFormats.set(fmtId, text);
        }
        else if (rec.id === 0x00E0 && rec.data.length >= 4) {
            xfNumFmt.push(rec.data.readUInt16LE(2));
        }
        else if (rec.id === 0x0085 && rec.data.length >= 7) {
            const lbPlyPos = rec.data.readUInt32LE(0);
            const sheetType = rec.data[5]; // 0 = worksheet
            const { text } = readBiffString(rec.data, 6, 1, isBiff8, codepage);
            if (sheetType === 0)
                boundSheets.push({ name: text || `Лист${boundSheets.length + 1}`, offset: lbPlyPos, sheetType });
        }
        else if (rec.id === 0x00FC) {
            const parsedSst = parseSstRecords(records, i);
            sst = parsedSst.strings;
            i = parsedSst.nextIdx;
        }
    }

    const offsetToRecIdx = new Map();
    records.forEach((r, idx) => offsetToRecIdx.set(r.offset, idx));

    const formatNumberOrDate = (num, xfIdx) => {
        const numFmtId = xfNumFmt[xfIdx] ?? 0;
        if (isDateNumberFormat(numFmtId, customFormats)) {
            const str = formatExcelDate(num, date1904, hasTimeComponent(numFmtId, customFormats));
            return typeof str === 'string' ? { v: str, t: 's' } : { v: num, t: 'n' };
        }
        return { v: num, t: 'n' };
    };

    const sheets = [];
    for (let sIdx = 0; sIdx < boundSheets.length; sIdx++) {
        const meta = boundSheets[sIdx];
        let startIdx = offsetToRecIdx.get(meta.offset);
        if (startIdx == null) {
            // Запасной поиск ближайшего BOF на/после offset
            startIdx = records.findIndex(r => r.offset >= meta.offset && r.id === 0x0809);
        }
        if (startIdx < 0 || startIdx >= records.length)
            continue;

        const cells = {};
        const rawMerges = [];
        const colWidthMap = new Map();
        let maxR = 0;
        let maxC = 0;
        let pendingFormulaCoord = null;
        let depth = 0;

        for (let i = startIdx; i < records.length; i++) {
            const rec = records[i];
            if (rec.id === 0x0809) {
                depth++;
                continue;
            }
            if (rec.id === 0x000A) {
                depth--;
                if (depth <= 0)
                    break;
                continue;
            }
            if (depth > 1) // Пропускаем вложенные диаграммы/объекты
                continue;

            const d = rec.data;

            if (rec.id === 0x0207 && pendingFormulaCoord) { // STRING (кешированный результат FORMULA)
                const { text } = readBiffString(d, 0, isBiff8 ? 2 : 1, isBiff8, codepage);
                if (text !== '')
                    cells[pendingFormulaCoord] = { v: text, t: 's' };
                pendingFormulaCoord = null;
                continue;
            }
            if (rec.id !== 0x04BC && rec.id !== 0x0221 && rec.id !== 0x0236) // SHRFMLA/ARRAY/TABLE могут стоять между FORMULA и STRING
                pendingFormulaCoord = null;

            if (rec.id === 0x00FD && d.length >= 10) { // LABELSST
                const r = d.readUInt16LE(0);
                const c = d.readUInt16LE(2);
                const sstIdx = d.readUInt32LE(6);
                if (r < maxRows && c < maxCols) {
                    const val = sst[sstIdx] ?? '';
                    if (val !== '') {
                        cells[`${r}:${c}`] = { v: val, t: 's' };
                        if (r > maxR) maxR = r;
                        if (c > maxC) maxC = c;
                    }
                }
            }
            else if ((rec.id === 0x0204 || rec.id === 0x00D6) && d.length >= 8) { // LABEL / RSTRING
                const r = d.readUInt16LE(0);
                const c = d.readUInt16LE(2);
                if (r < maxRows && c < maxCols) {
                    const { text } = readBiffString(d, 6, 2, isBiff8, codepage);
                    if (text !== '') {
                        cells[`${r}:${c}`] = { v: text, t: 's' };
                        if (r > maxR) maxR = r;
                        if (c > maxC) maxC = c;
                    }
                }
            }
            else if (rec.id === 0x0203 && d.length >= 14) { // NUMBER
                const r = d.readUInt16LE(0);
                const c = d.readUInt16LE(2);
                const xf = d.readUInt16LE(4);
                const num = d.readDoubleLE(6);
                if (r < maxRows && c < maxCols && Number.isFinite(num)) {
                    cells[`${r}:${c}`] = formatNumberOrDate(num, xf);
                    if (r > maxR) maxR = r;
                    if (c > maxC) maxC = c;
                }
            }
            else if (rec.id === 0x027E && d.length >= 10) { // RK
                const r = d.readUInt16LE(0);
                const c = d.readUInt16LE(2);
                const xf = d.readUInt16LE(4);
                const num = decodeRkNumber(d.readUInt32LE(6));
                if (r < maxRows && c < maxCols && Number.isFinite(num)) {
                    cells[`${r}:${c}`] = formatNumberOrDate(num, xf);
                    if (r > maxR) maxR = r;
                    if (c > maxC) maxC = c;
                }
            }
            else if (rec.id === 0x00BD && d.length >= 10) { // MULRK
                const r = d.readUInt16LE(0);
                const colFirst = d.readUInt16LE(2);
                const colLast = d.readUInt16LE(d.length - 2);
                const count = Math.min(colLast - colFirst + 1, Math.floor((d.length - 6) / 6));
                if (r < maxRows) {
                    for (let k = 0; k < count; k++) {
                        const c = colFirst + k;
                        if (c >= maxCols)
                            break;
                        const xf = d.readUInt16LE(4 + k * 6);
                        const num = decodeRkNumber(d.readUInt32LE(6 + k * 6));
                        if (Number.isFinite(num)) {
                            cells[`${r}:${c}`] = formatNumberOrDate(num, xf);
                            if (r > maxR) maxR = r;
                            if (c > maxC) maxC = c;
                        }
                    }
                }
            }
            else if (rec.id === 0x0205 && d.length >= 8) { // BOOLERR
                const r = d.readUInt16LE(0);
                const c = d.readUInt16LE(2);
                const val = d[6];
                const isErr = d[7];
                if (!isErr && r < maxRows && c < maxCols) {
                    cells[`${r}:${c}`] = { v: Boolean(val), t: 'b' };
                    if (r > maxR) maxR = r;
                    if (c > maxC) maxC = c;
                }
            }
            else if ((rec.id === 0x0006 || rec.id === 0x0406 || rec.id === 0x0206) && d.length >= 14) { // FORMULA
                const r = d.readUInt16LE(0);
                const c = d.readUInt16LE(2);
                const xf = d.readUInt16LE(4);
                if (r < maxRows && c < maxCols) {
                    const marker = d.readUInt16LE(12);
                    if (marker === 0xFFFF) {
                        const kind = d[6];
                        if (kind === 0) {
                            pendingFormulaCoord = `${r}:${c}`;
                            if (r > maxR) maxR = r;
                            if (c > maxC) maxC = c;
                        }
                        else if (kind === 1) {
                            cells[`${r}:${c}`] = { v: Boolean(d[8]), t: 'b' };
                            if (r > maxR) maxR = r;
                            if (c > maxC) maxC = c;
                        }
                        // kind === 2 (error) или 3 (пустая строка) — пропускаем
                    }
                    else {
                        const num = d.readDoubleLE(6);
                        if (Number.isFinite(num)) {
                            cells[`${r}:${c}`] = formatNumberOrDate(num, xf);
                            if (r > maxR) maxR = r;
                            if (c > maxC) maxC = c;
                        }
                    }
                }
            }
            else if (rec.id === 0x00E5 && d.length >= 2) { // MERGEDCELLS
                const cnt = d.readUInt16LE(0);
                for (let k = 0; k < cnt && 2 + (k + 1) * 8 <= d.length; k++) {
                    const off = 2 + k * 8;
                    const r1 = d.readUInt16LE(off);
                    const r2 = d.readUInt16LE(off + 2);
                    const c1 = d.readUInt16LE(off + 4);
                    const c2 = d.readUInt16LE(off + 6);
                    if (r1 < maxRows && c1 < maxCols) {
                        rawMerges.push({
                            s: { r: r1, c: c1 },
                            e: { r: Math.min(maxRows - 1, r2), c: Math.min(maxCols - 1, c2) },
                        });
                    }
                }
            }
            else if (rec.id === 0x007D && d.length >= 6) { // COLINFO
                const colFirst = d.readUInt16LE(0);
                const colLast = Math.min(maxCols - 1, d.readUInt16LE(2));
                const coldx = d.readUInt16LE(4);
                const px = Math.max(50, Math.min(500, Math.round((coldx / 256) * 7.5) || 110));
                for (let c = colFirst; c <= colLast; c++)
                    colWidthMap.set(c, px);
            }
        }

        const boundR = Math.min(maxRows - 1, Math.max(29, maxR + 8));
        const boundC = Math.min(maxCols - 1, Math.max(11, maxC + 4));
        const colWidths = [];
        for (let c = 0; c <= boundC; c++)
            colWidths.push(colWidthMap.get(c) || 110);

        sheets.push({
            name: meta.name || `Лист${sheets.length + 1}`,
            rowCount: boundR + 1,
            colCount: boundC + 1,
            colWidths,
            merges: rawMerges,
            cells,
        });
    }

    if (!sheets.length) {
        sheets.push({
            name: 'Лист1',
            rowCount: 30,
            colCount: 12,
            colWidths: Array(12).fill(110),
            merges: [],
            cells: {},
        });
    }

    return { kind: 'spreadsheet', ext, readOnly: true, sheets };
}

/** Прочитать двоичный OLE2 `.xls` (BIFF8 / BIFF5). */
export function parseOle2Xls(buf, ext = 'xls', opts = {}) {
    const streams = readOle2Streams(buf);
    const wb = streams.get('workbook') || streams.get('book');
    if (!wb) {
        const e = String(ext || 'xls').replace(/^\./, '').toLowerCase();
        throw new Error(`Файл .${e} имеет двоичный формат OLE и не является книгой Excel (поток Workbook/Book не найден)`);
    }
    return parseBiffWorkbook(wb, ext, opts);
}

// ============================================================================
// 3. HTML-ТАБЛИЦЫ И SPREADSHEETML XML ПОД РАСШИРЕНИЕМ `.xls`
// ============================================================================

function parseCellTextValue(rawText) {
    const text = String(rawText ?? '').replace(/\u00A0/g, ' ').replace(/\s+/g, ' ').trim();
    if (!text)
        return null;
    if (/^-?\d+(\.\d+)?$/.test(text) && !/^0\d+/.test(text)) {
        const n = Number(text);
        if (Number.isFinite(n))
            return { v: n, t: 'n' };
    }
    return { v: text, t: 's' };
}

/** Определить, является ли не-ZIP/не-OLE буфер HTML-таблицей или SpreadsheetML XML. */
export function detectMarkupSpreadsheet(buf) {
    if (!Buffer.isBuffer(buf) || !buf.length)
        return null;
    const text = decodeTextBuffer(buf);
    const head = text.slice(0, 4096).replace(/^\uFEFF/, '').trimStart();
    if (/^<\?xml[\s\S]*?<Workbook[\s>]/i.test(head) || /^<Workbook[\s>]/i.test(head) || /schemas-microsoft-com:office:spreadsheet/i.test(head))
        return { format: 'spreadsheetml', text };
    if (/^(?:<!DOCTYPE\s+html|<html[\s>]|<head[\s>]|<meta[\s>]|<style[\s>]|<table[\s>]|<!--)/i.test(head) && /<tr[\s>]/i.test(text))
        return { format: 'html', text };
    return null;
}

function getLocalTagName(el) {
    return String(el?.localName || el?.tagName || '').replace(/^.*:/, '').toLowerCase();
}

function getXmlAttr(el, name) {
    if (!el?.attributes)
        return '';
    const low = name.toLowerCase();
    for (const a of Array.from(el.attributes)) {
        const an = String(a.name || '').toLowerCase();
        if (an === low || an.endsWith(':' + low))
            return String(a.value ?? '');
    }
    return '';
}

export function parseHtmlSpreadsheet(htmlText, ext = 'xls', { maxRows = 2000, maxCols = 52 } = {}) {
    const dom = new DOMParser().parseFromString(String(htmlText || ''), 'text/html');
    const allTables = Array.from(dom.querySelectorAll('table'));
    // Берём верхнеуровневые таблицы (без вложенных внутрь других td)
    const tables = allTables.filter(tbl => !tbl.parentElement?.closest?.('table'));
    const sheets = [];

    for (let tIdx = 0; tIdx < tables.length; tIdx++) {
        const tbl = tables[tIdx];
        const rows = Array.from(tbl.querySelectorAll('tr')).filter(tr => tr.closest('table') === tbl);
        if (!rows.length)
            continue;

        const cells = {};
        const merges = [];
        const occupied = new Set();
        let maxR = 0;
        let maxC = 0;

        for (let r = 0; r < rows.length && r < maxRows; r++) {
            const tdList = Array.from(rows[r].children).filter(el => {
                const tag = getLocalTagName(el);
                return tag === 'td' || tag === 'th';
            });
            let c = 0;
            for (const td of tdList) {
                while (occupied.has(`${r}:${c}`))
                    c++;
                if (c >= maxCols)
                    break;
                const rowSpan = Math.max(1, Number(td.getAttribute?.('rowspan')) || 1);
                const colSpan = Math.max(1, Number(td.getAttribute?.('colspan')) || 1);
                const parsed = parseCellTextValue(td.textContent || '');
                if (parsed) {
                    cells[`${r}:${c}`] = parsed;
                    if (r > maxR) maxR = r;
                    if (c > maxC) maxC = c;
                }
                if (rowSpan > 1 || colSpan > 1) {
                    const eR = Math.min(maxRows - 1, r + rowSpan - 1);
                    const eC = Math.min(maxCols - 1, c + colSpan - 1);
                    merges.push({ s: { r, c }, e: { r: eR, c: eC } });
                    for (let rr = r; rr <= eR; rr++) {
                        for (let cc = c; cc <= eC; cc++)
                            occupied.add(`${rr}:${cc}`);
                    }
                    if (eR > maxR) maxR = eR;
                    if (eC > maxC) maxC = eC;
                }
                else {
                    occupied.add(`${r}:${c}`);
                }
                c += colSpan;
            }
        }

        const boundR = Math.min(maxRows - 1, Math.max(29, maxR + 8));
        const boundC = Math.min(maxCols - 1, Math.max(11, maxC + 4));
        sheets.push({
            name: tables.length === 1 ? 'Лист1' : `Лист${sheets.length + 1}`,
            rowCount: boundR + 1,
            colCount: boundC + 1,
            colWidths: Array(boundC + 1).fill(110),
            merges,
            cells,
        });
    }

    if (!sheets.length) {
        sheets.push({
            name: 'Лист1',
            rowCount: 30,
            colCount: 12,
            colWidths: Array(12).fill(110),
            merges: [],
            cells: {},
        });
    }
    return { kind: 'spreadsheet', ext, readOnly: ext === 'xls', sheets };
}

function findXmlElements(node, localName, out = []) {
    const children = node?.childNodes;
    if (!children)
        return out;
    for (let i = 0; i < children.length; i++) {
        const ch = children[i];
        if (ch?.nodeType !== 1)
            continue;
        if (getLocalTagName(ch) === localName)
            out.push(ch);
        findXmlElements(ch, localName, out);
    }
    return out;
}

function directXmlChildren(node, localName) {
    const out = [];
    const children = node?.childNodes;
    if (!children)
        return out;
    for (let i = 0; i < children.length; i++) {
        const ch = children[i];
        if (ch?.nodeType === 1 && getLocalTagName(ch) === localName)
            out.push(ch);
    }
    return out;
}

export function parseSpreadsheetMl(xmlText, ext = 'xls', { maxRows = 2000, maxCols = 52 } = {}) {
    const dom = new DOMParser().parseFromString(String(xmlText || ''), 'text/xml');
    const wsEls = findXmlElements(dom, 'worksheet');
    const sheets = [];

    for (let wIdx = 0; wIdx < wsEls.length; wIdx++) {
        const ws = wsEls[wIdx];
        const name = getXmlAttr(ws, 'Name') || `Лист${wIdx + 1}`;
        const rowEls = findXmlElements(ws, 'row');

        const cells = {};
        const merges = [];
        let maxR = 0;
        let maxC = 0;
        let curR = 0;

        for (const rowEl of rowEls) {
            const rIdxAttr = Number(getXmlAttr(rowEl, 'Index'));
            const r = rIdxAttr > 0 ? rIdxAttr - 1 : curR;
            curR = r + 1;
            if (r >= maxRows)
                break;

            let curC = 0;
            for (const cellEl of directXmlChildren(rowEl, 'cell')) {
                const cIdxAttr = Number(getXmlAttr(cellEl, 'Index'));
                const c = cIdxAttr > 0 ? cIdxAttr - 1 : curC;
                const mergeAcross = Math.max(0, Number(getXmlAttr(cellEl, 'MergeAcross')) || 0);
                const mergeDown = Math.max(0, Number(getXmlAttr(cellEl, 'MergeDown')) || 0);
                curC = c + 1 + mergeAcross;
                if (c >= maxCols)
                    continue;

                const dataEl = directXmlChildren(cellEl, 'data')[0] || null;
                const dataType = getXmlAttr(dataEl, 'Type').toLowerCase();
                const rawText = dataEl ? String(dataEl.textContent ?? '') : '';

                if (rawText !== '') {
                    if (dataType === 'number') {
                        const n = Number(rawText.trim());
                        cells[`${r}:${c}`] = Number.isFinite(n) ? { v: n, t: 'n' } : { v: rawText, t: 's' };
                    }
                    else if (dataType === 'boolean') {
                        cells[`${r}:${c}`] = { v: rawText.trim() === '1' || rawText.trim().toLowerCase() === 'true', t: 'b' };
                    }
                    else if (dataType === 'datetime') {
                        const m = rawText.trim().match(/^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?/);
                        const fmt = m
                            ? (m[4] && (m[4] !== '00' || m[5] !== '00') ? `${m[3]}.${m[2]}.${m[1]} ${m[4]}:${m[5]}` : `${m[3]}.${m[2]}.${m[1]}`)
                            : rawText.trim();
                        cells[`${r}:${c}`] = { v: fmt, t: 's' };
                    }
                    else {
                        cells[`${r}:${c}`] = { v: rawText, t: 's' };
                    }
                    if (r > maxR) maxR = r;
                    if (c > maxC) maxC = c;
                }

                if (mergeAcross > 0 || mergeDown > 0) {
                    const eR = Math.min(maxRows - 1, r + mergeDown);
                    const eC = Math.min(maxCols - 1, c + mergeAcross);
                    merges.push({ s: { r, c }, e: { r: eR, c: eC } });
                    if (eR > maxR) maxR = eR;
                    if (eC > maxC) maxC = eC;
                }
            }
        }

        const boundR = Math.min(maxRows - 1, Math.max(29, maxR + 8));
        const boundC = Math.min(maxCols - 1, Math.max(11, maxC + 4));
        sheets.push({
            name,
            rowCount: boundR + 1,
            colCount: boundC + 1,
            colWidths: Array(boundC + 1).fill(110),
            merges,
            cells,
        });
    }

    if (!sheets.length) {
        sheets.push({
            name: 'Лист1',
            rowCount: 30,
            colCount: 12,
            colWidths: Array(12).fill(110),
            merges: [],
            cells: {},
        });
    }
    return { kind: 'spreadsheet', ext, readOnly: ext === 'xls', sheets };
}
