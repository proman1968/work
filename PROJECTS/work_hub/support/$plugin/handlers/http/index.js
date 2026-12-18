/**
 * HTTP-обработчик плагина support: делегирует обработку службы поддержки
 * единому экземпляру licensing (WORK HUB).
 */
import path from 'node:path';
import { pathToFileURL } from 'node:url';

async function loadLicensing(item) {
    const rootDir = globalThis.WORK?.real_dir || process.cwd();
    const projectItem = item?.$parent?.DATA?.workHub === true ? item.$parent : null;
    const licensingItem = projectItem
        ? await projectItem.get_item?.('licensing').catch(() => null)
        : null;
    const baseRel = licensingItem?.meta_folder?.real_dir
        || path.join(rootDir, 'PROJECTS', 'work_hub', 'licensing', '$plugin');
    const mod = await import(pathToFileURL(path.join(baseRel, 'handlers', 'http', 'index.js')).href);
    return { mod, licensingItem };
}

export async function handleHttp(req, res, ctx = {}) {
    const { mod, licensingItem } = await loadLicensing(ctx.item);
    if (licensingItem && typeof mod.getWorkSupportHub === 'function') {
        const hub = await mod.getWorkSupportHub(licensingItem);
        if (hub) {
            await hub.handleHttpRequest(req, res);
            return true;
        }
    }
    res.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: false, error: 'Хранилище поддержки WORK HUB не готово' }));
    return true;
}
