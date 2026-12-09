/**
 * $module — базовый тип модуля WORK (`/MODULES/<группа>/<id>` и установленные копии в проектах).
 *
 * Подтипы:
 *  - `$provider` — провайдер моделей ИИ (содержит модели `$ai`);
 *  - `$mcp` — MCP-коннектор (stdio / remote HTTP/SSE).
 *
 * Модуль может поставлять классы данных, прикладные методы (`SCHEMA`), навыки (`ai/skills/`)
 * и настройки подключения. Секреты хранятся только в `#secret/`.
 */
export default {
    label: 'Модуль',
    icon: 'odant:module',
    iconFill: '#e600ff',
    iconSize: 'medium',
    treeOrder: 15,
    form: 'system',
    allowCheck: true,
    mainTreeChildren: [],
    allowTypes: '$domain $module $catalog $struct $operation $register',

    ACCESS: {
        mentions_catalog: 'read',
    },

    /** Быстрый каталог @-упоминаний для work-prompt-bar. */
    async mentions_catalog(params = {}) {
        const ext = await WORK_EXTENSIONS();
        return ext.getPromptMentionsCatalog(params.place || null);
    },
};
