export default {
    label: 'Выпуск готовой продукции',
    icon: 'carbon:product',
    METADATA: {
        FIELDS: [
            { id: 'storage', label: 'Склад готовой продукции', type: 'link', target: '/PLUGINS/Accounting/CATALOGS/Склады', required: true },
            { id: 'item', label: 'Продукция', type: 'link', target: '/PLUGINS/Accounting/CATALOGS/Номенклатура', required: true },
            { id: 'qty', label: 'Количество', type: 'number', required: true },
            { id: 'sum', label: 'Плановая / фактическая себестоимость', type: 'money', required: true },
        ],
        POSTINGS: [
            {
                id: 'output',
                amount: 'sum',
                qty: 'qty',
                item: 'item',
                debit: { account: '/PLUGINS/Accounting/REGISTER/43', analytics: { item: 'item', storage: 'storage' } },
                credit: { account: '/PLUGINS/Accounting/REGISTER/20' },
            },
        ],
    },
}
