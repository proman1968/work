/**
 * Wildberries Seller MCP (/PLUGINS/Wildberries).
 * Секрет сохраняется в #secret/wb_api_token.
 */
export default {
    excludeFromDistro: true,
    category: "Маркетплейсы",
    mcp: true,
    icon: 'carbon:store',
    label: 'Wildberries Seller MCP',
    description: 'Карточки товаров, цены и скидки, склады, остатки FBS, заказы и статистика продаж Wildberries',
    capabilities: ['marketplace', 'wildberries', 'wb', 'ecommerce'],
    disabled: true,
};
