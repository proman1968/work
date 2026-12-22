/**
 * Сервер поддержки на корневых плагинах `/PLUGINS`:
 *  - корневой раздел `/CLASSES` и проекция `$data`-классов активных плагинов;
 *  - лендинг `pages/landing` и витрина `pages/marketplace` на `$server` (гость на `/`);
 *  - личный кабинет `$user` (`/USERS/<uid>`): личные вкладки плагинов, без портальной роли;
 *  - «Админка» операторов только на `$server` для `BOSS`;
 *  - универсальный API-маршрут `/api/marketplace` на основном домене.
 */
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import { pathToFileURL } from 'node:url';

const ROOT = path.resolve(import.meta.dirname, '..');
const BOSS = 'SA000000000001';
const CLIENT = 'SN000000000099';
let tmp = '';
let prevCwd = '';
let prevWork = null;
let srv = null;
let basePort = 0;
let closeDataDb = null;
let closeIndexDb = null;
let setHttpRoutesConfigPath = null;
let resetHttpRoutesCache = null;

function copyPlugin(plugin) {
    const src = path.join(ROOT, 'PLUGINS', plugin);
    const dst = path.join(tmp, 'PLUGINS', plugin);
    fs.cpSync(src, dst, { recursive: true });
    const classFile = path.join(dst, '$plugin', 'class.js');
    if (fs.existsSync(classFile)) {
        const txt = fs.readFileSync(classFile, 'utf-8').replace(/\bdisabled:\s*true\s*,?\s*/g, '');
        fs.writeFileSync(classFile, txt, 'utf-8');
    }
}

const findNode = (node, id) => {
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
};

function httpReq(host, reqPath, { method = 'GET', cookie = '' } = {}) {
    return new Promise((resolve, reject) => {
        const headers = { Host: host };
        if (cookie) headers.Cookie = cookie;
        const req = http.request({ host: '127.0.0.1', port: basePort, path: encodeURI(reqPath), method, headers }, (res) => {
            const chunks = [];
            res.on('data', c => chunks.push(c));
            res.on('end', () => resolve({
                status: res.statusCode,
                headers: res.headers,
                text() { return Buffer.concat(chunks).toString('utf8'); },
            }));
        });
        req.on('error', reject);
        req.end();
    });
}

before(async () => {
    prevCwd = process.cwd();
    prevWork = globalThis.WORK;
    delete process.env.WORK_DEV;
    tmp = fs.mkdtempSync(path.join(process.env.TEMP || '/tmp', 'work-support-pages-'));
    fs.mkdirSync(path.join(tmp, 'PLUGINS'), { recursive: true });
    fs.cpSync(path.join(ROOT, '$server'), path.join(tmp, '$server'), {
        recursive: true,
        filter: (src) => !/[\\/]#system(?:[\\/]|$)/.test(src),
    });
    fs.cpSync(path.join(ROOT, 'CLASSES'), path.join(tmp, 'CLASSES'), { recursive: true });
    fs.cpSync(path.join(ROOT, 'PLUGINS', '$domain'), path.join(tmp, 'PLUGINS', '$domain'), { recursive: true });
    for (const plugin of ['landing', 'licensing', 'billing', 'marketplace', 'support', 'nodes_registry'])
        copyPlugin(plugin);
    fs.mkdirSync(path.join(tmp, 'USERS', '$user'), { recursive: true });
    fs.copyFileSync(path.join(ROOT, 'USERS', '$user', 'class.js'), path.join(tmp, 'USERS', '$user', 'class.js'));
    for (const [uid, label, email] of [[BOSS, 'Босс', 'boss@example.org'], [CLIENT, 'Клиент', 'client@example.org']]) {
        const dir = path.join(tmp, 'USERS', uid, '$user');
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, 'class.js'), `export default { label: ${JSON.stringify(label)}, email: ${JSON.stringify(email)} };\n`, 'utf-8');
    }
    fs.writeFileSync(path.join(tmp, '$server', 'class.js'), `export default { label: 'WORK', '#security': { BOSS: '${BOSS}' } };\n`, 'utf-8');
    fs.cpSync(path.join(ROOT, 'sources'), path.join(tmp, 'sources'), { recursive: true });
    process.chdir(tmp);

    const { syncRootPluginDataClasses } = await import(pathToFileURL(path.join(ROOT, 'sources/server/class/plugin-project.js')).href);
    const synced = await syncRootPluginDataClasses({ rootDir: tmp });
    assert.ok(synced.classes.some(c => c.path === '/CLASSES/Серверы'), 'класс «Серверы» спроецирован в /CLASSES');
    assert.ok(synced.classes.some(c => c.path === '/CLASSES/Обращения'), 'класс «Обращения» спроецирован в /CLASSES');

    await import(pathToFileURL(path.join(ROOT, 'sources/reactor.js')).href);
    await import(pathToFileURL(path.join(ROOT, 'sources/server/index.js')).href);
    const { $server } = await import(pathToFileURL(path.join(ROOT, 'sources/server/server.js')).href);
    globalThis.WORK = new $server();
    await globalThis.WORK.init;

    const routesMod = await import(pathToFileURL(path.join(ROOT, 'sources/host/http-routes.js')).href);
    setHttpRoutesConfigPath = routesMod.setHttpRoutesConfigPath;
    resetHttpRoutesCache = routesMod.resetHttpRoutesCache;
    const routesFile = path.join(tmp, '$server', '#system', 'http-routes.json');
    fs.mkdirSync(path.dirname(routesFile), { recursive: true });
    setHttpRoutesConfigPath(routesFile);
    resetHttpRoutesCache();
    routesMod.writeHttpRoutesConfig({
        routes: [
            { id: 'marketplace-api', host: '*', pathPrefix: '/api/marketplace', target: '/PLUGINS/marketplace', handler: 'handlers/http/index.js', isolateSession: false },
        ],
    });

    const { createRequestHandler } = await import(pathToFileURL(path.join(ROOT, 'sources/host/http-server.js')).href);
    srv = http.createServer(createRequestHandler());
    await new Promise(r => srv.listen(0, '127.0.0.1', r));
    basePort = srv.address().port;
    ({ closeDataDb } = await import(pathToFileURL(path.join(ROOT, 'sources/data/db.js')).href));
    ({ closeIndexDb } = await import(pathToFileURL(path.join(ROOT, 'sources/host/index-db.js')).href));
});

after(async () => {
    if (srv)
        await new Promise(r => srv.close(r));
    try { await closeDataDb?.(); } catch { /* ignore */ }
    try { closeIndexDb?.(); } catch { /* ignore */ }
    try { resetHttpRoutesCache?.(); setHttpRoutesConfigPath?.(''); } catch { /* ignore */ }
    globalThis.WORK = prevWork;
    if (prevCwd)
        process.chdir(prevCwd);
    if (tmp)
        await fsp.rm(tmp, { recursive: true, force: true }).catch(() => {});
});

test('1. /CLASSES: проекция $data-классов активных плагинов и доступ только BOSS корня', async () => {
    const container = await WORK.get_item('/CLASSES');
    assert.ok(container, 'корневой раздел /CLASSES существует');
    assert.equal(container.DATA?.label, 'Классы');
    const servers = await WORK.get_item('/CLASSES/Серверы');
    assert.ok(servers, 'рабочий класс /CLASSES/Серверы существует');
    const ownFile = path.join(tmp, 'CLASSES', 'Серверы', '$catalog', 'class.js');
    const src = fs.readFileSync(ownFile, 'utf-8');
    assert.match(src, /types:\s*\[[^\]]*'\/PLUGINS\/licensing\/Серверы'/);
    assert.ok(fs.existsSync(path.join(tmp, 'CLASSES', 'REGISTER', 'Выплаты авторам', '$account', 'class.js')), 'классы billing спроецированы');
    assert.ok(fs.existsSync(path.join(tmp, 'CLASSES', 'CATALOGS', 'Каталог модулей', '$catalog', 'class.js')), 'классы marketplace спроецированы');
    const clientSess = { uid: CLIENT, principal: { kind: 'user', id: CLIENT } };
    const bossSess = { uid: BOSS, principal: { kind: 'user', id: BOSS } };
    const { invoke, visibleOnly } = await import(pathToFileURL(path.join(ROOT, 'sources/server/access/gateway.js')).href);
    const rootKids = await WORK.items;
    const visibleForClient = (await visibleOnly(rootKids, { session: clientSess })).map(i => i.id);
    const visibleForBoss = (await visibleOnly(rootKids, { session: bossSess })).map(i => i.id);
    assert.ok(!visibleForClient.includes('CLASSES'), 'клиент не видит корневой /CLASSES');
    assert.ok(visibleForBoss.includes('CLASSES'), 'BOSS корня видит /CLASSES');
    // Объекты рабочих классов /CLASSES хранятся в корневой `.data/work.db`, а не в папке /CLASSES
    const created = await invoke(servers, 'db_create', {
        post: JSON.stringify({ serverId: 'SRV-ROOT-1', label: 'Корневой сервер' }),
        session: bossSess,
    });
    assert.ok(created?.id, 'объект в корневом классе создан');
    assert.ok(fs.existsSync(path.join(tmp, '.data', 'work.db')), 'объекты /CLASSES лежат в корневой .data/work.db');
    assert.equal(fs.existsSync(path.join(tmp, 'CLASSES', '$project')), false, 'в /CLASSES не создаётся отдельная БД проекта');
});

test('2. Корень `/`: гость получает лендинг pages/landing, авторизованный — редирект в WORK', async () => {
    const guest = await httpReq('work.example.org', '/');
    assert.equal(guest.status, 200);
    const html = guest.text();
    assert.match(html, /const PUBLIC_PAGE = true;/);
    assert.ok(html.includes('const page_handler = "landing";'), 'гостю отдаётся pages/landing корня');
    assert.ok(html.includes('const item_path = "/";'), 'контекст публичной страницы — корень $server');
    const guestQuery = await httpReq('work.example.org', '/?utm_source=test');
    assert.equal(guestQuery.status, 200, 'гость с query на / тоже получает лендинг');
    assert.ok(guestQuery.text().includes('const page_handler = "landing";'));

    const session = globalThis.$server.get_session();
    session.uid = CLIENT;
    const auth = await httpReq('work.example.org', '/', { cookie: `ssid=${session.ssid}` });
    assert.equal(auth.status, 302);
    assert.ok(String(auth.headers.location || '').includes('/index.html'), 'авторизованный уходит в WORK');
    delete globalThis.$server.sessions[session.ssid];
});

test('3. Публичная витрина pages/marketplace на $server и API /api/marketplace на основном домене', async () => {
    const res = await httpReq('work.example.org', '/~/handlers/pages/marketplace/');
    assert.equal(res.status, 200);
    const html = res.text();
    assert.match(html, /const PUBLIC_PAGE = true;/);
    assert.ok(html.includes('const page_handler = "marketplace";'));
    assert.ok(html.includes('const item_path = "/";'));
    const api = await httpReq('work.example.org', '/api/marketplace/catalog');
    assert.equal(api.status, 200, api.text());
    assert.equal(JSON.parse(api.text()).ok, true);
});

test('4. Личный кабинет $user: вкладки my-servers, my-wallet, my-products и штатная «Поддержка»; «Админка» — только на $server для BOSS', async () => {
    const clientSess = { session: { uid: CLIENT, principal: { kind: 'user', id: CLIENT } } };
    const bossSess = { session: { uid: BOSS, principal: { kind: 'user', id: BOSS } } };
    const userNode = await WORK.get_item(`/USERS/${CLIENT}`);
    assert.ok(userNode, 'узел пользователя существует');
    const formTree = await userNode.handlers({ path: '//form', session: clientSess.session });
    for (const tab of ['my-servers', 'my-wallet', 'my-products', 'support'])
        assert.ok(findNode(formTree, tab), `в ЛК $user есть вкладка ${tab}`);
    assert.equal(findNode(formTree, 'admin'), null, 'Админка не показывается в ЛК пользователя');
    assert.equal(findNode(formTree, 'my-servers')?.pluginPath, '/PLUGINS/licensing', 'my-servers приходит из корневого плагина licensing');
    assert.equal(findNode(formTree, 'my-wallet')?.pluginPath, '/PLUGINS/billing');
    assert.equal(findNode(formTree, 'my-products')?.pluginPath, '/PLUGINS/marketplace');

    const rootTree = await WORK.handlers({ path: '//form', role: 'BOSS', session: bossSess.session });
    const admin = findNode(rootTree, 'admin');
    assert.ok(admin, 'на корне $server есть контейнер «Админка»');
    const adminSubs = (admin.items || []).map(i => i.id);
    for (const sub of ['billing-desk', 'support-desk', 'nodes-desk', 'marketplace-hub'])
        assert.ok(adminSubs.includes(sub), `в «Админке» корня есть ${sub}`);

    // Клиентский параметр role=BOSS не должен открывать «Админку»; проверяется фактический BOSS корня.
    const billingAdmin = (await import(pathToFileURL(path.join(tmp, 'PLUGINS/billing/$plugin/$folder/$class/$structure/$server/handlers/pages/form/admin/$handler/class.js')).href)).default;
    assert.equal(await billingAdmin.allowUse({ DATA: { isServer: true } }, { role: 'BOSS', session: clientSess.session }), false, 'role=BOSS из query не даёт Админку');
    assert.equal(await billingAdmin.allowUse({ DATA: { isServer: true } }, { session: bossSess.session }), true, 'BOSS корня видит Админку');
});

test('5. Отключение корневого плагина убирает его проекцию из /CLASSES, объекты и пользовательские файлы сохраняются', async () => {
    const bossSess = { session: { uid: BOSS, principal: { kind: 'user', id: BOSS } } };
    // Пользовательский файл в метапапке рабочего класса не должен удаляться вместе с проекцией
    const userFile = path.join(tmp, 'CLASSES', 'Заказы', '$catalog', 'readme.md');
    fs.writeFileSync(userFile, '# Пользовательское описание\n', 'utf-8');
    const licensing = await WORK.get_item('/PLUGINS/licensing');
    assert.ok(licensing, 'плагин licensing существует');
    await licensing.set_disabled({ session: bossSess.session, disabled: true });
    await new Promise(r => setTimeout(r, 50));
    assert.equal(fs.existsSync(path.join(tmp, 'CLASSES', 'Серверы')), false, 'проекция «Серверы» удалена после отключения licensing');
    assert.equal(fs.existsSync(path.join(tmp, 'CLASSES', 'Лицензии')), false, 'проекция «Лицензии» удалена');
    assert.ok(fs.existsSync(userFile), 'пользовательский файл в метапапке «Заказы» сохранён');
    const zayClass = fs.readFileSync(path.join(tmp, 'CLASSES', 'Заказы', '$catalog', 'class.js'), 'utf-8');
    assert.ok(!zayClass.includes('/PLUGINS/licensing'), 'ссылка на неактивный шаблон убрана из class.js');
    assert.ok(fs.existsSync(path.join(tmp, 'CLASSES', 'CATALOGS', 'Каталог модулей')), 'проекция активного marketplace осталась');
    assert.ok(fs.existsSync(path.join(tmp, '.data', 'work.db')), 'корневая .data/work.db сохранена');
});

test('6. ИИ-инструмент delete_class обновляет проекцию /CLASSES после удаления шаблонного класса корневого плагина', async () => {
    const { classTools } = await import('../sources/modules/agent/tools/work/classes.js');
    const deleteTool = classTools.find(t => t.name === 'delete_class');
    assert.ok(deleteTool, 'ИИ-инструмент delete_class доступен');
    const ctx = { session: { uid: BOSS, principal: { kind: 'user', id: BOSS } }, role: 'BOSS' };
    await deleteTool.run({ path: '/PLUGINS/marketplace/CATALOGS/Каталог модулей', force: true }, ctx);
    assert.equal(fs.existsSync(path.join(tmp, 'CLASSES', 'CATALOGS', 'Каталог модулей')), false, 'проекция удалённого шаблонного класса убрана из /CLASSES');
    assert.equal(fs.existsSync(path.join(tmp, 'PLUGINS', 'marketplace', 'CATALOGS', 'Каталог модулей')), false, 'шаблонный класс удалён из плагина');
});


