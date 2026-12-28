/**
 * oda-theme-settings — единая настройка темы интерфейса (режим + акцент).
 * Режим: светлая / тёмная / системная; акцент — курируемые пресеты (без произвольного цвета,
 * чтобы oklch-производные сохраняли гармонию).
 * Управляемый компонент: `value` ({mode,accent}) — отображаемый выбор (без него — текущая тема),
 * `preview` (по умолчанию true) — применять ли выбор мгновенно через ODAStyles.setTheme;
 * о выборе сообщает событие `theme-changed` (detail {mode,accent}) — владелец решает, когда сохранять.
 * Встраивается в личные «Настройки»; компоненты используют только токены, поэтому тема едина.
 */
import ODAStyles from './styles.js';

ODA({
    is: 'oda-theme-settings',
    template: /*html*/`
        <style>
            :host {
                display: block;
                padding: var(--space-l);
                border-radius: var(--radius-m);
                background: var(--surface-1);
                border: 1px solid var(--subtle-border);
                color: var(--content-color);
            }
            .ts-title {
                font-weight: 600;
                font-size: var(--font-size-m);
                margin: 0 0 var(--space-m);
            }
            .ts-row {
                display: flex;
                flex-wrap: wrap;
                align-items: center;
                gap: var(--space-s);
                margin-bottom: var(--space-m);
            }
            .ts-row:last-child { margin-bottom: 0; }
            .ts-lbl {
                font-size: var(--font-size-s);
                color: var(--muted-color);
                min-width: 64px;
            }
            .ts-chip {
                padding: 6px 14px;
                border-radius: var(--radius-round);
                border: 1px solid var(--subtle-border);
                background: var(--surface-0);
                color: var(--content-color);
                cursor: pointer;
                font-size: var(--font-size-s);
            }
            .ts-chip[aria-pressed="true"] {
                background: var(--accent-color);
                color: var(--accent-back);
                border-color: var(--accent-color);
            }
            .ts-sw {
                width: 26px;
                height: 26px;
                border-radius: var(--radius-round);
                border: 2px solid var(--subtle-border);
                cursor: pointer;
                padding: 0;
            }
            .ts-sw[aria-pressed="true"] {
                border-color: var(--content-color);
                box-shadow: var(--elevation-1);
            }
            @media (max-width: 640px) {
                .ts-lbl { min-width: 100%; }
            }
        </style>
        <p class="ts-title">Оформление интерфейса</p>
        <div class="ts-row">
            <span class="ts-lbl">Тема</span>
            <button class="ts-chip" :aria-pressed="current.mode === 'light'" @tap="pickMode('light')">Светлая</button>
            <button class="ts-chip" :aria-pressed="current.mode === 'dark'" @tap="pickMode('dark')">Тёмная</button>
            <button class="ts-chip" :aria-pressed="current.mode === 'system'" @tap="pickMode('system')">Системная</button>
        </div>
        <div class="ts-row">
            <span class="ts-lbl">Акцент</span>
            <span ~for="accents" style="display:contents">
                <button class="ts-sw" :style="'background:' + $for.item.color" :title="$for.item.name"
                    :aria-pressed="$for.item.name === current.accent" @tap="pickAccent($for.item.name)"></button>
            </span>
        </div>
    `,
    /** Отображаемый выбор {mode,accent}; без него — текущая применённая тема. */
    value: null,
    /** Живое превью: применять выбор через ODAStyles.setTheme (владелец может отключить и применять сам). */
    preview: true,
    /** Последний выбор до обновления value извне: быстрые последовательные клики не теряют предыдущий. */
    selection: null,
    $observers: {
        valueChanged(value) {
            this.selection = null;
        },
    },
    get accents() {
        return Object.entries(ODAStyles.THEME_ACCENTS).map(([name, color]) => ({ name, color }));
    },
    get current() {
        return this.selection || this.value || ODAStyles.getTheme();
    },
    pickAccent(name) {
        this._pick({ accent: name });
    },
    pickMode(mode) {
        this._pick({ mode });
    },
    _pick(part) {
        const next = { ...this.current, ...part };
        this.selection = next;
        if (this.preview)
            ODAStyles.setTheme(part);
        this.fire('theme-changed', null, { detail: { mode: next.mode, accent: next.accent } });
        this.render();
    }
});
