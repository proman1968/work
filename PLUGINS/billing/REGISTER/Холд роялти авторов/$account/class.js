export default {
    hubEntity: 'billing_holds',
    label: 'Холд роялти авторов',
    icon: 'carbon:locked',
    objects: true,
    byOwner: true,
    METADATA: {
        FIELDS: [
            { id: 'accountId', label: 'Аккаунт автора', type: 'String', required: true },
            { id: 'amount', label: 'Сумма на холде (₽)', type: 'Number' },
            { id: 'releaseAt', label: 'Дата разблокировки', type: 'Date' },
        ],
    },
};
