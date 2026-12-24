/**
 * Флаги строки дерева, которые сервер отдаёт сразу в данных элемента,
 * чтобы клиент не ходил за ними запросами на каждую строку:
 * roleIds (uid ролей) и hasItems у вложенных в info с глубиной.
 */
import '../sources/reactor.js';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { $server } from '../sources/server/server.js';
import { closeIndexDb } from '../sources/host/index-db.js';

const ADMIN = 'FA000000000001', BOSS = 'FB000000000001', USER1 = 'FU000000000001', USER2 = 'FU000000000002';
let tmp, prev;

function write(rel, content) {
    const full = path.join(tmp, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, 'utf-8');
}

before(async () => {
    prev = process.cwd();
    tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'work-flags-'));
    write('$server/class.js', `export default { label: 'WORK', '#security': { BOSS: '${ADMIN}' } }`);
    for (const p of ['$server/$folder', '$server/$folder/$class', '$server/$folder/$file'])
        write(p + '/class.js', 'export default {}');
    for (const uid of [ADMIN, BOSS, USER1, USER2])
        write(`USERS/${uid}/$user/class.js`, `export default { label: '${uid}' }`);
    write('$server/$folder/$class/$structure/class.js', `export default { isStructure: true }`);
    write('$server/$folder/$class/$structure/$project/class.js', `export default { isProject: true }`);
    write('$server/$folder/$class/$structure/$role/class.js', `export default { isRole: true }`);
    write('WITH_PROJ/$project/class.js', `export default { label: 'Проект', '#security': { BOSS: '${BOSS}' } }`);
    write('WITH/$role/class.js', `export default { label: 'С описанием', '#security': { USERS: ['${USER1}'] } }`);
    write('WITH/$role/readme.md', '# описание');
    write('GUEST_ROLE/$role/class.js', `export default { label: 'Гостевая', '#security': { USERS: ['GUESTS'] } }`);
    write('WITHOUT/$class/class.js', `export default { label: 'Без описания' }`);
    write('PLAIN/doc/readme.MD', '# в папке');
    write('PLAIN/empty/note.txt', 'x');
    write('PLAIN/$class/class.js', `export default { label: 'Папки' }`);
    process.chdir(tmp);
    globalThis.WORK = new $server();
});

after(async () => {
    await new Promise(r => setTimeout(r, 300));
    closeIndexDb();
    process.chdir(prev);
    try { await fsp.rm(tmp, { recursive: true, force: true }); } catch { /* windows */ }
});

describe('флаги строки дерева', () => {
    it('readme_merged: свой слой, иначе ближайший непустой по ~', async () => {
        const withR = await WORK.get_item('/WITH');
        const without = await WORK.get_item('/WITHOUT');
        const own = await withR.readme_merged({});
        assert.ok(own.text.includes('описание'), 'свой слой');
        assert.ok(String(own.path).endsWith('readme.md'), 'путь файла: ' + own.path);
        const parent = await without.readme_merged({});
        assert.equal(typeof parent.text, 'string');
    });

    it('roleIds: uid по ролям, литерал GUESTS отброшен; без назначений — пустые массивы', async () => {
        const withProj = await WORK.get_item('/WITH_PROJ');
        const withR = await WORK.get_item('/WITH');
        const guestR = await WORK.get_item('/GUEST_ROLE');
        const without = await WORK.get_item('/WITHOUT');
        assert.deepEqual((await withProj.info({})).roleIds, { BOSS: [BOSS] });
        assert.deepEqual((await withR.info({})).roleIds, { BOSS: [], USER: [USER1] });
        assert.deepEqual((await guestR.info({})).roleIds, { BOSS: [] });
        assert.deepEqual((await without.info({})).roleIds, { BOSS: [] });
        const root = await WORK.get_item('/');
        const list = JSON.parse(JSON.stringify(await root.items));
        assert.deepEqual(list.find(i => i.id === 'WITH').roleIds.USER, [USER1], 'в списке @items');
    });

    it('корень WORK ($server — тоже наследник $structure) отдаёт для строки дерева BOSS и hasSecurity', async () => {
        const root = await WORK.get_item('/');
        const info = await root.info({});
        assert.deepEqual(info.roleIds.BOSS, [ADMIN], 'BOSS корня виден в данных строки');
        assert.equal(info.hasSecurity, true, 'ветка назначений #security есть у корня');
    });

    it('info deep: у вложенных hasItems совпадает с реальными items, у корня — по своему списку', async () => {
        const root = await WORK.get_item('/');
        const res = await root.info({ deep: 2 });
        assert.equal(res.hasItems, true);
        const walk = async (node) => {
            const item = await WORK.get_item(node.path || '/');
            const real = ((await item.items) || []).length > 0;
            assert.equal(node.hasItems, real, node.path);
            for (const c of node.items || [])
                await walk(c);
        };
        for (const c of res.items)
            await walk(c);
        const plain = res.items.find(i => i.id === 'PLAIN');
        assert.ok(Array.isArray(plain.items), 'класс раскрыт');
        const empty = plain.items.find(i => i.id === 'empty');
        assert.equal(empty.hasItems, true, 'папка с файлом');
        assert.equal(empty.items, undefined, 'глубина исчерпана — список не отдан');
        const without = res.items.find(i => i.id === 'WITHOUT');
        assert.deepEqual(without.items, [], 'пустой класс — пустой список');
        assert.equal(without.hasItems, false);
    });

    it('info deep без вложенного режима не добавляет hasItems (прежний ответ)', async () => {
        const withR = await WORK.get_item('/WITH');
        assert.equal('hasItems' in (await withR.info({})), false);
        assert.equal('hasItems' in (await withR.info({ hasItems: 'true' })), false, 'снаружи флаг не включить строкой');
    });

    it("branch: 'classes' — вглубь только по классам, папки одним уровнем с hasItems", async () => {
        const plain = await WORK.get_item('/PLAIN');
        const res = await plain.info({ deep: 3, branch: 'classes' });
        const doc = res.items.find(i => i.id === 'doc');
        assert.equal(doc.items, undefined, 'папка не раскрыта');
        assert.equal(doc.hasItems, true);
        const all = await plain.info({ deep: 3 });
        assert.ok(Array.isArray(all.items.find(i => i.id === 'doc').items), 'без branch — раскрыта');
    });

    it('roleIds совпадает со старым ответом users/bosses', async () => {
        const withR = await WORK.get_item('/WITH');
        const info = await withR.info({});
        assert.deepEqual((await withR.users).map(u => u.id), info.roleIds.USER);
        assert.deepEqual((await withR.bosses).map(u => u.id), info.roleIds.BOSS);
    });

    it("tree: 'main' (главное дерево среды): скрывает классы внутри $module и $project, сохраняя $provider -> $ai и корень $server", async () => {
        write('$server/$folder/$class/$structure/class.js', `export default { mainTreeChildren: ['$structure', '$project', '$project'] }`);
        write('$server/$folder/$class/$structure/$server/class.js', `export default { label: 'WORK', mainTreeChildren: null }`);
        write('PROJECTS/$domain/class.js', `export default { label: 'Организации' }`);
        write('PROJECTS/OrgA/$project/class.js', `export default { label: 'Орг А', mainTreeChildren: ['$structure', '$project', '$project'] }`);
        write('PROJECTS/OrgA/Sales/$structure/class.js', `export default { label: 'Продажи', mainTreeChildren: ['$structure', '$project', '$project'] }`);
        write('PROJECTS/OrgA/MODULES/Reg/$module/class.js', `export default { label: 'Учёт', mainTreeChildren: [] }`);
        write('PROJECTS/OrgA/MODULES/Reg/Товары/$catalog/class.js', `export default { label: 'Товары' }`);

        write('PROJECTS/$domain/class.js', `export default { label: 'Проекты' }`);
        write('PROJECTS/P1/$project/class.js', `export default { label: 'Проект 1', mainTreeChildren: [] }`);
        write('USERS/$user/class.js', `export default { label: 'Пользователи', usersContainer: true, allowTypes: '$user' }`);
        write('NODES/$node/class.js', `export default { label: 'Сеть' }`);
        write('NODES/n1/$node/class.js', `export default { label: 'Узел 1' }`);

        write('MODULES/$domain/class.js', `export default { label: 'Модули', icon: 'odant:module', color: 'magenta', mainTreeChildren: ['$folder', '$module', '$provider', '$mcp'] }`);
        write('MODULES/Reg/$module/class.js', `export default { label: 'Учёт', mainTreeChildren: [] }`);
        write('MODULES/Reg/CATALOGS/Склады/$catalog/class.js', `export default { label: 'Склады' }`);
        write('MODULES/Telegram/$module/class.js', `export default { label: 'Telegram', mainTreeChildren: [] }`);
        write('MODULES/Telegram/note.txt', 'x');

        write('CLASSES/$domain/class.js', `export default { label: 'Классы', rootSection: true, dataClassesContainer: true, allowTypes: '$catalog' }`);
        write('CLASSES/Справочники/$catalog/class.js', `export default { label: 'Справочники' }`);
        write('MODELS/$domain/class.js', `export default { label: 'Модели', icon: 'carbon:machine-learning-model', mainTreeChildren: ['$provider'] }`);
        write('MODELS/Local/$provider/class.js', `export default { label: 'Local', mainTreeChildren: ['$ai'] }`);
        write('MODELS/Local/Qwen/$ai/class.js', `export default { label: 'Qwen', mainTreeChildren: [] }`);
        write('MODELS/Local/Qwen/readme.md', '# модель');

        WORK.reset();

        const rootMain = await WORK.info({ deep: 3, branch: 'classes', tree: 'main' });
        const rootIds = (rootMain.items || []).map(i => i.id);
        for (const sec of ['PROJECTS', 'USERS', 'NODES', 'MODULES', 'MODELS'])
            assert.ok(rootIds.includes(sec), `корень WORK в главном дереве содержит ${sec} (получено: ${rootIds.join(', ')})`);

        const usersMain = rootMain.items.find(i => i.id === 'USERS');
        assert.equal(usersMain.rootSection, true, 'USERS с usersContainer получает rootSection: true');
        assert.equal(usersMain.showTreeCount, true, 'USERS получает showTreeCount: true');
        assert.equal(typeof usersMain.treeChildCount, 'number', 'USERS получает treeChildCount');
        const nodesMain = rootMain.items.find(i => i.id === 'NODES');
        assert.equal(nodesMain.rootSection, true, 'прямой класс корня (NODES) получает rootSection: true по положению');
        assert.equal(nodesMain.showTreeCount, true, 'прямой класс корня получает счётчик даже без флагов в старом class.js');
        assert.equal(rootIds.includes('CLASSES'), false, 'legacy /CLASSES скрыт из главного дерева');
        assert.ok(await WORK.get_item('/CLASSES'), 'legacy /CLASSES и его файлы не удаляются');
        const rootCount = await WORK._treeChildCount({ tree: 'main' });
        assert.equal(rootCount, rootIds.length, 'счётчик главного дерева не учитывает скрытый legacy /CLASSES');
        const systemMain = rootMain.items.find(i => i.id === 'SYSTEM');
        assert.equal(systemMain?.rootSection, true, 'SYSTEM — корневой раздел');
        assert.equal(systemMain?.showTreeCount, true, 'SYSTEM показывает счётчик');
        assert.equal(systemMain?.icon, 'carbon:settings', 'у SYSTEM единая монохромная иконка');

        const orgInRoot = rootMain.items.find(i => i.id === 'PROJECTS')?.items?.find(i => i.id === 'OrgA');
        assert.ok(orgInRoot, 'внутри PROJECTS видна OrgA');
        assert.deepEqual((orgInRoot.items || []).map(i => i.id), ['Sales'], 'при обходе от корня в OrgA видны только подразделения, без MODULES');

        const orgTree = await (await WORK.get_item('/PROJECTS/OrgA')).info({ deep: 2, tree: 'main' });
        assert.equal(orgTree.mainTree, true);
        assert.deepEqual(orgTree.items.map(i => i.id), ['Sales'], 'в главном дереве $project видны только подразделения, без MODULES');

        const modRoot = await (await WORK.get_item('/MODULES')).info({ deep: 3, tree: 'main' });
        assert.equal(modRoot.icon, 'odant:module', 'домен /MODULES имеет иконку odant:module');
        assert.equal(modRoot.color, 'magenta', 'домен /MODULES имеет color: magenta');
        const regInMain = modRoot.items.find(i => i.id === 'Reg');
        assert.ok(regInMain, 'сам $module виден в /MODULES');
        assert.equal(regInMain.hasItems, false, 'в главном дереве у $module нет вложенных классов (hasItems=false)');
        assert.deepEqual(regInMain.items, [], 'в главном дереве у $module дети не отдаются');

        const regFull = await (await WORK.get_item('/MODULES/Reg')).info({ deep: 2 });
        assert.ok(regFull.items.some(i => i.id === 'CATALOGS'), 'без tree=main (для form/system) классы модуля видны');

        const modelsRoot = await (await WORK.get_item('/MODELS')).info({ deep: 3, tree: 'main' });
        const localProv = modelsRoot.items.find(i => i.id === 'Local');
        assert.ok(localProv && localProv.hasItems === true, 'провайдер $provider раскрывается в главном дереве');
        const qwen = localProv.items.find(i => i.id === 'Qwen');
        assert.ok(qwen && qwen.hasItems === false, 'модели $ai видны внутри $provider как конечные листья');

        const tg = modRoot.items.find(i => i.id === 'Telegram');
        assert.ok(tg && tg.hasItems === false, 'в /MODULES модули-коннекторы видны, но их внутренние файлы не раскрываются');
    });

    it('extractStubClassJsSync сохраняет названия счетов/субсчетов и repairProjectModuleStubLabelsSync лечит старые проекты', async () => {
        const { extractStubClassJsSync, scaffoldModuleTreeSync, repairProjectModuleStubLabelsSync } = await import('../sources/server/class/scaffold.js');
        write('MODULES/Reg2/$module/class.js', `export default { label: 'Учётный регистр', icon: 'odant:module' }`);
        write('MODULES/Reg2/CATALOGS/$catalog/class.js', `export default { label: 'Справочники' }`);
        write('MODULES/Reg2/REGISTER/$register/class.js', `export default { label: 'Журнал проводок' }`);
        write('MODULES/Reg2/REGISTER/10/$account/class.js', `export default { label: '10 Материалы' }`);
        write('MODULES/Reg2/REGISTER/10/01/$account/class.js', `export default { label: '10.01 Сырьё и материалы' }`);

        const stub10 = extractStubClassJsSync(path.join(tmp, 'MODULES/Reg2/REGISTER/10/$account/class.js'), '10', false, '/MODULES/Reg2/REGISTER/10');
        assert.match(stub10, /label:\s*'10 Материалы'/);
        const stub1001 = extractStubClassJsSync(path.join(tmp, 'MODULES/Reg2/REGISTER/10/01/$account/class.js'), '01', false, '/MODULES/Reg2/REGISTER/10/01');
        assert.match(stub1001, /label:\s*'10\.01 Сырьё и материалы'/);

        // Эмулируем старый сломанный проект с затёртыми label === id прямо в папке проекта
        write('PROJECTS/OldOrg/$project/class.js', `export default { label: 'Старый проект' }`);
        write('PROJECTS/OldOrg/Reg2/$plugin/class.js', `export default { label: 'Учётный регистр', ancestor: '/PLUGINS/Reg2' }`);
        write('PROJECTS/OldOrg/Reg2/REGISTER/$register/class.js', `export default { label: 'REGISTER', ancestor: '/PLUGINS/Reg2/REGISTER' }`);
        write('PROJECTS/OldOrg/Reg2/REGISTER/10/$account/class.js', `export default { label: '10', ancestor: '/PLUGINS/Reg2/REGISTER/10' }`);
        write('PROJECTS/OldOrg/Reg2/REGISTER/10/01/$account/class.js', `export default { label: '01', ancestor: '/PLUGINS/Reg2/REGISTER/10/01' }`);
        write('PLUGINS/Reg2/$plugin/class.js', `export default { label: 'Учётный регистр', icon: 'odant:module' }`);
        write('PLUGINS/Reg2/CATALOGS/$catalog/class.js', `export default { label: 'Справочники' }`);
        write('PLUGINS/Reg2/REGISTER/$register/class.js', `export default { label: 'Журнал проводок' }`);
        write('PLUGINS/Reg2/REGISTER/10/$account/class.js', `export default { label: '10 Материалы' }`);
        write('PLUGINS/Reg2/REGISTER/10/01/$account/class.js', `export default { label: '10.01 Сырьё и материалы' }`);

        const fixed = repairProjectModuleStubLabelsSync(tmp);
        assert.equal(fixed, 3, 'восстановлены label для REGISTER, 10 и 10/01');
        assert.match(fs.readFileSync(path.join(tmp, 'PROJECTS/OldOrg/Reg2/REGISTER/10/$account/class.js'), 'utf-8'), /label:\s*'10 Материалы'/);
        assert.match(fs.readFileSync(path.join(tmp, 'PROJECTS/OldOrg/Reg2/REGISTER/10/01/$account/class.js'), 'utf-8'), /label:\s*'10\.01 Сырьё и материалы'/);

        // И новый scaffoldModuleTreeSync сразу кладёт правильные названия
        const dstMod = path.join(tmp, 'PROJECTS/OldOrg/Reg2Fresh');
        scaffoldModuleTreeSync(path.join(tmp, 'PLUGINS/Reg2'), dstMod, '/PLUGINS/Reg2');
        assert.match(fs.readFileSync(path.join(dstMod, 'CATALOGS/$catalog/class.js'), 'utf-8'), /label:\s*'Справочники'/);
        assert.match(fs.readFileSync(path.join(dstMod, 'REGISTER/10/01/$account/class.js'), 'utf-8'), /label:\s*'10\.01 Сырьё и материалы'/);

        // Старые проектные копии-заглушки без/с битым ancestor восстанавливают ссылку на корневой плагин,
        // сохраняя локальные label/disabled; файлы с собственной METADATA не трогаются.
        const { repairProjectModuleStubAncestorsSync } = await import('../sources/server/class/scaffold.js');
        write('PLUGINS/NewPlug/$plugin/class.js', `export default { label: 'Новый плагин', METADATA: { STATIC: [{ id: 'apiKey', isSecret: true }] } }`);
        write('PROJECTS/OldOrg/NewPlug/$plugin/class.js', `export default {\n    version: 0,\n    label: 'Новый плагин (проект)',\n    disabled: false,\n}`);
        write('PLUGINS/BrokenPlug/$plugin/class.js', `export default { label: 'Сломанный плагин' }`);
        write('PROJECTS/OldOrg/BrokenPlug/$plugin/class.js', `export default { label: 'Сломанный проект', ancestor: '/PLUGINS/NoSuchPlug', disabled: false }`);
        write('PLUGINS/CustomPlug/$plugin/class.js', `export default { label: 'Свой плагин' }`);
        write('PROJECTS/OldOrg/CustomPlug/$plugin/class.js', `export default { label: 'Свой проект', METADATA: { STATIC: [{ id: 'own', type: 'String' }] } }`);

        const fixedAnc = repairProjectModuleStubAncestorsSync(tmp);
        assert.ok(fixedAnc >= 2, `восстановлен ancestor у двух заглушек (${fixedAnc})`);
        const newPlugStub = fs.readFileSync(path.join(tmp, 'PROJECTS/OldOrg/NewPlug/$plugin/class.js'), 'utf-8');
        assert.match(newPlugStub, /ancestor:\s*'\/PLUGINS\/NewPlug'/, 'заглушке без ancestor добавлена ссылка на корневой плагин');
        assert.match(newPlugStub, /label:\s*'Новый плагин \(проект\)'/, 'локальный label сохранён');
        assert.match(newPlugStub, /disabled:\s*false/, 'локальный disabled сохранён');
        const brokenStub = fs.readFileSync(path.join(tmp, 'PROJECTS/OldOrg/BrokenPlug/$plugin/class.js'), 'utf-8');
        assert.match(brokenStub, /ancestor:\s*'\/PLUGINS\/BrokenPlug'/, 'битый ancestor исправлен на корневой плагин');
        assert.match(brokenStub, /label:\s*'Сломанный проект'/, 'label битой заглушки сохранён');
        const customStub = fs.readFileSync(path.join(tmp, 'PROJECTS/OldOrg/CustomPlug/$plugin/class.js'), 'utf-8');
        assert.equal(/ancestor\s*:/.test(customStub), false, 'файл с собственной METADATA считается самостоятельным и не трогается');
    });
});
