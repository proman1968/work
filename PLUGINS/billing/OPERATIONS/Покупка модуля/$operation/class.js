export default {
    hubEntity: 'marketplace_purchase_ops',
    label: 'Покупка модуля',
    icon: 'carbon:shopping-cart',
    objects: true,
    byOwner: true,
    METADATA: {
        FIELDS: [
            { id: 'moduleId', label: 'Модуль', type: 'String', required: true },
            { id: 'buyerAccountId', label: 'Покупатель', type: 'String', required: true },
            { id: 'authorAccountId', label: 'Автор', type: 'String', required: true },
            { id: 'amount', label: 'Цена (₽)', type: 'Number', required: true },
            { id: 'commissionAmount', label: 'Комиссия (₽)', type: 'Number' },
            { id: 'authorAmount', label: 'Выплата автору (₽)', type: 'Number' },
        ],
    },
};
