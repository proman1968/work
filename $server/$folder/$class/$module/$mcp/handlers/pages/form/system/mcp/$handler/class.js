export default {
    label: 'MCP и инструменты',
    description: 'Параметры подключения MCP-коннектора, используемые секреты и список инструментов',
    icon: 'carbon:plug',
    order: 5,
    tag: 'work-mcp-connector',
    component: {
        imports: 'oda//icon',
        template: /* html */`
            <style>
                :host {
                    display: flex; flex-direction: column; flex: 1; min-height: 0; overflow: auto;
                    padding: 20px 24px 32px; box-sizing: border-box; gap: 16px;
                    font-family: var(--font-family, system-ui, -apple-system, sans-serif);
                    color: var(--content-color, #1f2937);
                }
                .card {
                    border: 1px solid var(--border-color, rgba(128,128,128,0.22));
                    border-radius: 12px; padding: 16px; display: flex; flex-direction: column; gap: 12px;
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
                .form-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 12px; }
                .field { display: flex; flex-direction: column; gap: 4px; }
                .field label { font-size: 12px; font-weight: 600; opacity: 0.88; }
                .req { color: #dc2626; margin-left: 3px; }
                .field input {
                    font: inherit; font-size: 13px; padding: 8px 10px; border-radius: 8px;
                    border: 1px solid var(--border-color, rgba(128,128,128,0.3));
                    background: var(--content-background, #fff); color: inherit; box-sizing: border-box;
                }
                .hint { font-size: 12px; opacity: 0.72; line-height: 1.4; }
                .btn-row { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
                .btn {
                    border: 1px solid var(--border-color, rgba(128,128,128,0.3));
                    background: var(--content-background, transparent); color: inherit;
                    padding: 7px 14px; border-radius: 8px; font-size: 13px; font-weight: 500; cursor: pointer;
                }
                .btn:disabled { opacity: 0.5; cursor: default; }
                .btn-primary { background: var(--accent-color, #2563eb); color: #fff; border-color: transparent; }
            </style>

            <div ~if="noticeText" class="notice" :error="noticeError">{{noticeText}}</div>

            <div class="card" ~if="connForm.hasForm">
                <strong>{{connForm.title || 'Настройка подключения'}}</strong>
                <div class="hint" ~if="connForm.note">{{connForm.note}}</div>
                <div class="form-grid">
                    <div class="field" ~for="connForm.fields">
                        <label>{{$for.item.label}}<span class="req" ~if="$for.item.required">*</span></label>
                        <input
                            :type="$for.item.type === 'password' ? 'password' : 'text'"
                            :value="formValues[$for.item.id] ?? ''"
                            :placeholder="fieldPlaceholder($for.item)"
                            @input="setField($for.item.id, $event.target.value)">
                        <div class="hint" ~if="$for.item.hint">{{$for.item.hint}}</div>
                    </div>
                </div>
                <div class="btn-row">
                    <button class="btn btn-primary" :disabled="busy || saving" @tap="saveConnection()">
                        {{saving ? 'Сохранение…' : 'Сохранить и проверить'}}
                    </button>
                    <button class="btn" :disabled="busy || saving" @tap="testConnection()">Проверить подключение</button>
                    <span class="hint">Секрет: <code>#secret/{{connForm.secretFile}}</code></span>
                </div>
            </div>

            <div class="card">
                <strong>Параметры транспорта MCP</strong>
                <div class="code-box">{{transportLine}}</div>
                <div ~if="secretKeys.length" style="font-size:12px;opacity:0.85;">
                    Секреты (хранятся в <code>#secret/</code>):
                    <span class="chip" ~for="secretKeys" style="margin-right:4px;">{{$for.item}}</span>
                </div>
            </div>

            <div class="card">
                <strong>Инструменты MCP ({{tools.length}})</strong>
                <div ~if="!tools.length && !busy" style="font-size:13px;opacity:0.7;">
                    Нажмите «Проверить tools/list», чтобы получить актуальный список инструментов этого MCP-сервера.
                </div>
                <div class="tool" ~for="tools">
                    <div><span class="chip">{{$for.item.agentToolName || $for.item.name}}</span></div>
                    <div class="tool-desc">{{$for.item.description}}</div>
                </div>
            </div>
        `,
        props: {
            $item: null,
            busy: false,
            saving: false,
            description: '',
            mcpCfg: { type: Object, default: () => ({}) },
            connForm: { type: Object, default: () => ({ hasForm: false, fields: [] }) },
            formValues: { type: Object, default: () => ({}) },
            tools: { type: Array, default: () => [] },
            noticeText: '',
            noticeError: false,
        },
        observers: [function onItem($item) {
            if ($item) this.loadCfg();
        }],
        attached() {
            this.loadCfg();
        },
        get headerTitle() {
            return this.$item?.label || this.$item?.id || 'MCP-коннектор';
        },
        get headerDescription() {
            return this.description || this.$item?.path || 'Параметры подключения MCP-коннектора и список инструментов';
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
            const c = this.mcpCfg || {};
            if (c.url) return 'HTTP: ' + c.url;
            if (c.command) return 'STDIO: ' + c.command + ' ' + (Array.isArray(c.args) ? c.args.join(' ') : '');
            return 'Подключение не задано (откройте class.js)';
        },
        get secretKeys() {
            const c = this.mcpCfg || {};
            const out = [];
            for (const bag of [c.env, c.headers]) {
                if (!bag || typeof bag !== 'object') continue;
                for (const [k, v] of Object.entries(bag)) {
                    if (/^secret\??:/i.test(String(v || '')))
                        out.push(`${k} → ${v}`);
                }
            }
            return out;
        },
        fieldPlaceholder(f) {
            if (f.type === 'password' && f.hasValue)
                return '•••••• (сохранено; оставьте пустым, чтобы не менять)';
            return f.placeholder || '';
        },
        setField(id, val) {
            this.formValues = { ...this.formValues, [id]: val };
        },
        async loadCfg() {
            try {
                const d = this.$item?.DATA || {};
                this.description = d.description || '';
                this.mcpCfg = d.mcp || {};
                if (!d.mcp && typeof this.$item?.import === 'function') {
                    const m = await this.$item.import().catch(() => null);
                    if (m) {
                        this.description = m.description || this.description;
                        this.mcpCfg = m.mcp || {};
                    }
                }
                const form = await this.$item?.fetch?.('mcp_connection_get', {}).catch(() => null);
                if (form?.hasForm) {
                    this.connForm = form;
                    const vals = {};
                    for (const f of form.fields || [])
                        vals[f.id] = f.type === 'password' ? '' : String(f.value || '');
                    this.formValues = vals;
                }
                else {
                    this.connForm = { hasForm: false, fields: [] };
                }
            }
            catch { /* ignore */ }
        },
        async saveConnection() {
            if (!this.$item || this.saving) return;
            for (const f of this.connForm?.fields || []) {
                const v = String(this.formValues?.[f.id] ?? '').trim();
                if (f.required && !v && !(f.type === 'password' && f.hasValue)) {
                    this.noticeError = true;
                    this.noticeText = `Заполните обязательное поле «${f.label}»`;
                    return;
                }
            }
            this.saving = true;
            this.noticeText = '';
            this.noticeError = false;
            try {
                const res = await this.$item.fetch('mcp_connection_save', {}, JSON.stringify({ values: this.formValues }));
                if (!res?.ok) {
                    this.noticeError = true;
                    this.noticeText = res?.error || 'Не удалось сохранить параметры подключения';
                    return;
                }
                await this.loadCfg();
                if (res.test && !res.test.ok) {
                    this.noticeError = true;
                    this.noticeText = 'Параметры сохранены, но проверка подключения не прошла: ' + (res.test.error || 'ошибка');
                    return;
                }
                this.noticeError = false;
                this.noticeText = res.test?.message || 'Параметры подключения сохранены.';
                await this.inspect();
            }
            catch (e) {
                this.noticeError = true;
                this.noticeText = e?.message || String(e);
            }
            finally {
                this.saving = false;
            }
        },
        async testConnection() {
            if (!this.$item || this.busy) return;
            this.busy = true;
            this.noticeText = '';
            this.noticeError = false;
            try {
                const res = await this.$item.fetch('mcp_connection_test', { place: this.$item.path });
                if (res?.ok) {
                    if (Array.isArray(res.tools))
                        this.tools = res.tools;
                    this.noticeText = res.message || `Подключение успешно. Получено инструментов: ${(this.tools || []).length}.`;
                }
                else {
                    this.noticeError = true;
                    this.noticeText = res?.error || 'Проверка подключения не удалась';
                }
            }
            catch (e) {
                this.noticeError = true;
                this.noticeText = e?.message || String(e);
            }
            finally {
                this.busy = false;
            }
        },
        async inspect() {
            if (!this.$item || this.busy) return;
            this.busy = true;
            this.noticeText = '';
            this.noticeError = false;
            try {
                const res = await this.$item.fetch('mcp_inspect', { place: this.$item.path });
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
            }
        },
    },
};
