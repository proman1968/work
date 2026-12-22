/**
 * HTTP-обработчик хозяйского плагина «Лицензирование и поддержка WORK» (`licensing`, WORK HUB).
 * Обслуживает API лицензий, заказов, ЮKassa, франшиз, поддержки и ботов через единый экземпляр хранилища проекта.
 * Публичной страницы `cabinet` больше нет: «Личный кабинет» собирается из профильных плагинов
 * в портальной роли `PROJECTS/work_hub/Клиент` (`$plugin/$folder/$class/$structure/$role/.../form/cabinet/`).
 */
import path from 'node:path';
import { createWorkSupportHub } from '../../lib/http-router.js';

let cachedHub = null;
let cachedKey = '';

/** Найти соседний плагин проекта WORK HUB по метаданному признаку. */
async function findSiblingHub(projectItem, name, flag) {
    if (!projectItem)
        return null;
    const kids = (await Promise.resolve(projectItem.children).catch(() => [])) || [];
    for (const kid of kids) {
        if (!kid)
            continue;
        await kid.init?.catch?.(() => null);
        if (kid.id === name || kid.DATA?.[flag] === true)
            return kid;
    }
    return null;
}

function projectOfItem(item) {
    if (item?.$parent?.DATA?.workHub === true)
        return item.$parent;
    if (item?.$parent?.$parent?.DATA?.workHub === true)
        return item.$parent.$parent;
    return null;
}

/** Пополнение work-wallet: зачисляем в billing (или marketplace) — единый расчётный центр WORK HUB. */
async function creditWorkMarketWallet(targetItem, { accountId, amount, orderId, topupId }) {
    const bossRaw = globalThis.WORK?.DATA?.['#security']?.BOSS || '';
    const bossUid = String(Array.isArray(bossRaw) ? (bossRaw[0] || '') : bossRaw).trim();
    const session = bossUid ? { uid: bossUid } : {};
    const projectItem = projectOfItem(targetItem);
    try {
        const billingItem = await findSiblingHub(projectItem, 'billing', 'billingHub');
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
        const marketItem = await findSiblingHub(projectItem, 'marketplace', 'marketplaceHub');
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
    const metaDir = targetItem?.meta_folder?.real_dir;
    if (!metaDir)
        throw new Error('Узел плагина licensing не найден в дереве WORK');
    const dataDir = path.join(metaDir, '#system', 'license-store');
    const projectItem = projectOfItem(targetItem);
    const dbPath = projectItem?.meta_folder?.real_dir
        ? path.join(projectItem.meta_folder.real_dir, '#system', 'work.db')
        : '';
    const publicHost = String(targetItem?.DATA?.publicHost || 'work.odant.org').trim();
    const apiHost = String(targetItem?.DATA?.apiHost || 'license.odant.org').trim();
    const key = `${dataDir}|${dbPath}|${publicHost}|${apiHost}`;
    if (cachedHub && cachedKey === key) {
        applyPluginSettings(cachedHub, targetItem);
        return cachedHub;
    }
    cachedHub = createWorkSupportHub({
        dataDir,
        dbPath,
        publicOrigin: publicHost.startsWith('http') ? publicHost : `https://${publicHost}`,
        supportOrigin: apiHost.startsWith('http') ? apiHost : `https://${apiHost}`,
        onWalletTopupPaid: (payload) => creditWorkMarketWallet(targetItem, payload),
    });
    cachedKey = key;
    applyPluginSettings(cachedHub, targetItem);
    return cachedHub;
}

export async function handleHttp(req, res, ctx = {}) {
    const targetItem = ctx.item || ctx.targetItem;
    const hub = await getWorkSupportHub(targetItem);
    await hub.handleHttpRequest(req, res);
    return true;
}
