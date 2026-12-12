export default {
    label: 'Приходный кассовый ордер',
    icon: 'carbon:money',
    METADATA: {
        FIELDS: [
            { id: 'counterparty', label: 'Принято от', type: 'link', target: '/PLUGINS/Register/CATALOGS/Субъекты', required: true },
            { id: 'contract', label: 'Договор', type: 'link', target: '/PLUGINS/Register/CATALOGS/Договоры' },
        ],
        POSTINGS: [
            {
                id: 'main',
                amount: 'sum',
                debit: { account: '/PLUGINS/Register/REGISTER/50' },
                credit: { account: '/PLUGINS/Register/REGISTER/62', analytics: { counterparty: 'counterparty', contract: 'contract' } },
            },
        ],
    },
}
