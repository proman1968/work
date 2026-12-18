/**
 * HTTP-обработчик хозяйского плагина «Биллинг WORK».
 * Обслуживает `/api/billing/*` и `/api/wallet/*` (единый расчётный центр экосистемы).
 */
import path from 'node:path';
import { pathToFileURL } from 'node:url';

let cachedHub = null;
let cachedKey = '';

async function getHub(targetItem) {
    const rootDir = globalThis.WORK?.real_dir || process.cwd();
    const metaDir = targetItem?.meta_folder?.real_dir || path.join(rootDir, 'PROJECTS', 'work_hub', 'billing', '$plugin');
    const dataDir = path.join(metaDir, '#system', 'billing');
    if (cachedHub && cachedKey === dataDir)
        return cachedHub;
    const rawLib = await targetItem?.get_item?.('~/lib/billing.js');
    const libFile = Array.isArray(rawLib) ? rawLib.at(-1) : rawLib;
    const libPath = libFile?.real_dir ? path.join(libFile.real_dir, libFile.id || 'billing.js') : path.resolve(import.meta.dirname, '..', '..', 'lib', 'billing.js');
    const mod = await import(pathToFileURL(libPath).href);
    cachedHub = mod.createBillingHub({
        dataDir,
        commissionRate: Number(targetItem?.DATA?.commissionRate ?? 0.30),
        royaltyHoldDays: Number(targetItem?.DATA?.royaltyHoldDays ?? 14),
        graceDays: Number(targetItem?.DATA?.graceDays ?? 7),
        minWithdrawal: Number(targetItem?.DATA?.minWithdrawal ?? 1000),
        partnerShareRate: Number(targetItem?.DATA?.partnerShareRate ?? 0),
    });
    cachedKey = dataDir;
    return cachedHub;
}

export async function handleHttp(req, res, ctx = {}) {
    const hub = await getHub(ctx.targetItem);
    await hub.handleHttpRequest(req, res, {
        allowDevHeaderAccount: Boolean(globalThis.DEV_MODE || process.env.WORK_DEV === '1'),
        allowAdminHeader: Boolean(ctx.allowAdminHeader),
    });
    return true;
}
