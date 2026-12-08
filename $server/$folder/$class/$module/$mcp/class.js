/**
 * $mcp — подтип модуля ($module) для MCP-коннекторов (stdio или remote HTTP/SSE).
 *
 * Конфигурация серверов хранится в `ai/mcp.json` ({ "mcpServers": { ... } }).
 * Токены и ключи — только `secret:<имя>` (файлы в `#secret/`),
 * открытым текстом в файлах запрещены.
 */
export default {
    label: 'MCP-коннектор',
    icon: 'carbon:plug',
    form: 'system',
    mainTreeChildren: [],
    allowTypes: '',

    ACCESS: {
        mcp_list_tools: 'read',
        mcp_call_tool: 'write',
        mcp_inspect: 'read',
    },

    /**
     * Список инструментов MCP-сервера (JSON-RPC tools/list).
     * @returns {Promise<object>} {tools: [{name, description, inputSchema}]}
     */
    async mcp_list_tools(params = {}) {
        const { pathToFileURL } = await import('node:url');
        const pathMod = await import('node:path');
        const mod = await import(pathToFileURL(pathMod.join(process.cwd(), 'sources/modules/agent/mcp-client.js')).href);
        return mod.listNodeMcpTools(this, params);
    },

    /**
     * Вызов инструмента MCP-сервера (JSON-RPC tools/call).
     * @param {object} [params]
     * @param {string} params.name Имя инструмента
     * @param {object} [params.arguments] Аргументы инструмента
     */
    async mcp_call_tool(params = {}) {
        const { pathToFileURL } = await import('node:url');
        const pathMod = await import('node:path');
        const mod = await import(pathToFileURL(pathMod.join(process.cwd(), 'sources/modules/agent/mcp-client.js')).href);
        return mod.callNodeMcpTool(this, params);
    },

    /** Проверить подключение к этому MCP-серверу и вернуть список инструментов. */
    async mcp_inspect(params = {}) {
        const res = await this.mcp_list_tools(params);
        if (res?.error)
            return { id: this.id, ok: false, error: String(res.error), tools: [] };
        const tools = Array.isArray(res?.tools) ? res.tools.map(t => ({
            name: t.fullName || t.name,
            serverId: t.serverId || this.id,
            agentToolName: `mcp_${this.id}_${t.name}`.replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 64),
            description: t.description || '',
            required: Array.isArray(t.inputSchema?.required) ? t.inputSchema.required : [],
        })) : [];
        return { id: this.id, ok: true, tools };
    },
};

async function reportConnect(workPath, ok, error) {
    try {
        const { pathToFileURL } = await import('node:url');
        const pathMod = await import('node:path');
        const mod = await import(pathToFileURL(pathMod.join(process.cwd(), 'sources/server/class/module-status.js')).href);
        mod.reportModuleConnect(workPath, ok, error);
    }
    catch { /* ignore */ }
}
