/**
 * Шаблонный слой `$user` плагина `tunnel_hub`: проксирует личные методы вкладки «Мои туннели»
 * напрямую с узла пользователя `/USERS/<uid>` через `this.getPlugin('tunnel_hub')`,
 * чтобы браузер обычного пользователя (`DEV_MODE = false`, без прав чтения `/USERS/tunnel_hub`)
 * работал штатно через `$item.fetch(...)` с проверкой владельца и CSRF.
 */
function assertOwnUserCabinet(userItem, params = {}) {
    if (!userItem?.id || userItem?.DATA?.usersContainer)
        throw new Error('Доступ запрещён');
    const uid = String(userItem.constructor?.resolveUid?.(params) || params?.session?.uid || '').trim();
    if (!uid || userItem.id !== uid)
        throw new Error('Доступ запрещён');
    return uid;
}

async function resolveTunnelHubForUser(userItem) {
    let plugin = await userItem.getPlugin?.('tunnel_hub');
    if (!plugin && typeof globalThis.WORK?.get_item === 'function') {
        const found = await globalThis.WORK.get_item('/PLUGINS/tunnel_hub').catch(() => null);
        plugin = Array.isArray(found) ? found.at(-1) : found;
        await plugin?.init?.catch?.(() => null);
        if (plugin?.DATA?.disabled === true)
            plugin = null;
    }
    if (!plugin || typeof plugin.client_my_tunnels !== 'function')
        throw new Error('Шлюз туннелей временно недоступен');
    return plugin;
}

export default {
    ACCESS: {
        my_tunnels_list: 'user',
        my_tunnels_rename: 'write',
        my_tunnels_release: 'write',
    },
    EFFECTS: {
        my_tunnels_list: 'read',
        my_tunnels_rename: 'outbound',
        my_tunnels_release: 'outbound',
    },

    async my_tunnels_list(params = {}) {
        assertOwnUserCabinet(this, params);
        const plugin = await resolveTunnelHubForUser(this);
        return plugin.client_my_tunnels(params);
    },

    async my_tunnels_rename(params = {}) {
        assertOwnUserCabinet(this, params);
        const plugin = await resolveTunnelHubForUser(this);
        return plugin.client_tunnel_rename(params);
    },

    async my_tunnels_release(params = {}) {
        assertOwnUserCabinet(this, params);
        const plugin = await resolveTunnelHubForUser(this);
        return plugin.client_tunnel_release(params);
    },
};
