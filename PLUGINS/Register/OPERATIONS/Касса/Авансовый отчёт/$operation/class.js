export default {
    label: 'Авансовый отчёт',
    icon: 'carbon:receipt',
    METADATA: {
        FIELDS: [
            { id: 'employee', label: 'Подотчётное лицо', type: 'link', target: '/PLUGINS/Register/CATALOGS/Сотрудники', required: true },
        ],
        POSTINGS: [
            {
                id: 'main',
                amount: 'sum',
                debit: { account: '/PLUGINS/Register/REGISTER/26' },
                credit: { account: '/PLUGINS/Register/REGISTER/71', analytics: { employee: 'employee' } },
            },
        ],
    },
}
