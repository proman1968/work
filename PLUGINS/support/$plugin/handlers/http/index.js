/**
 * HTTP-обработчик плагина support: делегирует обработку службы поддержки
 * единому экземпляру соседнего плагина licensing в том же контейнере (`/PLUGINS` или проект).
 */
import path from 'node:path';
import { pathToFileURL } from 'node:url';

async function findLicensing(item) {
    const container = item?.$parent || null;
    if (!container)
        return null;
    const kids = (await Promise.resolve(container.children || container.items || []).catch(() => [])) || [];
    for (const kid of kids) {
        if (!kid)
            continue;
        await kid.init?.catch?.(() => null);
        if (kid.DATA?.licensingHub === true || kid.id === 'licensing')
            return kid;
    }
    return null;
}

async function loadLicensing(item) {
    const rootDir = globalThis.WORK?.real_dir || process.cwd();
    const licensingItem = await findLicensing(item);
    const baseRel = licensingItem?.meta_folder?.real_dir
        || path.join(rootDir, 'PLUGINS', 'licensing', '$plugin');
    const mod = await import(pathToFileURL(path.join(baseRel, 'handlers', 'http', 'index.js')).href);
    return { mod, licensingItem };
}

export async function handleHttp(req, res, ctx = {}) {
    const { mod, licensingItem } = await loadLicensing(ctx.item || ctx.targetItem);
    if (licensingItem && typeof mod.getWorkSupportHub === 'function') {
        const hub = await mod.getWorkSupportHub(licensingItem);
        if (hub) {
            await hub.handleHttpRequest(req, res, ctx);
            return true;
        }
    }
    res.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: false, error: 'Хранилище поддержки не готово' }));
    return true;
}
