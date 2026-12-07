export default {
    label: 'Модули',
    icon: 'odant:folder',
    iconFill: '#e600ff',
    form: 'system',
    container: true,
    rootBossOnly: true,
    allowTypes: '$domain',
    mainTreeChildren: ['$domain', '$folder', '$module', '$provider', '$mcp'],
    ACCESS: {
        mcp_catalog: 'read',
        mentions_catalog: 'read',
        mcp_inspect: 'read',
        mcp_install: 'write',
        mcp_toggle: 'write',
        mcp_remove: 'write',
    },

    /** Быстрый каталог @-упоминаний (навыки, субагенты, инструменты и MCP) для work-prompt-bar. */
    async mentions_catalog(params = {}) {
        const ext = await WORK_EXTENSIONS();
        return ext.getPromptMentionsCatalog(params.place || null);
    },

    /** Полный каталог MCP-серверов, коннекторов /MODULES и пресетов. */
    async mcp_catalog() {
        const ext = await WORK_EXTENSIONS();
        return ext.listMcpCatalog();
    },

    /** Установить MCP-сервер (из JSON mcpServers, пресета или полей формы) в /MODULES/MCP/<id>. */
    async mcp_install(params = {}) {
        const ext = await WORK_EXTENSIONS();
        const payload = parsePostPayload(params);
        return ext.installMcpServers(payload, { session: params.session });
    },

    /** Включить/выключить MCP-сервер или коннектор в /MODULES. */
    async mcp_toggle(params = {}) {
        const ext = await WORK_EXTENSIONS();
        const payload = parsePostPayload(params);
        return ext.setMcpServerEnabled({ id: payload.id || params.id, enabled: payload.enabled ?? params.enabled }, { session: params.session });
    },

    /** Удалить MCP-сервер из /MODULES. */
    async mcp_remove(params = {}) {
        const ext = await WORK_EXTENSIONS();
        const payload = parsePostPayload(params);
        return ext.removeMcpServer({ id: payload.id || params.id }, { session: params.session });
    },

    /** Проверить соединение с MCP-сервером и получить список его инструментов (tools/list). */
    async mcp_inspect(params = {}) {
        const ext = await WORK_EXTENSIONS();
        const payload = parsePostPayload(params);
        return ext.inspectMcpServer({ id: payload.id || params.id, place: payload.place || params.place }, { session: params.session });
    },
};

function parsePostPayload(params = {}) {
    let post = params.post ?? params.body ?? params.data;
    if (typeof post === 'string' && post.trim()) {
        try { post = JSON.parse(post); } catch { /* keep as string */ }
    }
    return (post && typeof post === 'object' && !Array.isArray(post)) ? { ...params, ...post } : params;
}
