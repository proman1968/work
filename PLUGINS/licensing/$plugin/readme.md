# Лицензирование и поддержка WORK (`licensing`)

Корневой плагин сервера поддержки: лицензии Ed25519, заказы, ЮKassa, партнёры, личный кабинет и поддержка.
Не входит в клиентский дистрибутив (`excludeFromDistro: true`, `licensingHub: true`), по умолчанию отключён (`disabled: true`).

## Что обслуживает
- **Личный кабинет `$user`:** субформа **«Мои серверы»** в «Поддержке» `$user` (`$plugin/$folder/$class/$structure/$user/handlers/pages/form/support/my-servers/`) и её методы (`client_my_servers`, `client_server_*`, `client_profile`, `client_ticket_create`). `client_my_servers` отдаёт сервер вместе с полями лицензии для второго слоя; операторские методы поддержки требуют права записи. Методы `client_my_licenses`, `client_my_tickets` и `client_ticket_reply` остаются в API для внешних клиентов.
- **Лицензии и синхронизация:** `/api/license/*` (`WORK-LIC-v1`, `WORK-LIC-FILE-v1`, `sync`, `sync-by-token`, `send-login-code`, `send-system-email`; привязка по e-mail-коду: `binding-code/request` — код генерирует и проверяет хаб, `binding-code/verify` — привязка сервера по HWID и выдача `owk1`).
- **Каталог, оферта, расчёт:** `/api/catalog`, `/api/oferta`, `/api/quote`.
- **Заказы и платежи:** `/api/orders/*`, `/api/payments/yookassa/webhook`, `/pay/sandbox/:orderId`, `/api/orders/wallet-topup`.
- **Партнёры и франшиза:** `/api/partners/*`; личный кабинет и вход: `/api/auth/*`, `/api/cabinet/*` (принимают штатную сессию WORK `ctx.session.uid` и legacy-токены `Authorization: Bearer`).
- **Поддержка:** `/api/support/*`, `/api/tickets/:id/reply`, `/api/bots/{max,telegram,vk}/webhook`, `/api/remote-relay/*`.
- **Рабочее место поддержки:** `$plugin/$folder/$class/$structure/$server/handlers/pages/form/admin/support-desk/`; кнопка «Активировать маршруты» вызывает `support_activate_routes` плагина `licensing`, который активирует маршруты лицензирования и каскадно — маршруты активного соседнего плагина `support`.
- **Классы данных:** «Серверы», «Лицензии», «Заказы» (`PLUGINS/licensing/...`); копия плагина, явно подключённая в `/USERS`, проецирует их в `/USERS` через `types`, объекты хранятся в корневой `.data/work.db`.

SMTP берётся из `mail.json` (`store.getSmtpConfig()`), env или настроек плагина — встроенных учётных данных в коде нет. ЮKassa Shop ID / Secret Key — опциональные поля `METADATA.STATIC` (`optional: true`). `/api/network/*` обслуживает плагин `nodes_registry`.

## Миграция из legacy `license-server/`
Метод `support_migrate_legacy_store` (или `scripts/migrate-license-store.mjs`) переносит `store.json`, `authority-key.json` (с проверкой Ed25519) и `mail.json` в `#system/license-store/` плагина и синхронизирует SMTP/ЮKassa.
