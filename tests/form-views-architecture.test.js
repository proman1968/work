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

    it('серверная сборка handlers по ~: $folder, $file, $class, $structure, $project, $department, $user, $server, $data', async () => {
        await import('../sources/reactor.js');
        const { $server } = await import('../sources/server/server.js');
        const { createDemoWorkRoot } = await import('./helpers/demo-org.js');
        const prevWork = globalThis.WORK;
        const prevCwd = process.cwd();
        const tmpRoot = createDemoWorkRoot(['Маслоторг']);
        // MODELS в demo-корне — junction на реальный /MODELS (Windows): следим, чтобы тестовый провайдер не остался в репозитории
        const gigaDir = path.join(tmpRoot, 'MODELS', 'GigaChat');
        const gigaExisted = fs.existsSync(gigaDir);
        process.chdir(tmpRoot);
        globalThis.WORK = new $server();
        try {
            // 1. Меню pages у WORK: 2 базовые страницы (explorer, form), без storage; form называется «Формы» и включает Файлы и Действия внутри system (унаследовано от $folder; верхнеуровневого form/folder больше нет)
            const menu = await WORK.handlers({ role: 'BOSS' });
            const pages = (menu?.items || []).find(i => i.id === 'pages');
            assert.ok(!(pages?.items || []).some(i => i.id === 'storage'), 'страница pages/storage удалена');
            const formNode = (pages?.items || []).find(i => i.id === 'form');
            assert.equal(formNode?.label, 'Формы');
            const sysOnServer = (formNode?.items || []).find(i => i.id === 'system');
            assert.equal(sysOnServer?.layout, 'sidebar');
            const serverSysIds = (sysOnServer?.items || []).map(i => i.id);
            assert.ok(!serverSysIds.includes('files'), 'дубль system/files отсутствует');
            assert.ok(serverSysIds.includes('structure'), 'WORK/system содержит structure');
            assert.ok(serverSysIds.includes('actions'), 'WORK/system содержит actions');
            assert.ok(serverSysIds.includes('folder'), 'WORK/system содержит folder («Файлы»)');
            assert.ok(!serverSysIds.includes('staff'), 'устаревшая вкладка staff заменена на structure');
            assert.ok(!serverSysIds.includes('modules'), 'устаревшая вкладка modules заменена на structure');
            assert.ok(serverSysIds.includes('database'), 'WORK/system содержит database');
            assert.ok(serverSysIds.includes('license'), 'WORK/system содержит license');
            const folderOnServer = (formNode?.items || []).find(i => i.id === 'folder');
            assert.ok(!folderOnServer, 'верхнеуровневый form/folder удалён (Файлы живут в Система → Файлы с уровня $folder)');

            // 2. form/system/folder и form/system/actions объявлены на $folder и наследуются обычной папкой $folder, файлом $file и всеми $class
            const rawFolderHandler = await WORK.get_item('/~/handlers/pages/form/system/folder');
            const folderHandler = Array.isArray(rawFolderHandler) ? rawFolderHandler.at(-1) : rawFolderHandler;
            const mergedFolderCode = await folderHandler.load();
            assert.ok(mergedFolderCode.includes('FOLDER_BROWSER_COMPONENT'), 'form/system/folder использует FOLDER_BROWSER_COMPONENT');
            const plainFolder = await WORK.get_item('/rules');
            const plainForm = await plainFolder.handlers({ path: '//form', role: 'BOSS' });
            const plainSys = (plainForm?.items || []).find(i => i.id === 'system');
            assert.ok(plainSys, 'у обычной папки $folder есть представление system');
            assert.ok((plainSys?.items || []).some(i => i.id === 'folder' && i.default !== true), 'у обычной папки $folder в Системе есть Файлы (без default: старт — первая видимая субформа)');
            assert.ok((plainSys?.items || []).some(i => i.id === 'actions' && i.layout === 'actions'), 'у обычной папки $folder в Системе есть Действия');
            // Без роли BOSS/USER на обычной папке: Файлы доступны, а пустой контейнер actions скрывается сервером
            const plainGuestSys = await plainFolder.handlers({ path: '//form/system', role: 'READ' });
            assert.ok((plainGuestSys?.items || []).some(i => i.id === 'folder'), 'читатель видит Файлы на обычной папке $folder');
            assert.ok(!(plainGuestSys?.items || []).some(i => i.id === 'actions'), 'пустые Действия скрыты сервером для читателя');
            // На $file: file (order: 1, default: true) и унаследованная Система (folder для .имя_файла)
            const mdItem = await WORK.get_item('/rules/admin.md');
            const mdForm = await mdItem.handlers({ path: '//form', role: 'READ' });
            const mdFileView = (mdForm?.items || []).find(i => i.id === 'file');
            assert.ok(mdFileView, 'у $file есть представление file');
            const mdInfo = await mdItem.info({ deep: 0 });
            assert.equal(mdInfo.form, 'file', '$file сообщает form: file — файл открывается на form/file по умолчанию');
            assert.equal(mdFileView.icon, 'carbon:edit', 'у .md иконка вкладки file — редактор (слой $md не затирает icon базового form/file)');
            assert.ok(String(mdFileView.label || '').includes('md'), 'у .md подпись вкладки file сохраняется после слияния слоёв: ' + mdFileView.label);
            assert.ok((mdForm?.items || []).some(i => i.id === 'system'), 'у $file унаследована Система с Файлами');
            // Каскадная защита на $class: прямой запрос //form/system/folder без роли BOSS/USER запрещён ограничением родителя form/system
            const orgDirectGuest = await (await WORK.get_item('/PROJECTS/Маслоторг')).handlers({ path: '//form/system/folder', role: 'READ' });
            assert.equal(orgDirectGuest, null, 'прямой запрос //form/system/folder на $class без роли BOSS/USER отсекается каскадно');
            const fbRaw = await WORK.get_item('/~/lib/folder-browser/folder-browser.js');
            const fbFile = Array.isArray(fbRaw) ? fbRaw.at(-1) : fbRaw;
            const fbCode = await fbFile.load();
            assert.ok(fbCode.includes('<item-tree'), 'work-folder-browser содержит <item-tree>');
            assert.ok(fbCode.includes('Показать системные'), 'work-folder-browser содержит чекбокс «Показать системные» для BOSS');

            // 3. $project: system/requisites наследует компонент от $class и меняет label на «Настройки»
            const org = await WORK.get_item('/PROJECTS/Маслоторг');
            const orgSys = await org.handlers({ path: '//form/system', role: 'BOSS' });
            const orgSysIds = (orgSys?.items || []).map(i => i.id);
            assert.ok(!orgSysIds.includes('files') && orgSysIds.includes('structure') && orgSysIds.includes('actions') && orgSysIds.includes('database'), 'у $project в system есть structure, actions и database (без дубля files)');
            // order — общее правило очередности: Настройки (5) первой, выше Действий (30) и Файлов (95),
            // группы ($class/$folder) — только визуальные разделители без приоритета.
            assert.equal(orgSysIds[0], 'requisites', 'у $project первая субформа Системы — Настройки (order 5)');
            assert.ok(orgSysIds.indexOf('requisites') < orgSysIds.indexOf('actions'), 'Настройки (5, группа $class) выше Действий (30, группа $folder) — order глобальный');
            assert.ok(orgSysIds.indexOf('actions') < orgSysIds.indexOf('folder'), 'Действия (30) выше Файлов (95)');
            assert.equal((orgSys?.items || []).find(i => i.id === 'requisites')?.label, 'Настройки', 'ярлык requisites у $project — единые Настройки');
            const sales = await WORK.get_item('/PROJECTS/Маслоторг/sales');
            const salesSys = await sales.handlers({ path: '//form/system', role: 'BOSS' });
            const salesSysIds = (salesSys?.items || []).map(i => i.id);
            assert.ok(salesSysIds.includes('structure'), 'у роли $role есть вкладка «Структура» для настройки делегированных LINKS');
            const rawReqHandler = await org.get_item('/~/handlers/pages/form/system/requisites');
            const reqHandler = Array.isArray(rawReqHandler) ? rawReqHandler.at(-1) : rawReqHandler;
            await reqHandler.init;
            assert.equal(reqHandler.DATA?.label, 'Настройки', 'в $project подпись Свойства перекрыта на единые Настройки');
            const mergedReqCode = await reqHandler.load();
            assert.ok(mergedReqCode.includes('oda-editor-form'), 'requisites в $project наследует component от $class через ~');

            // 4. $user: для владельца с ролью и BOSS видны profile, settings, agent, skills, messengers, folder (tokens — при наличии роли/BOSS; modules — нет)
            const usersDir = await WORK.get_item('/USERS');
            const userList = (await usersDir.items).filter(u => u.type === '$user');
            if (userList.length) {
                const rootBossIds = new Set(Array.isArray(WORK.DATA?.['#security']?.BOSS) ? WORK.DATA['#security'].BOSS : []);
                let u = userList.find(cand => rootBossIds.has(cand.id)) || null;
                let uScope = null;
                if (!u) {
                    for (const cand of userList) {
                        const sc = await WORK.my_scope({ session: { uid: cand.id, $user: cand } }).catch(() => null);
                        if (sc?.isWorkBoss || sc?.isUnitBoss || sc?.hasAnyRole) {
                            u = cand;
                            uScope = sc;
                            break;
                        }
                    }
                }
                if (u) {
                    if (!uScope)
                        uScope = await WORK.my_scope({ session: { uid: u.id, $user: u } }).catch(() => null);
                    const uSys = await u.handlers({ path: '//form/system', role: 'BOSS', session: { uid: u.id, $user: u } });
                const uSysIds = (uSys?.items || []).map(i => i.id);
                assert.ok(uSysIds.includes('profile'), 'у $user в system есть profile');
                assert.ok(uSysIds.includes('settings'), 'у $user в system есть settings');
                // Плоский порядок order → label: Настройки (5) первой, выше Профиля (15), Действий (30) и Файлов (95).
                assert.equal(uSysIds[0], 'settings', 'у $user первая субформа Системы — Настройки (order 5)');
                assert.ok(uSysIds.indexOf('settings') < uSysIds.indexOf('profile'), 'Настройки (5) выше Профиля (15)');
                assert.ok(uSysIds.indexOf('settings') < uSysIds.indexOf('actions'), 'Настройки (5, группа $user) выше Действий (30, группа $folder)');
                assert.ok(uSysIds.indexOf('settings') < uSysIds.indexOf('folder'), 'Настройки (5) выше Файлов (95)');
                assert.equal((uSys?.items || []).find(i => i.id === 'settings')?.label, 'Настройки', 'ярлык settings у $user — Настройки');
                assert.ok(uSysIds.includes('folder'), 'у $user в system есть folder («Файлы»)');
                if (uScope?.hasAnyRole || uScope?.isWorkBoss)
                    assert.ok(uSysIds.includes('tokens'), 'владельцу $user с ролью в system видна вкладка tokens');
                assert.ok(uSysIds.includes('agent'), 'у $user в system включён agent');
                const uAgent = (uSys?.items || []).find(i => i.id === 'agent');
                const uAgentIds = (uAgent?.items || []).map(i => i.id);
                assert.ok(uAgentIds.includes('skills'), 'у $user в system/agent включён skills');
                assert.ok(uSysIds.includes('messengers'), 'у $user в system включён messengers');
                assert.ok(!uSysIds.includes('modules'), 'у $user нет вкладки modules (она объявлена в $project)');

                // 4б. system/profile не теряет слой $user при формировании базового пути импорта ($handler._baseImportPath)
                const { $handler } = await import('../sources/client/handler.js');
                const profInfo = (uSys?.items || []).find(i => i.id === 'profile');
                const profProxy = new $handler(profInfo);
                profProxy.$context = u;
                const baseImp = profProxy._baseImportPath();
                assert.ok(baseImp.startsWith('/$server/$folder/') || baseImp.startsWith(u.short + '/~/'), '_baseImportPath сохраняет полный путь слоя $user для system/profile: ' + baseImp);
                const shortOnly = new $handler({ id: 'profile', path: '/~/handlers/pages/form/system/profile' });
                shortOnly.$context = { short: u.short };
                assert.equal(shortOnly._baseImportPath(), u.short + '/~/handlers/pages/form/system/profile', 'короткий путь /~/ дополняется контекстом $user');
                }
            }

            // 4в. _baseImportPath для $file (.task, .md) и обычных $folder не оставляет виртуальный сегмент /$folder/...,
            // из-за которого WORK.get_item(.../~/class.js) возвращал undefined (400 Bad Request)
            {
                const { $handler } = await import('../sources/client/handler.js');
                const taskHandler = new $handler({
                    id: 'file',
                    path: '/$server/task/2026-12-02/1796219927718.984EBB9AF0C1E430.task/$folder/$file/$task/handlers/pages/form/file',
                });
                assert.equal(
                    taskHandler._baseImportPath(),
                    '/~/task/2026-12-02/1796219927718.984EBB9AF0C1E430.task/~/handlers/pages/form/file',
                    'для .task без $context используется short без /$folder/$file/$task'
                );
                taskHandler.$context = { short: '/~/task/2026-12-02/1796219927718.984EBB9AF0C1E430.task' };
                assert.equal(
                    taskHandler._baseImportPath(),
                    '/~/task/2026-12-02/1796219927718.984EBB9AF0C1E430.task/~/handlers/pages/form/file',
                    'для .task с $context путь не дублируется'
                );

                const mdItem = await WORK.get_item('/rules/admin.md');
                const mdFormH = new $handler({ id: 'form', path: '/rules/admin.md/$folder/handlers/pages/form' });
                assert.equal(mdFormH._baseImportPath(), '/rules/admin.md/~/handlers/pages/form', 'для файла .md используется short');
                const mdLayers = await WORK.get_item(mdFormH._baseImportPath() + '/~/class.js');
                assert.ok(Array.isArray(mdLayers) && mdLayers.length > 0, 'form для /rules/admin.md резолвится через _baseImportPath');
                void mdItem;

                const modGrpFormH = new $handler({ id: 'form', path: '/rules/$folder/handlers/pages/form' });
                assert.equal(modGrpFormH._baseImportPath(), '/rules/~/handlers/pages/form', 'для обычной папки $folder используется short');
                const grpLayers = await WORK.get_item(modGrpFormH._baseImportPath() + '/~/class.js');
                assert.ok(Array.isArray(grpLayers) && grpLayers.length > 0, 'form для /rules резолвится через _baseImportPath');
            }

            // 5. $data: objects с default: true и дочерним hidden object; у $virtual objects отключён, default — virtual
            const cat = await WORK.get_item('/PROJECTS/Маслоторг/Accounting/CATALOGS/Номенклатура');
            const catForm = await cat.handlers({ path: '//form', role: 'BOSS' });
            const catObjects = (catForm?.items || []).find(i => i.id === 'objects');
            assert.ok(catObjects, 'у $catalog есть представление objects из $data');
            // order глобальный и на $class: Настройки (5) первой, выше Действий (30) и Файлов (95).
            const catSys = await cat.handlers({ path: '//form/system', role: 'BOSS' });
            const catSysIds = (catSys?.items || []).map(i => i.id);
            assert.equal(catSysIds[0], 'requisites', 'у $class первая субформа Системы — Настройки (order 5)');
            assert.ok(catSysIds.indexOf('requisites') < catSysIds.indexOf('actions'), 'Настройки (5) выше Действий (30) на $class');
            assert.ok(catSysIds.indexOf('requisites') < catSysIds.indexOf('folder'), 'Настройки (5) выше Файлов (95) на $class');
            assert.equal(catObjects.default, true, 'у objects стоит default: true');
            const catObjectChild = (catObjects.items || []).find(i => i.id === 'object');
            assert.ok(catObjectChild, 'у objects есть дочернее представление object');
            assert.equal(catObjectChild.hidden, true, 'object помечен hidden: true');
            assert.equal(catObjectChild.allowTools, false);

            // 6. getIndexForPage отдаёт полный вложенный путь view_name (system/requisites)
            const html = WORK.getIndexForPage(reqHandler, WORK);
            assert.ok(html.includes('const page_handler = "form"'), 'page_handler = form');
            assert.ok(html.includes("let view = 'system/requisites'"), 'view_name = system/requisites');

            // 7. Плагины /PLUGINS ($domain с groupByCategory, form/system → установка MCP), модели ($provider/$ai), $mcp, Local (models+training) и 4-цветный статус
            const pluginsRoot = await WORK.get_item('/PLUGINS');
            const pluginsInfo = await pluginsRoot.info({ deep: 1, tree: 'main' });
            const pluginIds = (pluginsInfo.items || []).map(i => i.id);
            for (const id of ['DuckDuckGo', '2GIS', '1C', 'Accounting']) {
                assert.ok(pluginIds.includes(id), `/PLUGINS в главном дереве содержит плагин «${id}»`);
                const plugItem = pluginsInfo.items.find(i => i.id === id);
                assert.equal(plugItem?.type, '$plugin', `«${id}» — плагин ($plugin)`);
            }
            const pluginsSysIds = ((await pluginsRoot.handlers({ path: '//form/system', role: 'BOSS' }))?.items || []).map(i => i.id);
            assert.ok(pluginsSysIds.includes('mcp'), 'на /PLUGINS есть «Установка MCP»');

            // Local: form имеет component (фикс 1.0.92), system содержит «Установка моделей» и «Дообучение», без облачного ai
            const localProv = await WORK.get_item('/MODELS/Local');
            const rawLocalForm = await localProv.get_item('/~/handlers/pages/form');
            const localFormH = Array.isArray(rawLocalForm) ? rawLocalForm.at(-1) : rawLocalForm;
            assert.ok(/component\s*:/.test(await localFormH.load()), 'form на Local собирает компонент work-form (фикс 1.0.92)');
            const localSys = await localProv.handlers({ path: '//form/system', role: 'BOSS' });
            const localSysIds = (localSys?.items || []).map(i => i.id);
            assert.ok(localSysIds.includes('models'), 'Local/system содержит models (Установка моделей)');
            assert.ok(localSysIds.includes('training'), 'Local/system содержит training (Дообучение)');
            assert.ok(!localSysIds.includes('ai'), 'у Local облачная вкладка ai отключена (enabled: false)');

            // Облачный $provider (разворачивается из пресета): Провайдер и модели, статус gray (нет ключа)
            const { scaffoldProviderOnDiskSync } = await import('../sources/modules/trainer/index.js');
            scaffoldProviderOnDiskSync({ rootDir: tmpRoot, providerId: 'GigaChat', presetId: 'GigaChat', includeDefaultModels: true });
            const modelsDom = await WORK.get_item('/MODELS');
            modelsDom.reset();
            const giga = await WORK.get_item('/MODELS/GigaChat');
            const gigaInfo = await giga.info({ deep: 0 });
            assert.equal(gigaInfo.moduleStatus, 'gray', 'ненастроенный облачный провайдер имеет статус gray');
            const gigaSysIds = ((await giga.handlers({ path: '//form/system', role: 'BOSS' }))?.items || []).map(i => i.id);
            assert.ok(!gigaSysIds.includes('ai'), 'у облачного $provider вкладка ai удалена');

            // Плагины с mcp: true (2GIS, 1C) vs обычный $plugin (DuckDuckGo)
            const mod2gis = await WORK.get_item('/PLUGINS/2GIS');
            assert.equal(mod2gis.type, '$plugin');
            assert.equal(mod2gis.DATA?.mcp, true, '2GIS — MCP-плагин (mcp: true)');
            const mod1c = await WORK.get_item('/PLUGINS/1C');
            assert.equal(mod1c.type, '$plugin');
            assert.equal(mod1c.DATA?.mcp, true, '1C — MCP-плагин (mcp: true)');
            assert.equal((await mod1c.info({ deep: 0 })).moduleStatus, 'gray', 'ненастроенный 1C имеет статус gray');
            const modDdg = await WORK.get_item('/PLUGINS/DuckDuckGo');
            assert.equal(modDdg.type, '$plugin');
            assert.notEqual(modDdg.DATA?.mcp, true, 'обычный плагин DuckDuckGo не помечен mcp: true');

            // 4-цветный статус: green -> red (ошибка коннекта) -> yellow (выключен вручную)
            const { evaluateModuleStatusSync, reportModuleConnect, clearModuleConnectState } = await import('../sources/server/class/module-status.js');
            const ddg = await WORK.get_item('/PLUGINS/DuckDuckGo');
            await ddg.init;
            clearModuleConnectState(ddg.path);
            assert.equal(evaluateModuleStatusSync(ddg, { localEnabled: true }).status, 'green', 'готовый DuckDuckGo = green');
            assert.equal(evaluateModuleStatusSync(ddg, { localEnabled: false }).status, 'yellow', 'выключенный чекбоксом DuckDuckGo = yellow');
            reportModuleConnect(ddg.path, false, 'timeout');
            assert.equal(evaluateModuleStatusSync(ddg, { localEnabled: true }).status, 'red', 'при обрыве связи DuckDuckGo = red');
            clearModuleConnectState(ddg.path);

            // Навыки (skills) живут внутри system/agent у $project / $structure
            const orgAgent = (orgSys?.items || []).find(i => i.id === 'agent');
            assert.ok((orgAgent?.items || []).some(i => i.id === 'skills'), 'у $project в system/agent есть вкладка skills (Навыки)');
            if (userList.length) {
                const uSys = await userList[0].handlers({ path: '//form/system', role: 'BOSS' });
                assert.ok(!(uSys?.items || []).some(i => i.id === 'skills'), 'у $user вкладка skills верхнего уровня отключена');
            }

            // 8. Домен /PROJECTS скрыт для пользователя без ролей (/USERS открыт для самопрофиля и DM с супер-боссом, /PLUGINS скрыт); паспорт проекта не пишет устаревшие ROLES
            const unassignedParams = { session: { uid: 'u_unassigned_999', $user: { id: 'u_unassigned_999', path: '/USERS/u_unassigned_999', type: '$user' } } };
            const projectsRoot = await WORK.get_item('/PROJECTS');
            assert.equal(await projectsRoot.allowAccess(unassignedParams), false, '/PROJECTS не виден пользователю без ролей ни в одном проекте');
            assert.equal(await pluginsRoot.allowAccess(unassignedParams), false, '/PLUGINS скрыт для пользователя без ролей');
            assert.equal(await usersDir.allowAccess(unassignedParams), true, '/USERS доступен вошедшему пользователю для самопрофиля и DM с супер-боссом');

            const { buildBasePassportClassJs, buildProjectPassportClassJs, buildTemplateDepartments } = await import('../sources/server/class/base-template.js');
            assert.ok(!buildBasePassportClassJs({ id: 'TestOrg', preset: 'standard', bossUid: 'U1' }).includes('ROLES'), 'buildBasePassportClassJs не пишет ROLES в $project');
            assert.ok(!buildProjectPassportClassJs({ id: 'TestPrj', preset: 'standard', bossUid: 'U1' }).includes('ROLES'), 'buildProjectPassportClassJs не пишет ROLES в $project');
            assert.ok(!JSON.stringify(buildTemplateDepartments('TestOrg')).includes('"USERS":["USERS"]'), 'buildTemplateDepartments не добавляет USERS: ["USERS"] по умолчанию');
        }
        finally {
            globalThis.WORK = prevWork;
            process.chdir(prevCwd);
            const { closeIndexDb } = await import('../sources/host/index-db.js');
            closeIndexDb();
            if (!gigaExisted) {
                try { fs.rmSync(gigaDir, { recursive: true, force: true }); } catch { /* ignore */ }
            }
            try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* занято на Windows */ }
        }
    });
});
