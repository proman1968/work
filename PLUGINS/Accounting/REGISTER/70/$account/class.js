export default {    label: '70 Расчёты с персоналом',
    icon: 'carbon:wallet',
    METADATA: {
        FIELDS: [
            {
                id: 'employee',
                label: 'Сотрудник',
                type: 'link',
                target: '/PLUGINS/Accounting/CATALOGS/Сотрудники',
                analytic: true,
                required: true,
            },
        ],
    },
}
