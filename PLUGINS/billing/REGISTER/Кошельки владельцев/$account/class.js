export default {
    hubEntity: 'billing_wallets',
    label: 'Кошельки владельцев',
    icon: 'carbon:wallet',
    objects: true,
    byOwner: true,
    METADATA: {
        FIELDS: [
            { id: 'accountId', label: 'Аккаунт владельца', type: 'String', required: true },
            { id: 'amount', label: 'Доступный баланс (₽)', type: 'Number' },
            { id: 'heldAmount', label: 'На холде (₽)', type: 'Number' },
        ],
    },
};
