export default {
    excludeFromDistro: true,
    category: "Маркетинг",
    label: 'Контент-фабрика',
    icon: 'carbon:blog',
    description: 'Универсальный конвейер производства и публикации контента: приём сырья (заметки, голосовые, события), редактура с анти-slop контролем, визуал и дистрибуция в каналы',
    disabled: true,
    allowTypes: '$catalog $virtual $struct $operation $register $account',
    METADATA: {
        STATIC: [
            { id: 'brandVoice', label: 'Тон и стиль канала (Brand Voice)', type: 'text' },
            { id: 'defaultLanguage', label: 'Язык материалов', type: 'string', default: 'ru' },
            { id: 'rawFilesFolder', label: 'Папка для скачивания медиа-сырья (WORK-путь)', type: 'string' },
        ],
    },
};
