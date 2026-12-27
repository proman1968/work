/**
 * Регрессия превью динамических HTML в sandbox-iframe: iframe без allow-same-origin имеет
 * opaque origin, а ODA-модули (import) требуют CORS. Публичный код фреймворка (/oda, /sources,
 * /$server) должен отдаваться с Access-Control-Allow-Origin: * БЕЗ Allow-Credentials (cookie
 * сессии не утекает, изоляция пользовательского HTML не ослабляется). Без этого превью
 * динамических HTML (dbmon и т.п.) пустое: ODA не грузится, body{visibility:hidden} не снимается.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { pathToFileURL } from 'node:url';

const ROOT = process.cwd();
const imp = rel => import(pathToFileURL(path.join(ROOT, rel)).href);
let tmp, prevCwd, srv, base;

function put(rel, content) {
    const full = path.join(tmp, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, 'utf-8');
}
function copy(rel) {
    const src = path.join(ROOT, rel);
    const dst = path.join(tmp, rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
}

before(async () => {
    prevCwd = process.cwd();
    tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'work-cors-'));
    put('$server/class.js', `export default { label: 'CORS' }`);
    put('$server/$folder/class.js', `export default {}`);
    put('$server/$folder/$class/class.js', `export default {}`);
    put('$server/$folder/$file/class.js', `export default {}`);
    // файлы фреймворка, которые запрашивает тест (отдаются как статика)
    for (const rel of ['oda/oda.js', 'oda/core/component.js', 'sources/reactor.js'])
        copy(rel);
    process.chdir(tmp);
    await imp('sources/reactor.js');
    const { $server } = await imp('sources/server/server.js');
    globalThis.WORK = new $server();
    await globalThis.WORK.init;
    const { createRequestHandler } = await imp('sources/host/http-server.js');
    srv = http.createServer(createRequestHandler());
    await new Promise(r => srv.listen(0, '127.0.0.1', r));
    base = 'http://127.0.0.1:' + srv.address().port;
});

after(async () => {
    if (srv) await new Promise(r => srv.close(r));
    try { const { closeIndexDb } = await imp('sources/host/index-db.js'); closeIndexDb(); } catch { /* ignore */ }
    process.chdir(prevCwd);
    if (tmp) await fsp.rm(tmp, { recursive: true, force: true }).catch(() => {});
});

describe('CORS публичного кода фреймворка для sandbox-превью', () => {
    it('модули /oda и /sources отдаются с ACAO:* без credentials', async () => {
        for (const p of ['/oda/oda.js', '/oda/core/component.js', '/sources/reactor.js', '/$server/class.js']) {
            const r = await fetch(base + p);
            assert.equal(r.status, 200, p + ' статус');
            assert.equal(r.headers.get('access-control-allow-origin'), '*', p + ' ACAO:*');
            assert.equal(r.headers.get('access-control-allow-credentials'), null, p + ' без credentials');
        }
    });
});
