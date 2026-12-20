/**
 * Клиентская форма «Поддержка» роли «Личный кабинет» WORK HUB.
 * Плагин licensing → client_my_tickets / client_ticket_create / client_ticket_reply (свои обращения).
 */
export default {
    label: 'Поддержка',
    description: 'Обращения клиента в службу поддержки WORK HUB: история и отправка вопросов',
    icon: 'carbon:headset',
    order: 40,
    component: {
        imports: 'oda//icon',
        template: /* html */`
        <style>
            :host { @apply --vertical; @apply --flex; overflow: auto; background: var(--content-background); color: var(--content-color); padding: 16px 20px 28px; gap: 14px; box-sizing: border-box; }
            .bar { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; justify-content: space-between; }
            .card { border: 1px solid var(--border-color, #e2e8f0); border-radius: 12px; background: var(--header-background, #fff); padding: 14px 16px; display: flex; flex-direction: column; gap: 10px; }
            .h { font-size: 14.5px; font-weight: 700; display: flex; align-items: center; gap: 8px; }
            .btn { display: inline-flex; align-items: center; gap: 6px; padding: 7px 12px; border-radius: 8px; border: 1px solid var(--border-color, #cbd5e1); background: var(--content-background, #fff); color: inherit; font-size: 12.5px; font-weight: 600; cursor: pointer; }
            .btn[primary] { background: #0f766e; border-color: #0f766e; color: #fff; }
            .btn:disabled { opacity: 0.55; cursor: default; }
            .inp { padding: 6px 9px; border-radius: 7px; border: 1px solid var(--border-color, #cbd5e1); background: var(--content-background, #fff); color: inherit; font-size: 12.5px; width: 100%; box-sizing: border-box; font-family: inherit; }
            textarea.inp { min-height: 70px; resize: vertical; }
            .ticket { border: 1px solid var(--border-color, #e2e8f0); border-radius: 10px; padding: 10px 12px; cursor: pointer; display: flex; flex-direction: column; gap: 4px; }
            .ticket[active] { border-color: #0f766e; background: rgba(15, 118, 110, 0.06); }
            .muted { opacity: 0.65; font-size: 12.5px; }
            .msg { padding: 8px 10px; border-radius: 8px; background: var(--content-background, #f8fafc); border: 1px solid var(--border-color, #e2e8f0); font-size: 12.5px; }
            .msg[support] { background: rgba(15, 118, 110, 0.08); }
            .notice { padding: 10px 13px; border-radius: 9px; font-size: 12.5px; background: rgba(16, 185, 129, 0.12); color: #047857; }
            .notice[error] { background: rgba(239, 68, 68, 0.12); color: #b91c1c; }
        </style>

        <div class="bar">
            <div class="h"><oda-icon icon="carbon:headset" :size="18"></oda-icon><span>Поддержка</span></div>
            <button type="button" class="btn" :disabled="loading" @tap="load"><oda-icon icon="icons:refresh" :size="16"></oda-icon><span>Обновить</span></button>
        </div>

        <div ~if="noticeText" class="notice" :error="noticeError">{{noticeText}}</div>

        <div class="card">
            <div class="h"><oda-icon icon="carbon:add-comment" :size="18"></oda-icon><span>Новое обращение</span></div>
            <textarea class="inp" ::value="newText" placeholder="Опишите вопрос: сервер, лицензия, оплата или работа WORK"></textarea>
            <div style="display:flex;justify-content:flex-end;">
                <button type="button" class="btn" primary :disabled="busy" @tap="createTicket">Отправить обращение</button>
            </div>
        </div>

        <div class="card">
            <div class="h"><oda-icon icon="carbon:parent-child" :size="18"></oda-icon><span>Мои обращения ({{tickets.length}})</span></div>
            <div ~if="!tickets.length" class="muted">Обращений пока нет.</div>
            <div ~for="tickets" class="ticket" :active="$for.item.ticketId === selectedId" @tap="selectTicket($for.item.ticketId)">
                <b>{{$for.item.ticketId}}</b>
                <span class="muted">{{$for.item.tierName || 'обращение'}} · статус: {{$for.item.status}} · {{$for.item.dateText}}</span>
            </div>
        </div>

        <div class="card" ~if="selected">
            <div class="h"><oda-icon icon="carbon:chat" :size="18"></oda-icon><span>{{selected.ticketId}} · {{selected.status}}</span></div>
            <div ~for="selected.messages" class="msg" :support="$for.item.from === 'support'">
                <div class="muted">{{$for.item.author}} · {{$for.item.timeText}}</div>
                <div>{{$for.item.text}}</div>
            </div>
            <div ~if="selected.status !== 'closed'" style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
                <input class="inp" type="text" ::value="replyText" placeholder="Ответ в обращение" style="flex:1;min-width:200px;" />
                <button type="button" class="btn" primary :disabled="busy" @tap="reply">Отправить</button>
            </div>
        </div>
        `,
        $item: {
            $def: null,
            set(n) { if (n) this.load(n); },
        },
        loading: false,
        busy: false,
        tickets: [],
        selectedId: '',
        selected: null,
        newText: '',
        replyText: '',
        noticeText: '',
        noticeError: false,
        async attached() {
            if (this.$item && !this.tickets.length)
                await this.load(this.$item);
        },
        notify(text, error = false) {
            this.noticeText = text;
            this.noticeError = Boolean(error);
        },
        async load(item) {
            const target = item || this.$item;
            if (!target?.fetch) return;
            this.loading = true;
            try {
                const res = await target.fetch('client_my_tickets');
                const fmt = (ts) => ts ? new Date(Number(ts)).toLocaleString('ru-RU') : '';
                this.tickets = (res?.tickets || []).map(t => ({
                    ...t,
                    dateText: fmt(t.createdAt),
                    messages: (t.messages || []).map(m => ({ ...m, timeText: fmt(m.time) })),
                }));
                if (!this.tickets.some(t => t.ticketId === this.selectedId))
                    this.selectedId = '';
                this.selected = this.tickets.find(t => t.ticketId === this.selectedId) || null;
            }
            catch (e) { this.notify(String(e?.message || e), true); }
            finally { this.loading = false; }
        },
        selectTicket(id) {
            this.selectedId = id || '';
            this.selected = this.tickets.find(t => t.ticketId === this.selectedId) || null;
            this.replyText = '';
        },
        async createTicket() {
            const text = String(this.newText || '').trim();
            if (!text || !this.$item?.fetch || this.busy) return;
            this.busy = true;
            try {
                const res = await this.$item.fetch('client_ticket_create', {}, JSON.stringify({ text }));
                this.newText = '';
                this.selectedId = res?.ticket?.ticketId || '';
                this.notify(`Обращение ${res?.ticket?.ticketId || ''} создано.`);
                await this.load();
            }
            catch (e) { this.notify(String(e?.message || e), true); }
            finally { this.busy = false; }
        },
        async reply() {
            const text = String(this.replyText || '').trim();
            if (!text || !this.selectedId || !this.$item?.fetch || this.busy) return;
            this.busy = true;
            try {
                await this.$item.fetch('client_ticket_reply', {}, JSON.stringify({ ticketId: this.selectedId, text }));
                this.replyText = '';
                this.notify('Сообщение отправлено.');
                await this.load();
            }
            catch (e) { this.notify(String(e?.message || e), true); }
            finally { this.busy = false; }
        },
    },
};
