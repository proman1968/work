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
    const projectItem = targetItem?.$parent?.DATA?.workHub === true ? targetItem.$parent : null;
    if (!projectItem)
        return '';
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
    if (licensingItem && typeof licensingItem.licensing_hub_public_key === 'function') {
        try {
            const res = await licensingItem.licensing_hub_public_key();
            return String(res?.publicKey || '');
        }
        catch { /* ignore */ }
    }
    return '';
}

async function getHub(targetItem) {
    const rootDir = globalThis.WORK?.real_dir || process.cwd();
    const metaDir = targetItem?.meta_folder?.real_dir || path.join(rootDir, 'PROJECTS', 'work_hub', 'billing', '$plugin');
    const dataDir = path.join(metaDir, '#system', 'billing');
    const projectItem = targetItem?.$parent?.DATA?.workHub === true ? targetItem.$parent : null;
    const dbPath = projectItem?.meta_folder?.real_dir
        ? path.join(projectItem.meta_folder.real_dir, '#system', 'work.db')
        : '';
    const trustedOwnerPublicKey = await resolveLicensingPublicKey(targetItem);
    const key = `${dataDir}|${dbPath}|${trustedOwnerPublicKey}`;
    if (cachedHub && cachedKey === key)
        return cachedHub;
    const rawLib = await targetItem?.get_item?.('~/lib/billing.js');
    const libFile = Array.isArray(rawLib) ? rawLib.at(-1) : rawLib;
    const libPath = libFile?.real_dir ? path.join(libFile.real_dir, libFile.id || 'billing.js') : path.resolve(import.meta.dirname, '..', '..', 'lib', 'billing.js');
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
    });
    cachedKey = key;
    return cachedHub;
}

export async function handleHttp(req, res, ctx = {}) {
    const targetItem = ctx.item || ctx.targetItem;
    const url = new URL(`https://localhost${req.url || '/'}`);
    const pathname = decodeURIComponent(url.pathname).replace(/\/+$/, '') || '/';
    const method = String(req.method || 'GET').toUpperCase();
    // Публичный корень billing.odant.org — редирект в интерфейс WORK (клиент без ролей попадает в «Личный кабинет» по portalPath)
    if ((method === 'GET' || method === 'HEAD') && (pathname === '/' || pathname === '/index.html'))
        return sendRedirect(res, 'https://license.odant.org/'), true;
    const hub = await getHub(targetItem);
    await hub.handleHttpRequest(req, res, {
        allowDevHeaderAccount: Boolean(globalThis.DEV_MODE || process.env.WORK_DEV === '1'),
        allowAdminHeader: Boolean(ctx.allowAdminHeader),
    });
    return true;
}

function sendRedirect(res, location) {
    res.writeHead(302, { Location: location, 'Cache-Control': 'no-cache' });
    res.end();
}
