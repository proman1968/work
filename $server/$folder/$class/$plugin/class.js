/**
 * $plugin — базовый тип плагина WORK (корневой реестр плагинов и установленные копии в проектах).
 *
 * Плагин может поставлять классы данных, прикладные методы (`SCHEMA`), навыки (`ai/skills/`),
 * агента (`ai/AGENT.md`), MCP-подключение (`mcp: true` / `ai/mcp.json`) и настройки.
 * Секреты хранятся только в `#system/`.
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
    label: 'Плагин',
    createLabel: 'плагин',
    createKind: 'plugin',
    createRegistry: 'marketplace',
    createInheritable: true,
    icon: 'odant:module',
    color: 'magenta',
    iconSize: 'medium',
    treeOrder: 15,
    form: 'system',
    allowCheck: true,
    fallbackLabelToId: true,
    mainTreeChildren: [],
    allowTypes: '$catalog $virtual $struct $operation $register $account',

    ACCESS: {
        diagnose: 'read',
        mentions_catalog: 'read',
        mcp_list_tools: 'read',
        mcp_call_tool: 'write',
        mcp_inspect: 'read',
        marketplace_state: 'write',
        marketplace_check_version: 'read',
        marketplace_self_update: 'admin',
        marketplace_publish_local: 'admin',
        marketplace_save_meta: 'admin',
        marketplace_sync_hub: 'admin',
    },

    /** Диагностика плагина: проверяет статус «красный», незаполненный собственный label и отсутствующий ancestor. */
    async diagnose() {
        const nodePath = this.path || '/';
        const findings = [];
        try {
            let ownLabel = '';
            let ownAnc = typeof this.DATA?.ancestor === 'string' ? this.DATA.ancestor.trim() : '';
            try {
                const fs = await import('node:fs');
                const pathMod = await import('node:path');
                const metaDir = this.meta_folder?.real_dir || (this.real_dir && this.type ? pathMod.join(this.real_dir, this.type) : '');
                const clsFile = metaDir ? pathMod.join(metaDir, 'class.js') : '';
                if (clsFile && fs.existsSync(clsFile)) {
                    const txt = fs.readFileSync(clsFile, 'utf-8');
                    const ownObj = await this.constructor?.importScript?.(txt, nodePath).catch(() => null);
                    if (ownObj && typeof ownObj === 'object') {
                        if (typeof ownObj.label === 'string')
                            ownLabel = ownObj.label.trim();
                        if (typeof ownObj.ancestor === 'string' && ownObj.ancestor.trim())
                            ownAnc = ownObj.ancestor.trim();
                    }
                }
            }
            catch { /* ignore */ }
            if (ownAnc && globalThis.WORK?.get_item) {
                const ancItem = await globalThis.WORK.get_item(ownAnc).catch(() => null);
                if (!ancItem) {
                    findings.push({
                        code: 'missing_plugin_ancestor',
                        kind: 'defect',
                        severity: 'normal',
                        path: nodePath,
                        message: `У плагина «${this.DATA?.label || this.id}» указан отсутствующий предок (ancestor: ${ownAnc}).`,
                    });
                }
            }
            if (!ownLabel && !ownAnc) {
                findings.push({
                    code: 'missing_plugin_label',
                    kind: 'defect',
                    severity: 'normal',
                    path: nodePath,
                    message: `У плагина «${this.id}» не задано название (label) в class.js — отображается имя папки.`,
                });
            }
            if (this.DATA?.disabled === true)
                return { ok: true, path: nodePath, findings };
            if (this.moduleStatus === 'red') {
                const label = String(this.DATA?.label || this.label || this.id || nodePath);
                const reason = String(this.moduleStatusReason || '').trim();
                findings.push({
                    code: 'plugin_connection_error',
                    kind: 'defect',
                    severity: 'critical',
                    path: nodePath,
                    message: `Плагин «${label}» включён, но нет связи или произошла ошибка подключения${reason ? ': ' + reason : ''}.`,
                });
            }
        }
        catch { /* ignore */ }
        return { ok: true, path: nodePath, findings };
    },

    /** Быстрый каталог @-упоминаний для work-prompt-bar. */
    async mentions_catalog(params = {}) {
        const ext = await WORK_EXTENSIONS();
        return ext.getPromptMentionsCatalog(params.place || null);
    },

    /** Список инструментов MCP-сервера (JSON-RPC tools/list). */
    async mcp_list_tools(params = {}) {
        const { pathToFileURL } = await import('node:url');
        const pathMod = await import('node:path');
        const mod = await import(pathToFileURL(pathMod.join(process.cwd(), 'sources/modules/agent/mcp-client.js')).href);
        return mod.listNodeMcpTools(this, params);
    },

    /** Вызов инструмента MCP-сервера (JSON-RPC tools/call). */
    async mcp_call_tool(params = {}) {
        const { pathToFileURL } = await import('node:url');
        const pathMod = await import('node:path');
        const mod = await import(pathToFileURL(pathMod.join(process.cwd(), 'sources/modules/agent/mcp-client.js')).href);
        return mod.callNodeMcpTool(this, params);
    },

    /** Проверить подключение к этому MCP-серверу и вернуть список инструментов. */
    async mcp_inspect(params = {}) {
        const res = await this.mcp_list_tools(params);
        if (res?.error)
            return { id: this.id, ok: false, error: String(res.error), tools: [] };
        const tools = Array.isArray(res?.tools) ? res.tools.map(t => ({
            name: t.fullName || t.name,
            serverId: t.serverId || this.id,
            agentToolName: `mcp_${this.id}_${t.name}`.replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 64),
            description: t.description || '',
            required: Array.isArray(t.inputSchema?.required) ? t.inputSchema.required : [],
        })) : [];
        return { id: this.id, ok: true, tools };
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

        const classVersion = ownObj?.version ?? this.DATA?.version ?? ownObj?.marketplace?.version ?? 0;
        const meta = mpMod.normalizeMarketplaceMeta(ownObj?.marketplace || this.DATA?.marketplace || {}, {
            relPath: relFromRoot || this.id,
            id: this.id,
            category: defaultCategory,
            summary: ownObj?.description || this.DATA?.description || '',
            version: classVersion,
        });
        meta.version = String(classVersion);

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
            version: classVersion,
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
        const curNumVer = typeof ownObj?.version === 'number' && Number.isFinite(ownObj.version) && ownObj.version >= 0
            ? Math.trunc(ownObj.version)
            : (/^\d+$/.test(String(ownObj?.version ?? '').trim()) ? Number(ownObj.version) : null);
        const nextVer = curNumVer != null ? curNumVer + 1 : 1;
        const nextMp = mpMod.normalizeMarketplaceMeta({
            ...(ownObj?.marketplace || {}),
            forSale: Boolean(payload.forSale),
            price: payload.price !== undefined ? Number(payload.price) : ownObj?.marketplace?.price,
            version: String(nextVer),
            summary: payload.summary !== undefined ? String(payload.summary) : (ownObj?.marketplace?.summary || ownObj?.description || ''),
            category: payload.category || ownObj?.marketplace?.category || (relFromRoot.includes('/') ? relFromRoot.split('/')[0] : ''),
            tags: Array.isArray(payload.tags) ? payload.tags : (ownObj?.marketplace?.tags || []),
            updatedAt: Date.now(),
        }, {
            relPath: relFromRoot,
            id: this.id,
            allowFree: Boolean(ownObj?.marketplace?.official),
            version: nextVer,
        });

        const nextObj = { ...ownObj, version: nextVer, marketplace: nextMp };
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
            _skipVersionBump: true,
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

    /** Проверить наличие новой версии этого плагина в маркетплейсе. */
    async marketplace_check_version(params = {}) {
        await this.init;
        const mpMod = await WORK_MARKETPLACE();
        const rootDir = globalThis.WORK?.real_dir || process.cwd();
        const rootMods = await findModulesRoot();
        const modulesRootDir = rootMods?.real_dir || `${rootDir}/PLUGINS`;
        const mp = this.DATA?.marketplace;
        const curVer = this.DATA?.version ?? mp?.version ?? 0;
        if (!mp || !mp.moduleId || mp.source === 'authored')
            return { ok: true, hasUpdate: false, version: String(curVer), localOnly: true };
        const res = await mpMod.checkPluginsUpdates({
            modulesRootDir,
            rootDir,
            moduleId: mp.moduleId,
            hubUrl: params.hubUrl || '',
        });
        const entry = res?.updates?.[0] || null;
        return {
            ok: true,
            moduleId: mp.moduleId,
            currentVersion: String(entry?.currentVersion ?? curVer),
            latestVersion: String(entry?.latestVersion ?? curVer),
            hasUpdate: Boolean(entry?.hasUpdate),
            hasLicense: entry?.hasLicense !== false,
        };
    },

    /** Обновить этот плагин из маркетплейса (только для босса). */
    async marketplace_self_update(params = {}) {
        await this.init;
        await this.assertAccess(params, this.constructor.ACCESS_LEVEL.BOSS);
        const mpMod = await WORK_MARKETPLACE();
        const rootDir = globalThis.WORK?.real_dir || process.cwd();
        const mp = this.DATA?.marketplace;
        if (!mp || !mp.moduleId || mp.source === 'authored')
            throw new Error('Плагин не привязан к маркетплейсу');
        if (mp.licenseRequired) {
            const { checkModuleLicenseSync } = await import(process.cwd() + '/sources/modules/license/index.js').catch(() => ({}));
            if (typeof checkModuleLicenseSync === 'function') {
                const lic = checkModuleLicenseSync(mp.moduleId, { rootDir });
                if (!lic?.valid)
                    throw new Error('Для обновления требуется активная лицензия плагина в маркетплейсе');
            }
        }
        const res = await mpMod.updateInstalledModule({
            moduleId: mp.moduleId,
            targetDir: this.real_dir,
            hubUrl: params.hubUrl || '',
            rootDir,
        });
        this.reset?.();
        return res;
    },
};
