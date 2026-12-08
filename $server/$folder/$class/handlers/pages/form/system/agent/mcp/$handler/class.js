export default {
    label: 'MCP',
    description: 'Конфигурация MCP-серверов (ai/mcp.json) и проверка списка инструментов',
    icon: 'carbon:plug',
    order: 30,
    allowSave: true,
    tag: 'work-agent-mcp',
    component: {
        imports: 'oda//icon',
        template: /* html */`
            <style>
                :host {
                    display: flex; flex-direction: column; flex: 1; min-height: 0; overflow: auto;
                    padding: 16px 20px 28px; box-sizing: border-box; gap: 14px;
                    font-family: var(--font-family, system-ui, -apple-system, sans-serif);
                    color: var(--content-color, #1f2937);
                }
                .card {
                    border: 1px solid var(--border-color, rgba(128,128,128,0.22));
                    border-radius: 12px; padding: 14px 16px; display: flex; flex-direction: column; gap: 10px;
                    background: var(--header-background, rgba(128,128,128,0.03));
                }
                .code-box {
                    font-family: ui-monospace, monospace; font-size: 12px; padding: 8px 10px;
                    border-radius: 8px; background: rgba(128,128,128,0.08); word-break: break-all;
                }
                .chip {
                    display: inline-block; font-family: ui-monospace, monospace; font-size: 11px;
                    padding: 2px 7px; border-radius: 6px;
                    background: color-mix(in srgb, var(--accent-color, #2563eb) 10%, transparent);
                    color: var(--accent-color, #2563eb);
                }
                .notice { padding: 10px 14px; border-radius: 10px; font-size: 13px; background: rgba(16,185,129,0.12); color: #047857; }
                .notice[error] { background: rgba(239,68,68,0.12); color: #b91c1c; }
                .tool { padding: 8px 10px; border-radius: 8px; background: rgba(128,128,128,0.06); display: flex; flex-direction: column; gap: 3px; }
                .tool-desc { font-size: 12px; opacity: 0.8; }
                textarea.json-editor {
                    font: inherit; font-size: 12px; padding: 8px 10px; border-radius: 8px;
                    border: 1px solid var(--border-color, rgba(128,128,128,0.3));
                    background: var(--content-background, #fff); color: inherit; box-sizing: border-box;
                    width: 100%; min-height: 180px; font-family: ui-monospace, monospace; resize: vertical;
                }
                .hint { font-size: 12px; opacity: 0.72; line-height: 1.4; }
            </style>

            <div ~if="noticeText" class="notice" :error="noticeError">{{noticeText}}</div>

            <div class="card">
                <strong>Параметры транспорта MCP</strong>
                <div class="code-box">{{transportLine}}</div>
                <div ~if="secretKeys.length" style="font-size:12px;opacity:0.85;">
                    Секреты (настраиваются на вкладке <b>Свойства</b> и хранятся в <code>#secret/</code>):
                    <span class="chip" ~for="secretKeys" style="margin-right:4px;">{{$for.item}}</span>
                </div>
            </div>

            <div class="card">
                <strong>Конфигурация <code>ai/mcp.json</code></strong>
                <div class="hint" ~if="inheritedMcp.length">
                    Унаследованных слоёв: {{inheritedMcp.length}} (можно перекрыть или отключить через <code>"disabled": true</code>).
                </div>
                <textarea class="json-editor"
                    :value="mcpJsonText"
                    placeholder='{\n  "mcpServers": {\n    "my-server": {\n      "command": "npx",\n      "args": ["-y", "@modelcontextprotocol/server-memory"]\n    }\n  }\n}'
                    @input="onMcpInput($event.target.value)"></textarea>
            </div>

            <div class="card">
                <strong>Инструменты MCP ({{tools.length}})</strong>
                <div ~if="!tools.length && !busy" style="font-size:13px;opacity:0.7;">
                    Нажмите «Проверить tools/list» в шапке, чтобы получить актуальный список инструментов MCP этого узла.
                </div>
                <div class="tool" ~for="tools">
                    <div><span class="chip">{{$for.item.agentToolName || $for.item.name}}</span></div>
                    <div class="tool-desc">{{$for.item.description}}</div>
                </div>
            </div>
        `,
        $item: null,
        $form: null,
        allowSave: true,
        busy: false,
        saving: false,
        description: '',
        mcpCfg: { $def: {}, $type: Object },
        mcpServers: { $def: {}, $type: Object },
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
        get headerTitle() {
            return this.$item?.label || this.$item?.id || 'MCP';
        },
        get headerDescription() {
            return this.description || this.$item?.path || 'Конфигурация ai/mcp.json и список инструментов';
        },
        get headerActions() {
            return [{
                id: 'inspect',
                icon: 'icons:search',
                label: this.busy ? 'Проверка…' : 'Проверить tools/list',
                primary: true,
                disabled: Boolean(this.busy || this.saving),
                onClick: () => this.inspect(),
            }];
        },
        get transportLine() {
            const srvs = Object.entries(this.mcpServers || {});
            if (srvs.length) {
                return srvs.map(([id, c]) => {
                    if (c?.url) return `${id}: HTTP ${c.url}`;
                    if (c?.command) return `${id}: STDIO ${c.command} ${Array.isArray(c.args) ? c.args.join(' ') : ''}`;
                    return `${id}: не задан`;
                }).join(' | ');
            }
            const c = this.mcpCfg || {};
            if (c.url) return 'HTTP: ' + c.url;
            if (c.command) return 'STDIO: ' + c.command + ' ' + (Array.isArray(c.args) ? c.args.join(' ') : '');
            return 'MCP-серверы не настроены (задайте в ai/mcp.json ниже)';
        },
        get secretKeys() {
            const out = [];
            const all = Object.keys(this.mcpServers || {}).length ? Object.values(this.mcpServers) : [this.mcpCfg || {}];
            for (const c of all) {
                for (const bag of [c?.env, c?.headers]) {
                    if (!bag || typeof bag !== 'object') continue;
                    for (const [k, v] of Object.entries(bag)) {
                        if (/^secret\??:/i.test(String(v || '')))
                            out.push(`${k} → ${v}`);
                    }
                }
            }
            return out;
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
                this.noticeText = 'Конфигурация ai/mcp.json сохранена.';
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
                    this.noticeText = `Подключение успешно. Получено инструментов: ${this.tools.length}.`;
                }
                else {
                    this.tools = [];
                    this.noticeError = true;
                    this.noticeText = res?.error || 'Не удалось получить список инструментов';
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
