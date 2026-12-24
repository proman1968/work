/**
 * $ai — прототип модели искусственного интеллекта.
 *
 * Объявлен внутри MODELS/$ai/$folder/$class/$ai/.
 * Наследуется всеми $ai внутри models/.
 *
 * METADATA — поля провайдера/модели.
 * streamChat — стриминговый чат на экземпляре модели (this = модель).
 * HTTPS — через WORK.https, локальный HTTP (Ollama) — через WORK.http
 * (DATA грузится как data: URL, top-level import node:* нельзя).
 *
 * this — экземпляр модели:
 *   protocol, baseUrl, authUrl, apiKey, token, scope, model, maxTokens,
 *   capabilities, functionCalling, accessToken
 */

const ERROR_BODY_MAX = 64 * 1024;        // F28: тело ошибки потока — хватит для диагностики
const SSE_LINE_MAX = 1024 * 1024;        // F28: незавершённая строка SSE (data-JSON много меньше)
const JSON_BODY_MAX = 16 * 1024 * 1024;  // F28: JSON-ответ (картинка b64 — мегабайты; чужой мусор — нет)

const REMOTE_BODY_MAX = 32 * 1024 * 1024; // R7 (8.35): бинарный ответ провайдера (WAV речи/распознавания)
/** Фиксированный короткий probe безопасной проверки модели: без данных пользователя. */
const TEST_MODEL_PROBE = 'ping';

// Один раз на процесс проверяем сигнатуру запущенного движка Halogen (:8731) —
// если висит старый bubo.exe с прежними флагами, он будет перезапущен с актуальными.
const _engineEnsurePromises = new Map();

export default {
    workspaceGroup: { key: 'models', label: 'Модели', color: '#0891b2', icon: 'carbon:machine-learning-model', order: 40 },
    workspaceStackLabel: 'Модели ИИ',
    workspaceStackIcon: 'carbon:machine-learning-model',
    icon: 'carbon:machine-learning-model',
    typeLabel: 'Модель ИИ',
    createLabel: 'модель ИИ',
    createKind: 'ai',
    createInheritable: true,
    /** Проверка перед удалением узла: для локальных моделей — выгрузка из памяти и очистка весов. */
    async beforeDelete() {
        const isLocal = this.DATA?.isLocal === true || this.DATA?.protocol === 'local' || this.DATA?.protocol === 'halogen';
        if (!isLocal)
            return;
        try {
            const { pathToFileURL } = await import('node:url');
            const path = await import('node:path');
            const rootDir = globalThis.WORK?.real_dir || process.cwd();
            const runnerUrl = pathToFileURL(path.join(rootDir, 'sources/modules/trainer/runner.js')).href;
            const runner = await import(runnerUrl);
            if (typeof runner.deleteLocalModel === 'function')
                await runner.deleteLocalModel({ rootDir, modelId: this.id });
        }
        catch { /* ignore */ }
    },
    form: 'system',
    isAi: true,
    allowCheck: true,
    requisitesInfoMethod: 'trainer_model_info',
    mainTreeChildren: [],
    allowTypes: '',
    /** карточка модели для клиента: попадает в info, читается баром и usage-панелью */
    $public: {
        isAi: true,
        maxTokens: 0,      // лимит контекста (usage / info) — заполняется параметрами модели
        maxOutput: 0,      // лимит ответа
        capabilities: [],
        efforts: [],       // допустимые уровни рассуждений конкретной модели (например ['low', 'medium', 'xhigh'])
        effort: '',
    },
    ACCESS: {
        diagnose: 'read',
        refresh_from_provider: 'admin',
    },
    /** Декларативный характер действий (permissions.js): read | probe | outbound | write. */
    EFFECTS: {
        diagnose: 'read',
        test_model: 'probe',
        refresh_from_provider: 'write',
        list_remote: 'outbound',
        streamChat: 'outbound',
        generateImage: 'outbound',
        generateVideo: 'outbound',
        generateMusic: 'outbound',
        speak: 'outbound',
        transcribe: 'outbound',
        embed: 'outbound',
        rerank: 'outbound',
        decide: 'outbound',
    },
    /** Декларативный перечень безопасных обратимых методов авто-обслуживания (permissions.js). */
    AUTO_FIX: {
        refresh_from_provider: true,
    },

    /** Диагностика карточки модели ИИ: незаполненные синхронизируемые параметры из API провайдера. */
    async diagnose() {
        const nodePath = this.path || '/';
        if (this.DATA?.disabled === true)
            return { ok: true, path: nodePath, findings: [] };
        const findings = [];
        const label = String(this.DATA?.label || this.label || this.id || nodePath);
        const modelId = String(this.model || this.DATA?.model || '').trim();
        if (!modelId) {
            findings.push({
                code: 'missing_model_id',
                kind: 'defect',
                severity: 'critical',
                path: nodePath,
                message: `У модели «${label}» не задан идентификатор модели на API провайдера.`,
            });
            return { ok: true, path: nodePath, findings };
        }
        const maxTokens = Number(this.maxTokens || this.DATA?.maxTokens || 0);
        const maxOutput = Number(this.maxOutput || this.DATA?.maxOutput || 0);
        const rawCaps = this.capabilities ?? this.DATA?.capabilities;
        const hasCaps = Array.isArray(rawCaps)
            ? rawCaps.some(c => String(c || '').trim())
            : Boolean(String(rawCaps || '').trim());
        const missing = [];
        if (!(maxTokens > 0))
            missing.push('макс. контекст');
        if (!(maxOutput > 0))
            missing.push('макс. ответ');
        if (!hasCaps)
            missing.push('возможности');
        if (!(maxTokens > 0) || !hasCaps) {
            findings.push({
                code: 'missing_model_metadata',
                kind: 'defect',
                severity: 'normal',
                path: nodePath,
                message: `У модели «${label}» не заполнены параметры из API провайдера (${missing.join(', ')}).`,
                fix: { method: 'refresh_from_provider', args: {}, safe: true },
            });
        }
        return { ok: true, path: nodePath, findings };
    },
    METADATA: {
        STATIC: [{
            id: 'model',
            label: 'ID модели на API',
            type: 'String',
            required: true,
        }, {
            id: 'maxTokens',
            label: 'Макс. контекст (токены)',
            type: 'Number',
        }, {
            id: 'maxOutput',
            label: 'Макс. ответ (токены)',
            type: 'Number',
        }, {
            id: 'capabilities',
            label: 'Возможности',
            type: 'String',
            multiple: true,
            list: ['chat', 'vision', 'video_input', 'tools', 'functions', 'function_calling', 'effort', 'fork', 'image', 'video', 'music', 'tts', 'stt', 'embed', 'rerank', 'decide'],
            description: 'Возможности модели (несколько значений через запятую)',
        }, {
            id: 'efforts',
            label: 'Уровни рассуждений',
            type: 'String',
            multiple: true,
            list: ['off', 'low', 'medium', 'high', 'xhigh'],
            description: 'Уровни рассуждений модели (несколько значений через запятую)',
        }, {
            id: 'effort',
            label: 'Уровень рассуждений по умолчанию',
            type: 'String',
            optionsFrom: 'efforts',
            allowOther: false,
            description: 'Уровень рассуждений по умолчанию — один из выбранных уровней модели',
        }, {
            id: 'rt_status',
            label: 'Состояние модели',
            type: 'String',
            readonly: true,
            expression: "if (INFO/@aiActive) then 'Активна' else concat('Неактивна: ', coalesce(INFO/@aiStatusReason, 'не настроена'))",
        }, {
            id: 'rt_provider',
            label: 'Провайдер',
            type: 'String',
            readonly: true,
            expression: "coalesce(INFO/@providerName, PARENT/@label, PARENT/@id, '—')",
        }, {
            id: 'rt_protocol',
            label: 'Протокол',
            type: 'String',
            readonly: true,
            expression: "coalesce(INFO/@protocol, PARENT/@protocol, 'openai')",
        }, {
            id: 'rt_baseUrl',
            label: 'Адрес API',
            type: 'String',
            readonly: true,
            when: "exists(INFO/@resolvedBaseUrl) or exists(INFO/@baseUrl)",
            expression: "coalesce(INFO/@resolvedBaseUrl, INFO/@baseUrl, '')",
        }, {
            id: 'rt_engine',
            label: 'Движок запуска',
            type: 'String',
            readonly: true,
            when: 'exists(INFO/@launchPassport)',
            expression: "coalesce(INFO/@launchPassport/@engine, '')",
        }, {
            id: 'rt_device',
            label: 'Вычислитель',
            type: 'String',
            readonly: true,
            when: 'exists(INFO/@launchPassport)',
            expression: "coalesce(INFO/@launchPassport/@computeDevice, '')",
        }, {
            id: 'rt_memory',
            label: 'Память и статус',
            type: 'String',
            readonly: true,
            when: 'exists(INFO/@launchPassport)',
            expression: "if (exists(INFO/@launchPassport)) then concat(INFO/@launchPassport/@memoryStateLabel, ' · ', INFO/@launchPassport/@memoryPolicy) else ''",
        }, {
            id: 'rt_format_speed',
            label: 'Формат / размер / скорость',
            type: 'String',
            readonly: true,
            when: 'INFO/@isLocal',
            expression: "coalesce(INFO/@launchPassport/@formatAndSpeed, '—')",
        }, {
            id: 'rt_weights_dir',
            label: 'Папка весов',
            type: 'String',
            readonly: true,
            when: 'INFO/@isLocal and exists(INFO/@weightsDir)',
            expression: "coalesce(INFO/@weightsDir, '')",
        }, {
            id: 'rt_incompatible_note',
            label: 'Совместимость весов',
            type: 'String',
            readonly: true,
            when: 'INFO/@incompatibleOnPlatform',
            expression: "concat(if (exists(INFO/@sizeGb)) then INFO/@sizeGb else 0, ' ГБ — ', coalesce(INFO/@incompatibleReason, 'Веса предназначены для другой ОС'))",
        }, {
            id: 'btn_test_model',
            label: 'Проверить модель',
            type: 'Button',
            icon: 'carbon:play-filled-alt',
            dialogImports: '~/lib/ai-dialogs/ai-dialogs.js',
            dialogComponent: 'work-ai-test-dialog',
            dialogTitle: 'Быстрая проверка модели',
            span: 4,
        }, {
            id: 'btn_refresh_provider',
            label: 'Обновить с провайдера',
            type: 'Button',
            icon: 'icons:refresh',
            method: 'refresh_from_provider',
            when: 'exists(INFO) and INFO/@isLocal = false',
            span: 4,
        }, {
            id: 'btn_default_voice',
            label: 'Голос по умолчанию…',
            type: 'Button',
            icon: 'carbon:volume-up',
            dialogImports: '~/lib/ai-dialogs/ai-dialogs.js',
            dialogComponent: 'work-ai-voice-dialog',
            dialogTitle: 'Настройка голоса по умолчанию',
            when: "INFO/@isLocal and exists(INFO/@ttsKind) and INFO/@ttsKind != 'base'",
            span: 4,
        }, {
            id: 'btn_delete_incompatible',
            label: 'Удалить несовместимые файлы',
            type: 'Button',
            icon: 'icons:delete',
            errorInvert: true,
            method: 'trainer_delete_incompatible',
            when: 'INFO/@incompatibleOnPlatform',
            span: 4,
        }],
    },

    /**
     * Безопасная проверка модели: короткий фиксированный probe без данных пользователя.
     * Декларативный эффект `probe` — агент может вызывать без подтверждения человека.
     * @returns {Promise<{ ok: boolean, text?: string, error?: string, model: string, durationMs: number, probe: string }>}
     */
    async test_model() {
        const t0 = Date.now();
        const model = String(this.model || this.DATA?.model || '').trim();
        try {
            let text = '';
            for await (const token of this.streamChat({ prompt: TEST_MODEL_PROBE, maxOutput: 16, effort: 'off' })) {
                if (typeof token === 'string')
                    text += token;
            }
            return { ok: true, text: text.trim(), model, durationMs: Math.max(0, Date.now() - t0), probe: TEST_MODEL_PROBE };
        }
        catch (e) {
            return { ok: false, error: String(e?.message || e), model, durationMs: Math.max(0, Date.now() - t0), probe: TEST_MODEL_PROBE };
        }
    },

    /**
     * Обновить параметры текущей модели (`maxTokens`, `maxOutput`, `capabilities`, `efforts`, `modality`)
     * из ответа API родительского провайдера (`/v1/models` и fallback `/v1/models/{id}`).
     * @returns {Promise<object>} { ok, updated, foundInList, note? }
     */
    async refresh_from_provider(params = {}) {
        if (typeof this.assertAccess === 'function')
            await this.assertAccess(params, this.constructor.ACCESS_LEVEL?.BOSS);
        const provider = this.$parent ?? await this.parent;
        if (!provider || typeof provider.list_remote !== 'function')
            return { ok: false, error: 'У модели нет родительского провайдера — обновление параметров недоступно.' };
        const providerProtocol = String(provider.protocol || provider.DATA?.protocol || '').toLowerCase();
        const modelProtocol = String(this.protocol || this.DATA?.protocol || '').toLowerCase();
        const providerIsLocal = provider.DATA?.isLocal === true
            || this.DATA?.isLocal === true
            || providerProtocol === 'local'
            || providerProtocol === 'halogen'
            || modelProtocol === 'local'
            || modelProtocol === 'halogen';
        if (providerIsLocal)
            return { ok: false, error: 'Это локальная модель: параметры запуска и весов задаются в её карточке, а не у HTTP-провайдера.' };
        const modelId = String(this.model || this.DATA?.model || this.id || '').trim();
        if (!modelId)
            return { ok: false, error: 'У модели не задан идентификатор на API (model)' };
        const remote = await provider.list_remote({ refresh: true, session: params?.session });
        if (remote?.error)
            return { ok: false, error: String(remote.error) };
        const detailsMap = (remote?.modelDetails && typeof remote.modelDetails === 'object') ? remote.modelDetails : {};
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
        const foundInList = Array.isArray(remote?.models)
            && remote.models.some(m => String(m || '').trim().toLowerCase() === low);
        if (!detail && typeof provider.get_remote_model === 'function') {
            const single = await provider.get_remote_model({ model: modelId, session: params?.session }).catch(() => null);
            if (single?.ok && single.detail && typeof single.detail === 'object')
                detail = single.detail;
        }
        if (!detail) {
            return {
                ok: true,
                updated: {},
                foundInList,
                note: foundInList
                    ? 'Модель найдена на API провайдера, но сервер не вернул дополнительных параметров.'
                    : 'Модель не найдена в списке /v1/models провайдера.',
            };
        }
        const patch = {};
        if (Number.isFinite(detail.maxTokens) && detail.maxTokens > 0)
            patch.maxTokens = Math.trunc(detail.maxTokens);
        if (Number.isFinite(detail.maxOutput) && detail.maxOutput > 0)
            patch.maxOutput = Math.trunc(detail.maxOutput);
        if (detail.capabilities && (Array.isArray(detail.capabilities) ? detail.capabilities.length : String(detail.capabilities).trim()))
            patch.capabilities = normalizeListString(detail.capabilities);
        if (detail.efforts && (Array.isArray(detail.efforts) ? detail.efforts.length : String(detail.efforts).trim()))
            patch.efforts = normalizeListString(detail.efforts);
        if (detail.modality)
            patch.modality = detail.modality;
        if (!Object.keys(patch).length) {
            return {
                ok: true,
                updated: {},
                foundInList: true,
                note: 'API провайдера не вернул обновляемых параметров модели.',
            };
        }
        let own = {};
        try {
            const ownFile = await this.meta_file;
            if (ownFile && typeof ownFile.load === 'function') {
                const src = await ownFile.load({ encoding: 'utf-8', session: params?.session });
                const imported = await this.constructor.importScript(src);
                if (imported && typeof imported === 'object' && !Array.isArray(imported))
                    own = { ...imported };
            }
        }
        catch { /* ignore */ }
        if (!Object.keys(own).length) {
            try {
                const ownBody = typeof this.get_body === 'function' ? await this.get_body() : null;
                if (ownBody && typeof ownBody === 'object')
                    own = { ...ownBody };
            }
            catch { /* ignore */ }
        }
        const merged = { ...own, ...patch };
        const post = this.constructor.toScript(merged);
        // Сохраняем строго через штатный $class.save(): права BOSS, version++, resetMergeCaches(), обновление DATA и WS reset()
        await this.save({ ...params, post });
        return { ok: true, updated: patch, foundInList: true };
    },

    /** Кэш access token для протоколов с OAuth */
    get accessToken() {
        return this._accessToken ?? null;
    },
    set accessToken(v) {
        this._accessToken = v;
    },

    /**
     * Модели на API провайдера (не дети /MODELS в WORK).
     * Ollama: GET {origin}/api/tags; OpenAI-совместимый: GET {origin}/v1/models.
     * @returns {Promise<object>} { source, baseUrl, models }
     */
    async list_remote(params = {}) {
        const ai = withChannelDefaults(this);
        const base = String(ai.baseUrl || ai.DATA?.baseUrl || '').trim();
        if (!base)
            return { error: 'У провайдера не указан адрес API (baseUrl) — список моделей недоступен.' };
        let origin;
        try {
            origin = new URL(base).origin;
        }
        catch {
            return { error: 'Некорректный адрес API провайдера (baseUrl): ' + base };
        }
        const headers = await getAuthHeaders(ai);
        const tried = [];
        const urls = isHalogenModel(ai)
            ? [origin + '/v1/models', origin + '/api/tags']
            : [origin + '/api/tags', origin + '/v1/models'];
        for (const url of urls) {
            tried.push(url);
            try {
                const data = await httpsGetJson(url, headers, ai);
                const models = normalizeRemoteModelIds(data);
                if (models.length)
                    return { source: url, baseUrl: base, models };
            }
            catch (e) {
                tried[tried.length - 1] = url + ' (' + String(e.message || e).slice(0, 80) + ')';
            }
        }
        return {
            error: 'list_remote: не удалось получить список у ' + (ai.short || ai.path || ai.id || '?'),
            baseUrl: base,
            tried,
        };
    },

    /**
     * Стриминговый чат с поддержкой function calling.
     * Единственная реализация транспорта (чанки от провайдера).
     * Обычный method (не async*): Reactor/babel-merge ломают AsyncGenerator на DATA;
     * возвращаем async generator изнутри.
     * @param {object} [params]
     * @param {string|object} [post]
     * @returns {AsyncGenerator}
     */
    streamChat(params = {}, post) {
        const ai = withChannelDefaults(this);
        const streamSelf = this.streamChat;
        if (typeof WORK === 'object' && WORK && typeof WORK.streamAiHttpChat !== 'function' && typeof streamSelf === 'function')
            WORK.streamAiHttpChat = (httpAi, mergedParams) => streamSelf.call(httpAi, mergedParams, {});
        const rawOptsForPriority = typeof post === 'string'
            ? (() => { try { return JSON.parse(post); } catch { return {}; } })()
            : (post && typeof post === 'object' && Object.keys(post).length ? post : params);
        const priority = String(rawOptsForPriority?.priority || params?.priority || 'interactive');
        const signal = rawOptsForPriority?.signal || params?.signal;
        const alreadyScheduled = Boolean(rawOptsForPriority?.__runtimeScheduled || params?.__runtimeScheduled);
        const run = (async function* () {
        const rawOptions = typeof post === 'string'
            ? JSON.parse(post)
            : (post && typeof post === 'object' && Object.keys(post).length ? post : params);
        const options = { ...(rawOptions || {}) };
        if (!Array.isArray(options.messages) || !options.messages.length) {
            const single = options.prompt ?? options.message ?? options.text;
            if (typeof single === 'string' && single.trim()) {
                options.messages = [
                    ...(typeof options.system === 'string' && options.system.trim() ? [{ role: 'system', content: options.system.trim() }] : []),
                    { role: 'user', content: single },
                ];
            }
        }
        if (!Array.isArray(options.messages) || !options.messages.length)
            throw new Error('streamChat/chat: не переданы сообщения — укажите messages ([{ role, content }]) или prompt/message');
        const isGigachat = ai.protocol === 'gigachat';
        // Нативные инструменты: options.tools (OpenAI-формат) — решает вызывающий;
        // options.functions — при поддержке functions/tools в capabilities (или ai.functionCalling === true).
        let tools = Array.isArray(options.tools) && options.tools.length ? options.tools : null;
        if (!tools && Array.isArray(options.functions) && options.functions.length && supportsFunctionCalling(ai))
            tools = toOpenAiTools(options.functions);
        // protocol 'anthropic' — нативный Messages API (свой формат запроса и потока); остальные — OpenAI-совместимый чат
        const isAnthropic = ai.protocol === 'anthropic';
        let body;
        if (isAnthropic) {
            body = buildAnthropicRequest(ai, options, tools);
        }
        else {
            let messages = options.messages || [];
            messages = isGigachat ? toGigaChatMessages(messages) : normalizeOpenAiMessages(messages);

            body = {
                model: options.model || ai.model || '',
                messages,
                ...(options.temperature != null
                    ? { temperature: options.temperature }
                    : (isHalogenModel(ai) ? {} : { temperature: 0.7 })),
                stream: true,
            };
            if (ai.protocol === 'yandex' && body.model && !/^(gpt|emb|ds):\/\//i.test(body.model)) {
                const folderId = await resolveFolderId(ai);
                if (folderId)
                    body.model = `gpt://${folderId}/${body.model}`;
            }
            const cap = Number(options.maxOutput ?? options.max_tokens);
            if (Number.isFinite(cap) && cap > 0)
                body.max_tokens = cap;
            if (!isGigachat && options.presence_penalty != null)
                body.presence_penalty = Number(options.presence_penalty);
            if (options.stop)
                body.stop = options.stop;
            if (options.continueFinalMessage || options.continue_final_message) {
                body.continue_final_message = true;
                body.add_generation_prompt = false;
            }
            applyEffort(body, ai, options);
            if (!isGigachat)
                body.stream_options = { include_usage: true };

            if (tools) {
                if (isGigachat) {
                    const gigaFns = sanitizeGigaChatFunctions(tools.map(t => t.function || t));
                    body.functions = gigaFns;
                    body.messages = sanitizeGigaChatMessages(messages, gigaFns);
                    body.function_call = options.function_call || 'auto';
                } else {
                    body.tools = tools;
                    body.tool_choice = resolveOpenAiToolChoice(options);
                    if (options.parallel_tool_calls != null)
                        body.parallel_tool_calls = !!options.parallel_tool_calls;
                }
            }
        }

        const isHalogenNode = isHalogenModel(ai);
        const primaryFile = String(ai.primaryFile || ai.DATA?.primaryFile || '').toLowerCase();
        const isGgufOrBubo = primaryFile.endsWith('.gguf') || primaryFile === 'bubo-package.json';
        const isLocalNode = isLocalDirectModel(ai);
        if (!isHalogenNode && !isGgufOrBubo && isLocalNode && typeof WORK?.localStreamChat === 'function') {
            const localOpts = typeof streamSelf === 'function'
                ? { ...options, streamHttp: (httpAi, mergedParams) => streamSelf.call(httpAi, { ...(mergedParams || {}), __runtimeScheduled: true }, {}) }
                : options;
            yield* WORK.localStreamChat(ai, body, localOpts);
            return;
        }

        const headers = await getAuthHeaders(ai);
        if (options.halogenKeep || options.sessionKeep)
            headers['X-Halogen-Keep'] = String(options.halogenKeep || options.sessionKeep);
        if (options.halogenFrom || options.sessionFrom)
            headers['X-Halogen-From'] = String(options.halogenFrom || options.sessionFrom);
        if (options.halogenGuard)
            headers['X-Halogen-Guard'] = typeof options.halogenGuard === 'string' ? options.halogenGuard : 'watch';
        const effectiveBaseUrl = String(ai.baseUrl || ai.DATA?.baseUrl || '').trim()
            || ((isHalogenNode || isGgufOrBubo) ? 'http://127.0.0.1:8731/v1/chat/completions' : '');
        const url = new URL(isAnthropic ? anthropicUrl(effectiveBaseUrl) : effectiveBaseUrl);
        const transport = transportFor(url);
        // Перед первым обращением к локальному движку сверяем сигнатуру запуска:
        // старый bubo.exe (профиль subagents / latin-словарь) иначе тихо тормозит кириллицу.
        const ensureKey = url.origin + '::' + String(ai?.model || '');
        if (isHalogenNode && typeof WORK?.ensureHalogenBackendRunning === 'function'
            && /^(https?:\/\/)?(127\.0\.0\.1|localhost|\[::1\])(:\d+)?(\/|$)/i.test(effectiveBaseUrl)) {
            if (!_engineEnsurePromises.has(ensureKey)) {
                _engineEnsurePromises.set(ensureKey, Promise.resolve()
                    .then(() => WORK.ensureHalogenBackendRunning({ baseUrl: effectiveBaseUrl, ai, waitTimeoutMs: 240000 }))
                    .catch(() => null));
            }
            const ensured = await _engineEnsurePromises.get(ensureKey);
            if (ensured && ensured.ready === false)
                _engineEnsurePromises.delete(ensureKey);
        }
        // Явный Content-Length (без Transfer-Encoding: chunked) — нативные локальные серверы вроде bubo.exe отклоняют chunked POST с 400 malformed request
        const payload = JSON.stringify(body);
        const reqHeaders = { ...headers, 'Content-Length': Buffer.byteLength(payload) };

        const doRequest = () => new Promise((resolve, reject) => {
            const req = transport.request({
                hostname: url.hostname,
                port: url.port || (url.protocol === 'http:' ? 80 : 443),
                path: url.pathname + url.search,
                method: 'POST',
                agent: WORK.tls_agent?.(ai),
                headers: reqHeaders,
            }, (res) => {
                if (res.statusCode < 200 || res.statusCode >= 300) {
                    // F28: тело ошибки — с потолком (чужой сервер не решает, сколько мы держим в памяти)
                    const chunks = [];
                    let errSize = 0;
                    let overflow = false;
                    res.on('data', c => {
                        errSize += c.length;
                        if (errSize <= ERROR_BODY_MAX)
                            chunks.push(c);
                        else {
                            overflow = true;
                            res.destroy();
                        }
                    });
                    const text = () => Buffer.concat(chunks).toString('utf-8').slice(0, ERROR_BODY_MAX);
                    res.on('end', () => {
                        reject(new Error('LLM ' + body.model + ' stream error ' + res.statusCode + ': ' + text()
                            + (overflow ? ' (тело ошибки обрезано на ' + (ERROR_BODY_MAX / 1024) + ' КБ)' : '')));
                    });
                    res.on('error', () => {
                        reject(new Error('LLM ' + body.model + ' stream error ' + res.statusCode + ': ' + text()
                            + ' (соединение оборвано' + (overflow ? ' на потолке тела' : '') + ')'));
                    });
                    // destroy() без ошибки не всегда даёт 'error'/'end' — 'close' приходит всегда
                    res.on('close', () => {
                        if (overflow)
                            reject(new Error('LLM ' + body.model + ' stream error ' + res.statusCode + ': ' + text()
                                + ' (тело ошибки обрезано на ' + (ERROR_BODY_MAX / 1024) + ' КБ)'));
                    });
                    return;
                }
                resolve(res);
            });
            req.on('error', (err) => {
                if ((isLocalNode || isHalogenNode) && /ECONNREFUSED|ECONNRESET|ETIMEDOUT/i.test(String(err?.code || err?.message || ''))) {
                    resolve({ __localFallback: true, err });
                    return;
                }
                reject(err);
            });
            // Простой сокета (нет байтов) дольше idleMs — обрыв, а не вечное ожидание.
            // Локальным CPU-моделям (первый ход — обработка промпта минутами) idleMs задаёт сама модель.
            const idleMs = Number(options.idleMs) > 0 ? Number(options.idleMs)
                : (Number(ai.idleMs) > 0 ? Number(ai.idleMs) : 180000);
            req.setTimeout?.(idleMs, () => req.destroy(new Error('LLM ' + body.model + ': нет ответа ' + Math.round(idleMs / 1000) + 'с')));
            // Стоп пользователя: abort сразу рвёт соединение (не ждём следующего чанка).
            const signal = options.signal;
            if (signal) {
                if (signal.aborted)
                    req.destroy(new Error('aborted'));
                else
                    signal.addEventListener?.('abort', () => req.destroy(new Error('aborted')), { once: true });
            }
            req.write(payload);
            req.end();
        });

        let res = await doRequest();
        let backendInfo = null;
        if (res?.__localFallback && typeof WORK?.ensureHalogenBackendRunning === 'function') {
            _engineEnsurePromises.delete(ensureKey);
            backendInfo = await WORK.ensureHalogenBackendRunning({ baseUrl: effectiveBaseUrl, ai, waitTimeoutMs: 240000 });
            if (backendInfo?.ready) {
                res = await doRequest();
            }
            else if (isHalogenNode || backendInfo?.code === 'INCOMPATIBLE_FORMAT' || typeof WORK?.localStreamChat !== 'function') {
                throw new Error(backendInfo?.reason || 'Встроенный локальный движок ИИ не запущен.');
            }
        }

        if (res?.__localFallback) {
            if (isHalogenNode || typeof WORK?.localStreamChat !== 'function') {
                const errDetail = res.err?.message || res.err?.code || 'соединение отклонено';
                const payloadBytes = Buffer.byteLength(payload);
                const payloadMb = (payloadBytes / 1024 / 1024).toFixed(1);
                const msgCount = Array.isArray(body.messages) ? body.messages.length : 0;
                if (backendInfo?.ready) {
                    // Движок жив и отвечает на probe, но сбросил/не принял сам запрос: не путать с «не удалось подключиться».
                    const err = new Error(`Встроенный движок ${url.origin} оборвал запрос (${errDetail}; тело запроса ${payloadMb} МБ, сообщений ${msgCount}). Вероятно, превышен лимит размера запроса или движок перегружен.`);
                    err.code = 'ENGINE_REQUEST_RESET';
                    err.transient = true;
                    err.payloadBytes = payloadBytes;
                    throw err;
                }
                const err = new Error(`Не удалось подключиться к встроенному движку ${url.origin} по HTTP (${errDetail}).`);
                err.code = 'ENGINE_UNAVAILABLE';
                err.transient = true;
                err.payloadBytes = payloadBytes;
                throw err;
            }
            const localFallbackOpts = typeof streamSelf === 'function'
                ? { ...options, streamHttp: (httpAi, mergedParams) => streamSelf.call(httpAi, { ...(mergedParams || {}), __runtimeScheduled: true }, {}) }
                : { ...options, __runtimeScheduled: true };
            yield* WORK.localStreamChat(ai, body, localFallbackOpts);
            return;
        }

        if (isAnthropic) {
            yield* anthropicStream(res, body.model);
            return;
        }

        // Вызовы инструментов копятся по index (параллельные tool_calls), отдаются одним событием в конце.
        const calls = [];
        const tStart = Date.now();
        let tFirstToken = 0;
        let lastToolProgressAt = 0;
        let streamedChars = 0;
        let emittedUsage = false;
        const noteCall = (idx, id, name, args) => {
            const e = calls[idx] ??= { id: '', name: '', args: '' };
            if (id)
                e.id = id;
            if (name)
                e.name = name;
            if (args != null)
                e.args = appendFunctionArgs(e.args, args);
            return e;
        };
        const buildSpeedMeta = (completionTokens, timings, gufoMeta = null) => {
            const now = Date.now();
            const ttftMs = tFirstToken ? Math.max(1, tFirstToken - tStart) : Math.max(1, now - tStart);
            const decodeMs = tFirstToken ? Math.max(1, now - tFirstToken) : ttftMs;
            const predPerSec = Number(timings?.predicted_per_second ?? gufoMeta?.decode_tokens_per_second ?? gufoMeta?.predicted_per_second) || 0;
            const promptPerSec = Number(timings?.prompt_per_second ?? gufoMeta?.prefill_tokens_per_second ?? gufoMeta?.prompt_per_second) || 0;
            const estTok = completionTokens > 0 ? completionTokens : Math.round(streamedChars / 4);
            const tokPerSec = predPerSec > 0
                ? +predPerSec.toFixed(1)
                : (estTok > 0 && decodeMs > 0 ? +((estTok * 1000) / decodeMs).toFixed(1) : 0);
            return {
                ttftMs,
                decodeMs,
                ...(tokPerSec > 0 ? { tokPerSec } : {}),
                ...(promptPerSec > 0 ? { promptTokPerSec: +promptPerSec.toFixed(1) } : {}),
            };
        };
        // Конец ответа: finish_reason и/или [DONE]; без обоих — поток оборвался (цикл агента повторит ход).
        let finishReason = null;
        let sawDone = false;
        let lastTimings = null;
        const halogenFromHeader = res?.headers?.['x-halogen-from'] || undefined;
        const parseLine = function* (line) {
            if (!line.startsWith('data:'))
                return;
            const jsonStr = line.slice(5).trim();
            if (jsonStr === '[DONE]')
                sawDone = true;
            if (!jsonStr || jsonStr === '[DONE]')
                return;
            let json;
            try {
                json = JSON.parse(jsonStr);
            }
            catch {
                return; // не протокол (keep-alive/мусор)
            }
            if (json.error)
                throw new Error('LLM ' + body.model + ': ' + (json.error.message || JSON.stringify(json.error)));
            if (json.timings && typeof json.timings === 'object')
                lastTimings = json.timings;
            if (json.halogen_guard)
                yield { type: 'guard', guard: json.halogen_guard };
            if (json.choices?.[0]?.finish_reason)
                finishReason = String(json.choices[0].finish_reason);
            const delta = json.choices?.[0]?.delta || json.choices?.[0]?.message || {};
            const reasoning = delta.reasoning ?? delta.reasoning_content;
            if (reasoning) {
                tFirstToken ||= Date.now();
                streamedChars += String(reasoning).length;
                yield { type: 'reasoning', content: String(reasoning) };
            }
            const content = delta.content || delta.text;
            if (content) {
                tFirstToken ||= Date.now();
                streamedChars += String(content).length;
                yield String(content);
            }
            let activeTool = null;
            if (Array.isArray(delta.tool_calls)) {
                tFirstToken ||= Date.now();
                for (const tc of delta.tool_calls) {
                    const entry = noteCall(tc.index ?? 0, tc.id, tc.function?.name, tc.function?.arguments);
                    if (tc.function?.arguments)
                        streamedChars += String(tc.function.arguments).length;
                    if (entry?.name)
                        activeTool = { index: tc.index ?? 0, entry, freshName: Boolean(tc.function?.name) };
                }
            }
            if (delta.function_call) {
                tFirstToken ||= Date.now();
                const entry = noteCall(0, null, delta.function_call.name, delta.function_call.arguments);
                if (delta.function_call.arguments)
                    streamedChars += String(delta.function_call.arguments).length;
                if (entry?.name)
                    activeTool = { index: 0, entry, freshName: Boolean(delta.function_call.name) };
            }
            if (activeTool) {
                const now = Date.now();
                if (activeTool.freshName || now - lastToolProgressAt >= 200) {
                    lastToolProgressAt = now;
                    yield {
                        type: 'tool_progress',
                        index: activeTool.index,
                        name: activeTool.entry.name,
                        target: extractToolTarget(activeTool.entry.args),
                        chars: activeTool.entry.args.length,
                    };
                }
            }
            if (json.usage) {
                const u = json.usage;
                const timings = json.timings || lastTimings || null;
                const gufoMeta = u.gufo && typeof u.gufo === 'object' ? u.gufo : null;
                // токены, прочитанные из кэша провайдера: OpenAI (prompt_tokens_details.cached_tokens), DeepSeek (prompt_cache_hit_tokens), Anthropic-поля, Halogen timings.cache_n
                const cached = Number(u.prompt_tokens_details?.cached_tokens ?? u.cached_tokens ?? u.prompt_cache_hit_tokens ?? u.cache_read_input_tokens ?? timings?.cache_n ?? 0) || 0;
                const cacheWrite = Number(u.cache_creation_input_tokens ?? 0) || 0;
                // prompt_tokens — ПОЛНЫЙ размер запроса, включая кэш (так его читает цикл агента для решения о сжатии);
                // Anthropic-поля input_tokens не включают кэш — тогда полный размер = input + чтение + запись кэша
                let promptTokens = Number(u.prompt_tokens ?? u.promptTokens ?? 0) || 0;
                if (!promptTokens && u.input_tokens != null)
                    promptTokens = (Number(u.input_tokens) || 0) + cached + cacheWrite;
                const completionTokens = Number(u.completion_tokens ?? u.completionTokens ?? u.output_tokens ?? 0) || 0;
                const totalTokens = Number(u.total_tokens ?? u.totalTokens ?? (promptTokens + completionTokens)) || 0;
                emittedUsage = true;
                yield {
                    type: 'usage',
                    prompt_tokens: promptTokens,
                    completion_tokens: completionTokens,
                    total_tokens: totalTokens,
                    cached_tokens: cached,
                    ...buildSpeedMeta(completionTokens, timings, gufoMeta),
                    ...(u.completion_tokens_details ? { completion_tokens_details: u.completion_tokens_details } : {}),
                    ...(timings ? { timings } : {}),
                    ...(gufoMeta ? { gufo: gufoMeta } : {}),
                    ...(halogenFromHeader ? { halogen_from: halogenFromHeader } : {}),
                };
            }
        };

        // SSE собирается по целым строкам: хвост чанка (разорванный JSON)
        // держим в буфере до следующего чанка, иначе строка глоталась целиком.
        let buf = '';
        // потоковый декодер: многобайтный символ UTF-8 на границе чанков не превращается в «��»
        const decoder = new TextDecoder('utf-8');
        for await (const chunk of res) {
            buf += typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true });
            // F28: чужой поток без переводов строк не копится в памяти бесконечно
            if (buf.length > SSE_LINE_MAX)
                throw new Error('LLM ' + body.model + ': строка потока превысила ' + Math.round(SSE_LINE_MAX / 1048576) + ' МБ — обрыв');
            const lines = buf.split('\n');
            buf = lines.pop();
            for (const line of lines)
                yield* parseLine(line.trim());
        }
        if (String(buf || '').trim())
            yield* parseLine(buf.trim());

        if (!emittedUsage && (lastTimings || tFirstToken || streamedChars > 0)) {
            const predCount = Number(lastTimings?.predicted_n) || Math.round(streamedChars / 4);
            const promptCount = Number(lastTimings?.prompt_n) || 0;
            yield {
                type: 'usage',
                prompt_tokens: promptCount,
                completion_tokens: predCount,
                total_tokens: promptCount + predCount,
                cached_tokens: Number(lastTimings?.cache_n) || 0,
                ...buildSpeedMeta(predCount, lastTimings),
                ...(lastTimings ? { timings: lastTimings } : {}),
                ...(halogenFromHeader ? { halogen_from: halogenFromHeader } : {}),
            };
        }

        // reasoning не подменяем content: silent-меню иначе получает абзац «think»
        const done = calls.filter(c => c && c.name);
        if (done.length)
            yield {
                type: 'tool_calls',
                calls: done.map((c, i) => ({
                    id: c.id || ('call_' + Date.now().toString(36) + '_' + i),
                    name: c.name,
                    arguments: parseFunctionArgs(c.args),
                })),
            };
        yield { type: 'finish', reason: finishReason, done: sawDone, dropped: calls.filter(c => c && !c.name).length || undefined };
        })();
        const scheduler = typeof WORK === 'object' && WORK && WORK.runtimeScheduler;
        if (typeof scheduler?.scheduleStream === 'function' && !alreadyScheduled)
            return scheduler.scheduleStream(priority, { ai, signal }, run);
        return run;
    },

    /**
     * Сгенерировать изображение по тексту. Только capabilities `image`. Не chat.
     * @param {object} [params]
     * @param {string} params.prompt Текст сцены
     * @returns {Promise<{ mime: string, base64: string, model: string }>}
     */
    async generateImage(params = {}) {
        const ai = withChannelDefaults(this);
        if (!hasCap(ai, 'image'))
            throw new Error('generateImage: у модели нет capabilities image');
        if (isLocalDirectModel(ai) && typeof WORK?.localEngine?.generateImage === 'function')
            return WORK.localEngine.generateImage(ai, params);
        const prompt = String(params.prompt || params.post || '').trim();
        if (!prompt)
            throw new Error('generateImage: пустой prompt');
        const tag = String(params.model || ai.model || '').trim();
        if (!tag)
            throw new Error('generateImage: нет model');
        const base = String(ai.baseUrl || ai.DATA?.baseUrl || '').trim();
        if (!base)
            throw new Error('generateImage: нет baseUrl у ' + (ai.short || ai.path || '?'));
        let origin;
        try {
            origin = new URL(base).origin;
        }
        catch {
            throw new Error('generateImage: некорректный baseUrl: ' + base);
        }
        const headers = await getAuthHeaders(ai);
        const isHalogen = isHalogenModel(ai);
        let lastErr = '';
        const genBody = {
            model: tag,
            prompt,
            n: 1,
            response_format: 'b64_json',
            ...(params.size ? { size: String(params.size) } : (isHalogen ? { size: '512x512' } : {})),
            ...(params.seed != null && Number.isFinite(Number(params.seed)) ? { seed: Math.trunc(Number(params.seed)) } : {}),
        };
        const jobs = isHalogen
            ? [{ url: origin + '/v1/images/generations', body: genBody }]
            : [
                { url: origin + '/api/generate', body: { model: tag, prompt, stream: false } },
                { url: origin + '/v1/images/generations', body: genBody },
            ];
        for (const job of jobs) {
            try {
                const data = await httpsPostJson(job.url, headers, job.body, ai, 180000);
                const pic = pickGeneratedImage(data);
                if (pic)
                    return { ...pic, model: tag };
                lastErr = 'нет изображения в ответе';
            }
            catch (e) {
                lastErr = String(e.message || e);
            }
        }
        throw new Error('generateImage: не удалось получить картинку (' + lastErr + ')');
    },

    /**
     * Генерация видеоролика по текстовому описанию (capabilities `video`).
     * Локальный движок WORK возвращает base64 MP4/GIF и метаданные.
     * @param {object} [params]
     * @param {string} params.prompt Текстовый сценарий видео
     * @returns {Promise<{ mime: string, base64: string, frames?: number, fps?: number, model?: string }>}
     */
    async generateVideo(params = {}) {
        const ai = withChannelDefaults(this);
        if (!hasCap(ai, 'video'))
            throw new Error('generateVideo: у модели нет capabilities video');
        if (isLocalDirectModel(ai) && typeof WORK?.localEngine?.generateVideo === 'function')
            return WORK.localEngine.generateVideo(ai, params);
        throw new Error('generateVideo: поддерживается только локальными видео-моделями в /MODELS/Local');
    },

    /**
     * Генерация музыки и звуковых эффектов по текстовому описанию (capabilities `music`).
     * @param {object} [params]
     * @param {string} params.prompt Описание мелодии или звука
     * @returns {Promise<{ mime: string, audioBase64: string, sampleRate?: number, model?: string }>}
     */
    async generateMusic(params = {}) {
        const ai = withChannelDefaults(this);
        if (!hasCap(ai, 'music'))
            throw new Error('generateMusic: у модели нет capabilities music');
        if (isLocalDirectModel(ai) && typeof WORK?.localEngine?.generateMusic === 'function')
            return WORK.localEngine.generateMusic(ai, params);
        throw new Error('generateMusic: поддерживается только локальными музыкальными моделями в /MODELS/Local');
    },

    /**
     * Синтез речи (capabilities `tts`): OpenAI-совместимый POST {origin}/v1/audio/speech → WAV (Buffer).
     * Поля модели: voice ('default'), ttsTask ('VoiceDesign' | 'CustomVoice' | 'Base'), instructions (описание голоса),
     * language ('Russian'). Через шлюз Bifrost task_type/language проходят только с заголовком passthrough.
     * Для провайдера Halogen (`qwen3-tts-*-customvoice` на NPU) используется чистый контракт Halogen (`serena` / `russian`).
     * @param {object} [params]
     * @param {string} params.text Текст (до 1500 символов)
     * @param {string} [params.instructions] Описание голоса/манеры — перекрывает поле модели
     * @param {string} [params.language]
     * @returns {Promise<Buffer>} WAV 24 кГц, 16 бит, моно
     */
    async speak(params = {}) {
        const ai = withChannelDefaults(this);
        if (!hasCap(ai, 'tts'))
            throw new Error('speak: у модели нет capabilities tts');
        if (isLocalDirectModel(ai) && typeof WORK?.localEngine?.speak === 'function')
            return WORK.localEngine.speak(ai, params);
        const text = String(params.text ?? params.post ?? '').trim().slice(0, 1500);
        if (!text)
            throw new Error('speak: пустой текст');
        const tag = String(params.model || ai.model || '').trim();
        if (!tag)
            throw new Error('speak: нет model');
        const origin = speechOrigin(params, ai, 'speak');
        const headers = await getAuthHeaders(ai);
        const isHalogen = isHalogenModel(ai) || /customvoice/i.test(tag);
        let body;
        if (isHalogen && typeof WORK?.halogenFallback?.normalizeHalogenTtsPayload === 'function') {
            body = WORK.halogenFallback.normalizeHalogenTtsPayload({ ...params, text, model: tag }, ai);
        }
        else if (isHalogen) {
            body = {
                model: tag,
                input: text,
                voice: String(params.voice || ai.voice || 'serena').toLowerCase(),
                language: String(params.language || ai.language || 'russian').toLowerCase() === 'ru'
                    ? 'russian'
                    : String(params.language || ai.language || 'russian').toLowerCase(),
                response_format: 'wav',
            };
            const instructions = String(params.instructions || ai.instructions || '').trim();
            if (instructions && !/0\.6b/i.test(tag))
                body.instructions = instructions;
            const seed = Number(params.seed ?? ai.seed ?? 42);
            if (Number.isFinite(seed))
                body.seed = Math.trunc(seed);
        }
        else {
            headers['x-bf-passthrough-extra-params'] = 'true';
            body = {
                model: tag,
                input: text,
                voice: String(params.voice || ai.voice || 'default'),
                response_format: 'wav',
                task_type: String(ai.ttsTask || 'VoiceDesign'),
                language: String(params.language || ai.language || 'Russian'),
            };
            const instructions = String(params.instructions || ai.instructions || '').trim();
            if (instructions)
                body.instructions = instructions;
            const seed = Number(params.seed ?? ai.seed ?? 42);
            if (Number.isFinite(seed))
                body.seed = Math.trunc(seed);
            const temperature = Number(params.temperature ?? ai.temperature);
            if (Number.isFinite(temperature) && temperature > 0)
                body.temperature = temperature;
            const topP = Number(params.topP ?? ai.topP);
            if (Number.isFinite(topP) && topP > 0)
                body.top_p = topP;
            const topK = Number(params.topK ?? ai.topK);
            if (Number.isFinite(topK) && topK > 0)
                body.top_k = Math.trunc(topK);
        }
        let buf;
        try {
            buf = await httpsPostBuffer(origin + '/v1/audio/speech', headers, JSON.stringify(body), 'application/json', ai, 90000);
        }
        catch (err) {
            if (isHalogen && typeof WORK?.halogenFallback?.synthesizeFallbackWav === 'function' && /ECONNREFUSED|ECONNRESET|ETIMEDOUT/i.test(String(err?.code || err?.message || ''))) {
                return WORK.halogenFallback.synthesizeFallbackWav(text);
            }
            throw err;
        }
        if (buf.length < 64 || buf.toString('latin1', 0, 4) !== 'RIFF')
            throw new Error('speak: ответ не WAV: ' + buf.toString('utf-8', 0, 160).replace(/\s+/g, ' '));
        return buf;
    },

    /**
     * Распознавание речи (capabilities `stt`): OpenAI-совместимый POST {origin}/v1/audio/transcriptions (multipart).
     * @param {object} [params]
     * @param {Buffer} params.audio Аудио (WAV 16 кГц моно — самый переносимый вход)
     * @param {string} [params.language] Код языка (ru)
     * @returns {Promise<{ text: string, model: string }>}
     */
    async transcribe(params = {}) {
        const ai = withChannelDefaults(this);
        if (!hasCap(ai, 'stt'))
            throw new Error('transcribe: у модели нет capabilities stt');
        if (isLocalDirectModel(ai) && typeof WORK?.localEngine?.transcribe === 'function')
            return WORK.localEngine.transcribe(ai, params);
        const audio = Buffer.isBuffer(params.audio) ? params.audio : null;
        if (!audio?.length)
            throw new Error('transcribe: нет аудио');
        const tag = String(params.model || ai.model || '').trim();
        if (!tag)
            throw new Error('transcribe: нет model');
        const origin = speechOrigin(params, ai, 'transcribe');
        const headers = await getAuthHeaders(ai);
        delete headers['Content-Type'];
        const isHalogen = isHalogenModel(ai) || /qwen3-asr/i.test(tag);
        const rawFilename = String(params.filename || '').trim();
        const safeFilename = rawFilename && /^[\w.\-]+$/i.test(rawFilename) ? rawFilename : 'speech.wav';
        const inferredMime = (() => {
            if (params.mimeType)
                return String(params.mimeType);
            const ext = safeFilename.split('.').pop()?.toLowerCase();
            if (ext === 'ogg' || ext === 'oga' || ext === 'opus')
                return 'audio/ogg';
            if (ext === 'mp3')
                return 'audio/mpeg';
            if (ext === 'm4a' || ext === 'mp4')
                return 'audio/mp4';
            if (ext === 'webm')
                return 'audio/webm';
            if (ext === 'flac')
                return 'audio/flac';
            return 'audio/wav';
        })();
        const parts = [
            { name: 'model', value: tag },
            { name: 'language', value: String(params.language || ai.language || 'ru').slice(0, 8) },
            { name: 'response_format', value: 'json' },
            ...(isHalogen ? [] : [{ name: 'temperature', value: '0' }]),
            ...(params.prompt ? [{ name: 'prompt', value: String(params.prompt) }] : []),
            { name: 'file', filename: safeFilename, type: inferredMime, value: audio },
        ];
        const form = buildMultipart(parts);
        let buf;
        try {
            buf = await httpsPostBuffer(origin + '/v1/audio/transcriptions', headers, form.body, form.type, ai, 90000);
        }
        catch (err) {
            if (isHalogen && params.fallbackText != null && /ECONNREFUSED|ECONNRESET|ETIMEDOUT/i.test(String(err?.code || err?.message || ''))) {
                return { text: String(params.fallbackText).trim(), model: tag, fallback: true };
            }
            throw err;
        }
        let data;
        try {
            data = JSON.parse(buf.toString('utf-8'));
        }
        catch {
            throw new Error('transcribe: ответ не JSON: ' + buf.toString('utf-8', 0, 160));
        }
        return { text: String(data?.text ?? '').trim(), model: tag };
    },

    /**
     * Векторные эмбеддинги (`POST {origin}/v1/embeddings`, например `qwen3-embedding-0.6b` или `embeddinggemma-2` на NPU).
     */
    async embed(params = {}) {
        const ai = withChannelDefaults(this);
        if (isLocalDirectModel(ai) && typeof WORK?.localEngine?.embed === 'function')
            return WORK.localEngine.embed(ai, params);
        const tag = String(params.model || ai.model || 'qwen3-embedding-0.6b').trim();
        const input = params.input ?? params.text ?? params.post ?? '';
        const origin = speechOrigin(params, ai, 'embed');
        const headers = await getAuthHeaders(ai);
        let finalModel = tag;
        if (ai.protocol === 'yandex' && finalModel && !/^(gpt|emb):\/\//i.test(finalModel)) {
            const folderId = await resolveFolderId(ai);
            if (folderId)
                finalModel = `emb://${folderId}/${finalModel}`;
        }
        const body = {
            model: finalModel,
            input: Array.isArray(input) ? input : [String(input)],
            ...(params.dimensions ? { dimensions: Number(params.dimensions) } : {}),
            ...(params.encoding_format ? { encoding_format: String(params.encoding_format) } : {}),
            ...(params.prompt_name ? { prompt_name: String(params.prompt_name) } : {}),
        };
        try {
            return await httpsPostJson(origin + '/v1/embeddings', headers, body, ai, 30000);
        }
        catch (err) {
            if ((isHalogenModel(ai) || ai.protocol === 'local') && typeof WORK?.halogenFallback?.computeFallbackEmbeddings === 'function' && /ECONNREFUSED|ECONNRESET|ETIMEDOUT/i.test(String(err?.code || err?.message || ''))) {
                return WORK.halogenFallback.computeFallbackEmbeddings(body.input, { dimensions: body.dimensions, model: tag });
            }
            throw err;
        }
    },

    /**
     * Семантический реранкинг документов (`POST {origin}/v1/rerank`, например `qwen3-reranker-0.6b` на NPU).
     */
    async rerank(params = {}) {
        const ai = withChannelDefaults(this);
        if (isLocalDirectModel(ai) && typeof WORK?.localEngine?.rerank === 'function')
            return WORK.localEngine.rerank(ai, params);
        const tag = String(params.model || ai.model || 'qwen3-reranker-0.6b').trim();
        const query = String(params.query || '').trim();
        const documents = Array.isArray(params.documents) ? params.documents : [];
        const origin = speechOrigin(params, ai, 'rerank');
        const headers = await getAuthHeaders(ai);
        const body = {
            model: tag,
            query,
            documents,
            ...(params.top_n || params.topN ? { top_n: Number(params.top_n || params.topN) } : {}),
            return_documents: params.return_documents ?? params.returnDocuments ?? true,
            ...(params.instruction ? { instruction: String(params.instruction) } : {}),
        };
        try {
            return await httpsPostJson(origin + '/v1/rerank', headers, body, ai, 30000);
        }
        catch (err) {
            if ((isHalogenModel(ai) || ai.protocol === 'local') && typeof WORK?.halogenFallback?.computeFallbackRerank === 'function' && /ECONNREFUSED|ECONNRESET|ETIMEDOUT/i.test(String(err?.code || err?.message || ''))) {
                return WORK.halogenFallback.computeFallbackRerank({
                    query,
                    documents,
                    topN: body.top_n || 0,
                    returnDocuments: body.return_documents,
                    model: tag,
                });
            }
            throw err;
        }
    },

    /**
     * Быстрые однопроходные решения System One (`POST {origin}/v1/systemone`, `decider-0.8b` / `d3-lite` на NPU).
     */
    async decide(params = {}) {
        const ai = withChannelDefaults(this);
        if (isLocalDirectModel(ai) && typeof WORK?.localEngine?.decide === 'function')
            return WORK.localEngine.decide(ai, params);
        const tag = String(params.model || ai.model || 'decider-0.8b').trim();
        const origin = speechOrigin(params, ai, 'decide');
        const headers = await getAuthHeaders(ai);
        const body = {
            model: tag,
            state: params.state ?? '',
            questions: params.questions || {},
            ...(Array.isArray(params.images) && params.images.length ? { images: params.images } : {}),
        };
        try {
            return await httpsPostJson(origin + '/v1/systemone', headers, body, ai, 15000);
        }
        catch (err) {
            if ((isHalogenModel(ai) || ai.protocol === 'local') && typeof WORK?.halogenFallback?.computeFallbackDecision === 'function' && /ECONNREFUSED|ECONNRESET|ETIMEDOUT/i.test(String(err?.code || err?.message || ''))) {
                return WORK.halogenFallback.computeFallbackDecision({
                    state: body.state,
                    questions: body.questions,
                    model: tag,
                });
            }
            throw err;
        }
    },
};

function isHalogenModel(ai) {
    const proto = String(ai?.protocol ?? ai?.DATA?.protocol ?? '').toLowerCase();
    const b = String(ai?.baseUrl ?? ai?.DATA?.baseUrl ?? '');
    const pf = String(ai?.primaryFile ?? ai?.DATA?.primaryFile ?? '').toLowerCase();
    const mod = String(ai?.modality ?? ai?.DATA?.modality ?? '').toLowerCase();
    const isGgufLlm = (pf.endsWith('.gguf') || pf === 'bubo-package.json')
        && !['image', 'video', 'music', 'tts', 'stt', 'embed', 'rerank'].includes(mod);
    if (proto === 'local' && !isGgufLlm)
        return false;
    return proto === 'halogen'
        || isGgufLlm
        || (b.includes(':8731') && !pf.endsWith('.safetensors'));
}

function isLocalDirectModel(ai) {
    const proto = String(ai?.protocol ?? ai?.DATA?.protocol ?? '').toLowerCase();
    const b = String(ai?.baseUrl ?? ai?.DATA?.baseUrl ?? '').trim();
    const isLoc = Boolean(ai?.isLocal ?? ai?.DATA?.isLocal);
    return proto === 'local'
        || (isLoc && !b && proto !== 'halogen' && !isHalogenModel(ai));
}

function speechOrigin(params, ai, who) {
    const base = String(ai.baseUrl || ai.DATA?.baseUrl || '').trim();
    if (!base)
        throw new Error(who + ': нет baseUrl у ' + (ai.short || ai.path || '?'));
    try {
        const u = new URL(base);
        const prefix = u.pathname
            .replace(/\/+$/, '')
            .replace(/\/v1\/(?:chat\/completions|audio\/(?:speech|transcriptions)|images\/generations|embeddings|rerank|systemone|models)$/i, '')
            .replace(/\/v1$/i, '');
        return u.origin + prefix;
    }
    catch {
        throw new Error(who + ': некорректный baseUrl: ' + base);
    }
}

/** multipart/form-data: поля и один файл → { body: Buffer, type }. */
export function buildMultipart(parts) {
    const boundary = '----work' + Date.now().toString(16) + Math.random().toString(16).slice(2, 10);
    const chunks = [];
    for (const p of parts) {
        let head = '--' + boundary + '\r\nContent-Disposition: form-data; name="' + p.name + '"';
        if (p.filename)
            head += '; filename="' + p.filename + '"\r\nContent-Type: ' + (p.type || 'application/octet-stream');
        chunks.push(Buffer.from(head + '\r\n\r\n'), Buffer.isBuffer(p.value) ? p.value : Buffer.from(String(p.value)), Buffer.from('\r\n'));
    }
    chunks.push(Buffer.from('--' + boundary + '--\r\n'));
    return { body: Buffer.concat(chunks), type: 'multipart/form-data; boundary=' + boundary };
}

/** POST произвольного тела по HTTP/HTTPS → Buffer ответа (WAV, JSON…). */
function httpsPostBuffer(urlStr, headers, payload, contentType, ai, timeoutMs = 60000) {
    const url = new URL(urlStr);
    const transport = transportFor(url);
    const data = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload));
    return new Promise((resolve, reject) => {
        const req = transport.request({
            hostname: url.hostname,
            port: url.port || (url.protocol === 'http:' ? 80 : 443),
            path: url.pathname + url.search,
            method: 'POST',
            agent: WORK.tls_agent?.(ai),
            headers: { Accept: '*/*', ...headers, 'Content-Type': contentType, 'Content-Length': data.length },
            timeout: timeoutMs,
        }, (res) => {
            const chunks = [];
            let size = 0;
            let overflow = false;
            // R7 (8.35): бинарный ответ (WAV) — потолок: чужой мусор не копится в памяти
            res.on('data', c => {
                if (overflow)
                    return;
                size += c.length;
                if (size > REMOTE_BODY_MAX) {
                    overflow = true;
                    chunks.length = 0;
                    req.destroy();
                    reject(new Error('ответ превысил ' + Math.round(REMOTE_BODY_MAX / 1048576) + ' МБ — обрыв'));
                    return;
                }
                chunks.push(c);
            });
            res.on('end', () => {
                if (overflow)
                    return;
                const buf = Buffer.concat(chunks);
                if (res.statusCode < 200 || res.statusCode >= 300) {
                    reject(new Error('HTTP ' + res.statusCode + ': ' + buf.toString('utf-8', 0, 200)));
                    return;
                }
                resolve(buf);
            });
        });
        req.on('timeout', () => {
            req.destroy();
            reject(new Error('timeout'));
        });
        req.on('error', reject);
        req.write(data);
        req.end();
    });
}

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

function hasCap(ai, name) {
    const c = ai?.capabilities;
    if (Array.isArray(c))
        return c.includes(name);
    return String(c || '').split(/[\s,]+/).filter(Boolean).includes(name);
}

const EFFORT_RANK = { off: 0, none: 0, low: 1, medium: 2, high: 3, xhigh: 4, max: 5 };

function parseModelEfforts(ai) {
    const raw = ai?.efforts ?? ai?.DATA?.efforts;
    if (!raw)
        return [];
    const list = Array.isArray(raw) ? raw : String(raw).split(/[\s,]+/);
    return list.map(s => String(s || '').trim()).filter(Boolean);
}

/**
 * Подобрать ближайшее допустимое для данной модели значение effort из списка её `efforts`
 * (например, для модели с `efforts: ['low', 'medium', 'xhigh']` запрос `'high'` превращается в `'xhigh'`, а `'off'` — в `'low'`).
 */
export function resolveModelEffort(effort, allowedEfforts) {
    if (effort == null || effort === '')
        return effort;
    const list = Array.isArray(allowedEfforts)
        ? allowedEfforts.map(s => String(s || '').trim()).filter(Boolean)
        : String(allowedEfforts || '').split(/[\s,]+/).map(s => s.trim()).filter(Boolean);
    if (!list.length)
        return effort;
    const norm = effort === false ? 'off' : (effort === true ? 'medium' : String(effort).trim());
    if (list.includes(norm))
        return norm;
    if ((norm === 'off' || norm === 'none') && list.includes('none'))
        return 'none';
    if ((norm === 'off' || norm === 'none') && list.includes('off'))
        return 'off';
    const targetRank = EFFORT_RANK[norm] ?? 2;
    let best = list[0];
    let bestDiff = Infinity;
    for (const item of list) {
        const r = EFFORT_RANK[item] ?? 2;
        const diff = Math.abs(r - targetRank);
        if (diff < bestDiff || (diff === bestDiff && targetRank >= 3 && r > (EFFORT_RANK[best] ?? 2))) {
            best = item;
            bestDiff = diff;
        }
    }
    return best;
}

/**
 * Передача уровня рассуждений (effort), выбранного ядром агента или моделью, в протокол провайдера.
 * Выбирает значение строго из списка `efforts`, объявленного у класса модели.
 */
function applyEffort(body, ai, options = {}) {
    // `thinking` без списка `efforts` — только признак рассуждений; управлять ими нельзя.
    const canControlEffort = hasCap(ai, 'effort') || (hasCap(ai, 'thinking') && parseModelEfforts(ai).length > 0);
    if (!canControlEffort || !('effort' in options))
        return;
    const rawEffort = options.effort;
    if (rawEffort == null || rawEffort === '')
        return;
    const allowed = parseModelEfforts(ai);
    const effort = allowed.length ? resolveModelEffort(rawEffort, allowed) : rawEffort;
    const off = effort === 'off' || effort === 'none' || effort === false;
    const native = ai.protocol === 'ollama' || /\/api\/chat\b/.test(String(ai.baseUrl || ''));
    if (native) {
        body.think = off ? false : (effort === true ? true : effort);
    }
    else if (isHalogenModel(ai)) {
        if (off) {
            body.enable_thinking = false;
            body.chat_template_kwargs = { ...(body.chat_template_kwargs || {}), enable_thinking: false };
        }
        else {
            body.reasoning_effort = effort === true ? 'medium' : effort;
            body.enable_thinking = true;
        }
        if (Number(options.maxThinkingTokens) > 0)
            body.max_thinking_tokens = Math.trunc(Number(options.maxThinkingTokens));
    }
    else {
        body.reasoning_effort = off ? 'none' : (effort === true ? 'medium' : effort);
    }
}

/**
 * Накопить arguments FC: string-чанки склеиваются, object → JSON (GigaChat).
 * @param {string} acc
 * @param {unknown} value
 * @returns {string}
 */
export function appendFunctionArgs(acc, value) {
    if (value == null || value === '')
        return acc || '';
    if (typeof value === 'object') {
        let next = '';
        try {
            next = JSON.stringify(value);
        } catch {
            return acc || '';
        }
        if (!acc)
            return next;
        try {
            const base = JSON.parse(acc);
            if (base && typeof base === 'object' && !Array.isArray(base))
                return JSON.stringify(Object.assign({}, base, value));
        } catch {}
        return next;
    }
    return (acc || '') + String(value);
}

/**
 * OpenAI/z.ai: harness `function_call: { name }` → `tool_choice` (не оставлять auto).
 * @param {{ tool_choice?: unknown, function_call?: 'auto'|'none'|{ name?: string } }} options
 * @returns {'auto'|'none'|{ type: 'function', function: { name: string } }}
 */
export function resolveOpenAiToolChoice(options = {}) {
    if (options.tool_choice != null)
        return options.tool_choice;
    const fc = options.function_call;
    if (fc === 'none')
        return 'none';
    if (fc && typeof fc === 'object' && fc.name)
        return { type: 'function', function: { name: String(fc.name) } };
    return 'auto';
}

/**
 * Разобрать накопленные arguments; мусор "[object Object]" → {}.
 * @param {string|object} acc
 * @returns {object}
 */
export function parseFunctionArgs(acc) {
    if (acc == null || acc === '')
        return {};
    if (typeof acc === 'object' && !Array.isArray(acc))
        return sanitizeParsedArgs(acc);
    const s = String(acc);
    if (s === '[object Object]')
        return {};
    try {
        return sanitizeParsedArgs(JSON.parse(s));
    } catch {
        return { raw: s };
    }
}

function sanitizeParsedArgs(parsed) {
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
        return {};
    if (parsed.raw === '[object Object]' && Object.keys(parsed).length === 1)
        return {};
    return parsed;
}

/**
 * OpenAI/z.ai tools[] из внутреннего списка functions (GigaChat-style schema).
 * @param {Array} functions
 * @returns {Array<{type:string,function:object}>}
 */
export function toOpenAiTools(functions) {
    if (!Array.isArray(functions)) return [];
    return functions.map(f => ({ type: 'function', function: f }));
}

/**
 * GigaChat FC: только name/description/parameters (без _servicePath и прочего).
 * Битые property без type → string; пустой name пропускаем.
 * @param {Array} functions
 * @returns {Array<{name:string,description:string,parameters:object}>}
 */
export function sanitizeGigaChatFunctions(functions) {
    if (!Array.isArray(functions))
        return [];
    const out = [];
    for (const fn of functions) {
        if (!fn || typeof fn !== 'object' || !fn.name)
            continue;
        const name = String(fn.name).trim();
        if (!name || !/^[\w.-]+$/.test(name))
            continue;
        let parameters = fn.parameters;
        if (!parameters || typeof parameters !== 'object' || Array.isArray(parameters))
            parameters = { type: 'object', properties: {} };
        else {
            const propsIn = parameters.properties && typeof parameters.properties === 'object'
                ? parameters.properties
                : {};
            const propsOut = {};
            for (const [key, prop] of Object.entries(propsIn)) {
                if (!key || typeof prop !== 'object' || prop == null)
                    continue;
                const type = ['string', 'number', 'integer', 'boolean', 'object', 'array'].includes(prop.type)
                    ? prop.type
                    : 'string';
                const clean = { type, description: String(prop.description || '') };
                if (type === 'object')
                    clean.properties = (prop.properties && typeof prop.properties === 'object')
                        ? prop.properties
                        : {};
                if (type === 'array')
                    clean.items = prop.items && typeof prop.items === 'object'
                        ? prop.items
                        : { type: 'string' };
                propsOut[key] = clean;
            }
            const required = Array.isArray(parameters.required)
                ? parameters.required.filter(k => k in propsOut)
                : [];
            parameters = { type: 'object', properties: propsOut };
            if (required.length)
                parameters.required = required;
        }
        out.push({
            name,
            description: String(fn.description || name).slice(0, 500),
            parameters,
        });
    }
    return out;
}

/**
 * Убрать из messages FC-пары, чьих имён нет в functions (иначе GigaChat 422).
 * Оставить только валидные пары assistant.function_call + role:function.
 * @param {Array} messages
 * @param {Array<{name?: string}>} functions
 * @returns {Array}
 */
export function sanitizeGigaChatMessages(messages, functions = []) {
    if (!Array.isArray(messages))
        return [];
    const allowed = new Set(
        (functions || []).map(f => f?.name).filter(Boolean),
    );
    const out = [];
    for (let i = 0; i < messages.length; i++) {
        const m = messages[i];
        if (!m || typeof m !== 'object')
            continue;
        if (m.role === 'assistant' && m.function_call?.name) {
            const fname = String(m.function_call.name);
            const next = messages[i + 1];
            const paired = next?.role === 'function' && String(next.name || '') === fname;
            if (!allowed.has(fname) || !paired) {
                const args = m.function_call.arguments;
                const argsStr = typeof args === 'string' ? args : JSON.stringify(args || {});
                out.push({
                    role: 'assistant',
                    content: (m.content ? String(m.content) + '\n' : '')
                        + '[function_call ' + fname + ' ' + argsStr + ']',
                });
                if (paired) {
                    out.push({
                        role: 'user',
                        content: 'Результат ' + fname + ':\n' + String(next.content ?? ''),
                    });
                    i++;
                }
                continue;
            }
            const args = m.function_call.arguments;
            out.push({
                role: 'assistant',
                content: m.content == null ? '' : String(m.content),
                function_call: {
                    name: fname,
                    arguments: (args && typeof args === 'object' && !Array.isArray(args))
                        ? args
                        : (typeof args === 'string'
                            ? (() => { try { return JSON.parse(args); } catch { return {}; } })()
                            : {}),
                },
            });
            continue;
        }
        if (m.role === 'function') {
            const fname = String(m.name || '');
            if (!allowed.has(fname)) {
                out.push({
                    role: 'user',
                    content: 'Результат ' + (fname || 'метода') + ':\n' + String(m.content ?? ''),
                });
                continue;
            }
            out.push({
                role: 'function',
                name: fname,
                content: m.content == null ? '' : String(m.content),
            });
            continue;
        }
        out.push(m);
    }
    return out;
}

/**
 * OpenAI tool_calls/role:tool → GigaChat function_call/role:function (по одному вызову на ход:
 * лишние параллельные вызовы превращаются в текст — GigaChat их не принимает).
 * @param {Array} messages
 * @returns {Array}
 */
export function toGigaChatMessages(messages) {
    if (!Array.isArray(messages))
        return [];
    const names = new Map();
    const out = [];
    for (const m of messages) {
        if (!m || typeof m !== 'object')
            continue;
        if (m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length) {
            const [first, ...rest] = m.tool_calls;
            for (const tc of m.tool_calls)
                names.set(tc.id, tc.function?.name);
            const extra = rest.map(tc => '[' + tc.function?.name + ' ' + tc.function?.arguments + ']').join('\n');
            let args = first.function?.arguments;
            try { args = typeof args === 'string' ? JSON.parse(args || '{}') : (args || {}); } catch { args = {}; }
            out.push({
                role: 'assistant',
                content: [m.content, extra].filter(Boolean).join('\n'),
                function_call: { name: first.function?.name, arguments: args },
            });
            continue;
        }
        if (m.role === 'tool') {
            out.push({ role: 'function', name: names.get(m.tool_call_id) || 'tool', content: String(m.content ?? '') });
            continue;
        }
        out.push(m);
    }
    return out;
}

/**
 * Нормализация messages для OpenAI/GLM: нет role:function, есть непустой user.
 * @param {Array} messages
 * @returns {Array}
 */
export function normalizeOpenAiMessages(messages) {
    if (!Array.isArray(messages)) return [];
    const out = [];
    let toolSeq = 0;
    for (const m of messages) {
        if (!m || typeof m !== 'object') continue;
        if (m.role === 'function') {
            const id = m.tool_call_id || ('call_' + (m.name || 'fn') + '_' + (toolSeq++));
            const prev = out[out.length - 1];
            if (prev?.role === 'assistant' && prev.function_call && !prev.tool_calls) {
                const fc = prev.function_call;
                const args = typeof fc.arguments === 'string'
                    ? fc.arguments
                    : JSON.stringify(fc.arguments || {});
                prev.tool_calls = [{
                    id,
                    type: 'function',
                    function: { name: fc.name || m.name || 'unknown', arguments: args },
                }];
                delete prev.function_call;
                if (prev.content === '')
                    prev.content = null;
            }
            out.push({
                role: 'tool',
                tool_call_id: id,
                content: m.content == null ? '' : String(m.content),
            });
            continue;
        }
        out.push({ ...m });
    }
    const hasUser = out.some(m => m.role === 'user' && String(m.content || '').trim());
    if (!hasUser)
        out.push({ role: 'user', content: 'Продолжай.' });
    return out;
}

// ── Anthropic Messages API (protocol: 'anthropic') ─────────────────────────────
// Нативный формат: system-блоки, tool_use/tool_result, input_json_delta, thinking с подписью, cache_control.
// Чистые функции (без импортов — класс загружается как data: URL): покрыты tests/anthropic.test.js.

export const ANTHROPIC_VERSION = '2023-06-01';
/** Начало служебного сообщения с изменчивой частью среды (agent/loop.js VOLATILE_HEAD; тест держит их в синхроне). */
export const ANTHROPIC_VOLATILE_PREFIX = '[Служебный контекст среды';
const ANTHROPIC_EFFORT_BUDGET = { low: 2048, medium: 8192, high: 16384, xhigh: 32768, max: 49152 };
const EPHEMERAL = { type: 'ephemeral' };

/** baseUrl → адрес Messages API: хост, …/v1 или …/v1/messages (суффикс …/chat/completions заменяется). */
export function anthropicUrl(baseUrl) {
    const u = new URL(String(baseUrl || ''));
    let p = u.pathname.replace(/\/+$/, '');
    if (/\/chat\/completions$/.test(p))
        p = p.replace(/\/chat\/completions$/, '/messages');
    else if (!/\/messages$/.test(p))
        p += /\/v1$/.test(p) ? '/messages' : '/v1/messages';
    u.pathname = p;
    return u.toString();
}

/** OpenAI tools[] → Anthropic tools[]; cache_control на последнем (кэш всего блока инструментов). */
export function toAnthropicTools(tools, { cache = true } = {}) {
    if (!Array.isArray(tools) || !tools.length)
        return undefined;
    const out = tools.map(t => {
        const f = t.function || t;
        const schema = f.parameters && typeof f.parameters === 'object' ? f.parameters : { type: 'object', properties: {} };
        return { name: String(f.name), description: String(f.description || f.name), input_schema: schema };
    });
    if (cache)
        out[out.length - 1].cache_control = EPHEMERAL;
    return out;
}

function anthropicContentBlocks(content) {
    const parts = Array.isArray(content) ? content : [content];
    const out = [];
    for (const p of parts) {
        if (p == null)
            continue;
        if (typeof p === 'string') {
            if (p.trim())
                out.push({ type: 'text', text: p });
            continue;
        }
        if (p.type === 'text' || typeof p.text === 'string') {
            if (String(p.text || '').trim())
                out.push({ type: 'text', text: String(p.text) });
        }
        else if (p.type === 'image_url' || p.image_url) {
            const url = String(p.image_url?.url ?? p.image_url ?? '');
            const m = url.match(/^data:([^;,]+);base64,(.*)$/s);
            if (m)
                out.push({ type: 'image', source: { type: 'base64', media_type: m[1], data: m[2] } });
            else if (/^https?:\/\//i.test(url))
                out.push({ type: 'image', source: { type: 'url', url } });
        }
    }
    return out;
}

function parseToolInput(args) {
    if (args && typeof args === 'object' && !Array.isArray(args))
        return args;
    try {
        const v = JSON.parse(String(args || '{}'));
        return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
    }
    catch {
        return {};
    }
}

/**
 * OpenAI-сообщения (как их собирает цикл агента) → { system: [блоки], messages }.
 *  - все system → блоки system; cache_control на последнем;
 *  - tool-результаты подряд → ОДНО user-сообщение (tool_result первыми), за ним — остальные блоки того же хода;
 *  - соседние сообщения одной роли склеиваются; первое сообщение — user;
 *  - блоки размышлений (неперечисляемое msg.thinking_blocks) — только при включённом thinking;
 *  - точка кэша истории — последний блок ДО изменчивого служебного сообщения (оно меняется каждый ход:
 *    кэш на нём писался бы впустую). Всего точек кэша не больше трёх (инструменты, system, история).
 */
export function toAnthropicMessages(messages, { thinking = false, cache = true } = {}) {
    const system = [];
    const out = [];
    const tail = new Set();
    const push = (role, blocks, isTail) => {
        if (!blocks.length)
            return;
        if (isTail)
            for (const b of blocks)
                tail.add(b);
        const last = out[out.length - 1];
        if (last && last.role === role)
            last.content.push(...blocks);
        else
            out.push({ role, content: [...blocks] });
    };
    for (const m of Array.isArray(messages) ? messages : []) {
        if (!m || typeof m !== 'object')
            continue;
        if (m.role === 'system') {
            system.push(...anthropicContentBlocks(m.content));
        }
        else if (m.role === 'user') {
            const isTail = typeof m.content === 'string' && m.content.startsWith(ANTHROPIC_VOLATILE_PREFIX);
            push('user', anthropicContentBlocks(m.content), isTail);
        }
        else if (m.role === 'assistant') {
            const blocks = [];
            if (thinking && Array.isArray(m.thinking_blocks))
                blocks.push(...m.thinking_blocks);
            blocks.push(...anthropicContentBlocks(m.content));
            for (const tc of Array.isArray(m.tool_calls) ? m.tool_calls : [])
                blocks.push({ type: 'tool_use', id: String(tc.id), name: String(tc.function?.name || tc.name), input: parseToolInput(tc.function?.arguments ?? tc.arguments) });
            push('assistant', blocks, false);
        }
        else if (m.role === 'tool') {
            const text = String(m.content ?? '');
            const block = { type: 'tool_result', tool_use_id: String(m.tool_call_id) };
            if (text)
                block.content = text;
            if (/^(<untrusted[^>]*>\s*)?Ошибка:/.test(text))
                block.is_error = true;
            push('user', [block], false);
        }
    }
    // tool_result должны идти первыми в user-сообщении (за ними — текст/картинки того же хода)
    for (const m of out)
        if (m.role === 'user')
            m.content = [...m.content.filter(b => b.type === 'tool_result'), ...m.content.filter(b => b.type !== 'tool_result')];
    if (!out.length || out[0].role !== 'user')
        out.unshift({ role: 'user', content: [{ type: 'text', text: 'Продолжай.' }] });
    const systemOut = system.length ? system : undefined;
    if (cache) {
        if (systemOut)
            systemOut[systemOut.length - 1].cache_control = EPHEMERAL;
        // последний блок истории, который не относится к изменчивому хвосту
        done: for (let i = out.length - 1; i >= 0; i--)
            for (let j = out[i].content.length - 1; j >= 0; j--) {
                const b = out[i].content[j];
                if (tail.has(b) || b.type === 'thinking' || b.type === 'redacted_thinking')
                    continue;
                b.cache_control = EPHEMERAL;
                break done;
            }
    }
    return { system: systemOut, messages: out };
}

/** Тело запроса Messages API из параметров streamChat (OpenAI-стиль: messages, tools, maxOutput, effort, stop…). */
export function buildAnthropicRequest(ai, options = {}, tools = null) {
    const cache = ai.promptCache !== false;
    const cap = Number(options.maxOutput);
    const maxTokens = Number.isFinite(cap) && cap > 0 ? cap : (Number(ai.maxOutput) > 0 ? Number(ai.maxOutput) : 8192);
    // effort → thinking.budget_tokens (минимум 1024, строго меньше max_tokens)
    let thinking = null;
    const effort = options.effort;
    if (hasCap(ai, 'effort') && effort != null && effort !== '' && effort !== 'off' && effort !== false) {
        const want = ANTHROPIC_EFFORT_BUDGET[effort] ?? (effort === true ? ANTHROPIC_EFFORT_BUDGET.medium : (Number(effort) >= 1024 ? Number(effort) : 0));
        const budget = Math.min(want, maxTokens - 1024);
        if (budget >= 1024)
            thinking = { type: 'enabled', budget_tokens: budget };
    }
    const conv = toAnthropicMessages(options.messages || [], { thinking: !!thinking, cache });
    const body = { model: options.model || ai.model || '', max_tokens: maxTokens, stream: true, messages: conv.messages };
    if (conv.system)
        body.system = conv.system;
    if (thinking)
        body.thinking = thinking;
    else
        body.temperature = options.temperature ?? 0.7;
    if (options.stop)
        body.stop_sequences = Array.isArray(options.stop) ? options.stop : [options.stop];
    const anthropicTools = toAnthropicTools(tools, { cache });
    if (anthropicTools) {
        body.tools = anthropicTools;
        const choice = resolveOpenAiToolChoice(options);
        let tc;
        if (choice === 'none')
            tc = { type: 'none' };
        else if (choice === 'required')
            tc = { type: 'any' };
        else if (choice && typeof choice === 'object' && choice.function?.name)
            tc = { type: 'tool', name: String(choice.function.name) };
        else
            tc = { type: 'auto' };
        // с thinking разрешены только auto/none
        if (thinking && (tc.type === 'any' || tc.type === 'tool'))
            tc = { type: 'auto' };
        if (options.parallel_tool_calls === false && tc.type !== 'none')
            tc.disable_parallel_tool_use = true;
        body.tool_choice = tc;
    }
    return body;
}

const ANTHROPIC_STOP = { end_turn: 'stop', stop_sequence: 'stop', tool_use: 'tool_calls', max_tokens: 'length', model_context_window_exceeded: 'context_length', refusal: 'content_filter' };

/**
 * Разбор SSE-событий Messages API в события адаптера (строки текста, reasoning, thinking_blocks, tool_calls, usage, finish).
 * feed(event) вызывается на каждое событие и возвращает готовые куски; end() — итоговые (по концу потока).
 */
export function createAnthropicParser(model = '') {
    const blocks = [];
    const usage = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
    const tStart = Date.now();
    let tFirstToken = 0;
    let lastToolProgressAt = 0;
    let stop = null;
    let done = false;
    const takeUsage = u => {
        if (!u)
            return;
        if (u.input_tokens != null) usage.input = Number(u.input_tokens) || 0;
        if (u.cache_read_input_tokens != null) usage.cacheRead = Number(u.cache_read_input_tokens) || 0;
        if (u.cache_creation_input_tokens != null) usage.cacheWrite = Number(u.cache_creation_input_tokens) || 0;
        if (u.output_tokens != null) usage.output = Number(u.output_tokens) || 0;
    };
    return {
        feed(ev) {
            const out = [];
            switch (ev?.type) {
                case 'message_start':
                    takeUsage(ev.message?.usage);
                    break;
                case 'content_block_start': {
                    const cb = ev.content_block || {};
                    blocks[ev.index] = { type: cb.type, id: cb.id, name: cb.name, args: '', thinking: cb.thinking || '', signature: cb.signature || '', data: cb.data };
                    if (cb.type === 'text' && cb.text) {
                        tFirstToken ||= Date.now();
                        out.push(String(cb.text));
                    }
                    else if (cb.type === 'tool_use' && cb.name) {
                        tFirstToken ||= Date.now();
                        lastToolProgressAt = Date.now();
                        out.push({ type: 'tool_progress', index: ev.index, name: cb.name, target: '', chars: 0 });
                    }
                    break;
                }
                case 'content_block_delta': {
                    const d = ev.delta || {};
                    const b = blocks[ev.index] ??= { type: d.type === 'input_json_delta' ? 'tool_use' : 'text', args: '', thinking: '', signature: '' };
                    if (d.type === 'text_delta' && d.text) {
                        tFirstToken ||= Date.now();
                        out.push(String(d.text));
                    }
                    else if (d.type === 'input_json_delta') {
                        tFirstToken ||= Date.now();
                        b.args += d.partial_json || '';
                        const now = Date.now();
                        if (b.name && now - lastToolProgressAt >= 200) {
                            lastToolProgressAt = now;
                            out.push({ type: 'tool_progress', index: ev.index, name: b.name, target: extractToolTarget(b.args), chars: b.args.length });
                        }
                    }
                    else if (d.type === 'thinking_delta' && d.thinking) {
                        tFirstToken ||= Date.now();
                        b.thinking += d.thinking;
                        out.push({ type: 'reasoning', content: String(d.thinking) });
                    }
                    else if (d.type === 'signature_delta')
                        b.signature += d.signature || '';
                    break;
                }
                case 'message_delta':
                    stop = ev.delta?.stop_reason ?? stop;
                    takeUsage(ev.usage);
                    break;
                case 'message_stop':
                    done = true;
                    break;
                case 'error':
                    throw new Error('LLM ' + model + ': ' + (ev.error?.message || JSON.stringify(ev.error || ev)));
            }
            return out;
        },
        end() {
            const out = [];
            const present = blocks.map((b, index) => ({ b, index })).filter(x => x.b);
            const thinking = present.map(x => x.b).filter(b => (b.type === 'thinking' && b.signature) || b.type === 'redacted_thinking')
                .map(b => b.type === 'thinking' ? { type: 'thinking', thinking: b.thinking, signature: b.signature } : { type: 'redacted_thinking', data: b.data });
            if (thinking.length)
                out.push({ type: 'thinking_blocks', blocks: thinking });
            const calls = present.filter(x => x.b.type === 'tool_use' && x.b.name)
                .map(x => ({ id: x.b.id, name: x.b.name, arguments: parseFunctionArgs(x.b.args) }));
            if (calls.length)
                out.push({ type: 'tool_calls', calls });
            const prompt = usage.input + usage.cacheRead + usage.cacheWrite;
            const now = Date.now();
            const ttftMs = tFirstToken ? Math.max(1, tFirstToken - tStart) : Math.max(1, now - tStart);
            const decodeMs = tFirstToken ? Math.max(1, now - tFirstToken) : ttftMs;
            const tokPerSec = usage.output > 0 && decodeMs > 0 ? +((usage.output * 1000) / decodeMs).toFixed(1) : 0;
            out.push({
                type: 'usage', prompt_tokens: prompt, completion_tokens: usage.output, total_tokens: prompt + usage.output,
                cached_tokens: usage.cacheRead, cache_creation_tokens: usage.cacheWrite,
                ttftMs, decodeMs, ...(tokPerSec > 0 ? { tokPerSec } : {}),
            });
            out.push({ type: 'finish', reason: stop ? (ANTHROPIC_STOP[stop] || stop) : null, done });
            return out;
        },
    };
}

function extractToolTarget(rawArgs) {
    const s = String(rawArgs || '');
    const m = /"(?:path|filePath|file|target|command|cmd|query|url|name)"\s*:\s*"((?:[^"\\]|\\.)*)/i.exec(s);
    if (!m)
        return '';
    return m[1].replace(/\\"/g, '"').replace(/\\\\/g, '\\').slice(0, 80);
}

/** SSE-поток Messages API (res — ответ HTTP) → события адаптера. Строки `event:` не нужны: тип есть в каждом data. */
async function* anthropicStream(res, model) {
    const parser = createAnthropicParser(model);
    const decoder = new TextDecoder('utf-8');
    let buf = '';
    const line = function* (raw) {
        const l = raw.trim();
        if (!l.startsWith('data:'))
            return;
        const s = l.slice(5).trim();
        if (!s || s === '[DONE]')
            return;
        let json;
        try {
            json = JSON.parse(s);
        }
        catch {
            return; // keep-alive/мусор
        }
        yield* parser.feed(json);
    };
    for await (const chunk of res) {
        buf += typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true });
        // F28: чужой поток без переводов строк не копится в памяти бесконечно
        if (buf.length > SSE_LINE_MAX)
            throw new Error('LLM ' + model + ': строка потока превысила ' + Math.round(SSE_LINE_MAX / 1048576) + ' МБ — обрыв');
        const lines = buf.split('\n');
        buf = lines.pop();
        for (const l of lines)
            yield* line(l);
    }
    if (buf.trim())
        yield* line(buf);
    yield* parser.end();
}

const CHANNEL_INHERIT_KEYS = new Set([
    'protocol', 'baseUrl', 'authUrl', 'scope', 'folderId', 'apiKey', 'token', 'anthropicBeta',
]);

function supportsFunctionCalling(ai) {
    if (!ai)
        return false;
    if (ai.functionCalling === true || ai.DATA?.functionCalling === true)
        return true;
    const rawCaps = ai.capabilities ?? ai.DATA?.capabilities;
    const caps = (Array.isArray(rawCaps) ? rawCaps : String(rawCaps || '').split(/[\s,]+/))
        .map(c => String(c || '').trim().toLowerCase())
        .filter(Boolean);
    return caps.includes('functions') || caps.includes('tools');
}

function withChannelDefaults(rawAi) {
    if (!rawAi || typeof rawAi !== 'object')
        return rawAi;
    const parent = rawAi.$parent;
    if (!parent || parent === rawAi)
        return rawAi;
    const perModelChannel = Boolean(parent.perModelChannel ?? parent.DATA?.perModelChannel);
    const parentIsProvider = parent.type === '$provider'
        || Boolean(parent.DATA?.baseUrl || parent.baseUrl || parent.DATA?.protocol || parent.protocol);
    const resolveChannelValue = (target, prop) => {
        const val = Reflect.get(target, prop);
        if (perModelChannel || !parentIsProvider) {
            if (val !== undefined && val !== null && val !== '')
                return val;
            return parent[prop] ?? parent.DATA?.[prop];
        }
        const pVal = parent[prop] ?? parent.DATA?.[prop];
        if (pVal !== undefined && pVal !== null && pVal !== '')
            return pVal;
        return val;
    };
    return new Proxy(rawAi, {
        get(target, prop) {
            if (prop === 'DATA') {
                const rawData = Reflect.get(target, 'DATA');
                if (!rawData || typeof rawData !== 'object')
                    return rawData;
                return new Proxy(rawData, {
                    get(dataTarget, dataProp) {
                        if (CHANNEL_INHERIT_KEYS.has(dataProp))
                            return resolveChannelValue(dataTarget, dataProp);
                        return Reflect.get(dataTarget, dataProp);
                    },
                });
            }
            if (CHANNEL_INHERIT_KEYS.has(prop))
                return resolveChannelValue(target, prop);
            const val = Reflect.get(target, prop);
            if (typeof val === 'function')
                return val.bind(target);
            return val;
        },
        set(target, prop, value) {
            return Reflect.set(target, prop, value);
        },
    });
}

async function getAuthHeaders(ai) {
    const headers = { 'Content-Type': 'application/json' };
    switch (ai.protocol) {
        case 'gigachat': {
            if (!ai.accessToken || ai.accessToken.expires_at <= Date.now())
                ai.accessToken = await gigachatAuth(ai);
            headers['Authorization'] = 'Bearer ' + ai.accessToken.access_token;
            break;
        }
        case 'anthropic': {
            headers['x-api-key'] = await resolveKey(ai, ai.apiKey, 'apiKey');
            headers['anthropic-version'] = ANTHROPIC_VERSION;
            if (ai.anthropicBeta)
                headers['anthropic-beta'] = String(ai.anthropicBeta);
            break;
        }
        case 'yandex': {
            let key = '';
            try {
                key = await resolveKey(ai, ai.apiKey || 'secret:yandex.json', 'apiKey');
            }
            catch (e) {
                if (!process.env.YANDEX_API_KEY)
                    throw e;
            }
            if (!key)
                key = String(process.env.YANDEX_API_KEY || '').trim();
            if (!key)
                throw new Error('Yandex AI: не задан API-ключ — откройте /MODELS/Yandex для настройки ключа или задайте YANDEX_API_KEY');
            headers['Authorization'] = key.startsWith('t1.') ? ('Bearer ' + key) : ('Api-Key ' + key);
            const folderId = await resolveFolderId(ai);
            if (folderId)
                headers['x-folder-id'] = folderId;
            break;
        }
        case 'openai':
        default: {
            let key = await resolveKey(ai, ai.apiKey, 'apiKey');
            if (!key && ai.token)
                key = await resolveKey(ai, ai.token, 'token');
            if (key)
                headers['Authorization'] = 'Bearer ' + key;
        }
    }
    return headers;
}

async function resolveFolderId(ai) {
    const raw = String(ai?.folderId ?? ai?.DATA?.folderId ?? '').trim();
    if (raw && !/^secret:/i.test(raw) && !/^env:/i.test(raw))
        return raw;
    if (/^env:/i.test(raw))
        return String(process.env[raw.slice(4).trim()] || '').trim();
    const filename = /^secret:/i.test(raw) ? raw.slice(7).trim() : 'yandex.json';
    let cur = ai;
    for (let i = 0; i < 6 && cur; i++) {
        if (typeof cur.read_secret === 'function') {
            try {
                const clsSec = await cur.read_secret({ filename: 'class.js' });
                if (clsSec?.folderId)
                    return String(clsSec.folderId).trim();
            }
            catch { /* выше по дереву */ }
            try {
                const data = await cur.read_secret({ filename });
                if (data?.folderId)
                    return String(data.folderId).trim();
            }
            catch { /* выше по дереву */ }
        }
        cur = cur.$parent ?? cur.parent;
    }
    return String(process.env.YANDEX_FOLDER_ID || '').trim();
}

/**
 * Значение ключа: литерал | `env:ИМЯ` (process.env) | `secret:ФАЙЛ` или `#system/class.js`
 * (у модели, затем вверх по родителям — провайдер, корень). В файле — value|apiKey|token|key.
 * @param {object} ai модель
 * @param {string} raw значение поля
 * @param {string} [fieldHint] предпочтительное имя поля в `#system/class.js`
 * @returns {Promise<string>}
 */
export async function resolveKey(ai, raw, fieldHint = '') {
    const s = String(raw ?? '').trim();
    if (/^env:/i.test(s))
        return String(process.env[s.slice(4).trim()] || '');
    if (s && !/^secret:/i.test(s))
        return s;

    const extract = (data) => {
        if (typeof data === 'string')
            return data;
        if (!data || typeof data !== 'object')
            return '';
        if (fieldHint && data[fieldHint])
            return data[fieldHint];
        return data.value ?? data.apiKey ?? data.token ?? data.key ?? '';
    };

    // 1. Сначала единый #system/class.js (сохранение через «Система → Свойства») —
    // для модели внутри $provider приоритетно читаем #system/class.js самого провайдера.
    const parent = ai?.$parent ?? ai?.parent;
    const chain = [];
    if (parent && parent !== ai && parent.type === '$provider') {
        chain.push(parent);
        let up = parent.$parent ?? parent.parent;
        for (let i = 0; i < 5 && up; i++) {
            chain.push(up);
            up = up.$parent ?? up.parent;
        }
        chain.push(ai);
    }
    else {
        let cur = ai;
        for (let i = 0; i < 6 && cur; i++) {
            chain.push(cur);
            cur = cur.$parent ?? cur.parent;
        }
    }
    for (const node of chain) {
        if (typeof node?.read_secret === 'function') {
            try {
                const clsSec = await node.read_secret({ filename: 'class.js' });
                const v = extract(clsSec);
                if (v)
                    return String(v);
            }
            catch { /* выше по дереву */ }
        }
    }

    if (!s)
        return '';

    // 2. Fallback: явный файл secret:<filename>
    const filename = s.slice(7).trim();
    for (const node of chain) {
        if (typeof node?.read_secret === 'function') {
            try {
                const data = await node.read_secret({ filename });
                const v = extract(data);
                if (v)
                    return String(v);
            }
            catch { /* выше по дереву */ }
        }
    }
    throw new Error('ключ модели: нет секрета ' + filename + ' (#secret/' + filename + ' у модели или провайдера)');
}

/** POST JSON по HTTP/HTTPS (generateImage). timeoutMs — долгая генерация картинки. */
function httpsPostJson(urlStr, headers, body, ai, timeoutMs = 60000) {
    const url = new URL(urlStr);
    const transport = transportFor(url);
    const payload = JSON.stringify(body || {});
    return new Promise((resolve, reject) => {
        const req = transport.request({
            hostname: url.hostname,
            port: url.port || (url.protocol === 'http:' ? 80 : 443),
            path: url.pathname + url.search,
            method: 'POST',
            agent: WORK.tls_agent?.(ai),
            headers: { Accept: 'application/json', ...headers, 'Content-Length': Buffer.byteLength(payload) },
            timeout: timeoutMs,
        }, (res) => {
            // F28: тело ответа — с потолком (картинки b64 — мегабайты, влезают; чужие гигабайты — нет)
            const chunks = [];
            let size = 0;
            res.on('data', c => {
                size += c.length;
                if (size > JSON_BODY_MAX) {
                    res.destroy();
                    return;
                }
                chunks.push(c);
            });
            res.on('error', () => reject(new Error('HTTP ' + res.statusCode + ': тело ответа больше '
                + Math.round(JSON_BODY_MAX / 1048576) + ' МБ (или соединение оборвано)')));
            // destroy() без ошибки не всегда даёт 'error'/'end' — 'close' приходит всегда
            res.on('close', () => {
                if (size > JSON_BODY_MAX)
                    reject(new Error('HTTP ' + res.statusCode + ': тело ответа больше '
                        + Math.round(JSON_BODY_MAX / 1048576) + ' МБ'));
            });
            res.on('end', () => {
                // F28: даже если 'end' пришёл после destroy — переполненное тело не парсим
                if (size > JSON_BODY_MAX) {
                    reject(new Error('HTTP ' + res.statusCode + ': тело ответа больше '
                        + Math.round(JSON_BODY_MAX / 1048576) + ' МБ'));
                    return;
                }
                const text = Buffer.concat(chunks).toString('utf-8');
                if (res.statusCode < 200 || res.statusCode >= 300) {
                    reject(new Error('HTTP ' + res.statusCode + ': ' + text.slice(0, 160)));
                    return;
                }
                try {
                    resolve(JSON.parse(text));
                }
                catch (e) {
                    reject(new Error('JSON: ' + e.message));
                }
            });
        });
        req.on('timeout', () => {
            req.destroy();
            reject(new Error('timeout'));
        });
        req.on('error', reject);
        req.write(payload);
        req.end();
    });
}

/**
 * HTTP/HTTPS-транспорт: локальные endpoint'ы (Ollama http://127.0.0.1:11434) —
 * через WORK.http, облачные API — через WORK.https.
 * До этого здесь был только WORK.https: любой http-baseUrl (локальный сервер
 * модели) падал с `SSL wrong version number`.
 * @param {URL} url
 * @returns {object} node:http или node:https
 */
function transportFor(url) {
    if (String(url.protocol || '').toLowerCase() === 'http:') {
        if (WORK.http)
            return WORK.http;
        throw new Error('локальный http-endpoint недоступен: нет WORK.http (' + url.href + ')');
    }
    return WORK.https;
}

/** Ответ Ollama /api/generate или OpenAI /v1/images/generations → { mime, base64 }. */
function pickGeneratedImage(data) {
    if (!data || typeof data !== 'object')
        return null;
    const raws = [];
    if (typeof data.image === 'string')
        raws.push(data.image);
    if (Array.isArray(data.images))
        raws.push(...data.images.filter(x => typeof x === 'string'));
    if (typeof data.b64_json === 'string')
        raws.push(data.b64_json);
    if (Array.isArray(data.data)) {
        for (const row of data.data) {
            if (row?.b64_json)
                raws.push(row.b64_json);
            else if (row?.b64)
                raws.push(row.b64);
        }
    }
    const raw = raws.find(s => s && String(s).length > 80);
    if (!raw)
        return null;
    let b64 = String(raw).replace(/\s/g, '');
    let mime = 'image/png';
    const dataUrl = b64.match(/^data:(image\/[a-z0-9.+-]+);base64,(.+)$/i);
    if (dataUrl) {
        mime = dataUrl[1];
        b64 = dataUrl[2];
    }
    else if (b64.startsWith('/9j/'))
        mime = 'image/jpeg';
    else if (b64.startsWith('iVBORw0KGgo'))
        mime = 'image/png';
    return { mime, base64: b64 };
}

/** GET JSON по HTTP/HTTPS (list_remote и т.п.). */
function httpsGetJson(urlStr, headers, ai) {
    const url = new URL(urlStr);
    const transport = transportFor(url);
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
            // R7 (8.35): JSON-ответ — потолок (как generateImage): чужой мусор не копится в памяти
            res.on('data', c => {
                if (overflow)
                    return;
                size += c.length;
                if (size > JSON_BODY_MAX) {
                    overflow = true;
                    chunks.length = 0;
                    req.destroy();
                    reject(new Error('JSON-ответ превысил ' + Math.round(JSON_BODY_MAX / 1048576) + ' МБ — обрыв'));
                    return;
                }
                chunks.push(c);
            });
            res.on('end', () => {
                if (overflow)
                    return;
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
        req.on('timeout', () => {
            req.destroy();
            reject(new Error('timeout'));
        });
        req.on('error', reject);
        req.end();
    });
}

/** Ollama /api/tags → models[].name; OpenAI /v1/models → data[].id */
function normalizeRemoteModelIds(data) {
    if (!data || typeof data !== 'object')
        return [];
    if (Array.isArray(data.models))
        return data.models.map(m => String(m?.name || m?.model || '').trim()).filter(Boolean);
    if (Array.isArray(data.data))
        return data.data.map(m => String(m?.id || m?.name || '').trim()).filter(Boolean);
    if (Array.isArray(data))
        return data.map(m => String(typeof m === 'string' ? m : (m?.id || m?.name || '')).trim()).filter(Boolean);
    return [];
}

/** Authorization key GigaChat: поле token модели (литерал | env: | secret:), запасной — env GIGACHAT_KEY. */
export async function gigachatToken(ai) {
    try {
        const token = await resolveKey(ai, ai.token, 'token');
        if (token)
            return token;
    }
    catch (e) {
        if (!process.env.GIGACHAT_KEY)
            throw e;
    }
    const fallback = String(process.env.GIGACHAT_KEY || '').trim();
    if (!fallback)
        throw new Error('GigaChat: не задан ключ — настройте токен в свойствах провайдера или задайте env GIGACHAT_KEY');
    return fallback;
}

async function gigachatAuth(ai) {
    const url = new URL(ai.authUrl);
    const token = await gigachatToken(ai);
    return new Promise((resolve, reject) => {
        const req = WORK.https.request({
            hostname: url.hostname,
            port: url.port || 9443,
            path: url.pathname,
            method: 'POST',
            agent: WORK.tls_agent?.(ai),
            headers: {
                'Content-Type': 'application/x-www-form-urlencoded',
                'Accept': 'application/json',
                'RqUID': crypto.randomUUID(),
                'Authorization': 'Bearer ' + token,
            },
        }, (res) => {
            const chunks = [];
            let size = 0;
            let overflow = false;
            // R7 (8.35): ответ auth — JSON-потолок: чужой мусор не копится в памяти
            res.on('data', c => {
                if (overflow)
                    return;
                size += c.length;
                if (size > JSON_BODY_MAX) {
                    overflow = true;
                    chunks.length = 0;
                    req.destroy();
                    reject(new Error('GigaChat auth: ответ превысил ' + Math.round(JSON_BODY_MAX / 1048576) + ' МБ — обрыв'));
                    return;
                }
                chunks.push(c);
            });
            res.on('end', () => {
                if (overflow)
                    return;
                const body = Buffer.concat(chunks).toString('utf-8');
                if (res.statusCode >= 400)
                    console.warn('[gigachat-auth] error:', res.statusCode, body.slice(0, 200));
                try {
                    resolve(JSON.parse(body));
                }
                catch (e) {
                    reject(new Error('GigaChat auth parse error: ' + e.message));
                }
            });
        });
        req.on('error', reject);
        req.write('scope=' + (ai.scope || 'GIGACHAT_API_PERS'));
        req.end();
    });
}

