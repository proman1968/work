// @ts-check
/**
 * Группировка инструментов агента для отложенной подгрузки (Tool Discovery).
 * Стартовый запрос к модели получает только компактное ядро (~21 инструмент) и
 * мета-инструмент tools_enable — остальные группы подключаются по требованию
 * (через tools_enable или автоматически по контексту места / текста сообщения).
 */

export const TOOL_GROUP_NAMES = Object.freeze([
    'accounting',
    'classes',
    'work_extra',
    'dev',
    'docs',
    'calendar_mail',
    'twin',
    'agents',
    'connect',
    'computer',
    'browser',
    'desktop',
    'chrome',
    'os',
    'services',
]);

const GROUP_DESCRIPTIONS = {
    accounting: 'бухгалтерия и данные организации (describe_class, find_objects, register_operation, report)',
    classes: 'создание/изменение классов и таблиц (create_class, update_class, inspect_class_tree, move_class, delete_class, write_table)',
    work_extra: 'история/откат/назначения WORK (append, history, restore, send, assign, escalate)',
    dev: 'разработка кода, поиск grep/glob, git, патчи, тесты и ветки (grep, glob, apply_patch, run_checks, git_*, lsp_*, branch)',
    docs: 'таблицы/офисные документы/PDF/презентации (read_table, import_objects, render_doc, export_pdf, export_presentation, create_office_file)',
    calendar_mail: 'календарь и почта (calendar_*, mail_*)',
    twin: 'цифровой двойник и правила (twin_*)',
    agents: 'расписание, фоновые агенты, публикация, навыки, изображения (agent_start/status/message/stop, schedule, plugin, save_skill, install_skill, generate_image, publish, panel, budget)',
    connect: 'внешние API-подключения и A2A (connections, connect_service, http_request, disconnect_service, a2a_call)',
    computer: 'Docker-песочница и экран компьютера (sandbox_*, computer_*)',
    browser: 'браузер Chromium в песочнице (browser_*)',
    desktop: 'управление реальным ПК пользователя (desktop_*)',
    chrome: 'настоящий Chrome пользователя через расширение (chrome_*)',
    os: 'ОС сервера и локальная сеть для BOSS (os_*, net_*, shell, install_package, restart_server)',
    services: 'внешние MCP-серверы и сервисы (mcp_*, svc_*)',
};

const EXACT_GROUP = new Map([
    // accounting
    ['describe_class', 'accounting'],
    ['find_objects', 'accounting'],
    ['register_operation', 'accounting'],
    ['report', 'accounting'],
    // classes
    ['create_class', 'classes'],
    ['update_class', 'classes'],
    ['inspect_class_tree', 'classes'],
    ['move_class', 'classes'],
    ['delete_class', 'classes'],
    ['write_table', 'classes'],
    // work_extra
    ['append', 'work_extra'],
    ['history', 'work_extra'],
    ['restore', 'work_extra'],
    ['send', 'work_extra'],
    ['assign', 'work_extra'],
    ['escalate', 'work_extra'],
    // dev
    ['grep', 'dev'],
    ['glob', 'dev'],
    ['apply_patch', 'dev'],
    ['run_checks', 'dev'],
    ['branch', 'dev'],
    // docs
    ['read_table', 'docs'],
    ['import_objects', 'docs'],
    ['render_doc', 'docs'],
    ['export_pdf', 'docs'],
    ['export_presentation', 'docs'],
    ['create_office_file', 'docs'],
    // agents & meta extra
    ['agent_start', 'agents'],
    ['agent_status', 'agents'],
    ['agent_message', 'agents'],
    ['agent_stop', 'agents'],
    ['publish', 'agents'],
    ['save_skill', 'agents'],
    ['install_skill', 'agents'],
    ['generate_image', 'agents'],
    ['panel', 'agents'],
    ['budget', 'agents'],
    ['schedule', 'agents'],
    ['plugin', 'agents'],
    // connect
    ['connections', 'connect'],
    ['connect_service', 'connect'],
    ['http_request', 'connect'],
    ['disconnect_service', 'connect'],
    ['a2a_call', 'connect'],
    // os
    ['shell', 'os'],
    ['install_package', 'os'],
    ['restart_server', 'os'],
]);

/**
 * Определить группу отложенного инструмента (null = стартовое ядро, доступно всегда).
 * @param {string} name
 * @returns {string | null}
 */
export function toolGroupOf(name) {
    const n = String(name || '');
    if (!n || n === 'tools_enable')
        return null;
    const exact = EXACT_GROUP.get(n);
    if (exact)
        return exact;
    if (n.startsWith('git_') || n.startsWith('lsp_') || n.startsWith('dev_'))
        return 'dev';
    if (n.startsWith('calendar_') || n.startsWith('mail_'))
        return 'calendar_mail';
    if (n.startsWith('twin_'))
        return 'twin';
    if (n.startsWith('sandbox_') || n.startsWith('computer_'))
        return 'computer';
    if (n.startsWith('browser_'))
        return 'browser';
    if (n.startsWith('desktop_'))
        return 'desktop';
    if (n.startsWith('chrome_'))
        return 'chrome';
    if (n.startsWith('os_') || n.startsWith('net_'))
        return 'os';
    if (n.startsWith('mcp_') || n.startsWith('svc_'))
        return 'services';
    return null;
}

/**
 * Подобрать стартовые группы по контексту узла (place / contextPath) и текстам пользователя.
 * Работает детерминированно; используется на старте задачи и при продолжении.
 */
export function inferInitialGroups({ place, items } = {}) {
    const groups = new Set();
    if (place?.DATA?.objects || place?.isRegistry)
        groups.add('accounting');

    const userText = (Array.isArray(items) ? items : [])
        .filter(i => i?.type === 'user' && i.content)
        .map(i => String(i.content))
        .join('\n')
        .toLowerCase();
    if (userText) {
        if (/(?<![а-яёa-z0-9_])(?:git|grep|glob|патч|исходник|репозитор|коммит|тест[ыа]?|линтер|sources\/)(?![а-яёa-z0-9_])/i.test(userText))
            groups.add('dev');
        if (/(?<![а-яёa-z0-9_])(?:почт|письм|писем|email|e-mail|календар|встреч|событи[еяй])(?![а-яёa-z0-9_])/i.test(userText))
            groups.add('calendar_mail');
        if (/(?<![а-яёa-z0-9_])(?:экран|скриншот|песочниц|docker|докер|компьютер)(?![а-яёa-z0-9_])/i.test(userText))
            groups.add('computer');
        if (/(?<![а-яёa-z0-9_])(?:браузер|chromium|chrome|хром|открой\s+сайт|на\s+сайте|веб-?страниц)(?![а-яёa-z0-9_])/i.test(userText)) {
            groups.add('browser');
            groups.add('chrome');
        }
        if (/(?<![а-яёa-z0-9_])(?:excel|xlsx|docx|word|pdf|презентац|pptx|таблиц[уы]\s+импорт|отч[её]т\s+pdf)(?![а-яёa-z0-9_])/i.test(userText))
            groups.add('docs');
        if (/(?<![а-яёa-z0-9_])(?:класс[аы]?|реквизит|проводк|справочник|каталог|регистр|операци[юия])(?![а-яёa-z0-9_])/i.test(userText)) {
            groups.add('classes');
            groups.add('accounting');
        }
        if (/(?<![а-яёa-z0-9_])(?:mcp|1с|сервис|подключен|интеграц|http_request|api)(?![а-яёa-z0-9_])/i.test(userText)) {
            groups.add('services');
            groups.add('connect');
        }
        if (/(?<![а-яёa-z0-9_])(?:процесс|порт|сервер|nginx|caddy|systemd|ip|подсет|принтер|сканер|shell|терминал)(?![а-яёa-z0-9_])/i.test(userText))
            groups.add('os');
        if (/(?<![а-яёa-z0-9_])(?:расписани|будильник|напомни|каждый\s+день|cron|фонов(?:ый|ую)\s+агент|плагин|навык|картинк|сгенерируй\s+изображ)(?![а-яёa-z0-9_])/i.test(userText))
            groups.add('agents');
    }
    return groups;
}

/**
 * Собрать все группы, активированные к текущему ходу (начальные + вызовы tools_enable + уже использованные инструменты).
 */
export function collectActiveGroups(items, initialGroups = null) {
    const active = new Set(initialGroups || []);
    for (const item of Array.isArray(items) ? items : []) {
        if (item?.type !== 'assistant' || !Array.isArray(item.tools))
            continue;
        for (const t of item.tools) {
            if (!t?.name)
                continue;
            const g = toolGroupOf(t.name);
            if (g)
                active.add(g);
            if (t.name === 'tools_enable' && t.status !== 'denied' && t.status !== 'error') {
                const req = Array.isArray(t.args?.groups) ? t.args.groups : (t.args?.group ? [t.args.group] : []);
                for (const name of req) {
                    const clean = String(name || '').trim();
                    if (clean)
                        active.add(clean);
                }
            }
        }
    }
    return active;
}

/**
 * Отфильтровать массив инструментов по активным группам.
 */
export function filterLazyTools(tools, activeGroups) {
    const groups = activeGroups instanceof Set ? activeGroups : new Set(activeGroups || []);
    return (tools || []).filter(t => {
        const g = toolGroupOf(t?.name);
        return !g || groups.has(g);
    });
}

/**
 * Создать мета-инструмент tools_enable для ленивого подключения специализированных групп.
 * @param {() => Array<{ name: string }>} [getAllTools]
 */
export function createToolsEnableTool(getAllTools) {
    const groupHelp = TOOL_GROUP_NAMES.map(g => `${g}: ${GROUP_DESCRIPTIONS[g]}`).join('; ');
    return {
        name: 'tools_enable',
        readonly: true,
        planSafe: true,
        description: 'Подключить дополнительные группы инструментов для текущей задачи (на старте загружено только базовое ядро). Вызови перед использованием инструментов нужных групп: ' + groupHelp,
        parameters: {
            type: 'object',
            properties: {
                groups: {
                    type: 'array',
                    items: { type: 'string', enum: [...TOOL_GROUP_NAMES] },
                    description: 'Список имён групп для подключения',
                },
            },
            required: ['groups'],
        },
        async run(args) {
            const requested = Array.isArray(args?.groups)
                ? args.groups.map(s => String(s || '').trim()).filter(Boolean)
                : (args?.group ? [String(args.group).trim()] : []);
            if (!requested.length)
                return { error: 'Укажи хотя бы одну группу в groups' };
            const all = typeof getAllTools === 'function' ? (getAllTools() || []) : [];
            const enabled = [];
            const unavailable = [];
            const unknown = [];
            for (const g of requested) {
                if (!GROUP_DESCRIPTIONS[g]) {
                    unknown.push(g);
                    continue;
                }
                const matched = all.filter(t => toolGroupOf(t?.name) === g).map(t => t.name);
                if (matched.length)
                    enabled.push({ group: g, tools: matched });
                else
                    unavailable.push(g);
            }
            return {
                enabled,
                ...(unavailable.length ? { unavailable, note: 'Недоступны в текущей роли или среде' } : {}),
                ...(unknown.length ? { unknown } : {}),
            };
        },
    };
}
