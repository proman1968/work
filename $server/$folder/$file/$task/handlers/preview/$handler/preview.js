import { parseWorkLinkHref, linkifyWork } from '/~/lib/work-links.js';
import { toolMeta, toolTarget, approvalDetailsOf, fileItemOf } from '/$server/$folder/$file/$task/handlers/pages/form/file/$handler/ui/util.js';
import { taskFiles } from '/$server/$folder/$file/$task/handlers/pages/form/file/$handler/ui/docs.js';
import { isWorkFileItem } from '/$server/$folder/lib/modal-form.js';
import { openInExplorerTab } from '/$server/$folder/lib/open-tab.js';
import '/$server/$folder/lib/dot/dot.js';
import { dotStateOfTask } from '/$server/$folder/lib/dot/dot-math.js';
import '/$server/$folder/lib/collapsible/collapsible.js';

/**
 * Превью .task (карточка в ленте чата / проводнике): полоса состояния незавершённой работы
 * (работает — текущее действие, план, время; ждёт вас — вопрос/разрешение; прервано/ошибка) и последний ответ агента.
 * Состояние — метод state() задачи (тело из памяти сервера + running): статус «running» без живого процесса
 * (рестарт сервера) показывается как «прервано». Обновление — события changed / task.state / chat.* по пути файла.
 * Заголовок не рисуем — его показывает карточка (chat-item / item-node).
 */
const STATE = {
    running: { label: 'Работает', icon: 'spinners:3-dots-bounce', kind: 'run' },
    waiting: { label: 'Ждёт вас', icon: 'carbon:help', kind: 'wait' },
    needs_review: { label: 'Нужна проверка', icon: 'carbon:warning', kind: 'bad' },
    stopped: { label: 'Остановлено', icon: 'carbon:pause', kind: 'idle' },
    interrupted: { label: 'Прервано', icon: 'carbon:pause', kind: 'idle' },
    error: { label: 'Ошибка', icon: 'carbon:warning', kind: 'bad' },
    limit: { label: 'Лимит шагов', icon: 'carbon:warning', kind: 'bad' },
};

function fmtElapsed(ms) {
    const s = Math.max(0, Math.round(ms / 1000));
    if (s < 60)
        return s + 'с';
    const m = Math.floor(s / 60);
    if (m < 60)
        return m + 'м ' + String(s % 60).padStart(2, '0') + 'с';
    return Math.floor(m / 60) + 'ч ' + String(m % 60).padStart(2, '0') + 'м';
}

export default {
    imports: 'oda//icon, oda//markdown//markdown-viewer, ~/lib//node',
    template: /*html*/ `
        <style>
            :host { @apply --vertical; padding: 8px 10px; min-width: 0; overflow: hidden; }
            :host([full-height]) { height: 100%; overflow: auto; box-sizing: border-box; }
            .bar {
                @apply --horizontal; align-items: center; gap: 8px; font-size: small; min-width: 0;
                padding: 6px 10px; border-radius: var(--radius-m, 8px); position: relative; overflow: hidden;
            }
            .bar[kind=run] { background: var(--accent-soft); }
            .bar[kind=wait] { background: var(--warning-soft); }
            .bar[kind=bad] { background: var(--error-soft); }
            .bar[kind=idle] { background: var(--subtle-background); border: 1px solid var(--subtle-border); }
            .bar[kind=run]::after {
                content: ''; position: absolute; left: 0; bottom: 0; height: 2px; width: 35%;
                background: var(--accent-color); animation: run 1.6s ease-in-out infinite;
            }
            @keyframes run { 0% { transform: translateX(-100%); } 100% { transform: translateX(300%); } }
            .bar b { font-weight: 600; white-space: nowrap; }
            .what { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; opacity: .85; }
            .aux { @apply --muted; white-space: nowrap; font-size: x-small; font-variant-numeric: tabular-nums; }
            .acts { @apply --horizontal; flex-wrap: wrap; gap: 6px; }
            .act {
                @apply --chip; font-size: small; padding: 3px 12px; cursor: pointer; background: var(--content-background); color: inherit; font-family: inherit;
            }
            .act:hover { background: var(--accent-soft); }
            .act[main] { background: var(--accent-color); color: var(--accent-back); border-color: transparent; }
            work-collapsible.answer { min-width: 0; }
            .body { font-size: small; min-width: 0; }
            .body oda-markdown-viewer { max-width: 100%; overflow-x: auto; }
            .muted { @apply --muted; font-size: small; }
            .files { @apply --vertical; gap: 4px; flex-shrink: 0; }
            .files-list { @apply --horizontal; flex-wrap: wrap; align-items: flex-start; gap: 6px; min-width: 0; }
            .file-chip {
                flex: 0 1 auto;
                min-width: 0;
                max-width: 240px;
                padding: 3px 8px;
                border-radius: 10px;
                background: color-mix(in oklch, var(--content-background) 75%, var(--subtle-background));
                border: 1px solid color-mix(in oklch, var(--border-color) 70%, transparent);
                cursor: pointer;
                box-sizing: border-box;
                overflow: hidden;
            }
            .file-chip:hover { border-color: var(--accent-color); }
        </style>
        <div class="bar" ~if="meta" :kind="meta.kind" :title="what">
            <work-dot no-flex :size="24" :state="dotState" :title="meta.label"></work-dot>
            <b no-flex>{{meta.label}}</b>
            <span class="what" flex>{{what}}</span>
            <span class="aux" no-flex ~if="plan">{{plan}}</span>
            <span class="aux" no-flex ~if="elapsed">{{elapsed}}</span>
        </div>
        <div class="acts" ~if="actions.length">
            <button class="act" ~for="actions" :main="$for.item.main" :title="$for.item.title" @tap.stop="act($for.item)">{{$for.item.label}}</button>
        </div>
        <work-collapsible class="answer" ~if="answer" :disabled="fullHeight" :max-height="120">
            <div class="body"><oda-markdown-viewer vertical :value="answerMd" @md-link="_onMdLink($event)"></oda-markdown-viewer></div>
        </work-collapsible>
        <div class="files" ~if="files.length">
            <div class="files-list">
                <item-node class="file-chip" ~for="files" :$item="itemOf($for.item)" @tap.stop="openFile($for.item, $event)" @contextmenu.prevent.stop="openFileMenu($for.item, $event)"></item-node>
            </div>
        </div>
        <div class="muted" ~if="!answer && !meta">{{hint}}</div>
    `,
    task: null,
    fullHeight: { $attr: true, $def: false, $type: Boolean },
    running: false,
    streamText: '',
    streamField: '',
    now: 0,
    $item: {
        async set(n) {
            this._bindPreview(n);
        },
    },
    /** Подписки на события задачи: прежний элемент отписывается, при уходе из DOM — тоже (иначе копятся). */
    _bindPreview(n) {
        this._unbindPreview();
        this._bound = n || null;
        this.streamText = '';
        this.streamField = '';
        if (!n)
            return;
        const reload = () => this.debounce('task-preview', () => this._load(), 300);
        this._h = {
            'changed': reload,
            'task.state': e => {
                const s = e.detail?.value?.status;
                if (s && this.task) {
                    this.task = { ...this.task, status: s };
                    this.running = s === 'running' || s === 'waiting';
                    if (!this.running) {
                        this.streamText = '';
                        this.streamField = '';
                    }
                    this._tick();
                }
                reload();
            },
            'task.delta': e => {
                const d = e.detail?.value;
                if (!d?.token)
                    return;
                this.running = true;
                if (this.task && this.task.status !== 'running')
                    this.task = { ...this.task, status: 'running' };
                const fld = d.field === 'reasoning' ? 'reasoning' : 'content';
                if (this.streamField !== fld) {
                    this.streamField = fld;
                    this.streamText = '';
                }
                this.streamText = (this.streamText || '') + d.token;
                this._tick();
            },
            'chat.start': () => { this.running = true; this._tick(); },
            'chat.done': () => {
                this.streamText = '';
                this.streamField = '';
                reload();
            },
        };
        for (const [k, fn] of Object.entries(this._h))
            n.listen(k, fn);
        this._load();
    },
    _unbindPreview() {
        const n = this._bound;
        if (n && this._h)
            for (const [k, fn] of Object.entries(this._h))
                n.unlisten(k, fn);
        this._bound = null;
        this._h = null;
    },
    attached() {
        if (this.$item && !this._bound)
            this._bindPreview(this.$item);
    },
    detached() {
        clearInterval(this._timer);
        this._timer = null;
        this._unbindPreview();
    },
    /**
     * Быстрые действия на карточке — только безопасные: стоп, «продолжить», ответ вариантом на вопрос агента.
     * Разрешения и подключения решаются в раскрытой задаче, где видны аргументы и изменения.
     */
    get actions() {
        const s = this.status;
        const t = this.pendingCall;
        if (s === 'running')
            return [{ id: 'stop', label: 'Остановить', title: 'Остановить работу агента' }];
        if (s === 'waiting') {
            const isMulti = Boolean(t?.name === 'ask_user' && t.args?.multiple);
            const options = t?.name === 'ask_user' && !isMulti && Array.isArray(t.args?.options) && !t.args?.fields?.length
                ? t.args.options.map(String).slice(0, 4) : [];
            return [
                ...options.map(o => ({ id: 'answer', label: o, call: t.id, title: 'Ответить: ' + o })),
                {
                    id: 'open',
                    label: isMulti ? 'Выбрать варианты…' : (options.length ? 'Другой ответ…' : (t?.name === 'ask_user' ? 'Ответить' : 'Решить')),
                    main: !options.length,
                    title: 'Открыть задачу',
                },
            ];
        }
        if (['stopped', 'interrupted', 'error', 'limit'].includes(s) && this.items.length)
            return [{ id: 'resume', label: 'Продолжить', main: true, title: 'Продолжить с того места, где остановились' }];
        return [];
    },
    async _onMdLink(e) {
        const { href, ctrl } = e?.detail || {};
        const target = !ctrl && parseWorkLinkHref(href);
        if (!target)
            return;
        const { path, nav } = target;
        e.preventDefault();
        let item = await WORK.get_item(path).catch(() => null);
        if (Array.isArray(item))
            item = item.at(-1) || null;
        if (!item)
            return;
        if (isWorkFileItem(item)) {
            await openInExplorerTab(item, nav || undefined);
            return;
        }
        const exec = window.top?.execute || window.execute;
        if (typeof exec === 'function')
            await exec(item, nav || undefined);
    },
    async act(a) {
        const n = this.$item;
        if (!n)
            return;
        if (a.id === 'open') {
            this.fire('expand-card');
            // §7: свободный ответ — в промпт-панели задачи; после раскрытия фокусируем её,
            // чтобы человек сразу писал ответ, а не искал поле ввода.
            if (this.pendingCall?.name === 'ask_user')
                this._focusPromptPanel();
            return;
        }
        if (a.id === 'stop')
            await n.fetch('stop', {});
        else if (a.id === 'resume')
            await n.fetch('prompt', {}, JSON.stringify({ prompt: '' }));
        else if (a.id === 'answer')
            await n.fetch('approve', {}, JSON.stringify({ call: a.call, content: a.label }));
        this._load();
    },
    /** Фокус промпт-панели раскрытой задачи: панель монтируется не сразу — ждём её появления в карточке. */
    _focusPromptPanel() {
        let card = this;
        while (card && card.localName !== 'chat-item')
            card = card.parentNode || card.getRootNode?.()?.host || null;
        if (!card)
            return;
        const findPanel = (node, depth = 0) => {
            if (!node || depth > 16)
                return null;
            if (node.localName === 'microchat-panel')
                return node;
            // ODA-компоненты держат закрытый shadow root в __shadowRoot__
            for (const root of [node.__shadowRoot__ || node.shadowRoot, node]) {
                for (const ch of root?.children || []) {
                    const hit = findPanel(ch, depth + 1);
                    if (hit)
                        return hit;
                }
            }
            return null;
        };
        let tries = 0;
        const tick = () => {
            const panel = findPanel(card);
            if (panel) {
                panel.focus?.();
                return;
            }
            if (++tries < 25 && card.isConnected)
                setTimeout(tick, 120);
        };
        setTimeout(tick, 80);
    },
    async _load() {
        try {
            // state(): тело из памяти сервера (свежее между сохранениями) + признак живого процесса
            const st = await this.$item?.fetch('state');
            if (st && typeof st === 'object' && Array.isArray(st.body?.items)) {
                this.running = !!st.running;
                this.task = JSON.parse(JSON.stringify(st.body)); // своя копия: не реактивный прокси общего ответа
            }
            else {
                const raw = await this.$item?.load();
                this.task = typeof raw === 'string' ? JSON.parse(raw || '{}') : raw;
            }
        }
        catch {
            this.task = null;
        }
        this._tick();
    },
    /** Секундомер — только пока идёт работа. */
    _tick() {
        this.now = Date.now();
        const live = this.status === 'running';
        if (live && !this._timer)
            this._timer = setInterval(() => { this.now = Date.now(); }, 1000);
        else if (!live && this._timer) {
            clearInterval(this._timer);
            this._timer = null;
        }
    },
    get status() {
        const s = this.task?.status || 'idle';
        // «работает» в файле, а процесса нет — сервер перезапускался посреди работы
        if ((s === 'running') && !this.running)
            return 'interrupted';
        return s;
    },
    get meta() { return STATE[this.status] || null; },
    /** Персонаж вместо иконки: тот же язык состояний, что в шапке задачи. */
    get dotState() { return dotStateOfTask(this.status); },
    get items() { return this.task?.items || []; },
    get pendingCall() {
        return [...this.items].reverse().flatMap(i => [...(i.tools || [])].reverse())
            .find(t => ['running', 'pending', 'waiting', 'approval'].includes(t.status));
    },
    /** Что происходит сейчас: действие / вопрос / разрешение / ответ. */
    get what() {
        const s = this.status;
        const t = this.pendingCall;
        if (s === 'waiting') {
            if (t?.name === 'ask_user')
                return String(t.args?.question || 'вопрос');
            if (t?.name === 'connect_service')
                return 'подключить ' + (t.connect?.label || t.args?.provider || 'сервис') + ' — ' + (t.args?.reason || '');
            if (t) {
                const info = approvalDetailsOf(t);
                return 'разрешить «' + info.action + '»' + (info.target ? ' ' + info.target : '') + (info.purpose ? ' — ' + info.purpose : '');
            }
            return 'нужен ответ';
        }
        if (s === 'running') {
            if (t)
                return toolMeta(t.name, t).label + ' ' + toolTarget(t);
            if (this.streamField === 'content' && this.streamText)
                return 'пишет ответ';
            if (this.streamField === 'reasoning' && this.streamText) {
                const lastLine = String(this.streamText).trim().split('\n').pop() || '';
                return lastLine ? ('думает: ' + lastLine.slice(0, 120)) : 'думает';
            }
            const last = this.items[this.items.length - 1];
            if (last?.type === 'assistant' && !last.durationMs)
                return last.content ? 'пишет ответ' : 'думает';
            return 'шаг ' + this.items.filter(i => i.type === 'assistant').length;
        }
        if (s === 'error' || s === 'limit') {
            const e = [...this.items].reverse().find(i => i.type === 'error' || i.error);
            return String(e?.content || '').split('\n')[0].slice(0, 160);
        }
        return 'можно продолжить';
    },
    get plan() {
        const t = this.task?.todos;
        if (!Array.isArray(t) || !t.length || !['running', 'waiting'].includes(this.status))
            return '';
        return 'план ' + t.filter(x => x.status === 'completed').length + '/' + t.length;
    },
    get elapsed() {
        if (this.status !== 'running' && this.status !== 'waiting')
            return '';
        // от последней реплики человека (задача может быть долгой и многошаговой)
        const u = [...this.items].reverse().find(i => i.type === 'user');
        const from = Number(u?.time) || Number(this.task?.created) || 0;
        return from ? fmtElapsed((this.now || Date.now()) - from) : '';
    },
    get answer() {
        const items = this.items;
        for (let i = items.length - 1; i >= 0; i--)
            if (items[i]?.type === 'assistant' && String(items[i].content || '').trim() && !items[i].error)
                return String(items[i].content);
        if (this.status === 'running' && this.streamField === 'content' && String(this.streamText || '').trim())
            return String(this.streamText);
        return '';
    },
    /** Все файлы задачи: ваши вложения и созданное агентом — как на вкладке «Файлы» задачи. */
    get files() { return taskFiles(this.items, this.task?.results || []); },
    itemOf(f) { return fileItemOf(f.real || f.path); },
    async openFile(f, e) {
        e?.stopPropagation?.();
        const item = await this.itemOf(f).catch(() => null);
        if (item && isWorkFileItem(item))
            await openInExplorerTab(item);
    },
    async openFileMenu(f, e) {
        e?.preventDefault?.();
        e?.stopPropagation?.();
        const item = await this.itemOf(f).catch(() => null);
        if (item && typeof WORK?.showMenu === 'function')
            await WORK.showMenu({ $item: item, mode: 'both' }, e).catch(() => {});
    },
    get answerMd() { return linkifyWork(this.answer); },
    get hint() {
        const u = this.items.find(i => i.type === 'user');
        return u ? String(u.content || '') : 'Пустая задача';
    },
};
