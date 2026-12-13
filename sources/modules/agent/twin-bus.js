/**
 * Внутренний межагентный канал WORK (`ask_agent`):
 * позволяет агенту одного узла ($structure, $module, $data) обратиться
 * к местному эксперту другого узла (структуры, активного модуля, класса данных)
 * в режиме чтения (`ask`) или действия (`act`), с лимитом глубины (maxDepth = 3),
 * защитой от циклов (visited), сквозной авторизацией инициатора,
 * липкой передачей private-режима и пробросом подтверждений пользователю.
 */
import { DEV_MODE } from '../../host/config.js';
import { audit } from '../../server/access/audit.js';
import { FS } from '../../server/index.js';
import { genId } from './util.js';
import { contextConeOf, isPersonalCabinetPlace } from './tools/work/common.js';
import { listScopeModules } from './tools/services.js';

export const MAX_AGENT_DEPTH = 3;

function normPath(p) {
    const s = String(p || '').trim().replace(/\\/g, '/').replace(/\/+$/, '');
    if (!s || s === '/')
        return '/';
    return s.startsWith('/') ? s : '/' + s;
}

function sameProjectCone(fromPath, targetPath, fromItem = null, targetItem = null) {
    const a = normPath(fromPath);
    const b = normPath(targetPath);
    if (b === '/')
        return true;
    const coneA = contextConeOf(fromItem ? { place: fromItem } : a);
    const coneB = contextConeOf(targetItem ? { place: targetItem } : b);
    if (coneA && coneB)
        return coneA[0] === coneB[0] && coneA[1] === coneB[1];
    if (!coneA && !coneB)
        return true;
    return a === '/';
}

let customRunner = null;
export function setAgentRunner(fn) {
    customRunner = typeof fn === 'function' ? fn : null;
}

/**
 * Вызвать агента / местного эксперта целевого узла.
 * @param {object} opts
 * @param {string} opts.fromPath Путь вызывающего узла
 * @param {string} opts.targetPath Путь целевого узла ($structure, $module, $data)
 * @param {string} opts.question Суть запроса или поручения
 * @param {'ask'|'act'} [opts.mode='ask'] Режим: ask (чтение/анализ) или act (действия с подтверждением)
 * @param {object} opts.session Сессия инициатора
 * @param {number} [opts.depth=0]
 * @param {string[]} [opts.visited=[]]
 * @param {object} [opts.callerEnv] Окружение вызывающего агента (для модели и private)
 * @param {object} [opts.host] Хост диалога (для подтверждений в mode: 'act')
 * @param {object} [opts.entry] Карточка вызова инструмента (для записи вложенной ленты items)
 * @param {string} [opts.role] Роль вызывающего агента
 * @param {Function} [opts.runner] Кастомный исполнитель (для тестов)
 */
export async function askAgent({
    fromPath = '/',
    targetPath,
    question,
    mode = 'ask',
    session,
    depth = 0,
    visited = [],
    callerEnv = null,
    callerModel = '',
    host = null,
    entry = null,
    role = null,
    runner = null,
    taintedFrom = [],
    escalationGuard = null,
    auditSafeOnly = false,
} = {}) {
    const WORK = globalThis.WORK;
    if (!WORK)
        throw new Error('WORK не инициализирован');
    const from = normPath(fromPath);
    const target = normPath(targetPath);
    // В изолированных защитных контурах (escalationGuard / auditSafeOnly) ask_agent не может повышать режим до act
    const effMode = (escalationGuard || auditSafeOnly) ? 'ask' : (mode === 'act' ? 'act' : 'ask');
    const q = String(question || '').trim();
    if (!q)
        throw new Error('ask_agent: пустой вопрос');

    const prevVisited = Array.isArray(visited) ? visited.map(normPath) : [];
    if (!prevVisited.includes(from))
        prevVisited.push(from);

    if (depth >= MAX_AGENT_DEPTH)
        throw new Error(`ask_agent: превышена максимальная глубина вызовов (${MAX_AGENT_DEPTH})`);
    if (prevVisited.includes(target))
        throw new Error(`ask_agent: обнаружен цикл вызова на узле ${target}`);

    let fromItem = await WORK.get_item(from).catch(() => null);
    if (Array.isArray(fromItem))
        fromItem = fromItem.at(-1);

    let targetItem = await WORK.get_item(target).catch(() => null);
    if (Array.isArray(targetItem))
        targetItem = targetItem.at(-1);
    if (!targetItem || !(targetItem instanceof FS.$class))
        throw new Error(`ask_agent: узел не найден (${target})`);
    await targetItem.init;
    await targetItem.init?.catch?.(() => {});

    // Вертикальные границы между $role: прямые переходы «вбок» к соседним ролям запрещены
    await fromItem?.init?.catch?.(() => {});
    if (fromItem?.DATA?.isRole === true && targetItem?.DATA?.isRole === true && from !== target) {
        const isVertical = target.startsWith(from + '/') || from.startsWith(target + '/');
        if (!isVertical)
            throw new Error(`ask_agent: прямой переход «вбок» к соседней роли запрещён (${from} → ${target}); обращайся через общую родительскую роль`);
    }

    // Проверяем конус видимости: личный кабинет (Консультант), свой проект, корень или активный модуль области видимости
    const isWorkBoss = DEV_MODE || !session || session.$user === WORK
        || await WORK._isWorkBoss?.({ session }).catch(() => false);
    const isCabinetCaller = Boolean(fromItem && isPersonalCabinetPlace(fromItem));
    if (!isWorkBoss && !isCabinetCaller && !sameProjectCone(from, target, fromItem, targetItem)) {
        const scopeMods = fromItem ? await listScopeModules(fromItem).catch(() => []) : [];
        const inScopeModule = scopeMods.some(m => {
            if (m.status === 'yellow')
                return false;
            const mp = normPath(m.path);
            return target === mp || target.startsWith(mp + '/');
        });
        if (!inScopeModule)
            throw new Error(`ask_agent: переход за границы организации/проекта запрещён (${from} → ${target})`);
    }

    let hasHumanAccess = true;
    let hasHumanRoles = true;
    let hasNodeRole = false;
    if (!DEV_MODE && session && session.$user !== WORK) {
        const canSee = await targetItem.canSee?.(targetItem, { session }).catch(() => false);
        const roles = await targetItem.roles?.({ session }).catch(() => []);
        hasHumanRoles = Array.isArray(roles) && roles.length > 0;
        hasHumanAccess = Boolean(canSee || hasHumanRoles);
        hasNodeRole = Boolean(await targetItem.hasNodeRole?.(from).catch(() => false));
        if (!hasHumanAccess && !hasNodeRole)
            throw new Error(`ask_agent: нет прав доступа к узлу ${target}`);
    }
    else {
        const roles = await targetItem.roles?.({ session }).catch(() => []);
        hasHumanRoles = Array.isArray(roles) && roles.length > 0;
        hasNodeRole = Boolean(await targetItem.hasNodeRole?.(from).catch(() => false));
        hasHumanAccess = hasHumanRoles;
    }

    const nextVisited = [...prevVisited, target];
    const nextDepth = depth + 1;
    // Агент $role всегда работает строго в пределах делегированных этой роли прав (даже при вызове от BOSS)
    const isTargetRole = targetItem?.DATA?.isRole === true;
    const useRoleOnly = Boolean(isTargetRole || (hasNodeRole && !hasHumanRoles));
    const effCallerModel = String(callerModel || session?.callerModel || '').trim();
    const childSession = {
        ...session,
        twinCall: Object.freeze({ fromPath: isTargetRole ? target : from, callerPath: from, targetPath: target, mode: effMode, depth: nextDepth, visited: nextVisited }),
        ...(useRoleOnly ? { twinRoleOnly: true } : {}),
        ...((callerEnv?.private || session?.privateOverride) ? { privateOverride: true } : {}),
        ...((callerEnv?.config || session?.callerConfig) ? { callerConfig: callerEnv?.config || session?.callerConfig } : {}),
        ...(effCallerModel ? { callerModel: effCallerModel } : {}),
    };

    const modeInstruction = effMode === 'act'
        ? `Выполни поручение в рамках полномочий, данных и инструментов узла ${target}. Модификации схем и прав доступа запрещены; побочные действия запрашиваются через подтверждение.`
        : `Ответь кратко и по делу исключительно в рамках полномочий и данных узла ${target}. Не выполняй модификаций данных, кода, схем или прав доступа (режим чтения ask).`;

    const prompt = `[Межагентный запрос от узла ${from} (режим: ${effMode}, глубина ${nextDepth}/${MAX_AGENT_DEPTH})]\n`
        + modeInstruction + '\n\n'
        + `Запрос: ${q}`;

    audit('ask_agent', { from, target, mode: effMode, depth: nextDepth, params: { session } });

    const exec = runner || customRunner;
    let res;
    if (exec) {
        res = await exec({
            place: targetItem,
            session: childSession,
            prompt,
            mode: effMode,
            role,
            signal: AbortSignal.timeout(5 * 60_000),
        });
    }
    else {
        const core = await import('./index.js');
        const activeHost = (effMode === 'act' && host) ? host : {
            mode: 'auto',
            signal: AbortSignal.timeout(5 * 60_000),
            allowed: new Set(),
            save: async () => {},
            emit: () => {},
        };
        const env = await core.createEnv({ place: targetItem, session: childSession, host: activeHost, role });
        const callerCfg = childSession.callerConfig || {};
        const explicitTargetModel = env.agentMeta?.model || env.config?.model || '';
        const modelPath = explicitTargetModel || childSession.callerModel || callerCfg.subagentModel || callerCfg.model || '';
        const llm = env.resolveLlm ? await env.resolveLlm(modelPath) : await env.llmFor(modelPath || await env.defaultModel());
        const items = [{ id: genId(), type: 'user', time: Date.now(), content: prompt }];
        if (entry) {
            entry.agent = targetItem.DATA?.label || targetItem.id || target;
            entry.items = items;
            await host?.save?.();
        }
        const tools = await env.makeTools(null, nextDepth);
        const loopRes = await core.runLoop({
            llm,
            system: () => env.makeSystemParts(null, items),
            items,
            tools,
            hooks: env.hooks,
            host: activeHost,
            depth: nextDepth,
            taintedFrom: Array.isArray(taintedFrom) ? taintedFrom : [],
            ctx: {
                session: childSession,
                place: targetItem,
                env,
                role,
                ...(escalationGuard ? { escalationGuard } : {}),
                ...(auditSafeOnly ? { auditSafeOnly: true } : {}),
            },
            loadImage: env.loadImage,
            maxTurns: Number(env.agentMeta?.maxTurns) || Number(env.config?.maxTurns) || 25,
        });
        const last = [...items].reverse().find(i => i.type === 'assistant' && i.content);
        res = {
            status: loopRes.status,
            content: loopRes.content || last?.content || '',
            items,
        };
    }

    return {
        ok: res?.status !== 'error' && res?.status !== 'stopped',
        fromPath: from,
        targetPath: target,
        mode: effMode,
        depth: nextDepth,
        visited: nextVisited,
        status: res?.status || 'done',
        answer: String(res?.content || '').trim(),
    };
}

export const askAgentTool = {
    name: 'ask_agent',
    description: 'Обратиться к местному эксперту другого узла (активного модуля из каталога, класса данных или дочерней/родительской структуры). Режим ask — чтение/анализ/консультация; режим act — выполнение действий в зоне ответственности эксперта (с подтверждением пользователю при необходимости).',
    parameters: {
        type: 'object',
        properties: {
            target: { type: 'string', description: 'WORK-путь целевого узла (модуля, класса данных или структуры)' },
            question: { type: 'string', description: 'Чёткий запрос или поручение для эксперта целевого узла' },
            mode: { type: 'string', enum: ['ask', 'act'], description: 'ask (по умолчанию) — только чтение и анализ; act — выполнение действий и операций' },
        },
        required: ['target', 'question'],
    },
    async run({ target, question, mode }, ctx) {
        if (!ctx?.session)
            throw new Error('ask_agent: нет сессии');
        const fromPath = ctx?.place?.path || '/';
        const prev = ctx.session.twinCall || {};
        const depth = Number(prev.depth) || 0;
        const visited = Array.isArray(prev.visited) ? prev.visited : [fromPath];
        // В режиме ask (или в защитных контурах escalationGuard/auditSafeOnly) не разрешаем повышать режим до act
        const effMode = (prev.mode === 'ask' || ctx.escalationGuard || ctx.auditSafeOnly) ? 'ask' : (mode === 'act' ? 'act' : 'ask');
        return askAgent({
            fromPath,
            targetPath: target,
            question,
            mode: effMode,
            session: ctx.session,
            depth,
            visited,
            callerEnv: ctx.env,
            callerModel: ctx.llm?.used || ctx.llm?.name || '',
            host: ctx.host,
            entry: ctx.entry,
            role: ctx.role,
            taintedFrom: ctx.tainted || [],
            escalationGuard: ctx.escalationGuard || null,
            auditSafeOnly: Boolean(ctx.auditSafeOnly),
        });
    },
};

export const twinRuleListTool = {
    name: 'twin_rule_list',
    description: 'Показать активные правила проактивности, настройки автоответа/сводки и расписания текущего структурного узла (только BOSS).',
    readonly: true,
    parameters: {
        type: 'object',
        properties: {},
    },
    async run(_args, ctx) {
        if (!ctx?.session || ctx.session.twinCall)
            throw new Error('twin_rule_list: недоступно в Service Plane');
        const place = ctx.place || globalThis.WORK;
        const { listNodeRules } = await import('./node-rules.js');
        return listNodeRules(place, { session: ctx.session });
    },
};

export const twinRuleSaveTool = {
    name: 'twin_rule_save',
    description: 'Создать, обновить или удалить правило проактивности текущего узла ($structure/ai/triggers/*.md). Требует полномочий BOSS; перед сохранением в диалоге согласуй правило с руководителем.',
    risk: 'write',
    parameters: {
        type: 'object',
        properties: {
            name: { type: 'string', description: 'Имя правила (латиница/цифры/_/-)' },
            on: { type: 'string', description: 'Событие: db:register | db:create | db:update | chat:message | save' },
            class: { type: 'string', description: 'WORK-путь отслеживаемого класса (необязательно)' },
            ext: { type: 'string', description: 'Расширения файлов для save (например: pdf, eml)' },
            when: { type: 'string', description: 'Предикат условия (например: sum > 100000)' },
            template: { type: 'string', description: 'Быстрый шаблон уведомления без вызова LLM (необязательно)' },
            approval: { type: 'boolean', description: 'Показывать карточку с кнопками Утвердить / Отклонить' },
            cooldownSec: { type: 'number', description: 'Пауза между срабатываниями на один объект (сек)' },
            enabled: { type: 'boolean', description: 'Включено ли правило' },
            body: { type: 'string', description: 'Инструкция для двойника при срабатывании (если не задан template)' },
            delete: { type: 'boolean', description: 'true — удалить правило с этим именем' },
        },
        required: ['name'],
    },
    async run(args, ctx) {
        if (!ctx?.session || ctx.session.twinCall)
            throw new Error('twin_rule_save: недоступно в Service Plane');
        const place = ctx.place || globalThis.WORK;
        const { saveNodeRule } = await import('./node-rules.js');
        return saveNodeRule(place, { session: ctx.session, post: args });
    },
};

export const twinScheduleSaveTool = {
    name: 'twin_schedule_save',
    description: 'Создать, переключить или удалить регулярное расписание задач текущего структурного узла (только BOSS). Поддерживает ODANT-маску времени (например YYYY-MM-05T10:15:00) и повтор готовой .task.',
    risk: 'write',
    parameters: {
        type: 'object',
        properties: {
            id: { type: 'string', description: 'ID расписания (для toggle или delete)' },
            label: { type: 'string', description: 'Название регулярной обязанности' },
            prompt: { type: 'string', description: 'Что именно должен проверять/делать двойник по расписанию' },
            task: { type: 'string', description: 'WORK-путь готовой .task для повторного выполнения (необязательно)' },
            rule: {
                type: 'object',
                description: 'Правило времени: { mask: "YYYY-MM-05T10:15:00" } | { every: 60 } | { at: "09:00", days?: [1..5] } | { once: ISO }',
            },
            tz: { type: 'string', description: 'Часовой пояс, например Europe/Moscow' },
            toggle: { type: 'boolean', description: 'Переключить enabled для id' },
            enabled: { type: 'boolean' },
            delete: { type: 'boolean', description: 'Удалить расписание по id' },
        },
    },
    async run(args, ctx) {
        if (!ctx?.session || ctx.session.twinCall)
            throw new Error('twin_schedule_save: недоступно в Service Plane');
        const place = ctx.place || globalThis.WORK;
        const { saveNodeSchedule } = await import('./node-rules.js');
        return saveNodeSchedule(place, { session: ctx.session, post: args });
    },
};

export const twinSystemSaveTool = {
    name: 'twin_system_save',
    description: 'Обновить системную инструкцию (правила поведения) цифрового двойника текущего узла (ai/AGENT.md, только BOSS).',
    risk: 'write',
    parameters: {
        type: 'object',
        properties: {
            text: { type: 'string', description: 'Текст инструкции для агента этого подразделения' },
            replace: { type: 'boolean', description: 'true — заменить правила сверху; false (по умолчанию) — дополнить их' },
        },
        required: ['text'],
    },
    async run(args, ctx) {
        if (!ctx?.session || ctx.session.twinCall)
            throw new Error('twin_system_save: недоступно в Service Plane');
        const place = ctx.place || globalThis.WORK;
        const { saveNodeAgentSystem } = await import('./node-rules.js');
        return saveNodeAgentSystem(place, { session: ctx.session, post: args });
    },
};

export const twinSecuritySaveTool = {
    name: 'twin_security_save',
    description: 'Настроить права доступа подразделения: назначить руководителя (одного BOSS), роли (ROLES), участников (людей и подразделения) и привязку классов (LINKS) — только BOSS.',
    risk: 'write',
    parameters: {
        type: 'object',
        properties: {
            security: {
                type: 'object',
                description: 'Секция #security: { BOSS: [uid?], ROLES: [{ id, label, external?, USERS: [uid|nodePath], LINKS: [{ id, access: "read"|"write", scope? }] }] }',
            },
            title: { type: 'string', description: 'Краткий заголовок изменения для журнала босса' },
            summary: { type: 'string', description: 'Описание изменения' },
        },
        required: ['security'],
    },
    async run(args, ctx) {
        if (!ctx?.session || ctx.session.twinCall)
            throw new Error('twin_security_save: недоступно в Service Plane');
        const place = ctx.place || globalThis.WORK;
        const { saveNodeSecurity } = await import('./node-rules.js');
        return saveNodeSecurity(place, { session: ctx.session, post: args });
    },
};

export const twinTools = [askAgentTool, twinRuleListTool, twinRuleSaveTool, twinScheduleSaveTool, twinSystemSaveTool, twinSecuritySaveTool];
