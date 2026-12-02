export default {
    label: '62 Расчёты с покупателями',
    icon: 'carbon:wallet',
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
            {
                id: 'contract',
                label: 'Договор',
                type: 'link',
                target: '/MODULES/Учёт и процессы/Register/CATALOGS/Договоры',
                analytic: true,
                optional: true,
            },
        ],
    },
}
