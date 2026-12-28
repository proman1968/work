import { clearUserPreferredModelCache, broadcastUserModel } from '/~/lib/user-ai-model.js';
import { normalizeUserTheme, applyUserTheme } from '/~/lib/user-theme.js';
import ODAStyles from '/oda/tools/styles/styles.js';

export default {
  label: 'Настройки',
  title: 'Личные настройки',
  description: 'Индивидуальные параметры интерфейса и работы ИИ-ассистента',
  icon: 'image:tune',
  order: 5,
  allowSave: true,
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
    imports: 'oda//icon, oda//button, /oda/components/layouts/editor-form/editor-form.js, /oda/tools/styles/theme-settings.js',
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
          background: var(--content-background);
          color: var(--content-color);
          font-family: var(--font-family, system-ui, -apple-system, sans-serif);
        }
        .page {
          width: min(760px, 100%);
          margin: 0 auto;
          display: flex;
          flex-direction: column;
          gap: 16px;
        }
        oda-editor-form {
          flex: 0 0 auto;
          width: 100%;
          overflow: hidden;
          border: 1px solid var(--subtle-border, var(--border-color));
          border-radius: 12px;
        }
        .card {
          border: 1px solid var(--subtle-border, var(--border-color));
          border-radius: 12px;
          background: var(--subtle-background);
          padding: 16px 18px;
          display: flex;
          flex-direction: column;
          gap: 14px;
        }
        .card-title {
          font-size: 15px;
          font-weight: 600;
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
          border: 1px solid var(--subtle-border, var(--border-color));
          background: var(--content-background);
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
          color: var(--success-color);
        }
        .status[error] {
          color: var(--error-color);
        }
      </style>

      <div class="page">
        <oda-editor-form ~if="schema" hide-title defer-layout-save :metadata="schema" :data="editing" :readonly="!canEdit"
          @input="onFormInput" @change="onFormInput" @cell-changed="onFormInput"></oda-editor-form>

        <div class="card">
          <div class="card-title">Интерфейс</div>
          <oda-theme-settings :value="themeValue" :preview="isSelf" @theme-changed="onThemeChanged"></oda-theme-settings>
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
    $form: null,
    $subviewHost: null,
    canEdit: true,
    schema: null,
    editing: null,
    chatModels: [],
    systemDefaultModel: '',
    secrets: [],
    permissions: [],
    statusText: '',
    statusError: false,
    _dirty: false,
    _initialSnap: '',
    _saving: false,
    get allowSave() {
      return Boolean(this.canEdit && this.schema);
    },
    get canSave() {
      return Boolean(this.canEdit);
    },
    get isChanged() {
      return this.isDirty();
    },
    isDirty() {
      if (!this.editing || !this.schema)
        return false;
      if (!this._dirty)
        return false;
      return this._snapOf(this.editing) !== this._initialSnap;
    },
    _notifyForm() {
      this.$form?.syncFromView?.(this);
      this.$subviewHost?.refreshHeader?.();
    },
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
    /** Выбор темы для oda-theme-settings: {mode,accent} из editing.interface (плоские ключи сервера). */
    get themeValue() {
      const i = this.editing?.interface;
      return i ? { mode: i.themeMode, accent: i.themeAccent } : null;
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
        if (!this.isSelf || !this.editing || this.isDirty())
          return;
        const s = WORK.userSettings || {};
        // Тема подмешивается только когда не dirty; отсутствие ключей не сбрасывает текущий выбор.
        const extTheme = normalizeUserTheme(s);
        const curIface = this.editing.interface || {};
        const next = {
          aiAgent: { aiModel: typeof s.aiModel === 'string' ? s.aiModel : '', chatSound: s.chatSound !== false },
          interface: {
            themeMode: extTheme?.themeMode ?? curIface.themeMode ?? '',
            themeAccent: extTheme?.themeAccent ?? curIface.themeAccent ?? '',
          },
        };
        if (this._snapOf(next) === this._snapOf(this.editing))
          return;
        this.editing = next;
        this._initialSnap = this._snapOf(next);
        this._notifyForm();
      };
      WORK.authEvents?.addEventListener?.('user-settings', this._onUserSettings);
      this.reload();
    },
    detached() {
      if (this._onUserSettings)
        WORK.authEvents?.removeEventListener?.('user-settings', this._onUserSettings);
      clearTimeout(this._stTimer);
      // Без Save превью темы откатывается к сохранённому снимку (только себе; чужому превью не применялось).
      if (this.isSelf && this.editing?.interface) {
        let init = {};
        try { init = JSON.parse(this._initialSnap || '{}'); } catch { /* ignore */ }
        const cur = this.editing.interface;
        if (init.themeMode && (cur.themeMode !== init.themeMode || cur.themeAccent !== init.themeAccent))
          applyUserTheme({ themeMode: init.themeMode, themeAccent: init.themeAccent });
      }
    },
    /** Снимок значений групп «ИИ Агент» и «Интерфейс» для сравнения dirty (aiModel/chatSound/themeMode/themeAccent). */
    _snapOf(obj) {
      const g = obj?.aiAgent || {};
      const i = obj?.interface || {};
      return JSON.stringify({
        aiModel: String(g.aiModel ?? ''),
        chatSound: g.chatSound !== false,
        themeMode: String(i.themeMode ?? ''),
        themeAccent: String(i.themeAccent ?? ''),
      });
    },
    /** Схема редактора: секция «ИИ Агент» = Select модели + Boolean звука. Список моделей — из agent_chat_models. */
    _buildSchema() {
      const options = (this.chatModels || []).map(m => ({ value: m.path, label: m.label || m.path }));
      const cur = String(this.editing?.aiAgent?.aiModel ?? '');
      if (cur && !options.some(o => o.value === cur))
        options.push({ value: cur, label: cur });
      return {
        title: this.targetTitle,
        FIELDS: [
          {
            id: 'aiAgent',
            label: 'ИИ Агент',
            type: 'Struct',
            children: [
              {
                id: 'aiModel',
                label: 'Главная модель ИИ',
                type: 'Select',
                span: 12,
                list: options,
                placeholder: this.defaultOptionLabel,
                hint: 'Используется по умолчанию во всех новых чатах на любом устройстве и синхронизируется при смене модели в строке чата.',
              },
              {
                id: 'chatSound',
                label: 'Звуковой щелчок по завершении ответа',
                type: 'Boolean',
                span: 12,
                hint: 'Короткий тихий сигнал, когда открытый на экране чат завершил ответ или ждёт вашего подтверждения.',
              },
            ],
          },
        ],
      };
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
        const s = settings && typeof settings === 'object' ? settings : {};
        if (this.isSelf)
          WORK._applyUserSettings?.(s, { broadcast: false });
        this.secrets = Array.isArray(secretsRes?.secrets) ? secretsRes.secrets : (Array.isArray(secretsRes) ? secretsRes : []);
        this.permissions = Array.isArray(permsRes?.grants) ? permsRes.grants : (Array.isArray(permsRes) ? permsRes : []);
        // Тема: серверные settings — источник истины; отсутствие ключей ≠ сброс (берём текущую локальную).
        const srvTheme = normalizeUserTheme(s);
        const localTheme = ODAStyles.getTheme();
        const themeMode = srvTheme?.themeMode ?? localTheme.mode;
        const themeAccent = srvTheme?.themeAccent ?? localTheme.accent;
        if (this.isSelf)
          applyUserTheme({ themeMode, themeAccent }); // сервер → кэш LS; чужому к своему интерфейсу не применяем
        this.editing = {
          aiAgent: { aiModel: typeof s.aiModel === 'string' ? s.aiModel : '', chatSound: s.chatSound !== false },
          interface: { themeMode, themeAccent },
        };
        this.schema = this._buildSchema();
        this._dirty = false;
        this._initialSnap = this._snapOf(this.editing);
        this._notifyForm();
      }
      catch (e) {
        this.statusError = true;
        this.statusText = e?.message || 'Не удалось загрузить настройки';
      }
    },
    onFormInput() {
      this.statusError = false;
      this.statusText = '';
      // Грязным считаем только реальное отличие от исходного снимка (начальное заполнение не взводит Save).
      this._dirty = Boolean(this.editing && this.schema && this._snapOf(this.editing) !== this._initialSnap);
      this._notifyForm();
    },
    /** Выбор темы в oda-theme-settings: обновляем editing.interface + живое превью (себе) + dirty. */
    onThemeChanged(e) {
      const d = e?.detail || {};
      const t = normalizeUserTheme({ themeMode: d.mode, themeAccent: d.accent });
      if (!this.editing || !t?.themeMode || !t?.themeAccent)
        return;
      this.editing.interface = { themeMode: t.themeMode, themeAccent: t.themeAccent };
      if (this.isSelf)
        applyUserTheme(this.editing.interface);
      this.onFormInput();
    },
    async save() {
      if (!this.editing || !this.schema || !this.isDirty())
        return;
      const g = this.editing.aiAgent || {};
      const iface = this.editing.interface || {};
      let init = {};
      try { init = JSON.parse(this._initialSnap || '{}'); } catch { /* ignore */ }
      const nextModel = String(g.aiModel ?? '');
      const nextSound = g.chatSound !== false;
      const patch = {};
      if (nextModel !== String(init.aiModel ?? ''))
        patch.aiModel = nextModel;
      if (nextSound !== (init.chatSound !== false))
        patch.chatSound = nextSound;
      // Тема — только валидные значения и только реальный diff от снимка.
      const nextTheme = normalizeUserTheme(iface);
      if (nextTheme?.themeMode && nextTheme.themeMode !== String(init.themeMode ?? ''))
        patch.themeMode = nextTheme.themeMode;
      if (nextTheme?.themeAccent && nextTheme.themeAccent !== String(init.themeAccent ?? ''))
        patch.themeAccent = nextTheme.themeAccent;
      if (!Object.keys(patch).length)
        return;
      this.statusError = false;
      this.statusText = 'Сохранение…';
      this._saving = true;
      this._notifyForm();
      try {
        let saved;
        if (this.isSelf && typeof WORK.saveUserSettings === 'function') {
          saved = await WORK.saveUserSettings(patch);
        }
        else {
          saved = await WORK.fetch('/', 'user_settings_save', {}, { ...patch, ...(!this.isSelf && this.targetUid ? { uid: this.targetUid } : {}) });
        }
        // Пустая модель = «По умолчанию системы»: чистим кэш LS, чтобы он не перебивал дефолт.
        if (this.isSelf && 'aiModel' in patch && !patch.aiModel)
          clearUserPreferredModelCache();
        const s = saved && typeof saved === 'object' ? saved : (WORK.userSettings || {});
        const savedTheme = normalizeUserTheme(s);
        this.editing = {
          aiAgent: { aiModel: typeof s.aiModel === 'string' ? s.aiModel : '', chatSound: s.chatSound !== false },
          interface: {
            themeMode: savedTheme?.themeMode ?? String(iface.themeMode ?? ''),
            themeAccent: savedTheme?.themeAccent ?? String(iface.themeAccent ?? ''),
          },
        };
        this._initialSnap = this._snapOf(this.editing);
        this._dirty = false;
        if (this.isSelf && 'aiModel' in patch && patch.aiModel)
          broadcastUserModel(patch.aiModel);
        this.statusText = 'Сохранено';
        clearTimeout(this._stTimer);
        this._stTimer = setTimeout(() => { this.statusText = ''; }, 2000);
        this._notifyForm();
      }
      catch (e) {
        this.statusError = true;
        this.statusText = e?.message || 'Ошибка сохранения';
        this._notifyForm();
        throw e;
      }
      finally {
        this._saving = false;
      }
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
