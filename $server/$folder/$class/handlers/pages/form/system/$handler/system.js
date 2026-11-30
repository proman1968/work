function cloneProto(raw) {
    const proto = Object.defineProperties(
        Object.create(Object.getPrototypeOf(raw)),
        Object.getOwnPropertyDescriptors(raw)
    );
    if (Array.isArray(raw.extends))
        proto.extends = [...raw.extends];
    if (Array.isArray(raw.imports))
        proto.imports = [...raw.imports];
    return proto;
}

async function regTab(tag, raw) {
    if (!customElements.get(tag) && !ODA.telemetry?.[tag]) {
        const proto = cloneProto(raw);
        proto.is = tag;
        await ODA(proto);
    }
    await ODA.waitReg?.(tag);
}

export default {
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
            .sys-sidebar {
                @apply --vertical;
                width: 224px;
                flex-shrink: 0;
                padding: 12px 10px;
                gap: 4px;
                border-right: 1px solid var(--subtle-border, var(--border-color));
                background: var(--subtle-background, #f8fafc);
                overflow-y: auto;
            }
            .sys-sep {
                height: 1px;
                margin: 6px 8px;
                background: var(--subtle-border, var(--border-color));
                opacity: 0.7;
            }
            .sys-tab {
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
            .sys-tab:hover {
                background: color-mix(in srgb, var(--accent-color, #2563eb) 6%, transparent);
            }
            .sys-tab.active {
                background: color-mix(in srgb, var(--accent-color, #2563eb) 10%, var(--content-background, #ffffff));
                color: var(--accent-color, #2563eb);
                border-color: color-mix(in srgb, var(--accent-color, #2563eb) 55%, transparent);
                font-weight: 600;
            }
            .sys-body {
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
                .sys-sidebar {
                    width: 100%;
                    flex-direction: row;
                    align-items: center;
                    overflow-x: auto;
                    overflow-y: hidden;
                    border-right: none;
                    border-bottom: 1px solid var(--subtle-border, var(--border-color));
                    padding: 6px 8px;
                    gap: 6px;
                    box-sizing: border-box;
                }
                .sys-sep {
                    width: 1px;
                    height: 22px;
                    margin: 0 2px;
                    flex-shrink: 0;
                }
                .sys-tab {
                    width: auto;
                    white-space: nowrap;
                    flex-shrink: 0;
                    padding: 7px 11px;
                }
            }
        </style>

        <div ~if="isBossDenied" class="denied-msg" style="padding:28px 24px;color:var(--muted-color);font-size:14px;">
            Раздел «Система» доступен только руководителю подразделения (BOSS).
        </div>

        <nav ~if="!isBossDenied && tabs.length" class="sys-sidebar" aria-label="Разделы системы">
            <div ~for="mainTabs" style="display:contents;">
                <button type="button" class="sys-tab"
                    ~class="{ active: currentTabId === $for.item.id }"
                    @tap="selectTab($for.item.id)">
                    <oda-icon :icon="$for.item.icon" icon-size="16"></oda-icon>
                    <span>{{$for.item.label}}</span>
                </button>
            </div>
            <div class="sys-sep" ~if="mainTabs.length && infraTabs.length"></div>
            <div ~for="infraTabs" style="display:contents;">
                <button type="button" class="sys-tab"
                    ~class="{ active: currentTabId === $for.item.id }"
                    @tap="selectTab($for.item.id)">
                    <oda-icon :icon="$for.item.icon" icon-size="16"></oda-icon>
                    <span>{{$for.item.label}}</span>
                </button>
            </div>
        </nav>

        <div ~if="!isBossDenied" class="sys-body" id="tabBody"></div>
    `,
    activeTab: '',
    pendingPlace: '',
    isBossDenied: false,
    tabs: [],
    $item: {
        $def: null,
        set(n) {
            if (n)
                this._onItemChange(n);
        }
    },
    async attached() {
        if (this.$item)
            await this._onItemChange(this.$item);
    },
    async _onItemChange(item) {
        await this._checkBoss(item);
        if (this.isBossDenied)
            return;
        await this._loadTabs(item);
        await this._mountActiveTab();
    },
    async _checkBoss(item) {
        try {
            if (WORK?.DEV_MODE) {
                this.isBossDenied = false;
                return;
            }
            const ok = Boolean(await (item.isBoss ?? item.isAdmin));
            this.isBossDenied = !ok;
        }
        catch {
            this.isBossDenied = true;
        }
    },
    async _loadTabs(item) {
        const seq = (this._loadSeq = (this._loadSeq || 0) + 1);
        try {
            const role = this.$form?.activeRole || 'BOSS';
            const root = typeof item?.fetch === 'function'
                ? await item.fetch('handlers', { path: '/pages/form/system/$handler/tabs', role }).catch(() => null)
                : null;
            if (seq !== this._loadSeq)
                return;
            const raw = Array.isArray(root?.items) ? root.items : [];
            const visible = raw.filter(t => t && (t.type === '$handler' || !t.type) && t.usable !== false && t.allowUse !== false);
            visible.sort((a, b) => (a.order ?? a.DATA?.order ?? 99) - (b.order ?? b.DATA?.order ?? 99));
            const handlers = new Map();
            const list = [];
            for (const t of visible) {
                const d = t?.DATA || t || {};
                const id = String(t?.id || d.id || '');
                if (!id)
                    continue;
                handlers.set(id, t);
                list.push({
                    id,
                    label: String(d.label || (typeof t?.label === 'string' ? t.label : '') || id),
                    icon: String(d.icon || (typeof t?.icon === 'string' ? t.icon : '') || 'icons:settings'),
                    group: String(d.group || (typeof t?.group === 'string' ? t.group : '') || 'main'),
                    tag: String(d.tag || (typeof t?.tag === 'string' ? t.tag : '') || ('system-tab-' + id)),
                    importUrl: typeof t?.importView === 'function'
                        ? ''
                        : String(d.importUrl || (typeof t?.importUrl === 'string' ? t.importUrl : '') || ''),
                });
            }
            this._tabHandlers = handlers;
            this.tabs = list;
        }
        catch {
            if (seq === this._loadSeq)
                this.tabs = [];
        }
    },
    get mainTabs() {
        return (this.tabs || []).filter(t => t.group !== 'infra');
    },
    get infraTabs() {
        return (this.tabs || []).filter(t => t.group === 'infra');
    },
    get currentTab() {
        const list = this.tabs || [];
        return list.find(t => t.id === this.activeTab) || list[0] || null;
    },
    get currentTabId() {
        return this.currentTab?.id || '';
    },
    async selectTab(id) {
        this.activeTab = id;
        await this._mountActiveTab();
    },
    async _mountActiveTab() {
        const tab = this.currentTab;
        if (!tab || !this.$item || this.isBossDenied)
            return;
        const seq = (this._mountSeq = (this._mountSeq || 0) + 1);
        let body = this.$('#tabBody');
        for (let i = 0; !body && i < 10; i++) {
            await new Promise(r => setTimeout(r, 15));
            body = this.$('#tabBody');
        }
        if (!body || seq !== this._mountSeq)
            return;

        const tag = tab.tag;
        const handler = this._tabHandlers?.get(tab.id) || null;
        if (!customElements.get(tag)) {
            if (typeof handler?.importView === 'function')
                await handler.importView(tag);
            else if (tab.importUrl) {
                const mod = await import(tab.importUrl);
                if (mod?.default)
                    await regTab(tag, mod.default);
            }
            await ODA.waitReg?.(tag);
            if (seq !== this._mountSeq || this.currentTab?.id !== tab.id)
                return;
        }
        if (!customElements.get(tag)) {
            console.error(`[form/system] вкладка '${tab.id}' не зарегистрирована как <${tag}>`);
            return;
        }

        this._tabControls ??= {};
        const key = `${tab.id}::${tag}`;
        let el = this._tabControls[key];
        let isNew = false;
        if (!el) {
            isNew = true;
            const props = { $item: this.$item, $handler: handler };
            if (this.pendingPlace)
                props.focusedTrail = this.pendingPlace;
            el = ODA.createComponent(tag, props);
            el.setAttribute('flex', '');
            el.style.flex = '1';
            this._tabControls[key] = el;
        }
        if (!el.isConnected || el.parentElement !== body)
            body.appendChild(el);
        for (const ch of [...body.children]) {
            const active = ch === el;
            ch.hidden = !active;
            ch.style.display = active ? '' : 'none';
        }
        if (!isNew) {
            el.$handler = handler;
            el.$item = this.$item;
            if (this.pendingPlace && 'focusedTrail' in el)
                el.focusedTrail = this.pendingPlace;
        }
    },
    async applyNav(nav = {}) {
        if (nav.place) {
            this.pendingPlace = String(nav.place);
            for (const el of Object.values(this._tabControls || {})) {
                if (el && 'focusedTrail' in el)
                    el.focusedTrail = this.pendingPlace;
            }
        }
        if (nav.tab) {
            if (nav.tab === 'search' && this.$item && typeof window?.execute === 'function') {
                window.execute(this.$item, { view: 'search', ...(nav.q ? { q: nav.q } : {}) });
                return;
            }
            const tabMap = { folder: 'files', editor: 'requisites', provider: 'ai', trainer: 'ai', mcp: 'mcp' };
            const tabId = tabMap[nav.tab] || String(nav.tab);
            await this.selectTab(tabId);
        }
    },
};
