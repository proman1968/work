export default {
    METADATA: {
        FIELDS: [
            {
                id: 'item',
                label: 'Номенклатура',
                type: 'link',
                target: '/MODULES/Учёт и процессы/Register/CATALOGS/Номенклатура',
                analytic: true,
            },
            {
                id: 'storage',
                label: 'Склад',
                type: 'link',
                target: '/MODULES/Учёт и процессы/Register/CATALOGS/Склады',
                analytic: true,
                optional: true,
            },
        ],
    },
}
