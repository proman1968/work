export default {
    icon: 'icons:file-download',
    label: 'Скачать',
    isMenu: true,
    execute() {
        this.$context?.download?.();
    },
};