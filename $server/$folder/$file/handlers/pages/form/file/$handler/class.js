export default {
  order: 1,
  default: true,
  icon($context) {
    return $context?.ext ? 'files-color:s-' + $context.ext : 'files:file';
  },
  label($context) {
    if ($context?.ext) {
      const canSave = Boolean(this.DATA?.allowSave || this.DATA?.component?.allowSave);
      return (canSave ? 'edit' : 'view') + ' (' + String($context.ext).toLowerCase() + ')';
    }
    return 'Файл';
  },
  component: {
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
        <div ~is="fileControl" :$item :src="url" content flex></div>
    `,
    $public: {
      allowSave: false
    },
    fileControl: 'iframe',
    get url() {
      return this.$item?.url;
    }
  }
};
