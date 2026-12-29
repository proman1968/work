/**
 * Раздел «Серверы» профиля пользователя `$user` (плагин licensing) — только чтение.
 * 1-й слой: адаптивная flex-сетка плашек серверов (в стиле маркетплейса, Mobile-First).
 * Серверы регистрируются автоматически по HWID при переходе из своего WORK; по одноразовой ссылке
 * привязки (`bind=<код>`) хаб сам привязывает сервер к вошедшему аккаунту и возвращает браузер на сервер.
 * 2-й слой: карточка сервера — лицензии, HWID, внешний доступ (туннели), токен owk1 (маска + показать/копировать).
 * Действия пользователя (переименование, удаление, обращения, оплата) выполняются со своей инсталляции.
 */
export default {
    label: 'Серверы',
    description: 'Серверы, лицензии и внешний доступ пользователя (только чтение)',
    icon: 'carbon:bare-metal-server',
    order: 20,
    async allowUse($context, params) {
        if (!$context?.id || $context?.DATA?.usersContainer)
            return false;
        const uid = $context?.constructor?.resolveUid?.(params) || params?.session?.uid || '';
        return Boolean(uid && $context.id === uid);
    },
    component: {
        imports: 'oda//icon, ~/lib//node, ~/lib//tree',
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
            .srv-list { @apply --vertical; gap: 8px; }
            .srv-row { @apply --vertical; border: 1px solid var(--border-color); border-radius: 12px; padding: 10px 12px; gap: 4px; cursor: pointer; background: var(--content-background); box-sizing: border-box; }
            .srv-row:hover { border-color: var(--accent-color); }
            .tree-wrap { border: 1px solid var(--border-color); border-radius: 10px; overflow: auto; max-height: 360px; }
            .url-link { color: var(--accent-color); text-decoration: underline; word-break: break-all; }
            .url-line { @apply --horizontal; align-items: center; gap: 8px; flex-wrap: wrap; font-size: 12.5px; }
        </style>

        <div ~if="noticeText" class="notice" :error="noticeError">{{noticeText}}</div>

        <div ~if="!selected" vertical style="gap: 14px;">
            <div class="muted">Серверы ({{servers.length}}). Раздел только для просмотра — привязка, отвязка, оплата и обращения выполняются со своей инсталляции WORK («Система → Лицензии»).</div>
            <div ~if="!servers.length" class="card">
                <div class="muted">Серверов пока нет. Нажмите «Получить лицензию» в своей инсталляции WORK («Система → Лицензия») — сервер привяжется автоматически.</div>
            </div>
            <div class="srv-list" ~if="servers.length">
                <div class="srv-row" ~for="servers" @tap="openServer($for.item)">
                    <item-node :$item="serverNode($for.item)"></item-node>
                    <div class="srv-meta">
                        <div class="url-line">
                            <a ~if="$for.item.publicUrl" class="url-link" :href="$for.item.publicUrl" target="_blank" rel="noopener" @tap.stop>{{$for.item.publicUrl}}</a>
                            <span ~if="!$for.item.publicUrl" class="muted">URL нет</span>
                        </div>
                        <div>Лицензия: <b>{{$for.item.licenseId}}</b> · {{$for.item.unlimited ? 'Безлимит' : $for.item.totalSeats + ' мест'}} · {{$for.item.revoked ? 'отозвана' : ($for.item.baseActivated ? 'лицензия активна' : 'не активирована')}}</div>
                        <div>{{$for.item.supportActive ? 'Поддержка до ' + $for.item.supportUntilText : 'Поддержка не активна'}}</div>
                    </div>
                </div>
            </div>
        </div>

        <div ~if="selected" vertical style="gap: 14px;">
            <div class="row">
                <button type="button" class="btn" @tap="back">← Серверы</button>
            </div>

            <div class="card">
                <div class="kv-list">
                    <div class="kv-row"><span class="kv-k">Название сервера</span><b class="kv-v">{{selected.serverName || '—'}}</b></div>
                    <div class="kv-row"><span class="kv-k">Привязка к железу (HWID)</span><span class="kv-v">{{selected.hwidBound ? 'Привязан' : 'Не привязан'}} <span class="muted" ~if="selected.hwid">· {{selected.hwid}}</span></span></div>
                    <div class="kv-row"><span class="kv-k">Домен сервера</span><span class="kv-v">{{selected.hubUrl || '—'}}</span></div>
                </div>
                <div ~if="selected.hubToken">
                    <div class="muted" style="margin-bottom:4px;">Токен привязки сервера (owk1)</div>
                    <div class="row">
                        <div class="token" style="flex:1 1 220px;">{{tokenRevealed ? selected.hubToken : maskToken(selected.hubToken)}}</div>
                        <button type="button" class="btn" @tap="toggleTokenReveal()">{{tokenRevealed ? 'Скрыть' : 'Показать'}}</button>
                        <button type="button" class="btn" @tap="copyToken(selected)">Скопировать</button>
                    </div>
                </div>
            </div>

            <div class="card">
                <div class="kv-list">
                    <div class="kv-row">
                        <span class="kv-k">Публичный адрес</span>
                        <span class="kv-v" ~if="selected.publicUrl">
                            <a class="url-link" :href="selected.publicUrl" target="_blank" rel="noopener">{{selected.publicUrl}}</a>
                            <span class="pill" ~class="{ warn: selected.tunnelStatus !== 'active' }">{{tunnelStatusText(selected)}}</span>
                        </span>
                        <span class="kv-v muted" ~if="!selected.publicUrl">URL нет — нажмите «Получить URL» на тайтле формы</span>
                    </div>
                </div>
                <div class="row" ~if="selected.publicUrl">
                    <button type="button" class="btn" @tap="copyUrl(selected)">Копировать</button>
                </div>
                <div class="muted" ~if="selected.publicUrl && selected.tunnelStatus !== 'active'">Проброс включится автоматически при активной подписке — URL входит в любую подписку.</div>
            </div>

            <div class="muted">Лицензия <b>{{selected.licenseId}}</b> · тариф {{selected.sku || '—'}} · выдана {{selected.issuedAtText || '—'}} · владелец {{selected.customerName || profile?.email || '—'}}</div>

            <div class="card" ~if="selectedFilesRoot">
                <div class="muted">Файлы лицензий сервера ({{selectedFilesRoot.items.length}})</div>
                <div class="tree-wrap">
                    <item-tree :$item="selectedFilesRoot" :columns="licenseColumns" show-header :hide-tops="1" :hide-roots="1" :restore-state="false" :auto-run="false" :prefetch-deep="0" :expand-depth="2"></item-tree>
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
        tokenRevealed: false,
        ticketOpen: false,
        noticeText: '',
        noticeError: false,
        /** Иконка сервера по ОС устройства (стандартный набор иконок). */
        osIcon(os) {
            const o = String(os || '').toLowerCase();
            if (o.includes('win'))
                return 'unicon:windows';
            if (o.includes('darwin') || o.includes('mac'))
                return 'logos:macos';
            if (o.includes('linux'))
                return 'carbon:linux';
            return 'carbon:bare-metal-server';
        },
        tunnelStatusText(s) {
            const st = String(s?.tunnelStatus || '');
            if (st === 'active')
                return 'проброс активен';
            if (st === 'suspended')
                return 'ожидает подписки';
            if (st === 'quarantine')
                return 'карантин';
            return st || 'URL зарезервирован';
        },
        fileStatusText(status) {
            const map = {
                active: 'активна',
                pending: 'ожидает активации',
                revoked: 'отозвана',
                expired: 'истекла',
                trial: 'пробная (trial)',
                trial_expired: 'trial истёк',
                grace: 'grace (льготный период)',
                invalid_signature: 'неверная подпись',
            };
            return map[String(status || '')] || String(status || '—');
        },
        /** Виртуальный узел item-node для строки сервера (стандартный компонент отображения элементов). */
        serverNode(s) {
            const id = String(s?.licenseId || '');
            const p = `/${id}`;
            const icon = this.osIcon(s?.os);
            return {
                id,
                label: String(s?.serverName || s?.hostname || id),
                icon,
                type: '$folder',
                path: p,
                short: p,
                DATA: { icon },
                items: [],
            };
        },
        /** Колонки дерева-таблицы файлов лицензий (первая колонка — item-node файла). */
        get licenseColumns() {
            return [{ id: 'Места' }, { id: 'Срок' }, { id: 'Поддержка' }, { id: 'Статус' }];
        },
        /** Плоское дерево файлов лицензий выбранного сервера для стандартного item-tree (таблица с колонками). */
        get selectedFilesRoot() {
            const s = this.selected;
            if (!s)
                return null;
            const basePath = `/${s.licenseId}`;
            const fmt = (ts) => ts ? new Date(Number(ts)).toLocaleDateString('ru-RU') : '';
            const files = (Array.isArray(s.files) ? s.files : []).map(f => {
                const name = String(f.fileName || '');
                const p = `${basePath}/${name}`;
                const kind = String(f.kind || '');
                const isBase = kind === 'base';
                const isModule = kind === 'module';
                const icon = isModule ? 'carbon:plug' : (isBase ? 'carbon:certificate' : 'carbon:document');
                const seatsText = isModule
                    ? String(f.unitsText || '—')
                    : (f.unlimited ? 'Безлимит' : (f.seats ? String(f.seats) : '—'));
                const termText = f.perpetual
                    ? 'бессрочно'
                    : (f.expiresAt ? `до ${fmt(f.expiresAt)}` : (f.trialUntil ? `trial до ${fmt(f.trialUntil)}` : '—'));
                const supportText = isModule
                    ? '—'
                    : (f.supportTier ? `${f.supportTier}${f.supportUntil ? ' · до ' + fmt(f.supportUntil) : ''}` : '—');
                return {
                    id: name,
                    label: name,
                    icon,
                    type: '$file',
                    path: p,
                    short: p,
                    DATA: { icon },
                    items: [],
                    'Места': seatsText,
                    'Срок': termText,
                    'Поддержка': supportText,
                    'Статус': this.fileStatusText(f.status),
                };
            });
            return {
                id: s.licenseId,
                label: String(s.serverName || s.licenseId),
                icon: this.osIcon(s.os),
                type: '$folder',
                path: basePath,
                short: basePath,
                DATA: { icon: this.osIcon(s.os) },
                items: files,
            };
        },
        get headerActions() {
            // Действия — только на тайтле формы (канон §7). «Получить URL» доступно владельцу сервера;
            // административные действия — только BOSS хаба.
            const acts = [];
            if (this.selected && !this.selected.publicUrl)
                acts.push({ id: 'reserve_url', icon: 'carbon:link', label: 'Получить URL', disabled: Boolean(this.busy), onClick: () => this.reserveUrl(this.selected) });
            if (this.isAdmin) {
                acts.push({ id: 'issue', icon: 'carbon:add-alt', label: 'Выпустить лицензию', onClick: () => this.openIssueAdmin() });
                if (this.selected && !this.selected.revoked && !this.selected.baseActivated)
                    acts.push({ id: 'activate', icon: 'carbon:checkmark', label: 'Активировать базу', disabled: Boolean(this.busy), onClick: () => this.activateBase(this.selected) });
                if (this.selected && !this.selected.revoked)
                    acts.push({ id: 'revoke', icon: 'carbon:close', label: 'Отозвать лицензию', disabled: Boolean(this.busy), onClick: () => this.revokeLicense(this.selected) });
            }
            return acts;
        },
        async reserveUrl(s) {
            if (!s?.licenseId || this.busy)
                return;
            this.busy = true;
            try {
                const api = this.api();
                await api.fetch('client_server_reserve_url', {}, JSON.stringify({ licenseId: s.licenseId }));
                await this.load();
                const cur = this.servers.find(x => x.licenseId === s.licenseId);
                this.setNotice(cur?.publicUrl ? `Публичный URL сервера: ${cur.publicUrl}` : 'URL сервера зарезервирован.');
            }
            catch (e) { this.setNotice(String(e?.message || e), true); }
            finally { this.busy = false; }
        },
        async copyUrl(s) {
            const url = String(s?.publicUrl || '');
            if (!url) {
                this.setNotice('У сервера ещё нет публичного URL.', true);
                return;
            }
            try {
                await navigator.clipboard.writeText(url);
                this.setNotice('Публичный URL скопирован.');
            }
            catch (e) { this.setNotice('Не удалось скопировать URL: ' + String(e?.message || e), true); }
        },
        async openIssueAdmin() {
            try {
                const root = await globalThis.WORK?.get_item?.('/').catch(() => null);
                if (!root) return;
                const nav = { view: 'admin/licenses' };
                if (typeof window.top?.execute === 'function')
                    await window.top.execute(root, nav);
            } catch { /* ignore */ }
        },
        async activateBase(s) {
            if (!s?.licenseId || this.busy) return;
            this.busy = true;
            try {
                const api = this.api();
                await api.fetch('support_manage_server', {}, JSON.stringify({ licenseId: s.licenseId, baseActivated: true }));
                await this.load();
                this.setNotice('Базовая лицензия активирована.');
            } catch (e) { this.setNotice(String(e?.message || e), true); }
            finally { this.busy = false; }
        },
        async revokeLicense(s) {
            if (!s?.licenseId || this.busy) return;
            if (!window.confirm(`Отозвать лицензию ${s.licenseId}?`)) return;
            this.busy = true;
            try {
                const api = this.api();
                await api.fetch('support_revoke_license', {}, JSON.stringify({ licenseId: s.licenseId }));
                await this.load();
                this.setNotice('Лицензия отозвана.');
            } catch (e) { this.setNotice(String(e?.message || e), true); }
            finally { this.busy = false; }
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
            const out = { hwid: '', serverName: '', returnUrl: '', bind: '' };
            try {
                const locs = [window.location, window.top?.location].filter(Boolean);
                for (const loc of locs) {
                    const sp = new URLSearchParams(loc.search || '');
                    const hwid = String(sp.get('hwid') || '').trim();
                    const bind = String(sp.get('bind') || '').trim();
                    if (hwid || bind) {
                        out.hwid = hwid;
                        out.serverName = String(sp.get('serverName') || '').trim();
                        out.returnUrl = String(sp.get('returnUrl') || '').trim();
                        out.bind = bind;
                        break;
                    }
                }
                if (!out.hwid && !out.bind) {
                    const saved = JSON.parse(sessionStorage.getItem('work.pending_server_link') || 'null');
                    if (saved?.hwid || saved?.bind) {
                        out.hwid = String(saved.hwid || '').trim();
                        out.serverName = String(saved.serverName || '').trim();
                        out.returnUrl = String(saved.returnUrl || '').trim();
                        out.bind = String(saved.bind || '').trim();
                    }
                }
            }
            catch { /* ignore */ }
            return out;
        },
        isAdmin: false,
        async attached() {
            try { this.isAdmin = Boolean(globalThis.WORK?.DEV_MODE || await Promise.resolve(globalThis.WORK?.isBoss).catch(() => false)); } catch { this.isAdmin = false; }
            this._onLicenseChanged = () => { this.load(); };
            window.addEventListener('work:license-changed', this._onLicenseChanged);
            try { this.$item?.listen?.('changed', this._onLicenseChanged); } catch { /* ignore */ }
            await this.load();
        },
        detached() {
            if (this._onLicenseChanged) {
                window.removeEventListener('work:license-changed', this._onLicenseChanged);
                try { this.$item?.unlisten?.('changed', this._onLicenseChanged); } catch { /* ignore */ }
            }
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
            this.tokenRevealed = false;
            this.noticeText = '';
            this.noticeError = false;
        },
        back() {
            this.selected = null;
            this.tokenRevealed = false;
            this.noticeText = '';
            this.noticeError = false;
        },
        maskToken(t) {
            const s = String(t || '');
            if (!s) return '';
            if (s.length <= 12) return '••••';
            return `${s.slice(0, 8)}…${s.slice(-4)}`;
        },
        toggleTokenReveal() {
            this.tokenRevealed = !this.tokenRevealed;
        },
        _redirectBackToServer(code) {
            if (!code || !this._isSafeHttpUrl(this.pendingReturnUrl))
                return false;
            try {
                const base = this.pendingReturnUrl;
                const sep = base.includes('#') ? '&' : '#';
                const target = `${base}${sep}bind=${encodeURIComponent(code)}&bind_state=bound`;
                try { sessionStorage.removeItem('work.pending_server_link'); } catch { /* ignore */ }
                window.top.location.href = target;
                return true;
            }
            catch (e) {
                this.setNotice('Не удалось вернуться на сервер: ' + String(e?.message || e), true);
                return false;
            }
        },
        async load() {
            const api = this.api();
            if (!api?.fetch) return;
            this.loading = true;
            try {
                let ensuredLicenseId = '';
                let ensuredCreated = false;
                let autoBound = false;
                if (!this._incomingHandled) {
                    const inc = this._readIncomingServerParams();
                    if (inc.returnUrl && this._isSafeHttpUrl(inc.returnUrl))
                        this.pendingReturnUrl = inc.returnUrl;
                    if (inc.bind) {
                        // Автопривязка после входа: хаб связывает сервер из одноразового кода с вошедшим аккаунтом,
                        // затем сразу возвращаем браузер на сервер с кодом (bind_state=bound) — без кнопок в ЛК.
                        this._incomingHandled = true;
                        try {
                            const bound = await api.fetch('client_binding_link_claim', {}, JSON.stringify({ code: inc.bind }));
                            ensuredLicenseId = String(bound?.licenseId || '');
                            ensuredCreated = Boolean(bound?.created);
                            autoBound = true;
                            try { sessionStorage.removeItem('work.pending_server_link'); } catch { /* ignore */ }
                            if (this._redirectBackToServer(inc.bind))
                                return;
                        }
                        catch (e) {
                            this.setNotice('Не удалось автоматически привязать сервер: ' + String(e?.message || e), true);
                        }
                    }
                    else if (inc.hwid) {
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
                    hostname: String(s.hostname || ''),
                    os: String(s.os || ''),
                    publicUrl: String(s.publicUrl || ''),
                    tunnelSlug: String(s.tunnelSlug || ''),
                    tunnelStatus: String(s.tunnelStatus || ''),
                    files: Array.isArray(s.files) ? s.files : [],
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
                    serverId: String(s.serverId || ''),
                    hubToken: String(s.hubToken || ''),
                    hubUrl: String(s.hubUrl || ''),
                }));
                this.loaded = true;
                if (ensuredLicenseId) {
                    const matched = this.servers.find(s => s.licenseId === ensuredLicenseId);
                    if (matched) {
                        this.selected = matched;
                        this.setNotice(autoBound
                            ? (ensuredCreated
                                ? `Сервер «${matched.serverName || matched.licenseId}» привязан к аккаунту автоматически.`
                                : `Сервер «${matched.serverName || matched.licenseId}» привязан к аккаунту.`)
                            : (ensuredCreated
                                ? `Сервер «${matched.serverName || matched.licenseId}» автоматически добавлен по HWID.`
                                : `Открыт ваш сервер «${matched.serverName || matched.licenseId}».`));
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
    },
};
