export default {
    hubEntity: 'marketplace_withdrawals',
    label: 'Заявки на вывод',
    icon: 'carbon:money',
    objects: true,
    byOwner: true,
    METADATA: {
        FIELDS: [
            { id: 'withdrawalId', label: 'Номер заявки', type: 'String', required: true },
            { id: 'accountId', label: 'Аккаунт', type: 'String', required: true },
            { id: 'amount', label: 'Сумма (₽)', type: 'Number', required: true },
            { id: 'status', label: 'Статус', type: 'String' },
            { id: 'requisites', label: 'Реквизиты', type: 'String' },
        ],
    },
};
