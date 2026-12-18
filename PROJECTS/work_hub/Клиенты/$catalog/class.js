export default {
    hubEntity: 'clients',
    label: 'Клиенты',
    icon: 'carbon:enterprise',
    description: 'Зарегистрированные владельцы и организации личного кабинета WORK',
    objects: true,
    METADATA: {
        FIELDS: [
            { id: 'accountId', label: 'ID аккаунта', type: 'String', required: true },
            { id: 'email', label: 'Email', type: 'String' },
            { id: 'phone', label: 'Телефон', type: 'String' },
            { id: 'organization', label: 'Организация', type: 'String' },
            { id: 'inn', label: 'ИНН', type: 'String' },
            { id: 'contactName', label: 'Контактное лицо', type: 'String' },
            { id: 'ofertaAccepted', label: 'Оферта принята', type: 'Boolean' },
            { id: 'createdAt', label: 'Дата регистрации', type: 'String' },
        ],
    },
};
