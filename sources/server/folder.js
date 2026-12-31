import * as fs from "node:fs";
import * as fsp from "node:fs/promises";
import { AsyncLocalStorage } from "node:async_hooks";
import path from "node:path";
import { $item } from '../core.js';
import { DOMParser } from 'linkedom';
import { FS } from './index.js';
import { buildAiSchema, parseJSDocFromSource } from '../modules/ai-schema.js';
import { safeNodeName, safeRelPath, isPlainName, assertInside } from './safe-node-name.js';
import { isUpload } from './upload-mark.js';
import { DEV_MODE } from '../host/config.js';
import { sendWsRaw } from '../host/ws-send.js';
import { metricsInc, metricsTiming } from '../host/metrics.js';
import { assertNotMemory } from './memory-mark.js';
import { markClassesDirty, classObjectCount } from '../data/api.js';
import { MERGE } from '../host/babel-merge.js';
import { isModuleType } from './class/module-status.js';
import { roleMetaNameSync, readOwnAncestorSync, readMetaClassPropsSync, resetScaffoldCaches } from './class/scaffold.js';
import { activePluginsStateFor, effectivePluginDisabled, isInsidePlugin, isPluginItem, isPluginLayersTarget, isProjectNode, isRoleNode, isServerNode, isUserNode, isUsersContainerNode, pluginFoldersForLevel, pluginLayersVersion, resetPluginLayersCache } from './class/plugin-layers.js';
import {
    nextClassVersion,
    inspectTopLevelVersion,
    patchTopLevelVersion,
    readClassVersionFromDiskSync,
    findOwningClassForMetaChange,
} from './class/version.js';

function readOwnTypeRefsSync(metaRealDir) {
    return readMetaClassPropsSync(metaRealDir).typeRefs || [];
}

/** Происхождение слоя `~`: шаблонная ветка активного плагина (`plugin-template`) и её `pluginPath`. */
const LAYER_PROVENANCE = new WeakMap();

/** Сырой объект за реактивным прокси — для сравнения идентичности в обходах наследования. */
export function inheritRaw(node) {
    try {
        return node?.[R]?.target || node;
    }
    catch {
        return node;
    }
}

const _inheritCycleWarned = new Set();

/** Однократный (до 64 записей) лог цикла inherit_ancestor вместо зависания. */
export function warnInheritCycle(where, start, node) {
    const startLabel = start?.path || start?.id || '';
    const nodeLabel = node?.path || node?.id || '';
    const key = `${where}|${startLabel}|${nodeLabel}`;
    if (_inheritCycleWarned.has(key) || _inheritCycleWarned.size >= 64)
        return;
    _inheritCycleWarned.add(key);
    console.warn(`[WORK][inherit] цикл inherit_ancestor (${where}): ${startLabel} -> ${nodeLabel}`);
}

export async function nextInheritAncestor(node) {
    let next = null;
    try {
        next = await node.inherit_ancestor;
    }
    catch {
        next = null;
    }
    if (!next || Reactor.equal(next, node))
        return null;
    return next;
}

/** Контекст рекурсии _children по inherit_ancestor (защита от цикла). */
const inheritChildrenStorage = new AsyncLocalStorage();
/** Контекст вычисления геттера inherit_ancestor (защита от цикла в цепочке предков). */
const inheritAncestorStorage = new AsyncLocalStorage();

function markPluginLayerOrigin(folder, plugin) {
    if (!folder || typeof folder !== 'object')
        return;
    LAYER_PROVENANCE.set(folder, {
        kind: 'plugin-template',
        pluginPath: String(plugin?.path || ''),
    });
}

function layerOriginOf(node) {
    const seen = new Set();
    const queue = [node];
    let hops = 0;
    while (queue.length && hops < 48) {
        const cur = queue.shift();
        hops++;
        if (!cur || typeof cur !== 'object' || seen.has(cur))
            continue;
        seen.add(cur);
        const origin = LAYER_PROVENANCE.get(cur);
        if (origin)
            return origin;
        if (cur.parent)
            queue.push(cur.parent);
        if (cur.inherit_source)
            queue.push(cur.inherit_source);
        if (cur.real_source)
            queue.push(cur.real_source);
    }
    return null;
}

/** Узел принадлежит шаблонному слою активного плагина (`plugin-template`). */
function isPluginTemplateNode(node) {
    return layerOriginOf(node)?.kind === 'plugin-template';
}

/**
 * Сброс кэшей сборки class.js (mergeFiles/merges, попарные merge, послойные скрипты типов).
 * Живые инстансы обновляются через reset() в save_file; это — чтобы следующий
 * load/import/tilde собрал слои из новых файлов, а не из закэшированного merge.
 */
export function resetMergeCaches(opts = {}) {
    resetPluginLayersCache();
    resetScaffoldCaches();
    try {
        const S = globalThis.$server;
        if (S) {
            const files = opts && Object.prototype.hasOwnProperty.call(opts, 'files')
                ? opts.files
                : null;
            if (typeof S.invalidateMergeCaches === 'function')
                S.invalidateMergeCaches(files);
            else {
                S.merges = {};
                if (S.__merge_pairs__ instanceof Map) {
                    if (typeof S.clearMergeCache === 'function')
                        S.clearMergeCache(S.__merge_pairs__);
                    else {
                        S.__merge_pairs__.clear();
                        S.__merge_pairs__.__weights?.clear?.();
                        S.__merge_pairs__.__weight = 0;
                    }
                }
            }
        }
    }
    catch { /* кэши пересоберутся лениво */ }
    try {
        FS.$file.__ext_scripts__ = Object.create(null);
        FS.$file.__type_data__ = Object.create(null);
    }
    catch { /* кэши пересоберутся лениво */ }
    import('./class/create-helpers.js').then(m => m.resetCreateHelpersCache?.()).catch(() => {});
    markClassesDirty();
    // `_tilde_layers` и `type_chain` инвалидируются через pluginLayersVersion() за O(1):
    // рекурсивный обход всего дерева в памяти здесь не нужен.
}

/**
 * Подписка сокета (путь запроса клиента) затронута сбросом элемента `key`:
 * сам элемент (`/X`) или его собственное свойство-список (`/X/@items`). Потомков (`/X/Y/@items`)
 * сброс X не меняет — им придёт своё событие; раньше уведомлялись все по префиксу и
 * клиенты перезапрашивали деревья целиком.
 */
export function isSubscribedTo(event, key) {
    if (event === key)
        return true;
    if (!event.startsWith(key + '/@'))
        return false;
    return !event.slice(key.length + 2).includes('/');
}

/** RAG-модуль грузится лениво: ядро не тянет модель/БД, пока поиск не нужен. */
const loadRag = () => import('../modules/rag/index.js').then(m => m.RAG);

export class $folder extends $item{
    static sourceUrl = import.meta.url;
    static safeNodeName = safeNodeName;
    static PATH_STEP = {
        EMPTY: 'empty',
        TILDE: 'tilde',
        PROP: 'prop',
        WILDCARD: 'wildcard',
        CURRENT: 'current',
        NAME: 'name',
    };
    static inherit(source, parent) {
        let item = parent.__items__[source.id];
        if (!item) {
            item = parent.__items__[source.id] = new source.constructor(source[R].__data__, parent);
            item.id = source.id;
            item.inherit_source = source;
        }
        return item;
    }

    /**
     * Импорты с WORK-путём (`/…`) или относительным путём (`./…`, `../…`) — браузерные;
     * при чтении метаданных `class.js` на сервере из `data:` URL они не резолвятся,
     * поэтому заменяются на пустые заглушки (импорты `node:*` и пакеты npm сохраняются).
     */
    static stripAbsoluteImports(script) {
        return String(script || '')
            // import '...'
            .replace(/^\s*import\s+(['"])(?:\.{1,2}\/|\/)[^'"]+\1\s*;?\s*$/gm, '')
            // import * as ns from '...'
            .replace(/^\s*import\s+\*\s+as\s+([A-Za-z_$][\w$]*)\s+from\s+(['"])(?:\.{1,2}\/|\/)[^'"]+\2\s*;?\s*$/gm, 'const $1 = {};')
            // import Def, { a, b as c } from '...'
            .replace(/^\s*import\s+([A-Za-z_$][\w$]*)\s*,\s*\{([\s\S]*?)\}\s*from\s+(['"])(?:\.{1,2}\/|\/)[^'"]+\3\s*;?\s*$/gm, (_, def, named) => {
                const vars = named.split(',').map(s => s.trim()).filter(Boolean).map(s => {
                    const parts = s.split(/\s+as\s+/);
                    return (parts[1] || parts[0]).trim();
                }).filter(Boolean);
                return `const ${def} = {}${vars.length ? ', ' + vars.map(v => `${v} = undefined`).join(', ') : ''};`;
            })
            // import { a, b as c } from '...'
            .replace(/^\s*import\s+\{([\s\S]*?)\}\s*from\s+(['"])(?:\.{1,2}\/|\/)[^'"]+\2\s*;?\s*$/gm, (_, named) => {
                const vars = named.split(',').map(s => s.trim()).filter(Boolean).map(s => {
                    const parts = s.split(/\s+as\s+/);
                    return (parts[1] || parts[0]).trim();
                }).filter(Boolean);
                return vars.length ? `const ${vars.map(v => `${v} = undefined`).join(', ')};` : '';
            })
            // import Def from '...'
            .replace(/^\s*import\s+([A-Za-z_$][\w$]*)\s+from\s+(['"])(?:\.{1,2}\/|\/)[^'"]+\2\s*;?\s*$/gm, 'const $1 = {};');
    }

    static __script_cache__ = new Map();

    /**
     * Скомпилировать исходник class.js.
     * Быстрый путь — `new Function` (обычный `export default …` без статических import/export):
     * результат GC-able, как только вытеснен из __script_cache__. `data:`-URL import оставлен
     * только для кода со статическими import/export — Node кэширует такие ES-модули НАВСЕГДА
     * и не выгружает: массовые уникальные скрипты давали неограниченный рост heap.
     */
    static _compileScriptSource(clean, sourceUrl) {
        const safeSrc = sourceUrl ? String(sourceUrl).replace(/[\r\n]/g, '').replace(/^\/+/, '') : '';
        // Быстрый путь определяем по AST (а не regex): в class.js бывают шаблоны/комментарии
        // со строкой «export default», а также `export default{` без пробела.
        if (!/\bimport\.meta\b/.test(clean)) {
            try {
                const ast = MERGE.parseScriptAst(clean);
                const body = ast?.program?.body || [];
                const hasNonDefaultEsm = body.some(n => n.type === 'ImportDeclaration' || n.type === 'ExportNamedDeclaration' || n.type === 'ExportAllDeclaration');
                const defaults = body.filter(n => n.type === 'ExportDefaultDeclaration');
                if (!hasNonDefaultEsm && defaults.length === 1) {
                    const decl = defaults[0];
                    const exprStart = decl.declaration?.start;
                    if (typeof decl.start === 'number' && typeof exprStart === 'number' && exprStart >= decl.start) {
                        const code = clean.slice(0, decl.start) + 'return ' + clean.slice(exprStart);
                        const suffix = safeSrc ? `\n//# sourceURL=work://${safeSrc}` : '';
                        // 'use strict' — как в ESM: top-level this === undefined, неявные глобалы запрещены.
                        const fn = new Function(`'use strict';\nreturn (async () => {\n${code}\n})()${suffix}`);
                        return Promise.resolve().then(() => fn());
                    }
                }
            }
            catch { /* не парсится как модуль — пробуем data:-URL как раньше */ }
        }
        let code = clean;
        if (safeSrc)
            code += `\n//# sourceURL=work://${safeSrc}`;
        const b64 = Buffer.from(code, 'utf-8').toString('base64');
        return import('data:text/javascript;base64,' + b64).then(module => module.default || module);
    }

    static async importScript(script, sourceUrl = '') {
        globalThis.ODA ??= () => {};
        globalThis.customElements ??= { get: () => undefined, define: () => {} };
        const clean = this.stripAbsoluteImports(script);
        let protoPromise = this.__script_cache__.get(clean);
        if (!protoPromise) {
            protoPromise = this._compileScriptSource(clean, sourceUrl).catch(err => {
                console.error(err, clean);
                return null;
            });
            if (this.__script_cache__.size >= 512) {
                const oldest = this.__script_cache__.keys().next().value;
                if (oldest !== undefined)
                    this.__script_cache__.delete(oldest);
            }
            this.__script_cache__.set(clean, protoPromise);
        }
        const proto = await protoPromise;
        if (!proto || typeof proto !== 'object')
            return proto;
        return Object.defineProperties({}, Object.getOwnPropertyDescriptors(proto));
    }

    GET = 'info';
    POST = 'save_file';
    DELETE = 'delete';
    __items__ = {};
    tildes = [];
    scripts = [];
    parent = null;
    #manifestCache = Object.create(null);
    /**
     * Получить манифест PWA для текущего элемента.
     * @param {object} [params]
     * @param {string} [params.handler_path] Путь handler страницы (по умолчанию explorer)
     * @returns {Promise<object>} Объект манифеста
     */
    manifest({ handler_path }) {
        handler_path ??= '/~/handlers/pages/explorer/';
        return this.#manifestCache[handler_path] ??= WORK.get_item('/sources/manifest.json').then(async manifest => {
            manifest = await manifest.load();
            manifest = JSON.parse(manifest);
            manifest.start_url = this.path ? `${this.path}${handler_path}` : handler_path;
            manifest.name = this.short;
            manifest.short_name = this.label;
            manifest.icons.forEach(o => {
                o.src = `${this.path}/~/icon.png`;
                o.type = 'image/png';
                o.purpose = 'any';
            });
            return manifest;
        });
    }
    /**
     * Загрузить содержимое папки (заготовка; для $class — class.js).
     * @param {object} [params]
     * @returns {Promise<*>} Данные загрузки
     */
    load(params){
        // todo сделать загрузку папки, возможно в виде архива
    }
    /**
     * Единственная точка сборки DATA элемента из цепочки class.js (слой 2).
     * Кэшируется на экземпляре ([R].cache), сбрасывается через reset().
     * get_item гарантирует await init для каждого найденного элемента —
     * элемент "рождается пропатченным".
     */
    /**
     * Сборка DATA из цепочки class.js.
     * Обычные папки без типа — без init.
     * Типизаторы `$file/$ext`: mergeFiles по real_dir
     *   `$data/class.js` → `$ext/class.js` (inherit_ancestor) → own overlay.
     * Own overlay без inherit_source (физический class.js) иначе теряет icon/label прототипа.
     * Без inherit(..., this): у всех слоёв id `class.js`, inherit схлопнет в один слот.
     * `$class` / `$handler` / `$method` — merge из tilde.
     * `$class`: затем `$method` из `~/methods/*` (и `$method`-дети прикладной `~/ai`)
     * как `item.prompt(params)`. `$file` — только overlay расширения, без `$method`.
     */
    get init(){
        if(this.constructor === FS.$folder && !this.isType)
            return Promise.resolve(this);
        return this[R].cache.init ??= new AsyncPromise(async ()=>{
            if (this instanceof FS.$handler && this.inherit_source && !fs.existsSync(this.dir)
                && (!this.$parent || !(this.$parent instanceof FS.$handler) || !fs.existsSync(this.$parent.dir))) {
                const src = this.real_source;
                if (src && src !== this) {
                    await src.init;
                    if (src.DATA)
                        this.DATA = Object.defineProperties({}, Object.getOwnPropertyDescriptors(src.DATA));
                    return this;
                }
            }
            if (this instanceof FS.$class && this.inherit_source && !fs.existsSync(this.dir)) {
                let hasLocalLayer = Boolean(
                    readOwnAncestorSync(this.meta_folder?.real_dir)
                    || readOwnTypeRefsSync(this.meta_folder?.real_dir).length
                );
                if (!hasLocalLayer) {
                    for (let p = this.$parent; p && p !== globalThis.WORK; p = p.$parent) {
                        if ((p.meta_folder && fs.existsSync(p.meta_folder.dir + '/$folder'))
                            || readOwnAncestorSync(p.meta_folder?.real_dir)
                            || readOwnTypeRefsSync(p.meta_folder?.real_dir).length) {
                            hasLocalLayer = true;
                            break;
                        }
                    }
                }
                if (!hasLocalLayer) {
                    const src = this.real_source;
                    if (src && src !== this) {
                        await src.init;
                        if (src.DATA)
                            this.DATA = Object.defineProperties({}, Object.getOwnPropertyDescriptors(src.DATA));
                        await this._liftMethods();
                        const cnt = await classObjectCount(this.path, this.type);
                        if (cnt > 0 && this.DATA)
                            this.DATA.objectCount = cnt;
                        else if (this.DATA && 'objectCount' in this.DATA)
                            delete this.DATA.objectCount;
                        if (typeof this._syncDisabledState === 'function')
                            await this._syncDisabledState();
                        return this;
                    }
                }
            }
            let files = [];
            if (this.constructor === FS.$folder && this.isType) {
                const classJsOf = (folder) =>
                    (folder?._collect_own() || []).filter(f => f.id === 'class.js');
                const layers = [];
                const dataParent = this.parent?.id === '$data'
                    ? this.parent
                    : (this.real_source?.parent?.id === '$data' ? this.real_source.parent : null);
                if (dataParent)
                    layers.push(...classJsOf(dataParent.real_source || dataParent));
                const ancestor = await this.inherit_ancestor;
                if (ancestor && ancestor !== this)
                    layers.push(...classJsOf(ancestor.real_source || ancestor));
                const real = this.real_source;
                if (real && real !== this)
                    layers.push(...classJsOf(real));
                layers.push(...classJsOf(this));
                files = layers;
            }
            if (!files.length) {
                files = await this._collect_class_js();
            }
            if (files.length) {
                let script = await $server.mergeFiles(files);
                script = await this.constructor.importScript(script, this.path || this.id);
                // Визуальный компонент (component) — только для клиента; на сервере его реактивация
                // в DATA вызывает браузерные геттеры (ODA.states и т.п.) и роняет инициализацию узла.
                // Факт наличия компонента сохраняем признаком: унаследованные представления без
                // собственного class.js в точке не должны отсекаться сборкой handlers как пустые.
                if (script && typeof script === 'object' && Object.prototype.hasOwnProperty.call(script, 'component')) {
                    script.hasComponent = true;
                    delete script.component;
                }
                if (script)
                    this.DATA = script;
            }
            if (this instanceof FS.$class) {
                if (typeof this._mergeSystemClassData === 'function')
                    await this._mergeSystemClassData(this.DATA);
                await this._liftMethods();
                const cnt = await classObjectCount(this.path, this.type);
                if (cnt > 0 && this.DATA)
                    this.DATA.objectCount = cnt;
                if (typeof this._syncDisabledState === 'function')
                    await this._syncDisabledState();
                this._syncInstanceLabel?.();
            }
            return this;
        })
    }
    /** Быстрый сбор слоёв class.js по _tilde_layers без полного обхода tilde (всех файлов и папок). */
    async _collect_class_js() {
        const layers = await this._tilde_layers();
        const files = [];
        const seenDirs = new Set();
        // Шаблонные ветки плагина описывают типы точки установки (формы, страницы, субформы),
        // но не метаданные самого плагина: их class.js не должен переопределять мета-класс `$plugin`.
        const targetIsPlugin = isPluginItem(this);
        for (const layer of layers) {
            const origin = layerOriginOf(layer);
            if (targetIsPlugin && origin?.kind === 'plugin-template')
                continue;
            if (origin?.kind === 'plugin-template') {
                // Шаблонная ветка плагина лежит в своей физической папке (`$plugin/$folder/...`),
                // а inherited-обёртка её `$folder` ссылается real_source на корневой `$folder`.
                const own = (layer._collect_own?.() || []).find(f => f.id === 'class.js');
                if (own) {
                    const key = String(own.dir || own.real_dir || '').replace(/\\/g, '/').replace(/^\.\//, '');
                    if (!seenDirs.has(key)) {
                        seenDirs.add(key);
                        files.push(own);
                    }
                }
                continue;
            }
            const visitedAnc = new Set();
            for (let cur = layer; cur; ) {
                const rawCur = inheritRaw(cur);
                if (visitedAnc.has(rawCur)) {
                    warnInheritCycle('_collect_class_js', layer, cur);
                    break;
                }
                visitedAnc.add(rawCur);
                const real = cur.real_source || cur;
                const own = (real._collect_own?.() || []).find(f => f.id === 'class.js');
                if (own) {
                    if (!seenDirs.has(own.real_dir)) {
                        seenDirs.add(own.real_dir);
                        files.push(own);
                    }
                    break;
                }
                cur = await nextInheritAncestor(cur);
            }
        }
        return files;
    }
    /** Подпапка для сохранения файла по метаданным типа (`mediaKind`, `textExtensions`), иначе по расширению.
     *  Файл данных ($class.data_types) — всегда папка расширения, без mediaKind/text. */
    async getFolderToSaveFile(params = {}) {
        if (!params.filename)
            throw new Error('Не указано имя сохраняемого файла');
        // только имя файла: путь в filename не должен влиять на выбор папки
        const name = safeNodeName(params.filename);
        if (!name)
            throw new Error('Недопустимое имя сохраняемого файла');

        const ext = FS.$file.fileExt(name);
        if (ext && this.$class && await this.$class.is_data_type(ext))
            return this._get_next_item(ext, FS.$folder);

        let folder_name = ext ? await FS.$file.saveFolder(ext) : 'etc';
        if (!folder_name)
            folder_name = 'etc';
        if (!isPlainName(folder_name) || /^[$#.]/.test(folder_name))
            folder_name = 'etc';

        return this._get_next_item(folder_name, FS.$folder);
    }
    get bosses(){
        return this.parent.bosses;
    }
    get allBosses(){
        return this.parent.allBosses;
    }
    get users(){
        return this.parent.users;
    }
    get inHistory (){
        return this.parent?.inHistory || this.id === "history"
    }
    get inRAG (){
        return this.parent?.inRAG || this.id === ".RAG"
    }
    get json_model(){
        return this.toJSON();
    }
    get storage_folder(){
        return this;
    }
    /**
     * Собранный readme точки по ~ (корень→SELF, конкатенация слоями, без сборки кода):
     * свой слой первым, дальше маркер и предки. Сборка — $server.mergeTextFiles.
     * @returns {Promise<{text: string, path: string}>} Текст сборки и путь ближайшего слоя
     */
    async readme_merged(){
        try {
            const found = await this.get_item('~/readme.md');
            const list = Array.isArray(found) ? found : (found ? [found] : []);
            const text = await $server.mergeTextFiles(list);
            if (!text)
                return {text: '', path: ''};
            let path = '';
            for (let i = list.length - 1; i >= 0; i--) {
                const f = list[i];
                if (f && typeof f.read_text === 'function'
                    && String(await f.read_text() || '').trim()) {
                    path = f.path || '';
                    break;
                }
            }
            return {text, path};
        }
        catch { return {text: '', path: ''}; }
    }
    constructor(data = {}, parent) {
        super(data);
        this.parent = parent;
    }
    /** Делегирование проверки доступа к классу-владельцу. */
    async assertAccess(params = {}, level) {
        const owner = this.$owner || this.$class;
        if (owner && owner !== this)
            await owner.assertAccess(params, level, this);
    }

    allowAccess(params) {
        return this.$class?.canSee(this, params);
    }

    /**
     * Удалить папку рекурсивно (требует права администратора).
     * @param {object} [params]
     * @returns {Promise<string|boolean>} Строка с подтверждением удаления или false
     */
    async delete(params = {}){
        await this.assertAccess(params, FS.$class.ACCESS_LEVEL.BOSS);
        if(!fs.existsSync(this.dir))
            return false;
        const delPath = this.path;
        const parentPath = this.parent?.path || '/';
        const affectsPluginLayers = isPluginItem(this) || isInsidePlugin(this);
        let pluginProjectionCtx = null;
        try {
            const { findInstalledPluginContext } = await import('./class/plugin-project.js');
            pluginProjectionCtx = findInstalledPluginContext(this);
        }
        catch { /* ignore */ }
        if (typeof this.beforeDelete === 'function')
            await this.beforeDelete(params);
        const ownerForBump = (this.parent && !(this instanceof FS.$class) && !this.isMetaFolder)
            ? findOwningClassForMetaChange(this.parent, this.dir)
            : null;
        await fsp.rm(this.dir, { recursive: true, force: true });
        globalThis.WORK_RAG?.invalidate?.(this.dir);
        this.parent?.reset();
        if (affectsPluginLayers) {
            // Удаление плагина/его ветки меняет слои `~` (формы, страницы, типы, ИИ):
            // инвалидируем кэши сборки и корня, иначе сервер продолжит отдавать старые пути плагина.
            resetMergeCaches({ files: [this.dir] });
            import('./class/module-status.js').then(m => m.clearModulesScanCache?.()).catch(() => {});
            globalThis.WORK?.reset?.();
        }
        if (pluginProjectionCtx) {
            try {
                const { syncInstalledPluginProjection, removePluginProjectionForItem } = await import('./class/plugin-project.js');
                if (isModuleType(this.type) && pluginProjectionCtx.plugin === this)
                    removePluginProjectionForItem(this);
                else
                    await syncInstalledPluginProjection(pluginProjectionCtx.plugin, { rootDir: globalThis.WORK?.real_dir || process.cwd() });
                globalThis.WORK?.reset?.();
            }
            catch (err) {
                console.warn('[plugins] проекция классов после удаления:', String(err?.message || err));
            }
        }
        if (ownerForBump)
            await ownerForBump.bumpClassVersion?.().catch(() => {});
        import('../modules/agent/session.js').then(m => m.invalidateTasksUnder?.(delPath)).catch(() => {});
        import('../host/websocket.js').then(m => m.broadcastNodeDeleted?.(delPath, parentPath)).catch(() => {});
        return `removed: ${delPath}`;
    }
    /**
     * Получить дерево handlers текущего элемента.
     * @param {object} [p]
     * @param {string} [p.path] Относительный путь внутри ~/handlers
     * @param {number} [p.deep] Глубина обхода
     * @returns {Promise<Array>} Дерево handlers
     */
    async handlers(p = {}){
        p.path ||= '';
        p.deep ||= 8;
        // Контекст для предикатов allowUse — сам запрашиваемый элемент.
        // Строку от клиента не принимаем — только живой элемент.
        if (!(p.$context instanceof FS.$folder))
            p.$context = this;
        try { await this.init; }
        catch { /* ignore */ }
        // Проверить актуальность слоёв (mtime/версия) до чтения реактивного кэша `~`.
        try { await this._tilde_layers(); }
        catch { /* сборка слоёв ниже обработает ошибку */ }
        let tree  = await this.get_item('~/handlers' + p.path);
        if(!Array.isArray(tree))
            tree = [tree]
        const layerKeyOf = (el, index) => {
            let dir = String(el?.real_dir || el?.path || '').replace(/\\/g, '/').trim();
            dir = dir.replace(/^\.?\//, '');
            const h = dir.indexOf('/handlers');
            if (h >= 0)
                dir = dir.slice(0, h);
            return dir || `layer-${index}`;
        };
        // Дедупликация слоёв по real_dir и упорядочивание от слабого ($folder) к сильному
        // (текущему типу): raw ~ может отдавать слои файлов в обратном порядке.
        const layerInfos = [];
        const layerByKey = new Map();
        // Источник слоя-плагина — из происхождения слоя `~` (WORK-путь экземпляра плагина).
        const pluginPathOfLayer = (el) => layerOriginOf(el)?.pluginPath || '';
        for (const el of tree.filter(Boolean)) {
            const key = layerKeyOf(el, layerInfos.length);
            if (!key || layerByKey.has(key))
                continue;
            const info = { el, key, origIndex: layerInfos.length, deps: new Set() };
            layerByKey.set(key, info);
            layerInfos.push(info);
        }
        for (const info of layerInfos) {
            const seenKeys = new Set([info.key]);
            const seenRaw = new Set();
            let cur = info.el;
            for (let hops = 0; hops < 24 && cur; hops++) {
                const rawCur = inheritRaw(cur);
                if (seenRaw.has(rawCur)) {
                    warnInheritCycle('_dedupLayerFolders', info.el, cur);
                    break;
                }
                seenRaw.add(rawCur);
                let next;
                try { next = await cur.inherit_ancestor; }
                catch { next = null; }
                if (!next || Reactor.equal(next, cur))
                    break;
                const nextKey = layerKeyOf(next, -1);
                if (nextKey === info.key) {
                    cur = next;
                    continue;
                }
                if (!nextKey || seenKeys.has(nextKey))
                    break;
                seenKeys.add(nextKey);
                if (layerByKey.has(nextKey))
                    info.deps.add(nextKey);
                cur = next;
            }
        }
        // Топологический порядок по зависимостям inherit_ancestor с сохранением исходного порядка
        // независимых слоёв (слой точки остаётся сильнее плагинов, даже если у него нет явной
        // зависимости на базовый тип в списке handlers).
        const orderedLayerInfos = [];
        const pendingLayers = [...layerInfos].sort((a, b) => a.origIndex - b.origIndex);
        const placedLayerKeys = new Set();
        while (pendingLayers.length) {
            const idx = pendingLayers.findIndex(info =>
                [...info.deps].every(dep => !layerByKey.has(dep) || placedLayerKeys.has(dep)));
            if (idx < 0) {
                orderedLayerInfos.push(...pendingLayers);
                break;
            }
            const [info] = pendingLayers.splice(idx, 1);
            placedLayerKeys.add(info.key);
            orderedLayerInfos.push(info);
        }
        const layerElements = orderedLayerInfos.map(info => info.el);
        // Слой, в цепочку inherit_ancestor которого входят более слабые слои, уже включает их children.
        // Все слои хендлеров сводятся deepCollapseTree: «сильный» слой может переопределять
        // лишь часть свойств (например form/file в $md — только component) и наследовать
        // остальные (icon, label, order, default) от базового слоя.
        tree = layerElements;
        // Собираем слои с _forHandlersMerge: true, чтобы отключение/переопределение
        // в более близком слое (enabled: false, allowUse: false, roles) схлопнулось
        // поверх слабого слоя ДО отсечения недоступных узлов.
        const mergeParams = Object.assign({}, p, { _forHandlersMerge: true });
        const declarationMap = new Map();
        let lastLayerKey = '';
        let firstPluginLayerIndex = Number.MAX_SAFE_INTEGER;
        layerElements.forEach((el, index) => {
            if (pluginPathOfLayer(el) && index < firstPluginLayerIndex)
                firstPluginLayerIndex = index;
        });
        const layerHasMeta = (dir) => {
            try {
                return fs.readdirSync(dir, { withFileTypes: true }).some(e => e.name?.[0] === '$');
            }
            catch { return false; }
        };
        layerElements.forEach((el, index) => {
            const layerKey = layerKeyOf(el, index);
            lastLayerKey = layerKey;
            const rootDir = el?.real_dir;
            if (!rootDir)
                return;
            const layerPluginPath = pluginPathOfLayer(el);
            const markDeclared = (rel) => {
                const prev = declarationMap.get(rel);
                if (!prev)
                    declarationMap.set(rel, { index, key: layerKey, pluginPath: layerPluginPath });
                else if (layerPluginPath)
                    prev.pluginPath = layerPluginPath;
            };
            let isDir = false;
            try { isDir = fs.existsSync(rootDir) && fs.statSync(rootDir).isDirectory(); }
            catch { isDir = false; }
            if (!isDir)
                return;
            if (layerHasMeta(rootDir))
                markDeclared('');
            const scan = (dir, rel) => {
                let entries = [];
                try { entries = fs.readdirSync(dir, { withFileTypes: true }); }
                catch { return; }
                for (const entry of entries) {
                    const name = entry?.name || '';
                    if (!name || name[0] === '$' || name[0] === '.' || name[0] === '#' || !entry.isDirectory())
                        continue;
                    const childDir = path.join(dir, name);
                    const childRel = rel ? `${rel}/${name}` : name;
                    if (layerHasMeta(childDir))
                        markDeclared(childRel);
                    scan(childDir, childRel);
                }
            };
            scan(rootDir, '');
        });
        const annotateDeclaredGroups = (node, rel = '') => {
            if (!node || typeof node !== 'object')
                return;
            const hit = declarationMap.get(rel);
            const fromPlugin = Boolean(hit?.pluginPath);
            node._firstGroupIndex = hit ? (fromPlugin ? firstPluginLayerIndex : hit.index) : Number.MAX_SAFE_INTEGER;
            node._firstGroupKey = hit ? (fromPlugin ? 'plugins' : hit.key) : lastLayerKey;
            if (fromPlugin)
                node.pluginPath = hit.pluginPath;
            if (Array.isArray(node.items)) {
                for (const ch of node.items) {
                    if (!ch || typeof ch !== 'object')
                        continue;
                    const childId = String(ch.id || ch.path || '');
                    annotateDeclaredGroups(ch, rel ? `${rel}/${childId}` : childId);
                }
            }
        };
        tree = await Promise.all(tree.filter(Boolean).map(async el => {
            // Слой из активного плагина (форма/субформа): `disabled` исходного плагина не гасит
            // узел в точке установки — активность уже определена резолвером слоёв плагинов.
            // Шаблонный слой отдаёт только собственные (физические) хендлеры, без унаследованных
            // копий базовых типов, иначе они перекрывали бы более специфичные слои точки.
            const origin = layerOriginOf(el);
            const fromPlugin = Boolean(origin) || Boolean(isInsidePlugin(el));
            const layerParams = fromPlugin ? { ...mergeParams, _ignorePluginParents: true } : mergeParams;
            if (origin?.kind === 'plugin-template')
                layerParams._ownLayerOnly = true;
            return el.info(layerParams);
        }));
        const deepCollapseTree = (list) => {
            if (!list) return;
            let result = (list || []).reduce((res, rawEl) => {
                if (!rawEl) return res;
                const el = { ...rawEl };
                const key = el.id || el.path;
                let old = key ? res.find(f => (f.id || f.path) === key) : null;
                if (!old)
                    res.push(el);
                else {
                    const mergedItems = [...(old.items || []), ...(el.items || [])];
                    if (old.type === '$handler' && el.type !== '$handler') {
                        // Контейнерная папка без собственного $handler — добавляем только её детей
                    }
                    else if (el.type || !old.type) {
                        // Пустые (undefined) поля дочернего слоя не затирают значения базового
                        // (иначе слой расширения без icon/label сбрасывает их у унаследованного хендлера)
                        for (const [k, v] of Object.entries(el)) {
                            if (v === undefined)
                                continue;
                            // Дефолтная подпись слоя (id вместо человекочитаемого label) не затирает базовую
                            if (k === 'label' && v === el.id && old.label && old.label !== old.id)
                                continue;
                            old[k] = v;
                        }
                    }
                    if (mergedItems.length)
                        old.items = mergedItems;
                }
                return res;
            }, []);

            result = result.map(el => {
                if (Array.isArray(el.items))
                    el.items = deepCollapseTree(el.items);
                return el;
            });
            return result;
        };
        const pruneHandlers = (node) => {
            if (!node) return null;
            if (node.enabled === false || node.usable === false || node._roleAllowed === false)
                return null;
            delete node._roleAllowed;
            if (Array.isArray(node.items)) {
                node.items = node.items.map(pruneHandlers).filter(Boolean);
                node.hasItems = node.items.length > 0;
            }
            return node;
        };
        const orderOf = (n) => {
            const v = n?.order ?? n?.DATA?.order;
            return typeof v === 'number' && Number.isFinite(v) ? v : 99;
        };
        const labelOf = (n) => String(n?.label || n?.DATA?.label || n?.id || '');
        // order — общее правило очередности для любого списка $handler (субформы формы, меню):
        // весь список сортируется плоско по order → label, без приоритета групп.
        // Базовые представления формы объявляются с отрицательным order и всегда идут
        // первыми; плагинные и прочие — от 0.
        // Группы (первое объявление в цепочке типов) — только визуальные разделители;
        // их позиция в цепочке отдаётся клиенту как groupIndex (выбор default).
        const sortHandlerItems = (list) => {
            if (!Array.isArray(list) || list.length <= 1)
                return list;
            return [...list].sort((a, b) => {
                const oa = orderOf(a);
                const ob = orderOf(b);
                if (oa !== ob)
                    return oa - ob;
                return labelOf(a).localeCompare(labelOf(b), 'ru');
            });
        };
        const pruneEmptyAndSort = (node, isRoot = false) => {
            if (!node) return null;
            if (Array.isArray(node.items)) {
                node.items = node.items.map(ch => pruneEmptyAndSort(ch, false)).filter(Boolean);
                node.items = sortHandlerItems(node.items);
                node.hasItems = node.items.length > 0;
            }
            if (!isRoot) {
                const isLayoutContainer = Boolean(node.layout && !node.hasExecute);
                if (isLayoutContainer && (!Array.isArray(node.items) || !node.items.length))
                    return null;
                if (node.type === '$handler' && !node.hasOwnClassFile && !node.hasExecute && !node.hasComponent && (!Array.isArray(node.items) || !node.items.length))
                    return null;
                if (node.type !== '$handler' && (!Array.isArray(node.items) || !node.items.length))
                    return null;
            }
            return node;
        };
        const applyComputedGroups = (node) => {
            if (!node || typeof node !== 'object')
                return node;
            // Публичные метаданные группы: group — ключ первого объявления в цепочке типов,
            // groupIndex — позиция этой группы в цепочке (меньше — ближе к $folder).
            // Порядок списка задаёт только order (рейка #tools плоская); groupIndex нужен
            // клиенту для выбора default в группе, ближайшей к текущему типу.
            if (node._firstGroupKey !== undefined)
                node.group = String(node._firstGroupKey);
            if (node._firstGroupIndex !== undefined)
                node.groupIndex = node._firstGroupIndex;
            for (const key of ['_declLayerIndex', '_declLayerKey', '_firstGroupIndex', '_firstGroupKey'])
                delete node[key];
            if (Array.isArray(node.items))
                node.items.forEach(applyComputedGroups);
            return node;
        };
        tree = deepCollapseTree(tree);
        for (const root of tree)
            annotateDeclaredGroups(root, '');
        tree = pruneHandlers(tree[0]);
        tree = pruneEmptyAndSort(tree, true);
        tree = applyComputedGroups(tree);
        return tree;
    }
    get id(){
        return (this.inherit_source || this.DATA)?.id;
    }
    get isMetaFolder(){ // признак мета папки
        return this.isType && this.parent instanceof FS.$class;
    }
    get size(){
        return Promise.resolve(this.items).then(async items => {
            let sizes = await Promise.all(items.map(f=>f.size));
            return sizes.sum();
        })
    }
    /**
     * Донор наследования: элемент, от которого текущий получает inherit-прокси.
     * Это ось наследования (типизаторы/классы), а не родитель по файловому пути.
     */
    get inherit_ancestor(){
        if (this.inherit_source && !this.isMetaFolder && this.id !== '$folder')
            return Promise.resolve(this.inherit_source);
        // Цепочка вычисления геттера (родитель → inherit_ancestor): цикл в предках
        // вешал event loop бесконечной рекурсией, поэтому храним chain в ALS.
        const parentCtx = inheritAncestorStorage.getStore();
        const selfRaw = inheritRaw(this);
        if (parentCtx?.chain?.has(selfRaw)) {
            warnInheritCycle('inherit_ancestor', parentCtx.root || this, this);
            return Promise.resolve(null);
        }
        const chain = parentCtx?.chain ? new Set(parentCtx.chain) : new Set();
        chain.add(selfRaw);
        const ctx = { root: parentCtx?.root || this, chain };
        return new AsyncPromise(async ()=>{
            metricsInc('inheritAncestor');
            return inheritAncestorStorage.run(ctx, async ()=>{
                //наследование всех папкок и фалов
                let ancestor



                if(this.id === '$folder'){
                    ancestor = this.$parent?.$parent?.$folder || this.$parent?.$folder || null;
                    if(Reactor.equal(ancestor, this))
                        ancestor = null;
                    return ancestor;
                }

                if(this.isMetaFolder && !this.parent.$owner && ['$file', '$folder'].every(t => this.type !== t )){
                    ancestor = await this.parent.$distr_folder;
                    return ancestor;
                }

                //тотальное наследование всех папкок и фалов
                let parentAncestor = await this.parent?.inherit_ancestor;
                let children = await parentAncestor?.children;
                ancestor = children?.find(f=>f.id === this.id && f.type === this.type) || null;
                if(ancestor)
                    return ancestor;

                if(Reactor.equal(this.$owner, WORK)  && this.isType && this.parent?.isType ){
                    let path = this.path.split('/').filter(Boolean);
                    if(path.every(p=>p[0] === '$'))
                    //схлопывание корневых типизаторов
                        return this.parent;
                }

                if(this instanceof FS.$class && !(this instanceof FS.$handler) && this.$owner && this.$parent && this.$parent.type !== this.type){
                    //наследование типизированных элементов внутри метапапки ($owner)
                    let parent = this.$parent.$parent;
                    while(parent && !ancestor){
                        let parentChildren = await parent.children;
                        ancestor = parentChildren?.find(f=>f.id === this.id && f.type === this.type);
                        if(!ancestor && this.$owner){
                            let folder = await parent.$folder.find_item(this.$owner.type, (item)=>item.id[0] === '$');
                            while(!ancestor && folder && !folder?.isMetaFolder){
                                let folderChildren = await folder.children;
                                ancestor = folderChildren?.find(f=>f.id === this.id && f.type === this.type);
                                folder = folder.parent;
                            }
                        }
                        parent = parent.$parent;
                    }
                }
                return ancestor;
            })
        })


    }
    /** @deprecated используй inherit_ancestor */
    get ancestor(){
        return this.inherit_ancestor;
    }
    get dir(){
        return '.' + this.path;
    }
    get real_source(){
        // if(this.inherit_source)
        //     return this.inherit_source.real_source;
        // if(this.parent)
        //     return this.parent._get_next_item(this.id, FS.$folder).real_source;
        // return this.dir;


        return this.inherit_source?this.inherit_source.real_source:this;
    }
    get real_dir(){
        return this.real_source.dir;
        if(this.inherit_source)
            return this.inherit_source.real_dir;
        if(this.parent)
            return this.parent.real_dir + '/' + this.id;
        return this.dir;
    }
    get $public(){
        return {
            get path(){
                if(this.parent)
                    return this.parent.path + '/' + this.id;
                return '';
            },
            get isInherit(){
                return !fs.existsSync(this.dir);
            },
            get isCustom(){
                return this.$parent?.isCustom;
            },
            /** Папка всегда отображается как папка: иконка не берётся из class.js типизатора. */
            get icon(){
                return this.isType ? 'fontawesome:s-folder' : 'fontawesome:r-folder';
            },
            /** Имя папки в файловой системе совпадает с её id; label из class.js — только у экземпляров $class. */
            get label(){
                return this.id;
            },
            /** Схема полей типизатора (`$file/$ics` и т.п.) — в info для builder. */
            get METADATA(){
                return this.DATA?.METADATA;
            },
        }
    }
    get stat(){
        if(fs.existsSync(this.real_dir))
            return fs.statSync(this.real_dir);
        return {}
    }
    /**
     * Бизнес-видимые элементы: без метапапок ($) и скрытых (.).
     * @returns {Promise<Array>} Массив элементов
     */
    get items(){
        return new AsyncPromise(async ()=>{
            let entries = await this.entries;
            return entries.filter(f=>f.id[0] !== '$' && f.id[0] !== '.') || [];
        })
    }
    static build(id = '', parent){
        // элемент дерева не может указывать вверх по диску: '.'/'..' (в т.ч. в составном id 'a/b')
        if (String(id).split('/').some(s => s === '..' || s === '.'))
            throw new Error('Недопустимое имя элемента: ' + id);
        const existing = parent.__items__[id];
        // inherited-обёртка не является физическим элементом: после сброса кэшей
        // слот должен пересоздаться реальным узлом, иначе $folder-обёртки зацикливаются.
        if (existing && existing.constructor === this && !existing.inherit_source)
            return existing;
        // Слот перезаписывается другим узлом (inherit-обёртка/иной конструктор) — старый освобождаем.
        if (existing) {
            try { Reactor.dispose(existing); } catch { /* ignore */ }
        }
        return parent.__items__[id] = new this({id}, parent);
    }
    get type(){
        return this.constructor.name;
    }
    get $folder(){
        return this.constructor.inherit(WORK.$folder, this);
    }
    /** Слои собственного и унаследованного `$folder` для заданного типа `myType`. */
    static async _collectSameTypeBranchDirs(distr, myType) {
        const dirs = [];
        const visitedAnc = new Set();
        for (let cur = distr; cur; ) {
            const rawCur = inheritRaw(cur);
            if (visitedAnc.has(rawCur)) {
                warnInheritCycle('_collectSameTypeBranchDirs', distr, cur);
                break;
            }
            visitedAnc.add(rawCur);
            if (cur.id !== myType)
                break;
            if (cur.real_dir)
                dirs.push(path.join(cur.real_dir, '$folder', '$class'));
            cur = await nextInheritAncestor(cur);
        }
        return dirs;
    }

    get $parent(){ // поиск типизированного родителя
        let parent = this.parent;
        if(parent instanceof FS.$class)
            return parent;
        return parent?.$parent;
    }
    get $owner(){ // поиск типизированного владельца
        let parent = this.parent;
        if(this.isMetaFolder)
            return parent;
        return parent?.$owner;
    }
    /**
     * Сбросить RAG-индекс поддерева этой точки и поставить его на переиндексацию.
     * @param {object} [params]
     * @returns {Promise<object>} {removed, queued}
     */
    async clear_rag(params = {}){
        await this.assertAccess(params, FS.$class.ACCESS_LEVEL.BOSS);
        return (await loadRag()).clear(this);
    }
    /**
     * Состояние RAG: очередь индексации, число документов/чанков, модель, последние ошибки.
     * @param {object} [params]
     * @returns {Promise<object>} Сводка индекса
     */
    async rag_status(params = {}){
        await this.assertAccess(params, FS.$class.ACCESS_LEVEL.READ);
        return (await loadRag()).status();
    }
    /** @deprecated используй semantic_search */
    search(params){
        return this.semantic_search(params);
    }
    /**
     * Семантический поиск (RAG) от этой точки: только то, что доступно пользователю,
     * с приоритетом близости — сначала точка с активной ролью, затем своя лента,
     * другие роли в точке, соседние по дереву точки.
     * @param {object} [params]
     * @param {string} params.prompt Текст запроса
     * @param {number} [params.k] Сколько фрагментов вернуть (по умолчанию 8)
     * @param {string} [params.role] Активная роль (с неё начинается поиск)
     * @param {number} [params.rings] Насколько далеко расходиться по дереву (по умолчанию 3)
     * @param {string|Array} [params.kinds] Виды документов: file, object, log, class
     * @returns {Promise<{results: Array, contexts: Array, pending: number}>} Найденные фрагменты
     */
    async semantic_search(params = {}){
        await this.assertAccess(params, FS.$class.ACCESS_LEVEL.READ);
        return (await loadRag()).search(this, params);
    }
    /**
     * Структурный запрос по объектам данных (.data и др.) с теми же правами, что поиск.
     * @param {object} [params]
     * @param {string} [params.type] Расширение типа объектов (data, eml, ics…)
     * @param {object} [params.where] Условия по полям: {field: value | {eq, ne, gt, gte, lt, lte, contains}}
     * @param {number} [params.limit] Максимум объектов (по умолчанию 50)
     * @returns {Promise<Array>} Объекты: {path, point, role, type, fields}
     */
    async query_objects(params = {}){
        await this.assertAccess(params, FS.$class.ACCESS_LEVEL.READ);
        return (await loadRag()).queryObjects(this, params);
    }
    /**
     * Найти элемент по имени рекурсивным обходом вглубь.
     * @param {object} params
     * @param {string} params.name Имя искомого элемента
     * @param {boolean} [params.types_only] Искать только среди типизаторов ($-папок)
     * @returns {Promise<object|null>} Найденный элемент или null
     */
    async find_item(name, filter_function){
        // Внутренний позиционный вызов: find_item(name, filterFn).
        if (name && typeof name === 'object') {
            filter_function ??= name.types_only ? (item => item.id?.[0] === '$') : undefined;
            name = name.name;
        }
        filter_function ??= (() => true);
        let children = await this.children;
        let items = children.filter(filter_function);
        let result = items.find(f=>f.id === name);
        if(!result){
            for(let item of items){
                result = await item.find_item(name, filter_function);
                if(result)
                    break;
            }
        }
        return result;
    }
    /**
     * Поиск текста или регулярного выражения по файлам внутри папки.
     * @param {object} [params]
     * @param {string} [params.text] Строка поиска
     * @param {string} [params.regex] Регулярное выражение
     * @param {Array|string} [params.ext] Массив расширений
     * @param {number} [params.limit] Макс. число результатов
     * @returns {Promise<Array<{path: string, line: number, text: string}>>} Найденные совпадения
     */
    async find_text(params = {}){
        await this.assertAccess(params, FS.$class.ACCESS_LEVEL.READ);
        const text = String(params.text ?? params.post ?? '');
        if (!text)
            throw new Error('find_text: не указан текст поиска (params.text или params.post)');
        const flags = params.flags || 'i';
        const regex = params.regex
            ? new RegExp(params.regex, flags)
            : null;
        const substr = !regex ? text.toLowerCase() : null;
        const exts = params.ext
            ? (Array.isArray(params.ext) ? params.ext : [params.ext]).map(e => e.replace(/^\./, '').toLowerCase())
            : null;
        const maxResults = +params.limit || 200;
        const includeHidden = Boolean(params.includeHidden);
        const allowDotDir = typeof params.allowDotDir === 'function' ? params.allowDotDir : null;
        const skipDirs = params.skipDirs instanceof Set ? params.skipDirs : new Set(params.skipDirs || ['node_modules']);
        const systemDot = new Set(['.git', '.svn', '.index', '.RAG', '.cursor', '.vscode', '.cache', '.tmp']);
        const results = [];
        const walk = async (folder) => {
            if (results.length >= maxResults)
                return;
            let children;
            try {
                children = await folder.children;
            }
            catch { return; }
            for (const child of children) {
                if (results.length >= maxResults)
                    return;
                if (typeof params.filter === 'function' && !params.filter(child))
                    continue;
                if (child.constructor === FS.$folder) {
                    if (child.id[0] === '$' || skipDirs.has(child.id))
                        continue;
                    if (child.id[0] === '.') {
                        if (systemDot.has(child.id))
                            continue;
                        if (!includeHidden && !(allowDotDir && allowDotDir(child)))
                            continue;
                    }
                    await walk(child);
                    continue;
                }
                if (child.isHidden && (!includeHidden || systemDot.has(child.id)))
                    continue;
                if (exts && !exts.includes(child.ext?.toLowerCase()))
                    continue;
                let content;
                try {
                    content = await child.load({ encoding: 'utf-8' });
                }
                catch { continue; }
                if (typeof content !== 'string')
                    continue;
                const lines = content.split('\n');
                for (let i = 0; i < lines.length; i++) {
                    if (results.length >= maxResults)
                        break;
                    const line = lines[i];
                    const match = regex
                        ? regex.test(line)
                        : line.toLowerCase().includes(substr);
                    if (match) {
                        results.push({
                            path: child.path,
                            line: i + 1,
                            text: line.slice(0, 500),
                        });
                    }
                }
            }
        };
        await walk(this);
        return results;
    }
    /**
     * Получить схему методов и свойств текущего элемента для ИИ-агента.
     * @param {object} [params]
     * @param {boolean} [params.with_body] Включить исходный код методов
     * @returns {Promise<object>} {className, properties, methods, json_model}
     */
    async get_schema(params = {}){
        await this.assertAccess(params, FS.$class.ACCESS_LEVEL.READ);
        const withBody = params.with_body === true || params.with_body === 'true';
        const props = this[R]?.props || {};
        const properties = [];
        for (const name in props) {
            const prop = props[name];
            if (!prop || typeof name !== 'string' || name[0] === '#' || name === 'data')
                continue;
            const info = {
                name,
                type: prop.$type?.name || '',
            };
            if (prop.$public)
                info.isPublic = true;
            if ('$def' in prop) {
                try { info.hasDefault = true; }
                catch {}
            }
            properties.push(info);
        }
        const declaredEffects = this.DATA?.EFFECTS && typeof this.DATA.EFFECTS === 'object' ? this.DATA.EFFECTS : {};
        // Копия: buildAiSchema кэширует массив на конструктор — пуш методов экземпляра портил кэш
        const methods = buildAiSchema(this.constructor.prototype).map(m => ({
            ...m,
            ...(declaredEffects[m.name] ? { effect: String(declaredEffects[m.name]) } : {}),
        }));
        const seen = new Set(methods.map(m => m.name));
        const ownNames = Object.getOwnPropertyNames(this).filter(name => !seen.has(name) && name[0] !== '_' && name[0] !== '#');
        let classDocs = null;
        if (ownNames.length && this instanceof FS.$class && typeof this.load === 'function') {
            try {
                const src = await this.load(params);
                if (typeof src === 'string' && src)
                    classDocs = parseJSDocFromSource(src);
            }
            catch { /* ignore */ }
        }
        let liftedMethods = null;
        if (ownNames.length && !(this instanceof FS.$handler)) {
            try {
                liftedMethods = await this._methods;
            }
            catch { /* ignore */ }
        }
        for (const name of ownNames) {
            const desc = Object.getOwnPropertyDescriptor(this, name);
            if (typeof desc?.value !== 'function')
                continue;
            seen.add(name);
            const doc = classDocs?.[name];
            const handler = liftedMethods?.[name];
            const hData = handler?.DATA || handler || null;
            const effect = String(hData?.effect || declaredEffects[name] || '').trim();
            const row = {
                name,
                description: doc?.description || (typeof hData?.description === 'string' ? hData.description : ''),
                ...(doc?.params && Object.keys(doc.params).length ? { params: doc.params }
                    : (hData?.params && typeof hData.params === 'object' ? { params: hData.params } : {})),
                ...(doc?.returns ? { returns: doc.returns } : {}),
                ...(effect ? { effect } : {}),
            };
            if (withBody)
                row.body = desc.value.toString();
            methods.push(row);
        }
        if (withBody) {
            const proto = this.constructor.prototype;
            for (const m of methods) {
                if (m.body)
                    continue;
                const desc = Object.getOwnPropertyDescriptor(proto, m.name);
                if (desc?.value)
                    m.body = desc.value.toString();
            }
        }
        return {
            className: this.constructor.name,
            properties,
            methods,
            json_model: await this.json_model,
        };
    }
    /**
     * Сводка модулей-коннекторов (реестр MCP-уровня, аналог get_schema).
     * Вызывать на контейнере модулей: сводит SCHEMA + capabilities провайдеров.
     * @param {object} [params]
     * @returns {Promise<object>} {services: [{service, path, label, description, icon, capabilities, tools}]}
     */
    async services_schema(params = {}){
        await this.assertAccess(params, FS.$class.ACCESS_LEVEL.READ);
        const kids = (await this.children) || [];
        const basePath = (this.path || '').replace(/\/+$/, '');
        const services = [];
        for (const kid of kids) {
            const id = kid.id || kid.name || '';
            if (!id || id[0] === '$' || id[0] === '.' || id[0] === '#')
                continue;
            if (typeof kid.import !== 'function')
                continue;
            let data = null;
            try {
                data = await kid.import();
            }
            catch {
                continue;
            }
            if (!data || typeof data !== 'object')
                continue;
            const caps = Array.isArray(data.capabilities)
                ? data.capabilities.map(String)
                : String(data.capabilities || '').split(/[\s,]+/).filter(Boolean);
            const schema = data.SCHEMA && typeof data.SCHEMA === 'object' ? data.SCHEMA : null;
            if (!schema && !caps.length)
                continue;
            const tools = {};
            if (schema) {
                for (const [name, spec] of Object.entries(schema)) {
                    tools[name] = {
                        description: String(spec?.description || ''),
                        params: spec?.params && typeof spec.params === 'object' ? spec.params : null,
                    };
                }
            }
            services.push({
                service: id,
                path: kid.short || kid.path || (basePath + '/' + id),
                label: data.label || id,
                description: String(data.description || ''),
                icon: data.icon || '',
                capabilities: caps,
                tools,
            });
        }
        return { services };
    }

    /** Цепочка типизаторов элемента (например ['$file', '$smoke']). */
    get type_chain(){
        return [];
    }
    /** @deprecated используй type_chain */
    get steps(){
        return this.type_chain;
    }
    get step(){
        return this.id;
    }
    get status(){
        return `<b>${this.type.slice(1)}</b>: ` + this.short;
    }
    get tilde(){
        return new AsyncPromise(_=>{
            return this._collect_tilde();
        });
    }
    async _collect_tilde(p = {}){
        const cacheable = !p.inherit && !p._visited && Boolean(this[R]?.cache);
        const cache = this[R]?.cache;
        if (!cacheable)
            return this._build_tilde_items(await this._tilde_layers(p));
        await this._tilde_layers(p);
        const layersPromise = cache._tilde_layers;
        const cacheKey = cache._tilde_layersKey || '';
        if (cache._tilde_items && cache._tilde_itemsKey === cacheKey)
            return cache._tilde_items;
        const folders = await (layersPromise || this._tilde_layers(p));
        // Слои пересчитаны параллельно, пока мы ждали: собрать по свежим, не кэшируя старые.
        if (cache._tilde_layers !== layersPromise)
            return this._collect_tilde(p);
        const items = await this._build_tilde_items(folders);
        if (cache._tilde_layers === layersPromise && cache._tilde_layersKey === cacheKey) {
            cache._tilde_itemsKey = cacheKey;
            cache._tilde_items = items;
        }
        return items;
    }
    async _build_tilde_items(folders){
        // Шаблонный слой плагина отдаёт в `~` только собственные физические элементы:
        // унаследованные копии базовых узлов (`explorer` и т. п.) — виртуальные прокси
        // без файлов на диске, которые перекрывали бы настоящие слои точки.
        const layerItems = (f) => {
            if (layerOriginOf(f)?.kind === 'plugin-template')
                return f.sortItems(f._collect_own(), f.inHistory);
            return f.inherit_children;
        };
        let items = await Promise.all((folders || []).map(layerItems));
        items = items.flat();
        items = items.filter(f=>!f.isType);
        return items.unique();
    }
    /**
     * Папки-слои `~` в порядке сборки (корень → SELF; SELF — последний).
     * Содержимое `~` = inherit_children этих папок; RAG строит по ним проекции точки.
     * @param {object} [p]
     * @param {string} [p.inherit] Остановиться на типизирующем шаге (`~$type`)
     * @param {Set<string>} [p._visited] Защита от циклов при рекурсивном сборе примесей
     * @returns {Promise<Array>} Папки слоёв
     */
    async _tilde_layers(p = {}){
        const { inherit, _visited } = p;
        const cacheable = !inherit && !_visited && Boolean(this[R]?.cache);
        const layersVer = pluginLayersVersion();
        let layersState = null;
        let cacheKey = '';
        if (cacheable) {
            const structural = isPluginLayersTarget(this);
            if (structural)
                layersState = await activePluginsStateFor(this);
            cacheKey = `${layersVer}|${layersState?.sig || ''}`;
            const cached = this[R].cache._tilde_layers;
            if (cached && this[R].cache._tilde_layersKey === cacheKey)
                return cached;
            if (cached) {
                // Слои изменились (версия/внешняя правка на диске): реактивный геттер `~`
                // и зависимые от него (`lib` и т. п.) не должны отдавать старую сборку.
                try { globalThis.Reactor?.invalidate?.(this, 'tilde'); }
                catch { /* ignore */ }
            }
        }
        const compute = async () => {
            const steps = await this.type_chain;
            const structuralTarget = isPluginLayersTarget(this);
            let activeEntries = layersState?.entries;
            if (structuralTarget && !activeEntries)
                activeEntries = (await activePluginsStateFor(this)).entries;
            const hasOwnPayload = (dir) => {
                try {
                    return fs.readdirSync(dir).some(n => n[0] !== '$');
                }
                catch {
                    return false;
                }
            };
            const collectOwnBranch = async (owner, targetSteps) => {
                const out = [];
                if (!owner?.meta_folder)
                    return out;
                let cur = owner.$folder;
                if (!cur)
                    return out;
                const isWork = owner === globalThis.WORK;
                const hasWorkFs = isWork && fs.existsSync(owner.meta_folder.dir + '/$folder');
                const checkDisk = !isWork || hasWorkFs;
                if (checkDisk && (!cur.dir || !fs.existsSync(cur.dir)))
                    return out;
                if (!checkDisk || hasOwnPayload(cur.dir))
                    out.push(cur);
                for (const step of targetSteps) {
                    cur = await cur._get_next_item(step, FS.$folder);
                    if (!cur)
                        break;
                    if (checkDisk && (!cur.dir || !fs.existsSync(cur.dir)))
                        break;
                    if (!checkDisk || hasOwnPayload(cur.dir))
                        out.push(cur);
                    if (step === inherit)
                        break;
                }
                return out;
            };
            const collectPluginLayers = (levelNode) => pluginFoldersForLevel(this, levelNode, steps, {
                collectOwnBranch,
                activeEntries,
                onFolder: (folder, { plugin } = {}) => markPluginLayerOrigin(folder, plugin),
            });
            // Сам плагин на себе видит содержимое своих веток `$folder/$class/...` (страницы,
            // формы, субформы, ai/), но как шаблонные слои `plugin-template`: их class.js
            // не подмешает метаданные типов точки установки (например `$structure/$server`).
            const collectPluginOwnBranches = async (plugin) => {
                const out = [];
                const start = plugin?.$folder;
                if (!start?.dir || !fs.existsSync(start.dir))
                    return out;
                const seen = new Set();
                const walk = async (folder, depth) => {
                    if (!folder?.dir || depth > 6)
                        return;
                    const key = folder.real_dir || folder.dir;
                    if (!key || seen.has(key))
                        return;
                    seen.add(key);
                    let ents = [];
                    try { ents = fs.readdirSync(folder.dir, { withFileTypes: true }); }
                    catch { return; }
                    for (const e of ents) {
                        if (!e.isDirectory() || e.name[0] === '.' || e.name[0] === '#' || e.name === '$file')
                            continue;
                        let child = null;
                        try { child = await folder._get_next_item(e.name, FS.$folder); }
                        catch { child = null; }
                        if (!child)
                            continue;
                        if (e.name[0] === '$' && e.name !== '$class' && e.name !== '$folder') {
                            let cEnts = [];
                            try { cEnts = fs.readdirSync(child.dir, { withFileTypes: true }); }
                            catch { cEnts = []; }
                            if (cEnts.some(x => x.name[0] !== '$')) {
                                markPluginLayerOrigin(child, plugin);
                                out.push(child);
                            }
                        }
                        if (e.name[0] === '$' && e.name !== '$folder' && e.name !== '$file')
                            await walk(child, depth + 1);
                    }
                };
                await walk(start, 0);
                return out;
            };

            if (inherit || !this.meta_folder) {
                const folders = [];
                if (!inherit && structuralTarget) {
                    const levels = [];
                    for (let par = this.$parent; par; par = par.$parent) {
                        if (isServerNode(par) || isProjectNode(par) || isRoleNode(par) || isUserNode(par) || isUsersContainerNode(par))
                            levels.unshift(par);
                    }
                    for (const levelNode of levels)
                        folders.push(...await collectPluginLayers(levelNode));
                }
                let folder = this.$folder;
                folders.push(folder);
                for (const step of steps) {
                    folder = await folder._get_next_item(step, FS.$folder);
                    if (folder)
                        folders.push(folder);
                    if (step === inherit)
                        break;
                }
                if (!inherit && !this.meta_folder && typeof this._remotePeerMetaFolders === 'function') {
                    const peerMetas = await this._remotePeerMetaFolders();
                    for (const pm of peerMetas) {
                        if (pm instanceof FS.$class && typeof pm._tilde_layers === 'function')
                            folders.push(...await pm._tilde_layers());
                        else if (pm)
                            folders.push(pm);
                    }
                }
                if (!this.meta_folder)
                    folders.push((this.isType && !this.isMetaFolder) ? this : this.$folder);
                return this._dedupLayerFolders(folders);
            }

            const visited = _visited || new Set();
            const selfKey = this.meta_folder.real_dir || this.path || '';
            if (selfKey) {
                if (visited.has(selfKey))
                    return [this.meta_folder];
                visited.add(selfKey);
            }

            const ownAncPath = (node) => {
                const fromFile = readOwnAncestorSync(node?.meta_folder?.real_dir);
                if (fromFile)
                    return fromFile;
                if (node?.meta_folder?.real_dir && fs.existsSync(node.meta_folder.real_dir + '/class.js'))
                    return '';
                return typeof node?.DATA?.ancestor === 'string' ? node.DATA.ancestor.trim() : '';
            };

            const resolveAncChain = async (node) => {
                const chain = [];
                const seen = new Set([node?.meta_folder?.real_dir || node?.path || '']);
                let cur = node;
                while (cur) {
                    const raw = ownAncPath(cur);
                    if (!raw || !globalThis.WORK)
                        break;
                    let anc = await globalThis.WORK.get_item(raw).catch(() => null);
                    if (Array.isArray(anc))
                        anc = anc.at(-1);
                    const key = anc?.meta_folder?.real_dir || anc?.path || '';
                    if (!anc || !(anc instanceof FS.$class) || !key || seen.has(key))
                        break;
                    seen.add(key);
                    chain.unshift(anc);
                    cur = anc;
                }
                return chain;
            };

            const parentChain = (node) => {
                const list = [];
                for (let par = node?.$parent; par; par = par.$parent) {
                    if (par instanceof FS.$class && par.meta_folder)
                        list.unshift(par);
                }
                return list;
            };

            const folders = [];

            // 1. Ветки $folder предков цепочки ancestor самого узла (сверху вниз)
            const selfAncChain = await resolveAncChain(this);
            for (const anc of selfAncChain) {
                for (const ap of parentChain(anc)) {
                    for (const apAnc of await resolveAncChain(ap))
                        folders.push(...await collectOwnBranch(apAnc, steps));
                    folders.push(...await collectOwnBranch(ap, steps));
                }
            }

            // 2. Ветки $folder предков самого узла (от корня WORK к родителю; локальный предок перекрывает ancestor-предка).
            //    Слои активных плагинов: `/PLUGINS` после `$server/$folder`, плагины проекта — перед `$project/$folder`.
            //    Действуют только для структурных точек (корень, проект, роль, пользователь и их потомки),
            //    но не для разделов-контейнеров (`/PLUGINS`, `/PROJECTS`).
            const chainPre = parentChain(this);
            const structural = structuralTarget || isPluginLayersTarget(this);
            for (const par of chainPre) {
                const isServerLevel = par === globalThis.WORK || !par.path || isServerNode(par);
                const isProjectLevel = !isServerLevel && isProjectNode(par);
                const isUsersLevel = !isServerLevel && !isProjectLevel && isUsersContainerNode(par);
                for (const parAnc of await resolveAncChain(par))
                    folders.push(...await collectOwnBranch(parAnc, steps));
                if ((isProjectLevel || isUsersLevel) && structural)
                    folders.push(...await collectPluginLayers(par));
                folders.push(...await collectOwnBranch(par, steps));
                if (isServerLevel && structural)
                    folders.push(...await collectPluginLayers(par));
            }

            // 3. Продолжаемый оригинал ancestor (от дальнего к ближнему: его собственная ветка $folder + meta_folder)
            for (const anc of selfAncChain) {
                folders.push(...await collectOwnBranch(anc, steps));
                if (anc.meta_folder && anc.meta_folder !== this.meta_folder)
                    folders.push(anc.meta_folder);
            }

            // 4. Примеси types (из цепочки ancestor и самого узла; сильнее родительского ancestor).
            //    Слой отключённого плагина-источника (disabled: true) не подмешивается.
            const baseLayerDirs = new Set(folders.filter(Boolean).map(f => f.real_dir));
            const typeRefs = [];
            const addRefs = (arr) => {
                for (const s of Array.isArray(arr) ? arr : []) {
                    const clean = String(s || '').trim();
                    if (clean && !typeRefs.includes(clean))
                        typeRefs.push(clean);
                }
            };
            const collectRefsFromNode = (node) => {
                addRefs(readOwnTypeRefsSync(node?.meta_folder?.real_dir));
                const data = node?.DATA;
                addRefs(data?.types ?? data?.TYPES ?? data?.METADATA?.types ?? data?.METADATA?.TYPES);
            };
            for (const anc of selfAncChain)
                collectRefsFromNode(anc);
            collectRefsFromNode(this);

            const findPluginOwner = (node) => {
                for (let cur = node; cur && cur instanceof FS.$class; cur = cur.$parent) {
                    if (isPluginItem(cur))
                        return cur;
                }
                return null;
            };
            for (const rawRef of typeRefs) {
                if (rawRef === this.path || !globalThis.WORK)
                    continue;
                try {
                    let mixinCls = await globalThis.WORK.get_item(rawRef);
                    if (Array.isArray(mixinCls))
                        mixinCls = mixinCls.at(-1);
                    if (mixinCls instanceof FS.$class && mixinCls.meta_folder && mixinCls.meta_folder !== this.meta_folder) {
                        const ownerPlugin = findPluginOwner(mixinCls);
                        if (ownerPlugin && await effectivePluginDisabled(ownerPlugin))
                            continue;
                        const mixLayers = await mixinCls._tilde_layers({ _visited: new Set(visited) });
                        for (const ml of mixLayers) {
                            if (ml && !baseLayerDirs.has(ml.real_dir))
                                folders.push(ml);
                        }
                    }
                }
                catch { /* нет миксина */ }
            }

            // Для вложенных $handler — цепочка одноимённых хендлеров в предках типа (включая их ancestor)
            if (this instanceof FS.$handler) {
                const hNodes = [];
                const seenH = new Set([this.meta_folder?.real_dir || '']);
                const seenAncPath = new Set([this.path || '']);
                const seenAncRaw = new Set([inheritRaw(this)]);
                for (let hAnc = await nextInheritAncestor(this); hAnc; hAnc = await nextInheritAncestor(hAnc)) {
                    const rawH = inheritRaw(hAnc);
                    if (seenAncRaw.has(rawH)) {
                        warnInheritCycle('_tilde_layers', this, hAnc);
                        break;
                    }
                    seenAncRaw.add(rawH);
                    const pKey = hAnc.path || '';
                    if (!pKey || seenAncPath.has(pKey))
                        break;
                    seenAncPath.add(pKey);
                    const mf = hAnc.meta_folder;
                    const dir = mf?.real_dir || '';
                    if (!mf || !dir || seenH.has(dir))
                        continue;
                    seenH.add(dir);
                    hNodes.unshift(hAnc);
                }
                // Если хендлер лежит внутри метапапки экземпляра (Local/$provider/handlers/pages/form)
                // или внутри вложенного типа-ветки (MODELS/$ai/$folder/$class/$provider/handlers/pages/form),
                // подбираем одноимённые хендлеры из слоёв владельца (включая базовый /$server/$folder/handlers/pages/form).
                let cur = this;
                const relSegs = [];
                while (cur && !cur.isMetaFolder && !cur.isType) {
                    relSegs.unshift(cur.id);
                    cur = cur.parent;
                }
                const relPath = relSegs.join('/');
                let ownerLayers = [];
                if (cur?.isMetaFolder && cur.parent instanceof FS.$class && relSegs.length) {
                    const owner = cur.parent;
                    const ownerKey = owner.meta_folder?.real_dir || owner.path || '';
                    if (ownerKey && !visited.has(ownerKey))
                        ownerLayers = await owner._tilde_layers({ _visited: new Set(visited) });
                }
                else if (cur?.isType && relSegs.length) {
                    const typeSteps = [];
                    let tp = cur;
                    while (tp && tp.id !== '$folder') {
                        typeSteps.unshift(tp.id);
                        tp = tp.parent;
                    }
                    const branchOwner = (tp?.id === '$folder' && tp.parent?.isMetaFolder && tp.parent.parent instanceof FS.$class)
                        ? tp.parent.parent
                        : null;
                    if (branchOwner) {
                        for (const par of [...parentChain(branchOwner), branchOwner]) {
                            for (const parAnc of await resolveAncChain(par))
                                ownerLayers.push(...await collectOwnBranch(parAnc, typeSteps));
                            ownerLayers.push(...await collectOwnBranch(par, typeSteps));
                        }
                    }
                }
                if (ownerLayers.length) {
                    const ownerHNodes = [];
                    for (const ol of ownerLayers) {
                        if (!ol || ol.real_dir === cur.real_dir || !ol.real_dir)
                            continue;
                        if (!fs.existsSync(path.join(ol.real_dir, relPath)))
                            continue;
                        let hNode = await ol.get_item(relPath).catch(() => null);
                        if (Array.isArray(hNode))
                            hNode = hNode.at(-1);
                        const mf = hNode?.meta_folder;
                        const dir = mf?.real_dir || '';
                        if (!mf || !dir || seenH.has(dir) || !fs.existsSync(dir))
                            continue;
                        seenH.add(dir);
                        ownerHNodes.push(hNode);
                    }
                    if (ownerHNodes.length)
                        hNodes.unshift(...ownerHNodes);
                }
                for (const hAnc of hNodes) {
                    for (const a of await resolveAncChain(hAnc)) {
                        if (a.meta_folder && a.meta_folder !== this.meta_folder)
                            folders.push(a.meta_folder);
                    }
                    folders.push(hAnc.meta_folder);
                }
            }

            // 5. Собственная ветка $folder узла (действует на сам узел и потомков) и SELF (meta_folder).
            //    Корень WORK: активные `/PLUGINS` — после `$server/$folder`; сам `$project`: его плагины — до `$project/$folder`.
            if (this === globalThis.WORK) {
                folders.push(...await collectOwnBranch(this, steps));
                if (structural)
                    folders.push(...await collectPluginLayers(this));
            }
            else {
                if (!isInsidePlugin(this) && (isProjectNode(this) || isUsersContainerNode(this)) && structural)
                    folders.push(...await collectPluginLayers(this));
                folders.push(...await collectOwnBranch(this, steps));
                if (isPluginItem(this))
                    folders.push(...await collectPluginOwnBranches(this));
            }
            folders.push(this.meta_folder);

            return this._dedupLayerFolders(folders);
        };
        if (cacheable) {
            const cache = this[R].cache;
            cache._tilde_layersKey = cacheKey;
            cache._tilde_layers = compute();
            return cache._tilde_layers;
        }
        return compute();
    }

    _dedupLayerFolders(raw) {
        const clean = raw.filter(Boolean);
        const keyOf = (f) => {
            const dir = String(f?.dir || '').replace(/\\/g, '/').replace(/^\.\//, '');
            if (dir && fs.existsSync(f.dir))
                return dir;
            return String(f?.real_dir || f?.path || '').replace(/\\/g, '/').replace(/^\.\//, '');
        };
        const rev = clean.toReversed();
        const out = [];
        const seen = new Set();
        for (const f of rev) {
            const key = keyOf(f);
            if (!seen.has(key)) {
                seen.add(key);
                out.unshift(f);
            }
        }
        return out;
    }

    /** Физические папки слоёв узла для RAG-проекции (включая цепочки inherit_ancestor). */
    async resolveLayerDirs() {
        const toWorkPath = (p) => {
            const s = String(p || '').replace(/\\/g, '/').replace(/^\./, '');
            return s.startsWith('/') ? s : '/' + s;
        };
        const dirs = [];
        const seen = new Set();
        const folders = await this._tilde_layers();
        for (let i = folders.length - 1; i >= 0; i--) {
            let d = folders[i];
            const seenRaw = new Set();
            for (let hops = 0; d && hops < 40; hops++) {
                const rawD = inheritRaw(d);
                if (seenRaw.has(rawD)) {
                    warnInheritCycle('resolveLayerDirs', folders[i], d);
                    break;
                }
                seenRaw.add(rawD);
                for (const raw of new Set([d.dir, d.real_dir])) {
                    const dir = toWorkPath(raw);
                    if (seen.has(dir))
                        continue;
                    seen.add(dir);
                    dirs.push(dir);
                }
                const next = await nextInheritAncestor(d);
                if (!next)
                    break;
                d = next;
            }
        }
        return dirs;
    }
    /**
     * Типы дочерних узлов, которые узел экспонирует в главном дереве среды WORK
     * (сущности среды vs внутренние классы данных и файлы).
     * Возвращает null, если ограничений по типам нет (кроме отсечения не-средовых узлов).
     */
    _mainTreeAllowedTypes() {
        if (this.type === '$server')
            return null;
        if (Array.isArray(this.DATA?.mainTreeChildren))
            return new Set(this.DATA.mainTreeChildren);
        if (typeof this.DATA?.mainTreeChildren === 'string')
            return new Set(this.DATA.mainTreeChildren.trim().split(/\s+/).filter(Boolean));
        const p = String(this.path || '');
        if ((this.type === '$domain' && (this.id === 'MODULES' || /\/MODULES$/.test(p)))
            || (this.type === '$folder' && /(?:^|\/)MODULES(?:\/|$)/.test(p)))
            return new Set(['$folder', '$module', '$provider', '$mcp']);
        if (this.type === '$folder')
            return null;
        if (this.parent?.type === '$server')
            return null;
        if (this.type === '$project' || this.type === '$structure' || this.DATA?.isRole)
            return new Set([this.type, '$structure', '$project', roleMetaNameSync()].filter(Boolean));
        if (this.type === '$module' || this.type === '$mcp' || this.type === '$user' || this.type === '$node' || this.type === '$ai')
            return new Set();
        if (this.type === '$provider')
            return new Set(['$ai']);
        return null;
    }

    _isMainTreeLeaf() {
        const allowed = this._mainTreeAllowedTypes();
        return allowed instanceof Set && allowed.size === 0;
    }

    /** Прямой дочерний класс корня WORK (раздел среды) — стиль определяется положением, а не флагами в старом class.js. */
    _isDirectRootClass() {
        const parent = this.parent;
        if (!parent || parent.parent != null || (parent.path || '') !== '')
            return false;
        return this instanceof FS.$class && !this.isMetaFolder;
    }

    /** Прямой корневой контейнер (раздел среды) под корнем WORK по метаданным класса. */
    _isRootContainerSection() {
        const parent = this.parent;
        if (!parent || parent.parent != null || (parent.path || '') !== '')
            return false;
        const d = this.DATA || {};
        return d.container === true
            || d.usersContainer === true
            || d.isNodesContainer === true
            || d.modelsContainer === true
            || d.modulesContainer === true;
    }

    _hasRootSectionFlag() {
        const d = this.DATA || {};
        if (d.rootSection === false)
            return false;
        return d.rootSection === true || this.rootSection === true || this._isRootContainerSection() || this._isDirectRootClass();
    }

    _hasShowTreeCountFlag() {
        const d = this.DATA || {};
        if (d.showTreeCount === false)
            return false;
        if (d.showTreeCount === true || this.showTreeCount === true)
            return true;
        return d.rootSection === undefined && (this._isRootContainerSection() || this._isDirectRootClass());
    }

    /** Узел скрыт в главном дереве (явно `hiddenInTree` или контейнер с `dataClassesContainer`). */
    _isHiddenInTree() {
        const d = this.DATA || {};
        return d.hiddenInTree === true || d.dataClassesContainer === true;
    }

    _applyTreeSectionInfo(out) {
        if (!out || typeof out !== 'object')
            return out;
        if (this._hasRootSectionFlag())
            out.rootSection = true;
        if (this._hasShowTreeCountFlag())
            out.showTreeCount = true;
        // Старый раздел классов данных (/CLASSES с dataClassesContainer:true) больше не показываем
        // в главном дереве; файлы и объекты в work.db не трогаем.
        if (this._isHiddenInTree() || out.dataClassesContainer === true)
            out.hiddenInTree = true;
        return out;
    }

    _filterMainTreeItems(items) {
        if (!Array.isArray(items) || !items.length)
            return items || [];
        // hiddenInTree скрывает узел в главном дереве (файлы и данные при этом не удаляются).
        const isHidden = (it) => typeof it?._isHiddenInTree === 'function'
            ? it._isHiddenInTree()
            : (it?.DATA?.hiddenInTree === true || it?.DATA?.dataClassesContainer === true);
        const visible = items.filter(it => it && !isHidden(it));
        const allowed = this._mainTreeAllowedTypes();
        if (!allowed) {
            if (!this.parent || this.type === '$folder')
                return visible;
            return visible.filter(it => it.id?.[0] !== '$' && !it.DATA?.objects);
        }
        if (allowed.size === 0)
            return [];
        return visible.filter(it => {
            if (it.id?.[0] === '$')
                return false;
            return allowed.has(it.type);
        });
    }

    /**
     * Получить информацию о структуре элемента с возможностью раскрывать дочерние.
     * @param {object} [p]
     * @param {number} [p.deep] Глубина вложенности
     * @param {string} [p.mask] Фильтр по имени с * и ?
     * @param {string} [p.items] Тип элементов: items/files/folders
     * @param {string} [p.branch] 'classes' — вглубь только по классам (папки и файлы — одним уровнем)
     * @param {string} [p.tree] 'main' — режим главного дерева среды (без прикладных классов, модулей баз и файлов)
     * @returns {Promise<object>} Данные элемента и (опц.) дочерние; у вложенных — `hasItems`
     *   (есть ли у элемента дети: дереву не нужен отдельный `@items` ради стрелки раскрытия)
     */
    async info(p = {deep: 0}){
        p.deep = +p.deep || 0;
        const isMainTree = p.tree === 'main';
        let data = await this.json_model;
        if (!p.deep) {
            data = Object.assign({}, data);
            if (isMainTree) {
                data.mainTree = true;
                if (this._hasShowTreeCountFlag())
                    data.treeChildCount = await this._treeChildCount(p);
            }
            if (p.hasItems === true)
                data.hasItems = await this._hasItems(p.items, p);
            return this._applyTreeSectionInfo(data);
        }
        p.items ??= 'items';
        if (!['items', 'entries', 'files', 'folders', 'children'].includes(p.items))
            throw new Error('info: недопустимый список «' + p.items + '»');
        let items = (isMainTree && this._isMainTreeLeaf()) ? [] : await this[p.items];
        if (p?._ownLayerOnly)
            items = items.filter(i => i && !i.inherit_source);
        // снаружи — только видимое субъекту (вложенные уровни — тем же фильтром; для $handler фильтр роли/allowUse работает всегда)
        if (p.session || items.some(i => i instanceof FS.$handler))
            items = await (await import('./access/gateway.js')).visibleOnly(items, p);
        if (isMainTree)
            items = this._filterMainTreeItems(items);

        if(p.mask){
            const regexpMask = p.mask
                .replace(/[.+^${}()|[\]\\]/g, '\\$&') // экранируем спецсимволы regex
                .replace(/\*/g, '.*')                  // * -> любая последовательность
                .replace(/\?/g, '.');                   // ? -> один любой символ
            const regexp = new RegExp(`^${regexpMask}$`, 'i'); // i - регистронезависимо
            items = items.filter(i=>{
                return regexp.test(i.id);
            });
        }
        const own = items.length > 0;
        const childCount = items.length;
        p = Object.assign({}, p);
        p.deep--;
        p.hasItems = true;
        const flat = Object.assign({}, p, {deep: 0});
        items = items.map(i => (p.branch === 'classes' && !(i instanceof FS.$class)) ? i.info(flat) : i.info(p));
        items = await Promise.all(items);
        // Скрытые в главном дереве узлы (hiddenInTree, в т.ч. старый корень dataClassesContainer)
        // отфильтровываем после сборки info, когда флаг уже вычислен из class.js.
        if (isMainTree)
            items = items.filter(it => it && it.hiddenInTree !== true);
        const out = Object.assign({}, data, {[p.items]: items, hasItems: own});
        if (isMainTree) {
            out.mainTree = true;
            out.treeChildCount = items.length;
        }
        return this._applyTreeSectionInfo(out);
    }
    async _treeChildCount(p = {}) {
        try {
            if (this._isMainTreeLeaf())
                return 0;
            let items = await this.items;
            if (p?.session)
                items = await (await import('./access/gateway.js')).visibleOnly(items, p);
            return this._filterMainTreeItems(items).length;
        }
        catch { return 0; }
    }
    /** Есть ли у элемента дети в списке `list` (по умолчанию items — бизнес-вид дерева). */
    async _hasItems(list = 'items', p = {}){
        try {
            if (p?.tree === 'main') {
                if (this._isMainTreeLeaf())
                    return false;
                let items = await this[list];
                if (p?.session)
                    items = await (await import('./access/gateway.js')).visibleOnly(items, p);
                return this._filterMainTreeItems(items).length > 0;
            }
            const cached = this[R]?.cache?.[list];
            if (Array.isArray(cached))
                return cached.length > 0;
            if (this instanceof FS.$file && (list === 'items' || list === 'entries')) {
                const sfDir = this.storage_folder?.dir;
                if (!sfDir || !fs.existsSync(sfDir))
                    return false;
                const entries = fs.readdirSync(sfDir);
                return entries.some(name => name[0] !== '$' && name[0] !== '.' && name[0] !== '#');
            }
            if (this.constructor === FS.$folder && !this.isType && (list === 'items' || list === 'entries') && fs.existsSync(this.dir)) {
                const entries = fs.readdirSync(this.dir);
                return entries.some(name => name[0] !== '$' && name[0] !== '.' && name[0] !== '#');
            }
            const items = await this[list];
            return Array.isArray(items) && items.length > 0;
        }
        catch { return false; }
    }

    get $class(){
        let p = this;
        while (p) {
            if (p instanceof FS.$class)
                return p;
            p = p.parent;
        }
        return null;
    }

    static server_item = true;
    get lib(){
        return Promise.resolve(this._collect_tilde()).then(files => files.find(f=>f.id === 'lib'));
    }
    get $context(){
        let parent = this.parent;
        while(parent instanceof FS.$class){
           parent = parent.parent;
        }
        return parent?.$parent || null;
    }
    /** Контекстные триггеры (~triggers/*), обогащённые class.js и привязанные к владельцу */
    get _triggers(){
        return new AsyncPromise(async () => {
            const triggers = await this.get_item('~/triggers/*');
            const res = triggers?.reduce((res, item) => {
                res[item.id] = item;
                item.$context = this;
                return res;
            }, {}) || {};
            // файлы: плюс триггеры собственного класса-владельца
            // (`<мета>/triggers/<имя>/$trigger/`): цепочка ~ файла его пропускает
            if (this instanceof FS.$file) {
                try {
                    const own = await this.$owner?.meta_folder?.get_item('triggers/*');
                    for (const t of Array.isArray(own) ? own : (own ? [own] : [])) {
                        if (t?.id && !res[t.id]) {
                            res[t.id] = t;
                            t.$context = this;
                        }
                    }
                }
                catch { /* нет триггеров у класса */ }
            }
            return res;
        });
    }
    static _ownLayerMethods(real) {
        if (!real)
            return Promise.resolve([]);
        // Кэш живёт в this[R].cache: reset()/resetSubtree() его очищают, иначе новые
        // ~/methods/* не видны до пересоздания узла (было real._ownLayerMethodsPromise ??=).
        const cache = real[R]?.cache;
        if (cache?._ownLayerMethods)
            return cache._ownLayerMethods;
        const promise = (async () => {
            const list = [];
            const own = real._collect_own?.() || [];
            const isMethod = (item) =>
                item instanceof FS.$method
                || item?.constructor?.name === '$method'
                || item?.type === '$method'
                || item?.meta_folder?.id === '$method';
            const mDir = own.find(f => f.id === 'methods');
            if (mDir) {
                for (const item of (await mDir.children) || []) {
                    await item.init;
                    if (item?.id)
                        list.push(item);
                }
            }
            const aiDir = own.find(f => f.id === 'ai');
            if (aiDir) {
                for (const kid of (await aiDir.children) || []) {
                    if (!isMethod(kid))
                        continue;
                    await kid.init;
                    if (kid?.id)
                        list.push(kid);
                }
            }
            return list;
        })();
        if (cache)
            cache._ownLayerMethods = promise;
        return promise;
    }
    /** Каталог `$method`: `~/methods/*`. Прикладная `~/ai` — только дети-`$method`, не `~/ai/*`. */
    get _methods(){
        return new AsyncPromise(async ()=>{
            if (this.inherit_source && !fs.existsSync(this.dir)) {
                const src = this.real_source;
                if (src && src !== this)
                    return src._methods;
            }
            const res = {};
            const layers = await this._tilde_layers();
            const seenReal = new Set();
            const orderedReals = [];
            for (const layer of layers) {
                const chain = [];
                const visitedAnc = new Set();
                for (let cur = layer; cur; ) {
                    const rawCur = inheritRaw(cur);
                    if (visitedAnc.has(rawCur)) {
                        warnInheritCycle('_methods', layer, cur);
                        break;
                    }
                    visitedAnc.add(rawCur);
                    const real = cur.real_source || cur;
                    if (real?.real_dir && !seenReal.has(real.real_dir)) {
                        seenReal.add(real.real_dir);
                        chain.unshift(real);
                    }
                    cur = await nextInheritAncestor(cur);
                }
                orderedReals.push(...chain);
            }
            for (const real of orderedReals) {
                const methods = await $folder._ownLayerMethods(real);
                for (const item of methods) {
                    if (item?.id)
                        res[item.id] = item;
                }
            }
            return res;
        })
    }
    /**
     * Поднять `$method` на экземпляр: `item.prompt(params)` → handler.execute.
     * `this` снаружи — элемент; внутри execute — объект `$method`, `$context` — элемент.
     * Имя уже есть на прототипе или DATA — не трогать.
     */
    async _liftMethods() {
        if (this instanceof FS.$handler || this instanceof FS.$method || this instanceof FS.$trigger || this instanceof FS.$timer)
            return;
        let methods;
        try {
            methods = await this._methods;
        }
        catch {
            return;
        }
        if (!methods)
            return;
        for (const [id, handler] of Object.entries(methods)) {
            if (!id || id[0] === '_' || typeof handler?.execute !== 'function')
                continue;
            if (typeof this[id] === 'function')
                continue;
            const fn = {
                [id]: function (params = {}, post) {
                    handler.$context = this;
                    if (params && typeof params === 'object')
                        params.$context = this;
                    return handler.execute(params, post);
                },
            }[id];
            const effect = String(handler?.DATA?.effect || handler?.effect || '').trim().toLowerCase();
            if (effect)
                Object.defineProperty(fn, '$effect', { value: effect, enumerable: false, configurable: true });
            Object.defineProperty(this, id, {
                value: fn,
                writable: true,
                configurable: true,
                enumerable: true,
            });
        }
    }
    /**
     * Записи каталога: все дочерние элементы без скрытых (папки и файлы).
     * @returns {Promise<Array>} Массив элементов
     */
    get entries(){
        return new AsyncPromise(async ()=>{
            let children = await this.children;
            return children.filter(f => !f.isHidden);
        })
    }
    /**
     * Только файлы (без скрытых). Папки — в folders, всё вместе — в entries.
     * @returns {Promise<Array>} Массив файлов
     */
    get files(){
        return new AsyncPromise(async ()=>{
            let entries = await this.entries;
            return entries.filter(f => f instanceof FS.$file);
        })
    }
    /** Кэш сборки собственных файлов папки (сбрасывается вместе с this[R].cache в reset()). */
    _collect_own(){
        if (this[R]?.cache?._own_files)
            return [...this[R].cache._own_files];
        let files = [];
        let dir = this.dir;
        if (fs.existsSync(dir) && !fs.statSync(dir).isFile()) {
            for(let entry of fs.readdirSync(dir, {withFileTypes: true})){
                let id = entry.name;
                let path = dir + '/' + id;
                let file = FS.$file;
                let isDir = entry.isDirectory();
                if(entry.isSymbolicLink())
                    isDir = fs.statSync(path).isDirectory();
                if(isDir){
                    file = FS.$folder;
                    if(id[0] !== '$'){
                        let meta = fs.readdirSync(path).find(f=>f[0] === '$');
                        if(meta){
                            let data = fs.statSync(path + '/' + meta);
                            if(!data.isFile())
                                file = (FS[meta] || FS.$class)
                                // file = $class;
                        }
                        else if ((this.id === 'pages' && this.parent?.id === 'handlers')
                            || (this instanceof FS.$handler && !this.isMetaFolder && String(this.path || '').includes('/handlers/pages/'))) {
                            file = FS.$handler;
                        }
                    }
                }
                switch(id){
                    case this.meta_folder?.id:
                        file = this.meta_folder;
                        break;
                    case '$folder':
                        file = this.$folder;
                        break;
                    default:{
                        if(id[0] === '#')
                            continue;
                        file = file.build(id, this);
                    }
                }
                files.push(file);
            }
        }
        if(this.isMetaFolder){
            if(!files.find(f => f.id === '$folder'))
                files.push(this.parent.$folder)
        }
        if (this[R]?.cache)
            this[R].cache._own_files = files;
        return [...files];
    }
    /**
     * Единая точка сборки дочерних элементов: собственные файлы + наследуемые от предка.
     * @param {boolean} recursive Рекурсивно тянуть полный поток наследования
     *   (inherit_children), иначе — бизнес-вид (children): один уровень + скрытие
     *   типизирующих элементов прямого предка.
     * @returns {Promise<Array>} Массив элементов
     */
    _children(recursive = true){
        return new AsyncPromise(async ()=>{
            const parentCtx = inheritChildrenStorage.getStore();
            const selfRaw = inheritRaw(this);
            if (parentCtx?.chain?.has(selfRaw)) {
                warnInheritCycle('_children', parentCtx.root || this, this);
                return this.sortItems(this._collect_own(), this.inHistory);
            }
            const chain = parentCtx?.chain ? new Set(parentCtx.chain) : new Set();
            chain.add(selfRaw);
            const ctx = { root: parentCtx?.root || this, chain };
            return inheritChildrenStorage.run(ctx, async () => {
                let files = this._collect_own();
                let ids = new Set(files.map(f=>f.id));
                let ancestor = await nextInheritAncestor(this);
                if (ancestor && chain.has(inheritRaw(ancestor))) {
                    warnInheritCycle('_children', ctx.root, ancestor);
                    ancestor = null;
                }
                if(ancestor){
                    let a_files = recursive ? await ancestor.inherit_children : await ancestor.children;
                    if(!recursive && Reactor.equal(this.parent, ancestor))
                        a_files = a_files.filter(f => !f.isType);
                    for(let file of a_files){
                        if(!ids.has(file.id)){
                            ids.add(file.id);
                            file = this.constructor.inherit(file, this);
                            files.push(file);
                        }
                    }
                }
                return this.sortItems(files, this.inHistory);
            });
        })
    }
    /**
     * Бизнес-вид дерева: собственные файлы + один уровень наследования от предка.
     * Унаследованные типизирующие элементы ($-папки) от прямого предка скрываются.
     * @returns {Promise<Array>} Массив элементов
     */
    get children(){
        return this._children(false);
    }
    /**
     * Рекурсивный поток наследования (для ~/tilde): собственные файлы + всё,
     * что транзитивно наследуется от предков, включая типизирующие элементы.
     * Используется _collect_tilde и самим children (через ancestor.children).
     * @returns {Promise<Array>} Массив элементов
     */
    get inherit_children(){
        return this._children(true);
    }
    /**
     * Только папки (без скрытых).
     * @returns {Promise<Array>} Массив папок
     */
    get folders(){
        return new AsyncPromise(async ()=>{
            let entries = await this.entries;
            return entries.filter(f => f.constructor === FS.$folder);
        })
    }
    async _get_next_item(id, force_type){
        let children = await this.children;
        let item = children.find(f => f.id === id);
        if(!item && force_type){
            let real = await this.real_source._get_next_item(id);
            if(real){
                // inherit копирует [R].__data__ исходника — DATA должна быть собрана
                await real.init;
                item = this.constructor.inherit(real, this);
            }
            else
                item = force_type.build(id, this);

        }
        return item;
    }

    /**
     * Получить элемент по пути или массиву шагов (поддержка ~, @, *, .).
     * @param {string|Array} [path] Путь или массив шагов
     * @param {number} [deep] Глубина поиска
     * @param {*} [$tilde] Контекст tilde
     * @param {object} [params] Доп. параметры (доступ)
     * @returns {Promise<object|Array|null>} Элемент, массив элементов или null
     */
    async get_item(path = [], deep = 0, $tilde, params) {
        const item = this;
        const steps = this.constructor.parsePathSteps(path);
        // Self-префикс корня: /WORK/… ≡ /… (корень и есть WORK; ребёнка с таким id нет).
        // Только fallback (прямое дитя не трогаем), только от корня — остаток шагов,
        // включая ~/@/*, идёт штатным конвейером.
        if (this.parent == null) {
            const i = steps.findIndex(s => String(s || '').trim() !== '');
            if (i >= 0 && String(steps[i]).toLowerCase() === 'work') {
                try {
                    const kids = (await this.children) || [];
                    if (!kids.some(k => String(k.id || k.name || '').toLowerCase() === 'work'))
                        steps.splice(i, 1);
                }
                catch { /* ниже — штатный резолв */ }
            }
        }
        let step = steps.shift();
        const first_char = step?.[0];
        let result;
        // Дети узла для обхода `~`: шаблонный слой плагина отдаёт только собственные
        // физические элементы (без виртуальных унаследованных копий базовых узлов).
        const childrenFor = async (node) => {
            if (!$tilde)
                return node.children;
            const kids = await node.children;
            return isPluginTemplateNode(node) ? kids.filter(f => !f.inherit_source) : kids;
        };

        switch (first_char) {
            case undefined:
            case '': {
                if (deep && steps.join()) {
                    step = steps.shift();
                    let folders = [item];
                    result = [];
                    while (folders.length) {
                        let next = await folders.map(f => f.get_item(step, deep + 1, $tilde, params));
                        next = await Promise.all(next);
                        next = next.flat().filter(Boolean);
                        if (next.length) {
                            result = next;
                            break;
                        }
                        folders = folders.filter(f => !f.isMetaFolder);
                        if (!item.isType)
                            folders = folders.filter(f => !f.isType);
                        folders = folders.map(f => f ? childrenFor(f) : []);
                        folders = await Promise.all(folders);
                        folders = folders.flat().filter(Boolean);
                    }
                    if (result.length === 0) {
                        if (step[0] === '$' && item.id[0] === '$')
                            result = item;
                        else
                            result = null;
                    }
                    else
                        result = result.last;
                }
                else if ($tilde) {
                    await item?.init?.catch?.(() => null);
                    return WORK.getIndexForPage(item, $tilde);
                }
                else {
                    result = item;
                }
            } break;
            case '~': {
                const inherit = step.slice(1);
                if (inherit)
                    result = await item._collect_tilde({ inherit });
                else
                    result = await item._collect_tilde();
                const next = steps.shift();
                if (next)
                    result = result.filter(f => f.id === next);
                $tilde = item;
            } break;
            case '@': {
                result = await item[step.slice(1) || 'inherit_ancestor'];
                if (result === undefined) {
                    result = await childrenFor(item);
                    result = result.find(f => f.id === step);
                }
            } break;
            case '*': {
                result = (await childrenFor(item)).flat(Infinity).filter(Boolean);
                step = step.slice(1);
                if (step) {
                    result = result.filter(f => f.id.endsWith(step));
                }
            } break;
            case '.': {
                if (step === '.')
                    result = item;
            }
            default: {
                if (!result && item.constructor.server_item && step === 'index.html') {
                    switch (item.type) {
                        case '$handler': {
                            await item?.init?.catch?.(() => null);
                            return WORK.getIndexForPage(item, $tilde);
                        }
                        case '$folder': {
                            result = await item._get_next_item(step);
                            if (!result) {
                                const file = await item._get_next_item(item.id + '.js');
                                if (file) {
                                    result = WORK.getIndexForTest(file);
                                }
                            }
                        }
                    }
                }
                if (!result) {
                    result = await childrenFor(item);
                    result = result.find(f => f.id === step);
                }
            } break;
        }
        if (result) {
            if (steps.length > 0) {
                deep++;
                if (Array.isArray(result)) {
                    result = result.filter(f => !f.isMetaFolder);
                    if (!item.isType)
                        result = result.filter(f => !f.isType);
                    result = result.map(child => child.get_item(steps, deep, $tilde, params));
                    result = await Promise.all(result);
                    result = result.flat(Infinity).filter(Boolean);
                }
                else
                    result = await result.get_item(steps, deep, $tilde, params);
            }
        }
        else if (steps.includes('*'))
            result = [];

        if (Array.isArray(result)) {
            if (steps.last === 'index.html')
                result = result.last;
            else if (result.length && result.last?.info)
                await Promise.all(result.map(child => child.init));
            else if ($tilde && !result.length)
                result = null;
        }
        else
            await result?.init;

        // TODO: фильтрация результата через canSee
        return result;
    }
    async execute(p = {}){
        await this.init;
        // После init исполняемый execute должен появиться из class.js (DATA)
        // собственным свойством экземпляра. Иначе — бесконечная рекурсия.
        if (!Object.getOwnPropertyDescriptor(this, 'execute'))
            throw new Error(`execute не определён в class.js: ${this.path}`);
        return this.execute(p);
    }
    download(){
        return 'todo for $folder'
    }
    /**
     * Сохранить несколько файлов (FormData, URL-загрузка или массив файлов).
     * При наличии сообщения/нескольких файлов — одна лог-запись через save_message
     * (content + includes), без физического files.pack.
     * @param {object} [params]
     * @param {object} [params.post] {files, urls, message}
     * @param {string} [params.message] Текст сообщения (предпочтительно)
     * @returns {Promise<object|Array>} Лог-запись сообщения, либо массив файловых логов при ignore_save_logs
     */
    async save_files(params = {}){
        let {post} = params;
        if (post?.urls?.length)
            await this.assertAccess(params, FS.$class.ACCESS_LEVEL.WRITE);

        let files = post?.urls?.map(async url=>{
            const { guardedGet } = await import('../host/net-guard.js');
            const res = await guardedGet(url, { maxBytes: 100 * 1024 * 1024, timeoutMs: 60_000 });
            if (res.status !== 200)
                throw new Error(`Загрузка «${url}»: HTTP ${res.status}`);
            const finalUrl = new URL(res.url || url);
            let rawName = finalUrl.pathname.split('/').filter(Boolean).pop() || '';
            try { rawName = decodeURIComponent(rawName); }
            catch { /* оставляем как есть */ }
            let name = safeNodeName(rawName);
            let ext = FS.$file.fileExt(name);
            const type = String(res.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
            if (!name || !ext) {
                // URL без имени/расширения — безопасное имя из MIME-типа ответа (как прежний type.replace('/', '.'))
                name = safeNodeName(type ? type.replace('/', '.') : 'download') || 'download';
                ext = FS.$file.fileExt(name);
            }
            const folder = ext ? await FS.$file.saveFolder(ext) : 'etc';
            const td = ext ? await FS.$file.typeData(ext).catch(() => null) : null;
            const acceptType = String(td?.contentType || '').split(';')[0].trim().toLowerCase();
            const fail = () => {
                throw new Error(`Несоответствие ожидаемого типа файла "${acceptType || (['image', 'video', 'audio'].includes(folder) ? folder + '/*' : folder === 'text' ? 'text/*' : ext || 'application/octet-stream')}" полученному "${type || 'без content-type'}"`);
            };
            if (['image', 'video', 'audio'].includes(folder)) {
                if (!type.startsWith(folder + '/'))
                    fail();
            } else if (folder === 'text') {
                if (!FS.$file.isTextContentType(type))
                    fail();
            } else if (acceptType) {
                if (type !== acceptType && type !== 'application/octet-stream')
                    fail();
            } else if (type && /^(image|video|audio)\//.test(type)) {
                fail();
            }
            return { buffer: res.body, name };
        }) || [];
        files = await Promise.all(files);
        if(post?.files)
            files.push(...post?.files)

        const hasMessage = params.message != null || post?.message;
        let logs = files?.map(file=>{
            let p = Object.assign({}, params);
            if(file.originalFilename){
                p.filename = p.id = file.originalFilename;
                p.post = file;
            }
            else{
                p.filename = p.id = file.name;
                p.post = file.buffer;
            }

            p.ignore_save_logs = params.ignore_save_logs || hasMessage;
            delete p.message;
            return this.save_file(p);
        }) || []

        logs = await Promise.all(logs);

        // скачанные по URL — внешний источник (8.2): агент читает их как чужой текст
        {
            const urlCount = post?.urls?.length || 0;
            if (urlCount) {
                const { markExternal } = await import('./external-source.js');
                for (let i = 0; i < urlCount && i < logs.length; i++)
                    if (logs[i]?.path)
                        markExternal(logs[i].path, 'web');
            }
        }
        if (params.ignore_save_logs)
            return logs;

        let content = '';
        if (typeof params.message === 'string')
            content = params.message.trim();
        else if (post?.message?.path)
            content = (await fsp.readFile(post.message.path, 'utf-8')).trim();
        else if (post?.message && Buffer.isBuffer(post.message))
            content = post.message.toString('utf-8').trim();
        else if (typeof post?.message === 'string')
            content = post.message.trim();

        const includes = [];
        if (params.metadata?.path)
            includes.push(params.metadata.path.startsWith('/') ? params.metadata.path : '/' + params.metadata.path);
        for (const l of logs) {
            const p = l?.path;
            if (p)
                includes.push(p.startsWith('/') ? p : '/' + p);
        }

        if (!content && includes.length)
            content = includes.map(p => p.split('/').pop()).filter(Boolean).join(', ');

        if (!content && !includes.length)
            return logs;

        const storage = this.$owner || this.$class || this;
        if (typeof storage.save_message !== 'function')
            throw new Error('save_files: нет save_message у владельца');
        return storage.save_message({
            ...params,
            message: content,
            includes,
        });
    }

    /**
     * Создать или перезаписать файл в этой папке с записью в историю (→ history → log).
     * Файл данных (расширение из $class.data_types): точка `{folders}/{date}/{time}.{uid}.{ext}`, без копии в history/.
     * Для правки существующего $file — file.save / file.edit.
     * @param {object} [params]
     * @param {string} params.filename Имя файла (новое — через safeNodeName; существующее не переименовывается)
     * @param {string} params.folder Имя дополнительной директории
     * @param {string|Buffer|object} params.post Содержимое (строка, Buffer или объект с path)
     * @param {string} [params.message] Текст для log.content
     * @returns {Promise<object>} Запись лога (path = history-снимок или файл данных)
     */
    async save_file(params = {}) {
        await this.assertAccess(params, FS.$class.ACCESS_LEVEL.WRITE);
        if (!params.filename)
            throw new Error('Не указано имя сохраняемого файла');
        await this._sanitizeWriteTarget(params);
        if (this.$class && await this.$class.is_data_type(params.filename))
            return this.save_data_file(params);

        // полная проверка конфликта цепочки типа при записи в $folder/$class/...
        const subfolders = params.folder ? String(params.folder).split('/').filter(Boolean) : [];
        if (subfolders.length) {
            const fullSegs = [...String(this.path || '').split('/').filter(Boolean), ...subfolders];
            let idx = -1;
            for (let i = 2; i < fullSegs.length; i++) {
                if (fullSegs[i] === '$class' && fullSegs[i - 1] === '$folder' && fullSegs[i - 2].startsWith('$'))
                    idx = i;
            }
            if (idx >= 0) {
                const typeSegs = [];
                for (let i = idx + 1; i < fullSegs.length && fullSegs[i].startsWith('$'); i++)
                    typeSegs.push(fullSegs[i]);
                if (typeSegs.length) {
                    const ownerPath = '/' + fullSegs.slice(0, idx - 2).join('/');
                    const owner = ownerPath === '/' ? globalThis.WORK : await globalThis.WORK?.get_item?.(ownerPath).catch(() => null);
                    if (owner)
                        await FS.$class.assertTypeBranchChain(owner, typeSegs);
                }
            }
        }
        // полный путь к директории сохранения
        let dir = this.dir;
        // подпапки относительно this: файл — элемент своей папки (история — рядом с ним, не `.a/b.x`)
        if (params.folder) {
            dir += '/' + params.folder;
            // для правильной работы сохранения history и log
            delete params.folder;
        }
        assertInside(this.dir, dir);

        const leafPath = dir + '/' + params.filename;
        if (!fs.existsSync(leafPath)) {
            const safe = safeNodeName(params.filename);
            if (!safe)
                throw new Error('save_file: пустое имя файла после нормализации');
            params.filename = safe;
        }

        if (!fs.existsSync(dir)) {
            fs.mkdirSync(dir, { recursive: true });
            this.parent.reset();
            this.reset();
        }

        // полный путь к файлу
        const path = dir + '/' + params.filename;
        assertInside(this.dir, path);
        // R2 (final 8.30): файл памяти — только инструмент memory (метка Symbol, memory-mark.js);
        // call/агентские записи/writeBinary/restore_from_history метки не имеют — отказ
        assertNotMemory(path, params);
        // файл из формы загрузки — внешний источник: агент будет читать его как чужой текст (external-source.js)
        const fromUpload = !!params?.post?.path;
        const directClassJsSave = !params._skipVersionBump
            && this.isMetaFolder
            && this.parent instanceof FS.$class
            && !subfolders.length
            && params.filename === 'class.js'
            && typeof params.post === 'string';
        let dataToWrite = params.post;
        // Задача (.task) запоминает создателя: участник USERS роли видит только свои задачи,
        // а BOSS роли и вышестоящие BOSS видят все (канон п. 4.1).
        if (/\.task$/i.test(String(params.filename || '')) && dataToWrite && !fs.existsSync(path)) {
            try {
                const raw = Buffer.isBuffer(dataToWrite) ? dataToWrite.toString('utf-8') : String(dataToWrite);
                const body = JSON.parse(raw);
                if (body && typeof body === 'object' && body.type === 'task' && !body.author) {
                    const uid = FS.$class.resolveUid(params) || String(params?.session?.uid || params?.sender || '').trim();
                    if (uid) {
                        body.author = uid;
                        body.authorUid = uid;
                        dataToWrite = JSON.stringify(body, null, 2);
                    }
                }
            }
            catch { /* не JSON — обычный файл */ }
        }
        if (directClassJsSave) {
            const verInfo = inspectTopLevelVersion(dataToWrite);
            if (verInfo) {
                const targetVer = fs.existsSync(path)
                    ? nextClassVersion(readClassVersionFromDiskSync(path))
                    : (verInfo.version?.parsed ?? 0);
                dataToWrite = patchTopLevelVersion(dataToWrite, targetVer);
                params.post = dataToWrite;
            }
        }
        if (params?.post?.path) {
            // путь на диске доверяем только настоящей загрузке из формы (upload-mark.js): объект из JSON-тела не принимается
            if (!isUpload(params.post))
                throw new Error('save_file: файл принимается только из формы загрузки (multipart/form-data)');
            if (params?.post?.originalFilename) {
                let isRenamed = true;
                try {
                    await fsp.rename(params.post.path, path);
                }
                catch (err) {
                    isRenamed = false;
                }

                if (!isRenamed) {
                    await fsp.copyFile(params.post.path, path);
                    await fsp.rm(params.post.path);
                }
            }
            else {
                await fsp.copyFile(params.post.path, path);
            }

            if (params.post.fieldName === 'message') {
                params.post = await fsp.readFile(path, { encoding: 'utf-8' });
            }
        }
        else {
            const data = dataToWrite;
            await fsp.writeFile(path, data, Buffer.isBuffer(data) ? undefined : params);
        }

        let holder = this;
        for (const seg of subfolders) {
            holder = await holder._get_next_item(seg, FS.$folder);
            holder.reset();
        }
        const file = await holder._get_next_item(params.filename, FS.$file);
        file.reset();
        this.reset();
        if (fromUpload) {
            const { markExternal } = await import('./external-source.js');
            markExternal(file.path, 'upload');
        }
        globalThis.WORK_RAG?.invalidate?.(path);
        // Правка слоя обязана менять поведение без рестарта: сносим только затронутые кэши сборки.
        if (params.filename === 'class.js') {
            resetMergeCaches({ files: [path] });
            if (directClassJsSave)
                this.parent?.reset?.();
        }
        if (!params._skipVersionBump && !directClassJsSave) {
            const ownerForBump = findOwningClassForMetaChange(holder, path);
            if (ownerForBump) {
                await ownerForBump.bumpClassVersion?.().catch(() => {});
                resetMergeCaches({ files: [path] });
            }
        }
        return await FS.$file.save_to_history.call(file, params);
    }

    /**
     * Может ли автор записи создавать системные имена (`$…` типизаторы, `#…`, скрытые `.…`)
     * и выходить за пределы зон: внутренние вызовы ядра, DEV, ADMIN.
     * Остальным такие имена запрещены — иначе в своей зоне можно создать `$handler/class.js`,
     * который сервер исполнит при обращении.
     */
    async _canUseSystemNames(params = {}) {
        const session = params?.session;
        if (DEV_MODE || !session || session.$user === globalThis.WORK)
            return true;
        const owner = this.$owner || this.$class;
        if (!owner)
            return false;
        if (await owner._isWorkBoss?.(params))
            return true;
        const roles = await owner.roles(params);
        return roles.includes('BOSS');
    }

    /** Нормализовать имя и подпапку записи из пользовательского ввода (params.filename / params.folder). */
    async _sanitizeWriteTarget(params) {
        const system = await this._canUseSystemNames(params);
        if (!isPlainName(params.filename)) {
            const safe = safeNodeName(params.filename);
            if (!safe)
                throw new Error('save_file: недопустимое имя файла');
            params.filename = safe;
        }
        if (!system && /^[$#.]/.test(params.filename))
            throw new Error('save_file: системные и скрытые имена создаёт только администратор');
        if (params.folder != null && params.folder !== '') {
            params.folder = safeRelPath(params.folder, { allowSystem: system });
            if (!params.folder)
                delete params.folder;
        }
        return params;
    }

    /** Файл данных: JSON-точка в папке расширения (она же история). */
    async save_data_file(params = {}) {
        const relName = params.folder
            ? String(params.folder).replace(/\/$/, '') + '/' + params.filename
            : params.filename;
        if (params.folder)
            delete params.folder;
        const parsed = parseDataFilename(relName);
        if (!parsed.ext)
            throw new Error('save_file: файл данных без расширения');
        const body = await readDataPost(params.post);
        body.name ??= parsed.name;
        if (params.role && !body.role)
            body.role = params.role;
        const time = dataFileTime(body, params);
        body.time = time;
        params.time = time;
        const actor = params.session;
        let uid = actor?.uid;
        if (!uid) {
            if (actor === globalThis.WORK)
                uid = WORK.id;
            else
                uid = actor?.$user?.id || actor?.id || 'system';
        }
        if (actor && actor !== globalThis.WORK && !actor.uid)
            params.session = { uid, $user: actor.$user || actor };
        if (typeof globalThis.WORK_DATA_SAVE_PREPARE === 'function') {
            try {
                await globalThis.WORK_DATA_SAVE_PREPARE({ ext: parsed.ext, body, params, uid: params.session?.uid || uid });
            }
            catch (e) { console.warn('[data-save-prepare]', e?.message || e); }
        }
        params.dateTime = new Date(time);
        const stamp = typeof params.dateTime.toISOTimezoneString === 'function'
            ? params.dateTime.toISOTimezoneString()
            : params.dateTime.toISOString();
        params.date = stamp.slice(0, 10).split('.').toReversed().join('-');
        const dir = this.dir + '/' + [...parsed.folders, params.date].join('/');
        // папка точки и ролевой зоны создаётся впервые — все новые предки (включая meta_folder) должны увидеть её сразу
        const missingParents = [];
        for (let p = this; p && !fs.existsSync(p.dir); p = p.parent) {
            if (p.parent)
                missingParents.push(p.parent);
        }
        fs.mkdirSync(dir, { recursive: true });
        for (const p of missingParents)
            p.reset?.();
        // имя точки — время.автор.ext: одинаковое время (пакетный импорт, запись в ту же мс)
        // не должно перезаписать другой объект — сдвигаем на 1 мс до свободного имени
        let id, json;
        for (let shift = 0; ; shift++) {
            if (shift > 1000)
                throw new Error('save_file: нет свободного имени файла данных');
            body.time = time + shift;
            id = body.time + '.' + uid + '.' + parsed.ext;
            json = JSON.stringify(body);
            try {
                await fsp.writeFile(dir + '/' + id, json, { encoding: 'utf-8', flag: 'wx' });
                break;
            }
            catch (e) {
                if (e.code !== 'EEXIST')
                    throw e;
            }
        }
        params.time = body.time;
        params.dateTime = new Date(body.time);
        params.post = json;
        params.message = json;
        let folder = this;
        for (const step of [...parsed.folders, params.date]) {
            folder = await folder._get_next_item(step, FS.$folder);
            if (!folder)
                throw new Error('save_file: нет папки ' + step);
            await folder.save();
        }
        const file = await folder._get_next_item(id, FS.$file);
        const res = await FS.$file.save_to_log.call(file, params);
        folder.reset();
        this.reset();
        res.id = body.time + '.' + uid;
        return res;
    }

    write_streams = Object.create(null);
    /** Внутреннее открытие/возврат потока записи (без проверки прав — её делает вызывающий метод). */
    async _openWriteStream(params = {}, { ownerUid = '' } = {}) {
        if(!params.filename)
            throw new Error('Не указано имя сохраняемого файла')
        await this._sanitizeWriteTarget(params);
        delete params.folder;
        // Владелец потока фиксируется атомарно (после await санитайзера), сменить его нельзя.
        if (ownerUid) {
            const existing = this.write_streams[params.filename];
            if (existing?.ownerUid && existing.ownerUid !== ownerUid)
                throw new Error('Доступ запрещён');
        }

        if(!fs.existsSync(this.dir)){
            fs.mkdirSync(this.dir, { recursive: true });
            this.parent?.reset?.();
        }
        const dir = this.dir + '/' + params.filename;
        assertInside(this.dir, dir);

        let obj = this.write_streams[params.filename];
        if (!obj) {
            obj = this.write_streams[params.filename] = {
                filename: params.filename,
                dir,
                stream: null,
                writing: null,
                idleTimer: null,
                orphanTimer: null,
                started: false,
                finalizing: null,
                ownerUid: ownerUid || '',
                contentType: params.contentType || '',
            };
        }
        if (ownerUid && !obj.ownerUid)
            obj.ownerUid = ownerUid;
        if (!obj.stream || obj.stream.destroyed || obj.stream.closed) {
            // пауза в потоке закрывает дескриптор, но не теряет уже полученные данные: дозапись в тот же файл
            const append = obj.started && fs.existsSync(dir);
            obj.stream = fs.createWriteStream(dir, { flags: append ? 'a' : 'w' });
            obj.stream.on('error', (err) => console.warn('[write_stream]', obj.filename, err?.message || err));
            obj.started = true;
        }
        this._touchWriteStream(obj);
        await obj.writing;
        return obj;
    }
    _touchWriteStream(obj) {
        clearTimeout(obj.idleTimer);
        clearTimeout(obj.orphanTimer);
        obj.idleTimer = setTimeout(() => {
            if (obj.writing) {
                this._touchWriteStream(obj);
                return;
            }
            const s = obj.stream;
            obj.stream = null;
            try { s?.end?.(); } catch { /* уже закрыт */ }
            // страховка от зависших записей (браузер закрылся, не прислав close): финализируем без получателей
            obj.orphanTimer = setTimeout(() => {
                this._finishWriteStream({ filename: obj.filename, receivers: [] }).catch(() => {});
            }, 15 * 60_000);
            obj.orphanTimer?.unref?.();
        }, 12_000);
        obj.idleTimer?.unref?.();
    }
    async _appendWriteStream(params = {}, opts = {}) {
        const obj = await this._openWriteStream(params, opts);
        const prev = obj.writing || Promise.resolve();
        const run = prev.catch(() => {}).then(() => new Promise((resolve, reject) => {
            const stream = obj.stream;
            if (!stream || stream.destroyed || stream.closed) {
                reject(new Error('Поток записи закрыт'));
                return;
            }
            stream.write(params.post, (err) => err ? reject(err) : resolve(true));
        }));
        obj.writing = run;
        try {
            return await run;
        }
        finally {
            if (obj.writing === run)
                obj.writing = null;
        }
    }
    async _finishWriteStream(params = {}) {
        const name = params.filename;
        if (!name)
            throw new Error('Не указано имя сохраняемого файла');
        const obj = this.write_streams[name];
        if (!obj)
            return false;
        if (obj.finalizing)
            return obj.finalizing;
        clearTimeout(obj.idleTimer);
        clearTimeout(obj.orphanTimer);
        obj.finalizing = (async () => {
            try { await obj.writing; } catch { /* ошибки записи не блокируют закрытие */ }
            const stream = obj.stream;
            obj.stream = null;
            if (stream && !stream.destroyed && !stream.closed) {
                await new Promise((resolve) => {
                    let done = false;
                    const fin = () => { if (!done) { done = true; resolve(); } };
                    stream.once('finish', fin);
                    try { stream.end(fin); } catch { fin(); }
                    setTimeout(fin, 2000)?.unref?.();
                });
            }
            delete this.write_streams[name];
            this.reset();
            const file = await this._get_next_item(name, FS.$file);
            file?.reset?.();
            return await FS.$file.save_to_history.call(file, params);
        })();
        return obj.finalizing;
    }
    /** Записать файл точки в историю без проверки WRITE (внутренний помощник методов плагинов). */
    async _save_file_history(file, params = {}) {
        return await FS.$file.save_to_history.call(file, params);
    }
    async get_write_stream(params) {
        await this.assertAccess(params, FS.$class.ACCESS_LEVEL.WRITE);
        return this._openWriteStream(params);
    }
    async close_write_stream(params) {
        await this.assertAccess(params, FS.$class.ACCESS_LEVEL.WRITE);
        await this._sanitizeWriteTarget(params);
        if (params.folder) {
            let holder = this;
            for (const seg of params.folder.split('/').filter(Boolean))
                holder = await holder._get_next_item(seg, FS.$folder);
            return holder.close_write_stream({ ...params, folder: undefined });
        }
        return this._finishWriteStream(params);
    }
    async write_to_stream(params) {
        await this.assertAccess(params, FS.$class.ACCESS_LEVEL.WRITE);
        if (!params?.filename)
            throw new Error('Не указано имя сохраняемого файла');
        await this._sanitizeWriteTarget(params);
        return this._appendWriteStream(params);
    }
    /** Собрать актуальные ICE-серверы (STUN/TURN) от активных модулей с методом get_ice_servers. */
    async call_ice_servers(params = {}) {
        const uid = String(FS.$class?.resolveUid?.(params) || params?.session?.uid || "").trim();
        if (!uid)
            throw new Error('Требуется вход');
        const out = [];
        const seen = new Set();
        const pushEntry = (entry) => {
            if (!entry || typeof entry !== 'object')
                return;
            const rawUrls = Array.isArray(entry.urls) ? entry.urls : [entry.urls];
            const cleanUrls = rawUrls
                .map(u => String(u || '').trim())
                .filter(u => /^(?:stuns?|turns?):/i.test(u));
            if (!cleanUrls.length)
                return;
            const key = `${cleanUrls.join(',')}|${entry.username || ''}`;
            if (seen.has(key))
                return;
            seen.add(key);
            const rec = { urls: cleanUrls.length === 1 ? cleanUrls[0] : cleanUrls };
            if (typeof entry.username === 'string' && entry.username)
                rec.username = entry.username;
            if (typeof entry.credential === 'string' && entry.credential)
                rec.credential = entry.credential;
            out.push(rec);
        };
        const root = globalThis.WORK;
        const scopes = [];
        const seenScopes = new Set();
        const addScope = (node) => {
            if (!node)
                return;
            const k = String(node.path || node.short || node.id || '');
            if (k && seenScopes.has(k))
                return;
            if (k)
                seenScopes.add(k);
            scopes.push(node);
        };
        for (let p = this; p; p = p.parent) {
            if (p.DATA?.isProject === true)
                addScope(p);
        }
        const topKids = (await Promise.resolve(root?.children || root?.items || []).catch(() => [])) || [];
        for (const container of topKids) {
            if (!container)
                continue;
            try { await container.init; } catch { continue; }
            if (container.DATA?.usersContainer === true)
                addScope(container);
        }
        for (const container of topKids) {
            if (!container)
                continue;
            try { await container.init; } catch { continue; }
            if (container.DATA?.modulesContainer === true)
                addScope(container);
        }
        const blockedIds = new Set();
        const blockedPaths = new Set();
        for (const scope of scopes) {
            const mods = (await Promise.resolve(scope?.children || scope?.items || []).catch(() => [])) || [];
            for (const mod of mods) {
                if (!mod)
                    continue;
                try { await mod.init; } catch { continue; }
                const modId = String(mod.id || '').trim();
                const modPath = String(mod.path || '').trim();
                const anc = typeof mod.DATA?.ancestor === 'string' ? mod.DATA.ancestor.trim() : '';
                if (mod.DATA?.disabled === true) {
                    if (modId) blockedIds.add(modId);
                    if (anc) blockedPaths.add(anc);
                    continue;
                }
                if ((modId && blockedIds.has(modId)) || (modPath && blockedPaths.has(modPath)))
                    continue;
                if (typeof mod.get_ice_servers !== 'function')
                    continue;
                try {
                    const res = await mod.get_ice_servers(params);
                    const list = Array.isArray(res) ? res : (Array.isArray(res?.iceServers) ? res.iceServers : []);
                    for (const e of list)
                        pushEntry(e);
                }
                catch { /* недоступный провайдер не блокирует звонок */ }
            }
        }
        pushEntry({ urls: 'stun:stun.sipnet.ru:3478' });
        return { ok: true, iceServers: out };
    }
    get time(){
        return this.stat.mtime?.getTime() || 0;
    }
    /** Роли пользователя делегируются классу-владельцу ($class). */
    async roles(params = {}) {
        const cls = this.$class;
        if (cls && cls !== this)
            return cls.roles(params);
        return [];
    }
    /** Объявленные роли точки делегируются классу-владельцу ($class). */
    get declared_roles() {
        const cls = this.$class;
        if (cls && cls !== this)
            return cls.declared_roles;
        return {};
    }
    reset(initiator, opts){
        // Узел уже освобождён (Reactor.dispose в resetSubtree/build): не трогаем его геттеры
        // повторно — иначе inherit-обёртка могла бы заново подписаться на живой источник.
        if (this[R]?.__disposed)
            return true;
        this[R].cache = {};
        // Сброшенный кэш слоя унаследованного узла должен очистить и донора (real_source).
        if (this.inherit_source) {
            try {
                const real = this.real_source;
                if (real && real !== this)
                    delete real[R]?.cache?._ownLayerMethods;
            }
            catch { /* цикл inherit_source — не повод ронять reset */ }
        }
        if (!opts?.localOnly && (!this.parent || this.DATA?.modulesContainer === true || this.DATA?.modelsContainer === true))
            import('./class/module-status.js').then(m => m.clearModulesScanCache?.()).catch(() => {});
        if (opts?.localOnly)
            return true;
        let key = this.short;
        for(let session of Object.values($server.sessions)){
            for(let id in session.sockets){
                let socket = session.sockets[id];
                let list = [...(socket.events || [])].filter(e=>isSubscribedTo(e, key));
                if(list.length) // todo возможно надо посылать события всем в списке
                    sendWsRaw(socket, JSON.stringify({path: key, initiator: initiator?.id}));
            }
        }
        if(!(this instanceof FS.$class) && !opts?.selfOnly){

            if(this.id === 'class.js'){
                const srv = $server;
                if (typeof srv.invalidateMergeCaches === 'function')
                    srv.invalidateMergeCaches([this.real_dir]);
                else {
                    const keys = Object.keys(srv.merges || {}).filter(key => key.split(';').includes(this.real_dir));
                    for (const key of keys)
                        delete srv.merges[key];
                }
                // Типизаторы файлов могли измениться — пересобрать по требованию
                FS.$file.__ext_scripts__ = Object.create(null);
                FS.$file.__type_data__ = Object.create(null);
                this.$owner?.debounce('reset_owner', ()=>{
                    this.$owner.reset(initiator || this);
                }, 100)
            }
            this.parent?.debounce('reset_parent', ()=>{
                this.parent.reset(initiator || this);
            }, 100)
        }
        return true;
    }
    /**
     * Полностью сбросить кэши узла и всех вложенных элементов в памяти.
     * Нужен после пакетного обновления файлов (архив/Маркетплейс): поверхностный reset()
     * корня оставляет у вложенных папок старые _own_files и __items__, из-за чего новые
     * и перемещённые handlers/ не находятся до перезапуска сервера.
     */
    resetSubtree() {
        const startedAt = Date.now();
        metricsInc('resetSubtree');
        try {
        const seen = new Set();
        const walk = (node) => {
            if (!node || typeof node !== 'object' || seen.has(node))
                return;
            seen.add(node);
            node.reset?.(undefined, { localOnly: true });
            const items = node.__items__;
            if (items && typeof items === 'object') {
                for (const key of Object.keys(items)) {
                    const child = items[key];
                    // dispose ДО walk: reset() внутри walk очищает кэш, а dispose должен успеть
                    // снять узел с hosts значений кэша и deps источников (иначе старые узлы
                    // навсегда удерживались предками и общими значениями — утечка на каждый сброс).
                    try { Reactor.dispose(child); } catch { /* ignore */ }
                    walk(child);
                    delete items[key];
                }
            }
        };
        walk(this);
        // Кэши предков могли ссылаться на удалённые элементы (например, WORK.$folder →
        // meta_folder.__items__['$folder']): без сброса слот пересоздаётся inherited-обёрткой
        // над осиротевшим оригиналом, и цепочка inherit_ancestor зацикливается.
        let parent = this.parent;
        const seenParents = new Set();
        while (parent && !seenParents.has(inheritRaw(parent))) {
            seenParents.add(inheritRaw(parent));
            try { parent.reset?.(undefined, { localOnly: true }); }
            catch { /* ignore */ }
            parent = parent.parent;
        }
        resetMergeCaches({ files: [] });
        return this;
        }
        finally {
            metricsTiming('resetSubtree', Date.now() - startedAt);
        }
    }
    /**
     * Создать эту папку на диске (mkdir), если ещё нет.
     * Не путать с save_file (новый файл) и $file.save (контент файла).
     * @returns {Promise<$folder>} this
     */
    async save(){
        if(!fs.existsSync(this.real_dir)){
            fs.mkdirSync(this.real_dir, { recursive: true });
            let parent = this.parent;
            let ancestors = [];
            while(parent){
                ancestors.push(parent)
                parent = parent.inherit_source;
            }
            while(parent = ancestors.pop()){
                parent.reset();
            }
            this.reset();
        }
        return this;
    }

    /**
     * @deprecated create только на $class. Файл — save_file; папки — ensure_folder / save_file.
     */
    async create(p = {}) {
        throw new Error(
            'create есть только у $class (новый класс). Файл — save_file({ filename, post }); папки — ensure_folder или при save_file',
        );
    }

    /**
     * Создать пустую папку (mkdir), если ещё нет.
     * @param {object} [p]
     * @param {string} p.id Имя папки
     * @returns {Promise<object>} Папка
     */
    async ensure_folder(p = {}) {
        await this.assertAccess(p, FS.$class.ACCESS_LEVEL.WRITE);
        const id = String(p.id ?? p.name ?? '').trim();
        if (!id)
            throw new Error('ensure_folder: нужен id');
        if (!isPlainName(id))
            throw new Error('ensure_folder: недопустимое имя папки');
        if (/^[$#.]/.test(id) && !(await this._canUseSystemNames(p)))
            throw new Error('ensure_folder: системные и скрытые папки создаёт только администратор');
        if (id[0] === '$') {
            const fullSegs = [...String(this.path || '').split('/').filter(Boolean), id];
            let idx = -1;
            for (let i = 2; i < fullSegs.length; i++) {
                if (fullSegs[i] === '$class' && fullSegs[i - 1] === '$folder' && fullSegs[i - 2].startsWith('$'))
                    idx = i;
            }
            if (idx >= 0) {
                const typeSegs = [];
                for (let i = idx + 1; i < fullSegs.length && fullSegs[i].startsWith('$'); i++)
                    typeSegs.push(fullSegs[i]);
                if (typeSegs.length) {
                    const ownerPath = '/' + fullSegs.slice(0, idx - 2).join('/');
                    const owner = ownerPath === '/' ? globalThis.WORK : await globalThis.WORK?.get_item?.(ownerPath).catch(() => null);
                    if (owner)
                        await FS.$class.assertTypeBranchChain(owner, typeSegs);
                }
            }
        }
        const folder = await this._get_next_item(id, FS.$folder);
        await folder.save();
        return folder;
    }

    sortItems(files, reverse = false, isType = this.isType) {
        const rootOrder = { PROJECTS: 0, USERS: 1, NODES: 2, nodes: 2, MODULES: 3 };
        const typeOrder = (item) => {
            if (typeof item?.DATA?.treeOrder === 'number')
                return item.DATA.treeOrder;
            if (item?.DATA?.objects === true)
                return 10;
            if (item?.DATA?.isRole === true)
                return 20;
            if (item?.DATA?.isProject === true || item?.type === '$project')
                return 30;
            if (item?.DATA?.isStructure === true || item?.type === '$structure')
                return 20;
            return 15;
        };
        files = files.sort((a, b) => {
            if (a?.parent === a?.$owner) {
                if (b?.$owner !== b?.parent)
                    return isType ? 1 : -1;
            }
            else if (b?.$owner === b?.parent) {
                return isType ? -1 : 1;
            }
            const aCls = a instanceof FS.$class;
            const bCls = b instanceof FS.$class;
            if (aCls !== bCls)
                return aCls ? -1 : 1;
            if (!aCls && !bCls) {
                const aDir = !(a instanceof FS.$file);
                const bDir = !(b instanceof FS.$file);
                if (aDir !== bDir)
                    return aDir ? -1 : 1;
            }
            if (aCls && bCls && this.type === '$server') {
                const ra = rootOrder[a.id] ?? 10;
                const rb = rootOrder[b.id] ?? 10;
                if (ra !== rb)
                    return ra - rb;
            }
            if (aCls && bCls) {
                const ga = typeOrder(a);
                const gb = typeOrder(b);
                if (ga !== gb)
                    return ga - gb;
            }
            if (a.id[0] !== '$' && b.id[0] === '$')
                return -1;
            if (a.id[0] === '$' && b.id[0] === '$')
                return a.id < b.id ? -1 : (a.id > b.id ? 1 : 0);
            if (a.id[0] === '$' && b.id[0] !== '$')
                return 1;
            return a.id < b.id ? -1 : (a.id > b.id ? 1 : 0);
        });
        if (reverse)
            files.reverse();
        return files;
    }
    static parsePathSteps(path) {
        if (Array.isArray(path)) return [...path];
        if (path == null) return [];
        if (typeof path !== 'string')
            throw new Error('get_item: путь — строка, получено: ' + Object.prototype.toString.call(path));
        return path.split('/');
    }
    static classifyPathStep(step) {
        if (!step) return this.PATH_STEP.EMPTY;
        switch (step[0]) {
            case '~': return this.PATH_STEP.TILDE;
            case '@': return this.PATH_STEP.PROP;
            case '*': return this.PATH_STEP.WILDCARD;
            case '.': return this.PATH_STEP.CURRENT;
            default: return this.PATH_STEP.NAME;
        }
    }
}
function parseDataFilename(filename) {
    const raw = String(filename || '').replace(/\\/g, '/').replace(/^\/+/, '');
    const parts = raw.split('/').filter(Boolean);
    const leaf = parts.pop() || '';
    const dot = leaf.lastIndexOf('.');
    return {
        folders: parts,
        name: dot > 0 ? leaf.slice(0, dot) : leaf,
        ext: dot > 0 ? leaf.slice(dot + 1).toLowerCase() : '',
    };
}

async function readDataPost(post) {
    if (isPlainDataBody(post))
        return { ...post };
    let raw = '';
    if (post?.path) {
        // путь — только из формы загрузки (upload-mark.js); JSON-тело с path не читает файлы сервера
        if (!isUpload(post))
            throw new Error('save_file: файл данных принимается только из формы загрузки (multipart/form-data)');
        raw = await fsp.readFile(post.path, { encoding: 'utf-8' });
    }
    else
        raw = dataPostText(post);
    if (!String(raw).trim())
        throw new Error('save_file: файл данных — пустое тело');
    let obj;
    try {
        obj = JSON.parse(raw);
    }
    catch {
        throw new Error('save_file: файл данных должен быть JSON');
    }
    if (!obj || typeof obj !== 'object' || Array.isArray(obj))
        throw new Error('save_file: файл данных должен быть JSON-объект');
    return obj;
}

function isPlainDataBody(post) {
    return !!(post && typeof post === 'object'
        && !Buffer.isBuffer(post)
        && !ArrayBuffer.isView(post)
        && !(post instanceof ArrayBuffer)
        && post.path == null);
}

function dataPostText(post) {
    if (post == null)
        return '';
    if (typeof post === 'string')
        return post;
    if (Buffer.isBuffer(post))
        return post.toString('utf-8');
    if (post instanceof ArrayBuffer)
        return Buffer.from(post).toString('utf-8');
    if (ArrayBuffer.isView(post))
        return Buffer.from(post.buffer, post.byteOffset, post.byteLength).toString('utf-8');
    return '';
}

function dataFileTime(body, params) {
    const raw = body?.time ?? params?.time;
    if (raw == null || raw === '')
        return Date.now();
    if (typeof raw === 'number' && Number.isFinite(raw))
        return raw;
    const n = Number(raw);
    if (Number.isFinite(n) && String(raw).trim() !== '')
        return n;
    const ms = new Date(raw).getTime();
    return Number.isFinite(ms) ? ms : Date.now();
}

$folder.type_chain = Object.create(null);