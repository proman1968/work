import '/~/lib/text-file-viewer.js';

export default {
  order: 1,
  default: true,
  icon($context) {
    return $context?.ext ? 'files-color:s-' + $context.ext : 'files:file';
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
        <oda-text-file-viewer ~if="isText" flex :$item @changed="_onViewerChanged"></oda-text-file-viewer>
        <div ~if="!isText" ~is="fileControl" :$item :src="url" content flex></div>
    `,
    fileControl: 'iframe',
    get isText() {
      return Boolean(this.$item?.DATA?.isTextFile);
    },
    get url() {
      return this.$item?.url;
    },
    get allowSave() {
      return Boolean(this.isText && this.$('oda-text-file-viewer')?.canEdit);
    },
    get isChanged() {
      return Boolean(this.$('oda-text-file-viewer')?.isChanged);
    },
    isDirty() {
      return this.isChanged;
    },
    get body() {
      return this.$('oda-text-file-viewer')?.body;
    },
    _onViewerChanged() {
      this.$form?.syncFromView?.(this);
    },
    save() {
      return this.$('oda-text-file-viewer')?.save?.();
    }
  }
};
