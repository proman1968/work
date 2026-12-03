export default {
  label: 'Настройки',
  icon: 'icons:tune',
  order: 16,
  async allowUse($context, params) {
    if (!$context?.id || $context?.DATA?.usersContainer)
      return false;
    const uid = $context?.constructor?.resolveUid?.(params) || params?.session?.uid || '';
    if (uid && $context.id === uid)
      return true;
    if (globalThis.WORK?.DEV_MODE)
      return true;
    const roles = await globalThis.WORK?.roles?.(params).catch(() => []);
    return Array.isArray(roles) && roles.includes('BOSS');
  },
  component: {
    imports: 'oda//icon, oda//button',
    template: /* html */`
      <style>
        :host {
          display: flex;
          flex-direction: column;
          flex: 1;
          min-height: 0;
          overflow: auto;
          padding: 20px 24px 32px;
          box-sizing: border-box;
          background: var(--content-background, #ffffff);
          color: var(--content-color, #1f2937);
          font-family: var(--font-family, system-ui, -apple-system, sans-serif);
        }
        .page {
          width: min(760px, 100%);
          margin: 0 auto;
          display: flex;
          flex-direction: column;
          gap: 16px;
        }
        .header {
          display: flex;
          align-items: center;
          gap: 12px;
        }
        .title-ico {
          width: 40px;
          height: 40px;
          border-radius: 10px;
          display: flex;
          align-items: center;
          justify-content: center;
          background: color-mix(in srgb, var(--accent-color, #2563eb) 14%, transparent);
          color: var(--accent-color, #2563eb);
          flex-shrink: 0;
        }
        h2 {
          margin: 0;
          font-size: 18px;
          font-weight: 700;
        }
        .subtitle {
          margin: 3px 0 0;
          font-size: 13px;
          opacity: 0.75;
        }
        .card {
          border: 1px solid var(--subtle-border, var(--border-color, rgba(128, 128, 128, 0.25)));
          border-radius: 12px;
          background: var(--subtle-background, rgba(128, 128, 128, 0.03));
          padding: 16px 18px;
          display: flex;
          flex-direction: column;
          gap: 14px;
        }
        .card-title {
          font-size: 15px;
          font-weight: 600;
        }
        .field {
          display: flex;
          flex-direction: column;
          gap: 6px;
        }
        .field-label {
          font-size: 13.5px;
          font-weight: 600;
        }
        .field-hint {
          font-size: 12.5px;
          opacity: 0.72;
          line-height: 1.4;
        }
        .select {
          width: 100%;
          padding: 9px 12px;
          border-radius: 8px;
          border: 1px solid var(--control-border-color, var(--border-color, #cbd5e1));
          background: var(--content-background, #ffffff);
          color: var(--content-color, #1f2937);
          font: inherit;
          font-size: 13.5px;
          box-sizing: border-box;
        }
        .toggle-row {
          display: flex;
          align-items: flex-start;
          gap: 12px;
          padding: 12px 14px;
          border-radius: 10px;
          border: 1px solid var(--subtle-border, var(--border-color, rgba(128, 128, 128, 0.22)));
          background: var(--content-background, #ffffff);
          cursor: pointer;
        }
        .toggle-row input {
          width: 18px;
          height: 18px;
          margin: 2px 0 0;
          flex-shrink: 0;
          cursor: pointer;
        }
        .status {
          font-size: 13px;
          font-weight: 500;
          color: #059669;
        }
        .status[error] {
          color: var(--error-color, #dc2626);
        }
      </style>

      <div class="page">
        <div class="header">
          <div class="title-ico">
            <oda-icon icon="icons:tune" icon-size="22"></oda-icon>
          </div>
          <div>
            <h2>Личные настройки</h2>
            <p class="subtitle">{{targetTitle}} · Индивидуальные параметры интерфейса и работы ИИ-ассистента.</p>
          </div>
        </div>

        <div class="card">
          <div class="card-title">Искусственный интеллект</div>
          <div class="field">
            <label class="field-label" for="aiModelSelect">Главная модель ИИ</label>
            <select id="aiModelSelect" class="select" @change="_onModelChange($event)">
              <option value="" :selected="!settingModel">{{defaultOptionLabel}}</option>
              <option ~for="chatModels" :value="$for.item.path" :selected="$for.item.path === settingModel">{{$for.item.label}}</option>
            </select>
            <div class="field-hint">
              Используется по умолчанию во всех новых чатах на любом устройстве и синхронизируется при смене модели в строке чата.
            </div>
          </div>
        </div>

        <div class="card">
          <div class="card-title">Интерфейс и уведомления</div>
          <label class="toggle-row">
            <input type="checkbox" :checked="settingChatSound" @change="_onSoundChange($event)">
            <div>
              <div class="field-label">Звуковой щелчок по завершении ответа</div>
              <div class="field-hint">Короткий тихий сигнал, когда открытый на экране чат завершил ответ или ждёт вашего подтверждения.</div>
            </div>
          </label>
        </div>

        <div class="status" ~if="statusText" :error="!!statusError">{{statusText}}</div>
      </div>
    `,
    $item: {
      $def: null,
      set(n) {
        if (n) this.reload();
      }
    },
    chatModels: [],
    systemDefaultModel: '',
    settingModel: '',
    settingChatSound: true,
    statusText: '',
    statusError: false,
    get targetUid() {
      return this.$item?.id || WORK?.uid || '';
    },
    get isSelf() {
      return Boolean(WORK?.uid && this.targetUid === WORK.uid);
    },
    get targetTitle() {
      return this.$item?.DATA?.label || this.$item?.label || this.targetUid || 'Пользователь';
    },
    get defaultOptionLabel() {
      const defItem = (this.chatModels || []).find(m => m.path === this.systemDefaultModel);
      if (defItem)
        return `По умолчанию системы (${defItem.label})`;
      return 'По умолчанию системы';
    },
    attached() {
      this._onUserSettings = () => {
        if (this.isSelf) {
          const s = WORK.userSettings || {};
          this.settingModel = typeof s.aiModel === 'string' ? s.aiModel : '';
          this.settingChatSound = s.chatSound !== false;
          this._syncSelectDom();
        }
      };
      WORK.authEvents?.addEventListener?.('user-settings', this._onUserSettings);
      this.reload();
    },
    detached() {
      if (this._onUserSettings)
        WORK.authEvents?.removeEventListener?.('user-settings', this._onUserSettings);
    },
    _syncSelectDom() {
      this.async(() => {
        const sel = this.$?.('#aiModelSelect');
        if (sel && sel.value !== this.settingModel)
          sel.value = this.settingModel || '';
      }, 20);
    },
    async reload() {
      if (!WORK?.uid || typeof WORK?.fetch !== 'function')
        return;
      const uid = this.targetUid;
      try {
        const [settings, models, defPath] = await Promise.all([
          WORK.fetch('/', 'user_settings_get', uid ? { uid } : {}),
          WORK.fetch('/', 'agent_chat_models').catch(() => []),
          WORK.fetch('/', 'agent_default_model', { nodePath: this.$item?.path || '/' }).catch(() => ''),
        ]);
        if (Array.isArray(models))
          this.chatModels = models;
        this.systemDefaultModel = typeof defPath === 'string' ? defPath : '';
        if (settings && typeof settings === 'object') {
          this.settingModel = typeof settings.aiModel === 'string' ? settings.aiModel : '';
          this.settingChatSound = settings.chatSound !== false;
          if (this.isSelf)
            WORK._applyUserSettings?.(settings, { broadcast: false });
        }
        this._syncSelectDom();
      }
      catch (e) {
        this.statusError = true;
        this.statusText = e?.message || 'Не удалось загрузить настройки';
      }
    },
    async _savePatch(patch) {
      this.statusError = false;
      this.statusText = '';
      try {
        const payload = { ...patch, ...(!this.isSelf && this.targetUid ? { uid: this.targetUid } : {}) };
        let saved;
        if (this.isSelf && typeof WORK.saveUserSettings === 'function') {
          saved = await WORK.saveUserSettings(patch);
        }
        else {
          saved = await WORK.fetch('/', 'user_settings_save', {}, payload);
        }
        if (saved && typeof saved === 'object') {
          this.settingModel = typeof saved.aiModel === 'string' ? saved.aiModel : '';
          this.settingChatSound = saved.chatSound !== false;
        }
        if (this.isSelf && 'aiModel' in patch && patch.aiModel && typeof BroadcastChannel !== 'undefined') {
          try { new BroadcastChannel('work-user-ai-model').postMessage({ model: patch.aiModel }); } catch {}
        }
        this._syncSelectDom();
        this.statusText = 'Сохранено';
        clearTimeout(this._stTimer);
        this._stTimer = setTimeout(() => { this.statusText = ''; }, 2000);
      }
      catch (e) {
        this.statusError = true;
        this.statusText = e?.message || 'Ошибка сохранения';
      }
    },
    _onModelChange(e) {
      const val = String(e?.target?.value || '');
      this.settingModel = val;
      if (this.isSelf && !val && typeof localStorage !== 'undefined') {
        try {
          const uid = WORK.uid || this.targetUid || 'default';
          localStorage.removeItem('work.user.ai:' + uid + ':model');
          localStorage.removeItem('work.user.ai:default:model');
        } catch {}
      }
      this._savePatch({ aiModel: val });
    },
    _onSoundChange(e) {
      const checked = Boolean(e?.target?.checked);
      this.settingChatSound = checked;
      this._savePatch({ chatSound: checked });
    },
  }
};
