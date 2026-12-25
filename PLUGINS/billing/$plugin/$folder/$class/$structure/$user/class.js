/**
 * Шаблонный слой `$user` плагина `billing`: проксирует личные методы вкладки «Мой кошелёк»
 * напрямую с узла пользователя `/USERS/<uid>` через `this.getPlugin('billing')`,
 * чтобы браузер обычного пользователя (`DEV_MODE = false`, без прав чтения `/USERS/billing`)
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

async function resolveBillingForUser(userItem) {
    let plugin = await userItem.getPlugin?.('billing');
    if (!plugin && typeof globalThis.WORK?.get_item === 'function') {
        const found = await globalThis.WORK.get_item('/PLUGINS/billing').catch(() => null);
        plugin = Array.isArray(found) ? found.at(-1) : found;
        await plugin?.init?.catch?.(() => null);
        if (plugin?.DATA?.disabled === true)
            plugin = null;
    }
    if (!plugin || typeof plugin.client_wallet !== 'function')
        throw new Error('Биллинг временно недоступен');
    return plugin;
}

export default {
    ACCESS: {
        client_wallet: 'user',
        client_wallet_topup: 'write',
        client_wallet_withdraw: 'write',
        client_ticket_create: 'write',
    },
    EFFECTS: {
        client_wallet: 'read',
        client_wallet_topup: 'outbound',
        client_wallet_withdraw: 'outbound',
        client_ticket_create: 'outbound',
    },

    async client_wallet(params = {}, post) {
        assertOwnUserCabinet(this, params);
        return (await resolveBillingForUser(this)).client_wallet(params, post);
    },
    async client_wallet_topup(params = {}, post) {
        assertOwnUserCabinet(this, params);
        return (await resolveBillingForUser(this)).client_wallet_topup(params, post);
    },
    async client_wallet_withdraw(params = {}, post) {
        assertOwnUserCabinet(this, params);
        return (await resolveBillingForUser(this)).client_wallet_withdraw(params, post);
    },
    async client_ticket_create(params = {}, post) {
        assertOwnUserCabinet(this, params);
        return (await resolveBillingForUser(this)).client_ticket_create(params, post);
    },
};
