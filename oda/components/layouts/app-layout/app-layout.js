ODA({is: 'oda-app-layout', imports: 'oda//splitter, oda//button',
    template: /*html*/`
        <style>
            :host {
                @apply --vertical;
                @apply --flex;
                overflow: hidden;
            }
            .main {
                overflow: hidden;
                justify-content: space-around;
                min-height: 0;
            }
            .print-flow {
                min-height: 0;
            }
            ::slotted(*) {
                @apply --flex;
                min-height: 0;
            }
            .title {
                transition: margin-top 0.3s ease-in-out;
                align-items: center;
            }
            @media print {
                :host, .main, .print-flow, ::slotted(*) {
                    overflow: visible !important;
                    height: auto !important;
                    max-height: none !important;
                }
            }
        </style>
        <div id="appHeader" class="pe-no-print top title">
            <slot name="header" class="vertical"></slot>
        </div>
        <div class="print-flow" vertical flex style="overflow: hidden;" ~style="styleZoom">
            <slot name="top" class="pe-no-print vertical no-flex"></slot>
            <div class="print-flow" horizontal flex style="overflow: hidden;">
                <app-layout-drawer id="left-drawer" class="pe-no-print" align="left" :hide-tabs="hideLeftTabs" :buttons="left_buttons" @focused-index-changed="_onFocusedIndexChanged">
                    <slot name="left-title" class="pe-no-print" slot="title"></slot>
                    <slot name="left-panel" class="pe-no-print"></slot>
                </app-layout-drawer>
                <div class="main vertical flex" @mousewheel>
                    <slot name="main-top" class="pe-no-print vertical no-flex"></slot>
                    <slot name="main" class="print-flow vertical flex" style="overflow: hidden; z-index: 0"></slot>

                </div>
                <app-layout-drawer id="right-drawer" class="pe-no-print" align="right" :hide-tabs="hideRightTabs" :buttons="right_buttons" @focused-index-changed="_onFocusedIndexChanged">
                    <slot name="right-title" class="pe-no-print" slot="title"></slot>
                    <slot name="right-panel" class="pe-no-print"></slot>
                </app-layout-drawer>
            </div>
            <slot name="bottom" class="pe-no-print vertical no-flex" style="overflow: visible;"></slot>
        </div>
        <slot name="footer" class="pe-no-print vertical no-flex" style="overflow: visible;"></slot>
    `,
    get left_drawer() {
        return this.$('#left-drawer')
    },
    get right_drawer() {
        return this.$('#right-drawer')
    },
    allowZoom: false,
    get styleZoom() {
        if (!this.allowZoom)
            return '';

        return `zoom: ${this.zoom}%;`;
    },
    zoom: {
        $def: 100,
        $save: true
    },
    _onMousewheel(e) {
        if (!this.allowZoom || !e.ctrlKey)
            return;

        e.stopPropagation();
        e.preventDefault();

        // e.deltaY кратна 100
        // приведение к кратному 10 для изменение за шаг на 10%
        const zoom = this.zoom - (e.deltaY / 10);
        if (zoom > 10) {
            this.zoom = zoom;
        }
        else { // т.к. результат при zoom = 0 и zoom = 1 одинаковый
            this.zoom = 10;
        }
        this.async(() => {
            this.fire('resize');
        }, 100)
    },
    get __drawers() {
        return this.$$('app-layout-drawer');
    },
    get appHeader() {
        return this.$('#appHeader');
    },
    $keyBindings: {
        async "ctrl+p"(e) {
            e.stopPropagation();
            e.preventDefault();
            const el = this.$('slot[name=main]').assignedElements()[0];
            if (el?.print)
                el.print();
            else
                print();
        }
    },
    get mobile() {
        return ODA.states.mobileMode;
    },
    left_buttons: [],
    right_buttons: [],
    hideLeftTabs: false,
    hideRightTabs: false,
    $listeners: {
        resize() {
            this.mobile = undefined;
        }
    },
    _onFocusedIndexChanged(e) {

    }
});

ODA({is: 'app-layout-toolbar',
    template: /*html*/`
        <style>
            :host {
                @apply --no-flex;
                @apply --horizontal;
                align-items: center;
            }
            ::slotted(.raised) {
                 @apply --raised;
            }
            .raised {
                @apply --raised;
            }
        </style>
        <slot :name="name+'-left'" class="horizontal no-flex" style="justify-content: flex-start; min-width: 1px;"></slot>
        <slot :name="name+'-center'" class="horizontal flex" style="justify-content: center;"></slot>
        <slot :name="name+'-right'" class="horizontal no-flex" style="justify-content: flex-end; flex-shrink: 0;"></slot>
    `,
    get name() {
        return this.slot;
    }
});

ODA({is: 'app-layout-drawer',
    template: /*html*/`
        <style>
            :host {
                max-width: 100%;
                min-height: 0;
                @apply --no-flex;
                @apply --content;
                position: relative;
                @apply --horizontal;
                transition: opacity ease-in-out .5s, transform ease-in-out .2s;
                flex-direction: row{{align === 'right'?'-reverse':''}};
                border-color: var(--border-color);
                width: {{(mobile && !closed)?'100%':'auto'}};
            }
            .drawer {
                height: 100%;
                position: relative;
                overflow: hidden;
                z-index: 1;
                width: {{mobile ? '100%' : (!closed ? (width + 'px'): 'auto')}} !important;
                max-width: 100%;
                flex-direction: {{!!mobile ? 'column' : (align === 'right') ? 'row-reverse' : 'row'}} !important;
            }

            slotted(:not([focused])) {
                display: none;
            }
            :host([hidden]) { /* todo: должно работать от глобального стиля */
                display: none !important;
            }
            :host .title-label {
                line-height: 2em;
                padding: 0 8px;
                align-self: center;
                text-overflow: ellipsis;
                overflow: hidden;
                white-space: nowrap;
            }
            .back {
                position: absolute;
                top: 0px;
                {{align === 'right' ? 'right: 0px;' : 'left: 0px;'}}
                z-index: 100;
                margin: 8px;
            }
        </style>

        <div :vertical="mobile" :horizontal="!mobile" ~show="(!mobile && showTabs) || !closed" class="drawer" flex>
            <app-tabs ~if="showTabs" accent-invert no-flex :buttons :items :horizontal="mobile" ::focused-index></app-tabs>
            <div horizontal header flex style="overflow: hidden; min-height: 0; min-width: 0;">
                <div flex vertical style="overflow: hidden; min-height: 0; min-width: 0;" ~show="!closed">
                    <slot name="title" horizontal></slot>
                    <slot id="slot" @slotchange="_onSlotchange" flex vertical style="min-height: 0; min-width: 0; overflow: hidden;"></slot>
                </div>
            </div>
        </div>
        <oda-splitter ~if="!mobile && !closed" ::width right :reverse @touchstart.stop></oda-splitter>
        <oda-button info round icon-size="32" shadow class='back' ~if="mobile && closed && showTabs" @tap="closed = false" :rotate="align === 'right'? 180: 0" icon="icons:arrow-back" title="Навигация"></oda-button>
    `,
    get mobile() {
        return this.host.mobile;
    },
    get showTabs() {
        return !this.hideTabs || (this.items?.length > 1);
    },
    closed: {
        $def: false,
        $save: true
    },
    buttons: [],
    focusedIndex: {
        $def: 0,
        $save: true,
        set(n) {
            this._persistActiveTab(n);
            this.updateControls();
            const tabs = this.$?.('app-tabs');
            if (tabs && tabs.focusedIndex !== n)
                tabs.focusedIndex = n;
        }
    },
    _tabStorageKey() {
        return 'work.drawer.tab:' + (this._savePath || this.align || 'left');
    },
    _ctrlIdentity(ctrl, idx) {
        if (!ctrl)
            return String(idx ?? 0);
        return String(ctrl.$item?.path || ctrl.$item?.short || ctrl.id || ctrl.getAttribute?.('label') || ctrl.label || idx || 0);
    },
    _persistActiveTab(idx = this.focusedIndex) {
        if (typeof localStorage === 'undefined')
            return;
        const ctrl = this.controls?.[idx];
        if (!ctrl)
            return;
        try {
            localStorage.setItem(this._tabStorageKey(), JSON.stringify({
                index: idx,
                key: this._ctrlIdentity(ctrl, idx),
            }));
        }
        catch { /* ignore */ }
    },
    _restoreActiveTab() {
        const list = this.controls || [];
        if (!list.length)
            return 0;
        if (typeof localStorage !== 'undefined') {
            try {
                const raw = localStorage.getItem(this._tabStorageKey());
                if (raw) {
                    const saved = JSON.parse(raw);
                    if (saved?.key) {
                        const byKey = list.findIndex((c, i) => this._ctrlIdentity(c, i) === saved.key);
                        return byKey >= 0 ? byKey : 0;
                    }
                    if (typeof saved?.index === 'number' && saved.index >= 0 && saved.index < list.length)
                        return saved.index;
                }
            }
            catch { /* ignore */ }
        }
        const tabsIdx = this.$('app-tabs')?.focusedIndex;
        if (typeof tabsIdx === 'number' && tabsIdx >= 0 && tabsIdx < list.length)
            return tabsIdx;
        return 0;
    },
    selectControl(matchFn) {
        const list = this.controls || [];
        const idx = typeof matchFn === 'function' ? list.findIndex(matchFn) : Number(matchFn);
        if (idx >= 0 && idx < list.length) {
            this.closed = false;
            this.focusedIndex = idx;
            const tabs = this.$?.('app-tabs');
            if (tabs)
                tabs.focusedIndex = idx;
            this._persistActiveTab(idx);
            this.updateControls();
            return list[idx];
        }
        return null;
    },

    get reverse() {
        return this.align === 'right';
    },
    get $saveKey() {
        return this.align;
    },
    _itemsSnapshot() {
        return this.controls?.map((el, i) => {
            const item = {};
            item.label = el.getAttribute?.('label') || el.label || '';
            item.icon = el.getAttribute?.('icon') || el.icon || '';
            item.title = el.getAttribute?.('title') || el.title || item.label || '';
            return item;
        }) || []
    },
    get items() {
        return this._itemsSnapshot();
    },
    /** Перечитать подписи вкладок после асинхронной загрузки деревьев (label/icon становятся известны позже первого рендера). */
    _refreshTabsItems() {
        const tabs = this.$?.('app-tabs');
        if (tabs)
            tabs.items = this._itemsSnapshot();
    },
    controls: {
        set() {
            this.updateControls();
        }
    },
    $public: {
        align: {
            $def: 'left',
            $list: ['left', 'right'],
        },
        hideTabs: {
            $def: false,
            $type: Boolean,
        },
        width: {
            $def: 340,
            $save: true
        },
        hidden: {
            $def: false,
            get() {
                return !this.items.length;
            }
        }
    },
    /**
     * Порядок панелей (вкладок) в колонке задаётся атрибутом `order`.
     * Раньше он совпадал с порядком в slot, а тот зависит от того, что успело
     * отрендериться раньше (синхронный шаблон или асинхронный ~for) — вкладки
     * «прыгали» между запусками. Сортировка стабильная: элементы без order
     * остаются в исходном порядке.
     */
    _sorted_controls(list) {
        const rank = (el) => {
            const n = Number(el?.getAttribute?.('order'));
            return Number.isFinite(n) ? n : 0;
        };
        return [...(list || [])].sort((a, b) => rank(a) - rank(b));
    },
    _onSlotchange(e) {
        const assigned = e.target.host === this
            ? (e.target.assignedNodes()[0]?.assignedNodes?.() || [])
            : e.target.assignedNodes();
        this._readyHandlers ??= new Map();
        const assignedSet = new Set(assigned || []);
        for (const [ctrl, fn] of [...this._readyHandlers.entries()]) {
            if (assignedSet.has(ctrl))
                continue;
            ctrl.removeEventListener?.('item-ready', fn);
            this._readyHandlers.delete(ctrl);
        }
        for (const ctrl of assigned || []) {
            if (!ctrl || this._readyHandlers.has(ctrl))
                continue;
            const fn = () => this._refreshTabsItems();
            this._readyHandlers.set(ctrl, fn);
            ctrl.addEventListener?.('item-ready', fn);
        }
        this.controls = this._sorted_controls(assigned);
        if (this.controls.length) {
            const idx = this._restoreActiveTab();
            this._restoredTab = true;
            const tabs = this.$('app-tabs');
            if (tabs)
                tabs.focusedIndex = idx;
            this.focusedIndex = idx;
            this.updateControls();
        }
    },
    updateControls() {
        queueMicrotask(() => {
            this.controls?.forEach((ctrl, i) => {
                const isActive = this.focusedIndex === i;
                ctrl.hidden = !isActive;
                if (isActive && typeof ctrl.onShow === 'function')
                    ctrl.onShow();
            });
        });
    }
});
ODA({is: 'app-tabs',
    template:/* html */`
        <style>
            :host {
                @apply --vertical;
                align-items: center;
                box-sizing: border-box;
                padding: 6px 4px;
                gap: 4px;
                min-width: 52px;
                width: 52px;
                height: 100%;
                min-height: 0;
                font-size: x-small;
                order: {{mobile?1:0}};
                user-select: none;
            }
            :host([horizontal]) {
                flex-direction: row;
                width: 100%;
                height: auto;
                min-width: 0;
                padding: 4px 8px calc(4px + var(--safe-bottom, 0px));
                overflow-x: auto;
                overflow-y: hidden;
                gap: 4px;
            }
            .nav-list {
                display: flex;
                flex-direction: column;
                align-items: center;
                gap: 4px;
                width: 100%;
                flex: 0 1 auto;
                min-height: 0;
                overflow-y: auto;
                overflow-x: hidden;
                scrollbar-width: none;
            }
            .nav-list::-webkit-scrollbar {
                display: none;
            }
            .nav-list[horizontal] {
                flex-direction: row;
                width: auto;
                overflow-y: hidden;
                overflow-x: auto;
            }
            .nav-list oda-button {
                border-radius: 10px !important;
                min-width: 44px;
                max-width: 44px;
                min-height: 44px;
                padding: 4px 2px !important;
                box-sizing: border-box;
                flex-shrink: 0;
                transition: background 140ms ease, transform 120ms ease, box-shadow 140ms ease;
            }
            .nav-list oda-button:not([light]):hover {
                background: color-mix(in oklch, var(--accent-back) 14%, transparent);
            }
            .nav-list oda-button[light] {
                font-weight: 700;
                box-shadow: 0 2px 6px var(--shadow-color);
            }
            .tab-action-btn {
                margin: 4px;
                flex-shrink: 0;
                overflow: visible;
                text-overflow: ellipsis;
            }
        </style>
        <div class="nav-list" :horizontal="mobile">
            <oda-button :label="$for.item.label" :title="$for.item.title || $for.item.label" :light="focusedIndex === $for?.index" ~for="items" ~props="$for.item" icon-pos="top" style="min-width: 44px; max-width: 44px; font-size: xx-small;" @tap="setIndex($for.index)"></oda-button>
        </div>
        <div flex></div>
        <span class="tab-action-btn" ~is="$for.item.is || 'oda-button'" ~for="buttons" ~props="$for.item" @tap="$for.item.click?.($event)"></span>
    `,
    get mobile() {
        return this.host.mobile
    },
    focusedIndex: {
        $def: 0,
        $save: true,
    },
    items: [],
    buttons: [],
    setIndex(idx) {
        if (idx === this.focusedIndex) {
            this.$pdp.closed = !this.$pdp.closed;
        }
        else {
            this.$pdp.closed = false;
            this.focusedIndex = idx;
            this.$pdp.focusedIndex = idx;
            this.$pdp._persistActiveTab?.(idx);
        }
    }
});