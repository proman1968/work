export default {
    label: 'Поставщики',
    icon: 'carbon:delivery-truck',
    SOURCE: { registry: '/PLUGINS/Accounting/CATALOGS/Субъекты', account: '/PLUGINS/Accounting/REGISTER/60', slot: 'counterparty' },
    OVERLAY: [
        { id: 'payment_days', label: 'Отсрочка платежа, дней', type: 'integer' },
        { id: 'comment', label: 'Комментарий', type: 'text' },
    ],
}
