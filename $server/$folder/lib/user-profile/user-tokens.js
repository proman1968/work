ODA({ is: 'user-tokens',
    imports: 'oda//icon, oda//button',
    template: /* html */`
    <style>
        :host {
            display: flex;
            flex-direction: column;
            flex: 1;
            min-height: 0;
            overflow: auto;
            padding: 20px 24px 32px;
            box-sizing: border-box;
            background: var(--content-background, #ffffff);
            color: var(--content-color, #1f2937);
            font-family: var(--font-family, system-ui, -apple-system, sans-serif);
        }
        .page {
            width: min(860px, 100%);
            margin: 0 auto;
            display: flex;
            flex-direction: column;
            gap: 16px;
        }
        .card {
            border: 1px solid var(--subtle-border, var(--border-color, rgba(128, 128, 128, 0.25)));
            border-radius: 12px;
            background: var(--subtle-background, rgba(128, 128, 128, 0.03));
            padding: 16px;
            display: flex;
            flex-direction: column;
            gap: 12px;
        }
        .create-bar {
            display: flex;
            align-items: center;
            gap: 10px;
            flex-wrap: wrap;
        }
        .opts-row {
            display: flex;
            align-items: center;
            gap: 12px;
            flex-wrap: wrap;
        }
        .opts-row .input {
            flex: 1 1 260px;
        }
        .check-row {
            display: inline-flex;
            align-items: center;
            gap: 6px;
            font-size: 13px;
            cursor: pointer;
            user-select: none;
            white-space: nowrap;
        }
        .hint {
            font-size: 12px;
            line-height: 1.35;
            opacity: 0.72;
        }
        .input {
            flex: 1 1 260px;
            min-width: 200px;
            padding: 9px 12px;
            border-radius: 8px;
            border: 1px solid var(--control-border-color, var(--border-color, #cbd5e1));
            background: var(--content-background, #ffffff);
            color: var(--content-color, #1f2937);
            font: inherit;
            font-size: 13.5px;
            box-sizing: border-box;
        }
        .btn {
            display: inline-flex;
            align-items: center;
            justify-content: center;
            gap: 6px;
            min-height: 36px;
            padding: 0 14px;
            border-radius: 8px;
            border: 1px solid var(--control-border-color, var(--border-color, #cbd5e1));
            background: var(--content-background, #ffffff);
            color: var(--content-color, #1f2937);
            font: inherit;
            font-size: 13.5px;
            font-weight: 600;
            cursor: pointer;
            white-space: nowrap;
            transition: background 0.14s ease, border-color 0.14s ease;
        }
        .btn:hover:not(:disabled) {
            background: color-mix(in srgb, var(--accent-color, #2563eb) 7%, var(--content-background, #ffffff));
        }
        .btn:disabled {
            opacity: 0.55;
            cursor: not-allowed;
        }
        .btn-primary {
            background: var(--accent-color, #2563eb);
            border-color: var(--accent-color, #2563eb);
            color: #ffffff;
        }
        .btn-primary:hover:not(:disabled) {
            background: color-mix(in srgb, var(--accent-color, #2563eb) 88%, #000000);
        }
        .btn-danger-outline {
            border-color: color-mix(in srgb, var(--error-color, #dc2626) 45%, transparent);
            color: var(--error-color, #dc2626);
        }
        .btn-danger-outline:hover:not(:disabled) {
            background: color-mix(in srgb, var(--error-color, #dc2626) 10%, transparent);
        }
        .btn-sm {
            min-height: 30px;
            padding: 0 10px;
            font-size: 12.5px;
        }
        .secret-banner {
            border: 1px solid #10b981;
            border-radius: 12px;
            background: color-mix(in srgb, #10b981 9%, var(--content-background, #ffffff));
            padding: 14px 16px;
            display: flex;
            flex-direction: column;
            gap: 10px;
        }
        .secret-head {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 8px;
            flex-wrap: wrap;
        }
        .secret-title {
            font-weight: 700;
            font-size: 14px;
            color: #047857;
            display: flex;
            align-items: center;
            gap: 6px;
        }
        .secret-grid {
            display: flex;
            flex-direction: column;
            gap: 8px;
        }
        .secret-row {
            display: flex;
            align-items: center;
            gap: 8px;
            flex-wrap: wrap;
        }
        .secret-label {
            min-width: 112px;
            font-size: 12.5px;
            font-weight: 600;
            opacity: 0.8;
        }
        .mono-box {
            flex: 1 1 240px;
            font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
            font-size: 12.5px;
            padding: 7px 10px;
            border-radius: 6px;
            border: 1px solid var(--subtle-border, var(--border-color, #cbd5e1));
            background: var(--content-background, #ffffff);
            user-select: all;
            overflow-x: auto;
            white-space: nowrap;
        }
        .list-head {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 10px;
            flex-wrap: wrap;
        }
        .list-head h3 {
            margin: 0;
            font-size: 15px;
            font-weight: 600;
        }
        .list-actions {
            display: flex;
            align-items: center;
            gap: 8px;
        }
        .token-list {
            display: flex;
            flex-direction: column;
            gap: 8px;
        }
        .token-item {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 12px;
            flex-wrap: wrap;
            padding: 12px 14px;
            border-radius: 10px;
            border: 1px solid var(--subtle-border, var(--border-color, rgba(128, 128, 128, 0.24)));
            background: var(--content-background, #ffffff);
        }
        .token-main {
            display: flex;
            align-items: center;
            gap: 10px;
            min-width: 220px;
            flex: 1;
        }
        .token-ico {
            width: 32px;
            height: 32px;
            border-radius: 8px;
            display: flex;
            align-items: center;
            justify-content: center;
            background: color-mix(in srgb, var(--accent-color, #2563eb) 10%, transparent);
            color: var(--accent-color, #2563eb);
            flex-shrink: 0;
        }
        .token-info {
            display: flex;
            flex-direction: column;
            gap: 3px;
            min-width: 0;
        }
        .token-name-line {
            display: flex;
            align-items: center;
            gap: 8px;
            flex-wrap: wrap;
        }
        .token-name {
            font-weight: 600;
            font-size: 14px;
        }
        .badge {
            display: inline-flex;
            align-items: center;
            padding: 2px 8px;
            border-radius: 999px;
            font-size: 11.5px;
            font-weight: 600;
            background: color-mix(in srgb, var(--accent-color, #2563eb) 12%, transparent);
            color: var(--accent-color, #2563eb);
        }
        .badge.ok {
            background: rgba(16, 185, 129, 0.14);
            color: #047857;
        }
        .badge.expired {
            background: rgba(220, 38, 38, 0.12);
            color: #dc2626;
        }
        .token-meta {
            font-size: 12.5px;
            opacity: 0.75;
        }
        .empty-state {
            display: flex;
            flex-direction: column;
            align-items: center;
            text-align: center;
            gap: 8px;
            padding: 28px 16px;
            border: 1px dashed var(--subtle-border, var(--border-color, #cbd5e1));
            border-radius: 10px;
            background: var(--content-background, #ffffff);
            opacity: 0.82;
            font-size: 13.5px;
        }
        .notice {
            padding: 9px 12px;
            border-radius: 8px;
            font-size: 13px;
            font-weight: 500;
            background: rgba(16, 185, 129, 0.12);
            color: #047857;
        }
        .notice[error] {
            background: rgba(220, 38, 38, 0.1);
            color: var(--error-color, #dc2626);
        }
    </style>

    <div class="page">
        <div ~if="!canManage" class="notice" error>
            Управление персональными токенами доступно только владельцу активной учётной записи.
        </div>

        <div ~if="canManage" style="display:flex; flex-direction:column; gap:16px;">
            <div class="card">
                <div style="font-weight:600; font-size:14px;">Выпустить новый токен</div>
                <div class="create-bar">
                    <input class="input" type="text" placeholder="Название (например: Chrome Bridge, OpenCode, Ноутбук)" ::value="newLabel" @keydown.enter="mcp_token">
                    <button class="btn btn-primary" :disabled="creating" @tap.stop.prevent="mcp_token">
                        <oda-icon icon="icons:add" icon-size="16"></oda-icon>
                        <span>{{creating ? 'Выпуск…' : 'Выпустить токен'}}</span>
                    </button>
                </div>
                <div class="opts-row">
                    <input class="input" type="text" placeholder="Область MCP: / (весь сервер) или WORK-путь узла (проект, кабинет)" ::value="newScope">
                    <label class="check-row">
                        <input type="checkbox" :checked="newReadonly" @change="newReadonly = $event.target.checked">
                        <span>Только чтение (аудит)</span>
                    </label>
                    <label class="check-row">
                        <input type="checkbox" :checked="newAllowRemote" @change="newAllowRemote = $event.target.checked">
                        <span>Внешний доступ (HTTPS)</span>
                    </label>
                </div>
                <div class="hint">
                    Область ограничивает инструменты MCP выбранным узлом дерева и его потомками (например, узлом проекта или собственным личным кабинетом). Внешний доступ работает только по HTTPS и только если на узле области включено свойство «Внешний доступ MCP (только HTTPS)».
                </div>
            </div>

            <div class="secret-banner" ~if="createdToken">
                <div class="secret-head">
                    <div class="secret-title">
                        <oda-icon icon="icons:check-circle" icon-size="18"></oda-icon>
                        <span>Токен создан — скопируйте сейчас, повторно секрет не показывается</span>
                    </div>
                    <button class="btn btn-sm" @tap="createdToken = null">Скрыть</button>
                </div>
                <div class="secret-grid">
                    <div class="secret-row">
                        <span class="secret-label">Токен</span>
                        <div class="mono-box" data-secret="true">{{createdToken.token}}</div>
                        <button class="btn btn-sm" @tap="copyText(createdToken.token, 'token')">{{copiedKey === 'token' ? 'Скопировано ✓' : 'Копировать'}}</button>
                    </div>
                    <div class="secret-row">
                        <span class="secret-label">Адрес WORK</span>
                        <div class="mono-box">{{originUrl}}</div>
                        <button class="btn btn-sm" @tap="copyText(originUrl, 'origin')">{{copiedKey === 'origin' ? 'Скопировано ✓' : 'Копировать'}}</button>
                    </div>
                    <div class="secret-row">
                        <span class="secret-label">MCP-эндпоинт</span>
                        <div class="mono-box">{{originUrl}}/mcp</div>
                        <button class="btn btn-sm" @tap="copyText(originUrl + '/mcp', 'mcp')">{{copiedKey === 'mcp' ? 'Скопировано ✓' : 'Копировать'}}</button>
                    </div>
                </div>
            </div>

            <div ~if="text" class="notice" :error="!!error">{{text}}</div>

            <div class="card">
                <div class="list-head">
                    <h3>Активные токены ({{tokensCount}})</h3>
                    <div class="list-actions">
                        <button ~if="tokensCount > 0" class="btn btn-sm btn-danger-outline" @tap.stop.prevent="mcp_revoke">
                            Отозвать все
                        </button>
                    </div>
                </div>

                <div ~if="loading && !mcpList" class="empty-state">Загрузка списка токенов…</div>

                <div ~if="!loading && !tokensCount" class="empty-state">
                    <oda-icon icon="communication:vpn-key" icon-size="28"></oda-icon>
                    <div>Активных токенов пока нет. Выпустите токен выше для подключения внешних клиентов с вашими правами.</div>
                </div>

                <div class="token-list" ~if="tokensCount > 0">
                    <div ~for="mcpList" class="token-item">
                        <div class="token-main">
                            <div class="token-ico">
                                <oda-icon icon="communication:vpn-key" icon-size="16"></oda-icon>
                            </div>
                            <div class="token-info">
                                <div class="token-name-line">
                                    <span class="token-name">{{$for.item.label || 'Персональный токен'}}</span>
                                    <span ~if="$for.item.role" class="badge">{{$for.item.role}}</span>
                                    <span ~if="tokenScope($for.item)" class="badge">{{tokenScope($for.item)}}</span>
                                    <span ~if="$for.item.readonly" class="badge">только чтение</span>
                                    <span ~if="$for.item.allowRemote" class="badge">внешний</span>
                                    <span class="badge" :class="$for.item.expired ? 'expired' : 'ok'">{{$for.item.expired ? 'Истёк' : 'Активен'}}</span>
                                </div>
                                <div class="token-meta">
                                    Создан: {{fmtDate($for.item.created)}} · Действует до: {{fmtDate($for.item.expires)}} · Использовался: {{fmtDate($for.item.lastUsed)}}
                                </div>
                            </div>
                        </div>
                        <button class="btn btn-sm btn-danger-outline" @tap.stop.prevent="mcp_revoke_one($for.item.id)">Отозвать</button>
                    </div>
                </div>
            </div>
        </div>
    </div>
    `,
    $item: null,
    mcpList: null,
    loading: false,
    creating: false,
    newLabel: '',
    newScope: '/',
    newReadonly: false,
    newAllowRemote: false,
    createdToken: null,
    copiedKey: '',
    text: '',
    error: false,
    get originUrl() {
        return typeof location !== 'undefined' ? location.origin : '';
    },
    get tokensCount() {
        return Array.isArray(this.mcpList) ? this.mcpList.length : 0;
    },
    get canManage() {
        if (!WORK?.uid)
            return false;
        if (this.$item?.id)
            return this.$item.id === WORK.uid;
        return true;
    },
    attached() {
        this._onAuth = () => {
            if (!this.canManage) {
                this.mcpList = null;
                this.createdToken = null;
            }
            else {
                this.loadTokens();
            }
            this.render?.();
        };
        WORK.authEvents?.addEventListener?.('auth', this._onAuth);
        if (this.canManage)
            this.loadTokens();
    },
    detached() {
        if (this._onAuth)
            WORK.authEvents?.removeEventListener?.('auth', this._onAuth);
    },
    fmtDate(ms) {
        return ms ? new Date(ms).toLocaleDateString() : '—';
    },
    tokenScope(t) {
        const scope = String(t?.scopePath || '/');
        return scope && scope !== '/' ? scope : '';
    },
    async copyText(val, key) {
        try {
            await navigator.clipboard?.writeText?.(String(val || ''));
            this.copiedKey = key;
            clearTimeout(this._copyTimer);
            this._copyTimer = setTimeout(() => { this.copiedKey = ''; }, 1800);
        }
        catch { /* ignore */ }
    },
    async loadTokens() {
        if (!this.canManage)
            return;
        this.loading = true;
        this.error = false;
        try {
            const list = await WORK.fetch('/', 'mcp_token_list', {}, {});
            this.mcpList = Array.isArray(list) ? list : [];
        }
        catch (e) {
            this.error = true;
            this.text = e?.message || String(e || '');
        }
        finally {
            this.loading = false;
        }
    },
    async mcp_token() {
        if (this.creating || !this.canManage)
            return;
        this.creating = true;
        this.error = false;
        this.text = '';
        try {
            const label = String(this.newLabel || '').trim() || 'Подключение (MCP / Chrome)';
            const scopePath = String(this.newScope || '/').trim() || '/';
            const r = await WORK.fetch('/', 'mcp_token_create', {}, {
                label, scopePath, readonly: !!this.newReadonly, allowRemote: !!this.newAllowRemote,
            });
            this.newLabel = '';
            this.createdToken = r?.token ? {
                token: r.token, label, scopePath: r.scopePath || scopePath,
                readonly: r.readonly === true, allowRemote: r.allowRemote === true,
            } : null;
            await this.loadTokens();
        }
        catch (e) {
            this.error = true;
            this.text = e?.message || String(e || '');
        }
        finally {
            this.creating = false;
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
            await this.loadTokens();
            this.text = 'Токен отозван';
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
            this.createdToken = null;
            await this.loadTokens();
            this.text = 'Токенов отозвано: ' + (r?.revoked ?? 0);
        }
        catch (e) {
            this.error = true;
            this.text = e?.message || String(e || '');
        }
    },
});
