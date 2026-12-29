/**
 * Подсистема ленты и сообщений ($class): logs, chatSource, save_message, append_log_includes.
 */
import * as fs from 'node:fs';
import { FS } from '../index.js';
import * as LOGS from '../logs.js';
import * as CHAT from '../chat-threads.js';
import * as MAILCAL from './mail-calendar.js';
import * as POLICY from '../access/policy.js';
import * as WORKPLACES from '../access/workplaces.js';
import { DEV_MODE } from '../../host/config.js';
import { metricsTiming } from '../../host/metrics.js';

const ACCESS_DENIED = 'Доступ запрещён';

function mergeChatPost(params = {}, post) {
    let body = post ?? params?.post ?? params?.body ?? params?.data;
    if (typeof body === 'string' && body.trim()) {
        try { body = JSON.parse(body); } catch { /* ignore */ }
    }
    if (body && typeof body === 'object' && !Array.isArray(body)) {
        const { session: _drop, ...safeBody } = body;
        return { ...safeBody, ...params, session: params?.session };
    }
    return params;
}

export const classFeedMethods = {
    /** Может ли вызывающий принудительно открыть местный лог точки (роль BOSS здесь или выше по дереву). */
    async _canViewLocalFeed(params = {}) {
        if (params.role && params.role !== 'BOSS')
            return false;
        if (DEV_MODE || !params?.session || params.session.$user === globalThis.WORK)
            return true;
        if (globalThis.WORK && await this._isWorkBoss?.(params).catch(() => false))
            return true;
        const roles = await this.roles(params).catch(() => []);
        return roles.includes('BOSS');
    },

    /**
     * Источник логов чата для пользователя.
     * Каждый узел ($server, $organization, $project, $structure, $user) хранит и показывает свою собственную ленту,
     * без подмены на /USERS/<uid>.
     */
    async chatSource(params = {}) {
        return this.path;
    },

    /** Элемент-источник логов для текущей роли (this или $user). */
    async _logSource(params = {}) {
        const path = await this.chatSource(params);
        if (path === this.path)
            return this;
        const target = await globalThis.WORK.get_item(path).catch(() => null);
        return target || this;
    },

    /** @deprecated используй logs({ mode: 'dates' }) */
    async logs_dates(params = {}) {
        return this.logs({ ...params, mode: 'dates' });
    },

    /** @deprecated используй logs({ mode: 'files', day }) */
    async log_files(day, params = {}) {
        const source = await this._logSource(params);
        if (source !== this)
            return source.log_files(day, params);
        return LOGS.dayFiles(this, day);
    },

    /** Тела записей логов за день или диапазон дат. */
    async read_log_bodies(dayOrParams = {}) {
        const params = typeof dayOrParams === 'string' ? { day: dayOrParams } : dayOrParams;
        const ownOnly = await this._feedOwnOnly(params);
        const rows = await LOGS.loadBodies(this, LOGS.normalizeQuery(params));
        return ownOnly ? rows.filter(r => POLICY.isOwnLogRow(r, ownOnly)) : rows;
    },

    /** Актуальная JSON-запись лога по path history-файла (для микрочата ai.task). */
    async read_log_entry(params = {}) {
        const row = await LOGS.findEntry(this, params.taskPath || params.path || params.entryPath);
        const ownOnly = row && await this._feedOwnOnly(params);
        return ownOnly && !POLICY.isOwnLogRow(row, ownOnly) ? null : row;
    },

    /** Право писать в ленту точки (сообщение, поручение, отчёт). */
    async _assertCanPost(params = {}) {
        if (DEV_MODE || !params?.session || params.session.$user === globalThis.WORK)
            return;
        const uid = this.constructor.resolveUid(params);
        if (!uid)
            throw new Error(ACCESS_DENIED);
        const node = params.session.principal?.kind === 'node';
        if (!node && this.id === uid)
            return;
        if (globalThis.WORK && !node && await this._isWorkBoss(params))
            return;
        if ((await this.roles(params)).length)
            return;
        throw new Error(ACCESS_DENIED);
    },

    /**
     * Чистая лог-запись (сообщение) без физического файла.
     * @param {object} [params]
     * @param {string} params.message Текст сообщения
     * @param {string|string[]} [params.receivers] Получатели (uid)
     * @param {string|string[]} [params.includes] Вложенные WORK-пути
     * @returns {Promise<object>} Запись лога
     */
    async save_message(params = {}) {
        await this._assertCanPost(params);
        const time = Date.now();
        const row = { time };
        const internal = !params.session || params.session.$user === globalThis.WORK;
        const uid = this.constructor.resolveUid(params);
        if (uid)
            row.sender = uid;
        else if (internal && params.sender)
            row.sender = String(params.sender);
        else if (params.session?.$user === globalThis.WORK)
            row.sender = globalThis.WORK.id;
        const principal = params.session?.principal;
        if (principal?.actor) {
            row.actor = principal.actor;
            if (principal.actorLabel)
                row.actorLabel = principal.actorLabel;
        }
        else if (params.actor && typeof params.actor === 'string') {
            row.actor = String(params.actor).slice(0, 120);
            if (params.actorLabel && typeof params.actorLabel === 'string')
                row.actorLabel = String(params.actorLabel).slice(0, 120);
        }
        if (params.message != null)
            row.content = params.message;
        const includes = LOGS.normalizeIncludes(params.includes);
        await LOGS.assertIncludesVisible(includes, params);
        if (includes.length)
            row.includes = includes;
        if (typeof params.receivers === 'string')
            row.receivers = params.receivers.split(',').map(s => s.trim()).filter(Boolean);
        else if (Array.isArray(params.receivers))
            row.receivers = params.receivers.slice();
        if (params.mainContext)
            row.mainContext = params.mainContext;
        if (['message', 'order', 'done', 'reject', 'remind'].includes(params.kind))
            row.kind = params.kind;
        if (params.due && /^\d{4}-\d{2}-\d{2}(T[\d:.+\-Z]+)?$/.test(String(params.due)))
            row.due = String(params.due);
        if (typeof params.reply_to === 'string' && (/^[\w.@-]{1,80}:\d{10,16}$/.test(params.reply_to) || /^\/[^\0]{1,1000}$/.test(params.reply_to)))
            row.reply_to = params.reply_to;
        if (params.meta && typeof params.meta === 'object' && !Array.isArray(params.meta)) {
            const meta = { ...params.meta };
            // Витрина: карточку решения эскалации (meta.escalation) нельзя подделать для несуществующей
            // эскалации — сверяем dedupKey с agent_escalations (права на само решение проверяет decideEscalation).
            if (meta.escalation && meta.escalation.dedupKey) {
                try {
                    const { indexDb } = await import('../../host/index-db.js');
                    const d = await indexDb();
                    const exists = d?.prepare('SELECT 1 AS x FROM agent_escalations WHERE dedup_key = ?').get(String(meta.escalation.dedupKey));
                    if (!exists)
                        delete meta.escalation;
                }
                catch {
                    delete meta.escalation;
                }
            }
            row.meta = meta;
        }
        await LOGS.appendRow(this, row, params);
        return { ...row, id: (row.sender || 'system') + ':' + row.time };
    },

    /** Добавить пути в includes записи лога. */
    async append_log_includes(params = {}) {
        return LOGS.appendIncludes(this, params.entryPath, params.includePaths, { session: params.session });
    },

    /** Удалить запись лога (для BOSS точки, владельца своего кабинета или автора записи). */
    async delete_log_entry(params = {}) {
        if (!DEV_MODE && params?.session && params.session.$user !== globalThis.WORK) {
            const uid = this.constructor.resolveUid(params);
            if (!uid)
                throw new Error(ACCESS_DENIED);
            const isOwnCabinet = this.type === '$user' && this.id === uid;
            const isWorkBoss = globalThis.WORK && await this._isWorkBoss?.(params).catch(() => false);
            const roles = await this.roles(params).catch(() => []);
            if (!isOwnCabinet && !isWorkBoss && !roles.includes('BOSS'))
                throw new Error(ACCESS_DENIED);
        }
        return LOGS.deleteLogEntry(this, params);
    },

    /** Открыть/создать беседу мессенджера (twin на $structure, dm на $user, group). */
    async chat_thread_open(params = {}, post) {
        return CHAT.openThread(this, mergeChatPost(params, post));
    },

    /** Список бесед (mine — свои, audit — взаимодействия пользователей с Агентом для BOSS). */
    async chat_threads_list(params = {}, post) {
        return CHAT.listThreads(this, mergeChatPost(params, post));
    },

    /** Сообщения беседы с проверкой прав (участник или BOSS для twin-аудита). */
    async chat_messages_list(params = {}, post) {
        return CHAT.listMessages(this, mergeChatPost(params, post));
    },

    /** Отправить сообщение в беседу + рассылка по WebSocket. */
    async chat_send(params = {}, post) {
        return CHAT.sendMessage(this, mergeChatPost(params, post));
    },

    /** Отметить беседу прочитанной. */
    async chat_mark_read(params = {}, post) {
        return CHAT.markRead(this, mergeChatPost(params, post));
    },

    /** Сводка непрочитанного. */
    async chat_unread_summary(params = {}) {
        return CHAT.unreadSummary(this, params);
    },

    /** Подтвердить/отклонить карточку действия (kind = 'approval') в беседе. */
    async chat_action(params = {}, post) {
        return CHAT.resolveApproval(this, mergeChatPost(params, post));
    },

    /** Редактировать своё сообщение в беседе. */
    async chat_edit(params = {}, post) {
        return CHAT.editMessage(this, mergeChatPost(params, post));
    },

    /** Удалить своё сообщение из беседы. */
    async chat_delete(params = {}, post) {
        return CHAT.deleteMessage(this, mergeChatPost(params, post));
    },

    /** Вычисляемый список видимых контактов («Люди»). */
    async visible_contacts(params = {}) {
        return CHAT.visibleContacts(this, params);
    },

    /** Сводка задач чата для правой панели: активные (running/waiting/needs_review), общие закрепления и периодические (расписания). */
    async chat_tasks_panel(params = {}) {
        const { getChatTasksPanel } = await import('../../modules/agent/node-rules.js');
        return getChatTasksPanel(this, params);
    },

    /** Закрепить или открепить задачу в чате узла (общее закрепление для участников). */
    async chat_task_pin(params = {}, post) {
        const { toggleChatTaskPin } = await import('../../modules/agent/node-rules.js');
        return toggleChatTaskPin(this, mergeChatPost(params, post));
    },

    /** Глобальная лента задач текущего пользователя: активные + закреплённые по точкам и регулярные расписания. */
    async user_active_tasks(params = {}) {
        const { getUserActiveTasks } = await import('../../modules/agent/node-rules.js');
        const t0 = Date.now();
        try {
            return await getUserActiveTasks(this, params);
        }
        finally {
            metricsTiming('userActiveTasks', Date.now() - t0);
        }
    },

    /** Список проактивных правил и расписаний узла (только BOSS). */
    async agent_rules_list(params = {}) {
        const { listNodeRules } = await import('../../modules/agent/node-rules.js');
        return listNodeRules(this, params);
    },

    /** Список доступных чат-моделей для профиля и выбора модели по умолчанию. */
    async agent_chat_models() {
        const { listAvailableChatModels } = await import('../../modules/agent/index.js');
        return listAvailableChatModels();
    },

    /** Единый статус доступности ИИ на сервере (наличие/включённость/доступность модели и права на /MODELS). */
    async agent_ai_status(params = {}) {
        const { getAiAvailability } = await import('../../modules/agent/index.js');
        const model = String(params?.model || '').trim();
        const force = params?.force === true || params?.force === 'true' || params?.force === '1';
        const status = await getAiAvailability({ model, force });
        let canConfigureModels = false;
        let modelsOwnerLabel = '';
        try {
            const uid = String(params?.session?.uid || '').trim();
            if (uid && globalThis.WORK) {
                const rootRoles = await globalThis.WORK.roles(params).catch(() => []);
                const isRootDelegate = WORKPLACES.delegateRecordsOfNode(globalThis.WORK)
                    .some(r => r.status === 'active' && r.user === uid);
                canConfigureModels = rootRoles.includes('BOSS') && !isRootDelegate;
            }
            if (!canConfigureModels && globalThis.WORK) {
                const ownerUid = String(WORKPLACES.normalizeStructureBoss(globalThis.WORK.DATA?.['#security'], { isRole: false }) || '').trim();
                if (ownerUid) {
                    const ownerItem = await globalThis.WORK.get_$user?.(ownerUid).catch?.(() => null);
                    modelsOwnerLabel = String(ownerItem?.DATA?.label || ownerItem?.label || ownerUid).trim();
                }
            }
        }
        catch { /* ignore */ }
        return {
            ...status,
            aiAvailable: status.available,
            canConfigureModels,
            ...(modelsOwnerLabel ? { modelsOwnerLabel } : {}),
        };
    },

    /** Безопасный выбор модели по умолчанию для чата нового пользователя. */
    async agent_default_model(params = {}) {
        const { loadConfig } = await import('../../modules/agent/resources.js');
        const { findFirstAvailableChatModel, isChatCapableModel } = await import('../../modules/agent/index.js');
        let place = this;
        if (params.nodePath && globalThis.WORK) {
            const target = await globalThis.WORK.get_item(String(params.nodePath)).catch(() => null);
            const resolved = Array.isArray(target) ? target.at(-1) : target;
            if (resolved)
                place = resolved;
        }
        const cfg = await loadConfig(place).catch(() => ({}));
        if (cfg?.model) {
            const item = await globalThis.WORK?.get_item(cfg.model).catch(() => null);
            if (item) {
                await item.init?.catch?.(() => {});
                if (item.DATA?.disabled !== true && item.DATA?.enabled !== false && (item.aiActive ?? item.DATA?.aiActive) !== false && typeof item.streamChat === 'function' && isChatCapableModel(item))
                    return cfg.model;
            }
        }
        return (await findFirstAvailableChatModel()) || '';
    },

    /** Запустить автономный аудит узла прямо сейчас (BOSS или USERS роли). */
    async agent_audit_run(params = {}) {
        await this.init;
        const roles = await this.roles(params).catch(() => []);
        if (!(this.DATA?.isRole === true && roles.includes('USER')))
            await this.assertAccess(params, FS.$class.ACCESS_LEVEL.BOSS);
        const { runNodeAutonomousAudit } = await import('../../modules/agent/node-rules.js');
        return runNodeAutonomousAudit(this, { force: true, session: params.session });
    },

    /** Пакетное подтверждение однотипных обратимых действий (карточки ленты задач: только свои задачи — проверяет assertTaskOwner). */
    async agent_approvals_batch(params = {}) {
        await this.init;
        const { batchApproveTasks } = await import('../../modules/agent/approval-batch.js');
        return batchApproveTasks({
            items: params.items,
            accept: params.accept === true || params.accept === 'true',
            session: params.session,
        });
    },

    /** Решение босса по созревшей эскалации/предложению: Принять / Отклонить (с причиной). */
    async agent_escalation_decide(params = {}) {
        await this.init;
        await this.assertAccess(params, FS.$class.ACCESS_LEVEL.WRITE);
        const { decideEscalation } = await import('../../modules/agent/escalations.js');
        return decideEscalation({
            dedupKey: params.dedupKey,
            decision: params.decision,
            reason: params.reason,
            session: params.session,
        });
    },

    /** Сохранить/удалить правило проактивности узла (только BOSS). */
    async agent_rule_save(params = {}) {
        const { saveNodeRule } = await import('../../modules/agent/node-rules.js');
        return saveNodeRule(this, params);
    },

    /** Сохранить/переключить/удалить расписание узла (только BOSS). */
    async agent_schedule_save(params = {}) {
        const { saveNodeSchedule } = await import('../../modules/agent/node-rules.js');
        return saveNodeSchedule(this, params);
    },

    /** Сохранить настройки проактивности узла (autoReply, quietDigest, только BOSS). */
    async agent_proactivity_save(params = {}) {
        const { saveNodeProactivity } = await import('../../modules/agent/node-rules.js');
        return saveNodeProactivity(this, params);
    },

    /** Получить собственную инструкцию агента узла (ai/AGENT.md) и унаследованные слои сверху (только BOSS). */
    async agent_system_get(params = {}) {
        const { getNodeAgentSystem } = await import('../../modules/agent/node-rules.js');
        return getNodeAgentSystem(this, params);
    },

    /** Сохранить системную инструкцию агента узла (ai/AGENT.md, только BOSS). */
    async agent_system_save(params = {}) {
        const { saveNodeAgentSystem } = await import('../../modules/agent/node-rules.js');
        return saveNodeAgentSystem(this, params);
    },

    /** Получить конфигурацию ai/mcp.json узла и унаследованные слои (только BOSS). */
    async agent_mcp_get(params = {}) {
        const { getNodeMcpConfig } = await import('../../modules/agent/node-rules.js');
        return getNodeMcpConfig(this, params);
    },

    /** Сохранить собственный ai/mcp.json узла (только BOSS). */
    async agent_mcp_save(params = {}) {
        const { saveNodeMcpConfig } = await import('../../modules/agent/node-rules.js');
        return saveNodeMcpConfig(this, params);
    },

    /** Проверить ai/mcp.json узла и получить список инструментов MCP (только BOSS). */
    async agent_mcp_inspect(params = {}) {
        const { inspectNodeMcp } = await import('../../modules/agent/node-rules.js');
        return inspectNodeMcp(this, params);
    },

    /** Список навыков и помощников узла (свои и наследуемые, только BOSS). */
    async agent_docs_list(params = {}) {
        const { listNodeAgentDocs } = await import('../../modules/agent/node-rules.js');
        return listNodeAgentDocs(this, params);
    },

    /** Сохранить навык или помощника в текущем узле (только BOSS). */
    async agent_doc_save(params = {}) {
        const { saveNodeAgentDoc } = await import('../../modules/agent/node-rules.js');
        return saveNodeAgentDoc(this, params);
    },

    /** Включить/выключить навык или помощника (локальное переопределение, только BOSS). */
    async agent_doc_toggle(params = {}) {
        const { toggleNodeAgentDoc } = await import('../../modules/agent/node-rules.js');
        return toggleNodeAgentDoc(this, params);
    },

    /** Удалить собственный навык/помощника или сбросить переопределение (только BOSS). */
    async agent_doc_remove(params = {}) {
        const { removeNodeAgentDoc } = await import('../../modules/agent/node-rules.js');
        return removeNodeAgentDoc(this, params);
    },

    /** Реестр навыков и помощников организации (корень, проекты, роли, ядро) — только BOSS. */
    async agent_skills_registry(params = {}) {
        const { listOrgSkillsRegistry } = await import('../../modules/agent/node-rules.js');
        return listOrgSkillsRegistry(this, params);
    },

    /** Передать навык из другого раздела в текущий узел (BOSS-решение; агентская передача — через advisor-эскалацию). */
    async agent_skill_transfer(params = {}) {
        const { transferNodeSkill } = await import('../../modules/agent/node-rules.js');
        return transferNodeSkill(this, params);
    },

    /** Дерево доступных прикладных классов (модули организации + общие /MODULES, только BOSS). */
    async agent_available_classes(params = {}) {
        const { listNodeAvailableClasses } = await import('../../modules/agent/node-rules.js');
        return listNodeAvailableClasses(this, params);
    },

    /** Список подразделений организации/проекта (для добавления в роли, только BOSS). */
    async agent_structures_list(params = {}) {
        const { listNodeStructures } = await import('../../modules/agent/node-rules.js');
        return listNodeStructures(this, params);
    },

    /** Список серверов сети (/NODES) для назначения в роли доступа (только BOSS). */
    async agent_network_nodes(params = {}) {
        const { listNodeNetworkNodes } = await import('../../modules/agent/node-rules.js');
        return listNodeNetworkNodes(this, params);
    },

    /** Единый контекст для вкладки «Пользователи» и «Модули и классы» (только BOSS). */
    async agent_staff_context(params = {}) {
        const { getNodeStaffContext } = await import('../../modules/agent/node-rules.js');
        return getNodeStaffContext(this, params);
    },

    /** Подключить эталонный модуль из /MODULES в организацию/проект (только BOSS). */
    async agent_base_module_install(params = {}) {
        const { installBaseModule } = await import('../../modules/agent/node-rules.js');
        return installBaseModule(this, params);
    },

    /** Создать новый класс внутри модулей организации/проекта (только BOSS). */
    async agent_base_class_create(params = {}) {
        const { createBaseClass } = await import('../../modules/agent/node-rules.js');
        return createBaseClass(this, params);
    },

    /** Список последних выполненных задач (.task) узла для повторения по расписанию (только BOSS). */
    async agent_tasks_list(params = {}) {
        const { listNodeTasks } = await import('../../modules/agent/node-rules.js');
        return listNodeTasks(this, params);
    },

    /** Сохранить права/роли подразделения (#security) с фиксацией таски босса (только BOSS). */
    async security_update(params = {}) {
        const { saveNodeSecurity } = await import('../../modules/agent/node-rules.js');
        const { bumpSecurityCacheEpoch } = await import('../access/cache-epoch.js');
        const res = await saveNodeSecurity(this, params);
        bumpSecurityCacheEpoch();
        return res;
    },

    /** Публичный список настроенных почтовых ящиков узла (без паролей и секретов). */
    async mail_accounts(params = {}) {
        return MAILCAL.mailAccounts(this, params);
    },

    /** Список писем узла (.eml) с фильтрацией по папке, поиском и счётчиками непрочитанных. */
    async mail_list(params = {}) {
        return MAILCAL.mailList(this, params);
    },

    /** Прочитать полное письмо (.eml) с автопометкой прочитанности. */
    async mail_read(params = {}) {
        return MAILCAL.mailRead(this, params);
    },

    /** Сохранить/обновить черновик письма в папке drafts. */
    async mail_draft_save(params = {}) {
        return MAILCAL.mailDraftSave(this, params);
    },

    /** Отправить письмо через SMTP-конвейер узла. */
    async mail_send(params = {}) {
        return MAILCAL.mailSend(this, params);
    },

    /** Изменить состояние письма (read/unread, в корзину, восстановить, удалить). */
    async mail_state(params = {}) {
        return MAILCAL.mailState(this, params);
    },

    /** Запросить свежие входящие письма с IMAP-сервера узла. */
    async mail_refresh(params = {}) {
        return MAILCAL.mailRefresh(this, params);
    },

    /** События календаря узла (.ics), включая повторения, задачи и расписания ИИ. */
    async calendar_list(params = {}) {
        return MAILCAL.calendarList(this, params);
    },

    /** Сохранить, перенести или отменить событие календаря (.ics) + синхронизация участникам. */
    async calendar_save(params = {}) {
        return MAILCAL.calendarSave(this, params);
    },

    /** @deprecated используй append_log_includes({ entryPath, includePaths }) */
    async appendLogIncludes(entryPath, includePaths = [], params = {}) {
        if (entryPath && typeof entryPath === 'object' && entryPath.entryPath) {
            params = includePaths?.session ? includePaths : (params?.session ? params : {});
            includePaths = entryPath.includePaths;
            entryPath = entryPath.entryPath;
        }
        return this.append_log_includes({ entryPath, includePaths, session: params.session });
    },

    /** @deprecated используй logs({ mode: 'index' }) */
    async log_index(params = {}) {
        return this.logs({ ...params, mode: 'index' });
    },

    /**
     * Универсальный доступ к логам класса — единая точка чтения.
     * @param {object} [params]
     * @param {string} [params.mode] Режим: folder | dates | bodies | index | files
     * @param {string} [params.day] Дата YYYY-MM-DD
     * @returns {Promise<any>} Записи или метаданные логов
     */
    async logs(params = {}) {
        const source = await this._logSource(params);
        if (source !== this)
            return source.logs(params);
        const ownOnly = await this._feedOwnOnly(params);
        params = LOGS.normalizeQuery(params);
        const bodies = async () => {
            const rows = await LOGS.loadBodies(this, params);
            return ownOnly ? rows.filter(r => POLICY.isOwnLogRow(r, ownOnly)) : rows;
        };
        switch (params.mode || 'folder') {
            case 'dates': {
                const nonEmpty = params.nonEmpty === true || params.nonEmpty === '1' || params.nonEmpty === 'true';
                return LOGS.datesList(this, { nonEmpty, ownOnly, feedMode: params.feedMode || '', channel: params.channel || '' });
            }
            case 'feed':
                return LOGS.loadFeedWindow(this, { ...params, ownOnly });
            case 'bodies':
                return bodies();
            case 'index':
                return LOGS.buildIndex(await bodies(), params);
            case 'files':
                return this.sortItems(await LOGS.filesForDays(this, params), true, false);
            case 'folder':
            default:
                return LOGS.dayFolder(this, params.day || LOGS.resolveDays(params)[0]);
        }
    },

    /** uid, если вызывающему видна только своя часть ленты точки, иначе null. */
    async _feedOwnOnly(params = {}) {
        const uid = this.constructor.resolveUid(params) || (typeof params?.uid === 'string' && params.uid ? params.uid : null);
        if (this.type === '$user') {
            // На своём профиле — вся личная лента; на чужом $user — только общие записи с собой (приватность)
            if (!uid || this.id === uid)
                return null;
            return uid;
        }
        const wantDialog = params?.feedMode === 'dialog' || params?.ownOnly === true || params?.ownOnly === 1 || params?.ownOnly === '1';
        if (wantDialog && uid)
            return uid;
        if (!uid || this.id === uid)
            return null;
        if (params?.role) {
            return params.role === 'BOSS' ? null : uid;
        }
        if (DEV_MODE || !params?.session || params.session.$user === globalThis.WORK)
            return null;
        if (globalThis.WORK && await this._isWorkBoss(params))
            return null;
        const roles = await this.roles(params);
        const full = roles.some(r => POLICY.isSystemRole(r));
        return full ? null : uid;
    },

    /** Для ленты точки у обычных ролей: папки ленты видны (листинг), записи — только свои. */
    _logOwnership(item, uid) {
        if (item?.descriptor)
            return { ownEntry: POLICY.isOwnLogRow(item.logRow, uid) };
        if (!(item instanceof FS.$file))
            return { logsContainer: true };
        try {
            const row = JSON.parse(fs.readFileSync(item.real_dir, 'utf-8'));
            return { ownEntry: POLICY.isOwnLogRow(row, uid) };
        }
        catch {
            return { ownEntry: false };
        }
    },
};
