// @ts-check
/**
 * ИИ-разбор задач (.task): проверка прав, выбор точки запуска и модели,
 * формирование компактного контекста расследования и запуск новой сессии разбора.
 */
import { DEV_MODE } from '../../host/config.js';
import { isAdmin } from './system.js';
import { loadConfig } from './resources.js';
import { listAvailableChatModels, findFirstAvailableChatModel, isChatCapableModel } from './index.js';
import * as CHAT from '../../server/chat-threads.js';

function normNodePath(p) {
    const s = String(p || '').trim().replace(/\/+$/, '');
    return s || '/';
}

function fmtDurShort(ms) {
    const v = Math.max(0, Number(ms) || 0);
    if (!v)
        return '0с';
    if (v < 1000)
        return Math.round(v) + 'мс';
    const totalSec = Math.round(v / 1000);
    if (totalSec < 60)
        return totalSec + 'с';
    const h = Math.floor(totalSec / 3600);
    const m = Math.floor((totalSec % 3600) / 60);
    const s = totalSec % 60;
    if (h > 0)
        return `${h}ч ${String(m).padStart(2, '0')}м`;
    return `${m}м ${String(s).padStart(2, '0')}с`;
}

async function resolveDefaultModelForNode(node) {
    try {
        const cfg = await loadConfig(node).catch(() => ({}));
        if (cfg?.model && globalThis.WORK) {
            const item = await globalThis.WORK.get_item(cfg.model).catch(() => null);
            if (item) {
                await item.init?.catch?.(() => {});
                if (item.DATA?.enabled !== false && item.DATA?.disabled !== true && (item.aiActive ?? item.DATA?.aiActive) !== false && typeof item.streamChat === 'function' && isChatCapableModel(item))
                    return cfg.model;
            }
        }
    }
    catch { /* fallback below */ }
    return (await findFirstAvailableChatModel().catch(() => '')) || '';
}

function summarizeTaskMetrics(body, now = Date.now()) {
    const items = Array.isArray(body?.items) ? body.items : [];
    let modelMs = 0;
    let toolsMs = 0;
    let assistantTurns = 0;
    let calls = 0;
    let callErrors = 0;
    let inputTokens = 0;
    let outputTokens = 0;
    let totalTokens = 0;
    const errors = [];

    const walk = (list) => {
        for (const it of list || []) {
            if (!it)
                continue;
            if (it.type === 'error' && it.content) {
                errors.push(String(it.content).replace(/\s+/g, ' ').trim().slice(0, 240));
                continue;
            }
            if (it.type !== 'assistant')
                continue;
            assistantTurns++;
            modelMs += Math.max(0, Number(it.durationMs) || 0);
            if (it.error && it.content)
                errors.push(String(it.content).replace(/\s+/g, ' ').trim().slice(0, 240));
            const u = it.usage;
            if (u) {
                inputTokens += Number(u.prompt) || 0;
                outputTokens += Number(u.completion) || 0;
                totalTokens += Number(u.total) || ((Number(u.prompt) || 0) + (Number(u.completion) || 0));
            }
            for (const t of it.tools || []) {
                if (!t)
                    continue;
                calls++;
                if (t.status === 'error') {
                    callErrors++;
                    if (t.error)
                        errors.push(`${t.name || 'tool'}: ${String(t.error).replace(/\s+/g, ' ').trim().slice(0, 200)}`);
                }
                if (Array.isArray(t.items) && t.items.length)
                    walk(t.items);
                else
                    toolsMs += Math.max(0, Number(t.durationMs) || 0);
            }
        }
    };
    walk(items);

    const t = body?.timing;
    let activeMs = 0;
    if (t && typeof t === 'object' && t.activeMs != null) {
        const live = (body.status === 'running' && Number(t.startedAt) > 0)
            ? Math.max(0, now - Number(t.startedAt))
            : 0;
        activeMs = Math.max(0, Number(t.activeMs) || 0) + live;
    }
    else {
        activeMs = modelMs + toolsMs;
    }

    return {
        activeMs,
        modelMs,
        toolsMs,
        assistantTurns,
        calls,
        callErrors,
        inputTokens,
        outputTokens,
        totalTokens,
        errors: errors.slice(-3),
    };
}

const STATUS_LABELS = {
    idle: 'Готово',
    running: 'Работает (активна)',
    waiting: 'Ждёт ответа человека (активна)',
    needs_review: 'Нужна проверка',
    stopped: 'Остановлено',
    error: 'Ошибка',
    limit: 'Лимит шагов',
};

/**
 * Построить компактное стартовое сообщение для сессии ИИ-разбора (без дампа сырого JSON).
 */
export function buildReviewPrompt({ taskPath, body, nodePath, isRunning = false, note = '', now = Date.now() }) {
    const title = String(body?.title || body?.name || taskPath?.split('/').pop() || 'Задача').trim();
    const statusKey = isRunning ? (body?.status === 'waiting' ? 'waiting' : 'running') : String(body?.status || 'idle');
    const statusLabel = STATUS_LABELS[statusKey] || statusKey;
    const isActive = isRunning || statusKey === 'running' || statusKey === 'waiting';
    const srcPlace = normNodePath(body?.rolePath || body?.contextPath || nodePath || '/');
    const m = summarizeTaskMetrics(body, now);

    const lines = [
        'Используй навык `task-review` и проведи системный разбор проблемной задачи.',
        '',
        '## Сводка проблемной задачи',
        `- **Файл задачи (.task):** \`${taskPath}\``,
        `- **Название:** ${title}`,
        `- **Узел выполнения:** \`${srcPlace}\``,
        `- **Статус:** ${statusLabel}${isActive ? ' — задача не завершена; анализируй текущий снимок' : ''}`,
        `- **Модель задачи:** ${body?.model || '—'}`,
        `- **Время работы:** ${fmtDurShort(m.activeMs)} (модель: ${fmtDurShort(m.modelMs)}, инструменты: ${fmtDurShort(m.toolsMs)})`,
        `- **Объём:** ходов агента ${m.assistantTurns}, вызовов инструментов ${m.calls} (ошибок: ${m.callErrors}), токенов ${m.totalTokens.toLocaleString('ru-RU')} (вход ${m.inputTokens.toLocaleString('ru-RU')}, выход ${m.outputTokens.toLocaleString('ru-RU')})`,
    ];

    if (m.errors.length) {
        lines.push('- **Последние ошибки из ленты:**');
        for (const err of m.errors)
            lines.push(`  - ${err}`);
    }

    const cleanNote = String(note || '').trim();
    if (cleanNote) {
        lines.push('');
        lines.push('## Что пошло не так (комментарий пользователя)');
        lines.push(cleanNote);
    }

    lines.push('');
    lines.push('## Порядок работы');
    lines.push('1. Прочитай `.task` через `read` (`raw: true`, при большом файле — частями) и проверь контекст исходного узла (`readme`, `AGENT.md`, `memory.md`, навыки, схему и журналы).');
    lines.push('2. Выяви корневую причину проблемы и отнеси её к одной из категорий (модель/контекст, промпт/навык/память, схема/классы/формы, инструмент/права/модуль, баг ядра).');
    lines.push('3. Сначала выдай структурированный диагноз и конкретный план системного исправления (по канону WORK, без костылей).');
    lines.push('4. Не меняй файлы и настройки системы до моего явного подтверждения плана.');
    return lines.join('\n');
}

/**
 * Найти доступные пользователю точки запуска ИИ-разбора для данной задачи `.task`.
 * Доступ имеют только BOSS корня WORK (`/`) и владельцы (BOSS) проектов в цепочке задачи.
 */
export async function getReviewPoints(file, session) {
    if (!file)
        return [];
    const sessionMod = await import('./session.js');
    const body = await sessionMod.getBody(file).catch(() => null);
    const isRootBoss = DEV_MODE || await isAdmin(session).catch(() => false);

    const hintPath = String(body?.rolePath || body?.contextPath || '').trim();
    let place = null;
    if (hintPath && globalThis.WORK) {
        const hit = await globalThis.WORK.get_item(hintPath).catch(() => null);
        place = Array.isArray(hit) ? hit.at(-1) : hit;
    }
    if (!place)
        place = file.$class || file.$owner || file.$parent || null;

    const foundProjects = [];
    const seen = new Set();
    let rootEntry = null;

    for (let cur = place; cur; cur = cur.$parent) {
        await cur.init?.catch?.(() => {});
        const p = normNodePath(cur.path || '/');
        if (seen.has(p))
            break;
        seen.add(p);

        const isRootNode = cur === globalThis.WORK || cur.DATA?.isServer === true || p === '/';
        if (isRootNode) {
            if (isRootBoss) {
                rootEntry = {
                    path: '/',
                    label: String(cur.DATA?.label || cur.label || 'WORK (корень)'),
                    kind: 'root',
                    node: cur,
                };
            }
            continue;
        }

        if (cur.DATA?.isProject === true || cur.DATA?.db === true) {
            const roles = await cur.roles?.({ session }).catch(() => []) || [];
            if (isRootBoss || roles.includes('BOSS')) {
                foundProjects.push({
                    path: p,
                    label: String(cur.DATA?.label || cur.label || cur.id || p),
                    kind: 'project',
                    node: cur,
                });
            }
        }
    }

    if (isRootBoss && !rootEntry && globalThis.WORK) {
        await globalThis.WORK.init?.catch?.(() => {});
        rootEntry = {
            path: '/',
            label: String(globalThis.WORK.DATA?.label || globalThis.WORK.label || 'WORK (корень)'),
            kind: 'root',
            node: globalThis.WORK,
        };
    }

    // Сверху вниз: сначала корень `/`, затем внешний проект → ближайший подпроект
    const ordered = [];
    if (rootEntry)
        ordered.push(rootEntry);
    for (let i = foundProjects.length - 1; i >= 0; i--)
        ordered.push(foundProjects[i]);

    for (const pt of ordered)
        pt.defaultModel = await resolveDefaultModelForNode(pt.node);

    return ordered;
}

/**
 * Доступные точки запуска и чат-модели для попапа «ИИ разбор».
 */
export async function getReviewOptions(file, params = {}) {
    await file.assertAccess?.(params, 'read');
    const points = await getReviewPoints(file, params.session);
    if (!points.length)
        return { allowed: false, points: [], models: [] };
    const models = await listAvailableChatModels().catch(() => []);
    return {
        allowed: true,
        points: points.map(({ path, label, kind, defaultModel }) => ({ path, label, kind, defaultModel })),
        models: models.filter(m => m.active !== false),
    };
}

function parseReviewArgs(params = {}) {
    let post = params.post;
    if (typeof post === 'string' || Buffer.isBuffer?.(post)) {
        try { post = JSON.parse(String(post)); } catch { post = null; }
    }
    const out = { ...(post && typeof post === 'object' && !Array.isArray(post) ? post : {}), ...params };
    delete out.post;
    return out;
}

/**
 * Создать и сразу запустить новую сессию «ИИ разбор: ...» в выбранной точке (`/` или проект).
 */
export async function startReview(file, params = {}) {
    await file.assertAccess?.(params, 'read');
    const p = parseReviewArgs(params);
    const session = params.session;
    const points = await getReviewPoints(file, session);
    if (!points.length)
        throw new Error('Доступ запрещён: ИИ-разбор доступен владельцу проекта или администратору WORK');

    const reqTarget = p.targetPath ? normNodePath(p.targetPath) : '';
    const target = reqTarget ? points.find(pt => pt.path === reqTarget) : points[0];
    if (!target || !target.node)
        throw new Error('Доступ запрещён к выбранной точке разбора');

    const sessionMod = await import('./session.js');
    const srcBody = await sessionMod.getBody(file);
    const isRunning = sessionMod.isRunning(file);
    const srcPath = String(file.path || file.short || '');
    const origTitle = sessionMod.resolveTaskDisplayTitle(srcBody, srcPath.split('/').pop()?.replace(/\.task$/i, '') || 'Задача');

    const chosenModel = String(p.model || target.defaultModel || '').trim();
    const note = String(p.note || '').trim();
    const reviewPrompt = buildReviewPrompt({
        taskPath: srcPath,
        body: srcBody,
        nodePath: String(srcBody?.contextPath || srcBody?.rolePath || target.path),
        isRunning,
        note,
    });

    const title = ('ИИ разбор: ' + origTitle).slice(0, 80);
    const safeName = title
        .replace(/[<>:"/\\|?*\n\r]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 80) || 'ai-review';
    const uid = String(session?.uid || 'system').toUpperCase();

    const newBody = {
        type: 'task',
        version: 2,
        name: safeName,
        title,
        titleManual: true,
        created: Date.now(),
        updated: Date.now(),
        ...(chosenModel ? { model: chosenModel } : {}),
        mode: 'auto',
        role: 'BOSS',
        contextPath: target.path,
        reviewOf: srcPath,
        status: 'idle',
        items: [],
        todos: [],
        allowed: [],
        results: [],
    };

    const saveLog = await target.node.save_file({
        filename: safeName + '.task',
        post: JSON.stringify(newBody, null, 2),
        role: 'BOSS',
        skip_file_handler: true,
        session,
        sender: uid,
        encoding: 'utf-8',
    });
    const rawNewPath = saveLog?.logFullPath || (typeof saveLog?.path?.then === 'function' ? await saveLog.path : saveLog?.path) || '';
    const newPath = rawNewPath ? (rawNewPath.startsWith('/') ? rawNewPath : '/' + rawNewPath) : '';
    if (!newPath)
        throw new Error('Не удалось создать задачу разбора в узле ' + target.path);

    let newTaskItem = await globalThis.WORK.get_item(newPath);
    if (Array.isArray(newTaskItem))
        newTaskItem = newTaskItem.at(-1) || null;
    if (!newTaskItem)
        throw new Error('Созданная задача разбора не найдена: ' + newPath);

    if (typeof CHAT.sendMessage === 'function') {
        await CHAT.sendMessage(target.node, {
            uid,
            kind: 'twin',
            message: reviewPrompt,
            taskPath: newPath,
            session,
        }).catch(() => {});
    }

    await sessionMod.prompt(newTaskItem, {
        session,
        prompt: reviewPrompt,
        mode: 'auto',
        ...(chosenModel ? { model: chosenModel } : {}),
    });

    return {
        ok: true,
        taskPath: newPath,
        nodePath: target.path,
        model: chosenModel,
        title,
    };
}
