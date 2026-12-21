/**
 * work-collapsible — общий сворачиваемый контейнер для превью в ленте чата.
 * Ограничивает высоту контента (по умолчанию 240px), при переполнении показывает
 * градиентное затухание и кнопку «Показать больше…» / «Свернуть».
 * В полновысотном режиме (`disabled`) контент не ограничивается и кнопка не выводится.
 */
if (typeof ODA !== 'undefined' && typeof customElements !== 'undefined' && !customElements.get('work-collapsible')) {
ODA({
    is: 'work-collapsible',
    template: /*html*/`
        <style>
            :host {
                display: flex;
                flex-direction: column;
                min-width: 0;
                min-height: 0;
            }
            .viewport {
                position: relative;
                min-width: 0;
                min-height: 0;
            }
            .viewport.collapsed {
                max-height: var(--collapsible-max, 240px);
                overflow: hidden;
            }
            .content {
                display: flow-root;
                min-width: 0;
            }
            .fade {
                position: absolute;
                left: 0;
                right: 0;
                bottom: 0;
                height: 64px;
                pointer-events: none;
                background: linear-gradient(to bottom, transparent, var(--collapsible-fade-bg, var(--content-background, #ffffff)));
            }
            .controls {
                display: flex;
                justify-content: center;
                padding: 2px 0 4px;
                flex-shrink: 0;
            }
            .more-btn {
                border: none;
                background: transparent;
                color: var(--accent-color, #4f46e5);
                font: inherit;
                font-size: 12px;
                font-weight: 600;
                line-height: 1.4;
                padding: 3px 10px;
                border-radius: 999px;
                cursor: pointer;
            }
            .more-btn:hover {
                background: color-mix(in srgb, var(--accent-color, #4f46e5) 10%, transparent);
            }
        </style>
        <div class="viewport" ~class="{collapsed: !disabled && overflowing && !expanded}" ~style="{'--collapsible-max': (Number(maxHeight) || 240) + 'px'}">
            <div class="content"><slot></slot></div>
            <div class="fade" ~if="!disabled && overflowing && !expanded"></div>
        </div>
        <div class="controls" ~if="!disabled && overflowing">
            <button type="button" class="more-btn" @tap.stop="toggle($event)">{{expanded ? 'Свернуть' : 'Показать больше…'}}</button>
        </div>
    `,
    maxHeight: {
        $def: 240,
        set(n) {
            this.async(() => this._measure(), 0);
        },
    },
    disabled: {
        $def: false,
        set(n) {
            this.async(() => this._measure(), 0);
        },
    },
    expanded: false,
    overflowing: false,
    _slotBound: false,
    attached() {
        this.async(() => this._observeContent(), 0);
    },
    detached() {
        this._ro?.disconnect();
        this._ro = null;
        this._slotBound = false;
    },
    _observeContent() {
        if (!this.isConnected)
            return;
        this._ro ??= new ResizeObserver(() => this._measure());
        this._ro.disconnect();
        const content = this.$('.content');
        if (content)
            this._ro.observe(content);
        for (const el of this.children || [])
            this._ro.observe(el);
        const slot = this.$('slot');
        if (slot && !this._slotBound) {
            this._slotBound = true;
            slot.addEventListener('slotchange', () => this._observeContent());
        }
        this._measure();
    },
    _measure() {
        if (!this.isConnected)
            return;
        const content = this.$('.content');
        if (!content)
            return;
        const max = Number(this.maxHeight) > 0 ? Number(this.maxHeight) : 240;
        const full = Math.ceil(content.getBoundingClientRect().height || 0);
        const overflowing = !this.disabled && full > max + 1;
        if (Boolean(this.overflowing) !== overflowing)
            this.overflowing = overflowing;
        if (!overflowing && this.expanded)
            this.expanded = false;
    },
    toggle(e) {
        e?.stopPropagation?.();
        const next = !this.expanded;
        this.expanded = next;
        if (!next)
            this.fire('collapsible-collapse', { expanded: false });
    },
});
}
