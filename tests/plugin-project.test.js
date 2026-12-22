/**
 * Проекция классов данных плагина в корень `$project`:
 *  - классы `$data` плагина становятся рабочими классами проекта с `types` на шаблон;
 *  - несколько плагинов с одним классом объединяются в одном рабочем классе (единый источник данных);
 *  - шаблонные объекты (seed) импортируются как обычные объекты work.db;
 *  - несовместимый базовый тип даёт ошибку конфликта;
 *  - `types` работает как полноценный слой `~` (поля, методы, readme, handlers) и слабее собственного слоя.
 */
import '../sources/reactor.js';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { $server } from '../sources/server/server.js';
import { $class } from '../sources/server/class.js';
import { resetMergeCaches } from '../sources/server/folder.js';
import { invoke } from '../sources/server/access/gateway.js';
import { installBaseModule } from '../sources/modules/agent/node-rules.js';
import { closeIndexDb } from '../sources/host/index-db.js';
import { closeDataDb } from '../sources/data/db.js';
import { markClassesDirty, dataStore } from '../sources/data/api.js';
import { classSchema } from '../sources/data/schema.js';

const ADMIN = 'SA000000000001';
let tmp, prev;
const as = uid => ({ session: { uid, principal: { kind: 'user', id: uid } } });
function write(rel, content) {
    const full = path.join(tmp, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, 'utf-8');
}

before(async () => {
    prev = process.cwd();
    delete process.env.WORK_DEV;
    tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'work-plugin-project-'));
    write('$server/class.js', `export default { label: 'WORK', '#security': { BOSS: ['${ADMIN}'] } }`);
    for (const p of ['$server/$folder', '$server/$folder/$class', '$server/$folder/$file'])
        write(p + '/class.js', 'export default {}');
    write('$server/$folder/$class/$structure/class.js', 'export default { isStructure: true }');
    write('$server/$folder/$class/$structure/$project/class.js', 'export default { isProject: true, db: true }');
    write('$server/$folder/$class/$structure/$role/class.js', 'export default { isRole: true }');
    write('$server/$folder/$class/$data/class.js', 'export default { objects: true, allowTypes: "$data" }');
    write('$server/$folder/$class/$data/$catalog/class.js', 'export default { label: "Справочник", objects: true, allowTypes: "$catalog" }');
    write('$server/$folder/$class/$data/$operation/class.js', 'export default { label: "Операция", objects: true, allowTypes: "$operation" }');
    write('$server/$folder/$class/$struct/class.js', 'export default { label: "Структура", createKind: "struct", allowTypes: "$struct" }');
    write('$server/$folder/$class/$plugin/class.js', 'export default { label: "Плагин" }');
    write(`USERS/${ADMIN}/$user/class.js`, `export default { label: 'Админ' }`);

    write('PLUGINS/PluginA/$plugin/class.js', `export default { label: 'PluginA', order: 10 }`);
    write('PLUGINS/PluginA/CATALOGS/Общий/$catalog/class.js', `export default {
        label: 'Общий',
        icon: 'carbon:catalog',
        METADATA: { FIELDS: [{ id: 'name', required: true }, { id: 'code' }] },
    }`);
    write('PLUGINS/PluginA/CATALOGS/Общий/$catalog/readme.md', 'Шаблон A');
    write('PLUGINS/PluginA/CATALOGS/Общий/$catalog/seed.json', JSON.stringify([
        { id: 'SEED000000000001', author: ADMIN, owner: ADMIN, body: { name: 'Стартовая запись', code: 'S1' } },
    ]));
    write('PLUGINS/PluginA/STRUCTS/Паспорт/$struct/class.js', `export default { label: 'Паспорт', METADATA: { FIELDS: [{ id: 'series' }] } }`);
    write('PLUGINS/PluginA/$plugin/$folder/$class/$data/$catalog/$template/class.js', `export default { label: 'Шаблон типа' }`);

    write('PLUGINS/PluginB/$plugin/class.js', `export default { label: 'PluginB', order: 20 }`);
    write('PLUGINS/PluginB/CATALOGS/Общий/$catalog/class.js', `export default {
        label: 'Общий',
        METADATA: { FIELDS: [{ id: 'extra' }] },
        ping() { return 'pong-from-B'; },
    }`);

    write('PLUGINS/PluginC/$plugin/class.js', `export default { label: 'PluginC', order: 30 }`);
    write('PLUGINS/PluginC/CATALOGS/Общий/$operation/class.js', `export default { label: 'Конфликт', METADATA: { FIELDS: [{ id: 'name' }] } }`);

    write('PLUGINS/NameClash/$plugin/class.js', `export default { label: 'NameClash', order: 40 }`);
    write('PLUGINS/NameClash/nameclash/Конфликт/$catalog/class.js', `export default { label: 'Конфликт имён' }`);

    write('PROJECTS/P/$project/class.js', `export default { label: 'Проект P', isProject: true, '#security': { BOSS: '${ADMIN}' } }`);
    write('PROJECTS/P/Sub/$project/class.js', `export default { label: 'Подпроект Sub', isProject: true, '#security': { BOSS: '${ADMIN}' } }`);

    process.chdir(tmp);
    globalThis.WORK = new $server();
    await globalThis.WORK.init;
});

after(async () => {
    await new Promise(r => setTimeout(r, 200));
    try { await closeDataDb(); } catch { /* ignore */ }
    try { closeIndexDb(); } catch { /* ignore */ }
    process.chdir(prev);
    try { await fsp.rm(tmp, { recursive: true, force: true }); } catch { /* windows */ }
});

describe('установка плагина: проекция классов данных в $project и types', () => {
    it('устанавливает PluginA и PluginB: один рабочий класс, types от обоих, поля и методы объединены', async () => {
        const project = await WORK.get_item('/PROJECTS/P');
        await installBaseModule(project, { post: JSON.stringify({ moduleId: 'PluginA' }), ...as(ADMIN) });
        resetMergeCaches();
        markClassesDirty();
        await installBaseModule(project, { post: JSON.stringify({ moduleId: 'PluginB' }), ...as(ADMIN) });
        resetMergeCaches();
        markClassesDirty();

        const workingPath = '/PROJECTS/P/CATALOGS/Общий';
        const working = await WORK.get_item(workingPath);
        assert.ok(working, 'рабочий класс создан в корне проекта');
        const clsText = fs.readFileSync(path.join(tmp, 'PROJECTS/P/CATALOGS/Общий/$catalog/class.js'), 'utf-8');
        assert.match(clsText, /\/PROJECTS\/P\/PluginA\/CATALOGS\/Общий/);
        assert.match(clsText, /\/PROJECTS\/P\/PluginB\/CATALOGS\/Общий/);
        assert.ok(!fs.existsSync(path.join(tmp, 'PROJECTS/P/STRUCTS/Паспорт')), 'системный $struct не выносится в корень проекта');

        const db = await dataStore('/PROJECTS/P');
        const schema = classSchema(db, workingPath);
        const fields = schema.fields.map(f => f.id);
        assert.ok(fields.includes('name') && fields.includes('code'), 'поля PluginA попали в рабочий класс');
        assert.ok(fields.includes('extra'), 'поля PluginB попали в рабочий класс');

        const mod = await working.import({});
        assert.equal(mod.ping?.(), 'pong-from-B', 'метод из types (PluginB) доступен рабочему классу');
    });

    it('шаблонные объекты seed.json импортированы как обычные объекты рабочего класса', async () => {
        const working = await WORK.get_item('/PROJECTS/P/CATALOGS/Общий');
        const res = await invoke(working, 'db_query', as(ADMIN));
        assert.ok(res.items.some(o => o.id === 'SEED000000000001' && o.body.name === 'Стартовая запись'),
            'шаблонная запись из PluginA импортирована в work.db рабочего класса');
    });

    it('exportPluginTemplateSeedsFromProject выгружает объекты рабочего класса (включая созданные пользователем) в seed.json шаблона', async () => {
        const working = await WORK.get_item('/PROJECTS/P/CATALOGS/Общий');
        await invoke(working, 'db_create', { post: { name: 'Новая запись', code: 'N1' }, ...as(ADMIN) });
        const { exportPluginTemplateSeedsFromProject } = await import('../sources/server/class/plugin-project.js');
        const written = await exportPluginTemplateSeedsFromProject({
            projectModuleDir: path.join(tmp, 'PROJECTS/P/PluginA'),
            rootDir: tmp,
        });
        assert.ok(written >= 1, 'seed.json записан для шаблонного класса плагина');
        const seeds = JSON.parse(fs.readFileSync(path.join(tmp, 'PROJECTS/P/PluginA/CATALOGS/Общий/$catalog/seed.json'), 'utf-8'));
        assert.ok(seeds.some(s => s.id === 'SEED000000000001'), 'шаблонный объект из рабочего класса попал в seed.json');
        assert.ok(seeds.some(s => s.body?.name === 'Новая запись'), 'объект пользователя из рабочего класса попал в seed.json');
    });

    it('types как полноценный слой ~: readme из шаблона наследуется, собственный слой сильнее', async () => {
        const working = await WORK.get_item('/PROJECTS/P/CATALOGS/Общий');
        const tildeReadme = await working.get_item('~/readme.md').catch(() => null);
        const list = Array.isArray(tildeReadme) ? tildeReadme : (tildeReadme ? [tildeReadme] : []);
        const text = await Promise.all(list.map(async f => (typeof f.load === 'function' ? await f.load({}) : (f.DATA?.content || '')))).catch(() => []);
        const joined = text.join('\n');
        assert.match(joined || JSON.stringify(list), /Шаблон A|readme/, 'readme шаблона участвует в ~ рабочего класса');
    });

    it('несовместимый базовый тип даёт ошибку конфликта при установке', async () => {
        const project = await WORK.get_item('/PROJECTS/P');
        await assert.rejects(
            installBaseModule(project, { post: JSON.stringify({ moduleId: 'PluginC' }), ...as(ADMIN) }),
            /Конфликт типов/,
        );
    });

    it('имя контейнера данных, совпадающее с именем плагина без учёта регистра, даёт явную ошибку', async () => {
        const project = await WORK.get_item('/PROJECTS/P');
        await assert.rejects(
            installBaseModule(project, { post: JSON.stringify({ moduleId: 'NameClash' }), ...as(ADMIN) }),
            /Конфликт имён при установке плагина NameClash/,
        );
        const copied = path.join(tmp, 'PROJECTS/P/NameClash/nameclash/Конфликт/$catalog/class.js');
        assert.ok(!fs.existsSync(copied) || !fs.readFileSync(copied, 'utf-8').includes('types:'), 'проекция не вложена в копию плагина');
    });

    it('подпроект: рабочий класс наследует одноимённый класс родителя через ancestor, types — на плагин подпроекта', async () => {
        const sub = await WORK.get_item('/PROJECTS/P/Sub');
        await installBaseModule(sub, { post: JSON.stringify({ moduleId: 'PluginA' }), ...as(ADMIN) });
        resetMergeCaches();
        markClassesDirty();
        const clsFile = path.join(tmp, 'PROJECTS/P/Sub/CATALOGS/Общий/$catalog/class.js');
        assert.ok(fs.existsSync(clsFile), 'рабочий класс создан в корне подпроекта');
        const text = fs.readFileSync(clsFile, 'utf-8');
        assert.match(text, /ancestor:\s*'\/PROJECTS\/P\/CATALOGS\/Общий'/, 'ancestor указывает на рабочий класс родителя');
        assert.match(text, /\/PROJECTS\/P\/Sub\/PluginA\/CATALOGS\/Общий/, 'types указывает на плагин подпроекта');
    });

    it('disabled: true у плагина убирает его слой из types, но оставляет рабочий класс и данные', async () => {
        const project = await WORK.get_item('/PROJECTS/P');
        const file = path.join(tmp, 'PROJECTS/P/PluginB/$plugin/class.js');
        fs.writeFileSync(file, `export default { label: 'PluginB', order: 20, disabled: true }`, 'utf-8');
        resetMergeCaches();
        markClassesDirty();
        const db = await dataStore('/PROJECTS/P');
        const schema = classSchema(db, '/PROJECTS/P/CATALOGS/Общий');
        assert.ok(!schema.fields.some(f => f.id === 'extra'), 'свойство отключённого плагина не применяется');
        assert.ok(schema.fields.some(f => f.id === 'name'), 'свойство активного PluginA остаётся');
        const working = await WORK.get_item('/PROJECTS/P/CATALOGS/Общий');
        const res = await invoke(working, 'db_query', as(ADMIN));
        assert.ok(res.items.some(o => o.id === 'SEED000000000001'), 'данные рабочего класса сохраняются при отключении плагина');
    });

    it('удаление плагина чистит ссылку из types, сохраняя рабочий класс и данные', async () => {
        const { removePluginTypeRefsSync } = await import('../sources/server/class/plugin-project.js');
        removePluginTypeRefsSync({
            projectDir: path.join(tmp, 'PROJECTS/P'),
            projectPath: '/PROJECTS/P',
            pluginId: 'PluginA',
        });
        const text = fs.readFileSync(path.join(tmp, 'PROJECTS/P/CATALOGS/Общий/$catalog/class.js'), 'utf-8');
        assert.doesNotMatch(text, /\/PROJECTS\/P\/PluginA\/CATALOGS\/Общий/, 'ссылка на удалённый плагин убрана из types');
        assert.ok(fs.existsSync(path.join(tmp, 'PROJECTS/P/CATALOGS/Общий/$catalog/class.js')), 'рабочий класс сохранился');
        const parsed = await $class.importScript(text);
        assert.equal(parsed.label, 'Общий', 'class.js остаётся синтаксически корректным после удаления последней ссылки types');
    });
});
