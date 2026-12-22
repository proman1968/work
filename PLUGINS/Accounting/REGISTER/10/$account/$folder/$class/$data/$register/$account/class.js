export default {
    METADATA: {
        FIELDS: [
            {
                id: 'item',
                label: 'Номенклатура',
                type: 'link',
                target: '/PLUGINS/Accounting/CATALOGS/Номенклатура',
                analytic: true,
            },
            {
                id: 'storage',
                label: 'Склад',
                type: 'link',
                target: '/PLUGINS/Accounting/CATALOGS/Склады',
                analytic: true,
                optional: true,
            },
        ],
    },
}
