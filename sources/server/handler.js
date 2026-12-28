/**
 * $handler — серверный класс для обработчиков.
 *
 * Наследник $class. Имеет import(), load() и все методы класса.
 * Отличие: $handler — исполняемый элемент (`execute` в class.js).
 * `$method` после init владельца — публичный метод экземпляра (`item.prompt(params)`).
 *
 * Логика конкретного обработчика — в class.js (через import()).
 */
import fs from 'node:fs';
import path from 'node:path';
import { $class } from './class.js';
import { FS } from './index.js';
import { DEV_MODE } from '../host/config.js';

export class $handler extends $class {
    /**
     * Ограничение видимости хендлера по ролям из class.js (`roles: [...]`).
     * Без `roles` — доступен всем.
     * Читать только DATA.roles: поле `roles` затеняет метод roles(params).
     * @param {object} [params]
     * @param {string} [params.role] Роль (если передана явно)
     * @returns {Promise<boolean>} Виден ли хендлер
     */
    /**
     * Проверка ограничений (`enabled`, `roles`, `allowUse`) родительских составных
     * `$handler`-контейнеров вдоль пути внутри `handlers/pages/form/...`.
     * Закрывает обход ограничений контейнера (например `form/system` на `$class`)
     * при прямом обращении к дочернему суб-представлению (`form/system/folder`).
     */
    async _ancestorHandlersAllowed(ctx, params = {}) {
        if (params?._skipAncestorHandlersCheck || !(ctx instanceof FS.$folder) || typeof ctx.get_item !== 'function')
            return true;
        const p = String(this.path || '');
        const m = p.match(/\/handlers\/pages\/form\/(.+?)(?:\/\$handler)?$/);
        if (!m || !m[1])
            return true;
        const segs = m[1].split('/').filter(s => s && s[0] !== '$');
        if (segs.length < 2)
            return true;
        const subParams = { ...params, $context: ctx, _skipAncestorHandlersCheck: true };
        for (let i = 1; i < segs.length; i++) {
            const prefix = segs.slice(0, i).join('/');
            let layers = await ctx.get_item('~/handlers/pages/form/' + prefix).catch(() => null);
            if (!layers)
                continue;
            if (!Array.isArray(layers))
                layers = [layers];
            const handlers = layers.filter(el => el instanceof $handler);
            if (!handlers.length)
                continue;
            // Собираем эффективные ограничения слоёв (ближе к узлу — сильнее)
            let effEnabled = true;
            let effRoles = null;
            let allowUseOwner = null;
            for (const h of handlers) {
                await h.init;
                if (h.DATA?.enabled !== undefined)
                    effEnabled = h.DATA.enabled !== false;
                if (Array.isArray(h.DATA?.roles) && h.DATA.roles.length)
                    effRoles = h.DATA.roles;
                if (Object.getOwnPropertyDescriptor(h.DATA || {}, 'allowUse'))
                    allowUseOwner = h;
            }
            if (!effEnabled)
                return false;
            if (effRoles && !DEV_MODE) {
                if (params.role) {
                    if (!effRoles.includes(params.role))
                        return false;
                }
                else if (typeof ctx.roles === 'function' && params.session) {
                    const myRoles = await ctx.roles(params).catch(() => []);
                    const selfMatch = Boolean(ctx.id && ctx.id === $class.resolveUid(params));
                    if (!myRoles.some(r => effRoles.includes(r)) && !selfMatch)
                        return false;
                }
            }
            if (allowUseOwner && !(await allowUseOwner._usable(ctx, subParams)))
                return false;
        }
        return true;
    }
    async _roleAllowed(params = {}) {
        await this.init;
        const allowed = this.DATA?.roles;
        const ctx = (params.$context instanceof FS.$folder) ? params.$context : await this.$context;

        // Для транзитных узлов (вышестоящих $project / $role без назначения) открытие форм запрещено
        if (!DEV_MODE && params.session && ctx && typeof ctx.isTransitOnly === 'function') {
            const p = String(this.path || '');
            if (p.includes('/handlers/pages/form')) {
                if (await ctx.isTransitOnly(params).catch(() => false))
                    return false;
            }
        }

        if (!(await this._ancestorHandlersAllowed(ctx, params)))
            return false;

        if (!Array.isArray(allowed) || !allowed.length)
            return true;
        if (params.role)
            return allowed.includes(params.role);
        if (DEV_MODE)
            return true;
        if (ctx && typeof ctx.roles === 'function' && params.session) {
            const myRoles = await ctx.roles(params).catch(() => []);
            if (myRoles.some(r => allowed.includes(r)))
                return true;
            if (ctx.id && ctx.id === $class.resolveUid(params))
                return true;
            return false;
        }
        return true;
    }
    async allowAccess(params) {
        if (this.DATA?.public === true && params?.session && !this.constructor.resolveUid(params))
            return true;
        if (!params?._forHandlersMerge) {
            if (!(await this._roleAllowed(params)))
                return false;
            if (!(await this._usable(params?.$context, params)))
                return false;
        }
        const rawCtx = (params?.$context instanceof FS.$folder && !(params.$context instanceof FS.$handler) && params.$context !== this)
            ? params.$context
            : await this.$context;
        const $context = (rawCtx instanceof FS.$folder && !(rawCtx instanceof FS.$handler) && rawCtx !== this) ? rawCtx : null;
        if (!$context)
            return super.allowAccess(params);
        return $context.allowAccess(params);
    }
    /**
     * Применимость хендлера к конкретному элементу (`enabled` и `allowUse` из class.js).
     * Форма предиката: boolean или `async allowUse($context, params)`.
     * Контекст — живым элементом (списки handlers) либо путём в
     * `params.contextPath` (прямой запрос вида; резолвится с проверкой
     * видимости). Без предиката и без контекста — true (fail-open):
     * это фильтр показа, прямые ссылки работают как раньше.
     * Ошибка в предикате — warn и true, чтобы баг в условии не убирал вкладки.
     * @param {$folder} [$context] Элемент, для которого проверяется показ
     * @param {object} [params]
     * @returns {Promise<boolean>} Показывать ли хендлер
     */
    async _usable($context, params = {}) {
        await this.init;
        if (this.DATA?.enabled === false)
            return false;
        const desc = Object.getOwnPropertyDescriptor(this.DATA || {}, 'allowUse');
        if (!desc)
            return true;
        let ctx = $context instanceof FS.$folder ? $context : null;
        if (!ctx && typeof params?.contextPath === 'string' && params.contextPath) {
            try {
                const el = await globalThis.WORK.get_item(params.contextPath, 0, undefined, params);
                ctx = Array.isArray(el) ? el[0] : el;
                const { canRead } = await import('./access/gateway.js');
                if (!(ctx instanceof FS.$folder) || !(await canRead(ctx, params)))
                    ctx = null;
            }
            catch { ctx = null; }
        }
        if (!ctx)
            return true;
        try {
            if (typeof desc.value === 'function')
                return (await desc.value.call(this, ctx, params)) !== false;
            if (desc.get)
                return (await desc.get.call(this)) !== false;
            return desc.value !== false;
        }
        catch (err) {
            console.warn(`allowUse «${this.path}»:`, err?.message || err);
            return true;
        }
    }
    async info(p = {}) {
        const data = await super.info(p);
        if (this.DATA?.enabled === false)
            data.enabled = false;
        const ctx = p.$context instanceof FS.$folder ? p.$context : null;
        if (typeof this.DATA?.icon === 'function') {
            try {
                const ic = await this.DATA.icon.call(this, ctx, p);
                if (typeof ic === 'string' && ic)
                    data.icon = ic;
            }
            catch { /* ignore */ }
        }
        if (typeof this.DATA?.label === 'function') {
            try {
                const lbl = await this.DATA.label.call(this, ctx, p);
                if (typeof lbl === 'string' && lbl)
                    data.label = lbl;
            }
            catch { /* ignore */ }
        }
        try {
            data.usable = await this._usable(p.$context, p);
        }
        catch { data.usable = true; }
        if (p?._forHandlersMerge) {
            try {
                data._roleAllowed = await this._roleAllowed(p);
            }
            catch { data._roleAllowed = true; }
        }
        if (this.DATA?.service)
            data.service = true;
        if (this.DATA?.isButton)
            data.isButton = true;
        try {
            const ownMetaDir = this.meta_folder?.real_dir || '';
            if (ownMetaDir && fs.existsSync(path.join(ownMetaDir, 'class.js')))
                data.hasOwnClassFile = true;
        }
        catch { /* ignore */ }
        if (this.DATA?.component || this.DATA?.hasComponent)
            data.hasComponent = true;
        if (typeof this.DATA?.execute === 'function' && !this.DATA?.component && !this.DATA?.hasComponent)
            data.hasExecute = true;
        if (this.DATA?.allowList)
            data.allowList = true;
        if (this.DATA?.allowSave != null)
            data.allowSave = Boolean(this.DATA.allowSave);
        if (this.DATA?.allowTools != null)
            data.allowTools = Boolean(this.DATA.allowTools);
        if (this.DATA?.hideSingleViewSelector != null)
            data.hideSingleViewSelector = Boolean(this.DATA.hideSingleViewSelector);
        // Декларативный флаг раскладки единой шапки work-form: top-panel вида растягивается,
        // заголовок формы — нет (канон §7: поведение задаётся метаданными $handler).
        if (this.DATA?.topPanelGrow != null)
            data.topPanelGrow = Boolean(this.DATA.topPanelGrow);
        if (this.DATA?.openInTab != null)
            data.openInTab = Boolean(this.DATA.openInTab);
        if (this.DATA?.useItemIcon != null)
            data.useItemIcon = Boolean(this.DATA.useItemIcon);
        if (this.DATA?.chatPreview != null)
            data.chatPreview = Boolean(this.DATA.chatPreview);
        if (this.DATA?.chatWide != null)
            data.chatWide = Boolean(this.DATA.chatWide);
        if (this.DATA?.chatCollapsible != null)
            data.chatCollapsible = Boolean(this.DATA.chatCollapsible);
        if (typeof this.DATA?.detailView === 'string' && this.DATA.detailView)
            data.detailView = this.DATA.detailView;
        if (typeof this.DATA?.mode === 'string' && this.DATA.mode)
            data.mode = this.DATA.mode;
        if (typeof this.DATA?.consultantHint === 'string' && this.DATA.consultantHint)
            data.consultantHint = this.DATA.consultantHint;
        if (this.DATA?.public === true)
            data.public = true;
        if (this.DATA?.hidden)
            data.hidden = true;
        if (this.DATA?.default != null)
            data.default = Boolean(this.DATA.default);
        if (this.DATA?.layout)
            data.layout = this.DATA.layout;
        data.hasSettings = Boolean(this.DATA?.hasSettings || typeof this.DATA?.showSettings === 'function');
        if (this.DATA?.order != null)
            data.order = this.DATA.order;
        if (typeof this.DATA?.category === 'string' && this.DATA.category.trim())
            data.category = this.DATA.category.trim();
        if (this.DATA?.tag)
            data.tag = this.DATA.tag;
        if (typeof this.DATA?.title === 'string' && this.DATA.title)
            data.title = this.DATA.title;
        if (typeof this.DATA?.description === 'string' && this.DATA.description)
            data.description = this.DATA.description;
        if (this.DATA?.hideHeader != null)
            data.hideHeader = Boolean(this.DATA.hideHeader);
        if (this.DATA?.isModuleSelf != null)
            data.isModuleSelf = Boolean(this.DATA.isModuleSelf);
        const layerPath = this.real_source?.path || '';
        if (layerPath)
            data.layerPath = layerPath;
        return data;
    }
    async canSee(item, params = {}) {
        if (this.DATA?.public === true && params?.session && !this.constructor.resolveUid(params))
            return true;
        const rawCtx = (params?.$context instanceof FS.$folder && !(params.$context instanceof FS.$handler) && params.$context !== this)
            ? params.$context
            : await this.$context;
        const $context = (rawCtx instanceof FS.$folder && !(rawCtx instanceof FS.$handler) && rawCtx !== this) ? rawCtx : null;
        if (!$context)
            return super.canSee(item, params);
        return $context.canSee($context, params);
    }
}
export class $trigger extends $handler {
}
export class $timer extends $handler {
}
export class $method extends $handler {
}