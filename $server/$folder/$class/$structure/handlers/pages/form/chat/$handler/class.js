import { taskKeyOf, taskDayOf, isCreatedTask, pathOfLog, isChatModel, getUserPreferredModel, setUserPreferredModel, resolveEffectiveModel } from './chat-task.js';
import { openInExplorerTab } from '/~/lib/open-tab.js';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const SORT_TIMES = new WeakMap();
const RIBBON_MEMO = new WeakMap();
// Лесенка backoff опроса чата при мёртвом WS (мс): без новых данных 7→15→30, при данных сброс к 7.
const FALLBACK_POLL_BASE_MS = 7000;
const FALLBACK_POLL_MID_MS = 15000;
const FALLBACK_POLL_MAX_MS = 30000;
function rMemo(el) {
  if (!el) return {};
  let m = RIBBON_MEMO.get(el);
  if (!m) {
    m = {
      threadId: '',
      peerLastReadId: 0,
      threadMessages: [],
      threadMessagesByDay: null,
      preloadedLogsByDay: null,
      scrollDown: true,
      scrolledUp: false,
      savedScrollTop: 0,
      wasHidden: false,
      restoringScroll: false,
      feedCursorMode: false,
      initialFeedLoaded: false,
      logsHasMore: false,
      logsCursorTime: 0,
      logsCursorId: 0,
      logsMaxTime: 0,
      logsMaxId: 0,
      msgsHasMore: false,
      msgsCursorId: 0,
      msgsMaxId: 0,
      loadingOlder: false,
    };
    RIBBON_MEMO.set(el, m);
  }
  return m;
}
/** localStorage.workChatDebug = 1 — журнал времён создания задачи в консоли. */
function chatDebug(...a) {
  try {
    if (globalThis.localStorage?.workChatDebug) console.log('[chat]', Math.round(performance.now()) + 'мс', ...a);
  } catch {/* нет localStorage */}
}

const CLASSIFIER_MODEL_RE = /(классификатор|classifier|rerank|0\.6b)/i;
/** Быстрая клиентская эвристика: есть ли в реплике явный секрет (пароль/токен/ключ). */
const SECRET_HINT_RE = /(?:парол[ья]?|password|passwd|pwd|токен|token|api[\s_-]?key|secret|bearer|-----BEGIN|gh[pousr]_|sk-[A-Za-z0-9_-]{16,}|eyJ[A-Za-z0-9_-]{10,}\.)/i;
function looksLikeSecretText(text) {
  return SECRET_HINT_RE.test(String(text || ''));
}

/** Первый лист $ai с chat. Неязыковые модели (image/audio/embedding/asr/tts) отсекаются; основная LLM приоритетнее классификаторов. */
async function firstChatLeaf(node) {
  if (!node) return null;
  const candidates = [];
  const collect = async (n, depth = 0) => {
    if (!n || depth > 4) return;
    let items = Array.isArray(n.items) ? n.items : null;
    if (!items && !isChatModel(n) && n.path && typeof WORK?.get_item === 'function' && depth < 3) {
      try {
        const remote = await WORK.get_item(n.path).catch(() => null);
        const info = await remote?.info?.({ deep: 1 }).catch(() => null);
        if (Array.isArray(info?.items)) items = info.items;
      } catch {/* ignore */}
    }
    if (!items?.length) {
      if (!isChatModel(n)) return;
      let full = n;
      try {
        const item = n.path ? await WORK.get_item(n.path).catch(() => null) : null;
        if (item) {
          if (!isChatModel(item)) return;
          full = item;
        }
      } catch {/* лист без доп. данных — проверен по node */}
      if (!full?.capabilities && !full?.DATA?.capabilities && !full?.model && !full?.DATA?.model) return;
      const name = String(full?.id || full?.label || full?.DATA?.label || full?.path || n.path || '');
      const isDefault = full?.DATA?.default === true || n?.default === true;
      const active = (full?.aiActive ?? full?.DATA?.aiActive ?? n?.aiActive) !== false;
      const enabled = (full?.DATA?.disabled ?? n?.disabled) !== true && (full?.DATA?.enabled ?? n?.enabled) !== false;
      if (!enabled) return;
      const prio = (active ? 0 : 10) + (isDefault ? 0 : 2) + (CLASSIFIER_MODEL_RE.test(name) ? 1 : 0);
      candidates.push({ node: n, prio });
      return;
    }
    for (const child of items) {
      await collect(child, depth + 1);
    }
  };
  await collect(node, 0);
  candidates.sort((a, b) => a.prio - b.prio);
  return candidates[0]?.node || null;
}
ODA({
  is: 'form-chat',
  imports: '/oda//toggle.js, ~/lib//tree.js',
  template: /* html */`
        <style>
            :host {
                @apply --vertical;
                overflow: hidden;
                position: relative;
            }
        </style>
        <oda-chat id="chat" :$item ::model></oda-chat>
    `,
  aiChecked: false,
  aiAvailable: true,
  aiBlocked: false,
  aiReason: '',
  aiStatusCode: '',
  canConfigureModels: false,
  modelsPath: '',
  /** Обобщённый декларативный фильтр канала ленты (пусто = обычная лента без канальных задач). */
  channel: '',
  async refreshAiStatus({ force = false } = {}) {
    if (typeof WORK?.fetch !== 'function')
      return;
    try {
      const params = {};
      if (this.model)
        params.model = this.model;
      if (force)
        params.force = '1';
      const st = await WORK.fetch('/', 'agent_ai_status', params).catch(() => null);
      if (st && typeof st.available === 'boolean') {
        this.aiAvailable = st.available;
        this.aiBlocked = st.blocking === true;
        this.aiReason = String(st.reason || '');
        this.aiStatusCode = String(st.code || '');
        this.canConfigureModels = Boolean(st.canConfigureModels);
        this.modelsPath = st.modelsPath || '';
        this.aiChecked = true;
        if (st.available && !this.model && st.defaultModel)
          this.model = st.defaultModel;
      }
    } catch {/* ignore */}
  },
  async attached() {
    if (typeof BroadcastChannel !== 'undefined' && !this._modelBc) {
      try {
        this._modelBc = new BroadcastChannel('work-user-ai-model');
        this._modelBc.onmessage = ev => {
          const m = ev?.data?.model;
          if (m && m !== this.model) {
            this._settingModelFromSync = true;
            this.model = m;
            this._settingModelFromSync = false;
          }
        };
      } catch {/* ignore */}
    }
    if (!this._onUserSettings && globalThis.WORK?.authEvents) {
      this._onUserSettings = ev => {
        const m = ev?.detail?.aiModel;
        if (m && m !== this.model) {
          this._settingModelFromSync = true;
          this.model = m;
          this._settingModelFromSync = false;
        }
      };
      globalThis.WORK.authEvents.addEventListener('user-settings', this._onUserSettings);
    }
    await this._hydrateModel();
    if (this._initialNav) {
      const nav = this._initialNav;
      this._initialNav = null;
      this.async(() => this.applyNav(nav), 0);
    }
  },
  _applyNavFields(nav) {
    if (nav?.openTaskPath) {
      this._pendingOpenTaskPath = String(nav.openTaskPath);
    }
  },
  async applyNav(nav) {
    if (!nav || typeof nav !== 'object') return;
    const taskPath = nav.openTaskPath || this._pendingOpenTaskPath;
    if (!taskPath) return;
    this._pendingOpenTaskPath = '';
    let chatEl = this.chat;
    for (let i = 0; i < 20 && !chatEl; i++) {
      await sleep(50);
      chatEl = this.chat;
    }
    if (chatEl) {
      if (chatEl.feedMode !== 'dialog') chatEl.feedMode = 'dialog';
      await chatEl.openMovedTask?.(taskPath);
    }
  },
  detached() {
    try {
      this._modelBc?.close?.();
      this._modelBc = null;
    } catch {/* ignore */}
    if (this._onUserSettings) {
      globalThis.WORK?.authEvents?.removeEventListener?.('user-settings', this._onUserSettings);
      this._onUserSettings = null;
    }
  },
  last: {
    $def: 0,
    $save: true
  },
  model: {
    $def: '',
    set(n) {
      if (n) setUserPreferredModel(n, { syncServer: !this._settingModelFromSync });
    }
  },
  get $saveKey() {
    return this.$item?.short;
  },
  async _hydrateModel() {
    if (WORK?.uid && !WORK._userSettingsLoaded && typeof WORK.loadUserSettings === 'function') {
      await WORK.loadUserSettings().catch(() => {});
    }
    const chatModels = typeof WORK?.fetch === 'function'
      ? await WORK.fetch('/', 'agent_chat_models').catch(() => null)
      : null;
    const validPaths = Array.isArray(chatModels) ? new Set(chatModels.map(m => m?.path).filter(Boolean)) : null;
    const activePaths = Array.isArray(chatModels)
      ? new Set(chatModels.filter(m => m?.active).map(m => m?.path).filter(Boolean))
      : null;
    let userModel = getUserPreferredModel();
    if (userModel) {
      if (validPaths) {
        if (!validPaths.has(userModel)) userModel = '';
        else if (activePaths && !activePaths.has(userModel)) userModel = '';
      } else if (typeof WORK?.get_item === 'function') {
        const existing = await WORK.get_item(userModel).catch(() => null);
        if (!existing || !(existing.isAi || existing.DATA?.isAi) || !isChatModel(existing))
          userModel = '';
        else if ((existing.aiActive ?? existing.DATA?.aiActive) === false)
          userModel = '';
      }
    }
    if (userModel) {
      if (this.model !== userModel) this.model = userModel;
      await this.refreshAiStatus?.();
      return;
    }
    this.model = '';
    // Фолбэк (дефолт точки → активная/первая чат-модель) — единая цепочка resolveEffectiveModel;
    // список моделей уже получен (без повторного запроса), persist предпочитаемой — специфика чата.
    const path = await resolveEffectiveModel({ preferred: '', chatModels, nodePath: this.$item?.path || '/' }).catch(() => '');
    if (path) {
      this.model = path;
      setUserPreferredModel(path);
    }
    // Статус проверяем уже для выбранной модели, а не для пустого/дефолтного значения.
    await this.refreshAiStatus?.();
  },
  get formChat() {
    return this;
  },
  get chat() {
    return this.$('oda-chat');
  },
  get isPrivate() {
    return Boolean(this.$item?.isUser || this.$item?.DATA?.isUser);
  },
  focusInput() {
    this.async(() => {
      this.chat?.focusInput?.();
    });
  },
  deptUsers: [],
  operationClasses: [],
  async _loadDepartmentContext($item = this.$item) {
    if (!$item || this.isPrivate) {
      this.deptUsers = [];
      this.operationClasses = [];
      return;
    }
    try {
      const d = await $item.fetch('places').catch(() => null);
      const placeLabels = new Map();
      const uidSet = new Set();
      const opMap = new Map();
      const collectTreeOps = (nodes, parentOpPath = '') => {
        for (const n of nodes || []) {
          if (!n) continue;
          const isOp = n.family === 'operation';
          const hasKids = Array.isArray(n.children) && n.children.length > 0;
          const isOpsRoot = isOp && /(?:^|\/)OPERATIONS$/i.test(n.path || '');
          if (isOp && n.path && !isOpsRoot) {
            const leaf = !hasKids;
            if (!leaf || n.access !== 'read') {
              const prev = opMap.get(n.path);
              const count = Number(n.objectCount ?? n.count) || prev?.count || 0;
              opMap.set(n.path, {
                id: n.path,
                cid: n.path,
                path: n.path,
                parent: parentOpPath || prev?.parent || '',
                label: n.label || n.id || n.path.split('/').pop(),
                type: n.type || '',
                family: 'operation',
                icon: n.icon || prev?.icon || 'carbon:task-complete',
                leaf: prev ? prev.leaf && leaf : leaf,
                count,
                hint: n.path
              });
            }
          }
          if (hasKids) {
            const nextParent = isOp && n.path && !isOpsRoot ? n.path : parentOpPath;
            collectTreeOps(n.children, nextParent);
          }
        }
      };
      const walkPlaces = places => {
        for (const p of places || []) {
          if (!p) continue;
          const pLabel = p.label || p.id || '';
          for (const u of p.users || []) {
            if (u && u !== 'GUESTS' && u !== 'USERS') {
              uidSet.add(u);
              if (pLabel && !placeLabels.has(u)) placeLabels.set(u, pLabel);
            }
          }
          if (Array.isArray(p.tree)) collectTreeOps(p.tree);
          if (Array.isArray(p.roles)) walkPlaces(p.roles);
        }
      };
      if (d) {
        if (Array.isArray(d.commonTree)) collectTreeOps(d.commonTree);
        walkPlaces(d.places);
      }
      const roleIds = $item.DATA?.roleIds || {};
      for (const [roleKey, list] of Object.entries(roleIds)) {
        for (const u of list || []) {
          if (u && u !== 'GUESTS' && u !== 'USERS') {
            uidSet.add(u);
            if (!placeLabels.has(u)) placeLabels.set(u, roleKey === 'BOSS' ? 'Руководитель (BOSS)' : 'Сотрудник');
          }
        }
      }

      // Если в подразделении ещё не распределены места — подгружаем список пользователей из /USERS
      if (!uidSet.size && WORK.DEV_MODE) {
        const uRoot = await WORK.get_item('/USERS').catch(() => null);
        const all = (await uRoot?.items) || [];
        for (const u of all) {
          if (u?.id && u.id[0] !== '$') uidSet.add(u.id);
        }
      }

      // db_workspace есть только у подразделений и проектов учётной БД (корень сервера, роли, пользователи и прочие узлы — не подразделения)
      const meta = $item?.DATA || {};
      const canWorkspace = $item?.path && $item.path !== '/' && !$item?.isUser && !meta.isUser && !meta.isServer && !meta.isRole
        && (meta.isProject === true || meta.isStructure === true);
      // Если по дереву ссылок не нашлось листовых операций, добираем из db_workspace
      if (canWorkspace && ![...opMap.values()].some(x => x.leaf)) {
        const ws = await $item.fetch('db_workspace').catch(() => null);
        for (const [cid, cls] of Object.entries(ws?.classes || {})) {
          const p = cls?.path || cid;
          if (cls?.family === 'operation' && p && !/(?:^|\/)OPERATIONS$/i.test(p)) {
            const parentPath = /(?:^|\/)OPERATIONS$/i.test(cls.parent || '') ? '' : cls.parent || '';
            opMap.set(p, {
              id: p,
              cid: p,
              path: p,
              parent: parentPath,
              label: cls.label || p.split('/').pop(),
              type: cls.type || '',
              family: 'operation',
              icon: cls.icon || 'carbon:task-complete',
              leaf: !!cls.leaf,
              count: Number(cls.count ?? cls.objectCount) || 0,
              hint: p
            });
          }
        }
      }
      const users = uidSet.size && typeof WORK.usersByIds === 'function' ? ((await WORK.usersByIds([...uidSet])) || []).filter(Boolean) : [];
      for (const u of users) {
        if (u?.id && placeLabels.has(u.id)) u._placeLabel = placeLabels.get(u.id);
      }
      this.deptUsers = users;
      this.operationClasses = [...opMap.values()];
    } catch (err) {
      console.warn('[chat] _loadDepartmentContext:', err);
    }
  },
  // $item: null
  $item: {
    $def: null,
    set($item) {
      if ($item) {
        this._hydrateModel();
        this._loadDepartmentContext($item);
      }
    }
  }
});
ODA({
  is: 'oda-chat',
  imports: 'oda//button, oda//icon, oda//splitter, ~/lib//pack, ~/lib//tree, ~/lib//user, ~/lib//prompt-bar',
  template: /* html */`
        <style>
            :host{
                @apply --flex;
                @apply --vertical;
                overflow: hidden;
                position: relative;
                background: {{background}};
            }
            .back{
                position: absolute;
                top: 0px;
                left: 0px;
                width: 100%;
                height: 100%;
                background-repeat: round;
                background: url({{url}});
                pointer-events: none;
                opacity: .1;
            }
            .mover{
                gap: 4px;
                position: absolute;
                align-self: anchor-center;
                right: 8px;
                opacity: .5;
            }
            .mover>oda-button{
                border-radius: 50%;
            }
            .feed-top-bar {
                position: relative;
                z-index: 8;
                display: flex;
                align-items: center;
                justify-content: flex-end;
                gap: 6px;
                flex-wrap: wrap;
                padding: 6px 12px 4px;
                flex-shrink: 0;
            }
            .feed-mode-bar {
                display: inline-flex;
                align-items: center;
                gap: 2px;
                padding: 2px;
                border-radius: 999px;
                background: var(--content-background);
                border: 1px solid var(--border-color);
                box-shadow: 0 2px 8px var(--shadow-color);
                opacity: 0.94;
            }
            .feed-mode-bar:hover {
                opacity: 1;
            }
            .feed-mode-btn {
                border: none;
                background: transparent;
                color: var(--content-color, inherit);
                font: inherit;
                font-size: 11px;
                font-weight: 600;
                padding: 4px 10px;
                border-radius: 999px;
                cursor: pointer;
                white-space: nowrap;
                transition: background 0.15s ease, color 0.15s ease;
            }
            .feed-mode-btn:hover:not(.active) {
                background: var(--subtle-background);
            }
            .feed-mode-btn.active {
                background: var(--accent-color);
                color: var(--accent-back);
            }
            .audit-overlay {
                position: absolute;
                inset: 44px 12px 68px 12px;
                z-index: 11;
                background: var(--content-background);
                border: 1px solid var(--border-color);
                border-radius: 10px;
                box-shadow: 0 6px 24px var(--shadow-color);
                display: flex;
                overflow: hidden;
            }
            .audit-sidebar {
                width: 260px;
                flex-shrink: 0;
                border-right: 1px solid var(--subtle-border);
                overflow-y: auto;
                padding: 8px;
                display: flex;
                flex-direction: column;
                gap: 4px;
                background: var(--subtle-background);
                box-sizing: border-box;
            }
            .audit-messages {
                flex: 1 1 auto;
                min-width: 0;
                min-height: 0;
                display: flex;
                flex-direction: column;
                overflow-y: auto;
                padding: 12px 16px;
                gap: 8px;
            }
            .participants-popover {
                position: absolute;
                top: 44px;
                right: 12px;
                z-index: 12;
                width: min(280px, calc(100vw - 24px));
                max-height: min(360px, 60dvh);
                overflow-y: auto;
                background: var(--content-background);
                border: 1px solid var(--border-color);
                border-radius: 10px;
                box-shadow: 0 6px 20px var(--shadow-color);
                padding: 10px 12px;
                display: flex;
                flex-direction: column;
                gap: 8px;
                font-size: 12.5px;
                box-sizing: border-box;
            }
            .chat-composer {
                position: relative;
                z-index: 10;
                max-height: 50%;
                overflow: visible;
                padding-bottom: var(--safe-bottom, 0px);
            }
            .down {
                position: absolute;
                top: -44px;
                left: 50%;
                transform: translateX(-50%);
                z-index: 11;
                width: 34px;
                height: 34px;
                border-radius: 50%;
                background: var(--content-background);
                color: var(--content-color, inherit);
                border: 1px solid var(--subtle-border);
                box-shadow: 0 2px 8px var(--shadow-color);
            }
            .composer-banner {
                align-items: center;
                gap: 8px;
                padding: 6px 12px;
                background: color-mix(in oklch, var(--accent-color) 8%, var(--content-background));
                border-bottom: 1px solid color-mix(in oklch, var(--accent-color) 22%, transparent);
                font-size: 12.5px;
            }
            .composer-banner .banner-icon {
                color: var(--accent-color);
                flex-shrink: 0;
            }
            .composer-banner .banner-body {
                min-width: 0;
                border-left: 2.5px solid var(--accent-color);
                padding-left: 8px;
            }
            .composer-banner .banner-title {
                font-weight: 700;
                color: var(--accent-color);
                font-size: 12px;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }
            .composer-banner .banner-text {
                opacity: .78;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }
            .chat-workspace {
                position: relative;
                z-index: 1;
                flex: 1 1 auto;
                min-width: 0;
                min-height: 0;
                overflow: hidden;
            }
            .chat-main {
                position: relative;
                min-width: 0;
                min-height: 0;
                overflow: hidden;
            }
            .tasks-toggle-btn {
                position: absolute;
                top: 10px;
                right: 14px;
                z-index: 9;
                display: inline-flex;
                align-items: center;
                gap: 6px;
                padding: 5px 11px;
                border-radius: 999px;
                border: 1px solid var(--border-color);
                background: color-mix(in srgb, var(--content-background) 92%, transparent);
                color: var(--content-color);
                font: inherit;
                font-size: 12px;
                font-weight: 600;
                cursor: pointer;
                box-shadow: 0 2px 8px var(--shadow-color);
                backdrop-filter: blur(6px);
                transition: background .15s ease, border-color .15s ease;
            }
            .tasks-toggle-btn:hover {
                border-color: var(--accent-color);
            }
            .tasks-toggle-btn[open] {
                background: var(--accent-color);
                color: var(--accent-back);
                border-color: var(--accent-color);
            }
            .tasks-badge {
                display: inline-flex;
                align-items: center;
                justify-content: center;
                box-sizing: border-box;
                min-width: 20px;
                height: 20px;
                padding: 0 4px;
                border-radius: 999px;
                font-size: 11px;
                font-weight: 700;
                line-height: 1;
                font-variant-numeric: tabular-nums;
                background: color-mix(in srgb, var(--accent-color) 16%, transparent);
                color: var(--accent-color);
            }
            .tasks-badge[has-active] {
                background: var(--warning-color);
                color: var(--warning-background);
            }
            .tasks-toggle-btn[open] .tasks-badge {
                background: color-mix(in oklch, var(--accent-back) 25%, transparent);
                color: var(--accent-back);
            }
            .tasks-dock {
                background: var(--content-background);
                color: var(--content-color);
                border-left: 1px solid var(--subtle-border);
                min-width: 240px;
                max-width: 72vw;
                min-height: 0;
                overflow: hidden;
                z-index: 12;
            }
            .tasks-dock-head {
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 8px;
                padding: 8px 12px;
                border-bottom: 1px solid var(--subtle-border);
                font-weight: 700;
                font-size: 13px;
                flex-shrink: 0;
            }
            .tasks-dock-body {
                flex: 1 1 auto;
                min-height: 0;
                overflow-y: auto;
                padding: 10px;
                display: flex;
                flex-direction: column;
                gap: 12px;
            }
            .tasks-sec-head {
                display: flex;
                align-items: center;
                justify-content: space-between;
                font-size: 11px;
                font-weight: 700;
                text-transform: uppercase;
                letter-spacing: .04em;
                opacity: .65;
                padding: 0 4px 4px;
            }
            .tasks-list {
                display: flex;
                flex-direction: column;
                gap: 4px;
            }
            .task-row {
                display: flex;
                align-items: center;
                gap: 8px;
                padding: 7px 8px;
                border-radius: 8px;
                border: 1px solid var(--subtle-border);
                background: var(--subtle-background);
                cursor: pointer;
                min-width: 0;
                transition: border-color .14s ease, background .14s ease;
            }
            .task-row:hover {
                border-color: var(--accent-color);
                background: color-mix(in srgb, var(--accent-color) 6%, var(--content-background));
            }
            .task-row-main {
                flex: 1 1 auto;
                min-width: 0;
                display: flex;
                flex-direction: column;
                gap: 2px;
            }
            .task-row-title {
                font-size: 12.5px;
                font-weight: 600;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }
            .task-row-sub {
                font-size: 11px;
                opacity: .68;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }
            .task-row-acts {
                display: inline-flex;
                align-items: center;
                gap: 2px;
                flex-shrink: 0;
            }
            .tasks-empty {
                text-align: center;
                padding: 32px 12px;
                font-size: 12.5px;
                opacity: .65;
            }
            @media (max-width: 768px) {
                .tasks-dock {
                    position: absolute;
                    inset: 0;
                    width: 100% !important;
                    max-width: 100%;
                    z-index: 20;
                }
                .feed-top-bar {
                    padding: 4px 8px;
                }
                .feed-mode-bar {
                    max-width: 100%;
                    overflow-x: auto;
                }
                .audit-overlay {
                    inset: 42px 6px 64px 6px;
                    flex-direction: column;
                }
                .audit-sidebar {
                    width: 100%;
                    max-height: 36%;
                    border-right: none;
                    border-bottom: 1px solid var(--subtle-border);
                }
                .participants-popover {
                    left: 8px;
                    right: 8px;
                    width: auto;
                }
            }
        </style>

        <style>
            ::-webkit-scrollbar {
                width: 4px;
                height: 4px;
            }
            ::-webkit-scrollbar-thumb {
                background-color: transparent;
            }
            ::-webkit-scrollbar-thumb:hover {
                background-color: transparent;
            }
            ::-webkit-scrollbar-track {
                background-color: transparent;
            }
        </style>
        <div class="back"></div>
        <div class="chat-workspace" horizontal flex>
            <div class="chat-main" flex vertical>
                <button type="button" class="tasks-toggle-btn" ~if="showTasksToggle" :title="tasksToggleTitle" @tap="toggleTasksPanel($event)">
                    <oda-icon icon="carbon:task" :icon-size="16"></oda-icon>
                    <span>Задачи</span>
                    <span class="tasks-badge" ~if="tasksPanelCounts.total > 0" :has-active="tasksPanelCounts.active > 0">{{tasksPanelCounts.total}}</span>
                </button>
                <chat-ribbon id="ribbon" :$item
                    ~style="{ '--chat-sticky-top': showTasksToggle ? '46px' : '8px' }"
                    @ribbon-scroll="onRibbonScroll($event)"
                    @chat-item-expanded="onCardExpanded($event)"
                    @chat-reply="onMessageReply($event)"
                    @chat-edit="onMessageEdit($event)"
                    @chat-delete="onMessageDelete($event)"
                    @chat-scroll-to-message="onScrollToMessage($event)"
                    @chat-task-pin="onTaskPinChanged($event)"
                    @chat-retry-send="onRetrySend($event)"
                    @chat-dismiss-send="onDismissSend($event)"
                    @chat-escalation-reject="onEscalationReject($event)"></chat-ribbon>
                <div class="mover" vertical hidden>
                    <oda-button :hidden="$('#ribbon').scrollTop < 0" content shadow icon="icons:chevron-right:270" @tap="$('#ribbon').scrollTop = -($('#ribbon').scrollHeight)"></oda-button>
                    <oda-button :hidden="$('#ribbon').scrollTop > 0" content shadow icon="icons:chevron-right:90"  @tap="$('#ribbon').scrollTop = 0"></oda-button>
                </div>
                <div vertical shadow content :hidden="hasExpandedCard" class="chat-composer">
                    <oda-button class="down" ~if="!hasExpandedCard && showScrollDown" icon="carbon:arrow-down" :icon-size="18" title="К последнему" @tap="scrollToBottom"></oda-button>
                    <div class="composer-banner" ~if="replyTarget || editingTarget || escalationReject" horizontal>
                        <oda-icon :icon="escalationReject ? 'icons:warning' : (editingTarget ? 'icons:edit' : 'icons:reply')" :icon-size="16" class="banner-icon"></oda-icon>
                        <div class="banner-body" flex vertical>
                            <div class="banner-title">{{escalationReject ? 'Отклонение эскалации' : (editingTarget ? 'Редактирование сообщения' : ('Ответ для ' + (replyTarget.senderLabel || 'собеседника')))}}</div>
                            <div class="banner-text">{{escalationReject ? (escalationReject.title || 'Укажите причину — она будет передана инициатору') : (editingTarget ? editingTarget.content : replyTarget.previewText)}}</div>
                        </div>
                        <oda-button icon="icons:close" :icon-size="16" @tap="cancelComposerMode" title="Отменить"></oda-button>
                    </div>
                    <microchat-voice ~if="voiceOn"></microchat-voice>
                    <work-prompt-bar style="margin: 8px;" @tap="focusedItem = null"
                        ::value ::files :ai="isAIMode" :placeholder :pending="awaitTask"
                        ::model ::tts-mode :operation-classes="isForeignPrivate ? [] : operationClasses" :show-tts="!isForeignPrivate"
                        @ai-status-changed="onPromptBarAiStatus($event)"
                        @create-operation="onCreateOperation($event)"
                        @send="onBarSend" @stop="onBarStop" @clear="clear" @prompt-key="_onPromptKey"></work-prompt-bar>
                </div>
            </div>
            <oda-splitter ~if="tasksPanelOpen && !isMobileView" left ::width="tasksPanelWidth"></oda-splitter>
            <aside class="tasks-dock" ~if="tasksPanelOpen" vertical no-flex ~style="tasksDockStyle">
                <div class="tasks-dock-head">
                    <span>Задачи чата</span>
                    <div horizontal style="align-items:center; gap:4px;">
                        <oda-button icon="icons:close" :icon-size="16" title="Закрыть панель" @tap="tasksPanelOpen = false"></oda-button>
                    </div>
                </div>
                <div class="tasks-dock-body">
                    <div class="tasks-empty" ~if="tasksPanelCounts.total === 0">Нет активных, закреплённых или периодических задач</div>
                    <div ~if="tasksPanel.active.length">
                        <div class="tasks-sec-head"><span>Активные</span><span>{{tasksPanel.active.length}}</span></div>
                        <div class="tasks-list">
                            <div class="task-row" ~for="tasksPanel.active" @tap="_openPanelTask($for.item)">
                                <oda-icon :icon="_taskStatusIcon($for.item.status)" :icon-size="16" :style="{ color: _taskStatusColor($for.item.status), flexShrink: 0 }"></oda-icon>
                                <div class="task-row-main">
                                    <div class="task-row-title" :title="$for.item.title">{{$for.item.title}}</div>
                                    <div class="task-row-sub">{{_taskStatusLabel($for.item.status)}}</div>
                                </div>
                                <div class="task-row-acts">
                                    <oda-button icon="carbon:locate" :icon-size="14" title="Показать в ленте" @down.stop @tap.stop="_scrollToTaskInFeed($for.item)"></oda-button>
                                    <oda-button :icon="$for.item.pinned ? 'carbon:pin-filled' : 'carbon:pin'" :icon-size="15" :title="$for.item.pinned ? 'Открепить' : 'Закрепить'" @down.stop @tap.stop="_togglePanelPin($for.item)"></oda-button>
                                </div>
                            </div>
                        </div>
                    </div>
                    <div ~if="tasksPanel.pinned.length">
                        <div class="tasks-sec-head"><span>Закреплённые</span><span>{{tasksPanel.pinned.length}}</span></div>
                        <div class="tasks-list">
                            <div class="task-row" ~for="tasksPanel.pinned" @tap="_openPanelTask($for.item)">
                                <oda-icon :icon="_taskStatusIcon($for.item.status)" :icon-size="16" :style="{ color: _taskStatusColor($for.item.status), flexShrink: 0 }"></oda-icon>
                                <div class="task-row-main">
                                    <div class="task-row-title" :title="$for.item.title">{{$for.item.title}}</div>
                                    <div class="task-row-sub">{{_taskStatusLabel($for.item.status)}}</div>
                                </div>
                                <div class="task-row-acts">
                                    <oda-button icon="carbon:locate" :icon-size="14" title="Показать в ленте" @down.stop @tap.stop="_scrollToTaskInFeed($for.item)"></oda-button>
                                    <oda-button icon="carbon:pin-filled" :icon-size="15" title="Открепить задачу" style="color: var(--accent-color);" @down.stop @tap.stop="_togglePanelPin($for.item, false)"></oda-button>
                                </div>
                            </div>
                        </div>
                    </div>
                    <div ~if="tasksPanel.schedules.length">
                        <div class="tasks-sec-head"><span>Периодические</span><span>{{tasksPanel.schedules.length}}</span></div>
                        <div class="tasks-list">
                            <div class="task-row" ~for="tasksPanel.schedules" @tap="_openPanelSchedule($for.item)">
                                <oda-icon icon="carbon:recently-viewed" :icon-size="16" :style="{ color: $for.item.last_error ? 'var(--error-color)' : ($for.item.enabled ? 'var(--success-color)' : 'var(--muted-color)'), flexShrink: 0 }"></oda-icon>
                                <div class="task-row-main">
                                    <div class="task-row-title" :title="$for.item.label">{{$for.item.label}}</div>
                                    <div class="task-row-sub">{{_fmtScheduleSub($for.item)}}</div>
                                </div>
                            </div>
                        </div>
                    </div>
                </div>
            </aside>
        </div>
    `,
  get background() {
    return `linear-gradient(145deg, var(--info-background), var(--info-color))`;
  },
  get url() {
    if (this.$pdp.$handler) return this.$pdp.$handler.short + '/~/background.jpg';
  },
  files: [],
  hasExpandedCard: false,
  showScrollDown: false,
  tasksPanelOpen: false,
  tasksPanelReady: false,
  tasksPanelWidth: {
    $def: 310,
    $save: true
  },
  _tasksPanelData: null,
  get showTasksToggle() {
    return !this.hasExpandedCard && !this.tasksPanelOpen && this.tasksPanelReady && this.tasksPanelCounts.total > 0;
  },
  get isMobileView() {
    return Boolean(ODA.states?.mobileMode);
  },
  get tasksDockStyle() {
    return this.isMobileView ? {} : { width: Math.max(240, Number(this.tasksPanelWidth) || 310) + 'px' };
  },
  get tasksPanel() {
    const d = this._tasksPanelData || {};
    return {
      active: Array.isArray(d.active) ? d.active : [],
      pinned: Array.isArray(d.pinned) ? d.pinned : [],
      schedules: Array.isArray(d.schedules) ? d.schedules : [],
    };
  },
  get tasksPanelCounts() {
    const p = this.tasksPanel;
    const active = p.active.length;
    const pinned = p.pinned.length;
    const schedules = p.schedules.length;
    return { active, pinned, schedules, total: active + pinned + schedules };
  },
  get tasksToggleTitle() {
    const c = this.tasksPanelCounts;
    return `Задачи чата · Активных: ${c.active} · Закреплённых: ${c.pinned} · Периодических: ${c.schedules}`;
  },
  get pinnedTaskSet() {
    return new Set(Array.isArray(this._tasksPanelData?.pinnedPaths) ? this._tasksPanelData.pinnedPaths : []);
  },
  toggleTasksPanel(e) {
    e?.stopPropagation?.();
    this.tasksPanelOpen = !this.tasksPanelOpen;
    if (this.tasksPanelOpen)
      this._refreshTasksPanel();
  },
  async _refreshTasksPanel(item = this.$item) {
    if (!item?.fetch) return;
    const seq = (this._tasksPanelReqSeq = (this._tasksPanelReqSeq || 0) + 1);
    try {
      const res = await item.fetch('chat_tasks_panel', {});
      if (seq !== this._tasksPanelReqSeq) return;
      if (this.$item && this.$item !== item) return;
      if (res && typeof res === 'object') {
        const active = Array.isArray(res.active) ? res.active.length : 0;
        const pinned = Array.isArray(res.pinned) ? res.pinned.length : 0;
        const schedules = Array.isArray(res.schedules) ? res.schedules.length : 0;
        const total = active + pinned + schedules;
        this._tasksPanelData = res;
        this.tasksPanelReady = true;
        this.invalidate?.('tasksPanel', 'tasksPanelCounts', 'tasksToggleTitle', 'pinnedTaskSet');
        if (this.tasksPanelOpen && total === 0)
          this.tasksPanelOpen = false;
      }
    }
    catch { /* панель задач опциональна */ }
  },
  onTaskPinChanged() {
    this._refreshTasksPanel();
  },
  async _togglePanelPin(t, forcePinned) {
    const item = this.$item;
    if (!item?.fetch || !t?.path) return;
    const nextPinned = forcePinned !== undefined ? Boolean(forcePinned) : !t.pinned;
    try {
      await item.fetch('chat_task_pin', {}, JSON.stringify({ taskPath: t.path, pinned: nextPinned, title: t.title || '' }));
      await this._refreshTasksPanel();
    }
    catch (err) {
      ODA.showMessage?.('Не удалось обновить закрепление: ' + (err?.message || err));
    }
  },
  async _openPanelTask(t) {
    if (!t?.path || typeof WORK?.get_item !== 'function') return;
    const file = await WORK.get_item(t.path).catch(() => null);
    const resolved = Array.isArray(file) ? file.at(-1) : file;
    if (!resolved) {
      ODA.showMessage?.('Задача не найдена: ' + t.path);
      return;
    }
    await openInExplorerTab(resolved);
  },
  _scrollToTaskInFeed(t) {
    const tp = String(t?.path || '').trim();
    const key = taskKeyOf(tp);
    if (!key) return;
    const ribbon = this.$('#ribbon');
    if (!ribbon) return;
    for (const dayEl of ribbon.$$('chat-day') || []) {
      const card = [...(dayEl.$$('chat-item') || [])].find(ci => taskKeyOf(ci.taskPathKey || ci.$item?.path || ci.$item?.id) === key);
      if (card) {
        card.scrollIntoView({ behavior: 'smooth', block: 'center' });
        return;
      }
    }
    this._openPanelTask(t);
  },
  async _openPanelSchedule(s) {
    if (s?.task && typeof WORK?.get_item === 'function') {
      const file = await WORK.get_item(s.task).catch(() => null);
      const resolved = Array.isArray(file) ? file.at(-1) : file;
      if (resolved) {
        await openInExplorerTab(resolved);
        return;
      }
    }
    const exec = window.top?.execute || window.execute;
    if (typeof exec === 'function' && this.$item)
      await exec(this.$item, { view: 'system/agent/rules' });
  },
  _taskStatusIcon(status) {
    if (status === 'running') return 'spinners:3-dots-bounce';
    if (status === 'waiting') return 'carbon:help';
    if (status === 'needs_review' || status === 'error' || status === 'limit') return 'carbon:warning';
    if (status === 'stopped' || status === 'interrupted') return 'carbon:pause';
    return 'carbon:checkmark';
  },
  _taskStatusColor(status) {
    if (status === 'running') return 'var(--accent-color)';
    if (status === 'waiting') return 'var(--warning-color)';
    if (status === 'needs_review' || status === 'error' || status === 'limit') return 'var(--error-color)';
    return 'var(--success-color)';
  },
  _taskStatusLabel(status) {
    if (status === 'running') return 'Выполняется';
    if (status === 'waiting') return 'Ждёт ответа';
    if (status === 'needs_review') return 'Нужна проверка';
    if (status === 'stopped' || status === 'interrupted') return 'Остановлена';
    if (status === 'error') return 'Ошибка';
    if (status === 'limit') return 'Лимит шагов';
    return 'Готово';
  },
  _fmtScheduleSub(s) {
    if (!s?.enabled) return 'На паузе';
    if (s?.last_error) return 'Ошибка запуска';
    const r = s?.rule || {};
    let desc = '';
    if (r.every) desc = `каждые ${r.every} мин`;
    else if (r.at) desc = `в ${r.at}`;
    else if (r.once) desc = 'разовая';
    else desc = 'по расписанию';
    if (s.next > 0) {
      const d = new Date(s.next);
      if (!isNaN(d)) {
        const hh = String(d.getHours()).padStart(2, '0');
        const mm = String(d.getMinutes()).padStart(2, '0');
        const dd = String(d.getDate()).padStart(2, '0');
        const mo = String(d.getMonth() + 1).padStart(2, '0');
        desc += ` · след. ${dd}.${mo} ${hh}:${mm}`;
      }
    }
    return desc;
  },
  onCardExpanded(e) {
    const detail = e?.detail || {};
    this._expandedCards ??= new Set();
    if (detail.card) {
      if (detail.expanded) this._expandedCards.add(detail.card);else this._expandedCards.delete(detail.card);
      for (const c of [...this._expandedCards]) {
        if (!c.isConnected || !c.expanded) this._expandedCards.delete(c);
      }
      this.hasExpandedCard = this._expandedCards.size > 0;
    } else {
      this.hasExpandedCard = Boolean(detail.expanded);
    }
  },
  onRibbonScroll(e) {
    this.showScrollDown = Boolean(e?.detail?.scrolledUp);
  },
  scrollToBottom() {
    const rib = this.$('#ribbon');
    if (!rib) return;
    rib._scrollDown = true;
    rMemo(rib).scrolledUp = false;
    this.showScrollDown = false;
    rib.scrollTo({ top: 0, behavior: 'smooth' });
  },
  get isForeignPrivate() {
    return Boolean(this.$pdp?.isPrivate && this.$pdp?.$item?.id && WORK?.uid && this.$pdp.$item.id !== WORK.uid);
  },
  get placeholder() {
    if (this.escalationReject)
      return 'Причина отклонения…';
    if (this.editingTarget)
      return 'Редактировать сообщение ...';
    if (this.isForeignPrivate) {
      const lbl = this.$pdp.$item?.DATA?.label || this.$pdp.$item?.label || 'пользователя';
      return 'Сообщение для ' + lbl + ' ...';
    }
    return 'Новая задача для ИИ ...';
  },
  get isAIMode() {
    return !this.isForeignPrivate;
  },
  get operationClasses() {
    return this.$pdp?.operationClasses || [];
  },
  async onCreateOperation(e) {
    const d = e?.detail?.value ?? e?.detail ?? {};
    const path = d.path || d;
    if (!path || typeof path !== 'string') return;
    const clsItem = await WORK.get_item(path).catch(() => null);
    if (!clsItem) return;
    const unit = this.$pdp?.$item?.short || this.$pdp?.$item?.path || '';
    const title = clsItem.DATA?.label || clsItem.label || clsItem.id || path.split('/').pop() || 'Операция';
    const fmtNew = globalThis.__workClassPicker?.formatNewObjectLabel || globalThis.WORK?.formatNewObjectLabel;
    const newLabel = typeof fmtNew === 'function' ? fmtNew(title) : `Новое ${title.toLowerCase()}`;
    const nav = {
      view: 'objects/object',
      create: true,
      unit,
      label: newLabel
    };
    if (window.top && window.top !== window && typeof window.top.execute === 'function') {
      await window.top.execute(clsItem, nav);
      return;
    }
    let formHost = null;
    for (let p = this; p; p = p.parentElement || p.domHost || p.getRootNode?.()?.host) {
      if (typeof p.openInForm === 'function') {
        formHost = p;
        break;
      }
    }
    if (!formHost) {
      const pf = document.querySelector?.('pages-form');
      formHost = pf?.$?.('work-form') || pf || document.querySelector?.('work-form');
    }
    if (formHost && typeof formHost.openInForm === 'function') {
      await formHost.openInForm(clsItem, nav);
    } else if (typeof window.top?.execute === 'function') {
      window.top.execute(clsItem, nav);
    }
  },
  model: {
    $def: '',
    set(n) {
      if (!n) return;
      setUserPreferredModel(n);
    }
  },
  get $saveKey() {
    return this.$item?.short;
  },
  get modelItem() {
    return this.model ? WORK.get_item(this.model) : null;
  },
  clear(e) {
    this.value = '';
    this.files = [];
    this.$pdp.replyTarget = null;
    this.editingTarget = null;
    if (this.escalationReject) {
      this.escalationReject.cancel?.();
      this.escalationReject = null;
    }
    this.$pdp.files = [];
    this.$('#ribbon').lastIdxHistory = -1;
    this.focusInput();
  },
  editingTarget: null,
  /** Режим ввода причины отклонения эскалации (§6): карточка в ленте передала submit/cancel. */
  escalationReject: null,
  cancelComposerMode() {
    const wasEdit = Boolean(this.editingTarget);
    const esc = this.escalationReject;
    this.editingTarget = null;
    this.escalationReject = null;
    this.$pdp.replyTarget = null;
    if (wasEdit || esc)
      this.value = '';
    esc?.cancel?.();
    this.focusInput();
  },
  /** Карточка эскалации просит причину отклонения: композер переключается в режим причины (одно поле ввода). */
  onEscalationReject(e) {
    const d = e?.detail;
    if (!d?.dedupKey || typeof d.submit !== 'function')
      return;
    e.preventDefault(); // сигнал карточке: панель ввода приняла режим причины
    this.editingTarget = null;
    this.$pdp.replyTarget = null;
    this.escalationReject = d;
    this.value = '';
    // раскрытая карточка прячет композер — сворачиваем, чтобы поле причины было видно
    for (const c of [...(this._expandedCards || [])]) {
      if (c?.isConnected)
        c.expanded = false;
    }
    this.focusInput();
  },
  onMessageReply(e) {
    const d = e?.detail;
    const cm = d?.message;
    if (!cm?.id) return;
    this.editingTarget = null;
    const previewText = String(d.content || '').trim() || (d.attachments?.length ? `Вложение (${d.attachments.length})` : 'Сообщение');
    this.$pdp.replyTarget = {
      id: Number(cm.id),
      sender: cm.sender || d.senderId || '',
      senderLabel: d.senderLabel || cm.sender || 'Собеседник',
      kind: cm.kind || 'text',
      content: previewText,
      previewText,
      attachmentsCount: Array.isArray(d.attachments) ? d.attachments.length : (cm.attachments?.length || 0),
    };
    this.focusInput();
  },
  onMessageEdit(e) {
    const d = e?.detail;
    const cm = d?.message;
    if (!cm?.id) return;
    this.$pdp.replyTarget = null;
    this.editingTarget = {
      id: Number(cm.id),
      threadId: cm.threadId || this.$('#ribbon')?._threadId || '',
      content: String(d.content ?? cm.content ?? ''),
    };
    this.value = this.editingTarget.content;
    this.focusInput();
  },
  async onMessageDelete(e) {
    const d = e?.detail;
    const cm = d?.message;
    const threadId = cm?.threadId || this.$('#ribbon')?._threadId || '';
    const ribbon = this.$('#ribbon');
    if (!cm?.id) return;
    if (cm.meta?.pending || cm.meta?.sendError) {
      ribbon?.removeOptimisticByNonce?.(cm.meta?.clientNonce);
      return;
    }
    if (!threadId || !this.$item?.fetch) return;
    if (typeof WORK?.showConfirm === 'function') {
      try {
        await WORK.showConfirm('Удалить это сообщение?');
      } catch {
        return;
      }
    }
    try {
      await this.$item.fetch('chat_delete', {}, JSON.stringify({ threadId, messageId: Number(cm.id) }));
      ribbon?.applyDeletedMessage?.(Number(cm.id));
    } catch (err) {
      ODA.showMessage?.('Не удалось удалить: ' + (err?.message || err));
    }
  },
  onScrollToMessage(e) {
    const msgId = Number(e?.detail?.messageId);
    if (!msgId) return;
    this.$('#ribbon')?.scrollToMessage?.(msgId);
  },
  async onRetrySend(e) {
    const d = e?.detail;
    const cm = d?.message;
    const nonce = cm?.meta?.clientNonce;
    const retryDraft = cm?.meta?.retryDraft;
    if (!nonce || !retryDraft) return;
    this.$('#ribbon')?.removeOptimisticByNonce?.(nonce);
    this.value = retryDraft.value || '';
    this.files = retryDraft.files || [];
    this.$pdp.replyTarget = retryDraft.reply || null;
    await this.send();
  },
  onDismissSend(e) {
    const nonce = e?.detail?.message?.meta?.clientNonce;
    if (nonce) this.$('#ribbon')?.removeOptimisticByNonce?.(nonce);
  },
  $public: {
    showDatePanel: {
      $def: false,
      $save: true
    }
  },
  onBarSend(e) {
    if (this.skillSelectMode) {
      this.value = '@' + this.$('skill-tree').focusedItem.name;
      this.$('skill-tree').executed = true;
      return;
    }
    this.send();
  },
  onBarStop() {
    // Пока send в полёте — стоп не снимает ожидание карточки: это может быть
    // второй клик по send, а не осознанный отказ от ожидания.
    if (this._sending) return;
    this.awaitTask = false;
    this._awaitingLogExpand = false;
  },
  async _onPromptKey(e) {
    e = e?.detail instanceof Event ? e.detail : e;
    if (e.keyCode === 38 || e.code === 'ArrowUp') {
      this.value = await this.$('chat-ribbon').getFromHistory(this.value, -1);
      this.$('work-prompt-bar')?.selectInput();
    } else if (e.keyCode === 40 || e.code === 'ArrowDown') {
      this.value = await this.$('chat-ribbon').getFromHistory(this.value, 1);
      this.$('work-prompt-bar')?.selectInput();
    }
  },
  value: {
    $def: ''
  },
  replyTarget: {
    $der: null,
    set(n) {
      this.focusInput();
    }
  },
  attached() {
    this.async(() => {
      this.focusInput();
    }, 100);
    this.$pdp?._hydrateModel?.();
    this._geo();
    this._bindChatSocket();
    this._bindTaskMoved();
    this._refreshTasksPanel();
    if (!this._isWsConnected())
      this._startFallbackPoll();
  },
  detached() {
    this._stopFallbackPoll();
    if (this._onWsConnect && globalThis.WORK?.wsEvents) {
      globalThis.WORK.wsEvents.removeEventListener('ws:connect', this._onWsConnect);
      this._onWsConnect = null;
    }
    if (this._onWsClose && globalThis.WORK?.wsEvents) {
      globalThis.WORK.wsEvents.removeEventListener('ws:close', this._onWsClose);
      this._onWsClose = null;
    }
    if (this._onWsFeedAppended && globalThis.WORK?.chatEvents) {
      globalThis.WORK.chatEvents.removeEventListener('feed:appended', this._onWsFeedAppended);
      this._onWsFeedAppended = null;
    }
    if (this._onWsChatMsg && globalThis.WORK?.chatEvents) {
      globalThis.WORK.chatEvents.removeEventListener('chat:message', this._onWsChatMsg);
      globalThis.WORK.chatEvents.removeEventListener('chat:edit', this._onWsChatMsg);
      globalThis.WORK.chatEvents.removeEventListener('chat:delete', this._onWsChatMsg);
      globalThis.WORK.chatEvents.removeEventListener('chat:action', this._onWsChatMsg);
      globalThis.WORK.chatEvents.removeEventListener('chat:read', this._onWsChatMsg);
      globalThis.WORK.chatEvents.removeEventListener('chat:task_pins', this._onWsPanelSync);
      globalThis.WORK.chatEvents.removeEventListener('task.state', this._onWsPanelSync);
      globalThis.WORK.chatEvents.removeEventListener('task.title', this._onWsPanelSync);
      globalThis.WORK.chatEvents.removeEventListener('node.deleted', this._onWsPanelSync);
      globalThis.WORK.chatEvents.removeEventListener('task.moved', this._onWsTaskMoved);
      this._onWsChatMsg = null;
      this._onWsPanelSync = null;
      this._onWsTaskMoved = null;
    }
    if (this._onLocalTaskMoved) {
      this.removeEventListener('work-task-moved', this._onLocalTaskMoved);
      this._onLocalTaskMoved = null;
    }
    if (this._voice && this._voiceLevelFn) {
      this._voice.removeEventListener?.('level', this._voiceLevelFn);
      this._voiceLevelFn = null;
    }
    if (this._voice && this._voiceSpeechLevelFn) {
      this._voice.removeEventListener?.('speechlevel', this._voiceSpeechLevelFn);
      this._voiceSpeechLevelFn = null;
    }
  },
  _isWsConnected() {
    return Boolean(globalThis.WORK?.connected || globalThis.WORK?._ws?.readyState === 1);
  },
  _startFallbackPoll() {
    if (this._isWsConnected()) {
      this._stopFallbackPoll();
      return;
    }
    if (this._fallbackPollActive || (typeof globalThis.WORK?.fetch !== 'function' && typeof this.$item?.fetch !== 'function'))
      return;
    // Адаптивный опрос при мёртвом WS: без новых данных интервал растёт 7→15→30 с,
    // при новых данных или reconnect — сброс к 7 с. Меньше запросов/перерисовок в простое.
    this._fallbackPollActive = true;
    this._fallbackPollDelay = FALLBACK_POLL_BASE_MS;
    this._fallbackPollEmpty = 0;
    // Поколение цикла: если во время await опроса случится stop+start (ws:connect→ws:close),
    // старый тик сверит поколение и не запланирует второй таймер (без дублей).
    const epoch = (this._fallbackPollEpoch = (this._fallbackPollEpoch || 0) + 1);
    const tick = async () => {
      if (!this._fallbackPollActive || this._fallbackPollEpoch !== epoch) return;
      if (this._isWsConnected()) {
        this._stopFallbackPoll();
        return;
      }
      if (typeof document !== 'undefined' && document.hidden) {
        this._fallbackPollTimer = setTimeout(tick, this._fallbackPollDelay);
        return;
      }
      let hadData = false;
      try { hadData = await this.$('#ribbon')?.pollDelta?.(); } catch { /* ignore */ }
      if (!this._fallbackPollActive || this._fallbackPollEpoch !== epoch) return;
      this._fallbackPollDelay = this._fallbackPollNextDelay(hadData);
      this._fallbackPollTimer = setTimeout(tick, this._fallbackPollDelay);
    };
    this._fallbackPollTimer = setTimeout(tick, this._fallbackPollDelay);
  },
  _fallbackPollNextDelay(hadData) {
    if (hadData) {
      this._fallbackPollEmpty = 0;
      return FALLBACK_POLL_BASE_MS;
    }
    this._fallbackPollEmpty = (this._fallbackPollEmpty || 0) + 1;
    return this._fallbackPollEmpty >= 8 ? FALLBACK_POLL_MAX_MS : this._fallbackPollEmpty >= 4 ? FALLBACK_POLL_MID_MS : FALLBACK_POLL_BASE_MS;
  },
  _stopFallbackPoll() {
    this._fallbackPollActive = false;
    if (this._fallbackPollTimer) {
      clearTimeout(this._fallbackPollTimer);
      this._fallbackPollTimer = 0;
    }
    this._fallbackPollDelay = FALLBACK_POLL_BASE_MS;
    this._fallbackPollEmpty = 0;
  },
  _bindTaskMoved() {
    if (!this._onLocalTaskMoved) {
      this._onLocalTaskMoved = ev => this._handleTaskMoved(ev?.detail, {
        navigate: true
      });
      this.addEventListener('work-task-moved', this._onLocalTaskMoved);
    }
    if (!this._onWsTaskMoved) {
      globalThis.WORK.chatEvents ??= new EventTarget();
      this._onWsTaskMoved = ev => this._handleTaskMoved(ev?.detail, {
        navigate: false
      });
      globalThis.WORK.chatEvents.addEventListener('task.moved', this._onWsTaskMoved);
    }
  },
  async _handleTaskMoved(moved, {
    navigate = false
  } = {}) {
    if (!moved?.newPath) return;
    const oldPath = String(moved.oldPath || '');
    const key = oldPath + '->' + moved.newPath;
    const oldKey = taskKeyOf(oldPath);
    const ribbon = this.$('#ribbon');
    const curPath = String(this.$item?.path || '/').replace(/\/+$/, '') || '/';
    const isSourceChat = Boolean(oldPath && (oldPath === curPath || oldPath.startsWith((curPath === '/' ? '' : curPath) + '/')));
    if (isSourceChat || navigate) {
      if (moved.mode === 'move' && oldKey && ribbon) {
        for (const d of ribbon.$$('chat-day') || []) {
          d._adopted?.delete?.(oldKey);
          if (Array.isArray(d.logItems)) d.logItems = d.logItems.filter(it => !d._isMatchingTaskItem?.(it, oldKey));
        }
      }
      await ribbon?.refreshFeed?.();
    }
    if (!navigate || this._navigatedMoveKey === key) return;
    this._navigatedMoveKey = key;
    const targetNodePath = String(moved.targetNodePath || '/').trim() || '/';
    let targetItem = null;
    try {
      targetItem = targetNodePath === '/' ? globalThis.WORK : await globalThis.WORK.get_item(targetNodePath);
      if (Array.isArray(targetItem)) targetItem = targetItem[targetItem.length - 1] || null;
    } catch {
      targetItem = null;
    }
    if (!targetItem) return;
    const nav = {
      view: 'chat',
      openTaskPath: moved.newPath
    };
    if (window.top && window.top !== window && typeof window.top.execute === 'function') {
      await window.top.execute(targetItem, nav);
      return;
    }
    let formHost = null;
    for (let p = this; p; p = p.parentElement || p.domHost || p.getRootNode?.()?.host) {
      if (typeof p.openInForm === 'function') {
        formHost = p;
        break;
      }
    }
    if (!formHost) {
      const pf = document.querySelector?.('pages-form');
      formHost = pf?.$?.('work-form') || pf || document.querySelector?.('work-form');
    }
    if (formHost && typeof formHost.openInForm === 'function') await formHost.openInForm(targetItem, nav);else if (typeof window.execute === 'function') await window.execute(targetItem, nav);
  },
  async openMovedTask(path) {
    if (!path) return;
    const ribbon = this.$('#ribbon');
    if (!ribbon) return;
    await ribbon.refreshDates?.(true);
    await this._openCreated(path);
  },
  _matchesChatEvent(d) {
    const cur = this.$item;
    if (!d || !cur) return false;
    const curPath = String(cur.path || '/').replace(/\/+$/, '') || '/';
    if (d.kind === 'twin')
      return d.nodePath === curPath;
    if (d.kind === 'dm' && this.$pdp?.isPrivate) {
      const ribId = this.$('#ribbon')?._threadId;
      if (ribId && d.threadId)
        return d.threadId === ribId;
      if (d.threadId && String(d.threadId).startsWith('dm:')) {
        const parts = String(d.threadId).slice(3).split('|');
        if (parts.length === 2) {
          if (cur.id === WORK.uid)
            return parts[0] === WORK.uid && parts[1] === WORK.uid;
          return parts.includes(cur.id) && parts.includes(WORK.uid);
        }
      }
      return d.message?.sender === cur.id || d.message?.sender === WORK.uid;
    }
    return Boolean(d.threadId && this.$('#ribbon')?._threadId === d.threadId);
  },
  _bindChatSocket() {
    if (!this._onWsConnect) {
      globalThis.WORK.wsEvents ??= new EventTarget();
      this._onWsConnect = () => {
        this._stopFallbackPoll();
        this.$('#ribbon')?.pollDelta?.();
      };
      this._onWsClose = () => {
        this._startFallbackPoll();
      };
      globalThis.WORK.wsEvents.addEventListener('ws:connect', this._onWsConnect);
      globalThis.WORK.wsEvents.addEventListener('ws:close', this._onWsClose);
    }
    globalThis.WORK.chatEvents ??= new EventTarget();
    if (!this._onWsPanelSync) {
      this._onWsPanelSync = (ev) => {
        const d = ev?.detail || {};
        const curPath = String(this.$item?.short || this.$item?.path || '/').replace(/\/+$/, '') || '/';
        const np = String(d.nodePath || '').replace(/\/+$/, '');
        if (np && np !== curPath) {
          const evPath = String(d.path || d.taskPath || '').trim();
          const inList = evPath && [...(this.tasksPanel?.active || []), ...(this.tasksPanel?.pinned || [])]
            .some(t => t?.path === evPath || (t?.path && evPath.endsWith('/' + t.path.split('/').pop())));
          if (!inList && !(curPath.startsWith(np + '/') && evPath))
            return;
        }
        this.debounce?.('tasks-panel-sync', () => this._refreshTasksPanel(), 180);
      };
      globalThis.WORK.chatEvents.addEventListener('chat:task_pins', this._onWsPanelSync);
      globalThis.WORK.chatEvents.addEventListener('task.state', this._onWsPanelSync);
      globalThis.WORK.chatEvents.addEventListener('task.title', this._onWsPanelSync);
      globalThis.WORK.chatEvents.addEventListener('node.deleted', this._onWsPanelSync);
    }
    if (!this._onWsFeedAppended) {
      this._onWsFeedAppended = (ev) => {
        const d = ev?.detail || {};
        const curPath = String(this.$item?.short || this.$item?.path || '/').replace(/\/+$/, '') || '/';
        const np = String(d.nodePath || '').replace(/\/+$/, '') || '/';
        if (np !== curPath)
          return;
        this.debounce?.('feed-appended', () => this.$('#ribbon')?.refreshFeed?.(), 180);
      };
      globalThis.WORK.chatEvents.addEventListener('feed:appended', this._onWsFeedAppended);
    }
    if (this._onWsChatMsg) return;
    this._onWsChatMsg = ev => {
      const d = ev?.detail;
      const cur = this.$item;
      if (!d || !cur || !this._matchesChatEvent(d)) return;
      const ribbon = this.$('#ribbon');
      const curPath = String(cur.path || '/').replace(/\/+$/, '') || '/';
      if (ev.type === 'chat:read') {
        if (d.uid && d.uid !== WORK.uid && d.lastReadId != null)
          ribbon?.applyPeerRead?.(d.lastReadId);
        return;
      }
      if (ev.type === 'chat:delete') {
        if (d.messageId != null)
          ribbon?.applyDeletedMessage?.(d.messageId);
        return;
      }
      if (ev.type === 'chat:edit' || ev.type === 'chat:action') {
        if (d.message)
          ribbon?.applyUpdatedMessage?.(d.message);
        else
          ribbon?.refreshFeed?.();
        return;
      }
      if (ev.type === 'chat:message') {
        if (d.message)
          ribbon?.applyIncomingMessage?.(d.message, d.threadId);
        else
          ribbon?.refreshFeed?.();
        if (d.threadId && d.message?.sender !== WORK.uid) {
          cur.fetch?.('chat_mark_read', {
            threadId: d.threadId
          })?.then?.(res => WORK.applyChatReadLocal?.(res || {
            threadId: d.threadId,
            kind: d.kind,
            nodePath: curPath,
            peerId: (cur.isUser || cur.DATA?.isUser) ? cur.id : ''
          }))?.catch?.(() => {});
        }
      }
    };
    globalThis.WORK.chatEvents.addEventListener('chat:message', this._onWsChatMsg);
    globalThis.WORK.chatEvents.addEventListener('chat:edit', this._onWsChatMsg);
    globalThis.WORK.chatEvents.addEventListener('chat:delete', this._onWsChatMsg);
    globalThis.WORK.chatEvents.addEventListener('chat:action', this._onWsChatMsg);
    globalThis.WORK.chatEvents.addEventListener('chat:read', this._onWsChatMsg);
  },
  focusInput() {
    this.$('work-prompt-bar')?.focusInput();
  },
  focusedItem: null,
  feedMode: 'dialog',
  showParticipants: false,
  _canLocalFeed: false,
  get participantsList() {
    return Array.isArray(this.$pdp?.deptUsers) ? this.$pdp.deptUsers : [];
  },
  get participantsCount() {
    return this.participantsList.length;
  },
  toggleParticipants() {
    this.showParticipants = !this.showParticipants;
  },
  openParticipant(u) {
    if (!u?.id || typeof window?.execute !== 'function') return;
    this.showParticipants = false;
    window.execute(u);
  },
  get showFeedModeToggle() {
    return false;
  },
  async _refreshCanLocalFeed(item = this.$item) {
    if (!item || item.isUser || item.DATA?.isUser) {
      this._canLocalFeed = false;
      return;
    }
    if (globalThis.WORK?.DEV_MODE) {
      this._canLocalFeed = true;
      return;
    }
    const key = (item.path || '') + '|' + (item.id || '');
    try {
      const cached = item.myRoles;
      const roles = await Promise.resolve(cached !== undefined ? cached : item.fetch?.('roles')).catch(() => []);
      const curKey = (this.$item?.path || '') + '|' + (this.$item?.id || '');
      if (curKey !== key) return;
      this._canLocalFeed = Array.isArray(roles) && roles.includes('BOSS');
    } catch {
      const curKey = (this.$item?.path || '') + '|' + (this.$item?.id || '');
      if (curKey === key) this._canLocalFeed = false;
    }
  },
  auditThreads: [],
  auditSelectedId: '',
  auditMessages: [],
  setFeedMode(mode) {
    const next = (mode === 'local' || mode === 'audit') && this.showFeedModeToggle ? mode : 'dialog';
    if (this.feedMode === next) return;
    this.feedMode = next;
    if (next === 'audit') {
      this.loadAuditThreads();
      return;
    }
    this.$('#ribbon')?.refreshFeed?.();
  },
  async loadAuditThreads() {
    if (!this.$item?.fetch) return;
    try {
      const list = await this.$item.fetch('chat_threads_list', {
        mode: 'audit'
      });
      const raw = Array.isArray(list) ? list : [];
      const uids = [...new Set(raw.flatMap(t => (t.participants || []).map(p => p.uid)).filter(Boolean))];
      const users = uids.length && typeof WORK.usersByIds === 'function' ? await WORK.usersByIds(uids).catch(() => []) : [];
      const nameMap = Object.fromEntries((users || []).filter(Boolean).map(u => [u.id, u.label || u.DATA?.label || u.id]));
      this.auditThreads = raw.map(t => {
        const peer = (t.participants || []).find(p => p.uid !== '$twin') || t.participants?.[0];
        const roleHint = peer?.role === 'client' ? ' (Клиент)' : '';
        return {
          ...t,
          peerLabel: (nameMap[peer?.uid] || peer?.uid || t.title || t.id) + roleHint
        };
      });
      if (this.auditThreads.length && !this.auditSelectedId) await this.openAuditThread(this.auditThreads[0]);
    } catch {
      this.auditThreads = [];
    }
  },
  async openAuditThread(thread) {
    if (!thread?.id || !this.$item?.fetch) return;
    this.auditSelectedId = thread.id;
    try {
      const res = await this.$item.fetch('chat_messages_list', {
        threadId: thread.id,
        limit: 100
      });
      this.auditMessages = Array.isArray(res?.messages) ? res.messages : [];
    } catch {
      this.auditMessages = [];
    }
  },
  async resolveApprovalMsg(msg, action) {
    if (!msg?.id || !this.auditSelectedId || !this.$item?.fetch) return;
    try {
      await this.$item.fetch('chat_action', {
        threadId: this.auditSelectedId,
        messageId: msg.id,
        action
      });
      await this.openAuditThread({
        id: this.auditSelectedId
      });
    } catch {/* ignore */}
  },
  async _ownCabinet() {
    const uid = globalThis.WORK?.uid;
    if (!uid || typeof globalThis.WORK?.get_item !== 'function') return null;
    return globalThis.WORK.get_item('/USERS//' + uid).catch(() => null);
  },
  _isAccessError(err) {
    return /доступ запрещ|forbidden|\b403\b/i.test(String(err?.message || err || ''));
  },
  async _runWithCabinetFallback(fn) {
    const primary = this.$pdp?.$item || this.$item;
    try {
      return {
        target: primary,
        result: await fn(primary)
      };
    }
    catch (err) {
      if (this.feedMode !== 'dialog' || primary?.DATA?.isUser || !this._isAccessError(err))
        throw err;
      const cab = await this._ownCabinet();
      if (!cab)
        throw err;
      return {
        target: cab,
        result: await fn(cab)
      };
    }
  },
  $item: {
    $def: null,
    set(n) {
      const changed = Boolean(this._prevItem && this._prevItem !== n);
      const first = !this._prevItem;
      this._prevItem = n;
      this.feedMode = 'dialog';
      this._canLocalFeed = false;
      this._refreshCanLocalFeed(n);
      if (changed) {
        this.$('#ribbon')?.refreshFeed?.();
        this.tasksPanelReady = false;
        this._tasksPanelData = null;
        this.tasksPanelOpen = false;
        this.invalidate?.('tasksPanel', 'tasksPanelCounts', 'tasksToggleTitle', 'pinnedTaskSet');
      }
      if (n && (first || changed)) this._refreshTasksPanel(n);
    }
  },
  taskItem: null,
  data: null,
  streams: {},
  status: 'idle',
  __microchatShell: true,
  voiceOn: {
    $def: false,
    set(v) {
      this.async(() => {
        const bar = this.$('work-prompt-bar');
        if (this._voice && this._voiceLevelFn) {
          this._voice.removeEventListener?.('level', this._voiceLevelFn);
          this._voiceLevelFn = null;
        }
        if (this._voice && this._voiceSpeechLevelFn) {
          this._voice.removeEventListener?.('speechlevel', this._voiceSpeechLevelFn);
          this._voiceSpeechLevelFn = null;
        }
        if (!v || !this._voice) {
          bar?.setDialogLevel?.(0);
          return;
        }
        this._voiceLevelFn = e => {
          if (this._voice?.state !== 'speaking') bar?.setDialogLevel?.(e.detail);
        };
        this._voiceSpeechLevelFn = e => {
          if (this._voice?.state === 'speaking') bar?.setDialogLevel?.(e.detail);
        };
        this._voice.addEventListener('level', this._voiceLevelFn);
        this._voice.addEventListener('speechlevel', this._voiceSpeechLevelFn);
      });
    }
  },
  get canVoice() {
    return !!(navigator.mediaDevices?.getUserMedia || window.SpeechRecognition || window.webkitSpeechRecognition);
  },
  toast(msg) {
    ODA.showMessage?.(String(msg || ''));
  },
  async toggleVoice(on) {
    const want = typeof on === 'boolean' ? on : !this.voiceOn;
    if (!want) {
      this._voice?.disable();
      this.voiceOn = false;
      return;
    }
    await Promise.all([import('/$server/$folder/$file/$task/handlers/pages/form/file/$handler/ui/voice-ui.js'), import('/$server/$folder/$file/$task/handlers/pages/form/file/$handler/ui/voice.js').then(m => {
      this._VoiceController = m.VoiceController;
    })]);
    if (!this._VoiceController) return;
    this._voice ??= new this._VoiceController(this);
    this.voiceOn = await this._voice.enable();
  },
  async sendVoiceText(text, {
    voice = true,
    interrupt = true,
    spokenText,
    dialog = 'auto'
  } = {}) {
    text = String(text ?? '').trim();
    if (!text) return;
    if (this.taskItem) {
      let tz = '';
      try {
        tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
      } catch {/* ignore */}
      const geo = await Promise.race([Promise.resolve(this._geo?.()).catch(() => null), new Promise(r => setTimeout(() => r(this._geoFix || null), 150))]);
      const location = geo && geo.lat != null && geo.lon != null ? {
        lat: geo.lat,
        lon: geo.lon,
        ...(tz ? {
          tz
        } : {})
      } : tz ? {
        tz
      } : null;
      const payload = JSON.stringify({
        prompt: text,
        attachments: [],
        ...(location ? {
          location,
          ...(tz ? {
            tz
          } : {})
        } : {}),
        ...(voice ? {
          voice: true
        } : {}),
        ...(interrupt ? {
          interrupt: true
        } : {}),
        ...(spokenText !== undefined ? {
          spokenText
        } : {}),
        ...(dialog ? {
          dialog
        } : {})
      });
      await this.taskItem.fetch('prompt', {}, payload);
      return;
    }
    await this._createTask({
      text,
      files: [],
      draft: {
        value: '',
        files: [],
        reply: null
      },
      voice: true,
      dialog
    });
  },
  awaitTask: false,
  ttsMode: {
    $def: 'off',
    $save: true
  },
  async send() {
    // Один send за раз: повторные Enter/клики игнорируются, иначе каждый клик создаст свою задачу-дубликат.
    if (this._sending) return;
    const ribbon = this.$('#ribbon');
    // Режим причины отклонения эскалации: текст — причина, уходит решением reject, а не новой задачей.
    if (this.escalationReject) {
      const reason = String(this.value ?? '').trim();
      if (!reason) return; // причина обязательна — пустая отправка не закрывает режим
      const esc = this.escalationReject;
      this._sending = true;
      try {
        const ok = await esc.submit(reason);
        if (ok !== false) {
          this.escalationReject = null;
          this.value = '';
          this.files = [];
          this.$pdp.files = [];
        }
      } finally {
        this._sending = false;
      }
      this.focusInput();
      return;
    }
    if (this.editingTarget) {
      const nextText = String(this.value ?? '').trim();
      if (!nextText) return;
      const editInfo = { ...this.editingTarget };
      this._sending = true;
      try {
        const res = await this.$item?.fetch?.('chat_edit', {}, JSON.stringify({
          threadId: editInfo.threadId || ribbon?._threadId || '',
          messageId: editInfo.id,
          message: nextText,
        }));
        if (res?.message)
          ribbon?.applyUpdatedMessage?.(res.message);
        this.editingTarget = null;
        this.clear();
      } catch (err) {
        ODA.showMessage?.('Не удалось изменить сообщение: ' + (err?.message || err));
      } finally {
        this._sending = false;
      }
      return;
    }
    const files = this.$('work-prompt-bar')?.files ?? this.files;
    if (!(this.value || files.length)) return;
    chatDebug('send: клик');
    if (ribbon) ribbon._scrollDown = true;
    const text = String(this.value ?? '').trim();
    const list = [...files];
    // Черновик на случай сбоя: поле очищается до сохранения — при ошибке вернуть текст и вложения.
    const draft = {
      value: this.value,
      files: list,
      reply: this.$pdp.replyTarget
    };
    this._sending = true;
    try {
      if (this.isAIMode) {
        const clientNonce = `tmp_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
        const promptTime = Date.now();
        this.clear();
        let optimisticText = text;
        if (looksLikeSecretText(text)) {
          try {
            const prep = await globalThis.WORK?.fetch?.('/', 'agent_task_prepare', {}, { text });
            if (prep?.ok && typeof prep.text === 'string')
              optimisticText = prep.text;
          } catch {/* старый сервер/офлайн */}
        }
        if (optimisticText !== text)
          draft.value = optimisticText;
        if (optimisticText || list.length) {
          ribbon?.addOptimisticMessage?.({
            clientNonce,
            sender: WORK.uid,
            content: optimisticText,
            attachments: list.map(f => ({ path: '', name: f.name })),
            created: promptTime,
          });
        }
        await this._createTask({
          text: optimisticText,
          files: list,
          draft,
          clientNonce,
          promptTime
        });
      } else {
        const reply = draft.reply;
        const replyTo = reply?.id ? Number(reply.id) : null;
        const replyPreview = reply?.id ? {
          id: Number(reply.id),
          sender: reply.sender || '',
          senderLabel: reply.senderLabel || reply.sender || '',
          kind: reply.kind || 'text',
          content: String(reply.previewText || reply.content || '').slice(0, 180),
          attachmentsCount: Number(reply.attachmentsCount) || 0,
        } : null;
        const clientNonce = `tmp_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
        const isPrivate = Boolean(this.$pdp.isPrivate);
        const isForeignDm = Boolean(isPrivate && this.$pdp.$item?.id && this.$pdp.$item.id !== WORK.uid);

        this.clear();
        ribbon?.addOptimisticMessage?.({
          clientNonce,
          sender: WORK.uid,
          content: text,
          attachments: list.map(f => ({ path: '', name: f.name })),
          replyTo,
          replyPreview,
          created: Date.now(),
        });

        try {
          if (this.isForeignPrivate) {
            const uploadedPaths = [];
            if (list.length) {
              const uploadTarget = (await this._ownCabinet()) || this.$pdp.$item;
              const formData = new FormData();
              for (const file of list) formData.append('file', file, file.name);
              const fileParams = {
                encoding: 'utf-8',
                ...(WORK.uid ? { sender: WORK.uid } : {}),
                ignore_save_logs: true
              };
              const savedLogs = await uploadTarget.save_files(formData, fileParams);
              const arr = Array.isArray(savedLogs) ? savedLogs : savedLogs ? [savedLogs] : [];
              for (const l of arr) {
                const p = await pathOfLog(l);
                if (p) uploadedPaths.push(p.startsWith('/') ? p : '/' + p);
              }
            }
            const chatTarget = this.$pdp.$item;
            let savedMsg = null;
            if (chatTarget?.fetch && (text || uploadedPaths.length)) {
              const chatPayload = {
                kind: 'dm',
                peerId: chatTarget.id,
                message: text,
                ...(replyTo ? { replyTo } : {}),
                meta: { clientNonce, ...(replyPreview ? { replyPreview } : {}) },
                attachments: uploadedPaths.map(p => ({
                  path: p,
                  name: p.split('/').pop() || 'file'
                }))
              };
              savedMsg = await chatTarget.fetch('chat_send', {}, JSON.stringify(chatPayload));
            }
            if (savedMsg?.id)
              ribbon?.resolveOptimisticMessage?.(clientNonce, savedMsg);
            else
              ribbon?.removeOptimisticByNonce?.(clientNonce);
          } else {
            const params = {
              encoding: 'utf-8'
            };
            if (WORK.uid) params.sender = WORK.uid;
            if (isPrivate && this.$pdp.$item.id !== WORK.uid) params.receivers = [this.$pdp.$item.id];
            const uploadedPaths = [];
            const runWrite = typeof this._runWithCabinetFallback === 'function' ? fn => this._runWithCabinetFallback(fn) : async fn => ({
              target: this.$pdp.$item,
              result: await fn(this.$pdp.$item)
            });
            let savedMsg = null;
            await runWrite(async target => {
              uploadedPaths.length = 0;
              const uploadTarget = isForeignDm ? (await this._ownCabinet()) || target : target;
              if (list.length) {
                const formData = new FormData();
                for (const file of list) formData.append('file', file, file.name);
                const fileParams = (text || isPrivate) ? {
                  ...params,
                  ignore_save_logs: true
                } : params;
                const savedLogs = await uploadTarget.save_files(formData, fileParams);
                const arr = Array.isArray(savedLogs) ? savedLogs : savedLogs ? [savedLogs] : [];
                for (const l of arr) {
                  const p = await pathOfLog(l);
                  if (p) uploadedPaths.push(p.startsWith('/') ? p : '/' + p);
                }
              }
              if (text && !isPrivate) {
                const msgParams = {
                  ...params,
                  message: text
                };
                if (uploadedPaths.length) msgParams.includes = JSON.stringify(uploadedPaths);
                await target.fetch('save_message', msgParams);
              }
              const chatTarget = this.$pdp.$item || target;
              if (chatTarget?.fetch && (text || uploadedPaths.length)) {
                const chatPayload = {
                  kind: isPrivate ? 'dm' : 'twin',
                  ...(isPrivate ? {
                    peerId: this.$pdp.$item?.id || WORK.uid
                  } : {}),
                  message: text,
                  ...(replyTo ? { replyTo } : {}),
                  meta: { clientNonce, ...(replyPreview ? { replyPreview } : {}) },
                  attachments: uploadedPaths.map(p => ({
                    path: p,
                    name: p.split('/').pop() || 'file'
                  }))
                };
                savedMsg = await chatTarget.fetch('chat_send', {}, JSON.stringify(chatPayload));
              }
            });
            if (savedMsg?.id)
              ribbon?.resolveOptimisticMessage?.(clientNonce, savedMsg);
            else
              ribbon?.removeOptimisticByNonce?.(clientNonce);
          }
        } catch (sendErr) {
          ribbon?.markOptimisticError?.(clientNonce, sendErr?.message || String(sendErr), draft);
          throw sendErr;
        }
      }
    } catch (err) {
      console.warn('[chat] send', err);
      if (!this.isAIMode && ribbon?._hasOptimisticNonce?.()) {
        ODA.showMessage?.('Не удалось отправить: ' + (err?.message || err));
      } else {
        // Сбой до вставки — черновик возвращаем в поле.
        this.value = draft.value;
        this.files = draft.files;
        this.$pdp.replyTarget = draft.reply;
        ODA.showMessage?.('Не удалось отправить: ' + (err?.message || err));
        this.focusInput();
      }
    } finally {
      this._sending = false;
    }
    if (ribbon) ribbon._scrollDown = true;
  },
  _collectKnownLogKeys() {
    const ribbon = this.$('#ribbon');
    const known = new Set();
    for (const d of ribbon?.$$?.('chat-day') || []) {
      for (const it of d.logItems || []) {
        if (it?.id) known.add(String(it.id));
        const tk = taskKeyOf(it?.logRow?.path || it?.path || it?.id);
        if (tk) known.add(tk);
      }
    }
    return known;
  },
  /**
   * Создание задачи: экран «создаю» → вложения → сохранение → явный запуск агента → карточка открыта по пути из ответа.
   * resume — задача уже создана (повтор запуска после сбоя), второй не создаётся.
   */
  onPromptBarAiStatus(e) {
    const st = e?.detail;
    if (!st || typeof st.available !== 'boolean')
      return;
    if (this.$pdp) {
      this.$pdp.aiAvailable = st.available;
      this.$pdp.aiBlocked = st.blocking === true;
      this.$pdp.aiReason = String(st.reason || '');
      this.$pdp.canConfigureModels = Boolean(st.canConfigureModels);
      this.$pdp.modelsPath = st.modelsPath || '';
      this.$pdp.aiChecked = true;
    }
    if (st.available && !this.model && st.defaultModel)
      this.model = st.defaultModel;
  },
  async _createTask({
    text,
    files,
    draft,
    voice = false,
    dialog = '',
    clientNonce = '',
    promptTime = 0
  }) {
    if (!promptTime) promptTime = Date.now();
    const ribbon = this.$('#ribbon');
    const bar = this.$('work-prompt-bar');
    const currentModel = String(this.model || '');
    if (bar && (!bar.aiChecked || String(bar.aiStatusModel || '') !== currentModel))
      bar.refreshAiStatus?.()?.catch?.(() => {});
    else if (!bar && !this.$pdp?.aiChecked)
      this.$pdp?.refreshAiStatus?.()?.catch?.(() => {});
    // Ручное сохранение без ИИ — только при свежем статусе конфигурационной недоступности
    // (нет/отключена/не настроена модель). Прежний статус от другой модели и временные сбои
    // (runtime_error, холодный старт Local) не блокируют запуск: агент попробует выполнить ход.
    const freshBar = Boolean(bar?.aiChecked && String(bar.aiStatusModel || '') === currentModel);
    const isManualNoAi = bar
      ? Boolean(freshBar && bar.aiBlocked)
      : Boolean(this.$pdp?.aiChecked && this.$pdp?.aiBlocked);
    this.awaitTask = !isManualNoAi;
    this._awaitingLogExpand = false;
    this._awaitTaskPath = '';
    this._awaitTaskKey = '';
    this._awaitKnown = this._collectKnownLogKeys?.() || new Set();
    clearTimeout(this._awaitTimer);
    const item = this.$pdp.$item;
    try {
      // Сервер перехватывает секреты из реплики в #system ЛК и возвращает безопасный текст/имя задачи
      let prepared = null;
      if (looksLikeSecretText(text)) {
        try {
          prepared = await globalThis.WORK?.fetch?.('/', 'agent_task_prepare', {}, { text: String(text || '') });
        } catch {/* старый сервер/офлайн — работаем как раньше */}
      }
      if (prepared?.ok && typeof prepared.text === 'string' && prepared.text !== text) {
        const nextText = prepared.text;
        if (this.optimistic && this.optimistic.content === text)
          this.optimistic = { ...this.optimistic, content: nextText };
        text = nextText;
      }
      const rawName = String(prepared?.name || '').trim() || String(text || '').trim() || (files || []).map(f => f?.name).filter(Boolean).join(', ');
      const name = String(rawName).replace(/[<>:"/\\|?*\n\r]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 90) || 'task';
      const useVoice = voice || !!this.voiceOn;
      let tz = '';
      try {
        tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
      } catch {/* ignore */}
      this._geo?.();
      const root = globalThis.top || globalThis;
      let geo = this._geoFix || root.__workGeoFix || null;
      if (!geo) {
        try {
          const raw = globalThis.localStorage?.getItem?.('WORK.geo-fix');
          if (raw) geo = JSON.parse(raw);
        } catch {/* ignore */}
      }
      const location = geo && geo.lat != null && geo.lon != null ? {
        lat: geo.lat,
        lon: geo.lon,
        ...(tz ? {
          tz
        } : {})
      } : tz ? {
        tz
      } : null;
      const canLookupTask = typeof globalThis.WORK?.get_item === 'function';
      const willAppendViaPrompt = Boolean(files.length && canLookupTask);
      const body = {
        type: 'task',
        version: 2,
        name,
        title: name,
        status: 'idle',
        prompt: text || '',
        created: Date.now(),
        items: (isManualNoAi && !willAppendViaPrompt && text)
          ? [{ id: `u_${promptTime}_${Math.random().toString(36).slice(2, 7)}`, type: 'user', time: promptTime, content: text }]
          : [],
        ...(location ? {
          location,
          ...(tz ? {
            tz
          } : {})
        } : {}),
        ...(useVoice ? {
          voice: true
        } : {}),
        ...(useVoice && dialog ? {
          dialog
        } : {})
      };
      if (this.model) body.model = this.model;
      const params = {
        encoding: 'utf-8',
        ...(text ? {} : {
          prompt: ''
        }),
        ...(location ? {
          location: JSON.stringify(location),
          ...(tz ? {
            tz
          } : {})
        } : {}),
        ...(useVoice ? {
          voice: true
        } : {}),
        ...(useVoice && dialog ? {
          dialog
        } : {})
      };
      if (globalThis.WORK?.uid) params.sender = globalThis.WORK.uid;
      const runWrite = typeof this._runWithCabinetFallback === 'function' ? fn => this._runWithCabinetFallback(fn) : async fn => ({
        target: item,
        result: await fn(item)
      });
      let uploadedAttachments = [];
      const {
        target: writeTarget,
        result: log
      } = await runWrite(async targetItem => {
        const saveParams = {
          ...params
        };
        if (files.length && !canLookupTask) {
          const preAttachments = [];
          await Promise.all(files.map(async file => {
            const fLog = await targetItem.save_file(file, {
              encoding: 'utf-8',
              ignore_save_logs: true
            });
            const fPath = await pathOfLog(fLog);
            if (fPath) preAttachments.push({
              path: fPath.startsWith('/') ? fPath : '/' + fPath,
              name: file.name,
              ...(fLog?.mediaKind ? { mediaKind: fLog.mediaKind } : {})
            });
          }));
          if (preAttachments.length) {
            uploadedAttachments = preAttachments;
            saveParams.includes = JSON.stringify(preAttachments.map(a => a.path));
            saveParams.attachments = JSON.stringify(preAttachments);
          }
        }
        // Сначала создаём саму задачу, чтобы прикреплённые и создаваемые файлы размещались в папке этого таска
        if ((files.length && canLookupTask) || isManualNoAi) saveParams.skip_file_handler = true;
        return targetItem.save_file(new File([JSON.stringify(body, null, 2)], name + '.task', {
          type: 'application/json'
        }), saveParams);
      });
      const path = await pathOfLog(log);
      if (path && files.length && canLookupTask) {
        const createdTask = await globalThis.WORK.get_item(path).catch(() => null);
        const targetHolder = createdTask || writeTarget || item;
        const attachments = [];
        await Promise.all(files.map(async file => {
          const fLog = await targetHolder.save_file(file, {
            encoding: 'utf-8',
            ignore_save_logs: true,
            mainContext: path
          });
          const fPath = await pathOfLog(fLog);
          if (fPath) attachments.push({
            path: fPath.startsWith('/') ? fPath : '/' + fPath,
            name: file.name,
            ...(fLog?.mediaKind ? { mediaKind: fLog.mediaKind } : {})
          });
        }));
        if (attachments.length) uploadedAttachments = attachments;
        if (createdTask && (attachments.length || (isManualNoAi && text))) {
          if (attachments.length) {
            const includePaths = attachments.map(a => a.path);
            await (writeTarget || item).fetch?.('append_log_includes', {
              entryPath: path,
              includePaths
            })?.catch?.(() => {});
          }
          await createdTask.fetch?.('prompt', {}, JSON.stringify({
            prompt: text,
            attachments,
            ...(isManualNoAi ? { manual: true } : {}),
            ...(useVoice && dialog ? { dialog } : {})
          }))?.catch?.(() => {});
        }
      }
      if (path) {
        const threadItem = this.$pdp?.$item || item;
        const isPeer = Boolean(threadItem?.isUser || threadItem?.DATA?.isUser);
        const savedPromptMsg = await threadItem?.fetch?.('chat_send', {}, JSON.stringify({
          kind: isPeer ? 'dm' : 'twin',
          ...(isPeer ? {
            peerId: threadItem.id
          } : {}),
          message: text,
          ...(uploadedAttachments.length ? { attachments: uploadedAttachments } : {}),
          taskPath: path,
          created: promptTime,
          ...(clientNonce ? { meta: { clientNonce } } : {})
        }))?.catch?.(() => null);
        if (clientNonce) {
          if (savedPromptMsg?.id)
            ribbon?.resolveOptimisticMessage?.(clientNonce, savedPromptMsg);
          else
            ribbon?.removeOptimisticByNonce?.(clientNonce);
        }
        const minTaskTime = Math.max(promptTime, Number(savedPromptMsg?.created) || 0);
        this._awaitTaskPath = String(path);
        this._awaitTaskKey = taskKeyOf(path);
        await this._openCreated(path, minTaskTime);
        this._refreshTasksPanel();
        if (isManualNoAi) {
          this.awaitTask = false;
          ODA.showMessage?.('Сохранено без ответа ИИ — модель недоступна');
        }
        else if (useVoice && canLookupTask) {
          const createdTask = await globalThis.WORK.get_item(path).catch(() => null);
          if (createdTask) this._bindChatVoiceTask(createdTask);
        }
      } else {
        this.awaitTask = true;
        this._awaitNewTask('');
      }
    } catch (err) {
      console.warn('[chat] создание задачи', err);
      if (clientNonce) ribbon?.removeOptimisticByNonce?.(clientNonce);
      this.awaitTask = false;
      this._awaitingLogExpand = false;
      ODA.showMessage?.('Не удалось отправить: ' + (err?.message || err));
      this.value = draft.value;
      this.files = draft.files;
      this.$pdp.replyTarget = draft.reply;
      this.focusInput();
    }
  },
  /**
   * Карточка созданной задачи — раскрыта сразу по пути из ответа сервера: .task-файл кладётся в ленту дня
   * (chat-day.adoptTask), события ленты не ждём. Не вышло — прежний путь: ждать запись ленты (_awaitNewTask).
   */
  async _openCreated(path, minTime = 0) {
    const ribbon = this.$('#ribbon');
    const day = taskDayOf(path) || new Date().toLocalDay();
    try {
      if (!ribbon.dateList.includes(day)) {
        ribbon.dateList = [...ribbon.dateList, day].sort();
        ribbon.render();
      }
      let dayEl = null;
      for (let i = 0; i < 40 && !dayEl; i++) {
        dayEl = [...(ribbon.$$('chat-day') || [])].find(d => d.day === day);
        if (!dayEl) await sleep(50);
      }
      if (!dayEl) throw new Error('нет дня в ленте: ' + day);
      const file = await WORK.get_item(path);
      if (!file || Array.isArray(file)) throw new Error('нет файла задачи: ' + path);
      if (minTime > 0 && dayEl._logItemTime?.(file) <= minTime)
        SORT_TIMES.set(file, minTime + 1);
      await dayEl.adoptTask(file);
      this.awaitTask = false;
      this._awaitingLogExpand = false;
      this._awaitTaskPath = '';
      this._awaitTaskKey = '';
      this._awaitKnown = null;
      clearTimeout(this._awaitTimer);
    } catch (err) {
      console.warn('[chat] открыть созданную задачу напрямую не вышло — ждём запись ленты:', err?.message || err);
      if (!this._awaitKnown?.size) this._awaitKnown = this._collectKnownLogKeys();
      this.awaitTask = true;
      this._awaitNewTask(path);
    }
  },
  _bindChatVoiceTask(task) {
    if (this.taskItem && this._chatTaskH) {
      for (const [k, fn] of Object.entries(this._chatTaskH)) this.taskItem.unlisten?.(k, fn);
    }
    this.taskItem = task;
    this.streams = {};
    if (!task) return;
    globalThis.WORK?._subscribeWsPath?.(task.short || task.path);
    const reload = async () => {
      try {
        const stateRes = await task.fetch?.('state').catch(() => null);
        const isLiveObj = Boolean(stateRes && typeof stateRes === 'object' && 'body' in stateRes);
        const raw = isLiveObj ? stateRes.body : await task.load();
        const data = typeof raw === 'string' ? JSON.parse(raw || '{}') : raw || {};
        this.data = data;
        this.status = (isLiveObj && stateRes.running) ? 'running' : (data.status || 'idle');
        this._voice?.onData(data);
      } catch {/* ignore */}
    };
    this._chatTaskH = {
      'changed': () => reload(),
      'chat.done': () => reload(),
      'task.state': e => {
        const s = e.detail?.value?.status;
        if (s) this.status = s;
      },
      'task.delta': e => {
        const d = e.detail?.value;
        if (!d?.item || !d.token) return;
        const cur = this.streams[d.item] || {};
        const field = d.field === 'reasoning' ? 'reasoning' : 'content';
        this.streams = {
          ...this.streams,
          [d.item]: {
            ...cur,
            [field]: (cur[field] || '') + d.token
          }
        };
        this.status = 'running';
        this._voice?.onDelta({
          item: d.item,
          field
        });
      }
    };
    for (const [k, fn] of Object.entries(this._chatTaskH)) task.listen?.(k, fn);
    reload();
  },
  /**
   * Новая задача сохранена: день — из пути файла (…/YYYY-MM-DD/….task), а не из часов браузера.
   * Нет дня в ленте — добавить (chat-day раскроет карточку, пока awaitTask). Страховка: 15 с — снять ожидание.
   * _awaitTaskKey — имя файла задачи: точный ключ карточки (chat-task.js), не зависит от времени и префикса пути.
   */
  _awaitNewTask(path) {
    const day = taskDayOf(path);
    const ribbon = this.$('#ribbon');
    if (day && ribbon && !ribbon.dateList.includes(day)) {
      ribbon.dateList = [...ribbon.dateList, day].sort();
      ribbon.render();
    }
    this._awaitTaskPath = String(path || '');
    this._awaitTaskKey = taskKeyOf(path);
    this._awaitingLogExpand = true;
    // Ретрай: вызываем _expandCreatedTask на всех видимых днях (найдёт по времени).
    for (const el of ribbon?.$$?.('chat-day') || []) el?._expandCreatedTask?.();
    clearTimeout(this._awaitTimer);
    this._awaitTimer = setTimeout(() => {
      if (!this.awaitTask) return;
      this.awaitTask = false;
      this._awaitingLogExpand = false;
      this._awaitTaskPath = '';
      this._awaitTaskKey = '';
      this._awaitKnown = null;
      ODA.showMessage?.('Задача создана' + (path ? ': ' + path : '') + ' — карточка не появилась в ленте, откройте из журнала');
    }, 15000);
  },
  /**
   * Геопозиция для запроса: уже известная (30 минут) или запрашивается при открытии чата. Отправку она не держит:
   * getCurrentPosition не имеет тайм-аута, пока человек не ответил на запрос разрешения, — свои 6 с; отказ помним 30 минут.
   */
  _geo() {
    const now = Date.now();
    const TTL = 30 * 60 * 1000;
    if (this._geoFix && now - (this._geoFix.at || 0) < TTL) return this._geoFix;
    this._geoFix = null;
    if (!navigator.geolocation || this._geoDeniedAt && now - this._geoDeniedAt < TTL) return null;
    if (this._geoWait) return this._geoWait;
    let finished = false;
    const promise = new Promise(resolve => {
      const finish = (pos, denied = false) => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        this._geoWait = null;
        if (pos) {
          this._geoFix = pos;
          try {
            const root = globalThis.top || globalThis;
            root.__workGeoFix = pos;
            globalThis.__workGeoFix = pos;
            globalThis.localStorage?.setItem?.('WORK.geo-fix', JSON.stringify(pos));
          } catch {/* ignore */}
        }
        if (denied) this._geoDeniedAt = Date.now();
        resolve(pos);
      };
      const timer = setTimeout(() => {
        chatDebug('геопозиция: ответа нет');
        finish(null);
      }, 6000);
      navigator.geolocation.getCurrentPosition(p => finish({
        lat: p.coords.latitude,
        lon: p.coords.longitude,
        at: Date.now()
      }), err => {
        chatDebug('геопозиция недоступна:', err?.message || err);
        finish(null, err?.code === 1);
      }, {
        enableHighAccuracy: false,
        maximumAge: 300000,
        timeout: 4000
      });
    });
    // колбэк мог сработать синхронно (finished) — тогда запоминать ожидание нельзя: оно залипло бы навсегда
    if (!finished) this._geoWait = promise;
    return promise;
  }
});
ODA({
  is: 'chat-ribbon',
  template: /* html */`
        <style>
            :host{
                position: relative;
                @apply --light;
                @apply --vertical;
                @apply --flex;
                overflow-x: hidden;
                overflow-y: auto;
                scroll-behavior: smooth;
                flex-direction: column-reverse;
                background: transparent;
                --chat-card-max: {{ribbonHeight > 0 ? Math.round(ribbonHeight * 0.9) + 'px' : '90vh'}};
            }
            #ribbon{
                overflow: visible;
                height: max-content;
                @apply --vertical;
                position: relative;
                gap: 2px;
            }
        </style>
        <div id="ribbon" vertical flex>
            <div flex></div>
            <chat-day ~for="dates" :day="$for.item"></chat-day>
        </div>

    `,
  $item: {
    $def: null,
    set(n) {
      if (this._prevRibbonItem && this._prevRibbonItem !== n) {
        this._prevRibbonItem = n;
        this.refreshFeed();
        this.$pdp?._refreshTasksPanel?.();
      } else {
        this._prevRibbonItem = n;
      }
    }
  },
  ribbonHeight: 0,
  attached() {
    this.async(() => {
      this.ribbonHeight = this.clientHeight - 8;
    });
  },
  get lastDay() {
    return this.$$('chat-day').last;
  },
  lastIdxHistory: -1,
  async getFromHistory(value, direction = -1) {
    let history = await this.history;
    let lastInHistory = history[this.lastIdxHistory];
    if (value && value != lastInHistory) return value;
    let idx = this.lastIdxHistory + direction;
    if (idx < 0) idx = history.length - 1;else if (idx > history.length - 1) idx = 0;
    this.lastIdxHistory = idx;
    return history[idx];
  },
  get history() {
    if (this.isForeignUser) return Promise.resolve([]);
    return Promise.resolve(this.lastDay?.logs).then(async items => {
      if (!Array.isArray(items)) return [];
      const result = [];
      for (const file of items) {
        if (typeof file?.load !== 'function') continue;
        let raw;
        try {
          raw = await file.load();
        } catch {
          continue;
        }
        const body = typeof raw === 'string' ? JSON.parse(raw) : raw;
        const ext = body?.ext || body?.path?.split('/').pop()?.split('.').pop();
        if (ext !== 'txt' && ext !== 'prompt' && ext !== 'msg') continue;
        const text = body.content != null ? String(body.content) : '';
        if (text && !result.has(text)) result.push(text);
      }
      return result;
    });
  },
  $listeners: {
    scroll(e) {
      const m = rMemo(this);
      if (this.clientHeight <= 0 || m.restoringScroll || m.wasHidden) return;
      m.savedScrollTop = this.scrollTop;
      if ((m.logsHasMore || m.msgsHasMore) && !m.loadingOlder && this.scrollHeight > this.clientHeight + 20) {
        // В column-reverse низ = 0, верх = -(scrollHeight - clientHeight)
        const distFromTop = (this.scrollHeight - this.clientHeight) + this.scrollTop;
        if (distFromTop < 180)
          this.loadOlder();
      }
      const down = this.scrollTop > -10;
      const scrolledUp = this.scrollTop < -80;
      if (m.scrolledUp !== scrolledUp) {
        m.scrolledUp = scrolledUp;
        this.dispatchEvent(new CustomEvent('ribbon-scroll', { detail: { scrolledUp }, bubbles: true, composed: true }));
      }
      if (m.scrollDown === down) return;
      m.scrollDown = down;
    },
    resize() {
      const m = rMemo(this);
      if (this.clientHeight <= 0) {
        m.wasHidden = true;
        return;
      }
      const nextHeight = this.clientHeight - 8;
      if (nextHeight > 0 && this.ribbonHeight !== nextHeight) this.ribbonHeight = nextHeight;
      if (m.wasHidden) {
        m.wasHidden = false;
        this.restoreScrollPosition();
      }
    }
  },
  get scrollDown() {
    return rMemo(this).scrollDown;
  },
  get _scrollDown() {
    return rMemo(this).scrollDown;
  },
  set _scrollDown(v) {
    rMemo(this).scrollDown = Boolean(v);
  },
  restoreScrollPosition(targetTop = rMemo(this).savedScrollTop) {
    if (typeof targetTop !== 'number' || this.clientHeight <= 0) return;
    const m = rMemo(this);
    m.wasHidden = false;
    m.restoringScroll = true;
    const apply = () => {
      if (this.clientHeight <= 0) return;
      const prevBehavior = this.style.scrollBehavior;
      this.style.scrollBehavior = 'auto';
      this.scrollTop = targetTop;
      this.style.scrollBehavior = prevBehavior;
    };
    apply();
    requestAnimationFrame(() => {
      apply();
      m.restoringScroll = false;
      const scrolledUp = this.scrollTop < -80;
      if (m.scrolledUp !== scrolledUp) {
        m.scrolledUp = scrolledUp;
        this.dispatchEvent(new CustomEvent('ribbon-scroll', { detail: { scrolledUp }, bubbles: true, composed: true }));
      }
    });
  },
  get ribbon() {
    return this;
  },
  dateList: [],
  _datesWatch: null,
  _lastRole: '',
  _listenedSource: null,
  get activeRole() {
    return this.$item?.role || '';
  },
  get isLocalFeed() {
    return this.$pdp?.feedMode === 'local';
  },
  get isPrivateFeed() {
    return Boolean(this.$pdp?.isPrivate || this.$item?.DATA?.isUser);
  },
  get isForeignUser() {
    return Boolean(this.$pdp?.isPrivate && this.$item?.id && WORK?.uid && this.$item.id !== WORK.uid);
  },
  get isDialogFeed() {
    return !this.isLocalFeed && this.$pdp?.feedMode !== 'audit';
  },
  get _threadId() { return rMemo(this).threadId; },
  get _peerLastReadId() { return rMemo(this).peerLastReadId; },
  get _threadMessages() { return rMemo(this).threadMessages; },
  get _feedCursorMode() { return rMemo(this).feedCursorMode; },
  get _preloadedLogsByDay() { return rMemo(this).preloadedLogsByDay; },
  _resetFeedCursors() {
    const m = rMemo(this);
    m.scrolledUp = false;
    this.dispatchEvent(new CustomEvent('ribbon-scroll', { detail: { scrolledUp: false }, bubbles: true, composed: true }));
    m.feedCursorMode = false;
    m.initialFeedLoaded = false;
    m.preloadedLogsByDay = null;
    m.logsHasMore = false;
    m.logsCursorTime = 0;
    m.logsCursorId = 0;
    m.logsMaxTime = 0;
    m.logsMaxId = 0;
    m.msgsHasMore = false;
    m.msgsCursorId = 0;
    m.msgsMaxId = 0;
    m.loadingOlder = false;
  },
  _appendDayIncrementally(day) {
    if (!day) return false;
    const prevDates = Array.isArray(this.dateList) ? this.dateList : [];
    if (prevDates.includes(day)) return true;
    const canAppendEnd = !prevDates.length || day > prevDates[prevDates.length - 1];
    const forWrap = this.$?.('#ribbon for-contents');
    if (canAppendEnd && forWrap && (forWrap.isForContents || forWrap.nodeType === 42) && forWrap.__vnode__ && forWrap.childNodes.length === prevDates.length) {
      const raw = this.dateList?.[globalThis.R || Symbol.for('R')]?.target || this.dateList;
      if (Array.isArray(raw)) {
        raw[raw.length] = day;
        const el = forWrap.__vnode__.createElement();
        el.$for = { item: day, index: raw.length - 1, items: this.dateList };
        forWrap.appendChild(el);
        el.render();
        return true;
      }
    }
    this.dateList = [...prevDates, day].sort();
    this.render();
    return true;
  },
  _localDayOf(ms) {
    const dt = new Date(Number(ms) || Date.now());
    if (typeof dt.toLocalDay === 'function') return dt.toLocalDay();
    const y = dt.getFullYear();
    const m = String(dt.getMonth() + 1).padStart(2, '0');
    const d = String(dt.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  },
  threadMessagesForDay(day) {
    const byDay = rMemo(this).threadMessagesByDay;
    if (!day || !(byDay instanceof Map)) return [];
    return byDay.get(day) || [];
  },
  _syncThreadByDay() {
    const rm = rMemo(this);
    const byDay = new Map();
    for (const msg of rm.threadMessages || []) {
      const d = this._localDayOf(msg.created);
      if (!d) continue;
      let arr = byDay.get(d);
      if (!arr) {
        arr = [];
        byDay.set(d, arr);
      }
      arr.push(msg);
    }
    rm.threadMessagesByDay = byDay;
    return byDay;
  },
  _hasOptimisticNonce() {
    return (rMemo(this).threadMessages || []).some(m => m?.meta?.clientNonce && m?.meta?.sendError);
  },
  addOptimisticMessage({ clientNonce, sender, content, attachments = [], replyTo = null, replyPreview = null, created = Date.now() }) {
    const rm = rMemo(this);
    const tmpId = -Math.floor(Date.now() + Math.random() * 1000);
    const msg = {
      id: tmpId,
      threadId: rm.threadId || '',
      sender: sender || WORK.uid || '',
      kind: 'text',
      content: String(content || ''),
      replyTo,
      attachments,
      meta: {
        pending: true,
        clientNonce,
        ...(replyPreview ? { replyPreview } : {}),
      },
      created,
    };
    this.applyIncomingMessage(msg, rm.threadId);
    return msg;
  },
  resolveOptimisticMessage(clientNonce, saved) {
    if (!saved) return;
    const rm = rMemo(this);
    const list = Array.isArray(rm.threadMessages) ? [...rm.threadMessages] : [];
    const optIdx = clientNonce ? list.findIndex(m => m?.meta?.clientNonce === clientNonce) : -1;
    const dupIdx = list.findIndex(m => Number(m?.id) === Number(saved.id));
    if (optIdx >= 0 && dupIdx >= 0 && optIdx !== dupIdx) {
      list.splice(optIdx, 1);
    } else if (optIdx >= 0) {
      list[optIdx] = saved;
    } else if (dupIdx >= 0) {
      list[dupIdx] = saved;
    } else {
      list.push(saved);
    }
    rm.threadMessages = list;
    if (Number(saved.id) > 0)
      rm.msgsMaxId = Math.max(rm.msgsMaxId || 0, Number(saved.id));
    if (saved.threadId) rm.threadId = saved.threadId;
    this._syncThreadByDay();
    const day = this._localDayOf(saved.created);
    if (day && !this.dateList.includes(day))
      this._appendDayIncrementally(day);
    const dayEl = [...(this.$$('chat-day') || [])].find(d => d.day === day);
    if (dayEl)
      dayEl.replaceOptimisticMessage?.(clientNonce, saved);
  },
  removeOptimisticByNonce(clientNonce) {
    if (!clientNonce) return;
    const rm = rMemo(this);
    const prev = Array.isArray(rm.threadMessages) ? rm.threadMessages : [];
    const next = prev.filter(m => m?.meta?.clientNonce !== clientNonce);
    if (next.length === prev.length) return;
    rm.threadMessages = next;
    this._syncThreadByDay();
    for (const dayEl of this.$$('chat-day') || []) {
      dayEl.removeOptimisticByNonce?.(clientNonce);
    }
  },
  markOptimisticError(clientNonce, errText, retryDraft) {
    if (!clientNonce) return;
    const rm = rMemo(this);
    const list = Array.isArray(rm.threadMessages) ? rm.threadMessages : [];
    const target = list.find(m => m?.meta?.clientNonce === clientNonce);
    if (!target) return;
    const updated = {
      ...target,
      meta: {
        ...(target.meta || {}),
        pending: false,
        sendError: String(errText || 'Ошибка отправки'),
        retryDraft,
      },
    };
    const idx = list.indexOf(target);
    list[idx] = updated;
    rm.threadMessages = [...list];
    this._syncThreadByDay();
    const day = this._localDayOf(updated.created);
    const dayEl = [...(this.$$('chat-day') || [])].find(d => d.day === day);
    dayEl?.upsertThreadMessage?.(updated);
  },
  applyIncomingMessage(msg, threadId = '') {
    if (!msg) return;
    const rm = rMemo(this);
    if (threadId && !rm.threadId) rm.threadId = threadId;
    const nonce = msg.meta?.clientNonce;
    const list = Array.isArray(rm.threadMessages) ? [...rm.threadMessages] : [];
    const byIdIdx = msg.id != null ? list.findIndex(m => Number(m?.id) === Number(msg.id)) : -1;
    const byNonceIdx = nonce ? list.findIndex(m => m?.meta?.clientNonce === nonce) : -1;
    if (byIdIdx >= 0) {
      list[byIdIdx] = msg;
      if (byNonceIdx >= 0 && byNonceIdx !== byIdIdx) list.splice(byNonceIdx, 1);
    } else if (byNonceIdx >= 0) {
      list[byNonceIdx] = msg;
    } else {
      list.push(msg);
    }
    rm.threadMessages = list;
    if (Number(msg.id) > 0)
      rm.msgsMaxId = Math.max(rm.msgsMaxId || 0, Number(msg.id));
    this._syncThreadByDay();
    const day = this._localDayOf(msg.created || Date.now());
    if (day && !this.dateList.includes(day))
      this._appendDayIncrementally(day);
    const dayEl = [...(this.$$('chat-day') || [])].find(d => d.day === day);
    if (dayEl) {
      if (nonce && byNonceIdx >= 0)
        dayEl.replaceOptimisticMessage?.(nonce, msg);
      else
        dayEl.upsertThreadMessage?.(msg);
    }
    rm.scrollDown = true;
    setTimeout(() => {
      if (rm.scrollDown && this.isConnected) {
        rm.savedScrollTop = 0;
        this.scrollTop = 0;
      }
    }, 10);
  },
  applyUpdatedMessage(msg) {
    if (!msg?.id) return;
    const rm = rMemo(this);
    const list = Array.isArray(rm.threadMessages) ? [...rm.threadMessages] : [];
    const idx = list.findIndex(m => Number(m?.id) === Number(msg.id));
    if (idx >= 0) {
      list[idx] = msg;
      rm.threadMessages = list;
      this._syncThreadByDay();
    }
    const day = this._localDayOf(msg.created || Date.now());
    const dayEl = [...(this.$$('chat-day') || [])].find(d => d.day === day) || [...(this.$$('chat-day') || [])].find(d => d._wrappedById?.has(`chatmsg.${msg.id}.msg`));
    dayEl?.upsertThreadMessage?.(msg);
  },
  applyDeletedMessage(messageId) {
    const idNum = Number(messageId);
    if (!idNum) return;
    const rm = rMemo(this);
    rm.threadMessages = (rm.threadMessages || []).filter(m => Number(m?.id) !== idNum);
    this._syncThreadByDay();
    for (const dayEl of this.$$('chat-day') || []) {
      dayEl.removeThreadMessage?.(idNum);
    }
  },
  applyPeerRead(lastReadId) {
    const rm = rMemo(this);
    const next = Math.max(Number(rm.peerLastReadId) || 0, Number(lastReadId) || 0);
    if (next <= (rm.peerLastReadId || 0)) return;
    rm.peerLastReadId = next;
    for (const dayEl of this.$$('chat-day') || []) {
      dayEl.peerLastReadId = next;
      for (const ci of dayEl.$$?.('chat-item') || []) {
        ci.peerLastReadId = next;
        ci.invalidate?.('isReadByPeer');
        ci.render?.();
      }
    }
  },
  scrollToMessage(messageId) {
    const targetId = `chatmsg.${Number(messageId)}.msg`;
    for (const dayEl of this.$$('chat-day') || []) {
      const card = [...(dayEl.$$?.('chat-item') || [])].find(ci => ci.$item?.id === targetId || ci.cmId === Number(messageId));
      if (card) {
        if (!dayEl.expanded) dayEl.expanded = true;
        card.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
        card.flashHighlight?.();
        return;
      }
    }
  },
  async _resolveLogsSource() {
    return this.$item || null;
  },
  _syncSourceListeners(source) {
    if (this._listenedSource === source) return;
    if (this._listenedSource && this._listenedSource !== this.$item) this._listenedSource.unlisten?.('changed', this.onChanged);
    this._listenedSource = source || null;
    if (source && source !== this.$item) source.listen?.('changed', this.onChanged);
  },
  async refreshFeed() {
    this._resetFeedCursors();
    await this.refreshDates(true);
    for (const dayEl of this.$$('chat-day') || []) {
      if (dayEl._logsInit) {
        if (!this._feedCursorMode)
          dayEl._onLogsChangedRun?.();
      }
      else
        dayEl._ensureLogsInit?.();
    }
  },
  _feedLogBaseParams() {
    const channel = String(this.$pdp?.channel || '').trim();
    return {
      ...(this.isLocalFeed ? { local: 1, feedMode: 'local' } : { feedMode: 'dialog' }),
      ...(channel ? { channel } : {}),
      role: this.activeRole,
      uid: WORK.uid || '',
    };
  },
  _markThreadReadIfNeeded(threadRes) {
    const curPath = String(this.$item?.path || '/').replace(/\/+$/, '') || '/';
    const isDm = Boolean(this.isPrivateFeed);
    const localUnread = isDm ? Number(WORK.chatUnread?.byPeer?.[this.$item.id]) || 0 : Number(WORK.chatUnread?.byNode?.[curPath]) || 0;
    if ((threadRes?.thread?.unreadCount > 0 || localUnread > 0) && threadRes?.thread?.id) {
      const fallbackInfo = {
        threadId: threadRes.thread.id,
        kind: isDm ? 'dm' : 'twin',
        nodePath: curPath,
        peerId: isDm ? this.$item.id : ''
      };
      this.$item.fetch?.('chat_mark_read', {
        threadId: threadRes.thread.id
      })?.then?.(res => WORK.applyChatReadLocal?.(res?.threadId ? res : fallbackInfo))?.catch?.(() => {});
      WORK.applyChatReadLocal?.(fallbackInfo);
    }
  },
  refreshDates(force = false) {
    if (!this.$item) return Promise.resolve(false);
    if (this._refreshDatesInFlight) {
      if (!force) return this._refreshDatesInFlight;
      return this._refreshDatesInFlight.catch(() => false).then(() => this._runRefreshDates(true));
    }
    const p = this._runRefreshDates(force).finally(() => {
      if (this._refreshDatesInFlight === p) this._refreshDatesInFlight = null;
    });
    this._refreshDatesInFlight = p;
    return p;
  },
  async _runRefreshDates(force = false) {
    if (!this.$item) return false;
    const curRole = this.activeRole;
    if (this._lastRole && this._lastRole !== curRole) {
      this.dateList = [];
      this._resetFeedCursors();
    }
    this._lastRole = curRole;
    const source = (await this._resolveLogsSource()) || this.$item;
    this._syncSourceListeners(source);
    source.invalidate?.('logs_dates');
    const baseLogParams = this._feedLogBaseParams();
    const isDm = Boolean(this.isPrivateFeed);
    const skipLogs = this.isForeignUser;
    const feedPromise = skipLogs ? Promise.resolve({ rows: [], hasMore: false }) : source.fetch('logs', {
      mode: 'feed',
      limit: 60,
      ...baseLogParams,
    }).catch(() => null);
    const threadPromise = this.isDialogFeed && typeof this.$item.fetch === 'function' ? this.$item.fetch('chat_messages_list', {
      kind: isDm ? 'dm' : 'twin',
      ...(isDm ? { peerId: this.$item.id } : {}),
      limit: 60,
    }).catch(() => null) : Promise.resolve(null);
    const [feedRes, threadRes] = await Promise.all([feedPromise, threadPromise]);

    const rm = rMemo(this);
    const useCursorFeed = Boolean(feedRes && !Array.isArray(feedRes) && Array.isArray(feedRes.rows));
    const dateSet = new Set();
    if (useCursorFeed) {
      rm.feedCursorMode = true;
      const rows = feedRes.rows;
      const logsByDay = new Map();
      for (const r of rows) {
        const d = r?.day || this._localDayOf(r?.time);
        if (!d) continue;
        dateSet.add(d);
        let arr = logsByDay.get(d);
        if (!arr) { arr = []; logsByDay.set(d, arr); }
        arr.push(r);
      }
      rm.preloadedLogsByDay = logsByDay;
      rm.logsHasMore = Boolean(feedRes.hasMore);
      rm.logsCursorTime = rows.length ? (Number(rows[0].time) || 0) : 0;
      rm.logsCursorId = rows.length ? (Number(rows[0].logId) || 0) : 0;
      rm.logsMaxTime = rows.length ? (Number(rows[rows.length - 1].time) || 0) : 0;
      rm.logsMaxId = rows.length ? (Number(rows[rows.length - 1].logId) || 0) : 0;
    }
    else {
      rm.feedCursorMode = false;
      rm.preloadedLogsByDay = null;
      const rawDates = this.isForeignUser ? [] : await source.fetch('logs', {
        mode: 'dates',
        nonEmpty: 1,
        ...baseLogParams,
      }).catch(() => []);
      for (const d of (Array.isArray(rawDates) ? rawDates : []).slice().reverse()) {
        if (d) dateSet.add(d);
      }
    }

    const byDay = new Map();
    const msgs = Array.isArray(threadRes?.messages) ? threadRes.messages : [];
    const pendingOpt = (rm.threadMessages || []).filter(m => m?.meta?.clientNonce && (m?.meta?.pending || m?.meta?.sendError));
    rm.threadId = threadRes?.thread?.id || '';
    const parts = Array.isArray(threadRes?.thread?.participants) ? threadRes.thread.participants : [];
    const peerReads = parts.filter(p => p?.uid && (this.$item.id === WORK.uid ? p.uid === WORK.uid : p.uid !== WORK.uid)).map(p => Number(p.lastReadId) || 0);
    rm.peerLastReadId = peerReads.length ? Math.max(...peerReads) : 0;
    rm.msgsHasMore = Boolean(threadRes?.hasMore);
    const positiveMsgs = msgs.filter(m => Number(m?.id) > 0);
    rm.msgsCursorId = positiveMsgs.length ? Number(positiveMsgs[0].id) : 0;
    rm.msgsMaxId = positiveMsgs.length ? Number(positiveMsgs[positiveMsgs.length - 1].id) : 0;
    const mergedMsgs = [...msgs];
    for (const opt of pendingOpt) {
      if (!mergedMsgs.some(m => m?.meta?.clientNonce === opt.meta.clientNonce))
        mergedMsgs.push(opt);
    }
    rm.threadMessages = mergedMsgs;
    for (const msg of mergedMsgs) {
      const d = this._localDayOf(msg.created);
      if (!d) continue;
      dateSet.add(d);
      let arr = byDay.get(d);
      if (!arr) {
        arr = [];
        byDay.set(d, arr);
      }
      arr.push(msg);
    }
    rm.threadMessagesByDay = byDay;
    rm.initialFeedLoaded = true;
    this._markThreadReadIfNeeded(threadRes);
    let dates = [...dateSet].sort();
    // Пока создаётся новая задача (awaitTask), не сбрасываем локально добавленный _openCreated день
    if (!force && this.$pdp?.awaitTask && Array.isArray(this.dateList)) {
      for (const d of this.dateList) {
        if (d && !dates.includes(d)) dates.push(d);
      }
      dates.sort();
    }
    const prevDates = Array.isArray(this.dateList) ? this.dateList : [];
    if (prevDates.length !== dates.length || prevDates.some((d, i) => d !== dates[i])) {
      this.dateList = dates;
      this.render();
      return true;
    }
    for (const dayEl of this.$$('chat-day') || []) {
      dayEl.peerLastReadId = rm.peerLastReadId;
      if (dayEl._logsInit) {
        if (rm.feedCursorMode) {
          if (force) dayEl._syncFromPreloaded?.();
        }
        else if (rm.threadMessagesByDay?.get(dayEl.day)?.length) {
          dayEl._onLogsChangedRun?.();
        }
      }
    }
    return false;
  },
  async _fetchNewLogsDelta() {
    if (!this.$item || this.isForeignUser) return false;
    const rm = rMemo(this);
    if (!rm.feedCursorMode || !rm.logsMaxTime)
      return this.refreshDates();
    const source = (await this._resolveLogsSource()) || this.$item;
    const res = await source.fetch('logs', {
      mode: 'feed',
      afterTime: rm.logsMaxTime,
      afterId: rm.logsMaxId || 0,
      limit: 50,
      ...this._feedLogBaseParams(),
    }).catch(() => null);
    const rows = Array.isArray(res?.rows) ? res.rows : [];
    if (!rows.length) return false;
    const lastRow = rows[rows.length - 1];
    rm.logsMaxTime = Math.max(rm.logsMaxTime || 0, Number(lastRow?.time) || 0);
    rm.logsMaxId = Math.max(rm.logsMaxId || 0, Number(lastRow?.logId) || 0);
    const byDay = new Map();
    for (const r of rows) {
      const d = r?.day || this._localDayOf(r?.time);
      if (!d) continue;
      let arr = byDay.get(d);
      if (!arr) { arr = []; byDay.set(d, arr); }
      arr.push(r);
      const pre = rm.preloadedLogsByDay?.get(d) || [];
      if (!pre.some(p => (p.logId && r.logId && p.logId === r.logId) || (p.logsFilePath && r.logsFilePath && p.logsFilePath === r.logsFilePath))) {
        if (rm.preloadedLogsByDay)
          rm.preloadedLogsByDay.set(d, [...pre, r]);
      }
    }
    for (const [day, dayRows] of byDay.entries()) {
      if (!this.dateList.includes(day))
        this._appendDayIncrementally(day);
      const dayEl = [...(this.$$('chat-day') || [])].find(d => d.day === day);
      if (dayEl)
        await dayEl.appendLogRows?.(dayRows);
    }
    return true;
  },
  async pollDelta() {
    if (!this.$item) return false;
    const rm = rMemo(this);
    let hadData = false;
    try {
      if (this.isDialogFeed && typeof this.$item.fetch === 'function') {
        const isDm = Boolean(this.isPrivateFeed);
        const res = await this.$item.fetch('chat_messages_list', {
          kind: isDm ? 'dm' : 'twin',
          ...(isDm ? { peerId: this.$item.id } : {}),
          ...(rm.msgsMaxId > 0 ? { afterId: rm.msgsMaxId, limit: 60 } : { limit: 60 }),
        }).catch(() => null);
        const msgs = Array.isArray(res?.messages) ? res.messages : [];
        const tid = res?.thread?.id || rm.threadId || '';
        for (const m of msgs) {
          if (Number(m?.id) > 0 && !(rm.threadMessages || []).some(x => Number(x?.id) === Number(m.id))) {
            this.applyIncomingMessage(m, tid);
            hadData = true;
          }
        }
        this._markThreadReadIfNeeded(res);
      }
      if (!this.isForeignUser && rm.feedCursorMode) {
        if (await this._fetchNewLogsDelta())
          hadData = true;
      }
    } catch { /* ignore */ }
    return hadData;
  },
  async loadOlder() {
    const rm = rMemo(this);
    if (rm.loadingOlder || (!rm.logsHasMore && !rm.msgsHasMore) || !this.$item) return false;
    rm.loadingOlder = true;
    try {
      const source = (await this._resolveLogsSource()) || this.$item;
      const logsReq = (!this.isForeignUser && rm.logsHasMore && rm.logsCursorTime > 0)
        ? source.fetch('logs', {
            mode: 'feed',
            limit: 60,
            beforeTime: rm.logsCursorTime,
            beforeId: rm.logsCursorId || 0,
            ...this._feedLogBaseParams(),
          }).catch(() => null)
        : Promise.resolve(null);
      const isDm = Boolean(this.isPrivateFeed);
      const msgsReq = (this.isDialogFeed && rm.msgsHasMore && rm.msgsCursorId > 0 && typeof this.$item.fetch === 'function')
        ? this.$item.fetch('chat_messages_list', {
            kind: isDm ? 'dm' : 'twin',
            ...(isDm ? { peerId: this.$item.id } : {}),
            beforeId: rm.msgsCursorId,
            limit: 60,
          }).catch(() => null)
        : Promise.resolve(null);
      const [logsRes, msgsRes] = await Promise.all([logsReq, msgsReq]);
      const olderRows = Array.isArray(logsRes?.rows) ? logsRes.rows : [];
      const olderMsgs = Array.isArray(msgsRes?.messages) ? msgsRes.messages : [];
      if (logsRes) {
        rm.logsHasMore = Boolean(logsRes.hasMore);
        if (olderRows.length) {
          rm.logsCursorTime = Number(olderRows[0].time) || rm.logsCursorTime;
          rm.logsCursorId = Number(olderRows[0].logId) || rm.logsCursorId;
        }
      }
      if (msgsRes) {
        rm.msgsHasMore = Boolean(msgsRes.hasMore);
        const pos = olderMsgs.filter(m => Number(m?.id) > 0);
        if (pos.length)
          rm.msgsCursorId = Number(pos[0].id);
      }
      if (!olderRows.length && !olderMsgs.length) return false;
      const touchedDays = new Set();
      const newDays = new Set();
      rm.preloadedLogsByDay ??= new Map();
      for (const r of olderRows) {
        const d = r?.day || this._localDayOf(r?.time);
        if (!d) continue;
        touchedDays.add(d);
        if (!this.dateList.includes(d)) newDays.add(d);
        const cur = rm.preloadedLogsByDay.get(d) || [];
        if (!cur.some(p => (p.logId && r.logId && p.logId === r.logId) || (p.logsFilePath && r.logsFilePath && p.logsFilePath === r.logsFilePath)))
          rm.preloadedLogsByDay.set(d, [r, ...cur]);
      }
      if (olderMsgs.length) {
        const existingIds = new Set((rm.threadMessages || []).map(m => Number(m?.id)).filter(Boolean));
        const toAdd = olderMsgs.filter(m => !existingIds.has(Number(m?.id)));
        if (toAdd.length) {
          rm.threadMessages = [...toAdd, ...(rm.threadMessages || [])];
          this._syncThreadByDay();
          for (const m of toAdd) {
            const d = this._localDayOf(m.created);
            if (!d) continue;
            touchedDays.add(d);
            if (!this.dateList.includes(d)) newDays.add(d);
          }
        }
      }
      const prevScrollTop = this.scrollTop;
      if (newDays.size) {
        this.dateList = [...new Set([...this.dateList, ...newDays])].sort();
        this.render();
      }
      for (const d of touchedDays) {
        if (newDays.has(d)) continue;
        const dayEl = [...(this.$$('chat-day') || [])].find(el => el.day === d);
        dayEl?._syncFromPreloaded?.();
      }
      requestAnimationFrame(() => {
        if (Math.abs(this.scrollTop - prevScrollTop) > 2)
          this.scrollTop = prevScrollTop;
      });
      return true;
    }
    finally {
      rm.loadingOlder = false;
    }
  },
  get onChanged() {
    if (!this._onChangedFn) {
      this._onChangedFn = () => {
        const rm = rMemo(this);
        if (rm.feedCursorMode && rm.initialFeedLoaded)
          this.debounce('chat-ribbon-delta', () => this._fetchNewLogsDelta(), 60);
        else
          this.debounce('chat-ribbon-dates', () => this.refreshDates(), 80);
      };
    }
    return this._onChangedFn;
  },
  _ensureDatesWatch() {
    if (this._datesWatch) return this._datesWatch;
    const token = (this._watchToken = (this._watchToken || 0) + 1);
    this._datesWatch = this.refreshDates().then(() => {
      if (!this.isConnected || this._watchToken !== token) return;
      this.$item?.listen?.('changed', this.onChanged);
    });
    if (!this._onRoleEvt && globalThis.WORK?.authEvents) {
      this._onRoleEvt = () => {
        if (this.$item && this._lastRole && this.activeRole !== this._lastRole) {
          this.$pdp?._refreshCanLocalFeed?.();
          this.refreshFeed();
        }
      };
      globalThis.WORK.authEvents.addEventListener('role', this._onRoleEvt);
    }
    return this._datesWatch;
  },
  get dates() {
    this._ensureDatesWatch();
    return this.dateList;
  },
  detached() {
    this._watchToken = (this._watchToken || 0) + 1;
    this.$item?.unlisten?.('changed', this.onChanged);
    if (this._listenedSource && this._listenedSource !== this.$item) this._listenedSource.unlisten?.('changed', this.onChanged);
    this._listenedSource = null;
    if (this._onRoleEvt && globalThis.WORK?.authEvents) {
      globalThis.WORK.authEvents.removeEventListener('role', this._onRoleEvt);
      this._onRoleEvt = null;
    }
    const rm = rMemo(this);
    rm.preloadedLogsByDay?.clear?.();
    rm.preloadedLogsByDay = null;
    rm.threadMessagesByDay?.clear?.();
    rm.threadMessagesByDay = null;
    rm.threadMessages = [];
    this._datesWatch = null;
  }
});
ODA({
  is: 'chat-day',
  template: /* html */`
        <style>
            :host{
                @apply --vertical;
                @apply --no-flex;
     
            }
            .day-ribbon{
                gap: 8px;
                padding: 8px 12px;
                opacity: 1;
            }
            .label{
                font-size: x-small;
                align-self: center;
                align-items: center;
                text-align: center;
                border-radius: 16px;
                padding: 4px;
                z-index: 2;
                pointer-events: auto;
            }
            .date-line{
                top: 4px;
                position: sticky;
                align-items: center;
                width: 100%;
                z-index: 2;
                pointer-events: none;
                margin-bottom: 4px;
            }
        </style>
        <div no-flex vertical class="date-line" center>
            <div class="label" raised horizontal accent-invert>
                <label flex style="padding: 0px 4px;">{{label}}</label>
            </div>
        </div>

        <div class="day-ribbon" flex vertical>
            <chat-item @tap="setFocus"
                ~for="logs"
                :$item="$for.item"
                :is-dm="isDmFeed"
                :peer-last-read-id="peerLastReadId"
                :group-first="_isGroupFirst($for.index)"
                :group-last="_isGroupLast($for.index)"
                ></chat-item>
        </div>
    `,
  get isDmFeed() {
    return Boolean(this.$pdp?.isPrivateFeed);
  },
  get peerLastReadId() {
    return Number(this.$pdp?._peerLastReadId) || 0;
  },
  _itemGroupInfo(it) {
    if (!it) return null;
    const row = it.logRow || it.DATA?.logRow;
    const ext = String(row?.ext || it.ext || '').toLowerCase();
    const p = String(row?.path || it.path || it.id || '');
    if (ext === 'task' || ext === 'call' || ext === 'operation' || ext === 'object' || p.endsWith('.task') || p.endsWith('.call'))
      return null;
    const sender = String(row?.sender || row?.chatMessage?.sender || '').trim();
    if (!sender) return null;
    return { sender, time: this._logItemTime(it) };
  },
  _isGroupFirst(idx) {
    const items = Array.isArray(this.logItems) ? this.logItems : [];
    const cur = this._itemGroupInfo(items[idx]);
    if (!cur) return true;
    const prev = idx > 0 ? this._itemGroupInfo(items[idx - 1]) : null;
    if (!prev || prev.sender !== cur.sender) return true;
    if (cur.time && prev.time && Math.abs(cur.time - prev.time) > 5 * 60 * 1000) return true;
    return false;
  },
  _isGroupLast(idx) {
    const items = Array.isArray(this.logItems) ? this.logItems : [];
    const cur = this._itemGroupInfo(items[idx]);
    if (!cur) return true;
    const next = idx + 1 < items.length ? this._itemGroupInfo(items[idx + 1]) : null;
    if (!next || next.sender !== cur.sender) return true;
    if (next.time && cur.time && Math.abs(next.time - cur.time) > 5 * 60 * 1000) return true;
    return false;
  },
  get expanderIcon() {
    return this.expanded ? 'icons:chevron-right:90' : 'icons:chevron-right';
  },
  get last() {
    let dates = this.$pdp.dates;
    if (dates?.then) return dates.then(days => days.last === this.day);
    return dates?.last === this.day;
  },
  day: '',
  setFocus(e) {
    this.$pdp.focusedItem = e.target.$item;
  },
  expanded: true,
  logItems: [],
  _logsFolder: null,
  _logsInit: false,
  _logsInitPromise: null,
  _logsListenersHooked: false,
  _dayFolderHooked: false,
  _expandedTaskKey: '',
  _logItemTime(f) {
    if (!f) return 0;
    const st = SORT_TIMES.get(f);
    if (Number.isFinite(st) && st > 0) return st;
    const isProxyItem = Boolean(typeof f.fetch === 'function' || f.short);
    const rowTime = !isProxyItem ? Number(f.logRow?.time || f.DATA?.logRow?.time || 0) : 0;
    if (rowTime > 0) return rowTime;
    const idPrefix = parseInt(String(f.id || '').split('.')[0], 10);
    if (idPrefix > 0) return idPrefix;
    const pathMatch = String(f.path || '').match(/\/(\d{10,16})\.[^/]+$/);
    if (pathMatch) return parseInt(pathMatch[1], 10) || 0;
    return 0;
  },
  _sortLogFiles(files) {
    const taskTimeByKey = new Map();
    for (const f of files) {
      const row = f?.logRow || f?.DATA?.logRow;
      if (row?.chatMessage) continue;
      const tk = taskKeyOf(row?.path || f?.path || f?.id);
      if (!tk) continue;
      const t = this._logItemTime(f);
      if (t > 0) taskTimeByKey.set(tk, t);
    }
    const effTime = f => {
      const t = this._logItemTime(f);
      const tp = f?.logRow?.chatMessage?.taskPath || f?.logRow?.chatMessage?.meta?.taskPath;
      if (tp) {
        const tk = taskKeyOf(tp);
        const tt = tk ? taskTimeByKey.get(tk) : 0;
        if (tt > 0 && (!t || t >= tt)) return tt - 1;
      }
      return t;
    };
    return files.slice().sort((a, b) => {
      const ta = effTime(a);
      const tb = effTime(b);
      if (ta && tb && ta !== tb) return ta - tb;
      const aTp = a?.logRow?.chatMessage?.taskPath || a?.logRow?.chatMessage?.meta?.taskPath;
      const bTp = b?.logRow?.chatMessage?.taskPath || b?.logRow?.chatMessage?.meta?.taskPath;
      const aTk = taskKeyOf(a?.logRow?.path || a?.path || a?.id);
      const bTk = taskKeyOf(b?.logRow?.path || b?.path || b?.id);
      if (aTp && bTk && taskKeyOf(aTp) === bTk) return -1;
      if (bTp && aTk && taskKeyOf(bTp) === aTk) return 1;
      return String(a?.id || '') < String(b?.id || '') ? -1 : 1;
    });
  },
  _isMatchingTaskItem(it, key, fileId = '') {
    if (!it) return false;
    if (fileId && it.id === fileId) return true;
    if (!key) return false;
    return taskKeyOf(it.logRow?.path || it.path || it.id) === key || String(it.id || '').replace(/\.logs$/i, '.task') === key;
  },
  _syncExpandedTaskCard() {
    const key = this._expandedTaskKey;
    const cards = [...(this.$$('chat-item') || [])];
    if (!key) return;
    for (const c of cards) {
      const match = this._isMatchingTaskItem(c.$item, key);
      if (match && !c.expanded) c.expanded = true;else if (!match && c.expanded) c.expanded = false;
    }
  },
  async _dedupeLogFiles(files) {
    const seen = new Set();
    const result = [];
    for (const f of files) {
      let key = f?.id;
      if (typeof f?.load === 'function') {
        try {
          const raw = await f.load();
          const row = typeof raw === 'string' ? JSON.parse(raw) : raw;
          // Записи файлов из контекста задачи — только внутри её карточки, не отдельными карточками.
          if (row?.mainContext) continue;
          // задача, принятая в ленту напрямую (adoptTask), — карточка уже есть; запись журнала о ней не дублируем
          if (row?.ext === 'task' && this._adopted?.has(taskKeyOf(row.path))) continue;
          if (row?.path) key = row.path;
        } catch {/* skip */}
      }
      if (!key || seen.has(key)) continue;
      seen.add(key);
      result.push(f);
    }
    // принятые напрямую задачи в журнале дня могут ещё не появиться — не теряем их при перечитывании ленты
    for (const f of this._adopted?.values() || []) if (!result.some(r => r?.id === f.id)) result.push(f);
    return this._sortLogFiles(result);
  },
  /**
   * Принять только что созданную задачу в ленту дня сразу по её файлу: карточка раскрывается, не дожидаясь записи
   * журнала. Резолвится, когда форма задачи нарисована (до этого чат держит экран «создаю задачу»).
   */
  async adoptTask(file) {
    if (!this._logsInit) this._ensureLogsInit();
    if (this._logsInitPromise) await Promise.race([this._logsInitPromise, sleep(400)]).catch(() => {});
    const key = taskKeyOf(file.path) || String(file.id);
    if (!SORT_TIMES.has(file)) SORT_TIMES.set(file, this._logItemTime(file) || Date.now());
    this._expandedTaskKey = key;
    (this._adopted ??= new Map()).set(key, file);
    const isSameTask = it => this._isMatchingTaskItem(it, key, file.id);
    const filtered = (this.logItems || []).filter(it => !isSameTask(it));
    this.logItems = this._sortLogFiles([...filtered, file]);
    this.expanded = true;
    this.render();
    this._scrollRibbonDown();
    for (let i = 0; i < 60; i++) {
      const allCards = [...(this.$$('chat-item') || [])];
      const card = allCards.find(el => isSameTask(el.$item));
      if (card) {
        for (const other of allCards) {
          if (other !== card && other.expanded) other.expanded = false;
        }
        card.expanded = true;
        setTimeout(() => card.scrollIntoView?.({ behavior: 'smooth', block: 'center' }), 80);
        for (let j = 0; j < 30; j++) {
          if (card.$('.body > *')?.data) break;
          await new Promise(r => setTimeout(r, 50));
        }
        return true;
      }
      await new Promise(r => setTimeout(r, 50));
    }
    throw new Error('карточка задачи не появилась в ленте');
  },
  _scrollRibbonDown() {
    const rib = this.$pdp?.ribbon;
    if (rib && rMemo(rib).scrollDown) {
      setTimeout(() => {
        if (rib.isConnected && rMemo(rib).scrollDown) {
          rMemo(rib).savedScrollTop = 0;
          rMemo(rib).scrolledUp = false;
          rib.scrollTop = 0;
          rib.dispatchEvent(new CustomEvent('ribbon-scroll', { detail: { scrolledUp: false }, bubbles: true, composed: true }));
        }
      }, 0);
    }
  },
  _wrapLogRow(row) {
    if (!row) return row;
    if (typeof row.load === 'function' && !row.logsFilePath && !row.DATA?.logsFilePath) return row;
    const rawRow = row.DATA?.logsFilePath ? {
      ...row.DATA
    } : row;
    const uid = rawRow.sender || 'system';
    const id = `${rawRow.time || 0}.${uid}.logs`;
    this._wrappedById ??= new Map();
    const existing = this._wrappedById.get(id);
    if (existing) {
      existing.logRow = rawRow;
      return existing;
    }
    const wrapped = {
      id,
      name: id,
      ext: 'logs',
      path: rawRow.logsFilePath || `/${id}`,
      logRow: rawRow,
      load: async () => ({
        ...(wrapped.logRow || rawRow)
      })
    };
    this._wrappedById.set(id, wrapped);
    return wrapped;
  },
  _wrapThreadMessage(msg) {
    if (!msg || !msg.id) return null;
    const id = `chatmsg.${msg.id}.msg`;
    this._wrappedById ??= new Map();
    const nodeLabel = this.$pdp?.$item?.DATA?.label || this.$pdp?.$item?.label || this.$pdp?.$item?.id || '';
    const enriched = {
      ...msg,
      nodeLabel
    };
    const rawRow = {
      time: msg.created || Date.now(),
      sender: msg.sender,
      content: msg.content || '',
      kind: msg.kind || 'text',
      includes: (msg.attachments || []).map(a => a.path).filter(Boolean),
      chatMessage: enriched
    };
    const existing = this._wrappedById.get(id);
    if (existing) {
      SORT_TIMES.set(existing, rawRow.time);
      existing.logRow = rawRow;
      return existing;
    }
    const wrapped = {
      id,
      name: id,
      ext: 'msg',
      path: '',
      logRow: rawRow,
      load: async () => ({
        ...(wrapped.logRow || rawRow)
      })
    };
    SORT_TIMES.set(wrapped, rawRow.time);
    this._wrappedById.set(id, wrapped);
    return wrapped;
  },
  _syncCardWithWrapped(wrapped, prevId = '') {
    if (!wrapped?.id) return;
    for (const card of this.$$?.('chat-item') || []) {
      if (card.$item === wrapped || card.$item?.id === wrapped.id || (prevId && card.$item?.id === prevId)) {
        card.$item = wrapped;
        card.log = { ...wrapped.logRow };
        card.invalidate?.('log', 'logContent', 'isEdited', 'isPending', 'sendError', 'hasLinkedTask', 'isReadByPeer', 'cmId', 'attachmentItems', 'replyInfo', 'shortTime');
        card.render?.();
      }
    }
  },
  _appendItemsIncrementally(newWrappedItems) {
    const incoming = (Array.isArray(newWrappedItems) ? newWrappedItems : []).filter(Boolean);
    if (!incoming.length) return false;
    const prev = Array.isArray(this.logItems) ? this.logItems : [];
    const seenIds = new Set(prev.map(it => it?.id).filter(Boolean));
    const seenTasks = new Set(prev.map(it => taskKeyOf(it?.logRow?.path || it?.path || it?.id)).filter(Boolean));
    const toAdd = [];
    for (const w of incoming) {
      if (w.id && seenIds.has(w.id)) continue;
      const tk = taskKeyOf(w.logRow?.path || w.path || w.id);
      if (tk && (seenTasks.has(tk) || this._adopted?.has(tk))) continue;
      if (w.id) seenIds.add(w.id);
      if (tk) seenTasks.add(tk);
      toAdd.push(w);
    }
    if (!toAdd.length) return false;
    const sortedNew = this._sortLogFiles(toAdd);
    const prevLastTime = prev.length ? this._logItemTime(prev[prev.length - 1]) : 0;
    const firstNewTime = this._logItemTime(sortedNew[0]);
    const canAppendEnd = !prev.length || (firstNewTime >= prevLastTime);
    const forWrap = this.$?.('.day-ribbon for-contents') || this.$?.('for-contents');
    if (canAppendEnd && forWrap && (forWrap.isForContents || forWrap.nodeType === 42) && forWrap.__vnode__ && forWrap.childNodes.length === prev.length) {
      const raw = this.logItems?.[globalThis.R || Symbol.for('R')]?.target || this.logItems;
      if (Array.isArray(raw)) {
        const prevLen = raw.length;
        for (const w of sortedNew)
          raw[raw.length] = w;
        if (prevLen > 0) {
          const prevLastEl = forWrap.childNodes[prevLen - 1];
          if (prevLastEl) {
            prevLastEl.groupLast = this._isGroupLast(prevLen - 1);
            prevLastEl.render?.();
          }
        }
        const prevFor = forWrap.$for;
        for (let pos = prevLen; pos < raw.length; pos++) {
          const el = forWrap.__vnode__.createElement();
          if (prevFor) {
            let target = el.$for = Object.assign({}, prevFor);
            while (target.$for) target = target.$for = Object.assign({}, target.$for);
            target.$for = { item: raw[pos], index: pos, items: this.logItems };
          } else {
            el.$for = { item: raw[pos], index: pos, items: this.logItems };
          }
          forWrap.appendChild(el);
          el.render?.();
        }
        this._scrollRibbonDown();
        return true;
      }
    }
    this.logItems = this._sortLogFiles([...prev, ...sortedNew]);
    this.render();
    this._scrollRibbonDown();
    return true;
  },
  async appendLogRows(rawRows) {
    if (!this._logsInit) {
      this._ensureLogsInit();
      return false;
    }
    const rows = Array.isArray(rawRows) ? rawRows : [];
    if (!rows.length) return false;
    const isDialogMetaRow = r => {
      const p = String(r?.path || '').trim().replace(/\\/g, '/');
      if (p) {
        if (/(?:^|\/)(?:class\.js|readme\.md)$/i.test(p)) return true;
        if (/\/history\/\d{4}-\d{2}-\d{2}\/\d+\.[^/]+\.js$/i.test(p)) return true;
        if (/\/#(?:secret|system)\//i.test(p) && !/\.task$/i.test(p)) return true;
      }
      if (!String(r?.content || '').trim() && Array.isArray(r?.includes) && r.includes.length) {
        if (r.includes.every(inc => /(?:^|\/)(?:class\.js|readme\.md)$/i.test(String(inc || '').trim().replace(/\\/g, '/')))) return true;
      }
      return false;
    };
    const hasVisibleRowPayload = r => {
      if (!r || r.mainContext) return false;
      const wantCh = String(this.$pdp?.$pdp?.channel || this.$pdp?.channel || '').trim();
      const rowCh = String(r.channel || r.meta?.channel || '').trim();
      if (wantCh ? rowCh !== wantCh : Boolean(rowCh)) return false;
      if (!this.$pdp?.isLocalFeed && isDialogMetaRow(r)) return false;
      if (r.path || r.ext || r.chatMessage?.kind === 'approval') return true;
      if (String(r.content || '').trim()) return true;
      if (Array.isArray(r.includes) ? r.includes.length > 0 : Boolean(String(r.includes || '').trim())) return true;
      return false;
    };
    const wrapped = rows.filter(hasVisibleRowPayload).map(r => this._wrapLogRow(r)).filter(f => f?.id?.endsWith?.('.logs') || f?.id?.endsWith?.('.task'));
    const changed = this._appendItemsIncrementally(wrapped);
    await this._expandCreatedTask();
    return changed;
  },
  async _syncFromPreloaded() {
    if (!this._logsInit) return this._ensureLogsInit();
    const items = await this._fetchLogFiles();
    const prev = Array.isArray(this.logItems) ? this.logItems : [];
    const sigOf = it => `${it?.id || ''}|${it?.logRow?.content || ''}|${it?.logRow?.chatMessage?.meta?.editedAt || ''}|${it?.logRow?.chatMessage?.meta?.status || ''}|${it?.logRow?.chatMessage?.meta?.pending ? 1 : 0}|${it?.logRow?.chatMessage?.meta?.sendError || ''}`;
    const sameList = prev.length === items.length && items.every((it, idx) => (it === prev[idx] || (it?.id && it.id === prev[idx]?.id)) && sigOf(it) === sigOf(prev[idx]));
    if (sameList) return;
    const prevIds = new Set(prev.map(it => it?.id).filter(Boolean));
    const onlyAppended = prev.length > 0 && items.length > prev.length && prev.every((it, idx) => it?.id === items[idx]?.id && sigOf(it) === sigOf(items[idx]));
    if (onlyAppended) {
      this._appendItemsIncrementally(items.slice(prev.length).filter(it => !prevIds.has(it?.id)));
      return;
    }
    this.logItems = items;
    this.render();
    this._syncExpandedTaskCard();
  },
  upsertThreadMessage(msg) {
    if (!msg || !msg.id) return;
    if (!this._logsInit) {
      this._ensureLogsInit();
      return;
    }
    const w = this._wrapThreadMessage(msg);
    if (!w) return;
    const prev = Array.isArray(this.logItems) ? this.logItems : [];
    const idx = prev.findIndex(it => it?.id === w.id || (msg.meta?.clientNonce && it?.logRow?.chatMessage?.meta?.clientNonce === msg.meta.clientNonce));
    if (idx >= 0) {
      const raw = this.logItems?.[globalThis.R || Symbol.for('R')]?.target || this.logItems;
      if (Array.isArray(raw)) raw[idx] = w;
      this._syncCardWithWrapped(w);
      return;
    }
    this._appendItemsIncrementally([w]);
  },
  replaceOptimisticMessage(clientNonce, saved) {
    if (!saved) return;
    if (!this._logsInit) {
      this._ensureLogsInit();
      return;
    }
    const w = this._wrapThreadMessage(saved);
    if (!w) return;
    const prev = Array.isArray(this.logItems) ? this.logItems : [];
    const optIdx = clientNonce ? prev.findIndex(it => it?.logRow?.chatMessage?.meta?.clientNonce === clientNonce) : -1;
    const dupIdx = prev.findIndex(it => it?.id === w.id);
    if (optIdx >= 0 && dupIdx < 0) {
      const oldOpt = prev[optIdx];
      const oldId = oldOpt?.id || '';
      if (oldId && oldId !== w.id && this._wrappedById instanceof Map) this._wrappedById.delete(oldId);
      const raw = this.logItems?.[globalThis.R || Symbol.for('R')]?.target || this.logItems;
      if (Array.isArray(raw)) raw[optIdx] = w;
      this._syncCardWithWrapped(w, oldId);
      return;
    }
    if (optIdx < 0 && dupIdx < 0) {
      this._appendItemsIncrementally([w]);
      return;
    }
    const copy = [...prev];
    if (optIdx >= 0 && dupIdx >= 0 && optIdx !== dupIdx) {
      const oldOpt = copy[optIdx];
      copy.splice(optIdx, 1);
      if (oldOpt?.id && this._wrappedById instanceof Map) this._wrappedById.delete(oldOpt.id);
    } else if (dupIdx >= 0) {
      copy[dupIdx] = w;
    }
    this.logItems = this._sortLogFiles(copy);
    this.render();
    this._syncCardWithWrapped(w);
  },
  removeOptimisticByNonce(clientNonce) {
    if (!clientNonce || !Array.isArray(this.logItems)) return;
    const next = this.logItems.filter(it => {
      const match = it?.logRow?.chatMessage?.meta?.clientNonce === clientNonce;
      if (match && it?.id && this._wrappedById instanceof Map) this._wrappedById.delete(it.id);
      return !match;
    });
    if (next.length !== this.logItems.length) {
      this.logItems = next;
      this.render();
    }
  },
  removeThreadMessage(messageId) {
    const idStr = `chatmsg.${Number(messageId)}.msg`;
    if (this._wrappedById instanceof Map) this._wrappedById.delete(idStr);
    if (!Array.isArray(this.logItems)) return;
    const next = this.logItems.filter(it => it?.id !== idStr);
    if (next.length !== this.logItems.length) {
      this.logItems = next;
      this.render();
    }
  },
  async _bindLogsFolder() {
    const source = await Promise.resolve(this.logsSource);
    return !!source;
  },
  async _fetchLogFiles() {
    const source = await Promise.resolve(this.logsSource);
    if (!source) return [];
    const role = this.$pdp?.$item?.role || '';
    const uid = WORK.uid || '';
    const local = this.$pdp?.isLocalFeed ? {
      local: 1,
      feedMode: 'local'
    } : {
      feedMode: 'dialog'
    };
    let rows = [];
    if (!this.$pdp?.isForeignUser) {
      if (this.$pdp?._feedCursorMode && this.$pdp?._preloadedLogsByDay instanceof Map && !this._forceFullFetch) {
        rows = this.$pdp._preloadedLogsByDay.get(this.day) || [];
      } else {
        try {
          if (typeof source.fetch === 'function') rows = await source.fetch('logs', {
            mode: 'bodies',
            day: this.day,
            role,
            uid,
            ...local
          });else if (typeof source.logs === 'function') rows = await source.logs({
            mode: 'bodies',
            day: this.day,
            role,
            uid,
            ...local
          });
        } catch {
          rows = [];
        }
      }
    }
    if (!Array.isArray(rows)) rows = [];
    const isDialogMetaRow = r => {
      const p = String(r?.path || '').trim().replace(/\\/g, '/');
      if (p) {
        if (/(?:^|\/)(?:class\.js|readme\.md)$/i.test(p)) return true;
        if (/\/history\/\d{4}-\d{2}-\d{2}\/\d+\.[^/]+\.js$/i.test(p)) return true;
        if (/\/#(?:secret|system)\//i.test(p) && !/\.task$/i.test(p)) return true;
      }
      if (!String(r?.content || '').trim() && Array.isArray(r?.includes) && r.includes.length) {
        if (r.includes.every(inc => /(?:^|\/)(?:class\.js|readme\.md)$/i.test(String(inc || '').trim().replace(/\\/g, '/')))) return true;
      }
      return false;
    };
    const hasVisibleRowPayload = r => {
      if (!r) return false;
      const wantCh = String(this.$pdp?.$pdp?.channel || this.$pdp?.channel || '').trim();
      const rowCh = String(r.channel || r.meta?.channel || '').trim();
      if (wantCh ? rowCh !== wantCh : Boolean(rowCh)) return false;
      if (!this.$pdp?.isLocalFeed && isDialogMetaRow(r)) return false;
      if (r.path || r.ext || r.chatMessage?.kind === 'approval') return true;
      if (String(r.content || '').trim()) return true;
      if (Array.isArray(r.includes) ? r.includes.length > 0 : Boolean(String(r.includes || '').trim())) return true;
      return false;
    };
    const files = rows.filter(hasVisibleRowPayload).map(r => this._wrapLogRow(r)).filter(f => f?.id?.endsWith?.('.logs') || f?.id?.endsWith?.('.task'));
    if (!this.$pdp?.isLocalFeed && typeof this.$pdp?.threadMessagesForDay === 'function') {
      const taskKeys = new Set(rows.map(r => taskKeyOf(r?.path)).filter(Boolean));
      for (const f of this._adopted?.values() || []) {
        const tk = taskKeyOf(f?.path || f?.id);
        if (tk) taskKeys.add(tk);
      }
      const msgs = this.$pdp.threadMessagesForDay(this.day);
      for (const m of msgs) {
        if (m.meta?.deleted) continue;
        if (m.taskPath && m.sender === '$twin' && taskKeys.has(taskKeyOf(m.taskPath))) continue;
        if (!String(m.content || '').trim() && !m.attachments?.length && m.kind !== 'approval') continue;
        if (m.sender !== '$twin' && m.kind === 'text' && rows.some(r => r?.sender === m.sender && String(r?.content || '').trim() === String(m.content || '').trim() && Math.abs((Number(r?.time) || 0) - (Number(m.created) || 0)) < 5000)) continue;
        const w = this._wrapThreadMessage(m);
        if (w) files.push(w);
      }
    }
    return this._dedupeLogFiles(this._sortLogFiles(files));
  },
  /**
   * Раскрыть карточку только что созданной задачи. Строго та, что создана: по имени файла .task;
   * пока путь неизвестен — только новая запись моего авторства, которой не было в ленте до отправки.
   * «Ближайшая по времени» не подходит: раскрывалась последняя прежняя задача (см. chat-task.js).
   */
  async _expandCreatedTask(file) {
    const chat = this.$pdp.$pdp;
    if (!chat?.awaitTask || !chat?._awaitingLogExpand) return;
    const day = taskDayOf(chat._awaitTaskPath);
    if (day && this.day !== day) return;
    const want = {
      key: chat._awaitTaskKey || '',
      known: chat._awaitKnown || new Set(),
      uid: WORK.uid
    };
    const loadRow = async f => {
      try {
        const raw = await f.load();
        return typeof raw === 'string' ? JSON.parse(raw) : raw;
      } catch {
        return null;
      }
    };
    let hit = null;
    let hitRow = null;
    for (const f of file ? [file] : this.logItems) {
      if (want.known.has(String(f?.id || ''))) continue;
      const row = await loadRow(f);
      const rowKey = taskKeyOf(row?.path || f?.path || f?.id);
      if (rowKey && want.known.has(rowKey)) continue;
      if (isCreatedTask(f, row, want)) {
        hit = f;
        hitRow = row;
        break;
      }
    }
    if (!hit) return;
    const hitKey = taskKeyOf(hitRow?.path || hit?.path || hit?.id) || String(hit.id || '').replace(/\.logs$/i, '.task');
    if (hitKey) this._expandedTaskKey = hitKey;
    // день мог быть свёрнут, карточка рисуется после render — ждём её появления
    if (!this.expanded) this.expanded = true;
    this.render();
    for (let i = 0; i < 30; i++) {
      const allCards = [...this.$$('chat-item')];
      const card = allCards.find(el => el.$item?.id === hit.id || hitKey && this._isMatchingTaskItem(el.$item, hitKey));
      if (card) {
        for (const other of allCards) {
          if (other !== card && other.expanded) other.expanded = false;
        }
        card.expanded = true;
        chat.awaitTask = false;
        chat._awaitingLogExpand = false;
        chat._awaitTaskPath = '';
        chat._awaitTaskKey = '';
        chat._awaitKnown = null;
        clearTimeout(chat._awaitTimer);
        return;
      }
      await new Promise(r => setTimeout(r, 50));
    }
  },
  async _onLogsChangedRun() {
    if (!this._logsInit) return;
    try {
      const items = await this._fetchLogFiles();
      const prev = Array.isArray(this.logItems) ? this.logItems : [];
      const prevLen = prev.length;
      const sigOf = it => `${it?.id || ''}|${it?.logRow?.content || ''}|${it?.logRow?.chatMessage?.meta?.editedAt || ''}|${it?.logRow?.chatMessage?.meta?.status || ''}|${it?.logRow?.chatMessage?.meta?.pending ? 1 : 0}|${it?.logRow?.chatMessage?.meta?.sendError || ''}`;
      const sameList = prev.length === items.length && items.every((it, idx) => (it === prev[idx] || (it?.id && it.id === prev[idx]?.id)) && sigOf(it) === sigOf(prev[idx]));
      if (!sameList) {
        const onlyAppended = prev.length > 0 && items.length > prev.length && prev.every((it, idx) => (it === items[idx] || (it?.id && it.id === items[idx]?.id)) && sigOf(it) === sigOf(items[idx]));
        if (onlyAppended) {
          this._appendItemsIncrementally(items.slice(prev.length));
        } else {
          this.logItems = items;
          this.render();
          for (const it of items) {
            if (it?.id?.startsWith?.('chatmsg.')) this._syncCardWithWrapped(it);
          }
          this._syncExpandedTaskCard();
          if (items.length > prevLen) this._scrollRibbonDown();
        }
      }
      await this._expandCreatedTask();
    } catch (err) {
      console.warn('[chat-day] log changed', err);
    }
  },
  _onLogsChanged(e) {
    this._lastChangedEvent = e;
    this.debounce('chat-day-logs', () => this._onLogsChangedRun(this._lastChangedEvent), 30);
  },
  _ensureLogsInit() {
    if (this._logsInit) return this._logsInitPromise;
    this._logsInit = true;
    this._wasInit = true;
    this._logsInitPromise = Promise.resolve(this.logsSource).then(async source => {
      if (!source) return;
      if (!this._logsListenersHooked && !this.$pdp?._feedCursorMode) {
        this._logsListenersHooked = true;
        const onChanged = this._onChangedFn = e => this._onLogsChanged(e);
        this._listened = [source, this.$pdp.$item].filter(Boolean);
        source?.listen?.('changed', onChanged);
        if (this.$pdp.$item && this.$pdp.$item !== source) this.$pdp.$item?.listen?.('changed', onChanged);
      }
      this.logItems = await this._fetchLogFiles();
      this.render();
      this._syncExpandedTaskCard();
      this._scrollRibbonDown();
      await this._expandCreatedTask();
    }).catch(e => {
      console.warn('[chat-day] logs', e.message);
      this._logsInit = false;
    });
    return this._logsInitPromise;
  },
  get logs() {
    this._ensureLogsInit();
    return this.logItems;
  },
  /** День вернули в DOM после снятия подписок — подписаться заново (день, который не открывали, ленту не грузит). */
  attached() {
    if (this._wasInit && !this._logsInit) this._ensureLogsInit();
  },
  /** Снять подписки на ленту: день убрали из DOM — события больше не нужны (иначе копятся по числу дней). */
  detached() {
    for (const target of this._listened || []) target?.unlisten?.('changed', this._onChangedFn);
    this._listened = null;
    this._logsListenersHooked = false;
    this._logsInit = false;
    if (this._logsFolder && this._dayFolderHooked) {
      this._logsFolder.unlisten?.('changed', this._dayHandler);
      this._dayFolderHooked = false;
    }
    this._wrappedById?.clear?.();
  },
  get logsSource() {
    // Каждый узел хранит свою ленту (chatSource = this.path; серверный logs() сам вызывает _logSource),
    // поэтому берём прямо this.$pdp.$item без лишнего roundtrip и без сбоя get_item('/') на корне WORK.
    return this.$pdp?.$item || null;
  },
  get label() {
    let date = new Date(this.day);
    return date.toLocaleDateString(undefined, {
      weekday: "short",
      year: "numeric",
      month: "long",
      day: "numeric"
    });
  }
});
ODA({
  is: 'skill-tree',
  imports: '~/lib//tree.js',
  extends: 'item-tree',
  execute($item) {
    this.$pdp.chat.value = '@' + $item.name;
    this.focusedItem = $item;
    this.executed = true;
  }
});
export default {
  icon: 'icons:question-answer',
  label: 'Чат',
  order: -3,
  default: true,
  component: {
    imports: '/oda//toggle.js, ~/lib//tree.js, ~/lib//chat-item',
    template: /* html */`
        <style>
            :host{
                @apply --vertical;
                overflow: hidden;
                position: relative;
            }
        </style>
        <form-chat flex :$item></form-chat>
    `,
    onHide() {
      const rib = this.$?.('form-chat')?.$?.('oda-chat')?.$?.('#ribbon');
      if (rib && rib.clientHeight > 0 && !rib._wasHidden) {
        rib._savedScrollTop = rib.scrollTop;
        rib._wasHidden = true;
      }
    },
    onShow() {
      const rib = this.$?.('form-chat')?.$?.('oda-chat')?.$?.('#ribbon');
      if (rib) {
        if (rib.$item && rib._lastRole && rib.activeRole !== rib._lastRole) {
          rib.$pdp?._refreshCanLocalFeed?.();
          rib.refreshFeed();
        }
        if (typeof rib.restoreScrollPosition === 'function')
          rib.restoreScrollPosition();
      }
    }
  }
};
