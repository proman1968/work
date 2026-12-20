/**
 * Роль «Личный кабинет» проекта WORK HUB: клиентские формы (мои лицензии, серверы,
 * кошелёк, поддержка, маркетплейс). Каждый метод работает только с данными текущего
 * пользователя WORK (`session.uid`) и делегирует профильным плагинам проекта.
 */
async function findSibling(roleItem, flag) {
    const project = roleItem?.$parent;
    const kids = (await Promise.resolve(project?.children || project?.items || []).catch(() => [])) || [];
    for (const kid of kids) {
        if (!kid)
            continue;
        await kid.init?.catch?.(() => null);
        if (kid.DATA?.[flag] === true)
            return kid;
    }
    return null;
}

export default {
    label: 'Личный кабинет',
    icon: 'carbon:user-multiple',
    description: 'Личный кабинет клиента WORK HUB: кошелёк, маркетплейс, поддержка и сеть NODES (только свои данные)',
    '#security': {
        USER: 'USERS',
        LINKS: [
            { id: '/PROJECTS/work_hub/licensing', access: 'read' },
            { id: '/PROJECTS/work_hub/billing', access: 'read' },
            { id: '/PROJECTS/work_hub/marketplace', access: 'read' },
            { id: '/PROJECTS/work_hub/support', access: 'read' },
            { id: '/PROJECTS/work_hub/nodes_registry', access: 'read' },
        ],
    },
    ACCESS: {
        client_profile: 'user',
        client_my_licenses: 'user',
        client_my_servers: 'user',
        client_server_create: 'user',
        client_server_rename: 'user',
        client_server_delete: 'user',
        client_my_tickets: 'user',
        client_ticket_create: 'user',
        client_ticket_reply: 'user',
        client_wallet: 'user',
        client_wallet_topup: 'user',
        client_wallet_withdraw: 'user',
        client_marketplace_catalog: 'user',
        client_marketplace_buy: 'user',
    },

    async _delegate(params, post, flag, method) {
        const plugin = await findSibling(this, flag);
        if (!plugin)
            throw new Error('Профильный плагин WORK HUB недоступен');
        if (typeof plugin[method] !== 'function')
            throw new Error(`Метод ${method} недоступен`);
        return plugin[method](params || {}, post);
    },

    async client_profile(params = {}, post = {}) { return this._delegate(params, post, 'licensingHub', 'client_profile'); },
    async client_my_licenses(params = {}, post = {}) { return this._delegate(params, post, 'licensingHub', 'client_my_licenses'); },
    async client_my_servers(params = {}, post = {}) { return this._delegate(params, post, 'licensingHub', 'client_my_servers'); },
    async client_server_create(params = {}, post = {}) { return this._delegate(params, post, 'licensingHub', 'client_server_create'); },
    async client_server_rename(params = {}, post = {}) { return this._delegate(params, post, 'licensingHub', 'client_server_rename'); },
    async client_server_delete(params = {}, post = {}) { return this._delegate(params, post, 'licensingHub', 'client_server_delete'); },
    async client_my_tickets(params = {}, post = {}) { return this._delegate(params, post, 'licensingHub', 'client_my_tickets'); },
    async client_ticket_create(params = {}, post = {}) { return this._delegate(params, post, 'licensingHub', 'client_ticket_create'); },
    async client_ticket_reply(params = {}, post = {}) { return this._delegate(params, post, 'licensingHub', 'client_ticket_reply'); },
    async client_wallet(params = {}, post = {}) { return this._delegate(params, post, 'billingHub', 'client_wallet'); },
    async client_wallet_topup(params = {}, post = {}) { return this._delegate(params, post, 'billingHub', 'client_wallet_topup'); },
    async client_wallet_withdraw(params = {}, post = {}) { return this._delegate(params, post, 'billingHub', 'client_wallet_withdraw'); },
    async client_marketplace_catalog(params = {}, post = {}) { return this._delegate(params, post, 'marketplaceHub', 'client_marketplace_catalog'); },
    async client_marketplace_buy(params = {}, post = {}) { return this._delegate(params, post, 'marketplaceHub', 'client_marketplace_buy'); },
};
