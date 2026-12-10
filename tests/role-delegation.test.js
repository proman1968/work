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
        '$server/$folder/$class/$module/class.js',
        '$server/$folder/$class/$structure/class.js',
        '$server/$folder/$class/$structure/$server/class.js',
        '$server/$folder/$class/$structure/$project/class.js',
        '$server/$folder/$class/$structure/$role/class.js',
        '$server/$folder/$class/$structure/$user/class.js',
        '$server/$folder/$class/$data/class.js',
        '$server/$folder/$class/$data/$catalog/class.js',
        '$server/$folder/$class/$data/$operation/class.js',
        '$server/$folder/$class/handlers/pages/form/system/$handler/class.js',
        '$server/$folder/$class/$structure/handlers/pages/form/chat/$handler/class.js',
        'PROJECTS/$domain/class.js',
        'USERS/$user/class.js',
        'MODULES/$domain/class.js',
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
        assert.equal(cashInfo.color, undefined, 'цвет родительской роли не перекрашивает дочернюю');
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
        assert.deepEqual(orgTree?.root?.boss, [PROJ_BOSS]);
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
});
