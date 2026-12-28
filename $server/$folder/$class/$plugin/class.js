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

async function marketplaceCore() {
    return import(process.cwd() + '/sources/modules/marketplace/index.js');
}

/**
 * Посчитать активные точки установки плагина: проекты (включая вложенные подпроекты)
 * и корневой контейнер пользователей (`usersContainer`) — каждая занимает один слот лицензии.
 */
export async function countActiveProjectsWithPlugin(pluginItem, explicitUsed) {
    if (explicitUsed !== undefined && explicitUsed !== null && Number.isFinite(Number(explicitUsed)))
        return Math.max(0, Math.round(Number(explicitUsed)));
    const WORK = globalThis.WORK;
    if (!WORK || !pluginItem?.id)
        return 0;
    const installations = [];
    const seen = new Set();
    const collect = async (node, depth) => {
        if (!node || depth > 4)
            return;
        const key = node.path || node.id || '';
        if (key && seen.has(key))
            return;
        if (key)
            seen.add(key);
        let kids = [];
        try { kids = (await node.children) || []; } catch { kids = []; }
        for (const k of kids) {
            if (!k) continue;
            await k?.init?.catch?.(() => null);
            if (k.DATA?.usersContainer === true) {
                installations.push(k);
                continue;
            }
            if (k.DATA?.isProject === true) {
                installations.push(k);
                await collect(k, depth + 1);
            }
            else if (depth < 2 && k.DATA?.isRole !== true && k.DATA?.isUser !== true) {
                await collect(k, depth + 1);
            }
        }
    };
    await collect(WORK, 0);
    let used = 0;
    for (const container of installations) {
        let kids = [];
        try { kids = (await container.children) || []; } catch { kids = []; }
        for (const k of kids) {
            if (!k || k.id !== pluginItem.id)
                continue;
            await k.init?.catch?.(() => null);
            if (k.DATA?.disabled !== true)
                used += 1;
        }
    }
    return used;
}

async function computePluginPricingContext(item, params = {}) {
    const mp = await marketplaceCore();
    const ownClassFile = item.meta_folder ? `${item.meta_folder.real_dir}/class.js` : '';
    const ownObj = ownClassFile ? await mp.readClassObject(ownClassFile) : {};
    const rawMp = ownObj.marketplace && typeof ownObj.marketplace === 'object'
        ? ownObj.marketplace
        : (item.DATA?.marketplace && typeof item.DATA.marketplace === 'object' ? item.DATA.marketplace : {});
    const allowFree = rawMp.official === true;
    const mpMeta = mp.normalizeMarketplaceMeta(rawMp, {
        relPath: item.DATA?.relPath || item.id,
        id: item.id,
        allowFree,
    });
    const pricing = mp.normalizePricingPolicy(
        ownObj.pricing
        || rawMp.pricing
        || (rawMp.price !== undefined ? { price: rawMp.price } : {}),
        { allowFree },
    );
    const projectsUsed = await countActiveProjectsWithPlugin(item, params.projectsUsed);
    const quoteProjects = Math.max(2, projectsUsed || (Number(params.projects) || 2));
    const quote = mp.computePricingQuote(pricing, { projects: quoteProjects, allowFree });
    const rootDir = globalThis.WORK?.real_dir || process.cwd();
    const moduleId = mpMeta.moduleId || mp.slugifyModuleId(item.id);
    const licMod = await import(process.cwd() + '/sources/modules/license/index.js');
    const licenseCheck = licMod.checkModuleLicenseSync(moduleId, { rootDir });
    // Точка старта trial: фиксируется локально при первом подключении плагина
    // (#system/trial-start.json папки плагина) — trial работает автономно и не бывает вечным.
    let trialStartedAt = 0;
    if (pricing.trialDays > 0 && !licenseCheck?.license && item.meta_folder?.real_dir) {
        try {
            const fsm = await import('node:fs');
            const pathMod = await import('node:path');
            const trialFile = pathMod.join(item.meta_folder.real_dir, '#system', 'trial-start.json');
            try {
                const parsed = JSON.parse(fsm.readFileSync(trialFile, 'utf8'));
                trialStartedAt = Number(parsed?.startedAt) || 0;
            }
            catch { /* старт ещё не зафиксирован */ }
            if (!trialStartedAt) {
                trialStartedAt = Date.now();
                fsm.mkdirSync(pathMod.dirname(trialFile), { recursive: true });
                fsm.writeFileSync(trialFile, JSON.stringify({ startedAt: trialStartedAt, moduleId }, null, 2), 'utf8');
            }
        }
        catch { /* ФС недоступна — trial без якоря не активируется */ }
    }
    const licenseState = mp.evaluatePluginLicenseState({
        pricing,
        license: licenseCheck?.license || null,
        projectsUsed,
        allowFree,
        trialStartedAt,
    });
    return {
        mp,
        ownObj,
        mpMeta,
        pricing,
        quote,
        projectsUsed,
        moduleId,
        licenseCheck,
        licenseState,
        mode: mpMeta.source === 'purchased' ? 'card' : 'edit',
        rootDir,
    };
}

export default {
    workspaceGroup: { key: 'plugins', label: 'Плагины', color: '#7c3aed', icon: 'odant:module', order: 30 },
    workspaceStackLabel: 'Плагины',
    workspaceStackIcon: 'odant:module',
    typeLabel: 'Плагин',
    createLabel: 'плагин',
    createKind: 'plugin',
    createRegistry: 'marketplace',
    createInheritable: true,
    publishable: true,
    publishTarget: 'library',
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
        marketplace_check_version: 'read',
        marketplace_self_update: 'admin',
        plugin_pricing_state: 'write',
        plugin_pricing_save: 'admin',
        plugin_license_state: 'read',
    },

    /** Диагностика плагина: проверяет статус «красный», незаполненный собственный label и отсутствующий ancestor. */
    async diagnose() {
        const nodePath = this.path || '/';
        const findings = [];
        try {
            let ownLabel = '';
            let ownPricing = null;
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
                        if (ownObj.pricing && typeof ownObj.pricing === 'object')
                            ownPricing = ownObj.pricing;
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
            if (this.DATA?.marketplace?.forSale === true && !ownPricing)
                findings.push({
                    code: 'missing_plugin_pricing',
                    kind: 'idea',
                    severity: 'normal',
                    path: nodePath,
                    message: `У плагина «${this.DATA?.label || this.id}» не заполнен тариф в «Система → Прайс» — действует цена по умолчанию 100 ₽/мес за проект (первый проект бесплатно).`,
                });
            if (this.DATA?.marketplace?.source === 'purchased' && this.DATA?.marketplace?.moduleId) {
                const licMod = await import(process.cwd() + '/sources/modules/license/index.js').catch(() => ({}));
                if (typeof licMod.checkModuleLicenseSync === 'function') {
                    const lic = licMod.checkModuleLicenseSync(this.DATA.marketplace.moduleId, { rootDir: globalThis.WORK?.real_dir || process.cwd() });
                    if (lic?.grace) {
                        findings.push({
                            code: 'plugin_license_grace',
                            kind: 'anomaly',
                            severity: 'normal',
                            path: nodePath,
                            message: `Лицензия плагина «${this.DATA?.label || this.id}» истекла — действует grace-период. Пополните кошелёк, чтобы продлить лицензию.`,
                        });
                    }
                    else if (lic && !lic.valid && lic.expired) {
                        findings.push({
                            code: 'plugin_license_expired',
                            kind: 'defect',
                            severity: 'critical',
                            path: nodePath,
                            message: `Лицензия плагина «${this.DATA?.label || this.id}» истекла — методы плагина остановлены, данные пользователя сохранены и доступны на чтение и экспорт.`,
                        });
                    }
                }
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

    /** Карточка «Прайс»: редактор тарифа автора или read-only лицензия покупателя. */
    async plugin_pricing_state(params = {}) {
        await this.assertAccess(params, this.constructor.ACCESS_LEVEL.BOSS);
        const payload = parsePostPayload(params);
        const ctx = await computePluginPricingContext(this, payload);
        const authorBlock = ctx.ownObj?.author || ctx.mpMeta?.author || null;
        return {
            ok: true,
            path: this.path || '/',
            id: this.id,
            label: this.DATA?.label || ctx.ownObj?.label || this.id,
            moduleId: ctx.moduleId,
            mode: ctx.mode,
            pricing: ctx.pricing,
            quote: ctx.quote,
            author: authorBlock,
            authorVerified: authorBlock ? ctx.mp.verifyPluginAuthorship(authorBlock) : false,
            licenseCheck: ctx.licenseCheck,
            licenseState: ctx.licenseState,
            projectsUsed: ctx.projectsUsed,
            hubUrl: ctx.mp.resolveMarketplaceHubUrl({ rootDir: ctx.rootDir }),
        };
    },

    /** Сохранить тарифную политику (блок pricing) автором своего плагина. */
    async plugin_pricing_save(params = {}) {
        await this.assertAccess(params, this.constructor.ACCESS_LEVEL.BOSS);
        const payload = parsePostPayload(params);
        const ctx = await computePluginPricingContext(this, payload);
        if (ctx.mpMeta.source === 'purchased')
            throw new Error('Купленный чужой плагин нельзя переоценивать — тариф задаёт его автор');
        const ownClassFile = this.meta_folder ? `${this.meta_folder.real_dir}/class.js` : '';
        if (!ownClassFile)
            throw new Error('Метапапка плагина не найдена');
        const allowFree = Boolean(ctx.ownObj?.marketplace?.official === true);
        const rawInput = payload.pricing && typeof payload.pricing === 'object' ? payload.pricing : payload;
        const requestedPrice = rawInput.price !== undefined ? Number(rawInput.price) : ctx.pricing.price;
        if (!allowFree && Number.isFinite(requestedPrice) && requestedPrice > 0 && requestedPrice < 100)
            throw new Error('Минимальная цена авторского плагина — 100 ₽');
        const nextPricing = ctx.mp.normalizePricingPolicy({
            ...ctx.pricing,
            ...(rawInput.model !== undefined ? { model: rawInput.model } : {}),
            ...(rawInput.period !== undefined ? { period: rawInput.period } : {}),
            ...(rawInput.unit !== undefined ? { unit: rawInput.unit } : {}),
            ...(rawInput.freeProjects !== undefined ? { freeProjects: rawInput.freeProjects } : {}),
            ...(rawInput.trialDays !== undefined ? { trialDays: rawInput.trialDays } : {}),
            ...(rawInput.price !== undefined ? { price: rawInput.price } : {}),
            ...(rawInput.yearlyDiscountPercent !== undefined ? { yearlyDiscountPercent: rawInput.yearlyDiscountPercent } : {}),
            ...(rawInput.paidMajor !== undefined ? { paidMajor: rawInput.paidMajor !== false } : {}),
            updatedAt: Date.now(),
        }, { allowFree });
        const nextObj = { ...ctx.ownObj, pricing: nextPricing };
        if (nextObj.marketplace && typeof nextObj.marketplace === 'object') {
            nextObj.marketplace = { ...nextObj.marketplace, price: nextPricing.price, pricing: nextPricing };
        }
        const post = ctx.mp.serializeClassObject(nextObj);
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
        return { ok: true, pricing: nextPricing, quote: ctx.mp.computePricingQuote(nextPricing, { projects: Math.max(2, ctx.projectsUsed || 2), allowFree }) };
    },

    /** Текущее состояние лицензии плагина: слоты проектов, пробный период, grace-буфер. */
    async plugin_license_state(params = {}) {
        await this.init;
        const payload = parsePostPayload(params);
        const ctx = await computePluginPricingContext(this, payload);
        return {
            ok: true,
            id: this.id,
            moduleId: ctx.moduleId,
            pricing: ctx.pricing,
            projectsUsed: ctx.projectsUsed,
            licenseCheck: ctx.licenseCheck,
            licenseState: ctx.licenseState,
        };
    },

    /* Публикация и продавцовские операции поставляются плагином «Продавец» (PLUGINS/Seller). */

    /** Проверить наличие новой версии этого плагина в маркетплейсе. */
    async marketplace_check_version(params = {}) {
        await this.init;
        const mpMod = await WORK_MARKETPLACE();
        const rootDir = globalThis.WORK?.real_dir || process.cwd();
        const rootMods = await findModulesRoot();
        const modulesRootDir = rootMods?.real_dir || `${rootDir}/PLUGINS`;
        const mp = this.DATA?.marketplace || {};
        const curVer = this.DATA?.version ?? mp.version ?? 0;
        const myPath = String(this.path || '');
        const isRootModule = Boolean(rootMods?.path && myPath.startsWith(rootMods.path + '/'))
            || this.parent?.DATA?.modulesContainer === true;
        const moduleId = mp.moduleId || (isRootModule ? mpMod.slugifyModuleId(this.id) : '');
        if (!moduleId || mp.source === 'authored')
            return { ok: true, hasUpdate: false, version: String(curVer), localOnly: true };
        const res = await mpMod.checkPluginsUpdates({
            modulesRootDir,
            rootDir,
            moduleId,
            hubUrl: params.hubUrl || '',
        });
        const entry = res?.updates?.[0] || null;
        return {
            ok: true,
            moduleId,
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
        const mp = this.DATA?.marketplace || {};
        const rootMods = await findModulesRoot();
        const myPath = String(this.path || '');
        const isRootModule = Boolean(rootMods?.path && myPath.startsWith(rootMods.path + '/'))
            || this.parent?.DATA?.modulesContainer === true;
        const moduleId = mp.moduleId || (isRootModule ? mpMod.slugifyModuleId(this.id) : '');
        if (!moduleId || mp.source === 'authored')
            throw new Error('Плагин не привязан к маркетплейсу');
        let licenseRequired = Boolean(mp.licenseRequired);
        if (!mp.moduleId) {
            // Ещё не привязанный корневой плагин можно обновить только если на хабе он принадлежит нашему аккаунту.
            const cat = await mpMod.fetchMarketplaceCatalog({ hubUrl: params.hubUrl || '', rootDir }).catch(() => null);
            if (!cat)
                throw new Error('Каталог Маркетплейса недоступен — обновление невозможно');
            const remote = (Array.isArray(cat.items) ? cat.items : []).find(x => x.moduleId === moduleId);
            if (!remote)
                throw new Error(`Плагин «${moduleId}» не найден в Маркетплейсе`);
            const licMod = await import(process.cwd() + '/sources/modules/license/index.js').catch(() => ({}));
            const sysMod = await import(process.cwd() + '/sources/host/system-dir.js').catch(() => ({}));
            const binding = typeof licMod.loadOwnerTokenBinding === 'function' && typeof sysMod.rootSystemDir === 'function'
                ? licMod.loadOwnerTokenBinding(sysMod.rootSystemDir(rootDir))
                : null;
            const ownAccount = String(binding?.accountId || '').trim();
            const remoteAuthor = String(remote.authorAccountId || '').trim();
            if (!ownAccount || !remoteAuthor || ownAccount !== remoteAuthor)
                throw new Error('Обновление доступно только автору плагина или после привязки к Маркетплейсу');
            licenseRequired = false;
        }
        if (licenseRequired) {
            const { checkModuleLicenseSync } = await import(process.cwd() + '/sources/modules/license/index.js').catch(() => ({}));
            if (typeof checkModuleLicenseSync === 'function') {
                const lic = checkModuleLicenseSync(moduleId, { rootDir });
                if (!lic?.valid)
                    throw new Error('Для обновления требуется активная лицензия плагина в маркетплейсе');
            }
        }
        const res = await mpMod.updateInstalledModule({
            moduleId,
            targetDir: this.real_dir,
            hubUrl: params.hubUrl || '',
            rootDir,
        });
        this.resetSubtree?.();
        this.reset?.();
        try {
            const { pathToFileURL } = await import('node:url');
            const proj = await import(pathToFileURL(`${rootDir}/sources/server/class/plugin-project.js`).href);
            const projected = await proj.syncPluginProjectionForItem?.(this, { rootDir });
            if (projected)
                globalThis.WORK?.reset?.();
        }
        catch { /* вне сервера/без проекции */ }
        return res;
    },
};
