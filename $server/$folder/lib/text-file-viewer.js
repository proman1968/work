/**
 * Универсальный просмотрщик/редактор текстовых файлов на oda-code-editor (Ace).
 * Сохранение — штатной кнопкой формы; режим только чтения — если нет права записи.
 */
import { applyTextFileState } from './text-file-state.js';
if (typeof ODA !== 'undefined' && !customElements.get('oda-text-file-viewer')) {
    const textFileViewer = {
        is: 'oda-text-file-viewer',
        imports: 'oda//code-editor.js',
        template: /* html */`
            <style>
                :host {
                    display: flex;
                    flex-direction: column;
                    flex: 1 1 auto;
                    min-width: 0;
                    min-height: 0;
                    overflow: hidden;
                }
                oda-code-editor {
                    flex: 1 1 auto;
                    min-height: 0;
                    height: 100%;
                }
                .state {
                    flex: 1 1 auto;
                    padding: 24px;
                    color: var(--content-color, #0f172a);
                    white-space: pre-wrap;
                }
            </style>
            <oda-code-editor ~if="!loadError" :src="loadedText" :mode="editorMode" :read-only="!canEdit" @change="_onEditorChange"></oda-code-editor>
            <div class="state" ~if="loadError">{{loadError}}</div>
        `,
        loadedText: '',
        editorMode: 'text',
        canEdit: true,
        dirty: false,
        _currentText: '',
        _computeChanged() {
            return this.dirty;
        },
        get body() {
            return this._currentText;
        },
        _applyEditorText(text) {
            const ed = this.$?.('oda-code-editor');
            if (!ed)
                return;
            if (ed.editor) {
                if (ed.editor.getValue() !== text)
                    ed.setValue(text);
            }
            else {
                ed.src = text;
            }
        },
        _applyLoadedText(item, text) {
            this.editorMode = String(item?.DATA?.editorMode || 'text');
            this._currentText = text;
            this.loadedText = text;
            this.dirty = false;
            this._applyEditorText(text);
        },
        _saveValue() {
            return this._currentText;
        },
        _applySavedValue(value) {
            this._currentText = value;
            this.dirty = false;
            if (this.$item)
                this.$item.isChanged = false;
        },
        _afterSave() {
            this.$form?.syncFromView?.(this);
        },
        _onEditorChange(e) {
            const next = e?.detail?.value ?? e?.detail ?? '';
            const text = typeof next === 'string' ? next : String(next ?? '');
            this._currentText = text;
            const changed = text !== this._original;
            if (this.dirty !== changed) {
                this.dirty = changed;
                if (this.$item)
                    this.$item.isChanged = changed;
                this.fire?.('changed', changed);
            }
        },
    };
    // На сервере импорты стабятся: applyTextFileState может быть undefined —
    // клиентское состояние текстового файла применяем только при живом импорте.
    if (typeof applyTextFileState === 'function')
        applyTextFileState(textFileViewer);
    ODA(textFileViewer);
}
