/**
 * Wildberries Seller MCP (/MODULES/Маркетплейсы/Wildberries).
 * Секрет сохраняется в #secret/wb_api_token.
 */
export default {
    icon: 'carbon:store',
    label: 'Wildberries Seller MCP',
    description: 'Карточки товаров, цены и скидки, склады, остатки FBS, заказы и статистика продаж Wildberries',
    capabilities: ['marketplace', 'wildberries', 'wb', 'ecommerce'],
    enabled: true,
};
