/**
 * Тесты платформенного механизма виртуальных хостов и HTTP/WS-точек модулей
 * (sources/host/http-routes.js).
 */
import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {
    normalizeHost,
    normalizeHostPattern,
    normalizeHttpRoutesConfig,
    setHttpRoutesConfigPath,
    resetHttpRoutesCache,
    readHttpRoutesConfig,
    writeHttpRoutesConfig,
    matchHttpRoute,
    isSessionAllowedForHost,
    dispatchModuleHttp,
    dispatchModuleUpgrade,
    resolvePortalRedirect,
} from '../sources/host/http-routes.js';

let tmpDir = '';

beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'work-http-routes-'));
    setHttpRoutesConfigPath(path.join(tmpDir, 'http-routes.json'));
});

afterEach(() => {
    setHttpRoutesConfigPath('');
    resetHttpRoutesCache();
    if (tmpDir)
        fs.rmSync(tmpDir, { recursive: true, force: true });
    tmpDir = '';
});

describe('http-routes: нормализация и валидация', () => {
    it('нормализует Host (регистр, порт, хвостовая точка) и отсекает мусор', () => {
        assert.equal(normalizeHost('Work.Odant.RU:8443'), 'work.odant.ru');
        assert.equal(normalizeHost('odant.ru.'), 'odant.ru');
        assert.equal(normalizeHost('[::1]:8001'), '[::1]');
        assert.equal(normalizeHost('bad host'), '');
        assert.equal(normalizeHost('evil..odant.ru'), '');
        assert.equal(normalizeHost('a/b'), '');
    });

    it('валидирует шаблоны хостов и отклоняет опасные пути', () => {
        assert.equal(normalizeHostPattern('*.Odant.RU'), '*.odant.ru');
        assert.equal(normalizeHostPattern('*'), '*');
        assert.equal(normalizeHostPattern('*.ru'), '');

        assert.throws(() => normalizeHttpRoutesConfig({ portalPath: '//evil.com' }));
        assert.throws(() => normalizeHttpRoutesConfig({
            routes: [{ host: 'odant.ru', target: '/../etc', pathPrefix: '/' }],
        }));
        assert.throws(() => normalizeHttpRoutesConfig({
            routes: [{ host: 'odant.ru', target: '/Hub', handler: '../secret.js' }],
        }));
        assert.throws(() => normalizeHttpRoutesConfig({
            routes: [{ host: 'odant.ru', target: '/Hub', handler: 'handlers/http/index.txt' }],
        }));
    });

    it('атомарно сохраняет и читает конфигурацию', () => {
        const saved = writeHttpRoutesConfig({
            primaryHost: 'Work.Odant.RU',
            portalPath: '/portal',
            routes: [
                { id: 'landing', host: 'odant.ru', pathPrefix: '/', target: '/Hub', isolateSession: true },
            ],
        });
        assert.equal(saved.primaryHost, 'work.odant.ru');
        assert.equal(saved.portalPath, '/portal');
        assert.equal(saved.routes.length, 1);

        resetHttpRoutesCache();
        const loaded = readHttpRoutesConfig();
        assert.deepEqual(loaded, saved);
    });
});

describe('http-routes: приоритет сопоставления и изоляция сессии', () => {
    const cfg = normalizeHttpRoutesConfig({
        primaryHost: 'work.odant.ru',
        portalPath: '/portal',
        routes: [
            { id: 'catchall', host: '*', pathPrefix: '/', target: '/Any', isolateSession: true },
            { id: 'landing', host: 'odant.ru', pathPrefix: '/', target: '/Landing', isolateSession: true },
            { id: 'tunnels', host: '*.odant.ru', pathPrefix: '/', target: '/Tunnels', isolateSession: true },
            { id: 'api-root', host: 'work.odant.ru', pathPrefix: '/api', target: '/Api', isolateSession: false },
            { id: 'api-lic', host: 'work.odant.ru', pathPrefix: '/api/license', target: '/Lic', isolateSession: false },
            { id: 'disabled-route', enabled: false, host: 'work.odant.ru', pathPrefix: '/api/license/sync', target: '/Disabled', isolateSession: false },
        ],
    });

    it('точный хост побеждает wildcard, а длинный префикс побеждает короткий', () => {
        const m1 = matchHttpRoute('odant.ru', '/', cfg);
        assert.equal(m1?.route.id, 'landing');
        assert.equal(m1?.subdomain, '');

        const m2 = matchHttpRoute('work.odant.ru:443', '/api/license/sync', cfg);
        assert.equal(m2?.route.id, 'api-lic');

        // Граница сегмента: /api/license2 НЕ должен матчить /api/license
        const m3 = matchHttpRoute('work.odant.ru', '/api/license2', cfg);
        assert.equal(m3?.route.id, 'api-root');
    });

    it('wildcard *.odant.ru матчит только одноуровневый поддомен и извлекает subdomain', () => {
        const sub = matchHttpRoute('ivan-office.odant.ru', '/index.html', cfg);
        assert.equal(sub?.route.id, 'tunnels');
        assert.equal(sub?.subdomain, 'ivan-office');

        // Многоуровневый поддомен не матчит *.odant.ru — падает в catchall '*'
        const deep = matchHttpRoute('a.b.odant.ru', '/', cfg);
        assert.equal(deep?.route.id, 'catchall');
        assert.equal(deep?.subdomain, '');
    });

    it('изоляция cookie-сессии работает строго по primaryHost и isolateSession', () => {
        assert.equal(isSessionAllowedForHost('work.odant.ru', '/api/license/sync', cfg), true);
        assert.equal(isSessionAllowedForHost('work.odant.ru', '/explorer', cfg), true);
        assert.equal(isSessionAllowedForHost('localhost:8001', '/', cfg), false); // матчит catchall с isolateSession: true
        assert.equal(isSessionAllowedForHost('odant.ru', '/', cfg), false);
        assert.equal(isSessionAllowedForHost('ivan.odant.ru', '/', cfg), false);

        const cfgNoCatchAll = normalizeHttpRoutesConfig({
            primaryHost: 'work.odant.ru',
            routes: [
                { id: 'tunnels', host: '*.odant.ru', pathPrefix: '/', target: '/Tunnels', isolateSession: true },
            ],
        });
        assert.equal(isSessionAllowedForHost('work.odant.ru', '/', cfgNoCatchAll), true);
        assert.equal(isSessionAllowedForHost('localhost:8001', '/', cfgNoCatchAll), true);
        assert.equal(isSessionAllowedForHost('ivan.odant.ru', '/', cfgNoCatchAll), false);
        assert.equal(isSessionAllowedForHost('other.example.com', '/', cfgNoCatchAll), false);
    });
});

describe('http-routes: диспетчеризация HTTP, WebSocket upgrade и portalPath', () => {
    function createFakeRoot(treeRoot, handlerFilePath, { disabled = false } = {}) {
        const targetItem = {
            DATA: { disabled },
            init: Promise.resolve(),
        };
        const fileItem = {
            dir: handlerFilePath,
        };
        return {
            dir: treeRoot,
            async get_item(p) {
                if (p === '/Hub')
                    return targetItem;
                if (p === '/Hub/~/handlers/http/index.js')
                    return fileItem;
                return null;
            },
        };
    }

    it('вызывает handleHttp в preSession с session=null для изолированного домена и в withSession с сессией для основного', async () => {
        const handlerFile = path.join(tmpDir, 'handler.mjs');
        fs.writeFileSync(handlerFile, `
export async function handleHttp(req, res, ctx) {
    if (ctx.pathname === '/pass')
        return false;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
        routeId: ctx.route.id,
        host: ctx.host,
        subdomain: ctx.subdomain,
        isolated: ctx.isolated,
        hasSession: Boolean(ctx.session?.uid),
        uid: ctx.session?.uid || null,
    }));
    return true;
}
export async function handleUpgrade(req, socket, head, ctx) {
    if (ctx.pathname === '/api/tunnel/connect') {
        socket.end('HTTP/1.1 101 Switching Protocols\\r\\n\\r\\n');
        return true;
    }
    return false;
}
`, 'utf8');

        const rootItem = createFakeRoot(tmpDir, handlerFile);
        const cfg = normalizeHttpRoutesConfig({
            primaryHost: 'work.odant.ru',
            routes: [
                { id: 'tunnels', host: '*.odant.ru', pathPrefix: '/', target: '/Hub', isolateSession: true },
                { id: 'api', host: 'work.odant.ru', pathPrefix: '/api', target: '/Hub', isolateSession: false },
            ],
        });

        const server = http.createServer(async (req, res) => {
            const pre = await dispatchModuleHttp(req, res, { phase: 'preSession', rootItem, config: cfg });
            if (pre.handled)
                return;
            const withSess = await dispatchModuleHttp(req, res, {
                phase: 'withSession',
                session: { uid: 'USER-42' },
                rootItem,
                config: cfg,
            });
            if (withSess.handled)
                return;
            res.writeHead(200, { 'Content-Type': 'text/plain' });
            res.end('work-fallback');
        });

        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        const { port } = server.address();
        const reqJson = (host, reqPath) => new Promise((resolve, reject) => {
            const r = http.request({ host: '127.0.0.1', port, path: reqPath, headers: { Host: host } }, (res) => {
                let data = '';
                res.on('data', c => data += c);
                res.on('end', () => resolve({ status: res.statusCode, text: data }));
            });
            r.on('error', reject);
            r.end();
        });

        try {
            // 1. Изолированный субдомен *.odant.ru → preSession, session = null
            const r1 = await reqJson('ivan.odant.ru', '/hello');
            assert.equal(r1.status, 200);
            const j1 = JSON.parse(r1.text);
            assert.equal(j1.routeId, 'tunnels');
            assert.equal(j1.subdomain, 'ivan');
            assert.equal(j1.isolated, true);
            assert.equal(j1.hasSession, false);

            // 2. Основной домен /api/* → withSession, передаётся session
            const r2 = await reqJson('work.odant.ru', '/api/me');
            const j2 = JSON.parse(r2.text);
            assert.equal(j2.routeId, 'api');
            assert.equal(j2.isolated, false);
            assert.equal(j2.uid, 'USER-42');

            // 3. Обычный путь без маршрута → fallback в WORK
            const r3 = await reqJson('work.odant.ru', '/explorer');
            assert.equal(r3.text, 'work-fallback');

            // 4. WebSocket upgrade: перехват модулем и блокировка чужого домена
            let written = '';
            const fakeSocket = { destroyed: false, end(s) { written = String(s); this.destroyed = true; } };
            const u1 = await dispatchModuleUpgrade(
                { headers: { host: 'work.odant.ru' }, url: '/api/tunnel/connect' },
                fakeSocket,
                Buffer.alloc(0),
                { rootItem, config: cfg, session: { uid: 'USER-42' } }
            );
            assert.equal(u1.handled, true);
            assert.ok(written.includes('101'));

            const u2 = await dispatchModuleUpgrade(
                { headers: { host: 'ivan.odant.ru' }, url: '/ws-not-handled' },
                { destroyed: false },
                Buffer.alloc(0),
                { rootItem, config: cfg }
            );
            assert.equal(u2.handled, false);
            assert.equal(u2.blocked, true);

            const u3 = await dispatchModuleUpgrade(
                { headers: { host: 'work.odant.ru' }, url: '/regular-ws' },
                { destroyed: false },
                Buffer.alloc(0),
                { rootItem, config: cfg }
            );
            assert.equal(u3.handled, false);
            assert.equal(u3.blocked, false);
        }
        finally {
            server.close();
        }
    });

    it('отключённый узел модуля (DATA.disabled === true) не обрабатывает маршруты', async () => {
        const handlerFile = path.join(tmpDir, 'disabled.mjs');
        fs.writeFileSync(handlerFile, `export function handleHttp() { throw new Error('must not run'); }\n`, 'utf8');
        const rootItem = createFakeRoot(tmpDir, handlerFile, { disabled: true });
        const cfg = normalizeHttpRoutesConfig({
            routes: [{ id: 'r1', host: 'odant.ru', pathPrefix: '/', target: '/Hub', isolateSession: true }],
        });
        const res = await dispatchModuleHttp(
            { headers: { host: 'odant.ru' }, url: '/' },
            { headersSent: false, writableEnded: false },
            { phase: 'preSession', rootItem, config: cfg }
        );
        assert.equal(res.handled, false);
    });

    it('resolvePortalRedirect перенаправляет только неназначенных пользователей без ролей и прав BOSS', async () => {
        const cfg = normalizeHttpRoutesConfig({ portalPath: '/cabinet' });
        const rootUnassigned = { async my_scope() { return { uid: 'U1', isUnassigned: true, hasAnyRole: false, isWorkBoss: false }; } };
        const rootStaff = { async my_scope() { return { uid: 'U2', isUnassigned: false, hasAnyRole: true, isWorkBoss: false }; } };
        const rootBoss = { async my_scope() { return { uid: 'U3', isUnassigned: false, hasAnyRole: false, isWorkBoss: true }; } };

        assert.equal(await resolvePortalRedirect({ uid: 'U1' }, { config: cfg, rootItem: rootUnassigned }), '/cabinet');
        assert.equal(await resolvePortalRedirect({ uid: 'U2' }, { config: cfg, rootItem: rootStaff }), '');
        assert.equal(await resolvePortalRedirect({ uid: 'U3' }, { config: cfg, rootItem: rootBoss }), '');
        assert.equal(await resolvePortalRedirect({ uid: '' }, { config: cfg, rootItem: rootUnassigned }), '');
    });
});
