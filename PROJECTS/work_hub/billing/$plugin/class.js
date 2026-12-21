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
import fs from 'node:fs';
import path from 'node:path';

const _hubInstances = new Map();

/** Аккаунт клиента по сессии WORK: uid → профиль $user (email, hubAccountId). */
async function resolveClientAccountId(params = {}) {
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
        throw new Error('Профиль пользователя не привязан к аккаунту WORK HUB');
    return { uid, email, accountId: hubAccountId };
}

/** Публичный ключ Хаба для проверки owk1-токенов — через объявленный метод соседнего плагина licensing. */
async function resolveLicensingPublicKey(modItem) {
    const projectItem = modItem?.$parent?.DATA?.workHub === true ? modItem.$parent : null;
    if (!projectItem)
        return '';
    let licensingItem = null;
    try {
        const kids = (await Promise.resolve(projectItem.children).catch(() => [])) || [];
        for (const k of kids) {
            if (!k)
                continue;
            await k.init?.catch?.(() => null);
            if (k.DATA?.licensingHub === true) {
                licensingItem = k;
                break;
            }
        }
        if (!licensingItem && typeof projectItem.get_item === 'function')
            licensingItem = await projectItem.get_item('licensing').catch(() => null);
    }
    catch { licensingItem = null; }
    if (licensingItem && typeof licensingItem.licensing_hub_public_key === 'function') {
        try {
            const res = await licensingItem.licensing_hub_public_key();
            return String(res?.publicKey || '');
        }
        catch { /* ignore */ }
    }
    return '';
}

/** Найти соседний плагин проекта WORK HUB по метаданному признаку. */
async function findSiblingPlugin(modItem, flag) {
    const projectItem = modItem?.$parent?.DATA?.workHub === true ? modItem.$parent : null;
    if (!projectItem)
        return null;
    try {
        const kids = (await Promise.resolve(projectItem.children || projectItem.items || []).catch(() => [])) || [];
        for (const k of kids) {
            if (!k)
                continue;
            await k.init?.catch?.(() => null);
            if (k.DATA?.[flag] === true)
                return k;
        }
    }
    catch { /* нет доступа */ }
    return null;
}

async function getHubInstance(modItem) {
    const rootDir = globalThis.WORK?.real_dir || process.cwd();
    const metaDir = modItem?.meta_folder?.real_dir || path.join(rootDir, 'PROJECTS', 'work_hub', 'billing', '$plugin');
    const dataDir = path.join(metaDir, '#system', 'billing');
    const projectItem = modItem?.$parent?.DATA?.workHub === true ? modItem.$parent : null;
    const dbPath = projectItem?.meta_folder?.real_dir
        ? path.join(projectItem.meta_folder.real_dir, '#system', 'work.db')
        : '';
    const trustedOwnerPublicKey = await resolveLicensingPublicKey(modItem);
    const cacheKey = `${dataDir}|${dbPath}|${trustedOwnerPublicKey}`;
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
    billingHub: true,
    workHub: true,
    publicHost: 'billing.odant.org',
    commissionRate: 0.30,
    partnerShareRate: 0,
    royaltyHoldDays: 14,
    graceDays: 7,
    minWithdrawal: 1000,
    METADATA: {
        STATIC: [
            { id: 'label', label: 'Название', type: 'String' },
            { id: 'publicHost', label: 'Публичный домен биллинга', type: 'String', default: 'billing.odant.org' },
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

    /** Активировать HTTP-маршруты `/api/billing/*` и `/api/wallet/*` (без публичной страницы на корне). */
    async billing_activate_routes(params = {}) {
        await globalThis.WORK.assertAccess(params, this.constructor.ACCESS_LEVEL.BOSS);
        const cur = await globalThis.WORK.http_routes_get(params);
        const routes = (Array.isArray(cur?.routes) ? [...cur.routes] : []).filter(r => r.id !== 'billing-host');
        const ensureRoute = (id, routeHost, pathPrefix) => {
            const idx = routes.findIndex(r => r.id === id || (r.host === routeHost && r.pathPrefix === pathPrefix));
            const entry = {
                id,
                host: routeHost,
                pathPrefix,
                target: this.path,
                handler: 'handlers/http/index.js',
                enabled: true,
                isolateSession: true,
            };
            if (idx >= 0) routes[idx] = { ...routes[idx], ...entry };
            else routes.push(entry);
        };
        ensureRoute('billing-api', '*', '/api/billing');
        ensureRoute('wallet-api', '*', '/api/wallet');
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
