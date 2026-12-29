# Лицензирование и поддержка WORK (`licensing`)

Корневой плагин сервера поддержки: лицензии Ed25519, заказы, ЮKassa, партнёры, личный кабинет и поддержка.
Не входит в клиентский дистрибутив (`excludeFromDistro: true`, `licensingHub: true`), по умолчанию отключён (`disabled: true`).

## Что обслуживает
- **Профиль `$user`:** раздел **«Серверы»** (`$plugin/$folder/$class/$structure/$user/handlers/pages/form/support/my-servers/`) и его методы (`client_my_servers`, `client_server_*`, `client_profile`, `client_ticket_create`, `client_binding_link_claim`). Кабинет — **только чтение** (действия инициируются со своей инсталляции): список серверов → карточка сервера с лицензиями, HWID, внешним доступом (туннели) и токеном маской без кнопок редактирования/удаления/обращений. Автопривязка по одноразовой ссылке (`bind=<код>`) выполняется хабом после входа (`client_binding_link_claim` → `claimBindingLink`: проверка владения HWID, чужого HWID и ключа узла), затем браузер возвращается на сервер с кодом; токен в карточке показывается маской с кнопками «Показать»/«Скопировать». `client_my_servers` отдаёт сервер вместе с полями лицензии для второго слоя. Методы `client_my_licenses`, `client_my_tickets` и `client_ticket_reply` остаются в API для внешних клиентов.
- **Лицензии и синхронизация:** `/api/license/*` (`WORK-LIC-v1`, `WORK-LIC-FILE-v1`, `sync`, `sync-by-token`, `send-login-code`, `send-system-email`; привязка по e-mail-коду: `binding-code/request` — код генерирует и проверяет хаб, `binding-code/verify` — привязка сервера по HWID и выдача `owk1`; одноразовые ссылки привязки: `binding-link/request` — код `bl1.…` по подписи ключа узла, TTL 5 минут, `binding-link/exchange` — обмен связанного кода на `owk1` с подписью ключа узла, `pending` = 202). В статусе `license_status` токен маскируется (`hasToken`), полное значение — `license_reveal_token` (admin).
- **Подарки (бесплатная выдача):** `support_issue_license` требует причину и номинал, создаёт заказ-подарок (`GFT-…`: `nominalAmountRub`, скидка 100% `discountKind: 'gift'`, `amountRub: 0`) и проводку в ledger billing (Дт `platform:gifts` → Кт `platform:gift_revenue`, метод `_billing_post_gift`); отчёт — `getGiftOrdersSummary`, `billing_gifts_report`.
- **Каталог, оферта, расчёт:** `/api/catalog`, `/api/oferta`, `/api/quote`.
- **Заказы и платежи:** `/api/orders/*`, `/api/payments/yookassa/webhook`, `/pay/sandbox/:orderId`, `/api/orders/wallet-topup`.
- **Партнёры и франшиза:** `/api/partners/*`; личный кабинет и вход: `/api/auth/*`, `/api/cabinet/*` (принимают штатную сессию WORK `ctx.session.uid` и legacy-токены `Authorization: Bearer`).
- **Поддержка:** `/api/support/*`, `/api/tickets/:id/reply`, `/api/bots/{max,telegram,vk}/webhook`, `/api/remote-relay/*`.
- **Рабочее место поддержки:** `$plugin/$folder/$class/$structure/$server/handlers/pages/form/admin/support-desk/`; кнопка «Активировать маршруты» вызывает `support_activate_routes` плагина `licensing`, который активирует маршруты лицензирования и каскадно — маршруты активного соседнего плагина `support`.
- **Классы данных:** «Серверы», «Лицензии», «Заказы» (`PLUGINS/licensing/...`); копия плагина, явно подключённая в `/USERS`, проецирует их в `/USERS` через `types`, объекты хранятся в корневой `.data/work.db`.

SMTP берётся из `mail.json` (`store.getSmtpConfig()`), env или настроек плагина — встроенных учётных данных в коде нет. ЮKassa Shop ID / Secret Key — опциональные поля `METADATA.STATIC` (`optional: true`). `/api/network/*` обслуживает плагин `nodes_registry`.

## Миграция из legacy `license-server/`
Метод `support_migrate_legacy_store` (или `scripts/migrate-license-store.mjs`) переносит `store.json`, `authority-key.json` (с проверкой Ed25519) и `mail.json` в `#system/license-store/` плагина и синхронизирует SMTP/ЮKassa.
