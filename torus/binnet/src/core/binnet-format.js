// Единый бинарный формат модели .binnet (v2):
// [0..3]   Magic "BINN" (0x4E4E4942 LE)
// [4..7]   Version u32 = 2
// [8..11]  Header byte length H (кратно 16)
// [12..15] Flags u32 = 0
// [16..16+H) UTF-8 JSON заголовок (дополнен пробелами до кратности 16):
//   {
//     "arch": { vocabSize, embSize, layersCount, ffnMult, expansionFactor, ... },
//     "tokenizer": { ... },
//     "tensors": [ { name, dtype: "u32"|"i32", length, offset, byteLength } ]
//   }
// [16+H..) Выровненный по 16 байт плоский бинарный блоб тензоров.

const MAGIC = 0x4E4E4942; // 'B','I','N','N' в little-endian
const VERSION = 2;
const align16 = (n) => Math.ceil(n / 16) * 16;

export function encodeBinnet({ arch, tokenizer, tensors }) {
    const entries = [];
    let dataOffset = 0;
    for (const t of tensors) {
        const byteLength = t.data.byteLength;
        entries.push({
            name: t.name,
            dtype: t.data instanceof Int32Array ? 'i32' : 'u32',
            length: t.data.length,
            offset: dataOffset,
            byteLength,
        });
        dataOffset += align16(byteLength);
    }

    const headerObj = { arch, tokenizer, tensors: entries };
    const enc = new TextEncoder();
    const rawJson = enc.encode(JSON.stringify(headerObj));
    const headerLen = align16(rawJson.length);
    const totalBytes = 16 + headerLen + dataOffset;

    const buf = new Uint8Array(totalBytes);
    const dv = new DataView(buf.buffer);
    dv.setUint32(0, MAGIC, true);
    dv.setUint32(4, VERSION, true);
    dv.setUint32(8, headerLen, true);
    dv.setUint32(12, 0, true);

    buf.set(rawJson, 16);
    for (let i = 16 + rawJson.length; i < 16 + headerLen; i++) buf[i] = 0x20; // пробелы

    const blobBase = 16 + headerLen;
    for (let i = 0; i < tensors.length; i++) {
        const srcBytes = new Uint8Array(tensors[i].data.buffer, tensors[i].data.byteOffset, tensors[i].data.byteLength);
        buf.set(srcBytes, blobBase + entries[i].offset);
    }
    return buf;
}

export function decodeBinnet(arrayBufferOrUint8) {
    const u8 = arrayBufferOrUint8 instanceof Uint8Array
        ? arrayBufferOrUint8
        : new Uint8Array(arrayBufferOrUint8);
    if (u8.byteLength < 16) throw new Error('Неверный файл .binnet: слишком короткий');

    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    const magic = dv.getUint32(0, true);
    if (magic !== MAGIC) throw new Error('Неверный формат .binnet: отсутствует заголовок BINN');
    const version = dv.getUint32(4, true);
    if (version !== VERSION) throw new Error(`Неподдерживаемая версия .binnet: ${version}`);
    const headerLen = dv.getUint32(8, true);

    const headerJson = new TextDecoder().decode(u8.subarray(16, 16 + headerLen)).trim();
    const header = JSON.parse(headerJson);
    const blobBase = u8.byteOffset + 16 + headerLen;

    const tensors = new Map();
    for (const meta of header.tensors) {
        const rawSlice = u8.buffer.slice(blobBase + meta.offset, blobBase + meta.offset + meta.byteLength);
        const typed = meta.dtype === 'i32' ? new Int32Array(rawSlice) : new Uint32Array(rawSlice);
        tensors.set(meta.name, typed);
    }
    return { arch: header.arch, tokenizer: header.tokenizer, tensors };
}
