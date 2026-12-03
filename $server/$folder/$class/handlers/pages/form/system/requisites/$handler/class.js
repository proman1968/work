export default {
  label: 'Свойства',
  description: 'Название, статические свойства и раскладка формы узла',
  icon: 'editor:mode-edit',
  order: 10,
  allowSave: true,
  hasSettings: true,
  async allowUse($context) {
    try {
      const md = await $context?.METADATA;
      const raw = md?.STATIC?.length ? md.STATIC : md?.FIELDS;
      const list = Array.isArray(raw) ? raw : Array.isArray(raw?.fields) ? raw.fields : [];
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
                @apply --flex;
                overflow: auto;
                min-height: 0;
            }
            oda-editor-form {
                max-width: 980px;
            }
        </style>
        <div class="req-scroll" ~if="schema && editing">
            <oda-editor-form hide-title ::design-mode="designMode" :layout-key="layoutKey"
                :metadata="schema" :data="editing"
                @input="onFormInput" @change="onFormInput" @cell-changed="onFormInput"></oda-editor-form>
        </div>
        <div ~if="!schema" style="padding:20px;color:var(--muted-color);">Для этого узла статические поля не объявлены.</div>
    `,
    $handler: null,
    $form: null,
    allowSave: true,
    hasSettings: true,
    designMode: false,
    schema: null,
    editing: null,
    _dirty: false,
    reqStatus: '',
    $item: {
      $def: null,
      set(n) {
        if (n) this._syncRequisites(n);
      }
    },
    get tabTitle() {
      return this.$handler?.DATA?.label || this.$handler?.label || 'Свойства';
    },
    get layoutKey() {
      const p = this.$item?.short || this.$item?.path || this.$item?.id || '';
      return p ? `class-static:${p}` : '';
    },
    get isChanged() {
      return Boolean(this._dirty);
    },
    isDirty() {
      return Boolean(this._dirty);
    },
    showSettings() {
      this.toggleDesignMode();
    },
    get headerStatus() {
      return this.reqStatus || '';
    },
    get headerActions() {
      if (!this.schema) return [];
      return [{
        id: 'design',
        icon: 'icons:settings',
        label: this.designMode ? 'Готово' : 'Поля',
        title: 'Дизайн расположения и кастомизация полей формы',
        active: Boolean(this.designMode),
        onClick: () => this.toggleDesignMode(),
      }];
    },
    toggleDesignMode() {
      this.designMode = !this.designMode;
      this.$subviewHost?.refreshHeader?.();
    },
    _notifyForm() {
      this.$form?.syncFromView?.(this);
      this.$subviewHost?.refreshHeader?.();
    },
    async attached() {
      if (this.$item && this._syncedFor !== this.$item)
        await this._syncRequisites(this.$item);
    },
    async _syncRequisites(item) {
      this._syncedFor = item;
      const seq = (this._syncSeq = (this._syncSeq || 0) + 1);
      this.reqStatus = '';
      this.schema = null;
      this.editing = null;
      this._dirty = false;
      this._notifyForm();
      try {
        const md = await item.metadata;
        if (seq !== this._syncSeq) return;
        const raw = md?.STATIC?.length ? md.STATIC : md?.FIELDS;
        const list = Array.isArray(raw) ? raw : Array.isArray(raw?.fields) ? raw.fields : [];
        if (!list.length) return;
        const body = await item.body;
        if (seq !== this._syncSeq) return;
        const ed = body && typeof body === 'object' ? body : {};
        if (list.some(f => f?.id === 'label') && !String(ed.label || '').trim()) {
          ed.label = item.DATA?.label || item.label || item.id || '';
        }
        this.schema = {
          path: item.path || '',
          title: item.label || item.id || '',
          FIELDS: list,
          LAYOUT: md?.STATIC_LAYOUT || md?.LAYOUT || null,
        };
        this.editing = ed;
        this._notifyForm();
      } catch {
        this.schema = null;
        this.editing = null;
      }
    },
    onFormInput() {
      this._dirty = true;
      this.reqStatus = '';
      this._notifyForm();
    },
    async save() {
      if (!this.$item?.save || !this.editing) return;
      const missing = (this.schema?.FIELDS || []).filter(f => f?.required && !String(this.editing[f.id] ?? '').trim());
      if (missing.length) {
        this.reqStatus = `Заполните обязательное поле: ${missing.map(f => f.label || f.id).join(', ')}`;
        this._notifyForm();
        throw new Error(this.reqStatus);
      }
      this.reqStatus = 'Сохранение…';
      this._notifyForm();
      try {
        await this.$item.save(this.editing);
        if (this.$item.DATA && typeof this.editing.label === 'string' && this.editing.label.trim())
          this.$item.DATA.label = this.editing.label.trim();
        this._dirty = false;
        this.reqStatus = 'Сохранено';
        this.$item.fire?.('changed');
        this._notifyForm();
      } catch (e) {
        this.reqStatus = String(e?.message || e);
        this._notifyForm();
        throw e;
      }
    }
  }
};
