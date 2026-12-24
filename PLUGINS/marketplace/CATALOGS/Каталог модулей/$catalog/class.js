export default {
    hubEntity: 'marketplace_modules',
    label: 'Каталог модулей',
    icon: 'carbon:catalog',
    objects: true,
    byOwner: true,
    METADATA: {
        FIELDS: [
            { id: 'moduleId', label: 'ID модуля', type: 'String', required: true },
            { id: 'label', label: 'Название', type: 'String', required: true },
            { id: 'category', label: 'Категория', type: 'String' },
            { id: 'version', label: 'Версия', type: 'String' },
            { id: 'price', label: 'Цена (₽)', type: 'Number' },
            { id: 'authorAccountId', label: 'Аккаунт автора', type: 'String' },
            { id: 'status', label: 'Статус', type: 'String' },
            { id: 'salesCount', label: 'Продаж', type: 'Number' },
        ],
    },
};
