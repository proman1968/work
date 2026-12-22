/**
 * Делегирование и права доступа структур ($structure, $project, $server, $role).
 *
 * Формат `#security` на любом `$structure`:
 *  - `{ BOSS?: 'uid' | null, USERS?: ['uid', ...], LINKS?: [...] }`
 *  - `BOSS` — 0 или 1 `$user` (руководитель точки: полностью управляет точкой и дочерними,
 *    кроме её удаления и смены самого BOSS; на `$server` — строго 1);
 *  - `USERS` — список 0..N `$user` только на `$role` (исполнители, работают по `LINKS` роли);
 *    для открытых/портальных ролей допускается `allowAllUsers: true`, а также псевдо-субъекты
 *    `USERS` (все вошедшие) / `GUESTS` (включая анонимных) в списке;
 *  - `LINKS`: `[{ id: '/ПУТЬ', access: 'none'|'read'|'write'|'create'|'delete', scope?: 'own'|'place'|'unit'|'all' }]`.
 *
 * 4-уровневая накопительная модель доступа RWCD (+ явный запрет `none`):
 *  - none   (0) — явный запрет (переопределяет унаследованное от родительской папки/класса право);
 *  - read   (1, R) — чтение данных и отчётов;
 *  - write  (2, W) — R + изменение существующих объектов и проведение/исправление/отмена операций;
 *  - create (3, C) — W + создание новых объектов и документов;
 *  - delete (4, D) — C + удаление и восстановление объектов.
 *
 * Внутри одной `$role` права проваливаются вниз по дереву классов и могут переопределяться
 * на любом дочернем классе (правило наиболее специфичного пути, вплоть до `none`).
 * По иерархии `$role` действует монотонное сужение сверху вниз: эффективное право
 * дочерней `$role` равно минимуму (пересечению) её права и эффективных прав всех родительских `$role`.
 * Между несколькими `$role`, на которые назначен один пользователь, права объединяются по максимуму.
 *
 * Псевдо-субъекты в `USERS`:
 *  - 'USERS'  — все вошедшие пользователи сервера;
 *  - 'GUESTS' — все посетители (включая неавторизованных).
 *
 * Чистые функции поверх объекта `#security` (без ввода-вывода).
 */

/** Имена базовых метапапок структур (плюс метапапка роли через roleMetaNameSync). */
export const STRUCTURE_META_NAMES = Object.freeze(['$structure', '$project', '$server']);

/** Допустимые уровни доступа на ссылке (RWCD + явный запрет none). */
export const ACCESS_LEVELS = Object.freeze(['none', 'read', 'write', 'create', 'delete']);

/** Числовой ранг уровней доступа (включая системный admin). */
export const ACCESS_RANK = Object.freeze({
    none: 0,
    read: 1,
    write: 2,
    create: 3,
    delete: 4,
    admin: 5,
});

const ACCESS_ALIASES = Object.freeze({
    '0': 'none',
    '-': 'none',
    none: 'none',
    '1': 'read',
    r: 'read',
    read: 'read',
    '2': 'write',
    w: 'write',
    write: 'write',
    '3': 'create',
    c: 'create',
    create: 'create',
    '4': 'delete',
    d: 'delete',
    delete: 'delete',
});

/** Нормализовать значение уровня доступа в каноническую строку RWCD или null. */
export function normalizeAccess(raw) {
    if (raw === undefined || raw === null)
        return null;
    const key = String(raw).trim().toLowerCase();
    return ACCESS_ALIASES[key] || null;
}

/** Достаточен ли фактический уровень доступа `actual` для требуемого `required`. */
export function hasAccess(actual, required = 'read') {
    const reqRank = ACCESS_RANK[required] || 0;
    if (reqRank <= 0)
        return true;
    return (ACCESS_RANK[actual] || 0) >= reqRank;
}

/** Максимум из двух уровней доступа (admin > delete > create > write > read > none). */
export function maxAccess(a, b) {
    return (ACCESS_RANK[b] || 0) > (ACCESS_RANK[a] || 0) ? b : a;
}

/** Минимум из двух уровней доступа (для монотонного сужения прав сверху вниз по дереву ролей). */
export function minAccess(a, b) {
    if (!a || a === 'none' || !b || b === 'none')
        return 'none';
    return (ACCESS_RANK[b] || 0) < (ACCESS_RANK[a] || 0) ? b : a;
}

/** Групповые псевдо-субъекты. */
export const PSEUDO_USERS = Object.freeze({
    USERS: 'USERS',
    GUESTS: 'GUESTS',
});

/** Проверка, является ли идентификатор групповым псевдо-субъектом. */
export function isPseudoUser(id) {
    return id === 'USERS' || id === 'GUESTS';
}

/** Проверка, является ли идентификатор путём структурного узла (/PROJECTS/...). */
export function isNodeSubject(id) {
    return typeof id === 'string' && id.startsWith('/') && !/^\/NODES(?:\/|$)/i.test(id);
}

/** Проверка, является ли идентификатор удалённым субъектом из /NODES/... */
export function isRemoteSubject(id) {
    return typeof id === 'string' && /^\/NODES\/[^/]+(?:\/.*)?$/i.test(id);
}

export function normNodePath(p) {
    const s = String(p || '').trim().replace(/\\/g, '/').replace(/\/+$/, '');
    return s || '/';
}

function parseRemoteEntry(entry) {
    if (typeof entry !== 'string')
        return null;
    const norm = normNodePath(entry);
    const m = /^\/NODES\/([^/]+)(?:\/(.*))?$/i.exec(norm);
    if (!m)
        return null;
    const nodeSeg = m[1];
    const rest = m[2] ? '/' + m[2] : '';
    const userMatch = /^\/USERS\/([^/]+)$/i.exec(rest);
    if (userMatch)
        return { kind: 'remote-user', nodeSeg, nodePath: `/NODES/${nodeSeg}`, remoteUid: userMatch[1], rest };
    if (rest && /^\/(?:PROJECTS)(?:\/|$)/i.test(rest))
        return { kind: 'remote-unit', nodeSeg, nodePath: `/NODES/${nodeSeg}`, remotePath: rest };
    return { kind: 'remote-node', nodeSeg, nodePath: `/NODES/${nodeSeg}`, rest };
}

/**
 * Сопоставление субъекта (uid строка/null или объект
 * `{ uid, nodePath, nodeOnly, remoteNodeId, remoteNodePath, remoteActor, remoteFromPath }`)
 * со списком идентификаторов (например `BOSS` или `[USER]`).
 */
export function matchesUserList(list, subject) {
    if (!Array.isArray(list) || !list.length)
        return false;
    if (subject && typeof subject === 'object' && !Array.isArray(subject)) {
        const {
            uid = null,
            nodePath = '',
            nodeOnly = false,
            remoteNodeId = '',
            remoteNodePath = '',
            remoteActor = '',
            remoteFromPath = '',
        } = subject;
        if (nodePath) {
            const target = normNodePath(nodePath);
            if (list.some(item => isNodeSubject(item) && normNodePath(item) === target))
                return true;
        }
        if (remoteNodeId || remoteNodePath) {
            const normRemoteNode = remoteNodePath ? normNodePath(remoteNodePath) : '';
            const normRemoteNodeId = String(remoteNodeId || '').trim().toUpperCase();
            const normActor = String(remoteActor || '').trim();
            const normFrom = remoteFromPath ? normNodePath(remoteFromPath) : '';
            const remoteNodeSeg = normRemoteNode ? normRemoteNode.split('/').filter(Boolean)[1] || '' : '';
            for (const item of list) {
                if (typeof item !== 'string' || !item)
                    continue;
                if (normRemoteNodeId && item.toUpperCase() === normRemoteNodeId)
                    return true;
                if (normActor && normRemoteNodeId && item.toUpperCase() === `${normActor}@${normRemoteNodeId}`.toUpperCase())
                    return true;
                const parsed = parseRemoteEntry(item);
                if (!parsed)
                    continue;
                const sameNode = (normRemoteNode && normNodePath(parsed.nodePath).toLowerCase() === normRemoteNode.toLowerCase())
                    || (normRemoteNodeId && parsed.nodeSeg.toUpperCase() === normRemoteNodeId)
                    || (remoteNodeSeg && parsed.nodeSeg.toLowerCase() === remoteNodeSeg.toLowerCase());
                if (!sameNode)
                    continue;
                if (parsed.kind === 'remote-node')
                    return true;
                if (parsed.kind === 'remote-user' && normActor && parsed.remoteUid === normActor)
                    return true;
                if (parsed.kind === 'remote-unit' && normFrom
                    && (normFrom === parsed.remotePath || normFrom.startsWith(parsed.remotePath + '/')))
                    return true;
            }
            if (list.includes('GUESTS'))
                return true;
            return false;
        }
        if (nodeOnly)
            return false;
        return matchesUserList(list, uid);
    }
    const uid = subject;
    if (list.includes('GUESTS'))
        return true;
    if (!uid)
        return false;
    if (list.includes('USERS'))
        return true;
    return list.includes(uid);
}

/** Сопоставление субъекта с одиночным значением назначения (`BOSS`). */
export function matchesUser(userVal, subject) {
    const u = normalizeRoleUserValue(userVal);
    return u ? matchesUserList([u], subject) : false;
}

/** Нормализовать одиночное значение назначенного пользователя роли (строка или null). */
export function normalizeRoleUserValue(raw) {
    if (typeof raw === 'string') {
        const s = raw.trim();
        return s || null;
    }
    if (Array.isArray(raw)) {
        const first = raw.find(v => typeof v === 'string' && v.trim());
        return first ? first.trim() : null;
    }
    return null;
}

/** Единственный BOSS структуры (`#security.BOSS`). */
export function normalizeStructureBoss(security, { isRole = false } = {}) {
    if (!security || typeof security !== 'object')
        return null;
    return normalizeRoleUserValue(security.BOSS);
}

/** Исполнители роли (`#security.USERS`): массив uid/псевдо-субъектов. */
export function normalizeStructureUsers(security, { isRole = true } = {}) {
    if (!security || typeof security !== 'object')
        return [];
    const raw = security.USERS;
    const list = [];
    const add = (v) => {
        const s = normalizeRoleUserValue(v);
        if (s && !list.includes(s))
            list.push(s);
    };
    if (Array.isArray(raw)) {
        for (const v of raw)
            add(v);
    }
    else if (raw !== undefined && raw !== null) {
        add(raw);
    }
    return list;
}

/** Извлечь единственного назначенного субъекта (BOSS) из `#security` структуры. */
export function normalizeRoleUser(security) {
    return normalizeStructureBoss(security, { isRole: false });
}

/** Извлечь назначенного BOSS/ответственного структуры (совместимый синоним). */
export function normalizeStructureUser(security, { isRole = false } = {}) {
    return normalizeStructureBoss(security, { isRole });
}

/** Есть ли у роли/структуры назначение BOSS или USERS. */
export function hasStructureAssignments(security, { isRole = false } = {}) {
    if (!security || typeof security !== 'object')
        return false;
    if (normalizeStructureBoss(security, { isRole }))
        return true;
    return isRole && normalizeStructureUsers(security, { isRole: true }).length > 0;
}

function normalizeDateOnly(raw) {
    if (typeof raw !== 'string')
        return '';
    const s = raw.trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s))
        return '';
    const dt = new Date(`${s}T00:00:00Z`);
    return Number.isNaN(dt.getTime()) ? '' : s;
}

/** Нормализовать временное замещение на точке: `{ user, from?, to?, by? }` или null. */
export function normalizeDelegate(raw) {
    if (!raw || typeof raw !== 'object')
        return null;
    const user = typeof raw.user === 'string' ? raw.user.trim() : '';
    if (!user || isPseudoUser(user) || isNodeSubject(user) || isRemoteSubject(user))
        return null;
    const from = normalizeDateOnly(raw.from);
    const to = normalizeDateOnly(raw.to);
    const by = typeof raw.by === 'string' ? raw.by.trim() : '';
    return {
        user,
        ...(from ? { from } : {}),
        ...(to ? { to } : {}),
        ...(by ? { by } : {}),
    };
}

/** Локальная дата `ГГГГ-ММ-ДД` (без UTC-сдвига). */
export function localDateOnly(now = new Date()) {
    const dt = now instanceof Date ? now : new Date(now);
    if (Number.isNaN(dt.getTime()))
        return '';
    const y = dt.getFullYear();
    const m = String(dt.getMonth() + 1).padStart(2, '0');
    const day = String(dt.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
}

/**
 * Запись журнала замещений (`#system/delegations.json`):
 * `{ id, user, from?, to?, by?, createdAt, revokedAt?, revokedBy? }`.
 * Каждое назначение — отдельная запись: активные, запланированные и история не перетирают друг друга.
 */
export function normalizeDelegateRecord(raw) {
    if (!raw || typeof raw !== 'object')
        return null;
    const user = typeof raw.user === 'string' ? raw.user.trim() : '';
    if (!user || isPseudoUser(user) || isNodeSubject(user) || isRemoteSubject(user))
        return null;
    const id = typeof raw.id === 'string' ? raw.id.trim() : '';
    const from = normalizeDateOnly(raw.from);
    const to = normalizeDateOnly(raw.to);
    const by = typeof raw.by === 'string' ? raw.by.trim() : '';
    const createdAt = Number(raw.createdAt) > 0 ? Math.trunc(Number(raw.createdAt)) : 0;
    const revokedAt = Number(raw.revokedAt) > 0 ? Math.trunc(Number(raw.revokedAt)) : 0;
    const revokedBy = typeof raw.revokedBy === 'string' ? raw.revokedBy.trim() : '';
    return {
        ...(id ? { id } : {}),
        user,
        ...(from ? { from } : {}),
        ...(to ? { to } : {}),
        ...(by ? { by } : {}),
        createdAt,
        ...(revokedAt ? { revokedAt } : {}),
        ...(revokedBy ? { revokedBy } : {}),
    };
}

/** Нормализовать массив записей журнала замещений, выдав стабильные id и createdAt. */
export function normalizeDelegationRecords(raw) {
    const list = Array.isArray(raw) ? raw : [];
    const out = [];
    const seen = new Set();
    const now = Date.now();
    for (let i = 0; i < list.length; i++) {
        const rec = normalizeDelegateRecord(list[i]);
        if (!rec)
            continue;
        let id = rec.id || `deleg-${rec.createdAt || now}-${i}`;
        while (seen.has(id))
            id += `-${i}`;
        seen.add(id);
        out.push({ ...rec, id, createdAt: rec.createdAt || now });
    }
    return out;
}

/** Статус записи замещения: `active` | `scheduled` | `expired` | `revoked` | `invalid`. */
export function delegateRecordStatus(record, now = new Date()) {
    const d = normalizeDelegateRecord(record);
    if (!d)
        return 'invalid';
    if (d.revokedAt)
        return 'revoked';
    const today = localDateOnly(now);
    if (!today)
        return 'invalid';
    if (d.from && today < d.from)
        return 'scheduled';
    if (d.to && today > d.to)
        return 'expired';
    return 'active';
}

/**
 * Записи замещений узла с вычисленным статусом (журнал `DATA['#delegates']` / `#system/delegations.json`).
 */
export function delegateRecordsOfNode(node, now = new Date()) {
    const data = node?.DATA || {};
    const list = normalizeDelegationRecords(data['#delegates']);
    return list.map(rec => {
        const status = delegateRecordStatus(rec, now);
        return { ...rec, status, active: status === 'active' };
    });
}

/** Есть ли у структуры прямо назначенный пользователь (BOSS или USERS). */
export function hasRoleUser(security) {
    return hasStructureAssignments(security, { isRole: true }) || normalizeStructureBoss(security, { isRole: false }) !== null;
}

/** Открыта ли точка для неавторизованных гостей (GUESTS в BOSS/USERS). */
export function isOpenToGuests(security) {
    if (!security || typeof security !== 'object')
        return false;
    const boss = normalizeStructureBoss(security, { isRole: false });
    if (boss && matchesUser(boss, null))
        return true;
    const users = normalizeStructureUsers(security, { isRole: true });
    return users.some(v => matchesUser(v, null));
}

/** Видимость данных по ссылке: свои объекты, своей роли, ветки ролей, все. */
export const LINK_SCOPES = Object.freeze(['own', 'place', 'unit', 'all']);

/** Нормализовать одну ссылку `{id, access, scope?}`; мусор — null. */
export function normalizeLink(raw) {
    const id = String(raw?.id || '').trim().replace(/\/+$/, '');
    const access = normalizeAccess(raw?.access);
    if (!id.startsWith('/') || !access)
        return null;
    const scope = String(raw?.scope || '').trim();
    return LINK_SCOPES.includes(scope) ? { id, access, scope } : { id, access };
}

/** Нормализовать список ссылок `LINKS`. */
export function normalizeLinks(rawLinks) {
    const out = [];
    for (const l of Array.isArray(rawLinks) ? rawLinks : []) {
        const n = normalizeLink(l);
        if (n)
            out.push(n);
    }
    return out;
}

/** Нормализовать всю секцию `#security` узла: `{ boss, users, user, links }`. */
export function normalizeSecurity(security) {
    const bossList = Array.isArray(security?.BOSS)
        ? security.BOSS.filter(v => typeof v === 'string' && v.trim()).map(v => v.trim())
        : (typeof security?.BOSS === 'string' && security.BOSS.trim() ? [security.BOSS.trim()] : []);
    const boss = normalizeStructureBoss(security, { isRole: false });
    const users = normalizeStructureUsers(security, { isRole: true });
    const user = boss;
    const links = normalizeLinks(security?.LINKS);
    return { boss: bossList.length ? bossList : (boss ? [boss] : []), users, user, links };
}

/**
 * Вычислить эффективную ссылку для пути `clsPath` внутри одного набора ссылок
 * по правилу наиболее специфичного предка (longest prefix match).
 * @returns {{ link: object, access: string, denied: boolean } | null}
 */
export function resolveLinkInSet(links, clsPath) {
    const p = normNodePath(clsPath);
    if (!p.startsWith('/') || !Array.isArray(links) || !links.length)
        return null;
    let best = null;
    let bestLen = -1;
    for (const l of links) {
        if (!l?.id)
            continue;
        const lid = normNodePath(l.id);
        if (p !== lid && !p.startsWith(lid + '/'))
            continue;
        if (lid.length > bestLen) {
            best = l;
            bestLen = lid.length;
        }
        else if (lid.length === bestLen && best) {
            if ((ACCESS_RANK[l.access] || 0) >= (ACCESS_RANK[best.access] || 0))
                best = l;
        }
    }
    if (!best)
        return null;
    return { link: best, access: best.access, denied: best.access === 'none' };
}

/**
 * Вычислить эффективную ссылку для пути `clsPath` по цепочке ролей `[R1.links, ..., Rn.links]`
 * от верхней `$role` (прямо под `$project`) к текущей `$role`.
 * На каждом уровне действует монотонное сужение (пересечение): доступ равен минимуму
 * эффективных уровней всех ролей в цепочке. Если на любом уровне доступ отсутствует или `none` —
 * возвращается `null` (или `{ link, access: 'none', denied: true }` при явном запрете).
 */
export function resolveLinkInChain(roleLinksChain, clsPath) {
    if (!Array.isArray(roleLinksChain) || !roleLinksChain.length)
        return null;
    let effAccess = null;
    let leafLink = null;
    for (const links of roleLinksChain) {
        const hit = resolveLinkInSet(links, clsPath);
        if (!hit)
            return null;
        if (hit.access === 'none')
            return { link: hit.link, access: 'none', denied: true };
        effAccess = effAccess ? minAccess(effAccess, hit.access) : hit.access;
        leafLink = hit.link;
    }
    if (!effAccess || effAccess === 'none' || !leafLink)
        return null;
    return { link: leafLink, access: effAccess, denied: false };
}

/**
 * Построить эффективный набор ссылок для конечной роли в цепочке `[R1.links, ..., Rn.links]`,
 * с учётом сужения и запретов `none` от родительских ролей.
 * Возвращает массив `{ id, access, scope?, ownAccess, parentAccess, cappedByParent }`.
 */
export function effectiveLinksForChain(roleLinksChain) {
    if (!Array.isArray(roleLinksChain) || !roleLinksChain.length)
        return [];
    const own = roleLinksChain.at(-1) || [];
    const parents = roleLinksChain.slice(0, -1);
    const byId = new Map();
    const record = (entry) => {
        const prev = byId.get(entry.id);
        if (!prev || (ACCESS_RANK[entry.access] || 0) < (ACCESS_RANK[prev.access] || 0))
            byId.set(entry.id, entry);
    };
    for (const l of own) {
        const id = normNodePath(l.id);
        if (!parents.length) {
            record({
                id,
                access: l.access,
                ...(l.scope ? { scope: l.scope } : {}),
                ownAccess: l.access,
                parentAccess: 'delete',
                cappedByParent: false,
            });
            continue;
        }
        const parentHit = resolveLinkInChain(parents, id);
        const parentAccess = parentHit && !parentHit.denied ? parentHit.access : 'none';
        const effAccess = l.access === 'none' ? 'none' : minAccess(parentAccess, l.access);
        const cappedByParent = l.access !== 'none' && (ACCESS_RANK[effAccess] || 0) < (ACCESS_RANK[l.access] || 0);
        record({
            id,
            access: effAccess,
            ...(l.scope ? { scope: l.scope } : {}),
            ownAccess: l.access,
            parentAccess,
            cappedByParent,
        });
    }
    // Переносим родительские сужения/запреты (`none` или более узкий доступ) на подпути внутри выбранных веток роли
    if (parents.length) {
        const ownAllowedRoots = [...byId.values()].filter(e => e.access !== 'none').map(e => e.id);
        if (ownAllowedRoots.length) {
            const parentSpecificIds = new Set();
            for (const pLinks of parents) {
                for (const pl of pLinks || []) {
                    const pid = normNodePath(pl.id);
                    if (ownAllowedRoots.some(r => pid.startsWith(r + '/')))
                        parentSpecificIds.add(pid);
                }
            }
            for (const pid of parentSpecificIds) {
                if (byId.has(pid))
                    continue;
                const ownHit = resolveLinkInSet(own, pid);
                if (!ownHit || ownHit.access === 'none')
                    continue;
                const parentHit = resolveLinkInChain(parents, pid);
                const parentAccess = parentHit && !parentHit.denied ? parentHit.access : 'none';
                const effAccess = minAccess(parentAccess, ownHit.access);
                if ((ACCESS_RANK[effAccess] || 0) < (ACCESS_RANK[ownHit.access] || 0)) {
                    record({
                        id: pid,
                        access: effAccess,
                        ...(ownHit.link?.scope ? { scope: ownHit.link.scope } : {}),
                        ownAccess: ownHit.access,
                        parentAccess,
                        cappedByParent: true,
                    });
                }
            }
        }
    }
    return [...byId.values()];
}

/**
 * Список путей строго ниже `basePath` в наборе ссылок, на которых эффективный уровень
 * строго ниже `minAccess` (например, явный запрет `none` или сужение до `read` при проверке `write`).
 */
export function deniedSubpathsInSet(links, basePath, minAccessLevel = 'read') {
    const base = normNodePath(basePath);
    const out = [];
    for (const l of Array.isArray(links) ? links : []) {
        if (!l?.id)
            continue;
        const lid = normNodePath(l.id);
        if (!lid.startsWith(base + '/'))
            continue;
        if (!hasAccess(l.access, minAccessLevel))
            out.push(lid);
    }
    return out;
}

/**
 * Построить единый субъект проверки прав из `uid` и `params.session`
 * (учитывает локального пользователя, локальный вызов цифрового двойника и удалённый узел сети /NODES).
 */
export function buildSubject(uid, params = {}) {
    const twinFrom = params?.session?.twinCall?.fromPath || '';
    const nodeOnly = Boolean(params?.session?.twinRoleOnly);
    const principal = params?.session?.principal;
    if (principal?.kind === 'node') {
        const remoteActor = String(principal.actorId || '').trim()
            || (typeof principal.actor === 'string' ? principal.actor.trim().split('@')[0] : '');
        return {
            uid,
            nodePath: twinFrom,
            nodeOnly,
            remoteNodeId: principal.id || '',
            remoteNodePath: principal.nodePath || params?.session?.$user?.path || '',
            remoteActor,
            remoteFromPath: principal.fromPath || twinFrom || '',
        };
    }
    return twinFrom ? { uid, nodePath: twinFrom, nodeOnly } : uid;
}
