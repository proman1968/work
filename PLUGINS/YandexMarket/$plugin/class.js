/**
 * Yandex Market Partner MCP (/PLUGINS/YandexMarket).
 * Секреты сохраняются в #secret/yandex_market_api_key и #secret/yandex_market_campaign_id.
 */
export default {
    excludeFromDistro: true,
    category: "Маркетплейсы",
    mcp: true,
    icon: 'carbon:shopping-catalog',
    label: 'Яндекс Маркет MCP',
    description: 'Магазины, товары/офферы, остатки, цены, заказы и отчёты через Yandex Market Partner API',
    capabilities: ['marketplace', 'yandex-market', 'ecommerce'],
    disabled: true,
};
