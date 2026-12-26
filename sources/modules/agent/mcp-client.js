/**
 * Единый клиент MCP-серверов узла WORK (stdio через mcp-pool.js и Streamable HTTP/SSE).
 * Конфигурация серверов читается из слоёв `~/ai/mcp.json` ({ mcpServers: { id: cfg } }).
 */
import fs from 'node:fs';
import path from 'node:path';
import { rpc as poolRpc } from './mcp-pool.js';

const MCP_START_TIMEOUT = 15000;
const MCP_CALL_TIMEOUT = 60000;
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

export async function mcpEnv(owner, env) {
    const vars = {};
    for (const [k, v] of Object.entries(env && typeof env === 'object' ? env : {})) {
        const s = String(v ?? '');
        const secMatch = s.match(/^secret(\?)?:(.*)$/i);
        if (secMatch) {
            const optional = Boolean(secMatch[1]);
            const rawSpec = String(secMatch[2] || '').trim();
            const [filename, fieldName] = rawSpec.split('#');
            try {
                let value;
                if (filename === 'class.js' && fieldName && typeof owner.read_static_secret === 'function') {
                    value = await owner.read_static_secret({ field: fieldName });
                }
                else {
                    const data = await owner.read_secret({ filename });
                    if (fieldName) {
                        value = (data && typeof data === 'object') ? data[fieldName] : undefined;
                    }
                    else {
                        value = typeof data === 'string' ? data
                            : data?.value ?? data?.token ?? data?.key ?? data?.apiKey ?? null;
                    }
                }
                if (value == null || String(value) === '') {
                    if (optional) {
                        vars[k] = '';
                        continue;
                    }
                    return { error: 'mcp: секрет ' + rawSpec + ' пуст (нужно значение в #system/class.js)' };
                }
                vars[k] = String(value);
            }
            catch (e) {
                if (optional) {
                    vars[k] = '';
                    continue;
                }
                return { error: 'mcp: нет секрета ' + rawSpec + ' (#system): ' + String(e.message || e) };
            }
        }
        else {
            vars[k] = s;
        }
    }
    return { vars };
}

async function mcpHttpRpc(owner, cfg, method, params, opts = {}) {
    const url = String(cfg?.url || '').trim();
    if (!/^https?:\/\//i.test(url))
        return { error: 'mcp: плохой url: ' + url };
    try {
        const u = new URL(url);
        if (u.username || u.password)
            return { error: 'mcp url с учётными данными в адресе — ключ задаётся в headers (secret:<имя>)' };
    }
    catch {
        return { error: 'mcp: плохой url: ' + url };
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

export async function mcpRpcConfig(owner, cfg, method, params, opts = {}) {
    if (String(cfg?.url || '').trim())
        return mcpHttpRpc(owner, cfg, method, params, opts);
    const command = String(cfg?.command || '').trim();
    let args = Array.isArray(cfg?.args) ? cfg.args.map(String) : [];
    if (!command)
        return { error: 'mcp: не задан command (stdio) или url (remote) в ai/mcp.json' };
    if (command === 'node' && args[0] && !path.isAbsolute(args[0])) {
        const cleanRel = args[0].replace(/^\/+/, '');
        let resolved = '';
        if (typeof owner?.get_item === 'function') {
            const layers = await owner.get_item('~/' + cleanRel).catch(() => null);
            const f = Array.isArray(layers) ? layers.at(-1) : layers;
            if (f?.real_dir) {
                // $file.real_dir — путь к самому файлу, а не к папке: join с id задваивал имя.
                const abs = path.resolve(String(f.real_dir));
                const candidate = path.extname(abs) ? abs : path.join(abs, f.id || path.basename(cleanRel));
                if (fs.existsSync(candidate))
                    resolved = candidate;
            }
        }
        if (!resolved) {
            const baseDir = globalThis.WORK?.real_dir || process.cwd();
            const abs = path.resolve(baseDir, cleanRel);
            if (fs.existsSync(abs))
                resolved = abs;
        }
        if (resolved)
            args = [resolved, ...args.slice(1)];
    }
    const env = await mcpEnv(owner, cfg.env);
    if (env.error)
        return env;
    try {
        const pool = typeof globalThis.WORK_MCP === 'function' ? await globalThis.WORK_MCP() : null;
        const rpcFn = pool?.rpc || poolRpc;
        return await rpcFn({ command, args, env: env.vars, cwd: cfg.cwd, envPass: cfg.envPass }, method, params || {}, MCP_CALL_TIMEOUT, { roots: mcpRoots(opts), owner: opts.owner });
    }
    catch (e) {
        return { error: 'mcp ' + method + ': ' + String(e.message || e) };
    }
}

async function safeReportConnect(workPath, ok, error) {
    if (!workPath || !globalThis.Reactor)
        return;
    try {
        const { reportModuleConnect } = await import('../../server/class/module-status.js');
        reportModuleConnect(workPath, ok, error);
    }
    catch { /* ignore */ }
}

/** Получить карту активных серверов { [id]: cfg } узла из ai/mcp.json (или DATA.mcp). */
export async function resolveNodeMcpServers(owner) {
    const inline = owner?.mcp || owner?.DATA?.mcp;
    if (inline && typeof inline === 'object' && (inline.command || inline.url))
        return { [owner.id || 'default']: inline };
    if (typeof owner?.get_item === 'function') {
        try {
            const { loadMcpConfig } = await import('./resources.js');
            const { mcpServers } = await loadMcpConfig(owner).catch(() => ({ mcpServers: {} }));
            if (Object.keys(mcpServers).length)
                return mcpServers;
        }
        catch { /* ignore */ }
    }
    return {};
}

export async function listNodeMcpTools(owner, params = {}) {
    const servers = await resolveNodeMcpServers(owner);
    const entries = Object.entries(servers);
    if (!entries.length)
        return { tools: [], error: 'ai/mcp.json не настроен' };
    const multi = entries.length > 1;
    const allTools = [];
    const errors = [];
    for (const [srvId, cfg] of entries) {
        const res = await mcpRpcConfig(owner, cfg, 'tools/list', {}, { place: params.place, owner: callerOf(params) });
        if (res?.error) {
            errors.push(`${srvId}: ${res.error}`);
            continue;
        }
        for (const t of res?.tools || []) {
            if (!t?.name)
                continue;
            allTools.push({
                ...t,
                serverId: srvId,
                fullName: multi ? `${srvId}::${t.name}` : t.name,
            });
        }
    }
    const errText = allTools.length === 0 && errors.length ? errors.join('; ') : undefined;
    await safeReportConnect(owner?.path, !errText, errText || '');
    if (errText)
        return { error: errText, tools: [] };
    return { tools: allTools };
}

export async function callNodeMcpTool(owner, params = {}) {
    const rawName = String(params.name || '').trim();
    if (!rawName)
        return { error: 'mcp_call_tool: нужен name инструмента' };
    const servers = await resolveNodeMcpServers(owner);
    const entries = Object.entries(servers);
    if (!entries.length)
        return { error: 'ai/mcp.json не настроен' };
    let targetEntry = null;
    let toolName = rawName;
    if (params.serverId && servers[params.serverId]) {
        targetEntry = [params.serverId, servers[params.serverId]];
    }
    else if (rawName.includes('::')) {
        const idx = rawName.indexOf('::');
        const srvId = rawName.slice(0, idx);
        if (servers[srvId]) {
            targetEntry = [srvId, servers[srvId]];
            toolName = rawName.slice(idx + 2);
        }
    }
    if (!targetEntry)
        targetEntry = entries[0];
    const [, cfg] = targetEntry;
    const result = await mcpRpcConfig(owner, cfg, 'tools/call', {
        name: toolName,
        arguments: params.arguments && typeof params.arguments === 'object' ? params.arguments : {},
    }, { place: params.place, owner: callerOf(params) });
    await safeReportConnect(owner?.path, !result?.error, result?.error || '');
    if (result?.error)
        return result;
    return result?.result ?? result;
}
