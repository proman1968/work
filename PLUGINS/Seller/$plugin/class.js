/**
 * Плагин «Продавец»: экран «Мои публикации» — товары автора, версии, статусы и отчёты модерации.
 *
 * Сама публикация — стандартное действие босса любого класса «Публиковать» (`$class`-слой:
 * `handlers/.../actions/publish` → методы `publish_preview`/`publish`), одинаковое для плагинов и моделей.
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
    description: 'Экран «Мои публикации»: товары автора в Маркетплейсе WORK, версии, отчёты модерации и состояние публикаций',
    icon: 'carbon:currency',
    sellerPlugin: true,
    excludeFromDistro: true,
    disabled: true,
    form: 'seller',
    ACCESS: {
        seller_publications: 'admin',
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
