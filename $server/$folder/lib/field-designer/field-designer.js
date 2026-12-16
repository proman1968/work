/**
 * Редактор выражения поля (XPath-подобный язык WORK) для oda-property-grid:
 * подсветка XQuery (Ace), автодополнение по полям/STATIC/функциям, встроенная проверка синтаксиса.
 */
import { compile } from '../../../../sources/data/expr.js';

ODA({
    is: 'work-expression-input',
    imports: 'oda//block.js, oda//code-editor.js',
    extends: 'oda-block-input',
    template: /*html*/`
        <style>
            :host {
                @apply --vertical;
                gap: 2px;
                min-width: 0;
            }
            .body {
                @apply --vertical;
                gap: 2px;
                min-width: 0;
            }
            oda-code-editor {
                @apply --flex;
                min-height: 2.2em;
                max-height: 10em;
                min-width: 0;
                font-size: var(--font-size-s, 12.5px);
            }
            .expr-error {
                color: var(--error-color, #dc2626);
                font-size: 11.5px;
                line-height: 1.3;
                white-space: pre-wrap;
                overflow-wrap: anywhere;
                padding: 0 4px;
            }
            .expr-hint {
                color: var(--muted-color, #6b7280);
                font-size: 11px;
                line-height: 1.25;
                padding: 0 4px;
            }
        </style>
        <div class="body">
            <oda-code-editor mode="xquery" :read-only="isReadonly || disabled" :show-gutter="false"
                :min-lines="1" :max-lines="8" :wrap="true" :highlight-active-line="false"
                :enable-live-autocompletion="true" :enable-basic-autocompletion="true"
                @change.stop="onEdit($event.detail.value)" @loaded="onLoaded()"></oda-code-editor>
            <div class="expr-error" ~if="error">{{error}}</div>
            <div class="expr-hint" ~if="!error && hint">{{hint}}</div>
        </div>
    `,
    $public: {
        // без $def (как в oda-code-input): пустое — undefined, значение приходит биндингом
        value: {
            $type: String
        }
    },
    attached() {
        this.noHeader = true;
        this._completer = {
            getCompletions: (editor, session, pos, prefix, callback) => {
                if (editor !== this._editor)
                    return callback(null, []);
                const list = Array.isArray(this.field?.suggestions) ? this.field.suggestions : [];
                callback(null, list.map(s => ({
                    value: s.value,
                    caption: s.caption || s.value,
                    meta: s.meta || '',
                    score: 1000,
                })));
            },
        };
        try {
            const tools = globalThis.ace?.require?.('ace/ext/language_tools');
            tools?.addCompleter?.(this._completer);
        }
        catch { /* без Ace автодополнение не критично */ }
    },
    get hint() {
        return this.field?.hint || 'Поля: @id, @структура/@поле, STATIC/@свойство, ../@поле; функции sum(), round(), if … then … else …';
    },
    get error() {
        const src = String(this.value ?? '').trim();
        if (!src)
            return '';
        try {
            compile(src);
            return '';
        }
        catch (e) {
            return String(e?.message || e);
        }
    },
    get validationErrors() {
        const err = this.error;
        return err ? [err] : [];
    },
    get summary() {
        const v = String(this.value ?? '').trim();
        return v.length > 80 ? v.slice(0, 80) + '…' : v;
    },
    onEdit(value) {
        if (value && typeof value === 'object' && 'detail' in value)
            value = value.detail?.value ?? '';
        this.value = String(value ?? '');
    },
    onLoaded() {
        this._editorEl = this.$('oda-code-editor');
        this._editor = this._editorEl?.editor;
        this.sync();
    },
    sync() {
        const ed = this._editor;
        if (!ed)
            return;
        const next = String(this.value ?? '');
        if (ed.getValue() !== next)
            ed.setValue(next, -1);
    },
    $observers: {
        _sync(value) {
            void value;
            this.sync();
        }
    }
});
