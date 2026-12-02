export default {    label: 'Выплата зарплаты',
    icon: 'carbon:money',
    METADATA: {
        FIELDS: [{ id: 'employee', label: 'Сотрудник', type: 'link', target: '/MODULES/Учёт и процессы/Register/CATALOGS/Сотрудники', required: true }],
        POSTINGS: [{ id: 'main', debit: { account: '/MODULES/Учёт и процессы/Register/REGISTER/70', analytics: { employee: 'employee' } } }],
    },
}
