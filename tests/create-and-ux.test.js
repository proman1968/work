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
        '$server/$folder/$class/handlers/methods/create/$handler/class.js',
        '$server/$folder/handlers/methods/create/$handler/class.js',
        '$server/$folder/handlers/methods/info/$handler/class.js',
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
        assert.ok(treeSrc.includes(':auto-run="!isCategory && $pdp.autoRun"'), 'tree.js отключает autoRun для категорий');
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

    it('5. Матрица системных методов «Создать <Тип>» на всех типах WORK (без $domain)', async () => {
        // Корень / → подменю «Создать» с 5 корневыми типами (для корневого босса) и скрыто для сотрудника
        const rootBossMethods = await srv.handlers({ path: '/methods', ...as(BOSS) });
        const rootCreate = (rootBossMethods?.items || []).find(i => i.id === 'create');
        assert.equal(rootCreate?.type, '$folder', 'в корне WORK при 5 типах — подменю «Создать»');
        const rootTypes = (rootCreate.items || []).map(i => i.createType).sort();
        assert.deepEqual(rootTypes, ['$node', '$plugin', '$project', '$provider', '$user']);
        assert.ok(!rootTypes.includes('$domain'), '$domain не предлагается в корне');

        const rootEmpMethods = await srv.handlers({ path: '/methods', ...as(EMP) });
        assert.equal((rootEmpMethods?.items || []).find(i => i.id === 'create' || String(i.id || '').startsWith('create_')), undefined, 'сотруднику в корне «Создать» скрыто');

        // Однотипные контейнеры и узлы → сразу прямой пункт «Создать <Тип>»
        const singleCases = [
            ['/PROJECTS', BOSS, '$project', 'Создать проект'],
            ['/USERS', BOSS, '$user', 'Создать пользователя'],
            ['/MODELS', BOSS, '$provider', 'Создать провайдера ИИ'],
            ['/MODELS/OpenAI', BOSS, '$ai', 'Создать модель ИИ'],
            ['/PLUGINS', BOSS, '$plugin', 'Создать плагин'],
            ['/NODES', BOSS, '$node', 'Создать узел сети'],
            ['/PROJECTS/ProjA/Sales', EMP, '$role', 'Создать роль'],
        ];
        for (const [nodePath, uid, expType, expLabel] of singleCases) {
            const node = await srv.get_item(nodePath);
            const hm = await node.handlers({ path: '/methods', ...as(uid) });
            const hit = (hm?.items || []).find(i => i.id === 'create_' + expType.slice(1));
            assert.ok(hit, `${nodePath}: ожидался прямой метод create_${expType.slice(1)}`);
            assert.equal(hit.label, expLabel);
            assert.equal(hit.isAction, true);
        }

        // Конечные листья ($user человек, $ai, $node узел) → без create
        for (const leafPath of [`/USERS/${EMP}`, '/MODELS/OpenAI/gpt-4o', '/NODES/srv1']) {
            const leaf = await srv.get_item(leafPath);
            const hm = await leaf.handlers({ path: '/methods', ...as(BOSS) });
            const anyCreate = (hm?.items || []).find(i => i.id === 'create' || String(i.id || '').startsWith('create_'));
            assert.equal(anyCreate, undefined, `${leafPath}: на листе не должно быть методов создания`);
        }
    });

    it('6. Кандидаты наследования и реестры поддержки (create_inherit_candidates) + перенаправление контейнеров', async () => {
        const pluginsRoot = await srv.get_item('/PLUGINS');
        const nodesRoot = await srv.get_item('/NODES');
        const projA = await srv.get_item('/PROJECTS/ProjA');

        // В корневом /PLUGINS — реестр маркетплейса, в /NODES — реестр серверов
        const plugReg = await pluginsRoot.create_inherit_candidates({ type: '$plugin', ...as(BOSS) });
        assert.equal(plugReg.registry, 'marketplace');
        assert.deepEqual(plugReg.candidates, []);

        const nodeReg = await nodesRoot.create_inherit_candidates({ type: '$node', ...as(BOSS) });
        assert.equal(nodeReg.registry, 'network');

        // В проекте — наследование плагинов из /PLUGINS
        const projPlugCands = await projA.create_inherit_candidates({ type: '$plugin', ...as(EMP) });
        assert.equal(projPlugCands.registry, '');
        assert.ok(projPlugCands.candidates.some(c => c.path === '/PLUGINS/DemoPlug'), 'в проекте виден /PLUGINS/DemoPlug для наследования');

        // Создание плагина на $project автоматически кладёт его в <project>/PLUGINS/<id> с ancestor
        await projA.create({ type: '$plugin', id: 'DemoPlug', ancestor: '/PLUGINS/DemoPlug', ...as(EMP) });
        const instPlug = await srv.get_item('/PROJECTS/ProjA/PLUGINS/DemoPlug');
        assert.ok(instPlug, 'плагин автоматически создан в /PROJECTS/ProjA/PLUGINS/DemoPlug');
        await instPlug.init;
        assert.equal(instPlug.DATA?.ancestor, '/PLUGINS/DemoPlug');

        // В проекте — наследование $catalog видит /PLUGINS/DemoPlug/Items
        const projCatCands = await projA.create_inherit_candidates({ type: '$catalog', ...as(EMP) });
        assert.ok(projCatCands.candidates.some(c => c.id === 'Items'));

        // Создание проекта с корня / перенаправляется в /PROJECTS
        await srv.create({ type: '$project', id: 'ProjFromRoot', label: 'Из корня', ...as(BOSS) });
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
});
