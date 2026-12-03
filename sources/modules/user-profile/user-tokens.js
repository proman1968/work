ODA({ is: 'user-tokens',
    template: /* html */`
    <style>
        :host {
            overflow: auto;
            @apply --light;
            @apply --vertical;
            @apply --flex;
            padding: 16px;
            box-sizing: border-box;
        }
        .tokens-wrap {
            gap: 12px;
            width: min(520px, 100%);
            align-self: center;
            margin: 0 auto auto auto;
            box-sizing: border-box;
        }
        button {
            min-height: 40px;
            padding: 8px 14px;
            border-radius: 8px;
            font-size: medium;
            cursor: pointer;
            max-width: 100%;
            box-sizing: border-box;
        }
        .token-row {
            gap: 8px;
            align-items: center;
            justify-content: space-between;
            flex-wrap: wrap;
            border: 1px solid rgba(128, 128, 128, 0.35);
            border-radius: 8px;
            padding: 8px 10px;
        }
        .hint {
            font-size: small;
            text-align: center;
            opacity: 0.78;
            line-height: 1.4;
        }
        .msg {
            font-size: small;
            text-align: center;
        }
        .msg[error] {
            color: var(--error-color, #dc2626);
        }
    </style>
    <div no-flex vertical class="tokens-wrap">
        <div style="font-size: large; font-weight: 600; text-align: center;">Токены подключений</div>
        <div class="hint">
            Персональный токен используется вместе с адресом WORK в расширении <b>WORK Chrome Bridge</b> и внешних ИИ-клиентах (MCP).
        </div>
        <div ~if="!canManage" class="msg" error>
            Управление токенами доступно только владельцу активной учётной записи.
        </div>
        <div ~if="canManage" vertical style="gap: 10px; width: 100%;">
            <button center horizontal flex class="success-invert" @tap.stop.prevent="mcp_token" title="Выпустить персональный токен для внешних ИИ-клиентов (MCP) и расширения WORK Chrome Bridge">
                <span>Выпустить токен подключения</span>
            </button>
            <button center horizontal flex @tap.stop.prevent="mcp_list" title="Список токенов: срок жизни, последнее использование, отзыв по одному">
                <span>{{mcpList ? 'Скрыть список токенов' : 'Список токенов…'}}</span>
            </button>
            <div ~if="mcpList" vertical style="gap: 8px; width: 100%;">
                <div ~if="!mcpList.length" class="hint">Активных токенов нет</div>
                <div ~for="mcpList" horizontal class="token-row">
                    <span flex>{{$for.item.label}}{{$for.item.role ? ' (' + $for.item.role + ')' : ''}}</span>
                    <span no-flex style="font-size: small; opacity: 0.8;">{{$for.item.expired ? 'истёк' : 'до ' + fmtDate($for.item.expires)}} · был {{fmtDate($for.item.lastUsed)}}</span>
                    <button no-flex style="min-height: 32px; font-size: small;" @tap.stop.prevent="mcp_revoke_one($for.item.id)">Отозвать</button>
                </div>
            </div>
            <button center horizontal flex class="error-invert" @tap.stop.prevent="mcp_revoke">
                <span>Отозвать все токены</span>
            </button>
        </div>
        <div ~if="text" class="msg" :error="!!error">{{text}}</div>
    </div>
    `,
    $item: null,
    mcpList: null,
    text: '',
    error: false,
    get canManage() {
        if (!WORK?.uid)
            return false;
        if (this.$item?.id)
            return this.$item.id === WORK.uid;
        return true;
    },
    attached() {
        this._onAuth = () => {
            if (!this.canManage)
                this.mcpList = null;
            this.render?.();
        };
        WORK.authEvents?.addEventListener?.('auth', this._onAuth);
    },
    detached() {
        if (this._onAuth)
            WORK.authEvents?.removeEventListener?.('auth', this._onAuth);
    },
    fmtDate(ms) {
        return ms ? new Date(ms).toLocaleDateString() : '—';
    },
    async mcp_list() {
        this.error = false;
        this.text = '';
        try {
            this.mcpList = this.mcpList ? null : await WORK.fetch('/', 'mcp_token_list', {}, {});
        }
        catch (e) {
            this.error = true;
            this.text = e?.message || String(e || '');
        }
    },
    async mcp_revoke_one(id) {
        try {
            await WORK.showConfirm('Отозвать этот токен? Подключённый клиент перестанет работать.');
        }
        catch { return; }
        this.error = false;
        try {
            await WORK.fetch('/', 'mcp_token_revoke', {}, { id });
            this.mcpList = await WORK.fetch('/', 'mcp_token_list', {}, {});
            this.text = 'Токен отозван';
        }
        catch (e) {
            this.error = true;
            this.text = e?.message || String(e || '');
        }
    },
    async mcp_token() {
        try {
            await WORK.showConfirm('Выпустить персональный токен для подключения (WORK Chrome Bridge, OpenCode, Claude Code…)? Он даёт доступ к WORK с вашими правами и покажется один раз.');
        }
        catch { return; }
        this.error = false;
        this.text = '';
        try {
            const r = await WORK.fetch('/', 'mcp_token_create', {}, { label: 'Подключение (MCP / Chrome)' });
            if (this.mcpList)
                this.mcpList = await WORK.fetch('/', 'mcp_token_list', {}, {});
            if (typeof WORK.showModal === 'function') {
                const dlg = ODA.createComponent('user-token', {
                    token: r.token,
                    origin: location.origin,
                });
                try {
                    await WORK.showModal(dlg, {
                        TITLE: { label: 'Токен подключения' },
                        allowClose: true,
                        BUTTONS: [],
                    });
                }
                catch { /* закрыли окно */ }
            }
            else {
                prompt('Токен подключения — скопируйте, повторно он не показывается.\nАдрес сервера: ' + location.origin + '\nАдрес MCP: ' + location.origin + '/mcp', r.token);
            }
        }
        catch (e) {
            this.error = true;
            this.text = e?.message || String(e || '');
        }
    },
    async mcp_revoke() {
        try {
            await WORK.showConfirm('Отозвать все токены подключения? Подключённые внешние клиенты и Chrome Bridge перестанут работать.');
        }
        catch { return; }
        this.error = false;
        try {
            const r = await WORK.fetch('/', 'mcp_token_revoke', {}, { all: true });
            if (this.mcpList)
                this.mcpList = await WORK.fetch('/', 'mcp_token_list', {}, {});
            this.text = 'Токенов отозвано: ' + (r?.revoked ?? 0);
        }
        catch (e) {
            this.error = true;
            this.text = e?.message || String(e || '');
        }
    },
});
