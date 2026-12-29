/**
 * Глобальная лента активных задач пользователя: единый компонент-дерево «задачи по точкам»
 * для десктоп-поповера на рейке explorer и мобильной формы (скрытый $handler `form/tasks`).
 * Данные — только с сервера (`user_active_tasks`), обновление — push по WS без поллинга.
 */
import { openInExplorerTab } from '/~/lib/open-tab.js';

export async function fetchUserTaskFeed() {
    const WORK = globalThis.WORK;
    if (!WORK || typeof WORK.fetch !== 'function')
        return null;
    return WORK.fetch('/', 'user_active_tasks');
}

const TASK_FEED_EVENTS = ['chat:task_pins', 'chat:schedules', 'task.state', 'task.title', 'task.delta', 'node.deleted'];

function pad2(n) {
    return String(Math.max(0, Number(n) || 0)).padStart(2, '0');
}

function formatShortDateTime(ms) {
    const n = Number(ms) || 0;
    if (n <= 0)
        return '';
    const d = new Date(n);
    if (Number.isNaN(d.getTime()))
        return '';
    return `${pad2(d.getDate())}.${pad2(d.getMonth() + 1)} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

if (typeof ODA === 'function' && typeof customElements !== 'undefined' && !customElements.get('work-task-feed')) {
    ODA({
        is: 'work-task-feed',
        imports: 'oda//icon, oda//button',
        template: /*html*/`
            <style>
                :host {
                    @apply --vertical;
                    @apply --flex;
                    min-width: 0;
                    min-height: 0;
                    font-size: small;
                    color: var(--content-color);
                    background: var(--content-background);
                    box-sizing: border-box;
                }
                :host([compact]) {
                    min-width: 280px;
                    max-width: min(440px, calc(100vw - 24px));
                    max-height: min(60vh, 440px);
                }
                .feed {
                    @apply --vertical;
                    gap: 6px;
                    min-height: 0;
                    overflow: auto;
                    padding: 4px;
                    box-sizing: border-box;
                }
                :host(:not([compact])) .feed {
                    width: 100%;
                    max-width: 920px;
                    margin: 0 auto;
                    padding: 8px 4px 24px;
                }
                .empty {
                    padding: 14px 8px;
                    color: var(--muted-color);
                    text-align: center;
                }
                .group-head,
                .section-head {
                    @apply --horizontal;
                    align-items: center;
                    gap: 6px;
                    padding: 8px 6px 2px;
                    font-size: 11px;
                    font-weight: 700;
                    letter-spacing: .04em;
                    text-transform: uppercase;
                    color: var(--muted-color);
                }
                .section-head {
                    margin-top: 6px;
                    padding-top: 10px;
                    border-top: 1px solid var(--subtle-border);
                }
                .group-label,
                .section-label {
                    min-width: 0;
                    overflow-wrap: anywhere;
                    word-break: break-word;
                }
                .group-count,
                .section-count {
                    @apply --chip;
                    margin-left: auto;
                    padding: 0 6px;
                    color: var(--muted-color);
                }
                .task-row {
                    @apply --horizontal;
                    align-items: flex-start;
                    gap: 8px;
                    padding: 6px 6px;
                    border-radius: 7px;
                    border: 1px solid transparent;
                    min-width: 0;
                    cursor: pointer;
                    box-sizing: border-box;
                }
                .task-row:hover {
                    background: var(--accent-soft);
                }
                .task-row.pinned {
                    background: color-mix(in oklch, var(--warning-soft) 65%, transparent);
                }
                .task-row.off .task-title {
                    color: var(--muted-color);
                }
                .task-icon,
                .pin-mark {
                    flex-shrink: 0;
                    margin-top: 2px;
                }
                .pin-mark {
                    color: var(--warning-color);
                }
                .task-main {
                    @apply --vertical;
                    flex: 1 1 auto;
                    min-width: 0;
                    gap: 1px;
                }
                .task-title {
                    font-weight: 600;
                    overflow-wrap: anywhere;
                    word-break: break-word;
                    white-space: normal;
                }
                .task-sub {
                    font-size: 11px;
                    color: var(--muted-color);
                    overflow-wrap: anywhere;
                    word-break: break-word;
                    white-space: normal;
                }
                .batch {
                    display: flex;
                    flex-direction: column;
                    gap: 6px;
                    padding: 8px;
                    margin: 4px;
                    border: 1px solid var(--subtle-border);
                    border-radius: 8px;
                    background: var(--subtle-background);
                }
                .batch-title {
                    font-size: 11.5px;
                    font-weight: 600;
                }
                .batch-actions {
                    display: flex;
                    gap: 6px;
                    flex-wrap: wrap;
                    align-items: center;
                }
            </style>
            <div class="feed">
                <div class="empty" ~if="!rows.length && !approvalGroups.length">{{loading ? 'Загрузка…' : 'Нет активных задач'}}</div>
                <div class="batch" ~for="approvalGroups">
                    <div class="batch-title">Однотипные подтверждения: {{$for.item.label}} × {{$for.item.items.length}}</div>
                    <div class="batch-actions">
                        <oda-button hide-icon accent-invert label="Разрешить все" :disabled="batchBusy" @tap="batchDecide($for.item, true)"></oda-button>
                        <oda-button hide-icon class="ghost" label="Отклонить все" :disabled="batchBusy" @tap="batchDecide($for.item, false)"></oda-button>
                    </div>
                </div>
                <div ~for="rows">
                    <div class="group-head" ~if="$for.item.kind === 'group'">
                        <oda-icon :icon="$for.item.icon" :icon-size="14"></oda-icon>
                        <span class="group-label">{{$for.item.label}}</span>
                        <span class="group-count">{{$for.item.count}}</span>
                    </div>
                    <div class="section-head" ~if="$for.item.kind === 'section'">
                        <oda-icon :icon="$for.item.icon || 'carbon:recently-viewed'" :icon-size="14"></oda-icon>
                        <span class="section-label">{{$for.item.label}}</span>
                        <span class="section-count">{{$for.item.count}}</span>
                    </div>
                    <div class="task-row" ~if="$for.item.kind === 'task'"
                        ~class="{ pinned: $for.item.pinned }"
                        @tap="openTask($for.item.task, $event)">
                        <oda-icon class="task-icon" :icon="$for.item.statusIcon" :icon-size="16"
                            :style="{ color: $for.item.statusColor }"></oda-icon>
                        <div class="task-main">
                            <div class="task-title" :title="$for.item.title">{{$for.item.title}}</div>
                            <div class="task-sub">{{$for.item.statusLabel}}</div>
                        </div>
                        <oda-icon class="pin-mark" ~if="$for.item.pinned" icon="carbon:pin-filled" :icon-size="15"></oda-icon>
                    </div>
                    <div class="task-row" ~if="$for.item.kind === 'schedule'"
                        ~class="{ off: !$for.item.sched?.enabled }"
                        @tap="openSchedule($for.item.sched, $event)">
                        <oda-icon class="task-icon" icon="carbon:recently-viewed" :icon-size="16"
                            :style="{ color: $for.item.color }"></oda-icon>
                        <div class="task-main">
                            <div class="task-title" :title="$for.item.title">{{$for.item.title}}</div>
                            <div class="task-sub">{{$for.item.sub}}</div>
                        </div>
                    </div>
                </div>
            </div>
        `,
        data: null,
        compact: false,
        loading: false,
        batchBusy: false,
        _reqSeq: 0,
        _liveBound: false,
        _debounceTimer: 0,
        _onLiveEvent: null,
        _onAuthEvent: null,
        /** Группы однотипных обратимых подтверждений (≥2) для пакетного решения. */
        get approvalGroups() {
            const list = Array.isArray(this.data?.approvals) ? this.data.approvals : [];
            const groups = new Map();
            for (const a of list) {
                if (!a || !a.batchable || !a.batchKey || !a.path || !a.call)
                    continue;
                let g = groups.get(a.batchKey);
                if (!g) {
                    g = { key: a.batchKey, label: a.batchLabel || a.tool || 'действия', items: [] };
                    groups.set(a.batchKey, g);
                }
                g.items.push(a);
            }
            return [...groups.values()].filter(g => g.items.length >= 2);
        },
        async batchDecide(group, accept) {
            if (!group?.items?.length || this.batchBusy)
                return;
            this.batchBusy = true;
            try {
                const items = group.items.map(a => ({ path: a.path, call: a.call }));
                await globalThis.WORK?.fetch?.('/', 'agent_approvals_batch', {}, { items, accept: !!accept });
                await this.refresh();
            }
            catch (e) {
                globalThis.ODA?.showMessage?.(String(e?.message || e));
            }
            finally {
                this.batchBusy = false;
            }
        },
        get rows() {
            const data = this.data && typeof this.data === 'object' ? this.data : {};
            const groups = Array.isArray(data.groups) ? data.groups : [];
            const schedules = Array.isArray(data.schedules) ? data.schedules : [];
            const out = [];
            for (const group of groups) {
                const tasks = Array.isArray(group?.tasks) ? group.tasks : [];
                if (!tasks.length)
                    continue;
                out.push({
                    kind: 'group',
                    key: 'group:' + (group.pointPath || group.label || ''),
                    label: group.label || group.pointPath || 'Точка',
                    icon: this.groupIcon(group),
                    count: tasks.length,
                });
                for (const task of tasks) {
                    out.push({
                        kind: 'task',
                        key: 'task:' + (task.path || ''),
                        task,
                        title: task.title || 'Задача',
                        pinned: Boolean(task.pinned),
                        statusIcon: this.statusIcon(task.status),
                        statusColor: this.statusColor(task.status),
                        statusLabel: this.statusLabel(task.status),
                    });
                }
            }
            if (schedules.length) {
                out.push({
                    kind: 'section',
                    key: 'section:schedules',
                    label: 'Регулярные',
                    icon: 'carbon:recently-viewed',
                    count: schedules.length,
                });
                for (const sched of schedules) {
                    out.push({
                        kind: 'schedule',
                        key: 'schedule:' + (sched.id || sched.label || ''),
                        sched,
                        title: sched.label || 'Расписание',
                        sub: this.scheduleSub(sched),
                        color: !sched.enabled ? 'var(--muted-color)' : (sched.last_error ? 'var(--error-color)' : 'var(--success-color)'),
                    });
                }
            }
            return out;
        },
        get hasData() {
            return Boolean(this.data && typeof this.data === 'object');
        },
        groupIcon(group) {
            const kind = String(group?.kind || '').toLowerCase();
            if (kind === 'project')
                return group?.icon || 'carbon:rocket';
            if (kind === 'role' || kind === 'structure')
                return group?.icon || 'odant:structure';
            if (kind === 'user')
                return group?.icon || 'carbon:user-avatar';
            return group?.icon || 'icons:dashboard';
        },
        statusLabel(status) {
            if (status === 'running') return 'Выполняется';
            if (status === 'waiting') return 'Ждёт ответа';
            if (status === 'needs_review') return 'Нужна проверка';
            if (status === 'stopped' || status === 'interrupted') return 'Остановлена';
            if (status === 'error') return 'Ошибка';
            if (status === 'limit') return 'Лимит шагов';
            return 'Готово';
        },
        statusIcon(status) {
            if (status === 'running') return 'spinners:3-dots-bounce';
            if (status === 'waiting') return 'carbon:help';
            if (status === 'needs_review' || status === 'error' || status === 'limit') return 'carbon:warning';
            if (status === 'stopped' || status === 'interrupted') return 'carbon:pause';
            return 'carbon:checkmark';
        },
        statusColor(status) {
            if (status === 'running') return 'var(--accent-color)';
            if (status === 'waiting') return 'var(--warning-color)';
            if (status === 'needs_review' || status === 'error' || status === 'limit') return 'var(--error-color)';
            return 'var(--success-color)';
        },
        scheduleSub(s) {
            if (!s)
                return '';
            const parts = [];
            if (!s.enabled)
                parts.push('выключено');
            else if (s.last_error)
                parts.push('ошибка запуска');
            else
                parts.push('включено');
            if (s.when)
                parts.push(s.when);
            const next = formatShortDateTime(s.next);
            if (next)
                parts.push('след. ' + next);
            return parts.join(' · ');
        },
        _closeHost() {
            try { this.parentElement?.close?.('pick'); } catch { /* ignore */ }
        },
        async _resolveItem(path) {
            const clean = String(path || '').trim();
            if (!clean || typeof globalThis.WORK?.get_item !== 'function')
                return null;
            try {
                const raw = await globalThis.WORK.get_item(clean);
                return Array.isArray(raw) ? (raw.at(-1) || null) : (raw || null);
            }
            catch {
                return null;
            }
        },
        async openTask(task, e) {
            e?.stopPropagation?.();
            e?.preventDefault?.();
            const path = String(task?.path || '').trim();
            if (!path)
                return;
            const item = await this._resolveItem(path);
            if (!item) {
                globalThis.ODA?.showMessage?.('Задача не найдена: ' + path);
                return;
            }
            this._closeHost();
            await openInExplorerTab(item);
        },
        async openSchedule(sched, e) {
            e?.stopPropagation?.();
            e?.preventDefault?.();
            if (sched?.task) {
                const item = await this._resolveItem(sched.task);
                if (item) {
                    this._closeHost();
                    await openInExplorerTab(item);
                    return;
                }
            }
            const nodePath = String(sched?.nodePath || '').trim();
            const node = nodePath ? (nodePath === '/' ? globalThis.WORK : await this._resolveItem(nodePath)) : globalThis.WORK;
            if (!node)
                return;
            const topWin = typeof window !== 'undefined' ? (window.top || window) : null;
            const exec = (topWin && topWin !== window && typeof topWin.execute === 'function')
                ? topWin.execute
                : (typeof window !== 'undefined' && typeof window.execute === 'function' ? window.execute : null);
            if (typeof exec !== 'function')
                return;
            this._closeHost();
            await exec(node, { view: 'system/agent/rules' });
        },
        async refresh() {
            if (this._fetching)
                return;
            const seq = ++this._reqSeq;
            this._fetching = true;
            if (!this.hasData)
                this.loading = true;
            try {
                const res = await fetchUserTaskFeed();
                if (seq !== this._reqSeq)
                    return;
                if (res && typeof res === 'object') {
                    this.data = res;
                    this.dispatchEvent?.(new CustomEvent('task-feed-updated', { detail: res }));
                }
            }
            catch { /* лента обновляется по следующему событию */ }
            finally {
                if (seq === this._reqSeq) {
                    this.loading = false;
                    this._fetching = false;
                }
            }
        },
        _scheduleRefresh() {
            if (!this.isConnected)
                return;
            if (this._debounceTimer)
                clearTimeout(this._debounceTimer);
            this._debounceTimer = setTimeout(() => {
                this._debounceTimer = 0;
                this.refresh();
            }, 350);
        },
        _bindLive() {
            if (this._liveBound)
                return;
            this._liveBound = true;
            const WORK = globalThis.WORK;
            if (!WORK)
                return;
            WORK.chatEvents ??= new EventTarget();
            this._onLiveEvent = () => this._scheduleRefresh();
            for (const name of TASK_FEED_EVENTS)
                WORK.chatEvents.addEventListener(name, this._onLiveEvent);
            if (WORK.authEvents) {
                this._onAuthEvent = () => this.refresh();
                WORK.authEvents.addEventListener('auth', this._onAuthEvent);
            }
        },
        _unbindLive() {
            if (!this._liveBound)
                return;
            this._liveBound = false;
            const WORK = globalThis.WORK;
            if (this._onLiveEvent && WORK?.chatEvents) {
                for (const name of TASK_FEED_EVENTS)
                    WORK.chatEvents.removeEventListener(name, this._onLiveEvent);
            }
            if (this._onAuthEvent && WORK?.authEvents)
                WORK.authEvents.removeEventListener('auth', this._onAuthEvent);
            this._onLiveEvent = null;
            this._onAuthEvent = null;
            if (this._debounceTimer) {
                clearTimeout(this._debounceTimer);
                this._debounceTimer = 0;
            }
        },
        attached() {
            this._bindLive();
            this.refresh();
        },
        detached() {
            this._unbindLive();
            this._fetching = false;
        },
    });
}
