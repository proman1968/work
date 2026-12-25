/**
 * Сервер поддержки на корневых плагинах `/PLUGINS`:
 *  - контейнер `/USERS` как точка установки плагинов и проекции их `$data`-классов (вместо удалённого `/CLASSES`);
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

function copyUserPlugin(plugin) {
    const src = path.join(tmp, 'PLUGINS', plugin);
    const dst = path.join(tmp, 'USERS', plugin);
    fs.cpSync(src, dst, { recursive: true });
    const classFile = path.join(dst, '$plugin', 'class.js');
    if (fs.existsSync(classFile)) {
        const srcTxt = fs.readFileSync(path.join(src, '$plugin', 'class.js'), 'utf-8');
        const label = /\blabel\s*:\s*(['"])((?:\\.|(?!\1).)*)\1/.exec(srcTxt)?.[2] || plugin;
        const icon = /\bicon\s*:\s*(['"])((?:\\.|(?!\1).)*)\1/.exec(srcTxt)?.[2] || '';
        const esc = s => String(s || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'");
        const lines = [
            'export default {',
            `    label: '${esc(label)}',`,
            `    ancestor: '/PLUGINS/${plugin}',`,
            icon ? `    icon: '${esc(icon)}',` : '',
            '}\n',
        ].filter(Boolean);
        // Как штатный скаффолдинг копии: только тонкий слой-наследник, без дублей named-export оригинала.
        fs.writeFileSync(classFile, lines.join('\n'), 'utf-8');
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
    fs.cpSync(path.join(ROOT, 'PLUGINS', '$domain'), path.join(tmp, 'PLUGINS', '$domain'), { recursive: true });
    for (const plugin of ['landing', 'licensing', 'billing', 'marketplace', 'support', 'nodes_registry', 'tunnel_hub', 'Office'])
        copyPlugin(plugin);
    fs.mkdirSync(path.join(tmp, 'USERS', '$user'), { recursive: true });
    fs.copyFileSync(path.join(ROOT, 'USERS', '$user', 'class.js'), path.join(tmp, 'USERS', '$user', 'class.js'));
    for (const [uid, label, email] of [[BOSS, 'Босс', 'boss@example.org'], [CLIENT, 'Клиент', 'client@example.org']]) {
        const dir = path.join(tmp, 'USERS', uid, '$user');
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, 'class.js'), `export default { label: ${JSON.stringify(label)}, email: ${JSON.stringify(email)} };\n`, 'utf-8');
    }
    // Пользовательские плагины сервера поддержки явно подключены в /USERS (наследники /PLUGINS/<id>).
    for (const plugin of ['licensing', 'billing', 'marketplace', 'support', 'nodes_registry', 'tunnel_hub'])
        copyUserPlugin(plugin);
    fs.writeFileSync(path.join(tmp, '$server', 'class.js'), `export default { label: 'WORK', '#security': { BOSS: '${BOSS}' } };\n`, 'utf-8');
    fs.cpSync(path.join(ROOT, 'sources'), path.join(tmp, 'sources'), { recursive: true });
    if (fs.existsSync(path.join(ROOT, 'node_modules')) && !fs.existsSync(path.join(tmp, 'node_modules'))) {
        fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(tmp, 'node_modules'), 'junction');
    }
    process.chdir(tmp);

    const { syncUsersPluginProjections } = await import(pathToFileURL(path.join(ROOT, 'sources/server/class/plugin-project.js')).href);
    const synced = await syncUsersPluginProjections({ rootDir: tmp });
    assert.ok(synced.classes.some(c => c.path === '/USERS/Серверы'), 'класс «Серверы» спроецирован в /USERS');
    assert.ok(synced.classes.some(c => c.path === '/USERS/Обращения'), 'класс «Обращения» спроецирован в /USERS');
    assert.ok(synced.classes.some(c => c.path === '/USERS/Туннели'), 'класс «Туннели» спроецирован в /USERS');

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

test('1. /USERS: проекция $data-классов плагинов из /USERS и объекты в корневой .data/work.db', async () => {
    assert.equal(Boolean(await WORK.get_item('/CLASSES').catch(() => null)), false, 'корневой раздел /CLASSES удалён');
    const container = await WORK.get_item('/USERS');
    assert.ok(container, 'корневой раздел /USERS существует');
    const servers = await WORK.get_item('/USERS/Серверы');
    assert.ok(servers, 'рабочий класс /USERS/Серверы существует');
    const ownFile = path.join(tmp, 'USERS', 'Серверы', '$catalog', 'class.js');
    const src = fs.readFileSync(ownFile, 'utf-8');
    assert.match(src, /types:\s*\[[^\]]*'\/USERS\/licensing\/Серверы'/);
    assert.ok(fs.existsSync(path.join(tmp, 'USERS', 'REGISTER', 'Выплаты авторам', '$account', 'class.js')), 'классы billing спроецированы');
    assert.ok(fs.existsSync(path.join(tmp, 'USERS', 'CATALOGS', 'Каталог модулей', '$catalog', 'class.js')), 'классы marketplace спроецированы');
    const clientSess = { uid: CLIENT, principal: { kind: 'user', id: CLIENT } };
    const bossSess = { uid: BOSS, principal: { kind: 'user', id: BOSS } };
    const { invoke, visibleOnly } = await import(pathToFileURL(path.join(ROOT, 'sources/server/access/gateway.js')).href);
    const rootKids = await WORK.items;
    const visibleForClient = (await visibleOnly(rootKids, { session: clientSess })).map(i => i.id);
    const visibleForBoss = (await visibleOnly(rootKids, { session: bossSess })).map(i => i.id);
    assert.ok(visibleForClient.includes('USERS'), 'пользователь видит корневой /USERS');
    assert.ok(visibleForBoss.includes('USERS'), 'BOSS корня видит /USERS');
    assert.ok(!visibleForBoss.includes('CLASSES'), 'раздела /CLASSES нет в корне');
    // Объекты рабочих классов /USERS хранятся в корневой `.data/work.db`, а не в папке /USERS
    const created = await invoke(servers, 'db_create', {
        post: JSON.stringify({ serverId: 'SRV-ROOT-1', label: 'Корневой сервер' }),
        session: bossSess,
    });
    assert.ok(created?.id, 'объект в корневом классе создан');
    assert.ok(fs.existsSync(path.join(tmp, '.data', 'work.db')), 'объекты /USERS лежат в корневой .data/work.db');
    assert.equal(fs.existsSync(path.join(tmp, 'USERS', '$project')), false, 'в /USERS не создаётся отдельная БД проекта');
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

test('2б. Переход «Открыть личный кабинет»: авторизованный /?view=support/my-servers сразу в explorer, гость — лендинг', async () => {
    const cabinetPath = '/?view=support/my-servers&hwid=PAK-1&serverName=Test&returnUrl=https://my.work/cab';
    const guest = await httpReq('work.example.org', cabinetPath);
    assert.equal(guest.status, 200);
    assert.ok(guest.text().includes('const page_handler = "landing";'), 'гость с query получает лендинг с параметрами');

    const session = globalThis.$server.get_session();
    session.uid = CLIENT;
    try {
        const auth = await httpReq('work.example.org', cabinetPath, { cookie: `ssid=${session.ssid}` });
        assert.equal(auth.status, 302);
        const loc = String(auth.headers.location || '');
        const u = new URL(loc, 'https://work.example.org');
        assert.equal(u.pathname, '/~/handlers//explorer/index.html', 'редирект в explorer');
        assert.equal(u.searchParams.get('hwid'), 'PAK-1', 'hwid передан');
        assert.equal(u.searchParams.get('serverName'), 'Test', 'serverName передан');
        assert.equal(u.searchParams.get('returnUrl'), 'https://my.work/cab', 'returnUrl передан');
        assert.equal(u.hash, `#/USERS/${CLIENT}/~/handlers/pages/form?view=support/my-servers`, 'открывается «Мои серверы» пользователя');
    }
    finally {
        delete globalThis.$server.sessions[session.ssid];
    }
});

test('2в. Страница формы $user отдаётся по /USERS/<uid>/~/handlers/pages/form/index.html (iframe explorer)', async () => {
    const session = globalThis.$server.get_session();
    session.uid = CLIENT;
    try {
        const res = await httpReq('work.example.org', `/USERS/${CLIENT}/~/handlers/pages/form/index.html?view=support/my-servers`, { cookie: `ssid=${session.ssid}` });
        assert.equal(res.status, 200);
        const html = res.text();
        assert.ok(html.includes(`const item_path = "/USERS/${CLIENT}";`), 'item_path — личный узел $user');
        assert.ok(html.includes('const page_handler = "form";'), 'отдаётся страница формы');
    }
    finally {
        delete globalThis.$server.sessions[session.ssid];
    }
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

test('4. Личный кабинет $user: единая «Поддержка» (analytics, my-servers, my-tunnels, my-wallet, my-products) и вкладки Office; «Админка» — только на $server для BOSS', async () => {
    const clientSess = { session: { uid: CLIENT, principal: { kind: 'user', id: CLIENT } } };
    const bossSess = { session: { uid: BOSS, principal: { kind: 'user', id: BOSS } } };
    const userNode = await WORK.get_item(`/USERS/${CLIENT}`);
    assert.ok(userNode, 'узел пользователя существует');
    const formTree = await userNode.handlers({ path: '//form', session: clientSess.session });
    const support = findNode(formTree, 'support');
    assert.ok(support, 'в ЛК $user есть единая вкладка «Поддержка»');
    assert.equal(support.layout, 'sidebar', '«Поддержка» — контейнер с боковым меню');
    assert.notEqual(support.hidden, true, '«Поддержка» видна в шапке формы $user');
    assert.equal(support.pluginPath || '', '', 'контейнер «Поддержка» — штатный слой $user');
    const supportTabs = (support.items || []).map(i => i.id);
    assert.deepEqual(supportTabs, ['analytics', 'my-servers', 'my-tunnels', 'my-wallet', 'my-products'], 'порядок субформ «Поддержки»: analytics → плагины');
    for (const tab of ['analytics', 'my-servers', 'my-tunnels', 'my-wallet', 'my-products'])
        assert.ok(findNode(support, tab), `в «Поддержке» есть субформа ${tab}`);
    assert.equal(findNode(formTree, 'admin'), null, 'Админка не показывается в ЛК пользователя');
    for (const [viewId, id] of [['my-servers', 'licensing'], ['my-tunnels', 'tunnel_hub'], ['my-wallet', 'billing'], ['my-products', 'marketplace']]) {
        const path = findNode(support, viewId)?.pluginPath || '';
        assert.ok(path === `/PLUGINS/${id}` || path === `/USERS/${id}`, `${viewId} приходит из плагина ${id} (${path})`);
    }
    for (const tab of ['calendar', 'email']) {
        const node = findNode(formTree, tab);
        assert.ok(node, `в ЛК $user есть вкладка ${tab} от активного плагина Office`);
        assert.equal(node.pluginPath, '/PLUGINS/Office', `${tab} приходит из плагина Office`);
    }
    const bossView = await userNode.handlers({ path: '//form', session: bossSess.session });
    const bossSupport = findNode(bossView, 'support');
    assert.ok(bossSupport, 'BOSS корня видит «Поддержку» на чужом $user');
    assert.deepEqual((bossSupport.items || []).map(i => i.id), ['analytics'], 'на чужом $user BOSS видит только аналитику обращений');

    const rootTree = await WORK.handlers({ path: '//form', role: 'BOSS', session: bossSess.session });
    const admin = findNode(rootTree, 'admin');
    assert.ok(admin, 'на корне $server есть контейнер «Админка»');
    const adminSubs = (admin.items || []).map(i => i.id);
    for (const sub of ['billing-desk', 'support-desk', 'nodes-desk', 'tunnels-desk', 'marketplace-hub'])
        assert.ok(adminSubs.includes(sub), `в «Админке» корня есть ${sub}`);

    // Клиентский параметр role=BOSS не должен открывать «Админку»; проверяется фактический BOSS корня.
    const billingAdmin = (await import(pathToFileURL(path.join(tmp, 'PLUGINS/billing/$plugin/$folder/$class/$structure/$server/handlers/pages/form/admin/$handler/class.js')).href)).default;
    assert.equal(await billingAdmin.allowUse({ DATA: { isServer: true } }, { role: 'BOSS', session: clientSess.session }), false, 'role=BOSS из query не даёт Админку');
    assert.equal(await billingAdmin.allowUse({ DATA: { isServer: true } }, { session: bossSess.session }), true, 'BOSS корня видит Админку');
});

test('4б. ЛК-методы плагинов доступны обычному пользователю на его $user через шаблонный слой (без чтения /USERS/<plugin>)', async () => {
    const { invoke } = await import('../sources/server/access/gateway.js');
    const clientSess = { session: { uid: CLIENT, principal: { kind: 'user', id: CLIENT } } };
    const userNode = await WORK.get_item(`/USERS/${CLIENT}`);
    assert.ok(userNode, 'узел пользователя существует');

    // Шаблонный слой $user плагина tunnel_hub доставляет метод my_tunnels_list на узел $user.
    assert.equal(typeof userNode.my_tunnels_list, 'function', 'метод my_tunnels_list унаследован на $user из слоя tunnel_hub');
    const res = await invoke(userNode, 'my_tunnels_list', clientSess, { transport: 'http', request: { headers: { host: 'work.example.org' } } });
    assert.equal(res.ok, true, 'my_tunnels_list вызывается обычным пользователем без прав на /USERS/tunnel_hub');
    assert.ok(Array.isArray(res.tunnels), 'возвращается список туннелей');

    // Прокси-слои licensing/billing/marketplace доставляют свои ЛК-методы на тот же $user.
    assert.equal(typeof userNode.client_my_servers, 'function', 'client_my_servers унаследован на $user из слоя licensing');
    assert.equal(typeof userNode.client_server_create, 'function', 'client_server_create унаследован на $user из слоя licensing');
    assert.equal(typeof userNode.client_wallet, 'function', 'client_wallet унаследован на $user из слоя billing');
    assert.equal(typeof userNode.client_wallet_topup, 'function', 'client_wallet_topup унаследован на $user из слоя billing');
    assert.equal(typeof userNode.client_my_products, 'function', 'client_my_products унаследован на $user из слоя marketplace');

    // Чужой пользователь не может вызвать метод на чужом $user.
    const otherSess = { session: { uid: BOSS, principal: { kind: 'user', id: BOSS } } };
    // BOSS корня имеет доступ, но проверим именно отказ для произвольного другого uid без прав.
    await assert.rejects(
        () => invoke(userNode, 'my_tunnels_list', { session: { uid: 'SN000000000077', principal: { kind: 'user', id: 'SN000000000077' } } }, { transport: 'http', request: { headers: { host: 'work.example.org' } } }),
        /Доступ запрещён/,
    );
});

test('5. Отключение копии плагина в /USERS убирает его слой, сохраняя рабочий класс, данные и пользовательские файлы', async () => {
    const bossSess = { session: { uid: BOSS, principal: { kind: 'user', id: BOSS } } };
    // Пользовательский файл в метапапке рабочего класса не должен удаляться вместе с проекцией
    const userFile = path.join(tmp, 'USERS', 'Заказы', '$catalog', 'readme.md');
    fs.writeFileSync(userFile, '# Пользовательское описание\n', 'utf-8');
    const licensing = await WORK.get_item('/USERS/licensing');
    assert.ok(licensing, 'копия плагина licensing в /USERS существует');
    await licensing.set_disabled({ session: bossSess.session, disabled: true });
    await new Promise(r => setTimeout(r, 50));
    assert.ok(fs.existsSync(path.join(tmp, 'USERS', 'Серверы')), 'рабочий класс «Серверы» сохраняется после отключения копии плагина');
    assert.ok(fs.existsSync(path.join(tmp, 'USERS', 'Лицензии')), 'рабочий класс «Лицензии» сохраняется');
    assert.ok(fs.existsSync(userFile), 'пользовательский файл в метапапке «Заказы» сохранён');
    assert.ok(fs.existsSync(path.join(tmp, 'USERS', 'CATALOGS', 'Каталог модулей')), 'проекция активного marketplace осталась');
    assert.ok(fs.existsSync(path.join(tmp, '.data', 'work.db')), 'корневая .data/work.db сохранена');
});

test('6. ИИ-инструмент delete_class обновляет проекцию /USERS после удаления шаблонного класса в копии плагина', async () => {
    const { classTools } = await import('../sources/modules/agent/tools/work/classes.js');
    const deleteTool = classTools.find(t => t.name === 'delete_class');
    assert.ok(deleteTool, 'ИИ-инструмент delete_class доступен');
    const ctx = { session: { uid: BOSS, principal: { kind: 'user', id: BOSS } }, role: 'BOSS' };
    await deleteTool.run({ path: '/USERS/marketplace/CATALOGS/Каталог модулей', force: true }, ctx);
    assert.equal(fs.existsSync(path.join(tmp, 'USERS', 'CATALOGS', 'Каталог модулей')), false, 'проекция удалённого шаблонного класса убрана из /USERS');
    assert.equal(fs.existsSync(path.join(tmp, 'USERS', 'marketplace', 'CATALOGS', 'Каталог модулей')), false, 'шаблонный класс удалён из копии плагина');
});


