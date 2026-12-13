# PLUGINS — домен плагинов (`$domain`)

> Справочник; норма архитектуры — `docs/architecture.md`.

Контейнер прикладных, учётных и интеграционных плагинов плоского типа `$plugin` (`/PLUGINS/Register`, `/PLUGINS/Geo`, `/PLUGINS/1C`, `/PLUGINS/Telegram` и др.), группируемых в дереве по свойству `category`.

## Правила

1. Внутри `/PLUGINS` размещаются эталонные функциональные пакеты (`$plugin`):
   - **Учётные и прикладные плагины** (`Register`, `Geo`, `KLADR`, `Process`) — классы данных (`FIELDS`, `POSTINGS`, `OVERLAY`, `SOURCE`), формы и печатные шаблоны.
   - **Коннекторы и MCP-серверы** (`1C`, `2GIS`, `Bitrix24`, `CBR`, `DaData`, `DuckDuckGo`, `Marketplaces`, `RuCalendar`, `SearXNG`, `Telegram`, `Weather`, `Yandex`, `YandexDisk`) — прикладные методы (`SCHEMA`), настройки и секреты (`#system/`), конфигурация MCP (`ai/mcp.json`, `mcp: true`), а также собственные эксперты и навыки (`ai/AGENT.md`, `ai/skills/`).
2. Копии плагинов внутри структур (`/PROJECTS/<Проект>/PLUGINS/<Плагин>`) наследуют оригинал через `ancestor` в `class.js` и переопределяют только свои настройки и секреты.
3. На каждом узле `$plugin` доступен переключатель активности (`disabled: true` в `class.js`): в `/PLUGINS/<Плагин>` он отключает плагин для всей системы, а внутри структуры — только для неё и её потомков.
