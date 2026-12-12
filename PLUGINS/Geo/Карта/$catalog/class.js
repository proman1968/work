export default {
    label: 'Карта',
    icon: 'carbon:map',
    abstract: true,
    METADATA: {
        FIELDS: [
            { id: 'coords', label: 'Координаты', type: '/PLUGINS/Geo/Координаты' },
            { id: 'shape', label: 'Шейп / Контур', type: '/PLUGINS/Geo/Шейп' },
        ],
    },
}
