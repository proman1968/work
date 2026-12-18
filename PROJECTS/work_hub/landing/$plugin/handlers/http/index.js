/**
 * HTTP-обработчик плагина landing (WORK HUB).
 * Отдаёт публичную страницу-плагин `handlers/pages/landing/index.html` и её относительную
 * статику `./assets/*` (на публичном домене work.odant.org и по WORK-адресу pages/landing).
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sendHtmlFile, sendStaticAsset, sendNotFound } from '../../../../$project/lib/static-pages.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PAGE_DIR = path.resolve(__dirname, '..', 'pages', 'landing');
const PAGE_FILE = path.join(PAGE_DIR, 'index.html');
const ASSETS_DIR = path.join(PAGE_DIR, 'assets');

export async function handleHttp(req, res) {
    const method = String(req.method || 'GET').toUpperCase();
    const url = new URL(`https://localhost${req.url || '/'}`);
    const pathname = decodeURIComponent(url.pathname).replace(/\/+$/, '') || '/';

    if (method === 'GET' || method === 'HEAD') {
        if (pathname === '/' || pathname === '/index.html' || pathname === '/landing') {
            sendHtmlFile(res, method, PAGE_FILE, 'Страница лендинга не найдена');
            return true;
        }
        if (pathname === '/favicon.ico') {
            sendStaticAsset(res, method, ASSETS_DIR, 'odant-logo.png');
            return true;
        }
        if (pathname.startsWith('/assets/')) {
            sendStaticAsset(res, method, ASSETS_DIR, pathname.slice('/assets/'.length));
            return true;
        }
        if (pathname.startsWith('/landing/assets/')) {
            sendStaticAsset(res, method, ASSETS_DIR, pathname.slice('/landing/assets/'.length));
            return true;
        }
    }
    sendNotFound(res, `Ресурс лендинга не найден: ${pathname}`);
    return true;
}
