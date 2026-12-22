export default {
    label: 'Приём на работу',
    icon: 'carbon:user-follow',
    METADATA: {
        FIELDS: [
            { id: 'position', label: 'Должность', type: 'link', target: '/PLUGINS/Accounting/CATALOGS/Должности' },
            { id: 'salary', label: 'Оклад', type: 'money' },
        ],
        POSTINGS: [
            {
                id: 'main',
                qty: '1',
                debit: { account: '/PLUGINS/Accounting/REGISTER/Кадры/Работают', analytics: { person: 'person' } },
                credit: { account: '/PLUGINS/Accounting/REGISTER/Кадровый резерв' },
            },
        ],
    },
}
