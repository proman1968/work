/**
 * Нижняя панель задачи: единый композер WORK (work-prompt-bar из ~/lib/prompt-bar) + строка подсказки/«Продолжить».
 * Модель — свойство бара → configure задачи.
 * Во время вопроса агента текст — ответ, во время подтверждения — отказ с комментарием.
 */
import { findShell, attachmentName, offlineQueuePush, offlineQueue, offlineQueueDrop, resolveClientLocation } from './util.js';
import { resolveEffectiveModel } from '/~/lib/user-ai-model.js';

ODA({ is: 'microchat-panel',
    imports: 'oda//button, oda//icon, ~/lib//prompt-bar',
    template: /*html*/`
        <style>
            :host { @apply --vertical; gap: 4px; }
            .foot { @apply --horizontal; @apply --muted; align-items: center; gap: 8px; font-size: x-small; min-height: 22px; padding: 0 8px; }
            .go { border-radius: 999px; padding: 0 12px; height: 24px; font-size: x-small; border: 1px solid var(--subtle-border); }
        </style>
        <work-prompt-bar ai ::value ::files :pending="busy" :placeholder
            :model="barModel"
            @ai-status-changed="onAiStatusChanged($event)"
            @model-changed.stop="onModel"
            @send="send" @stop="stop"></work-prompt-bar>
        <div class="foot">
            <span flex>{{hint}}</span>
            <oda-button ~if="canContinue" class="go" icon="carbon:play" :icon-size="12" label="Продолжить" @tap="resume"></oda-button>
        </div>
    `,
    data: {
        $def: null,
        set() {
            // Тело задачи пришло/сменилось — перегидратируем модель-фолбэк (модель могла появиться/исчезнуть).
            this.async?.(() => this._hydrateModel(), 0);
        },
    },
    files: [],
    value: '',
    $item: null,
    aiChecked: false,
    aiAvailable: true,
    aiBlocked: false,
    /** Эффективная модель-фолбэк (предпочитаемая/дефолт), когда у задачи нет своей модели. */
    effectiveModel: '',
    /** Модель строки ввода: своя модель задачи, иначе эффективная (не «Модель не выбрана»). */
    get barModel() {
        return String(this.data?.model || this.effectiveModel || '');
    },
    async _hydrateModel() {
        if (globalThis.WORK?.uid && !globalThis.WORK._userSettingsLoaded && typeof globalThis.WORK.loadUserSettings === 'function')
            await globalThis.WORK.loadUserSettings().catch(() => {});
        const m = await resolveEffectiveModel({ model: this.data?.model || '', nodePath: this.$item?.path || '/' }).catch(() => '');
        if (m)
            this.effectiveModel = m;
    },
    onAiStatusChanged(e) {
        const st = e?.detail;
        if (st && typeof st.available === 'boolean') {
            this.aiAvailable = st.available;
            this.aiBlocked = st.blocking === true;
            this.aiChecked = true;
            // Фолбэк на дефолт системы, пока эффективная модель не гидратирована.
            if (st.available && !this.data?.model && !this.effectiveModel && st.defaultModel)
                this.effectiveModel = String(st.defaultModel);
        }
    },
    detached() {
        globalThis.removeEventListener?.('online', this._onOnline);
    },
    get status() { return this.$pdp?.status || this.data?.status || 'idle'; },
    get busy() { return this.status === 'running'; },
    get waiting() { return this.status === 'waiting' ? this.data?.waiting : null; },
    get canContinue() {
        if (this.busy || this.waiting)
            return false;
        const items = Array.isArray(this.data?.items) ? this.data.items : [];
        if (!items.length)
            return false;
        if (['stopped', 'error', 'limit'].includes(this.status))
            return true;
        // Задача сохранилась в idle без ответа агента (например, старое ручное сохранение) —
        // даём запустить её кнопкой «Продолжить», а не оставляем тупик.
        if (this.status === 'idle') {
            const hasUser = items.some(i => i?.type === 'user');
            const hasAssistant = items.some(i => i?.type === 'assistant');
            return hasUser && !hasAssistant;
        }
        return false;
    },
    get placeholder() {
        if (this.waiting?.kind === 'question')
            return 'Или Ваш вариант…';
        if (this.waiting?.kind === 'move')
            return 'Подтвердите перенос выше или напишите, что сделать иначе…';
        if (this.waiting?.kind === 'approval')
            return 'Напишите, что сделать иначе (действие будет отклонено)…';
        if (this.status === 'needs_review')
            return 'Что получилось после прерванного действия? Проверьте и напишите…';
        return this.data?.items?.length ? 'Ответьте агенту…' : 'Что нужно сделать?';
    },
    get hint() {
        switch (this.status) {
            case 'running': return this.$pdp?.voiceOn
                ? 'Живой диалог · говорите или пишите, чтобы перебить ИИ · Esc — остановить'
                : 'Агент работает · сообщение встанет в очередь · Esc — остановить';
            case 'waiting': return this.waiting?.kind === 'approval'
                ? 'Нужно ваше разрешение — выше в ленте'
                : this.waiting?.kind === 'move'
                    ? 'Нужно подтвердить перенос задачи — выше в ленте'
                    : this.waiting?.kind === 'question'
                        ? 'Выберите вариант в карточке выше или напишите свой ответ здесь'
                        : 'Агент ждёт ответа — выше в ленте';
            case 'stopped': return 'Остановлено';
            case 'error': return 'Работа прервана ошибкой';
            case 'needs_review': return 'После перезапуска результат действия неизвестен — проверьте перед продолжением';
            case 'limit': return 'Достигнут лимит шагов';
            default: return 'Enter — отправить · Shift+Enter — новая строка';
        }
    },
    attached() {
        resolveClientLocation(0).catch(() => {});
        this.focus();
        this._hydrateModel();
        // 9.11: офлайн-очередь — сохранённые реплики уходят при возврате сети
        this._onOnline ??= () => this.drainOfflineQueue();
        globalThis.addEventListener?.('online', this._onOnline);
        if (navigator.onLine)
            this.drainOfflineQueue();
    },
    focus() {
        this.$('work-prompt-bar')?.focusInput();
    },
    _set(key, v) {
        if (!v || !this.data || this.data[key] === v)
            return;
        this.data[key] = v;
        this.render?.();
        this.$item?.fetch('configure', { [key]: v });
    },
    onModel(e) { this._set('model', e.detail?.value); },
    async _upload(files) {
        const target = typeof this.$item?.save_file === 'function'
            ? this.$item
            : await Promise.resolve(this.$item?.$owner);
        const out = [];
        for (const file of files) {
            if (file.internalPath) {
                const p = String(file.internalPath);
                out.push({ path: p.startsWith('/') ? p : '/' + p, name: file.name });
                continue;
            }
            if (!(file instanceof File))
                continue;
            const log = await target.save_file(file, { ignore_save_logs: true, mainContext: this.$item?.path });
            const path = log?.logFullPath || log?.path;
            if (path)
                out.push({ path: path.startsWith('/') ? path : '/' + path, name: file.name });
        }
        return out;
    },
    async send() {
        const bar = this.$('work-prompt-bar');
        const files = bar?.files ?? this.files;
        const text = String(this.value ?? '').trim();
        if (!text && !files.length)
            return;
        this.value = '';
        this.files = [];
        const shell = findShell(this);
        const voiceOn = !!shell?.voiceOn;
        let spokenText;
        if (voiceOn && shell?._voice?.speaker?.busy) {
            spokenText = shell._voice.speaker.spokenText;
            shell._voice.speaker.cancel('barge');
        }
        // §7 (одно поле ввода): свободный ответ на вопрос агента уходит тем же каналом,
        // что и ответ карточки в ленте (approve), а не репликой в очередь.
        const w = this.waiting;
        if (w?.kind === 'question' && w.call && text && !files.length) {
            const res = await shell?.reply(w.call, { content: text });
            if (!res && !this.value)
                this.value = text; // ответ не принят — текст обратно в поле
            this.focus();
            return;
        }
        try {
            const attachments = files.length ? await this._upload(files) : [];
            await this.dispatch(text, attachments, { voice: voiceOn, interrupt: voiceOn, spokenText });
        }
        catch (err) {
            if (!this.value && text)
                this.value = text;
            if (!this.files?.length && files.length)
                this.files = files;
            shell?.toast?.('Не удалось отправить: ' + (err?.message || err));
        }
        this.focus();
    },
    /** Реплика голосом (голосовой режим): та же отправка, но с пометкой — агент ответит абзацем для озвучки. */
    async sendText(text, { voice = false, interrupt = false, spokenText, dialog } = {}) {
        text = String(text ?? '').trim();
        if (text)
            await this.dispatch(text, [], { voice, interrupt, spokenText, dialog });
    },
    _takeAutoModePayload() {
        if (!this.data?.mode || this.data.mode === 'auto')
            return {};
        this.data.mode = 'auto';
        return { mode: 'auto' };
    },
    async dispatch(text, attachments = [], { voice = false, interrupt = false, spokenText, dialog } = {}) {
        const shell = findShell(this);
        const bar = this.$('work-prompt-bar');
        const currentModel = String(bar?.model || this.data?.model || '');
        if (bar && (!bar.aiChecked || String(bar.aiStatusModel || '') !== currentModel))
            bar.refreshAiStatus?.().catch?.(() => {});
        const freshBar = Boolean(bar?.aiChecked && String(bar.aiStatusModel || '') === currentModel);
        const isManualNoAi = bar
            ? Boolean(freshBar && bar.aiBlocked)
            : Boolean(this.aiChecked && this.aiBlocked);
        const location = await resolveClientLocation(150).catch(() => null);
        const body = JSON.stringify({
            prompt: text,
            attachments,
            ...this._takeAutoModePayload(),
            ...(isManualNoAi ? { manual: true } : {}),
            ...(location ? { location, ...(location.tz ? { tz: location.tz } : {}) } : {}),
            ...(voice ? { voice: true } : {}),
            ...(interrupt ? { interrupt: true } : {}),
            ...(spokenText !== undefined ? { spokenText } : {}),
            ...(dialog ? { dialog } : {}),
        });
        // 9.11: офлайн — реплика в очередь (localStorage), уйдёт при возврате сети
        if (navigator.onLine === false) {
            if (!this.busy)
                shell?.optimisticUser?.(text, attachments, voice);
            offlineQueuePush(this.$item?.path, body);
            shell?.toast?.('Нет сети — сообщение сохранено и отправится при подключении');
            this.focus();
            return { offlineQueued: true };
        }
        // во время работы реплика уходит в очередь (видна в ленте из body.queue), а при перебивании (interrupt) — сразу в ленту
        if (!this.busy || interrupt)
            shell?.optimisticUser?.(text, attachments, voice);
        const res = await this.$item.fetch('prompt', {}, body);
        if (res?.busy)
            shell?.toast?.(res.error);
        else if (res?.manual)
            shell?.toast?.('Сохранено без ответа ИИ — модель недоступна');
        return res;
    },
    /** 9.11: отправить сохранённые офлайн-реплики этой задачи (сеть вернулась). */
    async drainOfflineQueue() {
        if (navigator.onLine === false || !this.$item?.path)
            return;
        for (;;) {
            const list = offlineQueue();
            const idx = list.findIndex(x => x.task === this.$item.path);
            if (idx < 0)
                break;
            try {
                await this.$item.fetch('prompt', {}, list[idx].body);
                offlineQueueDrop(idx);
            }
            catch {
                break; // сеть снова пропала — остальное дождётся следующего online
            }
        }
    },
    /** Черновик из revert: текст и вложения — обратно в поле. */
    prefill(res = {}) {
        if (typeof res.prompt === 'string')
            this.value = res.prompt;
        const inc = (res.attachments || []).filter(Boolean);
        if (inc.length)
            this.files = inc.map(a => ({ internalPath: a.path || a, name: attachmentName(a) }));
        this.focus();
    },
    async resume() {
        await this.$item.fetch('prompt', {}, JSON.stringify({ prompt: '', ...this._takeAutoModePayload() }));
    },
    stop() {
        this.$item?.fetch('stop', {});
    },
});
