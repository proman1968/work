export default {
  label: 'Рабочее место поддержки',
  description: 'Входящие обращения по /NODES, ИИ-анализ с Vision, SLA, переписка и удалённый экран',
  icon: 'icons:help',
  order: 5,
  default: true,
  allowSave: false,
  allowExternal: false,
  component: {
    imports: 'oda//button, oda//icon',
    template: /* html */`
      <style>
        :host {
          @apply --vertical;
          @apply --flex;
          padding: 12px 16px;
          gap: 10px;
          overflow: hidden;
          background: var(--content-background);
          color: var(--content-color);
          font-family: system-ui, -apple-system, sans-serif;
          font-size: 13px;
        }
        .kpi-row { display: flex; flex-wrap: wrap; gap: 8px; flex-shrink: 0; }
        .kpi {
          padding: 8px 12px;
          border-radius: 10px;
          border: 1px solid var(--subtle-border);
          background: var(--subtle-background);
          min-width: 100px;
        }
        .kpi-v { font-size: 18px; font-weight: 700; }
        .kpi-l { font-size: 11px; opacity: .72; }
        .bar { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; flex-shrink: 0; }
        .inp, .sel, textarea {
          padding: 6px 10px;
          border-radius: 8px;
          border: 1px solid var(--subtle-border);
          background: var(--content-background);
          color: inherit;
          font: inherit;
          font-size: 12.5px;
          box-sizing: border-box;
        }
        .btn {
          border: 1px solid var(--subtle-border);
          background: var(--subtle-background);
          color: inherit;
          border-radius: 8px;
          padding: 6px 11px;
          font: inherit;
          font-size: 12.5px;
          font-weight: 600;
          cursor: pointer;
        }
        .btn.primary { background: var(--accent-color); border-color: var(--accent-color); color: var(--accent-back); }
        .btn.ok { background: var(--success-color); border-color: var(--success-color); color: var(--success-background); }
        .btn.warn { background: var(--warning-color); border-color: var(--warning-color); color: var(--warning-background); }
        .cfg-box {
          padding: 12px;
          border-radius: 10px;
          border: 1px solid var(--subtle-border);
          background: var(--subtle-background);
          display: grid;
          grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
          gap: 10px;
          flex-shrink: 0;
        }
        .split { display: flex; flex: 1 1 auto; min-height: 0; gap: 12px; }
        .list {
          width: 310px;
          flex-shrink: 0;
          border: 1px solid var(--subtle-border);
          border-radius: 10px;
          overflow-y: auto;
          display: flex;
          flex-direction: column;
        }
        .row {
          padding: 10px 12px;
          border-bottom: 1px solid var(--subtle-border);
          cursor: pointer;
          display: flex;
          flex-direction: column;
          gap: 4px;
        }
        .row:hover { background: var(--subtle-background); }
        .row.active {
          background: color-mix(in srgb, var(--accent-color) 10%, var(--content-background));
          border-left: 3px solid var(--accent-color);
        }
        .thread {
          flex: 1 1 auto;
          min-width: 0;
          min-height: 0;
          border: 1px solid var(--subtle-border);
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
          background: var(--subtle-background);
          max-width: 92%;
          font-size: 13px;
        }
        .msg.support {
          align-self: flex-end;
          background: color-mix(in srgb, var(--accent-color) 10%, var(--content-background));
        }
        .msg.client {
          align-self: flex-start;
          background: color-mix(in srgb, var(--accent-color) 10%, var(--content-background));
        }
        .tag {
          display: inline-flex;
          align-items: center;
          padding: 2px 7px;
          border-radius: 999px;
          font-size: 11px;
          font-weight: 600;
          background: var(--subtle-background);
        }
        .tag.ok { background: var(--success-soft); color: var(--success-color); }
        .tag.warn { background: var(--warning-soft); color: var(--warning-color); }
        .tag.info { background: var(--info-soft); color: var(--info-color); }
        .muted { font-size: 12px; opacity: .72; }
        .remote-overlay {
          position: fixed;
          inset: 0;
          z-index: 2147483000;
          background: rgba(2, 6, 23, 0.86);
          color: #f8fafc;
          display: flex;
          flex-direction: column;
          padding: 16px;
          gap: 10px;
        }
        .remote-stage {
          flex: 1 1 auto;
          min-height: 0;
          background: #090d16;
          border: 1px solid rgba(148, 163, 184, 0.3);
          border-radius: 10px;
          display: flex;
          align-items: center;
          justify-content: center;
          overflow: hidden;
          cursor: crosshair;
        }
        @media (max-width: 768px) {
          .split { flex-direction: column; }
          .list { width: 100%; max-height: 220px; }
        }
      </style>

      <div class="kpi-row">
        <div class="kpi"><div class="kpi-v">{{stats.total || 0}}</div><div class="kpi-l">Всего</div></div>
        <div class="kpi"><div class="kpi-v">{{stats.byStatus?.open || 0}}</div><div class="kpi-l">Принято</div></div>
        <div class="kpi"><div class="kpi-v">{{stats.byStatus?.in_progress || 0}}</div><div class="kpi-l">В работе</div></div>
        <div class="kpi"><div class="kpi-v">{{stats.byStatus?.answered || 0}}</div><div class="kpi-l">Готово</div></div>
        <div class="kpi"><div class="kpi-v">{{stats.slaPct ?? 100}}%</div><div class="kpi-l">SLA в срок</div></div>
        <div class="kpi"><div class="kpi-v">{{stats.avgReactionMin || 0}} мин</div><div class="kpi-l">Ср. реакция</div></div>
      </div>

      <div class="bar">
        <select class="sel" ::value="statusFilter" @change="refresh()">
          <option value="all">Все статусы</option>
          <option value="open">Принято</option>
          <option value="in_progress">В работе</option>
          <option value="answered">Готово</option>
          <option value="closed">Закрыт</option>
        </select>
        <input type="search" class="inp" style="flex:1 1 200px" placeholder="Поиск по номеру, клиенту, тексту…" ::value="query" @input="refresh()">
        <button type="button" class="btn" :disabled="busy" @tap="activateRoutes()">Активировать маршруты</button>
        <button type="button" class="btn" @tap="toggleSettings()">⚙ Настройки ИИ и эскалации</button>
      </div>

      <div class="cfg-box" ~if="showSettings">
        <div>
          <label class="muted">URL OpenAI-compatible API (или пусто — встроенная модель WORK)</label>
          <input type="text" class="inp" style="width:100%;margin-top:4px" ::value="aiCfg.apiUrl" placeholder="https://api.openai.com/v1">
        </div>
        <div>
          <label class="muted">API-ключ провайдера</label>
          <input type="text" class="inp" style="width:100%;margin-top:4px" ::value="aiCfg.apiKey" placeholder="sk-...">
        </div>
        <div>
          <label class="muted">Модель (с поддержкой Vision)</label>
          <input type="text" class="inp" style="width:100%;margin-top:4px" ::value="aiCfg.model" placeholder="gpt-4o-mini или путь модели WORK">
        </div>
        <div>
          <label class="muted">Головной узел ODANT (для эскалации франчайзера)</label>
          <input type="text" class="inp" style="width:100%;margin-top:4px" ::value="aiCfg.centralNodeOrigin" placeholder="https://support.odant.org">
        </div>
        <div style="grid-column:1/-1;display:flex;gap:12px;align-items:center;flex-wrap:wrap">
          <label style="display:flex;align-items:center;gap:6px"><input type="checkbox" ::checked="aiCfg.enabled"> Включить ИИ-анализ новых тикетов</label>
          <label style="display:flex;align-items:center;gap:6px"><input type="checkbox" ::checked="aiCfg.autoReply"> Сразу отправлять «Предварительный разбор ИИ» пользователю</label>
          <button type="button" class="btn primary" style="margin-left:auto" @tap="saveSettings()">Сохранить настройки</button>
        </div>
      </div>

      <div ~if="error" style="color:var(--error-color)">{{error}}</div>
      <div ~if="notice" style="color:var(--success-color)">{{notice}}</div>

      <div ~if="!tickets.length" class="muted" style="padding:24px;text-align:center">
        Обращений в очереди пока нет.
      </div>

      <div class="split" ~if="tickets.length">
        <div class="list">
          <div class="row" ~for="tickets" ~class="{ active: selectedId === $for.item.ticketId }" @tap="selectTicket($for.item.ticketId)">
            <div style="display:flex;justify-content:space-between;gap:6px;align-items:center">
              <b>{{$for.item.ticketId}}</b>
              <span class="tag" ~class="$for.item.status === 'answered' ? 'ok' : ($for.item.status === 'in_progress' ? 'info' : 'warn')">{{statusLabel($for.item.status)}}</span>
            </div>
            <div style="font-weight:600;font-size:12px">{{$for.item.customerName || $for.item.userName}}</div>
            <div class="muted" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis">{{$for.item.messages?.[0]?.text || 'Без описания'}}</div>
            <div style="display:flex;gap:6px;flex-wrap:wrap">
              <span class="muted">{{formatTime($for.item.createdAt)}}</span>
              <span ~if="$for.item.aiSummary?.category" class="tag info">{{$for.item.aiSummary.category}}</span>
            </div>
          </div>
        </div>

        <div class="thread" ~if="selectedTicket">
          <div style="display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap;border-bottom:1px solid var(--subtle-border);padding-bottom:8px">
            <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center">
              <b>{{selectedTicket.ticketId}}</b>
              <span class="tag" ~class="selectedTicket.status === 'answered' ? 'ok' : (selectedTicket.status === 'in_progress' ? 'info' : 'warn')">{{statusLabel(selectedTicket.status)}}</span>
              <span class="tag">{{selectedTicket.tierName}} ({{selectedTicket.reactionLabel}})</span>
              <span class="muted">Клиент: {{selectedTicket.customerName}} · {{selectedTicket.userName}}</span>
            </div>
            <div style="display:flex;gap:6px;flex-wrap:wrap">
              <button ~if="selectedTicket.status === 'open'" type="button" class="btn ok" @tap="takeInWork(selectedTicket.ticketId)">Взять в работу</button>
              <button type="button" class="btn" @tap="rerunAi(selectedTicket.ticketId)">🤖 Повторить ИИ</button>
              <button ~if="selectedTicket.status !== 'closed'" type="button" class="btn" @tap="openRemote(selectedTicket.ticketId)">🖥 Удалённый экран</button>
              <button ~if="selectedTicket.status !== 'closed'" type="button" class="btn warn" @tap="escalate(selectedTicket.ticketId)">↑ Эскалировать в ODANT</button>
              <button ~if="selectedTicket.status !== 'closed'" type="button" class="btn" @tap="closeTicket(selectedTicket.ticketId)">Закрыть</button>
            </div>
          </div>

          <div ~if="selectedTicket.aiSummary" style="padding:8px 10px;border-radius:8px;background:var(--subtle-background);font-size:12.5px">
            <div><b>ИИ-разбор ({{selectedTicket.aiSummary.model || selectedTicket.aiSummary.status}}):</b> {{selectedTicket.aiSummary.category || '—'}} · Критичность: <b>{{selectedTicket.aiSummary.severity || '—'}}</b></div>
            <div ~if="selectedTicket.aiSummary.rootCause" style="margin-top:3px"><b>Вероятная причина:</b> {{selectedTicket.aiSummary.rootCause}}</div>
            <div ~if="selectedTicket.aiSummary.engineerSummary" style="margin-top:3px"><b>Рекомендация инженеру:</b> {{selectedTicket.aiSummary.engineerSummary}}</div>
          </div>

          <div class="msgs">
            <div class="msg" ~for="selectedTicket.messages" ~class="$for.item.from === 'support' ? 'support' : 'client'">
              <div class="muted" style="margin-bottom:2px"><b>{{$for.item.author}}</b> · {{formatTime($for.item.time)}}</div>
              <div style="white-space:pre-wrap">{{$for.item.text}}</div>
              <div ~if="$for.item.attachments?.length" style="display:flex;gap:6px;flex-wrap:wrap;margin-top:6px">
                <div ~for="$for.item.attachments">
                  <img ~if="$for.$for.item.kind !== 'video'" :src="mediaUrl($for.$for.item)" style="max-width:220px;max-height:140px;border-radius:6px;border:1px solid var(--subtle-border);cursor:pointer" @tap="openMedia($for.$for.item)">
                  <video ~if="$for.$for.item.kind === 'video'" controls preload="metadata" :src="mediaUrl($for.$for.item)" style="max-width:260px;max-height:160px;border-radius:6px;background:#000"></video>
                </div>
              </div>
            </div>
          </div>

          <div ~if="selectedTicket.status !== 'closed'" style="display:flex;gap:8px;align-items:center">
            <input type="text" class="inp" style="flex:1 1 auto" placeholder="Ответ инженера клиенту…" ::value="replyText" @keydown.enter="sendReply()">
            <button type="button" class="btn primary" :disabled="sending" @tap="sendReply()">Отправить ответ</button>
          </div>
        </div>
      </div>

      <!-- Встроенный пульт Удалённого экрана для инженера -->
      <div ~if="remoteTicketId" class="remote-overlay">
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
          <b>Удалённый экран клиента · {{remoteTicketId}} ({{remoteMode === 'control' ? 'Управление' : 'Просмотр/Указка'}})</b>
          <span class="tag info">{{remoteState}}</span>
          <input type="text" class="inp" style="min-width:200px;background:#1e293b;color:#fff;border-color:#475569" ::value="remoteText" placeholder="Ввести текст на экран…" @keydown.enter="sendRemoteText()">
          <button type="button" class="btn primary" @tap="sendRemoteText()">Ввести текст</button>
          <button type="button" class="btn" style="margin-left:auto;background:#dc2626;border-color:#dc2626;color:#fff" @tap="closeRemote()">Завершить сессию</button>
        </div>
        <div class="remote-stage"
          @mousemove="onRemotePointer($event)"
          @click="onRemoteClick($event)"
          @wheel.prevent="onRemoteWheel($event)">
          <video id="deskRemoteVideo" autoplay playsinline muted style="max-width:100%;max-height:100%;display:none"></video>
          <img id="deskRemoteImg" :src="remoteFrameUrl" ~if="remoteFrameUrl && !remoteHasVideo" style="max-width:100%;max-height:100%;object-fit:contain;pointer-events:none">
          <div ~if="!remoteFrameUrl && !remoteHasVideo" class="muted" style="color:#94a3b8">Ожидание подключения экрана клиента…</div>
        </div>
      </div>

      <div ~if="previewUrl" class="remote-overlay" style="align-items:center;justify-content:center" @tap="previewUrl = ''">
        <img :src="previewUrl" style="max-width:95vw;max-height:90vh;border-radius:10px">
      </div>
    `,
    pluginSource: { $def: null, set(n) { /* значение кэширует Reactor.set */ } },
    tickets: [],
    stats: {},
    statusFilter: 'all',
    query: '',
    selectedId: '',
    replyText: '',
    sending: false,
    busy: false,
    error: '',
    notice: '',
    showSettings: false,
    aiCfg: { enabled: true, autoReply: true, apiUrl: '', apiKey: '', model: '', centralNodeOrigin: '' },
    _mediaCache: {},
    previewUrl: '',
    remoteTicketId: '',
    remoteMode: 'view',
    remoteState: 'requested',
    remoteFrameUrl: '',
    remoteHasVideo: false,
    remoteText: '',
    _remotePc: null,
    _remoteTimer: null,
    _remoteEvents: [],
    _timer: null,
    get selectedTicket() {
      return (this.tickets || []).find(t => t.ticketId === this.selectedId) || this.tickets?.[0] || null;
    },
    attached() {
      this.refresh();
      // Обновление — по push-событиям поддержки (без поллинга, канон §7).
      this._onSupportUpdate = () => this.refresh();
      try { WORK?.chatEvents?.addEventListener('support:update', this._onSupportUpdate); } catch { /* ignore */ }
      window.addEventListener('support:update', this._onSupportUpdate);
    },
    detached() {
      try { WORK?.chatEvents?.removeEventListener('support:update', this._onSupportUpdate); } catch { /* ignore */ }
      window.removeEventListener('support:update', this._onSupportUpdate);
      this.closeRemote();
    },
    statusLabel(st) {
      return { open: 'Принято', in_progress: 'В работе', answered: 'Готово', closed: 'Закрыт' }[st] || st || 'Принято';
    },
    formatTime(ms) {
      if (!ms) return '';
      try { return new Date(ms).toLocaleString('ru-RU', { dateStyle: 'short', timeStyle: 'short' }); }
      catch { return ''; }
    },
    async refresh() {
      if (typeof WORK?.fetch !== 'function') return;
      try {
        const res = await (this.pluginSource || this.$item).fetch('support_desk_list', { status: this.statusFilter, q: this.query });
        this.tickets = Array.isArray(res?.tickets) ? res.tickets : [];
        this.stats = res?.stats || {};
        if (!this.selectedId && this.tickets.length)
          this.selectedId = this.tickets[0].ticketId;
        if (this.selectedTicket)
          this._preloadMedia(this.selectedTicket);
      }
      catch (err) {
        this.error = String(err?.message || err);
      }
    },
    selectTicket(id) {
      this.selectedId = id;
      if (this.selectedTicket)
        this._preloadMedia(this.selectedTicket);
    },
    mediaUrl(att) {
      return att?.id ? (this._mediaCache?.[att.id] || '') : '';
    },
    async _preloadMedia(t) {
      for (const m of t?.messages || []) {
        for (const a of m?.attachments || []) {
          if (!a?.id || this._mediaCache[a.id]) continue;
          try {
            const res = await (this.pluginSource || this.$item).fetch('support_desk_media', { ticketId: t.ticketId, file: a.id });
            if (res?.dataUrl)
              this._mediaCache = { ...this._mediaCache, [a.id]: res.dataUrl };
          }
          catch { /* ignore */ }
        }
      }
    },
    openMedia(att) {
      const u = this.mediaUrl(att);
      if (u && att?.kind !== 'video') this.previewUrl = u;
    },
    async activateRoutes() {
      const api = this.pluginSource || this.$item;
      if (!api?.fetch || this.busy) return;
      this.busy = true;
      this.error = '';
      this.notice = '';
      try {
        const res = await api.fetch('support_activate_routes', {}, JSON.stringify({}));
        const prefixes = Array.isArray(res?.activatedPrefixes) ? res.activatedPrefixes : [];
        const supportPrefixes = Array.isArray(res?.support?.prefixes) ? res.support.prefixes : [];
        const all = [...prefixes, ...supportPrefixes];
        if (all.length)
          this.notice = `HTTP-маршруты активированы: ${all.join(', ')}.`;
        else
          this.notice = 'HTTP-маршруты лицензирования активированы.';
        if (res?.support?.error)
          this.notice += ` Маршруты поддержки не активированы: ${res.support.error}`;
        else if (!res?.support?.active)
          this.notice += ' Плагин support не активен — его маршруты не активированы.';
      }
      catch (err) {
        this.error = String(err?.message || err);
      }
      finally {
        this.busy = false;
      }
    },
    async toggleSettings() {
      this.showSettings = !this.showSettings;
      if (this.showSettings) {
        const res = await (this.pluginSource || this.$item).fetch('support_desk_ai_config_get').catch(() => null);
        if (res?.config) this.aiCfg = { ...this.aiCfg, ...res.config };
      }
    },
    async saveSettings() {
      this.error = '';
      try {
        const res = await (this.pluginSource || this.$item).fetch('support_desk_ai_config_save', {}, JSON.stringify(this.aiCfg));
        if (res?.config) this.aiCfg = { ...this.aiCfg, ...res.config };
        this.showSettings = false;
      }
      catch (err) {
        this.error = String(err?.message || err);
      }
    },
    async takeInWork(ticketId) {
      await (this.pluginSource || this.$item).fetch('support_desk_take', {}, JSON.stringify({ ticketId }));
      await this.refresh();
    },
    async rerunAi(ticketId) {
      await (this.pluginSource || this.$item).fetch('support_desk_ai_analyze', {}, JSON.stringify({ ticketId }));
      await this.refresh();
    },
    async sendReply() {
      const text = String(this.replyText || '').trim();
      if (!text || !this.selectedTicket) return;
      this.sending = true;
      try {
        await (this.pluginSource || this.$item).fetch('support_desk_reply', {}, JSON.stringify({ ticketId: this.selectedTicket.ticketId, text }));
        this.replyText = '';
        await this.refresh();
      }
      catch (err) {
        this.error = String(err?.message || err);
      }
      finally {
        this.sending = false;
      }
    },
    async escalate(ticketId) {
      try {
        await (this.pluginSource || this.$item).fetch('support_desk_escalate', {}, JSON.stringify({ ticketId }));
        await this.refresh();
      }
      catch (err) {
        this.error = String(err?.message || err);
      }
    },
    async closeTicket(ticketId) {
      await (this.pluginSource || this.$item).fetch('support_desk_close', {}, JSON.stringify({ ticketId }));
      await this.refresh();
    },
    async openRemote(ticketId) {
      this.remoteTicketId = ticketId;
      this.remoteState = 'requested';
      this.remoteFrameUrl = '';
      this.remoteHasVideo = false;
      this._remoteEvents = [];
      try {
        const pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] });
        this._remotePc = pc;
        pc.addTransceiver('video', { direction: 'recvonly' });
        pc.ontrack = (e) => {
          const v = this.$('#deskRemoteVideo');
          if (v && e.streams?.[0]) {
            v.srcObject = e.streams[0];
            v.style.display = 'block';
            this.remoteHasVideo = true;
          }
        };
        pc.onicecandidate = (e) => {
          if (e.candidate && this.remoteTicketId) {
            (this.pluginSource || this.$item).fetch('support_desk_remote', {}, JSON.stringify({
              ticketId: this.remoteTicketId, action: 'ice', candidate: e.candidate.toJSON ? e.candidate.toJSON() : e.candidate,
            })).catch(() => {});
          }
        };
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        await (this.pluginSource || this.$item).fetch('support_desk_remote', {}, JSON.stringify({ ticketId, action: 'request' }));
        await (this.pluginSource || this.$item).fetch('support_desk_remote', {}, JSON.stringify({ ticketId, action: 'offer', offer: { type: offer.type, sdp: offer.sdp } }));
      }
      catch { /* fallback frames */ }

      if (this._remoteTimer) clearInterval(this._remoteTimer);
      this._remoteTimer = setInterval(async () => {
        if (!this.remoteTicketId) return;
        try {
          if (this._remoteEvents.length) {
            const evs = this._remoteEvents.splice(0, 50);
            await (this.pluginSource || this.$item).fetch('support_desk_remote', {}, JSON.stringify({ ticketId: this.remoteTicketId, action: 'control', events: evs })).catch(() => {});
          }
          const res = await (this.pluginSource || this.$item).fetch('support_desk_remote', {}, JSON.stringify({ ticketId: this.remoteTicketId, action: 'poll' }));
          const r = res?.remote;
          if (!r) return;
          this.remoteState = r.state || 'requested';
          this.remoteMode = r.mode || 'view';
          if (r.answer && this._remotePc && !this._remotePc.remoteDescription) {
            await this._remotePc.setRemoteDescription(new RTCSessionDescription(r.answer)).catch(() => {});
          }
          for (const c of r.clientIce || [])
            await this._remotePc?.addIceCandidate(new RTCIceCandidate(c)).catch(() => {});
          if (r.frame?.dataUrl)
            this.remoteFrameUrl = r.frame.dataUrl;
          if (r.state === 'ended')
            this.closeRemote(false);
        }
        catch { /* ignore */ }
      }, 650);
    },
    _stageNormCoords(e) {
      const el = e.currentTarget;
      const r = el.getBoundingClientRect();
      return {
        x: Math.max(0, Math.min(1, (e.clientX - r.left) / Math.max(1, r.width))),
        y: Math.max(0, Math.min(1, (e.clientY - r.top) / Math.max(1, r.height))),
      };
    },
    onRemotePointer(e) {
      if (!this.remoteTicketId) return;
      const pt = this._stageNormCoords(e);
      this._remoteEvents.push({ type: 'pointer', ...pt });
    },
    onRemoteClick(e) {
      if (!this.remoteTicketId || this.remoteMode !== 'control') return;
      const pt = this._stageNormCoords(e);
      this._remoteEvents.push({ type: 'click', ...pt });
    },
    onRemoteWheel(e) {
      if (!this.remoteTicketId || this.remoteMode !== 'control') return;
      const pt = this._stageNormCoords(e);
      this._remoteEvents.push({ type: 'scroll', ...pt, deltaY: e.deltaY });
    },
    sendRemoteText() {
      const text = String(this.remoteText || '');
      if (!text || !this.remoteTicketId || this.remoteMode !== 'control') return;
      this._remoteEvents.push({ type: 'input', x: 0.5, y: 0.5, text });
      this.remoteText = '';
    },
    async closeRemote(notify = true) {
      const tid = this.remoteTicketId;
      this.remoteTicketId = '';
      if (this._remoteTimer) { clearInterval(this._remoteTimer); this._remoteTimer = null; }
      try { this._remotePc?.close(); } catch { /* ignore */ }
      this._remotePc = null;
      if (notify && tid) {
        await (this.pluginSource || this.$item).fetch('support_desk_remote', {}, JSON.stringify({ ticketId: tid, action: 'end' })).catch(() => {});
      }
    },
  },
};
