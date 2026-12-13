/**
 * Единая вкладка «Система → Структура» (`form/system/structure`) на базовом `$class`:
 * - показывает полное дерево дочерних классов элемента по правилам вложенности;
 * - напротив всех `$structure` — выбор ответственного `USER` (и временного замещения);
 * - для классов и плагинов — переключение активности и настройка доступа ролей (`LINKS`: `— / R / W / C / D`);
 * - на роли — также сужаемая матрица делегированных `LINKS` от родителя;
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

if (typeof ODA === 'function' && !customElements.get('struct-picker-node')) {
    ODA({
        is: 'struct-picker-node',
        imports: 'oda//icon',
        template: /* html */`
            <style>
                :host { display: block; }
                .srow {
                    @apply --horizontal;
                    align-items: center;
                    gap: 6px;
                    padding: 5px 8px;
                    border-radius: 6px;
                    cursor: pointer;
                }
                .srow:hover:not(.disabled) { background: var(--subtle-background); }
                .srow.selected {
                    background: color-mix(in srgb, var(--accent-color, #2563eb) 12%, transparent);
                    color: var(--accent-color, #2563eb);
                    font-weight: 600;
                }
                .srow.disabled { opacity: 0.45; cursor: not-allowed; }
                .exp {
                    width: 16px;
                    display: inline-flex;
                    justify-content: center;
                    flex: none;
                    opacity: 0.72;
                }
                .exp.empty { opacity: 0; pointer-events: none; }
                .sname {
                    @apply --flex;
                    min-width: 0;
                    overflow: hidden;
                    text-overflow: ellipsis;
                    white-space: nowrap;
                }
                .seff {
                    font-size: 11.5px;
                    color: var(--muted-color);
                    max-width: 150px;
                    overflow: hidden;
                    text-overflow: ellipsis;
                    white-space: nowrap;
                }
            </style>
            <div class="srow" ~class="{ selected: isSelected, disabled: isForbidden }" :style="indentStyle" @tap.stop="onPick()">
                <span class="exp" ~class="{ empty: !hasChildren }" @tap.stop="expanded = !expanded">
                    <oda-icon ~if="hasChildren" :icon="expanded ? 'icons:chevron-right:90' : 'icons:chevron-right'" icon-size="14"></oda-icon>
                </span>
                <oda-icon :icon="node?.icon || 'odant:structure'" :fill="node?.color || ''" icon-size="16"></oda-icon>
                <span class="sname">{{node?.label || node?.path}}</span>
                <span class="seff" ~if="effHint">{{effHint}}</span>
            </div>
            <div ~if="hasChildren && expanded">
                <struct-picker-node ~for="node.children" :node="$for.item" :depth="depth + 1" :selected-path :forbidden-path :picker></struct-picker-node>
            </div>
        `,
        node: null,
        depth: 0,
        selectedPath: '',
        forbiddenPath: '',
        picker: null,
        expanded: true,
        get hasChildren() {
            return Array.isArray(this.node?.children) && this.node.children.length > 0;
        },
        get indentStyle() {
            return `padding-left: ${8 + (Number(this.depth) || 0) * 16}px;`;
        },
        get isSelected() {
            return Boolean(this.selectedPath && this.node?.path === this.selectedPath);
        },
        get isForbidden() {
            if (!this.forbiddenPath || !this.node?.path)
                return false;
            return this.node.path === this.forbiddenPath || this.node.path.startsWith(this.forbiddenPath + '/');
        },
        get effHint() {
            const eff = this.node?.effectiveUser;
            if (!eff?.uid)
                return '';
            return this.picker?.userLabel?.(eff.uid) || eff.uid;
        },
        onPick() {
            if (this.isForbidden || !this.node?.path)
                return;
            this.picker?.pick?.(this.node.path);
        },
    });
}

if (typeof ODA === 'function' && !customElements.get('struct-user-picker')) {
    ODA({
        is: 'struct-user-picker',
        imports: 'oda//icon',
        template: /* html */`
            <style>
                :host {
                    @apply --vertical;
                    width: 340px;
                    max-width: 90vw;
                    max-height: 440px;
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
                    padding: 6px 8px;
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
                .empty { padding: 12px 8px; text-align: center; color: var(--muted-color); font-size: 12px; }
            </style>
            <input class="search" type="search" placeholder="Поиск пользователя…" :value="query" @input="query = $event.target.value" @keydown.stop>
            <div class="list">
                <div class="opt" ~if="allowInherit && !query.trim()" ~class="{ selected: !currentValue }" @tap="pick('')">
                    <oda-icon icon="icons:subdirectory-arrow-right" icon-size="16"></oda-icon>
                    <div class="opt-main">
                        <span class="opt-name">{{inheritOptionText}}</span>
                        <span class="opt-sub">Убрать собственное назначение</span>
                    </div>
                </div>
                <div class="sec-label" ~if="filteredUsers.length">Пользователи</div>
                <div class="opt" ~for="filteredUsers" ~class="{ selected: currentValue === $for.item.id }" @tap="pick($for.item.id)">
                    <oda-icon :icon="$for.item.icon || 'icons:account-circle'" icon-size="18"></oda-icon>
                    <div class="opt-main">
                        <span class="opt-name">{{$for.item.label}}</span>
                        <span class="opt-sub" ~if="$for.item.email && $for.item.email !== $for.item.label">{{$for.item.email}}</span>
                    </div>
                </div>
                <div class="empty" ~if="!filteredUsers.length && !showStructures">Никого не найдено</div>
                <div class="sec-label" ~if="showStructures">Структуры (ссылка)</div>
                <struct-picker-node ~if="showStructures" :node="structuresRoot" :depth="0" :selected-path="currentValue" :forbidden-path :picker="selfPicker"></struct-picker-node>
            </div>
        `,
        users: [],
        allowInherit: false,
        inheritOptionText: 'Наследуется',
        allowStructures: false,
        structuresRoot: null,
        forbiddenPath: '',
        currentValue: '',
        query: '',
        get selfPicker() { return this; },
        get showStructures() {
            return Boolean(this.allowStructures && this.structuresRoot && !this.query.trim());
        },
        get filteredUsers() {
            const q = String(this.query || '').trim().toLowerCase();
            const base = Array.isArray(this.users) ? this.users : [];
            const extras = this.allowInherit
                ? [
                    { id: 'USERS', label: 'Все пользователи (USERS)', email: '', icon: 'icons:supervisor-account' },
                    { id: 'GUESTS', label: 'Гости (GUESTS)', email: '', icon: 'icons:language' },
                ]
                : [];
            const all = [...base, ...extras];
            if (!q)
                return all;
            return all.filter(u =>
                String(u.label || '').toLowerCase().includes(q)
                || String(u.id || '').toLowerCase().includes(q)
                || String(u.email || '').toLowerCase().includes(q)
            );
        },
        userLabel(uid) {
            const found = (this.users || []).find(u => u.id === uid);
            return found?.label || uid;
        },
        pick(val) {
            this.parentElement?.close?.(val);
        },
    });
}

if (typeof ODA === 'function' && !customElements.get('struct-create-dialog')) {
    ODA({
        is: 'struct-create-dialog',
        imports: 'oda//icon',
        template: /* html */`
            <style>
                :host {
                    @apply --vertical;
                    width: min(440px, 88vw);
                    padding: 14px 18px;
                    gap: 12px;
                    box-sizing: border-box;
                    font-size: 13px;
                    color: var(--content-color);
                }
                .field { @apply --vertical; gap: 5px; }
                .flabel { font-size: 12px; font-weight: 600; color: var(--muted-color); }
                .kinds { @apply --horizontal; gap: 6px; flex-wrap: wrap; max-height: 140px; overflow-y: auto; }
                .kbtn {
                    @apply --horizontal;
                    align-items: center;
                    gap: 6px;
                    padding: 6px 10px;
                    border: 1px solid var(--subtle-border);
                    border-radius: 7px;
                    background: var(--content-background);
                    color: var(--content-color);
                    font-size: 12.5px;
                    cursor: pointer;
                }
                .kbtn.active {
                    border-color: var(--accent-color, #2563eb);
                    background: color-mix(in srgb, var(--accent-color, #2563eb) 10%, transparent);
                    color: var(--accent-color, #2563eb);
                    font-weight: 600;
                }
                .inp, .sel {
                    padding: 7px 10px;
                    border: 1px solid var(--subtle-border);
                    border-radius: 7px;
                    background: var(--content-background);
                    color: var(--content-color);
                    font: inherit;
                    font-size: 13px;
                    outline: none;
                }
                .inp:focus, .sel:focus { border-color: var(--accent-color, #2563eb); }
                .err { color: var(--error-color, #dc2626); font-size: 12px; }
            </style>
            <div class="field" ~if="kinds.length > 1">
                <span class="flabel">Тип элемента</span>
                <div class="kinds">
                    <button type="button" class="kbtn" ~for="kinds" ~class="{ active: selectedType === $for.item.type }" @tap="selectedType = $for.item.type">
                        <oda-icon :icon="$for.item.icon || 'odant:class'" icon-size="16"></oda-icon>
                        <span>{{$for.item.label}}</span>
                    </button>
                </div>
            </div>
            <div class="field">
                <span class="flabel">Название</span>
                <input class="inp" type="text" :value="name" placeholder="Введите название" @input="onNameInput($event)" @keydown.stop>
            </div>
            <div class="field" ~if="requireHuman">
                <span class="flabel">Ответственный (USER)</span>
                <select class="sel" :value="selectedUser" @change="onUserChange($event)">
                    <option value="">— Выберите человека —</option>
                    <option ~for="users" :value="$for.item.id">{{$for.item.label}}</option>
                </select>
            </div>
            <div class="err" ~if="error">{{error}}</div>
        `,
        ownerNode: null,
        kinds: [],
        users: [],
        selectedType: '',
        name: '',
        selectedUser: '',
        error: '',
        onNameInput(e) {
            this.name = e?.target?.value ?? '';
            this.error = '';
        },
        onUserChange(e) {
            this.selectedUser = e?.target?.value ?? '';
            this.error = '';
        },
        attached() {
            if (!this.selectedType && Array.isArray(this.kinds) && this.kinds.length)
                this.selectedType = this.kinds[0].type;
            if (!this.selectedUser && Array.isArray(this.users) && this.users.length) {
                const me = globalThis.WORK?.USER?.id;
                this.selectedUser = (me && this.users.some(u => u.id === me)) ? me : this.users[0].id;
            }
            queueMicrotask(() => this.$('input.inp')?.focus?.());
        },
        get selectedKind() {
            return (this.kinds || []).find(k => k.type === this.selectedType) || this.kinds?.[0] || null;
        },
        get requireHuman() {
            return Boolean(this.selectedKind?.requireHuman);
        },
        validate() {
            const name = String(this.name || '').trim();
            if (!name) {
                this.error = 'Укажите название элемента';
                return null;
            }
            const kind = this.selectedKind;
            if (!kind?.type) {
                this.error = 'Выберите тип элемента';
                return null;
            }
            if (kind.requireHuman && !String(this.selectedUser || '').trim()) {
                this.error = 'Выберите ответственного человека (USER)';
                return null;
            }
            return {
                name,
                type: kind.type,
                kindLabel: kind.label,
                user: kind.requireHuman ? String(this.selectedUser).trim() : '',
            };
        },
    });
}

if (typeof ODA === 'function' && !customElements.get('struct-plugin-picker')) {
    ODA({
        is: 'struct-plugin-picker',
        imports: 'oda//icon',
        template: /* html */`
            <style>
                :host {
                    @apply --vertical;
                    padding: 6px;
                    min-width: 260px;
                    max-width: 380px;
                    max-height: 360px;
                    overflow-y: auto;
                    font-size: 13px;
                }
                .row {
                    @apply --horizontal;
                    align-items: center;
                    gap: 8px;
                    padding: 7px 10px;
                    border-radius: 6px;
                    cursor: pointer;
                }
                .row:hover { background: var(--accent-soft, rgba(37, 99, 235, 0.1)); }
                .row[disabled] { opacity: .5; cursor: default; }
                .hint { margin-left: auto; font-size: 11px; color: var(--muted-color); }
            </style>
            <div class="row" ~for="items" :disabled="$for.item.installed" @tap="pick($for.item)">
                <oda-icon :icon="$for.item.icon || 'odant:module'" :fill="$for.item.iconFill || ''" icon-size="18"></oda-icon>
                <span>{{$for.item.label}}</span>
                <span class="hint" ~if="$for.item.installed">подключён</span>
                <span class="hint" ~if="!$for.item.installed && $for.item.group">{{$for.item.group}}</span>
            </div>
        `,
        items: [],
        pick(item) {
            if (item?.installed)
                return;
            this.parentElement?.close?.(item);
        },
    });
}

if (typeof ODA === 'function' && !customElements.get('struct-role-access-popover')) {
    ODA({
        is: 'struct-role-access-popover',
        imports: 'oda//icon',
        template: /* html */`
            <style>
                :host {
                    @apply --vertical;
                    width: 380px;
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
                    padding: 5px 8px;
                    border-radius: 6px;
                }
                .rrow:hover { background: var(--subtle-background); }
                .rlbl {
                    @apply --flex;
                    min-width: 0;
                    overflow: hidden;
                    text-overflow: ellipsis;
                    white-space: nowrap;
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
                    <oda-icon :icon="$for.item.icon || 'icons:supervisor-account'" :fill="$for.item.color || ''" icon-size="16"></oda-icon>
                    <span class="rlbl" :title="$for.item.path">{{$for.item.label}}</span>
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

if (typeof ODA === 'function' && !customElements.get('struct-link-row')) {
    ODA({
        is: 'struct-link-row',
        imports: 'oda//icon',
        template: /* html */`
            <style>
                :host { @apply --vertical; display: block; }
                .line {
                    @apply --horizontal;
                    align-items: center;
                    gap: 6px;
                    padding: 5px 10px;
                    border-bottom: 1px solid color-mix(in srgb, var(--subtle-border) 55%, transparent);
                    min-height: 34px;
                    box-sizing: border-box;
                }
                .line:hover { background: color-mix(in srgb, var(--subtle-background) 65%, transparent); }
                .exp {
                    width: 18px;
                    display: inline-flex;
                    justify-content: center;
                    cursor: pointer;
                    opacity: 0.7;
                    flex: none;
                }
                .exp.empty { cursor: default; opacity: 0; pointer-events: none; }
                .lbl {
                    @apply --flex;
                    min-width: 0;
                    overflow: hidden;
                    text-overflow: ellipsis;
                    white-space: nowrap;
                    font-size: 13px;
                }
                .lbl.explicit { font-weight: 600; }
                .cap-badge {
                    flex: none;
                    font-size: 11px;
                    padding: 1px 6px;
                    border-radius: 999px;
                    background: rgba(245, 158, 11, 0.16);
                    color: light-dark(#b45309, #fbbf24);
                    border: 1px solid rgba(245, 158, 11, 0.35);
                    white-space: nowrap;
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
                    font-size: 11.5px;
                    font-weight: 600;
                    cursor: pointer;
                }
                .rwcd button:hover:not(:disabled) {
                    background: color-mix(in srgb, var(--accent-color, #2563eb) 14%, transparent);
                    color: var(--content-color);
                }
                .rwcd button.active { background: var(--accent-color, #2563eb); color: #fff; }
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
            <div class="line" :style="indentStyle">
                <span class="exp" ~class="{ empty: !hasChildren }" @tap.stop="expanded = !expanded">
                    <oda-icon ~if="hasChildren" :icon="expanded ? 'icons:chevron-right:90' : 'icons:chevron-right'" icon-size="16"></oda-icon>
                </span>
                <oda-icon :icon="node?.icon || 'odant:class'" :fill="node?.color || ''" icon-size="18"></oda-icon>
                <span class="lbl" ~class="{ explicit: isExplicit }" :style="labelStyle" :title="node?.path">{{node?.label || node?.path}}</span>
                <span class="cap-badge" ~if="cappedHint" :title="cappedHint">{{cappedText}}</span>
                <div class="rwcd">
                    <button type="button" ~for="levels"
                        ~class="btnClass($for.item)"
                        :disabled="isBtnDisabled($for.item)"
                        :title="btnTitle($for.item)"
                        @tap.stop="selectLevel($for.item)">{{shortLabel($for.item)}}</button>
                </div>
            </div>
            <div ~if="hasChildren && expanded">
                <struct-link-row ~for="node.children" :node="$for.item" :depth="depth + 1" :controller :version></struct-link-row>
            </div>
        `,
        node: null,
        depth: 0,
        controller: null,
        version: 0,
        expanded: false,
        attached() {
            if (this.depth < 1)
                this.expanded = true;
        },
        get hasChildren() { return Array.isArray(this.node?.children) && this.node.children.length > 0; },
        get indentStyle() { return `padding-left: ${10 + (Number(this.depth) || 0) * 18}px;`; },
        get labelStyle() { return this.node?.color ? `color: ${this.node.color};` : ''; },
        get levels() { return ACCESS_ORDER; },
        get state() {
            void this.version;
            return this.controller?.linkStateOf?.(this.node) || {
                ownAccess: null, effectiveAccess: 'none', parentMax: 'delete', cappedByParent: false, isExplicit: false,
            };
        },
        get isExplicit() { return this.state.isExplicit; },
        get cappedByParent() { return this.state.cappedByParent; },
        get cappedText() { return this.cappedByParent ? `огр. родителем: ${ACCESS_SHORT[this.state.effectiveAccess] || '—'}` : ''; },
        get cappedHint() {
            if (!this.cappedByParent)
                return '';
            return `Локально задано «${ACCESS_SHORT[this.state.ownAccess] || this.state.ownAccess}», но родительская роль ограничивает до «${ACCESS_SHORT[this.state.effectiveAccess] || '—'}».`;
        },
        shortLabel(lvl) { return ACCESS_SHORT[lvl] || lvl; },
        isOverParentMax(lvl) {
            return lvl !== 'none' && (ACCESS_RANK[lvl] || 0) > (ACCESS_RANK[this.state.parentMax] || 0);
        },
        isBtnDisabled(lvl) {
            return !this.controller?.roleCanManage || this.isOverParentMax(lvl);
        },
        btnTitle(lvl) {
            if (this.isOverParentMax(lvl))
                return `${ACCESS_TITLE[lvl]} (ограничено родителем до ${ACCESS_SHORT[this.state.parentMax] || '—'})`;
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
            if (!this.isBtnDisabled(lvl))
                this.controller?.setSelfRoleLinkAccess?.(this.node.path, lvl);
        },
    });
}

if (typeof ODA === 'function' && !customElements.get('struct-tree-row')) {
    ODA({
        is: 'struct-tree-row',
        imports: 'oda//icon',
        template: /* html */`
            <style>
                :host { @apply --vertical; display: block; }
                .line {
                    @apply --horizontal;
                    align-items: center;
                    gap: 6px;
                    padding: 6px 10px;
                    border-bottom: 1px solid color-mix(in srgb, var(--subtle-border) 55%, transparent);
                    min-height: 38px;
                    box-sizing: border-box;
                }
                .line:hover { background: color-mix(in srgb, var(--subtle-background) 65%, transparent); }
                .line.is-root { background: color-mix(in srgb, var(--accent-color, #2563eb) 4%, transparent); }
                .line.is-disabled .lbl { opacity: 0.55; }
                .exp {
                    width: 18px;
                    display: inline-flex;
                    justify-content: center;
                    cursor: pointer;
                    opacity: 0.72;
                    flex: none;
                }
                .exp.empty { cursor: default; opacity: 0; pointer-events: none; }
                .lbl {
                    @apply --flex;
                    min-width: 0;
                    overflow: hidden;
                    text-overflow: ellipsis;
                    white-space: nowrap;
                    font-size: 13px;
                    cursor: pointer;
                }
                .lbl:hover { text-decoration: underline; }
                .lbl.root-lbl { font-weight: 700; }
                .del-badge {
                    @apply --horizontal;
                    align-items: center;
                    gap: 4px;
                    flex: none;
                    padding: 2px 7px;
                    border-radius: 999px;
                    font-size: 11px;
                    background: rgba(245, 158, 11, 0.16);
                    color: light-dark(#b45309, #fbbf24);
                    border: 1px solid color-mix(in srgb, #f59e0b 45%, var(--subtle-border));
                    white-space: nowrap;
                    cursor: pointer;
                }
                .pill-btn {
                    @apply --horizontal;
                    align-items: center;
                    gap: 5px;
                    flex: none;
                    padding: 4px 9px;
                    border-radius: 7px;
                    border: 1px solid var(--subtle-border);
                    background: var(--content-background);
                    color: var(--content-color);
                    font-size: 12px;
                    cursor: pointer;
                    white-space: nowrap;
                }
                .pill-btn:hover:not(:disabled) {
                    border-color: var(--accent-color, #2563eb);
                    background: var(--subtle-background);
                }
                .pill-btn:disabled { opacity: 0.6; cursor: default; }
                .pill-btn.off {
                    color: var(--muted-color);
                    background: var(--subtle-background);
                }
                .user-btn {
                    @apply --horizontal;
                    align-items: center;
                    gap: 6px;
                    flex: none;
                    min-width: 170px;
                    max-width: 240px;
                    padding: 4px 9px;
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
                    width: 28px;
                    height: 28px;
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
                    width: 28px;
                    flex: none;
                }
            </style>
            <div class="line" ~class="{ 'is-root': depth === 0, 'is-disabled': Boolean(node?.disabled) }" :style="indentStyle">
                <span class="exp" ~class="{ empty: !hasChildren }" @tap.stop="expanded = !expanded">
                    <oda-icon ~if="hasChildren" :icon="expanded ? 'icons:chevron-right:90' : 'icons:chevron-right'" icon-size="16"></oda-icon>
                </span>
                <oda-icon :icon="node?.icon || 'odant:class'" :fill="node?.color || ''" icon-size="18"></oda-icon>
                <span class="lbl" ~class="{ 'root-lbl': depth === 0 }" :style="labelStyle" :title="node?.path" @tap.stop="openSelf()">{{node?.label || node?.path}}</span>

                <!-- Для $structure: бейдж замещения и выбор USER -->
                <span class="del-badge" ~if="delegateText" :title="delegateHint" @tap.stop="onDelegate()">
                    <oda-icon icon="icons:swap-horiz" icon-size="13"></oda-icon>
                    <span>{{delegateText}}</span>
                </span>
                <button type="button" class="user-btn" ~if="node?.isStructure" ~class="{ inherited: isInherited }" :disabled="!node?.canManage" :title="userTitle" @tap.stop="onPickUser($event)">
                    <oda-icon :icon="userIcon" icon-size="15"></oda-icon>
                    <span class="user-txt">{{userDisplay}}</span>
                    <oda-icon ~if="node?.canManage" icon="icons:expand-more" icon-size="14" style="opacity:.65;"></oda-icon>
                </button>

                <!-- Для классов и плагинов: активность и доступ ролей -->
                <button type="button" class="pill-btn" ~if="node?.canToggleEnabled" ~class="{ off: Boolean(node?.disabled) }" :title="node?.disabled ? 'Включить' : 'Отключить'" @tap.stop="onToggleEnabled()">
                    <oda-icon :icon="node?.disabled ? 'icons:check-box-outline-blank' : 'icons:check-box'" icon-size="14"></oda-icon>
                    <span>{{node?.disabled ? 'Откл.' : 'Вкл.'}}</span>
                </button>
                <button type="button" class="pill-btn" ~if="showRoleAccessBtn" title="Настройка доступа ролей к этому классу/плагину" @tap.stop="onOpenRoleAccess($event)">
                    <oda-icon icon="icons:security" icon-size="14"></oda-icon>
                    <span>{{roleAccessLabel}}</span>
                </button>

                <!-- Самая правая кнопка — создание дочернего элемента -->
                <button type="button" class="add-btn" ~if="node?.canCreateChild" title="Создать дочерний элемент" @tap.stop="onCreateChild($event)">
                    <oda-icon icon="icons:add" icon-size="16"></oda-icon>
                </button>
                <span class="add-placeholder" ~if="!node?.canCreateChild"></span>
            </div>
            <div ~if="hasChildren && expanded">
                <struct-tree-row ~for="node.children" :node="$for.item" :depth="depth + 1" :controller :version></struct-tree-row>
            </div>
        `,
        node: null,
        depth: 0,
        controller: null,
        version: 0,
        expanded: false,
        attached() {
            if (this.depth < 2)
                this.expanded = true;
        },
        get hasChildren() { return Array.isArray(this.node?.children) && this.node.children.length > 0; },
        get indentStyle() { return `padding-left: ${10 + (Number(this.depth) || 0) * 18}px;`; },
        get labelStyle() { return this.node?.color ? `color: ${this.node.color};` : ''; },
        get isInherited() { return Boolean(this.node?.isRole && !this.node?.user); },
        get userIcon() {
            const u = this.node?.user;
            if (!u)
                return 'icons:subdirectory-arrow-right';
            if (String(u).startsWith('/'))
                return this.controller?.structureIcon?.(u) || 'odant:structure';
            return 'icons:account-circle';
        },
        get userDisplay() {
            void this.version;
            const n = this.node;
            if (!n)
                return '—';
            if (n.user) {
                if (String(n.user).startsWith('/'))
                    return this.controller?.structureLabel?.(n.user) || n.user;
                return this.controller?.userLabel?.(n.user) || n.user;
            }
            const eff = n.effectiveUser;
            if (eff?.uid) {
                const who = this.controller?.userLabel?.(eff.uid) || eff.uid;
                return `Наследуется (${who})`;
            }
            return n.isRole ? 'Наследуется' : 'Не назначен';
        },
        get userTitle() {
            const n = this.node;
            if (!n)
                return '';
            if (n.user && String(n.user).startsWith('/'))
                return `Ссылка на структуру: ${n.user}`;
            return n.canManage ? 'Нажмите, чтобы изменить USER' : 'Только просмотр';
        },
        get delegateText() {
            const d = this.node?.delegate;
            if (!d?.user)
                return '';
            const who = this.controller?.userLabel?.(d.user) || d.user;
            return d.active ? `Замещает: ${who}` : `Замещение (неактивно): ${who}`;
        },
        get delegateHint() {
            const d = this.node?.delegate;
            if (!d?.user)
                return '';
            const period = [d.from ? `с ${d.from}` : '', d.to ? `по ${d.to}` : ''].filter(Boolean).join(' ');
            return `Временное замещение (${period || 'бессрочно'})`;
        },
        get showRoleAccessBtn() {
            void this.version;
            return Boolean(this.node?.isAccessTarget && (this.controller?.rolesInScope?.length || 0) > 0);
        },
        get roleAccessLabel() {
            void this.version;
            const n = this.controller?.countRolesWithAccess?.(this.node?.path) || 0;
            return n > 0 ? `Доступ (${n})` : 'Доступ';
        },
        openSelf() { this.controller?.openNode?.(this.node); },
        onPickUser(e) {
            if (this.node?.canManage)
                this.controller?.pickUser?.(this.node, e?.currentTarget);
        },
        onDelegate() {
            if (this.node?.canManageDelegate)
                this.controller?.openDelegate?.(this.node);
        },
        onToggleEnabled() {
            if (this.node?.canToggleEnabled)
                this.controller?.toggleNodeEnabled?.(this.node);
        },
        onOpenRoleAccess(e) {
            this.controller?.openRoleAccessPopover?.(this.node, e?.currentTarget);
        },
        onCreateChild(e) {
            if (this.node?.canCreateChild)
                this.controller?.createChild?.(this.node, e?.currentTarget);
        },
    });
}

export default {
    label: 'Структура',
    description: 'Дерево дочерних элементов, назначение ответственных (USER), доступ к классам и плагинам и создание дочерних',
    icon: 'odant:structure',
    order: 20,
    roles: ['BOSS', 'USER'],
    consultantHint: 'Поясни структуру элемента, текущие назначения USER, доступ ролей к классам и плагинам и правила создания дочерних элементов.',
    async allowUse($context) {
        if (!$context)
            return false;
        await $context.init?.catch?.(() => {});
        if ($context.DATA?.usersContainer === true)
            return false;
        if ($context.DATA?.isRole === true)
            return true;
        const allowed = typeof $context.allowed_child_types !== 'undefined'
            ? (await Promise.resolve($context.allowed_child_types).catch(() => []) || [])
            : [];
        if (Array.isArray(allowed) && allowed.length > 0)
            return true;
        const kids = (await $context.items?.catch?.(() => [])) || (await Promise.resolve($context.items).catch(() => [])) || [];
        return kids.some(c => c && c.id && c.id[0] !== '$' && c.id[0] !== '#' && c.id[0] !== '.' && c.type !== '$file' && c.type !== '$handler');
    },
    component: {
        imports: 'oda//icon, oda//button',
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
                    min-height: 160px;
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
                .empty {
                    padding: 20px;
                    text-align: center;
                    color: var(--muted-color);
                    font-size: 12.5px;
                }
            </style>

            <div class="notice err" ~if="error">{{error}}</div>
            <div class="notice" ~if="notice && !error">{{notice}}</div>
            <div class="empty" ~if="loading">Загрузка структуры…</div>

            <div class="card" ~class="{ grow: !hasRoleLinks }" ~if="!loading">
                <div class="tree-wrap" ~if="rootNode">
                    <struct-tree-row :node="rootNode" :depth="0" :controller="selfController" :version="treeVersion"></struct-tree-row>
                </div>
                <div class="empty" ~if="!rootNode">Нет доступных дочерних элементов.</div>
            </div>

            <div class="card grow" ~if="!loading && hasRoleLinks">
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
                    <struct-link-row ~for="roleParentTree" :node="$for.item" :depth="0" :controller="selfController" :version="treeVersion"></struct-link-row>
                </div>
            </div>
        `,
        $item: {
            $def: null,
            set(n, o) {
                if (o && this._onChanged)
                    o.unlisten?.('changed', this._onChanged);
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
        selectableStructures: null,
        allUsers: [],
        rolesInScope: [],
        roleAccess: null,
        canInstallPlugin: false,
        systemModules: [],
        treeVersion: 0,

        get selfController() { return this; },
        get roleCanManage() { return Boolean(this.roleAccess?.canManage); },
        get roleParentTree() { return Array.isArray(this.roleAccess?.parentTree) ? this.roleAccess.parentTree : []; },
        get hasRoleLinks() { return Boolean(this.roleAccess?.isRole && this.roleParentTree.length > 0); },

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
        },

        async reload() {
            const item = this.$item;
            if (!item)
                return;
            const seq = (this._reloadSeq = (this._reloadSeq || 0) + 1);
            this.loading = true;
            this.error = '';
            try {
                const res = await item.fetch('structure_tree').catch(err => {
                    this.error = String(err?.message || err);
                    return null;
                });
                if (seq !== this._reloadSeq || this.$item !== item)
                    return;
                this.rootNode = res?.root || null;
                this.selectableStructures = res?.selectableStructures || res?.root || null;
                this.allUsers = Array.isArray(res?.allUsers) ? res.allUsers : [];
                this.rolesInScope = Array.isArray(res?.rolesInScope) ? res.rolesInScope : [];
                this.roleAccess = res?.roleAccess || null;
                this.canInstallPlugin = Boolean(res?.canInstallPlugin);
                this.systemModules = Array.isArray(res?.systemModules) ? res.systemModules : [];
                this.treeVersion++;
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

        _findStructInTree(node, targetPath) {
            if (!node)
                return null;
            if (node.path === targetPath)
                return node;
            for (const ch of node.children || []) {
                const found = this._findStructInTree(ch, targetPath);
                if (found)
                    return found;
            }
            return null;
        },
        structureLabel(p) {
            const found = this._findStructInTree(this.selectableStructures || this.rootNode, p);
            return found?.label || p;
        },
        structureIcon(p) {
            const found = this._findStructInTree(this.selectableStructures || this.rootNode, p);
            return found?.icon || 'odant:structure';
        },
        userLabel(uid) {
            const id = String(uid || '').trim();
            if (!id)
                return '';
            if (id === 'USERS')
                return 'Все пользователи (USERS)';
            if (id === 'GUESTS')
                return 'Гости (GUESTS)';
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
            const parentMax = node?.parentMaxAccess || 'delete';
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
            await this._saveLinksOnItem(this.$item, cur, `Права доступа для ${p}: ${ACCESS_SHORT[level] || level}`);
        },

        async setRoleLinkAccess(role, clsPath, level) {
            if (!role?.path || !role.canManage)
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

        async _saveLinksOnItem(target, links, summary) {
            this.saving = true;
            this.error = '';
            this.notice = '';
            try {
                const origin = typeof window !== 'undefined' ? window.location.origin : '';
                await target.fetch('security_update', {
                    post: JSON.stringify({ security: { LINKS: links }, summary, origin }),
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
            if (nodePath === this.$item?.path)
                return this.$item;
            const target = await WORK.get_item(nodePath).catch(() => null);
            return Array.isArray(target) ? target.at(-1) : target;
        },

        async openNode(node) {
            const item = await this._resolveItem(node?.path);
            if (!item)
                return;
            const exec = top?.execute || window.execute;
            exec?.(item);
        },

        async openDelegate(node) {
            if (!node?.path || !node.canManageDelegate)
                return;
            const item = await this._resolveItem(node.path);
            if (!item)
                return;
            const mod = await import('/$server/$folder/$class/$structure/handlers/methods/delegate/$handler/class.js');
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
            if (isRole) {
                const eff = node.effectiveUser;
                const parentHint = eff?.inheritedFromLabel || eff?.fromLabel || '';
                const effWho = eff?.uid ? this.userLabel(eff.uid) : '';
                inheritOptionText = parentHint && effWho
                    ? `Наследуется от ${parentHint} (${effWho})`
                    : (effWho ? `Наследуется (${effWho})` : 'Наследуется (не назначен)');
            }
            const el = ODA.createComponent('struct-user-picker', {
                users: this.allUsers,
                allowInherit: isRole,
                inheritOptionText,
                allowStructures: isRole,
                structuresRoot: isRole ? this.selectableStructures : null,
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
            let picked = null;
            try {
                const el = ODA.createComponent('struct-plugin-picker', { items: mods });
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
            if (!node?.canCreateChild || !Array.isArray(node.childKinds) || !node.childKinds.length)
                return;
            const dlg = ODA.createComponent('struct-create-dialog', {
                ownerNode: node,
                kinds: node.childKinds,
                users: this.allUsers,
            });
            try {
                const res = await WORK.showDialog(dlg, {
                    allowClose: true,
                    TITLE: { label: `Новый элемент в «${node.label || node.path}»`, icon: 'icons:add' },
                    OK: {
                        label: 'Создать',
                        icon: 'icons:check',
                        tap: async (d) => {
                            const payload = dlg.validate();
                            if (payload)
                                d?.close?.(payload);
                        },
                    },
                    CANCEL: { label: 'Отмена', icon: 'icons:close' },
                }, anchor);
                if (!res || typeof res !== 'object')
                    return;
                this.saving = true;
                this.error = '';
                this.notice = '';
                const target = await this._resolveItem(node.createTargetPath || node.path);
                if (!target)
                    throw new Error(`Узел ${node.path} не найден`);
                await target.fetch('create', {
                    id: res.name,
                    label: res.name,
                    type: res.type,
                    ...(res.user ? { user: res.user } : {}),
                });
                target.reset?.();
                target.increaseVersion?.();
                target.fire?.('changed');
                if (target !== this.$item) {
                    this.$item?.reset?.();
                    this.$item?.increaseVersion?.();
                    this.$item?.fire?.('changed');
                }
                this.notice = `Создан элемент «${res.name}» (${res.kindLabel})`;
                await this.reload();
            }
            catch (err) {
                if (!(err instanceof WORK.CancelError))
                    this.error = String(err?.message || err);
            }
            finally {
                this.saving = false;
            }
        },
    },
};
