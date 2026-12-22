export default {
    label: 'Клиенты',
    icon: 'carbon:customer',
    SOURCE: { registry: '/PLUGINS/Accounting/CATALOGS/Субъекты', account: '/PLUGINS/Accounting/REGISTER/62', slot: 'counterparty' },
    OVERLAY: [
        { id: 'manager', label: 'Менеджер', type: 'link', target: '/PLUGINS/Accounting/CATALOGS/Сотрудники' },
        { id: 'credit_limit', label: 'Кредитный лимит', type: 'money' },
        { id: 'payment_days', label: 'Отсрочка платежа, дней', type: 'integer' },
        { id: 'discount', label: 'Скидка, %', type: 'number' },
    ],
}
