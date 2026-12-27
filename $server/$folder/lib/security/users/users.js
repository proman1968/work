export default {
    imports: '~/lib//security.js, ~/lib//user.js',
    extends: 'item-security',
    template: /*html*/`
        <style>
            :host {
                @apply --horizontal;
                flex-wrap: wrap;
                justify-content: space-between;
                gap: 8px;
                min-height: {{iconSize + 6}}px; /* border (2 * 1px) + padding (2 * 2px) */
            }
            .part {
                @apply --horizontal;
                @apply --no-flex;
                align-items: center;
                gap: 4px;
                padding: 2px;
                border-radius: 16px;
                min-width: 20px;
            }
            .assign-btn {
                opacity: .55;
                padding: 2px 4px;
                background: var(--hover-background);
                border-radius: 4px;
                cursor: pointer;
                transition: opacity .15s, background .15s;
            }
            .assign-btn:hover {
                opacity: 1;
                background: var(--accent-soft);
            }
            item-user.inherited-boss {
                opacity: .72;
                border-style: dashed;
            }
        </style>
        <div class="part">
            <oda-icon ~if="isBossRole && !selectMode && !availableUsers?.length" class="assign-btn" icon="fontawesome:s-user-plus" :icon-size="16" title="Назначить руководителя (BOSS)" @tap.stop="openAssignMenu($event)"></oda-icon>
            <oda-icon ~if="place && !selectMode && !availableUsers?.length" class="assign-btn" icon="fontawesome:s-users" :icon-size="16" title="Назначить сотрудников рабочего места" @tap.stop="openAssignMenu($event)"></oda-icon>
            <item-user border ~for="availableUsers" ~class="{ 'inherited-boss': Boolean(inheritedFrom) }" :$item="$for.item" :icon-size :title="bossIconTitle($for.item)" @tap.stop="_tap" @contextmenu.capture="_userMenu"></item-user>
        </div>
        <div flex ~if="selectMode && selectedUsers.length"></div>
        <div ~if="selectMode && selectedUsers.length" class="part success-invert">
            <oda-icon icon="eva:f-arrow-ios-back" :icon-size @tap="_clear"></oda-icon>
            <item-user border ~for="selectedUsers" :$item="$for.item" :icon-size @tap="_tap"></item-user>
        </div>
    `,
    role: '',
    /** Путь места в дереве ROLES ('heads/seo'): пользователи и назначения — по месту, а не по роли. */
    place: '',
    selectMode: true,
    iconSize: 24,
    inheritedFrom: '',
    bossIconTitle(user) {
        const name = user?.label || user?.DATA?.label || user?.id || '';
        if (!this.isBossRole)
            return name;
        if (this.inheritedFrom)
            return `${name} — руководитель из «${this.inheritedFrom}» (нажмите, чтобы сменить)`;
        return `${name} — руководитель (нажмите, чтобы сменить)`;
    },
    selected_users: {
        $def: [],
        $save: true,
        set(n) {
            this._avail = undefined;
            this._sel = undefined;

            this.availableUsers = undefined;
            this.selectedUsers = undefined;
        }
    },
    get availableUsers() {
        if (!this.$item)
            return;
        return Promise.resolve(this._sourceUsers).then(all => {
            if (!this.selectMode)
                return all;
            return all?.filter(u => !this.selected_users.includes(u.id)) || [];
        });
    },
    get selectedUsers() {
        if (!this.selectMode)
            return [];
        return Promise.resolve(this._sourceUsers).then(all =>
            all?.filter(u => this.selected_users.includes(u.id)) || []
        );
    },
    get hasUsers() {
        if (this._sourceUsers instanceof Promise) {
            this._sourceUsers.then((users) => {
                this.hasUsers = users?.length > 0;
            })
            return true;
        }

        return this._sourceUsers?.length > 0;
    },
    get isBossRole() {
        return !this.place && this.role === 'BOSS';
    },
    get securityKey() {
        return this.role || 'BOSS';
    },
    get _sourceUsers() {
        if (this.place)
            return this._placeUsers();
        if (!this.$item)
            return;
        if (this.isBossRole)
            return this._resolveEffectiveBosses();
        const roleIds = this.$item.DATA?.roleIds?.[this.securityKey];
        if (Array.isArray(roleIds) && typeof WORK?.usersByIds === 'function')
            return WORK.usersByIds(roleIds).then(l => (l || []).filter(Boolean));
        const attrName = this.securityKey === 'BOSS' ? 'bosses' : 'users';
        return Promise.resolve(this.$item?.[attrName]).then(list => Array.isArray(list) ? list : []);
    },
    async _localBossUsers() {
        const item = this.$item;
        if (!item)
            return [];
        const localIds = item.DATA?.roleIds?.BOSS;
        if (Array.isArray(localIds) && typeof WORK?.usersByIds === 'function')
            return (await WORK.usersByIds(localIds).catch(() => []))?.filter(Boolean) || [];
        const list = await Promise.resolve(item.bosses).catch(() => []);
        return Array.isArray(list) ? list.filter(Boolean) : [];
    },
    /** Локальный BOSS или ближайший вышестоящий BOSS (без лишних запросов, через кэш предков). */
    async _resolveEffectiveBosses() {
        const local = await this._localBossUsers();
        if (local.length) {
            this.inheritedFrom = '';
            return local;
        }
        const itemsMap = CORE?.$item?.ITEMS || {};
        const rawPath = String(this.$item?.path || '');
        const segs = rawPath.split('/').filter(Boolean);
        for (let i = segs.length - 1; i >= 0; i--) {
            const pPath = i === 0 ? '/' : '/' + segs.slice(0, i).join('/');
            const anc = itemsMap[pPath];
            const ancIds = anc?.DATA?.roleIds?.BOSS;
            if (Array.isArray(ancIds) && ancIds.length && typeof WORK?.usersByIds === 'function') {
                const resolved = (await WORK.usersByIds(ancIds).catch(() => []))?.filter(Boolean) || [];
                if (resolved.length) {
                    this.inheritedFrom = anc?.label || anc?.DATA?.label || anc?.id || pPath;
                    return resolved;
                }
            }
        }
        const all = await Promise.resolve(this.$item?.allBosses).catch(() => []);
        if (Array.isArray(all) && all.length) {
            this.inheritedFrom = 'вышестоящей структуры';
            return [all[all.length - 1]].filter(Boolean);
        }
        this.inheritedFrom = '';
        return [];
    },
    /** Пользователи рабочего места: поиск узла по trail в places() владельца. */
    async _placeUsers() {
        const owner = this.$item;
        if (!owner?.fetch || !this.place)
            return [];
        try {
            const d = await owner.fetch('places');
            const node = this._findPlace(d?.places, String(this.place).split('/').filter(Boolean));
            if (!node)
                return [];
            const rawIds = Array.isArray(node.users) ? node.users : [];
            const pseudo = [];
            const realIds = [];
            for (const id of rawIds) {
                if (id === 'USERS')
                    pseudo.push({ id: 'USERS', label: 'Все пользователи (USERS)', icon: 'icons:supervisor-account' });
                else if (id === 'GUESTS')
                    pseudo.push({ id: 'GUESTS', label: 'Все гости (GUESTS)', icon: 'icons:language' });
                else if (id)
                    realIds.push(id);
            }
            const real = realIds.length ? await WORK.usersByIds(realIds).then(l => (l || []).filter(Boolean)) : [];
            return [...pseudo, ...real];
        }
        catch {
            return [];
        }
    },
    _findPlace(nodes, steps) {
        if (!steps.length)
            return null;
        const node = (nodes || []).find(n => n?.id === steps[0]);
        if (!node)
            return null;
        return steps.length === 1 ? node : this._findPlace(node.roles, steps.slice(1));
    },
    _tap(e) {
        if (!this.selectMode) {
            this.openAssignMenu(e);
            return;
        }
        const id = e.target.$item?.id;
        if (!id) return;
        let selected = [...this.selected_users];
        if (selected.includes(id))
            selected = selected.filter(x => x !== id);
        else
            selected.push(id);
        this.selected_users = selected;
        this.fire('selected_users-changed', selected);
    },
    async openAssignMenu(e) {
        e?.stopPropagation?.();
        const targetEl = e?.currentTarget || e?.target || this;
        const owner = this.$item;
        if (!owner)
            return;
        const canEdit = !!(WORK?.DEV_MODE || await this.canEdit);
        const currentUsers = this.isBossRole
            ? await this._localBossUsers()
            : ((await Promise.resolve(this._sourceUsers)) || []);
        const currentIds = new Set(currentUsers.map(u => u?.id).filter(Boolean));
        const items = [{
            icon: 'icons:supervisor-account',
            label: 'Роли и рабочие места…',
            execute: () => {
                if (typeof window?.execute === 'function')
                    window.execute(owner, { view: 'system', tab: 'staff', place: this.place || '' });
            },
        }];
        if (canEdit) {
            if (this.place) {
                for (const p of [
                    { id: 'USERS', label: 'Все пользователи (USERS)', icon: 'icons:supervisor-account' },
                    { id: 'GUESTS', label: 'Все гости (GUESTS)', icon: 'icons:language' },
                ]) {
                    const assigned = currentIds.has(p.id);
                    items.push({
                        icon: assigned ? 'icons:check' : p.icon,
                        label: (assigned ? 'Снять: ' : 'Назначить: ') + p.label,
                        execute: async () => {
                            if (assigned)
                                await this.suspendUser(p);
                            else
                                await this.assignUser(p);
                            this.availableUsers = undefined;
                            owner.reset?.();
                            owner.fire?.('changed', { value: null });
                        },
                    });
                }
            }
            try {
                const uRoot = (await WORK.get_item('/USERS')) || (await WORK.get_item('/users'));
                const all = (await uRoot?.items) || [];
                for (const u of all) {
                    if (!u?.id || u.id[0] === '$')
                        continue;
                    const assigned = currentIds.has(u.id);
                    const name = u.label || u.DATA?.label || u.id;
                    items.push({
                        icon: assigned ? 'icons:check' : 'icons:supervisor-account',
                        label: (assigned ? 'Снять: ' : 'Назначить: ') + name,
                        execute: async () => {
                            if (assigned)
                                await this.suspendUser(u);
                            else
                                await this.assignUser(u);
                            this.availableUsers = undefined;
                            owner.reset?.();
                            owner.fire?.('changed', { value: null });
                        },
                    });
                }
            }
            catch { /* ignore */ }
        }
        const title = this.place
            ? 'Рабочее место: сотрудники'
            : (this.role === 'BOSS' ? 'Руководитель (BOSS)' : 'Назначение пользователей');
        const menu = ODA.createElement('oda-tree', {
            items,
            nodeTemplate: 'menu-node',
            hideTops: 0,
            hideRoots: 1,
            execute(item) { this.parentElement?.close?.(item); },
        });
        await WORK.showDropdown(menu, { TITLE: { label: title } }, targetEl);
    },
    _clear(e) {
        this.selected_users = [];
        this.fire('selected_users-changed', []);
    },
    $listeners: {
        async drop(e) {
            if (this.selectMode) return;
            if (!(await this.canEdit)) return;
            const user = this.getUser(e.dataTransfer);
            if (!user) return;
            return this.assignUser(user);
        }
    },
    async assignUser(user) {
        if (this.place)
            return this._assignPlace(user, false);
        const security = await this.getSecurity();
        if (this.isBossRole || this.securityKey === 'BOSS') {
            security.BOSS = user.id;
            await this.saveSecurity(security);
            if (this.$item?.DATA?.roleIds)
                this.$item.DATA.roleIds.BOSS = [user.id];
            return;
        }
        if (this.securityKey === 'USER') {
            security.USERS ??= [];
            if (!security.USERS.includes(user.id))
                security.USERS.push(user.id);
            await this.saveSecurity(security);
            if (this.$item?.DATA?.roleIds)
                this.$item.DATA.roleIds.USER = [...security.USERS];
            return;
        }
        const key = this.securityKey;
        security[key] ??= [];
        if (!security[key].includes(user.id))
            security[key].push(user.id);
        await this.saveSecurity(security);
        if (this.$item?.DATA?.roleIds)
            this.$item.DATA.roleIds[key] = [...security[key]];
    },
    async suspendUser(user) {
        if (this.place)
            return this._assignPlace(user, true);
        const security = await this.getSecurity();
        if (this.isBossRole)
            return;
        const key = this.securityKey;
        if (key === 'USER') {
            security.USERS = (security.USERS || []).filter(id => id !== user.id);
            if (!security.USERS.length)
                delete security.USERS;
        }
        else if (security[key]) {
            security[key] = security[key].filter(id => id !== user.id);
        }
        await this.saveSecurity(security);
        if (this.$item?.DATA?.roleIds)
            this.$item.DATA.roleIds[key] = Array.isArray(security[key]) ? [...security[key]] : [];
    },
    /** Назначить на место / снять с места: правка USERS узла #security.ROLES по trail. */
    async _assignPlace(user, remove) {
        if (!user?.id || !this.place)
            return;
        const security = await this.getSecurity();
        const steps = String(this.place).split('/').filter(Boolean);
        let level = Array.isArray(security.ROLES) ? security.ROLES : [];
        let node = null;
        for (const id of steps) {
            node = level.find(r => r?.id === id);
            if (!node)
                return;
            level = Array.isArray(node.ROLES) ? node.ROLES : [];
        }
        if (!node)
            return;
        if (remove)
            node.USERS = (node.USERS || []).filter(id => id !== user.id);
        else {
            node.USERS ??= [];
            if (!node.USERS.includes(user.id))
                node.USERS.push(user.id);
        }
        await this.saveSecurity(security);
        this.$item?.fire?.('changed', { value: null });
    },
    _userMenu(e) {
        if (this.selectMode) return;
        e.preventDefault();
        e.stopPropagation();
        const user = e.target.$item;
        if (!user) return;
        if (this.isBossRole && this.inheritedFrom) {
            this.openAssignMenu(e);
            return;
        }
        Promise.resolve(this.canEdit).then(ok => {
            if (!ok) return;
            const label = this.place ? 'Снять с места' : 'Отстранить пользователя';
            const items = [{
                icon: 'icons:remove',
                label,
                execute: () => this.suspendUser(user),
            }];
            const menu = ODA.createElement('oda-tree', {
                items, nodeTemplate: 'menu-node', hideTops: 0, hideRoots: 1,
                execute(item) { this.parentElement.close(item); },
            });
            WORK.showDropdown(menu, { TITLE: { label: user.label } }, e.target);
        });
    }
}
