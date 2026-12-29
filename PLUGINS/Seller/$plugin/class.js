/**
 * Плагин «Продавец»: публикация плагинов WORK в Маркетплейс, версии, статусы модерации.
 *
 * Вся публикация вынесена из ядра в этот плагин: действие «Публиковать» и экран
 * «Мои публикации» наследуются активными плагинами через ветку `$plugin/$folder/...`.
 * node:-импорты ленивые (внутри функций): class.js грузится и в браузере (typifier ~/class.js).
 */

function parsePostPayload(params = {}) {
    let post = params.post ?? params.body ?? params.data;
    if (typeof post === 'string' && post.trim()) {
        try { post = JSON.parse(post); } catch { /* keep */ }
    }
    return (post && typeof post === 'object' && !Array.isArray(post)) ? { ...params, ...post } : params;
}

async function loadSellerLib(item) {
    const path = await import('node:path');
    const { pathToFileURL } = await import('node:url');
    const metaDir = item?.meta_folder?.real_dir || path.join(globalThis.WORK?.real_dir || process.cwd(), 'PLUGINS', 'Seller', '$plugin');
    return import(pathToFileURL(path.join(metaDir, 'lib', 'seller.js')).href);
}

export default {
    label: 'Продавец',
    version: 1,
    category: 'Маркетплейс',
    description: 'Публикация плагинов в Маркетплейс WORK, версии, отчёты модерации и состояние публикаций',
    icon: 'carbon:currency',
    sellerPlugin: true,
    excludeFromDistro: true,
    disabled: true,
    form: 'seller',
    ACCESS: {
        seller_publish: 'admin',
        seller_publications: 'admin',
    },

    /** Опубликовать целевой плагин (params.path): корневой — в Маркетплейс, проектная копия — в /PLUGINS. */
    async seller_publish(params = {}) {
        await this.assertAccess(params, this.constructor.ACCESS_LEVEL.BOSS);
        const payload = parsePostPayload(params);
        const targetPath = String(payload.targetPath || payload.path || '').trim();
        if (!targetPath)
            throw new Error('Не указан плагин для публикации');
        const target = await globalThis.WORK?.get_item?.(targetPath).catch(() => null);
        if (!target)
            throw new Error(`Плагин «${targetPath}» не найден`);
        const lib = await loadSellerLib(this);
        const rootDir = globalThis.WORK?.real_dir || process.cwd();
        const res = await lib.publishPlugin({
            item: target,
            params: { ...params, ...payload, path: undefined, targetPath: undefined },
            session: payload.session || params.session,
            rootDir,
        });
        return res;
    },

    /** Мои публикации: плагины автора, версии, статусы и отчёты модерации. */
    async seller_publications(params = {}) {
        await this.assertAccess(params, this.constructor.ACCESS_LEVEL.BOSS);
        const payload = parsePostPayload(params);
        const lib = await loadSellerLib(this);
        const rootDir = globalThis.WORK?.real_dir || process.cwd();
        return lib.listPublications({
            params: { ...params, ...payload },
            session: payload.session || params.session,
            rootDir,
        });
    },
};
