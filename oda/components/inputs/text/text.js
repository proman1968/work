/**
 * oda-text-input — строчный ввод текста на нативном input: text, password (с показом), email, url, tel, search.
 * Тип — inputType, иначе field.type (если это один из типов текста), иначе text.
 * При наличии list (массив, строка с | / ; / , или объект) или field.list включает выпадающий список выбора (dropdown).
 */
import { normalizeOptions } from '/oda/components/inputs/input/input.js';

const TEXT_TYPES = ['text', 'password', 'email', 'url', 'tel', 'search'];

/** адрес электронной почты — выражение из спецификации HTML (то же, что у нативного type=email) */
const EMAIL = /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/;

/** скомпилированные pattern (атрибут pattern сопоставляется со всем значением, как у нативного input) */
const PATTERNS = new Map();
function patternOf(pattern) {
    if (!PATTERNS.has(pattern)) {
        let re;
        // нативный input компилирует pattern с флагом v, при ошибке — игнорирует его; запасной вариант — u
        for (const flags of ['v', 'u']) {
            try {
                re = new RegExp('^(?:' + pattern + ')$', flags);
                break;
            }
            catch { }
        }
        PATTERNS.set(pattern, re);
    }
    return PATTERNS.get(pattern);
}

ODA({
    is: 'oda-text-input',
    imports: 'oda//input.js, oda//button.js, oda//icon.js',
    extends: 'oda-input',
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
        </style>
        <input class="control" part="control"
            :type="nativeType" :value="value ?? ''" :placeholder="placeholderText"
            :data-secret="(textType === 'password' || field?.isSecret || field?.secret) ? 'true' : null"
            :readonly="isReadonly" :disabled :required="isRequired"
            :minlength="field?.minLength" :maxlength="field?.maxLength" :pattern="pattern || field?.pattern"
            :autocomplete="effectiveAutocomplete" :inputmode="inputMode"
            @input="onTextInput($this.value)" @keydown="onTextKey($event)">
        <oda-button ~if="textType === 'password'" class="affix" :icon="revealed ? 'icons:visibility-off' : 'icons:visibility'" :icon-size
            title="Показать / скрыть" @tap.stop="revealed = !revealed"></oda-button>
        <oda-button ~if="clearable && !isEmpty && !isReadonly" class="affix" icon="icons:close" :icon-size title="Очистить" @tap.stop="value = ''"></oda-button>
        <oda-button ~if="listOptions.length && !isReadonly && !disabled" class="affix dd-toggle" ~class="{ open: menuOpen }"
            icon="icons:arrow-drop-down" :icon-size="18" title="Выбрать из списка"
            @down.prevent.stop @tap.stop="toggleMenu()"></oda-button>
        <div ~if="listOptions.length" class="dd-menu" popover="auto" @toggle="onPopoverToggle($event)">
            <div ~for="listOptions" style="display: contents">
                <div class="dd-item"
                    ~class="{ selected: isSelectedOption($for.item), active: $for.index === activeIndex, disabled: !!$for.item.disabled }"
                    @pointerdown.prevent="pickOption($for.item)">
                    <oda-icon ~if="$for.item.icon" :icon="$for.item.icon" :icon-size="16"></oda-icon>
                    <span class="dd-label">{{$for.item.label}}</span>
                    <oda-icon ~if="isSelectedOption($for.item)" icon="icons:check" :icon-size="14"></oda-icon>
                </div>
            </div>
        </div>
    `,
    $public: {
        // без $def: пустое значение — undefined (как в данных); $def: '' вечно спорил
        // с привязкой и давал цикл запись→нотификация→рендер (см. pitfalls §21)
        value: {
            $type: String
        },
        /** text | password | email | url | tel | search; пусто — по field.type */
        inputType: '',
        pattern: '',
        autocomplete: 'off',
        /** кнопка очистки */
        clearable: false,
        /** список вариантов (массив, строка с | / ; / , или объект) — включает выпадающий выбор */
        list: undefined
    },
    revealed: false,
    menuOpen: false,
    activeIndex: -1,
    get listOptions() {
        return normalizeOptions(this.list ?? this.field?.list ?? this.field?.items ?? this.field?.options);
    },
    isSelectedOption(o) {
        return !this.isEmpty && o && String(o.value) === String(this.value);
    },
    onTextInput(v) {
        this.value = v;
    },
    toggleMenu() {
        if (this.menuOpen)
            this.closeMenu();
        else
            this.openMenu();
    },
    openMenu() {
        if (this.isReadonly || this.disabled || !this.listOptions.length)
            return;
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
        this.activeIndex = this.listOptions.findIndex(o => this.isSelectedOption(o));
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
        this.menuOpen = e?.newState === 'open';
        if (!this.menuOpen)
            this.activeIndex = -1;
    },
    pickOption(o) {
        if (!o || o.disabled)
            return;
        this.value = String(o.value ?? '');
        this.closeMenu();
        this.focus();
    },
    onTextKey(e) {
        if (this.isReadonly || this.disabled || !this.listOptions.length)
            return;
        if (e.key === 'ArrowDown') {
            e.preventDefault();
            if (!this.menuOpen)
                this.openMenu();
            else
                this.activeIndex = (this.activeIndex + 1) % this.listOptions.length;
        }
        else if (e.key === 'ArrowUp' && this.menuOpen) {
            e.preventDefault();
            this.activeIndex = (this.activeIndex - 1 + this.listOptions.length) % this.listOptions.length;
        }
        else if (e.key === 'Enter' && this.menuOpen && this.activeIndex >= 0) {
            const item = this.listOptions[this.activeIndex];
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
    get textType() {
        const t = String(this.inputType || this.field?.type || 'text').toLowerCase();
        return TEXT_TYPES.includes(t) ? t : 'text';
    },
    get nativeType() {
        return this.textType === 'password' && this.revealed ? 'text' : this.textType;
    },
    /** Для парольных полей браузер игнорирует autocomplete="off" и подставляет сохранённые логин/пароль сайта; new-password отключает такое автозаполнение. */
    get effectiveAutocomplete() {
        const a = this.autocomplete;
        return (this.textType === 'password' && (!a || a === 'off')) ? 'new-password' : a;
    },
    get inputMode() {
        return { email: 'email', url: 'url', tel: 'tel', search: 'search' }[this.textType] ?? 'text';
    },
    get validationErrors() {
        return this.formatMessage ? [this.formatMessage] : [];
    },
    /**
     * Проверка формата (email, url, pattern) по правилам нативного input, но без создания DOM
     * и с русским текстом (нативное сообщение зависит от языка браузера). Пустое значение сюда не доходит.
     */
    get formatMessage() {
        const text = this.value ?? '';
        if (this.textType === 'email' && !EMAIL.test(text))
            return 'Введите адрес электронной почты';
        if (this.textType === 'url' && !URL.canParse(text))
            return 'Введите адрес в виде URL (например, https://example.com)';
        const pattern = this.pattern || this.field?.pattern;
        // нерабочий pattern нативный input игнорирует — игнорируем и мы
        const re = pattern && patternOf(pattern);
        if (re && !re.test(text))
            return 'Значение не соответствует формату';
        return '';
    }
});
