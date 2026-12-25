/**
 * Единый вход WORK на публичном лендинге (плагин /PLUGINS/landing):
 *  - шапка без Маркетплейса/NODES, с кнопками «Личный кабинет», item-icon и «Выйти» для вошедшего;
 *  - старая OTP-модалка и odant_work_session удалены с лендинга;
 *  - API личного кабинета (/api/auth/me, /api/cabinet/*, /api/auth/accept-oferta) принимает штатную сессию WORK;
 *  - гостю доступны только публичная страница и её библиотечные модули.
 */
import '../sources/reactor.js';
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

function httpReq(host, reqPath, { method = 'GET', cookie = '', body = null } = {}) {
    return new Promise((resolve, reject) => {
        const headers = { Host: host };
        if (cookie) headers.Cookie = cookie;
        if (body) {
            headers['Content-Type'] = 'application/json';
            headers.Origin = `http://${host}`;
            headers['Sec-Fetch-Site'] = 'same-origin';
        }
        const req = http.request({ host: '127.0.0.1', port: basePort, path: encodeURI(reqPath), method, headers }, (res) => {
            const chunks = [];
            res.on('data', c => chunks.push(c));
            res.on('end', () => resolve({
                status: res.statusCode,
                headers: res.headers,
                text() { return Buffer.concat(chunks).toString('utf8'); },
                json() { return JSON.parse(Buffer.concat(chunks).toString('utf8')); },
            }));
        });
        req.on('error', reject);
        if (body) req.write(JSON.stringify(body));
        req.end();
    });
}

before(async () => {
    prevCwd = process.cwd();
    prevWork = globalThis.WORK;
    delete process.env.WORK_DEV;
    tmp = fs.mkdtempSync(path.join(process.env.TEMP || '/tmp', 'work-landing-auth-'));
    fs.mkdirSync(path.join(tmp, 'PLUGINS'), { recursive: true });
    fs.cpSync(path.join(ROOT, '$server'), path.join(tmp, '$server'), {
        recursive: true,
        filter: (src) => !/[\\/]#system(?:[\\/]|$)/.test(src),
    });
    fs.cpSync(path.join(ROOT, 'PLUGINS', '$domain'), path.join(tmp, 'PLUGINS', '$domain'), { recursive: true });
    for (const plugin of ['landing', 'licensing'])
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
    fs.cpSync(path.join(ROOT, 'oda'), path.join(tmp, 'oda'), { recursive: true });
    process.chdir(tmp);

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
            { id: 'landing-test-api', host: '*', pathPrefix: '/api', target: '/PLUGINS/licensing', handler: 'handlers/http/index.js', isolateSession: false },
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

test('1. Лендинг: шапка без Маркетплейса/NODES, вход через WORK, item-icon и кнопка «Выйти»', () => {
    const classFile = path.join(tmp, 'PLUGINS/landing/$plugin/$folder/$class/$structure/$server/handlers/pages/landing/$handler/class.js');
    const pageFile = path.join(tmp, 'PLUGINS/landing/$plugin/$folder/$class/$structure/$server/handlers/pages/landing/$handler/page.js');
    const classSrc = fs.readFileSync(classFile, 'utf-8');
    const pageSrc = fs.readFileSync(pageFile, 'utf-8');

    assert.ok(!classSrc.includes('id="linkMarket"') && !classSrc.includes('id="linkNodes"'), 'в шапке нет ссылок Маркетплейса и Сети NODES');
    assert.ok(!classSrc.includes('id="hubMarketWidget"') && !classSrc.includes('id="hubNodesWidget"'), 'на первом экране нет виджетов Маркетплейса и NODES');
    assert.ok(!classSrc.includes('class="hub-ecosystem"') && !classSrc.includes('hub-hero'), 'нет дублирующих карточек/hero экосистемы');
    assert.ok(!classSrc.includes('id="authModal"') && !classSrc.includes('id="authOfertaCheck"'), 'старая OTP-модалка лендинга удалена');
    assert.ok(classSrc.includes('id="workAuthModal"') && classSrc.includes('id="workAuthProfileHost"'), 'штатный диалог входа/профиля WORK на месте');
    assert.ok(classSrc.includes('id="btnCabinet"') && classSrc.includes('id="btnUser"') && classSrc.includes('id="btnLogout"'), 'кнопки личного кабинета, пользователя и выхода на месте');
    assert.ok(classSrc.includes('<item-icon id="workUserIcon"'), 'иконка пользователя — штатный item-icon');
    assert.ok(/imports:\s*\[[^\]]*\/~\/lib\/icon\/icon\.js[^\]]*\/~\/lib\/user-profile\/user-profile\.js/.test(classSrc), 'подключены библиотечные item-icon и user-profile');

    assert.ok(!pageSrc.includes('odant_work_session') && !pageSrc.includes('/api/auth/send-code') && !pageSrc.includes('/api/auth/verify-code'), 'самодельная OTP-сессия лендинга удалена');
    assert.ok(!pageSrc.includes('openAuth(') && !pageSrc.includes('hydrateCachedUser('), 'старые функции входа удалены');
    assert.ok(pageSrc.includes('/~/handlers//explorer/index.html'), 'личный кабинет ведёт в explorer к форме «Поддержка» пользователя');
    assert.ok(pageSrc.includes('support/my-servers'), 'переход из «Открыть личный кабинет» открывает «Мои серверы»');
    assert.ok(pageSrc.includes('view=support/my-servers') || pageSrc.includes("MY_SERVERS_VIEW = 'support/my-servers'"), 'целевое представление кабинета — «Мои серверы»');
    assert.ok(pageSrc.includes("WORK?.authEvents?.addEventListener?.('auth'"), 'лендинг подписан на события входа/выхода WORK');
});

test('2. Гость: публичная страница и библиотечные модули доступны без сессии', async () => {
    const root = await httpReq('work.example.org', '/');
    assert.equal(root.status, 200);
    assert.match(root.text(), /const PUBLIC_PAGE = true;/);
    assert.ok(root.text().includes('const page_handler = "landing";'));

    for (const p of [
        '/~/handlers/pages/landing/~/class.js',
        '/~/handlers/pages/landing/~/page.js',
        '/~/lib/icon/icon.js',
        '/~/lib/user-profile/user-profile.js',
        '/~/lib/dialogs/popover/popover.js',
    ]) {
        const res = await httpReq('work.example.org', p);
        assert.equal(res.status, 200, `${p} должен быть доступен гостю`);
        assert.ok(res.text().length > 50, `${p} не пустой`);
    }
});

test('3. Сессия WORK: /api/auth/me, оферта, заказы, профиль и обращения работают через /api/cabinet/*', async () => {
    const session = globalThis.$server.get_session();
    session.uid = CLIENT;
    const cookie = `ssid=${session.ssid}`;
    try {
        const me1 = await httpReq('work.example.org', '/api/auth/me', { cookie });
        assert.equal(me1.status, 200, me1.text());
        const me1j = me1.json();
        assert.equal(me1j.authenticated, true);
        assert.equal(me1j.user.email, 'client@example.org');
        assert.equal(me1j.user.ofertaAccepted, false, 'первый вход WORK создаёт клиентский профиль без подписанной оферты');

        const noOferta = await httpReq('work.example.org', '/api/cabinet/orders/draft', {
            method: 'POST',
            cookie,
            body: { includeBasePak: false, tier: 'business', addonSeats: 10, years: 1 },
        });
        assert.equal(noOferta.status, 403, noOferta.text());
        assert.equal(noOferta.json().code, 'OFERTA_REQUIRED');

        const accept = await httpReq('work.example.org', '/api/auth/accept-oferta', { method: 'POST', cookie, body: {} });
        assert.equal(accept.status, 200, accept.text());
        assert.equal(accept.json().ofertaAccepted, true);
        assert.ok(String(accept.json().ofertaSignatureId || '').startsWith('PEP-'));

        const draft = await httpReq('work.example.org', '/api/cabinet/orders/draft', {
            method: 'POST',
            cookie,
            body: { includeBasePak: false, tier: 'business', addonSeats: 10, years: 1 },
        });
        assert.equal(draft.status, 200, draft.text());
        const draftJ = draft.json();
        assert.ok(draftJ.order?.orderId, 'черновик заказа создан');
        assert.equal(draftJ.order.ownerAccountId, draftJ.user.userId, 'заказ привязан к клиенту WORK');

        const invoice = await httpReq('work.example.org', `/api/orders/${encodeURIComponent(draftJ.order.orderId)}/invoice`, { cookie });
        assert.equal(invoice.status, 200, invoice.text().slice(0, 200));
        assert.ok(invoice.text().includes(draftJ.order.orderId), 'счёт открывается по сессии WORK');

        const profile = await httpReq('work.example.org', '/api/cabinet/profile', {
            method: 'POST',
            cookie,
            body: { companyName: 'ООО «Тест»', inn: '7701234567' },
        });
        assert.equal(profile.status, 200, profile.text());
        assert.equal(profile.json().user.companyName, 'ООО «Тест»');

        const tickets = await httpReq('work.example.org', '/api/cabinet/tickets', { cookie });
        assert.equal(tickets.status, 200, tickets.text());
        assert.ok(Array.isArray(tickets.json().tickets));
    }
    finally {
        delete globalThis.$server.sessions[session.ssid];
    }
});
