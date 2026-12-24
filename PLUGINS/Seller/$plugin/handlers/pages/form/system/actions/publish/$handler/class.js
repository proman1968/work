/**
 * Действие «Публиковать» (плагин «Продавец»): отправка версии плагина в Маркетплейс WORK.
 * Появляется в «Система → Действия» у корневых плагинов только при активном плагине «Продавец».
 */
if (!customElements.get('seller-publish-dialog')) {
    ODA({
        is: 'seller-publish-dialog',
        template: /*html*/`
            <style>
                :host {
                    display: flex; flex-direction: column; gap: 12px; padding: 14px 16px;
                    min-width: 380px; max-width: 520px;
                    font-family: var(--font-family, system-ui, sans-serif); font-size: 13px;
                }
                .info { font-size: 12px; opacity: .75; line-height: 1.4; }
                .field { display: flex; flex-direction: column; gap: 4px; }
                .field label { font-size: 11.5px; font-weight: 600; opacity: .75; }
                .field input, .field textarea {
                    padding: 6px 9px; border-radius: 6px; border: 1px solid var(--border-color, #d1d5db);
                    font: inherit; background: var(--content-background, #fff); color: inherit;
                }
                .err { color: #dc2626; font-size: 12px; }
                .ok { color: #15803d; font-size: 12px; }
            </style>
            <div class="info">
                Плагин: <b>{{targetLabel}}</b><br>
                Новая версия будет назначена автоматически при публикации. Секреты (#system) и данные не отправляются.
            </div>
            <div class="field">
                <label>Описание для витрины</label>
                <textarea rows="3" ::value="summary" placeholder="Что делает плагин"></textarea>
            </div>
            <div class="field">
                <label>Категория</label>
                <input type="text" ::value="category" placeholder="Например: Коннекторы" />
            </div>
            <div class="field">
                <label>Цена, ₽ (минимум 100)</label>
                <input type="number" min="100" step="10" ::value="price" />
            </div>
            <div class="err" ~if="error">{{error}}</div>
            <div class="ok" ~if="okText">{{okText}}</div>
        `,
        $item: null,
        sellerPath: '/PLUGINS/Seller',
        targetPath: '',
        busy: false,
        summary: '',
        category: '',
        price: 100,
        error: '',
        okText: '',
        get targetLabel() {
            return this.$item?.DATA?.label || this.$item?.label || this.$item?.id || '';
        },
        async runPublish() {
            this.error = '';
            this.okText = '';
            if (this.busy)
                return false;
            if (!this.targetPath) {
                this.error = 'Не указан путь плагина';
                return false;
            }
            this.busy = true;
            try {
                const seller = await WORK.get_item(this.sellerPath || '/PLUGINS/Seller').catch(() => null);
                if (!seller?.fetch) {
                    this.error = 'Плагин «Продавец» недоступен';
                    return false;
                }
                const res = await seller.fetch('seller_publish', {}, JSON.stringify({
                    targetPath: this.targetPath,
                    summary: this.summary,
                    category: this.category,
                    price: Number(this.price) || 100,
                }));
                const status = String(res?.status || res?.module?.status || '');
                const version = res?.version ?? res?.module?.version ?? '';
                const label = status === 'active' ? 'опубликовано' : (status === 'rejected' ? 'отклонено модерацией' : 'отправлено на модерацию');
                this.okText = `Версия v${version} ${label}.`;
                this.$item.reset?.();
                return true;
            }
            catch (err) {
                this.error = String(err?.message || err);
                return false;
            }
            finally {
                this.busy = false;
            }
        },
    });
}

export default {
    icon: 'carbon:cloud-upload',
    label: 'Публиковать',
    description: 'Опубликовать плагин в Маркетплейс WORK (новая версия, подпись, модерация)',
    category: 'Маркетплейс',
    roles: ['BOSS'],
    order: 60,
    async allowUse($context, params) {
        if (!$context)
            return false;
        const d = $context.DATA || {};
        if (d.isStructure || d.isProject || d.isRole || d.isUser || d.container || d.modulesContainer)
            return false;
        const looksPlugin = d.marketplace !== undefined || d.mcp === true || d.isModule === true || d.category !== undefined || d.sellerPlugin === true;
        if (!looksPlugin)
            return false;
        if (params?.session && typeof $context.is_real_boss === 'function')
            return await $context.is_real_boss(params).catch(() => false);
        return true;
    },
    async execute() {
        const target = await (this.$context || this.$item?.$context || this.$item);
        if (!target)
            return;
        const el = ODA.createComponent('seller-publish-dialog', {
            $item: target,
            sellerPath: this.pluginPath || '/PLUGINS/Seller',
            targetPath: target.short || target.path || (target.id ? `/PLUGINS/${target.id}` : ''),
            summary: target.DATA?.marketplace?.summary || target.DATA?.description || target.description || '',
            category: target.DATA?.marketplace?.category || target.DATA?.category || '',
            price: Number(target.DATA?.marketplace?.price ?? 100) || 100,
        });
        try {
            return await WORK.showDialog(el, {
                allowClose: true,
                TITLE: { label: `Публикация: ${target.DATA?.label || target.label || target.id || ''}`, icon: 'carbon:cloud-upload' },
                OK: {
                    label: 'Публиковать',
                    icon: 'carbon:cloud-upload',
                    tap: async (dlg) => {
                        const ok = await el.runPublish();
                        if (ok) {
                            ODA.toast?.(el.okText || 'Версия отправлена', { kind: 'success' });
                            dlg?.close?.('ok');
                        }
                    },
                },
                CANCEL: { label: 'Отмена', icon: 'icons:close' },
            });
        }
        catch (err) {
            if (!(err instanceof WORK.CancelError))
                console.warn('[seller/publish]', err);
        }
    },
};
