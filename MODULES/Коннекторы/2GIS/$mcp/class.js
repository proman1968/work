/**
 * 2ГИС — MCP-сервер для карт, поиска, маршрутов и геокодирования.
 *
 * Официальный MCP-сервер 2GIS (github.com/2gis/2gis-mcp), stdio-процесс.
 * Инструменты:
 *   - search_poi        — поиск объектов (POI) по запросу и координатам
 *   - get_route         — построение маршрута (пешком/авто/публ. транспорт)
 *   - geocode           — геокодирование адреса → координаты
 *   - reverse_geocode   — обратное геокодирование координат → адрес
 *   - get_static_map    — статическая карта (URL изображения)
 *   - get_isochrone     — изохроны (зоны доступности по времени)
 *
 * Требуется API-ключ 2GIS (MAPGL_API_KEY) — получить в кабинете
 * https://manager.2gis.com/ (раздел «Менеджер Платформы»).
 * Ключ хранится в #secret/api_key (одна строка).
 */
export default {
    icon: 'carbon:map',
    label: '2ГИС (Карты, Поиск, Маршруты)',
    description: 'Официальный MCP-сервер 2GIS: поиск объектов, маршруты, геокодирование, статические карты, изохроны',

    capabilities: ['maps', 'geocoding', 'routing', 'poi-search'],
    enabled: true,

    mcp: {
        command: 'npx',
        args: ['-y', '2gis-mcp'],
        env: {
            MAPGL_API_KEY: 'secret:api_key',
        },
    },
};
