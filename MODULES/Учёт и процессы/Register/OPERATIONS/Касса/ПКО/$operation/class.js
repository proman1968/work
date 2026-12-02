export default {
    label: 'Приходный кассовый ордер',
    icon: 'carbon:money',
    METADATA: {
        FIELDS: [
            { id: 'counterparty', label: 'Принято от', type: 'link', target: '/MODULES/Учёт и процессы/Register/CATALOGS/Субъекты', required: true },
            { id: 'contract', label: 'Договор', type: 'link', target: '/MODULES/Учёт и процессы/Register/CATALOGS/Договоры' },
        ],
        POSTINGS: [
            {
                id: 'main',
                amount: 'sum',
                debit: { account: '/MODULES/Учёт и процессы/Register/REGISTER/50' },
                credit: { account: '/MODULES/Учёт и процессы/Register/REGISTER/62', analytics: { counterparty: 'counterparty', contract: 'contract' } },
            },
        ],
    },
}
