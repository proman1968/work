import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

describe('Структура: порядок, изоляция плагинов, свойства и LINKS', () => {
    it('плагины не заражаются ветками $structure, показывают «Настройки» и medium-иконку; порядок и LINKS единообразны', async () => {
        await import('../sources/reactor.js');
        globalThis.ODA ??= function () {};
        const { $server } = await import('../sources/server/server.js');
        const { createDemoWorkRoot } = await import('./helpers/demo-org.js');
        const { structureItemRank } = await import('../sources/server/class/structure-order.js');
        const prevWork = globalThis.WORK;
        const prevCwd = process.cwd();
        const tmpRoot = createDemoWorkRoot(['Маслоторг']);
        process.chdir(tmpRoot);
        globalThis.WORK = new $server();
        try {
            // Ветки $folder/$class/$structure/... не меняют метаданные самого $plugin.
            for (const pid of ['landing', 'licensing', 'support']) {
                const p = await WORK.get_item('/PLUGINS/' + pid);
                assert.equal(p.type, '$plugin');
                assert.equal(p.DATA?.iconSize, 'medium', `${pid}: iconSize из корневого $plugin/class.js`);
                assert.notEqual(p.DATA?.isServer, true, `${pid}: ветка $structure/$server не меняет $plugin`);
                assert.notEqual(p.DATA?.isUser, true, `${pid}: ветка $structure/$user не меняет $plugin`);
                assert.notEqual(p.DATA?.isStructure, true, `${pid}: ветка $structure не меняет $plugin`);
                assert.equal((await p.info({ deep: 0 })).iconSize, 'medium', `${pid}: info.iconSize = medium`);
                const pSys = (await p.handlers({ path: '//form/system', role: 'BOSS' }))?.items || [];
                assert.ok(pSys.some(i => i.id === 'requisites'), `${pid}: в «Структуре» есть «Настройки»`);
                // order — общее правило очередности (плоско order → label): Настройки (5) первой,
                // выше Действий (30) и Файлов (95) из базовой группы $folder.
                assert.equal(pSys[0]?.id, 'requisites', `${pid}: «Настройки» (order 5) — первая субформа Системы`);
                assert.equal(pSys[0]?.label, 'Настройки', `${pid}: единый ярлык «Настройки» у requisites плагина`);
            }
            // Собственные ветки плагина доступны через его `~`, но их class.js не подмешивает метаданные типов точки.
            const landing = await WORK.get_item('/PLUGINS/landing');
            const landingPage = await landing.get_item('~/handlers/pages/landing');
            assert.ok(landingPage, 'у landing в ~ доступна собственная страница pages/landing');
            const landingSkill = await landing.get_item('~/ai/skills/odant-product/SKILL.md');
            assert.ok(landingSkill, 'у landing в ~ доступен навык консультанта odant-product');

            // publicUrl — единственное объявление у корня WORK.
            const rootStatic = (await WORK.import())?.METADATA?.STATIC || [];
            assert.ok(rootStatic.some(f => f.id === 'publicUrl'), 'publicUrl в STATIC корня');
            const serverTypeSrc = fs.readFileSync(path.resolve('$server/$folder/$class/$structure/$server/class.js'), 'utf-8');
            assert.ok(!/id:\s*['"]publicUrl['"]/.test(serverTypeSrc), 'в типизаторе $server нет дубля publicUrl');

            // Канонический порядок: плагины (0) → данные (1) → роли (2) → проекты/структуры (3) → остальное.
            assert.equal(structureItemRank({ type: '$plugin', DATA: { category: 'X' } }), 0);
            assert.equal(structureItemRank({ type: '$catalog', DATA: { objects: true } }), 1);
            assert.equal(structureItemRank({ type: '$struct', DATA: { createKind: 'struct' } }), 1);
            assert.equal(structureItemRank({ type: '$role', DATA: { isRole: true, isStructure: true } }), 2);
            assert.equal(structureItemRank({ type: '$project', DATA: { isProject: true, isStructure: true } }), 3);
            assert.equal(structureItemRank({ DATA: { usersContainer: true, isStructure: true } }), 4);

            const org = await WORK.get_item('/PROJECTS/Маслоторг');
            const st = await org.structure_tree({ depth: 1, session: { $user: WORK } });
            const kids = st?.root?.children || [];
            assert.ok(kids.length > 3, 'structure_tree отдаёт дочерние строки');
            const ranks = [];
            for (const ch of kids) {
                assert.equal(typeof ch.structureRank, 'number', 'structure_tree отдаёт structureRank узла');
                ranks.push(ch.structureRank);
            }
            for (let i = 1; i < ranks.length; i++)
                assert.ok(ranks[i - 1] <= ranks[i], `порядок структуры не убывает по рангу: ${ranks.join(',')}`);
            assert.equal(ranks[0], 0, 'первыми идут плагины');
            assert.ok(ranks.includes(1), 'есть данные');
            assert.ok(ranks.indexOf(1) < ranks.indexOf(2), 'данные выше ролей');
            assert.ok(!ranks.includes(3) || ranks.indexOf(2) < ranks.indexOf(3), 'роли выше подпроектов (канон)');

            const info = await (await WORK.get_item('/PLUGINS/landing')).info({ deep: 0 });
            assert.equal(info.structureRank, 0, 'info отдаёт structureRank для клиента');

            // LINKS роли ведёт только по рабочим классам (без плагинов).
            const role = await WORK.get_item('/PROJECTS/Маслоторг/sales');
            const ra = await role.role_access_info({ session: { $user: WORK } });
            const walk = (nodes, out = []) => {
                for (const n of Array.isArray(nodes) ? nodes : []) {
                    if (n?.path) out.push(n.path);
                    walk(n?.children, out);
                }
                return out;
            };
            const treePaths = walk(ra.parentTree);
            assert.ok(treePaths.some(p => p.includes('/CATALOGS')), 'в LINKS есть рабочий класс данных');
            assert.ok(!treePaths.some(p => /\/Accounting$/.test(p) || p.includes('/PLUGINS/')), 'плагины не входят в LINKS');

            // Клиентская копия классификации сортировки удалена; используется серверный ранг.
            const stHandlerSrc = fs.readFileSync(path.resolve('$server/$folder/$class/handlers/pages/form/system/structure/$handler/class.js'), 'utf-8');
            assert.ok(!stHandlerSrc.includes('structureSortRank'), 'клиентская копия structureSortRank удалена');
            assert.ok(stHandlerSrc.includes('structureRank'), 'клиент читает структуру ранга с сервера');

            // Подписи меню: explorer → «Проводник», страницы без лишнего «WORK».
            const explorerSrc = fs.readFileSync(path.resolve('$server/$folder/$class/$structure/handlers/pages/explorer/$handler/class.js'), 'utf-8');
            assert.match(explorerSrc, /label:\s*['"]Проводник['"]/, 'explorer подписан «Проводник»');
            const mpHandlerSrc = fs.readFileSync(path.resolve('PLUGINS/marketplace/$plugin/$folder/$class/$structure/$server/handlers/pages/marketplace/$handler/class.js'), 'utf-8');
            assert.match(mpHandlerSrc, /label:\s*['"]Маркетплейс['"]/, 'страница маркетплейса в меню — «Маркетплейс»');
            const landingHandlerSrc = fs.readFileSync(path.resolve('PLUGINS/landing/$plugin/$folder/$class/$structure/$server/handlers/pages/landing/$handler/class.js'), 'utf-8');
            assert.match(landingHandlerSrc, /label:\s*['"]Лендинг['"]/, 'страница лендинга в меню — «Лендинг»');

            // Копия 1С в проекте наследует секретные STATIC-поля и хранит их в своём #system/class.js.
            await org.create({
                type: '$plugin', id: '1C', label: '1С:Предприятие (MCP OData)',
                ancestor: '/PLUGINS/1C', session: { uid: 'U1' },
            });
            const copy1c = await WORK.get_item('/PROJECTS/Маслоторг/1C');
            const copyData = await copy1c.import();
            const copyStatic = copyData?.METADATA?.STATIC || [];
            for (const fid of ['url', 'login', 'password'])
                assert.ok(copyStatic.some(f => f.id === fid && f.isSecret === true), `копия 1С наследует секретное поле ${fid}`);
            await copy1c.save({
                session: { uid: 'U1' },
                post: JSON.stringify({
                    url: 'https://1c.example.com/base/ru_RU/',
                    login: 'Бухгалтер',
                    password: 'copy-1c-password',
                }),
            });
            const copyOpenSrc = fs.readFileSync(path.join(copy1c.meta_folder.real_dir, 'class.js'), 'utf-8');
            assert.ok(!copyOpenSrc.includes('copy-1c-password'), 'секрет копии не попадает в открытый class.js');
            const copySecretSrc = fs.readFileSync(path.join(copy1c.meta_folder.real_dir, '#system', 'class.js'), 'utf-8');
            assert.match(copySecretSrc, /copy-1c-password/, 'секрет копии хранится в #system/class.js копии');
        }
        finally {
            globalThis.WORK = prevWork;
            process.chdir(prevCwd);
            const { closeIndexDb } = await import('../sources/host/index-db.js');
            closeIndexDb();
            try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* ignore */ }
        }
    });
});
