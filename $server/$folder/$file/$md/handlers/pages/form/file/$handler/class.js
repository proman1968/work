import { applyTextFileState } from '/~/lib/text-file-state.js';
import { fixWorkMdLinks, fixMdHistoryLinks, parseWorkLinkHref } from '/~/lib/work-links.js';
import { openInExplorerTab } from '/~/lib/open-tab.js';

const mdViewer = {
  is: 'oda-md-viewer',
  imports: '/oda//markdown/markdown.js',
  template: /*html*/`
        <style>
            :host{
                @apply --flex;
                @apply --vertical;
                overflow: hidden;
                min-height: 0;
            }
            oda-markdown{
                flex: 1 1 auto;
                min-height: 0;
            }
            .state{
                flex: 1 1 auto;
                padding: 24px;
                color: var(--content-color, #0f172a);
                white-space: pre-wrap;
            }
            @media print {
                :host {
                    overflow: visible !important;
                    height: auto !important;
                    max-height: none !important;
                }
            }
        </style>
        <oda-markdown ~if="!loading && !loadError"
            :value="value"
            :viewer-value="previewValue"
            :edit-mode="editMode"
            :read-only="!canEdit"
            flex
            @change="_onChanged"
        ></oda-markdown>
        <div class="state" ~if="loading">Загрузка…</div>
        <div class="state" ~if="loadError">{{loadError}}</div>
    `,
  value: '',
  editMode: false,
  canEdit: false,
  _basePath: '',
  _lastDirty: false,
  get previewValue() {
    let text = String(this.value ?? '');
    if (!text)
      return text;
    const n = this.$item;
    const base = this._basePath || n?.short || n?.path || '';
    try {
      text = fixWorkMdLinks(text, base);
      text = fixMdHistoryLinks(text);
    }
    catch { /* оставляем исходный текст */ }
    return text;
  },
  get body() {
    return this.value;
  },
  _computeChanged() {
    return this.value !== this._original;
  },
  _saveValue() {
    return String(this.value ?? '');
  },
  _applyLoadedText(item, text) {
    this._basePath = item?.short || item?.path || '';
    this.value = text;
    this._lastDirty = false;
    this.editMode = false;
    if (this.$item)
      this.$item.isChanged = false;
  },
  _applySavedValue() {
    this._lastDirty = false;
    if (this.$item)
      this.$item.isChanged = false;
  },
  _onChanged(e) {
    const next = e?.detail?.value ?? e?.detail ?? '';
    const text = typeof next === 'string' ? next : String(next ?? '');
    if (this.value === text)
      return;
    this.value = text;
    const dirty = this.value !== this._original;
    if (dirty !== this._lastDirty) {
      this._lastDirty = dirty;
      if (this.$item)
        this.$item.isChanged = dirty;
      this.fire?.('changed', dirty);
    }
  },
  toggleEditMode() {
    if (!this.canEdit || this.loading || this.loadError)
      return;
    this.editMode = !this.editMode;
    this.fire?.('mode-change', this.editMode);
  },
  _onMdLink(e) {
    const { href, ctrl } = e?.detail || {};
    if (ctrl)
      return;
    const target = parseWorkLinkHref(href);
    if (!target)
      return;
    e.preventDefault();
    WORK.get_item(target.path).then(item => {
      if (Array.isArray(item))
        item = item.at(-1);
      if (!item)
        return;
      return openInExplorerTab(item, target.nav || undefined);
    }).catch(() => {});
  },
  attached() {
    this._mdLinkBound ??= (e => this._onMdLink(e));
    this.addEventListener('md-link', this._mdLinkBound);
  },
  detached() {
    if (this._mdLinkBound)
      this.removeEventListener('md-link', this._mdLinkBound);
  },
  $listeners: {
    keydown(e) {
      if ((e.ctrlKey || e.metaKey) && (e.key === 's' || e.key === 'S' || e.key === 'ы' || e.key === 'Ы')) {
        e.preventDefault();
        e.stopPropagation();
        Promise.resolve(this.save()).catch(() => {});
      }
    }
  }
};
// На сервере импорты стабятся: applyTextFileState может быть undefined —
// клиентское состояние текстового файла применяем только при живом импорте.
if (typeof applyTextFileState === 'function')
  applyTextFileState(mdViewer);
ODA(mdViewer);
export default {
  component: {
    imports: '/oda//markdown/markdown.js, oda//button',
    fileControl: 'oda-md-viewer',
    mountToolbarSlots(formHost) {
      if (!formHost || typeof ODA?.createComponent !== 'function')
        return;
      let btn = this._mdEditBtn;
      if (!btn) {
        btn = ODA.createComponent('oda-button', {
          icon: 'carbon:edit',
          iconSize: 32,
          shadow: true,
          title: 'Редактировать',
        });
        btn.setAttribute('slot', 'top-panel');
        btn.setAttribute('data-toolbar-widget', '1');
        btn.style.cssText = 'border-radius: 50%; flex-shrink: 0;';
        btn.addEventListener('click', () => this.$('oda-md-viewer')?.toggleEditMode?.());
        this._mdEditBtn = btn;
      }
      btn._ownerView = this;
      if (btn.parentElement !== formHost)
        formHost.appendChild(btn);
      formHost._checkToolbarSlots?.();
      this._syncMdEditBtn();
    },
    _syncMdEditBtn() {
      const btn = this._mdEditBtn;
      if (!btn)
        return;
      const viewer = this.$('oda-md-viewer');
      const canEdit = Boolean(viewer?.canEdit);
      const editing = Boolean(viewer?.editMode);
      btn.style.display = canEdit ? '' : 'none';
      btn.hidden = !canEdit;
      const icon = editing ? 'carbon:view' : 'carbon:edit';
      if (btn.icon !== icon)
        btn.icon = icon;
      const title = editing ? 'Просмотр' : 'Редактировать';
      if (btn.title !== title)
        btn.title = title;
      btn.toggled = editing;
    },
    _onViewerChanged() {
      this._syncMdEditBtn?.();
      this.$form?.syncFromView?.(this);
    }
  }
};
