/**
 * Шаблонный слой `$user` плагина `marketplace`: проксирует личный метод вкладки «Мои товары»
 * напрямую с узла пользователя `/USERS/<uid>` через `this.getPlugin('marketplace')`,
 * чтобы браузер обычного пользователя (`DEV_MODE = false`, без прав чтения `/USERS/marketplace`)
 * работал штатно через `$item.fetch(...)` с проверкой владельца.
 */
function assertOwnUserCabinet(userItem, params = {}) {
    if (!userItem?.id || userItem?.DATA?.usersContainer)
        throw new Error('Доступ запрещён');
    const uid = String(userItem.constructor?.resolveUid?.(params) || params?.session?.uid || '').trim();
    if (!uid || userItem.id !== uid)
        throw new Error('Доступ запрещён');
    return uid;
}

async function resolveMarketplaceForUser(userItem) {
    let plugin = await userItem.getPlugin?.('marketplace');
    if (!plugin && typeof globalThis.WORK?.get_item === 'function') {
        const found = await globalThis.WORK.get_item('/PLUGINS/marketplace').catch(() => null);
        plugin = Array.isArray(found) ? found.at(-1) : found;
        await plugin?.init?.catch?.(() => null);
        if (plugin?.DATA?.disabled === true)
            plugin = null;
    }
    if (!plugin || typeof plugin.client_my_products !== 'function')
        throw new Error('Маркетплейс временно недоступен');
    return plugin;
}

export default {
    ACCESS: {
        client_my_products: 'user',
    },
    EFFECTS: {
        client_my_products: 'read',
    },

    async client_my_products(params = {}, post) {
        assertOwnUserCabinet(this, params);
        return (await resolveMarketplaceForUser(this)).client_my_products(params, post);
    },
};
