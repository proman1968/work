/**
 * HTTP-обработчик хозяйского плагина «Маркетплейс WORK» (WORK HUB).
 * Обслуживает публичную витрину `handlers/pages/showcase/index.html` (7 видов товаров),
 * её относительную статику `./assets/*` и HTTP API `/api/marketplace/*`, `/api/wallet/*`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createMarketplaceHub } from '../../lib/hub.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PAGE_DIR = path.resolve(__dirname, '..', 'pages', 'showcase');
const SHOWCASE_HTML = path.join(PAGE_DIR, 'index.html');
const ASSETS_DIR = path.join(PAGE_DIR, 'assets');

const MIME_BY_EXT = Object.freeze({
    '.css': 'text/css; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.ico': 'image/x-icon',
    '.woff2': 'font/woff2',
});

let cachedHub = null;
let cachedKey = '';

async function getHub(targetItem) {
    const rootDir = globalThis.WORK?.real_dir || process.cwd();
    const metaDir = targetItem?.meta_folder?.real_dir || path.join(rootDir, 'PROJECTS', 'work_hub', 'marketplace', '$plugin');
    const dataDir = path.join(metaDir, '#system', 'marketplace');
    const projectDir = path.resolve(metaDir, '..', '..');
    const authorityKeyFile = path.join(projectDir, 'licensing', '$plugin', '#system', 'license-store', 'authority-key.json');
    const key = `${dataDir}|${authorityKeyFile}`;
    if (cachedHub && cachedKey === key)
        return cachedHub;
    cachedHub = createMarketplaceHub({
        dataDir,
        commissionRate: Number(targetItem?.DATA?.commissionRate ?? 0.30),
        minWithdrawal: Number(targetItem?.DATA?.minWithdrawal ?? 1000),
        requireModeration: targetItem?.DATA?.requireModeration !== false,
        aiAutoModeration: targetItem?.DATA?.aiAutoModeration !== false,
        trustedPublishers: targetItem?.DATA?.trustedPublishers || ['ODANT'],
        authorityKeyFile,
        royaltyHoldDays: Number(targetItem?.DATA?.royaltyHoldDays ?? 14),
        graceDays: Number(targetItem?.DATA?.graceDays ?? 7),
        allowAutoGenerateKey: process.env.NODE_ENV !== 'production',
    });
    cachedKey = key;
    return cachedHub;
}

function sendHtml(res, method, html) {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
    res.end(method === 'HEAD' ? '' : html);
}

function sendAsset(res, method, relPath) {
    const clean = String(relPath || '').replace(/\\/g, '/').replace(/^\/+/, '');
    if (!clean || clean.includes('..') || clean.includes('\0')) {
        res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: 'Файл не найден' }));
        return;
    }
    const full = path.resolve(ASSETS_DIR, clean);
    if (!full.startsWith(path.resolve(ASSETS_DIR) + path.sep) || !fs.existsSync(full) || !fs.statSync(full).isFile()) {
        res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: 'Файл не найден' }));
        return;
    }
    const buf = fs.readFileSync(full);
    res.writeHead(200, {
        'Content-Type': MIME_BY_EXT[path.extname(full).toLowerCase()] || 'application/octet-stream',
        'Content-Length': String(buf.length),
        'Cache-Control': process.env.WORK_DEV ? 'no-cache' : 'public, max-age=3600',
    });
    res.end(method === 'HEAD' ? '' : buf);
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
            const html = fs.existsSync(SHOWCASE_HTML)
                ? fs.readFileSync(SHOWCASE_HTML, 'utf-8')
                : '<h1>Маркетплейс WORK</h1>';
            sendHtml(res, method, html);
            return true;
        }
        if (pathname.startsWith('/assets/')) {
            sendAsset(res, method, pathname.slice('/assets/'.length));
            return true;
        }
        if (pathname.startsWith('/market/assets/')) {
            sendAsset(res, method, pathname.slice('/market/assets/'.length));
            return true;
        }
    }

    const hub = await getHub(targetItem);
    await hub.handleHttpRequest(req, res, {
        allowDevHeaderAccount: Boolean(globalThis.DEV_MODE || process.env.WORK_DEV === '1'),
    });
    return true;
}
