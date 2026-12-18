/**
 * HTTP-обработчик хозяйского плагина «Лицензирование и поддержка WORK» (`work-support`, канон п. 5.2).
 * Обслуживает домены `work.odant.org` (лендинг и кабинет) и `support.odant.org` (API лицензий, сети, поддержки, ЮKassa, ботов).
 */
import path from 'node:path';
import { createWorkSupportHub } from '../../lib/http-router.js';

let cachedHub = null;
let cachedKey = '';

async function findSiblingHub(name, flag) {
    const project = targetItemForLookup;
    const projectItem = project?.$parent?.DATA?.workHub === true
        ? project.$parent
        : (project?.$parent?.$parent?.DATA?.workHub === true ? project.$parent.$parent : null);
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
let targetItemForLookup = null;

async function creditWorkMarketWallet({ accountId, amount, orderId, topupId }) {
    const bossUid = globalThis.WORK?.DATA?.['#security']?.USER || '';
    const session = bossUid ? { uid: bossUid } : {};
    // Единый расчётный центр экосистемы: пополнение зачисляется в billing (кошелёк владельца) проекта WORK HUB.
    try {
        const billingItem = await findSiblingHub('billing', 'billingHub');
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
        const marketItem = await findSiblingHub('marketplace', 'marketplaceHub');
        if (!marketItem)
            return null;
        await marketItem.init?.catch?.(() => null);
        if (topupId && typeof marketItem.hub_confirm_topup === 'function')
            return await marketItem.hub_confirm_topup({ session, topupId });
        if (typeof marketItem.hub_wallet_credit === 'function') {
            return await marketItem.hub_wallet_credit({
                session,
                accountId,
                amount,
                title: `Пополнение work-wallet через licensing (${orderId})`,
            });
        }
    }
    catch { /* ignore */ }
    return null;
}

export async function getWorkSupportHub(targetItem) {
    targetItemForLookup = targetItem;
    const rootDir = globalThis.WORK?.real_dir || process.cwd();
    const fallbackMeta = path.join(rootDir, 'PROJECTS', 'work_hub', 'licensing', '$plugin');
    const metaDir = targetItem?.meta_folder?.real_dir || fallbackMeta;
    const dataDir = path.join(metaDir, '#system', 'license-store');
    const publicHost = String(targetItem?.DATA?.publicHost || 'work.odant.org').trim();
    const apiHost = String(targetItem?.DATA?.apiHost || 'license.odant.org').trim();
    const key = `${dataDir}|${publicHost}|${apiHost}`;
    if (cachedHub && cachedKey === key)
        return cachedHub;
    cachedHub = createWorkSupportHub({
        dataDir,
        publicOrigin: publicHost.startsWith('http') ? publicHost : `https://${publicHost}`,
        supportOrigin: apiHost.startsWith('http') ? apiHost : `https://${apiHost}`,
        onWalletTopupPaid: creditWorkMarketWallet,
    });
    cachedKey = key;
    return cachedHub;
}

export async function handleHttp(req, res, ctx = {}) {
    const hub = await getWorkSupportHub(ctx.targetItem);
    await hub.handleHttpRequest(req, res);
    return true;
}
