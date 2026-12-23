/**
 * Встроенный прокси-браузер WORK (sources/modules/web-proxy + tools/browser.js)
 * и обмен файлами / статусы небраузерной песочницы Docker (sandbox_* / computer_status).
 */
import '../sources/reactor.js';
import { it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { $server } from '../sources/server/server.js';
import { createEnv } from '../sources/modules/agent/index.js';
import { decide } from '../sources/modules/agent/permissions.js';
import { loadSandboxConfig } from '../sources/modules/sandbox/config.js';
import { setDockerForTests, resetDockerForTests } from '../sources/modules/sandbox/driver.js';
import { ensureComputer, resetRegistryForTests } from '../sources/modules/sandbox/manager.js';
import { browserTools } from '../sources/modules/agent/tools/browser.js';
import { sandboxTools } from '../sources/modules/agent/tools/sandbox.js';
import {
    assertPublicPageUrl,
    ensureProxySession,
    proxyUrlOf,
    handleWebProxyHttp,
    rewriteHtmlForProxy,
    rewriteCssUrls,
    storeSetCookies,
    getCookieHeader,
    clearUserCookies,
    extractDomSnapshotFromHtml,
    fetchDomFallback,
    getTaskBrowserState,
    resolveBrowserRpc,
} from '../sources/modules/web-proxy/index.js';
import { fakeDocker } from './helpers/fake-docker.js';

let tmp, root, previous;
function write(p, data) { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, data); }
function ctx(uid = 'user9', extra = {}) {
    return {
        session: { uid },
        task: { path: '/USERS/' + uid + '/$user/task/2026-12-15/1.task' },
        host: { mode: 'auto', allowed: new Set(), emit: () => {}, save: async () => {} },
        signal: new AbortController().signal,
        ...extra,
    };
}

before(async () => {
    previous = process.cwd();
    const tempRoot = path.join(process.env.TEMP || os.tmpdir(), 'opencode');
    await fsp.mkdir(tempRoot, { recursive: true });
    tmp = await fsp.mkdtemp(path.join(tempRoot, 'browser-test-'));
    root = path.join(tmp, 'work');
    write(path.join(root, '$server/class.js'), `export default { '#security': { BOSS: ['admin'] } }`);
    for (const p of ['$server/$folder', '$server/$folder/$class', '$server/$folder/$file']) write(path.join(root, p, 'class.js'), 'export default {}');
    process.chdir(root); globalThis.WORK = new $server();
    resetRegistryForTests();
});
after(async () => {
    resetDockerForTests(); resetRegistryForTests();
    await new Promise(r => setTimeout(r, 300));
    process.chdir(previous);
    await fsp.rm(tmp, { recursive: true, force: true }).catch(() => {});
});

it('прокси-браузер: валидация URL, rewrite HTML/CSS, CookieJar по uid и DOM-снимок с [ref]', async () => {
    assert.equal(assertPublicPageUrl('https://example.com/a'), 'https://example.com/a');
    assert.throws(() => assertPublicPageUrl('ftp://x'), /только http/);
    assert.throws(() => assertPublicPageUrl('https://u:p@example.com'), /учётными данными/);

    const sess = ensureProxySession({ uid: 'u1', taskPath: '/T1' });
    const html = `<html><head><meta http-equiv="Content-Security-Policy" content="default-src 'self'"><link rel="stylesheet" href="/app.css"></head><body><a href="/login" target="_blank">Войти</a><form action="/post"><input type="text" placeholder="Имя"><input type="password" value="secret123"></form></body></html>`;
    const rewritten = rewriteHtmlForProxy(html, { token: sess.token, targetUrl: 'https://example.com/home', bridgeSecret: sess.bridgeSecret });
    assert.ok(!rewritten.includes('Content-Security-Policy'), 'meta CSP вырезан');
    assert.ok(rewritten.includes('data-work-proxy-bridge="1"'), 'мост внедрён');
    assert.ok(rewritten.includes(proxyUrlOf(sess.token, 'https://example.com/app.css')), 'относительный CSS переписан');
    assert.ok(rewritten.includes(proxyUrlOf(sess.token, 'https://example.com/login')), 'ссылка переписана');
    assert.doesNotMatch(rewritten, /<a\b[^>]*target\s*=\s*["']?_blank/i, 'target=_blank убран');

    const css = rewriteCssUrls('body { background: url("/bg.png"); }', sess.token, 'https://example.com/app.css');
    assert.ok(css.includes(proxyUrlOf(sess.token, 'https://example.com/bg.png')));

    storeSetCookies('u1', 'https://example.com/login', ['sid=abc123; Path=/; HttpOnly', 'prefs=1; Domain=example.com']);
    assert.match(getCookieHeader('u1', 'https://sub.example.com/x'), /prefs=1/);
    assert.doesNotMatch(getCookieHeader('u2', 'https://example.com/'), /sid=/);
    clearUserCookies('u1');
    assert.equal(getCookieHeader('u1', 'https://example.com/'), '');

    const snap = extractDomSnapshotFromHtml(html, 'https://example.com/home');
    assert.match(snap.text, /\[1\] link "Войти" -> https:\/\/example\.com\/login/);
    assert.match(snap.text, /\[2\] input\(text\) "Имя"/);
    assert.match(snap.text, /\[3\] input\(password\)/);
    assert.ok(!snap.text.includes('secret123'), 'значение пароля не должно попадать в снимок');
});

it('прокси HTTP-обработчик /_web/<token>/: блокирует приватные IP и отдаёт переписанную страницу без set-cookie/XFO', async () => {
    const extSrv = http.createServer((req, res) => {
        const path = new URL(req.url, 'http://x').pathname;
        if (path === '/redirect') {
            res.writeHead(302, { Location: '/landing', 'Set-Cookie': 'hop=1; Path=/; HttpOnly' });
            return res.end();
        }
        if (path === '/loop') {
            res.writeHead(302, { Location: '/loop' });
            return res.end();
        }
        if (path === '/error500') {
            res.writeHead(500, { 'Content-Type': 'text/html; charset=utf-8' });
            return res.end('<html><body>Ошибка сервера</body></html>');
        }
        if (path === '/notfound') {
            res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
            return res.end('<html><body>Нет страницы</body></html>');
        }
        res.writeHead(200, {
            'Content-Type': 'text/html; charset=utf-8',
            'X-Frame-Options': 'DENY',
            'Content-Security-Policy': "frame-ancestors 'none'",
            'Set-Cookie': 'ext_sid=xyz; Path=/; HttpOnly',
        });
        res.end('<html><head></head><body><h1>Привет прокси</h1><a href="/next">Далее</a></body></html>');
    });
    await new Promise(r => extSrv.listen(0, '127.0.0.1', r));
    const extPort = extSrv.address().port;

    const netOpts = {
        lookup: async () => [{ address: '127.0.0.1', family: 4 }],
        // В тесте подменяем isPrivate только для тестового домена example.test, но настоящий 10.0.0.1 остаётся приватным
        isPrivate: ip => ip === '10.0.0.1',
    };
    const sess = ensureProxySession({ uid: 'uProxy', taskPath: '/T_PROXY' });
    const proxySrv = http.createServer(async (req, res) => {
        const handled = await handleWebProxyHttp(req, res, undefined, { netOpts });
        if (!handled) {
            res.writeHead(404);
            res.end();
        }
    });
    await new Promise(r => proxySrv.listen(0, '127.0.0.1', r));
    const proxyPort = proxySrv.address().port;

    try {
        const target = `http://example.test:${extPort}/start`;
        const r = await fetch(`http://127.0.0.1:${proxyPort}${proxyUrlOf(sess.token, target)}`);
        assert.equal(r.status, 200);
        assert.equal(r.headers.get('x-frame-options'), null, 'X-Frame-Options срезан');
        assert.equal(r.headers.get('content-security-policy'), null, 'CSP срезан');
        assert.equal(r.headers.get('set-cookie'), null, 'Set-Cookie внешнего сайта не пробрасывается клиенту');
        const body = await r.text();
        assert.match(body, /Привет прокси/);
        assert.match(body, /data-work-proxy-bridge="1"/);
        assert.match(getCookieHeader('uProxy', target), /ext_sid=xyz/, 'cookie сохранён в серверном jar');

        // Навигация документа в iframe (Sec-Fetch-Dest: iframe, Mode: navigate) обновляет состояние задачи
        const frameTarget = `http://example.test:${extPort}/frame`;
        const rFrame = await fetch(`http://127.0.0.1:${proxyPort}${proxyUrlOf(sess.token, frameTarget)}`, {
            headers: { 'sec-fetch-dest': 'iframe', 'sec-fetch-mode': 'navigate' },
        });
        assert.equal(rFrame.status, 200);
        assert.equal(getTaskBrowserState('uProxy', '/T_PROXY')?.url, frameTarget, 'iframe-навигация обновила URL задачи');

        // XHR/fetch страницы за HTML-фрагментом (Sec-Fetch-Dest: empty) не перетирает URL задачи
        const landingUrl = `http://example.test:${extPort}/landing`;
        const rXhr = await fetch(`http://127.0.0.1:${proxyPort}${proxyUrlOf(sess.token, landingUrl)}`, {
            headers: { 'sec-fetch-dest': 'empty', 'sec-fetch-mode': 'cors' },
        });
        assert.equal(rXhr.status, 200);
        assert.equal(getTaskBrowserState('uProxy', '/T_PROXY')?.url, frameTarget, 'XHR-фрагмент не сменил URL задачи');

        // 302-редирект: прокси идёт по нему вручную, сохраняя Set-Cookie с промежуточного хопа
        const redirTarget = `http://example.test:${extPort}/redirect`;
        const rRedir = await fetch(`http://127.0.0.1:${proxyPort}${proxyUrlOf(sess.token, redirTarget)}`);
        assert.equal(rRedir.status, 200, 'редирект сайта не должен падать «Слишком много перенаправлений»');
        assert.equal(rRedir.headers.get('x-work-proxy-url'), encodeURIComponent(`http://example.test:${extPort}/landing`));
        assert.match(await rRedir.text(), /Привет прокси/);
        assert.match(getCookieHeader('uProxy', redirTarget), /hop=1/, 'cookie промежуточного редиректа сохранён');

        // Реальная петля редиректов: 502-страница с мостом и статусом/ошибкой для снимка
        const rLoop = await fetch(`http://127.0.0.1:${proxyPort}${proxyUrlOf(sess.token, `http://example.test:${extPort}/loop`)}`);
        assert.equal(rLoop.status, 502);
        const loopBody = await rLoop.text();
        assert.match(loopBody, /Слишком много перенаправлений/);
        assert.match(loopBody, /data-work-proxy-bridge="1"/, 'страница ошибки тоже с мостом для снимка');
        assert.match(loopBody, /"status":502/);
        assert.match(loopBody, /"proxyError":"Слишком много перенаправлений"/);

        // DOM-fallback: 404 — открытая страница со статусом; 5xx — ошибка открытия
        const fb404 = await fetchDomFallback('uProxy', `http://example.test:${extPort}/notfound`, { netOpts });
        assert.equal(fb404.status, 404);
        assert.match(fb404.text, /Нет страницы/);
        await assert.rejects(fetchDomFallback('uProxy', `http://example.test:${extPort}/error500`, { netOpts }), /HTTP 500/);

        // 10.0.0.1 должен быть заблокирован (403)
        const rPriv = await fetch(`http://127.0.0.1:${proxyPort}${proxyUrlOf(sess.token, 'http://10.0.0.1/admin')}`);
        assert.equal(rPriv.status, 403);
    }
    finally {
        await new Promise(r => proxySrv.close(r));
        await new Promise(r => extSrv.close(r));
        clearUserCookies('uProxy');
    }

    // Сквозной тест через createRequestHandler() из http-server.js: OPTIONS preflight на /_web/ не глушится общим CORS-блоком
    const { createRequestHandler } = await import('../sources/host/http-server.js');
    const fullSrv = http.createServer(createRequestHandler());
    await new Promise(r => fullSrv.listen(0, '127.0.0.1', r));
    const fullPort = fullSrv.address().port;
    try {
        const optRes = await fetch(`http://127.0.0.1:${fullPort}/_web/${sess.token}/?u=https%3A%2F%2Fexample.com%2Fapi`, {
            method: 'OPTIONS',
            headers: { Origin: 'null', 'Access-Control-Request-Method': 'POST' },
        });
        assert.equal(optRes.status, 204);
        assert.equal(optRes.headers.get('access-control-allow-origin'), '*', 'CORS preflight для opaque origin разрешён');

        const otherOpt = await fetch(`http://127.0.0.1:${fullPort}/`, {
            method: 'OPTIONS',
            headers: { Origin: 'https://evil.example' },
        });
        assert.equal(otherOpt.status, 204);
        assert.equal(otherOpt.headers.get('access-control-allow-origin'), null, 'на прочих маршрутах CORS по-прежнему закрыт');
    }
    finally {
        await new Promise(r => fullSrv.close(r));
    }
});

it('инструменты browser_*: open -> RPC в UI, click/type/select и разрешения по домену', async () => {
    const t = name => browserTools.find(x => x.name === name);
    const events = [];
    const c = ctx('user9', {
        host: {
            mode: 'auto',
            allowed: new Set(),
            emit: (ev) => {
                events.push(ev);
                if (ev.field === 'browser_cmd') {
                    setImmediate(() => {
                        // Чужой пользователь не может разрезолвить чужую RPC-команду
                        assert.equal(resolveBrowserRpc(ev.reqId, { ok: true, result: {} }, 'otherUser'), false);
                        if (ev.op === 'open')
                            resolveBrowserRpc(ev.reqId, { ok: true, url: ev.args.url, title: 'Test', result: { title: 'Test', url: ev.args.url, text: '[1] button "Go"' } }, 'user9');
                        else if (ev.op === 'click')
                            resolveBrowserRpc(ev.reqId, { ok: true, result: { label: 'клик [1] Go' } }, 'user9');
                        else if (ev.op === 'type')
                            resolveBrowserRpc(ev.reqId, { ok: true, result: { label: 'ввод в [2]' } }, 'user9');
                        else if (ev.op === 'select')
                            resolveBrowserRpc(ev.reqId, { ok: true, result: { label: 'выбрано «a» в [3]' } }, 'user9');
                    });
                }
            },
            save: async () => {},
        },
    });
    const open = await t('browser_open').run({ url: 'https://example.com' }, c);
    assert.match(open, /\[1\] button "Go"/);
    assert.ok(events.some(e => e.field === 'browser_state' && e.url === 'https://example.com/'));

    const clickVerdict = await decide(t('browser_click'), { ref: 1 }, c);
    assert.equal(clickVerdict.verdict, 'ask');
    assert.equal(clickVerdict.scope?.key, 'browser:page:example.com');

    assert.match(await t('browser_click').run({ ref: 1 }, c), /клик \[1\]/);
    assert.match(await t('browser_type').run({ ref: 2, text: 'hi' }, c), /ввод в \[2\]/);
    assert.match(await t('browser_select').run({ ref: 3, value: 'a' }, c), /выбрано/);
});

it('browser_open: ошибка UI-браузера (5xx/прокси) пробрасывается как ошибка инструмента', async () => {
    const t = name => browserTools.find(x => x.name === name);
    const uidErr = 'userErr';
    const cErr = ctx(uidErr, {
        host: {
            mode: 'auto',
            allowed: new Set(),
            save: async () => {},
            emit: ev => {
                if (ev.field === 'browser_cmd' && ev.op === 'open')
                    setImmediate(() => resolveBrowserRpc(ev.reqId, { ok: false, error: 'HTTP 502: Слишком много перенаправлений', url: 'https://example.com/' }, uidErr));
            },
        },
    });
    await assert.rejects(t('browser_open').run({ url: 'https://example.com' }, cErr), /HTTP 502/);
});

it('import/export: roundtrip между деревом и песочницей', async () => {
    setDockerForTests(fakeDocker());
    write(path.join(root, 'USERS', 'user9', '$user', 'class.js'), `export default { label: 'U9' }`);
    write(path.join(root, 'BOX', '$class', 'class.js'), `export default { label: 'Box', ROLES: { WORKER: { label: 'Сотрудник' } }, '#security': { WORKER: ['user9'] } }`);
    const imp = sandboxTools.find(t => t.name === 'sandbox_import');
    const exp = sandboxTools.find(t => t.name === 'sandbox_export');
    const c = ctx('user9');
    write(path.join(root, 'BOX', 'imp.bin'), Buffer.from('данные-импорт', 'utf-8'));
    WORK.reset();
    const r1 = await imp.run({ from: '/BOX/imp.bin', to: 'w/imp.bin' }, c);
    assert.match(r1, /записано/);
    await assert.rejects(imp.run({ from: '/BOX/нет-такого.bin', to: 'w/x' }, c), /не найдено/);
    const r2 = await exp.run({ from: 'w/imp.bin', to: '/BOX/exp.bin' }, c);
    assert.match(r2, /сохранено в WORK: (\S+)/);
    const savedPath = r2.match(/сохранено в WORK: (\S+)/)[1];
    const { getItem } = await import('../sources/modules/agent/tools/work.js');
    const back = await getItem(savedPath, c);
    const loaded = await (Array.isArray(back) ? back[0] : back).load({ session: c.session });
    assert.equal(Buffer.isBuffer(loaded) ? loaded.toString('utf-8') : String(loaded), 'данные-импорт');
    resetRegistryForTests();
});

it('видимость и разрешения: browser_* доступны без Docker, план запрещает click, export в систему спрашивает', async () => {
    resetDockerForTests();
    const env = await createEnv({ place: WORK, session: { uid: 'user' } });
    const names = (await env.makeTools()).map(t => t.name);
    for (const n of ['browser_open', 'browser_snapshot', 'browser_click', 'browser_type', 'browser_select', 'browser_nav', 'browser_handoff'])
        assert.ok(names.includes(n), n);
    assert.ok(!names.includes('open_page'), 'open_page упразднён');
    assert.ok(!names.some(n => n.startsWith('chrome_')), 'chrome_* упразднён');

    const open = browserTools.find(t => t.name === 'browser_open');
    const click = browserTools.find(t => t.name === 'browser_click');
    const exp = sandboxTools.find(t => t.name === 'sandbox_export');
    const auto = { mode: 'auto', allowed: new Set() };
    assert.equal((await decide(open, { url: 'https://x' }, { host: auto })).verdict, 'allow');
    assert.equal((await decide(open, { url: 'https://x' }, { host: { mode: 'plan' } })).verdict, 'allow');
    assert.equal((await decide(click, { ref: 1 }, { host: { mode: 'plan' } })).verdict, 'deny');
    assert.equal((await decide(exp, { from: 'a', to: '/USERS/user/work/f' }, { host: auto })).verdict, 'allow');
    const ask = await decide(exp, { from: 'a', to: '/$server/x' }, { host: auto });
    assert.equal(ask.verdict, 'ask');
});

it('computer_status all: админ видит чужие, пользователь — нет', async () => {
    const docker = fakeDocker();
    setDockerForTests(docker);
    await ensureComputer(docker, 'other1', 'main', loadSandboxConfig());
    const status = sandboxTools.find(t => t.name === 'computer_status');
    const all = await status.run({ all: true }, ctx('admin'));
    assert.match(all, /other1/);
    await assert.rejects(status.run({ all: true }, ctx('user')), /администратор/);
    resetRegistryForTests();
});
