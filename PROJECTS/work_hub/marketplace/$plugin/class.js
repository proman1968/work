/**
 * Хозяйский серверный плагин «Маркетплейс WORK» (домен `market.odant.org`).
 * Не входит в клиентский дистрибутив (`excludeFromDistro: true`, `marketplaceHub: true`).
 *
 * Объединяет:
 *  - публичную витрину `handlers/pages/showcase/index.html` и API `/api/marketplace/*`, `/api/wallet/*`;
 *  - публикацию плагинов и цифровых товаров (`kind: plugin|skill|template|other`) в едином `.zip` (`work-class-archive`);
 *  - премодерацию сторонних авторов и автопубликацию доверенных издателей;
 *  - бесплатную установку (`0 ₽`) по `instanceId` и платные покупки через `work-wallet` (70/30) + Ed25519 `WORK-MOD-LIC-v1`;
 *  - тарифные политики `pricing` (дефолт 100 ₽/мес за проект, 1-й проект бесплатно), подписки, слоты проектов и зависимости `requires`.
 */
import path from 'node:path';

const _hubInstances = new Map();

async function getHubInstance(modItem) {
    const rootDir = globalThis.WORK?.real_dir || process.cwd();
    const metaDir = modItem?.meta_folder?.real_dir || path.join(rootDir, 'PROJECTS', 'work_hub', 'marketplace', '$plugin');
    const dataDir = path.join(metaDir, '#system', 'marketplace');
    const secretFile = modItem?.meta_folder?.real_dir
        ? path.join(modItem.meta_folder.real_dir, '#system', 'class.js')
        : '';
    const key = `${dataDir}|${secretFile}`;
    if (_hubInstances.has(key))
        return _hubInstances.get(key);
    const { pathToFileURL } = await import('node:url');
    const rawHub = await modItem?.get_item?.('~/lib/hub.js');
    const hubFile = Array.isArray(rawHub) ? rawHub.at(-1) : rawHub;
    if (!hubFile?.real_dir)
        throw new Error('Файл ~/lib/hub.js не найден');
    const hubMod = await import(pathToFileURL(path.join(hubFile.real_dir, hubFile.id || 'hub.js')).href);
    const inst = hubMod.createMarketplaceHub({
        dataDir,
        commissionRate: Number(modItem?.DATA?.commissionRate ?? 0.30),
        minWithdrawal: Number(modItem?.DATA?.minWithdrawal ?? 1000),
        requireModeration: modItem?.DATA?.requireModeration !== false,
        aiAutoModeration: modItem?.DATA?.aiAutoModeration !== false,
        trustedPublishers: modItem?.DATA?.trustedPublishers || ['ODANT'],
        secretFile,
        royaltyHoldDays: Number(modItem?.DATA?.royaltyHoldDays ?? 14),
        graceDays: Number(modItem?.DATA?.graceDays ?? 7),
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
    version: '1.0.0',
    category: 'Сервер поддержки',
    description: 'Центральная витрина плагинов и цифровых товаров WORK (market.odant.org), биллинг work-wallet и выпуск Ed25519-лицензий',
    icon: 'carbon:store',
    color: '#d97706',
    form: 'marketplace-hub',
    excludeFromDistro: true,
    marketplaceHub: true,
    workHub: true,
    publicHost: 'market.odant.org',
    requireModeration: true,
    trustedPublishers: 'ODANT',
    commissionRate: 0.30,
    minWithdrawal: 1000,
    royaltyHoldDays: 14,
    graceDays: 7,
    defaultPrice: 100,
    METADATA: {
        STATIC: [
            { id: 'label', label: 'Название', type: 'String' },
            { id: 'publicHost', label: 'Публичный домен витрины', type: 'String', default: 'market.odant.org' },
            { id: 'requireModeration', label: 'Премодерация сторонних публикаций', type: 'Boolean', default: true },
            { id: 'trustedPublishers', label: 'Доверенные издатели (через запятую)', type: 'String', default: 'ODANT' },
            { id: 'commissionRate', label: 'Комиссия платформы (доля, напр. 0.3)', type: 'Number', default: 0.3 },
            { id: 'minWithdrawal', label: 'Минимальная сумма вывода (₽)', type: 'Number', default: 1000 },
            { id: 'royaltyHoldDays', label: 'Холд роялти автора (дней)', type: 'Number', default: 14 },
            { id: 'graceDays', label: 'Grace-период лицензии после истечения (дней)', type: 'Number', default: 7 },
            { id: 'defaultPrice', label: 'Цена плагина по умолчанию (₽)', type: 'Number', default: 100 },
            { id: 'authorityPrivateKey', label: 'Приватный ключ Ed25519 (PKCS8 base64)', type: 'password', isSecret: true },
            { id: 'authorityPublicKey', label: 'Публичный ключ Ed25519 (SPKI base64)', type: 'String' },
        ],
    },
    ACCESS: {
        hub_dashboard: 'admin',
        hub_seed_official: 'admin',
        hub_update_listing: 'admin',
        hub_moderate_listing: 'admin',
        hub_wallet_credit: 'admin',
        hub_confirm_topup: 'admin',
        hub_resolve_withdrawal: 'admin',
        hub_activate_routes: 'admin',
    },

    /** Полная сводка витрины, очереди модерации, кошельков work-wallet и заявок на вывод. */
    async hub_dashboard(params = {}) {
        await this.assertAccess(params, this.constructor.ACCESS_LEVEL.BOSS);
        const hub = await getHubInstance(this);
        return hub.getAdminDashboard();
    },

    /** Загрузить официальный каталог прикладных плагинов ODANT в витрину (в едином `.zip`). */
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
            throw new Error('Корневой контейнер плагинов не найден');
        return hub.seedOfficialCatalog({
            modulesRootDir,
            absRepoRoot: rootDir,
            defaultPrice: Number(payload.defaultPrice ?? this.DATA?.defaultPrice ?? 100),
        });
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

    /** Одобрить или отклонить стороннюю публикацию из очереди премодерации. */
    async hub_moderate_listing(params = {}) {
        await this.assertAccess(params, this.constructor.ACCESS_LEVEL.BOSS);
        const payload = parsePostPayload(params);
        const hub = await getHubInstance(this);
        return hub.moderateModule({
            moduleId: payload.moduleId,
            approve: payload.approve !== false,
            note: payload.note || '',
        });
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

    /** Активировать виртуальный хост `market.odant.org` и HTTP-маршруты `/api/marketplace`, `/api/wallet`. */
    async hub_activate_routes(params = {}) {
        await globalThis.WORK.assertAccess(params, this.constructor.ACCESS_LEVEL.BOSS);
        const cur = await globalThis.WORK.http_routes_get(params);
        const routes = Array.isArray(cur?.routes) ? [...cur.routes] : [];
        const marketHost = String(this.DATA?.publicHost || 'market.odant.org').trim().toLowerCase();
        const ensureRoute = (id, host, pathPrefix) => {
            const idx = routes.findIndex(r => r.id === id || (r.host === host && r.pathPrefix === pathPrefix));
            const entry = {
                id,
                host,
                pathPrefix,
                target: this.path,
                handler: 'handlers/http/index.js',
                enabled: true,
                isolateSession: true,
            };
            if (idx >= 0) routes[idx] = { ...routes[idx], ...entry };
            else routes.push(entry);
        };
        ensureRoute('marketplace-showcase', marketHost, '/');
        ensureRoute('marketplace-api', '*', '/api/marketplace');
        ensureRoute('wallet-api', '*', '/api/wallet');
        const saved = await globalThis.WORK.http_routes_save({
            ...params,
            post: { ...cur, routes },
        });
        return { ok: true, routes: saved?.routes || routes };
    },
};
