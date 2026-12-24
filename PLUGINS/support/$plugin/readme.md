# Поддержка WORK (`support`)

Плагин сервера поддержки: тикеты SLA, ИИ-деск, боты MAX/Telegram/VK, SMS/SMTP и удалённый релей.
Не входит в клиентский дистрибутив (`excludeFromDistro: true`, `supportHubPlugin: true`), по умолчанию отключён.

- Использует единое хранилище соседнего плагина `licensing` в `/PLUGINS` (таблицы корневой `.data/work.db` и `#system` плагина лицензирования).
- HTTP API `/api/support/*`, `/api/tickets/*`, `/api/bots/*`, `/api/remote-relay/*` активируется методом `support_activate_routes` (маршруты на основном домене, `host: '*'`); в рабочем месте поддержки плагина `licensing` он вызывается каскадно из `support_activate_routes` плагина `licensing`.
- Личные обращения пользователя доступны в единой субформе «Обращения в поддержку» контейнера «Поддержка WORK» (`form/support`) его личного кабинета `/USERS/<uid>`.
- **Классы данных:** «Обращения» (`PLUGINS/support/Обращения`); копия плагина, явно подключённая в `/USERS`, проецирует их в `/USERS` через `types`, объекты хранятся в корневой `.data/work.db`.
