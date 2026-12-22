export default {
    METADATA: {
        FIELDS: [
            { id: 'sum', label: 'Сумма', type: 'money', required: true },
            { id: 'purpose', label: 'Назначение' },
            { id: 'doc_number', label: 'Номер документа' },
        ],
        POSTINGS: [{ id: 'main', amount: 'sum', debit: { account: '/PLUGINS/Accounting/REGISTER/51' } }],
    },
}
