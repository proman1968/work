/**
 * Общее состояние текстового файла для oda-text-file-viewer и oda-md-viewer:
 * чтение, проверка права записи can_write, конфликт на диске, сохранение.
 * Компонент задаёт хуки _computeChanged, _applyLoadedText, _saveValue, _applySavedValue, _afterSave.
 */
function itemDescriptor() {
    return {
        configurable: true,
        enumerable: true,
        writable: true,
        value: {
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
        }
    };
}

const textFileState = {
    loading: false,
    loadError: '',
    _original: '',
    _loadedStamp: 0,
    _loadedRef: null,
    _loadedPath: '',
    _loadSeq: 0,
    get allowSave() {
        return Boolean(this.canEdit && !this.loading && !this.loadError);
    },
    get isChanged() {
        return Boolean(this._computeChanged?.());
    },
    isDirty() {
        return this.isChanged;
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
            let canWrite = item?.DATA?.canWrite;
            if (canWrite === undefined && typeof item?.fetch === 'function') {
                try {
                    const res = await item.fetch('can_write');
                    canWrite = res === undefined ? undefined : (res === true || res === 'true' || res?.allowed === true);
                }
                catch { canWrite = false; }
            }
            if (seq !== this._loadSeq)
                return;
            this._original = text;
            this._loadedStamp = Number(item?.DATA?.lastModified) || 0;
            this.canEdit = canWrite === undefined ? true : Boolean(canWrite);
            this._applyLoadedText(item, text);
            this.loading = false;
            this.fire?.('changed', false);
        }
        catch (err) {
            if (seq !== this._loadSeq)
                return;
            this.loading = false;
            this.loadError = 'Не удалось загрузить файл: ' + String(err?.message || err || '');
            this.canEdit = false;
            this.fire?.('changed', false);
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
                const el = globalThis.ODA.createElement('p', {
                    textContent: msg,
                    style: 'margin: var(--space-l); max-width: min(460px, 90vw); white-space: pre-wrap; line-height: 1.45;',
                });
                const res = await globalThis.WORK.showDialog(el, {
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
        const value = this._saveValue();
        if (value === this._original)
            return true;
        try {
            const fresh = await this.$item.fetch?.('info');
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
        this._applySavedValue(value);
        try {
            const fresh = await this.$item.fetch?.('info');
            const stamp = Number(fresh?.DATA?.lastModified ?? fresh?.lastModified) || 0;
            if (stamp)
                this._loadedStamp = stamp;
        }
        catch { /* ignore */ }
        this.fire?.('changed', false);
        this._afterSave?.(value);
        return true;
    }
};

export function applyTextFileState(target) {
    const descriptors = Object.getOwnPropertyDescriptors(textFileState);
    descriptors.$item = itemDescriptor();
    Object.defineProperties(target, descriptors);
    return target;
}
