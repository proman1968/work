/**
 * Действие «Публиковать» (плагин «Продавец»): публикация плагина в Маркетплейс WORK
 * (из библиотеки `/PLUGINS`) или выгрузка плагина проекта в библиотеку `/PLUGINS`.
 * Наследуется через `~` веткой `$plugin/$folder/$class/$plugin` от активного «Продавца».
 */
if (!customElements.get('seller-publish-dialog')) {
    // @tap вешаем на span-обёртку, а не на <a>: у HTMLAnchorElement собственное свойство
    // host (домен URL) перекрывает ODA-геттер Node.host, поэтому e.currentTarget.host.$pdp
    // у ссылки не находит openLicenseForm и обработчик клика не срабатывает.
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
                    padding: 6px 9px; border-radius: 6px; border: 1px solid var(--border-color);
                    font: inherit; background: var(--content-background); color: inherit;
                }
                .err { color: var(--error-color); font-size: 12px; }
                .err-link { color: var(--accent-color); font-weight: 600; text-decoration: underline; cursor: pointer; }
                .ok { color: var(--success-color); font-size: 12px; }
            </style>
            <div class="info" ~if="isLibrary">
                Плагин проекта: <b>{{targetLabel}}</b><br>
                Код будет опубликован в библиотеку сервера <b>{{targetPath}}</b> как оригинал.
                Секреты (#system) и данные не отправляются.
            </div>
            <div class="info" ~if="!isLibrary">
                Плагин: <b>{{targetLabel}}</b><br>
                Новая версия будет назначена автоматически при публикации. Секреты (#system) и данные не отправляются.
            </div>
            <div class="field">
                <label>Описание</label>
                <textarea rows="3" ::value="summary" placeholder="Что делает плагин"></textarea>
            </div>
            <div class="field">
                <label>Категория</label>
                <input type="text" ::value="category" placeholder="Например: Коннекторы" />
            </div>
            <div class="field" ~if="!isLibrary">
                <label>Цена, ₽ (минимум 100)</label>
                <input type="number" min="100" step="10" ::value="price" />
            </div>
            <div class="err" ~if="error">
                <span ~if="hasLicenseLink">{{errorBefore}}<span class="err-link-wrap" @tap.prevent.stop="openLicenseForm($event)"><a class="err-link" href="/~/handlers/pages/form/?view=system%2Flicense">Лицензирование</a></span>{{errorAfter}}</span>
                <span ~if="!hasLicenseLink">{{error}}</span>
            </div>
            <div class="ok" ~if="okText">{{okText}}</div>
        `,
        $item: null,
        sellerPath: '/PLUGINS/Seller',
        targetPath: '',
        publishTarget: 'marketplace',
        busy: false,
        summary: '',
        category: '',
        price: 100,
        error: '',
        okText: '',
        get targetLabel() {
            return this.$item?.DATA?.label || this.$item?.label || this.$item?.id || '';
        },
        get isLibrary() {
            return this.publishTarget === 'library';
        },
        get hasLicenseLink() {
            return Boolean(this.error && String(this.error).includes('Лицензирование'));
        },
        get errorBefore() {
            const text = String(this.error || '');
            const idx = text.indexOf('Лицензирование');
            return idx >= 0 ? text.slice(0, idx) : text;
        },
        get errorAfter() {
            const text = String(this.error || '');
            const idx = text.indexOf('Лицензирование');
            return idx >= 0 ? text.slice(idx + 'Лицензирование'.length) : '';
        },
        async openLicenseForm(e) {
            e?.preventDefault?.();
            e?.stopPropagation?.();
            const root = await WORK.get_item('/').catch(() => null);
            if (!root)
                return false;
            const exec = window.top?.execute || window.execute;
            if (typeof exec !== 'function')
                return false;
            this.parentElement?.close?.();
            await exec(root, { view: 'system/license' });
            return true;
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
                const payload = {
                    targetPath: this.targetPath,
                    summary: this.summary,
                    category: this.category,
                };
                if (!this.isLibrary)
                    payload.price = Number(this.price) || 100;
                const res = await seller.fetch('seller_publish', {}, JSON.stringify(payload));
                const version = res?.version ?? res?.module?.version ?? '';
                if (this.isLibrary) {
                    const target = res?.targetPath || res?.path || this.targetPath;
                    this.okText = `Опубликовано в библиотеку: ${target} (v${version}).`;
                }
                else {
                    const status = String(res?.status || res?.module?.status || '');
                    const label = status === 'active' ? 'опубликовано' : (status === 'rejected' ? 'отклонено модерацией' : 'отправлено на модерацию');
                    this.okText = `Версия v${version} ${label}.`;
                }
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
    description: 'Опубликовать плагин: в проект из библиотеки или в Маркетплейс WORK (новая версия, подпись, модерация)',
    category: 'Маркетплейс',
    roles: ['BOSS'],
    order: 60,
    async allowUse($context, params) {
        if (!$context)
            return false;
        const d = $context.DATA || {};
        if (d.publishable === false)
            return false;
        if (d.marketplace && typeof d.marketplace === 'object' && d.marketplace.source === 'purchased')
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
            publishTarget: target.DATA?.publishTarget || 'marketplace',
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
                console.warn('[publish]', err);
        }
    },
};
