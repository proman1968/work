export default {
    label: 'База данных',
    icon: 'carbon:data-base',
    order: 80,
    group: 'infra',
    allowUse($context) {
        return Boolean($context?.DATA?.db ?? $context?.db);
    },
};
