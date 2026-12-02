export default {
    label: 'Расходный кассовый ордер',
    icon: 'carbon:money',
    METADATA: {
        FIELDS: [
            { id: 'employee', label: 'Выдать сотруднику (под отчёт)', type: 'link', target: '/MODULES/Учёт и процессы/Register/CATALOGS/Сотрудники', required: true },
        ],
        POSTINGS: [
            {
                id: 'main',
                amount: 'sum',
                debit: { account: '/MODULES/Учёт и процессы/Register/REGISTER/71', analytics: { employee: 'employee' } },
                credit: { account: '/MODULES/Учёт и процессы/Register/REGISTER/50' },
            },
        ],
    },
}
