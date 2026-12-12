export default {
    label: 'Рубрики',
    icon: 'carbon:tag-group',
    METADATA: {
        FIELDS: [
            { id: 'name', label: 'Название рубрики', type: 'string', required: true },
            { id: 'goal', label: 'Цель и угол подачи', type: 'string' },
            { id: 'targetFormats', label: 'Целевые форматы', type: 'string' },
            { id: 'hookPattern', label: 'Шаблон хука (первых секунд / абзаца)', type: 'text' },
            { id: 'ctaPattern', label: 'Шаблон призыва к действию (CTA)', type: 'text' },
            { id: 'active', label: 'Активна', type: 'boolean' },
        ],
        LAYOUT: [
            { field: 'name', span: 8 },
            { field: 'active', span: 4 },
            { field: 'goal', span: 6 },
            { field: 'targetFormats', span: 6 },
            { field: 'hookPattern', span: 12 },
            { field: 'ctaPattern', span: 12 },
        ],
    },
};
