/**
 * Мета-инструменты агента: план (todo), вопрос человеку, субагенты, навыки, картинки.
 * ctx.env — окружение сессии: { agents, skills, makeTools(def, depth), makeSystem(def), place, config, llmFor(model) }.
 */
import { genId, stringifyFrontmatter, clip, callSnapshots, snapshotName } from '../util.js';
import { absPath, assertContextCone, callAs, getItem, writeBinary, markUntrustedByPaths } from './work.js';
import { ENGINE_AI } from '../resources.js';
import { untrustedNames } from '../taint.js';
import { analyzeFilesTool } from './analyze-files.js';

const TODO_STATUS = ['pending', 'in_progress', 'completed'];
export const MAX_DEPTH = 2;
export const SUBAGENT_MAX_TURNS = 20;
export const SUBAGENT_TIMEOUT_MS = 5 * 60 * 1000;
export const SUBAGENT_MAX_OUTPUT = 12288;
export const SUBAGENT_MAX_FAILURES = 2;
export const SUBAGENT_SOFT_DEADLINE_RATIO = 0.8;
export const SUBAGENT_SOFT_DEADLINE_NUDGE = '[Мягкий дедлайн] Приближается лимит времени субагента. Новые инструменты отключены — подведи итог по найденному.';

/** F31 (final 8.24): потолок дочерних задач на зону роли (env WORK_AGENT_START_MAX). */
const MAX_CHILD_TASKS = Number(process.env.WORK_AGENT_START_MAX) || 20;

/** Сколько ДОЧЕРНИХ .task (с полем parentTask и вне статуса stopped, вне history/) уже лежит в зоне роли — прежде чем заводить ещё одного (R13). */
async function countChildTasks(point, role) {
    try {
        const zone = await point.work_zone({ role });
        const dir = zone?.dir;
        if (!dir)
            return 0;
        const fs = await import('node:fs');
        let n = 0;
        const walk = d => {
            for (const e of fs.readdirSync(d, { withFileTypes: true })) {
                if (e.name === 'history' || e.name === '.index')
                    continue;
                if (e.isDirectory())
                    walk(d + '/' + e.name);
                else if (/\.task$/i.test(e.name)) {
                    try {
                        const raw = fs.readFileSync(d + '/' + e.name, 'utf-8');
                        if (!raw.includes('"parentTask"'))
                            continue;
                        const parsed = JSON.parse(raw);
                        if (parsed?.parentTask && parsed?.status !== 'stopped')
                            n++;
                    }
                    catch { /* пропуск битого файла */ }
                }
            }
        };
        walk(dir);
        return n;
    }
    catch {
        return 0; /* зона недоступна — путь agent_start сам откажет ниже */
    }
}

/** Снимки, созданные записями этой задачи (включая вложенные ленты субагентов). */
function collectSnapshots(items, out = []) {
    for (const it of items || []) {
        if (it?.type !== 'assistant') {
            out.push(...collectSnapshots(it?.items, []));
            continue;
        }
        for (const t of it.tools || []) {
            // любой инструмент со снимком — файл создан в WORK
            if (t?.status === 'ok' && t?.snapshot)
                out.push({ snapshot: t.snapshot, path: t.path || null, title: t.path ? String(t.path).split('/').pop() : null });
            // вложения, сохранённые через call → save_files (результат — JSON с includes)
            for (const snapshot of callSnapshots(t))
                out.push({ snapshot, path: null, title: snapshotName(snapshot) });
            if (Array.isArray(t?.items))
                collectSnapshots(t.items, out);
        }
    }
    return out;
}

function formatResults(results) {
    const list = Array.isArray(results) ? results : [];
    if (!list.length)
        return 'результаты не отмечены';
    return list.map((r, i) => {
        const snap = String(r.snapshot || '');
        const real = snap.replace(/\/\.([^/]+)\/history\/\d{4}-\d{2}-\d{2}\/[^/]+$/, '/$1');
        return (i + 1) + '. ' + (r.title || real) + '\n   путь: ' + real + (real !== snap ? '\n   снимок: ' + snap : '');
    }).join('\n');
}

/** Продолжимый ребёнок доступен только из своей родительской задачи под тем же пользователем. */
async function ownedChild(path, ctx) {
    if (!ctx.task?.path || !ctx.session?.uid)
        throw new Error('продолжимый агент доступен только из задачи пользователя');
    const child = await getItem(path, ctx);
    if (!child || Array.isArray(child) || !String(child.path).endsWith('.task'))
        throw new Error('дочерняя задача не найдена: ' + path);
    await callAs(child, 'assertAccess', {}, ctx, ctx.role);
    const core = await import('../session.js');
    const body = await core.getBody(child);
    const childRole = body.role || core.taskRole(child);
    if (body.parentTask !== ctx.task.path || body.ownerUid !== ctx.session.uid || (ctx.role && childRole !== ctx.role))
        throw new Error('задача не принадлежит этому агенту и роли');
    return { child, body, core };
}

export const metaTools = [
    {
        name: 'set_task_title',
        planSafe: true,
        description: 'Задать или обновить короткое осмысленное название текущей задачи (3–6 слов по сути дела, без кавычек, без точки в конце и без дословных реплик пользователя вроде «Да, попробую»). Вызывай на первом шаге и при изменении/уточнении темы задачи.',
        parameters: {
            type: 'object',
            properties: {
                title: { type: 'string', description: 'Короткое осмысленное название задачи (3–6 слов по сути работы)' },
            },
            required: ['title'],
        },
        async run({ title }, ctx) {
            const { setTaskTitle, cleanTaskTitle } = await import('../session.js');
            if (!ctx?.task) {
                const clean = cleanTaskTitle(title);
                return { ok: Boolean(clean), title: clean };
            }
            return setTaskTitle(ctx.task, title, ctx.session, { byAgent: true });
        },
    },
    {
        name: 'todo_write',
        planSafe: true,
        description: 'План работы (чек-лист), видимый человеку, и выбор уровня рассуждений (effort). Для задач из 3+ шагов: заведи план, держи ровно один пункт in_progress, отмечай completed сразу по факту. Передавай список целиком. Попутно можешь задать свой effort (off|low|medium|high) соразмерно сложности оставшихся шагов.',
        parameters: {
            type: 'object',
            properties: {
                todos: {
                    type: 'array',
                    items: {
                        type: 'object',
                        properties: {
                            content: { type: 'string', description: 'Что сделать (повелительно)' },
                            status: { type: 'string', enum: TODO_STATUS },
                        },
                        required: ['content', 'status'],
                    },
                },
                effort: {
                    type: 'string',
                    enum: ['off', 'low', 'medium', 'high', 'xhigh'],
                    description: 'Уровень твоих рассуждений на следующие ходы по сложности задачи: off (простые действия), low (обычная работа), medium (анализ/сверка/код), high/xhigh (сложная архитектура/отладка)',
                },
            },
            required: ['todos'],
        },
        async run(args, ctx) {
            const todos = (Array.isArray(args.todos) ? args.todos : [])
                .filter(t => t && t.content)
                .map(t => ({ content: String(t.content), status: TODO_STATUS.includes(t.status) ? t.status : 'pending' }));
            ctx.host.setTodos?.(todos);
            if (args.effort && ['off', 'low', 'medium', 'high', 'xhigh'].includes(String(args.effort))) {
                const eff = String(args.effort);
                ctx.host.setEffort?.(eff);
                try { ctx.host.effort = eff; } catch { /* getter-only on makeHost */ }
            }
            await ctx.host.save();
            const done = todos.filter(t => t.status === 'completed').length;
            return 'план обновлён: ' + done + '/' + todos.length + ' выполнено'
                + (args.effort ? ' (effort: ' + args.effort + ')' : '');
        },
    },
    {
        name: 'ask_user',
        planSafe: true,
        description: 'Спросить человека, когда без его решения дальше нельзя (выбор варианта, недостающие данные, подтверждение смысла). Можно дать варианты options или поля формы fields. Не спрашивай то, что можно выяснить инструментами. Свою рекомендацию излагай в тексте вопроса (question), а не отдельным полем или кнопкой «рекомендуемый» — варианты остаются нейтральным списком; свободный ответ человек вводит в промпт-панель.',
        parameters: {
            type: 'object',
            properties: {
                question: { type: 'string', description: 'Вопрос' },
                options: { type: 'array', items: { type: 'string' }, description: 'Варианты ответа (кнопки)' },
                multiple: { type: 'boolean', description: 'Можно выбрать несколько вариантов' },
                fields: {
                    type: 'array',
                    description: 'Поля формы для ввода данных',
                    items: {
                        type: 'object',
                        properties: {
                            id: { type: 'string' },
                            label: { type: 'string' },
                            type: { type: 'string', enum: ['text', 'textarea', 'number', 'date', 'select', 'checkbox'] },
                            options: { type: 'array', items: { type: 'string' } },
                            required: { type: 'boolean' },
                            value: {},
                        },
                        required: ['id', 'label'],
                    },
                },
            },
            required: ['question'],
        },
        async run(args, ctx) {
            const { host, entry, turn } = ctx;
            if (typeof host.wait !== 'function')
                return 'Человек недоступен (автономный запуск). Прими разумное решение сам и явно укажи допущение в ответе.';
            entry.status = 'waiting';
            await host.save();
            const res = await host.wait({ kind: 'question', item: turn.id, call: entry.id, question: args.question }) || {};
            entry.status = 'running';
            if (res.content)
                entry.answer = String(res.content).trim();
            if (res.values && typeof res.values === 'object' && Object.keys(res.values).length) {
                entry.values = res.values;
                return 'Ответ (форма):\n' + Object.entries(res.values).map(([k, v]) => '- ' + k + ': ' + (Array.isArray(v) ? v.join(', ') : v)).join('\n')
                    + (res.content ? '\nКомментарий: ' + res.content : '');
            }
            const answer = String(res.content ?? res.answer ?? '').trim();
            entry.answer = answer;
            return answer ? 'Ответ человека: ' + answer : 'Человек не ответил по существу.';
        },
    },
    {
        name: 'move_task',
        planSafe: true,
        permission: () => ({ verdict: 'allow' }),
        description: 'Предложить фактическому владельцу (USER) корня WORK перенести текущую задачу в корневой узел WORK («/») и продолжить выполнение там. Используется ТОЛЬКО для задач супер-администратора сервера (код ядра, каноны, системный типизатор, ОС, локальная сеть, терминал, перезапуск сервера). Для просмотра, консультаций и работы с прикладными узлами не используется.',
        parameters: {
            type: 'object',
            properties: {
                reason: { type: 'string', description: 'Коротко и по-человечески, какая именно серверная/системная операция требует прав супер-администратора в корне WORK' },
            },
            required: ['reason'],
        },
        async run(args, ctx) {
            const { host, entry, turn } = ctx;
            if ((ctx.depth || 0) > 0)
                return { error: 'Субагент не может переносить родительскую задачу.' };
            const { resolveTargetPlace, checkTargetMoveAccess } = await import('../scope.js');
            const { normalizeWorkPath } = await import('../permissions.js');
            const { MovedError } = await import('../loop.js');
            if (args?.target_path && normalizeWorkPath(args.target_path) !== '/') {
                return { error: 'Перенос задачи доступен только в корневой узел WORK («/») для серверных/системных задач. Для работы с другими проектами или ролями используйте ask_agent или откройте чат нужного узла.' };
            }
            const placePath = normalizeWorkPath(ctx.place?.path || ctx.contextPath || '/') || '/';
            const resolved = await resolveTargetPlace();
            if (placePath === resolved.path)
                return `Задача уже находится в корневом узле ${resolved.path} («${resolved.label}»).`;
            const access = await checkTargetMoveAccess(resolved.node, ctx.session);
            if (!access.allowed)
                return { error: (access.reason || 'Перенос в корень WORK доступен только фактическому владельцу (BOSS) корня WORK.') + ' Используй escalate, чтобы запросить права у руководителя (BOSS корня WORK).' };
            if (typeof host.wait !== 'function')
                return { error: 'В автономном запуске перенос задачи недоступен.' };
            const reason = String(args.reason || '').trim() || 'Требуются права супер-администратора в корневом узле WORK («/»)';
            entry.status = 'waiting';
            entry.moveRequest = {
                targetPath: resolved.path,
                targetLabel: resolved.label,
                targetRole: access.targetRole,
                reason,
            };
            await host.save();
            const res = await host.wait({
                kind: 'move',
                item: turn.id,
                call: entry.id,
                targetPath: resolved.path,
                targetLabel: resolved.label,
                targetRole: access.targetRole,
                reason,
            }) || {};
            delete entry.moveRequest;
            if (!res.accept) {
                entry.status = 'denied';
                entry.answer = res.content ? String(res.content) : 'Перенос отклонён пользователем';
                return entry.answer;
            }
            if (res.moved)
                throw new MovedError(res.moved);
            entry.status = 'ok';
            return `Задача перенесена в ${resolved.path}.`;
        },
    },
    {
        name: 'task',
        concurrent: true,
        planSafe: true,
        permission: () => ({ verdict: 'allow' }),
        description: 'Поручить подзадачу субагенту (свой контекст, свой набор инструментов). Для широкого исследования, параллельных независимых подзадач, объёмного чтения. Результат — его итоговый отчёт. Пиши поручение самодостаточно: субагент не видит этот разговор. Выбирай effort субагента по сложности поручения (off/low — поиск и чтение, medium — анализ/сверка/код, high — сложная архитектура и отладка). Субагент работает в той же роли задачи и не получает инструментов сверх твоего набора: работу, для которой тебе не хватает инструментов, ему не поручай — объясни ограничение пользователю.',
        parameters: {
            type: 'object',
            properties: {
                agent: { type: 'string', description: 'Имя субагента из списка «Субагенты»' },
                description: { type: 'string', description: 'Коротко (3–6 слов), что делает' },
                prompt: { type: 'string', description: 'Полное поручение: цель, контекст, что вернуть' },
                effort: {
                    type: 'string',
                    enum: ['off', 'low', 'medium', 'high', 'xhigh'],
                    description: 'Уровень рассуждений субагента по сложности подзадачи: off (простая выборка), low (поиск и сводка), medium (анализ, сверка, код), high/xhigh (сложная архитектура/отладка)',
                },
            },
            required: ['prompt'],
        },
        async run(args, ctx) {
            const env = ctx.env;
            const depth = (ctx.depth || 0) + 1;
            if (depth > MAX_DEPTH)
                throw new Error('слишком глубокая вложенность субагентов');
            const breaker = ctx.taskBreaker;
            if (breaker && breaker.consecutiveFailures >= SUBAGENT_MAX_FAILURES)
                return { error: `Делегирование субагенту (task) уже ${breaker.consecutiveFailures} раза подряд завершилось без результата. Не перезапускай task снова — выполни задачу напрямую (например через eval_data) или уточни ограничение пользователю.` };
            const name = String(args.agent || 'general');
            const def = env.agents.get(name);
            if (!def)
                throw new Error('нет субагента «' + name + '». Есть: ' + [...env.agents.keys()].join(', '));
            // декларативное требование субагента к поисковому плагину (requiresPlugins: [search]):
            // без активного плагина сразу структурированный отказ, без запуска модели
            const requiredPlugins = [].concat(def.meta?.requiresPlugins ?? []).map(p => String(p).trim().toLowerCase()).filter(Boolean);
            if (requiredPlugins.includes('search')) {
                try {
                    const { searchPluginState } = await import('./services.js');
                    const state = await searchPluginState(ctx.place || null);
                    if (!state.installed.length || !state.active.length) {
                        const details = state.installed.map(m => `${m.data?.label || m.id} (${m.reason || (m.status === 'yellow' ? 'отключён' : 'не настроен')})`).join('; ');
                        const error = state.installed.length
                            ? `субагент ${name} недоступен: поисковый плагин установлен, но отключён или не настроен — ${details}`
                            : `субагент ${name} недоступен: поисковых плагинов не установлено`;
                        return {
                            ok: false,
                            error,
                            reason: 'no_search_plugin',
                            code: 'no_search_plugin',
                            installed: state.installed.map(m => ({
                                id: m.id,
                                path: m.path,
                                label: m.data?.label || m.id,
                                status: m.status,
                                reason: m.reason || '',
                            })),
                            hint: `Проверь Маркетплейс (marketplace_catalog → marketplace_buy с подтверждением BOSS) или вызови escalate с конкретным поисковым плагином; без поискового плагина субагент ${name} не запускается.`,
                        };
                    }
                }
                catch { /* вне живого дерева проверка недоступна */ }
            }
            const entry = ctx.entry;
            entry.agent = name;
            const actionLabel = String(def.meta?.actionLabel || '').trim();
            const doneLabel = String(def.meta?.doneLabel || '').trim() || actionLabel;
            if (actionLabel)
                entry.agentActionLabel = actionLabel;
            if (doneLabel)
                entry.agentDoneLabel = doneLabel;
            const effort = ['off', 'low', 'medium', 'high', 'xhigh'].includes(String(args.effort || ''))
                ? String(args.effort)
                : (def.meta.effort ? String(def.meta.effort) : undefined);
            if (effort)
                entry.effort = effort;
            entry.items = [{ id: genId(), type: 'user', time: Date.now(), content: String(args.prompt) }];
            await ctx.host.save();
            // 9.2: дешёвая модель для субагентов (ai/config.js subagentModel) — если у агента нет своей (с автофоллбэком)
            const subModel = def.meta.model || env.config?.subagentModel;
            const rawLlm = subModel
                ? (env.resolveLlm ? await env.resolveLlm(subModel).catch(() => ctx.llm) : await env.llmFor(subModel).catch(() => ctx.llm))
                : ctx.llm;
            const subMaxOut = Math.min(Number(rawLlm?.maxOutput) || SUBAGENT_MAX_OUTPUT, SUBAGENT_MAX_OUTPUT);
            const llm = typeof rawLlm?.stream === 'function'
                ? {
                    ...rawLlm,
                    maxOutput: subMaxOut,
                    stream(req) {
                        const cap = Math.min(Number(req?.maxOutput) || subMaxOut, subMaxOut);
                        return rawLlm.stream({ ...req, maxOutput: cap });
                    },
                }
                : rawLlm;
            const timeoutMs = Math.max(100, Number(args.timeoutMs || def.meta.timeoutMs || env.config?.subagentTimeoutMs) || SUBAGENT_TIMEOUT_MS);
            const softDeadlineMs = Math.max(1, Math.min(timeoutMs - 1, Math.floor(timeoutMs * SUBAGENT_SOFT_DEADLINE_RATIO)));
            let activeAc = new AbortController();
            let timedOut = false;
            let softReached = false;
            let phase = 'main';
            const parentSignal = ctx.host?.signal;
            const onParentAbort = () => activeAc.abort();
            if (parentSignal?.aborted)
                activeAc.abort();
            else
                parentSignal?.addEventListener?.('abort', onParentAbort, { once: true });
            const timer = setTimeout(() => {
                timedOut = true;
                activeAc.abort();
            }, timeoutMs);
            const softTimer = setTimeout(() => {
                if (phase !== 'main' || timedOut)
                    return;
                softReached = true;
                activeAc.abort();
            }, softDeadlineMs);
            const makeSubHost = (signal) => ({
                mode: ctx.host?.mode || 'auto',
                allowed: ctx.host?.allowed,
                signal,
                save: () => ctx.host?.save?.(),
                emit: e => ctx.host?.emit?.(e),
                wait: typeof ctx.host?.wait === 'function' ? req => ctx.host.wait(req) : undefined,
                noteRetry: r => ctx.host?.noteRetry?.(r),
            });
            const loopCtx = {
                session: ctx.session,
                place: ctx.place,
                contextPath: ctx.contextPath,
                env,
                role: ctx.role,
                task: ctx.task,
                tz: ctx.tz,
                ...(ctx.escalationGuard ? { escalationGuard: ctx.escalationGuard } : {}),
                ...(ctx.auditSafeOnly ? { auditSafeOnly: true } : {}),
            };
            let res;
            try {
                res = await ctx.runLoop({
                    llm,
                    system: () => env.makeSystemParts(def),
                    items: entry.items,
                    tools: await env.makeTools(def, depth, ctx.tools),
                    host: makeSubHost(activeAc.signal),
                    depth,
                    taintedFrom: ctx.tainted || [],
                    hooks: ctx.hooks, // правила организации действуют и на субагента: иначе их обходило бы делегирование
                    // субагент работает в той же роли задачи и наследует защитные контуры (escalationGuard / auditSafeOnly)
                    ctx: loopCtx,
                    loadImage: env.loadImage,
                    effort,
                    maxTurns: Number(def.meta.maxTurns) || SUBAGENT_MAX_TURNS,
                });
                // Мягкий дедлайн (~80% timeoutMs): остаток времени — финальный ход без инструментов «подведи итог по найденному»
                if (softReached && !timedOut && !parentSignal?.aborted) {
                    phase = 'final';
                    clearTimeout(softTimer);
                    activeAc = new AbortController();
                    if (parentSignal?.aborted)
                        activeAc.abort();
                    entry.items.push({
                        id: genId(),
                        type: 'user',
                        time: Date.now(),
                        content: SUBAGENT_SOFT_DEADLINE_NUDGE,
                    });
                    await ctx.host?.save?.();
                    const finalRes = await ctx.runLoop({
                        llm,
                        system: () => env.makeSystemParts(def),
                        items: entry.items,
                        tools: [],
                        host: makeSubHost(activeAc.signal),
                        depth,
                        taintedFrom: ctx.tainted || [],
                        hooks: ctx.hooks,
                        ctx: loopCtx,
                        loadImage: env.loadImage,
                        effort,
                        maxTurns: 1,
                    });
                    if (finalRes)
                        res = finalRes;
                }
            }
            finally {
                clearTimeout(timer);
                clearTimeout(softTimer);
                parentSignal?.removeEventListener?.('abort', onParentAbort);
            }
            const last = [...entry.items].reverse().find(i => i.type === 'assistant' && i.content && !i.error);
            const text = res.content || last?.content || '';
            if (timedOut && !parentSignal?.aborted) {
                if (breaker)
                    breaker.consecutiveFailures++;
                if (text)
                    return text + `\n\n[Частичный отчёт: субагент остановлен по таймауту (${Math.round(timeoutMs / 1000)} с)]`;
                return { error: `субагент остановлен по таймауту (${Math.round(timeoutMs / 1000)} с)` };
            }
            if (res.status === 'stopped')
                return { error: 'остановлено' };
            if (!text || res.status === 'error') {
                if (breaker)
                    breaker.consecutiveFailures++;
                return { error: res.content || ('субагент не вернул отчёт (' + res.status + ')') };
            }
            if (breaker)
                breaker.consecutiveFailures = 0;
            return text;
        },
    },
    {
        name: 'agent_start',
        risk: 'write',
        outbound: true, // новый автономный агент получает инструкции: после внешнего содержимого — только с подтверждением (taint.js)
        description: 'Запустить продолжимого субагента в отдельной .task: сразу вернуть путь. Он переживает перезапуск и принимает agent_message. Роль и права — те же, что у родителя; для короткого разового поручения используй task.',
        parameters: { type: 'object', properties: {
            agent: { type: 'string', description: 'Имя агента из списка «Субагенты»' },
            prompt: { type: 'string', description: 'Самодостаточное поручение' },
            description: { type: 'string', description: 'Название задачи для человека' },
            effort: {
                type: 'string',
                enum: ['off', 'low', 'medium', 'high', 'xhigh'],
                description: 'Уровень рассуждений субагента по сложности задачи (off | low | medium | high | xhigh)',
            },
        }, required: ['agent', 'prompt'] },
        async run(args, ctx) {
            if (!ctx.task?.path || !ctx.session?.uid)
                throw new Error('agent_start: нужна задача пользователя');
            const depth = (ctx.depth || 0) + 1;
            if (depth > MAX_DEPTH)
                throw new Error('превышена глубина делегирования');
            const def = ctx.env.agents.get(String(args.agent));
            if (!def)
                throw new Error('нет субагента «' + args.agent + '»');
            const preview = await ctx.env.makeTools(def, depth, ctx.tools);
            if (!preview.length)
                throw new Error('субагенту в этой роли недоступны инструменты');
            // R3 (8.31): ограничение call родителя переживает перезапуск дочерней задачи —
            // в теле (body.callRestrict); применяется при каждом запуске (session.js → makeTools)
            const pcall = preview.find(t => t.name === 'call' && t.restrictedMethods);
            const point = ctx.env.place;
            if (!point || typeof point.save_file !== 'function')
                throw new Error('нет рабочей точки для дочерней задачи');
            // F31: дочерняя задача не мягче родителя — наследует его режим (ask/plan);
            // у auto родителя остаётся auto (человек уже разрешил свободный режим)
            const parentMode = ['ask', 'plan'].includes(String(ctx.host?.mode || '')) ? ctx.host.mode : 'auto';
            // F31: потолок дочерних задач в зоне роли (живое чтение — настроить можно без рестарта)
            const max = Number(process.env.WORK_AGENT_START_MAX) || MAX_CHILD_TASKS;
            const existing = await countChildTasks(point, ctx.role || undefined);
            if (existing >= max)
                throw new Error('agent_start: в зоне роли уже ' + existing + ' дочерних задач (потолок ' + max
                    + ') — останови ненужные (agent_stop) или используй разовых субагентов (task)');
            const name = String(args.description || args.agent).slice(0, 80);
            const effort = ['off', 'low', 'medium', 'high', 'xhigh'].includes(String(args.effort || ''))
                ? String(args.effort)
                : (def.meta.effort ? String(def.meta.effort) : undefined);
            const body = { name, title: name, created: Date.now(), items: [], version: 2, status: 'idle', mode: parentMode,
                parentTask: ctx.task.path, ownerUid: ctx.session.uid, childAgent: def.name, childDepth: depth,
                model: def.meta.model || ctx.llm.name,
                ...(ctx.role ? { role: ctx.role } : {}),
                ...(effort ? { effort } : {}),
                ...(pcall ? { callRestrict: [...pcall.restrictedMethods] } : {}) };
            // skip_file_handler: не запускать триггер одновременно с явным prompt ниже.
            const log = await callAs(point, 'save_file', {
                filename: name.replace(/[<>:"/\\|?*\r\n]/g, ' ').trim() + '.task',
                post: JSON.stringify(body), skip_file_handler: true,
            }, ctx, ctx.role || undefined);
            const path = log?.logFullPath || log?.path;
            if (!path)
                throw new Error('сохранение дочерней задачи не вернуло путь');
            const child = await getItem(path, ctx);
            if (!child || Array.isArray(child))
                throw new Error('дочерняя задача создана, но пока не найдена: ' + path);
            const core = await import('../session.js');
            await core.prompt(child, { session: ctx.session, prompt: String(args.prompt) });
            ctx.entry.path = path;
            return 'Продолжимый агент ' + def.name + ' запущен: ' + path + '. Следить: agent_status; уточнить: agent_message; остановить: agent_stop.';
        },
    },
    {
        name: 'agent_status', readonly: true,
        description: 'Статус и последний ответ своего продолжимого субагента по пути из agent_start.',
        parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
        async run(args, ctx) {
            const { child, body, core } = await ownedChild(args.path, ctx);
            // ответ дочернего агента мог быть составлен из внешнего содержимого — тот же режим, что у чужого текста
            if (ctx.entry && untrustedNames(body.items).size)
                ctx.entry.untrusted = true;
            const last = [...body.items].reverse().find(i => i.type === 'assistant' && i.content);
            return { path: child.path, status: core.isRunning(child) ? 'running' : body.status,
                waiting: body.waiting || null, last: last?.content || '', updated: body.updated };
        },
    },
    {
        name: 'agent_message', risk: 'write', outbound: true,
        description: 'Отправить сообщение своему продолжимому субагенту. Во время работы оно ставится в очередь; ожидание вопроса не подменяется ответом родителя.',
        parameters: { type: 'object', properties: { path: { type: 'string' }, prompt: { type: 'string' } }, required: ['path', 'prompt'] },
        async run(args, ctx) {
            const { child, core } = await ownedChild(args.path, ctx);
            const res = await core.message(child, { session: ctx.session, prompt: String(args.prompt) });
            return res.queued ? 'сообщение поставлено в очередь ' + child.path : 'сообщение передано ' + child.path;
        },
    },
    {
        name: 'agent_stop', risk: 'danger',
        description: 'Остановить своего продолжимого субагента; его собственная задача и история останутся доступны.',
        parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
        async run(args, ctx) {
            const { child, core } = await ownedChild(args.path, ctx);
            await core.stop(child, { session: ctx.session });
            return 'субагент остановлен: ' + child.path;
        },
    },
    {
        name: 'publish',
        risk: 'write',
        description: 'Отметить файл-результат задачи для общей ленты. В чате останется только карточка задачи с выбранным, промежуточные версии не шумят. Передай snapshot из результата write/append/edit/sandbox_export или из includes результата call → save_files (путь .../history/...), несколько файлов — несколько вызовов. Убрать: action remove. Посмотреть набор: action list.',
        parameters: {
            type: 'object',
            properties: {
                snapshot: { type: 'string', description: 'WORK-путь снимка из результата записи' },
                title: { type: 'string', description: 'Название для ленты (по умолчанию — имя файла)' },
                action: { type: 'string', enum: ['add', 'remove', 'list'], description: 'По умолчанию add' },
            },
        },
        async run(args, ctx) {
            if (!ctx?.task?.path)
                throw new Error('publish — только внутри задачи');
            const core = await import('../session.js');
            const action = args?.action || 'add';
            if (action === 'list')
                return formatResults(await core.getBody(ctx.task).then(b => b.results || []));
            const snapshot = String(args?.snapshot || '').trim();
            if (!snapshot)
                throw new Error('publish: нужен snapshot из результата write/append/edit/sandbox_export или includes результата call → save_files');
            if (action === 'remove')
                return formatResults(await core.addTaskResult(ctx.task, { snapshot, remove: true }, ctx.session));
            const known = collectSnapshots((await core.getBody(ctx.task)).items);
            const hit = known.find(s => s.snapshot === snapshot)
                || [...known].reverse().find(s => s.path && s.path === snapshot);
            if (!hit)
                throw new Error('publish: снимок не из этой задачи — передай snapshot из результата записи (write/append/edit/sandbox_export) или includes результата call → save_files, а не живой путь файла');
            const effectiveSnapshot = hit.snapshot;
            const item = await getItem(effectiveSnapshot, ctx).catch(() => null);
            if (!item || Array.isArray(item))
                throw new Error('publish: снимок не найден: ' + effectiveSnapshot);
            const results = await core.addTaskResult(ctx.task,
                { snapshot: effectiveSnapshot, title: args?.title || hit.title }, ctx.session);
            return 'опубликовано (' + results.length + '):\n' + formatResults(results);
        },
    },
    {
        name: 'skill',
        readonly: true,
        description: 'Загрузить навык (проверенный рецепт) по имени из списка «Навыки» и следовать ему. Если точного имени нет, подбирает ближайший по смыслу запроса к имени/описанию навыка.',
        parameters: {
            type: 'object',
            properties: { name: { type: 'string', description: 'Имя навыка или запрос по смыслу (например «постановка целей»)' } },
            required: ['name'],
        },
        async run(args, ctx) {
            const query = String(args.name || '').trim();
            let s = ctx.env.skills.get(query);
            let matchedBy = '';
            if (!s) {
                // Retrieval по близости (Voyager): токены запроса против имени+описания навыка
                const norm = t => String(t || '').toLowerCase().replace(/[^a-zа-я0-9\s-]/gi, ' ').split(/[\s-]+/).filter(w => w.length > 2);
                const qTokens = new Set(norm(query));
                let best = null, bestScore = 0;
                if (qTokens.size) {
                    for (const cand of ctx.env.skills.values()) {
                        const hay = new Set([...norm(cand.name), ...norm(cand.meta?.description)]);
                        let hit = 0;
                        for (const t of qTokens) if (hay.has(t)) hit++;
                        const score = hit / qTokens.size;
                        if (score > bestScore) { bestScore = score; best = cand; }
                    }
                }
                if (best && bestScore >= 0.34) {
                    s = best;
                    matchedBy = ' (подобран по смыслу «' + query + '», точное имя «' + best.name + '»)';
                }
            }
            if (!s)
                throw new Error('нет навыка «' + args.name + '». Есть: ' + ([...ctx.env.skills.keys()].join(', ') || '—'));
            ctx.entry.path = s.path;
            return '# Навык ' + s.name + matchedBy + '\n' + (s.meta.description ? s.meta.description + '\n\n' : '') + s.body;
        },
    },
    {
        name: 'save_skill',
        risk: 'write',
        outbound: true, // новый навык = закрепление инструкций в системе (taint.js)
        target: args => {
            const name = String(args?.name || 'skill').trim().toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '') || 'skill';
            if (args?.scope === 'global')
                return ENGINE_AI + '/skills/' + name + '/SKILL.md';
            if (args?.targetPath)
                return String(args.targetPath).replace(/\/+$/, '') + '/ai/skills/' + name + '/SKILL.md';
            return null;
        },
        description: 'Сохранить удачно выполненную работу как навык (формат <id>/SKILL.md) — рецепт для повторения: когда применять, шаги (какие инструменты, пути, контракты), проверки результата, подводные камни. По умолчанию сохраняет в текущий узел; можно указать targetPath целевого модуля или класса.',
        parameters: {
            type: 'object',
            properties: {
                name: { type: 'string', description: 'Имя навыка: латиница, цифры, дефис (например register-accounts)' },
                description: { type: 'string', description: 'Когда применять — одной фразой (по ней навык выбирают)' },
                content: { type: 'string', description: 'Тело навыка в markdown: шаги, пути, проверки' },
                targetPath: { type: 'string', description: 'WORK-путь целевого класса или модуля (по умолчанию — текущий узел)' },
                scope: { type: 'string', enum: ['place', 'global'], description: 'place — в целевой класс/узел (по умолчанию), global — в базовый пакет движка' },
            },
            required: ['name', 'description', 'content'],
        },
        async run(args, ctx) {
            const name = String(args.name).trim().toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '');
            if (!name)
                throw new Error('имя навыка: латиница/цифры/дефис');
            const post = stringifyFrontmatter({ name, description: args.description, created: new Date().toLocalDay() }, args.content);
            let folder, where, folderArg;
            if (args.scope === 'global') {
                folder = await getItem(ENGINE_AI, ctx);
                where = ENGINE_AI + '/skills/' + name + '/SKILL.md';
                folderArg = 'skills/' + name;
            }
            else {
                let targetNode = ctx.env.place;
                if (args.targetPath) {
                    const tp = absPath(args.targetPath, ctx);
                    assertContextCone(tp, ctx);
                    targetNode = await getItem(tp, ctx);
                }
                folder = targetNode?.meta_folder;
                if (!folder)
                    throw new Error('у целевого узла нет метапапки для навыков');
                where = folder.path + '/ai/skills/' + name + '/SKILL.md';
                folderArg = 'ai/skills/' + name;
            }
            const params = { folder: folderArg, filename: 'SKILL.md', post };
            if (ctx?.task?.path)
                params.mainContext = ctx.task.path;
            await callAs(folder, 'save_file', params, ctx);
            ctx.entry.path = where;
            ctx.env.skills.set(name, { name, meta: { name, description: args.description }, body: String(args.content), path: where, scope: args.targetPath || args.scope || 'place' });
            return 'навык сохранён: ' + where;
        },
    },
    {
        name: 'install_skill',
        risk: 'write',
        outbound: true,
        target: args => (args?.scope && args.scope !== 'global' ? String(args.scope) : ENGINE_AI) + '/skills/' + String(args?.id || args?.hostId || 'external'),
        description: 'Установить внешний навык (SKILL.md) в WORK: из локального каталога OpenCode / Claude на этом ПК (hostId, например "grill-me"), по прямой или GitHub-ссылке (url), либо из готового Markdown (content).',
        parameters: {
            type: 'object',
            properties: {
                hostId: { type: 'string', description: 'Имя навыка, установленного на ПК в OpenCode/Claude (~/.config/opencode/skills, ~/.claude/skills), например "grill-me"' },
                url: { type: 'string', description: 'URL файла SKILL.md или папки навыка на GitHub' },
                id: { type: 'string', description: 'Имя навыка латиницей (если не указано во фронтматтере)' },
                description: { type: 'string', description: 'Описание навыка (если не указано во фронтматтере)' },
                content: { type: 'string', description: 'Содержимое SKILL.md (при установке из текста)' },
                scope: { type: 'string', description: 'global (по умолчанию — для всего WORK) или place (для текущей точки)' },
            },
        },
        async run(args, ctx) {
            const { installExternalSkill } = await import('../extensions.js');
            const res = await installExternalSkill({
                ...args,
                place: ctx?.env?.place,
            }, ctx);
            if (ctx?.entry)
                ctx.entry.path = res.path;
            return `Навык «${res.name}» установлен в ${res.path} (источник: ${res.source}). Теперь его можно вызывать через @${res.name} или инструмент skill.`;
        },
    },
    {
        name: 'generate_image',
        risk: 'write',
        target: args => absPath(args?.path, null),
        description: 'Сгенерировать изображение по описанию и сохранить в файл (png).',
        parameters: {
            type: 'object',
            properties: {
                prompt: { type: 'string', description: 'Подробное описание сцены (лучше на английском)' },
                path: { type: 'string', description: 'WORK-путь файла, например /USERS/…/work/картинка.png' },
            },
            required: ['prompt', 'path'],
        },
        async run(args, ctx) {
            const model = await ctx.env.imageModel();
            if (!model)
                throw new Error('нет модели с capabilities image в /MODELS (или imageModel в ai/config.js)');
            const pic = await model.generateImage({ prompt: args.prompt });
            const path = /\.(png|jpe?g|webp)$/i.test(args.path) ? args.path : args.path + '.png';
            const real = await writeBinary(path, Buffer.from(pic.base64, 'base64'), ctx);
            ctx.entry.path = real;
            ctx.entry.image = true;
            return 'изображение сохранено: ' + real + ' (' + (pic.model || model.short) + ')';
        },
    },
    {
        name: 'transcribe_audio',
        readonly: true,
        concurrent: true,
        untrusted: true,
        target: args => absPath(args?.path, null),
        description: 'Распознать речь из аудиофайла в дереве WORK (wav, ogg, oga, mp3, m4a, webm) и вернуть расшифровку текстом.',
        parameters: {
            type: 'object',
            properties: {
                path: { type: 'string', description: 'WORK-путь аудиофайла, например work/voice.ogg' },
                language: { type: 'string', description: 'Язык речи (по умолчанию ru)' },
                prompt: { type: 'string', description: 'Необязательная подсказка терминов/имён для точности распознавания' },
            },
            required: ['path'],
        },
        async run(args, ctx) {
            const targetPath = absPath(args?.path, ctx);
            assertContextCone(targetPath, ctx);
            const item = await getItem(targetPath, ctx);
            if (!item || Array.isArray(item))
                throw new Error('аудиофайл не найден: ' + targetPath);
            const data = await item.load({ session: ctx?.session });
            const audio = Buffer.isBuffer(data) ? data : Buffer.from(data ?? '');
            if (!audio.length)
                throw new Error('аудиофайл пуст: ' + targetPath);
            if (audio.length > 25 * 1024 * 1024)
                throw new Error('аудиофайл больше 25 МБ (' + Math.round(audio.length / 1024 / 1024) + ' МБ)');
            const model = await ctx.env?.sttModel?.();
            if (!model) {
                throw new Error(ctx.env?.private
                    ? 'нет локальной STT-модели (capabilities stt) для режима «данные не покидают сервер»'
                    : 'нет активной модели распознавания речи (capabilities stt; укажите sttModel в ai/config.js или активируйте модель)');
            }
            const filename = String(item.id || targetPath.split('/').pop() || 'speech.wav');
            const res = await model.transcribe({
                audio,
                filename,
                language: args?.language || 'ru',
                prompt: args?.prompt,
            });
            await markUntrustedByPaths([item.path || targetPath], ctx);
            if (ctx?.entry)
                ctx.entry.path = item.path || targetPath;
            return {
                path: item.path || targetPath,
                model: res?.model || model.short || model.id || '',
                text: String(res?.text ?? '').trim(),
            };
        },
    },
    {
        name: 'panel',
        readonly: true,
        description: 'Панель наблюдаемости (только админ): задачи в работе и ожидающие человека, стоимость агентов за день и месяц (по пользователям), последние записи журнала безопасности, песочницы.',
        parameters: {
            type: 'object',
            properties: {},
        },
        async run(args, ctx) {
            const { isAdmin } = await import('../system.js');
            if (!(await isAdmin(ctx?.session)))
                throw new Error('панель наблюдаемости — только администратору WORK (задачи и траты всех)');
            const p = await globalThis.WORK.agent_panel({}); // права проверены выше (isAdmin); вызов системный
            const { money } = await import('../cost.js');
            const out = ['Панель агентов (' + p.time.replace('T', ' ').slice(0, 16) + ')'];
            if (p.tasks?.running || p.tasks?.waiting) {
                out.push('Задачи: ' + (p.tasks.running?.length || 0) + ' в работе, ' + (p.tasks.waiting?.length || 0) + ' ждут человека');
                for (const t of (p.tasks.running || []).slice(0, 10))
                    out.push('- [работает] ' + t);
                for (const t of (p.tasks.waiting || []).slice(0, 10))
                    out.push('- [ждёт человека] ' + t);
                const more = (p.tasks.running?.length || 0) + (p.tasks.waiting?.length || 0) - 20;
                if (more > 0)
                    out.push('… ещё ' + more);
            }
            else
                out.push('Задачи: незаконченных нет');
            if (p.cost?.day) {
                const c = p.cost;
                out.push('Стоимость: сегодня ' + c.day.tokens.toLocaleString('ru-RU') + ' токенов, ' + (c.day.cost ? money(c.day.cost) : 'без тарифов')
                    + '; месяц ' + c.month.tokens.toLocaleString('ru-RU') + ' токенов, ' + (c.month.cost ? money(c.month.cost) : 'без тарифов'));
                if (c.byUserDay?.length)
                    out.push('По пользователям (сегодня): ' + c.byUserDay.slice(0, 10).map(u => u.uid + ' ' + u.tokens.toLocaleString('ru-RU') + ' ток.' + (u.cost ? ' ' + money(u.cost) : '')).join(', '));
            }
            if (p.audit?.last) {
                const counts = Object.entries(p.audit.counts || {}).map(([k, v]) => k + ' ' + v).join(', ');
                out.push('Журнал безопасности (сегодня, последние): '
                    + (p.audit.last.map(r => r.event + (r.tool ? '/' + r.tool : '') + ' → ' + (r.verdict || '') + (r.outcome ? ' ' + r.outcome : '')).slice(0, 5).join('; ') || 'записей нет'));
                if (counts)
                    out.push('События сегодня: ' + counts);
            }
            if (p.sandbox?.computers)
                out.push('Песочницы: ' + p.sandbox.computers.length + ' (' + p.sandbox.computers.filter(c => c.state === 'running').length + ' запущено)'
                    + (p.sandbox.computers.length ? ': ' + p.sandbox.computers.slice(0, 10).map(c => (c.owner || '?') + '/' + (c.name || '?') + ' ' + c.state).join(', ') : ''));
            else if (p.sandbox?.unavailable)
                out.push('Песочницы: Docker недоступен (' + p.sandbox.unavailable + ')');
            return out.join('\n');
        },
    },
    {
        name: 'budget',
        readonly: true,
        description: 'Стоимость и бюджет: потрачено в этой задаче (ходы, токены, деньги по тарифам моделей), дневной лимит пользователя и трата сегодня, оценка следующего хода. all:true (админу) — траты всех пользователей за сегодня.',
        parameters: {
            type: 'object',
            properties: { all: { type: 'boolean', description: 'Только админу: траты всех пользователей за сегодня' } },
        },
        async run(args, ctx) {
            const { usageTotals, money } = await import('../cost.js');
            const { isAdmin } = await import('../system.js');
            // сумма по ленте задачи (включая вложенные ленты субагентов)
            const walk = (items, acc) => {
                for (const it of items || []) {
                    if (it?.type !== 'assistant')
                        continue;
                    if (it.usage) {
                        acc.turns++;
                        acc.prompt += Number(it.usage.prompt) || 0;
                        acc.completion += Number(it.usage.completion) || 0;
                        acc.cached += Number(it.usage.cached) || 0;
                        acc.cost += Number(it.usage.cost ?? 0) || 0;
                        acc.priced = acc.priced || it.usage.cost != null;
                    }
                    for (const t of it.tools || [])
                        walk(t?.items, acc);
                }
                return acc;
            };
            const out = [];
            const body = ctx?.task && typeof ctx.task.getBody === 'function' ? await ctx.task.getBody().catch(() => null) : null;
            const t = body ? walk(body.items, { turns: 0, prompt: 0, completion: 0, cached: 0, cost: 0, priced: false }) : null;
            if (t?.turns)
                out.push('Задача: ' + t.turns + ' ход(ов), ' + (t.prompt + t.completion + t.cached).toLocaleString('ru-RU') + ' токенов'
                    + (t.priced ? ', ' + money(t.cost) + ' (по тарифам моделей)' : ' (тарифы моделей не заданы — pricing в карточке модели)'));
            else
                out.push('Задача: расходов ещё нет (списание — после каждого хода с ответом модели)');
            // дневной лимит пользователя
            const limits = ctx?.env?.config?.limits || {};
            const uid = ctx?.session?.uid || 'anonymous';
            const spent = await usageTotals({ uid });
            if (limits.dayTokens || limits.dayCost)
                out.push('Дневной лимит: ' + (limits.dayTokens ? limits.dayTokens.toLocaleString('ru-RU') + ' токенов' : '')
                    + (limits.dayTokens && limits.dayCost ? ' / ' : '') + (limits.dayCost ? '$' + limits.dayCost : '')
                    + ' — потрачено сегодня: ' + spent.tokens.toLocaleString('ru-RU') + ' токенов, ' + (spent.cost ? money(spent.cost) : 'без тарифов'));
            else
                out.push('Дневной лимит: не задан (ai/config.js limits: { dayTokens, dayCost }); потрачено сегодня: '
                    + spent.tokens.toLocaleString('ru-RU') + ' токенов' + (spent.cost ? ', ' + money(spent.cost) : ''));
            if (args?.all) {
                if (!(await isAdmin(ctx?.session)))
                    throw new Error('траты всех пользователей видит только администратор WORK');
                const every = await usageTotals({});
                out.push('Все пользователи сегодня: ' + every.rows + ' ход(ов), ' + every.tokens.toLocaleString('ru-RU') + ' токенов, ' + (every.cost ? money(every.cost) : 'без тарифов'));
            }
            // оценка следующего хода: средний расход хода этой задачи
            if (t?.turns)
                out.push('Оценка следующего хода: ~' + Math.round((t.prompt + t.completion + t.cached) / t.turns).toLocaleString('ru-RU') + ' токенов'
                    + (t.priced ? ', ~' + money(t.cost / t.turns) : ''));
            return out.join('\n');
        },
    },
    analyzeFilesTool,
];

/** Короткий листинг для system: имя — описание. */
export function listing(map, max = 60) {
    // сначала сортируем по имени, затем берём первые max: детерминированный набор и порядок независимо от обхода ФС
    return [...map.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)).slice(0, max).map(d => '- ' + d.name + ': ' + clip(String(d.meta.description || d.body.split('\n')[0] || ''), 160)).join('\n');
}
