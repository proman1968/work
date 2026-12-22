/**
 * Внешний мир как инструменты:
 *  - web_search / web_fetch — через модули-коннекторы с capability search / методом fetch_url;
 *  - svc_* — методы SCHEMA модулей (Weather, CBR, …);
 *  - mcp_* — инструменты MCP-серверов (из ai/mcp.json или DATA.mcp), список кэшируется.
 * Область видимости: модули собираются из папок MODULES от корня вверх по цепочке до place
 * (ближняя копия в проекте перекрывает оригинал). Модули со своим экспертом (ai/AGENT.md)
 * инкапсулируют свои MCP/прикладные инструменты от оркестратора.
 */
import { log } from '../log.js';
import { clip } from '../util.js';
import { urlCarriesData } from '../taint.js';
import { callAs } from './work.js';
import { askScoped } from '../system.js';
import { loadAgent, loadMcpConfig } from '../resources.js';
import { evaluateModuleStatusSync, reportModuleConnect, clearModuleConnectState } from '../../../server/class/module-status.js';
import { decodeHttpBuffer } from '../../../host/charset.js';

const REGISTRY_TTL = 60_000;
const MCP_TOOLS_TTL = 10 * 60_000;
const MCP_LIST_TIMEOUT = 25_000;
const READ_NAME = /^(search|fetch|get|list|read|find|check|weather|forecast|lookup|query|describe|info)/i;

const scopeCache = new Map();
const mcpCache = new Map();

function normPath(p) {
    const s = String(p || '').trim().replace(/\\/g, '/').replace(/\/+$/, '');
    return s || '/';
}

/** Цепочка узлов от корня WORK вниз к place. */
function ancestorChain(place) {
    const root = globalThis.WORK;
    if (!place || place === root)
        return root ? [root] : [];
    const chain = [];
    let cur = place;
    const seen = new Set();
    while (cur && !seen.has(cur)) {
        seen.add(cur);
        chain.push(cur);
        cur = cur.$parent || cur.parent || null;
    }
    if (root && !seen.has(root))
        chain.push(root);
    return chain.reverse();
}

/** Ключ сопоставления оригинала и копии модуля внутри области видимости. */
function moduleScopeKey(relPath, data) {
    const anc = String(data?.ancestor || '').trim().replace(/\\/g, '/');
    const segs = anc.split('/').filter(Boolean);
    const idx = segs.indexOf('PLUGINS') >= 0 ? segs.indexOf('PLUGINS') : segs.indexOf('MODULES');
    if (idx >= 0 && idx + 1 < segs.length)
        return segs.slice(idx + 1).join('/');
    return relPath;
}

function isInsideModulePath(place, modPath) {
    const pp = normPath(place?.path);
    const mp = normPath(modPath);
    return pp === mp || (mp !== '/' && pp.startsWith(mp + '/'));
}

/**
 * Все модули области видимости place (от корня к place; ближняя копия перекрывает оригинал).
 * Возвращает [{ id, relPath, key, path, item, data, mcpServers, hasMcp, hasExpert, agentMeta, status, reason }].
 */
export async function listScopeModules(place = null, force = false) {
    const target = place || globalThis.WORK || null;
    const cacheKey = normPath(target?.path || '/');
    const cached = scopeCache.get(cacheKey);
    if (!force && cached && Date.now() - cached.at < REGISTRY_TTL)
        return cached.list;

    const byKey = new Map();
    const chain = ancestorChain(target);

    for (const scopeNode of chain) {
        const rootsToWalk = [];
        try {
            await scopeNode.init?.catch?.(() => {});
            for (const subName of ['PLUGINS', 'MODULES']) {
                const modRoot = await scopeNode.get_item?.(subName);
                if (modRoot && !Array.isArray(modRoot))
                    rootsToWalk.push(modRoot);
            }
            if (scopeNode.DATA?.isProject === true || scopeNode.DATA?.db === true)
                rootsToWalk.push(scopeNode);
        }
        catch (e) { log.debug('services.list', e); }
        if (!rootsToWalk.length)
            continue;

        const walk = async (folder, level, prefix, relSegs) => {
            let kids;
            try {
                kids = (await folder.items) || [];
            }
            catch { return; }
            for (const kid of kids) {
                const id = kid.id || '';
                if (!id || /^[$.#]/.test(id))
                    continue;
                let data = null;
                try {
                    data = await kid.import();
                }
                catch {
                    // у папки может не быть своего class.js — это контейнер подпапок, обход детей не прерываем
                    data = null;
                }
                if (data && typeof data === 'object' && level === 0 && (data.isStructure === true || data.isRole === true || data.isProject === true))
                    continue;
                const isDataClass = Boolean(data?.objects || data?.METADATA?.FIELDS || data?.POSTINGS || data?.OVERLAY);
                if (isDataClass)
                    continue;
                const nextSegs = [...relSegs, id];
                const relPath = nextSegs.join('/');
                const mcpConf = data ? await loadMcpConfig(kid).catch(() => ({ mcpServers: {} })) : { mcpServers: {} };
                const hasMcp = Boolean(data?.mcp || Object.keys(mcpConf.mcpServers || {}).length);
                const hasSchema = Boolean(data?.SCHEMA && typeof data.SCHEMA === 'object');
                const agentDoc = data ? await loadAgent(kid).catch(() => ({ hasOwn: false, meta: {} })) : { hasOwn: false, meta: {} };
                const hasExpert = Boolean(agentDoc.hasOwn);
                const isModule = Boolean(hasSchema || hasMcp || hasExpert || data?.capabilities);

                if (data && typeof data === 'object' && isModule) {
                    const key = moduleScopeKey(relPath, data);
                    const localEnabled = data.disabled !== true && data.enabled !== false;
                    let st;
                    if (!localEnabled) {
                        st = { status: 'yellow', reason: 'Отключён', configured: true, enabled: false };
                    }
                    else if (kid.meta_folder?.real_dir) {
                        st = evaluateModuleStatusSync(kid, { localEnabled: true });
                    }
                    else {
                        st = { status: 'green', reason: 'Активен', configured: true, enabled: true };
                    }
                    byKey.set(key, {
                        id: prefix + id,
                        relPath,
                        key,
                        path: kid.path,
                        item: kid,
                        data,
                        mcpServers: mcpConf.mcpServers || {},
                        hasMcp,
                        hasSchema,
                        hasExpert,
                        agentMeta: agentDoc.meta || {},
                        status: st.status,
                        reason: st.reason || '',
                    });
                }
                if (level < 3) {
                    // сегменты пути входят в id инструмента, чтобы вложенные сервисы не теряли контейнер и не сталкивались
                    const nextPrefix = prefix + id + '.';
                    await walk(kid, level + 1, nextPrefix, nextSegs);
                }
            }
        };
        for (const rNode of rootsToWalk)
            await walk(rNode, 0, '', []);
    }

    const list = [...byKey.values()];
    scopeCache.set(cacheKey, { at: Date.now(), list });
    return list;
}

function isServiceIncluded(m) {
    if (!m || m.data?.disabled === true || m.data?.enabled === false)
        return false;
    if (m.status === 'yellow')
        return false;
    if (m.hasMcp && m.status === 'gray')
        return false;
    return true;
}

/** Состояние поисковых плагинов области видимости: установленные (включая выключенные/ненастроенные) и активные. */
export async function searchPluginState(place = null, force = false) {
    const all = await listScopeModules(place, force);
    const installed = all.filter(m => m.data?.SCHEMA?.search || caps(m.data).includes('search'));
    const active = installed.filter(m => m.data?.SCHEMA?.search && isServiceIncluded(m));
    return { installed, active };
}

/**
 * Активные модули с инструментами (SCHEMA / MCP) в области видимости place.
 * Сигнатура совместима с прежними вызовами `listServices(force)` и `listServices(place, { force })`.
 */
export async function listServices(placeOrForce = false, opts = {}) {
    const force = typeof placeOrForce === 'boolean' ? placeOrForce : Boolean(opts.force);
    const place = (placeOrForce && typeof placeOrForce === 'object') ? placeOrForce : (opts.place || null);
    const all = await listScopeModules(place, force);
    return all.filter(m =>
        (m.hasSchema || m.hasMcp)
        && isServiceIncluded(m)
    );
}

/**
 * Компактный каталог доступных оркестратору местных экспертов:
 *  - активные модули области видимости (green и red с пометкой «нет связи»; gray и yellow скрыты);
 *  - прямые дочерние структуры узла place, видимые пользователю.
 */
export async function listScopeExperts(place, session) {
    const experts = [];
    const mods = await listScopeModules(place).catch(() => []);
    for (const m of mods) {
        if (m.status !== 'green' && m.status !== 'red')
            continue;
        if (!m.hasExpert && !m.hasMcp && !m.hasSchema)
            continue;
        if (place && normPath(place.path) === normPath(m.path))
            continue;
        const label = m.data?.label || m.id;
        const desc = String(m.agentMeta?.description || m.data?.description || '').trim();
        experts.push({
            kind: 'module',
            path: m.path,
            label,
            status: m.status,
            reason: m.reason,
            hasExpert: m.hasExpert,
            description: desc,
        });
    }
    if (place?.DATA?.isStructure) {
        let kids = [];
        try {
            kids = (await place.items) || [];
        }
        catch { kids = []; }
        for (const kid of kids) {
            if (!kid || !kid.id || /^[$.#]/.test(kid.id))
                continue;
            await kid.init?.catch?.(() => {});
            if (kid.DATA?.isStructure !== true)
                continue;
            if (session?.uid) {
                const canSee = await kid.canSee?.(kid, { session }).catch(() => false);
                if (!canSee)
                    continue;
            }
            const ag = await loadAgent(kid).catch(() => ({ meta: {} }));
            experts.push({
                kind: 'structure',
                path: kid.path,
                label: kid.DATA?.label || kid.label || kid.id,
                status: 'green',
                reason: '',
                hasExpert: true,
                description: String(ag.meta?.description || kid.DATA?.description || 'Подразделение / дочерняя структура').trim(),
            });
        }
    }
    return experts;
}

const SEARCH_COOLDOWN_MS = 5 * 60 * 1000;
const SEARCH_COOLDOWN_RE = /\b(challenge|captcha|anomaly|429|403|202|rate\s*limit|too\s*many\s*requests|blocked)\b/i;
const searchCooldown = new Map();

export function resetSearchCooldown() {
    searchCooldown.clear();
}

export function resetScopeCache() {
    scopeCache.clear();
}

export function resetServiceRegistry() {
    resetScopeCache();
    mcpCache.clear();
    searchCooldown.clear();
}

function toolId(...parts) {
    return parts.join('_').replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/_+/g, '_').slice(0, 64);
}

function caps(data) {
    return Array.isArray(data?.capabilities)
        ? data.capabilities.map(String)
        : String(data?.capabilities || '').split(/[\s,]+/).filter(Boolean);
}

function formatSearch(res) {
    if (!res || typeof res !== 'object')
        return String(res ?? '');
    const lines = [];
    if (res.abstract)
        lines.push(res.abstract);
    for (const r of res.results || []) {
        if (typeof r === 'string') {
            lines.push('- ' + r);
            continue;
        }
        lines.push('- [' + (r.title || r.url) + '](' + (r.url || r.link || '') + ')' + (r.snippet || r.description ? '\n  ' + clip(r.snippet || r.description, 400) : ''));
    }
    return (res.source ? 'Источник: ' + res.source + '\n' : '') + lines.join('\n');
}

/** Понятная ошибка HTTP-ответа для агента (429 — не долбить заблокированный хост, учесть Retry-After). */
export function formatFetchHttpError(status, headers) {
    const code = Number(status) || 0;
    if (code === 429) {
        const retryAfter = String(headers?.['retry-after'] ?? headers?.['Retry-After'] ?? '').trim();
        const retryHint = retryAfter ? `, Retry-After: ${retryAfter}` : '';
        return new Error(`HTTP 429 Too Many Requests${retryHint}: сайт ограничил частоту запросов. Не повторяй запросы к этому адресу подряд — открой страницу во встроенном браузере (browser_open / кнопка «Страница» в ленте) или выбери другой источник.`);
    }
    return new Error('HTTP ' + code);
}

/** Страница по публичному адресу (внутренняя сеть сервера — не для web_fetch: см. net_http у администратора). */
async function plainFetch(url, signal) {
    if (signal?.aborted)
        throw new Error('остановлено');
    const { guardedGet } = await import('../../../host/net-guard.js');
    const res = await guardedGet(url, {
        maxBytes: 5 * 1024 * 1024,
        signal,
        timeoutMs: 20000,
        headers: { 'user-agent': 'Mozilla/5.0 WORK-agent', accept: 'text/html,text/plain,application/json;q=0.9,*/*;q=0.5' },
    });
    if (res.status < 200 || res.status >= 300)
        throw formatFetchHttpError(res.status, res.headers);
    const type = String(res.headers['content-type'] || '');
    const text = decodeHttpBuffer(res.body, type, { html: /html/i.test(type) }).text;
    if (!/html/i.test(type))
        return { isHtml: false, finalUrl: res.url || url, text };
    const cleanText = text
        .replace(/<(script|style|noscript|svg)[\s\S]*?<\/\1>/gi, ' ')
        .replace(/<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi, (_, h, t) => '[' + t.replace(/<[^>]+>/g, '').trim() + '](' + h + ')')
        .replace(/<br\s*\/?>|<\/(p|div|li|h\d|tr)>/gi, '\n')
        .replace(/<[^>]+>/g, ' ')
        .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
        .replace(/[ \t]+/g, ' ')
        .replace(/\s*\n\s*/g, '\n')
        .trim();
    const titleM = text.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    const title = titleM ? titleM[1].replace(/\s+/g, ' ').trim() : '';
    return { isHtml: true, finalUrl: res.url || url, title, text: cleanText };
}

export const webTools = [
    {
        name: 'web_search',
        readonly: true,
        untrusted: true,
        description: 'Поиск в интернете. Возвращает ссылки с описаниями; содержимое страницы — web_fetch.',
        parameters: {
            type: 'object',
            properties: { query: { type: 'string', description: 'Поисковый запрос' } },
            required: ['query'],
        },
        async run(args, ctx) {
            const place = ctx?.place || null;
            const { installed, active } = await searchPluginState(place);
            const services = active.slice().sort((a, b) => Number(caps(b.data).includes('search')) - Number(caps(a.data).includes('search')));
            if (!services.length) {
                const catalogHint = 'проверь Маркетплейс (call на корневой контейнер плагинов, метод marketplace_catalog; при правах BOSS — marketplace_buy с подтверждением, иначе escalate) или используй browser_open для поиска';
                if (!installed.length)
                    throw new Error('поисковых плагинов не установлено — ' + catalogHint);
                const details = installed.map(s => {
                    const label = s.data?.label || s.id;
                    const why = s.reason || (s.status === 'yellow' ? 'отключён' : 'не настроен');
                    return `${label} (${s.path || s.id}: ${why})`;
                }).join('; ');
                throw new Error('поисковый плагин установлен, но отключён или не настроен: ' + details + ' — включи/настрой его или ' + catalogHint);
            }
            const errors = [];
            const now = Date.now();
            let anyBlocked = false;
            for (const s of services) {
                const key = s.path || s.id;
                const cd = searchCooldown.get(key);
                if (cd && cd.until > now) {
                    const secs = Math.max(1, Math.ceil((cd.until - now) / 1000));
                    errors.push(s.id + ': временно пропущен (cooldown ' + secs + ' с после «' + cd.reason + '»)');
                    anyBlocked = true;
                    continue;
                }
                if (cd)
                    searchCooldown.delete(key);
                try {
                    const res = await callAs(s.item, 'search', { query: args.query }, ctx);
                    if (res?.error) {
                        const msg = String(res.error);
                        if (SEARCH_COOLDOWN_RE.test(msg)) {
                            searchCooldown.set(key, { until: Date.now() + SEARCH_COOLDOWN_MS, reason: msg.slice(0, 100) });
                            anyBlocked = true;
                        }
                        errors.push(s.id + ': ' + msg);
                        continue;
                    }
                    if (!res?.abstract && !(res?.results || []).length) {
                        errors.push(s.id + ': пусто');
                        continue;
                    }
                    searchCooldown.delete(key);
                    return formatSearch({ source: s.id, ...res });
                }
                catch (e) {
                    const msg = String(e.message || e);
                    if (SEARCH_COOLDOWN_RE.test(msg)) {
                        searchCooldown.set(key, { until: Date.now() + SEARCH_COOLDOWN_MS, reason: msg.slice(0, 100) });
                        anyBlocked = true;
                    }
                    errors.push(s.id + ': ' + msg);
                }
            }
            const hint = anyBlocked
                ? ' — поисковый провайдер временно заблокирован (cooldown), не повторяй тот же web_search; при известном URL используй web_fetch напрямую, открой поиск в browser_open (человек поможет с капчей) либо проверь другие поисковые плагины в Маркетплейсе (marketplace_catalog)'
                : '';
            return { error: 'поиск не дал результатов: ' + errors.join('; ') + hint };
        },
    },
    {
        name: 'web_fetch',
        planSafe: true,
        outbound: urlCarriesData,
        untrusted: true,
        description: 'Прочитать веб-страницу по URL: текст со ссылками [текст](url). Если в адресе есть данные (длинные или текстовые параметры) — попрошу подтверждение.',
        parameters: {
            type: 'object',
            properties: { url: { type: 'string', description: 'Полный http(s) URL' } },
            required: ['url'],
        },
        async run(args, ctx) {
            const url = String(args.url || '').trim();
            if (!/^https?:\/\//i.test(url))
                throw new Error('нужен полный http(s) URL');
            if (ctx.entry)
                ctx.entry.url = url;
            const fetched = await plainFetch(url, ctx.signal);
            if (fetched.isHtml && ctx.entry)
                ctx.entry.browserUrl = fetched.finalUrl || url;
            return clip(fetched.text, 30000);
        },
    },
];

/** svc_* — методы SCHEMA сервисов, кроме search/fetch_url. Инкапсулируются, если у модуля есть свой эксперт. */
export async function serviceTools(session, opts = {}) {
    const place = opts.place || null;
    const out = [];
    for (const s of await listServices(place)) {
        if (s.hasExpert && !opts.forSelf && !isInsideModulePath(place, s.path))
            continue;
        if (s.data.lanKind && (!session?.uid || session.principal?.kind === 'node' || !await s.item.canSee(s.item, { session })))
            continue;
        for (const [method, spec] of Object.entries(s.data.SCHEMA || {})) {
            if (method === 'search' || method === 'fetch_url')
                continue;
            out.push({
                name: toolId('svc', s.id, method),
                readonly: spec?.readonly ?? READ_NAME.test(method),
                untrusted: !s.data.lanKind,
                outbound: !(spec?.readonly ?? READ_NAME.test(method)),
                risk: (spec?.readonly ?? READ_NAME.test(method)) ? undefined : 'danger',
                permission: s.data.lanKind && !(spec?.readonly ?? READ_NAME.test(method))
                    ? askScoped(() => (s.data.label || s.id) + ': ' + method) : undefined,
                approvalScope: () => ({
                    key: 'svc:' + s.id,
                    label: 'действия LAN-сервиса «' + (s.data.label || s.id) + '» в этой задаче',
                    buttonLabel: 'Разрешить подобные',
                }),
                description: '[' + (s.data.label || s.id) + '] ' + String(spec?.description || method),
                parameters: spec?.params && typeof spec.params === 'object' ? spec.params : { type: 'object', properties: {} },
                source: { service: s.path, method },
                async run(args, ctx) {
                    try {
                        const res = await callAs(s.item, method, args || {}, ctx);
                        if (res && typeof res === 'object') {
                            if (res.notConfigured || res.signingRequired) {
                                clearModuleConnectState(s.path);
                            }
                            else if (res.error) {
                                reportModuleConnect(s.path, false, res.error);
                            }
                            else {
                                reportModuleConnect(s.path, true);
                            }
                        }
                        return res;
                    }
                    catch (e) {
                        reportModuleConnect(s.path, false, e?.message || e);
                        throw e;
                    }
                },
            });
        }
    }
    return out;
}

function withTimeout(promise, ms, label) {
    let t;
    return Promise.race([
        promise.finally(() => clearTimeout(t)),
        new Promise((_, rej) => { t = setTimeout(() => rej(new Error(label + ': таймаут ' + ms + 'мс')), ms); }),
    ]);
}

/**
 * mcp_* — инструменты MCP-серверов области видимости (или самого place, если у него есть ai/mcp.json).
 * Если у модуля есть свой эксперт (ai/AGENT.md) и place — не сам этот модуль, инструменты инкапсулируются.
 */
export async function mcpTools({ place = null, forSelf = false, onError } = {}) {
    const out = [];
    const services = (await listServices(place)).filter(s => s.hasMcp);
    const seenPaths = new Set();

    const collectFor = async (s) => {
        if (!s?.item || seenPaths.has(s.path))
            return;
        seenPaths.add(s.path);
        let cached = mcpCache.get(s.path);
        if (!cached || Date.now() - cached.at > MCP_TOOLS_TTL) {
            try {
                await s.item.init?.catch?.(() => {});
                let res;
                if (typeof s.item.mcp_list_tools === 'function') {
                    res = await withTimeout(s.item.mcp_list_tools(), MCP_LIST_TIMEOUT, 'mcp ' + s.id);
                }
                else {
                    const { listNodeMcpTools } = await import('../mcp-client.js');
                    res = await withTimeout(listNodeMcpTools(s.item, { place: s.path }), MCP_LIST_TIMEOUT, 'mcp ' + s.id);
                }
                if (res?.error)
                    throw new Error(res.error);
                cached = { at: Date.now(), tools: res?.tools || [] };
            }
            catch (e) {
                cached = { at: Date.now(), tools: [], error: String(e.message || e) };
                onError?.(s, e);
            }
            mcpCache.set(s.path, cached);
        }
        for (const t of cached.tools) {
            if (!t?.name)
                continue;
            out.push(mcpToolDef(s, t));
        }
    };

    const targets = services.filter(s => !(s.hasExpert && !forSelf && !isInsideModulePath(place, s.path)));
    await Promise.all(targets.map(collectFor));

    // Если сам текущий узел place не попал в список MODULES, но имеет свой ai/mcp.json — подключаем его MCP напрямую
    if (place && !seenPaths.has(place.path)) {
        const selfMcp = await loadMcpConfig(place).catch(() => ({ mcpServers: {} }));
        if (Object.keys(selfMcp.mcpServers || {}).length) {
            await collectFor({
                id: place.id || 'self',
                path: place.path,
                item: place,
                data: place.DATA || {},
            });
        }
    }

    return out;
}

/**
 * Инструмент из декларации MCP-сервера (F17, final 8.10).
 */
export function mcpToolDef(s, t) {
    const ro = t.annotations?.readOnlyHint === true;
    const rawName = t.fullName || t.name;
    return {
        name: toolId('mcp', s.id, t.name),
        untrusted: true,
        outbound: true,
        risk: t.annotations?.destructiveHint ? 'danger' : 'write',
        description: '[MCP ' + (s.data?.label || s.id) + ']'
            + (ro ? ' (читающий, по заявлению сервера)' : '') + ' '
            + String(t.description || t.name).slice(0, 1000),
        parameters: t.inputSchema && typeof t.inputSchema === 'object' ? t.inputSchema : { type: 'object', properties: {} },
        source: { service: s.path, mcp: rawName },
        async run(args, ctx) {
            let res;
            if (typeof s.item.mcp_call_tool === 'function') {
                res = await callAs(s.item, 'mcp_call_tool', { name: rawName, arguments: args || {} }, ctx);
            }
            else {
                const { callNodeMcpTool } = await import('../mcp-client.js');
                res = await callNodeMcpTool(s.item, { name: rawName, arguments: args || {}, session: ctx?.session, place: s.path });
            }
            if (res?.error)
                return { error: String(res.error) };
            const parts = (res?.content || []).map(c => c.type === 'text' ? c.text : (c.type === 'image' ? '[изображение ' + (c.mimeType || '') + ']' : JSON.stringify(c)));
            const text = parts.join('\n') || JSON.stringify(res?.structuredContent ?? res ?? '');
            return res?.isError ? { error: text } : text;
        },
    };
}
