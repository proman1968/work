/**
 * Клиентская форма «Кошелёк» роли «Личный кабинет» WORK HUB.
 * Плагин billing → client_wallet / client_wallet_topup / client_wallet_withdraw (только свой аккаунт).
 */
export default {
    label: 'Кошелёк',
    description: 'Баланс work-wallet, операции, пополнения, выводы и подписки клиента',
    icon: 'carbon:wallet',
    order: 30,
    component: {
        imports: 'oda//icon',
        template: /* html */`
        <style>
            :host { @apply --vertical; @apply --flex; overflow: auto; background: var(--content-background); color: var(--content-color); padding: 16px 20px 28px; gap: 14px; box-sizing: border-box; }
            .bar { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; justify-content: space-between; }
            .kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); gap: 10px; }
            .kpi { border: 1px solid var(--border-color, #e2e8f0); border-radius: 12px; background: var(--header-background, #fff); padding: 12px 14px; }
            .kpi-v { font-size: 20px; font-weight: 700; }
            .kpi-l { font-size: 11.5px; opacity: 0.7; margin-top: 2px; }
            .card { border: 1px solid var(--border-color, #e2e8f0); border-radius: 12px; background: var(--header-background, #fff); padding: 14px 16px; display: flex; flex-direction: column; gap: 10px; }
            .h { font-size: 14.5px; font-weight: 700; display: flex; align-items: center; gap: 8px; }
            .btn { display: inline-flex; align-items: center; gap: 6px; padding: 7px 12px; border-radius: 8px; border: 1px solid var(--border-color, #cbd5e1); background: var(--content-background, #fff); color: inherit; font-size: 12.5px; font-weight: 600; cursor: pointer; }
            .btn[primary] { background: #0f766e; border-color: #0f766e; color: #fff; }
            .btn:disabled { opacity: 0.55; cursor: default; }
            .inp { padding: 6px 9px; border-radius: 7px; border: 1px solid var(--border-color, #cbd5e1); background: var(--content-background, #fff); color: inherit; font-size: 12.5px; }
            table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
            th, td { text-align: left; padding: 7px 8px; border-bottom: 1px solid var(--border-color, #f1f5f9); }
            th { font-size: 11.5px; opacity: 0.7; font-weight: 600; }
            .muted { opacity: 0.65; font-size: 12.5px; }
            .notice { padding: 10px 13px; border-radius: 9px; font-size: 12.5px; background: rgba(16, 185, 129, 0.12); color: #047857; }
            .notice[error] { background: rgba(239, 68, 68, 0.12); color: #b91c1c; }
        </style>

        <div class="bar">
            <div class="h"><oda-icon icon="carbon:wallet" :size="18"></oda-icon><span>Кошелёк work-wallet</span></div>
            <button type="button" class="btn" :disabled="loading" @tap="load"><oda-icon icon="icons:refresh" :size="16"></oda-icon><span>Обновить</span></button>
        </div>

        <div ~if="noticeText" class="notice" :error="noticeError">{{noticeText}}</div>

        <div class="kpis" ~if="wallet">
            <div class="kpi"><div class="kpi-v">{{wallet.balance}} ₽</div><div class="kpi-l">Доступный баланс</div></div>
            <div class="kpi"><div class="kpi-v">{{wallet.heldBalance}} ₽</div><div class="kpi-l">На холде роялти</div></div>
            <div class="kpi"><div class="kpi-v">{{transactions.length}}</div><div class="kpi-l">Операций в истории</div></div>
        </div>

        <div class="card" ~if="wallet">
            <div class="h"><oda-icon icon="carbon:add-alt" :size="18"></oda-icon><span>Пополнить кошелёк</span></div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
                <input class="inp" type="number" min="100" step="100" ::value="topupAmount" style="width:120px;" />
                <select class="inp" ::value="topupMethod">
                    <option value="invoice">Счёт для юрлица / ИП</option>
                    <option value="yookassa">Оплата ЮKassa</option>
                </select>
                <button type="button" class="btn" primary :disabled="busy" @tap="topup">Создать заказ на пополнение</button>
            </div>
        </div>

        <div class="card" ~if="wallet">
            <div class="h"><oda-icon icon="carbon:money" :size="18"></oda-icon><span>Вывод средств</span></div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
                <input class="inp" type="number" min="1000" step="100" ::value="withdrawAmount" style="width:120px;" />
                <input class="inp" type="text" ::value="withdrawRequisites" placeholder="Реквизиты: карта / СБП / расчётный счёт" style="flex:1;min-width:220px;" />
                <button type="button" class="btn" :disabled="busy" @tap="withdraw">Запросить вывод</button>
            </div>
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
        $item: {
            $def: null,
            set(n) { if (n) this.load(n); },
        },
        loading: false,
        busy: false,
        wallet: null,
        transactions: [],
        withdrawals: [],
        topupAmount: 1000,
        topupMethod: 'invoice',
        withdrawAmount: 1000,
        withdrawRequisites: '',
        noticeText: '',
        noticeError: false,
        async attached() {
            if (this.$item && !this.wallet)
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
                const res = await target.fetch('client_wallet');
                this.wallet = res;
                const fmt = (ts) => ts ? new Date(Number(ts)).toLocaleString('ru-RU') : '';
                this.transactions = (res?.transactions || []).map(t => ({ ...t, dateText: fmt(t.createdAt) }));
                this.withdrawals = (res?.withdrawals || []).map(w => ({ ...w, dateText: fmt(w.createdAt) }));
            }
            catch (e) { this.notify(String(e?.message || e), true); }
            finally { this.loading = false; }
        },
        async topup() {
            if (!this.$item?.fetch || this.busy) return;
            this.busy = true;
            try {
                const res = await this.$item.fetch('client_wallet_topup', {}, JSON.stringify({ amount: Number(this.topupAmount), paymentMethod: String(this.topupMethod || 'invoice') }));
                this.notify(res?.message || `Заказ ${res?.topupId || ''} создан.`);
                await this.load();
            }
            catch (e) { this.notify(String(e?.message || e), true); }
            finally { this.busy = false; }
        },
        async withdraw() {
            if (!this.$item?.fetch || this.busy) return;
            this.busy = true;
            try {
                const res = await this.$item.fetch('client_wallet_withdraw', {}, JSON.stringify({
                    amount: Number(this.withdrawAmount),
                    requisites: String(this.withdrawRequisites || '').trim(),
                }));
                this.notify(res?.message || `Заявка ${res?.withdrawalId || ''} создана.`);
                this.withdrawRequisites = '';
                await this.load();
            }
            catch (e) { this.notify(String(e?.message || e), true); }
            finally { this.busy = false; }
        },
    },
};
