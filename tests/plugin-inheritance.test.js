/**
 * Наследование слоёв активных плагинов (`$plugin/$folder/...`) в `~` точки:
 *  - `/PLUGINS` монтируется к `$server/$folder` и наследуется вниз, пока не выключен;
 *  - плагины проекта действуют в `$project` и ниже, копия с `ancestor` перекрывает `disabled` оригинала;
 *  - плагины включаются только на уровне `/PLUGINS` и `$project`, а все дочерние `$role`
 *    наследуют активные плагины своего проекта автоматически (LINKS роли — только на классы);
 *  - проект сильнее своих плагинов, одноимённые контейнеры плагинов сливаются, `pluginPath` и группа `plugins`;
 *  - новые подтипы плагинов попадают в `allowed_child_types`/`type_chain`; `getPlugin(id)` находит активный плагин;
 *  - `ai/` из `$plugin/$folder/.../ai` наследуется через `~`.
 */
import '../sources/reactor.js';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { $server } from '../sources/server/server.js';
import { $class } from '../sources/server/class.js';
import { $folder } from '../sources/server/folder.js';
import { readMetaClassPropsSync } from '../sources/server/class/scaffold.js';
import { closeIndexDb } from '../sources/host/index-db.js';
import { closeDataDb } from '../sources/data/db.js';

const ADMIN = 'SA000000000001', U1 = 'SN000000000001';
let tmp, prev;
const as = uid => ({ session: { uid, principal: { kind: 'user', id: uid } } });

function write(rel, content) {
    const full = path.join(tmp, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, 'utf-8');
}

function formHandler(label, extra = '') {
    return `export default { label: ${JSON.stringify(label)}, order: 10, ${extra} };\n`;
}

/** Найти узел `$handler` в дереве handlers (по id, рекурсивно). */
function findNode(node, id) {
    if (!node || typeof node !== 'object')
        return null;
    if (node.id === id)
        return node;
    for (const ch of node.items || []) {
        const hit = findNode(ch, id);
        if (hit)
            return hit;
    }
    return null;
}

function collectNodes(node, out = []) {
    if (!node || typeof node !== 'object')
        return out;
    out.push(node);
    for (const ch of node.items || [])
        collectNodes(ch, out);
    return out;
}

before(async () => {
    prev = process.cwd();
    delete process.env.WORK_DEV;
    tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'work-plugin-inheritance-'));
    write('$server/class.js', `export default { label: 'WORK', '#security': { BOSS: '${ADMIN}' } }`);
    for (const p of ['$server/$folder', '$server/$folder/$class', '$server/$folder/$file'])
        write(p + '/class.js', 'export default {}');
    write('$server/$folder/$class/$structure/class.js', 'export default { isStructure: true, iconSize: "large" }');
    write('$server/$folder/$class/$structure/$project/class.js', 'export default { isProject: true, db: true }');
    write('$server/$folder/$class/$structure/$role/class.js', 'export default { isRole: true }');
    write('$server/$folder/$class/$data/class.js', 'export default {}');
    write('$server/$folder/$class/$data/$catalog/class.js', 'export default { label: "Справочник" }');
    write('$server/$folder/$class/$structure/$server/class.js', 'export default { label: "Сервер" }');
    write('$server/$folder/$class/$plugin/class.js', 'export default { label: "Плагин", iconSize: "medium" }');
    write('$server/$folder/$class/$handler/class.js', 'export default { label: "Обработчик" }');
    // Базовая форма и её более специфичное переопределение на $server: шаблонный слой плагина
    // не должен перекрывать унаследованной копией более специфичный слой типа точки.
    write('$server/$folder/$class/$structure/handlers/pages/form/base-form/$handler/class.js',
        formHandler('Базовая форма'));
    write('$server/$folder/$class/$structure/$server/handlers/pages/form/base-form/$handler/class.js',
        `export default { label: 'Серверная форма', allowUse: true };\n`);
    for (const uid of [ADMIN, U1])
        write(`USERS/${uid}/$user/class.js`, `export default { label: '${uid}' }`);

    // /PLUGINS: активный плагин с формой и ai/, спящий плагин, общедоступный плагин, плагин с новым подтипом
    write('PLUGINS/ActiveP/$plugin/class.js', `export default { label: 'ActiveP', order: 20 }`);
    write('PLUGINS/ActiveP/$plugin/$folder/$class/$structure/handlers/pages/form/shared-admin/$handler/class.js',
        formHandler('Админка ActiveP', "layout: 'sidebar',"));
    write('PLUGINS/ActiveP/$plugin/$folder/$class/$structure/handlers/pages/form/active-form/$handler/class.js',
        formHandler('Форма ActiveP'));
    write('PLUGINS/ActiveP/$plugin/$folder/$class/$structure/ai/AGENT.md',
        '---\nname: active-p-agent\ndescription: Эксперт ActiveP\n---\nТы эксперт ActiveP.');
    write('PLUGINS/ActiveP/$plugin/ai/AGENT.md',
        '---\nname: active-p-self\ndescription: Собственный эксперт плагина\n---\nТолько для ask_agent плагина.');

    write('PLUGINS/SleepP/$plugin/class.js', `export default { label: 'SleepP', disabled: true }`);
    write('PLUGINS/SleepP/$plugin/$folder/$class/$structure/handlers/pages/form/sleep-form/$handler/class.js',
        formHandler('Форма SleepP'));

    write('PLUGINS/PublicP/$plugin/class.js', `export default { label: 'PublicP', allowAllUsers: true }`);
    write('PLUGINS/PublicP/$plugin/$folder/$class/$structure/handlers/pages/form/public-form/$handler/class.js',
        formHandler('Общедоступная форма'));

    write('PLUGINS/NewTypes/$plugin/class.js', `export default { label: 'NewTypes', order: 5 }`);
    write('PLUGINS/NewTypes/$plugin/$folder/$class/$data/$catalog/$custom/class.js',
        `export default { label: 'Свой справочник', $public: { form: 'objects' } }`);

    // Проект P и его собственные плагины/роли/данные
    write('PROJECTS/P/$project/class.js', `export default { label: 'Проект P', isProject: true, db: true }`);
    // Проект переопределяет форму плагина (проект сильнее плагинов)
    write('PROJECTS/P/$project/handlers/pages/form/active-form/$handler/class.js',
        formHandler('Форма ActiveP (переопределена проектом)'));
    write('PROJECTS/P/OwnP/$plugin/class.js', `export default { label: 'OwnP', order: 10 }`);
    write('PROJECTS/P/OwnP/$plugin/$folder/$class/$structure/handlers/pages/form/shared-admin/own-sub/$handler/class.js',
        formHandler('Своя субформа OwnP'));
    write('PROJECTS/P/OwnP/$plugin/$folder/$class/$structure/handlers/pages/form/own-form/$handler/class.js',
        formHandler('Форма OwnP'));
    write('PROJECTS/P/CopySleep/$plugin/class.js',
        `export default { label: 'CopySleep', ancestor: '/PLUGINS/SleepP', disabled: false }`);
    write('PROJECTS/P/RoleOwn/$role/class.js', `export default {
        label: 'RoleOwn',
        '#security': { USERS: ['${U1}'], LINKS: [{ id: '/PROJECTS/P/OwnP', access: 'write' }] },
    }`);
    write('PROJECTS/P/RoleEmpty/$role/class.js', `export default {
        label: 'RoleEmpty',
        '#security': { USERS: ['${U1}'], LINKS: [] },
    }`);
    write('PROJECTS/P/RoleSub/$role/class.js', `export default { label: 'RoleSub', '#security': { LINKS: [] } }`);
    write('PROJECTS/P/RoleOwn/RoleSub/$role/class.js', `export default { label: 'RoleSub' }`);
    write('PROJECTS/P/Data1/$catalog/class.js', `export default { label: 'Данные проекта', METADATA: { FIELDS: [{ id: 'name', required: true }] } }`);

    process.chdir(tmp);
    globalThis.WORK = new $server();
    await globalThis.WORK.init;
});

after(async () => {
    await new Promise(r => setTimeout(r, 200));
    try { await closeDataDb(); } catch { /* ignore */ }
    try { closeIndexDb(); } catch { /* ignore */ }
    process.chdir(prev);
    try { await fsp.rm(tmp, { recursive: true, force: true }); } catch { /* windows */ }
});

describe('слои активных плагинов', () => {
    it('корень: активный плагин из /PLUGINS даёт формы, спящий disabled: true — нет', async () => {
        const rootForm = await WORK.handlers({ path: '//form', role: 'BOSS' });
        const nodes = collectNodes(rootForm);
        const active = nodes.find(n => n.id === 'active-form');
        assert.ok(active, 'форма active-form из активного /PLUGINS/ActiveP видна на корне WORK');
        assert.equal(active.pluginPath, '/PLUGINS/ActiveP', 'форма помечена pluginPath плагина-источника');
        assert.equal(active.group, 'plugins', 'формы плагинов идут единой группой plugins');
        const baseForm = nodes.find(n => n.id === 'base-form');
        assert.equal(baseForm?.label, 'Серверная форма', 'шаблонный слой плагина не перекрывает более специфичный слой $server');
        assert.ok(!baseForm?.pluginPath, 'базовая форма точки не получает pluginPath плагина');
        assert.ok(!nodes.some(n => n.id === 'sleep-form'), 'выключенный /PLUGINS/SleepP не даёт форм на корне');
        assert.ok(!nodes.some(n => n.id === 'own-form'), 'плагин проекта не действует на корне WORK');
    });

    it('проект: видит /PLUGINS и свои плагины, проект сильнее плагинов, копия включает спящий плагин', async () => {
        const project = await WORK.get_item('/PROJECTS/P');
        const tree = await project.handlers({ path: '//form', role: 'BOSS', ...as(ADMIN) });
        const nodes = collectNodes(tree);
        assert.ok(nodes.some(n => n.id === 'own-form'), 'собственный плагин проекта виден');
        assert.ok(nodes.some(n => n.id === 'sleep-form'), 'копия CopySleep с disabled: false включает спящий SleepP');
        const active = nodes.find(n => n.id === 'active-form');
        assert.equal(active?.label, 'Форма ActiveP (переопределена проектом)', 'собственный слой проекта сильнее плагина');
        const own = nodes.find(n => n.id === 'own-form');
        assert.equal(own?.pluginPath, '/PROJECTS/P/OwnP', 'копия плагина проекта помечена своим pluginPath');
        const shared = nodes.find(n => n.id === 'shared-admin');
        assert.ok(shared, 'одноимённый контейнер shared-admin из двух плагинов слит в один узел');
        assert.ok(shared.items.some(x => x.id === 'own-sub'), 'субформа OwnP попала в общий контейнер');
    });

    it('роль автоматически наследует все активные плагины проекта (независимо от LINKS)', async () => {
        const roleOwn = await WORK.get_item('/PROJECTS/P/RoleOwn');
        const ownNodes = collectNodes(await roleOwn.handlers({ path: '//form', role: 'BOSS', ...as(ADMIN) }));
        assert.ok(ownNodes.some(n => n.id === 'own-form'), 'роль видит OwnP проекта');
        assert.ok(ownNodes.some(n => n.id === 'public-form'), 'роль видит allowAllUsers PublicP');
        assert.ok(ownNodes.some(n => n.id === 'active-form'), 'роль наследует активный плагин /PLUGINS/ActiveP');
        assert.ok(ownNodes.some(n => n.id === 'sleep-form'), 'роль наследует копию CopySleep проекта');
        assert.ok(ownNodes.some(n => n.id === 'shared-admin'), 'общий контейнер shared-admin от плагинов проекта виден роли');

        const roleEmpty = await WORK.get_item('/PROJECTS/P/RoleEmpty');
        const emptyNodes = collectNodes(await roleEmpty.handlers({ path: '//form', role: 'BOSS', ...as(ADMIN) }));
        assert.ok(emptyNodes.some(n => n.id === 'own-form'), 'роль без LINKS тоже наследует плагины проекта');
        assert.ok(emptyNodes.some(n => n.id === 'public-form'), 'allowAllUsers плагин виден');
        assert.ok(emptyNodes.some(n => n.id === 'active-form'), 'ActiveP виден роли автоматически');
        assert.ok(emptyNodes.some(n => n.id === 'shared-admin'), 'контейнер admin от плагинов виден роли');
    });

    it('getPlugin(id): находит активный экземпляр плагина с учётом перекрытия копией (проект и роль)', async () => {
        const project = await WORK.get_item('/PROJECTS/P');
        const own = await project.getPlugin('OwnP');
        assert.equal(own?.path, '/PROJECTS/P/OwnP');
        const active = await project.getPlugin('/PLUGINS/ActiveP');
        assert.equal(active?.path, '/PLUGINS/ActiveP');
        const sleep = await project.getPlugin('SleepP');
        assert.equal(sleep?.path, '/PROJECTS/P/CopySleep', 'копия перекрывает оригинал (канонический ключ)');
        const roleEmpty = await WORK.get_item('/PROJECTS/P/RoleEmpty');
        assert.equal((await roleEmpty.getPlugin('OwnP'))?.path, '/PROJECTS/P/OwnP', 'роль наследует активные плагины проекта');
        const roleOwn = await WORK.get_item('/PROJECTS/P/RoleOwn');
        assert.equal((await roleOwn.getPlugin('OwnP'))?.path, '/PROJECTS/P/OwnP');
    });

    it('новые подтипы из плагинов: allowed_child_types и type_chain', async () => {
        const data1 = await WORK.get_item('/PROJECTS/P/Data1');
        const allowed = await data1.allowed_child_types;
        assert.ok(allowed.includes('$custom'), 'тип $custom из плагина NewTypes доступен в проекте');
        const chain = await $class.resolveTypeChain(data1, '$custom');
        assert.deepEqual(chain, ['$class', '$data', '$catalog', '$custom'], 'цепочка типа $custom строится через ветку плагина');
        // На корне WORK тип тоже доступен (активный /PLUGINS/NewTypes)
        const rootChain = await $class.resolveTypeChain(WORK, '$custom');
        assert.deepEqual(rootChain, ['$class', '$data', '$catalog', '$custom']);
    });

    it('метаданные плагина берутся из мета-класса $plugin: шаблонные ветки $folder/$class/$structure не переопределяют iconSize/isStructure', async () => {
        const active = await WORK.get_item('/PLUGINS/ActiveP');
        const info = await active.info();
        assert.equal(info.iconSize, 'medium', 'iconSize: medium из $server/.../$plugin/class.js сохраняется');
        assert.notEqual(info.isStructure, true, 'плагин не становится структурой из-за шаблонной ветки $structure');
        const copy = await WORK.get_item('/PROJECTS/P/CopySleep');
        const copyInfo = await copy.info();
        assert.equal(copyInfo.iconSize, 'medium', 'копия плагина с ancestor сохраняет iconSize: medium');
        assert.notEqual(copyInfo.isStructure, true, 'шаблонная ветка оригинала не делает копию структурой');
    });

    it('ai/: навыки и инструкции из $plugin/$folder/.../ai наследуются через ~, корень $plugin/ai/ — нет', async () => {
        const { aiLayers, loadAgent } = await import('../sources/modules/agent/resources.js');
        const project = await WORK.get_item('/PROJECTS/P');
        const layers = await aiLayers(project);
        const dirs = layers.map(l => String(l.dir?.real_dir || l.dir?.path || '').replace(/\\/g, '/'));
        assert.ok(dirs.some(d => d.includes('/PLUGINS/ActiveP/$plugin/$folder/$class/$structure/ai')), 'слой ai/ из ветки $folder плагина попал в ~');
        assert.ok(!dirs.some(d => d.endsWith('/PLUGINS/ActiveP/$plugin/ai')), 'корневой ai/ плагина (эксперт плагина) в агента проекта не подмешивается');
        const agent = await loadAgent(project);
        assert.match(String(agent?.text || ''), /Ты эксперт ActiveP\./, 'инструкция из ai/ плагина наследуется агентом проекта');
    });

    it('кэш слоёв: без reset() контейнеров и без повторных importScript после паузы > 1.5 с', async () => {
        const project = await WORK.get_item('/PROJECTS/P');
        const roleOwn = await WORK.get_item('/PROJECTS/P/RoleOwn');
        const p = as(ADMIN);
        // Прогрев
        await project.handlers({ path: '//form', role: 'BOSS', ...p });
        await roleOwn.handlers({ path: '//form', role: 'BOSS', ...p });

        const origReset = $folder.prototype.reset;
        const origImportScript = $class.importScript;
        let resets = 0;
        let imports = 0;
        $folder.prototype.reset = function (...args) {
            resets += 1;
            return origReset.apply(this, args);
        };
        $class.importScript = function (...args) {
            imports += 1;
            return origImportScript.apply(this, args);
        };
        try {
            const activeBefore = await project.getPlugin('OwnP');
            const propsFile = path.join(tmp, 'PROJECTS/P/RoleOwn/$role/class.js');
            const propsBefore = readMetaClassPropsSync(path.dirname(propsFile));
            resets = 0;
            imports = 0;
            await project.handlers({ path: '//form', role: 'BOSS', ...p });
            await roleOwn.handlers({ path: '//form', role: 'BOSS', ...p });
            const activeAfter = await project.getPlugin('OwnP');
            assert.equal(resets, 0, 'повторная сборка слоёв не сбрасывает кэши контейнеров');
            assert.equal(imports, 0, 'LINKS роли не перекомпилируются на тёплом запросе');
            assert.equal(activeAfter, activeBefore, 'резолвер активных плагинов возвращает закэшированный результат');

            await new Promise(r => setTimeout(r, 1600));
            const propsAfter = readMetaClassPropsSync(path.dirname(propsFile));
            assert.equal(propsAfter, propsBefore, 'mtime-кэш class.js не протухает по времени');
            resets = 0;
            imports = 0;
            await project.handlers({ path: '//form', role: 'BOSS', ...p });
            await roleOwn.handlers({ path: '//form', role: 'BOSS', ...p });
            assert.equal(resets, 0, 'после паузы > 1.5 с контейнеры по-прежнему не сбрасываются');
            assert.equal(imports, 0, 'после паузы > 1.5 с LINKS роли берутся из кэша');
        }
        finally {
            $folder.prototype.reset = origReset;
            $class.importScript = origImportScript;
        }
    });

    it('внешние правки на диске (disabled, LINKS, новый плагин) подхватываются без resetMergeCaches()', async () => {
        const p = as(ADMIN);
        const activeFile = path.join(tmp, 'PLUGINS/ActiveP/$plugin/class.js');
        const activeOrig = fs.readFileSync(activeFile, 'utf-8');
        const roleFile = path.join(tmp, 'PROJECTS/P/RoleOwn/$role/class.js');
        const roleOrig = fs.readFileSync(roleFile, 'utf-8');
        try {
            // 1. Внешнее отключение активного плагина в /PLUGINS
            assert.ok(findNode(await WORK.handlers({ path: '//form', role: 'BOSS', ...p }), 'active-form'));
            write('PLUGINS/ActiveP/$plugin/class.js', `export default { label: 'ActiveP', order: 20, disabled: true }`);
            assert.ok(!findNode(await WORK.handlers({ path: '//form', role: 'BOSS', ...p }), 'active-form'),
                'disabled: true с диска убирает формы плагина без явного сброса кэшей');
            fs.writeFileSync(activeFile, activeOrig, 'utf-8');
            assert.ok(findNode(await WORK.handlers({ path: '//form', role: 'BOSS', ...p }), 'active-form'),
                'возврат disabled: false с диска снова включает формы плагина');

            // 2. Внешняя правка LINKS роли не скрывает плагины: роли наследуют их от проекта автоматически
            const roleOwn = await WORK.get_item('/PROJECTS/P/RoleOwn');
            assert.ok(findNode(await roleOwn.handlers({ path: '//form', role: 'BOSS', ...p }), 'own-form'));
            write('PROJECTS/P/RoleOwn/$role/class.js', `export default {
                label: 'RoleOwn',
                '#security': { USERS: ['${U1}'], LINKS: [] },
            }`);
            const roleTree = await roleOwn.handlers({ path: '//form', role: 'BOSS', ...p });
            assert.ok(findNode(roleTree, 'own-form'), 'LINKS роли не отключает наследование плагинов проекта');
            assert.ok(findNode(roleTree, 'public-form'), 'PublicP остаётся видимым');
            fs.writeFileSync(roleFile, roleOrig, 'utf-8');
            assert.ok(findNode(await roleOwn.handlers({ path: '//form', role: 'BOSS', ...p }), 'own-form'));

            // 3. Новый плагин, появившийся на диске после инициализации WORK
            write('PLUGINS/RuntimeP/$plugin/class.js', `export default { label: 'RuntimeP', order: 15 }`);
            write('PLUGINS/RuntimeP/$plugin/$folder/$class/$structure/handlers/pages/form/runtime-form/$handler/class.js',
                formHandler('Форма RuntimeP'));
            const runtimeTree = await WORK.handlers({ path: '//form', role: 'BOSS', ...p });
            assert.ok(findNode(runtimeTree, 'runtime-form'), 'новый плагин с диска подхватывается без перезапуска');
        }
        finally {
            fs.writeFileSync(activeFile, activeOrig, 'utf-8');
            fs.writeFileSync(roleFile, roleOrig, 'utf-8');
        }
    });

});
