/**
 * Публикация класса: Маркетплейс WORK (новая версия +1, подпись, архив, веса) или выгрузка
 * проектного плагина в библиотеку сервера `/PLUGINS` (оригинал, `publishProjectModuleToRoot`).
 * Публиковать можно только собственный класс (создан на этом сервере, подпись ключом узла).
 */
export default {
    effect: 'outbound',
    description: 'Опубликовать собственный класс: в Маркетплейс WORK (версия +1, подпись, архив, веса) или выгрузить проектный плагин в библиотеку сервера.',
    async execute(params = {}) {
        const item = this.$context;
        if (!item)
            throw new Error('Не выбран класс для публикации');
        await item.assertAccess(params, item.constructor.ACCESS_LEVEL.BOSS);
        if (params?.session && typeof item.is_real_boss === 'function') {
            const real = await item.is_real_boss(params).catch(() => false);
            if (!real)
                throw new Error('Публикация доступна только фактическому боссу (без замещения)');
        }
        const rootDir = globalThis.WORK?.real_dir || process.cwd();
        const pathMod = await import('node:path');
        const { pathToFileURL } = await import('node:url');
        const mp = await import(pathToFileURL(pathMod.join(rootDir, 'sources/modules/marketplace/index.js')).href);
        const host = await mp.resolvePublicationHost(item);
        if (!host.ok)
            throw new Error(host.error);
        // Слои класса (`publishable`, `publishTarget`, вид товара, подпись) — единые данные узла.
        const clsObj = item.DATA && typeof item.DATA === 'object' ? item.DATA : await mp.readClassObject(host.clsFile);
        let typeChain = [];
        try { typeChain = (await item.type_chain) || []; } catch { typeChain = []; }
        const info = mp.describePublishable(clsObj, { type: host.metaDir, typeChain, realDir: host.realDir, workPath: host.workPath, containerPath: host.containerPath, rootDir });
        if (!info.ok)
            throw new Error(info.error);

        if (info.target === 'library') {
            const rootMods = await mp.findRootModulesContainer();
            if (!rootMods?.real_dir)
                throw new Error('Корневой контейнер модулей не найден');
            const res = await mp.publishProjectModuleToRoot({
                projectModuleDir: host.realDir,
                modulesRootDir: rootMods.real_dir,
                modulesRootPath: rootMods.path,
                targetId: item.id,
                bumpVersion: true,
                versionPart: 'patch',
                marketplaceOverrides: {},
            });
            rootMods.reset?.();
            try {
                item.reset?.();
                item.DATA = await item.import();
            }
            catch { /* ignore */ }
            return res;
        }

        const published = await mp.pushModuleToMarketplace({ moduleDir: host.realDir, relPath: info.relPath, rootDir, overrides: { ...mp.parsePublicationOverrides(params), kind: info.kind } });
        try {
            item.reset?.();
            item.DATA = await item.import();
        }
        catch { /* ignore */ }
        return published;
    },
};
