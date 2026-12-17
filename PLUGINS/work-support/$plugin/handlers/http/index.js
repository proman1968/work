/**
 * HTTP-обработчик хозяйского плагина «Лицензирование и поддержка WORK» (`work-support`, канон п. 5.2).
 * Обслуживает домены `work.odant.org` (лендинг и кабинет) и `support.odant.org` (API лицензий, сети, поддержки, ЮKassa, ботов).
 */
import path from 'node:path';
import { createWorkSupportHub } from '../../lib/http-router.js';

let cachedHub = null;
let cachedKey = '';

async function creditWorkMarketWallet({ accountId, amount, orderId, topupId }) {
    const bossUid = globalThis.WORK?.DATA?.['#security']?.USER || '';
    const session = bossUid ? { uid: bossUid } : {};
    // Единый расчётный центр экосистемы: пополнение зачисляется в work-billing (кошелёк владельца).
    try {
        const billingItem = await globalThis.WORK?.get_item?.('/PLUGINS/work-billing').catch(() => null);
        if (billingItem) {
            await billingItem.init?.catch?.(() => null);
            if (typeof billingItem.billing_credit_wallet === 'function') {
                return await billingItem.billing_credit_wallet({
                    session,
                    accountId,
                    amount,
                    title: `Пополнение кошелька через work-support (${orderId || topupId || ''})`,
                });
            }
        }
    }
    catch { /* при отсутствии биллинга используем прежний кошелёк витрины */ }
    try {
        const marketItem = await globalThis.WORK?.get_item?.('/PLUGINS/work-market').catch(() => null);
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
                title: `Пополнение work-wallet через work-support (${orderId})`,
            });
        }
    }
    catch { /* ignore */ }
    return null;
}

export async function getWorkSupportHub(targetItem) {
    const rootDir = globalThis.WORK?.real_dir || process.cwd();
    const metaDir = targetItem?.meta_folder?.real_dir || path.join(rootDir, 'PLUGINS', 'work-support', '$plugin');
    const dataDir = path.join(metaDir, '#system', 'license-store');
    const publicHost = String(targetItem?.DATA?.publicHost || 'work.odant.org').trim();
    const apiHost = String(targetItem?.DATA?.apiHost || 'support.odant.org').trim();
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
