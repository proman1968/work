export default {
    label: 'Поступление ОС',
    icon: 'carbon:building-insights-1',
    METADATA: {
        FIELDS: [
            { id: 'supplier', label: 'Поставщик', type: 'link', target: '/PLUGINS/Accounting/CATALOGS/Поставщики', required: true },
            { id: 'contract', label: 'Договор', type: 'link', target: '/PLUGINS/Accounting/CATALOGS/Договоры' },
            { id: 'asset', label: 'Объект ОС', type: 'link', target: '/PLUGINS/Accounting/CATALOGS/Номенклатура', required: true },
            { id: 'sum', label: 'Стоимость без НДС', type: 'money', required: true },
            { id: 'vat_sum', label: 'НДС', type: 'money' },
        ],
        POSTINGS: [
            {
                id: 'capex',
                amount: 'sum',
                qty: '1',
                item: 'asset',
                debit: { account: '/PLUGINS/Accounting/REGISTER/08', analytics: { asset: 'asset' } },
                credit: { account: '/PLUGINS/Accounting/REGISTER/60', analytics: { counterparty: 'supplier', contract: 'contract' } },
            },
            {
                id: 'vat',
                when: 'vat_sum > 0',
                amount: 'vat_sum',
                debit: { account: '/PLUGINS/Accounting/REGISTER/19' },
                credit: { account: '/PLUGINS/Accounting/REGISTER/60', analytics: { counterparty: 'supplier', contract: 'contract' } },
            },
        ],
    },
}
