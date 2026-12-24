export default {
    hubEntity: 'billing_subscription_ops',
    label: 'Подписка на плагин',
    icon: 'carbon:repeat',
    objects: true,
    byOwner: true,
    METADATA: {
        FIELDS: [
            { id: 'accountId', label: 'Аккаунт владельца', type: 'String', required: true },
            { id: 'moduleId', label: 'Плагин', type: 'String', required: true },
            { id: 'projects', label: 'Проектов', type: 'Number' },
            { id: 'status', label: 'Статус', type: 'String' },
            { id: 'nextChargeAt', label: 'Следующее списание', type: 'Date' },
        ],
    },
};
