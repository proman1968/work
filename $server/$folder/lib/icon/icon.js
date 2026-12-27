import { isLinkNode } from '/~/lib/tree/link-nodes.js';

function bossAvatarInfo(u) {
    if (!u)
        return { icon: '', color: '' };
    const lbl = String(u.label || u.DATA?.label || u.id || '').trim();
    let icon = u.icon || u.DATA?.icon || '';
    if (!icon && lbl) {
        const initials = lbl.split(/\s+/).slice(0, 2).map(s => s[0]).join('').toUpperCase();
        if (initials)
            icon = '@:' + initials;
    }
    const isText = typeof icon === 'string' && icon.startsWith('@');
    const color = isText ? (u.iconColor || 'var(--accent-color)') : (icon ? 'var(--content-background)' : '');
    return { icon, color, label: lbl };
}

export default {
    imports: 'oda//icon, ~/lib//menu, ~/lib//popover',
    extends: 'oda-icon',
    template: /* html */`
        <style>
            :host {
                cursor: pointer;
            }
            :host([interactive="false"]) {
                cursor: inherit;
            }
            :host([is-inherit]), :host([is-inherit]) .icon {
                opacity: .7;
            }
            :host([ai-inactive]) .icon {
                opacity: .42;
                filter: grayscale(.65);
            }
            @keyframes work-icon-wave {
                0%, 100% { transform: translateY(0) scale(1); opacity: 1; }
                50% { transform: translateY(-2px) scale(0.94); opacity: 0.55; }
            }
            :host([busy]) .icon {
                animation: work-icon-wave 1.05s ease-in-out infinite;
            }
            .icon {
                cursor: inherit;
                border-radius: {{isUser ? '50%' : '4px'}};
            }
            :host([is-user]) .icon {
                color: white;
            }
            :host(:hover) .icon {
                scale: 1;
            }
        </style>
    `,
    busy: {
        $def: false,
        $attr: true,
        $type: Boolean,
    },
    interactive: {
        $def: true,
        $attr: true,
        $type: Boolean,
    },
    inherit: {
        $def: false,
        $type: Boolean,
    },
    online: {
        $def: false,
        $attr: true,
        get() {
            if (this.isUser) {
                this.$item?.__version;
                if (this.$item?.DATA?.disabled === true || this.$item?.DATA?.enabled === false || this.$item?.DATA?.blocked === true)
                    return false;
                return Boolean(this.$item?.DATA?.online ?? this.$item?.online);
            }
            return false;
        }
    },
    get _bossUsers() {
        const it = this.$item;
        if (!it || this.isUser || isLinkNode(it))
            return null;
        const t = it.type;
        const isStruct = it.DATA?.isStructure === true || it.DATA?.isRole === true || t === '$project' || t === '$structure' || t === '$server';
        if (!isStruct || it.DATA?.isUser || t === '$user')
            return null;
        it.__version;
        const uid = it.DATA?.roleUser?.uid || it.DATA?.roleIds?.USER?.[0] || it.DATA?.roleIds?.BOSS?.[0] || '';
        if (!uid || typeof WORK?.usersByIds !== 'function')
            return null;
        return WORK.usersByIds([uid])
            .then(list => (Array.isArray(list) ? list.filter(Boolean) : []))
            .catch(() => []);
    },
    hideSelfOnline: false,
    get isSelfUser() {
        const it = this.$item;
        if (!it || !this.isUser || it.DATA?.usersContainer === true)
            return false;
        const uid = globalThis.WORK?.uid;
        return Boolean(uid && it.id === uid);
    },
    subIcon:{
        $def: '',
        get (){
            if (!this.isUser) {
                if (this.$item?.type === '$virtual')
                    return 'carbon:filter';
                if (this._bossUsers)
                    return Promise.resolve(this._bossUsers).then(list => bossAvatarInfo(Array.isArray(list) ? list[0] : null).icon);
                return this.$item?.subIcon;
            }
            if (this.hideSelfOnline && this.isSelfUser)
                return '';
            return Promise.resolve(this.online).then(res => res ? 'unicon:check-circle' : '');
        }
    },
    subIconColor:{
        $def: '',
        get (){
            if (!this.isUser) {
                if (this.$item?.type === '$virtual')
                    return 'var(--accent-soft)';
                if (this._bossUsers)
                    return Promise.resolve(this._bossUsers).then(list => bossAvatarInfo(Array.isArray(list) ? list[0] : null).color);
                return this.$item?.subIconColor || '';
            }
            if (this.hideSelfOnline && this.isSelfUser)
                return '';
            return Promise.resolve(this.online).then(res => res ? 'lime' : '');
        }
    },
    subTitle: {
        $def: '',
        get() {
            if (this._bossUsers) {
                const isRole = this.$item?.DATA?.isRole === true;
                const inherited = Boolean(this.$item?.DATA?.roleUser?.inherited);
                return Promise.resolve(this._bossUsers).then(list => {
                    if (!Array.isArray(list) || !list.length)
                        return '';
                    const names = list.map(u => bossAvatarInfo(u).label).filter(Boolean);
                    if (!names.length)
                        return '';
                    if (isRole)
                        return (inherited ? 'Наследуется: ' : 'Назначен: ') + names.join(', ');
                    return 'Ответственный: ' + names.join(', ');
                });
            }
            return this.$item?.DATA?.subTitle || (('subTitle' in Object(this.$item)) ? this.$item.subTitle : '') || '';
        }
    },
    fill: {
        $def: '',
        get() {
            const it = this.$item;
            if (!it || this.isUser)
                return '';
            it.__version;
            return it.DATA?.color || it.DATA?.iconFill || (('color' in Object(it)) ? it.color : '') || (('iconFill' in Object(it)) ? it.iconFill : '') || '';
        }
    },
    get default(){
        if (this.isUser) {
            const lbl = String(this.$item?.label || '').trim();
            if (lbl) {
                const initials = lbl.split(/\s+/).slice(0, 2).map(s => s[0]).join('').toUpperCase();
                if (initials)
                    return '@:' + initials;
            }
            return 'icons:account-circle';
        }
        return 'files:file';
    },
    get iconColor() {
        if (this.isUser)
            return this.$item?.iconColor;
        return ''
    },
    autoRun: false,
    menuMode: {
        $def: 'handlers',
        $list: ['handlers', 'tools', 'both']
    },
    title: {
        $attr: true,
        get() {
            if (this.isUser)
                return this.$item?.label;
            return this.$item?.short;
        }
    },
    isInherit: {
        $attr: true,
        $type: Boolean,
        get() {
            return Boolean(this.inherit || this.$item?.isInherit);
        }

    },
    aiInactive: {
        $attr: true,
        $type: Boolean,
        get() {
            const it = this.$item;
            if (!it || (it.type !== '$ai' && it.type !== '$provider'))
                return false;
            return (it.aiActive ?? it.DATA?.aiActive) === false;
        }
    },
    isUser: {
        $attr: true,
        $def: false,
        get() {
            const it = this.$item;
            return Boolean(it && (it instanceof CORE.$user || it.DATA?.isUser === true) && it.DATA?.usersContainer !== true);
        }
    },
    isClass: {
        $attr: true,
        $def: false,
        get() {
            return this.$item instanceof CORE.$class;
        }
    },
    $listeners: {
        tap(e) {
            if (!this.interactive)
                return;
            if (this.$item?.isCategoryGroup)
                return;
            // e.stopPropagation();
            let h = this;
            while (h && h.localName !== 'item-menu') {
                h = h.host || h.parentElement;
            }
            const menuCtx = h?.$item || this.topHost?.$item;
            if (this.autoRun) {
                this.async(() => {
                    if (this.$pdp.execute) {
                        this.$pdp.execute(this.$item);
                    }
                    else {
                        if (menuCtx)
                            this.$item.$context = menuCtx;
                        this.$item.execute();
                    }
                })
            }
            if (h) {
                h.parentElement?.fire('close');
            }
        },
        contextmenu(e) {
            if (!this.interactive)
                return;
            if (this.$item?.isCategoryGroup) {
                e.preventDefault();
                e.stopPropagation();
                return;
            }
            e.preventDefault();
            e.stopPropagation();
            WORK.showMenu({ $item: this.$item, mode: this.menuMode }, e);
        }
    }
}