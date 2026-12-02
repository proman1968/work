export default {
    label: 'Поставщику',
    icon: 'carbon:money',
    METADATA: {
        FIELDS: [
            { id: 'counterparty', label: 'Поставщик', type: 'link', target: '/MODULES/Учёт и процессы/Register/CATALOGS/Поставщики', required: true },
            { id: 'contract', label: 'Договор', type: 'link', target: '/MODULES/Учёт и процессы/Register/CATALOGS/Договоры' },
        ],
        POSTINGS: [{ id: 'main', debit: { account: '/MODULES/Учёт и процессы/Register/REGISTER/60', analytics: { counterparty: 'counterparty', contract: 'contract' } } }],
    },
}
