/**
 * Клиентская форма «Маркетплейс» роли «Личный кабинет» WORK HUB.
 * Плагин marketplace → client_marketplace_catalog / client_marketplace_buy (покупка со своего кошелька).
 */
export default {
    label: 'Маркетплейс',
    description: 'Витрина товаров Маркетплейса WORK: плагины, классы, модели, роли, навыки и проекты',
    icon: 'carbon:store',
    order: 50,
    component: {
        imports: 'oda//icon',
        template: /* html */`
        <style>
            :host { @apply --vertical; @apply --flex; overflow: auto; background: var(--content-background); color: var(--content-color); padding: 16px 20px 28px; gap: 14px; box-sizing: border-box; }
            .bar { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; justify-content: space-between; }
            .card { border: 1px solid var(--border-color, #e2e8f0); border-radius: 12px; background: var(--header-background, #fff); padding: 14px 16px; display: flex; flex-direction: column; gap: 8px; }
            .h { font-size: 14.5px; font-weight: 700; display: flex; align-items: center; gap: 8px; }
            .btn { display: inline-flex; align-items: center; gap: 6px; padding: 7px 12px; border-radius: 8px; border: 1px solid var(--border-color, #cbd5e1); background: var(--content-background, #fff); color: inherit; font-size: 12.5px; font-weight: 600; cursor: pointer; }
            .btn[primary] { background: #0f766e; border-color: #0f766e; color: #fff; }
            .btn:disabled { opacity: 0.55; cursor: default; }
            .inp { padding: 6px 9px; border-radius: 7px; border: 1px solid var(--border-color, #cbd5e1); background: var(--content-background, #fff); color: inherit; font-size: 12.5px; }
            .items { display: grid; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); gap: 12px; }
            .item { border: 1px solid var(--border-color, #e2e8f0); border-radius: 12px; background: var(--header-background, #fff); padding: 12px 14px; display: flex; flex-direction: column; gap: 6px; }
            .muted { opacity: 0.65; font-size: 12.5px; }
            .price { font-size: 15px; font-weight: 700; }
            .notice { padding: 10px 13px; border-radius: 9px; font-size: 12.5px; background: rgba(16, 185, 129, 0.12); color: #047857; }
            .notice[error] { background: rgba(239, 68, 68, 0.12); color: #b91c1c; }
        </style>

        <div class="bar">
            <div class="h"><oda-icon icon="carbon:store" :size="18"></oda-icon><span>Маркетплейс WORK</span></div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
                <input class="inp" type="text" ::value="query" placeholder="Поиск по каталогу" style="min-width:200px;" />
                <button type="button" class="btn" primary :disabled="loading" @tap="load"><oda-icon icon="carbon:search" :size="16"></oda-icon><span>Найти</span></button>
            </div>
        </div>

        <div ~if="noticeText" class="notice" :error="noticeError">{{noticeText}}</div>

        <div class="muted" ~if="!loading">Найдено товаров: {{items.length}}. Покупка списывает средства с вашего кошелька work-wallet.</div>

        <div class="items">
            <div class="item" ~for="items">
                <div style="display:flex;align-items:center;gap:8px;">
                    <oda-icon icon="carbon:cube" :size="18"></oda-icon>
                    <b>{{$for.item.label}}</b>
                </div>
                <div class="muted">{{$for.item.kind}} · {{$for.item.category || 'без категории'}} · v{{$for.item.version}}</div>
                <div class="muted">{{$for.item.summary}}</div>
                <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:4px;">
                    <span class="price">{{$for.item.price}} ₽</span>
                    <button type="button" class="btn" primary :disabled="busy" @tap="buy($for.item.moduleId)">Купить</button>
                </div>
            </div>
        </div>
        `,
        $item: {
            $def: null,
            set(n) { if (n) this.load(n); },
        },
        loading: false,
        busy: false,
        items: [],
        query: '',
        noticeText: '',
        noticeError: false,
        async attached() {
            if (this.$item && !this.items.length)
                await this.load(this.$item);
        },
        notify(text, error = false) {
            this.noticeText = text;
            this.noticeError = Boolean(error);
        },
        async load(item) {
            const target = item || this.$item;
            if (!target?.fetch) return;
            this.loading = true;
            try {
                const res = await target.fetch('client_marketplace_catalog', {}, JSON.stringify({ query: String(this.query || '').trim() }));
                this.items = Array.isArray(res?.items) ? res.items : [];
            }
            catch (e) { this.notify(String(e?.message || e), true); }
            finally { this.loading = false; }
        },
        async buy(moduleId) {
            if (!moduleId || !this.$item?.fetch || this.busy) return;
            if (!window.confirm(`Купить товар «${moduleId}» и списать стоимость с кошелька?`)) return;
            this.busy = true;
            try {
                const res = await this.$item.fetch('client_marketplace_buy', {}, JSON.stringify({ moduleId }));
                const price = Number(res?.price || 0);
                this.notify(res?.alreadyOwned
                    ? `Товар «${moduleId}» уже приобретён.`
                    : `Товар «${moduleId}» приобретён${price ? ` за ${price} ₽` : ' бесплатно'}. Баланс кошелька: ${res?.walletBalance ?? 0} ₽.`);
                await this.load();
            }
            catch (e) { this.notify(String(e?.message || e), true); }
            finally { this.busy = false; }
        },
    },
};
