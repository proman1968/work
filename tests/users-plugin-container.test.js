/**
 * Контейнер `/USERS` как точка установки пользовательских плагинов и классов данных:
 *  - плагины из `/PLUGINS` больше не проецируют `$data`-классы в корневой раздел (его нет);
 *  - установка плагина в `/USERS` (наследник `/PLUGINS/<id>`) проецирует его `$data`-классы в `/USERS`
 *    и подключает слои плагина для всех дочерних `$user`;
 *  - общая матрица `#security.LINKS` контейнера `/USERS` действует на всех `$user`, а `byOwner` ограничивает
 *    объекты владельцем; открытые классы видны в `link_tree` личного кабинета;
 *  - активный плагин в `/USERS` занимает слот лицензии наравне с `$project`.
 */
import '../sources/reactor.js';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import AdmZip from 'adm-zip';
import { $server } from '../sources/server/server.js';
import { resetMergeCaches } from '../sources/server/folder.js';
import { invoke } from '../sources/server/access/gateway.js';
import { closeIndexDb } from '../sources/host/index-db.js';
import { closeDataDb } from '../sources/data/db.js';
import { markClassesDirty, dataStore } from '../sources/data/api.js';
import { classSchema } from '../sources/data/schema.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const ADMIN = 'SA000000000001';
const U1 = 'SN000000000001';
const U2 = 'SN000000000002';
const as = uid => ({ session: { uid, principal: { kind: 'user', id: uid } } });

let tmp;
let prevCwd;
let prevWork;

function write(rel, content) {
    const full = path.join(tmp, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, 'utf-8');
}

function copyRepo(rel) {
    const src = path.join(ROOT, rel);
    const dst = path.join(tmp, rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
}

before(async () => {
    prevCwd = process.cwd();
    prevWork = globalThis.WORK;
    delete process.env.WORK_DEV;
    tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'work-users-plugin-'));
    write('$server/class.js', `export default { label: 'WORK', '#security': { BOSS: '${ADMIN}' } }`);
    for (const p of ['$server/$folder', '$server/$folder/$class', '$server/$folder/$file'])
        write(p + '/class.js', 'export default {}');
    write('$server/$folder/$class/$structure/class.js', 'export default { isStructure: true, mainTreeChildren: ["$role"] }');
    write('$server/$folder/$class/$structure/$project/class.js', 'export default { isProject: true, db: true, allowTypes: "$project $role $plugin $data" }');
    write('$server/$folder/$class/$structure/$role/class.js', 'export default { isRole: true }');
    copyRepo('$server/$folder/$class/$structure/$user/class.js');
    write('$server/$folder/$class/$data/class.js', 'export default { objects: true, allowTypes: "$data" }');
    write('$server/$folder/$class/$data/$catalog/class.js', 'export default { label: "Справочник", objects: true, allowTypes: "$catalog" }');
    write('$server/$folder/$class/$struct/class.js', 'export default { label: "Структура", allowTypes: "$struct" }');
    write('$server/$folder/$class/$plugin/class.js', 'export default { label: "Плагин", allowTypes: "$catalog $virtual" }');
    copyRepo('USERS/$user/class.js');
    for (const [uid, label, email] of [[ADMIN, 'Админ', 'admin@example.org'], [U1, 'Пользователь 1', 'u1@example.org'], [U2, 'Пользователь 2', 'u2@example.org']]) {
        write(`USERS/${uid}/$user/class.js`, `export default { label: ${JSON.stringify(label)}, email: ${JSON.stringify(email)} };`);
    }

    // Корневой плагин-библиотека (выключен по умолчанию, как поддержка в репозитории)
    write('PLUGINS/PluginA/$plugin/class.js', `export default { label: 'PluginA', order: 10, disabled: true }`);
    write('PLUGINS/PluginA/Серверы/$catalog/class.js', `export default {
        label: 'Серверы',
        icon: 'carbon:server',
        byOwner: true,
        METADATA: { FIELDS: [{ id: 'name', required: true }, { id: 'owner', type: 'String' }] },
    }`);
    write('PLUGINS/PluginA/Серверы/$catalog/seed.json', JSON.stringify([
        { id: 'SEED-SRV-1', author: ADMIN, owner: ADMIN, body: { name: 'Стартовый сервер' } },
    ]));
    // Личная субформа плагина для `$user` (проверяем наследование слоёв через /USERS)
    write('PLUGINS/PluginA/$plugin/$folder/$class/$structure/$user/handlers/pages/form/support/my-servers/$handler/class.js',
        `export default { label: 'Мои серверы', order: 20 };`);

    // Legacy-маркеры активности для проверки нормализации set_enabled.
    write('PLUGINS/PluginLegacy/$plugin/class.js', `export default { label: 'Legacy', enabled: false, blocked: true };\n`);

    // Плагин с импортами и верхнеуровневой функцией для регрессии set_enabled (патч class.js без потери кода)
    write('PLUGINS/PluginC/$plugin/class.js', `import fs from 'node:fs';
function resolveClientAccountId(params = {}) {
    return 'ACC-' + String(params?.session?.uid || 'anonymous') + ':' + Boolean(fs);
}
export default {
    label: 'PluginC',
    async client_profile(params = {}) {
        return { ok: true, accountId: resolveClientAccountId(params) };
    },
};
`);

    write('PLUGINS/PluginB/$plugin/class.js', `export default { label: 'PluginB', order: 20 }`);
    write('PLUGINS/PluginB/Документы/$catalog/class.js', `export default { label: 'Документы', METADATA: { FIELDS: [{ id: 'title' }] } }`);

    write('PROJECTS/P/$project/class.js', `export default { label: 'Проект P', isProject: true, '#security': { BOSS: '${ADMIN}' } }`);

    process.chdir(tmp);
    globalThis.WORK = new $server();
    await globalThis.WORK.init;
});

after(async () => {
    await new Promise(r => setTimeout(r, 150));
    try { await closeDataDb(); } catch { /* ignore */ }
    try { closeIndexDb(); } catch { /* ignore */ }
    process.chdir(prevCwd);
    globalThis.WORK = prevWork;
    try { await fsp.rm(tmp, { recursive: true, force: true }); } catch { /* windows */ }
});

describe('контейнер /USERS: плагины, проекция классов и права пользователей', () => {
    it('корневой /PLUGINS сам по себе не проецирует классы; /CLASSES удалён', async () => {
        assert.equal(fs.existsSync(path.join(tmp, 'CLASSES')), false, 'раздела /CLASSES больше нет');
        const users = await WORK.get_item('/USERS');
        assert.ok(users, '/USERS существует');
        const info = await users.info();
        assert.equal(info.usersContainer, true);
        assert.equal(Boolean(await WORK.get_item('/USERS/Серверы').catch(() => null)), false, 'корневой PluginA не проецирует классы в /USERS');
        assert.equal(Boolean(await WORK.get_item('/USERS/Документы').catch(() => null)), false, 'активный корневой PluginB не проецирует классы в /USERS');
    });

    it('установка плагина в /USERS (ancestor → /PLUGINS) проецирует классы и подключает слои для $user', async () => {
        const users = await WORK.get_item('/USERS');
        await users.create({ type: '$plugin', id: 'PluginA', ancestor: '/PLUGINS/PluginA', ...as(ADMIN) });
        resetMergeCaches();
        markClassesDirty();
        const copy = await WORK.get_item('/USERS/PluginA');
        assert.ok(copy, 'копия плагина в /USERS существует');
        assert.notEqual(copy.DATA?.disabled, true, 'копия включена, хотя оригинал в /PLUGINS disabled');
        assert.equal(copy.DATA?.ancestor, '/PLUGINS/PluginA');
        assert.equal(fs.existsSync(path.join(tmp, 'USERS', 'Серверы', '$catalog', 'class.js')), true,
            'файл рабочего класса «Серверы» спроецирован в /USERS');

        const working = await WORK.get_item('/USERS/Серверы');
        assert.ok(working, 'рабочий класс «Серверы» спроецирован в /USERS');
        const own = fs.readFileSync(path.join(tmp, 'USERS', 'Серверы', '$catalog', 'class.js'), 'utf-8');
        assert.match(own, /types:\s*\[[^\]]*'\/USERS\/PluginA\/Серверы'/);
        const template = fs.readFileSync(path.join(tmp, 'USERS', 'PluginA', 'Серверы', '$catalog', 'class.js'), 'utf-8');
        assert.match(template, /ancestor:\s*'\/PLUGINS\/PluginA\/Серверы'/, 'шаблон копии продолжает оригинал');

        const db = await dataStore('');
        const schema = classSchema(db, '/USERS/Серверы');
        assert.deepEqual(schema.fields.map(f => f.id).sort(), ['name', 'owner']);
        assert.equal(schema.byOwner, true);

        const userNode = await WORK.get_item(`/USERS/${U1}`);
        const active = await (await import('../sources/server/class/plugin-layers.js')).activePluginsFor(userNode);
        assert.ok(active.some(e => e.plugin?.path === '/USERS/PluginA'), 'плагин из /USERS активен для дочернего $user');
        const handlers = [];
        const walk = (n) => { if (!n) return; if (n.id) handlers.push(n.id); for (const ch of n.items || []) walk(ch); };
        walk(await userNode.handlers({ path: '//form', session: as(U1).session }));
        assert.ok(handlers.includes('my-servers'), 'личная субформа плагина видна в «Поддержке» $user');
    });

    it('$user в главном дереве — лист: не наследует mainTreeChildren $structure', async () => {
        const u = await WORK.get_item(`/USERS/${U1}`);
        assert.equal(u.DATA?.mainTreeChildren, '', '$user перекрывает массив $structure строкой');
        assert.equal(u._isMainTreeLeaf(), true, '$user — лист главного дерева');
        const info = await u.info({ deep: 1, tree: 'main' });
        assert.equal(info.hasItems, false, 'в главном дереве у профиля нет детей');
        assert.deepEqual(info.items, [], 'главное дерево не отдаёт дочерние узлы профилю');
        const usersRoot = await WORK.get_item('/USERS');
        assert.equal(usersRoot.DATA?.mainTreeChildren, '$user', 'контейнер /USERS показывает только пользователей');
    });

    it('set_enabled патчит только disabled в class.js, сохраняя импорты и верхнеуровневые функции', async () => {
        const plugin = await WORK.get_item('/PLUGINS/PluginC');
        const file = path.join(tmp, 'PLUGINS/PluginC/$plugin/class.js');
        const off = await invoke(plugin, 'set_enabled', { disabled: true, ...as(ADMIN) });
        assert.equal(off.disabled, true);
        const disabledSrc = fs.readFileSync(file, 'utf-8');
        assert.match(disabledSrc, /^import fs from 'node:fs';/m, 'import сохранён');
        assert.match(disabledSrc, /function resolveClientAccountId/, 'верхнеуровневая функция сохранена');
        assert.match(disabledSrc, /\bdisabled\s*:\s*true\b/, 'disabled: true добавлен');
        assert.match(disabledSrc, /async client_profile/, 'метод компонента/класса сохранён');
        const on = await invoke(plugin, 'set_enabled', { disabled: false, ...as(ADMIN) });
        assert.equal(on.disabled, false);
        const enabledSrc = fs.readFileSync(file, 'utf-8');
        assert.doesNotMatch(enabledSrc, /\bdisabled\s*:\s*true\b/, 'disabled: true убран');
        assert.match(enabledSrc, /^import fs from 'node:fs';/m, 'import сохранён после включения');
        assert.match(enabledSrc, /function resolveClientAccountId/, 'функция сохранена после включения');
        assert.doesNotMatch(enabledSrc, /\bdisabled\b/, 'после включения признак disabled отсутствует');
        const mod = await import(pathToFileURL(file).href + '?set-enabled=' + Date.now());
        const res = await mod.default.client_profile({ session: { uid: ADMIN } });
        assert.equal(res.accountId, `ACC-${ADMIN}:true`, 'метод использует сохранённую функцию и импорт');
    });

    it('set_enabled нормализует legacy enabled:false/blocked:true и явно отклоняет не-объектный export default', async () => {
        const plugin = await WORK.get_item('/PLUGINS/PluginLegacy');
        const file = path.join(tmp, 'PLUGINS/PluginLegacy/$plugin/class.js');
        const on = await invoke(plugin, 'set_enabled', { disabled: false, ...as(ADMIN) });
        assert.equal(on.disabled, false);
        let src = fs.readFileSync(file, 'utf-8');
        assert.doesNotMatch(src, /\b(?:enabled|blocked)\b/, 'legacy-маркеры удалены при включении');
        const off = await invoke(plugin, 'set_enabled', { disabled: true, ...as(ADMIN) });
        assert.equal(off.disabled, true);
        src = fs.readFileSync(file, 'utf-8');
        assert.match(src, /\bdisabled\s*:\s*true\b/, 'верхнеуровневый disabled: true записан');
        fs.writeFileSync(file, `export default class Legacy {}\n`, 'utf-8');
        try {
            await assert.rejects(() => invoke(plugin, 'set_enabled', { disabled: false, ...as(ADMIN) }), /export default/);
        }
        finally {
            fs.writeFileSync(file, src, 'utf-8');
        }
    });

    it('общая матрица LINKS на /USERS открывает класс всем $user и работает вместе с byOwner', async () => {
        const users = await WORK.get_item('/USERS');
        await invoke(users, 'security_update', {
            post: JSON.stringify({ security: { LINKS: [{ id: '/USERS/Серверы', access: 'create' }] }, summary: 'Доступ к серверам' }),
            ...as(ADMIN),
        });
        resetMergeCaches();
        markClassesDirty();
        const servers = await WORK.get_item('/USERS/Серверы');
        assert.ok(servers, 'класс доступен');
        const created = await invoke(servers, 'db_create', { post: { name: 'Сервер U1' }, ...as(U1) });
        assert.ok(created?.id, 'пользователь создал свой объект');
        const u1Objects = await invoke(servers, 'db_query', { ...as(U1) });
        assert.ok(u1Objects.items.some(o => o.id === created.id && o.body?.name === 'Сервер U1'));
        const u2Objects = await invoke(servers, 'db_query', { ...as(U2) });
        assert.equal(u2Objects.items.some(o => o.id === created.id), false, 'другой пользователь не видит чужой объект (byOwner)');
        assert.equal(u2Objects.items.some(o => o.id === 'SEED-SRV-1'), false, 'объект владельца ADMIN не виден обычному пользователю (byOwner)');
        const bossObjects = await invoke(servers, 'db_query', { ...as(ADMIN) });
        assert.ok(bossObjects.items.some(o => o.id === created.id), 'BOSS корня видит объекты всех пользователей');
        assert.ok(bossObjects.items.some(o => o.id === 'SEED-SRV-1' && o.owner === ADMIN), 'шаблонный объект из seed.json импортирован в корневую work.db');

        const flattenPaths = (nodes) => {
            const out = [];
            const walkNode = (n) => { out.push(n.path); for (const c of n.children || []) walkNode(c); };
            for (const n of nodes || []) walkNode(n);
            return out;
        };
        const u1Node = await WORK.get_item(`/USERS/${U1}`);
        const tree1 = await u1Node.link_tree(as(U1));
        const flat = flattenPaths(tree1);
        assert.equal(tree1.some(n => n.path === '/USERS'), false, 'контейнер /USERS не появляется обёрткой-ссылкой');
        assert.ok(flat.includes('/USERS/Серверы'), 'класс из LINKS /USERS виден в link_tree личного кабинета $user');
        const u2Node = await WORK.get_item(`/USERS/${U2}`);
        const tree2 = await u2Node.link_tree(as(U2));
        const flat2 = flattenPaths(tree2);
        assert.equal(tree2.some(n => n.path === '/USERS'), false, 'у другого пользователя тоже нет обёртки /USERS');
        assert.ok(flat2.includes('/USERS/Серверы'), 'матрица /USERS действует на всех дочерних $user');

        const access = await users.role_access_info(as(ADMIN));
        assert.equal(access.supportsLinks, true, 'матрица LINKS доступна для контейнера /USERS');
        assert.ok(access.parentTree.some(n => n.path === '/USERS/Серверы'), 'в дереве LINKS контейнера есть рабочие классы');
        const parentPaths = [];
        const collectParentPaths = (nodes) => { for (const n of nodes || []) { parentPaths.push(n.path); collectParentPaths(n.children); } };
        collectParentPaths(access.parentTree);
        assert.equal(parentPaths.some(p => p === '/USERS/PluginA' || p.startsWith('/USERS/PluginA/')), false, 'плагины и их шаблоны не попадают в дерево LINKS');
        const stTree = await users.structure_tree(as(ADMIN));
        assert.ok((stTree.root?.children || []).some(c => c.id === 'PluginA'), 'в «Структуре» /USERS видны плагины');
        assert.ok(!(stTree.root?.children || []).some(c => c.id === U1), 'список пользователей остаётся в своей вкладке');
        const rootTree = await WORK.structure_tree(as(ADMIN));
        assert.ok((rootTree.root?.children || []).some(c => c.id === 'USERS'), 'контейнер /USERS виден в корневой «Структуре» для BOSS');
    });

    it('отключение копии плагина в /USERS убирает его слой, сохраняя рабочий класс и данные', async () => {
        const copy = await WORK.get_item('/USERS/PluginA');
        await invoke(copy, 'set_enabled', { disabled: true, ...as(ADMIN) });
        resetMergeCaches();
        markClassesDirty();
        const db = await dataStore('');
        const schema = classSchema(db, '/USERS/Серверы');
        assert.equal(schema.byOwner, false, 'слой отключённой копии не применяется');
        assert.ok(fs.existsSync(path.join(tmp, 'USERS', 'Серверы', '$catalog', 'class.js')), 'рабочий класс сохранён');
        const u1Objects = await invoke(await WORK.get_item('/USERS/Серверы'), 'db_query', { ...as(U1) });
        assert.ok(u1Objects.items.length >= 0, 'данные доступны');
    });

    it('активный плагин в /USERS занимает слот лицензии наравне с $project', async () => {
        const project = await WORK.get_item('/PROJECTS/P');
        await project.create({ type: '$plugin', id: 'PluginA', ancestor: '/PLUGINS/PluginA', ...as(ADMIN) });
        resetMergeCaches();
        markClassesDirty();
        // Вернём копию в /USERS во включённое состояние.
        const usersCopy = await WORK.get_item('/USERS/PluginA');
        await invoke(usersCopy, 'set_enabled', { disabled: false, ...as(ADMIN) });
        resetMergeCaches();
        markClassesDirty();
        assert.ok((await (await WORK.get_item('/USERS')).children).some(k => k.id === 'PluginA'));
        assert.ok((await project.children).some(k => k.id === 'PluginA'));
        const { countActiveProjectsWithPlugin } = await import(pathToFileURL(path.join(ROOT, '$server/$folder/$class/$plugin/class.js')).href);
        assert.equal(await countActiveProjectsWithPlugin({ id: 'PluginA' }), 2, 'слоты: проект + контейнер пользователей');
        await invoke(await WORK.get_item('/USERS/PluginA'), 'set_enabled', { disabled: true, ...as(ADMIN) });
        assert.equal(await countActiveProjectsWithPlugin({ id: 'PluginA' }), 1, 'отключённая копия в /USERS слот не занимает');
    });

    it('установка плагина из архива в /USERS проецирует классы в корневую БД', async () => {
        const srcPlugin = await WORK.get_item('/PLUGINS/PluginB');
        const archive = await srcPlugin.export_class({
            session: as(ADMIN).session,
            includeSecrets: false,
            includeData: false,
        });
        const users = await WORK.get_item('/USERS');
        const res = await users.create_from_archive({
            session: as(ADMIN).session,
            post: archive,
            filename: '$plugin-PluginB.zip',
            name: 'PluginBFromArchive',
        });
        assert.equal(res.ok, true);
        resetMergeCaches();
        markClassesDirty();
        const working = await WORK.get_item('/USERS/Документы');
        assert.ok(working, 'класс из архива спроецирован в /USERS');
        const own = fs.readFileSync(path.join(tmp, 'USERS', 'Документы', '$catalog', 'class.js'), 'utf-8');
        assert.match(own, /types:\s*\[[^\]]*'\/USERS\/PluginBFromArchive\/Документы'/);
        const db = await dataStore('');
        assert.ok(classSchema(db, '/USERS/Документы')?.fields.some(f => f.id === 'title'));
        const specs = await users.create_specs(as(ADMIN));
        assert.ok(specs.specs.some(s => s.type === '$plugin'), 'в /USERS можно создавать плагины');
        assert.ok(specs.specs.some(s => s.type === '$data' || s.type === '$user'), 'в /USERS можно создавать классы и пользователей');
    });

    it('syncUsersPluginProjections восстанавливает проекцию классов установленных в /USERS плагинов', async () => {
        fs.rmSync(path.join(tmp, 'USERS', 'Документы'), { recursive: true, force: true });
        const { syncUsersPluginProjections } = await import('../sources/server/class/plugin-project.js');
        const synced = await syncUsersPluginProjections({ rootDir: tmp });
        assert.ok(synced.classes.some(c => c.path === '/USERS/Документы'), 'класс пересобран при синхронизации');
        assert.ok(fs.existsSync(path.join(tmp, 'USERS', 'Документы', '$catalog', 'class.js')));
    });

    it('распространение и установка плагина из архива не переносят disabled: true', async () => {
        const srcDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'work-dist-plugin-'));
        try {
            fs.mkdirSync(path.join(srcDir, '$plugin'), { recursive: true });
            fs.writeFileSync(path.join(srcDir, '$plugin', 'class.js'), `export default { label: 'Dist', disabled: true }\n`, 'utf-8');
            const { packModuleZip, packModuleBundle } = await import('../sources/modules/marketplace/index.js');
            const packed = packModuleZip(srcDir, { moduleId: 'Dist', version: '1.0.0', label: 'Dist', folderName: 'Dist' });
            const zipCls = new AdmZip(packed.zipBuffer).readAsText('$plugin/class.js');
            assert.equal(/\bdisabled\s*:\s*true\b/.test(zipCls), false, 'дистрибутивный архив не содержит disabled: true');
            const bundle = packModuleBundle(srcDir, { moduleId: 'Dist', version: '1.0.0', label: 'Dist', folderName: 'Dist' });
            const bundleCls = (bundle.bundleObj?.files || []).find(f => f.path === '$plugin/class.js');
            assert.ok(bundleCls, 'в gzip-бандле есть корневой class.js');
            const bundleText = Buffer.from(bundleCls.contentBase64, 'base64').toString('utf-8');
            assert.equal(/\bdisabled\s*:\s*true\b/.test(bundleText), false, 'бандл плагина не содержит disabled: true');

            const users = await WORK.get_item('/USERS');
            const res = await users.create_from_archive({
                session: as(ADMIN).session,
                post: packed.zipBuffer,
                filename: packed.archiveFilename,
                name: 'DistFromArchive',
            });
            assert.equal(res.ok, true);
            resetMergeCaches();
            markClassesDirty();
            const created = await WORK.get_item('/USERS/DistFromArchive');
            assert.ok(created, 'плагин из архива создан');
            assert.notEqual(created.DATA?.disabled, true, 'установленный из архива плагин активен');
            const installedCls = fs.readFileSync(path.join(tmp, 'USERS', 'DistFromArchive', '$plugin', 'class.js'), 'utf-8');
            assert.equal(/\bdisabled\s*:\s*true\b/.test(installedCls), false, 'в class.js установленной копии нет disabled: true');

            // Старый/сторонний архив с disabled: true тоже устанавливается активной копией;
            // контейнеры получают серверное WS-уведомление { path } даже без подписки сокета.
            const rawZip = new AdmZip();
            rawZip.addFile('.work-class-archive.json', Buffer.from(JSON.stringify({ format: 'work-class-archive', version: 1, type: '$plugin', id: 'DistRaw' })));
            rawZip.addFile('$plugin/class.js', Buffer.from(`export default { label: 'DistRaw', disabled: true }\n`, 'utf-8'));
            const prevSessions = $server.sessions;
            const wsMessages = [];
            $server.sessions = {
                test: {
                    uid: ADMIN,
                    sockets: { s1: { ws: { readyState: 1, send(msg) { wsMessages.push(JSON.parse(msg)); } } } },
                },
            };
            let resRaw;
            try {
                resRaw = await users.create_from_archive({
                    session: as(ADMIN).session,
                    post: rawZip.toBuffer(),
                    filename: 'DistRaw.$plugin',
                    name: 'DistRawFromArchive',
                });
            }
            finally {
                $server.sessions = prevSessions;
            }
            assert.equal(resRaw.ok, true);
            assert.ok(wsMessages.some(m => m?.path === '/USERS'), 'после создания из архива отправлено WS-событие обновления контейнера');
            resetMergeCaches();
            markClassesDirty();
            const rawCreated = await WORK.get_item('/USERS/DistRawFromArchive');
            assert.notEqual(rawCreated?.DATA?.disabled, true, 'архив с disabled: true устанавливается активным');
            const rawCls = fs.readFileSync(path.join(tmp, 'USERS', 'DistRawFromArchive', '$plugin', 'class.js'), 'utf-8');
            assert.equal(/\bdisabled\s*:\s*true\b/.test(rawCls), false, 'create_from_archive очищает disabled: true в class.js');
        }
        finally {
            fs.rmSync(srcDir, { recursive: true, force: true });
        }
    });

    it('экспорт и обновление существующей копии сохраняют disabled, а новая установка активна', async () => {
        const makeZip = (label, disabled) => {
            const zip = new AdmZip();
            zip.addFile('.work-class-archive.json', Buffer.from(JSON.stringify({ format: 'work-class-archive', version: 1, type: '$plugin', id: 'StateP' })));
            zip.addFile('$plugin/class.js', Buffer.from(`export default { label: '${label}', disabled: ${disabled ? 'true' : 'false'} }\n`, 'utf-8'));
            return zip.toBuffer();
        };
        const disabledSrc = await WORK.get_item('/PLUGINS/PluginA');
        const exported = await disabledSrc.export_class({ session: as(ADMIN).session, includeSecrets: false, includeData: false });
        assert.match(new AdmZip(exported).readAsText('$plugin/class.js'), /disabled\s*:\s*true/, 'резервный экспорт сохраняет disabled');

        const users = await WORK.get_item('/USERS');
        const created = await users.create_from_archive({
            session: as(ADMIN).session,
            post: makeZip('StateP v1', true),
            filename: 'StateP.$plugin',
            name: 'StateP',
        });
        assert.equal(created.ok, true);
        resetMergeCaches();
        markClassesDirty();
        let node = await WORK.get_item('/USERS/StateP');
        assert.notEqual(node?.DATA?.disabled, true, 'новая установка из архива активна');

        await invoke(node, 'set_enabled', { disabled: true, ...as(ADMIN) });
        resetMergeCaches();
        markClassesDirty();
        await node.update_from_archive({
            session: as(ADMIN).session,
            post: makeZip('StateP v2', false),
            filename: 'StateP.$plugin',
            applyCode: true,
            applyChildren: false,
        });
        resetMergeCaches();
        markClassesDirty();
        node = await WORK.get_item('/USERS/StateP');
        assert.equal(node?.DATA?.disabled, true, 'выключенная копия остаётся выключенной после update_from_archive');
        const clsDisabled = fs.readFileSync(path.join(tmp, 'USERS', 'StateP', '$plugin', 'class.js'), 'utf-8');
        assert.match(clsDisabled, /disabled\s*:\s*true/, 'update_from_archive сохраняет disabled: true');
        assert.match(clsDisabled, /StateP v2/, 'код класса обновлён из архива');

        await users.create_from_archive({
            session: as(ADMIN).session,
            post: makeZip('StateActive v1', false),
            filename: 'StateActive.$plugin',
            name: 'StateActive',
        });
        resetMergeCaches();
        markClassesDirty();
        let activeNode = await WORK.get_item('/USERS/StateActive');
        await activeNode.update_from_archive({
            session: as(ADMIN).session,
            post: makeZip('StateActive v2', true),
            filename: 'StateActive.$plugin',
            applyCode: true,
            applyChildren: false,
        });
        resetMergeCaches();
        markClassesDirty();
        activeNode = await WORK.get_item('/USERS/StateActive');
        assert.notEqual(activeNode?.DATA?.disabled, true, 'активная копия остаётся активной после update_from_archive');
        const activeCls = fs.readFileSync(path.join(tmp, 'USERS', 'StateActive', '$plugin', 'class.js'), 'utf-8');
        assert.equal(/\bdisabled\s*:\s*true\b/.test(activeCls), false, 'для активной цели disabled: true из архива снят');
    });
});
