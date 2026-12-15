/**
 * Общие вызовы инструментов дерева WORK (hardening 4.4: расщепление tools/work.js).
 * Пути и роли (callAs, roleOrder), разрешение путей (absPath, getItem, mustItem),
 * запись файлов (writeFile/writeBinary, undo-трекинг), описания классов — для
 * ./fs.js, ./data.js, ./access.js, ./feed.js и реэкспорта ../work.js.
 */
import * as fs from 'node:fs';
import path from 'node:path';
import { log } from '../../log.js';
import { clip, isAccessDenied } from '../../util.js';
import { beforeWrite, recordWrite } from '../../undo.js';
import { FS } from '../../../../server/index.js';
import * as GATEWAY from '../../../../server/access/gateway.js';
import { rootClassBranchSync, readTypePropSync } from '../../../../server/class/scaffold.js';

/**
 * Проверить синхронно, является ли узел по сегментам пути [0..idx] прикладным узлом
 * (плагином, классом данных или прежним контейнером PLUGINS/MODULES), а НЕ структурой/ролью/подпроектом.
 */
function isNonStructureProjectChild(segs, idx) {
    const seg = segs[idx];
    if (!seg)
        return false;
    if (seg === 'PLUGINS' || seg === 'MODULES')
        return true;
    let cur = globalThis.WORK;
    for (let j = 0; j <= idx && cur; j++)
        cur = cur.__items__?.[segs[j]] || null;
    if (cur?.DATA && (cur.DATA.isStructure === true || cur.DATA.isRole === true || cur.DATA.isProject === true))
        return false;
    if (cur?.DATA && Object.keys(cur.DATA).length > 0 && (cur.DATA.category !== undefined || cur.DATA.objects === true || cur.DATA.mcp === true || cur.DATA.isModule === true || cur.DATA.allowCheck === true))
        return true;
    try {
        const rootDir = globalThis.WORK?.real_dir || process.cwd();
        const dir = path.join(rootDir, ...segs.slice(0, idx + 1));
        if (fs.existsSync(dir)) {
            const entries = fs.readdirSync(dir, { withFileTypes: true });
            const meta = entries.find(e => e.isDirectory() && e.name[0] === '$' && e.name !== '$folder' && e.name !== '$file');
            if (meta) {
                const ownCls = path.join(dir, meta.name, 'class.js');
                const ownTxt = fs.existsSync(ownCls) ? fs.readFileSync(ownCls, 'utf-8') : '';
                if (/\b(?:isStructure|isRole|isProject)\s*:\s*true\b/.test(ownTxt))
                    return false;
                const branch = rootClassBranchSync(rootDir);
                if (branch && (readTypePropSync(branch, meta.name, 'isStructure') === true
                    || readTypePropSync(branch, meta.name, 'isRole') === true
                    || readTypePropSync(branch, meta.name, 'isProject') === true)) {
                    return false;
                }
                return true;
            }
        }
    }
    catch { /* ignore */ }
    return false;
}

const ROLE_ORDER = ['BOSS'];
const READ_LINES = 2000;
const LINE_MAX = 2000;

/**
 * Методы записи, которые из .task всегда идут с mainContext задачи:
 * промежуточные записи остаются в журнале для аудита, но не становятся
 * отдельными карточками общей ленты. Значение из аргументов модели
 * не подменяет путь задачи.
 */
export const TASK_WRITE_METHODS = new Set(['save_message', 'save_files', 'save_file', 'save', 'edit', 'append']);

/** Принудительно привязать запись к задаче (для универсального call). */
export function forceTaskContext(method, args, ctx) {
    if (ctx?.task?.path && TASK_WRITE_METHODS.has(String(method || '')))
        args.mainContext = ctx.task.path;
    return args;
}

/** Абсолютный WORK-путь: относительный — от места задачи. */
export function absPath(p, ctx) {
    let s = String(p ?? '').trim().replace(/\\/g, '/');
    if (!s || s === '.')
        return ctx?.place?.path || '/';
    if (s.startsWith('/'))
        return s.replace(/\/+$/, '') || '/';
    const base = String(ctx?.place?.path || '').replace(/\/+$/, '');
    return (base + '/' + s).replace(/\/+/g, '/');
}

function canonicalSegs(raw) {
    const out = [];
    for (const s of String(raw ?? '').replace(/\\/g, '/').split('/')) {
        if (!s || s === '.')
            continue;
        if (s === '..') {
            if (out.length)
                out.pop();
            continue;
        }
        out.push(s);
    }
    return out;
}

/** Путь контейнера пользователей из свойства корня `users` (канон п. 9). */
export function usersRootPath() {
    const raw = String(globalThis.WORK?.DATA?.users || '').trim();
    if (!raw)
        return '';
    const segs = canonicalSegs(raw);
    return segs.length ? '/' + segs.join('/') : '';
}

/** Является ли путь личным кабинетом текущего пользователя. */
export function isOwnCabinetPath(normPath, session) {
    const segs = canonicalSegs(normPath);
    const p = '/' + segs.join('/');
    const uid = String(session?.uid || '').trim();
    const uRoot = usersRootPath();
    if (!uid || !uRoot)
        return false;
    const prefix = uRoot + '/' + uid;
    return p === prefix || p.startsWith(prefix + '/');
}

/**
 * Является ли место задачи личным кабинетом пользователя ($user / Консультант).
 * В ЛК вертикальный конус проектов не применяется: пользователь работает по всей
 * доступной ему зоне WORK, а `contextPath` служит лишь подсказкой открытой формы.
 */
export function isPersonalCabinetPlace(ctxOrPlace) {
    const place = (ctxOrPlace && typeof ctxOrPlace === 'object' && 'place' in ctxOrPlace)
        ? ctxOrPlace.place
        : ctxOrPlace;
    if (!place || typeof place !== 'object')
        return false;
    if (place.DATA?.isUser === true)
        return true;
    const uRoot = usersRootPath();
    const p = place.path ? '/' + canonicalSegs(place.path).join('/') : '';
    if (uRoot && p.startsWith(uRoot + '/')) {
        const rest = p.slice(uRoot.length + 1).split('/').filter(Boolean);
        if (rest.length === 1 && rest[0][0] !== '$')
            return true;
    }
    return false;
}

function isGlobalContainerData(data) {
    if (!data || typeof data !== 'object')
        return false;
    return Boolean(
        data.isUser === true
        || data.usersContainer === true
        || data.modulesContainer === true
        || data.modelsContainer === true
        || data.isNodesContainer === true
        || data.isNode === true
        || data.isPlugin === true
        || data.isProvider === true
        || data.isAi === true
    );
}

function isProjectOrRoleData(data) {
    if (!data || typeof data !== 'object')
        return false;
    return Boolean(data.isProject === true || data.db === true || data.isRole === true);
}

const CALL_EFFECTS = new Set(['read', 'probe', 'outbound', 'write']);

/** Нормализовать декларативный характер действия (`read` | `probe` | `outbound` | `write`). */
export function normalizeCallEffect(effect) {
    const value = String(effect || '').trim().toLowerCase();
    return CALL_EFFECTS.has(value) ? value : null;
}

/**
 * Разобрать цель вызова `call` до запроса подтверждения: существование элемента и метода,
 * уровень шлюза и декларативный эффект (`EFFECTS` class.js / `effect` $method).
 * @param {object} args
 * @param {object} ctx
 * @returns {Promise<{ ok: boolean, error?: string, item?: any, member?: any, method?: string, effect?: string, path?: string }>}
 */
export async function inspectCallAction(args = {}, ctx = {}) {
    const method = String(args?.method || '').trim();
    if (!method || method[0] === '_' || method[0] === '#' || BLOCKED_METHODS.has(method))
        return { ok: false, error: 'метод ' + method + ' недоступен агенту' };
    const work = globalThis.WORK;
    if (!work?.get_item) {
        const level = GATEWAY.MEMBERS[method];
        if (level === GATEWAY.LEVEL.PUBLIC)
            return { ok: false, error: 'метод ' + method + ' недоступен агенту' };
        const effect = level === GATEWAY.LEVEL.READ ? 'read' : 'write';
        return { ok: true, method, effect, member: { kind: 'method', level: level || GATEWAY.LEVEL.CALL, effect } };
    }
    const targetPath = absPath(args?.path, ctx);
    let item;
    try {
        item = await mustItem(args?.path, ctx);
    }
    catch (e) {
        return { ok: false, error: String(e?.message || e) };
    }
    if (Array.isArray(item))
        return { ok: false, error: 'путь ' + targetPath + ' дал несколько элементов — уточни' };
    try {
        await item.init;
    }
    catch (e) {
        return { ok: false, error: String(e?.message || e) };
    }
    const member = GATEWAY.resolveMember(item, method);
    if (!member || member.level === GATEWAY.LEVEL.PUBLIC)
        return { ok: false, error: 'метод ' + method + ' недоступен агенту' };
    let effect = normalizeCallEffect(member.effect);
    if (!effect)
        effect = member.kind === 'getter' || member.level === GATEWAY.LEVEL.READ ? 'read' : 'write';
    return { ok: true, item, member, method, effect, path: targetPath };
}

/**
 * Единый критерий безопасного чтения («просто посмотреть») для scope.js и permissions.js:
 * - инструмент с `readonly: true`, либо
 * - вызов `call` метода, для которого серверный шлюз GATEWAY определяет уровень `READ`
 *   (включая штатные геттеры и методы с `ACCESS: { method: 'read' }`, например `info`),
 *   либо метод помечен декларативным эффектом безопасной проверки/чтения (`probe`/`read`).
 * При наличии живого WORK проверка fail-closed (S4/R11): переопределённый без ACCESS: read метод не пройдёт.
 */
export async function isReadOnlyAction(tool, args = {}, ctx = {}) {
    if (!tool)
        return false;
    if (tool.readonly === true)
        return true;
    if (tool.name !== 'call')
        return false;
    const info = await inspectCallAction(args, ctx);
    if (!info.ok)
        return false;
    if (DANGER_METHODS.has(info.method) || info.member?.level === GATEWAY.LEVEL.BOSS)
        return false;
    if (ctx?.session?.twinCall?.mode === 'ask' && info.member?.level !== GATEWAY.LEVEL.READ)
        return false;
    return info.effect === 'read' || info.effect === 'probe';
}

/**
 * Проверка, является ли вызов `call` декларативным безопасным авто-исправлением (`AUTO_FIX: { method: true }`):
 * - метод объявлен в `class.js` и помечен `AUTO_FIX: { [method]: true }` (через `GATEWAY.resolveMember`);
 * - метод не в `DANGER_METHODS`/`BLOCKED_METHODS`;
 * - цель не относится к ядру, системному типизатору, коду или секретам (`/$*`, `/sources`, `/oda`, `/torus`, `#system`, `#security`, `*.js`);
 * - проверяются фактические серверные права `ctx.session` на целевом элементе (без обхода прав).
 *
 * @returns {Promise<{ safe: boolean, allowed?: boolean, path?: string, method?: string }>}
 */
export async function checkSafeAutoFixAction(tool, args = {}, ctx = {}) {
    if (!tool || tool.name !== 'call')
        return { safe: false };
    const method = String(args?.method || '').trim();
    if (!method || method[0] === '_' || method[0] === '#' || DANGER_METHODS.has(method) || BLOCKED_METHODS.has(method))
        return { safe: false };
    const rawTarget = absPath(args?.path, ctx);
    const segs = canonicalSegs(rawTarget);
    const norm = '/' + segs.join('/');
    const first = String(segs[0] || '').toLowerCase();
    // Ядро, корневая метапапка типизатора, код и закрытая зона никогда не обходятся через autoFix
    if (first.startsWith('$') || first === 'sources' || first === 'oda' || first === 'torus')
        return { safe: false };
    if (/(^|\/)(#security|#system)(\/|$)/i.test(norm) || /\.(m?js|cjs|ts)$/i.test(norm))
        return { safe: false };
    const work = globalThis.WORK;
    if (!work?.get_item)
        return { safe: false };
    try {
        let item = await work.get_item(norm === '/' ? '' : norm);
        if (Array.isArray(item)) {
            if (item.length !== 1)
                return { safe: false };
            item = item[0];
        }
        if (!item)
            return { safe: false };
        await item.init;
        const member = GATEWAY.resolveMember(item, method);
        if (!member || member.kind !== 'method' || member.autoFix !== true)
            return { safe: false };
        // Fail-closed проверка фактических серверных прав на вызов метода
        let allowed = false;
        if (member.level === GATEWAY.LEVEL.PUBLIC) {
            allowed = true;
        }
        else if (ctx?.session && typeof item.assertAccess === 'function') {
            const requiredLevel = member.level === GATEWAY.LEVEL.BOSS
                ? FS.$class.ACCESS_LEVEL.BOSS
                : ((member.level === GATEWAY.LEVEL.WRITE || member.level === GATEWAY.LEVEL.CALL)
                    ? FS.$class.ACCESS_LEVEL.WRITE
                    : (member.level === GATEWAY.LEVEL.READ ? FS.$class.ACCESS_LEVEL.READ : null));
            if (requiredLevel != null) {
                const roles = await roleOrder(item, ctx.session, ctx);
                for (const role of roles) {
                    const p = { session: ctx.session, ...(role ? { role } : {}) };
                    try {
                        await item.assertAccess(p, requiredLevel);
                        allowed = true;
                        break;
                    }
                    catch (e) {
                        if (!isAccessDenied(e))
                            break;
                    }
                }
            }
        }
        return { safe: true, allowed, path: norm, method };
    }
    catch {
        return { safe: false };
    }
}

/**
 * Вертикальный конус контекста задачи для прикладных структур (проект / роль):
 * возвращает массив сегментов [domainSeg, projectSeg, ...roleSegs] либо null
 * (для корня `/`, верхнеуровневых контейнеров, глобальных веток плагинов/моделей/узлов и ЛК).
 */
export function contextConeOf(ctxOrPath) {
    if (ctxOrPath && typeof ctxOrPath === 'object' && isPersonalCabinetPlace(ctxOrPath))
        return null;
    const place = (ctxOrPath && typeof ctxOrPath === 'object')
        ? ('place' in ctxOrPath ? ctxOrPath.place : ctxOrPath)
        : null;
    let hasProjectAncestor = false;
    if (place && typeof place === 'object' && (place.DATA || place.$parent || place.parent)) {
        for (let cur = place; cur && cur !== globalThis.WORK; cur = cur.$parent || cur.parent) {
            if (isProjectOrRoleData(cur.DATA)) {
                hasProjectAncestor = true;
                break;
            }
        }
        if (!hasProjectAncestor) {
            for (let cur = place; cur && cur !== globalThis.WORK; cur = cur.$parent || cur.parent) {
                if (isGlobalContainerData(cur.DATA))
                    return null;
            }
        }
    }
    const raw = typeof ctxOrPath === 'string'
        ? ctxOrPath
        : (ctxOrPath?.place?.path || ctxOrPath?.path || ctxOrPath?.contextPath || '');
    if (!raw || raw === '/')
        return null;
    const segs = canonicalSegs(raw);
    if (segs.length < 2)
        return null;
    if (!segs[0] || segs[0][0] === '$' || segs[0][0] === '.' || segs[0] === '~')
        return null;
    if (!hasProjectAncestor) {
        const top = globalThis.WORK?.__items__?.[segs[0]];
        if (top?.DATA && isGlobalContainerData(top.DATA))
            return null;
        const uRoot = usersRootPath();
        if (uRoot && ('/' + segs[0]) === uRoot)
            return null;
    }
    const orgId = segs[1];
    if (!orgId || orgId[0] === '$' || orgId[0] === '.' || orgId === '~')
        return null;
    const cone = [segs[0], orgId];
    if (segs.length >= 3 && !isNonStructureProjectChild(segs, 2)) {
        for (let i = 2; i < segs.length; i++) {
            const s = segs[i];
            if (!s || s[0] === '$' || s[0] === '.' || s === '~')
                break;
            cone.push(s);
        }
    }
    return cone;
}

/**
 * Проверка правила вертикального контекста:
 * от точки задачи (проекта или роли) разрешено движение только «вниз»
 * (дочерние элементы) или «вверх» (цепочка предков, учётные модули своей организации
 * и общие ветки уровня WORK), но запрещено движение «влево-вправо» (в соседние
 * проекты или соседние роли). В корне `/` и в личном кабинете (Консультант) конус не применяется.
 */
export function checkContextCone(targetPath, ctx) {
    const cone = contextConeOf(ctx);
    if (!cone)
        return { ok: true };
    const p = typeof ctx === 'string'
        ? absPath(targetPath, { place: { path: ctx } })
        : absPath(targetPath, ctx);
    const segs = canonicalSegs(p);
    if (segs.length < 2 || segs[0] !== cone[0])
        return { ok: true };
    const orgSeg = segs[1];
    if (orgSeg[0] === '$' || orgSeg[0] === '.' || orgSeg === '~')
        return { ok: true };
    const placePath = typeof ctx === 'string' ? ctx : (ctx?.place?.path || '/' + cone.join('/'));
    if (orgSeg !== cone[1]) {
        return {
            ok: false,
            reason: `Выход за рамки контекста «${cone[1]}» (${placePath}): обращение к «/${segs[0]}/${orgSeg}» запрещено. Движение возможно только вниз (дочерние элементы) или вверх (уровень WORK).`,
        };
    }
    if (cone.length > 2 && segs.length >= 3) {
        for (let i = 2; i < cone.length && i < segs.length; i++) {
            const s = segs[i];
            if (s[0] === '$' || s[0] === '.' || s === '~' || isNonStructureProjectChild(segs, i))
                return { ok: true };
            if (s !== cone[i]) {
                return {
                    ok: false,
                    reason: `Выход за рамки контекста подразделения «${placePath}»: обращение к соседнему подразделению «/${segs.slice(0, i + 1).join('/')}» запрещено. Движение возможно только вниз (дочерние элементы) или вверх (к организации и уровню WORK).`,
                };
            }
        }
    }
    return { ok: true };
}

export function assertContextCone(targetPath, ctx) {
    const check = checkContextCone(targetPath, ctx);
    if (!check.ok)
        throw new Error(check.reason);
}

export async function getItem(path, ctx) {
    const p = absPath(path, ctx);
    assertContextCone(p, ctx);
    let item;
    try {
        item = await WORK.get_item(p === '/' ? '' : p);
    }
    catch (e) {
        throw new Error('путь ' + p + ': ' + String(e.message || e), { cause: e });
    }
    if (Array.isArray(item))
        return item.length ? item : null;
    return item || null;
}

export async function mustItem(path, ctx) {
    const item = await getItem(path, ctx);
    if (!item) {
        const p = absPath(path, ctx);
        if (/^\/server(\/|$)/i.test(p)) {
            const alt = '/$server' + p.slice('/server'.length);
            throw new Error('не найдено: ' + p + ' — системный типизатор находится в ' + alt + ' (проверь путь через ls /)');
        }
        // Частая ошибка: попытка прочитать <класс>/class.js вместо <класс>/$<тип>/class.js или <класс> через read/update_class
        if (/\/class\.js$/i.test(p)) {
            const parentPath = p.slice(0, -'/class.js'.length) || '/';
            const parent = await getItem(parentPath, ctx).catch(() => null);
            if (parent && !Array.isArray(parent) && parent instanceof FS.$class && parent.type) {
                const metaClass = parentPath.replace(/\/+$/, '') + '/' + parent.type + '/class.js';
                throw new Error('не найдено: ' + p + ' — class.js класса хранится в его метапапке: ' + metaClass + ' (читать класс целиком — read("' + parentPath + '"), менять статические свойства — update_class({ path: "' + parentPath + '", values: {...} }))');
            }
        }
        throw new Error('не найдено: ' + p + ' — проверь путь через ls');
    }
    return item;
}

export function classOf(item) {
    if (!item)
        return null;
    if (item instanceof FS.$class)
        return item;
    return item.$class || item.$parent || null;
}

/** Роли пользователя в классе, по убыванию силы. */
export async function rolesIn(item, session) {
    const cls = classOf(item);
    if (!cls || !session || typeof cls.roles !== 'function')
        return [];
    try {
        // ядро уже упорядочивает роли по силе (базовые, затем прикладные — CUSTOMER и т.п.)
        const roles = await cls.roles({ session });
        return [...ROLE_ORDER.filter(r => roles.includes(r)), ...roles.filter(r => !ROLE_ORDER.includes(r))];
    }
    catch {
        return [];
    }
}

/**
 * Порядок ролей для действия в item с учётом роли задачи (ctx.role — «шляпа», в которой работает
 * пользователь): сначала она, затем другие его роли здесь. Не в роли BOSS — никогда BOSS и не
 * обход «руководитель WORK» (без роли): агент не расширяет права сверх выбранной роли.
 * Без роли задачи (разовый запуск, REST) — прежний порядок: без роли, затем по силе.
 */
export async function roleOrder(item, session, ctx) {
    const own = await rolesIn(item, session);
    const active = ctx?.role;
    if (!active)
        return [undefined, ...own];
    if (active === 'BOSS')
        return [undefined, 'BOSS', ...own.filter(r => r !== 'BOSS')];
    return [active, ...own.filter(r => r !== active && r !== 'BOSS')];
}

/**
 * Вызов метода элемента с правами пользователя.
 * Ядро проверяет права по params.role; порядок перебора ролей — roleOrder (роль задачи первой).
 * params создаётся заново на каждую попытку — методы ядра мутируют аргументы.
 */
export async function callAs(item, method, params, ctx, roleFirst, opts = {}) {
    const session = ctx?.session;
    const make = role => {
        const p = { ...params };
        if (session)
            p.session = session;
        if (role)
            p.role = role;
        return p;
    };
    // методы из class.js появляются на элементе после init (свежий элемент после рестарта)
    if (typeof item?.[method] !== 'function' && item?.init)
        await item.init;
    if (typeof item?.[method] !== 'function')
        throw new Error('у ' + (item?.path || '?') + ' нет метода ' + method);
    // явная роль тоже не выходит за роль задачи (кроме BOSS-задачи)
    if (roleFirst === 'BOSS' && ctx?.role && ctx.role !== 'BOSS')
        throw new Error('Доступ запрещён: задача выполняется в роли ' + ctx.role + ', действие требует BOSS');
    const roles = roleFirst ? [roleFirst] : await roleOrder(item, session, ctx);
    let lastErr;
    for (const role of roles) {
        try {
            if (opts.gateway)
                return await GATEWAY.invoke(item, method, make(role), { transport: 'agent' });
            return await item[method](make(role));
        }
        catch (e) {
            if (!isAccessDenied(e))
                throw e;
            lastErr = e;
        }
    }
    throw lastErr || new Error('Доступ запрещён');
}

export function kindOf(item) {
    if (item instanceof FS.$file)
        return 'файл';
    if (item instanceof FS.$class)
        return 'класс ' + (item.type || '$class');
    return item === globalThis.WORK ? 'корень WORK' : 'папка';
}

export function isContainer(item) {
    return !(item instanceof FS.$file);
}

export async function lineFor(item) {
    const kind = kindOf(item);
    const label = item?.DATA?.label || item?.label;
    const icon = item instanceof FS.$class ? (item?.DATA?.icon || '') : '';
    const name = item.id + (isContainer(item) ? '/' : '');
    let extra = '';
    if (!isContainer(item)) {
        const size = item.stat?.size;
        if (size != null)
            extra = ' ' + formatSize(size);
    }
    return name + '  [' + kind + (label && label !== item.id ? ' «' + label + '»' : '') + (icon ? ', icon: ' + icon : '') + ']' + extra;
}

export function formatSize(n) {
    if (n < 1024)
        return n + ' B';
    if (n < 1024 * 1024)
        return (n / 1024).toFixed(1) + ' KB';
    return (n / 1024 / 1024).toFixed(1) + ' MB';
}

function appendPlacesLines(roles, indent, out, limit, prefix = '') {
    if (!Array.isArray(roles))
        return;
    for (const r of roles) {
        if (!r || !r.id || out.length >= limit)
            continue;
        const trail = prefix ? `${prefix}/${r.id}` : r.id;
        const lbl = r.label && r.label !== r.id ? ` «${r.label}»` : '';
        out.push(`${indent}[рабочее место #place:${trail}${lbl} (в #security.ROLES)]`);
        if (Array.isArray(r.ROLES) && r.ROLES.length)
            appendPlacesLines(r.ROLES, indent + '  ', out, limit, trail);
    }
}

export const SYSTEM_HIDDEN_DOT_DIRS = new Set([
    '.git', '.svn', '.index', '.RAG', '.cursor', '.vscode', '.cache', '.tmp',
]);

export function isSystemDotEntry(id) {
    return SYSTEM_HIDDEN_DOT_DIRS.has(String(id || ''));
}

export async function listTree(item, depth, indent, out, limit, ctx, opts = {}) {
    let kids = [];
    try {
        await item.init;
        if (opts.showDotChildren) {
            const raw = (await item.children) || [];
            kids = raw.filter(k => k && k.id && k.id[0] !== '$' && k.id[0] !== '#' && !isSystemDotEntry(k.id));
        }
        else {
            kids = (await item.items) || [];
        }
    }
    catch (e) { log.debug('tree.items', e); /* нет доступа/не папка */ }
    if (item instanceof FS.$class && Array.isArray(item.DATA?.['#security']?.ROLES)) {
        appendPlacesLines(item.DATA['#security'].ROLES, indent, out, limit);
    }
    kids = kids.filter(k => k && k.id && k.id !== 'node_modules' && !opts.excludeTop?.has(k.id) && checkContextCone(k.path, ctx).ok);
    for (const k of kids) {
        if (out.length >= limit) {
            out.push(indent + '… (ещё есть — сузь путь)');
            return;
        }
        try {
            await k.init;
        }
        catch (e) { log.debug('tree.init', e); /* покажем без DATA */ }
        out.push(indent + await lineFor(k));
        if (depth > 1 && isContainer(k))
            await listTree(k, depth - 1, indent + '  ', out, limit, ctx, opts.showDotChildren ? { showDotChildren: true } : {});
    }
}

export async function describeClass(item, ctx) {
    const lines = [];
    await item.init;
    lines.push('# ' + item.path + '  [' + kindOf(item) + ']');
    if (item.DATA?.label)
        lines.push('label: ' + item.DATA.label);
    try {
        const chain = await item.type_chain;
        if (chain?.length)
            lines.push('цепочка типов: ' + chain.join(' → '));
    }
    catch (e) { log.debug('schema.chain', e); /* нет цепочки */ }
    try {
        const meta = item.meta_folder;
        if (meta) {
            const files = ((await meta.items) || []).map(f => f.id + (isContainer(f) ? '/' : ''));
            lines.push('метапапка ' + meta.path + ': ' + (files.join(', ') || '—'));
        }
    }
    catch (e) { log.debug('schema.meta', e); /* нет метапапки */ }
    try {
        const rawStatic = item.DATA?.METADATA?.STATIC;
        const staticFields = Array.isArray(rawStatic) ? rawStatic : (Array.isArray(rawStatic?.fields) ? rawStatic.fields : []);
        const editable = staticFields
            .filter(f => f?.id && !f.secret && !f.isSecret && String(f.type || '').toLowerCase() !== 'password' && f.readonly !== true);
        if (editable.length) {
            lines.push('статические свойства (правка через update_class({ path, values }), группа classes): ' + editable.map(f => f.id).join(', '));
            const detailed = editable.map(f => {
                const parts = [`- ${f.id}`];
                if (f.label)
                    parts.push(`«${f.label}»`);
                if (f.type)
                    parts.push(`(${f.type}${f.required ? ', обязательное' : ''})`);
                const opts = Array.isArray(f.list) && f.list.length ? f.list
                    : (Array.isArray(f.options) && f.options.length ? f.options : null);
                if (opts)
                    parts.push(`допустимо: [${opts.join(', ')}]`);
                if (f.description)
                    parts.push(`— ${f.description}`);
                return parts.join(' ');
            });
            lines.push(...detailed);
        }
    }
    catch (e) { log.debug('schema.static', e); /* нет STATIC */ }
    try {
        const own = await item.meta_file;
        if (own) {
            const text = await own.load({ encoding: 'utf-8', session: ctx?.session });
            lines.push('\n## class.js (свой слой)\n```js\n' + clip(text, 6000) + '\n```');
        }
    }
    catch (e) { log.debug('schema.class', e); /* нет class.js */ }
    try {
        const rm = await item.readme_merged?.();
        if (rm?.text)
            lines.push('\n## readme (собранный по ~, ближайший слой ' + rm.path + ')\n' + clip(rm.text, 12000));
    }
    catch (e) { log.debug('schema.readme', e); /* нет readme */ }
    try {
        if (typeof item.diagnose === 'function') {
            const diag = await item.diagnose({ session: ctx?.session });
            const findings = Array.isArray(diag?.findings) ? diag.findings.filter(Boolean) : [];
            if (findings.length) {
                lines.push('\n## Диагностика (diagnose)');
                for (const f of findings.slice(0, 20)) {
                    const kind = String(f.kind || 'defect');
                    const sev = String(f.severity || 'normal');
                    const code = String(f.code || 'issue');
                    const msg = String(f.message || '').trim();
                    const fixPath = f.path || item.path;
                    const fixHint = f.fix?.method
                        ? ` → ${f.fix.safe ? 'безопасное авто-исправление [autoFix]' : 'действие'}: call(path="${fixPath}", method="${f.fix.method}")`
                        : '';
                    lines.push(`- [${kind}/${sev}] ${code}: ${msg}${fixHint}`);
                }
            }
        }
    }
    catch (e) { log.debug('schema.diagnose', e); /* диагностика не обязательна */ }
    return lines.join('\n');
}

export function numbered(text, offset = 1, limit = READ_LINES) {
    const all = String(text).replace(/\r\n/g, '\n').split('\n');
    const from = Math.max(1, Number(offset) || 1);
    const slice = all.slice(from - 1, from - 1 + (Number(limit) || READ_LINES));
    const body = slice.map((l, i) => String(from + i).padStart(5) + '\t' + (l.length > LINE_MAX ? l.slice(0, LINE_MAX) + '…' : l)).join('\n');
    const rest = all.length - (from - 1 + slice.length);
    return body + (rest > 0 ? '\n… ещё ' + rest + ' строк (offset=' + (from + slice.length) + ')' : '');
}

const BINARY_NO_UTF8_FALLBACK = new Set([
    'pdf', 'doc', 'docx', 'xls', 'xlsx', 'xlsm', 'xlsb', 'ods', 'ppt', 'pptx', 'odt', 'odp',
    'zip', '7z', 'rar', 'gz', 'tar', 'png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'ico',
    'mp3', 'wav', 'ogg', 'mp4', 'webm', 'avi', 'exe', 'dll', 'so', 'bin', 'gguf', 'onnx',
]);

export async function loadText(file, ctx) {
    try {
        return await callAs(file, 'read_text', {}, ctx);
    }
    catch (e) {
        if (isAccessDenied(e))
            throw e;
        const ext = String(file?.ext || '').toLowerCase();
        if (BINARY_NO_UTF8_FALLBACK.has(ext))
            throw e;
        return callAs(file, 'load', { encoding: 'utf-8' }, ctx);
    }
}

/**
 * R15 (8.38): пометить ход untrusted, если в результатах чтения чужой файл:
 * письмо (.eml) или файл, пришедший извне (загрузка из формы, скачивание по URL —
 * server/external-source.js). Ставят все читатели: read, find, search (RAG-куски),
 * read_table, import_objects, grep (dev/search.js) — содержимое читается как чужой текст
 * (<untrusted> + заражение хода, taint.js), действия наружу после него — с подтверждения.
 * @param {Array<string>} paths WORK-пути прочитанного
 */
export async function markUntrustedByPaths(paths, ctx) {
    if (!ctx?.entry || !paths?.length)
        return;
    const list = paths.map(p => String(p || '')).filter(Boolean);
    if (list.some(p => /\.eml$/i.test(p))) {
        ctx.entry.untrusted = true;
        return;
    }
    try {
        const { externalSourceOf } = await import('../../../../server/external-source.js');
        for (const p of list) {
            if (await externalSourceOf(p)) {
                ctx.entry.untrusted = true;
                return;
            }
        }
    }
    catch { /* реестра нет — не заражаем */ }
}

/** Родитель по пути и имя листа; недостающие промежуточные папки → folder для save_file. */
export async function resolveParent(path, ctx) {
    const p = absPath(path, ctx);
    assertContextCone(p, ctx);
    const parts = p.split('/').filter(Boolean);
    const filename = parts.pop();
    if (!filename)
        throw new Error('нужен путь файла');
    const missing = [];
    let parent = null;
    while (parts.length) {
        parent = await getItem('/' + parts.join('/'), ctx);
        if (parent && !Array.isArray(parent))
            break;
        missing.unshift(parts.pop());
        parent = null;
    }
    if (!parent)
        parent = WORK;
    return { parent, filename, folder: missing.join('/') || undefined, path: p };
}

const SYSTEM_META_FOLDERS = new Set(['handlers', 'methods', 'triggers', 'timers', 'hooks', 'ai', 'logs', 'DATA', 'INDEX']);
const STANDARD_TYPE_OR_ROLE_FOLDERS = new Set([
    'BOSS', '$work', 'work',
    'text', 'image', 'video', 'audio', 'pdf', 'xlsx', 'xls', 'csv', 'docx', 'doc', 'pptx', 'ppt', 'html', 'md', 'json', 'etc',
]);

function isTaskArtifactTarget(parent, filename, folder, ctx) {
    if (!(ctx?.task instanceof FS.$file) || ctx.task.ext !== 'task')
        return false;
    if (!filename || filename === 'class.js' || filename === 'readme.md' || /^[$#.]/.test(filename))
        return false;
    const rootSeg = String(parent?.path || '').split('/').filter(Boolean)[0] || '';
    if (['sources', 'oda', '$server', 'PLUGINS', 'MODELS', 'MODULES', 'tests', 'scripts'].includes(rootSeg)) {
        if (parent !== ctx?.place)
            return false;
    }
    if (folder) {
        const firstSeg = String(folder).split('/').filter(Boolean)[0] || '';
        if (SYSTEM_META_FOLDERS.has(firstSeg) || firstSeg.startsWith('$') || firstSeg.startsWith('#'))
            return false;
    }
    const taskStoragePath = ctx.task.storage_folder?.path || '';
    if (taskStoragePath && (parent?.path === taskStoragePath || String(parent?.path || '').startsWith(taskStoragePath + '/')))
        return true;
    if (parent instanceof FS.$class)
        return true;
    if (parent?.isMetaFolder)
        return true;
    if (parent?.parent?.isMetaFolder && !SYSTEM_META_FOLDERS.has(parent.id) && parent.id !== 'BOSS')
        return true;
    return false;
}

export async function writeFile(path, content, ctx, extra = {}) {
    const { parent, filename, folder } = await resolveParent(path, ctx);
    const params = { ...extra, filename, post: Buffer.isBuffer(content) ? content : String(content ?? '') };
    // Файлы, созданные инструментами задачи, принадлежат её контексту: в общей ленте
    // показываются только опубликованные через publish результаты, а не каждая версия.
    if (params.mainContext == null && ctx?.task?.path)
        params.mainContext = ctx.task.path;
    if (folder)
        params.folder = folder;
    // Если файл создаётся ИИ внутри задачи (.task) — размещаем его в собственной папке этого таска (ctx.task.storage_folder)
    if (isTaskArtifactTarget(parent, filename, folder, ctx) && !(await fileAt(path, ctx))) {
        const taskFolder = ctx.task.storage_folder;
        if (taskFolder) {
            const cleanParams = { ...params };
            delete cleanParams.folder;
            const targetFolder = await taskFolder.getFolderToSaveFile(cleanParams);
            return callAs(targetFolder, 'save_file', cleanParams, ctx);
        }
    }
    // поднимаем к классу — пусть class.save_file + getFolderToSaveFile положат файл в правильную папку
    const corrected = correctTypeFolder(parent, filename);
    if (corrected) {
        const roles = (await roleOrder(corrected.parent, ctx?.session, ctx)).filter(Boolean);
        if (corrected.parent instanceof FS.$class && roles.length) {
            let last;
            for (const role of roles) {
                try {
                    const p2 = { ...params, folder: corrected.folder };
                    return await callAs(corrected.parent, 'save_file', p2, ctx, role);
                }
                catch (e) {
                    if (!isAccessDenied(e))
                        throw e;
                    last = e;
                }
            }
            if (last)
                throw last;
        }
        const targetHolder = (!(corrected.parent instanceof FS.$class) && typeof corrected.parent?.getFolderToSaveFile === 'function')
            ? await corrected.parent.getFolderToSaveFile({ ...params, folder: corrected.folder })
            : corrected.parent;
        return callAs(targetHolder, 'save_file', { ...params, folder: corrected.folder }, ctx);
    }
    // класс пишет в рабочую зону роли: роль задачи первой, затем другие роли пользователя здесь
    // (не в ADMIN-задаче — без ADMIN: иначе файлы уходят в зону администратора)
    const roles = (await roleOrder(parent, ctx?.session, ctx)).filter(Boolean);
    if (parent instanceof FS.$class && roles.length) {
        let last;
        for (const role of roles) {
            try {
                return await callAs(parent, 'save_file', params, ctx, role);
            }
            catch (e) {
                if (!isAccessDenied(e))
                    throw e;
                last = e;
            }
        }
        throw last;
    }
    return callAs(parent, 'save_file', params, ctx);
}

/** MIME top-level папки, которые getFolderToSaveFile использует для маршрутизации. */
export const MIME_TOP_FOLDERS = new Set(['text', 'image', 'video', 'audio']);

/** Каноническая папка для расширения (правила getFolderToSaveFile). */
export function canonicalFolder(name) {
    const ext = FS.$file.fileExt(name);
    if (!ext)
        return null;
    const mime = typeof globalThis.mime?.contentType === 'function'
        ? globalThis.mime.contentType(ext)
        : null;
    if (!mime)
        return ext.toLowerCase();
    const top = String(mime).split('/')[0];
    if (MIME_TOP_FOLDERS.has(top))
        return top;
    if (top === 'application')
        return ext.toLowerCase();
    return top;
}

/** Если parent — папка-тип рабочей зоны, а расширение файла относится к другой папке → вернуть {parent, folder} для маршрутизации через класс. */
export function correctTypeFolder(parent, filename) {
    if (!parent || parent instanceof FS.$class)
        return null;
    // parent.parent — потенциальный корень рабочей зоны (USER, ADMIN…)
    const zoneRoot = parent.parent;
    if (!zoneRoot)
        return null;
    const parentName = String(parent.name || '').toLowerCase();
    if (!MIME_TOP_FOLDERS.has(parentName))
        return null; // только MIME top-type папки (text/image/video/audio)
    const canon = canonicalFolder(filename);
    if (!canon || canon === parentName)
        return null; // папка совпадает — коррекция не нужна
    // нашёл mismatch (напр. docx в text/) → сохраняем через zoneRoot без folder, пусть routing решит
    return { parent: zoneRoot, folder: undefined };
}

export function realPathOf(log, fallback) {
    const p = log?.logFullPath || log?.path;
    if (!p)
        return fallback;
    // history-снимок → путь самого файла: …/.name/history/DAY/snap → …/name
    const m = String(p).match(/^(.*)\/\.([^/]+)\/history\/[^/]+\/[^/]+$/);
    return m ? m[1] + '/' + m[2] : p;
}

/** Записать бинарный файл (картинка и т.п.) → фактический путь. */
export async function writeBinary(path, buffer, ctx) {
    const pre = await beforeWrite(await fileAt(path, ctx));
    const log = await writeFile(path, buffer, ctx);
    if (ctx?.entry)
        ctx.entry.snapshot = log?.logFullPath || log?.path || undefined;
    const real = realPathOf(log, absPath(path, ctx));
    await trackWrite(ctx, real, log, pre);
    return real;
}

/** Существующий файл по пути (не папка, не несколько элементов) или null — для записи «как откатить» (undo.js). */
export async function fileAt(path, ctx) {
    const item = await getItem(path, ctx).catch(() => null);
    return item && !Array.isArray(item) && !isContainer(item) ? item : null;
}

/** Записать в карточку вызова способ отката (undo.js); ошибка отслеживания не ломает запись. */
export async function trackWrite(ctx, realPath, log, pre) {
    if (!ctx?.entry)
        return;
    try {
        await recordWrite(ctx.entry, { realItem: await fileAt(realPath, ctx), pre });
    }
    catch (e) { log.debug('undo.record', e); /* откат не поставится — изменение попадёт в список «вручную» */ }
}

export const target = key => (args, ctx) => absPath(args?.[key], ctx);

/** Получатели по uid или ФИО (однозначное совпадение среди пользователей сервера). */
export async function resolvePeople(list) {
    const names = (Array.isArray(list) ? list : String(list || '').split(',')).map(s => String(s).trim()).filter(Boolean);
    if (!names.length)
        return [];
    if (names.length > 50)
        throw new Error('слишком много получателей (до 50)');
    const users = (await (await WORK.$users)?.items) || [];
    await Promise.all(users.map(u => u.init));
    const out = [];
    for (const name of names) {
        const low = name.toLowerCase();
        let hits = users.filter(u => u.id === name.toUpperCase());
        if (!hits.length)
            hits = users.filter(u => String(u.DATA?.label || u.label || '').toLowerCase() === low);
        if (!hits.length)
            hits = users.filter(u => String(u.DATA?.label || u.label || '').toLowerCase().includes(low));
        if (hits.length !== 1)
            throw new Error('получатель «' + name + '»: ' + (hits.length ? 'неоднозначно — ' + hits.map(u => (u.DATA?.label || u.id) + ' [' + u.id + ']').join(', ') : 'не найден') + ' (укажи uid)');
        const u = hits[0];
        if (!out.some(x => x.id === u.id))
            out.push({ id: u.id, label: u.DATA?.label || u.label || u.id });
    }
    return out;
}

// (F23, removed) READ_METHOD — угадывание «чтения» по имени метода: имя пишет автор class.js,
// «get_…» ничего не гарантирует. Уровень берётся из реестра ядра или объявления ACCESS в class.js.
export const DANGER_METHODS = new Set(['delete', 'npm', 'proxy', 'restart_normal', 'save_secret', 'read_secret', 'clear_rag', 'send_push_notification', 'messenger_save_config', 'save', 'restore_from_history']);
export const BLOCKED_METHODS = new Set(['constructor', 'execute', 'reset', 'fire', 'listen', 'assertAccess', 'canSee', 'canWrite', 'user_register_start', 'user_register_process', 'user_register_finish', 'user_login_start', 'user_login_finish']);
