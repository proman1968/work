export default {
    label: 'Сырьё',
    icon: 'carbon:microphone',
    METADATA: {
        FIELDS: [
            { id: 'title', label: 'Заголовок / тема', type: 'string', required: true },
            {
                id: 'sourceType',
                label: 'Тип источника',
                type: 'enum',
                values: ['Голос', 'Текст', 'Скринкаст', 'Скриншот', 'Релиз/Код', 'Событие'],
                required: true,
            },
            { id: 'sourceRef', label: 'Источник / ссылка', type: 'string' },
            { id: 'capturedAt', label: 'Дата фиксации', type: 'datetime' },
            { id: 'mediaPath', label: 'Путь к медиафайлу в WORK', type: 'string' },
            { id: 'transcript', label: 'Расшифровка / исходный текст', type: 'text' },
            { id: 'keyThought', label: 'Ключевая мысль', type: 'text' },
            {
                id: 'status',
                label: 'Статус',
                type: 'enum',
                values: ['Новое', 'В работе', 'Использовано', 'Архив'],
                required: true,
            },
        ],
        LAYOUT: [
            { field: 'title', span: 8 },
            { field: 'status', span: 4 },
            { field: 'sourceType', span: 4 },
            { field: 'capturedAt', span: 4 },
            { field: 'sourceRef', span: 4 },
            { field: 'mediaPath', span: 12 },
            { field: 'keyThought', span: 12 },
            { field: 'transcript', span: 12 },
        ],
    },
};
