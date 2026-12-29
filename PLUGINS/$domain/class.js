export default {
    label: 'Плагины',
    icon: 'carbon:cube',
    rootSection: true,
    showTreeCount: true,
    form: 'marketplace',
    container: true,
    modulesContainer: true,
    groupByCategory: true,
    rootBossOnly: true,
    createBossOnly: true,
    allowTypes: '$plugin',
    mainTreeChildren: ['$domain', '$folder', '$plugin'],
    ACCESS: {
        mcp_catalog: 'read',
        mentions_catalog: 'read',
        mcp_inspect: 'read',
        mcp_install: 'write',
        mcp_toggle: 'write',
        mcp_remove: 'write',
        marketplace_installed: 'read',
        marketplace_catalog: 'user',
        marketplace_my_stats: 'read',
        marketplace_buy: 'admin',
        marketplace_update: 'admin',
        wallet_summary: 'read',
        wallet_topup: 'admin',
        wallet_withdraw: 'admin',
    },
    EFFECTS: {
        marketplace_catalog: 'read',
    },

    /** Быстрый каталог @-упоминаний (навыки, субагенты, инструменты и MCP) для work-prompt-bar. */
    async mentions_catalog(params = {}) {
        const ext = await WORK_EXTENSIONS();
        return ext.getPromptMentionsCatalog(params.place || null);
    },

    /** Полный каталог MCP-серверов, коннекторов /PLUGINS и пресетов. */
    async mcp_catalog() {
        const ext = await WORK_EXTENSIONS();
        return ext.listMcpCatalog();
    },

    /** Установить MCP-сервер (из JSON mcpServers, пресета или полей формы) в /PLUGINS/<id>. */
    async mcp_install(params = {}) {
        const ext = await WORK_EXTENSIONS();
        const payload = parsePostPayload(params);
        const res = await ext.installMcpServers(payload, { session: params.session });
        await resetAgentScopeCache();
        return res;
    },

    /** Включить/выключить MCP-сервер или коннектор в /MODULES. */
    async mcp_toggle(params = {}) {
        const ext = await WORK_EXTENSIONS();
        const payload = parsePostPayload(params);
        const res = await ext.setMcpServerEnabled({ id: payload.id || params.id, enabled: payload.enabled ?? params.enabled }, { session: params.session });
        await resetAgentScopeCache();
        return res;
    },

    /** Удалить MCP-сервер из /MODULES. */
    async mcp_remove(params = {}) {
        const ext = await WORK_EXTENSIONS();
        const payload = parsePostPayload(params);
        const res = await ext.removeMcpServer({ id: payload.id || params.id }, { session: params.session });
        await resetAgentScopeCache();
        return res;
    },

    /** Проверить соединение с MCP-сервером и получить список его инструментов (tools/list). */
    async mcp_inspect(params = {}) {
        const ext = await WORK_EXTENSIONS();
        const payload = parsePostPayload(params);
        return ext.inspectMcpServer({ id: payload.id || params.id, place: payload.place || params.place }, { session: params.session });
    },

    /** Список локально установленных модулей в `/PLUGINS`. */
    async marketplace_installed() {
        const mp = await WORK_MARKETPLACE();
        const rootDir = globalThis.WORK?.real_dir || process.cwd();
        const items = await mp.listInstalledModules(this.real_dir, { rootDir });
        return {
            ok: true,
            rootPath: this.path,
            hubUrl: mp.resolveMarketplaceHubUrl({ rootDir }),
            items,
        };
    },

    /** Витрина Маркетплейса WORK (с учётом локально развёрнутого хаба, если задан). */
    async marketplace_catalog(params = {}) {
        const mp = await WORK_MARKETPLACE();
        const payload = parsePostPayload(params);
        const rootDir = globalThis.WORK?.real_dir || process.cwd();
        try {
            const res = await mp.fetchMarketplaceCatalog({
                hubUrl: payload.hubUrl || '',
                rootDir,
                query: payload.q || payload.query || '',
                category: payload.category || '',
                kind: payload.kind || '',
            });
            return { ok: true, ...res };
        }
        catch (err) {
            return {
                ok: false,
                offline: true,
                error: String(err?.message || err),
                hubUrl: mp.resolveMarketplaceHubUrl({ rootDir, overrideUrl: payload.hubUrl || '' }),
                items: [],
            };
        }
    },

    /** Статистика продаж опубликованных модулей текущего владельца. */
    async marketplace_my_stats(params = {}) {
        const mp = await WORK_MARKETPLACE();
        const payload = parsePostPayload(params);
        const rootDir = globalThis.WORK?.real_dir || process.cwd();
        try {
            return await mp.fetchMyMarketplaceStats({ hubUrl: payload.hubUrl || '', rootDir });
        }
        catch (err) {
            return { ok: false, offline: true, error: String(err?.message || err), items: [] };
        }
    },

    /** Купить и установить модуль из Маркетплейса WORK (списание с work-wallet + Ed25519 лицензия). */
    async marketplace_buy(params = {}) {
        await this.assertAccess(params, this.constructor.ACCESS_LEVEL.BOSS);
        const mp = await WORK_MARKETPLACE();
        const payload = parsePostPayload(params);
        const rootDir = globalThis.WORK?.real_dir || process.cwd();
        const pathMod = await import('node:path');
        const { pathToFileURL } = await import('node:url');
        const { isRealRootBoss } = await import(pathToFileURL(pathMod.join(rootDir, 'sources/server/class/archive.js')).href);
        const rootBoss = await isRealRootBoss(this, params).catch(() => false);
        const res = await mp.buyAndInstallModule({
            moduleId: payload.moduleId,
            hubUrl: payload.hubUrl || '',
            rootDir,
            modulesRootDir: this.real_dir,
            kind: payload.kind || payload.itemKind || '',
            rootBoss,
            enforcePermissions: true,
        });
        // Модель: после стандартной установки (веса + обвязка) готовим среду Python, чтобы модель заработала сразу.
        if (res?.kind === 'model' && res?.targetDir) {
            try {
                const { ensureModelPythonRuntime } = await import(pathToFileURL(pathMod.join(rootDir, 'sources/modules/trainer/local-engine.js')).href);
                res.pythonProvision = await ensureModelPythonRuntime({ targetDir: res.targetDir, moduleId: res.moduleId, rootDir });
            }
            catch (e) {
                res.pythonProvision = { ok: false, error: String(e?.message || e) };
            }
        }
        await resetAgentScopeCache();
        this.resetSubtree?.();
        this.reset?.();
        await syncPluginClassesAfterPluginChange();
        return res;
    },

    /** Бесплатно обновить ранее купленный модуль (без потери #secret и проектных копий). */
    async marketplace_update(params = {}) {
        await this.assertAccess(params, this.constructor.ACCESS_LEVEL.BOSS);
        const mp = await WORK_MARKETPLACE();
        const payload = parsePostPayload(params);
        const rootDir = globalThis.WORK?.real_dir || process.cwd();
        const relPath = String(payload.relPath || '').replace(/^\/+|\/+$/g, '');
        if (!relPath || relPath.includes('..'))
            throw new Error('Некорректный относительный путь модуля');
        const targetDir = `${this.real_dir}/${relPath}`;
        const res = await mp.updateInstalledModule({
            moduleId: payload.moduleId,
            targetDir,
            hubUrl: payload.hubUrl || '',
            rootDir,
        });
        await resetAgentScopeCache();
        const target = await this.get_item(relPath).catch(() => null);
        if (target && !Array.isArray(target) && typeof target.resetSubtree === 'function')
            target.resetSubtree();
        else
            this.resetSubtree?.();
        this.reset?.();
        await syncPluginClassesAfterPluginChange();
        return res;
    },

    /** Баланс, операции и заявки на вывод `work-wallet`. */
    async wallet_summary(params = {}) {
        const mp = await WORK_MARKETPLACE();
        const payload = parsePostPayload(params);
        const rootDir = globalThis.WORK?.real_dir || process.cwd();
        try {
            return await mp.fetchWalletSummary({ hubUrl: payload.hubUrl || '', rootDir });
        }
        catch (err) {
            return {
                ok: false,
                offline: true,
                error: String(err?.message || err),
                balance: 0,
                transactions: [],
                withdrawals: [],
            };
        }
    },

    /** Пополнить `work-wallet` (ЮKassa или счёт-договор). */
    async wallet_topup(params = {}) {
        await this.assertAccess(params, this.constructor.ACCESS_LEVEL.BOSS);
        const mp = await WORK_MARKETPLACE();
        const payload = parsePostPayload(params);
        const rootDir = globalThis.WORK?.real_dir || process.cwd();
        return mp.requestWalletTopup({
            hubUrl: payload.hubUrl || '',
            rootDir,
            amount: payload.amount,
            paymentMethod: payload.paymentMethod || 'yookassa',
        });
    },

    /** Создать заявку на вывод средств из `work-wallet` в фиат (от 1 000 ₽). */
    async wallet_withdraw(params = {}) {
        await this.assertAccess(params, this.constructor.ACCESS_LEVEL.BOSS);
        const mp = await WORK_MARKETPLACE();
        const payload = parsePostPayload(params);
        const rootDir = globalThis.WORK?.real_dir || process.cwd();
        return mp.requestWalletWithdrawal({
            hubUrl: payload.hubUrl || '',
            rootDir,
            amount: payload.amount,
            requisites: payload.requisites || {},
        });
    },
};

function parsePostPayload(params = {}) {
    let post = params.post ?? params.body ?? params.data;
    if (typeof post === 'string' && post.trim()) {
        try { post = JSON.parse(post); } catch { /* keep as string */ }
    }
    return (post && typeof post === 'object' && !Array.isArray(post)) ? { ...params, ...post } : params;
}

/** Пересобрать проекцию `$data`-классов пользовательских плагинов, установленных в `/USERS`, после установки/обновления. */
async function syncPluginClassesAfterPluginChange() {
    try {
        const pathMod = await import('node:path');
        const { pathToFileURL } = await import('node:url');
        const rootDir = globalThis.WORK?.real_dir || process.cwd();
        const mod = await import(pathToFileURL(pathMod.join(rootDir, 'sources/server/class/plugin-project.js')).href);
        await mod.syncUsersPluginProjections({ rootDir });
        globalThis.WORK?.reset?.();
    }
    catch { /* вне сервера/без проекции */ }
}

/** Сбросить кэш области видимости инструментов агента после установки/обновления плагина или MCP. */
async function resetAgentScopeCache() {
    try {
        const pathMod = await import('node:path');
        const { pathToFileURL } = await import('node:url');
        const rootDir = globalThis.WORK?.real_dir || process.cwd();
        const svc = await import(pathToFileURL(pathMod.join(rootDir, 'sources/modules/agent/tools/services.js')).href);
        svc.resetServiceRegistry?.();
    }
    catch { /* вне сервера/без агента */ }
}
