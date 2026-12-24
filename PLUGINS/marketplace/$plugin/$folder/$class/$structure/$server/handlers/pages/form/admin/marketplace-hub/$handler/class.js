export default {
  label: 'Витрина и биллинг',
  description: 'Управление витриной Маркетплейса WORK, очередью модерации, кошельками work-wallet и заявками на вывод',
  icon: 'carbon:store',
  order: 5,
  default: true,
  roles: ['BOSS'],
  component: {
    imports: 'oda//icon, oda//button',
    template: /* html */`
      <style>
        :host {
          @apply --vertical;
          @apply --flex;
          overflow: auto;
          background: var(--content-background);
          color: var(--content-color);
          padding: 16px 20px 28px;
          gap: 14px;
          box-sizing: border-box;
        }
        .hub-bar {
          display: flex;
          flex-wrap: wrap;
          align-items: center;
          gap: 10px;
          justify-content: space-between;
        }
        .hub-kpis {
          display: grid;
          grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
          gap: 10px;
        }
        .hub-kpi {
          border: 1px solid var(--border-color, #e2e8f0);
          border-radius: 12px;
          background: var(--header-background, #fff);
          padding: 12px 14px;
        }
        .hub-kpi-val { font-size: 20px; font-weight: 700; }
        .hub-kpi-lbl { font-size: 11.5px; opacity: 0.7; margin-top: 2px; }
        .hub-card {
          border: 1px solid var(--border-color, #e2e8f0);
          border-radius: 12px;
          background: var(--header-background, #fff);
          padding: 14px 16px;
          display: flex;
          flex-direction: column;
          gap: 10px;
        }
        .hub-h { font-size: 14.5px; font-weight: 700; display: flex; align-items: center; gap: 8px; }
        .hub-notice {
          padding: 10px 13px;
          border-radius: 9px;
          font-size: 12.5px;
          background: rgba(16, 185, 129, 0.12);
          color: #047857;
        }
        .hub-notice[error] {
          background: rgba(239, 68, 68, 0.12);
          color: #b91c1c;
        }
        .hub-btn {
          display: inline-flex;
          align-items: center;
          gap: 6px;
          padding: 7px 12px;
          border-radius: 8px;
          border: 1px solid var(--border-color, #cbd5e1);
          background: var(--content-background, #fff);
          color: inherit;
          font-size: 12.5px;
          font-weight: 600;
          cursor: pointer;
        }
        .hub-btn[primary] {
          background: #d97706;
          border-color: #d97706;
          color: #fff;
        }
        .hub-btn:disabled { opacity: 0.55; cursor: default; }
        table.hub-tbl {
          width: 100%;
          border-collapse: collapse;
          font-size: 12.5px;
        }
        table.hub-tbl th, table.hub-tbl td {
          text-align: left;
          padding: 7px 8px;
          border-bottom: 1px solid var(--border-color, #f1f5f9);
        }
        table.hub-tbl th { font-size: 11.5px; opacity: 0.7; font-weight: 600; }
        .hub-in {
          padding: 5px 8px;
          border-radius: 7px;
          border: 1px solid var(--border-color, #cbd5e1);
          background: var(--content-background, #fff);
          color: inherit;
          font-size: 12.5px;
        }
      </style>

      <div class="hub-bar">
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button class="hub-btn" :disabled="busy" @tap="activateRoutes">
            <oda-icon icon="carbon:api" :size="16"></oda-icon>
            <span>Активировать HTTP-маршрут /api/marketplace</span>
          </button>
        </div>
        <button class="hub-btn" :disabled="loading" @tap="loadDashboard">
          <oda-icon icon="icons:refresh" :size="16"></oda-icon>
          <span>Обновить</span>
        </button>
      </div>

      <div ~if="noticeText" class="hub-notice" :error="noticeError">{{noticeText}}</div>

      <div class="hub-kpis" ~if="dash && dash.stats">
        <div class="hub-kpi">
          <div class="hub-kpi-val">{{dash.stats.activeModules}} / {{dash.stats.totalModules}}</div>
          <div class="hub-kpi-lbl">Модулей на витрине</div>
        </div>
        <div class="hub-kpi">
          <div class="hub-kpi-val">{{dash.stats.totalSales}}</div>
          <div class="hub-kpi-lbl">Всего покупок</div>
        </div>
        <div class="hub-kpi">
          <div class="hub-kpi-val">{{dash.stats.grossRevenue}} ₽</div>
          <div class="hub-kpi-lbl">Оборот Маркетплейса</div>
        </div>
        <div class="hub-kpi">
          <div class="hub-kpi-val">{{dash.stats.platformCommission}} ₽</div>
          <div class="hub-kpi-lbl">Комиссия платформы ({{Math.round((dash.commissionRate || 0.2) * 100)}}%)</div>
        </div>
        <div class="hub-kpi">
          <div class="hub-kpi-val">{{dash.stats.pendingWithdrawals}}</div>
          <div class="hub-kpi-lbl">Заявок на вывод в обработке</div>
        </div>
      </div>

      <!-- Очередь модерации публикаций -->
      <div class="hub-card" ~if="dash && (dash.pendingQueue || []).length">
        <div class="hub-h">
          <oda-icon icon="carbon:security" :size="18"></oda-icon>
          <span>Очередь модерации ({{dash.pendingQueue.length}})</span>
        </div>
        <table class="hub-tbl">
          <thead>
            <tr><th>Модуль</th><th>Версия</th><th>Автор</th><th>Отчёт проверки</th><th>Действия</th></tr>
          </thead>
          <tbody>
            <tr ~for="dash.pendingQueue">
              <td><b>{{$for.item.moduleLabel}}</b><div style="font-size:11px;opacity:.65;">{{$for.item.moduleId}}</div></td>
              <td>v{{$for.item.version}}</td>
              <td>{{$for.item.authorName || $for.item.authorAccountId}}</td>
              <td style="max-width:360px;font-size:11.5px;">
                <span ~if="$for.item.report">{{$for.item.report.decision}}<span ~if="$for.item.report.reasons && $for.item.report.reasons.length">: {{$for.item.report.reasons.join('; ')}}</span></span>
                <span ~if="!$for.item.report" style="opacity:.65;">Отчёт ещё не сформирован</span>
              </td>
              <td style="display:flex;gap:6px;flex-wrap:wrap;">
                <button ~if="$for.item.report && $for.item.report.ai && $for.item.report.ai.unavailable" class="hub-btn" :disabled="busy" @tap="aiModerate($for.item)">ИИ-проверка</button>
                <button class="hub-btn" primary :disabled="busy" @tap="moderateQueue($for.item, true)">Одобрить</button>
                <button class="hub-btn" :disabled="busy" @tap="moderateQueue($for.item, false)">Отклонить</button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <!-- Витрина модулей -->
      <div class="hub-card" ~if="dash">
        <div class="hub-h">
          <oda-icon icon="carbon:store" :size="18"></oda-icon>
          <span>Каталог витрины ({{(dash.modules || []).length}})</span>
        </div>
        <table class="hub-tbl" ~if="(dash.modules || []).length">
          <thead>
            <tr>
              <th>Модуль</th>
              <th>Категория</th>
              <th>Автор</th>
              <th>Версия</th>
              <th>Цена (₽)</th>
              <th>Продаж</th>
              <th>Статус</th>
              <th>Действия</th>
            </tr>
          </thead>
          <tbody>
            <tr ~for="dash.modules">
              <td><b>{{$for.item.label}}</b><div style="font-size:11px;opacity:.65;">{{$for.item.moduleId}}</div></td>
              <td>{{$for.item.category || '—'}}</td>
              <td>{{$for.item.authorName || $for.item.authorAccountId}}</td>
              <td>v{{$for.item.version}}</td>
              <td>{{$for.item.price}} ₽</td>
              <td>{{$for.item.salesCount}}</td>
              <td>{{$for.item.status}}</td>
              <td style="display:flex;gap:6px;">
                <button class="hub-btn" :disabled="busy" @tap="promptPrice($for.item)">Цена</button>
                <button class="hub-btn" :disabled="busy" @tap="toggleStatus($for.item)">{{$for.item.status === 'active' ? 'Скрыть' : 'Показать'}}</button>
              </td>
            </tr>
          </tbody>
        </table>
        <div ~if="!(dash.modules || []).length" style="opacity:.65;font-size:12.5px;">
          Витрина пока пуста. Публикации появляются после действия «Публиковать» в плагине «Продавец» и одобрения модерации.
        </div>
      </div>

      <!-- Кошельки work-wallet и ручное зачисление -->
      <div class="hub-card" ~if="dash">
        <div class="hub-h">
          <oda-icon icon="carbon:wallet" :size="18" fill="#d97706"></oda-icon>
          <span>Кошельки work-wallet ({{(dash.wallets || []).length}})</span>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
          <input class="hub-in" type="text" ::value="creditAccountId" placeholder="ID аккаунта (напр. ACC-001)" style="min-width:180px;" />
          <input class="hub-in" type="number" min="1" step="100" ::value="creditAmount" style="width:110px;" />
          <input class="hub-in" type="text" ::value="creditTitle" placeholder="Комментарий к проводке" style="flex:1;min-width:180px;" />
          <button class="hub-btn" primary :disabled="busy" @tap="creditAdmin">Зачислить в work-wallet</button>
        </div>
        <table class="hub-tbl" ~if="(dash.wallets || []).length">
          <thead>
            <tr><th>Аккаунт</th><th>Баланс work-wallet</th></tr>
          </thead>
          <tbody>
            <tr ~for="dash.wallets">
              <td>{{$for.item.accountId}}</td>
              <td><b>{{$for.item.balance}} ₽</b></td>
            </tr>
          </tbody>
        </table>
      </div>

      <!-- Заявки на вывод в фиат -->
      <div class="hub-card" ~if="dash">
        <div class="hub-h">
          <oda-icon icon="carbon:money" :size="18"></oda-icon>
          <span>Заявки на вывод в фиат ({{(dash.withdrawals || []).length}})</span>
        </div>
        <table class="hub-tbl" ~if="(dash.withdrawals || []).length">
          <thead>
            <tr>
              <th>№</th>
              <th>Аккаунт</th>
              <th>Сумма</th>
              <th>Реквизиты</th>
              <th>Статус</th>
              <th>Действия</th>
            </tr>
          </thead>
          <tbody>
            <tr ~for="dash.withdrawals">
              <td>{{$for.item.withdrawalId}}</td>
              <td>{{$for.item.accountId}}</td>
              <td><b>{{$for.item.amount}} ₽</b></td>
              <td>{{$for.item.requisites && $for.item.requisites.details ? $for.item.requisites.details : JSON.stringify($for.item.requisites)}}</td>
              <td>{{$for.item.status}}</td>
              <td style="display:flex;gap:6px;">
                <button ~if="$for.item.status === 'pending'" class="hub-btn" primary :disabled="busy" @tap="resolveWithdrawal($for.item, true)">Выплачено</button>
                <button ~if="$for.item.status === 'pending'" class="hub-btn" :disabled="busy" @tap="resolveWithdrawal($for.item, false)">Отклонить (сторно)</button>
              </td>
            </tr>
          </tbody>
        </table>
        <div ~if="!(dash.withdrawals || []).length" style="opacity:.65;font-size:12.5px;">Заявок на вывод пока нет.</div>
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
    creditTitle: 'Пополнение work-wallet по счёту',
    async attached() {
      if ((this.pluginSource || this.$item) && !this.dash)
        await this.loadDashboard(this.pluginSource || this.$item);
    },
    async loadDashboard(item) {
      const target = item || this.pluginSource || this.$item;
      if (!target?.fetch) return;
      this.loading = true;
      try {
        this.dash = await target.fetch('hub_dashboard');
      }
      catch (e) {
        this.noticeError = true;
        this.noticeText = String(e?.message || e);
      }
      finally {
        this.loading = false;
      }
    },
    async activateRoutes() {
      if (!(this.pluginSource || this.$item)?.fetch || this.busy) return;
      this.busy = true;
      this.noticeText = '';
      this.noticeError = false;
      try {
        await (this.pluginSource || this.$item).fetch('hub_activate_routes', {}, JSON.stringify({}));
        this.noticeText = 'HTTP-маршрут /api/marketplace активирован на корневом сервере (кошелёк /api/wallet обслуживает billing).';
      }
      catch (e) {
        this.noticeError = true;
        this.noticeText = String(e?.message || e);
      }
      finally {
        this.busy = false;
      }
    },
    async aiModerate(q) {
      if (!(this.pluginSource || this.$item)?.fetch || this.busy) return;
      this.busy = true;
      this.noticeText = '';
      this.noticeError = false;
      try {
        const res = await (this.pluginSource || this.$item).fetch('hub_ai_moderate', {}, JSON.stringify({
          moduleId: q.moduleId,
          version: q.version,
        }));
        this.noticeError = false;
        this.noticeText = res?.ai?.approve
          ? `ИИ-экспертиза версии v${q.version} пройдена: ${res.ai.reason || 'рисков не найдено'}.`
          : `ИИ-экспертиза: ${res?.ai?.reason || res?.ai?.error || 'риски не подтверждены — оставлено в очереди'}.`;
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
    async moderateQueue(q, approve) {
      if (!(this.pluginSource || this.$item)?.fetch || this.busy) return;
      let note = '';
      if (!approve) {
        const input = window.prompt('Причина отклонения:', 'Не прошло экспертизу');
        if (input === null) return;
        note = input;
      }
      this.busy = true;
      this.noticeText = '';
      this.noticeError = false;
      try {
        await (this.pluginSource || this.$item).fetch('hub_moderate_listing', {}, JSON.stringify({
          moduleId: q.moduleId,
          version: q.version,
          approve,
          note,
        }));
        this.noticeError = false;
        this.noticeText = approve
          ? `Версия v${q.version} модуля «${q.moduleLabel}» одобрена и опубликована.`
          : `Версия v${q.version} модуля «${q.moduleLabel}» отклонена.`;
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
    async promptPrice(m) {
      const val = window.prompt(`Новая цена для модуля «${m.label}» (₽):`, String(m.price));
      if (val == null) return;
      this.busy = true;
      try {
        await (this.pluginSource || this.$item).fetch('hub_update_listing', {}, JSON.stringify({ moduleId: m.moduleId, price: Number(val) }));
        this.noticeError = false;
        this.noticeText = `Цена модуля «${m.label}» обновлена до ${val} ₽.`;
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
    async toggleStatus(m) {
      this.busy = true;
      try {
        const nextStatus = m.status === 'active' ? 'hidden' : 'active';
        await (this.pluginSource || this.$item).fetch('hub_update_listing', {}, JSON.stringify({ moduleId: m.moduleId, status: nextStatus }));
        this.noticeError = false;
        this.noticeText = `Статус модуля «${m.label}» изменён на ${nextStatus}.`;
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
    async creditAdmin() {
      if (!this.creditAccountId.trim()) return;
      this.busy = true;
      try {
        const res = await (this.pluginSource || this.$item).fetch('hub_wallet_credit', {}, JSON.stringify({
          accountId: this.creditAccountId.trim(),
          amount: Number(this.creditAmount),
          title: this.creditTitle,
        }));
        this.noticeError = false;
        this.noticeText = `Средства зачислены. Баланс ${this.creditAccountId.trim()}: ${res.balance} ₽.`;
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
    async resolveWithdrawal(w, approve) {
      this.busy = true;
      try {
        await (this.pluginSource || this.$item).fetch('hub_resolve_withdrawal', {}, JSON.stringify({
          withdrawalId: w.withdrawalId,
          approve,
        }));
        this.noticeError = false;
        this.noticeText = approve
          ? `Выплата ${w.withdrawalId} (${w.amount} ₽) подтверждена.`
          : `Заявка ${w.withdrawalId} отклонена, средства возвращены сторно в work-wallet.`;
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
  },
};
