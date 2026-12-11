/**
 * $module — базовый тип модуля WORK (корневой реестр модулей и установленные копии в проектах).
 *
 * Подтипы:
 *  - `$provider` — провайдер моделей ИИ (содержит модели `$ai`);
 *  - `$mcp` — MCP-коннектор (stdio / remote HTTP/SSE).
 *
 * Модуль может поставлять классы данных, прикладные методы (`SCHEMA`), навыки (`ai/skills/`)
 * и настройки подключения. Секреты хранятся только в `#secret/`.
 */
async function findModulesRoot() {
    const kids = (await globalThis.WORK?.children) || [];
    for (const k of kids) {
        await k?.init?.catch?.(() => null);
        if (k?.DATA?.modulesContainer === true)
            return k;
    }
    return null;
}

function parsePostPayload(params = {}) {
    let post = params.post ?? params.body ?? params.data;
    if (typeof post === 'string' && post.trim()) {
        try { post = JSON.parse(post); } catch { /* keep */ }
    }
    return (post && typeof post === 'object' && !Array.isArray(post)) ? { ...params, ...post } : params;
}

export default {
    label: 'Модуль',
    icon: 'odant:module',
    color: 'magenta',
    iconSize: 'medium',
    treeOrder: 15,
    form: 'system',
    allowCheck: true,
    mainTreeChildren: [],
    allowTypes: '$domain $module $catalog $struct $operation $register',

    ACCESS: {
        mentions_catalog: 'read',
        marketplace_state: 'write',
        marketplace_publish_local: 'admin',
        marketplace_save_meta: 'admin',
        marketplace_sync_hub: 'admin',
    },

    /** Быстрый каталог @-упоминаний для work-prompt-bar. */
    async mentions_catalog(params = {}) {
        const ext = await WORK_EXTENSIONS();
        return ext.getPromptMentionsCatalog(params.place || null);
    },

    /** Состояние модуля для вкладки «Система → Маркетплейс». */
    async marketplace_state(params = {}) {
        await this.assertAccess(params, this.constructor.ACCESS_LEVEL.BOSS);
        const mpMod = await WORK_MARKETPLACE();
        const rootMods = await findModulesRoot();
        const rootPath = rootMods?.path || '';
        const myPath = String(this.path || '');
        const isRootModule = Boolean(rootPath && myPath.startsWith(rootPath + '/'));
        const isProjectModule = !isRootModule;
        const ownClassFile = this.meta_folder ? `${this.meta_folder.real_dir}/class.js` : '';
        const ownObj = ownClassFile ? await mpMod.readClassObject(ownClassFile) : {};
        const relFromRoot = isRootModule ? myPath.slice(rootPath.length + 1) : '';
        const defaultCategory = isRootModule && relFromRoot.includes('/')
            ? relFromRoot.split('/')[0]
            : (this.parent?.DATA?.label || this.parent?.id || '');

        const meta = mpMod.normalizeMarketplaceMeta(ownObj?.marketplace || this.DATA?.marketplace || {}, {
            relPath: relFromRoot || this.id,
            id: this.id,
            category: defaultCategory,
            summary: ownObj?.description || this.DATA?.description || '',
        });

        const groups = [];
        if (rootMods) {
            const kids = (await rootMods.children) || [];
            for (const c of kids) {
                await c?.init?.catch?.(() => null);
                if (c?.DATA?.container === true && c.id && !c.id.startsWith('$'))
                    groups.push({ id: c.id, label: c.DATA?.label || c.id });
            }
        }

        const preview = isProjectModule && this.real_dir
            ? await mpMod.previewPublishModule(this.real_dir)
            : null;

        let licenseCheck = { valid: true };
        if (meta.source === 'purchased' || meta.licenseRequired) {
            const { checkModuleLicenseSync } = await import(process.cwd() + '/sources/modules/license/index.js').catch(() => ({}));
            if (typeof checkModuleLicenseSync === 'function')
                licenseCheck = checkModuleLicenseSync(meta.moduleId, { rootDir: globalThis.WORK?.real_dir || process.cwd() });
        }

        return {
            ok: true,
            path: myPath,
            id: this.id,
            label: this.DATA?.label || this.id,
            isRootModule,
            isProjectModule,
            ancestor: ownObj?.ancestor || this.DATA?.ancestor || '',
            marketplace: meta,
            isPurchased: meta.source === 'purchased',
            licenseCheck,
            preview,
            groups,
            hubUrl: mpMod.resolveMarketplaceHubUrl({ rootDir: globalThis.WORK?.real_dir || process.cwd() }),
        };
    },

    /** Опубликовать разработанный в проекте модуль в корневой реестр WORK (или обновить версию). */
    async marketplace_publish_local(params = {}) {
        // Публикация в корень WORK требует прав владельца корня `/`
        await globalThis.WORK.assertAccess(params, this.constructor.ACCESS_LEVEL.BOSS);
        const payload = parsePostPayload(params);
        const mpMod = await WORK_MARKETPLACE();
        const rootMods = await findModulesRoot();
        if (!rootMods?.real_dir)
            throw new Error('Корневой контейнер модулей не найден');
        const targetGroup = String(payload.targetGroup || '').trim();
        const targetId = String(payload.targetId || this.id || '').trim();
        const result = await mpMod.publishProjectModuleToRoot({
            projectModuleDir: this.real_dir,
            modulesRootDir: rootMods.real_dir,
            modulesRootPath: rootMods.path,
            targetGroup,
            targetId,
            clearStaticValues: payload.clearStaticValues !== false,
            keepStaticFieldIds: Array.isArray(payload.keepStaticFieldIds) ? payload.keepStaticFieldIds : [],
            bumpVersion: payload.bumpVersion === true,
            versionPart: payload.versionPart || 'patch',
            marketplaceOverrides: {
                summary: payload.summary,
                price: payload.price,
                category: targetGroup,
            },
        });
        this.reset?.();
        rootMods.reset?.();
        return result;
    },

    /** Сохранить метаданные продажи модуля (флаг «для продажи», цена, описание, версия). */
    async marketplace_save_meta(params = {}) {
        await this.assertAccess(params, this.constructor.ACCESS_LEVEL.BOSS);
        const payload = parsePostPayload(params);
        const mpMod = await WORK_MARKETPLACE();
        const rootMods = await findModulesRoot();
        const rootPath = rootMods?.path || '';
        const myPath = String(this.path || '');
        const isRootModule = Boolean(rootPath && myPath.startsWith(rootPath + '/'));
        if (!isRootModule && payload.forSale === true)
            throw new Error('Выставить на продажу можно только модуль, опубликованный в корневом реестре модулей');

        const ownClassFile = this.meta_folder ? `${this.meta_folder.real_dir}/class.js` : '';
        if (!ownClassFile)
            throw new Error('Метапапка модуля не найдена');
        const ownObj = await mpMod.readClassObject(ownClassFile);
        if (ownObj?.marketplace?.source === 'purchased' && payload.forSale === true)
            throw new Error('Купленный чужой модуль нельзя выставлять на продажу');

        const relFromRoot = isRootModule ? myPath.slice(rootPath.length + 1) : this.id;
        const nextMp = mpMod.normalizeMarketplaceMeta({
            ...(ownObj?.marketplace || {}),
            forSale: Boolean(payload.forSale),
            price: payload.price !== undefined ? Number(payload.price) : ownObj?.marketplace?.price,
            version: payload.version || ownObj?.marketplace?.version || '1.0.0',
            summary: payload.summary !== undefined ? String(payload.summary) : (ownObj?.marketplace?.summary || ownObj?.description || ''),
            category: payload.category || ownObj?.marketplace?.category || (relFromRoot.includes('/') ? relFromRoot.split('/')[0] : ''),
            tags: Array.isArray(payload.tags) ? payload.tags : (ownObj?.marketplace?.tags || []),
            updatedAt: Date.now(),
        }, {
            relPath: relFromRoot,
            id: this.id,
            allowFree: Boolean(ownObj?.marketplace?.official),
        });

        const nextObj = { ...ownObj, marketplace: nextMp };
        if (nextMp.forSale === true) {
            nextObj.subIcon = 'carbon:currency';
            nextObj.subIconColor = '#d97706';
        }
        else if (nextObj.subIcon === 'carbon:currency') {
            delete nextObj.subIcon;
            delete nextObj.subIconColor;
        }

        const post = mpMod.serializeClassObject(nextObj);
        await this.meta_folder.save_file({
            ...params,
            role: this.constructor.ROLES.BOSS,
            filename: 'class.js',
            post,
            ignore_save_logs: true,
        });
        this.reset?.();
        this.DATA = await this.import();
        return { ok: true, marketplace: nextMp };
    },

    /** Отправить (или снять) модуль на витрине центрального Маркетплейса WORK. */
    async marketplace_sync_hub(params = {}) {
        await this.assertAccess(params, this.constructor.ACCESS_LEVEL.BOSS);
        const payload = parsePostPayload(params);
        const mpMod = await WORK_MARKETPLACE();
        const rootMods = await findModulesRoot();
        const rootPath = rootMods?.path || '';
        const myPath = String(this.path || '');
        const isRootModule = Boolean(rootPath && myPath.startsWith(rootPath + '/'));
        if (!isRootModule)
            throw new Error('Синхронизировать с Маркетплейсом WORK можно только модуль из корневого реестра');

        const relFromRoot = myPath.slice(rootPath.length + 1);
        const ownClassFile = this.meta_folder ? `${this.meta_folder.real_dir}/class.js` : '';
        const ownObj = ownClassFile ? await mpMod.readClassObject(ownClassFile) : {};
        const mp = mpMod.normalizeMarketplaceMeta(ownObj?.marketplace || {}, { relPath: relFromRoot, id: this.id });
        const hubUrl = payload.hubUrl || '';
        const rootDir = globalThis.WORK?.real_dir || process.cwd();

        if (mp.forSale) {
            return mpMod.pushModuleToMarketplace({
                moduleDir: this.real_dir,
                relPath: relFromRoot,
                hubUrl,
                rootDir,
                overrides: mp,
            });
        }
        return mpMod.unpublishModuleFromMarketplace({
            moduleId: mp.moduleId,
            hubUrl,
            rootDir,
        });
    },
};
