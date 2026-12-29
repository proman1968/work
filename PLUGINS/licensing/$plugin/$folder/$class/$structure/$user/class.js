/**
 * Шаблонный слой `$user` плагина `licensing`: проксирует личные методы вкладки «Мои серверы»
 * напрямую с узла пользователя `/USERS/<uid>` через `this.getPlugin('licensing')`,
 * чтобы браузер обычного пользователя (`DEV_MODE = false`, без прав чтения `/USERS/licensing`)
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

async function resolveLicensingForUser(userItem) {
    let plugin = await userItem.getPlugin?.('licensing');
    if (!plugin && typeof globalThis.WORK?.get_item === 'function') {
        const found = await globalThis.WORK.get_item('/PLUGINS/licensing').catch(() => null);
        plugin = Array.isArray(found) ? found.at(-1) : found;
        await plugin?.init?.catch?.(() => null);
        if (plugin?.DATA?.disabled === true)
            plugin = null;
    }
    if (!plugin || typeof plugin.client_my_servers !== 'function')
        throw new Error('Лицензирование и поддержка временно недоступны');
    return plugin;
}

export default {
    ACCESS: {
        client_profile: 'user',
        client_my_servers: 'user',
        client_server_create: 'write',
        client_server_ensure_by_hwid: 'write',
        client_server_rename: 'write',
        client_server_delete: 'write',
        client_ticket_create: 'write',
        client_binding_link_claim: 'write',
    },
    EFFECTS: {
        client_profile: 'read',
        client_my_servers: 'read',
        client_server_create: 'write',
        client_server_ensure_by_hwid: 'write',
        client_server_rename: 'write',
        client_server_delete: 'outbound',
        client_ticket_create: 'outbound',
        client_binding_link_claim: 'write',
    },

    async client_profile(params = {}, post) {
        assertOwnUserCabinet(this, params);
        return (await resolveLicensingForUser(this)).client_profile(params, post);
    },
    async client_my_servers(params = {}, post) {
        assertOwnUserCabinet(this, params);
        return (await resolveLicensingForUser(this)).client_my_servers(params, post);
    },
    async client_server_create(params = {}, post) {
        assertOwnUserCabinet(this, params);
        return (await resolveLicensingForUser(this)).client_server_create(params, post);
    },
    async client_server_ensure_by_hwid(params = {}, post) {
        assertOwnUserCabinet(this, params);
        return (await resolveLicensingForUser(this)).client_server_ensure_by_hwid(params, post);
    },
    async client_server_rename(params = {}, post) {
        assertOwnUserCabinet(this, params);
        return (await resolveLicensingForUser(this)).client_server_rename(params, post);
    },
    async client_server_delete(params = {}, post) {
        assertOwnUserCabinet(this, params);
        return (await resolveLicensingForUser(this)).client_server_delete(params, post);
    },
    async client_ticket_create(params = {}, post) {
        assertOwnUserCabinet(this, params);
        return (await resolveLicensingForUser(this)).client_ticket_create(params, post);
    },
    async client_binding_link_claim(params = {}, post) {
        assertOwnUserCabinet(this, params);
        return (await resolveLicensingForUser(this)).client_binding_link_claim(params, post);
    },
};
