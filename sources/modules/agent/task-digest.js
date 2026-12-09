/**
 * Детерминированная выжимка и читаемый дайджест файла задачи (.task, version 2).
 * Используется инструментом read (вместо сырого JSON по умолчанию) и RAG-индексатором.
 */

const STATUS_LABEL = {
    idle: 'выполнено / ожидание',
    running: 'выполняется',
    waiting: 'ожидает ответа',
    needs_review: 'требует проверки',
    stopped: 'остановлено',
    error: 'ошибка',
    limit: 'достигнут лимит',
};

function clipText(s, max) {
    const str = String(s ?? '').trim();
    if (!max || str.length <= max)
        return str;
    return str.slice(0, max - 1).trimEnd() + '…';
}

function fmtTime(ms) {
    const n = Number(ms);
    if (!Number.isFinite(n) || n <= 0)
        return '';
    try {
        return new Date(n).toISOString().slice(0, 16).replace('T', ' ');
    }
    catch {
        return '';
    }
}

export function basenameOf(p) {
    return String(p || '').split('/').filter(Boolean).pop() || '';
}

/** Извлечь 16-символьный hex UID владельца из имени файла `<time>.<uid>.task` или папки `.<time>.<uid>.task`. */
export function taskOwnerUidFromPath(p) {
    const m = /(?:^|\/)\.?(\d{10,16})\.([0-9A-F]{16})\.task(?:\/|$)/i.exec(String(p || ''));
    return m ? m[2].toUpperCase() : null;
}

/** Извлечь timestamp (ms) из имени `<time>.<uid>.task`. */
export function taskTimeFromPath(p) {
    const m = /(?:^|\/)\.?(\d{10,16})\.[0-9A-F]{16}\.task(?:\/|$)/i.exec(String(p || ''));
    return m ? Number(m[1]) : 0;
}

/** Проверить, является ли сегмент пути рабочей папкой вложений задачи `.<name>.task`. */
export function isTaskStorageSegment(seg) {
    const s = String(seg || '');
    return s.length > 6 && s[0] === '.' && s.toLowerCase().endsWith('.task');
}

function summarizeToolCalls(tools) {
    if (!Array.isArray(tools) || !tools.length)
        return '';
    const parts = [];
    for (const t of tools) {
        if (!t?.name)
            continue;
        const target = t.args?.path || t.args?.query || t.args?.name || t.args?.command || '';
        const argNote = target ? `(${clipText(String(target).replace(/\s+/g, ' '), 48)})` : '';
        const st = t.status && t.status !== 'ok' ? ` [${t.status}]` : '';
        parts.push(t.name + argNote + st);
        if (parts.length >= 12) {
            if (tools.length > 12)
                parts.push(`… +${tools.length - 12}`);
            break;
        }
    }
    return parts.join(', ');
}

/**
 * Разобрать JSON тела .task и сформировать дайджест.
 * @param {string | object} rawOrObj
 * @param {{ path?: string, mode?: 'read' | 'rag', maxChars?: number }} [opts]
 */
export function extractTaskDigest(rawOrObj, opts = {}) {
    const mode = opts.mode === 'rag' ? 'rag' : 'read';
    const path = String(opts.path || '');
    let body = rawOrObj;
    if (typeof rawOrObj === 'string') {
        try {
            body = JSON.parse(rawOrObj);
        }
        catch {
            return null;
        }
    }
    if (!body || typeof body !== 'object' || Array.isArray(body))
        return null;

    const items = Array.isArray(body.items) ? body.items : [];
    const results = Array.isArray(body.results) ? body.results.filter(r => r && (r.snapshot || r.title)) : [];
    const todos = Array.isArray(body.todos) ? body.todos.filter(t => t && t.content) : [];
    const summary = typeof body.summary === 'string' ? body.summary.trim() : '';
    const status = String(body.status || 'idle');
    const title = String(body.title || body.name || '').trim()
        || clipText(items.find(i => i?.type === 'user' && i.content)?.content || '', 90)
        || basenameOf(path)
        || 'Задача';
    const owner = String(body.owner || '').trim().toUpperCase() || taskOwnerUidFromPath(path) || '';
    const created = Number(body.created) || taskTimeFromPath(path) || 0;
    const updated = Number(body.updated) || 0;

    const hasAssistantReply = items.some(i => i?.type === 'assistant' && !i.error && String(i.content || '').trim().length > 0);
    const hasSummaryItem = items.some(i => i?.type === 'summary' && String(i.content || '').trim().length > 0);
    const hasErrorContent = items.some(i => (i?.type === 'error' || (i?.type === 'assistant' && i.error)) && String(i.content || '').trim().length > 0);
    const isEmpty = !summary && !results.length && !hasAssistantReply && !hasSummaryItem && !hasErrorContent;

    const lines = [];
    if (mode === 'read') {
        lines.push(`# Задача: ${title}`);
        const meta = [];
        if (path) meta.push(`Путь: ${path}`);
        meta.push(`Статус: ${status} (${STATUS_LABEL[status] || status})`);
        if (created) meta.push(`Создана: ${fmtTime(created)}`);
        if (updated && updated !== created) meta.push(`Обновлена: ${fmtTime(updated)}`);
        if (body.role) meta.push(`Роль: ${body.role}`);
        if (owner) meta.push(`Владелец: ${owner}`);
        if (body.contextPath) meta.push(`Контекст: ${body.contextPath}`);
        lines.push(meta.join(' | '));
    }
    else {
        const when = fmtTime(created);
        lines.push(`Задача${when ? ' (' + when + ')' : ''}: ${title}`);
        lines.push(`Статус: ${status}${body.role ? ' | Роль: ' + body.role : ''}`);
    }

    if (summary) {
        lines.push('');
        lines.push(mode === 'read' ? '## Краткое резюме' : 'Резюме:');
        lines.push(summary);
    }

    if (results.length) {
        lines.push('');
        lines.push(mode === 'read' ? '## Результаты (publish)' : 'Результаты:');
        for (const r of results) {
            const label = String(r.title || basenameOf(r.snapshot) || 'Результат').trim();
            lines.push(r.snapshot ? `- ${label}: ${r.snapshot}` : `- ${label}`);
        }
    }

    if (mode === 'read' && todos.length) {
        lines.push('');
        lines.push('## План (todos)');
        for (const t of todos.slice(0, 30))
            lines.push(`- [${t.status || 'pending'}] ${String(t.content).trim()}`);
    }

    const dialogueLines = [];
    const maxItemChars = mode === 'rag' ? 4000 : 12000;
    for (const it of items) {
        if (!it || typeof it !== 'object')
            continue;
        if (it.type === 'user') {
            const text = clipText(it.content, maxItemChars);
            const atts = Array.isArray(it.attachments) && it.attachments.length
                ? ' [вложения: ' + it.attachments.map(a => a?.path || a?.name).filter(Boolean).join(', ') + ']'
                : '';
            if (text || atts)
                dialogueLines.push((mode === 'read' ? '### Пользователь' : 'Запрос:') + '\n' + (text || '') + atts);
        }
        else if (it.type === 'summary') {
            const text = clipText(it.content, maxItemChars);
            if (text)
                dialogueLines.push((mode === 'read' ? '### Сводка диалога' : 'Сводка:') + '\n' + text);
        }
        else if (it.type === 'assistant') {
            if (it.error) {
                const err = clipText(it.content, 1000);
                if (err)
                    dialogueLines.push((mode === 'read' ? '### Ошибка' : 'Ошибка:') + '\n' + err);
                continue;
            }
            const text = clipText(it.content, maxItemChars);
            const toolNote = mode === 'read' ? summarizeToolCalls(it.tools) : '';
            if (text || toolNote) {
                const head = mode === 'read' ? '### Ассистент' : 'Ответ:';
                const bodyParts = [];
                if (text) bodyParts.push(text);
                if (toolNote) bodyParts.push(`[Инструменты: ${toolNote}]`);
                dialogueLines.push(head + '\n' + bodyParts.join('\n'));
            }
        }
        else if (it.type === 'error') {
            const err = clipText(it.content, 1000);
            if (err)
                dialogueLines.push((mode === 'read' ? '### Ошибка' : 'Ошибка:') + '\n' + err);
        }
    }

    if (dialogueLines.length) {
        lines.push('');
        if (mode === 'read')
            lines.push('## Диалог');
        lines.push(dialogueLines.join('\n\n'));
    }

    const rawText = lines.join('\n').trim();
    const maxChars = Number(opts.maxChars) || (mode === 'rag' ? 200_000 : 0);
    const text = maxChars && rawText.length > maxChars ? rawText.slice(0, maxChars) : rawText;

    return {
        text,
        title,
        status,
        owner,
        role: body.role ? String(body.role) : '',
        created,
        updated,
        summary,
        results,
        source: typeof body.source === 'string' ? body.source : '',
        isEmpty,
    };
}
