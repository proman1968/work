export default {    label: 'Увольнение',
    icon: 'carbon:user-admin',
    METADATA: {
        POSTINGS: [
            {
                id: 'main',
                qty: '1',
                debit: { account: '/PLUGINS/Register/REGISTER/Кадровый резерв' },
                credit: { account: '/PLUGINS/Register/REGISTER/Кадры/Работают', analytics: { person: 'person' } },
            },
        ],
    },
}
