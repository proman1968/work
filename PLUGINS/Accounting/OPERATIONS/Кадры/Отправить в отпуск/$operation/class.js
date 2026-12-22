export default {    label: 'Отправить в отпуск',
    icon: 'carbon:user',
    METADATA: {
        FIELDS: [{ id: 'until', label: 'Отпуск до', type: 'date' }],
        POSTINGS: [
            {
                id: 'main',
                qty: '1',
                debit: { account: '/PLUGINS/Accounting/REGISTER/Кадры/В отпуске', analytics: { person: 'person' } },
                credit: { account: '/PLUGINS/Accounting/REGISTER/Кадры/Работают', analytics: { person: 'person' } },
            },
        ],
    },
}
