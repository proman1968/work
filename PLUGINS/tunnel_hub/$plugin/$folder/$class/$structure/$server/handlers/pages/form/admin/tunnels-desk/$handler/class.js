/**
 * Рабочее место оператора «Шлюз туннелей (K8s)» на сервере поддержки WORK.
 * Управление настройками кластера Kubernetes (Piko + coturn), JWKS, реестром поддоменов,
 * карантином slug и манифестом бинарников агента.
 */
export default {
    label: 'Шлюз туннелей',
    description: 'Управление внешними туннелями Kubernetes (Piko + coturn): поддомены, карантин, JWKS, TURN и бинарники агента',
    icon: 'carbon:cloud-satellite-link',
    order: 18,
    roles: ['BOSS'],
    component: {
        imports: 'oda//icon',
        template: /* html */`
        <style>
            :host { @apply --vertical; @apply --flex; overflow: auto; background: var(--content-background); color: var(--content-color); padding: 16px 20px 28px; gap: 14px; box-sizing: border-box; }
            .kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(130px, 1fr)); gap: 10px; }
            .kpi { border: 1px solid var(--border-color, #e2e8f0); border-radius: 12px; background: var(--header-background, #fff); padding: 12px 14px; }
            .kpi-v { font-size: 20px; font-weight: 700; }
            .kpi-l { font-size: 11.5px; opacity: 0.7; margin-top: 2px; }
            .card { border: 1px solid var(--border-color, #e2e8f0); border-radius: 12px; background: var(--header-background, #fff); padding: 14px 16px; display: flex; flex-direction: column; gap: 10px; }
            .h { font-size: 14.5px; font-weight: 700; display: flex; align-items: center; gap: 8px; }
            .btn { display: inline-flex; align-items: center; gap: 6px; padding: 7px 12px; border-radius: 8px; border: 1px solid var(--border-color, #cbd5e1); background: var(--content-background, #fff); color: inherit; font-size: 12.5px; font-weight: 600; cursor: pointer; }
            .btn[primary] { background: #0f766e; border-color: #0f766e; color: #fff; }
            .btn:disabled { opacity: 0.55; cursor: default; }
            .inp { padding: 6px 9px; border-radius: 7px; border: 1px solid var(--border-color, #cbd5e1); background: var(--content-background, #fff); color: inherit; font-size: 12.5px; }
            .grid2 { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 8px; }
            table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
            th, td { text-align: left; padding: 7px 8px; border-bottom: 1px solid var(--border-color, #f1f5f9); }
            th { font-size: 11.5px; opacity: 0.7; font-weight: 600; }
            .notice { padding: 10px 13px; border-radius: 9px; font-size: 12.5px; background: rgba(16, 185, 129, 0.12); color: #047857; }
            .notice[error] { background: rgba(239, 68, 68, 0.12); color: #b91c1c; }
            .muted { opacity: 0.65; font-size: 12.5px; }
            .pill { display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 11px; background: rgba(15, 118, 110, 0.12); color: #0f766e; }
        </style>

        <div ~if="noticeText" class="notice" :error="noticeError">{{noticeText}}</div>

        <div class="kpis" ~if="stats">
            <div class="kpi"><div class="kpi-v">{{stats.total}}</div><div class="kpi-l">Всего поддоменов</div></div>
            <div class="kpi"><div class="kpi-v">{{stats.active}}</div><div class="kpi-l">Активных</div></div>
            <div class="kpi"><div class="kpi-v">{{stats.onlineRecent}}</div><div class="kpi-l">Сессий за 2 ч</div></div>
            <div class="kpi"><div class="kpi-v">{{stats.quarantine}}</div><div class="kpi-l">В карантине (30 дн)</div></div>
            <div class="kpi"><div class="kpi-v">{{stats.suspended}}</div><div class="kpi-l">Заблокировано</div></div>
            <div class="kpi"><div class="kpi-v">{{stats.overrides}}</div><div class="kpi-l">Служебный допуск</div></div>
        </div>

        <div class="card">
            <div class="h"><oda-icon icon="carbon:kubernetes" :size="18"></oda-icon><span>Подключение кластера Kubernetes (Piko + coturn)</span></div>
            <div class="grid2">
                <input class="inp" type="text" ::value="cfgBaseDomain" placeholder="Базовый домен (напр. tunnel.example.org)" />
                <input class="inp" type="text" ::value="cfgConnectUrl" placeholder="Piko upstream URL (https://connect.tunnel...)" />
                <input class="inp" type="text" ::value="cfgAdminUrl" placeholder="Piko Admin URL (внутр./защищённый)" />
                <input class="inp" type="password" ::value="cfgAdminToken" placeholder="Piko Admin Bearer Token (оставьте пустым без смены)" />
                <input class="inp" type="text" ::value="cfgTurnHost" placeholder="Хост coturn (turn.tunnel...)" />
                <input class="inp" type="password" ::value="cfgTurnSecret" placeholder="Общий HMAC-секрет coturn (оставьте пустым без смены)" />
            </div>
            <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;">
                <button type="button" class="btn" primary :disabled="busy" @tap="saveConfig">Сохранить настройки K8s</button>
                <span class="muted" ~if="jwksKid">JWKS kid: <b>{{jwksKid}}</b> · endpoint: <code>/api/tunnel/jwks</code></span>
            </div>
        </div>

        <div class="card">
            <div class="h"><oda-icon icon="carbon:add-alt" :size="18"></oda-icon><span>Выдать служебный поддомен (override без подписки)</span></div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
                <input class="inp" type="text" ::value="grantSlug" placeholder="slug (напр. demo-office)" style="width:170px;" />
                <input class="inp" type="text" ::value="grantServerId" placeholder="serverId узла WORK" style="width:180px;" />
                <input class="inp" type="text" ::value="grantAccountId" placeholder="accountId владельца (USR-...)" style="width:180px;" />
                <input class="inp" type="text" ::value="grantLabel" placeholder="Комментарий / название" style="flex:1;min-width:160px;" />
                <button type="button" class="btn" primary :disabled="busy" @tap="grantTunnel">Выдать доступ</button>
            </div>
        </div>

        <div class="card">
            <div class="h"><oda-icon icon="carbon:executable-program" :size="18"></oda-icon><span>Бинарники агента piko (раздача клиентам)</span></div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
                <select class="inp" ::value="binPlatform">
                    <option value="linux-x64">linux-x64</option>
                    <option value="linux-arm64">linux-arm64</option>
                    <option value="darwin-arm64">darwin-arm64</option>
                    <option value="darwin-x64">darwin-x64</option>
                    <option value="win32-x64">win32-x64</option>
                </select>
                <input class="inp" type="text" ::value="binVersion" placeholder="Версия (напр. v0.10.1)" style="width:140px;" />
                <input class="inp" type="file" @change="pickBinaryFile($event)" style="flex:1;min-width:220px;" />
                <button type="button" class="btn" primary :disabled="busy || !binFileB64" @tap="uploadBinary">Загрузить на сервер</button>
            </div>
            <div class="muted">Файл проверяется по SHA-256 и сохраняется в закрытой #system/ плагина; клиенты скачивают его через /api/tunnel/binary. Официальные релизы Piko не содержат Windows-сборку — её нужно собрать из исходников (scripts/fetch-piko-binaries.mjs).</div>
            <table ~if="(binaries || []).length">
                <thead><tr><th>Платформа</th><th>Версия</th><th>SHA-256</th><th>Файл на сервере</th></tr></thead>
                <tbody>
                    <tr ~for="binaries">
                        <td><b>{{$for.item.platform}}</b></td>
                        <td>{{$for.item.version || '—'}}</td>
                        <td style="font-family:monospace;font-size:11px;">{{$for.item.sha256Short}}</td>
                        <td>{{$for.item.hasLocalFile ? 'да' : 'внешний URL'}}</td>
                    </tr>
                </tbody>
            </table>
        </div>

        <div class="card">
            <div class="h"><oda-icon icon="carbon:cloud-satellite-link" :size="18"></oda-icon><span>Зарегистрированные туннели ({{(tunnels || []).length}})</span></div>
            <table ~if="(tunnels || []).length">
                <thead><tr><th>Поддомен</th><th>Владелец / Сервер</th><th>Статус</th><th>Последняя сессия</th><th>Действия</th></tr></thead>
                <tbody>
                    <tr ~for="tunnels">
                        <td>
                            <b>{{$for.item.slug}}</b>
                            <div ~if="$for.item.publicUrl" style="font-size:11px;opacity:.7;">{{$for.item.publicUrl}}</div>
                        </td>
                        <td>
                            <div>{{$for.item.ownerAccountId}}</div>
                            <div style="font-size:11px;font-family:monospace;opacity:.65;">{{$for.item.serverId}}</div>
                        </td>
                        <td>
                            <span class="pill">{{$for.item.status}}</span>
                            <span ~if="$for.item.operatorOverride" class="pill">override</span>
                        </td>
                        <td>{{$for.item.lastSeenText || '—'}}</td>
                        <td style="display:flex;gap:6px;flex-wrap:wrap;">
                            <button type="button" ~if="$for.item.status !== 'suspended'" class="btn" :disabled="busy" @tap="changeStatus($for.item, 'suspended')">Блок</button>
                            <button type="button" ~if="$for.item.status !== 'active'" class="btn" primary :disabled="busy" @tap="changeStatus($for.item, 'active')">Вкл</button>
                            <button type="button" class="btn" :disabled="busy" @tap="removeTunnel($for.item)">Удалить</button>
                        </td>
                    </tr>
                </tbody>
            </table>
            <div ~if="!(tunnels || []).length" class="muted">Зарегистрированных туннелей пока нет.</div>
        </div>
        `,
        $item: { $def: null, set() {} },
        pluginSource: { $def: null, set() {} },
        busy: false,
        loaded: false,
        stats: null,
        tunnels: [],
        jwksKid: '',
        cfgBaseDomain: '',
        cfgConnectUrl: '',
        cfgAdminUrl: '',
        cfgAdminToken: '',
        cfgTurnHost: '',
        cfgTurnSecret: '',
        grantSlug: '',
        grantServerId: '',
        grantAccountId: '',
        grantLabel: '',
        binPlatform: 'linux-x64',
        binVersion: '',
        binFileB64: '',
        binaries: [],
        noticeText: '',
        noticeError: false,
        get headerActions() {
            return [
                { id: 'routes', icon: 'carbon:api', label: 'Активировать маршруты', disabled: Boolean(this.busy), onClick: () => this.activateRoutes() },
                { id: 'refresh', icon: 'icons:refresh', label: 'Обновить', disabled: Boolean(this.busy), onClick: () => this.loadAll() },
            ];
        },
        api() {
            return this.pluginSource || this.$item;
        },
        setNotice(text, err = false) {
            this.noticeText = text;
            this.noticeError = Boolean(err);
        },
        async attached() {
            if (!this.loaded)
                await this.loadAll();
        },
        async loadAll() {
            const api = this.api();
            if (!api?.fetch) return;
            this.busy = true;
            try {
                const res = await api.fetch('tunnel_hub_overview');
                this.stats = res?.stats || null;
                const cfg = res?.config || {};
                this.cfgBaseDomain = cfg.tunnelBaseDomain || '';
                this.cfgConnectUrl = cfg.pikoConnectUrl || '';
                this.cfgAdminUrl = cfg.pikoAdminUrl || '';
                this.cfgTurnHost = cfg.turnHost || '';
                this.jwksKid = cfg.jwksKid || '';
                const fmt = ts => ts ? new Date(Number(ts)).toLocaleString('ru-RU') : '';
                this.tunnels = (res?.tunnels || []).map(t => ({ ...t, lastSeenText: fmt(t.lastSeenAt) }));
                this.binaries = Object.entries(cfg.binaries || {}).map(([platform, b]) => ({
                    platform,
                    version: b?.version || '',
                    sha256Short: String(b?.sha256 || '').slice(0, 16) + '…',
                    hasLocalFile: Boolean(b?.hasLocalFile),
                }));
                this.loaded = true;
            }
            catch (e) { this.setNotice(String(e?.message || e), true); }
            finally { this.busy = false; }
        },
        async activateRoutes() {
            const api = this.api();
            if (!api?.fetch) return;
            this.busy = true;
            try {
                const res = await api.fetch('tunnel_hub_activate_routes');
                this.setNotice(`Маршрут ${res?.route?.pathPrefix || 'шлюза'} активирован на основном домене.`);
            }
            catch (e) { this.setNotice(String(e?.message || e), true); }
            finally { this.busy = false; }
        },
        async saveConfig() {
            const api = this.api();
            if (!api?.fetch) return;
            this.busy = true;
            try {
                const payload = {
                    tunnelBaseDomain: this.cfgBaseDomain,
                    pikoConnectUrl: this.cfgConnectUrl,
                    pikoAdminUrl: this.cfgAdminUrl,
                    turnHost: this.cfgTurnHost,
                };
                if (this.cfgAdminToken) payload.pikoAdminToken = this.cfgAdminToken;
                if (this.cfgTurnSecret) payload.turnSharedSecret = this.cfgTurnSecret;
                await api.fetch('tunnel_hub_configure', {}, JSON.stringify(payload));
                this.cfgAdminToken = '';
                this.cfgTurnSecret = '';
                this.setNotice('Настройки кластера Kubernetes сохранены.');
                await this.loadAll();
            }
            catch (e) { this.setNotice(String(e?.message || e), true); }
            finally { this.busy = false; }
        },
        async grantTunnel() {
            const api = this.api();
            if (!api?.fetch) return;
            this.busy = true;
            try {
                await api.fetch('tunnel_hub_grant', {}, JSON.stringify({
                    slug: this.grantSlug,
                    serverId: this.grantServerId,
                    ownerAccountId: this.grantAccountId,
                    label: this.grantLabel,
                }));
                this.grantSlug = '';
                this.grantLabel = '';
                this.setNotice('Служебный поддомен выдан.');
                await this.loadAll();
            }
            catch (e) { this.setNotice(String(e?.message || e), true); }
            finally { this.busy = false; }
        },
        async changeStatus(t, status) {
            const api = this.api();
            if (!api?.fetch) return;
            this.busy = true;
            try {
                await api.fetch('tunnel_hub_set_status', {}, JSON.stringify({ slug: t.slug, status }));
                this.setNotice(`Статус поддомена «${t.slug}» изменён на ${status}.`);
                await this.loadAll();
            }
            catch (e) { this.setNotice(String(e?.message || e), true); }
            finally { this.busy = false; }
        },
        async removeTunnel(t) {
            const api = this.api();
            if (!api?.fetch) return;
            this.busy = true;
            try {
                await api.fetch('tunnel_hub_delete', {}, JSON.stringify({ slug: t.slug }));
                this.setNotice(`Поддомен «${t.slug}» освобождён.`);
                await this.loadAll();
            }
            catch (e) { this.setNotice(String(e?.message || e), true); }
            finally { this.busy = false; }
        },
        async pickBinaryFile(ev) {
            const file = ev?.target?.files?.[0];
            if (!file) { this.binFileB64 = ''; return; }
            if (file.size > 72 * 1024 * 1024) {
                this.setNotice('Файл больше 72 МБ — выберите бинарник агента piko.', true);
                this.binFileB64 = '';
                return;
            }
            const buf = await file.arrayBuffer();
            let bin = '';
            const bytes = new Uint8Array(buf);
            for (let i = 0; i < bytes.length; i += 0x8000)
                bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
            this.binFileB64 = btoa(bin);
            if (!this.binVersion) {
                const m = /v?\d+\.\d+\.\d+/.exec(file.name || '');
                if (m) this.binVersion = m[0].startsWith('v') ? m[0] : 'v' + m[0];
            }
        },
        async uploadBinary() {
            const api = this.api();
            if (!api?.fetch || !this.binFileB64) return;
            this.busy = true;
            try {
                const res = await api.fetch('tunnel_hub_binary_upload', {}, JSON.stringify({
                    platform: this.binPlatform,
                    version: this.binVersion,
                    dataB64: this.binFileB64,
                }));
                this.binFileB64 = '';
                this.setNotice(`Бинарник ${res?.platform} (${res?.version || 'без версии'}) загружен, SHA-256: ${String(res?.sha256 || '').slice(0, 16)}…`);
                await this.loadAll();
            }
            catch (e) { this.setNotice(String(e?.message || e), true); }
            finally { this.busy = false; }
        },
    },
};
