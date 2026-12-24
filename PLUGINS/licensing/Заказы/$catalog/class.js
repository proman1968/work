export default {
    hubEntity: 'orders',
    label: 'Заказы',
    icon: 'carbon:shopping-cart',
    description: 'Заказы на ПАК, лицензии, франшизу и пополнения work-wallet (ЮKassa и счета юрлиц)',
    objects: true,
    byOwner: true,
    METADATA: {
        FIELDS: [
            { id: 'orderId', label: 'Номер заказа', type: 'String', required: true },
            { id: 'accountId', label: 'ID клиента', type: 'String' },
            { id: 'kind', label: 'Тип заказа', type: 'String' },
            { id: 'amount', label: 'Сумма (₽)', type: 'Number' },
            { id: 'paymentMethod', label: 'Способ оплаты', type: 'String' },
            { id: 'paymentId', label: 'ID платежа ЮKassa', type: 'String' },
            { id: 'invoiceNumber', label: 'Номер счёта', type: 'String' },
            { id: 'status', label: 'Статус', type: 'String' },
            { id: 'createdAt', label: 'Создан', type: 'String' },
        ],
    },
};
