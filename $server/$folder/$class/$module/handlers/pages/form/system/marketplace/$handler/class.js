export default {
  label: 'Маркетплейс',
  description: 'Публикация разработанного модуля в WORK, выставление на продажу в Маркетплейсе WORK и статистика продаж',
  icon: 'carbon:store',
  order: 25,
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
        .mp-card {
          border: 1px solid var(--border-color, #e2e8f0);
          border-radius: 12px;
          background: var(--header-background, #fff);
          padding: 16px 18px;
          display: flex;
          flex-direction: column;
          gap: 12px;
        }
        .mp-title {
          font-size: 14.5px;
          font-weight: 700;
          display: flex;
          align-items: center;
          gap: 8px;
        }
        .mp-muted {
          font-size: 12.5px;
          opacity: 0.72;
          line-height: 1.45;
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
        .mp-grid {
          display: grid;
          grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
          gap: 12px;
        }
        .mp-field {
          display: flex;
          flex-direction: column;
          gap: 5px;
        }
        .mp-field label {
          font-size: 12px;
          font-weight: 600;
          opacity: 0.8;
        }
        .mp-field input, .mp-field select, .mp-field textarea {
          padding: 8px 10px;
          border-radius: 8px;
          border: 1px solid var(--border-color, #cbd5e1);
          background: var(--content-background, #fff);
          color: var(--content-color, inherit);
          font-size: 13px;
          font-family: inherit;
        }
        .mp-row {
          display: flex;
          align-items: center;
          flex-wrap: wrap;
          gap: 10px;
        }
        .mp-toggle {
          display: inline-flex;
          align-items: center;
          gap: 8px;
          cursor: pointer;
          font-size: 13.5px;
          font-weight: 600;
          user-select: none;
        }
        .mp-pill {
          display: inline-flex;
          align-items: center;
          gap: 5px;
          padding: 3px 9px;
          border-radius: 999px;
          font-size: 11.5px;
          font-weight: 600;
          background: rgba(217, 119, 6, 0.14);
          color: #b45309;
        }
        .mp-pill[ok] {
          background: rgba(16, 185, 129, 0.14);
          color: #047857;
        }
        .mp-pill[warn] {
          background: rgba(239, 68, 68, 0.14);
          color: #b91c1c;
        }
        .mp-btn {
          display: inline-flex;
          align-items: center;
          gap: 6px;
          padding: 8px 14px;
          border-radius: 8px;
          border: 1px solid var(--border-color, #cbd5e1);
          background: var(--content-background, #fff);
          color: var(--content-color, inherit);
          font-size: 13px;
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
        .mp-list {
          max-height: 150px;
          overflow: auto;
          border: 1px solid var(--border-color, #e2e8f0);
          border-radius: 8px;
          padding: 8px 10px;
          font-size: 12px;
          font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
          display: flex;
          flex-direction: column;
          gap: 3px;
        }
        .mp-kpi-row {
          display: grid;
          grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
          gap: 10px;
        }
        .mp-kpi {
          border: 1px solid var(--border-color, #e2e8f0);
          border-radius: 10px;
          padding: 10px 12px;
        }
        .mp-kpi-val {
          font-size: 20px;
          font-weight: 700;
        }
        .mp-kpi-lbl {
          font-size: 11.5px;
          opacity: 0.7;
        }
      </style>

      <div ~if="noticeText" class="mp-notice" :error="noticeError">{{noticeText}}</div>
      <div ~if="loading" class="mp-muted">Загрузка состояния Маркетплейса…</div>

      <!-- Сценарий 1: Модуль разрабатывается внутри проекта (песочницы) -->
      <div ~if="!loading && state && state.isProjectModule" class="mp-card">
        <div class="mp-title">
          <oda-icon icon="carbon:cloud-upload" :size="18"></oda-icon>
          <span>{{state.ancestor ? 'Обновление опубликованного модуля' : 'Публикация модуля в реестр WORK'}}</span>
          <span ~if="state.ancestor" class="mp-pill" ok>Связан с {{state.ancestor}}</span>
        </div>
        <div class="mp-muted">
          Секреты (<code>#secret/</code>, поля с <code>isSecret: true</code>), системные файлы (<code>#system/</code>),
          базы данных и логи исключаются автоматически. В этом проекте сохранится рабочая копия со связью <code>ancestor</code>.
        </div>

        <div class="mp-grid">
          <div class="mp-field">
            <label>Группа в корневом реестре модулей</label>
            <select ::value="pubGroup">
              <option value="">Без группы (в корне)</option>
              <option ~for="g in (state.groups || [])" :value="g.id">{{g.label}}</option>
            </select>
          </div>
          <div class="mp-field">
            <label>Идентификатор папки модуля</label>
            <input type="text" ::value="pubId" placeholder="MyModule" />
          </div>
          <div class="mp-field">
            <label>Краткое описание для каталога</label>
            <input type="text" ::value="formSummary" placeholder="Что делает этот модуль" />
          </div>
        </div>

        <label class="mp-toggle">
          <input type="checkbox" ::checked="clearStaticValues" />
          <span>Очистить локальные значения несекретных STATIC-полей при публикации (оставить только схему)</span>
        </label>

        <div ~if="state.preview && state.preview.filledStaticValues && state.preview.filledStaticValues.length" class="mp-muted">
          Найденные заполненные несекретные поля: {{state.preview.filledStaticValues.map(f => f.label || f.id).join(', ')}}
        </div>

        <div ~if="state.preview && state.preview.secretFindings && state.preview.secretFindings.length" class="mp-notice" error>
          Обнаружены возможные секреты в коде ({{state.preview.secretFindings.length}}):
          {{state.preview.secretFindings.map(x => x.file + ':' + x.line + ' (' + x.label + ')').join('; ')}}
        </div>

        <div class="mp-grid" ~if="state.preview">
          <div>
            <div class="mp-muted" style="margin-bottom:4px;">Войдут в публикацию ({{(state.preview.includedFiles || []).length}} файлов):</div>
            <div class="mp-list">
              <div ~for="f in (state.preview.includedFiles || []).slice(0, 40)">{{f.path}}</div>
            </div>
          </div>
          <div>
            <div class="mp-muted" style="margin-bottom:4px;">Исключены автоматически ({{(state.preview.excludedFiles || []).length}}):</div>
            <div class="mp-list">
              <div ~if="!(state.preview.excludedFiles || []).length" style="opacity:.6;">Исключённых файлов нет</div>
              <div ~for="f in (state.preview.excludedFiles || [])">{{f.path}} — {{f.reason}}</div>
            </div>
          </div>
        </div>

        <div class="mp-row">
          <button class="mp-btn" primary :disabled="busy" @tap="publishToRoot(false)">
            <oda-icon icon="carbon:upload" :size="16"></oda-icon>
            <span>{{state.ancestor ? 'Переопубликовать текущую версию' : 'Опубликовать в WORK'}}</span>
          </button>
          <button ~if="state.ancestor" class="mp-btn" :disabled="busy" @tap="publishToRoot(true)">
            <oda-icon icon="carbon:upgrade" :size="16"></oda-icon>
            <span>Выпустить новую версию ({{nextPatchVersion}})</span>
          </button>
        </div>
      </div>

      <!-- Сценарий 2: Купленный модуль в корневом реестре -->
      <div ~if="!loading && state && state.isRootModule && state.isPurchased" class="mp-card">
        <div class="mp-title">
          <oda-icon icon="carbon:certificate" :size="18"></oda-icon>
          <span>Купленный модуль Маркетплейса WORK</span>
          <span class="mp-pill" :ok="state.licenseCheck && state.licenseCheck.valid" :warn="!(state.licenseCheck && state.licenseCheck.valid)">
            {{state.licenseCheck && state.licenseCheck.valid ? 'Лицензия Ed25519 активна' : 'Лицензия отсутствует'}}
          </span>
        </div>
        <div class="mp-muted">
          ID модуля: <b>{{state.marketplace.moduleId}}</b> · Версия: <b>v{{state.marketplace.version}}</b>
          <span ~if="state.marketplace.authorName"> · Автор: <b>{{state.marketplace.authorName}}</b></span>
        </div>
        <div class="mp-muted">
          Купленный модуль стороннего автора защищён от повторной перепродажи. Бесплатные обновления доступны в разделе «Модули».
        </div>
      </div>

      <!-- Сценарий 3: Собственный опубликованный модуль в корневом реестре -->
      <div ~if="!loading && state && state.isRootModule && !state.isPurchased" class="mp-card">
        <div class="mp-title">
          <oda-icon icon="carbon:currency" :size="18" :fill="formForSale ? '#d97706' : ''"></oda-icon>
          <span>Публикация на витрине «Маркетплейс WORK»</span>
          <span ~if="formForSale" class="mp-pill">В продаже · {{formPrice}} ₽</span>
        </div>
        <div class="mp-muted">
          Включение признака «Для продажи» добавляет золотую суб-иконку монетки в дереве WORK и позволяет синхронизировать очищенный пакет модуля с центральным сервером <b>{{state.hubUrl}}</b>.
          При каждой покупке сумма за вычетом комиссии платформы автоматически зачисляется в ваш <b>work-wallet</b>.
        </div>

        <label class="mp-toggle">
          <input type="checkbox" ::checked="formForSale" />
          <span>Выставить модуль на продажу в Маркетплейсе WORK</span>
        </label>

        <div class="mp-grid">
          <div class="mp-field">
            <label>Цена (₽, по умолчанию и минимум 100 ₽)</label>
            <input type="number" min="100" step="10" ::value="formPrice" />
          </div>
          <div class="mp-field">
            <label>Версия (semver)</label>
            <input type="text" ::value="formVersion" placeholder="1.0.0" />
          </div>
          <div class="mp-field">
            <label>Категория на витрине</label>
            <input type="text" ::value="formCategory" placeholder="Коннекторы" />
          </div>
        </div>

        <div class="mp-field">
          <label>Описание для карточки Маркетплейса</label>
          <textarea rows="3" ::value="formSummary" placeholder="Кратко опишите задачи, которые решает модуль"></textarea>
        </div>

        <div class="mp-row">
          <button class="mp-btn" primary :disabled="busy" @tap="saveSaleSettings(false)">
            <oda-icon icon="icons:save" :size="16"></oda-icon>
            <span>Сохранить параметры</span>
          </button>
          <button class="mp-btn" :disabled="busy" @tap="saveSaleSettings(true)">
            <oda-icon icon="carbon:cloud-upload" :size="16"></oda-icon>
            <span>{{formForSale ? 'Сохранить и отправить на витрину' : 'Снять с витрины'}}</span>
          </button>
        </div>
      </div>

      <div ~if="!loading && state && state.isRootModule && !state.isPurchased && hubStats" class="mp-card">
        <div class="mp-title">
          <oda-icon icon="carbon:analytics" :size="18"></oda-icon>
          <span>Статистика продаж в Маркетплейсе WORK</span>
        </div>
        <div class="mp-kpi-row">
          <div class="mp-kpi">
            <div class="mp-kpi-val">{{hubStats.salesCount || 0}}</div>
            <div class="mp-kpi-lbl">Покупок</div>
          </div>
          <div class="mp-kpi">
            <div class="mp-kpi-val">{{hubStats.authorRevenue || 0}} ₽</div>
            <div class="mp-kpi-lbl">Зачислено в work-wallet</div>
          </div>
          <div class="mp-kpi">
            <div class="mp-kpi-val">{{hubStats.price || formPrice}} ₽</div>
            <div class="mp-kpi-lbl">Текущая цена на витрине</div>
          </div>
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
    hubStats: null,
    noticeText: '',
    noticeError: false,
    pubGroup: '',
    pubId: '',
    clearStaticValues: true,
    formForSale: false,
    formPrice: 100,
    formVersion: '1.0.0',
    formCategory: '',
    formSummary: '',
    get nextPatchVersion() {
      const v = String(this.state?.marketplace?.version || '1.0.0');
      const m = v.match(/^(\d+)\.(\d+)\.(\d+)/);
      return m ? `${m[1]}.${m[2]}.${Number(m[3]) + 1}` : '1.0.1';
    },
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
        const res = await item.fetch('marketplace_state');
        this.state = res;
        const mp = res?.marketplace || {};
        this.formForSale = mp.forSale === true;
        this.formPrice = Number(mp.price) || 100;
        this.formVersion = mp.version || '1.0.0';
        this.formCategory = mp.category || '';
        this.formSummary = mp.summary || '';
        this.pubId = res?.id || '';
        this.pubGroup = mp.category || (res?.groups?.[0]?.id || '');
      }
      catch (e) {
        this.noticeError = true;
        this.noticeText = String(e?.message || e);
      }
      finally {
        this.loading = false;
      }
    },
    async publishToRoot(bumpVersion = false) {
      if (!this.$item?.fetch || this.busy) return;
      this.busy = true;
      this.noticeText = '';
      this.noticeError = false;
      try {
        const res = await this.$item.fetch('marketplace_publish_local', {}, JSON.stringify({
          targetGroup: this.pubGroup,
          targetId: this.pubId,
          clearStaticValues: this.clearStaticValues,
          bumpVersion,
          summary: this.formSummary,
        }));
        this.noticeError = false;
        this.noticeText = `Модуль опубликован в ${res.targetPath} (v${res.version}, файлов: ${res.copiedFiles}, исключено: ${res.excludedCount}).`;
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
    async saveSaleSettings(syncHub = false) {
      if (!this.$item?.fetch || this.busy) return;
      this.busy = true;
      this.noticeText = '';
      this.noticeError = false;
      try {
        const saveRes = await this.$item.fetch('marketplace_save_meta', {}, JSON.stringify({
          forSale: this.formForSale,
          price: Number(this.formPrice) || 100,
          version: this.formVersion,
          category: this.formCategory,
          summary: this.formSummary,
        }));
        this.$item.increaseVersion?.();
        this.$item.fire?.('changed');
        if (syncHub) {
          const syncRes = await this.$item.fetch('marketplace_sync_hub', {}, JSON.stringify({}));
          if (syncRes?.module)
            this.hubStats = syncRes.module;
          this.noticeText = this.formForSale
            ? `Параметры сохранены и модуль синхронизирован с Маркетплейсом WORK (${saveRes.marketplace.price} ₽).`
            : 'Параметры сохранены, модуль снят с витрины Маркетплейса.';
        }
        else {
          this.noticeText = this.formForSale
            ? `Модуль помечен «Для продажи» (${saveRes.marketplace.price} ₽) — в дереве отображается суб-иконка монетки.`
            : 'Параметры Маркетплейса сохранены.';
        }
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
