export default {
  label: 'Свойства',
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
            .req-head {
                @apply --horizontal;
                align-items: center;
                justify-content: space-between;
                flex-wrap: wrap;
                gap: 8px;
                padding: 8px 14px;
                border-bottom: 1px solid var(--subtle-border, var(--border-color));
                background: var(--content-background);
                flex-shrink: 0;
            }
            .req-status {
                font-size: 12.5px;
                color: var(--muted-color);
            }
            .design-btn {
                display: inline-flex;
                align-items: center;
                gap: 5px;
                padding: 4px 10px;
                border: 1px solid var(--border-color);
                border-radius: 6px;
                background: var(--content-background);
                color: var(--content-color);
                font-size: 12px;
                font-weight: 600;
                cursor: pointer;
            }
            .design-btn.active {
                background: var(--accent-soft);
                border-color: var(--accent-color);
                color: var(--accent-color);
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
        <div class="req-head" ~if="schema">
            <span style="font-weight:700;font-size:14px;">{{tabTitle}}</span>
            <div class="horizontal" style="gap:8px;align-items:center;">
                <span ~if="reqStatus" class="req-status">{{reqStatus}}</span>
                <button type="button" class="design-btn" ~class="{ active: designMode }" title="Дизайн расположения и кастомизация полей формы" @tap="toggleDesignMode()">
                    <oda-icon icon="icons:settings" icon-size="14"></oda-icon>
                    <span>{{designMode ? 'Готово' : 'Поля'}}</span>
                </button>
            </div>
        </div>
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
    toggleDesignMode() {
      this.designMode = !this.designMode;
    },
    _notifyForm() {
      this.$form?.syncFromView?.(this);
    },
    async attached() {
      if (this.$item) await this._syncRequisites(this.$item);
    },
    async _syncRequisites(item) {
      this.reqStatus = '';
      this.schema = null;
      this.editing = null;
      this._dirty = false;
      this._notifyForm();
      try {
        const md = await item.metadata;
        const raw = md?.STATIC?.length ? md.STATIC : md?.FIELDS;
        const list = Array.isArray(raw) ? raw : Array.isArray(raw?.fields) ? raw.fields : [];
        if (!list.length) return;
        const body = await item.body;
        this.schema = {
          path: item.path || '',
          title: item.label || item.id || '',
          FIELDS: list,
          LAYOUT: md?.STATIC_LAYOUT || md?.LAYOUT || null,
        };
        this.editing = body && typeof body === 'object' ? body : {};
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
      this.reqStatus = 'Сохранение…';
      try {
        await this.$item.save(this.editing);
        this._dirty = false;
        this.reqStatus = 'Сохранено';
        this._notifyForm();
      } catch (e) {
        this.reqStatus = String(e?.message || e);
        this._notifyForm();
        throw e;
      }
    }
  }
};
