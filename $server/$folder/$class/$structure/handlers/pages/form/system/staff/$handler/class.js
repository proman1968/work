/**
 * Вкладка «Система → Пользователи» (`form/system/staff`):
 * единое организационное дерево структур с одним дропдауном `USER` в каждой строке
 * (для `$server`/`$project` — только люди, только замена; для `$role` — люди, структуры или наследование)
 * и кнопкой `+` для создания дочерних проектов, ролей и подролей.
 */

if (typeof ODA === 'function' && !customElements.get('staff-struct-picker-node')) {
    ODA({
        is: 'staff-struct-picker-node',
        imports: 'oda//icon',
        template: /* html */`
            <style>
                :host {
                    display: block;
                }
                .srow {
                    @apply --horizontal;
                    align-items: center;
                    gap: 6px;
                    padding: 5px 8px;
                    border-radius: 6px;
                    cursor: pointer;
                }
                .srow:hover:not(.disabled) {
                    background: var(--subtle-background);
                }
                .srow.selected {
                    background: color-mix(in srgb, var(--accent-color, #2563eb) 12%, transparent);
                    color: var(--accent-color, #2563eb);
                    font-weight: 600;
                }
                .srow.disabled {
                    opacity: 0.45;
                    cursor: not-allowed;
                }
                .exp {
                    width: 16px;
                    display: inline-flex;
                    justify-content: center;
                    flex: none;
                    opacity: 0.72;
                }
                .exp.empty {
                    opacity: 0;
                    pointer-events: none;
                }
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
                    flex: none;
                }
            </style>
            <div ~if="visible" class="srow" ~class="{ selected: isSelected, disabled: isBlocked }" :style="indentStyle" @tap.stop="onRowTap">
                <span class="exp" ~class="{ empty: !hasVisibleChildren }" @tap.stop="expanded = !expanded">
                    <oda-icon ~if="hasVisibleChildren" :icon="expanded ? 'icons:chevron-right:90' : 'icons:chevron-right'" icon-size="14"></oda-icon>
                </span>
                <oda-icon :icon="node?.icon || 'icons:supervisor-account'" :fill="node?.color || ''" icon-size="16"></oda-icon>
                <span class="sname" :title="node?.path">{{node?.label || node?.path}}</span>
                <span class="seff" ~if="effectiveLabel">({{effectiveLabel}})</span>
            </div>
            <div ~if="visible && hasVisibleChildren && (expanded || hasQuery)">
                <staff-struct-picker-node
                    ~for="node.children"
                    :node="$for.item"
                    :depth="depth + 1"
                    :query
                    :current-value
                    :forbidden-path
                    :picker>
                </staff-struct-picker-node>
            </div>
        `,
        node: null,
        depth: 0,
        query: '',
        currentValue: '',
        forbiddenPath: '',
        picker: null,
        expanded: false,
        attached() {
            if (this.depth < 2)
                this.expanded = true;
        },
        get hasQuery() {
            return Boolean(String(this.query || '').trim());
        },
        get isBlocked() {
            const p = String(this.node?.path || '');
            const f = String(this.forbiddenPath || '');
            if (!p || !f)
                return false;
            return p === f || p.startsWith(f + '/');
        },
        get isSelected() {
            return Boolean(this.currentValue && this.node?.path === this.currentValue);
        },
        get effectiveLabel() {
            const uid = this.node?.effectiveUser?.uid;
            if (!uid)
                return '';
            return this.picker?.userLabel?.(uid) || uid;
        },
        _matches(node, q) {
            if (!node)
                return false;
            if (!q)
                return true;
            const hay = `${node.label || ''} ${node.path || ''} ${this.picker?.userLabel?.(node.effectiveUser?.uid) || ''}`.toLowerCase();
            if (hay.includes(q))
                return true;
            return Array.isArray(node.children) && node.children.some(c => this._matches(c, q));
        },
        get visible() {
            const q = String(this.query || '').trim().toLowerCase();
            return this._matches(this.node, q);
        },
        get hasVisibleChildren() {
            const q = String(this.query || '').trim().toLowerCase();
            const ch = Array.isArray(this.node?.children) ? this.node.children : [];
            if (!q)
                return ch.length > 0;
            return ch.some(c => this._matches(c, q));
        },
        get indentStyle() {
            return `padding-left: ${6 + (Number(this.depth) || 0) * 14}px;`;
        },
        onRowTap() {
            if (this.isBlocked)
                return;
            this.picker?.pick?.(this.node?.path);
        },
    });
}

if (typeof ODA === 'function' && !customElements.get('staff-user-picker')) {
    ODA({
        is: 'staff-user-picker',
        imports: 'oda//icon',
        template: /* html */`
            <style>
                :host {
                    @apply --vertical;
                    min-width: 300px;
                    max-width: 400px;
                    max-height: 420px;
                    background: var(--content-background);
                    color: var(--content-color);
                    font-size: 13px;
                }
                .search {
                    padding: 8px 10px;
                    border-bottom: 1px solid var(--subtle-border);
                }
                .search input {
                    width: 100%;
                    box-sizing: border-box;
                    padding: 6px 9px;
                    border-radius: 6px;
                    border: 1px solid var(--subtle-border);
                    background: var(--subtle-background);
                    color: var(--content-color);
                    font-size: 12.5px;
                    outline: none;
                }
                .list {
                    overflow-y: auto;
                    padding: 4px;
                }
                .sec-hdr {
                    font-size: 10.5px;
                    font-weight: 700;
                    text-transform: uppercase;
                    letter-spacing: 0.04em;
                    color: var(--muted-color);
                    padding: 8px 8px 4px;
                }
                .row {
                    @apply --horizontal;
                    align-items: center;
                    gap: 8px;
                    padding: 6px 8px;
                    border-radius: 6px;
                    cursor: pointer;
                }
                .row:hover {
                    background: var(--subtle-background);
                }
                .row.selected {
                    background: color-mix(in srgb, var(--accent-color, #2563eb) 12%, transparent);
                    color: var(--accent-color, #2563eb);
                    font-weight: 600;
                }
                .row.inherit-row {
                    border-bottom: 1px solid color-mix(in srgb, var(--subtle-border) 65%, transparent);
                    margin-bottom: 2px;
                    font-style: italic;
                }
                .name {
                    @apply --flex;
                    overflow: hidden;
                    text-overflow: ellipsis;
                    white-space: nowrap;
                }
                .uid {
                    font-size: 11px;
                    color: var(--muted-color);
                    font-family: monospace;
                }
                .empty {
                    padding: 14px;
                    text-align: center;
                    color: var(--muted-color);
                    font-size: 12px;
                }
            </style>
            <div class="search">
                <input type="text" placeholder="Поиск…" ::value="query" autofocus>
            </div>
            <div class="list">
                <div class="row inherit-row" ~if="allowInherit" ~class="{ selected: !currentValue }" @tap="pick('')">
                    <oda-icon icon="icons:subdirectory-arrow-right" icon-size="16"></oda-icon>
                    <span class="name">{{inheritOptionText}}</span>
                    <oda-icon ~if="!currentValue" icon="icons:check" icon-size="15"></oda-icon>
                </div>

                <div class="sec-hdr" ~if="allowStructures && filteredUsers.length">Пользователи</div>
                <div class="row" ~for="filteredUsers" ~class="{ selected: currentValue === $for.item.id }" @tap="pick($for.item.id)">
                    <oda-icon :icon="$for.item.icon || 'icons:person'" icon-size="18"></oda-icon>
                    <span class="name">{{$for.item.label}}</span>
                    <span class="uid" ~if="$for.item.id !== 'USERS' && $for.item.id !== 'GUESTS'">{{$for.item.id}}</span>
                    <oda-icon ~if="currentValue === $for.item.id" icon="icons:check" icon-size="15"></oda-icon>
                </div>

                <div class="sec-hdr" ~if="allowStructures && structuresRoot">Структуры</div>
                <staff-struct-picker-node
                    ~if="allowStructures && structuresRoot"
                    :node="structuresRoot"
                    :depth="0"
                    :query
                    :current-value
                    :forbidden-path
                    :picker="selfPicker">
                </staff-struct-picker-node>

                <div class="empty" ~if="!allowInherit && !filteredUsers.length && (!allowStructures || !structuresRoot)">Ничего не найдено</div>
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
        get selfPicker() {
            return this;
        },
        userLabel(uid) {
            const id = String(uid || '').trim();
            if (!id)
                return '';
            if (id === 'USERS')
                return 'Все пользователи (USERS)';
            if (id === 'GUESTS')
                return 'Гости (GUESTS)';
            const found = (this.users || []).find(u => u.id === id);
            return found?.label || id;
        },
        get filteredUsers() {
            const q = String(this.query || '').trim().toLowerCase();
            const list = [...(this.users || [])];
            if (this.allowStructures) {
                list.push(
                    { id: 'USERS', label: 'Все пользователи (USERS)', email: '', icon: 'icons:supervisor-account' },
                    { id: 'GUESTS', label: 'Гости (GUESTS)', email: '', icon: 'icons:language' }
                );
            }
            return list.filter(u => {
                if (!u?.id)
                    return false;
                if (!q)
                    return true;
                return String(u.label || '').toLowerCase().includes(q)
                    || String(u.email || '').toLowerCase().includes(q)
                    || String(u.id || '').toLowerCase().includes(q);
            });
        },
        pick(val) {
            this.fire('ok', val == null ? '' : String(val));
        },
    });
}

if (typeof ODA === 'function' && !customElements.get('staff-create-child-dialog')) {
    ODA({
        is: 'staff-create-child-dialog',
        imports: 'oda//icon',
        template: /* html */`
            <style>
                :host {
                    @apply --vertical;
                    gap: 12px;
                    padding: 16px 18px;
                    min-width: 380px;
                    max-width: 480px;
                    color: var(--content-color);
                    background: var(--content-background);
                    font-size: 13px;
                    box-sizing: border-box;
                }
                .field {
                    @apply --vertical;
                    gap: 5px;
                }
                .field > label {
                    font-size: 12px;
                    font-weight: 600;
                    color: var(--muted-color);
                }
                .kinds {
                    @apply --horizontal;
                    gap: 8px;
                }
                .kind-btn {
                    @apply --horizontal;
                    @apply --flex;
                    align-items: center;
                    justify-content: center;
                    gap: 6px;
                    padding: 8px 10px;
                    border-radius: 8px;
                    border: 1px solid var(--subtle-border);
                    background: var(--content-background);
                    color: var(--content-color);
                    font: inherit;
                    font-size: 13px;
                    cursor: pointer;
                }
                .kind-btn.active {
                    border-color: var(--accent-color, #2563eb);
                    background: color-mix(in srgb, var(--accent-color, #2563eb) 10%, var(--content-background));
                    color: var(--accent-color, #2563eb);
                    font-weight: 600;
                }
                input[type="text"], select {
                    width: 100%;
                    box-sizing: border-box;
                    padding: 8px 10px;
                    border-radius: 7px;
                    border: 1px solid var(--subtle-border);
                    background: var(--content-background);
                    color: var(--content-color);
                    font: inherit;
                    font-size: 13px;
                    outline: none;
                }
                input[type="text"]:focus, select:focus {
                    border-color: var(--accent-color, #2563eb);
                }
                .err {
                    padding: 8px 10px;
                    border-radius: 7px;
                    background: rgba(239, 68, 68, 0.12);
                    color: light-dark(#b91c1c, #f87171);
                    font-size: 12.5px;
                }
            </style>

            <div class="err" ~if="error">{{error}}</div>

            <div class="field" ~if="kinds.length > 1">
                <label>Что создать</label>
                <div class="kinds">
                    <button type="button" class="kind-btn" ~for="kinds" ~class="{ active: selectedType === $for.item.type }" @tap="selectKind($for.item)">
                        <oda-icon :icon="$for.item.icon || 'icons:add'" icon-size="16"></oda-icon>
                        <span>{{$for.item.label}}</span>
                    </button>
                </div>
            </div>

            <div class="field">
                <label>Название ({{activeKind?.label || 'Узел'}})</label>
                <input type="text" placeholder="Например: Бухгалтерия" ::value="name" autofocus>
            </div>

            <div class="field">
                <label>{{activeKind?.requireHuman ? 'Ответственный (USER, обязательно человек)' : 'Ответственный (USER)'}}</label>
                <select ::value="selectedUser">
                    <option ~if="!activeKind?.requireHuman" value="">Наследуется от «{{parentNode?.label || parentNode?.path}}»</option>
                    <option ~for="users" :value="$for.item.id">{{$for.item.label}} ({{$for.item.id}})</option>
                </select>
            </div>
        `,
        parentNode: null,
        kinds: [],
        users: [],
        selectedType: '',
        name: '',
        selectedUser: '',
        error: '',
        get activeKind() {
            return (this.kinds || []).find(k => k.type === this.selectedType) || this.kinds?.[0] || null;
        },
        attached() {
            if (!this.selectedType && this.kinds?.length)
                this.selectedType = this.kinds[0].type;
            this._syncDefaultUser();
        },
        selectKind(kind) {
            this.selectedType = kind?.type || '';
            this._syncDefaultUser();
        },
        _syncDefaultUser() {
            if (this.activeKind?.requireHuman) {
                const fallback = this.parentNode?.user || this.parentNode?.effectiveUser?.uid || this.users?.[0]?.id || '';
                if (!this.selectedUser)
                    this.selectedUser = fallback;
            }
            else {
                this.selectedUser = '';
            }
        },
        validate() {
            const nm = String(this.name || '').trim();
            if (!nm) {
                this.error = 'Введите название';
                return null;
            }
            const kind = this.activeKind;
            if (!kind?.type) {
                this.error = 'Не выбран тип создаваемого узла';
                return null;
            }
            if (kind.requireHuman && !this.selectedUser) {
                this.error = 'Для проекта необходимо выбрать ответственного пользователя';
                return null;
            }
            this.error = '';
            return {
                name: nm,
                type: kind.type,
                kindLabel: kind.label,
                user: this.selectedUser || '',
            };
        },
    });
}

if (typeof ODA === 'function' && !customElements.get('staff-tree-row')) {
    ODA({
        is: 'staff-tree-row',
        imports: 'oda//icon',
        template: /* html */`
            <style>
                :host {
                    @apply --vertical;
                    display: block;
                }
                .line {
                    @apply --horizontal;
                    align-items: center;
                    gap: 8px;
                    padding: 7px 12px;
                    border-bottom: 1px solid color-mix(in srgb, var(--subtle-border) 55%, transparent);
                    min-height: 40px;
                    box-sizing: border-box;
                }
                .line:hover {
                    background: color-mix(in srgb, var(--subtle-background) 65%, transparent);
                }
                .exp {
                    width: 18px;
                    display: inline-flex;
                    justify-content: center;
                    cursor: pointer;
                    opacity: 0.72;
                    flex: none;
                }
                .exp.empty {
                    cursor: default;
                    opacity: 0;
                    pointer-events: none;
                }
                .node-info {
                    @apply --horizontal;
                    align-items: center;
                    gap: 7px;
                    min-width: 0;
                    flex: 1 1 200px;
                }
                .lbl {
                    min-width: 0;
                    overflow: hidden;
                    text-overflow: ellipsis;
                    white-space: nowrap;
                    font-size: 13px;
                    cursor: pointer;
                }
                .lbl:hover {
                    color: var(--accent-color, #2563eb);
                    text-decoration: underline;
                }
                .lbl.root-kind {
                    font-weight: 700;
                }
                .del-pill {
                    flex: none;
                    font-size: 11px;
                    padding: 2px 7px;
                    border-radius: 999px;
                    border: 1px solid color-mix(in srgb, #f59e0b 45%, var(--subtle-border));
                    background: color-mix(in srgb, #f59e0b 12%, var(--content-background));
                    color: light-dark(#b45309, #fbbf24);
                    white-space: nowrap;
                }
                .del-pill.clickable {
                    cursor: pointer;
                }
                .del-pill.clickable:hover {
                    border-color: #f59e0b;
                }
                .assign-col {
                    @apply --horizontal;
                    align-items: center;
                    justify-content: flex-end;
                    gap: 6px;
                    flex: 0 1 340px;
                    min-width: 0;
                }
                .user-select {
                    @apply --horizontal;
                    align-items: center;
                    gap: 6px;
                    height: 29px;
                    min-width: 190px;
                    max-width: 290px;
                    padding: 0 9px;
                    border-radius: 7px;
                    border: 1px solid var(--subtle-border);
                    background: var(--content-background);
                    color: var(--content-color);
                    font: inherit;
                    font-size: 12.5px;
                    cursor: pointer;
                    box-sizing: border-box;
                    text-align: left;
                }
                .user-select:hover:not(:disabled) {
                    border-color: var(--accent-color, #2563eb);
                }
                .user-select:disabled {
                    opacity: 0.72;
                    cursor: default;
                    background: var(--subtle-background);
                }
                .user-select.inherited .sel-text {
                    color: var(--muted-color);
                    font-style: italic;
                }
                .sel-text {
                    @apply --flex;
                    min-width: 0;
                    overflow: hidden;
                    text-overflow: ellipsis;
                    white-space: nowrap;
                }
                .sel-arrow {
                    opacity: 0.65;
                    flex: none;
                }
                .act-btn {
                    @apply --horizontal;
                    align-items: center;
                    justify-content: center;
                    width: 28px;
                    height: 28px;
                    padding: 0;
                    border-radius: 7px;
                    border: 1px solid var(--subtle-border);
                    background: var(--content-background);
                    color: var(--content-color);
                    cursor: pointer;
                    flex: none;
                }
                .act-btn:hover:not(:disabled) {
                    border-color: var(--accent-color, #2563eb);
                    color: var(--accent-color, #2563eb);
                }
                .act-btn:disabled {
                    opacity: 0.45;
                    cursor: not-allowed;
                }
            </style>
            <div class="line" :style="indentStyle">
                <span class="exp" ~class="{ empty: !hasChildren }" @tap.stop="expanded = !expanded">
                    <oda-icon ~if="hasChildren" :icon="expanded ? 'icons:chevron-right:90' : 'icons:chevron-right'" icon-size="16"></oda-icon>
                </span>
                <div class="node-info">
                    <oda-icon :icon="node?.icon || 'icons:supervisor-account'" :fill="node?.color || ''" icon-size="18"></oda-icon>
                    <span class="lbl" ~class="{ 'root-kind': !node?.isRole }" :style="labelStyle" :title="node?.path" @tap.stop="openNode">{{node?.label || node?.path}}</span>
                    <span class="del-pill" ~if="delegateText" ~class="{ clickable: canManageDelegate }" :title="delegateTitle" @tap.stop="openDelegate">{{delegateText}}</span>
                </div>
                <div class="assign-col">
                    <button type="button" class="user-select" ~class="{ inherited: !directUser }" :disabled="!canManage" :title="dropdownTitle" @tap.stop="openUserDropdown($event)">
                        <oda-icon :icon="dropdownIcon" icon-size="15"></oda-icon>
                        <span class="sel-text">{{dropdownText}}</span>
                        <oda-icon ~if="canManage" class="sel-arrow" icon="icons:expand-more" icon-size="15"></oda-icon>
                    </button>
                    <button type="button" class="act-btn" ~if="canCreateChild" title="Добавить дочерний узел" @tap.stop="createChild($event)">
                        <oda-icon icon="icons:add" icon-size="15"></oda-icon>
                    </button>
                </div>
            </div>
            <div ~if="hasChildren && expanded">
                <staff-tree-row ~for="node.children" :node="$for.item" :depth="depth + 1" :controller :version></staff-tree-row>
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
        get hasChildren() {
            return Array.isArray(this.node?.children) && this.node.children.length > 0;
        },
        get indentStyle() {
            return `padding-left: ${10 + (Number(this.depth) || 0) * 18}px;`;
        },
        get labelStyle() {
            return this.node?.color ? `color: ${this.node.color};` : '';
        },
        get canManage() {
            void this.version;
            return Boolean(this.node?.canManage) && !this.controller?.saving;
        },
        get canManageDelegate() {
            void this.version;
            return Boolean(this.node?.canManageDelegate) && !this.controller?.saving;
        },
        get canCreateChild() {
            void this.version;
            return Boolean(this.node?.canCreateChild) && Array.isArray(this.node?.childKinds) && this.node.childKinds.length > 0 && !this.controller?.saving;
        },
        get directUser() {
            void this.version;
            return this.node?.user || '';
        },
        get dropdownIcon() {
            const u = this.directUser;
            if (!u)
                return 'icons:subdirectory-arrow-right';
            if (u.startsWith('/'))
                return this.controller?.structureIcon?.(u) || 'odant:structure';
            if (u === 'USERS')
                return 'icons:supervisor-account';
            if (u === 'GUESTS')
                return 'icons:language';
            return 'icons:person';
        },
        get dropdownText() {
            void this.version;
            const u = this.directUser;
            if (u) {
                if (u.startsWith('/')) {
                    const structName = this.node?.effectiveUser?.viaStructureLabel || this.controller?.structureLabel?.(u) || u;
                    const effUid = this.node?.effectiveUser?.uid;
                    const effName = effUid ? this.userLabel(effUid) : '';
                    return effName ? `${structName} (${effName})` : structName;
                }
                return this.userLabel(u);
            }
            const eff = this.node?.effectiveUser;
            if (eff?.uid) {
                const from = eff.inheritedFromLabel || eff.fromLabel || eff.fromPath || '';
                const who = this.userLabel(eff.uid);
                return from ? `Наследуется от ${from} (${who})` : `Наследуется (${who})`;
            }
            return 'Не назначен';
        },
        get dropdownTitle() {
            return this.dropdownText;
        },
        get delegateText() {
            void this.version;
            const d = this.node?.delegate;
            if (!d?.user)
                return '';
            const who = this.userLabel(d.user);
            const until = d.to ? ` до ${d.to}` : (d.from ? ` с ${d.from}` : '');
            return d.active ? `замещает: ${who}${until}` : `запланировано: ${who}${until}`;
        },
        get delegateTitle() {
            const d = this.node?.delegate;
            if (!d?.user)
                return '';
            return this.canManageDelegate
                ? 'Нажмите, чтобы изменить или отозвать временное замещение'
                : 'Активное временное замещение';
        },
        userLabel(uid) {
            return this.controller?.userLabel?.(uid) || uid || '';
        },
        openNode() {
            this.controller?.openNode?.(this.node);
        },
        openDelegate() {
            if (!this.canManageDelegate)
                return;
            this.controller?.openDelegate?.(this.node);
        },
        openUserDropdown(e) {
            if (!this.canManage)
                return;
            this.controller?.pickUser?.(this.node, e?.currentTarget);
        },
        createChild(e) {
            if (!this.canCreateChild)
                return;
            this.controller?.createChild?.(this.node, e?.currentTarget);
        },
    });
}

export default {
    label: 'Пользователи',
    description: 'Структурное дерево, назначение ответственных (USER) и создание дочерних подразделений',
    icon: 'icons:supervisor-account',
    order: 20,
    consultantHint: 'Поясни структуру дерева, текущие назначения USER, наследование, ссылки на структуры и временные замещения.',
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
                    @apply --flex;
                    min-height: 0;
                    border: 1px solid var(--subtle-border);
                    border-radius: 10px;
                    background: var(--content-background);
                    overflow: hidden;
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
            <div class="empty" ~if="loading">Загрузка дерева пользователей…</div>

            <div class="card" ~if="!loading">
                <div class="tree-wrap" ~if="rootNode">
                    <staff-tree-row :node="rootNode" :depth="0" :controller="selfController" :version="treeVersion"></staff-tree-row>
                </div>
                <div class="empty" ~if="!rootNode">Нет доступных структур для отображения.</div>
            </div>
        `,
        $item: {
            $def: null,
            set(n, o) {
                if (o && this._onChanged)
                    o.unlisten?.('changed', this._onChanged);
                if (n) {
                    this._onChanged ??= () => this.debounce?.('staff-reload', () => this.reload(), 200) ?? this.reload();
                    n.listen?.('changed', this._onChanged);
                    this.reload();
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
        treeVersion: 0,
        get selfController() {
            return this;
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
        async attached() {
            if (this.$item)
                await this.reload();
        },
        detached() {
            if (this.$item && this._onChanged)
                this.$item.unlisten?.('changed', this._onChanged);
        },
        async reload() {
            if (!this.$item)
                return;
            this.loading = true;
            this.error = '';
            try {
                const treeRes = await this.$item.fetch('staff_tree').catch(err => {
                    this.error = String(err?.message || err);
                    return null;
                });
                this.rootNode = treeRes?.root || null;
                this.selectableStructures = treeRes?.selectableStructures || treeRes?.root || null;
                if (Array.isArray(treeRes?.allUsers))
                    this.allUsers = treeRes.allUsers;
                this.treeVersion++;
            }
            catch (err) {
                this.error = String(err?.message || err);
            }
            finally {
                this.loading = false;
            }
        },
        _formatNotice(baseSummary, notifications) {
            const list = Array.isArray(notifications) ? notifications : [];
            if (!list.length)
                return baseSummary || 'Сохранено';
            const sentCount = list.filter(n => n.sent).length;
            const failed = list.filter(n => !n.sent);
            const parts = [];
            if (sentCount > 0)
                parts.push(`уведомление отправлено (${sentCount})`);
            if (failed.length)
                parts.push(`письмо не отправлено: ${failed.map(f => f.reason || f.uid).join(', ')}`);
            return `${baseSummary}${parts.length ? ' · ' + parts.join('; ') : ''}`;
        },
        async openNode(node) {
            if (!node?.path)
                return;
            const target = node.path === this.$item?.path
                ? this.$item
                : await WORK.get_item(node.path).catch(() => null);
            const item = Array.isArray(target) ? target.at(-1) : target;
            if (!item)
                return;
            const exec = top?.execute || window.execute;
            exec?.(item);
        },
        async openDelegate(node) {
            if (!node?.path || !node.canManageDelegate)
                return;
            const target = node.path === this.$item?.path
                ? this.$item
                : await WORK.get_item(node.path).catch(() => null);
            const item = Array.isArray(target) ? target.at(-1) : target;
            if (!item)
                return;
            const mod = await import('/$server/$folder/$class/$structure/handlers/methods/delegate/$handler/class.js');
            const handler = mod?.default;
            if (handler?.execute) {
                await handler.execute.call({ $context: item, $item: item });
                await this.reload();
            }
        },
        async _persistNodeSecurity(node, security, summary) {
            if (!node?.path || !node.canManage)
                return;
            this.saving = true;
            this.error = '';
            this.notice = '';
            try {
                let target = node.path === this.$item?.path
                    ? this.$item
                    : await WORK.get_item(node.path).catch(() => null);
                if (Array.isArray(target))
                    target = target.at(-1);
                if (!target)
                    throw new Error(`Узел ${node.path} не найден`);
                const origin = typeof window !== 'undefined' ? window.location.origin : '';
                const res = await target.fetch('security_update', {
                    post: JSON.stringify({ security, summary, origin }),
                });
                target.reset?.();
                target.increaseVersion?.();
                target.fire?.('changed');
                if (target !== this.$item) {
                    this.$item?.reset?.();
                    this.$item?.increaseVersion?.();
                }
                this.notice = this._formatNotice(summary || 'Сохранено', res?.notifications);
                await this.reload();
            }
            catch (err) {
                this.error = String(err?.message || err);
            }
            finally {
                this.saving = false;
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
            const el = ODA.createComponent('staff-user-picker', {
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
            await this._persistNodeSecurity(
                node,
                { USER: nextVal },
                `Назначен USER в ${node.label || node.path}: ${desc}`
            );
        },
        async createChild(node, anchor) {
            if (!node?.canCreateChild || !Array.isArray(node.childKinds) || !node.childKinds.length)
                return;
            const dlg = ODA.createComponent('staff-create-child-dialog', {
                parentNode: node,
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
                            if (!payload)
                                return;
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
                const targetPath = node.createTargetPath || node.path;
                let target = targetPath === this.$item?.path
                    ? this.$item
                    : await WORK.get_item(targetPath).catch(() => null);
                if (Array.isArray(target))
                    target = target.at(-1);
                if (!target)
                    throw new Error(`Контейнер ${targetPath} не найден`);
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
                this.notice = `Создан узел «${res.name}» (${res.kindLabel})`;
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
