/**
 * Плагин «Звонки»: активный корневой плагин отдаёт клиентский вход, действие шапки формы,
 * серверные методы точки с уровнем `call` и тип файла `.call` (превью/триггер).
 */
import '../sources/reactor.js';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { $server } from '../sources/server/server.js';
import { resolveMember, LEVEL } from '../sources/server/access/gateway.js';
import { closeIndexDb } from '../sources/host/index-db.js';

const ROOT = path.resolve(import.meta.dirname, '..');
let tmp, prevCwd;

function write(rel, content) {
    const full = path.join(tmp, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, 'utf-8');
}
function copy(rel) {
    write(rel, fs.readFileSync(path.join(ROOT, rel), 'utf-8'));
}
function copyDir(rel) {
    fs.cpSync(path.join(ROOT, rel), path.join(tmp, rel), { recursive: true });
}

before(async () => {
    prevCwd = process.cwd();
    tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'work-calls-plugin-'));
    write('$server/class.js', `export default { label: 'WORK', isServer: true, isSystem: true, users: '/USERS', '#security': { BOSS: 'u_root' } }`);
    copyDir('$server/$folder');
    copyDir('PLUGINS/Calls');
    copyDir('PLUGINS/$domain');
    for (const u of ['u_root', 'u_boss', 'u_self'])
        write(`USERS/${u}/$user/class.js`, `export default { label: '${u}' }`);
    write('PROJ/$project/class.js', `export default { label: 'Проект', '#security': { BOSS: 'u_boss' } }`);
    write('PROJ/sample.call', JSON.stringify({ type: 'offer', user: 'u_self', receivers: ['u_boss'] }));
    process.chdir(tmp);
    globalThis.WORK = new $server();
    await globalThis.WORK.init;
});

after(async () => {
    await new Promise(r => setTimeout(r, 100));
    closeIndexDb();
    process.chdir(prevCwd);
    try { await fsp.rm(tmp, { recursive: true, force: true }); } catch { /* windows */ }
});

const asRoot = { session: { uid: 'u_root' } };

describe('Плагин «Звонки» в WORK', () => {
    it('клиентский вход и действие шапки формы объявлены и доступны клиенту', async () => {
        for (const method of ['plugin_clients', 'plugin_actions']) {
            const member = resolveMember(globalThis.WORK, method);
            assert.ok(member, `${method} доступен через шлюз`);
            assert.equal(member.level, LEVEL.AUTH, `${method} требует только вошедшего субъекта`);
        }
        const clients = await globalThis.WORK.plugin_clients(asRoot);
        const calls = clients.find(c => c.id === 'Calls');
        assert.ok(calls, 'активный плагин Calls отдаёт клиентский вход');
        assert.equal(calls.url, '/PLUGINS/Calls/~/client.js');
        const clientFile = await globalThis.WORK.get_item('/PLUGINS/Calls/~/client.js');
        assert.ok(clientFile, 'client.js доступен через ~ метапапку плагина');
        const fileInLib = await globalThis.WORK.get_item('/PLUGINS/Calls/~/lib/call.js');
        assert.ok(fileInLib, 'lib/call.js плагина доступен через ~');
        const actions = await globalThis.WORK.plugin_actions({ ...asRoot, surface: 'form-header' });
        const callAction = actions.find(a => a.id === 'calls.call');
        assert.ok(callAction, 'действие calls.call объявлено для шапки формы');
        assert.equal(callAction.icon, 'communication:call');
        assert.equal(callAction.pluginPath, '/PLUGINS/Calls');
    });

    it('серверные методы точки приходят из плагина с уровнем доступа call', async () => {
        const proj = await globalThis.WORK.get_item('/PROJ');
        for (const name of ['call_signal', 'call_stream_write', 'call_stream_close', 'call_candidates']) {
            assert.equal(typeof proj[name], 'function', `${name} объявлен плагином на точке`);
            const member = resolveMember(proj, name);
            assert.ok(member, `${name} виден шлюзу`);
            assert.equal(member.level, LEVEL.CALL, `${name} имеет уровень call`);
        }
        assert.equal(proj.DATA?.ACCESS?.call_signal, 'call');
    });

    it('тип .call и триггер on_save приходят из ветки плагина', async () => {
        const file = await globalThis.WORK.get_item('/PROJ/sample.call');
        assert.ok(file, 'файл .call найден');
        assert.equal(file.icon, 'communication:call', 'иконка типа .call из плагина');
        const preview = await globalThis.WORK.get_item('/PROJ/sample.call/~/handlers/preview');
        assert.ok(preview, 'превью .call доступно из плагина');
        const triggers = await file._triggers;
        assert.equal(typeof triggers?.on_save?.execute, 'function', 'триггер on_save .call подключён из плагина');
    });

    it('при выключенном плагине методы и клиентский вход недоступны, данные сохраняются', async () => {
        const cls = path.join(tmp, 'PLUGINS/Calls/$plugin/class.js');
        const raw = fs.readFileSync(cls, 'utf-8');
        fs.writeFileSync(cls, raw.replace('export default {', 'export default {\n    disabled: true,'), 'utf-8');
        const { resetPluginLayersCache } = await import('../sources/server/class/plugin-layers.js');
        resetPluginLayersCache();
        try {
            globalThis.WORK = new $server();
            await globalThis.WORK.init;
            const proj = await globalThis.WORK.get_item('/PROJ');
            assert.equal(typeof proj.call_signal, 'undefined', 'выключенный плагин не добавляет call_signal');
            const clients = await globalThis.WORK.plugin_clients(asRoot);
            assert.equal(clients.some(c => c.id === 'Calls'), false, 'выключенный плагин не отдаёт клиентский вход');
            const file = await globalThis.WORK.get_item('/PROJ/sample.call');
            assert.ok(file, 'файл .call остаётся на диске');
        }
        finally {
            fs.writeFileSync(cls, raw, 'utf-8');
            resetPluginLayersCache();
            globalThis.WORK = new $server();
            await globalThis.WORK.init;
        }
    });
});
