export default {
    hubEntity: 'marketplace_commission',
    label: 'Комиссия маркетплейса',
    icon: 'carbon:percentage',
    objects: true,
    METADATA: {
        FIELDS: [
            { id: 'moduleId', label: 'Модуль', type: 'String' },
            { id: 'amount', label: 'Сумма (₽)', type: 'Number' },
        ],
    },
};
