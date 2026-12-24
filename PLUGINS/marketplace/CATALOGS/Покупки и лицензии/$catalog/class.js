export default {
    hubEntity: 'marketplace_purchases',
    label: 'Покупки и лицензии',
    icon: 'carbon:certificate',
    objects: true,
    byOwner: true,
    METADATA: {
        FIELDS: [
            { id: 'purchaseId', label: 'ID покупки', type: 'String', required: true },
            { id: 'moduleId', label: 'ID модуля', type: 'String', required: true },
            { id: 'buyerAccountId', label: 'Покупатель', type: 'String', required: true },
            { id: 'authorAccountId', label: 'Автор', type: 'String' },
            { id: 'price', label: 'Сумма (₽)', type: 'Number' },
            { id: 'commissionAmount', label: 'Комиссия (₽)', type: 'Number' },
            { id: 'authorAmount', label: 'Доход автора (₽)', type: 'Number' },
        ],
    },
};
