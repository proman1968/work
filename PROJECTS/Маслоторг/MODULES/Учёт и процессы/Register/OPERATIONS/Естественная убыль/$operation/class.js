export default {
    label: 'Естественная убыль',
    icon: 'carbon:warning',
    METADATA: {
        FIELDS: [
            { id: 'storage', label: 'Склад', type: 'link', target: '/MODULES/Учёт и процессы/Register/CATALOGS/Склады', required: true },
            { id: 'item', label: 'Номенклатура', type: 'link', target: '/MODULES/Учёт и процессы/Register/CATALOGS/Номенклатура', required: true },
            { id: 'batch', label: 'Партия', type: 'link', target: '/MODULES/Учёт и процессы/Register/CATALOGS/Партии' },
            { id: 'base', label: 'База расчёта, в базовых единицах', type: 'number', required: true },
            { id: 'cost', label: 'Учётная цена за базовую единицу (пусто — по средней)', type: 'money' },
        ],
        POSTINGS: [
            {
                id: 'loss',
                amount: "round(base * norm('Норма естественной убыли', item) * if(cost, cost, unit_cost('/MODULES/Учёт и процессы/Register/REGISTER/41', item, storage, batch)), 2)",
                qty: "round(base * norm('Норма естественной убыли', item), 3)",
                debit: { account: '/MODULES/Учёт и процессы/Register/REGISTER/94', analytics: { item: 'item', storage: 'storage' } },
                credit: { account: '/MODULES/Учёт и процессы/Register/REGISTER/41', analytics: { item: 'item', storage: 'storage', batch: 'batch' } },
            },
        ],
    },
}
