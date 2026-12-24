/** Компонент выбора получателей звонка (плагин «Звонки»). */
export function registerCallUsersList(reg = typeof WORK === 'function' ? WORK : ODA) {
    reg({
    is: 'call-users-list',
    imports: typeof WORK === 'function' ? '~/lib//node' : '',
    template: /*html*/`
    <style>
        :host {
            @apply --vertical;
            width: min(420px, 92vw);
            max-height: min(460px, 70vh);
            overflow: hidden;
            background: var(--content-background, #ffffff);
            color: var(--content-color, #0f172a);
            box-sizing: border-box;
        }
        .search-wrap {
            display: flex;
            align-items: center;
            gap: 8px;
            margin: 10px 12px 6px;
            padding: 6px 10px;
            border-radius: 10px;
            border: 1px solid var(--border-color, #cbd5e1);
            background: var(--subtle-background, #f8fafc);
            flex-shrink: 0;
        }
        .search-wrap input {
            flex: 1 1 auto;
            min-width: 0;
            border: none;
            outline: none;
            background: transparent;
            color: inherit;
            font: inherit;
            font-size: 13.5px;
        }
        .bar-meta {
            display: flex;
            align-items: center;
            justify-content: space-between;
            padding: 2px 14px 6px;
            font-size: 12px;
            color: var(--muted-color, #64748b);
            flex-shrink: 0;
        }
        .toggle-all {
            border: none;
            background: transparent;
            color: var(--accent-color, #2563eb);
            font: inherit;
            font-size: 12px;
            font-weight: 600;
            cursor: pointer;
            padding: 2px 4px;
            border-radius: 6px;
        }
        .toggle-all:hover {
            background: color-mix(in oklch, var(--accent-color, #2563eb) 10%, transparent);
        }
        .users-box {
            @apply --vertical;
            flex: 1 1 auto;
            min-height: 120px;
            overflow-y: auto;
            gap: 4px;
            padding: 4px 12px 12px;
            box-sizing: border-box;
        }
        .user-row {
            display: flex;
            align-items: center;
            gap: 10px;
            padding: 8px 10px;
            border-radius: 10px;
            border: 1px solid transparent;
            cursor: pointer;
            user-select: none;
            transition: background-color 0.15s ease, border-color 0.15s ease;
        }
        .user-row:hover {
            background: var(--subtle-background, rgba(148, 163, 184, 0.12));
        }
        .user-row[selected] {
            background: color-mix(in oklch, var(--accent-color, #2563eb) 10%, transparent);
            border-color: color-mix(in oklch, var(--accent-color, #2563eb) 40%, transparent);
        }
        .avatar-wrap {
            position: relative;
            flex-shrink: 0;
            width: 36px;
            height: 36px;
            display: flex;
            align-items: center;
            justify-content: center;
        }
        .online-dot {
            flex-shrink: 0;
            width: 9px;
            height: 9px;
            border-radius: 50%;
            background: #22c55e;
            box-shadow: 0 0 0 2px color-mix(in oklch, #22c55e 22%, transparent);
            box-sizing: border-box;
        }
        .user-status {
            flex-shrink: 0;
            font-size: 11px;
            color: var(--muted-color, #94a3b8);
            white-space: nowrap;
        }
        .user-status.is-online {
            color: #16a34a;
            font-weight: 600;
        }
        .user-row {
            transition: background-color 0.15s ease, border-color 0.15s ease;
        }
        .user-info {
            flex: 1 1 auto;
            min-width: 0;
            display: flex;
            flex-direction: column;
            gap: 1px;
        }
        .user-name {
            font-size: 13.5px;
            font-weight: 600;
            white-space: nowrap;
            overflow: hidden;
            text-overflow: ellipsis;
        }
        .user-sub {
            font-size: 11.5px;
            color: var(--muted-color, #64748b);
            white-space: nowrap;
            overflow: hidden;
            text-overflow: ellipsis;
        }
        .check-ic {
            flex-shrink: 0;
            color: var(--muted-color, #94a3b8);
        }
        .user-row[selected] .check-ic {
            color: var(--accent-color, #2563eb);
        }
        .empty-msg {
            padding: 28px 12px;
            text-align: center;
            font-size: 13px;
            color: var(--muted-color, #64748b);
        }
    </style>
    <div class="wrap" style="display:flex;flex-direction:column;flex:1;min-height:0;overflow:hidden;">
        <div ~if="users?.length" class="search-wrap">
            <oda-icon icon="carbon:search" :icon-size="15" style="opacity: 0.6;"></oda-icon>
            <input type="search" ::value="filterVal" placeholder="Поиск сотрудника…">
        </div>
        <div ~if="users?.length > 1" class="bar-meta">
            <span>Выбрано: {{selectedUsers.length}} из {{users.length}}</span>
            <button type="button" class="toggle-all" @tap="toggleAll()">
                {{selectedUsers.length === users.length ? 'Снять выбор' : 'Выбрать всех'}}
            </button>
        </div>
        <div ~if="users?.length" class="users-box">
            <div class="user-row" ~for="filteredUsers" @tap="select_user($for.item)" :selected="isSelected($for.item)">
                <span class="online-dot" ~if="isOnline($for.item)"></span>
                <item-node compact :interactive="false" :$item="$for.item" :icon-size="36" :subtitle="$for.item.email || $for.item.DATA?.email || ''" flex style="min-width:0;"></item-node>
                <span class="user-status" ~class="{ 'is-online': isOnline($for.item) }">{{ isOnline($for.item) ? 'в сети' : 'не в сети' }}</span>
                <oda-icon class="check-ic" :icon="isSelected($for.item) ? 'icons:check-box' : 'icons:check-box-outline-blank'" :icon-size="20"></oda-icon>
            </div>
            <div ~if="filteredUsers.length === 0" class="empty-msg">Никого не найдено</div>
        </div>
        <div ~if="!users" class="empty-msg"><oda-icon icon="spinners:3-dots-bounce" :icon-size="18"></oda-icon> Загрузка списка…</div>
        <div ~if="users?.length === 0" class="empty-msg">Нет доступных собеседников</div>
    </div>
    `,
    users: [],
    filterVal: '',
    attached() {
        this._onCallUsersOnline = () => {
            if (!Array.isArray(this.users))
                return;
            this.users = [...this.users];
            this.render?.();
        };
        globalThis.WORK?.authEvents?.addEventListener?.('user-online', this._onCallUsersOnline);
    },
    detached() {
        globalThis.WORK?.authEvents?.removeEventListener?.('user-online', this._onCallUsersOnline);
        this._onCallUsersOnline = null;
    },
    isOnline($user) {
        return Boolean($user?.DATA?.online ?? $user?.online);
    },
    get filteredUsers() {
        const list = Array.isArray(this.users) ? this.users : [];
        const q = String(this.filterVal || '').trim().toLowerCase();
        if (!q)
            return list;
        return list.filter(u => {
            const lbl = String(u?.label || u?.DATA?.label || '').toLowerCase();
            const eml = String(u?.email || u?.DATA?.email || '').toLowerCase();
            const id = String(u?.id || '').toLowerCase();
            return lbl.includes(q) || eml.includes(q) || id.includes(q);
        });
    },
    selectedUsers: [],
    getIndex($user) {
        return this.selectedUsers.findIndex(u => u.id === $user.id);
    },
    isSelected($user) {
        return this.getIndex($user) > -1;
    },
    select_user($user) {
        const idx = this.getIndex($user);
        const next = [...this.selectedUsers];
        if (idx > -1)
            next.splice(idx, 1);
        else
            next.push($user);
        this.selectedUsers = next;
        this.fire('changed');
    },
    toggleAll() {
        const list = Array.isArray(this.users) ? this.users : [];
        this.selectedUsers = this.selectedUsers.length === list.length ? [] : [...list];
        this.fire('changed');
    }

    });
}
