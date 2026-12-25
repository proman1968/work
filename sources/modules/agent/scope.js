// @ts-check
/**
 * Политика границ контекста агентов и маршрутизация переноса ИИ-задачи в корень WORK (`/`).
 *
 * Правила:
 * - Из корня WORK (`/`) всё разрешено «вниз» — перенос не требуется.
 * - Перенос задачи (`action: 'move'`) выполняется ТОЛЬКО в корень WORK (`/`) и ТОЛЬКО для действий
 *   супер-администратора сервера (фактический BOSS корня `/`, без заместителей):
 *   - серверные инструменты (ОС, сеть, терминал, разработка, перезапуск сервера, слой движка);
 *   - изменение ядра, канона (`docs/architecture.md`) и корневого типизатора.
 * - Просмотр и безопасные READ-вызовы (в т. ч. `call` методов с уровнем `GATEWAY.LEVEL.READ`)
 *   никогда не требуют переноса задачи.
 * - Личный кабинет (Консультант, `isUser: true`): конус не применяется — чтение и изменения
 *   в доступных пользователю узлах выполняются на месте по серверным правам и подтверждениям;
 *   перенос в `/` — только для супер-админских задач.
 * - Прикладная структура (проект / роль): вертикальный конус —
 *   - вниз по своей ветке и свой ЛК: чтение и запись по правам;
 *   - вверх (предки, общие ветки, метаданные): только чтение и READ-вызовы; запись вверх отклоняется без переноса;
 *   - вбок (соседние проекты и роли): отклоняется без переноса (в т. ч. чтение).
 */
import { isRootUser } from './system.js';
import { normalizeWorkPath } from './permissions.js';
import {
    absPath,
    checkContextCone,
    contextConeOf,
    isOwnCabinetPath,
    isPersonalCabinetPlace,
    isReadOnlyAction,
} from './tools/work/common.js';

export { isReadOnlyAction };

/** Инструменты, всегда привязанные к супер-админской зоне корня WORK (`/`). */
const ROOT_ONLY_TOOLS = new Set([
    'shell', 'restart_server', 'install_package', 'run_checks',
]);

const ROOT_ONLY_PREFIXES = ['os_', 'net_', 'git_', 'lsp_', 'dev_'];

/** Инструменты, которые сами отвечают за диалог/эскалацию/перенос — их не перехватываем. */
export const MOVE_EXEMPT_TOOLS = new Set([
    'move_task', 'ask_user', 'escalate', 'todo_write', 'set_task_title', 'skill',
    'memory', 'connections', 'connect_service', 'disconnect_service',
]);

const DESTRUCTIVE_OR_MOVE_TOOLS = new Set(['delete_class', 'move_class', 'delete']);

const SCHEMA_OR_FILE_WRITE_TOOLS = new Set([
    'create_class', 'update_class', 'move_class', 'delete_class',
    'write', 'edit', 'append', 'transform_file', 'delete', 'apply_patch', 'assign',
]);

/** Извлечь WORK-пути из текста apply_patch (`*** Add/Update/Delete/Move File: ...`). */
function patchTargetPaths(patchText) {
    const out = [];
    for (const line of String(patchText || '').replace(/\r\n/g, '\n').split('\n')) {
        const m = /^\*\*\* (?:Add|Update|Delete|Move)(?: File)?:[ \t]*(.+)$/.exec(line)
            || /^\*\*\* Move to:[ \t]*(.+)$/.exec(line);
        if (m?.[1])
            out.push(m[1].trim());
    }
    return out;
}

/** Нормализовать список сырых WORK-путей (убрать внешние URL/пути ОС, дубли и выйти за `..`). */
function normalizeToolPaths(raw, ctx = {}) {
    const out = [];
    const seen = new Set();
    for (const item of Array.isArray(raw) ? raw : [raw]) {
        if (!item || typeof item !== 'string')
            continue;
        // игнорируем внешние URL и абсолютные пути ОС с диском C:\...
        if (/^[a-z]+:\/\//i.test(item) || /^[a-z]:[\\/]/i.test(item))
            continue;
        const abs = absPath(item, ctx);
        const norm = normalizeWorkPath(abs);
        if (norm && !seen.has(norm)) {
            seen.add(norm);
            out.push(norm);
        }
    }
    return out;
}

/** Извлечь все WORK-пути, затрагиваемые вызовом инструмента (цели записи/основные пути). */
export function extractToolWorkPaths(tool, args = {}, ctx = {}) {
    if (typeof tool?.scopeWritePaths === 'function') {
        try {
            const raw = tool.scopeWritePaths(args, ctx);
            return normalizeToolPaths(raw, ctx);
        }
        catch { return []; }
    }
    const raw = [];
    if (typeof tool?.target === 'function') {
        try {
            const t = tool.target(args, ctx);
            if (Array.isArray(t))
                raw.push(...t);
            else if (t)
                raw.push(t);
        }
        catch { /* ignore */ }
    }
    for (const k of ['path', 'parent', 'new_parent', 'from', 'to', 'target', 'classPath', 'source', 'account', 'debit', 'credit']) {
        const v = args?.[k];
        if (typeof v === 'string' && v.trim())
            raw.push(v.trim());
    }
    if (Array.isArray(args?.paths)) {
        for (const v of args.paths)
            if (typeof v === 'string' && v.trim())
                raw.push(v.trim());
    }
    if (tool?.name === 'apply_patch' && typeof args?.patch === 'string')
        raw.push(...patchTargetPaths(args.patch));
    return normalizeToolPaths(raw, ctx);
}

/** Пути, которые инструмент только читает (например, исходные файлы transform_file, отдельно от output_path). */
export function extractToolReadPaths(tool, args = {}, ctx = {}) {
    if (typeof tool?.scopeReadPaths !== 'function')
        return [];
    try {
        return normalizeToolPaths(tool.scopeReadPaths(args, ctx), ctx);
    }
    catch { return []; }
}

/** Проверить, относится ли путь к ядру, канону или корневому типизатору WORK. */
export function isKernelOrTypifierPath(normPath) {
    const segs = String(normPath || '').split('/').filter(Boolean);
    if (!segs.length)
        return false;
    const first = segs[0].toLowerCase();
    // Корневая метапапка типизатора (начинается с '$' на верхнем уровне)
    if (first[0] === '$')
        return true;
    if (first === 'sources' || first === 'oda' || first === 'torus')
        return true;
    if (first === 'docs' && String(segs[1] || '').toLowerCase() === 'architecture.md')
        return true;
    return false;
}

/** Проверить, является ли инструмент системным (требует супер-админской зоны корня WORK `/`). */
export function isSystemScopedTool(tool, args = {}, ctx = {}) {
    const name = String(tool?.name || '');
    if (tool?.system)
        return true;
    // Инструменты с поддержкой арены sandbox (git_*, lsp_*, run_checks) в контейнере пользователя не требуют корня `/`
    const isSandboxArena = args?.where === 'sandbox';
    if (isSandboxArena && (name === 'run_checks' || name.startsWith('git_') || name.startsWith('lsp_')))
        return false;
    if (ROOT_ONLY_TOOLS.has(name))
        return true;
    if (ROOT_ONLY_PREFIXES.some(pre => name.startsWith(pre)))
        return true;
    if (name === 'plugin') {
        if (args?.action === 'list')
            return false;
        const scope = String(args?.scope || '').trim();
        if (!scope || scope === 'engine')
            return true;
        const normScope = normalizeWorkPath(absPath(scope, ctx));
        return Boolean(normScope && isKernelOrTypifierPath(normScope));
    }
    if (name === 'dev_write' || name === 'dev_edit' || name === 'apply_patch') {
        const paths = extractToolWorkPaths(tool, args, ctx);
        if (paths.some(p => isKernelOrTypifierPath(p)))
            return true;
    }
    return false;
}

/**
 * Является ли путь областью прикладных плагинов/классов ближайшего объемлющего проекта (включая вложенные подпроекты).
 * Используется для делегированных роли операций с данными плагинов и классов своего проекта.
 */
async function isOwnProjectPluginPath(normPath, ctx, cone) {
    const segs = String(normPath || '').split('/').filter(Boolean);
    const checkChild = async (prefixSegs) => {
        if (segs.length <= prefixSegs.length)
            return false;
        if (!prefixSegs.every((s, i) => segs[i] === s))
            return false;
        const firstChild = segs[prefixSegs.length];
        if (!firstChild || firstChild[0] === '$' || firstChild[0] === '#' || firstChild[0] === '.')
            return false;
        if (firstChild === 'PLUGINS' || firstChild === 'MODULES')
            return true;
        const childPath = '/' + segs.slice(0, prefixSegs.length + 1).join('/');
        const childItem = await globalThis.WORK?.get_item?.(childPath).catch(() => null);
        if (!childItem)
            return false;
        await childItem.init?.catch?.(() => {});
        const d = childItem.DATA;
        if (!d)
            return false;
        // Внутри проекта структуры ($role, $project) — не область плагинов/классов данных
        return !d.isStructure && !d.isRole && !d.isProject;
    };

    const place = ctx?.place;
    if (place && typeof place === 'object') {
        for (let cur = place.$parent || place.parent; cur && cur !== globalThis.WORK; cur = cur.$parent || cur.parent) {
            await cur.init?.catch?.(() => {});
            if (cur.DATA?.isProject === true || cur.DATA?.db === true) {
                const projSegs = String(cur.path || '').split('/').filter(Boolean);
                if (projSegs.length && await checkChild(projSegs))
                    return true;
            }
        }
    }
    if (!cone || cone.length < 2)
        return false;
    return checkChild(cone.slice(0, 2));
}

/**
 * Вернуть корневой узел WORK (`/`) — единственную допустимую цель переноса задачи.
 */
export async function resolveTargetPlace() {
    const root = globalThis.WORK || null;
    return { path: '/', node: root, label: root?.DATA?.label || 'WORK' };
}

/**
 * Классифицировать выход за границы текущего места задачи:
 * - `{ action: 'move', targetPath: '/', reason, needAdmin: true, needBoss: true }` —
 *   супер-админское действие (перенос в корень `/`);
 * - `{ action: 'deny', reason }` — нарушение границ конуса/контекста прикладной структуры (отказ без переноса);
 * - `null` — действие выполняется на месте (дальше действуют права сервера и permissions.js).
 *
 * @returns {Promise<{ action: 'move' | 'deny', targetPath?: string, reason: string, needAdmin?: boolean, needBoss?: boolean } | null>}
 */
export async function classifyOutOfScope(tool, args = {}, ctx = {}) {
    if (!tool || MOVE_EXEMPT_TOOLS.has(tool.name))
        return null;
    const placePath = normalizeWorkPath(ctx?.place?.path || ctx?.contextPath || '/') || '/';
    if (placePath === '/')
        return null;

    // 1. Супер-админские инструменты (ОС, сеть, терминал, разработка, перезапуск сервера, слой движка)
    if (isSystemScopedTool(tool, args, ctx)) {
        return {
            action: 'move',
            targetPath: '/',
            reason: `Действие «${tool.label || tool.name}» относится к системной зоне сервера (ОС, сеть, терминал или ядро WORK) и доступно только из корневого узла WORK.`,
            needAdmin: true,
            needBoss: true,
        };
    }

    const writePaths = extractToolWorkPaths(tool, args, ctx);
    const readPaths = extractToolReadPaths(tool, args, ctx).filter(p => !writePaths.includes(p));
    const paths = [...writePaths, ...readPaths];
    if (!paths.length)
        return null;

    // analyze_files читает файлы/папки, хотя пишет служебный кэш — для границ конуса это чтение.
    const readOnly = await isReadOnlyAction(tool, args, ctx) || tool?.scopeReadOnly === true;
    const isDryRunClassOp = (tool.name === 'delete_class' || tool.name === 'move_class') && args?.dry_run === true;

    // 2. Изменение ядра, канона или системного типизатора — перенос в `/` (просмотр разрешён на месте).
    // Читаемые входы (readPaths) не считаются изменением системы, даже если лежат в /$server, /sources, /oda.
    if (!readOnly && !isDryRunClassOp) {
        for (const p of writePaths) {
            if (isKernelOrTypifierPath(p)) {
                return {
                    action: 'move',
                    targetPath: '/',
                    reason: `Изменение ядра, канона или системного типизатора «${p}» требует прав супер-администратора и выполняется из корневого узла WORK.`,
                    needAdmin: true,
                    needBoss: true,
                };
            }
        }
    }

    // 3. Личный кабинет пользователя (Консультант): конус не применяется —
    //    чтение и изменения в доступных пользователю узлах выполняются на месте по серверным правам.
    if (isPersonalCabinetPlace(ctx))
        return null;

    // 4. Прикладная структура (проект / роль): строгий вертикальный конус и запись только вниз
    const placeCone = contextConeOf(ctx);
    const writeSet = new Set(writePaths);

    for (const p of paths) {
        if (isOwnCabinetPath(p, ctx?.session))
            continue;
        if (isKernelOrTypifierPath(p))
            continue;

        // 4а. Проверка конуса («влево-вправо» в соседний проект или соседнюю роль) — запрещено без переноса
        const coneRes = checkContextCone(p, ctx);
        if (!coneRes.ok) {
            return {
                action: 'deny',
                reason: `${coneRes.reason} Перенос задачи в другие проекты и роли не выполняется — используйте ask_agent или откройте чат нужного узла.`,
            };
        }

        // 4б. Безопасное чтение вверх (общие ветки, метаданные, предки) — свободно на месте;
        //     читаемые входы инструмента записи (например исходник transform_file) тоже не подчиняются правилам записи.
        if (readOnly || isDryRunClassOp || !writeSet.has(p))
            continue;

        // 4в. Удаление или перенос самого текущего узла либо узла за пределами своего поддерева
        if (DESTRUCTIVE_OR_MOVE_TOOLS.has(tool.name) && (p === placePath || !p.startsWith(placePath + '/'))) {
            return {
                action: 'deny',
                reason: p === placePath
                    ? `Удаление или перенос самого текущего узла «${p}» невозможны изнутри него — выполните действие из родительского узла, Консультанта или корневого узла WORK.`
                    : `Удаление или перенос узла «${p}» за пределами текущего контекста («${placePath}») запрещены из этого чата — выполните действие из родительского узла, Консультанта или корневого узла WORK.`,
            };
        }

        // 4г. Запись/создание/правка выше или вне текущего узла (кроме делегированных данных плагинов своего проекта)
        if (p !== placePath && !p.startsWith(placePath + '/')) {
            const isDelegatedProjectPluginData = Boolean(
                placeCone && placeCone.length > 2
                && !SCHEMA_OR_FILE_WRITE_TOOLS.has(tool.name)
                && await isOwnProjectPluginPath(p, ctx, placeCone)
            );
            if (isDelegatedProjectPluginData)
                continue;
            return {
                action: 'deny',
                reason: `Изменение узла «${p}» выше границ текущего контекста («${placePath}») запрещено из этого чата — выполните действие из родительского узла, Консультанта или корневого узла WORK.`,
            };
        }
    }

    return null;
}

/**
 * Проверить права пользователя на перенос задачи в корень WORK (`/`).
 * По канону п. 4.1 доступно только фактическому `USER` корня `/` (без временных заместителей).
 * @returns {Promise<{ allowed: boolean, targetRole: string|null, reason?: string }>}
 */
export async function checkTargetMoveAccess(targetNode, session) {
    if (!targetNode)
        return { allowed: false, targetRole: null, reason: 'Корневой узел WORK не найден.' };

    const ok = await isRootUser(session).catch(() => false);
    if (ok)
        return { allowed: true, targetRole: 'BOSS' };

    return {
        allowed: false,
        targetRole: null,
        reason: 'Действие относится к системной зоне сервера WORK и требует прав фактического владельца (USER) корня WORK.',
    };
}

/**
 * Полная проверка для перехватчика loop.js:
 * нужно ли перенести задачу в `/` (супер-админская зона) или отклонить выход за границы контекста.
 */
export async function checkOutOfScopeForMove(tool, args = {}, ctx = {}) {
    const scope = await classifyOutOfScope(tool, args, ctx);
    if (!scope)
        return null;
    if (scope.action === 'deny') {
        return {
            action: 'deny',
            reason: scope.reason,
            allowed: false,
            denyReason: scope.reason,
        };
    }
    const resolved = await resolveTargetPlace();
    const placeNorm = normalizeWorkPath(ctx?.place?.path || ctx?.contextPath || '/') || '/';
    if (resolved.path === placeNorm)
        return null;
    const access = await checkTargetMoveAccess(resolved.node, ctx?.session);
    return {
        ...scope,
        action: 'move',
        targetPath: resolved.path,
        targetNode: resolved.node,
        targetLabel: resolved.label,
        allowed: access.allowed,
        targetRole: access.targetRole,
        denyReason: access.reason || '',
    };
}
