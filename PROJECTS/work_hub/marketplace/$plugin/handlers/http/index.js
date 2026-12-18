/**
 * HTTP-обработчик хозяйского плагина «Маркетплейс WORK» (WORK HUB).
 * Обслуживает публичную витрину `handlers/pages/showcase/index.html` (7 видов товаров),
 * её относительную статику `./assets/*` и HTTP API `/api/marketplace/*`, `/api/wallet/*`.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createMarketplaceHub } from '../../lib/hub.js';
import { sendHtmlFile, sendStaticAsset } from '../../../../$project/lib/static-pages.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PAGE_DIR = path.resolve(__dirname, '..', 'pages', 'showcase');
const SHOWCASE_HTML = path.join(PAGE_DIR, 'index.html');
const ASSETS_DIR = path.join(PAGE_DIR, 'assets');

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
    const auth = await resolveLicensingAuthorityKey(targetItem);
    const key = `${dataDir}|${auth.publicKey}`;
    if (cachedHub && cachedKey === key)
        return cachedHub;
    cachedHub = createMarketplaceHub({
        dataDir,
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
    const url = new URL(`https://localhost${req.url || '/'}`);
    const pathname = decodeURIComponent(url.pathname).replace(/\/+$/, '') || '/';
    const method = String(req.method || 'GET').toUpperCase();
    const targetItem = ctx.item || ctx.targetItem;

    if (method === 'GET' || method === 'HEAD') {
        // Корень и витрина; /market и /market/ приводятся к одному каталогу относительных ассетов
        if (pathname === '/market' && url.pathname !== '/market/') {
            res.writeHead(302, { Location: `/market/${url.search || ''}`, 'Cache-Control': 'no-cache' });
            res.end();
            return true;
        }
        if (pathname === '/' || pathname === '/index.html' || pathname === '/showcase' || pathname === '/market' || pathname === '/market/index.html' || pathname === '/market/showcase') {
            sendHtmlFile(res, method, SHOWCASE_HTML, 'Витрина Маркетплейса не найдена');
            return true;
        }
        if (pathname.startsWith('/assets/')) {
            sendStaticAsset(res, method, ASSETS_DIR, pathname.slice('/assets/'.length));
            return true;
        }
        if (pathname.startsWith('/market/assets/')) {
            sendStaticAsset(res, method, ASSETS_DIR, pathname.slice('/market/assets/'.length));
            return true;
        }
    }

    const hub = await getHub(targetItem);
    await hub.handleHttpRequest(req, res, {
        allowDevHeaderAccount: Boolean(globalThis.DEV_MODE || process.env.WORK_DEV === '1'),
    });
    return true;
}
