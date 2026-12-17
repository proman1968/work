export default {
    imports: '~/lib//node, ~/lib//role',
    template: /*html*/`
        <style>
            :host {
                justify-content: flex-start;
                @apply --horizontal;
                flex-wrap: wrap;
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
                ~if="$for.item?.path?.length>1"
                :icon-size
                :icon="get_icon($for.item)"
                class="no-flex"
                title="Go to parent"
                @down.stop
                @tap.stop="expand($for.item)"
            ></oda-icon>
        </div>
        <item-role no-flex ~if="showRole" :$item></item-role>
        <slot no-flex></slot>        
    `,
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
            if (n && this.deep > 0) {
                this.async(() => {
                    if (this.$item === n)
                        this.expand(n, this.deep);
                }, 200);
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
                if (!next || next === item || result.includes(next))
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
    async expand(item, deep = 100) {
        if (!item)
            return;
        const current = this.expandedItem || this.$item;
        if (item === current) {
            const type = item.type;
            let cur = item;
            let steps = deep;
            while (steps > 0 && cur && cur?.type === type) {
                const next = (cur instanceof CORE.$handler)
                    ? ((await cur.$context) || (await cur.parent))
                    : await cur.parent;
                if (!next || next === cur)
                    break;
                cur = next;
                steps--;
            }
            item = cur;
        }
        this.expandedItem = item;
        this.$render?.();
    }
}
