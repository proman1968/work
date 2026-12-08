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
        mcp_connection_get: 'boss',
        mcp_connection_save: 'boss',
        mcp_connection_test: 'boss',
    },

    /** Получить схему и текущее состояние полей подключения (секретные поля маскируются). */
    async mcp_connection_get(params = {}) {
        const conn = this.connection || this.DATA?.connection;
        if (!conn || !Array.isArray(conn.fields))
            return { hasForm: false, fields: [] };
        const secFile = String(conn.secretFile || `${this.id}.json`).trim();
        let sec = {};
        try {
            sec = await this.read_secret({ ...params, filename: secFile }) || {};
        }
        catch { sec = {}; }
        const fields = conn.fields.map(f => {
            const raw = sec?.[f.id] ?? (f.alias ? sec?.[f.alias] : undefined) ?? '';
            const isPass = f.type === 'password';
            const hasValue = raw != null && String(raw) !== '';
            return {
                id: f.id,
                label: f.label || f.id,
                type: f.type || 'text',
                required: Boolean(f.required),
                placeholder: f.placeholder || '',
                hint: f.hint || '',
                hasValue,
                value: isPass ? '' : String(raw || ''),
            };
        });
        return {
            hasForm: true,
            secretFile: secFile,
            title: conn.title || 'Параметры подключения',
            note: conn.note || '',
            fields,
        };
    },

    /** Сохранить параметры подключения в #secret/<secretFile> и сбросить кэш реестра сервисов. */
    async mcp_connection_save(params = {}) {
        const conn = this.connection || this.DATA?.connection;
        if (!conn || !Array.isArray(conn.fields))
            return { ok: false, error: 'У этого модуля нет настраиваемой формы подключения' };
        const secFile = String(conn.secretFile || `${this.id}.json`).trim();
        let prev = {};
        try {
            prev = await this.read_secret({ ...params, filename: secFile }) || {};
        }
        catch { prev = {}; }
        const incoming = (params.values && typeof params.values === 'object') ? params.values : (params.post && typeof params.post === 'object' ? params.post : params);
        const next = { ...prev };
        for (const f of conn.fields) {
            const rawVal = incoming?.[f.id];
            const strVal = rawVal == null ? '' : String(rawVal);
            if (f.type === 'password') {
                if (strVal !== '') {
                    next[f.id] = strVal;
                }
                else if (f.required && !(next[f.id] != null && String(next[f.id]) !== '')) {
                    return { ok: false, error: `Заполните обязательное поле «${f.label || f.id}»` };
                }
            }
            else {
                let clean = strVal.trim();
                if (typeof f.normalize === 'function')
                    clean = f.normalize(clean);
                if (f.required && !clean)
                    return { ok: false, error: `Заполните обязательное поле «${f.label || f.id}»` };
                next[f.id] = clean;
            }
        }
        await this.save_secret({ ...params, filename: secFile, post: next });
        try {
            const { pathToFileURL } = await import('node:url');
            const pathMod = await import('node:path');
            const svcMod = await import(pathToFileURL(pathMod.join(process.cwd(), 'sources/modules/agent/tools/services.js')).href);
            svcMod.resetServiceRegistry?.();
        }
        catch { /* ignore */ }
        if (typeof conn.test === 'function') {
            const testRes = await conn.test(next).catch(e => ({ ok: false, error: String(e?.message || e) }));
            await reportConnect(this.path, Boolean(testRes?.ok), testRes?.error || '');
            return { ok: true, saved: true, test: testRes };
        }
        return { ok: true, saved: true };
    },

    /** Проверить подключение модуля (live check + mcp_inspect). */
    async mcp_connection_test(params = {}) {
        const conn = this.connection || this.DATA?.connection;
        if (typeof conn?.test === 'function') {
            const secFile = String(conn.secretFile || `${this.id}.json`).trim();
            let sec = {};
            try {
                sec = await this.read_secret({ ...params, filename: secFile }) || {};
            }
            catch { sec = {}; }
            const testRes = await conn.test(sec).catch(e => ({ ok: false, error: String(e?.message || e) }));
            await reportConnect(this.path, Boolean(testRes?.ok), testRes?.error || '');
            if (!testRes?.ok)
                return testRes;
        }
        return this.mcp_inspect(params);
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
