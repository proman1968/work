# Лицензирование и поддержка WORK (`licensing`)

Единое бэкенд-ядро лицензий, заказов, личного кабинета и поддержки WORK HUB.
Не входит в клиентский дистрибутив (`excludeFromDistro: true`, `licensingHub: true`).

## Что обслуживает
- **Личный кабинет:** публичной страницы `cabinet` больше нет — портальная роль `PROJECTS/work_hub/Клиент` (`portalPath`) собирает контейнер `cabinet` из `$role`-веток профильных плагинов; вкладка **«Мои серверы»** и её методы (`client_my_servers`, `client_server_*`, `client_profile`, `client_ticket_create`) принадлежат этому плагину (`$plugin/$folder/$class/$structure/$role/handlers/pages/form/cabinet/my-servers/`). `client_my_servers` отдаёт сервер вместе с полями лицензии для второго слоя, а операторские методы поддержки требуют права записи (`assertAccess WRITE`). Методы `client_my_licenses`, `client_my_tickets` и `client_ticket_reply` остаются в API для внешних клиентов; отдельных вкладок «Мои лицензии» и «Поддержка» в интерфейсе нет — лицензия открывается в карточке сервера, обращения создаются контекстной кнопкой «Сообщить о проблеме» в карточке сервера и «Кошельке»:
  - вход по одноразовому коду Email (`/api/auth/send-code`, `/api/auth/verify-code`) или по токену сессии;
  - лицензии и серверы (`/api/cabinet/servers/*`), реквизиты (`/api/cabinet/profile`), обращения (`/api/cabinet/tickets`);
  - заказы и счета (`/api/cabinet/orders/draft|pay|cancel`, `/api/orders/:id/invoice`), франшизы (`/api/cabinet/franchises/*`);
  - токен владельца `owk1` (`/api/cabinet/token`) для Маркетплейса и кошелька.
- **Лицензии и синхронизация:** `/api/license/*` (`WORK-LIC-v1`, `WORK-LIC-FILE-v1`, `sync`, `sync-by-token`, `send-login-code`, `send-system-email`).
- **Каталог, оферта, расчёт:** `/api/catalog`, `/api/oferta`, `/api/quote`.
- **Заказы и платежи:** `/api/orders/*`, `/api/payments/yookassa/webhook`, `/pay/sandbox/:orderId`, `/api/orders/wallet-topup` (пополнение `work-wallet`).
- **Партнёры и франшиза:** `/api/partners/*`.
- **Поддержка:** `/api/support/*`, `/api/tickets/:id/reply`, `/api/bots/{max,telegram,vk}/webhook`, `/api/remote-relay/*`, `/api/agent/chat` (штатный ИИ-агент WORK).
- **Рабочее место поддержки:** `$plugin/$folder/$class/$structure/handlers/pages/form/admin/support-desk/`.

SMTP берётся из `mail.json` (`store.getSmtpConfig()`), env или настроек плагина — встроенных учётных данных в коде нет.
ЮKassa Shop ID / Secret Key — опциональные поля `METADATA.STATIC` (`optional: true`).
`/api/network/*` обслуживает плагин `nodes_registry` (дубля в licensing нет). HTML-админка `/admin` удалена — управление через штатные формы WORK HUB.

## Миграция из legacy `license-server/`
Действие «Миграция WORK HUB» (в проекте `WORK HUB` → Система → Действия) или `support_migrate_legacy_store` переносит `store.json`, `authority-key.json` (с проверкой Ed25519) и `mail.json` в `#system/license-store/` и синхронизирует SMTP/ЮKassa в `#system/class.js` плагина.
