/**
 * WORK HUB: публичные $handler-страницы (landing, showcase, cabinet, catalog):
 * меню pages проекта/плагинов/ролей, маршруты http-routes.json с полем page,
 * отдача page.html и анонимный доступ к public: true странице и её ресурсам.
 */
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import { pathToFileURL } from 'node:url';

const ROOT = path.resolve(import.meta.dirname, '..');
let tmp = '';
let prevCwd = '';
let prevWork = null;
let srv = null;
let basePort = 0;
let closeDataDb = null;
let closeIndexDb = null;

// Публичные страницы — прямые $handler-ы в pages (вложенные form/* — рабочие места, не страницы).
const pagesOf = (handlersRoot) => {
    const pages = handlersRoot?.items?.find(x => x.id === 'pages');
    return (pages?.items || []).filter(ch => ch.type === '$handler').map(ch => ch.id);
};

function httpReq(host, reqPath, { method = 'GET' } = {}) {
    return new Promise((resolve, reject) => {
        const req = http.request({
            host: '127.0.0.1',
            port: basePort,
            path: encodeURI(reqPath),
            method,
            headers: { Host: host },
        }, (res) => {
            const chunks = [];
            res.on('data', c => chunks.push(c));
            res.on('end', () => resolve({
                status: res.statusCode,
                headers: res.headers,
                body: Buffer.concat(chunks),
                text() { return this.body.toString('utf8'); },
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
    await import(pathToFileURL(path.join(ROOT, 'sources/reactor.js')).href);
    await import(pathToFileURL(path.join(ROOT, 'sources/server/index.js')).href);
    const demo = await import(pathToFileURL(path.join(ROOT, 'tests/helpers/demo-org.js')).href);
    tmp = demo.createDemoWorkRoot([]);
    fs.mkdirSync(path.join(tmp, 'PROJECTS'), { recursive: true });
    fs.cpSync(path.join(ROOT, 'PROJECTS', 'work_hub'), path.join(tmp, 'PROJECTS', 'work_hub'), {
        recursive: true,
        filter: (src) => path.basename(src) !== '#system',
    });
    process.chdir(tmp);
    const serverMod = await import(pathToFileURL(path.join(ROOT, 'sources/server/server.js')).href);
    const { $server } = serverMod;
    globalThis.WORK = new $server();
    await globalThis.WORK.init;

    const routesMod = await import(pathToFileURL(path.join(ROOT, 'sources/host/http-routes.js')).href);
    const { buildWorkHubRoutes } = await import(pathToFileURL(path.join(ROOT, 'sources/modules/work-hub/index.js')).href);
    const projectItem = await WORK.get_item('/PROJECTS/work_hub');
    const routes = await buildWorkHubRoutes(projectItem);
    const routesFile = path.join(tmp, '$server', '#system', 'http-routes.json');
    fs.mkdirSync(path.dirname(routesFile), { recursive: true });
    fs.writeFileSync(routesFile, JSON.stringify({ primaryHost: 'license.odant.org', portalPath: '/PROJECTS/work_hub/Клиент', routes }, null, 2), 'utf8');
    routesMod.resetHttpRoutesCache();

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
    globalThis.WORK = prevWork;
    if (prevCwd)
        process.chdir(prevCwd);
    if (tmp)
        await fsp.rm(tmp, { recursive: true, force: true }).catch(() => {});
});

test('WORK HUB pages: меню pages — только landing; cabinet/showcase/catalog удалены', async () => {
    const project = await WORK.get_item('/PROJECTS/work_hub');
    const projectPages = pagesOf(await project.handlers());
    assert.ok(projectPages.includes('landing'), 'на проекте WORK HUB есть страница landing в pages');
    for (const name of ['showcase', 'cabinet', 'catalog'])
        assert.ok(!projectPages.includes(name), `страница ${name} должна исчезнуть из меню pages`);
    assert.ok(!projectPages.includes('site'), 'страница site должна исчезнуть из меню pages');

    const landingPlugin = await WORK.get_item('/PROJECTS/work_hub/landing');
    const pluginPages = pagesOf(await landingPlugin.handlers());
    assert.ok(pluginPages.includes('landing'), 'у плагина landing должна быть своя страница landing');
    const pluginPagesNode = (await landingPlugin.handlers()).items.find(x => x.id === 'pages');
    const landingNode = pluginPagesNode.items.find(x => x.id === 'landing');
    assert.ok(!(landingNode.items || []).some(x => x.id === 'assets'), 'assets не должен попадать в меню pages как отдельный пункт');
    for (const plugin of ['licensing', 'marketplace', 'nodes_registry']) {
        const item = await WORK.get_item(`/PROJECTS/work_hub/${plugin}`);
        const list = pagesOf(await item.handlers());
        for (const name of ['showcase', 'cabinet', 'catalog'])
            assert.ok(!list.includes(name), `у плагина ${plugin} не осталось публичной страницы ${name}`);
    }

    const rolePages = {
        'Директор Хаба': { has: ['landing'], not: ['showcase', 'cabinet', 'catalog'] },
        'Модератор Маркетплейса': { has: [], not: ['landing', 'showcase', 'cabinet', 'catalog'] },
        'Биллинг и Лицензии': { has: [], not: ['landing', 'showcase', 'cabinet', 'catalog'] },
        'Поддержка и Партнёры': { has: [], not: ['landing', 'showcase', 'cabinet', 'catalog'] },
    };
    for (const [roleId, { has, not }] of Object.entries(rolePages)) {
        const role = await WORK.get_item(`/PROJECTS/work_hub/${roleId}`);
        const list = pagesOf(await role.handlers());
        for (const name of has)
            assert.ok(list.includes(name), `у роли ${roleId} нет страницы ${name} в pages: ${list.join(', ')}`);
        for (const name of not)
            assert.ok(!list.includes(name), `у роли ${roleId} не должно быть страницы ${name}`);
        assert.ok(!list.includes('site'), `у роли ${roleId} не должно быть страницы site`);
    }
});

test('WORK HUB pages: http-routes.json отдаёт page.html только для landing; публичные API-алиасы работают', async () => {
    const cases = [
        ['work.odant.org', '/', 'landing', '/PROJECTS/work_hub/landing'],
    ];
    for (const [host, p, handler, itemPath] of cases) {
        const res = await httpReq(host, p);
        assert.equal(res.status, 200, `${host}${p}`);
        const html = res.text();
        assert.match(html, /const PUBLIC_PAGE = true;/, `${host}${p}: публичный режим page.html`);
        assert.ok(html.includes(`const page_handler = "${handler}";`), `${host}${p}: page_handler=${handler}`);
        assert.ok(html.includes(`const item_path = "${itemPath}";`), `${host}${p}: item_path=${itemPath}`);
        assert.ok(!html.includes('{public_page}') && !html.includes('{title}') && !html.includes('{description}'), `${host}${p}: плейсхолдеры page.html заменены`);
    }
    // /index.html всегда ведёт в explorer (портальную форму откроет сам explorer по portalPath из my_scope)
    const idx = await httpReq('license.odant.org', '/index.html');
    assert.equal(idx.status, 302);
    const idxLoc = decodeURI(String(idx.headers.location || ''));
    assert.ok(idxLoc.includes('/~/handlers//explorer/index.html'), '/index.html ведёт в explorer');
    assert.ok(!idxLoc.includes('cabinet'), 'portalPath не подменяет explorer HTTP-редиректом');
    // Удалённых публичных страниц cabinet/showcase/catalog больше нет (ни редиректов, ни 200 page.html)
    for (const [host, p] of [
        ['work.odant.org', '/market'], ['work.odant.org', '/cabinet'], ['work.odant.org', '/nodes'],
        ['market.odant.org', '/'], ['support.odant.org', '/'], ['support.odant.org', '/cabinet'],
    ]) {
        const res = await httpReq(host, p);
        assert.notEqual(res.text().includes('const PUBLIC_PAGE = true;'), true, `${host}${p}: публичная страница удалена`);
    }

    // Анонимный доступ к public: true странице (плагин и проект-копия ancestor) и её ресурсам
    for (const infoPath of [
        '/PROJECTS/work_hub/landing/~/handlers//landing?info',
        '/PROJECTS/work_hub/~/handlers//landing?info',
    ]) {
        const res = await httpReq('work.odant.org', infoPath);
        assert.equal(res.status, 200, infoPath);
        const json = JSON.parse(res.text());
        assert.equal(json.type, '$handler');
        assert.equal(json.id, 'landing');
    }
    for (const assetPath of [
        '/PROJECTS/work_hub/landing/~/handlers//landing/~/class.js',
        '/PROJECTS/work_hub/landing/~/handlers//landing/~/page.js',
        '/PROJECTS/work_hub/landing/~/handlers//landing/~/page-data.js',
        '/PROJECTS/work_hub/landing/~/handlers//landing/~/assets/odant-logo.png',
        '/PROJECTS/work_hub/landing/~/handlers//landing/~/assets/russia-regions.json',
    ]) {
        const res = await httpReq('work.odant.org', assetPath);
        assert.equal(res.status, 200, assetPath);
    }
    for (const gone of [
        '/PROJECTS/work_hub/licensing/~/handlers/pages/cabinet/~/class.js',
        '/PROJECTS/work_hub/marketplace/~/handlers/pages/showcase/~/assets/odant-logo.png',
        '/PROJECTS/work_hub/nodes_registry/~/handlers/pages/catalog/~/class.js',
    ]) {
        const res = await httpReq('work.odant.org', gone);
        assert.notEqual(res.status, 200, `удалённый ресурс ${gone} недоступен`);
    }
    // Страница landing открывается по WORK-адресам (проект и плагин) через системный page.html
    for (const reqPath of [
        '/PROJECTS/work_hub/~/handlers/pages/landing/',
        '/PROJECTS/work_hub/landing/~/handlers/pages/landing/',
    ]) {
        const res = await httpReq('license.odant.org', reqPath);
        assert.equal(res.status, 200, `WORK ${reqPath}`);
        assert.ok(res.text().includes('const page_handler = "landing";'), `WORK ${reqPath}: page_handler=landing`);
    }
    for (const reqPath of [
        '/PROJECTS/work_hub/~/handlers/pages/showcase/',
        '/PROJECTS/work_hub/Биллинг и Лицензии/~/handlers/pages/cabinet/',
        '/PROJECTS/work_hub/Поддержка и Партнёры/~/handlers/pages/catalog/',
    ]) {
        const res = await httpReq('license.odant.org', reqPath);
        assert.notEqual(res.text().includes('const page_handler = "'), true, `удалённая страница ${reqPath} не отдаётся`);
    }

    // Сам плагин (контекст) анониму не раскрывается
    assert.equal((await httpReq('work.odant.org', '/PROJECTS/work_hub/landing?info')).status, 400);
    // Публичные API через те же виртуальные хосты
    const cat = await httpReq('work.odant.org', '/api/marketplace/catalog');
    assert.equal(cat.status, 200);
    assert.equal(JSON.parse(cat.text()).ok, true);
    const stats = await httpReq('work.odant.org', '/api/network/stats');
    assert.equal(stats.status, 200, 'stats NODES должен отвечать через getHub (исправлен путь импорта ~/lib/registry.js)');
    assert.ok(JSON.parse(stats.text()).total >= 0);
});

test('WORK HUB pages: активаторы маршрутов плагинов сохраняют page $handler-страниц и не затирают landing', async () => {
    const prevWork = globalThis.WORK;
    let currentRoutes = [];
    const saves = [];
    globalThis.WORK = {
        assertAccess: async () => true,
        http_routes_get: async () => ({ routes: currentRoutes.map(r => ({ ...r })) }),
        http_routes_save: async ({ post }) => {
            currentRoutes = Array.isArray(post?.routes) ? post.routes : [];
            saves.push(post);
            return { routes: currentRoutes };
        },
    };
    const ctx = (p) => ({
        path: p,
        DATA: {},
        constructor: { ACCESS_LEVEL: { BOSS: 100 } },
        ...(p.endsWith('/licensing') ? {
            $parent: {
                children: [{
                    id: 'Клиент',
                    path: '/PROJECTS/work_hub/Клиент',
                    DATA: { portalRole: true },
                    init: Promise.resolve(),
                }],
            },
        } : {}),
    });
    try {
        const load = async (rel) => (await import(pathToFileURL(path.join(ROOT, rel)).href)).default;
        const landing = await load('PROJECTS/work_hub/landing/$plugin/class.js');
        const marketplace = await load('PROJECTS/work_hub/marketplace/$plugin/class.js');
        const licensing = await load('PROJECTS/work_hub/licensing/$plugin/class.js');
        const nodes = await load('PROJECTS/work_hub/nodes_registry/$plugin/class.js');
        await landing.landing_activate_routes.call(ctx('/PROJECTS/work_hub/landing'), {});
        await marketplace.hub_activate_routes.call(ctx('/PROJECTS/work_hub/marketplace'), {});
        await licensing.support_activate_routes.call(ctx('/PROJECTS/work_hub/licensing'), {});
        await nodes.nodes_registry_activate_routes.call(ctx('/PROJECTS/work_hub/nodes_registry'), {});
    }
    finally {
        globalThis.WORK = prevWork;
    }
    assert.ok(saves.length >= 4, 'все четыре плагина сохранили маршруты');
    const find = (host, prefix) => currentRoutes.find(r => r.host === host && r.pathPrefix === prefix);
    assert.equal(find('work.odant.org', '/')?.page, 'landing');
    assert.equal(find('work.odant.org', '/')?.target, '/PROJECTS/work_hub/landing', 'support_activate_routes не перетирает корень work.odant.org на licensing');
    // Публичных страниц cabinet/showcase/catalog больше нет — только landing и API-алиасы
    for (const r of currentRoutes) {
        if (r.page)
            assert.equal(r.page, 'landing', `единственная публичная страница — landing (${r.id})`);
    }
    for (const [host, prefix] of [
        ['work.odant.org', '/cabinet'], ['work.odant.org', '/market'], ['work.odant.org', '/nodes'],
        ['market.odant.org', '/'], ['support.odant.org', '/'], ['support.odant.org', '/cabinet'],
    ]) {
        assert.equal(find(host, prefix), undefined, `удалён маршрут публичной страницы ${host}${prefix}`);
    }
    assert.ok(currentRoutes.some(r => r.pathPrefix === '/api/marketplace'), 'API Маркетплейса сохранён');
    assert.ok(currentRoutes.some(r => r.pathPrefix === '/api/license'), 'API лицензий сохранён');
    assert.ok(currentRoutes.some(r => r.pathPrefix === '/api/network'), 'API NODES сохранён');
    assert.ok(saves.some(s => s.portalPath === '/PROJECTS/work_hub/Клиент'), 'portalPath ведёт в клиентскую роль');
});

test('WORK HUB: «Админка» и «Личный кабинет» собираются через слои плагинов; роль «Клиент» — portalRole', async () => {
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
    const project = await WORK.get_item('/PROJECTS/work_hub');
    const formTree = await project.handlers({ path: '//form', role: 'BOSS' });
    const admin = findNode(formTree, 'admin');
    assert.ok(admin, 'на проекте WORK HUB есть контейнер «Админка»');
    assert.equal(admin.group, 'plugins', 'формы плагинов — единая группа plugins');
    const adminSubs = (admin.items || []).map(i => i.id);
    for (const sub of ['billing-desk', 'support-desk', 'nodes-desk', 'marketplace-hub'])
        assert.ok(adminSubs.includes(sub), `в «Админке» проекта нет субформы ${sub}: ${adminSubs.join(', ')}`);
    assert.ok(!findNode(formTree, 'cabinet'), 'на проекте WORK HUB нет клиентского «Личного кабинета»');

    // Роль «Биллинг и Лицензии» видит только делегированные ей плагины (billing + licensing)
    const billingRole = await WORK.get_item('/PROJECTS/work_hub/Биллинг и Лицензии');
    const billingForm = await billingRole.handlers({ path: '//form', role: 'BOSS' });
    const billingAdmin = findNode(billingForm, 'admin');
    assert.ok(billingAdmin, 'у роли с LINKS есть «Админка»');
    const billingSubs = (billingAdmin.items || []).map(i => i.id);
    assert.ok(billingSubs.includes('billing-desk') && billingSubs.includes('support-desk'), `делегированные субформы billing/licensing: ${billingSubs.join(', ')}`);
    assert.ok(!billingSubs.includes('nodes-desk') && !billingSubs.includes('marketplace-hub'), 'неделегированные субформы скрыты от роли');
    assert.ok(!findNode(billingForm, 'cabinet'), 'клиентский кабинет не виден рабочей роли');

    // Клиентская роль: allowAllUsers, portalRole и «Личный кабинет» из трёх профильных плагинов по LINKS
    const clientRole = await WORK.get_item('/PROJECTS/work_hub/Клиент');
    assert.equal(clientRole?.DATA?.portalRole, true, 'роль «Клиент» помечена portalRole');
    const clientForm = await clientRole.handlers({ path: '//form', role: 'USER' });
    const cabinet = findNode(clientForm, 'cabinet');
    assert.ok(cabinet, 'роль «Клиент» получает «Личный кабинет» из профильных плагинов');
    const cabSubs = (cabinet.items || []).map(i => i.id);
    for (const sub of ['my-servers', 'my-wallet', 'marketplace-client'])
        assert.ok(cabSubs.includes(sub), `в «Личном кабинете» нет субформы ${sub}: ${cabSubs.join(', ')}`);
    for (const old of ['my-licenses', 'my-support'])
        assert.ok(!cabSubs.includes(old), `устаревшая субформа ${old} должна отсутствовать`);
    assert.ok(!findNode(clientForm, 'admin'), '«Админка» клиенту не видна');
    const byPlugin = Object.fromEntries((cabinet.items || []).map(i => [i.id, i.pluginPath]));
    assert.equal(byPlugin['my-servers'], '/PROJECTS/work_hub/licensing', 'my-servers приходит из плагина licensing');
    assert.equal(byPlugin['my-wallet'], '/PROJECTS/work_hub/billing', 'my-wallet приходит из плагина billing');
    assert.equal(byPlugin['marketplace-client'], '/PROJECTS/work_hub/marketplace', 'marketplace-client приходит из плагина marketplace');

    // Портальный клиент без назначений (сессия без ролей): кабинет виден, «Админка» скрыта,
    // а плагины из LINKS портальной роли читаются для передачи pluginSource в формы.
    const clientSess = { uid: 'UCLIENT000000001', principal: { kind: 'user', id: 'UCLIENT000000001' } };
    const clientFormSession = await clientRole.handlers({ path: '//form', session: clientSess });
    const cabinetSession = findNode(clientFormSession, 'cabinet');
    assert.ok(cabinetSession, 'портальный клиент получает «Личный кабинет»');
    const sessionSubs = (cabinetSession.items || []).map(i => i.id);
    for (const sub of ['my-servers', 'my-wallet', 'marketplace-client'])
        assert.ok(sessionSubs.includes(sub), `у портального клиента нет субформы ${sub}: ${sessionSubs.join(', ')}`);
    assert.ok(!findNode(clientFormSession, 'admin'), '«Админка» скрыта от портального клиента');
    for (const plugin of ['licensing', 'billing', 'marketplace']) {
        const item = await WORK.get_item(`/PROJECTS/work_hub/${plugin}`, 0, undefined, { session: clientSess });
        assert.equal(item?.path, `/PROJECTS/work_hub/${plugin}`, `портальному клиенту доступен плагин ${plugin} по LINKS`);
    }
    const licForClient = await WORK.get_item('/PROJECTS/work_hub/licensing', 0, undefined, { session: clientSess });
    await assert.rejects(
        () => licForClient.support_desk_list({ session: clientSess }),
        /Доступ запрещён/,
        'операторский метод поддержки недоступен клиенту с правом read',
    );
    const portalLinksTree = await clientRole.link_tree({ session: clientSess });
    assert.ok(Array.isArray(portalLinksTree) && portalLinksTree.length > 0, 'link_tree портальной роли отдаёт LINKS для вошедшего клиента');
    const linksMod = await import(pathToFileURL(path.join(ROOT, 'sources/server/access/links.js')).href);
    // Ссылки ролей относятся к прикладным узлам (не к самому $plugin-корню): проверяем путь плагина как прикладной класс.
    const scoped = await linksMod.scopeLinks({ path: '/PROJECTS/work_hub/licensing', type: '$handler', DATA: {} }, { session: clientSess });
    assert.ok(scoped.length > 0 && scoped.every(l => l.access === 'read'), 'scopeLinks портальной роли даёт только чтение');

    // activateWorkHubRoutes направляет portalPath на роль «Клиент»
    const saved = [];
    const rootMock = {
        assertAccess: async () => true,
        http_routes_get: async () => ({ routes: [] }),
        http_routes_save: async ({ post }) => { saved.push(post); return post; },
    };
    const { activateWorkHubRoutes } = await import(pathToFileURL(path.join(ROOT, 'sources/modules/work-hub/index.js')).href);
    await activateWorkHubRoutes(rootMock, project, {});
    assert.equal(saved.at(-1)?.portalPath, '/PROJECTS/work_hub/Клиент', 'portalPath ведёт в клиентскую роль');
});
