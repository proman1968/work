export default {
    label: 'Расходный кассовый ордер',
    icon: 'carbon:money',
    METADATA: {
        FIELDS: [
            { id: 'employee', label: 'Выдать сотруднику (под отчёт)', type: 'link', target: '/PLUGINS/Accounting/CATALOGS/Сотрудники', required: true },
        ],
        POSTINGS: [
            {
                id: 'main',
                amount: 'sum',
                debit: { account: '/PLUGINS/Accounting/REGISTER/71', analytics: { employee: 'employee' } },
                credit: { account: '/PLUGINS/Accounting/REGISTER/50' },
            },
        ],
    },
}
