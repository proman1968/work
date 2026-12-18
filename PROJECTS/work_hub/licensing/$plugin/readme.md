# Лицензирование и поддержка WORK (`licensing`)

Единое бэкенд-ядро лицензий, заказов, личного кабинета и поддержки WORK HUB.
Не входит в клиентский дистрибутив (`excludeFromDistro: true`, `licensingHub: true`).

## Что обслуживает
- **Единый Личный кабинет:** `$handler/class.js` (`public: true`) в `handlers/pages/cabinet/` + `$handler/page.js` и `$handler/assets/*` (публично `work.odant.org/cabinet/` и `support.odant.org/` по маршруту с `page: 'cabinet'`, по WORK-адресу — `PROJECTS/work_hub/licensing/~/handlers/pages/cabinet/` и через меню `pages`).
  - вход по одноразовому коду Email (`/api/auth/send-code`, `/api/auth/verify-code`) или по токену сессии;
  - лицензии и серверы (`/api/cabinet/servers/*`), реквизиты (`/api/cabinet/profile`), обращения (`/api/cabinet/tickets`);
  - заказы и счета (`/api/cabinet/orders/draft|pay|cancel`, `/api/orders/:id/invoice`), франшизы (`/api/cabinet/franchises/*`);
  - токен владельца `owk1` (`/api/cabinet/token`) для Маркетплейса и кошелька.
- **Лицензии и синхронизация:** `/api/license/*` (`WORK-LIC-v1`, `WORK-LIC-FILE-v1`, `sync`, `sync-by-token`, `send-login-code`, `send-system-email`).
- **Каталог, оферта, расчёт:** `/api/catalog`, `/api/oferta`, `/api/quote`.
- **Заказы и платежи:** `/api/orders/*`, `/api/payments/yookassa/webhook`, `/pay/sandbox/:orderId`, `/api/orders/wallet-topup` (пополнение `work-wallet`).
- **Партнёры и франшиза:** `/api/partners/*`.
- **Поддержка:** `/api/support/*`, `/api/tickets/:id/reply`, `/api/bots/{max,telegram,vk}/webhook`, `/api/remote-relay/*`, `/api/agent/chat` (штатный ИИ-агент WORK).
- **Рабочее место поддержки:** `handlers/pages/form/support-desk/`.

SMTP берётся из `mail.json` (`store.getSmtpConfig()`), env или настроек плагина — встроенных учётных данных в коде нет.
ЮKassa Shop ID / Secret Key — опциональные поля `METADATA.STATIC` (`optional: true`).
`/api/network/*` обслуживает плагин `nodes_registry` (дубля в licensing нет). HTML-админка `/admin` удалена — управление через штатные формы WORK HUB.

## Миграция из legacy `license-server/`
Действие «Миграция WORK HUB» (в проекте `WORK HUB` → Система → Действия) или `support_migrate_legacy_store` переносит `store.json`, `authority-key.json` (с проверкой Ed25519) и `mail.json` в `#system/license-store/` и синхронизирует SMTP/ЮKassa в `#system/class.js` плагина.
