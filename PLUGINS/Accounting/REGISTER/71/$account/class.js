export default {
    label: '71 Расчёты с подотчётными лицами',
    icon: 'carbon:wallet',
    METADATA: {
        FIELDS: [
            { id: 'employee', label: 'Сотрудник', type: 'link', target: '/PLUGINS/Accounting/CATALOGS/Сотрудники', analytic: true },
        ],
    },
}
