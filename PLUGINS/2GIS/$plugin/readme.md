# 2ГИС — MCP-сервер карт и геосервисов

Официальный MCP-сервер 2GIS (`github.com/2gis/2gis-mcp`), работает как stdio-процесс через `npx 2gis-mcp`.

## Инструменты

| Инструмент | Описание |
|---|---|
| `search_poi` | Поиск объектов (POI) по запросу, координатам и радиусу |
| `get_route` | Маршрут между точками (пешком / авто / публ. транспорт) |
| `geocode` | Адрес → координаты (lat, lon) |
| `reverse_geocode` | Координаты → адрес |
| `get_static_map` | URL статической карты (PNG) |
| `get_isochrone` | Изохроны — зоны доступности по времени |

## Настройка

1. Получить API-ключ: [Менеджер Платформы 2GIS](https://manager.2gis.com/) → создать проект → скопировать ключ.
2. Сохранить ключ: в закрытой `#system/` (или через карточку «Система → Свойства»).
3. Сервис автоматически подхватит ключ через `env.MAPGL_API_KEY: 'secret:api_key'`.

## Параметры инструментов

### search_poi
- `query` (string) — что искать (например «кофейня», «Аптека»)
- `lat` (number), `lon` (number) — центр поиска
- `radius` (number) — радиус в метрах (по умолчанию 500)
- `limit` (number) — максимум результатов (по умолчанию 10)

### get_route
- `from_lat`, `from_lon` (number) — точка А
- `to_lat`, `to_lon` (number) — точка Б
- `mode` (string) — `foot` | `car` | `public_transport` (по умолчанию `car`)

### geocode
- `address` (string) — адрес в свободной форме
- `city` (string) — город (уточняет результат)

### reverse_geocode
- `lat` (number), `lon` (number)

### get_static_map
- `lat` (number), `lon` (number)
- `zoom` (number) — 1–19
- `width` (number), `height` (number) — пиксели

### get_isochrone
- `lat` (number), `lon` (number)
- `time` (number) — время в минутах
- `mode` (string) — `foot` | `car` | `public_transport`

## Примеры использования

- «Найди кофейни рядом с ул. Ленина 10, Рязань» → `geocode` → `search_poi`
- «Сколько ехать от офиса до аэропорта?» → `get_route`
- «Покажи карту района» → `get_static_map`
- «Куда можно добраться за 15 минут пешком от точки X?» → `get_isochrone`
