/**
 * Вкладка «Мои серверы» личного кабинета пользователя `$user` (плагин licensing).
 * 1-й слой: аккаунт, добавление сервера и список серверов.
 * 2-й слой: карточка сервера и его лицензии (второй слой внутри «Моих серверов»),
 * привязка HWID, токен owk1, переименование/удаление и обращение в поддержку по серверу.
 * Все методы вызываются на плагине-источнике (pluginSource), работают только со своей сессией.
 */
export default {
    label: 'Мои серверы',
    description: 'Серверы и лицензии пользователя: привязка устройств, токен подключения и поддержка',
    icon: 'carbon:bare-metal-server',
    order: 10,
    async allowUse($context, params) {
        if (!$context?.id || $context?.DATA?.usersContainer)
            return false;
        const uid = $context?.constructor?.resolveUid?.(params) || params?.session?.uid || '';
        return Boolean(uid && $context.id === uid);
    },
    component: {
        imports: 'oda//icon',
        template: /* html */`
        <style>
            :host { @apply --vertical; @apply --flex; overflow: auto; background: var(--content-background); color: var(--content-color); padding: 16px 20px 28px; gap: 14px; box-sizing: border-box; }
            .card { border: 1px solid var(--subtle-border, var(--border-color, #e2e8f0)); border-radius: 12px; background: var(--subtle-background, #f8fafc); padding: 14px 16px; display: flex; flex-direction: column; gap: 10px; }
            .h { font-size: 14.5px; font-weight: 700; display: flex; align-items: center; gap: 8px; }
            .btn { display: inline-flex; align-items: center; gap: 6px; padding: 7px 12px; border-radius: 8px; border: 1px solid var(--border-color, #cbd5e1); background: var(--content-background, #fff); color: inherit; font-size: 12.5px; font-weight: 600; cursor: pointer; }
            .btn[primary] { background: #0f766e; border-color: #0f766e; color: #fff; }
            .btn:disabled { opacity: 0.55; cursor: default; }
            .inp { padding: 6px 9px; border-radius: 7px; border: 1px solid var(--border-color, #cbd5e1); background: var(--content-background, #fff); color: inherit; font-size: 12.5px; width: 100%; box-sizing: border-box; font-family: inherit; }
            textarea.inp { min-height: 70px; resize: vertical; }
            .muted { opacity: 0.65; font-size: 12.5px; }
            .notice { padding: 10px 13px; border-radius: 9px; font-size: 12.5px; background: rgba(16, 185, 129, 0.12); color: #047857; }
            .notice[error] { background: rgba(239, 68, 68, 0.12); color: #b91c1c; }
            .pill { display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 11.5px; background: rgba(15, 118, 110, 0.12); color: #0f766e; }
            .srv { border: 1px solid var(--border-color, #e2e8f0); border-radius: 10px; padding: 10px 12px; display: flex; align-items: center; justify-content: space-between; gap: 10px; cursor: pointer; }
            .srv:hover { border-color: #0f766e; background: rgba(15, 118, 110, 0.05); }
            .srv-main { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
            .srv-side { display: flex; flex-direction: column; align-items: flex-end; gap: 6px; flex-shrink: 0; }
            .kv { display: grid; grid-template-columns: 170px 1fr; gap: 6px 12px; font-size: 12.5px; align-items: baseline; }
            .token { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11.5px; word-break: break-all; padding: 7px 9px; border-radius: 7px; background: var(--content-background, #fff); border: 1px solid var(--border-color, #e2e8f0); }
            .row { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
        </style>

        <div ~if="noticeText" class="notice" :error="noticeError">{{noticeText}}</div>

        <div ~if="!selected" style="display:flex;flex-direction:column;gap:14px;">
            <div ~if="profile" class="card">
                <div class="muted">Аккаунт: <b>{{profile.email}}</b> <span ~if="profile.companyName">· {{profile.companyName}}</span> <span ~if="profile.accountId">· {{profile.accountId}}</span></div>
            </div>

            <div class="card">
                <div class="h"><oda-icon icon="carbon:add" :size="18"></oda-icon><span>Добавить сервер</span></div>
                <div class="row">
                    <input class="inp" type="text" ::value="serverName" placeholder="Название сервера (например, Офис Москва)" style="flex:1;min-width:200px;" />
                    <button type="button" class="btn" primary :disabled="busy" @tap="createServer">Добавить сервер</button>
                </div>
                <div class="muted">Новый сервер получит токен привязки владельца (owk1) и будет доступен для активации лицензии.</div>
            </div>

            <div class="card">
                <div class="h"><oda-icon icon="carbon:server" :size="18"></oda-icon><span>Серверы ({{servers.length}})</span></div>
                <div ~if="!servers.length" class="muted">Серверов пока нет — добавьте первый.</div>
                <div class="srv" ~for="servers" @tap="openServer($for.item)">
                    <div class="srv-main">
                        <b>{{$for.item.serverName || $for.item.licenseId}}</b>
                        <div class="muted">Лицензия {{$for.item.licenseId}} · {{$for.item.unlimited ? 'Безлимит' : $for.item.totalSeats + ' мест'}} · {{$for.item.hwidBound ? 'HWID привязан' : 'HWID не привязан'}}</div>
                    </div>
                    <div class="srv-side">
                        <span ~if="$for.item.supportActive" class="pill">поддержка активна</span>
                        <span class="btn">Открыть →</span>
                    </div>
                </div>
            </div>
        </div>

        <div ~if="selected" style="display:flex;flex-direction:column;gap:14px;">
            <div class="row">
                <button type="button" class="btn" @tap="back">← Мои серверы</button>
                <button type="button" class="btn" :disabled="loading" @tap="load">Обновить</button>
            </div>

            <div class="card">
                <div class="h"><oda-icon icon="carbon:bare-metal-server" :size="18"></oda-icon><span>{{selected.serverName || selected.licenseId}}</span></div>
                <div class="kv">
                    <span class="muted">Название сервера</span><b>{{selected.serverName || '—'}}</b>
                    <span class="muted">Привязка к железу (HWID)</span><span>{{selected.hwidBound ? 'Привязан' : 'Не привязан'}} <span class="muted" ~if="selected.hwid">· {{selected.hwid}}</span></span>
                    <span class="muted">Домен сервера</span><span>{{selected.hubUrl || '—'}}</span>
                </div>
                <div class="row">
                    <button type="button" class="btn" :disabled="busy" @tap="renameServer(selected)">Переименовать</button>
                    <button type="button" class="btn" :disabled="busy" @tap="deleteServer(selected)">Удалить сервер</button>
                </div>
                <div ~if="selected.hubToken">
                    <div class="muted" style="margin-bottom:4px;">Токен привязки сервера (owk1)</div>
                    <div class="row">
                        <div class="token" style="flex:1;min-width:200px;">{{selected.hubToken}}</div>
                        <button type="button" class="btn" @tap="copyToken(selected)">Скопировать</button>
                    </div>
                </div>
            </div>

            <div class="card">
                <div class="h"><oda-icon icon="carbon:license" :size="18"></oda-icon><span>Лицензия</span></div>
                <div class="kv">
                    <span class="muted">Номер лицензии</span><b>{{selected.licenseId || '—'}}</b>
                    <span class="muted">Тариф</span><span>{{selected.sku || '—'}}</span>
                    <span class="muted">Рабочие места</span><span><span ~if="selected.unlimited" class="pill">Безлимит</span><span ~if="!selected.unlimited"><b>{{selected.totalSeats}}</b> (базовых: {{selected.baseSeats}}, доп.: {{selected.addonSeats}})</span></span>
                    <span class="muted">Активация</span><span>{{selected.baseActivated ? 'Активна' : 'Ожидает активации'}}</span>
                    <span class="muted">Дата выдачи</span><span>{{selected.issuedAtText || '—'}}</span>
                    <span class="muted">Поддержка</span><span>{{selected.supportTier || '—'}} <span ~if="selected.supportActive" class="pill">активна</span></span>
                    <span class="muted">Поддержка до</span><span>{{selected.supportUntilText || '—'}} <span class="muted" ~if="selected.supportRemaining">· обращений: {{selected.supportRemaining}}</span></span>
                    <span class="muted">Владелец</span><span>{{selected.customerName || profile?.email || '—'}}</span>
                </div>
            </div>

            <div class="card">
                <div class="h"><oda-icon icon="carbon:headset" :size="18"></oda-icon><span>Нужна помощь?</span></div>
                <div ~if="!ticketOpen && !ticketSent" class="row">
                    <button type="button" class="btn" primary @tap="openTicket">Сообщить о проблеме с сервером</button>
                </div>
                <div ~if="ticketOpen" style="display:flex;flex-direction:column;gap:8px;">
                    <textarea class="inp" ::value="ticketText" placeholder="Опишите проблему: сервер, лицензия, привязка HWID или оплата"></textarea>
                    <div class="row">
                        <button type="button" class="btn" primary :disabled="busy" @tap="sendTicket">Отправить обращение</button>
                        <button type="button" class="btn" :disabled="busy" @tap="cancelTicket">Отмена</button>
                    </div>
                </div>
            </div>
        </div>
        `,
        $item: { $def: null, set(n) { /* загрузка в attached() */ } },
        pluginSource: { $def: null, set(n) { /* значение кэширует Reactor.set */ } },
        loading: false,
        busy: false,
        loaded: false,
        profile: null,
        servers: [],
        selected: null,
        serverName: '',
        ticketOpen: false,
        ticketText: '',
        ticketSent: '',
        noticeText: '',
        noticeError: false,
        get headerActions() {
            return [{ id: 'refresh', icon: 'icons:refresh', label: 'Обновить', disabled: Boolean(this.loading || this.busy), onClick: () => this.load() }];
        },
        async attached() {
            if (!this.loaded)
                await this.load();
        },
        api() {
            return this.pluginSource || this.$item;
        },
        setNotice(text, error = false) {
            this.noticeText = text;
            this.noticeError = Boolean(error);
        },
        openServer(s) {
            if (!s) return;
            this.selected = s;
            this.ticketOpen = false;
            this.ticketText = '';
            this.ticketSent = '';
            this.noticeText = '';
            this.noticeError = false;
        },
        back() {
            this.selected = null;
            this.ticketOpen = false;
            this.ticketText = '';
            this.ticketSent = '';
            this.noticeText = '';
            this.noticeError = false;
        },
        async load() {
            const api = this.api();
            if (!api?.fetch) return;
            this.loading = true;
            try {
                const [profile, res] = await Promise.all([
                    api.fetch('client_profile').catch(() => null),
                    api.fetch('client_my_servers'),
                ]);
                this.profile = profile;
                const fmt = (ts) => ts ? new Date(Number(ts)).toLocaleDateString('ru-RU') : '';
                this.servers = (Array.isArray(res?.servers) ? res.servers : []).map(s => ({
                    ...s,
                    serverName: String(s.serverName || ''),
                    licenseId: String(s.licenseId || ''),
                    sku: String(s.sku || s.baseSku || ''),
                    baseSeats: Number(s.baseSeats || 0),
                    addonSeats: Number(s.addonSeats || 0),
                    totalSeats: Number(s.totalSeats || 0),
                    unlimited: s.unlimited === true,
                    baseActivated: s.baseActivated !== false,
                    issuedAtText: fmt(s.issuedAt),
                    supportActive: Boolean(s.supportActive),
                    supportTier: String(s.supportTier || ''),
                    supportUntilText: fmt(s.supportUntil),
                    supportRemaining: Number(s.supportRemaining || 0),
                    customerName: String(s.customerName || ''),
                    hwidBound: Boolean(s.hwidBound),
                    hwid: String(s.hwid || ''),
                    hubToken: String(s.hubToken || ''),
                    hubUrl: String(s.hubUrl || ''),
                }));
                this.loaded = true;
                if (this.selected) {
                    const id = this.selected.licenseId;
                    this.selected = this.servers.find(s => s.licenseId === id) || null;
                }
            }
            catch (e) { this.setNotice(String(e?.message || e), true); }
            finally { this.loading = false; }
        },
        async createServer() {
            const name = String(this.serverName || '').trim();
            const api = this.api();
            if (!name || !api?.fetch || this.busy) return;
            this.busy = true;
            try {
                await api.fetch('client_server_create', {}, JSON.stringify({ serverName: name }));
                this.serverName = '';
                this.setNotice(`Сервер «${name}» добавлен.`);
                await this.load();
            }
            catch (e) { this.setNotice(String(e?.message || e), true); }
            finally { this.busy = false; }
        },
        async renameServer(s) {
            const api = this.api();
            if (!s?.licenseId || !api?.fetch || this.busy) return;
            const next = window.prompt('Новое название сервера', s.serverName || '');
            if (!next || !String(next).trim()) return;
            this.busy = true;
            try {
                await api.fetch('client_server_rename', {}, JSON.stringify({ licenseId: s.licenseId, serverName: String(next).trim() }));
                this.setNotice('Название сервера обновлено.');
                await this.load();
            }
            catch (e) { this.setNotice(String(e?.message || e), true); }
            finally { this.busy = false; }
        },
        async deleteServer(s) {
            const api = this.api();
            if (!s?.licenseId || !api?.fetch || this.busy) return;
            if (!window.confirm(`Удалить сервер «${s.serverName || s.licenseId}» и его лицензию?`)) return;
            this.busy = true;
            try {
                await api.fetch('client_server_delete', {}, JSON.stringify({ licenseId: s.licenseId }));
                this.selected = null;
                this.setNotice('Сервер удалён.');
                await this.load();
            }
            catch (e) { this.setNotice(String(e?.message || e), true); }
            finally { this.busy = false; }
        },
        async copyToken(s) {
            const token = String(s?.hubToken || '');
            if (!token) {
                this.setNotice('Токен привязки не выдан.', true);
                return;
            }
            try {
                await navigator.clipboard.writeText(token);
                this.setNotice('Токен привязки скопирован.');
            }
            catch (e) { this.setNotice('Не удалось скопировать токен: ' + String(e?.message || e), true); }
        },
        openTicket() {
            this.ticketOpen = true;
            this.ticketSent = '';
        },
        cancelTicket() {
            this.ticketOpen = false;
            this.ticketText = '';
        },
        async sendTicket() {
            const api = this.api();
            const text = String(this.ticketText || '').trim();
            if (!text || !api?.fetch || this.busy) return;
            this.busy = true;
            try {
                const res = await api.fetch('client_ticket_create', {}, JSON.stringify({
                    text,
                    licenseId: this.selected?.licenseId || '',
                    subject: `Проблема с сервером ${this.selected?.serverName || this.selected?.licenseId || ''}`.trim(),
                }));
                this.ticketOpen = false;
                this.ticketText = '';
                this.ticketSent = `Обращение ${res?.ticket?.ticketId || ''} создано — служба поддержки свяжется с вами.`;
                this.setNotice(this.ticketSent);
            }
            catch (e) { this.setNotice(String(e?.message || e), true); }
            finally { this.busy = false; }
        },
    },
};
