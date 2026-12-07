export default {
  label: 'Обращения в поддержку',
  description: 'История обращений пользователя в службу поддержки, статусы, аналитика и ИИ-анализ',
  icon: 'icons:help',
  order: 45,
  allowUse($context) {
    return !$context?.DATA?.usersContainer;
  },
  component: {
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
        }
        .kpi-row {
          display: flex;
          flex-wrap: wrap;
          gap: 8px;
          flex-shrink: 0;
        }
        .kpi {
          padding: 8px 12px;
          border-radius: 10px;
          border: 1px solid var(--subtle-border, #e2e8f0);
          background: var(--subtle-background, #f8fafc);
          min-width: 110px;
        }
        .kpi-v { font-size: 18px; font-weight: 700; }
        .kpi-l { font-size: 11.5px; opacity: .72; }
        .toolbar {
          display: flex;
          flex-wrap: wrap;
          align-items: center;
          gap: 8px;
          flex-shrink: 0;
        }
        .inp, .sel {
          padding: 6px 10px;
          border-radius: 8px;
          border: 1px solid var(--subtle-border, #cbd5e1);
          background: var(--content-background, #fff);
          color: inherit;
          font: inherit;
          font-size: 12.5px;
        }
        .btn {
          border: 1px solid var(--subtle-border, #cbd5e1);
          background: var(--subtle-background, #f1f5f9);
          color: inherit;
          border-radius: 8px;
          padding: 6px 11px;
          font: inherit;
          font-size: 12.5px;
          font-weight: 600;
          cursor: pointer;
        }
        .btn.primary {
          background: var(--accent-color, #4f46e5);
          border-color: var(--accent-color, #4f46e5);
          color: #fff;
        }
        .ai-box {
          padding: 10px 12px;
          border-radius: 10px;
          border: 1px solid color-mix(in srgb, #6366f1 35%, transparent);
          background: color-mix(in srgb, #6366f1 8%, var(--content-background, #fff));
          font-size: 12.5px;
          white-space: pre-wrap;
          flex-shrink: 0;
          max-height: 180px;
          overflow-y: auto;
        }
        .split {
          display: flex;
          flex: 1 1 auto;
          min-height: 0;
          gap: 12px;
        }
        .list {
          width: 310px;
          flex-shrink: 0;
          border: 1px solid var(--subtle-border, #e2e8f0);
          border-radius: 10px;
          overflow-y: auto;
          display: flex;
          flex-direction: column;
        }
        .row {
          padding: 10px 12px;
          border-bottom: 1px solid var(--subtle-border, #e2e8f0);
          cursor: pointer;
          display: flex;
          flex-direction: column;
          gap: 4px;
        }
        .row:hover { background: var(--subtle-background, #f8fafc); }
        .row.active {
          background: color-mix(in srgb, var(--accent-color, #4f46e5) 10%, var(--content-background, #fff));
          border-left: 3px solid var(--accent-color, #4f46e5);
        }
        .detail {
          flex: 1 1 auto;
          min-width: 0;
          min-height: 0;
          border: 1px solid var(--subtle-border, #e2e8f0);
          border-radius: 10px;
          padding: 12px;
          display: flex;
          flex-direction: column;
          gap: 10px;
        }
        .msgs {
          flex: 1 1 auto;
          min-height: 0;
          overflow-y: auto;
          display: flex;
          flex-direction: column;
          gap: 8px;
        }
        .msg {
          padding: 8px 11px;
          border-radius: 10px;
          background: var(--subtle-background, #f1f5f9);
          font-size: 13px;
          max-width: 92%;
        }
        .msg.support {
          align-self: flex-start;
          background: color-mix(in srgb, #2563eb 10%, var(--content-background, #fff));
          border: 1px solid color-mix(in srgb, #2563eb 25%, transparent);
        }
        .msg.client { align-self: flex-end; }
        .tag {
          display: inline-flex;
          align-items: center;
          padding: 2px 7px;
          border-radius: 999px;
          font-size: 11px;
          font-weight: 600;
          background: var(--subtle-background, #e2e8f0);
        }
        .tag.ok { background: #dcfce7; color: #15803d; }
        .tag.warn { background: #fef3c7; color: #b45309; }
        .tag.info { background: #e0f2fe; color: #0369a1; }
        .muted { font-size: 12px; opacity: .72; }
        @media (max-width: 768px) {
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
        <button type="button" class="btn primary" @tap="openNewTicket()">+ Новое обращение</button>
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

      <div ~if="error" style="color:#dc2626;font-size:12.5px">{{error}}</div>

      <div ~if="!tickets.length && !loading" class="muted" style="padding:24px;text-align:center">
        Обращений по выбранному фильтру нет.
      </div>

      <div class="split" ~if="tickets.length">
        <div class="list">
          <div class="row" ~for="tickets" :class="{ active: selectedId === $for.item.ticketId }" @tap="selectTicket($for.item.ticketId)">
            <div style="display:flex;justify-content:space-between;gap:6px;align-items:center">
              <b style="font-size:12.5px">{{$for.item.ticketId}}</b>
              <span class="tag" :class="$for.item.status === 'answered' ? 'ok' : ($for.item.status === 'in_progress' ? 'info' : 'warn')">{{statusLabel($for.item.status)}}</span>
            </div>
            <div class="muted" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis">{{$for.item.messages?.[0]?.text || 'Без описания'}}</div>
            <div style="display:flex;gap:6px;flex-wrap:wrap">
              <span class="muted">{{formatTime($for.item.createdAt)}}</span>
              <span ~if="$for.item.aiSummary?.category" class="tag info">{{$for.item.aiSummary.category}}</span>
            </div>
          </div>
        </div>

        <div class="detail" ~if="selectedTicket">
          <div style="display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap;border-bottom:1px solid var(--subtle-border,#e2e8f0);padding-bottom:8px">
            <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center">
              <b>{{selectedTicket.ticketId}}</b>
              <span class="tag" :class="selectedTicket.status === 'answered' ? 'ok' : (selectedTicket.status === 'in_progress' ? 'info' : 'warn')">{{statusLabel(selectedTicket.status)}}</span>
              <span ~if="selectedTicket.aiSummary?.category" class="tag info">🤖 {{selectedTicket.aiSummary.category}}</span>
              <span ~if="selectedTicket.assignedSupportName" class="muted">Инженер: {{selectedTicket.assignedSupportName}}</span>
            </div>
            <span class="muted">{{formatTime(selectedTicket.createdAt)}}</span>
          </div>

          <div ~if="selectedTicket.aiSummary?.rootCause || selectedTicket.aiSummary?.engineerSummary" style="padding:8px 10px;border-radius:8px;background:var(--subtle-background,#f8fafc);font-size:12.5px">
            <div ~if="selectedTicket.aiSummary.rootCause"><b>Причина (ИИ):</b> {{selectedTicket.aiSummary.rootCause}}</div>
            <div ~if="selectedTicket.aiSummary.engineerSummary" style="margin-top:3px"><b>Резюме ИИ:</b> {{selectedTicket.aiSummary.engineerSummary}}</div>
          </div>

          <div class="msgs">
            <div class="msg" ~for="selectedTicket.messages" :class="$for.item.from === 'support' ? 'support' : 'client'">
              <div class="muted" style="margin-bottom:2px"><b>{{$for.item.author}}</b> · {{formatTime($for.item.time)}}</div>
              <div style="white-space:pre-wrap">{{$for.item.text}}</div>
            </div>
          </div>

          <div ~if="selectedTicket.status !== 'closed'" style="display:flex;gap:8px;align-items:center">
            <input type="text" class="inp" style="flex:1 1 auto" placeholder="Написать ответ по обращению…" ::value="replyText" @keydown.enter="sendReply()">
            <button type="button" class="btn primary" :disabled="sending" @tap="sendReply()">Отправить</button>
          </div>
        </div>
      </div>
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
    detached() {
      if (this._onWs && WORK?.chatEvents) {
        WORK.chatEvents.removeEventListener('support:update', this._onWs);
      }
    },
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
      }
      catch (err) {
        this.error = String(err?.message || err);
      }
      finally {
        this.loading = false;
      }
    },
    selectTicket(id) {
      this.selectedId = id;
    },
    openNewTicket() {
      const exp = document.querySelector('item-explorer') || window.top?.document?.querySelector('item-explorer');
      if (exp?.openSupportPanel) {
        exp.openSupportPanel();
        return;
      }
      import('/$server/$folder/lib/support/support.js').then(() => {
        const p = document.createElement('work-support-panel');
        p.addEventListener('support-closed', () => this.loadAnalytics());
        document.body.appendChild(p);
      }).catch(() => {});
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
