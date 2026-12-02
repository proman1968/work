export default {
    METADATA: {
        FIELDS: [
            { id: 'sum', label: 'Сумма', type: 'money', required: true },
            { id: 'purpose', label: 'Назначение' },
            { id: 'doc_number', label: 'Номер документа' },
        ],
        POSTINGS: [{ id: 'main', amount: 'sum', credit: { account: '/MODULES/Учёт и процессы/Register/REGISTER/51' } }],
    },
}
