export default {
  label: 'Свойства',
  icon: 'editor:mode-edit',
  order: 10,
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
    imports: 'oda//icon, oda//button, ~/lib//editor-form',
    template: /* html */`
        <style>
            :host {
                @apply --vertical;
                @apply --flex;
                overflow: hidden;
                background: var(--content-background);
                color: var(--content-color);
            }
            .req-bar {
                @apply --horizontal;
                align-items: center;
                justify-content: space-between;
                flex-wrap: wrap;
                gap: 10px;
                padding: 10px 16px;
                border-bottom: 1px solid var(--subtle-border, var(--border-color));
                background: var(--content-background);
                flex-shrink: 0;
            }
            .req-status {
                font-size: 12.5px;
                color: var(--muted-color);
            }
            @media (max-width: 768px) {
                .req-bar {
                    padding: 8px 12px;
                }
            }
        </style>
        <div class="req-bar">
            <span style="font-weight:700;font-size:14px;">{{tabTitle}}</span>
            <div class="horizontal" style="gap:8px;align-items:center;">
                <span ~if="reqStatus" class="req-status">{{reqStatus}}</span>
                <oda-button ~if="dataAccessNode" icon="icons:save" info-invert @tap="saveRequisites()">Сохранить</oda-button>
            </div>
        </div>
        <item-editor-form ~if="dataAccessNode" flex :data-access-node="dataAccessNode"></item-editor-form>
        <div ~if="!dataAccessNode" style="padding:20px;color:var(--muted-color);">Для этого узла статические поля не объявлены.</div>
    `,
    $handler: null,
    dataAccessNode: null,
    requisitesBody: null,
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
    async attached() {
      if (this.$item) await this._syncRequisites(this.$item);
    },
    async _syncRequisites(item) {
      this.reqStatus = '';
      this.dataAccessNode = null;
      this.requisitesBody = null;
      try {
        const md = await item.METADATA;
        const raw = md?.STATIC?.length ? md.STATIC : md?.FIELDS;
        const list = Array.isArray(raw) ? raw : Array.isArray(raw?.fields) ? raw.fields : [];
        if (!list.length) return;
        const node = await item.dataAccessRoot;
        this.dataAccessNode = node?.children?.find(n => n.field.id === 'STATIC') || node?.children?.find(n => n.field.id === 'FIELDS') || null;
        this.requisitesBody = node ? await node.getDataRoot() : null;
      } catch {
        this.dataAccessNode = null;
      }
    },
    async saveRequisites() {
      if (!this.$item?.save || !this.requisitesBody) return;
      this.reqStatus = 'Сохранение…';
      try {
        await this.$item.save(this.requisitesBody);
        this.reqStatus = 'Сохранено';
      } catch (e) {
        this.reqStatus = String(e?.message || e);
      }
    }
  }
};
