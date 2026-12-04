export default {
    label: 'Формы',
    icon: 'icons:dashboard',
    component: {
        template: /* html */`
            <style>
                :host {
                    @apply --flex;
                    @apply --vertical;
                    overflow: hidden;
                }
                @media print {
                    :host {
                        overflow: visible !important;
                        height: auto !important;
                        max-height: none !important;
                    }
                }
                .save-error-icon {
                    anchor-name: --error-icon;
                }

                #error_tooltip {
                    position-anchor: --error-icon;
                    top: anchor(bottom);
                    left: auto;
                    right: anchor(left);
                    margin: 0;

                    @apply --error;
                    background: #333;
                    color: white;
                    padding: 8px 12px;
                    border-radius: 6px;
                    font-size: 14px;
                    pointer-events: none;
                    border: none;
                }
                #error_tooltip::backdrop{
                    pointer-events: none;
                }
                #tools {
                    gap: 8px;
                    flex-wrap: wrap;
                    overflow: visible;
                    align-items: center;
                    padding: 2px 2px 4px;
                }
                .form-header-inner item-node-explorer {
                    min-width: 0;
                    max-width: 100%;
                    flex-shrink: 1;
                }
                #formToolbar,
                #formToolbar .toolbar-zone,
                #formFooter {
                    flex-wrap: wrap;
                    min-width: 0;
                }
                #tools item-node {
                    flex-shrink: 0;
                    border-radius: 8px;
                    padding: 3px 8px;
                    min-height: 30px;
                    align-items: center;
                    box-sizing: border-box;
                    opacity: 0.86;
                    transition: background-color var(--duration-fast) var(--easing), box-shadow var(--duration-fast) var(--easing), opacity var(--duration-fast) var(--easing);
                }
                #tools item-node:not([light]):hover {
                    opacity: 1;
                    background: color-mix(in oklch, var(--accent-back) 14%, transparent);
                }
                #tools item-node[light] {
                    opacity: 1;
                    padding: 3px 10px;
                    font-weight: 700;
                    box-shadow: 0 2px 6px var(--shadow-color);
                }
                #formTabsBar[hidden],
                #formToolbar[hidden],
                #formFooter[hidden],
                [slot="main"][hidden] {
                    display: none !important;
                }
                .obj-footer-actions {
                    @apply --horizontal-center;
                    @apply --no-flex;
                    gap: 6px;
                }
                oda-button.obj-footer-btn {
                    min-height: 28px;
                    padding: 4px 12px;
                    gap: 6px;
                    font-size: 13px;
                    font-weight: 500;
                    border-radius: var(--radius-xs, 4px);
                    box-shadow: 0 1px 2px rgba(0, 0, 0, 0.05);
                    box-sizing: border-box;
                }
                oda-button.obj-footer-btn:hover:not([disabled]) {
                    border-color: var(--accent-color);
                }
                oda-button.obj-footer-btn.primary {
                    font-weight: 700;
                    min-width: 72px;
                }
            </style>
            <work-form :$item flex :view_name></work-form>
        `,
        view_name: {
            $def: '',
            $save: true
        }
    }
};
/**
 * Универсальный рекурсивный контейнер суб-представлений (для system и любого другого
 * составного $handler внутри form без собственного component).
 * Поддерживает layout: 'sidebar' (вертикальное меню слева, на мобильных — горизонтально)
 * и 'tabs' (вкладки сверху), визуальную группировку разделителями по полю `group`
 * и сортировку по `order`.
 */
ODA({
    is: 'work-subview-container',
    imports: 'oda//icon, oda//button',
    template: /* html */`
        <style>
            :host {
                @apply --horizontal;
                @apply --flex;
                overflow: hidden;
                background: var(--content-background);
                color: var(--content-color);
            }
            :host([layout="tabs"]) {
                flex-direction: column;
            }
            .sub-nav {
                @apply --vertical;
                width: 224px;
                flex-shrink: 0;
                padding: 12px 10px;
                gap: 4px;
                border-right: 1px solid var(--subtle-border, var(--border-color));
                background: var(--subtle-background, #f8fafc);
                overflow-y: auto;
                box-sizing: border-box;
            }
            :host([layout="tabs"]) .sub-nav {
                width: 100%;
                flex-direction: row;
                align-items: center;
                overflow-x: auto;
                overflow-y: hidden;
                border-right: none;
                border-bottom: 1px solid var(--subtle-border, var(--border-color));
                padding: 6px 10px;
                gap: 6px;
            }
            .sub-sep {
                height: 1px;
                margin: 6px 8px;
                background: var(--subtle-border, var(--border-color));
                opacity: 0.7;
                flex-shrink: 0;
            }
            :host([layout="tabs"]) .sub-sep {
                width: 1px;
                height: 22px;
                margin: 0 2px;
            }
            .sub-row {
                display: flex;
                flex-direction: column;
                width: 100%;
                flex-shrink: 0;
            }
            :host([layout="tabs"]) .sub-row {
                width: auto;
                flex-direction: row;
                align-items: center;
            }
            .sub-btn {
                @apply --horizontal;
                align-items: center;
                gap: 9px;
                width: 100%;
                padding: 8px 12px;
                border-radius: 8px;
                border: 1px solid transparent;
                background: transparent;
                color: var(--content-color);
                font: inherit;
                font-size: 13.5px;
                font-weight: 500;
                text-align: left;
                cursor: pointer;
                user-select: none;
                transition: background 0.12s ease, border-color 0.12s ease, color 0.12s ease;
            }
            :host([layout="tabs"]) .sub-btn {
                width: auto;
                white-space: nowrap;
                flex-shrink: 0;
                padding: 7px 11px;
            }
            .sub-btn:hover {
                background: color-mix(in srgb, var(--accent-color, #2563eb) 6%, transparent);
            }
            .sub-btn.active,
            .sub-btn[data-active="1"] {
                background: color-mix(in srgb, var(--accent-color, #2563eb) 10%, var(--content-background, #ffffff));
                color: var(--accent-color, #2563eb);
                border-color: color-mix(in srgb, var(--accent-color, #2563eb) 55%, transparent);
                font-weight: 600;
            }
            .sub-main {
                @apply --vertical;
                @apply --flex;
                min-width: 0;
                min-height: 0;
                overflow: hidden;
            }
            .sub-header {
                @apply --horizontal;
                align-items: center;
                justify-content: space-between;
                gap: 12px;
                flex-wrap: wrap;
                padding: 12px 20px;
                border-bottom: 1px solid var(--subtle-border, var(--border-color));
                background: var(--content-background);
                flex-shrink: 0;
                box-sizing: border-box;
            }
            .sub-header-main {
                @apply --horizontal;
                align-items: center;
                gap: 12px;
                min-width: 0;
                flex: 1 1 260px;
            }
            .sub-header-ico {
                width: 36px;
                height: 36px;
                border-radius: 10px;
                display: flex;
                align-items: center;
                justify-content: center;
                background: color-mix(in srgb, var(--accent-color, #2563eb) 12%, transparent);
                color: var(--accent-color, #2563eb);
                flex-shrink: 0;
            }
            .sub-header-text {
                @apply --vertical;
                min-width: 0;
                gap: 2px;
            }
            .sub-header-title {
                font-size: 16px;
                font-weight: 700;
                line-height: 1.25;
                color: var(--content-color);
                word-break: break-word;
            }
            .sub-header-desc {
                font-size: 12.5px;
                line-height: 1.35;
                color: var(--muted-color, #64748b);
            }
            .sub-header-actions {
                @apply --horizontal;
                align-items: center;
                gap: 8px;
                flex-wrap: wrap;
                flex-shrink: 0;
            }
            .sub-header-status {
                font-size: 12.5px;
                color: var(--muted-color, #64748b);
            }
            .sub-header-btn {
                display: inline-flex;
                align-items: center;
                gap: 6px;
                padding: 6px 12px;
                border: 1px solid var(--border-color, #cbd5e1);
                border-radius: 8px;
                background: var(--content-background);
                color: var(--content-color);
                font: inherit;
                font-size: 12.5px;
                font-weight: 600;
                cursor: pointer;
                white-space: nowrap;
            }
            .sub-header-btn:hover:not(:disabled) {
                border-color: var(--accent-color, #2563eb);
                background: color-mix(in srgb, var(--accent-color, #2563eb) 6%, var(--content-background));
            }
            .sub-header-btn.active {
                background: var(--accent-soft);
                border-color: var(--accent-color);
                color: var(--accent-color);
            }
            .sub-header-btn.primary {
                background: var(--accent-color, #2563eb);
                border-color: transparent;
                color: #ffffff;
            }
            .sub-header-btn:disabled {
                opacity: 0.48;
                cursor: default;
            }
            .sub-body {
                @apply --vertical;
                @apply --flex;
                min-width: 0;
                min-height: 0;
                overflow: hidden;
            }
            @media (max-width: 768px) {
                :host {
                    flex-direction: column;
                }
                .sub-header {
                    padding: 10px 14px;
                }
                .sub-nav {
                    width: 100%;
                    flex-direction: row;
                    align-items: center;
                    overflow-x: auto;
                    overflow-y: hidden;
                    border-right: none;
                    border-bottom: 1px solid var(--subtle-border, var(--border-color));
                    padding: 6px 8px;
                    gap: 6px;
                }
                .sub-sep {
                    width: 1px;
                    height: 22px;
                    margin: 0 2px;
                }
                .sub-row {
                    width: auto;
                    flex-direction: row;
                    align-items: center;
                }
                .sub-btn {
                    width: auto;
                    white-space: nowrap;
                    flex-shrink: 0;
                    padding: 7px 11px;
                }
            }
        </style>
        <nav ~if="showSubNav" class="sub-nav" aria-label="Разделы">
            <div ~for="groupedItems" class="sub-row">
                <div ~if="$for.item.isSep" class="sub-sep"></div>
                <button ~if="!$for.item.isSep" type="button" class="sub-btn"
                        :data-active="$for.item.active ? '1' : ''"
                        ~class="{ active: $for.item.active }"
                        @tap="selectTab($for.item.id)">
                    <oda-icon :icon="$for.item.icon" icon-size="18"></oda-icon>
                    <span>{{$for.item.label}}</span>
                </button>
            </div>
        </nav>
        <div class="sub-main">
            <div ~if="showSubHeader" class="sub-header">
                <div class="sub-header-main">
                    <div ~if="activeHeaderIcon" class="sub-header-ico">
                        <oda-icon :icon="activeHeaderIcon" icon-size="20"></oda-icon>
                    </div>
                    <div class="sub-header-text">
                        <div class="sub-header-title">{{activeHeaderTitle}}</div>
                        <div ~if="activeHeaderDescription" class="sub-header-desc">{{activeHeaderDescription}}</div>
                    </div>
                </div>
                <div ~if="activeHeaderStatus || activeHeaderActions.length" class="sub-header-actions">
                    <span ~if="activeHeaderStatus" class="sub-header-status">{{activeHeaderStatus}}</span>
                    <button ~for="activeHeaderActions" type="button"
                        class="sub-header-btn" ~class="{ primary: $for.item.primary, active: $for.item.active }"
                        :disabled="Boolean($for.item.disabled)"
                        :title="$for.item.title || $for.item.label || ''"
                        @tap="onHeaderAction($for.item)">
                        <oda-icon ~if="$for.item.icon" :icon="$for.item.icon" icon-size="14"></oda-icon>
                        <span ~if="$for.item.label">{{$for.item.label}}</span>
                    </button>
                </div>
            </div>
            <div id="subBody" class="sub-body"></div>
        </div>
    `,
    $public: {
        layout: {
            $def: 'sidebar',
            $attr: true,
        },
        role: '',
        subViewPath: {
            $def: '',
            set(n) {
                if (!n || !this.tabs?.length)
                    return;
                const [firstSeg, ...restSegs] = String(n).split('/').filter(Boolean);
                if (firstSeg && this.activeId !== firstSeg && this.tabs.some(t => t.id === firstSeg))
                    this.selectTab(firstSeg, restSegs.join('/'));
            }
        },
        activeId: '',
        depth: 0,
    },
    tabs: [],
    _controls: null,
    _mountSeq: 0,
    _loadSeq: 0,
    _attachedDone: false,
    _pendingSubView: '',
    _pendingMountTabId: '',
    _loadingFor: null,
    _loadingHandler: null,
    _loadingPromise: null,
    _loadedFor: null,
    _loadedHandler: null,
    _attemptedMountIds: null,
    _headerTick: 0,
    $handler: {
        $def: null,
        set(n) {
            if (n && this.$item)
                this._loadTabs(this.$item);
        }
    },
    $item: {
        $def: null,
        set(n) {
            if (n && this.$handler)
                this._loadTabs(n);
        }
    },
    get activeTab() {
        return (this.tabs || []).find(t => t.id === this.activeId) || null;
    },
    get activeControl() {
        return this.activeId && this._controls ? (this._controls[this.activeId] || null) : null;
    },
    get showSubHeader() {
        void this._headerTick;
        const t = this.activeTab;
        if (!t)
            return false;
        if (t.DATA?.hideHeader || this.activeControl?.hideContainerHeader)
            return false;
        return Boolean(this.activeHeaderTitle);
    },
    get activeHeaderIcon() {
        void this._headerTick;
        const c = this.activeControl;
        const t = this.activeTab;
        return c?.headerIcon || t?.DATA?.icon || t?.icon || '';
    },
    get activeHeaderTitle() {
        void this._headerTick;
        const c = this.activeControl;
        const t = this.activeTab;
        return c?.headerTitle || t?.DATA?.title || t?.DATA?.label || t?.label || t?.id || '';
    },
    get activeHeaderDescription() {
        void this._headerTick;
        const c = this.activeControl;
        const t = this.activeTab;
        const d = c?.headerDescription ?? t?.DATA?.description ?? t?.description ?? '';
        return typeof d === 'function' ? '' : String(d || '');
    },
    get activeHeaderStatus() {
        void this._headerTick;
        return String(this.activeControl?.headerStatus || '');
    },
    get activeHeaderActions() {
        void this._headerTick;
        const acts = this.activeControl?.headerActions;
        return Array.isArray(acts) ? acts : [];
    },
    refreshHeader() {
        this._headerTick++;
        this.render?.(true);
    },
    onHeaderAction(act) {
        if (typeof act?.onClick === 'function')
            act.onClick();
    },
    get allowSave() {
        const c = this.activeControl;
        if (c && typeof c.allowSave === 'boolean')
            return c.allowSave;
        const t = this.activeTab;
        if (t && typeof t.DATA?.allowSave === 'boolean')
            return t.DATA.allowSave;
        return false;
    },
    get isChanged() {
        const c = this.activeControl;
        if (!c)
            return false;
        if (typeof c.isChanged === 'boolean')
            return c.isChanged;
        if (typeof c.isDirty === 'function')
            return Boolean(c.canSave !== false && c.isDirty());
        return false;
    },
    isDirty() {
        return this.isChanged;
    },
    get hasSettings() {
        const c = this.activeControl;
        const t = this.activeTab;
        return Boolean(c?.hasSettings || t?.hasSettings || t?.DATA?.hasSettings);
    },
    showSettings() {
        const c = this.activeControl;
        if (typeof c?.showSettings === 'function')
            return c.showSettings();
        const t = this.activeTab;
        return t?.showSettings?.();
    },
    async save() {
        const c = this.activeControl;
        if (typeof c?.save === 'function') {
            const res = await c.save();
            this.$form?.syncFromView?.(this);
            return res;
        }
    },
    get showSubNav() {
        return this.groupedItems.filter(i => !i.isSep).length > 1;
    },
    get groupedItems() {
        const cur = this.activeId;
        const list = Array.isArray(this.tabs) ? this.tabs : [];
        const visible = list.filter(t => !(t.hidden || t.DATA?.hidden));
        // Группируем по group (порядок групп: 'main' первой, затем остальные по порядку появления).
        // Возвращаем plain-объекты, чтобы обращение к isSep/label/icon в шаблоне
        // не триггерило _onEmpty на Reactor-прокси реального $handler.
        const groups = new Map();
        for (const t of visible) {
            const g = t.DATA?.group || t.group || 'main';
            if (!groups.has(g))
                groups.set(g, []);
            groups.get(g).push({
                isSep: false,
                id: t.id,
                active: cur === t.id,
                label: t.DATA?.label || t.label || t.id,
                icon: t.DATA?.icon || t.icon || '',
            });
        }
        const orderedGroups = [];
        if (groups.has('main')) {
            orderedGroups.push(groups.get('main'));
            groups.delete('main');
        }
        for (const arr of groups.values())
            orderedGroups.push(arr);
        const out = [];
        orderedGroups.forEach((arr, idx) => {
            if (idx > 0 && out.length)
                out.push({ isSep: true, id: `sep-${idx}`, active: false, label: '', icon: '' });
            for (const entry of arr)
                out.push(entry);
        });
        return out;
    },
    attached() {
        this._attachedDone = true;
        if (this.$item && !this.tabs?.length && !this._loadingPromise) {
            this._loadTabs(this.$item);
        }
        else if (this.activeId) {
            const body = this.$?.('#subBody');
            if (!body) {
                this._pendingMountTabId = this.activeId;
                this.render?.(true);
            }
            else if (!body.children?.length && !this._controls?.[this.activeId] && !this._attemptedMountIds?.has(this.activeId)) {
                const tab = (this.tabs || []).find(t => t.id === this.activeId);
                if (tab)
                    this._mountTab(tab, this._pendingSubView || '');
            }
        }
    },
    onRender() {
        const body = this.$?.('#subBody');
        if (!body)
            return;
        const targetId = this._pendingMountTabId
            || (!body.children?.length && this.activeId && !this._controls?.[this.activeId] ? this.activeId : '');
        if (targetId && !this._attemptedMountIds?.has(targetId)) {
            this._pendingMountTabId = '';
            const tab = (this.tabs || []).find(t => t.id === targetId);
            if (tab)
                this._mountTab(tab, this._pendingSubView || '');
        }
    },
    _handlerRelativePath() {
        const raw = String(this.$handler?.path || this.$handler?.short || '');
        const m = raw.match(/\/handlers\/pages\/form(?:\/(.+?))?(?:\/\$handler)?$/);
        if (m && m[1]) {
            const clean = m[1].split('/').filter(s => s && s[0] !== '$').join('/');
            return `/pages/form/${clean}`;
        }
        return this.$handler?.id ? `/pages/form/${this.$handler.id}` : '/pages/form';
    },
    _loadTabs(item) {
        const handler = this.$handler || null;
        if (item && this._loadingPromise && this._loadingFor === item && this._loadingHandler === handler)
            return this._loadingPromise;
        if (item && this._loadedFor === item && this._loadedHandler === handler && this.tabs?.length)
            return Promise.resolve();
        this._loadingFor = item || null;
        this._loadingHandler = handler;
        const p = this._doLoadTabs(item).then(() => {
            if (this._loadingFor === item && this._loadingHandler === handler) {
                this._loadedFor = item || null;
                this._loadedHandler = handler;
            }
        }).finally(() => {
            if (this._loadingPromise === p)
                this._loadingPromise = null;
        });
        this._loadingPromise = p;
        return p;
    },
    async _doLoadTabs(item) {
        const seq = ++this._loadSeq;
        if (!item) {
            this.tabs = [];
            return;
        }
        const rawHandler = this.$handler?.[R]?.target || this.$handler;
        const ownItems = rawHandler && Object.prototype.hasOwnProperty.call(rawHandler, 'items') ? rawHandler.items : this.$handler?.DATA?.items;
        let rawItems = Array.isArray(ownItems) && ownItems.length ? ownItems : null;
        if (!rawItems && typeof item.fetch === 'function') {
            const relPath = this._handlerRelativePath();
            const res = await item.fetch('handlers', {
                path: relPath,
                ...(this.role ? { role: this.role } : {}),
            }).catch(() => null);
            rawItems = res?.items || [];
        }
        if (seq !== this._loadSeq)
            return;
        const selfId = this.$handler?.id || '';
        const list = (rawItems || [])
            .filter(t => t && t !== this.$handler && t.id !== selfId && t.type === '$handler' && t.enabled !== false && t.usable !== false && t.allowUse !== false)
            .sort((a, b) => (a.order ?? a.DATA?.order ?? 99) - (b.order ?? b.DATA?.order ?? 99));
        for (const t of list)
            t.$context = item;
        this.tabs = list;
        this._controls = {};
        this._attemptedMountIds = new Set();
        this._pendingMountTabId = '';
        const body = this.$?.('#subBody');
        if (body)
            body.innerHTML = '';

        const initSub = this._initialNav?.subView || this._initialNav?.tab || this.subViewPath || '';
        const [firstSeg, ...restSegs] = String(initSub || '').split('/').filter(Boolean);
        let chosen = firstSeg ? list.find(t => t.id === firstSeg) : null;
        if (!chosen) {
            const visible = list.filter(t => !(t.hidden || t.DATA?.hidden));
            chosen = visible.find(t => t.default || t.DATA?.default) || visible[0] || list[0] || null;
        }
        if (chosen)
            await this.selectTab(chosen.id, restSegs.join('/'));
    },
    async selectTab(id, nestedSubView = '') {
        if (!id)
            return;
        const tab = (this.tabs || []).find(t => t.id === id);
        if (!tab)
            return;
        this.activeId = id;
        this._headerTick++;
        this.render?.(true);
        await this._mountTab(tab, nestedSubView);
        this.$form?.syncFromView?.(this);
    },
    async _mountTab(tab, nestedSubView = '') {
        if (!tab)
            return;
        const seq = ++this._mountSeq;
        const body = this.$?.('#subBody');
        if (!body) {
            this._pendingMountTabId = tab.id;
            this._pendingSubView = nestedSubView || '';
            this.render?.(true);
            return;
        }
        this._pendingMountTabId = '';
        this._pendingSubView = '';
        this._controls ||= {};
        this._attemptedMountIds ||= new Set();
        this._attemptedMountIds.add(tab.id);
        let el = this._controls[tab.id];
        if (!el) {
            const mod = await tab.importView();
            if (seq !== this._mountSeq || this.activeId !== tab.id)
                return;
            if (mod && mod.is) {
                el = ODA.createComponent(mod.is, {
                    $item: this.$item,
                    $context: this.$item,
                    $handler: tab,
                });
            }
            else if (this.depth < 6 && (tab.layout || tab.DATA?.layout || (Array.isArray(tab.DATA?.items) && tab.DATA.items.length))) {
                el = ODA.createComponent('work-subview-container', {
                    subViewPath: nestedSubView,
                    layout: tab.layout || tab.DATA?.layout || 'sidebar',
                    role: this.role,
                    depth: (this.depth || 0) + 1,
                    $handler: tab,
                    $item: this.$item,
                    $context: this.$item,
                });
            }
            if (!el)
                return;
            el.$form = this.$form;
            el.$subviewHost = this;
            el.style.flex = '1 1 auto';
            el.style.minHeight = '0';
            this._controls[tab.id] = el;
            body.appendChild(el);
        }
        for (const ch of [...body.children]) {
            ch.hidden = ch !== el;
            ch.style.display = ch === el ? '' : 'none';
        }
        if (el[R]?.states)
            el[R].states.sleep = false;
        el.render?.(true);
        if (nestedSubView && typeof el.applyNav === 'function')
            await el.applyNav({ subView: nestedSubView });
        this._headerTick++;
        this.$form?.syncFromView?.(this);
    },
    async applyNav(nav) {
        if (!nav || typeof nav !== 'object')
            return;
        const sub = nav.subView || nav.tab || '';
        if (!sub)
            return;
        if (this._loadingPromise)
            await this._loadingPromise.catch(() => {});
        const [firstSeg, ...restSegs] = String(sub).split('/').filter(Boolean);
        if (firstSeg && (this.tabs || []).some(t => t.id === firstSeg)) {
            await this.selectTab(firstSeg, restSegs.join('/'));
        }
        else {
            this.subViewPath = sub;
        }
    },
});
ODA({is: 'work-form',
    imports: 'oda//icon, oda//button, oda//tabs, oda//app-layout, ~/lib//node-explorer, ~/lib//confirm.js, ~/lib//tree, ~/lib//tools, ~/lib//class-picker',
    extends: 'oda-app-layout',
    template: /* html */`
        <style>
            #formTabsBar[hidden],
            #formToolbar[hidden],
            #formFooter[hidden],
            [slot="main"][hidden] {
                display: none !important;
            }
            .form-tabs-bar oda-button#classTreeToggleBtn {
                border-radius: 9px !important;
                min-width: 30px;
                min-height: 30px;
                transition: background-color var(--duration-fast) var(--easing), box-shadow var(--duration-fast) var(--easing);
            }
            .form-tabs-bar oda-button#classTreeToggleBtn:not([light]):hover {
                background: color-mix(in oklch, var(--accent-back) 14%, transparent);
            }
            .form-tabs-bar oda-button#classTreeToggleBtn[light] {
                box-shadow: 0 2px 6px var(--shadow-color);
            }
            #tools item-node {
                flex-shrink: 0;
                border-radius: 10px;
                padding: 3px 8px;
                min-height: 30px;
                align-items: center;
                box-sizing: border-box;
                opacity: 0.86;
                transition: background-color var(--duration-fast) var(--easing), box-shadow var(--duration-fast) var(--easing), opacity var(--duration-fast) var(--easing);
            }
            #tools item-node:not([light]):hover {
                opacity: 1;
                background: color-mix(in oklch, var(--accent-back) 14%, transparent);
            }
            #tools item-node[light] {
                opacity: 1;
                padding: 3px 10px;
                font-weight: 700;
                box-shadow: 0 2px 6px var(--shadow-color);
            }
            .obj-footer-actions {
                @apply --horizontal-center;
                @apply --no-flex;
                gap: 6px;
            }
            oda-button.obj-footer-btn {
                min-height: 28px;
                padding: 4px 12px;
                gap: 6px;
                font-size: 12.5px;
                font-weight: 500;
                border-radius: 8px;
                border: 1px solid var(--subtle-border);
                background: var(--content-background);
                color: var(--content-color);
                box-shadow: var(--elevation-1);
                box-sizing: border-box;
                transition: background-color var(--duration-fast) var(--easing), border-color var(--duration-fast) var(--easing), color var(--duration-fast) var(--easing);
            }
            oda-button.obj-footer-btn:hover:not([disabled]) {
                background: var(--accent-soft);
                border-color: var(--accent-color);
                color: var(--accent-color);
            }
            oda-button.obj-footer-btn.primary {
                font-weight: 700;
                min-width: 72px;
            }
            .view-enter {
                animation: view-fade-in 0.5s ease;
            }
            .form-header-inner {
                min-width: 0;
                flex-wrap: wrap;
                gap: 8px;
                margin: 4px;
                align-items: center;
            }
            .form-header-inner item-node-explorer {
                min-width: 0;
                max-width: 100%;
                flex-shrink: 1;
            }
            .task-form-title {
                min-width: 0;
                text-align: center;
                font-weight: 600;
                font-size: 14px;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
                padding: 0 8px;
            }
            .mobile-back-spacer {
                width: 36px;
                flex-shrink: 0;
            }
            .consultant-btn {
                border-radius: 50%;
                margin-right: 4px;
                flex-shrink: 0;
            }
            .call-btn {
                border-radius: 50%;
                margin-right: 24px;
                flex-shrink: 0;
            }
            .view-selector {
                justify-content: flex-end;
                flex-wrap: wrap;
                max-width: 100%;
                min-width: 0;
                overflow: visible;
            }
            .view-selector .flow {
                flex-wrap: wrap;
                gap: 8px;
                border-radius: 4px;
                align-items: center;
                max-width: 100%;
                min-width: 0;
            }
            #tools {
                min-height: 32px;
                align-items: center;
                flex-wrap: wrap;
                gap: 8px;
                padding: 2px 2px 4px;
                max-width: 100%;
                min-width: 0;
                border-bottom: 2px solid color-mix(in oklch, var(--accent-back) 65%, transparent);
            }
            #formToolbar {
                flex-wrap: wrap;
            }
            #formToolbar .toolbar-zone {
                flex-wrap: wrap;
                min-width: 0;
            }
            #formFooter {
                flex-wrap: wrap;
                padding-bottom: max(4px, var(--safe-bottom, 0px)) !important;
            }
            @media (max-width: 768px) {
                #formHeader {
                    align-items: flex-start !important;
                }
                .consultant-btn {
                    margin-right: 0;
                }
                .call-btn {
                    margin-right: 0;
                }
                .view-selector {
                    justify-content: flex-start;
                }
            }
            @keyframes view-fade-in {
                from { opacity: 0; }
                to { opacity: 1; }
            }
        </style>
        <div id="formHeader" ~show="!fullScreen" accent-invert slot="header" shadow horizontal flex
            :style="'padding: 4px; gap: 8px; min-width: 0; align-items: ' + (ODA.states?.mobileMode ? 'flex-start' : 'center') + ';'">
            <div center flex horizontal class="form-header-inner" style="min-width: 0; flex-wrap: wrap; gap: 8px; margin: 4px; align-items: center;">
                <div ~if="ODA.states?.mobileMode && !isEmbeddedNoTree" class="mobile-back-spacer" style="width: 36px; flex-shrink: 0;"></div>
                <item-node-explorer no-flex :$item="isTaskForm ? taskHeaderPoint : rootItem"></item-node-explorer>
                <div ~if="isTaskForm" class="task-form-title" flex :title="taskHeaderTitle">{{taskHeaderTitle}}</div>
                <div ~if="!isTaskForm" flex></div>
                <oda-button ~if="showConsultantBtn" id="consultantBtn" shadow icon="bootstrap:robot" @tap="askConsultant" title="Спросить ИИ-консультанта по текущей форме" :icon-size info class="consultant-btn"
                    :style="'border-radius: 50%; flex-shrink: 0; margin-right: ' + (ODA.states?.mobileMode ? '0px' : '4px') + ';'"></oda-button>
                <oda-button ~if="showCallBtn" shadow icon="communication:call" @tap="call" title="Позвонить" :icon-size success class="call-btn"
                    :style="'border-radius: 50%; flex-shrink: 0; margin-right: ' + (ODA.states?.mobileMode ? '0px' : '24px') + ';'"></oda-button>
                <slot name="top-panel"></slot>
                <div ~if="!isTaskForm || visibleFormViews.length > 1 || allowSave" class="view-selector" no-flex horizontal
                    :style="'flex-wrap: wrap; max-width: 100%; min-width: 0; overflow: visible; justify-content: ' + (ODA.states?.mobileMode ? 'flex-start' : 'flex-end') + ';'">
                    <div class="flow" no-flex horizontal style="flex-wrap: wrap; gap: 8px; border-radius: 4px; align-items: center; max-width: 100%; min-width: 0;">

                        <div
                            ~if="allowSave"
                            :disabled="saving"
                            :rainbow="saving"
                            :error-invert="isViewChanged && !!saveError"
                            :success-invert="isViewChanged && !saveError"
                            style="position: relative; align-items: center; padding: 4px; border-radius: 8px;"
                            horizontal
                        >
                            <oda-icon
                                ~if="saveError"
                                icon="icons:error"
                                @mouseenter="this.$('#error_tooltip').showPopover()"
                                @mouseleave="this.$('#error_tooltip').hidePopover()"
                                class="save-error-icon"
                            ></oda-icon>
                            <div id="error_tooltip" popover="manual">{{saveError}}</div>
                            <oda-button
                                :icon="saving ? 'spinners:8-dots-rotate' : 'icons:save'"
                                :icon-size
                                :disabled="!isViewChanged"
                                @tap="save"
                                style="border-radius: 4px;"
                                center
                            ></oda-button>

                        </div>
                        <div id="tools" no-flex horizontal style="min-height: 32px; align-items: center; flex-wrap: wrap; gap: 8px; padding: 2px 2px 4px; max-width: 100%; min-width: 0; border-bottom: 2px solid color-mix(in oklch, var(--accent-back) 65%, transparent);">
                            <item-node
                                ~for="visibleFormViews"
                                :$item="$for.item"
                                :hide-label="view?.id !== $for.item.id"
                                :icon-size
                                :light="view?.id === $for.item.id"
                                @tap.stop="switchView($for.item, $event)"
                                @pointerdown.stop="view?.id === $for.item.id && openView($event)"
                            >
                                <oda-button ~if="view?.id === $for.item.id && activeHasSettings" icon="icons:settings" @pointerdown.stop.prevent="(view_control?.showSettings ? view_control.showSettings() : view?.showSettings?.())" style="padding: 0;"></oda-button>
                            </item-node>
                        </div>
                    </div>
                </div>
            </div>
            <oda-button @tap="toggleFullscreen" ~if="currentItem?.type === '$file'" :icon-size content icon="icons:fullscreen" style="border-radius: 50%; flex-shrink: 0;"></oda-button>
            <oda-button ~if="!isEmbeddedNoTree" @tap="close" error :icon-size content-invert icon="icons:close" style="border-radius: 50%; margin: 4px; flex-shrink: 0;"></oda-button>
        </div>
        <div id="formTabsBar" slot="top" class="form-tabs-bar" accent-invert horizontal-center no-flex :hidden="!showTabsBar" ~show="showTabsBar" style="width: 100%; padding: 0 4px 0 8px; gap: 6px; box-sizing: border-box; min-height: 38px;">
            <oda-button id="classTreeToggleBtn" ~if="hasClassTree" no-flex allow-toggle
                :light="!classTreeClosed"
                icon="icons:tree-structure" :icon-size="18"
                :title="classTreeClosed ? 'Показать дерево классов' : 'Скрыть дерево классов'"
                @tap.stop="toggleClassTree($event)"
                style="border-radius: 9px; min-width: 30px; min-height: 30px;"></oda-button>
            <oda-tabs flex variant="rail" allow-close allow-drag
                :items="formTabItems" :focused-index="formFocusedTabIndex"
                @tab-select="onFormTabSelect($event)"
                @tab-close="onFormTabClose($event)"
                @close-others="onFormCloseOthers($event)"
                @close-right="onFormCloseRight($event)"
                @close-all="closeAllTabs($event)"
                @reorder="onFormTabsReorder($event)"
                style="min-width: 0; padding-left: 0; padding-right: 4px;"></oda-tabs>
        </div>
        <div id="formToolbar" slot="main-top" :hidden="!hasToolbar" ~show="hasToolbar" horizontal-center no-flex style="background: var(--subtle-background); color: var(--content-color); border-bottom: 1px solid var(--subtle-border); padding: 5px 10px; gap: 8px; min-height: 38px; box-sizing: border-box;">
            <div class="toolbar-zone left" horizontal-center no-flex style="gap: 6px;">
                <item-tools id="topMainTools" :$item="currentItem" :state-version="focusedStateVersion" filter="button" ::tool-items="topMainToolItems" @tools-changed="onToolsListChanged('topMainToolItems', $event)" show-labels></item-tools>
                <item-tools id="topFocusedTools" focused-only :target-item="focusedItem" :fallback-item="fallbackFocusedItem" :$item="focusedItem" :state-version="focusedStateVersion" filter="button" ::tool-items="topFocusedToolItems" @tools-changed="onToolsListChanged('topFocusedToolItems', $event)" show-labels></item-tools>
                <slot name="tool-left" @slotchange="_checkToolbarSlots()"></slot>
            </div>
            <div class="toolbar-zone center" horizontal-center flex style="justify-content: center; gap: 6px; min-width: 0;">
                <slot name="tool-center" @slotchange="_checkToolbarSlots()"></slot>
            </div>
            <div class="toolbar-zone right" horizontal-center no-flex style="gap: 6px; margin-left: auto;">
                <slot name="tool-right" @slotchange="_checkToolbarSlots()"></slot>
            </div>
        </div>
        <div id="formFooter" slot="footer" :hidden="!hasFooter" ~show="hasFooter" footer border-top horizontal-center no-flex style="justify-items: space-between; padding: 4px 10px; gap: 8px; min-height: 36px; box-sizing: border-box;">
            <item-tools id="focusedTools" focused-only :target-item="focusedItem" :fallback-item="fallbackFocusedItem" :$item="focusedItem" :state-version="focusedStateVersion" filter="service" ::tool-items="focusedToolItems" @tools-changed="onToolsListChanged('focusedToolItems', $event)" show-labels></item-tools>
            <slot name="footer-left"></slot>
            <div flex></div>
            <div class="obj-footer-actions" horizontal-center no-flex ~if="isObjectViewActive">
                <oda-button class="obj-footer-btn primary" content border hoverable ~if="view_control?.canSave" :disabled="Boolean(view_control?.busy)" icon="icons:check" :icon-size="18" label="OK" @tap="onObjectOk()"></oda-button>
                <oda-button class="obj-footer-btn" content border hoverable :disabled="Boolean(view_control?.busy)" icon="icons:close" :icon-size="18" label="Закрыть" @tap="onObjectClose()"></oda-button>
            </div>
            <div no-flex horizontal-center ~show="dialog" style="gap: 6px;">
                <oda-button info-invert icon="icons:check" :icon-size @tap="ok" label="OK"></oda-button>
                <oda-button icon="icons:close" :icon-size @tap="cancel" label="Отмена"></oda-button>
            </div>
        </div>
    `,
    async call(e) {
        const cur = this.currentItem || await this.$item;
        if (cur?.DATA?.isUser && WORK?.uid && cur.id && cur.id !== WORK.uid) {
            WORK.top.RTCCaller.startCall(cur, [cur.id]);
            return;
        }
        const candidates = Array.isArray(this._callCandidates) && this._callCandidates.length
            ? this._callCandidates
            : await this._resolveCallCandidates(cur);
        if (!candidates.length)
            return;
        const el = ODA.createComponent('call-users-list', { users: candidates });
        if (candidates.length === 1) {
            el.selectedUsers = [candidates[0]];
        }
        const updateEnable = () => {
            const count = el.selectedUsers.length;
            if (el.domParent?.OK) {
                if (count > 0) {
                    el.domParent.OK.label = `Позвонить (${count})`;
                    el.domParent.OK.icon = 'communication:call';
                }
                else {
                    el.domParent.OK.label = 'Записать видео';
                    el.domParent.OK.icon = 'av:videocam';
                }
            }
        };
        el.addEventListener('changed', updateEnable);
        try {
            this.async(() => { updateEnable(); }, 50);
            const res = await WORK.showDialog(el, {
                allowClose: true,
                TITLE: { label: 'Позвонить', icon: 'communication:call' },
                OK: { label: 'Позвонить', icon: 'communication:call' },
                CANCEL: { label: 'Отмена', icon: 'icons:close' },
            });
            if (res === 'ok') {
                const receivers = el.selectedUsers;
                if (receivers.length > 0) {
                    WORK.top.RTCCaller.startCall(cur, receivers.map(u => u.id));
                }
                else {
                    WORK.top.RTCCaller.startRecord(cur);
                }
            }
        }
        catch (err) {
            if (!(err instanceof WORK.CancelError))
                console.log(err);
        }
        finally {
            el.removeEventListener('changed', updateEnable);
        }
    },
    allowZoom: true,
    hideLeftTabs: true,
    classTreeClosed: false,
    _applyingClassTreeState: false,
    get $saveKey() {
        const root = this._rootItem || this.$item;
        const raw = root?.short || root?.path || '';
        const fn = globalThis.__workClassPicker?.resolveDataRootPath || globalThis.WORK?.resolveDataRootPath;
        return (typeof fn === 'function' ? fn(raw, root) : '') || String(raw).replace(/\/~\/handlers\/.*$/, '').replace(/\/+$/, '');
    },
    _classTreeStorageKey(root = this._rootItem || this.$item) {
        const raw = root?.short || root?.path || '';
        if (!raw)
            return '';
        const fn = globalThis.__workClassPicker?.resolveDataRootPath || globalThis.WORK?.resolveDataRootPath;
        const rootPath = (typeof fn === 'function' ? fn(raw, root) : '') || String(raw).replace(/\/~\/handlers\/.*$/, '').replace(/\/+$/, '');
        return rootPath ? `work.form.classTree:${rootPath}` : '';
    },
    _loadSavedClassTreeClosed(root = this._rootItem || this.$item) {
        const key = this._classTreeStorageKey(root);
        if (key && typeof localStorage !== 'undefined') {
            try {
                const raw = localStorage.getItem(key);
                if (raw !== null && raw !== undefined) {
                    if (raw === 'true' || raw === '1')
                        return true;
                    if (raw === 'false' || raw === '0')
                        return false;
                    const parsed = JSON.parse(raw);
                    if (typeof parsed === 'boolean')
                        return parsed;
                    if (parsed && typeof parsed.closed === 'boolean')
                        return parsed.closed;
                }
            }
            catch { /* ignore */ }
        }
        return Boolean(this.mobile);
    },
    _saveClassTreeClosed(closed, root = this._rootItem || this.$item) {
        const key = this._classTreeStorageKey(root);
        if (!key || typeof localStorage === 'undefined')
            return;
        try {
            localStorage.setItem(key, JSON.stringify({ closed: Boolean(closed) }));
        }
        catch { /* ignore */ }
    },
    formPeriod: null,
    setFormPeriod(period) {
        if (!period || typeof period !== 'object')
            return;
        this.formPeriod = {
            packetsKey: String(period.packetsKey || '*'),
            from: String(period.from || ''),
            to: String(period.to || ''),
            ...(period.mode ? { mode: String(period.mode) } : {}),
        };
    },
    _captureCurrentViewPeriod() {
        const vc = this.view_control;
        if (!vc)
            return;
        const pk = typeof vc.packetsKey === 'string' ? vc.packetsKey : '';
        const from = String(vc.from || vc.period?.start || '');
        const to = String(vc.period || vc.to ? (vc.to || vc.period?.end || '') : '');
        if (pk || from || to) {
            this.setFormPeriod({ packetsKey: pk || '*', from, to });
        }
    },
    _withFormPeriod(nav = null) {
        const fp = this.formPeriod;
        if (!fp)
            return nav;
        const base = nav && typeof nav === 'object' ? { ...nav } : {};
        if (base.packetsKey === undefined && fp.packetsKey)
            base.packetsKey = fp.packetsKey;
        if (base.from === undefined && fp.from !== undefined)
            base.from = fp.from;
        if (base.to === undefined && fp.to !== undefined)
            base.to = fp.to;
        return base;
    },
    toggleClassTree(e) {
        e?.stopPropagation?.();
        const drawer = this.left_drawer;
        const nextClosed = drawer ? !drawer.closed : !this.classTreeClosed;
        this._applyingClassTreeState = true;
        try {
            if (drawer)
                drawer.closed = nextClosed;
            this.classTreeClosed = Boolean(nextClosed);
        }
        finally {
            this._applyingClassTreeState = false;
        }
        this._saveClassTreeClosed(this.classTreeClosed);
        if (!this.classTreeClosed) {
            const tree = this.querySelector?.('item-tree#formClassTree') || this.$?.('#formClassTree');
            tree?.onShow?.();
        }
    },
    iconSize: 24,
    standaloneConsultant: false,
    /**
     * Собрать описание того, что сейчас открыто в форме, для автоматического вопроса ИИ-консультанту.
     */
    buildConsultantContext() {
        const it = this.currentItem;
        const path = it?.short || it?.path || '/';
        const label = it?.DATA?.label || it?.label || it?.id || path;
        const type = it?.type || '';
        const viewId = this.view?.id || '';
        const viewLabel = this.view?.label || viewId || '';
        const vc = this.view_control;
        const details = [];
        const analyticEntries = [];
        const screenLines = [];
        let focusSubject = '';

        if (vc) {
            try {
                if (vc.from || vc.to)
                    details.push(`период: ${vc.from || '…'} — ${vc.to || '…'}`);
                else if (vc.atDate)
                    details.push(`на дату: ${vc.atDate}`);
                if (vc.mode && typeof vc.mode === 'string')
                    details.push(`режим: ${vc.mode}`);
                if (vc.groupBy && vc.groupBy !== 'none')
                    details.push(`группировка: ${vc.groupBy}`);

                // Активные отборы по аналитикам в Оборотах / Проводках / Анализе счёта (vc.filters)
                if (vc.filters && typeof vc.filters === 'object') {
                    const slotsArr = Array.isArray(vc.slots) ? vc.slots : [];
                    for (const [slotId, rawVal] of Object.entries(vc.filters)) {
                        const objId = String(rawVal || '').trim();
                        if (!objId)
                            continue;
                        const slot = slotsArr.find(s => s?.id === slotId);
                        const slotLabel = slot?.label || slotId;
                        const catArr = Array.isArray(slot?.catalog) ? slot.catalog : (Array.isArray(slot?.options) ? slot.options : []);
                        const catItem = catArr.find(c => String(c?.id ?? c?.value) === objId);
                        const objName = vc.names?.objects?.[objId] || catItem?.name || catItem?.label || objId;
                        analyticEntries.push({ slotId, slotLabel, id: objId, name: String(objName) });
                        details.push(`аналитика ${slotLabel}: «${objName}» [id=${objId}]`);
                    }
                }
                if (analyticEntries.length)
                    focusSubject = analyticEntries.map(a => a.name).join(', ');

                // Поколоночные и строковые фильтры в Анализе счёта / Журнале / Таблице
                if (vc.analysisQuery)
                    details.push(`фильтр анализа: «${vc.analysisQuery}»`);
                if (vc.slotQueries && typeof vc.slotQueries === 'object') {
                    for (const [sId, qVal] of Object.entries(vc.slotQueries)) {
                        const q = String(qVal || '').trim();
                        if (q && q !== vc.analysisQuery)
                            details.push(`фильтр ${sId}: «${q}»`);
                    }
                }
                if (vc.searchText)
                    details.push(`фильтр: «${vc.searchText}»`);
                else if (vc.searchQuery)
                    details.push(`поиск: «${vc.searchQuery}»`);
                else if (vc.search)
                    details.push(`поиск: «${vc.search}»`);
                else if (vc.query)
                    details.push(`поиск: «${vc.query}»`);

                if (vc.account)
                    details.push(`счёт: ${vc.account}`);
                if (vc.opCid)
                    details.push(`операция: ${vc.opCid}`);
                if (vc.unit)
                    details.push(`подразделение: ${vc.unit}`);

                // Выделенная группа периода в Оборотах счёта
                if (vc.mode === 'turnovers' && vc.selectedGroupKey) {
                    const grpList = Array.isArray(vc.turnoverGroups) ? vc.turnoverGroups : (Array.isArray(vc.groups) ? vc.groups : []);
                    const grp = grpList.find(g => g?.key === vc.selectedGroupKey);
                    details.push(`выбран период в таблице: «${grp?.label || vc.selectedGroupKey}»`);
                }

                // Выделенная строка в Анализе счёта, Ведомости или списке объектов
                if (vc.mode === 'analysis' && vc.selectedAnalysisRow) {
                    const ar = vc.selectedAnalysisRow;
                    if (ar.label) {
                        details.push(`выбрана аналитика в таблице: «${ar.label}»`);
                        if (!focusSubject)
                            focusSubject = ar.label;
                    }
                }
                else {
                    const row = vc.editing || vc.focusedRow || vc.selectedRow || vc.current;
                    if (row && typeof row === 'object') {
                        const rowLabel = vc.documentTitle
                            || (typeof vc.rowLabel === 'function' ? vc.rowLabel(row) : '')
                            || row.name || row.label || row.title || row.account || row.id || '';
                        if (rowLabel) {
                            details.push(`выбрана запись: «${rowLabel}»${row.id ? ' [id=' + row.id + ']' : ''}`);
                            if (!focusSubject && (viewId === 'object' || viewId === 'sheet'))
                                focusSubject = String(rowLabel);
                        }
                    }
                }

                if (vc.entryCard?.entry) {
                    details.push(`открыта проводка #${vc.entryCard.entry} на сумму ${vc.entryCard.amount}`);
                }

                const count = vc.total && typeof vc.total === 'number'
                    ? vc.total
                    : (Array.isArray(vc.turnoverDocs) && vc.mode === 'turnovers'
                        ? vc.turnoverDocs.length
                        : (Array.isArray(vc.rows) ? vc.rows.length : (typeof vc.count === 'number' ? vc.count : undefined)));
                if (typeof count === 'number')
                    details.push(`записей на экране: ${count}`);

                // Сводка чисел и документов, которые прямо сейчас отображаются пользователю на экране
                if (vc.mode === 'turnovers') {
                    const openTxt = vc.openingText || `Дт ${vc.opening?.debit || 0} / Кт ${vc.opening?.credit || 0}`;
                    const closeTxt = vc.closingText || `Дт ${vc.closing?.debit || 0} / Кт ${vc.closing?.credit || 0}`;
                    screenLines.push(`Остаток на начало: ${openTxt}; Обороты за период: Дт ${vc.turnover?.debit || 0} / Кт ${vc.turnover?.credit || 0}; Остаток на конец: ${closeTxt}.`);
                    if (Array.isArray(vc.turnoverGroups) && vc.turnoverGroups.length && vc.turnoverGroups.length <= 20) {
                        screenLines.push('Группы периодов слева: ' + vc.turnoverGroups.map(g => `${g.label}: Дт ${g.debit || 0}, Кт ${g.credit || 0}, Сальдо ${g.balance || 0}`).join(' | '));
                    }
                    if (Array.isArray(vc.turnoverDocs) && vc.turnoverDocs.length && vc.turnoverDocs.length <= 25) {
                        screenLines.push('Документы выбранного периода справа (' + vc.turnoverDocs.length + ' шт.):\n' + vc.turnoverDocs.map(d =>
                            `- ${d.date || ''}: ${d.op || ''} (${d.corrDir || d.corr || ''}) — ${d.rawDebit ? 'Дт ' + d.debit : ''}${d.rawCredit ? (d.rawDebit ? ', ' : '') + 'Кт ' + d.credit : ''} [entry=${d.entry || ''}, op_cid=${d.op_cid || ''}, op_id=${d.op_id || ''}]`
                        ).join('\n'));
                    }
                }
                else if (vc.mode === 'card' && Array.isArray(vc.displayRows) && vc.displayRows.length && vc.displayRows.length <= 25) {
                    const openTxt = vc.openingText || `Дт ${vc.opening?.debit || 0} / Кт ${vc.opening?.credit || 0}`;
                    const closeTxt = vc.closingText || `Дт ${vc.closing?.debit || 0} / Кт ${vc.closing?.credit || 0}`;
                    screenLines.push(`Остаток на начало: ${openTxt}; Обороты: Дт ${vc.turnover?.debit || 0} / Кт ${vc.turnover?.credit || 0}; Остаток на конец: ${closeTxt}.`);
                    screenLines.push('Проводки на экране (' + vc.displayRows.length + ' шт.):\n' + vc.displayRows.map(d =>
                        `- ${d.date || ''}: ${d.op || ''} (корр. ${d.corr || ''}) — Дт ${d.debit || 0} / Кт ${d.credit || 0}, Сальдо ${d.bal || ''} [entry=${d.entry || ''}, op_cid=${d.op_cid || ''}, op_id=${d.op_id || ''}]`
                    ).join('\n'));
                }
            }
            catch (err) {
                console.warn('[form] buildConsultantContext:', err);
            }
        }

        const extra = details.length ? ` (${details.join(', ')})` : '';
        const analyticsFilterJson = analyticEntries.length
            ? JSON.stringify(Object.fromEntries(analyticEntries.map(a => [a.slotId, a.id])))
            : '';

        const viewHints = {
            sheet: focusSubject
                ? `Внимание: пользователь выделил строку «${focusSubject}». Сфокусируй анализ именно на ней (остатки на начало/конец, обороты и корреспонденции).`
                : 'Проанализируй оборотно-сальдовую ведомость, остатки на начало/конец, обороты и сходимость баланса.',
            turnovers: analyticEntries.length
                ? `ВНИМАНИЕ: в форме установлен отбор по аналитике (${analyticEntries.map(a => `${a.slotLabel}: «${a.name}» [id=${a.id}]`).join(', ')}; фильтр для report: analytics=${analyticsFilterJson}). Разбери СТРОГО расчёты, остатки, обороты и конкретные первичные операции по выбранному контрагенту/аналитике «${focusSubject}» (при необходимости прочитай детали операций через find_objects по их op_id). НЕ выдавай общую сводку по всему счёту в целом!`
                : 'Проанализируй корреспонденции счёта и обороты в разрезе аналитик (субконто).',
            analysis: focusSubject
                ? `Внимание: выбрана аналитика «${focusSubject}». Проанализируй движения, остатки и первичные операции именно по этой аналитике.`
                : 'Проанализируй движения и остатки счёта по аналитикам.',
            postings: analyticEntries.length
                ? `ВНИМАНИЕ: установлен отбор по аналитике (${analyticEntries.map(a => `${a.slotLabel}: «${a.name}» [id=${a.id}]`).join(', ')}). Поясни проводки и первичные операции строго по выбранной аналитике «${focusSubject}».`
                : 'Поясни представленные проводки счёта (Дебет/Кредит, аналитики, первичные операции).',
            journal: 'Поясни записи журнала проводок и первичные операции на экране.',
            objects: 'Поясни структуру таблицы, доступные фильтры/группировки и выбранные записи.',
            object: 'Поясни реквизиты открытого документа/объекта, его проводки, статус и доступные действия.',
            virtual: 'Поясни, от какого счёта и в каком режиме (balance/turnover) формируется этот виртуальный справочник и какие OVERLAY-поля доступны.',
            staff: 'Поясни текущие назначения руководителя (BOSS), структуру рабочих мест (ROLES), использование USERS/GUESTS и привязанные ссылки LINKS.',
            database: 'Поясни состав таблиц изолированной SQLite-базы данных и назначение текущей таблицы.',
            trainer: 'Поясни доступные модели ИИ, режим работы встроенного сервера ИИ, установку моделей в 1 клик и шаги дообучения.',
            provider: 'Поясни настройку API-ключа провайдера ИИ в #secret, проверку связи и подключение моделей в 1 клик.',
            mcp: 'Поясни подключённые MCP-серверы в /MODULES, способы добавления новых MCP (через стандартный JSON mcpServers или пресеты) и работу с внешними навыками SKILL.md (включая @grill-me).',
        };
        const tailHint = viewHints[viewId] || 'Расскажи, что здесь отображается, какие данные сейчас представлены и какие действия доступны.';
        const title = `Консультация: ${label}${focusSubject ? ' — ' + focusSubject : ''}${viewLabel ? ' (' + viewLabel + ')' : ''}`;
        const screenBlock = screenLines.length ? `\n\nДанные на экране пользователя:\n${screenLines.join('\n')}` : '';
        const prompt = `Проконсультируй по открытой форме: «${label}» (путь: ${path}${type ? ', тип: ' + type : ''}${viewLabel ? ', представление: ' + viewLabel + ' [' + viewId + ']' : ''})${extra}. ${tailHint}${screenBlock}`;
        return { path, label, type, viewId, viewLabel, details, focusSubject, analyticEntries, title, prompt };
    },
    /**
     * Открыть панель ИИ «Консультант» вместо дерева и автоматически задать вопрос по открытой форме.
     */
    async askConsultant(e) {
        e?.stopPropagation?.();
        const ctx = this.buildConsultantContext();
        const explorer = window.top?.explorer || window.parent?.explorer || window.explorer;
        if (explorer && typeof explorer.openConsultant === 'function') {
            return explorer.openConsultant(ctx);
        }
        await import('/$server/$folder/lib/consultant/consultant.js');
        let localCons = this.querySelector('item-consultant');
        if (!localCons) {
            localCons = ODA.createComponent('item-consultant', {
                slot: 'left-panel',
                id: 'formConsultant',
                label: 'ИИ',
                icon: 'bootstrap:robot',
                $item: this.$item,
            });
            localCons.setAttribute('label', 'ИИ');
            localCons.setAttribute('icon', 'bootstrap:robot');
            this.appendChild(localCons);
        }
        await new Promise(r => setTimeout(r, 50));
        if (this.left_drawer)
            this.left_drawer.closed = false;
        localCons.onShow?.();
        await localCons.askAboutContext(ctx);
        return localCons;
    },
    openView(e) {
        if (e.button === 0 && this.view) {
            const target = this.currentItem || this.$item;
            const short = String(target?.short || target?.path || '').replace(/\/+$/, '');
            const base = short === '/' ? '' : short;
            const sub = (this.view_control?.localName === 'work-subview-container' && this.view_control?.activeId)
                ? '/' + this.view_control.activeId
                : '';
            const viewSeg = this.view.id ? ('/' + this.view.id + sub) : '';
            window.open(encodeURI(base + '/~/handlers/pages/form' + viewSeg + '/index.html'));
        }
    },
    back(e) {
        alert('надо скрыть')
    },
    fullScreen: {
        // $save: true,
        $def: false,
        set(n) {
            if (n) {
                if (this.popover) {
                    this.hidePopover();
                }
                this.requestFullscreen?.();
            }
            else if (document.fullscreenElement === this)
                document.exitFullscreen?.();

        }
    },
    async ready() {
        window.execute = ($item, nav) => {
            if ($item && $item.type !== '$handler') {
                return this.openInForm($item, nav);
            }
            const short = $item?.short || $item?.path || '';
            if (nav && short)
                this._saveNav(short, nav);
            if (window.parent !== window && typeof window.parent?.execute === 'function') {
                window.parent.execute($item);
                return;
            }
            let url = short + '/';
            if ($item?.type !== '$handler')
                url += '~/handlers/pages/' + ($item?.page || 'form') + '/'
            url = encodeURI(url);
            window.open(url, url)
        };
        // для закрытия вкладки браузера (form без explorer)
        if (window.parent !== window)
            window.close = () => {
                return this.close();
            }
        if (typeof BroadcastChannel === 'function') {
            this._navChannel = new BroadcastChannel('work-form-nav');
            this._navChannel.onmessage = (ev) => {
                if (this._initializingItem || !this._rootItem)
                    return;
                const d = ev?.data;
                const myShort = (this._rootItem?.short || this._rootItem?.path || this.$item?.short || this.$item?.path || '') || '/';
                const msgShort = d?.short || '/';
                if (d && msgShort === myShort) {
                    const nav = this._takeNav(myShort) || d.nav;
                    if (nav)
                        this.applyNav(nav);
                }
            };
        }
    },
    detached() {
        this._navChannel?.close?.();
        this._navChannel = null;
    },
    _saveNav(short, nav) {
        const key = short || '/';
        try {
            sessionStorage.setItem('work.form.nav:' + key, JSON.stringify(nav));
        } catch {}
        try {
            this._navChannel?.postMessage({ short: key, nav });
        } catch {}
    },
    _takeNav(short) {
        const key = short || '/';
        try {
            const raw = sessionStorage.getItem('work.form.nav:' + key)
                ?? (short === '' ? sessionStorage.getItem('work.form.nav:') : null);
            if (!raw)
                return null;
            sessionStorage.removeItem('work.form.nav:' + key);
            if (short === '')
                sessionStorage.removeItem('work.form.nav:');
            return JSON.parse(raw);
        } catch {
            return null;
        }
    },
    async applyNav(nav) {
        if (!nav || typeof nav !== 'object')
            return;
        if (this._initializingItem || !this._rootItem) {
            this._pendingInitialNav = nav;
            return;
        }
        if (nav.noClassTree) {
            this._noClassTreeFlag = true;
            this._initClassTreeDrawer();
        }
        if (nav.targetClassPath || nav.create || nav.copyFrom || (nav.id && this.hasClassTree)) {
            await this._handleNavigationTarget(nav, { isInitial: false });
            return;
        }
        const [topView, ...subParts] = String(nav.view || '').split('/').filter(Boolean);
        const subView = subParts.join('/') || nav.subView || '';
        const effectiveNav = subView ? { ...nav, subView } : nav;
        this._pendingNav = effectiveNav;
        if (nav.view) {
            const v = await this.resolveView(nav.view);
            if (v && this.view?.id !== v.id) {
                if (this.host)
                    this.host.view_name = nav.view;
                this.view = v;
                return;
            }
        }
        if (this.view_control && typeof this.view_control.applyNav === 'function') {
            this._pendingNav = null;
            await this.view_control.applyNav(effectiveNav);
        }
    },
    view_name: '',
    /**
     * Список представлений формы — вычисляемый геттер: зависимости ($item,
     * activeRole) читаются синхронно, поэтому пересчёт и перерисовка идут
     * автоматически через Reactor, без ручных вызовов и render().
     */
    activeItem: null,
    _taskOwnerPoint: null,
    get isTaskForm() {
        const it = this.currentItem;
        if (!it)
            return false;
        const ext = String(it.ext || '').toLowerCase();
        if (ext === 'task')
            return true;
        return String(it.id || it.path || '').toLowerCase().endsWith('.task');
    },
    get taskHeaderPoint() {
        const cur = this.currentItem;
        if (this.view_control?.ownerPoint)
            return this.view_control.ownerPoint;
        if (this._taskOwnerPoint)
            return this._taskOwnerPoint;
        if (cur && !this._loadingTaskOwnerFor?.has?.(cur)) {
            this._loadingTaskOwnerFor ??= new WeakSet();
            this._loadingTaskOwnerFor.add(cur);
            Promise.resolve(cur.$class).catch(() => null).then(async pt => {
                if (!pt)
                    pt = await Promise.resolve(cur.$owner).catch(() => null);
                if (this.currentItem === cur && pt)
                    this._taskOwnerPoint = pt;
            });
        }
        return this.rootItem;
    },
    get taskHeaderTitle() {
        return this.view_control?.title || this.rootItemLabel || 'Задача';
    },
    get rootItem() {
        return this._rootItem || this.$item;
    },
    get currentItem() {
        return this.activeItem || this.$item;
    },
    _formViewsKey($item = this.currentItem, role = this.activeRole) {
        return ($item?.short || $item?.path || '') + '::' + (role || '');
    },
    get formViews() {
        const $item = this.currentItem;
        const role = this.activeRole;
        if (!$item)
            return [];
        const key = this._formViewsKey($item, role);
        const cached = this._formViewsCache?.get?.(key);
        if (Array.isArray(cached))
            return cached;
        return this.loadFormViews($item, role);
    },
    _myScope: null,
    _isForeignUserItem(item = this.currentItem) {
        if (!item || item.DATA?.usersContainer)
            return false;
        const isUsr = Boolean(item.DATA?.isUser || item.isUser);
        return Boolean(isUsr && item.id && globalThis.WORK?.uid && item.id !== globalThis.WORK.uid);
    },
    get visibleFormViews() {
        const cur = this.currentItem;
        const raw = this.formViews;
        const itemKey = cur?.short || cur?.path || '';
        const views = Array.isArray(raw)
            ? raw
            : (this._lastFormViewsByItem?.get?.(itemKey) || []);
        if (!Array.isArray(views) || !views.length)
            return [];
        let filtered;
        if (this._isForeignUserItem(cur)) {
            filtered = views.filter(v => v?.id === 'chat');
        }
        else {
            const hideSystemForUnassigned = Boolean(
                this._myScope?.isUnassigned
                && (cur?.DATA?.isUser || cur?.isUser)
                && !cur?.DATA?.usersContainer
            );
            const activeViewId = this.view?.id;
            filtered = views.filter(v => {
                if (hideSystemForUnassigned && v?.id === 'system')
                    return false;
                return !(v?.DATA?.hidden || v?.hidden) || v?.id === activeViewId;
            });
        }
        // Сохраняем ссылку на тот же массив, если состав представлений не изменился — исключает мигание ~for
        const prev = this._stableVisibleFormViews;
        if (Array.isArray(prev) && prev.length === filtered.length && prev.every((v, i) => v === filtered[i] || (v?.id && v.id === filtered[i]?.id)))
            return prev;
        this._stableVisibleFormViews = filtered;
        return filtered;
    },
    async loadFormViews($item, role) {
        if (!$item || typeof $item.fetch !== 'function')
            return [];
        const cacheKey = this._formViewsKey($item, role);
        const itemKey = $item?.short || $item?.path || '';
        this._formViewsCache ??= new Map();
        this._lastFormViewsByItem ??= new Map();
        this._formViewsInflight ??= new Map();
        if (this._formViewsCache.has(cacheKey))
            return this._formViewsCache.get(cacheKey);
        if (this._formViewsInflight.has(cacheKey))
            return this._formViewsInflight.get(cacheKey);
        const req = (async () => {
            try {
                const root = await $item.fetch('handlers', { path: '//form', ...(role ? { role } : {}) });
                let views = (root?.items || []).filter(item => {
                    if (!item || item.type !== '$handler' || item.enabled === false || item.usable === false || item.allowUse === false)
                        return false;
                    if ((item.layout || item.DATA?.layout) && Array.isArray(item.items)) {
                        const hasChild = item.items.some(ch => ch && ch.type === '$handler' && ch.enabled !== false && ch.usable !== false && ch.allowUse !== false);
                        if (!hasChild)
                            return false;
                    }
                    return true;
                });
                views.sort((a, b) => (a.order ?? a.DATA?.order ?? 99) - (b.order ?? b.DATA?.order ?? 99));
                const ext = $item?.ext;
                for (const v of views) {
                    v.$context = $item;
                    if (v.id === 'file' && ext && v.DATA) {
                        v.DATA.icon = 'files-color:s-' + ext;
                    }
                }
                this._formViewsCache.set(cacheKey, views);
                if (itemKey)
                    this._lastFormViewsByItem.set(itemKey, views);
                return views;
            } catch (err) {
                console.error(err);
                return [];
            } finally {
                this._formViewsInflight.delete(cacheKey);
            }
        })();
        this._formViewsInflight.set(cacheKey, req);
        return req;
    },
    async resolveView(name, targetItem = this.currentItem) {
        const $item = targetItem || this.currentItem;
        const role = $item?.role || this.activeRole;
        let views = $item === this.currentItem ? await this.formViews : await this.loadFormViews($item, role);
        if ((!Array.isArray(views) || !views.length) && $item)
            views = await this.loadFormViews($item, role);
        if (this._isForeignUserItem($item) && !globalThis.WORK?.DEV_MODE) {
            const chatView = (views || []).find(v => v?.id === 'chat');
            if (chatView)
                return chatView;
        }
        if (name) {
            const parts = String(name).split('/').filter(Boolean);
            const first = parts[0];
            const rest = parts.slice(1);
            const inList = (views || []).find(v => v.id === first);
            if (inList) {
                if (rest.length && !(inList.layout || inList.DATA?.layout)) {
                    // Вложенное самостоятельное представление (например objects/object)
                    let cur = inList;
                    for (const seg of rest) {
                        const kids = Array.isArray(cur.items) ? cur.items : [];
                        cur = kids.find(k => k && k.id === seg && k.type === '$handler');
                        if (!cur)
                            break;
                    }
                    if (cur) {
                        cur.$context = $item;
                        return cur;
                    }
                    if (typeof $item?.get_item === 'function') {
                        const direct = await $item.get_item(`/~/handlers/pages/form/${parts.join('/')}`, undefined, {
                            ...(role ? { role } : {}),
                            contextPath: $item.short,
                        }).catch(() => null);
                        if (direct) {
                            direct.$context = $item;
                            return direct;
                        }
                    }
                }
                return inList;
            }
            if (typeof $item?.get_item === 'function') {
                const direct = await $item.get_item(`/~/handlers/pages/form/${parts.join('/')}`, undefined, {
                    ...(role ? { role } : {}),
                    contextPath: $item.short,
                }).catch(() => null);
                if (direct) {
                    direct.$context = $item;
                    return direct;
                }
            }
        }
        const byOrder = (a, b) => (a?.order ?? a?.DATA?.order ?? 99) - (b?.order ?? b?.DATA?.order ?? 99);
        const visible = (views || []).filter(v => !(v?.DATA?.hidden || v?.hidden)).sort(byOrder);
        const defaults = visible.filter(v => v?.default || v?.DATA?.default);
        if (defaults.length)
            return defaults[0];
        return visible[0] || views?.[0];
    },
    async _detectHasChildClasses(item) {
        if (!item)
            return false;
        if (!(item.DATA?.objects ?? item.objects))
            return false;
        if (item.hasItems === false)
            return false;
        try {
            if (typeof item.fetch === 'function') {
                const info = await item.fetch('info', { deep: 1, branch: 'classes' });
                if (info && Array.isArray(info.items)) {
                    return info.items.some(c => c && c.id?.[0] !== '$' && Boolean(c.DATA?.objects ?? c.objects));
                }
            }
        }
        catch { /* ignore */ }
        return Boolean(item.hasItems);
    },
    _rootHasChildClasses: false,
    $item: {
        $def: null,
        async set(n) {
            if (n) {
                // Если уже открыта дочерняя вкладка или идёт первичная инициализация того же $item — не перезапускаем
                if (this._rootItem && this._rootItem === n && (this._initializingItem || this.formTabs?.length > 0))
                    return;
                this._rootItem = n;
                this.activeItem = n;
                this._initializingItem = true;
                try {
                    await n.ensureRole?.();
                    this._appliedRoleItem = n;
                    this._appliedRole = n.role || '';
                    this._rootHasChildClasses = await this._detectHasChildClasses(n);
                    if (globalThis.WORK?.uid && !globalThis.WORK?.DEV_MODE && (n?.DATA?.isUser || n?.isUser) && !n?.DATA?.usersContainer) {
                        this._myScope = await globalThis.WORK.fetch('/', 'my_scope').catch(() => null);
                    }
                    else {
                        this._myScope = null;
                    }
                    this._callCandidates = await this._resolveCallCandidates(n);
                }
                finally {
                    this._initializingItem = false;
                }
                this._applyRoleColor(n, this._appliedRole);
                const nav = this._takeNav(n.short || n.path) || this._pendingInitialNav;
                this._pendingInitialNav = null;
                if (nav?.noClassTree || (typeof location !== 'undefined' && new URLSearchParams(location.search).get('noTree') === '1'))
                    this._noClassTreeFlag = true;
                this._initClassTreeDrawer();
                if (nav) {
                    if (nav.view === 'objects' && nav.id)
                        nav.view = 'objects/object';
                    const [, ...navSubParts] = String(nav.view || '').split('/').filter(Boolean);
                    if (navSubParts.length && !nav.subView)
                        nav.subView = navSubParts.join('/');
                    if (nav.targetClassPath || nav.create || nav.copyFrom || (nav.id && this.hasClassTree)) {
                        await this._handleNavigationTarget(nav, { isInitial: true });
                        return;
                    }
                    this._pendingNav = nav;
                }
                if (this.hasClassTree)
                    this.syncClassTreeToPath(n.short || n.path);
                const view_name = nav?.view || this.host?.default_view || this.host?.view_name;
                if (view_name && String(view_name).includes('/') && !this._pendingNav?.subView) {
                    const [, ...subParts] = String(view_name).split('/').filter(Boolean);
                    if (subParts.length)
                        this._pendingNav = { ...(this._pendingNav || {}), subView: subParts.join('/') };
                }
                const resolvedView = await this.resolveView(view_name, n);
                if (this.view === resolvedView)
                    await this._mountActiveView(resolvedView);
                else
                    this.view = resolvedView;
            }
        }
    },
    _initializingItem: false,
    _rootItem: null,
    _appliedRoleItem: null,
    _appliedRole: '',
    _syncingClassTreeFocus: false,
    view_control: null,
    _noClassTreeFlag: false,
    get isEmbeddedNoTree() {
        return typeof location !== 'undefined' && new URLSearchParams(location.search).get('noTree') === '1';
    },
    _callCandidates: [],
    get showCallBtn() {
        return Boolean(!this.isTaskForm && Array.isArray(this._callCandidates) && this._callCandidates.length > 0);
    },
    async _resolveCallCandidates(n) {
        if (!n || n.DATA?.usersContainer || n.DATA?.container || n.DATA?.objects)
            return [];
        if (n.DATA?.isUser || n.isUser) {
            if (n.DATA?.enabled === false || n.DATA?.blocked === true)
                return [];
            return (WORK?.uid && n.id && n.id !== WORK.uid) ? [n] : [];
        }
        if (!n.DATA?.isStructure)
            return [];
        try {
            const raw = typeof n.fetch === 'function' ? await n.fetch('assignedUsers').catch(() => []) : [];
            const seen = new Set();
            const out = [];
            for (const u of (Array.isArray(raw) ? raw : [])) {
                const id = u?.id;
                if (!id || id === WORK?.uid || seen.has(id))
                    continue;
                seen.add(id);
                out.push(u);
            }
            return out;
        }
        catch {
            return [];
        }
    },
    get showConsultantBtn() {
        if (!this.currentItem || this.isTaskForm)
            return false;
        const views = Array.isArray(this.formViews) ? this.formViews : [];
        return !views.some(v => v?.id === 'chat');
    },
    get hasClassTree() {
        if (this._noClassTreeFlag)
            return false;
        if (typeof location !== 'undefined' && new URLSearchParams(location.search).get('noTree') === '1')
            return false;
        const root = this._rootItem || this.$item;
        if (!root)
            return false;
        if (root.type === '$file' || root.type === '$handler')
            return false;
        if (!this._rootHasChildClasses)
            return false;
        return Boolean(root.DATA?.objects ?? root.objects);
    },
    get rootItemIcon() {
        const root = this._rootItem || this.$item;
        return root?.DATA?.icon || (typeof root?.icon === 'string' ? root.icon : '') || 'odant:structure';
    },
    get rootItemLabel() {
        const root = this._rootItem || this.$item;
        return root?.DATA?.label || root?.label || root?.id || 'Классы';
    },
    get showTabsBar() {
        return this.hasClassTree ? Boolean(this.formTabs?.length >= 1) : Boolean(this.formTabs?.length > 1);
    },
    _initClassTreeDrawer() {
        const root = this._rootItem || this.$item;
        if (!this.hasClassTree || !root) {
            const old = this.querySelector?.('item-tree#formClassTree');
            if (old)
                old.remove();
            if (this.left_drawer) {
                this._applyingClassTreeState = true;
                try {
                    this.left_drawer.closed = true;
                    this.classTreeClosed = true;
                }
                finally {
                    this._applyingClassTreeState = false;
                }
            }
            return;
        }
        let tree = this.querySelector?.('item-tree#formClassTree');
        if (!tree) {
            tree = ODA.createComponent('item-tree', {
                slot: 'left-panel',
                id: 'formClassTree',
                order: 0,
                allowSearch: false,
                onlyClasses: true,
                hideFiles: true,
                hideSystem: true,
                showSize: false,
                allowFocus: true,
                hideRoots: 1,
                hideTops: 0,
                $item: root,
                icon: this.rootItemIcon,
                label: this.rootItemLabel,
                execute: (item) => this.onClassTreeSelect(item),
            });
            tree.setAttribute('slot', 'left-panel');
            tree.setAttribute('id', 'formClassTree');
            tree.setAttribute('order', '0');
            tree.setAttribute('hide-roots', '1');
            tree.setAttribute('icon', this.rootItemIcon);
            tree.setAttribute('label', this.rootItemLabel);
            tree.style.height = '0';
            tree.addEventListener('focused-item-changed', (ev) => this.onClassTreeFocusChanged(ev));
            this.appendChild(tree);
        }
        else {
            tree.$item = root;
            tree.allowSearch = false;
            tree.showSize = false;
            tree.hideRoots = 1;
            tree.icon = this.rootItemIcon;
            tree.label = this.rootItemLabel;
            tree.execute = (item) => this.onClassTreeSelect(item);
        }
        const savedClosed = this._loadSavedClassTreeClosed(root);
        this._applyingClassTreeState = true;
        try {
            this.classTreeClosed = savedClosed;
            if (this.left_drawer)
                this.left_drawer.closed = savedClosed;
        }
        finally {
            this._applyingClassTreeState = false;
        }
        this.async(() => {
            if (this.left_drawer) {
                if (!this._leftDrawerObserved) {
                    this._leftDrawerObserved = true;
                    this.left_drawer.addEventListener('closed-changed', () => {
                        if (this._applyingClassTreeState)
                            return;
                        this.classTreeClosed = Boolean(this.left_drawer?.closed);
                        this._saveClassTreeClosed(this.classTreeClosed);
                    });
                }
                const targetClosed = this._loadSavedClassTreeClosed(this._rootItem || this.$item);
                this._applyingClassTreeState = true;
                try {
                    this.left_drawer.closed = targetClosed;
                    this.classTreeClosed = targetClosed;
                }
                finally {
                    this._applyingClassTreeState = false;
                }
                if (!targetClosed && typeof tree?.onShow === 'function')
                    tree.onShow();
            }
        }, 50);
    },
    async syncClassTreeToPath(targetPath) {
        if (!targetPath || !this.hasClassTree)
            return;
        const clean = String(targetPath).replace(/\/~\/handlers\/.*$/, '').replace(/\/+$/, '');
        if (!clean)
            return;
        const attempt = async (tries = 0) => {
            const tree = this.querySelector?.('item-tree#formClassTree') || this.$?.('#formClassTree');
            if (!tree || typeof tree.revealPath !== 'function') {
                if (tries < 15)
                    setTimeout(() => attempt(tries + 1), 60);
                return;
            }
            if (tree.hidden && typeof tree.onShow === 'function') {
                tree.hidden = false;
                await tree.onShow();
            }
            tree.execute = (item) => this.onClassTreeSelect(item);
            this._syncingClassTreeFocus = true;
            try {
                const found = await tree.revealPath(clean);
                if (!found && tries < 12) {
                    setTimeout(() => attempt(tries + 1), 80);
                }
            }
            finally {
                setTimeout(() => { this._syncingClassTreeFocus = false; }, 60);
            }
        };
        attempt(0);
    },
    async onClassTreeFocusChanged(e) {
        if (this._syncingClassTreeFocus || this._initializingItem)
            return;
        const item = e?.detail?.value;
        if (!item || item.type === '$handler' || item.type === '$file')
            return;
        await this.onClassTreeSelect(item);
    },
    async onClassTreeSelect(item) {
        if (!item || this._syncingClassTreeFocus || this._initializingItem)
            return;
        const targetShort = item.short || item.path || '';
        const curShort = this.currentItem?.short || this.currentItem?.path || '';
        if (targetShort && targetShort === curShort && !this.isObjectViewActive) {
            const existing = (this.formTabs || []).find(t => t.key === targetShort);
            if (existing && this.activeTabKey === existing.key)
                return;
        }
        if (this._appliedRole && !item.role)
            item.role = this._appliedRole;
        await this.openInForm(item, null);
    },
    async ensureClassTab(targetItem) {
        if (!targetItem)
            return null;
        if (this._appliedRole && !targetItem.role)
            targetItem.role = this._appliedRole;
        await targetItem.ensureRole?.();
        const viewHandler = await this.resolveView(targetItem.form || '', targetItem);
        if (!viewHandler)
            return null;
        const viewId = viewHandler.id;
        const key = this._computeTabKey(targetItem, viewId, null);
        const list = Array.isArray(this.formTabs) ? [...this.formTabs] : [];
        let tab = list.find(t => t.key === key);
        if (!tab) {
            tab = {
                key,
                $item: targetItem,
                viewId,
                view: viewHandler,
                nav: null,
                label: this._computeTabLabel(targetItem, viewHandler, null),
                icon: this._viewIconOf(viewHandler, targetItem),
                closable: list.length > 0,
            };
            list.push(tab);
            this.formTabs = list;
            if (!this.activeTabKey)
                this.activeTabKey = key;
        }
        return tab;
    },
    async _handleNavigationTarget(nav = {}, { isInitial = false } = {}) {
        const root = this._rootItem || this.$item;
        if (!root)
            return;
        const rootShort = root.short || root.path || '';
        const targetPath = String(nav?.targetClassPath || rootShort).replace(/\/+$/, '');
        let targetItem = root;
        if (targetPath && targetPath !== rootShort && typeof WORK?.get_item === 'function') {
            const loaded = await WORK.get_item(targetPath).catch(() => null);
            if (loaded)
                targetItem = loaded;
        }
        const isObjectAction = Boolean(nav?.view === 'objects/object' || nav?.create || nav?.id || nav?.copyFrom);
        if (this._appliedRole)
            targetItem.role = this._appliedRole;
        else
            await targetItem.ensureRole?.();

        if (this.hasClassTree)
            this.syncClassTreeToPath(targetItem.short || targetItem.path || targetPath);

        if (isObjectAction) {
            await this.ensureClassTab(targetItem);
            const clsLabel = targetItem.DATA?.label || targetItem.label || targetItem.id || targetPath.split('/').pop() || 'Объект';
            const fmtNew = globalThis.__workClassPicker?.formatNewObjectLabel || globalThis.WORK?.formatNewObjectLabel;
            const objLabel = nav.label || (nav.create ? (typeof fmtNew === 'function' ? fmtNew(clsLabel) : `Новый ${clsLabel.toLowerCase()}`) : '');
            const objNav = { ...nav, view: 'objects/object' };
            if (objLabel)
                objNav.label = objLabel;
            delete objNav.targetClassPath;
            await this.openInForm(targetItem, objNav, { skipEnsureCurrent: true });
        }
        else {
            const clsNav = nav?.view ? { ...nav } : null;
            if (clsNav)
                delete clsNav.targetClassPath;
            await this.openInForm(targetItem, clsNav, { skipEnsureCurrent: isInitial });
        }
    },
    async _applyRoleColor() {
        document.documentElement?.style?.removeProperty('--main-color');
    },
    _mountSeq: 0,
    formTabs: [],
    activeTabKey: '',
    get formTabItems() {
        void this.focusedStateVersion;
        const list = Array.isArray(this.formTabs) ? this.formTabs : [];
        return list.map((t, idx) => {
            const ctrl = t.control || this.controls[`${t.key}::${t.viewId}`];
            const isActive = t.key === this.activeTabKey;
            const isDirty = isActive
                ? Boolean(this.allowSave && this.isViewChanged)
                : Boolean(ctrl && typeof ctrl.isDirty === 'function' && ctrl.isDirty());
            return {
                key: t.key,
                label: t.label,
                title: t.label,
                icon: t.icon || 'icons:dashboard',
                closable: list.length > 1 && t.closable !== false,
                dirty: isDirty,
                _index: idx,
            };
        });
    },
    get formFocusedTabIndex() {
        const list = Array.isArray(this.formTabs) ? this.formTabs : [];
        return list.findIndex(t => t.key === this.activeTabKey);
    },
    _notifyParentDirty() {
        if (typeof window === 'undefined' || window.parent === window)
            return;
        try {
            const anyDirty = this.formTabItems.some(t => t.dirty) || Boolean(this.allowSave && this.isViewChanged);
            window.parent.postMessage({
                type: 'work:form-dirty',
                url: window.location.href,
                dirty: anyDirty,
            }, window.location.origin);
        }
        catch { /* ignore */ }
    },
    onFormTabSelect(e) {
        const idx = e?.detail?.index;
        const tab = Number.isInteger(idx) ? this.formTabs?.[idx] : null;
        if (tab)
            this.activateTab(tab);
    },
    onFormTabClose(e) {
        e?.preventDefault?.();
        const idx = e?.detail?.index;
        const tab = Number.isInteger(idx) ? this.formTabs?.[idx] : null;
        if (tab)
            this.closeTab(tab, e);
    },
    onFormTabsReorder(e) {
        const nextItems = e?.detail?.items;
        if (!Array.isArray(nextItems))
            return;
        const byKey = new Map((this.formTabs || []).map(t => [t.key, t]));
        const reordered = nextItems.map(it => byKey.get(it?.key)).filter(Boolean);
        if (reordered.length === (this.formTabs || []).length)
            this.formTabs = reordered;
    },
    async _closeTabSubset(pred) {
        const list = Array.isArray(this.formTabs) ? [...this.formTabs] : [];
        const targets = [];
        for (let i = 0; i < list.length; i++) {
            const t = list[i];
            if (t.closable === false)
                continue;
            if (pred(t, i))
                targets.push(t);
        }
        if (!targets.length)
            return;
        for (const t of targets) {
            const ctrl = t.control || this.controls[`${t.key}::${t.viewId}`];
            if (ctrl && typeof ctrl.isDirty === 'function' && ctrl.isDirty()) {
                if (typeof ctrl.confirmClose === 'function') {
                    const canClose = await ctrl.confirmClose();
                    if (!canClose)
                        return;
                }
            }
        }
        const removeKeys = new Set(targets.map(t => t.key));
        for (const t of targets) {
            for (const k of Object.keys(this.controls)) {
                if (k === t.key || k.startsWith(t.key + '::')) {
                    const c = this.controls[k];
                    if (c && this.contains(c))
                        this.removeChild(c);
                    delete this.controls[k];
                }
            }
        }
        const remaining = list.filter(t => !removeKeys.has(t.key));
        if (!remaining.length)
            return;
        this.formTabs = remaining;
        if (!remaining.some(t => t.key === this.activeTabKey)) {
            await this.activateTab(remaining[remaining.length - 1]);
        }
        this._notifyParentDirty();
    },
    async onFormCloseOthers(e) {
        e?.preventDefault?.();
        const keepKey = e?.detail?.item?.key || this.formTabs?.[e?.detail?.index]?.key;
        if (keepKey)
            await this._closeTabSubset(t => t.key !== keepKey);
    },
    async onFormCloseRight(e) {
        e?.preventDefault?.();
        const idx = e?.detail?.index;
        if (Number.isInteger(idx) && idx >= 0)
            await this._closeTabSubset((_, i) => i > idx);
    },
    _newObjSeq: 0,
    topMainToolItems: [],
    topFocusedToolItems: [],
    mainToolItems: [],
    focusedToolItems: [],
    hasSlottedToolbar: false,
    focusedStateVersion: 0,
    fallbackFocusedItem: null,
    get activeHasSettings() {
        void this.focusedStateVersion;
        return Boolean(this.view?.hasSettings || this.view?.DATA?.hasSettings || this.view_control?.hasSettings);
    },
    get isObjectViewActive() {
        return Boolean(this.view?.id === 'object' || this.view_control?.isObjectView);
    },
    get allowSave() {
        void this.focusedStateVersion;
        const vc = this.view_control;
        if (vc && typeof vc.allowSave === 'boolean')
            return vc.allowSave;
        const v = this.view;
        if (!v)
            return false;
        if (typeof v.DATA?.allowSave === 'boolean')
            return v.DATA.allowSave;
        return false;
    },
    get isViewChanged() {
        void this.focusedStateVersion;
        const vc = this.view_control;
        if (vc && typeof vc.isChanged === 'boolean')
            return vc.isChanged;
        if (vc && typeof vc.isDirty === 'function')
            return Boolean(vc.canSave !== false && vc.isDirty());
        return Boolean(this.currentItem?.isChanged);
    },
    get hasToolbar() {
        if (this.view?.allowTools === false || this.view?.DATA?.allowTools === false)
            return false;
        return Boolean(this.topMainToolItems?.length || this.topFocusedToolItems?.length || this.hasSlottedToolbar);
    },
    get hasTopArea() {
        return Boolean(this.showTabsBar || this.hasToolbar);
    },
    get hasFooter() {
        return Boolean(this.dialog || this.isObjectViewActive || this.focusedToolItems?.length);
    },
    _checkToolbarSlots() {
        const names = ['tool-left', 'tool-center', 'tool-right'];
        const slotted = names.some(name => {
            const slot = this.$?.(`slot[name="${name}"]`);
            return (slot?.assignedElements?.()?.length || 0) > 0;
        });
        const direct = Boolean(this.$?.('#formToolbar [data-toolbar-widget]'));
        this.hasSlottedToolbar = slotted || direct;
    },
    onToolsListChanged(prop, e) {
        this[prop] = e?.detail?.value || [];
        this.async(() => this._wakeBars(), 5);
    },
    _wakeBars() {
        for (const sel of ['#formHeader', '#formTabsBar', '#formToolbar', '#topMainTools', '#topFocusedTools', '#formFooter', '#focusedTools']) {
            const node = this.$?.(sel);
            if (node) {
                if (node[R]?.states)
                    node[R].states.sleep = false;
                node.render?.(true);
            }
        }
    },
    syncFromView(vc = this.view_control) {
        if (!vc)
            return;
        if (this.view_control && vc !== this.view_control && vc !== this.view_control?.activeControl)
            return;
        if (this.view_control && typeof this.view_control.refreshHeader === 'function')
            this.view_control.refreshHeader();
        this.fallbackFocusedItem = vc.fallbackFocusedItem || null;
        this.focusedItem = vc.$focusedItem !== undefined ? vc.$focusedItem : (vc.focusedItem || null);
        this.focusedStateVersion++;
        for (const [sel, isFocused] of [['#topMainTools', false], ['#topFocusedTools', true], ['#focusedTools', true]]) {
            const t = this.$?.(sel);
            if (t) {
                t.$item = this.currentItem;
                if (isFocused) {
                    t.fallbackItem = this.fallbackFocusedItem;
                    t.targetItem = this.focusedItem;
                }
                t.stateVersion = this.focusedStateVersion;
                t._scheduleSync?.();
            }
        }
        this.async(() => this._wakeBars(), 10);
        this._notifyParentDirty();
    },
    get $focusedItem() {
        return this.focusedItem;
    },
    set $focusedItem(n) {
        this.focusedItem = n;
    },
    focusedItem: {
        $def: null,
        set(n) {
            for (const sel of ['#topFocusedTools', '#focusedTools']) {
                const ft = this.$?.(sel);
                if (ft) {
                    ft.targetItem = n;
                    ft._scheduleSync?.();
                }
            }
            this.async(() => this._wakeBars(), 5);
        }
    },
    /** Роль формы — эффективная роль элемента (общая предпочитаемая + доступность). */
    get activeRole() {
        return this.currentItem?.role || '';
    },
    /** Роль для $observers: читает currentItem.role, меняется вместе с ней. */
    get itemRole() {
        return this.currentItem?.role;
    },
    $observers: {
        // смена роли (из формы, меню или другого окна): цвет страницы,
        // пересоздание представлений и перепроверка вида
        async _roleChanged(itemRole) {
            if (this._initializingItem)
                return;
            const cur = this.currentItem;
            if (!cur || !itemRole)
                return;
            if (this._appliedRoleItem === cur && this._appliedRole === itemRole)
                return;
            this._appliedRoleItem = cur;
            this._appliedRole = itemRole;
            this._applyRoleColor(cur, itemRole);
            // Сброс кэша представлений — каждое пересоздаётся заново,
            // чтобы перезагрузить логи и данные по новой роли
            for (const id in this.controls) {
                const el = this.controls[id];
                // remove() не вызываем: представление может затенять его
                // своим методом (как objects.remove — удаление объекта)
                if (el?.isConnected)
                    el.parentNode?.removeChild(el);
            }
            this.controls = {};
            this.view_control = undefined;
            // formViews пересчитается сам (зависимость от activeRole).
            if (this.view) {
                const id = this.view.id;
                this.view = undefined;
                this.view = await this.resolveView(id);
            }
        }
    },
    get _savePath() {
        return
    },
    modal: false,
    dialog: false,
    get isTop() {
        return window === top;
    },
    toggleFullscreen(e) {
        if (document.fullscreenElement) {
            document.exitFullscreen?.();
        }
        else {
            this.view_control?.requestFullscreen?.({ keyboardLock: 'browser' }).catch(e => console.error(e));
        }
    },
    async close(e) {
        if (this.$item?.isChanged) {
            const el = ODA.createElement('item-confirm', { $item: this.$item, message: 'Закрыть и ...' });
            const result = await WORK.showDialog(el, { $item: this.$item, allowClose: true, OK: null, BUTTONS: [{ label: 'Сохранить', icon: 'icons:save', success: true }, { label: 'Не сохранять', icon: 'icons:delete', error: true }] });
            switch (result) {
                case 1: { this.save(); } break;
                case 2: break;
                default: return;
            }
        }
        if (document.fullscreenElement) {
            await document.exitFullscreen?.();
        }
        this.parentElement?.fire('close', true);
        if (!this.modal)
            window.parent?.close(window);
    },
    saving: false,
    saveError: null,
    save(e) {
        if (this.saving) return;
        this.saveError = null;
        this.saving = true;
        this.async(async () => {
            try {
                if (this.view_control?.save) {
                    await this.view_control?.save();
                } else {
                    const saveParams = this.activeRole ? { role: this.activeRole } : {};
                    await this.$item.save(this.view_control?.body, saveParams);
                }
            }
            catch (err) {
                this.saveError = err;
            }
            finally {
                this.saving = false;
                this.syncFromView?.();
                this._wakeBars?.();
            }
        }, 100)
    },
    switchView(handler, e) {
        e?.stopPropagation?.();
        e?.preventDefault?.();
        if (this.view?.id === handler.id) return;
        if (this.host)
            this.host.view_name = handler.id;
        this.view = handler;
    },
    _viewIconOf(viewHandler, $item) {
        const map = {
            sheet: 'odant:grid',
            analysis: 'odant:grid',
            turnovers: 'odant:calendar',
            journal: 'odant:calendar',
            postings: 'icons:list',
            objects: 'odant:grid',
            object: 'icons:description',
            virtual: 'odant:grid',
            folder: 'fontawesome:r-folder-open',
            editor: 'icons:code',
            staff: 'icons:supervisor-account',
            messengers: 'communication:phonelink-ring',
            search: 'icons:search',
            chat: 'communication:forum',
            calendar: 'icons:event',
            email: 'communication:email',
        };
        const id = viewHandler?.id || '';
        const itemIcon = $item?.DATA?.icon || (typeof $item?.icon === 'string' ? $item.icon : '');
        if ((id === 'objects' || id === 'virtual') && itemIcon)
            return itemIcon;
        const dataIcon = viewHandler?.DATA?.icon;
        if (typeof dataIcon === 'string' && dataIcon)
            return dataIcon;
        if (map[id])
            return map[id];
        const rawIcon = viewHandler?.icon;
        if (typeof rawIcon === 'string' && rawIcon && !rawIcon.includes('folder'))
            return rawIcon;
        return itemIcon || 'icons:dashboard';
    },
    _computeTabKey($item, viewId, nav = null) {
        const short = $item?.short || $item?.path || '';
        if (viewId === 'object') {
            const objKey = nav?.id ? `id:${nav.id}` : nav?.copyFrom ? `copy:${nav.copyFrom}` : `new:${nav?._seq || (++this._newObjSeq)}`;
            if (nav && !nav.id && !nav.copyFrom && !nav._seq)
                nav._seq = Number(objKey.slice(4));
            return `${short}::object::${objKey}`;
        }
        return `${short}`;
    },
    _computeTabLabel($item, viewHandler, nav = null) {
        if (nav?.label)
            return String(nav.label);
        const code = ($item?.short || $item?.path || '').split('/').pop() || '';
        const dated = ($item instanceof CORE.$file || CORE?.$file?.parseDatedFileName?.(code))
            ? CORE?.$file?.formatDatedFileLabel?.($item?.id || code, $item?.DATA?.label)
            : '';
        if (dated)
            return dated;
        const rawLabel = $item?.DATA?.label || $item?.label || $item?.id || code || 'Форма';
        const isAcc = /^\d+(?:\.\d+)?$/.test(code);
        const itemTitle = (isAcc && code && !String(rawLabel).startsWith(code + ' ') && String(rawLabel) !== code)
            ? `${code} ${rawLabel}`
            : String(rawLabel);
        return itemTitle;
    },
    _ensureCurrentTab(viewHandler = this.view, nav = null) {
        const curItem = this.currentItem;
        if (!curItem || !viewHandler)
            return null;
        const viewId = viewHandler.id || '';
        const list = Array.isArray(this.formTabs) ? [...this.formTabs] : [];
        if (list.length === 0) {
            const key = this._computeTabKey(curItem, viewId, nav);
            const rootTab = {
                key,
                $item: curItem,
                viewId,
                view: viewHandler,
                nav: nav || null,
                label: this._computeTabLabel(curItem, viewHandler, nav),
                icon: this._viewIconOf(viewHandler, curItem),
                closable: false,
            };
            this.formTabs = [rootTab];
            this.activeTabKey = key;
            return rootTab;
        }
        let cur = list.find(t => t.key === this.activeTabKey);
        if (cur && cur.$item === curItem && cur.viewId !== 'object' && viewId !== 'object') {
            cur.viewId = viewId;
            cur.view = viewHandler;
            cur.icon = this._viewIconOf(viewHandler, curItem);
            this.formTabs = [...list];
        }
        return cur || list[0];
    },
    updateActiveTabLabel(newLabel) {
        if (!newLabel || !Array.isArray(this.formTabs))
            return;
        const list = [...this.formTabs];
        const cur = list.find(t => t.key === this.activeTabKey);
        if (cur && cur.label !== newLabel) {
            cur.label = String(newLabel);
            this.formTabs = list;
        }
    },
    async openInForm(targetItem, rawNav = null, opts = {}) {
        if (!targetItem)
            return;
        if (this._appliedRole && !targetItem.role)
            targetItem.role = this._appliedRole;
        await targetItem.ensureRole?.();
        const nav = rawNav && typeof rawNav === 'object' ? { ...rawNav } : {};
        if (nav.view === 'objects' && nav.id) {
            nav.view = 'objects/object';
        }
        if (nav.view && String(nav.view).includes('/') && !nav.subView) {
            const [, ...navSubParts] = String(nav.view).split('/').filter(Boolean);
            if (navSubParts.length)
                nav.subView = navSubParts.join('/');
        }
        // Сохраним позицию прокрутки ленты чата до изменения полосы вкладок (formTabs)
        const curRib = this.view_control?.$?.('form-chat')?.$?.('oda-chat')?.$?.('#ribbon');
        if (curRib && curRib.clientHeight > 0 && !curRib._wasHidden) {
            curRib._savedScrollTop = curRib.scrollTop;
            curRib._wasHidden = true;
        }
        // Зафиксируем текущую (начальную) вкладку перед открытием дочерней
        if (!opts?.skipEnsureCurrent && this.view)
            this._ensureCurrentTab(this.view);

        const targetViewName = nav.view || targetItem.form || '';
        const viewHandler = await this.resolveView(targetViewName, targetItem);
        if (!viewHandler)
            return;
        const viewId = viewHandler.id;
        const key = this._computeTabKey(targetItem, viewId, nav);
        const list = Array.isArray(this.formTabs) ? [...this.formTabs] : [];
        let tab = list.find(t => t.key === key);
        if (!tab) {
            tab = {
                key,
                $item: targetItem,
                viewId,
                view: viewHandler,
                nav,
                label: this._computeTabLabel(targetItem, viewHandler, nav),
                icon: this._viewIconOf(viewHandler, targetItem),
                closable: list.length > 0,
            };
            list.push(tab);
            this.formTabs = list;
        }
        else {
            tab.nav = nav;
            tab.viewId = viewId;
            tab.view = viewHandler;
            tab.icon = this._viewIconOf(viewHandler, targetItem);
            if (nav.label)
                tab.label = String(nav.label);
            this.formTabs = list;
        }
        await this.activateTab(tab, Object.keys(nav).length ? nav : null);
    },
    async activateTab(tab, explicitNav = null) {
        if (!tab || !tab.$item)
            return;
        if (this.activeTabKey && tab.key !== this.activeTabKey && this.view_control && this.view_control !== tab.control) {
            const curRib = this.view_control?.$?.('form-chat')?.$?.('oda-chat')?.$?.('#ribbon');
            if (curRib && curRib.clientHeight > 0 && !curRib._wasHidden) {
                curRib._savedScrollTop = curRib.scrollTop;
                curRib._wasHidden = true;
            }
        }
        this.activeTabKey = tab.key;
        this.activeItem = tab.$item;
        if (this.hasClassTree) {
            const tabShort = tab.$item?.short || tab.$item?.path || '';
            if (tabShort)
                this.syncClassTreeToPath(tabShort);
        }
        const viewHandler = tab.view || await this.resolveView(tab.viewId, tab.$item);
        if (!viewHandler)
            return;
        tab.view = viewHandler;
        tab.viewId = viewHandler.id;
        tab.icon = this._viewIconOf(viewHandler, tab.$item);
        if (explicitNav)
            this._pendingNav = explicitNav;
        if (this.view === viewHandler) {
            await this._mountActiveView(viewHandler);
        }
        else {
            this.view = viewHandler;
        }
    },
    async closeTab(tab, e) {
        e?.stopPropagation?.();
        const list = Array.isArray(this.formTabs) ? [...this.formTabs] : [];
        const idx = list.findIndex(t => t.key === tab?.key);
        if (idx < 0 || list.length <= 1)
            return;
        const targetTab = list[idx];
        const ctrl = targetTab.control || this.controls[`${targetTab.key}::${targetTab.viewId}`];
        if (ctrl && typeof ctrl.isDirty === 'function' && ctrl.isDirty()) {
            if (typeof ctrl.confirmClose === 'function') {
                const canClose = await ctrl.confirmClose();
                if (!canClose)
                    return;
            }
        }
        if (ctrl && this.contains(ctrl))
            this.removeChild(ctrl);
        for (const k of Object.keys(this.controls)) {
            if (k === targetTab.key || k.startsWith(targetTab.key + '::')) {
                const c = this.controls[k];
                if (c && this.contains(c))
                    this.removeChild(c);
                delete this.controls[k];
            }
        }
        list.splice(idx, 1);
        this.formTabs = list;
        if (this.activeTabKey === targetTab.key && list.length) {
            const nextTab = list[Math.max(0, idx - 1)];
            await this.activateTab(nextTab);
        }
        this._notifyParentDirty();
    },
    async closeAllTabs(e) {
        e?.preventDefault?.();
        e?.stopPropagation?.();
        await this._closeTabSubset(() => true);
    },
    async closeActiveTab(reloadPrevious = false) {
        const list = Array.isArray(this.formTabs) ? [...this.formTabs] : [];
        const idx = list.findIndex(t => t.key === this.activeTabKey);
        if (idx <= 0)
            return;
        const targetTab = list[idx];
        for (const k of Object.keys(this.controls)) {
            if (k === targetTab.key || k.startsWith(targetTab.key + '::')) {
                const c = this.controls[k];
                if (c && this.contains(c))
                    this.removeChild(c);
                delete this.controls[k];
            }
        }
        list.splice(idx, 1);
        this.formTabs = list;
        const nextTab = list[Math.max(0, idx - 1)];
        if (nextTab) {
            await this.activateTab(nextTab);
            if (reloadPrevious && nextTab.control && typeof nextTab.control.reload === 'function') {
                await nextTab.control.reload();
            }
        }
        this._notifyParentDirty();
    },
    async reloadSiblingLists() {
        const list = Array.isArray(this.formTabs) ? this.formTabs : [];
        for (const t of list) {
            if (t.key !== this.activeTabKey && t.control && typeof t.control.reload === 'function') {
                await t.control.reload();
            }
        }
    },
    async onObjectOk() {
        const vc = this.view_control;
        if (!vc)
            return;
        if (typeof vc.saveAndClose === 'function') {
            await vc.saveAndClose();
            return;
        }
        if (typeof vc.save === 'function') {
            const ok = await vc.save();
            if (!ok)
                return;
        }
        await this.closeActiveTab(true);
    },
    async onObjectClose() {
        const list = Array.isArray(this.formTabs) ? this.formTabs : [];
        const cur = list.find(t => t.key === this.activeTabKey);
        if (cur && cur.closable) {
            await this.closeTab(cur);
            return;
        }
        await this.close();
    },
    ok(e) {
        alert('ok')
    },
    cancel(e) {
        alert('cancel')
    },
    controls: {},
    async _mountActiveView(n) {
        if (!n) return;
        const seq = ++this._mountSeq;
        this._captureCurrentViewPeriod();
        const curItem = this.currentItem;
        const rawNav = this._pendingNav || this._takeNav(curItem?.short || curItem?.path);
        const nav = this._withFormPeriod(rawNav);
        const curTab = this._ensureCurrentTab(n, rawNav);
        const tabItem = curTab?.$item || curItem;
        const cacheKey = `${curTab?.key || (tabItem?.short || '')}::${n.id}`;
        let el = this.controls[cacheKey];

        const showOnlyMainChild = (keepEl) => {
            for (const ch of [...this.children]) {
                if (ch.getAttribute?.('slot') === 'main' && ch !== keepEl) {
                    if (!ch.hidden && ch.style.display !== 'none') {
                        const rib = ch.$?.('form-chat')?.$?.('oda-chat')?.$?.('#ribbon');
                        if (rib && rib.clientHeight > 0 && !rib._wasHidden) {
                            rib._savedScrollTop = rib.scrollTop;
                            rib._wasHidden = true;
                        }
                    }
                    ch.hidden = true;
                    ch.style.display = 'none';
                }
            }
            if (keepEl && keepEl.getAttribute?.('slot') === 'main') {
                keepEl.hidden = false;
                keepEl.style.display = '';
                const rib = keepEl.$?.('form-chat')?.$?.('oda-chat')?.$?.('#ribbon');
                if (rib && typeof rib.restoreScrollPosition === 'function')
                    rib.restoreScrollPosition();
            }
        };

        let isNewEl = false;
        if (!el) {
            const mod = await n.importView();
            if (seq !== this._mountSeq || this.view !== n)
                return;
            el = this.controls[cacheKey];
            if (!el) {
                isNewEl = true;
                if (mod && mod.is) {
                    if (!customElements.get(mod.is)) {
                        console.error(`[work-form] вид '${n.id}' не зарегистрирован как <${mod.is}>`);
                        return;
                    }
                    el = ODA.createComponent(mod.is, { $item: tabItem, $context: tabItem, slot: 'main', $handler: n });
                }
                else if (n.layout || n.DATA?.layout || (Array.isArray(n.DATA?.items) && n.DATA.items.length)) {
                    el = ODA.createComponent('work-subview-container', {
                        subViewPath: nav?.subView || '',
                        _initialNav: nav || null,
                        layout: n.layout || n.DATA?.layout || 'sidebar',
                        role: this.activeRole,
                        depth: 0,
                        slot: 'main',
                        $handler: n,
                        $item: tabItem,
                        $context: tabItem,
                    });
                }
                else {
                    return;
                }
                el.setAttribute('slot', 'main');
                el.$form = this;
                if (nav) {
                    el._initialNav = nav;
                    this._pendingNav = null;
                    if (typeof el._applyNavFields === 'function') {
                        try { el._applyNavFields(nav); } catch { /* ignore */ }
                    }
                }
                this.controls[cacheKey] = el;
            }
            if (!el.isConnected)
                this.appendChild(el);
            showOnlyMainChild(el);
        }
        else {
            if (!el.isConnected)
                this.appendChild(el);
            showOnlyMainChild(el);
        }
        el.$form = this;
        if (curTab) {
            curTab.control = el;
            curTab.viewId = n.id;
            curTab.view = n;
            curTab.icon = this._viewIconOf(n, tabItem);
        }
        for (const oldSlotEl of [
            ...this.querySelectorAll('[slot="tool-left"], [slot="tool-center"], [slot="tool-right"], [slot="footer-left"]'),
            ...(this.$?.('#formToolbar')?.querySelectorAll?.('[data-toolbar-widget]') || []),
        ]) {
            if (oldSlotEl._ownerView && oldSlotEl._ownerView !== el)
                oldSlotEl.remove();
        }
        this.saveError = null;
        this.focusedToolItems = [];
        this.topMainToolItems = [];
        this.topFocusedToolItems = [];
        this.view_control = el;
        if (el[R]?.states)
            el[R].states.sleep = false;
        if (isNewEl)
            el.render?.(true);
        if (n.allowTools !== false && n.DATA?.allowTools !== false)
            el.mountToolbarSlots?.(this);
        this._checkToolbarSlots();
        this.syncFromView(el);
        this._wakeBars();
        if (this.host)
            this.host.view_name = n.id;
        if (rawNav && this._pendingNav === rawNav && el._attachedDone && typeof el?.applyNav === 'function') {
            this._pendingNav = null;
            Promise.resolve(el.applyNav(nav)).catch(err => console.error(err));
        }
        else if (!isNewEl && this.formPeriod && el._attachedDone && typeof el?.syncFormPeriod === 'function') {
            Promise.resolve(el.syncFormPeriod(this.formPeriod)).catch(err => console.error(err));
        }
        try {
            const exp = window.top?.explorer || window.parent?.explorer;
            const cons = exp?.$?.('#consultant') || exp?.$?.('item-consultant');
            if (cons) {
                const ctx = this.buildConsultantContext();
                cons.activeFormContext = ctx;
                cons.activeFormSummary = ctx;
            }
        } catch { /* ignore */ }
    },
    view: {
        async set(n) {
            await this._mountActiveView(n);
        }
    },
    $listeners: {
        fullscreenchange(e) {
            if (document.fullscreenElement !== this) {
                this.fullScreen = false;
            }
        }
    }
});

ODA({
    is: 'call-users-list',
    template: /*html*/`
    <style>
        :host {
            @apply --vertical;
            width: min(420px, 92vw);
            max-height: min(460px, 70vh);
            overflow: hidden;
            background: var(--content-background, #ffffff);
            color: var(--content-color, #0f172a);
            box-sizing: border-box;
        }
        .search-wrap {
            display: flex;
            align-items: center;
            gap: 8px;
            margin: 10px 12px 6px;
            padding: 6px 10px;
            border-radius: 10px;
            border: 1px solid var(--border-color, #cbd5e1);
            background: var(--subtle-background, #f8fafc);
            flex-shrink: 0;
        }
        .search-wrap input {
            flex: 1 1 auto;
            min-width: 0;
            border: none;
            outline: none;
            background: transparent;
            color: inherit;
            font: inherit;
            font-size: 13.5px;
        }
        .bar-meta {
            display: flex;
            align-items: center;
            justify-content: space-between;
            padding: 2px 14px 6px;
            font-size: 12px;
            color: var(--muted-color, #64748b);
            flex-shrink: 0;
        }
        .toggle-all {
            border: none;
            background: transparent;
            color: var(--accent-color, #2563eb);
            font: inherit;
            font-size: 12px;
            font-weight: 600;
            cursor: pointer;
            padding: 2px 4px;
            border-radius: 6px;
        }
        .toggle-all:hover {
            background: color-mix(in oklch, var(--accent-color, #2563eb) 10%, transparent);
        }
        .users-box {
            @apply --vertical;
            flex: 1 1 auto;
            min-height: 120px;
            overflow-y: auto;
            gap: 4px;
            padding: 4px 12px 12px;
            box-sizing: border-box;
        }
        .user-row {
            display: flex;
            align-items: center;
            gap: 10px;
            padding: 8px 10px;
            border-radius: 10px;
            border: 1px solid transparent;
            cursor: pointer;
            user-select: none;
            transition: background-color 0.15s ease, border-color 0.15s ease;
        }
        .user-row:hover {
            background: var(--subtle-background, rgba(148, 163, 184, 0.12));
        }
        .user-row[selected] {
            background: color-mix(in oklch, var(--accent-color, #2563eb) 10%, transparent);
            border-color: color-mix(in oklch, var(--accent-color, #2563eb) 40%, transparent);
        }
        .avatar-wrap {
            position: relative;
            flex-shrink: 0;
            width: 36px;
            height: 36px;
            display: flex;
            align-items: center;
            justify-content: center;
        }
        .online-dot {
            position: absolute;
            right: -1px;
            bottom: -1px;
            width: 10px;
            height: 10px;
            border-radius: 50%;
            background: #22c55e;
            border: 2px solid var(--content-background, #ffffff);
            box-sizing: border-box;
        }
        .user-info {
            flex: 1 1 auto;
            min-width: 0;
            display: flex;
            flex-direction: column;
            gap: 1px;
        }
        .user-name {
            font-size: 13.5px;
            font-weight: 600;
            white-space: nowrap;
            overflow: hidden;
            text-overflow: ellipsis;
        }
        .user-sub {
            font-size: 11.5px;
            color: var(--muted-color, #64748b);
            white-space: nowrap;
            overflow: hidden;
            text-overflow: ellipsis;
        }
        .check-ic {
            flex-shrink: 0;
            color: var(--muted-color, #94a3b8);
        }
        .user-row[selected] .check-ic {
            color: var(--accent-color, #2563eb);
        }
        .empty-msg {
            padding: 28px 12px;
            text-align: center;
            font-size: 13px;
            color: var(--muted-color, #64748b);
        }
    </style>
    <div class="wrap" style="display:flex;flex-direction:column;flex:1;min-height:0;overflow:hidden;">
        <div ~if="users?.length" class="search-wrap">
            <oda-icon icon="carbon:search" :icon-size="15" style="opacity: 0.6;"></oda-icon>
            <input type="search" ::value="filterVal" placeholder="Поиск сотрудника…">
        </div>
        <div ~if="users?.length > 1" class="bar-meta">
            <span>Выбрано: {{selectedUsers.length}} из {{users.length}}</span>
            <button type="button" class="toggle-all" @tap="toggleAll()">
                {{selectedUsers.length === users.length ? 'Снять выбор' : 'Выбрать всех'}}
            </button>
        </div>
        <div ~if="users?.length" class="users-box">
            <div class="user-row" ~for="filteredUsers" @tap="select_user($for.item)" :selected="isSelected($for.item)">
                <div class="avatar-wrap">
                    <oda-icon round :icon="$for.item.icon || 'icons:account-circle'" :icon-size="36" :style="'background:' + ($for.item.iconColor || 'transparent') + ';color:white;fill:white;'"></oda-icon>
                    <span ~if="$for.item.online" class="online-dot" title="В сети"></span>
                </div>
                <div class="user-info">
                    <span class="user-name">{{$for.item.label || $for.item.DATA?.label || $for.item.id}}</span>
                    <span ~if="$for.item.email || $for.item.DATA?.email" class="user-sub">{{$for.item.email || $for.item.DATA?.email}}</span>
                </div>
                <oda-icon class="check-ic" :icon="isSelected($for.item) ? 'icons:check-box' : 'icons:check-box-outline-blank'" :icon-size="20"></oda-icon>
            </div>
            <div ~if="filteredUsers.length === 0" class="empty-msg">Никого не найдено</div>
        </div>
        <div ~if="!users" class="empty-msg">Загрузка списка…</div>
        <div ~if="users?.length === 0" class="empty-msg">Нет доступных собеседников</div>
    </div>
    `,
    users: [],
    filterVal: '',
    get filteredUsers() {
        const list = Array.isArray(this.users) ? this.users : [];
        const q = String(this.filterVal || '').trim().toLowerCase();
        if (!q)
            return list;
        return list.filter(u => {
            const lbl = String(u?.label || u?.DATA?.label || '').toLowerCase();
            const eml = String(u?.email || u?.DATA?.email || '').toLowerCase();
            const id = String(u?.id || '').toLowerCase();
            return lbl.includes(q) || eml.includes(q) || id.includes(q);
        });
    },
    selectedUsers: [],
    getIndex($user) {
        return this.selectedUsers.findIndex(u => u.id === $user.id);
    },
    isSelected($user) {
        return this.getIndex($user) > -1;
    },
    select_user($user) {
        const idx = this.getIndex($user);
        const next = [...this.selectedUsers];
        if (idx > -1)
            next.splice(idx, 1);
        else
            next.push($user);
        this.selectedUsers = next;
        this.fire('changed');
    },
    toggleAll() {
        const list = Array.isArray(this.users) ? this.users : [];
        this.selectedUsers = this.selectedUsers.length === list.length ? [] : [...list];
        this.fire('changed');
    }
});