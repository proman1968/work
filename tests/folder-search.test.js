/**
 * Поиск на $folder/$file: представление form/search, условный показ для $file (папка .<имя_файла>)
 * и поиск из $file по содержимому хранилища + самому файлу; ограничение allowUse для $user.
 */
import '../sources/reactor.js';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { $server } from '../sources/server/server.js';
import { createDemoWorkRoot } from './helpers/demo-org.js';

let tmpRoot, prevCwd, prevWork;
let bossUid = '';
let bossSession = {};

before(async () => {
    prevCwd = process.cwd();
    prevWork = globalThis.WORK;
    tmpRoot = createDemoWorkRoot(['Маслоторг']);
    process.chdir(tmpRoot);
    const docs = path.join(tmpRoot, 'PROJECTS', 'Маслоторг', 'docs');
    fs.mkdirSync(path.join(docs, '.admin.md', 'attach'), { recursive: true });
    fs.writeFileSync(path.join(docs, 'admin.md'), 'Текст файла admin уникальноеслово', 'utf-8');
    fs.writeFileSync(path.join(docs, 'plain.md'), 'Текст файла plain без хранилища', 'utf-8');
    fs.writeFileSync(path.join(docs, 'other.md'), 'Соседний файл уникальноеслово', 'utf-8');
    fs.writeFileSync(path.join(docs, '.admin.md', 'attach', 'inner.txt'), 'Вложение уникальноеслово', 'utf-8');
    globalThis.WORK = new $server();
    await globalThis.WORK.init;
    bossUid = String(WORK.DATA?.['#security']?.USER || '');
    bossSession = { session: { uid: bossUid, principal: { kind: 'user', id: bossUid } } };
});

after(async () => {
    if (prevCwd)
        process.chdir(prevCwd);
    if (prevWork === undefined)
        delete globalThis.WORK;
    else
        globalThis.WORK = prevWork;
});

describe('form/search на $folder/$file и область поиска $file', () => {
    it('search объявлен на $folder; у $file показывается только при наличии папки-хранилища .<имя_файла>', async () => {
        const folder = await WORK.get_item('/PROJECTS/Маслоторг/docs');
        const folderForm = await folder.handlers({ path: '//form', role: 'BOSS', ...bossSession });
        assert.ok((folderForm?.items || []).some(i => i.id === 'search' && i.usable !== false), 'у обычной папки $folder есть «Поиск»');

        const md = await WORK.get_item('/PROJECTS/Маслоторг/docs/admin.md');
        const mdForm = await md.handlers({ path: '//form', role: 'BOSS', ...bossSession });
        assert.ok((mdForm?.items || []).some(i => i.id === 'search'), 'у $file с папкой .admin.md есть «Поиск»');

        const plain = await WORK.get_item('/PROJECTS/Маслоторг/docs/plain.md');
        const plainForm = await plain.handlers({ path: '//form', role: 'BOSS', ...bossSession });
        assert.ok(!(plainForm?.items || []).some(i => i.id === 'search'), 'у $file без папки-хранилища «Поиск» скрыт');
    });

    it('smart_search/search_tree из $file ищут по содержимому хранилища и самому файлу, не задевая соседей', async () => {
        const md = await WORK.get_item('/PROJECTS/Маслоторг/docs/admin.md');
        const st = await md.search_tree({ q: 'уникальноеслово', ...bossSession });
        const filePaths = (st.files || []).map(f => f.path);
        assert.ok(filePaths.includes('/PROJECTS/Маслоторг/docs/admin.md'), 'найден сам файл');
        assert.ok(filePaths.includes('/PROJECTS/Маслоторг/docs/.admin.md/attach/inner.txt'), 'найдено вложение из папки .admin.md');
        assert.ok(!filePaths.some(p => p.endsWith('/other.md')), 'соседний файл вне области $file не попал в выдачу');

        const smart = await md.smart_search({ q: 'уникальноеслово', ...bossSession });
        const smartPaths = (smart.items || []).map(i => i.path);
        assert.ok(smartPaths.includes('/PROJECTS/Маслоторг/docs/admin.md'), 'smart_search находит сам файл');
        assert.ok(smartPaths.includes('/PROJECTS/Маслоторг/docs/.admin.md/attach/inner.txt'), 'smart_search находит вложение хранилища');
        assert.ok(!smartPaths.some(p => p.endsWith('/other.md')), 'smart_search из $file не выходит к соседям');
    });

    it('у $user ограничение allowUse сохраняется: контейнер /USERS и чужой скрывают «Поиск»', async () => {
        const usersRoot = await WORK.get_item('/USERS');
        const containerForm = await usersRoot.handlers({ path: '//form', role: 'BOSS', ...bossSession });
        assert.ok(!(containerForm?.items || []).some(i => i.id === 'search'), 'на /USERS «Поиск» скрыт');

        const users = (await usersRoot.items).filter(u => u.type === '$user');
        const other = users.find(u => u.id !== bossUid && u.id !== 'U_MC_USER1');
        assert.ok(other, 'в демо-корне есть пользователь для проверки');
        const strangerForm = await other.handlers({
            path: '//form',
            role: 'USER',
            session: { uid: 'NO_SUCH_USER', principal: { kind: 'user', id: 'NO_SUCH_USER' } },
        });
        assert.ok(!(strangerForm?.items || []).some(i => i.id === 'search'), 'чужому пользователю «Поиск» на $user скрыт');
    });
});
