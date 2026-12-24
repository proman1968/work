/**
 * Рабочее место «Биллинг и кошельки» сервера поддержки (внутренняя форма WORK).
 * Показывает сводку биллинга, кошельки work-wallet, холды роялти, подписки,
 * начисления/возвраты (сторно), пополнения и заявки на вывод.
 */
export default {
    label: 'Биллинг и кошельки',
    description: 'Единый расчётный центр экосистемы: кошельки, двойная запись, 14-дневные холды роялти, сплит 70/30, подписки и выплаты',
    icon: 'carbon:wallet',
    order: 10,
    roles: ['BOSS'],
    component: {
        imports: 'oda//icon',
        template: /* html */`
        <style>
            :host { @apply --vertical; @apply --flex; overflow: auto; background: var(--content-background); color: var(--content-color); padding: 16px 20px 28px; gap: 14px; box-sizing: border-box; }
            .bar { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; justify-content: space-between; }
            .kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 10px; }
            .kpi { border: 1px solid var(--border-color, #e2e8f0); border-radius: 12px; background: var(--header-background, #fff); padding: 12px 14px; }
            .kpi-v { font-size: 20px; font-weight: 700; }
            .kpi-l { font-size: 11.5px; opacity: 0.7; margin-top: 2px; }
            .card { border: 1px solid var(--border-color, #e2e8f0); border-radius: 12px; background: var(--header-background, #fff); padding: 14px 16px; display: flex; flex-direction: column; gap: 10px; }
            .h { font-size: 14.5px; font-weight: 700; display: flex; align-items: center; gap: 8px; }
            .btn { display: inline-flex; align-items: center; gap: 6px; padding: 7px 12px; border-radius: 8px; border: 1px solid var(--border-color, #cbd5e1); background: var(--content-background, #fff); color: inherit; font-size: 12.5px; font-weight: 600; cursor: pointer; }
            .btn[primary] { background: #0f766e; border-color: #0f766e; color: #fff; }
            .btn:disabled { opacity: 0.55; cursor: default; }
            .inp { padding: 5px 8px; border-radius: 7px; border: 1px solid var(--border-color, #cbd5e1); background: var(--content-background, #fff); color: inherit; font-size: 12.5px; }
            table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
            th, td { text-align: left; padding: 7px 8px; border-bottom: 1px solid var(--border-color, #f1f5f9); }
            th { font-size: 11.5px; opacity: 0.7; font-weight: 600; }
            .notice { padding: 10px 13px; border-radius: 9px; font-size: 12.5px; background: rgba(16, 185, 129, 0.12); color: #047857; }
            .notice[error] { background: rgba(239, 68, 68, 0.12); color: #b91c1c; }
            .muted { opacity: 0.65; font-size: 12.5px; }
        </style>

        <div class="bar">
            <div style="display:flex;gap:8px;flex-wrap:wrap;">
                <button class="btn" primary :disabled="busy" @tap="releaseHolds"><oda-icon icon="carbon:unlocked" :size="16"></oda-icon><span>Выпустить холды роялти</span></button>
                <button class="btn" :disabled="busy" @tap="runRenewals"><oda-icon icon="carbon:renew" :size="16"></oda-icon><span>Обработать продления подписок</span></button>
                <button class="btn" :disabled="busy" @tap="activateRoutes"><oda-icon icon="carbon:api" :size="16"></oda-icon><span>Маршруты /api/billing и /api/wallet</span></button>
            </div>
            <button class="btn" :disabled="loading" @tap="loadDashboard"><oda-icon icon="icons:refresh" :size="16"></oda-icon><span>Обновить</span></button>
        </div>

        <div ~if="noticeText" class="notice" :error="noticeError">{{noticeText}}</div>

        <div class="kpis" ~if="dash && dash.stats">
            <div class="kpi"><div class="kpi-v">{{dash.stats.platformCommission}} ₽</div><div class="kpi-l">Комиссия платформы</div></div>
            <div class="kpi"><div class="kpi-v">{{dash.stats.heldTotal}} ₽</div><div class="kpi-l">На холде роялти</div></div>
            <div class="kpi"><div class="kpi-v">{{dash.stats.chargesTotal}}</div><div class="kpi-l">Начислений (возвратов: {{dash.stats.refundedTotal}})</div></div>
            <div class="kpi"><div class="kpi-v">{{dash.stats.activeSubscriptions}} / {{dash.stats.pastDueSubscriptions}}</div><div class="kpi-l">Активных / просроченных подписок</div></div>
            <div class="kpi"><div class="kpi-v">{{dash.stats.pendingWithdrawals}}</div><div class="kpi-l">Заявок на вывод в обработке</div></div>
        </div>

        <div class="card" ~if="dash">
            <div class="h"><oda-icon icon="carbon:wallet" :size="18"></oda-icon><span>Кошельки work-wallet ({{(dash.wallets || []).length}})</span></div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
                <input class="inp" type="text" ::value="creditAccountId" placeholder="ID аккаунта" style="min-width:170px;" />
                <input class="inp" type="number" min="1" step="100" ::value="creditAmount" style="width:110px;" />
                <input class="inp" type="text" ::value="creditTitle" placeholder="Комментарий к проводке" style="flex:1;min-width:180px;" />
                <button class="btn" primary :disabled="busy" @tap="creditWallet">Зачислить</button>
            </div>
            <table ~if="(dash.wallets || []).length">
                <thead><tr><th>Аккаунт</th><th>Баланс</th><th>Холд</th></tr></thead>
                <tbody>
                    <tr ~for="dash.wallets">
                        <td>{{$for.item.accountId}}</td>
                        <td><b>{{$for.item.balance}} ₽</b></td>
                        <td>{{$for.item.heldBalance}} ₽</td>
                    </tr>
                </tbody>
            </table>
        </div>

        <div class="card" ~if="dash">
            <div class="h"><oda-icon icon="carbon:receipt" :size="18"></oda-icon><span>Начисления и возвраты ({{(dash.charges || []).length}})</span></div>
            <table ~if="(dash.charges || []).length">
                <thead><tr><th>Charge</th><th>Аккаунт</th><th>Товар</th><th>Сумма</th><th>Статус</th><th></th></tr></thead>
                <tbody>
                    <tr ~for="dash.charges">
                        <td>{{$for.item.charge_id}}</td>
                        <td>{{$for.item.account_id}}</td>
                        <td>{{$for.item.module_id}}</td>
                        <td><b>{{$for.item.amount}} ₽</b></td>
                        <td>{{$for.item.status}}</td>
                        <td><button ~if="$for.item.status === 'charged'" class="btn" :disabled="busy" @tap="refundCharge($for.item)">Сторно</button></td>
                    </tr>
                </tbody>
            </table>
            <div ~if="!(dash.charges || []).length" class="muted">Начислений пока нет.</div>
        </div>

        <div class="card" ~if="dash">
            <div class="h"><oda-icon icon="carbon:hourglass" :size="18"></oda-icon><span>Холды роялти ({{(dash.holds || []).length}})</span></div>
            <table ~if="(dash.holds || []).length">
                <thead><tr><th>Аккаунт</th><th>Сумма</th><th>Статус</th><th>Дата освобождения</th></tr></thead>
                <tbody>
                    <tr ~for="dash.holds">
                        <td>{{$for.item.account_id}}</td>
                        <td><b>{{$for.item.amount}} ₽</b></td>
                        <td>{{$for.item.status}}</td>
                        <td>{{new Date(Number($for.item.release_at || 0)).toLocaleString('ru-RU')}}</td>
                    </tr>
                </tbody>
            </table>
            <div ~if="!(dash.holds || []).length" class="muted">Холдов пока нет.</div>
        </div>

        <div class="card" ~if="dash">
            <div class="h"><oda-icon icon="carbon:money" :size="18"></oda-icon><span>Заявки на вывод ({{(dash.withdrawals || []).length}})</span></div>
            <table ~if="(dash.withdrawals || []).length">
                <thead><tr><th>№</th><th>Аккаунт</th><th>Сумма</th><th>Статус</th><th></th></tr></thead>
                <tbody>
                    <tr ~for="dash.withdrawals">
                        <td>{{$for.item.withdrawal_id}}</td>
                        <td>{{$for.item.account_id}}</td>
                        <td><b>{{$for.item.amount}} ₽</b></td>
                        <td>{{$for.item.status}}</td>
                        <td style="display:flex;gap:6px;">
                            <button ~if="$for.item.status === 'pending'" class="btn" primary :disabled="busy" @tap="resolveWithdrawal($for.item, true)">Выплачено</button>
                            <button ~if="$for.item.status === 'pending'" class="btn" :disabled="busy" @tap="resolveWithdrawal($for.item, false)">Отклонить</button>
                        </td>
                    </tr>
                </tbody>
            </table>
            <div ~if="!(dash.withdrawals || []).length" class="muted">Заявок на вывод пока нет.</div>
        </div>

        <div class="card" ~if="dash">
            <div class="h"><oda-icon icon="carbon:calendar" :size="18"></oda-icon><span>Подписки ({{(dash.subscriptions || []).length}})</span></div>
            <table ~if="(dash.subscriptions || []).length">
                <thead><tr><th>Аккаунт</th><th>Товар</th><th>Проектов</th><th>Статус</th><th>Следующее списание</th></tr></thead>
                <tbody>
                    <tr ~for="dash.subscriptions">
                        <td>{{$for.item.account_id}}</td>
                        <td>{{$for.item.module_id}}</td>
                        <td>{{$for.item.projects}}</td>
                        <td>{{$for.item.status}}</td>
                        <td>{{new Date(Number($for.item.next_charge_at || 0)).toLocaleString('ru-RU')}}</td>
                    </tr>
                </tbody>
            </table>
        </div>
        `,
        $item: { $def: null, set(n) { /* загрузка в attached() */ } },
        pluginSource: { $def: null, set(n) { /* значение кэширует Reactor.set */ } },
        loading: false,
        busy: false,
        dash: null,
        noticeText: '',
        noticeError: false,
        creditAccountId: '',
        creditAmount: 1000,
        creditTitle: 'Пополнение кошелька WORK по счёту',
        async attached() {
            if ((this.pluginSource || this.$item) && !this.dash)
                await this.loadDashboard(this.pluginSource || this.$item);
        },
        async loadDashboard(item) {
            const target = item || this.pluginSource || this.$item;
            if (!target?.fetch) return;
            this.loading = true;
            try {
                this.dash = await target.fetch('billing_dashboard');
            }
            catch (e) {
                this.noticeError = true;
                this.noticeText = String(e?.message || e);
            }
            finally {
                this.loading = false;
            }
        },
        async runAction(method, payload, okText) {
            const api = this.pluginSource || this.$item;
            if (!api?.fetch || this.busy) return;
            this.busy = true;
            this.noticeText = '';
            this.noticeError = false;
            try {
                await api.fetch(method, {}, JSON.stringify(payload || {}));
                this.noticeText = okText;
                await this.loadDashboard();
            }
            catch (e) {
                this.noticeError = true;
                this.noticeText = String(e?.message || e);
            }
            finally {
                this.busy = false;
            }
        },
        async releaseHolds() { await this.runAction('billing_release_holds', {}, 'Холды роялти обработаны.'); },
        async runRenewals() { await this.runAction('billing_run_renewals', {}, 'Продления подписок обработаны.'); },
        async activateRoutes() { await this.runAction('billing_activate_routes', {}, 'HTTP-маршруты биллинга активированы.'); },
        async creditWallet() {
            if (!String(this.creditAccountId || '').trim()) return;
            await this.runAction('billing_credit_wallet', {
                accountId: String(this.creditAccountId).trim(),
                amount: Number(this.creditAmount),
                title: this.creditTitle,
            }, `Средства зачислены на ${String(this.creditAccountId).trim()}.`);
        },
        async refundCharge(c) {
            if (!window.confirm(`Выполнить сторно начисления ${c.charge_id} (${c.amount} ₽)?`)) return;
            await this.runAction('billing_refund', { chargeId: c.charge_id, reason: 'Сторно из рабочего места биллинга' }, `Сторно ${c.charge_id} выполнено.`);
        },
        async resolveWithdrawal(w, approve) { await this.runAction('billing_resolve_withdrawal', { withdrawalId: w.withdrawal_id, approve }, approve ? 'Выплата подтверждена.' : 'Заявка отклонена (сторно).'); },
    },
};
