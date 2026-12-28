import { isLinkNode } from '/~/lib/tree/link-nodes.js';

const VERSION_CHECK_INTERVAL_MS = 10 * 60_000;

async function waitServerRestart() {
    const probe = async () => {
        try {
            const res = await fetch(window.location.origin, { method: 'HEAD', cache: 'no-store' });
            return Boolean(res);
        }
        catch {
            return false;
        }
    };
    const until = async (wantUp, tries, delay) => {
        for (let i = 0; i < tries; i++) {
            if (await probe() === wantUp)
                return true;
            await new Promise(r => setTimeout(r, delay));
        }
        return false;
    };
    await until(false, 150, 200);
    if (!await until(true, 600, 500))
        throw new Error('Сервер не поднялся — проверьте work-restart.log и обновите страницу вручную');
}

function getWorkVersionStore() {
    const host = globalThis.WORK || globalThis;
    if (host.__workVersionStore)
        return host.__workVersionStore;
    const store = {
        state: null,
        busyLabel: '',
        error: '',
        events: new EventTarget(),
        _rootItem: null,
        _timer: null,
        _inFlight: null,
        _lastFetchAt: 0,
        _visBound: false,
        emit() {
            this.events.dispatchEvent(new Event('change'));
        },
        setBusy(label) {
            this.busyLabel = label || '';
            this.emit();
        },
        ensureStarted(item) {
            if (!item || typeof item.fetch !== 'function')
                return;
            const changedItem = this._rootItem !== item;
            this._rootItem = item;
            if (changedItem || !this.state)
                this.refresh(item, { check: false });
            if (!this._timer) {
                this._timer = setInterval(() => {
                    if (this._rootItem)
                        this.refresh(this._rootItem, { check: false });
                }, VERSION_CHECK_INTERVAL_MS);
            }
            if (!this._visBound && typeof document !== 'undefined') {
                this._visBound = true;
                document.addEventListener('visibilitychange', () => {
                    if (document.visibilityState === 'visible' && this._rootItem && (Date.now() - this._lastFetchAt) >= VERSION_CHECK_INTERVAL_MS)
                        this.refresh(this._rootItem, { check: false });
                });
            }
        },
        async refresh(item, { check = false } = {}) {
            if (!item || typeof item.fetch !== 'function')
                return this.state;
            if (this._inFlight && !check)
                return this._inFlight;
            const req = (async () => {
                try {
                    const res = await item.fetch('version_status', check ? { check: 1 } : {});
                    if (res && typeof res === 'object' && res.runningVersion) {
                        this.state = res;
                        this.error = res.checkError || '';
                        this._lastFetchAt = Date.now();
                        this.emit();
                    }
                    return this.state;
                }
                catch (err) {
                    this.error = String(err?.message || err);
                    this.emit();
                    return this.state;
                }
                finally {
                    if (this._inFlight === req)
                        this._inFlight = null;
                }
            })();
            if (!check)
                this._inFlight = req;
            return req;
        },
    };
    host.__workVersionStore = store;
    return store;
}

export default {
    imports: '~/lib//icon, ~/lib//users',
    extends: 'item-icon',
    template: /*html*/`
        <style>
            :host{
                text-align: initial;
                @apply --horizontal;
                overflow: hidden;
                @apply --flex;
                padding: 2px;
            }
            :host([compact]){
                padding: 0;
                align-items: center;
            }
            :host([compact]) label{
                padding: 0 4px;
            }
            :host([compact]) .icon{
                scale: 1;
            }
            .node-subtitle{
                font-size: 11px;
                color: var(--muted-color);
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
                padding: 0 4px;
                line-height: 1.2;
            }
            :host([root-section]) .icon{
                scale: 1;
                color: var(--muted-color);
                filter: grayscale(1);
            }
            :host([root-section]) label{
                color: var(--muted-color);
                font-weight: 600;
            }
            .tree-count{
                @apply --no-flex;
                font-size: 11px;
                font-weight: 600;
                line-height: 1.25;
                padding: 1px 6px;
                margin-left: 4px;
                border-radius: 999px;
                background: var(--subtle-background);
                color: var(--muted-color);
                align-self: center;
                white-space: nowrap;
                user-select: none;
            }
            .tree-count.in-category{
                background: var(--hover-background);
                color: inherit;
                opacity: 1;
            }
            label{
                text-overflow: ellipsis;
                overflow: hidden;
                white-space: nowrap !important;
                cursor: inherit;
                padding: 2px 4px;
            }
            label.link{
                text-decoration: underline;
                font-weight: normal;
            }
            label.virtual{
                color: var(--accent-color);
                font-style: italic;
            }
            label.ai-inactive{
                opacity: 0.48;
            }
            label.transit-only{
                opacity: 0.72;
                cursor: default;
            }
            label.node-disabled,
            label.user-disabled{
                text-decoration: line-through;
                opacity: 0.48;
            }
            .self-badge{
                @apply --no-flex;
                font-size: 11px;
                font-weight: 700;
                line-height: 1.25;
                padding: 1px 6px;
                margin: 0 4px 0 2px;
                border-radius: 6px;
                background: var(--accent-soft);
                color: var(--accent-color);
                align-self: center;
                white-space: nowrap;
                user-select: none;
            }
            .status-dot{
                @apply --no-flex;
                width: 7px;
                height: 7px;
                border-radius: 50%;
                margin: 0 2px 0 6px;
                align-self: center;
            }
            .status-dot.green{
                background: var(--success-color);
                box-shadow: 0 0 4px color-mix(in oklch, var(--success-color) 55%, transparent);
            }
            .status-dot.yellow{
                background: var(--warning-color);
                box-shadow: 0 0 4px color-mix(in oklch, var(--warning-color) 50%, transparent);
            }
            .status-dot.red{
                background: var(--error-color);
                box-shadow: 0 0 4px color-mix(in oklch, var(--error-color) 60%, transparent);
            }
            .status-dot.gray{
                background: var(--muted-color);
                opacity: 0.65;
            }
            .virt-badge{
                @apply --no-flex;
                font-size: 10px;
                line-height: 1.2;
                padding: 1px 4px;
                margin-right: 2px;
                border-radius: 4px;
                background: var(--accent-soft);
                color: var(--accent-color);
                align-self: center;
            }
            .stat{
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
                font-size: xx-small;
                margin: 0px 4px;
            }
            div{
                overflow: hidden;
            }
            .icon{
                /* аватар пользователя показываем в полный размер (48px), остальные иконки — мельче */
                scale: {{isStructureLike || isUser ? 1 : .82}};
                transition: scale .2s;
            }
            .size{
                @apply --content;
                @apply --raised;
                @apply --bold;
                @apply --no-flex;
                border-radius: 8px;
                right: 0px;
                font-size: x-small;
                font-family: monospace;
                padding: 2px 4px;
                white-space: nowrap;
                align-self: center;
            }
            .history-time{
                @apply --no-flex;
                font-size: xx-small;
                opacity: .55;
                margin-left: 6px;
                white-space: nowrap;
                align-self: center;
            }
            .obj-count{
                @apply --no-flex;
                font-size: 12px;
                font-weight: 700;
                padding: 0 6px;
                white-space: nowrap;
                align-self: center;
                opacity: .85;
            }
            .unread-badge{
                @apply --no-flex;
                aspect-ratio: 1/2;
                height: 18px;
                padding: 0 5px;
                border-radius: 999px;
                background: var(--accent-color);
                color: var(--accent-back);
                font-size: 11px;
                font-weight: 700;
                line-height: 18px;
                text-align: center;
                align-self: center;
                margin-right: 4px;
            }
            .work-ver{
                @apply --no-flex;
                font-size: 11px;
                font-family: monospace;
                line-height: 1.25;
                padding: 2px 7px;
                margin-left: 6px;
                border-radius: 999px;
                border: 1px solid var(--subtle-border);
                background: var(--subtle-background);
                color: var(--muted-color);
                white-space: nowrap;
                align-self: center;
                user-select: none;
            }
            .work-ver.clickable{
                cursor: pointer;
            }
            .work-ver.clickable:hover{
                filter: brightness(0.95);
            }
            .work-ver.has-update{
                border-color: color-mix(in oklch, var(--success-color) 45%, transparent);
                background: var(--success-soft);
                color: var(--success-color);
                font-weight: 700;
            }
            .work-ver.busy{
                opacity: .75;
                cursor: wait;
            }
        </style>
        <div horizontal flex style="align-items: center; min-width: 0; width: 100%;">
            <div vertical flex :style="suffixInline ? 'min-width:0;flex:0 1 auto;' : 'min-width:0;'">
                <div horizontal flex style="min-width: 0; align-items: center;">
                    <span class="self-badge" ~if="showSelfBadge" title="Текущий пользователь">Моё</span>
                    <label flex style="min-width: 0;" :style="labelColorStyle" :bold="$item instanceof CORE.$class && !isLink && !compact" ~class="{link: isLink, virtual: isVirtual, 'ai-inactive': isStatusDimmed, 'transit-only': isTransitOnly, 'node-disabled': isNodeDisabled, 'user-disabled': isUserDisabled}" :title="nodeTooltip" ~show="!hideLabel">{{labelText}}</label>
                    <span class="virt-badge" ~if="isVirtual && !compact" title="Виртуальный справочник">вирт.</span>
                    <span class="history-time" ~if="historyTime && !compact" ~show="!hideLabel">{{historyTime}}</span>
                </div>
                <span class="node-subtitle" ~if="subtitle && !hideLabel" :title="subtitle">{{subtitle}}</span>
            </div>
            <span class="work-ver" ~if="showWorkVersion && !compact"
                ~class="{ 'has-update': workVersionHasUpdate, clickable: workVersionClickable, busy: workVersionBusy }"
                :title="workVersionTitle"
                @tap.stop="onWorkVersionTap($event)">{{workVersionText}}</span>
            <span class="work-ver" ~if="showPluginVersion && !compact"
                ~class="{ 'has-update': pluginHasUpdate, clickable: pluginVersionClickable, busy: pluginVersionBusy }"
                :title="pluginVersionTitle"
                @tap.stop="onPluginVersionTap($event)">{{pluginVersionText}}</span>
            <span class="unread-badge" ~if="unreadCount > 0 && !compact">{{unreadCount > 99 ? '99+' : unreadCount}}</span>
            <span class="obj-count" ~if="objectCount && !compact">{{objectCount}}</span>
            <span class="tree-count" ~if="treeChildCount > 0 && !compact" ~class="{ 'in-category': Boolean($item?.isCategoryGroup) }">{{treeChildCount}}</span>
            <span class="size" ~if="showSize && !compact && !($item instanceof CORE.$class)" ~show="$item?.size">{{$item?.size}}</span>
            <span class="status-dot" ~if="hasStatusDot && !compact" ~class="statusDotColor" :title="statusDotReason"></span>
            <slot></slot>
        </div>
    `,
    compact: {
        $def: false,
        $attr: true,
        $type: Boolean,
    },
    rootSection: {
        $def: false,
        $attr: true,
        $type: Boolean,
    },
    childCount: -1,
    _customSubtitle: '',
    subtitle: {
        get() {
            if (this.rootSection)
                return '';
            if (this._customSubtitle)
                return this._customSubtitle;
            if (this.compact || this.hideLabel)
                return '';
            const it = this.$item;
            if (!it || this.isLink)
                return '';
            it.__version;
            if (this.isUser && this.treeUserMode) {
                if (this.isUserDisabled)
                    return 'Отключён';
                const isOn = Boolean(it.DATA?.online ?? (('online' in Object(it)) ? it.online : false));
                if (isOn) {
                    const tabs = Number(it.DATA?.onlineTabs ?? (('onlineTabs' in Object(it)) ? it.onlineTabs : 0) ?? 0);
                    if (tabs > 0) {
                        const word = (tabs % 10 === 1 && tabs % 100 !== 11)
                            ? 'вкладка'
                            : ([2, 3, 4].includes(tabs % 10) && ![12, 13, 14].includes(tabs % 100) ? 'вкладки' : 'вкладок');
                        return `Онлайн · ${tabs} ${word}`;
                    }
                    return 'Онлайн';
                }
                const lastSeen = Number(it.DATA?.lastSeen ?? (('lastSeen' in Object(it)) ? it.lastSeen : 0) ?? 0);
                if (lastSeen > 0) {
                    const diffMin = Math.floor((Date.now() - lastSeen) / 60_000);
                    if (diffMin < 1)
                        return 'Был в сети только что';
                    if (diffMin < 60)
                        return `Был ${diffMin} мин назад`;
                    const d = new Date(lastSeen);
                    const now = new Date();
                    const hhmm = d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
                    const sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
                    if (sameDay)
                        return `Был сегодня в ${hhmm}`;
                    const yest = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
                    const isYest = d.getFullYear() === yest.getFullYear() && d.getMonth() === yest.getMonth() && d.getDate() === yest.getDate();
                    if (isYest)
                        return `Был вчера в ${hhmm}`;
                    return `Был ${d.toLocaleDateString('ru-RU')} ${hhmm}`;
                }
                return 'Не заходил';
            }
            if (this.isStructureLike || it.DATA?.iconSize === 'large' || it.DATA?.treeSubtitle)
                return String(it.DATA?.treeSubtitle || '').trim();
            return '';
        },
        set(v) {
            this._customSubtitle = String(v ?? '');
        },
    },
    get treeChildCount() {
        const it = this.$item;
        if (!it || this.isLink)
            return 0;
        if (it.isCategoryGroup)
            return Array.isArray(it.items) ? it.items.length : (Number(it.DATA?.treeChildCount) || 0);
        if (this.rootSection) {
            if (typeof this.childCount === 'number' && this.childCount >= 0)
                return this.childCount;
            it.__version;
            const c = it.DATA?.treeChildCount;
            if (typeof c === 'number' && c >= 0)
                return c;
            const symR = globalThis.R || Symbol.for('R');
            const cached = it[symR]?.cache?.items;
            if (Array.isArray(cached))
                return cached.filter(x => !x?.isCategoryGroup).length;
        }
        return 0;
    },
    labelPrefix: '',
    get labelText() {
        const base = this.label || '';
        return this.labelPrefix ? `${this.labelPrefix}${base}` : base;
    },
    showSize: false,
    treeUserMode: false,
    _pluginUpdateState: null,
    pluginVersionBusy: false,
    get isPluginVersionNode() {
        const it = this.$item;
        if (!it || this.isLink)
            return false;
        return it.type === '$plugin' || it.type === '$module';
    },
    get showPluginVersion() {
        if (!this.isPluginVersionNode)
            return false;
        this.$item?.__version;
        const d = this.$item?.DATA;
        if (d?.ownData?.ancestor)
            return false;
        const hasVer = d?.version !== undefined && d?.version !== null && d?.version !== '';
        const hasMpVer = d?.marketplace?.version !== undefined && d?.marketplace?.version !== null && d?.marketplace?.version !== '';
        return Boolean(hasVer || hasMpVer || d?.marketplace?.moduleId);
    },
    get pluginCurrentVersion() {
        this.$item?.__version;
        const d = this.$item?.DATA;
        const v = (d?.version !== undefined && d?.version !== null && d?.version !== '')
            ? d.version
            : (d?.marketplace?.version ?? 0);
        return String(v);
    },
    get pluginUpdateInfo() {
        this.$item?.__version;
        return this._pluginUpdateState || this.$item?.DATA?.pluginUpdate || null;
    },
    get pluginHasUpdate() {
        return Boolean(this.pluginUpdateInfo?.hasUpdate);
    },
    get pluginIsMarketplaceLinked() {
        const d = this.$item?.DATA || {};
        const mp = d.marketplace;
        if (mp && mp.source === 'authored')
            return false;
        return Boolean((mp && mp.moduleId) || d.marketplaceCheckable);
    },
    get pluginVersionClickable() {
        return this.showPluginVersion && this.pluginIsMarketplaceLinked && !this.pluginVersionBusy;
    },
    get pluginVersionText() {
        const cur = this.pluginCurrentVersion;
        if (this.pluginHasUpdate && this.pluginUpdateInfo?.latestVersion)
            return `v${cur} → ${this.pluginUpdateInfo.latestVersion}`;
        return `v${cur}`;
    },
    get pluginVersionTitle() {
        if (!this.pluginIsMarketplaceLinked)
            return `Версия плагина: v${this.pluginCurrentVersion}`;
        if (this.pluginHasUpdate)
            return `Доступна новая версия v${this.pluginUpdateInfo?.latestVersion} в маркетплейсе — нажмите для обновления`;
        return `Версия v${this.pluginCurrentVersion} — нажмите, чтобы проверить обновления в маркетплейсе`;
    },
    async onPluginVersionTap(e) {
        e?.stopPropagation?.();
        if (!this.pluginVersionClickable || !this.$item)
            return;
        this.pluginVersionBusy = true;
        try {
            if (!this.pluginHasUpdate) {
                const res = await this.$item.fetch('marketplace_check_version');
                if (res && typeof res === 'object') {
                    this._pluginUpdateState = res;
                }
                return;
            }
            const isBoss = Boolean(globalThis.WORK?.DEV_MODE || await Promise.resolve(this.$item.isBoss).catch(() => false) || await Promise.resolve(globalThis.WORK?.isBoss).catch(() => false));
            if (!isBoss) {
                WORK.showAlert?.('Обновление плагина доступно только боссу.') || alert('Обновление плагина доступно только боссу.');
                return;
            }
            const latest = this.pluginUpdateInfo?.latestVersion || '';
            if (!confirm(`Обновить плагин «${this.label}» до версии v${latest} из маркетплейса?`))
                return;
            const upd = await this.$item.fetch('marketplace_self_update', { timeoutMs: 0 });
            if (upd?.ok) {
                this._pluginUpdateState = null;
                this.$item.reset?.();
            }
        }
        catch (err) {
            alert(err?.message || String(err));
        }
        finally {
            this.pluginVersionBusy = false;
        }
    },
    get showSelfBadge() {
        return Boolean(this.treeUserMode && this.isSelfUser);
    },
    get isNodeDisabled() {
        const it = this.$item;
        if (!it || this.isLink)
            return false;
        it.__version;
        const d = it.DATA;
        return Boolean(d?.disabled === true || d?.enabled === false || d?.blocked === true || d?.parentDisabled === true || d?.systemBlocked === true);
    },
    get isUserDisabled() {
        if (!this.treeUserMode || !this.isUser)
            return false;
        return this.isNodeDisabled;
    },
    get isAllowUseFalse() {
        const it = this.$item;
        if (!it || this.isLink)
            return false;
        it.__version;
        return it.DATA?.allowUse === false || it.allowUse === false;
    },
    get objectCount() {
        const it = this.$item;
        if (!it)
            return '';
        const c = isLinkNode(it) ? it.objectCount : (it.DATA?.objects ? it.DATA?.objectCount : undefined);
        return (typeof c === 'number' && c > 0) ? c.toLocaleString('ru-RU') : '';
    },
    get nodeColor() {
        const it = this.$item;
        if (!it || !this.treeMarking || this.isExplorer || this.hasAttribute?.('is-explorer') || this.isUser || this.rootSection)
            return '';
        it.__version;
        return String(it.DATA?.color || (('color' in Object(it)) ? it.color : '') || '').trim();
    },
    fill: {
        $def: '',
        get() {
            if (!this.treeMarking || this.isExplorer || this.hasAttribute?.('is-explorer') || this.rootSection)
                return '';
            const it = this.$item;
            if (!it || this.isUser)
                return '';
            it.__version;
            return it.DATA?.color || it.DATA?.iconFill || (('color' in Object(it)) ? it.color : '') || (('iconFill' in Object(it)) ? it.iconFill : '') || '';
        }
    },
    get labelColorStyle() {
        const c = this.nodeColor;
        return c ? `color: ${c};` : '';
    },
    get isTransitOnly() {
        return this.$item?.DATA?.transitOnly === true;
    },
    get isVirtual() {
        return this.$item?.type === '$virtual';
    },
    get hasStatusDot() {
        const it = this.$item;
        if (!it || this.isLink)
            return false;
        const t = it.type;
        return t === '$plugin' || t === '$module' || t === '$provider' || t === '$ai';
    },
    get statusDotColor() {
        if (!this.hasStatusDot)
            return '';
        this.$item.__version;
        if (this.isAllowUseFalse && !this.isNodeDisabled)
            return 'gray';
        const st = this.$item?.moduleStatus ?? this.$item?.DATA?.moduleStatus;
        if (st === 'green' || st === 'yellow' || st === 'red' || st === 'gray')
            return st;
        // Fallback для старых данных без moduleStatus
        const ai = this.$item?.aiActive ?? this.$item?.DATA?.aiActive;
        if (ai === true)
            return 'green';
        if (ai === false)
            return (this.$item?.DATA?.disabled === true || this.$item?.DATA?.enabled === false) ? 'yellow' : 'gray';
        if (this.$item?.DATA?.disabled === true || this.$item?.DATA?.enabled === false || this.$item?.DATA?.systemBlocked === true || this.$item?.DATA?.parentDisabled === true)
            return 'yellow';
        return 'green';
    },
    get isStatusDimmed() {
        const it = this.$item;
        if (!it || this.isLink)
            return false;
        if (this.treeUserMode && this.isUser)
            return false;
        it.__version;
        if (this.isNodeDisabled)
            return true;
        if (this.isAllowUseFalse)
            return true;
        if (!this.hasStatusDot)
            return false;
        const c = this.statusDotColor;
        return c === 'gray' || c === 'yellow';
    },
    get statusDotReason() {
        if (!this.hasStatusDot)
            return '';
        this.$item.__version;
        const r = this.$item?.moduleStatusReason || this.$item?.DATA?.moduleStatusReason
            || this.$item?.DATA?.allowUseReason
            || this.$item?.aiStatusReason || this.$item?.DATA?.aiStatusReason;
        if (r)
            return String(r);
        const c = this.statusDotColor;
        if (c === 'green') return 'Активен';
        if (c === 'yellow') return 'Настроено, но отключено';
        if (c === 'red') return 'Нет связи';
        return 'Не настроено';
    },
    get nodeTooltip() {
        if (this.isLink)
            return this.$item?.path;
        const mp = this.$item?.DATA?.marketplace;
        const saleNote = mp?.forSale === true ? ` · В продаже (${Number(mp.price) || 100} ₽)` : '';
        if (this.isNodeDisabled)
            return `${this.label} — отключён${saleNote}`;
        if (this.isAllowUseFalse) {
            const reason = this.$item?.DATA?.allowUseReason || this.$item?.DATA?.moduleStatusReason || 'Не настроено';
            return `${this.label} — ${reason}${saleNote}`;
        }
        if (this.hasStatusDot && this.statusDotReason)
            return `${this.label} — ${this.statusDotReason}${saleNote}`;
        if (this.showSelfBadge)
            return `Моё — ${this.label}`;
        return `${this.label}${saleNote}`;
    },
    get isStructureLike() {
        const it = this.$item;
        if (!it || this.isLink)
            return false;
        const sz = it.DATA?.iconSize;
        if (sz)
            return sz === 'large';
        return Boolean(it.DATA?.isStructure && !it.DATA?.isUser && !it.DATA?.isRole);
    },
    // пользователи в строке дерева не показываются (шум и запросы на каждую строку); свойство оставлено для совместимости биндов
    showUsers: false,
    hideLabel: false,
    hideHistoryTime: false,
    get historyTime() {
        if (this.hideHistoryTime)
            return '';
        const path = this.$item?.path;
        if (!path || !String(path).includes('/history/'))
            return '';
        if (CORE.$file?.parseDatedFileName?.(this.$item?.id || path))
            return '';
        const parse = CORE.$file?.parseHistoryEntryPath || this.$item?.constructor?.parseHistoryEntryPath;
        if (typeof parse !== 'function')
            return '';
        return parse.call(CORE.$file || this.$item.constructor, path)?.dateTime || '';
    },
    /** Узел-ссылка рабочего места — только через isLinkNode (см. link-nodes.js):
     * прямое чтение `$item.isLink` у настоящих элементов дёргает `_onEmpty`. */
    get isLink() {
        return isLinkNode(this.$item);
    },
    get status(){
        if(this.isLink)
            return '';
        if(this.$item.constructor === CORE.$class)
            return this.$item.status;
        return ''
    },
    get isFileItem() {
        const it = this.$item;
        if (!it)
            return false;
        return Boolean((typeof CORE !== 'undefined' && CORE.$file && it instanceof CORE.$file) || it.type === '$file');
    },
    get icon() {
        if (this.rawNames && !this.isFileItem) {
            const it = this.$item;
            const isType = Boolean(it?.isType ?? String(it?.id || '')[0] === '$');
            const expanded = Boolean(it?.expanded);
            if (expanded)
                return isType ? 'fontawesome:s-folder-open' : 'fontawesome:r-folder-open';
            return isType ? 'fontawesome:s-folder' : 'fontawesome:r-folder';
        }
        return this.$item?.icon || this.default || 'files:file';
    },
    label: {
        get() {
            if (this._customLabel != null && this._customLabel !== '')
                return this._customLabel;
            if (this.rawNames)
                return this.$item?.id || this.$item?.label || '';
            // Датированный файл (время.пользователь.ext, в т.ч. снимок истории) — человекочитаемая
            // подпись «дата · пользователь» вместо сырого id; модель $file.label остаётся сырым id.
            // Только чистый кэш-форматтер: fetch/реактивные чтения внутри геттера каждого узла дерева
            // на реальных данных дают лавину инвалидаций и вешают поток.
            if (this.isFileItem) {
                // Читаемый label узла из серверного info (DATA.label) приоритетнее сырого id:
                // что является лейблом, решает сам узел (напр. title задачи) — клиент расширений не знает.
                const srvLabel = String(this.$item?.DATA?.label || '').trim();
                if (srvLabel && srvLabel !== this.$item?.id)
                    return srvLabel;
                // Фолбэк для дат-файлов (время.пользователь.ext) без серверного читаемого label.
                const dated = CORE.$file?.formatDatedFileLabelCached?.(this.$item?.id, this.$item?.DATA?.label);
                if (dated)
                    return dated;
            }
            return this.$item?.label;
        },
        set(n) {
            this._customLabel = n;
        }
    },
    last:{
        $def: 0,
        $save: true,
    },
    get $saveKey(){
        return this.$item?.short;
    },
    set expanded(n){
        if(this.$item){
            this.$item.expanded = n;
        }
    },
    _customIconSize: null,
    get iconSize() {
        const custom = Number(this._customIconSize);
        if (Number.isFinite(custom) && custom > 0)
            return custom;
        if (this.compact)
            return 20;
        if (this.rootSection)
            return 22;
        if (this.isLink)
            return 24;
        const sz = this.$item?.DATA?.iconSize;
        if (sz === 'large')
            return 48;
        if (sz === 'medium')
            return 32;
        if (sz === 'small')
            return 24;
        return 24;
    },
    set iconSize(v) {
        const n = Number(v);
        this._customIconSize = (Number.isFinite(n) && n > 0) ? n : null;
    },
    showStatus: false,
    isExplorer: false,
    /** Цветная маркировка узла (color) применяется только в строках дерева; вне дерева (шапка, крошки, поповеры) — нейтральный цвет. */
    treeMarking: {
        $def: false,
        $attr: true,
        $type: Boolean,
    },
    rawNames: {
        $def: false,
        $attr: true,
        $type: Boolean,
    },
    hideWorkVersion: {
        $def: false,
        $attr: true,
        $type: Boolean,
    },
    suffixInline: {
        $def: false,
        $attr: true,
        $type: Boolean,
    },
    _unreadVer: 0,
    _workVerTick: 0,
    attached() {
        if (!this._onChatUnreadEvt && globalThis.WORK) {
            globalThis.WORK.chatEvents ??= new EventTarget();
            this._onChatUnreadEvt = () => { this._unreadVer++; };
            globalThis.WORK.chatEvents.addEventListener('chat:message', this._onChatUnreadEvt);
            globalThis.WORK.chatEvents.addEventListener('chat:read', this._onChatUnreadEvt);
        }
        const store = getWorkVersionStore();
        if (!this._onWorkVerEvt) {
            this._onWorkVerEvt = () => { this._workVerTick++; };
            store.events.addEventListener('change', this._onWorkVerEvt);
        }
        if (this.isWorkServerNode)
            store.ensureStarted(this.$item);
    },
    detached() {
        if (this._onChatUnreadEvt && globalThis.WORK?.chatEvents) {
            globalThis.WORK.chatEvents.removeEventListener('chat:message', this._onChatUnreadEvt);
            globalThis.WORK.chatEvents.removeEventListener('chat:read', this._onChatUnreadEvt);
            this._onChatUnreadEvt = null;
        }
        if (this._onWorkVerEvt) {
            getWorkVersionStore().events.removeEventListener('change', this._onWorkVerEvt);
            this._onWorkVerEvt = null;
        }
    },
    get isWorkServerNode() {
        const it = this.$item;
        if (!it || this.isLink || this.hideLabel || this.isExplorer || this.hideWorkVersion || this.hasAttribute?.('is-explorer'))
            return false;
        const p = String(it.path || it.short || '/').replace(/\/+$/, '') || '/';
        return it.type === '$server' && p === '/';
    },
    get _workVerInfo() {
        void this._workVerTick;
        if (!this.isWorkServerNode)
            return null;
        const store = getWorkVersionStore();
        if (store._rootItem !== this.$item)
            store.ensureStarted(this.$item);
        return store.state ? { ...store.state, busyLabel: store.busyLabel, error: store.error } : null;
    },
    get showWorkVersion() {
        const info = this._workVerInfo;
        return Boolean(info && (info.runningVersion || info.busyLabel));
    },
    get workVersionHasUpdate() {
        return Boolean(this._workVerInfo?.updateAvailable);
    },
    get workVersionBusy() {
        return Boolean(this._workVerInfo?.busyLabel);
    },
    get workVersionClickable() {
        const info = this._workVerInfo;
        return Boolean(info && info.canUpdate && !info.busyLabel);
    },
    get workVersionText() {
        const info = this._workVerInfo;
        if (!info)
            return '';
        if (info.busyLabel)
            return info.busyLabel;
        if (info.updateAvailable && info.latestVersion)
            return `v${info.runningVersion} ↑ ${info.latestVersion}`;
        return `v${info.runningVersion}`;
    },
    get workVersionTitle() {
        const info = this._workVerInfo;
        if (!info)
            return '';
        if (info.busyLabel)
            return info.busyLabel;
        if (info.updateAvailable && info.latestVersion) {
            return info.canUpdate
                ? `Доступна новая версия ${info.latestVersion} (текущая ${info.runningVersion}) — нажмите, чтобы обновить и перезапустить`
                : `Доступна новая версия ${info.latestVersion} (текущая ${info.runningVersion})`;
        }
        const errPart = info.error ? `\nОшибка проверки: ${info.error}` : '';
        return info.canUpdate
            ? `Версия WORK ${info.runningVersion} — нажмите для проверки обновлений${errPart}`
            : `Версия WORK ${info.runningVersion}${errPart}`;
    },
    _showServerErrorDialog(title, message) {
        try {
            if (typeof globalThis.WORK?.showDialog === 'function') {
                const p = document.createElement('p');
                p.style.cssText = 'margin:24px;max-width:480px;white-space:pre-wrap;line-height:1.45;';
                p.textContent = message;
                globalThis.WORK.showDialog(p, {
                    TITLE: { label: title || 'Ошибка', icon: 'carbon:warning-alt' },
                    OK: { label: 'Закрыть' },
                    CANCEL: false,
                }).catch(() => {});
                return;
            }
            if (typeof globalThis.WORK?.showToast === 'function') {
                globalThis.WORK.showToast(`${title}: ${message}`, 'error');
                return;
            }
        }
        catch { /* ignore */ }
    },
    async _restartWithOverlay(store, { busyLabel = 'Перезапуск…', errorPrefix = 'Не удалось перезапустить сервер', invoke }) {
        const doc = (typeof top !== 'undefined' && top?.document?.body) ? top.document : document;
        doc.getElementById('workRebootOverlay')?.remove();
        const overlay = doc.createElement('div');
        overlay.id = 'workRebootOverlay';
        overlay.style.cssText = 'position:fixed;inset:0;z-index:999999;background:color-mix(in oklch, var(--content-color) 65%, transparent);backdrop-filter:blur(2px);display:flex;align-items:center;justify-content:center;';
        overlay.innerHTML = '<div style="background:var(--content-background);color:var(--content-color);padding:18px 28px;border-radius:var(--radius-m);font-family:system-ui,sans-serif;font-size:15px;font-weight:600;box-shadow:var(--elevation-3);">Идёт перезагрузка сервера…</div>';
        doc.body.appendChild(overlay);
        store.setBusy(busyLabel);
        try {
            const res = await invoke();
            if (res && res.restarted === false) {
                overlay.remove();
                store.setBusy('');
                await store.refresh(this.$item, { check: false });
                return;
            }
            store.setBusy('Перезапуск…');
            await waitServerRestart();
            window.location.reload();
        }
        catch (err) {
            overlay.remove();
            store.setBusy('');
            store.error = String(err?.message || err);
            store.emit();
            this._showServerErrorDialog(errorPrefix, store.error);
        }
    },
    async _confirmAndUpdateWork(store, info) {
        if (!info?.updateAvailable || !info?.canUpdate || store.busyLabel)
            return;
        const msg = `Доступна новая версия WORK ${info.latestVersion} (текущая ${info.runningVersion}). Обновить и перезапустить сервер?`;
        let ok = false;
        try {
            if (typeof globalThis.WORK?.showConfirm === 'function')
                ok = await globalThis.WORK.showConfirm(msg);
            else
                ok = window.confirm(msg);
        }
        catch {
            return;
        }
        if (!ok)
            return;
        await this._restartWithOverlay(store, {
            busyLabel: 'Обновление…',
            errorPrefix: 'Не удалось обновить сервер',
            invoke: () => this.$item.fetch('version_update_restart', {}, {}),
        });
    },
    async onWorkVersionTap(e) {
        e?.stopPropagation?.();
        const store = getWorkVersionStore();
        const info = this._workVerInfo;
        if (!info || !info.canUpdate || store.busyLabel)
            return;
        if (info.updateAvailable) {
            await this._confirmAndUpdateWork(store, info);
            return;
        }
        store.setBusy('Проверка…');
        try {
            const next = await store.refresh(this.$item, { check: true });
            store.setBusy('');
            if (next?.updateAvailable)
                await this._confirmAndUpdateWork(store, { ...next, busyLabel: '' });
            else if (next && !next.error) {
                const msg = `Установлена актуальная версия WORK (${next.runningVersion}). Перезапустить сервер?`;
                let ok = false;
                try {
                    ok = typeof globalThis.WORK?.showConfirm === 'function'
                        ? await globalThis.WORK.showConfirm(msg)
                        : window.confirm(msg);
                }
                catch { ok = false; }
                if (ok) {
                    await this._restartWithOverlay(store, {
                        busyLabel: 'Перезапуск…',
                        errorPrefix: 'Не удалось перезапустить сервер',
                        invoke: () => this.$item.fetch('restart_server', {}, {}),
                    });
                }
            }
        }
        catch {
            store.setBusy('');
        }
    },
    get unreadCount() {
        void this._unreadVer;
        if (this.isLink)
            return 0;
        const u = globalThis.WORK?.chatUnread;
        if (!u)
            return 0;
        const it = this.$item;
        if (!it)
            return 0;
        if (this.isUser || it.type === '$user')
            return Number(u.byPeer?.[it.id]) || 0;
        const p = String(it.path || '/').replace(/\/+$/, '') || '/';
        return Number(u.byNode?.[p]) || 0;
    },
}