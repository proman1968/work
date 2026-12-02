# MODULES — домен модулей (`$domain`)

Контейнер прикладных, учётных и интеграционных модулей типа `$module` (`/MODULES/Учёт и процессы/Register`, `/MODULES/Данные/Geo`, `/MODULES/Коннекторы/1C`, `/MODULES/Коннекторы/Telegram` и др.).

## Правила

1. Внутри `/MODULES` размещаются эталонные функциональные пакеты (`$module`):
   - **Учётные и прикладные модули** (`Register`, `Geo`, `KLADR`, `Process`) — классы данных (`FIELDS`, `POSTINGS`, `OVERLAY`, `SOURCE`), формы и печатные шаблоны.
   - **Коннекторы и MCP-серверы** (`1C`, `2GIS`, `Bitrix24`, `CBR`, `DaData`, `DuckDuckGo`, `Marketplaces`, `RuCalendar`, `SearXNG`, `Telegram`, `Weather`, `Yandex`, `YandexDisk`) — прикладные методы (`SCHEMA`), настройки подключения (`#secret/`) и MCP (`mcp: { command, args, env }` или `mcp: { url, headers }`).
2. Копии модулей внутри структур (`/PROJECTS/<Организация>/MODULES/<Модуль>`) наследуют оригинал через `ancestor` и переопределяют только свои настройки и секреты.
3. На каждом узле `$module` доступен переключатель активности (`set_enabled`): в `/MODULES/<Модуль>` он блокирует модуль для всей системы, а внутри структуры — только для неё и её потомков.
