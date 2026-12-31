/**
 * item-consultant — упрощённый ИИ-чат «Консультант» в левой панели проводника (вместо дерева).
 *
 * Формально каждый диалог — стандартный файл задачи `.task`, который сохраняется в личном
 * кабинете пользователя (`/USERS/<uid>`), попадает в личные логи (`<user>/$user/logs/YYYY-MM-DD/*.logs`)
 * и автоматически отображается в ленте пользователя (`form/chat`).
 *
 * Поддерживает:
 *  - произвольные вопросы пользователя из панели «ИИ» в переключателях;
 *  - автоматический вопрос по контексту текущей открытой формы по кнопке «Консультант» на форме;
 *  - продолжение диалога в том же `.task`, переключение к недавним консультациям из личных логов,
 *    создание нового диалога и переход к полной задаче или ленте пользователя.
 */

import { NON_CHAT_MODEL_RE, getUserPreferredModel, setUserPreferredModel, resolveEffectiveModel } from '../user-ai-model.js';

let _uiLoaded = null;
let _activityOf = null;
let _parseWorkHref = null;
let _resolveClientLocation = null;
let _dotStateOfTask = null;
let _VoiceController = null;
let _playTaskCompletionClick = null;

function ensureConsultantUI() {
    return _uiLoaded ??= Promise.all([
        import('/$server/$folder/$file/$task/handlers/pages/form/file/$handler/ui/feed.js'),
        import('/$server/$folder/$file/$task/handlers/pages/form/file/$handler/ui/voice-ui.js'),
        import('/$server/$folder/$file/$task/handlers/pages/form/file/$handler/ui/voice.js').then(m => { _VoiceController = m.VoiceController; }),
        import('/$server/$folder/$file/$task/handlers/pages/form/file/$handler/ui/docs.js').then(m => { _activityOf = m.activityOf; }),
        import('/$server/$folder/$file/$task/handlers/pages/form/file/$handler/ui/util.js').then(m => {
            _resolveClientLocation = m.resolveClientLocation;
            _playTaskCompletionClick = m.playTaskCompletionClick;
            _resolveClientLocation?.(0)?.catch?.(() => {});
        }),
        import('/~/lib/work-links.js').then(m => {
            _parseWorkHref = m.parseWorkLinkHref;
        }),
        import('/$server/$folder/lib/dot/dot.js'),
        import('/$server/$folder/lib/dot/dot-math.js').then(m => { _dotStateOfTask = m.dotStateOfTask; }),
        import('/$server/$folder/lib/prompt-bar/prompt-bar.js'),
    ]).catch(e => console.warn('[consultant] load UI:', e));
}

const STATUS_LABELS = {
    idle: { label: 'Готов', icon: 'carbon:checkmark' },
    running: { label: 'Думает…', icon: 'spinners:3-dots-bounce' },
    waiting: { label: 'Ждёт ответа', icon: 'carbon:help' },
    needs_review: { label: 'Проверка', icon: 'carbon:warning' },
    stopped: { label: 'Остановлен', icon: 'carbon:pause' },
    error: { label: 'Ошибка', icon: 'carbon:warning' },
    limit: { label: 'Лимит шагов', icon: 'carbon:warning' },
};

export default {
    imports: 'oda//button, oda//icon, ~/lib//prompt-bar.js',
};

ODA({
    is: 'item-consultant',
    imports: 'oda//button, oda//icon, ~/lib//prompt-bar.js',
    template: /*html*/`
        <style>
            :host {
                @apply --vertical;
                @apply --flex;
                flex: 1 1 0%;
                height: 100%;
                max-height: 100%;
                width: 100%;
                max-width: 100%;
                min-width: 0;
                min-height: 0;
                box-sizing: border-box;
                overflow: hidden;
                background: var(--content-background);
                color: var(--content-color);
                font-size: 14px;
                position: relative;
            }
            .cons-header {
                @apply --horizontal;
                align-items: center;
                gap: 6px;
                padding: 6px 10px;
                border-bottom: 1px solid var(--subtle-border);
                background: var(--content-background);
                min-height: 40px;
                box-sizing: border-box;
            }
            .cons-title {
                font-weight: 700;
                font-size: 14px;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }
            .status-chip {
                @apply --horizontal;
                align-items: center;
                gap: 4px;
                font-size: 11px;
                padding: 2px 7px;
                border-radius: 999px;
                background: var(--subtle-background);
                border: 1px solid var(--subtle-border);
                white-space: nowrap;
            }
            .status-chip[running] {
                background: var(--accent-soft);
                color: var(--accent-color);
                border-color: transparent;
            }
            .status-chip[waiting] {
                background: var(--warning-soft);
                border-color: transparent;
            }
            .status-chip[bad] {
                background: var(--error-soft);
                color: var(--error-color);
                border-color: transparent;
            }
            .dialog-btn {
                width: 28px;
                height: 28px;
                border-radius: 50%;
                padding: 0;
                border: none;
                background: transparent;
                color: inherit;
                cursor: pointer;
                display: flex;
                align-items: center;
                justify-content: center;
                opacity: .8;
            }
            .dialog-btn:hover {
                background: var(--accent-soft);
                opacity: 1;
            }
            .dialog-btn[on] {
                background: var(--accent-soft);
                color: var(--accent-color);
                opacity: 1;
            }
            .dialog-btn work-voice-bars {
                width: 16px;
                height: 16px;
            }
            .scroller {
                @apply --vertical;
                @apply --flex;
                flex: 1 1 0%;
                height: 0;
                overflow-y: auto;
                overflow-x: hidden;
                min-height: 0;
                padding: 10px;
            }
            .cons-empty {
                @apply --vertical;
                align-items: center;
                justify-content: center;
                text-align: center;
                gap: 10px;
                padding: 18px 8px;
                min-height: 100%;
                box-sizing: border-box;
            }
            .cons-empty .empty-icon {
                color: var(--accent-color);
                opacity: 0.85;
            }
            .cons-empty .empty-title {
                font-size: 15px;
                font-weight: 600;
                color: var(--content-color);
            }
            .cons-empty .empty-sub {
                font-size: 12.5px;
                line-height: 1.45;
                color: var(--muted-color);
                max-width: 280px;
            }
            .cons-empty .empty-actions {
                @apply --horizontal;
                flex-wrap: wrap;
                justify-content: center;
                gap: 8px;
                margin-top: 4px;
                max-width: 320px;
            }
            .cons-empty .empty-action {
                padding: 6px 12px;
                border-radius: 999px;
                border: 1px solid var(--subtle-border);
                background: var(--subtle-background);
                color: var(--content-color);
                font: inherit;
                font-size: 12px;
                cursor: pointer;
            }
            .cons-empty .empty-action:hover {
                background: var(--accent-soft);
                color: var(--accent-color);
                border-color: transparent;
            }
            .col {
                @apply --vertical;
                gap: 10px;
                width: 100%;
                min-height: min-content;
                box-sizing: border-box;
            }
            .working {
                @apply --horizontal;
                align-items: center;
                gap: 8px;
                font-size: 12px;
                color: var(--muted-color);
                padding: 6px 2px;
            }
            .bottom {
                @apply --vertical;
                @apply --no-flex;
                flex-shrink: 0;
                padding: 6px 8px 8px;
                border-top: 1px solid var(--subtle-border);
                background: var(--content-background);
                gap: 4px;
                position: relative;
            }
            .down {
                position: absolute;
                top: -42px;
                left: 50%;
                transform: translateX(-50%);
                z-index: 5;
                width: 34px;
                height: 34px;
                border-radius: 50%;
                background: var(--content-background);
                color: var(--content-color);
                border: 1px solid var(--subtle-border);
                box-shadow: 0 2px 8px var(--shadow-color);
            }
            .down.attn {
                width: auto;
                padding: 0 14px 0 10px;
                border-radius: 999px;
                gap: 6px;
                font-size: 12px;
                background: var(--accent-color);
                color: var(--accent-back);
                border-color: transparent;
            }
            .toast {
                position: absolute;
                left: 12px;
                right: 12px;
                bottom: 84px;
                z-index: 10;
                padding: 6px 12px;
                border-radius: 8px;
                font-size: 12px;
                background: var(--content-background);
                border: 1px solid var(--subtle-border);
                box-shadow: 0 2px 8px var(--shadow-color);
                text-align: center;
            }
            .moved-banner {
                display: flex;
                align-items: center;
                gap: 8px;
                margin: 8px 12px 0;
                padding: 8px 10px;
                border-radius: 10px;
                font-size: 12px;
                background: color-mix(in srgb, var(--accent-color) 10%, var(--content-background));
                border: 1px solid color-mix(in srgb, var(--accent-color) 28%, transparent);
            }
            .moved-banner span {
                flex: 1;
                min-width: 0;
            }
        </style>

        <div class="cons-header" no-flex>
            <oda-icon ~if="!uiReady" no-flex icon="bootstrap:robot" :icon-size="20"></oda-icon>
            <work-dot ~if="uiReady" no-flex :size="22" :state="dotState" :title="statusMeta.label"></work-dot>
            <span class="cons-title" flex title="ИИ-чат «Консультант»">Консультант</span>
            <span class="status-chip" no-flex :running="status === 'running'" :waiting="status === 'waiting'" :bad="status === 'error' || status === 'limit' || status === 'needs_review'">
                <oda-icon :icon="statusMeta.icon" :icon-size="11"></oda-icon>{{statusMeta.label}}
            </span>
            <oda-button no-flex icon="carbon:add" :icon-size="18" title="Новый сеанс" @tap="startNewChat"></oda-button>
            <button class="dialog-btn" no-flex ~if="uiReady && canVoice" :on="voiceOn" :title="voiceOn ? 'Выключить живой голосовой диалог' : 'Живой голосовой диалог (с взаимным перебиванием)'" :aria-pressed="voiceOn ? 'true' : 'false'" @tap="toggleVoice()">
                <work-voice-bars :on="voiceOn"></work-voice-bars>
            </button>
            <oda-button no-flex icon="carbon:chat" :icon-size="16" :title="taskItem ? 'Показать задачу в своём чате' : 'Открыть свой чат'" @tap="openTaskInChat"></oda-button>
        </div>

        <div class="scroller" flex @scroll="onScroll">
            <div class="col">
                <div class="cons-empty" ~if="uiReady && !hasMessages && !activity">
                    <oda-icon class="empty-icon" icon="bootstrap:robot" :icon-size="34"></oda-icon>
                    <div class="empty-title">Здравствуйте! Я Консультант WORK.</div>
                    <div class="empty-sub">Спросите что угодно или выберите действие — писать можно текстом или голосом.</div>
                    <div class="empty-actions">
                        <button type="button" class="empty-action" ~for="emptySuggestions" @tap="askSuggestion($for.item)">{{$for.item.label}}</button>
                    </div>
                </div>
                <microchat-feed ~if="uiReady && hasMessages" :items="feedItems"></microchat-feed>

                <div class="working" ~if="activity">
                    <oda-icon icon="spinners:3-dots-bounce" :icon-size="15"></oda-icon>
                    <span>{{activity.text}}</span>
                </div>
            </div>
        </div>

        <div class="moved-banner" no-flex ~if="movedNotice">
            <oda-icon icon="carbon:move" :icon-size="15"></oda-icon>
            <span>Задача перенесена в «{{movedNotice.targetLabel}}»</span>
            <oda-button hide-icon accent-invert label="Открыть" @tap="openMovedTask()"></oda-button>
            <oda-button icon="carbon:close" :icon-size="14" title="Скрыть" @tap="movedNotice = null"></oda-button>
        </div>

        <div class="bottom" no-flex>
            <oda-button class="down" ~if="hasScrollBelow && !needsHuman" icon="carbon:arrow-down" :icon-size="18" title="К последнему" @tap="toBottom"></oda-button>
            <oda-button class="down attn" ~if="(hasScrollBelow || !pinned) && needsHuman" accent-invert icon="carbon:arrow-down" :icon-size="16" label="Агент ждёт вас" title="Перейти к вопросу или разрешению" @tap="toBottom"></oda-button>
            <microchat-voice ~if="voiceOn"></microchat-voice>
            <work-prompt-bar ai :hide-model-picker="isUnassignedUser" ::value ::files :pending="busy" :placeholder="placeholderText"
                ::model
                @ai-status-changed="onAiStatusChanged($event)"
                @model-changed.stop="onModelChanged"
                @send="send" @stop="stop"></work-prompt-bar>
        </div>

        <div class="toast" ~if="toastText">{{toastText}}</div>
    `,
    label: 'ИИ',
    icon: 'bootstrap:robot',
    __microchatShell: true,
    uiReady: false,
    aiChecked: false,
    aiAvailable: true,
    aiBlocked: false,
    aiReason: '',
    aiStatusCode: '',
    aiModelsCount: 0,
    aiDefaultModel: '',
    canConfigureModels: false,
    modelsPath: '',
    $item: null,
    taskItem: null,
    data: null,
    streams: {},
    status: 'idle',
    optimistic: null,
    groupOpen: {},
    pinned: true,
    value: '',
    files: [],
    model: { $def: '', $save: true },
    toastText: '',
    userScope: null,
    hasScrollBelow: false,
    movedNotice: null,
    _sending: false,
    voiceOn: {
        $def: false,
        set(v) {
            this.async(() => this._bindVoiceBars(v ? this._voice : null));
        },
    },

    get isUnassignedUser() {
        const s = this.userScope;
        if (!s)
            return !globalThis.WORK?.DEV_MODE;
        return !s.isWorkBoss && !s.isUnitBoss && !s.hasAnyRole;
    },
    get canVoice() {
        return !!(navigator.mediaDevices?.getUserMedia || window.SpeechRecognition || window.webkitSpeechRecognition);
    },
    get statusMeta() {
        return STATUS_LABELS[this.status] || STATUS_LABELS.idle;
    },
    get dotState() {
        return _dotStateOfTask
            ? _dotStateOfTask({ status: this.status, waitingKind: this.data?.waiting?.kind })
            : (this.status === 'running' ? 'busy' : 'idle');
    },
    get busy() {
        return this.status === 'running' || this._sending;
    },
    get items() {
        return this.data?.items || [];
    },
    get starting() {
        const d = this.data, count = this.items.length, optimistic = this.optimistic, status = this.status;
        return !!d && !count && !optimistic && status === 'idle' && !!(d.prompt || d.name) && Date.now() - (+d.created || 0) < 20000;
    },
    get feedItems() {
        const o = this.optimistic;
        if (this.starting) {
            return [{ id: 'starting', type: 'user', content: this.data.prompt || this.data.name, time: +this.data.created || Date.now() }];
        }
        const queue = this.data?.queue || [];
        const list = (!o || this.items.some(i => i.type === 'user' && i.content === o.content && i.time >= o.time - 5000))
            ? this.items
            : [...this.items, o];
        return queue.length ? [...list, ...queue] : list;
    },
    get hasMessages() {
        return this.feedItems.length > 0;
    },
    get needsHuman() {
        return this.status === 'waiting';
    },
    get activity() {
        if (this._sending && !this.feedItems.length)
            return { kind: 'start', text: 'Создаю задачу Консультанту…' };
        if (this.starting)
            return { kind: 'start', text: 'Запускаю Консультанта…' };
        if (_activityOf) {
            return _activityOf({
                status: this.status,
                items: this.items,
                streams: this.streams,
                nowMs: this._clock || Date.now(),
                lastDeltaMs: this._lastDelta,
            });
        }
        return this.status === 'running' ? { kind: 'work', text: 'Консультант работает…' } : null;
    },
    get placeholderText() {
        if (this.status === 'waiting')
            return 'Ответьте Консультанту…';
        return this.hasMessages ? 'Уточнить у Консультанта…' : 'Задайте вопрос Консультанту…';
    },
    /** Кнопки быстрого старта пустого чата: по контексту места/роли, с универсальным набором по умолчанию. */
    get emptySuggestions() {
        const skills = { id: 'skills', label: 'Что ты умеешь?', prompt: 'Что ты умеешь и как с тобой работать? Ответь коротко.' };
        const project = { id: 'project', label: 'Помоги с проектом', prompt: 'Помоги с проектом: что сейчас важнее всего и с чего начать?' };
        const accounting = { id: 'accounting', label: 'Настрой учёт', prompt: 'Помоги настроить учёт: какие данные и операции завести в первую очередь?' };
        const errors = { id: 'errors', label: 'Посмотри ошибки системы', prompt: 'Проверь систему: есть ли ошибки, аномалии или проблемы в задачах? Ответь коротко.' };
        const report = { id: 'report', label: 'Помоги с отчётом', prompt: 'Помоги подготовить отчёт: какие данные посмотреть и что для этого нужно?' };
        const tasks = { id: 'tasks', label: 'Мои задачи', prompt: 'Что у меня сейчас в работе и что требует внимания?' };
        const personal = { id: 'personal', label: 'Личные дела', prompt: 'Помоги разобраться с моими личными делами: что сейчас важно?' };
        const s = this.userScope;
        let base;
        if (s && (s.isWorkBoss || s.isUnitBoss))
            base = [skills, project, accounting, errors];
        else if (s && s.hasAnyRole)
            base = [skills, tasks, personal, report];
        else
            base = [skills, project, accounting, errors];
        // Открыта форма — первая кнопка спрашивает про неё (контекст места), остальные — по роли.
        const ctxLabel = String(this._lastContext?.label || '').trim();
        if (!ctxLabel)
            return base;
        const ctxItem = { id: 'context', label: 'Про «' + ctxLabel.slice(0, 22) + '»', prompt: 'Проконсультируй по открытой форме «' + ctxLabel + '»: назначение, данные и доступные действия.', contextPath: String(this._lastContext?.path || '') };
        return [ctxItem, ...base].slice(0, 4);
    },

    attached() {
        ensureConsultantUI().then(() => {
            this.uiReady = true;
            this._refreshUserScope();
            this._hydrateModel();
        });
        this._mdLinkHandler ??= e => {
            const { href, ctrl } = e.detail || {};
            const target = !ctrl && _parseWorkHref?.(href);
            if (!target)
                return;
            e.preventDefault();
            this.openWorkPath(target.path, target.nav);
        };
        this.addEventListener('md-link', this._mdLinkHandler);
        this._activityTimer ??= setInterval(() => {
            if (this.status === 'running')
                this._clock = Date.now();
        }, 1000);
        this._ro ??= new ResizeObserver(() => {
            if (this.hasMessages)
                this._stick();
            this._updateScrollState();
        });
        this.async(() => {
            const col = this.$('.col');
            const scroller = this.$('.scroller');
            if (col)
                this._ro.observe(col);
            if (scroller)
                this._ro.observe(scroller);
            this._updateScrollState();
        }, 50);
        this._watchPresence();
    },
    detached() {
        clearInterval(this._runPollTimer);
        this._runPollTimer = null;
        this._unwatchPresence();
        this._unbindTask();
        this._voice?.disable();
        this.voiceOn = false;
        this._bindVoiceBars(null);
        this._ro?.disconnect();
        if (this._mdLinkHandler)
            this.removeEventListener('md-link', this._mdLinkHandler);
        clearInterval(this._activityTimer);
        this._activityTimer = null;
    },

    async toggleVoice(on) {
        await ensureConsultantUI();
        this.uiReady = true;
        const want = typeof on === 'boolean' ? on : !this.voiceOn;
        if (!want) {
            this._voice?.disable();
            this.voiceOn = false;
            return;
        }
        if (!_VoiceController)
            return;
        this._voice ??= new _VoiceController(this);
        this.voiceOn = await this._voice.enable();
    },

    _bindVoiceBars(v) {
        for (const [k, fn] of Object.entries(this._vOn || {}))
            this._vRef?.removeEventListener(k, fn);
        this._vOn = this._vRef = null;
        const setLv = lv => {
            for (const el of this.$$('work-voice-bars') || [])
                el?.setLevel?.(lv);
            this.$('work-prompt-bar')?.setDialogLevel?.(lv);
        };
        setLv(0);
        if (!v)
            return;
        let user = 0, speech = 0, state = v.state;
        const push = () => setLv(state === 'speaking' ? speech : user);
        this._vRef = v;
        this._vOn = {
            level: e => { user = e.detail; push(); },
            speechlevel: e => { speech = e.detail; push(); },
            state: e => { state = e.detail; if (state !== 'speaking') speech = 0; if (state !== 'hearing' && state !== 'listening') user = 0; push(); },
        };
        for (const [k, fn] of Object.entries(this._vOn))
            v.addEventListener(k, fn);
    },

    async _refreshUserScope() {
        if (!globalThis.WORK?.uid) {
            this.userScope = { isUnassigned: true, hasAnyRole: false, isUnitBoss: false, isWorkBoss: false };
            return;
        }
        if (globalThis.WORK?.DEV_MODE) {
            this.userScope = { isUnassigned: false, hasAnyRole: true, isUnitBoss: true, isWorkBoss: true };
            return;
        }
        const res = await globalThis.WORK.fetch('/', 'my_scope').catch(() => null);
        if (res) {
            this.userScope = res;
        }
    },

    async onShow() {
        await ensureConsultantUI();
        this.uiReady = true;
        this._refreshUserScope();
        this._hydrateModel();
        this.async(() => {
            this.$('work-prompt-bar')?.focusInput?.();
        }, 80);
    },

    onAiStatusChanged(e) {
        const st = e?.detail;
        if (!st || typeof st.available !== 'boolean')
            return;
        this._applyAiStatus(st);
        if (st.available && !this.model && st.defaultModel)
            this.model = st.defaultModel;
    },

    _applyAiStatus(st) {
        if (!st || typeof st.available !== 'boolean')
            return;
        this.aiAvailable = st.available;
        this.aiBlocked = st.blocking === true;
        this.aiReason = String(st.reason || '');
        this.aiStatusCode = String(st.code || '');
        this.aiModelsCount = Number(st.modelsCount) || 0;
        this.aiDefaultModel = String(st.defaultModel || '');
        this.canConfigureModels = Boolean(st.canConfigureModels);
        this.modelsPath = st.modelsPath || '';
        this.aiChecked = true;
    },

    async _refreshAiStatus({ force = false } = {}) {
        if (typeof WORK?.fetch !== 'function')
            return null;
        try {
            const params = {};
            if (this.model)
                params.model = this.model;
            if (force)
                params.force = '1';
            const st = await WORK.fetch('/', 'agent_ai_status', params).catch(() => null);
            if (st && typeof st.available === 'boolean') {
                this._applyAiStatus(st);
                if (st.available && !this.model && st.defaultModel)
                    this.model = st.defaultModel;
            }
            return st;
        }
        catch {
            return null;
        }
    },

    _preferredModel() {
        // Единый источник: WORK.userSettings.aiModel (сервер), LS — кэш.
        return getUserPreferredModel();
    },

    _persistPreferredModel(v) {
        if (!v)
            return;
        setUserPreferredModel(v);
    },

    async _hydrateModel() {
        const preferred = this._preferredModel();
        if (preferred && this.model !== preferred)
            this.model = preferred;
        await this._refreshAiStatus();
        const missingCode = ['model_missing', 'model_disabled', 'model_not_configured'].includes(this.aiStatusCode);
        if (this.aiChecked && !this.aiAvailable && missingCode && this.aiModelsCount > 0 && this.aiDefaultModel && this.model !== this.aiDefaultModel) {
            this.model = this.aiDefaultModel;
            this._persistPreferredModel(this.model);
            await this._refreshAiStatus();
        }
        if (this.aiChecked && this.aiAvailable && this.model)
            return;
        if (this.model && !NON_CHAT_MODEL_RE.test(this.model))
            return;
        try {
            // Дефолт из статуса, иначе единая цепочка фолбэка (дефолт точки → активная/первая).
            const defModel = this.aiDefaultModel || await resolveEffectiveModel({ preferred: '', nodePath: '/' }).catch(() => '');
            if (typeof defModel === 'string' && defModel.trim()) {
                this.model = defModel.trim();
                this._persistPreferredModel(this.model);
            }
        }
        catch { /* ignore */ }
    },

    _unavailableMessage() {
        const reason = String(this.aiReason || this.$('work-prompt-bar')?.aiReason || '').trim();
        return reason
            ? `Выбранная модель недоступна: ${reason}`
            : 'Модель недоступна — выберите другую в списке моделей';
    },

    /** Личный кабинет пользователя (/USERS/<uid>), куда пишутся личные логи и лента пользователя. */
    async _getPersonalCabinet() {
        let uid = String(WORK.uid || '').trim();
        if (!uid) {
            try {
                uid = String(WORK.credentials?.uid || ODA.LocalStorage.create('work-secure')?.getItem('credentials')?.uid || '').trim();
            }
            catch { /* ignore */ }
        }
        if (uid && WORK.USER && WORK.USER.id === uid && typeof WORK.USER.save_file === 'function')
            return WORK.USER;
        if (uid) {
            const u = await WORK.get_$user(uid).catch(() => null);
            if (u && typeof u.save_file === 'function') {
                if (uid === WORK.uid)
                    WORK.USER = u;
                return u;
            }
        }
        if (WORK.USER && typeof WORK.USER.save_file === 'function' && (WORK.USER.DATA?.isUser === true || WORK.USER.type === '$user'))
            return WORK.USER;
        return null;
    },

    onModelChanged(e) {
        const v = e?.detail?.value;
        if (!v)
            return;
        this.model = v;
        setUserPreferredModel(v);
        if (this.taskItem)
            this.taskItem.fetch('configure', { model: v }).catch(() => {});
    },

    startNewChat() {
        this._unbindTask();
        this.taskItem = null;
        this.data = null;
        this.streams = {};
        this.optimistic = null;
        this.status = 'idle';
        this.groupOpen = {};
        this.movedNotice = null;
        this.async(() => this.$('work-prompt-bar')?.focusInput?.(), 50);
    },

    _normalizeFile(raw) {
        if (!raw)
            return null;
        if (raw instanceof File)
            return raw;
        if (typeof raw.arrayBuffer === 'function' && typeof raw.size === 'number') {
            return new File([raw], String(raw.name || 'attachment.bin'), {
                type: String(raw.type || 'application/octet-stream'),
            });
        }
        if (raw.blob && typeof raw.blob.arrayBuffer === 'function') {
            return new File([raw.blob], String(raw.name || 'attachment.bin'), {
                type: String(raw.type || raw.blob.type || 'application/octet-stream'),
            });
        }
        return null;
    },

    /**
     * Автоматически задать Консультанту вопрос касательно того, что сейчас открыто в форме.
     * Создаёт новую задачу `.task` в личных логах пользователя и отображает её в панели Консультанта.
     */
    async askAboutContext(ctx = {}) {
        await ensureConsultantUI();
        this.uiReady = true;
        if (typeof ctx === 'string')
            ctx = { prompt: ctx, title: ctx };
        this._lastContext = ctx?.label ? { path: String(ctx.path || ''), label: String(ctx.label) } : this._lastContext;
        const prompt = String(ctx.prompt || '').trim()
            || `Проконсультируй по открытой форме. label: «${ctx.label || ctx.path || ''}»; тип: ${ctx.type || 'не указан'}; путь: ${ctx.path || '/'}. Объясни назначение, какие данные здесь представлены и какие действия доступны; если обнаружишь дефект настройки или аномалию — выполни безопасное авто-исправление (autoFix) или автоматически эскалируй ответственному при нехватке прав и сообщи результат.`;
        const title = String(ctx.title || ('Консультация: ' + (ctx.label || ctx.path || 'Форма'))).trim();

        // Если уже открыта задача ровно по этому же запросу и она ещё выполняется — не дублируем
        const nextKey = (ctx.path || '') + ':' + (ctx.viewId || '') + ':' + (ctx.focusSubject || '');
        if (this.taskItem && this.busy && this._lastContextKey && this._lastContextKey === nextKey)
            return this.taskItem;
        this._lastContextKey = nextKey;
        this.startNewChat();
        if (!this.aiChecked || !this.aiAvailable)
            await this._hydrateModel();
        if (this.aiChecked && !this.aiAvailable && this.aiBlocked) {
            this.toast(this._unavailableMessage());
            return null;
        }
        const files = Array.isArray(ctx.files) ? ctx.files : [];
        return this._submitQuestion({ text: prompt, title, files, contextPath: ctx.path || '' });
    },

    /** Быстрый старт из пустого чата: сразу отправляет выбранный сценарий. */
    async askSuggestion(item) {
        const text = String(item?.prompt || '').trim();
        if (!text || this.busy)
            return null;
        await ensureConsultantUI();
        this.uiReady = true;
        if (!this.aiChecked || !this.aiAvailable)
            await this._hydrateModel();
        if (this.aiBlocked) {
            this.toast(this._unavailableMessage());
            return null;
        }
        this.value = '';
        this.files = [];
        return this._submitQuestion({ text, title: item.label || '', contextPath: item.contextPath || '' });
    },

    async send() {
        if (this._sending && !this.taskItem)
            return;
        await ensureConsultantUI();
        this.uiReady = true;
        const bar = this.$('work-prompt-bar');
        const files = bar?.files ?? this.files ?? [];
        const text = String(this.value ?? '').trim();
        if (!text && !files.length)
            return;
        const model = String(this.model || '');
        if (!this.aiChecked || !this.aiAvailable || (bar && String(bar.aiStatusModel || '') !== model))
            await this._hydrateModel();
        const blocked = bar && bar.aiChecked && String(bar.aiStatusModel || '') === model
            ? bar.aiBlocked
            : this.aiBlocked;
        if (blocked) {
            this.toast(this._unavailableMessage());
            return;
        }
        this.value = '';
        this.files = [];
        let spokenText;
        if (this._voice?.speaker?.busy) {
            spokenText = this._voice.speaker.spokenText;
            this._voice.speaker.cancel('barge');
        }
        const sent = await this._submitQuestion({ text, files, voice: !!this.voiceOn, interrupt: true, spokenText });
        if (sent === null && this.aiBlocked) {
            if (!this.value && text)
                this.value = text;
            if (!this.files?.length && files.length)
                this.files = files;
            this.toast(this._unavailableMessage());
        }
        this.async(() => bar?.focusInput?.(), 50);
    },

    async sendVoiceText(text, { voice = true, interrupt = true, spokenText, dialog = 'auto' } = {}) {
        text = String(text ?? '').trim();
        if (!text)
            return null;
        return this._submitQuestion({ text, voice, interrupt, spokenText, dialog });
    },

    async _submitQuestion({ text, title = '', files = [], contextPath = '', voice = false, interrupt = false, spokenText, dialog = '' } = {}) {
        if (this._sending && !this.taskItem)
            return null;
        this._sending = true;
        this.movedNotice = null;
        const normFiles = (Array.isArray(files) ? files : []).map(f => this._normalizeFile(f)).filter(Boolean);
        try {
            await ensureConsultantUI();
            this.uiReady = true;
            await this._hydrateModel();
            if (this.aiBlocked)
                return null;
            const cabinet = await this._getPersonalCabinet();
            if (!cabinet || !(cabinet.DATA?.isUser === true || cabinet.type === '$user'))
                throw new Error('Войдите в систему, чтобы писать ИИ-консультанту (задачи сохраняются в личный кабинет)');
            const cabinetPrefix = String(cabinet.path || '').replace(/\/+$/, '') + '/';
            const location = await _resolveClientLocation?.(200)?.catch?.(() => null);
            const attachments = [];

            // Задачи Консультанта живут строго в ЛК пользователя (/USERS/<uid>): если открытая задача из другого узла — начинаем новую в ЛК
            if (this.taskItem && !String(this.taskItem.path || '').startsWith(cabinetPrefix)) {
                this._unbindTask();
                this.taskItem = null;
            }

            // Если в текущем диалоге уже есть открытая задача .task в ЛК — сохраняем вложения в папку этого таска и отправляем реплику
            if (this.taskItem) {
                if (normFiles.length && typeof this.taskItem.save_file === 'function') {
                    for (const file of normFiles) {
                        const up = await this.taskItem.save_file(file, { ignore_save_logs: true, mainContext: this.taskItem.path });
                        let p = up?.DATA?.logFullPath || up?.DATA?.path || up?.logFullPath || up?.path || '';
                        if (p && typeof p.then === 'function')
                            p = await p;
                        if (typeof p === 'string' && p)
                            attachments.push({ path: p.startsWith('/') ? p : '/' + p, name: file.name });
                    }
                }
                this.optimisticUser(text, attachments, voice);
                const payload = JSON.stringify({
                    prompt: text,
                    attachments,
                    ...(location ? { location, ...(location.tz ? { tz: location.tz } : {}) } : {}),
                    ...(voice ? { voice: true } : {}),
                    ...(interrupt ? { interrupt: true } : {}),
                    ...(spokenText !== undefined ? { spokenText } : {}),
                    ...(voice && dialog ? { dialog } : {}),
                });
                const res = await this.taskItem.fetch('prompt', {}, payload);
                if (res?.busy)
                    this.toast(res.error || 'Консультант занят');
                return this.taskItem;
            }

            // Иначе создаём новый .task строго в личном кабинете пользователя (попадает в личные логи и ленту ЛК)
            this.optimisticUser(text, attachments, voice);
            const rawTitle = title || text.split('\n')[0] || normFiles.map(f => f?.name).filter(Boolean).join(', ') || 'Консультация';
            const safeName = String(rawTitle).replace(/[<>:"/\\|?*\n\r]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 90) || 'Консультация';
            const body = {
                name: safeName,
                title: safeName,
                prompt: text,
                created: Date.now(),
                items: [],
                source: 'consultant',
                ...(location ? { location, ...(location.tz ? { tz: location.tz } : {}) } : {}),
                ...(voice ? { voice: true } : {}),
                ...(voice && dialog ? { dialog } : {}),
            };
            if (this.model)
                body.model = this.model;
            if (contextPath)
                body.contextPath = contextPath;

            const saveParams = {
                encoding: 'utf-8',
                sender: WORK.uid || cabinet?.id || '',
                prompt: text,
                ...(location ? { location: JSON.stringify(location), ...(location.tz ? { tz: location.tz } : {}) } : {}),
                ...(voice ? { voice: true } : {}),
                ...(voice && dialog ? { dialog } : {}),
            };
            if (normFiles.length)
                saveParams.skip_file_handler = true;

            const taskFileObj = new File([JSON.stringify(body, null, 2)], safeName + '.task', { type: 'application/json' });
            const log = await cabinet.save_file(taskFileObj, saveParams);
            let path = log?.DATA?.logFullPath || log?.DATA?.path || log?.logFullPath || log?.path || '';
            if (path && typeof path.then === 'function')
                path = await path;
            path = typeof path === 'string' ? (path.startsWith('/') ? path : '/' + path) : '';
            if (!path)
                throw new Error('Сервер не вернул путь созданной задачи');

            const createdTask = await WORK.get_item(path);
            if (createdTask && normFiles.length) {
                const targetHolder = typeof createdTask.save_file === 'function' ? createdTask : cabinet;
                for (const file of normFiles) {
                    try {
                        const up = await targetHolder.save_file(file, { ignore_save_logs: true, mainContext: path });
                        let p = up?.DATA?.logFullPath || up?.DATA?.path || up?.logFullPath || up?.path || '';
                        if (p && typeof p.then === 'function')
                            p = await p;
                        if (typeof p === 'string' && p)
                            attachments.push({ path: p.startsWith('/') ? p : '/' + p, name: file.name });
                    }
                    catch (upErr) {
                        console.warn('[consultant] attachment upload skipped:', file?.name, upErr?.message || upErr);
                    }
                }
                if (attachments.length) {
                    const includePaths = attachments.map(a => a.path);
                    await cabinet.fetch('append_log_includes', { entryPath: path, includePaths }).catch(() => {});
                }
                await createdTask.fetch('prompt', {}, JSON.stringify({
                    prompt: text,
                    attachments,
                    ...(location ? { location, ...(location.tz ? { tz: location.tz } : {}) } : {}),
                    ...(voice ? { voice: true } : {}),
                    ...(voice && dialog ? { dialog } : {}),
                }));
            }
            if (createdTask)
                this._bindTask(createdTask);
            cabinet.fire?.('changed');
            return createdTask;
        }
        catch (err) {
            console.warn('[consultant] submit error:', err);
            this.optimistic = null;
            this.status = 'idle';
            this.toast('Не удалось отправить: ' + (err?.message || err));
            return null;
        }
        finally {
            this._sending = false;
        }
    },

    _watchPresence() {
        this._presenceIO ??= new IntersectionObserver(entries => {
            this._notifyPresence(entries.some(e => e.isIntersecting));
        });
        this._presenceIO.observe(this);
        this._presenceOnVis = () => this._notifyPresence();
        document.addEventListener('visibilitychange', this._presenceOnVis);
        this._presenceOnSw = e => {
            const msg = e?.data;
            const port = e?.ports?.[0] || msg?.port;
            const mine = this.taskItem?.path;
            if (msg?.type !== 'work:is-task-visible' || !port || !mine || msg.path !== mine)
                return;
            if (this._isOnScreen()) {
                try { port.postMessage({ visible: true }); } catch { /* ignore */ }
            }
        };
        navigator.serviceWorker?.addEventListener?.('message', this._presenceOnSw);
        this.async(() => this._notifyPresence(), 150);
    },
    _unwatchPresence() {
        const p = this.taskItem?.path;
        if (p) globalThis.WORK?.setTaskPresence?.(p, false);
        this._presenceIO?.disconnect();
        this._presenceIO = null;
        if (this._presenceOnVis) document.removeEventListener('visibilitychange', this._presenceOnVis);
        this._presenceOnVis = null;
        if (this._presenceOnSw) navigator.serviceWorker?.removeEventListener?.('message', this._presenceOnSw);
        this._presenceOnSw = null;
    },
    _isOnScreen() {
        if (document.visibilityState !== 'visible' || !this.isConnected)
            return false;
        const r = this.getBoundingClientRect?.();
        if (!r || r.width < 2 || r.height < 2)
            return false;
        const w = window.innerWidth || 0;
        const h = window.innerHeight || 0;
        return r.bottom > 0 && r.right > 0 && r.top < h && r.left < w;
    },
    _notifyPresence(intersecting) {
        const path = this.taskItem?.path;
        if (!path) return;
        const visible = intersecting === false ? false : this._isOnScreen();
        globalThis.WORK?.setTaskPresence?.(path, visible);
        if (!visible) return;
        try {
            navigator.serviceWorker?.ready?.then(reg => reg.active?.postMessage({ type: 'work:task-visible', path })).catch(() => {});
        } catch { /* ignore */ }
    },
    _bindTask(task) {
        const prevPath = this.taskItem?.path;
        if (prevPath && prevPath !== task?.path)
            globalThis.WORK?.setTaskPresence?.(prevPath, false);
        this._unbindTask();
        this.taskItem = task || null;
        this._hasActiveRun = false;
        if (!task) {
            clearInterval(this._runPollTimer);
            this._runPollTimer = null;
            return;
        }
        globalThis.WORK?._subscribeWsPath?.(task.short || task.path);
        this._taskHandlers = {
            'changed': () => { this._lastWsEvent = Date.now(); this._reloadTask(); },
            'task.moved': e => this._handleTaskMoved(e.detail?.value || e.detail),
            'task.delta': e => {
                this._lastWsEvent = Date.now();
                this._hasActiveRun = true;
                this._onDelta(e.detail?.value);
            },
            'chat.start': () => {
                this._lastWsEvent = Date.now();
                this._hasActiveRun = true;
                if (this.status !== 'running')
                    this.status = 'running';
                this._ensureRunPoll();
            },
            'task.state': e => {
                this._lastWsEvent = Date.now();
                const s = e.detail?.value?.status;
                if (s) {
                    const prev = this.status;
                    this.status = s;
                    this._lastDelta = Date.now();
                    if (s === 'running') {
                        this._hasActiveRun = true;
                        this._ensureRunPoll();
                    }
                    else if (s === 'waiting' && (this._hasActiveRun || prev === 'running') && this._isOnScreen()) {
                        this._hasActiveRun = false;
                        _playTaskCompletionClick?.();
                    }
                }
            },
            'chat.done': () => {
                this._lastWsEvent = Date.now();
                if (this._hasActiveRun && this._isOnScreen())
                    _playTaskCompletionClick?.();
                this._hasActiveRun = false;
                this._reloadTask();
            },
        };
        for (const [k, fn] of Object.entries(this._taskHandlers))
            task.listen?.(k, fn);
        this._reloadTask();
        this._ensureRunPoll();
        this._notifyPresence();
    },

    _ensureRunPoll() {
        if (this._runPollTimer)
            return;
        this._runPollTimer = setInterval(() => {
            if (!this.taskItem) {
                clearInterval(this._runPollTimer);
                this._runPollTimer = null;
                return;
            }
            const active = this.status === 'running' || Boolean(this.optimistic) || this.starting;
            if (!active) {
                clearInterval(this._runPollTimer);
                this._runPollTimer = null;
                return;
            }
            const sinceWs = Date.now() - (this._lastWsEvent || 0);
            if (sinceWs >= 1500)
                this._reloadTask();
        }, 1800);
    },

    _unbindTask() {
        clearInterval(this._runPollTimer);
        this._runPollTimer = null;
        const t = this.taskItem;
        if (t && this._taskHandlers) {
            for (const [k, fn] of Object.entries(this._taskHandlers))
                t.unlisten?.(k, fn);
        }
        this._taskHandlers = null;
    },

    _onDelta(d) {
        if (!d?.item)
            return;
        const cur = this.streams[d.item] || {};
        if (d.field === 'tool') {
            this.streams = {
                ...this.streams,
                [d.item]: { ...cur, tool: { name: d.name || '', target: d.target || '', chars: Number(d.chars) || 0 } },
            };
            this._lastDelta = Date.now();
            if (this.status !== 'running')
                this.status = 'running';
            this._stick();
            return;
        }
        if (!d.token)
            return;
        const field = d.field === 'reasoning' ? 'reasoning' : 'content';
        const next = { ...cur, [field]: (cur[field] || '') + d.token };
        if (next.tool)
            delete next.tool;
        this.streams = { ...this.streams, [d.item]: next };
        this._lastDelta = Date.now();
        if (this.status !== 'running')
            this.status = 'running';
        this._stick();
        this._voice?.onDelta({ item: d.item, field });
    },

    _reloadTask() {
        if (!this.taskItem)
            return;
        if (this._loading) {
            this._again = true;
            return;
        }
        this._loading = (async () => {
            let tries = 0;
            try {
                do {
                    this._again = false;
                    try {
                        const stateRes = await this.taskItem?.fetch?.('state').catch(() => null);
                        const isLiveObj = Boolean(stateRes && typeof stateRes === 'object' && 'body' in stateRes);
                        const raw = isLiveObj ? stateRes.body : await this.taskItem?.load();
                        const data = typeof raw === 'string' ? JSON.parse(raw || '{}') : (raw || {});
                        const isRunning = isLiveObj ? Boolean(stateRes.running) : (data.status === 'running');
                        const done = new Set((data.items || []).filter(i => i.type === 'assistant' && (i.durationMs || i.stopped || i.interrupted)).map(i => i.id));
                        if (Object.keys(this.streams).some(id => done.has(id))) {
                            const s = {};
                            for (const [id, v] of Object.entries(this.streams)) {
                                if (!done.has(id))
                                    s[id] = v;
                            }
                            this.streams = s;
                        }
                        this.data = data;
                        const hasAssistant = (data.items || []).some(i => i.type === 'assistant');
                        if (this.items.length)
                            this.optimistic = null;
                        // Пока задача активна на сервере или только что создана (нет ответа и < 15с), не сбрасываем в idle
                        const recentStart = Boolean(data.created && (Date.now() - (+data.created || 0) < 15000) && !hasAssistant);
                        this.status = isRunning
                            ? (data.status === 'waiting' ? 'waiting' : 'running')
                            : (data.status && data.status !== 'idle'
                                ? data.status
                                : ((this.optimistic || (recentStart && data.status !== 'error' && data.status !== 'stopped')) ? 'running' : (data.status || 'idle')));
                        if (this.status === 'running') {
                            this._hasActiveRun = true;
                            this._ensureRunPoll();
                        }
                        this._lastDelta = Date.now();
                        this._stick();
                        this._voice?.onData({ ...data, status: this.status });
                        tries = 0;
                    }
                    catch {
                        if (++tries > 4)
                            break;
                        this._again = true;
                        await new Promise(r => setTimeout(r, 250 * tries));
                    }
                } while (this._again);
            }
            finally {
                this._loading = null;
            }
        })();
    },

    optimisticUser(text, attachments = [], voice = false) {
        if (!text && !attachments?.length)
            return;
        this.optimistic = { id: 'optimistic', type: 'user', content: text, attachments, time: Date.now(), ...(voice ? { voice: true } : {}) };
        this.pinned = true;
        this.status = 'running';
        this._stick();
    },

    stop() {
        if (this.taskItem && this.status === 'running')
            this.taskItem.fetch('stop', {}).catch(() => {});
    },

    toggleGroup(id, open) {
        if (!id)
            return;
        this.groupOpen = { ...this.groupOpen, [id]: open };
    },

    async reply(callId, payload = {}) {
        const res = await this.taskItem?.fetch('approve', {}, JSON.stringify({ call: callId, ...payload }));
        if (res && res.ok === false) {
            this.toast(res.error || 'Не удалось отправить ответ');
            return;
        }
        if (res?.moved?.newPath) {
            await this._handleTaskMoved(res.moved);
            return;
        }
        if (this.taskItem?.path && navigator.serviceWorker?.controller) {
            try {
                navigator.serviceWorker.controller.postMessage({ type: 'work:task-visible', path: this.taskItem.path });
            }
            catch { /* ignore */ }
        }
    },
    async _handleTaskMoved(moved) {
        if (!moved?.newPath || this._movedHandledPath === moved.newPath)
            return;
        this._movedHandledPath = moved.newPath;
        const notice = {
            newPath: moved.newPath,
            targetPath: moved.targetNodePath || '/',
            targetLabel: moved.targetLabel || 'WORK',
            mode: moved.mode || 'move',
        };
        this.movedNotice = notice;
        if (notice.mode === 'move') {
            this._unbindTask();
            this.taskItem = null;
            this.data = null;
            this.streams = {};
            this.optimistic = null;
            this.status = 'idle';
            this.groupOpen = {};
        }
        else {
            await this._reloadTask();
        }
        await this.openMovedTask(notice);
    },
    async openMovedTask(info = this.movedNotice) {
        if (!info?.newPath)
            return;
        await this.openWorkPath(info.targetPath || '/', { view: 'chat', openTaskPath: info.newPath });
    },
    async explainCall(callId) {
        return this.taskItem?.fetch('explain_call', {}, JSON.stringify({ call: callId }));
    },

    async revert(item) {
        if (!item?.id || item.id === 'optimistic' || !this.taskItem)
            return;
        const res = await this.taskItem.fetch('revert', { id: item.id });
        if (res?.prompt != null)
            this.value = res.prompt;
    },

    async unqueue(item) {
        if (!item?.id || !this.taskItem)
            return;
        await this.taskItem.fetch('unqueue', { id: item.id });
    },

    async openWorkPath(path, nav = null) {
        const raw = String(path || '').trim();
        if (!raw)
            return;
        const m = raw.match(/^(.*)\/\.([^/]+)\/history\/[^/]+\/[^/]+$/);
        const targetPath = m ? m[1] + '/' + m[2] : raw;
        let item = targetPath === '/' ? WORK : await WORK.get_item(targetPath);
        if (Array.isArray(item))
            item = item.at(-1) || null;
        if (!item && targetPath !== raw) {
            item = await WORK.get_item(raw);
            if (Array.isArray(item))
                item = item.at(-1) || null;
        }
        if (!item) {
            this.toast('Не найден элемент: ' + targetPath);
            return;
        }
        const exec = window.top?.execute || window.execute;
        if (typeof exec === 'function')
            exec(item, nav || undefined);
    },

    openDoc(doc) {
        if (doc?.path)
            this.openWorkPath(doc.path);
    },

    async openBrowserTab(url = '') {
        if (!this.taskItem) {
            if (url) window.open(url, '_blank');
            return;
        }
        const { openInExplorerTab } = await import('/$server/$folder/lib/open-tab.js');
        await openInExplorerTab(this.taskItem, {
            openDockTab: 'browser',
            ...(url ? { browserUrl: url } : {}),
        });
    },

    _resetAfterHandoff() {
        this._voice?.disable();
        this.voiceOn = false;
        this._bindVoiceBars(null);
        this.startNewChat();
    },

    async openTaskInChat() {
        const exec = window.top?.execute || window.execute;
        if (typeof exec !== 'function')
            return;
        const hadTask = Boolean(this.taskItem?.path);
        let cabinet = await this._getPersonalCabinet();
        if (!cabinet && this.taskItem?.path) {
            const usersRoot = String(globalThis.WORK?.DATA?.users || '').replace(/^\/+|\/+$/g, '');
            const segs = String(this.taskItem.path).split('/').filter(Boolean);
            if (usersRoot && segs[0] === usersRoot && segs[1])
                cabinet = await WORK.get_item('/' + usersRoot + '/' + segs[1]).catch(() => null);
        }
        if (cabinet) {
            await exec(cabinet, {
                view: 'chat',
                ...(this.taskItem?.path ? { openTaskPath: this.taskItem.path } : {}),
            });
            if (hadTask)
                this._resetAfterHandoff();
            return;
        }
        if (this.taskItem) {
            await exec(this.taskItem);
            if (hadTask)
                this._resetAfterHandoff();
            return;
        }
        this.toast('Не удалось определить личный кабинет');
    },

    onScroll(e) {
        if (this._sticking)
            return;
        const el = e.target;
        const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
        const movedUp = this._lastScrollTop != null && el.scrollTop < this._lastScrollTop - 4;
        this._lastScrollTop = el.scrollTop;
        if (dist < 60) {
            if (!this.pinned)
                this.pinned = true;
        }
        else if (movedUp && this.pinned) {
            this.pinned = false;
        }
        this.hasScrollBelow = dist > 80;
    },

    _updateScrollState() {
        const el = this.$('.scroller');
        if (!el || el.clientHeight <= 0) {
            this.hasScrollBelow = false;
            return;
        }
        const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
        this.hasScrollBelow = dist > 80;
    },

    toBottom() {
        this.pinned = true;
        this.hasScrollBelow = false;
        const el = this.$('.scroller');
        if (el) {
            el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
            this._lastScrollTop = el.scrollHeight;
        }
    },

    _stick() {
        if (!this.hasMessages || !this.pinned)
            return;
        cancelAnimationFrame(this._raf);
        this._raf = requestAnimationFrame(() => {
            const el = this.$('.scroller');
            if (!el || !this.hasMessages || !this.pinned)
                return;
            this._sticking = true;
            el.scrollTop = el.scrollHeight;
            this._lastScrollTop = el.scrollTop;
            this.hasScrollBelow = false;
            requestAnimationFrame(() => {
                if (this.hasMessages && this.pinned && el) {
                    el.scrollTop = el.scrollHeight;
                    this._lastScrollTop = el.scrollTop;
                    this.hasScrollBelow = false;
                }
                this._sticking = false;
            });
        });
    },

    toast(text) {
        this.toastText = String(text || '');
        clearTimeout(this._toastT);
        this._toastT = setTimeout(() => { this.toastText = ''; }, 3500);
    },
});
