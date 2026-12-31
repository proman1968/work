import '../sources/reactor.js';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { $server } from '../sources/server/server.js';
import { closeBaseDb } from '../sources/data/db.js';
import { closeIndexDb } from '../sources/host/index-db.js';
import * as LINKS from '../sources/server/access/links.js';
import * as WORKPLACES from '../sources/server/access/workplaces.js';
import * as TRIG from '../sources/modules/agent/triggers.js';
import { askAgent, MAX_AGENT_DEPTH } from '../sources/modules/agent/twin-bus.js';
import { createEnv } from '../sources/modules/agent/index.js';
import * as S from '../sources/modules/agent/scheduler.js';
import { workTools } from '../sources/modules/agent/tools/work.js';

const BOSS_UID = 'U_PRO_BOSS';
const USER_UID = 'U_PRO_USER';

function as(uid) {
    return { session: { uid, principal: { kind: 'user', id: uid } } };
}

describe('Проактивность Агентов $structure, when-предикаты, ask_agent и карточки подтверждения', () => {
    let tmpDir, prevCwd, prevWork, prevDev;

    before(async () => {
        tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'work-proactivity-'));
        const write = (rel, text) => {
            const p = path.join(tmpDir, rel);
            fs.mkdirSync(path.dirname(p), { recursive: true });
            fs.writeFileSync(p, text, 'utf8');
        };
        write('$server/class.js', `export default { '#security': { BOSS: ['WORK_ADMIN'] } }`);
        write('$server/$folder/class.js', `export default {}`);
        write('$server/$folder/$file/class.js', `export default {}`);
        write('$server/$folder/$class/class.js', `export default {}`);
        write('$server/$folder/$class/ai/AGENT.md', `Системный канон ядра`);
        write('$server/$folder/$class/ai/skills/check-inn/SKILL.md', `---\nname: check-inn\nlabel: Проверка ИНН\ndescription: Проверяет ИНН перед оплатой\n---\nСверь ИНН по ЕГРЮЛ.`);
        write('$server/$folder/$class/ai/mcp.json', JSON.stringify({
            mcpServers: { erp: { url: 'https://erp.example/mcp', headers: { Authorization: 'secret:erp#token' } } },
        }));
        write('$server/$folder/$class/$domain/class.js', `export default { label: 'Домен' }`);
        write('$server/$folder/$class/$structure/class.js', `export default { isStructure: true }`);
        write('$server/$folder/$class/$structure/$project/class.js', `export default { label: 'База' }`);
        write('$server/$folder/$class/$structure/$role/class.js', `export default { isRole: true }`);
        write('$server/$folder/$class/$structure/$user/class.js', `export default { isSystem: true }`);
        write('$server/$folder/$class/$operation/class.js', `export default { label: 'Операция' }`);
        write('$server/$folder/$class/$plugin/class.js', `export default { label: 'Модуль' }`);

        write('USERS/$user/class.js', `export default { label: 'Люди', usersContainer: true, allowTypes: '$user' }`);
        write(`USERS/${BOSS_UID}/$user/class.js`, `export default { label: 'Босс' }`);
        write(`USERS/${USER_UID}/$user/class.js`, `export default { label: 'Менеджер' }`);

        write('PROJECTS/$domain/class.js', `export default { label: 'Организации', archiveType: '$project' }`);
        write('PROJECTS/OrgOne/$project/class.js', `export default { label: 'Орг 1', '#security': { BOSS: ['${BOSS_UID}'] } }`);
        write('PROJECTS/OrgOne/MODULES/$domain/class.js', `export default { label: 'Модули' }`);
        write('PROJECTS/OrgOne/MODULES/Reg/$module/class.js', `export default { label: 'Учёт' }`);
        write('PROJECTS/OrgOne/MODULES/Alpha/$module/class.js', `export default { label: 'Альфа' }`);
        write('PROJECTS/OrgOne/MODULES/Reg/SALE/$operation/class.js', `export default {
            label: 'Реализация',
            METADATA: { FIELDS: [{ id: 'sum', label: 'Сумма', type: 'number' }] }
        }`);
        write('PROJECTS/OrgOne/CLIENTS/$catalog/class.js', `export default {
            label: 'Клиенты',
            METADATA: { FIELDS: [{ id: 'name', label: 'Название', type: 'string' }] }
        }`);
        write('PROJECTS/OrgOne/sales/$role/class.js', `export default {
            label: 'Продажи',
            isRole: true,
            ROLES: { PARTNER_ROLE: { label: 'Доступ партнёрского сервера', principals: ['node'] } },
            '#security': {
                USERS: ['${USER_UID}'],
                LINKS: [
                    { id: '/PROJECTS/OrgOne/MODULES/Reg/SALE', access: 'create' },
                    { id: '/PROJECTS/OrgOne/CLIENTS', access: 'read' }
                ],
                PARTNER_ROLE: ['AABBCCDDEEFF001']
            }
        }`);
        write('PROJECTS/OrgOne/warehouse/$role/class.js', `export default {
            label: 'Склад',
            isRole: true,
            '#security': { USERS: ['${USER_UID}'] }
        }`);
        write('PROJECTS/OrgTwo/$project/class.js', `export default { label: 'Чужая Орг', '#security': { BOSS: ['OTHER_BOSS'] } }`);

        prevCwd = process.cwd();
        prevWork = globalThis.WORK;
        prevDev = process.env.WORK_DEV;
        delete process.env.WORK_DEV;
        process.chdir(tmpDir);
        globalThis.WORK = new $server();
        await globalThis.WORK.init;
        LINKS.reset();
        TRIG.resetTriggerCache();
    });

    after(async () => {
        await TRIG.idleTriggers();
        TRIG.setTriggerRunner(null);
        TRIG.resetTriggerCache();
        try { closeIndexDb?.(); } catch {}
        await closeBaseDb('').catch(() => {});
        await closeBaseDb('/PROJECTS/OrgOne').catch(() => {});
        await closeBaseDb('/PROJECTS/OrgTwo').catch(() => {});
        process.chdir(prevCwd);
        globalThis.WORK = prevWork;
        if (prevDev !== undefined)
            process.env.WORK_DEV = prevDev;
        fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    it('правила узла: BOSS сохраняет через agent_rule_save, посторонний USER получает отказ, db:register + when + template + approval + chat_action', async () => {
        const sales = await WORK.get_item('/PROJECTS/OrgOne/sales');
        const saleCls = await WORK.get_item('/PROJECTS/OrgOne/MODULES/Reg/SALE');
        const orgOne = await WORK.get_item('/PROJECTS/OrgOne');

        // Посторонний пользователь без BOSS/USER на проекте не управляет правилами (на $role USER-участник управляет своими правилами)
        await assert.rejects(
            () => orgOne.agent_rule_save({ ...as(USER_UID), name: 'hack', on: 'db:register', as: USER_UID }),
            /Доступ запрещён/
        );

        await sales.agent_rule_save({
            ...as(BOSS_UID),
            post: {
                name: 'big-sale',
                on: 'db:register',
                class: '/PROJECTS/OrgOne/MODULES/Reg/SALE',
                when: 'sum > 100000',
                template: 'Крупная продажа: {{sum}} руб.',
                approval: true,
                as: BOSS_UID,
                notify: ['BOSS'],
                cooldownSec: 60,
            },
        });

        const rules = await sales.agent_rules_list(as(BOSS_UID));
        assert.ok(rules.triggers.some(t => t.name === 'big-sale' && t.own && t.approval));

        let llmCalls = 0;
        TRIG.setTriggerRunner(async () => { llmCalls++; return { status: 'done', content: 'llm' }; });

        // Мелкая продажа — when ложно, триггер не запускается
        const small = await saleCls.db_create({ ...as(USER_UID), body: { sum: 50000 } });
        await saleCls.db_register({ ...as(USER_UID), id: small.id });
        await TRIG.idleTriggers();
        assert.equal(llmCalls, 0);

        const bossThreadsBefore = await sales.chat_threads_list(as(BOSS_UID));
        assert.equal(bossThreadsBefore.length, 0);

        // Крупная продажа — when истинно, template срабатывает без вызова LLM и шлёт карточку подтверждения BOSS
        const big = await saleCls.db_create({ ...as(USER_UID), body: { sum: 150000 } });
        await saleCls.db_register({ ...as(USER_UID), id: big.id });
        await TRIG.idleTriggers();
        assert.equal(llmCalls, 0, 'при наличии template LLM не вызывается');

        const bossThreadsAfter = await sales.chat_threads_list(as(BOSS_UID));
        assert.equal(bossThreadsAfter.length, 1);
        const msgList = await sales.chat_messages_list({ ...as(BOSS_UID), threadId: bossThreadsAfter[0].id });
        assert.equal(msgList.messages.length, 1);
        const card = msgList.messages[0];
        assert.equal(card.sender, '$twin');
        assert.equal(card.kind, 'approval');
        assert.equal(card.meta.status, 'pending');
        assert.match(card.content, /Крупная продажа: 150000 руб\./);

        // Повторное срабатывание на тот же объект подавляется cooldownSec
        await TRIG.onDbEvent('db:register', { basePath: '/PROJECTS/OrgOne', cls: { path: saleCls.path }, obj: { ...big, body: { sum: 150000 } } });
        await TRIG.idleTriggers();
        const msgList2 = await sales.chat_messages_list({ ...as(BOSS_UID), threadId: bossThreadsAfter[0].id });
        assert.equal(msgList2.messages.length, 1);

        // Подтверждение карточки через chat_action
        const actRes = await sales.chat_action({ ...as(BOSS_UID), threadId: bossThreadsAfter[0].id, messageId: card.id, action: 'approve' });
        assert.equal(actRes.ok, true);
        assert.equal(actRes.message.meta.status, 'approved');
        assert.equal(actRes.message.meta.resolvedBy, BOSS_UID);
    });

    it('chat:message триггер срабатывает на входящее сообщение и не зацикливается от ответа $twin', async () => {
        const sales = await WORK.get_item('/PROJECTS/OrgOne/sales');
        await sales.agent_rule_save({
            ...as(BOSS_UID),
            post: {
                name: 'auto-reply',
                on: 'chat:message',
                when: "content != ''",
                as: BOSS_UID,
                notify: [USER_UID],
                body: 'Помоги пользователю с вопросом',
            },
        });
        let runs = 0;
        TRIG.setTriggerRunner(async ({ prompt }) => {
            runs++;
            assert.match(prompt, /Помоги пользователю с вопросом/);
            return { status: 'done', content: 'Ответ проактивного Агента' };
        });

        const t = await sales.chat_thread_open(as(USER_UID));
        await sales.chat_send({ ...as(USER_UID), threadId: t.id, message: 'Есть остатки масла?' });
        await TRIG.idleTriggers();
        assert.equal(runs, 1, 'триггер отработал ровно один раз без зацикливания на ответ $twin');

        const msgs = await sales.chat_messages_list({ ...as(USER_UID), threadId: t.id });
        assert.equal(msgs.messages.length, 2);
        assert.equal(msgs.messages[1].sender, '$twin');
        assert.match(msgs.messages[1].content, /Ответ проактивного Агента/);
    });

    it('ask_agent: вертикальный канал внутри организации, запрет lateral/циклов/глубины/чужой организации и вырезка Control Plane', async () => {
        // Вертикальный запрос: роль → родительский проект (прямой переход «вбок» между соседними $role запрещён)
        const res = await askAgent({
            fromPath: '/PROJECTS/OrgOne/sales',
            targetPath: '/PROJECTS/OrgOne',
            question: 'Сводка по организации?',
            session: as(USER_UID).session,
            runner: async ({ place, session, mode }) => {
                assert.equal(place.path, '/PROJECTS/OrgOne');
                assert.equal(mode, 'ask');
                assert.equal(session.twinCall.depth, 1);
                // Проверяем, что в createEnv при twinCall инструменты Control Plane физически не монтируются
                const env = await createEnv({ place, session, role: 'USER' });
                const tools = await env.makeTools(null);
                const names = new Set(tools.map(t => t.name));
                assert.ok(!names.has('create_class') && !names.has('update_class') && !names.has('delete_class') && !names.has('assign') && !names.has('shell'),
                    'Control Plane инструменты вырезаны при межагентном вызове');
                return { status: 'done', content: 'Сводка организации: 500 л' };
            },
        });
        assert.equal(res.ok, true);
        assert.equal(res.answer, 'Сводка организации: 500 л');

        // Прямой переход «вбок» к соседней роли запрещён (канон: через общую родительскую роль)
        await assert.rejects(
            () => askAgent({
                fromPath: '/PROJECTS/OrgOne/sales',
                targetPath: '/PROJECTS/OrgOne/warehouse',
                question: 'Вбок',
                session: as(USER_UID).session,
                runner: async () => ({}),
            }),
            /вбок/,
        );

        await assert.rejects(
            () => askAgent({
                fromPath: '/PROJECTS/OrgOne/sales',
                targetPath: '/PROJECTS/OrgOne/warehouse',
                question: 'Цикл',
                session: as(USER_UID).session,
                visited: ['/PROJECTS/OrgOne/sales', '/PROJECTS/OrgOne/warehouse'],
                runner: async () => ({}),
            }),
            /обнаружен цикл/
        );

        await assert.rejects(
            () => askAgent({
                fromPath: '/PROJECTS/OrgOne/sales',
                targetPath: '/PROJECTS/OrgOne/warehouse',
                question: 'Глубина',
                session: as(USER_UID).session,
                depth: MAX_AGENT_DEPTH,
                runner: async () => ({}),
            }),
            /превышена максимальная глубина/
        );

        await assert.rejects(
            () => askAgent({
                fromPath: '/PROJECTS/OrgOne/sales',
                targetPath: '/PROJECTS/OrgTwo',
                question: 'Чужая база',
                session: as(USER_UID).session,
                runner: async () => ({}),
            }),
            /границы организации/
        );
    });

    it('расписание узла: BOSS создаёт расписание nodePath через agent_schedule_save', async () => {
        const sales = await WORK.get_item('/PROJECTS/OrgOne/sales');
        const created = await sales.agent_schedule_save({
            ...as(BOSS_UID),
            post: { label: 'Сводка продаж', prompt: 'Собери итог дня', rule: { every: 60 } },
        });
        assert.equal(created.nodePath, '/PROJECTS/OrgOne/sales');
        assert.equal(created.enabled, true);

        const rules = await sales.agent_rules_list(as(BOSS_UID));
        assert.ok(rules.schedules.some(s => s.id === created.id));
        await S.cancelSchedule({ uid: BOSS_UID, id: created.id });
    });

    it('субъектность $structure-двойника, инструменты самонастройки и тихая сводка (молчит при 0 событий, шлёт при наличии)', async () => {
        const { createEnv } = await import('../sources/modules/agent/index.js');
        const { collectQuietDigest, runQuietDigests } = await import('../sources/modules/agent/node-rules.js');
        const sales = await WORK.get_item('/PROJECTS/OrgOne/sales');
        const warehouse = await WORK.get_item('/PROJECTS/OrgOne/warehouse');

        const structSysMd = fs.readFileSync(path.join(prevCwd, '$server/$folder/$class/$structure/ai/AGENT.md'), 'utf8');
        assert.match(structSysMd, /Субъектность цифрового двойника узла/i, 'файл субъектности $structure/ai/AGENT.md существует');

        const bossUser = await WORK.get_item('/USERS/' + BOSS_UID);
        const env = await createEnv({ place: sales, session: { ...as(BOSS_UID).session, $user: bossUser } });
        const sysPrompt = await env.makeSystem();
        assert.match(sysPrompt, /цифровой двойник роли «Продажи»/i, 'в системном контексте указана субъектность роли');
        assert.match(sysPrompt, /Собеседник \(кто обратился\):/i, 'собеседник отделён от идентичности узла');

        const bossTools = await env.makeTools();
        assert.ok(bossTools.some(t => t.name === 'twin_rule_save'), 'BOSS имеет инструмент самонастройки правил twin_rule_save');
        assert.ok(bossTools.some(t => t.name === 'twin_schedule_save'), 'BOSS имеет инструмент самонастройки расписаний twin_schedule_save');

        const svcEnv = await createEnv({ place: sales, session: { ...as(BOSS_UID).session, twinCall: { fromPath: '/', depth: 1 } } });
        const svcTools = await svcEnv.makeTools();
        assert.equal(svcTools.some(t => t.name === 'twin_rule_save'), false, 'в Service Plane инструменты настройки правил вырезаны');

        // На чистом узле warehouse (без зависших карточек/обращений) тихая сводка молчит,
        // даже если пользователь ранее создавал .task-задачу (task_path != '')
        const { dbForThreadStorage } = await import('../sources/server/chat-threads.js');
        const db = await dbForThreadStorage(warehouse, 'twin');
        const oldTs = Date.now() - 2 * 3600_000;
        const tid = `twin:/PROJECTS/OrgOne/warehouse:${USER_UID}`;
        db.prepare(`INSERT OR IGNORE INTO chat_threads (id, kind, node_path, title, created_by, created, updated) VALUES (?, 'twin', '/PROJECTS/OrgOne/warehouse', 'Склад', ?, ?, ?)`)
            .run(tid, USER_UID, oldTs, oldTs);
        db.prepare(`INSERT OR IGNORE INTO chat_participants (thread_id, uid, role, last_read_id, joined) VALUES (?, ?, 'member', 0, ?)`)
            .run(tid, USER_UID, oldTs);
        db.prepare(`INSERT INTO chat_messages (thread_id, sender, kind, content, reply_to, mentions, attachments, task_path, meta, created) VALUES (?, ?, 'text', 'Создана задача', NULL, '[]', '[]', '/PROJECTS/OrgOne/warehouse/~/task/t1.task', '{}', ?)`)
            .run(tid, USER_UID, oldTs);

        const emptyDig = await collectQuietDigest(warehouse);
        assert.equal(emptyDig.events.length, 0, 'на тихом узле (только .task) 0 событий');
        const silentRes = await runQuietDigests({ nodes: [warehouse] });
        assert.equal(silentRes.length, 0, 'при 0 событий тихая сводка не спамит');

        // Если в узле есть ожидающая карточка approval старше 1 часа — тихая сводка отправляется BOSS
        db.prepare(`INSERT INTO chat_messages (thread_id, sender, kind, content, reply_to, mentions, attachments, task_path, meta, created) VALUES (?, '$twin', 'approval', 'Списание сверх нормы', NULL, '[]', '[]', '', '{"status":"pending"}', ?)`)
            .run(tid, oldTs);

        const activeRes = await runQuietDigests({ nodes: [warehouse] });
        assert.equal(activeRes.length, 1, 'при наличии реального события отправлена сводка');
        assert.equal(activeRes[0].bossUid, BOSS_UID);

        // Встроенный autoReply на прямое сообщение в twin-чат (на узле без явного правила chat:message)
        TRIG.setTriggerRunner(null);
        const { onChatEvent, idleTriggers } = await import('../sources/modules/agent/triggers.js');
        globalThis.__workDefaultTwinRunner = async ({ prompt }) => ({ status: 'done', content: 'Принято складом: ' + prompt });
        try {
            const msgRes = await onChatEvent({
                storage: warehouse,
                thread: { id: `twin:/PROJECTS/OrgOne/warehouse:${USER_UID}`, kind: 'twin', nodePath: '/PROJECTS/OrgOne/warehouse' },
                message: { id: 999, sender: USER_UID, kind: 'text', content: 'Проверь остатки', taskPath: '' },
                params: as(USER_UID),
            });
            assert.ok(msgRes >= 1);
            await idleTriggers();
            const threadMsgs = await warehouse.chat_messages_list({ ...as(USER_UID), kind: 'twin' });
            assert.ok(threadMsgs.messages.some(m => m.sender === '$twin' && m.content.includes('Принято складом: Проверь остатки')));
        }
        finally {
            delete globalThis.__workDefaultTwinRunner;
        }
    });

    it('ODANT-маска времени (YYYY-MM-05T10:15:00), системная инструкция (ai/system.md), доступ подразделений как участников роли и фиксация таски босса', async () => {
        // 1. ODANT-маска времени в scheduler.js
        const maskRule = S.normalizeRule({ mask: 'YYYY-MM-05T10:15:00' });
        assert.equal(maskRule.mask, 'YYYY-MM-05T10:15:00');
        assert.match(S.describeRule(maskRule), /5-е число месяца.*10:15/);
        const fromMs = Date.parse('2026-11-10T08:00:00Z');
        const nextIso = new Date(S.nextRun(maskRule, 'Europe/Moscow', fromMs)).toISOString();
        assert.equal(nextIso, '2026-12-05T07:15:00.000Z');

        const dailyMask = S.normalizeRule({ mask: 'YYYY-MM-DDT09:00:00', days: [1, 2, 3, 4, 5] });
        assert.match(S.describeRule(dailyMask), /по будням в 09:00/);

        // 2. Системная инструкция узла (ai/system.md): чтение унаследованной и сохранение своей
        const orgOne = await WORK.get_item('/PROJECTS/OrgOne');
        await orgOne.agent_system_save({
            ...as(BOSS_UID),
            post: { text: 'Общее правило организации: отвечай вежливо и точно.', replace: false },
        });
        const sales = await WORK.get_item('/PROJECTS/OrgOne/sales');
        await sales.agent_system_save({
            ...as(BOSS_UID),
            post: { text: 'Ты главный менеджер по продажам.', replace: false },
        });
        const sysInfo = await sales.agent_system_get(as(BOSS_UID));
        assert.equal(sysInfo.text, 'Ты главный менеджер по продажам.');
        assert.equal(sysInfo.replace, false);
        assert.ok(Array.isArray(sysInfo.inherited) && sysInfo.inherited.some(l => l.text.includes('Общее правило организации')), 'видны унаследованные правила сверху');

        // Посторонний сотрудник без роли не может менять инструкцию проекта (на $role USER-участник управляет своей инструкцией)
        await assert.rejects(
            () => orgOne.agent_system_save({ ...as(USER_UID), post: { text: 'взлом' } }),
            /Доступ запрещён/
        );

        // 3. Доступные классы, подразделения и security_update (ровно 1 BOSS + подразделение как участник роли)
        const clsTree = await sales.agent_available_classes(as(BOSS_UID));
        assert.ok(clsTree.roots.some(r => JSON.stringify(r).includes('/PROJECTS/OrgOne/MODULES/Reg/SALE')), 'виден класс реализации в модуле организации');

        const structs = await sales.agent_structures_list(as(BOSS_UID));
        assert.ok(structs.structures.some(s => s.path === '/PROJECTS/OrgOne/warehouse'), 'список подразделений включает warehouse');

        // security_update роли: BOSS — единственный субъект (список обрезан до 1), USERS — исполнители, LINKS — доступ к рабочим классам
        const saleCls = await WORK.get_item('/PROJECTS/OrgOne/MODULES/Reg/SALE');
        const clientCls = await WORK.get_item('/PROJECTS/OrgOne/CLIENTS');
        const warehouse = await WORK.get_item('/PROJECTS/OrgOne/warehouse');
        await warehouse.security_update({
            ...as(BOSS_UID),
            post: {
                security: {
                    BOSS: [BOSS_UID, USER_UID], // проверка обрезки до 1 BOSS
                    USERS: [USER_UID],
                    LINKS: [{ id: '/PROJECTS/OrgOne/CLIENTS', access: 'read' }],
                },
                title: 'Настроен доступ роли Склад',
            },
        });
        const sec = warehouse.DATA['#security'];
        assert.equal(WORKPLACES.normalizeStructureBoss(sec, { isRole: true }), BOSS_UID, 'BOSS роли сохраняется только один (список обрезан)');
        assert.deepEqual(WORKPLACES.normalizeStructureUsers(sec, { isRole: true }), [USER_UID], 'USERS роли — исполнители');
        LINKS.reset();
        assert.equal(await LINKS.dataAccess(clientCls, { session: as(USER_UID).session }), 'read', 'LINKS роли даёт доступ к рабочему классу на чтение');

        // Встроенные роли: USER-участник получает USER, BOSS наследуется от проекта (кастомные inline-роли упразднены)
        assert.deepEqual(await sales.roles(as(USER_UID)), ['USER'], 'USER-участник роли получает встроенную роль USER');
        assert.ok((await sales.roles(as(BOSS_UID))).includes('BOSS'), 'BOSS роли наследуется от вышестоящего проекта');

        // 4. Все новые методы вкладок Системы зарегистрированы в gateway.js (MEMBERS)
        const { MEMBERS, resolveMember } = await import('../sources/server/access/gateway.js');
        for (const m of ['agent_system_get', 'agent_system_save', 'agent_available_classes', 'agent_structures_list', 'agent_network_nodes', 'agent_staff_context', 'agent_base_module_install', 'agent_base_class_create', 'agent_tasks_list', 'security_update']) {
            assert.ok(MEMBERS[m], `метод ${m} зарегистрирован в gateway.js MEMBERS`);
            assert.ok(resolveMember(sales, m), `метод ${m} разрешается на $structure`);
        }

        // 4.1 Единый контекст agent_staff_context: унаследованный BOSS сверху и дерево классов $project
        const staffCtx = await sales.agent_staff_context(as(BOSS_UID));
        assert.ok(staffCtx.inheritedBoss || staffCtx.users.some(u => u.id === BOSS_UID));
        const modsNode = Array.isArray(staffCtx.baseClasses) && staffCtx.baseClasses.find(m => m.id === 'MODULES');
        assert.ok(modsNode && modsNode.children.some(c => c.id === 'Reg'), 'в контексте роли есть модули вышестоящего $project');
        assert.deepEqual(modsNode.children.map(c => c.id), ['Alpha', 'Reg'], 'модули $project отсортированы по названию, а не по порядку файлов');
        const assertSorted = (nodes) => {
            const labels = nodes.map(n => String(n.label || n.id || ''));
            assert.deepEqual(labels, [...labels].sort((a, b) => a.localeCompare(b, 'ru', { numeric: true, sensitivity: 'base' })), 'дочерние классы отсортированы по названию');
            nodes.forEach(n => assertSorted(n.children || []));
        };
        assertSorted(staffCtx.baseClasses);
        assert.equal(staffCtx.basePath, '/PROJECTS/OrgOne');

        // 5. Узлы сети (/NODES) как активные участники ролей: agent_network_nodes и доступ node_principal
        fs.mkdirSync(path.join(tmpDir, 'NODES/$node'), { recursive: true });
        fs.writeFileSync(path.join(tmpDir, 'NODES/$node/class.js'), 'export default { label: "Сеть" }', 'utf8');
        fs.mkdirSync(path.join(tmpDir, 'NODES/partner-1/$node'), { recursive: true });
        fs.writeFileSync(path.join(tmpDir, 'NODES/partner-1/$node/class.js'), `export default { label: "Сервер Партнёра", host_id: "AABBCCDDEEFF001", origin: "https://partner.example" }`, 'utf8');
        WORK.reset?.();
        const netRes = await sales.agent_network_nodes(as(BOSS_UID));
        assert.ok(netRes.nodes.some(n => n.id === 'partner-1' && n.principalId === 'AABBCCDDEEFF001' && n.label === 'Сервер Партнёра'));

        // Узлы сети — участники декларированной роли (DATA.ROLES с principals:['node'] + #security.<roleId>, заданы в сетапе sales):
        // кастомные роли декларируются в class.js, назначение узла — в #security.PARTNER_ROLE (inline-ROLES в security_update упразднены)
        const salesFresh = await WORK.get_item('/PROJECTS/OrgOne/sales');
        await salesFresh.init;
        const clientClsFresh = await WORK.get_item('/PROJECTS/OrgOne/CLIENTS');
        LINKS.reset();
        const nodeSession = {
            uid: 'AABBCCDDEEFF001',
            principal: { kind: 'node', id: 'AABBCCDDEEFF001' },
        };
        assert.deepEqual(await salesFresh.roles({ session: nodeSession }), ['PARTNER_ROLE'], 'удалённый сервер сети получает декларированную роль');
        assert.equal(await LINKS.dataAccess(clientClsFresh, { session: nodeSession }), 'read', 'узлу сети доступен привязанный класс роли');
        const grants = await WORK.node_grants({ session: nodeSession });
        assert.ok(grants.some(g => g.point === '/PROJECTS/OrgOne/sales' && g.role === 'PARTNER_ROLE'), 'node_grants видит назначение узла на роль');

        // 6. Внерабочий автономный аудит, абстрактный $structure -> $department и роли подтипов ai/AGENT.md
        const {
            isInsideAuditWindow,
            runNodeAutonomousAudit,
        } = await import('../sources/modules/agent/node-rules.js');
        assert.equal(isInsideAuditWindow(Date.parse('2026-12-03T23:30:00Z'), { windowStart: '20:00', windowEnd: '07:00', tz: 'UTC' }), true);
        assert.equal(isInsideAuditWindow(Date.parse('2026-12-03T12:00:00Z'), { windowStart: '20:00', windowEnd: '07:00', tz: 'UTC' }), false);

        // В дневное время без force=true аудит не запускается
        const skippedDay = await runNodeAutonomousAudit(sales, { now: Date.parse('2026-12-03T12:00:00Z') });
        assert.equal(skippedDay.skipped, true);
        assert.equal(skippedDay.reason, 'outside_window');

        // Тихий режим: при [OK] в чат BOSS ничего не отправляется
        const quietRes = await runNodeAutonomousAudit(sales, {
            now: Date.parse('2026-12-03T23:00:00Z'),
            runner: async ({ mode, auditSafeOnly }) => {
                assert.equal(mode, 'auto', 'аудит работает в режиме auto');
                assert.equal(auditSafeOnly, true, 'аудит ограничен безопасным контуром auditSafeOnly');
                return { status: 'done', content: '[OK]' };
            },
        });
        assert.equal(quietRes.ok, true);
        assert.equal(quietRes.quiet, true);

        // При наличии находок отправляет сводку в twin-чат BOSS со ссылкой на .task
        const findRes = await runNodeAutonomousAudit(sales, {
            force: true,
            now: Date.parse('2026-12-03T23:05:00Z'),
            runner: async () => ({ status: 'done', content: 'Найдены 2 просроченные задачи и идея для KPI.' }),
        });
        assert.equal(findRes.ok, true);
        assert.equal(findRes.quiet, false);
        assert.ok(findRes.taskPath.endsWith('.task'));
        const savedTaskFile = await WORK.get_item(findRes.taskPath);
        const savedTaskBody = JSON.parse(await savedTaskFile.load({ encoding: 'utf-8' }));
        assert.equal(savedTaskBody.mode, 'auto', 'сохранённая задача аудита открывается пользователю в режиме auto');

        // Миграция подразделений $structure -> $role и абстрактность $structure
        const { migrateRoleMetasSync } = await import('../sources/server/class/scaffold.js');
        const repoRoot = path.resolve(import.meta.dirname, '..');
        const tmpMig = fs.mkdtempSync(path.join(os.tmpdir(), 'work-mig-'));
        try {
            fs.symlinkSync(path.join(repoRoot, '$server'), path.join(tmpMig, '$server'), 'junction');
            fs.cpSync(path.join(repoRoot, 'PROJECTS', '$domain'), path.join(tmpMig, 'PROJECTS', '$domain'), { recursive: true });
            fs.mkdirSync(path.join(tmpMig, 'PROJECTS', 'P1', '$project'), { recursive: true });
            fs.writeFileSync(path.join(tmpMig, 'PROJECTS', 'P1', '$project', 'class.js'), 'export default { label: "P1" };', 'utf8');
            fs.mkdirSync(path.join(tmpMig, 'PROJECTS', 'P1', 'dept1', '$structure'), { recursive: true });
            fs.writeFileSync(path.join(tmpMig, 'PROJECTS', 'P1', 'dept1', '$structure', 'class.js'), 'export default { label: "Отдел 1" };', 'utf8');
            const moved = migrateRoleMetasSync(tmpMig);
            assert.equal(moved.length, 1);
            assert.equal(fs.existsSync(path.join(tmpMig, 'PROJECTS', 'P1', 'dept1', '$role', 'class.js')), true);
            assert.equal(fs.existsSync(path.join(tmpMig, 'PROJECTS', 'P1', 'dept1', '$structure')), false);
        }
        finally {
            fs.rmSync(tmpMig, { recursive: true, force: true });
        }

        // Роли оркестраторов в реальном дереве репозитория
        const serverSysMd = fs.readFileSync(path.join(repoRoot, '$server/$folder/$class/$structure/$server/ai/AGENT.md'), 'utf8');
        const projectSysMd = fs.readFileSync(path.join(repoRoot, '$server/$folder/$class/$structure/$project/ai/AGENT.md'), 'utf8');
        const roleSysMd = fs.readFileSync(path.join(repoRoot, '$server/$folder/$class/$structure/$role/ai/AGENT.md'), 'utf8');
        const userSysMd = fs.readFileSync(path.join(repoRoot, '$server/$folder/$class/$structure/$user/ai/AGENT.md'), 'utf8');
        assert.match(serverSysMd, /системный архитектор/);
        assert.match(projectSysMd, /KPI/);
        assert.match(roleSysMd, /роли/);
        assert.match(userSysMd, /личный ассистент/);

        // 7. Сохранение метаданных при preserveMeta, человекопонятные слои, навыки (свои/наследуемые) и MCP-серверы
        await sales.agent_system_save({
            ...as(BOSS_UID),
            post: { name: 'sales-expert', model: '/MODELS/demo', effort: 'medium', maxTurns: 15, tools: 'readonly', text: 'Версия 1' },
        });
        await sales.agent_system_save({
            ...as(BOSS_UID),
            post: { text: 'Версия 2', replace: false, preserveMeta: true },
        });
        const afterPreserve = await sales.agent_system_get(as(BOSS_UID));
        assert.equal(afterPreserve.text, 'Версия 2');
        assert.equal(afterPreserve.name, 'sales-expert');
        assert.equal(afterPreserve.model, '/MODELS/demo');
        assert.equal(afterPreserve.effort, 'medium');
        assert.equal(afterPreserve.maxTurns, 15);
        assert.equal(afterPreserve.tools, 'readonly');
        assert.ok(afterPreserve.inherited.some(l => l.isEngine === true), 'ядро помечено isEngine=true');
        assert.ok(afterPreserve.inherited.some(l => l.isEngine === false && l.scopeLabel), 'родительский слой имеет человеческое scopeLabel');

        // Навыки и помощники: свой на sales и наследуемый от ядра, локальное выключение и сброс к общему
        await sales.agent_doc_save({
            ...as(BOSS_UID),
            post: { kind: 'skill', title: 'Свой регламент', description: 'Своё правило продаж', body: 'Проверяй скидку.' },
        });
        let docsSales = await sales.agent_docs_list(as(BOSS_UID));
        const ownSkill = docsSales.items.find(d => d.kind === 'skill' && d.title === 'Свой регламент');
        assert.ok(ownSkill && ownSkill.isOwn === true && ownSkill.isInherited === false && ownSkill.enabled === true, 'создан собственный навык');
        const inhSkill = docsSales.items.find(d => d.kind === 'skill' && d.id === 'check-inn');
        assert.ok(inhSkill && inhSkill.isOwn === false && inhSkill.isInherited === true && inhSkill.enabled === true, 'навык унаследован от системы');

        await sales.agent_doc_toggle({ ...as(BOSS_UID), post: { kind: 'skill', id: inhSkill.id, enabled: false } });
        docsSales = await sales.agent_docs_list(as(BOSS_UID));
        const disabledInh = docsSales.items.find(d => d.id === inhSkill.id);
        assert.ok(disabledInh && disabledInh.isOwn === false && disabledInh.isOverride === true && disabledInh.enabled === false, 'выключенный наследуемый навык остаётся в наследуемых с enabled=false');

        await sales.agent_doc_remove({ ...as(BOSS_UID), post: { kind: 'skill', id: inhSkill.id } });
        docsSales = await sales.agent_docs_list(as(BOSS_UID));
        const resetInh = docsSales.items.find(d => d.id === inhSkill.id);
        assert.ok(resetInh && resetInh.isOverride === false && resetInh.enabled === true, 'сброс к общему возвращает наследование');

        // MCP: наследуемый от $server/$folder/$class, отключение в sales через disabled: true
        let mcpSales = await sales.agent_mcp_get(as(BOSS_UID));
        const erpSrv = mcpSales.servers.find(s => s.id === 'erp');
        assert.ok(erpSrv && erpSrv.isOwn === false && erpSrv.isInherited === true && erpSrv.disabled === false);
        assert.deepEqual(erpSrv.secretKeys, ['Authorization']);
        await sales.agent_mcp_save({
            ...as(BOSS_UID),
            post: { text: JSON.stringify({ mcpServers: { erp: { disabled: true } } }) },
        });
        mcpSales = await sales.agent_mcp_get(as(BOSS_UID));
        const erpDisabled = mcpSales.servers.find(s => s.id === 'erp');
        assert.ok(erpDisabled && erpDisabled.isOwn === false && erpDisabled.isOverride === true && erpDisabled.disabled === true);
    });

    it('save-триггер: дедуп по правилу+файлу 10 минут не плодит уведомления', async () => {
        const reg = await WORK.get_item('/PROJECTS/OrgOne/MODULES/Reg');
        const trigDir = path.join(tmpDir, 'PROJECTS/OrgOne/MODULES/Reg/$module/ai/triggers');
        fs.mkdirSync(trigDir, { recursive: true });
        fs.writeFileSync(path.join(trigDir, 'doc-dedup.md'), `---\nname: doc-dedup\non: save\next: md\nas: ${BOSS_UID}\nnotify: [${BOSS_UID}]\nmaxPerHour: 5\n---\nКратко перескажи документ.`, 'utf8');
        reg.meta_folder?.reset();
        TRIG.resetTriggerCache();
        const writeTool = workTools.find(t => t.name === 'write');
        const bossCtx = { session: { uid: BOSS_UID, principal: { kind: 'user', id: BOSS_UID } }, place: null, entry: {} };
        let runs = 0;
        TRIG.setTriggerRunner(async () => { runs++; return { status: 'done', content: 'готово' }; });
        try {
            await writeTool.run({ path: '/PROJECTS/OrgOne/MODULES/Reg/dedup.md', content: 'раз' }, bossCtx);
            await TRIG.idleTriggers();
            assert.equal(runs, 1, 'первое сохранение запускает правило');
            await writeTool.run({ path: '/PROJECTS/OrgOne/MODULES/Reg/dedup.md', content: 'два' }, bossCtx);
            await TRIG.idleTriggers();
            assert.equal(runs, 1, 'повторное сохранение того же файла в окне дедупа — без нового запуска');
            await writeTool.run({ path: '/PROJECTS/OrgOne/MODULES/Reg/other.md', content: 'у' }, bossCtx);
            await TRIG.idleTriggers();
            assert.equal(runs, 2, 'другой файл — новое событие');
        }
        finally {
            TRIG.setTriggerRunner(null);
            TRIG.resetTriggerCache();
            fs.rmSync(trigDir, { recursive: true, force: true });
        }
    });
});
