/**
 * Наследование слоёв активных плагинов (`$plugin/$folder/...`) в `~` точки:
 *  - `/PLUGINS` монтируется к `$server/$folder` и наследуется вниз, пока не выключен;
 *  - плагины проекта действуют в `$project` и ниже, копия с `ancestor` перекрывает `disabled` оригинала;
 *  - на `$role` действуют только плагины, делегированные через `#security.LINKS` или `allowAllUsers: true`;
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
    write('$server/class.js', `export default { label: 'WORK', '#security': { BOSS: ['${ADMIN}'] } }`);
    for (const p of ['$server/$folder', '$server/$folder/$class', '$server/$folder/$file'])
        write(p + '/class.js', 'export default {}');
    write('$server/$folder/$class/$structure/class.js', 'export default { isStructure: true }');
    write('$server/$folder/$class/$structure/$project/class.js', 'export default { isProject: true, db: true }');
    write('$server/$folder/$class/$structure/$role/class.js', 'export default { isRole: true }');
    write('$server/$folder/$class/$data/class.js', 'export default {}');
    write('$server/$folder/$class/$data/$catalog/class.js', 'export default { label: "Справочник" }');
    write('$server/$folder/$class/$structure/$server/class.js', 'export default { label: "Сервер" }');
    write('$server/$folder/$class/$plugin/class.js', 'export default { label: "Плагин" }');
    write('$server/$folder/$class/$handler/class.js', 'export default { label: "Обработчик" }');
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
        '#security': { USER: '${U1}', LINKS: [{ id: '/PROJECTS/P/OwnP', access: 'write' }] },
    }`);
    write('PROJECTS/P/RoleEmpty/$role/class.js', `export default {
        label: 'RoleEmpty',
        '#security': { USER: '${U1}', LINKS: [] },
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

    it('роль: только делегированные LINKS или allowAllUsers плагины', async () => {
        const roleOwn = await WORK.get_item('/PROJECTS/P/RoleOwn');
        const ownNodes = collectNodes(await roleOwn.handlers({ path: '//form', role: 'BOSS', ...as(ADMIN) }));
        assert.ok(ownNodes.some(n => n.id === 'own-form'), 'роль видит делегированный OwnP');
        assert.ok(ownNodes.some(n => n.id === 'public-form'), 'роль видит allowAllUsers PublicP');
        assert.ok(!ownNodes.some(n => n.id === 'active-form'), 'неделегированный ActiveP скрыт от роли');
        assert.ok(!ownNodes.some(n => n.id === 'sleep-form'), 'неделегированный SleepP (копия проекта) скрыт от роли');

        const roleEmpty = await WORK.get_item('/PROJECTS/P/RoleEmpty');
        const emptyNodes = collectNodes(await roleEmpty.handlers({ path: '//form', role: 'BOSS', ...as(ADMIN) }));
        assert.ok(!emptyNodes.some(n => n.id === 'own-form'), 'роль без LINKS не видит плагинов проекта');
        assert.ok(emptyNodes.some(n => n.id === 'public-form'), 'allowAllUsers плагин виден даже без LINKS');
        assert.ok(!emptyNodes.some(n => n.id === 'active-form'), 'ActiveP без allowAllUsers скрыт');
        assert.ok(!emptyNodes.some(n => n.id === 'shared-admin'), 'пустой контейнер admin от плагинов не выводится');
    });

    it('getPlugin(id): находит активный экземпляр плагина с учётом перекрытия копией', async () => {
        const project = await WORK.get_item('/PROJECTS/P');
        const own = await project.getPlugin('OwnP');
        assert.equal(own?.path, '/PROJECTS/P/OwnP');
        const active = await project.getPlugin('/PLUGINS/ActiveP');
        assert.equal(active?.path, '/PLUGINS/ActiveP');
        const sleep = await project.getPlugin('SleepP');
        assert.equal(sleep?.path, '/PROJECTS/P/CopySleep', 'копия перекрывает оригинал (канонический ключ)');
        const roleEmpty = await WORK.get_item('/PROJECTS/P/RoleEmpty');
        assert.equal(await roleEmpty.getPlugin('OwnP'), null, 'роль без LINKS не получает плагин проекта');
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
});
