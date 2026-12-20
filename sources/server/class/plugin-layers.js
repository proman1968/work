/**
 * Слои активных плагинов для точки дерева (`~`, типы, `handlers()`, `getPlugin`).
 *
 * Канон (п. 3.1, 5.1): ветка `<Плагин>/$plugin/$folder` логически монтируется к ветке
 * `$folder` структуры установки (`$server` для `/PLUGINS/*`, `$project` для плагинов проекта)
 * и наследуется вниз на все дочерние узлы и типы через единый механизм `~`.
 *
 * Активность плагина в конкретной точке:
 *  - плагин активен, пока `disabled !== true`; копия ниже с `ancestor` на оригинал
 *    перекрывает его состояние (может включить выключенный в `/PLUGINS` или выключить
 *    включённый сверху);
 *  - на `$role` (и её потомках) действуют только плагины, делегированные через эффективный
 *    `#security.LINKS` (доступ ≠ `none`), либо явно помеченные `allowAllUsers: true`;
 *  - внутри самого плагина (и его ветвей) соседние плагины не подмешиваются — защита от циклов.
 *
 * Модуль не импортирует `folder.js`/`class.js` (только `fs`, `path` и лениво `access/*`),
 * чтобы не создавать циклических зависимостей ядра.
 */
import * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import path from 'node:path';
import { isModuleType } from './module-status.js';
import { readTypePropSync, rootClassBranchSync, roleMetaNameSync } from './scaffold.js';

let _layersVersion = 1;
let _linksMod = null;
let _workplacesMod = null;
let _typePropCache = new Map();
let _roleNameCache = { dir: '', name: '' };

/** Увеличить версию слоёв плагинов (инвалидация кэша `_tilde_layers` и типов). */
export function bumpPluginLayersVersion() {
    _layersVersion++;
    _typePropCache = new Map();
    _roleNameCache = { dir: '', name: '' };
    return _layersVersion;
}

/** Текущая версия слоёв плагинов. */
export function pluginLayersVersion() {
    return _layersVersion;
}

/** Сбросить кэш слоёв плагинов (вызывается из resetMergeCaches). */
export function resetPluginLayersCache() {
    bumpPluginLayersVersion();
}

async function linksMod() {
    if (!_linksMod)
        _linksMod = await import('../access/links.js');
    return _linksMod;
}

async function workplacesMod() {
    if (!_workplacesMod)
        _workplacesMod = await import('../access/workplaces.js');
    return _workplacesMod;
}

function normPath(p) {
    const s = String(p || '').replace(/\\/g, '/').replace(/^\.\//, '').trim();
    if (!s)
        return '';
    return s.startsWith('/') ? (s.replace(/\/+$/, '') || '/') : ('/' + s.replace(/\/+$/, ''));
}

async function getItemByPath(p) {
    const W = globalThis.WORK;
    if (!W || !p || typeof W.get_item !== 'function')
        return null;
    try {
        let it = await W.get_item(p);
        if (Array.isArray(it))
            it = it.at(-1);
        return it || null;
    }
    catch {
        return null;
    }
}

function rootDirOf() {
    return globalThis.WORK?.real_dir || process.cwd();
}

/** Свойство типизатора из системного типизатора (`true` | `false` | `undefined`). */
function typeProp(type, flag) {
    if (!type)
        return undefined;
    const rootDir = rootDirOf();
    const key = `${rootDir}|${type}|${flag}`;
    if (_typePropCache.has(key))
        return _typePropCache.get(key);
    let val;
    try {
        const branch = rootClassBranchSync(rootDir);
        val = branch ? readTypePropSync(branch, type, flag) : undefined;
    }
    catch {
        val = undefined;
    }
    _typePropCache.set(key, val);
    return val;
}

function roleTypeName() {
    const rootDir = rootDirOf();
    if (_roleNameCache.dir === rootDir)
        return _roleNameCache.name;
    let name = '';
    try { name = roleMetaNameSync(rootDir) || ''; }
    catch { name = ''; }
    _roleNameCache = { dir: rootDir, name };
    return name;
}

/** Имя метапапки является типом плагина (не провайдер моделей). */
export function isPluginTypeName(name) {
    if (!name || !isModuleType(name))
        return false;
    return typeProp(name, 'allowDisable') !== false;
}

/** Узел является плагином (`$plugin`, временно `$module`). */
export function isPluginItem(item) {
    if (!item)
        return false;
    try {
        return isPluginTypeName(item.type);
    }
    catch {
        return false;
    }
}

/** Узел — корень WORK (`$server`). */
export function isServerNode(item) {
    if (!item)
        return false;
    if (item === globalThis.WORK || !item.path)
        return true;
    try {
        return item.DATA?.isServer === true || typeProp(item.type, 'isServer') === true;
    }
    catch {
        return false;
    }
}

/** Узел — проект (`$project`). */
export function isProjectNode(item) {
    if (!item)
        return false;
    try {
        return item.DATA?.isProject === true || typeProp(item.type, 'isProject') === true;
    }
    catch {
        return false;
    }
}

/** Узел — роль (`$role`). */
export function isRoleNode(item) {
    if (!item)
        return false;
    try {
        const type = item.type;
        return item.DATA?.isRole === true || (roleTypeName() && type === roleTypeName()) || typeProp(type, 'isRole') === true;
    }
    catch {
        return false;
    }
}

/** Узел — пользователь (`$user`). */
export function isUserNode(item) {
    if (!item)
        return false;
    try {
        return item.DATA?.isUser === true || typeProp(item.type, 'isUser') === true;
    }
    catch {
        return false;
    }
}

/** Узел находится внутри метапапки плагина (включая сам плагин). */
export function isInsidePlugin(item) {
    const seen = new Set();
    for (let cur = item; cur && !seen.has(cur); cur = cur.parent || cur.$parent) {
        seen.add(cur);
        if (cur === globalThis.WORK)
            return false;
        try {
            if (isModuleType(cur.type))
                return true;
        }
        catch { /* ignore */ }
    }
    return false;
}

/** Прочитать собственное поле `ancestor` из `<metaRealDir>/class.js` без init. */
export function readOwnAncestorSync(metaRealDir) {
    if (!metaRealDir)
        return '';
    try {
        const file = path.join(String(metaRealDir), 'class.js');
        if (!fs.existsSync(file))
            return '';
        const src = fs.readFileSync(file, 'utf-8');
        const m = /\bancestor\s*:\s*(['"])((?:\\.|(?!\1).)*)\1/.exec(src);
        return m ? m[2].trim() : '';
    }
    catch {
        return '';
    }
}

/** Собственное объявление `ancestor` плагина (без учёта наследования через `~`). */
export function ownAncestorOf(item) {
    const metaDir = item?.meta_folder?.real_dir
        || (item?.real_dir && item?.type ? path.join(item.real_dir, item.type) : '');
    return readOwnAncestorSync(metaDir);
}

/** Собственный признак `disabled` из `<meta>/class.js`: true | false | null (не задан). */
function ownDisabledState(item) {
    const metaDir = item?.meta_folder?.real_dir;
    if (!metaDir)
        return null;
    const file = path.join(metaDir, 'class.js');
    if (!fs.existsSync(file))
        return null;
    try {
        const txt = fs.readFileSync(file, 'utf-8');
        const parse = item?.constructor?.parseOwnClassDisabledText;
        if (typeof parse === 'function') {
            const val = parse.call(item.constructor, txt);
            return val === true ? true : (val === false ? false : null);
        }
        // Резервный разбор без Babel: верхнеуровневые литералы в теле `export default { ... }`.
        if (/\bdisabled\s*:\s*true\b/.test(txt) || /\benabled\s*:\s*false\b/.test(txt) || /\bblocked\s*:\s*true\b/.test(txt))
            return true;
        if (/\bdisabled\s*:\s*false\b/.test(txt) || /\benabled\s*:\s*true\b/.test(txt))
            return false;
        return null;
    }
    catch {
        return null;
    }
}

/**
 * Деактивация экземпляра плагина: собственный `disabled` из его `class.js`.
 * Копия в проекте — отдельный экземпляр: без собственного `disabled` она включена
 * (оригинал в `/PLUGINS` может быть выключен как «спящая библиотека»).
 */
export async function effectivePluginDisabled(plugin) {
    if (!plugin)
        return false;
    if (ownFlag(plugin, 'allowDisable') === false)
        return false;
    return ownDisabledState(plugin) === true;
}

/** Прочитать простое скалярное свойство из собственного `class.js` плагина без его `init`. */
function ownFlag(plugin, key) {
    if (!plugin)
        return undefined;
    if (plugin.DATA && Object.prototype.hasOwnProperty.call(plugin.DATA, key))
        return plugin.DATA[key];
    const metaDir = plugin.meta_folder?.real_dir;
    if (!metaDir)
        return undefined;
    try {
        const file = path.join(metaDir, 'class.js');
        if (!fs.existsSync(file))
            return undefined;
        const txt = fs.readFileSync(file, 'utf-8');
        if (key === 'order') {
            const m = /\border\s*:\s*(-?\d+(?:\.\d+)?)\b/.exec(txt);
            return m ? Number(m[1]) : undefined;
        }
        const m = new RegExp('\\b' + key + '\\s*:\\s*(true|false)\\b').exec(txt);
        return m ? m[1] === 'true' : undefined;
    }
    catch {
        return undefined;
    }
}

/** Канонический ключ плагина: путь корневого оригинала (через цепочку `ancestor`). */
export async function canonicalPluginKey(plugin, seen = new Set()) {
    if (!plugin || seen.has(plugin))
        return normPath(plugin?.path);
    seen.add(plugin);
    const anc = ownAncestorOf(plugin);
    if (anc) {
        const ancItem = await getItemByPath(anc);
        if (ancItem && isPluginItem(ancItem))
            return canonicalPluginKey(ancItem, seen);
    }
    return normPath(plugin.path);
}

/** Цепочка плагинов-предков по `ancestor` от дальнего к ближнему, включая сам плагин. */
export async function pluginAncestorChain(plugin) {
    const out = [];
    const seen = new Set();
    let cur = plugin;
    while (cur && !seen.has(cur)) {
        seen.add(cur);
        out.unshift(cur);
        const anc = ownAncestorOf(cur);
        if (!anc)
            break;
        const ancItem = await getItemByPath(anc);
        if (!ancItem || !isPluginItem(ancItem))
            break;
        cur = ancItem;
    }
    return out;
}

async function childrenOf(item) {
    if (!item)
        return [];
    try {
        const list = await Promise.resolve(item.children || item.items || []);
        return Array.isArray(list) ? list.filter(Boolean) : [];
    }
    catch {
        return [];
    }
}

/** Прямые плагины уровня: дети контейнера плагинов (`modulesContainer`) у корня, либо прямые дети проекта. */
async function listLevelPlugins(levelNode) {
    if (!levelNode)
        return [];
    const isRoot = isServerNode(levelNode);
    const out = [];
    const seen = new Set();
    const addKids = async (folder) => {
        for (const kid of await childrenOf(folder)) {
            if (!kid || seen.has(kid))
                continue;
            try {
                if (isPluginItem(kid)) {
                    seen.add(kid);
                    out.push(kid);
                }
            }
            catch { /* пропуск битого узла */ }
        }
    };
    for (const kid of await childrenOf(levelNode)) {
        if (!kid)
            continue;
        try {
            if (isPluginItem(kid)) {
                if (!seen.has(kid)) {
                    seen.add(kid);
                    out.push(kid);
                }
            }
            else if (isRoot) {
                // Контейнер плагинов определяем по его детям (без init — иначе возможен
                // взаимный вызов init контейнера и сбора его `~`).
                const sub = await childrenOf(kid);
                let hasPlugins = false;
                for (const s of sub) {
                    if (isPluginItem(s))
                        hasPlugins = true;
                }
                if (hasPlugins)
                    await addKids(kid);
                // Не оставляем кэш собственных детей контейнера: плагины могут появиться позже.
                try { kid.reset?.(undefined, { localOnly: true }); }
                catch { /* ignore */ }
            }
        }
        catch { /* ignore */ }
    }
    return out;
}

/** Ближайшая роль-предок точки (включая саму точку, если это роль). */
function nearestRole(node) {
    const seen = new Set();
    for (let cur = node; cur && !seen.has(cur); cur = cur.parent || cur.$parent) {
        seen.add(cur);
        if (cur === globalThis.WORK)
            break;
        if (isRoleNode(cur))
            return cur;
    }
    return null;
}

/** Собственные линки роли с диска (открытый `class.js` + `#system/class.js`), без init. */
async function readRoleOwnLinks(role) {
    const metaDir = role?.meta_folder?.real_dir;
    if (!metaDir)
        return [];
    let sec = {};
    for (const file of [path.join(metaDir, 'class.js'), path.join(metaDir, '#system', 'class.js')]) {
        if (!fs.existsSync(file))
            continue;
        try {
            const txt = await fsp.readFile(file, 'utf-8');
            const obj = await role.constructor.importScript(txt, `${role.path}/class.js`);
            if (obj && typeof obj === 'object' && obj['#security'] && typeof obj['#security'] === 'object')
                sec = { ...sec, ...obj['#security'] };
        }
        catch { /* битый слой — пропуск */ }
    }
    const { normalizeLinks } = await workplacesMod();
    return normalizeLinks(sec.LINKS);
}

/** Цепочка `LINKS` от верхней роли до данной (монотонное сужение), без init. */
async function roleLinksChainFromDisk(role) {
    const chain = [];
    const seen = new Set();
    let cur = role;
    while (cur && !seen.has(cur)) {
        seen.add(cur);
        if (!isRoleNode(cur))
            break;
        const links = await readRoleOwnLinks(cur);
        chain.unshift(links);
        cur = cur.$parent || cur.parent;
    }
    return chain;
}

async function pluginPathsForLinks(entry) {
    const out = new Set();
    const add = (p) => {
        const n = normPath(p);
        if (n)
            out.add(n);
    };
    add(entry.plugin?.path);
    add(entry.key);
    for (const p of await pluginAncestorChain(entry.plugin))
        add(p.path);
    return out;
}

async function isPluginDelegatedToRole(entry, linksChain) {
    if (!Array.isArray(linksChain) || !linksChain.length)
        return false;
    const { resolveLinkInChain } = await workplacesMod();
    for (const p of await pluginPathsForLinks(entry)) {
        const hit = resolveLinkInChain(linksChain, p);
        if (hit && !hit.denied && hit.access && hit.access !== 'none')
            return true;
    }
    return false;
}

/** Цепочка структурных уровней от корня WORK к точке: `[WORK, ...проекты]` (при наличии). */
function collectStructureLevels(node, root) {
    const levels = [];
    const seen = new Set();
    for (let cur = node; cur && !seen.has(cur); cur = cur.parent || cur.$parent) {
        seen.add(cur);
        if (cur === root) {
            levels.unshift(root);
            break;
        }
        try {
            if (isServerNode(cur))
                levels.unshift(cur);
            else if (isProjectNode(cur))
                levels.unshift(cur);
        }
        catch { /* ignore */ }
    }
    if (!levels.includes(root))
        levels.unshift(root);
    return levels;
}

function orderOf(plugin) {
    const v = ownFlag(plugin, 'order');
    const n = typeof v === 'number' ? v : Number(v);
    return Number.isFinite(n) ? n : 99;
}

/**
 * Активные для точки плагины в порядке от слабого к сильному:
 * уровень (`WORK` → родительские `$project` → текущий `$project`), затем `order` → `id`.
 * Копия плагина перекрывает оригинал по каноническому ключу; выключенная копия
 * исключает оригинал для данной точки.
 * @returns {Promise<Array<{ plugin: object, key: string, path: string, id: string, levelNode: object, levelIndex: number }>>}
 */
export async function activePluginsFor(node) {
    const root = globalThis.WORK;
    if (!node || !root || isInsidePlugin(node))
        return [];
    const levels = collectStructureLevels(node, root);
    const byKey = new Map();
    for (let li = 0; li < levels.length; li++) {
        const levelNode = levels[li];
        const candidates = await listLevelPlugins(levelNode);
        for (const plugin of candidates) {
            const key = await canonicalPluginKey(plugin);
            if (!key)
                continue;
            const disabled = await effectivePluginDisabled(plugin);
            if (disabled) {
                byKey.set(key, null);
                continue;
            }
            byKey.set(key, {
                plugin,
                key,
                path: normPath(plugin.path),
                id: String(plugin.id || ''),
                levelNode,
                levelPath: normPath(levelNode.path),
                levelIndex: li,
            });
        }
    }
    let entries = [];
    for (const val of byKey.values()) {
        if (val)
            entries.push(val);
    }
    entries.sort((a, b) => (a.levelIndex - b.levelIndex)
        || (orderOf(a.plugin) - orderOf(b.plugin))
        || a.id.localeCompare(b.id, 'ru'));

    const role = nearestRole(node);
    if (role) {
        const linksChain = await roleLinksChainFromDisk(role);
        const filtered = [];
        for (const entry of entries) {
            if (ownFlag(entry.plugin, 'allowAllUsers') === true) {
                filtered.push(entry);
                continue;
            }
            if (await isPluginDelegatedToRole(entry, linksChain))
                filtered.push(entry);
        }
        entries = filtered;
    }
    return entries;
}

/** Найти активный для точки плагин по id, WORK-пути или ключу оригинала. */
export async function getActivePlugin(node, ref) {
    const wanted = String(ref || '').trim();
    if (!wanted)
        return null;
    const normWanted = normPath(wanted);
    const origId = normWanted.split('/').filter(Boolean).pop() || '';
    const entries = await activePluginsFor(node);
    for (const entry of entries) {
        const keyId = String(entry.key || '').split('/').filter(Boolean).pop() || '';
        if (entry.id === wanted || entry.path === normWanted || entry.key === normWanted
            || normPath(entry.path) === normWanted || normPath(entry.id) === normWanted
            || (origId && keyId === origId))
            return entry.plugin;
    }
    return null;
}

/**
 * Слои `$folder` активных плагинов, относящихся к уровню `levelNode` (часть `_tilde_layers`).
 * Использует переданные колбэки `_tilde_layers` (`collectOwnBranch`, `resolveAncChain`),
 * чтобы не дублировать логику обхода веток `$folder`.
 */
export async function pluginFoldersForLevel(target, levelNode, steps, { collectOwnBranch } = {}) {
    if (!target || !levelNode || isInsidePlugin(target) || typeof collectOwnBranch !== 'function')
        return [];
    const entries = await activePluginsFor(target);
    const wantedLevel = normPath(levelNode.path);
    const mine = entries.filter(e => e.levelPath === wantedLevel);
    const out = [];
    for (const entry of mine) {
        for (const p of await pluginAncestorChain(entry.plugin))
            out.push(...await collectOwnBranch(p, steps));
    }
    return out;
}
