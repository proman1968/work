/**
 * HTTP-обработчик плагина «Маркетплейс WORK».
 * Обслуживает HTTP API `/api/marketplace/*`, `/api/wallet/*` на основном домене;
 * публичная витрина — `$handler`-страница `pages/marketplace` корня `$server`.
 */
import path from 'node:path';
import { createMarketplaceHub } from '../../lib/hub.js';
import { createAiModerationReviewer } from '../../lib/ai-moderation.js';

let cachedHub = null;
let cachedKey = '';

/** Получить ключ подписи Хаба у соседнего плагина licensing по внутреннему методу `_licensing_hub_signing_key` (без чтения чужого #system). */
async function resolveLicensingAuthorityKey(targetItem) {
    const container = targetItem?.$parent || null;
    if (!container)
        return { privateKey: '', publicKey: '' };
    try {
        const kids = (await Promise.resolve(container.children || container.items || []).catch(() => [])) || [];
        for (const k of kids) {
            if (!k || k === targetItem)
                continue;
            await k.init?.catch?.(() => null);
            if (k.DATA?.licensingHub === true && typeof k._licensing_hub_signing_key === 'function') {
                const res = await k._licensing_hub_signing_key();
                if (res?.privateKey)
                    return { privateKey: String(res.privateKey), publicKey: String(res.publicKey || '') };
            }
        }
    }
    catch { /* ignore */ }
    return { privateKey: '', publicKey: '' };
}

function resolveHubDbPath(targetItem, rootDir) {
    for (let cur = targetItem; cur; cur = cur.$parent || cur.parent) {
        if (cur.DATA?.isProject === true && cur.meta_folder?.real_dir)
            return path.join(cur.meta_folder.real_dir, '#system', 'work.db');
    }
    return path.join(rootDir, '.data', 'work.db');
}

/** Ledger billing (единый расчётный центр) из соседнего активного плагина billing; null — автономный ledger. */
async function resolveBillingLedger(targetItem) {
    const container = targetItem?.$parent || null;
    if (!container)
        return null;
    try {
        const kids = (await Promise.resolve(container.children || container.items || []).catch(() => [])) || [];
        for (const k of kids) {
            if (!k || k === targetItem)
                continue;
            await k.init?.catch?.(() => null);
            if (k.DATA?.billingHub === true && k.DATA?.disabled !== true && typeof k._billing_ledger === 'function')
                return await k._billing_ledger();
        }
    }
    catch { /* нет billing — автономный ledger маркетплейса */ }
    return null;
}

async function getHub(targetItem) {
    const rootDir = globalThis.WORK?.real_dir || process.cwd();
    const metaDir = targetItem?.meta_folder?.real_dir || path.join(rootDir, 'PLUGINS', 'marketplace', '$plugin');
    const dataDir = path.join(metaDir, '#system', 'marketplace');
    const dbPath = resolveHubDbPath(targetItem, rootDir);
    const auth = await resolveLicensingAuthorityKey(targetItem);
    const billingLedger = await resolveBillingLedger(targetItem);
    const key = `${dataDir}|${dbPath}|${auth.publicKey}|${targetItem?.DATA?.requireModeration !== false}|${targetItem?.DATA?.autoApproveModeration === true}|bill:${billingLedger ? '1' : '0'}`;
    if (cachedHub && cachedKey === key)
        return cachedHub;
    cachedHub = createMarketplaceHub({
        dataDir,
        dbPath,
        tablePrefix: 'hub_marketplace_',
        commissionRate: Number(targetItem?.DATA?.commissionRate ?? 0.30),
        minWithdrawal: Number(targetItem?.DATA?.minWithdrawal ?? 1000),
        requireModeration: targetItem?.DATA?.requireModeration !== false,
        autoApproveModeration: targetItem?.DATA?.autoApproveModeration === true,
        aiReviewer: createAiModerationReviewer(targetItem),
        authorityPrivateKey: auth.privateKey,
        authorityPublicKey: auth.publicKey,
        royaltyHoldDays: Number(targetItem?.DATA?.royaltyHoldDays ?? 14),
        graceDays: Number(targetItem?.DATA?.graceDays ?? 7),
        allowAutoGenerateKey: process.env.NODE_ENV !== 'production',
        billingLedger,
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
