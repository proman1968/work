/**
 * Регрессия открытия файлов, обычных папок и .task: $handler._baseImportPath
 * не должен возвращать полный path с виртуальным слоем /$folder после обычного
 * узла (серверный get_item его не резолвит) — импорт идёт по каноническому
 * short .../~/handlers/... . Ветки типов внутри классов сохраняют слой.
 * Также проверяется порядок в item-node: версия левее, точка активности справа.
 */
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
let ServerClass = null;
let ClientHandler = null;

const pickHandler = (raw) => {
    const list = Array.isArray(raw) ? raw : (raw ? [raw] : []);
    return list.filter(x => x?.type === '$handler').at(-1) || list.at(-1) || null;
};

describe('открытие файлов и папок: _baseImportPath и порядок плагинов в item-node', () => {
    before(async () => {
        const { createDemoWorkRoot } = await import(pathToFileURL(path.join(ROOT, 'tests/helpers/demo-org.js')).href);
        tmp = createDemoWorkRoot(['Маслоторг']);
        prevCwd = process.cwd();
        prevWork = globalThis.WORK;
        process.chdir(tmp);
        const serverMod = await import('../sources/server/server.js');
        ServerClass = serverMod.$server;
        srv = new ServerClass();
        globalThis.WORK = srv;
        await srv.init;
        ClientHandler = (await import('../sources/client/handler.js')).$handler;
    });

    after(async () => {
        await closeDataDb().catch(() => {});
        try { closeIndexDb(); } catch {}
        globalThis.WORK = prevWork;
        if (prevCwd)
            process.chdir(prevCwd);
        if (tmp)
            await fsp.rm(tmp, { recursive: true, force: true }).catch(() => {});
    });

    it('_baseImportPath: файлы, папки и .task используют короткий путь без виртуального /$folder', () => {
        const cases = [
            [
                { id: 'form', path: '/AGENTS.md/$folder/handlers/pages/form' },
                '/AGENTS.md/~/handlers/pages/form',
                'форма файла .md',
            ],
            [
                { id: 'form', path: '/scripts/$folder/handlers/pages/form' },
                '/scripts/~/handlers/pages/form',
                'форма обычной папки',
            ],
            [
                { id: 'file', path: '/progress.md/$folder/$file/$md/handlers/pages/form/file' },
                '/progress.md/~/handlers/pages/form/file',
                'суб-представление file у файла .md',
            ],
            [
                { id: 'file', path: '/$server/task/2026-12-02/1796219927718.984EBB9AF0C1E430.task/$folder/$file/$task/handlers/pages/form/file' },
                '/~/task/2026-12-02/1796219927718.984EBB9AF0C1E430.task/~/handlers/pages/form/file',
                'представление file у .task',
            ],
            [
                { id: 'form', path: '/$server/ai/$folder/handlers/pages/form' },
                '/~/ai/~/handlers/pages/form',
                'вложенная обычная папка в служебной ветке',
            ],
        ];
        for (const [data, expected, label] of cases) {
            const h = new ClientHandler(data);
            assert.equal(h._baseImportPath(), expected, label);
            // $context с тем же узлом не должен менять канонический short
            const withCtx = new ClientHandler(data);
            withCtx.$context = { short: expected.slice(0, expected.indexOf('/~/handlers/')) || '/' };
            assert.equal(withCtx._baseImportPath(), expected, `${label} (с $context)`);
        }
    });

    it('_baseImportPath: классы и ветки типов сохраняют слой через $context или полный path', () => {
        // Ветка типа внутри класса (форма модуля, открытая на экземпляре проекта)
        const modHandler = new ClientHandler({
            id: 'modules',
            path: '/MODULES/$domain/$folder/$class/$module/handlers/pages/form/system/modules',
        });
        modHandler.$context = { short: '/PROJECTS/Org/MODULES/Register', path: '/PROJECTS/Org/MODULES/Register' };
        assert.equal(
            modHandler._baseImportPath(),
            '/PROJECTS/Org/MODULES/Register/~/handlers/pages/form/system/modules',
            'ветка типа берёт слой из $context'
        );

        // Проект: реальный слой $project, path содержит только $-сегменты
        const projHandler = new ClientHandler({
            id: 'form',
            path: '/PROJECTS/$domain/$folder/$class/$structure/$project/handlers/pages/form',
        });
        projHandler.$context = { short: '/PROJECTS/MyOrg' };
        assert.equal(projHandler._baseImportPath(), '/PROJECTS/MyOrg/~/handlers/pages/form', 'проект берёт слой из $context');
        const projNoCtx = new ClientHandler({
            id: 'form',
            path: '/PROJECTS/$domain/$folder/$class/$structure/$project/handlers/pages/form',
        });
        assert.equal(
            projNoCtx._baseImportPath(),
            '/PROJECTS/$domain/$folder/$class/$structure/$project/handlers/pages/form',
            'без $context проект сохраняет полный path (он резолвится сервером)'
        );

        // Провайдер моделей: ветка не содержит виртуального /$folder после обычного узла
        const provider = new ClientHandler({ id: 'form', path: '/MODELS/Local/$provider/handlers/pages/form' });
        assert.equal(provider._baseImportPath(), '/MODELS/Local/$provider/handlers/pages/form', 'провайдер без $context');
        provider.$context = { short: '/MODELS/Local' };
        assert.equal(provider._baseImportPath(), '/MODELS/Local/~/handlers/pages/form', 'провайдер с $context');

        // Ведущие $-слои: short /~/handlers/... восстанавливается через $context или path
        const domain = new ClientHandler({ id: 'form', path: '/$server/$folder/$class/$domain/handlers/pages/form' });
        domain.$context = { short: '/PLUGINS/foo' };
        assert.equal(domain._baseImportPath(), '/PLUGINS/foo/~/handlers/pages/form', 'ведущий ~ с $context');
        const domainNoCtx = new ClientHandler({ id: 'form', path: '/$server/$folder/$class/$domain/handlers/pages/form' });
        assert.equal(domainNoCtx._baseImportPath(), '/$server/$folder/$class/$domain/handlers/pages/form', 'ведущий ~ без $context');
    });

    it('_baseImportPath: handlerPath из info приоритетнее $context и перемонтирования слоя', () => {
        // Действие «Публиковать» из плагина «Продавец» на узле /PLUGINS/1C:
        // path содержит /$plugin/handlers/, но импортировать нужно из плагина-источника.
        const publish = new ClientHandler({
            id: 'publish',
            path: '/PLUGINS/Seller/$plugin/handlers/pages/form/system/actions/publish',
            handlerPath: '/PLUGINS/Seller/~/handlers/pages/form/system/actions/publish',
        });
        publish.$context = { short: '/PLUGINS/1C', path: '/PLUGINS/1C' };
        assert.equal(
            publish._baseImportPath(),
            '/PLUGINS/Seller/~/handlers/pages/form/system/actions/publish',
            'handlerPath не перемонтируется в $context',
        );
    });

    it('сервер резолвит short/~/handlers/pages/form/~/class.js для файла, папки и проекта', async () => {
        const targets = [
            { nodePath: '/AGENTS.md', expectedType: '$file' },
            { nodePath: '/scripts', expectedType: '$folder' },
        ];
        for (const { nodePath, expectedType } of targets) {
            const node = await srv.get_item(nodePath);
            assert.ok(node, `узел ${nodePath} найден`);
            assert.equal(node.type, expectedType, `${nodePath}: тип ${expectedType}`);
            const shortBase = node.short === '/' ? '' : node.short;
            const handler = pickHandler(await srv.get_item(`${shortBase}/~/handlers//form`));
            assert.ok(handler, `${nodePath}: хендлер form найден`);
            assert.equal(handler.type, '$handler', `${nodePath}: form — $handler`);
            assert.match(handler.path, /\/\$folder\/handlers\/pages\/form$/, `${nodePath}: серверный path содержит виртуальный /$folder`);
            const clientHandler = new ClientHandler({ id: handler.id, path: handler.path });
            const basePath = clientHandler._baseImportPath();
            assert.equal(basePath, handler.short, `${nodePath}: _baseImportPath совпадает с каноническим short`);
            const layers = await srv.get_item(basePath + '/~/class.js');
            assert.ok(Array.isArray(layers) && layers.length > 0, `${nodePath}: слои class.js найдены по short`);
            const merged = await ServerClass.mergeFiles(layers);
            assert.ok(merged.includes('work-form'), `${nodePath}: в сборке class.js есть форма work-form`);
            const broken = await srv.get_item(handler.path + '/~/class.js');
            assert.ok(!broken || (Array.isArray(broken) && broken.length === 0), `${nodePath}: старый path с виртуальным /$folder не резолвится`);
        }

        // Проект ($project): виртуальный сегмент $folder находится среди $-слоёв класса и не исключается
        const projectsRoot = await srv.get_item('/PROJECTS');
        const projects = (await projectsRoot.items) || [];
        const project = projects.find(x => x?.type === '$project') || projects[0];
        assert.ok(project, 'есть проект для проверки');
        const projectForm = pickHandler(await srv.get_item(project.short + '/~/handlers//form'));
        assert.ok(projectForm, 'хендлер form проекта найден');
        const projectBase = new ClientHandler({ id: projectForm.id, path: projectForm.path })._baseImportPath();
        const projectLayers = await srv.get_item(projectBase + '/~/class.js');
        assert.ok(Array.isArray(projectLayers) && projectLayers.length > 0, 'слои class.js проекта найдены по _baseImportPath');
    });

    it('item-node: пилюля версии левее точки активности, точка — перед слотом', () => {
        const src = fs.readFileSync(path.join(ROOT, '$server/$folder/lib/node/node.js'), 'utf8');
        const pluginVerIdx = src.indexOf('<span class="work-ver" ~if="showPluginVersion && !compact"');
        const dotIdx = src.indexOf('<span class="status-dot" ~if="hasStatusDot && !compact"');
        const slotIdx = src.indexOf('<slot></slot>');
        assert.ok(pluginVerIdx > 0, 'в шаблоне есть плашка версии плагина');
        assert.ok(dotIdx > 0, 'в шаблоне есть точка активности');
        assert.ok(dotIdx > pluginVerIdx, 'точка активности стоит правее плашки версии');
        assert.ok(dotIdx < slotIdx, 'точка активности стоит перед слотом (у правого края строки)');
        assert.equal((src.match(/<span class="status-dot"/g) || []).length, 1, 'точка активности в шаблоне одна');
        assert.ok(!src.includes('~show="!hideLabel">{{labelText}}</label>\n                    <span class="status-dot"'), 'точка не осталась внутри блока названия');
    });
});
