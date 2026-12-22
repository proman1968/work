export default {    label: 'Выплата зарплаты',
    icon: 'carbon:money',
    METADATA: {
        FIELDS: [{ id: 'employee', label: 'Сотрудник', type: 'link', target: '/PLUGINS/Accounting/CATALOGS/Сотрудники', required: true }],
        POSTINGS: [{ id: 'main', debit: { account: '/PLUGINS/Accounting/REGISTER/70', analytics: { employee: 'employee' } } }],
    },
}
