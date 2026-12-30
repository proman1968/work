/**
 * Предпросмотр публикации класса — пробная сборка без записи файлов и без отправки:
 * новая версия, цена, состав архива, веса (SHA-256, размер), проверка на секреты.
 * Цель выбирается по декларативным свойствам класса: `publishTarget: 'library'` — библиотека /PLUGINS,
 * иначе — Маркетплейс WORK (вид товара — `marketplace.kind` или тип метапапки из реестра видов).
 */
export default {
    effect: 'read',
    description: 'Предпросмотр публикации класса: новая версия, цена, состав архива и веса — без изменения файлов и без отправки.',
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
        const clsObj = item.DATA && typeof item.DATA === 'object' ? item.DATA : await mp.readClassObject(host.clsFile);
        let typeChain = [];
        try { typeChain = (await item.type_chain) || []; } catch { typeChain = []; }
        const info = mp.describePublishable(clsObj, { type: host.metaDir, typeChain, realDir: host.realDir, workPath: host.workPath, containerPath: host.containerPath, rootDir });
        if (!info.ok)
            throw new Error(info.error);
        if (info.target === 'library') {
            const rootMods = await mp.findRootModulesContainer();
            return mp.previewProjectPublication({
                projectModuleDir: host.realDir,
                modulesRootDir: rootMods?.real_dir || '',
                modulesRootPath: rootMods?.path || '',
                targetId: item.id,
            });
        }
        return mp.previewModulePublication({ moduleDir: host.realDir, relPath: info.relPath, rootDir, overrides: { ...mp.parsePublicationOverrides(params), kind: info.kind } });
    },
};
