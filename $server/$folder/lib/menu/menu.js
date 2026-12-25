export default {
    imports: '~/lib//tree',
    template: /*html*/`
        <style>
            :host {
                border: none;
                max-height: 100% !important;
                overflow: hidden;
                @apply --vertical;
                @apply --content;
                min-width: 200px;
                .tools-list{
                    @apply --vertical;
                    padding: 4px;
                    gap: 1px;

                    .tool{
                        @apply --horizontal;
                        @apply --no-flex;
                        align-items: center;
                        gap: 8px;
                        font-size: 13px;
                        padding: 5px 10px;
                        border-radius: var(--radius-xs, 3px);
                        cursor: pointer;
                        user-select: none;
                    }
                    .tool:hover:not([disabled]){
                        background: var(--accent-soft);
                        color: var(--accent-color);
                    }
                    .tool[disabled]{
                        opacity: 0.42;
                        pointer-events: none;
                    }
                    .tool-shortcut{
                        margin-left: auto;
                        padding-left: 16px;
                        font-size: 11px;
                        color: var(--muted-color);
                    }
                }
            }
            .menu-loading {
                @apply --horizontal;
                align-items: center;
                gap: 8px;
                padding: 10px 12px;
                font-size: 13px;
                color: var(--muted-color);
            }
        </style>
        <div ~if="showTools" class="tools-list">
            <div ~for="tools" :disabled="Boolean($for.item.disabled)" @pointerdown.stop.prevent="executeTool($for.item, $event)" class="tool">
                <oda-icon :icon="$for.item.icon" icon-size="18"></oda-icon>
                <div>{{$for.item.label}}</div>
                <span class="tool-shortcut" ~if="$for.item.shortcut">{{$for.item.shortcut}}</span>
            </div>
        </div>
        <div ~if="showHandlers && !handlersRoot && _loadingHandlers" class="menu-loading">
            <oda-icon icon="spinners:3-dots-bounce" icon-size="16"></oda-icon>
            <span>Загрузка…</span>
        </div>
        <item-tree ~if="showHandlers" handler-menu hide-files @resize :hide-tops :hide-roots :prefetch-deep="0" expander-order="1" :expand-depth="expandDepth" :$item="handlersRoot"></item-tree>
    `,
    get $context(){
        return this.$item
    },
    hideRoots: 1,
    hideTops: 1,
    /** Авто-раскрытие только трёх уровней: «Формы»/страницы, их прямые дочерние группы и следующий уровень; глубже — вручную. */
    expandDepth: 2,
    path: '',
    customTools: null,
    mode: {
        $def: 'handlers',
        $list: ['tools', 'handlers', 'both']
    },
    get showTools() {
        return ['tools', 'both'].includes(this.mode);
    },
    get showHandlers() {
        return ['handlers', 'both'].includes(this.mode);
    },
    _loadingHandlers: false,
    handlersRoot: null,
    $item: {
        $def: null,
        set(n) {
            this._loadHandlersRoot(n);
        }
    },
    attached() {
        if (this.$item && !this.handlersRoot && !this._loadingHandlers)
            this._loadHandlersRoot(this.$item);
    },
    async _loadHandlersRoot($item = this.$item) {
        if (!$item) {
            this.handlersRoot = null;
            return;
        }
        const seq = (this._handlersSeq = (this._handlersSeq || 0) + 1);
        this._loadingHandlers = true;
        const stampContext = (node, depth = 0) => {
            if (!node || typeof node !== 'object')
                return node;
            node.$context = $item;
            if (depth >= 2 && node.type !== '$handler' && Array.isArray(node.items) && node.items.length)
                node.isHandlerGroup = true;
            if (Array.isArray(node.items)) {
                node.items = node.items
                    .filter(ch => {
                        if (!ch)
                            return false;
                        if (ch.DATA?.hidden === true || (ch.type === '$handler' && ch.hidden === true))
                            return false;
                        return true;
                    })
                    .map(ch => stampContext(ch, depth + 1))
                    .filter(ch => !(ch.type !== '$handler' && (!Array.isArray(ch.items) || !ch.items.length)));
            }
            return node;
        };
        try {
            // роль должна быть известна до запроса: без неё фильтр по роли не сработает
            await Promise.resolve($item.ensureRole?.());
            const root = await $item.fetch('handlers', { path: this.path });
            if (seq !== this._handlersSeq)
                return;
            const stamped = stampContext(root);
            this.handlersRoot = this._normalizeMenuRoot(stamped);
            const tree = this.$?.('item-tree');
            if (tree && tree.$item !== stamped)
                tree.$item = stamped;
            this.async?.(() => this.parentElement?.layout?.(true), 30);
        }
        finally {
            if (seq === this._handlersSeq)
                this._loadingHandlers = false;
        }
    },
    /**
     * Скрывает текстовые категории methods/pages (их строки не показываем), поднимая их
     * содержимое в один список: между блоками категорий остаётся только внешний разделитель.
     * В блоке pages `explorer` всегда первый, «Формы» — всегда последними.
     * Верхние пункты и их прямые дочерние группы раскрыты (видны 3 уровня), следующий уровень свёрнут.
     */
    _normalizeMenuRoot(root) {
        if (!root || !Array.isArray(root.items))
            return root;
        const flat = [];
        let hadBlock = false;
        for (const category of root.items) {
            const isCategoryFolder = category && category.type === '$folder'
                && Array.isArray(category.items)
                && (category.id === 'methods' || category.id === 'pages');
            if (!isCategoryFolder) {
                flat.push(category);
                if (Array.isArray(category?.items) && category.items.length)
                    hadBlock = true;
                continue;
            }
            const kids = category.items.filter(Boolean);
            if (!kids.length)
                continue;
            if (category.id === 'pages') {
                const explorerIdx = kids.findIndex(k => k && k.id === 'explorer');
                if (explorerIdx > 0)
                    kids.unshift(...kids.splice(explorerIdx, 1));
                const formIdx = kids.findIndex(k => k && k.id === 'form');
                if (formIdx >= 0 && formIdx !== kids.length - 1)
                    kids.push(...kids.splice(formIdx, 1));
            }
            if (hadBlock)
                kids[0].__menuCategoryDivider = true;
            flat.push(...kids);
            hadBlock = true;
        }
        for (const node of flat) {
            if (!node || !Array.isArray(node.items) || !node.items.length)
                continue;
            node.expanded = true;
            for (const child of node.items) {
                if (!child || !Array.isArray(child.items) || !child.items.length)
                    continue;
                child.expanded = true;
                for (const grand of child.items) {
                    if (grand && Array.isArray(grand.items) && grand.items.length)
                        grand.expanded = false;
                }
            }
        }
        root.items = flat;
        return root;
    },
    get tools(){
        return this.customTools || this.$item?.tools || [];
    },
    executeTool(tool, e) {
        if (!tool || tool.disabled)
            return;
        e?.stopPropagation?.();
        this.parentElement?.close?.('ok');
        this.fire('close');
        tool.execute?.();
    }
}
