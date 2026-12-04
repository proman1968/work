import '../sources/reactor.js';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { FS } from '../sources/server/index.js';
import { $server } from '../sources/server/server.js';
import { createRequestHandler } from '../sources/host/http-server.js';
import { serverId } from '../sources/host/server-id.js';
import { isPrivateAddress, resolvePublicUrl } from '../sources/host/net-guard.js';
import { uidOfEmail } from '../sources/host/auth-methods.js';
import { closeIndexDb } from '../sources/host/index-db.js';

/**
 * Безопасность: каждая находка аудита — сценарий-эксплойт, который обязан не сработать.
 * Сервер поднимается в тесте на свободном порту поверх песочницы WORK.
 */

const ADMIN = 'AD00000000000001';
const USER = 'BE00000000000001';
const BOSS = 'CE00000000000001';

let tmp, prevCwd, server, base;
const keys = {};

function write(rel, content) {
    const full = path.join(tmp, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, 'utf-8');
}

function rsa() {
    const pair = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    return { pair, pub: pair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64') };
}

async function req(p, { method = 'GET', cookie, headers = {}, body, json } = {}) {
    const h = { 'x-work-wsid': 'test', ...headers };
    if (cookie)
        h.cookie = 'ssid=' + cookie;
    if (json !== undefined) {
        body = JSON.stringify(json);
        h['content-type'] = 'application/json';
        method = 'POST';
    }
    if (h['x-work-wsid'] === null)
        delete h['x-work-wsid'];
    const res = await fetch(base + encodeURI(p), { method, headers: h, body, redirect: 'manual' });
    const text = await res.text();
    const set = res.headers.get('set-cookie') || '';
    return { status: res.status, text, headers: res.headers, ssid: set.match(/ssid=([^;]+)/)?.[1] };
}

/** Сессия вошедшего пользователя без UI: как после успешной проверки подписи. */
async function sessionOf(uid) {
    const s = $server.get_session();
    const user = await (await WORK.$users).get_item('//' + uid);
    $server.signIn(s, user);
    return s.ssid;
}

before(async () => {
    prevCwd = process.cwd();
    tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'work-sec-'));
    for (const u of [ADMIN, USER, BOSS])
        keys[u] = rsa();
    write('$server/class.js', `export default { label: 'SEC', ROLES: { PARTNER: { label: 'Партнёр', principals: ['user', 'node'] } }, '#security': { BOSS: ['${ADMIN}'] } }`);
    write('$server/$folder/class.js', `export default {}`);
    write('$server/$folder/$class/class.js', `export default {}`);
    write('$server/$folder/$file/class.js', `export default {}`);
    write('$server/$folder/$file/$md/class.js', `export default {}`);
    for (const u of [ADMIN, USER, BOSS])
        write(`USERS/${u}/$user/class.js`, `export default { label: 'U${u.slice(0, 2)}', email: '${u}@x', keys: { '1': '${keys[u].pub}' } }`);
    write('ORG/$class/class.js', `export default { label: 'ORG', '#security': { BOSS: ['${BOSS}'] } }`);
    write('ORG/DEPT/$class/class.js', `export default {
    label: 'DEPT',
    ROLES: { WORKER: { label: 'Сотрудник' }, CUSTOMER: { label: 'Покупатель' } },
    '#security': { WORKER: ['${USER}'], CUSTOMER: ['${serverId}'] }
}`);
    write('ORG/DEPT/$class/WORKER/work.md', 'рабочий файл');
    write('ORG/DEPT/$class/WORKER/range.md', 'abcdefgh');
    write('ORG/DEPT/$class/BOSS/boss.md', 'файл руководителя');
    write('ORG/DEPT/$class/CUSTOMER/price.md', 'прайс для покупателей');
    write('ORG/DEPT/$class/logs/2026-01-01/1.x.logs', JSON.stringify({ time: 1, sender: USER, content: 'моё' }));
    write('ORG/DEPT/$class/logs/2026-01-01/2.x.logs', JSON.stringify({ time: 2, sender: BOSS, content: 'чужое' }));
    write('NODES/$node/class.js', `export default { label: 'Сеть' }`);
    process.chdir(tmp);
    globalThis.WORK = new $server();
    server = http.createServer(createRequestHandler());
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    base = 'http://127.0.0.1:' + server.address().port;
    // узел «сам к себе»: ключ нашего сервера, представитель USER назначен на роль CUSTOMER узла
    const { serverKeys, fingerprint } = await import('../sources/modules/nodes/identity.js');
    const pub = serverKeys().publicKey;
    write('NODES/SELF/$node/class.js', `export default {
    label: 'SELF', host_id: '${serverId}', origin: '${base}', publicKey: '${pub}',
    fingerprint: '${fingerprint(pub)}', status: 'active',
    ROLES: { CUSTOMER: { label: 'Покупатель' } },
    '#security': { CUSTOMER: ['${USER}'] }
}`);
    WORK.reset();
});

after(async () => {
    await new Promise(r => server?.close(r));
    closeIndexDb();
    process.chdir(prevCwd);
    try { await fsp.rm(tmp, { recursive: true, force: true }); } catch { /* занято */ }
});

describe('аутентификация', () => {
    it('login_start не даёт личность без подписи (обход входа)', async () => {
        const start = await req(`/?user_login_start&uid=${ADMIN}&challengeId=c1`);
        assert.equal(start.status, 200);
        const denied = await req('/?security_log', { cookie: start.ssid });
        assert.equal(denied.status, 400);
        assert.match(denied.text, /Доступ запрещён/);
    });

    it('вход по подписи выдаёт новый ssid, старый больше не действует', async () => {
        const start = await req(`/?user_login_start&uid=${USER}&challengeId=c2`);
        const challenge = start.text;
        const signature = crypto.sign('sha256', Buffer.from(challenge), keys[USER].pair.privateKey).toString('base64');
        const fin = await req(`/?user_login_finish&uid=${USER}&time=1&challengeId=c2`, { cookie: start.ssid, json: { signature } });
        assert.equal(fin.status, 200, fin.text);
        assert.ok(fin.ssid && fin.ssid !== start.ssid, 'ssid ротируется при входе');
        assert.equal($server.sessions[fin.ssid]?.uid, USER);
        assert.equal($server.sessions[start.ssid], undefined, 'старый ssid удалён');
        await req('/?user_exit', { cookie: fin.ssid });
    });

    it('подпись чужим ключом не принимается', async () => {
        const start = await req(`/?user_login_start&uid=${ADMIN}&challengeId=c3`);
        const signature = crypto.sign('sha256', Buffer.from(start.text), keys[USER].pair.privateKey).toString('base64');
        const fin = await req(`/?user_login_finish&uid=${ADMIN}&time=1&challengeId=c3`, { cookie: start.ssid, json: { signature } });
        assert.equal(fin.status, 400);
        assert.notEqual($server.sessions[start.ssid]?.uid, ADMIN);
    });

    it('после перезапуска: старая cookie нашего формата принимается, вход не рвётся при разных cookie шагов', async () => {
        // страница открыта до перезапуска: cookie формата сервера, сессии в памяти нет
        const stale = $server.newSessionId();
        const parallel = await Promise.all([1, 2, 3].map(() => req('/?id', { cookie: stale })));
        assert.ok(parallel.every(r => !r.ssid), 'все параллельные запросы в одной сессии — новая cookie не выдаётся');
        assert.ok($server.sessions[stale], 'сессия поднята по старому идентификатору');
        // шаги входа пришли с разными cookie (гонка Set-Cookie параллельных запросов)
        const start = await req(`/?user_login_start&uid=${USER}&challengeId=race-1`, { cookie: $server.newSessionId() });
        const signature = crypto.sign('sha256', Buffer.from(start.text), keys[USER].pair.privateKey).toString('base64');
        const fin = await req(`/?user_login_finish&uid=${USER}&time=1&challengeId=race-1`, { cookie: stale, json: { signature } });
        assert.equal(fin.status, 200, fin.text);
        assert.ok(fin.ssid && fin.ssid !== stale, 'при входе ssid всё равно меняется (защита от фиксации)');
        assert.equal($server.sessions[fin.ssid]?.uid, USER);
        // challenge одноразовый
        const again = await req(`/?user_login_finish&uid=${USER}&time=1&challengeId=race-1`, { json: { signature } });
        assert.match(again.text, /Challenge expired or missing/);
        await req('/?user_exit', { cookie: fin.ssid });
    });

    it('неизвестный ssid из cookie не принимается (фиксация сессии)', async () => {
        const r = await req('/?id', { cookie: 'attacker-chosen-id' });
        assert.ok(r.ssid && r.ssid !== 'attacker-chosen-id');
        assert.ok(r.ssid.length >= 32, 'криптостойкий идентификатор');
        assert.equal($server.sessions['attacker-chosen-id'], undefined);
        assert.match(r.headers.get('set-cookie'), /HttpOnly/);
        assert.match(r.headers.get('set-cookie'), /SameSite=Lax/);
    });

    it('регистрация: uid привязан к email, чужой uid отвергается', async () => {
        const r = await req('/?user_register_start', { json: { uid: ADMIN, email: 'attacker@evil' } });
        assert.equal(r.status, 400);
        assert.match(r.text, /Неверный uid/);
        assert.equal(uidOfEmail('a@b').length, 16);
    });

    it('регистрация: код из 6 цифр, не больше 5 попыток', async () => {
        const email = 'new@user.test';
        const start = await req('/?user_register_start', { json: { uid: uidOfEmail(email), email } }).catch(e => e);
        // почтовый сервер в песочнице не настроен — код всё равно выдан в сессии
        const session = Object.values($server.sessions).find(s => s.registration?.email === email);
        assert.ok(session, 'регистрация начата ' + start.text);
        assert.match(session.registration.code, /^\d{6}$/);
        for (let i = 0; i < 5; i++) {
            const r = await req('/?user_register_process&code=000000', { cookie: session.ssid, json: {} });
            assert.equal(r.status, 400);
        }
        const blocked = await req('/?user_register_process&code=' + session.registration?.code, { cookie: session.ssid, json: {} });
        assert.equal(blocked.status, 400);
        assert.match(blocked.text, /попыток|истёк/);
    });

    it('отключённый пользователь не может войти (start/finish/активная сессия), online только по живым сокетам', async () => {
        $server.clearAllSessionsForUid(USER);
        const start = await req(`/?user_login_start&uid=${USER}&challengeId=dis-1`);
        const sig1 = crypto.sign('sha256', Buffer.from(start.text), keys[USER].pair.privateKey).toString('base64');
        const fin = await req(`/?user_login_finish&uid=${USER}&time=1&challengeId=dis-1`, { cookie: start.ssid, json: { signature: sig1 } });
        assert.equal(fin.status, 200, fin.text);
        const userSsid = fin.ssid;
        const uNode = await (await WORK.$users).get_item('//' + USER);
        // Без открытых WebSocket-сокетов пользователь НЕ online
        assert.equal(uNode.online, false, 'без WS-подключения online = false');
        $server.sessions[userSsid].sockets['ws-test'] = { ws: { readyState: 1, close() {} }, events: [] };
        uNode.online = undefined;
        assert.equal(uNode.online, true, 'с живым WS-подключением online = true');
        delete $server.sessions[userSsid].sockets['ws-test'];
        uNode.online = undefined;
        assert.equal(uNode.online, false, 'после закрытия WS online = false');

        // Если WS открылся в отдельной анонимной сессии (например, без актуального ssid до входа),
        // login_finish с заголовком X-WORK-WSID переносит сокет в вошедшую сессию и сразу ставит online = true
        $server.clearAllSessionsForUid(USER);
        const anonSess = $server.get_session();
        const orphanWsid = 'ws-orphan-login';
        anonSess.sockets[orphanWsid] = { ws: { readyState: 1, send() {}, close() {} }, events: [], session: anonSess };
        const startOrphan = await req(`/?user_login_start&uid=${USER}&challengeId=dis-orphan`, { headers: { 'x-work-wsid': orphanWsid } });
        const sigOrphan = crypto.sign('sha256', Buffer.from(startOrphan.text), keys[USER].pair.privateKey).toString('base64');
        const finOrphan = await req(`/?user_login_finish&uid=${USER}&time=1&challengeId=dis-orphan`, {
            cookie: startOrphan.ssid,
            headers: { 'x-work-wsid': orphanWsid },
            json: { signature: sigOrphan },
        });
        assert.equal(finOrphan.status, 200, finOrphan.text);
        uNode.online = undefined;
        assert.equal(uNode.online, true, 'после входа с X-WORK-WSID сокет перенесён в вошедшую сессию и online = true');
        assert.equal(anonSess.sockets[orphanWsid], undefined, 'в анонимной сессии перенесённый сокет удалён');
        assert.equal($server.sessions[finOrphan.ssid]?.sockets?.[orphanWsid]?.session, $server.sessions[finOrphan.ssid], 'у сокета обновлена ссылка session');
        $server.clearAllSessionsForUid(USER);

        // Администратор отключает пользователя
        const bossCookie = await sessionOf(ADMIN);
        try {
            const disRes = await req(`/USERS/${USER}?set_enabled&enabled=false`, { cookie: bossCookie, method: 'POST', body: '{}' });
            assert.equal(disRes.status, 200, disRes.text);
            assert.equal(uNode.online, false, 'отключённый пользователь никогда не online');

            // После сброса и повторной инициализации узла (перезагрузка) enabled: false сохраняется
            uNode.reset();
            await uNode.init;
            const disInfo = JSON.parse((await req(`/USERS/${USER}?info`, { cookie: bossCookie })).text);
            assert.equal(disInfo.enabled, false, 'BOSS видит enabled: false после reset/перезагрузки');

            // Не-BOSS корня не видит отключённого пользователя в /USERS и не может ему писать
            const otherCookie = await sessionOf(BOSS);
            const disHidden = await req(`/USERS/${USER}?info`, { cookie: otherCookie });
            assert.equal(disHidden.status, 400);
            assert.match(disHidden.text, /Доступ запрещён|Нет доступа/);
            await req('/?user_exit', { cookie: otherCookie });

            // Живая сессия отключённого пользователя сбрасывается при входящем HTTP-запросе
            const staleSess = $server.sessions[userSsid];
            if (staleSess) staleSess.uid = USER;
            const kicked = await req('/?my_scope', { cookie: userSsid });
            assert.equal(kicked.status, 400, 'отключённая сессия сброшена и не проходит L.AUTH');
            assert.equal($server.sessions[userSsid]?.uid, undefined, 'uid удалён из сессии при проверке http-server');

            // login_start отвергается для отключённого пользователя
            const startDis = await req(`/?user_login_start&uid=${USER}&challengeId=dis-2`);
            assert.equal(startDis.status, 400);
            assert.match(startDis.text, /отключена администратором/i);
        }
        finally {
            // Включаем обратно — вход снова работает
            const enRes = await req(`/USERS/${USER}?set_enabled&enabled=true`, { cookie: bossCookie, method: 'POST', body: '{}' });
            assert.equal(enRes.status, 200, enRes.text);
            await req('/?user_exit', { cookie: bossCookie });
        }
        const startOk = await req(`/?user_login_start&uid=${USER}&challengeId=dis-3`);
        assert.equal(startOk.status, 200, startOk.text);
        const sigOk = crypto.sign('sha256', Buffer.from(startOk.text), keys[USER].pair.privateKey).toString('base64');
        const finOk = await req(`/?user_login_finish&uid=${USER}&time=1&challengeId=dis-3`, { cookie: startOk.ssid, json: { signature: sigOk } });
        assert.equal(finOk.status, 200, finOk.text);
        await req('/?user_exit', { cookie: finOk.ssid });
    });
});

describe('шлюз методов', () => {
    it('сеттеры, внутренние и служебные члены недоступны', async () => {
        const admin = await sessionOf(ADMIN);
        for (const m of ['fs', 'settings', 'DATA', '_roleIds', 'importScript', 'constructor', 'signIn', 'save_to_history', 'getFolderToSaveFile', 'real_dir'])
            assert.equal((await req('/?' + m, { cookie: admin })).status, 400, m);
        const set = await req('/?DATA', { cookie: admin, json: { '#security': { ADMIN: ['X'] } } });
        assert.equal(set.status, 400);
        assert.ok(!WORK.DATA['#security']?.ADMINS?.includes('X'), 'DATA не подменён');
        assert.equal((await req('/@settings', { cookie: admin })).status, 400);
    });

    it('npm и proxy не доступны без прав', async () => {
        const user = await sessionOf(USER);
        assert.match((await req('/?npm&module=left-pad', { cookie: user })).text, /Доступ запрещён/);
        assert.match((await req('/?proxy&meta=1&url=http://127.0.0.1/', {})).text, /Доступ запрещён/);
        assert.match((await req('/?proxy&meta=1&url=http://127.0.0.1/', { cookie: user })).text, /внутренняя сеть/);
    });

    it('CSRF: изменение без заголовка клиента / с чужого Origin отвергается', async () => {
        const user = await sessionOf(USER);
        const target = '/ORG/DEPT?save_file&filename=csrf.md&role=WORKER';
        const cross = await req(target, { cookie: user, headers: { 'x-work-wsid': null, origin: 'https://evil.example' }, method: 'POST', body: 'x' });
        assert.match(cross.text, /Доступ запрещён/);
        const bare = await req(target, { cookie: user, headers: { 'x-work-wsid': null }, method: 'POST', body: 'x' });
        assert.match(bare.text, /Доступ запрещён/);
        const ok = await req(target, { cookie: user, method: 'POST', body: 'x', headers: { 'content-type': 'text/plain' } });
        assert.equal(ok.status, 200, ok.text);
        assert.ok(fs.existsSync(path.join(tmp, 'ORG/DEPT/$class/text/csrf.md')));

        const { isSameOriginRequest } = await import('../sources/server/access/gateway.js');
        assert.equal(isSameOriginRequest({ headers: { host: 'yuri.odant.org:443', origin: 'https://yuri.odant.org', 'x-work-wsid': '1' } }), true, 'порт по умолчанию :443 в Host разрешён');
        assert.equal(isSameOriginRequest({ headers: { host: '127.0.0.1:8001', 'x-forwarded-host': 'yuri.odant.org', 'x-forwarded-proto': 'https', origin: 'https://yuri.odant.org', 'x-work-wsid': '1' }, socket: { remoteAddress: '127.0.0.1' } }), true, 'прокси X-Forwarded-Host разрешён');
        assert.equal(isSameOriginRequest({ headers: { host: '127.0.0.1:8001', 'sec-fetch-site': 'same-origin', origin: 'https://yuri.odant.org', 'x-work-wsid': '1' }, socket: { remoteAddress: '127.0.0.1' } }), true, 'loopback-прокси с Sec-Fetch-Site: same-origin разрешён');
        assert.equal(isSameOriginRequest({ headers: { host: '172.18.0.2:8001', 'sec-fetch-site': 'same-origin', origin: 'https://yuri.odant.org', 'x-work-wsid': '1' }, socket: { remoteAddress: '172.18.0.1' } }), true, 'прокси в сети с Sec-Fetch-Site: same-origin и X-WORK-WSID разрешён');
        assert.equal(isSameOriginRequest({ headers: { host: '127.0.0.1:8001', 'sec-fetch-site': 'cross-site', origin: 'https://evil.example', 'x-work-wsid': '1' }, socket: { remoteAddress: '127.0.0.1' } }), false, 'cross-site отклонён даже с X-WORK-WSID');
    });
});

describe('запись: пути и исполняемое', () => {
    it('выход за пределы папки через folder / filename невозможен', async () => {
        const user = await sessionOf(USER);
        const up = await req('/ORG/DEPT?save_file&filename=x.md&folder=../../../..&role=WORKER', { cookie: user, method: 'POST', body: 'x', headers: { 'content-type': 'text/plain' } });
        assert.equal(up.status, 400);
        assert.match(up.text, /Недопустимый путь/);
        const name = await req('/ORG/DEPT?save_file&filename=../../../../$server/class.js&role=WORKER', { cookie: user, method: 'POST', body: 'export default {}', headers: { 'content-type': 'text/plain' } });
        assert.ok(!fs.readFileSync(path.join(tmp, '$server/class.js'), 'utf-8').startsWith('export default {}'), 'корневой class.js не перезаписан ' + name.text);
        assert.match(fs.readFileSync(path.join(tmp, 'ORG/DEPT/$class/class.js'), 'utf-8'), /WORKER:/);
    });

    it('в своей зоне нельзя создать $-папку с class.js (исполнение кода)', async () => {
        const user = await sessionOf(USER);
        const r = await req('/ORG/DEPT?save_file&filename=class.js&folder=$handler&role=WORKER', { cookie: user, method: 'POST', body: 'export default { execute(){} }', headers: { 'content-type': 'text/plain' } });
        assert.equal(r.status, 400);
        assert.ok(!fs.existsSync(path.join(tmp, 'ORG/DEPT/$class/WORKER/$handler')));
    });
});

describe('чтение', () => {
    it('Range не обходит проверку доступа', async () => {
        const r = await req('/ORG/DEPT/$class/BOSS/boss.md', { headers: { range: 'bytes=0-3' } });
        assert.notEqual(r.status, 206);
        assert.match(r.text, /Доступ запрещён|Нет доступа/);
    });

    it('WORKER не видит зону BOSS, BOSS сверху видит', async () => {
        const user = await sessionOf(USER);
        const boss = await sessionOf(BOSS);
        assert.match((await req('/ORG/DEPT/$class/BOSS/boss.md', { cookie: user })).text, /Доступ запрещён/);
        assert.equal((await req('/ORG/DEPT/$class/BOSS/boss.md', { cookie: boss })).text, 'файл руководителя');
        assert.equal((await req('/ORG/DEPT/$class/WORKER/work.md', { cookie: user })).text, 'рабочий файл');
    });

    it('info(deep) не показывает недоступное', async () => {
        const user = await sessionOf(USER);
        const r = JSON.parse((await req('/ORG/DEPT/$class?info&deep=1&items=entries', { cookie: user })).text);
        const ids = (r.entries || []).map(e => e.id);
        assert.ok(ids.includes('WORKER'));
        assert.ok(!ids.includes('BOSS'), 'зона BOSS скрыта: ' + ids);
    });

    it('лента точки: WORKER получает только свои записи', async () => {
        const user = await sessionOf(USER);
        const rows = JSON.parse((await req('/ORG/DEPT?read_log_bodies&day=2026-01-01', { cookie: user })).text);
        assert.deepEqual(rows.map(r => r.content), ['моё']);
    });

    it('активное содержимое из зоны отдаётся в песочнице', async () => {
        write('ORG/DEPT/$class/WORKER/page.html', '<script>alert(1)</script>');
        (await WORK.get_item('/ORG/DEPT/$class/WORKER')).reset();
        const user = await sessionOf(USER);
        const r = await req('/ORG/DEPT/$class/WORKER/page.html', { cookie: user });
        const csp = r.headers.get('content-security-policy');
        assert.match(csp, /^sandbox /, 'песочница');
        assert.match(csp, /allow-scripts/, 'скрипты презентаций работают');
        assert.doesNotMatch(csp, /allow-same-origin/, 'но не в нашем источнике: нет доступа к окну WORK и сессии');
        assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
    });
});

describe('исходящие запросы (SSRF)', () => {
    it('частные и служебные адреса запрещены', async () => {
        for (const ip of ['127.0.0.1', '10.1.2.3', '192.168.0.1', '172.16.0.1', '169.254.169.254', '::1', 'fd00::1', '::ffff:127.0.0.1'])
            assert.equal(isPrivateAddress(ip), true, ip);
        assert.equal(isPrivateAddress('8.8.8.8'), false);
        // редкие формы IPv6, которые тоже ведут во внутренние адреса: IPv4-совместимые (::/96), site-local (fec0::/10), Teredo (2001:0::/32)
        for (const ip of ['::7f00:1', '::127.0.0.1', '::a00:1', 'fec0::1', 'feff::1', '2001:0:4136:e378:8000:63bf:3fff:fdd2', '2001::1'])
            assert.equal(isPrivateAddress(ip), true, ip);
        // публичные IPv6 рядом не задеты
        for (const ip of ['2606:4700:4700::1111', '2001:4860:4860::8888', '2a00:1450:4001:81b::200e'])
            assert.equal(isPrivateAddress(ip), false, ip);
        await assert.rejects(resolvePublicUrl('http://[::7f00:1]/'), /внутренняя сеть/);
        await assert.rejects(resolvePublicUrl('http://localhost/'), /внутренняя сеть/);
        await assert.rejects(resolvePublicUrl('file:///etc/passwd'), /http и https/);
    });
});

describe('сеть WORK: узлы', () => {
    it('карточка узла публикуется', async () => {
        const card = JSON.parse((await req('/.well-known/work-node')).text);
        assert.equal(card.protocol, 'work-node/2');
        assert.equal(card.id, serverId);
        assert.ok(card.publicKey && card.fingerprint);
        assert.ok(card.roles.some(r => r.id === 'PARTNER'));
        assert.ok(!card.roles.some(r => r.id === 'BOSS'), 'роли только для пользователей не публикуются');
    });

    it('представитель действует на узле в своей роли', async () => {
        const user = await sessionOf(USER);
        const r = await req('/NODES/SELF?remote&as=CUSTOMER&path=/ORG/DEPT/$class/CUSTOMER/price.md&method=read_text', { cookie: user, json: {} });
        assert.equal(r.status, 200, r.text);
        assert.equal(r.text, 'прайс для покупателей');
    });

    it('узел не выходит за назначенную роль и точку', async () => {
        const user = await sessionOf(USER);
        const r = await req('/NODES/SELF?remote&as=CUSTOMER&path=/ORG/DEPT/$class/WORKER/work.md&method=read_text', { cookie: user, json: {} });
        assert.match(r.text, /Доступ запрещён/);
    });

    it('не представитель не может действовать от имени нашего сервера', async () => {
        const boss = await sessionOf(BOSS);
        const r = await req('/NODES/SELF?remote&as=CUSTOMER&path=/ORG/DEPT/$class/CUSTOMER/price.md&method=read_text', { cookie: boss, json: {} });
        assert.equal(r.status, 400);
        assert.match(r.text, /Доступ запрещён|Нет доступа/);
    });

    it('подпись, адресат и повтор проверяются', async () => {
        const { HEADERS, canonical, digestOf } = await import('../sources/modules/nodes/signing.js');
        const { sign } = await import('../sources/modules/nodes/identity.js');
        const url = '/ORG/DEPT/$class/CUSTOMER/price.md?read_text&role=CUSTOMER';
        const fields = { method: 'GET', url, audience: serverId, date: new Date().toISOString(), nonce: crypto.randomBytes(16).toString('base64url'), node: serverId, actor: USER, roles: 'CUSTOMER', digest: digestOf(null) };
        const headers = {
            [HEADERS.node]: serverId, [HEADERS.audience]: serverId, [HEADERS.date]: fields.date, [HEADERS.nonce]: fields.nonce,
            [HEADERS.digest]: fields.digest, [HEADERS.actor]: USER, [HEADERS.roles]: 'CUSTOMER', [HEADERS.signature]: sign(canonical(fields)),
            'x-work-wsid': null,
        };
        const send = h => fetch(base + encodeURI(url.split('?')[0]) + '?' + url.split('?')[1], { headers: Object.fromEntries(Object.entries(h).filter(([, v]) => v !== null)) }).then(r => r.text());
        assert.equal(JSON.parse(await send(headers)), 'прайс для покупателей');
        assert.match(await send(headers), /Доступ запрещён/, 'повтор того же nonce');
        const forged = { ...headers, [HEADERS.nonce]: crypto.randomBytes(16).toString('base64url') };
        assert.match(await send(forged), /Доступ запрещён/, 'подпись не совпадает с nonce');
        const otherRole = { ...headers, [HEADERS.roles]: 'USER' };
        assert.match(await send(otherRole), /Доступ запрещён/, 'роль изменена после подписи');
    });

    it('узел не видит внутренние зоны своего класса в реестре', async () => {
        const nodeItem = await WORK.get_item('/NODES/SELF');
        const session = { uid: serverId, $user: nodeItem, principal: { kind: 'node', id: serverId, roles: ['CUSTOMER'] } };
        write('NODES/SELF/$node/CUSTOMER/notes.md', 'наши внутренние заметки');
        nodeItem.meta_folder?.reset?.();
        nodeItem.reset();
        const notes = await nodeItem.meta_folder.get_item('CUSTOMER/notes.md');
        assert.ok(notes, 'notes найден');
        assert.equal(await nodeItem.canSee(notes, { session }), false);
    });

    it('метка представителя подписана: подмена и удаление ломают подпись (F18)', async () => {
        const { HEADERS, canonical, digestOf } = await import('../sources/modules/nodes/signing.js');
        const { sign } = await import('../sources/modules/nodes/identity.js');
        const url = '/ORG/DEPT/$class/CUSTOMER/price.md?read_text&role=CUSTOMER';
        const mk = (label) => {
            const fields = { method: 'GET', url, audience: serverId, date: new Date().toISOString(),
                nonce: crypto.randomBytes(16).toString('base64url'), node: serverId, actor: USER,
                actorLabel: label, roles: 'CUSTOMER', digest: digestOf(null) };
            const headers = {
                [HEADERS.node]: serverId, [HEADERS.audience]: serverId, [HEADERS.date]: fields.date,
                [HEADERS.nonce]: fields.nonce, [HEADERS.digest]: fields.digest, [HEADERS.actor]: USER,
                [HEADERS.roles]: 'CUSTOMER', [HEADERS.signature]: sign(canonical(fields)),
            };
            if (label)
                headers[HEADERS.actorLabel] = label;
            return headers;
        };
        const send = h => fetch(base + encodeURI(url.split('?')[0]) + '?' + url.split('?')[1], { headers: h }).then(r => r.text());
        // подписана с меткой, отправлена с меткой — проходит
        assert.equal(JSON.parse(await send(mk(encodeURIComponent('Иванов Иван')))), 'прайс для покупателей');
        // подмена метки после подписи — отказ
        const tampered = { ...mk(encodeURIComponent('Иванов Иван')), [HEADERS.actorLabel]: encodeURIComponent('Директор Иванов') };
        assert.match(await send(tampered), /Доступ запрещён/, 'подменённая метка прошла');
        // удаление метки (подпись была с ней) — отказ
        const stripped = mk(encodeURIComponent('Иванов Иван'));
        delete stripped[HEADERS.actorLabel];
        assert.match(await send(stripped), /Доступ запрещён/, 'удалённая метка прошла');
    });

    it('content-length больше лимита отсекается до чтения тела — иначе бы запрос прошёл (F18)', async () => {
        const { HEADERS, canonical, digestOf } = await import('../sources/modules/nodes/signing.js');
        const { sign } = await import('../sources/modules/nodes/identity.js');
        const url = '/ORG/DEPT/$class/CUSTOMER/price.md?read_text&role=CUSTOMER';
        // честная подпись ПУСТОГО тела: без отсечки по content-length сервер бы прочитал (пустое)
        // тело и выполнил запрос
        const fields = { method: 'POST', url, audience: serverId, date: new Date().toISOString(),
            nonce: crypto.randomBytes(16).toString('base64url'), node: serverId, actor: USER,
            actorLabel: '', roles: 'CUSTOMER', digest: digestOf(Buffer.alloc(0)) };
        const headers = { [HEADERS.node]: serverId, [HEADERS.audience]: serverId, [HEADERS.date]: fields.date,
            [HEADERS.nonce]: fields.nonce, [HEADERS.digest]: fields.digest, [HEADERS.actor]: USER,
            [HEADERS.roles]: 'CUSTOMER', [HEADERS.signature]: sign(canonical(fields)) };
        const text = await new Promise((resolve, reject) => {
            const u = new URL(base + encodeURI(url.split('?')[0]) + '?' + url.split('?')[1]);
            const req = http.request({ hostname: u.hostname, port: u.port, path: u.pathname + u.search, method: 'POST',
                headers: { ...headers, 'content-length': String(10 * 1024 * 1024 * 1024) } }, res => {
                let buf = '';
                res.setEncoding('utf-8');
                res.on('data', c => { buf += c; });
                res.on('end', () => resolve(buf));
            });
            req.on('error', reject);
            req.end(); // тела не шлём: отсечка обязана сработать раньше чтения
        });
        assert.match(text, /Доступ запрещён/, 'гигантский content-length не отсечён до чтения');
        assert.ok(!text.includes('прайс'), 'запрос с гигантским content-length выполнился');
    });

    it('readBody: до порога — в память, дальше — на диск; хез и буфер верны (F18)', async () => {
        const { readBody, SPOOL_BYTES, BODY_MAX } = await import('../sources/modules/nodes/inbound.js');
        const { digestOf } = await import('../sources/modules/nodes/signing.js');
        const streamOf = (buf, chunk = 64 * 1024) => {
            let i = 0;
            return (async function* () {
                while (i < buf.length) {
                    yield buf.subarray(i, i + chunk);
                    i += chunk;
                }
            })();
        };
        // маленькое тело — в памяти
        const small = Buffer.from('привет узел');
        const s = await readBody(streamOf(small));
        assert.equal(s.spooled, false);
        assert.equal(s.digest, digestOf(small));
        assert.equal((await s.load()).toString('utf-8'), 'привет узел');
        // большое (9 МБ) — спул на диск, load возвращает целиком, хез совпадает
        const big = crypto.randomBytes(SPOOL_BYTES + 1024 * 1024);
        const b = await readBody(streamOf(big));
        assert.equal(b.spooled, true, 'большое тело не ушло на диск');
        assert.equal(b.digest, digestOf(big));
        const loaded = await b.load();
        assert.equal(loaded.length, big.length);
        assert.ok(loaded.equals(big), 'буфер с диска повреждён');
        // перебор лимита — ошибка и уборка
        const chunks = [];
        for (let i = 0; i <= BODY_MAX / (1024 * 1024); i++)
            chunks.push(Buffer.alloc(1024 * 1024));
        await assert.rejects(readBody(streamOf(Buffer.concat(chunks))), /больше допустимого/);
    });

    it('nonce переживает рестарт: хранится в БД индексов, не в памяти (F18)', async () => {
        const { rememberNonce } = await import('../sources/modules/nodes/signing.js');
        const { indexDb } = await import('../sources/host/index-db.js');
        const node = 'A'.repeat(15);
        const nonce = 'nonce-' + crypto.randomBytes(8).toString('hex');
        assert.equal(await rememberNonce(node, nonce), true);
        assert.equal(await rememberNonce(node, nonce), false, 'повтор в той же сессии не пойман');
        // строка обязана лежать в ПЕРСИСТЕНТНОЙ БД (память чистится рестартом — БД нет)
        const db = await indexDb();
        const row = db.prepare('SELECT 1 FROM node_nonces WHERE node = ? AND nonce = ?').get(node, nonce);
        assert.ok(row, 'nonce не записан в БД — окно повтора после рестарта открыто');
    });

    it('fetchCard: доверенный адрес (реестр) — LAN разрешена; недоверенный (peers чужих карточек) — частная сеть отрезана (F19)', async () => {
        const { fetchCard } = await import('../sources/modules/nodes/registry.js');
        // наш тестовый сервер — loopback: для реестрового адреса (LAN узлы легальны) — карточка читается
        const card = await fetchCard(base, { trusted: true });
        assert.equal(card.id, serverId);
        assert.ok(card.publicKey);
        // тот же адрес как недоверенный peer чужой карточки — SSRF отрезан
        await assert.rejects(() => fetchCard(base), /внутренняя сеть|частной|недоступен/i);
    });

    it('fetchCard: бесконечное тело обрывается по потолку, а не копится в памяти (F19)', async () => {
        const { fetchCard } = await import('../sources/modules/nodes/registry.js');
        // сервер, который льёт карточку без конца и не закрывает соединение
        const flood = http.createServer((_req, res) => {
            res.writeHead(200, { 'content-type': 'application/json' });
            res.write('{"protocol":"work-node/2","id":"' + 'A'.repeat(15) + '","publicKey":"K"');
            const iv = setInterval(() => res.write('x'.repeat(64 * 1024)), 5);
            res.on('close', () => clearInterval(iv)); // никогда не end()
        });
        await new Promise(r => flood.listen(0, '127.0.0.1', r));
        try {
            const t0 = Date.now();
            // доверенный (реестровый) адрес: потолок CARD_MAX рвёт соединение быстро,
            // а не ждёт таймаута с гигабайтами в памяти
            await assert.rejects(
                () => fetchCard('http://127.0.0.1:' + flood.address().port, { trusted: true }),
                e => /размер|больш|size|allowed/i.test(String(e?.message || e)) && Date.now() - t0 < 9000,
                'бесконечная карточка не оборвана по размеру');
        }
        finally {
            flood.close();
            flood.closeAllConnections?.();
        }
    });

    it('networkGraph: реестровые узлы читаются (LAN легальна), peers чужих карточек — через щит (F19)', async () => {
        const { networkGraph } = await import('../sources/modules/nodes/registry.js');
        const g = await networkGraph({ depth: 2 });
        const self = g.nodes.find(n => n.id === serverId && n.known);
        assert.ok(self, 'узел SELF не попал в граф');
        assert.equal(self.error, undefined, 'карточка реестрового узла не прочиталась: ' + self.error);
    });

    it('роли только для пользователей узлу не выдаются', async () => {
        const dept = await WORK.get_item('/ORG/DEPT');
        const session = { uid: serverId, principal: { kind: 'node', id: serverId, roles: [] } };
        assert.deepEqual(await dept.roles({ session }), ['CUSTOMER']);
        const org = await WORK.get_item('/ORG');
        write('ORG/$class/class.js', `export default { label: 'ORG', '#security': { BOSS: ['${BOSS}', '${serverId}'] } }`);
        org.reset();
        assert.deepEqual(await org.roles({ session }), [], 'BOSS не выдаётся узлу');
    });
});

describe('http-сервер: маршруты до дерева и отдача файлов', () => {
    it('OPTIONS (предзапрос CORS) — пустой ответ без разрешений; /mcp — 401 без токена', async () => {
        const opt = await req('/', { method: 'OPTIONS' });
        assert.equal(opt.status, 204);
        assert.match(opt.headers.get('x-content-type-options') || '', /nosniff/);
        const mcp = await fetch(base + '/mcp', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
        assert.equal(mcp.status, 401);
        assert.match(mcp.headers.get('www-authenticate') || '', /Bearer/i);
        await mcp.text();
    });

    it('маршруты до разбора дерева: oauth/callback, /.well-known/work-node, /~computer/…/status', async () => {
        const cb = await req('/oauth/callback?state=none');
        assert.equal(cb.status, 200);
        assert.match(cb.headers.get('content-type') || '', /text\/html/);
        assert.match(cb.headers.get('cache-control') || '', /no-store/);
        assert.match(cb.text, /устарела|подключено/);
        const wk = await req('/.well-known/work-node');
        assert.equal(wk.status, 200);
        assert.equal(wk.headers.get('access-control-allow-origin'), '*');
        assert.doesNotThrow(() => JSON.parse(wk.text), 'карточка узла — JSON');
        const comp = await req('/~computer/abc/status');
        assert.equal(comp.status, 401);
        assert.deepEqual(JSON.parse(comp.text), { state: 'missing' });
    });

    it('недопустимый путь с NUL; корень без своей главной — на страницу структуры; отсутствие — ошибка', async () => {
        const nul = await new Promise((resolve, reject) => {
            const t = setTimeout(() => reject(new Error('NUL-запрос не отвечен за 10 с')), 10_000);
            http.get({ host: '127.0.0.1', port: server.address().port, path: '/x%00y', agent: false }, res => {
                let text = '';
                res.on('data', c => text += c);
                res.on('end', () => { clearTimeout(t); resolve({ status: res.statusCode, text }); });
            }).on('error', e => { clearTimeout(t); reject(e); });
        });
        assert.equal(nul.status, 400);
        assert.match(nul.text, /Недопустимый путь/);
        assert.equal((await req('/')).status, 302);
        assert.match((await req('/')).headers.get('location') || '', /\/index\.html$/);
        assert.match((await req('/index.html')).headers.get('location') || '', /explorer/);
        assert.match((await req('/nope')).text, /not found/);
        // свойство @ по отсутствующему пути — пустой ответ, не ошибка разбора
        const at = await req('/nope/@label');
        assert.equal(at.status, 200);
        assert.equal(at.text, '');
    });

    it('папка со слэшем — на index.html; массив с методом; класс ?load — скрипт; ?download — вложение', async () => {
        const admin = await sessionOf(ADMIN);
        // путь со слэшем/звёздочкой — массив детей; метод по умолчанию — info
        // путь со слэшем — одиночный элемент класса (как без слэша): JSON объекта
        const one = await req('/ORG/', { cookie: admin });
        assert.equal(one.status, 200, one.text);
        assert.equal(JSON.parse(one.text).id, 'ORG');
        const star = await req('/ORG/DEPT/$class/*?info', { cookie: admin });
        assert.equal(star.status, 200, star.text);
        assert.ok(JSON.parse(star.text).length >= 3, 'массив элементов с методом info');
        const load = await req('/ORG/DEPT?load', { cookie: admin });
        assert.equal(load.status, 200, load.text);
        assert.match(load.headers.get('content-type') || '', /javascript/);
        const dl = await req('/ORG/DEPT/$class/WORKER/work.md?download', { cookie: admin });
        assert.equal(dl.status, 200);
        assert.match(dl.headers.get('content-type') || '', /octet-stream/);
        assert.match(dl.headers.get('content-disposition') || '', /work\.md/);
        assert.match(dl.headers.get('cache-control') || '', /no-cache/);
    });

    it('Range: частичная отдача — те же права, что у download; без прав — отказ', async () => {
        const admin = await sessionOf(ADMIN);
        const full = await req('/ORG/DEPT/$class/WORKER/range.md', { cookie: admin });
        assert.equal(full.status, 200, full.text);
        assert.equal(full.text, 'abcdefgh');
        const part = await req('/ORG/DEPT/$class/WORKER/range.md', { cookie: admin, headers: { range: 'bytes=0-3' } });
        assert.equal(part.status, 206, part.text);
        assert.match(part.headers.get('content-range') || '', /^bytes 0-3\//);
        assert.equal(part.text, 'abcd', 'ровно запрошенные байты');
        // анонимный запрос диапазона — без прав на чтение
        const denied = await req('/ORG/DEPT/$class/WORKER/range.md', { headers: { range: 'bytes=0-3' } });
        assert.equal(denied.status, 400);
        assert.match(denied.text, /Доступ|доступ/);
    });

    it('multipart-загрузка через настоящий HTTP: файл сохранён, текст сообщения записан, метаданные учтены', async () => {
        const user = await sessionOf(USER);
        const fd = new FormData();
        fd.append('message', 'multipart-сообщение');
        fd.append('metadata', JSON.stringify({ path: '/ORG/DEPT/CUSTOMER/price.md' }));
        fd.append('file', new Blob(['содержимое загруженного multipart'], { type: 'text/plain' }), 'up-multipart.txt');
        const res = await fetch(base + encodeURI('/ORG/DEPT?save_files&role=WORKER'), {
            method: 'POST',
            headers: { cookie: 'ssid=' + user, 'x-work-wsid': 'test' },
            body: fd,
        });
        const text = await res.text();
        assert.equal(res.status, 200, text);
        assert.match(text, /multipart-сообщение/);
        // файл из формы сохранён в единое хранилище точки (вложенная text/) с исходным содержимым
        const saved = path.join(tmp, 'ORG', 'DEPT', '$class', 'text', 'up-multipart.txt');
        assert.ok(fs.existsSync(saved), 'файл загрузки сохранён');
        assert.equal(fs.readFileSync(saved, 'utf-8'), 'содержимое загруженного multipart');
    });

    it('multipart: сообщение файлом (legacy) — текст читается из файла формы', async () => {
        const user = await sessionOf(USER);
        const fd = new FormData();
        fd.append('message', new Blob(['файл-сообщение'], { type: 'text/plain' }), 'msg.txt');
        const res = await fetch(base + encodeURI('/ORG/DEPT?save_files&role=WORKER'), {
            method: 'POST',
            headers: { cookie: 'ssid=' + user, 'x-work-wsid': 'test' },
            body: fd,
        });
        const text = await res.text();
        assert.equal(res.status, 200, text);
        assert.match(text, /файл-сообщение/);
        // битая multipart-форма — ошибка разбора, а не падение и не тихий пропуск
        const broken = await fetch(base + encodeURI('/ORG/DEPT?save_files&role=WORKER'), {
            method: 'POST',
            headers: { cookie: 'ssid=' + user, 'x-work-wsid': 'test', 'content-type': 'multipart/form-data; boundary=zz' },
            body: 'это не multipart-тело',
        });
        assert.equal(broken.status, 400, await broken.text());
    });

    it('ETag/304 и кэш статики: повторная загрузка — без тела', async () => {
        const admin = await sessionOf(ADMIN);
        const one = await req('/ORG/DEPT/$class/WORKER/work.md', { cookie: admin });
        assert.equal(one.status, 200);
        const etag = one.headers.get('etag');
        assert.ok(etag, 'файл отдаёт ETag');
        const two = await req('/ORG/DEPT/$class/WORKER/work.md', { cookie: admin, headers: { 'if-none-match': etag } });
        assert.equal(two.status, 304, 'повтор — без тела');
        assert.equal(two.text, '');
    });
});

describe('USERS ($user контейнер) и MODULES (rootBossOnly) для неназначенного пользователя и DM с супер-боссом', () => {
    const UNASSIGNED = 'DF00000000000001';
    const OTHER_USER = 'DF00000000000002';
    it('неназначенный видит /USERS (себя + супер-босса), не видит чужих и /MODULES, но пользуется моделями и DM с супер-боссом', async () => {
        keys[UNASSIGNED] = rsa();
        keys[OTHER_USER] = rsa();
        write('$server/$folder/$class/$domain/class.js', `export default { label: 'Домен' }`);
        write('$server/$folder/$class/$structure/class.js', `export default {}`);
        write('$server/$folder/$class/$structure/$user/class.js', `export default { isSystem: true, allowTypes: '' }`);
        write('$server/$folder/$class/$module/class.js', `export default { label: 'Модуль' }`);
        write('$server/$folder/$class/$module/$provider/class.js', `export default { label: 'Провайдер' }`);
        write('$server/$folder/$class/$module/$provider/$folder/$class/$ai/class.js', `export default { label: 'Модель' }`);
        write('USERS/$user/class.js', `export default { label: 'Пользователи', usersContainer: true, allowTypes: '$user', allowRoles: false }`);
        write(`USERS/${UNASSIGNED}/$user/class.js`, `export default { label: 'Без ролей', email: 'unassigned@x', keys: { '1': '${keys[UNASSIGNED].pub}' } }`);
        write(`USERS/${OTHER_USER}/$user/class.js`, `export default { label: 'Чужой', email: 'other@x', keys: { '1': '${keys[OTHER_USER].pub}' } }`);
        write('MODULES/$domain/class.js', `export default { label: 'Модули', container: true, rootBossOnly: true }`);
        write('MODULES/Модели/Local/$provider/class.js', `export default { label: 'Local', allowAllUsers: true }`);
        write('MODULES/Модели/Local/$provider/#secret/key.md', `{"note":"provider-protected"}`);
        write('MODULES/Модели/Local/Qwen/$ai/class.js', `export default { label: 'Qwen', capabilities: ['chat'] }`);
        write('MODULES/Модели/Local/Qwen/$ai/#secret/token.md', `{"note":"model-protected"}`);
        write('MODULES/Модели/Cloud/$provider/class.js', `export default { label: 'Cloud' }`);
        write('MODULES/Коннекторы/1C/$module/class.js', `export default { label: '1C' }`);
        WORK.reset();

        const unassigned = await sessionOf(UNASSIGNED);
        const boss = await sessionOf(ADMIN);

        // /USERS ($user с usersContainer: true) виден и неназначенному, и BOSS; в корне WORK /MODULES скрыт от неназначенного
        const rootUnassigned = JSON.parse((await req('/?info&deep=1', { cookie: unassigned })).text);
        const rootIds = (rootUnassigned.items || []).map(i => i.id);
        assert.ok(rootIds.includes('USERS'), 'неназначенный видит раздел USERS');
        assert.ok(!rootIds.includes('MODULES'), 'неназначенный НЕ видит MODULES в корне WORK');

        const usersUnassigned = JSON.parse((await req('/USERS?info&deep=1', { cookie: unassigned })).text);
        const visibleUserIds = (usersUnassigned.items || []).map(i => i.id);
        assert.ok(visibleUserIds.includes(UNASSIGNED), 'неназначенный видит свою учётку в /USERS');
        assert.ok(visibleUserIds.includes(ADMIN), 'неназначенный видит супер-босса WORK в /USERS');
        assert.ok(!visibleUserIds.includes(OTHER_USER), 'неназначенный НЕ видит посторонних пользователей в /USERS');

        const otherDenied = await req(`/USERS/${OTHER_USER}?info`, { cookie: unassigned });
        assert.match(otherDenied.text, /Доступ запрещён|доступ/i, 'прямой доступ к чужой учётке закрыт на сервере');
        const bossProfileOk = await req(`/USERS/${ADMIN}?info`, { cookie: unassigned });
        assert.equal(bossProfileOk.status, 200, 'профиль супер-босса открывается для переписки DM');

        const usersOk = await req('/USERS?info', { cookie: boss });
        assert.equal(usersOk.status, 200, usersOk.text);
        assert.equal(JSON.parse(usersOk.text).type, '$user');

        // /MODULES полностью закрыт на сервере для всех, кроме BOSS корня WORK (даже при allowAllUsers: true)
        const modsDenied = await req('/MODULES?info&deep=2', { cookie: unassigned });
        assert.match(modsDenied.text, /Доступ запрещён|доступ/i);
        const localDenied = await req('/MODULES/Модели/Local?info&deep=1', { cookie: unassigned });
        assert.match(localDenied.text, /Доступ запрещён|доступ/i);

        const modsBoss = JSON.parse((await req('/MODULES?info&deep=2', { cookie: boss })).text);
        assert.ok((modsBoss.items || []).some(i => i.id === 'Модели'), 'BOSS корня WORK видит MODULES');

        // #secret и запись строго запрещены неназначенному пользователю
        const localItem = await WORK.get_item('/MODULES/Модели/Local');
        const localSecDir = await localItem.meta_folder._get_next_item('#secret', FS.$folder);
        const localSec = await localSecDir._get_next_item('key.md', FS.$file);
        assert.ok(localSec, '#secret/key.md найден');
        assert.equal(await localItem.canSee(localSec, { session: { uid: UNASSIGNED } }), false, 'неназначенный не видит #secret провайдера');
        assert.equal(await localItem.canSee(localSec, { session: { uid: ADMIN } }), true, 'BOSS корня видит #secret');
        const writeDenied = await req('/MODULES/Модели/Local?save', { cookie: unassigned, json: { label: 'Hacked' } });
        assert.equal(writeDenied.status, 400);
        assert.match(writeDenied.text, /Доступ запрещён|доступ/i);

        // DM супер-боссу через HTTP (chat_send / chat_mark_read) работает без L.WRITE на чужой узел $user
        const dmSend = await req(`/USERS/${ADMIN}?chat_send`, {
            cookie: unassigned,
            json: { kind: 'dm', peerId: ADMIN, message: 'Прошу назначить меня в отдел' },
        });
        assert.equal(dmSend.status, 200, dmSend.text);
        const dmMsg = JSON.parse(dmSend.text);
        assert.equal(dmMsg.content, 'Прошу назначить меня в отдел');
        const dmEdit = await req(`/USERS/${ADMIN}?chat_edit`, {
            cookie: unassigned,
            json: { threadId: dmMsg.threadId, messageId: dmMsg.id, message: 'Прошу назначить меня в отдел (ред.)' },
        });
        assert.equal(dmEdit.status, 200, dmEdit.text);
        assert.equal(JSON.parse(dmEdit.text)?.message?.content, 'Прошу назначить меня в отдел (ред.)');
        const dmEditOther = await req(`/USERS/${ADMIN}?chat_edit`, {
            cookie: boss,
            json: { threadId: dmMsg.threadId, messageId: dmMsg.id, message: 'Взлом' },
        });
        assert.equal(dmEditOther.status, 400);
        const dmDel = await req(`/USERS/${ADMIN}?chat_delete`, {
            cookie: unassigned,
            json: { threadId: dmMsg.threadId, messageId: dmMsg.id },
        });
        assert.equal(dmDel.status, 200, dmDel.text);
        const dmForbidden = await req(`/USERS/${OTHER_USER}?chat_send`, {
            cookie: unassigned,
            json: { kind: 'dm', peerId: OTHER_USER, message: 'Спам' },
        });
        assert.match(dmForbidden.text, /Доступ запрещён|доступ/i, 'нельзя отправить DM пользователю вне visibleContacts');

        // my_scope корректно различает неназначенного пользователя и BOSS WORK
        const scopeUnassigned = JSON.parse((await req('/?my_scope', { cookie: unassigned })).text);
        assert.equal(scopeUnassigned.isUnassigned, true);
        assert.equal(scopeUnassigned.isWorkBoss, false);
        const scopeBoss = JSON.parse((await req('/?my_scope', { cookie: boss })).text);
        assert.equal(scopeBoss.isWorkBoss, true);
        assert.equal(scopeBoss.isUnassigned, false);

        // store_push_subscription / remove_push_subscription / agent_default_model доступны любому вошедшему (не требуют WRITE на /)
        const anonPush = await req('/?store_push_subscription', { json: { endpoint: 'https://push.example/1' } });
        assert.equal(anonPush.status, 400);
        const userPush = await req('/?store_push_subscription', { cookie: unassigned, json: { endpoint: 'https://push.example/1', keys: { p256dh: 'a', auth: 'b' } } });
        assert.equal(userPush.status, 200, userPush.text);
        const userRmPush = await req('/?remove_push_subscription', { cookie: unassigned, json: { endpoint: 'https://push.example/1' } });
        assert.equal(userRmPush.status, 200, userRmPush.text);
        const defMod = await req('/?agent_default_model', { cookie: unassigned });
        assert.equal(defMod.status, 200, defMod.text);

        // Карточка $user отдаёт isUser: true (и не usersContainer), а свой save_file (задача .task) работает даже при прокси-заголовках
        const selfInfo = JSON.parse((await req(`/USERS/${UNASSIGNED}?info`, { cookie: unassigned })).text);
        assert.equal(selfInfo.isUser, true, '$user отдаёт isUser: true в info');
        assert.equal(selfInfo.usersContainer, undefined);
        const taskSave = await req(`/USERS/${UNASSIGNED}?save_file&filename=hello.task&encoding=utf-8`, {
            cookie: unassigned,
            method: 'POST',
            body: JSON.stringify({ name: 'Привет', created: Date.now(), items: [] }),
            headers: { 'content-type': 'text/plain', 'sec-fetch-site': 'same-origin', origin: 'https://yuri.odant.org' },
        });
        assert.equal(taskSave.status, 200, taskSave.text);

        // Сохранение class.js при системных правках не попадает в диалоговую ленту (ни в dates, ни в bodies при feedMode: 'dialog')
        const uNode = await WORK.get_item('/USERS/' + UNASSIGNED);
        await uNode.save({ filename: 'class.js', post: '{ label: "Неназначенный" }', session: { $user: WORK } });
        const dialogRows = await uNode.logs({ mode: 'bodies', feedMode: 'dialog' });
        assert.equal(dialogRows.some(r => String(r?.path || '').endsWith('/class.js')), false, 'class.js не должен попадать в ленту диалога');
        const dialogDates = await uNode.logs({ mode: 'dates', nonEmpty: 1, feedMode: 'dialog' });
        assert.ok(Array.isArray(dialogDates), 'dates возвращает массив');
    });
});
