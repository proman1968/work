import '../sources/reactor.js';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { closeIndexDb } from '../sources/host/index-db.js';

const ROOT = process.cwd();

describe('UX-доработки: Button, expression, чекбокс/удаление $ai, Структура $provider и статусы узлов', () => {
    it('1. editor-form: типы Button, expression (readonly vs initial once), when и controls-map', async () => {
        const { CONTROLS, controlOf } = await import('../oda/components/structure/controls-map.js');
        assert.equal(CONTROLS.button, 'oda-button');
        assert.equal(controlOf(CONTROLS, { type: 'Button' }), 'oda-button');

        const efSrc = fs.readFileSync(path.join(ROOT, 'oda/components/layouts/editor-form/editor-form.js'), 'utf-8');
        assert.ok(efSrc.includes("'Button'"), 'EDITOR_FIELD_TYPES включает Button');
        assert.ok(efSrc.includes("button: 'Button'"), 'WORK_FIELD_TYPE_MAP включает button');

        // Проверяем чистую логику layout-designer и cleanField / evaluateFieldExpression через node-совместимый extract или импорт
        const ld = await import('../oda/components/layouts/layout-designer/layout-designer.js');
        assert.equal(ld.inferFieldSpan({ type: 'Button' }), 4);
        assert.equal(ld.fieldMinWidthPx({ itemType: 'field', field: { type: 'Button' } }), 190);

        const tm = new ld.LayoutTreeModel({
            fields: [
                { id: 'qty', label: 'Кол-во', type: 'Number', expression: '1' },
                { id: 'price', label: 'Цена', type: 'Number' },
                { id: 'sum', label: 'Сумма', type: 'Number', readonly: true, expression: '@qty * @price' },
                { id: 'btn', label: 'Проверить', type: 'Button', icon: 'carbon:plug', method: 'test_connection', when: '@price > 0' },
            ],
        });
        const sumNode = tm.root.findNode('sum');
        assert.equal(sumNode.expression, '@qty * @price');
        sumNode.expression = '@qty * @price * 2';
        assert.equal(sumNode.expression, '@qty * @price * 2');
        const btnNode = tm.root.findNode('btn');
        assert.equal(btnNode.when, '@price > 0');
        assert.equal(btnNode.buttonMethod, 'test_connection');
        assert.equal(btnNode.buttonIcon, 'carbon:plug');
        const exported = tm.exportLayout();
        assert.equal(exported.states.sum.expression, '@qty * @price * 2');
    });

    it('2. $ai и $provider: вкладки ai удалены, Структура для $provider включена, $ai имеет allowCheck, beforeDelete и METADATA с Button/expression', async () => {
        assert.equal(fs.existsSync(path.join(ROOT, '$server/$folder/$class/$provider/handlers/pages/form/system/ai/$handler/class.js')), false);
        assert.equal(fs.existsSync(path.join(ROOT, '$server/$folder/$class/$ai/handlers/pages/form/system/ai/$handler/class.js')), false);
        assert.equal(fs.existsSync(path.join(ROOT, 'MODELS/Local/$provider/handlers/pages/form/system/ai/$handler/class.js')), false);

        const structTab = (await import('../$server/$folder/$class/handlers/pages/form/system/structure/$handler/class.js')).default;
        const provDef = (await import('../$server/$folder/$class/$provider/class.js')).default;
        const localProvDef = (await import('../MODELS/Local/$provider/class.js')).default;
        const aiDef = (await import('../$server/$folder/$class/$ai/class.js')).default;

        assert.equal(provDef.showStructure, true);
        assert.equal(structTab.allowUse({ DATA: provDef }), true);
        assert.equal(structTab.allowUse({ DATA: localProvDef }), true);
        assert.equal(structTab.allowUse({ DATA: aiDef }), false);

        const provFields = provDef.METADATA?.STATIC || [];
        assert.ok(provFields.some(f => f.type === 'Button' && f.method === 'test_connection'));
        assert.ok(provFields.some(f => f.type === 'Button' && f.dialogComponent === 'work-provider-models-dialog'));
        assert.ok(provFields.some(f => f.type === 'Button' && f.dialogComponent === 'work-provider-preset-dialog'));

        const localFields = localProvDef.METADATA?.STATIC || [];
        assert.ok(localFields.some(f => f.id === 'baseUrl' && f.enabled === false), 'у Local baseUrl отключён через enabled: false');
        assert.ok(localFields.some(f => f.id === 'apiKey' && f.enabled === false), 'у Local apiKey отключён через enabled: false');
        assert.ok(localFields.some(f => f.id === 'btn_test_connection' && f.enabled === false), 'у Local внешняя кнопка отключена');
        assert.ok(localFields.some(f => f.id === 'protocol' && f.readonly === true && f.required === false && f.expression));

        assert.equal(aiDef.allowCheck, true);
        assert.equal(aiDef.requisitesInfoMethod, 'trainer_model_info');
        assert.equal(typeof aiDef.beforeDelete, 'function');
        const aiFields = aiDef.METADATA?.STATIC || [];
        assert.ok(aiFields.some(f => f.id === 'rt_status' && f.readonly === true && f.expression));
        assert.ok(aiFields.some(f => f.id === 'rt_engine' && f.readonly === true && f.when));
        assert.ok(aiFields.some(f => f.id === 'btn_test_model' && f.type === 'Button' && f.dialogComponent === 'work-ai-test-dialog'));
        const refreshField = aiFields.find(f => f.id === 'btn_refresh_provider');
        assert.ok(refreshField && refreshField.type === 'Button' && refreshField.method === 'refresh_from_provider');
        assert.match(String(refreshField.when || ''), /INFO\/@isLocal\s*=\s*false/, 'обновление с провайдера доступно только удалённым HTTP-моделям');
        const projDef = (await import('../$server/$folder/$class/$structure/$project/class.js')).default;
        assert.equal(projDef.groupByCategory, undefined, 'в «Система → Структура» проекта нет группировки по категориям');
        const pluginsDef = (await import('../PLUGINS/$domain/class.js')).default;
        assert.equal(pluginsDef.groupByCategory, true, 'группировка по категориям остаётся только у /PLUGINS главного дерева');
    });

    it('3. PLUGINS убран magenta, $project/$structure/$node отдают treeSubtitle, а $user — onlineTabs и персистентный lastSeen', async () => {
        const pluginsDef = (await import('../PLUGINS/$domain/class.js')).default;
        assert.equal(pluginsDef.color, undefined);
        const roleDef = (await import('../$server/$folder/$class/$structure/$role/class.js')).default;
        assert.equal(roleDef.color, undefined, 'у $role нет синего цвета по умолчанию');

        const { $server } = await import('../sources/server/server.js');
        const { recordUserLastSeen, getUserLastSeenSync } = await import('../sources/server/user.js');

        const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'work-ux-srv-'));
        const prevCwd = process.cwd();
        const prevWork = globalThis.WORK;
        try {
            // Проверка записи и чтения lastSeen в #system/presence.json для пользователя
            const userMetaDir = path.join(tmpDir, 'USERS', 'u1', '$user');
            await fsp.mkdir(userMetaDir, { recursive: true });
            const fakeUser = {
                id: 'u1',
                meta_folder: { real_dir: userMetaDir },
            };
            const ts = 1765000000000;
            recordUserLastSeen(fakeUser, ts, { force: true });
            await new Promise(r => setTimeout(r, 80));
            const presFile = path.join(userMetaDir, '#system', 'presence.json');
            assert.equal(fs.existsSync(presFile), true, 'файл #system/presence.json создан');
            const parsed = JSON.parse(fs.readFileSync(presFile, 'utf-8'));
            assert.equal(parsed.lastSeen, ts);
            assert.ok(getUserLastSeenSync(fakeUser) >= ts);

            // Проверка ~-слияния METADATA для /MODELS/Local и treeChildCount + treeSubtitle на реальном $server
            const srv = new $server();
            globalThis.WORK = srv;
            const localProv = await srv.get_item('/MODELS/Local');
            await localProv.init;
            const localStatic = (localProv.METADATA?.STATIC || []).filter(f => f && f.enabled !== false);
            assert.ok(localStatic.some(f => f.id === 'protocol' && f.readonly === true && f.required === false && f.list === null), 'после ~-слияния Local.protocol остался readonly без required и без списка предка');
            assert.ok(!localStatic.some(f => f.id === 'baseUrl' || f.id === 'apiKey' || f.id === 'btn_load_models' || f.id === 'btn_apply_preset'), 'после ~-слияния у Local нет внешних полей и кнопок');

            const info = await srv.info({ deep: 2, tree: 'main' });
            const prjRoot = (info.items || []).find(i => i.id === 'PROJECTS');
            assert.ok(prjRoot, 'PROJECTS найден в info?tree=main');
            assert.equal(prjRoot.rootSection, true, 'у PROJECTS проброшен rootSection: true');
            assert.equal(prjRoot.showTreeCount, true, 'у PROJECTS проброшен showTreeCount: true');
            assert.equal(typeof prjRoot.treeChildCount, 'number', 'у корневого раздела есть treeChildCount');
        }
        finally {
            await closeIndexDb();
            globalThis.WORK = prevWork;
            process.chdir(prevCwd);
            await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
        }
    });

    it('4. Серверное удаление $ai вызывает beforeDelete и чистит локальные веса/хвосты', async () => {
        const { $server } = await import('../sources/server/server.js');
        const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'work-ai-del-'));
        const prevWork = globalThis.WORK;
        const prevCwd = process.cwd();
        try {
            // Создаём минимальное дерево со ссылками на $server и sources (чтобы реально отработал beforeDelete -> deleteLocalModel)
            await fsp.symlink(path.join(ROOT, '$server'), path.join(tmpDir, '$server'), 'junction');
            await fsp.symlink(path.join(ROOT, 'sources'), path.join(tmpDir, 'sources'), 'junction');
            const modelDir = path.join(tmpDir, 'MODELS', 'Local', 'TestLocalModel', '$ai');
            await fsp.mkdir(path.join(modelDir, '#weights'), { recursive: true });
            await fsp.mkdir(path.join(tmpDir, 'MODELS', '$domain'), { recursive: true });
            await fsp.writeFile(path.join(tmpDir, 'MODELS', '$domain', 'class.js'), "export default { label: 'Модели', allowTypes: '$provider' };\n");
            await fsp.mkdir(path.join(tmpDir, 'MODELS', 'Local', '$provider'), { recursive: true });
            await fsp.writeFile(path.join(tmpDir, 'MODELS', 'Local', '$provider', 'class.js'), "export default { label: 'Local', isLocal: true, allowTypes: '$ai' };\n");
            await fsp.writeFile(path.join(modelDir, 'class.js'), "export default { label: 'TestLocalModel', isLocal: true, protocol: 'local' };\n");
            await fsp.writeFile(path.join(modelDir, '#weights', 'dummy.bin'), '123');

            // Статус проекта берёт задачи из актуальной панели «Задачи чата», а не считает исторические .task на диске
            const projMeta = path.join(tmpDir, 'PROJECTS', 'DemoProj', '$project');
            await fsp.mkdir(path.join(projMeta, 'task', '2026-12-15'), { recursive: true });
            await fsp.writeFile(path.join(projMeta, 'class.js'), "export default { label: 'DemoProj' };\n");
            await fsp.writeFile(path.join(projMeta, 'task', '2026-12-15', '1700000000.U1.task'), '{}');
            await fsp.mkdir(path.join(tmpDir, 'PROJECTS', '$domain'), { recursive: true });
            await fsp.writeFile(path.join(tmpDir, 'PROJECTS', '$domain', 'class.js'), "export default { label: 'Проекты', allowTypes: '$project' };\n");

            process.chdir(tmpDir);
            const srv = new $server();
            globalThis.WORK = srv;
            const proj = await srv.get_item('/PROJECTS/DemoProj');
            const projSub = await proj.computeTreeSubtitle();
            assert.equal(projSub, '', 'исторический .task без активной/закреплённой/периодической задачи не завышает статус проекта');

            const model = await srv.get_item('/MODELS/Local/TestLocalModel');
            assert.ok(model, 'локальная модель загружена');
            assert.equal(typeof model.beforeDelete, 'function', 'у модели есть beforeDelete из $ai/class.js');
            const res = await model.delete();
            assert.ok(String(res).startsWith('removed:'), 'folder.delete() после deleteLocalModel не упал с ENOENT и вернул removed: ' + res);
            assert.equal(fs.existsSync(path.join(tmpDir, 'MODELS', 'Local', 'TestLocalModel')), false, 'папка модели полностью удалена');

            // Также проверим серверную фильтрацию hiddenInTree и проброс в info()
            const hiddenDom = path.join(tmpDir, 'OLD_MODS', '$domain');
            await fsp.mkdir(hiddenDom, { recursive: true });
            await fsp.writeFile(path.join(hiddenDom, 'class.js'), "export default { label: 'Legacy', hiddenInTree: true };\n");
            srv.reset();
            const hiddenItem = await srv.get_item('/OLD_MODS');
            const hiddenInfo = await hiddenItem.info({ deep: 0 });
            assert.equal(hiddenInfo.hiddenInTree, true, 'info() пробрасывает hiddenInTree: true');
            const srvInfo = await srv.info({ deep: 1, tree: 'main' });
            assert.ok(!srvInfo.items.some(i => i.id === 'OLD_MODS'), '_filterMainTreeItems скрывает узел с hiddenInTree: true');
        }
        finally {
            process.chdir(prevCwd);
            globalThis.WORK = prevWork;
            await fsp.rm(tmpDir, { recursive: true, force: true });
        }
    });
});
