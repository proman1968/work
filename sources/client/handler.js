import { $class } from './class.js';

/** Детерминированный короткий хэш пути хендлера для уникального имени custom element по слою. */
export function hashPath(str) {
    let h = 2166136261;
    const s = String(str || '');
    for (let i = 0; i < s.length; i++) {
        h ^= s.charCodeAt(i);
        h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(36);
}

function makeViewTag(id, pathStr) {
    const slug = String(id || 'view').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'view';
    return `work-v-${slug}-${hashPath(pathStr)}`;
}

export class $handler extends $class{
    get size(){
        return 0;
    }
    get service(){
        return Boolean(this.DATA?.service);
    }
    get isButton(){
        return Boolean(this.DATA?.isButton);
    }
    get allowList(){
        return Boolean(this.DATA?.allowList);
    }
    get allowSave(){
        return Boolean(this.DATA?.allowSave);
    }
    get allowTools(){
        return this.DATA?.allowTools !== false;
    }
    get hideSingleViewSelector(){
        return Boolean(this.DATA?.hideSingleViewSelector);
    }
    get openInTab(){
        return Boolean(this.DATA?.openInTab);
    }
    get detailView(){
        return this.DATA?.detailView || '';
    }
    get useItemIcon(){
        return Boolean(this.DATA?.useItemIcon);
    }
    get chatPreview(){
        return Boolean(this.DATA?.chatPreview);
    }
    get chatWide(){
        return Boolean(this.DATA?.chatWide);
    }
    get chatCollapsible(){
        return Boolean(this.DATA?.chatCollapsible);
    }
    get consultantHint(){
        return this.DATA?.consultantHint || '';
    }
    get enabled(){
        return this.DATA?.enabled !== false;
    }
    get hidden(){
        return Boolean(this.DATA?.hidden);
    }
    get default(){
        return Boolean(this.DATA?.default);
    }
    get layout(){
        return this.DATA?.layout || '';
    }
    get order(){
        return this.DATA?.order ?? 99;
    }
    get group(){
        return this.DATA?.group || 'main';
    }
    get category(){
        return this.DATA?.category || '';
    }
    get tag(){
        return this.DATA?.tag || '';
    }
    get isModuleSelf(){
        return Boolean(this.DATA?.isModuleSelf);
    }
    get usable(){
        return this.DATA?.usable;
    }
    get allowUse(){
        return this.DATA?.allowUse;
    }
    _baseImportPath(item = this) {
        if (item?.DATA?.handlerPath)
            return String(item.DATA.handlerPath).replace(/::.*$/, '');
        const p = String(item?.path || '').replace(/::.*$/, '');
        const s = String(item?.short || '').replace(/::.*$/, '');
        const ctxShort = String(item?.$context?.short || '').replace(/\/+$/, '');
        // Виртуальный слой /$folder после обычного узла (/progress.md/$folder/handlers/...,
        // /$server/task/.../x.task/$folder/$file/$task/handlers/...) серверный get_item не резолвит:
        // такой хендлер всегда импортируется по каноническому short (/progress.md/~/handlers/...).
        const hasVirtualNodeLayer = /\/[^/$][^/]*\/\$folder(\/|$)/.test(p);
        // Если short схлопнул ведущие $-слои в /~/handlers/... (или ветку типа внутри родительского узла /X/~/handlers/...),
        // восстанавливаем слой через контекст экземпляра или полный путь от /$server/$folder/... .
        const handlersTildeIdx = s.indexOf('/~/handlers/');
        if (!hasVirtualNodeLayer && handlersTildeIdx >= 0 && (handlersTildeIdx === 0 || /\/\$[^/]+\/handlers(\/|$)/.test(p))) {
            const relHandlers = s.slice(handlersTildeIdx);
            if (ctxShort && ctxShort !== '/')
                return ctxShort + relHandlers;
            if (p && !p.startsWith('/~/'))
                return p;
            return relHandlers;
        }
        // Для $file и обычных $folder (в т.ч. /$server/task/.../x.task/$folder/$file/$task/...)
        // полный path содержит виртуальный сегмент /$folder/..., по которому get_item не проходит,
        // а short (/~/task/.../~/handlers/... или /rules/admin.md/~/handlers/...) работает всегда.
        if (s)
            return s;
        if (ctxShort && ctxShort !== '/' && p.startsWith('/~/handlers/'))
            return ctxShort + p;
        return p;
    }
    async import(path, is){
        path = this._baseImportPath(this) + '/~/' + (path || 'class.js');
        if(!path.endsWith('.js'))
            path += '.js';
        const module = await import(path);
        const rawExport = module?.default;
        if (!rawExport || typeof rawExport !== 'object')
            return rawExport;
        // Единая точка входа class.js: визуальный компонент лежит в поле `component`
        // (строка с именем тега или объект ODA-компонента). Если `component` отсутствует,
        // это декларативный хендлер-контейнер (например form/system с дочерними суб-представлениями).
        const comp = rawExport.component;
        if (typeof comp === 'string' && comp) {
            await ODA.waitReg?.(comp);
            return { is: comp };
        }
        if (!comp || typeof comp !== 'object')
            return null;
        const rawPath = this._baseImportPath(this) || this.id;
        const want = is || comp.is || rawExport.tag || makeViewTag(this.id, rawPath);
        // Клонируем описание компонента с сохранением дескрипторов (геттеры/сеттеры),
        // чтобы регистрация в WORK/ODA не мутировала кэшированный ES-модуль.
        const prototype = Object.defineProperties(
            Object.create(Object.getPrototypeOf(comp)),
            Object.getOwnPropertyDescriptors(comp)
        );
        if (Array.isArray(comp.extends))
            prototype.extends = [...comp.extends];
        if (Array.isArray(comp.imports))
            prototype.imports = [...comp.imports];
        prototype.is = want;
        if (!customElements.get(want))
            await WORK(prototype);
        await ODA.waitReg?.(want);
        return prototype;
    }
    /** Визуальный компонент представления — всегда из class.js (поле component). */
    async importView(is) {
        return await this.import('class.js', is);
    }
    async execute(...params) {
        if (this.DATA?.hasExecute) {
            const module = await this.getModule();
            if (module?.execute)
                return await module.execute.call(this, ...params);
        }
        const rawPath = String(this.path || this.short || '');
        const formViewMatch = rawPath.match(/\/handlers\/pages\/form(?:\/(.+?))?(?:\/\$handler)?$/);
        if (formViewMatch && window.execute) {
            const viewPath = formViewMatch[1]
                ? formViewMatch[1].split('/').filter(s => s && s[0] !== '$').join('/')
                : (this.id && this.id !== 'form' ? this.id : '');
            const rawSelf = this[R]?.target || this;
            const hasOwnCtx = Object.prototype.hasOwnProperty.call(rawSelf, '$context') || Object.prototype.hasOwnProperty.call(this, '$context');
            const ctx = hasOwnCtx ? await this.$context : null;
            if (ctx && ctx.type !== '$handler') {
                window.execute(ctx, viewPath ? { view: viewPath } : undefined);
                return;
            }
            window.execute(this, viewPath ? { view: viewPath } : undefined);
            return;
        }

        const module = await this.getModule();
        if (module?.execute) {
            return await module.execute.call(this, ...params);
        }

        if (this.short.includes('form') && window.execute) {
            window.execute(this);
            return;
        }
        const pageMatch = rawPath.match(/\/handlers\/pages\/([^/$]+)/);
        const rawSelf = this[R]?.target || this;
        const hasOwnCtx = Object.prototype.hasOwnProperty.call(rawSelf, '$context') || Object.prototype.hasOwnProperty.call(this, '$context');
        const ctx = hasOwnCtx ? await this.$context : null;
        const url = (pageMatch && ctx && ctx.type !== '$handler')
            ? `${ctx.short || ctx.path || ''}/~/handlers/pages/${pageMatch[1]}/`
            : `${this.short}/`;
        window.open(encodeURI(url), '_blank');
    }
    async showSettings(...params) {
        const module = await this.getModule();
        if (module.showSettings) {
            return await module.showSettings.call(this, ...params);
        }
    }
    get hasSettings() {
        if (this.DATA?.hasSettings != null)
            return Boolean(this.DATA.hasSettings);
        return new AsyncPromise(async () => {
            try {
                const module = await this.getModule();
                return typeof module?.showSettings === 'function';
            } catch {
                return false;
            }
        });
    }
    async getModule() {
        const $item = Reactor.activate(this);
        $item.$context = await $item.$context;
        const module = await import(`${this._baseImportPath($item)}/~/class.js`);
        return module.default;
    }
}
