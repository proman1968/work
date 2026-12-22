export default {
    label: 'Инвентаризация',
    icon: 'carbon:task',
    METADATA: {
        FIELDS: [
            { id: 'storage', label: 'Склад', type: 'link', target: '/PLUGINS/Accounting/CATALOGS/Склады', required: true },
            {
                id: 'lines',
                label: 'Расхождения',
                table: true,
                required: true,
                FIELDS: [
                    { id: 'item', label: 'Номенклатура', type: 'link', target: '/PLUGINS/Accounting/CATALOGS/Номенклатура', required: true },
                    { id: 'unit', label: 'Единица', type: 'string', required: true },
                    { id: 'delta', label: 'Излишек (+) / недостача (−)', type: 'number', required: true },
                    { id: 'cost', label: 'Учётная цена за единицу (пусто — по средней)', type: 'money' },
                    { id: 'batch', label: 'Партия', type: 'link', target: '/PLUGINS/Accounting/CATALOGS/Партии' },
                ],
            },
        ],
        POSTINGS: [
            {
                id: 'surplus',
                each: 'lines',
                when: 'row.delta > 0',
                amount: "row.delta * if(row.cost, row.cost, coef(row.item, row.unit) * unit_cost('/PLUGINS/Accounting/REGISTER/41', row.item, storage, row.batch, 0))",
                qty: 'row.delta',
                unit: 'row.unit',
                item: 'row.item',
                debit: { account: '/PLUGINS/Accounting/REGISTER/41', analytics: { item: 'row.item', storage: 'storage', batch: 'row.batch' } },
                credit: { account: '/PLUGINS/Accounting/REGISTER/91', analytics: { item: 'row.item' } },
            },
            {
                id: 'shortage',
                each: 'lines',
                when: 'row.delta < 0',
                amount: "abs(row.delta) * if(row.cost, row.cost, coef(row.item, row.unit) * unit_cost('/PLUGINS/Accounting/REGISTER/41', row.item, storage, row.batch))",
                qty: 'abs(row.delta)',
                unit: 'row.unit',
                item: 'row.item',
                debit: { account: '/PLUGINS/Accounting/REGISTER/94', analytics: { item: 'row.item', storage: 'storage' } },
                credit: { account: '/PLUGINS/Accounting/REGISTER/41', analytics: { item: 'row.item', storage: 'storage', batch: 'row.batch' } },
            },
        ],
    },
}
