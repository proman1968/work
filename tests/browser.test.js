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
    assertProxyUrlBudget,
    maskUrlForDiagnostics,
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

    // OAuth2-трамплин (скрытая форма + form.submit()) не должен выглядеть как «одно скрытое поле»
    const trampoline = `<html><body><form action="https://internet.garant.ru/auth/oauth2/redirect" method="post" style="display: none;"><input type="hidden" name="hash" value=""><span>Скрытый текст</span></form><input type="hidden" name="csrf" value="x"><p>Видимый текст</p></body></html>`;
    const trapSnap = extractDomSnapshotFromHtml(trampoline, 'https://internet.garant.ru/');
    assert.ok(!trapSnap.text.includes('input(hidden)'), 'скрытые input не попадают в снимок');
    assert.ok(!trapSnap.text.includes('Скрытый текст'), 'скрытые узлы не попадают в снимок');
    assert.match(trapSnap.text, /Видимый текст/);
    assert.ok(rewritten.includes('HTMLFormElement.prototype.submit'), 'мост перехватывает программный submit формы');
    assert.ok(rewritten.includes('work:browser-navigating'), 'мост сообщает хосту о начале навигации');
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
        assert.match(optRes.headers.get('access-control-allow-headers') || '', /X-CSRF-Token/i, 'SPA/CSRF-заголовки разрешены в preflight');
        assert.match(optRes.headers.get('access-control-allow-headers') || '', /X-XSRF-Token/i, 'SPA/CSRF-заголовки разрешены в preflight');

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

it('прокси: лимиты URL 8192/16384, длинные OAuth2-редиректы (до 15), диагностика без query и SPA/CSRF-заголовки', async () => {
    // assertPublicPageUrl: входящий лимит 8192 (старый 2048 снят), в ошибке — маскированный URL без query-значений
    const longOk = 'https://example.com/?q=' + 'a'.repeat(2100);
    assert.equal(assertPublicPageUrl(longOk), longOk);
    const exact = 'https://example.com/' + 'a'.repeat(8192 - 'https://example.com/'.length);
    assert.equal(exact.length, 8192);
    assert.equal(assertPublicPageUrl(exact), exact);
    assert.throws(
        () => assertPublicPageUrl('https://example.com/path?token=SECRET_QUERY_VALUE&pad=' + 'a'.repeat(8200)),
        err => /адрес слишком длинный/.test(err.message)
            && /https:\/\/example\.com\/path\?…/.test(err.message)
            && /лимита 8192/.test(err.message)
            && !err.message.includes('SECRET_QUERY_VALUE')
    );
    // Бюджет после encodeURIComponent: не-ASCII URL упирается в него раньше, чем в лимит символов
    assert.equal(assertProxyUrlBudget('https://example.com/' + 'a'.repeat(100)), 'https://example.com/' + 'a'.repeat(100));
    assert.throws(() => assertProxyUrlBudget('https://example.com/path?q=' + 'я'.repeat(2000)), /после кодирования/);
    // Маскировка: длинные сегменты пути, query и hash не попадают в диагностику
    const masked = maskUrlForDiagnostics('https://account.garant.ru/reset/SUPER_SECRET_PATH_TOKEN_1234567890?login_challenge=SECRET_QUERY#SECRET_FRAG');
    assert.match(masked, /^https:\/\/account\.garant\.ru\/reset\/…\?…#…$/);
    assert.ok(!masked.includes('SECRET'));
    assert.equal(maskUrlForDiagnostics('https://account.garant.ru/login?x=1'), 'https://account.garant.ru/login?…');
    assert.equal(maskUrlForDiagnostics('https://account.garant.ru/auth/oauth2/redirect'), 'https://account.garant.ru/auth/oauth2/redirect');
    assert.ok(!maskUrlForDiagnostics('не url #SECRET_FRAG').includes('SECRET_FRAG'), 'hash маскируется и у невалидного URL');
    const maskedBadUser = maskUrlForDiagnostics('https://user:SECRET_PASS@bad host/path?q=1');
    assert.ok(!maskedBadUser.includes('SECRET_PASS') && !maskedBadUser.includes('user:'), 'userinfo маскируется и у невалидного URL');
    assert.match(maskedBadUser, /^https:\/\/…@bad host\/path\?…$/);

    const echoes = [];
    let extPort = 0;
    const extSrv = http.createServer(async (req, res) => {
        const u = new URL(req.url, 'http://x');
        const p = u.pathname;
        const otherBase = `http://other.test:${extPort}`;
        if (p === '/garant-start') {
            res.writeHead(303, { Location: '/oauth2/auth' });
            return res.end();
        }
        if (p === '/oauth2/auth') {
            res.writeHead(302, { Location: '/login?login_challenge=' + 'x'.repeat(2300) });
            return res.end();
        }
        if (p === '/login') {
            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
            return res.end('<html><body><h1>Экран входа</h1></body></html>');
        }
        if (p === '/chain') {
            const left = Number(u.searchParams.get('left') || 0);
            if (left > 0) {
                res.writeHead(302, { Location: '/chain?left=' + (left - 1) });
                return res.end();
            }
            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
            return res.end('<html><body>chain-ok</body></html>');
        }
        if (p === '/long-base') {
            res.writeHead(302, { Location: '/' + 'a'.repeat(15000) });
            return res.end();
        }
        if (p === '/' + 'a'.repeat(15000)) {
            res.writeHead(302, { Location: '?pad2=' + 'b'.repeat(1500) });
            return res.end();
        }
        if (p === '/redirect-long-final') {
            res.writeHead(302, { Location: '/' + 'a'.repeat(8240) });
            return res.end();
        }
        if (p === '/' + 'a'.repeat(8240)) {
            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
            return res.end('<html><body><h1>Длинный финальный адрес</h1></body></html>');
        }
        if (p === '/long-final-encoded') {
            res.writeHead(302, { Location: '/final?pad=' + encodeURIComponent('я'.repeat(1100)) });
            return res.end();
        }
        if (p === '/same-307') {
            res.writeHead(307, { Location: '/echo-headers' });
            return res.end();
        }
        if (p === '/cross-302') {
            res.writeHead(302, { Location: otherBase + '/echo-headers' });
            return res.end();
        }
        if (p === '/cross-303') {
            res.writeHead(303, { Location: otherBase + '/echo-headers' });
            return res.end();
        }
        if (p === '/cross-307') {
            res.writeHead(307, { Location: otherBase + '/echo-headers' });
            return res.end();
        }
        if (p === '/cross-308') {
            res.writeHead(308, { Location: otherBase + '/echo-headers' });
            return res.end();
        }
        if (p === '/echo-headers') {
            const chunks = [];
            for await (const c of req) chunks.push(c);
            echoes.push({
                host: req.headers.host,
                method: req.method,
                headers: { ...req.headers },
                body: Buffer.concat(chunks).toString('utf-8'),
            });
            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({ ok: true }));
        }
        res.writeHead(404);
        res.end();
    });
    await new Promise(r => extSrv.listen(0, '127.0.0.1', r));
    extPort = extSrv.address().port;

    const netOpts = {
        lookup: async () => [{ address: '127.0.0.1', family: 4 }],
        isPrivate: ip => ip === '10.0.0.1',
    };
    const sess = ensureProxySession({ uid: 'uLongProxy', taskPath: '/T_LONG_PROXY' });
    const readBody = async (req) => {
        const chunks = [];
        for await (const c of req) chunks.push(c);
        return Buffer.concat(chunks);
    };
    // http-server.js поднимает maxHeaderSize до 128 КБ, чтобы длинный ?u= в худшем случае (3-байтовые UTF-8)
    // доходил до обработчика прокси и получал понятный 400, а не 431 от Node
    const { MAX_HTTP_HEADER_SIZE } = await import('../sources/host/http-server.js');
    assert.ok(MAX_HTTP_HEADER_SIZE >= 8192 * 9 + 8 * 1024, 'заголовок с длинным ?u= влезает в лимит сервера');
    const proxySrv = http.createServer({ maxHeaderSize: MAX_HTTP_HEADER_SIZE }, async (req, res) => {
        const handled = await handleWebProxyHttp(req, res, readBody, { netOpts });
        if (!handled) {
            res.writeHead(404);
            res.end();
        }
    });
    await new Promise(r => proxySrv.listen(0, '127.0.0.1', r));
    const proxyPort = proxySrv.address().port;
    const open = (target, init) => fetch(`http://127.0.0.1:${proxyPort}${proxyUrlOf(sess.token, target)}`, init);

    try {
        // OAuth2-цепочка: 303 → 302 на /login с login_challenge (2246+ символов, раньше падало на лимите 2048)
        const rGarant = await open(`http://example.test:${extPort}/garant-start`);
        assert.equal(rGarant.status, 200, 'длинный Location-редирект OAuth2 не должен падать');
        assert.match(await rGarant.text(), /Экран входа/);

        // Цепочка из 15 редиректов проходит, из 16 — «Слишком много перенаправлений»
        const rChain15 = await open(`http://example.test:${extPort}/chain?left=15`);
        assert.equal(rChain15.status, 200);
        assert.match(await rChain15.text(), /chain-ok/);
        const rChain16 = await open(`http://example.test:${extPort}/chain?left=16`);
        assert.equal(rChain16.status, 502);
        assert.match(await rChain16.text(), /Слишком много перенаправлений/);

        // Входящий URL 5000 символов (было > 2048) проходит; > 8192 — 400
        const midUrl = `http://example.test:${extPort}/login?pad=` + 'a'.repeat(5000);
        const rMid = await open(midUrl);
        assert.equal(rMid.status, 200, 'входящий URL длиннее 2048 символов проходит');
        const tooLongIn = `http://example.test:${extPort}/login?pad=` + 'a'.repeat(8300);
        const rTooLongIn = await open(tooLongIn);
        assert.equal(rTooLongIn.status, 400);
        assert.match(await rTooLongIn.text(), /адрес слишком длинный/);

        // Худший случай не-ASCII URL: 7900 3-байтовых символов (CJK) после encodeURIComponent дают ~71 КБ —
        // доходит до прокси (maxHeaderSize 128 КБ) и получает понятный 400 «после кодирования», а не 431 от Node
        const hugeNonAscii = `http://example.test:${extPort}/login?pad=` + '中'.repeat(7900);
        const rHugeNonAscii = await open(hugeNonAscii);
        assert.equal(rHugeNonAscii.status, 400);
        assert.match(await rHugeNonAscii.text(), /адрес слишком длинный после кодирования/);

        // Финальный URL после редиректа длиннее входящего лимита 8192, но в пределах 16384 и бюджета кодирования:
        // HTTP-обработчик отдаёт страницу, а повторный серверный DOM-fallback (snapshot/reload/handoff) принимает
        // этот URL и обновляет состояние задачи без «адрес слишком длинный» на лимите 8192
        const rLongFinalOk = await open(`http://example.test:${extPort}/redirect-long-final`, {
            headers: { 'sec-fetch-dest': 'document', 'sec-fetch-mode': 'navigate' },
        });
        assert.equal(rLongFinalOk.status, 200);
        assert.match(await rLongFinalOk.text(), /Длинный финальный адрес/);
        const longFinalUrl = decodeURIComponent(rLongFinalOk.headers.get('x-work-proxy-url'));
        assert.ok(longFinalUrl.length > 8192 && longFinalUrl.length <= 16384, `длина финального URL ${longFinalUrl.length}`);
        assert.equal(getTaskBrowserState('uLongProxy', '/T_LONG_PROXY')?.url, longFinalUrl, 'длинный финальный URL сохранён в состоянии задачи');
        // Повторное открытие сохранённого длинного URL (reload/переоткрытие вкладки) допускается до лимита редиректа
        const rLongReopen = await fetch(`http://127.0.0.1:${proxyPort}${proxyUrlOf(sess.token, longFinalUrl)}`, {
            headers: { 'sec-fetch-dest': 'document', 'sec-fetch-mode': 'navigate' },
        });
        assert.equal(rLongReopen.status, 200, 'повторный вход по сохранённому URL длиннее 8192 не даёт 400');
        assert.match(await rLongReopen.text(), /Длинный финальный адрес/);
        const domLong = await fetchDomFallback('uLongProxy', longFinalUrl, { netOpts });
        assert.equal(domLong.url, longFinalUrl);
        assert.match(domLong.text, /Длинный финальный адрес/);
        // А вот финальный URL после редиректа сверх бюджета кодирования отклоняется и в DOM-fallback
        await assert.rejects(
            () => fetchDomFallback('uLongProxy', `http://example.test:${extPort}/long-final-encoded`, { netOpts }),
            /адрес слишком длинный после кодирования/
        );

        // Конечный URL после редиректа > бюджета кодирования: 502 с понятной ошибкой
        const rLongFinal = await open(`http://example.test:${extPort}/long-final-encoded`);
        assert.equal(rLongFinal.status, 502);
        assert.match(await rLongFinal.text(), /адрес слишком длинный после кодирования/);

        // Внутренний Location-редирект > 16384: 502, показан реальный упавший хоп без query-значений/длинных сегментов
        const rTooLongRedirect = await open(`http://example.test:${extPort}/long-base?secret=INCOMING_SECRET`);
        assert.equal(rTooLongRedirect.status, 502);
        const errHtml = await rTooLongRedirect.text();
        assert.match(errHtml, /адрес слишком длинный/);
        assert.match(errHtml, /больше лимита 16384/);
        assert.match(errHtml, new RegExp(`http://example\\.test:${extPort}/…`), 'показан реальный упавший хоп, а не исходный /long-base');
        assert.ok(!errHtml.includes('a'.repeat(100)), 'длинный путь упавшего хопа не утёк в заглушку');
        assert.ok(!errHtml.includes('b'.repeat(100)), 'query-значение упавшего хопа не утекло в заглушку');
        assert.ok(!errHtml.includes('INCOMING_SECRET'), 'query исходного URL не утекло в скрипт-мост заглушки');
        assert.match(errHtml, /"targetUrl":""/, 'в мост заглушки не передаётся даже замаскированный URL (не перетирает состояние «…»)');

        // SPA/CSRF-заголовки и Origin исходного документа на POST; Origin/Cookie/Referer WORK не пробрасываются
        const rPost = await open(`http://example.test:${extPort}/echo-headers`, {
            method: 'POST',
            headers: {
                'content-type': 'application/json',
                'x-requested-with': 'XMLHttpRequest',
                'x-csrf-token': 'csrf-1',
                'x-xsrf-token': 'xsrf-1',
                origin: 'https://work.local',
                cookie: 'ssid=work-session',
                referer: 'https://work.local/task/1',
            },
            body: '{"a":1}',
        });
        assert.equal(rPost.status, 200);
        let e = echoes[echoes.length - 1];
        assert.equal(e.headers['x-requested-with'], 'XMLHttpRequest');
        assert.equal(e.headers['x-csrf-token'], 'csrf-1');
        assert.equal(e.headers['x-xsrf-token'], 'xsrf-1');
        assert.equal(e.headers.origin, `http://example.test:${extPort}`, 'подставлен Origin исходного документа');
        assert.ok(!String(e.headers.cookie || '').includes('work-session'), 'cookie WORK не проброшен');
        assert.equal(e.headers.referer, undefined, 'referer WORK не проброшен');

        // XHR HTML-фрагмент с другого origin не меняет документный origin для синтетического Origin
        const rDoc = await open(`http://example.test:${extPort}/login`, {
            headers: { 'sec-fetch-dest': 'document', 'sec-fetch-mode': 'navigate' },
        });
        assert.equal(rDoc.status, 200);
        const rXhrOther = await open(`http://other.test:${extPort}/login`, {
            headers: { 'sec-fetch-dest': 'empty', 'sec-fetch-mode': 'cors' },
        });
        assert.equal(rXhrOther.status, 200);
        const rPostAfterXhr = await open(`http://example.test:${extPort}/echo-headers`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: '{"x":1}',
        });
        assert.equal(rPostAfterXhr.status, 200);
        e = echoes[echoes.length - 1];
        assert.equal(e.host, `example.test:${extPort}`);
        assert.equal(e.headers.origin, `http://example.test:${extPort}`, 'HTML XHR с другого origin не сменил документный Origin');

        // Кросс-доменные 302/303 снимают CSRF/SPA-заголовки (как net-guard)
        for (const cs of [302, 303]) {
            const rCross = await open(`http://example.test:${extPort}/cross-${cs}`, {
                method: 'POST',
                headers: { 'content-type': 'application/json', 'x-requested-with': 'XMLHttpRequest', 'x-csrf-token': `csrf-${cs}`, 'x-xsrf-token': `xsrf-${cs}` },
                body: '{"c":1}',
            });
            assert.equal(rCross.status, 200);
            e = echoes[echoes.length - 1];
            assert.equal(e.host, `other.test:${extPort}`);
            assert.equal(e.method, 'GET', `${cs} превращает POST в GET`);
            assert.equal(e.headers['x-csrf-token'], undefined, `CSRF-заголовок не ушёл на чужой домен (${cs})`);
            assert.equal(e.headers['x-xsrf-token'], undefined, `XSRF-заголовок не ушёл на чужой домен (${cs})`);
            assert.equal(e.headers['x-requested-with'], undefined, `X-Requested-With не ушёл на чужой домен (${cs})`);
            assert.equal(e.headers.origin, undefined, `на кросс-домен не уходит подменённый Origin (${cs})`);
            assert.ok(!String(e.headers.cookie || '').includes('work-session'), 'cookie WORK не проброшен');
        }

        // Кросс-доменные 307/308 с телом отклоняются (как net-guard)
        for (const cs of [307, 308]) {
            const beforeCross = echoes.length;
            const rCross = await open(`http://example.test:${extPort}/cross-${cs}`, {
                method: 'POST',
                headers: { 'content-type': 'application/json', 'x-csrf-token': `csrf-${cs}` },
                body: '{"d":1}',
            });
            assert.equal(rCross.status, 502);
            assert.match(await rCross.text(), /другой адрес.*запроса с телом/);
            assert.equal(echoes.length, beforeCross, `запрос с телом на чужой домен не отправлен (${cs})`);
        }

        // Кросс-доменные 307/308 без тела сохраняют метод, но не уносят CSRF и синтетический Origin
        for (const cs of [307, 308]) {
            for (const method of ['POST', 'DELETE']) {
                const rCrossEmpty = await open(`http://example.test:${extPort}/cross-${cs}`, {
                    method,
                    headers: { 'x-csrf-token': `c-${cs}-${method}` },
                });
                assert.equal(rCrossEmpty.status, 200, `кросс-доменный ${cs} ${method} без тела не отклоняется`);
                e = echoes[echoes.length - 1];
                assert.equal(e.host, `other.test:${extPort}`);
                assert.equal(e.method, method);
                assert.equal(e.body, '');
                assert.equal(e.headers['x-csrf-token'], undefined, `CSRF не ушёл при ${cs} ${method} без тела`);
                assert.equal(e.headers.origin, undefined, `Origin не вернулся на кросс-доменном ${cs} ${method} без тела`);
            }
        }

        // Одноимённый 307 сохраняет метод, тело, CSRF-заголовки и Origin исходного документа
        const rSame307 = await open(`http://example.test:${extPort}/same-307`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-csrf-token': 'c-same' },
            body: '{"e":1}',
        });
        assert.equal(rSame307.status, 200);
        e = echoes[echoes.length - 1];
        assert.equal(e.host, `example.test:${extPort}`);
        assert.equal(e.method, 'POST');
        assert.equal(e.body, '{"e":1}');
        assert.equal(e.headers['x-csrf-token'], 'c-same');
        assert.equal(e.headers.origin, `http://example.test:${extPort}`, 'Origin исходного документа');
    }
    finally {
        await new Promise(r => proxySrv.close(r));
        await new Promise(r => extSrv.close(r));
        clearUserCookies('uLongProxy');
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
