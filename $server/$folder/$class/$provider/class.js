/**
 * $provider — канал/API провайдера моделей.
 *
 * Дети провайдера — модели $ai; канал для них — meta/$folder/$class/$ai.
 */
export default {
    icon: 'carbon:api',
    label: 'Провайдер ИИ',
    createLabel: 'провайдера ИИ',
    createKind: 'provider',
    createInheritable: false,
    createBossOnly: true,
    form: 'system',
    mainTreeChildren: ['$ai'],
    allowTypes: '$ai',
    ACCESS: {
        list_remote: 'read',
        test_connection: 'boss',
    },
    METADATA: {
        STATIC: [{
            id: 'protocol',
            label: 'Протокол',
            type: 'String',
            list: ['openai', 'anthropic', 'ollama', 'local', 'custom'],
            placeholder: 'openai | anthropic | ollama | local | custom',
            required: true,
        }, {
            id: 'baseUrl',
            label: 'Адрес API (Base URL)',
            type: 'Url',
            placeholder: 'https://…/v1/chat/completions',
            required: true,
        }, {
            id: 'apiKey',
            label: 'API-ключ',
            type: 'Password',
            isSecret: true,
            placeholder: 'sk-...',
        }, {
            id: 'disabled',
            label: 'Отключён',
            type: 'Boolean',
        }],
    },

    /** Проверить подключение к API провайдера (штатная кнопка в «Система → Свойства»). */
    async test_connection(params = {}) {
        const ai = params.$provider || params.$ai || this;
        const base = String(params.baseUrl || ai.baseUrl || ai.DATA?.baseUrl || '').trim();
        const protocol = String(params.protocol || ai.protocol || ai.DATA?.protocol || 'openai').trim().toLowerCase();
        if (!base && protocol !== 'local')
            return { ok: false, error: 'Не указан Base URL провайдера' };
        let res;
        if (protocol === 'local') {
            res = { ok: true, message: 'Локальный движок готов' };
        }
        else {
            const remote = await this.list_remote(params).catch(e => ({ error: String(e?.message || e) }));
            if (remote && !remote.error) {
                const cnt = Array.isArray(remote.models) ? remote.models.length : 0;
                res = {
                    ok: true,
                    models: remote.models,
                    message: cnt ? `Подключение успешно (доступно моделей: ${cnt}).` : 'Подключение успешно.',
                };
            }
            else {
                res = {
                    ok: false,
                    error: remote?.error || 'Не удалось подключиться к API провайдера',
                };
            }
        }
        try {
            const { pathToFileURL } = await import('node:url');
            const pathMod = await import('node:path');
            const stMod = await import(pathToFileURL(pathMod.join(process.cwd(), 'sources/server/class/module-status.js')).href);
            stMod.reportModuleConnect?.(this.path, Boolean(res?.ok), res?.error || '');
        }
        catch { /* ignore */ }
        return res;
    },

    /**
     * Модели на API (не дети WORK). baseUrl — из tilde / канала $ai.
     * Ollama: GET {origin}/api/tags; OpenAI-совместимый: GET {origin}/v1/models.
     */
    async list_remote(params = {}) {
        const ai = params.$provider || params.$ai || this;
        const base = String(params.baseUrl || ai.baseUrl || ai.DATA?.baseUrl || '').trim();
        const where = ai.short || ai.path || ai.id || '?';
        if (!base)
            return { error: 'list_remote: нет baseUrl у ' + where };
        let origin;
        let basePrefix = '';
        try {
            const u = new URL(base);
            origin = u.origin;
            basePrefix = u.pathname
                .replace(/\/+$/, '')
                .replace(/\/v1\/(?:chat\/completions|models|responses)$/i, '')
                .replace(/\/v1$/i, '');
        }
        catch {
            return { error: 'list_remote: некорректный baseUrl: ' + base };
        }
        const headers = await resolveProviderAuthHeaders(ai);
        const tried = [];
        const isHalogen = ai.protocol === 'halogen' || String(ai.path || ai.short || '').startsWith('/MODELS/Halogen');
        const rootPrefix = basePrefix ? (origin + basePrefix) : origin;
        const rawUrls = isHalogen
            ? [rootPrefix + '/v1/models', origin + '/v1/models', origin + '/api/tags']
            : [rootPrefix + '/v1/models', origin + '/api/tags', origin + '/v1/models'];
        const urls = [...new Set(rawUrls)];
        for (const url of urls) {
            tried.push(url);
            try {
                const data = await providerGetJson(url, headers, ai);
                const models = normalizeProviderRemoteIds(data);
                if (models.length) {
                    const modelDetails = extractProviderRemoteDetails(data);
                    return {
                        source: url,
                        baseUrl: base,
                        models,
                        ...(Object.keys(modelDetails).length ? { modelDetails } : {}),
                    };
                }
            }
            catch (e) {
                tried[tried.length - 1] = url + ' (' + String(e.message || e).slice(0, 80) + ')';
            }
        }
        return {
            error: 'list_remote: не удалось получить список у ' + where,
            baseUrl: base,
            tried,
        };
    },
};

async function readProviderSecretValue(ai, raw, fieldName) {
    const s = String(raw ?? '').trim();
    if (s && !/^secret:/i.test(s)) {
        if (/^env:/i.test(s))
            return String(process.env[s.slice(4).trim()] || '').trim();
        return s;
    }
    if (typeof ai?.read_secret === 'function') {
        try {
            const clsSec = await ai.read_secret({ filename: 'class.js' });
            const val = clsSec?.[fieldName] ?? clsSec?.apiKey ?? clsSec?.token ?? clsSec?.value ?? clsSec?.key;
            if (val)
                return String(val).trim();
        }
        catch { /* ignore */ }
        if (/^secret:/i.test(s)) {
            try {
                const fileSec = await ai.read_secret({ filename: s.slice(7).trim() });
                const val = typeof fileSec === 'string'
                    ? fileSec
                    : (fileSec?.[fieldName] ?? fileSec?.value ?? fileSec?.apiKey ?? fileSec?.token ?? fileSec?.key);
                if (val)
                    return String(val).trim();
            }
            catch { /* ignore */ }
        }
    }
    return '';
}

async function resolveProviderAuthHeaders(ai) {
    const headers = {};
    const protocol = String(ai?.protocol || ai?.DATA?.protocol || 'openai').trim().toLowerCase();
    if (protocol === 'gigachat') {
        const token = await readProviderSecretValue(ai, ai?.token || ai?.DATA?.token || ai?.apiKey || ai?.DATA?.apiKey, 'token');
        if (token)
            headers.Authorization = 'Bearer ' + token;
        return headers;
    }
    const key = await readProviderSecretValue(ai, ai?.apiKey || ai?.DATA?.apiKey || ai?.token || ai?.DATA?.token, 'apiKey');
    if (protocol === 'anthropic') {
        if (key)
            headers['x-api-key'] = key;
        headers['anthropic-version'] = '2023-06-01';
        return headers;
    }
    if (protocol === 'yandex') {
        if (key)
            headers.Authorization = key.startsWith('t1.') ? ('Bearer ' + key) : ('Api-Key ' + key);
        let folderId = String(ai?.folderId ?? ai?.DATA?.folderId ?? '').trim();
        if (/^secret:/i.test(folderId) || !folderId) {
            const clsSec = await ai?.read_secret?.({ filename: 'class.js' }).catch(() => null);
            if (clsSec?.folderId)
                folderId = String(clsSec.folderId).trim();
            else if (/^secret:/i.test(folderId)) {
                const fSec = await ai?.read_secret?.({ filename: folderId.slice(7).trim() }).catch(() => null);
                folderId = String(fSec?.folderId || '').trim();
            }
            else
                folderId = '';
        }
        if (folderId)
            headers['x-folder-id'] = folderId;
        return headers;
    }
    if (key)
        headers.Authorization = 'Bearer ' + key;
    return headers;
}

function providerGetJson(urlStr, headers, ai) {
    const url = new URL(urlStr);
    const transport = url.protocol === 'http:' ? WORK.http : WORK.https;
    return new Promise((resolve, reject) => {
        const req = transport.request({
            hostname: url.hostname,
            port: url.port || (url.protocol === 'http:' ? 80 : 443),
            path: url.pathname + url.search,
            method: 'GET',
            agent: WORK.tls_agent?.(ai),
            headers: { Accept: 'application/json', ...headers },
            timeout: 15000,
        }, (res) => {
            const chunks = [];
            res.on('data', c => chunks.push(c));
            res.on('end', () => {
                const body = Buffer.concat(chunks).toString('utf-8');
                if (res.statusCode < 200 || res.statusCode >= 300) {
                    reject(new Error('HTTP ' + res.statusCode + ': ' + body.slice(0, 120)));
                    return;
                }
                try {
                    resolve(JSON.parse(body));
                }
                catch (e) {
                    reject(new Error('JSON: ' + e.message));
                }
            });
        });
        req.on('error', reject);
        req.on('timeout', () => {
            req.destroy();
            reject(new Error('timeout'));
        });
        req.end();
    });
}

function normalizeProviderRemoteIds(data) {
    if (!data || typeof data !== 'object')
        return [];
    if (Array.isArray(data.models))
        return data.models.map(m => String(m?.name || m?.model || m?.id || m).trim()).filter(Boolean);
    if (Array.isArray(data.data))
        return data.data.map(m => String(m?.id || m?.name || m).trim()).filter(Boolean);
    return [];
}

function extractProviderRemoteDetails(data) {
    const out = {};
    const list = Array.isArray(data?.data) ? data.data : (Array.isArray(data?.models) ? data.models : []);
    for (const m of list) {
        if (!m || typeof m !== 'object')
            continue;
        const id = String(m.id || m.name || m.model || '').trim();
        if (!id)
            continue;
        const maxTokens = Number(m.max_model_len ?? m.context_length ?? m.max_context_length ?? m.maxTokens ?? 0);
        const caps = Array.isArray(m.capabilities) ? m.capabilities.map(String).filter(Boolean) : null;
        if ((Number.isFinite(maxTokens) && maxTokens > 0) || (caps && caps.length)) {
            out[id] = {
                ...(Number.isFinite(maxTokens) && maxTokens > 0 ? { maxTokens: Math.trunc(maxTokens) } : {}),
                ...(caps && caps.length ? { capabilities: caps } : {}),
            };
        }
    }
    return out;
}
