/**
 * Ozon Seller MCP (/PLUGINS/Ozon).
 * Секреты сохраняются в #secret/ozon_client_id и #secret/ozon_api_key.
 */
export default {
    excludeFromDistro: true,
    category: "Маркетплейсы",
    mcp: true,
    icon: 'carbon:shopping-bag',
    label: 'Ozon Seller MCP',
    description: 'Товары, цены, остатки, заказы FBS/FBO, аналитика и финансы через Ozon Seller API',
    capabilities: ['marketplace', 'ozon', 'ecommerce'],
    disabled: true,
};
