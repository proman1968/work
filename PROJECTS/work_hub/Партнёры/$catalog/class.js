export default {
    hubEntity: 'partners',
    label: 'Партнёры',
    icon: 'carbon:partnership',
    description: 'Региональные франчайзеры и партнёры экосистемы WORK',
    objects: true,
    METADATA: {
        FIELDS: [
            { id: 'partnerId', label: 'ID партнёра', type: 'String', required: true },
            { id: 'accountId', label: 'ID аккаунта', type: 'String' },
            { id: 'company', label: 'Компания', type: 'String' },
            { id: 'region', label: 'Регион', type: 'String' },
            { id: 'status', label: 'Статус', type: 'String' },
            { id: 'discountPct', label: 'Скидка (%)', type: 'Number' },
            { id: 'createdAt', label: 'Создан', type: 'String' },
        ],
    },
};
