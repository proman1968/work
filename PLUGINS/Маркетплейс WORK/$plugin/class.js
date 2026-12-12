/**
 * Центральный серверный модуль «Маркетплейс WORK» (для сервера поддержки work.odant.org).
 * Исключён из клиентской поставки (`excludeFromDistro: true`).
 *
 * Объединяет:
 *  - сбор и витрину модулей клиентских серверов + официальный каталог ODANT;
 *  - кошелёк work-wallet на двойной записи (комиссия 20%, выплаты авторам 80%, вывод в фиат);
 *  - HTTP API `/api/marketplace/*` и `/api/wallet/*` (handlers/http/index.js);
 *  - выпуск подписанных Ed25519 лицензий модулей (`WORK-MOD-LIC-v1`).
 */
import path from 'node:path';

const _hubInstances = new Map();

async function getHubInstance(modItem) {
    const rootDir = globalThis.WORK?.real_dir || process.cwd();
    const rootMeta = globalThis.WORK?.meta_folder?.real_dir || path.join(rootDir, '$server');
    const dataDir = path.join(rootMeta, '#system', 'marketplace');
    const secretFile = modItem?.meta_folder?.real_dir
        ? path.join(modItem.meta_folder.real_dir, '#system', 'class.js')
        : '';
    const key = `${dataDir}|${secretFile}`;
    if (_hubInstances.has(key))
        return _hubInstances.get(key);
    const hubMod = await WORK_MARKETPLACE_HUB();
    const inst = hubMod.createMarketplaceHub({
        dataDir,
        commissionRate: Number(modItem?.DATA?.commissionRate ?? 0.20),
        minWithdrawal: Number(modItem?.DATA?.minWithdrawal ?? 1000),
        secretFile,
        allowAutoGenerateKey: process.env.NODE_ENV !== 'production',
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
    description: 'Центральная витрина модулей экосистемы WORK, биллинг work-wallet и выпуск Ed25519-лицензий',
    icon: 'carbon:store',
    color: '#d97706',
    form: 'marketplace-hub',
    excludeFromDistro: true,
    marketplaceHub: true,
    commissionRate: 0.20,
    minWithdrawal: 1000,
    defaultPrice: 100,
    METADATA: {
        STATIC: [
            { id: 'label', label: 'Название', type: 'String' },
            { id: 'commissionRate', label: 'Комиссия платформы (доля, напр. 0.2)', type: 'Number' },
            { id: 'minWithdrawal', label: 'Минимальная сумма вывода (₽)', type: 'Number' },
            { id: 'defaultPrice', label: 'Цена модуля по умолчанию (₽)', type: 'Number' },
            { id: 'authorityPrivateKey', label: 'Приватный ключ Ed25519 (PKCS8 base64)', type: 'password', isSecret: true },
            { id: 'authorityPublicKey', label: 'Публичный ключ Ed25519 (SPKI base64)', type: 'String' },
        ],
    },
    ACCESS: {
        hub_dashboard: 'admin',
        hub_seed_official: 'admin',
        hub_update_listing: 'admin',
        hub_wallet_credit: 'admin',
        hub_confirm_topup: 'admin',
        hub_resolve_withdrawal: 'admin',
        hub_activate_routes: 'admin',
    },

    /** Полная сводка витрины, кошельков work-wallet и заявок на вывод. */
    async hub_dashboard(params = {}) {
        await this.assertAccess(params, this.constructor.ACCESS_LEVEL.BOSS);
        const hub = await getHubInstance(this);
        return hub.getAdminDashboard();
    },

    /** Загрузить официальный каталог модулей ODANT (все модули с excludeFromDistro: true) в витрину. */
    async hub_seed_official(params = {}) {
        await this.assertAccess(params, this.constructor.ACCESS_LEVEL.BOSS);
        const payload = parsePostPayload(params);
        const hub = await getHubInstance(this);
        const rootDir = globalThis.WORK?.real_dir || process.cwd();
        const kids = (await globalThis.WORK?.children) || [];
        let modulesRootDir = '';
        for (const k of kids) {
            await k?.init?.catch?.(() => null);
            if (k?.DATA?.modulesContainer === true) {
                modulesRootDir = k.real_dir;
                break;
            }
        }
        if (!modulesRootDir)
            throw new Error('Корневой контейнер модулей не найден');
        return hub.seedOfficialCatalog({
            modulesRootDir,
            absRepoRoot: rootDir,
            defaultPrice: Number(payload.defaultPrice ?? this.DATA?.defaultPrice ?? 100),
        });
    },

    /** Обновить цену или статус модуля на витрине (администратор). */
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

    /** Ручное зачисление средств в work-wallet (по безналичному счёту / админ-операция). */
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

    /** Подтвердить заявку на пополнение по счёту-договору. */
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

    /** Активировать HTTP-маршруты `/api/marketplace` и `/api/wallet` на корневом `$server`. */
    async hub_activate_routes(params = {}) {
        await globalThis.WORK.assertAccess(params, this.constructor.ACCESS_LEVEL.BOSS);
        const cur = await globalThis.WORK.http_routes_get(params);
        const routes = Array.isArray(cur?.routes) ? [...cur.routes] : [];
        const ensureRoute = (id, pathPrefix) => {
            const idx = routes.findIndex(r => r.pathPrefix === pathPrefix);
            const entry = {
                id,
                host: '*',
                pathPrefix,
                target: this.path,
                handler: 'handlers/http/index.js',
                enabled: true,
                isolateSession: true,
            };
            if (idx >= 0) routes[idx] = { ...routes[idx], ...entry };
            else routes.push(entry);
        };
        ensureRoute('marketplace-api', '/api/marketplace');
        ensureRoute('wallet-api', '/api/wallet');
        const saved = await globalThis.WORK.http_routes_save({
            ...params,
            post: { ...cur, routes },
        });
        return { ok: true, routes: saved?.routes || routes };
    },
};
