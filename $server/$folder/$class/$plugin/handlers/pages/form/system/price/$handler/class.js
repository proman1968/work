export default {
  label: 'Прайс',
  description: 'Тарифная политика плагина: цена, модель оплаты, бесплатный порог, слоты проектов и состояние лицензии',
  icon: 'carbon:currency',
  order: 27,
  roles: ['BOSS'],
  component: {
    imports: 'oda//icon',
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
        .pr-card {
          border: 1px solid var(--border-color);
          border-radius: 12px;
          background: var(--header-background);
          padding: 16px 18px;
          display: flex;
          flex-direction: column;
          gap: 12px;
        }
        .pr-title {
          font-size: 14.5px;
          font-weight: 700;
          display: flex;
          align-items: center;
          gap: 8px;
        }
        .pr-muted {
          font-size: 12.5px;
          opacity: 0.72;
          line-height: 1.45;
        }
        .pr-notice {
          padding: 10px 13px;
          border-radius: 9px;
          font-size: 12.5px;
          background: var(--success-soft);
          color: var(--success-color);
        }
        .pr-notice[error] {
          background: var(--error-soft);
          color: var(--error-color);
        }
        .pr-grid {
          display: grid;
          grid-template-columns: repeat(auto-fit, minmax(210px, 1fr));
          gap: 12px;
        }
        .pr-field {
          display: flex;
          flex-direction: column;
          gap: 5px;
        }
        .pr-field label {
          font-size: 12px;
          font-weight: 600;
          opacity: 0.8;
        }
        .pr-field input, .pr-field select {
          padding: 8px 10px;
          border-radius: 8px;
          border: 1px solid var(--border-color);
          background: var(--content-background);
          color: var(--content-color, inherit);
          font-size: 13px;
          font-family: inherit;
        }
        .pr-pill {
          display: inline-flex;
          align-items: center;
          gap: 5px;
          padding: 3px 9px;
          border-radius: 999px;
          font-size: 11.5px;
          font-weight: 600;
          background: var(--success-soft);
          color: var(--success-color);
        }
        .pr-pill[warn] {
          background: var(--error-soft);
          color: var(--error-color);
        }
        .pr-pill[info] {
          background: var(--info-soft);
          color: var(--info-color);
        }
        .pr-kpi-row {
          display: grid;
          grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
          gap: 10px;
        }
        .pr-kpi {
          border: 1px solid var(--border-color);
          border-radius: 10px;
          padding: 10px 12px;
        }
        .pr-kpi-val {
          font-size: 20px;
          font-weight: 700;
        }
        .pr-kpi-lbl {
          font-size: 11.5px;
          opacity: 0.7;
        }
        .pr-btn {
          display: inline-flex;
          align-items: center;
          gap: 6px;
          padding: 8px 14px;
          border-radius: 8px;
          border: 1px solid var(--border-color);
          background: var(--content-background);
          color: var(--content-color, inherit);
          font-size: 13px;
          font-weight: 600;
          cursor: pointer;
        }
        .pr-btn[primary] {
          background: var(--accent-color);
          border-color: var(--accent-color);
          color: var(--accent-back);
        }
        .pr-btn:disabled {
          opacity: 0.55;
          cursor: default;
        }
      </style>

      <div ~if="noticeText" class="pr-notice" :error="noticeError">{{noticeText}}</div>
      <div ~if="loading" class="pr-muted">Загрузка тарифа и лицензии…</div>

      <div ~if="!loading && state" class="pr-card">
        <div class="pr-title">
          <oda-icon icon="carbon:certificate" :size="18"></oda-icon>
          <span>Лицензия плагина</span>
          <span class="pr-pill" :ok="state.licenseState && state.licenseState.allowed" :warn="!(state.licenseState && state.licenseState.allowed)">
            {{state.licenseState && state.licenseState.message ? state.licenseState.message : 'Бесплатно'}}
          </span>
        </div>
        <div class="pr-muted">
          Проектов/установок в «Пользователях» подключено: <b>{{state.projectsUsed}}</b>
          · Бесплатный порог: <b>{{state.pricing.freeProjects}}</b>
          · Модель: <b>{{state.pricing.model === 'one_time' ? 'разовая покупка' : 'подписка'}}</b>
          · Период: <b>{{state.pricing.period === 'year' ? 'год' : 'месяц'}}</b>
          · Единица: <b>{{state.pricing.unit === 'per_server' ? 'на сервер' : 'за проект'}}</b>
          · Статус: <b>{{state.licenseState ? state.licenseState.state : '—'}}</b>
        </div>
        <div class="pr-muted" ~if="state.author">
          Автор: {{state.author.ownerAccountId || state.author.nodeFingerprint || 'локальный автор'}} ·
          <span class="pr-pill" :ok="state.authorVerified" :warn="!state.authorVerified">{{state.authorVerified ? 'Подпись авторства действительна' : 'Подпись авторства не проверена'}}</span>
        </div>
        <div class="pr-muted" ~if="state.licenseState && state.licenseState.grace">
          Действует grace-период до {{state.licenseState.graceUntil ? new Date(state.licenseState.graceUntil).toLocaleString('ru-RU') : '—'}}. После окончания методы плагина будут остановлены, а данные пользователя останутся доступны на чтение и экспорт.
        </div>
      </div>

      <!-- Редактор тарифа (свой плагин) -->
      <div ~if="!loading && state && state.mode === 'edit'" class="pr-card">
        <div class="pr-title">
          <oda-icon icon="carbon:edit" :size="18"></oda-icon>
          <span>Тарифная политика («Система → Прайс»)</span>
          <span class="pr-pill info">Автор</span>
        </div>
        <div class="pr-muted">
          Если тариф не заполнен, действует значение по умолчанию: <b>100 ₽/мес за проект, первый проект бесплатно</b>.
          Минимальная цена авторского плагина — 100 ₽ (0 ₽ доступно только официальным плагинам ODANT).
        </div>
        <div class="pr-grid">
          <div class="pr-field">
            <label>Модель оплаты</label>
            <select ::value="form.model">
              <option value="subscription">Подписка (периодическая)</option>
              <option value="one_time">Разовая покупка (вечная лицензия)</option>
            </select>
          </div>
          <div class="pr-field">
            <label>Период подписки</label>
            <select ::value="form.period">
              <option value="month">Месяц</option>
              <option value="year">Год</option>
            </select>
          </div>
          <div class="pr-field">
            <label>Единица учёта</label>
            <select ::value="form.unit">
              <option value="per_project">За каждый проект</option>
              <option value="per_server">На весь сервер</option>
            </select>
          </div>
          <div class="pr-field">
            <label>Цена, ₽ (минимум 100)</label>
            <input type="number" min="100" step="10" ::value="form.price" />
          </div>
          <div class="pr-field">
            <label>Бесплатных проектов (0 — без бесплатного порога)</label>
            <input type="number" min="0" step="1" ::value="form.freeProjects" :disabled="form.unit === 'per_server' || Number(form.trialDays) > 0" />
          </div>
          <div class="pr-field">
            <label>Пробный период, дней (0 — не используется)</label>
            <input type="number" min="0" step="1" ::value="form.trialDays" />
          </div>
          <div class="pr-field">
            <label>Скидка за год, % (0–50)</label>
            <input type="number" min="0" max="50" step="5" ::value="form.yearlyDiscountPercent" />
          </div>
        </div>
        <div class="pr-muted">
          Пример расчёта для 2 проектов: клиент платит <b>{{quoteAmount}} ₽</b>, автор получает <b>{{quoteAuthor}} ₽</b> (70%), комиссия WORK — <b>{{quotePlatform}} ₽</b> (30%).
        </div>
        <div>
          <button class="pr-btn" primary :disabled="busy" @tap="savePricing()">
            <oda-icon icon="icons:save" :size="16"></oda-icon>
            <span>Сохранить тариф</span>
          </button>
        </div>
      </div>

      <!-- Read-only карточка покупателя (чужой установленный плагин) -->
      <div ~if="!loading && state && state.mode === 'card'" class="pr-card">
        <div class="pr-title">
          <oda-icon icon="carbon:store" :size="18"></oda-icon>
          <span>Тариф и лицензия установленного плагина</span>
          <span class="pr-pill info">Покупатель</span>
        </div>
        <div class="pr-kpi-row">
          <div class="pr-kpi">
            <div class="pr-kpi-val">{{state.pricing.price}} ₽</div>
            <div class="pr-kpi-lbl">за {{state.pricing.unit === 'per_server' ? 'сервер' : 'проект'}} / {{state.pricing.model === 'one_time' ? 'навсегда' : (state.pricing.period === 'year' ? 'год' : 'месяц')}}</div>
          </div>
          <div class="pr-kpi">
            <div class="pr-kpi-val">{{state.projectsUsed}}</div>
            <div class="pr-kpi-lbl">активных установок (проекты и «Пользователи»)</div>
          </div>
          <div class="pr-kpi">
            <div class="pr-kpi-val">{{state.licenseState && state.licenseState.maxProjects != null ? state.licenseState.maxProjects : '∞'}}</div>
            <div class="pr-kpi-lbl">слотов в лицензии</div>
          </div>
          <div class="pr-kpi">
            <div class="pr-kpi-val">{{state.licenseState && state.licenseState.expiresAt ? new Date(state.licenseState.expiresAt).toLocaleDateString('ru-RU') : '—'}}</div>
            <div class="pr-kpi-lbl">действует до</div>
          </div>
        </div>
        <div class="pr-muted">
          Пополнение кошелька, докупка слотов и продление выполняются через привязанный аккаунт владельца в личном кабинете сервера поддержки (единый биллинг WORK: 70% автору, 30% платформе).
        </div>
      </div>
    `,
    $item: {
      $def: null,
      set(n) {
        if (n) this.loadState(n);
      }
    },
    loading: false,
    busy: false,
    state: null,
    noticeText: '',
    noticeError: false,
    form: {
      model: 'subscription',
      period: 'month',
      unit: 'per_project',
      price: 100,
      freeProjects: 1,
      trialDays: 0,
      yearlyDiscountPercent: 0,
      paidMajor: true,
    },
    get quoteAmount() { return Number(this.state?.quote?.amount || 0); },
    get quoteAuthor() { return Number(this.state?.quote?.authorShare || 0); },
    get quotePlatform() { return Number(this.state?.quote?.platformShare || 0); },
    async attached() {
      if (this.$item && !this.state)
        await this.loadState(this.$item);
    },
    async loadState(item) {
      if (!item?.fetch) return;
      this.loading = true;
      this.noticeText = '';
      this.noticeError = false;
      try {
        const res = await item.fetch('plugin_pricing_state');
        this.state = res;
        const p = res?.pricing || {};
        this.form = {
          model: p.model === 'one_time' ? 'one_time' : 'subscription',
          period: p.period === 'year' ? 'year' : 'month',
          unit: p.unit === 'per_server' ? 'per_server' : 'per_project',
          price: Number(p.price ?? 100),
          freeProjects: Number(p.freeProjects ?? 1),
          trialDays: Number(p.trialDays || 0),
          yearlyDiscountPercent: Number(p.yearlyDiscountPercent || 0),
          paidMajor: p.paidMajor !== false,
        };
      }
      catch (e) {
        this.noticeError = true;
        this.noticeText = String(e?.message || e);
      }
      finally {
        this.loading = false;
      }
    },
    async savePricing() {
      if (!this.$item?.fetch || this.busy) return;
      this.busy = true;
      this.noticeText = '';
      this.noticeError = false;
      try {
        const res = await this.$item.fetch('plugin_pricing_save', {}, JSON.stringify({
          model: this.form.model,
          period: this.form.period,
          unit: this.form.unit,
          price: Number(this.form.price) || 100,
          freeProjects: Number(this.form.freeProjects) || 0,
          trialDays: Number(this.form.trialDays) || 0,
          yearlyDiscountPercent: Number(this.form.yearlyDiscountPercent) || 0,
          paidMajor: this.form.paidMajor !== false,
        }));
        this.noticeError = false;
        this.noticeText = `Тариф сохранён: ${res.pricing.price} ₽ (${res.pricing.model === 'one_time' ? 'разово' : (res.pricing.period === 'year' ? 'год' : 'мес')}), бесплатных проектов: ${res.pricing.freeProjects}.`;
        this.$item.reset?.();
        await this.loadState(this.$item);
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
