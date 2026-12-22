export default {
    label: '43 Готовая продукция',
    icon: 'carbon:product',
    METADATA: {
        FIELDS: [
            { id: 'item', label: 'Продукция', type: 'link', target: '/PLUGINS/Accounting/CATALOGS/Номенклатура', analytic: true },
            { id: 'storage', label: 'Склад', type: 'link', target: '/PLUGINS/Accounting/CATALOGS/Склады', analytic: true },
        ],
    },
}
