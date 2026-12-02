export default {
    label: 'Приём на работу',
    icon: 'carbon:user-follow',
    METADATA: {
        FIELDS: [
            { id: 'position', label: 'Должность', type: 'link', target: '/MODULES/Учёт и процессы/Register/CATALOGS/Должности' },
            { id: 'salary', label: 'Оклад', type: 'money' },
        ],
        POSTINGS: [
            {
                id: 'main',
                qty: '1',
                debit: { account: '/MODULES/Учёт и процессы/Register/REGISTER/Кадры/Работают', analytics: { person: 'person' } },
                credit: { account: '/MODULES/Учёт и процессы/Register/REGISTER/Кадровый резерв' },
            },
        ],
    },
}
