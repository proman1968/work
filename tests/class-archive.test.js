import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import AdmZip from 'adm-zip';

import '../sources/reactor.js';
import '../sources/server/index.js';
import { $server } from '../sources/server/server.js';
import { $class } from '../sources/server/class.js';
import { CLASS_ARCHIVE_MANIFEST } from '../sources/server/class/archive.js';

const tmpDirs = [];
function makeTmpTree() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'work-archive-'));
    tmpDirs.push(dir);
    const w = (rel, content) => {
        const p = path.join(dir, rel);
        fs.mkdirSync(path.dirname(p), { recursive: true });
        fs.writeFileSync(p, content, 'utf-8');
    };
    w('$server/class.js', `export default { label: 'WORK', '#security': { BOSS: 'boss' } }`);
    w('$server/$folder/class.js', `export default {}`);
    w('$server/$folder/$file/class.js', `export default {}`);
    w('$server/$folder/$class/class.js', `export default { label: 'Класс' }`);
    w('$server/$folder/$class/$plugin/class.js', `export default { label: 'Плагин', allowTypes: '$catalog' }`);
    w('$server/$folder/$class/$structure/class.js', `export default { label: 'Структура', isStructure: true }`);
    w('$server/$folder/$class/$structure/$project/class.js', `export default { label: 'Проект', isProject: true, isStructure: true }`);
    w('$server/$folder/$class/$data/class.js', `export default { label: 'Данные', objects: true }`);
    w('$server/$folder/$class/$data/$catalog/class.js', `export default { label: 'Справочник', objects: true }`);
    w('$server/$folder/$class/$domain/class.js', `export default { label: 'Домен' }`);

    w('USERS/$domain/class.js', `export default { label: 'Пользователи', usersContainer: true }`);
    w('USERS/boss/$user/class.js', `export default { label: 'Босс' }`);
    w('USERS/projBoss/$user/class.js', `export default { label: 'Босс проекта' }`);
    w('USERS/deputy/$user/class.js', `export default { label: 'Заместитель' }`);
    w('USERS/user1/$user/class.js', `export default { label: 'Сотрудник' }`);

    w('PLUGINS/$domain/class.js', `export default { label: 'Плагины', allowTypes: '$plugin', groupByCategory: true }`);
    w('PLUGINS/DemoPlug/$plugin/class.js', `export default { label: 'Демо-плагин', category: 'Тест', version: '1.2.3' }`);
    w('PLUGINS/DemoPlug/$plugin/readme.md', '# DemoPlug v1');
    w('PLUGINS/DemoPlug/$plugin/#system/token.txt', 'SECRET-XYZ-123');
    w('PLUGINS/DemoPlug/$plugin/ai/memory.md', 'LOCAL-MEMORY-KEEP');
    w('PLUGINS/DemoPlug/$plugin/old-handler.txt', 'will-be-removed');

    w('PROJECTS/$domain/class.js', `export default { label: 'Проекты', allowTypes: '$project' }`);
    w('PROJECTS/ProjA/$project/class.js', `export default { label: 'Проект А', '#security': { BOSS: 'projBoss' } }`);
    w('PROJECTS/ProjA/$project/#system/delegations.json', JSON.stringify([
        { id: 'deleg-deputy', user: 'deputy', by: 'projBoss', createdAt: 1 },
    ], null, 2));
    w('PROJECTS/ProjA/PLUGINS/$domain/class.js', `export default { label: 'Плагины', allowTypes: '$plugin' }`);
    w('PROJECTS/ProjA/PLUGINS/LocalPlug/$plugin/class.js', `export default { label: 'Локальный плагин' }`);
    return dir;
}

after(() => {
    for (const d of tmpDirs) {
        try { fs.rmSync(d, { recursive: true, force: true }); } catch {}
    }
});

describe('Универсальный export / update / create_from_archive на $class', () => {
    it('export_class доступен только реальному боссу (без DELEGATE), формирует <type>-<name>.zip и шифрует #secret паролем', async () => {
        const dir = makeTmpTree();
        const prevCwd = process.cwd();
        const prevWork = globalThis.WORK;
        process.chdir(dir);
        const srv = new $server(dir);
        globalThis.WORK = srv;
        await srv.init;
        try {
            const projPlug = await srv.get_item('/PROJECTS/ProjA/PLUGINS/LocalPlug');
            assert.ok(projPlug);

            // Обычный пользователь и DELEGATE не могут экспортировать
            await assert.rejects(
                () => projPlug.export_class({ session: { uid: 'user1' } }),
                /Доступ запрещён/
            );
            await assert.rejects(
                () => projPlug.export_class({ session: { uid: 'deputy' } }),
                /боссу/
            );

            // Реальный босс проекта может экспортировать
            const projParams = { session: { uid: 'projBoss' } };
            const projBuf = await projPlug.export_class(projParams);
            assert.ok(Buffer.isBuffer(projBuf));
            assert.equal(projParams.filename, 'LocalPlug-nosecrets.$plugin');

            // Босс корня экспортирует /PLUGINS/DemoPlug с секретами под паролем (и версией в имени)
            const demoPlug = await srv.get_item('/PLUGINS/DemoPlug');
            const rootParams = { session: { uid: 'boss' }, includeSecrets: true, secretPassword: 'mypassword' };
            const demoBuf = await demoPlug.export_class(rootParams);
            assert.equal(rootParams.filename, 'DemoPlug-v1.2.3-secrets.$plugin');

            const zip = new AdmZip(demoBuf);
            const names = zip.getEntries().map(e => e.entryName);
            assert.ok(names.includes(CLASS_ARCHIVE_MANIFEST));
            assert.ok(names.includes('.work-secrets.enc'));
            // Секреты в открытом виде не должны попасть в архив
            assert.ok(!names.some(n => n.includes('#secret/')));
        }
        finally {
            process.chdir(prevCwd);
            globalThis.WORK = prevWork;
        }
    });

    it('create_from_archive проверяет тип из манифеста (даже если файл переименован) и allowed_child_types', async () => {
        const dir = makeTmpTree();
        const prevCwd = process.cwd();
        const prevWork = globalThis.WORK;
        process.chdir(dir);
        const srv = new $server(dir);
        globalThis.WORK = srv;
        await srv.init;
        try {
            const demoPlug = await srv.get_item('/PLUGINS/DemoPlug');
            const buf = await demoPlug.export_class({
                session: { uid: 'boss' },
                includeSecrets: true,
                secretPassword: 'pw1',
            });

            // В /PROJECTS нельзя создать $plugin (там допустим только $project)
            const projs = await srv.get_item('/PROJECTS');
            await assert.rejects(
                () => projs.create_from_archive({ session: { uid: 'boss' }, post: buf, filename: 'renamed (1).zip' }),
                /нельзя создать тип \$plugin/
            );

            // В /PLUGINS можно создать новый $plugin под другим именем и с расшифровкой секретов
            const plugins = await srv.get_item('/PLUGINS');
            // С неверным паролем — ошибка
            await assert.rejects(
                () => plugins.create_from_archive({
                    session: { uid: 'boss' },
                    post: buf,
                    name: 'ClonedPlug',
                    applySecrets: true,
                    secretPassword: 'wrong',
                }),
                /Неверный пароль/
            );

            const res = await plugins.create_from_archive({
                session: { uid: 'boss' },
                post: buf,
                filename: '$plugin-DemoPlug (1).zip',
                name: 'ClonedPlug',
                applySecrets: true,
                secretPassword: 'pw1',
            });
            assert.equal(res.ok, true);
            assert.equal(res.id, 'ClonedPlug');
            assert.equal(fs.readFileSync(path.join(dir, 'PLUGINS/ClonedPlug/$plugin/#system/token.txt'), 'utf-8'), 'SECRET-XYZ-123');
        }
        finally {
            process.chdir(prevCwd);
            globalThis.WORK = prevWork;
        }
    });

    it('update_from_archive синхронизирует код, сохраняет #secret/memory.md и блокирует handlers/ ниже корня не-рут-боссу', async () => {
        const dir = makeTmpTree();
        const prevCwd = process.cwd();
        const prevWork = globalThis.WORK;
        process.chdir(dir);
        const srv = new $server(dir);
        globalThis.WORK = srv;
        await srv.init;
        try {
            // Соберём архив с обновлённым readme и новым файлом (и без old-handler.txt)
            const zip = new AdmZip();
            zip.addFile(CLASS_ARCHIVE_MANIFEST, Buffer.from(JSON.stringify({
                format: 'work-class-archive', version: 1, type: '$plugin', id: 'DemoPlug', classVersion: '2.0.0',
            }), 'utf-8'));
            zip.addFile('$plugin/class.js', Buffer.from(`export default { label: 'Демо-плагин v2', category: 'Тест', version: '2.0.0' }`, 'utf-8'));
            zip.addFile('$plugin/readme.md', Buffer.from('# DemoPlug v2', 'utf-8'));
            const buf = zip.toBuffer();

            const demoPlug = await srv.get_item('/PLUGINS/DemoPlug');
            const updRes = await demoPlug.update_from_archive({ session: { uid: 'boss' }, post: buf });
            assert.equal(updRes.ok, true);
            assert.equal(fs.readFileSync(path.join(dir, 'PLUGINS/DemoPlug/$plugin/readme.md'), 'utf-8'), '# DemoPlug v2');
            // Старый файл кода удалён
            assert.equal(fs.existsSync(path.join(dir, 'PLUGINS/DemoPlug/$plugin/old-handler.txt')), false);
            // Локальные секреты и память сохранены
            assert.equal(fs.readFileSync(path.join(dir, 'PLUGINS/DemoPlug/$plugin/#system/token.txt'), 'utf-8'), 'SECRET-XYZ-123');
            assert.equal(fs.readFileSync(path.join(dir, 'PLUGINS/DemoPlug/$plugin/ai/memory.md'), 'utf-8'), 'LOCAL-MEMORY-KEEP');

            // Архив с handlers/ ниже корня босс проекта загрузить не может, а босс корня — может
            const zipWithHandler = new AdmZip();
            zipWithHandler.addFile(CLASS_ARCHIVE_MANIFEST, Buffer.from(JSON.stringify({
                format: 'work-class-archive', version: 1, type: '$plugin', id: 'LocalPlug',
            }), 'utf-8'));
            zipWithHandler.addFile('$plugin/class.js', Buffer.from(`export default { label: 'Локальный плагин' }`, 'utf-8'));
            zipWithHandler.addFile('$plugin/handlers/methods/test/$handler/class.js', Buffer.from(`export default {}`, 'utf-8'));
            const handlerBuf = zipWithHandler.toBuffer();

            const localPlug = await srv.get_item('/PROJECTS/ProjA/PLUGINS/LocalPlug');
            await assert.rejects(
                () => localPlug.update_from_archive({ session: { uid: 'projBoss' }, post: handlerBuf }),
                /боссу корня/
            );
            const rootRes = await localPlug.update_from_archive({ session: { uid: 'boss' }, post: handlerBuf });
            assert.equal(rootRes.ok, true);
        }
        finally {
            process.chdir(prevCwd);
            globalThis.WORK = prevWork;
        }
    });

    it('составной class.js: #security сохраняется в #system/class.js, не попадает в открытый class.js и load()', async () => {
        const dir = makeTmpTree();
        const prevCwd = process.cwd();
        const prevWork = globalThis.WORK;
        process.chdir(dir);
        const srv = new $server(dir);
        globalThis.WORK = srv;
        await srv.init;
        try {
            const proj = await srv.get_item('/PROJECTS/ProjA');
            await proj.save({
                session: { uid: 'boss' },
                post: `{ label: 'Проект А (обновлён)', '#security': { BOSS: 'projBoss' } }`,
            });
            const openRaw = fs.readFileSync(path.join(dir, 'PROJECTS/ProjA/$project/class.js'), 'utf-8');
            const sysRaw = fs.readFileSync(path.join(dir, 'PROJECTS/ProjA/$project/#system/class.js'), 'utf-8');
            assert.ok(!openRaw.includes('#security'), 'в открытом class.js не должно быть #security');
            assert.ok(sysRaw.includes('#security') && sysRaw.includes('projBoss'), 'в #system/class.js сохранён #security.BOSS');

            const loaded = await proj.load({ session: { uid: 'boss' } });
            assert.ok(!String(loaded).includes('#security'), 'load() отдаёт только открытый слой class.js');
            assert.equal(proj.DATA?.['#security']?.BOSS, 'projBoss', 'серверный DATA подмешивает #security из #system/class.js');
        }
        finally {
            process.chdir(prevCwd);
            globalThis.WORK = prevWork;
        }
    });
});
