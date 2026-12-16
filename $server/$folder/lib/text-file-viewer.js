/**
 * Универсальный просмотрщик/редактор текстовых файлов на oda-code-editor (Ace).
 * Сохранение — штатной кнопкой формы; режим только чтения — если нет права записи.
 */
if (typeof ODA !== 'undefined' && !customElements.get('oda-text-file-viewer')) {
    ODA({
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
        $item: {
            $def: null,
            set(n) {
                if (!n)
                    return;
                const pathKey = String(n.short || n.path || n.id || '');
                if (this._loadedPath === pathKey && this._loadedRef === n)
                    return;
                this._loadedRef = n;
                this._loadedPath = pathKey;
                this._loadFromItem(n);
            }
        },
        loadedText: '',
        editorMode: 'text',
        loadError: '',
        loading: false,
        canEdit: true,
        dirty: false,
        _loadedRef: null,
        _loadedPath: '',
        _loadedStamp: 0,
        _original: '',
        _currentText: '',
        _loadSeq: 0,
        get isChanged() {
            return Boolean(this.dirty);
        },
        get allowSave() {
            return Boolean(this.canEdit && !this.loading && !this.loadError);
        },
        get body() {
            return this._currentText;
        },
        isDirty() {
            return this.isChanged;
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
        async _readText(item) {
            let raw = await item.load();
            if (raw && typeof raw === 'object') {
                if (typeof raw.text === 'function')
                    raw = await raw.text();
                else if (typeof ArrayBuffer !== 'undefined' && (raw instanceof ArrayBuffer || ArrayBuffer.isView?.(raw)))
                    raw = new TextDecoder().decode(raw);
                else
                    raw = JSON.stringify(raw, undefined, 4);
            }
            return raw == null ? '' : String(raw);
        },
        async _loadFromItem(item) {
            const seq = ++this._loadSeq;
            this.loading = true;
            this.loadError = '';
            try {
                const text = await this._readText(item);
                if (seq !== this._loadSeq)
                    return;
                this._original = text;
                this._currentText = text;
                this._loadedStamp = Number(item?.DATA?.lastModified) || 0;
                this.editorMode = String(item?.DATA?.editorMode || 'text');
                let canWrite = item?.DATA?.canWrite;
                if (canWrite === undefined && typeof item?.fetch === 'function') {
                    try {
                        const res = await item.fetch('can_write');
                        canWrite = res === undefined ? undefined : (res === true || res === 'true' || res?.allowed === true);
                    }
                    catch { canWrite = false; }
                }
                this.canEdit = canWrite === undefined ? true : Boolean(canWrite);
                this.loadedText = text;
                this.dirty = false;
                this.loading = false;
                this._applyEditorText(text);
                this.fire?.('changed', false);
            }
            catch (err) {
                if (seq !== this._loadSeq)
                    return;
                this.loading = false;
                this.loadError = 'Не удалось загрузить файл: ' + String(err?.message || err || '');
            }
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
        async reloadFromDisk() {
            if (!this.$item)
                return;
            await this._loadFromItem(this.$item);
        },
        async _askConflict() {
            const label = this.$item?.DATA?.label || this.$item?.label || this.$item?.id || '';
            const msg = `Файл «${label}» был изменён на диске после открытия. Что сделать?`;
            try {
                if (globalThis.ODA?.createElement && typeof globalThis.WORK?.showDialog === 'function') {
                    const el = ODA.createElement('p', {
                        textContent: msg,
                        style: 'margin: var(--space-l); max-width: min(460px, 90vw); white-space: pre-wrap; line-height: 1.45;',
                    });
                    const res = await WORK.showDialog(el, {
                        TITLE: { label: 'Файл изменён на диске', icon: 'icons:warning' },
                        allowClose: true,
                        OK: null,
                        BUTTONS: [
                            { label: 'Перечитать с диска', icon: 'icons:refresh' },
                            { label: 'Сохранить поверх', icon: 'icons:save', success: true },
                            { label: 'Отмена', icon: 'icons:close', error: true },
                        ],
                    });
                    if (res === 1)
                        return 'reload';
                    if (res === 2)
                        return 'overwrite';
                    return 'cancel';
                }
            }
            catch { /* ниже резервный confirm */ }
            const overwrite = typeof window !== 'undefined' && typeof window.confirm === 'function'
                ? window.confirm(msg + ' Сохранить поверх?')
                : false;
            return overwrite ? 'overwrite' : 'cancel';
        },
        async save() {
            if (!this.canEdit || this.loading || this.loadError)
                return false;
            const value = this._currentText;
            if (value === this._original)
                return true;
            try {
                const fresh = await this.$item.fetch('info');
                const stamp = Number(fresh?.DATA?.lastModified ?? fresh?.lastModified) || 0;
                if (this._loadedStamp && stamp && stamp !== this._loadedStamp) {
                    const action = await this._askConflict();
                    if (action === 'reload') {
                        await this.reloadFromDisk();
                        return false;
                    }
                    if (action !== 'overwrite')
                        return false;
                }
            }
            catch { /* если info не получен — сохраняем как обычно */ }
            await this.$item.save(value);
            this._original = value;
            this._currentText = value;
            this.dirty = false;
            this.$item.isChanged = false;
            try {
                const fresh = await this.$item.fetch('info');
                const stamp = Number(fresh?.DATA?.lastModified ?? fresh?.lastModified) || 0;
                if (stamp)
                    this._loadedStamp = stamp;
            }
            catch { /* ignore */ }
            this.fire?.('changed', false);
            this.$form?.syncFromView?.(this);
            return true;
        },
    });
}
