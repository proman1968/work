/**
 * Аккуратное удаление текущего элемента (`form/system/actions/delete`).
 * Наследуется от `$folder` на `$file` и `$class`.
 *
 * Защита:
 *  - недоступно для корня `/`, метапапок (`$...`, `#...`), системных корневых контейнеров и корневого `USER`;
 *  - требует подтверждения вводом имени или подписи узла.
 */

const deleteDialogDef = typeof ODA === 'function' ? ODA({
    is: 'work-delete-confirm-dialog',
    imports: '/oda//icon.js',
    template: /* html */`
        <style>
            :host {
                @apply --vertical;
                gap: 10px;
                padding: 12px 16px 14px;
                min-width: min(400px, 86vw);
                max-width: min(500px, 92vw);
                box-sizing: border-box;
                font-size: 13px;
                color: var(--content-color);
            }
            .warn-box {
                @apply --horizontal;
                align-items: flex-start;
                gap: 10px;
                padding: 10px 12px;
                border-radius: 8px;
                background: color-mix(in oklch, var(--error-color, #dc2626) 10%, transparent);
                border: 1px solid color-mix(in oklch, var(--error-color, #dc2626) 35%, transparent);
                color: var(--content-color);
                line-height: 1.45;
            }
            .warn-box oda-icon { color: var(--error-color, #dc2626); flex: none; margin-top: 2px; }
            .meta { font-size: 12px; color: var(--muted-color); }
            fieldset {
                @apply --horizontal;
                align-items: center;
                margin: 0;
                padding: 4px 10px 6px;
                border: 1px solid var(--subtle-border, var(--border-color));
                border-radius: 8px;
            }
            fieldset:focus-within { border-color: var(--error-color, #dc2626); }
            legend { font-size: 11.5px; padding: 0 5px; color: var(--muted-color); }
            input {
                @apply --flex;
                width: 100%;
                min-width: 0;
                border: none;
                outline: none;
                background: transparent;
                color: inherit;
                font: inherit;
                padding: 4px 0;
            }
            .err { font-size: 12px; color: var(--error-color, #dc2626); }
        </style>
        <div class="warn-box">
            <oda-icon icon="icons:warning" icon-size="20"></oda-icon>
            <div>
                <div><b>Безвозвратное удаление:</b> «{{targetLabel}}»</div>
                <div class="meta">Путь: <code>{{targetPath}}</code></div>
                <div class="meta" ~if="childCount > 0" style="margin-top:4px;">Вложенных дочерних элементов: <b>{{childCount}}</b> — они будут удалены вместе с элементом.</div>
                <div class="meta" ~if="childCount === 0" style="margin-top:4px;">Будут удалены сам элемент и все вложенные дочерние элементы/файлы.</div>
            </div>
        </div>
        <fieldset ~if="requireCaptcha">
            <legend>Решите пример для подтверждения: <b>{{captchaA}} + {{captchaB}} = ?</b></legend>
            <input id="confirmInput" type="text" inputmode="numeric" autocomplete="off" :value="typed" placeholder="Введите ответ"
                @input="onTyped($event)" @keydown="onInputKeydown($event)">
        </fieldset>
        <div class="err" ~if="error">{{error}}</div>
    `,
    targetLabel: '',
    targetPath: '',
    childCount: 0,
    requireCaptcha: true,
    captchaA: 3,
    captchaB: 4,
    typed: '',
    error: '',
    get enable() {
        return this.isConfirmed();
    },
    onTyped(e) {
        this.typed = e?.target?.value ?? '';
        this.error = '';
        this.parentElement?.invalidate?.('enable');
    },
    onInputKeydown(e) {
        if (e.key !== 'Enter')
            e.stopPropagation();
    },
    attached() {
        if (this.requireCaptcha)
            this.async(() => this.$('#confirmInput')?.focus?.(), 60);
        this.async(() => this.parentElement?.invalidate?.('enable'), 10);
    },
    isConfirmed() {
        if (!this.requireCaptcha)
            return true;
        const v = String(this.typed || '').trim();
        if (!v)
            return false;
        return v === String(this.captchaA + this.captchaB);
    },
}) : Promise.resolve();

function resetAfterDelete(parentPath) {
    const clean = String(parentPath || '/').replace(/\/+$/, '') || '/';
    for (const w of [window, window.parent, window.top]) {
        try {
            const wk = w?.WORK;
            if (!wk?.items)
                continue;
            const node = wk.items[clean];
            if (node) {
                if (node[w.R]?.cache) {
                    delete node[w.R].cache.items;
                    delete node[w.R].cache.info;
                }
                node.reset?.();
            }
        }
        catch { /* ignore */ }
    }
}

export default {
    icon: 'icons:delete',
    label: 'Удалить',
    description: 'Аккуратно удалить текущий элемент с подтверждением',
    order: 95,
    group: 'danger',
    roles: ['BOSS'],
    async allowUse($context) {
        if (!$context || !$context.parent || !$context.path || $context.path === '/')
            return false;
        if ($context.isMetaFolder)
            return false;
        const id = String($context.id || '');
        if (!id || id.startsWith('$') || id.startsWith('#'))
            return false;
        const d = $context.DATA || {};
        if (d.container === true || d.usersContainer === true || d.modulesContainer === true
            || d.modelsContainer === true || d.isNodesContainer === true || d.isRegistry === true)
            return false;
        if ($context.$parent && !$context.$parent.parent && d.createBossOnly === true)
            return false;
        if (d.isUser === true && typeof $context._isWorkBoss === 'function') {
            if (await $context._isWorkBoss({ session: { uid: id } }).catch(() => false))
                return false;
        }
        return true;
    },
    async execute() {
        const $context = await (this.$context || this.$item?.$context || this.$item);
        if (!$context || !$context.path || $context.path === '/')
            return;

        await deleteDialogDef;
        await ODA.waitReg?.('work-delete-confirm-dialog');

        const targetId = String($context.id || '').trim();
        const rawDataLabel = String($context.DATA?.label || '').trim();
        const classLabel = String($context.label || '').trim();
        let targetLabel = rawDataLabel || classLabel || targetId;
        if (!rawDataLabel && targetId && classLabel && targetId !== classLabel)
            targetLabel = `${targetId} (${classLabel})`;
        const targetPath = String($context.short || $context.path || '');
        const parentPath = targetPath.split('/').slice(0, -1).join('/') || '/';

        let childCount = 0;
        try {
            const kids = await Promise.resolve($context.items).catch(() => null);
            if (Array.isArray(kids))
                childCount = kids.length;
            else {
                const inf = await $context.info?.({ deep: 1 }).catch(() => null);
                if (Array.isArray(inf?.items))
                    childCount = inf.items.length;
            }
        }
        catch { /* ignore */ }
        const d = $context.DATA || {};
        const hasChildren = childCount > 0 || d.hasItems === true;
        const requireCaptcha = Boolean(hasChildren || d.isStructure || d.isProject || d.isModule || d.isAi || d.allowTypes || d.db || d.showStructure);
        const captchaA = 2 + Math.floor(Math.random() * 8);
        const captchaB = 1 + Math.floor(Math.random() * 9);

        const el = ODA.createElement('work-delete-confirm-dialog', {
            targetLabel,
            targetPath,
            childCount,
            requireCaptcha,
            captchaA,
            captchaB,
        });

        let ok;
        try {
            ok = await WORK.showDialog(el, {
                allowClose: true,
                TITLE: { label: `Удаление: ${targetLabel}`, icon: 'icons:delete' },
                OK: {
                    label: 'Удалить',
                    result: 'delete',
                    icon: 'icons:delete',
                    errorInvert: true,
                },
                CANCEL: { label: 'Отмена', icon: 'icons:close' },
            });
        }
        catch (err) {
            if (err instanceof WORK.CancelError)
                return;
            throw err;
        }
        if (ok !== 'delete')
            return;

        const res = await $context.delete();
        resetAfterDelete(parentPath);
        try {
            window.parent?.close?.(window);
        }
        catch { /* ignore */ }
        return res;
    },
};
