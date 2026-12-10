/**
 * Вкладка «Система → Пользователи» (`form/system/staff`):
 * единое организационное дерево структур от текущей точки (`$server`, `$project`, `$role`)
 * с inline-назначением и снятием `BOSS` (для `$server`/`$project`) и `USER` (для `$role`)
 * прямо в правой части каждой строки дерева.
 */

if (typeof ODA === 'function' && !customElements.get('staff-user-picker')) {
    ODA({
        is: 'staff-user-picker',
        imports: 'oda//icon',
        template: /* html */`
            <style>
                :host {
                    @apply --vertical;
                    min-width: 260px;
                    max-width: 340px;
                    max-height: 360px;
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
                <input type="text" placeholder="Поиск пользователя…" ::value="query" autofocus>
            </div>
            <div class="list">
                <div class="row" ~for="filtered" @tap="pick($for.item.id)">
                    <oda-icon :icon="$for.item.icon || 'icons:person'" icon-size="20"></oda-icon>
                    <span class="name">{{$for.item.label}}</span>
                    <span class="uid">{{$for.item.id}}</span>
                </div>
                <div class="empty" ~if="!filtered.length">Пользователи не найдены</div>
            </div>
        `,
        users: [],
        exclude: [],
        query: '',
        get filtered() {
            const q = String(this.query || '').trim().toLowerCase();
            const ex = new Set(Array.isArray(this.exclude) ? this.exclude : []);
            return (this.users || []).filter(u => {
                if (!u?.id || ex.has(u.id))
                    return false;
                if (!q)
                    return true;
                return String(u.label || '').toLowerCase().includes(q)
                    || String(u.email || '').toLowerCase().includes(q)
                    || String(u.id || '').toLowerCase().includes(q);
            });
        },
        pick(id) {
            this.fire('ok', id);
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
                    min-height: 38px;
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
                }
                .lbl.root-kind {
                    font-weight: 700;
                }
                .kind-tag {
                    flex: none;
                    font-size: 10.5px;
                    padding: 1px 6px;
                    border-radius: 999px;
                    border: 1px solid var(--subtle-border);
                    color: var(--muted-color);
                    background: var(--subtle-background);
                }
                .assign-col {
                    @apply --horizontal;
                    align-items: center;
                    justify-content: flex-end;
                    flex-wrap: wrap;
                    gap: 6px;
                    flex: 1 1 260px;
                    min-width: 0;
                }
                .chip {
                    @apply --horizontal;
                    align-items: center;
                    gap: 5px;
                    padding: 3px 9px 3px 7px;
                    border-radius: 16px;
                    border: 1px solid color-mix(in srgb, var(--accent-color, #2563eb) 32%, var(--subtle-border));
                    background: color-mix(in srgb, var(--accent-color, #2563eb) 10%, var(--content-background));
                    font-size: 12px;
                    max-width: 240px;
                }
                .chip.clickable {
                    cursor: pointer;
                }
                .chip.clickable:hover {
                    border-color: var(--accent-color, #2563eb);
                }
                .chip-name {
                    overflow: hidden;
                    text-overflow: ellipsis;
                    white-space: nowrap;
                }
                .chip-x {
                    border: none;
                    background: transparent;
                    color: var(--muted-color);
                    cursor: pointer;
                    padding: 0 2px;
                    font-size: 12px;
                    line-height: 1;
                    flex: none;
                }
                .chip-x:hover {
                    color: #dc2626;
                }
                .inherited-hint {
                    font-size: 12px;
                    color: var(--muted-color);
                    font-style: italic;
                    overflow: hidden;
                    text-overflow: ellipsis;
                    white-space: nowrap;
                    max-width: 240px;
                }
                .act-btn {
                    @apply --horizontal;
                    align-items: center;
                    justify-content: center;
                    gap: 4px;
                    height: 26px;
                    padding: 0 9px;
                    border-radius: 7px;
                    border: 1px solid var(--subtle-border);
                    background: var(--content-background);
                    color: var(--content-color);
                    font-size: 12px;
                    cursor: pointer;
                    flex: none;
                }
                .act-btn.icon-only {
                    width: 26px;
                    padding: 0;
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
                    <span class="lbl" ~class="{ 'root-kind': !node?.isRole }" :style="labelStyle" :title="node?.path">{{node?.label || node?.path}}</span>
                    <span class="kind-tag" ~if="!node?.isRole">BOSS</span>
                </div>
                <div class="assign-col" ~if="!node?.isRole">
                    <span class="chip" ~for="bossList">
                        <oda-icon icon="icons:person" icon-size="14"></oda-icon>
                        <span class="chip-name">{{userLabel($for.item)}}</span>
                        <button type="button" class="chip-x" ~if="canManage" title="Снять BOSS" @tap.stop="removeBoss($for.item)">✕</button>
                    </span>
                    <span class="inherited-hint" ~if="!bossList.length && inheritedBossText" :title="inheritedBossTitle">наследуется: {{inheritedBossText}}</span>
                    <span class="inherited-hint" ~if="!bossList.length && !inheritedBossText">не задан</span>
                    <button type="button" class="act-btn icon-only" ~if="canManage" title="Добавить владельца (BOSS)" @tap.stop="pickBoss($event)">
                        <oda-icon icon="icons:add" icon-size="15"></oda-icon>
                    </button>
                </div>
                <div class="assign-col" ~if="node?.isRole">
                    <span class="chip" ~if="roleUser" ~class="{ clickable: canManage }" :title="canManage ? 'Нажмите, чтобы сменить пользователя' : ''" @tap.stop="onRoleChipTap($event)">
                        <oda-icon icon="icons:person" icon-size="14"></oda-icon>
                        <span class="chip-name">{{userLabel(roleUser)}}</span>
                        <button type="button" class="chip-x" ~if="canManage" title="Снять назначение" @tap.stop="clearRoleUser()">✕</button>
                    </span>
                    <span class="inherited-hint" ~if="!roleUser && inheritedRoleText" :title="inheritedRoleTitle">наследуется: {{inheritedRoleText}}</span>
                    <span class="inherited-hint" ~if="!roleUser && !inheritedRoleText">не назначен</span>
                    <button type="button" class="act-btn" ~if="!roleUser && canManage" @tap.stop="pickRoleUser($event)">
                        <oda-icon icon="icons:person-add" icon-size="14"></oda-icon>Назначить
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
        get bossList() {
            void this.version;
            return Array.isArray(this.node?.boss) ? this.node.boss : [];
        },
        get roleUser() {
            void this.version;
            return this.node?.user || '';
        },
        get inheritedBossText() {
            void this.version;
            const uids = this.node?.inheritedBoss?.uids;
            if (!Array.isArray(uids) || !uids.length)
                return '';
            return uids.map(u => this.userLabel(u)).filter(Boolean).join(', ');
        },
        get inheritedBossTitle() {
            const from = this.node?.inheritedBoss?.fromPath;
            return from ? `Наследуется от ${from}` : '';
        },
        get inheritedRoleText() {
            void this.version;
            const uid = this.node?.effectiveUser?.uid;
            if (!uid)
                return '';
            return this.userLabel(uid);
        },
        get inheritedRoleTitle() {
            const from = this.node?.effectiveUser?.fromPath;
            return from ? `Наследуется от ${from}` : '';
        },
        userLabel(uid) {
            return this.controller?.userLabel?.(uid) || uid || '';
        },
        pickBoss(e) {
            if (!this.canManage)
                return;
            this.controller?.pickBoss?.(this.node, e?.currentTarget);
        },
        removeBoss(uid) {
            if (!this.canManage)
                return;
            this.controller?.removeBoss?.(this.node, uid);
        },
        onRoleChipTap(e) {
            if (!this.canManage)
                return;
            this.controller?.pickRoleUser?.(this.node, e?.currentTarget);
        },
        pickRoleUser(e) {
            if (!this.canManage)
                return;
            this.controller?.pickRoleUser?.(this.node, e?.currentTarget);
        },
        clearRoleUser() {
            if (!this.canManage)
                return;
            this.controller?.clearRoleUser?.(this.node);
        },
    });
}

export default {
    label: 'Пользователи',
    description: 'Структурное дерево и назначение владельцев (BOSS) и пользователей ролей (USER)',
    icon: 'icons:supervisor-account',
    order: 20,
    consultantHint: 'Поясни структуру дерева, текущие назначения BOSS/USER и наследование на узлах.',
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
        allUsers: [],
        treeVersion: 0,
        get selfController() {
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
                const [treeRes, usersRoot] = await Promise.all([
                    this.$item.fetch('staff_tree').catch(err => {
                        this.error = String(err?.message || err);
                        return null;
                    }),
                    WORK.get_item('/USERS').catch(() => null),
                ]);
                if (usersRoot) {
                    const kids = await Promise.resolve(usersRoot.items).catch(() => []) || [];
                    this.allUsers = kids
                        .filter(u => u && u.id && u.id[0] !== '$' && u.DATA?.disabled !== true && u.DATA?.enabled !== false)
                        .map(u => ({
                            id: u.id,
                            label: u.DATA?.label || u.label || u.id,
                            email: u.DATA?.email || '',
                            icon: u.DATA?.icon || '',
                        }))
                        .sort((a, b) => a.label.localeCompare(b.label, 'ru'));
                }
                this.rootNode = treeRes?.root || null;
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
        async _openUserPicker(anchor, exclude = []) {
            const el = ODA.createComponent('staff-user-picker', {
                users: this.allUsers,
                exclude,
            });
            try {
                return await WORK.showDropdown(el, {
                    TITLE: { label: 'Выберите пользователя' },
                    placement: 'bottom',
                }, anchor);
            }
            catch (err) {
                if (err instanceof WORK.CancelError)
                    return null;
                this.error = String(err?.message || err);
                return null;
            }
        },
        async pickBoss(node, anchor) {
            const cur = Array.isArray(node?.boss) ? node.boss : [];
            const uid = await this._openUserPicker(anchor, cur);
            if (!uid)
                return;
            const next = [...new Set([...cur, uid])];
            await this._persistNodeSecurity(
                node,
                { BOSS: next },
                `Добавлен владелец (BOSS) в ${node.label || node.path}: ${this.userLabel(uid)}`
            );
        },
        async removeBoss(node, uid) {
            const cur = Array.isArray(node?.boss) ? node.boss : [];
            const next = cur.filter(id => id !== uid);
            await this._persistNodeSecurity(
                node,
                { BOSS: next },
                `Снят владелец (BOSS) в ${node.label || node.path}: ${this.userLabel(uid)}`
            );
        },
        async pickRoleUser(node, anchor) {
            const uid = await this._openUserPicker(anchor, node?.user ? [node.user] : []);
            if (!uid)
                return;
            await this._persistNodeSecurity(
                node,
                { USER: uid },
                `Назначен пользователь роли ${node.label || node.path}: ${this.userLabel(uid)}`
            );
        },
        async clearRoleUser(node) {
            await this._persistNodeSecurity(
                node,
                { USER: null },
                `Снят пользователь роли ${node.label || node.path}`
            );
        },
    },
};
