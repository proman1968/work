export default {
  label: 'Настройки',
  title: 'Личные настройки',
  description: 'Индивидуальные параметры интерфейса и работы ИИ-ассистента',
  icon: 'image:tune',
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
        .list {
          display: flex;
          flex-direction: column;
          gap: 8px;
        }
        .item {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 12px;
          padding: 10px 12px;
          border-radius: 10px;
          border: 1px solid var(--subtle-border, var(--border-color, rgba(128, 128, 128, 0.22)));
          background: var(--content-background, #ffffff);
        }
        .item-main {
          display: flex;
          flex-direction: column;
          gap: 3px;
          min-width: 0;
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

        <div class="card">
          <div class="card-title">Сохранённые секреты (#system)</div>
          <div class="field-hint">Пароли и токены, перехваченные из переписки, хранятся зашифрованными в личном кабинете. Значения не показываются; агент использует их по ссылке secret:…</div>
          <div class="list" ~if="secrets.length">
            <div class="item" ~for="secrets">
              <div class="item-main">
                <div class="field-label">{{$for.item.label || $for.item.service || $for.item.id}}</div>
                <div class="field-hint">{{secretMeta($for.item)}}</div>
              </div>
              <oda-button icon="carbon:trash-can" :icon-size="16" title="Удалить секрет" @tap="deleteSecret($for.item.id)"></oda-button>
            </div>
          </div>
          <div class="field-hint" ~if="!secrets.length">Сохранённых секретов нет.</div>
        </div>

        <div class="card">
          <div class="card-title">Личные разрешения агента</div>
          <div class="field-hint">Сайты и действия, которые агент может выполнять без повторного подтверждения.</div>
          <div class="list" ~if="permissions.length">
            <div class="item" ~for="permissions">
              <div class="item-main">
                <div class="field-label">{{$for.item.label || $for.item.key}}</div>
                <div class="field-hint">{{$for.item.resource || $for.item.key}}</div>
              </div>
              <oda-button icon="carbon:trash-can" :icon-size="16" title="Отозвать разрешение" @tap="deletePermission($for.item.key)"></oda-button>
            </div>
          </div>
          <div class="field-hint" ~if="!permissions.length">Дополнительных разрешений нет.</div>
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
    secrets: [],
    permissions: [],
    statusText: '',
    statusError: false,
    secretMeta(s) {
      const parts = [];
      if (s?.domain) parts.push('Сайт: ' + s.domain);
      if (s?.login) parts.push('Логин: ' + s.login);
      const fields = Array.isArray(s?.fields) ? s.fields.map(f => f?.label || f?.field).filter(Boolean) : [];
      if (fields.length) parts.push('Поля: ' + fields.join(', '));
      return parts.join(' · ') || 'Секрет';
    },
    get headerDescription() {
      return `${this.targetTitle} · Индивидуальные параметры интерфейса и работы ИИ-ассистента.`;
    },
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
      const uidParams = uid && uid !== WORK.uid ? { uid } : {};
      try {
        const [settings, models, defPath, secretsRes, permsRes] = await Promise.all([
          WORK.fetch('/', 'user_settings_get', uid ? { uid } : {}),
          WORK.fetch('/', 'agent_chat_models').catch(() => []),
          WORK.fetch('/', 'agent_default_model', { nodePath: this.$item?.path || '/' }).catch(() => ''),
          WORK.fetch('/', 'user_secrets_list', uidParams).catch(() => null),
          WORK.fetch('/', 'user_permissions_list', uidParams).catch(() => null),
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
        this.secrets = Array.isArray(secretsRes?.secrets) ? secretsRes.secrets : (Array.isArray(secretsRes) ? secretsRes : []);
        this.permissions = Array.isArray(permsRes?.grants) ? permsRes.grants : (Array.isArray(permsRes) ? permsRes : []);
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
    async deleteSecret(id) {
      if (!id) return;
      try {
        const payload = { id, ...(!this.isSelf && this.targetUid ? { uid: this.targetUid } : {}) };
        const res = await WORK.fetch('/', 'user_secrets_delete', {}, payload);
        if (res && res.ok === false)
          throw new Error(res.error || 'Не удалось удалить секрет');
        this.secrets = (this.secrets || []).filter(s => s.id !== id);
        this.statusError = false;
        this.statusText = 'Секрет удалён';
        clearTimeout(this._stTimer);
        this._stTimer = setTimeout(() => { this.statusText = ''; }, 2000);
      }
      catch (e) {
        this.statusError = true;
        this.statusText = e?.message || 'Не удалось удалить секрет';
      }
    },
    async deletePermission(key) {
      if (!key) return;
      try {
        const payload = { key, ...(!this.isSelf && this.targetUid ? { uid: this.targetUid } : {}) };
        const res = await WORK.fetch('/', 'user_permissions_delete', {}, payload);
        if (res && res.ok === false)
          throw new Error(res.error || 'Не удалось отозвать разрешение');
        this.permissions = (this.permissions || []).filter(g => g.key !== key);
        this.statusError = false;
        this.statusText = 'Разрешение отозвано';
        clearTimeout(this._stTimer);
        this._stTimer = setTimeout(() => { this.statusText = ''; }, 2000);
      }
      catch (e) {
        this.statusError = true;
        this.statusText = e?.message || 'Не удалось отозвать разрешение';
      }
    },
  }
};
