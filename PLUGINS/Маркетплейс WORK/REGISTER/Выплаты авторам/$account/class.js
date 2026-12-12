export default {
    label: 'Выплаты авторам',
    icon: 'carbon:currency',
    objects: true,
    METADATA: {
        FIELDS: [
            { id: 'accountId', label: 'Автор', type: 'String' },
            { id: 'amount', label: 'Сумма (₽)', type: 'Number' },
        ],
    },
};
