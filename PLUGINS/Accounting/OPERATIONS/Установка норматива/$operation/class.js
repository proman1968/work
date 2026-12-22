export default {    label: 'Установка норматива',
    icon: 'carbon:calculator',
    AUTO_REGISTER: true,
    METADATA: {
        FIELDS: [
            { id: 'kind', label: 'Вид норматива', type: 'link', target: '/PLUGINS/Accounting/CATALOGS/Виды нормативов', required: true },
            { id: 'object', label: 'Объект', type: 'link', target: '/PLUGINS/Accounting/CATALOGS' },
            { id: 'value', label: 'Значение', type: 'number', required: true },
        ],
        POSTINGS: [
            {
                id: 'norm',
                qty: 'value - norm(kind, object, 0)',
                debit: { account: '/PLUGINS/Accounting/REGISTER/Нормативы', analytics: { kind: 'kind', object: 'object' } },
                credit: { account: '/PLUGINS/Accounting/REGISTER/Технический' },
            },
        ],
    },
}
