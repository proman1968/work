export default {    label: 'Увольнение',
    icon: 'carbon:user-admin',
    METADATA: {
        POSTINGS: [
            {
                id: 'main',
                qty: '1',
                debit: { account: '/PLUGINS/Accounting/REGISTER/Кадровый резерв' },
                credit: { account: '/PLUGINS/Accounting/REGISTER/Кадры/Работают', analytics: { person: 'person' } },
            },
        ],
    },
}
