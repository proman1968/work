/**
 * Единый диалог временных замещений структуры (Система → Структура → кнопка «Делегировать» рядом с USER).
 * Назначает заместителя на период (День/Неделя/Месяц/Квартал/Год/Точно/Бессрочно) или отзывает запись.
 * Просроченные и отозванные записи журнала `#system/delegations.json` в интерфейсе не показываются.
 */

function localDateOnly() {
    const d = new Date();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${d.getFullYear()}-${m}-${day}`;
}

function parseDateOnly(value) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || '').trim());
    if (!m)
        return null;
    const y = Number(m[1]);
    const mo = Number(m[2]) - 1;
    const d = Number(m[3]);
    const date = new Date(y, mo, d);
    if (date.getFullYear() !== y || date.getMonth() !== mo || date.getDate() !== d)
        return null;
    return date;
}

function dateOnlyOf(date) {
    if (!(date instanceof Date) || Number.isNaN(date.getTime()))
        return '';
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
}

function addDaysOnly(value, days) {
    const date = parseDateOnly(value);
    if (!date)
        return '';
    date.setDate(date.getDate() + Number(days || 0));
    return dateOnlyOf(date);
}

/** Конец периода «N месяцев» от даты включительно: +N месяцев (с ограничением дня месяца) − 1 день. */
function addMonthsMinusDay(value, months) {
    const date = parseDateOnly(value);
    if (!date)
        return '';
    const y = date.getFullYear();
    const totalMonths = date.getMonth() + Number(months || 0);
    const targetY = y + Math.floor(totalMonths / 12);
    const targetM = ((totalMonths % 12) + 12) % 12;
    const lastDay = new Date(targetY, targetM + 1, 0).getDate();
    const day = Math.min(date.getDate(), lastDay);
    const end = new Date(targetY, targetM, day);
    end.setDate(end.getDate() - 1);
    return dateOnlyOf(end);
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
                .err {
                    padding: 8px 10px;
                    border-radius: 7px;
                    font-size: 12.5px;
                    background: rgba(239, 68, 68, 0.12);
                    color: light-dark(#b91c1c, #f87171);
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
                    flex-wrap: wrap;
                }
                .dates > .field { @apply --flex; min-width: 150px; }
                input[type="date"], select {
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
                input:focus, select:focus { border-color: var(--accent-color, #2563eb); }
                .user-list {
                    max-height: 220px;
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
                .empty {
                    padding: 10px;
                    text-align: center;
                    color: var(--muted-color);
                    font-size: 12px;
                    border: 1px dashed var(--subtle-border);
                    border-radius: 8px;
                }
                .user-list .empty { border: 0; }
            </style>

            <div class="err" ~if="error">{{error}}</div>

            <div class="field">
                <label>Заместитель</label>
                <div class="user-list">
                    <div class="user-row" ~for="eligibleUsers" ~class="{ selected: selectedUser === $for.item.id }" @tap="selectUser($for.item.id)">
                        <item-node ~if="$for.item.item" compact :interactive="false" :$item="$for.item.item" :icon-size="22" :subtitle="$for.item.id" flex style="min-width:0;"></item-node>
                        <span class="user-name" ~if="!$for.item.item">{{$for.item.label}}</span>
                        <span class="user-uid" ~if="!$for.item.item">{{$for.item.id}}</span>
                        <oda-icon ~if="selectedUser === $for.item.id" icon="icons:check" icon-size="16"></oda-icon>
                    </div>
                    <div class="empty" ~if="loading">Загрузка…</div>
                    <div class="empty" ~if="!loading && !eligibleUsers.length">Нет доступных пользователей</div>
                </div>
            </div>

            <div class="dates">
                <div class="field">
                    <label>С даты</label>
                    <input type="date" :value="fromDate" :min="today" @input="setFromDate($event.target.value)">
                </div>
                <div class="field">
                    <label>Период</label>
                    <select @change="onPeriodChange($event.target.value)">
                        <option ~for="periodOptions" :value="$for.item.id" :selected="$for.item.id === period">{{$for.item.label}}</option>
                    </select>
                </div>
                <div class="field" ~if="period === 'exact'">
                    <label>По дату</label>
                    <input type="date" :value="exactToDate" :min="exactMinDate" @input="setExactToDate($event.target.value)">
                </div>
            </div>
        `,
        $item: null,
        allUsers: [],
        records: [],
        excludeUsers: [],
        loading: true,
        selectedUser: '',
        fromDate: '',
        period: 'day',
        exactToDate: '',
        canManage: false,
        saving: false,
        error: '',
        get today() {
            return localDateOnly();
        },
        get periodOptions() {
            return [
                { id: 'day', label: 'День' },
                { id: 'week', label: 'Неделя' },
                { id: 'month', label: 'Месяц' },
                { id: 'quarter', label: 'Квартал' },
                { id: 'year', label: 'Год' },
                { id: 'exact', label: 'Точно' },
                { id: 'forever', label: 'Бессрочно' },
            ];
        },
        get eligibleUsers() {
            const excluded = new Set((this.excludeUsers || []).map(String));
            for (const rec of this.records || []) {
                if (rec && (rec.status === 'active' || rec.status === 'scheduled') && rec.user)
                    excluded.add(String(rec.user));
            }
            return (this.allUsers || []).filter(u => {
                if (!u?.id || excluded.has(String(u.id)))
                    return false;
                return !(u.disabled === true || u.enabled === false || u.blocked === true);
            });
        },
        get exactMinDate() {
            const today = localDateOnly();
            const from = String(this.fromDate || '');
            return from && from > today ? from : today;
        },
        get enable() {
            if (this.saving || !this.selectedUser)
                return false;
            return !this._computePayload().error;
        },
        async attached() {
            if (!this.fromDate)
                this.fromDate = localDateOnly();
            if (!this.period)
                this.period = 'day';
            this._syncEnable();
            await this.load();
        },
        _syncEnable() {
            this.parentElement?.invalidate?.('enable');
        },
        selectUser(id) {
            this.selectedUser = String(id || '').trim();
            this.error = '';
            this._syncEnable();
        },
        setFromDate(value) {
            this.fromDate = String(value || '').trim();
            this.error = '';
            this._syncEnable();
        },
        onPeriodChange(value) {
            this.period = String(value || 'day');
            if (this.period === 'exact' && !this.exactToDate)
                this.exactToDate = this.fromDate || localDateOnly();
            this.error = '';
            this._syncEnable();
        },
        setExactToDate(value) {
            this.exactToDate = String(value || '').trim();
            this.error = '';
            this._syncEnable();
        },
        async load() {
            if (!this.$item)
                return;
            this.loading = true;
            this.error = '';
            try {
                const [info, treeRes] = await Promise.all([
                    this.$item.fetch('role_access_info').catch(() => null),
                    this.$item.fetch('staff_tree').catch(() => null),
                ]);
                this.canManage = Boolean(info?.canManageDelegate);
                this.records = Array.isArray(info?.delegations) ? info.delegations : [];
                const excluded = new Set((Array.isArray(info?.delegationExcludeUsers) ? info.delegationExcludeUsers : []).map(String));
                if (info?.effectiveUser?.uid)
                    excluded.add(String(info.effectiveUser.uid));
                this.excludeUsers = [...excluded];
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
            finally {
                this.loading = false;
                this._syncEnable();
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
        _closeDialog(result = 'ok') {
            const pop = this.parentElement;
            if (pop && typeof pop.close === 'function') {
                pop.close(result);
                return true;
            }
            return false;
        },
        _computePayload() {
            const user = String(this.selectedUser || '').trim();
            if (!user)
                return { error: 'Выберите заместителя' };
            const from = String(this.fromDate || '').trim();
            if (!from || !parseDateOnly(from))
                return { error: 'Укажите дату начала' };
            const today = localDateOnly();
            if (from < today)
                return { error: 'Дата начала не может быть в прошлом' };
            const period = String(this.period || 'day');
            let to = '';
            if (period === 'day')
                to = from;
            else if (period === 'week')
                to = addDaysOnly(from, 6);
            else if (period === 'month')
                to = addMonthsMinusDay(from, 1);
            else if (period === 'quarter')
                to = addMonthsMinusDay(from, 3);
            else if (period === 'year')
                to = addMonthsMinusDay(from, 12);
            else if (period === 'exact') {
                to = String(this.exactToDate || '').trim();
                if (!to || !parseDateOnly(to))
                    return { error: 'Укажите дату окончания' };
                if (to < from)
                    return { error: 'Дата окончания не может быть раньше даты начала' };
                if (to < today)
                    return { error: 'Дата окончания не может быть в прошлом' };
            }
            else if (period === 'forever')
                to = '';
            else
                return { error: 'Выберите период' };
            return { user, from, to };
        },
        async submit() {
            if (!this.$item || this.saving)
                return false;
            const payload = this._computePayload();
            if (payload.error) {
                this.error = payload.error;
                this._syncEnable();
                return false;
            }
            this.saving = true;
            this.error = '';
            this._syncEnable();
            try {
                await this.$item.fetch('delegate_update', {
                    post: JSON.stringify({ user: payload.user, from: payload.from, to: payload.to }),
                });
                this._notifyOwner();
                this._toast('Замещение добавлено.');
                this._closeDialog('ok');
                return true;
            }
            catch (err) {
                this.error = String(err?.message || err);
                this._toast(this.error, 'error');
                return false;
            }
            finally {
                this.saving = false;
                this._syncEnable();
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
            OK: {
                label: 'Назначить',
                icon: 'icons:check',
                tap: () => { void el.submit(); },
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
