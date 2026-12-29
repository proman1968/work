/**
 * Форма .task (v2): одна шапка (заголовок, статус, кольцо контекста — показ/скрытие доков),
 * лента агента, план, композер; справа — доки (вкладка «Контекст» + файлы, отчёты, сводки).
 * Шапка: развёрнутая в чате (chat-item) — своя, внешняя полоса скрывается (событие own-header, закрытие — close-view);
 * в странице form (work-form) — встраивается в её шапку (slot top-panel), своей нет.
 * Данные — файл задачи (перечитывается по changed), стрим — task.delta в streams[id].
 * Действия ленты вызывают методы шелла (findShell из ui/util.js).
 */
import './ui/feed.js';
import './ui/panel.js';
import './ui/dock.js';
import './ui/voice-ui.js';
import { VoiceController } from './ui/voice.js';
import { collectDocs, computeStats, stableDocs, activityOf, taskFiles, computerUse, browserUse, realPathOfSnapshot } from './ui/docs.js';
import { parseWorkHref, workHref, playTaskCompletionClick } from './ui/util.js';
import { isWorkFileItem } from '/$server/$folder/lib/modal-form.js';
import { openInExplorerTab } from '/$server/$folder/lib/open-tab.js';

/**
 * Клик по WORK-ссылке в markdown (событие md-link от oda-markdown-viewer):
 * всегда открывает документ/файл/класс через стандартное представление в форме (execute / work-form),
 * а не в боковой панели доков.
 */
function onMdLink(e) {
  const {
    href,
    ctrl
  } = e.detail || {};
  const target = !ctrl && parseWorkHref(href);
  if (!target) return;
  e.preventDefault();
  this.openWorkPath(target.path, '', target.nav);
}
export default {
  icon: 'bootstrap:robot',
  hideSingleViewSelector: true,
  // Раскладка единой шапки work-form (декларативный флаг метаданных вида): шапка задачи
  // (slot top-panel) занимает остаток ширины — плашка статуса примыкает к заголовку слева,
  // кнопки действий справа; заголовок формы не растягивается. work-form применяет это
  // своими стилями по флагу активного вида — без inline-override со стороны формы задачи.
  topPanelGrow: true,
  component: {
    imports: 'oda//button, oda//icon, oda//splitter',
    template: /* html */`
        <style>
            :host {
                @apply --horizontal;
                @apply --content;
                overflow: hidden;
                position: relative;
                font-size: 15px;
            }
            .main { min-width: 0; overflow: hidden; position: relative; }
            .scroller { overflow-y: auto; overflow-x: hidden; min-height: 0; }
            .col { width: 100%; max-width: 820px; margin: 0 auto; padding: 16px 16px 8px; box-sizing: border-box; }
            .down.attn { width: auto; padding: 0 14px 0 10px; border-radius: 999px; gap: 6px; font-size: small; }
            .working { @apply --horizontal; @apply --muted; align-items: center; gap: 8px; font-size: small; padding: 10px 0 4px; }
            .bottom { width: 100%; max-width: 820px; margin: 0 auto; padding: 4px 16px 10px; box-sizing: border-box; gap: 8px; position: relative; }
            .down {
                position: absolute; top: -44px; left: 50%; transform: translateX(-50%); z-index: 5;
                width: 34px; height: 34px; border-radius: 50%; @apply --content; @apply --raised; border: 1px solid var(--subtle-border);
            }
            .toast {
                position: absolute; left: 50%; bottom: 130px; transform: translateX(-50%); z-index: 10;
                padding: 6px 14px; border-radius: 999px; font-size: small; @apply --raised; @apply --content;
            }
            .legacy { @apply --muted; font-size: x-small; text-align: center; padding-bottom: 12px; }
            .missing {
                padding: 10px 14px; border-radius: var(--radius-m); border: 1px solid var(--subtle-border);
                background: var(--code-background); @apply --muted; font-size: small; text-align: center; margin-top: 8px;
            }
        </style>
        <div class="main" flex vertical ~if="showMain">
            <microchat-header no-flex ~if="!inForm"></microchat-header>
            <div class="scroller" flex vertical @scroll="onScroll">
                <div class="col">
                    <div class="legacy" ~if="data?.legacy">Задача из прежней версии агента — показана упрощённо; продолжить можно как обычно.</div>
                    <microchat-feed :items="feedItems"></microchat-feed>
                    <div class="missing" ~if="missing">Задача или её узел удалены.</div>
                    <div class="working" ~if="activity && !missing">
                        <oda-icon icon="spinners:3-dots-bounce" :icon-size="16"></oda-icon><span>{{activity.text}}</span>
                    </div>
                </div>
            </div>
            <div class="bottom" vertical no-flex ~if="!missing">
                <oda-button class="down" ~if="!pinned && !needsHuman" icon="carbon:arrow-down" :icon-size="18" title="К последнему" @tap="toBottom"></oda-button>
                <oda-button class="down attn" ~if="!pinned && needsHuman && !attentionVisible" accent-invert icon="carbon:arrow-down" :icon-size="16" label="Агент ждёт вас" title="Перейти к вопросу или разрешению" @tap="toBottom"></oda-button>
                <microchat-todos ~if="showTodos" :todos="data.todos"></microchat-todos>
                <microchat-voice ~if="voiceOn"></microchat-voice>
                <microchat-panel :data :$item></microchat-panel>
            </div>
            <div class="toast" ~if="toastText">{{toastText}}</div>
        </div>
        <oda-splitter ~if="dockOpen && !mobile" left ::width="dockWidth"></oda-splitter>
        <microchat-dock no-flex ~if="dockOpen" ~style="dockStyle"></microchat-dock>
    `,
    data: null,
    streams: {},
    status: 'idle',
    clock: 0,
    missing: false,
    optimistic: null,
    toastText: '',
    pinned: true,
    groupOpen: {},
    dockOpen: {
      $def: false
    },
    /** Вкладка дока: context | monitor | results | files. Выбранный результат — resultKey. */
    dockTab: {
      $def: 'context'
    },
    /** Состояние встроенного браузера (объявлено реактивным, чтобы вкладка и микрочат-браузер обновлялись). */
    browserState: {
      $def: null
    },
    /** Ожидание действия человека в браузере (баннер во вкладке «Браузер»). */
    browserHandoff: {
      $def: null
    },
    /** Карточка ожидания уже видна в ленте — плавающая кнопка «Агент ждёт вас» не нужна. */
    attentionVisible: false,
    resultKey: '',
    resultKeyAt: 0,
    dockWidth: {
      $def: 520,
      $save: true
    },
    freshDocs: 0,
    /** Голосовой режим включён; полосы кнопки в шапке задачи подключаются к голосу при смене. */
    voiceOn: {
      $def: false,
      set(v) {
        this.async(() => {
          (this.$('microchat-header') || this._formHeader)?.bindVoice?.(v ? this._voice : null);
          this._syncFormHeader();
        });
      }
    },
    inForm: false,
    closable: false,
    /** Узел, в метапапке которого лежит файл .task (точка работы задачи). */
    ownerPoint: null,
    /** Внешний вид персонажа (ai/config.js dot); грузится один раз. */
    look: null,
    __microchatShell: true,
    $item: {
      $def: null,
      set(n) {
        this._bindItem(n);
      }
    },
    /** Подписки на события задачи: прежний элемент отписывается (иначе чужие task.state/delta попадают в эту ленту). */
    _bindItem(n) {
      const prev = this._bound;
      this._unbindItem();
      if (prev && prev !== n) {
        this._voice?.disable();
        this.voiceOn = false;
        this.data = null;
        this.streams = {};
        this.optimistic = null;
        this.status = 'idle';
        this._docKeys = undefined;
        this._docsList = undefined;
        this._filesList = undefined;
        this._resultsList = undefined;
        this.dockOpen = false;
        this.dockTab = 'context';
        this.resultKey = '';
        this._monitorOpenedFor = '';
        this._cuFor = null;
        this._cu = null;
        this._buFor = null;
        this._bu = null;
        this.browserState = null;
        this.browserHandoff = null;
        this.attentionVisible = false;
        this._browserAutoKeys = new Set();
        this._dockAutoSuppressed = false;
        this._browserRestoreFor = '';
        this._browserStateSeq = 0;
        this._pendingBrowserCmds = [];
        this.computerState = 'missing';
        this.computerChecked = false;
      }
      this._bound = n || null;
      this._hasActiveRun = false;
      this._serverClockOffset = 0;
      this.clock = Date.now();
      if (!n) return;
      globalThis.WORK?._subscribeWsPath?.(n.short || n.path);
      this._h = {
        'changed': () => { this._lastWsEvent = Date.now(); this._reload(); },
        'task.delta': e => { this._lastWsEvent = Date.now(); this._onDelta(e.detail?.value); },
        'chat.start': () => {
          this._lastWsEvent = Date.now();
          this._hasActiveRun = true;
          if (this.status !== 'running') this.status = 'running';
          this._ensureRunPoll();
        },
        'task.state': e => {
          this._lastWsEvent = Date.now();
          const s = e.detail?.value?.status;
          if (s) {
            const prevStatus = this.status;
            this.status = s;
            this._lastDelta = Date.now();
            if (s === 'running') {
              this._hasActiveRun = true;
              this._ensureRunPoll();
            }
            else if (s === 'waiting' && (this._hasActiveRun || prevStatus === 'running') && this._isOnScreen()) {
              this._hasActiveRun = false;
              playTaskCompletionClick();
            }
          }
        },
        'task.moved': e => this._handleTaskMoved(e.detail?.value || e.detail),
        'chat.done': () => {
          this._lastWsEvent = Date.now();
          if (this._hasActiveRun && this._isOnScreen()) playTaskCompletionClick();
          this._hasActiveRun = false;
          this._reload();
        }
      };
      for (const [k, fn] of Object.entries(this._h)) n.listen(k, fn);
      this._reload();
      this._ensureRunPoll();
      this.ownerPoint = null;
      Promise.resolve(n.$class).catch(() => null).then(async pt => {
        if (!pt) pt = await Promise.resolve(n.$owner).catch(() => null);
        if (this._bound === n && pt) {
          this.ownerPoint = pt;
          this.$form?.render?.();
        }
      });
      n.fetch('dot_look').then(l => {
        if (this._bound === n && l) this.look = l;
      }).catch(() => {});
    },
    _ensureRunPoll() {
      if (this._runPollTimer) return;
      this._runPollTimer = setInterval(() => {
        if (!this._bound) {
          clearInterval(this._runPollTimer);
          this._runPollTimer = null;
          return;
        }
        const active = this.status === 'running' || this.status === 'waiting' || this.starting || Boolean(this.optimistic);
        if (!active) {
          clearInterval(this._runPollTimer);
          this._runPollTimer = null;
          return;
        }
        // скрытая вкладка не опрашивается; waiting (ждёт человека) опрашивается редко —
        // тело почти не меняется, частый опрос вхолостую перечитывал мегабайты и вешал память.
        if (typeof document !== 'undefined' && document.hidden) return;
        const staleGap = this.status === 'waiting' ? 20000 : 1200;
        if (Date.now() - (this._lastWsEvent || 0) >= staleGap)
          this._reload();
      }, 1400);
    },
    _unbindItem() {
      clearInterval(this._runPollTimer);
      this._runPollTimer = null;
      this._lastRaw = null;
      const n = this._bound;
      if (n && this._h) for (const [k, fn] of Object.entries(this._h)) n.unlisten(k, fn);
      this._bound = null;
      this._h = null;
    },
    /**
     * Задача на экране (вкладка активна, форма видна) — просим service worker закрыть
     * висящее уведомление по ней: человек уже смотрит запрос, пуш только сбивает.
     */
    _watchPresence() {
      this._presenceIO ??= new IntersectionObserver(entries => {
        this._notifyPresence(entries.some(e => e.isIntersecting));
      });
      this._presenceIO.observe(this);
      this._presenceOnVis = () => this._notifyPresence();
      document.addEventListener('visibilitychange', this._presenceOnVis);
      // service worker перед показом пуша спрашивает, видна ли задача на экране
      // (в чате адрес не содержит путь задачи — сравнивать URL недостаточно)
      this._presenceOnSw = e => {
        const msg = e?.data;
        const port = e?.ports?.[0] || msg?.port;
        const mine = this._bound?.path || this.$item?.path;
        if (msg?.type !== 'work:is-task-visible' || !port || !mine || msg.path !== mine) return;
        if (this._isOnScreen()) try {
          port.postMessage({
            visible: true
          });
        } catch {/* порт закрыт */}
      };
      navigator.serviceWorker?.addEventListener?.('message', this._presenceOnSw);
      this.async(() => this._notifyPresence(), 150);
    },
    _unwatchPresence() {
      const p = this._bound?.path || this.$item?.path;
      if (p) globalThis.WORK?.setTaskPresence?.(p, false);
      this._presenceIO?.disconnect();
      this._presenceIO = null;
      if (this._presenceOnVis) document.removeEventListener('visibilitychange', this._presenceOnVis);
      this._presenceOnVis = null;
      if (this._presenceOnSw) navigator.serviceWorker?.removeEventListener?.('message', this._presenceOnSw);
      this._presenceOnSw = null;
    },
    /** Форма задачи действительно видна на экране (а не просто в DOM скрытой вкладки). */
    _isOnScreen() {
      if (document.visibilityState !== 'visible' || !this.isConnected) return false;
      const r = this.getBoundingClientRect?.();
      if (!r || r.width < 2 || r.height < 2) return false;
      const w = window.innerWidth || 0,
        h = window.innerHeight || 0;
      return r.bottom > 0 && r.right > 0 && r.top < h && r.left < w;
    },
    _notifyPresence(intersecting) {
      const path = this._bound?.path || this.$item?.path;
      if (!path) return;
      const visible = intersecting === false ? false : this._isOnScreen();
      globalThis.WORK?.setTaskPresence?.(path, visible);
      if (!visible) return;
      try {
        navigator.serviceWorker?.ready?.then(reg => reg.active?.postMessage({
          type: 'work:task-visible',
          path
        })).catch(() => {/* sw недоступен — не ошибка */});
      } catch {/* ignore */}
    },
    $listeners: {
      resize() {
        const mode = globalThis.ODA?.states?.mobileMode;
        if (this._lastMobile !== mode) {
          this._lastMobile = mode;
          this.invalidate('mobile');
        }
      },
      keydown(e) {
        // композер сам обрабатывает Esc (стоп/очистка) и гасит событие: второй стоп не нужен
        if (e.key === 'Escape' && !e.defaultPrevented && this.status === 'running') this.$item?.fetch('stop', {});
      }
    },
    attached() {
      if (this.$item && !this._bound) this._bindItem(this.$item);
      this.addEventListener('md-link', onMdLink);
      // Где открыта форма: страница form (work-form) — шапка в её слоте top-panel; развёрнутый вне work-form — своя шапка
      if (WORK.DEV_MODE) window.__microchat = this; // отладка UI (scripts/ui-shot.mjs)
      const host = this.getRootNode?.()?.host;
      const form = this.$form || this.closest?.('work-form') || (this.parentElement?.localName === 'work-form' ? this.parentElement : null);
      this.inForm = !!form;
      this.closable = host?.localName === 'chat-item';
      if (form) this.mountToolbarSlots(form);
      if (this.closable) this.async(() => this.fire('own-header'));
      this._ro ??= new ResizeObserver(() => this._stick());
      // тикер строки активности и таймера: пока running — раз в секунду обновляем таймер и «Жду ответ… N с»
      this._activityTimer ??= setInterval(() => {
        if (this.status === 'running') {
          this.clock = Date.now();
          this._syncFormHeader();
          if (!this.inForm) {
            this.$('microchat-header')?.invalidate?.('stats', 'chipTime', 'chipTitle');
          }
        }
      }, 1000);
      this.async(() => {
        const col = this.$('.col');
        if (col) this._ro.observe(col);
      }, 50);
      this._startPcPoll();
      this._watchPresence();
      if (this._initialNav) {
        const nav = this._initialNav;
        this._initialNav = null;
        this.async(() => this.applyNav(nav), 0);
      }
      if (!this._onNodeDeleted && WORK.chatEvents) {
        this._onNodeDeleted = ev => {
          const delPath = String(ev?.detail?.path || '').replace(/\/+$/, '');
          const mine = String(this._bound?.path || this.$item?.path || '').replace(/\/+$/, '');
          if (delPath && mine && (mine === delPath || mine.startsWith(delPath + '/'))) {
            this.missing = true;
            this.status = 'idle';
            this._hasActiveRun = false;
            this.optimistic = null;
          }
        };
        WORK.chatEvents.addEventListener('node.deleted', this._onNodeDeleted);
      }
    },
    detached() {
      if (this._onNodeDeleted && WORK.chatEvents) {
        WORK.chatEvents.removeEventListener('node.deleted', this._onNodeDeleted);
        this._onNodeDeleted = null;
      }
      this._unbindItem();
      this._unwatchPresence();
      this._voice?.disable();
      this.voiceOn = false;
      this.removeEventListener('md-link', onMdLink);
      this._ro?.disconnect();
      clearInterval(this._activityTimer);
      this._activityTimer = null;
      this._formHeader?.remove();
      this._formHeader = null;
      this._stopPcPoll();
    },
    get mobile() {
      return Boolean(globalThis.ODA?.states?.mobileMode);
    },
    get showMain() {
      return !(this.dockOpen && this.mobile);
    },
    get dockStyle() {
      return this.mobile ? {
        width: '100%'
      } : {
        width: this.dockWidth + 'px',
        maxWidth: '70%',
        minWidth: '320px'
      };
    },
    get items() {
      return this.data?.items || [];
    },
    /** Новая задача без реплик: показать подсказку, с чего начать. */

    /** Агент остановился и ждёт человека (вопрос, разрешение, подключение). */
    get needsHuman() {
      return this.status === 'waiting';
    },
    /** Своя реплика видна сразу, до перечитывания файла. */
    /**
     * Задача только что создана чатом и ещё не получила первую реплику (агент запускается): показываем запрос и «Запускаю…»,
     * а не пустую задачу. Не дольше 20 с — потом это обычная пустая задача.
     */
    get starting() {
      // все зависимости читаются сразу, без короткого замыкания: иначе кэш геттера запомнит только data и не увидит смену status/items
      const d = this.data,
        count = this.items.length,
        optimistic = this.optimistic,
        status = this.status;
      return !!d && !count && !optimistic && (status === 'idle' || status === 'running') && !!(d.prompt || d.name) && Date.now() - (+d.created || 0) < 20000;
    },
    get feedItems() {
      const o = this.optimistic;
      if (this.starting) return [{
        id: 'starting',
        type: 'user',
        content: this.data.prompt || this.data.name,
        time: +this.data.created || Date.now()
      }];
      const queue = this.data?.queue || [];
      const list = !o || this.items.some(i => i.type === 'user' && i.content === o.content && i.time >= o.time - 5000) ? this.items : [...this.items, o];
      return queue.length ? [...list, ...queue] : list;
    },
    async unqueue(item) {
      const res = await this.$item?.fetch('unqueue', {
        id: item.id
      });
      if (!res?.ok) this.toast('Сообщение уже передано агенту');
    },
    get headerItem() {
      return this.ownerPoint || null;
    },
    get headerTitle() {
      return this.title;
    },
    async mountToolbarSlots(form = this.$form || this.closest?.('work-form') || (this.parentElement?.localName === 'work-form' ? this.parentElement : null)) {
      if (!form) return;
      this.inForm = true;
      if (!customElements.get('microchat-header')) {
        this._mountingHeader ??= ODA.waitReg?.('microchat-header');
        await this._mountingHeader;
        this._mountingHeader = null;
      }
      if (!this.isConnected && form !== this.$form) return;
      if (!this._formHeader) {
        this._formHeader = ODA.createComponent('microchat-header', {
          shell: this,
          inline: true
        });
      }
      this._formHeader.shell = this;
      this._formHeader.inline = true;
      this._formHeader.setAttribute('slot', 'top-panel');
      this._formHeader.setAttribute('data-toolbar-widget', '1');
      this._formHeader._ownerView = this;
      const anchor = form.querySelector?.('slot[name="top-panel"]');
      if (anchor?.parentNode) {
        if (this._formHeader.parentNode !== anchor.parentNode || this._formHeader.nextSibling !== anchor)
          anchor.parentNode.insertBefore(this._formHeader, anchor);
      } else if (this._formHeader.parentElement !== form) {
        form.appendChild(this._formHeader);
      }
      // Раскладка шапки (плашка статуса слева у заголовка, кнопки справа) задаётся декларативно:
      // флаг topPanelGrow в метаданных вида → work-form применяет свои стили к шапке.
      this._syncFormHeader();
      form.render?.();
    },
    _syncFormHeader() {
      if (!this._formHeader) return;
      this._formHeader.invalidate?.('status', 'statusMeta', 'stats', 'pct', 'dash', 'chipTime', 'chipTitle', 'dockOpen', 'dockTab', 'fresh', 'ringTitle', 'hasComputer', 'monitorLive', 'monitorTitle', 'fileCount', 'filesTitle', 'resultsCount', 'resultsTitle', 'voiceOn');
      this._formHeader.render?.();
    },
    get title() {
      return this.data?.title || this.data?.name || this.$item?.name || 'Задача';
    },
    get busy() {
      return this.status === 'running';
    },
    /** Отчёты субагентов и файлы (прежний набор доков); файлы для вкладки «Файлы» — files. */
    get docs() {
      const list = collectDocs(this.items, (this.data?.results || []).map(r => r?.snapshot).filter(Boolean));
      // тот же набор — те же объекты: вкладки и iframe/video не пересоздаются и не моргают
      const {
        docs
      } = stableDocs(this._docsList, list);
      this._docsList = docs;
      return docs;
    },
    /** Стабилизированный список опубликованных результатов (data.results) без пересоздания объектов при _reload. */
    get results() {
      const list = (this.data?.results || []).filter(r => r?.snapshot).map(r => {
        const real = realPathOfSnapshot(r.snapshot) || r.snapshot;
        return {
          key: 'result:' + r.snapshot,
          kind: 'file',
          path: real,
          snapshot: r.snapshot,
          title: r.title || (real ? String(real).split('/').pop() : 'Результат'),
          time: r.time,
          published: true
        };
      });
      const {
        docs
      } = stableDocs(this._resultsList, list);
      this._resultsList = docs;
      return docs;
    },
    /** Все файлы задачи: вложения человека, созданное агентом, опубликованное. */
    get files() {
      const list = taskFiles(this.items, this.data?.results || []);
      const {
        docs
      } = stableDocs(this._filesList, list);
      this._filesList = docs;
      return docs;
    },
    /** Компьютер в задаче: использовался ли (даже если уже удалён), имя, команды, скриншоты. */
    get computer() {
      const items = this.items;
      if (this._cuFor !== items) {
        this._cuFor = items;
        this._cu = computerUse(items);
      }
      return this._cu;
    },
    /** Встроенный браузер в задаче: использовался ли в ленте или открыт пользователем. */
    get hasBrowser() {
      const items = this.items;
      if (this._buFor !== items) {
        this._buFor = items;
        this._bu = browserUse(items);
      }
      return Boolean(this._bu?.used || this.browserState?.url || this.browserHandoff);
    },
    get stats() {
      const clock = this.clock || Date.now();
      const status = this.status;
      const m = this.data?.model || '';
      if (m && m !== this._limitFor) {
        this._limitFor = m;
        this._loadLimit(m);
      }
      const nowMs = clock + (this._serverClockOffset || 0);
      return computeStats(this.data, this.modelLimit, nowMs, status === 'running');
    },
    /** Лимит контекста модели — для задач без body.context (старые/ещё не запускавшиеся). */
    modelLimit: 0,
    async _loadLimit(path) {
      try {
        const item = await WORK.get_item(path);
        const v = Number(await item?.maxTokens) || 0;
        if (this._limitFor === path) this.modelLimit = v;
      } catch {/* нет модели */}
    },
    get activity() {
      if (this.starting) return {
        kind: 'start',
        text: 'Запускаю агента…'
      };
      return activityOf({
        status: this.status,
        items: this.items,
        streams: this.streams,
        nowMs: this.clock || Date.now(),
        lastDeltaMs: this._lastDelta
      });
    },
    /** Статус компьютера: running|stopped|missing. */
    computerState: 'missing',
    /** Кто управляет экраном компьютера: agent|human. */
    computerControl: 'agent',
    /** Статус компьютера уже получен (до первого ответа монитор пишет «проверяю…», а не «удалён»). */
    computerChecked: false,
    get computerName() {
      return this.computer.name;
    },
    get computerOwner() {
      const m = /(\d{10,16})\.([0-9A-F]{16})\.task$/i.exec(String(this.$item?.id || this.$item?.path || ''));
      return m ? m[2].toUpperCase() : '';
    },
    get computerQuery() {
      return this.computerOwner ? '?owner=' + encodeURIComponent(this.computerOwner) : '';
    },
    _pcPoll: null,
    /** Проверка компьютера через пассивный статус: running|stopped|missing. */
    async _checkComputer() {
      // задача компьютером не пользовалась — не опрашиваем его статус каждые 10 с
      if (!this.computer.used) return;
      try {
        const r = await fetch('/~computer/' + encodeURIComponent(this.computerName) + '/status' + this.computerQuery, {
          credentials: 'same-origin',
          signal: AbortSignal.timeout(6000)
        });
        const data = await r.json().catch(() => ({}));
        const state = data.state || 'missing';
        const control = data.control === 'human' ? 'human' : 'agent';
        const prevState = this.computerState;
        if (state !== this.computerState) this.computerState = state;
        if (control !== this.computerControl) this.computerControl = control;
        if (state === 'running' && prevState !== 'running') this._openMonitorOnce();
      } catch {
        if (this.computerState !== 'missing') this.computerState = 'missing';
      }
      this.computerChecked = true;
      this._syncFormHeader();
    },
    async setComputerControl(take = 'human') {
      const want = take === 'agent' ? 'agent' : 'human';
      try {
        const r = await fetch('/~computer/' + encodeURIComponent(this.computerName) + '/takeover' + this.computerQuery, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ take: want }),
        });
        if (r.ok) {
          const data = await r.json().catch(() => ({}));
          this.computerControl = data.control === 'human' ? 'human' : 'agent';
        }
      } catch { /* ignore */ }
      try {
        const mon = this.shadowRoot?.querySelector('microchat-dock')?.shadowRoot?.querySelector('microchat-monitor');
        const frame = mon?.shadowRoot?.querySelector('iframe');
        frame?.contentWindow?.postMessage?.({ type: 'work:takeover', take: want }, '*');
      } catch { /* ignore */ }
    },
    async openMonitor(takeHuman = false) {
      this.dockOpen = true;
      this.dockTab = 'monitor';
      if (takeHuman)
        await this.setComputerControl('human');
    },
    _openMonitorOnce() {
      const taskKey = this.$item?.path || this.$item?.id || '_';
      if (this._monitorOpenedFor === taskKey) return;
      this._monitorOpenedFor = taskKey;
      this.dockOpen = true;
      this.dockTab = 'monitor';
    },
    /**
     * Автопереключение на вкладку «Браузер»: ровно один раз на событие
     * (первое обращение к браузеру в задаче / конкретный вызов browser_handoff по callId).
     * После ручного выбора другой вкладки или закрытия дока больше не дёргает пользователя.
     */
    _openBrowserOnce(eventKey = '') {
      if (this._dockAutoSuppressed) return false;
      const taskKey = this.$item?.path || this.$item?.id || '_';
      const key = String(eventKey || ('task:' + taskKey));
      this._browserAutoKeys ??= new Set();
      if (this._browserAutoKeys.has(key)) return false;
      this._browserAutoKeys.add(key);
      // Любое автопереключение закрывает и общий ключ задачи, чтобы последующие
      // browser_state/browser_cmd не перебивали ручной выбор вкладки.
      this._browserAutoKeys.add('task:' + taskKey);
      this.dockOpen = true;
      this.dockTab = 'browser';
      this._syncFormHeader?.();
      return true;
    },
    _setBrowserState(patch, { touch = true } = {}) {
      if (touch) this._browserStateSeq = (this._browserStateSeq || 0) + 1;
      this.browserState = {
        ...(this.browserState || {}),
        ...(patch || {}),
      };
      return this.browserState;
    },
    /** Применить ответ browser_state, только если в нём есть адрес/прокси (пустой ответ не сдвигает seq). */
    _applyBrowserStateResponse(res, { url = '', touch = true } = {}) {
      if (!res || typeof res !== 'object') return this.browserState;
      const nextUrl = res.url || url || '';
      const proxyUrl = res.proxyUrl || (res.token && nextUrl
        ? `/_web/${encodeURIComponent(res.token)}/?u=${encodeURIComponent(nextUrl)}`
        : '');
      if (!nextUrl && !proxyUrl) return this.browserState;
      return this._setBrowserState({
        ...res,
        ...(nextUrl ? { url: nextUrl } : {}),
        ...(proxyUrl ? { proxyUrl } : {}),
      }, { touch });
    },
    async ensureBrowserSession(url = '') {
      if (!this.$item?.fetch) return null;
      const seq = this._browserStateSeq || 0;
      try {
        const res = await this.$item.fetch('browser_state', url ? { url } : {});
        // Пока шёл запрос, пришло более свежее состояние (delta browser_state / open) —
        // не затираем его более ранним ответом.
        if ((this._browserStateSeq || 0) !== seq) return this.browserState;
        return this._applyBrowserStateResponse(res, { url });
      }
      catch { /* ignore */ }
      return this.browserState;
    },
    /**
     * Восстановление сессии браузера (открытие вкладки/F5): приоритет — актуальное серверное
     * состояние TASK_BROWSER_STATE (например, страница, куда пользователь уже перешёл),
     * и только при его отсутствии — запасной URL из ленты.
     */
    async _restoreBrowserSession(fallbackUrl = '') {
      if (!this.$item?.fetch) return this.browserState;
      const seq = this._browserStateSeq || 0;
      try {
        const res = await this.$item.fetch('browser_state', {});
        if ((this._browserStateSeq || 0) !== seq) return this.browserState;
        if (res && typeof res === 'object' && (res.url || res.proxyUrl))
          return this._applyBrowserStateResponse(res, { url: fallbackUrl });
      }
      catch { /* ignore */ }
      if ((this._browserStateSeq || 0) !== seq) return this.browserState;
      if (fallbackUrl) {
        // Серверное состояние пустое (например, после перезапуска) — восстанавливаем по URL из ленты.
        try {
          const res = await this.$item.fetch('browser_state', { url: fallbackUrl });
          if ((this._browserStateSeq || 0) !== seq) return this.browserState;
          return this._applyBrowserStateResponse(res, { url: fallbackUrl });
        }
        catch { /* ignore */ }
      }
      return this.browserState;
    },
    async openBrowserUrl(url = '') {
      if (!url) return;
      const seq = this._browserStateSeq || 0;
      let st = null;
      if (this.$item?.fetch) {
        try {
          const res = await this.$item.fetch('browser_state', { url });
          if ((this._browserStateSeq || 0) !== seq) return this.browserState;
          if (res && typeof res === 'object') st = res;
        }
        catch { /* ignore */ }
      }
      if ((this._browserStateSeq || 0) !== seq) return this.browserState;
      const token = st?.token || this.browserState?.token || '';
      if (token) {
        this._setBrowserState({
          ...(this.browserState || {}),
          ...(st || {}),
          url,
          proxyUrl: `/_web/${encodeURIComponent(token)}/?u=${encodeURIComponent(url)}`,
        });
      }
      this.$item?.fetch?.('browser_ping', {}, JSON.stringify({ url, title: '' })).catch(() => {});
      this.dockOpen = true;
      this.dockTab = 'browser';
      this._syncFormHeader?.();
      this._updateAttentionVisible();
      return this.browserState;
    },
    openBrowserTab(url = '') {
      if (url) {
        this.openBrowserUrl(url);
        return;
      }
      if (!this.browserState?.proxyUrl)
        this._restoreBrowserSession(this.browserState?.url || this._bu?.url || '');
      this.dockOpen = true;
      this.dockTab = 'browser';
      this._syncFormHeader?.();
      this._updateAttentionVisible();
    },
    async applyNav(nav) {
      if (!nav || typeof nav !== 'object') return;
      if (nav.browserUrl) {
        await this.openBrowserUrl(nav.browserUrl);
        return;
      }
      if (nav.openDockTab) {
        this.dockOpen = true;
        this.selectTab(nav.openDockTab);
        if (nav.openDockTab === 'browser' && !this.browserState?.proxyUrl && this._bu?.url)
          await this._restoreBrowserSession(this.browserState?.url || this._bu.url);
      }
    },
    _startPcPoll() {
      if (this._pcPoll) return;
      this._checkComputer();
      this._pcPoll = setInterval(() => this._checkComputer(), 10000);
    },
    _stopPcPoll() {
      clearInterval(this._pcPoll);
      this._pcPoll = null;
    },
    get showTodos() {
      const t = this.data?.todos;
      return Array.isArray(t) && t.length && t.some(x => x.status !== 'completed');
    },
    _onDelta(d) {
      if (!d) return;
      if (d.field === 'browser_state') {
        this._setBrowserState({
          url: d.url || this.browserState?.url || '',
          title: d.title || this.browserState?.title || '',
          proxyUrl: d.proxyUrl || this.browserState?.proxyUrl || '',
          token: d.token || this.browserState?.token || '',
          bridgeSecret: d.bridgeSecret || this.browserState?.bridgeSecret || '',
        });
        this._openBrowserOnce();
        return;
      }
      if (d.field === 'browser_handoff') {
        const callId = d.call || d.callId || '';
        this.browserHandoff = {
          ...(callId ? { callId } : {}),
          reason: d.reason || 'нужно ваше вмешательство в браузере',
          url: d.url || '',
        };
        this._openBrowserOnce('handoff:' + (callId || d.url || d.reason || ''));
        if (!this.browserState?.proxyUrl)
          this._restoreBrowserSession(d.url || this.browserState?.url || '');
        return;
      }
      if (d.field === 'browser_cmd') {
        this._openBrowserOnce();
        if (this._browserView && typeof this._browserView.execCmd === 'function')
          this._browserView.execCmd(d);
        else
          (this._pendingBrowserCmds ??= []).push(d);
        return;
      }
      if (!d.item) return;
      const cur = this.streams[d.item] || {};
      if (d.field === 'tool') {
        this.streams = {
          ...this.streams,
          [d.item]: {
            ...cur,
            tool: {
              name: d.name || '',
              target: d.target || '',
              chars: Number(d.chars) || 0
            }
          }
        };
        this._lastDelta = Date.now();
        this._hasActiveRun = true;
        if (this.status !== 'running') this.status = 'running';
        if (String(d.name || '').startsWith('browser_')) {
          this._openBrowserOnce();
        }
        else if (/^(?:computer_|sandbox_)/.test(String(d.name || '')) && d.name !== 'computer_destroy') {
          this._openMonitorOnce();
          if (this.computerState !== 'running')
            this.debounce?.('pc-check-delta', () => this._checkComputer(), 1200);
        }
        this._stick();
        return;
      }
      if (!d.token) return;
      const field = d.field === 'reasoning' ? 'reasoning' : 'content';
      const next = {
        ...cur,
        [field]: (cur[field] || '') + d.token
      };
      if (next.tool) delete next.tool;
      this.streams = {
        ...this.streams,
        [d.item]: next
      };
      this._lastDelta = Date.now();
      if (this.status !== 'running') this.status = 'running';
      this._stick();
      this._voice?.onDelta({
        item: d.item,
        field
      });
    },
    /** Перечитывание файла: не больше одной загрузки в полёте, события во время загрузки схлопываются. */
    _reload() {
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
              const stateRes = await this.$item?.fetch?.('state').catch(() => null);
              const isLiveObj = Boolean(stateRes && typeof stateRes === 'object' && 'body' in stateRes);
              if (isLiveObj && Number(stateRes.serverNow) > 0)
                this._serverClockOffset = Number(stateRes.serverNow) - Date.now();
              const raw = isLiveObj ? stateRes.body : await this.$item?.load();
              // Тело не изменилось (поллинг/повторное событие) — не перепарсиваем мегабайты и не
              // пересобираем реактивное дерево заново: это главный источник роста памяти формы задачи.
              if (typeof raw === 'string' && this.data && raw === this._lastRaw) {
                this._lastDelta = Date.now();
                if (this.status === 'running') this.clock = Date.now();
                continue;
              }
              if (typeof raw === 'string') this._lastRaw = raw;
              this.missing = false;
              const data = typeof raw === 'string' ? JSON.parse(raw || '{}') : raw || {};
              const isRunning = isLiveObj ? Boolean(stateRes.running) : (data.status === 'running');
              const done = new Set((data.items || []).filter(i => i.type === 'assistant' && (i.durationMs || i.stopped || i.interrupted)).map(i => i.id));
              if (Object.keys(this.streams).some(id => done.has(id))) {
                const s = {};
                for (const [id, v] of Object.entries(this.streams)) if (!done.has(id)) s[id] = v;
                this.streams = s;
              }
              const before = this._docKeys;
              const prevComputerUsed = Boolean(this._cu?.used);
              this.data = data;
              this.$form?.render?.();
              this._syncFormHeader();
              if (this.optimistic) {
                const o = this.optimistic;
                const confirmed = (data.items || []).some(i => i?.type === 'user' && i.content === o.content && i.time >= o.time - 5000);
                if (confirmed)
                  this.optimistic = null;
              }
              const hasAssistant = (data.items || []).some(i => i.type === 'assistant');
              const recentStart = Boolean(data.created && (Date.now() - (+data.created || 0) < 15000) && !hasAssistant);
              this.status = isRunning
                ? (data.status === 'waiting' ? 'waiting' : 'running')
                : (data.status && data.status !== 'idle'
                  ? data.status
                  : ((this.optimistic || (recentStart && data.status !== 'error' && data.status !== 'stopped')) ? 'running' : (data.status || 'idle')));
              if (this.status === 'running') {
                this._hasActiveRun = true;
                this.clock = Date.now();
                this._ensureRunPoll();
              }
              this._lastDelta = Date.now();
              this._noticeDocs(before);
              this._syncFormHeader();
              if (this.computer.used) {
                if (!prevComputerUsed && this.status === 'running') this._openMonitorOnce();
                this._checkComputer();
              }
              const waitingCallId = data.waiting?.call || '';
              const handoffCall = this.status === 'waiting' && waitingCallId
                ? (data.items || []).flatMap(i => i.tools || []).find(t => t.id === waitingCallId && t.name === 'browser_handoff')
                : null;
              if (handoffCall) {
                this.browserHandoff = {
                  callId: handoffCall.id,
                  reason: handoffCall.args?.reason || 'нужно ваше вмешательство в браузере',
                  url: handoffCall.browserUrl || handoffCall.args?.url || '',
                };
                this._openBrowserOnce('handoff:' + handoffCall.id);
              } else if (this.browserHandoff) {
                this.browserHandoff = null;
              }
              if (this.hasBrowser && !this.browserState?.proxyUrl) {
                const fallbackUrl = this.browserState?.url || handoffCall?.browserUrl || handoffCall?.args?.url || this._bu?.url || '';
                const restoreKey = String(this.$item?.path || '') + '|' + fallbackUrl;
                if (this._browserRestoreFor !== restoreKey) {
                  this._browserRestoreFor = restoreKey;
                  this._restoreBrowserSession(fallbackUrl);
                }
                if (this.status === 'running') this._openBrowserOnce();
              }
              if (this.starting) this.async(() => this.invalidate?.('starting', 'feedItems', 'activity'), Math.max(50, 20100 - (Date.now() - (+data.created || 0))));
              this._stick();
              this.async(() => this._updateAttentionVisible(), 60);
              this._voice?.onData(data);
              tries = 0;
            } catch (e) {
              const msg = String(e?.message || e || '');
              if (/not found|ENOENT|404/i.test(msg)) {
                this.missing = true;
                this.status = 'idle';
                this._hasActiveRun = false;
                this.optimistic = null;
                this._lastRaw = null; // файл удалён: сброс кэша тела, иначе восстановление с тем же содержимым пропустится
                break;
              }
              if (++tries > 5) break;
              this._again = true;
              await new Promise(r => setTimeout(r, 300 * tries));
            }
          } while (this._again);
        } finally {
          this._loading = null;
        }
      })();
    },
    /**
     * Новый результат (publish / data.results) или файл во время работы:
     * - если размещён результат (publish / data.results) — сразу открываем правую панель
     *   и переключаемся на вкладку «Результаты»;
     * - если создан обычный файл: при открытом доке показываем список файлов, при закрытом — индикатор на кольце.
     */
    _noticeDocs(before) {
      const resultKeys = (this.data?.results || []).filter(r => r?.snapshot).map(r => 'result:' + r.snapshot);
      const fileKeys = this.files.map(f => f.key);
      const keys = [...resultKeys, ...fileKeys];
      this._docKeys = keys;
      if (!before) {
        if (resultKeys.length) {
          this.dockTab = 'results';
          this.resultKey = resultKeys.at(-1);
          this.resultKeyAt = Date.now();
          this.freshDocs = 0;
        }
        return;
      }
      const added = keys.filter(k => !before.includes(k));
      const newResultKeys = added.filter(k => k.startsWith('result:'));
      const files = added.map(k => this.files.find(f => f.key === k)).filter(f => f && f.source !== 'user');
      if (!newResultKeys.length && !files.length) return;
      if (newResultKeys.length) {
        this.dockOpen = true;
        this.dockTab = 'results';
        this.resultKey = newResultKeys.at(-1);
        this.resultKeyAt = Date.now();
        this.freshDocs = 0;
        return;
      }
      if (!this.dockOpen) {
        this.freshDocs += files.length;
        return;
      }
      if (files.length && ['context', 'files'].includes(this.dockTab)) this.dockTab = 'files';else this.freshDocs += files.length;
    },
    /** Карточка ожидания (вопрос/handoff/подтверждение) пересекает видимую область ленты. */
    _attentionCardVisible(el, viewport) {
      if (!el) return false;
      const root = el.__shadowRoot__ || el.shadowRoot;
      if (el.attention && root) {
        const ask = root.querySelector?.('.ask');
        if (ask) {
          const r = ask.getBoundingClientRect();
          if (r.width > 0 && r.height > 0 && r.bottom > viewport.top + 2 && r.top < viewport.bottom - 2)
            return true;
        }
      }
      if (root) for (const ch of root.children || []) if (this._attentionCardVisible(ch, viewport)) return true;
      for (const ch of el.children || []) if (this._attentionCardVisible(ch, viewport)) return true;
      return false;
    },
    _updateAttentionVisible() {
      // Асинхронный колбэк polling-цикла может пережить замену экземпляра формы:
      // без DOM-базы селектора нет — тихо выходим, а не роняем страницу.
      const scroller = typeof this.$ === 'function' ? this.$('.scroller') : null;
      if (!scroller) {
        if (this.attentionVisible) this.attentionVisible = false;
        return;
      }
      const viewport = scroller.getBoundingClientRect();
      let visible = false;
      if (viewport.width > 0 && viewport.height > 0) {
        for (const ch of scroller.children || []) {
          if (this._attentionCardVisible(ch, viewport)) {
            visible = true;
            break;
          }
        }
      }
      if (this.attentionVisible !== visible) this.attentionVisible = visible;
    },
    onScroll(e) {
      if (this._sticking) return;
      const el = e.target;
      if (!el || el.clientHeight <= 0) return;
      const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
      const movedUp = this._lastScrollTop != null && el.scrollTop < this._lastScrollTop - 4;
      this._lastScrollTop = el.scrollTop;
      if (dist < 80) {
        if (!this.pinned) this.pinned = true;
      } else if (movedUp && this.pinned) {
        this.pinned = false;
      }
      this._updateAttentionVisible();
    },
    /** Прилипание к низу, пока пользователь не отмотал вверх. */
    _stick() {
      if (!this.pinned) return;
      cancelAnimationFrame(this._raf);
      this._raf = requestAnimationFrame(() => {
        const el = this.$('.scroller');
        if (!el || !this.pinned) return;
        this._sticking = true;
        el.scrollTop = el.scrollHeight;
        this._lastScrollTop = el.scrollTop;
        requestAnimationFrame(() => {
          if (this.pinned && el) {
            el.scrollTop = el.scrollHeight;
            this._lastScrollTop = el.scrollTop;
          }
          this._sticking = false;
        });
      });
    },
    toBottom() {
      this.pinned = true;
      const el = this.$('.scroller');
      if (el) {
        el.scrollTo({
          top: el.scrollHeight,
          behavior: 'smooth'
        });
        this._lastScrollTop = el.scrollHeight;
      }
    },
    /** Голосовой режим: вкл/выкл (включение просит микрофон — только по клику человека). */
    async toggleVoice(on) {
      const want = on ?? !this.voiceOn;
      if (!want) {
        this._voice?.disable();
        this.voiceOn = false;
        return;
      }
      this._voice ??= new VoiceController(this);
      this.voiceOn = await this._voice.enable();
    },
    optimisticUser(text, attachments, voice = false) {
      if (!text && !attachments?.length) return;
      this.optimistic = {
        id: 'optimistic',
        type: 'user',
        content: text,
        attachments,
        time: Date.now(),
        ...(voice ? {
          voice: true
        } : {})
      };
      this.pinned = true;
      this.status = 'running';
      this._hasActiveRun = true;
      globalThis.WORK?._subscribeWsPath?.(this.$item?.short || this.$item?.path);
      this._ensureRunPoll();
      this._stick();
    },
    toast(text) {
      this.toastText = String(text || '');
      clearTimeout(this._toastT);
      this._toastT = setTimeout(() => this.toastText = '', 3500);
    },
    /** Ответ на вызов: подтверждение ({accept, always, content}) или ответ на вопрос ({content, values}).
     *  Возвращает ответ сервера, либо null при ошибке (панель возвращает текст в поле). */
    async reply(callId, payload = {}) {
      let res = null;
      try {
        res = await this.$item?.fetch('approve', {}, JSON.stringify({
          call: callId,
          ...payload
        }));
      } catch (e) {
        this.toast(String(e?.message || e || 'Не удалось отправить ответ'));
        await this._reload();
        return null;
      }
      if (res && res.ok === false) {
        this.toast(res.error || 'Не удалось отправить ответ');
        await this._reload();
        return null;
      } else if (res?.moved) {
        await this._handleTaskMoved(res.moved);
      } else {
        if (this.$item?.path && navigator.serviceWorker?.controller) {
          try {
            navigator.serviceWorker.controller.postMessage({
              type: 'work:task-visible',
              path: this.$item.path
            });
          } catch {/* ignore */}
        }
        await this._reload();
      }
      return res;
    },
    async _handleTaskMoved(moved) {
      if (!moved?.newPath || this._movedHandledPath === moved.newPath) return;
      this._movedHandledPath = moved.newPath;
      let inChat = false;
      for (let p = this.parentElement || this.getRootNode?.()?.host; p; p = p.parentElement || p.getRootNode?.()?.host) {
        if (p.localName === 'chat-item' || p.localName === 'oda-chat' || p.localName === 'form-chat') {
          inChat = true;
          break;
        }
      }
      if (inChat) {
        this.dispatchEvent(new CustomEvent('work-task-moved', {
          bubbles: true,
          composed: true,
          detail: moved
        }));
        return;
      }
      if (typeof location !== 'undefined') location.href = encodeURI(moved.newPath + '/~/handlers//form/index.html');
    },
    /** Кратко объяснить действие и последствия ожидающего подтверждения с помощью быстрой модели. */
    async explainCall(callId) {
      return this.$item?.fetch('explain_call', {}, JSON.stringify({
        call: callId
      }));
    },
    async revert(item) {
      if (!item?.id || item.id === 'optimistic') return;
      // про файлы спрашиваем только если агент в откатываемом диапазоне реально что-то менял
      const dry = await this.$item?.fetch('revert', {
        id: item.id,
        dry: 1
      });
      const changed = dry?.files || [];
      let withFiles = false;
      if (changed.length) {
        const list = changed.slice(0, 6).map(f => '• ' + f.path).join('\n') + (changed.length > 6 ? '\n… и ещё ' + (changed.length - 6) : '');
        const manual = dry?.manual?.length ? '\n\nЕщё ' + dry.manual.length + ' изменений агента автоматически не откатываются.' : '';
        withFiles = confirm('После этого сообщения агент менял файлы (' + changed.length + '):\n' + list + manual + '\n\nОК — откатить ленту и вернуть файлы\nОтмена — откатить только ленту (файлы останутся как есть)');
      }
      const res = await this.$item?.fetch('revert', {
        id: item.id,
        ...(withFiles ? {
          files: 1
        } : {})
      });
      if (!res || res.ok === false) return this.toast(res?.error || 'Откат не удался');
      this.optimistic = null;
      this.$('microchat-panel')?.prefill(res.prompt ? res : {
        prompt: item.content,
        attachments: item.attachments
      });
      if (res.files) {
        const skipped = res.files.skipped || [];
        this.toast('Файлы возвращены: ' + (res.files.reverted || []).length + (skipped.length ? '. Не тронуты (' + skipped.length + '): ' + skipped.slice(0, 2).map(s => s.path.split('/').pop() + ' — ' + s.reason).join('; ') : ''));
      }
    },
    toggleGroup(id, open) {
      this.groupOpen = {
        ...this.groupOpen,
        [id]: open
      };
    },
    toggleDock(open) {
      const next = open ?? !this.dockOpen;
      // Ручное закрытие дока — приоритет пользователя: автопереключение больше не открывает его само.
      if (!next) this._dockAutoSuppressed = true;
      this.dockOpen = next;
      if (this.dockOpen) this.freshDocs = 0;
      this._syncFormHeader();
      this.async(() => this._updateAttentionVisible(), 60);
    },
    /** Выбор вкладки в правой панели доков. manual — клик пользователя (подавляет автопереключение). */
    selectTab(key, manual = false) {
      const tab = ['context', 'browser', 'monitor', 'results', 'files'].includes(key) ? key : 'context';
      if (manual && tab !== 'browser') this._dockAutoSuppressed = true;
      this.dockTab = tab;
      if (this.dockOpen) this.freshDocs = 0;
      if (tab === 'browser' && !this.browserState?.proxyUrl)
        this._restoreBrowserSession(this.browserState?.url || this._bu?.url || '');
      this._syncFormHeader();
      this.async(() => this._updateAttentionVisible(), 60);
    },
    /** Открыть указанную вкладку в правой панели доков (повторный клик по активной закрывает док). */
    openDockTab(key) {
      const tab = ['context', 'browser', 'monitor', 'results', 'files'].includes(key) ? key : 'context';
      if (this.dockOpen && this.dockTab === tab) {
        this.toggleDock(false);
        return;
      }
      if (tab !== 'browser') this._dockAutoSuppressed = true;
      this.dockTab = tab;
      if (tab === 'browser' && !this.browserState?.proxyUrl)
        this._restoreBrowserSession(this.browserState?.url || this._bu?.url || '');
      this.toggleDock(true);
    },
    /**
     * Открыть док: опубликованный результат (key result:…) → вкладка «Результаты»;
     * любой файл → штатное открытие в форме WORK (work-form / execute).
     */
    openDoc(doc = {}) {
      if (String(doc.key || '').startsWith('result:')) {
        this.resultKey = doc.key;
        this.resultKeyAt = Date.now();
        this.dockTab = 'results';
        this.dockOpen = true;
        this.freshDocs = 0;
        return;
      }
      const path = doc.real || doc.path || '';
      if (path) this.openWorkPath(path, doc.snapshot || doc.path);
    },
    /** Сохранить текстовый док файлом в класс задачи → путь. */
    async saveDoc(name, text) {
      try {
        const owner = await Promise.resolve(this.$item.$owner);
        const log = await owner.save_file(new File([String(text || '')], name, {
          type: 'text/markdown'
        }));
        const path = log?.logFullPath || log?.path || name;
        this.toast('Сохранено: ' + path);
        return path;
      } catch (e) {
        this.toast('Не удалось сохранить: ' + (e?.message || e));
        return '';
      }
    },
    /** Путь WORK: всегда открывает существующий элемент (включая файлы и документы) в стандартном представлении формы; при отсутствии показывает toast вместо битой вкладки. */
    async openWorkPath(path, fallbackPath = '', nav = null) {
      const raw = String(path || '').trim();
      if (!raw) return;
      const targetPath = realPathOfSnapshot(raw) || raw;
      const candidates = [targetPath];
      for (const alt of [raw, String(fallbackPath || '').trim()]) {
        if (alt && !candidates.includes(alt)) candidates.push(alt);
      }
      let item = null;
      for (const p of candidates) {
        try {
          let found = await WORK.get_item(p);
          if (Array.isArray(found)) found = found.at(-1) || null;
          if (found) {
            item = found;
            break;
          }
        } catch {/* пробуем следующий вариант */}
      }
      if (!item) {
        this.toast('Файл или элемент не найден: ' + targetPath);
        return;
      }
      if (isWorkFileItem(item)) {
        await openInExplorerTab(item, nav || undefined);
        return;
      }
      const exec = window.top?.execute || window.execute;
      if (typeof exec === 'function') {
        await exec(item, nav || undefined);
        return;
      }
      window.open(workHref(item.path || targetPath, nav?.view || ''), '_blank');
    },
    closeView() {
      this.fire('close-view');
    }
  }
};
