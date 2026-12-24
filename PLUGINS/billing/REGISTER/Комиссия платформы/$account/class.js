export default {
    hubEntity: 'billing_commission',
    label: 'Комиссия платформы',
    icon: 'carbon:percentage',
    objects: true,
    byOwner: true,
    METADATA: {
        FIELDS: [
            { id: 'amount', label: 'Комиссия платформы (₽)', type: 'Number' },
            { id: 'partnerAmount', label: 'Доля партнёра-франчайзи (₽)', type: 'Number' },
        ],
    },
};
