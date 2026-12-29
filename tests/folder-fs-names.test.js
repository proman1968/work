/**
 * Имена и иконки папок/файлов как в файловой системе:
 * у $folder/$file label = id, у $folder иконка папки, label экземпляров $class — из метапапки.
 */
import '../sources/reactor.js';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { $server } from '../sources/server/server.js';
import { $class as ClientClass } from '../sources/client/class.js';
import { $file as ClientFile } from '../sources/client/file.js';
import { $folder as ClientFolder } from '../sources/client/folder.js';
import { resolveTypizerMeta, resetCreateHelpersCache } from '../sources/server/class/create-helpers.js';
import { buildMergedLayerFolder } from '../$server/$folder/lib/folder-browser/folder-browser.js';

const ROOT = process.cwd();
let tmp, prevCwd, prevWork, srv;

function copy(rel) {
    const src = path.join(ROOT, rel);
    const dst = path.join(tmp, rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
}

function write(rel, txt) {
    const dst = path.join(tmp, rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.writeFileSync(dst, txt, 'utf-8');
}

before(async () => {
    prevCwd = process.cwd();
    prevWork = globalThis.WORK;
    tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'work-fs-names-'));
    for (const rel of [
        '$server/class.js',
        '$server/$folder/class.js',
        '$server/$folder/$file/class.js',
        '$server/$folder/$file/$task/class.js',
        '$server/$folder/$class/class.js',
        '$server/$folder/$class/$ai/class.js',
        '$server/$folder/$class/$data/class.js',
        '$server/$folder/$class/$data/$catalog/class.js',
        '$server/$folder/$class/$struct/class.js',
        '$server/$folder/$class/$domain/class.js',
        '$server/$folder/$class/$plugin/class.js',
        '$server/$folder/$class/$provider/class.js',
        '$server/$folder/$class/$node/class.js',
        '$server/$folder/$class/$structure/class.js',
        '$server/$folder/$class/$structure/$project/class.js',
        '$server/$folder/$class/$structure/$role/class.js',
        '$server/$folder/$class/$structure/$user/class.js',
    ]) copy(rel);
    write('PROJECTS/$domain/class.js', `export default { allowTypes: '$project $role' }`);
    write('USERS/$user/class.js', `export default { usersContainer: true }`);
    write('PROJECTS/P1/$project/class.js', `export default { label: 'Проект Один' }`);
    write('PROJECTS/P2/$project/class.js', `export default {}`);
    write('PROJECTS/P3/$project/class.js', `export default { label: 'Своё имя', ancestor: '/PROJECTS/P1' }`);
    write('docs/plain.txt', 'x');
    write('docs/1700000000000.U1.task', 'x');
    write('docs/history/2026-12-23/1700000000000.U1.md', 'x');
    process.chdir(tmp);
    resetCreateHelpersCache();
    srv = new $server(tmp);
    globalThis.WORK = srv;
    await srv.init;
});

after(async () => {
    process.chdir(prevCwd);
    globalThis.WORK = prevWork;
    resetCreateHelpersCache();
    try { await fsp.rm(tmp, { recursive: true, force: true }); } catch { /* windows */ }
});

describe('имена и иконки ФС', () => {
    it('папки типов показывают id и иконку папки, а не label/icon из class.js типизатора', async () => {
        for (const id of ['$ai', '$data', '$struct', '$structure', '$plugin']) {
            const item = await srv.get_item('/$server/$folder/$class/' + id);
            const info = await item.info({});
            assert.equal(item.label, id, `${id}: label = id`);
            assert.equal(info.label, id, `${id}: info.label = id`);
            assert.equal(info.icon, 'fontawesome:s-folder', `${id}: иконка папки`);
        }
    });

    it('экземпляры $class: label из своей метапапки, без label — имя папки; метапапка сильнее ancestor', async () => {
        const p1 = await srv.get_item('/PROJECTS/P1');
        const p2 = await srv.get_item('/PROJECTS/P2');
        const p3 = await srv.get_item('/PROJECTS/P3');
        assert.equal(p1.label, 'Проект Один');
        assert.equal(p1.type, '$project');
        assert.equal(p2.label, 'P2', 'без своего label экземпляр показывает имя папки, а не «Проект»');
        assert.equal(p3.label, 'Своё имя', 'label метапапки перекрывает ancestor');
    });

    it('файлы и обычные папки: label = id (включая датированные и history-файлы)', async () => {
        const folder = await srv.get_item('/docs');
        assert.equal(folder.label, 'docs');
        assert.equal((await folder.info({})).icon, 'fontawesome:r-folder');
        for (const p of ['/docs/plain.txt', '/docs/1700000000000.U1.task', '/docs/history/2026-12-23/1700000000000.U1.md']) {
            const file = await srv.get_item(p);
            const id = p.split('/').pop();
            const info = await file.info({});
            assert.equal(file.label, id, `${p}: label = id`);
            if (p.endsWith('.task'))
                assert.match(info.label, /^Задача от \d{2}\.\d{2}\.\d{4}$/, `${p}: info.label = title задачи (.task, коммит 455abbf6)`);
            else
                assert.equal(info.label, id, `${p}: info.label = id`);
        }
    });

    it('тип для диалога создания сохраняет человекочитаемое название в typeLabel', async () => {
        const meta = await resolveTypizerMeta(srv, '$data');
        assert.equal(meta.label, 'Данные');
        assert.equal(meta.createLabel, 'класс данных');
    });

    it('клиентские классы: $file.label = id, $folder.icon игнорирует иконку типизатора', () => {
        const fileLabel = Object.getOwnPropertyDescriptor(ClientFile.prototype, 'label').get;
        assert.equal(fileLabel.call({ id: '1700000000000.U1.task', path: '/docs/history/2026-12-23/1700000000000.U1.md' }), '1700000000000.U1.task');
        const folderIcon = Object.getOwnPropertyDescriptor(ClientFolder.prototype, 'icon').get;
        assert.equal(folderIcon.call({ DATA: { icon: 'carbon:data-table' }, isType: true, expanded: false }), 'fontawesome:s-folder');
        assert.equal(folderIcon.call({ DATA: { icon: 'fontawesome:s-folder' }, isType: true, expanded: true }), 'fontawesome:s-folder-open');
        assert.equal(folderIcon.call({ DATA: { icon: 'carbon:data-table' }, isType: false, expanded: false }), 'fontawesome:r-folder');
        assert.equal(folderIcon.call({ DATA: { icon: 'carbon:settings', rootSection: true }, isType: false, expanded: false }), 'carbon:settings');
        const classIcon = Object.getOwnPropertyDescriptor(ClientClass.prototype, '$public').get.call({
            DATA: { icon: 'carbon:data-table' },
            type: '$data',
        }).icon.get;
        assert.equal(classIcon.call({ DATA: { icon: 'carbon:data-table' }, type: '$data' }), 'carbon:data-table');
    });

    it('buildMergedLayerFolder: имена по id, иконка папки и сортировка по id', async () => {
        const layer = {
            scope: '/',
            isOwn: true,
            item: {
                entries: [
                    { id: 'zeta', label: 'Я', icon: 'carbon:zeta', type: '$folder' },
                    { id: 'alpha', label: 'А', icon: 'carbon:alpha', type: '$folder' },
                ],
            },
        };
        const root = buildMergedLayerFolder([layer], { id: 'ai', label: 'ИИ', path: '/x/ai' });
        assert.equal(root.label, 'ai');
        assert.equal(root.icon, 'fontawesome:r-folder');
        const kids = await root.entries;
        assert.deepEqual(kids.map(k => k.id), ['alpha', 'zeta']);
        assert.equal(kids[0].label, 'alpha');
        assert.equal(kids[0].icon, 'fontawesome:r-folder');
    });
});
