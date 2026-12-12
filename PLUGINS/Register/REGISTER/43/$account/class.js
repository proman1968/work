export default {
    label: '43 Готовая продукция',
    icon: 'carbon:product',
    METADATA: {
        FIELDS: [
            { id: 'item', label: 'Продукция', type: 'link', target: '/PLUGINS/Register/CATALOGS/Номенклатура', analytic: true },
            { id: 'storage', label: 'Склад', type: 'link', target: '/PLUGINS/Register/CATALOGS/Склады', analytic: true },
        ],
    },
}
