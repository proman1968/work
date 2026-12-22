export default {
    label: '10.05 Запасные части и ГСМ',
    icon: 'carbon:gas-station',
    METADATA: {
        FIELDS: [
            { id: 'item', label: 'Материал / запчасть', type: 'link', target: '/PLUGINS/Accounting/CATALOGS/Номенклатура', analytic: true },
        ],
    },
}
