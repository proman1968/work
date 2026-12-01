import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

describe('архитектура form|view: единый class.js, дерево суб-представлений без tabs/ и базовые типы', () => {
    it('во всём дереве handlers/pages/** нет папок tabs/ и дублирующих файлов <имя>.js', () => {
        const root = process.cwd();
        const walk = (dir, out = []) => {
            for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
                if (['node_modules', '.git', 'oda', 'tests', 'sources'].includes(e.name))
                    continue;
                const full = path.join(dir, e.name);
                if (e.isDirectory()) walk(full, out);
                else if (full.includes(path.sep + 'handlers' + path.sep + 'pages' + path.sep) && e.name.endsWith('.js'))
                    out.push(full);
            }
            return out;
        };
        const files = walk(root);
        assert.ok(files.length > 40, 'найдены файлы handlers/pages/**');
        for (const f of files) {
            const rel = path.relative(root, f).replace(/\\/g, '/');
            assert.ok(!rel.includes('/tabs/'), `не должно быть папки tabs/: ${rel}`);
            const base = path.basename(f);
            const parent = path.basename(path.dirname(f));
            const grand = path.basename(path.dirname(path.dirname(f)));
            assert.notEqual(parent === '$handler' && base === grand + '.js', true, `дубль <имя>.js вместо class.js: ${rel}`);
        }
    });

    it('серверная сборка handlers по ~: $folder, $file, $class, $structure, $organization, $user, $server, $data', async () => {
        await import('../sources/reactor.js');
        const { $server } = await import('../sources/server/server.js');
        const prevWork = globalThis.WORK;
        globalThis.WORK = new $server();
        try {
            // 1. Меню pages у WORK: form называется «Формы» и содержит system с суб-представлениями напрямую
            const menu = await WORK.handlers({ role: 'BOSS' });
            const pages = (menu?.items || []).find(i => i.id === 'pages');
            const formNode = (pages?.items || []).find(i => i.id === 'form');
            assert.equal(formNode?.label, 'Формы');
            const sysOnServer = (formNode?.items || []).find(i => i.id === 'system');
            assert.equal(sysOnServer?.layout, 'sidebar');
            const serverSysIds = (sysOnServer?.items || []).map(i => i.id);
            assert.ok(serverSysIds.includes('files'), 'WORK/system содержит files');
            assert.ok(serverSysIds.includes('staff'), 'WORK/system содержит staff');
            assert.ok(serverSysIds.includes('database'), 'WORK/system содержит database');
            assert.ok(serverSysIds.includes('license'), 'WORK/system содержит license');
            assert.ok(!(formNode?.items || []).some(i => i.id === 'folder'), 'у $class/$server верхнеуровневый form/folder отключён (enabled: false)');

            // 2. system/files наследует component от form/folder через ancestor
            const rawFilesHandler = await WORK.get_item('/~/handlers/pages/form/system/files');
            const filesHandler = Array.isArray(rawFilesHandler) ? rawFilesHandler.at(-1) : rawFilesHandler;
            const mergedFilesCode = await filesHandler.load();
            assert.ok(mergedFilesCode.includes('<item-tree'), 'system/files наследует компонент дерева от form/folder через ancestor');

            // 3. $organization: system/requisites наследует компонент от $class и меняет label на «Реквизиты»
            const org = await WORK.get_item('/ORGANIZATIONS/Маслоторг');
            const orgSys = await org.handlers({ path: '//form/system', role: 'BOSS' });
            const orgSysIds = (orgSys?.items || []).map(i => i.id);
            assert.ok(orgSysIds.includes('files') && orgSysIds.includes('staff') && orgSysIds.includes('database'), 'у $organization в system есть files, staff, database');
            const rawReqHandler = await org.get_item('/~/handlers/pages/form/system/requisites');
            const reqHandler = Array.isArray(rawReqHandler) ? rawReqHandler.at(-1) : rawReqHandler;
            await reqHandler.init;
            assert.equal(reqHandler.DATA?.label, 'Реквизиты', 'в $organization подпись Свойства перекрыта на Реквизиты');
            const mergedReqCode = await reqHandler.load();
            assert.ok(mergedReqCode.includes('item-editor-form'), 'requisites в $organization наследует component от $class через ~');

            // 4. $user: profile виден, а agent/messengers/modules отключены через enabled: false
            const usersDir = await WORK.get_item('/USERS');
            const userList = (await usersDir.items).filter(u => u.type === '$user');
            if (userList.length) {
                const u = userList[0];
                const uSys = await u.handlers({ path: '//form/system', role: 'BOSS' });
                const uSysIds = (uSys?.items || []).map(i => i.id);
                assert.ok(uSysIds.includes('profile'), 'у $user в system есть profile');
                assert.ok(!uSysIds.includes('agent'), 'у $user agent отключён (enabled: false)');
                assert.ok(!uSysIds.includes('messengers'), 'у $user messengers отключён (enabled: false)');
                assert.ok(!uSysIds.includes('modules'), 'у $user modules отключён (enabled: false)');
            }

            // 5. $data: objects с default: true и дочерним hidden object; у $virtual objects отключён, default — virtual
            const cat = await WORK.get_item('/ORGANIZATIONS/Маслоторг/MODULES/Register/CATALOGS/Номенклатура');
            const catForm = await cat.handlers({ path: '//form', role: 'BOSS' });
            const catObjects = (catForm?.items || []).find(i => i.id === 'objects');
            assert.ok(catObjects, 'у $catalog есть представление objects из $data');
            assert.equal(catObjects.default, true, 'у objects стоит default: true');
            const catObjectChild = (catObjects.items || []).find(i => i.id === 'object');
            assert.ok(catObjectChild, 'у objects есть дочернее представление object');
            assert.equal(catObjectChild.hidden, true, 'object помечен hidden: true');
            assert.equal(catObjectChild.allowTools, false);

            // 6. getIndexForPage отдаёт полный вложенный путь view_name (system/files)
            const html = WORK.getIndexForPage(filesHandler, WORK);
            assert.ok(html.includes('const page_handler = "form"'), 'page_handler = form');
            assert.ok(html.includes("let view = 'system/files'"), 'view_name = system/files');
        }
        finally {
            globalThis.WORK = prevWork;
        }
    });
});
