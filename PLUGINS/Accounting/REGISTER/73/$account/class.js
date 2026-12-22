export default {
    label: '73 Расчёты с персоналом по прочим операциям',
    icon: 'carbon:wallet',
    METADATA: {
        FIELDS: [
            { id: 'employee', label: 'Сотрудник', type: 'link', target: '/PLUGINS/Accounting/CATALOGS/Сотрудники', analytic: true },
        ],
    },
}
