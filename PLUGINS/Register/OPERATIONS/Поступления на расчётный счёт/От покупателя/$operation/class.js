export default {
    label: 'От покупателя',
    icon: 'carbon:money',
    METADATA: {
        FIELDS: [
            { id: 'counterparty', label: 'Покупатель', type: 'link', target: '/PLUGINS/Register/CATALOGS/Клиенты', required: true },
            { id: 'contract', label: 'Договор', type: 'link', target: '/PLUGINS/Register/CATALOGS/Договоры' },
        ],
        POSTINGS: [{ id: 'main', credit: { account: '/PLUGINS/Register/REGISTER/62', analytics: { counterparty: 'counterparty', contract: 'contract' } } }],
    },
}
