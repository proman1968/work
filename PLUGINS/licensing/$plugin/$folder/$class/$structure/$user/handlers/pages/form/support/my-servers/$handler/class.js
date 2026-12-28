/**
 * Вкладка «Мои серверы» личного кабинета пользователя `$user` (плагин licensing).
 * 1-й слой: адаптивная flex-сетка плашек серверов (в стиле маркетплейса, Mobile-First через oda/tools/styles/styles.js).
 * Серверы регистрируются автоматически по HWID при переходе из своего WORK.
 * 2-й слой: карточка сервера и его лицензии, привязка HWID, кнопка возврата/привязки, токен owk1,
 * переименование/удаление и обращение в поддержку по серверу.
 */
export default {
    label: 'Мои серверы',
    description: 'Серверы и лицензии пользователя: привязка устройств, токен подключения и поддержка',
    icon: 'carbon:bare-metal-server',
    order: 20,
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
            :host { @apply --vertical; @apply --flex; overflow: auto; background: var(--content-background); color: var(--content-color); padding: 14px 16px 28px; gap: 14px; box-sizing: border-box; }
            .card { @apply --vertical; border: 1px solid var(--subtle-border, var(--border-color)); border-radius: 12px; background: var(--subtle-background); padding: 14px 16px; gap: 10px; box-sizing: border-box; }
            .h { @apply --horizontal; font-size: 14.5px; font-weight: 700; align-items: center; gap: 8px; flex-wrap: wrap; }
            .btn { display: inline-flex; align-items: center; justify-content: center; gap: 6px; padding: 7px 12px; border-radius: 8px; border: 1px solid var(--border-color); background: var(--content-background); color: inherit; font-size: 12.5px; font-weight: 600; cursor: pointer; }
            .btn[primary] { background: var(--accent-color); border-color: var(--accent-color); color: var(--accent-back); }
            .btn:disabled { opacity: 0.55; cursor: default; }
            .inp { padding: 6px 9px; border-radius: 7px; border: 1px solid var(--border-color); background: var(--content-background); color: inherit; font-size: 12.5px; width: 100%; box-sizing: border-box; font-family: inherit; }
            textarea.inp { min-height: 70px; resize: vertical; }
            .muted { opacity: 0.68; font-size: 12.5px; }
            .notice { padding: 10px 13px; border-radius: 9px; font-size: 12.5px; background: var(--success-soft); color: var(--success-color); }
            .notice[error] { background: var(--error-soft); color: var(--error-color); }
            .pill { display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 11.5px; font-weight: 600; background: var(--accent-soft); color: var(--accent-color); white-space: nowrap; }
            .pill[warn] { background: var(--warning-soft); color: var(--warning-color); }
            .srv-grid { @apply --horizontal; flex-wrap: wrap; gap: 12px; align-items: stretch; }
            .srv-tile { @apply --vertical; flex: 1 1 260px; max-width: 100%; min-width: 0; border: 1px solid var(--border-color); border-radius: 12px; padding: 14px 16px; gap: 8px; cursor: pointer; background: var(--content-background); box-sizing: border-box; transition: border-color .15s, box-shadow .15s; }
            .srv-tile:hover { border-color: var(--accent-color); box-shadow: 0 2px 10px color-mix(in oklch, var(--accent-color) 10%, transparent); }
            .srv-tile-head { @apply --horizontal; justify-content: space-between; align-items: flex-start; gap: 8px; }
            .srv-title { font-size: 14px; font-weight: 700; word-break: break-word; }
            .srv-meta { @apply --vertical; gap: 4px; font-size: 12.5px; opacity: 0.78; }
            .srv-foot { @apply --horizontal; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap; margin-top: auto; padding-top: 6px; border-top: 1px solid var(--subtle-border, var(--border-color)); font-size: 12px; }
            .kv-list { @apply --vertical; gap: 8px; font-size: 12.5px; }
            .kv-row { @apply --horizontal; flex-wrap: wrap; gap: 4px 12px; align-items: baseline; }
            .kv-k { flex: 0 1 180px; min-width: 120px; opacity: 0.68; }
            .kv-v { flex: 1 1 200px; min-width: 0; word-break: break-word; }
            .token { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11.5px; word-break: break-all; padding: 7px 9px; border-radius: 7px; background: var(--content-background); border: 1px solid var(--border-color); }
            .row { @apply --horizontal; gap: 8px; flex-wrap: wrap; align-items: center; }
        </style>

        <div ~if="noticeText" class="notice" :error="noticeError">{{noticeText}}</div>

        <div ~if="!selected" vertical style="gap: 14px;">
            <div class="h"><oda-icon icon="carbon:server" :size="18"></oda-icon><span>Серверы ({{servers.length}})</span></div>
            <div ~if="!servers.length" class="card">
                <div class="muted">Серверов пока нет. Откройте Личный кабинет со своего установленного сервера WORK («Система → Лицензия → Личный кабинет») — сервер добавится сюда автоматически по своему HWID.</div>
            </div>
            <div class="srv-grid" ~if="servers.length">
                <div class="srv-tile" ~for="servers" @tap="openServer($for.item)">
                    <div class="srv-tile-head">
                        <div class="srv-title">{{$for.item.serverName || $for.item.licenseId}}</div>
                        <span ~if="$for.item.revoked" class="pill" warn>отозвана</span>
                        <span ~if="!$for.item.revoked && $for.item.supportActive" class="pill">поддержка активна</span>
                        <span ~if="!$for.item.revoked && !$for.item.supportActive" class="pill" warn>{{$for.item.baseActivated ? 'активен' : 'ожидает активации'}}</span>
                    </div>
                    <div class="srv-meta">
                        <div>Лицензия: <b>{{$for.item.licenseId}}</b> · {{$for.item.unlimited ? 'Безлимит' : $for.item.totalSeats + ' мест'}}</div>
                        <div ~if="$for.item.hwid">HWID: <code>{{$for.item.hwid}}</code></div>
                    </div>
                    <div class="srv-foot">
                        <span class="muted">{{$for.item.hwidBound ? 'HWID привязан' : 'HWID не привязан'}}</span>
                        <span class="muted" ~if="$for.item.hubUrl">{{$for.item.hubUrl}}</span>
                    </div>
                </div>
            </div>
        </div>

        <div ~if="selected" vertical style="gap: 14px;">
            <div class="row">
                <button type="button" class="btn" @tap="back">← Мои серверы</button>
                <button type="button" class="btn" :disabled="loading" @tap="load">Обновить</button>
                <button type="button" class="btn" primary ~if="canAutoBindSelected" @tap="bindToOriginServer(selected)">Привязать этот сервер</button>
            </div>

            <div class="card">
                <div class="h"><oda-icon icon="carbon:bare-metal-server" :size="18"></oda-icon><span>{{selected.serverName || selected.licenseId}}</span></div>
                <div class="kv-list">
                    <div class="kv-row"><span class="kv-k">Название сервера</span><b class="kv-v">{{selected.serverName || '—'}}</b></div>
                    <div class="kv-row"><span class="kv-k">Привязка к железу (HWID)</span><span class="kv-v">{{selected.hwidBound ? 'Привязан' : 'Не привязан'}} <span class="muted" ~if="selected.hwid">· {{selected.hwid}}</span></span></div>
                    <div class="kv-row"><span class="kv-k">Домен сервера</span><span class="kv-v">{{selected.hubUrl || '—'}}</span></div>
                </div>
                <div class="row">
                    <button type="button" class="btn" :disabled="busy" @tap="renameServer(selected)">Переименовать</button>
                    <button type="button" class="btn" :disabled="busy" @tap="deleteServer(selected)">Удалить сервер</button>
                </div>
                <div ~if="selected.hubToken">
                    <div class="muted" style="margin-bottom:4px;">Токен привязки сервера (owk1)</div>
                    <div class="row">
                        <div class="token" style="flex:1 1 220px;">{{selected.hubToken}}</div>
                        <button type="button" class="btn" @tap="copyToken(selected)">Скопировать</button>
                    </div>
                </div>
            </div>

            <div class="card">
                <div class="h"><oda-icon icon="carbon:license" :size="18"></oda-icon><span>Лицензия</span></div>
                <div class="kv-list">
                    <div class="kv-row"><span class="kv-k">Номер лицензии</span><b class="kv-v">{{selected.licenseId || '—'}}</b></div>
                    <div class="kv-row"><span class="kv-k">Тариф</span><span class="kv-v">{{selected.sku || '—'}}</span></div>
                    <div class="kv-row"><span class="kv-k">Рабочие места</span><span class="kv-v"><span ~if="selected.unlimited" class="pill">Безлимит</span><span ~if="!selected.unlimited"><b>{{selected.totalSeats}}</b> (базовых: {{selected.baseSeats}}, доп.: {{selected.addonSeats}})</span></span></div>
                    <div class="kv-row"><span class="kv-k">Активация</span><span class="kv-v">{{selected.revoked ? 'Отозвана' : (selected.baseActivated ? 'Активна' : 'Ожидает активации')}}</span></div>
                    <div class="kv-row"><span class="kv-k">Дата выдачи</span><span class="kv-v">{{selected.issuedAtText || '—'}}</span></div>
                    <div class="kv-row"><span class="kv-k">Поддержка</span><span class="kv-v">{{selected.supportTier || '—'}} <span ~if="selected.supportActive" class="pill">активна</span></span></div>
                    <div class="kv-row"><span class="kv-k">Поддержка до</span><span class="kv-v">{{selected.supportUntilText || '—'}} <span class="muted" ~if="selected.supportRemaining">· обращений: {{selected.supportRemaining}}</span></span></div>
                    <div class="kv-row"><span class="kv-k">Владелец</span><span class="kv-v">{{selected.customerName || profile?.email || '—'}}</span></div>
                </div>
            </div>

            <div class="card">
                <div class="h"><oda-icon icon="carbon:headset" :size="18"></oda-icon><span>Нужна помощь?</span></div>
                <div ~if="!ticketOpen && !ticketSent" class="row">
                    <button type="button" class="btn" primary @tap="openTicket">Сообщить о проблеме с сервером</button>
                </div>
                <div ~if="ticketOpen" vertical style="gap: 8px;">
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
        pendingReturnUrl: '',
        _incomingHandled: false,
        ticketOpen: false,
        ticketText: '',
        ticketSent: '',
        noticeText: '',
        noticeError: false,
        get headerActions() {
            return [{ id: 'refresh', icon: 'icons:refresh', label: 'Обновить', disabled: Boolean(this.loading || this.busy), onClick: () => this.load() }];
        },
        get canAutoBindSelected() {
            return Boolean(this.selected?.hubToken && this._isSafeHttpUrl(this.pendingReturnUrl));
        },
        _isSafeHttpUrl(raw) {
            try {
                const u = new URL(String(raw || '').trim());
                if (u.protocol !== 'http:' && u.protocol !== 'https:')
                    return false;
                const full = `${u.pathname}${u.hash}`;
                return full.includes('/~/handlers/pages/form');
            }
            catch {
                return false;
            }
        },
        _readIncomingServerParams() {
            const out = { hwid: '', serverName: '', returnUrl: '' };
            try {
                const locs = [window.location, window.top?.location].filter(Boolean);
                for (const loc of locs) {
                    const sp = new URLSearchParams(loc.search || '');
                    const hwid = String(sp.get('hwid') || '').trim();
                    if (hwid) {
                        out.hwid = hwid;
                        out.serverName = String(sp.get('serverName') || '').trim();
                        out.returnUrl = String(sp.get('returnUrl') || '').trim();
                        break;
                    }
                }
                if (!out.hwid) {
                    const saved = JSON.parse(sessionStorage.getItem('work.pending_server_link') || 'null');
                    if (saved?.hwid) {
                        out.hwid = String(saved.hwid || '').trim();
                        out.serverName = String(saved.serverName || '').trim();
                        out.returnUrl = String(saved.returnUrl || '').trim();
                    }
                }
            }
            catch { /* ignore */ }
            return out;
        },
        async attached() {
            if (!this.loaded)
                await this.load();
        },
        api() {
            return this.$item || this.pluginSource;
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
        bindToOriginServer(s) {
            if (!s?.hubToken || !this._isSafeHttpUrl(this.pendingReturnUrl))
                return;
            try {
                const targetUrl = new URL(this.pendingReturnUrl);
                if (!window.confirm(`Передать токен привязки серверу ${targetUrl.host}?`))
                    return;
                const base = this.pendingReturnUrl;
                const sep = base.includes('#') ? '&' : '#';
                const target = `${base}${sep}bind_token=${encodeURIComponent(s.hubToken)}`;
                try { sessionStorage.removeItem('work.pending_server_link'); } catch { /* ignore */ }
                window.top.location.href = target;
            }
            catch (e) {
                this.setNotice('Не удалось вернуться на сервер: ' + String(e?.message || e), true);
            }
        },
        async load() {
            const api = this.api();
            if (!api?.fetch) return;
            this.loading = true;
            try {
                let ensuredLicenseId = '';
                let ensuredCreated = false;
                if (!this._incomingHandled) {
                    const inc = this._readIncomingServerParams();
                    if (inc.returnUrl && this._isSafeHttpUrl(inc.returnUrl))
                        this.pendingReturnUrl = inc.returnUrl;
                    if (inc.hwid) {
                        this._incomingHandled = true;
                        try {
                            const ens = await api.fetch('client_server_ensure_by_hwid', {}, JSON.stringify({
                                hwid: inc.hwid,
                                serverName: inc.serverName || '',
                            }));
                            ensuredLicenseId = String(ens?.server?.licenseId || '');
                            ensuredCreated = Boolean(ens?.created);
                            try { sessionStorage.removeItem('work.pending_server_link'); } catch { /* ignore */ }
                        }
                        catch (e) {
                            this.setNotice('Не удалось автоматически добавить сервер: ' + String(e?.message || e), true);
                        }
                    }
                }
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
                    revoked: s.revoked === true,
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
                if (ensuredLicenseId) {
                    const matched = this.servers.find(s => s.licenseId === ensuredLicenseId);
                    if (matched) {
                        this.selected = matched;
                        this.setNotice(ensuredCreated
                            ? `Сервер «${matched.serverName || matched.licenseId}» автоматически добавлен по HWID.`
                            : `Открыт ваш сервер «${matched.serverName || matched.licenseId}».`);
                    }
                }
                else if (this.selected) {
                    const id = this.selected.licenseId;
                    this.selected = this.servers.find(s => s.licenseId === id) || null;
                }
            }
            catch (e) { this.setNotice(String(e?.message || e), true); }
            finally { this.loading = false; }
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
