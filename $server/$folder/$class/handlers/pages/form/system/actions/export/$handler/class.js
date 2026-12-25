/**
 * Универсальный экспорт любого $class (и потомков) в .zip-архив `<type>-<name>.zip`.
 * Доступен только реальному боссу (USER структуры, без заместителей).
 */
if (!customElements.get('work-class-export-dialog')) {
    ODA({
        is: 'work-class-export-dialog',
        template: /*html*/`
            <style>
                :host {
                    display: flex; flex-direction: column; gap: 12px; padding: 14px 16px;
                    min-width: 360px; max-width: 480px;
                    font-family: var(--font-family, system-ui, sans-serif); font-size: 13px;
                }
                .info { font-size: 12px; color: var(--muted-color, #6b7280); }
                label.opt {
                    display: flex; align-items: center; gap: 8px; cursor: pointer;
                    padding: 4px 0; user-select: none;
                }
                .pwd-box {
                    display: flex; flex-direction: column; gap: 6px;
                    padding: 10px 12px; border-radius: 8px;
                    background: var(--subtle-background, rgba(128,128,128,0.06));
                    border: 1px solid var(--border-color, rgba(128,128,128,0.2));
                }
                .pwd-box input {
                    padding: 6px 9px; border-radius: 6px;
                    border: 1px solid var(--border-color, #d1d5db);
                    font: inherit; background: var(--content-background, #fff);
                }
                .err { color: #dc2626; font-size: 12px; }
            </style>
            <div class="info">
                Узел: <b>{{targetPath}}</b> ({{targetType}}) → файл <code>{{archiveFilename}}</code>
            </div>
            <label class="opt">
                <input type="checkbox" checked disabled>
                <span>Код и структура класса (<code>class.js</code>, <code>readme.md</code>, <code>handlers/</code>, <code>ai/</code>)</span>
            </label>
            <label class="opt">
                <input type="checkbox" :checked="includeChildren" @change="includeChildren = $event.target.checked">
                <span>Дочерние узлы</span>
            </label>
            <label class="opt">
                <input type="checkbox" :checked="includeData" @change="includeData = $event.target.checked">
                <span>Данные (<code>work.db</code>)</span>
            </label>
            <label class="opt">
                <input type="checkbox" :checked="includeSecrets" @change="includeSecrets = $event.target.checked">
                <span>Секреты (<code>#system</code>, с шифрованием паролем)</span>
            </label>
            <div class="pwd-box" ~if="includeSecrets">
                <label>Пароль для шифрования секретов в архиве:</label>
                <input type="password" placeholder="Введите надёжный пароль" ::value="secretPassword">
            </div>
            <label class="opt">
                <input type="checkbox" :checked="includeMemoryLogs" @change="includeMemoryLogs = $event.target.checked">
                <span>Память и логи (<code>ai/memory.md</code>, <code>logs/</code>)</span>
            </label>
            <div class="err" ~if="error">{{error}}</div>
        `,
        $item: null,
        includeChildren: true,
        includeData: false,
        includeSecrets: false,
        includeMemoryLogs: false,
        secretPassword: '',
        error: '',
        get targetPath() {
            return this.$item?.short || this.$item?.path || '/';
        },
        get targetType() {
            return this.$item?.type || '$class';
        },
        get archiveFilename() {
            return `${this.$item?.id || 'export'}.${this.targetType}`;
        },
        attached() {
            this.includeData = Boolean(this.$item?.DATA?.db || this.$item?.DATA?.isProject);
        },
        async runExport() {
            this.error = '';
            if (this.includeSecrets && !String(this.secretPassword || '').trim()) {
                this.error = 'Для экспорта с секретами укажите пароль';
                return false;
            }
            const shortPath = this.$item?.short || this.$item?.path;
            if (!shortPath)
                return false;
            const qs = new URLSearchParams({
                includeChildren: String(Boolean(this.includeChildren)),
                includeData: String(Boolean(this.includeData)),
                includeSecrets: String(Boolean(this.includeSecrets)),
                includeMemoryLogs: String(Boolean(this.includeMemoryLogs)),
            });
            if (this.includeSecrets)
                qs.set('secretPassword', this.secretPassword);
            const url = `${encodeURI(shortPath)}?export_class&${qs.toString()}`;
            const resp = await fetch(url, { credentials: 'include' });
            if (!resp.ok) {
                const txt = await resp.text().catch(() => '');
                this.error = txt || `Ошибка экспорта (${resp.status})`;
                return false;
            }
            const blob = await resp.blob();
            const a = document.createElement('a');
            a.href = URL.createObjectURL(blob);
            a.download = this.archiveFilename;
            document.body.appendChild(a);
            a.click();
            a.remove();
            setTimeout(() => URL.revokeObjectURL(a.href), 5000);
            return true;
        },
    });
}

export default {
    icon: 'carbon:export',
    label: 'Сохранить в файл',
    description: 'Выгрузить класс в файл (<name>.<type>)',
    category: 'Дистрибутив',
    roles: ['BOSS'],
    order: 50,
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
        const el = ODA.createComponent('work-class-export-dialog', { $item: target });
        try {
            return await WORK.showDialog(el, {
                allowClose: true,
                TITLE: { label: `Экспорт: ${target.DATA?.label || target.label || target.id || ''}`, icon: 'carbon:export' },
                OK: {
                    label: 'Экспортировать',
                    icon: 'carbon:download',
                    tap: async (dlg) => {
                        const ok = await el.runExport();
                        if (ok)
                            dlg?.close?.('ok');
                    },
                },
                CANCEL: { label: 'Отмена', icon: 'icons:close' },
            });
        }
        catch (err) {
            if (!(err instanceof WORK.CancelError))
                console.warn('[export]', err);
        }
    },
};
