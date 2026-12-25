/**
 * Токены входящего доступа по MCP для узла структуры (`$server`/`/`, `$project`, `$role`, `$user`).
 * Выпуск и отзыв токенов прямо на узле (без ручного ввода пути области и без «Реквизитов»).
 */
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
            width: min(900px, 100%);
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
        .scope-line {
            display: flex;
            align-items: center;
            gap: 8px;
            padding: 9px 12px;
            border-radius: 8px;
            background: color-mix(in srgb, var(--accent-color, #2563eb) 7%, var(--content-background, #ffffff));
            border: 1px solid color-mix(in srgb, var(--accent-color, #2563eb) 22%, transparent);
            font-size: 13px;
        }
        .scope-line b { font-weight: 700; }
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
        .opts-row .input { flex: 1 1 260px; }
        .opts-row .select {
            flex: 0 1 180px;
            min-width: 150px;
            padding: 9px 12px;
            border-radius: 8px;
            border: 1px solid var(--control-border-color, var(--border-color, #cbd5e1));
            background: var(--content-background, #ffffff);
            color: var(--content-color, #1f2937);
            font: inherit;
            font-size: 13.5px;
            box-sizing: border-box;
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
            min-width: 132px;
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
        .badge.warn {
            background: rgba(245, 158, 11, 0.16);
            color: #b45309;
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
            padding: 24px 16px;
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
        .notice.info {
            background: color-mix(in srgb, var(--accent-color, #2563eb) 10%, transparent);
            color: var(--content-color, #1f2937);
        }
    </style>

    <div class="page">
        <div ~if="!canManage" class="notice info">
            Управление токенами узла доступно владельцу узла (USER) и вышестоящему руководителю.
        </div>

        <div ~if="canManage" class="card">
            <div style="font-weight:600; font-size:14px;">Выпустить токен доступа к узлу</div>
            <div class="scope-line">
                <oda-icon icon="carbon:locked" icon-size="16"></oda-icon>
                <span>Доступ: <b>{{scopeLabel}}</b></span>
            </div>
            <div class="create-bar">
                <button class="btn btn-primary" :disabled="creating" @tap.stop.prevent="issueWithPrompt">
                    <oda-icon icon="icons:add" icon-size="16"></oda-icon>
                    <span>{{creating ? 'Выпуск…' : 'Выпустить токен'}}</span>
                </button>
            </div>
            <div class="opts-row">
                <select class="select" :value="newDays" @change="newDays = Number($event.target.value)">
                    <option value="7">Срок: 7 дней</option>
                    <option value="30">Срок: 30 дней</option>
                    <option value="90">Срок: 90 дней</option>
                    <option value="365">Срок: 1 год</option>
                </select>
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
                Токен действует от вашего имени строго в пределах этого узла и его содержимого. Без «Внешнего доступа» работает только из локальной сети; с ним — по HTTPS через адрес WORK (например, https://<адрес сервера>/mcp). Отзыв токена сразу закрывает доступ.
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
                    <span class="secret-label">MCP-эндпоинт</span>
                    <div class="mono-box">{{createdToken.mcpUrl}}</div>
                    <button class="btn btn-sm" @tap="copyText(createdToken.mcpUrl, 'mcp')">{{copiedKey === 'mcp' ? 'Скопировано ✓' : 'Копировать'}}</button>
                </div>
                <div class="secret-row" ~if="createdToken.bridgeJson">
                    <span class="secret-label">Chrome Bridge</span>
                    <div class="mono-box" data-secret="true">{{createdToken.bridgeJson}}</div>
                    <button class="btn btn-sm" @tap="copyText(createdToken.bridgeJson, 'bridge')">{{copiedKey === 'bridge' ? 'Скопировано ✓' : 'Копировать'}}</button>
                </div>
            </div>
            <div class="hint" ~if="createdToken.bridgeJson">
                Для расширения WORK Chrome Bridge вставьте строку «Chrome Bridge» целиком в поле токена в настройках расширения (Chrome Bridge принимает только локальные токены личного кабинета или сервера).
            </div>
        </div>

        <div ~if="text" class="notice" :error="!!error">{{text}}</div>

        <div ~if="canManage" class="card">
            <div class="list-head">
                <h3>Токены узла ({{tokensCount}})</h3>
                <div class="list-actions">
                    <button ~if="tokensCount > 0" class="btn btn-sm btn-danger-outline" @tap.stop.prevent="mcp_revoke">
                        Отозвать все
                    </button>
                </div>
            </div>

            <div ~if="loading && !loadedOnce" class="empty-state">Загрузка списка токенов…</div>

            <div ~if="!loading && !tokensCount" class="empty-state">
                <oda-icon icon="communication:vpn-key" icon-size="28"></oda-icon>
                <div>У этого узла пока нет токенов входящего доступа. Выпустите токен выше для подключения внешних ИИ-клиентов.</div>
            </div>

            <div class="token-list" ~if="tokensCount > 0">
                <div ~for="tokens" class="token-item">
                    <div class="token-main">
                        <div class="token-ico">
                            <oda-icon icon="communication:vpn-key" icon-size="16"></oda-icon>
                        </div>
                        <div class="token-info">
                            <div class="token-name-line">
                                <span class="token-name">{{$for.item.label || 'MCP-клиент'}}</span>
                                <span ~if="$for.item.readonly" class="badge">только чтение</span>
                                <span class="badge" ~class="$for.item.allowRemote ? 'warn' : 'muted'">{{$for.item.allowRemote ? 'внешний (HTTPS)' : 'локальный'}}</span>
                                <span class="badge" ~class="$for.item.expired ? 'expired' : 'ok'">{{$for.item.expired ? 'Истёк' : 'Активен'}}</span>
                            </div>
                            <div class="token-meta">
                                Выпустил: {{$for.item.issuerLabel || $for.item.uid || '—'}} · Создан: {{fmtDate($for.item.created)}} · Действует до: {{fmtDate($for.item.expires)}} · Использовался: {{fmtDate($for.item.lastUsed)}}
                            </div>
                        </div>
                    </div>
                    <button class="btn btn-sm btn-danger-outline" @tap.stop.prevent="mcp_revoke_one($for.item.id, $for.item.storageScope)">Отозвать</button>
                </div>
            </div>
        </div>

        <div ~if="isUserNode && otherMine.length" class="card">
            <div class="list-head">
                <h3>Ваши токены в других узлах ({{otherMine.length}})</h3>
            </div>
            <div class="token-list">
                <div ~for="otherMine" class="token-item">
                    <div class="token-main">
                        <div class="token-ico">
                            <oda-icon icon="communication:vpn-key" icon-size="16"></oda-icon>
                        </div>
                        <div class="token-info">
                            <div class="token-name-line">
                                <span class="token-name">{{$for.item.label || 'MCP-клиент'}}</span>
                                <span class="badge">{{$for.item.scopePath}}</span>
                                <span ~if="$for.item.readonly" class="badge">только чтение</span>
                                <span class="badge" ~class="$for.item.allowRemote ? 'warn' : 'muted'">{{$for.item.allowRemote ? 'внешний (HTTPS)' : 'локальный'}}</span>
                                <span class="badge" ~class="$for.item.expired ? 'expired' : 'ok'">{{$for.item.expired ? 'Истёк' : 'Активен'}}</span>
                            </div>
                            <div class="token-meta">
                                Создан: {{fmtDate($for.item.created)}} · Действует до: {{fmtDate($for.item.expires)}} · Использовался: {{fmtDate($for.item.lastUsed)}}
                            </div>
                        </div>
                    </div>
                    <button class="btn btn-sm btn-danger-outline" @tap.stop.prevent="mcp_revoke_one($for.item.id, $for.item.storageScope)">Отозвать</button>
                </div>
            </div>
        </div>
    </div>
    `,
    $item: null,
    $context: null,
    $observers: {
        onItem($item) {
            if (this._attached && $item)
                this.loadTokens();
        },
    },
    tokens: null,
    mine: null,
    loadedOnce: false,
    loading: false,
    creating: false,
    newLabel: '',
    newReadonly: false,
    newAllowRemote: false,
    newDays: 90,
    createdToken: null,
    copiedKey: '',
    text: '',
    error: false,
    nodeKind: '',
    nodePath: '',
    nodeTitle: '',
    canManage: true,
    get originUrl() {
        return typeof location !== 'undefined' ? location.origin : '';
    },
    get tokensCount() {
        return Array.isArray(this.tokens) ? this.tokens.length : 0;
    },
    get isUserNode() {
        return this.nodeKind === 'user' || Boolean(this.$item?.DATA?.isUser && !this.$item?.DATA?.usersContainer);
    },
    get scopeLabel() {
        const name = this.nodeTitle || this.$item?.DATA?.label || this.$item?.label || this.nodePath || '';
        if (this.nodeKind === 'server')
            return 'весь сервер WORK и его содержимое';
        if (this.nodeKind === 'project')
            return `проект «${name}» и его содержимое`;
        if (this.nodeKind === 'role')
            return `роль «${name}» и её содержимое`;
        if (this.isUserNode)
            return `личный кабинет «${name}» и его содержимое`;
        return `узел «${name}» и его содержимое`;
    },
    get otherMine() {
        if (!Array.isArray(this.mine))
            return [];
        return this.mine.filter(t => t && t.storageScope !== this.nodePath);
    },
    attached() {
        this._attached = true;
        if (this.$item)
            this.loadTokens();
    },
    detached() {
        this._attached = false;
    },
    fmtDate(ms) {
        return ms ? new Date(ms).toLocaleDateString() : '—';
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
        let item = this.$item;
        if (!item)
            item = this.$context;
        if (item && typeof item.then === 'function')
            item = await item.catch?.(() => null) || null;
        if (!item)
            return;
        const nodePath = String(item.path || item.short || '/').replace(/\/+$/, '') || '/';
        this.nodePath = nodePath;
        this.nodeTitle = item?.DATA?.label || item?.label || (nodePath === '/' ? 'WORK' : nodePath);
        this.loading = true;
        this.error = false;
        try {
            const res = await WORK.fetch('/', 'mcp_token_list', { nodePath, mine: 1 });
            if (Array.isArray(res)) {
                this.tokens = res;
                this.mine = res;
                this.canManage = true;
            }
            else {
                this.canManage = res?.canManage !== false;
                this.tokens = Array.isArray(res?.tokens) ? res.tokens : [];
                this.mine = Array.isArray(res?.mine) ? res.mine : [];
                this.nodeKind = res?.nodeKind || '';
            }
            this.nodeKind = this.nodeKind || (item?.DATA?.isProject ? 'project' : item?.DATA?.isRole ? 'role' : item?.DATA?.isUser ? 'user' : nodePath === '/' ? 'server' : '');
        }
        catch (e) {
            this.error = true;
            this.text = e?.message || String(e || '');
            this.tokens = [];
            this.mine = [];
        }
        finally {
            this.loading = false;
            this.loadedOnce = true;
        }
    },
    async issueWithPrompt() {
        if (this.creating || !this.canManage)
            return;
        const label = window.prompt('Введите имя токена (необязательно, например: OpenCode — аудит):', '');
        if (label === null)
            return;
        this.newLabel = String(label || '').trim();
        await this.mcp_token();
    },
    async mcp_token() {
        if (this.creating || !this.canManage)
            return;
        this.creating = true;
        this.error = false;
        this.text = '';
        try {
            const nodePath = this.nodePath || '/';
            const label = String(this.newLabel || '').trim() || 'MCP-клиент';
            const r = await WORK.fetch('/', 'mcp_token_create', {}, {
                nodePath,
                label,
                readonly: !!this.newReadonly,
                allowRemote: !!this.newAllowRemote,
                days: Number(this.newDays) || 90,
            });
            this.newLabel = '';
            this.createdToken = r?.token ? {
                token: r.token,
                mcpUrl: this.originUrl + '/mcp',
                bridgeJson: this.isUserNode ? JSON.stringify({ server: this.originUrl, token: r.token }) : '',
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
    async mcp_revoke_one(id, storageScope) {
        try {
            await WORK.showConfirm('Отозвать этот токен? Подключённый клиент перестанет работать.');
        }
        catch { return; }
        this.error = false;
        try {
            await WORK.fetch('/', 'mcp_token_revoke', {}, { nodePath: storageScope || this.nodePath || '/', id });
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
            await WORK.showConfirm('Отозвать все токены этого узла? Подключённые внешние клиенты перестанут работать.');
        }
        catch { return; }
        this.error = false;
        try {
            const r = await WORK.fetch('/', 'mcp_token_revoke', {}, { nodePath: this.nodePath || '/', all: true });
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
