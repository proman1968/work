/** Preview-обработчики файлов для чата ($md, $html) и интеграционная цепочка метаданных превью. */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import '../sources/reactor.js';
import mdPreview from '../$server/$folder/$file/$md/handlers/preview/$handler/preview.js';
import mdMeta from '../$server/$folder/$file/$md/handlers/preview/$handler/class.js';
import htmlPreview from '../$server/$folder/$file/$html/handlers/preview/$handler/preview.js';
import htmlMeta from '../$server/$folder/$file/$html/handlers/preview/$handler/class.js';
import { $server } from '../sources/server/server.js';
import { $handler as ClientHandler, hashPath } from '../sources/client/handler.js';
import { $file as ClientFile } from '../sources/client/file.js';
import { closeIndexDb } from '../sources/host/index-db.js';

describe('preview $md', () => {
    it('мета и рендер markdown с подтяжкой текста файла', () => {
        assert.ok(mdMeta && typeof mdMeta === 'object');
        assert.match(String(mdPreview.imports), /markdown-viewer/);
        assert.match(mdPreview.template, /oda-markdown-viewer/);
        assert.match(mdPreview.template, /:value/);
        const desc = Object.getOwnPropertyDescriptor(mdPreview, '$item');
        assert.equal(typeof desc?.set, 'function');
    });
});

describe('preview $html', () => {
    it('изолированный iframe с url файла, без доступа к родителю', () => {
        assert.ok(htmlMeta && typeof htmlMeta === 'object');
        assert.equal(htmlMeta.chatPreview, true, 'html показываем в работе/чате как страницу');
        assert.equal(htmlMeta.chatWide, true);
        assert.match(htmlPreview.template, /<iframe/);
        assert.match(htmlPreview.template, /:src/);
        assert.match(htmlPreview.template, /sandbox="allow-scripts"/);
        assert.doesNotMatch(htmlPreview.template, /allow-same/);
        const get = Object.getOwnPropertyDescriptor(htmlPreview, 'src')?.get;
        assert.equal(typeof get, 'function');
        assert.equal(get.call({}), '');
        assert.equal(get.call({ $item: { url: '/f/x.html' } }), 'http://localhost/f/x.html');
    });

    it('форма html открывает страницу в работе, а Ace — только в режиме редактирования', () => {
        const root = path.resolve(import.meta.dirname, '..');
        const src = fs.readFileSync(path.join(root, '$server/$folder/$file/$html/handlers/pages/form/file/$handler/class.js'), 'utf-8');
        assert.match(src, /fileControl:\s*'oda-html-viewer'/);
        assert.match(src, /<iframe/);
        assert.match(src, /sandbox="allow-scripts"/);
        assert.match(src, /oda-code-editor/);
        assert.match(src, /toggleEditMode/);
        assert.match(src, /editMode:\s*false/);
    });
});

describe('preview: цепочка class.js → $handler.info() → $file.previewMeta() и mediaKind', () => {
    const ROOT = path.resolve(import.meta.dirname, '..');
    let tmp = '';
    let prevCwd = '';
    let prevWork = null;
    let srv = null;

    const write = (rel, content) => {
        const full = path.join(tmp, rel);
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, content, 'utf-8');
    };

    const handlerOf = async (name) => {
        const item = await srv.get_item('/' + name);
        assert.ok(item, `${name}: файл найден`);
        const raw = await item.get_item('/~/handlers/preview');
        const handler = Array.isArray(raw) ? raw.at(-1) : raw;
        return { item, handler, info: handler ? await handler.info() : null };
    };

    before(async () => {
        tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'work-preview-'));
        write('$server/class.js', `export default { '#security': { BOSS: ['ADMIN'] } }`);
        try {
            fs.symlinkSync(path.join(ROOT, '$server/$folder'), path.join(tmp, '$server/$folder'), 'junction');
        }
        catch {
            fs.cpSync(path.join(ROOT, '$server/$folder'), path.join(tmp, '$server/$folder'), { recursive: true });
        }
        write('USERS/ADMIN/$user/class.js', `export default { label: 'Админ' }`);
        write('doc.md', '# Заголовок');
        write('note.txt', 'простой текст');
        write('photo.png', 'png');
        write('icon.svg', '<svg xmlns="http://www.w3.org/2000/svg"></svg>');
        write('clip.mp4', 'mp4');
        write('voice.mp3', 'mp3');
        write('page.html', '<p>html</p>');
        write('task1.task', JSON.stringify({ items: [] }));
        write('call1.call', '{}');
        write('data.bin', 'bin');
        write('code.mts', 'export const x = 1;');

        prevCwd = process.cwd();
        prevWork = globalThis.WORK;
        process.chdir(tmp);
        srv = new $server();
        globalThis.WORK = srv;
        await srv.init;
        ClientFile.clearPreviewCache?.();
    });

    after(async () => {
        ClientFile.clearPreviewCache?.();
        closeIndexDb();
        globalThis.WORK = prevWork;
        if (prevCwd)
            process.chdir(prevCwd);
        if (tmp)
            await fsp.rm(tmp, { recursive: true, force: true }).catch(() => {});
    });

    it('$handler.info() отдаёт chatPreview/chatWide из class.js обработчиков превью', async () => {
        const md = await handlerOf('doc.md');
        assert.equal(md.info.chatPreview, true, 'md: chatPreview');
        assert.equal(md.info.chatWide, true, 'md: chatWide');
        assert.equal(md.info.chatCollapsible, true, 'md: chatCollapsible');
        const txt = await handlerOf('note.txt');
        assert.equal(txt.info.chatPreview, true, 'txt: chatPreview');
        assert.equal(txt.info.chatWide, true, 'txt: chatWide');
        assert.equal(txt.info.chatCollapsible, true, 'txt: chatCollapsible');
        for (const [name, label] of [['task1.task', 'task'], ['call1.call', 'call'], ['photo.png', 'png'], ['icon.svg', 'svg'], ['clip.mp4', 'mp4'], ['voice.mp3', 'mp3']]) {
            const { info } = await handlerOf(name);
            assert.equal(info?.chatPreview, true, `${label}: chatPreview`);
            assert.ok(!info.chatWide, `${label}: без chatWide`);
            assert.ok(!info.chatCollapsible, `${label}: без chatCollapsible`);
        }
        const html = await handlerOf('page.html');
        assert.equal(html.info?.chatPreview, true, 'html: chatPreview включён — работа показывает страницу');
        assert.equal(html.info?.chatWide, true, 'html: chatWide');
        assert.equal(html.info?.chatCollapsible, true, 'html: chatCollapsible');
        const bin = await handlerOf('data.bin');
        assert.equal(bin.handler, null, 'bin: обработчика превью нет');
        assert.ok(md.info.layerPath.endsWith('/$file/$md/handlers/preview'), 'layerPath: md — фактический слой');
        const pngH = await handlerOf('photo.png');
        assert.ok(pngH.info.layerPath.endsWith('/$file/$image/handlers/preview'), 'layerPath: png — слой $image');
    });

    it('$file.info() выводит mediaKind типов $image/$video/$audio; .mts остаётся текстом', async () => {
        const cases = [
            ['photo.png', 'image'],
            ['icon.svg', 'image'],
            ['clip.mp4', 'video'],
            ['voice.mp3', 'audio'],
            ['doc.md', ''],
            ['data.bin', ''],
            ['code.mts', ''],
        ];
        for (const [name, expected] of cases) {
            const item = await srv.get_item('/' + name);
            const info = await item.info();
            assert.equal(info.mediaKind || '', expected, `${name}: mediaKind`);
        }
        const png = await srv.get_item('/photo.png');
        assert.deepEqual(await png.type_chain, ['$file', '$image', '$png'], 'png наследует группу $image точным типом');
        const svg = await srv.get_item('/icon.svg');
        assert.deepEqual(await svg.type_chain, ['$file', '$image', '$svg'], 'svg — точный тип в группе $image');
        const mts = await srv.get_item('/code.mts');
        const mtsInfo = await mts.info();
        assert.equal(mtsInfo.isTextFile, true, '.mts — текстовый файл по $file/class.js');
        assert.deepEqual(await mts.type_chain, ['$file', '$mts'], '.mts без своего типа не попадает в $video');
        const mtsH = await handlerOf('code.mts');
        assert.equal(mtsH.handler, null, '.mts не получает видео-превью');
    });

    it('клиентский $handler читает chatPreview/chatWide, $file.previewMeta получает их из info()', async () => {
        const md = await handlerOf('doc.md');
        const clientHandler = new ClientHandler(md.info);
        assert.equal(clientHandler.chatPreview, true);
        assert.equal(clientHandler.chatWide, true);
        assert.equal(clientHandler.chatCollapsible, true);
        const mdStub = {
            ext: 'md',
            path: '/doc.md',
            short: '/doc.md',
            DATA: { mediaKind: '' },
            get_item: async () => ({ DATA: md.info, path: md.handler.path }),
        };
        const mdMetaFromClient = await ClientFile.previewMeta(mdStub);
        assert.equal(mdMetaFromClient.chatPreview, true, 'previewMeta: md chatPreview');
        assert.equal(mdMetaFromClient.chatWide, true, 'previewMeta: md chatWide');
        assert.equal(mdMetaFromClient.chatCollapsible, true, 'previewMeta: md chatCollapsible');
        assert.equal(ClientFile.previewTag(mdStub), 'md-preview-' + hashPath(md.info.layerPath), 'md: тег по слою обработчика');

        const png = await handlerOf('photo.png');
        const pngInfo = await png.item.info();
        const pngStub = {
            ext: 'png',
            path: '/photo.png',
            short: '/photo.png',
            DATA: { mediaKind: pngInfo.mediaKind },
            get_item: async () => ({ DATA: png.info, path: png.handler.path }),
        };
        const pngMetaFromClient = await ClientFile.previewMeta(pngStub);
        assert.equal(pngMetaFromClient.chatPreview, true, 'previewMeta: png chatPreview');
        assert.ok(!pngMetaFromClient.chatWide, 'previewMeta: png без chatWide');
        assert.equal(ClientFile.previewTag(pngStub), 'png-preview-' + hashPath(png.info.layerPath), 'png: тег по слою $image');

        const html = await handlerOf('page.html');
        const htmlStub = {
            ext: 'html',
            path: '/page.html',
            short: '/page.html',
            DATA: {},
            get_item: async () => ({ DATA: html.info, path: html.handler.path }),
        };
        const htmlMetaFromClient = await ClientFile.previewMeta(htmlStub);
        assert.equal(htmlMetaFromClient.chatPreview, true, 'previewMeta: html chatPreview включён');
        assert.equal(htmlMetaFromClient.chatWide, true, 'previewMeta: html chatWide');
        assert.equal(htmlMetaFromClient.chatCollapsible, true, 'previewMeta: html chatCollapsible');
    });

    it('кэш превью привязан к файлу и слою обработчика, а не к сегментам пути', async () => {
        ClientFile.clearPreviewCache?.();
        const baseLayer = '/$server/$folder/$file/$txt/handlers/preview';
        const baseInfo = { chatPreview: true, chatWide: true, layerPath: baseLayer };
        let callsA = 0, callsC = 0;
        const fileA = {
            ext: 'txt',
            path: '/PROJECTS/Org1/$project/task/2026-12-01/100.U1.txt',
            DATA: {},
            get_item: async () => { callsA++; return { DATA: baseInfo, path: '/virtual/a' }; },
        };
        const fileA2 = {
            ext: 'txt',
            path: '/PROJECTS/Org1/$project/task/2026-12-05/101.U1.txt',
            DATA: {},
            get_item: async () => ({ DATA: baseInfo, path: '/virtual/a2' }),
        };
        const overrideLayer = '/PROJECTS/Org2/$folder/$file/$txt/handlers/preview';
        const fileC = {
            ext: 'txt',
            path: '/PROJECTS/Org2/$project/task/2026-12-05/102.U1.txt',
            DATA: {},
            get_item: async () => {
                callsC++;
                return { DATA: { chatPreview: true, chatWide: false, layerPath: overrideLayer }, path: '/virtual/c' };
            },
        };
        const metaA = await ClientFile.previewMeta(fileA);
        assert.equal(metaA.chatWide, true);
        await ClientFile.previewMeta(fileA);
        assert.equal(callsA, 1, 'повторный запрос того же файла берёт разрешённый обработчик из кэша');
        const metaA2 = await ClientFile.previewMeta(fileA2);
        assert.equal(metaA2.chatWide, true);
        const metaC = await ClientFile.previewMeta(fileC);
        assert.equal(metaC.chatWide, false, 'переопределение слоя в другом проекте не смешивается');
        assert.equal(callsC, 1, 'fileC загрузил свои метаданные');
        const tagA = ClientFile.previewTag(fileA);
        const tagC = ClientFile.previewTag(fileC);
        assert.equal(tagA, 'txt-preview-' + hashPath(baseLayer), 'тег по фактическому пути слоя');
        assert.equal(ClientFile.previewTag(fileA2), tagA, 'общий слой — общий тег компонента');
        assert.equal(tagC, 'txt-preview-' + hashPath(overrideLayer), 'переопределённый слой — свой тег');
        assert.notEqual(tagC, tagA);
        assert.notEqual(tagC, 'txt-preview', 'слой с сегментом $txt в пути не считается стандартным по эвристике');
    });
});
