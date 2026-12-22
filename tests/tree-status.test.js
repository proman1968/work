import '../sources/reactor.js';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { closeIndexDb } from '../sources/host/index-db.js';
import { closeDataDb } from '../sources/data/db.js';

const ROOT = path.resolve(import.meta.dirname, '..');
let tmp = '';
let prevCwd = '';
let prevWork = null;
let srv = null;

function write(rel, text) {
    const full = path.join(tmp, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, text, 'utf-8');
}

describe('статусы дерева и плоский контейнер проектов', () => {
    before(async () => {
        const { formatCount } = await import('../sources/server/class/tree-subtitle.js');
        assert.equal(formatCount(1, { one: 'задача', few: 'задачи', many: 'задач' }), '1 задача');
        assert.equal(formatCount(2, { one: 'задача', few: 'задачи', many: 'задач' }), '2 задачи');
        assert.equal(formatCount(5, { one: 'задача', few: 'задачи', many: 'задач' }), '5 задач');
        assert.equal(formatCount(11, { one: 'задача', few: 'задачи', many: 'задач' }), '11 задач');
        assert.equal(formatCount(21, { one: 'задача', few: 'задачи', many: 'задач' }), '21 задача');
        assert.equal(formatCount(22, { one: 'задача', few: 'задачи', many: 'задач' }), '22 задачи');
        assert.equal(formatCount(0, { one: 'задача', few: 'задачи', many: 'задач' }), '');

        const { createDemoWorkRoot } = await import(pathToFileURL(path.join(ROOT, 'tests/helpers/demo-org.js')).href);
        tmp = createDemoWorkRoot(['Маслоторг', 'Вторая']);
        write('PROJECTS/CustomProj/$project/class.js', "export default { label: 'CustomProj' };\n");
        write('PROJECTS/CustomProj/roleA/$role/class.js', "export default { label: 'Роль А' };\n");
        write('PROJECTS/CustomProj/SubProj/$project/class.js', "export default { label: 'Подпроект' };\n");
        write('PROJECTS/CustomProj/Plug1/$plugin/class.js', "export default { label: 'Плагин 1' };\n");
        write('PROJECTS/CustomProj/Plug1/Cat1/$catalog/class.js', "export default { label: 'Справочник 1' };\n");
        write('PROJECTS/CustomProj/Plug2/$plugin/class.js', "export default { label: 'Плагин 2', disabled: true };\n");
        write('PROJECTS/CustomProj/Plug2/Cat2/$catalog/class.js', "export default { label: 'Справочник 2' };\n");
        write('PROJECTS/CustomProj/OwnCat/$catalog/class.js', "export default { label: 'Свой справочник' };\n");

        prevCwd = process.cwd();
        prevWork = globalThis.WORK;
        process.chdir(tmp);
        const { $server } = await import('../sources/server/server.js');
        srv = new $server();
        globalThis.WORK = srv;
    });

    after(async () => {
        await closeDataDb().catch(() => {});
        await closeIndexDb();
        globalThis.WORK = prevWork;
        if (prevCwd)
            process.chdir(prevCwd);
        if (tmp)
            await fsp.rm(tmp, { recursive: true, force: true }).catch(() => {});
    });

    it('PROJECTS помечен flattenInTree и пробрасывается в info дерева; корень считает проекты', async () => {
        const { formatCount } = await import('../sources/server/class/tree-subtitle.js');
        const info = await srv.info({ deep: 1, tree: 'main' });
        const projects = (info.items || []).find(i => i.id === 'PROJECTS');
        assert.ok(projects, 'PROJECTS есть в info(deep:1, tree:main)');
        assert.equal(projects.flattenInTree, true, 'flattenInTree проброшен в info');
        assert.equal(projects.rootSection, true, 'rootSection сохранён');
        assert.equal(projects.showTreeCount, true, 'showTreeCount сохранён');
        assert.equal(info.treeSubtitle, formatCount(3, { one: 'проект', few: 'проекта', many: 'проектов' }), 'статус WORK: 3 проекта');
        assert.equal(info.treeSubtitle, '3 проекта');
    });

    it('статус проекта считает роли/подпроекты/активные плагины/классы и не берёт отключённые', async () => {
        const project = await srv.get_item('/PROJECTS/CustomProj');
        const info = await project.info({ deep: 1, tree: 'main' });
        assert.equal(info.treeSubtitle, '1 роль · 1 подпроект · 1 плагин · 2 класса');
    });

    it('статус роли считает дочерние роли и доступные через LINKS плагины/классы', async () => {
        const role = await srv.get_item('/PROJECTS/Маслоторг/finance');
        assert.ok(role, 'роль Маслоторг/finance загружена');
        const info = await role.info({ deep: 1, tree: 'main' });
        const parts = String(info.treeSubtitle || '').split(' · ').filter(Boolean);
        assert.deepEqual(parts.slice(0, 1), ['2 роли']);
        assert.ok(parts.some(p => /^\d+ (класс|класса|классов)$/.test(p)), 'рабочие классы проекта посчитаны: ' + info.treeSubtitle);
    });

    it('корневое создание проекта проксируется в /PROJECTS', async () => {
        const specs = await srv.create_specs({});
        const projSpec = (specs.specs || []).find(s => s.type === '$project');
        assert.ok(projSpec, 'в create_specs корня есть проект');
        assert.equal(projSpec.container, '/PROJECTS', 'создание проекта направлено в /PROJECTS');
        const res = await srv.create({ type: '$project', id: 'CreatedFromRoot', label: 'Созданный из корня' });
        assert.ok(res, 'create вернул результат');
        assert.equal(fs.existsSync(path.join(tmp, 'PROJECTS', 'CreatedFromRoot', '$project', 'class.js')), true, 'проект создан внутри /PROJECTS');
        assert.equal(fs.existsSync(path.join(tmp, 'CreatedFromRoot', '$project')), false, 'в корне проекта нет');
    });
});
