/**
 * Шапка задачи и панель доков.
 *   microchat-header  — единственная шапка: заголовок, статус, кнопка контекста (кольцо % — показ/скрытие доков), закрыть.
 *                       В странице form (work-form) встраивается в её шапку (slot top-panel) без заголовка.
 *   microchat-dock    — вкладки: «Контекст» (статистика сессии) + доки: файлы, отчёты субагентов, развёрнутые ответы.
 *   microchat-context — статистика: модель, лимит, токены, сообщения, разбивка контекста, исходные сообщения, экспорт.
 *   microchat-doc     — просмотр дока: html/pdf — страница, картинка, markdown, текст; копировать/сохранить/открыть.
 * Состояние (docs, dockOpen, dockTab, stats) — у шелла (file.js); компоненты читают его через shell.
 */
import { extOf, fileUrl, copyText, findShell, fmtTime, fmtTimerClock, fmtWorkDuration, cleanWorkFilePath, linkifyWork, workHref } from './util.js';
import { fmtNum, fmtDate, itemWorkDuration } from './docs.js';
import './browser.js';
import '/$server/$folder/lib/chat-item/chat-item.js';

let snapshotName;
try {
    ({ snapshotName } = await import('/sources/modules/agent/util.js'));
}
catch {
    ({ snapshotName } = await import('../../../../../../../../../../sources/modules/agent/util.js'));
}

const PAGE = ['html', 'htm', 'pdf'];
const OFFICE = ['docx', 'doc', 'rtf', 'odt', 'xlsx', 'xls', 'csv', 'ods', 'pptx', 'ppt', 'odp'];
const BINARY = ['zip', 'rar', '7z', 'tar', 'gz', 'exe', 'dll', 'so', 'bin'];

/** Иконка дока: mediaKind из info()/doc, иначе по расширению для офисных/страничных типов. */
function extIcon(snapshot, mediaKind = '') {
    const kind = String(mediaKind || '').toLowerCase();
    if (kind === 'video')
        return 'carbon:video';
    if (kind === 'image')
        return 'carbon:image';
    const ext = String(snapshot || '').split('.').pop().toLowerCase();
    if (ext === 'pdf')
        return 'carbon:document-pdf';
    if (['xlsx', 'xls', 'csv'].includes(ext))
        return 'carbon:table';
    if (['html', 'htm'].includes(ext))
        return 'carbon:application-web';
    return 'carbon:document';
}

const STATUS = {
    idle: { label: 'Готово', icon: 'carbon:checkmark' },
    running: { label: 'Работает', icon: 'spinners:3-dots-bounce' },
    waiting: { label: 'Ждёт вас', icon: 'carbon:help' },
    needs_review: { label: 'Нужна проверка', icon: 'carbon:warning' },
    stopped: { label: 'Остановлено', icon: 'carbon:pause' },
    error: { label: 'Ошибка', icon: 'carbon:warning' },
    limit: { label: 'Лимит шагов', icon: 'carbon:warning' },
};

ODA({ is: 'microchat-header',
    imports: 'oda//button, oda//icon, ~/lib//prompt-bar, ~/lib//node-explorer',
    template: /*html*/`
        <style>
            :host { @apply --horizontal; align-items: center; gap: 8px; min-width: 0; box-sizing: border-box; }
            :host(:not([inline])) { padding: 4px 8px; min-height: 44px; @apply --accent-invert; box-shadow: 0 2px 6px var(--shadow-color); }
            /* Виджет управляет своим flex; в work-form раскладку шапки задаёт флаг вида topPanelGrow
               (стили work-form), поэтому без !important — иначе он перебивал бы стили формы. */
            :host([inline]) { padding: 0 4px; flex: 1 1 auto; min-width: 0; }
            :host(:not([inline])) .title { text-align: center; font-weight: 600; font-size: 14px; padding: 0 8px; }
            .title { font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
            .header-spacer { flex: 1 1 auto; min-width: 0; }
            .owner-crumb { min-width: 0; max-width: 34vw; flex-shrink: 1; }
            .chip { @apply --chip; background: var(--content-background); color: var(--content-color); }
            .chip-time { font-variant-numeric: tabular-nums; opacity: .88; font-weight: 500; }
            .chip[running] { background: color-mix(in oklch, var(--accent-color) 18%, var(--content-background)); border-color: transparent; }
            .chip[waiting] { background: var(--warning-soft); color: var(--warning-color); border-color: transparent; }
            .chip[bad] { background: var(--error-soft); color: var(--error-color); border-color: transparent; }
            .dialog-btn {
                width: 30px; height: 30px; border-radius: 50%; padding: 0; border: none;
                background: transparent; color: inherit; cursor: pointer;
                display: flex; align-items: center; justify-content: center; opacity: .85;
            }
            .dialog-btn:hover, .dialog-btn[on] { background: color-mix(in oklch, var(--accent-back) 20%, transparent); opacity: 1; }
            .dialog-btn:focus-visible { @apply --focus-ring; }
            .dialog-btn work-voice-bars { width: 18px; height: 18px; }
            .ring {
                position: relative; width: 30px; height: 30px; border: none; padding: 0; border-radius: 50%;
                background: transparent; cursor: pointer; display: flex; align-items: center; justify-content: center; color: inherit;
            }
            .ring:hover, .ring[on] { background: color-mix(in oklch, var(--accent-back) 20%, transparent); }
            .ring[on] { background: color-mix(in oklch, var(--accent-back) 26%, transparent); box-shadow: inset 0 0 0 1px color-mix(in oklch, var(--accent-back) 40%, transparent); }
            .ring:focus-visible { @apply --focus-ring; }
            .ring svg { position: absolute; inset: 3px; transform: rotate(-90deg); }
            .ring span { font-size: 8px; font-weight: 700; }
            oda-button { border-radius: var(--radius-s); padding: 2px; }
            oda-button[on] { background: color-mix(in oklch, var(--accent-back) 20%, transparent); }
            .close-btn { border-radius: 50% !important; flex-shrink: 0; }
        </style>
        <item-node-explorer class="owner-crumb" no-flex ~if="!inline && ownerPoint" :$item="ownerPoint"></item-node-explorer>
        <span class="title" ~if="!inline" :title="title">{{title}}</span>
        <span class="chip" no-flex :running="status === 'running'" :waiting="status === 'waiting'" :bad="status === 'error' || status === 'limit' || status === 'needs_review'" :title="chipTitle">
            <oda-icon :icon="statusMeta.icon" :icon-size="12"></oda-icon>{{statusMeta.label}}<span class="chip-time" ~if="chipTime"> · {{chipTime}}</span>
        </span>
        <div class="header-spacer" flex></div>
        <button class="dialog-btn" no-flex ~if="canVoice" :on="voiceOn" :title="voiceOn ? 'Выключить голосовой диалог' : 'Голосовой диалог: говорите с агентом'" :aria-pressed="voiceOn ? 'true' : 'false'" @tap="toggleVoice">
            <work-voice-bars :on="voiceOn"></work-voice-bars>
        </button>
        <button class="ring" no-flex :on="dockOpen" :title="ringTitle" @tap="toggleDock">
            <svg viewBox="0 0 24 24" width="24" height="24">
                <circle cx="12" cy="12" r="10" fill="none" stroke="currentColor" stroke-opacity=".28" stroke-width="2.5"></circle>
                <circle cx="12" cy="12" r="10" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"
                    :stroke-dasharray="dash"></circle>
            </svg>
            <span>{{pct}}</span>
        </button>
        <oda-button no-flex ~if="canEnablePush" icon="carbon:notification" :icon-size="17" title="Включить уведомления задач" @tap="enablePush"></oda-button>
        <oda-button class="close-btn" no-flex ~if="closable" error content-invert icon="icons:close" :icon-size="18" title="Закрыть" @tap="close"></oda-button>
    `,
    shell: null,
    inline: { $attr: true, $def: false },
    get ownerPoint() { return this.shell?.ownerPoint || null; },
    attached() {
        this.shell ??= findShell(this);
        if (!this.inline)
            this.setAttribute('accent-invert', '');
        if (this.shell?.voiceOn && this.shell?._voice)
            this.bindVoice(this.shell._voice);
    },
    detached() {
        this.bindVoice(null);
    },
    get canVoice() {
        return !!(navigator.mediaDevices?.getUserMedia || window.SpeechRecognition || window.webkitSpeechRecognition);
    },
    get voiceOn() { return !!this.shell?.voiceOn; },
    toggleVoice() { this.shell?.toggleVoice(!this.voiceOn); },
    setDialogLevel(v) { this.$('work-voice-bars')?.setLevel(v); },
    /** Полосы кнопки в шапке движутся в такт голосу: свой голос, пока слушаем, и речь агента, пока он говорит. */
    bindVoice(v) {
        for (const [k, fn] of Object.entries(this._vOn || {}))
            this._v?.removeEventListener(k, fn);
        this._vOn = this._v = null;
        this.setDialogLevel(0);
        if (!v)
            return;
        let user = 0, speech = 0, state = v.state;
        const push = () => this.setDialogLevel(state === 'speaking' ? speech : user);
        this._v = v;
        this._vOn = {
            level: e => { user = e.detail; push(); },
            speechlevel: e => { speech = e.detail; push(); },
            state: e => { state = e.detail; push(); },
        };
        for (const [k, fn] of Object.entries(this._vOn))
            v.addEventListener(k, fn);
    },
    get title() { return this.shell?.title || 'Задача'; },
    get status() { return this.shell?.status || 'idle'; },
    get statusMeta() {
        if (this.status === 'idle' && this.shell?.data && !this.shell.items?.length)
            return { label: 'Новая', icon: 'carbon:add-alt' };
        return STATUS[this.status] || STATUS.idle;
    },
    get stats() { return this.shell?.stats; },
    get chipTime() {
        const s = this.stats;
        if (!s)
            return '';
        if (this.status === 'running')
            return fmtTimerClock(s.runActiveMs);
        const total = Number(s.activeMs) || 0;
        return total > 0 ? fmtWorkDuration(total) : '';
    },
    get chipTitle() {
        const s = this.stats;
        if (!s)
            return this.statusMeta?.label || '';
        const total = fmtWorkDuration(s.activeMs) || '0с';
        const model = fmtWorkDuration(s.modelMs) || '0с';
        const tools = fmtWorkDuration(s.toolsMs) || '0с';
        if (this.status === 'running') {
            return `Текущий запуск: ${fmtTimerClock(s.runActiveMs)}\nВсего в сессии: ${total}`;
        }
        return s.activeMs > 0
            ? `Время работы: ${total}\nМодель: ${model} · Инструменты: ${tools}`
            : (this.statusMeta?.label || '');
    },
    get pct() { return (this.stats?.pct ?? 0) + '%'; },
    get dash() {
        const c = 2 * Math.PI * 10;
        const v = Math.max(0, Math.min(100, this.stats?.pct || 0)) / 100 * c;
        return v.toFixed(1) + ' ' + c.toFixed(1);
    },
    get dockOpen() { return !!this.shell?.dockOpen; },
    get dockTab() { return this.shell?.dockTab || 'context'; },
    get hasComputer() { return !!this.shell?.computer?.used; },
    get monitorLive() { return this.shell?.computerState === 'running'; },
    get fileCount() { return this.shell?.files?.length || 0; },
    get resultsCount() { return (this.shell?.results || this.shell?.data?.results || []).length; },
    get fresh() { return !(this.dockOpen && this.dockTab === 'files') && !!this.shell?.freshDocs; },
    get closable() { return !!this.shell?.closable && !this.inline; },
    pushEnabled: false,
    get canEnablePush() { return !this.pushEnabled && typeof Notification !== 'undefined' && Notification.permission !== 'granted'; },
    async enablePush() {
        const ok = await window.WORK?.top?.WORK?.enableTaskNotifications?.(true);
        this.pushEnabled = !!ok;
        if (!ok)
            ODA.showMessage?.('Уведомления не включены: проверьте разрешение браузера и вход в WORK');
    },
    get ringTitle() {
        const s = this.stats;
        return 'Контекст: ' + fmtNum(s?.used) + (s?.limit ? ' из ' + fmtNum(s.limit) : '') + ' токенов\nПоказать/скрыть контекст';
    },
    get monitorTitle() {
        return this.monitorLive ? 'Монитор: компьютер запущен' : (this.hasComputer ? 'Монитор: компьютер агента' : 'Монитор (компьютер ещё не запускался)');
    },
    get filesTitle() {
        return this.fileCount ? 'Файлы задачи: ' + this.fileCount : 'Файлы задачи';
    },
    get resultsTitle() {
        return this.resultsCount ? 'Результаты работы: ' + this.resultsCount : 'Результаты работы';
    },
    openTab(tab) {
        if (typeof this.shell?.openDockTab === 'function') {
            this.shell.openDockTab(tab);
            return;
        }
        this.shell?.selectTab?.(tab);
        this.shell?.toggleDock?.(true);
    },
    toggleDock() { this.shell?.toggleDock(); },
    close() { this.shell?.closeView(); },
});

ODA({ is: 'microchat-dock',
    imports: 'oda//button, oda//icon, oda//tabs',
    template: /*html*/`
        <style>
            :host { @apply --vertical; overflow: hidden; min-width: 0; border-left: 1px solid var(--border-color); background: var(--content-background); }
            .tabs-bar { @apply --horizontal-center; background: var(--subtle-background); border-bottom: 1px solid var(--subtle-border); gap: 4px; padding-right: 6px; }
            .tabs-bar oda-tabs { border-bottom: none; min-width: 0; }
            .sheet { overflow: hidden; min-height: 0; }
        </style>
        <div class="tabs-bar" no-flex>
            <oda-tabs class="tabs" flex variant="bar" compact :allow-list="false"
                :items="tabs" :focused-index="dockTabIndex"
                @tab-select="onDockTabSelect($event)"></oda-tabs>
            <oda-button no-flex icon="icons:close" :icon-size="16" title="Скрыть доки" @tap="hide" style="border-radius: 8px;"></oda-button>
        </div>
        <div class="sheet" flex vertical>
            <div flex vertical ~if="tab === 'context'" style="min-height:0"><microchat-context flex></microchat-context></div>
            <div flex vertical ~if="tab === 'browser'" style="min-height:0"><microchat-browser flex></microchat-browser></div>
            <div flex vertical ~if="tab === 'monitor'" style="min-height:0"><microchat-monitor flex></microchat-monitor></div>
            <div flex vertical ~if="tab === 'files'" style="min-height:0"><microchat-files flex></microchat-files></div>
            <div flex vertical ~if="tab === 'results'" style="min-height:0"><microchat-results flex></microchat-results></div>
        </div>
    `,
    get shell() { return findShell(this); },
    get docs() { return this.shell?.docs || []; },
    /** Опубликованные результаты (из shell.results / data.results). */
    get results() { return this.shell?.results || this.shell?.data?.results || []; },
    /** Вкладка живёт в шелле (dockTab): openDoc и новые файлы переключают её оттуда. */
    get tab() { return this.shell?.dockTab || 'context'; },
    /** Встроенный браузер использовался или открыт. */
    get hasBrowser() { return Boolean(this.shell?.hasBrowser); },
    /** Компьютер использовался в задаче — «Монитор» есть и после его удаления (скриншоты и команды остаются в ленте). */
    get hasComputer() { return !!this.shell?.computer?.used; },
    get hasResults() { return this.results.length > 0; },
    get fileCount() { return this.shell?.files?.length || 0; },
    get tabs() {
        const list = [{ id: 'context', label: 'Контекст', icon: 'carbon:chart-pie', title: 'Статистика сессии' }];
        if (this.hasBrowser || this.tab === 'browser')
            list.push({ id: 'browser', label: 'Браузер', icon: 'carbon:application-web', title: 'Встроенный прокси-браузер' });
        if (this.hasComputer || this.tab === 'monitor')
            list.push({ id: 'monitor', label: 'Монитор', icon: 'carbon:screen', title: 'Компьютер агента' });
        if (this.fileCount || this.tab === 'files')
            list.push({ id: 'files', label: 'Файлы', icon: 'carbon:folder', title: 'Файлы задачи: ваши вложения и созданное агентом', count: this.fileCount || undefined });
        if (this.hasResults || this.tab === 'results')
            list.push({ id: 'results', label: 'Результаты', icon: 'carbon:report', title: 'Результаты работы', count: this.results.length || undefined });
        return list;
    },
    get dockTabIndex() {
        const idx = this.tabs.findIndex(t => t.id === this.tab);
        return idx >= 0 ? idx : 0;
    },
    onDockTabSelect(e) {
        const item = e?.detail?.item || this.tabs?.[e?.detail?.index];
        if (item?.id)
            this.select(item.id);
    },
    select(key) { this.shell?.selectTab(key, true); },
    tabKey(e, key) {
        if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            this.select(key);
        }
    },
    hide() { findShell(this)?.toggleDock(false); },
});

ODA({ is: 'microchat-context',
    imports: 'oda//button, oda//icon',
    template: /*html*/`
        <style>
            :host { @apply --vertical; overflow-y: auto; padding: 16px 20px 24px; gap: 20px; font-size: small; user-select: text; }
            .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(170px, 1fr)); gap: 16px 24px; }
            .k { @apply --muted; font-size: x-small; margin-bottom: 2px; }
            .v { font-size: 15px; font-weight: 600; font-variant-numeric: tabular-nums; overflow: hidden; text-overflow: ellipsis; }
            .sub { @apply --muted; font-size: 11px; margin-top: 2px; font-variant-numeric: tabular-nums; }
            .cap { @apply --muted; font-size: x-small; text-transform: uppercase; letter-spacing: .05em; margin-bottom: 8px; }
            .bar { @apply --horizontal; height: 10px; border-radius: 5px; overflow: hidden; background: var(--subtle-border); }
            .bar div { height: 100%; }
            .legend { @apply --horizontal; flex-wrap: wrap; gap: 6px 14px; margin-top: 8px; }
            .legend span { @apply --horizontal; align-items: center; gap: 6px; }
            .legend i { width: 8px; height: 8px; border-radius: 50%; display: inline-block; }
            .msgs { @apply --vertical; border: 1px solid var(--subtle-border); border-radius: var(--radius-m); overflow: hidden; }
            .msg { border-bottom: 1px solid var(--subtle-border); }
            .msg:last-child { border-bottom: none; }
            .msg .row { @apply --horizontal; align-items: center; gap: 8px; padding: 7px 12px; cursor: pointer; }
            .msg .row:hover { background: var(--code-background); }
            .msg .row b { font-weight: 600; }
            .msg .row .id { @apply --muted; font-family: var(--font-mono); font-size: x-small; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
            .msg .row .meta-r { @apply --horizontal; align-items: center; gap: 8px; margin-left: auto; flex-shrink: 0; }
            .msg .row .dur { @apply --muted; font-size: x-small; white-space: nowrap; font-variant-numeric: tabular-nums; }
            .msg .row .t { @apply --muted; font-size: x-small; white-space: nowrap; }
            pre { margin: 0; padding: 8px 12px; background: var(--code-background); font-family: var(--font-mono); font-size: 11px; max-height: 320px; overflow: auto; white-space: pre-wrap; word-break: break-word; }
            .head { @apply --horizontal; align-items: center; gap: 8px; flex-wrap: wrap; }
            .head-actions { @apply --horizontal; align-items: center; gap: 6px; }
            .head oda-button { border-radius: var(--radius-s); padding: 2px 8px; font-size: x-small; }
            .review-btn { border: 1px solid color-mix(in oklch, var(--accent-color) 40%, transparent); color: var(--accent-color); }
        </style>
        <div class="grid">
            <div><div class="k">Сессия</div><div class="v" :title="s.title">{{s.title}}</div></div>
            <div><div class="k">Сообщения</div><div class="v">{{fmtNum(s.items)}}</div></div>
            <div><div class="k">Провайдер</div><div class="v">{{s.provider}}</div></div>
            <div><div class="k">Модель</div><div class="v" :title="s.model">{{s.modelName}}</div></div>
            <div><div class="k">Лимит контекста</div><div class="v">{{s.limit ? fmtNum(s.limit) : '—'}}</div></div>
            <div><div class="k">Использование</div><div class="v">{{s.pct}}% · {{fmtNum(s.used)}}</div></div>
            <div>
                <div class="k">Всего токенов</div>
                <div class="v">{{fmtNum(s.total)}}</div>
                <div class="sub" ~if="s.retries?.count">в т.ч. повторы: {{fmtNum((s.retries.input || 0) + (s.retries.output || 0))}}</div>
            </div>
            <div><div class="k">Входные токены</div><div class="v">{{fmtNum(s.input)}}</div></div>
            <div><div class="k">Выходные токены</div><div class="v">{{fmtNum(s.output)}}</div></div>
            <div><div class="k">Рассуждение (оценка)</div><div class="v">{{fmtNum(s.reasoning)}}</div></div>
            <div><div class="k">Сообщения пользователя</div><div class="v">{{fmtNum(s.users)}}</div></div>
            <div><div class="k">Ходы агента</div><div class="v">{{fmtNum(s.assistant)}}</div></div>
            <div><div class="k">Вызовы инструментов</div><div class="v">{{fmtNum(s.calls)}}{{s.callErrors ? ' · ошибок ' + s.callErrors : ''}}</div></div>
            <div><div class="k">Сжато элементов</div><div class="v">{{fmtNum(s.compacted)}}{{s.clipped ? ' · урезано ' + fmtNum(s.clipped) : ''}}</div></div>
            <div><div class="k">Сессия создана</div><div class="v">{{fmtDate(s.created)}}</div></div>
            <div><div class="k">Последняя активность</div><div class="v">{{fmtDate(s.updated)}}</div></div>
            <div>
                <div class="k">Время работы</div>
                <div class="v">{{s.activeMs ? fmtWorkDuration(s.activeMs) : '—'}}</div>
                <div class="sub" ~if="s.modelMs || s.toolsMs || s.retries?.count">Модель: {{fmtWorkDuration(s.modelMs) || '0с'}} · Инструменты: {{fmtWorkDuration(s.toolsMs) || '0с'}}<span ~if="s.retries?.count"> · Повторы ({{fmtNum(s.retries.count)}}): {{fmtWorkDuration(s.retries.durationMs) || '0с'}}</span></div>
            </div>
        </div>
        <div ~if="s.parts?.length">
            <div class="cap">Разбивка контекста (последний ход, оценка)</div>
            <div class="bar"><div ~for="s.parts" ~style="{width: $for.item.pct + '%', background: $for.item.color}" :title="$for.item.label + ': ' + $for.item.tokens"></div></div>
            <div class="legend"><span ~for="s.parts"><i ~style="{background: $for.item.color}"></i>{{$for.item.label}} {{$for.item.pct}}%</span></div>
        </div>
        <div>
            <div class="head">
                <div class="cap" flex>Исходные сообщения</div>
                <div class="head-actions">
                    <oda-button ~if="canReview" class="review-btn" icon="carbon:analytics" :icon-size="14" label="ИИ разбор" title="Разобрать задачу с помощью ИИ и найти системную причину" @tap="openReviewDialog"></oda-button>
                    <oda-button icon="carbon:download" :icon-size="14" label="Экспортировать сессию" @tap="exportSession"></oda-button>
                </div>
            </div>
            <div class="msgs">
                <div class="msg" ~for="items">
                    <div class="row" @tap="toggle($for.item.id)">
                        <b>{{$for.item.type}}</b><span class="id">• {{$for.item.id}}</span>
                        <span class="meta-r">
                            <span class="dur" ~if="itemDuration($for.item)">{{itemDuration($for.item)}}</span>
                            <span class="t">{{fmtDate($for.item.time)}}</span>
                        </span>
                        <oda-icon :icon="openId === $for.item.id ? 'carbon:chevron-up' : 'carbon:chevron-down'" :icon-size="12"></oda-icon>
                    </div>
                    <pre ~if="openId === $for.item.id">{{json($for.item)}}</pre>
                </div>
            </div>
        </div>
    `,
    openId: '',
    reviewOptions: null,
    fmtNum,
    fmtDate,
    fmtWorkDuration,
    attached() {
        this._loadReviewOptions();
    },
    get s() { return this.$pdp?.stats || {}; },
    get items() { return this.$pdp?.data?.items || []; },
    get canReview() {
        const p = this.$pdp?.$item?.path || this.$pdp?.$item?.short || '';
        if (p && p !== this._reviewLoadedFor)
            this.async(() => this._loadReviewOptions(), 0);
        return Boolean(this.reviewOptions?.allowed && this.reviewOptions?.points?.length);
    },
    async _loadReviewOptions() {
        const item = this.$pdp?.$item;
        const p = item?.path || item?.short || '';
        if (!item || typeof item.fetch !== 'function' || !p)
            return;
        if (this._reviewLoadingFor === p)
            return;
        this._reviewLoadedFor = p;
        this._reviewLoadingFor = p;
        try {
            const res = await item.fetch('review_options');
            if ((this.$pdp?.$item?.path || this.$pdp?.$item?.short || '') === p)
                this.reviewOptions = res && typeof res === 'object' ? res : null;
        }
        catch {
            if ((this.$pdp?.$item?.path || this.$pdp?.$item?.short || '') === p)
                this.reviewOptions = null;
        }
        finally {
            if (this._reviewLoadingFor === p)
                this._reviewLoadingFor = '';
        }
    },
    itemDuration(item) {
        const ms = itemWorkDuration(item);
        return ms > 0 ? fmtWorkDuration(ms) : '';
    },
    openReviewDialog() {
        const item = this.$pdp?.$item;
        if (!item || !this.canReview)
            return;
        const shell = findShell(this);
        const dlg = document.createElement('microchat-review-dialog');
        dlg.item = item;
        dlg.shell = shell;
        dlg.taskStatus = shell?.status || 'idle';
        dlg.options = this.reviewOptions;
        document.body.appendChild(dlg);
    },
    toggle(id) { this.openId = this.openId === id ? '' : id; },
    json(v) { return JSON.stringify(v, null, 2); },
    exportSession() {
        const data = this.$pdp?.data;
        if (!data)
            return;
        const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = (String(this.s.title || 'task').replace(/[\\/:*?"<>|\n]+/g, ' ').slice(0, 60).trim() || 'task') + '.task.json';
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    },
});

ODA({ is: 'microchat-monitor',
    imports: 'oda//button, oda//icon, oda//splitter',
    template: /*html*/`
        <style>
            :host { @apply --vertical; overflow: hidden; min-width: 0; min-height: 0; }
            .bar { @apply --horizontal-center; @apply --light; @apply --border-bottom; gap: 8px; padding: 3px 8px; box-sizing: border-box; flex-shrink: 0; min-width: 0; }
            .bar b { font-size: small; font-weight: 600; white-space: nowrap; }
            .bar oda-button { border-radius: var(--radius-s); padding: 2px; }
            .state { @apply --chip; font-size: x-small; white-space: nowrap; }
            .state[live] { background: var(--success-soft); border-color: transparent; }
            .screen { @apply --vertical; flex: 1; min-height: 110px; min-width: 0; overflow: hidden; position: relative; }
            .live { background: #111; }
            .live iframe { border: none; width: 100%; height: 100%; position: absolute; inset: 0; }
            .off { @apply --vertical; flex: 1; min-height: 0; overflow-y: auto; align-items: center; justify-content: center; gap: 12px; padding: 18px 14px; font-size: small; box-sizing: border-box; }
            .off[has-shot] { align-items: stretch; justify-content: flex-start; padding: 12px; }
            .empty { @apply --vertical; align-items: center; gap: 8px; text-align: center; max-width: 320px; }
            .empty oda-icon { opacity: .35; }
            .note { @apply --muted; line-height: 1.45; }
            .shot { width: 100%; border: 1px solid var(--subtle-border); border-radius: var(--radius-s); background: #111; display: block; }
            .cap { @apply --muted; font-size: x-small; margin-top: 4px; }
            .thumbs { @apply --horizontal; gap: 6px; overflow-x: auto; padding-bottom: 4px; flex-shrink: 0; }
            .thumb { flex: none; width: 96px; height: 60px; object-fit: cover; border-radius: var(--radius-xs); border: 2px solid transparent; cursor: pointer; background: #111; opacity: .7; }
            .thumb[on] { border-color: var(--accent-color); opacity: 1; }
            oda-splitter { background: var(--subtle-border, var(--border-color)); flex-shrink: 0; }
            .console { @apply --vertical; flex-shrink: 0; min-width: 0; min-height: 30px; overflow: hidden; background: var(--content-background); border-top: 1px solid var(--border-color); box-sizing: border-box; }
            .console-head { @apply --horizontal-center; gap: 6px; height: 30px; padding: 0 8px; background: var(--subtle-background); border-bottom: 1px solid var(--subtle-border); flex-shrink: 0; cursor: pointer; user-select: none; font-size: 12px; box-sizing: border-box; }
            .console-head b { font-weight: 600; white-space: nowrap; }
            .console-cnt { @apply --muted; font-size: 11px; white-space: nowrap; }
            .console-err { font-size: 11px; color: var(--error-color); font-weight: 600; white-space: nowrap; }
            .cmds { @apply --vertical; flex: 1; min-height: 0; min-width: 0; overflow-y: auto; overflow-x: hidden; }
            .cmd { @apply --vertical; border-bottom: 1px solid var(--subtle-border); min-width: 0; flex-shrink: 0; }
            .cmd:last-child { border-bottom: none; }
            .cmd-row { @apply --horizontal-center; gap: 6px; padding: 5px 10px; min-width: 0; cursor: pointer; }
            .cmd-row:hover { background: var(--code-background); }
            .cmd-st { width: 14px; text-align: center; font-size: 11px; flex-shrink: 0; opacity: .8; }
            .cmd-st[err] { color: var(--error-color); opacity: 1; font-weight: 700; }
            .cmd-st[ok] { color: var(--success-color); opacity: 1; }
            .cmd-lbl { font-weight: 600; font-size: 12px; white-space: nowrap; flex-shrink: 0; }
            .cmd-target { @apply --muted; font-family: var(--font-mono); font-size: 11.5px; flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
            .cmd-time { @apply --muted; font-size: 10.5px; white-space: nowrap; flex-shrink: 0; }
            .cmd-full { margin: 0; padding: 6px 10px 8px 30px; background: var(--code-background); font-family: var(--font-mono); font-size: 11px; white-space: pre-wrap; word-break: break-word; border-top: 1px dashed var(--subtle-border); user-select: text; }
        </style>
        <div class="bar" no-flex>
            <b>Компьютер «{{name}}»</b>
            <span class="state" :live="live">{{stateLabel}}{{isHumanControl ? ' · вы управляете' : ''}}</span>
            <div flex></div>
            <oda-button no-flex ~if="live" :accent-invert="!isHumanControl" :label="isHumanControl ? 'Вернуть агенту' : 'Взять управление'" @tap="toggleControl"></oda-button>
            <oda-button no-flex icon="carbon:renew" :icon-size="15" title="Проверить экран" @tap="refresh"></oda-button>
            <oda-button no-flex ~if="live" icon="carbon:launch" :icon-size="16" title="Открыть в новой вкладке" @tap="launch"></oda-button>
        </div>
        <div class="screen">
            <div class="screen live" ~if="live"><iframe :src="src"></iframe></div>
            <div class="off" :has-shot="!!shot" ~if="!live">
                <div ~if="shot">
                    <img class="shot" :src="shot.url" :alt="shot.label">
                    <div class="cap">{{shot.label}} · {{fmtTime(shot.time)}} · {{offNote}}</div>
                </div>
                <div class="thumbs" ~if="screens.length > 1">
                    <img class="thumb" ~for="screens" :src="$for.item.url" :on="$for.index === shotIndex" :title="$for.item.label" @tap="pick($for.index)">
                </div>
                <div class="empty" ~if="!shot">
                    <oda-icon icon="carbon:screen-off" :icon-size="36"></oda-icon>
                    <div class="note">{{offNote}}</div>
                </div>
            </div>
        </div>
        <oda-splitter top ::height="consoleHeight" :min="96" :max="420" ~if="commands.length && !consoleCollapsed"></oda-splitter>
        <div class="console" ~if="commands.length" ~style="consoleStyle">
            <div class="console-head" @tap="toggleConsole" :title="consoleCollapsed ? 'Развернуть логи песочницы' : 'Свернуть логи песочницы'">
                <oda-icon icon="carbon:terminal" :icon-size="13"></oda-icon>
                <b>Консоль</b>
                <span class="console-cnt">({{commands.length}})</span>
                <span class="console-err" ~if="errorCount">· ошибок: {{errorCount}}</span>
                <div flex></div>
                <oda-icon :icon="consoleCollapsed ? 'icons:chevron-right:-90' : 'icons:chevron-right:90'" :icon-size="14"></oda-icon>
            </div>
            <div class="cmds" ~if="!consoleCollapsed">
                <div class="cmd" ~for="commands">
                    <div class="cmd-row" :title="$for.item.target" @tap="toggleCmd($for.index)">
                        <span class="cmd-st" :err="$for.item.status === 'error'" :ok="$for.item.status === 'ok'">{{$for.item.status === 'error' ? '!' : ($for.item.status === 'ok' ? '✓' : '⋯')}}</span>
                        <span class="cmd-lbl">{{$for.item.label}}</span>
                        <span class="cmd-target">{{$for.item.target || '—'}}</span>
                        <span class="cmd-time" ~if="$for.item.time">{{fmtClock($for.item.time)}}</span>
                    </div>
                    <pre class="cmd-full" ~if="expandedCmd === $for.index && $for.item.target">{{$for.item.target}}</pre>
                </div>
            </div>
        </div>
    `,
    fmtTime,
    picked: -1,
    consoleHeight: { $def: 190, $save: true },
    consoleCollapsed: { $def: false, $save: true },
    expandedCmd: -1,
    get shell() { return findShell(this); },
    get computer() { return this.shell?.computer || { name: 'main', commands: [], screens: [] }; },
    get name() { return this.computer.name; },
    get live() { return this.shell?.computerState === 'running'; },
    get isHumanControl() { return this.shell?.computerControl === 'human'; },
    toggleControl() { this.shell?.setComputerControl?.(this.isHumanControl ? 'agent' : 'human'); },
    get stateLabel() {
        const s = this.shell?.computerState;
        if (!this.shell?.computerChecked)
            return 'проверяю…';
        return s === 'running' ? 'работает' : s === 'stopped' ? 'остановлен' : 'не запущен';
    },
    get offNote() {
        const s = this.shell?.computerState;
        if (!this.shell?.computerChecked)
            return 'Подключаюсь к экрану компьютера…';
        return s === 'stopped'
            ? 'Компьютер выключен — экран запустится при следующем действии агента.'
            : 'Компьютер больше не запущен.';
    },
    get consoleStyle() {
        return this.consoleCollapsed ? { height: '30px' } : { height: (Number(this.consoleHeight) || 190) + 'px' };
    },
    get screens() { return this.computer.screens; },
    get commands() { return (this.computer.commands || []).slice(-30).reverse(); },
    get errorCount() { return (this.computer.commands || []).filter(c => c.status === 'error').length; },
    get shotIndex() { return this.picked >= 0 && this.picked < this.screens.length ? this.picked : this.screens.length - 1; },
    get shot() { return this.screens[this.shotIndex] || null; },
    pick(i) { this.picked = i; },
    toggleConsole() { this.consoleCollapsed = !this.consoleCollapsed; },
    toggleCmd(idx) { this.expandedCmd = this.expandedCmd === idx ? -1 : idx; },
    fmtClock(ms) {
        try { return new Date(ms).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', second: '2-digit' }); }
        catch { return ''; }
    },
    refresh() { this.shell?._checkComputer?.(); },
    get src() { return location.origin + '/~computer/' + encodeURIComponent(this.name) + (this.shell?.computerQuery || ''); },
    launch() { window.open(this.src, 'work-computer'); },
});

ODA({ is: 'microchat-results',
    imports: 'oda//button, oda//icon, oda//markdown//markdown-viewer',
    template: /*html*/`
        <style>
            :host { @apply --vertical; overflow: hidden; min-width: 0; }
            .sel-bar { @apply --horizontal-center; @apply --light; @apply --border-bottom; gap: 4px; padding: 3px 8px; box-sizing: border-box; }
            .sel { @apply --horizontal-center; justify-content: space-between; gap: 8px; font-size: small; user-select: none; flex: 1; min-width: 0; }
            .sel-center { @apply --horizontal-center; justify-content: center; gap: 6px; flex: 1; min-width: 0; overflow: hidden; text-align: center; }
            .sel .name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; }
            .sel .cnt { @apply --muted; font-size: x-small; white-space: nowrap; flex-shrink: 0; }
            .arr { @apply --content; @apply --border; cursor: pointer; padding: 2px 8px; color: inherit; line-height: 1.2; border-radius: 0; flex-shrink: 0; }
            .arr:hover:not(:disabled) { @apply --hover; }
            .arr:disabled { opacity: .35; cursor: default; }
            .body { overflow: auto; min-height: 0; flex: 1; }
            .empty { @apply --muted; text-align: center; padding: 40px 20px; }
        </style>
        <div class="sel-bar" no-flex ~if="items.length">
            <div class="sel" flex>
                <button class="arr" :disabled="idx <= 0" @tap="prev" title="Предыдущий" aria-label="Предыдущий результат">‹</button>
                <div class="sel-center">
                    <span class="name" :title="cur?.title">{{cur?.title}}</span>
                    <span class="cnt" ~if="items.length > 1">{{idx + 1}} из {{items.length}}</span>
                </div>
                <button class="arr" :disabled="idx >= items.length - 1" @tap="next" title="Следующий" aria-label="Следующий результат">›</button>
            </div>
        </div>
        <div class="body" flex vertical>
            <div class="empty" ~if="!items.length">Результатов пока нет</div>
            <microchat-doc flex ~if="curDoc" :doc="curDoc"></microchat-doc>
        </div>
    `,
    pickedKey: '',
    pickedAt: 0,
    get shell() { return findShell(this); },
    /** Опубликованные результаты (shell.results / data.results, стабилизированные без моргания). */
    get items() {
        const shell = this.shell;
        const mapped = shell?.results || (shell?.data?.results || []).filter(r => r?.snapshot).map(r => {
            const real = cleanWorkFilePath(r.snapshot) || r.snapshot;
            return {
                key: 'result:' + r.snapshot,
                kind: 'file',
                path: real,
                snapshot: r.snapshot,
                title: r.title || snapshotName(r.snapshot),
                time: r.time,
                published: true,
            };
        });
        const next = [...mapped];
        const prev = this._itemsList;
        if (Array.isArray(prev) && prev.length === next.length && prev.every((d, i) => d === next[i]))
            return prev;
        this._itemsList = next;
        return next;
    },
    /** Выбор: последний сделанный человеком; запрос шелла (новый результат) новее — он главнее; иначе — самый новый результат. */
    get selectedKey() {
        const fromShell = this.shell?.resultKey;
        return this.pickedAt >= (this.shell?.resultKeyAt || 0) ? this.pickedKey : fromShell;
    },
    get idx() {
        const i = this.items.findIndex(x => x.key === this.selectedKey);
        return i >= 0 ? i : this.items.length - 1;
    },
    get cur() { return this.items[this.idx] || null; },
    get curDoc() {
        const item = this.cur;
        if (!item)
            return null;
        if (item.kind === 'text')
            return item;
        // тот же объект, пока результат не изменился: microchat-doc перезагружает текст при каждой смене doc
        const cache = this._docs ??= new Map();
        const key = item.key + '|' + item.path;
        if (!cache.has(key))
            cache.set(key, { kind: 'file', path: item.path, snapshot: item.snapshot, title: item.title, time: item.time, published: true });
        return cache.get(key);
    },
    go(i) {
        const item = this.items[i];
        if (!item)
            return;
        this.pickedKey = item.key;
        this.pickedAt = Date.now();
    },
    prev() { this.go(this.idx - 1); },
    next() { this.go(this.idx + 1); },
});

ODA({ is: 'microchat-files',
    imports: 'oda//button, oda//icon',
    template: /*html*/`
        <style>
            :host { @apply --vertical; overflow: hidden; min-width: 0; }
            .list { overflow-y: auto; flex: 1; min-height: 0; padding: 6px 8px 12px; display: flex; flex-direction: column; gap: 1px; }
            .head { @apply --muted; font-size: x-small; text-transform: uppercase; letter-spacing: .05em; padding: 4px 4px 6px; }
            .file-row { @apply --horizontal; align-items: center; gap: 6px; padding: 3px 6px; border-radius: 6px; cursor: pointer; min-width: 0; min-height: 26px; box-sizing: border-box; flex-shrink: 0; }
            .file-row:hover { background: var(--accent-soft); }
            .file-row:focus-visible { @apply --focus-ring; }
            .file-row oda-icon { flex: none; opacity: .72; }
            .file-row .name { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: small; }
            .file-row .meta { @apply --muted; flex: 0 0 auto; font-size: x-small; white-space: nowrap; font-variant-numeric: tabular-nums; }
            .empty { @apply --muted; text-align: center; padding: 40px 20px; }
        </style>
        <div class="list">
            <div class="empty" ~if="!items.length">Файлов пока нет</div>
            <div class="head" ~if="items.length">Файлы задачи · {{items.length}}</div>
            <div class="file-row" ~for="items" tabindex="0" role="button" :title="rowTitle($for.item)" @tap="open($for.item)" @keydown="tileKey($event, $for.item)">
                <oda-icon :icon="$for.item.icon || 'carbon:document'" :icon-size="16"></oda-icon>
                <span class="name">{{$for.item.title || $for.item.real || $for.item.path}}</span>
                <span class="meta">{{fmtMeta($for.item)}}</span>
            </div>
        </div>
    `,
    get shell() { return findShell(this); },
    get items() { return this.shell?.files || []; },
    /** Однострочная подпись справа: кто создал, дата и признак публикации в ленте. */
    fmtMeta(f) {
        const who = f?.source === 'user' ? 'вы' : 'агент';
        const t = fmtTime(f?.time);
        return [who, t].filter(Boolean).join(' · ') + (f?.published ? ' · в ленте' : '');
    },
    rowTitle(f) {
        const name = String(f?.title || '').trim();
        const path = String(f?.real || f?.path || '').trim();
        if (name && path && path !== name)
            return name + '\n' + path;
        return path || name;
    },
    open(f) { this.shell?.openWorkPath(f.real || f.path, f.path); },
    tileKey(e, f) {
        if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            this.open(f);
        }
    },
});

ODA({ is: 'microchat-doc',
    imports: 'oda//button, oda//icon, oda//markdown//markdown-viewer',
    template: /*html*/`
        <style>
            :host { @apply --vertical; overflow: hidden; min-width: 0; }
            .body { overflow: auto; min-height: 0; }
            iframe { border: none; width: 100%; height: 100%; background: white; display: block; }
            .img { @apply --vertical; align-items: center; justify-content: center; padding: 16px; }
            .img img { max-width: 100%; max-height: 100%; object-fit: contain; }
            video { width: 100%; max-height: 100%; background: #000; }
            .md { padding: 14px 20px; user-select: text; line-height: 1.6; }
            pre { margin: 0; padding: 12px 16px; font-family: var(--font-mono); font-size: 12px; line-height: 1.5; white-space: pre-wrap; word-break: break-word; user-select: text; }
            .empty { @apply --muted; padding: 24px; text-align: center; }
            .file-card { @apply --vertical; align-items: center; justify-content: center; gap: 12px; padding: 32px 20px; text-align: center; flex: 1; }
            .file-card .name { font-size: 15px; font-weight: 600; word-break: break-word; max-width: 100%; }
            .file-card .path { @apply --muted; font-family: var(--font-mono); font-size: x-small; word-break: break-all; max-width: 100%; }
            .file-card .actions { @apply --horizontal; flex-wrap: wrap; justify-content: center; gap: 8px; margin-top: 6px; }
            .file-card oda-button { @apply --border; border-radius: var(--radius-m); padding: 6px 14px; font-size: small; }
        </style>
        <div class="body" flex vertical>
            <iframe flex ~if="isPage" :src="url"></iframe>
            <div class="file-card" ~if="isOffice">
                <oda-icon :icon="officeIcon" :icon-size="40"></oda-icon>
                <div class="name">{{doc?.title || fileName()}}</div>
                <div class="path" :title="realPath || path">{{realPath || path}}</div>
                <div class="actions">
                    <oda-button icon="carbon:launch" :icon-size="16" label="Открыть в редакторе" @tap="openForm"></oda-button>
                    <oda-button icon="carbon:download" :icon-size="16" label="Скачать" @tap="download"></oda-button>
                </div>
            </div>
            <div class="img" flex ~if="isImage"><img :src="url"></div>
            <video flex controls preload="metadata" ~if="isVideo" :src="url"></video>
            <div class="md" ~if="isMarkdown && text"><oda-markdown-viewer vertical :value="md"></oda-markdown-viewer></div>
            <pre ~if="!isPage && !isOffice && !isImage && !isVideo && !isMarkdown && !isBinary && text">{{text}}</pre>
            <div class="file-card" ~if="isBinary">
                <oda-icon icon="carbon:document" :icon-size="40"></oda-icon>
                <div class="name">{{doc?.title || fileName()}}</div>
                <div class="path" :title="realPath || path">{{realPath || path}}</div>
                <div class="actions">
                    <oda-button icon="carbon:download" :icon-size="16" label="Скачать" @tap="download"></oda-button>
                </div>
            </div>
            <div class="empty" ~if="!isPage && !isOffice && !isImage && !isVideo && !isBinary && !text">{{loading ? 'Загрузка…' : 'Нет содержимого'}}</div>
        </div>
    `,
    doc: {
        $def: null,
        set(n, old) {
            const sameDoc = n && old && n.kind === old.kind && (
                (n.kind === 'file' && n.path && n.path === old.path) ||
                (n.kind === 'text' && n.key && n.key === old.key && n.text === old.text)
            );
            if (sameDoc)
                return;
            this.fileText = '';
            this.bust = Date.now();
            this.saved = '';
            this.mediaKind = String(n?.mediaKind || n?.DATA?.mediaKind || '').toLowerCase();
            this._prepareDoc();
        },
    },
    fileText: '',
    loading: false,
    bust: 0,
    saved: '',
    mediaKind: '',
    docToken: 0,
    /** Вид медиа: из doc.mediaKind или info() узла (`mediaKind`), без списков расширений. */
    async _prepareDoc() {
        const d = this.doc;
        const token = ++this.docToken;
        let kind = String(d?.mediaKind || d?.DATA?.mediaKind || '').toLowerCase();
        if (!kind && d?.kind === 'file' && d.path && !this.isPage && !this.isOffice && !this.isBinary && !this.isMarkdown) {
            try {
                const path = this.realPath || d.path;
                if (typeof WORK?.get_item === 'function') {
                    const item = await WORK.get_item(path.startsWith('/') ? path : '/' + path, 'info');
                    kind = String(item?.DATA?.mediaKind || item?.mediaKind || '').toLowerCase();
                }
            }
            catch { /* нет узла — остаётся не медиа */ }
        }
        if (token !== this.docToken)
            return;
        this.mediaKind = kind;
        if (!this.isOffice)
            await this.loadText();
    },
    get isFile() { return this.doc?.kind === 'file'; },
    get path() { return this.isFile ? this.doc.path : ''; },
    get realPath() { return this.isFile ? (cleanWorkFilePath(this.path) || this.path) : ''; },
    get ext() { return this.isFile ? (extOf(this.realPath) || extOf(this.path)) : 'md'; },
    get isOffice() { return OFFICE.includes(this.ext); },
    get officeIcon() { return extIcon(this.realPath || this.path, this.mediaKind); },
    get isBinary() { return BINARY.includes(this.ext); },
    get isImage() { return this.mediaKind === 'image'; },
    get isPage() { return PAGE.includes(this.ext); },
    get isVideo() { return this.mediaKind === 'video'; },
    get isMarkdown() { return this.ext === 'md'; },
    get url() {
        const rel = fileUrl(this.path) + '?_=' + this.bust;
        try {
            return new URL(rel, globalThis.location?.origin || 'http://localhost').href;
        }
        catch {
            return rel;
        }
    },
    get text() { return this.isFile ? this.fileText : String(this.doc?.text || ''); },
    get md() { return linkifyWork(this.text, this.doc?.artifacts || new Map()); },
    get subtitle() {
        if (this.isFile)
            return ['Конечная версия', this.doc?.published ? 'показана в общей ленте' : '', fmtTime(this.doc?.time)].filter(Boolean).join(' · ');
        return [this.doc?.subtitle, fmtTime(this.doc?.time)].filter(Boolean).join(' · ');
    },
    async loadText() {
        if (!this.isFile || this.isImage || this.isPage || this.isVideo || this.isOffice || this.isBinary)
            return;
        this.loading = true;
        try {
            let item = await WORK.get_item(this.path);
            if ((!item || Array.isArray(item)) && this.doc?.snapshot && this.doc.snapshot !== this.path)
                item = await WORK.get_item(this.doc.snapshot);
            const raw = await item?.load?.();
            this.fileText = typeof raw === 'string' ? raw : (raw == null ? '' : JSON.stringify(raw, null, 2));
        }
        catch (e) {
            this.fileText = 'Не удалось загрузить: ' + (e?.message || e);
        }
        finally {
            this.loading = false;
        }
    },
    reload() {
        this.bust = Date.now();
        if (!this.isOffice)
            this.loadText();
    },
    copy() { copyText(this.text); },
    fileName() {
        const base = String(this.doc?.title || 'документ').replace(/[\\/:*?"<>|\n]+/g, ' ').trim().slice(0, 60) || 'документ';
        return this.isFile ? base : base + '.md';
    },
    download() {
        if (this.isFile && (this.isImage || this.isPage || this.isVideo || this.isOffice || !this.text)) {
            const a = document.createElement('a');
            a.href = fileUrl(this.realPath || this.path);
            a.download = this.fileName();
            a.click();
            return;
        }
        const blob = new Blob([this.text], { type: 'text/markdown' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = this.fileName();
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    },
    async save() {
        const shell = findShell(this);
        const res = await shell?.saveDoc(this.fileName(), this.text);
        if (res)
            this.saved = res;
    },
    launch() { window.open(fileUrl(this.realPath || this.path), '_blank'); },
    async openForm() {
        if (!this.isFile)
            return;
        const targetPath = this.realPath || this.path;
        const shell = findShell(this);
        if (shell?.openWorkPath) {
            await shell.openWorkPath(targetPath, this.doc?.snapshot || this.path);
            return;
        }
        const exec = window.top?.execute || window.execute;
        let item = await WORK.get_item(targetPath).catch(() => null);
        if (Array.isArray(item))
            item = item.at(-1) || null;
        if (!item && this.doc?.snapshot && this.doc.snapshot !== targetPath) {
            item = await WORK.get_item(this.doc.snapshot).catch(() => null);
            if (Array.isArray(item))
                item = item.at(-1) || null;
        }
        if (item && typeof exec === 'function')
            await exec(item);
    },
});

ODA({ is: 'microchat-review-dialog',
    imports: 'oda//button, oda//icon',
    template: /*html*/`
        <style>
            :host {
                position: fixed;
                inset: 0;
                z-index: 2200;
                display: flex;
                align-items: center;
                justify-content: center;
                padding: 16px;
                background: rgba(0, 0, 0, .48);
                box-sizing: border-box;
                font-family: inherit;
            }
            .card {
                @apply --vertical;
                width: min(520px, 100%);
                max-height: 90dvh;
                overflow: auto;
                background: var(--content-background);
                color: var(--content-color);
                border: 1px solid var(--border-color);
                border-radius: var(--radius-l, 14px);
                box-shadow: 0 20px 50px var(--shadow-color);
                box-sizing: border-box;
            }
            .head {
                @apply --horizontal-center;
                gap: 8px;
                padding: 14px 16px 12px;
                border-bottom: 1px solid var(--subtle-border, var(--border-color));
            }
            .head b {
                font-size: 15px;
                font-weight: 600;
                flex: 1;
            }
            .body {
                @apply --vertical;
                gap: 14px;
                padding: 16px;
                font-size: 13.5px;
            }
            .notice {
                @apply --horizontal;
                align-items: center;
                gap: 8px;
                padding: 8px 10px;
                border-radius: var(--radius-s, 8px);
                background: var(--warning-soft);
                color: var(--warning-color);
                font-size: 12.5px;
            }
            .field {
                @apply --vertical;
                gap: 5px;
            }
            .field label {
                font-size: 12px;
                font-weight: 600;
                @apply --muted;
            }
            .row2 {
                display: grid;
                grid-template-columns: 1fr 1fr;
                gap: 12px;
            }
            @media (max-width: 540px) {
                .row2 { grid-template-columns: 1fr; }
            }
            textarea, select, .static-val {
                width: 100%;
                box-sizing: border-box;
                padding: 8px 10px;
                border: 1px solid var(--border-color);
                border-radius: var(--radius-s, 8px);
                background: var(--subtle-background, transparent);
                color: inherit;
                font: inherit;
                font-size: 13px;
            }
            textarea {
                min-height: 84px;
                resize: vertical;
                line-height: 1.45;
            }
            textarea:focus, select:focus {
                outline: none;
                border-color: var(--accent-color);
            }
            .static-val {
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
                opacity: .88;
            }
            .hint {
                @apply --muted;
                font-size: 12px;
                line-height: 1.4;
            }
            .err {
                padding: 8px 10px;
                border-radius: var(--radius-s, 8px);
                background: var(--error-soft);
                color: var(--error-color);
                font-size: 12.5px;
            }
            .foot {
                @apply --horizontal-center;
                justify-content: flex-end;
                gap: 8px;
                padding: 12px 16px 14px;
                border-top: 1px solid var(--subtle-border, var(--border-color));
            }
            .foot oda-button {
                border-radius: var(--radius-s, 8px);
                padding: 6px 14px;
            }
        </style>
        <div class="card" @tap.stop>
            <div class="head">
                <oda-icon icon="carbon:analytics" :icon-size="18"></oda-icon>
                <b>ИИ разбор задачи</b>
                <oda-button icon="icons:close" :icon-size="16" title="Закрыть" :disabled="busy" @tap="close"></oda-button>
            </div>
            <div class="body">
                <div class="notice" ~if="isActiveTask">
                    <oda-icon icon="carbon:information" :icon-size="15"></oda-icon>
                    <span>Задача сейчас активна — будет проанализирован текущий снимок без её остановки.</span>
                </div>
                <div class="field">
                    <label for="note">Что пошло не так? (необязательно)</label>
                    <textarea id="note" ::value="note" :disabled="busy" placeholder="Например: агент зациклился, неверные цифры в отчёте, ошибка модуля… Можно оставить пустым." @keydown="onKey"></textarea>
                </div>
                <div class="row2">
                    <div class="field">
                        <label for="pt">Точка запуска</label>
                        <select id="pt" ~if="points.length > 1" :value="selectedPoint" :disabled="busy" @change="onPointChange">
                            <option ~for="points" :value="$for.item.path" :selected="$for.item.path === selectedPoint">{{pointLabel($for.item)}}</option>
                        </select>
                        <div class="static-val" ~if="points.length <= 1" :title="singlePointLabel">{{singlePointLabel}}</div>
                    </div>
                    <div class="field">
                        <label for="mdl">Модель разбора</label>
                        <select id="mdl" :value="selectedModel" :disabled="busy || !modelList.length" @change="onModelChange">
                            <option ~for="modelList" :value="$for.item.path" :selected="$for.item.path === selectedModel">{{$for.item.label}}</option>
                        </select>
                    </div>
                </div>
                <div class="notice" ~if="!modelList.length" style="flex-direction: column; align-items: stretch; gap: 8px;">
                    <div style="display:flex; align-items:flex-start; gap:8px;">
                        <oda-icon icon="carbon:machine-learning-model" :icon-size="15" style="flex-shrink:0; margin-top:2px;"></oda-icon>
                        <span>{{aiReasonText}}</span>
                    </div>
                    <div style="display:flex; flex-wrap:wrap; gap:6px;">
                        <oda-button ~if="canConfigureModels" accent-invert icon="carbon:settings-adjust" :icon-size="14" label="Подключить модель" @tap="openModels"></oda-button>
                        <oda-button :icon="checkingAi ? 'spinners:3-dots-bounce' : 'carbon:renew'" :icon-size="14" :label="checkingAi ? 'Проверяю…' : 'Проверить снова'" :disabled="checkingAi" @tap="recheckModels"></oda-button>
                    </div>
                </div>
                <div class="hint" ~if="modelList.length">Откроется новая сессия: агент сначала выдаст диагноз и план системных исправлений, а правки внесёт только после вашего подтверждения.</div>
                <div class="err" ~if="error">{{error}}</div>
            </div>
            <div class="foot">
                <oda-button label="Отмена" :disabled="busy" @tap="close"></oda-button>
                <oda-button accent-invert :icon="busy ? 'spinners:3-dots-bounce' : 'carbon:play'" :icon-size="15" :label="busy ? 'Запускаю…' : 'Начать разбор'" :disabled="busy || !modelList.length" @tap="start"></oda-button>
            </div>
        </div>
    `,
    item: null,
    shell: null,
    taskStatus: 'idle',
    options: null,
    note: '',
    selectedPoint: '',
    selectedModel: '',
    busy: false,
    error: '',
    _modelTouched: false,
    canConfigureModels: false,
    modelsPath: '',
    aiReason: '',
    checkingAi: false,
    get aiReasonText() {
        return this.aiReason || 'ИИ-модель не подключена. Подключите облачного провайдера или локальную модель в разделе «Модели».';
    },
    async _refreshAiMeta({ force = false } = {}) {
        if (typeof WORK?.fetch !== 'function')
            return;
        this.checkingAi = true;
        try {
            const st = await WORK.fetch('/', 'agent_ai_status', force ? { force: '1' } : {}).catch(() => null);
            if (st) {
                this.canConfigureModels = Boolean(st.canConfigureModels);
                this.modelsPath = st.modelsPath || '';
                this.aiReason = String(st.reason || '');
            }
            if (force) {
                const models = await WORK.fetch('/', 'agent_chat_models').catch(() => []);
                const active = (Array.isArray(models) ? models : []).filter(m => m?.active !== false);
                this.options = { ...(this.options || {}), models: active };
                if (!this.selectedModel && active[0]?.path)
                    this.selectedModel = active[0].path;
            }
        }
        finally {
            this.checkingAi = false;
        }
    },
    recheckModels() {
        return this._refreshAiMeta({ force: true });
    },
    openModels() {
        const target = String(this.modelsPath || '').trim();
        if (!target)
            return;
        try {
            const exp = window.top?.explorer || window.explorer;
            if (exp && typeof exp.openPath === 'function') {
                exp.openPath(target);
                this.close();
                return;
            }
            if (exp && typeof exp.openItem === 'function') {
                exp.openItem(target);
                this.close();
                return;
            }
        }
        catch { /* fallback below */ }
        window.open(`${target}?view=form`, '_self');
    },
    $listeners: {
        tap() {
            if (!this.busy)
                this.close();
        },
    },
    attached() {
        const pts = this.points;
        if (!this.selectedPoint && pts.length)
            this.selectedPoint = pts[0].path;
        const curPt = pts.find(p => p.path === this.selectedPoint) || pts[0];
        if (!this.selectedModel)
            this.selectedModel = curPt?.defaultModel || this.modelList[0]?.path || '';
        if (!this.modelList.length)
            this._refreshAiMeta();
        this._onKey = e => {
            if (e.key === 'Escape' && !this.busy) {
                e.preventDefault();
                e.stopPropagation();
                this.close();
            }
        };
        window.addEventListener('keydown', this._onKey, true);
        this.async(() => this.$('#note')?.focus(), 40);
    },
    detached() {
        if (this._onKey) {
            window.removeEventListener('keydown', this._onKey, true);
            this._onKey = null;
        }
    },
    get isActiveTask() {
        return this.taskStatus === 'running' || this.taskStatus === 'waiting';
    },
    get points() {
        return Array.isArray(this.options?.points) ? this.options.points : [];
    },
    get modelList() {
        const list = Array.isArray(this.options?.models) ? [...this.options.models] : [];
        const def = this.points.find(p => p.path === this.selectedPoint)?.defaultModel || '';
        if (def && !list.some(m => m.path === def))
            list.unshift({ path: def, label: def.split('/').pop() || def });
        return list;
    },
    get singlePointLabel() {
        const pt = this.points[0];
        return pt ? this.pointLabel(pt) : '—';
    },
    pointLabel(pt) {
        if (!pt)
            return '';
        return pt.path === '/' ? `${pt.label} (/)` : `${pt.label} (${pt.path})`;
    },
    onPointChange(e) {
        this.selectedPoint = String(e?.target?.value || '');
        if (!this._modelTouched) {
            const pt = this.points.find(p => p.path === this.selectedPoint);
            if (pt?.defaultModel)
                this.selectedModel = pt.defaultModel;
        }
    },
    onModelChange(e) {
        this._modelTouched = true;
        this.selectedModel = String(e?.target?.value || '');
    },
    onKey(e) {
        if (e.key === 'Enter' && !e.shiftKey && !e.altKey && !e.isComposing) {
            e.preventDefault();
            if (!this.busy)
                this.start();
        }
    },
    close() {
        this.remove();
    },
    async start() {
        if (this.busy || !this.item)
            return;
        this.busy = true;
        this.error = '';
        let win = null;
        try {
            win = window.open('about:blank', '_blank');
        }
        catch { win = null; }
        try {
            const res = await this.item.fetch('start_review', {}, JSON.stringify({
                targetPath: this.selectedPoint,
                model: this.selectedModel,
                note: this.note,
            }));
            if (!res?.ok || !res?.taskPath)
                throw new Error(res?.error || 'Сервер не вернул путь сессии разбора');
            const url = location.origin + workHref(res.taskPath);
            if (win && !win.closed) {
                win.location.href = url;
            }
            else {
                const opened = window.open(url, '_blank');
                if (!opened)
                    await this.shell?.openWorkPath?.(res.taskPath);
            }
            this.shell?.toast?.('Сессия разбора запущена в новой вкладке');
            this.close();
        }
        catch (e) {
            try { win?.close?.(); } catch { /* ignore */ }
            this.error = String(e?.message || e || 'Не удалось запустить разбор');
        }
        finally {
            this.busy = false;
        }
    },
});
