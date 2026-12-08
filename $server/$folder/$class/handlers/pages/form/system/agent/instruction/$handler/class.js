export default {
    label: 'Инструкция',
    description: 'Системная инструкция и профиль эксперта узла (ai/AGENT.md) с просмотром унаследованных слоёв',
    icon: 'carbon:document-preliminary',
    order: 10,
    allowSave: true,
    tag: 'work-agent-instruction',
    component: {
        imports: 'oda//icon, oda//button',
        template: /* html */`
            <style>
                :host {
                    @apply --vertical;
                    @apply --flex;
                    padding: 14px 18px;
                    gap: 12px;
                    overflow-y: auto;
                    background: var(--content-background);
                    color: var(--content-color);
                    font-size: 13px;
                    box-sizing: border-box;
                }
                .card {
                    @apply --vertical;
                    gap: 10px;
                    padding: 12px 14px;
                    border: 1px solid var(--subtle-border, var(--border-color));
                    border-radius: 10px;
                    background: var(--subtle-background, rgba(128, 128, 128, 0.03));
                }
                .grid {
                    display: grid;
                    grid-template-columns: repeat(auto-fit, minmax(210px, 1fr));
                    gap: 10px;
                }
                .field {
                    @apply --vertical;
                    gap: 4px;
                }
                .field label {
                    font-size: 12px;
                    font-weight: 600;
                    color: var(--muted-color);
                }
                input[type="text"], input[type="number"], select, textarea {
                    padding: 6px 9px;
                    border: 1px solid var(--control-border-color, var(--border-color));
                    border-radius: 7px;
                    font: inherit;
                    font-size: 13px;
                    background: var(--content-background, #ffffff);
                    color: var(--control-color, inherit);
                    box-sizing: border-box;
                    width: 100%;
                }
                textarea.editor {
                    min-height: 220px;
                    font-family: ui-monospace, monospace;
                    font-size: 12.5px;
                    line-height: 1.5;
                    resize: vertical;
                }
                .row {
                    @apply --horizontal;
                    align-items: center;
                    gap: 10px;
                    flex-wrap: wrap;
                }
                .layer {
                    padding: 8px 10px;
                    border-radius: 8px;
                    border: 1px dashed var(--subtle-border, var(--border-color));
                    background: var(--content-background, #ffffff);
                    display: flex;
                    flex-direction: column;
                    gap: 4px;
                }
                .layer-head {
                    font-size: 12px;
                    font-weight: 700;
                    color: var(--accent-color, #2563eb);
                }
                .layer-body {
                    white-space: pre-wrap;
                    font-size: 12px;
                    line-height: 1.45;
                    color: var(--muted-color);
                    max-height: 140px;
                    overflow: auto;
                }
                .notice {
                    padding: 8px 12px;
                    border-radius: 8px;
                    font-size: 12.5px;
                    background: rgba(16, 185, 129, 0.12);
                    color: #047857;
                }
                .notice[error] {
                    background: rgba(239, 68, 68, 0.12);
                    color: #b91c1c;
                }
            </style>

            <div ~if="statusText" class="notice" :error="statusError">{{statusText}}</div>

            <div class="card" ~if="inherited.length">
                <div class="row" style="justify-content:space-between;">
                    <strong>Унаследованные слои (только чтение, {{inherited.length}})</strong>
                    <oda-button :label="showInherited ? 'Скрыть' : 'Показать слои'" @tap="showInherited = !showInherited"></oda-button>
                </div>
                <div ~if="showInherited" style="display:flex;flex-direction:column;gap:8px;">
                    <div class="layer" ~for="inherited">
                        <div class="layer-head">
                            {{$for.item.scope}}
                            <span ~if="$for.item.replace" style="margin-left:6px;opacity:0.8;">(replace: true)</span>
                        </div>
                        <div ~if="$for.item.meta?.description" style="font-size:12px;font-weight:600;">{{$for.item.meta.description}}</div>
                        <div class="layer-body">{{$for.item.text}}</div>
                    </div>
                </div>
            </div>

            <div class="card">
                <strong>Собственный профиль эксперта (<code>ai/AGENT.md</code>)</strong>
                <div class="grid">
                    <div class="field">
                        <label>Имя эксперта (name)</label>
                        <input type="text" placeholder="например: 1c-expert" ::value="name">
                    </div>
                    <div class="field">
                        <label>Модель (необязательно)</label>
                        <input type="text" placeholder="Путь модели (необязательно)" ::value="model">
                    </div>
                    <div class="field">
                        <label>Уровень рассуждений (effort)</label>
                        <select ::value="effort">
                            <option value="">По умолчанию</option>
                            <option value="off">off</option>
                            <option value="low">low</option>
                            <option value="medium">medium</option>
                            <option value="high">high</option>
                        </select>
                    </div>
                    <div class="field">
                        <label>Лимит ходов (maxTurns)</label>
                        <input type="number" min="1" max="200" placeholder="25" ::value="maxTurns">
                    </div>
                </div>
                <div class="field">
                    <label>Краткая визитка для оркестратора (description)</label>
                    <input type="text" placeholder="Когда обращаться к этому эксперту через ask_agent…" ::value="description">
                </div>
                <div class="field">
                    <label>Разрешённые инструменты (tools — необязательно: *, readonly или список через запятую)</label>
                    <input type="text" placeholder="* (все доступные в точке)" ::value="tools">
                </div>
                <div class="field">
                    <label>Текст инструкции (Markdown)</label>
                    <textarea class="editor" placeholder="Опишите роль, правила работы, контракты и ограничения эксперта этого класса или модуля…" ::value="text"></textarea>
                </div>
                <div class="row" style="justify-content:space-between;">
                    <label class="row" style="gap:6px;cursor:pointer;">
                        <input type="checkbox" :checked="replace" @change="replace = $event.target.checked">
                        <span>Заменить унаследованные инструкции сверху (<code>replace: true</code>)</span>
                    </label>
                    <oda-button icon="icons:check" info-invert :disabled="saving" :label="saving ? 'Сохранение…' : 'Сохранить AGENT.md'" @tap="save()"></oda-button>
                </div>
            </div>
        `,
        $item: {
            $def: null,
            set(n) {
                if (n) this.reload();
            },
        },
        $form: null,
        allowSave: true,
        name: '',
        description: '',
        model: '',
        effort: '',
        maxTurns: '',
        tools: '',
        text: '',
        replace: false,
        inherited: [],
        showInherited: false,
        saving: false,
        statusText: '',
        statusError: false,
        _savedSnap: '',
        _snap() {
            return JSON.stringify({
                name: String(this.name || ''),
                description: String(this.description || ''),
                model: String(this.model || ''),
                effort: String(this.effort || ''),
                maxTurns: String(this.maxTurns || ''),
                tools: String(this.tools || ''),
                text: String(this.text || ''),
                replace: Boolean(this.replace),
            });
        },
        get isChanged() {
            return Boolean(this._savedSnap) && this._snap() !== this._savedSnap;
        },
        isDirty() {
            return this.isChanged;
        },
        $observers: {
            _watchChanges(name, description, model, effort, maxTurns, tools, text, replace) {
                void name; void description; void model; void effort; void maxTurns; void tools; void text; void replace;
                this.$form?.syncFromView?.(this);
            },
        },
        attached() {
            if (this.$item) this.reload();
        },
        async reload() {
            if (!this.$item?.fetch) return;
            this.statusText = '';
            this.statusError = false;
            try {
                const res = await this.$item.fetch('agent_system_get');
                this.name = String(res?.name || '');
                this.description = String(res?.description || '');
                this.model = String(res?.model || '');
                this.effort = String(res?.effort || '');
                this.maxTurns = res?.maxTurns ? String(res.maxTurns) : '';
                this.tools = String(res?.tools || '');
                this.text = String(res?.text || '');
                this.replace = Boolean(res?.replace);
                this.inherited = Array.isArray(res?.inherited) ? res.inherited : [];
                this._savedSnap = this._snap();
                this.$form?.syncFromView?.(this);
            }
            catch (e) {
                this.statusError = true;
                this.statusText = String(e?.message || e);
            }
        },
        async save() {
            if (!this.$item?.fetch || this.saving) return;
            this.saving = true;
            this.statusText = '';
            this.statusError = false;
            try {
                await this.$item.fetch('agent_system_save', {}, JSON.stringify({
                    name: this.name,
                    description: this.description,
                    model: this.model,
                    effort: this.effort,
                    maxTurns: this.maxTurns ? Number(this.maxTurns) : undefined,
                    tools: this.tools,
                    text: this.text,
                    replace: Boolean(this.replace),
                }));
                this._savedSnap = this._snap();
                this.statusText = 'Инструкция ai/AGENT.md сохранена.';
                this.$form?.syncFromView?.(this);
            }
            catch (e) {
                this.statusError = true;
                this.statusText = String(e?.message || e);
            }
            finally {
                this.saving = false;
            }
        },
    },
};
