export default {
    label: 'Каналы',
    icon: 'carbon:share',
    METADATA: {
        FIELDS: [
            { id: 'name', label: 'Название канала', type: 'string', required: true },
            {
                id: 'platform',
                label: 'Площадка',
                type: 'enum',
                values: ['Telegram', 'YouTube', 'YouTube Shorts', 'VK', 'VC.ru', 'Habr', 'MAX', 'Другое'],
                required: true,
            },
            {
                id: 'connector',
                label: 'Способ публикации',
                type: 'enum',
                values: ['Telegram', 'MAX', 'Ручная выгрузка', 'Другой коннектор'],
                required: true,
            },
            { id: 'targetName', label: 'Имя в адресной книге коннектора / URL', type: 'string' },
            { id: 'maxChars', label: 'Лимит символов', type: 'integer' },
            { id: 'cadence', label: 'Ритм публикаций', type: 'string' },
            { id: 'active', label: 'Активен', type: 'boolean' },
        ],
        LAYOUT: [
            { field: 'name', span: 6 },
            { field: 'platform', span: 3 },
            { field: 'active', span: 3 },
            { field: 'connector', span: 4 },
            { field: 'targetName', span: 4 },
            { field: 'maxChars', span: 2 },
            { field: 'cadence', span: 2 },
        ],
    },
};
