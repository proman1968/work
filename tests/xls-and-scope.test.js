import '../sources/reactor.js';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
    parseSpreadsheet,
    spreadsheetToRows,
    spreadsheetToText,
    rowsToSpreadsheetBuffer,
    extractOfficeOrPdfTextAsync,
    officeLoadFile,
    officeSaveFile,
} from '../sources/modules/office/index.js';
import {
    inferInitialGroups,
    collectActiveGroups,
    filterLazyTools,
    createToolsEnableTool,
} from '../sources/modules/agent/tools/tool-groups.js';
import { createEnv } from '../sources/modules/agent/index.js';
import { $file } from '../sources/server/file.js';

// ============================================================================
// Хелперы сборки минимальных валидных OLE2 + BIFF8/BIFF5 файлов для тестов
// ============================================================================

function biffRec(id, payload = Buffer.alloc(0)) {
    const hdr = Buffer.alloc(4);
    hdr.writeUInt16LE(id, 0);
    hdr.writeUInt16LE(payload.length, 2);
    return Buffer.concat([hdr, payload]);
}

function u16(v) { const b = Buffer.alloc(2); b.writeUInt16LE(v, 0); return b; }
function u32(v) { const b = Buffer.alloc(4); b.writeUInt32LE(v >>> 0, 0); return b; }
function f64(v) { const b = Buffer.alloc(8); b.writeDoubleLE(v, 0); return b; }

function biff8Str(text, lenBytes = 2, forceUtf16 = false) {
    const needUtf16 = forceUtf16 || /[^\x00-\xFF]/.test(text);
    const body = needUtf16 ? Buffer.from(text, 'utf16le') : Buffer.from(text, 'latin1');
    const lenBuf = lenBytes === 1 ? Buffer.from([text.length]) : u16(text.length);
    return Buffer.concat([lenBuf, Buffer.from([needUtf16 ? 1 : 0]), body]);
}

/** Собрать минимальный валидный OLE2 (CFB) контейнер с одним потоком `Workbook` (или `Book`). */
function buildOle2Container(streamName, streamData) {
    const SEC = 512;
    // Добиваем поток до минимум 4096 байт (чтобы шёл через обычный FAT, без miniStream)
    const minLen = Math.max(4096, Math.ceil(streamData.length / SEC) * SEC);
    const padded = Buffer.alloc(minLen);
    streamData.copy(padded);
    const dataSectors = minLen / SEC;
    // Сектора: 0 = Directory, 1..dataSectors = streamData, dataSectors+1 = FAT
    const fatSec = dataSectors + 1;
    const totalSectors = fatSec + 1;

    const hdr = Buffer.alloc(SEC, 0);
    Buffer.from([0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1]).copy(hdr, 0);
    hdr.writeUInt16LE(0x003E, 24);
    hdr.writeUInt16LE(0x0003, 26);
    hdr.writeUInt16LE(0xFFFE, 28);
    hdr.writeUInt16LE(9, 30);          // sectorShift = 9 (512 Б)
    hdr.writeUInt16LE(6, 32);          // miniSectorShift = 6 (64 Б)
    hdr.writeUInt32LE(1, 44);          // numFatSectors = 1
    hdr.writeUInt32LE(0, 48);          // dirFirstSector = 0
    hdr.writeUInt32LE(4096, 56);       // miniStreamCutoff = 4096
    hdr.writeUInt32LE(0xFFFFFFFE, 60); // miniFatFirstSector = ENDOFCHAIN
    hdr.writeUInt32LE(0, 64);          // numMiniFatSectors = 0
    hdr.writeUInt32LE(0xFFFFFFFE, 68); // difatFirstSector = ENDOFCHAIN
    hdr.writeUInt32LE(0, 72);          // numDifatSectors = 0
    for (let i = 0; i < 109; i++)
        hdr.writeUInt32LE(0xFFFFFFFF, 76 + i * 4);
    hdr.writeUInt32LE(fatSec, 76);

    const dir = Buffer.alloc(SEC, 0);
    const writeDirEntry = (idx, name, type, startSec, size) => {
        const off = idx * 128;
        const nameBuf = Buffer.from(name + '\0', 'utf16le');
        nameBuf.copy(dir, off);
        dir.writeUInt16LE(nameBuf.length, off + 64);
        dir[off + 66] = type;
        dir[off + 67] = 1; // black
        dir.writeUInt32LE(0xFFFFFFFF, off + 68);
        dir.writeUInt32LE(0xFFFFFFFF, off + 72);
        dir.writeUInt32LE(idx === 0 ? 1 : 0xFFFFFFFF, off + 76);
        dir.writeUInt32LE(startSec >>> 0, off + 116);
        dir.writeUInt32LE(size >>> 0, off + 120);
    };
    writeDirEntry(0, 'Root Entry', 5, 0xFFFFFFFE, 0);
    writeDirEntry(1, streamName, 2, 1, streamData.length);

    const fat = Buffer.alloc(SEC, 0xFF);
    fat.writeUInt32LE(0xFFFFFFFE, 0); // dir sector
    for (let s = 1; s <= dataSectors; s++)
        fat.writeUInt32LE(s < dataSectors ? s + 1 : 0xFFFFFFFE, s * 4);
    fat.writeUInt32LE(0xFFFFFFFD, fatSec * 4); // FATSECT

    const out = Buffer.concat([hdr, dir, padded, fat]);
    assert.equal(out.length, (totalSectors + 1) * SEC);
    return out;
}

/** Собрать BIFF8 Workbook с двумя листами, SST+CONTINUE, RK/MULRK, NUMBER, датой, FORMULA+STRING и MERGEDCELLS. */
function buildSampleBiff8Xls({ encrypted = false } = {}) {
    const bofGlobals = biffRec(0x0809, Buffer.concat([u16(0x0600), u16(0x0005), Buffer.alloc(12)]));
    const codepage = biffRec(0x0042, u16(1200));
    const dateMode = biffRec(0x0022, u16(0)); // 1900
    // XF #0 = общий (numFmt 0), XF #1 = дата (numFmt 14 = dd.mm.yyyy)
    const xf0 = biffRec(0x00E0, Buffer.concat([u16(0), u16(0), Buffer.alloc(16)]));
    const xf1 = biffRec(0x00E0, Buffer.concat([u16(0), u16(14), Buffer.alloc(16)]));

    // SST разбита на SST + CONTINUE прямо посередине кириллической строки со сменой сжатия
    // Строка 0: "Дом" (UTF-16LE), строка 1: "Месяц", строка 2: "Сальдо", строка 3: "ул. Ленина 10" (разрезана по CONTINUE!)
    const s0 = biff8Str('Дом', 2, true);
    const s1 = biff8Str('Месяц', 2, true);
    const s2 = biff8Str('Сальдо', 2, true);
    const s3Part1 = Buffer.concat([u16(13), Buffer.from([1]), Buffer.from('ул. Ленина ', 'utf16le')]); // 11 символов UTF-16LE
    const s3Part2 = Buffer.concat([Buffer.from([0]), Buffer.from('10', 'latin1')]); // 2 символа Latin1 в CONTINUE!
    const sstMain = biffRec(0x00FC, Buffer.concat([u32(4), u32(4), s0, s1, s2, s3Part1]));
    const sstCont = biffRec(0x003C, s3Part2);

    const makeSheet1 = () => {
        const bof = biffRec(0x0809, Buffer.concat([u16(0x0600), u16(0x0010), Buffer.alloc(12)]));
        const labelSst = (r, c, idx) => biffRec(0x00FD, Buffer.concat([u16(r), u16(c), u16(0), u32(idx)]));
        const numberRec = (r, c, xf, val) => biffRec(0x0203, Buffer.concat([u16(r), u16(c), u16(xf), f64(val)]));
        // RK: int 150000 / 100 = 1500.00 -> (150000 << 2) | 3
        const rkIntDiv100 = ((150000 << 2) | 3) >>> 0;
        const rkRec = biffRec(0x027E, Buffer.concat([u16(1), u16(2), u16(0), u32(rkIntDiv100)]));
        // MULRK на строке 2, колонки 2..3: 100 и 250.50
        const mulrk = biffRec(0x00BD, Buffer.concat([
            u16(2), u16(2),
            u16(0), u32(((100 << 2) | 2) >>> 0),
            u16(0), u32(((25050 << 2) | 3) >>> 0),
            u16(3),
        ]));
        // Дата Excel 46023 = 01.01.2026 (serial в системе 1900)
        const dateCell = numberRec(1, 1, 1, 46023);
        // FORMULA (2, 1) с кешированной строкой через STRING 0x0207
        const formulaStr = biffRec(0x0006, Buffer.concat([
            u16(2), u16(1), u16(0),
            Buffer.from([0, 0, 0, 0, 0, 0, 0xFF, 0xFF]), // type=0 (string), marker=0xFFFF
            u16(0), u32(0), u16(0),
        ]));
        const cachedStr = biffRec(0x0207, biff8Str('Февраль 2026', 2, true));
        // MERGEDCELLS: объединение 0:0..0:0 (для проверки парсера: 3:0..3:2)
        const merged = biffRec(0x00E5, Buffer.concat([u16(1), u16(3), u16(3), u16(0), u16(2)]));
        const eof = biffRec(0x000A);
        return Buffer.concat([
            bof,
            labelSst(0, 0, 0), labelSst(0, 1, 1), labelSst(0, 2, 2),
            labelSst(1, 0, 3), dateCell, rkRec,
            labelSst(2, 0, 3), formulaStr, cachedStr, mulrk,
            merged,
            eof,
        ]);
    };

    const makeSheet2 = () => {
        const bof = biffRec(0x0809, Buffer.concat([u16(0x0600), u16(0x0010), Buffer.alloc(12)]));
        const lbl = biffRec(0x0204, Buffer.concat([u16(0), u16(0), u16(0), biff8Str('Итого по счёту 1012', 2, true)]));
        const num = biffRec(0x0203, Buffer.concat([u16(0), u16(1), u16(0), f64(1850.5)]));
        const eof = biffRec(0x000A);
        return Buffer.concat([bof, lbl, num, eof]);
    };

    const sh1 = makeSheet1();
    const sh2 = makeSheet2();

    const filepass = encrypted ? biffRec(0x002F, Buffer.alloc(6)) : Buffer.alloc(0);
    const bs1Name = biff8Str('ОСВ 1012', 1, true);
    const bs2Name = biff8Str('Итоги', 1, true);
    const bs1Size = 4 + 6 + bs1Name.length;
    const bs2Size = 4 + 6 + bs2Name.length;

    const prefixGlobals = Buffer.concat([bofGlobals, filepass, codepage, dateMode, xf0, xf1]);
    const suffixGlobals = Buffer.concat([sstMain, sstCont, biffRec(0x000A)]);
    const sh1Offset = prefixGlobals.length + bs1Size + bs2Size + suffixGlobals.length;
    const sh2Offset = sh1Offset + sh1.length;

    const bs1 = biffRec(0x0085, Buffer.concat([u32(sh1Offset), Buffer.from([0, 0]), bs1Name]));
    const bs2 = biffRec(0x0085, Buffer.concat([u32(sh2Offset), Buffer.from([0, 0]), bs2Name]));

    const workbookStream = Buffer.concat([prefixGlobals, bs1, bs2, suffixGlobals, sh1, sh2]);
    return buildOle2Container('Workbook', workbookStream);
}

/** Минимальный BIFF5 с кириллицей CP1251 (`CODEPAGE = 1251`, `LABEL 0x0204`). */
function buildSampleBiff5Cp1251Xls() {
    // "Дом №5" в CP1251: Д=0xC4, о=0xEE, м=0xEC, ' '=0x20, №=0xB9, 5=0x35
    const cp1251Dom = Buffer.from([0xC4, 0xEE, 0xEC, 0x20, 0xB9, 0x35]);
    const bofGlobals = biffRec(0x0809, Buffer.concat([u16(0x0500), u16(0x0005), Buffer.alloc(4)]));
    const codepage = biffRec(0x0042, u16(1251));
    const sh1 = Buffer.concat([
        biffRec(0x0809, Buffer.concat([u16(0x0500), u16(0x0010), Buffer.alloc(4)])),
        biffRec(0x0204, Buffer.concat([u16(0), u16(0), u16(0), u16(cp1251Dom.length), cp1251Dom])),
        biffRec(0x0203, Buffer.concat([u16(0), u16(1), u16(0), f64(42.5)])),
        biffRec(0x000A),
    ]);
    const bsName = Buffer.concat([Buffer.from([5]), Buffer.from([0xCB, 0xE8, 0xF1, 0xF2, 0x31])]); // "Лист1" в CP1251
    const bsSize = 4 + 6 + bsName.length;
    const eofG = biffRec(0x000A);
    const sh1Offset = bofGlobals.length + codepage.length + bsSize + eofG.length;
    const bs1 = biffRec(0x0085, Buffer.concat([u32(sh1Offset), Buffer.from([0, 0]), bsName]));
    return buildOle2Container('Book', Buffer.concat([bofGlobals, codepage, bs1, eofG, sh1]));
}

describe('1. Нативный чистый JS-парсер .xls (BIFF8, BIFF5, HTML, SpreadsheetML) и лимиты', () => {
    it('читает двоичный OLE2/BIFF8 .xls: SST+CONTINUE, кириллица, RK/MULRK, даты, FORMULA+STRING, MERGEDCELLS и 2 листа', async () => {
        const buf = buildSampleBiff8Xls();
        const parsed = parseSpreadsheet(buf, 'xls');
        assert.equal(parsed.readOnly, true);
        assert.equal(parsed.sheets.length, 2);
        assert.equal(parsed.sheets[0].name, 'ОСВ 1012');
        assert.equal(parsed.sheets[1].name, 'Итоги');
        assert.equal(parsed.sheets[0].cells['0:0'].v, 'Дом');
        assert.equal(parsed.sheets[0].cells['1:0'].v, 'ул. Ленина 10', 'строка, разрезанная CONTINUE со сменой кодировки');
        assert.equal(parsed.sheets[0].cells['1:1'].v, '01.01.2026', 'Excel serial date отформатирована по XF numFmt=14');
        assert.equal(parsed.sheets[0].cells['1:2'].v, 1500, 'RK int/100');
        assert.equal(parsed.sheets[0].cells['2:1'].v, 'Февраль 2026', 'FORMULA с кешированной строкой STRING');
        assert.equal(parsed.sheets[0].cells['2:2'].v, 100, 'MULRK[0]');
        assert.equal(parsed.sheets[0].cells['2:3'].v, 250.5, 'MULRK[1]');
        assert.equal(parsed.sheets[0].merges.length, 1);
        assert.deepEqual(parsed.sheets[0].merges[0], { s: { r: 3, c: 0 }, e: { r: 3, c: 2 } });

        const rowsRes = spreadsheetToRows(buf, 'xls');
        assert.equal(rowsRes.sheet, 'ОСВ 1012');
        assert.deepEqual(rowsRes.sheets, ['ОСВ 1012', 'Итоги']);
        assert.equal(rowsRes.rows[0]['Дом'], 'ул. Ленина 10');
        assert.equal(rowsRes.rows[0]['Месяц'], '01.01.2026');
        assert.equal(rowsRes.rows[0]['Сальдо'], '1500');

        const textAsync = await extractOfficeOrPdfTextAsync(buf, 'xls');
        assert.ok(textAsync.includes('ОСВ 1012') && textAsync.includes('ул. Ленина 10') && textAsync.includes('Итого по счёту 1012'));
        const textViaFile = await $file.extractText(buf, 'xls');
        assert.ok(textViaFile.includes('ул. Ленина 10') && textViaFile.includes('1850.5'));
    });

    it('читает BIFF5 .xls с кириллицей CP1251 (поток Book)', () => {
        const buf = buildSampleBiff5Cp1251Xls();
        const parsed = parseSpreadsheet(buf, 'xls');
        assert.equal(parsed.sheets[0].name, 'Лист1');
        assert.equal(parsed.sheets[0].cells['0:0'].v, 'Дом №5');
        assert.equal(parsed.sheets[0].cells['0:1'].v, 42.5);
    });

    it('явно отказывает на зашифрованном .xls (FILEPASS) и не затирает ошибку в $file.extractText', async () => {
        const buf = buildSampleBiff8Xls({ encrypted: true });
        assert.throws(() => parseSpreadsheet(buf, 'xls'), /защищён паролем/);
        await assert.rejects(() => $file.extractText(buf, 'xls'), /защищён паролем/);
    });

    it('читает HTML-выгрузки и SpreadsheetML XML с расширением .xls (включая CP1251, rowspan/colspan и $file.extractText)', async () => {
        // HTML .xls в UTF-8 с colspan
        const htmlBuf = Buffer.from(
            '<!DOCTYPE html><html><body><table>'
            + '<tr><th>Дом</th><th>Январь</th><th>Февраль</th></tr>'
            + '<tr><td>ул. Мира 1</td><td>1200</td><td>1450.5</td></tr>'
            + '<tr><td colspan="2">Итого</td><td>2650.5</td></tr>'
            + '</table></body></html>',
            'utf-8',
        );
        const htmlRows = spreadsheetToRows(htmlBuf, 'xls');
        assert.equal(htmlRows.rows[0]['Дом'], 'ул. Мира 1');
        assert.equal(htmlRows.rows[0]['Февраль'], '1450.5');
        const htmlText = await $file.extractText(htmlBuf, 'xls');
        assert.ok(htmlText.includes('Дом,Январь,Февраль') && htmlText.includes('ул. Мира 1,1200,1450.5'));

        // SpreadsheetML 2003 XML .xls
        const xmlBuf = Buffer.from(
            '<?xml version="1.0" encoding="utf-8"?>'
            + '<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">'
            + '<Worksheet ss:Name="ОСВ"><Table>'
            + '<Row><Cell><Data ss:Type="String">Дом</Data></Cell><Cell ss:Index="3"><Data ss:Type="String">Сумма</Data></Cell></Row>'
            + '<Row><Cell><Data ss:Type="String">Дом 7</Data></Cell><Cell ss:Index="3"><Data ss:Type="Number">9876.5</Data></Cell></Row>'
            + '</Table></Worksheet></Workbook>',
            'utf-8',
        );
        const xmlParsed = parseSpreadsheet(xmlBuf, 'xls');
        assert.equal(xmlParsed.sheets[0].name, 'ОСВ');
        assert.equal(xmlParsed.sheets[0].cells['1:0'].v, 'Дом 7');
        assert.equal(xmlParsed.sheets[0].cells['1:2'].v, 9876.5);
        const xmlText = await $file.extractText(xmlBuf, 'xls');
        assert.ok(!xmlText.includes('<Workbook') && xmlText.includes('Дом 7') && xmlText.includes('9876.5'));
    });

    it('officeLoadFile помечает .xls как readOnly, а officeSaveFile запрещает перезапись .xls', async () => {
        const buf = buildSampleBiff8Xls();
        const fakeItem = { id: 'ОСВ.xls', ext: 'xls', load: async () => buf, parent: { save_file: async () => { throw new Error('не должен вызываться'); } } };
        const loaded = await officeLoadFile(fakeItem);
        assert.equal(loaded.readOnly, true);
        assert.equal(loaded.sheets[0].name, 'ОСВ 1012');
        await assert.rejects(() => officeSaveFile(fakeItem, { data: loaded }), /только для чтения/);
    });

    it('разделяет лимиты: parseSpreadsheet по умолчанию режет до UI-лимита, а spreadsheetToRows/Text читают >52 колонок и >2000 строк', () => {
        const colCount = 65;
        const rowCount = 2050;
        const header = Array.from({ length: colCount }, (_, c) => `К${c + 1}`);
        const grid = [header];
        for (let r = 1; r < rowCount; r++) {
            const line = new Array(colCount).fill('');
            line[0] = `Строка ${r}`;
            line[colCount - 1] = r * 10;
            grid.push(line);
        }
        const xlsxBuf = rowsToSpreadsheetBuffer({ 'БольшаяОСВ': grid }, 'xlsx');

        const uiParsed = parseSpreadsheet(xlsxBuf, 'xlsx');
        assert.ok(uiParsed.sheets[0].colCount <= 52, 'UI-лимит колонок сохраняется');
        assert.ok(uiParsed.sheets[0].rowCount <= 2000, 'UI-лимит строк сохраняется');

        const fullRows = spreadsheetToRows(xlsxBuf, 'xlsx');
        assert.equal(fullRows.rows.length, rowCount - 1, 'spreadsheetToRows читает все 2049 строк данных');
        assert.equal(fullRows.rows[rowCount - 2][`К${colCount}`], String((rowCount - 1) * 10), '65-я колонка последней строки прочитана');
        const fullText = spreadsheetToText(xlsxBuf, 'xlsx');
        assert.ok(fullText.includes(`Строка ${rowCount - 1}`) && fullText.includes(`К${colCount}`));
    });
});

describe('2. Граница os-группы (только в корне /), KV-кэш tools_enable и автоподключение docs', () => {
    it('inferInitialGroups авто-подключает docs по вложениям (.xls/.xlsx/.pdf) даже без слова excel в тексте', () => {
        const items = [{
            type: 'user',
            content: 'Сделай справку по файлу',
            attachments: [{ name: 'ОСВ 1012 итоги.xls', path: '/PROJECTS/Org/task/x/ОСВ 1012 итоги.xls' }],
        }];
        const groups = inferInitialGroups({ place: { path: '/PROJECTS/Org' }, items });
        assert.ok(groups.has('docs'), 'группа docs должна быть включена сразу по вложению .xls');
    });

    it('filterLazyTools сохраняет append-only порядок (новые группы дописываются в хвост без сдвига префикса)', () => {
        const dummy = (name) => ({ name });
        const all = [
            dummy('tools_enable'),
            dummy('ls'), dummy('read'),
            dummy('describe_class'),       // accounting (в начале all)
            dummy('read_table'),           // docs (в середине all)
            dummy('write'),                // core (после docs!)
            dummy('git_status'),           // dev
        ];
        const t0 = filterLazyTools(all, new Set()).map(t => t.name);
        assert.deepEqual(t0, ['tools_enable', 'ls', 'read', 'write'], 'на старте только core в стабильном порядке');

        const items1 = [{ type: 'assistant', tools: [{ name: 'tools_enable', args: { groups: ['docs'] }, status: 'ok' }] }];
        const g1 = collectActiveGroups(items1, new Set());
        const t1 = filterLazyTools(all, g1).map(t => t.name);
        assert.deepEqual(t1, ['tools_enable', 'ls', 'read', 'write', 'read_table'], 'docs добавлен строго в хвост, префикс t0 не сдвинулся');

        const items2 = [...items1, { type: 'assistant', tools: [{ name: 'tools_enable', args: { groups: ['accounting'] }, status: 'ok' }] }];
        const g2 = collectActiveGroups(items2, new Set());
        const t2 = filterLazyTools(all, g2).map(t => t.name);
        assert.deepEqual(t2, ['tools_enable', 'ls', 'read', 'write', 'read_table', 'describe_class'], 'accounting (хоть и раньше в all) добавлен в хвост за docs — префикс t1 сохранился');
    });

    it('tools_enable различает причины недоступности computer (Docker) и os (только корень /)', async () => {
        const tool = createToolsEnableTool(() => [{ name: 'ls' }], { getPlacePath: () => '/PROJECTS/Пробная организация' });
        const res = await tool.run({ groups: ['computer', 'os'] });
        assert.deepEqual(res.unavailable, ['computer', 'os']);
        assert.match(res.reasons.computer, /Docker|песочниц/i);
        assert.doesNotMatch(res.reasons.computer, /роли/i);
        assert.match(res.reasons.os, /корн|\/\)/i);
    });

    it('createEnv не выдаёт os-инструменты (os_export/shell/net_*) внутри $project даже корневому BOSS, но выдаёт в корне /', async () => {
        const prevWork = globalThis.WORK;
        const bossSession = { uid: 'ROOTBOSS' };
        globalThis.WORK = {
            path: '/',
            roles: async () => ['BOSS'],
        };
        try {
            const projEnv = await createEnv({
                place: { path: '/PROJECTS/Пробная организация', id: 'Пробная организация', type: '$project' },
                session: bossSession,
                role: 'BOSS',
            });
            const projTools = (await projEnv.makeTools()).map(t => t.name);
            assert.ok(!projTools.includes('os_export'), 'os_export не должен выдаваться внутри $project');
            assert.ok(!projTools.includes('shell'), 'shell не должен выдаваться внутри $project');
            assert.ok(!projTools.includes('net_info'), 'net_info не должен выдаваться внутри $project');
            assert.ok(!projTools.includes('restart_server'), 'restart_server не должен выдаваться внутри $project');

            const rootEnv = await createEnv({
                place: { path: '/', id: 'WORK', type: '$server' },
                session: bossSession,
                role: 'BOSS',
            });
            const rootTools = (await rootEnv.makeTools()).map(t => t.name);
            assert.ok(rootTools.includes('os_export'), 'os_export доступен корневому BOSS в корне /');
            assert.ok(rootTools.includes('shell'), 'shell доступен корневому BOSS в корне /');
        }
        finally {
            globalThis.WORK = prevWork;
        }
    });
});
