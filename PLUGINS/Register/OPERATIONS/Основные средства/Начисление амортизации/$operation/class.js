export default {
    label: 'Начисление амортизации ОС',
    icon: 'carbon:chart-line-data',
    METADATA: {
        FIELDS: [
            { id: 'asset', label: 'Объект ОС', type: 'link', target: '/PLUGINS/Register/CATALOGS/Номенклатура', required: true },
            { id: 'sum', label: 'Сумма амортизации за месяц', type: 'money', required: true },
        ],
        POSTINGS: [
            {
                id: 'depr',
                amount: 'sum',
                debit: { account: '/PLUGINS/Register/REGISTER/26' },
                credit: { account: '/PLUGINS/Register/REGISTER/02', analytics: { asset: 'asset' } },
            },
        ],
    },
}
