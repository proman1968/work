// @ts-check
/**
 * Политика границ контекста и маршрутизация переноса ИИ-задачи в надлежащий узел.
 *
 * Правила:
 * - Из корня WORK (`/`) всё разрешено «вниз» — перенос не требуется.
 * - Из дочернего узла (`place !== '/'`):
 *   - Системные инструменты (os_*, net_*, shell, dev_git_*, dev_check_*, dev_lsp_*, restart_server,
 *     работа с /sources, /oda, /$server) и глобальные правки (/MODULES, /USERS, /MODELS, /SERVICES, /NODES)
 *     требуют переноса в корень WORK (`/`) (или конкретный узел `/NODES/<name>`).
 *   - Обращение «влево-вправо» (соседнее подразделение / другая организация) требует переноса
 *     в целевой узел (или в общий `$base` при нескольких подразделениях одной организации, либо в `/`
 *     при разных организациях).
 *   - Чтение «вверх» (учётные модули своей организации и общие данные WORK) остаётся на месте.
 *   - Перед предложением переноса проверяются реальные права пользователя в целевом узле.
 */
import { isAdmin } from './system.js';
import { normalizeWorkPath } from './permissions.js';
import { absPath, checkContextCone, contextConeOf } from './tools/work/common.js';
import { FS } from '../../server/index.js';

/** Инструменты, всегда привязанные к корневому WORK (`/`). */
const ROOT_ONLY_TOOLS = new Set([
    'shell', 'restart_server', 'agent_panel', 'plugin',
    'run_checks',
]);

const ROOT_ONLY_PREFIXES = ['os_', 'net_', 'git_', 'lsp_', 'dev_'];

/** Инструменты, которые сами отвечают за диалог/эскалацию/перенос — их не перехватываем. */
export const MOVE_EXEMPT_TOOLS = new Set([
    'move_task', 'ask_user', 'escalate', 'todo_write', 'set_task_title', 'skill',
    'memory', 'connections', 'connect_service', 'disconnect_service',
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

/** Извлечь все WORK-пути, затрагиваемые вызовом инструмента. */
export function extractToolWorkPaths(tool, args = {}, ctx = {}) {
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
    if (tool?.name === 'apply_patch' && typeof args?.patch === 'string')
        raw.push(...patchTargetPaths(args.patch));

    const out = [];
    const seen = new Set();
    for (const item of raw) {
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

/** Проверить, является ли инструмент системным (требует корня WORK `/`). */
export function isSystemScopedTool(tool, args = {}, ctx = {}) {
    const name = String(tool?.name || '');
    if (tool?.system)
        return true;
    if (ROOT_ONLY_TOOLS.has(name))
        return true;
    if (ROOT_ONLY_PREFIXES.some(pre => name.startsWith(pre)))
        return true;
    if (name === 'dev_write' || name === 'dev_edit' || name === 'apply_patch') {
        const paths = extractToolWorkPaths(tool, args, ctx);
        if (paths.some(p => isKernelOrTypifierPath(p)))
            return true;
    }
    return false;
}

export function isKernelOrTypifierPath(normPath) {
    const low = String(normPath || '').toLowerCase();
    return low === '/$server' || low.startsWith('/$server/')
        || low === '/sources' || low.startsWith('/sources/')
        || low === '/oda' || low.startsWith('/oda/')
        || low === '/torus' || low.startsWith('/torus/');
}

export function isGlobalSystemBranch(normPath) {
    const low = String(normPath || '').toLowerCase();
    return low === '/plugins' || low.startsWith('/plugins/')
        || low === '/modules' || low.startsWith('/modules/')
        || low === '/users' || low.startsWith('/users/')
        || low === '/models' || low.startsWith('/models/')
        || low === '/services' || low.startsWith('/services/')
        || low === '/nodes' || low.startsWith('/nodes/');
}

/** Вычислить ближайший осмысленный целевой узел дерева по WORK-пути. */
export async function resolveTargetPlace(targetPath) {
    const norm = normalizeWorkPath(targetPath) || '/';
    if (norm === '/') {
        const root = globalThis.WORK || null;
        return { path: '/', node: root, label: root?.DATA?.label || 'WORK' };
    }
    const segs = norm.split('/').filter(Boolean);
    const STRUCT_TYPES = new Set(['$server', '$base', '$project', '$structure', '$node']);

    for (let len = segs.length; len >= 1; len--) {
        const candidate = '/' + segs.slice(0, len).join('/');
        // не проваливаемся в метапапки $*/~
        const last = segs[len - 1];
        if (!last || last[0] === '$' || last === '~' || last[0] === '#')
            continue;
        try {
            let item = await globalThis.WORK?.get_item?.(candidate);
            if (Array.isArray(item))
                item = item[item.length - 1] || null;
            if (item && (item instanceof FS.$class || item.type)) {
                await item.init?.catch?.(() => {});
                if (STRUCT_TYPES.has(item.type) || item.DATA?.isStructure === true) {
                    return {
                        path: item.path || candidate,
                        node: item,
                        label: item.DATA?.label || item.label || item.id || candidate,
                    };
                }
            }
        }
        catch { /* try parent */ }
    }
    const root = globalThis.WORK || null;
    return { path: '/', node: root, label: root?.DATA?.label || 'WORK' };
}

/** Является ли путь личным кабинетом текущего пользователя (`/USERS/<uid>`). */
function isOwnCabinetPath(normPath, session) {
    const uid = String(session?.uid || '').trim();
    if (!uid)
        return false;
    const prefix = '/USERS/' + uid;
    return normPath === prefix || normPath.startsWith(prefix + '/');
}

/** Является ли путь разрешённым чтением вверх (справочники своей организации и общие данные WORK). */
function isAllowedUpwardRead(normPath, tool, ctx) {
    if (!tool?.readonly)
        return false;
    const low = normPath.toLowerCase();
    // Чтение общих модулей, моделей, сервисов, списка пользователей — разрешено из любого узла
    if (low === '/plugins' || low.startsWith('/plugins/')
        || low === '/modules' || low.startsWith('/modules/')
        || low === '/models' || low.startsWith('/models/')
        || low === '/services' || low.startsWith('/services/')
        || low === '/users' || low.startsWith('/users/')) {
        return true;
    }
    // Чтение учётных плагинов своей организации: /PROJECTS/<org>/PLUGINS/...
    const cone = contextConeOf(ctx);
    if (cone && (low.startsWith(`/${cone[0].toLowerCase()}/${cone[1].toLowerCase()}/plugins`) || low.startsWith(`/${cone[0].toLowerCase()}/${cone[1].toLowerCase()}/modules`)))
        return true;
    // Чтение метаданных типизатора /$server при инспекции (если не dev_* / system инструмент)
    if ((low === '/$server' || low.startsWith('/$server/')) && !isSystemScopedTool(tool, {}, ctx))
        return true;
    return false;
}

function parentPathOf(normPath) {
    const segs = String(normPath || '').split('/').filter(Boolean);
    return segs.length > 1 ? '/' + segs.slice(0, -1).join('/') : '/';
}

const DESTRUCTIVE_OR_MOVE_TOOLS = new Set(['delete_class', 'move_class', 'delete']);

/**
 * Классифицировать выход за границы текущего места задачи.
 * @returns {Promise<{ targetPath: string, reason: string, needAdmin?: boolean, needBoss?: boolean } | null>}
 */
export async function classifyOutOfScope(tool, args = {}, ctx = {}) {
    if (!tool || MOVE_EXEMPT_TOOLS.has(tool.name))
        return null;
    const placePath = normalizeWorkPath(ctx?.contextPath || ctx?.place?.path || '/') || '/';
    if (placePath === '/')
        return null;

    // 1. Системные инструменты (ОС, сеть, shell, dev_git, dev_check, dev_lsp, restart_server, patch ядра)
    if (isSystemScopedTool(tool, args, ctx)) {
        return {
            targetPath: '/',
            reason: `Действие «${tool.label || tool.name}» относится к системной зоне (сервер, ОС, локальная сеть или ядро WORK), доступной только из корня WORK.`,
            needAdmin: true,
            needBoss: true,
        };
    }

    // 1б. Создание класса: дочерние элементы создаются внутри текущего контекста (включая филиалы $project в $project),
    // а создание в вышестоящем родителе/домене переносится в ближайшую вышестоящую структуру.
    if (tool.name === 'create_class') {
        const parentNorm = normalizeWorkPath(absPath(args?.parent || '', ctx));
        if (parentNorm
            && !isOwnCabinetPath(parentNorm, ctx?.session)
            && !isKernelOrTypifierPath(parentNorm)
            && !isGlobalSystemBranch(parentNorm)
            && parentNorm !== placePath
            && !parentNorm.startsWith(placePath + '/')) {
            if (placePath.startsWith(parentNorm + '/') || parentNorm === '/') {
                const resolvedParent = await resolveTargetPlace(parentNorm);
                const targetPath = resolvedParent?.path || '/';
                return {
                    targetPath,
                    reason: `Создание структуры внутри «${parentNorm}» должно выполняться из вышестоящего узла («${targetPath}»).`,
                    needAdmin: targetPath === '/',
                    needBoss: true,
                };
            }
        }
    }

    const paths = extractToolWorkPaths(tool, args, ctx);
    if (!paths.length)
        return null;

    const isDryRunClassOp = (tool.name === 'delete_class' || tool.name === 'move_class') && args?.dry_run === true;
    if (DESTRUCTIVE_OR_MOVE_TOOLS.has(tool.name) && !isDryRunClassOp) {
        for (const p of paths) {
            if (isOwnCabinetPath(p, ctx?.session) || isKernelOrTypifierPath(p))
                continue;
            if (p === placePath || (p !== '/' && placePath.startsWith(p + '/'))) {
                const up = parentPathOf(p);
                const resolvedUp = await resolveTargetPlace(up);
                const targetPath = resolvedUp?.path || '/';
                return {
                    targetPath,
                    reason: p === placePath
                        ? `Удаление или перенос самого текущего узла «${p}» невозможны изнутри него — действие должно выполняться из вышестоящей структуры.`
                        : `Удаление или перенос вышестоящего узла «${p}» невозможны из дочернего контекста «${placePath}».`,
                    needAdmin: targetPath === '/',
                    needBoss: true,
                };
            }
        }
    }

    const placeCone = contextConeOf(placePath);
    const crossTargets = [];

    for (const p of paths) {
        if (isOwnCabinetPath(p, ctx?.session))
            continue;

        // 2. Ядро и системный типизатор (/$server, /sources, /oda, /torus)
        if (isKernelOrTypifierPath(p)) {
            if (isAllowedUpwardRead(p, tool, ctx))
                continue;
            return {
                targetPath: '/',
                reason: `Изменение системного раздела «${p}» разрешено только из корневого узла WORK.`,
                needAdmin: true,
                needBoss: true,
            };
        }

        // 3. Общесистемные ветки верхнего уровня (/MODULES, /USERS, /MODELS, /SERVICES, /NODES)
        if (isGlobalSystemBranch(p)) {
            if (isAllowedUpwardRead(p, tool, ctx))
                continue;
            const segs = p.split('/').filter(Boolean);
            if (segs[0].toUpperCase() === 'NODES' && segs[1] && segs[1][0] !== '$') {
                const nodeRoot = '/' + segs.slice(0, 2).join('/');
                if (placePath !== nodeRoot && !placePath.startsWith(nodeRoot + '/')) {
                    return {
                        targetPath: nodeRoot,
                        reason: `Работа с узлом сети «${segs[1]}» (${p}) должна выполняться в контексте этого узла.`,
                        needBoss: !tool.readonly,
                    };
                }
                continue;
            }
            return {
                targetPath: '/',
                reason: `Работа с общесистемным разделом «${p}» должна выполняться из корневого узла WORK.`,
                needAdmin: true,
                needBoss: true,
            };
        }

        // 4. Проверка конуса контекста («влево-вправо» в соседнее подразделение/организацию)
        const coneRes = checkContextCone(p, ctx);
        if (!coneRes.ok) {
            crossTargets.push(p);
            continue;
        }

        // 5. Правка структуры уровня всей организации ($base) из дочернего подразделения ($structure)
        if (!tool.readonly && placeCone && placeCone.length > 2) {
            const pCone = contextConeOf(p);
            const segs = p.split('/').filter(Boolean);
            const isClassTool = ['create_class', 'update_class', 'move_class', 'delete_class'].includes(tool.name);
            if (isClassTool && pCone && pCone.length === 2 && pCone[0] === placeCone[0] && pCone[1] === placeCone[1]) {
                return {
                    targetPath: `/${pCone[0]}/${pCone[1]}`,
                    reason: `Изменение структуры уровня организации «${pCone[1]}» (${p}) должно выполняться в чате самой организации.`,
                    needBoss: true,
                };
            }
            if (segs[0] === placeCone[0] && segs[1] === placeCone[1] && segs[2] === '$base') {
                return {
                    targetPath: `/${placeCone[0]}/${placeCone[1]}`,
                    reason: `Изменение объектов/настроек уровня организации (${p}) должно выполняться в чате организации.`,
                    needBoss: true,
                };
            }
        }

        // 6. Изменение строго вышестоящего предка (кроме чтения вверх и редактирования самого текущего узла)
        if (!tool.readonly && !isDryRunClassOp && p !== placePath && p !== '/' && placePath.startsWith(p + '/')) {
            return {
                targetPath: p,
                reason: `Изменение вышестоящего узла «${p}» должно выполняться в его собственном контексте.`,
                needBoss: ['create_class', 'update_class', 'move_class', 'delete_class', 'assign'].includes(tool.name),
            };
        }
    }

    if (!crossTargets.length)
        return null;

    // Несколько чужих путей: общий родитель ($base одной организации или `/` для разных организаций)
    const cones = crossTargets.map(p => contextConeOf(p)).filter(Boolean);
    const orgKeys = new Set(cones.map(c => `${c[0]}/${c[1]}`));
    let targetPath = '/';
    if (orgKeys.size === 1) {
        const firstCone = cones[0];
        const unitKeys = new Set(cones.map(c => '/' + c.join('/')));
        targetPath = unitKeys.size === 1 ? '/' + firstCone.join('/') : `/${firstCone[0]}/${firstCone[1]}`;
    }
    return {
        targetPath,
        reason: `Запрос обращается к узлу «${crossTargets[0]}», который находится за границами текущего подразделения (${placePath}).`,
        needBoss: ['create_class', 'update_class', 'move_class', 'delete_class', 'assign'].includes(tool.name),
    };
}

/**
 * Проверить права пользователя на выполнение задачи в целевом узле.
 * @returns {Promise<{ allowed: boolean, targetRole: string|null, reason?: string }>}
 */
export async function checkTargetMoveAccess(targetNode, session, opts = {}) {
    if (!targetNode)
        return { allowed: false, targetRole: null, reason: 'Целевой узел не найден.' };

    const targetPath = targetNode.path || '/';
    const needAdmin = !!opts.needAdmin || targetPath === '/' && !!opts.needBoss;
    const needBoss = !!opts.needBoss;

    if (targetPath === '/' || targetNode === globalThis.WORK) {
        const adminOk = await isAdmin(session).catch(() => false);
        let roles = [];
        try {
            roles = await targetNode.roles?.({ session }) || [];
        }
        catch { roles = []; }
        if (adminOk || roles.includes('BOSS'))
            return { allowed: true, targetRole: 'BOSS' };
        if (needAdmin || needBoss) {
            return {
                allowed: false,
                targetRole: null,
                reason: 'Действие относится к системной зоне WORK и требует прав руководителя (BOSS) корня WORK.',
            };
        }
        const appRoles = roles.filter(r => r && r !== 'BOSS');
        if (appRoles.length)
            return { allowed: true, targetRole: appRoles[0] };
        return {
            allowed: false,
            targetRole: null,
            reason: 'У вас нет прав доступа в корневом узле WORK.',
        };
    }

    let roles = [];
    try {
        roles = await targetNode.roles?.({ session }) || [];
    }
    catch { roles = []; }

    if (roles.includes('BOSS'))
        return { allowed: true, targetRole: 'BOSS' };
    if (needBoss) {
        return {
            allowed: false,
            targetRole: null,
            reason: `Действие в узле «${targetPath}» требует прав руководителя (BOSS) этого узла.`,
        };
    }
    const appRoles = roles.filter(r => r && r !== 'BOSS');
    if (appRoles.length)
        return { allowed: true, targetRole: appRoles[0] };

    // В тестах/DEV_MODE админ WORK имеет доступ
    if (await isAdmin(session).catch(() => false))
        return { allowed: true, targetRole: 'BOSS' };

    return {
        allowed: false,
        targetRole: null,
        reason: `У вас нет прав доступа к узлу «${targetPath}».`,
    };
}

/**
 * Полная проверка для перехватчика loop.js / move_task:
 * нужно ли переносить задачу и есть ли у пользователя права в целевом узле.
 */
export async function checkOutOfScopeForMove(tool, args = {}, ctx = {}) {
    const scope = await classifyOutOfScope(tool, args, ctx);
    if (!scope)
        return null;
    const resolved = await resolveTargetPlace(scope.targetPath);
    const placeNorm = normalizeWorkPath(ctx?.contextPath || ctx?.place?.path || '/') || '/';
    if (resolved.path === placeNorm)
        return null;
    const access = await checkTargetMoveAccess(resolved.node, ctx?.session, {
        needAdmin: scope.needAdmin,
        needBoss: scope.needBoss,
    });
    return {
        ...scope,
        targetPath: resolved.path,
        targetNode: resolved.node,
        targetLabel: resolved.label,
        allowed: access.allowed,
        targetRole: access.targetRole,
        denyReason: access.reason || '',
    };
}
