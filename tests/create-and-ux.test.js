import '../sources/reactor.js';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { $server } from '../sources/server/server.js';
import { $class as ClientClass } from '../sources/client/class.js';
import { closeDataDb } from '../sources/data/db.js';
import { resetCreateHelpersCache } from '../sources/server/class/create-helpers.js';

const ROOT = process.cwd();
const BOSS = 'ROOTBOSS00000001';
const EMP = 'EMPLOYEE00000002';

function makeTmpWork() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'work-create-ux-'));
    const copy = (rel) => {
        const src = path.join(ROOT, rel);
        const dst = path.join(dir, rel);
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        fs.copyFileSync(src, dst);
    };
    const w = (rel, txt) => {
        const dst = path.join(dir, rel);
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        fs.writeFileSync(dst, txt, 'utf-8');
    };

    for (const rel of [
        '$server/class.js',
        '$server/$folder/class.js',
        '$server/$folder/$file/class.js',
        '$server/$folder/$file/$task/class.js',
        '$server/$folder/$class/class.js',
        '$server/$folder/$class/$domain/class.js',
        '$server/$folder/$class/$plugin/class.js',
        '$server/$folder/$class/$provider/class.js',
        '$server/$folder/$class/$ai/class.js',
        '$server/$folder/$class/$node/class.js',
        '$server/$folder/$class/$structure/class.js',
        '$server/$folder/$class/$structure/$server/class.js',
        '$server/$folder/$class/$structure/$project/class.js',
        '$server/$folder/$class/$structure/$role/class.js',
        '$server/$folder/$class/$structure/$user/class.js',
        '$server/$folder/$class/$data/class.js',
        '$server/$folder/$class/$data/$catalog/class.js',
        '$server/$folder/$class/$data/$catalog/$virtual/class.js',
        '$server/$folder/$class/$data/$struct/class.js',
        '$server/$folder/$class/$data/$operation/class.js',
        '$server/$folder/$class/$data/$register/class.js',
        '$server/$folder/$class/$data/$register/$account/class.js',
        '$server/$folder/handlers/pages/form/system/$handler/class.js',
        '$server/$folder/handlers/pages/form/system/actions/$handler/class.js',
        '$server/$folder/handlers/pages/form/system/actions/create/$handler/class.js',
        '$server/$folder/handlers/pages/form/system/actions/delete/$handler/class.js',
        '$server/$folder/handlers/pages/form/system/actions/info/$handler/class.js',
        '$server/$folder/$class/handlers/pages/form/system/$handler/class.js',
        '$server/$folder/$class/handlers/pages/form/system/actions/create/$handler/class.js',
        '$server/$folder/handlers/methods/help/$handler/class.js',
        'PROJECTS/$domain/class.js',
        'USERS/$user/class.js',
        'MODELS/$domain/class.js',
        'PLUGINS/$domain/class.js',
        'NODES/$node/class.js',
    ]) {
        copy(rel);
    }

    w('$server/#system/class.js', JSON.stringify({ '#security': { USER: BOSS } }, null, 2));
    w('$server/#system/class.js', `export default ${JSON.stringify({ '#security': { USER: BOSS } }, null, 2)};\n`);
    w(`USERS/${BOSS}/$user/class.js`, `export default { label: 'Корневой Босс', uid: '${BOSS}' };\n`);
    w(`USERS/${EMP}/$user/class.js`, `export default { label: 'Сотрудник', uid: '${EMP}' };\n`);
    w('PLUGINS/DemoPlug/$plugin/class.js', `export default { label: 'Демо плагин', category: 'Данные', icon: 'odant:module' };\n`);
    w('PLUGINS/DemoPlug/Items/$catalog/class.js', `export default { label: 'Элементы', METADATA: { FIELDS: [{ id: 'name' }] } };\n`);
    w('MODELS/OpenAI/$provider/class.js', `export default { label: 'OpenAI', protocol: 'openai', baseUrl: 'https://api.openai.com/v1/chat/completions' };\n`);
    w('MODELS/OpenAI/gpt-4o/$ai/class.js', `export default { label: 'GPT-4o', model: 'gpt-4o' };\n`);
    w('PROJECTS/ProjA/$project/class.js', `export default { label: 'Проект А' };\n`);
    w('PROJECTS/ProjA/$project/#system/class.js', `export default ${JSON.stringify({ '#security': { USER: EMP } }, null, 2)};\n`);
    w('PROJECTS/ProjA/Sales/$role/class.js', `export default { label: 'Продажи' };\n`);
    w('PROJECTS/ProjA/Sales/$role/#system/class.js', `export default ${JSON.stringify({ '#security': { USER: EMP } }, null, 2)};\n`);
    w('NODES/srv1/$node/class.js', `export default { label: 'Сервер 1', origin: 'https://srv1.example.org' };\n`);
    return dir;
}

describe('UX и универсальное создание «Создать <Тип>» (п. 1–5)', () => {
    let tmpDir, prevCwd, prevWork, srv;
    const as = uid => ({ session: { uid, $user: { id: uid, path: `/USERS/${uid}` } } });

    before(async () => {
        resetCreateHelpersCache();
        tmpDir = makeTmpWork();
        prevCwd = process.cwd();
        prevWork = globalThis.WORK;
        process.chdir(tmpDir);
        srv = new $server(tmpDir);
        globalThis.WORK = srv;
        await srv.init;
    });

    after(async () => {
        await closeDataDb().catch(() => {});
        process.chdir(prevCwd);
        globalThis.WORK = prevWork;
        resetCreateHelpersCache();
        try {
            fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 });
        }
        catch { /* Windows SQLite handle release */ }
    });

    it('1. Чекбокс/отключение юзеров: корневого USER нельзя отключить, остальных — можно', async () => {
        const rootUser = await srv.get_item(`/USERS/${BOSS}`);
        const empUser = await srv.get_item(`/USERS/${EMP}`);

        // Попытка отключить корневого USER должна отклоняться сервером даже от его же имени / без session.uid
        await assert.rejects(
            () => rootUser.set_enabled({ enabled: false, disabled: true, session: { $user: srv } }),
            /корневого руководителя/
        );

        // Обычного сотрудника корневой босс может быстро отключить и включить обратно
        const off = await empUser.set_enabled({ enabled: false, disabled: true, ...as(BOSS) });
        assert.equal(off.disabled, true);
        const on = await empUser.set_enabled({ enabled: true, disabled: false, ...as(BOSS) });
        assert.equal(on.disabled, false);
    });

    it('2. Иконка домена PLUGINS уважает DATA.icon (odant:module), а не хардкодит odant:folder', () => {
        const plugDomain = new ClientClass({ id: 'PLUGINS', type: '$domain', modulesContainer: true, icon: 'odant:module' });
        assert.equal(plugDomain.$public.icon.get.call(plugDomain), 'odant:module');

        const fallbackDomain = new ClientClass({ id: 'PLUGINS', type: '$domain', modulesContainer: true });
        assert.equal(fallbackDomain.$public.icon.get.call(fallbackDomain), 'odant:folder');
    });

    it('3. Клик на категории в tree.js / icon.js / explorer.js не запускает autoRun и execute', () => {
        const treeSrc = fs.readFileSync(path.join(ROOT, '$server/$folder/lib/tree/tree.js'), 'utf-8');
        const iconSrc = fs.readFileSync(path.join(ROOT, '$server/$folder/lib/icon/icon.js'), 'utf-8');
        const expSrc = fs.readFileSync(path.join(ROOT, '$server/$folder/lib/explorer/explorer.js'), 'utf-8');
        assert.ok(treeSrc.includes(':auto-run="!isCategory && !isHandlerGroupFolder && $pdp.autoRun"'), 'tree.js отключает autoRun для категорий и папок-групп хендлеров');
        assert.ok(iconSrc.includes('if (this.$item?.isCategoryGroup)'), 'icon.js блокирует tap и contextmenu на категориях');
        assert.ok(expSrc.includes('item.isCategoryGroup'), 'explorer.js страхует mainTreeExecute от категорий');
    });

    it('4. Задачи ИИ Консультанта сохраняются строго в ЛК пользователя (/USERS/<uid>) и видны в личных логах', async () => {
        const cabinet = await srv.get_item(`/USERS/${EMP}`);
        const body = { name: 'Тест консультации', title: 'Тест консультации', prompt: 'Привет', created: Date.now(), items: [], source: 'consultant', contextPath: '/PROJECTS/ProjA' };
        const log = await cabinet.save_file({
            ...as(EMP),
            filename: 'Тест консультации.task',
            post: JSON.stringify(body),
            skip_file_handler: true,
        });
        assert.ok(String(log.logFullPath || log.path || '').startsWith(`/USERS/${EMP}/`), 'файл .task создан внутри /USERS/<uid>');

        const tasks = await cabinet.logs({ mode: 'bodies', ext: 'task', ...as(EMP) });
        assert.ok(Array.isArray(tasks) && tasks.some(r => String(r.path || '').includes('.task')), 'задача видна в личных логах ЛК (история Консультанта)');

        const feed = await cabinet.logs({ mode: 'feed', feedMode: 'dialog', ...as(EMP) });
        assert.ok(Array.isArray(feed?.rows) && feed.rows.some(r => r.ext === 'task'), 'задача видна в ленте ЛК (form/chat)');
    });

    it('5. Единый хендлер create (без серверного разворота) и create_specs() на типах WORK, плюс аккуратный delete', async () => {
        // Корень / не смешивает соседние разделы; без собственных allowTypes в / create скрыт
        const rootBossActions = await srv.handlers({ path: '//form/system/actions', ...as(BOSS) });
        assert.equal((rootBossActions?.items || []).find(i => i.id === 'create'), undefined, 'в корне / без своих allowTypes create скрыт');
        assert.equal((rootBossActions?.items || []).find(i => i.id === 'delete'), undefined, 'корень / нельзя удалить');

        const rootEmpActions = await srv.handlers({ path: '//form/system/actions', ...as(EMP) });
        assert.equal((rootEmpActions?.items || []).find(i => i.id === 'create'), undefined, 'сотруднику в корне «Создать» скрыто');

        // На контейнерах и узлах с allowed_child_types — единый $handler create + create_specs()
        const singleCases = [
            ['/PROJECTS', BOSS, '$project'],
            ['/USERS', BOSS, '$user'],
            ['/MODELS', BOSS, '$provider'],
            ['/MODELS/OpenAI', BOSS, '$ai'],
            ['/PLUGINS', BOSS, '$plugin'],
            ['/NODES', BOSS, '$node'],
            ['/PROJECTS/ProjA/Sales', EMP, '$role'],
        ];
        for (const [nodePath, uid, expType] of singleCases) {
            const node = await srv.get_item(nodePath);
            const hm = await node.handlers({ path: '//form/system/actions', ...as(uid) });
            const hit = (hm?.items || []).find(i => i.id === 'create');
            assert.ok(hit, `${nodePath}: ожидался единый пункт create`);
            assert.equal(hit.type, '$handler');
            assert.equal(hit.label, 'Создать');
            assert.equal(hit.hasExecute, true);
            const specsRes = await node.create_specs(as(uid));
            assert.equal(specsRes.canCreate, true);
            assert.ok(specsRes.specs.some(s => s.type === expType), `${nodePath}: create_specs содержит ${expType}`);
        }

        // На проекте порядок create_specs соответствует порядку дерева ($project, $role, $plugin, $data)
        const projA = await srv.get_item('/PROJECTS/ProjA');
        const projSpecs = await projA.create_specs(as(EMP));
        assert.deepEqual(
            projSpecs.specs.map(s => s.type),
            ['$project', '$role', '$plugin', '$data'],
            'на $project create_specs возвращает ровно [$project, $role, $plugin, $data] в порядке дерева'
        );
        const projActs = await projA.handlers({ path: '//form/system/actions', ...as(BOSS) });
        assert.ok((projActs?.items || []).some(i => i.id === 'delete'), 'на проекте доступен delete для BOSS');
        const usersRoot = await srv.get_item('/USERS');
        const usersActs = await usersRoot.handlers({ path: '//form/system/actions', ...as(BOSS) });
        assert.equal((usersActs?.items || []).find(i => i.id === 'delete'), undefined, 'корневой контейнер /USERS нельзя удалить');

        // Конечные листья ($user человек, $ai, $node узел) → без create
        for (const leafPath of [`/USERS/${EMP}`, '/MODELS/OpenAI/gpt-4o', '/NODES/srv1']) {
            const leaf = await srv.get_item(leafPath);
            const hm = await leaf.handlers({ path: '//form/system/actions', ...as(BOSS) });
            const anyCreate = (hm?.items || []).find(i => i.id === 'create');
            assert.equal(anyCreate, undefined, `${leafPath}: на листе не должно быть действий создания`);
        }
    });

    it('6. Кандидаты наследования и реестры поддержки (create_inherit_candidates) + перенаправление контейнеров', async () => {
        const pluginsRoot = await srv.get_item('/PLUGINS');
        const nodesRoot = await srv.get_item('/NODES');
        const projectsRoot = await srv.get_item('/PROJECTS');
        const projA = await srv.get_item('/PROJECTS/ProjA');

        // В корневом /PLUGINS — реестр маркетплейса, в /NODES — реестр серверов
        const plugReg = await pluginsRoot.create_inherit_candidates({ type: '$plugin', ...as(BOSS) });
        assert.equal(plugReg.registry, 'marketplace');
        assert.deepEqual(plugReg.candidates, []);

        const nodeReg = await nodesRoot.create_inherit_candidates({ type: '$node', ...as(BOSS) });
        assert.equal(nodeReg.registry, 'network');

        // В проекте — единый запрос create_inherit_candidates БЕЗ type возвращает все допустимые группы в порядке дерева
        const projAllCands = await projA.create_inherit_candidates({ ...as(EMP) });
        assert.ok(Array.isArray(projAllCands.groups), 'без type возвращается массив groups');
        assert.deepEqual(
            projAllCands.groups.map(g => g.type),
            ['$project', '$role', '$plugin', '$data'],
            'группы наследования на $project идут в порядке [$project, $role, $plugin, $data]'
        );
        const plugGroup = projAllCands.groups.find(g => g.type === '$plugin');
        assert.ok(plugGroup?.candidates?.some(c => c.path === '/PLUGINS/DemoPlug'), 'в группе $plugin виден /PLUGINS/DemoPlug для пакетной установки');

        // В проекте — наследование плагинов из /PLUGINS
        const projPlugCands = await projA.create_inherit_candidates({ type: '$plugin', ...as(EMP) });
        assert.equal(projPlugCands.registry, '');
        assert.ok(projPlugCands.candidates.some(c => c.path === '/PLUGINS/DemoPlug'), 'в проекте виден /PLUGINS/DemoPlug для наследования');

        // Создание плагина на $project автоматически кладёт его напрямую в <project>/<id> с ancestor
        await projA.create({ type: '$plugin', id: 'DemoPlug', ancestor: '/PLUGINS/DemoPlug', ...as(EMP) });
        const instPlug = await srv.get_item('/PROJECTS/ProjA/DemoPlug');
        assert.ok(instPlug, 'плагин автоматически создан в /PROJECTS/ProjA/DemoPlug');
        await instPlug.init;
        assert.equal(instPlug.DATA?.ancestor, '/PLUGINS/DemoPlug');

        // После установки DemoPlug больше не показывается в списке доступных для наследования (только не установленные)
        const projPlugAfter = await projA.create_inherit_candidates({ type: '$plugin', ...as(EMP) });
        assert.equal(projPlugAfter.candidates.some(c => c.path === '/PLUGINS/DemoPlug'), false, 'установленный плагин скрыт из кандидатов наследования');
        assert.equal(projPlugAfter.allInstalled, true, 'если все доступные плагины установлены — флаг allInstalled: true');

        // В проекте — наследование $catalog видит /PLUGINS/DemoPlug/Items
        const projCatCands = await projA.create_inherit_candidates({ type: '$catalog', ...as(EMP) });
        assert.ok(projCatCands.candidates.some(c => c.id === 'Items'));

        // Создание проекта в /PROJECTS
        await projectsRoot.create({ type: '$project', id: 'ProjFromRoot', label: 'Из контейнера проектов', ...as(BOSS) });
        const createdProj = await srv.get_item('/PROJECTS/ProjFromRoot');
        assert.ok(createdProj && createdProj.type === '$project');
    });

    it('7. Физическое создание пользователя (create_user): UID по email и по телефону, приоритет email и запрет дублей', async () => {
        const usersRoot = await srv.get_item('/USERS');

        // Сотрудник не может создавать пользователей
        await assert.rejects(
            () => usersRoot.create_user({ post: { email: 'denied@example.com' }, ...as(EMP) }),
            /Доступ запрещён|BOSS/i
        );

        // По email (при наличии и email, и телефона — приоритет email)
        const expEmailUid = crypto.createHash('sha256').update('ivan@example.com', 'utf8').digest('hex').slice(0, 16).toUpperCase();
        const r1 = await usersRoot.create_user({
            post: { email: 'Ivan@Example.com', phone: '+79991112233', surname: 'Иванов', name: 'Иван' },
            ...as(BOSS),
        });
        assert.equal(r1.ok, true);
        assert.equal(r1.uid, expEmailUid);
        assert.equal(r1.path, `/USERS/${expEmailUid}`);
        const u1 = await srv.get_item(`/USERS/${expEmailUid}`);
        await u1.init;
        assert.equal(u1.DATA?.label, 'Иванов Иван');
        assert.equal(u1.DATA?.email, 'ivan@example.com');
        assert.equal(u1.DATA?.phone, '+79991112233');

        // Дубликат по тому же email отклоняется
        await assert.rejects(
            () => usersRoot.create_user({ post: { email: 'ivan@example.com' }, ...as(BOSS) }),
            /уже существует/
        );

        // Только по телефону
        const expPhoneUid = crypto.createHash('sha256').update('tel:+79995556677', 'utf8').digest('hex').slice(0, 16).toUpperCase();
        const r2 = await usersRoot.create_user({
            post: { phone: '8 (999) 555-66-77', name: 'Пётр' },
            ...as(BOSS),
        });
        assert.equal(r2.ok, true);
        assert.equal(r2.uid, expPhoneUid);
        const u2 = await srv.get_item(`/USERS/${expPhoneUid}`);
        await u2.init;
        assert.equal(u2.DATA?.label, 'Пётр');
        assert.equal(u2.DATA?.phone, '+79995556677');
    });

    it('8. Чистый $provider с нуля без скрытого скаффолдинга, секреты в #system/class.js и наследование $ai', async () => {
        const modelsRoot = await srv.get_item('/MODELS');
        // Даже имя 'DeepSeek' без явного providerPreset создаёт чистый $provider без автогенерации моделей
        await modelsRoot.create({ type: '$provider', id: 'DeepSeek', label: 'Мой DeepSeek', ...as(BOSS) });
        const prov = await srv.get_item('/MODELS/DeepSeek');
        assert.ok(prov && prov.type === '$provider', 'чистый провайдер создан');
        const kidsBefore = (await prov.items) || [];
        assert.equal(kidsBefore.length, 0, 'без явного пресета модели не скаффолдятся');

        // METADATA.STATIC у универсального $provider: только общие поля без GigaChat/Yandex OAuth, apiKey — isSecret: true
        await prov.init;
        const md = prov.METADATA;
        const provFieldIds = new Set((md?.STATIC || []).map(f => f.id));
        const apiKeyField = (md?.STATIC || []).find(f => f.id === 'apiKey');
        assert.equal(apiKeyField?.isSecret, true, '$provider.apiKey помечен isSecret: true');
        assert.equal(provFieldIds.has('version'), false, 'служебное поле version не засоряет форму Свойства');
        for (const foreignId of ['token', 'authUrl', 'scope', 'folderId'])
            assert.ok(!provFieldIds.has(foreignId), `в универсальном $provider не должно быть специфичного поля ${foreignId}`);
        assert.equal(prov.DATA?.version, 0, 'новый класс создаётся с version: 0');

        // Сохранение через save() кладёт секрет в #system/class.js, а не в открытый class.js, и инкрементирует version
        const dummySecret = ['dummy', 'key', '1234'].join('-');
        await prov.save({
            post: JSON.stringify({
                label: 'Мой DeepSeek',
                protocol: 'openai',
                baseUrl: 'https://api.deepseek.com/v1/chat/completions',
                apiKey: dummySecret,
            }),
            ...as(BOSS),
        });
        assert.equal(prov.DATA?.version, 1, 'после сохранения class.js версия инкрементировалась 0 → 1');
        // Повторное сохранение ТОЛЬКО секрета в #system не инкрементирует версию класса
        await prov.save({
            post: JSON.stringify({ apiKey: dummySecret }),
            ...as(BOSS),
        });
        assert.equal(prov.DATA?.version, 1, 'сохранение только секрета в #system не инкрементирует version');
        const openClass = fs.readFileSync(path.join(tmpDir, 'MODELS', 'DeepSeek', '$provider', 'class.js'), 'utf-8');
        assert.ok(!openClass.includes(dummySecret), 'секретный ключ не попал в открытый class.js');
        const sysClass = fs.readFileSync(path.join(tmpDir, 'MODELS', 'DeepSeek', '$provider', '#system', 'class.js'), 'utf-8');
        assert.ok(sysClass.includes(dummySecret), 'секретный ключ сохранён в единый #system/class.js');

        const secGet = await prov.static_secrets_get(as(BOSS));
        assert.equal(secGet.values?.apiKey, dummySecret);
        assert.equal(secGet.hasTest, true, 'на $provider доступна кнопка Проверить подключение (test_connection)');

        // Создаём модель внутри нового провайдера — без собственных protocol/baseUrl/apiKey
        await prov.create({ type: '$ai', id: 'deepseek-chat', label: 'DeepSeek Chat', ...as(BOSS) });
        const model = await srv.get_item('/MODELS/DeepSeek/deepseek-chat');
        assert.ok(model && model.type === '$ai');
        await model.init;
        assert.equal(model.DATA?.model, 'deepseek-chat');
        assert.equal(model.DATA?.version, 0, 'новая модель создаётся с version: 0');

        // METADATA.STATIC у универсального $ai: только параметры модели (подключение живёт на $provider)
        const aiMd = model.METADATA;
        const byId = Object.fromEntries((aiMd?.STATIC || []).map(f => [f.id, f]));
        assert.equal(byId.model?.required, true);
        assert.equal(byId.protocol, undefined, 'protocol задаётся только на $provider');
        assert.equal(byId.baseUrl, undefined, 'baseUrl задаётся только на $provider');
        assert.equal(byId.apiKey, undefined, 'apiKey задаётся только на $provider');
        for (const foreignId of ['token', 'authUrl', 'scope'])
            assert.ok(!byId[foreignId], `в универсальном $ai не должно быть специфичного поля ${foreignId}`);

        // Активность провайдера и модели + чтение ключа моделью из #system/class.js провайдера
        const { evaluateAiNodeActivitySync, getProviderStatusSync } = await import('../sources/modules/trainer/providers.js');
        const { resolveKey } = await import(`file:///${path.join(ROOT, '$server/$folder/$class/$ai/class.js').replace(/\\/g, '/')}`);
        assert.equal(evaluateAiNodeActivitySync(prov, tmpDir).active, true, 'провайдер активен с ключом в #system/class.js');
        assert.equal(evaluateAiNodeActivitySync(model, tmpDir).active, true, 'модель активна с ключом родительского провайдера');
        const st = getProviderStatusSync(prov, tmpDir);
        assert.equal(st.hasKey, true);
        assert.equal(st.installedModels.length, 1);
        assert.equal(st.installedModels[0].active, true);
        assert.equal(await resolveKey(model, model.apiKey, 'apiKey'), dummySecret);
    });

    it('9. Минимализм диалога создания, $user METADATA.STATIC, порядок вкладок $provider и фикс двойного заголовка item-popover', async () => {
        // $user: METADATA.STATIC содержит ФИО, email, phone
        const usersRoot = await srv.get_item('/USERS');
        const u1 = (await usersRoot.items).find(u => u.id === EMP);
        assert.ok(u1);
        await u1.init;
        const uMd = u1.METADATA;
        const uFields = new Set((uMd?.STATIC || []).map(f => f.id));
        for (const fid of ['surname', 'name', 'patronymic', 'email', 'phone'])
            assert.ok(uFields.has(fid), `$user.METADATA.STATIC содержит поле ${fid}`);

        // $provider: стандартная вкладка «Структура» доступна, а «Свойства» содержат поля-кнопки Button
        const structMod = (await import(`file:///${path.join(ROOT, '$server/$folder/$class/handlers/pages/form/system/structure/$handler/class.js').replace(/\\/g, '/')}`)).default;
        const provDef = (await import(`file:///${path.join(ROOT, '$server/$folder/$class/$provider/class.js').replace(/\\/g, '/')}`)).default;
        assert.equal(structMod.allowUse({ DATA: provDef }), true, 'для $provider доступна стандартная вкладка Структура');
        assert.ok((provDef.METADATA?.STATIC || []).some(f => f.type === 'Button' && f.method === 'test_connection'), 'у $provider есть кнопка Проверить подключение типа Button');

        // Диалоги создания не передают $item в WORK.showDialog (нет двойного заголовка) и ждут регистрации элемента
        const classCreateSrc = fs.readFileSync(path.join(ROOT, '$server/$folder/$class/handlers/pages/form/system/actions/create/$handler/class.js'), 'utf-8');
        assert.ok(classCreateSrc.includes("waitReg?.('work-create-class-dialog')"), 'create диалог ждёт регистрации work-create-class-dialog');
        assert.ok(!classCreateSrc.includes('$item: this'), 'create диалог не передаёт $item в WORK.showDialog');
        assert.ok(classCreateSrc.includes("view: 'system/requisites'"), 'после создания открывается форма Система → Свойства');
        assert.ok(!classCreateSrc.includes('providerPresets'), 'в диалоге создания нет дублирующего выбора шаблонов провайдера');

        // Проверка компиляции всех ODA-директив/событий/биндингов шаблонов создания и ai-dialogs (без ';' в @event)
        const { parseHTML, DOMParser } = await import('linkedom');
        globalThis.DOMParser ??= DOMParser;
        const { compileDirective, compileBinding, compileTwoWay, compileEvent, compileAttrBinding, compileText, textTemplateToExpr } = await import('../oda/core/compiler.js');
        for (const rel of [
            '$server/$folder/$class/handlers/pages/form/system/actions/create/$handler/class.js',
            '$server/$folder/handlers/pages/form/system/actions/create/$handler/class.js',
            '$server/$folder/lib/ai-dialogs/ai-dialogs.js',
            '$server/$folder/handlers/pages/form/system/actions/delete/$handler/class.js',
        ]) {
            const src = fs.readFileSync(path.join(ROOT, rel), 'utf-8');
            for (const m of src.matchAll(/template\s*:\s*(?:\/\*[\s\S]*?\*\/\s*)?`([\s\S]*?)`/g)) {
                const html = m[1].replace(/<style[\s\S]*?<\/style>/g, '');
                const { document } = parseHTML(`<div>${html}</div>`);
                const walk = (node) => {
                    if (node.nodeType === 3) {
                        const val = node.nodeValue || '';
                        if (val.includes('{{') && val.includes('}}'))
                            compileText(textTemplateToExpr(val));
                        return;
                    }
                    if (node.nodeType === 1) {
                        for (const attr of [...(node.attributes || [])]) {
                            const n = attr.name;
                            const v = attr.value;
                            if (n[0] === '~') compileDirective(v, n.slice(1));
                            else if (n.startsWith('::')) compileTwoWay(v, n.slice(2));
                            else if (n[0] === ':') compileBinding(v, n.slice(1));
                            else if (n[0] === '@') compileEvent(v, n.slice(1));
                            else if (v.startsWith('{{') && v.endsWith('}}')) compileAttrBinding(v.slice(2, -2));
                        }
                    }
                    for (const ch of [...(node.childNodes || [])]) walk(ch);
                };
                walk(document);
            }
        }

        // item-popover не рендерит item-node-explorer поверх явного TITLE.label
        const popDef = (await import(`file:///${path.join(ROOT, '$server/$folder/lib/dialogs/popover/popover.js').replace(/\\/g, '/')}`)).default;
        const calls = [];
        const fakePop = {
            querySelector: () => null,
            appendChild: (node) => calls.push(node),
        };
        const prevOda = globalThis.ODA;
        globalThis.ODA = { createElement: (tag, props) => ({ tag, props }) };
        try {
            popDef.$observers._titleExplorer.call(fakePop, { id: 'x' }, { label: 'Создать провайдера ИИ' });
            assert.equal(calls.length, 0, 'при заданном TITLE.label item-popover не добавляет второй заголовок item-node-explorer');
            popDef.$observers._titleExplorer.call(fakePop, { id: 'x' }, { label: '' });
            assert.equal(calls.length, 1, 'без TITLE.label item-popover рисует навигатор item-node-explorer');
        }
        finally {
            globalThis.ODA = prevOda;
        }
    });

    it('10. Автоматический инкремент version класса (0 → 1 → 2) при правке определения, без инкремента на #system и .task', async () => {
        const projA = await srv.get_item('/PROJECTS/ProjA');
        await projA.create({ type: '$data', id: 'VersionedCat', label: 'Версионируемый', ...as(EMP) });
        const cat = await srv.get_item('/PROJECTS/ProjA/VersionedCat');
        await cat.init;
        assert.equal(cat.DATA?.version, 0, 'созданный класс имеет version: 0');

        // Сохранение мета-файла readme.md инкрементирует version
        await cat.meta_folder.save_file({ filename: 'readme.md', post: '# Версия 1', ...as(BOSS) });
        cat.reset();
        await cat.init;
        assert.equal(cat.DATA?.version, 1, 'правка readme.md в метапапке инкрементирует version → 1');

        // Удаление мета-файла также инкрементирует version
        const readmeItem = await cat.meta_folder.get_item('readme.md');
        await readmeItem.delete(as(BOSS));
        cat.reset();
        await cat.init;
        assert.equal(cat.DATA?.version, 2, 'удаление файла из метапапки инкрементирует version → 2');

        // Запись в #system и ai/memory.md не инкрементирует version
        await cat.save_secret({ filename: 'local.json', post: '{"k":"v"}', ...as(BOSS) });
        cat.reset();
        await cat.init;
        assert.equal(cat.DATA?.version, 2, 'запись в #system не инкрементирует version');

        // Проверка специфичных полей GigaChat и Yandex в шаблонах пресетов (вынесены из универсального $provider)
        const { AI_PROVIDER_PRESETS, buildProviderClassScripts } = await import('../sources/modules/trainer/index.js');
        const gigaBuilt = buildProviderClassScripts(AI_PROVIDER_PRESETS.find(p => p.id === 'GigaChat'));
        assert.match(gigaBuilt.providerScript, /token/, 'шаблон GigaChat хранит свои OAuth-поля в собственном METADATA.STATIC');
        assert.match(gigaBuilt.providerScript, /authUrl/);
        assert.match(gigaBuilt.providerScript, /scope/);
        const yandexBuilt = buildProviderClassScripts(AI_PROVIDER_PRESETS.find(p => p.id === 'Yandex'));
        assert.match(yandexBuilt.providerScript, /folderId/, 'шаблон Yandex хранит folderId в собственном METADATA.STATIC');
    });

    it('11. Наследование моделей провайдера (create_inherit_candidates для $ai) и мультивыбор без переименования', async () => {
        const http = await import('node:http');
        const mockApi = http.createServer((req, res) => {
            if (req.url === '/v1/models') {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({
                    data: [
                        { id: 'Qwen/Qwen3-32B', max_model_len: 131072 },
                        { id: 'Qwen/Qwen3-TTS', capabilities: ['tts'] },
                        { id: 'already-added-model' },
                    ],
                }));
                return;
            }
            res.writeHead(404);
            res.end();
        });
        await new Promise(resolve => mockApi.listen(0, '127.0.0.1', resolve));
        const port = mockApi.address().port;
        try {
            const modelsRoot = await srv.get_item('/MODELS');
            await modelsRoot.create({ type: '$provider', id: 'MockAPI', label: 'Mock API', ...as(BOSS) });
            const prov = await srv.get_item('/MODELS/MockAPI');
            await prov.save({
                post: JSON.stringify({
                    label: 'Mock API',
                    protocol: 'openai',
                    baseUrl: `http://127.0.0.1:${port}/v1/chat/completions`,
                }),
                ...as(BOSS),
            });
            // Добавляем одну из 3 моделей заранее
            await prov.create({ type: '$ai', id: 'already-added-model', label: 'already-added-model', model: 'already-added-model', ...as(BOSS) });

            // Проверяем test_connection (прогревает кэш списка моделей)
            const tc = await prov.test_connection(as(BOSS));
            assert.equal(tc.ok, true, 'test_connection успешно подключился к API провайдера');

            // Запрашиваем кандидатов наследования для $ai через единый контракт create_inherit_list
            const candsRes = await prov.create_inherit_candidates({ type: '$ai', ...as(BOSS) });
            assert.equal(candsRes.registry, '');
            assert.equal(candsRes.refreshable, true);
            assert.equal(candsRes.candidates.length, 2, 'вернулись только 2 не добавленные модели из 3');
            const qwen32 = candsRes.candidates.find(c => c.createPayload?.model === 'Qwen/Qwen3-32B');
            const qwenTts = candsRes.candidates.find(c => c.createPayload?.model === 'Qwen/Qwen3-TTS');
            assert.ok(qwen32, 'кандидат Qwen/Qwen3-32B найден');
            assert.equal(qwen32.id, 'Qwen3-32B', 'короткое санированное имя папки');
            assert.equal(qwen32.createPayload?.maxTokens, 131072, 'подхвачен maxTokens из ответа API');
            assert.ok(qwenTts, 'кандидат Qwen/Qwen3-TTS найден');
            assert.equal(qwenTts.createPayload?.capabilities, 'tts', 'подхвачены capabilities из ответа API (строкой через запятую)');

            // Если API временно недоступен, без refresh используется кэш последнего успешного ответа
            await new Promise(resolve => mockApi.close(resolve));
            const cachedRes = await prov.create_inherit_candidates({ type: '$ai', ...as(BOSS) });
            assert.equal(cachedRes.candidates.length, 2, 'при временной недоступности API отдаётся кэшированный список');
            const forcedErrRes = await prov.create_inherit_candidates({ type: '$ai', refresh: 1, ...as(BOSS) });
            assert.ok(forcedErrRes.remoteError && forcedErrRes.remoteError.includes('/v1/models'), 'при refresh=1 и недоступном API возвращается диагностика tried');

            // Создаём обе модели (как мультивыбор в диалоге создания через createPayload)
            for (const c of [qwen32, qwenTts]) {
                await prov.create({
                    type: '$ai',
                    id: c.id,
                    label: c.label,
                    ...c.createPayload,
                    ...as(BOSS),
                });
            }
            const created32 = await srv.get_item('/MODELS/MockAPI/Qwen3-32B');
            await created32.init;
            assert.equal(created32.DATA?.model, 'Qwen/Qwen3-32B');
            assert.equal(created32.DATA?.maxTokens, 131072);
            assert.ok(!created32.DATA?.ancestor, 'у модели из списка провайдера ancestor не ставится');

            // После добавления всех 3 моделей список кандидатов пуст и allInstalled === true (из кэша)
            const afterRes = await prov.create_inherit_candidates({ type: '$ai', ...as(BOSS) });
            assert.equal(afterRes.candidates.length, 0);
            assert.equal(afterRes.allInstalled, true);

            // Диалог создания универсален: без спец-веток createKind === 'ai' / providerModel, с мультивыбором и автопереключением на «Наследованием»
            const createSrc = fs.readFileSync(path.join(ROOT, '$server/$folder/$class/handlers/pages/form/system/actions/create/$handler/class.js'), 'utf-8');
            assert.ok(createSrc.includes('selectedCandidates'), 'мультивыбор кандидатов реализован');
            assert.ok(!createSrc.includes('Имя создаваемого наследника'), 'поле переименования при наследовании удалено');
            assert.ok(!createSrc.includes("createKind === 'ai'"), 'в диалоге create нет спец-ветвлений под createKind === ai');
            assert.ok(!createSrc.includes('providerModel'), 'в диалоге create нет спец-флага providerModel');
        }
        finally {
            try { mockApi.close(); } catch { /* already closed */ }
        }
    });
});
