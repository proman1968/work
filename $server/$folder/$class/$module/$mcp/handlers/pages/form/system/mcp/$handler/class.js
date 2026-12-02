export default {
    label: 'MCP и инструменты',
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
                .head { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
                .title { display: flex; align-items: center; gap: 10px; }
                h2 { margin: 0; font-size: 18px; font-weight: 700; }
                .sub { font-size: 13px; opacity: 0.75; margin-top: 2px; }
                .card {
                    border: 1px solid var(--border-color, rgba(128,128,128,0.22));
                    border-radius: 12px; padding: 16px; display: flex; flex-direction: column; gap: 10px;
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
                .btn-row { display: flex; gap: 8px; flex-wrap: wrap; }
                .btn {
                    border: 1px solid var(--border-color, rgba(128,128,128,0.3));
                    background: var(--content-background, transparent); color: inherit;
                    padding: 7px 14px; border-radius: 8px; font-size: 13px; font-weight: 500; cursor: pointer;
                }
                .btn-primary { background: var(--accent-color, #2563eb); color: #fff; border-color: transparent; }
                .notice { padding: 10px 14px; border-radius: 10px; font-size: 13px; background: rgba(16,185,129,0.12); color: #047857; }
                .notice[error] { background: rgba(239,68,68,0.12); color: #b91c1c; }
                .tool { padding: 8px 10px; border-radius: 8px; background: rgba(128,128,128,0.06); display: flex; flex-direction: column; gap: 3px; }
                .tool-desc { font-size: 12px; opacity: 0.8; }
            </style>

            <div class="head">
                <div class="title">
                    <oda-icon icon="carbon:plug" icon-size="24"></oda-icon>
                    <div>
                        <h2>{{$item?.label || $item?.id || 'MCP-коннектор'}}</h2>
                        <div class="sub">{{description || $item?.path}}</div>
                    </div>
                </div>
                <div class="btn-row">
                    <button class="btn btn-primary" :disabled="busy" @tap="inspect">{{busy ? 'Проверка...' : '🔍 Проверить tools/list'}}</button>
                </div>
            </div>

            <div ~if="noticeText" class="notice" :error="noticeError">{{noticeText}}</div>

            <div class="card">
                <strong>Параметры подключения</strong>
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
            description: '',
            mcpCfg: { type: Object, default: () => ({}) },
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
            }
            catch { /* ignore */ }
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
