import '/~/lib/text-file-viewer.js';

export default {
  order: 1,
  default: true,
  icon($context) {
    const canSave = Boolean(
      ($context?.isTextFile ?? $context?.DATA?.isTextFile)
      || this.DATA?.allowSave
      || this.DATA?.component?.allowSave
    );
    return canSave ? 'carbon:edit' : 'carbon:view';
  },
  label($context) {
    if ($context?.ext) {
      const canSave = Boolean(
        ($context?.isTextFile ?? $context?.DATA?.isTextFile)
        || this.DATA?.allowSave
        || this.DATA?.component?.allowSave
      );
      return (canSave ? 'edit' : 'view') + ' (' + String($context.ext).toLowerCase() + ')';
    }
    return 'Файл';
  },
  component: {
    imports: 'oda//icon',
    template: /*html*/`
        <style>
            :host{
                @apply --flex;
                @apply --vertical;
                overflow: hidden;
            }
            @media print {
                :host {
                    overflow: visible !important;
                    height: auto !important;
                    max-height: none !important;
                }
            }
            object{
                border: none;
            }
        </style>
        <oda-text-file-viewer ~if="useTextViewer" flex :$item @changed="_onViewerChanged"></oda-text-file-viewer>
        <div ~if="!useTextViewer" ~is="fileControl" :$item :src="url" content flex @changed="_onViewerChanged" @mode-change="_onViewerChanged"></div>
    `,
    fileControl: 'iframe',
    get isText() {
      return Boolean(this.$item?.DATA?.isTextFile);
    },
    get hasCustomControl() {
      const fc = this.fileControl;
      return Boolean(fc && fc !== 'iframe');
    },
    get useTextViewer() {
      return Boolean(this.isText && !this.hasCustomControl);
    },
    get url() {
      return this.$item?.url;
    },
    get viewerControl() {
      if (this.hasCustomControl)
        return this.$(this.fileControl) || null;
      return this.isText ? (this.$('oda-text-file-viewer') || null) : null;
    },
    get allowSave() {
      const c = this.viewerControl;
      if (!c)
        return false;
      if (typeof c.allowSave === 'boolean')
        return c.allowSave;
      if (typeof c.canEdit === 'boolean')
        return Boolean(c.canEdit);
      return false;
    },
    get isChanged() {
      const c = this.viewerControl;
      if (c) {
        if (typeof c.isChanged === 'boolean')
          return c.isChanged;
        if (typeof c.isDirty === 'function')
          return Boolean(c.canSave !== false && c.isDirty());
      }
      return Boolean(this.$item?.isChanged);
    },
    isDirty() {
      return this.isChanged;
    },
    get body() {
      return this.viewerControl?.body ?? this.$item?.body;
    },
    _onViewerChanged() {
      this.$form?.syncFromView?.(this);
    },
    save() {
      return this.viewerControl?.save?.();
    }
  }
};
