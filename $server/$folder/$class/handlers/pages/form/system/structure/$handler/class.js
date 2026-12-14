/**
 * Единая вкладка «Система → Структура» (`form/system/structure`) на базовом `$class`:
 * - целиком построена на стандартных компонентах WORK (`item-tree`, `item-node`, `item-icon`);
 * - корневой узел всегда видим и раскрыт (`pin-root`), без стрелки сворачивания;
 * - напротив всех `$structure` — выбор ответственного `USER` (и временного замещения) с отрисовкой реальных `$user`/`$structure` через `<item-node>`;
 * - для классов и плагинов — переключение активности и настройка доступа ролей (`LINKS`: `— / R / W / C / D`);
 * - на роли — также сужаемая матрица делегированных `LINKS` от родителя на базе `<item-tree>`;
 * - самая правая кнопка в каждой строке (где разрешены дочерние) — `+` создание дочернего элемента.
 */

const ACCESS_ORDER = ['none', 'read', 'write', 'create', 'delete'];
const ACCESS_RANK = { none: 0, read: 1, write: 2, create: 3, delete: 4 };
const ACCESS_SHORT = { none: '—', read: 'R', write: 'W', create: 'C', delete: 'D' };
const ACCESS_TITLE = {
    none: 'Нет доступа',
    read: 'R — чтение и отчёты',
    write: 'W — изменение и проведение',
    create: 'C — создание объектов',
    delete: 'D — удаление и восстановление',
};

function normPath(p) {
    const s = String(p || '').trim().replace(/\\/g, '/').replace(/\/+$/, '');
    return s || '/';
}

function resolveLinkInList(links, clsPath) {
    const p = normPath(clsPath);
    let best = null;
    let bestLen = -1;
    for (const l of Array.isArray(links) ? links : []) {
        if (!l?.id)
            continue;
        const lid = normPath(l.id);
        if (p !== lid && !p.startsWith(lid + '/'))
            continue;
        if (lid.length > bestLen) {
            best = l;
            bestLen = lid.length;
        }
    }
    return best;
}

function isExcludedRootBranchItem(c) {
    const d = c?.DATA || {};
    return Boolean(
        d.usersContainer
        || d.modulesContainer
        || d.modelsContainer
        || d.isNodesContainer
        || d.isRegistry
        || d.isNodeRoot
        || d.isMountedRemote
    );
}

function structureSortRank(c) {
    const d = c?.DATA || {};
    if (d.isRole === true) return 0;
    if (d.isProject === true || d.isStructure === true) return 1;
    if (d.modulesContainer === true) return 2;
    if (d.container === true) return 3;
    if (d.category !== undefined || d.mcp === true || d.isModule === true) return 4;
    return 5;
}

function collectTreePathsAndMeta(nodes, outMap) {
    for (const n of Array.isArray(nodes) ? nodes : []) {
        if (!n?.path)
            continue;
        const p = normPath(n.path);
        outMap.set(p, n);
        if (Array.isArray(n.children) && n.children.length)
            collectTreePathsAndMeta(n.children, outMap);
    }
}

const regComp = typeof WORK === 'function' ? WORK : (typeof ODA === 'function' ? ODA : null);

/** Суффикс строки выбора структуры в пикере `USER` (внутри `<item-tree>`). */
if (regComp && !customElements.get('struct-picker-suffix')) {
    regComp({
        is: 'struct-picker-suffix',
        template: /* html */`
            <style>
                :host {
                    @apply --horizontal;
                    align-items: center;
                    gap: 6px;
                    margin-left: auto;
                    flex: none;
                }
                .tag {
                    font-size: 11px;
                    padding: 1px 6px;
                    border-radius: 999px;
                    color: var(--muted-color);
                    background: var(--subtle-background);
                }
                .tag.sel {
                    background: color-mix(in srgb, var(--accent-color, #2563eb) 14%, transparent);
                    color: var(--accent-color, #2563eb);
                    font-weight: 600;
                }
                .tag.forbid {
                    opacity: 0.55;
                }
            </style>
            <span class="tag sel" ~if="isSelected">выбрано</span>
            <span class="tag forbid" ~if="isForbidden">недоступно</span>
        `,
        $item: null,
        context: null,
        get itemPath() { return normPath(this.$item?.short || this.$item?.path || ''); },
        get isSelected() {
            const sel = this.context?.currentValue;
            return Boolean(sel && normPath(sel) === this.itemPath);
        },
        get isForbidden() {
            const fp = this.context?.forbiddenPath;
            if (!fp)
                return false;
            const nfp = normPath(fp);
            return this.itemPath === nfp || this.itemPath.startsWith(nfp + '/');
        },
    });
}

/** Попап выбора ответственного `USER` (пользователи и дерево структур на `<item-node>` / `<item-tree>`). */
if (regComp && !customElements.get('struct-user-picker')) {
    regComp({
        is: 'struct-user-picker',
        imports: 'oda//icon, ~/lib//node, ~/lib//tree',
        template: /* html */`
            <style>
                :host {
                    @apply --vertical;
                    width: 360px;
                    max-width: 92vw;
                    max-height: 460px;
                    padding: 8px;
                    gap: 6px;
                    box-sizing: border-box;
                    font-size: 13px;
                    color: var(--content-color);
                    background: var(--content-background);
                }
                .search {
                    padding: 6px 9px;
                    border: 1px solid var(--subtle-border);
                    border-radius: 6px;
                    background: var(--content-background);
                    color: var(--content-color);
                    font-size: 12.5px;
                    outline: none;
                }
                .search:focus { border-color: var(--accent-color, #2563eb); }
                .list {
                    @apply --vertical;
                    @apply --flex;
                    min-height: 0;
                    overflow-y: auto;
                    gap: 2px;
                }
                .sec-label {
                    font-size: 10.5px;
                    font-weight: 700;
                    text-transform: uppercase;
                    letter-spacing: 0.04em;
                    color: var(--muted-color);
                    padding: 6px 8px 2px;
                }
                .opt {
                    @apply --horizontal;
                    align-items: center;
                    gap: 8px;
                    padding: 5px 8px;
                    border-radius: 6px;
                    cursor: pointer;
                }
                .opt:hover { background: var(--subtle-background); }
                .opt.selected {
                    background: color-mix(in srgb, var(--accent-color, #2563eb) 12%, transparent);
                    color: var(--accent-color, #2563eb);
                    font-weight: 600;
                }
                .opt-main { @apply --vertical; @apply --flex; min-width: 0; }
                .opt-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
                .opt-sub { font-size: 11px; color: var(--muted-color); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
                .struct-tree-box {
                    border: 1px solid var(--subtle-border);
                    border-radius: 8px;
                    padding: 4px;
                    max-height: 220px;
                    overflow: auto;
                }
                .empty { padding: 12px 8px; text-align: center; color: var(--muted-color); font-size: 12px; }
                .busy-row { @apply --horizontal; align-items: center; justify-content: center; gap: 6px; padding: 12px; color: var(--muted-color); font-size: 12px; }
            </style>
            <input class="search" type="search" placeholder="Поиск пользователя…" :value="query" @input="query = $event.target.value" @keydown.stop>
            <div class="list">
                <div class="opt" ~if="allowInherit && !query.trim()" ~class="{ selected: !currentValue }" @tap="pick('')">
                    <item-node ~if="inheritUserItem" compact :interactive="false" :inherit="true" :$item="inheritUserItem" :icon-size="22" label-prefix="Наследуется: " subtitle="Убрать собственное назначение" flex></item-node>
                    <div class="opt-main" ~if="!inheritUserItem">
                        <span class="opt-name">{{inheritOptionText}}</span>
                        <span class="opt-sub">Убрать собственное назначение</span>
                    </div>
                </div>
                <div class="sec-label" ~if="filteredUserItems.length || showSpecialGroups">Пользователи</div>
                <div class="busy-row" ~if="loadingUsers">
                    <oda-icon icon="spinners:3-dots-bounce" :icon-size="18"></oda-icon>
                    <span>Загрузка пользователей…</span>
                </div>
                <div class="opt" ~for="filteredUserItems" ~class="{ selected: currentValue === $for.item.id }" @tap="pick($for.item.id)">
                    <item-node compact :interactive="false" :$item="$for.item" :icon-size="22" :subtitle="userSubtitle($for.item)" flex></item-node>
                </div>
                <div class="opt" ~if="showUsersGroup" ~class="{ selected: currentValue === 'USERS' }" @tap="pick('USERS')">
                    <item-node ~if="usersContainerItem" compact :interactive="false" :$item="usersContainerItem" :icon-size="22" subtitle="Все пользователи (USERS)" flex></item-node>
                    <div class="opt-main" ~if="!usersContainerItem">
                        <span class="opt-name">Все пользователи (USERS)</span>
                    </div>
                </div>
                <div class="opt" ~if="showGuestsGroup" ~class="{ selected: currentValue === 'GUESTS' }" @tap="pick('GUESTS')">
                    <oda-icon icon="icons:language" icon-size="18"></oda-icon>
                    <div class="opt-main">
                        <span class="opt-name">Гости (GUESTS)</span>
                    </div>
                </div>
                <div class="empty" ~if="!loadingUsers && !filteredUserItems.length && !showSpecialGroups && !showStructures">Никого не найдено</div>
                <div class="sec-label" ~if="showStructures">Структуры (ссылка)</div>
                <div class="struct-tree-box" ~if="showStructures">
                    <item-tree
                        :$item="structuresRootItem"
                        pin-root
                        compact-rows
                        clean-structure
                        :expand-depth="2"
                        :only-classes="true"
                        :hide-files="true"
                        :auto-run="true"
                        :restore-state="false"
                        :item-filter="pickerStructFilter"
                        :node-context="selfPicker"
                        row-suffix-template="struct-picker-suffix"
                        :execute="onPickStructureItem">
                    </item-tree>
                </div>
            </div>
        `,
        userItems: [],
        usersContainerItem: null,
        inheritUserItem: null,
        loadingUsers: false,
        allowInherit: false,
        inheritOptionText: 'Наследуется',
        allowStructures: false,
        structuresRootItem: null,
        forbiddenPath: '',
        currentValue: '',
        query: '',
        get selfPicker() { return this; },
        get pickerStructFilter() {
            return (items, parent) => {
                const isRoot = !parent || parent.path === '/' || parent.DATA?.isServer === true;
                return (items || []).filter(c => {
                    if (!c || !(c instanceof CORE.$class))
                        return false;
                    if (isRoot && isExcludedRootBranchItem(c))
                        return false;
                    const d = c.DATA || {};
                    return Boolean(d.isStructure || d.isProject || d.isRole || d.container);
                });
            };
        },
        get onPickStructureItem() {
            return (item) => {
                const p = normPath(item?.short || item?.path || '');
                if (!p)
                    return;
                const fp = this.forbiddenPath ? normPath(this.forbiddenPath) : '';
                if (fp && (p === fp || p.startsWith(fp + '/')))
                    return;
                if (item?.DATA?.container && !item?.DATA?.isStructure)
                    return;
                this.pick(p);
            };
        },
        get showStructures() {
            return Boolean(this.allowStructures && this.structuresRootItem && !this.query.trim());
        },
        get filteredUserItems() {
            const q = String(this.query || '').trim().toLowerCase();
            const base = Array.isArray(this.userItems) ? this.userItems : [];
            if (!q)
                return base;
            return base.filter(u =>
                String(u?.label || u?.DATA?.label || '').toLowerCase().includes(q)
                || String(u?.id || '').toLowerCase().includes(q)
                || String(u?.DATA?.email || '').toLowerCase().includes(q)
            );
        },
        get showUsersGroup() {
            if (!this.allowInherit)
                return false;
            const q = String(this.query || '').trim().toLowerCase();
            return !q || 'все пользователи users'.includes(q);
        },
        get showGuestsGroup() {
            if (!this.allowInherit)
                return false;
            const q = String(this.query || '').trim().toLowerCase();
            return !q || 'гости guests'.includes(q);
        },
        get showSpecialGroups() {
            return this.showUsersGroup || this.showGuestsGroup;
        },
        userSubtitle(u) {
            const email = String(u?.DATA?.email || '').trim();
            const lbl = String(u?.label || u?.DATA?.label || '').trim();
            return email && email !== lbl ? email : '';
        },
        pick(val) {
            this.parentElement?.close?.(val);
        },
    });
}

/** Попап подключения системного плагина (отрисовка через `<item-node>`). */
if (regComp && !customElements.get('struct-plugin-picker')) {
    regComp({
        is: 'struct-plugin-picker',
        imports: 'oda//icon, ~/lib//node',
        template: /* html */`
            <style>
                :host {
                    @apply --vertical;
                    padding: 6px;
                    min-width: 280px;
                    max-width: 400px;
                    max-height: 360px;
                    overflow-y: auto;
                    font-size: 13px;
                }
                .row {
                    @apply --horizontal;
                    align-items: center;
                    gap: 8px;
                    padding: 6px 10px;
                    border-radius: 6px;
                    cursor: pointer;
                }
                .row:hover { background: var(--accent-soft, rgba(37, 99, 235, 0.1)); }
                .row[disabled] { opacity: .5; cursor: default; }
                .hint { margin-left: auto; font-size: 11px; color: var(--muted-color); flex: none; }
            </style>
            <div class="row" ~for="entries" :disabled="$for.item.installed" @tap="pick($for.item)">
                <item-node ~if="$for.item.item" compact :interactive="false" :$item="$for.item.item" :icon-size="20" flex></item-node>
                <span ~if="!$for.item.item">{{$for.item.label}}</span>
                <span class="hint" ~if="$for.item.installed">подключён</span>
                <span class="hint" ~if="!$for.item.installed && $for.item.group">{{$for.item.group}}</span>
            </div>
        `,
        entries: [],
        pick(entry) {
            if (entry?.installed)
                return;
            this.parentElement?.close?.(entry);
        },
    });
}

/** Попап настройки доступа ролей (LINKS) к конкретному классу/плагину — роли рендерятся через `<item-node>`. */
if (regComp && !customElements.get('struct-role-access-popover')) {
    regComp({
        is: 'struct-role-access-popover',
        imports: 'oda//icon, ~/lib//node',
        template: /* html */`
            <style>
                :host {
                    @apply --vertical;
                    width: 400px;
                    max-width: 92vw;
                    max-height: 420px;
                    padding: 8px;
                    gap: 4px;
                    box-sizing: border-box;
                    font-size: 13px;
                    color: var(--content-color);
                    background: var(--content-background);
                }
                .legend {
                    @apply --horizontal;
                    gap: 8px;
                    flex-wrap: wrap;
                    font-size: 11px;
                    color: var(--muted-color);
                    padding: 4px 8px 6px;
                    border-bottom: 1px solid var(--subtle-border);
                }
                .list {
                    @apply --vertical;
                    overflow-y: auto;
                    gap: 2px;
                }
                .rrow {
                    @apply --horizontal;
                    align-items: center;
                    gap: 6px;
                    padding: 4px 8px;
                    border-radius: 6px;
                }
                .rrow:hover { background: var(--subtle-background); }
                .rwcd {
                    @apply --horizontal;
                    flex: none;
                    gap: 2px;
                    padding: 2px;
                    border-radius: 6px;
                    background: var(--subtle-background);
                    border: 1px solid var(--subtle-border);
                }
                .rwcd button {
                    min-width: 22px;
                    height: 22px;
                    padding: 0 5px;
                    border: none;
                    border-radius: 4px;
                    background: transparent;
                    color: var(--muted-color);
                    font-size: 11px;
                    font-weight: 600;
                    cursor: pointer;
                }
                .rwcd button:hover:not(:disabled) {
                    background: color-mix(in srgb, var(--accent-color, #2563eb) 14%, transparent);
                    color: var(--content-color);
                }
                .rwcd button.active {
                    background: var(--accent-color, #2563eb);
                    color: #fff;
                }
                .rwcd button.active.lvl-none {
                    background: color-mix(in srgb, var(--muted-color) 35%, transparent);
                    color: var(--content-color);
                }
                .rwcd button.inherited {
                    background: color-mix(in srgb, var(--accent-color, #2563eb) 22%, transparent);
                    color: var(--accent-color, #2563eb);
                }
                .rwcd button:disabled { opacity: 0.3; cursor: not-allowed; }
                .empty { padding: 14px; text-align: center; color: var(--muted-color); font-size: 12px; }
            </style>
            <div class="legend">
                <span><b>—</b> нет</span>
                <span><b>R</b> чтение</span>
                <span><b>W</b> правка</span>
                <span><b>C</b> создание</span>
                <span><b>D</b> удаление</span>
            </div>
            <div class="list" ~if="roles.length">
                <div class="rrow" ~for="roles" :style="roleIndent($for.item)">
                    <item-node ~if="roleItemOf($for.item)" compact :interactive="false" :$item="roleItemOf($for.item)" :icon-size="18" flex style="min-width:0;"></item-node>
                    <span ~if="!roleItemOf($for.item)" flex>{{$for.item.label || $for.item.path}}</span>
                    <div class="rwcd">
                        <button type="button" ~for="levels"
                            ~class="btnClass($for.$for.item, $for.item)"
                            :disabled="!$for.$for.item.canManage"
                            :title="levelTitle($for.item)"
                            @tap.stop="setLevel($for.$for.item, $for.item)">{{shortLabel($for.item)}}</button>
                    </div>
                </div>
            </div>
            <div class="empty" ~if="!roles.length">В проекте пока нет ролей для назначения доступа.</div>
        `,
        targetPath: '',
        roles: [],
        controller: null,
        tick: 0,
        get levels() { return ACCESS_ORDER; },
        shortLabel(lvl) { return ACCESS_SHORT[lvl] || lvl; },
        levelTitle(lvl) { return ACCESS_TITLE[lvl] || lvl; },
        roleIndent(role) {
            return `padding-left: ${8 + (Number(role?.depth) || 0) * 14}px;`;
        },
        roleItemOf(role) {
            void this.tick;
            void this.controller?.itemCacheVersion;
            return this.controller?.getCachedItem?.(role?.path) || null;
        },
        _stateOf(role) {
            void this.tick;
            const p = normPath(this.targetPath);
            const ownExact = (role?.ownLinks || []).find(l => normPath(l.id) === p) || null;
            const effBest = resolveLinkInList(role?.effectiveLinks || [], p);
            return {
                isExplicit: Boolean(ownExact),
                level: effBest?.access || 'none',
            };
        },
        btnClass(role, lvl) {
            const st = this._stateOf(role);
            if (st.isExplicit && st.level === lvl)
                return `active lvl-${lvl}`;
            if (!st.isExplicit && st.level === lvl && lvl !== 'none')
                return 'inherited';
            return '';
        },
        async setLevel(role, lvl) {
            if (!role?.canManage || !this.controller)
                return;
            await this.controller.setRoleLinkAccess(role, this.targetPath, lvl);
            this.roles = [...(this.controller.rolesInScope || [])];
            this.tick++;
        },
    });
}

/** Суффикс строки в дереве LINKS для `$role` (внутри стандартного `<item-tree>` → `<item-node>`). */
if (regComp && !customElements.get('struct-link-controls')) {
    regComp({
        is: 'struct-link-controls',
        template: /* html */`
            <style>
                :host {
                    @apply --horizontal;
                    align-items: center;
                    gap: 6px;
                    margin-left: auto;
                    flex: none;
                }
                .cap {
                    font-size: 11px;
                    color: light-dark(#b45309, #fbbf24);
                    background: light-dark(#fef3c7, rgba(245, 158, 11, 0.18));
                    padding: 1px 6px;
                    border-radius: 999px;
                    flex: none;
                }
                .rwcd {
                    @apply --horizontal;
                    flex: none;
                    gap: 2px;
                    padding: 2px;
                    border-radius: 6px;
                    background: var(--subtle-background);
                    border: 1px solid var(--subtle-border);
                }
                .rwcd button {
                    min-width: 24px;
                    height: 22px;
                    padding: 0 5px;
                    border: none;
                    border-radius: 4px;
                    background: transparent;
                    color: var(--muted-color);
                    font-size: 11px;
                    font-weight: 600;
                    cursor: pointer;
                }
                .rwcd button:hover:not(:disabled) {
                    background: color-mix(in srgb, var(--accent-color, #2563eb) 14%, transparent);
                    color: var(--content-color);
                }
                .rwcd button.active {
                    background: var(--accent-color, #2563eb);
                    color: #fff;
                }
                .rwcd button.active.lvl-none {
                    background: color-mix(in srgb, var(--muted-color) 35%, transparent);
                    color: var(--content-color);
                }
                .rwcd button.inherited {
                    background: color-mix(in srgb, var(--accent-color, #2563eb) 22%, transparent);
                    color: var(--accent-color, #2563eb);
                }
                .rwcd button:disabled { opacity: 0.28; cursor: not-allowed; }
            </style>
            <span class="cap" ~if="cappedByParent" :title="cappedHint">{{cappedText}}</span>
            <div class="rwcd" @tap.stop>
                <button type="button" ~for="levels"
                    ~class="btnClass($for.item)"
                    :disabled="isBtnDisabled($for.item)"
                    :title="btnTitle($for.item)"
                    @tap.stop="selectLevel($for.item)">{{shortLabel($for.item)}}</button>
            </div>
        `,
        $item: null,
        context: null,
        get itemPath() { return normPath(this.$item?.short || this.$item?.path || ''); },
        get linkMeta() {
            void this.context?.treeVersion;
            return this.context?.roleParentMetaMap?.get?.(this.itemPath) || { path: this.itemPath, parentMaxAccess: 'delete' };
        },
        get levels() { return ACCESS_ORDER; },
        get state() {
            void this.context?.treeVersion;
            return this.context?.linkStateOf?.(this.linkMeta) || { ownAccess: null, effectiveAccess: 'none', parentMax: 'delete', cappedByParent: false, isExplicit: false };
        },
        get cappedByParent() { return this.state.cappedByParent; },
        get cappedText() { return `огр. родителем (${ACCESS_SHORT[this.state.parentMax] || '—'})`; },
        get cappedHint() { return `У родительской роли доступ ограничен уровнем ${ACCESS_SHORT[this.state.parentMax] || '—'}`; },
        shortLabel(lvl) { return ACCESS_SHORT[lvl] || lvl; },
        isOverParentMax(lvl) { return (ACCESS_RANK[lvl] || 0) > (ACCESS_RANK[this.state.parentMax] || 0); },
        isBtnDisabled(lvl) { return !this.context?.roleCanManage || this.isOverParentMax(lvl); },
        btnTitle(lvl) {
            if (this.isOverParentMax(lvl))
                return `Недоступно: у родителя максимум ${ACCESS_SHORT[this.state.parentMax] || '—'}`;
            return ACCESS_TITLE[lvl] || lvl;
        },
        btnClass(lvl) {
            const st = this.state;
            if (st.isExplicit && st.effectiveAccess === lvl)
                return `active lvl-${lvl}`;
            if (!st.isExplicit && st.effectiveAccess === lvl && lvl !== 'none')
                return 'inherited';
            return '';
        },
        selectLevel(lvl) {
            if (this.isBtnDisabled(lvl))
                return;
            this.context?.setSelfRoleLinkAccess?.(this.itemPath, lvl);
        },
    });
}

/**
 * Правый блок управления в строке основного дерева «Структура» (внутри штатного `<item-tree>` → `<item-node>`):
 * бейдж замещения, пилюля `USER` (через `<item-node>`), `Вкл./Откл.`, `Доступ (N)` и `+`.
 */
if (regComp && !customElements.get('struct-row-controls')) {
    regComp({
        is: 'struct-row-controls',
        imports: 'oda//icon, ~/lib//node',
        template: /* html */`
            <style>
                :host {
                    @apply --horizontal;
                    align-items: center;
                    gap: 6px;
                    margin-left: auto;
                    flex: none;
                }
                .del-badge {
                    @apply --horizontal;
                    align-items: center;
                    gap: 4px;
                    padding: 2px 8px;
                    border-radius: 999px;
                    font-size: 11px;
                    background: light-dark(#fef3c7, rgba(245, 158, 11, 0.2));
                    color: light-dark(#92400e, #fcd34d);
                    cursor: pointer;
                    flex: none;
                    max-width: 200px;
                }
                .del-badge:hover { filter: brightness(0.95); }
                .pill-btn {
                    @apply --horizontal;
                    align-items: center;
                    gap: 5px;
                    padding: 3px 9px;
                    border-radius: 7px;
                    border: 1px solid var(--subtle-border);
                    background: var(--content-background);
                    color: var(--content-color);
                    font-size: 12px;
                    cursor: pointer;
                    flex: none;
                }
                .pill-btn:hover {
                    border-color: var(--accent-color, #2563eb);
                    background: var(--subtle-background);
                }
                .pill-btn.off {
                    color: var(--muted-color);
                    border-style: dashed;
                }
                .user-btn {
                    @apply --horizontal;
                    align-items: center;
                    gap: 5px;
                    flex: none;
                    min-width: 180px;
                    max-width: 260px;
                    padding: 2px 8px;
                    border-radius: 7px;
                    border: 1px solid var(--subtle-border);
                    background: var(--content-background);
                    color: var(--content-color);
                    font-size: 12.5px;
                    cursor: pointer;
                }
                .user-btn:hover:not(:disabled) {
                    border-color: var(--accent-color, #2563eb);
                    background: var(--subtle-background);
                }
                .user-btn:disabled { opacity: 0.72; cursor: default; }
                .user-btn.inherited { color: var(--muted-color); border-style: dashed; }
                .user-txt {
                    @apply --flex;
                    min-width: 0;
                    overflow: hidden;
                    text-overflow: ellipsis;
                    white-space: nowrap;
                    text-align: left;
                }
                .add-btn {
                    @apply --horizontal;
                    align-items: center;
                    justify-content: center;
                    width: 26px;
                    height: 26px;
                    flex: none;
                    border-radius: 7px;
                    border: 1px solid var(--subtle-border);
                    background: var(--content-background);
                    color: var(--content-color);
                    cursor: pointer;
                }
                .add-btn:hover {
                    border-color: var(--accent-color, #2563eb);
                    color: var(--accent-color, #2563eb);
                    background: color-mix(in srgb, var(--accent-color, #2563eb) 10%, transparent);
                }
                .add-placeholder {
                    width: 26px;
                    flex: none;
                }
            </style>

            <!-- Для $structure: бейдж замещения и выбор USER -->
            <span class="del-badge" ~if="hasDelegate" :title="delegateHint" @tap.stop="onDelegate()">
                <oda-icon icon="icons:swap-horiz" icon-size="13"></oda-icon>
                <item-node ~if="delegateUserItem" compact :interactive="false" :$item="delegateUserItem" :icon-size="16" :label-prefix="delegatePrefix" style="min-width:0;"></item-node>
                <span ~if="!delegateUserItem">{{delegateFallbackText}}</span>
            </span>

            <button type="button" class="user-btn" ~if="meta?.isStructure" ~class="{ inherited: isInherited }" :disabled="!meta?.canManage" :title="userTitle" @tap.stop="onPickUser($event)">
                <item-node ~if="assignedTargetItem" compact :interactive="false" :$item="assignedTargetItem" :icon-size="18" flex style="min-width:0;"></item-node>
                <item-node ~if="!assignedTargetItem && inheritedTargetItem" compact :interactive="false" :inherit="true" :$item="inheritedTargetItem" :icon-size="18" label-prefix="Наследуется: " flex style="min-width:0;"></item-node>
                <span class="user-txt" ~if="!assignedTargetItem && !inheritedTargetItem">{{userFallbackText}}</span>
                <oda-icon ~if="meta?.canManage" icon="icons:expand-more" icon-size="14" style="opacity:.65;flex:none;"></oda-icon>
            </button>

            <!-- Для классов и плагинов: активность и доступ ролей -->
            <button type="button" class="pill-btn" ~if="meta?.canToggleEnabled" ~class="{ off: Boolean(meta?.disabled) }" :title="meta?.disabled ? 'Включить' : 'Отключить'" @tap.stop="onToggleEnabled()">
                <oda-icon :icon="meta?.disabled ? 'icons:check-box-outline-blank' : 'icons:check-box'" icon-size="14"></oda-icon>
                <span>{{meta?.disabled ? 'Откл.' : 'Вкл.'}}</span>
            </button>
            <button type="button" class="pill-btn" ~if="showRoleAccessBtn" title="Настройка доступа ролей к этому классу/плагину" @tap.stop="onOpenRoleAccess($event)">
                <oda-icon icon="icons:security" icon-size="14"></oda-icon>
                <span>{{roleAccessLabel}}</span>
            </button>

            <!-- Самая правая кнопка — создание дочернего элемента -->
            <button type="button" class="add-btn" ~if="meta?.canCreateChild" title="Создать дочерний элемент" @tap.stop="onCreateChild($event)">
                <oda-icon icon="icons:add" icon-size="16"></oda-icon>
            </button>
            <span class="add-placeholder" ~if="meta && !meta.canCreateChild"></span>
        `,
        $item: null,
        context: null,
        get itemPath() {
            return normPath(this.$item?.short || this.$item?.path || '');
        },
        get meta() {
            void this.context?.treeVersion;
            const p = this.itemPath;
            if (!p || !this.context)
                return null;
            if (!this.context.hasMeta?.(p))
                this.context.requestMeta?.(p);
            return this.context.getMeta?.(p) || null;
        },
        get isInherited() {
            return Boolean(this.meta?.isRole && !this.meta?.user);
        },
        get assignedTargetItem() {
            void this.context?.itemCacheVersion;
            const u = this.meta?.user;
            if (!u)
                return null;
            if (u === 'USERS')
                return this.context?.getSpecialItem?.('USERS') || null;
            if (u === 'GUESTS')
                return null;
            if (String(u).startsWith('/'))
                return this.context?.getCachedItem?.(u) || null;
            return this.context?.getUserItem?.(u) || null;
        },
        get inheritedTargetItem() {
            void this.context?.itemCacheVersion;
            if (this.meta?.user)
                return null;
            const uid = this.meta?.effectiveUser?.uid;
            if (!uid)
                return null;
            return this.context?.getUserItem?.(uid) || null;
        },
        get userFallbackText() {
            void this.context?.treeVersion;
            const m = this.meta;
            if (!m)
                return '—';
            if (m.user === 'USERS')
                return 'Все пользователи (USERS)';
            if (m.user === 'GUESTS')
                return 'Гости (GUESTS)';
            if (m.user)
                return String(m.user).startsWith('/') ? (this.context?.structureLabel?.(m.user) || m.user) : (this.context?.userLabel?.(m.user) || m.user);
            if (m.effectiveUser?.uid)
                return `Наследуется: ${this.context?.userLabel?.(m.effectiveUser.uid) || m.effectiveUser.uid}`;
            return m.isRole ? 'Наследуется' : 'Не назначен';
        },
        get userTitle() {
            const m = this.meta;
            if (!m)
                return '';
            if (m.user && String(m.user).startsWith('/'))
                return `Ссылка на структуру: ${m.user}`;
            return m.canManage ? 'Нажмите, чтобы изменить USER' : 'Только просмотр';
        },
        get hasDelegate() {
            return Boolean(this.meta?.delegate?.user);
        },
        get delegatePrefix() {
            return this.meta?.delegate?.active ? 'Замещает: ' : 'Замещение (неактивно): ';
        },
        get delegateUserItem() {
            void this.context?.itemCacheVersion;
            const uid = this.meta?.delegate?.user;
            return uid ? (this.context?.getUserItem?.(uid) || null) : null;
        },
        get delegateFallbackText() {
            const d = this.meta?.delegate;
            if (!d?.user)
                return '';
            const who = this.context?.userLabel?.(d.user) || d.user;
            return `${this.delegatePrefix}${who}`;
        },
        get delegateHint() {
            const d = this.meta?.delegate;
            if (!d?.user)
                return '';
            const period = [d.from ? `с ${d.from}` : '', d.to ? `по ${d.to}` : ''].filter(Boolean).join(' ');
            return `Временное замещение (${period || 'бессрочно'})`;
        },
        get showRoleAccessBtn() {
            void this.context?.treeVersion;
            return Boolean(this.meta?.isAccessTarget && (this.context?.rolesInScope?.length || 0) > 0);
        },
        get roleAccessLabel() {
            void this.context?.treeVersion;
            const n = this.context?.countRolesWithAccess?.(this.itemPath) || 0;
            return n > 0 ? `Доступ (${n})` : 'Доступ';
        },
        onPickUser(e) {
            if (this.meta?.canManage)
                this.context?.pickUser?.(this.meta, e?.currentTarget);
        },
        onDelegate() {
            if (this.meta?.canManageDelegate)
                this.context?.openDelegate?.(this.meta);
        },
        onToggleEnabled() {
            if (this.meta?.canToggleEnabled)
                this.context?.toggleNodeEnabled?.(this.meta);
        },
        onOpenRoleAccess(e) {
            this.context?.openRoleAccessPopover?.(this.meta, e?.currentTarget);
        },
        onCreateChild(e) {
            if (this.meta?.canCreateChild)
                this.context?.createChild?.(this.meta, e?.currentTarget);
        },
    });
}

export default {
    label: 'Структура',
    description: 'Дерево дочерних элементов, назначение ответственных (USER), доступ к классам и плагинам и создание дочерних',
    icon: 'carbon:network-3',
    order: 20,
    group: 'main',
    roles: ['BOSS', 'USER'],
    allowUse(item) {
        if (!item)
            return false;
        if (item.DATA?.usersContainer === true)
            return false;
        if (item.DATA?.isRole === true)
            return true;
        return Boolean(
            item.DATA?.isServer === true
            || item.DATA?.isStructure === true
            || item.DATA?.isProject === true
            || item.DATA?.container === true
            || item.DATA?.modulesContainer === true
            || item.DATA?.category !== undefined
            || item.DATA?.mcp === true
            || item.DATA?.isModule === true
        );
    },
    component: {
        imports: 'oda//icon, oda//button, ~/lib//tree, ~/lib//node',
        template: /* html */`
            <style>
                :host {
                    @apply --vertical;
                    @apply --flex;
                    padding: 14px 18px;
                    gap: 12px;
                    overflow-y: auto;
                    background: var(--content-background);
                    color: var(--content-color);
                    font-size: 13px;
                    box-sizing: border-box;
                }
                .card {
                    @apply --vertical;
                    border: 1px solid var(--subtle-border);
                    border-radius: 10px;
                    background: var(--content-background);
                    overflow: hidden;
                    flex: none;
                }
                .card.grow {
                    @apply --flex;
                    min-height: 180px;
                }
                .card-head {
                    @apply --horizontal;
                    align-items: center;
                    justify-content: space-between;
                    gap: 10px;
                    flex-wrap: wrap;
                    padding: 8px 14px;
                    border-bottom: 1px solid var(--subtle-border);
                    background: var(--subtle-background);
                    font-size: 12px;
                    font-weight: 600;
                    color: var(--content-color);
                    flex: none;
                }
                .legend {
                    @apply --horizontal;
                    gap: 10px;
                    flex-wrap: wrap;
                    font-size: 11.5px;
                    font-weight: 400;
                    color: var(--muted-color);
                }
                .tree-wrap {
                    @apply --vertical;
                    @apply --flex;
                    overflow-y: auto;
                    padding: 6px 8px;
                }
                .notice {
                    padding: 8px 12px;
                    border-radius: 8px;
                    font-size: 12.5px;
                    background: rgba(16, 185, 129, 0.12);
                    color: light-dark(#047857, #34d399);
                    flex: none;
                }
                .notice.err {
                    background: rgba(239, 68, 68, 0.12);
                    color: light-dark(#b91c1c, #f87171);
                }
                .sync-bar {
                    @apply --horizontal;
                    align-items: center;
                    gap: 6px;
                    font-size: 12px;
                    color: var(--muted-color);
                }
            </style>

            <div class="notice err" ~if="error">{{error}}</div>
            <div class="notice" ~if="notice && !error">{{notice}}</div>
            <div class="sync-bar" ~if="loading || saving">
                <oda-icon icon="spinners:3-dots-bounce" :icon-size="16"></oda-icon>
                <span>{{saving ? 'Сохранение…' : 'Обновление прав…'}}</span>
            </div>

            <div class="card" ~class="{ grow: !hasRoleLinks }" ~if="$item">
                <div class="tree-wrap">
                    <item-tree flex
                        :$item
                        pin-root
                        compact-rows
                        :expand-depth="2"
                        :only-classes="true"
                        :hide-files="true"
                        :auto-run="false"
                        :restore-state="false"
                        :item-filter="structureItemFilter"
                        :node-context="selfController"
                        row-suffix-template="struct-row-controls"
                        :execute="openNodeItem">
                    </item-tree>
                </div>
            </div>

            <div class="card grow" ~if="hasRoleLinks && roleScopeRootItems.length">
                <div class="card-head">
                    <span>Доступ к плагинам и классам (LINKS)</span>
                    <div class="legend">
                        <span><b>—</b> нет</span>
                        <span><b>R</b> чтение</span>
                        <span><b>W</b> правка</span>
                        <span><b>C</b> создание</span>
                        <span><b>D</b> удаление</span>
                    </div>
                </div>
                <div class="tree-wrap">
                    <item-tree flex ~for="roleScopeRootItems"
                        :$item="$for.item"
                        pin-root
                        compact-rows
                        :expand-depth="2"
                        :only-classes="true"
                        :hide-files="true"
                        :auto-run="false"
                        :restore-state="false"
                        :item-filter="roleLinksItemFilter"
                        :node-context="selfController"
                        row-suffix-template="struct-link-controls">
                    </item-tree>
                </div>
            </div>
        `,
        $item: {
            $def: null,
            set(n, o) {
                if (o && this._onChanged)
                    o.unlisten?.('changed', this._onChanged);
                this._metaByPath = Object.create(null);
                this._pendingMetaPaths = new Set();
                if (n) {
                    this._onChanged ??= () => this.debounce?.('struct-reload', () => this.reload(), 200) ?? this.reload();
                    n.listen?.('changed', this._onChanged);
                    this.reload();
                }
                else {
                    this.rootNode = null;
                }
            },
        },
        loading: false,
        saving: false,
        error: '',
        notice: '',
        rootNode: null,
        allUsers: [],
        rolesInScope: [],
        roleAccess: null,
        roleScopeRootItems: [],
        canInstallPlugin: false,
        systemModules: [],
        treeVersion: 0,
        itemCacheVersion: 0,

        get selfController() { return this; },
        get roleCanManage() { return Boolean(this.roleAccess?.canManage); },
        get roleParentTree() { return Array.isArray(this.roleAccess?.parentTree) ? this.roleAccess.parentTree : []; },
        get roleParentMetaMap() {
            void this.treeVersion;
            const m = new Map();
            collectTreePathsAndMeta(this.roleParentTree, m);
            return m;
        },
        get hasRoleLinks() { return Boolean(this.roleAccess?.isRole && this.roleParentTree.length > 0); },

        get structureItemFilter() {
            return (items, parent) => {
                const isSrv = !parent || parent.path === '/' || parent.DATA?.isServer === true;
                const filtered = (items || []).filter(c => {
                    if (!c || !(c instanceof CORE.$class))
                        return false;
                    const id = String(c.id || '');
                    if (!id || id[0] === '$' || id[0] === '#' || id[0] === '.')
                        return false;
                    if (c.DATA?.usersContainer && !isSrv)
                        return false;
                    if (isSrv && isExcludedRootBranchItem(c))
                        return false;
                    if (c.DATA?.isNodeRoot || c.DATA?.isMountedRemote)
                        return false;
                    return true;
                });
                filtered.sort((a, b) => {
                    const ra = structureSortRank(a);
                    const rb = structureSortRank(b);
                    if (ra !== rb)
                        return ra - rb;
                    return String(a.DATA?.label || a.label || a.id || '').localeCompare(
                        String(b.DATA?.label || b.label || b.id || ''),
                        'ru'
                    );
                });
                return filtered;
            };
        },
        get roleLinksItemFilter() {
            return (items) => {
                const allowed = this.roleParentMetaMap;
                if (!allowed.size)
                    return [];
                return (items || []).filter(c => {
                    if (!c || !(c instanceof CORE.$class))
                        return false;
                    return allowed.has(normPath(c.short || c.path || ''));
                });
            };
        },
        get openNodeItem() {
            return (item) => {
                if (!item)
                    return;
                const exec = top?.execute || window.execute;
                exec?.(item);
            };
        },

        get headerActions() {
            void this.treeVersion;
            const acts = [];
            if (this.canInstallPlugin) {
                acts.push({
                    id: 'install-plugin',
                    icon: 'icons:add',
                    label: 'Подключить плагин',
                    onClick: (e) => this.openInstallPlugin(e),
                });
            }
            if (this.rootNode?.canCreateChild) {
                acts.push({
                    id: 'create-child',
                    icon: 'icons:create-new-folder',
                    label: 'Создать',
                    onClick: (e) => this.createChild(this.rootNode, e?.currentTarget),
                });
            }
            return acts;
        },

        async attached() {
            if (this.$item)
                await this.reload();
        },
        detached() {
            if (this.$item && this._onChanged)
                this.$item.unlisten?.('changed', this._onChanged);
            if (this._metaBatchTimer) {
                clearTimeout(this._metaBatchTimer);
                this._metaBatchTimer = null;
            }
        },

        hasMeta(p) {
            const key = normPath(p);
            return Boolean(this._metaByPath && Object.prototype.hasOwnProperty.call(this._metaByPath, key));
        },
        getMeta(p) {
            const key = normPath(p);
            return this._metaByPath?.[key] || null;
        },
        requestMeta(p) {
            const key = normPath(p);
            if (!key || this.hasMeta(key) || this._inflightMetaPaths?.has(key))
                return;
            this._pendingMetaPaths ??= new Set();
            this._pendingMetaPaths.add(key);
            this._scheduleMetaBatch();
        },
        onItemsLoaded(items) {
            if (!Array.isArray(items) || !items.length)
                return;
            this._pendingMetaPaths ??= new Set();
            let added = false;
            for (const it of items) {
                const key = normPath(it?.short || it?.path || '');
                if (key && !this.hasMeta(key) && !this._inflightMetaPaths?.has(key)) {
                    this._pendingMetaPaths.add(key);
                    added = true;
                }
            }
            if (added)
                this._scheduleMetaBatch();
        },
        _scheduleMetaBatch() {
            if (this._metaBatchTimer)
                return;
            this._metaBatchTimer = setTimeout(() => {
                this._metaBatchTimer = null;
                this._flushMetaBatch();
            }, 25);
        },
        async _flushMetaBatch() {
            const item = this.$item;
            if (!item || !this._pendingMetaPaths?.size)
                return;
            const paths = [...this._pendingMetaPaths];
            this._pendingMetaPaths.clear();
            this._inflightMetaPaths ??= new Set();
            paths.forEach(p => this._inflightMetaPaths.add(p));
            try {
                const res = await item.fetch('structure_tree', { nodePaths: JSON.stringify(paths) }).catch(() => null);
                if (this.$item !== item)
                    return;
                const map = res?.meta || {};
                this._metaByPath ??= Object.create(null);
                const userIdsToPrefetch = new Set();
                const structPathsToPrefetch = new Set();
                // Отрицательное кэширование: каждый запрошенный путь фиксируем (null если сервер не вернул),
                // чтобы исключить бесконечный цикл повторных батчей
                for (const p of paths)
                    this._metaByPath[normPath(p)] = null;
                for (const [k, v] of Object.entries(map)) {
                    const nk = normPath(k);
                    this._metaByPath[nk] = v;
                    if (v?.user) {
                        if (String(v.user).startsWith('/'))
                            structPathsToPrefetch.add(normPath(v.user));
                        else if (v.user !== 'USERS' && v.user !== 'GUESTS')
                            userIdsToPrefetch.add(v.user);
                    }
                    if (v?.effectiveUser?.uid)
                        userIdsToPrefetch.add(v.effectiveUser.uid);
                    if (v?.delegate?.user)
                        userIdsToPrefetch.add(v.delegate.user);
                }
                this.treeVersion++;
                if (userIdsToPrefetch.size)
                    this._prefetchUsers([...userIdsToPrefetch]);
                if (structPathsToPrefetch.size)
                    this._prefetchItems([...structPathsToPrefetch]);
            }
            finally {
                paths.forEach(p => this._inflightMetaPaths?.delete(p));
            }
        },

        getUserItem(uid) {
            const id = String(uid || '').trim();
            if (!id)
                return null;
            if (this._userItemsMap?.has(id))
                return this._userItemsMap.get(id) || null;
            if (!this._userFetchStarted?.has(id))
                this._prefetchUsers([id]);
            return null;
        },
        getSpecialItem(kind) {
            if (kind === 'USERS') {
                if (this._usersContainerItem)
                    return this._usersContainerItem;
                if (!this._usersContainerLoading) {
                    this._usersContainerLoading = true;
                    this._resolveUsersContainer().finally(() => { this._usersContainerLoading = false; });
                }
                return null;
            }
            return null;
        },
        async _resolveUsersContainer() {
            if (this._usersContainerItem)
                return this._usersContainerItem;
            try {
                const kids = (await globalThis.WORK?.items) || [];
                const found = kids.find(c => c?.DATA?.usersContainer === true) || null;
                if (found) {
                    this._usersContainerItem = found;
                    this.itemCacheVersion++;
                }
                return found;
            }
            catch {
                return null;
            }
        },
        getCachedItem(p) {
            const key = normPath(p);
            if (!key)
                return null;
            if (this._itemCache?.has(key))
                return this._itemCache.get(key) || null;
            if (!this._itemFetchStarted?.has(key))
                this._prefetchItems([key]);
            return null;
        },
        async _prefetchUsers(uids) {
            const ids = (uids || []).map(x => String(x || '').trim()).filter(Boolean);
            if (!ids.length || typeof WORK?.usersByIds !== 'function')
                return;
            this._userItemsMap ??= new Map();
            this._userFetchStarted ??= new Set();
            const missing = ids.filter(id => !this._userItemsMap.has(id) && !this._userFetchStarted.has(id));
            if (!missing.length)
                return;
            missing.forEach(id => this._userFetchStarted.add(id));
            try {
                const list = await WORK.usersByIds(missing).catch(() => []);
                let changed = false;
                for (const id of missing)
                    this._userItemsMap.set(id, null);
                for (const u of Array.isArray(list) ? list : []) {
                    if (u?.id) {
                        this._userItemsMap.set(u.id, u);
                        changed = true;
                    }
                }
                if (changed)
                    this.itemCacheVersion++;
            }
            finally {
                missing.forEach(id => this._userFetchStarted.delete(id));
            }
        },
        async _prefetchItems(paths) {
            this._itemCache ??= new Map();
            this._itemFetchStarted ??= new Set();
            const missing = (paths || []).map(normPath).filter(p => p && !this._itemCache.has(p) && !this._itemFetchStarted.has(p));
            if (!missing.length)
                return;
            missing.forEach(p => this._itemFetchStarted.add(p));
            try {
                const results = await Promise.all(missing.map(p => this._resolveItem(p).then(it => [p, it]).catch(() => [p, null])));
                let changed = false;
                for (const [p, it] of results) {
                    this._itemCache.set(p, it || null);
                    if (it)
                        changed = true;
                }
                if (changed)
                    this.itemCacheVersion++;
            }
            finally {
                missing.forEach(p => this._itemFetchStarted.delete(p));
            }
        },

        async reload() {
            const item = this.$item;
            if (!item)
                return;
            const seq = (this._reloadSeq = (this._reloadSeq || 0) + 1);
            this.loading = true;
            this.error = '';
            try {
                const res = await item.fetch('structure_tree', { metaOnly: 1 }).catch(err => {
                    this.error = String(err?.message || err);
                    return null;
                });
                if (seq !== this._reloadSeq || this.$item !== item)
                    return;
                const prevPaths = Object.keys(this._metaByPath || {});
                this._metaByPath = Object.create(null);
                const root = res?.root || null;
                this.rootNode = root;
                if (root?.path)
                    this._metaByPath[normPath(root.path)] = root;
                this.allUsers = Array.isArray(res?.allUsers) ? res.allUsers : [];
                this.rolesInScope = Array.isArray(res?.rolesInScope) ? res.rolesInScope : [];
                this.roleAccess = res?.roleAccess || null;
                this.canInstallPlugin = Boolean(res?.canInstallPlugin);
                this.systemModules = Array.isArray(res?.systemModules) ? res.systemModules : [];
                this.treeVersion++;

                // Предзагрузить $user для allUsers и делегированных/назначенных, плюс узлы ролей
                const uids = new Set(this.allUsers.map(u => u.id).filter(Boolean));
                if (root?.user && !String(root.user).startsWith('/') && root.user !== 'USERS' && root.user !== 'GUESTS')
                    uids.add(root.user);
                if (root?.effectiveUser?.uid)
                    uids.add(root.effectiveUser.uid);
                if (root?.delegate?.user)
                    uids.add(root.delegate.user);
                if (uids.size)
                    this._prefetchUsers([...uids]);
                const rolePaths = this.rolesInScope.map(r => r.path).filter(Boolean);
                if (rolePaths.length)
                    this._prefetchItems(rolePaths);
                if (root?.user && String(root.user).startsWith('/'))
                    this._prefetchItems([root.user]);

                // Если это $role с LINKS — загрузить ВСЕ корневые $item из parentTree
                if (this.hasRoleLinks) {
                    const rootPaths = this.roleParentTree.map(r => r?.path).filter(Boolean);
                    const resolvedRoots = (await Promise.all(rootPaths.map(p => this._resolveItem(p).catch(() => null)))).filter(Boolean);
                    if (seq === this._reloadSeq)
                        this.roleScopeRootItems = resolvedRoots;
                }
                else {
                    this.roleScopeRootItems = [];
                }

                // Обновить метаданные для уже раскрытых ранее строк (без пересоздания <item-tree>)
                const refreshPaths = prevPaths.filter(p => p && p !== normPath(root?.path || ''));
                if (refreshPaths.length) {
                    refreshPaths.forEach(p => this.requestMeta(p));
                }
            }
            catch (err) {
                if (seq === this._reloadSeq)
                    this.error = String(err?.message || err);
            }
            finally {
                if (seq === this._reloadSeq)
                    this.loading = false;
            }
        },

        structureLabel(p) {
            const cached = this._itemCache?.get(normPath(p));
            return cached?.label || cached?.DATA?.label || p;
        },
        userLabel(uid) {
            const id = String(uid || '').trim();
            if (!id)
                return '';
            if (id === 'USERS')
                return 'Все пользователи (USERS)';
            if (id === 'GUESTS')
                return 'Гости (GUESTS)';
            const cached = this._userItemsMap?.get(id);
            if (cached?.label || cached?.DATA?.label)
                return cached.label || cached.DATA.label;
            const found = (this.allUsers || []).find(u => u.id === id);
            return found?.label || id;
        },
        countRolesWithAccess(targetPath) {
            const p = normPath(targetPath);
            let n = 0;
            for (const r of this.rolesInScope || []) {
                const best = resolveLinkInList(r.effectiveLinks || [], p);
                if (best && best.access && best.access !== 'none')
                    n++;
            }
            return n;
        },

        linkStateOf(node) {
            const p = normPath(node?.path);
            const parentMax = node?.parentMaxAccess || node?.access || 'delete';
            const ownLinks = this.roleAccess?.ownLinks || [];
            const effLinks = this.roleAccess?.effectiveLinks || [];
            const ownExact = ownLinks.find(l => normPath(l.id) === p) || null;
            const ownBest = resolveLinkInList(ownLinks, p);
            const effBest = resolveLinkInList(effLinks, p);
            const effectiveAccess = effBest?.access || 'none';
            const ownAccess = ownExact?.access || ownBest?.access || null;
            const cappedByParent = Boolean(
                ownAccess
                && ownAccess !== 'none'
                && (ACCESS_RANK[effectiveAccess] || 0) < (ACCESS_RANK[ownAccess] || 0)
            );
            return {
                ownAccess,
                effectiveAccess,
                parentMax,
                cappedByParent,
                isExplicit: Boolean(ownExact),
            };
        },

        async setSelfRoleLinkAccess(clsPath, level) {
            if (!this.roleCanManage || !this.$item)
                return;
            const p = normPath(clsPath);
            const cur = [...(this.roleAccess?.ownLinks || [])];
            const idx = cur.findIndex(l => normPath(l.id) === p);
            if (level === 'none') {
                const effWithout = resolveLinkInList(cur.filter((_, i) => i !== idx), p);
                if (effWithout && effWithout.access && effWithout.access !== 'none') {
                    if (idx >= 0) cur[idx] = { id: p, access: 'none' };
                    else cur.push({ id: p, access: 'none' });
                }
                else if (idx >= 0) {
                    cur.splice(idx, 1);
                }
            }
            else if (idx >= 0) {
                cur[idx] = { id: p, access: level };
            }
            else {
                cur.push({ id: p, access: level });
            }
            await this._saveLinksOnItem(this.$item, cur, `Обновлён доступ (LINKS) роли ${this.$item.label || this.$item.id}`);
        },

        async setRoleLinkAccess(role, clsPath, level) {
            if (!role?.canManage || !role?.path)
                return;
            const target = await this._resolveItem(role.path);
            if (!target)
                return;
            const p = normPath(clsPath);
            const cur = [...(role.ownLinks || [])];
            const idx = cur.findIndex(l => normPath(l.id) === p);
            if (level === 'none') {
                const effWithout = resolveLinkInList(cur.filter((_, i) => i !== idx), p);
                if (effWithout && effWithout.access && effWithout.access !== 'none') {
                    if (idx >= 0) cur[idx] = { id: p, access: 'none' };
                    else cur.push({ id: p, access: 'none' });
                }
                else if (idx >= 0) {
                    cur.splice(idx, 1);
                }
            }
            else if (idx >= 0) {
                cur[idx] = { id: p, access: level };
            }
            else {
                cur.push({ id: p, access: level });
            }
            await this._saveLinksOnItem(target, cur, `Доступ роли «${role.label}» к ${p}: ${ACCESS_SHORT[level] || level}`);
        },

        async _saveLinksOnItem(target, nextLinks, summary) {
            this.saving = true;
            this.error = '';
            this.notice = '';
            try {
                const origin = typeof window !== 'undefined' ? window.location.origin : '';
                await target.fetch('security_update', {
                    post: JSON.stringify({ security: { LINKS: nextLinks }, summary, origin }),
                });
                target.reset?.();
                target.increaseVersion?.();
                target.fire?.('changed');
                this.notice = summary;
                await this.reload();
            }
            catch (err) {
                this.error = String(err?.message || err);
            }
            finally {
                this.saving = false;
            }
        },

        async _resolveItem(nodePath) {
            if (!nodePath)
                return null;
            if (normPath(nodePath) === normPath(this.$item?.short || this.$item?.path || ''))
                return this.$item;
            if (normPath(nodePath) === '/')
                return globalThis.WORK || null;
            const target = await WORK.get_item(nodePath).catch(() => null);
            return Array.isArray(target) ? target.at(-1) : target;
        },

        async openDelegate(node) {
            if (!node?.path || !node.canManageDelegate)
                return;
            const item = await this._resolveItem(node.path);
            if (!item)
                return;
            const mod = await import('/$server/$folder/$class/$structure/handlers/pages/form/system/actions/delegate/$handler/class.js');
            const handler = mod?.default;
            if (handler?.execute) {
                await handler.execute.call({ $context: item, $item: item });
                await this.reload();
            }
        },

        async pickUser(node, anchor) {
            if (!node?.canManage)
                return;
            const isRole = Boolean(node.isRole);
            let inheritOptionText = 'Наследуется';
            let inheritUserItem = null;
            if (isRole) {
                const eff = node.effectiveUser;
                const parentHint = eff?.inheritedFromLabel || eff?.fromLabel || '';
                const effWho = eff?.uid ? this.userLabel(eff.uid) : '';
                inheritOptionText = parentHint && effWho
                    ? `Наследуется от ${parentHint} (${effWho})`
                    : (effWho ? `Наследуется (${effWho})` : 'Наследуется (не назначен)');
                if (eff?.uid)
                    inheritUserItem = this.getUserItem(eff.uid);
            }
            const ids = (this.allUsers || []).map(u => u.id).filter(Boolean);
            await this._prefetchUsers(ids);
            const userItems = ids.map(id => this._userItemsMap?.get(id)).filter(Boolean);
            const usersContainerItem = isRole ? await this._resolveUsersContainer().catch(() => null) : null;
            const el = ODA.createComponent('struct-user-picker', {
                userItems,
                usersContainerItem,
                inheritUserItem,
                allowInherit: isRole,
                inheritOptionText,
                allowStructures: isRole,
                structuresRootItem: isRole ? (globalThis.WORK || null) : null,
                forbiddenPath: node.path || '',
                currentValue: node.user || '',
            });
            let picked = null;
            try {
                picked = await WORK.showDropdown(el, {
                    TITLE: { label: isRole ? `Назначение: ${node.label || node.path}` : `Ответственный: ${node.label || node.path}` },
                    placement: 'bottom',
                }, anchor);
            }
            catch (err) {
                if (!(err instanceof WORK.CancelError))
                    this.error = String(err?.message || err);
                return;
            }
            if (picked == null)
                return;
            const nextVal = String(picked).trim() || null;
            if ((nextVal || '') === (node.user || ''))
                return;
            const desc = nextVal
                ? (nextVal.startsWith('/') ? this.structureLabel(nextVal) : this.userLabel(nextVal))
                : 'наследуется';
            const target = await this._resolveItem(node.path);
            if (!target)
                return;
            this.saving = true;
            this.error = '';
            this.notice = '';
            try {
                const origin = typeof window !== 'undefined' ? window.location.origin : '';
                const summary = `Назначен USER в ${node.label || node.path}: ${desc}`;
                await target.fetch('security_update', {
                    post: JSON.stringify({ security: { USER: nextVal }, summary, origin }),
                });
                target.reset?.();
                target.increaseVersion?.();
                target.fire?.('changed');
                this.notice = summary;
                await this.reload();
            }
            catch (err) {
                this.error = String(err?.message || err);
            }
            finally {
                this.saving = false;
            }
        },

        async toggleNodeEnabled(node) {
            if (!node?.canToggleEnabled)
                return;
            const target = await this._resolveItem(node.path);
            if (!target?.fetch)
                return;
            this.saving = true;
            this.error = '';
            try {
                const nextEnabled = Boolean(node.disabled);
                await target.fetch('set_enabled', { enabled: nextEnabled, disabled: !nextEnabled });
                target.reset?.();
                target.increaseVersion?.();
                target.fire?.('changed');
                this.notice = `${node.label || node.path}: ${nextEnabled ? 'включён' : 'отключён'}`;
                await this.reload();
            }
            catch (err) {
                this.error = String(err?.message || err);
            }
            finally {
                this.saving = false;
            }
        },

        async openRoleAccessPopover(node, anchor) {
            if (!node?.path)
                return;
            await this._prefetchItems((this.rolesInScope || []).map(r => r.path).filter(Boolean));
            const el = ODA.createComponent('struct-role-access-popover', {
                targetPath: node.path,
                roles: [...(this.rolesInScope || [])],
                controller: this,
            });
            try {
                await WORK.showDropdown(el, {
                    TITLE: { label: `Доступ: ${node.label || node.path}` },
                    allowClose: true,
                    placement: 'bottom',
                }, anchor);
            }
            catch (err) {
                if (!(err instanceof WORK.CancelError))
                    this.error = String(err?.message || err);
            }
        },

        async openInstallPlugin(e) {
            this.error = '';
            const anchor = e?.currentTarget?.closest?.('button') || e?.currentTarget || e?.target?.closest?.('button') || e?.target || this;
            const mods = this.systemModules || [];
            if (!mods.length) {
                this.error = 'В каталоге нет доступных плагинов для подключения.';
                return;
            }
            const entries = await Promise.all(mods.map(async (m) => {
                const it = m?.path ? await this._resolveItem(m.path).catch(() => null) : null;
                return { ...m, item: it };
            }));
            let picked = null;
            try {
                const el = ODA.createComponent('struct-plugin-picker', { entries });
                picked = await WORK.showDropdown(el, {
                    TITLE: { label: 'Подключить плагин' },
                    placement: 'bottom',
                }, anchor);
            }
            catch (err) {
                if (!(err instanceof WORK.CancelError))
                    this.error = String(err?.message || err);
                return;
            }
            if (!picked?.id)
                return;
            this.saving = true;
            try {
                await this.$item.fetch('agent_base_module_install', {}, JSON.stringify({ moduleId: picked.id }));
                this.$item?.reset?.();
                this.$item?.increaseVersion?.();
                this.$item?.fire?.('changed');
                this.notice = `Подключён плагин «${picked.label || picked.id}»`;
                await this.reload();
            }
            catch (err) {
                this.error = String(err?.message || err);
            }
            finally {
                this.saving = false;
            }
        },

        async createChild(node, anchor) {
            if (!node?.canCreateChild)
                return;
            try {
                this.error = '';
                this.notice = '';
                const target = await this._resolveItem(node.createTargetPath || node.path);
                if (!target)
                    throw new Error(`Узел ${node.path} не найден`);
                const mod = await import('/$server/$folder/$class/handlers/pages/form/system/actions/create/$handler/class.js');
                const handler = mod?.default;
                if (typeof handler?.execute !== 'function')
                    throw new Error('Хендлер создания не найден');
                const res = await handler.execute.call({
                    $item: { $context: target },
                    $context: target,
                    anchor,
                    skipAutoOpen: true,
                });
                if (!res)
                    return;
                target.reset?.();
                target.increaseVersion?.();
                target.fire?.('changed');
                if (target !== this.$item) {
                    this.$item?.reset?.();
                    this.$item?.increaseVersion?.();
                    this.$item?.fire?.('changed');
                }
                this.notice = `Создан элемент «${res.label || res.id || ''}»`;
                await this.reload();
            }
            catch (err) {
                if (!(err instanceof WORK.CancelError))
                    this.error = String(err?.message || err);
            }
        },
    },
};
