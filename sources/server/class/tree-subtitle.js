/**
 * Статусные подписи дерева WORK (`treeSubtitle`).
 *
 * Состав подписи строится из свойств метаданных узлов (isProject, isRole, isModule, objects),
 * без привязки к именам типов и корневым путям:
 *  - задачи считаются тем же серверным источником, что и панель «Задачи чата» (`chat_tasks_panel`);
 *  - у проекта: задачи, дочерние роли, подпроекты, активные плагины и классы данных;
 *  - у роли: задачи, дочерние роли, доступные ей плагины и классы данных;
 *  - у корня: задачи и элементы «плоских» контейнеров (`flattenInTree`).
 */
import { isModuleType } from './module-status.js';
import * as LINKS from '../access/links.js';
import * as WORKPLACES from '../access/workplaces.js';

const NOUN = {
    task: { one: 'задача', few: 'задачи', many: 'задач' },
    role: { one: 'роль', few: 'роли', many: 'ролей' },
    subproject: { one: 'подпроект', few: 'подпроекта', many: 'подпроектов' },
    plugin: { one: 'плагин', few: 'плагина', many: 'плагинов' },
    dataClass: { one: 'класс', few: 'класса', many: 'классов' },
    item: { one: 'элемент', few: 'элемента', many: 'элементов' },
};

function pluralKey(n) {
    const mod10 = n % 10;
    const mod100 = n % 100;
    if (mod10 === 1 && mod100 !== 11)
        return 'one';
    if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14))
        return 'few';
    return 'many';
}

/** Строка вида «5 задач» с русским склонением; для 0 — пустая строка. */
export function formatCount(n, nounForm) {
    const num = Math.max(0, Math.trunc(Number(n) || 0));
    if (!num)
        return '';
    const forms = nounForm && typeof nounForm === 'object' ? nounForm : NOUN.item;
    const word = forms[pluralKey(num)] || forms.many || forms.one || '';
    return word ? `${num} ${word}` : String(num);
}

export function joinSubtitleParts(parts) {
    return (Array.isArray(parts) ? parts : []).map(v => String(v || '').trim()).filter(Boolean).join(' · ');
}

async function itemsOf(node) {
    try {
        const list = await Promise.resolve(node?.items);
        return Array.isArray(list) ? list : [];
    }
    catch {
        return [];
    }
}

const typeFlagsCache = new Map();

function ownMetaReady(d) {
    return Boolean(d && typeof d === 'object' && (
        d.label !== undefined
        || d.objects !== undefined
        || d.isRole !== undefined
        || d.isProject !== undefined
        || d.isServer !== undefined
        || d.isUser !== undefined
        || d.isStructure !== undefined
        || d.flattenInTree !== undefined
        || d.allowTypes !== undefined
    ));
}

function pickTypeFlags(d) {
    return {
        objects: d?.objects === true,
        isRole: d?.isRole === true,
        isProject: d?.isProject === true,
        isUser: d?.isUser === true,
        isServer: d?.isServer === true,
        isStructure: d?.isStructure === true,
    };
}

/**
 * Типовые признаки узла (objects/isRole/isProject/…) с кэшем по типу: инициализируем
 * один экземпляр каждого типа вместо полной загрузки каждого класса данных в проекте.
 */
async function nodeFlags(node) {
    if (!node)
        return {};
    const own = node.DATA && typeof node.DATA === 'object' ? node.DATA : null;
    if (ownMetaReady(own))
        return pickTypeFlags(own);
    const type = String(node.type || '');
    const cacheKey = `${globalThis.WORK?.real_dir || ''}|${type}`;
    if (type && typeFlagsCache.has(cacheKey))
        return typeFlagsCache.get(cacheKey);
    await Promise.resolve(node.init).catch(() => {});
    const flags = pickTypeFlags(node.DATA || {});
    if (type)
        typeFlagsCache.set(cacheKey, flags);
    return flags;
}

/** Быстрая проверка деактивации без полной инициализации экземпляра класса. */
function isDisabledNode(node) {
    if (!node)
        return true;
    const d = node.DATA || {};
    if (d.disabled === true
        || d.enabled === false
        || d.parentDisabled === true
        || d.systemBlocked === true
        || d.blocked === true)
        return true;
    try {
        if (typeof node._ownClassDisabledSync === 'function' && node._ownClassDisabledSync())
            return true;
        if (typeof node._parentClassDisabledSync === 'function' && node._parentClassDisabledSync())
            return true;
    }
    catch { /* без проверки файла */ }
    return false;
}

/** Количество актуальных задач узла — из того же расчёта, что и кнопка/панель «Задачи чата». */
export async function countNodeTasks(node, params = {}) {
    if (!node)
        return 0;
    try {
        const { getChatTasksPanel } = await import(new URL('../../modules/agent/node-rules.js', import.meta.url).href);
        const res = await getChatTasksPanel(node, { ...(params || {}), summaryOnly: true });
        return Number(res?.counts?.total) || 0;
    }
    catch {
        return 0;
    }
}

function isRoleLike(flags) {
    return flags?.isRole === true
        || (flags?.isStructure === true
            && flags.isProject !== true
            && flags.isUser !== true
            && flags.isServer !== true
            && flags.objects !== true);
}

async function scanProjectZone(node, acc, seen, depth = 0) {
    if (!node || depth > 14)
        return;
    const key = String(node.path || node.id || '');
    if (!key || seen.has(key))
        return;
    seen.add(key);
    const d = await nodeFlags(node);
    if (d.isProject === true || isRoleLike(d) || d.isUser === true || d.isServer === true)
        return;
    if (isModuleType(node.type)) {
        if (isDisabledNode(node))
            return;
        acc.plugins++;
        for (const kid of await itemsOf(node))
            await scanProjectZone(kid, acc, seen, depth + 1);
        return;
    }
    if (node.DATA?.modulesContainer === true) {
        for (const kid of await itemsOf(node))
            await scanProjectZone(kid, acc, seen, depth + 1);
        return;
    }
    if (isDisabledNode(node))
        return;
    if (d.objects === true)
        acc.classes++;
    for (const kid of await itemsOf(node))
        await scanProjectZone(kid, acc, seen, depth + 1);
}

/** Подпись проекта: задачи · роли · подпроекты · плагины · классы. */
export async function projectTreeSubtitle(node, params = {}) {
    const parts = [formatCount(await countNodeTasks(node, params), NOUN.task)];
    let roles = 0;
    let subprojects = 0;
    const zone = { plugins: 0, classes: 0 };
    const seen = new Set();
    for (const child of await itemsOf(node)) {
        const d = await nodeFlags(child);
        if (d.isProject === true) {
            subprojects++;
            continue;
        }
        if (isRoleLike(d)) {
            roles++;
            continue;
        }
        await scanProjectZone(child, zone, seen);
    }
    parts.push(
        formatCount(roles, NOUN.role),
        formatCount(subprojects, NOUN.subproject),
        formatCount(zone.plugins, NOUN.plugin),
        formatCount(zone.classes, NOUN.dataClass),
    );
    return joinSubtitleParts(parts);
}

async function resolveWorkItem(linkId) {
    try {
        const raw = await globalThis.WORK?.get_item?.(linkId);
        return Array.isArray(raw) ? (raw.at(-1) || null) : (raw || null);
    }
    catch {
        return null;
    }
}

function findPluginAncestor(node) {
    for (let cur = node; cur; cur = cur.$parent) {
        if (isModuleType(cur.type))
            return cur;
        if (cur.DATA?.isProject === true)
            break;
    }
    return null;
}

async function scanRoleNode(node, chain, acc, seen, depth = 0) {
    if (!node || depth > 14)
        return;
    const path = String(node.path || '');
    if (!path || seen.has(path))
        return;
    seen.add(path);
    const hit = WORKPLACES.resolveLinkInChain(chain, path);
    if (!hit || hit.denied || hit.access === 'none')
        return;
    const d = await nodeFlags(node);
    if (d.isProject === true || isRoleLike(d) || d.isUser === true || d.isServer === true)
        return;
    if (isModuleType(node.type)) {
        if (isDisabledNode(node))
            return;
        acc.plugins.add(path);
    }
    if (isDisabledNode(node))
        return;
    if (d.objects === true)
        acc.classes.add(path);
    for (const kid of await itemsOf(node))
        await scanRoleNode(kid, chain, acc, seen, depth + 1);
}

/** Подпись роли: задачи · дочерние роли · доступные плагины · доступные классы. */
export async function roleTreeSubtitle(node, params = {}) {
    const parts = [formatCount(await countNodeTasks(node, params), NOUN.task)];
    let roles = 0;
    for (const child of await itemsOf(node)) {
        const d = await nodeFlags(child);
        if (isRoleLike(d))
            roles++;
    }
    parts.push(formatCount(roles, NOUN.role));

    const acc = { plugins: new Set(), classes: new Set(), roles: 0 };
    try {
        const chain = await LINKS.roleLinksChain(node);
        const eff = WORKPLACES.effectiveLinksForChain(chain);
        const seen = new Set();
        for (const link of eff || []) {
            if (!link?.id || link.access === 'none')
                continue;
            const target = await resolveWorkItem(link.id);
            if (!target)
                continue;
            const plugin = await findPluginAncestor(target);
            if (plugin) {
                if (isDisabledNode(plugin))
                    continue;
                if (plugin.path)
                    acc.plugins.add(String(plugin.path));
            }
            await scanRoleNode(target, chain, acc, seen);
        }
    }
    catch { /* без расчёта ссылок */ }

    parts.push(
        formatCount(acc.plugins.size, NOUN.plugin),
        formatCount(acc.classes.size, NOUN.dataClass),
    );
    return joinSubtitleParts(parts);
}

/** Подпись корня WORK: задачи · элементы плоских контейнеров (`flattenInTree`). */
export async function serverTreeSubtitle(node, params = {}) {
    const parts = [formatCount(await countNodeTasks(node, params), NOUN.task)];
    let total = 0;
    let noun = null;
    for (const child of await itemsOf(node)) {
        if (!ownMetaReady(child?.DATA))
            await Promise.resolve(child?.init).catch(() => {});
        const d = child?.DATA || {};
        if (d.flattenInTree !== true)
            continue;
        let items = await itemsOf(child);
        if (params?.session) {
            try {
                const gateway = await import('../access/gateway.js');
                items = await gateway.visibleOnly(items, params);
            }
            catch { /* оставляем исходный список */ }
        }
        const isHidden = (it) => typeof it?._isHiddenInTree === 'function'
            ? it._isHiddenInTree()
            : (it?.DATA?.hiddenInTree === true || it?.DATA?.dataClassesContainer === true);
        items = (items || []).filter(it => it && !isHidden(it) && it.id && it.id[0] !== '$');
        total += items.length;
        if (!noun && d.treeCountNoun && typeof d.treeCountNoun === 'object')
            noun = d.treeCountNoun;
    }
    parts.push(formatCount(total, noun));
    return joinSubtitleParts(parts);
}

/** Базовая структура (не проект/роль): задачи и дочерние роли. */
export async function structureTreeSubtitle(node, params = {}) {
    const parts = [formatCount(await countNodeTasks(node, params), NOUN.task)];
    let roles = 0;
    for (const child of await itemsOf(node)) {
        const d = await nodeFlags(child);
        if (isRoleLike(d))
            roles++;
    }
    parts.push(formatCount(roles, NOUN.role));
    return joinSubtitleParts(parts);
}
