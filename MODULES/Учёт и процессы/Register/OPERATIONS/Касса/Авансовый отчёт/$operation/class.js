export default {
    label: 'Авансовый отчёт',
    icon: 'carbon:receipt',
    METADATA: {
        FIELDS: [
            { id: 'employee', label: 'Подотчётное лицо', type: 'link', target: '/MODULES/Учёт и процессы/Register/CATALOGS/Сотрудники', required: true },
        ],
        POSTINGS: [
            {
                id: 'main',
                amount: 'sum',
                debit: { account: '/MODULES/Учёт и процессы/Register/REGISTER/26' },
                credit: { account: '/MODULES/Учёт и процессы/Register/REGISTER/71', analytics: { employee: 'employee' } },
            },
        ],
    },
}
