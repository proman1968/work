export default {    label: '70 Расчёты с персоналом',
    icon: 'carbon:wallet',
    METADATA: {
        FIELDS: [
            {
                id: 'employee',
                label: 'Сотрудник',
                type: 'link',
                target: '/MODULES/Учёт и процессы/Register/CATALOGS/Сотрудники',
                analytic: true,
                required: true,
            },
        ],
    },
}
