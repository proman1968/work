export default {
    label: 'Принятие к учёту ОС',
    icon: 'carbon:building-insights-1',
    METADATA: {
        FIELDS: [
            { id: 'asset', label: 'Объект ОС', type: 'link', target: '/PLUGINS/Accounting/CATALOGS/Номенклатура', required: true },
            { id: 'sum', label: 'Первоначальная стоимость', type: 'money', required: true },
        ],
        POSTINGS: [
            {
                id: 'commission',
                amount: 'sum',
                qty: '1',
                item: 'asset',
                debit: { account: '/PLUGINS/Accounting/REGISTER/01', analytics: { asset: 'asset' } },
                credit: { account: '/PLUGINS/Accounting/REGISTER/08', analytics: { asset: 'asset' } },
            },
        ],
    },
}
