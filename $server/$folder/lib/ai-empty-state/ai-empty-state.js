/**
 * Единый компонент состояния «ИИ-модель не подключена» (`work-ai-empty-state`).
 * Показывает владельцу корня `/` кнопку перехода в `/MODELS`, а остальным пользователям —
 * понятную подсказку обратиться к владельцу сервера.
 */
ODA({
    is: 'work-ai-empty-state',
    imports: 'oda//icon, oda//button',
    template: /* html */`
        <style>
            :host {
                @apply --vertical;
                align-items: center;
                justify-content: center;
                text-align: center;
                padding: 28px 20px;
                box-sizing: border-box;
                color: var(--content-color);
                gap: 10px;
                flex: 1 1 auto;
            }
            :host([compact]) {
                padding: 18px 14px;
                gap: 8px;
            }
            .card {
                max-width: 420px;
                width: 100%;
                padding: 22px 20px;
                border-radius: 14px;
                border: 1px solid var(--subtle-border, rgba(148, 163, 184, 0.3));
                background: var(--subtle-background, rgba(148, 163, 184, 0.06));
                display: flex;
                flex-direction: column;
                align-items: center;
                gap: 10px;
                box-sizing: border-box;
            }
            :host([compact]) .card {
                padding: 16px 14px;
            }
            .icon-wrap {
                width: 44px;
                height: 44px;
                border-radius: 12px;
                display: flex;
                align-items: center;
                justify-content: center;
                background: var(--accent-soft, rgba(124, 58, 237, 0.12));
                color: var(--accent-color, #7c3aed);
            }
            .title {
                font-size: 15px;
                font-weight: 700;
                line-height: 1.3;
            }
            .desc {
                font-size: 13px;
                line-height: 1.45;
                opacity: 0.78;
                max-width: 340px;
            }
            .actions {
                display: flex;
                flex-wrap: wrap;
                align-items: center;
                justify-content: center;
                gap: 8px;
                margin-top: 6px;
            }
        </style>
        <div class="card">
            <div class="icon-wrap">
                <oda-icon icon="carbon:machine-learning-model" :icon-size="compact ? 22 : 26"></oda-icon>
            </div>
            <div class="title">ИИ-модель не подключена</div>
            <div class="desc" ~if="canConfigure">
                Подключите облачного провайдера (введите API-ключ) или локальную модель в разделе «Модели», чтобы заработали чат, консультант и ИИ-агенты.
            </div>
            <div class="desc" ~if="!canConfigure">
                Функции ИИ станут доступны автоматически после подключения модели. Обратитесь к владельцу сервера WORK.
            </div>
            <div class="actions">
                <oda-button ~if="canConfigure" accent-invert icon="carbon:settings-adjust" :icon-size="15" label="Подключить модель" @tap="openModels"></oda-button>
                <oda-button icon="carbon:renew" :icon-size="14" label="Проверить снова" @tap="recheck"></oda-button>
            </div>
        </div>
    `,
    canConfigure: false,
    modelsPath: '',
    compact: { $type: Boolean, $attr: true, $def: false },

    openModels() {
        const target = String(this.modelsPath || '').trim();
        if (!target)
            return;
        try {
            const exp = window.top?.explorer || window.explorer;
            if (exp && typeof exp.openPath === 'function') {
                exp.openPath(target);
                return;
            }
            if (exp && typeof exp.openItem === 'function') {
                exp.openItem(target);
                return;
            }
        }
        catch { /* fallback below */ }
        try {
            const url = `${target}?view=form`;
            if (window.top && window.top !== window)
                window.top.location.hash = '';
            window.open(url, '_self');
        }
        catch {
            window.location.href = `${target}?view=form`;
        }
    },

    recheck() {
        this.fire('recheck');
    },
});
