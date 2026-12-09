/**
 * oda-table-cell — базовая ячейка: инструменты таблицы (рамка: границы, отступы, обрезка,
 * контур фокуса) и место под контролл для отображения/редактирования данных.
 * oda-table-cell-tree — наследник для колонки дерева: спейсер уровня, маркер раскрытия,
 * заглушка той же ширины (позже — чекбокс селекта и счётчик детей).
 *
 * Данные (`row`, `column`, `table`) приходят биндингами из строки (`row.js`); компонент в чужие
 * `$for`-контексты не заглядывает. Свою разметку наследник вставляет через `extends: 'this, …'`:
 * кадр и место контролла берутся у базы, дублирования нет.
 *
 * Редактор подбирает сама ячейка (`editorTag`: ячейка → строка → колонка → таблица);
 * запись — одна точка `setCellValue` (дескриптор строки или данные через `column.setValueOf`);
 * фокус внутри переключает направление (без фокуса — только из источника, с фокусом — только ввод).
 * Выравнивание и формат значения ячейка не решает — это поведение контролла (этапы 10–11).
 * Нет редактора — контролл по типу поля (карта формы; у колонки/строки с `readonly` — только
 * чтение, иначе правится); нет типа — текст. Изменение данных сообщает событие `cell-changed`.
 */
import '/oda/components/structure/controls.js';
import { CONTROLS, controlOf } from '/oda/components/structure/controls-map.js';
import { raw } from '/oda/components/table/lib/model.js';

/** Кадр ячейки — общий для базовой и для ячейки дерева (один источник, без дублирования). */
const FRAME = /*html*/`
    <style>
        :host {
            @apply --horizontal;
            align-items: center;
            box-sizing: border-box;
            min-width: 0;
            min-height: 24px;
            overflow: hidden;
            padding: 2px 8px;
            font-size: 12.5px;
            line-height: 1.3;
            border-right: 1px solid var(--subtle-border);
            border-bottom: 1px solid var(--subtle-border);
            /* Поверхность строки (зебра/выделение): строка задаёт наследуемые переменные,
               ячейка непрозрачна и красит фон сама — фон на :host строки перекрыт ячейками. */
            background-color: var(--row-surface, var(--content-background));
            color: var(--row-color, var(--content-color));
        }
        /* Последняя ячейка — без правой линии, как последняя ячейка шапки: иначе ширины
           колонок расходятся на доли пикселя и сетка «дрейфует». */
        :host([last]) {
            border-right: none;
        }
        :host([sticky-left]) {
            position: sticky;
            left: 0;
            z-index: 1;
            box-shadow: 1px 0 0 var(--border-color);
        }
        :host([sticky-right]) {
            position: sticky;
            right: 0;
            z-index: 1;
            border-left: 1px solid var(--subtle-border);
            box-shadow: -1px 0 0 var(--border-color);
        }
        :host(:focus) {
            @apply --focus-ring;
        }
        :host([disabled]) {
            @apply --disabled;
        }
        /* Место контролла: редактор или контролл по типу поля (только чтение). */
        .control {
            @apply --flex;
            @apply --horizontal;
            align-items: center;
            min-width: 0;
        }
        .view {
            @apply --flex;
            min-width: 0;
        }
        /* Пока контролла нет — текст; обрезка внутри своей колонки. */
        .text {
            @apply --flex;
            display: block;
            min-width: 0;
            overflow: hidden;
            text-overflow: ellipsis;
            white-space: nowrap;
        }
        .text[group-col] {
            color: var(--row-color, light-dark(#6b21a8, #c084fc));
            cursor: pointer;
        }
        .text[group-col]:hover {
            text-decoration: underline;
        }
        .text[link-col] {
            color: var(--row-color, var(--accent-color));
            text-decoration: underline;
            cursor: pointer;
        }
        .text[num-col] {
            text-align: right;
            font-variant-numeric: tabular-nums;
        }
    </style>`;

ODA({
    is: 'oda-table-cell',
    template: /*html*/`${FRAME}
        <!-- ввод слушаем на обёртке: слушатель на теге с ~if/~is теряется при перештамповке (pitfalls §43);
             value-changed контролла composed и всплывает сюда сам -->
        <div class="control" @focusin="onFocusIn()" @focusout="onFocusOut()" @keydown="onKeyDown($event)" @click="onCellClick($event)" @value-changed="onControlInput($event)">
            <span class="text" ~if="!mediatorTag && !controlTag" :group-col="Boolean(column?.field?.isGroupCol && text)" :link-col="Boolean(column?.field?.isLinkCol && text)" :num-col="isNumericCol" @click="onTextClick($event)">{{text}}</span>
            <div ~is="mediatorTag" ~if="mediatorTag" :row :column :table></div>
            <div ~is="controlTag" ~if="controlTag" class="view" borderless dense :field="column.field" :value="valueFor($this)" :readonly="readonly"></div>
        </div>
    `,
    $public: {
        /** строка слоя (ViewRow) — приходит биндингом `:row` от строки-хозяина */
        row: {},
        /** дескриптор колонки — приходит биндингом `:column` */
        column: {},
        /** таблица-хозяин — для редактора по умолчанию (`defaultEditor`) */
        table: {},
        /** последняя ячейка строки: правая линия не рисуется (у шапки то же — по `start + colSpan === N`;
            при хвосте `@filler` последняя ячейка краем сетки не считается) */
        last: {
            $def: false,
            $attr: true
        },
        stickyLeft: {
            $def: false,
            $attr: true
        },
        stickyRight: {
            $def: false,
            $attr: true
        },
        /** линии между колонками — состояние берём у строки-хозяина */
        colLines: {
            $def: false,
            $attr: true
        },
        /** линии между строками */
        rowLines: {
            $def: false,
            $attr: true
        },
        /** признак «не править»: колонка или строка; считает строка-хозяин; запрещает запись и делает контролл ячейки read-only */
        readonly: {
            $def: false,
            $attr: true
        },
        /** экспандер не работает: дерево раскрыто виртуально активным фильтром */
        expanderDisabled: {
            $def: false,
            $attr: true
        }
    },
    // Служебное состояние — НЕ в `$public`: рендер отражает каждый публичный проп в атрибут,
    // а `attributeChangedCallback` без `$type` возвращает его строкой (true → '' → null):
    // значение «меняется», `notify` стреляет `value-changed` — вечная петля (см. pitfalls §37)
    /** фокус внутри контролла: входящие события без фокуса отбрасываются */
    editing: false,
    /**
     * Редактор ячейки — только ИМЯ тега, по четырём источникам (по приоритету):
     * ячейка → строка → колонка (`column.editor`) → таблица (`defaultEditor`).
     * Редактор — только по имени тега (роутер property-grid); без него ячейка
     * показывает контролл по типу поля (`fieldTag`). Нет имени и типа — текст.
     */
    get editorTag() {
        const tag = this.cellEditor
            ?? this.row?.data?.editor
            ?? this.column?.editor
            ?? this.table?.defaultEditor;
        // мусор вместо тега (не строка без дефиса — не кастомный элемент) — не редактор
        return (typeof tag === 'string' && tag.includes('-')) ? tag : undefined;
    },
    /**
     * Редактор-посредник: тег без публичного `value` (роутер property-grid) — ему идут `row/column/table`,
     * значение он читает сам; примитивные привязки на нём недопустимы (pitfalls §38). Тег, ещё не
     * определённый как компонент, посредником не считается.
     */
    get mediatorTag() {
        const ctor = this.editorTag && customElements.get(this.editorTag);
        return ctor && !('value' in ctor.prototype) ? this.editorTag : undefined;
    },
    /**
     * Контролл со значением: редактор по имени с публичным `value` (`defaultEditor`/колонка/строка)
     * или контролл по типу поля (`fieldTag`). Ячейка отдаёт ему `field`, `value` и `readonly`;
     * правка возвращается событием `value-changed` (только при фокусе внутри).
     */
    get controlTag() {
        const tag = this.editorTag ?? this.fieldTag;
        return tag && tag !== this.mediatorTag ? tag : undefined;
    },
    /** редактор, заданный самой ячейкой (крючок; сейчас нет, правило станет общим на этапе 10) */
    get cellEditor() {
        return undefined;
    },
    /**
     * Контролл по типу поля (та же карта, что у формы): им и правят, и показывают. Правка идёт
     * через `setCellValue`; у колонки/строки с `readonly` тот же контролл рисуется только для чтения
     * (`:readonly="readonly"`). Нет типа и `control` — текст; `Table` — текстом (вложенная таблица
     * в ячейке не выводится). Редактор по имени (`editorTag`) приоритетнее.
     */
    get fieldTag() {
        const field = this.column?.field;
        const isCatalogLink = Boolean(field?.catalog && String(field.type || '').toLowerCase() === 'link');
        if (this.readonly && !isCatalogLink)
            return undefined;
        if (!field || (!field.type && !field.control) || field.type === 'Table')
            return undefined;
        if (String(field.type).toLowerCase() === 'text' && !field.control)
            return 'oda-text-input';
        return controlOf(CONTROLS, field);
    },
    get isNumericCol() {
        const t = String(this.column?.field?.type || '').toLowerCase();
        return t === 'number' || t === 'money' || t === 'integer';
    },
    onTextClick(e) {
        const field = this.column?.field;
        if (!field || !this.text)
            return;
        if (field.isLinkCol || field.isGroupCol) {
            e?.stopPropagation?.();
            const rowData = raw(this.row)?.data ?? this.row?.data;
            const link = rowData?._links?.[field.id] || null;
            this.fire('cell-link-click', {
                row: rowData,
                column: this.column,
                fieldId: field.id,
                link,
            });
        }
    },
    /**
     * Запись значения ячейки — одна точка (ввод контролла и редактора идёт сюда):
     * - строка-дескриптор (настройки: `row.data.apply`) пишет себя сама — это её путь, он первый;
     * - обычная строка — в данные потребителя через `column.setValueOf` (путь по `id` предков и
     *   `valueKey`); `readonly` колонки/строки запрещает запись; то же значение — не пишется.
     * Пишем в **исходный** объект потребителя: `row.data` через прокси строки — снимок (Reactor строит
     * его по `$def` копией, запись в него не доходит до данных), исходный лежит в сырой обёртке
     * (`raw(row).data`). Исходный объект не реактивен, поэтому после записи сбрасывается снимок
     * `row.data` — слои (фильтр, сортировка) и ячейки читают свежие значения, — и стреляет
     * `cell-changed`: `detail.value = {row, column, value}`, `row` — объект данных потребителя,
     * `column` — колонка (ViewColumn).
     */
    setCellValue(v) {
        const row = raw(this.row);
        const data = row?.data;
        if (typeof data?.apply === 'function') {
            data.apply(v);
            return;
        }
        if (this.readonly || Object.is(this.value, v))
            return;
        if (!this.column?.setValueOf?.(data, v))
            return;
        globalThis.Reactor.invalidate(row, 'data');
        this.fire('cell-changed', { row: data, column: this.column, value: v });
    },
    /**
     * Значение для контролла: то, что он уже держит, если оно совпадает со значением ячейки с точностью
     * до типа (`'30'` и `30`), иначе — значение ячейки. Контролл с конвертером типа (редактор `String`
     * на числе) превращает `30` в `'30'`, и привязка `:value` каждый раз видит «расхождение»: запись →
     * `value-changed` → рендер → снова запись — вечный круг (pitfalls §37).
     */
    valueFor(control) {
        const value = this.value;
        const held = control?.value;
        const same = value !== undefined && value !== null && held !== undefined && held !== null
            && String(held) === String(value);
        return same ? held : value;
    },
    /** живое значение из источника */
    get liveValue() {
        return this.value;
    },
    get isEditable() {
        if (this.readonly || this.row?.isGroup || !this.controlTag)
            return false;
        const f = this.column?.field;
        if (f?.readonly || f?.disabled)
            return false;
        const ctrl = this.$?.('.view');
        if (ctrl && (ctrl.disabled || ctrl.readonly || ctrl.isReadonly))
            return false;
        return true;
    },
    focusControl(selectText = false) {
        if (!this.isEditable)
            return false;
        this.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
        const ctrl = this.$?.('.view');
        if (!ctrl)
            return false;
        if (typeof ctrl.focus === 'function')
            ctrl.focus();
        if (selectText) {
            requestAnimationFrame(() => {
                const inp = ctrl.$?.('input.control, input[type="text"], input[type="number"], input:not([type="checkbox"]):not([type="radio"])')
                    || (ctrl.__shadowRoot__ || ctrl.shadowRoot)?.querySelector?.('input.control, input[type="text"], input[type="number"], input:not([type="checkbox"]):not([type="radio"])')
                    || ctrl.querySelector?.('input');
                if (inp && typeof inp.select === 'function') {
                    try { inp.select(); } catch { /* ignore */ }
                }
            });
        }
        return true;
    },
    onCellClick(e) {
        if (!this.isEditable)
            return;
        const path = e?.composedPath?.() || [];
        const clickedInsideInput = path.some(el => el?.tagName === 'INPUT' || el?.tagName === 'SELECT' || el?.tagName === 'TEXTAREA' || el?.tagName === 'ODA-BUTTON');
        if (!clickedInsideInput)
            this.focusControl(false);
    },
    onKeyDown(e) {
        if (!e || e.ctrlKey || e.altKey || e.metaKey)
            return;
        if (e.key === 'Tab') {
            const step = e.shiftKey ? -1 : 1;
            if (this.table?.navigateCell?.(this, step)) {
                e.preventDefault();
                e.stopPropagation();
            }
            return;
        }
        if (e.key === 'Enter' && !e.shiftKey) {
            const targetEl = e.composedPath?.()?.[0];
            if (targetEl?.tagName === 'TEXTAREA' || targetEl?.tagName === 'BUTTON' || targetEl?.tagName === 'ODA-BUTTON')
                return;
            const ctrl = this.$?.('.view');
            if (ctrl?.$?.(':popover-open') || (ctrl?.__shadowRoot__ || ctrl?.shadowRoot)?.querySelector?.(':popover-open'))
                return;
            if (this.table?.navigateCell?.(this, 1)) {
                e.preventDefault();
                e.stopPropagation();
            }
        }
    },
    onFocusIn() {
        this.editing = true;
        if (this.table?.allowFocus && this.row && !this.row.isGroup) {
            for (const node of this.table.items ?? []) {
                if (node.focused)
                    node.focused = false;
            }
            this.row.focused = true;
            this.table.focusedRow = raw(this.row.data);
        }
    },
    onFocusOut() {
        this.editing = false;
    },
    /** ввод из контролла — только при фокусе (программные проталкивания отбрасываем) */
    onControlInput(e) {
        if (!this.editing)
            return;
        this.setCellValue(e?.detail?.value);
    },
    /** значение ячейки: значение узла по ключу колонки (учитывает `valueKey` и путь по id предков) */
    get value() {
        return this.column?.valueOf?.(this.row?.data);
    },
    /** текст значения: пустое — пустая строка; объект — метка/имя; числа/суммы — форматированно */
    get text() {
        const value = this.value;
        if (value === undefined || value === null || value === '')
            return '';
        if (typeof value === 'object')
            return value.label ?? value.name ?? '';
        const f = this.column?.field;
        if (f?.formatMoney && Number.isFinite(Number(value))) {
            return Number(value).toLocaleString('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        }
        return String(value);
    }
});

ODA({
    is: 'oda-table-cell-tree',
    // `this` первым: разметка наследника идёт до кадра и места контролла базы.
    extends: 'this, oda-table-cell',
    imports: 'oda//icon',
    template: /*html*/`
        <style>
            /* Спейсер уровня и маркер — внутри ячейки, ширину колонки не меняют. */
            .indent {
                @apply --no-flex;
                display: block;
            }
            .marker,
            .marker-gap {
                @apply --no-flex;
                display: block;
                width: var(--space-xl);
            }
            .marker {
                cursor: pointer;
            }
            .marker.disabled {
                cursor: default;
                @apply --disabled;
            }
        </style>
        <span class="indent" ~style="{width: indentWidth}"></span><oda-icon ~if="showMarker" class="marker" ~class="{disabled: expanderDisabled}" icon="icons:chevron-right" :rotate="row?.expanded ? 90 : 0" @click.stop="requestToggle()"></oda-icon><span ~if="showGap" class="marker-gap"></span>
    `,
    /** отступ по уровню: только у вложенных строк */
    get indentWidth() {
        const level = this.row?.level ?? 0;
        return level ? `calc(var(--space-l) * ${level})` : '';
    },
    /** маркер — только там, где дети могут быть (`allowExpand`, без сборки детей) */
    get showMarker() {
        return !!this.row?.allowExpand && !this.row?.isGroup;
    },
    /** заглушка той же ширины — у строк без детей: текст начинается на одной оси */
    get showGap() {
        return !this.row?.allowExpand && !this.row?.isGroup;
    },
    /** раскрытие меняет строка: пишем её реактивное поле через прокси; при активном фильтре — нельзя */
    requestToggle() {
        if (this.row && !this.expanderDisabled)
            this.row.expanded = !this.row.expanded;
    }
});
