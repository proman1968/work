/**
 * Регрессионные тесты:
 *  1. Контекст целевого узла в HTTP-запросах `/<узел>/~/handlers//form?info`
 *     для пользователя без назначений (своя карточка, видимый контакт, чужой пользователь, транзитные узлы).
 *  2. Защита и совместимость WebSocket sameOrigin за reverse-proxy без X-Forwarded-Host
 *     (`rememberTrustedOrigin` по Sec-Fetch-Site: same-origin|none, `isConfiguredOriginHost`, защита F24).
 *  3. Устранение `isBoss?.catch?.` в UI-компонентах и обработка ошибки загрузки в `sources/page.html`.
 */
import '../sources/reactor.js';
import '../sources/server/index.js';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { $server } from '../sources/server/server.js';
import * as LINKS from '../sources/server/access/links.js';
import { createRequestHandler } from '../sources/host/http-server.js';
import { sameOrigin, rememberTrustedOrigin } from '../sources/host/websocket.js';
import {
    setHttpRoutesConfigPath,
    resetHttpRoutesCache,
    writeHttpRoutesConfig,
    isConfiguredOriginHost,
} from '../sources/host/http-routes.js';
import { closeIndexDb } from '../sources/host/index-db.js';
import { closeDataDb } from '../sources/data/db.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const BOSS_UID = 'RA000000000001';
const USER_UID = 'RU000000000001';
const STRANGER_UID = 'RU000000000002';

let tmp = '';
let prevCwd = '';
let httpSrv = null;
let baseUrl = '';
let userSession = null;

function write(rel, content) {
    const full = path.join(tmp, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, 'utf-8');
}

function copyFromRepo(rel) {
    write(rel, fs.readFileSync(path.join(ROOT, rel), 'utf-8'));
}

describe('remote-forms, WS sameOrigin и чекбокс пользователей', () => {
    before(async () => {
        prevCwd = process.cwd();
        tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'work-remote-forms-'));

        write('$server/class.js', `export default { label: 'WORK', '#security': { BOSS: ['${BOSS_UID}'] } }`);
        for (const rel of [
            '$server/$folder/class.js',
            '$server/$folder/$class/class.js',
            '$server/$folder/$file/class.js',
            '$server/$folder/$file/$data/class.js',
            '$server/$folder/$class/$domain/class.js',
            '$server/$folder/$class/$structure/class.js',
            '$server/$folder/$class/$structure/$server/class.js',
            '$server/$folder/$class/$structure/$project/class.js',
            '$server/$folder/$class/$structure/$user/class.js',
            '$server/$folder/$class/$handler/class.js',
            'USERS/$user/class.js',
        ]) {
            if (fs.existsSync(path.join(ROOT, rel)))
                copyFromRepo(rel);
            else
                write(rel, 'export default {}');
        }

        write('$server/$folder/handlers/pages/form/$handler/class.js', `export default { label: 'Форма', order: 1 }`);
        write('$server/$folder/handlers/pages/explorer/$handler/class.js', `export default { label: 'Оболочка', order: 1 }`);

        write('USERS/$domain/class.js', `export default { label: 'Пользователи', usersContainer: true }`);
        write(`USERS/${BOSS_UID}/$user/class.js`, `export default { label: 'Харитонов Юрий' }`);
        write(`USERS/${USER_UID}/$user/class.js`, `export default { label: 'Перепелкин Роман' }`);
        write(`USERS/${STRANGER_UID}/$user/class.js`, `export default { label: 'Посторонний' }`);

        write('PROJECTS/$domain/class.js', `export default { label: 'Проекты', container: true }`);
        write(`PROJECTS/Org/$project/class.js`, `export default { label: 'Пробная организация', '#security': { USER: '${BOSS_UID}' } }`);

        process.chdir(tmp);
        globalThis.WORK = new $server();
        await globalThis.WORK.init;
        LINKS.reset();

        const userItem = await WORK.get_item(`/USERS/${USER_UID}`);
        userSession = $server.get_session();
        $server.signIn(userSession, userItem);

        httpSrv = http.createServer(createRequestHandler());
        await new Promise((resolve) => httpSrv.listen(0, '127.0.0.1', resolve));
        const addr = httpSrv.address();
        baseUrl = `http://127.0.0.1:${addr.port}`;
    });

    after(async () => {
        if (httpSrv) {
            await new Promise((resolve) => httpSrv.close(resolve));
            httpSrv = null;
        }
        setHttpRoutesConfigPath('');
        resetHttpRoutesCache();
        await closeDataDb();
        closeIndexDb();
        process.chdir(prevCwd);
        if (tmp)
            await fsp.rm(tmp, { recursive: true, force: true }).catch(() => {});
    });

    it('GET /<узел>/~/handlers//form?info проверяет контекст целевого узла для пользователя без назначений', async () => {
        const cookieHeader = `ssid=${userSession.ssid}`;

        // 1. Своя карточка — форма открывается (200)
        const selfRes = await fetch(`${baseUrl}/USERS/${USER_UID}/~/handlers//form?info`, {
            headers: { cookie: cookieHeader },
        });
        assert.equal(selfRes.status, 200, 'своя карточка должна отдавать форму (200)');
        const selfData = await selfRes.json();
        assert.equal(selfData.id, 'form');

        // 2. Видимый контакт (владелец корня BOSS) — $user не считается транзитным узлом, форма открывается (200)
        const bossRes = await fetch(`${baseUrl}/USERS/${BOSS_UID}/~/handlers//form?info`, {
            headers: { cookie: cookieHeader },
        });
        assert.equal(bossRes.status, 200, 'видимый контакт (BOSS) должен открываться в форме (200)');
        const bossData = await bossRes.json();
        assert.equal(bossData.id, 'form');

        // 3. Невидимый пользователь (не контакт) — форма запрещена (400 Нет доступа)
        const strangerRes = await fetch(`${baseUrl}/USERS/${STRANGER_UID}/~/handlers//form?info`, {
            headers: { cookie: cookieHeader },
        });
        assert.equal(strangerRes.status, 400, 'чужой невидимый пользователь должен отклоняться');
        assert.match(await strangerRes.text(), /Нет доступа/);

        // 4. Транзитный корень `/` без назначения — форма запрещена (400 Нет доступа)
        const rootFormRes = await fetch(`${baseUrl}/~/handlers//form?info`, {
            headers: { cookie: cookieHeader },
        });
        assert.equal(rootFormRes.status, 400, 'форма корня `/` без назначения должна быть закрыта');
        assert.match(await rootFormRes.text(), /Нет доступа/);

        // 5. Транзитный проект `/PROJECTS/Org` без назначения — форма запрещена (400 Нет доступа)
        const orgFormRes = await fetch(`${baseUrl}/PROJECTS/Org/~/handlers//form?info`, {
            headers: { cookie: cookieHeader },
        });
        assert.equal(orgFormRes.status, 400, 'форма проекта без назначения должна быть закрыта');
        assert.match(await orgFormRes.text(), /Нет доступа/);

        // 6. Оболочка explorer на корне `/` остаётся доступной (200)
        const explorerRes = await fetch(`${baseUrl}/~/handlers//explorer?info`, {
            headers: { cookie: cookieHeader },
        });
        assert.equal(explorerRes.status, 200, 'оболочка explorer должна оставаться доступной');
    });

    it('rememberTrustedOrigin + sameOrigin: запоминает внешний домен по same-origin/none, но режет cross-site (F24)', async () => {
        const cookieHeader = `ssid=${userSession.ssid}`;
        // Повторный HTTP-запрос, имитирующий загрузку скрипта страницы с домена yuri.odant.org за прокси без X-Forwarded-Host
        await fetch(`${baseUrl}/USERS/${USER_UID}/~/handlers//form?info`, {
            headers: {
                cookie: cookieHeader,
                'sec-fetch-site': 'same-origin',
                referer: 'https://yuri.odant.org/~/handlers//explorer/index.html',
            },
        });
        assert.ok(userSession.trustedOrigins instanceof Set && userSession.trustedOrigins.has('yuri.odant.org'));

        // Попытка с cross-site не должна попадать в trustedOrigins
        rememberTrustedOrigin(userSession, {
            headers: {
                'sec-fetch-site': 'cross-site',
                origin: 'https://evil.example',
                referer: 'https://evil.example/attack.html',
            },
        });
        assert.equal(userSession.trustedOrigins.has('evil.example'), false);

        // WebSocket handshake с Origin yuri.odant.org, Host переписан прокси на 127.0.0.1, без X-Forwarded-Host и Sec-Fetch-Site
        assert.equal(sameOrigin({
            headers: {
                origin: 'https://yuri.odant.org',
                host: '127.0.0.1:8001',
                cookie: cookieHeader,
            },
            socket: { remoteAddress: '127.0.0.1' },
        }), true, 'WS с подтверждённым в сессии доменом должен подключаться');

        // WebSocket с чужим Origin (даже при наличии cookie этой же сессии) должен отклоняться
        assert.equal(sameOrigin({
            headers: {
                origin: 'https://evil.example',
                host: '127.0.0.1:8001',
                cookie: cookieHeader,
            },
            socket: { remoteAddress: '127.0.0.1' },
        }), false, 'WS с чужого сайта должен получать 4403');
    });

    it('isConfiguredOriginHost + sameOrigin учитывают настроенные домены http-routes.json (кроме wildcard *)', () => {
        const cfgFile = path.join(tmp, '#system', 'http-routes.json');
        setHttpRoutesConfigPath(cfgFile);
        writeHttpRoutesConfig({
            primaryHost: 'yuri.odant.org',
            routes: [
                { id: 'r1', host: '*.clients.odant.org', pathPrefix: '/', target: '/PROJECTS/Org' },
                { id: 'r2', host: '*', pathPrefix: '/pub', target: '/PROJECTS/Org' },
            ],
        });
        assert.equal(isConfiguredOriginHost('yuri.odant.org'), true);
        assert.equal(isConfiguredOriginHost('app.clients.odant.org'), true);
        assert.equal(isConfiguredOriginHost('evil.example'), false, 'wildcard * не должен разрешать произвольные сайты');
        assert.equal(sameOrigin({
            headers: { origin: 'https://app.clients.odant.org', host: '127.0.0.1:8001' },
            socket: { remoteAddress: '127.0.0.1' },
        }), true);
        assert.equal(sameOrigin({
            headers: { origin: 'https://evil.example', host: '127.0.0.1:8001' },
            socket: { remoteAddress: '127.0.0.1' },
        }), false);
    });

    it('UI: нет прямого вызова .catch на WORK.isBoss и page.html обрабатывает ошибку загрузки', () => {
        const files = [
            '$server/$folder/lib/tree/tree.js',
            '$server/$folder/lib/prompt-bar/prompt-bar.js',
            '$server/$folder/$class/$structure/$user/handlers/pages/form/system/users/$handler/class.js',
        ];
        for (const rel of files) {
            const src = fs.readFileSync(path.join(ROOT, rel), 'utf-8');
            assert.equal(/isBoss\?\.catch/.test(src), false, `${rel}: не должно быть isBoss?.catch`);
        }
        const pageHtml = fs.readFileSync(path.join(ROOT, 'sources/page.html'), 'utf-8');
        assert.ok(pageHtml.includes('showPageLoadError'), 'page.html должен показывать понятную ошибку при null-обработчике');
    });
});
