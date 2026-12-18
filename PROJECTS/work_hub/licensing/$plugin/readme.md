# Лицензирование и поддержка WORK (`work-support`)

Хозяйский серверный плагин для сервера поддержки (`https://work.odant.org` и `https://support.odant.org`, переносится через `.zip`).
Не входит в клиентский дистрибутив (`excludeFromDistro: true`, `supportHub: true`).

## Возможности
- **Публичный лендинг и личный кабинет (`https://work.odant.org`):** `handlers/pages/landing/index.html` + `assets/`, каталог ПАК и тарифов, оферта, расчёт КП, регистрация/вход, выпуск токенов `owk1`.
- **Лицензирование и биллинг (`https://support.odant.org` + обратная совместимость на `work.odant.org`):**
  - подпись и синхронизация Ed25519-лицензий (`WORK-LIC-v1`, `WORK-LIC-FILE-v1`, `/api/license/sync`, `/api/license/sync-by-token`);
  - онлайн-оплата через ЮKassa с чеками 54-ФЗ и счета-договоры для юрлиц;
  - единая касса для пополнения `work-wallet` из плагина `work-market` (`/api/orders/wallet-topup`);
  - отправка кодов входа и системных писем для подключённых серверов без собственного SMTP;
  - каталог сети `/api/network/*`, партнёры и франшиза `/api/partners/*`, боты MAX/Telegram/VK и `remote-relay`.
- **Служба поддержки `work-node/2`:** приём обращений, SLA, операторский пульт удалённого экрана (`handlers/pages/form/support-desk/`).
- **Штатные классы данных WORK (замена старого `/admin`):** `Клиенты`, `Серверы`, `Лицензии`, `Заказы`, `Партнёры`, `Обращения`.
- **Штатный ИИ-агент WORK (замена rule-based `agent.js`):** `ai/AGENT.md` + публичный `/api/agent/chat` на активной модели сервера поддержки.
- **Автономный контур (Этап 4):** метод `support_bootstrap_autonomy` и навык `bootstrap-autonomy` разворачивают 4 роли `$role` с переключаемым шлюзом `autonomyMode` (`hitl` → `autopilot`).

## Миграция со старого `license-server/`
Вызовите метод `support_migrate_legacy_store` (или `node scripts/migrate-license-store.mjs`) — переносятся `store.json`, `authority-key.json` (с криптографической проверкой Ed25519) и `mail.json` в закрытую папку `#system/license-store/`.
