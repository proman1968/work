export default {
    label: 'Поставщики',
    icon: 'carbon:delivery-truck',
    SOURCE: { registry: '/PLUGINS/Register/CATALOGS/Субъекты', account: '/PLUGINS/Register/REGISTER/60', slot: 'counterparty' },
    OVERLAY: [
        { id: 'payment_days', label: 'Отсрочка платежа, дней', type: 'integer' },
        { id: 'comment', label: 'Комментарий', type: 'text' },
    ],
}
