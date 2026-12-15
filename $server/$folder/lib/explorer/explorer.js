import { openModalForm, isWorkFileItem } from '../modal-form.js';

export default {
    icon: 'odant:structure',
    imports: 'oda//app-layout.js, oda//tabs.js, oda//icon, oda//button, ~/lib//tree.js, ~/lib//node-explorer.js, ~/lib//consultant.js, ~/lib//class-picker.js, ~/lib//user-profile/user-profile.js',
    extends: 'oda-app-layout',
    template: /*html*/`
        <style>
            #bottomBar[hidden],
            #bookmarksBar[hidden] {
                display: none !important;
            }
            #bottomBar oda-button#bottomHomeBtn {
                border-radius: 9px !important;
                min-width: 42px;
                min-height: 42px;
                transition: background-color var(--duration-fast) var(--easing), box-shadow var(--duration-fast) var(--easing);
            }
            #bottomBar oda-button#bottomHomeBtn:not([light]):hover {
                background: color-mix(in oklch, var(--accent-back) 14%, transparent);
            }
            #bottomBar oda-button#bottomHomeBtn[light] {
                box-shadow: 0 2px 6px var(--shadow-color);
            }
        </style>
        <item-tree order="0" slot='left-panel' :clean-structure="cleanStructure" :items-selector :show-size show-status show-users allow-focus :hide-roots :hide-tops :execute="mainTreeExecute" :$item="treeRootItem" style="height: 0"></item-tree>
        <item-consultant order="999" slot='left-panel' id="consultant" label="ИИ" icon="bootstrap:robot" :$item hidden style="height: 0"></item-consultant>
        <div flex vertical slot='main' style="overflow: hidden; position: relative;">
            <call-form ~if="showCall" id="callForm"></call-form>
            <item-hexagon-layout ~show="showHexagon" flex id="hexagon"></item-hexagon-layout>
            <user-profile flex ~if="showUser" id="profile"></user-profile>
            <div id="formsWrap" flex vertical ~show="showForms" style="z-index: 1; min-height: 0;">
                <iframe ~show="focusedPage === $for.item" style="border: none;" flex ~for="pages" :src="$for.item"></iframe>
            </div>
        </div>
        <div id="bottomBar" slot="footer" accent-invert class="pe-no-print" horizontal-center
            :hidden="!hasBottomBar" ~show="hasBottomBar"
            style="z-index: 2; padding: 0 4px; gap: 4px; min-height: 46px; margin-top: 1px; box-sizing: border-box;">
            <oda-button id="bottomHomeBtn" no-flex icon="icons:home" :icon-size="36" title="Главная"
                :light="showHexagon" @tap="goHome($event)"
                style="border-radius: 9px; min-width: 42px; min-height: 42px;"></oda-button>
            <oda-tabs id="bookmarksBar" flex variant="rail" allow-close allow-drag
                :hidden="!hasBookmarks" ~show="hasBookmarks"
                :items="bookmarkTabItems" :focused-index="bookmarkFocusedIndex"
                @tab-select="onBookmarkSelect($event)"
                @tab-close="onBookmarkClose($event)"
                @close-others="onBookmarkCloseOthers($event)"
                @close-right="onBookmarkCloseRight($event)"
                @close-all="closeAllBookmarks($event)"
                @reorder="onBookmarksReorder($event)"
                style="min-width: 0; padding-left: 0;">
            </oda-tabs>
        </div>
    `,
    visibleMode: 'main',
    cleanStructure: true,
    showSize: false,
    pages: [],
    bookmarks: [],
    focusedPage: '',
    get hasBottomBar() {
        if (typeof window !== 'undefined' && window !== window.top)
            return false;
        if (this.mobile)
            return false;
        return (Array.isArray(this.bookmarks) && this.bookmarks.length > 0) || this.visibleMode !== 'main';
    },
    get hasBookmarks() {
        if (typeof window !== 'undefined' && window !== window.top)
            return false;
        return !this.mobile && Array.isArray(this.bookmarks) && this.bookmarks.length > 0 && this.visibleMode === 'main';
    },
    goHome(e) {
        e?.stopPropagation?.();
        this.visibleMode = 'main';
        this.focusedPage = '';
        this._saveBookmarksState();
        history.replaceState(null, '', window.location.pathname + '#');
    },
    get mainTreeExecute() {
        return this._mainTreeExec ??= (item) => {
            if (!item || item.isCategoryGroup || item.DATA?.transitOnly === true)
                return;
            if (item.type !== '$handler' && isWorkFileItem(item)) {
                openModalForm(item);
                return;
            }
            window.execute?.(item, { resetView: true });
        };
    },
    get bookmarkTabItems() {
        return (this.bookmarks || []).map(b => ({
            ...b,
            closable: true,
            dirty: Boolean(b.dirty),
        }));
    },
    get bookmarkFocusedIndex() {
        if (this.visibleMode !== 'main' || !this.focusedPage)
            return -1;
        return (this.bookmarks || []).findIndex(b => b.url === this.focusedPage);
    },
    isActiveBookmark(bm) {
        return Boolean(bm && this.focusedPage === bm.url && this.visibleMode === 'main');
    },
    get showCall(){
        return this.visibleMode === 'call';
    },
    set showCall(n){
        this.visibleMode = n ? 'call' : 'main';
        this._refreshLeftButtons();
        if (!n) {
            // RTCCaller.current_call обнуляется уже после закрытия формы звонка —
            // повторяем пересборку кнопок, чтобы кнопка звонка снова спряталась.
            this.async(() => this._refreshLeftButtons(), 400);
            this.load_page();
        }
    },
    get showHexagon(){
        return this.visibleMode === 'main' && !this.focusedPage;
    },
    get showUser(){
        return this.visibleMode === 'user';
    },
    set showUser(n){
        this.visibleMode = n ? 'user' : 'main';
    },
    get showForms(){
        return !!this.focusedPage && this.visibleMode === 'main';
    },
    async begin_call(){
        this.showCall = true;
        return new Promise((resolve) => {
            this.async(() => {
                resolve(this.$('#callForm'));
            }, 500);
        });
    },

    get hexagon() {
        return this.$('#hexagon');
    },
    user_icon: {
        $def: 'icons:account-circle',
        get() {
            return Promise.resolve(WORK.USER?.icon).then(i => i || 'icons:account-circle');
        }
    },
    /**
     * Кнопки в нижней части левой панели. Кнопка звонка показывается ТОЛЬКО во время
     * звонка/видеоконференции: раньше у неё выставлялся `hidden: true`, но рендер кнопок
     * через ~props логический `hidden` не применяет, поэтому кнопка висела всегда.
     */
    _buildLeftButtons() {
        if (typeof window !== 'undefined' && window !== window.top)
            return [];
        const user = WORK.USER;
        const userIcon = typeof user?.icon === 'string' && user.icon ? user.icon : (this._resolvedUserIcon || 'icons:account-circle');
        const userColor = typeof user?.iconColor === 'string' && user.iconColor ? user.iconColor : 'transparent';
        const buttons = [];
        if (top.RTCCaller?.current_call) {
            buttons.push({
                round: true,
                icon: 'eva:o-phone-call-outline',
                default: '',
                title: 'Вернуться к звонку',
                rainbow: true,
                errorInvert: false,
                style: '',
                click: () => {
                    this.showCall = true;
                },
            });
        }
        if (WORK?.uid) {
            const supPending = Number(this._supportUnread || 0) + Number(this._supportRemotePending || 0);
            buttons.push({
                round: true,
                icon: 'icons:help',
                default: '',
                title: supPending > 0
                    ? `Служба поддержки (${supPending} уведомл.)`
                    : 'Поддержка — персональный чат и обращения',
                rainbow: Boolean(this._supportRemotePending > 0 || this._supportUnread > 0),
                errorInvert: false,
                style: '',
                click: async () => {
                    const userNode = WORK.USER || await WORK.get_$user?.(WORK.uid).catch(() => null);
                    if (userNode) {
                        this._autoOpenedLogin = false;
                        this.visibleMode = 'main';
                        window.execute?.(userNode, { view: 'support' });
                    }
                },
            });
        }
        const isConnected = Boolean(WORK?.uid && (WORK.connected || WORK._ws?.socket?.readyState === 1));
        const wsRejectNote = WORK?._wsRejectReason ? `: ${WORK._wsRejectReason}` : '';
        buttons.push({
            round: true,
            icon: userIcon,
            default: 'icons:account-circle',
            subIcon: WORK?.uid ? (isConnected ? 'unicon:check-circle' : 'icons:error-outline') : '',
            subIconColor: WORK?.uid ? (isConnected ? 'lime' : '#f59e0b') : '',
            title: (user?.label || 'Профиль') + (WORK?.uid ? (isConnected ? ' (подключён к серверу)' : ` (нет подключения к серверу${wsRejectNote})`) : ''),
            rainbow: false,
            style: `color: white; fill: white; background:${userColor}`,
            click: async () => {
                if (WORK?.uid) {
                    const userNode = WORK.USER || await WORK.get_$user?.(WORK.uid).catch(() => null);
                    if (userNode) {
                        this._autoOpenedLogin = false;
                        this.visibleMode = 'main';
                        window.execute?.(userNode, { view: 'system/profile' });
                        return;
                    }
                }
                this.showUser = true;
            },
            errorInvert: !WORK.uid,
        });
        return buttons;
    },
    _leftButtonsSig(list) {
        return (list || []).map(b => `${b.icon || ''}|${b.subIcon || ''}|${b.subIconColor || ''}|${b.title || ''}|${Boolean(b.rainbow)}|${Boolean(b.errorInvert)}|${b.style || ''}`).join(';;');
    },
    /** Пересобрать кнопки (только при реальном изменении состава/иконки или пустом списке, чтобы левая панель не мигала и не пропадала). */
    _refreshLeftButtons(force = false) {
        const next = this._buildLeftButtons();
        const sig = this._leftButtonsSig(next);
        const emptyNow = !Array.isArray(this.left_buttons) || this.left_buttons.length === 0;
        if (force || emptyNow || sig !== this._lastLeftButtonsSig) {
            this._lastLeftButtonsSig = sig;
            this.left_buttons = next;
        }
        const icon = WORK.USER?.icon;
        if (icon && typeof icon.then === 'function') {
            Promise.resolve(icon).then(res => {
                const str = typeof res === 'string' && res ? res : '';
                if (!str || str === this._resolvedUserIcon)
                    return;
                this._resolvedUserIcon = str;
                this._refreshLeftButtons();
            }).catch(() => { /* ignore */ });
        }
        return this.left_buttons;
    },
    _supportUnread: 0,
    _supportRemotePending: 0,
    async _refreshSupportBadge() {
        if (!WORK?.uid || typeof WORK?.fetch !== 'function') return;
        try {
            const res = await WORK.fetch('/', 'support_list', { sync: 'background' });
            const nextUnread = Number(res?.unreadTotal || 0);
            const nextRemote = Number(res?.remoteRequests || 0);
            if (nextUnread !== this._supportUnread || nextRemote !== this._supportRemotePending) {
                this._supportUnread = nextUnread;
                this._supportRemotePending = nextRemote;
                this._refreshLeftButtons();
            }
        }
        catch { /* ignore */ }
    },
    _onFocusedIndexChanged(e) {
        this.visibleMode = 'main';
        const drawer = this.left_drawer;
        const activeCtrl = drawer?.controls?.[drawer.focusedIndex];
        if (activeCtrl && typeof activeCtrl.onShow === 'function')
            activeCtrl.onShow();
    },
    /**
     * Открыть панель ИИ «Консультант» вместо дерева в левой панели
     * и (если передан контекст открытой формы) автоматически задать вопрос.
     */
    async openConsultant(ctx) {
        this.visibleMode = 'main';
        const drawer = this.left_drawer;
        const consultant = this.$('#consultant') || this.$('item-consultant');
        if (drawer) {
            const controls = drawer.controls || [];
            const idx = controls.findIndex(c => c === consultant || c?.localName === 'item-consultant' || c?.id === 'consultant');
            if (idx >= 0) {
                drawer.closed = false;
                const tabs = drawer.$?.('app-tabs');
                if (tabs)
                    tabs.focusedIndex = idx;
                drawer.focusedIndex = idx;
                drawer._persistActiveTab?.(idx);
                drawer.updateControls?.();
            }
        }
        if (consultant) {
            consultant.onShow?.();
            if (ctx)
                await consultant.askAboutContext(ctx);
        }
        return consultant;
    },
    async _onClose(e) {
        let $item = e.detail.value;
        let iframe = this.$$('iframe').find(f => f.src === $item.open_url);
        let result = await iframe?.contentWindow.close();
    },
    get icon() {
        return this.$handler?.icon;
    },
    hideRoots: 2,
    hideTops: 0,
    itemsSelector: 'items',
    _treeScopeUser: null,
    get treeRootItem() {
        return this._treeScopeUser || this.$item;
    },
    async _syncExplorerTreeScope() {
        if (!this.$item)
            return;
        if (WORK.DEV_MODE || !WORK.uid) {
            this._treeScopeUser = null;
            this.hideRoots = 2;
            this.hideTops = 0;
            return;
        }
        if (this.$item.type === '$server') {
            try {
                const isAdm = await this.$item.isBoss;
                this._treeScopeUser = null;
                this.hideRoots = 2;
                this.hideTops = isAdm ? 0 : 1;
            }
            catch { /* ignore */ }
        }
    },

    _bookmarksStorageKey() {
        const root = this.$item?.short || this.$item?.path || '/';
        return 'work.explorer.bookmarks:' + root;
    },
    _resolveDataRootPath(rawPath, $item = null) {
        const fn = globalThis.__workClassPicker?.resolveDataRootPath || globalThis.WORK?.resolveDataRootPath;
        if (typeof fn === 'function')
            return fn(rawPath, $item);
        if (!rawPath || typeof rawPath !== 'string')
            return '';
        if ($item && ($item.type === '$file' || $item.type === '$handler' || (globalThis.CORE?.$file && $item instanceof globalThis.CORE.$file)))
            return '';
        const clean = rawPath.replace(/\/~\/handlers\/.*$/, '').replace(/\/+$/, '');
        const m = /^(.*?\/(?:PLUGINS|MODULES)\/[^/]+\/[^/]+)(?:\/(.+))?$/.exec(clean);
        if (m)
            return m[1];
        const m2 = /^(.*?\/(?:OPERATIONS|CATALOGS|REGISTER|STRUCTS))(?:\/(.+))?$/.exec(clean);
        if (m2)
            return m2[1];
        return '';
    },
    _extractShortFromUrl(pageUrl = '') {
        if (!pageUrl)
            return '';
        try {
            let s = decodeURI(String(pageUrl));
            if (s.startsWith(window.location.origin))
                s = s.slice(window.location.origin.length);
            s = s.replace(/\/index\.html$/, '');
            s = s.replace(/\/~\/handlers\/pages\/[^/]+\/?$/, '');
            return s || '/';
        }
        catch {
            return '';
        }
    },
    _extractHashFromUrl(pageUrl = '') {
        if (!pageUrl)
            return '';
        try {
            let s = decodeURI(String(pageUrl));
            if (s.startsWith(window.location.origin))
                s = s.slice(window.location.origin.length);
            s = s.replace(/\/index\.html$/, '');
            return '#' + s;
        }
        catch {
            return '';
        }
    },
    _defaultLabelForShort(short = '') {
        const clean = String(short || '').replace(/\/+$/, '');
        const last = clean.split('/').filter(Boolean).pop() || 'Форма';
        const dated = CORE?.$file?.formatDatedFileLabel?.(last);
        if (dated)
            return dated;
        if (last === 'REGISTER')
            return 'Бухгалтерский журнал';
        if (last === 'OPERATIONS')
            return 'Операции';
        if (last === 'CATALOGS')
            return 'Справочники';
        return last;
    },
    _defaultIconForItem($item, short = '') {
        if ($item?.DATA?.icon)
            return $item.DATA.icon;
        if ($item?.icon && typeof $item.icon === 'string')
            return $item.icon;
        const last = String(short || '').split('/').filter(Boolean).pop() || '';
        if (last === 'REGISTER')
            return 'odant:grid';
        if (/^\d+(?:\.\d+)?$/.test(last))
            return 'odant:calendar';
        if (/\.[a-z0-9]+$/i.test(last)) {
            const ext = last.split('.').pop().toLowerCase();
            return 'files-color:s-' + ext;
        }
        return 'icons:dashboard';
    },
    _saveBookmarksState() {
        if (typeof localStorage === 'undefined')
            return;
        try {
            const data = {
                activeUrl: this.focusedPage || '',
                items: (this.bookmarks || []).map(b => ({
                    url: b.url,
                    hash: b.hash,
                    short: b.short,
                    stateKey: b.stateKey || '',
                    label: b.label,
                    title: b.title,
                    icon: b.icon,
                })),
            };
            localStorage.setItem(this._bookmarksStorageKey(), JSON.stringify(data));
        }
        catch { /* ignore */ }
    },
    _restoreBookmarksState() {
        if (typeof localStorage === 'undefined')
            return null;
        try {
            const raw = localStorage.getItem(this._bookmarksStorageKey());
            if (!raw)
                return null;
            const parsed = JSON.parse(raw);
            if (!Array.isArray(parsed?.items) || !parsed.items.length)
                return null;
            const validItems = parsed.items.filter(b => b && typeof b.url === 'string' && b.url.startsWith(window.location.origin));
            if (!validItems.length)
                return null;
            for (const b of validItems) {
                if (!b.short)
                    b.short = this._extractShortFromUrl(b.url);
                if (!b.hash)
                    b.hash = this._extractHashFromUrl(b.url);
                if (!b.label)
                    b.label = this._defaultLabelForShort(b.short);
                if (!b.icon)
                    b.icon = this._defaultIconForItem(null, b.short);
                if (!b.title)
                    b.title = `${b.label} (${b.short})`;
            }
            this.bookmarks = validItems;
            const activeUrl = parsed.activeUrl || validItems.at(-1)?.url || '';
            setTimeout(() => {
                this._verifyBookmarksAlive();
            }, 600);
            return {
                activeUrl,
                items: validItems,
            };
        }
        catch {
            return null;
        }
    },
    async _verifyBookmarksAlive() {
        if (!WORK?.uid && !WORK?.DEV_MODE)
            return;
        const list = Array.isArray(this.bookmarks) ? [...this.bookmarks] : [];
        if (!list.length)
            return;
        const deadUrls = new Set();
        await Promise.all(list.map(async (entry) => {
            const short = entry?.short;
            if (!short || short === '/')
                return;
            try {
                const url = location.origin + (short.startsWith('/') ? short : '/' + short);
                await WORK.fetch(url, 'info', {});
                await this._hydrateBookmarkMeta(entry, { cachedOnly: true });
            }
            catch (err) {
                const msg = String(err?.message || err || '');
                const code = String(err?.code || '').toUpperCase();
                const isAccessOrSession = code === 'ACCESS_DENIED' || code === 'SESSION_RESET'
                    || /доступ запрещ|нет доступа|access denied|forbidden/i.test(msg);
                const isExplicitNotFound = !isAccessOrSession && (
                    code === 'NOT_FOUND'
                    || err?.status === 404
                    || /item[s]?\s+"[^"]*"\s+not found|\benoent\b|не найден|удален|удалён|\b404\b/i.test(msg)
                );
                if (isExplicitNotFound && entry?.url)
                    deadUrls.add(entry.url);
            }
        }));
        if (!deadUrls.size)
            return;
        for (const u of deadUrls)
            this.pages.remove(u);
        const nextList = (this.bookmarks || []).filter(b => b && !deadUrls.has(b.url));
        this.bookmarks = nextList;
        this._saveBookmarksState();
        if (deadUrls.has(this.focusedPage)) {
            const next = nextList.at(-1);
            if (next)
                this.activateBookmark(next);
            else {
                this.focusedPage = '';
                this.render?.();
            }
        }
    },
    async _hydrateBookmarkMeta(entry, { cachedOnly = false } = {}) {
        if (!entry?.short)
            return;
        try {
            const cached = CORE?.$item?.ITEMS?.[entry.short];
            if (!cached && cachedOnly)
                return;
            const item = cached || await WORK.get_item(entry.short);
            if (!item)
                return;
            const code = entry.short.split('/').filter(Boolean).pop() || '';
            const dated = (item instanceof CORE.$file || CORE?.$file?.parseDatedFileName?.(code))
                ? CORE?.$file?.formatDatedFileLabel?.(item?.id || code, item?.DATA?.label)
                : '';
            const rawLabel = dated || item.DATA?.label || item.label || item.id || entry.label;
            const isAcc = item.type === '$account' || /^\d+(?:\.\d+)?$/.test(code);
            let label = String(rawLabel || entry.label);
            if (code === 'REGISTER' && (label === 'REGISTER' || label === 'План счетов и журнал'))
                label = 'Бухгалтерский журнал';
            else if (isAcc && code && !label.startsWith(code + ' ') && label !== code)
                label = `${code} ${label}`;
            const icon = this._defaultIconForItem(item, entry.short);
            if (entry.label !== label || entry.icon !== icon) {
                entry.label = label;
                entry.title = `${label} (${entry.short})`;
                entry.icon = icon;
                this.bookmarks = [...(this.bookmarks || [])];
                this._saveBookmarksState();
            }
        }
        catch { /* ignore */ }
    },
    _upsertBookmarkForUrl(pageUrl, $item = null) {
        if (!pageUrl)
            return null;
        const short = $item?.short || $item?.path || this._extractShortFromUrl(pageUrl);
        const hash = this._extractHashFromUrl(pageUrl);
        const list = Array.isArray(this.bookmarks) ? [...this.bookmarks] : [];
        const itemStateKey = ($item && ('_stateKey' in Object($item)) && $item._stateKey) ? String($item._stateKey) : '';
        let bm = list.find(b => b.url === pageUrl);
        if (!bm) {
            const lastSeg = String(short || '').split('/').filter(Boolean).pop() || '';
            const dated = CORE?.$file?.formatDatedFileLabel?.($item?.id || lastSeg, $item?.DATA?.label);
            const label = dated || $item?.DATA?.label || $item?.label || this._defaultLabelForShort(short);
            bm = {
                url: pageUrl,
                hash,
                short,
                stateKey: itemStateKey,
                label,
                title: `${label} (${short})`,
                icon: this._defaultIconForItem($item, short),
            };
            list.push(bm);
            this.bookmarks = list;
            setTimeout(() => this._hydrateBookmarkMeta(bm, { cachedOnly: true }), 800);
        }
        else if ($item) {
            const label = $item?.DATA?.label || $item?.label || bm.label;
            const icon = this._defaultIconForItem($item, short);
            if (itemStateKey)
                bm.stateKey = itemStateKey;
            if (bm.label !== label || bm.icon !== icon) {
                bm.label = label;
                bm.icon = icon;
                this.bookmarks = [...list];
            }
        }
        this._saveBookmarksState();
        return bm;
    },
    /**
     * Раскрыть дерево и сфокусироваться на корневом элементе открытой формы.
     */
    async syncTreeToPath(targetPath) {
        if (!targetPath)
            return;
        let clean = String(targetPath).replace(/\/~\/handlers\/.*$/, '').replace(/\/+$/, '') || '/';
        if (clean.includes('#place:') && clean.includes('->')) {
            const placePrefix = clean.slice(0, clean.indexOf('->') + 2);
            const linkTarget = clean.slice(clean.lastIndexOf('->') + 2);
            const rootTarget = this._resolveDataRootPath(linkTarget);
            if (rootTarget)
                clean = placePrefix + rootTarget;
        }
        else if (!clean.includes('#place:')) {
            const rootTarget = this._resolveDataRootPath(clean);
            if (rootTarget)
                clean = rootTarget;
        }
        const trees = (this.$$('item-tree') || []).filter(t => !t.hidden);
        let matchedTree = null;
        for (const t of trees) {
            const rootShort = String(t.$item?.short || t.$item?.path || '/').replace(/\/+$/, '') || '/';
            if (rootShort !== '/' && (clean === rootShort || clean.startsWith(rootShort + '/'))) {
                matchedTree = t;
                break;
            }
        }
        if (!matchedTree)
            matchedTree = trees.find(t => (t.$item?.short || t.$item?.path || '/') === '/') || trees[0];
        if (matchedTree && typeof matchedTree.revealPath === 'function') {
            await matchedTree.revealPath(clean);
        }
    },
    onBookmarkSelect(e) {
        const idx = e?.detail?.index;
        const bm = Number.isInteger(idx) ? this.bookmarks?.[idx] : e?.detail?.item;
        if (bm)
            this.activateBookmark(bm);
    },
    onBookmarkClose(e) {
        e?.preventDefault?.();
        const idx = e?.detail?.index;
        const bm = Number.isInteger(idx) ? this.bookmarks?.[idx] : e?.detail?.item;
        if (bm)
            this.closeBookmark(bm, e);
    },
    onBookmarkCloseOthers(e) {
        e?.preventDefault?.();
        const keepUrl = e?.detail?.item?.url || this.bookmarks?.[e?.detail?.index]?.url;
        if (!keepUrl)
            return;
        const keepBm = (this.bookmarks || []).find(b => b.url === keepUrl);
        if (!keepBm)
            return;
        for (const b of this.bookmarks || []) {
            if (b.url !== keepUrl)
                this.pages.remove(b.url);
        }
        this.bookmarks = [keepBm];
        if (this.focusedPage !== keepUrl)
            this.activateBookmark(keepBm);
        else
            this._saveBookmarksState();
    },
    onBookmarkCloseRight(e) {
        e?.preventDefault?.();
        const idx = e?.detail?.index;
        if (!Number.isInteger(idx) || idx < 0)
            return;
        const list = [...(this.bookmarks || [])];
        const removed = list.splice(idx + 1);
        for (const b of removed)
            this.pages.remove(b.url);
        this.bookmarks = list;
        if (removed.some(b => b.url === this.focusedPage)) {
            const next = list.at(-1);
            if (next)
                this.activateBookmark(next);
        }
        else {
            this._saveBookmarksState();
        }
    },
    onBookmarksReorder(e) {
        const nextItems = e?.detail?.items;
        if (!Array.isArray(nextItems))
            return;
        const byUrl = new Map((this.bookmarks || []).map(b => [b.url, b]));
        const reordered = nextItems.map(it => byUrl.get(it?.url)).filter(Boolean);
        if (reordered.length === (this.bookmarks || []).length) {
            this.bookmarks = reordered;
            this._saveBookmarksState();
        }
    },
    _normPageUrlKey(url) {
        try {
            return decodeURI(String(url || '').split('#')[0]).replace(/\/+$/, '');
        }
        catch {
            return String(url || '').split('#')[0].replace(/\/+$/, '');
        }
    },
    _reloadErrorIframes(onlyUrl = '') {
        const errSet = this._errorPages;
        if (!errSet || !errSet.size)
            return;
        const onlyKey = onlyUrl ? this._normPageUrlKey(onlyUrl) : '';
        for (const f of this.$$?.('iframe') || []) {
            const fKey = this._normPageUrlKey(f.src || f.getAttribute?.('src'));
            if (!fKey || !errSet.has(fKey))
                continue;
            if (onlyKey && fKey !== onlyKey)
                continue;
            errSet.delete(fKey);
            try { f.contentWindow?.location?.reload?.(); }
            catch { f.src = f.src; }
        }
    },
    activateBookmark(bm) {
        if (!bm?.url)
            return;
        this.visibleMode = 'main';
        const hash = bm.hash || this._extractHashFromUrl(bm.url);
        if (hash && decodeURI(window.location.hash) !== decodeURI(hash)) {
            history.replaceState(null, '', window.location.pathname + hash);
        }
        this.load_page(bm.url);
        this.async(() => this._reloadErrorIframes(bm.url), 0);
    },
    onBookmarkAuxClick(bm, e) {
        if (e?.button === 1) {
            e.preventDefault();
            this.closeBookmark(bm, e);
        }
    },
    closeBookmark(bm, e) {
        e?.stopPropagation?.();
        if (!bm?.url)
            return;
        const url = bm.url;
        this.pages.remove(url);
        const list = (this.bookmarks || []).filter(b => b.url !== url);
        this.bookmarks = list;
        if (this.focusedPage === url) {
            const next = list.at(-1);
            if (next) {
                this.activateBookmark(next);
            }
            else {
                this.focusedPage = '';
                this._saveBookmarksState();
                history.replaceState(null, '', window.location.pathname);
            }
        }
        else {
            this._saveBookmarksState();
        }
    },
    closeAllBookmarks(e) {
        e?.preventDefault?.();
        e?.stopPropagation?.();
        this.pages.splice(0, this.pages.length);
        this.bookmarks = [];
        this.focusedPage = '';
        this._saveBookmarksState();
        history.replaceState(null, '', window.location.pathname);
    },
    _handleNodeDeleted(detail) {
        const delPath = String(detail?.path || '').replace(/\/+$/, '');
        if (!delPath)
            return;
        const matchesDeleted = (bm) => {
            const s = String(bm?.short || '').replace(/\/+$/, '');
            if (s && (s === delPath || s.startsWith(delPath + '/')))
                return true;
            try {
                const decoded = decodeURI(String(bm?.url || ''));
                return decoded.includes(delPath + '/') || decoded.endsWith(delPath);
            }
            catch {
                return false;
            }
        };
        const currentList = this.bookmarks || [];
        const removed = currentList.filter(matchesDeleted);
        if (removed.length) {
            const focusedWasRemoved = removed.some(b => b.url === this.focusedPage);
            for (const b of removed)
                this.pages.remove(b.url);
            const nextList = currentList.filter(b => !matchesDeleted(b));
            this.bookmarks = nextList;
            if (focusedWasRemoved) {
                const next = nextList.at(-1);
                if (next)
                    this.activateBookmark(next);
                else {
                    this.focusedPage = '';
                    this._saveBookmarksState();
                    history.replaceState(null, '', window.location.pathname);
                    if (typeof window.execute === 'function' && this.$item)
                        window.execute(this.$item);
                }
            }
            else {
                this._saveBookmarksState();
            }
            ODA.showMessage?.('Узел удалён');
        }
        for (const t of this.$$?.('item-tree') || []) {
            t?.$item?.reset?.();
            t?.render?.();
        }
    },

    load_page(explicitUrl = '') {
        let url = explicitUrl;
        if (!url) {
            let hash = decodeURI(window.location.hash);
            if (hash && hash !== '#') {
                url = hash.replace('#', window.location.origin) + '/index.html';
                url = encodeURI(url);
            }
        }
        if (url) {
            this.pages.add(url);
            this.visibleMode = 'main';
            this.focusedPage = url;
            if (this.mobile && this.left_drawer && !this.left_drawer.closed)
                this.left_drawer.closed = true;
            const bm = this._upsertBookmarkForUrl(url);
            if (bm?.stateKey || bm?.short)
                this.syncTreeToPath(bm.stateKey || bm.short);
            this.async(() => {
                for (const sel of ['#formsWrap', '#bookmarksBar']) {
                    const node = this.$?.(sel);
                    if (node) {
                        if (node[R]?.states)
                            node[R].states.sleep = false;
                        node.render?.(true);
                    }
                }
                for (const f of this.$$?.('iframe') || []) {
                    if (f[R]?.states)
                        f[R].states.sleep = false;
                    f.render?.(true);
                }
            }, 10);
        }
        else {
            this.focusedPage = '';
            this._saveBookmarksState();
        }
        if(this.mobile && this.left_drawer)
            this.left_drawer.closed = true;
    },
    async _handleInviteQuery() {
        try {
            const url = new URL(window.location.href);
            const tok = url.searchParams.get('invite') || '';
            if (!tok)
                return;
            sessionStorage.setItem('work.pendingInviteToken', tok);
            const info = await WORK.fetch('/', 'invite_info', {}, { token: tok });
            if (!info?.valid)
                return;
            if (WORK.uid) {
                const res = await WORK.fetch('/', 'invite_accept', {}, { token: tok });
                sessionStorage.removeItem('work.pendingInviteToken');
                url.searchParams.delete('invite');
                history.replaceState(null, '', url.pathname + url.search + url.hash);
                if (res?.consumed) {
                    await this._syncExplorerTreeScope();
                    this.$('item-tree')?.refreshTree?.();
                    const p = await WORK.get_item(res.pointPath).catch(() => null);
                    if (p)
                        window.execute?.(p);
                }
            }
            else {
                this._autoOpenedLogin = true;
                this.showUser = true;
            }
        }
        catch { /* ignore */ }
    },
    attached() {
        this._lastAuthUid = WORK.uid || '';
        this.async(async ()=>{
            await this._handleInviteQuery();
            if(!WORK.uid && !WORK.DEV_MODE){
                this._autoOpenedLogin = true;
                this.visibleMode = 'user';
                if(this.left_drawer)
                    this.left_drawer.closed = true;
            }
            await this._syncExplorerTreeScope();
        })
        window.explorer = this;
        if (this.$item?.listen && !this._onRootChanged) {
            this._onRootChanged = () => this.debounce?.('explorer-scope', () => {
                this._syncExplorerTreeScope();
                this.invalidate?.('available');
            }, 250);
            this.$item.listen('changed', this._onRootChanged);
        }
        if (!this._onWindowMessage && typeof window !== 'undefined') {
            this._errorPages ??= new Set();
            this._onWindowMessage = (ev) => {
                if (ev.origin !== window.location.origin)
                    return;
                const d = ev.data;
                if (d?.type === 'work:page-error' && d.url) {
                    const k = this._normPageUrlKey(d.url);
                    if (k)
                        this._errorPages.add(k);
                    return;
                }
                if (d?.type === 'work:page-loaded' && d.url) {
                    const k = this._normPageUrlKey(d.url);
                    if (k)
                        this._errorPages.delete(k);
                    return;
                }
                if (d?.type !== 'work:form-dirty' || !d.url)
                    return;
                const norm = (u) => { try { return decodeURI(String(u)); } catch { return String(u); } };
                const targetUrl = norm(d.url);
                const list = this.bookmarks || [];
                const bm = list.find(b => b.url === d.url || norm(b.url) === targetUrl);
                if (bm && Boolean(bm.dirty) !== Boolean(d.dirty)) {
                    bm.dirty = Boolean(d.dirty);
                    this.bookmarks = [...list];
                }
            };
            window.addEventListener('message', this._onWindowMessage);
        }
        if (!this._onWsSessionRecover && typeof WORK !== 'undefined') {
            WORK.wsEvents ??= new EventTarget();
            this._onWsSessionRecover = (ev) => {
                if (ev?.type === 'ws:connect' && ev?.detail?.sessionDesynced)
                    return;
                if (this._errorPages?.size)
                    this._reloadErrorIframes();
            };
            WORK.wsEvents.addEventListener('ws:session-restored', this._onWsSessionRecover);
            WORK.wsEvents.addEventListener('ws:connect', this._onWsSessionRecover);
        }
        this._refreshLeftButtons();
        this._initTopLicenseBanner();
        this._refreshSupportBadge();
        if (!this._supportBadgeTimer && typeof window !== 'undefined') {
            this._supportBadgeTimer = setInterval(() => this._refreshSupportBadge(), 60_000);
        }
        if (!this._onExplorerAuth && WORK.authEvents) {
            this._onExplorerAuth = () => {
                const prevUid = this._lastAuthUid || '';
                const curUid = WORK.uid || '';
                const uidTransitioned = prevUid !== curUid;
                this._lastAuthUid = curUid;
                this._resolvedUserIcon = '';
                this.user_icon = undefined;
                if (!WORK.uid && !WORK.DEV_MODE) {
                    this.focusedPage = '';
                    this.pages = [];
                    this.bookmarks = [];
                    this._autoOpenedLogin = true;
                    this.visibleMode = 'user';
                    if (this.left_drawer)
                        this.left_drawer.closed = true;
                }
                else if (WORK.uid && (this._autoOpenedLogin || uidTransitioned) && this.visibleMode === 'user') {
                    this._autoOpenedLogin = false;
                    this.visibleMode = 'main';
                    if (this.left_drawer && !this.mobile)
                        this.left_drawer.closed = false;
                }
                if (uidTransitioned && (WORK.uid || WORK.DEV_MODE)) {
                    if (this.$item) {
                        if (this.$item[R]?.cache)
                            this.$item[R].cache = {};
                        delete this.$item.items;
                        this.$item.reset?.();
                        this.$item.invalidate?.('items', 'isBoss', 'DATA');
                    }
                    for (const t of this.$$?.('item-tree') || [])
                        t.refreshTree?.();
                }
                this._refreshLeftButtons(true);
                this._initTopLicenseBanner();
                this._refreshSupportBadge();
                this._syncExplorerTreeScope();
                this.invalidate?.('available');
                this.$('#consultant')?._refreshUserScope?.();
                if (WORK.uid || WORK.DEV_MODE) {
                    if (uidTransitioned && this.pages?.length) {
                        for (const f of this.$$?.('iframe') || []) {
                            try { f.contentWindow?.location?.reload?.(); }
                            catch { f.src = f.src; }
                        }
                        this._errorPages?.clear?.();
                    }
                    else if (this._errorPages?.size) {
                        this._reloadErrorIframes();
                    }
                    if (!this.bookmarks?.length && !this.focusedPage)
                        this._restoreInitialRoute?.();
                    else
                        this._verifyBookmarksAlive();
                }
                this.render?.();
            };
            WORK.authEvents.addEventListener('auth', this._onExplorerAuth);
        }
        if (!this._onNodeDeleted && WORK.chatEvents) {
            this._onNodeDeleted = (ev) => this._handleNodeDeleted(ev?.detail);
            WORK.chatEvents.addEventListener('node.deleted', this._onNodeDeleted);
        }
        if (!this._onSupportWsUpdate && WORK.chatEvents) {
            this._onSupportWsUpdate = (ev) => {
                if (ev?.type === 'support:update') {
                    this._refreshSupportBadge();
                }
            };
            WORK.chatEvents.addEventListener('support:update', this._onSupportWsUpdate);
        }
        window.execute = async ($item, nav) => {
            if (!$item)
                return;
            if ($item.DATA?.transitOnly === true)
                return;
            if ($item.type !== '$handler' && isWorkFileItem($item)) {
                await openModalForm($item, { view: nav?.view || '' });
                return;
            }
            if ($item.type === '$handler') {
                const rawHPath = String($item.path || $item.short || '');
                const mForm = rawHPath.match(/^(.*?)\/(?:~|\$[^/]+(?:\/\$[^/]+)*)\/handlers\/pages\/form(?:\/(.+?))?(?:\/\$handler)?$/);
                const rawSelf = $item[R]?.target || $item;
                const ctx = (Object.prototype.hasOwnProperty.call(rawSelf, '$context') || Object.prototype.hasOwnProperty.call($item, '$context'))
                    ? await $item.$context
                    : null;
                if (ctx && ctx.type !== '$handler') {
                    const formView = mForm?.[2]
                        ? mForm[2].split('/').filter(s => s && s[0] !== '$').join('/')
                        : '';
                    const viewId = formView || ($item.id && $item.id !== 'form' ? $item.id : '');
                    $item = ctx;
                    if (viewId)
                        nav = { ...(nav && typeof nav === 'object' ? nav : {}), view: viewId };
                }
            }
            const short = $item?.short ?? $item?.path ?? '';
            const dataRoot = ($item?.type !== '$handler') ? this._resolveDataRootPath(short, $item) : '';
            const openShort = dataRoot || short;
            const navKey = openShort || '/';
            const effectiveNav = dataRoot
                ? { ...(nav && typeof nav === 'object' ? nav : {}), targetClassPath: nav?.targetClassPath || short }
                : nav;
            if (effectiveNav && typeof effectiveNav === 'object') {
                try {
                    sessionStorage.setItem('work.form.nav:' + navKey, JSON.stringify(effectiveNav));
                    this._navChannel ??= (typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('work-form-nav') : null);
                    this._navChannel?.postMessage({ short: navKey, nav: effectiveNav });
                }
                catch { /* ignore */ }
            }
            let hash = '#' + openShort;
            if ($item.type !== '$handler')
                hash += '/~/handlers/pages/' + ($item.page || 'form');
            const isTop = typeof window === 'undefined' || window === window.top;
            if (isTop)
                history.replaceState(null, '', window.location.pathname + hash);
            const fullUrl = encodeURI(window.location.origin + openShort + ($item.type !== '$handler' ? '/~/handlers/pages/' + ($item.page || 'form') : '') + '/index.html');
            const bm = isTop ? this._upsertBookmarkForUrl(fullUrl, openShort === short ? $item : null) : null;
            if (openShort !== short && bm) {
                const itemStateKey = ($item && ('_stateKey' in Object($item)) && $item._stateKey) ? String($item._stateKey) : '';
                if (itemStateKey && itemStateKey.includes('#place:') && itemStateKey.includes('->')) {
                    const placePrefix = itemStateKey.slice(0, itemStateKey.indexOf('->') + 2);
                    bm.stateKey = placePrefix + openShort;
                }
                else {
                    bm.stateKey = openShort;
                }
                this._hydrateBookmarkMeta(bm, { cachedOnly: false });
            }
            this.load_page(fullUrl);
            if (effectiveNav && typeof effectiveNav === 'object') {
                const existingFrame = (this.$$?.('iframe') || []).find(f => {
                    if (f.src === fullUrl)
                        return true;
                    try { return decodeURI(f.src) === decodeURI(fullUrl); } catch { return false; }
                });
                const wf = existingFrame?.contentDocument?.querySelector?.('pages-form')?.$?.('work-form')
                    || existingFrame?.contentDocument?.querySelector?.('work-form');
                if (wf && wf._rootItem && typeof wf.applyNav === 'function') {
                    try { sessionStorage.removeItem('work.form.nav:' + navKey); } catch { /* ignore */ }
                    await wf.applyNav(effectiveNav);
                }
            }
        }
        if (!this._onHashChange) {
            this._onHashChange = () => this.load_page();
            window.addEventListener('hashchange', this._onHashChange);
        }
        if (!this._swMsgHooked && typeof navigator !== 'undefined' && navigator.serviceWorker?.addEventListener) {
            this._swMsgHooked = true;
            navigator.serviceWorker.addEventListener('message', async (ev) => {
                const msg = ev?.data;
                if (!msg || msg.type !== 'work:open-task' || !msg.path)
                    return;
                try {
                    const clean = decodeURI(String(msg.path)).replace(/^https?:\/\/[^/]+/i, '').replace(/\/~\/handlers\/.*$/, '').replace(/\/index\.html$/, '');
                    if (!clean)
                        return;
                    const item = await WORK.get_item(clean);
                    if (item && typeof window.execute === 'function')
                        await window.execute(item);
                }
                catch (err) {
                    console.warn('[explorer] work:open-task:', err);
                }
            });
        }
        window.close = (win) => {
            const iframe = this.$$('iframe').find(f => f.contentWindow === win);
            if (iframe) {
                const url = this.pages.find(u => u === iframe.src);
                if (url) {
                    const bm = (this.bookmarks || []).find(b => b.url === url);
                    if (bm) {
                        this.closeBookmark(bm);
                        return;
                    }
                    this.pages.remove(url);
                    let nextHash = window.location.origin + window.location.pathname + '#';
                    if (this.pages.length) {
                        nextHash += this.pages.last.replace(window.location.origin, '').replace('/index.html', '');
                    }
                    window.open(nextHash, '_self');
                }
            }
        }
        const isTop = typeof window === 'undefined' || window === window.top;
        if (!isTop) {
            this.load_page();
            return;
        }
        if (WORK.uid || WORK.DEV_MODE) {
            this._restoreInitialRoute();
        }
    },
    _restoreInitialRoute() {
        if (!WORK.uid && !WORK.DEV_MODE)
            return;
        const restored = this._restoreBookmarksState();
        const hasInitialHash = Boolean(window.location.hash && window.location.hash !== '#');
        if (!hasInitialHash && restored?.activeUrl) {
            const activeBm = restored.items.find(b => b.url === restored.activeUrl) || restored.items.at(-1);
            if (activeBm) {
                const hash = activeBm.hash || this._extractHashFromUrl(activeBm.url);
                if (hash)
                    history.replaceState(null, '', window.location.pathname + hash);
                this.load_page(activeBm.url);
                return;
            }
        }
        this.load_page();
    },
    async _initTopLicenseBanner() {
        if (window.top !== window)
            return;
        try {
            await customElements.whenDefined('dev-mode-panel');
            const devPanel = document.getElementById('devModePanel');
            await devPanel?.refreshLicenseStatus?.();
        }
        catch { /* ignore */ }
    },
    detached() {
        if (this.$item?.unlisten && this._onRootChanged)
            this.$item.unlisten('changed', this._onRootChanged);
        if (this._onExplorerAuth && WORK.authEvents) {
            WORK.authEvents.removeEventListener('auth', this._onExplorerAuth);
            this._onExplorerAuth = null;
        }
        if (this._onHashChange) {
            window.removeEventListener('hashchange', this._onHashChange);
            this._onHashChange = null;
        }
        if (this._onWindowMessage) {
            window.removeEventListener('message', this._onWindowMessage);
            this._onWindowMessage = null;
        }
        if (this._onWsSessionRecover && WORK?.wsEvents) {
            WORK.wsEvents.removeEventListener('ws:session-restored', this._onWsSessionRecover);
            WORK.wsEvents.removeEventListener('ws:connect', this._onWsSessionRecover);
            this._onWsSessionRecover = null;
        }
        if (this._navChannel) {
            try { this._navChannel.close(); } catch {}
            this._navChannel = null;
        }
        if (this._supportBadgeTimer) {
            clearInterval(this._supportBadgeTimer);
            this._supportBadgeTimer = null;
        }
    },
}

ODA({ is: 'item-hexagon-layout', imports: 'oda//hexagon-layout.js', extends: 'oda-hexagon-layout',
    async _onDrop(e) {
        if (this.isMoveDrag) {
            this._onDropDef(e);
            return;
        }
        e.preventDefault();
        const x = +e.target.dataset.x, y = +e.target.dataset.y;
        let data = e.dataTransfer.getData('data');
        data = JSON.parse(data);
        let $item = new this.$pdp.$item.constructor(data);
        let $handler = await new Promise(async (resolve, reject) => {
            const params = {
                $item, path: '', execute: async e => {
                    const res = await e;
                    resolve(res);
                    this.render();
                }
            };
            const el = ODA.createElement('item-menu', params);
            let res = await WORK.showModal(el, { TITLE:{label:'Select executor' }});
        })
        let shortcut = {
            x,
            y,
            label: '<u>' + $item.short.replaceAll('//', '').replaceAll('/', ' / ') + '</u><br><b>' + $handler.label + '</b>',
            title: $item.short,
            item_path: $item.path,
            handler_path: $handler.path,
            props: {
                icon: $item.icon,
                title: $item.short,
                subIcon: $handler?.icon || 'icons:warning',
                subTitle: $handler?.label || 'warning'
            }
        };
        this.items.push(shortcut);
        this.isMoveDrag = false;
    },
    async _onHexTap(item) {
        const $item = await WORK.get_item(item.item_path);
        if (item.isTop) {
            window.execute($item);
        } else {
            const $handler = await WORK.get_item(item.handler_path);
            $handler.$context = $item;
            $handler.execute();
        }
    },
})
