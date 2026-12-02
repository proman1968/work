export default {
    label: 'Поставщики',
    icon: 'carbon:delivery-truck',
    SOURCE: { registry: '/MODULES/Учёт и процессы/Register/CATALOGS/Субъекты', account: '/MODULES/Учёт и процессы/Register/REGISTER/60', slot: 'counterparty' },
    OVERLAY: [
        { id: 'payment_days', label: 'Отсрочка платежа, дней', type: 'integer' },
        { id: 'comment', label: 'Комментарий', type: 'text' },
    ],
}
