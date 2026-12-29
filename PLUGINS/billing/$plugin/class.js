/**
 * Хозяйский серверный плагин «Биллинг WORK» — единый расчётный центр экосистемы.
 * Не входит в клиентский дистрибутив (`excludeFromDistro: true`, `billingHub: true`).
 *
 * Обслуживает:
 *  - виртуальные кошельки владельцев (`accountId`, строго предоплатно, без минуса);
 *  - двойную запись в SQLite (исправление только сторно);
 *  - сплит 70% автору / 30% платформе (+ опциональная доля партнёра-франчайзи из 30%);
 *  - 14-дневный холд роялти автора, возвраты (сторно) и вывод средств (от 1 000 ₽, HITL);
 *  - подписки на плагины, автопродление и 7-дневный grace-буфер;
 *  - HTTP API `/api/billing/*` и `/api/wallet/*`.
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

/** Найти соседний плагин в том же контейнере (корневой /PLUGINS или проект) по метаданному признаку. */
async function findSiblingPlugin(modItem, flag) {
    const container = modItem?.$parent || null;
    if (!container)
        return null;
    try {
        const kids = (await Promise.resolve(container.children || container.items || []).catch(() => [])) || [];
        for (const k of kids) {
            if (!k || k === modItem)
                continue;
            await k.init?.catch?.(() => null);
            if (k.DATA?.[flag] === true)
                return k;
        }
    }
    catch { /* нет доступа */ }
    return null;
}

/** Публичный ключ Хаба для проверки owk1-токенов — через объявленный метод соседнего плагина licensing. */
async function resolveLicensingPublicKey(modItem) {
    const licensingItem = await findSiblingPlugin(modItem, 'licensingHub');
    if (licensingItem && typeof licensingItem.licensing_hub_public_key === 'function') {
        try {
            const res = await licensingItem.licensing_hub_public_key();
            return String(res?.publicKey || '');
        }
        catch { /* ignore */ }
    }
    return '';
}

/** Файл данных биллинга: ближайший проект или корневая БД сервера (`.data/work.db`). */
function resolveHubDbPath(modItem, rootDir, path) {
    for (let cur = modItem; cur; cur = cur.$parent || cur.parent) {
        if (cur.DATA?.isProject === true && cur.meta_folder?.real_dir)
            return path.join(cur.meta_folder.real_dir, '#system', 'work.db');
    }
    return path.join(rootDir, '.data', 'work.db');
}

async function getHubInstance(modItem) {
    const path = await import('node:path');
    const rootDir = globalThis.WORK?.real_dir || process.cwd();
    const metaDir = modItem?.meta_folder?.real_dir || path.join(rootDir, 'PLUGINS', 'billing', '$plugin');
    const dataDir = path.join(metaDir, '#system', 'billing');
    const dbPath = resolveHubDbPath(modItem, rootDir, path);
    const trustedOwnerPublicKey = await resolveLicensingPublicKey(modItem);
    const marketItem = await findSiblingPlugin(modItem, 'marketplaceHub');
    const licenseRenewer = marketItem && marketItem.DATA?.disabled !== true && typeof marketItem._renewModuleLicense === 'function'
        ? async (p) => marketItem._renewModuleLicense(p)
        : null;
    const cacheKey = `${dataDir}|${dbPath}|${trustedOwnerPublicKey}|${licenseRenewer ? 'ren' : ''}`;
    if (_hubInstances.has(cacheKey))
        return _hubInstances.get(cacheKey);
    const { pathToFileURL } = await import('node:url');
    const rawLib = await modItem?.get_item?.('~/lib/billing.js');
    const libFile = Array.isArray(rawLib) ? rawLib.at(-1) : rawLib;
    if (!libFile?.real_dir)
        throw new Error('Файл ~/lib/billing.js не найден');
    const libAbs = path.resolve(String(libFile.real_dir));
    const libPath = path.extname(libAbs) ? libAbs : path.join(libAbs, libFile.id || 'billing.js');
    const mod = await import(pathToFileURL(libPath).href);
    const inst = mod.createBillingHub({
        dataDir,
        dbPath,
        tablePrefix: 'hub_billing_',
        commissionRate: Number(modItem?.DATA?.commissionRate ?? 0.30),
        royaltyHoldDays: Number(modItem?.DATA?.royaltyHoldDays ?? 14),
        graceDays: Number(modItem?.DATA?.graceDays ?? 7),
        minWithdrawal: Number(modItem?.DATA?.minWithdrawal ?? 1000),
        partnerShareRate: Number(modItem?.DATA?.partnerShareRate ?? 0),
        trustedOwnerPublicKey,
        licenseRenewer,
    });
    _hubInstances.set(cacheKey, inst);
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
    label: 'Биллинг WORK',
    version: '1.0.0',
    category: 'Сервер поддержки',
    description: 'Единый расчётный центр WORK: виртуальные кошельки, двойная запись, сплит 70/30, холд роялти, подписки и возвраты',
    icon: 'carbon:wallet',
    excludeFromDistro: true,
    disabled: true,
    billingHub: true,
    commissionRate: 0.30,
    partnerShareRate: 0,
    royaltyHoldDays: 14,
    graceDays: 7,
    minWithdrawal: 1000,
    METADATA: {
        STATIC: [
            { id: 'label', label: 'Название', type: 'String' },
            { id: 'commissionRate', label: 'Комиссия платформы (доля, напр. 0.3)', type: 'Number', default: 0.3 },
            { id: 'partnerShareRate', label: 'Доля партнёра-франчайзи из комиссии (0..1)', type: 'Number', default: 0 },
            { id: 'royaltyHoldDays', label: 'Холд роялти автора (дней)', type: 'Number', default: 14 },
            { id: 'graceDays', label: 'Grace-период подписки (дней)', type: 'Number', default: 7 },
            { id: 'minWithdrawal', label: 'Минимальная сумма вывода (₽)', type: 'Number', default: 1000 },
        ],
    },
    ACCESS: {
        billing_dashboard: 'admin',
        billing_credit_wallet: 'admin',
        billing_charge: 'admin',
        billing_refund: 'admin',
        billing_release_holds: 'admin',
        billing_run_renewals: 'admin',
        billing_confirm_topup: 'admin',
        billing_resolve_withdrawal: 'admin',
        billing_gift_entry: 'admin',
        billing_gifts_report: 'admin',
        billing_activate_routes: 'admin',
        client_wallet: 'user',
        client_wallet_topup: 'user',
        client_wallet_withdraw: 'user',
        client_ticket_create: 'user',
    },

    async billing_dashboard(params = {}) {
        await this.assertAccess(params, this.constructor.ACCESS_LEVEL.BOSS);
        const hub = await getHubInstance(this);
        return hub.getAdminDashboard();
    },

    async billing_credit_wallet(params = {}) {
        await this.assertAccess(params, this.constructor.ACCESS_LEVEL.BOSS);
        const payload = parsePostPayload(params);
        const hub = await getHubInstance(this);
        return hub.creditWallet({
            accountId: String(payload.accountId || '').trim(),
            amount: Number(payload.amount),
            title: String(payload.title || 'Пополнение кошелька WORK администратором'),
        });
    },

    async billing_charge(params = {}) {
        await this.assertAccess(params, this.constructor.ACCESS_LEVEL.BOSS);
        const payload = parsePostPayload(params);
        const hub = await getHubInstance(this);
        return hub.charge(payload);
    },

    async billing_refund(params = {}) {
        await this.assertAccess(params, this.constructor.ACCESS_LEVEL.BOSS);
        const payload = parsePostPayload(params);
        const hub = await getHubInstance(this);
        return hub.refundCharge({ chargeId: payload.chargeId, reason: payload.reason || '' });
    },

    async billing_release_holds(params = {}) {
        await this.assertAccess(params, this.constructor.ACCESS_LEVEL.BOSS);
        const payload = parsePostPayload(params);
        const hub = await getHubInstance(this);
        return hub.releaseRoyaltyHolds({ now: payload.now, accountId: payload.accountId || '' });
    },

    async billing_run_renewals(params = {}) {
        await this.assertAccess(params, this.constructor.ACCESS_LEVEL.BOSS);
        const payload = parsePostPayload(params);
        const hub = await getHubInstance(this);
        return hub.runRenewals({ now: payload.now });
    },

    async billing_confirm_topup(params = {}) {
        await this.assertAccess(params, this.constructor.ACCESS_LEVEL.BOSS);
        const payload = parsePostPayload(params);
        const hub = await getHubInstance(this);
        return hub.confirmTopup(payload.topupId);
    },

    async billing_resolve_withdrawal(params = {}) {
        await this.assertAccess(params, this.constructor.ACCESS_LEVEL.BOSS);
        const payload = parsePostPayload(params);
        const hub = await getHubInstance(this);
        return hub.resolveWithdrawal({
            withdrawalId: payload.withdrawalId,
            approve: payload.approve !== false,
            adminNote: payload.adminNote || '',
        });
    },

    /** Провести подаренную лицензию (финансовый след бесплатной выдачи админом): Дт подарки → Кт выручка-подарки. */
    async billing_gift_entry(params = {}) {
        await this.assertAccess(params, this.constructor.ACCESS_LEVEL.BOSS);
        const payload = parsePostPayload(params);
        const hub = await getHubInstance(this);
        return hub.postGiftEntry({
            nominalAmountRub: payload.nominalAmountRub,
            refId: String(payload.refId || payload.orderId || ''),
            title: String(payload.title || 'Подаренная лицензия'),
        });
    },

    /** Отчёт «сколько подарили»: сумма номиналов подарков за период [from, to] и реестр проводок. */
    async billing_gifts_report(params = {}) {
        await this.assertAccess(params, this.constructor.ACCESS_LEVEL.BOSS);
        const payload = parsePostPayload(params);
        const hub = await getHubInstance(this);
        return {
            ok: true,
            giftedTotalRub: hub.getGiftedTotal({ from: payload.from, to: payload.to }),
            entries: hub.listGiftEntries({ limit: payload.limit }),
        };
    },

    /** Внутренний вызов для sibling-плагина licensing (уже проверил BOSS): провести подарок. Не публикуется в RPC. */
    async _billing_post_gift({ nominalAmountRub, refId = '', title = '' } = {}) {
        const hub = await getHubInstance(this);
        return hub.postGiftEntry({ nominalAmountRub, refId, title });
    },

    /** Внутренний: единый ledger billing для sibling-плагина marketplace. Не публикуется в RPC. */
    async _billing_ledger() {
        return await getHubInstance(this);
    },

    /** Активировать универсальные HTTP-маршруты `/api/billing/*` и `/api/wallet/*` на основном домене (`host: '*'`). */
    async billing_activate_routes(params = {}) {
        await globalThis.WORK.assertAccess(params, this.constructor.ACCESS_LEVEL.BOSS);
        const cur = await globalThis.WORK.http_routes_get(params);
        const routes = (Array.isArray(cur?.routes) ? [...cur.routes] : []);
        const ensureRoute = (id, pathPrefix) => {
            // Заменяем все прежние записи с тем же id или префиксом (включая точные хосты),
            // чтобы они не перебивали универсальный маршрут host: '*'
            for (let i = routes.length - 1; i >= 0; i--) {
                const r = routes[i];
                if (r && (r.id === id || r.pathPrefix === pathPrefix))
                    routes.splice(i, 1);
            }
            routes.push({
                id,
                host: '*',
                pathPrefix,
                target: this.path,
                handler: 'handlers/http/index.js',
                enabled: true,
                isolateSession: false,
            });
        };
        ensureRoute('billing-api', '/api/billing');
        ensureRoute('wallet-api', '/api/wallet');
        const saved = await globalThis.WORK.http_routes_save({ ...params, post: { ...cur, routes } });
        return { ok: true, routes: saved?.routes || routes };
    },

    /** Кошелёк клиента: баланс, холд, операции, выводы, списания и подписки (только свой аккаунт). */
    async client_wallet(params = {}) {
        const who = await resolveClientAccountId(params);
        const hub = await getHubInstance(this);
        const summary = hub.getWalletSummary(who.accountId);
        return { ...summary, email: who.email, accountId: who.accountId };
    },

    /** Заказать пополнение кошелька (счёт/ЮKassa) на свой аккаунт. */
    async client_wallet_topup(params = {}, post = {}) {
        const who = await resolveClientAccountId(params);
        const body = { ...parsePostPayload(params), ...(post && typeof post === 'object' ? post : {}) };
        const hub = await getHubInstance(this);
        return hub.createTopupOrder({
            accountId: who.accountId,
            amount: Number(body.amount),
            paymentMethod: String(body.paymentMethod || 'invoice'),
        });
    },

    /** Создать заявку на вывод средств из своего кошелька. */
    async client_wallet_withdraw(params = {}, post = {}) {
        const who = await resolveClientAccountId(params);
        const body = { ...parsePostPayload(params), ...(post && typeof post === 'object' ? post : {}) };
        const hub = await getHubInstance(this);
        return hub.createWithdrawal({
            accountId: who.accountId,
            amount: Number(body.amount),
            requisites: { details: String(body.requisites || body.details || '').trim() },
        });
    },

    /** Обращение в поддержку из «Кошелька»: делегирует профильному плагину licensing (своя сессия). */
    async client_ticket_create(params = {}, post = {}) {
        const licensingItem = await findSiblingPlugin(this, 'licensingHub');
        if (!licensingItem || typeof licensingItem.client_ticket_create !== 'function')
            throw new Error('Плагин лицензирования и поддержки недоступен');
        return licensingItem.client_ticket_create(params || {}, post);
    },
};
