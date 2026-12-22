export default {
    label: 'Возврат от поставщика',
    icon: 'carbon:money',
    METADATA: {
        FIELDS: [
            { id: 'counterparty', label: 'Поставщик', type: 'link', target: '/PLUGINS/Accounting/CATALOGS/Поставщики', required: true },
            { id: 'contract', label: 'Договор', type: 'link', target: '/PLUGINS/Accounting/CATALOGS/Договоры' },
        ],
        POSTINGS: [{ id: 'main', credit: { account: '/PLUGINS/Accounting/REGISTER/60', analytics: { counterparty: 'counterparty', contract: 'contract' } } }],
    },
}
