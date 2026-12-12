/**
 * HTTP-обработчик центрального модуля «Маркетплейс WORK» (канон п. 5.2).
 * Обслуживает маршруты `/api/marketplace/*` и `/api/wallet/*`.
 */
import path from 'node:path';

let cachedHub = null;

async function getHub(targetItem) {
    if (cachedHub)
        return cachedHub;
    const rootDir = globalThis.WORK?.real_dir || process.cwd();
    const rootMeta = globalThis.WORK?.meta_folder?.real_dir || path.join(rootDir, '$server');
    const dataDir = path.join(rootMeta, '#system', 'marketplace');
    const secretFile = targetItem?.meta_folder?.real_dir
        ? path.join(targetItem.meta_folder.real_dir, '#system', 'class.js')
        : '';
    const hubMod = await globalThis.WORK_MARKETPLACE_HUB();
    cachedHub = hubMod.createMarketplaceHub({
        dataDir,
        commissionRate: Number(targetItem?.DATA?.commissionRate ?? 0.20),
        minWithdrawal: Number(targetItem?.DATA?.minWithdrawal ?? 1000),
        secretFile,
        allowAutoGenerateKey: process.env.NODE_ENV !== 'production',
    });
    return cachedHub;
}

export async function handleHttp(req, res, ctx = {}) {
    const hub = await getHub(ctx.targetItem);
    await hub.handleHttpRequest(req, res, {
        allowDevHeaderAccount: Boolean(globalThis.DEV_MODE || process.env.WORK_DEV === '1'),
    });
    return true;
}
