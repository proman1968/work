/**
 * Единый диалог временных замещений структуры (Система → Структура → кнопка рядом с USER).
 * Показывает действующие, запланированные и исторические записи журнала `#system/delegations.json`,
 * позволяет добавить замещение или отозвать конкретную запись.
 */

function localDateOnly() {
    const d = new Date();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${d.getFullYear()}-${m}-${day}`;
}

if (typeof ODA === 'function' && !customElements.get('work-delegation-dialog')) {
    ODA({
        is: 'work-delegation-dialog',
        imports: 'oda//icon, ~/lib//node',
        template: /* html */`
            <style>
                :host {
                    @apply --vertical;
                    gap: 12px;
                    padding: 16px 18px;
                    width: min(560px, 94vw);
                    max-height: min(720px, 86vh);
                    overflow-y: auto;
                    box-sizing: border-box;
                    color: var(--content-color);
                    background: var(--content-background);
                    font-size: 13px;
                }
                .hint {
                    font-size: 12.5px;
                    color: var(--muted-color);
                    line-height: 1.45;
                }
                .section-title {
                    font-size: 12px;
                    font-weight: 700;
                    text-transform: uppercase;
                    letter-spacing: .03em;
                    color: var(--muted-color);
                }
                .err, .ok {
                    padding: 8px 10px;
                    border-radius: 7px;
                    font-size: 12.5px;
                }
                .err {
                    background: rgba(239, 68, 68, 0.12);
                    color: light-dark(#b91c1c, #f87171);
                }
                .ok {
                    background: rgba(16, 185, 129, 0.12);
                    color: light-dark(#047857, #6ee7b7);
                }
                .record {
                    @apply --horizontal;
                    align-items: center;
                    gap: 10px;
                    padding: 8px 10px;
                    border-radius: 8px;
                    border: 1px solid var(--subtle-border);
                    background: var(--content-background);
                }
                .record + .record { margin-top: 6px; }
                .record.history { border-style: dashed; }
                .rec-main {
                    @apply --vertical;
                    gap: 2px;
                    min-width: 0;
                    flex: 1;
                }
                .rec-title {
                    @apply --horizontal;
                    align-items: center;
                    gap: 8px;
                    min-width: 0;
                    font-weight: 600;
                }
                .rec-sub {
                    font-size: 12px;
                    color: var(--muted-color);
                }
                .status {
                    flex: none;
                    padding: 1px 7px;
                    border-radius: 999px;
                    font-size: 10.5px;
                    font-weight: 700;
                    background: var(--subtle-background);
                    color: var(--muted-color);
                }
                .status.active {
                    background: light-dark(#ecfdf5, rgba(16, 185, 129, .2));
                    color: light-dark(#047857, #6ee7b7);
                }
                .status.scheduled {
                    background: light-dark(#eff6ff, rgba(59, 130, 246, .2));
                    color: light-dark(#1d4ed8, #93c5fd);
                }
                .btn-danger {
                    flex: none;
                    padding: 5px 9px;
                    border-radius: 7px;
                    border: 1px solid rgba(220, 38, 38, 0.4);
                    background: transparent;
                    color: light-dark(#b91c1c, #f87171);
                    font-size: 12px;
                    cursor: pointer;
                }
                .btn-danger:hover:not(:disabled) { background: rgba(220, 38, 38, 0.1); }
                .btn-danger:disabled { opacity: .55; cursor: default; }
                .empty {
                    padding: 10px;
                    text-align: center;
                    color: var(--muted-color);
                    font-size: 12px;
                    border: 1px dashed var(--subtle-border);
                    border-radius: 8px;
                }
                details > summary {
                    cursor: pointer;
                    font-size: 12.5px;
                    font-weight: 600;
                    color: var(--muted-color);
                    user-select: none;
                }
                details > summary::marker { color: var(--muted-color); }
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
                .dates > .field { @apply --flex; }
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
                input:focus { border-color: var(--accent-color, #2563eb); }
                .user-list {
                    max-height: 180px;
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
                .user-row:hover { background: var(--subtle-background); }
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
                .add-row {
                    @apply --horizontal;
                    justify-content: flex-end;
                }
                .primary {
                    padding: 7px 14px;
                    border-radius: 8px;
                    border: 1px solid var(--accent-color, #2563eb);
                    background: var(--accent-color, #2563eb);
                    color: #fff;
                    font: inherit;
                    font-size: 13px;
                    font-weight: 600;
                    cursor: pointer;
                }
                .primary:hover:not(:disabled) { filter: brightness(1.05); }
                .primary:disabled { opacity: .55; cursor: default; }
                .add-block {
                    @apply --vertical;
                    gap: 12px;
                }
            </style>

            <div class="hint">
                Заместитель получает права этого узла и наследование вниз на выбранный период, не отнимая прав ответственного.
                Заместитель не может менять USER этой точки и переделегировать права дальше.
            </div>

            <div class="err" ~if="error">{{error}}</div>
            <div class="ok" ~if="notice">{{notice}}</div>

            <div class="section-title">Действующие и запланированные</div>
            <div class="record" ~for="currentRecords">
                <div class="rec-main">
                    <div class="rec-title">
                        <item-node ~if="userItem($for.item.user)" compact :interactive="false" :$item="userItem($for.item.user)" :icon-size="20" :subtitle="periodText($for.item)" flex style="min-width:0;"></item-node>
                        <span ~if="!userItem($for.item.user)">{{userLabel($for.item.user)}}</span>
                        <span class="status" ~class="{ active: $for.item.status === 'active', scheduled: $for.item.status === 'scheduled' }">{{statusText($for.item)}}</span>
                    </div>
                    <div class="rec-sub" ~if="userItem($for.item.user)">{{periodText($for.item)}}</div>
                </div>
                <button type="button" class="btn-danger" ~if="canManage" :disabled="saving" @tap="revoke($for.item)">Отозвать</button>
            </div>
            <div class="empty" ~if="!currentRecords.length">Действующих и запланированных замещений нет.</div>

            <details ~if="historyRecords.length">
                <summary>История ({{historyRecords.length}})</summary>
                <div style="margin-top:8px;">
                    <div class="record history" ~for="historyRecords">
                        <div class="rec-main">
                            <div class="rec-title">
                                <span>{{userLabel($for.item.user)}}</span>
                                <span class="status">{{statusText($for.item)}}</span>
                            </div>
                            <div class="rec-sub">{{periodText($for.item)}}</div>
                        </div>
                    </div>
                </div>
            </details>

            <div class="add-block" ~if="canManage">
                <div class="section-title" style="margin-top:4px;">Новое замещение</div>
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
                        <div class="empty" style="border:0;" ~if="!filteredUsers.length">Пользователи не найдены</div>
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
                <div class="add-row">
                    <button type="button" class="primary" :disabled="saving || !selectedUser" @tap="add()">Добавить замещение</button>
                </div>
            </div>
        `,
        $item: null,
        allUsers: [],
        records: [],
        query: '',
        selectedUser: '',
        fromDate: '',
        toDate: '',
        canManage: false,
        saving: false,
        error: '',
        notice: '',
        get currentRecords() {
            return (this.records || []).filter(r => r.status === 'active' || r.status === 'scheduled');
        },
        get historyRecords() {
            return (this.records || []).filter(r => r.status === 'revoked' || r.status === 'expired');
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
        userLabel(uid) {
            const id = String(uid || '').trim();
            if (!id)
                return '';
            const found = (this.allUsers || []).find(u => u.id === id);
            return found?.label || id;
        },
        userItem(uid) {
            const id = String(uid || '').trim();
            if (!id)
                return null;
            return (this.allUsers || []).find(u => u.id === id)?.item || null;
        },
        periodText(rec) {
            if (!rec)
                return '';
            const parts = [];
            if (rec.from)
                parts.push(`с ${rec.from}`);
            if (rec.to)
                parts.push(`по ${rec.to}`);
            return parts.length ? parts.join(' ') : 'бессрочно до отзыва';
        },
        statusText(rec) {
            const status = rec?.status || '';
            if (status === 'active')
                return 'активно';
            if (status === 'scheduled')
                return 'запланировано';
            if (status === 'expired')
                return 'завершено';
            if (status === 'revoked')
                return 'отозвано';
            return status;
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
                this.canManage = Boolean(info?.canManageDelegate);
                this.records = Array.isArray(info?.delegations) ? info.delegations : [];
                if (Array.isArray(treeRes?.allUsers)) {
                    const ids = treeRes.allUsers.map(u => u.id).filter(Boolean);
                    const resolved = typeof WORK?.usersByIds === 'function' && ids.length
                        ? await WORK.usersByIds(ids).catch(() => [])
                        : [];
                    const byId = new Map((Array.isArray(resolved) ? resolved : []).filter(u => u?.id).map(u => [u.id, u]));
                    this.allUsers = treeRes.allUsers.map(u => ({ ...u, item: byId.get(u.id) || null }));
                }
            }
            catch (err) {
                this.error = String(err?.message || err);
            }
        },
        _notifyOwner() {
            try {
                this.$item?.reset?.();
                this.$item?.increaseVersion?.();
                this.$item?.fire?.('changed');
            }
            catch { /* ignore */ }
        },
        _toast(text, kind = 'success') {
            try {
                (globalThis.WORK?.toast || globalThis.ODA?.toast)?.(text, { kind });
            }
            catch { /* ignore */ }
        },
        async add() {
            if (!this.$item || this.saving)
                return;
            const user = String(this.selectedUser || '').trim();
            if (!user) {
                this.error = 'Выберите заместителя';
                return;
            }
            if (this.fromDate && this.toDate && this.fromDate > this.toDate) {
                this.error = 'Дата начала не может быть позже даты окончания';
                return;
            }
            if (this.toDate && localDateOnly() > this.toDate) {
                this.error = 'Дата окончания не может быть в прошлом';
                return;
            }
            this.saving = true;
            this.error = '';
            this.notice = '';
            try {
                await this.$item.fetch('delegate_update', {
                    post: JSON.stringify({ user, from: this.fromDate, to: this.toDate }),
                });
                this.selectedUser = '';
                this.fromDate = '';
                this.toDate = '';
                this.notice = 'Замещение добавлено.';
                this._toast('Замещение добавлено.');
                await this.load();
                this._notifyOwner();
            }
            catch (err) {
                this.error = String(err?.message || err);
                this._toast(this.error, 'error');
            }
            finally {
                this.saving = false;
            }
        },
        async revoke(rec) {
            if (!this.$item || this.saving || !rec?.id)
                return;
            const who = this.userLabel(rec.user);
            try {
                await WORK.showConfirm(`Отозвать замещение для «${who}» (${this.periodText(rec)})?`, {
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
            this.saving = true;
            this.error = '';
            this.notice = '';
            try {
                await this.$item.fetch('delegate_update', {
                    post: JSON.stringify({ revoke: rec.id }),
                });
                this.notice = 'Замещение отозвано.';
                this._toast('Замещение отозвано.');
                await this.load();
                this._notifyOwner();
            }
            catch (err) {
                this.error = String(err?.message || err);
                this._toast(this.error, 'error');
            }
            finally {
                this.saving = false;
            }
        },
    });
}

/** Открыть диалог замещений для узла структуры. */
export async function openDelegationDialog(item) {
    if (!item)
        return null;
    const el = ODA.createComponent('work-delegation-dialog', { $item: item });
    try {
        await WORK.showDialog(el, {
            allowClose: true,
            TITLE: {
                label: `Замещение: ${item.DATA?.label || item.label || item.id || 'WORK'}`,
                icon: 'icons:swap-horiz',
            },
            CANCEL: { label: 'Закрыть', icon: 'icons:close' },
        });
    }
    catch (err) {
        if (!(err instanceof WORK.CancelError))
            throw err;
    }
    return true;
}
