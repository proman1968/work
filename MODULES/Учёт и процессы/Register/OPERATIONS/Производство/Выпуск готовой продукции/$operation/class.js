export default {
    label: 'Выпуск готовой продукции',
    icon: 'carbon:product',
    METADATA: {
        FIELDS: [
            { id: 'storage', label: 'Склад готовой продукции', type: 'link', target: '/MODULES/Учёт и процессы/Register/CATALOGS/Склады', required: true },
            { id: 'item', label: 'Продукция', type: 'link', target: '/MODULES/Учёт и процессы/Register/CATALOGS/Номенклатура', required: true },
            { id: 'qty', label: 'Количество', type: 'number', required: true },
            { id: 'sum', label: 'Плановая / фактическая себестоимость', type: 'money', required: true },
        ],
        POSTINGS: [
            {
                id: 'output',
                amount: 'sum',
                qty: 'qty',
                item: 'item',
                debit: { account: '/MODULES/Учёт и процессы/Register/REGISTER/43', analytics: { item: 'item', storage: 'storage' } },
                credit: { account: '/MODULES/Учёт и процессы/Register/REGISTER/20' },
            },
        ],
    },
}
