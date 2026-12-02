/**
 * oda-combobox-input — ввод с выпадающим списком вариантов (dropdown + свободный/фильтруемый ввод).
 * Варианты из items / list / field.items / field.list / field.options.
 * Текст совпал с подписью варианта — value = значение варианта; иначе value = текст (allowOther) или ошибка.
 */

ODA({
    is: 'oda-combobox-input',
    imports: 'oda//input.js, oda//button.js, oda//icon.js',
    extends: 'oda-options-input',
    template: /*html*/`
        <style>
            .dd-toggle {
                cursor: pointer;
                transition: transform .15s ease;
            }
            .dd-toggle.open {
                transform: rotate(180deg);
            }
            .dd-menu {
                margin: 0;
                padding: 4px;
                border: 1px solid var(--subtle-border, var(--border-color, #d0d7de));
                border-radius: var(--radius-s, 8px);
                background: var(--content-background, #fff);
                color: var(--content-color, inherit);
                box-shadow: var(--elevation-3, 0 8px 24px rgba(0, 0, 0, .14));
                box-sizing: border-box;
                overflow-y: auto;
                max-height: 260px;
                font: inherit;
            }
            .dd-menu:popover-open {
                display: flex;
                flex-direction: column;
                gap: 2px;
            }
            .dd-item {
                display: flex;
                align-items: center;
                gap: 8px;
                padding: 6px 10px;
                border-radius: var(--radius-xs, 6px);
                cursor: pointer;
                min-width: 0;
                user-select: none;
            }
            .dd-item:hover,
            .dd-item.active {
                background: var(--subtle-background, rgba(0, 0, 0, .05));
            }
            .dd-item.selected {
                background: var(--accent-soft, rgba(37, 99, 235, .12));
                color: var(--accent-color, inherit);
                font-weight: 600;
            }
            .dd-item.disabled {
                opacity: .45;
                pointer-events: none;
            }
            .dd-label {
                flex: 1 1 auto;
                min-width: 0;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }
            .dd-desc {
                font-size: smaller;
                opacity: .65;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }
            .dd-empty {
                padding: 8px 10px;
                font-size: smaller;
                opacity: .65;
            }
        </style>
        <input class="control" part="control" :value="text" :placeholder="placeholderText"
            :readonly="isReadonly" :disabled :required="isRequired"
            @input="onInput($this.value)" @keydown="onKey($event)">
        <oda-button ~if="!isEmpty && !isReadonly && !disabled" class="affix" icon="icons:close" :icon-size="14" title="Очистить" @tap.stop="clearValue()"></oda-button>
        <oda-button ~if="options.length && !isReadonly && !disabled" class="affix dd-toggle" ~class="{ open: menuOpen }"
            icon="icons:arrow-drop-down" :icon-size="18" title="Выбрать из списка"
            @down.prevent.stop @tap.stop="toggleMenu()"></oda-button>
        <div class="dd-menu" popover="auto" @toggle="onPopoverToggle($event)">
            <div ~for="visibleOptions" style="display: contents">
                <div class="dd-item"
                    ~class="{ selected: isSelectedOption($for.item), active: $for.index === activeIndex, disabled: !!$for.item.disabled }"
                    @pointerdown.prevent="pickOption($for.item)">
                    <oda-icon ~if="$for.item.icon" :icon="$for.item.icon" :icon-size="16"></oda-icon>
                    <span class="dd-label">{{$for.item.label}}</span>
                    <span ~if="$for.item.description || $for.item.desc" class="dd-desc">{{$for.item.description || $for.item.desc}}</span>
                    <oda-icon ~if="isSelectedOption($for.item)" icon="icons:check" :icon-size="14"></oda-icon>
                </div>
            </div>
            <div ~if="!visibleOptions.length" class="dd-empty">Нет совпадений</div>
        </div>
    `,
    $public: {
        allowOther: true,
    },
    value: {
        $public: false
    },
    menuOpen: false,
    filterText: '',
    activeIndex: -1,
    /** подпись варианта для значения или само значение */
    get text() {
        return this.isEmpty ? '' : this.optionOf(this.value)?.label ?? String(this.value);
    },
    get visibleOptions() {
        const list = this.options || [];
        const q = String(this.filterText || '').trim().toLowerCase();
        if (!q)
            return list;
        const matched = list.filter(o =>
            String(o.label ?? '').toLowerCase().includes(q)
            || String(o.value ?? '').toLowerCase().includes(q)
        );
        return matched.length ? matched : list;
    },
    isSelectedOption(o) {
        return !this.isEmpty && o && String(o.value) === String(this.value);
    },
    enter(text) {
        const o = this.options.find(o => o.label === text);
        this.value = o ? o.value : text || undefined;
    },
    onInput(text) {
        this.filterText = text;
        this.enter(text);
        if (this.options.length && !this.menuOpen)
            this.openMenu(false);
    },
    clearValue() {
        this.filterText = '';
        this.enter('');
        this.closeMenu();
    },
    toggleMenu() {
        if (this.menuOpen)
            this.closeMenu();
        else
            this.openMenu(true);
    },
    openMenu(showAll = true) {
        if (this.isReadonly || this.disabled || !this.options.length)
            return;
        if (showAll)
            this.filterText = '';
        const menu = this.$('.dd-menu');
        if (!menu)
            return;
        const rect = this.getBoundingClientRect();
        const vw = window.innerWidth || 0;
        const vh = window.innerHeight || 0;
        const spaceBelow = vh - rect.bottom - 8;
        const spaceAbove = rect.top - 8;
        const maxH = Math.min(260, Math.max(120, Math.max(spaceBelow, spaceAbove)));
        const openUp = spaceBelow < 160 && spaceAbove > spaceBelow;
        menu.style.position = 'fixed';
        menu.style.left = Math.max(8, Math.min(rect.left, vw - Math.max(rect.width, 160) - 8)) + 'px';
        menu.style.width = Math.max(rect.width, 140) + 'px';
        menu.style.maxHeight = maxH + 'px';
        if (openUp) {
            menu.style.top = 'auto';
            menu.style.bottom = Math.max(8, vh - rect.top + 4) + 'px';
        }
        else {
            menu.style.bottom = 'auto';
            menu.style.top = Math.min(vh - 48, rect.bottom + 4) + 'px';
        }
        try {
            if (!menu.matches(':popover-open'))
                menu.showPopover?.();
        }
        catch { /* ignore */ }
        this.menuOpen = true;
        const curIdx = this.visibleOptions.findIndex(o => this.isSelectedOption(o));
        this.activeIndex = curIdx;
    },
    closeMenu() {
        const menu = this.$('.dd-menu');
        try {
            if (menu?.matches?.(':popover-open'))
                menu.hidePopover?.();
        }
        catch { /* ignore */ }
        this.menuOpen = false;
        this.activeIndex = -1;
    },
    onPopoverToggle(e) {
        const open = e?.newState === 'open';
        this.menuOpen = open;
        if (!open) {
            this.activeIndex = -1;
            this.filterText = '';
        }
    },
    pickOption(o) {
        if (!o || o.disabled)
            return;
        this.filterText = '';
        this.value = o.value;
        this.closeMenu();
        this.focus();
    },
    onKey(e) {
        if (this.isReadonly || this.disabled || !this.options.length)
            return;
        if (e.key === 'ArrowDown') {
            e.preventDefault();
            if (!this.menuOpen)
                this.openMenu(true);
            else if (this.visibleOptions.length)
                this.activeIndex = (this.activeIndex + 1) % this.visibleOptions.length;
        }
        else if (e.key === 'ArrowUp' && this.menuOpen && this.visibleOptions.length) {
            e.preventDefault();
            this.activeIndex = (this.activeIndex - 1 + this.visibleOptions.length) % this.visibleOptions.length;
        }
        else if (e.key === 'Enter' && this.menuOpen && this.activeIndex >= 0) {
            const item = this.visibleOptions[this.activeIndex];
            if (item && !item.disabled) {
                e.preventDefault();
                this.pickOption(item);
            }
        }
        else if (e.key === 'Escape' && this.menuOpen) {
            e.preventDefault();
            e.stopPropagation();
            this.closeMenu();
        }
    },
    get validationErrors() {
        return this.isOther && !this.allowOther ? ['Выберите значение из списка'] : [];
    }
});
