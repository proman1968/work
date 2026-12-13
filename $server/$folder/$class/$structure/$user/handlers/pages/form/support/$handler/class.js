export default {
  label: 'Поддержка',
  description: 'Персональный чат со службой поддержки ODANT-WORK и лента обращений пользователя',
  icon: 'icons:help',
  order: 90,
  hidden: true,
  allowConsultant: false,
  async allowUse($context, params) {
    if (!$context?.id || $context?.DATA?.usersContainer)
      return false;
    const uid = $context?.constructor?.resolveUid?.(params) || params?.session?.uid || globalThis.WORK?.uid || '';
    return Boolean(uid && $context.id === uid);
  },
  component: {
    imports: 'oda//icon, oda//button, /$server/$folder/lib/support/support.js',
    template: /* html */`
      <style>
        :host {
          @apply --vertical;
          @apply --flex;
          overflow: hidden;
          box-sizing: border-box;
          background: var(--content-background, #fff);
          font-family: system-ui, -apple-system, sans-serif;
        }
        .btn {
          border: 1px solid var(--subtle-border, #cbd5e1);
          background: var(--content-background, #fff);
          color: inherit;
          border-radius: 8px;
          padding: 6px 12px;
          font: inherit;
          font-size: 12.5px;
          font-weight: 600;
          cursor: pointer;
        }
        .btn:hover { background: var(--subtle-background, #f1f5f9); }
        .btn.primary {
          background: var(--accent-color, #4f46e5);
          border-color: var(--accent-color, #4f46e5);
          color: #fff;
        }
        .btn.primary:hover { filter: brightness(1.06); }
        .btn:disabled { opacity: .55; cursor: default; }
        .sup-body {
          display: flex;
          flex: 1 1 auto;
          min-height: 0;
          overflow: hidden;
        }
        .sup-list {
          width: 310px;
          flex-shrink: 0;
          border-right: 1px solid var(--subtle-border, #e2e8f0);
          overflow-y: auto;
          display: flex;
          flex-direction: column;
        }
        .sup-row {
          padding: 11px 14px;
          border-bottom: 1px solid var(--subtle-border, #e2e8f0);
          cursor: pointer;
          display: flex;
          flex-direction: column;
          gap: 4px;
        }
        .sup-row:hover { background: var(--subtle-background, #f8fafc); }
        .sup-row.active {
          background: color-mix(in srgb, var(--accent-color, #4f46e5) 10%, var(--content-background, #fff));
          border-left: 3px solid var(--accent-color, #4f46e5);
        }
        .sup-thread {
          flex: 1 1 auto;
          min-width: 0;
          min-height: 0;
          display: flex;
          flex-direction: column;
          overflow: hidden;
        }
        .sup-thread-head {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          flex-wrap: wrap;
          padding: 10px 16px;
          border-bottom: 1px solid var(--subtle-border, #e2e8f0);
          flex-shrink: 0;
        }
        .sup-msgs {
          flex: 1 1 auto;
          min-height: 0;
          overflow-y: auto;
          padding: 14px 16px;
          display: flex;
          flex-direction: column;
          gap: 10px;
        }
        .sup-msg {
          padding: 10px 13px;
          border-radius: 12px;
          background: var(--subtle-background, #f1f5f9);
          font-size: 13px;
          max-width: 86%;
          display: flex;
          flex-direction: column;
          gap: 4px;
        }
        .sup-msg.support {
          align-self: flex-start;
          background: color-mix(in srgb, #2563eb 10%, var(--content-background, #fff));
          border: 1px solid color-mix(in srgb, #2563eb 24%, transparent);
        }
        .sup-msg.client {
          align-self: flex-end;
          background: color-mix(in srgb, var(--accent-color, #4f46e5) 12%, var(--content-background, #fff));
          border: 1px solid color-mix(in srgb, var(--accent-color, #4f46e5) 24%, transparent);
        }
        .sup-composer {
          display: flex;
          gap: 8px;
          align-items: center;
          padding: 10px 16px;
          border-top: 1px solid var(--subtle-border, #e2e8f0);
          background: var(--subtle-background, #f8fafc);
          flex-shrink: 0;
        }
        .sup-input {
          flex: 1 1 auto;
          padding: 8px 12px;
          border-radius: 8px;
          border: 1px solid var(--subtle-border, #cbd5e1);
          background: var(--content-background, #fff);
          color: inherit;
          font: inherit;
          font-size: 13px;
        }
        .remote-banner {
          margin: 10px 16px 0;
          padding: 10px 12px;
          border-radius: 10px;
          border: 1px solid color-mix(in srgb, #0284c7 35%, transparent);
          background: color-mix(in srgb, #0284c7 10%, var(--content-background, #fff));
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 10px;
          flex-wrap: wrap;
          font-size: 12.5px;
        }
        .tag {
          display: inline-flex;
          align-items: center;
          padding: 2px 8px;
          border-radius: 999px;
          font-size: 11px;
          font-weight: 600;
          background: var(--subtle-background, #e2e8f0);
        }
        .tag.ok { background: #dcfce7; color: #15803d; }
        .tag.warn { background: #fef3c7; color: #b45309; }
        .tag.info { background: #e0f2fe; color: #0369a1; }
        .muted { font-size: 12px; opacity: .72; }
        .empty {
          flex: 1 1 auto;
          display: flex;
          flex-direction: column;
          align-items: center;
          justify-content: center;
          gap: 12px;
          padding: 28px;
          text-align: center;
        }
        .err {
          padding: 8px 16px;
          color: #dc2626;
          font-size: 12.5px;
          flex-shrink: 0;
        }
        @media (max-width: 780px) {
          .sup-body { flex-direction: column; }
          .sup-list { width: 100%; max-height: 210px; border-right: none; border-bottom: 1px solid var(--subtle-border, #e2e8f0); }
        }
      </style>

      <div class="err" ~if="error">{{error}}</div>

      <div class="empty" ~if="!tickets.length && !loading">
        <oda-icon icon="icons:help" :icon-size="36" style="opacity:.45"></oda-icon>
        <div style="font-weight:600;font-size:15px">Обращений в службу поддержки пока нет</div>
        <div class="muted" style="max-width:420px">Создайте новое обращение — можно приложить скриншот с пометками или короткое видео экрана. Все обращения сохраняются как задачи в вашем личном кабинете и не смешиваются с личным чатом.</div>
        <button type="button" class="btn primary" @tap="openComposer()">+ Новое обращение</button>
      </div>

      <div class="sup-body" ~if="tickets.length">
        <div class="sup-list">
          <div class="sup-row" ~for="tickets" :class="{ active: selectedTicketId === $for.item.ticketId }" @tap="selectTicket($for.item.ticketId)">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:6px">
              <b style="font-size:12.5px">{{$for.item.ticketId}}</b>
              <span class="tag" :class="$for.item.status === 'answered' ? 'ok' : ($for.item.status === 'in_progress' ? 'info' : 'warn')">{{statusLabel($for.item.status)}}</span>
            </div>
            <div class="muted" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis">{{$for.item.messages?.[0]?.text || 'Без описания'}}</div>
            <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center">
              <span class="muted">{{formatTime($for.item.createdAt)}}</span>
              <span class="tag ok" ~if="$for.item.unreadCount > 0">+{{$for.item.unreadCount}}</span>
              <span class="tag info" ~if="$for.item.remote?.state === 'requested'">Запрос экрана</span>
            </div>
          </div>
        </div>

        <div class="sup-thread" ~if="selectedTicket">
          <div class="sup-thread-head">
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
              <b>{{selectedTicket.ticketId}}</b>
              <span class="tag" :class="selectedTicket.status === 'answered' ? 'ok' : (selectedTicket.status === 'in_progress' ? 'info' : 'warn')">{{statusLabel(selectedTicket.status)}}</span>
              <span class="tag info" ~if="selectedTicket.aiSummary?.category">{{selectedTicket.aiSummary.category}}</span>
              <span class="muted" ~if="selectedTicket.assignedSupportName">Инженер: {{selectedTicket.assignedSupportName}}</span>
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

          <div class="sup-msgs">
            <div class="sup-msg" ~for="selectedTicket.messages" :class="($for.item.from === 'support' || $for.item.role === 'engineer' || $for.item.isAi) ? 'support' : 'client'">
              <div class="muted"><b>{{$for.item.author || 'Поддержка'}}</b> · {{formatTime($for.item.time)}}</div>
              <div style="white-space:pre-wrap">{{$for.item.text}}</div>
              <div ~if="$for.item.attachments?.length" style="display:flex;gap:6px;flex-wrap:wrap;margin-top:4px">
                <span class="tag" ~for="$for.item.attachments">{{$for.$for.item.name || $for.$for.item.id || 'вложение'}}</span>
              </div>
            </div>
          </div>

          <div class="sup-composer" ~if="selectedTicket.status !== 'closed'">
            <input type="text" class="sup-input" placeholder="Ответить в Службу поддержки…" ::value="replyText" @keydown.enter="sendReply()">
            <button type="button" class="btn primary" :disabled="sending" @tap="sendReply()">{{sending ? 'Отправка…' : 'Отправить'}}</button>
          </div>
        </div>
      </div>

      <work-support-panel ~if="composerOpen" :composer-only="true" active-tab="new" @support-created="onTicketCreated($event)" @support-closed="composerOpen = false"></work-support-panel>
      <work-support-remote-bar ~if="remoteTicketId" :ticket-id="remoteTicketId" :mode="remoteMode" @remote-ended="remoteTicketId = ''"></work-support-remote-bar>
    `,
    tickets: [],
    selectedTicketId: '',
    replyText: '',
    composerOpen: false,
    remoteTicketId: '',
    remoteMode: 'view',
    loading: false,
    sending: false,
    error: '',
    get selectedTicket() {
      return (this.tickets || []).find(t => t.ticketId === this.selectedTicketId) || this.tickets?.[0] || null;
    },
    _findFormHost() {
      let cur = this;
      for (let i = 0; i < 8 && cur; i++) {
        if (cur.localName === 'work-form' || typeof cur._checkToolbarSlots === 'function')
          return cur;
        cur = cur.parentNode || cur.host || cur.getRootNode?.()?.host || null;
      }
      return null;
    },
    /** Монтирует действия вида («Обновить», «+ Новое обращение») в штатный слот `tool-right` контейнера `work-form`. */
    mountToolbarSlots(formHost = this._findFormHost()) {
      if (!formHost || typeof document === 'undefined') return;
      const container = formHost.$?.('.toolbar-zone.right') || formHost;
      let wrap = container.querySelector?.('[data-support-toolbar]');
      if (!wrap) {
        wrap = document.createElement('div');
        wrap.setAttribute('slot', 'tool-right');
        wrap.setAttribute('data-toolbar-widget', '1');
        wrap.setAttribute('data-support-toolbar', '1');
        wrap.style.cssText = 'display:inline-flex;align-items:center;gap:6px;';
        const refreshBtn = document.createElement('button');
        refreshBtn.type = 'button';
        refreshBtn.textContent = 'Обновить';
        refreshBtn.style.cssText = 'border:1px solid var(--subtle-border,#cbd5e1);background:var(--content-background,#fff);color:inherit;border-radius:6px;padding:3px 10px;font:inherit;font-size:12px;font-weight:600;cursor:pointer;';
        refreshBtn.addEventListener('click', () => this.refreshTickets());
        const createBtn = document.createElement('button');
        createBtn.type = 'button';
        createBtn.textContent = '+ Новое обращение';
        createBtn.style.cssText = 'border:1px solid var(--accent-color,#4f46e5);background:var(--accent-color,#4f46e5);color:#fff;border-radius:6px;padding:3px 11px;font:inherit;font-size:12px;font-weight:600;cursor:pointer;';
        createBtn.addEventListener('click', () => this.openComposer());
        wrap.appendChild(refreshBtn);
        wrap.appendChild(createBtn);
        formHost.appendChild(wrap);
        formHost._checkToolbarSlots?.();
      }
    },
    attached() {
      this.mountToolbarSlots();
      this.refreshTickets();
      if (!this._onWs && WORK?.chatEvents) {
        this._onWs = () => this.refreshTickets();
        WORK.chatEvents.addEventListener('support:update', this._onWs);
      }
    },
    detached() {
      if (this._onWs && WORK?.chatEvents) {
        WORK.chatEvents.removeEventListener('support:update', this._onWs);
      }
    },
    onShow() {
      this.mountToolbarSlots();
      this.refreshTickets();
    },
    statusLabel(st) {
      return { queued: 'Ожидает отправки', open: 'Принято', in_progress: 'В работе', answered: 'Готово', closed: 'Закрыт' }[st] || st || 'Принято';
    },
    formatTime(ms) {
      if (!ms) return '';
      try { return new Date(ms).toLocaleString('ru-RU', { dateStyle: 'short', timeStyle: 'short' }); }
      catch { return ''; }
    },
    async refreshTickets() {
      if (typeof WORK?.fetch !== 'function') return;
      this.loading = true;
      this.error = '';
      try {
        const res = await WORK.fetch('/', 'support_list', { sync: 'background' });
        const list = Array.isArray(res?.tickets) ? res.tickets : [];
        this.tickets = list;
        if (!this.selectedTicketId && list.length)
          this.selectedTicketId = list[0].ticketId;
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
      this.selectedTicketId = id;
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
      if (tid) this.selectedTicketId = tid;
      this.composerOpen = false;
      this.refreshTickets();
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
        await this.refreshTickets();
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
        await this.refreshTickets();
      }
      catch (err) {
        this.error = String(err?.message || err);
      }
    },
  },
};
