export default {
    icon: 'carbon:data-base',
    label: 'Данные',
    allowUse($context) {
        return !$context?.DATA?.isSystem;
    },
}
