/**
 * Серверный плагин «Маркетплейс WORK».
 * Не входит в клиентский дистрибутив (`excludeFromDistro: true`, `marketplaceHub: true`), по умолчанию отключён.
 *
 * Объединяет:
 *  - HTTP API `/api/marketplace/*`, `/api/wallet/*` и клиентские методы «Личного кабинета» (`client_marketplace_*`);
 *  - публикацию цифровых товаров 7 каноничных видов (`project|plugin|class|model|role|skill|agent`) в едином `.zip` (`work-class-archive`);
 *  - премодерацию сторонних авторов и автопубликацию доверенных издателей;
 *  - бесплатную установку (`0 ₽`) по `instanceId` и платные покупки через `work-wallet` (70/30) + Ed25519 `WORK-MOD-LIC-v1`;
 *  - тарифные политики `pricing` (дефолт 100 ₽/мес за проект, 1-й проект бесплатно), подписки, слоты проектов и зависимости `requires`.
 */
const _hubInstances = new Map();

/** Аккаунт клиента по сессии WORK: uid → профиль $user (email, hubAccountId). */
async function resolveClientAccountId(params = {}) {
    const [fs, path] = await Promise.all([import('node:fs'), import('node:path')]);
    const uid = String(params?.session?.uid || '').trim();
    if (!uid)
        throw new Error('Требуется вход в учётную запись WORK');
    const userMetaName = '$' + 'user';
    const rootDir = globalThis.WORK?.real_dir || process.cwd();
    const usersRel = String(globalThis.WORK?.DATA?.users || 'USERS').replace(/^\/+/, '');
    const file = path.join(rootDir, usersRel, uid, userMetaName, 'class.js');
    let email = '';
    let hubAccountId = '';
    try {
        if (fs.existsSync(file)) {
            const txt = fs.readFileSync(file, 'utf-8');
            const m = /email\s*:\s*["']([^"']+)["']/.exec(txt);
            if (m) email = m[1].trim().toLowerCase();
            const m2 = /hubAccountId\s*:\s*["']([^"']+)["']/.exec(txt);
            if (m2) hubAccountId = m2[1].trim();
        }
    }
    catch { /* профиль не прочитан */ }
    if (!email && params?.session?.email)
        email = String(params.session.email).trim().toLowerCase();
    if (!hubAccountId && email) {
        const { createHash } = await import('node:crypto');
        hubAccountId = 'USR-' + createHash('sha256').update(email).digest('hex').slice(0, 10).toUpperCase();
    }
    if (!hubAccountId)
        throw new Error('Профиль пользователя не привязан к аккаунту сервера поддержки');
    return { uid, email, accountId: hubAccountId };
}

function readMarkdownHeading(file, fs) {
    try {
        const m = fs.readFileSync(file, 'utf-8').match(/^\s*#\s+(.+)$/m);
        return m ? m[1].trim() : '';
    }
    catch { return ''; }
}

/**
 * Собрать официальные товары по дереву WORK (по метаданным узлов, без списков имён):
 *  - навыки/субагенты из стандартных пакетов `ai/skills` и `ai/agents`;
 *  - роли (`DATA.isRole`), классы данных (`DATA.hubEntity`), локальные модели (`type === '$ai'`);
 *  - готовая конфигурация проекта (`DATA.isProject && DATA.marketplaceOfficial === true`).
 * Плагины с `excludeFromDistro: true` собирает движок Маркетплейса отдельно по флагу.
 */
export async function collectOfficialSeedItems({ rootDir = globalThis.WORK?.real_dir || process.cwd(), work = globalThis.WORK } = {}) {
    const [fs, path] = await Promise.all([import('node:fs'), import('node:path')]);
    const items = [];
    const seen = new Set();
    const relOf = (abs) => (abs ? path.relative(rootDir, abs).replace(/\\/g, '/') : '');
    const add = (key, item) => {
        if (seen.has(key))
            return;
        seen.add(key);
        items.push(item);
    };
    const scanAi = (node) => {
        // Пакеты ai/ лежат у корня узла (например, $server/ai) или в метапапке ($plugin/ai, $role/ai)
        const dirs = [...new Set([node?.real_dir, node?.meta_folder?.real_dir].filter(Boolean))];
        if (!dirs.length)
            return;
        for (const dir of dirs) {
            const aiDir = path.join(dir, 'ai');
            const skillsDir = path.join(aiDir, 'skills');
            if (fs.existsSync(skillsDir)) {
                for (const ent of fs.readdirSync(skillsDir, { withFileTypes: true })) {
                    if (!ent.isDirectory())
                        continue;
                    const absDir = path.join(skillsDir, ent.name);
                    const md = path.join(absDir, 'SKILL.md');
                    if (!fs.existsSync(md))
                        continue;
                    add('skill:' + absDir, {
                        kind: 'skill', absDir, moduleId: 'skill-' + ent.name,
                        label: readMarkdownHeading(md, fs) || ent.name,
                        category: 'Навыки', folderName: ent.name, relLabel: relOf(absDir),
                    });
                }
            }
            const agentsDir = path.join(aiDir, 'agents');
            if (fs.existsSync(agentsDir)) {
                for (const ent of fs.readdirSync(agentsDir, { withFileTypes: true })) {
                    if (!ent.isFile() || !/\.md$/i.test(ent.name) || /^readme\.md$/i.test(ent.name))
                        continue;
                    const id = ent.name.replace(/\.md$/i, '');
                    const agentFile = path.join(agentsDir, ent.name);
                    add('agent:' + agentFile, {
                        kind: 'agent', agentFile, moduleId: 'agent-' + id,
                        label: readMarkdownHeading(agentFile, fs) || id,
                        category: 'Субагенты', folderName: id, relLabel: relOf(agentFile),
                    });
                }
            }
        }
    };
    const visit = async (node, depth) => {
        if (!node || depth > 5)
            return;
        const nodeId = String(node.id || '');
        if (!nodeId || nodeId[0] === '$' || nodeId[0] === '.' || nodeId[0] === '#' || nodeId === 'node_modules')
            return;
        if (node.type === '$file')
            return;
        await node.init?.catch?.(() => null);
        const data = node.DATA || {};
        scanAi(node);
        if (data.isRole === true) {
            if (node.real_dir)
                add('role:' + node.real_dir, { kind: 'role', absDir: node.real_dir, category: 'Роли', folderName: node.id, relLabel: relOf(node.real_dir) });
            return;
        }
        if (data.hubEntity) {
            if (node.real_dir)
                add('class:' + node.real_dir, { kind: 'class', absDir: node.real_dir, category: 'Классы данных', folderName: node.id, relLabel: relOf(node.real_dir) });
            return;
        }
        if (node.type === '$ai') {
            if (node.real_dir)
                add('model:' + node.real_dir, { kind: 'model', absDir: node.real_dir, category: 'ИИ-модели', folderName: node.id, provider: node.$parent?.id || '', relLabel: relOf(node.real_dir) });
            return;
        }
        if (data.isProject === true && data.marketplaceOfficial === true && node.real_dir) {
            add('project:' + node.real_dir, {
                kind: 'project', absDir: node.real_dir, category: 'Конфигурации',
                folderName: node.id || 'project', moduleId: `project-${node.id || 'project'}`, relLabel: relOf(node.real_dir),
            });
        }
        const kids = (await Promise.resolve(node.children).catch(() => [])) || [];
        for (const kid of kids) {
            if (!kid)
                continue;
            const kidId = String(kid.id || '');
            if (!kidId || kidId[0] === '$' || kidId[0] === '.' || kidId[0] === '#' || kidId === 'node_modules')
                continue;
            if (kid.type === '$file')
                continue;
            await kid.init?.catch?.(() => null);
            const kd = kid.DATA || {};
            if (kd.excludeFromDistro === true && kid.type === '$plugin')
                continue;
            if (kd.isUser === true)
                continue;
            await visit(kid, depth + 1);
        }
    };
    const roots = (await Promise.resolve(work?.children).catch(() => [])) || [];
    for (const root of roots) {
        if (!root)
            continue;
        const rootId = String(root.id || '');
        if (!rootId || rootId[0] === '.' || rootId[0] === '#' || rootId === 'node_modules')
            continue;
        if (root.type === '$file' || root.type === '$server')
            continue; // пакеты ai/ у сервера уже собраны; служебные файлы/скрытые папки не обходим
        await root.init?.catch?.(() => null);
        const data = root.DATA || {};
        scanAi(root);
        if (data.modulesContainer === true) {
            const kids = (await Promise.resolve(root.children).catch(() => [])) || [];
            for (const kid of kids) {
                if (!kid || kid.type === '$file')
                    continue;
                await kid.init?.catch?.(() => null);
                scanAi(kid);
            }
            continue;
        }
        if (data.usersContainer === true)
            continue;
        if (root.type !== '$domain')
            continue;
        await visit(root, 1);
    }
    return items;
}

/** Получить ключ подписи Хаба у соседнего плагина licensing по внутреннему методу `_licensing_hub_signing_key` (без чтения чужого #system). */
async function resolveLicensingAuthorityKey(modItem) {
    const container = modItem?.$parent || null;
    if (!container)
        return { privateKey: '', publicKey: '' };
    let licensingItem = null;
    try {
        const kids = (await Promise.resolve(container.children || container.items || []).catch(() => [])) || [];
        for (const k of kids) {
            if (!k || k === modItem)
                continue;
            await k.init?.catch?.(() => null);
            if (k.DATA?.licensingHub === true && k.DATA?.disabled !== true) {
                licensingItem = k;
                break;
            }
        }
        if (!licensingItem && typeof container.get_item === 'function')
            licensingItem = await container.get_item('licensing').catch(() => null);
    }
    catch { licensingItem = null; }
    if (licensingItem && typeof licensingItem._licensing_hub_signing_key === 'function') {
        try {
            const res = await licensingItem._licensing_hub_signing_key();
            if (res?.privateKey)
                return {
                    privateKey: String(res.privateKey),
                    publicKey: String(res.publicKey || ''),
                    issuer: typeof licensingItem._issueModuleLicense === 'function' ? (payload) => licensingItem._issueModuleLicense(payload) : null,
                };
        }
        catch { /* ignore */ }
    }
    return { privateKey: '', publicKey: '', issuer: null };
}

/** Файл данных маркетплейса: ближайший проект или корневая БД сервера (`.data/work.db`). */
function resolveHubDbPath(modItem, rootDir, path) {
    for (let cur = modItem; cur; cur = cur.$parent || cur.parent) {
        if (cur.DATA?.isProject === true && cur.meta_folder?.real_dir)
            return path.join(cur.meta_folder.real_dir, '#system', 'work.db');
    }
    return path.join(rootDir, '.data', 'work.db');
}

/** Единый расчётный центр: ledger соседнего плагина billing (если активен) — кошельки/проводки/холды идут через него. */
async function resolveBillingLedger(modItem) {
    const container = modItem?.$parent || null;
    if (!container)
        return null;
    try {
        const kids = (await Promise.resolve(container.children || container.items || []).catch(() => [])) || [];
        for (const k of kids) {
            if (!k || k === modItem)
                continue;
            await k.init?.catch?.(() => null);
            if (k.DATA?.billingHub === true && k.DATA?.disabled !== true && typeof k._billing_ledger === 'function')
                return await k._billing_ledger();
        }
    }
    catch { /* нет billing — автономный ledger маркетплейса */ }
    return null;
}

async function getHubInstance(modItem) {
    const path = await import('node:path');
    const rootDir = globalThis.WORK?.real_dir || process.cwd();
    const metaDir = modItem?.meta_folder?.real_dir || path.join(rootDir, 'PLUGINS', 'marketplace', '$plugin');
    const dataDir = path.join(metaDir, '#system', 'marketplace');
    const dbPath = resolveHubDbPath(modItem, rootDir, path);
    const auth = await resolveLicensingAuthorityKey(modItem);
    const billingLedger = await resolveBillingLedger(modItem);
    const key = `${dataDir}|${dbPath}|${auth.publicKey}|${modItem?.DATA?.requireModeration !== false}|${modItem?.DATA?.autoApproveModeration === true}|bill:${billingLedger ? '1' : '0'}`;
    if (_hubInstances.has(key))
        return _hubInstances.get(key);
    const { pathToFileURL } = await import('node:url');
    const rawHub = await modItem?.get_item?.('~/lib/hub.js');
    const hubFile = Array.isArray(rawHub) ? rawHub.at(-1) : rawHub;
    if (!hubFile?.real_dir)
        throw new Error('Файл ~/lib/hub.js не найден');
    const hubAbs = path.resolve(String(hubFile.real_dir));
    const hubPath = path.extname(hubAbs) ? hubAbs : path.join(hubAbs, hubFile.id || 'hub.js');
    const hubMod = await import(pathToFileURL(hubPath).href);
    const aiMod = await import(pathToFileURL(path.join(path.dirname(hubPath), 'ai-moderation.js')).href).catch(() => null);
    const inst = hubMod.createMarketplaceHub({
        dataDir,
        dbPath,
        tablePrefix: 'hub_marketplace_',
        commissionRate: Number(modItem?.DATA?.commissionRate ?? 0.30),
        minWithdrawal: Number(modItem?.DATA?.minWithdrawal ?? 1000),
        requireModeration: modItem?.DATA?.requireModeration !== false,
        autoApproveModeration: modItem?.DATA?.autoApproveModeration === true,
        aiReviewer: aiMod?.createAiModerationReviewer ? aiMod.createAiModerationReviewer(modItem) : null,
        authorityPrivateKey: auth.privateKey,
        authorityPublicKey: auth.publicKey,
        royaltyHoldDays: Number(modItem?.DATA?.royaltyHoldDays ?? 14),
        graceDays: Number(modItem?.DATA?.graceDays ?? 7),
        allowAutoGenerateKey: process.env.NODE_ENV !== 'production',
        // Ключ ЦС получен от licensing — выпускаем модульные лицензии по протоколу v2 (kind в подписи).
        moduleLicenseProtocol: auth.privateKey ? (await import('../../../sources/modules/license/index.js')).MODULE_LICENSE_PROTOCOL_V2 : undefined,
        moduleLicenseIssuer: auth.issuer || null,
        billingLedger,
    });
    _hubInstances.set(key, inst);
    return inst;
}

function parsePostPayload(params = {}) {
    let post = params.post ?? params.body ?? params.data;
    if (typeof post === 'string' && post.trim()) {
        try { post = JSON.parse(post); } catch { /* keep */ }
    }
    return (post && typeof post === 'object' && !Array.isArray(post)) ? { ...params, ...post } : params;
}

export default {
    label: 'Маркетплейс WORK',
    version: '1.0.0',
    category: 'Сервер поддержки',
    description: 'Каталог плагинов и цифровых товаров WORK (API /api/marketplace), биллинг work-wallet и выпуск Ed25519-лицензий',
    icon: 'carbon:store',
    form: 'marketplace-hub',
    excludeFromDistro: true,
    disabled: true,
    marketplaceHub: true,
    requireModeration: true,
    autoApproveModeration: false,
    commissionRate: 0.30,
    minWithdrawal: 1000,
    royaltyHoldDays: 14,
    graceDays: 7,
    defaultPrice: 100,
    METADATA: {
        STATIC: [
            { id: 'label', label: 'Название', type: 'String' },
            { id: 'requireModeration', label: 'Модерация публикаций', type: 'Boolean', default: true },
            { id: 'autoApproveModeration', label: 'Авто-одобрять чистые публикации (автономный режим)', type: 'Boolean', default: false },
            { id: 'commissionRate', label: 'Комиссия платформы (доля, напр. 0.3)', type: 'Number', default: 0.3 },
            { id: 'minWithdrawal', label: 'Минимальная сумма вывода (₽)', type: 'Number', default: 1000 },
            { id: 'royaltyHoldDays', label: 'Холд роялти автора (дней)', type: 'Number', default: 14 },
            { id: 'graceDays', label: 'Grace-период лицензии после истечения (дней)', type: 'Number', default: 7 },
            { id: 'defaultPrice', label: 'Цена плагина по умолчанию (₽)', type: 'Number', default: 100 },
        ],
    },
    ACCESS: {
        hub_dashboard: 'admin',
        hub_update_listing: 'admin',
        hub_moderate_listing: 'admin',
        hub_ai_moderate: 'admin',
        hub_publish_from_seller: 'admin',
        hub_wallet_credit: 'admin',
        hub_confirm_topup: 'admin',
        hub_resolve_withdrawal: 'admin',
        hub_activate_routes: 'admin',
        client_my_products: 'user',
        client_marketplace_catalog: 'user',
        client_marketplace_buy: 'user',
    },

    /** Внутренний sibling-метод для licensing: подписанные лицензии плагинов владельца (покупки маркетплейса). Через RPC не вызывается. */
    async _moduleLicensesForOwner(params = {}) {
        const accountId = String(params.accountId || '').trim();
        if (!accountId)
            return { ok: true, licenses: [] };
        const hub = await getHubInstance(this);
        return { ok: true, licenses: hub.getOwnerModuleLicenses(accountId) };
    },

    /** Внутренний sibling-метод для billing: продление подписки перевыпускает лицензию действующей покупки. */
    async _renewModuleLicense(params = {}) {
        const hub = await getHubInstance(this);
        return hub.renewModuleLicense(params);
    },

    /** Внутренний sibling-метод для licensing: ручной выпуск лицензии плагина администратором хаба (без оплаты). */
    async _issueManualModuleLicense(params = {}) {
        const hub = await getHubInstance(this);
        return hub.recordManualModuleLicense(params);
    },

    /** Полная сводка витрины, очереди модерации, кошельков work-wallet и заявок на вывод. */
    async hub_dashboard(params = {}) {
        await this.assertAccess(params, this.constructor.ACCESS_LEVEL.BOSS);
        const hub = await getHubInstance(this);
        return hub.getAdminDashboard();
    },

    /** Обновить цену или статус плагина на витрине (администратор). */
    async hub_update_listing(params = {}) {
        await this.assertAccess(params, this.constructor.ACCESS_LEVEL.BOSS);
        const payload = parsePostPayload(params);
        const hub = await getHubInstance(this);
        return hub.updateModuleListing({
            moduleId: payload.moduleId,
            price: payload.price,
            status: payload.status,
            isAdmin: true,
        });
    },

    /** Одобрить или отклонить публикацию/версию из очереди премодерации. */
    async hub_moderate_listing(params = {}) {
        await this.assertAccess(params, this.constructor.ACCESS_LEVEL.BOSS);
        const payload = parsePostPayload(params);
        const hub = await getHubInstance(this);
        return hub.moderateModule({
            moduleId: payload.moduleId,
            version: payload.version || '',
            approve: payload.approve !== false,
            note: payload.note || '',
        });
    },

    /** Повторить ИИ-экспертизу версии в очереди модерации. */
    async hub_ai_moderate(params = {}) {
        await this.assertAccess(params, this.constructor.ACCESS_LEVEL.BOSS);
        const payload = parsePostPayload(params);
        const hub = await getHubInstance(this);
        const ver = String(payload.version || '');
        if (!payload.moduleId || !ver)
            throw new Error('Укажите moduleId и version');
        return hub.runAiModeration({ moduleId: payload.moduleId, version: ver });
    },

    /** Локальная публикация из плагина «Продавец» на этом же хабе (без внешнего HTTP и owk1). */
    async hub_publish_from_seller(params = {}) {
        await this.assertAccess(params, this.constructor.ACCESS_LEVEL.BOSS);
        const payload = parsePostPayload(params);
        const hub = await getHubInstance(this);
        let authorAccountId = '';
        let email = '';
        try {
            const who = await resolveClientAccountId(params);
            authorAccountId = who.accountId;
            email = who.email || '';
        }
        catch { /* профиль не найден — попробуем привязку владельца */ }
        if (!authorAccountId) {
            try {
                const licMod = await import(process.cwd() + '/sources/modules/license/index.js');
                const sysMod = await import(process.cwd() + '/sources/host/system-dir.js');
                const rootDir = globalThis.WORK?.real_dir || process.cwd();
                authorAccountId = String(licMod.loadOwnerTokenBinding(sysMod.rootSystemDir(rootDir))?.accountId || '').trim();
            }
            catch { /* ignore */ }
        }
        if (!authorAccountId)
            throw new Error('Не удалось определить аккаунт автора публикации');
        const published = hub.publishModule({
            ...payload,
            authorAccountId,
            official: false,
            authorName: payload.authorName || email || authorAccountId,
            authorNodePubkey: payload.authorNodePubkey || payload.authorSignature?.nodePublicKey || '',
        });
        if (published?.status === 'pending' && typeof hub.runAiModeration === 'function') {
            const aiRes = await hub.runAiModeration({ moduleId: published.module?.moduleId || payload.moduleId, version: published.version || payload.version }).catch(() => null);
            if (aiRes) {
                published.ai = aiRes.ai || null;
                if (aiRes.status) {
                    published.status = aiRes.status;
                    if (published.module) published.module.status = aiRes.status;
                }
            }
        }
        return published;
    },

    /** Ручное зачисление средств в work-wallet (по безналичному счёту / от work-support). */
    async hub_wallet_credit(params = {}) {
        await this.assertAccess(params, this.constructor.ACCESS_LEVEL.BOSS);
        const payload = parsePostPayload(params);
        const hub = await getHubInstance(this);
        return hub.creditWallet({
            accountId: String(payload.accountId || '').trim(),
            amount: Number(payload.amount),
            title: String(payload.title || 'Пополнение work-wallet администратором'),
        });
    },

    /** Подтвердить заявку на пополнение по счёту-договору / оплате ЮKassa. */
    async hub_confirm_topup(params = {}) {
        await this.assertAccess(params, this.constructor.ACCESS_LEVEL.BOSS);
        const payload = parsePostPayload(params);
        const hub = await getHubInstance(this);
        return hub.confirmTopup(payload.topupId);
    },

    /** Подтвердить или отклонить (со сторно) заявку на вывод из work-wallet в фиат. */
    async hub_resolve_withdrawal(params = {}) {
        await this.assertAccess(params, this.constructor.ACCESS_LEVEL.BOSS);
        const payload = parsePostPayload(params);
        const hub = await getHubInstance(this);
        return hub.resolveWithdrawal({
            withdrawalId: payload.withdrawalId,
            approve: payload.approve !== false,
            adminNote: payload.adminNote || '',
        });
    },

    /** Активировать универсальный API-маршрут `/api/marketplace` на основном домене (`host: '*'`). */
    async hub_activate_routes(params = {}) {
        await globalThis.WORK.assertAccess(params, this.constructor.ACCESS_LEVEL.BOSS);
        const cur = await globalThis.WORK.http_routes_get(params);
        const routes = (Array.isArray(cur?.routes) ? [...cur.routes] : []);
        const entry = {
            id: 'marketplace-api',
            host: '*',
            pathPrefix: '/api/marketplace',
            target: this.path,
            handler: 'handlers/http/index.js',
            enabled: true,
            isolateSession: false,
        };
        for (let i = routes.length - 1; i >= 0; i--) {
            const r = routes[i];
            if (r && (r.id === entry.id || r.pathPrefix === entry.pathPrefix))
                routes.splice(i, 1);
        }
        routes.push(entry);
        const saved = await globalThis.WORK.http_routes_save({
            ...params,
            post: { ...cur, routes },
        });
        return { ok: true, routes: saved?.routes || routes };
    },

    /** Личные товары пользователя: его публикации как автора и его покупки/подписки. */
    async client_my_products(params = {}) {
        const who = await resolveClientAccountId(params);
        const hub = await getHubInstance(this);
        const payload = parsePostPayload(params);
        const authored = hub.getAuthorStats(who.accountId);
        const purchases = typeof hub.listUserPurchases === 'function' ? hub.listUserPurchases(who.accountId) : [];
        const query = String(payload.query || '').trim().toLowerCase();
        const match = (m) => !query || `${m?.label || ''} ${m?.moduleId || ''} ${m?.summary || ''} ${m?.category || ''}`.toLowerCase().includes(query);
        const pick = (m) => m ? ({
            moduleId: m.moduleId,
            kind: m.kind,
            label: m.label,
            icon: m.icon || '',
            category: m.category || '',
            summary: m.summary || '',
            price: Number(m.price || 0),
            version: m.version || '',
            status: m.status || '',
            moderationNote: m.moderationNote || '',
            versions: Array.isArray(m.versions) ? m.versions : [],
            salesCount: Number(m.salesCount || 0),
            authorRevenue: Number(m.authorRevenue || 0),
            official: Boolean(m.official),
        }) : null;
        const itemsAuthored = (authored?.items || []).map(pick).filter(m => m && match(m));
        const itemsPurchased = purchases
            .filter(p => p && p.status !== 'refunded')
            .map(p => ({ ...pick(p.module || { moduleId: p.moduleId, label: p.moduleId }), purchaseId: p.purchaseId, status: p.status, price: Number(p.price || p.module?.price || 0), createdAt: p.createdAt }))
            .filter(m => m && match(m));
        return {
            ok: true,
            accountId: who.accountId,
            walletBalance: authored?.walletBalance ?? 0,
            totalSales: authored?.totalSales ?? 0,
            totalAuthorRevenue: authored?.totalAuthorRevenue ?? 0,
            authored: itemsAuthored,
            purchases: itemsPurchased,
        };
    },

    /** Витрина Маркетплейса для клиента: активные товары (без служебных полей). */
    async client_marketplace_catalog(params = {}) {
        const who = await resolveClientAccountId(params);
        const hub = await getHubInstance(this);
        const payload = parsePostPayload(params);
        const res = hub.listCatalog({ query: payload.query || '', category: payload.category || '', kind: payload.kind || '', includeHidden: false });
        const items = (res?.items || []).map(m => ({
            moduleId: m.moduleId,
            kind: m.kind,
            label: m.label,
            icon: m.icon || '',
            category: m.category || '',
            summary: m.summary || '',
            tags: Array.isArray(m.tags) ? m.tags : [],
            authorName: m.authorName || '',
            price: Number(m.price || 0),
            version: m.version || '',
            official: Boolean(m.official),
            pricing: m.pricing || null,
            requires: Array.isArray(m.requires) ? m.requires : [],
        }));
        return { ok: true, accountId: who.accountId, items };
    },

    /** Купить (или получить бесплатно по слотам) товар Маркетплейса со своего кошелька. */
    async client_marketplace_buy(params = {}, post = {}) {
        const who = await resolveClientAccountId(params);
        const body = { ...parsePostPayload(params), ...(post && typeof post === 'object' ? post : {}) };
        const moduleId = String(body.moduleId || '').trim();
        if (!moduleId)
            throw new Error('Не указан товар Маркетплейса');
        const hub = await getHubInstance(this);
        const res = hub.buyModule({ moduleId, buyerAccountId: who.accountId, projects: Math.max(1, Number(body.projects) || 1) });
        return {
            ok: true,
            moduleId,
            purchaseId: res.purchaseId || '',
            alreadyOwned: Boolean(res.alreadyOwned),
            walletBalance: res.walletBalance ?? null,
            amount: Number(res.commissionAmount || 0) + Number(res.authorAmount || 0),
            price: Number(res.module?.price ?? 0),
            licenseType: res.license?.licenseType || '',
            maxProjects: res.license?.maxProjects ?? 0,
        };
    },
};
