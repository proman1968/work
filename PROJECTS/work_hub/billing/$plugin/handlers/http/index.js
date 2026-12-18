/**
 * HTTP-обработчик хозяйского плагина «Биллинг WORK».
 * Обслуживает `/api/billing/*` и `/api/wallet/*` (единый расчётный центр экосистемы).
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

let cachedHub = null;
let cachedKey = '';

function readHubPublicKey(metaDir) {
    const projectDir = path.resolve(metaDir, '..', '..');
    const keyFile = path.join(projectDir, 'licensing', '$plugin', '#system', 'license-store', 'authority-key.json');
    try {
        if (fs.existsSync(keyFile))
            return String(JSON.parse(fs.readFileSync(keyFile, 'utf-8')).publicKey || '');
    }
    catch { /* ignore */ }
    return '';
}

async function getHub(targetItem) {
    const rootDir = globalThis.WORK?.real_dir || process.cwd();
    const metaDir = targetItem?.meta_folder?.real_dir || path.join(rootDir, 'PROJECTS', 'work_hub', 'billing', '$plugin');
    const dataDir = path.join(metaDir, '#system', 'billing');
    const trustedOwnerPublicKey = readHubPublicKey(metaDir);
    const key = `${dataDir}|${trustedOwnerPublicKey}`;
    if (cachedHub && cachedKey === key)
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
    // Публичный корень billing.odant.org — редирект в единый Личный кабинет (раздел «Кошелёк и роялти»)
    if ((method === 'GET' || method === 'HEAD') && (pathname === '/' || pathname === '/index.html'))
        return sendRedirect(res, 'https://work.odant.org/cabinet/?tab=wallet'), true;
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
