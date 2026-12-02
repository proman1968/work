export default {
    label: 'От покупателя',
    icon: 'carbon:money',
    METADATA: {
        FIELDS: [
            { id: 'counterparty', label: 'Покупатель', type: 'link', target: '/MODULES/Учёт и процессы/Register/CATALOGS/Клиенты', required: true },
            { id: 'contract', label: 'Договор', type: 'link', target: '/MODULES/Учёт и процессы/Register/CATALOGS/Договоры' },
        ],
        POSTINGS: [{ id: 'main', credit: { account: '/MODULES/Учёт и процессы/Register/REGISTER/62', analytics: { counterparty: 'counterparty', contract: 'contract' } } }],
    },
}
