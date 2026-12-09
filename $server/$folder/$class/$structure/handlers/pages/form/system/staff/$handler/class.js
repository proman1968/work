/**
 * Вкладка «Система → Пользователи» (`form/system/staff`):
 *  - на `$server` и `$project`: назначение владельцев (`BOSS`, 1 или несколько);
 *  - на `$role`: назначение единственного пользователя (`USER`, 0 или 1, вакантная роль
 *    автоматически наследуется сверху) и сужаемая сверху вниз матрица делегированных
 *    модулей и классов (`LINKS` с правами `— / R / W / C / D`).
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

if (!customElements.get('staff-user-picker')) {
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
                return String(u.label || '').toLowerCase().includes(q) || String(u.id || '').toLowerCase().includes(q);
            });
        },
        pick(id) {
            this.fire('ok', id);
        },
    });
}

if (!customElements.get('staff-link-row')) {
    ODA({
        is: 'staff-link-row',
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
                    gap: 6px;
                    padding: 5px 10px;
                    border-bottom: 1px solid color-mix(in srgb, var(--subtle-border) 55%, transparent);
                    min-height: 32px;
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
                    opacity: 0.7;
                    flex: none;
                }
                .exp.empty {
                    cursor: default;
                    opacity: 0;
                    pointer-events: none;
                }
                .lbl {
                    @apply --flex;
                    min-width: 0;
                    overflow: hidden;
                    text-overflow: ellipsis;
                    white-space: nowrap;
                    font-size: 13px;
                }
                .lbl.explicit {
                    font-weight: 600;
                }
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
                    transition: background .12s, color .12s;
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
                .rwcd button:disabled {
                    opacity: 0.28;
                    cursor: not-allowed;
                }
            </style>
            <div class="line" :style="indentStyle">
                <span class="exp" ~class="{ empty: !hasChildren }" @tap.stop="expanded = !expanded">
                    <oda-icon ~if="hasChildren" :icon="expanded ? 'icons:chevron-right:90' : 'icons:chevron-right'" icon-size="16"></oda-icon>
                </span>
                <oda-icon :icon="node?.icon || 'files:file'" :fill="node?.color || ''" icon-size="18"></oda-icon>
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
                <staff-link-row ~for="node.children" :node="$for.item" :depth="depth + 1" :controller :version></staff-link-row>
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
        get hasChildren() {
            return Array.isArray(this.node?.children) && this.node.children.length > 0;
        },
        get indentStyle() {
            return `padding-left: ${10 + (Number(this.depth) || 0) * 18}px;`;
        },
        get labelStyle() {
            return this.node?.color ? `color: ${this.node.color};` : '';
        },
        get levels() {
            return ACCESS_ORDER;
        },
        get state() {
            void this.version;
            return this.controller?.linkStateOf?.(this.node) || {
                ownAccess: null,
                effectiveAccess: 'none',
                parentMax: 'delete',
                cappedByParent: false,
                isExplicit: false,
            };
        },
        get isExplicit() {
            return this.state.isExplicit;
        },
        get cappedByParent() {
            return this.state.cappedByParent;
        },
        get cappedText() {
            if (!this.cappedByParent)
                return '';
            return `огр. родителем: ${ACCESS_SHORT[this.state.effectiveAccess] || '—'}`;
        },
        get cappedHint() {
            if (!this.cappedByParent)
                return '';
            const ownS = ACCESS_SHORT[this.state.ownAccess] || this.state.ownAccess;
            const effS = ACCESS_SHORT[this.state.effectiveAccess] || '—';
            return `Локально задано «${ownS}», но родительская роль ограничивает доступ до «${effS}». Локальная настройка сохранена.`;
        },
        shortLabel(lvl) {
            return ACCESS_SHORT[lvl] || lvl;
        },
        btnTitle(lvl) {
            if (this.isOverParentMax(lvl))
                return `${ACCESS_TITLE[lvl]} (недоступно: родитель ограничивает до ${ACCESS_SHORT[this.state.parentMax] || '—'})`;
            return ACCESS_TITLE[lvl] || lvl;
        },
        isOverParentMax(lvl) {
            if (lvl === 'none')
                return false;
            return (ACCESS_RANK[lvl] || 0) > (ACCESS_RANK[this.state.parentMax] || 0);
        },
        isBtnDisabled(lvl) {
            if (!this.controller?.canManage)
                return true;
            return this.isOverParentMax(lvl);
        },
        btnClass(lvl) {
            const st = this.state;
            const active = st.isExplicit && st.effectiveAccess === lvl;
            const inherited = !st.isExplicit && st.effectiveAccess === lvl && lvl !== 'none';
            const cls = [];
            if (active)
                cls.push('active', 'lvl-' + lvl);
            else if (inherited)
                cls.push('inherited');
            return cls.join(' ');
        },
        selectLevel(lvl) {
            if (this.isBtnDisabled(lvl))
                return;
            this.controller?.setLinkAccess?.(this.node.path, lvl);
        },
    });
}

export default {
    label: 'Пользователи',
    description: 'Владельцы (BOSS) проектов и назначение пользователя (USER) с делегируемой матрицей прав (LINKS) ролей',
    icon: 'icons:supervisor-account',
    order: 20,
    consultantHint: 'Поясни текущие назначения BOSS (для проекта/сервера) или назначенного USER и делегированные LINKS (для роли).',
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
                }
                .card-head {
                    @apply --horizontal;
                    align-items: center;
                    gap: 8px;
                    padding: 10px 14px;
                    background: var(--subtle-background);
                    border-bottom: 1px solid var(--subtle-border);
                    flex-wrap: wrap;
                }
                .card-title {
                    font-weight: 700;
                    font-size: 13.5px;
                }
                .card-sub {
                    font-size: 12px;
                    color: var(--muted-color);
                }
                .spacer {
                    @apply --flex;
                }
                .card-body {
                    @apply --vertical;
                    padding: 12px 14px;
                    gap: 10px;
                }
                .pills {
                    @apply --horizontal;
                    flex-wrap: wrap;
                    gap: 8px;
                    align-items: center;
                }
                .pill {
                    @apply --horizontal;
                    align-items: center;
                    gap: 6px;
                    padding: 4px 10px 4px 8px;
                    border-radius: 16px;
                    border: 1px solid color-mix(in srgb, var(--accent-color, #2563eb) 32%, var(--subtle-border));
                    background: color-mix(in srgb, var(--accent-color, #2563eb) 10%, var(--content-background));
                    font-size: 12.5px;
                }
                .pill.vacant {
                    border-style: dashed;
                    border-color: var(--subtle-border);
                    background: var(--subtle-background);
                    color: var(--muted-color);
                }
                .pill-x {
                    border: none;
                    background: transparent;
                    color: var(--muted-color);
                    cursor: pointer;
                    padding: 0 2px;
                    font-size: 13px;
                    line-height: 1;
                }
                .pill-x:hover {
                    color: #dc2626;
                }
                .btn {
                    @apply --horizontal;
                    align-items: center;
                    gap: 5px;
                    padding: 5px 10px;
                    border-radius: 7px;
                    border: 1px solid var(--subtle-border);
                    background: var(--content-background);
                    color: var(--content-color);
                    font-size: 12.5px;
                    cursor: pointer;
                }
                .btn:hover:not(:disabled) {
                    border-color: var(--accent-color, #2563eb);
                    color: var(--accent-color, #2563eb);
                }
                .btn:disabled {
                    opacity: 0.45;
                    cursor: not-allowed;
                }
                .notice {
                    padding: 8px 12px;
                    border-radius: 8px;
                    font-size: 12.5px;
                    background: rgba(16, 185, 129, 0.12);
                    color: light-dark(#047857, #34d399);
                }
                .notice.err {
                    background: rgba(239, 68, 68, 0.12);
                    color: light-dark(#b91c1c, #f87171);
                }
                .hint {
                    font-size: 12px;
                    color: var(--muted-color);
                    line-height: 1.45;
                }
                .tree-wrap {
                    @apply --vertical;
                    max-height: 520px;
                    overflow-y: auto;
                }
                .legend {
                    @apply --horizontal;
                    gap: 10px;
                    flex-wrap: wrap;
                    font-size: 11.5px;
                    color: var(--muted-color);
                    padding: 6px 14px;
                    border-bottom: 1px solid var(--subtle-border);
                    background: color-mix(in srgb, var(--subtle-background) 45%, var(--content-background));
                }
                .empty {
                    padding: 16px;
                    text-align: center;
                    color: var(--muted-color);
                    font-size: 12.5px;
                }
            </style>

            <div class="notice err" ~if="error">{{error}}</div>
            <div class="notice" ~if="notice && !error">{{notice}}</div>
            <div class="empty" ~if="loading">Загрузка настроек доступа…</div>

            <!-- Режим $project / $server: только владельцы BOSS -->
            <div class="card" ~if="!loading && !isRole">
                <div class="card-head">
                    <oda-icon icon="fontawesome:s-user-tie" icon-size="18"></oda-icon>
                    <span class="card-title">Владельцы (BOSS)</span>
                    <span class="card-sub">Полный доступ к узлу, БД, модулям, секретам и дереву ролей ниже</span>
                    <span class="spacer"></span>
                    <button type="button" class="btn" ~if="canManage" @tap="pickBoss($event)">
                        <oda-icon icon="icons:add" icon-size="16"></oda-icon>Добавить BOSS
                    </button>
                    <button type="button" class="btn" ~if="canManage" @tap="openInviteDialog()">
                        <oda-icon icon="icons:person-add" icon-size="16"></oda-icon>Пригласить
                    </button>
                </div>
                <div class="card-body">
                    <div class="pills">
                        <span class="pill" ~for="bossList">
                            <oda-icon icon="icons:person" icon-size="16"></oda-icon>
                            <span>{{userLabel($for.item)}}</span>
                            <button type="button" class="pill-x" ~if="canManage" title="Снять BOSS" @tap="removeBoss($for.item)">✕</button>
                        </span>
                        <span class="pill vacant" ~if="!bossList.length">Не заданы локально — наследуются сверху</span>
                    </div>
                    <div class="hint">Прикладные роли с ограниченным доступом к модулям, классам и задачам создаются как дочерние узлы роли в дереве проекта.</div>
                </div>
            </div>

            <!-- Режим $role: 1 пользователь (USER) + сужаемая матрица LINKS -->
            <div class="card" ~if="!loading && isRole">
                <div class="card-head">
                    <oda-icon icon="icons:person" icon-size="18"></oda-icon>
                    <span class="card-title">Назначенный пользователь роли (USER)</span>
                    <span class="card-sub">На одну роль назначается 0 или 1 пользователь</span>
                    <span class="spacer"></span>
                    <button type="button" class="btn" ~if="canManage" @tap="pickRoleUser($event)">
                        <oda-icon icon="icons:edit" icon-size="15"></oda-icon>{{roleUser ? 'Сменить' : 'Назначить'}}
                    </button>
                    <button type="button" class="btn" ~if="canManage" @tap="openInviteDialog()">
                        <oda-icon icon="icons:person-add" icon-size="15"></oda-icon>Пригласить
                    </button>
                </div>
                <div class="card-body">
                    <div class="pills">
                        <span class="pill" ~if="roleUser">
                            <oda-icon icon="icons:person" icon-size="16"></oda-icon>
                            <span>{{userLabel(roleUser)}}</span>
                            <button type="button" class="pill-x" ~if="canManage" title="Освободить роль (сделать вакантной)" @tap="clearRoleUser()">✕</button>
                        </span>
                        <span class="pill vacant" ~if="!roleUser">
                            Вакантна{{effectiveUserLabel ? ' — наследуется: ' + effectiveUserLabel : ''}}
                        </span>
                    </div>
                    <div class="hint" ~if="!canManage">Назначение пользователя и изменение делегированных прав этой роли доступны только BOSS проекта или руководителю вышестоящей роли. Вы можете создавать и настраивать дочерние роли под собой.</div>
                </div>
            </div>

            <div class="card" ~if="!loading && isRole">
                <div class="card-head">
                    <oda-icon icon="icons:lock-open" icon-size="18"></oda-icon>
                    <span class="card-title">Делегированные модули и классы (LINKS)</span>
                    <span class="card-sub">Выбор только из списка, доступного родителю, с монотонным сужением прав</span>
                </div>
                <div class="legend">
                    <span><b>—</b> нет доступа</span>
                    <span><b>R</b> чтение</span>
                    <span><b>W</b> изменение</span>
                    <span><b>C</b> создание</span>
                    <span><b>D</b> удаление</span>
                </div>
                <div class="tree-wrap" ~if="parentTree.length">
                    <staff-link-row ~for="parentTree" :node="$for.item" :depth="0" :controller="selfController" :version="treeVersion"></staff-link-row>
                </div>
                <div class="empty" ~if="!parentTree.length">У родительского узла нет модулей или классов, доступных для делегирования.</div>
            </div>
        `,
        $item: {
            $def: null,
            set(n) {
                if (n)
                    this.reload();
            },
        },
        loading: false,
        saving: false,
        error: '',
        notice: '',
        isRole: false,
        canManage: false,
        bossList: [],
        roleUser: null,
        effectiveUser: null,
        ownLinks: [],
        effectiveLinks: [],
        parentTree: [],
        allUsers: [],
        treeVersion: 0,
        get selfController() {
            return this;
        },
        get effectiveUserLabel() {
            const uid = this.effectiveUser?.uid;
            if (!uid)
                return '';
            const from = this.effectiveUser?.fromPath ? ` (${this.effectiveUser.fromPath})` : '';
            return this.userLabel(uid) + from;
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
        async reload() {
            if (!this.$item)
                return;
            this.loading = true;
            this.error = '';
            try {
                const [info, usersRoot] = await Promise.all([
                    this.$item.fetch('role_access_info').catch(err => {
                        this.error = String(err?.message || err);
                        return null;
                    }),
                    WORK.get_item('/USERS').catch(() => null),
                ]);
                if (usersRoot) {
                    const kids = await Promise.resolve(usersRoot.items).catch(() => []) || [];
                    this.allUsers = kids
                        .filter(u => u && u.id && u.id[0] !== '$' && u.DATA?.disabled !== true && u.DATA?.enabled !== false)
                        .map(u => ({ id: u.id, label: u.DATA?.label || u.label || u.id, icon: u.DATA?.icon || '' }))
                        .sort((a, b) => a.label.localeCompare(b.label, 'ru'));
                }
                if (info) {
                    this.isRole = Boolean(info.isRole);
                    this.canManage = Boolean(info.canManage);
                    this.bossList = Array.isArray(info.boss) ? [...info.boss] : [];
                    this.roleUser = info.user || null;
                    this.effectiveUser = info.effectiveUser || null;
                    this.ownLinks = Array.isArray(info.ownLinks) ? [...info.ownLinks] : [];
                    this.effectiveLinks = Array.isArray(info.effectiveLinks) ? [...info.effectiveLinks] : [];
                    this.parentTree = Array.isArray(info.parentTree) ? info.parentTree : [];
                    this.treeVersion++;
                }
            }
            catch (err) {
                this.error = String(err?.message || err);
            }
            finally {
                this.loading = false;
            }
        },
        linkStateOf(node) {
            const p = normPath(node?.path || '');
            const parentMax = node?.access || 'delete';
            const exactOwn = (this.ownLinks || []).find(l => normPath(l.id) === p) || null;
            const resolvedOwn = resolveLinkInList(this.ownLinks, p);
            const effExact = (this.effectiveLinks || []).find(l => normPath(l.id) === p) || null;
            const ownAccess = exactOwn ? exactOwn.access : (resolvedOwn ? resolvedOwn.access : 'none');
            const rankOwn = ACCESS_RANK[ownAccess] || 0;
            const rankParent = ACCESS_RANK[parentMax] || 0;
            const effectiveRank = ownAccess === 'none' ? 0 : Math.min(rankOwn, rankParent);
            const effectiveAccess = ACCESS_ORDER[effectiveRank] || 'none';
            const cappedByParent = Boolean(
                effExact?.cappedByParent
                || (ownAccess !== 'none' && effectiveRank < rankOwn)
            );
            return {
                ownAccess,
                effectiveAccess,
                parentMax,
                cappedByParent,
                isExplicit: Boolean(exactOwn),
            };
        },
        async _persistSecurity(security, summary) {
            if (!this.$item || !this.canManage)
                return;
            this.saving = true;
            this.error = '';
            this.notice = '';
            try {
                await this.$item.fetch('security_update', {
                    post: JSON.stringify({ security, summary }),
                });
                this.$item.reset?.();
                this.$item.increaseVersion?.();
                this.$item.fire?.('changed');
                this.notice = summary || 'Сохранено';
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
        async pickBoss(e) {
            const uid = await this._openUserPicker(e?.currentTarget, this.bossList);
            if (!uid)
                return;
            const next = [...new Set([...this.bossList, uid])];
            await this._persistSecurity({ BOSS: next }, `Добавлен владелец (BOSS): ${this.userLabel(uid)}`);
        },
        async removeBoss(uid) {
            const next = this.bossList.filter(id => id !== uid);
            await this._persistSecurity({ BOSS: next }, `Снят владелец (BOSS): ${this.userLabel(uid)}`);
        },
        async pickRoleUser(e) {
            const uid = await this._openUserPicker(e?.currentTarget, this.roleUser ? [this.roleUser] : []);
            if (!uid)
                return;
            await this._persistSecurity(
                { USER: uid, LINKS: this.ownLinks },
                `Назначен пользователь роли: ${this.userLabel(uid)}`
            );
        },
        async clearRoleUser() {
            await this._persistSecurity(
                { USER: null, LINKS: this.ownLinks },
                'Пользователь снят — роль стала вакантной'
            );
        },
        async setLinkAccess(targetPath, level) {
            if (!this.canManage || !this.isRole)
                return;
            const p = normPath(targetPath);
            const nextLinks = (this.ownLinks || []).filter(l => normPath(l.id) !== p);
            // Проверяем, наследуется ли доступ к p от родительской ссылки внутри ownLinks:
            // если родительская ссылка уже даёт доступ, а выбрано 'none' — пишем явный запрет { id: p, access: 'none' }!
            const inheritedFromOwn = resolveLinkInList(nextLinks, p);
            if (level === 'none') {
                if (inheritedFromOwn && inheritedFromOwn.access !== 'none')
                    nextLinks.push({ id: p, access: 'none' });
            }
            else {
                nextLinks.push({ id: p, access: level });
            }
            await this._persistSecurity(
                { ...(this.roleUser ? { USER: this.roleUser } : {}), LINKS: nextLinks },
                `Право на ${p}: ${ACCESS_SHORT[level] || level}`
            );
        },
        async openInviteDialog() {
            if (!this.$item || !this.canManage)
                return;
            await import('/$server/$folder/lib/invite/invite.js');
            const el = ODA.createComponent('work-invite-dialog', { $item: this.$item });
            const onAssigned = () => this.reload();
            el.addEventListener('assigned', onAssigned);
            try {
                await WORK.showDialog(el, {
                    allowClose: true,
                    TITLE: { label: 'Пригласить пользователя', icon: 'icons:person-add' },
                    CANCEL: { label: 'Закрыть', icon: 'icons:close' },
                });
            }
            catch (err) {
                if (!(err instanceof WORK.CancelError))
                    console.warn('[staff.invite]', err);
            }
            finally {
                el.removeEventListener('assigned', onAssigned);
            }
        },
    },
};
