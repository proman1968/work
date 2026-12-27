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
          border-bottom: 1px solid var(--border-color);
          background: var(--header-background);
        }
        .mp-search-wrap {
          flex: 1 1 280px;
          display: flex;
          align-items: center;
          gap: 8px;
          padding: 7px 12px;
          border: 1px solid var(--border-color);
          border-radius: 10px;
          background: var(--content-background);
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
          border: 1px solid var(--border-color);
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
          background: var(--accent-color);
          color: var(--accent-back);
        }
        .mp-wallet-chip {
          display: inline-flex;
          align-items: center;
          gap: 7px;
          padding: 7px 12px;
          border-radius: 10px;
          border: 1px solid color-mix(in oklch, var(--warning-color) 35%, transparent);
          background: var(--warning-soft);
          color: var(--warning-color);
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
          border: 1px solid var(--border-color);
          background: transparent;
          color: inherit;
          font-size: 12px;
          cursor: pointer;
        }
        .mp-cat[active] {
          background: var(--accent-soft);
          border-color: var(--accent-color);
          color: var(--accent-color);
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
          background: var(--success-soft);
          color: var(--success-color);
        }
        .mp-notice[error] {
          background: var(--error-soft);
          color: var(--error-color);
        }
        .mp-notice[info] {
          background: var(--info-soft);
          color: var(--info-color);
        }
        .mp-cards {
          display: grid;
          grid-template-columns: repeat(auto-fill, minmax(290px, 1fr));
          gap: 14px;
        }
        .mp-card {
          border: 1px solid var(--border-color);
          border-radius: 12px;
          background: var(--header-background);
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
          border-top: 1px solid var(--border-color);
        }
        .mp-badge {
          display: inline-flex;
          align-items: center;
          gap: 4px;
          padding: 3px 8px;
          border-radius: 999px;
          font-size: 11px;
          font-weight: 600;
          background: color-mix(in oklch, var(--muted-color) 12%, transparent);
        }
        .mp-badge[gold] {
          background: var(--warning-soft);
          color: var(--warning-color);
        }
        .mp-badge[ok] {
          background: var(--success-soft);
          color: var(--success-color);
        }
        .mp-badge[warn] {
          background: var(--error-soft);
          color: var(--error-color);
        }
        .mp-btn {
          display: inline-flex;
          align-items: center;
          gap: 5px;
          padding: 6px 12px;
          border-radius: 8px;
          border: 1px solid var(--border-color);
          background: var(--content-background);
          color: inherit;
          font-size: 12.5px;
          font-weight: 600;
          cursor: pointer;
        }
        .mp-btn[primary] {
          background: var(--accent-color);
          border-color: var(--accent-color);
          color: var(--accent-back);
        }
        .mp-btn:disabled {
          opacity: 0.55;
          cursor: default;
        }
        .mp-wallet-panel {
          border: 1px solid color-mix(in oklch, var(--warning-color) 35%, transparent);
          border-radius: 12px;
          background: var(--header-background);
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
          border: 1px solid var(--border-color);
          background: var(--content-background);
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
          background: color-mix(in oklch, var(--muted-color) 8%, transparent);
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
        <button class="mp-cat" ~for="categories" :active="activeCategory === $for.item" @tap="activeCategory = $for.item">{{$for.item}}</button>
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
              <div class="mp-tx-row" ~for="walletTransactions.slice(0, 15)">
                <span>{{$for.item.title || $for.item.kind}}</span>
                <b>{{$for.item.amount > 0 ? '+' : ''}}{{$for.item.amount}} ₽</b>
              </div>
            </div>
          </div>
        </div>

        <!-- Вкладка 1: Установленные модули -->
        <div ~if="activeTab === 'installed'" class="mp-cards">
          <div class="mp-card" ~for="filteredInstalled">
            <div class="mp-card-head">
              <oda-icon :icon="$for.item.icon || 'odant:module'" :size="24" :fill="$for.item.color || '#7c3aed'"></oda-icon>
              <div style="flex:1;min-width:0;">
                <div class="mp-card-title">{{$for.item.label}}</div>
                <div class="mp-card-sub">{{$for.item.category || 'Корень'}} · v{{$for.item.version}}</div>
              </div>
              <span ~if="$for.item.forSale" class="mp-badge" gold>
                <oda-icon icon="carbon:currency" :size="12" fill="#d97706"></oda-icon>
                {{$for.item.price}} ₽
              </span>
            </div>
            <div class="mp-card-desc">{{$for.item.description || 'Модуль WORK'}}</div>
            <div class="mp-card-foot">
              <span class="mp-badge" :ok="$for.item.hasLicense && !$for.item.disabled" :warn="!$for.item.hasLicense">
                {{!$for.item.hasLicense ? 'Нет лицензии' : ($for.item.disabled ? 'Выключен' : 'Установлен')}}
              </span>
              <div style="display:flex;gap:6px;">
                <button ~if="hasUpdateFor($for.item)" class="mp-btn" primary :disabled="busy" @tap="updateModule($for.item)">
                  Обновить до v{{hasUpdateFor($for.item)}}
                </button>
                <button class="mp-btn" @tap="openModule($for.item)">Открыть</button>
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
            <div class="mp-card" ~for="filteredCatalog">
              <div class="mp-card-head">
                <oda-icon :icon="$for.item.icon || 'odant:module'" :size="24" :fill="$for.item.color || '#7c3aed'"></oda-icon>
                <div style="flex:1;min-width:0;">
                  <div class="mp-card-title">{{$for.item.label}}</div>
                  <div class="mp-card-sub">{{$for.item.category || 'Общее'}} · v{{$for.item.version}} · {{$for.item.authorName || 'ODANT'}}</div>
                </div>
                <span class="mp-badge" gold>{{$for.item.price === 0 ? 'Бесплатно' : ($for.item.price + ' ₽')}}</span>
              </div>
              <div class="mp-card-desc">{{$for.item.summary || 'Расширение для платформы WORK'}}</div>
              <div class="mp-card-foot">
                <span class="mp-badge" :ok="isInstalled($for.item.moduleId)">
                  {{isInstalled($for.item.moduleId) ? 'Установлен' : ('Продаж: ' + ($for.item.salesCount || 0))}}
                </span>
                <div style="display:flex;gap:6px;">
                  <button ~if="!isInstalled($for.item.moduleId)" class="mp-btn" primary :disabled="busy" @tap="buyModule($for.item)">
                    {{$for.item.price === 0 ? 'Установить' : ('Купить за ' + $for.item.price + ' ₽')}}
                  </button>
                  <button ~if="isInstalled($for.item.moduleId) && hasRemoteNewer($for.item)" class="mp-btn" primary :disabled="busy" @tap="updateFromCatalog($for.item)">
                    Обновить до v{{$for.item.version}}
                  </button>
                  <button ~if="isInstalled($for.item.moduleId) && !hasRemoteNewer($for.item)" class="mp-btn" @tap="openByModuleId($for.item.moduleId)">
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
    get categories() {
      const src = this.activeTab === 'marketplace' ? this.catalogItems : this.installedItems;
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
