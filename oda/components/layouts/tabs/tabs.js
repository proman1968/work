const PINNED_GROUP_KEY = '__pinned__';
const PINNED_GROUP_ICON = 'carbon:pin-filled';
/** Иконки групп по умолчанию (если метаданные группы не пришли с узла). */
const WORKSPACE_GROUP_ICONS = {
    [PINNED_GROUP_KEY]: PINNED_GROUP_ICON,
    tasks: 'carbon:task',
    structure: 'odant:structure',
    data: 'carbon:data-table',
    files: 'carbon:document-multiple-01',
    plugins: 'odant:module',
    models: 'carbon:machine-learning-model',
    other: 'icons:dashboard',
};
function workspaceGroupIcon(key, fallback = '') {
    const k = String(key || '').trim();
    return WORKSPACE_GROUP_ICONS[k] || fallback || 'icons:dashboard';
}
/** Спокойные тона групп рабочего пространства: закрепы — золотой, задачи — оранжевый, далее по кругу. */
const WORKSPACE_GROUP_HUES = {
    [PINNED_GROUP_KEY]: 45,
    tasks: 20,
    structure: 85,
    data: 145,
    files: 190,
    plugins: 220,
    models: 265,
    other: 310,
};
const WORKSPACE_GROUP_TINT_SECTORS = 12;
const WORKSPACE_GROUP_TINT_SATURATION = 0.45;
const WORKSPACE_GROUP_TINT_VALUE = 0.62;
function hsvToHex(h, s, v) {
    const c = v * s;
    const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
    const m = v - c;
    let r = 0, g = 0, b = 0;
    if (h < 60) [r, g, b] = [c, x, 0];
    else if (h < 120) [r, g, b] = [x, c, 0];
    else if (h < 180) [r, g, b] = [0, c, x];
    else if (h < 240) [r, g, b] = [0, x, c];
    else if (h < 300) [r, g, b] = [x, 0, c];
    else [r, g, b] = [c, 0, x];
    const to = (n) => Math.round((n + m) * 255).toString(16).padStart(2, '0');
    return `#${to(r)}${to(g)}${to(b)}`;
}
function workspaceGroupHashSector(key, sectors) {
    let hash = 0;
    for (const ch of String(key || '')) hash = ((hash * 31) + ch.codePointAt(0)) >>> 0;
    return hash % sectors;
}
/** Тон группы: известные — по фиксированным спокойным тонам, новые — сектор по хешу ключа. */
function workspaceGroupHue(key) {
    const k = String(key || '').trim() || '__default__';
    if (Object.prototype.hasOwnProperty.call(WORKSPACE_GROUP_HUES, k))
        return WORKSPACE_GROUP_HUES[k];
    return workspaceGroupHashSector(k, WORKSPACE_GROUP_TINT_SECTORS) * (360 / WORKSPACE_GROUP_TINT_SECTORS);
}
/** Уникальный цвет группы (HSV-сектор). */
function workspaceGroupTint(key, order) {
    return hsvToHex(workspaceGroupHue(key), WORKSPACE_GROUP_TINT_SATURATION, WORKSPACE_GROUP_TINT_VALUE);
}
/** Контрастные чернила для цвета группы: тёмные на светлых тонах, белые на тёмных. */
function workspaceGroupInk(key) {
    const hex = workspaceGroupTint(key).replace('#', '');
    const rgb = [0, 2, 4].map(i => parseInt(hex.slice(i, i + 2), 16) / 255);
    const lin = rgb.map(v => v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));
    const lum = 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
    return lum > 0.36 ? '#1c1c2b' : '#ffffff';
}
if (typeof ODA !== 'undefined') {
    ODA.workspaceGroupTint = workspaceGroupTint;
    ODA.workspaceGroupInk = workspaceGroupInk;
}

ODA({is: 'oda-tabs', imports: 'oda//button, oda//icon, oda//menu-list',
    template: /*html*/`
        <style>
            :host {
                @apply --horizontal;
                align-items: center;
                overflow: hidden;
                max-width: 100%;
                max-height: 100%;
                box-sizing: border-box;
                gap: 6px;
                user-select: none;
                /* контрастные чернила на data-tint плашки: тёмный tint -> светлые, светлый -> тёмные */
                --tint-ink: oklch(from var(--tab-tint, var(--muted-color)) clamp(.2, (0.62 - l) * 100, .98) 0 0);
            }
            :host([direction="vertical"]) {
                flex-direction: column;
                align-items: stretch;
            }
            :host([variant="bar"]) {
                background: var(--subtle-background);
                color: var(--content-color);
                border-bottom: 1px solid var(--subtle-border);
                padding: 4px 8px;
                min-height: 38px;
            }
            :host([variant="rail"]) {
                @apply --accent-invert;
                padding: 4px 0;
                min-height: 38px;
            }
            :host([variant="pills"]) {
                background: var(--subtle-background);
                color: var(--content-color);
                border: 1px solid var(--subtle-border);
                border-radius: 10px;
                padding: 3px;
                gap: 3px;
                width: fit-content;
                min-height: 34px;
            }
            :host([variant="bar"][compact]),
            :host([variant="rail"][compact]) {
                padding: 3px 0;
                min-height: 32px;
            }
            :host([variant="pills"][compact]) {
                padding: 2px;
                min-height: 30px;
            }
            :host([hidden]) {
                display: none !important;
            }
            :host([selected]) {
                outline: 2px solid var(--accent-color);
            }
            .tablist-wrap {
                @apply --horizontal;
                align-items: center;
                flex: 1 1 auto;
                min-width: 0;
                overflow: hidden;
                outline: none;
            }
            :host([direction="vertical"]) .tablist-wrap {
                flex-direction: column;
                align-items: stretch;
            }
            #scroller {
                display: flex;
                flex-direction: row;
                align-items: center;
                gap: 4px;
                flex: 1 1 auto;
                min-width: 0;
                overflow-x: auto;
                overflow-y: hidden;
                scrollbar-width: none;
            }
            #scroller::-webkit-scrollbar {
                display: none;
            }
            :host([direction="vertical"]) #scroller {
                flex-direction: column;
                align-items: stretch;
                overflow-x: hidden;
                overflow-y: auto;
            }
            :host([variant="rail"]) #scroller {
                gap: 0;
            }
            :host([variant="pills"]) #scroller,
            :host([no-shrink]) #scroller {
                flex-wrap: wrap;
                overflow: visible;
                gap: 3px;
            }
            .extra-buttons {
                display: inline-flex;
                align-items: center;
                gap: 4px;
                flex-shrink: 0;
            }
            .list-btn {
                border-radius: 8px !important;
                min-width: 26px;
                width: 26px;
                height: 26px;
                padding: 0 !important;
                flex-shrink: 0;
                opacity: 0.78;
                transition: background-color var(--duration-fast) var(--easing), opacity var(--duration-fast) var(--easing);
            }
            .list-btn:hover {
                opacity: 1;
            }
            :host([variant="rail"]) .list-btn {
                color: var(--accent-back);
                fill: var(--accent-back);
            }
            :host([variant="rail"]) .list-btn:hover {
                background: color-mix(in oklch, var(--accent-back) 14%, transparent);
            }
            .more-btn {
                flex-shrink: 0;
                border: 1px solid color-mix(in oklch, var(--accent-back) 35%, transparent);
                background: color-mix(in oklch, var(--accent-back) 12%, transparent);
                color: var(--accent-back);
                border-radius: 8px;
                height: 26px;
                padding: 0 9px;
                font: inherit;
                font-size: 12px;
                font-weight: 600;
                white-space: nowrap;
                cursor: pointer;
                opacity: .92;
                transition: background-color var(--duration-fast) var(--easing), opacity var(--duration-fast) var(--easing);
            }
            .more-btn:hover {
                opacity: 1;
                background: color-mix(in oklch, var(--accent-back) 22%, transparent);
            }
            /* Блоки вкладок: группа — единый цветной контейнер (radius 9px), внутри вкладки 26px с radius 4px. */
            .tab-block {
                display: flex;
                align-items: center;
                flex: 0 0 auto;
                min-width: 0;
            }
            .tab-block[kind="single"],
            .tab-block[kind="divider"] {
                display: contents;
            }
            .tab-block[kind="group"] {
                height: 34px;
                padding: 2px;
                gap: 2px;
                margin-right: 6px;
                border-radius: 8px;
                background: var(--tab-tint, var(--muted-color));
                color: var(--tint-ink, #fff);
                box-shadow: 0 1px 2px var(--shadow-color);
                box-sizing: border-box;
            }
            /* Группа закрепов — в цвет футера (без своей подложки и без «дыры» справа). */
            .tab-block[kind="group"][fixed] {
                background: transparent;
                box-shadow: none;
                padding: 0;
                margin-right: 0;
                color: var(--accent-back);
            }
        </style>
        <slot name="left" class="no-flex horizontal-center" ~show="hasLeftSlot" @slotchange="_onSlotChange"></slot>
        <div class="tablist-wrap" role="tablist" aria-label="Вкладки" tabindex="0" @keydown="_onKeydown">
            <div id="scroller"
                @resize="_onResize"
                @scroll="_onScroll"
                :direction
                @mousewheel.passive="_onMousewheel"
                @dragover="_onDragover">
                <div class="tab-block"
                    ~for="displayBlocks"
                    :kind="$for.item.kind"
                    :group="$for.item.group || ''"
                    :fixed="$for.item.fixed ? 'true' : null"
                    :style="$for.item.kind === 'group' ? '--tab-tint:' + ($for.item.color || '') + ';--tint-ink:' + ($for.item.ink || '') + ';' : ''">
                    <oda-tabs-tab
                        role="tab"
                        ~for="$for.item.entries"
                        :kind="$for.$for.item.kind || 'tab'"
                        :entry="$for.$for.item"
                        :item="$for.$for.item.tab"
                        :index="$for.$for.item.index === undefined ? -1 : $for.$for.item.index"
                        :tint="$for.$for.item.color || ''"
                        :aria-selected="$for.$for.item.kind === 'tab' && $for.$for.item.index === focusedIndex ? 'true' : ($for.$for.item.kind === 'stack' && $for.$for.item.active ? 'true' : 'false')"
                        :selected="$for.$for.item.kind === 'tab' && $for.$for.item.index === selectedIndex && selectedIndex !== focusedIndex"
                        :draggable="allowDrag && $for.$for.item.kind === 'tab' ? 'true' : 'false'"
                        :style="($for.$for.item.color ? '--tab-tint:' + $for.$for.item.color + ';' : '') + ($for.$for.item.tab?.minWidth ? 'min-width:' + $for.$for.item.tab.minWidth + ';' : '')">
                    </oda-tabs-tab>
                </div>
            </div>
        </div>
        <div class="extra-buttons" ~if="buttons?.length">
            <oda-button :icon-size="16"
                role="button"
                ~for="buttons"
                ~props="$for.item">
            </oda-button>
        </div>
        <slot name="right" class="no-flex horizontal-center" ~show="hasRightSlot" @slotchange="_onSlotChange"></slot>
        <button
            type="button"
            class="more-btn"
            ~if="overflowCount > 0 && allowList"
            title="Показать скрытые вкладки"
            @tap.stop="openMore($event)">Ещё {{overflowCount}}</button>
        <oda-button
            class="list-btn"
            ~if="showListBtn && !overflowCount"
            no-flex
            icon="icons:expand-more"
            :icon-size="18"
            title="Список открытых вкладок"
            @tap.stop="openTabsMenu($event)">
        </oda-button>
    `,
    buttons: [],
    items: {
        $def: [],
        set() {
            if (this.focusedIndex >= 0)
                this._collapseOtherGroupsForIndex(this.focusedIndex);
            this.async?.(() => this._refreshOverflow(), 0);
        }
    },
    collapsedGroups: [],
    overflowCount: 0,
    _lastAutoCollapseSig: '',
    hasLeftSlot: false,
    hasRightSlot: false,
    _itemGroupMeta(item) {
        const raw = item?.group;
        if (raw && typeof raw === 'object') {
            const key = String(raw.key || '');
            if (!key)
                return null;
            const order = Number(raw.order);
            const normOrder = Number.isFinite(order) ? order : 9999;
            return {
                key,
                label: String(raw.label || raw.key || key),
                // Цвет группы — всегда из единого HSV-генератора (входящие hex-цвета групп не перекрывают палитру).
                color: workspaceGroupTint(key, normOrder),
                icon: String(raw.icon || item?.groupIcon || ''),
                order: normOrder,
            };
        }
        const hasStringGroup = raw !== undefined && raw !== null && String(raw) !== '';
        const key = hasStringGroup ? String(raw) : (item?.groupLabel ? String(item.groupLabel) : '');
        if (!key)
            return null;
        const order = Number(item?.groupOrder);
        const normOrder = Number.isFinite(order) ? order : 9999;
        return {
            key,
            label: String(item?.groupLabel || key),
            color: workspaceGroupTint(key, normOrder),
            icon: String(item?.groupIcon || ''),
            order: normOrder,
        };
    },
    /** Видимые записи полосы: фиксированная группа pinned слева, затем цветные плашки групп workspaceGroup (иконка + вкладки/стеки + крестик группы). */
    get displayEntries() {
        const src = Array.isArray(this.items) ? this.items : [];
        const hasSpecial = src.some(item => item && (item.pinned || item.kind === 'stack' || item.group || item.groupLabel || item.groupColor || item.groupIcon || item.groupOrder !== undefined));
        if (!hasSpecial)
            return src.map((item, index) => ({ kind: 'tab', tab: item, index, color: item?.tabColor || item?.groupColor || '' }));

        const pinned = [];
        const rest = [];
        src.forEach((item, index) => {
            if (!item)
                return;
            const meta = this._itemGroupMeta(item);
            const entry = { item, index, meta };
            if (item.pinned)
                pinned.push(entry);
            else
                rest.push(entry);
        });
        const weightOf = (item) => item?.kind === 'stack'
            ? Math.max(1, Number(item?.count) || (Array.isArray(item?.items) ? item.items.length : 1))
            : 1;
        const posOf = (len, ti) => len === 1 ? 'only' : (ti === 0 ? 'start' : (ti === len - 1 ? 'end' : 'middle'));
        const isActiveEntry = (x) => x.index === this.focusedIndex || Boolean(x.item?.active)
            || (x.item?.kind === 'stack' && Boolean(x.item?.active));
        const rowOf = (x, extra = {}) => ({
            kind: x.item?.kind === 'stack' ? 'stack' : 'tab',
            tab: x.item,
            index: x.index,
            color: x.item?.tabColor || x.meta?.color || x.item?.groupColor || workspaceGroupTint(x.meta?.key || '__default__', x.meta?.order),
            active: isActiveEntry(x),
            ...extra,
        });
        const collapsed = new Set(Array.isArray(this.collapsedGroups) ? this.collapsedGroups : []);
        const out = [];
        let groupCount = 0;
        const pushHeader = (opts) => {
            out.push({
                kind: 'group',
                group: opts.key,
                label: opts.label || opts.key,
                icon: opts.icon === '' ? '' : workspaceGroupIcon(opts.key, opts.icon),
                color: opts.color || workspaceGroupTint(opts.key),
                count: opts.count,
                collapsed: collapsed.has(opts.key),
                hasActive: Boolean(opts.hasActive),
                firstGroup: groupCount === 0,
                fixed: Boolean(opts.fixed),
                closable: Boolean(opts.closable),
            });
            groupCount++;
        };

        // Фиксированные (pinned) вкладки — отдельная группа, всегда первая; аккордеон её не сворачивает,
        // массовое закрытие недоступно.
        if (pinned.length) {
            const total = pinned.reduce((sum, x) => sum + weightOf(x.item), 0);
            const pinnedTint = workspaceGroupTint(PINNED_GROUP_KEY);
            pushHeader({
                key: PINNED_GROUP_KEY,
                label: 'Закреплённые',
                icon: '',
                color: pinnedTint,
                count: total,
                hasActive: pinned.some(isActiveEntry),
                fixed: true,
                closable: false,
            });
            if (!collapsed.has(PINNED_GROUP_KEY)) {
                pinned.forEach((x, ti) => {
                    out.push(rowOf(x, {
                        color: x.item?.tabColor || pinnedTint,
                        group: PINNED_GROUP_KEY,
                        inGroup: true,
                        fixed: true,
                        groupPos: posOf(pinned.length, ti),
                        groupEnd: ti === pinned.length - 1,
                    }));
                });
            }
        }

        const hasGroups = rest.some(x => x.meta?.key);
        if (!hasGroups) {
            for (const x of rest)
                out.push(rowOf(x));
            return out;
        }
        const groups = new Map();
        for (const x of rest) {
            const meta = x.meta || { key: '__default__', label: '', color: '', icon: '', order: 9999 };
            let g = groups.get(meta.key);
            if (!g) {
                g = { ...meta, items: [] };
                groups.set(meta.key, g);
            }
            else if (!g.icon && meta.icon) {
                g.icon = meta.icon;
            }
            g.items.push(x);
        }
        const groupList = [...groups.values()].sort((a, b) => (Number(a.order) - Number(b.order)) || String(a.label).localeCompare(String(b.label), 'ru'));
        // Группы разделяются только зазором (перемычки-divider убраны).
        for (const g of groupList) {
            const members = g.items;
            const total = members.reduce((sum, x) => sum + weightOf(x.item), 0);
            // Группа всегда рисуется контейнером — даже с одной вкладкой (файл лежит в группе «Файлы»).
            const fallbackIcon = members.find(x => x.item?.icon)?.item?.icon || 'icons:dashboard';
            const hidden = collapsed.has(g.key);
            const hasActive = members.some(isActiveEntry);
            // Стек-вкладка сама не закрывается (closable: false), но группа закрываема,
            // если внутри стека есть хотя бы одна закрываемая вкладка.
            const memberClosable = (x) => x.item?.closable !== false
                || (x.item?.kind === 'stack' && Array.isArray(x.item.items)
                    && x.item.items.some(it => it?.closable !== false));
            const closable = Boolean(this.allowClose && members.some(memberClosable));
            pushHeader({
                key: g.key,
                label: g.label || g.key,
                icon: g.icon || WORKSPACE_GROUP_ICONS[g.key] || workspaceGroupIcon(g.key, fallbackIcon),
                color: g.color || '',
                count: total,
                hasActive,
                closable,
            });
            if (hidden)
                continue;
            members.forEach((x, ti) => {
                out.push(rowOf(x, {
                    color: x.item?.tabColor || g.color || x.meta?.color || x.item?.groupColor || workspaceGroupTint(g.key, g.order),
                    group: g.key,
                    inGroup: true,
                    groupPos: posOf(members.length, ti),
                }));
            });
            if (closable)
                out.push({ kind: 'group-close', group: g.key, label: g.label || g.key, color: g.color || '' });
        }
        return out;
    },
    /** Блоки рендера: группа = единый контейнер (шапка + вкладки + ×), одиночные вкладки/разделители — как есть. */
    get displayBlocks() {
        const entries = this.displayEntries || [];
        const blocks = [];
        let open = null;
        for (const entry of entries) {
            if (!entry)
                continue;
            if (entry.kind === 'group') {
                const group = entry.group;
                open = {
                    kind: 'group',
                    group,
                    fixed: Boolean(entry.fixed),
                    color: entry.color || workspaceGroupTint(group),
                    ink: workspaceGroupInk(group),
                    entries: [entry],
                };
                blocks.push(open);
                continue;
            }
            if (open && entry.group === open.group && (entry.kind === 'tab' || entry.kind === 'stack' || entry.kind === 'group-close')) {
                open.entries.push(entry);
                if (entry.kind === 'group-close')
                    open = null;
                continue;
            }
            open = null;
            blocks.push({ kind: entry.kind === 'divider' ? 'divider' : 'single', entries: [entry] });
        }
        return blocks;
    },
    _groupKeys() {
        const src = Array.isArray(this.items) ? this.items : [];
        const keys = [];
        const seen = new Set();
        if (src.some(it => it?.pinned)) {
            keys.push(PINNED_GROUP_KEY);
            seen.add(PINNED_GROUP_KEY);
        }
        for (const it of src) {
            if (!it || it.pinned)
                continue;
            const meta = this._itemGroupMeta(it);
            const k = meta?.key || '__default__';
            if (!seen.has(k)) {
                seen.add(k);
                keys.push(k);
            }
        }
        return keys;
    },
    _collapseOtherGroupsForIndex(index, { force = false } = {}) {
        const list = Array.isArray(this.items) ? this.items : [];
        if (index < 0 || index >= list.length)
            return;
        const item = list[index];
        if (!item || item.pinned)
            return;
        const meta = this._itemGroupMeta(item);
        if (!meta?.key)
            return;
        const sig = `${meta.key}|${item.url || item.short || item.id || index}`;
        if (!force && sig === this._lastAutoCollapseSig)
            return;
        this._lastAutoCollapseSig = sig;
        const keys = [];
        const seen = new Set();
        const weightOf = (it) => it?.kind === 'stack'
            ? Math.max(1, Number(it?.count) || (Array.isArray(it?.items) ? it.items.length : 1))
            : 1;
        const counts = new Map();
        for (const it of list) {
            if (!it || it.pinned)
                continue;
            const m = this._itemGroupMeta(it);
            const k = m?.key || '__default__';
            counts.set(k, (counts.get(k) || 0) + weightOf(it));
            if (!seen.has(k)) {
                seen.add(k);
                keys.push(k);
            }
        }
        const prev = Array.isArray(this.collapsedGroups) ? this.collapsedGroups : [];
        const fixedCollapsed = prev.includes(PINNED_GROUP_KEY);
        // Одиночные группы (count===1) не схлопываем в пилюлю — они остаются обычными вкладками.
        const next = keys.filter(k => k !== meta.key && (counts.get(k) || 0) > 1);
        if (fixedCollapsed && !next.includes(PINNED_GROUP_KEY))
            next.push(PINNED_GROUP_KEY);
        if (prev.length !== next.length || next.some(k => !prev.includes(k)))
            this.collapsedGroups = next;
    },
    toggleGroup(groupKey, e) {
        e?.stopPropagation?.();
        e?.preventDefault?.();
        const key = String(groupKey || '');
        if (!key)
            return;
        const current = Array.isArray(this.collapsedGroups) ? this.collapsedGroups : [];
        if (!current.includes(key)) {
            this.collapsedGroups = [...current, key];
            return;
        }
        // Раскрытие одной группы сворачивает остальные (аккордеон); fixed-группа сохраняет своё состояние.
        const keys = this._groupKeys();
        const next = new Set(current);
        next.delete(key);
        for (const k of keys) {
            if (k === key || k === PINNED_GROUP_KEY)
                continue;
            next.add(k);
        }
        this.collapsedGroups = [...next];
    },
    requestCloseGroup(groupKey, e) {
        e?.stopPropagation?.();
        e?.preventDefault?.();
        const key = String(groupKey || '');
        if (!key || key === PINNED_GROUP_KEY)
            return;
        const evt = new CustomEvent('group-close', {
            detail: { group: key, event: e },
            bubbles: true,
            composed: true,
            cancelable: true,
        });
        this.dispatchEvent(evt);
    },
    _menuEntries() {
        const list = Array.isArray(this.items) ? this.items : [];
        const grouped = list.some(item => item && (item.pinned || this._itemGroupMeta(item)));
        if (!grouped)
            return list.map((item, idx) => ({ item, idx, group: undefined }));
        const pinned = [];
        const rest = [];
        list.forEach((item, idx) => {
            const meta = this._itemGroupMeta(item);
            const entry = { item, idx, meta };
            if (item?.pinned)
                pinned.push(entry);
            else
                rest.push(entry);
        });
        const groups = new Map();
        for (const x of rest) {
            const meta = x.meta || { key: '__default__', label: '', color: '', order: 9999 };
            let g = groups.get(meta.key);
            if (!g) {
                g = { ...meta, items: [] };
                groups.set(meta.key, g);
            }
            g.items.push(x);
        }
        const groupList = [...groups.values()].sort((a, b) => (a.order - b.order) || String(a.label).localeCompare(String(b.label), 'ru'));
        const pinnedHasLabel = pinned.length > 0;
        const showGroupHeaders = groupList.length >= 2 || pinnedHasLabel;
        const out = [];
        for (const x of pinned)
            out.push({ item: x.item, idx: x.idx, group: pinnedHasLabel ? 'Закреплённые' : undefined });
        for (const g of groupList) {
            for (const x of g.items)
                out.push({ item: x.item, idx: x.idx, group: showGroupHeaders ? g.label : undefined });
        }
        return out;
    },
    _onSlotChange() {
        const left = this.$?.('slot[name="left"]');
        const right = this.$?.('slot[name="right"]');
        this.hasLeftSlot = Boolean(left?.assignedNodes?.({ flatten: true })?.some(n => n.nodeType === 1 || (n.nodeType === 3 && n.textContent.trim())));
        this.hasRightSlot = Boolean(right?.assignedNodes?.({ flatten: true })?.some(n => n.nodeType === 1 || (n.nodeType === 3 && n.textContent.trim())));
    },
    _onResize() {
        this.__is_vertical = undefined;
        this._refreshOverflow();
    },
    _onScroll() {
        this.__is_vertical = undefined;
        this._refreshOverflow();
    },
    _refreshOverflow() {
        const sc = this.__scroller;
        if (!sc) {
            if (this.overflowCount) this.overflowCount = 0;
            return;
        }
        const client = sc.clientWidth;
        if (!client || sc.scrollWidth <= client + 1) {
            if (this.overflowCount) this.overflowCount = 0;
            return;
        }
        const rect = sc.getBoundingClientRect();
        const els = [...(sc.querySelectorAll?.('oda-tabs-tab') || [])].filter(el => el?.localName === 'oda-tabs-tab'
            && !['divider', 'group', 'group-close'].includes(el.getAttribute?.('kind'))
            && !['divider', 'group', 'group-close'].includes(el.kind));
        let hidden = 0;
        for (const el of els) {
            const r = el.getBoundingClientRect();
            if (r.right > rect.right + 1 || r.left < rect.left - 1) {
                const c = el.item?.kind === 'stack' ? Number(el.item?.count) || 1 : 1;
                hidden += Math.max(1, c);
            }
        }
        if (!hidden) hidden = 1;
        if (this.overflowCount !== hidden)
            this.overflowCount = hidden;
    },
    openMore(e) {
        e?.stopPropagation?.();
        const evt = new CustomEvent('more-tap', {
            detail: { count: this.overflowCount, event: e, anchor: e?.currentTarget || this },
            bubbles: true,
            composed: true,
            cancelable: true,
        });
        this.dispatchEvent(evt);
        if (!evt.defaultPrevented)
            this.openTabsMenu(e);
    },
    attached() {
        requestAnimationFrame(() => {
            this.focusedTab?.scrollIntoView({
                inline: 'nearest',
                block: 'nearest'
            });
            this._refreshOverflow();
        });
        if (!this._overflowResizeBound && typeof window !== 'undefined') {
            this._overflowResizeBound = () => this.debounce?.('tabs-overflow', () => this._refreshOverflow(), 80);
            window.addEventListener('resize', this._overflowResizeBound);
        }
    },
    detached() {
        if (this._overflowResizeBound && typeof window !== 'undefined')
            window.removeEventListener('resize', this._overflowResizeBound);
        this._overflowResizeBound = null;
    },
    get showListBtn() {
        if (!this.allowList || this.variant === 'pills')
            return false;
        return Array.isArray(this.items) && this.items.length > 1;
    },
    get hasAnyClosable() {
        if (!Array.isArray(this.items))
            return false;
        return this.items.some(i => i?.closable !== false && (this.allowClose || i?.allowClose || i?.closable));
    },
    isTabClosable(item) {
        if (!item || item.closable === false || item.kind === 'stack')
            return false;
        return Boolean(this.allowClose || item.allowClose || item.closable);
    },
    selectTab(index, event = null) {
        const list = this.items || [];
        if (index < 0 || index >= list.length)
            return;
        const item = list[index];
        if (item?.disabled)
            return;
        this._collapseOtherGroupsForIndex(index, { force: true });
        this.dimmed = false;
        this.focusedIndex = index;
        this.dispatchEvent(new CustomEvent('tab-select', {
            detail: { item, index, event },
            bubbles: true,
            composed: true,
        }));
    },
    requestCloseTab(index, event = null) {
        const list = this.items || [];
        const item = list[index];
        if (!this.isTabClosable(item))
            return;
        const closeEvt = new CustomEvent('tab-close', {
            detail: { item, index, event },
            bubbles: true,
            composed: true,
            cancelable: true,
        });
        this.dispatchEvent(closeEvt);
        this.fire('close', item);
        if (!closeEvt.defaultPrevented && typeof item.close === 'function')
            item.close(item, index);
    },
    async closeOthers(keepIndex) {
        const list = this.items || [];
        const keepItem = list[keepIndex];
        const evt = new CustomEvent('close-others', {
            detail: { item: keepItem, index: keepIndex },
            bubbles: true,
            composed: true,
            cancelable: true,
        });
        this.dispatchEvent(evt);
        if (evt.defaultPrevented)
            return;
        const targets = list.filter((it, idx) => idx !== keepIndex && this.isTabClosable(it));
        for (const it of targets.reverse()) {
            const idx = (this.items || []).indexOf(it);
            if (idx >= 0)
                this.requestCloseTab(idx);
        }
    },
    async closeRight(fromIndex) {
        const list = this.items || [];
        const fromItem = list[fromIndex];
        const evt = new CustomEvent('close-right', {
            detail: { item: fromItem, index: fromIndex },
            bubbles: true,
            composed: true,
            cancelable: true,
        });
        this.dispatchEvent(evt);
        if (evt.defaultPrevented)
            return;
        const targets = list.filter((it, idx) => idx > fromIndex && this.isTabClosable(it));
        for (const it of targets.reverse()) {
            const idx = (this.items || []).indexOf(it);
            if (idx >= 0)
                this.requestCloseTab(idx);
        }
    },
    async closeAll() {
        const evt = new CustomEvent('close-all', {
            detail: { items: this.items },
            bubbles: true,
            composed: true,
            cancelable: true,
        });
        this.dispatchEvent(evt);
        if (evt.defaultPrevented)
            return;
        const targets = (this.items || []).filter(it => this.isTabClosable(it));
        for (const it of targets.reverse()) {
            const idx = (this.items || []).indexOf(it);
            if (idx >= 0)
                this.requestCloseTab(idx);
        }
    },
    /**
     * Показать список пунктов меню. Содержимое — всегда oda-menu-list: ODA.menuTag
     * в приложении подменён на item-menu (контекстное меню WORK), которое items не рисует —
     * иначе открывалось бы пустое окно с одним затемнённым фоном.
     */
    _itemsMenu(params, anchor) {
        return ODA.showMenu({ menu: ODA.createComponent('oda-menu-list', params) }, anchor);
    },
    async openTabsMenu(e) {
        const list = this.items || [];
        if (!list.length)
            return;
        const anchor = e?.currentTarget || e?.target || this;
        const menuItems = this._menuEntries().map(({ item, idx, group }) => ({
            label: (item?.dirty ? '● ' : '') + (item?.label || item?.title || `Вкладка ${idx + 1}`),
            icon: item?.icon || this.defaultIcon || 'icons:dashboard',
            value: idx,
            ...(group ? { group } : {}),
            execute: () => this.selectTab(idx),
        }));
        const closables = list.filter(i => this.isTabClosable(i));
        if (closables.length > 0 && list.length > 1) {
            menuItems.push({
                group: 'Действия',
                label: this.closeAllLabel || 'Закрыть все',
                icon: 'icons:close',
                value: '__close_all__',
                execute: () => this.closeAll(),
            });
        }
        try {
            await this._itemsMenu({ items: menuItems, value: this.focusedIndex }, anchor);
        }
        catch { /* отмена */ }
    },
    async _openTabContextMenu(index, e) {
        if (!this.allowContextMenu)
            return;
        const list = this.items || [];
        const item = list[index];
        if (!item)
            return;
        if (typeof this.dispatchEvent === 'function') {
            const ctx = new CustomEvent('tab-contextmenu', {
                detail: { item, index, event: e },
                bubbles: true,
                composed: true,
                cancelable: true,
            });
            this.dispatchEvent(ctx);
            if (ctx.defaultPrevented)
                return;
        }
        if (!this.hasAnyClosable)
            return;
        e.preventDefault();
        e.stopPropagation();
        const canCloseThis = this.isTabClosable(item);
        const hasOthers = list.some((it, idx) => idx !== index && this.isTabClosable(it));
        const hasRight = list.some((it, idx) => idx > index && this.isTabClosable(it));
        const hasAny = list.some(it => this.isTabClosable(it)) && list.length > 1;
        const menuItems = [
            {
                label: 'Закрыть',
                icon: 'icons:close',
                disabled: !canCloseThis,
                value: 'close',
                execute: () => this.requestCloseTab(index, e),
            },
            {
                label: 'Закрыть другие',
                icon: 'icons:clear-all',
                disabled: !hasOthers,
                value: 'others',
                execute: () => this.closeOthers(index),
            },
            {
                label: 'Закрыть справа',
                icon: 'icons:arrow-forward',
                disabled: !hasRight,
                value: 'right',
                execute: () => this.closeRight(index),
            },
            {
                group: 'Все вкладки',
                label: this.closeAllLabel || 'Закрыть все',
                icon: 'icons:delete-sweep',
                disabled: !hasAny,
                value: 'all',
                execute: () => this.closeAll(),
            },
        ];
        try {
            await this._itemsMenu({ items: menuItems }, e);
        }
        catch { /* отмена */ }
    },
    async _openGroupContextMenu(group, e) {
        if (!this.allowContextMenu || !group)
            return;
        const evt = new CustomEvent('group-contextmenu', {
            detail: { group, event: e },
            bubbles: true,
            composed: true,
            cancelable: true,
        });
        if (typeof this.dispatchEvent === 'function')
            this.dispatchEvent(evt);
        e?.preventDefault?.();
        e?.stopPropagation?.();
    },
    _onDragover(e) {
        if (!this.allowDrag || !drag.item || drag.host !== this)
            return;
        e.dataTransfer.effectAllowed = 'move';
        e.preventDefault();
        const pos = this.__is_vertical ? e.clientY : e.clientX;
        const delta = pos - drag.start;
        const scroller = this.__scroller;
        if (!scroller)
            return;
        const rect = scroller.getBoundingClientRect();
        const start = this.__is_vertical ? rect.top : rect.left;
        const end = this.__is_vertical ? rect.bottom : rect.right;
        if (pos < start + 24)
            drag.start += this.__scroll(12);
        else if (pos > end - 24)
            drag.start += this.__scroll(-12);

        const tr = 'translate' + (this.__is_vertical ? 'Y' : 'X');
        const dragCenter = pos - drag.pointer + (drag.item[this.offsetSize] / 2);
        let newIndex = drag.fromIndex;
        const children = Array.from(scroller.querySelectorAll('oda-tabs-tab'));
        for (const el of children) {
            if (el === drag.item) {
                el.style.transform = `${tr}(${delta}px)`;
                continue;
            }
            const r = el.getBoundingClientRect();
            const center = this.__is_vertical ? (r.top + r.height / 2) : (r.left + r.width / 2);
            if (el.index < drag.fromIndex && dragCenter < center) {
                el.style.transform = `${tr}(${drag.item[this.offsetSize] + 4}px)`;
                if (el.index < newIndex)
                    newIndex = el.index;
            }
            else if (el.index > drag.fromIndex && dragCenter > center) {
                el.style.transform = `${tr}(${-(drag.item[this.offsetSize] + 4)}px)`;
                if (el.index > newIndex)
                    newIndex = el.index;
            }
            else {
                el.style.transform = '';
            }
        }
        drag.toIndex = newIndex;
    },
    get tabs() {
        return this;
    },
    _onMousewheel(e) {
        if (this.variant === 'pills' || this.noShrink)
            return;
        const delta = e.deltaY || -e.wheelDelta || 0;
        if (delta && this.__scroller)
            this.__scroller.scrollLeft += delta;
    },
    __scroll(step) {
        if (!this.__scroller)
            return 0;
        let move = 0;
        if (this.direction === 'horizontal') {
            move = this.__scroller.scrollLeft;
            this.__scroller.scrollLeft -= step;
            move -= this.__scroller.scrollLeft;
        }
        else {
            move = this.__scroller.scrollTop;
            this.__scroller.scrollTop -= step;
            move -= this.__scroller.scrollTop;
        }
        return move;
    },
    toHome() {
        if (this.__scroller)
            this.__scroller.scrollTop = this.__scroller.scrollLeft = 0;
    },
    toEnd() {
        if (this.__scroller)
            this.__scroller.scrollTop = this.__scroller.scrollLeft = 100000000;
    },
    get __scroller() {
        return this.$('#scroller') || undefined;
    },
    get __scrollSize() {
        return this.__is_vertical ? this.__scroller?.scrollHeight : this.__scroller?.scrollWidth;
    },
    get __scrollPos() {
        return Math.round(this.__is_vertical ? (this.__scroller?.scrollTop || 0) : (this.__scroller?.scrollLeft || 0));
    },
    get __scrollerWidth() {
        return this.__is_vertical ? this.__scroller?.offsetHeight : this.__scroller?.offsetWidth;
    },
    get __buttonSize() {
        return Math.round((this.iconSize || 16) * 0.85);
    },
    $public: {
        variant: {
            $def: 'bar',
            $list: ['bar', 'rail', 'pills'],
            $attr: true,
        },
        compact: {
            $def: false,
            $type: Boolean,
            $attr: true,
        },
        noShrink: {
            $def: false,
            $type: Boolean,
            $attr: true,
        },
        allowDrag: false,
        allowClose: false,
        allowList: true,
        allowContextMenu: true,
        closeAllLabel: 'Закрыть все',
        align: {
            $list: ['left', 'bottom', 'right', 'top'],
            $def: 'top',
            set() {
                if (!this.__scroller) return;
                requestAnimationFrame(() => {
                    for (const el of this.__scroller.children) {
                        el.render?.(true);
                    }
                });
            }
        },
        focusedIndex: {
            $def: 0,
            set(n) {
                this._collapseOtherGroupsForIndex(n, { force: true });
                this.selectedIndex = -1;
                this.debounce('focusedIndex', () => {
                    this.focusedTab?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
                    this._refreshOverflow();
                });
            }
        },
        iconSize: 16,
        maxWidth: 230,
        dimmed: false,
        defaultIcon: ''
    },
    get focused() {
        return this.items?.[this.focusedIndex];
    },
    _displayElementForTabIndex(index) {
        const entries = this.displayEntries;
        const pos = entries.findIndex(e => e.kind === 'tab' && e.index === index);
        if (pos < 0)
            return null;
        const els = this.__scroller ? [...(this.__scroller.querySelectorAll?.('oda-tabs-tab') || [])] : [];
        return els[pos] || null;
    },
    get focusedTab() {
        return this._displayElementForTabIndex(this.focusedIndex);
    },
    get __is_vertical() {
        return this.align === 'left' || this.align === 'right';
    },
    direction: {
        $type: String,
        $attr: true,
        get() {
            return this.__is_vertical ? 'vertical' : 'horizontal';
        }
    },
    get offsetSize() {
        return this.__is_vertical ? 'offsetHeight' : 'offsetWidth';
    },
    get offsetStart() {
        return this.__is_vertical ? 'offsetTop' : 'offsetLeft';
    },
    selectedIndex: -1,
    _onKeydown(e) {
        const visible = this.displayEntries.filter(entry => entry.kind === 'tab').map(entry => entry.index);
        if (!visible.length)
            return;
        const currentIndex = this.selectedIndex !== -1 && visible.includes(this.selectedIndex)
            ? this.selectedIndex
            : (visible.includes(this.focusedIndex) ? this.focusedIndex : visible[0]);
        const pos = Math.max(0, visible.indexOf(currentIndex));
        switch (e.key) {
            case 'Escape':
                this.selectedIndex = -1;
                this.focusedTab?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
                break;
            case ' ':
            case 'Enter':
                e.preventDefault();
                this.selectTab(currentIndex, e);
                break;
            case 'ArrowLeft':
            case 'ArrowUp':
                e.preventDefault();
                if (pos > 0) {
                    this.selectedIndex = visible[pos - 1];
                    this._displayElementForTabIndex(this.selectedIndex)?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
                }
                break;
            case 'ArrowRight':
            case 'ArrowDown':
                e.preventDefault();
                if (pos < visible.length - 1) {
                    this.selectedIndex = visible[pos + 1];
                    this._displayElementForTabIndex(this.selectedIndex)?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
                }
                break;
            case 'Home':
                e.preventDefault();
                this.selectTab(visible[0], e);
                break;
            case 'End':
                e.preventDefault();
                this.selectTab(visible[visible.length - 1], e);
                break;
        }
    }
});

const drag = {
    item: null,
    host: null,
    fromIndex: -1,
    toIndex: -1,
    pointer: 0,
    start: 0,
};

ODA({
    is: 'oda-tabs-tab',
    template: /*html*/`
        <style>
            :host {
                display: flex;
                flex: 0 1 auto;
                min-width: 34px;
                max-width: 230px;
                height: 30px;
                border-radius: 8px;
                position: relative;
                overflow: hidden;
                cursor: pointer;
                user-select: none;
                box-sizing: border-box;
                transition: background-color var(--duration-fast) var(--easing),
                            box-shadow var(--duration-fast) var(--easing),
                            color var(--duration-fast) var(--easing),
                            opacity var(--duration-fast) var(--easing),
                            transform var(--duration-fast) var(--easing);
            }
            :host([no-icon]) {
                min-width: 56px;
            }
            :host([aria-selected="true"]) {
                flex: 0 0 auto;
                min-width: 88px;
                max-width: 270px;
                z-index: 1;
            }
            :host([icon-only]),
            :host([icon-only][aria-selected="true"]) {
                flex: 0 0 auto;
                min-width: 34px;
            }
            :host([no-shrink]) {
                flex: 0 0 auto;
                min-width: max-content;
                max-width: none;
            }
            :host([compact]) {
                height: 26px;
                border-radius: 8px;
            }
            :host([variant="pills"]) {
                flex: 0 0 auto;
                min-width: max-content;
                max-width: none;
                height: 28px;
                border-radius: 8px;
            }
            :host([variant="bar"]) {
                color: var(--content-color);
                fill: var(--content-color);
                opacity: 0.82;
            }
            :host([variant="bar"]:hover) {
                opacity: 1;
                background: color-mix(in oklch, var(--content-color) 6%, transparent);
            }
            :host([variant="bar"][aria-selected="true"]) {
                opacity: 1;
                background: var(--content-background);
                color: var(--accent-color);
                fill: var(--accent-color);
                box-shadow: var(--elevation-2);
                font-weight: 600;
            }
            :host([variant="rail"]) {
                color: var(--accent-back);
                fill: var(--accent-back);
                opacity: 0.88;
                background: color-mix(in srgb, var(--tab-tint, transparent) 18%, transparent);
                box-shadow: inset 3px 0 0 0 var(--tab-tint, transparent);
            }
            :host([variant="rail"]:not([in-group]):not([kind="divider"]):not([kind="group"]):not([kind="group-close"])) {
                margin-right: 4px;
            }
            :host([variant="rail"]:hover) {
                opacity: 1;
                background: color-mix(in oklch, var(--accent-back) 14%, transparent);
                box-shadow: inset 3px 0 0 0 var(--tab-tint, transparent);
            }
            :host([variant="rail"][aria-selected="true"]) {
                opacity: 1;
                background: var(--light-background);
                color: var(--light-color);
                fill: var(--light-color);
                box-shadow: inset 3px 0 0 0 var(--tab-tint, transparent), 0 2px 6px var(--shadow-color);
                font-weight: 700;
            }
            /* Вкладки внутри контейнера группы: на 2px ниже (26px), radius 8px, тон группы чуть светлее контейнера. */
            :host([variant="rail"][in-group]) {
                position: relative;
                height: 26px;
                opacity: 1;
                background: color-mix(in srgb, var(--tab-tint, var(--muted-color)) 80%, #fff 20%);
                box-shadow: none;
                color: var(--tint-ink);
                fill: var(--tint-ink);
                border-radius: 8px;
                margin-right: 0;
                overflow: hidden;
            }
            :host([variant="rail"][in-group]) .panel {
                height: 100%;
                margin: 0;
                border-radius: 8px;
                background: transparent;
                color: inherit;
                fill: inherit;
                box-shadow: none;
                transition: background-color var(--duration-fast) var(--easing),
                            color var(--duration-fast) var(--easing),
                            box-shadow var(--duration-fast) var(--easing);
            }
            :host([variant="rail"][in-group]:hover) {
                background: color-mix(in srgb, var(--tab-tint, var(--muted-color)) 66%, #fff 34%);
                box-shadow: none;
                opacity: 1;
            }
            :host([variant="rail"][in-group]:not([aria-selected="true"]):hover) .panel {
                background: transparent;
            }
            :host([variant="rail"][in-group][aria-selected="true"]) {
                background: color-mix(in srgb, var(--tab-tint, var(--muted-color)) 12%, #fff 88%);
                color: #1c1c2b;
                fill: #1c1c2b;
                border: none;
                border-radius: 8px;
                box-shadow: 0 1px 2px color-mix(in srgb, #000 22%, transparent);
                font-weight: 700;
                overflow: hidden;
                opacity: 1;
            }
            :host([variant="rail"][in-group][aria-selected="true"]) .panel {
                background: transparent;
                color: #1c1c2b;
                fill: #1c1c2b;
                border-radius: 8px;
                box-shadow: none;
                font-weight: 700;
            }
            /* Вкладки закрепов — в рост группы и в тон футеру (без своей подложки). */
            :host([variant="rail"][in-group][fixed-group]) {
                height: 34px;
                background: transparent;
                color: var(--accent-back);
                fill: var(--accent-back);
                box-shadow: none;
            }
            :host([variant="rail"][in-group][fixed-group]) .panel {
                color: inherit;
                fill: inherit;
            }
            :host([variant="rail"][in-group][fixed-group][aria-selected="true"]) {
                background: color-mix(in oklch, var(--accent-back) 12%, transparent);
                color: var(--accent-back);
                fill: var(--accent-back);
            }
            :host([variant="rail"][in-group][fixed-group][aria-selected="true"]) .panel {
                background: transparent;
                color: inherit;
                fill: inherit;
            }
            /* Шапка закрепов без иконки; в раскрытом виде шапка не занимает места. */
            :host([kind="group"][fixed-group]:not([collapsed])) {
                display: none;
            }
            :host([kind="group"]) {
                flex: 0 0 auto;
                min-width: 28px;
                max-width: none;
                height: 26px;
                border-radius: 8px;
                overflow: visible;
                opacity: 1;
                cursor: pointer;
            }
            :host([variant="rail"][kind="group"]) {
                margin-right: 0;
                background: transparent;
                box-shadow: none;
            }
            :host([kind="group"]:not([variant="rail"])) {
                height: 26px;
                border-radius: 999px;
                background: transparent;
                box-shadow: none;
            }
            :host([kind="group"]:not([variant="rail"]):hover),
            :host([kind="group"]:not([variant="rail"])[aria-selected="true"]) {
                background: transparent;
                box-shadow: none;
                opacity: 1;
            }
            /* Крестик закрытия группы — пилюля в чернилах контейнера группы (та же геометрия, что метка количества). */
            :host([kind="group-close"]) {
                flex: 0 0 auto;
                width: auto;
                min-width: 0;
                max-width: none;
                height: 26px;
                margin-right: 0;
                background: transparent;
                box-shadow: none;
                color: var(--tint-ink, #fff);
                fill: var(--tint-ink, #fff);
                align-items: center;
                justify-content: center;
                opacity: 1;
                cursor: pointer;
                overflow: visible;
            }
            :host([kind="group-close"]:hover) {
                background: transparent;
                filter: none;
                opacity: 1;
            }
            :host([kind="divider"]) {
                flex: 0 0 auto;
                width: 1px;
                min-width: 1px;
                max-width: 1px;
                height: 22px;
                margin: 0 8px 0 4px;
                border-radius: 1px;
                background: color-mix(in oklch, var(--accent-back) 28%, transparent);
                box-shadow: none;
                opacity: 1;
                cursor: default;
            }
            :host([kind="divider"]:hover),
            :host([kind="divider"][aria-selected="true"]) {
                background: color-mix(in oklch, var(--accent-back) 28%, transparent);
                box-shadow: none;
                opacity: 1;
            }
            .group-pill {
                display: flex;
                align-items: center;
                justify-content: center;
                gap: 4px;
                height: 100%;
                padding: 0 8px;
                border-radius: 8px;
                border: 1px solid color-mix(in srgb, var(--tab-tint, var(--muted-color)) 70%, #fff 30%);
                background: var(--tab-tint, var(--muted-color));
                color: var(--tint-ink);
                fill: var(--tint-ink);
                font-size: 11.5px;
                font-weight: 700;
                letter-spacing: 0.015em;
                white-space: nowrap;
                box-sizing: border-box;
                cursor: pointer;
                user-select: none;
                opacity: 0.96;
                box-shadow: 0 1px 2px var(--shadow-color);
                transition: filter var(--duration-fast) var(--easing), opacity var(--duration-fast) var(--easing), box-shadow var(--duration-fast) var(--easing);
            }
            .group-pill:not(.collapsed) {
                padding: 0 8px;
            }
            .group-pill:hover {
                opacity: 1;
                filter: brightness(1.1);
            }
            .group-pill.has-active {
                opacity: 1;
                box-shadow: 0 0 0 1px color-mix(in oklch, var(--accent-back) 50%, transparent), 0 1px 3px var(--shadow-color);
            }
            /* В рейке шапка группы живёт внутри общего цветного контейнера: собственной подложки нет. */
            :host([variant="rail"][kind="group"]) .group-pill {
                background: transparent;
                border: none;
                box-shadow: none;
                padding: 0 6px;
                opacity: 1;
            }
            :host([variant="rail"][kind="group"]) .group-pill.has-active {
                box-shadow: none;
            }
            .group-icon {
                flex-shrink: 0;
                pointer-events: none;
            }
            /* Круглые С подложкой — бейдж стека и × вкладки. */
            .tab-badge,
            .close-btn {
                display: inline-flex;
                align-items: center;
                justify-content: center;
                min-width: 16px;
                height: 16px;
                padding: 0 4px;
                border-radius: 999px;
                font-size: 10px;
                font-weight: 600;
                line-height: 16px;
                text-align: center;
                box-sizing: border-box;
                background: color-mix(in oklch, currentColor 22%, transparent);
                color: inherit;
                box-shadow: none;
                flex-shrink: 0;
            }
            .close-btn {
                width: 16px;
                padding: 0;
                cursor: pointer;
            }
            /* Контролы группы — НЕ круглые, БЕЗ подложки: число закрытой группы в шапке / × в конце открытой. */
            .group-count,
            .group-close {
                display: inline-flex;
                align-items: center;
                justify-content: center;
                min-width: 14px;
                height: 16px;
                padding: 0 2px;
                border-radius: 4px;
                font-size: 11px;
                font-weight: 700;
                line-height: 16px;
                text-align: center;
                box-sizing: border-box;
                background: transparent;
                color: inherit;
                box-shadow: none;
                flex-shrink: 0;
            }
            .group-close {
                width: 16px;
                cursor: pointer;
            }
            .group-close:hover {
                opacity: 0.75;
            }
            .divider {
                width: 100%;
                height: 100%;
                background: transparent;
            }
            :host([variant="pills"]) {
                color: var(--content-color);
                fill: var(--content-color);
                opacity: 0.78;
            }
            :host([variant="pills"]:hover) {
                opacity: 1;
                background: color-mix(in oklch, var(--content-color) 6%, transparent);
            }
            :host([variant="pills"][aria-selected="true"]) {
                opacity: 1;
                background: var(--content-background);
                color: var(--accent-color);
                fill: var(--accent-color);
                box-shadow: var(--elevation-1);
                font-weight: 600;
            }
            :host([selected]) {
                outline: 2px solid var(--focus-ring-color);
                outline-offset: -2px;
            }
            :host([disabled]) {
                opacity: 0.45;
                pointer-events: none;
            }
            .panel {
                position: relative;
                display: flex;
                align-items: center;
                width: 100%;
                min-width: 0;
                height: 100%;
                padding: 0 9px;
                box-sizing: border-box;
                overflow: hidden;
            }
            :host([variant="pills"]) .panel {
                padding: 0 11px;
            }
            .tab-icon {
                flex-shrink: 0;
            }
            .tab-label {
                flex: 1 1 0;
                min-width: 0;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
                font-size: 13px;
                line-height: 1.25;
                margin-left: 6px;
            }
            :host([no-icon]) .tab-label {
                margin-left: 0;
            }
            :host([variant="pills"]) .tab-label,
            :host([compact]) .tab-label {
                font-size: 12.5px;
            }
            .tab-badge {
                margin-left: 6px;
            }
            .tab-tail {
                display: inline-flex;
                align-items: center;
                justify-content: center;
                flex-shrink: 0;
                width: 0;
                margin-left: 0;
                opacity: 1;
                overflow: visible;
            }
            .tab-tail.is-dirty,
            .tab-tail.is-pinned,
            .tab-tail.is-error {
                width: 18px;
                margin-left: 4px;
            }
            .tab-tail.can-close {
                width: 20px;
                margin-left: 4px;
            }
            .tab-tail.is-dirty.is-pinned,
            .tab-tail.can-close.is-dirty,
            .tab-tail.can-close.is-error {
                width: 28px;
                gap: 2px;
            }
            .dirty-dot {
                width: 7px;
                height: 7px;
                border-radius: 50%;
                background: var(--accent-color);
                display: block;
            }
            :host([variant="rail"]:not([aria-selected="true"])) .dirty-dot {
                background: var(--accent-back);
            }
            .error-mark {
                display: inline-flex;
                align-items: center;
                justify-content: center;
                width: 16px;
                height: 16px;
                flex-shrink: 0;
                color: inherit;
            }
            .close-btn {
                pointer-events: auto;
                opacity: 0.92;
                transition: background-color var(--duration-fast) var(--easing), opacity var(--duration-fast) var(--easing);
            }
            :host([aria-selected="true"]) .close-btn,
            :host(:hover) .close-btn {
                opacity: 1;
            }
            :host(:hover) .close-btn:hover,
            .close-btn:hover {
                opacity: 1;
                background: color-mix(in oklch, currentColor 28%, transparent);
            }
            .pin-mark {
                display: inline-flex;
                align-items: center;
                justify-content: center;
                width: 18px;
                height: 18px;
                flex-shrink: 0;
                color: var(--warning-color);
            }
            :host([kind="stack"]) .panel {
                gap: 0;
            }
            :host([kind="stack"]) .tab-badge {
                font-variant-numeric: tabular-nums;
            }
        </style>
        <div class="group-pill" ~if="isGroup"
            ~class="{ 'has-active': groupHasActive, collapsed: groupCollapsed, 'group-fixed': fixedGroup }"
            :title="tooltip" :aria-label="tooltip"
            @tap.stop="toggleGroupTap($event)">
            <oda-icon class="group-icon" ~if="!fixedGroup" :icon="groupIcon" :icon-size="15"></oda-icon>
            <span class="group-count" ~if="showGroupCount">{{badgeText}}</span>
        </div>
        <div class="group-close" ~if="isGroupClose" :title="groupCloseTitle" :aria-label="groupCloseTitle" @tap.stop="closeGroupTap($event)" @pointerdown.stop>
            <oda-icon icon="icons:close" :icon-size="13"></oda-icon>
        </div>
        <div class="divider" ~if="isDivider"></div>
        <div class="panel" ~if="!isGroup && !isGroupClose && !isDivider" :title="tooltip" @tap="focus($event)">
            <oda-icon class="tab-icon" ~if="hasIcon" :icon="resolvedIcon" :icon-size="resolvedIconSize"></oda-icon>
            <span class="tab-label" ~if="label">{{label}}</span>
            <span class="tab-badge" ~if="showBadge">{{badgeText}}</span>
            <span class="tab-tail"
                ~class="{ 'has-tail': canClose || isDirty || isPinned || isError, 'can-close': canClose, 'is-dirty': isDirty, 'is-pinned': isPinned, 'is-error': isError }"
                ~if="canClose || isDirty || isPinned || isError">
                <span class="dirty-dot" ~if="isDirty" title="Есть несохранённые изменения"></span>
                <span class="error-mark" ~if="isError" :title="errorTitle">
                    <oda-icon icon="carbon:warning" :icon-size="14"></oda-icon>
                </span>
                <span class="pin-mark" ~if="showPin" title="Вкладка закреплена">
                    <oda-icon icon="carbon:pin-filled" :icon-size="12"></oda-icon>
                </span>
                <span class="close-btn" ~if="canClose" title="Закрыть" @tap.stop="close($event)" @pointerdown.stop>
                    <oda-icon icon="icons:close" :icon-size="13"></oda-icon>
                </span>
            </span>
        </div>
    `,
    variant: {
        $attr: true,
        get() {
            return this.host?.variant || 'bar';
        }
    },
    compact: {
        $attr: true,
        $type: Boolean,
        get() {
            return Boolean(this.host?.compact);
        }
    },
    noShrink: {
        $attr: true,
        $type: Boolean,
        get() {
            return Boolean(this.host?.noShrink);
        }
    },
    noIcon: {
        $attr: true,
        $type: Boolean,
        get() {
            return !this.hasIcon;
        }
    },
    iconOnly: {
        $attr: true,
        $type: Boolean,
        get() {
            return this.hasIcon && !this.label;
        }
    },
    kind: {
        $attr: true,
        $def: 'tab'
    },
    inGroup: {
        $attr: true,
        $type: Boolean,
        get() {
            return Boolean(this.entry?.inGroup);
        }
    },
    groupPos: {
        $attr: true,
        $def: '',
        get() {
            return String(this.entry?.groupPos || '');
        }
    },
    firstGroup: {
        $attr: true,
        $type: Boolean,
        get() {
            return Boolean(this.entry?.firstGroup);
        }
    },
    fixedGroup: {
        $attr: true,
        $type: Boolean,
        get() {
            return Boolean(this.entry?.fixed);
        }
    },
    groupEnd: {
        $attr: true,
        $type: Boolean,
        get() {
            return Boolean(this.entry?.groupEnd);
        }
    },
    entry: null,
    tint: {
        $def: '',
        set(v) {
            this.style?.setProperty('--tab-tint', v || '');
        }
    },
    get isGroup() {
        return this.entry?.kind === 'group';
    },
    get isStack() {
        return this.entry?.kind === 'stack' || this.item?.kind === 'stack';
    },
    get isDivider() {
        return this.entry?.kind === 'divider';
    },
    get isGroupClose() {
        return this.entry?.kind === 'group-close';
    },

    get isPinned() {
        return Boolean(this.item?.pinned);
    },
    get showPin() {
        return this.isPinned && !this.canClose && !this.isGroup && !this.isGroupClose && !this.isDivider && !this.isStack;
    },
    get groupHasActive() {
        return Boolean(this.entry?.hasActive);
    },
    get groupCollapsed() {
        return Boolean(this.entry?.collapsed);
    },
    collapsed: {
        $attr: true,
        $type: Boolean,
        get() {
            return this.groupCollapsed;
        }
    },
    get groupIcon() {
        return this.entry?.icon || 'icons:dashboard';
    },
    get showGroupCount() {
        return this.isGroup && this.groupCollapsed && Number(this.entry?.count) > 0;
    },
    get groupCloseTitle() {
        return `Закрыть группу ${this.entry?.label || ''}`.trim();
    },
    get hasIcon() {
        return Boolean(this.resolvedIcon);
    },
    get resolvedIcon() {
        // Если иконки у вкладки нет — не рисуем и не резервируем под неё место.
        return this.item?.icon || this.host?.defaultIcon || '';
    },
    get resolvedIconSize() {
        return this.host?.compact ? 14 : (this.host?.iconSize || 16);
    },
    get canClose() {
        if (this.isGroup || this.isGroupClose || this.isDivider)
            return false;
        return Boolean(this.host?.isTabClosable?.(this.item));
    },
    get isDirty() {
        return !this.isGroup && !this.isGroupClose && !this.isDivider && Boolean(this.item?.dirty);
    },
    get isError() {
        return !this.isGroup && !this.isGroupClose && !this.isDivider && Boolean(this.item?.error);
    },
    get errorTitle() {
        return String(this.item?.errorTitle || this.item?.title || 'Ошибка загрузки');
    },
    get label() {
        if (this.isGroup)
            return this.entry?.label || this.entry?.group || '';
        return this.item?.label || '';
    },
    get tooltip() {
        if (this.isGroup) {
            const count = Number(this.entry?.count || 0);
            return `${this.label} (${count}) — ${this.groupCollapsed ? 'развернуть' : 'свернуть'}`;
        }
        if (this.isGroupClose)
            return this.groupCloseTitle;
        if (this.isDivider)
            return '';
        return this.item?.title || this.label || '';
    },
    get showBadge() {
        if (this.isGroup)
            return false;
        const c = this.item?.count;
        return c !== undefined && c !== null && c !== '' && c !== 0 && c !== '0' || Boolean(this.item?.showZeroCount && c === 0);
    },
    get badgeText() {
        if (this.isGroup)
            return String(this.entry?.count ?? '');
        return String(this.item?.count ?? '');
    },
    get disabled() {
        return Boolean(this.item?.disabled);
    },
    $listeners: {
        mousedown(e) {
            if (e.button === 1 && this.canClose && !this.isGroup && !this.isGroupClose && !this.isDivider)
                e.preventDefault();
        },
        auxclick(e) {
            if (e.button === 1 && this.canClose && !this.isGroup && !this.isGroupClose && !this.isDivider) {
                e.preventDefault();
                e.stopPropagation();
                this.close(e);
            }
        },
        contextmenu(e) {
            if (this.isGroup) {
                if (!this.fixedGroup)
                    this.host?._openGroupContextMenu?.(this.entry?.group, e);
                return;
            }
            if (this.isDivider || this.isGroupClose)
                return;
            if (this.isStack) {
                const ev = new CustomEvent('stack-contextmenu', {
                    detail: { item: this.item, index: this.index, event: e, anchor: this },
                    bubbles: true,
                    composed: true,
                    cancelable: true,
                });
                const target = this.host || this;
                target.dispatchEvent(ev);
                if (ev.defaultPrevented)
                    return;
            }
            this.host?._openTabContextMenu?.(this.index, e);
        },
        dragstart(e) {
            if (!this.host?.allowDrag) {
                e.preventDefault();
                return;
            }
            e.dataTransfer.setData('text/plain', String(this.index));
            e.dataTransfer.setDragImage(document.createElement('img'), 0, 0);
            e.dataTransfer.effectAllowed = 'move';
            drag.item = this;
            drag.host = this.host;
            drag.fromIndex = this.index;
            drag.toIndex = this.index;
            drag.pointer = this.host.__is_vertical ? e.offsetY : e.offsetX;
            drag.start = this.host.__is_vertical ? e.clientY : e.clientX;
            this.style.transition = 'none';
            this.style.zIndex = 2;
            this.style.opacity = '0.85';
        },
        dragend() {
            const scroller = this.host?.__scroller;
            if (scroller) {
                for (const el of scroller.querySelectorAll('oda-tabs-tab')) {
                    el.style.transform = '';
                }
            }
            this.style.transform = '';
            this.style.transition = '';
            this.style.zIndex = '';
            this.style.opacity = '';
            drag.item = null;
            drag.host = null;
            drag.fromIndex = -1;
            drag.toIndex = -1;
        },
        drop(e) {
            e.preventDefault();
            if (!drag.item || drag.host !== this.host)
                return;
            const fromIndex = drag.fromIndex;
            const toIndex = drag.toIndex >= 0 ? drag.toIndex : this.index;
            const scroller = this.host?.__scroller;
            if (scroller) {
                for (const el of scroller.querySelectorAll('oda-tabs-tab')) {
                    el.style.transform = '';
                }
            }
            if (fromIndex < 0 || toIndex < 0 || fromIndex === toIndex)
                return;
            const next = [...(this.host.items || [])];
            const focusedItem = next[this.host.focusedIndex];
            const [moved] = next.splice(fromIndex, 1);
            next.splice(toIndex, 0, moved);
            this.host.items = next;
            if (focusedItem) {
                const newFocused = next.indexOf(focusedItem);
                if (newFocused >= 0)
                    this.host.focusedIndex = newFocused;
            }
            this.host.dispatchEvent(new CustomEvent('reorder', {
                detail: { items: next, fromIndex, toIndex },
                bubbles: true,
                composed: true,
            }));
        }
    },
    index: -1,
    item: null,
    focus(e) {
        if (this.isGroup || this.isGroupClose || this.isDivider)
            return;
        if (this.isStack) {
            e?.preventDefault?.();
            const ev = new CustomEvent('stack-tap', {
                detail: { item: this.item, index: this.index, event: e, anchor: this },
                bubbles: true,
                composed: true,
                cancelable: true,
            });
            const target = this.host || this;
            target.dispatchEvent(ev);
            if (!ev.defaultPrevented && Array.isArray(this.item?.items) && this.item.items[0]?.url) {
                const first = this.item.items[0];
                const idx = (this.host?.items || []).findIndex(it => it?.url === first.url);
                if (idx >= 0) this.host?.selectTab?.(idx, e);
            }
            return;
        }
        this.host?.selectTab?.(this.index, e);
    },
    toggleGroupTap(e) {
        e?.stopPropagation?.();
        e?.preventDefault?.();
        this.host?.toggleGroup?.(this.entry?.group, e);
    },
    closeGroupTap(e) {
        e?.stopPropagation?.();
        e?.preventDefault?.();
        if (this.fixedGroup || !this.entry?.group || this.entry.group === PINNED_GROUP_KEY)
            return;
        this.host?.requestCloseGroup?.(this.entry.group, e);
    },
    close(e) {
        e?.stopPropagation?.();
        if (this.isGroup || this.isGroupClose || this.isDivider)
            return;
        this.host?.requestCloseTab?.(this.index, e);
    }
});
