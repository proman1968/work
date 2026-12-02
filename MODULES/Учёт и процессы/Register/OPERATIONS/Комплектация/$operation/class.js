export default {
    label: 'Комплектация / Фасовка',
    icon: 'carbon:tool-box',
    METADATA: {
        FIELDS: [
            { id: 'item', label: 'Продукт / Комплект', type: 'link', target: '/MODULES/Учёт и процессы/Register/CATALOGS/Номенклатура', required: true },
            { id: 'batch', label: 'Партия', type: 'link', target: '/MODULES/Учёт и процессы/Register/CATALOGS/Партии' },
            { id: 'from_storage', label: 'Со склада', type: 'link', target: '/MODULES/Учёт и процессы/Register/CATALOGS/Склады', required: true },
            { id: 'to_storage', label: 'На склад', type: 'link', target: '/MODULES/Учёт и процессы/Register/CATALOGS/Склады', required: true },
            { id: 'price', label: 'Учётная цена за базовую единицу (пусто — по средней)', type: 'money' },
            {
                id: 'lines',
                label: 'Состав / Тара',
                table: true,
                required: true,
                FIELDS: [
                    { id: 'unit', label: 'Единица выпуска', type: 'string', required: true },
                    { id: 'qty', label: 'Количество', type: 'number', required: true },
                    { id: 'container', label: 'Комплектующее / Тара', type: 'link', target: '/MODULES/Учёт и процессы/Register/CATALOGS/Номенклатура', required: true },
                    { id: 'container_cost', label: 'Цена комплектующего (пусто — по средней)', type: 'money' },
                ],
            },
        ],
        POSTINGS: [
            {
                id: 'product',
                each: 'lines',
                amount: "round(row.qty * coef(item, row.unit) * if(price, price, unit_cost('/MODULES/Учёт и процессы/Register/REGISTER/41', item, from_storage, batch)), 2)",
                qty: 'row.qty',
                unit: 'row.unit',
                item: 'item',
                debit: { account: '/MODULES/Учёт и процессы/Register/REGISTER/41', analytics: { item: 'item', storage: 'to_storage', batch: 'batch' } },
                credit: { account: '/MODULES/Учёт и процессы/Register/REGISTER/41', analytics: { item: 'item', storage: 'from_storage', batch: 'batch' } },
            },
            {
                id: 'tare_in',
                each: 'lines',
                amount: "row.qty * if(row.container_cost, row.container_cost, unit_cost('/MODULES/Учёт и процессы/Register/REGISTER/41', row.container, to_storage))",
                qty: 'row.qty',
                debit: { account: '/MODULES/Учёт и процессы/Register/REGISTER/20' },
                credit: { account: '/MODULES/Учёт и процессы/Register/REGISTER/41', analytics: { item: 'row.container', storage: 'to_storage', batch: "''" } },
            },
            {
                id: 'tare_out',
                each: 'lines',
                amount: "row.qty * if(row.container_cost, row.container_cost, unit_cost('/MODULES/Учёт и процессы/Register/REGISTER/41', row.container, to_storage))",
                debit: { account: '/MODULES/Учёт и процессы/Register/REGISTER/41', analytics: { item: 'item', storage: 'to_storage', batch: 'batch' } },
                credit: { account: '/MODULES/Учёт и процессы/Register/REGISTER/20' },
            },
        ],
    },
}
