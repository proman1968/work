/**
 * Вкладка «Финансы» личного кабинета пользователя `$user` (плагин billing).
 * Только чтение: баланс work-wallet, история операций и заявки на вывод.
 * Все действия (пополнение, вывод, обращения) инициируются со своей инсталляции.
 */
export default {
    label: 'Финансы',
    description: 'Баланс work-wallet, операции, пополнения, выводы и подписки пользователя (только чтение)',
    icon: 'carbon:wallet',
    order: 30,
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
            .kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); gap: 10px; }
            .kpi { border: 1px solid var(--subtle-border, var(--border-color)); border-radius: 12px; background: var(--subtle-background); padding: 12px 14px; }
            .kpi-v { font-size: 20px; font-weight: 700; }
            .kpi-l { font-size: 11.5px; opacity: 0.7; margin-top: 2px; }
            .card { border: 1px solid var(--subtle-border, var(--border-color)); border-radius: 12px; background: var(--subtle-background); padding: 14px 16px; display: flex; flex-direction: column; gap: 10px; }
            .h { font-size: 14.5px; font-weight: 700; display: flex; align-items: center; gap: 8px; }
            table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
            th, td { text-align: left; padding: 7px 8px; border-bottom: 1px solid var(--border-color); }
            th { font-size: 11.5px; opacity: 0.7; font-weight: 600; }
            .muted { opacity: 0.65; font-size: 12.5px; }
            .notice { padding: 10px 13px; border-radius: 9px; font-size: 12.5px; background: var(--success-soft); color: var(--success-color); }
            .notice[error] { background: var(--error-soft); color: var(--error-color); }
        </style>

        <div ~if="noticeText" class="notice" :error="noticeError">{{noticeText}}</div>

        <div class="muted">Раздел только для просмотра. Пополнение кошелька и вывод средств выполняются со своей инсталляции WORK.</div>

        <div class="kpis" ~if="wallet">
            <div class="kpi"><div class="kpi-v">{{wallet.balance}} ₽</div><div class="kpi-l">Доступный баланс</div></div>
            <div class="kpi"><div class="kpi-v">{{wallet.heldBalance}} ₽</div><div class="kpi-l">На холде роялти</div></div>
            <div class="kpi"><div class="kpi-v">{{transactions.length}}</div><div class="kpi-l">Операций в истории</div></div>
        </div>

        <div class="card" ~if="transactions.length">
            <div class="h"><oda-icon icon="carbon:list" :size="18"></oda-icon><span>История операций ({{transactions.length}})</span></div>
            <table>
                <thead><tr><th>Дата</th><th>Операция</th><th>Сумма</th></tr></thead>
                <tbody>
                    <tr ~for="transactions">
                        <td>{{$for.item.dateText}}</td>
                        <td>{{$for.item.title || $for.item.kind}}</td>
                        <td><b>{{$for.item.amount}} ₽</b></td>
                    </tr>
                </tbody>
            </table>
        </div>

        <div class="card" ~if="withdrawals.length">
            <div class="h"><oda-icon icon="carbon:receipt" :size="18"></oda-icon><span>Заявки на вывод ({{withdrawals.length}})</span></div>
            <table>
                <thead><tr><th>№</th><th>Сумма</th><th>Статус</th><th>Создана</th></tr></thead>
                <tbody>
                    <tr ~for="withdrawals">
                        <td>{{$for.item.withdrawalId}}</td>
                        <td><b>{{$for.item.amount}} ₽</b></td>
                        <td>{{$for.item.status}}</td>
                        <td>{{$for.item.dateText}}</td>
                    </tr>
                </tbody>
            </table>
        </div>
        `,
        $item: { $def: null, set(n) { /* загрузка в attached() */ } },
        pluginSource: { $def: null, set(n) { /* значение кэширует Reactor.set */ } },
        loading: false,
        loaded: false,
        wallet: null,
        transactions: [],
        withdrawals: [],
        noticeText: '',
        noticeError: false,
        get headerActions() {
            return [];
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
                const res = await api.fetch('client_wallet');
                this.wallet = res;
                const fmt = (ts) => ts ? new Date(Number(ts)).toLocaleString('ru-RU') : '';
                this.transactions = (res?.transactions || []).map(t => ({ ...t, dateText: fmt(t.createdAt) }));
                this.withdrawals = (res?.withdrawals || []).map(w => ({ ...w, dateText: fmt(w.createdAt) }));
                this.loaded = true;
            }
            catch (e) { this.setNotice(String(e?.message || e), true); }
            finally { this.loading = false; }
        },
    },
};
