const rawBodies = new WeakMap();

function clonePlainValue(val) {
  if (val == null || typeof val !== 'object')
    return val;
  if (Array.isArray(val))
    return val.map(clonePlainValue);
  const out = {};
  for (const k of Object.keys(val)) {
    const v = val[k];
    if (typeof v !== 'function')
      out[k] = clonePlainValue(v);
  }
  return out;
}

function parseListTokens(value) {
  if (value == null)
    return [];
  const raw = Array.isArray(value) ? value : String(value).split(',');
  const out = [];
  for (const item of raw) {
    const s = String(item ?? '').trim();
    if (s && !out.includes(s))
      out.push(s);
  }
  return out;
}

function listValuesOf(list) {
  if (list == null || list === '')
    return [];
  let raw;
  if (Array.isArray(list))
    raw = list.map(item => item && typeof item === 'object' ? (item.value ?? item.id ?? item.label ?? '') : item);
  else if (typeof list === 'string')
    raw = list.split(list.includes('|') ? '|' : (list.includes(';') ? ';' : ','));
  else if (typeof list === 'object')
    raw = Object.keys(list);
  else
    return [];
  const out = [];
  for (const item of raw) {
    const s = String(item ?? '').trim();
    if (s && !out.includes(s))
      out.push(s);
  }
  return out;
}

function normalizeFieldValue(field, value, allValues) {
  if (!field || typeof field !== 'object')
    return value;
  if (field.multiple === true) {
    const sourceList = field.optionsFrom ? parseListTokens(allValues?.[field.optionsFrom]) : field.list;
    const allowed = listValuesOf(sourceList);
    if (field.optionsFrom && !allowed.length)
      return '';
    const strict = field.optionsFrom ? true : (field.allowOther !== true && allowed.length > 0);
    const out = [];
    for (const token of parseListTokens(value)) {
      if (strict && !allowed.includes(token))
        continue;
      if (!out.includes(token))
        out.push(token);
    }
    return out.join(', ');
  }
  if (field.optionsFrom) {
    const allowed = parseListTokens(allValues?.[field.optionsFrom]);
    const s = String(value ?? '').trim();
    if (!allowed.length)
      return '';
    return s && allowed.includes(s) ? s : '';
  }
  return value;
}

export default {
  label: 'Свойства',
  description: 'Название, статические свойства, секретные параметры и раскладка формы узла',
  icon: 'editor:mode-edit',
  order: 10,
  default: true,
  allowSave: true,
  hasSettings: true,
  async allowUse($context) {
    try {
      const md = await $context?.METADATA;
      const raw = md?.STATIC?.length ? md.STATIC : md?.FIELDS;
      const rawList = Array.isArray(raw) ? raw : Array.isArray(raw?.fields) ? raw.fields : [];
      const list = rawList.filter(f => f && f.enabled !== false);
      return list.length > 0;
    } catch {
      return false;
    }
  },
  component: {
    imports: 'oda//icon, oda//button, /oda/components/layouts/editor-form/editor-form.js',
    template: /* html */`
        <style>
            :host {
                @apply --vertical;
                @apply --flex;
                overflow: hidden;
                background: var(--content-background);
                color: var(--content-color);
            }
            .req-scroll {
                @apply --vertical;
                @apply --flex;
                overflow: auto;
                min-height: 0;
            }
            .req-notice {
                margin: 10px 14px 0;
                padding: 9px 12px;
                border-radius: 8px;
                font-size: 12.5px;
                background: rgba(16, 185, 129, 0.12);
                color: #047857;
            }
            .req-notice[error] {
                background: rgba(239, 68, 68, 0.12);
                color: #b91c1c;
            }
            oda-editor-form {
                @apply --flex;
                width: 100%;
                min-height: 0;
            }
        </style>
        <div ~if="noticeText" class="req-notice" :error="noticeError">{{noticeText}}</div>
        <div class="req-scroll vertical flex" ~if="schema && editing">
            <oda-editor-form class="flex" hide-title defer-layout-save ::design-mode="designMode" :layout-key="layoutKey"
                :readonly="!canEdit" :metadata="schema" :data="editing" :context="formContext"
                @input="onFormInput" @change="onFormInput" @cell-changed="onFormInput"
                @field-action="onFieldAction" @layout-changed="onLayoutChanged"></oda-editor-form>
        </div>
        <div ~if="!schema" style="padding:20px;color:var(--muted-color);">Для этого узла статические поля не объявлены.</div>
    `,
    $handler: null,
    $form: null,
    canEdit: true,
    get allowSave() {
      return Boolean(this.canEdit && this.schema);
    },
    get canSave() {
      return Boolean(this.canEdit);
    },
    get hasSettings() {
      return Boolean(this.canEdit && this.schema);
    },
    designMode: false,
    schema: null,
    editing: null,
    formContext: null,
    hasConnectionTest: false,
    testing: false,
    noticeText: '',
    noticeError: false,
    _dirty: false,
    _layoutDirty: false,
    _layoutKind: 'LAYOUT',
    _initialSnap: '',
    _initialClassSnap: '',
    reqStatus: '',
    $item: {
      $def: null,
      set(n, o) {
        if (o && this._onChanged)
          o.unlisten?.('changed', this._onChanged);
        if (n) {
          this._onChanged ??= () => this._handleExternalChanged();
          n.listen?.('changed', this._onChanged);
          this._syncRequisites(n);
        }
      }
    },
    get tabTitle() {
      return this.$handler?.DATA?.label || this.$handler?.label || 'Свойства';
    },
    get layoutKey() {
      const p = this.$item?.short || this.$item?.path || this.$item?.id || '';
      return p ? `class-static:${p}` : '';
    },
    _isNonSavedField(f) {
      return Boolean(f?.readonly === true || String(f?.type || '').trim().toLowerCase() === 'button');
    },
    _snapOf(obj) {
      const fields = this.schema?.FIELDS || [];
      const out = {};
      for (const f of fields) {
        if (f?.id && !this._isNonSavedField(f))
          out[f.id] = obj?.[f.id] ?? '';
      }
      return JSON.stringify(out);
    },
    _isSecretField(f) {
      return Boolean(f?.secret || f?.isSecret === true);
    },
    _nonSecretSnapOf(obj) {
      const fields = this.schema?.FIELDS || [];
      const out = {};
      for (const f of fields) {
        if (f?.id && !this._isSecretField(f) && !this._isNonSavedField(f))
          out[f.id] = obj?.[f.id] ?? '';
      }
      return JSON.stringify(out);
    },
    get isChanged() {
      return this.isDirty();
    },
    isDirty() {
      if (!this.editing || !this.schema)
        return false;
      if (this._layoutDirty && this.canEdit)
        return true;
      if (!this._dirty)
        return false;
      return this._snapOf(this.editing) !== this._initialSnap;
    },
    showSettings() {
      if (this.canEdit)
        this.toggleDesignMode();
    },
    get headerStatus() {
      return this.reqStatus || '';
    },
    get headerActions() {
      if (!this.schema) return [];
      const actions = [];
      if (this.canEdit) {
        actions.push({
          id: 'design',
          icon: 'icons:settings',
          label: this.designMode ? 'Готово' : 'Поля',
          title: 'Дизайн расположения и кастомизация полей формы',
          active: Boolean(this.designMode),
          onClick: () => this.toggleDesignMode(),
        });
      }
      return actions;
    },
    toggleDesignMode() {
      if (!this.canEdit)
        return;
      this.designMode = !this.designMode;
      this.$subviewHost?.refreshHeader?.();
    },
    onLayoutChanged(e) {
      this._layoutDirty = Boolean(e?.detail?.dirty ?? true);
      this.reqStatus = '';
      this.noticeText = '';
      this.noticeError = false;
      this._notifyForm();
    },
    _notifyForm() {
      this.$form?.syncFromView?.(this);
      this.$subviewHost?.refreshHeader?.();
    },
    async attached() {
      if (this.$item) {
        this._onChanged ??= () => this._handleExternalChanged();
        this.$item.unlisten?.('changed', this._onChanged);
        this.$item.listen?.('changed', this._onChanged);
        if (this._syncedFor !== this.$item)
          await this._syncRequisites(this.$item);
      }
    },
    detached() {
      if (this._externalRefreshTimer) {
        clearTimeout(this._externalRefreshTimer);
        this._externalRefreshTimer = null;
      }
      if (this.$item && this._onChanged)
        this.$item.unlisten?.('changed', this._onChanged);
    },
    _handleExternalChanged() {
      if (this._saving || this.testing || !this.$item)
        return;
      if (this._externalRefreshTimer)
        clearTimeout(this._externalRefreshTimer);
      this._externalRefreshTimer = setTimeout(() => {
        this._externalRefreshTimer = null;
        if (this._saving || this.testing || !this.$item)
          return;
        if (this.isDirty()) {
          this.noticeError = false;
          this.noticeText = 'Свойства обновлены на сервере. Сохраните свои правки или перезагрузите вкладку.';
          this._notifyForm();
          return;
        }
        this._syncRequisites(this.$item, { preserveUi: true });
      }, 80);
    },
    async _syncRequisites(item, { preserveUi = false } = {}) {
      this._syncedFor = item;
      const seq = (this._syncSeq = (this._syncSeq || 0) + 1);
      if (!preserveUi) {
        this.reqStatus = '';
        this.noticeText = '';
        this.noticeError = false;
        this.schema = null;
        this.editing = null;
        this.hasConnectionTest = false;
        this._dirty = false;
        this._initialSnap = '';
        this._initialClassSnap = '';
        this._notifyForm();
      }
      try {
        const md = await item.metadata;
        if (seq !== this._syncSeq) return;
        const raw = md?.STATIC?.length ? md.STATIC : md?.FIELDS;
        const rawList = Array.isArray(raw) ? raw : Array.isArray(raw?.fields) ? raw.fields : [];
        const list = rawList.filter(f => f && f.enabled !== false);
        if (!list.length) {
          if (preserveUi) {
            this.schema = null;
            this.editing = null;
            this._notifyForm();
          }
          return;
        }
        const body = await item.body;
        if (seq !== this._syncSeq) return;
        if (preserveUi && this.isDirty()) return;
        const rawBody = body && typeof body === 'object' ? body : {};
        rawBodies.set(this, rawBody);
        const ed = {};
        for (const f of list) {
          if (f?.id && f.id in rawBody && typeof rawBody[f.id] !== 'function')
            ed[f.id] = clonePlainValue(rawBody[f.id]);
        }
        // Чтение терпимо к массивам: многозначные поля хранятся строкой через запятую; зависимые — только из источника
        for (const f of list) {
          if (!f?.id || !(f.id in ed))
            continue;
          if (f.multiple === true)
            ed[f.id] = parseListTokens(ed[f.id]).join(', ');
        }
        for (const f of list) {
          if (!f?.id || !f.optionsFrom)
            continue;
          const allowed = parseListTokens(ed[f.optionsFrom]);
          if (f.multiple === true) {
            const tokens = parseListTokens(ed[f.id]);
            ed[f.id] = tokens.filter(t => allowed.includes(t)).join(', ');
          }
          else {
            const cur = String(ed[f.id] ?? '').trim();
            ed[f.id] = !allowed.length || (cur && !allowed.includes(cur)) ? '' : cur;
          }
        }
        if (list.some(f => f?.id === 'label') && !String(ed.label || '').trim()) {
          ed.label = item.DATA?.label || item.label || item.id || '';
        }
        if (list.some(f => f?.id === 'version')) {
          const rawV = rawBody.version ?? item.DATA?.ownData?.version ?? item.DATA?.version;
          const numV = typeof rawV === 'number' && Number.isFinite(rawV) && rawV >= 0
            ? Math.trunc(rawV)
            : (/^\d+$/.test(String(rawV ?? '').trim()) ? Number(rawV) : 0);
          ed.version = numV;
        }
        if (list.some(f => this._isSecretField(f)) && typeof item.fetch === 'function') {
          const secRes = await item.fetch('static_secrets_get').catch(() => null);
          if (seq !== this._syncSeq) return;
          if (preserveUi && this.isDirty()) return;
          if (secRes?.values && typeof secRes.values === 'object') {
            for (const [k, v] of Object.entries(secRes.values))
              ed[k] = v;
          }
          this.hasConnectionTest = Boolean(secRes?.hasTest || typeof item.test_connection === 'function');
        }
        else {
          this.hasConnectionTest = typeof item.test_connection === 'function';
        }
        const uiFields = list.map(f => {
          if (f?.isSecret === true && (!f.type || String(f.type).toLowerCase() === 'string'))
            return { ...f, type: 'password' };
          return f;
        });
        if (this.hasConnectionTest && !uiFields.some(f => String(f?.type || '').toLowerCase() === 'button' && f?.method === 'test_connection') && item.DATA?.hideAutoConnectionTest !== true) {
          uiFields.push({
            id: 'test_conn_btn',
            label: 'Проверить подключение',
            type: 'Button',
            icon: 'carbon:plug',
            method: 'test_connection',
            span: 4,
          });
        }
        let parentObj = item.$parent || null;
        if (!parentObj && item.parent)
          parentObj = await Promise.resolve(item.parent).catch(() => null);
        let infoObj = null;
        const infoMethod = item.DATA?.requisitesInfoMethod;
        if (infoMethod && typeof item.fetch === 'function')
          infoObj = await item.fetch(infoMethod).catch(() => null);
        if (seq !== this._syncSeq) return;
        this.formContext = { $item: item, $parent: parentObj, $info: infoObj };
        let canEdit = true;
        if (!globalThis.WORK?.DEV_MODE && item?.roles) {
          const roles = await Promise.resolve(item.roles).catch(() => null);
          if (Array.isArray(roles))
            canEdit = roles.includes('BOSS') || roles.includes('USER');
        }
        this.canEdit = canEdit;
        if (!canEdit)
          this.designMode = false;
        this._layoutKind = md?.STATIC?.length ? 'STATIC_LAYOUT' : 'LAYOUT';
        this.schema = {
          path: item.path || '',
          title: item.label || item.id || '',
          FIELDS: uiFields,
          LAYOUT: (md?.STATIC?.length ? md?.STATIC_LAYOUT : md?.LAYOUT) || md?.STATIC_LAYOUT || md?.LAYOUT || null,
        };
        this.editing = ed;
        this._dirty = false;
        this._layoutDirty = false;
        this._initialSnap = this._snapOf(ed);
        this._initialClassSnap = this._nonSecretSnapOf(ed);
        this._notifyForm();
      } catch (e) {
        if (!preserveUi) {
          this.reqStatus = String(e?.message || e || 'Ошибка загрузки свойств');
          this.schema = null;
          this.editing = null;
        }
      }
    },
    onFormInput() {
      this._dirty = true;
      this.reqStatus = '';
      this.noticeText = '';
      this.noticeError = false;
      this._notifyForm();
    },
    async onFieldAction(e) {
      const payload = e?.detail?.value || e?.detail || {};
      const field = payload.field;
      if (!field || !this.$item)
        return;
      if (field.dialogImports && field.dialogComponent) {
        try {
          const modUrl = field.dialogImports.startsWith('~/') ? '/' + field.dialogImports : field.dialogImports;
          await import(modUrl);
          await ODA.waitReg?.(field.dialogComponent);
          const el = ODA.createElement(field.dialogComponent, {
            $item: this.$item,
            $formView: this,
            field,
          });
          await WORK.showDialog(el, {
            allowClose: true,
            TITLE: { label: field.dialogTitle || field.label || 'Действие', icon: field.icon || 'icons:settings' },
            OK: null,
            CANCEL: { label: 'Закрыть', icon: 'icons:close' },
          });
        }
        catch (err) {
          if (!(err instanceof WORK.CancelError)) {
            this.noticeError = true;
            this.noticeText = String(err?.message || err);
            this._notifyForm();
          }
        }
        return;
      }
      if (!field.method)
        return;
      if (field.method === 'test_connection') {
        await this.testConnection();
        return;
      }
      if (this.testing || field._busy)
        return;
      field._busy = true;
      this.testing = true;
      this.noticeText = '';
      this.noticeError = false;
      this.reqStatus = 'Выполняется…';
      this._notifyForm();
      try {
        const res = await this.$item.fetch(field.method, { place: this.$item.path });
        if (res?.error || res?.ok === false) {
          this.noticeError = true;
          this.noticeText = String(res?.error || res?.message || 'Ошибка выполнения действия');
          this.reqStatus = 'Ошибка';
        }
        else {
          this.noticeError = false;
          const keys = res?.updated && typeof res.updated === 'object' ? Object.keys(res.updated) : [];
          this.noticeText = res?.message || res?.note || (keys.length ? `Обновлено: ${keys.join(', ')}.` : `Действие «${field.label}» выполнено.`);
          this.reqStatus = 'Выполнено';
        }
      }
      catch (err) {
        this.noticeError = true;
        this.noticeText = String(err?.message || err);
        this.reqStatus = 'Ошибка';
      }
      finally {
        field._busy = false;
        this.testing = false;
        this.$item?.reset?.();
        await this.$item?.info?.({ deep: 0, reset: true }).catch(() => null);
        this.$item?.fire?.('changed');
        await this._syncRequisites(this.$item, { preserveUi: true }).catch(() => {});
        this._notifyForm();
      }
    },
    async testConnection({ afterSave = false } = {}) {
      if (!this.$item?.fetch || this.testing) return;
      this.testing = true;
      this._notifyForm();
      try {
        const res = await this.$item.fetch('test_connection', { place: this.$item.path });
        if (res?.ok) {
          this.noticeError = false;
          const cnt = Array.isArray(res.tools) ? res.tools.length : null;
          this.noticeText = res.message || (cnt != null
            ? `${afterSave ? 'Сохранено. ' : ''}Подключение успешно (инструментов MCP: ${cnt}).`
            : `${afterSave ? 'Сохранено. ' : ''}Подключение успешно.`);
          this.reqStatus = 'Подключено';
        }
        else {
          this.noticeError = true;
          this.noticeText = (afterSave ? 'Параметры сохранены, но проверка подключения не прошла: ' : 'Проверка подключения: ')
            + (res?.error || 'ошибка соединения');
          this.reqStatus = 'Ошибка подключения';
        }
      }
      catch (e) {
        this.noticeError = true;
        this.noticeText = (afterSave ? 'Параметры сохранены, но проверка подключения не прошла: ' : '') + String(e?.message || e);
        this.reqStatus = 'Ошибка подключения';
      }
      finally {
        this.testing = false;
        this.$item?.reset?.();
        await this.$item?.info?.({ deep: 0, reset: true }).catch(() => null);
        this.$item?.fire?.('changed');
        this._notifyForm();
      }
    },
    async save() {
      if (!this.$item?.save || !this.editing) return;
      const fields = this.schema?.FIELDS || [];
      // Нормализация перед проверкой обязательных и сохранением: строка через запятую, только допустимые значения
      for (const f of fields) {
        if (!f?.id || this._isNonSavedField(f))
          continue;
        const prev = this.editing[f.id];
        const next = normalizeFieldValue(f, prev, this.editing);
        if (next !== prev)
          this.editing[f.id] = next;
      }
      const edForm = this.$?.('oda-editor-form');
      const missing = fields.filter(f => f?.required && !this._isNonSavedField(f) && !edForm?.isFieldHiddenByWhen?.(f) && !String(this.editing[f.id] ?? '').trim());
      if (missing.length) {
        this.reqStatus = `Заполните обязательное поле: ${missing.map(f => f.label || f.id).join(', ')}`;
        this.noticeError = true;
        this.noticeText = this.reqStatus;
        this._notifyForm();
        throw new Error(this.reqStatus);
      }
      this.reqStatus = 'Сохранение…';
      this.noticeText = '';
      this.noticeError = false;
      this._saving = true;
      this._notifyForm();
      try {
        const hasSecrets = fields.some(f => this._isSecretField(f));
        const classChanged = this._nonSecretSnapOf(this.editing) !== this._initialClassSnap;
        const layoutChanged = Boolean(this._layoutDirty);
        const nextLayout = layoutChanged ? edForm?.exportLayout?.() : null;
        let payload;
        if (hasSecrets && !classChanged && !layoutChanged) {
          payload = {};
          for (const f of fields) {
            if (this._isSecretField(f) && f.id)
              payload[f.id] = this.editing[f.id] ?? '';
          }
        }
        else {
          const rawBody = rawBodies.get(this) || {};
          payload = Object.defineProperties({}, Object.getOwnPropertyDescriptors(rawBody));
          for (const f of fields) {
            if (!f?.id || this._isNonSavedField(f)) continue;
            const val = clonePlainValue(this.editing[f.id]);
            const existed = f.id in rawBody;
            const isEmpty = val === undefined || val === '' || (Array.isArray(val) && val.length === 0);
            if (this._isSecretField(f) || existed || !isEmpty)
              payload[f.id] = val;
          }
          if (layoutChanged && nextLayout != null) {
            payload.METADATA = {
              ...(rawBody.METADATA && typeof rawBody.METADATA === 'object' ? clonePlainValue(rawBody.METADATA) : {}),
              [this._layoutKind || 'LAYOUT']: nextLayout,
            };
          }
        }
        await this.$item.save(payload);
        if (layoutChanged) {
          edForm?.commitLayout?.();
          this._layoutDirty = false;
          if (this.schema && nextLayout != null)
            this.schema = { ...this.schema, LAYOUT: nextLayout };
        }
        if (this.$item.DATA && typeof this.editing.label === 'string' && this.editing.label.trim())
          this.$item.DATA.label = this.editing.label.trim();
        if (this.$item.DATA && 'color' in this.editing)
          this.$item.DATA.color = typeof this.editing.color === 'string' ? this.editing.color.trim() : '';
        this.$item.increaseVersion?.();
        const freshBody = await Promise.resolve(this.$item.body).catch(() => null);
        if (freshBody && typeof freshBody === 'object') {
          rawBodies.set(this, freshBody);
          if ('version' in freshBody)
            this.editing = { ...this.editing, version: freshBody.version };
        }
        this.$item.fire?.('changed');
        if (hasSecrets && typeof this.$item.fetch === 'function') {
          const secRes = await this.$item.fetch('static_secrets_get').catch(() => null);
          if (secRes?.values && typeof secRes.values === 'object') {
            this.editing = { ...this.editing, ...secRes.values };
          }
        }
        this._initialSnap = this._snapOf(this.editing);
        this._initialClassSnap = this._nonSecretSnapOf(this.editing);
        this._dirty = false;
        this.reqStatus = 'Сохранено';
        this.noticeError = false;
        this.noticeText = 'Свойства сохранены.';
        this.$item.fire?.('changed');
        this._notifyForm();
        if (this.hasConnectionTest)
          await this.testConnection({ afterSave: true });
      } catch (e) {
        this.reqStatus = String(e?.message || e);
        this.noticeError = true;
        this.noticeText = this.reqStatus;
        this._notifyForm();
        throw e;
      } finally {
        this._saving = false;
      }
    }
  }
};
