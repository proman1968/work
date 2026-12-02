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

    it('серверная сборка handlers по ~: $folder, $file, $class, $structure, $project, $user, $server, $data', async () => {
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

            // 3. $project: system/requisites наследует компонент от $class и меняет label на «Реквизиты»
            const org = await WORK.get_item('/PROJECTS/Маслоторг');
            const orgSys = await org.handlers({ path: '//form/system', role: 'BOSS' });
            const orgSysIds = (orgSys?.items || []).map(i => i.id);
            assert.ok(orgSysIds.includes('files') && orgSysIds.includes('staff') && orgSysIds.includes('database'), 'у $project в system есть files, staff, database');
            const rawReqHandler = await org.get_item('/~/handlers/pages/form/system/requisites');
            const reqHandler = Array.isArray(rawReqHandler) ? rawReqHandler.at(-1) : rawReqHandler;
            await reqHandler.init;
            assert.equal(reqHandler.DATA?.label, 'Реквизиты', 'в $project подпись Свойства перекрыта на Реквизиты');
            const mergedReqCode = await reqHandler.load();
            assert.ok(mergedReqCode.includes('item-editor-form'), 'requisites в $project наследует component от $class через ~');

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
            const cat = await WORK.get_item('/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/CATALOGS/Номенклатура');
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

            // 7. Группы /MODULES (обычные папки $folder), модели ($provider/$ai), $mcp, Local (models+training) и 4-цветный статус
            const modsRoot = await WORK.get_item('/MODULES');
            const modsInfo = await modsRoot.info({ deep: 1, tree: 'main' });
            const groupNames = (modsInfo.items || []).map(i => i.id);
            for (const g of ['Модели', 'Поиск', 'Данные', 'Коннекторы', 'Маркетплейсы', 'Учёт и процессы', 'MCP']) {
                assert.ok(groupNames.includes(g), `/MODULES в главном дереве содержит обычную папку-группу «${g}»`);
                const grpItem = modsInfo.items.find(i => i.id === g);
                assert.equal(grpItem?.type, '$folder', `группа «${g}» — обычная папка ($folder), не $domain`);
            }
            const modsSysIds = ((await modsRoot.handlers({ path: '//form/system', role: 'BOSS' }))?.items || []).map(i => i.id);
            assert.ok(modsSysIds.includes('mcp'), 'на /MODULES есть «Установка MCP»');

            // Local: form имеет component (фикс 1.0.92), system содержит «Установка моделей» и «Дообучение», без облачного ai
            const localProv = await WORK.get_item('/MODULES/Модели/Local');
            const rawLocalForm = await localProv.get_item('/~/handlers/pages/form');
            const localFormH = Array.isArray(rawLocalForm) ? rawLocalForm.at(-1) : rawLocalForm;
            assert.ok(/component\s*:/.test(await localFormH.load()), 'form на Local собирает компонент work-form (фикс 1.0.92)');
            const localSys = await localProv.handlers({ path: '//form/system', role: 'BOSS' });
            const localSysIds = (localSys?.items || []).map(i => i.id);
            assert.ok(localSysIds.includes('models'), 'Local/system содержит models (Установка моделей)');
            assert.ok(localSysIds.includes('training'), 'Local/system содержит training (Дообучение)');
            assert.ok(!localSysIds.includes('ai'), 'у Local облачная вкладка ai отключена (enabled: false)');

            // $provider (GigaChat): Провайдер и модели, статус gray (нет ключа)
            const giga = await WORK.get_item('/MODULES/Модели/GigaChat');
            const gigaInfo = await giga.info({ deep: 0 });
            assert.equal(gigaInfo.moduleStatus, 'gray', 'ненастроенный GigaChat имеет статус gray');
            const gigaSysIds = ((await giga.handlers({ path: '//form/system', role: 'BOSS' }))?.items || []).map(i => i.id);
            assert.ok(gigaSysIds.includes('ai'), 'у облачного $provider есть вкладка ai');

            // $mcp (2GIS) vs обычный $module (1C, DuckDuckGo)
            const mod2gis = await WORK.get_item('/MODULES/Коннекторы/2GIS');
            assert.equal(mod2gis.type, '$mcp');
            const gisSysIds = ((await mod2gis.handlers({ path: '//form/system', role: 'BOSS' }))?.items || []).map(i => i.id);
            assert.ok(gisSysIds.includes('mcp'), 'у $mcp есть вкладка mcp (MCP и инструменты)');
            const mod1c = await WORK.get_item('/MODULES/Коннекторы/1C');
            const c1SysIds = ((await mod1c.handlers({ path: '//form/system', role: 'BOSS' }))?.items || []).map(i => i.id);
            assert.ok(!c1SysIds.includes('mcp'), 'у обычного $module (1C) нет чужой вкладки mcp');
            assert.equal((await mod1c.info({ deep: 0 })).moduleStatus, 'gray', 'ненастроенный 1C имеет статус gray');

            // 4-цветный статус: green -> red (ошибка коннекта) -> yellow (выключен вручную)
            const { evaluateModuleStatusSync, reportModuleConnect, clearModuleConnectState } = await import('../sources/server/class/module-status.js');
            const ddg = await WORK.get_item('/MODULES/Поиск/DuckDuckGo');
            await ddg.init;
            clearModuleConnectState(ddg.path);
            assert.equal(evaluateModuleStatusSync(ddg, { localEnabled: true }).status, 'green', 'готовый DuckDuckGo = green');
            assert.equal(evaluateModuleStatusSync(ddg, { localEnabled: false }).status, 'yellow', 'выключенный чекбоксом DuckDuckGo = yellow');
            reportModuleConnect(ddg.path, false, 'timeout');
            assert.equal(evaluateModuleStatusSync(ddg, { localEnabled: true }).status, 'red', 'при обрыве связи DuckDuckGo = red');
            clearModuleConnectState(ddg.path);

            // Навыки (skills) на $project / $structure и отключены на $user
            assert.ok(orgSysIds.includes('skills'), 'у $project в system есть вкладка skills (Навыки)');
            if (userList.length) {
                const uSys = await userList[0].handlers({ path: '//form/system', role: 'BOSS' });
                assert.ok(!(uSys?.items || []).some(i => i.id === 'skills'), 'у $user вкладка skills отключена');
            }
        }
        finally {
            globalThis.WORK = prevWork;
        }
    });
});
