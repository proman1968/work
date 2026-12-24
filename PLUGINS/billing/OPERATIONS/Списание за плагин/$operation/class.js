export default {
    hubEntity: 'billing_charge_ops',
    label: 'Списание за плагин',
    icon: 'carbon:receipt',
    objects: true,
    byOwner: true,
    METADATA: {
        FIELDS: [
            { id: 'accountId', label: 'Плательщик', type: 'String', required: true },
            { id: 'moduleId', label: 'Плагин', type: 'String' },
            { id: 'amount', label: 'Сумма (₽)', type: 'Number', required: true },
            { id: 'authorAmount', label: 'Роялти автору 70% (₽)', type: 'Number' },
            { id: 'commissionAmount', label: 'Комиссия платформы 30% (₽)', type: 'Number' },
            { id: 'holdUntil', label: 'Холд до', type: 'Date' },
        ],
    },
};
