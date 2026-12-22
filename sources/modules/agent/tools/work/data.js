/**
 * Данные WORK: search (RAG), write_table, create_class, schema, call, query.
 * Тела — из прежнего tools/work.js (байт-в-байт); общие вызовы — ./common.js.
 */
import { forceTaskContext, absPath, mustItem, callAs, formatSize, writeBinary, target, DANGER_METHODS, BLOCKED_METHODS, markUntrustedByPaths, inspectCallAction } from './common.js';
import { clip } from '../../util.js';
import { FS } from '../../../../server/index.js';
import * as GATEWAY from '../../../../server/access/gateway.js';

export const search = {
        name: 'search',
        readonly: true,
        description: 'Смысловой поиск (RAG) по документам, объектам данных, своей ленте и прошлым задачам (kind: "task") в рамках вертикали контекста задачи (место задачи, его дочерние элементы и общие данные выше по иерархии, без выхода в соседние организации и подразделения). Для точных строк и имён — find.',
        parameters: {
            type: 'object',
            properties: {
                query: { type: 'string', description: 'Что найти, своими словами' },
                path: { type: 'string', description: 'Точка, от которой искать (по умолчанию место задачи)' },
                k: { type: 'integer', description: 'Сколько фрагментов (по умолчанию 8, максимум 30)' },
                kinds: { type: 'string', description: 'Виды через запятую: file, object, log, class, task' },
                rings: { type: 'integer', description: 'Насколько широко расходиться по вертикали дерева (0 — только точка; по умолчанию 3)' },
            },
            required: ['query'],
        },
        async run(args, ctx) {
            const point = await mustItem(args.path, ctx);
            if (Array.isArray(point))
                throw new Error('search: укажи точку без ~ (класс или папку)');
            const res = await callAs(point, 'semantic_search', {
                prompt: args.query,
                k: Math.min(30, Number(args.k) || 8),
                kinds: args.kinds || undefined,
                rings: args.rings,
                includeCabinet: ctx?.scopePath ? false : undefined,
                contextPoint: ctx?.place?.path,
            }, ctx);
            const rows = res?.results || [];
            // R15 (8.38): RAG-кучки из чужих файлов (письмо/загрузка) — чужой текст в контексте
            await markUntrustedByPaths(rows.map(r => r?.path), ctx);
            if (!rows.length)
                return 'ничего не найдено' + (res?.pending ? ' (индексация ещё идёт: ' + res.pending + ' в очереди)' : '');
            const out = rows.map((r, i) => {
                const statusTag = r.kind === 'task' && r.status && r.status !== 'idle' ? 'статус ' + r.status : '';
                const where = [r.kind, statusTag, r.role && 'роль ' + r.role, r.point && r.point !== point.path && 'точка ' + r.point]
                    .filter(Boolean).join(', ');
                return (i + 1) + '. ' + r.path + (r.heading ? ' › ' + r.heading : '') + '  [' + where + ']\n'
                    + clip(r.text, 1200);
            });
            if (res.pending)
                out.push('(индексация ещё идёт: ' + res.pending + ' в очереди)');
            return out.join('\n\n');
        },
    };

export const writeTable = {
        name: 'write_table',
        risk: 'write',
        target: target('path'),
        description: 'Сохранить таблицу (отчёт) файлом WORK: .xlsx (листы) или .csv. rows — массив объектов (ключи — колонки) или массив массивов (первая строка — заголовки).',
        parameters: {
            type: 'object',
            properties: {
                path: { type: 'string', description: 'WORK-путь файла, например /BASE/Отчёты/продажи-2026-Q3.xlsx' },
                rows: { type: 'array', description: 'Строки таблицы (для одного листа)', items: {} },
                sheets: { type: 'object', description: 'Для xlsx с несколькими листами: {имяЛиста: rows}' },
            },
            required: ['path'],
        },
        async run(args, ctx) {
            const ext = String(args.path || '').split('.').pop().toLowerCase();
            if (!['xlsx', 'csv'].includes(ext))
                throw new Error('write_table: расширение .xlsx или .csv');
            const sheets = args.sheets && typeof args.sheets === 'object' ? args.sheets : { 'Лист1': args.rows };
            const { rowsToSpreadsheetBuffer } = await import('../../../office/index.js');
            const buf = rowsToSpreadsheetBuffer(sheets, ext, { shieldFormulas: true });
            const real = await writeBinary(args.path, buf, ctx);
            if (ctx.entry)
                ctx.entry.path = real;
            const req = absPath(args.path, ctx);
            return (real !== req ? 'сохранено ' + real + ' (запрошено ' + req + '; дальше используй фактический путь ' + real + ')' : 'сохранено ' + real)
                + ', ' + formatSize(buf.length);
        },
    };

export const createClass = {
        name: 'create_class',
        risk: 'write',
        target: args => absPath(String(args?.parent || '') + '/' + String(args?.id || ''), null),
        description: 'Создать дочерний класс внутри parent (тип должен входить в allowed_child_types родителя; передавай label и icon). Поля METADATA.FIELDS/STATIC с expression/when используют XPath-подобный язык sources/data/expr.js (@поле, STATIC/@свойство, for … return, if … then … else); ошибки выражений блокируют создание.',
        parameters: {
            type: 'object',
            properties: {
                parent: { type: 'string', description: 'WORK-путь родителя' },
                id: { type: 'string', description: 'Имя класса' },
                type: { type: 'string', description: 'Типизатор (из allowed_child_types родителя, начинается с $, например $handler…)' },
                label: { type: 'string', description: 'Название по-русски' },
                icon: { type: 'string', description: 'Иконка ODA (carbon:..., icons:...)' },
                class_js: { type: 'string', description: 'Содержимое class.js (для METADATA.FIELDS — типы схемы данных String/Text/Number/Money/Integer/Boolean/Date/DateTime/Select/Link/Struct/Table/File; для METADATA.STATIC — типы редактора, включая Password для паролей/токенов/secret-полей; expression/when — XPath-подобный язык sources/data/expr.js с @полем и STATIC/@свойством)' },
            },
            required: ['parent', 'id'],
        },
        async permission(args, ctx) {
            const p = absPath(String(args?.parent || '') + '/' + String(args?.id || ''), ctx);
            if (p === '/$server' || p.startsWith('/$server/'))
                return { verdict: 'ask', noAlways: true, reason: 'создание прикладного компонента в системном типизаторе ' + p };
            if (p === '/PLUGINS' || p.startsWith('/PLUGINS/') || p === '/MODULES' || p.startsWith('/MODULES/'))
                return { verdict: 'ask', reason: 'изменение общего плагина ' + p + ' повлияет на организации' };
            return null;
        },
        async run(args, ctx) {
            const parent = await mustItem(args.parent, ctx);
            if (!(parent instanceof FS.$class))
                throw new Error(absPath(args.parent, ctx) + ' — не класс: создать класс можно только внутри класса');
            const p = { id: args.id };
            if (args.type)
                p.type = args.type;
            if (args.label)
                p.label = args.label;
            if (args.icon)
                p.icon = args.icon;
            if (args.class_js)
                p.post = args.class_js;
            await callAs(parent, 'create', p, ctx);
            const path = parent.path + '/' + args.id;
            if (path.startsWith('/$server/') || path.startsWith('/PLUGINS/') || path.startsWith('/MODULES/')) {
                const { invalidateWorkCaches } = await import('../../../../host/watch.js');
                await invalidateWorkCaches(path);
            }
            if (ctx.entry)
                ctx.entry.path = path;
            return 'создан класс ' + path + (args.type ? ' (' + args.type + ')' : '');
        },
    };

export const schema = {
        name: 'schema',
        readonly: true,
        description: 'Методы элемента WORK (серверный API класса/файла) с описаниями и параметрами — чтобы затем вызвать через call.',
        parameters: {
            type: 'object',
            properties: {
                path: { type: 'string', description: 'WORK-путь' },
            },
            required: ['path'],
        },
        async run(args, ctx) {
            const item = await mustItem(args.path, ctx);
            if (Array.isArray(item))
                throw new Error('путь дал несколько элементов — уточни');
            await item.init;
            const s = await callAs(item, 'get_schema', {}, ctx);
            const lines = [item.path + ' — ' + s.className];
            for (const m of s.methods || []) {
                if (!m?.name || m.name[0] === '_')
                    continue;
                const rawParams = m.params && typeof m.params === 'object' && Object.keys(m.params).length
                    ? m.params
                    : (m.parameters?.properties && typeof m.parameters.properties === 'object' ? m.parameters.properties : null);
                const reqList = Array.isArray(m.parameters?.required) ? m.parameters.required : null;
                const params = rawParams
                    ? Object.entries(rawParams).map(([k, v]) => {
                        const req = reqList ? reqList.includes(k) : Boolean(v?.required);
                        return k + (req ? '' : '?') + ': ' + (v?.type || 'any');
                    }).join(', ')
                    : '';
                lines.push('- ' + m.name + '(' + params + ')' + (m.description ? ' — ' + String(m.description).split('\n')[0] : ''));
            }
            return lines.join('\n');
        },
    };

export const call = {
        name: 'call',
        risk: 'write',
        // опасные методы и операции администратора — действие наружу (taint.js)
        outbound: args => DANGER_METHODS.has(String(args?.method || '')) || GATEWAY.MEMBERS[String(args?.method || '')] === GATEWAY.LEVEL.BOSS,
        target: target('path'),
        description: 'Вызвать серверный метод элемента WORK (см. schema): path + method + args. Для чтения, записи и бизнес-операций классов, для которых нет отдельного инструмента.',
        parameters: {
            type: 'object',
            properties: {
                path: { type: 'string', description: 'WORK-путь элемента' },
                method: { type: 'string', description: 'Имя метода' },
                args: { type: 'object', description: 'Параметры метода (объект)' },
            },
            required: ['path', 'method'],
        },
        // F23 (final 8.16): имя метода пишет автор class.js — «get_…» ничего не гарантирует.
        // Без вопроса проходят только ОБЪЯВЛЕННЫЕ чтения: реестр ядра (GATEWAY.MEMBERS) или
        // явное ACCESS: {метод: 'read'} в class.js; геттер — чтение по своей природе.
        // Остальное решает decide (риск write: защищённая цель — вопрос; ask-режим — вопрос).
        async permission(args, ctx) {
            const m = String(args?.method || '');
            const info = await inspectCallAction(args, ctx);
            if (ctx?.session?.twinCall?.mode === 'ask') {
                if (!info.ok)
                    return { verdict: 'deny', reason: info.error || ('метод ' + m + ' недоступен') };
                if (info.member?.level === GATEWAY.LEVEL.READ)
                    return { verdict: 'allow' };
                return { verdict: 'deny', reason: 'метод ' + m + ' недоступен в режиме чтения ask_agent(mode: ask)' };
            }
            if (!info.ok)
                return { verdict: 'deny', reason: info.error || ('метод ' + m + ' недоступен агенту') };
            const level = info.member?.level ?? GATEWAY.MEMBERS[m];
            if (DANGER_METHODS.has(m))
                return { verdict: 'ask', noAlways: true, risk: 'danger', reason: 'метод ' + m + ' — опасная операция' };
            if (level === GATEWAY.LEVEL.BOSS)
                return { verdict: 'ask', noAlways: true, risk: 'danger', reason: 'метод ' + m + ' — операция администратора' };
            if (info.effect === 'probe' || info.effect === 'read')
                return { verdict: 'allow' };
            if (info.effect === 'outbound')
                return { verdict: 'ask', noAlways: true, risk: 'outbound', reason: 'внешний вызов: метод ' + m + ' — данные уйдут внешнему сервису' };
            if (info.effect === 'write')
                return null; // декларативная запись — дальше decide (в т. ч. защищённый путь и режим ask)
            if (level && level !== GATEWAY.LEVEL.READ)
                return null; // пишущий метод ядра — дальше decide
            if (level === GATEWAY.LEVEL.READ)
                return { verdict: 'allow' };
            return null;
        },
        async run(args, ctx) {
            const m = String(args.method || '');
            if (!m || m[0] === '_' || m[0] === '#' || BLOCKED_METHODS.has(m))
                throw new Error('метод ' + m + ' недоступен агенту');
            const item = await mustItem(args.path, ctx);
            if (Array.isArray(item))
                throw new Error('путь дал несколько элементов — уточни');
            await item.init;
            // те же правила, что для HTTP: только объявленные методы, уровень доступа до вызова
            const member = GATEWAY.resolveMember(item, m);
            if (!member || member.level === GATEWAY.LEVEL.PUBLIC)
                throw new Error('метод ' + m + ' недоступен агенту');
            if (ctx?.session?.twinCall?.mode === 'ask' && member.level !== GATEWAY.LEVEL.READ)
                throw new Error('метод ' + m + ' недоступен в режиме чтения ask_agent(mode: ask) — разрешены только READ-методы');
            const a = args.args && typeof args.args === 'object' ? args.args : {};
            forceTaskContext(m, a, ctx);
            // место задачи для MCP-клиентов ($module: roots/list): с сервера, не из аргументов модели
            if (m.startsWith('mcp_') && ctx?.place?.path)
                a.place = ctx.place.path;
            const res = await callAs(item, m, a, ctx, undefined, { gateway: true });
            if (res && typeof res === 'object' && typeof res.pipe === 'function')
                return '[поток данных — используй read]';
            if (res && typeof res === 'object' && res.path && res.constructor?.name?.startsWith?.('$'))
                return 'элемент ' + res.path;
            return res;
        },
    };

export const query = {
        name: 'query',
        readonly: true,
        description: 'Структурный запрос к объектам данных (.data, .eml, .ics, .task…) с правами пользователя: фильтр по полям, до 500 объектов. Для подсчётов, отчётов, выборок. Смысловой поиск — search.',
        parameters: {
            type: 'object',
            properties: {
                path: { type: 'string', description: 'Точка, от которой искать (по умолчанию место задачи)' },
                type: { type: 'string', description: 'Расширение типа объектов: data, eml, ics, task…' },
                where: { type: 'object', description: 'Условия по полям: {поле: значение} или {поле: {eq|ne|gt|gte|lt|lte|contains|in: …}}' },
                limit: { type: 'integer', description: 'Максимум объектов (по умолчанию 100, до 500)' },
                offset: { type: 'integer', description: 'Сколько объектов пропустить (постраничная выборка: offset = 0, 500, 1000…)' },
                rings: { type: 'integer', description: 'Насколько широко по дереву (0 — только точка; по умолчанию 3)' },
            },
        },
        async run(args, ctx) {
            const point = await mustItem(args.path, ctx);
            if (Array.isArray(point))
                throw new Error('query: укажи точку без ~');
            const limit = Math.min(500, Number(args.limit) || 100);
            const offset = Math.max(0, Number(args.offset) || 0);
            const rows = await callAs(point, 'query_objects', {
                type: args.type, where: args.where, rings: args.rings, limit, offset,
                includeCabinet: ctx?.scopePath ? false : undefined,
                contextPoint: ctx?.place?.path,
            }, ctx);
            if (!rows?.length)
                return offset
                    ? 'объектов с offset ' + offset + ' больше нет'
                    : 'объектов не найдено (индекс мог ещё не обработать данные — call rag_status)';
            const json = JSON.stringify(rows, null, 1);
            // объекты-письма (.eml) — чужой текст: <untrusted> + заражение хода (taint.js)
            if (ctx.entry && (/^\.?eml$/i.test(String(args.type || '')) || /\.eml"/i.test(json)))
                ctx.entry.untrusted = true;
            return json
                + (rows.length >= limit ? '\n(получено ' + rows.length + ' — возможно, есть ещё: повтори с offset ' + (offset + rows.length) + ')' : '');
        },
    };

export const describeClass = {
    name: 'describe_class',
    readonly: true,
    description: 'Схема учётного класса WORK ($catalog, $virtual, $struct, $operation, $account, $register) с учётом 3-осевого наследования (Types → Ancestor → Parent): поля (включая вложенные структуры $struct и табличные поля table:true), слоты аналитик счёта, правила проводок (POSTINGS), источник виртуального справочника и листья поддерева.',
    parameters: {
        type: 'object',
        properties: {
            path: { type: 'string', description: 'WORK-путь учётного класса текущей организации (например /PROJECTS/<Организация>/Accounting/OPERATIONS/Реализация/Покупателю или /PROJECTS/<Организация>/Accounting/REGISTER/62)' },
        },
        required: ['path'],
    },
    async run(args, ctx) {
        const item = await mustItem(args.path, ctx);
        if (Array.isArray(item))
            throw new Error('describe_class: укажи один класс без ~');
        await item.init;
        return callAs(item, 'db_schema', {}, ctx, undefined, { gateway: true });
    },
};

export const findObjects = {
    name: 'find_objects',
    readonly: true,
    description: 'Поиск объектов $catalog, $virtual или $operation по классу (включая потомков), search, where, периоду [from, to] и статусу.',
    parameters: {
        type: 'object',
        properties: {
            path: { type: 'string', description: 'WORK-путь справочника/операции' },
            search: { type: 'string', description: 'Поиск по названию и тексту' },
            where: { type: 'object', description: 'Фильтр по полям (включая вложенные)' },
            from: { type: 'string', description: 'От YYYY-MM-DD' },
            to: { type: 'string', description: 'По YYYY-MM-DD' },
            status: { type: 'string', description: 'active | draft | registered | cancelled | deleted' },
            at: { type: 'string', description: 'Дата состояния YYYY-MM-DD ($virtual)' },
            mode: { type: 'string', description: 'balance | turnover ($virtual)' },
            limit: { type: 'integer', description: 'Лимит (по умолчанию 50)' },
        },
        required: ['path'],
    },
    async run(args, ctx) {
        const item = await mustItem(args.path, ctx);
        if (Array.isArray(item))
            throw new Error('find_objects: укажи один класс без ~');
        await item.init;
        if (item.type === '$virtual') {
            return callAs(item, 'db_members', {
                at: args.at,
                mode: args.mode,
            }, ctx, undefined, { gateway: true });
        }
        const p = { limit: Math.min(500, Number(args.limit) || 50), order: '-time' };
        if (args.search)
            p.search = args.search;
        if (args.where && typeof args.where === 'object')
            p.where = JSON.stringify(args.where);
        if (args.from)
            p.from = args.from;
        if (args.to)
            p.to = args.to;
        if (args.status)
            p.status = args.status;
        return callAs(item, 'db_query', p, ctx, undefined, { gateway: true });
    },
};

export const registerOperation = {
    name: 'register_operation',
    risk: 'write',
    target: target('path'),
    description: 'Создать, предпросмотреть (preview:true), провести, исправить (через сторно) или отменить учётную операцию ($operation). Проведение создаёт явную двойную запись в классах счетов Дебета и Кредита и пишет факт в ленту событий (data.logs).',
    parameters: {
        type: 'object',
        properties: {
            path: { type: 'string', description: 'WORK-путь класса операции (лист $operation)' },
            action: { type: 'string', description: 'Действие: preview | register | draft | correct | cancel (по умолчанию register)' },
            id: { type: 'string', description: 'ID существующей операции (для register черновика, correct или cancel)' },
            time: { type: 'string', description: 'Дата операции YYYY-MM-DD' },
            body: { type: 'object', description: 'Поля шапки и табличных частей операции' },
            unit: { type: 'string', description: 'Подразделение (если доступно несколько)' },
            place: { type: 'string', description: 'Рабочее место (если доступно несколько)' },
        },
        required: ['path'],
    },
    async permission(args) {
        const act = String(args?.action || 'register');
        if (act === 'preview')
            return { verdict: 'allow' };
        return {
            verdict: 'ask',
            reason: `выполнить учётную операцию (${act}) в ${args?.path || ''}${args?.id ? ' #' + args.id : ''}`,
        };
    },
    async run(args, ctx) {
        const item = await mustItem(args.path, ctx);
        if (Array.isArray(item))
            throw new Error('register_operation: укажи один класс операции без ~');
        await item.init;
        const action = String(args.action || 'register').toLowerCase();
        const body = args.body && typeof args.body === 'object' ? args.body : {};
        if (action === 'preview') {
            return callAs(item, 'db_preview', {
                id: args.id,
                time: args.time,
                unit: args.unit,
                place: args.place,
                post: body,
            }, ctx, undefined, { gateway: true });
        }
        if (action === 'cancel') {
            if (!args.id)
                throw new Error('register_operation cancel: укажи id операции');
            return callAs(item, 'db_cancel', { id: args.id }, ctx, undefined, { gateway: true });
        }
        if (action === 'correct') {
            if (!args.id)
                throw new Error('register_operation correct: укажи id операции');
            return callAs(item, 'db_correct', {
                id: args.id,
                time: args.time,
                replace: true,
                post: body,
            }, ctx, undefined, { gateway: true });
        }
        if (action === 'draft') {
            return callAs(item, 'db_create', {
                time: args.time,
                unit: args.unit,
                place: args.place,
                post: body,
            }, ctx, undefined, { gateway: true });
        }
        // action === 'register': если передан id — проводим черновик, иначе создаём и проводим
        let op;
        if (args.id) {
            op = await callAs(item, 'db_register', { id: args.id, time: args.time }, ctx, undefined, { gateway: true });
        }
        else {
            op = await callAs(item, 'db_create', {
                time: args.time,
                unit: args.unit,
                place: args.place,
                post: body,
            }, ctx, undefined, { gateway: true });
            if (op?.status === 'draft')
                op = await callAs(item, 'db_register', { id: op.id, version: op.version, time: args.time }, ctx, undefined, { gateway: true });
        }
        return op;
    },
};

export const report = {
    name: 'report',
    readonly: true,
    description: 'Учётный отчёт по $register или $account: sheet (ОСВ/Анализ), turnovers (Обороты), card (проводки счёта), journal, entry.',
    parameters: {
        type: 'object',
        properties: {
            path: { type: 'string', description: 'WORK-путь $register или $account' },
            kind: { type: 'string', description: 'sheet | turnovers | card | journal | entry' },
            from: { type: 'string', description: 'От YYYY-MM-DD' },
            to: { type: 'string', description: 'По YYYY-MM-DD' },
            account: { type: 'string', description: 'Уточнение счёта' },
            by: { type: 'array', items: { type: 'string' }, description: 'Разворот по аналитикам/субаналитикам' },
            groupBy: { type: 'string', description: 'none | day | week | month | quarter | year | operation | account | all' },
            analytics: { type: 'object', description: 'Фильтр по аналитикам/субаналитикам' },
            subanalytics: { type: 'object', description: 'Двухэтапный фильтр по полям аналитики и OVERLAY' },
            entry: { type: 'integer', description: 'Номер проводки (для kind: "entry")' },
            effective: { type: 'boolean', description: 'Без сторно (для journal)' },
        },
        required: ['path'],
    },
    async run(args, ctx) {
        const item = await mustItem(args.path, ctx);
        if (Array.isArray(item))
            throw new Error('report: укажи один класс журнала или счёта без ~');
        await item.init;
        const kind = String(args.kind || 'sheet').toLowerCase();
        if (kind === 'entry')
            return callAs(item, 'db_entry', { entry: args.entry }, ctx, undefined, { gateway: true });
        const p = {};
        if (args.from)
            p.from = args.from;
        if (args.to)
            p.to = args.to;
        if (args.account)
            p.account = args.account;
        if (args.analytics)
            p.analytics = JSON.stringify(args.analytics);
        if (args.subanalytics)
            p.subanalytics = JSON.stringify(args.subanalytics);
        if (kind === 'turnovers') {
            if (args.groupBy)
                p.groupBy = args.groupBy;
            return callAs(item, 'db_turnovers', p, ctx, undefined, { gateway: true });
        }
        if (kind === 'card')
            return callAs(item, 'db_card', p, ctx, undefined, { gateway: true });
        if (kind === 'journal') {
            if (args.effective)
                p.effective = true;
            return callAs(item, 'db_journal', p, ctx, undefined, { gateway: true });
        }
        if (Array.isArray(args.by) && args.by.length)
            p.by = JSON.stringify(args.by);
        return callAs(item, 'db_sheet', p, ctx, undefined, { gateway: true });
    },
};

export const accountingTools = [describeClass, findObjects, registerOperation, report];
