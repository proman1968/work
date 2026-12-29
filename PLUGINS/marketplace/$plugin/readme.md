# Маркетплейс WORK (`marketplace`)

Корневой плагин Маркетплейса экосистемы ODANT-WORK и движок `work-wallet`.
Не входит в клиентский дистрибутив (`excludeFromDistro: true`, `marketplaceHub: true`), по умолчанию отключён (`disabled: true`).

- **Публичная витрина:** `$handler`-страница `pages/marketplace` корня `$server` (`public: true`) — `PLUGINS/marketplace/$plugin/$folder/$class/$structure/$server/handlers/pages/marketplace/$handler/class.js`; данные каталога — из `/api/marketplace/catalog`.
- **Личный кабинет `$user`:** субформа **«Покупки и публикации»** (папка `my-products`) в «Поддержке» `$user` (`$plugin/$folder/$class/$structure/$user/handlers/pages/form/support/my-products/`) — только чтение: публикации автора и его покупки/подписки (метод `client_my_products`); общей витрины и действий в ЛК нет.
- **API:** `/api/marketplace/*`, `/api/wallet/*` на основном домене (универсальные маршруты `host: '*'`).
- **Администрирование:** рабочее место `$plugin/$folder/$class/$structure/$server/handlers/pages/form/admin/marketplace-hub/`.
- **Классы данных:** «Каталог модулей», «Покупки и лицензии» (`PLUGINS/marketplace/CATALOGS/...`) — копия плагина в `/USERS` проецирует их в `/USERS` через `types`; объекты — в корневой `.data/work.db`.
- **Типы товаров (`kind`):** `project`, `plugin`, `class`, `model`, `role`, `skill`, `agent`; единый пакет `work-class-archive` (`.zip`), потоковые веса моделей (HTTP Range, SHA-256), премодерация и ИИ-контроль, лицензии `WORK-MOD-LIC-v1`/`WORK-MOD-LIC-v2` (v2 — при ключе ЦС от licensing, kind входит в подпись).
- **Монетизация:** `pricing` (по умолчанию 100 ₽/мес за проект, первый проект бесплатно), `requires`/бандлы, сплит 70/30 через плагин `billing`, холд роялти 14 дней, grace-период 7 дней; все авторы публикуются по одинаковым правилам, отдельного официального статуса нет. **Единый ledger:** при активном соседнем плагине `billing` кошелёк, сплит, холд, возвраты и выводы маркетплейс делегирует его ledger через `createMarketplaceHub({ billingLedger })` (`charge`/`refundCharge`, `charge_id` в покупке); собственный ledger — автономный резерв при выключенном billing.
