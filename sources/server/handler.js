/**
 * $handler — серверный класс для обработчиков.
 *
 * Наследник $class. Имеет import(), load() и все методы класса.
 * Отличие: $handler — исполняемый элемент (`execute` в class.js).
 * `$method` после init владельца — публичный метод экземпляра (`item.prompt(params)`).
 *
 * Логика конкретного обработчика — в class.js (через import()).
 */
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
    async _roleAllowed(params = {}) {
        await this.init;
        const allowed = this.DATA?.roles;
        const allowExternal = this.DATA?.allowExternal !== false;
        const ctx = (params.$context instanceof FS.$folder) ? params.$context : await this.$context;

        if (!allowExternal && ctx && ('declared_roles' in ctx || typeof ctx._declaredRolesSync === 'function')) {
            await ctx.init?.catch?.(() => {});
            const declared = typeof ctx._declaredRolesSync === 'function'
                ? ctx._declaredRolesSync()
                : await Promise.resolve(ctx.declared_roles).catch(() => ({}));
            if (params.role) {
                if (declared[params.role]?.external)
                    return false;
            }
            else if (!DEV_MODE && params.session && typeof ctx.roles === 'function') {
                const myRoles = await ctx.roles(params).catch(() => []);
                const uid = $class.resolveUid(params);
                const selfOwned = Boolean(ctx.id && ctx.id === uid);
                if (!selfOwned && !myRoles.some(r => r === 'BOSS' || !declared[r]?.external))
                    return false;
            }
        }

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
        if (!params?._forHandlersMerge) {
            if (!(await this._roleAllowed(params)))
                return false;
            if (!(await this._usable(params?.$context, params)))
                return false;
        }
        const $context = await this.$context;
        if (!$context)
            return true;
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
                const ic = this.DATA.icon.call(this, ctx, p);
                if (typeof ic === 'string' && ic)
                    data.icon = ic;
            }
            catch { /* ignore */ }
        }
        if (typeof this.DATA?.label === 'function') {
            try {
                const lbl = this.DATA.label.call(this, ctx, p);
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
        if (this.DATA?.allowList)
            data.allowList = true;
        if (this.DATA?.allowSave != null)
            data.allowSave = Boolean(this.DATA.allowSave);
        if (this.DATA?.allowTools != null)
            data.allowTools = Boolean(this.DATA.allowTools);
        if (this.DATA?.allowCall != null)
            data.allowCall = Boolean(this.DATA.allowCall);
        if (this.DATA?.allowConsultant != null)
            data.allowConsultant = Boolean(this.DATA.allowConsultant);
        if (this.DATA?.hideSingleViewSelector != null)
            data.hideSingleViewSelector = Boolean(this.DATA.hideSingleViewSelector);
        if (this.DATA?.openInTab != null)
            data.openInTab = Boolean(this.DATA.openInTab);
        if (this.DATA?.useItemIcon != null)
            data.useItemIcon = Boolean(this.DATA.useItemIcon);
        if (typeof this.DATA?.detailView === 'string' && this.DATA.detailView)
            data.detailView = this.DATA.detailView;
        if (typeof this.DATA?.mode === 'string' && this.DATA.mode)
            data.mode = this.DATA.mode;
        if (typeof this.DATA?.consultantHint === 'string' && this.DATA.consultantHint)
            data.consultantHint = this.DATA.consultantHint;
        if (this.DATA?.hidden)
            data.hidden = true;
        if (this.DATA?.default != null)
            data.default = Boolean(this.DATA.default);
        if (this.DATA?.layout)
            data.layout = this.DATA.layout;
        data.hasSettings = Boolean(this.DATA?.hasSettings || typeof this.DATA?.showSettings === 'function');
        if (this.DATA?.order != null)
            data.order = this.DATA.order;
        if (this.DATA?.group)
            data.group = this.DATA.group;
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
        return data;
    }
    async canSee(item, params = {}) {
        const $context = await this.$context;
        if (!$context)
            return true;
        return $context.canSee($context, params);
    }
}
export class $trigger extends $handler {
}
export class $timer extends $handler {
}
export class $method extends $handler {
}