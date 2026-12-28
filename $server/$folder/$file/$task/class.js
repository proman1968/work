/**
 * $task — сессия агента (JSON, версия 2): тонкий хост над ядром sources/modules/agent/session.js.
 * Лента, цикл, инструменты, разрешения — в ядре; здесь — API файла для UI и REST.
 *
 * Методы (UI: $item.fetch(method, params)):
 *   prompt({ prompt, attachments, mode, model })   — реплика человека / ответ на вопрос / «продолжить» (пусто)
 *   approve({ call, accept, always, content, values }) — подтверждение вызова или ответ формой
 *   unqueue({ id })                                — убрать реплику из очереди (отправлена во время работы)
 *   stop()                                         — стоп
 *   revert({ id, dry?, files? })                   — откат ленты к реплике → { prompt, attachments }; dry — только список изменённых агентом файлов;
 *                                                    files — заодно вернуть эти файлы → { files: { reverted, skipped } }
 *   configure({ model, effort, mode })             — настройки
 *   compact()                                      — сжать контекст
 *   state()                                        — тело + running
 *   voice_config() / voice_speak({ text }) / voice_transcribe(WAV) — голосовой режим (см. sources/modules/agent/voice.js)
 */
/** Кэш label/title задачи на узле: { mtime, title } — чтобы info() не читал тело каждый раз. */
const _taskLabelCache = new WeakMap();

export default {
    icon: 'bootstrap:robot',
    label: 'Задачи',
    contentType: 'application/json',
    point: true,
    METADATA: {},

    /**
     * Человеко-читаемый label узла .task = title задачи (канон: снаружи — читаемый label узла).
     * Имя файла `<time>.<uid>.task` остаётся только адресом (id/href), не лейблом.
     * Фолбэк при пустом title — «Задача от <дата>» (без UID). Инв. 12: .task-специфика в древесном слое.
     */
    async info(p = {}) {
        // class.js-методы сливаются как собственные свойства экземпляра, super недоступен —
        // базовый info ядра ($file) берём из прототипа.
        let proto = Object.getPrototypeOf(this);
        while (proto && !Object.prototype.hasOwnProperty.call(proto, 'info'))
            proto = Object.getPrototypeOf(proto);
        const out = proto ? await proto.info.call(this, p) : {};
        if (out && typeof out === 'object') {
            const title = await this._taskLabel();
            out.label = title;
            out.title = title;
        }
        return out;
    },

    /**
     * Title задачи с кэшем по mtime файла: info() вызывается на каждый узел дерева/закладок,
     * читать тело (мегабайты ленты) каждый раз — лишняя дисковая нагрузка при сотнях .task.
     * Кэш живёт на экземпляре узла и инвалидируется сменой mtime (set_task_title пишет тело
     * на диск). Пока задача работает, кэш не используем: title меняется в памяти до записи.
     */
    async _taskLabel() {
        const core = await WORK_AGENT();
        const running = Boolean(core.isRunning?.(this));
        const mtime = Number(this.stat?.mtimeMs) || 0;
        const cache = _taskLabelCache.get(this);
        if (!running && cache && cache.mtime === mtime)
            return cache.title;
        let title = '';
        try {
            const body = await core.getBody(this);
            title = String(body?.title || body?.name || '').trim();
        } catch { /* тела ещё нет */ }
        if (!title) {
            const parsed = this.constructor.parseDatedFileName?.(this.id);
            title = parsed ? `Задача от ${parsed.dateStr}` : 'Задача';
        }
        if (!running)
            _taskLabelCache.set(this, { mtime, title });
        return title;
    },

    async prompt(params = {}) {
        await this._ensureVoiceModelsFresh();
        const core = await WORK_AGENT();
        let p = params;
        if (typeof p.post === 'string') {
            try { p = { ...JSON.parse(p.post), ...p }; } catch { /* ignore */ }
        }
        else if (p.post && typeof p.post === 'object') {
            p = { ...p.post, ...p };
        }
        const isInterrupt = p.interrupt === true || p.interrupt === 'true';
        if (isInterrupt && core.isRunning(this) && typeof core.interrupt !== 'function') {
            await core.stop(this, params);
            const body = await core.getBody(this);
            const spokenText = typeof p.spokenText === 'string' ? p.spokenText.trim() : '';
            const lastAsst = [...(body.items || [])].reverse().find(i => i.type === 'assistant' && !i.error);
            if (lastAsst) {
                if (spokenText) {
                    lastAsst.fullContent ??= lastAsst.content;
                    lastAsst.content = spokenText;
                }
                lastAsst.interrupted = true;
            }
        }
        return core.prompt(this, params);
    },
    async approve(params = {}) {
        return (await WORK_AGENT()).approve(this, params);
    },
    async explain_call(params = {}) {
        return (await WORK_AGENT()).explainCall(this, params);
    },
    /** Карточка подключения: данные вводит человек → { auth_url } окна входа или { ok } (токен). Не пишется в ленту. */
    async connect_start(params = {}) {
        return (await WORK_AGENT()).connectStart(this, params);
    },
    async unqueue(params = {}) {
        return (await WORK_AGENT()).unqueue(this, params);
    },
    async stop(params = {}) {
        return (await WORK_AGENT()).stop(this, params);
    },
    async interrupt(params = {}) {
        const core = await WORK_AGENT();
        if (typeof core.interrupt === 'function')
            return core.interrupt(this, params);
        let p = params;
        if (typeof p.post === 'string') {
            try { p = { ...JSON.parse(p.post), ...p }; } catch { /* ignore */ }
        }
        else if (p.post && typeof p.post === 'object') {
            p = { ...p.post, ...p };
        }
        const res = await core.stop(this, params);
        const body = await core.getBody(this);
        const spokenText = typeof p.spokenText === 'string' ? p.spokenText.trim() : '';
        const lastAsst = [...(body.items || [])].reverse().find(i => i.type === 'assistant' && !i.error);
        if (lastAsst) {
            if (spokenText) {
                lastAsst.fullContent ??= lastAsst.content;
                lastAsst.content = spokenText;
            }
            lastAsst.interrupted = true;
        }
        return res;
    },
    async revert(params = {}) {
        return (await WORK_AGENT()).revert(this, params);
    },
    async configure(params = {}) {
        return (await WORK_AGENT()).configure(this, params);
    },
    async compact(params = {}) {
        return (await WORK_AGENT()).compact(this, params);
    },
    /** Голосовой режим: что доступно ({ tts, stt, lang, ttsModel, ttsVoice, ttsModels }). */
    async voice_config(params = {}) {
        await this.assertAccess(params, 'read');
        await this._ensureVoiceModelsFresh();
        return (await WORK_AGENT_CORE()).voice.voiceConfig(this, { uid: params.session?.principal?.id || params.session?.uid });
    },
    /** Сохранить персональный выбор TTS-модели и голоса пользователя. */
    async voice_set_prefs(params = {}) {
        await this.assertAccess(params, 'read');
        let payload = {};
        if (typeof params.post === 'string') {
            try { payload = JSON.parse(params.post) || {}; } catch { payload = {}; }
        }
        else if (params.post && typeof params.post === 'object') {
            payload = params.post;
        }
        const uid = params.session?.principal?.id || params.session?.uid;
        return (await WORK_AGENT_CORE()).voice.setUserVoicePrefs({
            uid,
            ttsModel: params.ttsModel ?? payload.ttsModel,
            ttsVoice: params.ttsVoice ?? payload.ttsVoice,
            ttsInstructions: params.ttsInstructions ?? payload.ttsInstructions,
        });
    },
    /** Внешний вид персонажа агента (ai/config.js `dot`): { color, eyes, accessory }. */
    async dot_look(params = {}) {
        await this.assertAccess(params, 'read');
        return (await WORK_AGENT_CORE()).voice.dotLook(this);
    },
    /** Синтез речи: ?voice_speak&text=… → WAV. Ключи модели остаются на сервере. */
    async voice_speak(params = {}) {
        await this.assertAccess(params, 'read');
        await this._ensureVoiceModelsFresh();
        let payload = {};
        if (typeof params.post === 'string') {
            const raw = params.post.trim();
            if (raw.startsWith('{')) {
                try { payload = JSON.parse(raw) || {}; } catch { payload = { text: params.post }; }
            }
            else {
                payload = { text: params.post };
            }
        }
        else if (params.post && typeof params.post === 'object') {
            payload = params.post;
        }
        const text = params.text ?? payload.text;
        return (await WORK_AGENT_CORE()).voice.speak(this, { text, language: params.language ?? payload.language, instructions: params.instructions ?? payload.instructions, voice: params.voice ?? payload.voice, ttsModel: params.ttsModel ?? payload.ttsModel, uid: params.session?.principal?.id || params.session?.uid });
    },
    async _ensureVoiceModelsFresh() {
        try {
            if (globalThis.__workVoiceFreshV3 === true)
                return;
            globalThis.__workVoiceFreshV3 = true;
            if (globalThis.$server) {
                globalThis.$server.merges = {};
                globalThis.$server.__merge_pairs__?.clear?.();
            }
            const aiProto = await WORK.get_item('/$server/$folder/$class/$ai').catch(() => null);
            aiProto?.reset?.();
            const modelsRoot = await WORK.get_item('/MODELS').catch(() => null);
            for (const prov of (await modelsRoot?.items) || []) {
                for (const m of (await prov?.items) || []) {
                    m?.reset?.();
                    await m?.init?.catch?.(() => {});
                }
            }
            (await WORK_AGENT_CORE()).voice.resetVoiceProbes?.();
        }
        catch { /* ignore in mock test trees */ }
    },
    /** Распознавание речи: тело запроса — WAV (16 кГц, моно) → { text }. */
    async voice_transcribe(params = {}) {
        await this.assertAccess(params, 'read');
        const audio = Buffer.isBuffer(params.post) ? params.post : null;
        return (await WORK_AGENT_CORE()).voice.transcribe(this, { audio, language: params.language, uid: params.session?.principal?.id || params.session?.uid });
    },
    /** Проверка промежуточной речи для проактивного вступления/перебивания ИИ (AI Barge-In). */
    async voice_interim(params = {}) {
        await this.assertAccess(params, 'read');
        const post = typeof params.post === 'string' ? (() => { try { return JSON.parse(params.post); } catch { return { text: params.post }; } })() : (params.post || {});
        const text = params.text ?? post.text ?? '';
        const pauseMs = Number(params.pauseMs ?? post.pauseMs ?? 0) || 0;
        return (await WORK_AGENT_CORE()).voice.checkInterim(this, { text, pauseMs, uid: params.session?.principal?.id || params.session?.uid });
    },
    /** { running, body, serverNow } — тело не на верхнем уровне: клиентский WORK.__bind принял бы {type:'task'} за элемент дерева и склеил ответы разных задач. */
    async state(params = {}) {
        const core = await WORK_AGENT();
        const body = await core.sanitizeTaskOnOpen?.(this, params.session).catch(() => null) || await core.getBody(this);
        return { running: core.isRunning(this), body, serverNow: Date.now() };
    },
    async review_options(params = {}) {
        return (await WORK_AGENT()).getReviewOptions(this, params);
    },
    async start_review(params = {}) {
        return (await WORK_AGENT()).startReview(this, params);
    },
    async browser_state(params = {}) {
        await this.assertAccess(params, 'read');
        const wp = await import(/* @vite-ignore */ new URL('sources/modules/web-proxy/index.js', (await import('node:url')).pathToFileURL(process.cwd() + '/')).href);
        const uid = String(params?.session?.uid || 'anon');
        const sess = wp.ensureProxySession({ uid, taskPath: this.path });
        const st = wp.getTaskBrowserState(uid, this.path) || {};
        const url = params.url || st.url || '';
        return {
            token: sess.token,
            bridgeSecret: sess.bridgeSecret,
            url,
            title: st.title || '',
            proxyUrl: url ? wp.proxyUrlOf(sess.token, url) : (st.proxyUrl || ''),
        };
    },
    async browser_ping(params = {}) {
        await this.assertAccess(params, 'read');
        let payload = {};
        if (typeof params.post === 'string') {
            try { payload = JSON.parse(params.post) || {}; } catch { payload = {}; }
        }
        else if (params.post && typeof params.post === 'object') {
            payload = params.post;
        }
        const wp = await import(/* @vite-ignore */ new URL('sources/modules/web-proxy/index.js', (await import('node:url')).pathToFileURL(process.cwd() + '/')).href);
        const uid = String(params?.session?.uid || 'anon');
        wp.noteBrowserClientAlive(uid, this.path);
        const u = payload.url || params.url;
        const t = payload.title || params.title;
        if (u || t)
            wp.updateTaskBrowserState(uid, this.path, { ...(u ? { url: u } : {}), ...(t ? { title: t } : {}) });
        return { ok: true };
    },
    async browser_rpc(params = {}) {
        await this.assertAccess(params, 'read');
        let payload = {};
        if (typeof params.post === 'string') {
            try { payload = JSON.parse(params.post) || {}; } catch { payload = {}; }
        }
        else if (params.post && typeof params.post === 'object') {
            payload = params.post;
        }
        const wp = await import(/* @vite-ignore */ new URL('sources/modules/web-proxy/index.js', (await import('node:url')).pathToFileURL(process.cwd() + '/')).href);
        const uid = String(params?.session?.uid || 'anon');
        wp.noteBrowserClientAlive(uid, this.path);
        const reqId = payload.reqId || params.reqId;
        return { ok: wp.resolveBrowserRpc(reqId, payload, uid) };
    },
    async browser_clear_cookies(params = {}) {
        await this.assertAccess(params, 'read');
        const wp = await import(/* @vite-ignore */ new URL('sources/modules/web-proxy/index.js', (await import('node:url')).pathToFileURL(process.cwd() + '/')).href);
        return wp.clearUserCookies(params?.session?.uid || 'anon');
    },
    get body() {
        return WORK_AGENT().then(core => core.getBody(this));
    },
};
