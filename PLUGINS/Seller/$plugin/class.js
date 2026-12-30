/**
 * Плагин «Продавец»: экран «Мои публикации» и единое действие босса «Публиковать» для всех классов.
 *
 * Действие и форма подготовки публикации (Описание, Категория, Цена, предпросмотр архива/весов)
 * поставляются веткой `$folder/$class/handlers/.../actions/publish` через `~` активного «Продавца»:
 * без установленного «Продавца» кнопки публикации нет. Форма одна для всех 7 видов товаров и режима
 * библиотеки; серверная логика — методы `publish_preview`/`publish` слоя `$class`.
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
    version: 2,
    category: 'Маркетплейс',
    description: 'Единая форма публикации товаров в Маркетплейс WORK и экран «Мои публикации»: версии, статусы и отчёты модерации',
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
