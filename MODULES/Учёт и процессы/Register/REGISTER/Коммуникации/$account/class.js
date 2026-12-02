export default {    label: 'Коммуникации',
    icon: 'carbon:email',
    METADATA: {
        FIELDS: [
            {
                id: 'counterparty',
                label: 'Контрагент',
                type: 'link',
                target: '/MODULES/Учёт и процессы/Register/CATALOGS/Субъекты',
                analytic: true,
                required: true,
            },
        ],
    },
}
