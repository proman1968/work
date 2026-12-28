/**
 * Единая вкладка «Система → Структура» (`form/system/structure`) на базовом `$class`:
 * - целиком построена на стандартных компонентах WORK (`item-tree`, `item-node`, `item-icon`);
 * - корневой узел всегда видим и раскрыт (`pin-root`), без стрелки сворачивания;
 * - напротив всех `$structure` — выбор ответственного `USER` (и временного замещения) с отрисовкой реальных `$user`/`$structure` через `<item-node>`;
 * - для классов и плагинов с `allowCheck: true` — переключение активности штатным чекбоксом перед нодой (по серверному праву `canToggleEnabled`);
 * - на роли — сужаемая матрица делегированных `LINKS` от родителя на базе `<item-tree>`;
 * - самая правая кнопка в каждой строке (где разрешены дочерние) — `+` создание дочернего элемента.
 */

const ACCESS_ORDER = ['read', 'write', 'create', 'delete'];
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

function sameJson(a, b) {
    try { return JSON.stringify(a) === JSON.stringify(b); }
    catch { return false; }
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
        d.modulesContainer
        || d.modelsContainer
        || d.isNodesContainer
        || d.isRegistry
        || d.isNodeRoot
        || d.isMountedRemote
    );
}

function structureRankOf(c) {
    if (!c)
        return 99;
    if (c.isCategoryGroup) {
        const kids = Array.isArray(c.items) ? c.items : [];
        return kids.length ? Math.min(...kids.map(structureRankOf)) : 6;
    }
    const r = Number(c?.DATA?.structureRank ?? c?.structureRank);
    return Number.isFinite(r) ? r : 6;
}

function compareStructureItems(a, b) {
    const ra = structureRankOf(a);
    const rb = structureRankOf(b);
    if (ra !== rb)
        return ra - rb;
    return String(a?.DATA?.label || a?.label || a?.id || '').localeCompare(
        String(b?.DATA?.label || b?.label || b?.id || ''),
        'ru'
    );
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
                    background: color-mix(in srgb, var(--accent-color) 14%, transparent);
                    color: var(--accent-color);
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
                .search:focus { border-color: var(--accent-color); }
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
                    background: color-mix(in srgb, var(--accent-color) 12%, transparent);
                    color: var(--accent-color);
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
                    color: var(--warning-color);
                    background: var(--warning-soft);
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
                    background: color-mix(in srgb, var(--accent-color) 14%, transparent);
                    color: var(--content-color);
                }
                .rwcd button.active {
                    background: var(--accent-color);
                    color: var(--accent-back);
                }
                .rwcd button.active.lvl-none {
                    background: color-mix(in srgb, var(--muted-color) 35%, transparent);
                    color: var(--content-color);
                }
                .rwcd button.inherited {
                    background: color-mix(in srgb, var(--accent-color) 22%, transparent);
                    color: var(--accent-color);
                }
                .rwcd button:disabled { opacity: 0.28; cursor: not-allowed; }
            </style>
            <span class="cap" ~if="cappedByParent" :title="cappedHint">{{cappedText}}</span>
            <div class="rwcd" ~if="isAccessEnabled" @tap.stop>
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
        get isAccessEnabled() {
            const acc = this.state.effectiveAccess;
            return Boolean(acc && acc !== 'none');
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
                    align-items: flex-start;
                    justify-content: flex-end;
                    gap: 6px;
                    margin-left: 8px;
                    flex: 1 1 auto;
                    min-width: 0;
                }
                .struct-main {
                    @apply --vertical;
                    align-items: flex-start;
                    gap: 4px;
                    min-width: 0;
                    margin-right: auto;
                }
                .user-line {
                    @apply --horizontal;
                    align-items: center;
                    gap: 6px;
                    flex-wrap: wrap;
                    min-width: 0;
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
                    border-color: var(--accent-color);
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
                .delegate-btn {
                    @apply --horizontal;
                    align-items: center;
                    gap: 4px;
                    flex: none;
                    padding: 4px 9px;
                    border-radius: 7px;
                    border: 1px solid var(--subtle-border);
                    background: var(--content-background);
                    color: var(--content-color);
                    font-size: 12.5px;
                    white-space: nowrap;
                    cursor: pointer;
                }
                .delegate-btn:hover:not(:disabled) {
                    border-color: var(--accent-color);
                    color: var(--accent-color);
                    background: var(--subtle-background);
                }
                .delegate-btn:disabled { opacity: .55; cursor: default; }
                .delegate-list {
                    @apply --vertical;
                    gap: 2px;
                    min-width: 0;
                }
                .delegate-row {
                    @apply --horizontal;
                    align-items: center;
                    gap: 5px;
                    font-size: 12px;
                    line-height: 1.35;
                    color: var(--muted-color);
                    min-width: 0;
                }
                .delegate-row.scheduled { font-style: italic; opacity: .85; }
                .delegate-name {
                    color: var(--content-color);
                    font-weight: 500;
                    overflow: hidden;
                    text-overflow: ellipsis;
                    white-space: nowrap;
                    max-width: 220px;
                }
                .delegate-row.scheduled .delegate-name { color: var(--muted-color); }
                .delegate-period { white-space: nowrap; }
                .delegate-status {
                    font-size: 10.5px;
                    font-style: normal;
                    padding: 0 5px;
                    border-radius: 999px;
                    border: 1px dashed var(--subtle-border);
                    color: var(--muted-color);
                    white-space: nowrap;
                }
                .delegate-cancel {
                    flex: none;
                    width: 18px;
                    height: 18px;
                    padding: 0;
                    display: inline-flex;
                    align-items: center;
                    justify-content: center;
                    border: none;
                    border-radius: 4px;
                    background: transparent;
                    color: var(--muted-color);
                    font-size: 15px;
                    line-height: 1;
                    cursor: pointer;
                }
                .delegate-cancel:hover:not(:disabled) {
                    color: var(--error-color);
                    background: var(--error-soft);
                }
                .delegate-cancel:disabled { opacity: .5; cursor: default; }
                .add-btn {
                    @apply --horizontal;
                    align-items: center;
                    justify-content: center;
                    gap: 4px;
                    height: 26px;
                    padding: 0 9px;
                    flex: none;
                    border-radius: 7px;
                    border: 1px solid var(--subtle-border);
                    background: var(--content-background);
                    color: var(--content-color);
                    font-size: 12.5px;
                    white-space: nowrap;
                    cursor: pointer;
                }
                .add-btn:hover {
                    border-color: var(--accent-color);
                    color: var(--accent-color);
                    background: color-mix(in srgb, var(--accent-color) 10%, transparent);
                }
                .add-placeholder {
                    width: 78px;
                    flex: none;
                }
            </style>

            <!-- Для $structure: USER и под ним активные/запланированные делегаты -->
            <div class="struct-main" ~if="meta?.isStructure">
                <div class="user-line">
                    <button type="button" class="user-btn" ~class="{ inherited: isInherited }" :disabled="!meta?.canManage" :title="userTitle" @tap.stop="onPickUser($event)">
                        <item-node ~if="assignedTargetItem" compact :interactive="false" :$item="assignedTargetItem" :icon-size="18" flex style="min-width:0;"></item-node>
                        <item-node ~if="!assignedTargetItem && inheritedTargetItem" compact :interactive="false" :inherit="true" :$item="inheritedTargetItem" :icon-size="18" label-prefix="Наследуется: " flex style="min-width:0;"></item-node>
                        <span class="user-txt" ~if="!assignedTargetItem && !inheritedTargetItem">{{userFallbackText}}</span>
                        <oda-icon ~if="meta?.canManage" icon="icons:expand-more" icon-size="14" style="opacity:.65;flex:none;"></oda-icon>
                    </button>
                    <button type="button" class="delegate-btn" ~if="meta?.canManageDelegate"
                        :disabled="Boolean(context?.saving)"
                        :title="delegateHint" @tap.stop="onDelegate($event)">
                        <oda-icon icon="icons:swap-horiz" icon-size="14"></oda-icon>
                        <span>Делегировать</span>
                    </button>
                </div>
                <div class="delegate-list" ~if="visibleDelegations.length">
                    <div class="delegate-row" ~for="visibleDelegations" ~class="{ scheduled: $for.item.status === 'scheduled' }">
                        <span class="delegate-name">{{delegateUserLabel($for.item)}}</span>
                        <span class="delegate-sep">·</span>
                        <span class="delegate-period">{{delegatePeriodText($for.item)}}</span>
                        <span class="delegate-status" ~if="$for.item.status === 'scheduled'">запланировано</span>
                        <button type="button" class="delegate-cancel" ~if="meta?.canManageDelegate"
                            :disabled="Boolean(context?.saving)" title="Отменить назначение"
                            @tap.stop="onRevoke($for.item, $event)">×</button>
                    </div>
                </div>
            </div>

            <!-- Самая правая кнопка — создание дочернего элемента (в карточке роли $role скрыта: развитие структуры через босса) -->
            <button type="button" class="add-btn" ~if="meta?.canCreateChild && !context?.roleAccess?.isRole" title="Создать дочерний элемент" @tap.stop="onCreateChild($event)">
                <oda-icon icon="icons:add" icon-size="16"></oda-icon>
                <span>Создать</span>
            </button>
            <span class="add-placeholder" ~if="meta && !meta.canCreateChild && !context?.roleAccess?.isRole"></span>
        `,
        $item: null,
        context: {
            $def: null,
            set(n, o) {
                o?._rowControls?.delete?.(this);
                if (n) {
                    n._rowControls ??= new Set();
                    n._rowControls.add(this);
                }
            },
        },
        attached() {
            if (this.context) {
                this.context._rowControls ??= new Set();
                this.context._rowControls.add(this);
            }
        },
        detached() {
            this.context?._rowControls?.delete?.(this);
        },
        get itemPath() {
            if (this.$item?.isCategoryGroup)
                return '';
            return normPath(this.$item?.short || this.$item?.path || '');
        },
        get meta() {
            void this.context?.treeVersion;
            if (this.$item?.isCategoryGroup)
                return null;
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
        get delegateRecords() {
            void this.context?.treeVersion;
            const list = this.meta?.delegations;
            return Array.isArray(list) ? list : [];
        },
        get visibleDelegations() {
            const list = this.delegateRecords;
            const active = list.filter(r => r && r.status === 'active');
            const scheduled = list.filter(r => r && r.status === 'scheduled');
            return [...active, ...scheduled];
        },
        get delegateHint() {
            const m = this.meta;
            if (!m?.canManageDelegate)
                return 'Нет прав на управление замещением';
            return 'Делегировать права (временный заместитель)';
        },
        delegateUserLabel(rec) {
            const uid = String(rec?.user || '').trim();
            if (!uid)
                return '';
            return this.context?.userLabel?.(uid) || uid;
        },
        formatShortDate(value) {
            const s = String(value || '').trim();
            const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
            if (!m)
                return s;
            const currentYear = String(new Date().getFullYear());
            return m[1] === currentYear ? `${m[3]}.${m[2]}` : `${m[3]}.${m[2]}.${m[1]}`;
        },
        delegatePeriodText(rec) {
            if (!rec)
                return '';
            const from = rec.from ? this.formatShortDate(rec.from) : '';
            const to = rec.to ? this.formatShortDate(rec.to) : '';
            if (rec.status === 'scheduled') {
                if (from && to)
                    return `с ${from} по ${to}`;
                if (from)
                    return `с ${from}`;
                if (to)
                    return `до ${to}`;
                return 'бессрочно';
            }
            return to ? `до ${to}` : 'бессрочно';
        },
        onPickUser(e) {
            if (this.meta?.canManage)
                this.context?.pickUser?.(this.meta, e?.currentTarget);
        },
        onDelegate() {
            if (this.meta?.canManageDelegate)
                this.context?.openDelegate?.(this.meta);
        },
        onRevoke(rec) {
            if (this.meta?.canManageDelegate && rec?.id)
                this.context?.revokeDelegate?.(this.meta, rec);
        },
        onCreateChild(e) {
            if (this.meta?.canCreateChild)
                this.context?.createChild?.(this.meta, e?.currentTarget);
        },
    });
}

export default {
    label: 'Структура',
    description: 'Дерево дочерних элементов, назначение руководителей (BOSS) и исполнителей (USERS), включение классов и плагинов и создание дочерних',
    icon: 'carbon:network-3',
    order: 20,
    roles: ['BOSS', 'USER'],
    allowUse(item, params) {
        if (!item)
            return false;
        if (item.DATA?.usersContainer === true)
            return typeof item.canManageUser === 'function'
                ? Promise.resolve(item.canManageUser(params)).catch(() => false)
                : false;
        if (item.DATA?.isRole === true)
            return true;
        return Boolean(
            item.DATA?.isServer === true
            || item.DATA?.isStructure === true
            || item.DATA?.isProject === true
            || item.DATA?.container === true
            || item.DATA?.showStructure === true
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
                    position: relative;
                    padding: 14px 18px;
                    gap: 12px;
                    overflow-y: auto;
                    background: var(--content-background);
                    color: var(--content-color);
                    font-size: 13px;
                    box-sizing: border-box;
                }
                .status-layer {
                    position: absolute;
                    top: 10px;
                    right: 16px;
                    z-index: 20;
                    display: flex;
                    flex-direction: column;
                    align-items: flex-end;
                    gap: 6px;
                    max-width: min(560px, 75%);
                    pointer-events: none;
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
                    background: var(--success-soft);
                    color: var(--success-color);
                    flex: none;
                    pointer-events: auto;
                    box-shadow: 0 4px 14px var(--shadow-color);
                }
                .notice.err {
                    background: var(--error-soft);
                    color: var(--error-color);
                }
                .sync-bar {
                    @apply --horizontal;
                    align-items: center;
                    gap: 6px;
                    font-size: 12px;
                    color: var(--muted-color);
                }
            </style>

            <div class="status-layer">
                <div class="notice err" ~if="error">{{error}}</div>
                <div class="notice" ~if="notice && !error">{{notice}}</div>
                <div class="sync-bar" ~if="loading || saving">
                    <oda-icon icon="spinners:3-dots-bounce" :icon-size="16"></oda-icon>
                    <span>{{saving ? 'Сохранение…' : 'Обновление прав…'}}</span>
                </div>
            </div>

            <div class="card" ~class="{ grow: !hasRoleLinks }" ~if="$item">
                <div class="tree-wrap">
                    <item-tree flex
                        :$item
                        pin-root
                        hide-work-version
                        suffix-inline
                        execute-on-click
                        allow-toggle-check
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
                    <span>Доступ к рабочим классам (LINKS)</span>
                    <div class="legend">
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
                        :expand-depth="2"
                        :only-classes="true"
                        :hide-files="true"
                        :auto-run="false"
                        :restore-state="false"
                        :item-filter="roleLinksItemFilter"
                        :node-context="roleLinksController"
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
                    this._onChanged ??= (e) => {
                        const detail = e?.detail?.value;
                        if (detail && typeof detail === 'object' && (detail.statusOnly || detail.fromStructure))
                            return;
                        return this.debounce?.('struct-reload', () => this.reload(), 200) ?? this.reload();
                    };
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
        allUsers: [],
        rolesInScope: [],
        roleAccess: null,
        roleScopeRootItems: [],
        treeVersion: 0,
        itemCacheVersion: 0,

        get selfController() { return this; },
        get roleLinksController() {
            const host = this;
            if (!this._roleLinksController) {
                this._roleLinksController = {
                    get treeVersion() { return host.treeVersion; },
                    get roleCanManage() { return host.roleCanManage; },
                    get roleParentMetaMap() { return host.roleParentMetaMap; },
                    linkStateOf: (node) => host.linkStateOf(node),
                    setSelfRoleLinkAccess: (p, lvl) => host.setSelfRoleLinkAccess(p, lvl),
                    canToggleNode: () => false,
                    getNodeCheckState: (it) => {
                        void host.treeVersion;
                        const p = normPath(it?.short || it?.path || '');
                        if (!p)
                            return null;
                        const linkMeta = host.roleParentMetaMap?.get?.(p) || { path: p, parentMaxAccess: 'delete' };
                        const st = host.linkStateOf(linkMeta);
                        const checked = Boolean(st.effectiveAccess && st.effectiveAccess !== 'none');
                        const parentRank = ACCESS_RANK[st.parentMax] || 0;
                        const disabled = !host.roleCanManage || (!checked && parentRank < (ACCESS_RANK.read || 1));
                        return {
                            visible: true,
                            checked,
                            disabled,
                            title: checked ? 'Доступ включён (клик — отключить)' : 'Нет доступа (клик — включить чтение R)',
                        };
                    },
                    onNodeCheckTap: (it, nextChecked) => {
                        const p = normPath(it?.short || it?.path || '');
                        if (!p || !host.roleCanManage)
                            return;
                        host.setSelfRoleLinkAccess(p, nextChecked ? 'read' : 'none');
                    },
                };
            }
            return this._roleLinksController;
        },
        get roleCanManage() { return Boolean(this.roleAccess?.canManage); },
        get roleParentTree() { return Array.isArray(this.roleAccess?.parentTree) ? this.roleAccess.parentTree : []; },
        get roleParentMetaMap() {
            void this.treeVersion;
            const m = new Map();
            collectTreePathsAndMeta(this.roleParentTree, m);
            return m;
        },
        get hasRoleLinks() { return Boolean((this.roleAccess?.isRole || this.roleAccess?.supportsLinks) && this.roleParentTree.length > 0); },

        get structureItemFilter() {
            return this._structureItemFilter ??= (items, parent) => {
                const isSrv = !parent || parent.path === '/' || parent.DATA?.isServer === true;
                const filtered = [];
                for (const c of (items || [])) {
                    if (!c)
                        continue;
                    if (c.isCategoryGroup) {
                        const sub = this.structureItemFilter(c.items || [], parent);
                        if (sub.length) {
                            c.items = sub;
                            if (c.DATA)
                                c.DATA.treeChildCount = sub.length;
                            filtered.push(c);
                        }
                        continue;
                    }
                    if (!(c instanceof CORE.$class))
                        continue;
                    const id = String(c.id || '');
                    if (!id || id[0] === '$' || id[0] === '#' || id[0] === '.')
                        continue;
                    if (c.DATA?.usersContainer && !isSrv)
                        continue;
                    if (isSrv && isExcludedRootBranchItem(c))
                        continue;
                    if (c.DATA?.isNodeRoot || c.DATA?.isMountedRemote)
                        continue;
                    filtered.push(c);
                }
                filtered.sort(compareStructureItems);
                return filtered;
            };
        },
        get roleLinksItemFilter() {
            return this._roleLinksItemFilter ??= (items) => {
                const allowed = this.roleParentMetaMap;
                if (!allowed.size)
                    return [];
                const out = [];
                for (const c of (items || [])) {
                    if (!c)
                        continue;
                    if (c.isCategoryGroup) {
                        const sub = this.roleLinksItemFilter(c.items || []);
                        if (sub.length) {
                            c.items = sub;
                            if (c.DATA)
                                c.DATA.treeChildCount = sub.length;
                            out.push(c);
                        }
                        continue;
                    }
                    if (!(c instanceof CORE.$class))
                        continue;
                    if (allowed.has(normPath(c.short || c.path || '')))
                        out.push(c);
                }
                out.sort(compareStructureItems);
                return out;
            };
        },
        get openNodeItem() {
            return this._openNodeItem ??= (item) => {
                if (!item)
                    return;
                const exec = top?.execute || window.execute;
                exec?.(item, { view: this.openViewOf(item) });
            };
        },
        /** Представление формы при клике по элементу «Структуры»: у структуры — снова «Структура», у остальных — «Настройки». */
        openViewOf(item) {
            const d = item?.DATA || {};
            if (d.isUser === true && d.usersContainer !== true)
                return 'system/settings';
            if (d.isStructure === true || d.isProject === true || d.isRole === true || d.isServer === true)
                return 'system/structure';
            return 'system/requisites';
        },

        get headerActions() {
            return [];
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
        canToggleNode(it) {
            void this.treeVersion;
            if (!it || it.isCategoryGroup)
                return false;
            const p = normPath(it?.short || it?.path || '');
            if (!p)
                return false;
            if (!this.hasMeta(p)) {
                this.requestMeta(p);
                return false;
            }
            const m = this.getMeta(p);
            return Boolean(m?.canToggleEnabled);
        },
        _notifyTreeControls(opts = {}) {
            const { paths = null, linkTree = false, nodes = true } = opts || {};
            const pathSet = Array.isArray(paths) ? new Set(paths.map(normPath).filter(Boolean)) : null;
            const matchesPath = (p) => {
                if (pathSet === null)
                    return true;
                if (!pathSet.size)
                    return false;
                const np = normPath(p);
                if (!np)
                    return false;
                for (const x of pathSet) {
                    if (np === x || np.startsWith(x + '/') || x.startsWith(np + '/'))
                        return true;
                }
                return false;
            };
            for (const ctrl of this._rowControls || []) {
                if (!matchesPath(ctrl?.itemPath))
                    continue;
                ctrl?.invalidate?.('meta', 'isInherited', 'assignedTargetItem', 'inheritedTargetItem', 'userFallbackText', 'delegateRecords', 'visibleDelegations', 'delegateHint');
            }
            if (!nodes)
                return;
            for (const t of this.$$?.('item-tree') || []) {
                for (const n of t._mountedNodes || []) {
                    const isLink = Boolean(n?.$pdp?.nodeContext?.onNodeCheckTap);
                    if (isLink && !linkTree)
                        continue;
                    const np = normPath(n?.$item?.path || n?.$item?.short || '');
                    if (!isLink && !matchesPath(np))
                        continue;
                    n?.invalidate?.('_customCheckState', 'isCheckableClass', 'showCheckbox', 'checked', 'checkboxIcon', 'isCheckboxLocked', 'moduleCheckboxTitle');
                }
            }
        },
        onNodeError(msg) {
            if (msg)
                this.error = String(msg);
        },
        requestMeta(p, force = false) {
            const key = normPath(p);
            if (!key || this._inflightMetaPaths?.has(key))
                return;
            if (!force && this.hasMeta(key))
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
            const queueItem = (it) => {
                if (!it)
                    return;
                if (it.isCategoryGroup) {
                    for (const sub of it.items || [])
                        queueItem(sub);
                    return;
                }
                const key = normPath(it?.short || it?.path || '');
                if (key && !this.hasMeta(key) && !this._inflightMetaPaths?.has(key)) {
                    this._pendingMetaPaths.add(key);
                    added = true;
                }
            };
            for (const it of items)
                queueItem(it);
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
                    for (const d of Array.isArray(v?.delegations) ? v.delegations : []) {
                        if (d?.user)
                            userIdsToPrefetch.add(d.user);
                    }
                }
                this.treeVersion++;
                this._notifyTreeControls({ paths });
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
                if (changed) {
                    this.itemCacheVersion++;
                    this._notifyTreeControls({ nodes: false });
                }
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
                if (changed) {
                    this.itemCacheVersion++;
                    this._notifyTreeControls({ nodes: false });
                }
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
                this._metaByPath ??= Object.create(null);
                const root = res?.root || null;
                this.rootNode = root;
                if (root?.path)
                    this._metaByPath[normPath(root.path)] = root;
                const nextAllUsers = Array.isArray(res?.allUsers) ? res.allUsers : [];
                if (!sameJson(this.allUsers, nextAllUsers))
                    this.allUsers = nextAllUsers;
                const nextRoles = Array.isArray(res?.rolesInScope) ? res.rolesInScope : [];
                if (!sameJson(this.rolesInScope, nextRoles))
                    this.rolesInScope = nextRoles;
                const nextRoleAccess = res?.roleAccess || null;
                if (!sameJson(this.roleAccess, nextRoleAccess))
                    this.roleAccess = nextRoleAccess;
                this.treeVersion++;

                // Предзагрузить $user для allUsers и делегированных/назначенных, плюс узлы ролей
                const uids = new Set(nextAllUsers.map(u => u.id).filter(Boolean));
                if (root?.user && !String(root.user).startsWith('/') && root.user !== 'USERS' && root.user !== 'GUESTS')
                    uids.add(root.user);
                if (root?.effectiveUser?.uid)
                    uids.add(root.effectiveUser.uid);
                if (root?.delegate?.user)
                    uids.add(root.delegate.user);
                for (const d of Array.isArray(root?.delegations) ? root.delegations : []) {
                    if (d?.user)
                        uids.add(d.user);
                }
                if (uids.size)
                    this._prefetchUsers([...uids]);
                const rolePaths = nextRoles.map(r => r.path).filter(Boolean);
                if (rolePaths.length)
                    this._prefetchItems(rolePaths);
                if (root?.user && String(root.user).startsWith('/'))
                    this._prefetchItems([root.user]);

                // Если это $role с LINKS — загрузить ВСЕ корневые $item из parentTree.
                // Если состав корней не изменился, сохраняем прежний массив: ~for не пересоздаёт дерево LINKS.
                if (this.hasRoleLinks) {
                    const rootPaths = this.roleParentTree.map(r => r?.path).filter(Boolean);
                    const resolvedRoots = (await Promise.all(rootPaths.map(p => this._resolveItem(p).catch(() => null)))).filter(Boolean);
                    if (seq === this._reloadSeq) {
                        const prevItems = this.roleScopeRootItems || [];
                        const sameRoots = prevItems.length === resolvedRoots.length
                            && prevItems.every((it, idx) => normPath(it?.path || it?.short) === normPath(resolvedRoots[idx]?.path || resolvedRoots[idx]?.short));
                        if (!sameRoots)
                            this.roleScopeRootItems = resolvedRoots;
                    }
                }
                else if (this.roleScopeRootItems.length) {
                    this.roleScopeRootItems = [];
                }

                // Атомарно (SWR) обновить метаданные уже раскрытых строк без сброса _metaByPath
                const refreshPaths = prevPaths.filter(p => p && p !== normPath(root?.path || ''));
                if (refreshPaths.length) {
                    refreshPaths.forEach(p => this.requestMeta(p, true));
                }
                this._notifyTreeControls({ paths: root?.path ? [root.path] : [], linkTree: true });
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
                const effWithoutOwn = resolveLinkInList(cur.filter((_, i) => i !== idx), p);
                const effNow = resolveLinkInList(this.roleAccess?.effectiveLinks || [], p);
                const inheritedFromParent = idx < 0 && Boolean(effNow && effNow.access && effNow.access !== 'none');
                if ((effWithoutOwn && effWithoutOwn.access && effWithoutOwn.access !== 'none') || inheritedFromParent) {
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
            const subject = this.roleAccess?.isRole ? 'роли' : 'контейнера пользователей';
            await this._saveLinksOnItem(this.$item, cur, `Обновлён доступ (LINKS) ${subject} ${this.$item.label || this.$item.id}`);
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
                target.fire?.('changed', { statusOnly: true, fromStructure: true });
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

        _toast(text, kind = 'success') {
            try {
                (globalThis.WORK?.toast || globalThis.ODA?.toast)?.(text, { kind });
            }
            catch { /* ignore */ }
        },

        async openDelegate(node) {
            if (!node?.path || !node.canManageDelegate)
                return;
            const item = await this._resolveItem(node.path);
            if (!item)
                return;
            const { openDelegationDialog } = await import('/$server/$folder/lib/delegation/delegation.js');
            await openDelegationDialog(item);
            await this.reload();
        },

        async revokeDelegate(node, rec) {
            if (!node?.path || !node.canManageDelegate || !rec?.id || this.saving)
                return;
            const who = this.userLabel(rec.user);
            const period = [rec.from ? `с ${rec.from}` : '', rec.to ? `по ${rec.to}` : ''].filter(Boolean).join(' ') || 'бессрочно до отзыва';
            try {
                await WORK.showConfirm(`Отозвать замещение для «${who}» (${period})?`, {
                    OK: { label: 'Отозвать', icon: 'icons:swap-horiz', errorInvert: true },
                    CANCEL: { label: 'Оставить', icon: 'icons:close' },
                });
            }
            catch (err) {
                if (err instanceof WORK.CancelError)
                    return;
                this.error = String(err?.message || err);
                return;
            }
            const target = await this._resolveItem(node.path);
            if (!target)
                return;
            this.saving = true;
            this.error = '';
            this.notice = '';
            try {
                await target.fetch('delegate_update', {
                    post: JSON.stringify({ revoke: rec.id }),
                });
                target.reset?.();
                target.increaseVersion?.();
                target.fire?.('changed', { statusOnly: true, fromStructure: true });
                this.notice = 'Замещение отозвано.';
                this._toast('Замещение отозвано.');
                await this.reload();
            }
            catch (err) {
                this.error = String(err?.message || err);
                this._toast(this.error, 'error');
            }
            finally {
                this.saving = false;
            }
        },

        async pickUser(node, anchor) {
            if (!node?.canManage)
                return;
            const isRole = Boolean(node.isRole);
            const canInherit = isRole || Boolean(node.isProject && !node.isServer);
            let inheritOptionText = 'Наследуется';
            let inheritUserItem = null;
            if (canInherit) {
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
                allowInherit: canInherit,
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
                const summary = `Назначен BOSS в ${node.label || node.path}: ${desc}`;
                await target.fetch('security_update', {
                    post: JSON.stringify({ security: { BOSS: nextVal }, summary, origin }),
                });
                target.reset?.();
                target.increaseVersion?.();
                target.fire?.('changed', { statusOnly: true, fromStructure: true });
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

        async createChild(node, anchor) {
            if (!node?.canCreateChild)
                return;
            try {
                this.error = '';
                this.notice = '';
                const target = await this._resolveItem(node.createTargetPath || node.path);
                if (!target)
                    throw new Error(`Узел ${node.path} не найден`);
                const mod = await import('/~/handlers/pages/form/system/actions/create/$handler/class.js');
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
                target.fire?.('changed', { fromStructure: true });
                if (target !== this.$item) {
                    this.$item?.reset?.();
                    this.$item?.increaseVersion?.();
                    this.$item?.fire?.('changed', { fromStructure: true });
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
