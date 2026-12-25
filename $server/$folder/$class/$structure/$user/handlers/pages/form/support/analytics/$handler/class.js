export default {
  label: 'Обращения в поддержку',
  description: 'Обращения пользователя в службу поддержки ODANT-WORK: создание обращения, переписка, статусы, аналитика и ИИ-анализ',
  icon: 'odant:logo',
  order: 10,
  async allowUse($context, params) {
    if (!$context?.id || $context?.DATA?.usersContainer)
      return false;
    const uid = $context?.constructor?.resolveUid?.(params) || params?.session?.uid || '';
    if (uid && $context.id === uid)
      return true;
    return Boolean(await globalThis.WORK?._isWorkBoss?.(params).catch(() => false));
  },
  component: {
    imports: 'oda//icon, oda//button, /$server/$folder/lib/support/support.js',
    template: /* html */`
      <style>
        :host {
          @apply --vertical;
          @apply --flex;
          overflow: hidden;
          padding: 12px 16px;
          gap: 10px;
          box-sizing: border-box;
          font-family: system-ui, -apple-system, sans-serif;
          background: var(--content-background, #fff);
        }
        .kpi-row { display: flex; flex-wrap: wrap; gap: 8px; flex-shrink: 0; }
        .kpi {
          padding: 8px 12px; border-radius: 10px;
          border: 1px solid var(--subtle-border, #e2e8f0);
          background: var(--subtle-background, #f8fafc); min-width: 110px;
        }
        .kpi-v { font-size: 18px; font-weight: 700; }
        .kpi-l { font-size: 11.5px; opacity: .72; }
        .toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; flex-shrink: 0; }
        .inp, .sel {
          padding: 6px 10px; border-radius: 8px; border: 1px solid var(--subtle-border, #cbd5e1);
          background: var(--content-background, #fff); color: inherit; font: inherit; font-size: 12.5px;
        }
        .btn {
          border: 1px solid var(--subtle-border, #cbd5e1); background: var(--subtle-background, #f1f5f9);
          color: inherit; border-radius: 8px; padding: 6px 11px; font: inherit; font-size: 12.5px;
          font-weight: 600; cursor: pointer;
        }
        .btn:hover { background: var(--subtle-background, #e2e8f0); }
        .btn.primary { background: var(--accent-color, #4f46e5); border-color: var(--accent-color, #4f46e5); color: #fff; }
        .btn.primary:hover { filter: brightness(1.06); }
        .btn:disabled { opacity: .55; cursor: default; }
        .ai-box {
          padding: 10px 12px; border-radius: 10px;
          border: 1px solid color-mix(in srgb, #6366f1 35%, transparent);
          background: color-mix(in srgb, #6366f1 8%, var(--content-background, #fff));
          font-size: 12.5px; white-space: pre-wrap; flex-shrink: 0; max-height: 180px; overflow-y: auto;
        }
        .split { display: flex; flex: 1 1 auto; min-height: 0; gap: 12px; }
        .list {
          width: 310px; flex-shrink: 0; border: 1px solid var(--subtle-border, #e2e8f0);
          border-radius: 10px; overflow-y: auto; display: flex; flex-direction: column;
        }
        .row {
          padding: 10px 12px; border-bottom: 1px solid var(--subtle-border, #e2e8f0);
          cursor: pointer; display: flex; flex-direction: column; gap: 4px;
        }
        .row:hover { background: var(--subtle-background, #f8fafc); }
        .row.active {
          background: color-mix(in srgb, var(--accent-color, #4f46e5) 10%, var(--content-background, #fff));
          border-left: 3px solid var(--accent-color, #4f46e5);
        }
        .detail {
          flex: 1 1 auto; min-width: 0; min-height: 0; border: 1px solid var(--subtle-border, #e2e8f0);
          border-radius: 10px; display: flex; flex-direction: column; overflow: hidden;
        }
        .detail-head {
          display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap;
          padding: 10px 12px; border-bottom: 1px solid var(--subtle-border, #e2e8f0); flex-shrink: 0;
        }
        .msgs {
          flex: 1 1 auto; min-height: 0; overflow-y: auto; padding: 12px;
          display: flex; flex-direction: column; gap: 8px;
        }
        .msg {
          padding: 8px 11px; border-radius: 10px; background: var(--subtle-background, #f1f5f9);
          font-size: 13px; max-width: 92%; display: flex; flex-direction: column; gap: 4px;
        }
        .msg.support {
          align-self: flex-start;
          background: color-mix(in srgb, #2563eb 10%, var(--content-background, #fff));
          border: 1px solid color-mix(in srgb, #2563eb 25%, transparent);
        }
        .msg.client { align-self: flex-end; }
        .composer {
          display: flex; gap: 8px; align-items: center; padding: 10px 12px;
          border-top: 1px solid var(--subtle-border, #e2e8f0);
          background: var(--subtle-background, #f8fafc); flex-shrink: 0;
        }
        .composer .inp { flex: 1 1 auto; }
        .remote-banner {
          margin: 10px 12px 0; padding: 10px 12px; border-radius: 10px;
          border: 1px solid color-mix(in srgb, #0284c7 35%, transparent);
          background: color-mix(in srgb, #0284c7 10%, var(--content-background, #fff));
          display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap;
          font-size: 12.5px; flex-shrink: 0;
        }
        .tag {
          display: inline-flex; align-items: center; padding: 2px 7px; border-radius: 999px;
          font-size: 11px; font-weight: 600; background: var(--subtle-background, #e2e8f0);
        }
        .tag.ok { background: #dcfce7; color: #15803d; }
        .tag.warn { background: #fef3c7; color: #b45309; }
        .tag.info { background: #e0f2fe; color: #0369a1; }
        .muted { font-size: 12px; opacity: .72; }
        .empty {
          flex: 1 1 auto; display: flex; flex-direction: column; align-items: center; justify-content: center;
          gap: 12px; padding: 28px; text-align: center;
        }
        .err { padding: 4px 0; color: #dc2626; font-size: 12.5px; flex-shrink: 0; }
        @media (max-width: 820px) {
          .split { flex-direction: column; }
          .list { width: 100%; max-height: 220px; }
        }
      </style>

      <div class="kpi-row">
        <div class="kpi"><div class="kpi-v">{{stats.total || 0}}</div><div class="kpi-l">Всего обращений</div></div>
        <div class="kpi"><div class="kpi-v">{{stats.byStatus?.open || 0}}</div><div class="kpi-l">Принято</div></div>
        <div class="kpi"><div class="kpi-v">{{stats.byStatus?.in_progress || 0}}</div><div class="kpi-l">В работе</div></div>
        <div class="kpi"><div class="kpi-v">{{stats.byStatus?.answered || 0}}</div><div class="kpi-l">Готово</div></div>
        <div class="kpi" ~if="stats.queuedOutbox > 0"><div class="kpi-v">{{stats.queuedOutbox}}</div><div class="kpi-l">В очереди Outbox</div></div>
        <div class="kpi" ~if="supportNode"><div class="kpi-v" style="font-size:13px">{{supportNode.label}}</div><div class="kpi-l">Узел сети ({{supportNode.role}})</div></div>
      </div>

      <div class="toolbar">
        <select class="sel" ::value="statusFilter" @change="loadAnalytics()">
          <option value="all">Все статусы</option>
          <option value="open">Принято</option>
          <option value="in_progress">В работе</option>
          <option value="answered">Готово</option>
          <option value="closed">Закрыт</option>
          <option value="queued">Ожидает отправки</option>
        </select>
        <select class="sel" ::value="categoryFilter" @change="loadAnalytics()">
          <option value="all">Все категории ИИ</option>
          <option ~for="categories" :value="$for.item">{{$for.item}}</option>
        </select>
        <select class="sel" ~if="isBoss" ::value="scope" @change="loadAnalytics()">
          <option value="mine">Мои обращения</option>
          <option value="all">Все по серверу</option>
        </select>
        <input type="search" class="inp" style="flex:1 1 180px" placeholder="Поиск по номеру, тексту, причине…" ::value="query" @input="loadAnalytics()">
        <button type="button" class="btn primary" @tap="openComposer()">+ Новое обращение</button>
        <button type="button" class="btn" :disabled="analyzing" @tap="runAiAnalysis()">{{analyzing ? 'Анализ…' : '🤖 Проанализировать с ИИ'}}</button>
        <button type="button" class="btn" @tap="exportFile('csv')">⬇ CSV</button>
        <button type="button" class="btn" @tap="exportFile('json')">⬇ JSON</button>
      </div>

      <div class="ai-box" ~if="aiAnalysis">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px">
          <b>ИИ-анализ обращений</b>
          <button type="button" class="btn" style="padding:2px 8px;font-size:11px" @tap="aiAnalysis = ''">Скрыть</button>
        </div>
        <div>{{aiAnalysis}}</div>
      </div>

      <div class="err" ~if="error">{{error}}</div>

      <div class="empty" ~if="!tickets.length && !loading">
        <oda-icon icon="odant:logo" :icon-size="36" style="opacity:.55"></oda-icon>
        <div style="font-weight:600;font-size:15px">Обращений в службу поддержки пока нет</div>
        <div class="muted" style="max-width:440px">Создайте новое обращение — можно приложить скриншот с пометками или короткое видео экрана. Все обращения сохраняются как задачи в вашем личном кабинете и не смешиваются с личным чатом.</div>
        <button type="button" class="btn primary" @tap="openComposer()">+ Новое обращение</button>
      </div>

      <div class="split" ~if="tickets.length">
        <div class="list">
          <div class="row" ~for="tickets" ~class="{ active: selectedId === $for.item.ticketId }" @tap="selectTicket($for.item.ticketId)">
            <div style="display:flex;justify-content:space-between;gap:6px;align-items:center">
              <b style="font-size:12.5px">{{$for.item.ticketId}}</b>
              <span class="tag" ~class="$for.item.status === 'answered' ? 'ok' : ($for.item.status === 'in_progress' ? 'info' : 'warn')">{{statusLabel($for.item.status)}}</span>
            </div>
            <div class="muted" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis">{{$for.item.messages?.[0]?.text || 'Без описания'}}</div>
            <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center">
              <span class="muted">{{formatTime($for.item.createdAt)}}</span>
              <span class="tag ok" ~if="$for.item.unreadCount > 0">+{{$for.item.unreadCount}}</span>
              <span class="tag info" ~if="$for.item.aiSummary?.category">{{$for.item.aiSummary.category}}</span>
              <span class="tag info" ~if="$for.item.remote?.state === 'requested'">Запрос экрана</span>
            </div>
          </div>
        </div>

        <div class="detail" ~if="selectedTicket">
          <div class="detail-head">
            <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center">
              <b>{{selectedTicket.ticketId}}</b>
              <span class="tag" ~class="selectedTicket.status === 'answered' ? 'ok' : (selectedTicket.status === 'in_progress' ? 'info' : 'warn')">{{statusLabel(selectedTicket.status)}}</span>
              <span ~if="selectedTicket.aiSummary?.category" class="tag info">🤖 {{selectedTicket.aiSummary.category}}</span>
              <span ~if="selectedTicket.assignedSupportName" class="muted">Инженер: {{selectedTicket.assignedSupportName}}</span>
            </div>
            <button type="button" class="btn" ~if="selectedTicket.status !== 'closed'" @tap="startRemoteDesktop(selectedTicket.ticketId, 'view')">Поделиться экраном</button>
          </div>

          <div class="remote-banner" ~if="selectedTicket.remote?.state === 'requested'">
            <span>Инженер поддержки запрашивает просмотр вашего экрана.</span>
            <div style="display:flex;gap:6px">
              <button type="button" class="btn primary" @tap="startRemoteDesktop(selectedTicket.ticketId, 'view')">Разрешить просмотр</button>
              <button type="button" class="btn" @tap="rejectRemoteDesktop(selectedTicket.ticketId)">Отклонить</button>
            </div>
          </div>

          <div ~if="selectedTicket.aiSummary?.rootCause || selectedTicket.aiSummary?.engineerSummary" style="padding:8px 12px;border-bottom:1px solid var(--subtle-border,#e2e8f0);font-size:12.5px">
            <div ~if="selectedTicket.aiSummary.rootCause"><b>Причина (ИИ):</b> {{selectedTicket.aiSummary.rootCause}}</div>
            <div ~if="selectedTicket.aiSummary.engineerSummary" style="margin-top:3px"><b>Резюме ИИ:</b> {{selectedTicket.aiSummary.engineerSummary}}</div>
          </div>

          <div class="msgs">
            <div class="msg" ~for="selectedTicket.messages" ~class="($for.item.from === 'support' || $for.item.role === 'engineer' || $for.item.isAi) ? 'support' : 'client'">
              <div class="muted"><b>{{$for.item.author || 'Поддержка'}}</b> · {{formatTime($for.item.time)}}</div>
              <div style="white-space:pre-wrap">{{$for.item.text}}</div>
              <div ~if="$for.item.attachments?.length" style="display:flex;gap:6px;flex-wrap:wrap;margin-top:4px">
                <span class="tag" ~for="$for.item.attachments">{{$for.$for.item.name || $for.$for.item.id || 'вложение'}}</span>
              </div>
            </div>
          </div>

          <div class="composer" ~if="selectedTicket.status !== 'closed'">
            <input type="text" class="inp" placeholder="Ответить в Службу поддержки…" ::value="replyText" @keydown.enter="sendReply()">
            <button type="button" class="btn primary" :disabled="sending" @tap="sendReply()">{{sending ? 'Отправка…' : 'Отправить'}}</button>
          </div>
        </div>
      </div>

      <work-support-panel ~if="composerOpen" :composer-only="true" active-tab="new" @support-created="onTicketCreated($event)" @support-closed="composerOpen = false"></work-support-panel>
      <work-support-remote-bar ~if="remoteTicketId" :ticket-id="remoteTicketId" :mode="remoteMode" @remote-ended="remoteTicketId = ''"></work-support-remote-bar>
    `,
    tickets: [],
    stats: {},
    supportNode: null,
    isBoss: false,
    scope: 'mine',
    statusFilter: 'all',
    categoryFilter: 'all',
    query: '',
    selectedId: '',
    replyText: '',
    composerOpen: false,
    remoteTicketId: '',
    remoteMode: 'view',
    aiAnalysis: '',
    loading: false,
    analyzing: false,
    sending: false,
    error: '',
    get categories() {
      return Object.keys(this.stats?.byCategory || {});
    },
    get selectedTicket() {
      return (this.tickets || []).find(t => t.ticketId === this.selectedId) || this.tickets?.[0] || null;
    },
    attached() {
      this.loadAnalytics();
      if (!this._onWs && WORK?.chatEvents) {
        this._onWs = () => this.loadAnalytics();
        WORK.chatEvents.addEventListener('support:update', this._onWs);
      }
    },
    onShow() {
      this.loadAnalytics();
    },
    detached() {
      if (this._onWs && WORK?.chatEvents) {
        WORK.chatEvents.removeEventListener('support:update', this._onWs);
      }
    },
    _applyNavFields(nav) {
      if (nav?.openComposer === true || nav?.composer === 'new' || nav?.action === 'new'
        || nav?.subView === 'new' || nav?.subView === 'composer')
        this._pendingComposer = true;
    },
    async applyNav(nav = {}) {
      const sub = String(nav?.subView || nav?.tab || '').trim();
      const wantsComposer = nav?.openComposer === true || nav?.composer === 'new' || nav?.action === 'new'
        || sub === 'new' || sub === 'composer' || this._pendingComposer;
      if (!wantsComposer) return;
      this._pendingComposer = false;
      this.openComposer();
    },
    _pendingComposer: false,
    statusLabel(st) {
      return { queued: 'Ожидает отправки', open: 'Принято', in_progress: 'В работе', answered: 'Готово', closed: 'Закрыт' }[st] || st || 'Принято';
    },
    formatTime(ms) {
      if (!ms) return '';
      try { return new Date(ms).toLocaleString('ru-RU', { dateStyle: 'short', timeStyle: 'short' }); }
      catch { return ''; }
    },
    async loadAnalytics() {
      if (typeof WORK?.fetch !== 'function') return;
      this.loading = true;
      this.error = '';
      try {
        const res = await WORK.fetch('/', 'support_analytics', {
          scope: this.scope,
          status: this.statusFilter,
          category: this.categoryFilter,
          q: this.query,
        });
        this.tickets = Array.isArray(res?.tickets) ? res.tickets : [];
        this.stats = res?.stats || {};
        this.supportNode = res?.supportNode || null;
        this.isBoss = Boolean(res?.isBoss);
        if (!this.selectedId && this.tickets.length)
          this.selectedId = this.tickets[0].ticketId;
        if (this.selectedTicket?.unreadCount > 0)
          await this._markRead(this.selectedTicket.ticketId);
      }
      catch (err) {
        this.error = String(err?.message || err);
      }
      finally {
        this.loading = false;
      }
    },
    async selectTicket(id) {
      this.selectedId = id;
      const t = (this.tickets || []).find(x => x.ticketId === id);
      if (t?.unreadCount > 0)
        await this._markRead(id);
    },
    async _markRead(ticketId) {
      try {
        await WORK.fetch('/', 'support_mark_read', {}, JSON.stringify({ ticketId }));
        this.tickets = (this.tickets || []).map(t => t.ticketId === ticketId ? { ...t, unreadCount: 0 } : t);
        WORK.chatEvents?.dispatchEvent?.(new CustomEvent('support:update', { detail: { ticketId } }));
      }
      catch { /* ignore */ }
    },
    openComposer() {
      this.composerOpen = true;
    },
    onTicketCreated(e) {
      const tid = e?.detail?.ticket?.ticketId || '';
      if (tid) this.selectedId = tid;
      this.composerOpen = false;
      this.loadAnalytics();
    },
    async sendReply() {
      const text = String(this.replyText || '').trim();
      if (!text || !this.selectedTicket) return;
      this.sending = true;
      this.error = '';
      try {
        await WORK.fetch('/', 'support_reply', {}, JSON.stringify({
          ticketId: this.selectedTicket.ticketId,
          text,
        }));
        this.replyText = '';
        await this.loadAnalytics();
      }
      catch (err) {
        this.error = String(err?.message || err);
      }
      finally {
        this.sending = false;
      }
    },
    async startRemoteDesktop(ticketId, mode = 'view') {
      try {
        await WORK.fetch('/', 'support_remote', {}, JSON.stringify({ ticketId, action: 'start', mode }));
        this.remoteTicketId = ticketId;
        this.remoteMode = mode;
      }
      catch (err) {
        this.error = String(err?.message || err);
      }
    },
    async rejectRemoteDesktop(ticketId) {
      try {
        await WORK.fetch('/', 'support_remote', {}, JSON.stringify({ ticketId, action: 'reject' }));
        await this.loadAnalytics();
      }
      catch (err) {
        this.error = String(err?.message || err);
      }
    },
    async runAiAnalysis() {
      this.analyzing = true;
      this.error = '';
      try {
        const res = await WORK.fetch('/', 'support_ai_analyze', {
          scope: this.scope,
          status: this.statusFilter,
          category: this.categoryFilter,
          q: this.query,
        });
        this.aiAnalysis = res?.analysis || '';
      }
      catch (err) {
        this.error = String(err?.message || err);
      }
      finally {
        this.analyzing = false;
      }
    },
    async exportFile(format) {
      try {
        const res = await WORK.fetch('/', 'support_export', {
          format,
          scope: this.scope,
          status: this.statusFilter,
          category: this.categoryFilter,
          q: this.query,
        });
        if (!res?.content) return;
        const mime = format === 'json' ? 'application/json;charset=utf-8' : 'text/csv;charset=utf-8';
        const blob = new Blob([res.content], { type: mime });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = res.filename || ('support-tickets.' + format);
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
      catch (err) {
        this.error = String(err?.message || err);
      }
    },
  },
};
