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
 *  - плагины включаются на уровне `/PLUGINS`, `$project` и контейнера пользователей (`usersContainer`);
 *    все дочерние `$role` наследуют активные плагины своего проекта, а все `$user` — активные
 *    плагины контейнера пользователей автоматически, а `LINKS` разграничивают доступ к рабочим классам;
 *  - сам экземпляр `$plugin` получает слои соседних активных плагинов через `~` (кроме себя),
 *    но внутрь пакета плагина (метапапка и шаблонные ветки) слои не заходят — защита от циклов.
 *
 * Кэширование:
 *  - собственные свойства `class.js` читаются через единый `mtime`-кэш `scaffold.js`;
 *  - список плагинов уровня кэшируется по каталогу уровня и `mtime` контейнеров/плагинов;
 *  - `activePluginsFor` кэшируется по структурному контексту (уровни + роль) и
 *    инвалидируется версией слоёв (`pluginLayersVersion`) и `mtime` файлов/каталогов;
 *  - `LINKS` ролей читаются с диска/компилируются один раз на неизменённый `class.js`.
 *
 * Модуль не импортирует `folder.js`/`class.js` (только `fs`, `path`, `scaffold` и лениво `access/*`),
 * чтобы не создавать циклических зависимостей ядра.
 */
import * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import path from 'node:path';
import { isModuleType } from './module-status.js';
import { readMetaClassPropsSync, readOwnAncestorSync, readTypePropSync, rootClassBranchSync, roleMetaNameSync } from './scaffold.js';

let _layersVersion = 1;
let _linksMod = null;
let _workplacesMod = null;
let _typePropCache = new Map();
let _roleNameCache = { dir: '', name: '' };

const _levelPluginsCache = new Map();
const _activePluginsCache = new Map();
const _roleOwnLinksCache = new Map();
const _roleChainCache = new Map();
let _cacheWork = null;
let _cacheRoot = '';

function clearPluginCaches() {
    _levelPluginsCache.clear();
    _activePluginsCache.clear();
    _roleOwnLinksCache.clear();
    _roleChainCache.clear();
}

function ensureCacheScope() {
    const work = globalThis.WORK || null;
    const root = rootDirOf();
    if (work !== _cacheWork || root !== _cacheRoot) {
        _cacheWork = work;
        _cacheRoot = root;
        clearPluginCaches();
        _typePropCache = new Map();
        _roleNameCache = { dir: '', name: '' };
    }
}

/** Увеличить версию слоёв плагинов (инвалидация кэша `_tilde_layers` и типов). */
export function bumpPluginLayersVersion() {
    _layersVersion++;
    _typePropCache = new Map();
    _roleNameCache = { dir: '', name: '' };
    clearPluginCaches();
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

function joinWorkPath(basePath, rel) {
    const b = normPath(basePath || '');
    const r = String(rel || '').replace(/^\/+|\/+$/g, '');
    if (!r)
        return b || '/';
    if (!b || b === '/')
        return '/' + r;
    return b + '/' + r;
}

/** Узел WORK по пути без вызова init (лёгкий обход `_get_next_item`). */
async function getNodeByWorkPath(p) {
    const root = globalThis.WORK;
    const np = normPath(p);
    if (!root || !np)
        return null;
    const segs = np.split('/').filter(Boolean);
    let cur = root;
    for (const seg of segs) {
        if (!cur)
            return null;
        let next = null;
        try {
            next = typeof cur._get_next_item === 'function' ? await cur._get_next_item(seg) : null;
        }
        catch { next = null; }
        if (!next) {
            try {
                const kids = (await Promise.resolve(cur.children || [])) || [];
                next = kids.find(k => k?.id === seg) || null;
            }
            catch { next = null; }
        }
        if (!next)
            return null;
        cur = next;
    }
    return cur;
}

async function getItemByPath(p) {
    return getNodeByWorkPath(p);
}

function rootDirOf() {
    return globalThis.WORK?.real_dir || process.cwd();
}

function dirStatSig(absDir) {
    if (!absDir)
        return '-';
    try {
        const st = fs.statSync(absDir);
        return st.isDirectory() ? String(st.mtimeMs) : '-';
    }
    catch {
        return '-';
    }
}

function fileStatSig(absFile) {
    if (!absFile)
        return '-';
    try {
        const st = fs.statSync(absFile);
        return st.isFile() ? `${st.mtimeMs}:${st.size}` : '-';
    }
    catch {
        return '-';
    }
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

/** Корневой контейнер пользователей (`usersContainer: true`) — точка установки пользовательских плагинов. */
export function isUsersContainerNode(item) {
    if (!item)
        return false;
    try {
        return item.DATA?.usersContainer === true || typeProp(item.type, 'usersContainer') === true;
    }
    catch {
        return false;
    }
}

/** Корневой плагин-библиотека (лежит в контейнере модулей, например /PLUGINS/<id>). */
export function isRootLibraryPlugin(item) {
    if (!item || !isPluginItem(item))
        return false;
    const parent = item.parent || item.$parent;
    if (!parent)
        return false;
    try {
        if (parent.DATA?.modulesContainer === true)
            return true;
        const props = propsOfNode(parent);
        return props?.modulesContainer === true;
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

/**
 * Узел находится строго внутри пакета плагина (метапапка, шаблонные ветки `$folder/...`),
 * но не сам экземпляр `$plugin`: его ветка `$folder` видна потомкам точки установки,
 * а соседние плагины действуют на сам экземпляр по штатному `~`, не заходя внутрь пакета.
 */
export function isInsidePluginPackage(item) {
    if (!item)
        return false;
    const parent = item.parent || item.$parent || null;
    return Boolean(parent) && isInsidePlugin(parent);
}

/** Прочитать собственное поле `ancestor` из `<metaRealDir>/class.js` без init. */
export { readOwnAncestorSync };

/** Собственное объявление `ancestor` плагина (без учёта наследования через `~`). */
export function ownAncestorOf(item) {
    const metaDir = item?.meta_folder?.real_dir
        || (item?.real_dir && item?.type ? path.join(item.real_dir, item.type) : '');
    return readOwnAncestorSync(metaDir);
}

function metaDirOfNode(item) {
    return item?.meta_folder?.real_dir
        || (item?.real_dir && item?.type ? path.join(item.real_dir, item.type) : '');
}

function propsOfNode(item) {
    return readMetaClassPropsSync(metaDirOfNode(item));
}

/**
 * Деактивация экземпляра плагина: собственный `disabled` из его `class.js`.
 * Копия в проекте — отдельный экземпляр: без собственного `disabled` она включена
 * (оригинал в `/PLUGINS` может быть выключен как «спящая библиотека»).
 */
export async function effectivePluginDisabled(plugin) {
    if (!plugin)
        return false;
    const props = propsOfNode(plugin);
    if (props.allowDisable === false)
        return false;
    return props.disabled === true;
}

/** Прочитать простое скалярное свойство из собственного `class.js` плагина без его `init`. */
function ownFlag(plugin, key) {
    if (!plugin)
        return undefined;
    const props = propsOfNode(plugin);
    const own = key === 'order' ? props.order : props[key];
    if (props.exists) {
        if (own !== undefined)
            return own;
        // У копии с `ancestor` незаданное собственное поле может наследоваться
        // от оригинала (в уже собранных DATA); без ancestor собственный слой — истина.
        if (!props.ancestor)
            return undefined;
    }
    const data = plugin.DATA;
    if (data && Object.prototype.hasOwnProperty.call(data, key))
        return data[key];
    return own;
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

function listSubDirs(absDir) {
    let entries = [];
    try {
        entries = fs.readdirSync(absDir, { withFileTypes: true });
    }
    catch {
        return [];
    }
    const out = [];
    for (const e of entries) {
        if (!e?.name || e.name[0] === '.' || e.name[0] === '#')
            continue;
        try {
            if (e.isDirectory() || (e.isSymbolicLink() && fs.statSync(path.join(absDir, e.name)).isDirectory()))
                out.push(e.name);
        }
        catch { /* битый/недоступный элемент */ }
    }
    return out;
}

/** Прямые метапапки WORK-класса (`$*`, кроме `$folder`/`$file`). */
function metaDirsOf(absDir) {
    let entries = [];
    try {
        entries = fs.readdirSync(absDir, { withFileTypes: true });
    }
    catch {
        return [];
    }
    const out = [];
    for (const e of entries) {
        if (!e?.isDirectory() || e.name[0] !== '$' || e.name === '$folder' || e.name === '$file')
            continue;
        out.push({ name: e.name, abs: path.join(absDir, e.name) });
    }
    return out;
}

/** Метапапка плагина среди прямых `$`-подпапок каталога. */
function findPluginMetaDirSync(absDir) {
    for (const md of metaDirsOf(absDir)) {
        if (!isModuleType(md.name))
            continue;
        if (typeProp(md.name, 'allowDisable') === false)
            continue;
        return md;
    }
    return null;
}

function dirsSignature(watched) {
    return watched.map(d => dirStatSig(d)).join('|');
}

function scanRootLevel(rootDir) {
    const items = [];
    const watched = [rootDir];
    for (const topName of listSubDirs(rootDir)) {
        if (topName[0] === '$')
            continue;
        const topDir = path.join(rootDir, topName);
        watched.push(topDir);
        const metaDirs = metaDirsOf(topDir);
        let isContainer = false;
        for (const md of metaDirs) {
            if (readMetaClassPropsSync(md.abs).modulesContainer === true) {
                isContainer = true;
                break;
            }
        }
        if (!isContainer) {
            // WORK-класс без modulesContainer (PROJECTS/MODELS/USERS/NODES) не является
            // контейнером плагинов. Папка без WORK-метапапки допускается как «голый»
            // контейнер (например, минимальная фикстура /PLUGINS без $domain) — но
            // проверяем только небольшие каталоги, чтобы не сканировать node_modules.
            if (metaDirs.length)
                continue;
            const subs = listSubDirs(topDir).filter(n => n[0] !== '$');
            if (!subs.length || subs.length > 40)
                continue;
            const found = [];
            for (const sub of subs) {
                const pluginDir = path.join(topDir, sub);
                const pm = findPluginMetaDirSync(pluginDir);
                if (pm)
                    found.push({ sub, pluginDir, pm });
            }
            if (!found.length)
                continue;
            for (const { sub, pluginDir, pm } of found) {
                watched.push(pluginDir);
                items.push({
                    pluginPath: '/' + topName + '/' + sub,
                    pluginDir,
                    metaDir: pm.abs,
                    metaName: pm.name,
                    containerName: topName,
                    containerDir: topDir,
                });
            }
            continue;
        }
        for (const sub of listSubDirs(topDir)) {
            if (sub[0] === '$')
                continue;
            const pluginDir = path.join(topDir, sub);
            const pm = findPluginMetaDirSync(pluginDir);
            if (!pm)
                continue;
            watched.push(pluginDir);
            items.push({
                pluginPath: '/' + topName + '/' + sub,
                pluginDir,
                metaDir: pm.abs,
                metaName: pm.name,
                containerName: topName,
                containerDir: topDir,
            });
        }
    }
    return { items, watched, levelDir: rootDir, kind: 'root' };
}

function scanProjectLevel(levelNode, levelDir) {
    const items = [];
    const watched = [levelDir];
    for (const sub of listSubDirs(levelDir)) {
        if (sub[0] === '$')
            continue;
        const pluginDir = path.join(levelDir, sub);
        const pm = findPluginMetaDirSync(pluginDir);
        if (!pm)
            continue;
        watched.push(pluginDir);
        items.push({
            pluginPath: joinWorkPath(levelNode.path, sub),
            pluginDir,
            metaDir: pm.abs,
            metaName: pm.name,
        });
    }
    return { items, watched, levelDir, kind: 'project' };
}

async function scanLevelFallback(levelNode) {
    const items = [];
    const addKid = (kid) => {
        if (!kid || !isPluginItem(kid))
            return;
        const mp = normPath(kid.path) || normPath(path.relative(rootDirOf(), kid.real_dir || ''));
        if (!mp)
            return;
        items.push({
            pluginPath: mp,
            pluginDir: kid.real_dir || '',
            metaDir: kid.meta_folder?.real_dir || '',
            metaName: kid.type,
            node: kid,
        });
    };
    const kids = await childrenOf(levelNode);
    if (isServerNode(levelNode)) {
        for (const kid of kids) {
            if (isPluginItem(kid)) {
                addKid(kid);
                continue;
            }
            for (const s of await childrenOf(kid)) {
                if (isPluginItem(s)) {
                    addKid(s);
                    continue;
                }
                for (const ss of await childrenOf(s))
                    addKid(ss);
            }
        }
    }
    else {
        for (const kid of kids)
            addKid(kid);
    }
    return { items, watched: [], levelDir: '', kind: 'fallback' };
}

function levelCacheKey(levelNode) {
    const root = globalThis.WORK;
    if (levelNode === root || (!levelNode?.parent && isServerNode(levelNode)))
        return '__root__';
    return normPath(levelNode?.path) || normPath(path.relative(rootDirOf(), levelNode?.real_dir || '')) || levelNode?.real_dir || '';
}

async function getLevelPluginsSnapshot(levelNode) {
    ensureCacheScope();
    const key = levelCacheKey(levelNode);
    const isRoot = key === '__root__';
    const levelDir = isRoot ? rootDirOf() : (levelNode?.real_dir || '');
    const fallback = !levelDir || !fs.existsSync(levelDir);
    if (fallback) {
        const hit = _levelPluginsCache.get(key);
        if (hit && hit.fallback)
            return hit;
        const snap = await scanLevelFallback(levelNode);
        snap.fallback = true;
        snap.sig = 'fallback';
        _levelPluginsCache.set(key, snap);
        return snap;
    }
    const hit = _levelPluginsCache.get(key);
    if (hit && !hit.fallback && hit.levelDir === levelDir && dirsSignature(hit.watched) === hit.sig)
        return hit;
    const snap = isRoot ? scanRootLevel(levelDir) : scanProjectLevel(levelNode, levelDir);
    snap.sig = dirsSignature(snap.watched);
    _levelPluginsCache.set(key, snap);
    return snap;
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

function roleMetaDir(role) {
    return role?.meta_folder?.real_dir || '';
}

function roleFilesSig(role) {
    const metaDir = roleMetaDir(role);
    if (!metaDir)
        return '';
    return fileStatSig(path.join(metaDir, 'class.js')) + '+' + fileStatSig(path.join(metaDir, '#system', 'class.js'));
}

/** Собственные линки роли с диска (открытый `class.js` + `#system/class.js`), без init. */
async function readRoleOwnLinks(role) {
    ensureCacheScope();
    const metaDir = roleMetaDir(role);
    if (!metaDir)
        return [];
    const sig = roleFilesSig(role);
    const hit = _roleOwnLinksCache.get(metaDir);
    if (hit && hit.sig === sig)
        return hit.links;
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
    const links = normalizeLinks(sec.LINKS);
    _roleOwnLinksCache.set(metaDir, { sig, links });
    return links;
}

function roleChainRoles(role) {
    const chain = [];
    const seen = new Set();
    let cur = role;
    while (cur && !seen.has(cur)) {
        seen.add(cur);
        if (!isRoleNode(cur))
            break;
        chain.unshift(cur);
        cur = cur.$parent || cur.parent;
    }
    return chain;
}

/** Цепочка `LINKS` от верхней роли до данной (монотонное сужение), без init. */
async function roleLinksChainFromDisk(role) {
    ensureCacheScope();
    const roles = roleChainRoles(role);
    if (!roles.length)
        return [];
    const key = roles.map(r => normPath(r.path) || r.real_dir || roleMetaDir(r)).join('|');
    const sig = roles.map(r => roleFilesSig(r)).join('~');
    const hit = _roleChainCache.get(key);
    if (hit && hit.sig === sig)
        return hit.links;
    const links = [];
    for (const r of roles)
        links.push(await readRoleOwnLinks(r));
    _roleChainCache.set(key, { sig, links });
    return links;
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

/** Цепочка структурных уровней от корня WORK к точке: `[WORK, ...проекты, контейнер пользователей]` (при наличии). */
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
            else if (isUsersContainerNode(cur))
                levels.unshift(cur);
        }
        catch { /* ignore */ }
    }
    if (!levels.includes(root))
        levels.unshift(root);
    return levels;
}

/** Применимы ли слои активных плагинов к этой точке (структурная точка или её потомок). */
export function isPluginLayersTarget(node) {
    if (!node || !globalThis.WORK || isInsidePluginPackage(node))
        return false;
    try {
        if (isServerNode(node) || isProjectNode(node) || isRoleNode(node) || isUserNode(node) || isUsersContainerNode(node) || isPluginItem(node))
            return true;
        for (let par = node.$parent; par; par = par.$parent) {
            if (isServerNode(par) || isProjectNode(par) || isRoleNode(par) || isUserNode(par) || isUsersContainerNode(par))
                return true;
        }
    }
    catch { /* ignore */ }
    return false;
}

function orderOf(plugin) {
    const v = ownFlag(plugin, 'order');
    const n = typeof v === 'number' ? v : Number(v);
    return Number.isFinite(n) ? n : 99;
}

async function resolvePluginNode(levelNode, item) {
    if (item.node)
        return item.node;
    let node = await getNodeByWorkPath(item.pluginPath);
    if (node)
        return node;
    // Внешнее изменение состава плагинов при закэшированных `_own_files` контейнера:
    // сбрасываем локальный кэш только этого контейнера/уровня (один раз на изменение).
    try {
        let owner = null;
        if (item.containerName)
            owner = await getNodeByWorkPath('/' + item.containerName);
        if (!owner && item.containerName)
            owner = globalThis.WORK;
        if (!owner)
            owner = levelNode;
        owner?.reset?.(undefined, { localOnly: true });
    }
    catch { /* ignore */ }
    node = await getNodeByWorkPath(item.pluginPath);
    return node || null;
}

/**
 * Состояние активных плагинов точки: `{ sig, entries }`.
 * `sig` — подпись слоёв (уровни, mtime class.js плагинов, LINKS ролей) для кэша `_tilde_layers`.
 */
export async function activePluginsStateFor(node) {
    const root = globalThis.WORK;
    if (!node || !root || !isPluginLayersTarget(node))
        return { sig: '', entries: [] };
    ensureCacheScope();
    const levels = collectStructureLevels(node, root);
    const snapshots = [];
    const sigParts = [];
    for (const levelNode of levels) {
        const snap = await getLevelPluginsSnapshot(levelNode);
        snapshots.push({ levelNode, snap });
        sigParts.push(snap.sig);
        for (const item of snap.items) {
            const props = readMetaClassPropsSync(item.metaDir);
            sigParts.push(`${item.pluginPath}:${props.sig}:${props.ancestor || ''}`);
        }
    }
    const sig = sigParts.join('|');
    const cacheKey = levels.map(l => levelCacheKey(l)).join('||');
    const hit = _activePluginsCache.get(cacheKey);
    if (hit && hit.sig === sig)
        return hit.state;

    const byKey = new Map();
    for (let li = 0; li < snapshots.length; li++) {
        const { levelNode, snap } = snapshots[li];
        for (const item of snap.items) {
            const plugin = await resolvePluginNode(levelNode, item);
            if (!plugin || !isPluginItem(plugin))
                continue;
            const key = await canonicalPluginKey(plugin);
            if (!key)
                continue;
            if (await effectivePluginDisabled(plugin)) {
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

    const state = { sig, entries };
    _activePluginsCache.set(cacheKey, { sig, state });
    return state;
}

/**
 * Активные для точки плагины в порядке от слабого к сильному:
 * уровень (`WORK` → родительские `$project` → текущий `$project`), затем `order` → `id`.
 * Копия плагина перекрывает оригинал по каноническому ключу; выключенная копия
 * исключает оригинал для данной точки.
 * @returns {Promise<Array<{ plugin: object, key: string, path: string, id: string, levelNode: object, levelIndex: number }>>}
 */
export async function activePluginsFor(node) {
    return (await activePluginsStateFor(node)).entries;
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
 * Использует переданные колбэки `_tilde_layers` (`collectOwnBranch`), чтобы не дублировать
 * логику обхода веток `$folder`.
 */
export async function pluginFoldersForLevel(target, levelNode, steps, { collectOwnBranch, activeEntries, onFolder } = {}) {
    if (!target || !levelNode || isInsidePluginPackage(target) || typeof collectOwnBranch !== 'function')
        return [];
    const entries = Array.isArray(activeEntries) ? activeEntries : await activePluginsFor(target);
    const wantedLevel = normPath(levelNode.path);
    const mine = entries.filter(e => e.levelNode === levelNode || e.levelPath === wantedLevel);
    const out = [];
    for (const entry of mine) {
        for (const p of await pluginAncestorChain(entry.plugin)) {
            // Собственный экземпляр уже собирает свои ветки через collectPluginOwnBranches;
            // здесь — только слои соседних активных плагинов точки установки.
            if (p === target)
                continue;
            const own = await collectOwnBranch(p, steps);
            for (const folder of own) {
                if (typeof onFolder === 'function')
                    onFolder(folder, { plugin: p, entry });
                out.push(folder);
            }
        }
    }
    return out;
}
