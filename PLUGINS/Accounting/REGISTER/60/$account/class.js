export default {
    label: '60 Расчёты с поставщиками',
    icon: 'carbon:wallet',
    METADATA: {
        FIELDS: [
            {
                id: 'counterparty',
                label: 'Контрагент',
                type: 'link',
                target: '/PLUGINS/Accounting/CATALOGS/Субъекты',
                analytic: true,
                required: true,
            },
            {
                id: 'contract',
                label: 'Договор',
                type: 'link',
                target: '/PLUGINS/Accounting/CATALOGS/Договоры',
                analytic: true,
                optional: true,
            },
        ],
    },
}
