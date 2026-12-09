export default {
    label: 'Внешние сервисы (MCP)',
    description: 'Подключение внешних программ и сервисов по протоколу MCP',
    icon: 'carbon:plug',
    order: 30,
    allowSave: true,
    tag: 'work-agent-mcp',
    component: {
        imports: 'oda//icon, oda//button',
        template: /* html */`
            <style>
                :host {
                    display: flex; flex-direction: column; flex: 1; min-height: 0; overflow: auto;
                    padding: 14px 18px 28px; box-sizing: border-box; gap: 14px;
                    font-family: var(--font-family, system-ui, -apple-system, sans-serif);
                    color: var(--content-color, #1f2937);
                    font-size: 13px;
                }
                .card {
                    border: 1px solid var(--subtle-border, var(--border-color, rgba(128,128,128,0.22)));
                    border-radius: 10px; padding: 12px 14px; display: flex; flex-direction: column; gap: 10px;
                    background: var(--subtle-background, rgba(128,128,128,0.03));
                }
                .section-head {
                    font-size: 12px; font-weight: 700; color: var(--muted-color);
                    text-transform: uppercase; letter-spacing: 0.03em;
                }
                .srv-card {
                    display: flex; align-items: flex-start; justify-content: space-between; gap: 12px;
                    padding: 12px 14px; border-radius: 10px;
                    border: 1px solid var(--border-color, rgba(128,128,128,0.25));
                    background: var(--content-background, #fff);
                    box-shadow: 0 1px 2px rgba(0, 0, 0, 0.04);
                }
                .srv-card.inherited {
                    opacity: 0.72;
                    background: var(--subtle-background, rgba(128,128,128,0.03));
                    border-style: dashed;
                    box-shadow: none;
                }
                .srv-card.off {
                    opacity: 0.55;
                }
                .srv-main { display: flex; flex-direction: column; gap: 4px; min-width: 0; flex: 1 1 auto; }
                .srv-title-row { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; }
                .srv-title { font-size: 13.5px; font-weight: 700; }
                .srv-sub { font-size: 12.5px; color: var(--muted-color); word-break: break-all; }
                .srv-actions { display: flex; align-items: center; gap: 6px; flex-shrink: 0; flex-wrap: wrap; }
                .pill {
                    font-size: 11px; font-weight: 600; padding: 2px 8px; border-radius: 999px;
                    background: color-mix(in srgb, var(--accent-color, #2563eb) 12%, transparent);
                    color: var(--accent-color, #2563eb);
                }
                .pill.muted { background: rgba(148, 163, 184, 0.18); color: var(--muted-color); }
                .pill.warn { background: rgba(245, 158, 11, 0.16); color: #b45309; }
                .row { display: flex; align-items: flex-end; gap: 10px; flex-wrap: wrap; }
                .field { display: flex; flex-direction: column; gap: 4px; flex: 1 1 200px; min-width: 0; }
                .field label { font-size: 12px; font-weight: 600; color: var(--muted-color); }
                .field input {
                    font: inherit; font-size: 13px; padding: 7px 10px; border-radius: 8px;
                    border: 1px solid var(--control-border-color, var(--border-color));
                    background: var(--content-background, #fff); color: inherit; box-sizing: border-box; width: 100%;
                }
                .btn {
                    border: 1px solid var(--border-color, rgba(128,128,128,0.3));
                    background: var(--content-background, transparent); color: inherit;
                    padding: 6px 11px; border-radius: 7px; font: inherit; font-size: 12px; font-weight: 600; cursor: pointer;
                }
                .btn:hover { background: var(--subtle-background, rgba(128,128,128,0.08)); }
                .btn.primary { background: var(--accent-color, #2563eb); color: #fff; border-color: transparent; }
                .btn.danger { color: #dc2626; }
                .btn:disabled { opacity: 0.45; cursor: default; }
                .switch { display: flex; align-items: center; gap: 5px; font-size: 12px; cursor: pointer; user-select: none; padding: 3px 6px; }
                .notice { padding: 10px 14px; border-radius: 10px; font-size: 13px; background: rgba(16,185,129,0.12); color: #047857; }
                .notice[error] { background: rgba(239,68,68,0.12); color: #b91c1c; }
                .tool { padding: 8px 10px; border-radius: 8px; background: var(--content-background, rgba(128,128,128,0.06)); border: 1px solid var(--subtle-border, var(--border-color)); display: flex; flex-direction: column; gap: 3px; }
                .tool-desc { font-size: 13px; font-weight: 500; }
                .tool-tech { font-size: 11.5px; color: var(--muted-color); font-family: ui-monospace, monospace; }
                .spoiler-btn {
                    border: none; background: transparent; color: var(--muted-color); font: inherit; font-size: 12px;
                    cursor: pointer; align-self: flex-start; padding: 2px 0;
                }
                .spoiler-btn:hover { color: var(--content-color); }
                textarea.json-editor {
                    font: inherit; font-size: 12px; padding: 8px 10px; border-radius: 8px;
                    border: 1px solid var(--border-color, rgba(128,128,128,0.3));
                    background: var(--content-background, #fff); color: inherit; box-sizing: border-box;
                    width: 100%; min-height: 170px; font-family: ui-monospace, monospace; resize: vertical;
                }
                .empty {
                    padding: 14px; border-radius: 10px; border: 1px dashed var(--subtle-border, var(--border-color));
                    color: var(--muted-color); font-size: 13px; text-align: center;
                }
            </style>

            <div ~if="noticeText" class="notice" :error="noticeError">{{noticeText}}</div>

            <div ~if="!servers.length" class="empty">
                В этом разделе пока нет подключённых внешних сервисов (MCP). Вы можете подключить сервис ниже.
            </div>

            <div ~if="ownServers.length" style="display:flex;flex-direction:column;gap:8px;">
                <div class="section-head">Свои сервисы ({{ownServers.length}})</div>
                <div class="srv-card" ~for="ownServers" ~class="{ off: $for.item.disabled }">
                    <div class="srv-main">
                        <div class="srv-title-row">
                            <oda-icon icon="carbon:plug" icon-size="16"></oda-icon>
                            <span class="srv-title">{{$for.item.id}}</span>
                            <span class="pill">{{$for.item.isOverride ? 'Настроен здесь' : 'Свой'}}</span>
                            <span ~if="$for.item.disabled" class="pill warn">Выключен</span>
                        </div>
                        <div class="srv-sub">{{describeServer($for.item)}}</div>
                        <div class="srv-sub" ~if="$for.item.secretKeys?.length">
                            Ключи доступа ({{$for.item.secretKeys.join(', ')}}) настраиваются во вкладке «Свойства».
                        </div>
                    </div>
                    <div class="srv-actions">
                        <label class="switch">
                            <input type="checkbox" :checked="!$for.item.disabled" @change="toggleServer($for.item, $event.target.checked)">
                            <span>{{$for.item.disabled ? 'Выкл' : 'Вкл'}}</span>
                        </label>
                        <button ~if="$for.item.isOverride" type="button" class="btn" @tap="removeServer($for.item)">Сбросить к общему</button>
                        <button ~if="!$for.item.isOverride" type="button" class="btn danger" @tap="removeServer($for.item)">Удалить</button>
                    </div>
                </div>
            </div>

            <div ~if="inheritedServers.length" style="display:flex;flex-direction:column;gap:8px;">
                <div class="section-head">Общие сервисы (наследуются) ({{inheritedServers.length}})</div>
                <div class="srv-card inherited" ~for="inheritedServers" ~class="{ off: $for.item.disabled }">
                    <div class="srv-main">
                        <div class="srv-title-row">
                            <oda-icon icon="carbon:plug" icon-size="16"></oda-icon>
                            <span class="srv-title">{{$for.item.id}}</span>
                            <span class="pill muted">{{$for.item.scopeLabel}}</span>
                            <span ~if="$for.item.disabled" class="pill warn">Отключён здесь</span>
                        </div>
                        <div class="srv-sub">{{describeServer($for.item)}}</div>
                        <div class="srv-sub" ~if="$for.item.secretKeys?.length">
                            Ключи доступа ({{$for.item.secretKeys.join(', ')}}) настраиваются во вкладке «Свойства».
                        </div>
                    </div>
                    <div class="srv-actions">
                        <label class="switch">
                            <input type="checkbox" :checked="!$for.item.disabled" @change="toggleServer($for.item, $event.target.checked)">
                            <span>{{$for.item.disabled ? 'Выкл' : 'Вкл'}}</span>
                        </label>
                        <button ~if="$for.item.isOverride" type="button" class="btn" @tap="removeServer($for.item)">Сбросить к общему</button>
                    </div>
                </div>
            </div>

            <div class="card">
                <strong>Подключить внешний сервис (MCP)</strong>
                <div class="row">
                    <div class="field">
                        <label>Название</label>
                        <input type="text" ::value="newName" placeholder="Например: Сервис отчётов">
                    </div>
                    <div class="field" style="flex:2 1 280px;">
                        <label>Адрес сервиса (URL)</label>
                        <input type="text" ::value="newUrl" placeholder="https://example.com/mcp">
                    </div>
                    <button type="button" class="btn primary" :disabled="saving || !canAddSimple" @tap="addSimpleServer()">Добавить</button>
                </div>
            </div>

            <div class="card" ~if="tools.length">
                <strong>Доступные возможности ({{tools.length}})</strong>
                <div class="tool" ~for="tools">
                    <div class="tool-desc">{{$for.item.description || $for.item.name}}</div>
                    <div class="tool-tech">{{$for.item.agentToolName || $for.item.name}}</div>
                </div>
            </div>

            <div style="display:flex;flex-direction:column;gap:8px;margin-top:auto;">
                <button type="button" class="spoiler-btn" @tap="showJson = !showJson">
                    {{showJson ? 'Скрыть настройки для специалиста (JSON) ▴' : 'Для специалиста (JSON) ▾'}}
                </button>
                <div class="card" ~if="showJson">
                    <textarea class="json-editor"
                        :value="mcpJsonText"
                        placeholder='{\n  "mcpServers": {\n    "my-server": {\n      "url": "https://example.com/mcp"\n    }\n  }\n}'
                        @input="onMcpInput($event.target.value)"></textarea>
                </div>
            </div>
        `,
        $item: null,
        $form: null,
        allowSave: true,
        busy: false,
        saving: false,
        showJson: false,
        newName: '',
        newUrl: '',
        description: '',
        mcpCfg: { $def: {}, $type: Object },
        mcpServers: { $def: {}, $type: Object },
        servers: { $def: [], $type: Array },
        inheritedMcp: { $def: [], $type: Array },
        mcpJsonText: '',
        _savedMcpText: '',
        _dirty: false,
        tools: { $def: [], $type: Array },
        noticeText: '',
        noticeError: false,
        $observers: {
            onItem($item) {
                if ($item) this.loadCfg();
            },
        },
        attached() {
            this.loadCfg();
        },
        get ownServers() {
            return (this.servers || []).filter(s => s.isOwn);
        },
        get inheritedServers() {
            return (this.servers || []).filter(s => !s.isOwn);
        },
        get canAddSimple() {
            return Boolean(String(this.newName || '').trim() && /^https?:\/\//i.test(String(this.newUrl || '').trim()));
        },
        get headerTitle() {
            return this.$item?.label || this.$item?.id || 'Внешние сервисы (MCP)';
        },
        get headerDescription() {
            return this.description || 'Подключение внешних программ и сервисов по протоколу MCP';
        },
        get headerActions() {
            return [{
                id: 'inspect',
                icon: 'icons:search',
                label: this.busy ? 'Проверка…' : 'Проверить связь',
                primary: true,
                disabled: Boolean(this.busy || this.saving),
                onClick: () => this.inspect(),
            }];
        },
        describeServer(srv) {
            if (!srv) return '';
            if (srv.url) return `Интернет-сервис: ${srv.url}`;
            if (srv.command) {
                const args = Array.isArray(srv.args) && srv.args.length ? ' ' + srv.args.join(' ') : '';
                return `Локальная программа: ${srv.command}${args}`;
            }
            return 'Параметры заданы в настройках';
        },
        get isChanged() {
            return this.isDirty();
        },
        isDirty() {
            return Boolean(this._dirty && String(this.mcpJsonText || '') !== String(this._savedMcpText || ''));
        },
        _notifyForm() {
            this.$form?.syncFromView?.(this);
        },
        onMcpInput(val) {
            this.mcpJsonText = String(val ?? '');
            this._dirty = true;
            this.noticeText = '';
            this.noticeError = false;
            this._notifyForm();
        },
        _parseOwnJson() {
            const raw = String(this.mcpJsonText || '').trim();
            if (!raw) return { mcpServers: {} };
            try {
                const parsed = JSON.parse(raw);
                if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                    return parsed.mcpServers
                        ? { ...parsed, mcpServers: { ...parsed.mcpServers } }
                        : { mcpServers: (parsed.command || parsed.url) ? { default: parsed } : { ...parsed } };
                }
            }
            catch { /* ignore */ }
            return { mcpServers: {} };
        },
        async _commitOwnObj(obj, successMsg = '') {
            const bag = obj?.mcpServers || {};
            const extra = Object.keys(obj || {}).filter(k => k !== 'mcpServers');
            const nextText = (Object.keys(bag).length === 0 && extra.length === 0)
                ? ''
                : JSON.stringify(obj, null, 4);
            this.mcpJsonText = nextText;
            this._dirty = true;
            await this.save();
            if (successMsg)
                this.noticeText = successMsg;
        },
        async addSimpleServer() {
            if (!this.canAddSimple || this.saving) return;
            const rawName = String(this.newName || '').trim();
            const url = String(this.newUrl || '').trim();
            const id = rawName.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || ('mcp-' + Date.now().toString(36));
            const obj = this._parseOwnObj();
            obj.mcpServers[id] = { url };
            this.newName = '';
            this.newUrl = '';
            await this._commitOwnObj(obj, `Сервис «${id}» подключён.`);
        },
        async toggleServer(srv, enabled) {
            if (!srv?.id || this.saving) return;
            const obj = this._parseOwnObj();
            const cur = obj.mcpServers[srv.id] ? { ...obj.mcpServers[srv.id] } : null;
            if (enabled) {
                if (srv.isInherited && cur && Object.keys(cur).every(k => k === 'disabled' || k === 'enabled')) {
                    delete obj.mcpServers[srv.id];
                }
                else if (cur) {
                    delete cur.disabled;
                    delete cur.enabled;
                    obj.mcpServers[srv.id] = cur;
                }
            }
            else {
                if (cur) {
                    cur.disabled = true;
                    delete cur.enabled;
                    obj.mcpServers[srv.id] = cur;
                }
                else {
                    obj.mcpServers[srv.id] = { disabled: true };
                }
            }
            await this._commitOwnObj(obj, enabled ? `Сервис «${srv.id}» включён.` : `Сервис «${srv.id}» отключён.`);
        },
        async removeServer(srv) {
            if (!srv?.id || this.saving) return;
            const obj = this._parseOwnObj();
            delete obj.mcpServers[srv.id];
            await this._commitOwnObj(obj, srv.isOverride ? `Настройки «${srv.id}» сброшены к общим.` : `Сервис «${srv.id}» удалён.`);
        },
        async loadCfg() {
            try {
                const d = this.$item?.DATA || {};
                this.description = d.description || '';
                this.mcpCfg = d.mcp || {};
                const mcpRes = await this.$item?.fetch?.('agent_mcp_get', {}).catch(() => null);
                if (mcpRes) {
                    this.mcpJsonText = String(mcpRes.ownText || '');
                    this._savedMcpText = this.mcpJsonText;
                    this.mcpServers = mcpRes.mcpServers || {};
                    this.inheritedMcp = Array.isArray(mcpRes.inherited) ? mcpRes.inherited : [];
                    if (Array.isArray(mcpRes.servers)) {
                        this.servers = mcpRes.servers;
                    }
                    else {
                        this.servers = Object.entries(this.mcpServers || {}).map(([id, cfg]) => ({
                            id,
                            isOwn: true,
                            isInherited: false,
                            isOverride: false,
                            disabled: Boolean(cfg?.disabled === true || cfg?.enabled === false),
                            url: cfg?.url || '',
                            command: cfg?.command || '',
                            args: Array.isArray(cfg?.args) ? cfg.args : [],
                            scopeLabel: 'Этот раздел',
                            secretKeys: [],
                        }));
                    }
                }
                else {
                    this._savedMcpText = String(this.mcpJsonText || '');
                }
                this._dirty = false;
                this._notifyForm();
            }
            catch { /* ignore */ }
        },
        async save() {
            if (!this.$item?.fetch || this.saving) return;
            this.saving = true;
            this.noticeText = '';
            this.noticeError = false;
            this._notifyForm();
            try {
                await this.$item.fetch('agent_mcp_save', {}, JSON.stringify({ text: this.mcpJsonText }));
                await this.loadCfg();
                this.noticeText = 'Настройки внешних сервисов сохранены.';
            }
            catch (e) {
                this.noticeError = true;
                this.noticeText = e?.message || String(e);
                throw e;
            }
            finally {
                this.saving = false;
                this._notifyForm();
            }
        },
        async inspect() {
            if (!this.$item || this.busy) return;
            this.busy = true;
            this.noticeText = '';
            this.noticeError = false;
            this._notifyForm();
            try {
                let res = null;
                try {
                    res = await this.$item.fetch('agent_mcp_inspect', { place: this.$item.path });
                }
                catch {
                    res = await this.$item.fetch('mcp_inspect', { place: this.$item.path });
                }
                if (res?.ok) {
                    this.tools = Array.isArray(res.tools) ? res.tools : [];
                    this.noticeText = `Связь установлена. Доступно возможностей: ${this.tools.length}.`;
                }
                else {
                    this.tools = [];
                    this.noticeError = true;
                    this.noticeText = res?.error || 'Не удалось связаться с сервисом';
                }
            }
            catch (e) {
                this.tools = [];
                this.noticeError = true;
                this.noticeText = e?.message || String(e);
            }
            finally {
                this.busy = false;
                this._notifyForm();
            }
        },
    },
};
