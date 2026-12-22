export default {
    METADATA: {
        FIELDS: [
            {
                id: 'person',
                label: 'Сотрудник',
                type: 'link',
                target: '/PLUGINS/Accounting/CATALOGS/Субъекты/Физ. лица',
                analytic: true,
                required: true,
            },
        ],
    },
}
