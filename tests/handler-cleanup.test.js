/**
 * Регрессии очистки пустых `$handler`:
 *  - `update_from_archive` удаляет опустевшие после синхронизации каталоги кода;
 *  - `folder.handlers()` не показывает `$handler` без `class.js` и без вложенных обработчиков.
 */
import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import AdmZip from 'adm-zip';

import '../sources/reactor.js';
import '../sources/server/index.js';
import { $server } from '../sources/server/server.js';
import { CLASS_ARCHIVE_MANIFEST } from '../sources/server/class/archive.js';

const tmpDirs = [];

function makeTempRoot(prefix) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tmpDirs.push(dir);
    return dir;
}

function writeFile(root, rel, content) {
    const full = path.join(root, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, 'utf-8');
}

async function withWorkRoot(dir, fn) {
    const prevCwd = process.cwd();
    const prevWork = globalThis.WORK;
    process.chdir(dir);
    const srv = new $server(dir);
    globalThis.WORK = srv;
    await srv.init;
    try {
        return await fn(srv);
    }
    finally {
        process.chdir(prevCwd);
        if (prevWork === undefined)
            delete globalThis.WORK;
        else
            globalThis.WORK = prevWork;
    }
}

after(() => {
    for (const dir of tmpDirs) {
        try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
});

describe('очистка пустых $handler', () => {
    it('update_from_archive удаляет опустевшие каталоги $handler и их пустых родителей', async () => {
        const dir = makeTempRoot('work-archive-prune-');
        writeFile(dir, '$server/class.js', `export default { label: 'WORK', '#security': { BOSS: 'boss' } }`);
        writeFile(dir, '$server/$folder/class.js', `export default {}`);
        writeFile(dir, '$server/$folder/$file/class.js', `export default {}`);
        writeFile(dir, '$server/$folder/$class/class.js', `export default { label: 'Класс' }`);
        writeFile(dir, '$server/$folder/$class/$plugin/class.js', `export default { label: 'Плагин', allowTypes: '$catalog' }`);
        writeFile(dir, 'USERS/$domain/class.js', `export default { label: 'Пользователи', usersContainer: true }`);
        writeFile(dir, 'USERS/boss/$user/class.js', `export default { label: 'Босс' }`);
        writeFile(dir, 'PLUGINS/$domain/class.js', `export default { label: 'Плагины', allowTypes: '$plugin' }`);
        writeFile(dir, 'PLUGINS/DemoPlug/$plugin/class.js', `export default { label: 'Demo', version: '1.0.0' }`);
        writeFile(dir, 'PLUGINS/DemoPlug/$plugin/handlers/pages/form/old/$handler/class.js', `export default {}`);
        writeFile(dir, 'PLUGINS/DemoPlug/$plugin/handlers/pages/form/keep/$handler/class.js', `export default {}`);
        writeFile(dir, 'PLUGINS/DemoPlug/$plugin/handlers/methods/legacy/$handler/class.js', `export default {}`);

        await withWorkRoot(dir, async (srv) => {
            const plugin = await srv.get_item('/PLUGINS/DemoPlug');
            assert.ok(plugin, 'плагин доступен');

            const zip = new AdmZip();
            zip.addFile(CLASS_ARCHIVE_MANIFEST, Buffer.from(JSON.stringify({
                format: 'work-class-archive', version: 1, type: '$plugin', id: 'DemoPlug', classVersion: '2.0.0',
            }), 'utf-8'));
            zip.addFile('$plugin/class.js', Buffer.from(`export default { label: 'Demo v2', version: '2.0.0' }`, 'utf-8'));
            zip.addFile('$plugin/handlers/pages/form/keep/$handler/class.js', Buffer.from(`export default {}`, 'utf-8'));

            const res = await plugin.update_from_archive({ session: { uid: 'boss' }, post: zip.toBuffer() });
            assert.equal(res.ok, true);

            const pluginDir = path.join(dir, 'PLUGINS/DemoPlug/$plugin');
            assert.equal(fs.existsSync(path.join(pluginDir, 'handlers/pages/form/old')), false, 'старый $handler и его пустая папка удалены');
            assert.equal(fs.existsSync(path.join(pluginDir, 'handlers/methods/legacy')), false, 'осиротевший $handler в methods удалён');
            assert.equal(fs.existsSync(path.join(pluginDir, 'handlers/pages/form/keep/$handler/class.js')), true, 'актуальный обработчик сохранён');
            assert.equal(fs.existsSync(path.join(pluginDir, 'handlers/pages/form/keep')), true, 'непустая папка сохранена');
            assert.equal(fs.existsSync(pluginDir), true, 'корень плагина не затронут');
        });
    });

    it('folder.handlers не показывает пустой $handler без class.js, но оставляет рабочий', async () => {
        const dir = makeTempRoot('work-handler-filter-');
        writeFile(dir, '$server/class.js', `export default { label: 'WORK', '#security': { BOSS: 'boss' } }`);
        writeFile(dir, '$server/$folder/class.js', `export default {}`);
        writeFile(dir, '$server/$folder/$file/class.js', `export default {}`);
        writeFile(dir, '$server/$folder/$class/class.js', `export default { label: 'Класс' }`);
        writeFile(dir, '$server/$folder/handlers/pages/form/real/$handler/class.js', `export default { label: 'Рабочий', order: 10 }`);
        fs.mkdirSync(path.join(dir, '$server/$folder/handlers/pages/form/empty/$handler'), { recursive: true });

        await withWorkRoot(dir, async (srv) => {
            const tree = await srv.handlers({ path: '//form', role: 'BOSS' });
            const ids = [];
            const walk = (node) => {
                if (!node) return;
                if (node.id) ids.push(node.id);
                for (const child of node.items || []) walk(child);
            };
            walk(tree);
            assert.ok(ids.includes('real'), 'рабочий $handler с class.js виден');
            assert.equal(ids.includes('empty'), false, 'пустой $handler без class.js скрыт');
        });
    });
});
