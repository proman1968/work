export default {
    METADATA: {
        FIELDS: [
            { id: 'phone', label: 'Телефон', type: 'string' },
            { id: 'email', label: 'E-mail', type: 'string' },
            { id: 'legal_address', label: 'Юр. адрес / адрес регистрации', type: '/PLUGINS/Accounting/STRUCTS/Адрес' },
            { id: 'actual_address', label: 'Фактический адрес', type: '/PLUGINS/Accounting/STRUCTS/Адрес' },
            { id: 'comment', label: 'Комментарий', type: 'text' },
        ],
    },
}
