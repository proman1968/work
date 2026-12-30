/**
 * Действие «Публиковать» и единая форма подготовки публикации (плагин «Продавец»).
 *
 * Наследуется через `~` веткой `$folder/$class/handlers/...` от активного «Продавца» всему слою `$class`:
 * без установленного «Продавца» действия и кнопки публикации нет. Форма одна для всех 7 видов товаров
 * (плагин, модель, класс данных, роль, конфигурация, навык, агент) и режима библиотеки (`publishTarget: 'library'`).
 * Серверная логика — методы `publish_preview` (предпросмотр: версия, архив, веса, вырезанное) и
 * `publish` (отправка/выгрузка) слоя `$class`.
 */
const PUBLISH_MODULE_METHODS = {};

async function loadPublicationApi() {
    if (!PUBLISH_MODULE_METHODS.promise) {
        PUBLISH_MODULE_METHODS.promise = (async () => {
            const rootDir = globalThis.WORK?.real_dir || process.cwd();
            const pathMod = await import('node:path');
            const { pathToFileURL } = await import('node:url');
            return import(pathToFileURL(pathMod.join(rootDir, 'sources/modules/marketplace/index.js')).href);
        })().catch(err => {
            PUBLISH_MODULE_METHODS.promise = null;
            throw err;
        });
    }
    return PUBLISH_MODULE_METHODS.promise;
}

const KIND_LABELS = {
    plugin: 'Плагин',
    model: 'Модель',
    class: 'Класс данных',
    role: 'Роль',
    project: 'Конфигурация',
    skill: 'Навык',
    agent: 'Агент',
};

if (typeof ODA !== 'undefined' && typeof customElements !== 'undefined' && !customElements.get('seller-publish-dialog')) {
    ODA({
        is: 'seller-publish-dialog',
        template: /*html*/`
            <style>
                :host {
                    display: flex; flex-direction: column; gap: 12px; padding: 14px 16px;
                    min-width: 420px; max-width: 560px;
                    font-family: var(--font-family, system-ui, sans-serif); font-size: 13px;
                }
                .info { font-size: 12px; opacity: .78; line-height: 1.45; }
                .preview {
                    display: flex; flex-direction: column; gap: 3px; padding: 8px 10px;
                    border: 1px solid var(--subtle-border, var(--border-color)); border-radius: 6px;
                    background: var(--subtle-background); font-size: 12px; line-height: 1.45;
                }
                .preview b { font-weight: 600; }
                .muted { opacity: .72; }
                .field { display: flex; flex-direction: column; gap: 4px; }
                .field label { font-size: 11.5px; font-weight: 600; opacity: .75; }
                .field input, .field textarea {
                    padding: 6px 9px; border-radius: 6px; border: 1px solid var(--border-color);
                    font: inherit; background: var(--content-background); color: inherit;
                }
                .err { color: var(--error-color); font-size: 12px; white-space: pre-wrap; }
                .ok { color: var(--success-color); font-size: 12px; }
            </style>
            <div class="info" ~if="loading">Подготовка предпросмотра…</div>
            <div class="info" ~if="!loading && isLibrary">
                {{kindLabel}} проекта: <b>{{targetLabel}}</b><br>
                Код будет опубликован в библиотеку сервера <b>{{targetPath}}</b> как оригинал.
                Секреты (#system) и данные не отправляются.
            </div>
            <div class="info" ~if="!loading && !isLibrary">
                {{kindLabel}}: <b>{{targetLabel}}</b><br>
                Новая версия будет назначена автоматически при публикации. Секреты (#system) и данные не отправляются.
            </div>
            <div class="preview" ~if="!loading && preview">
                <div>Версия: <b>v{{previewVersion}}</b> · архив: {{archiveFilename}} · файлов: {{filesCount}} · {{sizeKb}} КБ</div>
                <div ~if="weightsText">Веса: {{weightsText}}</div>
                <div>Вырезано из архива: #system, секреты, данные и служебные файлы</div>
                <div>Зависимости (requires): {{requiresText}}</div>
            </div>
            <div class="field" ~if="!loading && !isLibrary">
                <label>Описание</label>
                <textarea rows="3" ::value="summary" placeholder="Что делает товар"></textarea>
            </div>
            <div class="field" ~if="!loading && !isLibrary">
                <label>Категория</label>
                <input type="text" ::value="category" placeholder="Например: Коннекторы" />
            </div>
            <div class="field" ~if="!loading && !isLibrary">
                <label>{{priceLabel}}</label>
                <input type="number" :min="minPrice" step="10" ::value="price" />
                <div class="muted" ~if="isOfficial">0 ₽ — бесплатно (официальный товар ODANT)</div>
            </div>
            <div class="err" ~if="error">{{error}}</div>
            <div class="ok" ~if="okText">{{okText}}</div>
        `,
        $item: null,
        publishTarget: 'marketplace',
        loading: true,
        busy: false,
        preview: null,
        previewError: '',
        summary: '',
        category: '',
        price: 100,
        error: '',
        okText: '',
        _previewLoaded: false,
        attached() {
            this._loadPreview();
        },
        get targetLabel() {
            return this.$item?.DATA?.label || this.$item?.label || this.$item?.id || '';
        },
        get targetPath() {
            return this.preview?.targetPath || this.$item?.short || this.$item?.path || '';
        },
        get kind() {
            return String(this.preview?.kind || '');
        },
        get kindLabel() {
            const fallback = String(this.$item?.DATA?.marketplace?.kind || '');
            return KIND_LABELS[this.kind || fallback] || 'Товар';
        },
        get isLibrary() {
            return String(this.publishTarget || '') === 'library';
        },
        get isOfficial() {
            return Boolean(this.$item?.DATA?.marketplace?.official === true || this.preview?.official === true || this.preview?.pricing?.official === true);
        },
        get minPrice() {
            return this.isOfficial ? 0 : 100;
        },
        get priceLabel() {
            return this.isOfficial ? 'Цена, ₽ (0 — бесплатно для официальных)' : 'Цена, ₽ (минимум 100)';
        },
        get previewVersion() {
            return this.preview?.version ?? '';
        },
        get archiveFilename() {
            return this.preview?.archiveFilename || '—';
        },
        get filesCount() {
            return Number(this.preview?.files ?? 0);
        },
        get sizeKb() {
            return Math.max(1, Math.round(Number(this.preview?.sizeBytes || 0) / 1024));
        },
        get weightsText() {
            const weights = Array.isArray(this.preview?.weights) ? this.preview.weights : [];
            if (!weights.length)
                return '';
            const mb = weights.reduce((s, w) => s + Number(w.size || 0), 0) / 1048576;
            return `${weights.length} шт. · ${mb.toFixed(1)} МБ (${weights.map(w => w.path).join(', ')})`;
        },
        get requiresText() {
            const list = Array.isArray(this.preview?.requires) ? this.preview.requires : [];
            return list.length ? list.join(', ') : 'нет';
        },
        async _loadPreview() {
            if (this._previewLoaded)
                return;
            this._previewLoaded = true;
            this.loading = true;
            this.error = '';
            const target = this.$item;
            if (!target?.fetch) {
                this.loading = false;
                this.error = 'Класс для публикации не выбран';
                return;
            }
            try {
                const preview = await target.fetch('publish_preview', {}, {});
                this.preview = preview && typeof preview === 'object' ? preview : null;
                this.publishTarget = String(preview?.target || this.publishTarget || 'marketplace');
                this.summary = String(preview?.summary ?? this.summary ?? '');
                this.category = String(preview?.category ?? this.category ?? '');
                const p = Number(preview?.price ?? this.price ?? 100);
                this.price = Number.isFinite(p) ? p : 100;
                if (!this.isLibrary && !this.isOfficial && this.price < 100)
                    this.price = 100;
                this.previewError = '';
            }
            catch (err) {
                this.previewError = String(err?.message || err);
                this.error = this.previewError;
            }
            finally {
                this.loading = false;
            }
        },
        async runPublish() {
            this.error = '';
            this.okText = '';
            if (this.busy || this.loading)
                return false;
            const target = this.$item;
            if (!target?.fetch) {
                this.error = 'Класс для публикации не выбран';
                return false;
            }
            if (this.previewError) {
                this.error = this.previewError;
                return false;
            }
            const payload = {};
            if (!this.isLibrary) {
                const p = Number(this.price);
                if (!Number.isFinite(p) || p < 0 || (!this.isOfficial && p < 100)) {
                    this.error = this.isOfficial
                        ? 'Цена не может быть отрицательной'
                        : 'Минимальная цена авторского товара — 100 ₽ (0 ₽ — только для официальных товаров ODANT)';
                    return false;
                }
                payload.summary = String(this.summary || '').trim();
                payload.category = String(this.category || '').trim();
                payload.price = Math.round(p);
            }
            this.busy = true;
            try {
                const res = await target.fetch('publish', {}, JSON.stringify(payload));
                const version = res?.version ?? res?.module?.version ?? this.preview?.version ?? '';
                if (this.isLibrary) {
                    const dest = res?.targetPath || res?.path || this.preview?.targetPath || this.targetPath;
                    this.okText = `Опубликовано в библиотеку: ${dest} (v${version}).`;
                }
                else {
                    const status = String(res?.status || res?.module?.status || '');
                    const statusText = status === 'active' ? 'опубликовано' : (status === 'rejected' ? 'отклонено модерацией' : 'отправлено на модерацию');
                    this.okText = `Версия v${version} ${statusText}.`;
                }
                target.reset?.();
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
    description: 'Опубликовать собственный класс в Маркетплейс WORK (единая форма подготовки: описание, категория, цена) или выгрузить в библиотеку сервера',
    category: 'Маркетплейс',
    roles: ['BOSS'],
    order: 60,
    async allowUse($context, params) {
        if (!$context)
            return false;
        if (typeof process === 'undefined' || !process.versions?.node)
            return true;
        try {
            const mp = await loadPublicationApi();
            let typeChain = [];
            try { typeChain = (await $context.type_chain) || []; } catch { typeChain = []; }
            const info = mp.describePublishable($context.DATA || {}, {
                type: $context.type,
                typeChain,
                realDir: $context.real_dir || '',
                workPath: $context.path || '',
                rootDir: globalThis.WORK?.real_dir || process.cwd(),
            });
            if (!info.ok)
                return false;
        }
        catch {
            return false;
        }
        if (params?.session && typeof $context.is_real_boss === 'function')
            return await $context.is_real_boss(params).catch(() => false);
        return true;
    },
    async execute() {
        const target = await (this.$context || this.$item?.$context || this.$item);
        if (!target)
            return;
        if (typeof ODA === 'undefined' || typeof WORK?.showDialog !== 'function')
            return;
        const el = ODA.createComponent('seller-publish-dialog', {
            $item: target,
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
