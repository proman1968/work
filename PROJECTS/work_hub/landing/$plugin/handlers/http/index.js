/**
 * HTTP-обработчик плагина landing (WORK HUB).
 * Отдаёт публичную страницу-плагин `handlers/pages/landing/index.html` и её относительную
 * статику `./assets/*` (на публичном домене work.odant.org и по WORK-адресу pages/landing).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PAGE_DIR = path.resolve(__dirname, '..', 'pages', 'landing');
const PAGE_FILE = path.join(PAGE_DIR, 'index.html');
const ASSETS_DIR = path.join(PAGE_DIR, 'assets');

const MIME_BY_EXT = Object.freeze({
    '.css': 'text/css; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.ico': 'image/x-icon',
    '.html': 'text/html; charset=utf-8',
    '.pdf': 'application/pdf',
    '.woff2': 'font/woff2',
});

function sendJson(res, status, data) {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(data));
}

function sendHtml(res, method, html) {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
    res.end(method === 'HEAD' ? '' : html);
}

function sendAsset(res, method, relPath) {
    const clean = String(relPath || '').replace(/\\/g, '/').replace(/^\/+/, '');
    if (!clean || clean.includes('..') || clean.includes('\0'))
        return sendJson(res, 404, { ok: false, error: 'Файл не найден' });
    const full = path.resolve(ASSETS_DIR, clean);
    if (!full.startsWith(path.resolve(ASSETS_DIR) + path.sep) || !fs.existsSync(full) || !fs.statSync(full).isFile())
        return sendJson(res, 404, { ok: false, error: 'Файл не найден' });
    const buf = fs.readFileSync(full);
    res.writeHead(200, {
        'Content-Type': MIME_BY_EXT[path.extname(full).toLowerCase()] || 'application/octet-stream',
        'Content-Length': String(buf.length),
        'Cache-Control': process.env.WORK_DEV ? 'no-cache' : 'public, max-age=3600',
    });
    res.end(method === 'HEAD' ? '' : buf);
}

export async function handleHttp(req, res) {
    const method = String(req.method || 'GET').toUpperCase();
    const url = new URL(`https://localhost${req.url || '/'}`);
    const pathname = decodeURIComponent(url.pathname).replace(/\/+$/, '') || '/';

    if (method === 'GET' || method === 'HEAD') {
        if (pathname === '/' || pathname === '/index.html' || pathname === '/landing') {
            if (!fs.existsSync(PAGE_FILE)) {
                sendJson(res, 404, { ok: false, error: 'Страница лендинга не найдена' });
                return true;
            }
            sendHtml(res, method, fs.readFileSync(PAGE_FILE, 'utf-8'));
            return true;
        }
        if (pathname === '/favicon.ico') {
            sendAsset(res, method, 'odant-logo.png');
            return true;
        }
        if (pathname.startsWith('/assets/')) {
            sendAsset(res, method, pathname.slice('/assets/'.length));
            return true;
        }
        if (pathname.startsWith('/landing/assets/')) {
            sendAsset(res, method, pathname.slice('/landing/assets/'.length));
            return true;
        }
    }
    sendJson(res, 404, { ok: false, error: `Ресурс лендинга не найден: ${pathname}` });
    return true;
}
