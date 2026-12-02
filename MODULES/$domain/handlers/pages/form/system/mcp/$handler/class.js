export default {
    label: 'Установка MCP',
    icon: 'carbon:plug',
    order: 5,
    tag: 'work-mcp-installer',
    component: {
        imports: 'oda//icon',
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
                    gap: 16px;
                    font-family: var(--font-family, system-ui, -apple-system, sans-serif);
                    color: var(--content-color, #1f2937);
                    background: var(--content-background, transparent);
                }
                .top-bar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; }
                .title-wrap { display: flex; align-items: center; gap: 10px; }
                .title-icon {
                    width: 38px; height: 38px; border-radius: 10px;
                    display: flex; align-items: center; justify-content: center;
                    background: color-mix(in srgb, var(--accent-color, #2563eb) 14%, transparent);
                    color: var(--accent-color, #2563eb);
                }
                h2 { margin: 0; font-size: 18px; font-weight: 700; }
                .top-bar p { margin: 2px 0 0; font-size: 13px; opacity: 0.75; }
                .section-card {
                    border: 1px solid var(--border-color, rgba(128,128,128,0.22));
                    border-radius: 12px; padding: 16px;
                    background: var(--header-background, rgba(128,128,128,0.03));
                    display: flex; flex-direction: column; gap: 12px;
                }
                .section-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
                .section-head h3 { margin: 0; font-size: 15px; font-weight: 600; }
                .cards-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(320px, 1fr)); gap: 12px; }
                .srv-card {
                    border: 1px solid var(--border-color, rgba(128,128,128,0.22));
                    border-radius: 10px; padding: 14px;
                    background: var(--content-background, #fff);
                    display: flex; flex-direction: column; gap: 8px;
                }
                .srv-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 8px; }
                .srv-title { font-size: 14px; font-weight: 600; display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
                .srv-sub { font-size: 12px; opacity: 0.72; line-height: 1.4; }
                .code-chip {
                    display: inline-block; font-family: ui-monospace, monospace; font-size: 11px;
                    padding: 2px 7px; border-radius: 6px;
                    background: color-mix(in srgb, var(--accent-color, #2563eb) 10%, transparent);
                    color: var(--accent-color, #2563eb);
                }
                .status-pill { font-size: 11px; font-weight: 600; padding: 2px 8px; border-radius: 999px; white-space: nowrap; }
                .status-on { background: rgba(16,185,129,0.14); color: #059669; }
                .status-off { background: rgba(156,163,175,0.2); color: #6b7280; }
                .cmd-box {
                    font-family: ui-monospace, monospace; font-size: 11px; padding: 6px 8px;
                    border-radius: 6px; background: rgba(128,128,128,0.08); word-break: break-all;
                }
                .btn-row { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
                .btn {
                    border: 1px solid var(--border-color, rgba(128,128,128,0.3));
                    background: var(--content-background, transparent); color: inherit;
                    padding: 6px 12px; border-radius: 8px; font-size: 12px; font-weight: 500;
                    cursor: pointer; display: inline-flex; align-items: center; gap: 6px;
                }
                .btn:hover { background: color-mix(in srgb, var(--accent-color, #2563eb) 10%, transparent); }
                .btn-primary { background: var(--accent-color, #2563eb); color: #fff; border-color: transparent; }
                .btn-danger { color: #dc2626; border-color: rgba(220,38,38,0.35); }
                .form-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 10px; }
                .field { display: flex; flex-direction: column; gap: 4px; }
                .field label { font-size: 12px; font-weight: 600; opacity: 0.85; }
                .field input, .field select, .field textarea {
                    font: inherit; font-size: 13px; padding: 8px 10px; border-radius: 8px;
                    border: 1px solid var(--border-color, rgba(128,128,128,0.3));
                    background: var(--content-background, transparent); color: inherit; box-sizing: border-box;
                }
                .field textarea { min-height: 110px; font-family: ui-monospace, monospace; font-size: 12px; resize: vertical; }
                .notice {
                    padding: 10px 14px; border-radius: 10px; font-size: 13px;
                    background: rgba(16,185,129,0.12); color: #047857;
                }
                .notice[error] { background: rgba(239,68,68,0.12); color: #b91c1c; }
                .tools-list {
                    display: flex; flex-direction: column; gap: 4px; margin-top: 4px;
                    padding-top: 8px; border-top: 1px dashed var(--border-color, rgba(128,128,128,0.25)); font-size: 12px;
                }
                .tool-item { padding: 4px 6px; border-radius: 6px; background: rgba(128,128,128,0.06); }
            </style>

            <div class="top-bar">
                <div class="title-wrap">
                    <div class="title-icon"><oda-icon icon="carbon:plug" icon-size="22"></oda-icon></div>
                    <div>
                        <h2>Установка MCP-коннекторов</h2>
                        <p>Новые MCP-серверы ставятся в <span class="code-chip">/MODULES/MCP/&lt;Имя&gt;/$mcp</span>, а затем при необходимости подключаются в проекты</p>
                    </div>
                </div>
                <button class="btn" @tap="reload">↻ Обновить</button>
            </div>

            <div ~if="noticeText" class="notice" :error="noticeError">{{noticeText}}</div>

            <div class="section-card">
                <div class="section-head">
                    <h3>➕ Добавить MCP-сервер в /MODULES/MCP</h3>
                    <div class="btn-row">
                        <button class="btn" :class="{'btn-primary': mcpMode === 'json'}" @tap="mcpMode = 'json'">JSON (Claude / Cursor / OpenCode)</button>
                        <button class="btn" :class="{'btn-primary': mcpMode === 'form'}" @tap="mcpMode = 'form'">Поля формы (stdio / HTTP)</button>
                    </div>
                </div>

                <div ~if="mcpMode === 'json'" style="display:flex;flex-direction:column;gap:10px;">
                    <div class="field">
                        <label>Вставьте конфиг <code>mcpServers</code> или <code>mcp</code>:</label>
                        <textarea :value="mcpJsonInput" @input="mcpJsonInput = $event.target.value" placeholder='{"mcpServers": {"filesystem": {"command": "npx", "args": ["-y", "@modelcontextprotocol/server-filesystem", "."]}}}'></textarea>
                    </div>
                    <div class="btn-row">
                        <button class="btn btn-primary" @tap="installMcpFromJson">⚡ Установить в /MODULES/MCP</button>
                    </div>
                </div>

                <div ~if="mcpMode === 'form'" style="display:flex;flex-direction:column;gap:10px;">
                    <div class="form-grid">
                        <div class="field">
                            <label>ID сервера</label>
                            <input type="text" :value="formId" @input="formId = $event.target.value" placeholder="playwright">
                        </div>
                        <div class="field">
                            <label>Название</label>
                            <input type="text" :value="formLabel" @input="formLabel = $event.target.value" placeholder="Playwright MCP">
                        </div>
                        <div class="field">
                            <label>Транспорт</label>
                            <select :value="formTransport" @change="formTransport = $event.target.value">
                                <option value="stdio">Локальный процесс (stdio)</option>
                                <option value="http">Удалённый сервер (HTTP / SSE)</option>
                            </select>
                        </div>
                    </div>
                    <div ~if="formTransport === 'stdio'" class="form-grid">
                        <div class="field">
                            <label>Команда (command)</label>
                            <input type="text" :value="formCommand" @input="formCommand = $event.target.value" placeholder="npx">
                        </div>
                        <div class="field">
                            <label>Аргументы (через пробел)</label>
                            <input type="text" :value="formArgs" @input="formArgs = $event.target.value" placeholder="-y @playwright/mcp@latest">
                        </div>
                    </div>
                    <div ~if="formTransport === 'http'" class="form-grid">
                        <div class="field">
                            <label>URL MCP-сервера</label>
                            <input type="text" :value="formUrl" @input="formUrl = $event.target.value" placeholder="https://example.com/mcp">
                        </div>
                        <div class="field">
                            <label>Токен Authorization (сохранится в #secret)</label>
                            <input type="password" :value="formToken" @input="formToken = $event.target.value" placeholder="Bearer ...">
                        </div>
                    </div>
                    <div class="btn-row">
                        <button class="btn btn-primary" @tap="installMcpFromForm">⚡ Сохранить в /MODULES/MCP</button>
                    </div>
                </div>
            </div>

            <div class="section-card">
                <div class="section-head">
                    <h3>🔌 Установленные MCP-коннекторы ({{mcpServers.length}})</h3>
                </div>
                <div ~if="!mcpServers.length" style="opacity:0.7;font-size:13px;">
                    MCP-серверы ещё не установлены. Выберите шаблон ниже или добавьте конфиг выше.
                </div>
                <div ~if="mcpServers.length" class="cards-grid">
                    <div class="srv-card" ~for="mcpServers">
                        <div class="srv-head">
                            <div>
                                <div class="srv-title">
                                    <span>{{$for.item.label}}</span>
                                    <span class="code-chip">{{$for.item.path}}</span>
                                </div>
                                <div class="srv-sub">{{$for.item.description}}</div>
                            </div>
                            <span class="status-pill" :class="$for.item.enabled ? 'status-on' : 'status-off'">
                                {{$for.item.enabled ? 'Включён' : 'Выключен'}}
                            </span>
                        </div>
                        <div class="cmd-box">
                            {{$for.item.transport === 'http' ? ('HTTP: ' + $for.item.url) : ('STDIO: ' + $for.item.command + ' ' + ($for.item.args || []).join(' '))}}
                        </div>
                        <div class="btn-row">
                            <button class="btn" @tap="openServer($for.item)">⚙ Открыть</button>
                            <button class="btn" @tap="inspectMcp($for.item)">🔍 Проверить tools/list</button>
                            <button class="btn" @tap="toggleMcp($for.item)">{{$for.item.enabled ? '⏸ Выключить' : '▶ Включить'}}</button>
                            <button class="btn btn-danger" @tap="deleteMcp($for.item)">✕ Удалить</button>
                        </div>
                        <div ~if="inspectedTools[$for.item.id]" class="tools-list">
                            <div ~if="inspectedTools[$for.item.id].error" style="color:#dc2626;">Ошибка: {{inspectedTools[$for.item.id].error}}</div>
                            <div ~if="!inspectedTools[$for.item.id].error"><strong>Инструментов ({{inspectedTools[$for.item.id].tools.length}}):</strong></div>
                            <div class="tool-item" ~for="inspectedTools[$for.item.id].tools">
                                <span class="code-chip">{{$for.item.agentToolName}}</span>
                                <div style="opacity:0.8;margin-top:2px;">{{$for.item.description}}</div>
                            </div>
                        </div>
                    </div>
                </div>
            </div>

            <div class="section-card">
                <div class="section-head">
                    <h3>🚀 Популярные шаблоны MCP</h3>
                </div>
                <div class="cards-grid">
                    <div class="srv-card" ~for="presets">
                        <div class="srv-head">
                            <div>
                                <div class="srv-title">{{$for.item.label}}</div>
                                <div class="srv-sub">{{$for.item.description}}</div>
                            </div>
                            <span class="code-chip">{{$for.item.transport}}</span>
                        </div>
                        <div class="cmd-box">
                            {{$for.item.mcp.url ? $for.item.mcp.url : ($for.item.mcp.command + ' ' + ($for.item.mcp.args || []).join(' '))}}
                        </div>
                        <div class="btn-row">
                            <button class="btn btn-primary" @tap="installPreset($for.item)">＋ Установить в /MODULES/MCP/{{$for.item.id}}</button>
                        </div>
                    </div>
                </div>
            </div>
        `,
        props: {
            $item: null,
            mcpMode: 'json',
            mcpServers: { type: Array, default: () => [] },
            presets: { type: Array, default: () => [] },
            inspectedTools: { type: Object, default: () => ({}) },
            noticeText: '',
            noticeError: false,
            mcpJsonInput: '',
            formId: '',
            formLabel: '',
            formTransport: 'stdio',
            formCommand: 'npx',
            formArgs: '',
            formUrl: '',
            formToken: '',
        },
        observers: [function watchItem($item) {
            if ($item) this.reload();
        }],
        attached() {
            this.reload();
        },
        showNotice(text, isError = false) {
            this.noticeText = String(text || '');
            this.noticeError = Boolean(isError);
        },
        async _target() {
            if (this.$item && typeof this.$item.fetch === 'function')
                return this.$item;
            return WORK.get_item('/MODULES');
        },
        async reload() {
            try {
                const target = await this._target();
                const res = await target.fetch('mcp_catalog', {});
                this.mcpServers = Array.isArray(res?.mcpServers) ? res.mcpServers : [];
                this.presets = Array.isArray(res?.presets) ? res.presets : [];
            }
            catch (e) {
                this.showNotice('Ошибка загрузки каталога MCP: ' + (e?.message || e), true);
            }
        },
        async openServer(srv) {
            if (!srv?.path) return;
            try {
                const item = await WORK.get_item(srv.path);
                if (item && typeof window?.execute === 'function')
                    window.execute(item, { view: 'system/mcp' });
            }
            catch (e) {
                this.showNotice(e?.message || String(e), true);
            }
        },
        async installMcpFromJson() {
            if (!String(this.mcpJsonInput || '').trim()) {
                this.showNotice('Вставьте JSON конфигурации MCP', true);
                return;
            }
            try {
                const target = await this._target();
                const res = await target.fetch('mcp_install', { json: this.mcpJsonInput });
                const names = (res?.installed || []).map(x => x.id).join(', ');
                this.mcpJsonInput = '';
                this.showNotice(`MCP-сервер (${names}) установлен в /MODULES/MCP!`);
                await this.reload();
            }
            catch (e) {
                this.showNotice(e?.message || String(e), true);
            }
        },
        async installMcpFromForm() {
            if (!String(this.formId || '').trim()) {
                this.showNotice('Укажите ID MCP-сервера', true);
                return;
            }
            try {
                const target = await this._target();
                const payload = {
                    id: this.formId.trim(),
                    label: (this.formLabel || this.formId).trim(),
                    ...(this.formTransport === 'http'
                        ? { url: this.formUrl.trim(), headers: this.formToken.trim() ? { Authorization: this.formToken.trim() } : undefined }
                        : { command: this.formCommand.trim(), args: this.formArgs.trim() ? this.formArgs.trim().split(/\s+/) : [] }),
                };
                await target.fetch('mcp_install', payload);
                this.formId = '';
                this.formLabel = '';
                this.formArgs = '';
                this.formUrl = '';
                this.formToken = '';
                this.showNotice(`MCP-сервер установлен в /MODULES/MCP/${payload.id}!`);
                await this.reload();
            }
            catch (e) {
                this.showNotice(e?.message || String(e), true);
            }
        },
        async installPreset(preset) {
            try {
                const target = await this._target();
                await target.fetch('mcp_install', {
                    id: preset.id,
                    label: preset.label,
                    description: preset.description,
                    icon: preset.icon,
                    mcp: preset.mcp,
                });
                this.showNotice(`Шаблон «${preset.label}» установлен в /MODULES/MCP/${preset.id}!`);
                await this.reload();
            }
            catch (e) {
                this.showNotice(e?.message || String(e), true);
            }
        },
        async toggleMcp(srv) {
            try {
                const target = await this._target();
                await target.fetch('mcp_toggle', { id: srv.id, enabled: !srv.enabled });
                await this.reload();
            }
            catch (e) {
                this.showNotice(e?.message || String(e), true);
            }
        },
        async deleteMcp(srv) {
            try {
                const target = await this._target();
                await target.fetch('mcp_remove', { id: srv.id });
                this.showNotice(`MCP-сервер ${srv.path} удалён.`);
                await this.reload();
            }
            catch (e) {
                this.showNotice(e?.message || String(e), true);
            }
        },
        async inspectMcp(srv) {
            try {
                this.showNotice(`Запрос tools/list у ${srv.label}...`);
                const target = await this._target();
                const res = await target.fetch('mcp_inspect', { id: srv.id });
                this.inspectedTools = {
                    ...this.inspectedTools,
                    [srv.id]: res?.ok ? { tools: res.tools || [] } : { error: res?.error || 'Ошибка подключения', tools: [] },
                };
                this.showNotice(res?.ok ? `Получено инструментов от ${srv.label}: ${(res.tools || []).length}` : `Ошибка MCP ${srv.label}: ${res?.error}`, !res?.ok);
            }
            catch (e) {
                this.inspectedTools = { ...this.inspectedTools, [srv.id]: { error: e?.message || String(e), tools: [] } };
                this.showNotice(e?.message || String(e), true);
            }
        },
    },
};
