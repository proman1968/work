export default {
    label: 'Приходный кассовый ордер',
    icon: 'carbon:money',
    METADATA: {
        FIELDS: [
            { id: 'counterparty', label: 'Принято от', type: 'link', target: '/PLUGINS/Accounting/CATALOGS/Субъекты', required: true },
            { id: 'contract', label: 'Договор', type: 'link', target: '/PLUGINS/Accounting/CATALOGS/Договоры' },
        ],
        POSTINGS: [
            {
                id: 'main',
                amount: 'sum',
                debit: { account: '/PLUGINS/Accounting/REGISTER/50' },
                credit: { account: '/PLUGINS/Accounting/REGISTER/62', analytics: { counterparty: 'counterparty', contract: 'contract' } },
            },
        ],
    },
}
