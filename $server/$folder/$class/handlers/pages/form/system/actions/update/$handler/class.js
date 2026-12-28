/**
 * Универсальное обновление (Update) любого $class из .zip-архива (`<type>-<name>.zip`).
 * Доступен только реальному боссу (USER структуры, без заместителей).
 */
if (!customElements.get('work-class-update-dialog')) {
    ODA({
        is: 'work-class-update-dialog',
        template: /*html*/`
            <style>
                :host {
                    display: flex; flex-direction: column; gap: 12px; padding: 14px 16px;
                    min-width: 380px; max-width: 500px;
                    font-family: var(--font-family, system-ui, sans-serif); font-size: 13px;
                }
                .info { font-size: 12px; color: var(--muted-color); }
                .box {
                    display: flex; flex-direction: column; gap: 6px; padding: 10px 12px;
                    border-radius: 8px; background: var(--subtle-background);
                    border: 1px solid var(--border-color);
                }
                label.opt { display: flex; align-items: center; gap: 8px; cursor: pointer; padding: 2px 0; }
                input[type="password"] {
                    padding: 6px 9px; border-radius: 6px;
                    border: 1px solid var(--border-color); font: inherit;
                }
                .warn { color: var(--warning-color); font-size: 12px; }
                .err { color: var(--error-color); font-size: 12px; }
            </style>
            <div class="info">
                Обновление узла <b>{{targetPath}}</b> ({{targetType}})
            </div>
            <div>
                <input type="file" :accept="archiveAccept" @change="onFilePicked($event)">
            </div>
            <div class="box" ~if="preview">
                <div>Архив: <b>{{preview.type}}</b> — {{preview.label}} <span ~if="preview.version">(v{{preview.version}})</span></div>
                <div class="info">Файлов в архиве: {{preview.filesCount}}</div>
                <div class="warn" ~if="!preview.compatibleForUpdate">
                    Несовместимый тип: ожидается {{targetType}}, в архиве {{preview.type}}.
                </div>
                <div class="warn" ~if="preview.hasHandlers && targetPath !== '/'">
                    Архив содержит серверный код (handlers/) — применить на узлах ниже корня может только босс корня /.
                </div>
                <label class="opt">
                    <input type="checkbox" :checked="applyCode" @change="applyCode = $event.target.checked">
                    <span>Код и структура класса</span>
                </label>
                <label class="opt" ~if="preview.hasChildren">
                    <input type="checkbox" :checked="applyChildren" @change="applyChildren = $event.target.checked">
                    <span>Дочерние узлы</span>
                </label>
                <label class="opt" ~if="preview.hasData">
                    <input type="checkbox" :checked="applyData" @change="applyData = $event.target.checked">
                    <span>Данные (work.db)</span>
                </label>
                <label class="opt" ~if="preview.hasSecrets">
                    <input type="checkbox" :checked="applySecrets" @change="applySecrets = $event.target.checked">
                    <span>Секреты (#system)</span>
                </label>
                <div ~if="preview.hasSecrets && applySecrets" style="display:flex;flex-direction:column;gap:4px;">
                    <label>Пароль от секретов архива:</label>
                    <input type="password" placeholder="Пароль" ::value="secretPassword">
                </div>
                <label class="opt" ~if="preview.hasMemoryLogs">
                    <input type="checkbox" :checked="applyMemoryLogs" @change="applyMemoryLogs = $event.target.checked">
                    <span>Память и логи</span>
                </label>
            </div>
            <div class="err" ~if="error">{{error}}</div>
        `,
        $item: null,
        file: null,
        preview: null,
        applyCode: true,
        applyChildren: true,
        applyData: false,
        applySecrets: false,
        applyMemoryLogs: false,
        secretPassword: '',
        error: '',
        get targetPath() {
            return this.$item?.short || this.$item?.path || '/';
        },
        get targetType() {
            return this.$item?.type || '$class';
        },
        get archiveAccept() {
            return this.targetType ? `.${this.targetType}` : '.zip';
        },
        async onFilePicked(e) {
            this.error = '';
            this.preview = null;
            const file = e?.target?.files?.[0];
            if (!file)
                return;
            this.file = file;
            const fd = new FormData();
            fd.append('file', file, file.name);
            const resp = await fetch(`${encodeURI(this.targetPath)}?inspect_archive`, {
                method: 'POST',
                credentials: 'include',
                body: fd,
            });
            const rawText = await resp.text();
            let res = null;
            try { res = JSON.parse(rawText); } catch { /* тело ошибки — обычный текст */ }
            if (!resp.ok || res?.error || !res) {
                this.error = res?.error || rawText.trim() || `Ошибка чтения архива (${resp.status})`;
                return;
            }
            this.preview = res;
            this.applyChildren = Boolean(res.hasChildren);
            this.applyData = Boolean(res.hasData);
            this.applySecrets = false;
            this.applyMemoryLogs = false;
        },
        async runUpdate() {
            this.error = '';
            if (!this.file || !this.preview) {
                this.error = 'Выберите .zip-архив';
                return false;
            }
            if (!this.preview.compatibleForUpdate) {
                this.error = `Несовместимый тип архива (${this.preview.type})`;
                return false;
            }
            if (this.applySecrets && this.preview.hasSecrets && !String(this.secretPassword || '').trim()) {
                this.error = 'Укажите пароль от секретов архива';
                return false;
            }
            const qs = new URLSearchParams({
                applyCode: String(Boolean(this.applyCode)),
                applyChildren: String(Boolean(this.applyChildren)),
                applyData: String(Boolean(this.applyData)),
                applySecrets: String(Boolean(this.applySecrets)),
                applyMemoryLogs: String(Boolean(this.applyMemoryLogs)),
            });
            if (this.applySecrets)
                qs.set('secretPassword', this.secretPassword);
            const fd = new FormData();
            fd.append('file', this.file, this.file.name);
            const resp = await fetch(`${encodeURI(this.targetPath)}?update_from_archive&${qs.toString()}`, {
                method: 'POST',
                credentials: 'include',
                body: fd,
            });
            const rawText = await resp.text();
            let res = null;
            try { res = JSON.parse(rawText); } catch { /* тело ошибки — обычный текст */ }
            if (!resp.ok || res?.error || !res) {
                this.error = res?.error || rawText.trim() || `Ошибка обновления (${resp.status})`;
                return false;
            }
            this.$item?.reset?.();
            return true;
        },
    });
}

export default {
    icon: 'carbon:upload',
    label: 'Обновить из файла',
    description: 'Обновить класс из файла (<name>.<type>)',
    category: 'Дистрибутив',
    roles: ['BOSS'],
    order: 55,
    async allowUse($context, params) {
        if (!$context)
            return false;
        if (params?.session && typeof $context.is_real_boss === 'function')
            return await $context.is_real_boss(params).catch(() => false);
        return true;
    },
    async execute() {
        const target = await (this.$context || this.$item?.$context || this.$item);
        if (!target)
            return;
        const el = ODA.createComponent('work-class-update-dialog', { $item: target });
        try {
            return await WORK.showDialog(el, {
                allowClose: true,
                TITLE: { label: `Обновление: ${target.DATA?.label || target.label || target.id || ''}`, icon: 'carbon:upload' },
                OK: {
                    label: 'Применить',
                    icon: 'icons:check',
                    tap: async (dlg) => {
                        const ok = await el.runUpdate();
                        if (ok)
                            dlg?.close?.('ok');
                    },
                },
                CANCEL: { label: 'Отмена', icon: 'icons:close' },
            });
        }
        catch (err) {
            if (!(err instanceof WORK.CancelError))
                console.warn('[update]', err);
        }
    },
};
