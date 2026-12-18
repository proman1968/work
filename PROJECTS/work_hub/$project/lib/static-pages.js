/**
 * Общий помощник отдачи статических страниц и ассетов плагинов WORK HUB
 * (`handlers/pages/<page>/index.html` и относительные `./assets/*`).
 * Используется HTTP-обработчиками плагинов проекта, чтобы не дублировать MIME-типы и проверку путей.
 */
import fs from 'node:fs';
import path from 'node:path';

export const MIME_BY_EXT = Object.freeze({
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

export function sendNotFound(res, message = 'Файл не найден') {
    res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: false, error: message }));
}

/** Отдать index.html страницы-плагина (без кеша). */
export function sendHtmlFile(res, method, filePath, fallbackMessage = 'Страница не найдена') {
    if (!filePath || !fs.existsSync(filePath)) {
        sendNotFound(res, fallbackMessage);
        return false;
    }
    const html = fs.readFileSync(filePath, 'utf-8');
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
    res.end(method === 'HEAD' ? '' : html);
    return true;
}

/** Безопасно отдать файл ассета из baseDir (без выхода за пределы каталога). */
export function sendStaticAsset(res, method, baseDir, relPath) {
    const clean = String(relPath || '').replace(/\\/g, '/').replace(/^\/+/, '');
    if (!clean || clean.includes('..') || clean.includes('\0')) {
        sendNotFound(res);
        return false;
    }
    const root = path.resolve(baseDir);
    const full = path.resolve(root, clean);
    if (!full.startsWith(root + path.sep) || !fs.existsSync(full) || !fs.statSync(full).isFile()) {
        sendNotFound(res);
        return false;
    }
    const buf = fs.readFileSync(full);
    res.writeHead(200, {
        'Content-Type': MIME_BY_EXT[path.extname(full).toLowerCase()] || 'application/octet-stream',
        'Content-Length': String(buf.length),
        'Cache-Control': process.env.WORK_DEV ? 'no-cache' : 'public, max-age=3600',
    });
    res.end(method === 'HEAD' ? '' : buf);
    return true;
}
