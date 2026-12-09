/**
 * Прод-стартап http-сервера (startServers, http-server.js): слушает порт из WORK_PORT,
 * отдаёт запросы, останавливается. WORK_PORT подбирается до импорта движка (свободный порт).
 */
import net from 'node:net';

const free = await new Promise(res => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
        const port = s.address().port;
        s.close(() => res(port));
    });
});
process.env.WORK_PORT = String(free);

await import('../sources/reactor.js');
const { $server } = await import('../sources/server/server.js');
const { createRequestHandler, startServers, shouldAutoOpenBrowser } = await import('../sources/host/http-server.js');
const { describe, it, before, after } = await import('node:test');
const assert = (await import('node:assert/strict')).default;
const fs = (await import('node:fs')).default;
const fsp = (await import('node:fs/promises')).default;
const os = (await import('node:os')).default;
const path = (await import('node:path')).default;

let tmp, prevCwd, httpServer;

function write(rel, content) {
    const full = path.join(tmp, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, 'utf-8');
}

before(async () => {
    prevCwd = process.cwd();
    tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'work-http-'));
    write('$server/class.js', `export default { label: 'HTTPSTART', '#security': { BOSS: ['U1'] } }`);
    write('$server/$folder/class.js', `export default {}`);
    write('$server/$folder/$class/class.js', `export default {}`);
    write('$server/$folder/$file/class.js', `export default {}`);
    write('$server/$folder/$file/$md/class.js', `export default {}`);
    process.chdir(tmp);
    globalThis.WORK = new $server();
    ({ httpServer } = startServers(createRequestHandler()));
    await new Promise((res, rej) => {
        httpServer.on('listening', res);
        httpServer.on('error', rej);
    });
});

after(async () => {
    await new Promise(r => httpServer?.close(r));
    process.chdir(prevCwd);
    try { await fsp.rm(tmp, { recursive: true, force: true }); } catch { /* занято */ }
});

describe('startServers', () => {
    it('поднимает сервер на WORK_PORT и отвечает: корень — редирект, отсутствие — ошибка', async () => {
        const base = 'http://127.0.0.1:' + free + '/';
        const root = await fetch(base, { redirect: 'manual' });
        assert.equal(root.status, 302, 'корень отвечает редиректом на главную');
        assert.match(root.headers.get('location') || '', /index\.html/);
        await root.text();
        const nope = await fetch(base + 'nope');
        assert.equal(nope.status, 400, nope.status + '');
        assert.match(await nope.text(), /not found/);
        const nopeTilde = await fetch(base + '~/handlers/pages/form/missing/~/class.js');
        assert.equal(nopeTilde.status, 400, 'неразрешимый ~/... не должен отдавать 200 application/json');
        assert.match(await nopeTilde.text(), /not found/);
    });

    it('shouldAutoOpenBrowser: выключен по умолчанию и в тестах, включается только явно (WORK_OPEN_BROWSER=1 или --open)', () => {
        assert.equal(shouldAutoOpenBrowser({}, [], ['node', 'run.mjs']), false);
        assert.equal(shouldAutoOpenBrowser({ WORK_OPEN_BROWSER: '1' }, [], ['node', 'run.mjs']), true);
        assert.equal(shouldAutoOpenBrowser({}, [], ['node', 'run.mjs', '--open']), true);
        assert.equal(shouldAutoOpenBrowser({ WORK_OPEN_BROWSER: '1' }, ['--test'], ['node', 'tests/http-start.test.js']), false);
    });

    it('скачивание (?download) файла с кириллическим именем и execute() в handlers/methods/download', async () => {
        write('Аудит_бухучета_ООО_Восток.md', '# Аудит\nТест скачивания');
        globalThis.WORK.reset();
        const sess = $server.get_session();
        sess.uid = 'U1';
        sess.principal = { kind: 'user', id: 'U1' };
        const base = 'http://127.0.0.1:' + free + '/';
        const res = await fetch(base + encodeURIComponent('Аудит_бухучета_ООО_Восток.md') + '?download', {
            headers: { Cookie: 'ssid=' + sess.ssid },
        });
        const body = await res.text();
        assert.equal(res.status, 200, body);
        const cd = res.headers.get('content-disposition') || '';
        assert.match(cd, /^attachment; filename="[^"]+"; filename\*=UTF-8''/);
        assert.ok(cd.includes(encodeURIComponent('Аудит_бухучета_ООО_Восток.md')), 'UTF-8 имя в Content-Disposition');
        assert.equal(body, '# Аудит\nТест скачивания');

        const dlMod = (await import('../$server/$folder/$file/handlers/methods/download/$handler/class.js')).default;
        assert.equal(typeof dlMod.execute, 'function');
        let called = 0;
        dlMod.execute.call({ $context: { download: () => { called++; } } });
        assert.equal(called, 1);
    });
});
