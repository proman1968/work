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

const pagesOf = (handlersRoot) => {
    const out = [];
    const walk = (node) => {
        for (const ch of node?.items || []) {
            if (ch.type === '$handler')
                out.push(ch.id);
            walk(ch);
        }
    };
    walk(handlersRoot?.items?.find(x => x.id === 'pages'));
    return out;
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
    fs.writeFileSync(routesFile, JSON.stringify({ primaryHost: 'license.odant.org', portalPath: '', routes }, null, 2), 'utf8');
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

test('WORK HUB pages: меню pages проекта, плагинов и ролей; «Сайт» удалён', async () => {
    const project = await WORK.get_item('/PROJECTS/work_hub');
    const projectPages = pagesOf(await project.handlers());
    for (const name of ['landing', 'showcase', 'cabinet', 'catalog'])
        assert.ok(projectPages.includes(name), `на проекте WORK HUB нет страницы ${name} в pages`);
    assert.ok(!projectPages.includes('site'), 'страница site должна исчезнуть из меню pages');

    const landingPlugin = await WORK.get_item('/PROJECTS/work_hub/landing');
    const pluginPages = pagesOf(await landingPlugin.handlers());
    assert.ok(pluginPages.includes('landing'), 'у плагина landing должна быть своя страница landing');
    const pluginPagesNode = (await landingPlugin.handlers()).items.find(x => x.id === 'pages');
    const landingNode = pluginPagesNode.items.find(x => x.id === 'landing');
    assert.ok(!(landingNode.items || []).some(x => x.id === 'assets'), 'assets не должен попадать в меню pages как отдельный пункт');

    const rolePages = {
        'Директор Хаба': { has: ['landing', 'showcase', 'cabinet', 'catalog'], not: [] },
        'Модератор Маркетплейса': { has: ['showcase'], not: ['landing', 'cabinet', 'catalog'] },
        'Биллинг и Лицензии': { has: ['cabinet'], not: ['landing', 'showcase', 'catalog'] },
        'Поддержка и Партнёры': { has: ['catalog'], not: ['landing', 'showcase', 'cabinet'] },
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

test('WORK HUB pages: http-routes.json с page отдаёт page.html и открывает public: true $handler анонимно', async () => {
    const cases = [
        ['work.odant.org', '/', 'landing', '/PROJECTS/work_hub/landing'],
        ['work.odant.org', '/market/', 'showcase', '/PROJECTS/work_hub/marketplace'],
        ['work.odant.org', '/cabinet/', 'cabinet', '/PROJECTS/work_hub/licensing'],
        ['work.odant.org', '/nodes/', 'catalog', '/PROJECTS/work_hub/nodes_registry'],
        ['market.odant.org', '/', 'showcase', '/PROJECTS/work_hub/marketplace'],
        ['support.odant.org', '/', 'cabinet', '/PROJECTS/work_hub/licensing'],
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
    assert.equal((await httpReq('work.odant.org', '/market')).status, 302);
    assert.equal((await httpReq('work.odant.org', '/nodes')).status, 302);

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
        '/PROJECTS/work_hub/licensing/~/handlers//cabinet/~/class.js',
        '/PROJECTS/work_hub/marketplace/~/handlers//showcase/~/assets/odant-logo.png',
        '/PROJECTS/work_hub/nodes_registry/~/handlers//catalog/~/class.js',
    ]) {
        const res = await httpReq('work.odant.org', assetPath);
        assert.equal(res.status, 200, assetPath);
    }
    // Те же страницы открываются по WORK-адресам (проект, плагин, профильная роль) через системный page.html
    for (const [reqPath, handler] of [
        ['/PROJECTS/work_hub/~/handlers/pages/landing/', 'landing'],
        ['/PROJECTS/work_hub/landing/~/handlers/pages/landing/', 'landing'],
        ['/PROJECTS/work_hub/~/handlers/pages/showcase/', 'showcase'],
        ['/PROJECTS/work_hub/Модератор Маркетплейса/~/handlers/pages/showcase/', 'showcase'],
        ['/PROJECTS/work_hub/Биллинг и Лицензии/~/handlers/pages/cabinet/', 'cabinet'],
        ['/PROJECTS/work_hub/Поддержка и Партнёры/~/handlers/pages/catalog/', 'catalog'],
    ]) {
        const res = await httpReq('license.odant.org', reqPath);
        assert.equal(res.status, 200, `WORK ${reqPath}`);
        assert.ok(res.text().includes(`const page_handler = "${handler}";`), `WORK ${reqPath}: page_handler=${handler}`);
    }
    const roleAsset = await httpReq('license.odant.org', '/PROJECTS/work_hub/Модератор Маркетплейса/~/handlers/pages/showcase/~/assets/odant-logo.png');
    assert.equal(roleAsset.status, 200, 'ресурсы страницы роли берутся через ancestor-слой');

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
    assert.equal(find('work.odant.org', '/cabinet')?.page, 'cabinet');
    assert.equal(find('work.odant.org', '/cabinet')?.target, '/PROJECTS/work_hub/licensing');
    assert.equal(find('market.odant.org', '/')?.page, 'showcase');
    assert.equal(find('market.odant.org', '/')?.target, '/PROJECTS/work_hub/marketplace');
    assert.equal(find('support.odant.org', '/')?.page, 'cabinet');
    assert.equal(find('support.odant.org', '/')?.target, '/PROJECTS/work_hub/licensing');
    assert.equal(find('work.odant.org', '/nodes')?.page, 'catalog');
    assert.equal(find('work.odant.org', '/nodes')?.target, '/PROJECTS/work_hub/nodes_registry');
    for (const r of currentRoutes.filter(r => r.page))
        assert.ok(r.target && r.target.startsWith('/PROJECTS/work_hub/'), `${r.id}: page-маршрут ведёт на узел плагина`);
});
