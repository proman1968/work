// @ts-check
/**
 * Dry-run предпросмотр внешних (outbound) действий для карточки подтверждения.
 *
 * Ничего не отправляет и не исполняет: детерминированно показывает человеку,
 * КУДА и ЧТО уйдёт, если он разрешит действие (назначение, адрес/получатель, метод,
 * сводка отправляемых данных — с маскировкой секретов). Канон: outbound подтверждается
 * каждый раз и «разрешить всегда» для него не предлагается — предпросмотр лишь снижает
 * усталость от подтверждений, не ослабляя контроль.
 */
const SECRET_KEY_RE = /(api[-_]?key|token|password|passwd|secret|authorization|cookie|credential|private[-_]?key)/i;

/** Маскировка секретных полей аргументов (локально, без зависимости от изменчивых хелперов). */
function maskSensitiveArgs(value, depth = 0) {
    if (depth > 5 || value == null || typeof value !== 'object')
        return value;
    if (Array.isArray(value))
        return value.slice(0, 50).map(v => maskSensitiveArgs(v, depth + 1));
    const out = {};
    for (const [k, v] of Object.entries(value).slice(0, 80)) {
        out[k] = SECRET_KEY_RE.test(String(k || '')) && v != null && v !== '' ? '***' : maskSensitiveArgs(v, depth + 1);
    }
    return out;
}

function clip(value, max = 280) {
    const s = String(value ?? '').replace(/\s+/g, ' ').trim();
    if (!s)
        return '';
    return s.length > max ? s.slice(0, max - 1) + '…' : s;
}

/** Маскировать похожие на секреты фрагменты в тексте (ссылки secret:, Bearer-токены, key=value). */
function maskTextSecrets(raw) {
    return String(raw ?? '')
        .replace(/secret:[A-Za-z0-9_#.\-]+/g, '***')
        .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{6,}/gi, '$1 ***')
        .replace(/((?:api[_-]?key|token|password|passwd|secret)\s*[:=]\s*)([^\s,;'"&]+)/gi, '$1***');
}

/** Безопасное представление URL: схема, хост, путь; query-параметры — только имена (значения скрыты). */
export function describeUrl(raw) {
    try {
        const u = new URL(String(raw || '').trim());
        if (u.protocol !== 'http:' && u.protocol !== 'https:')
            return { host: '', url: clip(raw, 200), queryKeys: [] };
        const queryNames = [...u.searchParams.keys()];
        return {
            host: u.hostname,
            url: u.origin + u.pathname,
            queryKeys: queryNames.slice(0, 10),
        };
    }
    catch {
        return { host: '', url: clip(raw, 200), queryKeys: [] };
    }
}

function valueText(v, max = 140) {
    if (v == null)
        return '';
    if (typeof v === 'string')
        return clip(v, max);
    try {
        return clip(JSON.stringify(v), max);
    }
    catch {
        return clip(String(v), max);
    }
}

/**
 * Предпросмотр внешнего действия для карточки подтверждения (dry-run, без побочных эффектов).
 * @param {{ name?: string, label?: string }} tool
 * @param {object} args аргументы вызова
 * @param {{ verdict?: string, risk?: string, outbound?: boolean } | null} [decision]
 * @param {{ scrub?: (text: string) => string }} [opts] scrub — штатная маскировка секретов пользователя
 * @returns {{ kind: 'outbound', title: string, destination: string, method: string, lines: {label: string, value: string}[], warning: string } | null}
 */
export function outboundPreview(tool, args, decision = null, opts = {}) {
    if (!tool || !args || typeof args !== 'object')
        return null;
    if (decision && decision.verdict === 'ask' && decision.outbound !== true && String(decision.risk || '') !== 'outbound')
        return null;
    const scrub = typeof opts?.scrub === 'function' ? opts.scrub : null;
    const clean = v => {
        let s = maskTextSecrets(v);
        if (scrub) {
            try { s = scrub(s); }
            catch { /* маскировка не должна ломать предпросмотр */ }
        }
        return s;
    };
    const name = String(tool.name || '');
    const a = maskSensitiveArgs(args) || {};
    const lines = [];
    const add = (label, value, max = 280) => {
        const text = clip(clean(value), max);
        if (label && text)
            lines.push({ label, value: text });
    };
    let destination = '';
    let method = '';

    if (name === 'call') {
        method = String(a.method || '').toUpperCase();
        destination = String(a.path || '');
        add('Вызов', (destination || '—') + (method ? ' → ' + method : ''));
        const callArgs = a.args && typeof a.args === 'object' ? a.args : (a.post && typeof a.post === 'object' ? a.post : a.params);
        if (callArgs !== undefined)
            add('Что уйдёт', valueText(callArgs, 320));
        if (a.url)
            add('Адрес', describeUrl(a.url).url || clip(a.url, 200));
    }
    else if (name === 'http_request' || name === 'web_fetch' || name === 'browser_open' || name === 'a2a_call') {
        const u = describeUrl(a.url || a.endpoint || '');
        method = String(a.method || (name === 'web_fetch' || name === 'browser_open' ? 'GET' : '')).toUpperCase();
        destination = u.url || String(a.url || a.endpoint || a.target || a.agent || '');
        add('Адрес', u.url || destination);
        if (method)
            add('Метод', method);
        if (u.queryKeys?.length)
            add('Параметры запроса', u.queryKeys.join(', '));
        if (a.headers && typeof a.headers === 'object') {
            const names = Object.keys(a.headers).slice(0, 12);
            if (names.length)
                add('Заголовки', names.join(', '));
        }
        if (a.body !== undefined)
            add('Тело запроса', valueText(a.body, 320));
        if (a.data !== undefined)
            add('Данные', valueText(a.data, 320));
        if (a.message !== undefined)
            add('Сообщение', valueText(a.message, 320));
        if (a.prompt !== undefined)
            add('Текст', valueText(a.prompt, 320));
    }
    else if (name === 'mail_send' || name === 'mail_draft') {
        destination = String(a.to || '');
        add('Кому', destination);
        add('Тема', valueText(a.subject, 160));
        if (a.body !== undefined)
            add('Текст письма', valueText(a.body, 320));
        if (a.inReplyTo)
            add('Ответ на', valueText(a.inReplyTo, 120));
    }
    else if (name === 'send') {
        destination = Array.isArray(a.to) ? a.to.join(', ') : String(a.to || '');
        add('Получатели', destination || 'лента точки (без адресатов)');
        add('Текст', valueText(a.message, 320));
        if (a.kind)
            add('Вид', String(a.kind));
        if (a.due)
            add('Срок', String(a.due));
        if (Array.isArray(a.includes) && a.includes.length)
            add('Вложения', a.includes.join(', '));
    }
    else if (name === 'agent_message') {
        destination = String(a.path || '');
        add('Кому', destination);
        add('Текст', valueText(a.prompt, 320));
    }
    else if (name === 'schedule') {
        destination = String(a.action || 'create');
        add('Действие', String(a.action || 'create'));
        add('Задание', valueText(a.prompt, 320));
        if (a.label)
            add('Название', valueText(a.label, 120));
    }
    else if (name === 'git_push') {
        add('Ветка', valueText(a.branch, 120));
        add('Удалённый репозиторий', valueText(a.remote, 120));
        destination = String(a.remote || '');
    }
    else {
        // Универсальный случай (MCP/svc-инструменты, плагины): маскированная сводка аргументов
        const entries = Object.entries(a).filter(([k, v]) => k !== 'purpose' && v !== undefined && v !== null);
        destination = String(a.url || a.to || a.path || a.target || '');
        if (String(a.url || '').length)
            add('Адрес', describeUrl(a.url).url || clip(a.url, 200));
        if (entries.length)
            add('Что уйдёт', entries.map(([k, v]) => k + ': ' + valueText(v, 100)).join('; '), 420);
    }

    if (!lines.length)
        return null;
    return {
        kind: 'outbound',
        title: 'Предпросмотр отправки (dry-run) — данные ещё не отправлены',
        destination: clip(clean(destination), 200),
        method: clip(clean(method), 40),
        lines: lines.slice(0, 8),
        warning: 'Действие наружу подтверждается каждый раз; «разрешить всегда» для него не предлагается.',
    };
}
