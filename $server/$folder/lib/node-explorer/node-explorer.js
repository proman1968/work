export default {
    imports: '~/lib//node, ~/lib//role',
    template: /*html*/`
        <style>
            :host {
                justify-content: flex-start;
                @apply --horizontal;
                flex-wrap: wrap;
                color: inherit;
            }
            item-node {
                color: inherit;
            }
            item-node:not(:first-child){
                max-width: 200px;
            }
            div {
                opacity: .9;
            }
            div:hover {
                opacity: 1;
            }
            oda-icon{
                scale: 0.8;
                transition: scale .3s, opacity .3s;
                cursor: pointer;
                display: block;
                align-self: center;
                opacity: .5;
            }
            oda-icon:hover{
                scale: 1.3;
                opacity: .9;
            }
            ::slotted(*){
                align-self: center;
            }
        </style>
        <div
            ~for="levels"
            :item="$for.item"
            :focused="focusedItem === $for.item"
            :success="focusedItem === $for.item"
            class="horizontal ellipsis"
            style="flex-direction: initial;"
            @tap="onNodeTap($for.item)"
        >
            <item-node is-explorer compact :icon-size 
                :$item="$for.item"
                class="flex ellipsis"
            ></item-node>
            <oda-icon
                ~if="canShowChevron($for.item)"
                :icon-size
                :icon="get_icon($for.item)"
                class="no-flex"
                title="Показать / скрыть родителя"
                @down.stop
                @tap.stop="expand($for.item)"
            ></oda-icon>
        </div>
        <item-role no-flex ~if="showRole" :$item></item-role>
        <slot no-flex></slot>        
    `,
    _isRootNode(item) {
        if (!item)
            return true;
        const p = String(item.path || '').trim();
        return !p || p === '/' || p.length <= 1;
    },
    _hasNonRootParent(item) {
        if (!item)
            return false;
        const p = String(item.path || '').trim();
        const segs = p.split('/').filter(Boolean);
        return segs.length > 1;
    },
    canShowChevron(item) {
        if (!item || this._isRootNode(item))
            return false;
        const list = Array.isArray(this.levels) ? this.levels : null;
        const last_item = (list && (list.last ?? list[list.length - 1])) ?? this.expandedItem ?? this.$item;
        if (last_item !== item)
            return true;
        return this._hasNonRootParent(item);
    },
    get_icon(item) {
        const list = Array.isArray(this.levels) ? this.levels : null;
        const last_item = (list && (list.last ?? list[list.length - 1])) ?? this.expandedItem ?? this.$item;
        return this.nextIcon + (last_item !== item ? ':180' : '');
    },
    iconSize: 24,
    nextIcon: 'icons:chevron-right',
    focusedItem: null,
    $item: {
        $def: null,
        set(n) {
            this.expandedItem = n;
            const d = Number(this.deep) || 0;
            if (n && d > 0) {
                this.async(() => {
                    if (this.$item === n)
                        this.expand(n, d);
                }, 0);
            }
        }
    },
    showRole: {
        $def: false,
        $attr: true,
    },
    levels: {
        $type: Array,
        async get() {
            let item = this.$item;
            const target = this.expandedItem || item;
            if (!item)
                return [];
            const result = [item];
            while (item && item !== target) {
                const next = (item instanceof CORE.$handler)
                    ? ((await item.$context) || (await item.parent))
                    : await item.parent;
                if (!next || next === item || this._isRootNode(next) || result.includes(next))
                    break;
                item = next;
                result.push(item);
            }
            return result;
        }
    },
    setFocus(item) {
        this.focusedItem = (this.allowFocus) ? item : null;
    },
    onNodeTap(item) {
        if (!item)
            return;
        this.setFocus(item);
        this.fire?.('node-tap', item);
    },
    deep: {
        $def: 0,
        $attr: true,
    },
    expandedItem: null,
    async expand(item, steps = 1) {
        if (!item)
            return;
        const current = this.expandedItem || this.$item;
        if (item === current) {
            const count = Math.max(1, Number(steps) || 1);
            let cur = item;
            for (let i = 0; i < count; i++) {
                const next = (cur instanceof CORE.$handler)
                    ? ((await cur.$context) || (await cur.parent))
                    : await cur.parent;
                if (!next || next === cur || this._isRootNode(next))
                    break;
                cur = next;
            }
            if (cur === item)
                return;
            item = cur;
        }
        this.expandedItem = item;
        this.$render?.();
    }
}
