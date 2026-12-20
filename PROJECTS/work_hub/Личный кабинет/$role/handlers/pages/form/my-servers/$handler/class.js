/**
 * Клиентская форма «Мои серверы» роли «Личный кабинет» WORK HUB.
 * Плагин licensing → client_my_servers / client_server_create / client_server_rename / client_server_delete.
 */
export default {
    label: 'Мои серверы',
    description: 'Серверы и устройства клиента для привязки лицензий WORK HUB',
    icon: 'carbon:bare-metal-server',
    order: 20,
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
            .inp { padding: 6px 9px; border-radius: 7px; border: 1px solid var(--border-color, #cbd5e1); background: var(--content-background, #fff); color: inherit; font-size: 12.5px; }
            table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
            th, td { text-align: left; padding: 7px 8px; border-bottom: 1px solid var(--border-color, #f1f5f9); }
            th { font-size: 11.5px; opacity: 0.7; font-weight: 600; }
            .muted { opacity: 0.65; font-size: 12.5px; }
            .notice { padding: 10px 13px; border-radius: 9px; font-size: 12.5px; background: rgba(16, 185, 129, 0.12); color: #047857; }
            .notice[error] { background: rgba(239, 68, 68, 0.12); color: #b91c1c; }
        </style>

        <div class="bar">
            <div class="h"><oda-icon icon="carbon:bare-metal-server" :size="18"></oda-icon><span>Мои серверы</span></div>
            <button type="button" class="btn" :disabled="loading" @tap="load"><oda-icon icon="icons:refresh" :size="16"></oda-icon><span>Обновить</span></button>
        </div>

        <div ~if="noticeText" class="notice" :error="noticeError">{{noticeText}}</div>

        <div class="card">
            <div class="h"><oda-icon icon="carbon:add" :size="18"></oda-icon><span>Добавить сервер</span></div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
                <input class="inp" type="text" ::value="serverName" placeholder="Название сервера (например, Офис Москва)" style="flex:1;min-width:200px;" />
                <button type="button" class="btn" primary :disabled="busy" @tap="createServer">Добавить сервер</button>
            </div>
            <div class="muted">Новый сервер получит токен привязки владельца (owk1) и будет доступен для активации лицензии.</div>
        </div>

        <div class="card">
            <div class="h"><oda-icon icon="carbon:server" :size="18"></oda-icon><span>Серверы ({{servers.length}})</span></div>
            <table ~if="servers.length">
                <thead><tr><th>Название</th><th>Лицензия</th><th>HWID</th><th>Мест</th><th></th></tr></thead>
                <tbody>
                    <tr ~for="servers">
                        <td><b>{{$for.item.serverName}}</b></td>
                        <td>{{$for.item.licenseId}}</td>
                        <td>{{$for.item.hwid || '—'}} <span ~if="$for.item.hwidBound">🔒</span></td>
                        <td>{{$for.item.totalSeats}}</td>
                        <td style="display:flex;gap:6px;flex-wrap:wrap;">
                            <button type="button" class="btn" :disabled="busy" @tap="renameServer($for.item)">Переименовать</button>
                            <button type="button" class="btn" :disabled="busy" @tap="deleteServer($for.item)">Удалить</button>
                        </td>
                    </tr>
                </tbody>
            </table>
            <div ~if="!servers.length" class="muted">Серверов пока нет — добавьте первый.</div>
        </div>
        `,
        $item: {
            $def: null,
            set(n) { if (n) this.load(n); },
        },
        loading: false,
        busy: false,
        servers: [],
        serverName: '',
        noticeText: '',
        noticeError: false,
        async attached() {
            if (this.$item && !this.servers.length)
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
                const res = await target.fetch('client_my_servers');
                this.servers = Array.isArray(res?.servers) ? res.servers : [];
            }
            catch (e) { this.notify(String(e?.message || e), true); }
            finally { this.loading = false; }
        },
        async createServer() {
            const name = String(this.serverName || '').trim();
            if (!name || !this.$item?.fetch || this.busy) return;
            this.busy = true;
            try {
                await this.$item.fetch('client_server_create', {}, JSON.stringify({ serverName: name }));
                this.serverName = '';
                this.notify(`Сервер «${name}» добавлен.`);
                await this.load();
            }
            catch (e) { this.notify(String(e?.message || e), true); }
            finally { this.busy = false; }
        },
        async renameServer(s) {
            if (!s?.licenseId || !this.$item?.fetch || this.busy) return;
            const next = window.prompt('Новое название сервера', s.serverName || '');
            if (!next || !String(next).trim()) return;
            this.busy = true;
            try {
                await this.$item.fetch('client_server_rename', {}, JSON.stringify({ licenseId: s.licenseId, serverName: String(next).trim() }));
                this.notify('Название сервера обновлено.');
                await this.load();
            }
            catch (e) { this.notify(String(e?.message || e), true); }
            finally { this.busy = false; }
        },
        async deleteServer(s) {
            if (!s?.licenseId || !this.$item?.fetch || this.busy) return;
            if (!window.confirm(`Удалить сервер «${s.serverName}» и его лицензию?`)) return;
            this.busy = true;
            try {
                await this.$item.fetch('client_server_delete', {}, JSON.stringify({ licenseId: s.licenseId }));
                this.notify('Сервер удалён.');
                await this.load();
            }
            catch (e) { this.notify(String(e?.message || e), true); }
            finally { this.busy = false; }
        },
    },
};
