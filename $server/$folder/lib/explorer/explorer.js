import { fetchUserTaskFeed, TASK_FEED_EVENTS } from '/$server/$folder/lib/task-feed/task-feed.js';
import { openInExplorerTab } from '/$server/$folder/lib/open-tab.js';

const DEFAULT_WORKSPACE_GROUP = { key: 'other', label: 'Прочее', icon: 'icons:dashboard', order: 90 };
/** Группа задач в нижней рейке: первая среди групп, вкладки — точки с активными/закреплёнными задачами. */
const TASKS_GROUP = { key: 'tasks', label: 'Задачи', icon: 'carbon:task', order: 5 };
const TASKS_ACCENT_COLOR = 'var(--warning-color)';
const PINNED_TASKS_STACK_KEY = 'pinned-tasks';
const PINNED_TASKS_GROUP_KEY = '__pinned__';
/** Единый генератор палитры групп — в oda-tabs (HSV-сектора по ключу/порядку группы). */
const workspaceTint = (key, order) => {
    const fn = globalThis.ODA?.workspaceGroupTint;
    return typeof fn === 'function' ? fn(key, order) : '';
};
const TASK_ACTIVE_STATUSES = new Set(['running', 'waiting', 'needs_review']);

if (typeof ODA === 'function' && typeof customElements !== 'undefined' && !customElements.get('work-tabs-popover')) {
    ODA({
        is: 'work-tabs-popover',
        imports: 'oda//icon',
        template: /*html*/`
            <style>
                :host {
                    display: flex;
                    flex-direction: column;
                    min-width: 280px;
                    max-width: min(440px, calc(100vw - 24px));
                    max-height: min(60vh, 440px);
                    padding: 4px;
                    font-size: small;
                    box-sizing: border-box;
                }
                .tabs-popover-list {
                    @apply --vertical;
                    gap: 2px;
                    overflow: auto;
                    min-height: 0;
                }
                .tab-popover-heading {
                    padding: 6px 4px 2px;
                    font-size: 11px;
                    font-weight: 700;
                    letter-spacing: .04em;
                    text-transform: uppercase;
                    color: var(--muted-color);
                }
                .tab-popover-entry + .tab-popover-entry .tab-popover-heading {
                    margin-top: 2px;
                }
                .tab-popover-row {
                    @apply --horizontal;
                    align-items: flex-start;
                    gap: 6px;
                    padding: 6px 4px;
                    border-radius: 7px;
                    min-width: 0;
                }
                .tab-popover-row:hover { background: var(--accent-soft); }
                .tab-popover-row.active { background: color-mix(in oklch, var(--accent-color) 12%, transparent); }
                .tab-popover-icon { flex-shrink: 0; margin-top: 2px; }
                .tab-popover-main {
                    @apply --vertical;
                    flex: 1 1 auto;
                    min-width: 0;
                    gap: 1px;
                    cursor: pointer;
                }
                .tab-popover-name {
                    font-weight: 600;
                    overflow-wrap: anywhere;
                    word-break: break-word;
                    white-space: normal;
                }
                .tab-popover-path,
                .tab-popover-status {
                    font-size: 11px;
                    color: var(--muted-color);
                    overflow-wrap: anywhere;
                    word-break: break-word;
                    white-space: normal;
                }
                .tab-popover-pin,
                .tab-popover-close {
                    flex-shrink: 0;
                    display: inline-flex;
                    align-items: center;
                    justify-content: center;
                    width: 24px;
                    height: 24px;
                    border: none;
                    border-radius: 50%;
                    background: transparent;
                    color: inherit;
                    cursor: pointer;
                    padding: 0;
                }
                .tab-popover-pin:hover,
                .tab-popover-close:hover { background: color-mix(in oklch, currentColor 14%, transparent); }
                .tab-popover-close:disabled { opacity: .35; cursor: default; }
                .tab-popover-close-all {
                    flex-shrink: 0;
                    margin-top: 4px;
                    border: 1px solid var(--subtle-border);
                    border-radius: 7px;
                    background: transparent;
                    color: inherit;
                    font: inherit;
                    font-size: 12px;
                    padding: 5px 10px;
                    cursor: pointer;
                }
                .tab-popover-close-all:hover { background: var(--accent-soft); }
                .tab-popover-close-all:disabled { opacity: .45; cursor: default; }
            </style>
            <div class="tabs-popover-list">
                <div class="tab-popover-entry" ~for="items">
                    <div class="tab-popover-heading" ~if="$for.item.heading">{{$for.item.heading}}</div>
                    <div class="tab-popover-row" ~class="{ active: $for.item.active }" :data-url="$for.item.url">
                        <oda-icon class="tab-popover-icon" :icon="$for.item.icon || 'icons:dashboard'" :icon-size="16"></oda-icon>
                        <div class="tab-popover-main" @tap.stop="pickItem($for.item, $event)">
                            <div class="tab-popover-name">{{$for.item.fullName}}</div>
                            <div class="tab-popover-path" ~if="$for.item.parentPath">{{$for.item.parentPath}}</div>
                            <div class="tab-popover-status" ~if="$for.item.statusText">{{$for.item.statusText}}</div>
                        </div>
                        <button type="button" class="tab-popover-pin" ~if="!$for.item.hideActions" :title="$for.item.pinTitle || 'Закрепить'" @tap.stop="pinItem($for.item, $event)">
                            <oda-icon :icon="$for.item.pinned ? 'carbon:pin-filled' : 'carbon:pin'" :icon-size="15"></oda-icon>
                        </button>
                        <button type="button" class="tab-popover-close" ~if="!$for.item.hideActions" :disabled="!!$for.item.closeDisabled" :title="$for.item.closeDisabled ? 'Сначала открепите вкладку' : 'Закрыть'" @tap.stop="closeItem($for.item, $event)">
                            <oda-icon icon="icons:close" :icon-size="15"></oda-icon>
                        </button>
                    </div>
                </div>
            </div>
            <button type="button" class="tab-popover-close-all" :disabled="!hasClosable" @tap.stop="closeAll($event)">Закрыть все</button>
        `,
        items: [],
        get hasClosable() {
            return (Array.isArray(this.items) ? this.items : []).some(it => it && !it.pinned && !it.closeDisabled);
        },
        _finish(kind) {
            this.parentElement?.close?.(kind);
        },
        pickItem(item, e) {
            e?.stopPropagation?.();
            e?.preventDefault?.();
            this.pickAction?.(item, e);
            this._finish('pick');
        },
        async pinItem(item, e) {
            e?.stopPropagation?.();
            e?.preventDefault?.();
            await this.pinAction?.(item, e);
            const keep = this.refreshAction?.(this);
            if (keep === false)
                this._finish('pin');
        },
        async closeItem(item, e) {
            e?.stopPropagation?.();
            e?.preventDefault?.();
            if (!item || item.pinned || item.closeDisabled)
                return;
            const res = await this.closeAction?.(item, e);
            if (res === false)
                return;
            const keep = this.refreshAction?.(this);
            if (keep === false)
                this._finish('close');
        },
        async closeAll(e) {
            e?.stopPropagation?.();
            e?.preventDefault?.();
            if (!this.hasClosable)
                return;
            const res = await this.closeAllAction?.(e);
            if (res === false)
                return;
            this._finish('closeAll');
        },
    });
}

export default {
    icon: 'odant:structure',
    imports: 'oda//app-layout.js, oda//tabs.js, oda//icon, oda//button, ~/lib//tree.js, ~/lib//node-explorer.js, ~/lib//consultant.js, ~/lib//class-picker.js, ~/lib//user-profile/user-profile.js, /$server/$folder/lib/support/support.js',
    extends: 'oda-app-layout',
    template: /*html*/`
        <style>
            #bottomBar[hidden],
            #bookmarksBar[hidden] {
                display: none !important;
            }
            /* Home — без подложки и скруглений, в одну линию с иконками левой панели. */
            #bottomBar oda-button#bottomHomeBtn {
                border-radius: 0 !important;
                min-width: 52px;
                width: 52px;
                min-height: 40px;
                height: 40px;
                padding: 0 !important;
                background: transparent !important;
                box-shadow: none !important;
                color: var(--accent-back) !important;
                fill: var(--accent-back) !important;
                transition: opacity var(--duration-fast) var(--easing);
            }
            #bottomBar oda-button#bottomHomeBtn:hover,
            #bottomBar oda-button#bottomHomeBtn[light] {
                background: transparent !important;
                box-shadow: none !important;
                opacity: 0.8;
            }
            #bottomBar oda-button#bottomCloseAllBtn {
                border-radius: 0 !important;
                min-width: 36px;
                width: 36px;
                min-height: 36px;
                height: 36px;
                padding: 0 !important;
                margin-left: auto;
                background: transparent !important;
                box-shadow: none !important;
                color: var(--accent-back) !important;
                fill: var(--accent-back) !important;
                transition: opacity var(--duration-fast) var(--easing);
            }
            #bottomBar oda-button#bottomCloseAllBtn:hover {
                background: transparent !important;
                box-shadow: none !important;
                opacity: 0.75;
            }
            .plugin-overlays {
                position: absolute;
                inset: 0;
                z-index: 20;
                pointer-events: none;
            }
            .plugin-overlays:empty {
                display: none;
            }
            .plugin-overlays > * {
                pointer-events: auto;
            }
        </style>
        <item-tree order="0" slot='left-panel' :clean-structure="cleanStructure" :items-selector :show-size show-status show-users allow-focus :hide-roots :hide-tops :execute="mainTreeExecute" :$item="treeRootItem" style="height: 0"></item-tree>
        <item-consultant order="999" slot='left-panel' id="consultant" label="ИИ" icon="bootstrap:robot" :$item hidden style="height: 0"></item-consultant>
        <div flex vertical slot='main' style="overflow: hidden; position: relative;">
            <div id="pluginOverlays" class="plugin-overlays"></div>
            <item-hexagon-layout ~show="showHexagon" flex id="hexagon"></item-hexagon-layout>
            <user-profile flex ~if="showUser" id="profile"></user-profile>
            <div id="formsWrap" flex vertical ~show="showForms" style="z-index: 1; min-height: 0;">
                <iframe ~show="focusedPage === $for.item" style="border: none;" flex ~for="pages" :src="$for.item"></iframe>
            </div>
        </div>
        <div id="bottomBar" slot="footer" accent-invert class="pe-no-print" horizontal-center
            :hidden="!hasBottomBar" ~show="hasBottomBar"
            style="z-index: 2; gap: 4px; min-height: 46px; padding: 2px 0; margin-top: 1px; border-radius: 0; box-sizing: border-box;">
            <oda-button id="bottomHomeBtn" no-flex icon="icons:home" :icon-size="28" title="Главная"
                style="width: 52px; min-width: 52px; height: 40px; min-height: 40px; padding: 0; background: transparent; border-radius: 0; box-shadow: none; color: var(--accent-back); fill: var(--accent-back);"
                @tap="goHome($event)"></oda-button>
            <oda-tabs id="bookmarksBar" flex variant="rail" allow-close :allow-list="false"
                close-all-label="Закрыть все незакреплённые"
                :hidden="!hasBookmarks" ~show="hasBookmarks"
                :items="bookmarkTabItems" :focused-index="bookmarkFocusedIndex"
                @tab-select="onBookmarkSelect($event)"
                @tab-close="onBookmarkClose($event)"
                @stack-tap="onStackTap($event)"
                @stack-contextmenu="onStackContextMenu($event)"
                @more-tap="onMoreTabs($event)"
                @close-others="onBookmarkCloseOthers($event)"
                @close-right="onBookmarkCloseRight($event)"
                @close-all="closeAllBookmarks($event)"
                @tab-contextmenu="onTabContextMenu($event)"
                @group-contextmenu="onGroupContextMenu($event)"
                @group-close="onGroupClose($event)"
                style="min-width: 0; padding-left: 0; padding-right: 0;">
            </oda-tabs>
            <oda-button id="bottomCloseAllBtn" no-flex icon="icons:delete-sweep" :icon-size="22"
                title="Закрыть все незакреплённые" ~if="hasClosableTabs"
                style="width: 36px; min-width: 36px; height: 36px; min-height: 36px; padding: 0; margin-left: auto; background: transparent; border-radius: 0; box-shadow: none; color: var(--accent-back); fill: var(--accent-back);"
                @tap="closeAllBookmarks($event)"></oda-button>
        </div>
    `,
    visibleMode: 'main',
    pluginOverlayActive: false,
    _pluginOverlayMap: null,
    _pluginExplorerActions: null,
    cleanStructure: true,
    showSize: false,
    pages: [],
    bookmarks: [],
    /** Back-стек drilldown: { target: url открытой страницы, source: { url, short, view, stateKey } }.
     *  Запись добавляется при открытии страницы из другой (window.execute), расходуется при закрытии. */
    navBack: [],
    focusedPage: '',
    get hasBottomBar() {
        if (typeof window !== 'undefined' && window !== window.top)
            return false;
        if (this.mobile)
            return false;
        if (this.visibleMode === 'user')
            return (Array.isArray(this.bookmarks) && this.bookmarks.length > 0) || Boolean(this.pluginOverlayActive);
        return true;
    },
    get hasBookmarks() {
        if (typeof window !== 'undefined' && window !== window.top)
            return false;
        if (this.mobile || this.visibleMode !== 'main' || this.pluginOverlayActive)
            return false;
        const hasBookmarks = Array.isArray(this.bookmarks) && this.bookmarks.length > 0;
        return hasBookmarks || this._taskTabItems(this.focusedPage || '').length > 0 || this._pinnedTaskItems().length > 0;
    },
    /** Активные закреплённые задачи со всех доступных пользователю точек (лента user_active_tasks). */
    _pinnedTaskItems() {
        const out = [];
        const groups = Array.isArray(this._taskFeedData?.groups) ? this._taskFeedData.groups : [];
        for (const g of groups) {
            const pointPath = String(g?.pointPath || '').trim();
            const label = String(g?.label || pointPath || 'Точка');
            for (const t of Array.isArray(g?.tasks) ? g.tasks : []) {
                if (!t?.pinned)
                    continue;
                if (!TASK_ACTIVE_STATUSES.has(String(t.status || '').toLowerCase()))
                    continue;
                out.push({
                    path: String(t.path || ''),
                    title: String(t.title || 'Задача'),
                    status: String(t.status || ''),
                    updatedAt: Number(t.updatedAt) || 0,
                    pointPath,
                    pointLabel: label,
                    pointIcon: g?.icon || 'carbon:task',
                    pinned: true,
                });
            }
        }
        return out.filter(t => t.path);
    },
    /** Подгруппа «Задачи» внутри первой группы закреплённых: активные закреплённые задачи всех точек. */
    _pinnedTasksStackItem() {
        const tasks = this._pinnedTaskItems();
        if (!tasks.length)
            return null;
        return {
            kind: 'stack',
            pinned: true,
            pinnedTasksStack: true,
            closable: false,
            items: tasks,
            count: tasks.length,
            label: TASKS_GROUP.label,
            title: `${TASKS_GROUP.label} — закреплённые активные задачи (${tasks.length})`,
            icon: TASKS_GROUP.icon,
            group: PINNED_TASKS_GROUP_KEY,
            groupLabel: 'Закреплённые',
            groupColor: workspaceTint(PINNED_TASKS_GROUP_KEY),
            groupIcon: 'carbon:pin-filled',
            stackKey: PINNED_TASKS_STACK_KEY,
            stackLabel: TASKS_GROUP.label,
            stackIcon: TASKS_GROUP.icon,
            active: false,
            dirty: false,
            minWidth: '88px',
        };
    },
    get bookmarkTabItems() {
        const list = Array.isArray(this.bookmarks) ? this.bookmarks : [];
        const activeUrl = (this.visibleMode === 'main' && this.focusedPage) ? this.focusedPage : '';
        const mapItem = (b) => {
            const meta = this._bookmarkGroupMeta(b);
            const stack = this._bookmarkStackMeta(b);
            return {
                ...b,
                kind: 'tab',
                closable: !b?.pinned,
                pinned: Boolean(b?.pinned),
                dirty: Boolean(b?.dirty),
                active: Boolean(activeUrl && b?.url === activeUrl),
                icon: b?.icon || this._defaultIconForItem(null, b?.short) || meta.icon || 'icons:dashboard',
                group: meta.key,
                groupLabel: meta.label,
                groupColor: meta.color,
                groupIcon: meta.icon,
                groupOrder: meta.order,
                stackKey: stack.key,
                stackLabel: stack.label,
                stackIcon: stack.icon,
                parentPath: b?.parentPath || this._parentPathOfShort(b?.short),
                minWidth: '88px',
            };
        };
        const pinned = list.filter(b => b?.pinned).map(mapItem);
        const rest = list.filter(b => b && !b.pinned);
        const stacks = new Map();
        for (const b of rest) {
            const item = mapItem(b);
            const key = `${item.group || ''}\u0000${item.stackKey || ''}`;
            let group = stacks.get(key);
            if (!group) {
                group = { key: item.stackKey, group: item.group, items: [] };
                stacks.set(key, group);
            }
            group.items.push(item);
        }
        const out = [...pinned];
        for (const group of stacks.values()) {
            if (group.items.length === 1) {
                out.push(group.items[0]);
                continue;
            }
            const activeItem = group.items.find(it => it.active) || null;
            const stackHead = group.items[0];
            const stackLabel = stackHead.stackLabel || stackHead.groupLabel || 'Вкладки';
            const stackIcon = stackHead.stackIcon || stackHead.groupIcon || stackHead.icon || '';
            // Ни одна вкладка подгруппы не активна — показываем название и иконку подгруппы,
            // а не последнюю «застрявшую» вкладку.
            const shown = activeItem || stackHead;
            const label = activeItem ? activeItem.label : stackLabel;
            const icon = activeItem ? (activeItem.icon || stackIcon) : (stackIcon || shown.icon || '');
            out.push({
                ...shown,
                kind: 'stack',
                closable: false,
                pinned: false,
                items: group.items,
                count: group.items.length,
                group: group.group,
                stackKey: group.key,
                stackLabel,
                stackIcon,
                label,
                icon,
                title: `${label} — ${group.items.length} вкладок`.trim(),
                active: Boolean(activeItem),
                dirty: group.items.some(it => it.dirty),
            });
        }
        const pinnedTaskStack = this._pinnedTasksStackItem();
        if (pinnedTaskStack)
            out.push(pinnedTaskStack);
        const all = [...out, ...this._taskTabItems(activeUrl)];
        const orderOf = (it) => it?.pinned ? -1000 : (Number.isFinite(Number(it?.groupOrder)) ? Number(it.groupOrder) : DEFAULT_WORKSPACE_GROUP.order);
        all.sort((a, b) => orderOf(a) - orderOf(b));
        return all;
    },
    /** URL вкладки задач точки: штатная форма со скрытым представлением tasks и параметром точки. */
    _taskTabUrl(pointPath) {
        const clean = String(pointPath || '').trim().replace(/\/+$/, '');
        const origin = (typeof window !== 'undefined' && window.location?.origin) || '';
        const point = clean || '/';
        return encodeURI(origin + clean + '/~/handlers/pages/form/index.html') + '?view=tasks&point=' + encodeURIComponent(point);
    },
    _isTaskTabUrl(url) {
        const s = String(url || '');
        return /[?&]view=tasks(?:&|$)/.test(s) && /[?&]point=/.test(s);
    },
    _taskPointFromUrl(url) {
        const m = /[?&]point=([^&#]*)/.exec(String(url || ''));
        if (!m)
            return '';
        try { return decodeURIComponent(m[1]); }
        catch { return ''; }
    },
    _taskTabItem(group, count, activeUrl) {
        const pointPath = String(group?.pointPath || '').trim();
        const label = String(group?.label || pointPath || 'Точка');
        const url = this._taskTabUrl(pointPath);
        const n = Number(count) || 0;
        return {
            kind: 'tab',
            taskPoint: pointPath,
            url,
            short: pointPath,
            label,
            title: `${label} — задачи (${n})`,
            icon: group?.icon || 'carbon:task',
            closable: false,
            pinned: false,
            dirty: false,
            error: Boolean(this._taskFeedError),
            errorTitle: 'Ошибка обновления задач — нажмите, чтобы повторить',
            active: Boolean(activeUrl && url === activeUrl),
            group: TASKS_GROUP.key,
            groupLabel: TASKS_GROUP.label,
            groupColor: workspaceTint(TASKS_GROUP.key, TASKS_GROUP.order),
            groupIcon: TASKS_GROUP.icon,
            groupOrder: TASKS_GROUP.order,
            stackKey: `tasks:${pointPath}`,
            stackLabel: TASKS_GROUP.label,
            stackIcon: TASKS_GROUP.icon,
            parentPath: pointPath,
            tabColor: group?.hasNeedsReview ? TASKS_ACCENT_COLOR : '',
            count: n > 0 ? n : undefined,
            minWidth: '88px',
        };
    },
    /** Динамические вкладки группы «Задачи»: по вкладке на точку с активными/закреплёнными задачами. */
    _taskTabItems(activeUrl = '') {
        const items = [];
        const seen = new Set();
        const groups = Array.isArray(this._taskFeedData?.groups) ? this._taskFeedData.groups : [];
        for (const g of groups) {
            const pointPath = String(g?.pointPath || '').trim();
            if (!pointPath || seen.has(pointPath))
                continue;
            const count = Array.isArray(g.tasks) ? g.tasks.length : (Number(g.count) || 0);
            if (count <= 0)
                continue;
            seen.add(pointPath);
            items.push(this._taskTabItem({ ...g, pointPath }, count, activeUrl));
        }
        if (this._taskFeedError && !items.length) {
            items.push({
                kind: 'tab',
                taskError: true,
                url: '',
                label: 'Задачи',
                title: 'Ошибка загрузки задач — нажмите, чтобы повторить',
                errorTitle: 'Ошибка загрузки задач — нажмите, чтобы повторить',
                icon: 'carbon:warning',
                closable: false,
                pinned: false,
                active: false,
                error: true,
                count: '!',
                group: TASKS_GROUP.key,
                groupLabel: TASKS_GROUP.label,
                groupColor: workspaceTint(TASKS_GROUP.key, TASKS_GROUP.order),
                groupIcon: TASKS_GROUP.icon,
                groupOrder: TASKS_GROUP.order,
                stackKey: 'tasks:__error__',
                stackLabel: TASKS_GROUP.label,
                stackIcon: TASKS_GROUP.icon,
                minWidth: '88px',
            });
            return items;
        }
        return items;
    },
    /** Вкладка задачи живёт по данным: исчезнувшие вкладки точек убираются, активная уступает фокус соседней. */
    _pruneFocusedTaskTab() {
        const validUrls = new Set(this._taskTabItems(this.focusedPage || '').map(it => it.url).filter(Boolean));
        try {
            for (const u of [...(this.pages || [])]) {
                if (this._isTaskTabUrl(u) && !validUrls.has(u))
                    this.pages.remove(u);
            }
        }
        catch { /* ignore */ }
        const url = this.focusedPage || '';
        if (!url || !this._isTaskTabUrl(url) || validUrls.has(url))
            return;
        this._activateNextTab(url);
    },
    /** Перейти на первую доступную вкладку (задачу точки, обычную закладку или вкладку стека) либо на главную. */
    _activateNextTab(excludeUrl = '') {
        const list = this.bookmarkTabItems || [];
        const next = list.find(it => it?.url && it.url !== excludeUrl && (it.taskPoint || it.kind === 'tab')) || null;
        if (next?.taskPoint) {
            this.activateTaskTab(next);
            return true;
        }
        let bm = next?.url ? this._findBookmark(next.url) : null;
        if (!bm) {
            const stack = list.find(it => it?.kind === 'stack' && (it.items || []).some(x => x?.url && x.url !== excludeUrl));
            const first = stack ? (stack.items || []).find(x => x?.url && x.url !== excludeUrl) : null;
            bm = first?.url ? this._findBookmark(first.url) : null;
        }
        if (bm) {
            this.activateBookmark?.(bm);
            return true;
        }
        this.focusedPage = '';
        try { history.replaceState(null, '', window.location.pathname); } catch { /* ignore */ }
        this._saveBookmarksState?.();
        return false;
    },
    async _retryTaskFeed() {
        return this._loadTaskFeed();
    },
    activateTaskTab(item) {
        if (!item?.url)
            return;
        this.visibleMode = 'main';
        this.load_page(item.url, { bookmark: false });
        if (this._taskFeedError)
            this._retryTaskFeed();
    },
    get bookmarkFocusedIndex() {
        if (this.visibleMode !== 'main' || !this.focusedPage)
            return -1;
        const url = this.focusedPage;
        const items = this.bookmarkTabItems || [];
        const idx = items.findIndex(it => it?.kind === 'tab' && it.url === url);
        if (idx >= 0)
            return idx;
        return items.findIndex(it => it?.kind === 'stack' && (it.items || []).some(x => x?.url === url));
    },
    async goHome(e) {
        e?.stopPropagation?.();
        // Home схлопывает всё: закрывает все незакреплённые вкладки/формы и сворачивает группы.
        try { await this.closeAllBookmarks?.(e); } catch { /* ignore */ }
        const bar = this.$?.('#bookmarksBar');
        if (bar)
            bar.collapsedGroups = bar._groupKeys?.() || [];
        this.visibleMode = 'main';
        this.focusedPage = '';
        this._saveBookmarksState();
        history.replaceState(null, '', window.location.pathname + '#');
    },
    get mainTreeExecute() {
        return this._mainTreeExec ??= (item) => {
            if (!item || item.isCategoryGroup || item.DATA?.transitOnly === true)
                return;
            return this.openItem(item, { resetView: true });
        };
    },
    _groupMetaFrom(value) {
        if (!value)
            return null;
        if (typeof value === 'string')
            return { key: value, label: value, color: workspaceTint(value, DEFAULT_WORKSPACE_GROUP.order), icon: '', order: DEFAULT_WORKSPACE_GROUP.order };
        if (typeof value === 'object' && value.key) {
            const order = Number(value.order);
            const normOrder = Number.isFinite(order) ? order : DEFAULT_WORKSPACE_GROUP.order;
            return {
                key: String(value.key),
                label: String(value.label || value.key),
                color: workspaceTint(String(value.key), normOrder),
                icon: String(value.icon || ''),
                order: normOrder,
            };
        }
        return null;
    },
    _workspaceGroupMetaOfItem($item) {
        return this._groupMetaFrom($item?.DATA?.workspaceGroup ?? $item?.workspaceGroup);
    },
    _groupForItem($item) {
        return this._workspaceGroupMetaOfItem($item) || { ...DEFAULT_WORKSPACE_GROUP };
    },
    _bookmarkGroupMeta(b = {}) {
        if (b?.group && typeof b.group === 'string') {
            const order = Number(b.groupOrder);
            const normOrder = Number.isFinite(order) ? order : DEFAULT_WORKSPACE_GROUP.order;
            return {
                key: b.group,
                label: String(b.groupLabel || b.group),
                color: workspaceTint(b.group, normOrder),
                icon: String(b.groupIcon || ''),
                order: normOrder,
            };
        }
        return { ...DEFAULT_WORKSPACE_GROUP, color: workspaceTint(DEFAULT_WORKSPACE_GROUP.key, DEFAULT_WORKSPACE_GROUP.order) };
    },
    _parentPathOfShort(short) {
        let s = String(short || '').trim().replace(/\\/g, '/').replace(/\/+$/, '');
        if (!s || s === '/')
            return '/';
        const idx = s.lastIndexOf('/');
        return idx > 0 ? s.slice(0, idx) : '/';
    },
    _bookmarkStackMeta(b = {}) {
        const group = this._bookmarkGroupMeta(b);
        return {
            key: String(b?.stackKey || '').trim() || `group:${group.key || 'other'}`,
            label: String(b?.stackLabel || '').trim() || group.label || 'Вкладки',
            icon: String(b?.stackIcon || '').trim() || String(b?.icon || '').trim() || String(b?.groupIcon || '').trim(),
        };
    },
    _workspaceStackOfItem($item) {
        const raw = $item?.DATA?.workspaceStack ?? $item?.workspaceStack;
        if (!raw || typeof raw !== 'object')
            return null;
        const key = String(raw.key || '').trim();
        if (!key)
            return null;
        return {
            key,
            label: String(raw.label || '').trim(),
            icon: String(raw.icon || '').trim(),
        };
    },
    _applyStackMeta(target, stack) {
        if (!target || !stack?.key)
            return false;
        const next = { key: stack.key, label: stack.label || '', icon: stack.icon || '' };
        const changed = target.stackKey !== next.key
            || target.stackLabel !== next.label
            || target.stackIcon !== next.icon;
        if (changed) {
            target.stackKey = next.key;
            target.stackLabel = next.label;
            target.stackIcon = next.icon;
        }
        return changed;
    },
    _applyGroupMeta(target, meta) {
        if (!target || !meta)
            return false;
        const nextOrder = Number(meta.order);
        // Пустая иконка в метаданных не затирает уже известную иконку группы (иначе она теряется).
        const nextIcon = String(meta.icon || '') || String(target.groupIcon || '');
        const changed = target.group !== meta.key
            || target.groupLabel !== meta.label
            || target.groupColor !== meta.color
            || String(target.groupIcon || '') !== nextIcon
            || Number(target.groupOrder) !== nextOrder;
        if (changed) {
            target.group = meta.key;
            target.groupLabel = meta.label;
            target.groupColor = meta.color;
            target.groupIcon = nextIcon;
            target.groupOrder = nextOrder;
        }
        return changed;
    },
    _tabGroupsOf(list = this.bookmarks) {
        const source = Array.isArray(list) ? list : [];
        const by = new Map();
        for (const b of source) {
            if (!b)
                continue;
            const meta = this._bookmarkGroupMeta(b);
            let g = by.get(meta.key);
            if (!g) {
                g = { ...meta, items: [] };
                by.set(meta.key, g);
            }
            else if (!g.label || g.label === g.key) {
                g.label = meta.label;
                g.color = meta.color || g.color;
            }
            g.items.push(b);
        }
        const groups = [...by.values()];
        groups.sort((a, b) => (a.order - b.order) || String(a.label).localeCompare(String(b.label), 'ru'));
        return groups;
    },
    _orderedBookmarks(list = this.bookmarks) {
        return this._tabGroupsOf(list).flatMap(g => g.items);
    },
    get tabGroups() {
        return this._tabGroupsOf(this.bookmarks);
    },
    get tabEntries() {
        const out = [];
        const activeUrl = this.focusedPage || '';
        for (const b of this._orderedBookmarks()) {
            const meta = this._bookmarkGroupMeta(b);
            const active = Boolean(activeUrl && this.visibleMode === 'main' && b.url === activeUrl);
            out.push({
                kind: 'tab',
                group: meta.key,
                groupLabel: meta.label,
                groupIcon: meta.icon || b.groupIcon || '',
                color: meta.color || b.groupColor,
                tab: b,
                active,
                dirty: Boolean(b.dirty),
                title: b.title || b.label || '',
                stackKey: this._bookmarkStackMeta(b).key,
            });
        }
        return out;
    },
    tabEntryClass(entry) {
        if (entry?.kind === 'group')
            return 'tab-entry group-head';
        if (entry?.kind === 'tab')
            return `tab-entry workspace-tab-holder${entry.active ? ' active' : ''}${entry.tab?.pinned ? ' pinned' : ''}${entry.dirty ? ' dirty' : ''}`;
        return 'tab-entry';
    },
    get hasClosableTabs() {
        return (Array.isArray(this.bookmarks) ? this.bookmarks : []).some(b => b && !b.pinned);
    },
    get showHexagon(){
        return this.visibleMode === 'main' && !this.focusedPage && !this.pluginOverlayActive;
    },
    get showUser(){
        return this.visibleMode === 'user';
    },
    set showUser(n){
        this.visibleMode = n ? 'user' : 'main';
    },
    get showForms(){
        return !!this.focusedPage && this.visibleMode === 'main' && !this.pluginOverlayActive;
    },
    _mountPluginOverlays() {
        const host = this.$?.('#pluginOverlays');
        if (!host || !this._pluginOverlayMap)
            return;
        for (const el of this._pluginOverlayMap.values()) {
            if (el && el.parentNode !== host)
                host.appendChild(el);
        }
    },
    onRender() {
        this._mountPluginOverlays();
    },
    /** Общий слот плагина: полноэкранный оверлей в основной области проводника. */
    setPluginOverlay(id, element) {
        const key = String(id || '').trim();
        if (!key || !element || typeof element !== 'object')
            return null;
        this._pluginOverlayMap ??= new Map();
        const prev = this._pluginOverlayMap.get(key);
        if (prev && prev !== element) {
            try { prev.remove?.(); } catch { /* ignore */ }
        }
        this._pluginOverlayMap.set(key, element);
        this._mountPluginOverlays();
        this.pluginOverlayActive = this._pluginOverlayMap.size > 0;
        this._refreshLeftButtons?.();
        this.invalidate?.('showForms', 'showHexagon', 'hasBookmarks', 'hasBottomBar');
        this.render?.();
        return element;
    },
    clearPluginOverlay(id) {
        const key = String(id || '').trim();
        const map = this._pluginOverlayMap;
        if (!map || !key || !map.has(key))
            return false;
        const el = map.get(key);
        map.delete(key);
        try { el?.remove?.(); } catch { /* ignore */ }
        this.pluginOverlayActive = map.size > 0;
        this._refreshLeftButtons?.();
        this.invalidate?.('showForms', 'showHexagon', 'hasBookmarks', 'hasBottomBar');
        this.render?.();
        return true;
    },
    getPluginOverlay(id) {
        return this._pluginOverlayMap?.get(String(id || '').trim()) || null;
    },
    /** Динамическое действие плагина в левой панели (например, возврат к активному звонку). */
    setPluginAction(id, action) {
        const key = String(id || '').trim();
        if (!key || !action || typeof action !== 'object')
            return false;
        this._pluginExplorerActions ??= new Map();
        this._pluginExplorerActions.set(key, action);
        this._refreshLeftButtons?.();
        return true;
    },
    clearPluginAction(id) {
        const key = String(id || '').trim();
        const map = this._pluginExplorerActions;
        if (!map || !key || !map.has(key))
            return false;
        map.delete(key);
        this._refreshLeftButtons?.();
        return true;
    },

    get hexagon() {
        return this.$('#hexagon');
    },
    user_icon: {
        $def: 'icons:account-circle',
        get() {
            return Promise.resolve(WORK.USER?.icon).then(i => i || 'icons:account-circle');
        }
    },
    /**
     * Кнопки в нижней части левой панели. Кнопка звонка показывается ТОЛЬКО во время
     * звонка/видеоконференции: раньше у неё выставлялся `hidden: true`, но рендер кнопок
     * через ~props логический `hidden` не применяет, поэтому кнопка висела всегда.
     */
    _buildLeftButtons() {
        if (typeof window !== 'undefined' && window !== window.top)
            return [];
        const user = WORK.USER;
        const userIcon = typeof user?.icon === 'string' && user.icon ? user.icon : (this._resolvedUserIcon || 'icons:account-circle');
        const userColor = typeof user?.iconColor === 'string' && user.iconColor ? user.iconColor : 'transparent';
        const buttons = [];
        const pluginActions = this._pluginExplorerActions;
        if (pluginActions?.size) {
            const list = [...pluginActions.entries()].sort((a, b) =>
                (Number(a[1]?.order ?? 100) - Number(b[1]?.order ?? 100)) || a[0].localeCompare(b[0]));
            for (const /** @type {[string, any]} */ [, action] of list) {
                if (!action || action.visible === false)
                    continue;
                buttons.push({
                    round: action.round !== false,
                    icon: action.icon || 'icons:action',
                    default: action.default || '',
                    title: action.title || action.label || '',
                    rainbow: Boolean(action.rainbow),
                    errorInvert: Boolean(action.errorInvert),
                    style: action.style || '',
                    click: () => action.click?.({ explorer: this }),
                });
            }
        }
        if (WORK?.uid && this._unassigned) {
            buttons.push({
                round: true,
                icon: 'carbon:user-avatar',
                default: 'carbon:user-avatar',
                title: 'Личный кабинет',
                rainbow: false,
                errorInvert: false,
                style: '',
                click: () => {
                    this._autoOpenedLogin = false;
                    this.openPortal?.();
                },
            });
        }
        if (WORK?.uid && this.mobile) {
            const counts = this._taskFeedData?.counts || {};
            const total = Number(counts.total) || 0;
            const active = Number(counts.active) || 0;
            buttons.push({
                round: true,
                icon: 'carbon:task',
                default: '',
                title: total > 0 ? `Мои задачи (${total})` : 'Мои задачи',
                rainbow: active > 0,
                errorInvert: false,
                style: '',
                click: () => {
                    this.openTasksForm?.();
                },
            });
        }
        if (WORK?.uid) {
            const supPending = Number(this._supportUnread || 0) + Number(this._supportRemotePending || 0);
            buttons.push({
                round: true,
                icon: 'icons:bug-report',
                default: '',
                title: supPending > 0
                    ? `Сообщить о проблеме (${supPending} уведомл.)`
                    : 'Сообщить о проблеме',
                rainbow: Boolean(this._supportRemotePending > 0 || this._supportUnread > 0),
                errorInvert: false,
                style: '',
                click: () => globalThis.ODA?.openSupportReportDialog?.(),
            });
        }
        const isConnected = Boolean(WORK?.uid && (WORK.connected || WORK._ws?.readyState === 1));
        const wsRejectNote = WORK?._wsRejectReason ? `: ${WORK._wsRejectReason}` : '';
        buttons.push({
            round: true,
            icon: userIcon,
            default: 'icons:account-circle',
            subIcon: WORK?.uid ? (isConnected ? 'unicon:check-circle' : 'icons:error-outline') : '',
            subIconColor: WORK?.uid ? (isConnected ? 'lime' : 'var(--warning-color)') : '',
            title: (user?.label || 'Профиль') + (WORK?.uid ? (isConnected ? ' (подключён к серверу)' : ` (нет подключения к серверу${wsRejectNote})`) : ''),
            rainbow: false,
            style: `color: white; fill: white; background:${userColor}`,
            click: async () => {
                if (WORK?.uid) {
                    const userNode = WORK.USER || await WORK.get_$user?.(WORK.uid).catch(() => null);
                    if (userNode) {
                        this._autoOpenedLogin = false;
                        this.visibleMode = 'main';
                        if (this._unassigned)
                            window.execute?.(userNode);
                        else
                            window.execute?.(userNode, { view: 'system/profile' });
                        return;
                    }
                }
                this.showUser = true;
            },
            errorInvert: !WORK.uid,
        });
        return buttons;
    },
    _leftButtonsSig(list) {
        return (list || []).map(b => `${b.icon || ''}|${b.subIcon || ''}|${b.subIconColor || ''}|${b.title || ''}|${Boolean(b.rainbow)}|${Boolean(b.errorInvert)}|${b.style || ''}`).join(';;');
    },
    /** Пересобрать кнопки (только при реальном изменении состава/иконки или пустом списке, чтобы левая панель не мигала и не пропадала). */
    _refreshLeftButtons(force = false) {
        const next = this._buildLeftButtons();
        const sig = this._leftButtonsSig(next);
        const emptyNow = !Array.isArray(this.left_buttons) || this.left_buttons.length === 0;
        if (force || emptyNow || sig !== this._lastLeftButtonsSig) {
            this._lastLeftButtonsSig = sig;
            this.left_buttons = next;
        }
        const icon = WORK.USER?.icon;
        if (icon && typeof icon.then === 'function') {
            Promise.resolve(icon).then(res => {
                const str = typeof res === 'string' && res ? res : '';
                if (!str || str === this._resolvedUserIcon)
                    return;
                this._resolvedUserIcon = str;
                this._refreshLeftButtons();
            }).catch(() => { /* ignore */ });
        }
        return this.left_buttons;
    },
    _supportUnread: 0,
    _supportRemotePending: 0,
    _unassigned: false,
    /** Ролевой контекст: пользователь без назначений работает в своём личном кабинете `/USERS/<uid>`. */
    async _loadPortalScope() {
        this._unassigned = false;
        if (!WORK?.uid || WORK?.DEV_MODE || typeof WORK?.fetch !== 'function')
            return null;
        const scope = await WORK.fetch('/', 'my_scope').catch(() => null);
        if (!scope || scope.isUnassigned !== true)
            return scope;
        this._unassigned = true;
        return scope;
    },
    /** Открыть личный кабинет пользователя (`$user`, `/USERS/<uid>`) во вкладке explorer. */
    async openPortal() {
        if (!WORK?.uid)
            return false;
        let item = WORK.USER || null;
        if (!item && typeof WORK.get_$user === 'function')
            item = await WORK.get_$user(WORK.uid).catch(() => null);
        if (!item)
            return false;
        if (typeof window !== 'undefined' && typeof window.execute === 'function')
            await window.execute(item);
        return true;
    },
    async _refreshSupportBadge() {
        if (!WORK?.uid || typeof WORK?.fetch !== 'function') return;
        try {
            const res = await WORK.fetch('/', 'support_list', { sync: 'background' });
            const nextUnread = Number(res?.unreadTotal || 0);
            const nextRemote = Number(res?.remoteRequests || 0);
            if (nextUnread !== this._supportUnread || nextRemote !== this._supportRemotePending) {
                this._supportUnread = nextUnread;
                this._supportRemotePending = nextRemote;
                this._refreshLeftButtons();
            }
        }
        catch { /* ignore */ }
    },
    _taskFeedData: null,
    _taskFeedError: false,
    _taskFeedWsTimer: 0,
    _taskFeedWsBound: false,
    _onTaskFeedWs: null,
    _onTaskFeedWsConnect: null,
    get taskFeedCounts() {
        const c = this._taskFeedData?.counts;
        return {
            active: Number(c?.active) || 0,
            pinned: Number(c?.pinned) || 0,
            total: Number(c?.total) || 0,
        };
    },
    _setTaskFeedError(flag) {
        const next = Boolean(flag);
        if (this._taskFeedError === next)
            return;
        this._taskFeedError = next;
        this.invalidate?.('taskFeedCounts', 'bookmarkTabItems', 'hasBookmarks', 'bookmarkFocusedIndex');
        this._pruneFocusedTaskTab?.();
    },
    _applyTaskFeedData(data) {
        this._taskFeedData = data && typeof data === 'object' ? data : null;
        this.invalidate?.('taskFeedCounts', 'bookmarkTabItems', 'hasBookmarks', 'bookmarkFocusedIndex');
        this._refreshLeftButtons?.();
        this._pruneFocusedTaskTab?.();
    },
    async _loadTaskFeed() {
        if (!WORK?.uid || typeof WORK?.fetch !== 'function') {
            this._setTaskFeedError(false);
            this._applyTaskFeedData(null);
            return null;
        }
        try {
            const res = await fetchUserTaskFeed();
            if (!res || typeof res !== 'object') {
                this._setTaskFeedError(true);
                return null;
            }
            this._setTaskFeedError(false);
            this._applyTaskFeedData(res);
            return res;
        }
        catch {
            this._setTaskFeedError(true);
            return null;
        }
    },
    _scheduleTaskFeedRefresh() {
        if (typeof window === 'undefined')
            return;
        if (this._taskFeedWsTimer)
            clearTimeout(this._taskFeedWsTimer);
        this._taskFeedWsTimer = setTimeout(() => {
            this._taskFeedWsTimer = 0;
            this._loadTaskFeed();
        }, 300);
    },
    _bindTaskFeedLive() {
        if (this._taskFeedWsBound || typeof WORK === 'undefined')
            return;
        this._taskFeedWsBound = true;
        WORK.chatEvents ??= new EventTarget();
        this._onTaskFeedWs = () => this._scheduleTaskFeedRefresh();
        for (const name of TASK_FEED_EVENTS)
            WORK.chatEvents.addEventListener(name, this._onTaskFeedWs);
        WORK.wsEvents ??= new EventTarget();
        this._onTaskFeedWsConnect = () => {
            if (WORK?.uid)
                this._loadTaskFeed();
        };
        WORK.wsEvents.addEventListener('ws:connect', this._onTaskFeedWsConnect);
    },
    _unbindTaskFeedLive() {
        if (!this._taskFeedWsBound)
            return;
        this._taskFeedWsBound = false;
        if (this._onTaskFeedWs && WORK?.chatEvents) {
            for (const name of TASK_FEED_EVENTS)
                WORK.chatEvents.removeEventListener(name, this._onTaskFeedWs);
        }
        if (this._onTaskFeedWsConnect && WORK?.wsEvents)
            WORK.wsEvents.removeEventListener('ws:connect', this._onTaskFeedWsConnect);
        this._onTaskFeedWs = null;
        this._onTaskFeedWsConnect = null;
        if (this._taskFeedWsTimer) {
            clearTimeout(this._taskFeedWsTimer);
            this._taskFeedWsTimer = 0;
        }
    },
    async openTasksForm() {
        const topWin = typeof window !== 'undefined' ? (window.top || window) : null;
        const exec = (topWin && topWin !== window && typeof topWin.execute === 'function')
            ? topWin.execute
            : (typeof window !== 'undefined' && typeof window.execute === 'function' ? window.execute : null);
        const item = this.$item || (typeof WORK?.get_item === 'function' ? await WORK.get_item('/').catch(() => null) : null);
        if (typeof exec === 'function' && item)
            await exec(item, { view: 'tasks' });
        if (this.mobile && this.left_drawer)
            this.left_drawer.closed = true;
        return true;
    },
    _onFocusedIndexChanged(e) {
        this.visibleMode = 'main';
        const drawer = this.left_drawer;
        const activeCtrl = drawer?.controls?.[drawer.focusedIndex];
        if (activeCtrl && typeof activeCtrl.onShow === 'function')
            activeCtrl.onShow();
    },
    /**
     * Открыть панель ИИ «Консультант» вместо дерева в левой панели
     * и (если передан контекст открытой формы) автоматически задать вопрос.
     */
    async openConsultant(ctx) {
        this.visibleMode = 'main';
        const drawer = this.left_drawer;
        const consultant = this.$('#consultant') || this.$('item-consultant');
        if (drawer) {
            const controls = drawer.controls || [];
            const idx = controls.findIndex(c => c === consultant || c?.localName === 'item-consultant' || c?.id === 'consultant');
            if (idx >= 0) {
                drawer.closed = false;
                const tabs = drawer.$?.('app-tabs');
                if (tabs)
                    tabs.focusedIndex = idx;
                drawer.focusedIndex = idx;
                drawer._persistActiveTab?.(idx);
                drawer.updateControls?.();
            }
        }
        if (consultant) {
            consultant.onShow?.();
            if (ctx)
                await consultant.askAboutContext(ctx);
        }
        return consultant;
    },
    async _onClose(e) {
        let $item = e.detail.value;
        let iframe = this.$$('iframe').find(f => f.src === $item.open_url);
        let result = await iframe?.contentWindow.close();
    },
    get icon() {
        return this.$handler?.icon;
    },
    hideRoots: 2,
    hideTops: 0,
    itemsSelector: 'items',
    _treeScopeUser: null,
    get treeRootItem() {
        return this._treeScopeUser || this.$item;
    },
    async _syncExplorerTreeScope() {
        if (!this.$item)
            return;
        if (WORK.DEV_MODE || !WORK.uid) {
            this._treeScopeUser = null;
            this.hideRoots = 2;
            this.hideTops = 0;
            return;
        }
        if (this.$item.type === '$server') {
            try {
                const isAdm = await this.$item.isBoss;
                this._treeScopeUser = null;
                this.hideRoots = 2;
                this.hideTops = isAdm ? 0 : 1;
            }
            catch { /* ignore */ }
        }
    },

    _bookmarksStorageKey() {
        const root = this.$item?.short || this.$item?.path || '/';
        return 'work.explorer.bookmarks:' + root;
    },
    _resolveDataRootPath(rawPath, $item = null) {
        const fn = globalThis.__workClassPicker?.resolveDataRootPath || globalThis.WORK?.resolveDataRootPath;
        if (typeof fn === 'function')
            return fn(rawPath, $item);
        if (!rawPath || typeof rawPath !== 'string')
            return '';
        if ($item && ($item.type === '$file' || $item.type === '$handler' || (globalThis.CORE?.$file && $item instanceof globalThis.CORE.$file)))
            return '';
        const clean = rawPath.replace(/\/~\/handlers\/.*$/, '').replace(/\/+$/, '');
        const m = /^(.*?\/(?:PLUGINS|MODULES)\/[^/]+\/[^/]+)(?:\/(.+))?$/.exec(clean);
        if (m)
            return m[1];
        const m2 = /^(.*?\/(?:OPERATIONS|CATALOGS|REGISTER|STRUCTS))(?:\/(.+))?$/.exec(clean);
        if (m2)
            return m2[1];
        return '';
    },
    _extractShortFromUrl(pageUrl = '') {
        if (!pageUrl)
            return '';
        try {
            let s = decodeURI(String(pageUrl));
            if (s.startsWith(window.location.origin))
                s = s.slice(window.location.origin.length);
            s = s.replace(/\/index\.html$/, '');
            s = s.replace(/\/~\/handlers\/pages\/[^/]+\/?$/, '');
            return s || '/';
        }
        catch {
            return '';
        }
    },
    _extractHashFromUrl(pageUrl = '') {
        if (!pageUrl)
            return '';
        try {
            let s = decodeURI(String(pageUrl));
            if (s.startsWith(window.location.origin))
                s = s.slice(window.location.origin.length);
            s = s.replace(/\/index\.html$/, '');
            return '#' + s;
        }
        catch {
            return '';
        }
    },
    _defaultLabelForShort(short = '') {
        const clean = String(short || '').replace(/\/+$/, '');
        const last = clean.split('/').filter(Boolean).pop() || 'Форма';
        // Фолбэк до гидратации узла: дат-файлы — «дата · пользователь»; читаемый label
        // узла (напр. title задачи) подтянется из серверного info при гидратации закладки.
        const dated = CORE?.$file?.formatDatedFileLabel?.(last);
        if (dated)
            return dated;
        if (last === 'REGISTER')
            return 'Бухгалтерский журнал';
        if (last === 'OPERATIONS')
            return 'Операции';
        if (last === 'CATALOGS')
            return 'Справочники';
        return last;
    },
    _defaultIconForItem($item, short = '') {
        if ($item?.DATA?.icon)
            return $item.DATA.icon;
        if ($item?.icon && typeof $item.icon === 'string')
            return $item.icon;
        const last = String(short || '').split('/').filter(Boolean).pop() || '';
        if (last === 'REGISTER')
            return 'odant:grid';
        if (/^\d+(?:\.\d+)?$/.test(last))
            return 'odant:calendar';
        if (/\.[a-z0-9]+$/i.test(last)) {
            const ext = last.split('.').pop().toLowerCase();
            return 'files-color:s-' + ext;
        }
        return 'icons:dashboard';
    },
    /** Запомнить источник drilldown: текущая активная закладка становится источником для targetUrl.
     *  Вызывается из window.execute перед load_page; повторное открытие той же страницы из того же
     *  источника не плодит записей, а открытие из нового источника заменяет прежнюю. */
    _pushNavBack(targetUrl) {
        const sourceUrl = this.focusedPage || '';
        if (!targetUrl || !sourceUrl || sourceUrl === targetUrl)
            return;
        const src = (this.bookmarks || []).find(b => b?.url === sourceUrl)
            || (this._isTaskTabUrl(sourceUrl)
                ? { url: sourceUrl, short: this._taskPointFromUrl(sourceUrl), stateKey: '' }
                : null);
        if (!src)
            return;
        let view = '';
        try {
            const frame = (this.$$?.('iframe') || []).find(f => f.src === sourceUrl);
            const wf = frame?.contentDocument?.querySelector?.('pages-form')?.$?.('work-form')
                || frame?.contentDocument?.querySelector?.('work-form');
            view = String(wf?.view?.id || '');
        }
        catch { /* ignore */ }
        const entry = { target: targetUrl, source: { url: src.url, short: src.short || '', view, stateKey: src.stateKey || '' } };
        const list = (Array.isArray(this.navBack) ? this.navBack : []).filter(e => e?.target !== targetUrl);
        list.push(entry);
        this.navBack = list.slice(-50);
        this._saveBookmarksState();
    },
    /** Изъять источник для закрываемой страницы (последняя запись по target). */
    _popNavBack(targetUrl) {
        const list = Array.isArray(this.navBack) ? this.navBack : [];
        for (let i = list.length - 1; i >= 0; i--) {
            if (list[i]?.target !== targetUrl)
                continue;
            const source = list[i].source || null;
            this.navBack = list.filter((_, j) => j !== i);
            return source;
        }
        return null;
    },
    /** Убрать записи стека, чья цель или источник закрыты/удалены. */
    _pruneNavBack(deadUrls) {
        if (!Array.isArray(this.navBack) || !this.navBack.length || !deadUrls?.size)
            return;
        this.navBack = this.navBack.filter(e => e && !deadUrls.has(e.target) && !deadUrls.has(e.source?.url));
    },
    /** Вернуть представлению источника запомненный вид, если живой iframe потерял его (перезагрузка и т.п.). */
    _restoreNavBackView(bm, view) {
        if (!bm?.url || !view)
            return;
        try {
            const frame = (this.$$?.('iframe') || []).find(f => f.src === bm.url);
            const wf = frame?.contentDocument?.querySelector?.('pages-form')?.$?.('work-form')
                || frame?.contentDocument?.querySelector?.('work-form');
            if (wf && wf._rootItem && wf.view?.id !== view && typeof wf.applyNav === 'function')
                Promise.resolve(wf.applyNav({ view })).catch(() => { /* ignore */ });
        }
        catch { /* ignore */ }
    },
    _saveBookmarksState() {
        if (typeof localStorage === 'undefined')
            return;
        try {
            const data = {
                activeUrl: this._isTaskTabUrl(this.focusedPage) ? '' : (this.focusedPage || ''),
                items: (this.bookmarks || []).filter(b => b && !this._isTaskTabUrl(b.url)).map(b => {
                    const meta = this._bookmarkGroupMeta(b);
                    return {
                        url: b.url,
                        hash: b.hash,
                        short: b.short,
                        stateKey: b.stateKey || '',
                        label: b.label,
                        title: b.title,
                        icon: b.icon,
                        group: meta.key,
                        groupLabel: meta.label,
                        groupColor: meta.color,
                        groupIcon: meta.icon,
                        groupOrder: meta.order,
                        stackKey: b.stackKey || '',
                        stackLabel: b.stackLabel || '',
                        stackIcon: b.stackIcon || '',
                        parentPath: b.parentPath || '',
                        statusText: b.statusText || '',
                        pinned: Boolean(b.pinned),
                    };
                }),
                navBack: (Array.isArray(this.navBack) ? this.navBack : []).filter(e => e?.target && e?.source?.url),
            };
            localStorage.setItem(this._bookmarksStorageKey(), JSON.stringify(data));
        }
        catch { /* ignore */ }
    },
    _restoreBookmarksState() {
        if (typeof localStorage === 'undefined')
            return null;
        try {
            const raw = localStorage.getItem(this._bookmarksStorageKey());
            if (!raw)
                return null;
            const parsed = JSON.parse(raw);
            if (!Array.isArray(parsed?.items) || !parsed.items.length)
                return null;
            const validItems = parsed.items.filter(b => b && typeof b.url === 'string' && b.url.startsWith(window.location.origin) && !this._isTaskTabUrl(b.url));
            if (!validItems.length)
                return null;
            for (const b of validItems) {
                if (!b.short)
                    b.short = this._extractShortFromUrl(b.url);
                if (!b.hash)
                    b.hash = this._extractHashFromUrl(b.url);
                if (!b.label)
                    b.label = this._defaultLabelForShort(b.short);
                if (!b.icon)
                    b.icon = this._defaultIconForItem(null, b.short);
                if (!b.title)
                    b.title = `${b.label} (${b.short})`;
                if (b.group) {
                    // Backfill метаданных группы независимо от наличия groupLabel: иначе у закладки,
                    // сохранённой без groupIcon, теряется иконка группы («Файлы» и др.). Источник иконки —
                    // метаданные workspaceGroup узла (из клиентского кэша), а не только поля самой закладки.
                    const cached = (typeof CORE !== 'undefined' && CORE?.$item?.ITEMS) ? CORE.$item.ITEMS[b.short] : null;
                    const itemMeta = cached ? this._workspaceGroupMetaOfItem(cached) : null;
                    const meta = this._bookmarkGroupMeta(b);
                    if (!b.groupLabel)
                        b.groupLabel = itemMeta?.label || meta.label;
                    // Цвет группы — всегда из единого HSV-генератора (старые сохранённые hex не держим).
                    b.groupColor = itemMeta?.color || meta.color;
                    if (!b.groupIcon)
                        b.groupIcon = itemMeta?.icon || meta.icon;
                    if (b.groupOrder === undefined || b.groupOrder === null || b.groupOrder === '')
                        b.groupOrder = itemMeta?.order ?? meta.order;
                }
                if (!b.stackKey)
                    this._applyStackMeta(b, this._bookmarkStackMeta(b));
                if (!b.parentPath)
                    b.parentPath = this._parentPathOfShort(b.short);
                b.pinned = Boolean(b.pinned);
            }
            this.bookmarks = validItems;
            // Back-стек восстанавливается только для живых вкладок (цель и источник существуют)
            const aliveUrls = new Set(validItems.map(b => b.url));
            this.navBack = (Array.isArray(parsed.navBack) ? parsed.navBack : [])
                .filter(e => e?.target && e?.source?.url && aliveUrls.has(e.target) && aliveUrls.has(e.source.url))
                .slice(-50);
            const activeUrl = parsed.activeUrl && !this._isTaskTabUrl(parsed.activeUrl)
                ? parsed.activeUrl
                : (validItems.at(-1)?.url || '');
            setTimeout(() => {
                this._verifyBookmarksAlive();
            }, 600);
            return {
                activeUrl,
                items: validItems,
            };
        }
        catch {
            return null;
        }
    },
    async _verifyBookmarksAlive() {
        if (!WORK?.uid && !WORK?.DEV_MODE)
            return;
        const list = Array.isArray(this.bookmarks) ? [...this.bookmarks] : [];
        if (!list.length)
            return;
        const deadUrls = new Set();
        await Promise.all(list.map(async (entry) => {
            const short = entry?.short;
            if (!short || short === '/')
                return;
            try {
                const url = location.origin + (short.startsWith('/') ? short : '/' + short);
                const info = await WORK.fetch(url, 'info', {});
                if (info && typeof WORK.__bind === 'function')
                    WORK.__bind(info, short);
                await this._hydrateBookmarkMeta(entry, { cachedOnly: true });
            }
            catch (err) {
                const msg = String(err?.message || err || '');
                const code = String(err?.code || '').toUpperCase();
                const isAccessOrSession = code === 'ACCESS_DENIED' || code === 'SESSION_RESET'
                    || /доступ запрещ|нет доступа|access denied|forbidden/i.test(msg);
                const isExplicitNotFound = !isAccessOrSession && (
                    code === 'NOT_FOUND'
                    || err?.status === 404
                    || /item[s]?\s+"[^"]*"\s+not found|\benoent\b|не найден|удален|удалён|\b404\b/i.test(msg)
                );
                if (isExplicitNotFound && entry?.url)
                    deadUrls.add(entry.url);
            }
        }));
        if (!deadUrls.size)
            return;
        for (const u of deadUrls)
            this.pages.remove(u);
        const beforeOrder = this._orderedBookmarks ? this._orderedBookmarks() : (this.bookmarks || []);
        const activeUrl = this.focusedPage || '';
        const activeIdx = beforeOrder.findIndex(b => b?.url === activeUrl);
        const nextList = (this.bookmarks || []).filter(b => b && !deadUrls.has(b.url));
        this.bookmarks = nextList;
        this._pruneNavBack?.(deadUrls);
        this._saveBookmarksState();
        if (deadUrls.has(this.focusedPage)) {
            const afterOrder = this._orderedBookmarks ? this._orderedBookmarks() : nextList;
            const next = (activeIdx >= 0 ? beforeOrder.slice(activeIdx + 1).find(b => b && !deadUrls.has(b.url)) : null)
                || (activeIdx >= 0 ? beforeOrder.slice(0, activeIdx).reverse().find(b => b && !deadUrls.has(b.url)) : null)
                || afterOrder[0]
                || null;
            if (next)
                this.activateBookmark(next);
            else {
                this.focusedPage = '';
                this.render?.();
            }
        }
    },
    async _hydrateBookmarkMeta(entry, { cachedOnly = false } = {}) {
        if (!entry?.short)
            return;
        try {
            const cached = CORE?.$item?.ITEMS?.[entry.short];
            if (!cached && cachedOnly)
                return;
            const item = cached || await WORK.get_item(entry.short);
            if (!item)
                return;
            const code = entry.short.split('/').filter(Boolean).pop() || '';
            // Читаемый label узла из серверного info (DATA.label) приоритетнее сырого id:
            // что является лейблом, решает сам узел (напр. title задачи) — клиент расширений не знает.
            // «дата · пользователь» — только фолбэк для дат-файлов без серверного читаемого label.
            const srvLabel = String(item.DATA?.label || '').trim();
            const hasReadable = Boolean(srvLabel && srvLabel !== item.id && srvLabel !== code);
            const dated = (!hasReadable && (item instanceof CORE.$file || CORE?.$file?.parseDatedFileName?.(code)))
                ? CORE?.$file?.formatDatedFileLabel?.(item?.id || code, item?.DATA?.label)
                : '';
            const rawLabel = (hasReadable ? srvLabel : dated) || item.DATA?.label || item.label || item.id || entry.label;
            const isAcc = item.type === '$account' || /^\d+(?:\.\d+)?$/.test(code);
            let label = String(rawLabel || entry.label);
            if (code === 'REGISTER' && (label === 'REGISTER' || label === 'План счетов и журнал'))
                label = 'Бухгалтерский журнал';
            else if (isAcc && code && !label.startsWith(code + ' ') && label !== code)
                label = `${code} ${label}`;
            const icon = this._defaultIconForItem(item, entry.short);
            const meta = this._workspaceGroupMetaOfItem(item);
            const stack = this._workspaceStackOfItem(item);
            const parentPath = this._parentPathOfShort(entry.short);
            const groupChanged = Boolean(meta && (
                entry.group !== meta.key
                || entry.groupLabel !== meta.label
                || entry.groupColor !== meta.color
                || String(entry.groupIcon || '') !== String(meta.icon || '')
                || Number(entry.groupOrder) !== Number(meta.order)
            ));
            const stackChanged = Boolean(stack && this._applyStackMeta(entry, stack));
            if (entry.label !== label || entry.icon !== icon || groupChanged || stackChanged || entry.parentPath !== parentPath) {
                entry.label = label;
                entry.title = `${label} (${entry.short})`;
                entry.icon = icon;
                entry.parentPath = parentPath;
                if (groupChanged)
                    this._applyGroupMeta(entry, meta);
                if (stackChanged)
                    this._applyStackMeta(entry, stack);
                this.bookmarks = [...(this.bookmarks || [])];
                this._saveBookmarksState();
            }
        }
        catch { /* ignore */ }
    },
    _upsertBookmarkForUrl(pageUrl, $item = null) {
        if (!pageUrl || this._isTaskTabUrl(pageUrl))
            return null;
        const short = $item?.short || $item?.path || this._extractShortFromUrl(pageUrl);
        const hash = this._extractHashFromUrl(pageUrl);
        const list = Array.isArray(this.bookmarks) ? [...this.bookmarks] : [];
        const itemStateKey = ($item && ('_stateKey' in Object($item)) && $item._stateKey) ? String($item._stateKey) : '';
        let bm = list.find(b => b.url === pageUrl);
        if (!bm) {
            const lastSeg = String(short || '').split('/').filter(Boolean).pop() || '';
            // Читаемый label узла из серверного info приоритетнее сырого id; «дата · пользователь» —
            // фолбэк для дат-файлов без читаемого label (клиент расширений не знает).
            const srvLabel = String($item?.DATA?.label || '').trim();
            const hasReadable = Boolean(srvLabel && srvLabel !== $item?.id && srvLabel !== lastSeg);
            const dated = !hasReadable ? CORE?.$file?.formatDatedFileLabel?.($item?.id || lastSeg, $item?.DATA?.label) : '';
            const label = (hasReadable ? srvLabel : dated) || $item?.DATA?.label || $item?.label || this._defaultLabelForShort(short);
            const meta = this._groupForItem($item);
            const icon = this._defaultIconForItem($item, short);
            const stack = this._workspaceStackOfItem($item);
            bm = {
                url: pageUrl,
                hash,
                short,
                stateKey: itemStateKey,
                label,
                title: `${label} (${short})`,
                icon,
                stackKey: stack?.key || '',
                stackLabel: stack?.label || '',
                stackIcon: stack?.icon || '',
                parentPath: this._parentPathOfShort(short),
                group: meta.key,
                groupLabel: meta.label,
                groupColor: meta.color,
                groupIcon: meta.icon,
                groupOrder: meta.order,
                pinned: false,
            };
            list.push(bm);
            this.bookmarks = list;
            setTimeout(() => this._hydrateBookmarkMeta(bm, { cachedOnly: Boolean($item) }), 800);
        }
        else if ($item) {
            const label = $item?.DATA?.label || $item?.label || bm.label;
            const icon = this._defaultIconForItem($item, short);
            const meta = this._workspaceGroupMetaOfItem($item);
            const stack = this._workspaceStackOfItem($item);
            const groupChanged = Boolean(meta && (
                bm.group !== meta.key
                || bm.groupLabel !== meta.label
                || bm.groupColor !== meta.color
                || String(bm.groupIcon || '') !== String(meta.icon || '')
                || Number(bm.groupOrder) !== Number(meta.order)
            ));
            const stackChanged = Boolean(stack && this._applyStackMeta(bm, stack));
            if (itemStateKey)
                bm.stateKey = itemStateKey;
            bm.parentPath = this._parentPathOfShort(short);
            if (bm.label !== label || bm.icon !== icon || groupChanged || stackChanged) {
                bm.label = label;
                bm.icon = icon;
                if (groupChanged)
                    this._applyGroupMeta(bm, meta);
                if (stackChanged)
                    this._applyStackMeta(bm, stack);
                this.bookmarks = [...list];
            }
        }
        this._saveBookmarksState();
        return bm;
    },
    /**
     * Явно раскрыть и подсветить узел в главном дереве проводника.
     * Вызывается только по действию пользователя (клик по node-explorer формы и т.п.):
     * открывает левую панель, переключает её на нужную секцию дерева и раскрывает ветку.
     * При открытии форм и переключении вкладок дерево само не синхронизируется.
     */
    async revealInTree(targetPath) {
        if (!targetPath)
            return;
        let clean = String(targetPath).replace(/\/~\/handlers\/.*$/, '').replace(/\/+$/, '') || '/';
        if (clean.includes('#place:') && clean.includes('->')) {
            const placePrefix = clean.slice(0, clean.indexOf('->') + 2);
            const linkTarget = clean.slice(clean.lastIndexOf('->') + 2);
            const rootTarget = this._resolveDataRootPath(linkTarget);
            if (rootTarget)
                clean = placePrefix + rootTarget;
        }
        else if (!clean.includes('#place:')) {
            const rootTarget = this._resolveDataRootPath(clean);
            if (rootTarget)
                clean = rootTarget;
        }
        this.visibleMode = 'main';
        const normRoot = (t) => String(t?.$item?.short || t?.$item?.path || '/').replace(/\/+$/, '') || '/';
        const trees = this.$$('item-tree') || [];
        let matchedTree = null;
        let bestScore = -1;
        for (const t of trees) {
            if (!t || typeof t.revealPath !== 'function')
                continue;
            const root = normRoot(t);
            let score = -1;
            if (root === clean)
                score = 100000 + root.length;
            else if (root === '/')
                score = clean.startsWith('/') ? 0 : -1;
            else if (clean.startsWith(root + '/'))
                score = root.length;
            if (score > bestScore) {
                bestScore = score;
                matchedTree = t;
            }
        }
        if (!matchedTree)
            matchedTree = trees.find(t => normRoot(t) === '/') || trees[0] || null;
        const drawer = this.left_drawer;
        if (drawer) {
            drawer.closed = false;
            if (matchedTree && typeof drawer.selectControl === 'function') {
                const picked = drawer.selectControl(ctrl => ctrl === matchedTree);
                if (picked)
                    await Promise.resolve();
            }
        }
        if (matchedTree?.hidden)
            matchedTree.hidden = false;
        if (matchedTree && typeof matchedTree.revealPath === 'function') {
            await matchedTree.revealPath(clean);
        }
    },
    _findBookmark(bmOrUrl) {
        const url = typeof bmOrUrl === 'string' ? bmOrUrl : bmOrUrl?.url;
        if (!url)
            return null;
        return (this.bookmarks || []).find(b => b?.url === url) || null;
    },
    onTabMouseDown(bm, e) {
        if (e?.button === 1)
            e.preventDefault?.();
    },
    onTabAuxClick(bm, e) {
        if (e?.button === 1) {
            e.preventDefault?.();
            e.stopPropagation?.();
            this.closeBookmark(bm, e);
        }
    },
    onBookmarkSelect(e) {
        const idx = e?.detail?.index;
        const item = e?.detail?.item;
        if (item?.taskError) {
            this._retryTaskFeed();
            return;
        }
        if (item?.taskPoint) {
            this.activateTaskTab(item);
            return;
        }
        const bm = item?.url ? this._findBookmark(item) : (Number.isInteger(idx) ? this.bookmarks?.[idx] : null);
        if (bm)
            this.activateBookmark(bm);
    },
    onBookmarkClose(e) {
        e?.preventDefault?.();
        const idx = e?.detail?.index;
        const item = e?.detail?.item;
        const bm = item?.url ? this._findBookmark(item) : (Number.isInteger(idx) ? this.bookmarks?.[idx] : null);
        if (bm)
            this.closeBookmark(bm, e);
    },
    _popoverItemOf(b, activeUrl = '') {
        if (!b)
            return null;
        const meta = this._bookmarkGroupMeta(b);
        const active = Boolean(activeUrl && b.url === activeUrl);
        const dirty = Boolean(b.dirty);
        const label = b.label || b.title || b.short || b.url || 'Вкладка';
        const parentPath = b.parentPath || this._parentPathOfShort(b.short);
        const parts = [];
        if (dirty) parts.push('есть несохранённые изменения');
        if (b.pinned) parts.push('закреплена');
        if (active) parts.push('активна');
        const statusText = b.statusText || (parts.length ? parts.join(' · ') : (b.status || 'открыта'));
        return {
            url: b.url,
            short: b.short,
            hash: b.hash,
            icon: b.icon || this._defaultIconForItem(null, b.short),
            fullName: label,
            label,
            title: b.title || label,
            parentPath,
            statusText,
            pinned: Boolean(b.pinned),
            dirty,
            active,
            closeDisabled: Boolean(b.pinned),
            pinTitle: b.pinned ? 'Открепить вкладку' : 'Закрепить вкладку',
            color: meta.color || b.groupColor || '',
        };
    },
    _taskStatusLabel(status) {
        if (status === 'running') return 'Выполняется';
        if (status === 'waiting') return 'Ждёт ответа';
        if (status === 'needs_review') return 'Нужна проверка';
        return 'Активна';
    },
    async _openTaskPath(path) {
        const clean = String(path || '').trim();
        if (!clean || typeof globalThis.WORK?.get_item !== 'function')
            return null;
        try {
            const raw = await globalThis.WORK.get_item(clean);
            const item = Array.isArray(raw) ? (raw.at(-1) || null) : raw;
            if (!item) {
                globalThis.ODA?.showMessage?.('Задача не найдена: ' + clean);
                return null;
            }
            return await openInExplorerTab(item);
        }
        catch { return null; }
    },
    _buildTabsPopover(view, payload = {}) {
        const activeUrl = (this.visibleMode === 'main' && this.focusedPage) ? this.focusedPage : '';
        if (view === 'pinned-tasks') {
            const rows = this._pinnedTaskItems().map(t => ({
                taskPath: t.path,
                icon: t.pointIcon || 'carbon:task',
                fullName: t.title,
                label: t.title,
                title: t.title,
                parentPath: t.pointLabel,
                statusText: this._taskStatusLabel(t.status),
                pinned: true,
                active: false,
                dirty: false,
                hideActions: true,
            }));
            return { rows, label: `${TASKS_GROUP.label} (${rows.length})`, icon: TASKS_GROUP.icon, keepOpen: rows.length > 0 };
        }
        if (view === 'all') {
            const ordered = this._orderedBookmarks();
            const pinned = ordered.filter(b => b?.pinned);
            const rest = ordered.filter(b => b && !b.pinned);
            const rows = [];
            for (const b of pinned) {
                const it = this._popoverItemOf(b, activeUrl);
                if (it) rows.push(it);
            }
            if (rows.length)
                rows[0].heading = 'Закреплённые';
            for (const g of this._tabGroupsOf(rest)) {
                let first = true;
                for (const b of g.items) {
                    const it = this._popoverItemOf(b, activeUrl);
                    if (!it)
                        continue;
                    if (first) {
                        it.heading = g.label;
                        first = false;
                    }
                    rows.push(it);
                }
            }
            return { rows, label: `Все открытые вкладки (${rows.length})`, icon: '', keepOpen: rows.length > 0 };
        }
        const groupKey = String(payload.groupKey || '');
        const stackKey = String(payload.stackKey || '');
        const bms = (this.bookmarks || []).filter(b => b && !b.pinned
            && this._bookmarkGroupMeta(b).key === groupKey
            && this._bookmarkStackMeta(b).key === stackKey);
        const stack = bms.length ? this._bookmarkStackMeta(bms[0]) : { label: payload.label || 'Вкладки', icon: payload.icon || '' };
        const rows = bms.map(b => this._popoverItemOf(b, activeUrl)).filter(Boolean);
        const label = stack.label || payload.label || 'Вкладки';
        return {
            rows,
            label: `${label} (${rows.length})`,
            icon: stack.icon || payload.icon || '',
            keepOpen: rows.length > 1,
        };
    },
    async _openTabsPopover(view, payload = {}, anchor = null) {
        if (typeof ODA === 'undefined')
            return;
        const initial = this._buildTabsPopover(view, payload);
        if (!initial.rows.length)
            return;
        const comp = ODA.createComponent('work-tabs-popover', { items: initial.rows });
        comp.pickAction = (it) => {
            if (it?.taskPath)
                return this._openTaskPath(it.taskPath);
            const bm = this._findBookmark(it?.url);
            if (bm)
                this.activateBookmark(bm);
        };
        comp.pinAction = (it) => {
            if (it?.taskPath)
                return false;
            const bm = this._findBookmark(it?.url);
            if (bm)
                return this.togglePinned(bm);
        };
        comp.closeAction = (it) => {
            if (it?.taskPath || it?.pinned || it?.closeDisabled)
                return false;
            const bm = this._findBookmark(it?.url);
            if (!bm)
                return false;
            return this.closeBookmark(bm);
        };
        comp.closeAllAction = () => {
            const targets = (comp.items || [])
                .filter(it => it && !it.pinned && !it.taskPath)
                .map(it => this._findBookmark(it.url))
                .filter(Boolean);
            return this._closeBookmarksSubset(targets);
        };
        comp.refreshAction = () => {
            const next = this._buildTabsPopover(view, payload);
            comp.items = next.rows;
            const pop = comp.parentElement;
            if (pop && next.label)
                pop.TITLE = { ...(next.icon ? { icon: next.icon } : {}), label: next.label };
            return next.keepOpen !== false;
        };
        try {
            if (typeof WORK?.showDropdown === 'function')
                await WORK.showDropdown(comp, {
                    placement: 'top',
                    allowClose: true,
                    TITLE: { label: initial.label, ...(initial.icon ? { icon: initial.icon } : {}) },
                }, anchor || this.$('#bookmarksBar'));
        }
        catch { /* отмена/закрытие поповера */ }
    },
    _openStackPopover(stack, anchor = null) {
        if (!stack || stack.kind !== 'stack')
            return;
        if (stack.pinnedTasksStack)
            return this._openTabsPopover('pinned-tasks', {}, anchor || this.$('#bookmarksBar'));
        const groupKey = String(stack.group || this._bookmarkGroupMeta(stack).key || '');
        const stackKey = String(stack.stackKey || this._bookmarkStackMeta(stack).key || '');
        return this._openTabsPopover('stack', { groupKey, stackKey, label: stack.stackLabel, icon: stack.stackIcon }, anchor || this.$('#bookmarksBar'));
    },
    onStackTap(e) {
        e?.preventDefault?.();
        e?.stopPropagation?.();
        const detail = e?.detail || {};
        const stack = detail.item;
        if (!stack || stack.kind !== 'stack')
            return;
        this._openStackPopover(stack, detail.anchor || this.$('#bookmarksBar'));
    },
    onMoreTabs(e) {
        e?.preventDefault?.();
        e?.stopPropagation?.();
        const detail = e?.detail || {};
        this._openTabsPopover('all', {}, detail.anchor || this.$('#bookmarksBar'));
    },
    onStackContextMenu(e) {
        e?.preventDefault?.();
        e?.stopPropagation?.();
        const detail = e?.detail || {};
        if (!detail.item)
            return;
        this.openStackContextMenu(detail.item, detail.event || e, detail.anchor);
    },
    _stackScopeOf(stack) {
        const meta = this._bookmarkGroupMeta(stack || {});
        const view = this._bookmarkStackMeta(stack || {});
        return {
            groupKey: String(stack?.group || meta.key || ''),
            stackKey: String(stack?.stackKey || view.key || ''),
        };
    },
    _stackBookmarksOf(stack) {
        const { groupKey, stackKey } = this._stackScopeOf(stack);
        return (this.bookmarks || []).filter(b => b && !b.pinned
            && (!groupKey || this._bookmarkGroupMeta(b).key === groupKey)
            && this._bookmarkStackMeta(b).key === stackKey);
    },
    async closeStack(stack, e) {
        e?.preventDefault?.();
        e?.stopPropagation?.();
        const targets = this._stackBookmarksOf(stack);
        if (!targets.length)
            return false;
        const label = this._bookmarkStackMeta(stack).label || stack?.stackLabel || '';
        if (!(await this._confirmCloseMany(label, targets.length)))
            return false;
        return this._closeBookmarksSubset(targets);
    },
    /** Подтверждение закрытия сразу нескольких вкладок (группы/стека) — при N > 1. */
    async _confirmCloseMany(label, count) {
        const n = Number(count) || 0;
        if (n <= 1)
            return true;
        const name = String(label || '').trim();
        const msg = `Закрыть ${n} вкладок${name ? ` группы «${name}»` : ''}?`;
        try {
            if (globalThis.ODA?.createElement && typeof WORK?.showDialog === 'function') {
                const el = ODA.createElement('p', {
                    textContent: msg,
                    style: 'margin: var(--space-l); max-width: min(440px, 90vw); white-space: pre-wrap; line-height: 1.45;',
                });
                const res = await WORK.showDialog(el, {
                    TITLE: { label: 'Закрытие вкладок', icon: 'icons:close' },
                    allowClose: true,
                    OK: { label: 'Закрыть', icon: 'icons:close', result: 'close' },
                    CANCEL: { label: 'Отмена', icon: 'icons:close' },
                });
                return res === 'close';
            }
            if (typeof window !== 'undefined' && typeof window.confirm === 'function')
                return window.confirm(msg);
        }
        catch (err) {
            const CancelError = globalThis.WORK?.CancelError;
            if (CancelError && err instanceof CancelError)
                return false;
        }
        return false;
    },
    async openStackContextMenu(stack, e, anchor = null) {
        e?.preventDefault?.();
        e?.stopPropagation?.();
        if (!stack || typeof WORK?.showMenu !== 'function')
            return;
        const { groupKey } = this._stackScopeOf(stack);
        const stackTargets = this._stackBookmarksOf(stack);
        const groupTargets = (this.bookmarks || []).filter(b => b && !b.pinned && this._bookmarkGroupMeta(b).key === groupKey);
        const allTargets = (this.bookmarks || []).filter(b => b && !b.pinned);
        const tools = [
            { label: 'Открыть список', icon: 'icons:expand-more', execute: () => this._openStackPopover(stack, anchor) },
            { label: 'Закрыть стек', icon: 'icons:delete-sweep', disabled: !stackTargets.length, execute: () => this.closeStack(stack) },
            { label: 'Закрыть группу', icon: 'icons:clear-all', disabled: !groupTargets.length, execute: () => this.closeGroup(groupKey) },
            { group: 'Все вкладки', label: 'Закрыть все незакреплённые', icon: 'icons:delete-sweep', disabled: !allTargets.length, execute: () => this.closeAllBookmarks() },
        ];
        try {
            await WORK.showMenu({ mode: 'tools', customTools: tools }, e);
        }
        catch { /* отмена меню */ }
    },
    onBookmarkCloseOthers(e) {
        e?.preventDefault?.();
        const keepUrl = e?.detail?.item?.url || this.bookmarks?.[e?.detail?.index]?.url;
        if (!keepUrl)
            return;
        this.closeOtherBookmarks({ url: keepUrl }, e);
    },
    onBookmarkCloseRight(e) {
        e?.preventDefault?.();
        const idx = e?.detail?.index;
        const target = e?.detail?.item?.url ? e.detail.item : (Number.isInteger(idx) ? this.bookmarks?.[idx] : null);
        if (!target)
            return;
        this.closeRightBookmarks(target, e);
    },
    onTabContextMenu(e) {
        e?.preventDefault?.();
        e?.stopPropagation?.();
        const detail = e?.detail || {};
        if (!detail.item)
            return;
        this.openTabContextMenu(detail.item, detail.event || e);
    },
    onGroupContextMenu(e) {
        e?.preventDefault?.();
        e?.stopPropagation?.();
        const detail = e?.detail || {};
        this.openGroupContextMenu(detail.group, detail.event || e);
    },
    onGroupClose(e) {
        e?.preventDefault?.();
        e?.stopPropagation?.();
        const detail = e?.detail || {};
        if (!detail.group)
            return;
        this.closeGroup(detail.group, e);
    },
    async openGroupContextMenu(groupKey, e) {
        e?.preventDefault?.();
        e?.stopPropagation?.();
        const key = String(groupKey || '');
        if (!key || typeof WORK?.showMenu !== 'function')
            return;
        const closable = (this.bookmarks || []).filter(b => b && !b.pinned && this._bookmarkGroupMeta(b).key === key);
        const tools = [{
            label: 'Закрыть группу',
            icon: 'icons:delete-sweep',
            disabled: !closable.length,
            execute: () => this.closeGroup(key),
        }];
        try {
            await WORK.showMenu({ mode: 'tools', customTools: tools }, e);
        }
        catch { /* отмена меню */ }
    },
    async togglePinned(bm, e) {
        e?.stopPropagation?.();
        e?.preventDefault?.();
        const target = this._findBookmark(bm);
        if (!target)
            return;
        const list = [...(this.bookmarks || [])];
        const idx = list.findIndex(b => b?.url === target.url);
        if (idx < 0)
            return;
        list[idx] = { ...list[idx], pinned: !list[idx].pinned };
        this.bookmarks = list;
        this._saveBookmarksState();
    },
    async closeGroup(groupKey, e) {
        e?.stopPropagation?.();
        e?.preventDefault?.();
        const key = String(groupKey || '');
        const targets = (this.bookmarks || []).filter(b => b && this._bookmarkGroupMeta(b).key === key && !b.pinned);
        if (!targets.length)
            return false;
        const label = this._bookmarkGroupMeta(targets[0]).label || key;
        if (!(await this._confirmCloseMany(label, targets.length)))
            return false;
        return this._closeBookmarksSubset(targets);
    },
    async closeOtherBookmarks(bm, e) {
        e?.preventDefault?.();
        const target = this._findBookmark(bm);
        if (!target)
            return false;
        const targets = this._orderedBookmarks().filter(b => b && b.url !== target.url && !b.pinned);
        return this._closeBookmarksSubset(targets);
    },
    async closeRightBookmarks(bm, e) {
        e?.preventDefault?.();
        const target = this._findBookmark(bm);
        if (!target)
            return false;
        const ordered = this._orderedBookmarks();
        const idx = ordered.findIndex(b => b?.url === target.url);
        if (idx < 0)
            return false;
        const targets = ordered.slice(idx + 1).filter(b => b && !b.pinned);
        return this._closeBookmarksSubset(targets);
    },
    async openTabContextMenu(bm, e) {
        e?.preventDefault?.();
        e?.stopPropagation?.();
        const target = this._findBookmark(bm);
        if (!target || typeof WORK?.showMenu !== 'function')
            return;
        const tools = [
            {
                label: target.pinned ? 'Открепить вкладку' : 'Закрепить вкладку',
                icon: target.pinned ? 'carbon:pin-filled' : 'carbon:pin',
                execute: () => this.togglePinned(target),
            },
            {
                label: 'Закрыть',
                icon: 'icons:close',
                disabled: Boolean(target.pinned),
                execute: () => this.closeBookmark(target),
            },
        ];
        const ordered = this._orderedBookmarks();
        const idx = ordered.findIndex(b => b?.url === target.url);
        const meta = this._bookmarkGroupMeta(target);
        const groupClosable = (this.bookmarks || []).some(b => b && !b.pinned && this._bookmarkGroupMeta(b).key === meta.key);
        const hasOthers = ordered.some(b => b && b.url !== target.url && !b.pinned);
        const hasRight = idx >= 0 && ordered.slice(idx + 1).some(b => b && !b.pinned);
        if (groupClosable) {
            tools.push({
                label: 'Закрыть группу',
                icon: 'icons:delete-sweep',
                execute: () => this.closeGroup(meta.key),
            });
        }
        if (hasOthers) {
            tools.push({
                label: 'Закрыть другие',
                icon: 'icons:clear-all',
                execute: () => this.closeOtherBookmarks(target),
            });
        }
        if (hasRight) {
            tools.push({
                label: 'Закрыть справа',
                icon: 'icons:arrow-forward',
                execute: () => this.closeRightBookmarks(target),
            });
        }
        if ((this.bookmarks || []).some(b => b && !b.pinned)) {
            tools.push({
                group: 'Все вкладки',
                label: 'Закрыть все незакреплённые',
                icon: 'icons:delete-sweep',
                execute: () => this.closeAllBookmarks(),
            });
        }
        try {
            await WORK.showMenu({ mode: 'tools', customTools: tools }, e);
        }
        catch { /* отмена меню */ }
    },
    _formForUrl(url) {
        try {
            const frames = this.$$?.('iframe') || [];
            const key = this._normPageUrlKey(url);
            const frame = frames.find(f => f.src === url || this._normPageUrlKey(f.src) === key);
            const doc = frame?.contentDocument || frame?.contentWindow?.document;
            const pf = doc?.querySelector?.('pages-form');
            return pf?.$?.('work-form') || doc?.querySelector?.('work-form') || null;
        }
        catch {
            return null;
        }
    },
    async _confirmCloseDirtyTab(bm) {
        const label = bm?.label || bm?.short || '';
        const msg = `Вкладка «${label}» содержит несохранённые изменения.`;
        let action = 'discard';
        try {
            if (globalThis.ODA?.createElement && typeof WORK?.showDialog === 'function') {
                const el = ODA.createElement('p', {
                    textContent: msg,
                    style: 'margin: var(--space-l); max-width: min(440px, 90vw); white-space: pre-wrap; line-height: 1.45;',
                });
                const res = await WORK.showDialog(el, {
                    TITLE: { label: 'Несохранённые изменения', icon: 'icons:warning' },
                    allowClose: true,
                    OK: null,
                    BUTTONS: [
                        { label: 'Сохранить', icon: 'icons:save', success: true },
                        { label: 'Закрыть без сохранения', icon: 'icons:delete', error: true },
                    ],
                });
                if (res === 1)
                    action = 'save';
                else if (res === 2)
                    action = 'discard';
                else
                    return false;
            }
            else if (typeof window !== 'undefined' && typeof window.confirm === 'function') {
                if (!window.confirm(msg + ' Закрыть без сохранения?'))
                    return false;
            }
            else {
                return false;
            }
        }
        catch {
            return false;
        }
        if (action === 'save') {
            const wf = this._formForUrl(bm.url);
            if (wf && typeof wf.save === 'function') {
                try {
                    await wf.save();
                }
                catch (err) {
                    try { WORK?.showToast?.(String(err?.message || err), 'error'); } catch { /* ignore */ }
                    return false;
                }
                if (wf.saveError) {
                    try { WORK?.showToast?.(String(wf.saveError?.message || wf.saveError), 'error'); } catch { /* ignore */ }
                    return false;
                }
                if (wf.isViewChanged === true)
                    return false;
            }
        }
        return true;
    },
    async _closeBookmarksSubset(targets) {
        const unique = [];
        for (const raw of targets || []) {
            const b = this._findBookmark(raw);
            if (!b || b.pinned || unique.some(x => x.url === b.url))
                continue;
            unique.push(b);
        }
        if (!unique.length)
            return false;
        for (const b of unique) {
            if (!b.dirty)
                continue;
            const canClose = await this._confirmCloseDirtyTab(b);
            if (!canClose)
                return false;
        }
        const urls = new Set(unique.map(b => b.url));
        const before = this._orderedBookmarks();
        const activeUrl = this.focusedPage || '';
        const activeIdx = before.findIndex(b => b?.url === activeUrl);
        const wasActive = urls.has(activeUrl);
        for (const url of urls)
            this.pages.remove(url);
        this.bookmarks = (this.bookmarks || []).filter(b => b && !urls.has(b.url));
        if (wasActive) {
            // Back-стек drilldown: сначала возвращаемся к источнику открытия (если он жив),
            // и только иначе — к соседней вкладке (прежнее поведение).
            const backSource = this._popNavBack(activeUrl);
            this._pruneNavBack(urls);
            const after = this._orderedBookmarks();
            const backBm = backSource ? after.find(b => b?.url === backSource.url) : null;
            const backTask = !backBm && backSource && this._isTaskTabUrl(backSource.url)
                ? this._taskTabItems(backSource.url).find(it => it.url === backSource.url)
                : null;
            if (backTask) {
                this.activateTaskTab(backTask);
                this._saveBookmarksState();
                return true;
            }
            const next = backBm
                || (activeIdx >= 0 ? before.slice(activeIdx + 1).find(b => b && !urls.has(b.url)) : null)
                || (activeIdx >= 0 ? before.slice(0, activeIdx).reverse().find(b => b && !urls.has(b.url)) : null)
                || after[0]
                || null;
            if (next) {
                this.activateBookmark(next);
                if (backBm && backSource.view)
                    this._restoreNavBackView(backBm, backSource.view);
            }
            else {
                this.focusedPage = '';
                this._saveBookmarksState();
                history.replaceState(null, '', window.location.pathname);
            }
        }
        else {
            this._pruneNavBack(urls);
            this._saveBookmarksState();
        }
        return true;
    },
    _normPageUrlKey(url) {
        try {
            return decodeURI(String(url || '').split('#')[0]).replace(/\/+$/, '');
        }
        catch {
            return String(url || '').split('#')[0].replace(/\/+$/, '');
        }
    },
    _reloadErrorIframes(onlyUrl = '') {
        const errSet = this._errorPages;
        if (!errSet || !errSet.size)
            return;
        const onlyKey = onlyUrl ? this._normPageUrlKey(onlyUrl) : '';
        for (const f of this.$$?.('iframe') || []) {
            const fKey = this._normPageUrlKey(f.src || f.getAttribute?.('src'));
            if (!fKey || !errSet.has(fKey))
                continue;
            if (onlyKey && fKey !== onlyKey)
                continue;
            errSet.delete(fKey);
            try { f.contentWindow?.location?.reload?.(); }
            catch { f.src = f.src; }
        }
    },
    activateBookmark(bm) {
        if (!bm?.url)
            return;
        this.visibleMode = 'main';
        const hash = bm.hash || this._extractHashFromUrl(bm.url);
        if (hash && decodeURI(window.location.hash) !== decodeURI(hash)) {
            history.replaceState(null, '', window.location.pathname + hash);
        }
        this.load_page(bm.url);
        this.async(() => this._reloadErrorIframes(bm.url), 0);
    },
    async closeBookmark(bm, e) {
        e?.stopPropagation?.();
        const target = this._findBookmark(bm);
        if (!target || target.pinned)
            return false;
        return this._closeBookmarksSubset([target]);
    },
    async closeAllBookmarks(e) {
        e?.preventDefault?.();
        e?.stopPropagation?.();
        const targets = (this.bookmarks || []).filter(b => b && !b.pinned);
        if (!targets.length)
            return false;
        return this._closeBookmarksSubset(targets);
    },
    _handleNodeDeleted(detail) {
        const delPath = String(detail?.path || '').replace(/\/+$/, '');
        if (!delPath)
            return;
        // Удалённая точка: её вкладки задач (активная и остальные) больше не существуют.
        const taskPageOfDeleted = (url) => {
            if (!this._isTaskTabUrl(url))
                return false;
            const p = this._taskPointFromUrl(url).replace(/\/+$/, '');
            return Boolean(p && p !== '/' && (p === delPath || p.startsWith(delPath + '/')));
        };
        try {
            for (const u of [...(this.pages || [])]) {
                if (taskPageOfDeleted(u))
                    this.pages.remove(u);
            }
        }
        catch { /* ignore */ }
        let taskFocusDeleted = false;
        if (this.focusedPage && taskPageOfDeleted(this.focusedPage)) {
            taskFocusDeleted = true;
            this.focusedPage = '';
            try { history.replaceState(null, '', window.location.pathname); } catch { /* ignore */ }
        }
        const matchesDeleted = (bm) => {
            const s = String(bm?.short || '').replace(/\/+$/, '');
            if (s && (s === delPath || s.startsWith(delPath + '/')))
                return true;
            try {
                const decoded = decodeURI(String(bm?.url || ''));
                return decoded.includes(delPath + '/') || decoded.endsWith(delPath);
            }
            catch {
                return false;
            }
        };
        const currentList = this.bookmarks || [];
        const removed = currentList.filter(matchesDeleted);
        if (removed.length) {
            const focusedWasRemoved = removed.some(b => b.url === this.focusedPage);
            for (const b of removed)
                this.pages.remove(b.url);
            const nextList = currentList.filter(b => !matchesDeleted(b));
            this.bookmarks = nextList;
            this._pruneNavBack(new Set(removed.map(b => b.url)));
            if (focusedWasRemoved) {
                const next = nextList.at(-1);
                if (next)
                    this.activateBookmark(next);
                else {
                    this.focusedPage = '';
                    this._saveBookmarksState();
                    history.replaceState(null, '', window.location.pathname);
                    if (typeof window.execute === 'function' && this.$item)
                        window.execute(this.$item);
                }
            }
            else {
                this._saveBookmarksState();
            }
            ODA.showMessage?.('Узел удалён');
        }
        if (taskFocusDeleted && !this.focusedPage) {
            const nextTask = (this._taskTabItems?.('') || []).find(it => it?.taskPoint && !taskPageOfDeleted(it.url));
            if (nextTask) {
                this.activateTaskTab?.(nextTask);
            }
            else {
                const bms = this._orderedBookmarks?.() || [];
                const next = bms.find(b => b && !b.pinned) || bms[0] || null;
                if (next)
                    this.activateBookmark?.(next);
            }
            this._saveBookmarksState?.();
        }
        // Точечно обновляем только узлы, в чьём кэше ещё есть удалённый элемент:
        // без reset() всего дерева (он очищал и заново перестраивал весь explorer).
        for (const t of this.$$?.('item-tree') || [])
            t?.invalidateDeletedPath?.(delPath);
    },

    async openItem($item, nav = null) {
        if (!$item)
            return;
        if (typeof this._executeItem === 'function')
            return this._executeItem($item, nav);
        if (typeof window !== 'undefined' && typeof window.execute === 'function' && window.explorer === this)
            return window.execute($item, nav);
    },
    load_page(explicitUrl = '', options = null) {
        const bookmark = options?.bookmark !== false;
        let url = explicitUrl;
        if (!url) {
            let hash = decodeURI(window.location.hash);
            if (hash && hash !== '#') {
                url = hash.replace('#', window.location.origin) + '/index.html';
                url = encodeURI(url);
            }
        }
        if (url) {
            this.pages.add(url);
            this.visibleMode = 'main';
            this.focusedPage = url;
            if (this.mobile && this.left_drawer && !this.left_drawer.closed)
                this.left_drawer.closed = true;
            if (bookmark)
                this._upsertBookmarkForUrl(url);
            this.async(() => {
                for (const sel of ['#formsWrap', '#bookmarksBar']) {
                    const node = this.$?.(sel);
                    if (node) {
                        if (node[R]?.states)
                            node[R].states.sleep = false;
                        node.render?.(true);
                    }
                }
                for (const f of this.$$?.('iframe') || []) {
                    if (f[R]?.states)
                        f[R].states.sleep = false;
                    f.render?.(true);
                }
            }, 10);
        }
        else {
            this.focusedPage = '';
            this._saveBookmarksState();
        }
        if(this.mobile && this.left_drawer)
            this.left_drawer.closed = true;
    },
    async _handleInviteQuery() {
        try {
            const url = new URL(window.location.href);
            const tok = url.searchParams.get('invite') || '';
            if (!tok)
                return;
            sessionStorage.setItem('work.pendingInviteToken', tok);
            const info = await WORK.fetch('/', 'invite_info', {}, { token: tok });
            if (!info?.valid)
                return;
            if (WORK.uid) {
                const res = await WORK.fetch('/', 'invite_accept', {}, { token: tok });
                sessionStorage.removeItem('work.pendingInviteToken');
                url.searchParams.delete('invite');
                history.replaceState(null, '', url.pathname + url.search + url.hash);
                if (res?.consumed) {
                    await this._syncExplorerTreeScope();
                    this.$('item-tree')?.refreshTree?.();
                    const p = await WORK.get_item(res.pointPath).catch(() => null);
                    if (p)
                        window.execute?.(p);
                }
            }
            else {
                this._autoOpenedLogin = true;
                this.showUser = true;
            }
        }
        catch { /* ignore */ }
    },
    attached() {
        this._lastAuthUid = WORK.uid || '';
        this.async(async ()=>{
            await this._handleInviteQuery();
            if(!WORK.uid && !WORK.DEV_MODE){
                this._autoOpenedLogin = true;
                this.visibleMode = 'user';
                if(this.left_drawer)
                    this.left_drawer.closed = true;
            }
            await this._syncExplorerTreeScope();
            await this._loadPortalScope();
            if (this._unassigned && this.left_drawer) {
                this._leftTreeCollapsedByPortal = true;
                this.left_drawer.closed = true;
            }
            this._refreshLeftButtons(true);
        })
        window.explorer = this;
        if (this.$item?.listen && !this._onRootChanged) {
            this._onRootChanged = () => this.debounce?.('explorer-scope', () => {
                this._syncExplorerTreeScope();
                this.invalidate?.('available');
            }, 250);
            this.$item.listen('changed', this._onRootChanged);
        }
        if (!this._onWindowMessage && typeof window !== 'undefined') {
            this._errorPages ??= new Set();
            this._onWindowMessage = (ev) => {
                if (ev.origin !== window.location.origin)
                    return;
                const d = ev.data;
                if (d?.type === 'work:page-error' && d.url) {
                    const k = this._normPageUrlKey(d.url);
                    if (k)
                        this._errorPages.add(k);
                    return;
                }
                if (d?.type === 'work:page-loaded' && d.url) {
                    const k = this._normPageUrlKey(d.url);
                    if (k)
                        this._errorPages.delete(k);
                    return;
                }
                if (d?.type !== 'work:form-dirty' || !d.url)
                    return;
                const norm = (u) => { try { return decodeURI(String(u)); } catch { return String(u); } };
                const targetUrl = norm(d.url);
                const list = this.bookmarks || [];
                const bm = list.find(b => b.url === d.url || norm(b.url) === targetUrl);
                if (bm && Boolean(bm.dirty) !== Boolean(d.dirty)) {
                    bm.dirty = Boolean(d.dirty);
                    this.bookmarks = [...list];
                }
            };
            window.addEventListener('message', this._onWindowMessage);
        }
        if (!this._onWsSessionRecover && typeof WORK !== 'undefined') {
            WORK.wsEvents ??= new EventTarget();
            this._onWsSessionRecover = (ev) => {
                if (ev?.type === 'ws:connect' && ev?.detail?.sessionDesynced)
                    return;
                if (this._errorPages?.size)
                    this._reloadErrorIframes();
            };
            WORK.wsEvents.addEventListener('ws:session-restored', this._onWsSessionRecover);
            WORK.wsEvents.addEventListener('ws:connect', this._onWsSessionRecover);
        }
        this._refreshLeftButtons();
        this._initTopLicenseBanner();
        this._refreshSupportBadge();
        if (!this._supportBadgeTimer && typeof window !== 'undefined') {
            this._supportBadgeTimer = setInterval(() => this._refreshSupportBadge(), 60_000);
        }
        this._bindTaskFeedLive();
        this._loadTaskFeed();
        if (!this._onExplorerAuth && WORK.authEvents) {
            this._onExplorerAuth = () => {
                const prevUid = this._lastAuthUid || '';
                const curUid = WORK.uid || '';
                const uidTransitioned = prevUid !== curUid;
                this._lastAuthUid = curUid;
                this._resolvedUserIcon = '';
                this.user_icon = undefined;
                if (!WORK.uid && !WORK.DEV_MODE) {
                    this.focusedPage = '';
                    this.pages = [];
                    this.bookmarks = [];
                    this._autoOpenedLogin = true;
                    this.visibleMode = 'user';
                    if (this.left_drawer)
                        this.left_drawer.closed = true;
                }
                else if (WORK.uid && (this._autoOpenedLogin || uidTransitioned) && this.visibleMode === 'user') {
                    this._autoOpenedLogin = false;
                    this.visibleMode = 'main';
                    if (this.left_drawer && !this.mobile)
                        this.left_drawer.closed = false;
                }
                if (uidTransitioned && (WORK.uid || WORK.DEV_MODE)) {
                    if (this.$item) {
                        if (this.$item[R]?.cache)
                            this.$item[R].cache = {};
                        delete this.$item.items;
                        this.$item.reset?.();
                        this.$item.invalidate?.('items', 'isBoss', 'DATA');
                    }
                    for (const t of this.$$?.('item-tree') || [])
                        t.refreshTree?.();
                }
                this._refreshLeftButtons(true);
                this._initTopLicenseBanner();
                this._refreshSupportBadge();
                if (WORK.uid || WORK.DEV_MODE)
                    this._loadTaskFeed();
                else
                    this._applyTaskFeedData(null);
                this._syncExplorerTreeScope();
                this.invalidate?.('available');
                this.$('#consultant')?._refreshUserScope?.();
                if (WORK.uid || WORK.DEV_MODE) {
                    this.async(async () => {
                        await this._loadPortalScope();
                        if (this._unassigned && this.left_drawer)
                            this.left_drawer.closed = true;
                        this._refreshLeftButtons(true);
                        if (uidTransitioned && this._unassigned) {
                            this._autoOpenedLogin = false;
                            this.visibleMode = 'main';
                            await this.openPortal();
                            return;
                        }
                        if (uidTransitioned && this.pages?.length) {
                            for (const f of this.$$?.('iframe') || []) {
                                try { f.contentWindow?.location?.reload?.(); }
                                catch { f.src = f.src; }
                            }
                            this._errorPages?.clear?.();
                        }
                        else if (this._errorPages?.size) {
                            this._reloadErrorIframes();
                        }
                        if (!this.bookmarks?.length && !this.focusedPage)
                            this._restoreInitialRoute?.();
                        else
                            this._verifyBookmarksAlive();
                    }, 0);
                }
                this.render?.();
            };
            WORK.authEvents.addEventListener('auth', this._onExplorerAuth);
        }
        if (!this._onNodeDeleted && WORK.chatEvents) {
            this._onNodeDeleted = (ev) => this._handleNodeDeleted(ev?.detail);
            WORK.chatEvents.addEventListener('node.deleted', this._onNodeDeleted);
        }
        if (!this._onSupportWsUpdate && WORK.chatEvents) {
            this._onSupportWsUpdate = (ev) => {
                if (ev?.type === 'support:update') {
                    this._refreshSupportBadge();
                }
            };
            WORK.chatEvents.addEventListener('support:update', this._onSupportWsUpdate);
        }
        window.execute = async ($item, nav) => {
            if (!$item)
                return;
            if ($item.DATA?.transitOnly === true)
                return;
            if ($item.type === '$handler') {
                const rawHPath = String($item.path || $item.short || '');
                const mForm = rawHPath.match(/^(.*?)\/(?:~|\$[^/]+(?:\/\$[^/]+)*)\/handlers\/pages\/form(?:\/(.+?))?(?:\/\$handler)?$/);
                const rawSelf = $item[R]?.target || $item;
                const ctx = (Object.prototype.hasOwnProperty.call(rawSelf, '$context') || Object.prototype.hasOwnProperty.call($item, '$context'))
                    ? await $item.$context
                    : null;
                if (ctx && ctx.type !== '$handler') {
                    const formView = mForm?.[2]
                        ? mForm[2].split('/').filter(s => s && s[0] !== '$').join('/')
                        : '';
                    const viewId = formView || ($item.id && $item.id !== 'form' ? $item.id : '');
                    $item = ctx;
                    if (viewId)
                        nav = { ...(nav && typeof nav === 'object' ? nav : {}), view: viewId };
                }
            }
            const short = $item?.short ?? $item?.path ?? '';
            const dataRoot = ($item?.type !== '$handler') ? this._resolveDataRootPath(short, $item) : '';
            const openShort = dataRoot || short;
            const navKey = openShort || '/';
            const effectiveNav = dataRoot
                ? { ...(nav && typeof nav === 'object' ? nav : {}), targetClassPath: nav?.targetClassPath || short }
                : nav;
            if (effectiveNav && typeof effectiveNav === 'object') {
                try {
                    sessionStorage.setItem('work.form.nav:' + navKey, JSON.stringify(effectiveNav));
                    this._navChannel ??= (typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('work-form-nav') : null);
                    this._navChannel?.postMessage({ short: navKey, nav: effectiveNav });
                }
                catch { /* ignore */ }
            }
            let hash = '#' + openShort;
            if ($item.type !== '$handler')
                hash += '/~/handlers/pages/' + ($item.page || 'form');
            const isTop = typeof window === 'undefined' || window === window.top;
            if (isTop)
                history.replaceState(null, '', window.location.pathname + hash);
            const fullUrl = encodeURI(window.location.origin + openShort + ($item.type !== '$handler' ? '/~/handlers/pages/' + ($item.page || 'form') : '') + '/index.html');
            const bm = isTop ? this._upsertBookmarkForUrl(fullUrl, openShort === short ? $item : null) : null;
            if (bm) {
                const meta = this._workspaceGroupMetaOfItem($item);
                const stack = this._workspaceStackOfItem($item);
                let changed = false;
                if (meta && (
                    bm.group !== meta.key
                    || bm.groupLabel !== meta.label
                    || bm.groupColor !== meta.color
                    || String(bm.groupIcon || '') !== String(meta.icon || '')
                    || Number(bm.groupOrder) !== Number(meta.order)
                )) {
                    this._applyGroupMeta(bm, meta);
                    changed = true;
                }
                if (stack && this._applyStackMeta(bm, stack))
                    changed = true;
                if (changed)
                    this._saveBookmarksState();
            }
            if (openShort !== short && bm) {
                const itemStateKey = ($item && ('_stateKey' in Object($item)) && $item._stateKey) ? String($item._stateKey) : '';
                if (itemStateKey && itemStateKey.includes('#place:') && itemStateKey.includes('->')) {
                    const placePrefix = itemStateKey.slice(0, itemStateKey.indexOf('->') + 2);
                    bm.stateKey = placePrefix + openShort;
                }
                else {
                    bm.stateKey = openShort;
                }
                this._hydrateBookmarkMeta(bm, { cachedOnly: false });
            }
            // Drilldown из формы/дерева/ссылки: запоминаем источник для возврата при закрытии
            this._pushNavBack(fullUrl);
            this.load_page(fullUrl);
            if (effectiveNav && typeof effectiveNav === 'object') {
                const existingFrame = (this.$$?.('iframe') || []).find(f => {
                    if (f.src === fullUrl)
                        return true;
                    try { return decodeURI(f.src) === decodeURI(fullUrl); } catch { return false; }
                });
                const wf = existingFrame?.contentDocument?.querySelector?.('pages-form')?.$?.('work-form')
                    || existingFrame?.contentDocument?.querySelector?.('work-form');
                if (wf && wf._rootItem && typeof wf.applyNav === 'function') {
                    try { sessionStorage.removeItem('work.form.nav:' + navKey); } catch { /* ignore */ }
                    await wf.applyNav(effectiveNav);
                }
            }
        };
        this._executeItem = window.execute;
        if (!this._onHashChange) {
            this._onHashChange = () => this.load_page();
            window.addEventListener('hashchange', this._onHashChange);
        }
        if (!this._swMsgHooked && typeof navigator !== 'undefined' && navigator.serviceWorker?.addEventListener) {
            this._swMsgHooked = true;
            navigator.serviceWorker.addEventListener('message', async (ev) => {
                const msg = ev?.data;
                if (!msg || msg.type !== 'work:open-task' || !msg.path)
                    return;
                try {
                    const clean = decodeURI(String(msg.path)).replace(/^https?:\/\/[^/]+/i, '').replace(/\/~\/handlers\/.*$/, '').replace(/\/index\.html$/, '');
                    if (!clean)
                        return;
                    const item = await WORK.get_item(clean);
                    if (item && typeof window.execute === 'function')
                        await window.execute(item);
                }
                catch (err) {
                    console.warn('[explorer] work:open-task:', err);
                }
            });
        }
        window.close = (win) => {
            const iframe = this.$$('iframe').find(f => f.contentWindow === win);
            if (iframe) {
                const url = this.pages.find(u => u === iframe.src);
                if (url) {
                    const bm = (this.bookmarks || []).find(b => b.url === url);
                    if (bm) {
                        this.closeBookmark(bm);
                        return;
                    }
                    this.pages.remove(url);
                    let nextHash = window.location.origin + window.location.pathname + '#';
                    if (this.pages.length) {
                        nextHash += this.pages.last.replace(window.location.origin, '').replace('/index.html', '');
                    }
                    window.open(nextHash, '_self');
                }
            }
        }
        const isTop = typeof window === 'undefined' || window === window.top;
        if (!isTop) {
            this.load_page();
            return;
        }
        if (WORK.uid || WORK.DEV_MODE) {
            this._restoreInitialRoute();
        }
    },
    async _restoreInitialRoute() {
        if (!WORK.uid && !WORK.DEV_MODE)
            return;
        await this._loadPortalScope();
        this._refreshLeftButtons(true);
        const hasExplicitHash = Boolean(window.location.hash && window.location.hash !== '#');
        if (this._unassigned && !hasExplicitHash) {
            if (await this.openPortal())
                return;
        }
        const restored = this._restoreBookmarksState();
        const hasInitialHash = Boolean(window.location.hash && window.location.hash !== '#');
        if (!hasInitialHash && restored?.activeUrl) {
            const activeBm = restored.items.find(b => b.url === restored.activeUrl) || restored.items.at(-1);
            if (activeBm) {
                const hash = activeBm.hash || this._extractHashFromUrl(activeBm.url);
                if (hash)
                    history.replaceState(null, '', window.location.pathname + hash);
                this.load_page(activeBm.url);
                return;
            }
        }
        this.load_page();
    },
    async _initTopLicenseBanner() {
        if (window.top !== window)
            return;
        try {
            await customElements.whenDefined('dev-mode-panel');
            const devPanel = document.getElementById('devModePanel');
            await devPanel?.refreshLicenseStatus?.();
        }
        catch { /* ignore */ }
    },
    detached() {
        if (this.$item?.unlisten && this._onRootChanged)
            this.$item.unlisten('changed', this._onRootChanged);
        if (this._onExplorerAuth && WORK.authEvents) {
            WORK.authEvents.removeEventListener('auth', this._onExplorerAuth);
            this._onExplorerAuth = null;
        }
        if (this._onHashChange) {
            window.removeEventListener('hashchange', this._onHashChange);
            this._onHashChange = null;
        }
        if (this._onWindowMessage) {
            window.removeEventListener('message', this._onWindowMessage);
            this._onWindowMessage = null;
        }
        if (this._onWsSessionRecover && WORK?.wsEvents) {
            WORK.wsEvents.removeEventListener('ws:session-restored', this._onWsSessionRecover);
            WORK.wsEvents.removeEventListener('ws:connect', this._onWsSessionRecover);
            this._onWsSessionRecover = null;
        }
        if (this._navChannel) {
            try { this._navChannel.close(); } catch {}
            this._navChannel = null;
        }
        if (this._supportBadgeTimer) {
            clearInterval(this._supportBadgeTimer);
            this._supportBadgeTimer = null;
        }
        this._unbindTaskFeedLive();
    },
}

ODA({ is: 'item-hexagon-layout', imports: 'oda//hexagon-layout.js', extends: 'oda-hexagon-layout',
    async _onDrop(e) {
        if (this.isMoveDrag) {
            this._onDropDef(e);
            return;
        }
        e.preventDefault();
        const x = +e.target.dataset.x, y = +e.target.dataset.y;
        let data = e.dataTransfer.getData('data');
        data = JSON.parse(data);
        let $item = new this.$pdp.$item.constructor(data);
        let $handler = await new Promise(async (resolve, reject) => {
            const params = {
                $item, path: '', execute: async e => {
                    const res = await e;
                    resolve(res);
                    this.render();
                }
            };
            const el = ODA.createElement('item-menu', params);
            let res = await WORK.showModal(el, { TITLE:{label:'Select executor' }});
        })
        let shortcut = {
            x,
            y,
            label: '<u>' + $item.short.replaceAll('//', '').replaceAll('/', ' / ') + '</u><br><b>' + $handler.label + '</b>',
            title: $item.short,
            item_path: $item.path,
            handler_path: $handler.path,
            props: {
                icon: $item.icon,
                title: $item.short,
                subIcon: $handler?.icon || 'icons:warning',
                subTitle: $handler?.label || 'warning'
            }
        };
        this.items.push(shortcut);
        this.isMoveDrag = false;
    },
    async _onHexTap(item) {
        const $item = await WORK.get_item(item.item_path);
        if (item.isTop) {
            window.execute($item);
        } else {
            const $handler = await WORK.get_item(item.handler_path);
            $handler.$context = $item;
            $handler.execute();
        }
    },
})
