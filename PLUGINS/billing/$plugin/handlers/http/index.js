/**
 * HTTP-обработчик хозяйского плагина «Биллинг WORK».
 * Обслуживает `/api/billing/*` и `/api/wallet/*` (единый расчётный центр экосистемы).
 */
import path from 'node:path';
import { pathToFileURL } from 'node:url';

let cachedHub = null;
let cachedKey = '';

/** Публичный ключ Хаба для проверки owk1-токенов — через объявленный метод соседнего плагина licensing. */
async function resolveLicensingPublicKey(targetItem) {
    const container = targetItem?.$parent || null;
    if (!container)
        return '';
    try {
        const kids = (await Promise.resolve(container.children).catch(() => [])) || [];
        for (const k of kids) {
            if (!k || k === targetItem)
                continue;
            await k.init?.catch?.(() => null);
            if (k.DATA?.licensingHub === true && typeof k.licensing_hub_public_key === 'function') {
                const res = await k.licensing_hub_public_key();
                return String(res?.publicKey || '');
            }
        }
    }
    catch { /* ignore */ }
    return '';
}

function resolveHubDbPath(targetItem, rootDir) {
    for (let cur = targetItem; cur; cur = cur.$parent || cur.parent) {
        if (cur.DATA?.isProject === true && cur.meta_folder?.real_dir)
            return path.join(cur.meta_folder.real_dir, '#system', 'work.db');
    }
    return path.join(rootDir, '.data', 'work.db');
}

/** Продление лицензий плагинов через sibling-маркетплейс (единый выпускател); отключённый маркетплейс не участвует. */
async function resolveMarketplaceRenewer(targetItem) {
    const container = targetItem?.$parent || null;
    if (!container)
        return null;
    try {
        const kids = (await Promise.resolve(container.children).catch(() => [])) || [];
        for (const k of kids) {
            if (!k || k === targetItem)
                continue;
            await k.init?.catch?.(() => null);
            if (k.DATA?.marketplaceHub === true && k.DATA?.disabled !== true && typeof k._renewModuleLicense === 'function')
                return async (p) => k._renewModuleLicense(p);
        }
    }
    catch { /* ignore */ }
    return null;
}

async function getHub(targetItem) {
    const rootDir = globalThis.WORK?.real_dir || process.cwd();
    const metaDir = targetItem?.meta_folder?.real_dir || path.join(rootDir, 'PLUGINS', 'billing', '$plugin');
    const dataDir = path.join(metaDir, '#system', 'billing');
    const dbPath = resolveHubDbPath(targetItem, rootDir);
    const trustedOwnerPublicKey = await resolveLicensingPublicKey(targetItem);
    const licenseRenewer = await resolveMarketplaceRenewer(targetItem);
    const key = `${dataDir}|${dbPath}|${trustedOwnerPublicKey}|${licenseRenewer ? 'ren' : ''}`;
    if (cachedHub && cachedKey === key)
        return cachedHub;
    if (cachedHub) {
        try { cachedHub.close?.(); } catch { /* ignore */ }
    }
    const rawLib = await targetItem?.get_item?.('~/lib/billing.js');
    const libFile = Array.isArray(rawLib) ? rawLib.at(-1) : rawLib;
    // $file.real_dir — путь к самому файлу; join с id задваивал имя (канонический паттерн — в class.js плагина).
    const libAbs = libFile?.real_dir ? path.resolve(String(libFile.real_dir)) : '';
    const libPath = libAbs
        ? (path.extname(libAbs) ? libAbs : path.join(libAbs, libFile.id || 'billing.js'))
        : path.resolve(import.meta.dirname, '..', '..', 'lib', 'billing.js');
    const mod = await import(pathToFileURL(libPath).href);
    cachedHub = mod.createBillingHub({
        dataDir,
        dbPath,
        tablePrefix: 'hub_billing_',
        commissionRate: Number(targetItem?.DATA?.commissionRate ?? 0.30),
        royaltyHoldDays: Number(targetItem?.DATA?.royaltyHoldDays ?? 14),
        graceDays: Number(targetItem?.DATA?.graceDays ?? 7),
        minWithdrawal: Number(targetItem?.DATA?.minWithdrawal ?? 1000),
        partnerShareRate: Number(targetItem?.DATA?.partnerShareRate ?? 0),
        trustedOwnerPublicKey,
        licenseRenewer,
    });
    cachedKey = key;
    return cachedHub;
}

export async function handleHttp(req, res, ctx = {}) {
    const targetItem = ctx.item || ctx.targetItem;
    const hub = await getHub(targetItem);
    await hub.handleHttpRequest(req, res, {
        allowDevHeaderAccount: Boolean(globalThis.DEV_MODE || process.env.WORK_DEV === '1'),
        allowAdminHeader: Boolean(ctx.allowAdminHeader),
    });
    return true;
}
