/**
 * Вкладка «Мой кошелёк» личного кабинета пользователя `$user` (плагин billing).
 * Баланс work-wallet, пополнение, вывод, история операций и контекстная кнопка
 * «Сообщить о проблеме» (обращение в поддержку через профильный плагин licensing).
 */
export default {
    label: 'Мой кошелёк',
    description: 'Баланс work-wallet, операции, пополнения, выводы и подписки пользователя',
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
            .kpi { border: 1px solid var(--subtle-border, var(--border-color, #e2e8f0)); border-radius: 12px; background: var(--subtle-background, #f8fafc); padding: 12px 14px; }
            .kpi-v { font-size: 20px; font-weight: 700; }
            .kpi-l { font-size: 11.5px; opacity: 0.7; margin-top: 2px; }
            .card { border: 1px solid var(--subtle-border, var(--border-color, #e2e8f0)); border-radius: 12px; background: var(--subtle-background, #f8fafc); padding: 14px 16px; display: flex; flex-direction: column; gap: 10px; }
            .h { font-size: 14.5px; font-weight: 700; display: flex; align-items: center; gap: 8px; }
            .btn { display: inline-flex; align-items: center; gap: 6px; padding: 7px 12px; border-radius: 8px; border: 1px solid var(--border-color, #cbd5e1); background: var(--content-background, #fff); color: inherit; font-size: 12.5px; font-weight: 600; cursor: pointer; }
            .btn[primary] { background: #0f766e; border-color: #0f766e; color: #fff; }
            .btn:disabled { opacity: 0.55; cursor: default; }
            .inp { padding: 6px 9px; border-radius: 7px; border: 1px solid var(--border-color, #cbd5e1); background: var(--content-background, #fff); color: inherit; font-size: 12.5px; }
            textarea.inp { width: 100%; box-sizing: border-box; min-height: 70px; resize: vertical; font-family: inherit; }
            table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
            th, td { text-align: left; padding: 7px 8px; border-bottom: 1px solid var(--border-color, #f1f5f9); }
            th { font-size: 11.5px; opacity: 0.7; font-weight: 600; }
            .muted { opacity: 0.65; font-size: 12.5px; }
            .notice { padding: 10px 13px; border-radius: 9px; font-size: 12.5px; background: rgba(16, 185, 129, 0.12); color: #047857; }
            .notice[error] { background: rgba(239, 68, 68, 0.12); color: #b91c1c; }
            .row { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
        </style>

        <div ~if="noticeText" class="notice" :error="noticeError">{{noticeText}}</div>

        <div class="kpis" ~if="wallet">
            <div class="kpi"><div class="kpi-v">{{wallet.balance}} ₽</div><div class="kpi-l">Доступный баланс</div></div>
            <div class="kpi"><div class="kpi-v">{{wallet.heldBalance}} ₽</div><div class="kpi-l">На холде роялти</div></div>
            <div class="kpi"><div class="kpi-v">{{transactions.length}}</div><div class="kpi-l">Операций в истории</div></div>
        </div>

        <div class="card" ~if="wallet">
            <div class="h"><oda-icon icon="carbon:add-alt" :size="18"></oda-icon><span>Пополнить кошелёк</span></div>
            <div class="row">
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
            <div class="row">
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

        <div class="card">
            <div class="h"><oda-icon icon="carbon:headset" :size="18"></oda-icon><span>Вопрос по оплате или кошельку?</span></div>
            <div ~if="!ticketOpen && !ticketSent" class="row">
                <button type="button" class="btn" primary @tap="openTicket">Сообщить о проблеме</button>
            </div>
            <div ~if="ticketOpen" style="display:flex;flex-direction:column;gap:8px;">
                <textarea class="inp" ::value="ticketText" placeholder="Опишите вопрос: пополнение, счёт, вывод средств или списание"></textarea>
                <div class="row">
                    <button type="button" class="btn" primary :disabled="busy" @tap="sendTicket">Отправить обращение</button>
                    <button type="button" class="btn" :disabled="busy" @tap="cancelTicket">Отмена</button>
                </div>
            </div>
            <div ~if="ticketSent" class="muted">{{ticketSent}}</div>
        </div>
        `,
        $item: { $def: null, set(n) { /* загрузка в attached() */ } },
        pluginSource: { $def: null, set(n) { /* значение кэширует Reactor.set */ } },
        loading: false,
        busy: false,
        loaded: false,
        wallet: null,
        transactions: [],
        withdrawals: [],
        topupAmount: 1000,
        topupMethod: 'invoice',
        withdrawAmount: 1000,
        withdrawRequisites: '',
        ticketOpen: false,
        ticketText: '',
        ticketSent: '',
        noticeText: '',
        noticeError: false,
        get headerActions() {
            return [{ id: 'refresh', icon: 'icons:refresh', label: 'Обновить', disabled: Boolean(this.loading || this.busy), onClick: () => this.load() }];
        },
        async attached() {
            if (!this.loaded)
                await this.load();
        },
        api() {
            return this.pluginSource || this.$item;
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
        async topup() {
            const api = this.api();
            if (!api?.fetch || this.busy) return;
            this.busy = true;
            try {
                const res = await api.fetch('client_wallet_topup', {}, JSON.stringify({ amount: Number(this.topupAmount), paymentMethod: String(this.topupMethod || 'invoice') }));
                this.setNotice(res?.message || `Заказ ${res?.topupId || ''} создан.`);
                await this.load();
            }
            catch (e) { this.setNotice(String(e?.message || e), true); }
            finally { this.busy = false; }
        },
        async withdraw() {
            const api = this.api();
            if (!api?.fetch || this.busy) return;
            this.busy = true;
            try {
                const res = await api.fetch('client_wallet_withdraw', {}, JSON.stringify({
                    amount: Number(this.withdrawAmount),
                    requisites: String(this.withdrawRequisites || '').trim(),
                }));
                this.setNotice(res?.message || `Заявка ${res?.withdrawalId || ''} создана.`);
                this.withdrawRequisites = '';
                await this.load();
            }
            catch (e) { this.setNotice(String(e?.message || e), true); }
            finally { this.busy = false; }
        },
        openTicket() {
            this.ticketOpen = true;
            this.ticketSent = '';
        },
        cancelTicket() {
            this.ticketOpen = false;
            this.ticketText = '';
        },
        async sendTicket() {
            const api = this.api();
            const text = String(this.ticketText || '').trim();
            if (!text || !api?.fetch || this.busy) return;
            this.busy = true;
            try {
                const res = await api.fetch('client_ticket_create', {}, JSON.stringify({ text, subject: 'Вопрос по кошельку WORK' }));
                this.ticketOpen = false;
                this.ticketText = '';
                this.ticketSent = `Обращение ${res?.ticket?.ticketId || ''} создано — служба поддержки свяжется с вами.`;
                this.setNotice(this.ticketSent);
            }
            catch (e) { this.setNotice(String(e?.message || e), true); }
            finally { this.busy = false; }
        },
    },
};
