import { bindLinkTree, isLinkNode } from './link-nodes.js';

const SEC_TREE_PROMISES = new WeakMap();
const SEC_NODES_MAP = new WeakMap();
function rawItem(it) {
    return it?.[R]?.target || it;
}

const MAIN_TREE_LEAF_TYPES = new Set(['$module', '$mcp', '$user', '$ai']);

function isRootSectionNode(it) {
    const p = String(it?.path || it?.short || '').replace(/\/+$/, '');
    return p !== '' && p !== '/' && /^\/[^/]+$/.test(p);
}

function isModulesContainer(it) {
    if (!it)
        return false;
    const p = String(it.path || it.short || '').replace(/\/+$/, '');
    if (it.type === '$domain' && (it.id === 'MODULES' || /(?:^|\/)MODULES(?:\/|$)/.test(p)))
        return true;
    return it.type === '$folder' && /(?:^|\/)MODULES(?:\/|$)/.test(p);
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
        return items;
    const mtc = parseMainTreeChildren(parent.DATA?.mainTreeChildren);
    if (mtc) {
        const allow = new Set(mtc);
        return items.filter(f => f && allow.has(f.type));
    }
    if (isModulesContainer(parent))
        return items.filter(f => f && (f.type === '$domain' || f.type === '$folder' || f.type === '$module' || f.type === '$provider' || f.type === '$mcp'));
    if (parent.type === '$folder')
        return items;
    if (isRootSectionNode(parent))
        return items.filter(f => f && !f.DATA?.objects);
    if (isMainTreeLeaf(parent))
        return [];
    if (parent.type === '$project' || parent.type === '$structure' || parent.DATA?.isStructure || parent.DATA?.isProject || parent.DATA?.isDepartment)
        return items.filter(f => f && (f.type === '$structure' || f.type === '$project' || f.DATA?.isStructure || f.DATA?.isDepartment || f.DATA?.isProject));
    if (parent.type === '$provider')
        return items.filter(f => f?.type === '$ai');
    return items.filter(f => f && !f.DATA?.objects);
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
        if (it.type === '$project' || it.type === '$structure' || it.DATA?.isProject || it.DATA?.isDepartment)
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
    if (f.path === '/MODULES/Модели' || f.id === 'Модели')
        return true;
    if (f.type === '$provider')
        return (f.aiActive ?? f.DATA?.aiActive) !== false;
    if (f.type && f.type !== '$ai')
        return true;
    if ((f.aiActive ?? f.DATA?.aiActive) === false)
        return false;
    const mod = String(f.DATA?.modality || '').toLowerCase();
    if (['image', 'audio', 'embedding', 'video', 'voice', 'asr', 'tts', 'stt'].includes(mod))
        return false;
    const name = String(f.id || f.label || f.DATA?.label || '').toLowerCase();
    if (/(flux|sdxl|stable-?diffusion|z-image|embedding|bge-|rerank|whisper|\basr\b|\btts\b|\bstt\b|voice|kokoro|musicgen|wan2|ltx-video)/i.test(name))
        return false;
    const rawCaps = f.DATA?.capabilities;
    if (rawCaps != null) {
        const list = Array.isArray(rawCaps)
            ? rawCaps.map(String)
            : String(rawCaps || '').split(/[\s,]+/).filter(Boolean);
        if (list.length > 0 && !list.includes('chat'))
            return false;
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
                    node?.invalidate?.('items', 'expanderIcon', 'knownHasItems');
                if (!this.$item || !this.items?.length)
                    return;
                const root = this.$item;
                this.getItems(root, 1).then(() => {
                    if (this.$item !== root)
                        return;
                    for (const node of this._mountedNodes || [])
                        node?.invalidate?.('items', 'expanderIcon', 'knownHasItems');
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
                if (this.hideRoots > 0 || this.hideTops > 0)
                    n.expanded = true;
                this.items = [n];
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
    _onTreeScroll() {
        if (this._scrollRaf)
            return;
        this._scrollRaf = requestAnimationFrame(() => {
            this._scrollRaf = 0;
            const scroller = this.$('div[style*="overflow: auto"]');
            const scrollTop = scroller ? scroller.getBoundingClientRect().top : 0;
            for (const n of this._mountedNodes || [])
                n._syncStuck?.(scrollTop);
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
            .node.structure-only-node {
                height: 36px;
                min-height: 36px;
            }
            .node.is-stuck {
                position: sticky !important;
                background: light-dark(#f6f6f8, color-mix(in oklch, var(--content-color) 10%, var(--content-background)));
                border-bottom: 1px solid var(--subtle-border);
                box-shadow: 0 1px 2px var(--shadow-color);
            }
            .node:hover:not(.node-focused) {
                background: color-mix(in oklch, var(--content-color) 6%, var(--content-background));
            }
            .node.is-stuck:hover:not(.node-focused) {
                background: light-dark(#ededf2, color-mix(in oklch, var(--content-color) 14%, var(--content-background)));
            }
            .node.node-focused {
                background: light-dark(#e0e0e0, color-mix(in oklch, var(--content-color) 18%, var(--content-background)));
                box-shadow: inset 0 -2px 0 var(--accent-color);
            }
            .node.module-blocked item-node {
                opacity: .5;
                filter: grayscale(1);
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
                @apply --dark;
            }
            [category]>item-node{
                padding: 0px;
            }
        </style>
        <div draggable="true" ~if="hideTops<1" class='node' ~class="{'node-focused': isFocused, 'is-stuck': isStuck, 'module-blocked': isModuleBlocked, 'large-icon-node': isLargeIconNode, 'medium-icon-node': isMediumIconNode, 'structure-only-node': isDepartmentNode}" :style="nodeStickyStyle" :category="isCategory"  @tap="isCategory?$pdp.focusedItem=$pdp.focusedItem:$pdp.focusedItem = $item" @dblclick.stop="onNodeDblClick($event)" @dragstart>
            <oda-icon ~if="hideRoots<1" ~show="showExpander" :disabled="!expanderIcon" :icon="expanderIcon" :icon-size="expanderIconSize" @tap.stop="expanded = !expanded"></oda-icon>
            <div vertical flex style="min-width: 0; overflow: hidden;">
                <div horizontal flex style="min-width: 0; overflow: hidden; align-items: center;">
                    <oda-icon ~show="showCheckbox" :disabled="!checkboxIcon || isCheckboxLocked" :icon="checkboxIcon" :icon-size="20" :title="moduleCheckboxTitle" @tap.stop="_onCheckboxTap($event)"></oda-icon>
                    <item-node flex style="min-width: 0;" :expanded :auto-run="$pdp.autoRun" :show-users :show-size="showSize && !isCategory" :hide-icon="isCategory" :show-tools="isFocused && showTools" :menu-mode :$item :show-status @tap="setItemFocus">
                        <item-users ~if="isPlace" :$item="$item.owner" :place="$item.trail" :select-mode="false" :icon-size="20"></item-users>
                        <span class="access" ~if="isLinkWrite">A</span>
                        <span class="access" ~if="isLinkRead">R</span>
                    </item-node>
                </div>
            </div>
        </div>
        <div horizontal flex ~if="expanded || $pdp.filter" style="overflow: visible;">
            <div class='step' ~if="hideRoots<1"></div>
            <div class='sub-nodes'>
                <oda-tree-node :show-status :show-users ~is="nodeTemplate" :sticky-level="hideTops > 0 ? stickyLevel : stickyLevel + 1" :sticky-top="hideTops > 0 ? stickyTop : stickyTop + rowHeight" :indent-level="hideTops > 0 || hideRoots > 0 ? indentLevel : indentLevel + 1" :hide-roots="hideRoots-1" :hide-tops="hideTops-1" ~for='items' :$item="$for?.item" :menu-mode></oda-tree-node>
            </div>
        </div>
    `,
    stickyLevel: 0,
    stickyTop: 0,
    indentLevel: 0,
    isStuck: false,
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
            this.async(async () => {
                this._secTree = null;
                if (this.$item) {
                    const k = rawItem(this.$item);
                    SEC_TREE_PROMISES.delete(k);
                    SEC_NODES_MAP.delete(k);
                    this.invalidate?.('hasSecurity', 'knownHasItems', 'items', 'expanderIcon');
                    const createdChildId = typeof e?.detail?.value === 'string' ? e.detail.value : '';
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
    _syncStuck(scrollTop = 0) {
        if (this.hideTops > 0 || !this.expanded || !this.expanderIcon) {
            if (this.isStuck)
                this.isStuck = false;
            return;
        }
        const subEl = this.$('.sub-nodes');
        if (!subEl) {
            if (this.isStuck)
                this.isStuck = false;
            return;
        }
        const lvl = Number(this.stickyLevel) || 0;
        const rawTop = Number(this.stickyTop);
        const topPx = Number.isFinite(rawTop) ? rawTop : (lvl * 32);
        const rh = this.rowHeight || 32;
        const targetTop = scrollTop + topPx;
        const hRect = this.getBoundingClientRect();
        const stuck = hRect.height > rh + 4 && hRect.top <= targetTop + 1 && hRect.bottom > targetTop + rh + 2;
        if (this.isStuck !== stuck)
            this.isStuck = stuck;
    },
    get nodeStickyStyle() {
        const lvl = Number(this.stickyLevel) || 0;
        const rawTop = Number(this.stickyTop);
        const topPx = Number.isFinite(rawTop) ? rawTop : (lvl * 32);
        const indentLvl = Number(this.indentLevel) || 0;
        const step = Number(this.$pdp?.step) || 12;
        const indent = indentLvl > 0 ? indentLvl * step : 0;
        const padStyle = indent > 0 ? `margin-left: -${indent}px; padding-left: ${2 + indent}px;` : '';
        if (this.hideTops > 0 || !this.expanded || !this.expanderIcon)
            return padStyle;
        return `${padStyle} position: sticky !important; top: ${topPx}px; z-index: ${Math.max(1, 30 - lvl)};`;
    },
    get isLargeIconNode() {
        const it = this.$item;
        if (!it || isLinkNode(it) || ('isPlace' in Object(it) && it.isPlace))
            return false;
        const t = it.type;
        const isNetServer = t === '$node' && it.id !== 'NODES';
        return it instanceof CORE.$user || it.DATA?.isStructure === true || t === '$user' || t === '$project' || t === '$structure' || t === '$server' || isNetServer;
    },
    get isMediumIconNode() {
        return this.isModule;
    },
    get isDepartmentNode() {
        return false;
    },
    get rowHeight() {
        if (this.isLargeIconNode)
            return 64;
        if (this.isMediumIconNode)
            return 42;
        if (this.isDepartmentNode)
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
        return Boolean(it && !isLinkNode(it) && (it.type === '$module' || it.type === '$provider' || it.type === '$mcp'));
    },
    get isToggleableUser() {
        const it = this.$item;
        if (!it || isLinkNode(it) || it.type !== '$user' || it.DATA?.usersContainer === true)
            return false;
        if (globalThis.WORK?.uid && it.id === globalThis.WORK.uid)
            return false;
        const tree = this.$pdp?.tree;
        return Boolean(globalThis.WORK?.DEV_MODE || tree?._isRootBoss);
    },
    get isCheckableClass() {
        const it = this.$item;
        if (!it || isLinkNode(it) || ('isPlace' in Object(it) && it.isPlace) || it.type === '$server' || it.DATA?.usersContainer === true)
            return false;
        if (it.type === '$user')
            return this.isToggleableUser;
        if (this.isModule)
            return true;
        return Boolean(it.DATA?.allowCheck === true || it.allowCheck === true);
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
    get isCheckboxLocked() {
        const it = this.$item;
        if (!it)
            return false;
        it.__version;
        const d = it.DATA;
        return Boolean(d?.systemBlocked === true || d?.parentDisabled === true || this._ancestorTreeNodeBlocked);
    },
    get moduleCheckboxTitle() {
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
    setItemFocus(e){
        e.stopPropagation();
        const tree = this.$pdp?.tree;
        if (tree)
            tree._lastUserFocusTs = Date.now();
        this.$pdp.focusedItem = this.$item;
        this.$pdp.focusedNode = this;
        tree?.recordNodeFocused?.(this.$item);
    },
    get isFocused() {
        if (!this.$pdp.allowFocus)
            return false;
        return this.$pdp.focusedItem === this.$item;
    },

    get isCategory() {
        return this.$pdp.allowCategories && this.hideRoots > 0 && this.$item?.type === '$folder'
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
        return !this.$pdp.expanderOrder || !!this.expanderIcon;
    },
    get showCheckbox() {
        if (this.isCheckableClass)
            return true;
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
        if (String(item.label || item.id || '').toLowerCase().includes(f))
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
            if (this.hideTops > 0 || this.hideRoots > 0)
                return true;
            return this.$pdp.expandAll || this.$item?.expanded || false;
        },
        async set(n) {
            if (this.$item && n !== undefined) {
                const want = Boolean(n);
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
                    await this.$pdp.getItems(this.$item, 1);
                    if (seq !== this._expSeq)
                        return;
                    this.$item.expanded = true;
                    this.invalidate?.('items', 'expanded', 'expanderIcon');
                }
                if (!want) {
                    this.isStuck = false;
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
                if ((this.isModule || this.isToggleableUser) && this.$pdp.checkMode === 'none') {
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
            if (this.isCheckableClass && this.$pdp.checkMode === 'none') {
                this.$item.__version;
                return !this.isModuleBlocked;
            }
            return this.$pdp.checkedItems.includes(this.$item);
        }
    },
    _onCheckboxTap() {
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
            this.invalidate?.('_isOwnOrDataBlocked', '_ancestorTreeNodeBlocked', 'isModuleBlocked', 'isCheckboxLocked', 'checked', 'checkboxIcon', 'moduleCheckboxTitle');
            for (const comp of this.$pdp?.tree?._mountedNodes || []) {
                if (comp && comp !== this) {
                    comp.invalidate?.('_isOwnOrDataBlocked', '_ancestorTreeNodeBlocked', 'isModuleBlocked', 'isCheckboxLocked', 'checked', 'checkboxIcon', 'moduleCheckboxTitle');
                    comp.render?.();
                }
            }
            this.render?.();
            it.increaseVersion?.();
            it.fire?.('changed');
        }
        catch (e) {
            console.warn('[tree] set_enabled:', e?.message || e);
        }
    },
    onNodeDblClick(e) {
        if (this.isCategory || !this.$item)
            return;
        this.$pdp.focusedItem = this.$item;
        this.$pdp.focusedNode = this;
        if (this.$pdp.autoRun === false) {
            if (typeof this.$pdp.execute === 'function')
                this.$pdp.execute(this.$item);
            else
                this.$item.execute?.();
        }
    },
    get items() {
        void this.$pdp?.hideSystem;
        if (this.$pdp?.cleanStructure && isMainTreeLeaf(this.$item))
            return Promise.resolve([]);
        const sel = this.$pdp.itemsSelector;
        const loadRaw = () => {
            const rawTarget = this.$item?.[R]?.target || this.$item;
            const hasOwnItems = rawTarget && Object.prototype.hasOwnProperty.call(rawTarget, 'items') && Array.isArray(rawTarget.items);
            if (this.$pdp?.cleanStructure && sel === 'items' && this.$item?.type !== '$file'
                && !hasOwnItems && !Array.isArray(this.$item?.[R]?.cache?.items) && !String(this.$item?.short || '').includes('~')) {
                return WORK.fetch(location.origin + (this.$item.short || '/'), 'info', { deep: 1, tree: 'main' })
                    .then(r => {
                        if (r && typeof r === 'object' && !Array.isArray(r)) {
                            const { items: _kids, ...meta } = r;
                            Object.assign(this.$item.DATA ??= {}, meta);
                        }
                        const bound = WORK.__bind(Array.isArray(r?.items) ? r.items : []);
                        this.$item.items = bound;
                        return bound;
                    });
            }
            return Promise.resolve(this.$item?.[sel]);
        };
        return loadRaw().then(async raw => {
            let items = applyTreeFilters(raw, this.$pdp, this.$item);
            if (this.$item?.type === '$server') {
                const isRootBoss = Boolean(WORK?.DEV_MODE || await this.$item.isBoss);
                if (this.$pdp?.tree)
                    this.$pdp.tree._isRootBoss = isRootBoss;
                if (!isRootBoss) {
                    items = items.filter(f => f instanceof CORE.$class);
                }
            }
            if (this.$pdp?.cleanStructure) {
                items = filterMainTreeItems(items, this.$item);
            }
            if (this.$pdp?.cleanStructure && this.$item?.path === '/USERS' && Array.isArray(items) && globalThis.WORK?.uid) {
                try {
                    const isAdm = Boolean(WORK?.DEV_MODE || await globalThis.WORK.isBoss?.catch?.(() => false));
                    if (!isAdm) {
                        const contacts = await globalThis.WORK.fetch('/', 'visible_contacts').catch(() => []);
                        if (Array.isArray(contacts)) {
                            const order = new Map(contacts.map((c, idx) => [c.id, idx]));
                            items = items
                                .filter(u => order.has(u?.id))
                                .sort((a, b) => (order.get(a.id) ?? 9999) - (order.get(b.id) ?? 9999));
                        }
                    }
                }
                catch { /* оставляем исходный список */ }
            }
            // Места и ссылки подразделения скрыты из левого дерева по умолчанию (перенесены в form/staff и form/data).
            try {
                if (this.$pdp?.showPlaces && this.hasSecurity && Array.isArray(items) && this.$item) {
                    const keyObj = rawItem(this.$item);
                    let p = SEC_TREE_PROMISES.get(keyObj);
                    if (!p) {
                        p = this._buildSecNodes(this.$item);
                        SEC_TREE_PROMISES.set(keyObj, p);
                    }
                    this._secTree = p;
                    const extra = await p;
                    if (extra?.length)
                        items = [...extra, ...items];
                }
            }
            catch { /* без ветки настройки */ }
            this.$item?.addEventListener?.('changed', e=>{
                this.async(async ()=>{
                    this._secTree = null;
                    if (this.$item)
                        SEC_TREE_PROMISES.delete(rawItem(this.$item));
                    const createdChildId = typeof e?.detail?.value === 'string' ? e.detail.value : '';
                    if (createdChildId || this.$item?.expanded || this.hideTops > 0 || this.hideRoots > 0)
                        this.$item.expanded = true;
                    if (createdChildId) {
                        let item = (await this.items)?.find(f => f.id === createdChildId);
                        if (item)
                            this.$pdp.tree.focusedItem = item;
                    }
                })
            }, {once: true})
            this.$pdp?.tree?._applySavedStateToItems?.(items);
            return items;
        })
    },
    /**
     * Ветка настройки подразделения: узлы мест ($place) и цепочки ссылок.
     * Один запрос places на узел; результат кэшируется (см. items).
     */
    async _buildSecNodes(item) {
        if (!item || !item.path || item.type === '$server' || !(item instanceof CORE.$class))
            return [];
        let d = null;
        try {
            d = await item.fetch('places');
        }
        catch { return []; }
        if (!d || !d.places?.length)
            return [];
        const out = [];
        for (const p of d.places || [])
            out.push(await this._placeNode(item, p, ''));
        SEC_NODES_MAP.set(rawItem(item), out);
        return out;
    },
    /** Узел рабочего места: сначала цепочка его ссылок (классы), затем вложенные рабочие места. */
    async _placeNode(structItem, p, trail) {
        const t = trail ? trail + '/' + p.id : p.id;
        const kids = [];
        try {
            kids.push(...await bindLinkTree(p.tree || [], (path, node) => {
                const cached = CORE?.$item?.ITEMS?.[path];
                if (cached)
                    return cached;
                if (node?.type && node?.path && typeof WORK?.__bind === 'function') {
                    return WORK.__bind({
                        id: node.path.split('/').pop(),
                        path: node.path,
                        label: node.label,
                        icon: node.icon,
                        type: node.type,
                        objectCount: node.objectCount,
                    }, node.path);
                }
                return WORK.get_item(path);
            }));
        }
        catch { /* без ссылок места */ }
        for (const c of p.roles || [])
            kids.push(await this._placeNode(structItem, c, t));
        const placeStateKey = `${structItem.short || structItem.path || ''}#place:${t}`;
        const stampLinks = (list, prefix) => {
            for (const ln of list || []) {
                if (!ln || typeof ln !== 'object')
                    continue;
                const sk = `${prefix}->${ln.short || ln.path || ln.id || ''}`;
                Object.defineProperty(ln, '_stateKey', { value: sk, configurable: true });
                if (Array.isArray(ln.items) && ln.items.length)
                    stampLinks(ln.items, sk);
            }
            this.$pdp?.tree?._applySavedStateToItems?.(list);
        };
        stampLinks(kids, placeStateKey);
        const node = {
            id: p.id,
            label: p.label || p.id,
            icon: p.icon || 'fontawesome:s-user-tie',
            type: '$place',
            trail: t,
            expanded: false,
            isPlace: true,
            items: kids,
        };
        Object.defineProperty(node, '_stateKey', { value: placeStateKey, configurable: true });
        // владелец — вне перечисляемых: иначе JSON.stringify узла закольцуется
        Object.defineProperty(node, 'owner', { value: structItem });
        const activated = typeof Reactor?.activate === 'function' ? Reactor.activate(node) : node;
        this.$pdp?.tree?._applySavedStateToItems?.([activated]);
        return activated;
    },
    /**
     * Есть ли дети по флагу сервера (hasItems), без запроса @items. undefined — флага нет
     * или он неприменим (ветка настройки достраивает детей на клиенте, фильтры дерева отсекают часть).
     */
    get knownHasItems() {
        return knownHasItems(this.$item, this.$pdp);
    },
    get expanderIcon() {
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
