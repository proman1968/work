/**
 * Секреты в личном #system пользователя, санитайзер, secret:-ссылки,
 * долгоиграющие разрешения и повторный доступ к тому же сайту.
 */
import '../sources/reactor.js';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as USER_SECRETS from '../sources/modules/agent/user-secrets.js';
import * as USER_PERMISSIONS from '../sources/modules/agent/user-permissions.js';
import { decodeHttpBuffer, encodeInCharset } from '../sources/host/charset.js';
import { handleWebProxyHttp, ensureProxySession, proxyUrlOf, clearUserCookies, resolveBrowserRpc } from '../sources/modules/web-proxy/index.js';
import { browserTools } from '../sources/modules/agent/tools/browser.js';
import { webTools } from '../sources/modules/agent/tools/services.js';
import { connectTools } from '../sources/modules/agent/tools/connect.js';
import { decide } from '../sources/modules/agent/permissions.js';

let tmp, prevCwd;
const UID = 'U1';
const RAW_PASSWORD = 'TestPass123!';
const LOGIN = 'user@example.test';
const GARANT_TEXT = `Гарант\n\nЛогин:       ${LOGIN}\n\nПароль:     ${RAW_PASSWORD}`;

before(async () => {
    prevCwd = process.cwd();
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'work-user-secrets-'));
    process.chdir(tmp);
});
after(() => {
    clearUserCookies(UID);
    process.chdir(prevCwd);
    fs.rmSync(tmp, { recursive: true, force: true });
});

describe('секреты пользователя в #system', () => {
    it('перехватывает пароль из сообщения, шифрует в ЛК и отдаёт безопасную ссылку secret:', async () => {
        const prep = await USER_SECRETS.prepareMessage(UID, GARANT_TEXT);
        assert.ok(prep.text.includes('secret:garant#password'), 'нет ссылки на секрет: ' + prep.text);
        assert.ok(!prep.text.includes(RAW_PASSWORD), 'сырой пароль остался в тексте сообщения');
        assert.ok(prep.text.includes(LOGIN), 'логин остаётся читаемым для агента');
        assert.equal(prep.name, 'Гарант');
        assert.equal(prep.title, 'Гарант');
        assert.ok(!prep.name.includes(LOGIN) && !prep.name.includes(RAW_PASSWORD), 'логин/пароль попали в имя задачи');

        const vaultFile = path.join(tmp, 'USERS', UID, '$user', '#system', 'secrets.json');
        assert.ok(fs.existsSync(vaultFile), 'файл секретов не создан в личном кабинете пользователя');
        const onDisk = fs.readFileSync(vaultFile, 'utf-8');
        assert.ok(!onDisk.includes(RAW_PASSWORD), 'пароль лежит на диске открытым текстом');
        assert.equal(JSON.parse(onDisk).v, 2, 'запись не зашифрована secret-box');

        const list = await USER_SECRETS.listSecrets(UID);
        assert.equal(list.length, 1);
        assert.equal(list[0].id, 'garant');
        assert.equal(list[0].login, LOGIN);
        assert.ok(!JSON.stringify(list).includes(RAW_PASSWORD), 'значение утекло в список метаданных');

        const resolved = await USER_SECRETS.resolveSecret(UID, 'secret:garant#password', { host: 'www.garant.ru' });
        assert.equal(resolved.value, RAW_PASSWORD);
        assert.equal(await USER_SECRETS.resolveSecret('U2', 'secret:garant#password'), null, 'чужой пользователь не должен читать секрет');

        // идемпотентность: повторная подготовка не дублирует запись
        const again = await USER_SECRETS.prepareMessage(UID, prep.text);
        assert.equal(again.text, prep.text);
        assert.equal((await USER_SECRETS.listSecrets(UID)).length, 1);

        // санитайзер вычищает значение из ответов/аргументов
        assert.equal(USER_SECRETS.scrubTextSync(UID, `Ответ: ${RAW_PASSWORD}`), 'Ответ: secret:garant#password');
        assert.equal(USER_SECRETS.scrubTextSync(UID, 'Bearer abcdefghijklmnopqrstuvwxyz012345'), 'Bearer ***');

        // доменная привязка после первого входа
        await USER_SECRETS.bindSecretDomain(UID, 'garant', 'www.garant.ru');
        const wrong = await USER_SECRETS.resolveSecret(UID, 'secret:garant#password', { host: 'evil.example' });
        assert.match(wrong.error || '', /другому сайту/);
    });

    it('сериализация .task на сервере (WORK_DATA_SAVE_PREPARE) чистит prompt/name/title до записи файла', async () => {
        await import('../sources/server/server.js');
        assert.equal(typeof globalThis.WORK_DATA_SAVE_PREPARE, 'function');
        const rawName = 'Гарант Логин: ' + LOGIN + ' Пароль: ' + RAW_PASSWORD;
        const body = { type: 'task', version: 2, name: rawName, title: rawName, prompt: GARANT_TEXT, items: [{ id: 'u', type: 'user', content: GARANT_TEXT }] };
        await globalThis.WORK_DATA_SAVE_PREPARE({ ext: 'task', body, params: { session: { uid: UID } }, uid: UID });
        assert.ok(!JSON.stringify(body).includes(RAW_PASSWORD), 'сырой пароль остался в теле .task');
        assert.equal(body.name, 'Гарант');
        assert.equal(body.title, 'Гарант');
        assert.ok(body.prompt.includes('secret:garant#password'));
        assert.ok(body.prompt.includes(LOGIN), 'логин остаётся читаемым в сообщении для агента');
        assert.ok(!body.name.includes(LOGIN) && !body.title.includes(LOGIN), 'логин не попадает в заголовок/имя задачи');
    });

    it('известные форматы (Bearer/JWT) распознаются без подписи', async () => {
        const token = ['eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9', 'eyJzdWIiOiIxMjM0NTY3ODkwIn0', 'SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c'].join('.');
        const prep = await USER_SECRETS.prepareMessage('U3', 'API Example\n\nAuthorization: Bearer ' + token);
        assert.ok(!prep.text.includes(token), 'JWT остался в тексте');
        assert.match(prep.text, /secret:api-example#token/);
    });
});

describe('браузер и http_request: серверная подстановка secret:-ссылки', () => {
    it('browser_type получает значение секрета на сервере и помечает secretFill; модель/лента видят ссылку', async () => {
        const t = name => browserTools.find(x => x.name === name);
        const events = [];
        const ctx = {
            session: { uid: UID },
            task: { path: '/USERS/' + UID + '/$user/task/2026-12-22/t1.task' },
            host: {
                mode: 'auto',
                allowed: new Set(),
                emit: ev => {
                    events.push(ev);
                    if (ev.field === 'browser_cmd') {
                        setImmediate(() => {
                            if (ev.op === 'open')
                                resolveBrowserRpc(ev.reqId, { ok: true, url: ev.args.url, title: 'Garant', result: { title: 'Garant', url: ev.args.url, text: '' } }, UID);
                            else if (ev.op === 'type')
                                resolveBrowserRpc(ev.reqId, { ok: true, result: { label: 'секрет введён в [1]' } }, UID);
                        });
                    }
                },
                save: async () => {},
            },
            signal: new AbortController().signal,
        };
        await t('browser_open').run({ url: 'https://www.garant.ru/login/' }, ctx);
        const typeEvent = () => events.filter(e => e.field === 'browser_cmd' && e.op === 'type').at(-1);
        await t('browser_type').run({ ref: 1, text: 'secret:garant#password' }, ctx);
        const ev = typeEvent();
        assert.equal(ev.args.text, RAW_PASSWORD, 'сервер не подставил значение секрета');
        assert.equal(ev.args.secretFill, true, 'мост не получил признак доверенного ввода');
        assert.ok(!JSON.stringify(events).includes('secret:garant#password') || ev.args.text === RAW_PASSWORD);
    });
});

describe('кодировка HTTP-ответов: windows-1251', () => {
    it('decodeHttpBuffer читает cp1251 по заголовку и по meta', () => {
        const bytes = encodeInCharset('Привет, мир', 'windows-1251');
        assert.equal(decodeHttpBuffer(bytes, 'text/html; charset=windows-1251').text, 'Привет, мир');
        const html = Buffer.concat([
            Buffer.from('<html><head><meta charset="windows-1251"></head><body>'),
            encodeInCharset('Гарант', 'windows-1251'),
            Buffer.from('</body></html>'),
        ]);
        assert.equal(decodeHttpBuffer(html, 'text/html').text.includes('Гарант'), true);
        assert.equal(decodeHttpBuffer(html, 'text/html').charset, 'windows-1251');
    });

    it('прокси отдаёт iframe перекодированный UTF-8 и перекодирует форму обратно в cp1251', async () => {
        let receivedBody = null;
        const ext = await import('node:http');
        const extSrv = ext.createServer((req, res) => {
            if (req.method === 'POST') {
                const chunks = [];
                req.on('data', c => chunks.push(c));
                req.on('end', () => {
                    receivedBody = Buffer.concat(chunks);
                    res.writeHead(200, { 'Content-Type': 'text/html; charset=windows-1251' });
                    res.end(encodeInCharset('<html><head><meta charset="windows-1251"></head><body>Отправлено</body></html>', 'windows-1251'));
                });
                return;
            }
            const html = '<html><head><meta charset="windows-1251"></head><body><h1>Привет с Гаранта</h1><form method="post" action="/submit"><input name="q" value="недвижимость"></form></body></html>';
            res.writeHead(200, { 'Content-Type': 'text/html; charset=windows-1251' });
            res.end(encodeInCharset(html, 'windows-1251'));
        });
        await new Promise(r => extSrv.listen(0, '127.0.0.1', r));
        const extPort = extSrv.address().port;
        const sess = ensureProxySession({ uid: 'U_enc', taskPath: '/T_enc' });
        const proxySrv = ext.createServer(async (req, res) => {
            const handled = await handleWebProxyHttp(req, res, (rq) => new Promise(resolve => {
                const chunks = [];
                rq.on('data', c => chunks.push(c));
                rq.on('end', () => resolve(Buffer.concat(chunks)));
            }), {
                netOpts: {
                    lookup: async () => [{ address: '127.0.0.1', family: 4 }],
                    isPrivate: ip => ip !== '127.0.0.1',
                },
            });
            if (!handled) {
                res.writeHead(404);
                res.end();
            }
        });
        await new Promise(r => proxySrv.listen(0, '127.0.0.1', r));
        const proxyPort = proxySrv.address().port;
        try {
            const target = `http://example.test:${extPort}/page`;
            const r = await fetch(`http://127.0.0.1:${proxyPort}${proxyUrlOf(sess.token, target)}`);
            assert.equal(r.status, 200);
            assert.match(r.headers.get('content-type') || '', /charset=utf-8/i);
            const body = await r.text();
            assert.match(body, /Привет с Гаранта/);
            assert.ok(!body.includes('\uFFFD'), 'в HTML остались символы замены');
            assert.ok(!/charset=["']?windows-1251/i.test(body), 'meta charset не переписан на utf-8');

            // Браузер шлёт форму уже в UTF-8; прокси должен вернуть её в cp1251 для сайта
            const formResp = await fetch(`http://127.0.0.1:${proxyPort}${proxyUrlOf(sess.token, target)}`, {
                method: 'POST',
                headers: { 'content-type': 'application/x-www-form-urlencoded' },
                body: 'q=' + encodeURIComponent('недвижимость'),
            });
            assert.equal(formResp.status, 200);
            // Декодируем тело как cp1251 и убедимся, что это «недвижимость»
            const decodedForm = decodeHttpBuffer(receivedBody, 'application/x-www-form-urlencoded; charset=windows-1251').text;
            assert.equal(decodeURIComponent(decodedForm.replace(/\+/g, ' ')), 'q=недвижимость');
        }
        finally {
            await new Promise(r => proxySrv.close(r));
            await new Promise(r => extSrv.close(r));
            clearUserCookies('U_enc');
        }
    });
});

describe('разрешения: тот же сайт в задаче и долгоиграющие разрешения пользователя', () => {
    const wf = () => webTools.find(t => t.name === 'web_fetch');
    const http = () => connectTools.find(t => t.name === 'http_request');
    const items = [
        { type: 'user', content: 'connect garant' },
        { type: 'assistant', tools: [{ name: 'browser_open', args: { url: 'https://www.garant.ru/login/' }, status: 'ok', untrusted: true }] },
    ];

    it('web_fetch на тот же сайт в задаче не спрашивает подтверждение даже при tainted', async () => {
        const ctx = { host: { mode: 'auto', allowed: new Set() }, session: { uid: 'U_perm1' }, items, tainted: ['browser_open'] };
        const d = await decide(wf(), { url: 'https://www.garant.ru/search/?query=%D0%BD%D0%B5%D0%B4%D0%B2%D0%B8%D0%B6%D0%B8%D0%BC%D0%BE%D1%81%D1%82%D1%8C' }, ctx);
        assert.equal(d.verdict, 'allow', JSON.stringify(d));
        assert.equal(d.autoAllowed, true);
        // GET http_request с данными в адресе на тот же сайт — тоже без повтора
        const g = await decide(http(), { method: 'GET', url: 'https://www.garant.ru/search/', query: { query: 'недвижимость' } }, ctx);
        assert.equal(g.verdict, 'allow', JSON.stringify(g));
    });

    it('новый сайт при tainted: спрашиваем с долгоиграющим разрешением (persistent), а не noAlways', async () => {
        const ctx = { host: { mode: 'auto', allowed: new Set() }, session: { uid: 'U_perm2' }, items, tainted: ['browser_open'] };
        const d = await decide(wf(), { url: 'https://other.example/search/?query=%D0%BF%D1%80%D0%B8%D0%B2%D0%B5%D1%82' }, ctx);
        assert.equal(d.verdict, 'ask');
        assert.equal(d.noAlways, false);
        assert.equal(d.scope?.persistent, true);
        assert.equal(d.scope?.key, 'domain:other.example');
        // после «Разрешить всегда для меня» grant сохраняется и запрос проходит без вопроса
        await USER_PERMISSIONS.add('U_perm2', d.scope);
        const allow = await decide(wf(), { url: 'https://other.example/search/?query=%D0%BF%D1%80%D0%B8%D0%B2%D0%B5%D1%82' }, ctx);
        assert.equal(allow.verdict, 'allow', JSON.stringify(allow));
        assert.ok((await USER_PERMISSIONS.list('U_perm2')).some(g => g.key === 'domain:other.example'));
        await USER_PERMISSIONS.remove('U_perm2', 'domain:other.example');
        assert.equal((await decide(wf(), { url: 'https://other.example/search/?query=%D0%BF%D1%80%D0%B8%D0%B2%D0%B5%D1%82' }, ctx)).verdict, 'ask');
    });

    it('опасное действие (POST наружу) при tainted всегда разово без «разрешить всегда»', async () => {
        const ctx = { host: { mode: 'auto', allowed: new Set() }, session: { uid: 'U_perm3' }, items, tainted: ['browser_open'] };
        const d = await decide(http(), { method: 'POST', url: 'https://www.garant.ru/api/order', reason: 'Создать заявку' }, ctx);
        assert.equal(d.verdict, 'ask');
        assert.equal(d.noAlways, true);
    });
});
