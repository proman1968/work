export default {
    label: 'Инструкция',
    description: 'Особые правила и пожелания для ИИ-помощника в этом разделе',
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
                    padding: 14px 16px;
                    border: 1px solid var(--subtle-border, var(--border-color));
                    border-radius: 10px;
                    background: var(--subtle-background, rgba(128, 128, 128, 0.03));
                }
                .field {
                    @apply --vertical;
                    gap: 6px;
                }
                .field label {
                    font-size: 13px;
                    font-weight: 600;
                    color: var(--content-color);
                }
                .hint {
                    font-size: 12px;
                    color: var(--muted-color);
                    line-height: 1.45;
                }
                textarea.editor {
                    padding: 10px 12px;
                    border: 1px solid var(--control-border-color, var(--border-color));
                    border-radius: 8px;
                    font: inherit;
                    font-size: 13px;
                    line-height: 1.55;
                    background: var(--content-background, #ffffff);
                    color: var(--control-color, inherit);
                    box-sizing: border-box;
                    width: 100%;
                    min-height: 220px;
                    resize: vertical;
                }
                .row {
                    @apply --horizontal;
                    align-items: center;
                    gap: 10px;
                    flex-wrap: wrap;
                }
                .layer {
                    @apply --vertical;
                    gap: 4px;
                    padding: 9px 11px;
                    border-radius: 8px;
                    border: 1px dashed var(--subtle-border, var(--border-color));
                    background: var(--content-background);
                }
                .layer-head {
                    font-size: 12px;
                    font-weight: 700;
                    color: var(--muted-color);
                }
                .layer-body {
                    white-space: pre-wrap;
                    font-size: 12.5px;
                    line-height: 1.45;
                }
                .notice {
                    padding: 9px 12px;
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

            <div class="card" ~if="businessInherited.length">
                <div class="row" style="justify-content:space-between;">
                    <strong>Общие правила сверху ({{businessInherited.length}})</strong>
                    <oda-button :label="showInherited ? 'Скрыть' : 'Показать'" @tap="showInherited = !showInherited"></oda-button>
                </div>
                <div ~if="showInherited" style="display:flex;flex-direction:column;gap:8px;">
                    <div class="layer" ~for="businessInherited">
                        <div class="layer-head">
                            {{$for.item.scopeLabel || $for.item.scope}}
                            <span ~if="$for.item.replace" style="margin-left:6px;opacity:0.8;">(перекрывает предыдущие)</span>
                        </div>
                        <div class="layer-body">{{$for.item.text}}</div>
                    </div>
                </div>
            </div>

            <div class="card">
                <div class="field">
                    <label>Особые правила работы (необязательно)</label>
                    <div class="hint">Если оставить пустым, помощник всё равно знает структуру и возможности этого раздела. Здесь можно написать особые требования и привычки работы простыми словами.</div>
                    <textarea class="editor"
                        placeholder="Например:&#10;• При создании записи всегда проверяй ИНН контрагента&#10;• Перед удалением документа обязательно спрашивай подтверждение&#10;• Если сумма больше 100 000 — предупреждай руководителя"
                        ::value="text"></textarea>
                </div>
                <div class="row" ~if="businessInherited.length || replace" style="justify-content:flex-start;">
                    <label class="row" style="gap:7px;cursor:pointer;">
                        <input type="checkbox" :checked="replace" @change="replace = $event.target.checked">
                        <span>Не применять общие правила сверху — использовать только эту инструкцию</span>
                    </label>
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
        text: '',
        replace: false,
        inherited: [],
        showInherited: false,
        saving: false,
        statusText: '',
        statusError: false,
        _savedSnap: '',
        get businessInherited() {
            return (this.inherited || []).filter(l => !l.isEngine && String(l.text || '').trim());
        },
        _snap() {
            return JSON.stringify({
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
            _watchChanges(text, replace) {
                void text; void replace;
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
                    text: this.text,
                    replace: Boolean(this.replace),
                    preserveMeta: true,
                }));
                this._savedSnap = this._snap();
                this.statusText = 'Настройки помощника сохранены.';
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
