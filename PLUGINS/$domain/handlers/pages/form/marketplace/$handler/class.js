export default {
  label: 'Модули и Маркетплейс',
  description: 'Поиск установленных модулей, витрина Маркетплейса WORK и кошелёк work-wallet',
  icon: 'carbon:store',
  order: 5,
  default: true,
  allowSave: false,
  component: {
    imports: 'oda//icon, oda//button',
    template: /* html */`
      <style>
        :host {
          @apply --vertical;
          @apply --flex;
          overflow: hidden;
          background: var(--content-background);
          color: var(--content-color);
        }
        .mp-topbar {
          display: flex;
          flex-wrap: wrap;
          align-items: center;
          gap: 12px;
          padding: 14px 18px;
          border-bottom: 1px solid var(--border-color, #e2e8f0);
          background: var(--header-background, #fff);
        }
        .mp-search-wrap {
          flex: 1 1 280px;
          display: flex;
          align-items: center;
          gap: 8px;
          padding: 7px 12px;
          border: 1px solid var(--border-color, #cbd5e1);
          border-radius: 10px;
          background: var(--content-background, #fff);
        }
        .mp-search-wrap input {
          flex: 1;
          border: none;
          outline: none;
          background: transparent;
          color: inherit;
          font-size: 13.5px;
        }
        .mp-tabs {
          display: inline-flex;
          border: 1px solid var(--border-color, #cbd5e1);
          border-radius: 10px;
          overflow: hidden;
        }
        .mp-tab {
          padding: 7px 13px;
          font-size: 12.5px;
          font-weight: 600;
          background: transparent;
          border: none;
          color: inherit;
          cursor: pointer;
        }
        .mp-tab[active] {
          background: #7c3aed;
          color: #fff;
        }
        .mp-wallet-chip {
          display: inline-flex;
          align-items: center;
          gap: 7px;
          padding: 7px 12px;
          border-radius: 10px;
          border: 1px solid rgba(217, 119, 6, 0.35);
          background: rgba(217, 119, 6, 0.09);
          color: #b45309;
          font-size: 12.5px;
          font-weight: 700;
          cursor: pointer;
        }
        .mp-cats {
          display: flex;
          flex-wrap: wrap;
          gap: 6px;
          padding: 10px 18px 0;
        }
        .mp-cat {
          padding: 4px 10px;
          border-radius: 999px;
          border: 1px solid var(--border-color, #cbd5e1);
          background: transparent;
          color: inherit;
          font-size: 12px;
          cursor: pointer;
        }
        .mp-cat[active] {
          background: rgba(124, 58, 237, 0.14);
          border-color: #7c3aed;
          color: #6d28d9;
          font-weight: 600;
        }
        .mp-scroll {
          flex: 1;
          overflow: auto;
          padding: 16px 18px 28px;
          display: flex;
          flex-direction: column;
          gap: 14px;
        }
        .mp-notice {
          padding: 10px 13px;
          border-radius: 9px;
          font-size: 12.5px;
          background: rgba(16, 185, 129, 0.12);
          color: #047857;
        }
        .mp-notice[error] {
          background: rgba(239, 68, 68, 0.12);
          color: #b91c1c;
        }
        .mp-notice[info] {
          background: rgba(59, 130, 246, 0.10);
          color: #1d4ed8;
        }
        .mp-cards {
          display: grid;
          grid-template-columns: repeat(auto-fill, minmax(290px, 1fr));
          gap: 14px;
        }
        .mp-card {
          border: 1px solid var(--border-color, #e2e8f0);
          border-radius: 12px;
          background: var(--header-background, #fff);
          padding: 14px 16px;
          display: flex;
          flex-direction: column;
          gap: 10px;
        }
        .mp-card-head {
          display: flex;
          align-items: flex-start;
          gap: 10px;
        }
        .mp-card-title {
          font-size: 14px;
          font-weight: 700;
          line-height: 1.3;
        }
        .mp-card-sub {
          font-size: 11.5px;
          opacity: 0.68;
          margin-top: 2px;
        }
        .mp-card-desc {
          font-size: 12.5px;
          opacity: 0.82;
          line-height: 1.45;
          flex: 1;
        }
        .mp-card-foot {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          padding-top: 8px;
          border-top: 1px solid var(--border-color, #f1f5f9);
        }
        .mp-badge {
          display: inline-flex;
          align-items: center;
          gap: 4px;
          padding: 3px 8px;
          border-radius: 999px;
          font-size: 11px;
          font-weight: 600;
          background: rgba(100, 116, 139, 0.12);
        }
        .mp-badge[gold] {
          background: rgba(217, 119, 6, 0.14);
          color: #b45309;
        }
        .mp-badge[ok] {
          background: rgba(16, 185, 129, 0.14);
          color: #047857;
        }
        .mp-badge[warn] {
          background: rgba(239, 68, 68, 0.14);
          color: #b91c1c;
        }
        .mp-btn {
          display: inline-flex;
          align-items: center;
          gap: 5px;
          padding: 6px 12px;
          border-radius: 8px;
          border: 1px solid var(--border-color, #cbd5e1);
          background: var(--content-background, #fff);
          color: inherit;
          font-size: 12.5px;
          font-weight: 600;
          cursor: pointer;
        }
        .mp-btn[primary] {
          background: #7c3aed;
          border-color: #7c3aed;
          color: #fff;
        }
        .mp-btn:disabled {
          opacity: 0.55;
          cursor: default;
        }
        .mp-wallet-panel {
          border: 1px solid rgba(217, 119, 6, 0.35);
          border-radius: 12px;
          background: var(--header-background, #fff);
          padding: 14px 16px;
          display: flex;
          flex-direction: column;
          gap: 12px;
        }
        .mp-wallet-grid {
          display: grid;
          grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
          gap: 12px;
        }
        .mp-field {
          display: flex;
          flex-direction: column;
          gap: 4px;
        }
        .mp-field label {
          font-size: 11.5px;
          font-weight: 600;
          opacity: 0.75;
        }
        .mp-field input, .mp-field select {
          padding: 7px 10px;
          border-radius: 8px;
          border: 1px solid var(--border-color, #cbd5e1);
          background: var(--content-background, #fff);
          color: inherit;
          font-size: 12.5px;
        }
        .mp-tx-list {
          max-height: 160px;
          overflow: auto;
          display: flex;
          flex-direction: column;
          gap: 6px;
          font-size: 12px;
        }
        .mp-tx-row {
          display: flex;
          justify-content: space-between;
          gap: 10px;
          padding: 6px 8px;
          border-radius: 7px;
          background: rgba(148, 163, 184, 0.08);
        }
      </style>

      <div class="mp-topbar">
        <div class="mp-search-wrap">
          <oda-icon icon="carbon:search" :size="16"></oda-icon>
          <input type="search" ::value="searchQuery" placeholder="Поиск модулей по названию, категории или описанию…" />
        </div>

        <div class="mp-tabs">
          <button class="mp-tab" :active="activeTab === 'installed'" @tap="setTab('installed')">
            Установленные ({{installedItems.length}})
          </button>
          <button class="mp-tab" :active="activeTab === 'marketplace'" @tap="setTab('marketplace')">
            Маркетплейс WORK ({{catalogItems.length}})
          </button>
          <button class="mp-tab" :active="activeTab === 'mine'" @tap="setTab('mine')">
            Мои публикации ({{mySaleItems.length}})
          </button>
        </div>

        <button class="mp-wallet-chip" @tap="walletOpen = !walletOpen" title="Открыть кошелёк work-wallet">
          <oda-icon icon="carbon:wallet" :size="16" fill="#d97706"></oda-icon>
          <span>work-wallet: {{walletBalance}} ₽</span>
        </button>

        <button class="mp-btn" @tap="reloadAll" :disabled="loading" title="Обновить каталог и кошелёк">
          <oda-icon icon="icons:refresh" :size="16"></oda-icon>
        </button>
      </div>

      <div class="mp-cats" ~if="categories.length > 1">
        <button class="mp-cat" :active="!activeCategory" @tap="activeCategory = ''">Все категории</button>
        <button class="mp-cat" ~for="c in categories" :active="activeCategory === c" @tap="activeCategory = c">{{c}}</button>
      </div>

      <div class="mp-scroll">
        <div ~if="noticeText" class="mp-notice" :error="noticeError" :info="noticeInfo">{{noticeText}}</div>

        <!-- Раскрываемая панель work-wallet -->
        <div ~if="walletOpen" class="mp-wallet-panel">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;">
            <div style="font-size:15px;font-weight:700;display:flex;align-items:center;gap:8px;">
              <oda-icon icon="carbon:wallet" :size="18" fill="#d97706"></oda-icon>
              <span>Кошелёк work-wallet · Баланс: {{walletBalance}} ₽</span>
            </div>
            <button class="mp-btn" @tap="walletOpen = false">Скрыть</button>
          </div>

          <div ~if="walletOffline" class="mp-notice" info>
            Кошелёк недоступен офлайн ({{walletError || 'подключите токен владельца сервера поддержки в разделе Лицензирование'}}).
          </div>

          <div class="mp-wallet-grid">
            <div class="mp-field">
              <label>Пополнить work-wallet (₽)</label>
              <div style="display:flex;gap:8px;">
                <input type="number" min="100" step="100" ::value="topupAmount" style="flex:1;" />
                <select ::value="topupMethod">
                  <option value="yookassa">ЮKassa</option>
                  <option value="invoice">Счёт-договор</option>
                </select>
                <button class="mp-btn" primary :disabled="busy" @tap="doTopup">Пополнить</button>
              </div>
            </div>

            <div class="mp-field">
              <label>Вывод в фиат (минимум 1 000 ₽)</label>
              <div style="display:flex;gap:8px;flex-wrap:wrap;">
                <input type="number" min="1000" step="100" ::value="withdrawAmount" style="width:110px;" />
                <input type="text" ::value="withdrawRequisites" placeholder="Реквизиты (карта / СБП / ИНН и р/с)" style="flex:1;min-width:160px;" />
                <button class="mp-btn" :disabled="busy" @tap="doWithdraw">Вывести</button>
              </div>
            </div>
          </div>

          <div ~if="walletTransactions.length">
            <div style="font-size:12px;font-weight:700;margin-bottom:6px;opacity:.75;">Последние операции</div>
            <div class="mp-tx-list">
              <div class="mp-tx-row" ~for="tx in walletTransactions.slice(0, 15)">
                <span>{{tx.title || tx.kind}}</span>
                <b>{{tx.amount > 0 ? '+' : ''}}{{tx.amount}} ₽</b>
              </div>
            </div>
          </div>
        </div>

        <!-- Вкладка 1: Установленные модули -->
        <div ~if="activeTab === 'installed'" class="mp-cards">
          <div class="mp-card" ~for="m in filteredInstalled">
            <div class="mp-card-head">
              <oda-icon :icon="m.icon || 'odant:module'" :size="24" :fill="m.color || '#7c3aed'"></oda-icon>
              <div style="flex:1;min-width:0;">
                <div class="mp-card-title">{{m.label}}</div>
                <div class="mp-card-sub">{{m.category || 'Корень'}} · v{{m.version}}</div>
              </div>
              <span ~if="m.forSale" class="mp-badge" gold>
                <oda-icon icon="carbon:currency" :size="12" fill="#d97706"></oda-icon>
                {{m.price}} ₽
              </span>
            </div>
            <div class="mp-card-desc">{{m.description || 'Модуль WORK'}}</div>
            <div class="mp-card-foot">
              <span class="mp-badge" :ok="m.hasLicense && !m.disabled" :warn="!m.hasLicense">
                {{!m.hasLicense ? 'Нет лицензии' : (m.disabled ? 'Выключен' : 'Установлен')}}
              </span>
              <div style="display:flex;gap:6px;">
                <button ~if="hasUpdateFor(m)" class="mp-btn" primary :disabled="busy" @tap="updateModule(m)">
                  Обновить до v{{hasUpdateFor(m)}}
                </button>
                <button class="mp-btn" @tap="openModule(m)">Открыть</button>
              </div>
            </div>
          </div>
          <div ~if="!loading && !filteredInstalled.length" style="opacity:.65;font-size:13px;">
            Ничего не найдено среди установленных модулей.
            <button class="mp-btn" style="margin-left:8px;" @tap="setTab('marketplace')">Искать в Маркетплейсе WORK →</button>
          </div>
        </div>

        <!-- Вкладка 2: Витрина Маркетплейса WORK -->
        <div ~if="activeTab === 'marketplace'">
          <div ~if="catalogOffline" class="mp-notice" info style="margin-bottom:12px;">
            Витрина Маркетплейса WORK ({{hubUrl}}) сейчас недоступна: {{catalogError}}.
            Проверьте подключение к сети или токен владельца в разделе «Лицензирование».
          </div>
          <div class="mp-cards">
            <div class="mp-card" ~for="m in filteredCatalog">
              <div class="mp-card-head">
                <oda-icon :icon="m.icon || 'odant:module'" :size="24" :fill="m.color || '#7c3aed'"></oda-icon>
                <div style="flex:1;min-width:0;">
                  <div class="mp-card-title">{{m.label}}</div>
                  <div class="mp-card-sub">{{m.category || 'Общее'}} · v{{m.version}} · {{m.authorName || 'ODANT'}}</div>
                </div>
                <span class="mp-badge" gold>{{m.price === 0 ? 'Бесплатно' : (m.price + ' ₽')}}</span>
              </div>
              <div class="mp-card-desc">{{m.summary || 'Расширение для платформы WORK'}}</div>
              <div class="mp-card-foot">
                <span class="mp-badge" :ok="isInstalled(m.moduleId)">
                  {{isInstalled(m.moduleId) ? 'Установлен' : ('Продаж: ' + (m.salesCount || 0))}}
                </span>
                <div style="display:flex;gap:6px;">
                  <button ~if="!isInstalled(m.moduleId)" class="mp-btn" primary :disabled="busy" @tap="buyModule(m)">
                    {{m.price === 0 ? 'Установить' : ('Купить за ' + m.price + ' ₽')}}
                  </button>
                  <button ~if="isInstalled(m.moduleId) && hasRemoteNewer(m)" class="mp-btn" primary :disabled="busy" @tap="updateFromCatalog(m)">
                    Обновить до v{{m.version}}
                  </button>
                  <button ~if="isInstalled(m.moduleId) && !hasRemoteNewer(m)" class="mp-btn" @tap="openByModuleId(m.moduleId)">
                    Открыть
                  </button>
                </div>
              </div>
            </div>
          </div>
          <div ~if="!loading && !catalogOffline && !filteredCatalog.length" style="opacity:.65;font-size:13px;">
            На витрине пока нет модулей по вашему запросу.
          </div>
        </div>

        <!-- Вкладка 3: Мои публикации -->
        <div ~if="activeTab === 'mine'" class="mp-cards">
          <div class="mp-card" ~for="m in filteredMine">
            <div class="mp-card-head">
              <oda-icon :icon="m.icon || 'odant:module'" :size="24" :fill="m.color || '#7c3aed'"></oda-icon>
              <div style="flex:1;min-width:0;">
                <div class="mp-card-title">{{m.label}}</div>
                <div class="mp-card-sub">{{m.category || 'Корень'}} · v{{m.version}}</div>
              </div>
              <span class="mp-badge" gold>
                <oda-icon icon="carbon:currency" :size="12" fill="#d97706"></oda-icon>
                {{m.price}} ₽
              </span>
            </div>
            <div class="mp-card-desc">{{m.description || 'Выставлен на продажу в Маркетплейсе WORK'}}</div>
            <div class="mp-card-foot">
              <span class="mp-badge" ok>В продаже</span>
              <button class="mp-btn" @tap="openModule(m, 'system/marketplace')">Настроить цену</button>
            </div>
          </div>
          <div ~if="!loading && !filteredMine.length" style="opacity:.65;font-size:13px;">
            У вас пока нет модулей с признаком «Для продажи». Разработайте модуль в проекте, опубликуйте его в WORK и включите продажу во вкладке «Система → Маркетплейс».
          </div>
        </div>
      </div>
    `,
    $item: {
      $def: null,
      set(n) {
        if (n) this.reloadAll(n);
      }
    },
    loading: false,
    busy: false,
    activeTab: 'installed',
    searchQuery: '',
    activeCategory: '',
    installedItems: [],
    catalogItems: [],
    catalogOffline: false,
    catalogError: '',
    hubUrl: '',
    walletOpen: false,
    walletOffline: false,
    walletError: '',
    walletBalance: 0,
    walletTransactions: [],
    topupAmount: 1000,
    topupMethod: 'yookassa',
    withdrawAmount: 1000,
    withdrawRequisites: '',
    noticeText: '',
    noticeError: false,
    noticeInfo: false,
    get mySaleItems() {
      return (this.installedItems || []).filter(m => m.forSale);
    },
    get categories() {
      const src = this.activeTab === 'marketplace'
        ? this.catalogItems
        : (this.activeTab === 'mine' ? this.mySaleItems : this.installedItems);
      return [...new Set((src || []).map(m => m.category).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'ru'));
    },
    _matches(m) {
      if (this.activeCategory && m.category !== this.activeCategory)
        return false;
      const q = String(this.searchQuery || '').trim().toLowerCase();
      if (!q) return true;
      const hay = `${m.label || ''} ${m.category || ''} ${m.description || ''} ${m.summary || ''} ${m.authorName || ''} ${m.moduleId || ''}`.toLowerCase();
      return hay.includes(q);
    },
    get filteredInstalled() {
      return (this.installedItems || []).filter(m => this._matches(m));
    },
    get filteredCatalog() {
      return (this.catalogItems || []).filter(m => this._matches(m));
    },
    get filteredMine() {
      return (this.mySaleItems || []).filter(m => this._matches(m));
    },
    setTab(tab) {
      this.activeTab = tab;
      this.activeCategory = '';
    },
    isInstalled(moduleId) {
      return (this.installedItems || []).some(x => x.moduleId === moduleId);
    },
    _cmpVer(a, b) {
      const pa = String(a || '0.0.0').split('.').map(n => parseInt(n, 10) || 0);
      const pb = String(b || '0.0.0').split('.').map(n => parseInt(n, 10) || 0);
      for (let i = 0; i < 3; i++) {
        if ((pa[i] || 0) > (pb[i] || 0)) return 1;
        if ((pa[i] || 0) < (pb[i] || 0)) return -1;
      }
      return 0;
    },
    hasUpdateFor(localMod) {
      const rem = (this.catalogItems || []).find(c => c.moduleId === localMod.moduleId);
      if (rem && this._cmpVer(rem.version, localMod.version) > 0)
        return rem.version;
      return '';
    },
    hasRemoteNewer(rem) {
      const loc = (this.installedItems || []).find(x => x.moduleId === rem.moduleId);
      return Boolean(loc && this._cmpVer(rem.version, loc.version) > 0);
    },
    async attached() {
      if (this.$item && !this.installedItems.length)
        await this.reloadAll(this.$item);
    },
    async reloadAll(item) {
      const target = item || this.$item;
      if (!target?.fetch) return;
      this.loading = true;
      try {
        const [inst, cat, wal] = await Promise.all([
          target.fetch('marketplace_installed').catch(() => ({ items: [] })),
          target.fetch('marketplace_catalog').catch(e => ({ ok: false, offline: true, error: String(e?.message || e), items: [] })),
          target.fetch('wallet_summary').catch(e => ({ ok: false, offline: true, error: String(e?.message || e), balance: 0, transactions: [] })),
        ]);
        this.installedItems = Array.isArray(inst?.items) ? inst.items : [];
        this.hubUrl = inst?.hubUrl || cat?.hubUrl || '';
        this.catalogItems = Array.isArray(cat?.items) ? cat.items : [];
        this.catalogOffline = Boolean(cat?.offline);
        this.catalogError = cat?.error || '';
        this.walletOffline = Boolean(wal?.offline);
        this.walletError = wal?.error || '';
        this.walletBalance = Number(wal?.balance || 0);
        this.walletTransactions = Array.isArray(wal?.transactions) ? wal.transactions : [];
      }
      finally {
        this.loading = false;
      }
    },
    openModule(m, view = '') {
      const base = String(this.$item?.short || '/PLUGINS').replace(/\/+$/, '');
      const url = encodeURI(`${base}/${m.relPath}/~/handlers//form/` + (view ? `?view=${view}` : ''));
      window.open(url, '_blank');
    },
    openByModuleId(moduleId) {
      const loc = (this.installedItems || []).find(x => x.moduleId === moduleId);
      if (loc) this.openModule(loc);
    },
    async buyModule(m) {
      if (!this.$item?.fetch || this.busy) return;
      this.busy = true;
      this.noticeText = '';
      this.noticeError = false;
      this.noticeInfo = false;
      try {
        const res = await this.$item.fetch('marketplace_buy', {}, JSON.stringify({ moduleId: m.moduleId }));
        this.noticeText = `Модуль «${m.label}» установлен (v${res.version}). Баланс work-wallet: ${res.walletBalance ?? this.walletBalance} ₽.`;
        await this.reloadAll();
      }
      catch (e) {
        this.noticeError = true;
        this.noticeText = String(e?.message || e);
      }
      finally {
        this.busy = false;
      }
    },
    async updateModule(localMod) {
      if (!this.$item?.fetch || this.busy) return;
      this.busy = true;
      this.noticeText = '';
      this.noticeError = false;
      try {
        const res = await this.$item.fetch('marketplace_update', {}, JSON.stringify({
          moduleId: localMod.moduleId,
          relPath: localMod.relPath,
        }));
        this.noticeText = `Модуль «${localMod.label}» обновлён до v${res.version} (секреты и проектные настройки сохранены).`;
        await this.reloadAll();
      }
      catch (e) {
        this.noticeError = true;
        this.noticeText = String(e?.message || e);
      }
      finally {
        this.busy = false;
      }
    },
    async updateFromCatalog(rem) {
      const loc = (this.installedItems || []).find(x => x.moduleId === rem.moduleId);
      if (loc) await this.updateModule(loc);
    },
    async doTopup() {
      if (!this.$item?.fetch || this.busy) return;
      this.busy = true;
      this.noticeText = '';
      this.noticeError = false;
      try {
        const res = await this.$item.fetch('wallet_topup', {}, JSON.stringify({
          amount: Number(this.topupAmount),
          paymentMethod: this.topupMethod,
        }));
        this.noticeText = res.message || `Запрос на пополнение ${this.topupAmount} ₽ создан.`;
        await this.reloadAll();
      }
      catch (e) {
        this.noticeError = true;
        this.noticeText = String(e?.message || e);
      }
      finally {
        this.busy = false;
      }
    },
    async doWithdraw() {
      if (!this.$item?.fetch || this.busy) return;
      this.busy = true;
      this.noticeText = '';
      this.noticeError = false;
      try {
        const res = await this.$item.fetch('wallet_withdraw', {}, JSON.stringify({
          amount: Number(this.withdrawAmount),
          requisites: { details: this.withdrawRequisites },
        }));
        this.noticeText = res.message || `Заявка на вывод ${this.withdrawAmount} ₽ принята (№ ${res.withdrawalId || ''}).`;
        this.withdrawRequisites = '';
        await this.reloadAll();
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
