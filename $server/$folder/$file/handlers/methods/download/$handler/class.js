export default {
    icon: 'icons:file-download',
    label: 'Скачать',
    order: 20,
    execute() {
        this.$context?.download?.();
    },
};