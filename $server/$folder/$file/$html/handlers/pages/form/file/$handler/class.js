import { applyTextFileState } from '/~/lib/text-file-state.js';
import { parseWorkLinkHref } from '/~/lib/work-links.js';
import { openInExplorerTab } from '/~/lib/open-tab.js';

const htmlViewer = {
  is: 'oda-html-viewer',
  imports: 'oda//code-editor.js',
  template: /*html*/`
        <style>
            :host{
                @apply --flex;
                @apply --vertical;
                overflow: hidden;
                min-height: 0;
            }
            iframe{
                flex: 1 1 auto;
                width: 100%;
                min-height: 0;
                border: none;
                border-radius: 0;
                background: white;
                display: block;
            }
            oda-code-editor{
                flex: 1 1 auto;
                min-height: 0;
                height: 100%;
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
                iframe {
                    height: 100vh !important;
                }
            }
        </style>
        <!-- sandbox: скрипты работают в изолированном источнике без доступа к родителю; топ-навигация и формы запрещены -->
        <iframe ~if="!editMode && !loading && !loadError" :src="previewSrc" sandbox="allow-scripts" loading="lazy"></iframe>
        <oda-code-editor ~if="editMode && !loading && !loadError"
            :src="value"
            mode="html"
            :read-only="!canEdit"
            @change="_onEditorChange"
        ></oda-code-editor>
        <div class="state" ~if="loading">Загрузка…</div>
        <div class="state" ~if="loadError">{{loadError}}</div>
    `,
  editMode: false,
  value: '',
  _previewVersion: 0,
  get previewSrc() {
    const u = this.$item?.url;
    if (!u)
      return '';
    try {
      const url = new URL(u, globalThis.location?.origin || 'http://localhost');
      url.searchParams.set('_html_preview', String(this._previewVersion || 0));
      return url.href;
    }
    catch {
      return u;
    }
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
    this.value = text;
    this.editMode = false;
    this._previewVersion = (this._previewVersion || 0) + 1;
    if (this.$item)
      this.$item.isChanged = false;
  },
  _applySavedValue(value) {
    this.value = value;
    this._previewVersion = (this._previewVersion || 0) + 1;
    if (this.$item)
      this.$item.isChanged = false;
  },
  _afterSave() {
    this.$form?.syncFromView?.(this);
  },
  _onEditorChange(e) {
    const next = e?.detail?.value ?? e?.detail ?? '';
    const text = typeof next === 'string' ? next : String(next ?? '');
    if (this.value === text)
      return;
    this.value = text;
    const dirty = this.value !== this._original;
    if (this.$item)
      this.$item.isChanged = dirty;
    this.fire?.('changed', dirty);
  },
  toggleEditMode() {
    if (!this.canEdit || this.loading || this.loadError)
      return;
    this.editMode = !this.editMode;
    this.fire?.('mode-change', this.editMode);
  },
  attached() {
    this._workLinkMsgBound ??= e => this._onWorkLinkMessage(e);
    globalThis.addEventListener('message', this._workLinkMsgBound);
  },
  detached() {
    if (this._workLinkMsgBound)
      globalThis.removeEventListener('message', this._workLinkMsgBound);
  },
  async _onWorkLinkMessage(e) {
    const frame = this.$?.('iframe');
    if (!frame || e?.source !== frame.contentWindow)
      return;
    const d = e.data;
    if (!d || d.type !== 'work:open-link')
      return;
    const target = parseWorkLinkHref(d.href || d.path);
    if (!target || !target.path)
      return;
    let item = await (globalThis.WORK || globalThis.top?.WORK)?.get_item?.(target.path, 'info').catch(() => null);
    if (Array.isArray(item))
      item = item.at(-1) || null;
    if (!item)
      return;
    const rawView = String(d.view || '').trim().replace(/^\/+|\/+$/g, '');
    const safeView = rawView && !rawView.includes('..') && !/[<>{}]/.test(rawView) ? rawView : '';
    const nav = target.nav || (safeView ? { view: safeView } : undefined);
    await openInExplorerTab(item, nav || undefined);
  },
  $listeners: {
    keydown(e) {
      if ((e.ctrlKey || e.metaKey) && (e.key === 's' || e.key === 'S' || e.key === 'ы' || e.key === 'Ы')) {
        e.preventDefault();
        e.stopPropagation();
        Promise.resolve(this.save?.()).catch(() => {});
      }
    }
  }
};
// На сервере импорты стабятся: applyTextFileState может быть undefined —
// клиентское состояние текстового файла применяем только при живом импорте.
if (typeof applyTextFileState === 'function')
  applyTextFileState(htmlViewer);
ODA(htmlViewer);
export default {
  component: {
    imports: 'oda//code-editor.js, oda//button',
    fileControl: 'oda-html-viewer',
    mountToolbarSlots(formHost) {
      if (!formHost || typeof ODA?.createComponent !== 'function')
        return;
      let btn = this._htmlEditBtn;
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
        btn.addEventListener('click', () => this.$('oda-html-viewer')?.toggleEditMode?.());
        this._htmlEditBtn = btn;
      }
      btn._ownerView = this;
      if (btn.parentElement !== formHost)
        formHost.appendChild(btn);
      formHost._checkToolbarSlots?.();
      this._syncHtmlEditBtn();
    },
    _syncHtmlEditBtn() {
      const btn = this._htmlEditBtn;
      if (!btn)
        return;
      const viewer = this.$('oda-html-viewer');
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
      this._syncHtmlEditBtn?.();
      this.$form?.syncFromView?.(this);
    }
  }
};
