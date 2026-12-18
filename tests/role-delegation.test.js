/**
 * Комплексный тест новой системы делегирования WORK:
 *  1. Иерархия `$project → $role → $role` + вложенные подпроекты `$project` (ниже всех ролей).
 *  2. 1 роль = 0 или 1 `USER`, вакантная роль проваливается вверх, совместительство.
 *  3. Монотонное сужение `LINKS` сверху вниз (`minAccess`), отзыв прав, запрет `none`, делегирование модулей.
 *  4. Транзитная видимость и запрет открытия форм вышестоящих узлов без назначения.
 *  5. Самостоятельное делегирование вниз (USER родительской роли управляет дочерней, но не расширяет себе права).
 *  6. Изоляция БД `work.db` для подпроектов (`resolveBasePath` по ближайшему `$project`).
 *  7. Единое хранилище задач `.task` в `$project`, фильтрация в `$role` по `rolePath`, каскадный `move_class` и перепривязка при удалении `$role`.
 *  8. Вертикальные границы `ask_agent` (запрет переходов «вбок») и ограничение агента `$role` правами роли.
 *  9. Атрибуты `color` (без каскада на дочерние узлы) и `iconSize` (`large`/`medium`/`small`).
 */
import '../sources/reactor.js';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { $server } from '../sources/server/server.js';
import { invoke } from '../sources/server/access/gateway.js';
import * as LINKS from '../sources/server/access/links.js';
import { closeIndexDb } from '../sources/host/index-db.js';
import { closeDataDb } from '../sources/data/db.js';
import { resolveBasePath } from '../sources/data/api.js';
import { askAgent } from '../sources/modules/agent/twin-bus.js';
import { classTools } from '../sources/modules/agent/tools/work/classes.js';
import { listNodeTasks } from '../sources/modules/agent/node-rules.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const ADMIN = 'RA000000000001';
const PROJ_BOSS = 'RB000000000001';
const BUH_USER = 'RU000000000001';
const CASHIER_USER = 'RU000000000002';
const HR_USER = 'RU000000000003';
const SUB_BOSS = 'RU000000000004';
const NOBODY = 'RN000000000001';

let tmp, prev, prevDev;
const as = uid => ({ session: { uid, principal: { kind: 'user', id: uid } } });
const byTool = Object.fromEntries(classTools.map(t => [t.name, t]));

function write(rel, content) {
    const full = path.join(tmp, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, 'utf-8');
}

function copyFromRepo(rel) {
    write(rel, fs.readFileSync(path.join(ROOT, rel), 'utf-8'));
}

before(async () => {
    prev = process.cwd();
    prevDev = process.env.WORK_DEV;
    delete process.env.WORK_DEV;
    tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'work-role-deleg-'));

    write('$server/class.js', `export default { label: 'WORK', '#security': { BOSS: ['${ADMIN}'] } }`);
    for (const rel of [
        '$server/$folder/class.js',
        '$server/$folder/$class/class.js',
        '$server/$folder/$file/class.js',
        '$server/$folder/$file/$data/class.js',
        '$server/$folder/$file/$task/class.js',
        '$server/$folder/$class/$domain/class.js',
        '$server/$folder/$class/$plugin/class.js',
        '$server/$folder/$class/$plugin/$module/class.js',
        '$server/$folder/$class/$structure/class.js',
        '$server/$folder/$class/$structure/$server/class.js',
        '$server/$folder/$class/$structure/$project/class.js',
        '$server/$folder/$class/$structure/$role/class.js',
        '$server/$folder/$class/$structure/$user/class.js',
        '$server/$folder/$class/$data/class.js',
        '$server/$folder/$class/$data/$catalog/class.js',
        '$server/$folder/$class/$data/$operation/class.js',
        '$server/$folder/handlers/pages/form/system/$handler/class.js',
        '$server/$folder/handlers/pages/form/system/folder/$handler/class.js',
        '$server/$folder/handlers/pages/form/system/actions/$handler/class.js',
        '$server/$folder/handlers/pages/form/system/actions/create/$handler/class.js',
        '$server/$folder/handlers/pages/form/system/actions/delete/$handler/class.js',
        '$server/$folder/handlers/pages/form/system/actions/info/$handler/class.js',
        '$server/$folder/$class/handlers/pages/form/system/$handler/class.js',
        '$server/$folder/$class/handlers/pages/form/system/requisites/$handler/class.js',
        '$server/$folder/$class/handlers/pages/form/system/structure/$handler/class.js',
        '$server/$folder/$class/handlers/pages/form/system/actions/create/$handler/class.js',
        '$server/$folder/$class/handlers/pages/form/system/actions/export/$handler/class.js',
        '$server/$folder/$class/handlers/pages/form/system/actions/update/$handler/class.js',
        '$server/$folder/$class/$structure/handlers/pages/form/chat/$handler/class.js',
        '$server/$folder/lib/delegation/delegation.js',
        '$server/$folder/handlers/methods/help/$handler/class.js',
        '$server/$folder/$class/$plugin/class.js',
        '$server/$folder/$class/$data/$catalog/$virtual/class.js',
        '$server/$folder/$class/$data/$struct/class.js',
        '$server/$folder/$class/$data/$register/class.js',
        '$server/$folder/$class/$data/$register/$account/class.js',
        'PROJECTS/$domain/class.js',
        'USERS/$user/class.js',
        'PLUGINS/$domain/class.js',
    ]) {
        if (fs.existsSync(path.join(ROOT, rel)))
            copyFromRepo(rel);
        else
            write(rel, 'export default {}');
    }

    for (const [uid, label] of [
        [ADMIN, 'Админ WORK'],
        [PROJ_BOSS, 'Директор Организации'],
        [BUH_USER, 'Главбух'],
        [CASHIER_USER, 'Кассир'],
        [HR_USER, 'Кадровик'],
        [SUB_BOSS, 'Руководитель подпроекта'],
        [NOBODY, 'Посторонний'],
    ]) {
        write(`USERS/${uid}/$user/class.js`, `export default { label: '${label}' }`);
    }

    // Проект «Моя организация»
    write('PROJECTS/Org/$project/class.js', `export default {
        label: 'Моя организация',
        color: '#1d4ed8',
        '#security': { BOSS: ['${PROJ_BOSS}'] },
    }`);
    write('PROJECTS/Org/MODULES/$domain/class.js', `export default { label: 'Модули' }`);
    write('PROJECTS/Org/MODULES/Register/$module/class.js', `export default { label: 'Учёт' }`);
    write('PROJECTS/Org/MODULES/Register/CATALOGS/$catalog/class.js', `export default { label: 'Справочники' }`);
    write('PROJECTS/Org/MODULES/Register/CATALOGS/Items/$catalog/class.js', `export default {
        label: 'Товары',
        color: '#059669',
        METADATA: { FIELDS: [{ id: 'name', required: true }] },
    }`);
    write('PROJECTS/Org/MODULES/Register/CATALOGS/Secret/$catalog/class.js', `export default {
        label: 'Секретный справочник',
        METADATA: { FIELDS: [{ id: 'name', required: true }] },
    }`);
    write('PROJECTS/Org/MODULES/Register/OPERATIONS/$operation/class.js', `export default { label: 'Операции' }`);
    write('PROJECTS/Org/MODULES/Register/OPERATIONS/Cash/$operation/class.js', `export default {
        label: 'Касса',
        METADATA: { FIELDS: [{ id: 'name', required: true }] },
    }`);

    // Роли внутри проекта: Бухгалтерия → Кассир, Кадровик, Вакантная
    write('PROJECTS/Org/accounting/$role/class.js', `export default {
        label: 'Бухгалтерия',
        color: '#7c3aed',
        '#security': {
            USER: '${BUH_USER}',
            LINKS: [
                { id: '/PROJECTS/Org/MODULES/Register', access: 'write' },
                { id: '/PROJECTS/Org/MODULES/Register/CATALOGS/Secret', access: 'none' },
            ],
        },
    }`);
    write('PROJECTS/Org/accounting/cashier/$role/class.js', `export default {
        label: 'Кассир',
        '#security': {
            USER: '${CASHIER_USER}',
            LINKS: [
                { id: '/PROJECTS/Org/MODULES/Register/OPERATIONS/Cash', access: 'create' },
                { id: '/PROJECTS/Org/MODULES/Register/CATALOGS/Items', access: 'read' },
                { id: '/PROJECTS/Org/MODULES/Register/CATALOGS/Secret', access: 'delete' },
            ],
        },
    }`);
    write('PROJECTS/Org/accounting/hr/$role/class.js', `export default {
        label: 'Специалист по кадрам',
        '#security': {
            USER: '${HR_USER}',
            LINKS: [
                { id: '/PROJECTS/Org/MODULES/Register/CATALOGS/Items', access: 'read' },
            ],
        },
    }`);
    write('PROJECTS/Org/accounting/vacant_role/$role/class.js', `export default {
        label: 'Вакантная роль',
        '#security': {
            LINKS: [
                { id: '/PROJECTS/Org/MODULES/Register/CATALOGS/Items', access: 'write' },
            ],
        },
    }`);

    // Подпроект внутри проекта (должен отображаться ниже всех ролей и иметь свою БД)
    write('PROJECTS/Org/SubProject/$project/class.js', `export default {
        label: 'Подпроект Альфа',
        '#security': { BOSS: ['${SUB_BOSS}'] },
    }`);
    write('PROJECTS/Org/SubProject/MODULES/$domain/class.js', `export default { label: 'Модули' }`);
    write('PROJECTS/Org/SubProject/MODULES/SubReg/$module/class.js', `export default { label: 'Учёт подпроекта' }`);
    write('PROJECTS/Org/SubProject/MODULES/SubReg/SubItems/$catalog/class.js', `export default {
        label: 'Товары подпроекта',
        METADATA: { FIELDS: [{ id: 'name', required: true }] },
    }`);

    process.chdir(tmp);
    globalThis.WORK = new $server();
    await globalThis.WORK.init;
    LINKS.reset();
});

after(async () => {
    await new Promise(r => setTimeout(r, 250));
    await closeDataDb();
    closeIndexDb();
    process.chdir(prev);
    if (prevDev !== undefined)
        process.env.WORK_DEV = prevDev;
    try { await fsp.rm(tmp, { recursive: true, force: true }); } catch { /* windows */ }
});

describe('Новая система делегирования ($role, монотонное сужение, подпроекты, задачи, цвет)', () => {
    it('1. Порядок узлов в $project (роли выше подпроектов), iconSize и color без каскада', async () => {
        const org = await WORK.get_item('/PROJECTS/Org');
        const accounting = await WORK.get_item('/PROJECTS/Org/accounting');
        const cashier = await WORK.get_item('/PROJECTS/Org/accounting/cashier');
        const itemsCls = await WORK.get_item('/PROJECTS/Org/MODULES/Register/CATALOGS/Items');
        const regMod = await WORK.get_item('/PROJECTS/Org/MODULES/Register');

        const orgInfo = await org.info(as(PROJ_BOSS));
        const accInfo = await accounting.info(as(PROJ_BOSS));
        const cashInfo = await cashier.info(as(PROJ_BOSS));
        const modInfo = await regMod.info(as(PROJ_BOSS));
        const itemInfo = await itemsCls.info(as(PROJ_BOSS));

        assert.equal(orgInfo.iconSize, 'large');
        assert.equal(accInfo.iconSize, 'medium', '$role имеет средний размер иконки');
        assert.equal(modInfo.iconSize, 'medium', '$module имеет средний размер иконки');
        assert.equal(itemInfo.iconSize, 'small', 'обычный класс — small');

        assert.equal(orgInfo.color, '#1d4ed8');
        assert.equal(accInfo.color, '#7c3aed');
        assert.notEqual(cashInfo.color, accInfo.color, 'цвет родительской роли не перекрашивает дочернюю');
        assert.equal(itemInfo.color, '#059669');

        const mainInfo = await org.info({ deep: 1, tree: 'main', ...as(PROJ_BOSS) });
        const ids = (mainInfo.items || []).map(i => i.id);
        assert.ok(ids.indexOf('accounting') >= 0 && ids.indexOf('SubProject') >= 0);
        assert.ok(ids.indexOf('accounting') < ids.indexOf('SubProject'), 'подпроекты $project отображаются ниже всех ролей $role');
    });

    it('2. Монотонное сужение LINKS сверху вниз, запрет none, делегирование модулей и индикация cappedByParent', async () => {
        const cashOp = await WORK.get_item('/PROJECTS/Org/MODULES/Register/OPERATIONS/Cash');
        const itemsCls = await WORK.get_item('/PROJECTS/Org/MODULES/Register/CATALOGS/Items');
        const secretCls = await WORK.get_item('/PROJECTS/Org/MODULES/Register/CATALOGS/Secret');
        const regMod = await WORK.get_item('/PROJECTS/Org/MODULES/Register');
        const cashier = await WORK.get_item('/PROJECTS/Org/accounting/cashier');

        // Главбух получил модуль Register целиком на write, кроме Secret (none)
        assert.equal(await regMod.canSee(regMod, as(BUH_USER)), true, 'делегированный модуль виден роли');
        assert.equal(await cashOp.data_access(as(BUH_USER)), 'write');
        assert.equal(await itemsCls.data_access(as(BUH_USER)), 'write');
        assert.equal(await secretCls.data_access(as(BUH_USER)), null, 'запрет none отрезает Secret у Бухгалтерии');
        await assert.rejects(() => regMod.read_secret({ filename: 'k.json', ...as(BUH_USER) }), /Доступ запрещён/, 'секреты модуля закрыты от роли');

        // Кассир указал Cash=create, но родитель (Бухгалтерия) имеет write → сужается до write!
        assert.equal(await cashOp.data_access(as(CASHIER_USER)), 'write', 'create у Кассира сжалось до write родителя');
        assert.equal(await itemsCls.data_access(as(CASHIER_USER)), 'read', 'read у Кассира');
        assert.equal(await secretCls.data_access(as(CASHIER_USER)), null, 'даже с delete у Кассира Secret закрыт родителем');

        // В role_access_info у Кассира стоит флаг cappedByParent
        const rInfo = await cashier.role_access_info(as(BUH_USER));
        const cashEff = rInfo.effectiveLinks.find(l => l.id.endsWith('/Cash'));
        assert.equal(cashEff.ownAccess, 'create');
        assert.equal(cashEff.access, 'write');
        assert.equal(cashEff.cappedByParent, true);

        const secEff = rInfo.effectiveLinks.find(l => l.id.endsWith('/Secret'));
        assert.equal(secEff.access, 'none');
        assert.equal(secEff.cappedByParent, true);
    });

    it('3. Вакантная роль автоматически проваливается к вышестоящему USER / BOSS', async () => {
        const vacant = await WORK.get_item('/PROJECTS/Org/accounting/vacant_role');
        const effUser = await vacant.effectiveRoleUser();
        assert.equal(effUser.uid, BUH_USER);
        assert.equal(effUser.inherited, true);
        assert.equal(effUser.fromPath, '/PROJECTS/Org/accounting');

        assert.deepEqual(await vacant.roles(as(BUH_USER)), ['USER'], 'вышестоящий USER получает доступ к вакантной роли');
        assert.deepEqual(await vacant.roles(as(PROJ_BOSS)), ['BOSS'], 'BOSS проекта получает BOSS на роли');
        assert.deepEqual(await vacant.roles(as(CASHIER_USER)), [], 'соседняя роль доступа не получает');
    });

    it('4. Транзитная видимость и запрет открытия форм вышестоящих узлов без назначения', async () => {
        const org = await WORK.get_item('/PROJECTS/Org');
        const accounting = await WORK.get_item('/PROJECTS/Org/accounting');
        const cashier = await WORK.get_item('/PROJECTS/Org/accounting/cashier');

        // Кассир видит транзитный путь в дереве
        assert.equal(await org.allowAccess(as(CASHIER_USER)), true);
        assert.equal(await accounting.allowAccess(as(CASHIER_USER)), true);
        assert.equal(await cashier.allowAccess(as(CASHIER_USER)), true);

        // Вышестоящие узлы — transitOnly, их формы закрыты!
        assert.equal(await org.isTransitOnly(as(CASHIER_USER)), true);
        assert.equal(await accounting.isTransitOnly(as(CASHIER_USER)), true);
        assert.equal(await cashier.isTransitOnly(as(CASHIER_USER)), false);

        const orgInfo = await org.info(as(CASHIER_USER));
        assert.equal(orgInfo.transitOnly, true);

        const orgForm = await org.handlers({ path: '//form', ...as(CASHIER_USER) });
        const orgViews = (orgForm?.items || []).filter(i => i.type === '$handler' && i.usable !== false);
        assert.deepEqual(orgViews, [], 'форму транзитного $project открыть невозможно');

        const accForm = await accounting.handlers({ path: '//form', ...as(CASHIER_USER) });
        const accViews = (accForm?.items || []).filter(i => i.type === '$handler' && i.usable !== false);
        assert.deepEqual(accViews, [], 'форму транзитной вышестоящей $role открыть невозможно');

        // На своей роли Кассира форма открывается
        const cashForm = await cashier.handlers({ path: '//form', ...as(CASHIER_USER) });
        const cashViews = (cashForm?.items || []).filter(i => i.type === '$handler' && i.usable !== false).map(i => i.id);
        assert.ok(cashViews.includes('chat'), 'на своей роли открывается чат');
    });

    it('5. Самостоятельное делегирование вниз: Главбух управляет дочерними ролями, но не расширяет себе права', async () => {
        const accounting = await WORK.get_item('/PROJECTS/Org/accounting');
        const cashier = await WORK.get_item('/PROJECTS/Org/accounting/cashier');

        // Главбух НЕ может расширить права сам себе на /accounting
        await assert.rejects(
            () => accounting.security_update({
                ...as(BUH_USER),
                post: JSON.stringify({ security: { USER: BUH_USER, LINKS: [{ id: '/PROJECTS/Org/MODULES/Register/CATALOGS/Secret', access: 'delete' }] } }),
            }),
            /Доступ запрещён/
        );

        // Главбух МОЖЕТ настраивать дочернюю роль /accounting/cashier
        const res = await cashier.security_update({
            ...as(BUH_USER),
            post: JSON.stringify({
                security: {
                    USER: CASHIER_USER,
                    LINKS: [
                        { id: '/PROJECTS/Org/MODULES/Register/OPERATIONS/Cash', access: 'write' },
                        { id: '/PROJECTS/Org/MODULES/Register/CATALOGS/Items', access: 'read' },
                    ],
                },
            }),
        });
        assert.equal(res.ok, true);

        // Главбух МОЖЕТ создать новую дочернюю роль под /accounting
        await accounting.create({ id: 'junior_acc', type: '$role', label: 'Младший бухгалтер', ...as(BUH_USER) });
        const junior = await WORK.get_item('/PROJECTS/Org/accounting/junior_acc');
        assert.equal(junior.type, '$role');
    });

    it('6. Подпроект: своя изолированная БД work.db и изоляция от ролей родительского проекта', async () => {
        const subItems = await WORK.get_item('/PROJECTS/Org/SubProject/MODULES/SubReg/SubItems');
        const orgItems = await WORK.get_item('/PROJECTS/Org/MODULES/Register/CATALOGS/Items');

        assert.equal(resolveBasePath(orgItems), '/PROJECTS/Org');
        assert.equal(resolveBasePath(subItems), '/PROJECTS/Org/SubProject', 'resolveBasePath находит ближайший $project');

        await orgItems.db_create({ post: { name: 'Товар родителя' }, ...as(PROJ_BOSS) });
        await subItems.db_create({ post: { name: 'Товар подпроекта' }, ...as(SUB_BOSS) });

        assert.ok(fs.existsSync(path.join(tmp, 'PROJECTS/Org/$project/#system/work.db')));
        assert.ok(fs.existsSync(path.join(tmp, 'PROJECTS/Org/SubProject/$project/#system/work.db')));

        // BOSS родительского проекта наследуется вниз на подпроект, а Главбух родителя — нет
        const subProj = await WORK.get_item('/PROJECTS/Org/SubProject');
        assert.deepEqual(await subProj.roles(as(PROJ_BOSS)), ['BOSS']);
        assert.deepEqual(await subProj.roles(as(BUH_USER)), [], 'роль родительского проекта не проникает в подпроект');
    });

    it('7. Задачи (.task): физически в $project, ссылки в $role, каскадный move_class и сохранность при удалении роли', async () => {
        const org = await WORK.get_item('/PROJECTS/Org');
        const accounting = await WORK.get_item('/PROJECTS/Org/accounting');
        const cashier = await WORK.get_item('/PROJECTS/Org/accounting/cashier');
        const hr = await WORK.get_item('/PROJECTS/Org/accounting/hr');

        // Сохраняем задачу от имени роли Кассир
        const taskBody = {
            type: 'task',
            version: 2,
            name: 'Сверка кассы',
            items: [{ type: 'user', content: 'Сверь кассу за день' }],
        };
        const saved = await cashier.save_file({
            filename: 'сверка.task',
            post: JSON.stringify(taskBody),
            skip_file_handler: true,
            ...as(CASHIER_USER),
        });
        assert.ok(saved);

        // Физически файл лежит в PROJECTS/Org/$project/task/..., а в cashier/$role/task нет ничего
        assert.equal(fs.existsSync(path.join(tmp, 'PROJECTS/Org/accounting/cashier/$role/task')), false, 'в $role нет физической папки task/');
        assert.equal(fs.existsSync(path.join(tmp, 'PROJECTS/Org/$project/task')), true, 'все задачи лежат в $project/task/');

        // Проект видит все задачи, Бухгалтерия видит задачи дочернего Кассира, Кассир видит свою, Кадровик — нет
        const orgTasks = await listNodeTasks(org, as(PROJ_BOSS));
        const accTasks = await listNodeTasks(accounting, as(BUH_USER));
        const cashTasks = await listNodeTasks(cashier, as(CASHIER_USER));
        const hrTasks = await listNodeTasks(hr, as(HR_USER));
        assert.equal(orgTasks.tasks.length, 1);
        assert.equal(accTasks.tasks.length, 1);
        assert.equal(cashTasks.tasks.length, 1);
        assert.equal(hrTasks.tasks.length, 0, 'соседняя роль не видит задачи Кассира');

        // Переименование роли junior_acc и удаление роли с детьми
        const bossCtx = { session: as(PROJ_BOSS).session, place: org, role: 'BOSS' };
        await assert.rejects(
            () => byTool.delete_class.run({ path: '/PROJECTS/Org/accounting' }, bossCtx),
            /дочерние роли/,
            'удаление нелистовой роли без allow_delete_children заблокировано'
        );

        // Переименование Кассира → каскадно обновляет rolePath в задаче
        await byTool.move_class.run({ path: '/PROJECTS/Org/accounting/cashier', new_id: 'cashier_main' }, bossCtx);
        const renamedCashier = await WORK.get_item('/PROJECTS/Org/accounting/cashier_main');
        const renamedTasks = await listNodeTasks(renamedCashier, as(CASHIER_USER));
        assert.equal(renamedTasks.tasks.length, 1);
        assert.equal(renamedTasks.tasks[0].rolePath, '/PROJECTS/Org/accounting/cashier_main');

        // Удаление роли cashier_main НЕ теряет задачу — она перепривязывается к родителю (accounting)
        await byTool.delete_class.run({ path: '/PROJECTS/Org/accounting/cashier_main' }, bossCtx);
        const afterDelOrg = await listNodeTasks(org, as(PROJ_BOSS));
        const afterDelAcc = await listNodeTasks(accounting, as(BUH_USER));
        assert.equal(afterDelOrg.tasks.length, 1, 'задача сохранилась в проекте после удаления роли');
        assert.equal(afterDelAcc.tasks.length, 1, 'задача перепривязана к родительской роли');
        assert.equal(afterDelAcc.tasks[0].rolePath, '/PROJECTS/Org/accounting');
    });

    it('8. ask_agent: вертикальные границы между $role и ограничение агента $role её правами даже от BOSS', async () => {
        // Прямой переход «вбок» между соседними ролями (hr → vacant_role) запрещён
        await assert.rejects(
            () => askAgent({
                fromPath: '/PROJECTS/Org/accounting/hr',
                targetPath: '/PROJECTS/Org/accounting/vacant_role',
                question: 'Привет сбоку',
                session: as(PROJ_BOSS).session,
                runner: async () => ({ answer: 'ok' }),
            }),
            /переход «вбок» к соседней роли запрещён/
        );

        // Вертикальный вызов (Org → accounting → hr) разрешён, и агент hr получает twinRoleOnly: true
        let capturedSession = null;
        const res = await askAgent({
            fromPath: '/PROJECTS/Org/accounting',
            targetPath: '/PROJECTS/Org/accounting/hr',
            question: 'Проверь список товаров',
            session: as(PROJ_BOSS).session,
            runner: async ({ session }) => {
                capturedSession = session;
                const itemsCls = await WORK.get_item('/PROJECTS/Org/MODULES/Register/CATALOGS/Items');
                const secretCls = await WORK.get_item('/PROJECTS/Org/MODULES/Register/CATALOGS/Secret');
                return {
                    content: JSON.stringify({
                        itemsAccess: await itemsCls.data_access({ session }),
                        secretAccess: await secretCls.data_access({ session }),
                    }),
                };
            },
        });
        assert.equal(capturedSession.twinRoleOnly, true, 'агент $role всегда ограничен правами своей роли');
        const parsed = JSON.parse(res.answer);
        assert.equal(parsed.itemsAccess, 'read', 'агент hr видит делегированный класс Items на read');
        assert.equal(parsed.secretAccess, null, 'агент hr не видит Secret даже при вызове от BOSS');
    });

    it('9. staff_tree строит дерево структур от текущей точки и saveNodeSecurity обновляет USER/LINKS независимо', async () => {
        const org = await WORK.get_item('/PROJECTS/Org');
        const accounting = await WORK.get_item('/PROJECTS/Org/accounting');

        // Дерево от корня WORK содержит Org, под ним accounting (и его детей) и SubProject ниже ролей
        const rootTree = await WORK.staff_tree(as(PROJ_BOSS));
        const orgNode = (rootTree?.root?.children || []).find(c => c.path === '/PROJECTS/Org');
        assert.ok(orgNode, 'в staff_tree от WORK виден проект Org');
        const childPaths = (orgNode.children || []).map(c => c.path);
        const accIdx = childPaths.indexOf('/PROJECTS/Org/accounting');
        const subIdx = childPaths.indexOf('/PROJECTS/Org/SubProject');
        assert.ok(accIdx >= 0 && subIdx >= 0 && accIdx < subIdx, 'в staff_tree роли отображаются выше подпроектов');

        // Дерево от $project и $role
        const orgTree = await org.staff_tree(as(PROJ_BOSS));
        assert.equal(orgTree?.root?.path, '/PROJECTS/Org');
        assert.equal(orgTree?.root?.user, PROJ_BOSS);
        assert.ok(Array.isArray(orgTree?.root?.childKinds) && orgTree.root.childKinds.length >= 2);
        const accTree = await accounting.staff_tree(as(BUH_USER));
        assert.equal(accTree?.root?.path, '/PROJECTS/Org/accounting');
        assert.equal(accTree?.root?.canManage, false, 'текущий USER не может переназначать свою собственную роль');
        assert.ok((accTree?.root?.children || []).every(c => c.canManage === true), 'но может управлять дочерними ролями');

        // Частичное сохранение USER на роли не затирает её LINKS, и наоборот
        const { saveNodeSecurity } = await import('../sources/modules/agent/node-rules.js');
        const linksBefore = [...(accounting.DATA?.['#security']?.LINKS || [])];
        assert.ok(linksBefore.length > 0);
        await saveNodeSecurity(accounting, {
            post: JSON.stringify({ security: { USER: HR_USER } }),
            skipNotifications: true,
            ...as(PROJ_BOSS),
        });
        assert.equal(accounting.DATA?.['#security']?.USER, HR_USER, 'USER обновлён');
        assert.equal((accounting.DATA?.['#security']?.LINKS || []).length, linksBefore.length, 'LINKS не затёрты при смене USER');

        await saveNodeSecurity(accounting, {
            post: JSON.stringify({ security: { LINKS: [{ id: '/PROJECTS/Org/MODULES/Register', access: 'read' }] } }),
            skipNotifications: true,
            ...as(PROJ_BOSS),
        });
        assert.equal(accounting.DATA?.['#security']?.USER, HR_USER, 'USER не затёрт при смене LINKS');
        assert.equal(accounting.DATA?.['#security']?.LINKS?.[0]?.access, 'read', 'LINKS обновлены');
    });

    it('10. Автоматическое письмо на email при назначении и снятии BOSS / USER (через релей сервера поддержки)', async () => {
        const { createLicenseServerApp } = await import('../license-server/src/index.js');
        const { syncWithLicenseHub } = await import('../sources/modules/license/index.js');
        const { saveNodeSecurity } = await import('../sources/modules/agent/node-rules.js');

        // Добавляем email пользователям во временном /USERS
        await fsp.writeFile(path.join(tmp, 'USERS', BUH_USER, '$user', 'class.js'), `export default { label: 'Главбух', email: 'buh@org.ru' }`, 'utf-8');
        await fsp.writeFile(path.join(tmp, 'USERS', HR_USER, '$user', 'class.js'), `export default { label: 'Кадровик', email: 'hr@org.ru' }`, 'utf-8');
        const uRoot = await WORK.$users;
        for (const u of await uRoot.items) {
            u.meta_folder?.reset?.();
            u.reset?.();
            if (typeof u.import === 'function')
                u.DATA = await u.import({ reset: true });
            await u.init?.catch?.(() => {});
        }

        const delivered = [];
        const hubApp = createLicenseServerApp({
            dataDir: path.join(tmp, 'hub-notify-data'),
            publicOrigin: 'http://127.0.0.1:0',
            skipSmsSend: true,
            sendSystemEmail: async (msg) => {
                delivered.push(msg);
                return { ok: true, messageId: `msg-${delivered.length}` };
            },
        });
        const hubSrv = await hubApp.listen(0, '127.0.0.1');
        const hubUrl = `http://127.0.0.1:${hubSrv.address().port}`;
        const prevPubKey = process.env.WORK_LICENSE_PUBLIC_KEY;
        process.env.WORK_LICENSE_PUBLIC_KEY = hubApp.store.authorityKeys.publicKey;
        try {
            const licDir = path.join(tmp, '$server', '#system');
            fs.mkdirSync(licDir, { recursive: true });
            await syncWithLicenseHub({ hubUrl, systemDir: licDir, licensePath: path.join(licDir, 'license.json') });

            const accounting = await WORK.get_item('/PROJECTS/Org/accounting');
            const res = await saveNodeSecurity(accounting, {
                post: JSON.stringify({
                    security: { USER: BUH_USER },
                    origin: 'http://localhost:8011',
                }),
                hubUrl,
                skipLocalMailer: true,
                ...as(PROJ_BOSS),
            });
            assert.equal(res.ok, true);
            assert.equal(res.notifications.length, 2, 'отправлены уведомления снятому и назначенному пользователю');
            assert.ok(
                res.notifications.every(n => n.sent && n.via === 'support-hub'),
                'оба письма ушли через сервер поддержки: ' + JSON.stringify(res.notifications)
            );

            const removedMsg = delivered.find(m => m.to === 'hr@org.ru');
            const assignedMsg = delivered.find(m => m.to === 'buh@org.ru');
            assert.ok(removedMsg && removedMsg.subject.includes('Снятие'), 'снятому пользователю отправлено письмо о снятии');
            assert.ok(assignedMsg && assignedMsg.subject.includes('Назначение'), 'новому пользователю отправлено письмо о назначении');
            assert.match(assignedMsg.actionUrl, /^http:\/\/localhost:8011\/#\/PROJECTS\/Org\/accounting\/~\/handlers\/pages\/form$/);
        }
        finally {
            if (prevPubKey === undefined)
                delete process.env.WORK_LICENSE_PUBLIC_KEY;
            else
                process.env.WORK_LICENSE_PUBLIC_KEY = prevPubKey;
            await new Promise(resolve => hubSrv.close(resolve));
        }
    });

    it('11. Единый #security.USER на проектах: сброс/наследование, запрет сброса корня, создание подпроекта с USER и наследование по умолчанию', async () => {
        const { saveNodeSecurity } = await import('../sources/modules/agent/node-rules.js');
        const org = await WORK.get_item('/PROJECTS/Org');

        // Сброс USER у проекта разрешён («Наследуется от родителя») и очищает устаревшее поле BOSS
        const resetOrg = await saveNodeSecurity(org, { post: JSON.stringify({ security: { USER: null } }), skipNotifications: true, ...as(ADMIN) });
        assert.equal(resetOrg.ok, true, 'сброс USER проекта разрешён');
        assert.equal(org.DATA['#security']?.USER, undefined);
        assert.equal(org.DATA['#security']?.BOSS, undefined, 'при сбросе USER устаревшее поле BOSS очищено');
        // Возвращаем ответственного проекта для последующих проверок
        await saveNodeSecurity(org, { post: JSON.stringify({ security: { USER: PROJ_BOSS } }), skipNotifications: true, ...as(ADMIN) });
        assert.equal(org.DATA['#security']?.USER, PROJ_BOSS);

        // На корне $server полный сброс USER по-прежнему запрещён
        await assert.rejects(
            () => saveNodeSecurity(WORK, { post: JSON.stringify({ security: { USER: null } }), skipNotifications: true, ...as(ADMIN) }),
            /конкретного пользователя/
        );

        // Сброс USER у подпроекта разрешён; затем замена USER пишет только #security.USER (без BOSS)
        const subProj = await WORK.get_item('/PROJECTS/Org/SubProject');
        const resetSub = await saveNodeSecurity(subProj, { post: JSON.stringify({ security: { USER: null } }), skipNotifications: true, ...as(PROJ_BOSS) });
        assert.equal(resetSub.ok, true, 'сброс USER подпроекта разрешён');
        assert.equal(subProj.DATA['#security']?.USER, undefined);
        assert.equal(subProj.DATA['#security']?.BOSS, undefined);
        await saveNodeSecurity(subProj, { post: JSON.stringify({ security: { USER: HR_USER } }), skipNotifications: true, ...as(PROJ_BOSS) });
        assert.equal(subProj.DATA['#security']?.USER, HR_USER);
        assert.equal(subProj.DATA['#security']?.BOSS, undefined);
        assert.deepEqual(await subProj.roles(as(HR_USER)), ['BOSS']);

        // Создание нового подпроекта без явного p.user автоматически проставляет USER родительского проекта
        await org.create({ id: 'Branch2', type: '$project', label: 'Филиал 2', ...as(PROJ_BOSS) });
        const branch2 = await WORK.get_item('/PROJECTS/Org/Branch2');
        assert.equal(branch2.DATA['#security']?.USER, PROJ_BOSS, 'подпроект автоматически получает USER родительского проекта');

        // Создание подпроекта с явным p.user
        await org.create({ id: 'Branch3', type: '$project', label: 'Филиал 3', user: CASHIER_USER, ...as(PROJ_BOSS) });
        const branch3 = await WORK.get_item('/PROJECTS/Org/Branch3');
        assert.equal(branch3.DATA['#security']?.USER, CASHIER_USER);
    });

    it('12. Назначение другой $structure в USER роли: динамическое разрешение, запрет циклов и чужих проектов', async () => {
        const { saveNodeSecurity } = await import('../sources/modules/agent/node-rules.js');
        const org = await WORK.get_item('/PROJECTS/Org');
        const hr = await WORK.get_item('/PROJECTS/Org/accounting/hr');
        const vacant = await WORK.get_item('/PROJECTS/Org/accounting/vacant_role');

        // Назначаем в вакантную роль ссылку на роль hr (/PROJECTS/Org/accounting/hr)
        await saveNodeSecurity(vacant, {
            post: JSON.stringify({ security: { USER: '/PROJECTS/Org/accounting/hr' } }),
            skipNotifications: true,
            ...as(PROJ_BOSS),
        });
        const eff = await vacant.effectiveRoleUser();
        assert.equal(eff.uid, HR_USER, 'фактический USER разрешается через целевую структуру');
        assert.equal(eff.viaStructure, '/PROJECTS/Org/accounting/hr');
        assert.deepEqual(await vacant.roles(as(HR_USER)), ['USER'], 'USER целевой структуры получает роль USER здесь');

        // Динамическая смена USER в hr автоматически переключает доступ и в vacant_role!
        await saveNodeSecurity(hr, {
            post: JSON.stringify({ security: { USER: CASHIER_USER } }),
            skipNotifications: true,
            ...as(PROJ_BOSS),
        });
        const effAfter = await vacant.effectiveRoleUser();
        assert.equal(effAfter.uid, CASHIER_USER);
        assert.deepEqual(await vacant.roles(as(CASHIER_USER)), ['USER']);
        assert.deepEqual(await vacant.roles(as(HR_USER)), []);

        // Запрет цикла: нельзя назначить hr -> vacant_role (т.к. vacant_role -> hr)
        await assert.rejects(
            () => saveNodeSecurity(hr, {
                post: JSON.stringify({ security: { USER: '/PROJECTS/Org/accounting/vacant_role' } }),
                skipNotifications: true,
                ...as(PROJ_BOSS),
            }),
            /цикл/i
        );

        // Запрет ссылки на чужой проект
        write('PROJECTS/Alien/$project/class.js', `export default { label: 'Чужой', '#security': { USER: '${NOBODY}' } }`);
        const projsDom = await WORK.get_item('/PROJECTS');
        projsDom?.reset?.();
        await assert.rejects(
            () => saveNodeSecurity(vacant, {
                post: JSON.stringify({ security: { USER: '/PROJECTS/Alien' } }),
                skipNotifications: true,
                ...as(PROJ_BOSS),
            }),
            /другого проекта/
        );
        // Восстановим исходного USER на hr
        await saveNodeSecurity(hr, { post: JSON.stringify({ security: { USER: HR_USER } }), skipNotifications: true, ...as(PROJ_BOSS) });
    });

    it('13. Журнал временных замещений #system/delegations.json: права на период, несколько записей, валидация и отзыв', async () => {
        const { saveNodeSecurity } = await import('../sources/modules/agent/node-rules.js');
        const branch = await WORK.get_item('/PROJECTS/Org/Branch2');
        const accounting = await WORK.get_item('/PROJECTS/Org/accounting');

        // Назначаем временное замещение на Branch2: PROJ_BOSS -> NOBODY (вчера..завтра)
        const today = new Date();
        const fmt = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
        const from = fmt(new Date(today.getTime() - 86400_000));
        const to = fmt(new Date(today.getTime() + 86400_000));

        const delRes = await branch.delegate_update({
            post: JSON.stringify({ user: NOBODY, from, to }),
            ...as(PROJ_BOSS),
        });
        assert.equal(delRes.ok, true);
        assert.equal(delRes.delegate.active, true);
        assert.equal(delRes.delegations.length, 1);
        assert.equal(delRes.delegations[0].status, 'active');
        assert.ok(delRes.created?.id, 'запись журнала получила id');

        // Журнал хранится в #system/delegations.json узла
        const journalPath = branch._secretPath?.('delegations.json');
        assert.ok(journalPath && fs.existsSync(journalPath), 'журнал замещений сохранён в #system/delegations.json');
        const stored = JSON.parse(fs.readFileSync(journalPath, 'utf-8'));
        assert.equal(stored[0].id, delRes.created.id);
        assert.equal(branch.DATA?.['#security']?.DELEGATE, undefined, 'в #security не пишется одиночное поле замещения');

        // Заместитель NOBODY получил права на Branch2, а основной владелец PROJ_BOSS своих прав не потерял
        assert.deepEqual(await branch.roles(as(NOBODY)), ['BOSS']);
        assert.deepEqual(await branch.roles(as(PROJ_BOSS)), ['BOSS']);

        // Уведомление о назначении пришло заместителю в чат личного кабинета (Консультант)
        const cabinetMessages = async uid => {
            const CHAT = await import('../sources/server/chat-threads.js');
            const node = await WORK.get_item('/USERS/' + uid);
            await node.init;
            const threads = await CHAT.listThreads(node, { ...as(uid), uid });
            return (threads || []).map(t => String(t.lastMessage?.content || '')).join('\n');
        };
        assert.match(await cabinetMessages(NOBODY), /переданы права/i, 'заместитель уведомлён в чате ЛК');

        // Второй активный заместитель не перетирает первый: активны оба
        const secondRes = await branch.delegate_update({ post: JSON.stringify({ user: HR_USER }), ...as(PROJ_BOSS) });
        assert.equal(secondRes.delegations.filter(r => r.status === 'active').length, 2, 'журнал хранит оба активных замещения');
        assert.deepEqual(await branch.roles(as(HR_USER)), ['BOSS']);
        assert.deepEqual(await branch.roles(as(NOBODY)), ['BOSS']);

        // Заместитель НЕ может сменить USER на замещаемой точке Branch2
        await assert.rejects(
            () => saveNodeSecurity(branch, { post: JSON.stringify({ security: { USER: NOBODY } }), skipNotifications: true, ...as(NOBODY) }),
            /Доступ запрещён/
        );

        // Заместитель НЕ может переделегировать права дальше (без цепочек делегирования)
        await assert.rejects(
            () => branch.delegate_update({ post: JSON.stringify({ user: HR_USER }), ...as(NOBODY) }),
            /Доступ запрещён/
        );

        // Сам USER роли accounting может назначить себе заместителя HR_USER
        await accounting.delegate_update({ post: JSON.stringify({ user: BUH_USER === accounting.DATA['#security'].USER ? HR_USER : BUH_USER }), ...as(accounting.DATA['#security'].USER) });
        const accTree = await accounting.staff_tree(as(PROJ_BOSS));
        assert.ok(accTree.root.delegate?.active, 'в staff_tree виден активный статус замещения');
        assert.ok(Array.isArray(accTree.root.delegations) && accTree.root.delegations.length === 1, 'в staff_tree виден журнал записей');
        const accRoleInfo = await accounting.role_access_info(as(PROJ_BOSS));
        assert.ok(accRoleInfo.delegationExcludeUsers.includes(BUH_USER), 'собственный USER роли исключён из кандидатов в заместители');
        assert.ok(accRoleInfo.delegationExcludeUsers.includes(PROJ_BOSS), 'владелец вышестоящего $project исключён из кандидатов в заместители');

        // Когда делегирует вышестоящий, реальный USER точки получает отдельное уведомление в чат ЛК
        await accounting.delegate_update({ post: JSON.stringify({ user: NOBODY }), ...as(PROJ_BOSS) });
        assert.match(await cabinetMessages(BUH_USER), /Назначен временный заместитель/i, 'реальный USER уведомлён вышестоящим');

        // Валидация: нельзя назначить заместителем собственного USER точки и нельзя дату окончания в прошлом
        await assert.rejects(
            () => branch.delegate_update({ post: JSON.stringify({ user: PROJ_BOSS }), ...as(PROJ_BOSS) }),
            /уже является ответственным/
        );
        await assert.rejects(
            () => branch.delegate_update({ post: JSON.stringify({ user: NOBODY, to: fmt(new Date(today.getTime() - 5 * 86400_000)) }), ...as(PROJ_BOSS) }),
            /не может быть в прошлом/
        );

        // Будущая дата создаёт отдельную запланированную запись, не перетирая активные
        const future = fmt(new Date(today.getTime() + 5 * 86400_000));
        const futureRes = await branch.delegate_update({ post: JSON.stringify({ user: NOBODY, from: future }), ...as(PROJ_BOSS) });
        assert.equal(futureRes.delegations.length, 3);
        const sched = futureRes.delegations.find(r => r.from === future);
        assert.equal(sched?.status, 'scheduled');
        assert.equal(futureRes.delegate.active, true, 'основное активное замещение не перетёрто запланированным');

        // Отзыв одной записи по id
        const revokeRes = await branch.delegate_update({ post: JSON.stringify({ revoke: sched.id }), ...as(PROJ_BOSS) });
        assert.equal(revokeRes.delegations.find(r => r.id === sched.id)?.status, 'revoked');
        assert.equal(revokeRes.delegate?.active, true);

        // Отзыв всех записей
        const clearRes = await branch.delegate_update({ post: JSON.stringify({ clear: true }), ...as(PROJ_BOSS) });
        assert.equal(clearRes.delegate, null);
        assert.ok(clearRes.delegations.every(r => r.status === 'revoked'), 'все записи отозваны');
        assert.deepEqual(await branch.roles(as(NOBODY)), [], 'после отзыва заместитель потерял права');
        assert.deepEqual(await branch.roles(as(HR_USER)), [], 'второй заместитель тоже потерял права');
    });

    it('14. Единое дерево handlers: methods, Система (порядок/группы) и Система → Действия (наследование по типам)', async () => {
        const org = await WORK.get_item('/PROJECTS/Org');
        const usersRoot = await WORK.get_item('/USERS');

        // Быстрые методы в /methods (без isMenu/isAction)
        const orgMethods = await org.handlers({ path: '/methods', ...as(PROJ_BOSS) });
        const mItems = (orgMethods?.items || []).filter(i => i.type === '$handler');
        const mById = Object.fromEntries(mItems.map(m => [m.id, m]));
        assert.equal(mById.help?.hasExecute, true, 'Справка доступна в /methods');
        assert.equal(mById.info, undefined, 'info перенесён в Система → Действия');

        // Вкладки Системы на проекте: группы по первому объявлению $handler — $folder → $class → $structure;
        // внутри группы order → label. Базовая группа ($folder: Действия 30, Файлы 95) идёт первой.
        const orgSys = await org.handlers({ path: '//form/system', ...as(PROJ_BOSS) });
        const sysIds = (orgSys?.items || []).map(i => i.id);
        assert.ok(sysIds.includes('structure'), 'в Системе у $project есть единая вкладка structure');
        assert.ok(sysIds.includes('actions'), 'в Системе у $project есть вкладка actions');
        assert.ok(sysIds.includes('folder'), 'в Системе у $project унаследована вкладка folder от $folder');
        assert.ok(sysIds.indexOf('actions') < sysIds.indexOf('folder'), 'Внутри группы $folder: Действия (30) перед Файлами (95)');
        assert.ok(sysIds.indexOf('folder') < sysIds.indexOf('requisites'), 'Группы: базовая $folder перед $class');
        assert.ok(sysIds.indexOf('requisites') < sysIds.indexOf('structure'), 'Внутри группы $class: Свойства (10) перед Структурой (20)');
        assert.equal(sysIds.includes('staff'), false, 'устаревшая вкладка staff заменена на structure');
        assert.equal(sysIds.includes('modules'), false, 'устаревшая вкладка modules заменена на structure');

        // Действия в Система → Действия (дочерние $handler в pages/form/system/actions/)
        const actNode = (orgSys?.items || []).find(i => i.id === 'actions');
        assert.equal(actNode?.layout, 'actions', 'actions использует декларативный layout: actions');
        const actItems = actNode?.items || [];
        const actById = Object.fromEntries(actItems.filter(i => i.type === '$handler').map(a => [a.id, a]));
        assert.equal(actById.create?.type, '$handler', 'на $project единый $handler create без серверного разворота');
        assert.equal(actById.create?.hasExecute, true);
        const orgSpecs = await org.create_specs(as(PROJ_BOSS));
        assert.ok(orgSpecs.specs.some(s => s.type === '$role'), 'в create_specs есть $role');
        assert.ok(orgSpecs.specs.some(s => s.type === '$plugin' && !s.container), 'в create_specs есть $plugin без контейнера PLUGINS');
        assert.ok(!orgSpecs.specs.some(s => s.type === '$domain'), '$domain не предлагается для создания');
        assert.equal(actById.delegate, undefined, 'делегирование перенесено в Структуру (кнопка рядом с USER), дубль в Действиях удалён');
        assert.equal(actById.export?.label, 'Сохранить в архив', 'Сохранить в архив унаследовано от $class');
        assert.equal(actById.update?.label, 'Обновить из архива', 'Обновить из архива унаследовано от $class');
        assert.equal(actById.info?.hasExecute, true, 'info унаследован от $folder');
        assert.equal(actById.delete?.hasExecute, true, 'delete унаследован от $folder');
        assert.equal(actById.archive, undefined, 'дубль archive удалён');
        // Порядок в полном дереве handlers() совпадает с порядком в //form/system/actions:
        // группа $folder (create 10, info 90, delete 999) → группа $class (export 50, update 55).
        const actIds = actItems.map(i => i.id);
        assert.deepEqual(actIds, ['create', 'info', 'delete', 'export', 'update'], 'порядок действий: группы по первому объявлению, внутри группы order → label');
        const fullTree = await org.handlers(as(PROJ_BOSS));
        const fullActions = fullTree?.items?.find(x => x.id === 'pages')?.items?.find(x => x.id === 'form')?.items?.find(x => x.id === 'system')?.items?.find(x => x.id === 'actions');
        assert.deepEqual((fullActions?.items || []).map(i => i.id), actIds, 'порядок действий в полном дереве (меню) 1-в-1 совпадает с формой Действия');

        // structure_tree отдаёт дерево дочерних элементов, роли в области видимости и childKinds
        const stTree = await org.structure_tree(as(PROJ_BOSS));
        assert.equal(stTree?.root?.isStructure, true);
        assert.equal(stTree?.root?.isProject, true);
        assert.ok(Array.isArray(stTree?.root?.childKinds) && stTree.root.childKinds.length > 0, 'у проекта есть допустимые типы для кнопки +');
        assert.ok((stTree?.rolesInScope || []).some(r => r.path.endsWith('/accounting')), 'в rolesInScope видна роль accounting');

        // На /USERS единый пункт create в Система → Действия и один допустимый тип $user в create_specs
        const usersActions = await usersRoot.handlers({ path: '//form/system/actions', ...as(ADMIN) });
        const uById = Object.fromEntries(((usersActions?.items || []).filter(i => i.type === '$handler')).map(m => [m.id, m]));
        assert.equal(uById.create?.hasExecute, true, 'на /USERS доступен единый пункт create');
        assert.equal(uById.create?.label, 'Создать');
        const usersSpecs = await usersRoot.create_specs(as(ADMIN));
        assert.deepEqual(usersSpecs.specs.map(s => s.type), ['$user']);

        // Транзитивная видимость контейнера /PROJECTS (allowAccess) для пользователя, назначенного только на $role
        const projectsCont = await WORK.get_item('/PROJECTS');
        assert.equal(await projectsCont.allowAccess(as(CASHIER_USER)), true, 'пользователь с ролью внутри проекта видит контейнер /PROJECTS через allowAccess');
        assert.equal(await projectsCont.allowAccess(as('RN999999999999')), false, 'посторонний пользователь без ролей не видит контейнер /PROJECTS');

        // Режим structure_tree metaOnly и batch nodePaths
        const metaRes = await org.structure_tree({ metaOnly: 1, ...as(PROJ_BOSS) });
        assert.equal(metaRes?.root?.path, org.path);
        const batchRes = await org.structure_tree({ nodePaths: JSON.stringify([org.path, `${org.path}/accounting`]), ...as(PROJ_BOSS) });
        assert.equal(batchRes?.meta?.[org.path]?.isProject, true);
        assert.equal(batchRes?.meta?.[`${org.path}/accounting`]?.isRole, true);
    });
});
