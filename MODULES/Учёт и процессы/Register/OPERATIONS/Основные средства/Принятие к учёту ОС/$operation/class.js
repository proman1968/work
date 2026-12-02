export default {
    label: 'Принятие к учёту ОС',
    icon: 'carbon:building-insights-1',
    METADATA: {
        FIELDS: [
            { id: 'asset', label: 'Объект ОС', type: 'link', target: '/MODULES/Учёт и процессы/Register/CATALOGS/Номенклатура', required: true },
            { id: 'sum', label: 'Первоначальная стоимость', type: 'money', required: true },
        ],
        POSTINGS: [
            {
                id: 'commission',
                amount: 'sum',
                qty: '1',
                item: 'asset',
                debit: { account: '/MODULES/Учёт и процессы/Register/REGISTER/01', analytics: { asset: 'asset' } },
                credit: { account: '/MODULES/Учёт и процессы/Register/REGISTER/08', analytics: { asset: 'asset' } },
            },
        ],
    },
}
