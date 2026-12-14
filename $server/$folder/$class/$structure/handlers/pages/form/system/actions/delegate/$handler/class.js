/**
 * Временное делегирование прав текущего узла ($server, $project, $role)
 * другому пользователю на период (отпуск, болезнь) без утери собственных прав.
 */
const regDelegateComp = typeof WORK === 'function' ? WORK : (typeof ODA === 'function' ? ODA : null);
if (regDelegateComp && !customElements.get('work-delegate-dialog')) {
    regDelegateComp({
        is: 'work-delegate-dialog',
        imports: 'oda//icon, oda//button, ~/lib//node',
        template: /* html */`
            <style>
                :host {
                    @apply --vertical;
                    gap: 12px;
                    padding: 16px 18px;
                    min-width: 400px;
                    max-width: 520px;
                    color: var(--content-color);
                    background: var(--content-background);
                    font-size: 13px;
                    box-sizing: border-box;
                }
                .hint {
                    font-size: 12.5px;
                    color: var(--muted-color);
                    line-height: 1.45;
                }
                .current {
                    @apply --horizontal;
                    align-items: center;
                    justify-content: space-between;
                    gap: 10px;
                    padding: 10px 12px;
                    border-radius: 8px;
                    border: 1px solid color-mix(in srgb, var(--accent-color, #2563eb) 35%, var(--subtle-border));
                    background: color-mix(in srgb, var(--accent-color, #2563eb) 8%, var(--content-background));
                }
                .current-info {
                    @apply --vertical;
                    gap: 2px;
                    min-width: 0;
                }
                .current-title {
                    font-weight: 600;
                }
                .current-sub {
                    font-size: 12px;
                    color: var(--muted-color);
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
                .dates {
                    @apply --horizontal;
                    gap: 10px;
                }
                .dates > .field {
                    @apply --flex;
                }
                input[type="text"], input[type="date"] {
                    width: 100%;
                    box-sizing: border-box;
                    padding: 7px 10px;
                    border-radius: 7px;
                    border: 1px solid var(--subtle-border);
                    background: var(--content-background);
                    color: var(--content-color);
                    font: inherit;
                    font-size: 13px;
                    outline: none;
                }
                input:focus {
                    border-color: var(--accent-color, #2563eb);
                }
                .user-list {
                    max-height: 210px;
                    overflow-y: auto;
                    border: 1px solid var(--subtle-border);
                    border-radius: 8px;
                    padding: 4px;
                }
                .user-row {
                    @apply --horizontal;
                    align-items: center;
                    gap: 8px;
                    padding: 6px 8px;
                    border-radius: 6px;
                    cursor: pointer;
                }
                .user-row:hover {
                    background: var(--subtle-background);
                }
                .user-row.selected {
                    background: color-mix(in srgb, var(--accent-color, #2563eb) 12%, transparent);
                    color: var(--accent-color, #2563eb);
                    font-weight: 600;
                }
                .user-name {
                    @apply --flex;
                    overflow: hidden;
                    text-overflow: ellipsis;
                    white-space: nowrap;
                }
                .user-uid {
                    font-size: 11px;
                    color: var(--muted-color);
                    font-family: monospace;
                }
                .err {
                    padding: 8px 10px;
                    border-radius: 7px;
                    background: rgba(239, 68, 68, 0.12);
                    color: light-dark(#b91c1c, #f87171);
                    font-size: 12.5px;
                }
                .btn-danger {
                    padding: 6px 10px;
                    border-radius: 7px;
                    border: 1px solid rgba(220, 38, 38, 0.4);
                    background: transparent;
                    color: light-dark(#b91c1c, #f87171);
                    font-size: 12px;
                    cursor: pointer;
                    flex: none;
                }
                .btn-danger:hover {
                    background: rgba(220, 38, 38, 0.1);
                }
                .empty {
                    padding: 12px;
                    text-align: center;
                    color: var(--muted-color);
                    font-size: 12px;
                }
            </style>

            <div class="hint">
                Заместитель получит права этого узла (и наследование вниз) на выбранный период без потери ваших прав.
                Заместитель не может сменить ответственного этой точки и не может переделегировать права дальше.
            </div>

            <div class="current" ~if="currentDelegate">
                <div class="current-info">
                    <div class="current-title">Текущий заместитель: {{currentDelegateLabel}}</div>
                    <div class="current-sub">{{currentPeriodText}} · {{currentDelegate.active ? 'активно сейчас' : 'неактивно по датам'}}</div>
                </div>
                <button type="button" class="btn-danger" :disabled="saving" @tap="revokeDelegate">Отозвать</button>
            </div>

            <div class="err" ~if="error">{{error}}</div>

            <div class="field">
                <label>Заместитель (пользователь системы)</label>
                <input type="text" placeholder="Поиск по имени, email или uid…" ::value="query">
                <div class="user-list">
                    <div class="user-row" ~for="filteredUsers" ~class="{ selected: selectedUser === $for.item.id }" @tap="selectedUser = $for.item.id">
                        <item-node ~if="$for.item.item" compact :interactive="false" :$item="$for.item.item" :icon-size="22" :subtitle="$for.item.id" flex style="min-width:0;"></item-node>
                        <span class="user-name" ~if="!$for.item.item">{{$for.item.label}}</span>
                        <span class="user-uid" ~if="!$for.item.item">{{$for.item.id}}</span>
                        <oda-icon ~if="selectedUser === $for.item.id" icon="icons:check" icon-size="16"></oda-icon>
                    </div>
                    <div class="empty" ~if="!filteredUsers.length">Пользователи не найдены</div>
                </div>
            </div>

            <div class="dates">
                <div class="field">
                    <label>С даты (необязательно)</label>
                    <input type="date" ::value="fromDate">
                </div>
                <div class="field">
                    <label>По дату (необязательно)</label>
                    <input type="date" ::value="toDate">
                </div>
            </div>
        `,
        $item: null,
        allUsers: [],
        query: '',
        selectedUser: '',
        fromDate: '',
        toDate: '',
        currentDelegate: null,
        saving: false,
        error: '',
        get currentDelegateLabel() {
            const uid = this.currentDelegate?.user;
            if (!uid)
                return '';
            const found = (this.allUsers || []).find(u => u.id === uid);
            return found?.label || uid;
        },
        get currentPeriodText() {
            const d = this.currentDelegate;
            if (!d)
                return '';
            const parts = [];
            if (d.from)
                parts.push(`с ${d.from}`);
            if (d.to)
                parts.push(`по ${d.to}`);
            return parts.length ? parts.join(' ') : 'бессрочно до отзыва';
        },
        get filteredUsers() {
            const q = String(this.query || '').trim().toLowerCase();
            return (this.allUsers || []).filter(u => {
                if (!q)
                    return true;
                return String(u.label || '').toLowerCase().includes(q)
                    || String(u.email || '').toLowerCase().includes(q)
                    || String(u.id || '').toLowerCase().includes(q);
            });
        },
        async attached() {
            await this.load();
        },
        async load() {
            if (!this.$item)
                return;
            this.error = '';
            try {
                const [info, treeRes] = await Promise.all([
                    this.$item.fetch('role_access_info').catch(() => null),
                    this.$item.fetch('staff_tree').catch(() => null),
                ]);
                if (Array.isArray(treeRes?.allUsers)) {
                    const ids = treeRes.allUsers.map(u => u.id).filter(Boolean);
                    const resolved = typeof WORK?.usersByIds === 'function' && ids.length
                        ? await WORK.usersByIds(ids).catch(() => [])
                        : [];
                    const byId = new Map((Array.isArray(resolved) ? resolved : []).filter(u => u?.id).map(u => [u.id, u]));
                    this.allUsers = treeRes.allUsers.map(u => ({ ...u, item: byId.get(u.id) || null }));
                }
                this.currentDelegate = info?.delegate || null;
                if (this.currentDelegate) {
                    this.selectedUser = this.currentDelegate.user || '';
                    this.fromDate = this.currentDelegate.from || '';
                    this.toDate = this.currentDelegate.to || '';
                }
            }
            catch (err) {
                this.error = String(err?.message || err);
            }
        },
        async save() {
            if (!this.$item)
                return false;
            if (!this.selectedUser) {
                this.error = 'Выберите заместителя';
                return false;
            }
            if (this.fromDate && this.toDate && this.fromDate > this.toDate) {
                this.error = 'Дата начала не может быть позже даты окончания';
                return false;
            }
            this.saving = true;
            this.error = '';
            try {
                const res = await this.$item.fetch('delegate_update', {
                    post: JSON.stringify({
                        user: this.selectedUser,
                        from: this.fromDate,
                        to: this.toDate,
                    }),
                });
                this.currentDelegate = res?.delegate || null;
                this.$item.reset?.();
                this.$item.increaseVersion?.();
                this.$item.fire?.('changed');
                return true;
            }
            catch (err) {
                this.error = String(err?.message || err);
                return false;
            }
            finally {
                this.saving = false;
            }
        },
        async revokeDelegate() {
            if (!this.$item || this.saving)
                return;
            this.saving = true;
            this.error = '';
            try {
                await this.$item.fetch('delegate_update', {
                    post: JSON.stringify({ clear: true }),
                });
                this.currentDelegate = null;
                this.selectedUser = '';
                this.fromDate = '';
                this.toDate = '';
                this.$item.reset?.();
                this.$item.increaseVersion?.();
                this.$item.fire?.('changed');
            }
            catch (err) {
                this.error = String(err?.message || err);
            }
            finally {
                this.saving = false;
            }
        },
    });
}

export default {
    icon: 'icons:swap-horiz',
    label: 'Делегировать права…',
    description: 'Назначить или отозвать временного заместителя для прав этого узла (отпуск, болезнь)',
    category: 'Доступ',
    roles: ['BOSS', 'USER'],
    order: 20,
    async allowUse($context, params) {
        if (!$context || $context.DATA?.isUser || $context.DATA?.usersContainer)
            return false;
        if (typeof $context.canManageDelegate === 'function')
            return $context.canManageDelegate(params).catch(() => false);
        return true;
    },
    async execute() {
        const target = await (this.$context || this.$item?.$context || this.$item);
        if (!target)
            return;
        const el = ODA.createComponent('work-delegate-dialog', { $item: target });
        try {
            const ok = await WORK.showDialog(el, {
                allowClose: true,
                TITLE: { label: `Делегирование прав: ${target.DATA?.label || target.label || target.id || 'WORK'}`, icon: 'icons:swap-horiz' },
                OK: {
                    label: 'Сохранить',
                    icon: 'icons:check',
                    tap: async (dlg) => {
                        const saved = await el.save();
                        if (saved)
                            dlg?.close?.('ok');
                    },
                },
                CANCEL: { label: 'Закрыть', icon: 'icons:close' },
            });
            return ok;
        }
        catch (err) {
            if (!(err instanceof WORK.CancelError))
                console.warn('[delegate]', err);
        }
    },
};
