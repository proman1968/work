export default {
    hubEntity: 'marketplace_payouts',
    label: 'Выплаты авторам',
    icon: 'carbon:currency',
    objects: true,
    byOwner: true,
    METADATA: {
        FIELDS: [
            { id: 'accountId', label: 'Автор', type: 'String' },
            { id: 'amount', label: 'Сумма (₽)', type: 'Number' },
        ],
    },
};
