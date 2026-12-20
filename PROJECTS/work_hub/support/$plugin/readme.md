# Поддержка WORK (`support`)

Служба поддержки экосистемы WORK HUB: тикеты SLA, боты MAX/Telegram/VK и удалённый релей.
Не входит в клиентский дистрибутив (`excludeFromDistro: true`, `supportHubPlugin: true`).

- HTTP API `/api/support`, `/api/tickets`, `/api/bots`, `/api/remote-relay`, `/api/agent` делегируются единому хранилищу плагина `licensing` (общий `store.json` и `work.db` проекта).
- Рабочее место поддержки — форма `licensing/$plugin/$folder/$class/$structure/handlers/pages/form/admin/support-desk/`.
- Публичный корень `support.odant.org/` перенаправляет на `https://work.odant.org/`.
