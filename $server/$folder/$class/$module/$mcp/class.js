/**
 * $mcp — подтип модуля ($module) для MCP-коннекторов (stdio или remote HTTP/SSE).
 *
 * Токены и ключи — только `secret:<имя>` (файлы в #secret/),
 * открытым текстом в class.js запрещены.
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
        const res = await mcpRpc(this, 'tools/list', {}, { place: params.place, owner: callerOf(params) });
        await reportConnect(this.path, !res?.error, res?.error || '');
        return res;
    },

    /**
     * Вызов инструмента MCP-сервера (JSON-RPC tools/call).
     * @param {object} [params]
     * @param {string} params.name Имя инструмента
     * @param {object} [params.arguments] Аргументы инструмента
     */
    async mcp_call_tool(params = {}) {
        const name = String(params.name || '').trim();
        if (!name)
            return { error: 'mcp_call_tool: нужен name инструмента' };
        const result = await mcpRpc(this, 'tools/call', {
            name,
            arguments: params.arguments && typeof params.arguments === 'object' ? params.arguments : {},
        }, { place: params.place, owner: callerOf(params) });
        await reportConnect(this.path, !result?.error, result?.error || '');
        if (result?.error)
            return result;
        return result?.result ?? result;
    },

    /** Проверить подключение к этому MCP-серверу и вернуть список инструментов. */
    async mcp_inspect(params = {}) {
        const res = await this.mcp_list_tools(params);
        if (res?.error)
            return { id: this.id, ok: false, error: String(res.error), tools: [] };
        const tools = Array.isArray(res?.tools) ? res.tools.map(t => ({
            name: t.name,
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

const MCP_START_TIMEOUT = 15000;
const MCP_CALL_TIMEOUT = 60000;

/** Один JSON-RPC обмен с MCP-сервером: stdio (spawn) или remote (HTTP). */
async function mcpRpc(owner, method, params, opts = {}) {
    const cfg = owner?.mcp || {};
    if (String(cfg.url || '').trim())
        return mcpHttpRpc(owner, method, params, opts);
    const command = String(cfg.command || '').trim();
    let args = Array.isArray(cfg.args) ? cfg.args.map(String) : [];
    if (!command)
        return { error: 'mcp: нет mcp.command (stdio) или mcp.url (remote) в class.js модуля' };
    if (command === 'node' && args[0] && /^sources\//.test(args[0])) {
        const pathMod = await import('node:path');
        const fsMod = await import('node:fs');
        const baseDir = globalThis.WORK?.real_dir || process.cwd();
        const abs = pathMod.resolve(baseDir, args[0]);
        if (fsMod.existsSync(abs))
            args = [abs, ...args.slice(1)];
    }
    const env = await mcpEnv(owner, cfg.env);
    if (env.error)
        return env;
    try {
        const pool = await WORK_MCP();
        return await pool.rpc({ command, args, env: env.vars, cwd: cfg.cwd, envPass: cfg.envPass }, method, params || {}, MCP_CALL_TIMEOUT, { roots: mcpRoots(opts), owner: opts.owner });
    }
    catch (e) {
        return { error: 'mcp ' + method + ': ' + String(e.message || e) };
    }
}

const SESSIONS = (globalThis.WORK_MCP_HTTP_SESSIONS ??= new Map());

const INIT_PARAMS = {
    protocolVersion: '2025-06-18',
    capabilities: { roots: { listChanged: false } },
    clientInfo: { name: 'work-mcp', version: '2.0.0' },
};

const isLostSession = e => (e?.status === 404 || e?.status === 400) && /session|сесси/i.test(String(e?.message || ''));

function callerOf(params = {}) {
    const uid = params?.session?.uid;
    return (typeof uid === 'string' && /^[A-Za-z0-9_-]{2,64}$/.test(uid)) ? uid : 'shared';
}

function mcpRoots(opts = {}) {
    const place = String(opts?.place || '').trim();
    return place ? [{ uri: 'work:' + place, name: place }] : [];
}

const httpMax = () => Number(process.env.WORK_MCP_HTTP_MAX) || 32 * 1024 * 1024;
const sseMax = () => Number(process.env.WORK_MCP_SSE_MAX) || 4 * 1024 * 1024;
const MCP_ERR_MAX = 1024 * 1024;

async function mcpPost(url, headers, body, timeoutMs) {
    return fetch(url, { method: 'POST', headers, body, redirect: 'error', signal: AbortSignal.timeout(timeoutMs) });
}

async function readCapped(res, max) {
    const dec = new TextDecoder();
    let out = '', size = 0;
    for await (const c of res.body) {
        size += c.length;
        if (size > max)
            throw new Error('ответ MCP больше ' + Math.round(max / 1048576) + ' МБ');
        out += dec.decode(c, { stream: true });
    }
    return out + dec.decode();
}

async function mcpHttpRpc(owner, method, params, opts = {}) {
    const cfg = owner?.mcp || {};
    const url = String(cfg.url || '').trim();
    if (!/^https?:\/\//i.test(url))
        return { error: 'mcp: плохой mcp.url: ' + url };
    try {
        const u = new URL(url);
        if (u.username || u.password)
            return { error: 'mcp.url с учётными данными в адресе — ключ задаётся в headers (secret:<имя>)' };
    }
    catch {
        return { error: 'mcp: плохой mcp.url: ' + url };
    }
    const env = await mcpEnv(owner, cfg.headers);
    if (env.error)
        return env;
    const headers = {
        'Content-Type': 'application/json',
        'Accept': 'application/json, text/event-stream',
        ...env.vars,
    };
    const roots = mcpRoots(opts);
    const caller = String(opts?.owner || 'shared');
    const key = (owner?.path || '?') + '\n' + caller + '\n' + url;
    let seq = 0;

    const answer = async (msg, sessionId) => {
        const body = msg.method === 'roots/list'
            ? { jsonrpc: '2.0', id: msg.id, result: { roots } }
            : { jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'not supported by work-mcp' } };
        try {
            await mcpPost(url, sessionId ? { ...headers, 'Mcp-Session-Id': sessionId } : headers, JSON.stringify(body), 15_000);
        }
        catch { /* не критично */ }
    };

    const notify = async (m, sessionId) => {
        try {
            await mcpPost(url, sessionId ? { ...headers, 'Mcp-Session-Id': sessionId } : headers, JSON.stringify({ jsonrpc: '2.0', method: m }), 10_000);
        }
        catch { /* не критично */ }
    };

    const call = async (m, p, sessionId, timeout = MCP_CALL_TIMEOUT) => {
        const reqId = ++seq;
        const res = await mcpPost(url, sessionId ? { ...headers, 'Mcp-Session-Id': sessionId } : headers,
            JSON.stringify({ jsonrpc: '2.0', id: reqId, method: m, params: p || {} }), timeout);
        if (res.status === 401 || res.status === 403)
            throw new Error('HTTP ' + res.status + ' — нужен ключ (secret:<имя> в headers)');
        if (!res.ok) {
            let text = '';
            try { text = await readCapped(res, MCP_ERR_MAX); } catch { /* пусто */ }
            let msg = null;
            try { msg = JSON.parse(text); } catch { /* не JSON */ }
            const e = new Error(msg?.error?.message ? String(msg.error.message) : 'HTTP ' + res.status);
            e.status = res.status;
            throw e;
        }
        const sid = res.headers.get('mcp-session-id') || sessionId || null;
        if (!/event-stream/i.test(String(res.headers.get('content-type') || ''))) {
            const msg = parseHttpRpc(await readCapped(res, httpMax()));
            if (!msg)
                throw new Error('пустой ответ');
            if (msg.error)
                throw new Error(msg.error.message || JSON.stringify(msg.error));
            return { result: msg.result, sessionId: sid };
        }
        const dec = new TextDecoder();
        let buf = '';
        for await (const chunk of res.body) {
            buf = (buf + dec.decode(chunk, { stream: true })).replace(/\r\n/g, '\n');
            if (buf.length > sseMax())
                throw new Error('SSE-событие MCP больше ' + Math.round(sseMax() / 1024) + ' КБ');
            let i;
            while ((i = buf.indexOf('\n\n')) >= 0) {
                const raw = buf.slice(0, i);
                buf = buf.slice(i + 2);
                for (const line of raw.split('\n')) {
                    const t = line.trim();
                    if (!t.startsWith('data:'))
                        continue;
                    let msg;
                    try { msg = JSON.parse(t.slice(5).trim()); } catch { continue; }
                    if (!msg || typeof msg !== 'object')
                        continue;
                    if (msg.method && msg.id != null) {
                        await answer(msg, sid);
                        continue;
                    }
                    if (msg.method && msg.id == null)
                        continue;
                    if (msg.id != null && msg.id !== reqId)
                        continue;
                    if (msg.error)
                        throw new Error(msg.error.message || JSON.stringify(msg.error));
                    return { result: msg.result, sessionId: sid };
                }
            }
        }
        throw new Error('поток закрыт без ответа');
    };

    const freshSession = async () => {
        const init = await call('initialize', INIT_PARAMS, null, MCP_START_TIMEOUT);
        if (init.sessionId) {
            if (SESSIONS.size >= 64)
                SESSIONS.delete(SESSIONS.keys().next().value);
            SESSIONS.set(key, init.sessionId);
        }
        await notify('notifications/initialized', init.sessionId);
        return init.sessionId || null;
    };
    const once = async sid => {
        const out = await call(method, params, sid);
        return out.result ?? out;
    };
    try {
        let sid = SESSIONS.get(key) || null;
        if (!sid)
            sid = await freshSession();
        try {
            return await once(sid);
        }
        catch (e) {
            if (!isLostSession(e))
                throw e;
            SESSIONS.delete(key);
            return await once(await freshSession());
        }
    }
    catch (e) {
        return { error: 'mcp ' + method + ' (' + url + '): ' + String(e.message || e) };
    }
}

function parseHttpRpc(body) {
    const text = String(body || '').trim();
    if (!text)
        return null;
    try {
        const msg = JSON.parse(text);
        if (msg && typeof msg === 'object' && ('result' in msg || 'error' in msg))
            return msg;
    }
    catch { /* SSE */ }
    for (const line of text.split('\n')) {
        const t = line.trim();
        if (!t.startsWith('data:'))
            continue;
        const payload = t.slice(5).trim();
        if (!payload || payload === '[DONE]')
            continue;
        try {
            const msg = JSON.parse(payload);
            if (msg && typeof msg === 'object' && ('result' in msg || 'error' in msg))
                return msg;
        }
        catch { /* пропускаем */ }
    }
    return null;
}

async function mcpEnv(owner, env) {
    const vars = {};
    for (const [k, v] of Object.entries(env && typeof env === 'object' ? env : {})) {
        const s = String(v ?? '');
        const secMatch = s.match(/^secret(\?)?:(.*)$/i);
        if (secMatch) {
            const optional = Boolean(secMatch[1]);
            const rawSpec = String(secMatch[2] || '').trim();
            const [filename, fieldName] = rawSpec.split('#');
            try {
                const data = await owner.read_secret({ filename });
                let value;
                if (fieldName) {
                    value = (data && typeof data === 'object') ? data[fieldName] : undefined;
                }
                else {
                    value = typeof data === 'string' ? data
                        : data?.value ?? data?.token ?? data?.key ?? data?.apiKey ?? null;
                }
                if (value == null || String(value) === '') {
                    if (optional) {
                        vars[k] = '';
                        continue;
                    }
                    return { error: 'mcp: секрет ' + rawSpec + ' пуст (нужно значение в #secret/' + filename + ')' };
                }
                vars[k] = String(value);
            }
            catch (e) {
                if (optional) {
                    vars[k] = '';
                    continue;
                }
                return { error: 'mcp: нет секрета ' + rawSpec + ' (#secret): ' + String(e.message || e) };
            }
        }
        else {
            vars[k] = s;
        }
    }
    return { vars };
}
