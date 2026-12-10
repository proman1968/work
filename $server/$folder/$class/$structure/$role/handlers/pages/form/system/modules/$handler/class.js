/**
 * Вкладка «Система → Модули и классы» для роли (`$role`):
 * настройка делегированных модулей и классов (`LINKS` с правами `— / R / W / C / D`),
 * доступных от родительского уровня (`$project` или вышестоящая `$role`), с монотонным сужением прав.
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

if (typeof ODA === 'function' && !customElements.get('staff-link-row')) {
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
    label: 'Модули и классы',
    description: 'Доступ к модулям и классам родительского уровня с монотонным сужением прав (LINKS)',
    icon: 'odant:module',
    order: 30,
    consultantHint: 'Поясни текущие права роли (LINKS) на модули и классы и ограничения со стороны родительского узла.',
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
                    @apply --flex;
                    min-height: 0;
                }
                .legend {
                    @apply --horizontal;
                    gap: 10px;
                    flex-wrap: wrap;
                    font-size: 11.5px;
                    color: var(--muted-color);
                    padding: 8px 14px;
                    border-bottom: 1px solid var(--subtle-border);
                    background: var(--subtle-background);
                    flex: none;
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
                .hint {
                    padding: 8px 14px;
                    font-size: 12px;
                    color: var(--muted-color);
                    border-bottom: 1px solid var(--subtle-border);
                    flex: none;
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
            <div class="empty" ~if="loading">Загрузка доступных модулей и классов…</div>

            <div class="card" ~if="!loading">
                <div class="legend">
                    <span><b>—</b> нет доступа</span>
                    <span><b>R</b> чтение</span>
                    <span><b>W</b> изменение</span>
                    <span><b>C</b> создание</span>
                    <span><b>D</b> удаление</span>
                </div>
                <div class="hint" ~if="!canManage">Настройка прав роли на модули и классы доступна только владельцам (BOSS) проекта или руководителю вышестоящей роли.</div>
                <div class="tree-wrap" ~if="parentTree.length">
                    <staff-link-row ~for="parentTree" :node="$for.item" :depth="0" :controller="selfController" :version="treeVersion"></staff-link-row>
                </div>
                <div class="empty" ~if="!parentTree.length">У родительского узла нет модулей или классов, доступных для делегирования.</div>
            </div>
        `,
        $item: {
            $def: null,
            set(n, o) {
                if (o && this._onChanged)
                    o.unlisten?.('changed', this._onChanged);
                if (n) {
                    this._onChanged ??= () => this.debounce?.('role-mod-reload', () => this.reload(), 200) ?? this.reload();
                    n.listen?.('changed', this._onChanged);
                    this.reload();
                }
            },
        },
        loading: false,
        saving: false,
        error: '',
        notice: '',
        canManage: false,
        ownLinks: [],
        effectiveLinks: [],
        parentTree: [],
        treeVersion: 0,
        get selfController() {
            return this;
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
                const info = await this.$item.fetch('role_access_info').catch(err => {
                    this.error = String(err?.message || err);
                    return null;
                });
                if (info) {
                    this.canManage = Boolean(info.canManage);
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
        async setLinkAccess(targetPath, level) {
            if (!this.canManage || !this.$item)
                return;
            const p = normPath(targetPath);
            const nextLinks = (this.ownLinks || []).filter(l => normPath(l.id) !== p);
            const inheritedFromOwn = resolveLinkInList(nextLinks, p);
            if (level === 'none') {
                if (inheritedFromOwn && inheritedFromOwn.access !== 'none')
                    nextLinks.push({ id: p, access: 'none' });
            }
            else {
                nextLinks.push({ id: p, access: level });
            }
            this.saving = true;
            this.error = '';
            this.notice = '';
            try {
                await this.$item.fetch('security_update', {
                    post: JSON.stringify({
                        security: { LINKS: nextLinks },
                        summary: `Право на ${p}: ${ACCESS_SHORT[level] || level}`,
                    }),
                });
                this.$item.reset?.();
                this.$item.increaseVersion?.();
                this.$item.fire?.('changed');
                this.notice = `Право на ${p}: ${ACCESS_SHORT[level] || level}`;
                await this.reload();
            }
            catch (err) {
                this.error = String(err?.message || err);
            }
            finally {
                this.saving = false;
            }
        },
    },
};
