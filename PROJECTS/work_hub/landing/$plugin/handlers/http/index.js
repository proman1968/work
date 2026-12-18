/**
 * HTTP-обработчик плагина landing: делегирует рендер лендинга, статики и публичных API
 * бэкенду licensing (единый экземпляр хранилища WORK HUB).
 */
import path from 'node:path';
import { pathToFileURL } from 'node:url';

let cachedHub = null;
let cachedKey = '';

async function loadLicensingHandler(item) {
    const rootDir = globalThis.WORK?.real_dir || process.cwd();
    const projectItem = item?.$parent?.DATA?.workHub === true ? item.$parent : null;
    const licensingItem = projectItem
        ? await projectItem.get_item?.('licensing').catch(() => null)
        : null;
    const baseRel = licensingItem?.meta_folder?.real_dir
        || path.join(rootDir, 'PROJECTS', 'work_hub', 'licensing', '$plugin');
    const file = path.join(baseRel, 'handlers', 'http', 'index.js');
    return import(pathToFileURL(file).href);
}

export async function getWorkSupportHub(targetItem) {
    const mod = await loadLicensingHandler(targetItem);
    return mod.getWorkSupportHub?.(targetItem) || null;
}

export async function handleHttp(req, res, ctx = {}) {
    const mod = await loadLicensingHandler(ctx.item);
    const rootDir = globalThis.WORK?.real_dir || process.cwd();
    const projectItem = ctx.item?.$parent?.DATA?.workHub === true ? ctx.item.$parent : null;
    const licensingItem = projectItem
        ? await projectItem.get_item?.('licensing').catch(() => null)
        : null;
    if (licensingItem && typeof mod.getWorkSupportHub === 'function') {
        const hub = await mod.getWorkSupportHub(licensingItem);
        if (hub) {
            await hub.handleHttpRequest(req, res);
            return true;
        }
    }
    // Запасной вариант: отдать статический index.html напрямую.
    const base = ctx.item?.meta_folder?.real_dir || path.join(rootDir, 'PROJECTS', 'work_hub', 'landing', '$plugin');
    const file = path.join(base, 'handlers', 'pages', 'landing', 'index.html');
    const fs = await import('node:fs');
    const html = fs.readFileSync(file, 'utf-8');
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
    res.end(String(req.method || 'GET').toUpperCase() === 'HEAD' ? '' : html);
    return true;
}
