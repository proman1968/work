/** Общие помощники ленты задачи (клиент). */
let workLinks;
try {
    workLinks = await import('/~/lib/work-links.js');
}
catch {
    workLinks = await import('../../../../../../../../lib/work-links.js');
}
export const {
    isWorkPath, workHref, parseWorkHref, pathOfWorkHref, cleanWorkFilePath, workPathLabel,
    linkifyWork, parseWorkLinkHref, enhanceWorkLinks, resolveWorkLabel, cachedWorkLabel,
} = workLinks;

export const TOOL_META = {
    ls: { label: 'Обзор', icon: 'carbon:folder' },
    read: { label: 'Чтение', icon: 'carbon:document' },
    find: { label: 'Поиск', icon: 'carbon:search' },
    write: { label: 'Запись', icon: 'carbon:document-add' },
    append: { label: 'Дополнение', icon: 'carbon:document-add' },
    edit: { label: 'Правка', icon: 'carbon:edit' },
    create_class: { label: 'Новый класс', icon: 'carbon:tree-view-alt' },
    update_class: { label: 'Схема класса', icon: 'carbon:settings-adjust' },
    inspect_class_tree: { label: 'Аудит структуры', icon: 'carbon:flow-modeler' },
    move_class: { label: 'Перенос класса', icon: 'carbon:move' },
    delete_class: { label: 'Удаление класса', icon: 'carbon:trash-can' },
    schema: { label: 'Методы', icon: 'carbon:api' },
    call: { label: 'Вызов', icon: 'carbon:function' },
    logs: { label: 'Журнал', icon: 'carbon:catalog' },
    history: { label: 'История', icon: 'carbon:recently-viewed' },
    restore: { label: 'Откат', icon: 'carbon:reset' },
    delete: { label: 'Удаление', icon: 'carbon:trash-can' },
    web_search: { label: 'Поиск в сети', icon: 'carbon:earth' },
    web_fetch: { label: 'Страница', icon: 'carbon:link' },
    todo_write: { label: 'План', icon: 'carbon:list-checked' },
    set_task_title: { label: 'Название задачи', icon: 'carbon:tag' },
    ask_user: { label: 'Вопрос', icon: 'carbon:help' },
    move_task: { label: 'Перенос задачи', icon: 'carbon:move' },
    task: { label: 'Субагент', icon: 'carbon:bot' },
    agent_start: { label: 'Продолжимый агент', icon: 'carbon:bot' },
    agent_status: { label: 'Статус агента', icon: 'carbon:task' },
    agent_message: { label: 'Сообщение агенту', icon: 'carbon:chat' },
    agent_stop: { label: 'Остановить агента', icon: 'carbon:stop-filled' },
    skill: { label: 'Навык', icon: 'carbon:skill-level' },
    save_skill: { label: 'Новый навык', icon: 'carbon:save' },
    generate_image: { label: 'Изображение', icon: 'carbon:image' },
    connections: { label: 'Подключения', icon: 'carbon:connect' },
    connect_service: { label: 'Подключение', icon: 'carbon:connect' },
    disconnect_service: { label: 'Отключение', icon: 'carbon:connect' },
    http_request: { label: 'Запрос API', icon: 'carbon:http' },
    computer_status: { label: 'Компьютер', icon: 'carbon:screen' },
    computer_network: { label: 'Интернет песочницы', icon: 'carbon:network' },
    computer_destroy: { label: 'Сброс песочницы', icon: 'carbon:trash-can' },
    computer_screenshot: { label: 'Скриншот', icon: 'carbon:image' },
    computer_action: { label: 'Действие на экране', icon: 'carbon:cursor-1' },
    computer_handoff: { label: 'Помощь человека', icon: 'carbon:help' },
    sandbox_exec: { label: 'Команда', icon: 'carbon:terminal' },
    sandbox_read: { label: 'Файл из песочницы', icon: 'carbon:document' },
    sandbox_write: { label: 'Файл в песочницу', icon: 'carbon:document-add' },
    sandbox_ls: { label: 'Папка песочницы', icon: 'carbon:folder' },
    sandbox_import: { label: 'В песочницу', icon: 'carbon:upload' },
    sandbox_export: { label: 'Из песочницы', icon: 'carbon:download' },
    search: { label: 'Смысловой поиск', icon: 'carbon:search-advanced' },
    query: { label: 'Выборка объектов', icon: 'carbon:data-table' },
    access: { label: 'Права', icon: 'carbon:user-access' },
    assign: { label: 'Назначение роли', icon: 'carbon:user-role' },
    escalate: { label: 'Запрос доступа', icon: 'carbon:request-quote' },
    send: { label: 'Сообщение в ленту', icon: 'carbon:send-alt' },
    write_table: { label: 'Таблица', icon: 'carbon:table' },
    read_table: { label: 'Чтение таблицы', icon: 'carbon:table' },
    import_objects: { label: 'Импорт объектов', icon: 'carbon:data-base' },
    render_doc: { label: 'Документ по шаблону', icon: 'carbon:document-export' },
    export_pdf: { label: 'PDF', icon: 'carbon:document-pdf' },
    memory: { label: 'Память', icon: 'carbon:notebook' },
    publish: { label: 'Результат в ленту', icon: 'carbon:share' },
    schedule: { label: 'Расписание', icon: 'carbon:alarm' },
    browser_open: { label: 'Открыть сайт', icon: 'carbon:application-web' },
    browser_snapshot: { label: 'Снимок страницы', icon: 'carbon:image' },
    browser_click: { label: 'Клик на странице', icon: 'carbon:cursor-1' },
    browser_type: { label: 'Ввод на странице', icon: 'carbon:text-creation' },
    browser_select: { label: 'Выбор на странице', icon: 'carbon:list-boxes' },
    browser_nav: { label: 'Навигация', icon: 'carbon:arrow-left' },
    browser_handoff: { label: 'Помощь в браузере', icon: 'carbon:help' },
    os_info: { label: 'Состояние сервера', icon: 'carbon:server' },
    os_processes: { label: 'Процессы', icon: 'carbon:task-tools' },
    os_services: { label: 'Службы', icon: 'carbon:settings' },
    os_service: { label: 'Управление службой', icon: 'carbon:settings' },
    os_kill: { label: 'Завершить процесс', icon: 'carbon:stop-outline' },
    os_ls: { label: 'Папка сервера', icon: 'carbon:folder' },
    os_stat: { label: 'Сведения о файле ОС', icon: 'carbon:document' },
    os_read: { label: 'Файл сервера', icon: 'carbon:document' },
    os_find: { label: 'Поиск на сервере', icon: 'carbon:search' },
    os_write: { label: 'Запись на сервере', icon: 'carbon:document-add' },
    os_edit: { label: 'Правка на сервере', icon: 'carbon:edit' },
    os_mkdir: { label: 'Папка на сервере', icon: 'carbon:folder-add' },
    os_copy: { label: 'Копирование на сервере', icon: 'carbon:copy' },
    os_move: { label: 'Перенос на сервере', icon: 'carbon:move' },
    os_delete: { label: 'Удаление на сервере', icon: 'carbon:trash-can' },
    os_import: { label: 'Файл сервера → WORK', icon: 'carbon:upload' },
    os_export: { label: 'Файл WORK → сервер', icon: 'carbon:download' },
    shell: { label: 'Команда сервера', icon: 'carbon:terminal' },
    install_package: { label: 'Установка пакета', icon: 'carbon:package' },
    net_info: { label: 'Сеть сервера', icon: 'carbon:network-3' },
    net_discover: { label: 'Поиск устройств', icon: 'carbon:search' },
    net_scan: { label: 'Сканирование сети', icon: 'carbon:radar' },
    net_probe: { label: 'Проверка устройства', icon: 'carbon:radar' },
    net_http: { label: 'Запрос к устройству', icon: 'carbon:http' },
    net_candidates: { label: 'Найденные устройства', icon: 'carbon:devices' },
    net_register: { label: 'Регистрация устройства', icon: 'carbon:add-alt' },
};

export function toolMeta(name) {
    const n = String(name || '');
    if (TOOL_META[n])
        return TOOL_META[n];
    if (n.startsWith('mcp_'))
        return { label: 'MCP · ' + n.slice(4).replace(/_/g, ' '), icon: 'carbon:plug' };
    if (n.startsWith('svc_'))
        return { label: n.slice(4).replace(/_/g, ' '), icon: 'carbon:cloud-service-management' };
    return { label: n, icon: 'carbon:api' };
}

const SECRET_KEY_RE = /(api[-_]?key|token|password|passwd|secret|authorization|cookie|credential|private[-_]?key)/i;

/** Рекурсивно замаскировать секретные параметры (для показа человеку и сырого JSON). */
export function maskSensitiveValue(value, depth = 0) {
    if (depth > 5 || value == null)
        return value;
    if (Array.isArray(value))
        return value.map(v => maskSensitiveValue(v, depth + 1));
    if (typeof value === 'object') {
        const out = {};
        for (const [k, v] of Object.entries(value)) {
            if (SECRET_KEY_RE.test(k)) {
                out[k] = v == null || v === '' ? v : '••••••';
            }
            else {
                out[k] = maskSensitiveValue(v, depth + 1);
            }
        }
        return out;
    }
    return value;
}

function maskTextSecrets(text) {
    return String(text ?? '')
        .replace(/\b(Bearer)\s+[A-Za-z0-9._~+/-]+=*/gi, '$1 ••••••')
        .replace(/\b(password|passwd|token|secret|api[-_]?key)\b(\s*[:=]\s*)([^\s,;]+)/gi, '$1$2••••••');
}

/** Короткая однострочная сводка значения для карточки подтверждения. */
export function briefValue(value, max = 240) {
    let text = '';
    if (value == null)
        text = '';
    else if (Array.isArray(value))
        text = value.map(v => briefValue(v, Math.max(40, max))).join(', ');
    else if (typeof value === 'object')
        text = JSON.stringify(value);
    else
        text = String(value);
    const s = text.replace(/\s+/g, ' ').trim();
    return s.length > max ? s.slice(0, max - 1) + '…' : s;
}

function callArgsSummary(a) {
    const args = a?.args && typeof a.args === 'object' ? a.args : {};
    const lines = [];
    let promptText = '';
    if (typeof args.prompt === 'string')
        promptText = args.prompt;
    else if (typeof args.message === 'string')
        promptText = args.message;
    else if (typeof args.text === 'string')
        promptText = args.text;
    else if (Array.isArray(args.messages)) {
        promptText = args.messages
            .map(m => typeof m === 'string' ? m : (m?.content ?? ''))
            .filter(Boolean)
            .join(' / ');
    }
    if (promptText)
        lines.push({ label: 'Текст запроса', value: briefValue(maskTextSecrets(promptText), 320) });
    const rest = {};
    for (const [k, v] of Object.entries(args)) {
        if (['prompt', 'message', 'messages', 'text', 'purpose'].includes(k))
            continue;
        rest[k] = v;
    }
    const masked = maskSensitiveValue(rest);
    const entries = Object.entries(masked || {}).filter(([, v]) => v !== undefined);
    if (entries.length) {
        lines.push({
            label: 'Параметры',
            value: briefValue(entries.map(([k, v]) => k + ': ' + briefValue(v, 120)).join('; '), 320),
        });
    }
    if (!lines.length)
        lines.push({ label: 'Параметры', value: 'без параметров' });
    return lines;
}

/**
 * Человеческое описание запроса подтверждения для карточки задачи:
 * действие, объект/путь, назначение (purpose), краткая сводка (было → станет / текст и параметры), риск,
 * техническая пометка и сырой JSON (через maskSensitiveValue).
 */
export function approvalDetailsOf(t) {
    const data = t || {};
    const a = data.args && typeof data.args === 'object' ? data.args : {};
    const name = String(data.name || '');
    const meta = toolMeta(name);
    const purpose = String(data.purpose || a.purpose || '').trim();
    const reason = String(data.reason || '').trim();
    let action = meta.label;
    let target = toolTarget(data);
    const summary = [];
    const hidden = Boolean(data.hideArgs);

    if (name === 'call') {
        const method = String(a.method || '').trim();
        action = method ? 'Вызов метода «' + method + '»' : 'Вызов метода';
        target = String(a.path || '');
        if (hidden)
            summary.push({ label: 'Параметры', value: 'скрыты политикой безопасности' });
        else
            summary.push(...callArgsSummary(a));
    }
    else if (name === 'update_class') {
        target = String(a.path || target || '');
        const parts = [];
        for (const key of ['label', 'icon', 'description', 'types', 'allowed_child_types', 'auto_register'])
            if (a[key] !== undefined)
                parts.push(key + ': ' + briefValue(maskSensitiveValue({ [key]: a[key] })[key], 80));
        if (a.values && typeof a.values === 'object') {
            for (const [k, v] of Object.entries(maskSensitiveValue(a.values)))
                parts.push(k + ' = ' + briefValue(v, 120));
        }
        if (Array.isArray(a.fields))
            parts.push('поля: ' + a.fields.length);
        if (Array.isArray(a.static))
            parts.push('свойства: ' + a.static.length);
        if (Array.isArray(a.overlay))
            parts.push('overlay: ' + a.overlay.length);
        if (Array.isArray(a.postings))
            parts.push('проводки: ' + a.postings.length);
        if (a.layout !== undefined)
            parts.push('раскладка формы');
        summary.push({ label: 'Будет изменено', value: parts.join('; ') || 'схема класса' });
    }
    else if (name === 'edit') {
        target = String(a.path || target || '');
        if (hidden)
            summary.push({ label: 'Изменения', value: 'скрыты политикой безопасности' });
        else {
            if (a.old_string !== undefined)
                summary.push({ label: 'Было', value: briefValue(maskTextSecrets(a.old_string), 260) });
            if (a.new_string !== undefined)
                summary.push({ label: 'Станет', value: briefValue(maskTextSecrets(a.new_string), 260) });
            if (!summary.length && data.diff?.text) {
                const lines = String(data.diff.text).split('\n');
                const before = lines.filter(l => l[0] === '-').slice(0, 2).map(l => l.slice(1)).join(' ');
                const after = lines.filter(l => l[0] === '+').slice(0, 2).map(l => l.slice(1)).join(' ');
                if (before)
                    summary.push({ label: 'Было', value: briefValue(maskTextSecrets(before), 260) });
                if (after)
                    summary.push({ label: 'Станет', value: briefValue(maskTextSecrets(after), 260) });
            }
            if (!summary.length)
                summary.push({ label: 'Изменение', value: 'точечная правка файла' });
        }
    }
    else if (name === 'write' || name === 'append' || name === 'save_file') {
        target = String(a.path || target || '');
        if (hidden)
            summary.push({ label: 'Содержимое', value: 'скрыто политикой безопасности' });
        else {
            const content = a.content ?? a.post ?? a.chunk ?? a.text;
            if (content !== undefined)
                summary.push({ label: name === 'append' ? 'Дописать' : 'Содержимое', value: briefValue(maskTextSecrets(content), 260) });
            else if (data.diff?.text)
                summary.push({ label: 'Изменения', value: briefValue(data.diff.text, 260) });
            else
                summary.push({ label: 'Действие', value: 'запись файла' });
        }
    }
    else if (name === 'delete' || name === 'restore') {
        target = String(a.path || a.snapshot || target || '');
    }
    else {
        if (hidden)
            summary.push({ label: 'Параметры', value: 'скрыты политикой безопасности' });
        else {
            const rest = {};
            for (const [k, v] of Object.entries(a)) {
                if (k === 'purpose' || k === 'path')
                    continue;
                rest[k] = v;
            }
            const masked = maskSensitiveValue(rest);
            const entries = Object.entries(masked || {}).filter(([, v]) => v !== undefined);
            if (name === 'shell' && typeof a.command === 'string') {
                summary.push({ label: 'Команда', value: briefValue(maskTextSecrets(a.command), 320) });
            }
            else if (entries.length) {
                summary.push({
                    label: 'Параметры',
                    value: briefValue(entries.map(([k, v]) => k + ': ' + briefValue(v, 120)).join('; '), 320),
                });
            }
        }
        if (name === 'shell')
            target = '';
    }

    const riskCode = String(data.risk || '').trim().toLowerCase();
    let risk = 'Действие с побочным эффектом';
    if (riskCode === 'system' || /^изменение системы/i.test(reason))
        risk = 'Изменение системного файла или настройки';
    else if (riskCode === 'outbound' || /наружу|внешн/i.test(reason))
        risk = 'Внешний вызов — данные уйдут внешнему сервису';
    else if (riskCode === 'danger' || name === 'delete' || name === 'restore')
        risk = 'Необратимое действие';
    else if (riskCode === 'write' || ['write', 'edit', 'append', 'update_class', 'create_class', 'save_file'].includes(name))
        risk = 'Изменение данных';

    return {
        action,
        target,
        purpose,
        summary,
        risk,
        techReason: reason,
        rawArgs: maskSensitiveValue(a),
    };
}

/** Главный операнд вызова для строки карточки. */
export function toolTarget(t) {
    const a = t?.args || {};
    if (t?.name === 'create_class')
        return String(a.parent || '').replace(/\/+$/, '') + '/' + (a.id || '');
    if (t?.name === 'call')
        return (a.path || '') + ' → ' + (a.method || '');
    if (t?.name === 'task')
        return (a.agent ? a.agent + ': ' : '') + (a.description || a.prompt || '');
    if (t?.name === 'http_request')
        return String(a.method || 'GET').toUpperCase() + ' ' + (a.connection ? a.connection + ': ' : '') + String(a.url || '');
    if (t?.name === 'connect_service')
        return (t.connect?.label || a.provider || '') + (a.scopes?.length ? ' · ' + a.scopes.join(', ') : '');
    if (t?.name === 'set_task_title')
        return String(a.title || '');
    if (t?.name === 'todo_write')
        return (a.todos || []).filter(x => x.status === 'completed').length + '/' + (a.todos || []).length;
    if (t?.name === 'sandbox_exec')
        return String(a.command || '').split('\n')[0].slice(0, 80);
    if (t?.name === 'computer_action') {
        const coords = a.action === 'drag'
            ? [a.x1, a.y1, a.x2, a.y2].map(v => v ?? '?').join(',')
            : (a.x ?? '') + ',' + (a.y ?? '');
        return (a.action || '') + (a.action === 'type' ? ' «' + String(a.text || '').slice(0, 40) + '»' : a.action === 'key' ? ' ' + (a.key || '') : ' ' + coords);
    }
    if (String(t?.name || '').startsWith('sandbox_') || String(t?.name || '').startsWith('computer_'))
        return String(a.path || a.command || a.action || a.name || '').split('\n')[0].slice(0, 80);
    return String(t?.path || a.path || a.query || a.url || a.snapshot || a.name || a.question || a.prompt || '');
}

export const STATUS_META = {
    pending: { icon: 'spinners:3-dots-bounce', label: 'в очереди' },
    running: { icon: 'spinners:3-dots-bounce', label: 'выполняется' },
    approval: { icon: 'carbon:locked', label: 'ждёт разрешения' },
    waiting: { icon: 'carbon:help', label: 'ждёт ответа' },
    approved: { icon: 'carbon:unlocked', label: 'разрешено' },
    ok: { icon: 'carbon:checkmark', label: '' },
    error: { icon: 'carbon:warning', label: 'ошибка' },
    denied: { icon: 'carbon:close', label: 'отклонено' },
    interrupted: { icon: 'carbon:pause', label: 'прервано' },
};

export function fmtDuration(ms) {
    const v = Number(ms) || 0;
    if (!v)
        return '';
    if (v < 1000)
        return v + 'мс';
    const s = Math.round(v / 1000);
    if (s < 60)
        return s + 'с';
    return Math.floor(s / 60) + 'м ' + String(s % 60).padStart(2, '0') + 'с';
}

export function fmtTimerClock(ms) {
    const totalSec = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
    const h = Math.floor(totalSec / 3600);
    const m = Math.floor((totalSec % 3600) / 60);
    const s = totalSec % 60;
    if (h > 0)
        return h + ':' + String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0');
    return String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0');
}

export function fmtWorkDuration(ms) {
    const v = Math.max(0, Number(ms) || 0);
    if (!v)
        return '';
    if (v < 1000)
        return Math.round(v) + 'мс';
    const totalSec = Math.round(v / 1000);
    if (totalSec < 60)
        return totalSec + 'с';
    const h = Math.floor(totalSec / 3600);
    const m = Math.floor((totalSec % 3600) / 60);
    const s = totalSec % 60;
    if (h > 0)
        return h + 'ч ' + String(m).padStart(2, '0') + 'м';
    return m + 'м ' + String(s).padStart(2, '0') + 'с';
}

export function fmtTime(ms) {
    const t = Number(ms) || 0;
    if (!t)
        return '';
    try {
        return new Date(t).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
    }
    catch {
        return '';
    }
}

export function fmtTokens(n) {
    const v = Number(n) || 0;
    if (v >= 10000)
        return Math.round(v / 1000) + 'k';
    if (v >= 1000)
        return (v / 1000).toFixed(1) + 'k';
    return String(v);
}

export function modelShort(m) {
    return String(m || '').split('/').pop() || '';
}

export async function copyText(text) {
    try {
        await navigator.clipboard.writeText(String(text ?? ''));
        return true;
    }
    catch {
        return false;
    }
}

/** Шелл задачи вверх по DOM (через границы shadow root). */
export function findShell(el) {
    let n = el;
    while (n) {
        if (n.__microchatShell)
            return n;
        n = n.parentNode || n.host || null;
    }
    return null;
}

// ── 9.11 (final): офлайн-очередь реплик (мобильность) ─────────────────────

const OFFLINE_KEY = 'WORK.offline-queue';
const OFFLINE_MAX = 50; // реплик в очереди (защита localStorage от переполнения)
const GEO_STORAGE_KEY = 'WORK.geo-fix';
const GEO_TTL_MS = 30 * 60 * 1000;

/**
 * Получить геопозицию и часовой пояс пользователя без задержки отправки (ждёт не дольше waitMs, кэширует на 30 минут).
 */
export async function resolveClientLocation(waitMs = 250) {
    const now = Date.now();
    let tz = '';
    try {
        tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
    }
    catch { /* ignore */ }

    const root = globalThis.top || globalThis;
    let cached = root.__workGeoFix || globalThis.__workGeoFix || null;
    if (!cached) {
        try {
            const raw = globalThis.localStorage?.getItem?.(GEO_STORAGE_KEY);
            if (raw)
                cached = JSON.parse(raw);
        }
        catch { /* ignore */ }
    }
    if (cached && cached.lat != null && cached.lon != null && now - (cached.at || 0) < GEO_TTL_MS) {
        return { lat: cached.lat, lon: cached.lon, ...(tz ? { tz } : {}) };
    }

    const navGeo = globalThis.navigator?.geolocation;
    if (navGeo && (!root.__workGeoDeniedAt || now - root.__workGeoDeniedAt >= GEO_TTL_MS)) {
        if (!root.__workGeoPromise) {
            root.__workGeoPromise = new Promise(resolve => {
                let done = false;
                const finish = (pos, denied = false) => {
                    if (done)
                        return;
                    done = true;
                    clearTimeout(timer);
                    root.__workGeoPromise = null;
                    if (pos) {
                        root.__workGeoFix = pos;
                        globalThis.__workGeoFix = pos;
                        try { globalThis.localStorage?.setItem?.(GEO_STORAGE_KEY, JSON.stringify(pos)); } catch { /* ignore */ }
                    }
                    if (denied)
                        root.__workGeoDeniedAt = Date.now();
                    resolve(pos);
                };
                const timer = setTimeout(() => finish(null), 5000);
                try {
                    navGeo.getCurrentPosition(
                        p => finish({ lat: p.coords.latitude, lon: p.coords.longitude, at: Date.now() }),
                        err => finish(null, err?.code === 1),
                        { enableHighAccuracy: false, maximumAge: 600000, timeout: 4000 }
                    );
                }
                catch {
                    finish(null);
                }
            });
        }
        if (waitMs > 0 && root.__workGeoPromise) {
            const got = await Promise.race([
                root.__workGeoPromise,
                new Promise(r => setTimeout(() => r(null), waitMs)),
            ]);
            if (got && got.lat != null && got.lon != null)
                return { lat: got.lat, lon: got.lon, ...(tz ? { tz } : {}) };
        }
    }
    const fresh = root.__workGeoFix || globalThis.__workGeoFix;
    if (fresh && fresh.lat != null && fresh.lon != null && Date.now() - (fresh.at || 0) < GEO_TTL_MS)
        return { lat: fresh.lat, lon: fresh.lon, ...(tz ? { tz } : {}) };
    return tz ? { tz } : null;
}

/** Прочитать очередь офлайн-реплик (чистая — покрыта тестами). */
export function offlineQueue() {
    try {
        const list = JSON.parse(globalThis.localStorage?.getItem?.(OFFLINE_KEY) || '[]');
        return Array.isArray(list) ? list : [];
    }
    catch {
        return [];
    }
}

/** Положить реплику в очередь: [{ task, body, time }] (связано с этой задачей). */
export function offlineQueuePush(task, body) {
    const list = offlineQueue();
    list.push({ task: String(task || ''), body: String(body || ''), time: Date.now() });
    while (list.length > OFFLINE_MAX)
        list.shift(); // старые сверх лимита — теряются, новые важнее
    globalThis.localStorage?.setItem?.(OFFLINE_KEY, JSON.stringify(list));
    return list.length;
}

/** Убрать из очереди по индексу (отправлено). */
export function offlineQueueDrop(idx) {
    const list = offlineQueue();
    if (idx >= 0 && idx < list.length) {
        list.splice(idx, 1);
        globalThis.localStorage?.setItem?.(OFFLINE_KEY, JSON.stringify(list));
    }
    return list;
}

/** Текст для показа: стрим обгоняет сохранённое — берём стрим. */
export function liveText(saved, streamed) {
    const a = String(saved || '');
    const b = String(streamed || '');
    return b.length > a.length ? b : a;
}

/** Расширение по пути. */
/** Карточка файла по пути (chat-item compact / вкладка «Файлы»). Обещание кэшируется: иначе плитка перезагружалась бы при каждой перерисовке. */
const FILE_ITEMS = new Map();
export function fileItemOf(path) {
    const p = String(path || '');
    if (!FILE_ITEMS.has(p))
        FILE_ITEMS.set(p, WORK.get_item(p.startsWith('/') ? p : '/' + p, 'info'));
    return FILE_ITEMS.get(p);
}

export function extOf(path) {
    const leaf = String(path || '').split('/').pop() || '';
    const m = leaf.match(/\.([a-z0-9]{1,8})$/i);
    return m && m.index > 0 ? m[1].toLowerCase() : '';
}

/** Имя вложения: ссылка остаётся на снимок, надпись — имя файла перед /history/. */
export function attachmentName(attachment) {
    const path = String(attachment?.path || (typeof attachment === 'string' ? attachment : ''));
    const snapshot = path.split('/').pop() || '';
    const supplied = String(attachment?.name || '');
    // В старых задачах name подставлялся из basename снимка (время.uid.ext).
    if (supplied && supplied !== snapshot)
        return supplied;
    const match = path.match(/\/\.([^/]+)\/history\/\d{4}-\d{2}-\d{2}\/[^/]+$/);
    return match ? match[1] : (supplied || snapshot);
}

/** URL файла WORK для браузера. */
export function fileUrl(path) {
    return String(path || '').split('/').map(s => encodeURIComponent(s)).join('/');
}

/** Результат вызова → markdown для раскрытия. */
export function resultMarkdown(t) {
    if (t?.status === 'error')
        return '```\n' + String(t.error || '') + '\n```';
    if (t?.status === 'denied')
        return (t.policyDenied || t.hookDenied ? '_Запрещено политикой_' : '_Отклонено_')
            + (t.answer ? ': ' + t.answer : '') + (t.error ? '\n\n' + t.error : '');
    const r = String(t?.result ?? '');
    if (!r)
        return '';
    if (['web_search', 'task', 'skill', 'web_fetch'].includes(t?.name))
        return r;
    return '```\n' + r.replace(/```/g, '``\u200b`') + '\n```';
}

let _clickAudioCtx = null;
/** Тихий короткий звуковой щелчок по завершении ответа или переходе в ожидание при открытом чате. */
export function playTaskCompletionClick() {
    try {
        if (globalThis.WORK?.userSettings?.chatSound === false)
            return false;
        const AC = globalThis.AudioContext || globalThis.webkitAudioContext;
        if (!AC)
            return false;
        const ctx = _clickAudioCtx ??= new AC();
        if (ctx.state === 'suspended')
            ctx.resume?.().catch(() => {});
        const now = ctx.currentTime;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(920, now);
        osc.frequency.exponentialRampToValueAtTime(420, now + 0.032);
        gain.gain.setValueAtTime(0.001, now);
        gain.gain.linearRampToValueAtTime(0.055, now + 0.004);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.038);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now);
        osc.stop(now + 0.042);
        return true;
    }
    catch {
        return false;
    }
}
