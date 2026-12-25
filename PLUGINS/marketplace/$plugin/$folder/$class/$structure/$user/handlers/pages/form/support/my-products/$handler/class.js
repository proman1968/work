/**
 * Вкладка «Мои товары» личного кабинета пользователя `$user` (плагин marketplace).
 * Только личные данные пользователя: его публикации как автора и его покупки/подписки.
 * Общая витрина Маркетплейса — публичная страница `pages/marketplace` корня `$server`.
 */
export default {
    label: 'Мои товары',
    description: 'Мои публикации в Маркетплейсе и мои покупки/подписки',
    icon: 'carbon:store',
    order: 40,
    async allowUse($context, params) {
        if (!$context?.id || $context?.DATA?.usersContainer)
            return false;
        const uid = $context?.constructor?.resolveUid?.(params) || params?.session?.uid || '';
        return Boolean(uid && $context.id === uid);
    },
    component: {
        imports: 'oda//icon',
        template: /* html */`
        <style>
            :host { @apply --vertical; @apply --flex; overflow: auto; background: var(--content-background); color: var(--content-color); padding: 16px 20px 28px; gap: 14px; box-sizing: border-box; }
            .searchrow { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
            .card { border: 1px solid var(--subtle-border, var(--border-color, #e2e8f0)); border-radius: 12px; background: var(--subtle-background, #f8fafc); padding: 14px 16px; display: flex; flex-direction: column; gap: 8px; }
            .h { font-size: 14.5px; font-weight: 700; display: flex; align-items: center; gap: 8px; }
            .btn { display: inline-flex; align-items: center; gap: 6px; padding: 7px 12px; border-radius: 8px; border: 1px solid var(--border-color, #cbd5e1); background: var(--content-background, #fff); color: inherit; font-size: 12.5px; font-weight: 600; cursor: pointer; }
            .btn[primary] { background: #0f766e; border-color: #0f766e; color: #fff; }
            .btn:disabled { opacity: 0.55; cursor: default; }
            .inp { padding: 6px 9px; border-radius: 7px; border: 1px solid var(--border-color, #cbd5e1); background: var(--content-background, #fff); color: inherit; font-size: 12.5px; }
            .items { display: grid; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); gap: 12px; }
            .item { border: 1px solid var(--subtle-border, var(--border-color, #e2e8f0)); border-radius: 12px; background: var(--subtle-background, #f8fafc); padding: 12px 14px; display: flex; flex-direction: column; gap: 6px; }
            .muted { opacity: 0.65; font-size: 12.5px; }
            .price { font-size: 15px; font-weight: 700; }
            .notice { padding: 10px 13px; border-radius: 9px; font-size: 12.5px; background: rgba(16, 185, 129, 0.12); color: #047857; }
            .notice[error] { background: rgba(239, 68, 68, 0.12); color: #b91c1c; }
            .pill { display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 11px; background: rgba(15, 118, 110, 0.12); color: #0f766e; }
        </style>

        <div class="searchrow">
            <input class="inp" type="text" ::value="query" placeholder="Поиск по моим товарам" style="min-width:200px;flex:1;" />
            <button type="button" class="btn" primary :disabled="loading" @tap="load"><oda-icon icon="carbon:search" :size="16"></oda-icon><span>Найти</span></button>
        </div>

        <div ~if="noticeText" class="notice" :error="noticeError">{{noticeText}}</div>

        <div class="card" ~if="summary">
            <div class="muted">Мои продажи: <b>{{summary.totalSales || 0}}</b> · Доход автора: <b>{{summary.totalAuthorRevenue || 0}} ₽</b> · Баланс кошелька: <b>{{summary.walletBalance || 0}} ₽</b></div>
        </div>

        <div class="card">
            <div class="h"><oda-icon icon="carbon:catalog" :size="18"></oda-icon><span>Мои публикации ({{authored.length}})</span></div>
            <div ~if="!authored.length" class="muted">Публикаций пока нет.</div>
            <div class="items" ~if="authored.length">
                <div class="item" ~for="authored">
                    <div style="display:flex;align-items:center;gap:8px;">
                        <oda-icon icon="carbon:cube" :size="18"></oda-icon>
                        <b>{{$for.item.label}}</b>
                    </div>
                    <div class="muted">{{$for.item.kind}} · {{$for.item.category || 'без категории'}} · v{{$for.item.version}}</div>
                    <div class="muted">{{$for.item.summary}}</div>
                    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:4px;">
                        <span class="price">{{$for.item.price}} ₽</span>
                        <span class="pill" ~if="$for.item.status">{{$for.item.status}}</span>
                    </div>
                </div>
            </div>
        </div>

        <div class="card">
            <div class="h"><oda-icon icon="carbon:shopping-cart" :size="18"></oda-icon><span>Мои покупки и подписки ({{purchases.length}})</span></div>
            <div ~if="!purchases.length" class="muted">Покупок пока нет.</div>
            <div class="items" ~if="purchases.length">
                <div class="item" ~for="purchases">
                    <div style="display:flex;align-items:center;gap:8px;">
                        <oda-icon icon="carbon:cube" :size="18"></oda-icon>
                        <b>{{$for.item.label}}</b>
                    </div>
                    <div class="muted">{{$for.item.kind}} · {{$for.item.category || 'без категории'}} · v{{$for.item.version}}</div>
                    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:4px;">
                        <span class="price">{{$for.item.price}} ₽</span>
                        <span class="pill">{{$for.item.status || 'active'}}</span>
                    </div>
                </div>
            </div>
        </div>
        `,
        $item: { $def: null, set(n) { /* загрузка в attached() */ } },
        pluginSource: { $def: null, set(n) { /* значение кэширует Reactor.set */ } },
        loading: false,
        loaded: false,
        authored: [],
        purchases: [],
        summary: null,
        query: '',
        noticeText: '',
        noticeError: false,
        get headerActions() {
            return [{ id: 'refresh', icon: 'icons:refresh', label: 'Обновить', disabled: Boolean(this.loading), onClick: () => this.load() }];
        },
        async attached() {
            if (!this.loaded)
                await this.load();
        },
        api() {
            return this.$item || this.pluginSource;
        },
        setNotice(text, error = false) {
            this.noticeText = text;
            this.noticeError = Boolean(error);
        },
        async load() {
            const api = this.api();
            if (!api?.fetch) return;
            this.loading = true;
            try {
                const res = await api.fetch('client_my_products', {}, JSON.stringify({ query: String(this.query || '').trim() }));
                this.authored = Array.isArray(res?.authored) ? res.authored : [];
                this.purchases = Array.isArray(res?.purchases) ? res.purchases : [];
                this.summary = { walletBalance: res?.walletBalance ?? 0, totalSales: res?.totalSales ?? 0, totalAuthorRevenue: res?.totalAuthorRevenue ?? 0 };
                this.loaded = true;
            }
            catch (e) { this.setNotice(String(e?.message || e), true); }
            finally { this.loading = false; }
        },
    },
};
