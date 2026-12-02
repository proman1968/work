export default {
    label: 'Склады и резервуары',
    ancestor: '/MODULES/Учёт и процессы/Register/CATALOGS/Склады',
    icon: 'carbon:store',
    METADATA: {
        FIELDS: [
            {
                id: 'kind',
                label: 'Вид',
                type: 'enum',
                values: ['Склад', 'Резервуар', 'Цистерна', 'Площадка'],
                required: true,
            },
            { id: 'capacity', label: 'Ёмкость, л', type: 'number' },
            { id: 'item', label: 'Продукт', type: 'link', target: '/MODULES/Учёт и процессы/Register/CATALOGS/Номенклатура' },
        ],
    },
}
