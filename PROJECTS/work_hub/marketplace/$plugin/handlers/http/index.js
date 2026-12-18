/**
 * HTTP-обработчик хозяйского плагина «Маркетплейс WORK» (канон п. 5.2).
 * Обслуживает домен `market.odant.org`:
 *  - публичную витрину `handlers/pages/showcase/index.html` (`GET /`, `/index.html`, `/showcase`);
 *  - HTTP API `/api/marketplace/*` и `/api/wallet/*`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createMarketplaceHub } from '../../lib/hub.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SHOWCASE_HTML = path.resolve(__dirname, '..', 'pages', 'showcase', 'index.html');

let cachedHub = null;
let cachedKey = '';

async function getHub(targetItem) {
    const rootDir = globalThis.WORK?.real_dir || process.cwd();
    const metaDir = targetItem?.meta_folder?.real_dir || path.join(rootDir, 'PROJECTS', 'work_hub', 'marketplace', '$plugin');
    const dataDir = path.join(metaDir, '#system', 'marketplace');
    const secretFile = path.join(metaDir, '#system', 'class.js');
    const key = `${dataDir}|${secretFile}`;
    if (cachedHub && cachedKey === key)
        return cachedHub;
    cachedHub = createMarketplaceHub({
        dataDir,
        commissionRate: Number(targetItem?.DATA?.commissionRate ?? 0.30),
        minWithdrawal: Number(targetItem?.DATA?.minWithdrawal ?? 1000),
        requireModeration: targetItem?.DATA?.requireModeration !== false,
        aiAutoModeration: targetItem?.DATA?.aiAutoModeration !== false,
        trustedPublishers: targetItem?.DATA?.trustedPublishers || ['ODANT'],
        secretFile,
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

    if ((method === 'GET' || method === 'HEAD') && (pathname === '/' || pathname === '/index.html' || pathname === '/showcase' || pathname === '/market' || pathname === '/market/index.html' || pathname === '/market/showcase')) {
        const html = fs.existsSync(SHOWCASE_HTML)
            ? fs.readFileSync(SHOWCASE_HTML, 'utf-8')
            : '<h1>Маркетплейс WORK</h1>';
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
        res.end(method === 'HEAD' ? '' : html);
        return true;
    }

    const hub = await getHub(ctx.targetItem);
    await hub.handleHttpRequest(req, res, {
        allowDevHeaderAccount: Boolean(globalThis.DEV_MODE || process.env.WORK_DEV === '1'),
    });
    return true;
}
