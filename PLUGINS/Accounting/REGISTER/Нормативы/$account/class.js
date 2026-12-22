export default {    label: 'Нормативы',
    icon: 'carbon:calculator',
    NORMS: true,
    METADATA: {
        FIELDS: [
            {
                id: 'kind',
                label: 'Вид норматива',
                type: 'link',
                target: '/PLUGINS/Accounting/CATALOGS/Виды нормативов',
                analytic: true,
                required: true,
            },
            { id: 'object', label: 'Объект', type: 'link', target: '/PLUGINS/Accounting/CATALOGS', analytic: true },
        ],
    },
}
