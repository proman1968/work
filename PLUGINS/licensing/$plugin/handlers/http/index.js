/**
 * HTTP-обработчик плагина «Лицензирование и поддержка WORK» (`licensing`).
 * Обслуживает API лицензий, заказов, ЮKassa, франшиз, поддержки и ботов через единый экземпляр хранилища.
 * Личный кабинет пользователя собирается из профильных плагинов в `$user` (`form/support/my-servers`).
 */
import path from 'node:path';
import { createWorkSupportHub } from '../../lib/http-router.js';
import { ensureServerTunnelUrl } from '../../lib/tunnel-url.js';
import { resolveSupportPublicOrigin } from '../../lib/crypto.js';

let cachedHub = null;
let cachedKey = '';

/** Найти соседний плагин в том же контейнере (корневой /PLUGINS или проект) по метаданному признаку. */
async function findSiblingHub(container, name, flag) {
    if (!container)
        return null;
    const kids = (await Promise.resolve(container.children || container.items || []).catch(() => [])) || [];
    for (const kid of kids) {
        if (!kid)
            continue;
        await kid.init?.catch?.(() => null);
        if (kid.id === name || kid.DATA?.[flag] === true)
            return kid;
    }
    return null;
}

/** Файл данных хаба: ближайший проект (`$project/#system/work.db`) или корневая БД сервера (`.data/work.db`). */
function resolveHubDbPath(item, rootDir) {
    for (let cur = item; cur; cur = cur.$parent || cur.parent) {
        if (cur.DATA?.isProject === true && cur.meta_folder?.real_dir)
            return path.join(cur.meta_folder.real_dir, '#system', 'work.db');
    }
    return path.join(rootDir, '.data', 'work.db');
}

/** Пополнение work-wallet: зачисляем в billing (или marketplace) — единый расчётный центр. */
async function creditWorkMarketWallet(targetItem, { accountId, amount, orderId, topupId }) {
    const bossRaw = globalThis.WORK?.DATA?.['#security']?.BOSS || '';
    const bossUid = String(Array.isArray(bossRaw) ? (bossRaw[0] || '') : bossRaw).trim();
    const session = bossUid ? { uid: bossUid } : {};
    const container = targetItem?.$parent || null;
    try {
        const billingItem = await findSiblingHub(container, 'billing', 'billingHub');
        if (billingItem) {
            await billingItem.init?.catch?.(() => null);
            if (typeof billingItem.billing_credit_wallet === 'function') {
                return await billingItem.billing_credit_wallet({
                    session,
                    accountId,
                    amount,
                    title: `Пополнение кошелька через licensing (${orderId || topupId || ''})`,
                });
            }
        }
    }
    catch { /* при отсутствии биллинга используем кошелёк витрины */ }
    try {
        const marketItem = await findSiblingHub(container, 'marketplace', 'marketplaceHub');
        if (!marketItem)
            return null;
        await marketItem.init?.catch?.(() => null);
        if (topupId && typeof marketItem.hub_confirm_topup === 'function')
            return await marketItem.hub_confirm_topup({ session, topupId });
        if (typeof marketItem.hub_wallet_credit === 'function')
            return await marketItem.hub_wallet_credit({ session, accountId, amount, title: `Пополнение work-wallet через licensing (${orderId})` });
    }
    catch { /* ignore */ }
    return null;
}

/** Применить настройки плагина licensing (Реквизиты → поля SMTP/ЮKassa) к runtime-хранилищу. */
function applyPluginSettings(hub, targetItem) {
    const d = targetItem?.DATA || {};
    const store = hub?.store;
    if (!store)
        return;
    try {
        const smtp = store.state?.settings?.smtp || {};
        const smtpPatch = {};
        if (d.smtpHost !== undefined && String(d.smtpHost || '').trim() && String(d.smtpHost).trim() !== String(smtp.host || ''))
            smtpPatch.host = String(d.smtpHost).trim();
        if (d.smtpUser !== undefined && String(d.smtpUser || '').trim() && String(d.smtpUser).trim() !== String(smtp.user || ''))
            smtpPatch.user = String(d.smtpUser).trim();
        if (d.smtpPass !== undefined && String(d.smtpPass || '').trim() && String(d.smtpPass) !== String(smtp.pass || ''))
            smtpPatch.pass = String(d.smtpPass);
        if (Object.keys(smtpPatch).length && typeof store.updateSmtpSettings === 'function')
            store.updateSmtpSettings(smtpPatch);
        const yk = store.state?.settings?.yookassa || {};
        const ykPatch = {};
        if (d.yookassaShopId !== undefined && String(d.yookassaShopId || '').trim() && String(d.yookassaShopId).trim() !== String(yk.shopId || ''))
            ykPatch.shopId = String(d.yookassaShopId).trim();
        if (d.yookassaSecretKey !== undefined && String(d.yookassaSecretKey || '').trim() && String(d.yookassaSecretKey) !== String(yk.secretKey || ''))
            ykPatch.secretKey = String(d.yookassaSecretKey);
        if (Object.keys(ykPatch).length && typeof store.updateYooKassaSettings === 'function')
            store.updateYooKassaSettings(ykPatch);
    }
    catch { /* настройки не должны ломать обработку API */ }
}

export async function getWorkSupportHub(targetItem) {
    const rootDir = globalThis.WORK?.real_dir || process.cwd();
    const metaDir = targetItem?.meta_folder?.real_dir || path.join(rootDir, 'PLUGINS', 'licensing', '$plugin');
    const dataDir = path.join(metaDir, '#system', 'license-store');
    const dbPath = resolveHubDbPath(targetItem, rootDir);
    const publicOrigin = resolveSupportPublicOrigin();
    const container = targetItem?.$parent || null;
    const marketItem = await findSiblingHub(container, 'marketplace', 'marketplaceHub').catch(() => null);
    const marketActive = marketItem && marketItem.DATA?.disabled !== true;
    const moduleLicenseProvider = marketActive && typeof marketItem._moduleLicensesForOwner === 'function'
        ? async (accountId) => {
            const r = await marketItem._moduleLicensesForOwner({ accountId });
            return Array.isArray(r?.licenses) ? r.licenses : [];
        }
        : null;
    // Публичный URL сервера через шлюз туннелей (tunnel_hub): только его публичные методы, без правок кода шлюза.
    const tunnelItem = await findSiblingHub(container, 'tunnel_hub', 'tunnelHub').catch(() => null);
    const tunnelActive = Boolean(tunnelItem && tunnelItem.DATA?.disabled !== true && typeof tunnelItem._getTunnelHubInstance === 'function');
    const serverSyncProvider = tunnelActive
        ? async ({ store, license, summary }) => {
            const tunnelHub = await tunnelItem._getTunnelHubInstance();
            return ensureServerTunnelUrl({ tunnelHub, store, license, summary });
        }
        : null;
    const key = `${dataDir}|${dbPath}|${publicOrigin}|${moduleLicenseProvider ? 'mod' : ''}|${tunnelActive ? 'tun' : ''}`;
    if (cachedHub && cachedKey === key) {
        applyPluginSettings(cachedHub, targetItem);
        return cachedHub;
    }
    // Пересоздание хаба (смена компонента ключа, вкл/выкл marketplace): закрываем прежний SQLite-хэндл.
    if (cachedHub) {
        try { cachedHub.store?.close?.(); } catch { /* ignore */ }
    }
    cachedHub = createWorkSupportHub({
        dataDir,
        dbPath,
        publicOrigin,
        supportOrigin: publicOrigin,
        onWalletTopupPaid: (payload) => creditWorkMarketWallet(targetItem, payload),
        moduleLicenseProvider,
        serverSyncProvider,
    });
    cachedKey = key;
    applyPluginSettings(cachedHub, targetItem);
    return cachedHub;
}

export async function handleHttp(req, res, ctx = {}) {
    const targetItem = ctx.item || ctx.targetItem;
    const hub = await getWorkSupportHub(targetItem);
    await hub.handleHttpRequest(req, res, ctx);
    return true;
}
