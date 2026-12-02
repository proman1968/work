export default {    label: 'Установка норматива',
    icon: 'carbon:calculator',
    AUTO_REGISTER: true,
    METADATA: {
        FIELDS: [
            { id: 'kind', label: 'Вид норматива', type: 'link', target: '/MODULES/Учёт и процессы/Register/CATALOGS/Виды нормативов', required: true },
            { id: 'object', label: 'Объект', type: 'link', target: '/MODULES/Учёт и процессы/Register/CATALOGS' },
            { id: 'value', label: 'Значение', type: 'number', required: true },
        ],
        POSTINGS: [
            {
                id: 'norm',
                qty: 'value - norm(kind, object, 0)',
                debit: { account: '/MODULES/Учёт и процессы/Register/REGISTER/Нормативы', analytics: { kind: 'kind', object: 'object' } },
                credit: { account: '/MODULES/Учёт и процессы/Register/REGISTER/Технический' },
            },
        ],
    },
}
