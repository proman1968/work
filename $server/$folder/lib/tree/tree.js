import { bindLinkTree, isLinkNode } from './link-nodes.js';

const SEC_TREE_PROMISES = new WeakMap();
const SEC_NODES_MAP = new WeakMap();
function rawItem(it) {
    return it?.[R]?.target || it;
}

function isUserDisabledItem(u) {
    const d = u?.DATA;
    return Boolean(d?.disabled === true || d?.enabled === false || d?.blocked === true);
}

function isUserOnlineItem(u) {
    if (isUserDisabledItem(u))
        return false;
    return Boolean(u?.DATA?.online ?? u?.online);
}

function sortUserListItems(items, { selfUid = '', pinnedSet = new Set() } = {}) {
    if (!Array.isArray(items) || items.length < 2)
        return Array.isArray(items) ? [...items] : [];
    const groupRank = (u) => {
        const id = String(u?.id || '');
        if (selfUid && id === selfUid)
            return 0;
        if (pinnedSet.has(id))
            return 1;
        return 2;
    };
    const statusRank = (u) => {
        if (isUserDisabledItem(u))
            return 2;
        if (isUserOnlineItem(u))
            return 0;
        return 1;
    };
    const labelOf = (u) => String(u?.label || u?.DATA?.label || u?.id || '');
    return [...items].sort((a, b) => {
        const ga = groupRank(a);
        const gb = groupRank(b);
        if (ga !== gb)
            return ga - gb;
        if (ga !== 0) {
            const sa = statusRank(a);
            const sb = statusRank(b);
            if (sa !== sb)
                return sa - sb;
        }
        const cmp = labelOf(a).localeCompare(labelOf(b), 'ru', { sensitivity: 'base' });
        if (cmp !== 0)
            return cmp;
        return String(a?.id || '').localeCompare(String(b?.id || ''));
    });
}

const MAIN_TREE_LEAF_TYPES = new Set(['$plugin', '$module', '$user', '$ai']);

function isRootSectionNode(it) {
    if (!it)
        return false;
    const d = it.DATA;
    if (!d || d.rootSection === false)
        return false;
    if (d.rootSection === true)
        return true;
    // Страховка для корневых контейнеров, если сервер не пробросил rootSection:
    // единый спокойный стиль разделов не должен зависеть от наличия флага в кэше клиента.
    return d.container === true
        || d.usersContainer === true
        || d.isNodesContainer === true
        || d.modelsContainer === true
        || d.modulesContainer === true;
}

function isModulesContainer(it) {
    if (!it)
        return false;
    if (it.DATA?.modulesContainer === true)
        return true;
    const p = String(it.path || it.short || '').replace(/\/+$/, '');
    if (it.type === '$domain' && (it.id === 'PLUGINS' || it.id === 'MODULES' || /(?:^|\/)(?:PLUGINS|MODULES)(?:\/|$)/.test(p)))
        return true;
    return it.type === '$folder' && /(?:^|\/)(?:PLUGINS|MODULES)(?:\/|$)/.test(p);
}

function parseMainTreeChildren(raw) {
    if (Array.isArray(raw))
        return raw.map(s => String(s || '').trim()).filter(Boolean);
    if (typeof raw === 'string')
        return raw.trim().split(/\s+/).filter(Boolean);
    return null;
}

function isMainTreeLeaf(it) {
    if (!it || it.type === '$server')
        return false;
    if (isRootSectionNode(it))
        return false;
    const mtc = parseMainTreeChildren(it.DATA?.mainTreeChildren);
    if (mtc)
        return mtc.length === 0;
    if (MAIN_TREE_LEAF_TYPES.has(it.type))
        return true;
    if (it.type === '$node' && it.id !== 'NODES')
        return true;
    return false;
}

function filterMainTreeItems(items, parent) {
    if (!Array.isArray(items) || !items.length || !parent)
        return items || [];
    if (parent.type === '$server')
        return items.filter(f => f && f.DATA?.hiddenInTree !== true);
    const mtc = parseMainTreeChildren(parent.DATA?.mainTreeChildren);
    if (mtc) {
        const allow = new Set(mtc);
        return items.filter(f => f && allow.has(f.type));
    }
    if (isModulesContainer(parent))
        return items.filter(f => f && (f.type === '$domain' || f.type === '$folder' || f.type === '$plugin' || f.type === '$module' || f.type === '$provider'));
    if (parent.type === '$folder')
        return items;
    if (isRootSectionNode(parent))
        return items.filter(f => f && !f.DATA?.objects);
    if (isMainTreeLeaf(parent))
        return [];
    if (parent.type === '$project' || parent.type === '$structure' || parent.DATA?.isStructure || parent.DATA?.isProject || parent.DATA?.isRole)
        return items.filter(f => f && (f.type === '$structure' || f.type === '$project' || f.DATA?.isStructure || f.DATA?.isRole || f.DATA?.isProject));
    if (parent.type === '$provider')
        return items.filter(f => f?.type === '$ai');
    return items.filter(f => f && !f.DATA?.objects);
}

/** Загрузить дочерние элементы контейнера, который в главном дереве показывается «плоско». */
async function loadFlattenedContainerItems(container, pdp, flattenedSet = null) {
    const cachedKids = container?.[R]?.cache?.items;
    const rawTarget = container?.[R]?.target || container;
    const itemsDesc = rawTarget ? Object.getOwnPropertyDescriptor(rawTarget, 'items') : null;
    const ownKids = (itemsDesc && !itemsDesc.get && Array.isArray(itemsDesc.value)) ? itemsDesc.value : null;
    const preloaded = ownKids || (Array.isArray(cachedKids) ? cachedKids : null);
    let rawKids = null;
    if (preloaded) {
        rawKids = preloaded;
    }
    else {
        try {
            const resp = await WORK.fetch(location.origin + (container.short || container.path || '/'), 'info', { deep: 1, tree: 'main' });
            rawKids = Array.isArray(resp?.items) ? resp.items : [];
        }
        catch {
            rawKids = [];
        }
    }
    let kids = preloaded ? rawKids : (WORK.__bind ? WORK.__bind(rawKids) : rawKids);
    kids = applyTreeFilters(kids, pdp, container);
    if (pdp?.cleanStructure)
        kids = filterMainTreeItems(kids, container);
    if (Array.isArray(kids) && kids.some(it => it?.DATA?.flattenInTree === true))
        kids = await flattenTreeContainerItems(kids, pdp, flattenedSet);
    if (flattenedSet && Array.isArray(kids)) {
        for (const k of kids) {
            if (!k)
                continue;
            flattenedSet.add(k);
            flattenedSet.add(rawItem(k));
        }
    }
    return kids;
}

/** Пропустить в главном дереве контейнеры с `flattenInTree: true`, подняв их содержимое на уровень родителя. */
async function flattenTreeContainerItems(items, pdp, flattenedSet = null) {
    const out = [];
    for (const it of items || []) {
        if (!it || it.DATA?.flattenInTree !== true) {
            out.push(it);
            continue;
        }
        const kids = await loadFlattenedContainerItems(it, pdp, flattenedSet);
        out.push(...(Array.isArray(kids) ? kids : []));
    }
    return out;
}

/**
 * Есть ли дети по флагу сервера (hasItems), без запроса @items. undefined — флага нет
 * или он неприменим: ветка настройки достраивает детей на клиенте, фильтры дерева отсекают часть.
 */
export function knownHasItems(it, pdp = {}) {
    if (!it || isLinkNode(it) || it.type === '$server')
        return undefined;
    if ('isPlace' in Object(it) && it.isPlace)
        return Array.isArray(it.items) ? it.items.length > 0 : false;
    if (pdp.hideSystem || pdp.hideFiles || pdp.onlyClasses || pdp.itemsSelector !== 'items')
        return undefined;
    if (pdp.cleanStructure) {
        if (isMainTreeLeaf(it))
            return false;
        if (it.DATA?.mainTree === true && typeof it.DATA?.hasItems === 'boolean')
            return it.DATA.hasItems;
        if (it.type === '$project' || it.type === '$structure' || it.DATA?.isProject || it.DATA?.isRole)
            return undefined;
    }
    // __version — реактивная зависимость: после события changed флаг удаляется и пересчитывается по items
    it.__version;
    const v = it.DATA?.hasItems;
    return typeof v === 'boolean' ? v : undefined;
}

function nodeStateKey(it) {
    if (!it)
        return '';
    if ('_stateKey' in Object(it) && it._stateKey)
        return String(it._stateKey);
    return String(it.short || it.path || '');
}

function isChatModelNode(f) {
    if (!f)
        return false;
    if (f.path === '/MODELS' || f.id === 'Модели')
        return true;
    if (f.type === '$provider')
        return (f.aiActive ?? f.DATA?.aiActive) !== false;
    if (f.type && f.type !== '$ai')
        return true;
    if ((f.aiActive ?? f.DATA?.aiActive) === false)
        return false;
    const mod = String(f.DATA?.modality || '').toLowerCase();
    if (['tts', 'stt', 'asr', 'voice', 'audio', 'image', 'video', 'music', 'embed', 'embedding', 'rerank', 'text-to-image'].includes(mod))
        return false;
    const name = String(f.id || f.label || f.DATA?.label || '').toLowerCase();
    if (/(flux|sdxl|stable-?diffusion|z-image|embedding|bge-|rerank|whisper|\basr\b|\btts\b|\bstt\b|voice|kokoro|musicgen|wan2|ltx-video)/i.test(name))
        return false;
    const rawCaps = f.DATA?.capabilities;
    if (rawCaps != null) {
        const list = (Array.isArray(rawCaps) ? rawCaps : String(rawCaps || '').split(/[\s,]+/))
            .map(c => String(c || '').trim().toLowerCase()).filter(Boolean);
        if (list.length > 0) {
            if (list.includes('chat'))
                return true;
            if (list.some(c => ['tts', 'stt', 'asr', 'voice', 'image', 'text-to-image', 'video', 'music', 'embed', 'embedding', 'rerank'].includes(c)))
                return false;
        }
    }
    return true;
}

const SYSTEM_META_IDS = new Set(['class.js', 'readme.md', 'handlers', 'methods', 'triggers', 'timers', 'hooks', 'logs', 'DATA', 'INDEX', 'ai']);

function isMetaNode(it) {
    return Boolean(it && (it.isType || String(it.id || '')[0] === '$'));
}

function applyTreeFilters(items, host, parent = null) {
    items = items || [];
    if (host.hideSystem) {
        items = items.filter(f => {
            if (!f || isMetaNode(f) || String(f.id || '')[0] === '#')
                return false;
            const inMetaRoot = Boolean(isMetaNode(parent) || isMetaNode(f.parent));
            if (inMetaRoot) {
                if (f instanceof CORE.$file || f.type === '$file')
                    return false;
                if (SYSTEM_META_IDS.has(f.id))
                    return false;
            }
            return true;
        });
    }
    if (host.hideFiles)
        items = items.filter(f => !(f instanceof CORE.$file));
    if (host.onlyClasses)
        items = items.filter(f => f instanceof CORE.$class);
    if (host.onlyChatModels)
        items = items.filter(f => isChatModelNode(f));
    return items;
}

export default {
    imports: 'oda//tree',
    extends: 'oda-tree',
    /** строки и поиск — из базового шаблона; узлы — системные (item-node, $item) */
    nodeTemplate: 'oda-tree-node',
    itemTemplate: 'oda-tree-node',
    expandAll: false,
    $public: {
        allowCategories: false,
        handlerMenu: false,
        pinRoot: false, // видимый корневой узел всегда раскрыт, без стрелки сворачивания
        compactRows: false, // компактные строки одинаковой высоты (для пикеров)
        rawNames: false, // файловый режим: имена как на диске (id), иконки папок, поиск и сортировка по id
        expandDepth: 0, // автоматически раскрывать узлы с indentLevel < expandDepth (если явно не свёрнуты)
        itemFilter: null, // (items, parentItem) => filteredItems
        nodeContext: null, // контекст/контроллер для rowSuffixTemplate
        rowSuffixTemplate: '', // имя компонента-суффикса в правом слоте <item-node>
        suffixInline: false, // суффикс строки прижат к названию (блок названия не растягивается)
        hideWorkVersion: false, // не показывать бейдж версии WORK в строках дерева
        maxDeep: 2,
        hideTops: 0,
        hideRoots: 0,
        allowFocus: false,
        expanderOrder: 0,
        checkMode: {
            $def: 'none',
            $list: ['none', 'binary', 'ternary'],
        },
        allowSearch: false,
        showTools: false,
        menuMode: {
            $def: 'handlers',
            $list: ['tools', 'handlers', 'both']
        },
        /** фильтры системных типов */
        hideSystem: {
            $def: false,
            set() {
                for (const node of this._mountedNodes || [])
                    node?.invalidate?.('items', 'visibleItems', 'expanderIcon', 'knownHasItems');
                if (!this.$item || !this.items?.length)
                    return;
                const root = this.$item;
                this.getItems(root, 1).then(() => {
                    if (this.$item !== root)
                        return;
                    for (const node of this._mountedNodes || [])
                        node?.invalidate?.('items', 'visibleItems', 'expanderIcon', 'knownHasItems');
                    // Пересобираем корень ~for="items", чтобы гарантированно обновить дочерние узлы после смены фильтра
                    this.items = [];
                    queueMicrotask(() => {
                        if (this.$item === root) {
                            this.items = [root];
                            this.render?.();
                        }
                    });
                }).catch(() => {});
            },
        },
        restoreState: {
            $def: true,
            $type: Boolean,
        },
        autoRun: true,
        allowToggleCheck: false, // быстрые чекбоксы вкл/выкл — явный opt-in (дерево «Система → Структура»)
        executeOnClick: false, // одиночный клик по строке узла вызывает execute (дерево «Система → Структура»)
        hideFiles: false,
        onlyClasses: false, // только CORE.$class (site)
        onlyChatModels: false, // только языковые модели ($ai с поддержкой chat)
        cleanStructure: false, // внутри $project/$structure/$project показывать только дочерние $structure (без MODULES, файлов и мест)
        showPlaces: false, // показывать рабочие места (isPlace) в дереве; по умолчанию скрыты (перенесены в form/staff)
        execute: null,
    },
    showUsers: false,
    showSize: false,
    showStatus: false,
    get label() {
        return this.$item?.label || 'tree';
    },
    get icon() {
        return this.$item?.icon || this.$item?.DATA?.icon || '';
    },
    get expanderIconSize(){
        return ODA.states?.mobileMode ? this.iconSize * 1.5 : this.iconSize;
    },
    $item: {
        async set(n) {
            if (n) {
                n?.addEventListener?.('changed', e => {
                    this.isChanged = true;
                    this.render();
                })
                if (this.hidden) {
                    this._deferredItem = n;
                    return;
                }
                this._deferredItem = null;
                this._loadSavedTreeState(n);
                await this.prefetch(n);
                await this.getItems(n, 1);
                this._applySavedStateToItems([n]);
                if (this.hideRoots > 0 || this.hideTops > 0 || this.pinRoot)
                    n.expanded = true;
                this.items = [n];
                this._notifyItemReady();
                if (this._pendingRevealPath) {
                    const p = this._pendingRevealPath;
                    this._pendingRevealPath = '';
                    this.revealPath(p);
                }
            }
            else {
                this._deferredItem = null;
                this.items = [];
            }
        }
    },
    /** Сигнал внешним обёрткам (например, левой рейке app-layout): узел дерева загружен, label/icon актуальны. */
    _notifyItemReady() {
        this.dispatchEvent?.(new CustomEvent('item-ready', { bubbles: true, composed: true }));
    },
    async onShow() {
        const n = this._deferredItem;
        if (!n)
            return;
        this._deferredItem = null;
        this._loadSavedTreeState(n);
        await this.prefetch(n);
        await this.getItems(n, 1);
        this._applySavedStateToItems([n]);
        if (this.hideRoots > 0 || this.hideTops > 0)
            n.expanded = true;
        this.items = [n];
        this._notifyItemReady();
        if (this._pendingRevealPath) {
            const p = this._pendingRevealPath;
            this._pendingRevealPath = '';
            Promise.resolve(this.revealPath(p)).catch(() => {});
        }
    },
    _savedExpandedSet: null,
    _savedFocusedKey: '',
    _treeStorageKey(root = this.$item) {
        const k = root?.short || root?.path || '/';
        return 'work.tree.state:' + k;
    },
    _loadSavedTreeState(root = this.$item) {
        this._savedExpandedSet = new Set();
        this._savedFocusedKey = '';
        if (!this.restoreState || typeof localStorage === 'undefined')
            return;
        try {
            const raw = localStorage.getItem(this._treeStorageKey(root));
            if (!raw)
                return;
            const parsed = JSON.parse(raw);
            const focused = parsed?.focused ? String(parsed.focused).replace(/\/+$/, '') : '';
            if (focused)
                this._savedFocusedKey = focused;
            const rootPath = String(root?.short || root?.path || '/').replace(/\/+$/, '') || '/';
            this._savedExpandedSet.add(rootPath);
            if (focused && focused !== '/') {
                const parts = focused.split('/').filter(Boolean);
                const sysIds = new Set(['oda', 'sources', 'scripts', 'rules', 'AGENTS.md', 'config.json', 'favicon.ico', 'logo.png', 'package.json', 'progress.md', 'run.mjs', 'sw.js']);
                if (rootPath === '/' && sysIds.has(parts[0]))
                    this._savedExpandedSet.add('/SYSTEM');
                let acc = '';
                for (let i = 0; i < parts.length - 1; i++) {
                    acc += '/' + parts[i];
                    this._savedExpandedSet.add(acc);
                }
            }
            if (Array.isArray(parsed?.expanded)) {
                const topDomains = new Set(['/', '/PROJECTS', '/MODULES', '/NODES', '/SYSTEM']);
                for (const p of parsed.expanded) {
                    const s = String(p || '');
                    if (topDomains.has(s))
                        this._savedExpandedSet.add(s);
                }
            }
        }
        catch { /* ignore */ }
    },
    _persistTreeState() {
        if (!this.restoreState || typeof localStorage === 'undefined' || !this.$item)
            return;
        try {
            localStorage.setItem(this._treeStorageKey(this.$item), JSON.stringify({
                expanded: [...(this._savedExpandedSet || [])],
                focused: this._savedFocusedKey || '',
            }));
        }
        catch { /* ignore */ }
    },
    recordNodeExpanded(it, isExpanded) {
        if (!this.restoreState)
            return;
        const key = nodeStateKey(it);
        if (!key)
            return;
        this._savedExpandedSet ??= new Set();
        if (isExpanded)
            this._savedExpandedSet.add(key);
        else
            this._savedExpandedSet.delete(key);
        this._persistTreeState();
    },
    recordNodeFocused(it) {
        if (!this.restoreState)
            return;
        const key = nodeStateKey(it);
        if (!key)
            return;
        this._savedFocusedKey = key;
        this._persistTreeState();
    },
    _findMountedForTarget(cleanTarget, preferredKey = '') {
        if (preferredKey) {
            for (const comp of this._mountedNodes || []) {
                if (!comp?.isConnected)
                    continue;
                const it = comp.$item;
                const p = it?.short || it?.path || '';
                if (nodeStateKey(it) === preferredKey && p === cleanTarget)
                    return comp;
            }
        }
        if (this.focusedNode?.isConnected && this.focusedItem) {
            const fp = this.focusedItem.short || this.focusedItem.path || '';
            if (fp === cleanTarget)
                return this.focusedNode;
        }
        for (const comp of this._mountedNodes || []) {
            if (!comp?.isConnected)
                continue;
            const it = comp.$item;
            const p = it?.short || it?.path || '';
            if (p === cleanTarget)
                return comp;
        }
        return null;
    },
    async revealPath(targetPath) {
        if (!targetPath || !this.$item || this.hidden)
            return null;
        const rawStr = String(targetPath);
        const placeIdx = rawStr.indexOf('#place:');
        const preferredStateKey = placeIdx >= 0 ? rawStr : '';
        const baseTarget = placeIdx >= 0 ? rawStr.slice(0, placeIdx) : rawStr;
        const linkTarget = placeIdx >= 0 && rawStr.includes('->') ? rawStr.split('->').pop() : '';
        const cleanTarget = String(linkTarget || baseTarget).replace(/\/~\/handlers\/.*$/, '').replace(/\/+$/, '') || '/';
        const structTarget = String(baseTarget).replace(/\/~\/handlers\/.*$/, '').replace(/\/+$/, '') || '/';

        // Если фокус уже стоит на этом элементе после клика пользователя в самом дереве — ничего не переключаем и не скроллим
        const curFocusedPath = this.focusedItem?.short || this.focusedItem?.path || '';
        const curFocusedKey = nodeStateKey(this.focusedItem);
        if (this.focusedItem && (curFocusedPath === cleanTarget || (preferredStateKey && curFocusedKey === preferredStateKey))) {
            if (Date.now() - (this._lastUserFocusTs || 0) < 1500)
                return this.focusedItem;
            if (this.focusedNode?.isConnected) {
                this.scrollNodeIntoView(this.focusedNode, true);
                this._onTreeScroll?.();
                return this.focusedItem;
            }
        }

        // Если узел с этим ТОЧНЫМ путём уже смонтирован и видим в открытой ветке — фокусируем его без раскрытия /MODULES
        const matchingSavedKey = (this._savedFocusedKey === cleanTarget || this._savedFocusedKey?.endsWith('->' + cleanTarget))
            ? this._savedFocusedKey
            : '';
        const alreadyMounted = this._findMountedForTarget(cleanTarget, preferredStateKey || matchingSavedKey);
        if (alreadyMounted && alreadyMounted.offsetParent !== null) {
            this.focusedItem = alreadyMounted.$item;
            this.focusedNode = alreadyMounted;
            this.recordNodeFocused(alreadyMounted.$item);
            this.scrollNodeIntoView(alreadyMounted, true);
            this._onTreeScroll?.();
            return alreadyMounted.$item;
        }

        const rootPath = String(this.$item.short || this.$item.path || '/').replace(/\/+$/, '') || '/';
        const walkTarget = placeIdx >= 0 ? structTarget : cleanTarget;
        if (walkTarget !== rootPath && !(rootPath === '/' ? walkTarget.startsWith('/') : walkTarget.startsWith(rootPath + '/')))
            return null;
        if (!this._savedExpandedSet)
            this._loadSavedTreeState(this.$item);
        const rel = rootPath === '/' ? walkTarget.slice(1) : walkTarget.slice(rootPath.length + 1);
        const parts = rel ? rel.split('/').filter(Boolean) : [];
        let acc = rootPath === '/' ? '' : rootPath;
        this._savedExpandedSet.add(rootPath);
        for (let i = 0; i < (placeIdx >= 0 ? parts.length : parts.length - 1); i++) {
            acc += '/' + parts[i];
            this._savedExpandedSet.add(acc);
        }
        this._savedFocusedKey = preferredStateKey || cleanTarget;
        this._persistTreeState();

        let cur = this.$item;
        if (!Array.isArray(this.items) || !this.items.length) {
            this._pendingRevealPath = rawStr;
            return null;
        }
        const expandItem = (it) => {
            if (!it)
                return;
            it.expanded = true;
            const raw = rawItem(it);
            for (const comp of this._mountedNodes || []) {
                if (comp?.isConnected && rawItem(comp.$item) === raw)
                    comp.invalidate?.('expanded');
            }
        };
        expandItem(cur);
        for (let i = 0; i < parts.length; i++) {
            const stepPath = (rootPath === '/' ? '' : rootPath) + '/' + parts.slice(0, i + 1).join('/');
            const cachedKids = cur?.[R]?.cache?.[this.itemsSelector];
            const children = Array.isArray(cachedKids) ? cachedKids : await cur?.[this.itemsSelector];
            let next = Array.isArray(children)
                ? children.find(ch => (ch?.short || ch?.path) === stepPath || ch?.id === parts[i])
                : null;
            if (!next && i === 0 && rootPath === '/' && Array.isArray(children)) {
                const sysNode = children.find(ch => ch?.id === 'SYSTEM');
                if (sysNode) {
                    const cachedSysKids = sysNode?.[R]?.cache?.[this.itemsSelector];
                    const sysKids = Array.isArray(cachedSysKids) ? cachedSysKids : await sysNode?.[this.itemsSelector];
                    const inSys = Array.isArray(sysKids)
                        ? sysKids.find(ch => (ch?.short || ch?.path) === stepPath || ch?.id === parts[0])
                        : null;
                    if (inSys) {
                        expandItem(sysNode);
                        this.recordNodeExpanded(sysNode, true);
                        next = inSys;
                    }
                }
            }
            const secNodes = SEC_NODES_MAP.get(rawItem(cur));
            if (!next && i === 0 && Array.isArray(secNodes)) {
                const findInSec = (nodes) => {
                    for (const sn of nodes || []) {
                        if ((sn?.short || sn?.path) === cleanTarget)
                            return sn;
                        const found = findInSec(sn?.items);
                        if (found) {
                            expandItem(sn);
                            return found;
                        }
                    }
                    return null;
                };
                const secMatch = findInSec(secNodes);
                if (secMatch) {
                    cur = secMatch;
                    break;
                }
            }
            if (!next)
                break;
            if (i < parts.length - 1 || placeIdx >= 0) {
                expandItem(next);
                this.recordNodeExpanded(next, true);
            }
            cur = next;
        }
        if (placeIdx >= 0 && cur) {
            const secNodes = SEC_NODES_MAP.get(rawItem(cur)) || await this._buildSecNodes?.(cur);
            if (Array.isArray(secNodes)) {
                const findByStateOrPath = (nodes) => {
                    for (const sn of nodes || []) {
                        if (nodeStateKey(sn) === preferredStateKey || (sn?.short || sn?.path) === cleanTarget)
                            return sn;
                        const found = findByStateOrPath(sn?.items);
                        if (found) {
                            expandItem(sn);
                            this.recordNodeExpanded(sn, true);
                            return found;
                        }
                    }
                    return null;
                };
                const match = findByStateOrPath(secNodes);
                if (match)
                    cur = match;
            }
        }
        if (cur) {
            this.focusedItem = cur;
            this.recordNodeFocused(cur);
            const findMounted = () => {
                const rawCur = rawItem(cur);
                for (const comp of this._mountedNodes || []) {
                    if (comp?.isConnected && rawItem(comp?.$item) === rawCur)
                        return comp;
                }
                return this._findMountedForTarget(cleanTarget, preferredStateKey);
            };
            const tryScroll = (attempt = 0) => {
                const comp = findMounted();
                if (comp && comp.offsetParent !== null) {
                    this.focusedNode = comp;
                    this.scrollNodeIntoView(comp, true);
                    this._onTreeScroll?.();
                    return;
                }
                if (attempt < 12)
                    setTimeout(() => tryScroll(attempt + 1), 50);
            };
            this.async(() => tryScroll(0), 40);
        }
        return cur;
    },
    scrollNodeIntoView(comp, smooth = true) {
        if (!comp)
            return;
        const scroller = this.$('div[style*="overflow: auto"]');
        if (!scroller)
            return;
        const scrollerRect = scroller.getBoundingClientRect();
        if (!scrollerRect.height)
            return;
        const lvl = Math.max(0, Number(comp.stickyLevel) || 0);
        const rawStickyTop = Number(comp.stickyTop);
        const stickyTopOffset = Number.isFinite(rawStickyTop) ? rawStickyTop : (lvl * 32);
        const visibleTop = scrollerRect.top + stickyTopOffset;
        const visibleBottom = scrollerRect.bottom;

        const hostRect = comp.getBoundingClientRect();
        const rowEl = comp.$?.('.node');
        const rowHeight = rowEl?.getBoundingClientRect?.().height || comp.rowHeight || 32;
        const rowTop = hostRect.top;
        const rowBottom = rowTop + rowHeight;

        if (rowTop < visibleTop) {
            const delta = rowTop - visibleTop - 4;
            scroller.scrollTo({
                top: Math.max(0, scroller.scrollTop + delta),
                behavior: smooth ? 'smooth' : 'auto',
            });
        }
        else if (rowBottom > visibleBottom) {
            const delta = rowBottom - visibleBottom + 4;
            scroller.scrollTo({
                top: Math.max(0, scroller.scrollTop + delta),
                behavior: smooth ? 'smooth' : 'auto',
            });
        }
    },
    _applySavedStateToItems(list) {
        if (!Array.isArray(list) || (!this._savedExpandedSet?.size && !this._savedFocusedKey))
            return;
        for (const it of list) {
            const key = nodeStateKey(it);
            if (!key)
                continue;
            if (this._savedExpandedSet?.has(key) && !it.expanded)
                it.expanded = true;
            if (this._savedFocusedKey && this._savedFocusedKey === key && this.focusedItem !== it)
                this.focusedItem = it;
        }
    },
    /** Глубина первого слоя дерева одним запросом info (вглубь — по классам); 0 — выключить. */
    prefetchDeep: 3,
    /**
     * Первый слой дерева одним запросом: info точки входа на prefetchDeep уровней.
     * Вложенные списки раскладываются по элементам (__bind), у нижнего уровня — hasItems:
     * @items уходит только при раскрытии глубже предзагруженного.
     */
    async prefetch($item) {
        if (!this.prefetchDeep || this.itemsSelector !== 'items' || !$item?.fetch)
            return;
        if (Array.isArray($item[R]?.cache?.items))
            return;
        try {
            const infoParams = { deep: this.prefetchDeep, branch: 'classes' };
            if (this.cleanStructure)
                infoParams.tree = 'main';
            const res = await WORK.fetch(location.origin + ($item.short || '/'), 'info', infoParams);
            if (!Array.isArray(res?.items))
                return;
            if (res.mainTree && $item.DATA)
                $item.DATA.mainTree = true;
            $item.items = WORK.__bind(res.items);
            if (typeof res.hasItems === 'boolean' && $item.DATA)
                $item.DATA.hasItems = res.hasItems;
        }
        catch { /* как раньше — по @items */ }
    },
    /** предзагрузка дочерних $item с системными фильтрами */
    async getItems($item, deep = 0) {
        // дети уже известны или их нет — заранее не грузим (стрелка — по hasItems, список — при раскрытии)
        if (deep < 1 && typeof $item?.DATA?.hasItems === 'boolean' && !Array.isArray($item[R]?.cache?.[this.itemsSelector]))
            return;
        let items = applyTreeFilters(await $item?.[this.itemsSelector], this, $item);
        // тот же фильтр, что у узла (oda-tree-node.items): вне отладки неадмину корень показывает только классы —
        // иначе предзагрузка тянет @items скрытых узлов (node_modules, USERS, файлов корня)
        if ($item?.type === '$server' && items instanceof Array && !WORK?.DEV_MODE && !(await $item.isBoss))
            items = items.filter(f => f instanceof CORE.$class);
        if (this.cleanStructure)
            items = filterMainTreeItems(items, $item);
        if (items instanceof Array && deep > 0) {
            for (let next of items) {
                await this.getItems(next, deep - 1);
            }
        }
    },
    /** навигация базового дерева — по $item */
    nodeOf(nodeComp) {
        return nodeComp?.$item;
    },
    rootItems() {
        return this.$item ? [this.$item] : [];
    },
    async nodeChildren(node) {
        return applyTreeFilters(Array.isArray(node?.[this.itemsSelector]) ? node[this.itemsSelector] : [], this, node);
    },
    $listeners: {
        keydown(e) {
            if (e.key !== 'Enter')
                return;
            const path = typeof e.composedPath === 'function' ? e.composedPath() : [e.target];
            if (path.some(el => el && ['INPUT', 'TEXTAREA', 'SELECT'].includes(String(el.tagName || '').toUpperCase())))
                return;
            const target = this.focusedItem;
            if (!target)
                return;
            e.preventDefault();
            e.stopPropagation();
            if (typeof this.execute === 'function')
                this.execute(target);
            else
                target.execute?.();
        },
    },
    runGlobalSearch() {
        const q = String(this.filter || '').trim();
        if (!q)
            return;
        const target = this.$item || globalThis.WORK;
        if (target && typeof window?.execute === 'function')
            window.execute(target, { view: 'search', q });
    },
    _userListTick: 0,
    _lastTreeUid: undefined,
    attached() {
        this._lastTreeUid = globalThis.WORK?.uid || '';
        if (!this._onUserTreeAuthEvt && globalThis.WORK?.authEvents) {
            this._onUserTreeAuthEvt = (ev) => {
                const type = ev?.type;
                const nextUid = globalThis.WORK?.uid || '';
                if (type === 'auth') {
                    this._pendingResetBoss = true;
                    if (this._lastTreeUid !== nextUid) {
                        this._lastTreeUid = nextUid;
                        this.debounce('user-tree-refresh', () => {
                            this._pendingResetBoss = false;
                            this.refreshTree();
                        }, 30);
                        return;
                    }
                }
                if (type === 'user-online') {
                    const detail = ev?.detail || {};
                    this._pendingOnlineTargets ??= [];
                    this._pendingOnlineTargets.push({
                        targetItem: detail.item || null,
                        targetUid: detail.item?.id || '',
                        targetPath: String(detail.path || '').replace(/\/+$/, ''),
                    });
                    this.debounce('user-tree-online', () => {
                        const list = this._pendingOnlineTargets.splice(0);
                        for (const target of list)
                            this._refreshUserNodes({ reloadOrder: false, ...target });
                        // Онлайн-статус влияет на порядок списка пользователей — пересортировать контейнеры.
                        if (list.length) {
                            for (const node of this._mountedNodes || []) {
                                if (node?.isConnected && node.$item?.DATA?.usersContainer === true) {
                                    node.invalidate?.('items', 'visibleItems');
                                    node.render?.();
                                }
                            }
                        }
                    }, 40);
                    return;
                }
                this.debounce('user-tree-refresh', () => {
                    const resetBoss = Boolean(this._pendingResetBoss);
                    this._pendingResetBoss = false;
                    this._refreshUserNodes({ reloadOrder: true, resetBoss });
                }, 50);
            };
            globalThis.WORK.authEvents.addEventListener('user-settings', this._onUserTreeAuthEvt);
            globalThis.WORK.authEvents.addEventListener('user-online', this._onUserTreeAuthEvt);
            globalThis.WORK.authEvents.addEventListener('auth', this._onUserTreeAuthEvt);
        }
    },
    refreshTree() {
        this._isRootBoss = undefined;
        this._rootBossUid = undefined;
        this._rootBossPromise = null;
        this._userListTick = (this._userListTick || 0) + 1;
        if (this.$item) {
            if (this.$item[R]?.cache)
                this.$item[R].cache = {};
            delete this.$item.items;
            this.$item.reset?.();
            this.$item.invalidate?.('items', 'isBoss', 'DATA');
        }
        for (const node of this._mountedNodes || []) {
            if (!node?.isConnected)
                continue;
            if (node.$item && node.$item[R]?.cache)
                node.$item[R].cache = {};
            delete node.$item?.items;
            node.$item?.reset?.();
            node.invalidate?.('items', 'visibleItems', 'expanderIcon', 'knownHasItems', 'hasSecurity');
        }
        const root = this.$item;
        this.items = [];
        if (root) {
            this.async(() => {
                if (this.$item === root)
                    this.items = [root];
            });
        }
    },
    /**
     * Точечно сбрасывает кэш детей только у узлов, в чьём кэше есть удалённый путь
     * (сам узел или его потомок), не перестраивая дерево целиком. Возвращает число обновлённых узлов.
     */
    invalidateDeletedPath(delPath) {
        const p = String(delPath || '').replace(/\/+$/, '');
        if (!p)
            return 0;
        const matches = (it) => {
            const ip = String(it?.short || it?.path || '').replace(/\/+$/, '');
            return Boolean(ip) && (ip === p || ip.startsWith(p + '/'));
        };
        const nodes = this._mountedNodes?.size ? [...this._mountedNodes] : [this];
        let count = 0;
        for (const node of nodes) {
            if (!node)
                continue;
            const cached = node._cachedItems;
            if (!Array.isArray(cached) || !cached.some(matches))
                continue;
            node.invalidate?.('items', 'visibleItems', 'expanderIcon', 'knownHasItems');
            node.render?.();
            count++;
        }
        return count;
    },
    detached() {
        if (this._onUserTreeAuthEvt && globalThis.WORK?.authEvents) {
            globalThis.WORK.authEvents.removeEventListener('user-settings', this._onUserTreeAuthEvt);
            globalThis.WORK.authEvents.removeEventListener('user-online', this._onUserTreeAuthEvt);
            globalThis.WORK.authEvents.removeEventListener('auth', this._onUserTreeAuthEvt);
            this._onUserTreeAuthEvt = null;
        }
    },
    _refreshUserNodes({ reloadOrder = true, resetBoss = false, targetItem = null, targetUid = '', targetPath = '' } = {}) {
        if (resetBoss) {
            this._isRootBoss = undefined;
            this._rootBossUid = undefined;
            this._rootBossPromise = null;
        }
        const targeted = Boolean(targetItem || targetUid || targetPath);
        this._userListTick = (this._userListTick || 0) + 1;
        const refreshNode = (node) => {
            node.invalidate?.(
                'isListUser', 'isSelfUser', 'isPinnedUser', 'isUserDisabled', 'isUserOnline',
                'isUserOffline', 'isToggleableUser', 'isCheckableClass', 'showCheckbox',
                'checkboxIcon', 'moduleCheckboxTitle'
            );
            node.$?.('item-node')?.invalidate?.(
                'isSelfUser', 'showSelfBadge', 'isUserDisabled', 'subIcon', 'subIconColor', 'nodeTooltip', 'online'
            );
            node.render?.();
        };
        for (const node of this._mountedNodes || []) {
            if (!node?.isConnected)
                continue;
            if (targeted) {
                // Точечное обновление одного пользователя: остальные строки и порядок списка не трогаем.
                const it = node.$item;
                if (!it)
                    continue;
                const hit = (targetItem && (it === targetItem || rawItem(it) === rawItem(targetItem)))
                    || (targetUid && String(it.id || '') === String(targetUid) && Boolean(it.DATA?.isUser === true || it.isUser === true || rawItem(it)?.DATA?.isUser === true))
                    || (targetPath && (it.short === targetPath || it.path === targetPath));
                if (hit)
                    refreshNode(node);
                continue;
            }
            if (reloadOrder && node.$item?.DATA?.usersContainer === true) {
                // список пользователей обновляется через SWR (visibleItems), а не очищается
                node.invalidate?.('items', 'visibleItems');
                node.render?.();
                continue;
            }
            if (node.isListUser || node.$item?.DATA?.isUser === true)
                refreshNode(node);
        }
    },
    async _resolveRootBossMeta(rootCandidate = null) {
        if (this._rootBossPromise)
            return this._rootBossPromise;
        this._rootBossPromise = (async () => {
            try {
                let srv = rootCandidate && rootCandidate.type === '$server' ? rootCandidate : null;
                if (!srv && this.$item?.type === '$server')
                    srv = this.$item;
                if (!srv && typeof globalThis.WORK?.get_item === 'function')
                    srv = await globalThis.WORK.get_item('/').catch(() => null);
                const bossUid = String(
                    srv?.DATA?.roleUser?.uid
                    || srv?.DATA?.roleIds?.USER?.[0]
                    || srv?.DATA?.roleIds?.BOSS?.[0]
                    || ''
                ).trim();
                const isRootBoss = Boolean(
                    globalThis.WORK?.DEV_MODE
                    || (bossUid && globalThis.WORK?.uid && bossUid === globalThis.WORK.uid)
                    || (srv && await Promise.resolve(srv.isBoss).catch(() => false))
                );
                const changed = this._isRootBoss !== isRootBoss || this._rootBossUid !== bossUid;
                this._isRootBoss = isRootBoss;
                this._rootBossUid = bossUid;
                if (changed)
                    this._refreshUserNodes({ reloadOrder: false });
                return { isRootBoss, rootBossUid: bossUid };
            }
            finally {
                this._rootBossPromise = null;
            }
        })();
        return this._rootBossPromise;
    },
    _onTreeScroll() {
        if (this._scrollRaf)
            return;
        this._scrollRaf = requestAnimationFrame(() => {
            this._scrollRaf = 0;
            const scroller = this.$('div[style*="overflow: auto"]');
            const scrollerTop = scroller ? scroller.getBoundingClientRect().top : 0;
            const scrollOffset = scroller ? scroller.scrollTop : 0;
            const mounted = [...(this._mountedNodes || [])];
            const stuckNodes = [];
            for (const n of mounted) {
                n._syncStuck?.(scrollerTop, scrollOffset);
                if (n.isStuck)
                    stuckNodes.push(n);
            }
            const stuckBottomY = (n) => {
                const rawTop = Number(n.stickyTop);
                const top = Number.isFinite(rawTop) ? rawTop : (Number(n.stickyLevel) || 0) * 32;
                return top + (n.rowHeight || 32);
            };
            let bottomNode = null;
            for (const n of stuckNodes) {
                if (!bottomNode)
                    bottomNode = n;
                else {
                    const nY = stuckBottomY(n);
                    const bY = stuckBottomY(bottomNode);
                    if (nY > bY || (nY === bY && (Number(n.stickyLevel) || 0) > (Number(bottomNode.stickyLevel) || 0)))
                        bottomNode = n;
                }
            }
            for (const n of mounted) {
                const isBottom = Boolean(bottomNode && n === bottomNode);
                if (n.isStuckBottom !== isBottom)
                    n.isStuckBottom = isBottom;
            }
        });
    },
}
ODA({is: 'oda-tree-node',
    imports: 'oda//icon, ~/lib//node, ~/lib//users',
    template:/*html*/`
        <style>
            :host {
                @apply --vertical;
                overflow: visible;
                min-width: 0;
            }
            .node {
                @apply --horizontal;
                @apply --no-flex;
                align-items: center;
                overflow: hidden;
                height: 32px;
                min-height: 32px;
                padding: 0 4px;
                box-sizing: border-box;
                background: var(--content-background);
                color: var(--content-color);
            }
            .node.large-icon-node {
                height: 64px;
                min-height: 64px;
            }
            .node.medium-icon-node {
                height: 42px;
                min-height: 42px;
            }
            .node.root-section-node {
                height: 36px;
                min-height: 36px;
            }
            .node.structure-only-node {
                height: 36px;
                min-height: 36px;
            }
            /* Строки с суффиксом (Структура, LINKS) растут по высоте, когда контролы переносятся
               на вторую строку при сужении/масштабе браузера — без наезда на соседние строки. */
            .node.row-suffix-node {
                height: auto;
                padding-top: 3px;
                padding-bottom: 3px;
            }
            .node.is-stuck {
                position: sticky !important;
                background: var(--surface-1);
            }
            .node.is-stuck-bottom {
                border-bottom: 1px solid var(--subtle-border);
                box-shadow: 0 1px 2px var(--shadow-color);
            }
            .node:hover:not(.node-focused) {
                background: color-mix(in oklch, var(--content-color) 6%, var(--content-background));
            }
            .node.is-stuck:hover:not(.node-focused) {
                background: var(--surface-2);
            }
            .node.node-focused {
                background: var(--surface-3);
            }
            .node.module-blocked item-node {
                opacity: .5;
                filter: grayscale(1);
            }
            .node.user-offline item-node {
                opacity: .52;
                filter: grayscale(1);
            }
            .node.menu-category-divider {
                border-top: 1px solid var(--border-color, var(--subtle-border));
                padding-top: 4px;
                margin-top: 4px;
            }
            .pin-indicator {
                @apply --no-flex;
                color: var(--muted-color);
                opacity: .78;
                margin: 0 4px;
                cursor: inherit !important;
            }
            .sub-nodes {
                @apply --vertical;
                @apply --flex;
                overflow: visible;
                min-width: 0;
            }
            oda-icon {
                cursor: pointer;
            }
            .node > oda-icon {
                align-self: center;
                margin-top: 0;
            }
            /* пользователи места — компактно в правом краю строки, название не сжимают */
            item-node item-users {
                @apply --no-flex;
            }
            /* доступ узла-ссылки: A — запись, R — только чтение */
            .access {
                font-size: xx-small;
                font-family: monospace;
                border: 1px solid var(--border-color);
                border-radius: 6px;
                padding: 0 3px;
                margin-left: 4px;
                opacity: .7;
                @apply --no-flex;
                align-self: center;
            }
        </style>
        <style>
            .step {
                width: {{hideTops>0?0:$pdp.step}}px;
                @apply --no-flex;
                border-right: 1px dotted var(--border-color);
            }
            oda-icon {
                order: {{$pdp.expanderOrder}};
            }
            [category]{
                font-size: var(--font-size-xs);
                font-weight: 600;
                background: light-dark(
                    color-mix(in oklch, var(--dark-background) 18%, var(--content-background)),
                    color-mix(in oklch, var(--dark-background) 34%, var(--content-background))
                );
                color: var(--content-color);
            }
            [category]>item-node{
                padding: 0px;
            }
            /* Колонки-ячейки дерева (item-tree): заголовки — oda-tree-header-cell (min-width 200px). */
            .cells {
                @apply --horizontal;
                @apply --no-flex;
                align-items: center;
                height: 100%;
            }
            .cells oda-tree-cell {
                flex: 0 0 200px;
                width: 200px;
                min-width: 200px;
                max-width: 200px;
                height: 100%;
            }
        </style>
        <div draggable="true" ~if="hideTops<1" class='node' ~class="{'node-focused': isFocused, 'is-stuck': isStuck, 'is-stuck-bottom': isStuckBottom, 'module-blocked': isModuleBlocked, 'user-offline': isUserOffline, 'menu-category-divider': hasMenuCategoryDivider, 'large-icon-node': isLargeIconNode, 'medium-icon-node': isMediumIconNode, 'root-section-node': isRootSection, 'row-suffix-node': Boolean($pdp.rowSuffixTemplate), 'pinned-root-node': isPinnedRoot}" :style="nodeStickyStyle" :category="isCategory" @tap="onNodeRowTap($event)" @dblclick.stop="onNodeDblClick($event)" @dragstart>
            <oda-icon ~if="hideRoots<1 && !isPinnedRoot" ~show="showExpander" :disabled="!expanderIcon || _loadingChildren" :icon="expanderIcon" :icon-size="expanderIconSize" @tap.stop="expanded = !expanded"></oda-icon>
            <div vertical flex style="min-width: 0; overflow: hidden;">
                <div horizontal flex style="min-width: 0; overflow: hidden; align-items: center;">
                    <oda-icon ~show="showCheckbox" :disabled="!checkboxIcon || isCheckboxLocked" :icon="checkboxIcon" :icon-size="20" :title="moduleCheckboxTitle" @tap.stop="_onCheckboxTap($event)"></oda-icon>
                    <item-node flex style="min-width: 0;" tree-marking :busy="_loadingChildren" :compact="Boolean($pdp.compactRows)" :raw-names="Boolean($pdp.rawNames)" :expanded :auto-run="!isCategory && !isHandlerGroupFolder && $pdp.autoRun" :show-users :show-size="showSize && !isCategory" :hide-icon="isCategory" :show-tools="isFocused && showTools" :menu-mode :$item :show-status :hide-self-online="isListUser" :tree-user-mode="isListUser" :root-section="isRootSection" :child-count="_rootChildCount" :hide-work-version="Boolean($pdp.hideWorkVersion)" :suffix-inline="Boolean($pdp.suffixInline)" @tap="setItemFocus">
                        <oda-icon ~if="isPinnedUser" class="pin-indicator" icon="carbon:pin-filled" :icon-size="14" title="Закреплённый пользователь"></oda-icon>
                        <oda-icon ~if="showCategoryModeToggle" class="cat-mode-toggle" :icon="isGroupByCategory ? 'carbon:folders' : 'carbon:list'" :icon-size="14" :title="isGroupByCategory ? 'Режим: по категориям (переключить на список)' : 'Режим: списком (переключить на категории)'" @tap.stop="toggleCategoryMode($event)"></oda-icon>
                        <span class="access" ~if="isLinkWrite">A</span>
                        <span class="access" ~if="isLinkRead">R</span>
                        <div ~if="$pdp.rowSuffixTemplate" ~is="$pdp.rowSuffixTemplate" :$item :context="$pdp.nodeContext"></div>
                    </item-node>
                </div>
            </div>
            <div class="cells" ~if="$pdp.cells.length">
                <oda-tree-cell ~for="$pdp.cells" ~is="$for?.item?.template || 'oda-tree-cell'" :part="'cell-' + $for?.index" :row="$item" :col="$for?.item"></oda-tree-cell>
            </div>
        </div>
        <div horizontal flex ~if="expanded || $pdp.filter" style="overflow: visible;">
            <div class='step' ~if="hideRoots<1" :style="stepExtraStyle"></div>
            <div class='sub-nodes'>
                <oda-tree-node :show-status :show-users ~is="nodeTemplate" :sticky-level="hideTops > 0 ? stickyLevel : stickyLevel + 1" :sticky-top="hideTops > 0 ? stickyTop : stickyTop + rowHeight" :indent-level="hideTops > 0 || hideRoots > 0 ? indentLevel : indentLevel + 1" :virtual-indent="_childVirtualIndent($for?.item)" :hide-roots="_childHideRoots($for?.item)" :hide-tops="hideTops-1" ~for='visibleItems' :$item="$for?.item" :menu-mode></oda-tree-node>
            </div>
        </div>
    `,
    stickyLevel: 0,
    stickyTop: 0,
    indentLevel: 0,
    virtualIndent: 0,
    _flattenedKids: null,
    isStuck: false,
    isStuckBottom: false,
    _loadingChildren: false,
    _rootChildCount: -1,
    _userListVersion: 0,
    _categoryModeTick: 0,
    itemsVersion: 0,
    _cachedItems: null,
    _cachedItemsOwner: null,
    _lastItemsPromise: null,
    _itemsReqSeq: 0,
    _hasCategoryChildren: false,
    _watchedRawItem: null,
    _onWatchedChanged: null,
    attached() {
        const tree = this.$pdp?.tree;
        if (tree) {
            tree._mountedNodes ??= new Set();
            tree._mountedNodes.add(this);
        }
        this._bindItemWatch(this.$item);
    },
    detached() {
        this.$pdp?.tree?._mountedNodes?.delete(this);
        if (this._watchedRawItem && this._onWatchedChanged)
            this._watchedRawItem.removeEventListener?.('changed', this._onWatchedChanged);
        this._watchedRawItem = null;
        if (this._onceChangedTarget && this._onceChangedFn)
            this._onceChangedTarget.removeEventListener?.('changed', this._onceChangedFn);
        this._onceChangedTarget = null;
        this._onceChangedFn = null;
        this._boundChangedOnce = false;
    },
    _bindItemWatch(it) {
        const raw = rawItem(it);
        if (!raw || typeof raw.addEventListener !== 'function')
            return;
        if (this._watchedRawItem === raw)
            return;
        if (this._watchedRawItem && this._onWatchedChanged)
            this._watchedRawItem.removeEventListener?.('changed', this._onWatchedChanged);
        this._watchedRawItem = raw;
        this._onWatchedChanged = (e) => {
            const detailVal = e?.detail?.value;
            if (detailVal && typeof detailVal === 'object' && detailVal.statusOnly) {
                this.invalidate?.('_isOwnOrDataBlocked', '_ancestorTreeNodeBlocked', 'isModuleBlocked', 'isCheckboxLocked', 'checked', 'checkboxIcon', 'moduleCheckboxTitle', 'isCheckableClass', 'showCheckbox');
                this.render?.();
                return;
            }
            this.async(async () => {
                this._secTree = null;
                if (this.$item) {
                    const k = rawItem(this.$item);
                    SEC_TREE_PROMISES.delete(k);
                    SEC_NODES_MAP.delete(k);
                    if (this.$item?.DATA && typeof this.$item.DATA === 'object')
                        delete this.$item.DATA._mainTreeMetaFetched;
                    this.invalidate?.('hasSecurity', 'knownHasItems', 'items', 'visibleItems', 'expanderIcon');
                    const createdChildId = typeof detailVal === 'string' ? detailVal : '';
                    if (createdChildId || this.$item.expanded || this.hideTops > 0 || this.hideRoots > 0)
                        this.$item.expanded = true;
                    if (createdChildId) {
                        const found = (await this.items)?.find(f => f.id === createdChildId);
                        if (found && this.$pdp?.tree)
                            this.$pdp.tree.focusedItem = found;
                    }
                }
            });
        };
        raw.addEventListener('changed', this._onWatchedChanged);
    },
    _syncStuck(scrollerTop = 0, scrollOffset = 0) {
        const reset = () => {
            if (this.isStuck)
                this.isStuck = false;
            if (this.isStuckBottom)
                this.isStuckBottom = false;
        };
        if (this.hideTops > 0 || !this.expanded || !this.expanderIcon || !(Number(scrollOffset) > 0)) {
            reset();
            return;
        }
        const subEl = this.$('.sub-nodes');
        if (!subEl) {
            reset();
            return;
        }
        const lvl = Number(this.stickyLevel) || 0;
        const rawTop = Number(this.stickyTop);
        const topPx = Number.isFinite(rawTop) ? rawTop : (lvl * 32);
        const rh = this.rowHeight || 32;
        const targetTop = Number(scrollerTop) + topPx;
        const hRect = this.getBoundingClientRect();
        const stuck = hRect.height > rh + 4 && hRect.top <= targetTop + 1 && hRect.bottom > targetTop + rh + 2;
        if (this.isStuck !== stuck)
            this.isStuck = stuck;
        if (!stuck && this.isStuckBottom)
            this.isStuckBottom = false;
    },
    _isFlattenedChild(it) {
        if (!it || !this._flattenedKids)
            return false;
        return this._flattenedKids.has(it) || this._flattenedKids.has(rawItem(it));
    },
    _childHideRoots(it) {
        return this._isFlattenedChild(it) ? Math.max(0, this.hideRoots - 2) : (this.hideRoots - 1);
    },
    _childVirtualIndent(it) {
        return (Number(this.virtualIndent) || 0) + (this._isFlattenedChild(it) ? 1 : 0);
    },
    get stepExtraStyle() {
        const indentLvl = Number(this.indentLevel) || 0;
        const vLvl = Number(this.virtualIndent) || 0;
        if (indentLvl === 0 && vLvl > 0) {
            const step = Number(this.$pdp?.step) || 12;
            return `margin-left: ${vLvl * step}px;`;
        }
        return '';
    },
    get nodeStickyStyle() {
        const lvl = Number(this.stickyLevel) || 0;
        const rawTop = Number(this.stickyTop);
        const topPx = Number.isFinite(rawTop) ? rawTop : (lvl * 32);
        const indentLvl = Number(this.indentLevel) || 0;
        const vLvl = Number(this.virtualIndent) || 0;
        const step = Number(this.$pdp?.step) || 12;
        const totalIndent = (indentLvl + vLvl) * step;
        const marginShift = indentLvl > 0 ? totalIndent : 0;
        const padStyle = totalIndent > 0
            ? `${marginShift > 0 ? `margin-left: -${marginShift}px; ` : ''}padding-left: ${4 + totalIndent}px;`
            : '';
        if (this.hideTops > 0 || !this.expanded || !this.expanderIcon)
            return padStyle;
        return `${padStyle} position: sticky !important; top: ${topPx}px; z-index: ${Math.max(1, 30 - lvl)};`;
    },
    get isPinnedRoot() {
        return Boolean(this.$pdp?.pinRoot && this.indentLevel === 0 && this.hideTops < 1 && this.hideRoots < 1);
    },
    get isRootSection() {
        const it = this.$item;
        return Boolean(it && !isLinkNode(it) && isRootSectionNode(it) && !this.$pdp?.compactRows);
    },
    get isLargeIconNode() {
        if (this.$pdp?.compactRows)
            return false;
        const it = this.$item;
        if (!it || isLinkNode(it) || isRootSectionNode(it) || it.DATA?.usersContainer === true)
            return false;
        const sz = it.DATA?.iconSize;
        if (sz)
            return sz === 'large';
        return false;
    },
    get isMediumIconNode() {
        if (this.$pdp?.compactRows)
            return false;
        const it = this.$item;
        if (!it || isLinkNode(it) || isRootSectionNode(it))
            return false;
        const sz = it.DATA?.iconSize;
        if (sz)
            return sz === 'medium';
        return false;
    },
    get rowHeight() {
        if (this.isLargeIconNode)
            return 64;
        if (this.isMediumIconNode)
            return 42;
        if (this.isRootSection)
            return 36;
        return 32;
    },
    get isStructureNode() {
        const it = this.$item;
        if (!it || isLinkNode(it) || ('isPlace' in Object(it) && it.isPlace))
            return false;
        const t = it.type;
        // $server (корень WORK) и $project — тоже наследники $structure: на них показываем BOSS.
        return (it.DATA?.isStructure === true && !it.DATA?.isUser && t !== '$user') || t === '$project' || t === '$structure' || t === '$server';
    },
    get isModule() {
        const it = this.$item;
        return Boolean(it && !isLinkNode(it) && (it.type === '$plugin' || it.type === '$module' || it.type === '$provider'));
    },
    get isListUser() {
        const it = this.$item;
        return Boolean(it && !isLinkNode(it) && (it.type === '$user' || it.DATA?.isUser === true) && it.DATA?.usersContainer !== true);
    },
    get isSelfUser() {
        void this.$pdp?.tree?._userListTick;
        if (!this.isListUser)
            return false;
        const uid = globalThis.WORK?.uid;
        return Boolean(uid && this.$item?.id === uid);
    },
    get isPinnedUser() {
        void this.$pdp?.tree?._userListTick;
        if (!this.isListUser || this.isSelfUser)
            return false;
        const pinned = globalThis.WORK?.userSettings?.pinnedUsers;
        return Array.isArray(pinned) && pinned.includes(this.$item?.id);
    },
    get isUserDisabled() {
        void this.$pdp?.tree?._userListTick;
        if (!this.isListUser)
            return false;
        this.$item?.__version;
        return isUserDisabledItem(this.$item);
    },
    get isUserOnline() {
        void this.$pdp?.tree?._userListTick;
        if (!this.isListUser || this.isUserDisabled)
            return false;
        this.$item?.__version;
        return isUserOnlineItem(this.$item);
    },
    get isUserOffline() {
        return Boolean(this.isListUser && !this.isSelfUser && !this.isUserDisabled && !this.isUserOnline);
    },
    get isHandlerGroupFolder() {
        const it = this.$item;
        if (!this.$pdp?.handlerMenu || !it || it.type === '$handler' || this.isCategory)
            return false;
        return Boolean(it.isHandlerGroup || it.DATA?.isHandlerGroup || Array.isArray(it.items));
    },
    get hasMenuCategoryDivider() {
        const it = this.$item;
        if (!this.$pdp?.handlerMenu || !it)
            return false;
        // Линии внутри вложенных групп handlers убраны; остаётся только внешний
        // разделитель между верхними блоками methods/pages (флаг ставит item-menu).
        return Boolean(it.__menuCategoryDivider || it.DATA?.menuCategoryDivider);
    },
    get isToggleableUser() {
        void this.$pdp?.tree?._userListTick;
        const it = this.$item;
        if (!it || isLinkNode(it) || it.type !== '$user' || it.DATA?.usersContainer === true)
            return false;
        const tree = this.$pdp?.tree;
        if (tree && tree._isRootBoss === undefined && typeof tree._resolveRootBossMeta === 'function')
            tree._resolveRootBossMeta();
        const rootBossUid = String(tree?._rootBossUid || '').trim();
        if (rootBossUid && it.id === rootBossUid)
            return false;
        if (!rootBossUid && globalThis.WORK?.uid && it.id === globalThis.WORK.uid)
            return false;
        return Boolean(globalThis.WORK?.DEV_MODE || tree?._isRootBoss);
    },
    get isCheckableClass() {
        const it = this.$item;
        if (!it || isLinkNode(it) || ('isPlace' in Object(it) && it.isPlace) || it.type === '$server' || it.DATA?.usersContainer === true)
            return false;
        if (!this.$pdp?.allowToggleCheck)
            return false;
        if (it.type === '$user')
            return this.isToggleableUser;
        if (this.isPinnedRoot)
            return false;
        if (it.DATA?.allowDisable === false || it.DATA?.allowCheck === false)
            return false;
        const canByType = this.isModule || Boolean(it.DATA?.allowCheck === true || (('allowCheck' in Object(it)) && it.allowCheck === true));
        if (!canByType)
            return false;
        const ctx = this.$pdp?.nodeContext;
        if (ctx && typeof ctx.canToggleNode === 'function')
            return Boolean(ctx.canToggleNode(it));
        return true;
    },
    get _isOwnOrDataBlocked() {
        const it = this.$item;
        if (!it || isLinkNode(it) || ('isPlace' in Object(it) && it.isPlace) || it.type === '$server' || it.DATA?.usersContainer === true)
            return false;
        it.__version;
        const d = it.DATA;
        return Boolean(
            d?.disabled === true
            || d?.localDisabled === true
            || d?.parentDisabled === true
            || d?.systemBlocked === true
            || d?.enabled === false
            || d?.blocked === true
        );
    },
    get _ancestorTreeNodeBlocked() {
        for (let p = this.domHost; p; p = p.domHost) {
            if (p.localName === 'oda-tree-node' && p.$item && p.$item.type !== '$server') {
                if (p._isOwnOrDataBlocked)
                    return true;
            }
        }
        return false;
    },
    get isModuleBlocked() {
        return this._isOwnOrDataBlocked || this._ancestorTreeNodeBlocked;
    },
    get _customCheckState() {
        const ctx = this.$pdp?.nodeContext;
        if (ctx && typeof ctx.getNodeCheckState === 'function')
            return ctx.getNodeCheckState(this.$item) || null;
        return null;
    },
    get isCheckboxLocked() {
        const cst = this._customCheckState;
        if (cst && cst.visible)
            return Boolean(cst.disabled);
        const it = this.$item;
        if (!it)
            return false;
        it.__version;
        const d = it.DATA;
        return Boolean(d?.systemBlocked === true || d?.parentDisabled === true || this._ancestorTreeNodeBlocked);
    },
    get moduleCheckboxTitle() {
        const cst = this._customCheckState;
        if (cst && cst.visible)
            return String(cst.title || '');
        if (this.isToggleableUser) {
            return this.isModuleBlocked
                ? 'Пользователь отключён (клик — включить учётную запись)'
                : 'Пользователь активен (клик — отключить учётную запись)';
        }
        if (!this.isCheckableClass)
            return '';
        if (this.$item?.DATA?.systemBlocked)
            return 'Модуль отключён на уровне системы WORK (' + this.$item.path + ')';
        if (this.$item?.DATA?.parentDisabled || this._ancestorTreeNodeBlocked)
            return 'Отключено на уровне родительского класса';
        if (this.isModule) {
            const inWorkRoot = String(this.$item?.path || '').startsWith('/MODULES/');
            if (this.isModuleBlocked)
                return inWorkRoot ? 'Модуль отключён во всей системе WORK (клик — включить)' : 'Модуль отключён в этом проекте (клик — включить)';
            return inWorkRoot ? 'Модуль включён в системе WORK (клик — отключить во всей системе)' : 'Модуль включён в проекте (клик — отключить в проекте)';
        }
        return this.isModuleBlocked ? 'Класс отключён (клик — включить)' : 'Класс активен (клик — отключить)';
    },
    get hasSecurity(){
        // Ветка настройки — только у подразделений ($structure и наследники)
        // с заполненной #security (ROLES, LINKS или назначения — флаг из $public).
        // Места и ссылки рисуются обычными дочерними узлами (см. items).
        if (!this.$item || isLinkNode(this.$item) || ('isPlace' in Object(this.$item) && this.$item.isPlace))
            return false;
        this.$item.__version;
        const t = this.$item?.type;
        if ((!this.$item?.DATA?.isStructure && t !== '$structure' && t !== '$project' && t !== '$server') || this.$item?.DATA?.isUser || t === '$user')
            return false;
        return !!this.$item?.DATA?.hasSecurity;
    },
    /** Строка рабочего места (#security.ROLES): пользователи — через item-users в слоте. */
    get isPlace() {
        return !!this.$item && ('isPlace' in Object(this.$item)) && this.$item.isPlace === true;
    },
    /**
     * Значок доступа узла-ссылки. Чтение linkAccess только у ссылок:
     * у настоящих элементов его нет, и прямое чтение дёрнуло бы `_onEmpty`.
     */
    get isLinkWrite() {
        return isLinkNode(this.$item) && this.$item.linkAccess !== 'read';
    },
    get isLinkRead() {
        return isLinkNode(this.$item) && this.$item.linkAccess === 'read';
    },
    showStatus: false,
    showUsers: false,
    menuMode: {
        $def: 'handlers',
        $list: ['tools', 'handlers', 'both']
    },
    _canExecuteOnClick(e) {
        if (!this.$pdp?.executeOnClick || !this.$item)
            return false;
        if (this.rootNode || this.isPinnedRoot)
            return false;
        if (this.isCategory || this.$item?.isCategoryGroup || this.isHandlerGroupFolder)
            return false;
        if (this.$item?.DATA?.transitOnly === true)
            return false;
        if (e?.defaultPrevented)
            return false;
        const interactive = 'button, a, input, select, textarea, .user-btn, .delegate-btn, .delegate-cancel, .add-btn';
        const path = typeof e?.composedPath === 'function' ? e.composedPath() : null;
        if (Array.isArray(path)) {
            for (const el of path) {
                if (el === this)
                    break;
                if (el && typeof el.matches === 'function' && el.matches(interactive))
                    return false;
            }
        }
        const target = e?.target;
        if (target && typeof target.closest === 'function' && target.closest(interactive))
            return false;
        return true;
    },
    _runExecuteOnClick() {
        const item = this.$item;
        if (!item)
            return;
        if (typeof this.$pdp.execute === 'function')
            this.$pdp.execute(item);
        else
            item.execute?.();
    },
    onNodeRowTap(e) {
        if (this.$item?.isCategoryGroup || this.isHandlerGroupFolder) {
            this.expanded = !this.expanded;
            return;
        }
        if (this.isCategory)
            return;
        if (this.$item?.DATA?.transitOnly === true) {
            this.expanded = !this.expanded;
            return;
        }
        this.$pdp.focusedItem = this.$item;
        if (this._canExecuteOnClick(e))
            this._runExecuteOnClick();
    },
    setItemFocus(e){
        e.stopPropagation();
        if (this.$item?.isCategoryGroup || this.isHandlerGroupFolder) {
            this.expanded = !this.expanded;
            return;
        }
        if (this.$item?.DATA?.transitOnly === true) {
            this.expanded = !this.expanded;
            return;
        }
        const tree = this.$pdp?.tree;
        if (tree)
            tree._lastUserFocusTs = Date.now();
        this.$pdp.focusedItem = this.$item;
        this.$pdp.focusedNode = this;
        tree?.recordNodeFocused?.(this.$item);
        if (this._canExecuteOnClick(e))
            this._runExecuteOnClick();
    },
    get isFocused() {
        if (!this.$pdp.allowFocus)
            return false;
        return this.$pdp.focusedItem === this.$item;
    },

    get isCategory() {
        return Boolean(this.$item?.isCategoryGroup) || (this.$pdp.allowCategories && this.hideRoots > 0 && this.$item?.type === '$folder');
    },
    get showCategoryModeToggle() {
        if (this.isCategory || !this.$item || this.$item.isCategoryGroup)
            return false;
        // Только явно объявленный контейнер с группировкой (в главном дереве — /PLUGINS).
        // Наличие `category` у детей само по себе кнопку не показывает: в «Структуре» группировки нет.
        return this.$item.DATA?.groupByCategory === true;
    },
    get isGroupByCategory() {
        void this._categoryModeTick;
        if (!this.$item)
            return false;
        const key = 'work.treeGroupByCategory:' + nodeStateKey(this.$item);
        const saved = typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null;
        if (saved === '1')
            return true;
        if (saved === '0')
            return false;
        return this.$item.DATA?.groupByCategory === true;
    },
    toggleCategoryMode(e) {
        e?.stopPropagation?.();
        if (!this.$item)
            return;
        const key = 'work.treeGroupByCategory:' + nodeStateKey(this.$item);
        const next = !this.isGroupByCategory;
        try { localStorage.setItem(key, next ? '1' : '0'); } catch {}
        this._categoryModeTick = (this._categoryModeTick || 0) + 1;
        this.expanded = true;
    },
    _onDragstart(/**@type {DragEvent}*/e) {
        e.stopPropagation();
        if (e.dataTransfer) {
            const dt = e.dataTransfer;
            // виртуальные узлы (места) не обязаны сериализоваться полностью
            let json = '';
            try {
                json = JSON.stringify(this.$item);
            }
            catch {
                json = JSON.stringify({ path: this.$item?.path, label: this.$item?.label });
            }
            dt.setData('data', json);
            dt.setData('application/json', json);
            dt.setData('text/plain', this.$item.short || this.$item.path || '');
            dt.setData('application/oda.work.shortcut', JSON.stringify({
                icon: this.$item.icon,
                label: this.$item.label,
                path: this.$item.short
            }));
            dt.effectAllowed = "all";
        }
    },
    get showExpander() {
        if (this.isPinnedRoot)
            return false;
        return !this.$pdp.expanderOrder || !!this.expanderIcon;
    },
    get showCheckbox() {
        const cst = this._customCheckState;
        if (cst && cst.visible)
            return true;
        if (this.isCheckableClass)
            return Boolean(this.$pdp?.allowToggleCheck);
        return (this.$pdp.checkMode !== 'none') && !this.isCategory;// || !!this.checkboxIcon;
    },
    get rootNode() {
        return this.host === this.$pdp.tree;
    },
    hidden: {
        $def: false,
        $attr: true,
        /** скрыт поиском: ни сам, ни синхронно доступные потомки не совпали */
        get() {
            const f = String(this.$pdp.filter || '').toLowerCase();
            if (!f)
                return false;
            return !this._deepMatch(this.$item, f);
        }
    },
    _deepMatch(item, f) {
        if (!item)
            return false;
        const name = this.$pdp?.rawNames ? String(item.id || '') : String(item.label || item.id || '');
        if (name.toLowerCase().includes(f))
            return true;
        if (globalThis.WORK?.uid && item?.id === globalThis.WORK.uid && (item?.type === '$user' || item?.DATA?.isUser === true) && !item?.DATA?.usersContainer && ('моё'.includes(f) || 'мое'.includes(f)))
            return true;
        const rawKids = item[this.$pdp.itemsSelector];
        const cachedKids = Array.isArray(rawKids) ? rawKids : (item[R]?.cache?.[this.$pdp.itemsSelector] || []);
        if (Array.isArray(cachedKids) && cachedKids.some(k => this._deepMatch(k, f)))
            return true;
        const secKids = SEC_NODES_MAP.get(rawItem(item));
        if (Array.isArray(secKids) && secKids.some(k => this._deepMatch(k, f)))
            return true;
        return false;
    },
    $public: {
        hideTops: {
            $def: 0,
            set(n) {
                if (n > 0) {
                    this.expanded = true;
                }
            }
        },
        hideRoots: {
            $def: 0,
            set(n) {
                if (n > 0) {
                    this.expanded = true;
                }
            }
        }
    },
    get $item() {
        const it = this.$for?.item;
        if (it)
            this._bindItemWatch(it);
        return it;
    },
    expanded: {
        get() {
            if (this.hideTops > 0 || this.hideRoots > 0 || this.isPinnedRoot)
                return true;
            if (this.$pdp?.expandDepth > 0 && this.indentLevel < this.$pdp.expandDepth && this.$item?.expanded === undefined)
                return true;
            return this.$pdp.expandAll || this.$item?.expanded || false;
        },
        async set(n) {
            if (this.$item && n !== undefined) {
                const want = Boolean(n);
                if (this.isPinnedRoot && !want)
                    return;
                const tree = this.$pdp?.tree;
                const scroller = !want ? tree?.$('div[style*="overflow: auto"]') : null;
                const rowEl = !want ? this.$('.node') : null;
                const beforeVisualTop = rowEl ? rowEl.getBoundingClientRect().top : null;
                const beforeHostTop = !want ? this.getBoundingClientRect().top : null;
                const seq = (this._expSeq = (this._expSeq || 0) + 1);

                this.$item.expanded = want;
                if (this.hideTops < 1 && this.hideRoots < 1)
                    tree?.recordNodeExpanded?.(this.$item, want);
                this.invalidate?.('expanded', 'expanderIcon');
                if (want) {
                    this._loadingChildren = true;
                    this.invalidate?.('expanderIcon');
                    try {
                        await this.$pdp.getItems(this.$item, 1);
                    }
                    catch (err) {
                        console.warn('[tree] load children:', err?.message || err);
                    }
                    finally {
                        if (seq === this._expSeq) {
                            this._loadingChildren = false;
                            this.invalidate?.('items', 'visibleItems', 'expanded', 'expanderIcon');
                        }
                    }
                    if (seq !== this._expSeq)
                        return;
                    this.$item.expanded = true;
                    this.invalidate?.('items', 'visibleItems', 'expanded', 'expanderIcon');
                }
                if (!want) {
                    this.isStuck = false;
                    this.isStuckBottom = false;
                    if (scroller && beforeVisualTop !== null && beforeHostTop !== null && beforeHostTop < beforeVisualTop - 1) {
                        scroller.scrollTop = Math.max(0, scroller.scrollTop + (beforeHostTop - beforeVisualTop));
                        requestAnimationFrame(() => {
                            const curRow = this.$('.node') || this;
                            const afterTop = curRow.getBoundingClientRect().top;
                            if (Math.abs(afterTop - beforeVisualTop) > 2)
                                scroller.scrollTop = Math.max(0, scroller.scrollTop + (afterTop - beforeVisualTop));
                            tree?._onTreeScroll?.();
                        });
                    }
                }
                tree?._onTreeScroll?.();
            }
        }
    },
    checked: {
        async set(n) {
            if (n !== undefined) {
                if (this.isCheckableClass && this.$pdp.checkMode === 'none') {
                    await this._toggleModuleEnabled(!!n);
                    return;
                }
                if (this.$pdp.checkMode === 'ternary') {
                    // todo: рекурсия
                    //await this.$pdp.getItems(this.$item);
                }

                if (n) {
                    this.$pdp.checkedItems.add(this.$item);
                }
                else {
                    this.$pdp.checkedItems.remove(this.$item);
                }
            }
        },
        get(){
            const cst = this._customCheckState;
            if (cst && cst.visible)
                return Boolean(cst.checked);
            if (this.isCheckableClass && this.$pdp.checkMode === 'none') {
                this.$item.__version;
                return !this.isModuleBlocked;
            }
            return this.$pdp.checkedItems.includes(this.$item);
        }
    },
    _onCheckboxTap() {
        const cst = this._customCheckState;
        if (cst && cst.visible) {
            if (cst.disabled)
                return;
            this.$pdp?.nodeContext?.onNodeCheckTap?.(this.$item, !cst.checked);
            return;
        }
        if (!this.$pdp?.allowToggleCheck)
            return;
        if (this.isCheckableClass && this.$pdp.checkMode === 'none') {
            if (this.isCheckboxLocked)
                return;
            this._toggleModuleEnabled(this.isModuleBlocked);
            return;
        }
        this.checked = !this.checked;
    },
    async _toggleModuleEnabled(nextEnabled) {
        const it = this.$item;
        if (!it?.fetch)
            return;
        const nextDisabled = !nextEnabled;
        try {
            const res = await it.fetch('set_enabled', { enabled: nextEnabled, disabled: nextDisabled }, {});
            if (res && typeof res === 'object') {
                it.DATA ??= {};
                const isDis = 'disabled' in res ? Boolean(res.disabled) : (res.enabled === false);
                it.DATA.disabled = isDis;
                it.DATA.enabled = !isDis;
                it.DATA.localDisabled = 'localDisabled' in res ? Boolean(res.localDisabled) : (res.localEnabled === false);
                it.DATA.localEnabled = !it.DATA.localDisabled;
                if ('parentDisabled' in res) it.DATA.parentDisabled = Boolean(res.parentDisabled);
                if ('systemBlocked' in res) it.DATA.systemBlocked = Boolean(res.systemBlocked);
                if ('moduleStatus' in res) it.DATA.moduleStatus = res.moduleStatus;
                if ('moduleStatusReason' in res) it.DATA.moduleStatusReason = res.moduleStatusReason;
                if (this.$item?.type === '$user' && isDis)
                    it.DATA.online = false;
                Reactor?.invalidate?.(it, 'DATA', 'disabled', 'enabled', 'online');
                const basePath = String(it.path || it.short || '').replace(/\/+$/, '');
                if (basePath && basePath !== '/') {
                    const prefix = basePath + '/';
                    for (const sub of Object.values(globalThis.CORE?.$item?.ITEMS || {})) {
                        const sp = String(sub?.path || sub?.short || '');
                        if (sub && sub !== it && sp.startsWith(prefix)) {
                            sub.DATA ??= {};
                            sub.DATA.parentDisabled = isDis;
                            sub.DATA.disabled = Boolean(sub.DATA.localDisabled || sub.DATA.parentDisabled || sub.DATA.systemBlocked);
                            sub.DATA.enabled = !sub.DATA.disabled;
                            Reactor?.invalidate?.(sub, 'DATA', 'disabled', 'enabled');
                            sub.increaseVersion?.();
                        }
                    }
                }
            }
            const isUserToggle = it?.type === '$user' || it?.DATA?.isUser === true;
            const invKeys = ['_isOwnOrDataBlocked', '_ancestorTreeNodeBlocked', 'isModuleBlocked', 'isCheckboxLocked', 'checked', 'checkboxIcon', 'moduleCheckboxTitle', 'isUserDisabled', 'isUserOnline', 'isUserOffline'];
            const itemPath = String(it?.path || it?.short || '').replace(/\/+$/, '');
            const affectsNode = (comp) => {
                if (!comp)
                    return false;
                if (comp === this)
                    return true;
                const ci = comp.$item;
                if (!ci || ci === it)
                    return true;
                const cp = String(ci.path || ci.short || '').replace(/\/+$/, '');
                return Boolean(itemPath && itemPath !== '/' && cp && (cp === itemPath || cp.startsWith(itemPath + '/')));
            };
            // Точечно обновляем только изменённый узел и его потомков (каскад parentDisabled),
            // не перерисовывая всё дерево и соседние строки.
            for (const comp of this.$pdp?.tree?._mountedNodes || []) {
                const usersContainer = isUserToggle && comp?.$item?.DATA?.usersContainer === true;
                if (!usersContainer && !affectsNode(comp))
                    continue;
                if (usersContainer) {
                    comp.invalidate?.('items', 'visibleItems');
                    comp.invalidate?.(...invKeys);
                }
                else
                    comp.invalidate?.(...invKeys);
            }
            this.invalidate?.(...invKeys);
            it.increaseVersion?.();
            it.fire?.('changed', { statusOnly: true });
            if (isUserToggle) {
                try {
                    globalThis.WORK?.authEvents?.dispatchEvent?.(new CustomEvent('user-online', { detail: { item: it } }));
                } catch {}
            }
        }
        catch (e) {
            const msg = String(e?.message || e);
            console.warn('[tree] set_enabled:', msg);
            if (typeof this.$pdp?.nodeContext?.onNodeError === 'function')
                this.$pdp.nodeContext.onNodeError(msg);
        }
    },
    onNodeDblClick(e) {
        if (this.isCategory || !this.$item)
            return;
        if (this.$item.DATA?.transitOnly === true) {
            this.expanded = !this.expanded;
            return;
        }
        this.$pdp.focusedItem = this.$item;
        this.$pdp.focusedNode = this;
        if (this.$pdp.autoRun === false && !this.$pdp.executeOnClick) {
            if (typeof this.$pdp.execute === 'function')
                this.$pdp.execute(this.$item);
            else
                this.$item.execute?.();
        }
    },
    get items() {
        void this.$pdp?.hideSystem;
        void this._categoryModeTick;
        if (this.$item?.isCategoryGroup)
            return Promise.resolve(this.$item.items || []);
        const isLinkItem = isLinkNode(this.$item);
        if (this.$pdp?.cleanStructure && !isLinkItem && isMainTreeLeaf(this.$item))
            return Promise.resolve([]);
        const sel = this.$pdp.itemsSelector;
        const loadRaw = () => {
            const rawTarget = this.$item?.[R]?.target || this.$item;
            const itemsDesc = rawTarget ? Object.getOwnPropertyDescriptor(rawTarget, 'items') : null;
            const hasOwnItems = Boolean(itemsDesc && !itemsDesc.get && Array.isArray(itemsDesc.value));
            const isMainTreeTarget = this.$pdp?.cleanStructure && !isLinkItem && sel === 'items' && this.$item?.type !== '$file'
                && !String(this.$item?.short || '').includes('~');
            if (isMainTreeTarget && !hasOwnItems && !Array.isArray(this.$item?.[R]?.cache?.items)) {
                return WORK.fetch(location.origin + (this.$item.short || '/'), 'info', { deep: 1, tree: 'main' })
                    .then(r => {
                        if (r && typeof r === 'object' && !Array.isArray(r)) {
                            const { items: _kids, ...meta } = r;
                            Object.assign(this.$item.DATA ??= {}, meta, { _mainTreeMetaFetched: true });
                            if (meta.treeSubtitle !== undefined) {
                                this.$item.increaseVersion?.();
                                this.$?.('item-node')?.invalidate?.('subtitle');
                                this.$?.('item-node')?.render?.();
                            }
                        }
                        const bound = WORK.__bind(Array.isArray(r?.items) ? r.items : []);
                        this.$item.items = bound;
                        return bound;
                    });
            }
            if (isMainTreeTarget && this.hideTops < 1 && this.$item?.DATA?.rootSection !== true
                && this.$item?.DATA?.treeSubtitle === undefined && !this.$item?.DATA?._mainTreeMetaFetched
                && this.isStructureNode) {
                const targetItem = this.$item;
                (targetItem.DATA ??= {})._mainTreeMetaFetched = true;
                WORK.fetch(location.origin + (targetItem.short || '/'), 'info', { deep: 0, tree: 'main' })
                    .then(r => {
                        if (r && typeof r === 'object' && !Array.isArray(r)) {
                            const { items: _kids, ...meta } = r;
                            Object.assign(targetItem.DATA ??= {}, meta, { _mainTreeMetaFetched: true });
                            if (meta.treeSubtitle !== undefined) {
                                targetItem.increaseVersion?.();
                                if (this.$item === targetItem) {
                                    this.$?.('item-node')?.invalidate?.('subtitle');
                                    this.$?.('item-node')?.render?.();
                                }
                            }
                        }
                    })
                    .catch(() => {});
            }
            return Promise.resolve(this.$item?.[sel]);
        };
        return loadRaw().then(async raw => {
            let items = applyTreeFilters(raw, this.$pdp, this.$item);
            if (this.$item?.type === '$server') {
                const meta = this.$pdp?.tree?._resolveRootBossMeta
                    ? await this.$pdp.tree._resolveRootBossMeta(this.$item)
                    : { isRootBoss: Boolean(WORK?.DEV_MODE || await Promise.resolve(this.$item.isBoss).catch(() => false)) };
                const isRootBoss = Boolean(meta?.isRootBoss);
                if (!isRootBoss) {
                    items = items.filter(f => f instanceof CORE.$class);
                }
            }
            if (this.$pdp?.cleanStructure && !isLinkItem) {
                items = filterMainTreeItems(items, this.$item);
            }
            const flattenedSet = new Set();
            if (this.$pdp?.cleanStructure && !isLinkItem && Array.isArray(items) && items.some(it => it?.DATA?.flattenInTree === true)) {
                items = await flattenTreeContainerItems(items, this.$pdp, flattenedSet);
            }
            this._flattenedKids = flattenedSet.size ? flattenedSet : null;
            if (Array.isArray(items) && isRootSectionNode(this.$item)) {
                this._rootChildCount = items.length;
                try {
                    if (this.$item?.DATA && typeof this.$item.DATA === 'object')
                        this.$item.DATA.treeChildCount = items.length;
                } catch {}
            }
            if (this.$item?.DATA?.usersContainer === true && Array.isArray(items)) {
                try {
                    const meta = this.$pdp?.tree?._resolveRootBossMeta
                        ? await this.$pdp.tree._resolveRootBossMeta()
                        : { isRootBoss: Boolean(WORK?.DEV_MODE) };
                    const isAdm = Boolean(meta?.isRootBoss);
                    if (this.$pdp?.cleanStructure) {
                        if (!isAdm && globalThis.WORK?.uid) {
                            const contacts = await globalThis.WORK.fetch('/', 'visible_contacts').catch(() => []);
                            if (Array.isArray(contacts)) {
                                const allowed = new Set(contacts.map(c => c?.id).filter(Boolean));
                                items = items.filter(u => allowed.has(u?.id));
                            }
                        }
                        if (globalThis.WORK?.uid && !globalThis.WORK._userSettingsLoaded && typeof globalThis.WORK.loadUserSettings === 'function')
                            await globalThis.WORK.loadUserSettings().catch(() => {});
                        const selfUid = String(globalThis.WORK?.uid || '');
                        const rawPinned = globalThis.WORK?.userSettings?.pinnedUsers;
                        const pinnedSet = new Set(Array.isArray(rawPinned) ? rawPinned.map(String).filter(x => x && x !== selfUid) : []);
                        items = sortUserListItems(items, { selfUid, pinnedSet });
                        this._sortedUserItems = items;
                        this._userListVersion = (this._userListVersion || 0) + 1;
                    }
                }
                catch { /* оставляем исходный список */ }
            }
            // Виртуальные ссылки делегированных рабочих классов: только у `$role`
            // (у `$project` в главном дереве Модули скрыты, у `$user` в главном дереве — только сам пользователь).
            try {
                const d = this.$item?.DATA || {};
                const wantLinks = this.$item && !isLinkNode(this.$item)
                    && d.transitOnly !== true
                    && d.isRole === true;
                if (wantLinks && Array.isArray(items)) {
                    const keyObj = rawItem(this.$item);
                    let p = SEC_TREE_PROMISES.get(keyObj);
                    if (!p) {
                        p = this._buildLinkNodes(this.$item);
                        SEC_TREE_PROMISES.set(keyObj, p);
                    }
                    this._secTree = p;
                    const extra = await p;
                    if (extra?.length)
                        items = [...extra, ...items];
                }
            }
            catch { /* без ссылок */ }
            if (Array.isArray(items) && items.length) {
                const hasCat = items.some(it => Boolean(String(it?.DATA?.category || it?.category || '').trim()));
                if (this._hasCategoryChildren !== hasCat)
                    this._hasCategoryChildren = hasCat;
                if (hasCat && this.$item?.DATA?.groupByCategory === true && this.isGroupByCategory && !this.$pdp?.filter) {
                    const groups = new Map();
                    const structItems = [];
                    const rest = [];
                    for (const it of items) {
                        if (it?.DATA?.isRole === true || it?.DATA?.isProject === true || it?.DATA?.isStructure === true) {
                            structItems.push(it);
                            continue;
                        }
                        const cat = String(it?.DATA?.category || it?.category || '').trim();
                        if (!cat) {
                            rest.push(it);
                            continue;
                        }
                        if (!groups.has(cat))
                            groups.set(cat, []);
                        groups.get(cat).push(it);
                    }
                    const baseShort = String(this.$item?.short || this.$item?.path || '');
                    const groupNodes = [];
                    for (const [cat, list] of groups.entries()) {
                        groupNodes.push({
                            id: '__cat__:' + cat,
                            short: `${baseShort}#cat:${cat}`,
                            path: `${baseShort}#cat:${cat}`,
                            label: cat,
                            isCategoryGroup: true,
                            expanded: true,
                            items: list,
                            DATA: { label: cat, hasItems: true, treeChildCount: list.length },
                        });
                    }
                    groupNodes.sort((a, b) => a.label.localeCompare(b.label, 'ru'));
                    items = [...structItems, ...groupNodes, ...rest];
                }
            }
            if (!this._boundChangedOnce && this.$item?.addEventListener) {
                this._boundChangedOnce = true;
                this._onceChangedTarget = this.$item;
                this._onceChangedFn = e => {
                    const detailVal = e?.detail?.value;
                    if (detailVal && typeof detailVal === 'object' && detailVal.statusOnly) {
                        this.invalidate?.('_isOwnOrDataBlocked', '_ancestorTreeNodeBlocked', 'isModuleBlocked', 'isCheckboxLocked', 'checked', 'checkboxIcon', 'moduleCheckboxTitle', 'isCheckableClass', 'showCheckbox');
                        this.render?.();
                        if (this.$item?.addEventListener)
                            this.$item.addEventListener('changed', this._onceChangedFn, { once: true });
                        return;
                    }
                    this._boundChangedOnce = false;
                    this._onceChangedTarget = null;
                    this._onceChangedFn = null;
                    this.async(async () => {
                        this._secTree = null;
                        if (this.$item)
                            SEC_TREE_PROMISES.delete(rawItem(this.$item));
                        const createdChildId = typeof detailVal === 'string' ? detailVal : '';
                        if (createdChildId || this.$item?.expanded || this.hideTops > 0 || this.hideRoots > 0)
                            this.$item.expanded = true;
                        if (createdChildId) {
                            let item = (await this.items)?.find(f => f.id === createdChildId);
                            if (item)
                                this.$pdp.tree.focusedItem = item;
                        }
                    });
                };
                this.$item.addEventListener('changed', this._onceChangedFn, { once: true });
            }
            if (this.$pdp?.rawNames && Array.isArray(items) && items.length > 1) {
                const isFileItem = (it) => Boolean(it && ((typeof CORE !== 'undefined' && CORE.$file && it instanceof CORE.$file) || it.type === '$file'));
                items = [...items].sort((a, b) => {
                    const af = isFileItem(a) ? 1 : 0;
                    const bf = isFileItem(b) ? 1 : 0;
                    if (af !== bf)
                        return af - bf;
                    const aid = String(a?.id || '');
                    const bid = String(b?.id || '');
                    return aid.localeCompare(bid, 'ru', { numeric: true, sensitivity: 'base' })
                        || aid.localeCompare(bid);
                });
            }
            if (typeof this.$pdp?.itemFilter === 'function')
                items = this.$pdp.itemFilter(items, this.$item) || [];
            this.$pdp?.tree?._applySavedStateToItems?.(items);
            if (items.length && typeof this.$pdp?.nodeContext?.onItemsLoaded === 'function')
                this.$pdp.nodeContext.onItemsLoaded(items, this.$item);
            return items;
        })
    },
    /**
     * SWR-обёртка над асинхронным `items`: пока новый список загружается после WS `changed`,
     * возвращает последний валидный массив, не очищая DOM дочерних узлов.
     */
    get visibleItems() {
        void this.itemsVersion;
        void this.$pdp?.hideSystem;
        void this.$pdp?.filter;
        void this._categoryModeTick;
        const owner = rawItem(this.$item);
        if (!owner) {
            this._cachedItems = null;
            this._cachedItemsOwner = null;
            this._lastItemsPromise = null;
            return [];
        }
        if (this._cachedItemsOwner !== owner) {
            this._cachedItems = null;
            this._cachedItemsOwner = owner;
            this._lastItemsPromise = null;
        }
        const p = this.items;
        if (Array.isArray(p)) {
            this._cachedItems = p;
            this._lastItemsPromise = null;
            return p;
        }
        if (p && typeof p.then === 'function' && p !== this._lastItemsPromise) {
            this._lastItemsPromise = p;
            const seq = (this._itemsReqSeq = (this._itemsReqSeq || 0) + 1);
            p.then(resolved => {
                if (seq !== this._itemsReqSeq || rawItem(this.$item) !== owner)
                    return;
                const next = Array.isArray(resolved) ? resolved : [];
                const prev = this._cachedItems;
                const same = Array.isArray(prev)
                    && prev.length === next.length
                    && prev.every((a, idx) => {
                        const b = next[idx];
                        return a === b || (rawItem(a) === rawItem(b) && (a?.path || a?.id) === (b?.path || b?.id));
                    });
                if (!same) {
                    this._cachedItems = next;
                    this.itemsVersion = (this.itemsVersion || 0) + 1;
                    this.invalidate?.('visibleItems', 'expanderIcon');
                    this.render?.();
                }
            }).catch(() => {});
        }
        return this._cachedItems || [];
    },
    /**
     * Виртуальные ссылки делегированных рабочих классов у `$role`.
     * Один запрос link_tree на узел; результат кэшируется.
     */
    async _buildLinkNodes(item) {
        if (!item || !item.path || item.type === '$server' || !(item instanceof CORE.$class))
            return [];
        let treeNodes = null;
        try {
            treeNodes = await item.fetch('link_tree');
        }
        catch { return []; }
        if (!Array.isArray(treeNodes) || !treeNodes.length)
            return [];
        const links = await bindLinkTree(treeNodes, (path, node) => {
            const cached = CORE?.$item?.ITEMS?.[path];
            if (cached)
                return cached;
            if (node?.type && node?.path && typeof WORK?.__bind === 'function') {
                return WORK.__bind({
                    id: node.path.split('/').pop(),
                    path: node.path,
                    label: node.label,
                    icon: node.icon,
                    color: node.color || '',
                    type: node.type,
                    objectCount: node.objectCount,
                }, node.path);
            }
            return WORK.get_item(path);
        });
        const prefix = `${item.short || item.path || ''}#link`;
        const stampLinks = (list, pfx) => {
            for (const ln of list || []) {
                if (!ln || typeof ln !== 'object')
                    continue;
                const sk = `${pfx}->${ln.short || ln.path || ln.id || ''}`;
                Object.defineProperty(ln, '_stateKey', { value: sk, configurable: true });
                if (Array.isArray(ln.items) && ln.items.length)
                    stampLinks(ln.items, sk);
            }
            this.$pdp?.tree?._applySavedStateToItems?.(list);
        };
        stampLinks(links, prefix);
        SEC_NODES_MAP.set(rawItem(item), links);
        return links;
    },
    /**
     * Есть ли дети по флагу сервера (hasItems), без запроса @items. undefined — флага нет
     * или он неприменим (ветка настройки достраивает детей на клиенте, фильтры дерева отсекают часть).
     */
    get knownHasItems() {
        return knownHasItems(this.$item, this.$pdp);
    },
    get expanderIcon() {
        if (this.isPinnedRoot)
            return '';
        if (this._loadingChildren)
            return 'spinners:3-dots-bounce';
        let icon = 'icons:chevron-right';
        if (this.expanded)
            icon += ':90'
        if (this.$pdp?.showPlaces && this.hasSecurity)
            return icon;
        const known = this.knownHasItems;
        if (known !== undefined)
            return known ? icon : '';
        return Promise.resolve(this.items).then(items => items?.length ? icon : '');
    },
    iconChecked: 'icons:check-box',
    iconUnchecked: 'icons:check-box-outline-blank',
    iconIntermediate: 'icons:check-box-indeterminate',
    get checkboxIcon() {
        const cst = this._customCheckState;
        if (cst && cst.visible)
            return cst.checked ? this.iconChecked : this.iconUnchecked;
        if (this.isCheckableClass && this.$pdp.checkMode === 'none')
            return this.checked ? this.iconChecked : this.iconUnchecked;
        if (this.$pdp.checkMode === 'none') {
            return '';
        }
        if (this.$pdp.checkMode === 'ternary') {
            if (this.checked) {
                return this.iconChecked;
            }
            // todo: Получить checked у дочерних
        }
        return this.checked ? this.iconChecked : this.iconUnchecked;
    }
})
