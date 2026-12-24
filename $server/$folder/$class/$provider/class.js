/**
 * $provider — канал/API провайдера моделей.
 *
 * Дети провайдера — модели $ai; канал для них — meta/$folder/$class/$ai.
 */
export default {
    workspaceGroup: { key: 'models', label: 'Модели', color: '#0891b2', icon: 'carbon:machine-learning-model', order: 40 },
    workspaceStackLabel: 'Провайдеры ИИ',
    workspaceStackIcon: 'carbon:api',
    iconSize: 'medium',
    icon: 'carbon:api',
    typeLabel: 'Провайдер ИИ',
    createLabel: 'провайдера ИИ',
    createKind: 'provider',
    createInheritable: false,
    createBossOnly: true,
    form: 'system',
    showStructure: true,
    allowCheck: false,
    allowDisable: false,
    mainTreeChildren: ['$ai'],
    allowTypes: '$ai',
    ACCESS: {
        list_remote: 'read',
        get_remote_model: 'read',
        create_inherit_list: 'read',
        test_connection: 'admin',
    },
    /** Внешние HTTP-вызовы к API провайдера — действие наружу (подтверждается каждый раз). */
    EFFECTS: {
        list_remote: 'outbound',
        get_remote_model: 'outbound',
        create_inherit_list: 'outbound',
        test_connection: 'outbound',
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
            id: 'btn_test_connection',
            label: 'Проверить подключение',
            type: 'Button',
            icon: 'carbon:plug',
            method: 'test_connection',
            span: 4,
        }, {
            id: 'btn_load_models',
            label: 'Загрузить модели с API',
            type: 'Button',
            icon: 'carbon:cloud-download',
            dialogImports: '~/lib/ai-dialogs/ai-dialogs.js',
            dialogComponent: 'work-provider-models-dialog',
            dialogTitle: 'Загрузить модели с API провайдера',
            span: 4,
        }, {
            id: 'btn_apply_preset',
            label: 'Заполнить по шаблону',
            type: 'Button',
            icon: 'carbon:template',
            dialogImports: '~/lib/ai-dialogs/ai-dialogs.js',
            dialogComponent: 'work-provider-preset-dialog',
            dialogTitle: 'Быстрое заполнение по шаблону',
            span: 4,
        }],
    },

    /** Проверить подключение к API провайдера (штатная кнопка в «Система → Свойства»). */
    async test_connection(params = {}) {
        if (typeof this.assertAccess === 'function')
            await this.assertAccess(params, this.constructor.ACCESS_LEVEL?.BOSS);
        const ai = this;
        const savedBase = String(ai.baseUrl || ai.DATA?.baseUrl || '').trim();
        const base = String(params.baseUrl || savedBase).trim();
        const protocol = String(params.protocol || ai.protocol || ai.DATA?.protocol || 'openai').trim().toLowerCase();
        if (!base && protocol !== 'local')
            return { ok: false, error: 'Не указан Base URL провайдера' };
        let res;
        if (protocol === 'local') {
            res = { ok: true, message: 'Локальный движок готов' };
        }
        else {
            // Сохранённые секреты #system/ отправляем только на origin, совпадающий с уже сохранённым baseUrl
            let sendAuth = false;
            if (savedBase) {
                try {
                    sendAuth = new URL(savedBase).origin === new URL(base).origin;
                }
                catch { sendAuth = false; }
            }
            const remote = await fetchProviderRemoteList(ai, {
                base,
                refresh: true,
                sendAuth,
            }).catch(e => ({ error: String(e?.message || e) }));
            if (remote && !remote.error) {
                const cnt = Array.isArray(remote.models) ? remote.models.length : 0;
                res = {
                    ok: true,
                    models: remote.models,
                    message: cnt ? `Подключение успешно (доступно моделей: ${cnt}).` : 'Подключение успешно.',
                };
            }
            else {
                const detail = remote?.tried?.length ? ` (${remote.tried.join('; ')})` : '';
                res = {
                    ok: false,
                    error: (remote?.error || 'Не удалось подключиться к API провайдера') + detail,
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
     * @param {object} [params]
     * @param {boolean} [params.refresh] — принудительно обновить кэш провайдера
     * @returns {Promise<object>} { source, baseUrl, models, modelDetails? }
     */
    async list_remote(params = {}) {
        const ai = this;
        // Внешние params.baseUrl / params.$provider не принимаются — только сохранённый baseUrl провайдера (защита секретов #system и от SSRF)
        const base = String(ai.baseUrl || ai.DATA?.baseUrl || '').trim();
        const forceRefresh = params.refresh === true || params.refresh === '1' || params.refresh === 'true' || params.refresh === 1;
        return fetchProviderRemoteList(ai, { base, refresh: forceRefresh, sendAuth: true });
    },

    /**
     * Запросить детали конкретной модели на API провайдера (GET /v1/models/{id}) с авторизацией провайдера.
     * @param {object} params
     * @param {string} params.model — ID модели на API провайдера
     * @returns {Promise<object>} { ok, source?, model, detail?, tried? }
     */
    async get_remote_model(params = {}) {
        const ai = this;
        const modelId = String(params.model || params.id || '').trim();
        if (!modelId)
            return { ok: false, error: 'get_remote_model: не указан model' };
        // Запрещаем path traversal, query/fragment и управляющие символы в ID модели
        if (/[?#\\]|\s|[\x00-\x1f]/.test(modelId))
            return { ok: false, model: modelId, error: 'get_remote_model: некорректный идентификатор модели' };
        const segments = modelId.split('/');
        if (segments.some(seg => !seg || seg === '.' || seg === '..'))
            return { ok: false, model: modelId, error: 'get_remote_model: недопустимый сегмент пути в идентификаторе модели' };
        // Только сохранённый baseUrl провайдера — внешний params.baseUrl не принимается (защита секретов #system и от SSRF)
        const base = String(ai.baseUrl || ai.DATA?.baseUrl || '').trim();
        const where = ai.short || ai.path || ai.id || '?';
        if (!base)
            return { ok: false, error: 'get_remote_model: нет baseUrl у ' + where };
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
            return { ok: false, error: 'get_remote_model: некорректный baseUrl: ' + base };
        }
        const headers = await resolveProviderAuthHeaders(ai);
        const rootPrefix = basePrefix ? (origin + basePrefix) : origin;
        const encoded = encodeURIComponent(modelId);
        const safePath = segments.map(encodeURIComponent).join('/');
        const variants = [rootPrefix + '/v1/models/' + encoded];
        if (segments.length > 1)
            variants.push(rootPrefix + '/v1/models/' + safePath);
        if (origin !== rootPrefix) {
            variants.push(origin + '/v1/models/' + encoded);
            if (segments.length > 1)
                variants.push(origin + '/v1/models/' + safePath);
        }
        const urls = [...new Set(variants)];
        const tried = [];
        for (const url of urls) {
            tried.push(url);
            try {
                const data = await providerGetJson(url, headers, ai);
                const detailsMap = extractProviderRemoteDetails(data);
                const low = modelId.toLowerCase();
                let detail = detailsMap[modelId] || null;
                if (!detail) {
                    for (const [k, v] of Object.entries(detailsMap)) {
                        if (String(k || '').trim().toLowerCase() === low) {
                            detail = v;
                            break;
                        }
                    }
                }
                if (!detail) {
                    const values = Object.values(detailsMap);
                    if (values.length === 1)
                        detail = values[0];
                }
                return { ok: true, source: url, model: modelId, ...(detail ? { detail } : {}) };
            }
            catch (e) {
                tried[tried.length - 1] = url + ' (' + String(e.message || e).slice(0, 80) + ')';
            }
        }
        return { ok: false, model: modelId, error: 'get_remote_model: детали модели недоступны', tried };
    },

    /**
     * Элементы верхнего уровня для создания через «Наследованием» внутри провайдера:
     * возвращает ещё не добавленные модели из списка провайдера (с фоллбэком на кэш и пресет).
     */
    async create_inherit_list(params = {}) {
        const sanitizeModelNodeId = (rawId) => {
            const s = String(rawId || '').trim();
            const tail = s.includes('/') ? s.split('/').filter(Boolean).pop() : s;
            const clean = String(tail || s)
                .replace(/[<>:"/\\|?*]/g, '_')
                .replace(/_+/g, '_')
                .replace(/^_+|_+$/g, '');
            return clean || s.replace(/[<>:"/\\|?*]/g, '_').replace(/_+/g, '_').replace(/^_+|_+$/g, '');
        };

        let preset = null;
        try {
            const { pathToFileURL } = await import('node:url');
            const pathMod = await import('node:path');
            const provMod = await import(pathToFileURL(pathMod.join(process.cwd(), 'sources/modules/trainer/providers.js')).href);
            if (typeof provMod.findProviderPreset === 'function')
                preset = provMod.findProviderPreset(this.DATA?.presetId || this.id);
        }
        catch { /* ignore */ }

        const presetByModel = new Map();
        for (const pm of (preset?.models || [])) {
            if (pm?.model)
                presetByModel.set(String(pm.model).trim().toLowerCase(), pm);
        }

        const existingIds = new Set(params.existingIds || []);
        const existingModels = new Set();
        const kids = Array.isArray(params.existingKids) ? params.existingKids : ((await this.children) || []);
        for (const k of kids) {
            if (!k || k.isMetaFolder || String(k.id || '').startsWith('$') || String(k.id || '').startsWith('#'))
                continue;
            if (k.id) {
                existingIds.add(k.id);
                existingModels.add(String(k.id).trim().toLowerCase());
            }
            await Promise.resolve(k.init).catch(() => {});
            const m = String(k.DATA?.model || '').trim();
            if (m)
                existingModels.add(m.toLowerCase());
        }

        const candidates = [];
        const seenModels = new Set();
        const provIcon = String(this.DATA?.icon || '');
        let totalAvailable = 0;

        const pushModelCandidate = (remoteId, spec = null, detail = null) => {
            const modelId = String(remoteId || spec?.model || '').trim();
            if (!modelId)
                return;
            const low = modelId.toLowerCase();
            if (seenModels.has(low))
                return;
            seenModels.add(low);
            const nodeId = sanitizeModelNodeId(spec?.id || modelId);
            if (!nodeId)
                return;
            totalAvailable++;
            if (existingModels.has(low) || existingIds.has(nodeId) || existingModels.has(nodeId.toLowerCase()))
                return;
            const maxTokens = spec?.maxTokens || detail?.maxTokens || 0;
            const maxOutput = spec?.maxOutput || detail?.maxOutput || 0;
            const capabilities = spec?.capabilities?.length
                ? normalizeListString(spec.capabilities)
                : (detail?.capabilities?.length ? normalizeListString(detail.capabilities) : null);
            const efforts = spec?.efforts?.length
                ? normalizeListString(spec.efforts)
                : (detail?.efforts?.length ? normalizeListString(detail.efforts) : null);
            const modality = spec?.modality || detail?.modality || '';
            const createPayload = {
                model: modelId,
                ...(spec?.icon || provIcon ? { icon: spec?.icon || provIcon } : {}),
                ...(maxTokens > 0 ? { maxTokens } : {}),
                ...(maxOutput > 0 ? { maxOutput } : {}),
                ...(capabilities ? { capabilities } : {}),
                ...(efforts ? { efforts } : {}),
                ...(modality ? { modality } : {}),
            };
            candidates.push({
                id: nodeId,
                path: `${this.path || ''}/${nodeId}`,
                label: spec?.label || nodeId,
                icon: spec?.icon || provIcon || 'carbon:machine-learning-model',
                category: spec?.modality || '',
                description: modelId,
                createPayload,
            });
        };

        let remoteError = '';
        let remoteList = [];
        let remoteDetails = {};
        const remote = await this.list_remote(params).catch(e => ({ error: String(e?.message || e) }));
        if (remote && !remote.error && Array.isArray(remote.models) && remote.models.length) {
            remoteList = remote.models;
            remoteDetails = (remote.modelDetails && typeof remote.modelDetails === 'object') ? remote.modelDetails : {};
        }
        else if (remote?.error) {
            const triedStr = Array.isArray(remote.tried) && remote.tried.length ? ` (${remote.tried.join('; ')})` : '';
            remoteError = String(remote.error) + triedStr;
        }

        if (remoteList.length) {
            for (const mId of remoteList) {
                const idStr = String(mId || '').trim();
                if (!idStr)
                    continue;
                const spec = presetByModel.get(idStr.toLowerCase()) || null;
                const detail = remoteDetails[idStr] || null;
                pushModelCandidate(idStr, spec, detail);
            }
        }
        else if (preset?.models?.length) {
            for (const pm of preset.models)
                pushModelCandidate(pm.model, pm, null);
        }

        return {
            candidates,
            allInstalled: Boolean(totalAvailable > 0 && candidates.length === 0),
            refreshable: true,
            ...(remoteError && !candidates.length && !totalAvailable ? { remoteError } : {}),
        };
    },
};

function normalizeListString(raw) {
    const list = Array.isArray(raw) ? raw : String(raw ?? '').split(',');
    const out = [];
    for (const v of list) {
        const s = String(v ?? '').trim();
        if (!s || out.includes(s))
            continue;
        out.push(s);
    }
    return out.join(', ');
}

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

const PROVIDER_JSON_MAX = 16 * 1024 * 1024;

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
            let size = 0;
            let overflow = false;
            res.on('data', c => {
                if (overflow) return;
                size += c.length;
                if (size > PROVIDER_JSON_MAX) {
                    overflow = true;
                    chunks.length = 0;
                    req.destroy();
                    reject(new Error('ответ API превысил 16 МБ'));
                    return;
                }
                chunks.push(c);
            });
            res.on('end', () => {
                if (overflow) return;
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

async function fetchProviderRemoteList(ai, { base = '', refresh = false, sendAuth = false } = {}) {
    const where = ai.short || ai.path || ai.id || '?';
    if (!base)
        return { error: 'У провайдера не указан адрес API (baseUrl) — список моделей недоступен.' };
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
        return { error: 'Некорректный адрес API провайдера (baseUrl): ' + base };
    }
    const cacheStore = globalThis.__workProviderRemoteCache ??= new Map();
    const cacheKey = `${where}|${base}`;
    const headers = sendAuth ? await resolveProviderAuthHeaders(ai) : {};
    const tried = [];
    const isHalogen = ai.protocol === 'halogen';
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
                const result = {
                    source: url,
                    baseUrl: base,
                    models,
                    ...(Object.keys(modelDetails).length ? { modelDetails } : {}),
                };
                cacheStore.set(cacheKey, { ...result, cachedAt: Date.now() });
                return result;
            }
        }
        catch (e) {
            tried[tried.length - 1] = url + ' (' + String(e.message || e).slice(0, 80) + ')';
        }
    }
    if (!refresh) {
        const cached = cacheStore.get(cacheKey);
        if (cached?.models?.length)
            return { ...cached, fromCache: true };
    }
    return {
        error: 'list_remote: не удалось получить список у ' + where,
        baseUrl: base,
        tried,
    };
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
    const list = Array.isArray(data?.data)
        ? data.data
        : (Array.isArray(data?.models)
            ? data.models
            : (data && typeof data === 'object' && (data.id || data.name || data.model) ? [data] : []));
    for (const m of list) {
        if (!m || typeof m !== 'object')
            continue;
        const id = String(m.id || m.name || m.model || '').trim();
        if (!id)
            continue;
        const maxTokens = Number(
            m.max_model_len ?? m.context_length ?? m.max_context_length ?? m.context_window
            ?? m.input_token_limit ?? m.maxTokens ?? m.meta?.max_model_len ?? m.metadata?.context_length ?? 0
        );
        const maxOutput = Number(
            m.max_output_tokens ?? m.max_completion_tokens ?? m.output_token_limit ?? m.maxOutput
            ?? m.top_provider?.max_completion_tokens ?? m.meta?.max_output_tokens ?? 0
        );
        const capSet = new Set();
        const addCap = (c) => {
            const s = String(c || '').trim().toLowerCase();
            if (s) capSet.add(s);
        };
        if (Array.isArray(m.capabilities)) {
            for (const c of m.capabilities) addCap(c);
        }
        else if (m.capabilities && typeof m.capabilities === 'object') {
            for (const [k, v] of Object.entries(m.capabilities)) {
                if (v === true) {
                    if (k === 'function_calling' || k === 'tool_use' || k === 'tools') addCap('functions');
                    else if (k === 'reasoning' || k === 'thinking') addCap('effort');
                    else addCap(k);
                }
            }
        }
        if (Array.isArray(m.supported_parameters)) {
            const sp = m.supported_parameters.map(s => String(s || '').toLowerCase());
            if (sp.includes('tools') || sp.includes('tool_choice')) addCap('functions');
            if (sp.includes('reasoning') || sp.includes('reasoning_effort')) addCap('effort');
        }
        if (m.supports_tools === true || m.function_calling === true || m.tool_use === true)
            addCap('functions');
        if (m.supports_reasoning === true || m.reasoning === true || m.thinking === true)
            addCap('effort');
        if (m.supports_vision === true || m.vision === true)
            addCap('vision');
        const archInputs = Array.isArray(m.architecture?.input_modalities) ? m.architecture.input_modalities
            : (Array.isArray(m.input_modalities) ? m.input_modalities : []);
        if (archInputs.some(x => String(x || '').toLowerCase() === 'image'))
            addCap('vision');
        if (archInputs.some(x => String(x || '').toLowerCase() === 'audio'))
            addCap('audio');
        const rawEfforts = m.efforts ?? m.reasoning_efforts ?? m.supported_efforts ?? m.capabilities?.efforts;
        const efforts = Array.isArray(rawEfforts)
            ? rawEfforts.map(s => String(s || '').trim()).filter(Boolean)
            : [];
        if (efforts.length)
            addCap('effort');
        const rawMod = String(m.modality || m.task || '').trim().toLowerCase();
        const modality = (rawMod && rawMod !== 'model' && rawMod !== 'object') ? rawMod : '';
        const caps = [...capSet];
        if ((Number.isFinite(maxTokens) && maxTokens > 0)
            || (Number.isFinite(maxOutput) && maxOutput > 0)
            || caps.length
            || efforts.length
            || modality) {
            out[id] = {
                ...(Number.isFinite(maxTokens) && maxTokens > 0 ? { maxTokens: Math.trunc(maxTokens) } : {}),
                ...(Number.isFinite(maxOutput) && maxOutput > 0 ? { maxOutput: Math.trunc(maxOutput) } : {}),
                ...(caps.length ? { capabilities: caps } : {}),
                ...(efforts.length ? { efforts } : {}),
                ...(modality ? { modality } : {}),
            };
        }
    }
    return out;
}
