/**
 * HTTP-обработчик хозяйского плагина «Маркетплейс WORK» (WORK HUB).
 * Обслуживает HTTP API `/api/marketplace/*`, `/api/wallet/*` (тихие алиасы на license.odant.org
 * и прежних доменах); публичной витрины showcase больше нет — каталог и покупки доступны
 * через API и суб-форму «Маркетплейс» в «Личном кабинете» (роль `PROJECTS/work_hub/Клиент`).
 */
import path from 'node:path';
import { createMarketplaceHub } from '../../lib/hub.js';

let cachedHub = null;
let cachedKey = '';

/** Получить ключ подписи Хаба у соседнего плагина licensing по объявленному методу (без чтения чужого #system). */
async function resolveLicensingAuthorityKey(targetItem) {
    const projectItem = targetItem?.$parent?.DATA?.workHub === true ? targetItem.$parent : null;
    if (!projectItem)
        return { privateKey: '', publicKey: '' };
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
    if (licensingItem && typeof licensingItem.licensing_hub_signing_key === 'function') {
        try {
            const res = await licensingItem.licensing_hub_signing_key();
            if (res?.privateKey)
                return { privateKey: String(res.privateKey), publicKey: String(res.publicKey || '') };
        }
        catch { /* ignore */ }
    }
    return { privateKey: '', publicKey: '' };
}

async function getHub(targetItem) {
    const rootDir = globalThis.WORK?.real_dir || process.cwd();
    const metaDir = targetItem?.meta_folder?.real_dir || path.join(rootDir, 'PROJECTS', 'work_hub', 'marketplace', '$plugin');
    const dataDir = path.join(metaDir, '#system', 'marketplace');
    const projectItem = targetItem?.$parent?.DATA?.workHub === true ? targetItem.$parent : null;
    const dbPath = projectItem?.meta_folder?.real_dir
        ? path.join(projectItem.meta_folder.real_dir, '#system', 'work.db')
        : '';
    const auth = await resolveLicensingAuthorityKey(targetItem);
    const key = `${dataDir}|${dbPath}|${auth.publicKey}`;
    if (cachedHub && cachedKey === key)
        return cachedHub;
    cachedHub = createMarketplaceHub({
        dataDir,
        dbPath,
        tablePrefix: 'hub_marketplace_',
        commissionRate: Number(targetItem?.DATA?.commissionRate ?? 0.30),
        minWithdrawal: Number(targetItem?.DATA?.minWithdrawal ?? 1000),
        requireModeration: targetItem?.DATA?.requireModeration !== false,
        aiAutoModeration: targetItem?.DATA?.aiAutoModeration !== false,
        trustedPublishers: targetItem?.DATA?.trustedPublishers || ['ODANT'],
        authorityPrivateKey: auth.privateKey,
        authorityPublicKey: auth.publicKey,
        royaltyHoldDays: Number(targetItem?.DATA?.royaltyHoldDays ?? 14),
        graceDays: Number(targetItem?.DATA?.graceDays ?? 7),
        allowAutoGenerateKey: process.env.NODE_ENV !== 'production',
    });
    cachedKey = key;
    return cachedHub;
}

export async function handleHttp(req, res, ctx = {}) {
    const targetItem = ctx.item || ctx.targetItem;
    const hub = await getHub(targetItem);
    await hub.handleHttpRequest(req, res, {
        allowDevHeaderAccount: Boolean(globalThis.DEV_MODE || process.env.WORK_DEV === '1'),
    });
    return true;
}
