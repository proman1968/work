export default {
    icon: 'icons:file-download',
    execute() {
        this.$context?.download?.();
    },
};