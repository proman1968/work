export default {
    hubEntity: 'marketplace_wallets',
    label: 'Кошельки work-wallet',
    icon: 'carbon:wallet',
    objects: true,
    METADATA: {
        FIELDS: [
            { id: 'accountId', label: 'Аккаунт владельца', type: 'String', required: true },
            { id: 'amount', label: 'Сумма (₽)', type: 'Number' },
        ],
    },
};
