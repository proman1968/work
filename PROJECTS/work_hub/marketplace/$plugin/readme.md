# Маркетплейс WORK (`marketplace`)

Центральная витрина экосистемы ODANT-WORK и движок `work-wallet` (домен `market.odant.org`).
Не входит в клиентский дистрибутив (`excludeFromDistro: true`, `marketplaceHub: true`).

## Возможности
- **7 каноничных видов товаров (`kind`):** готовая конфигурация (`project`), плагин (`plugin`), класс данных (`class`), локальная ИИ-модель (`model`), роль (`role`), навык (`skill`), субагент (`agent`) — в едином формате `work-class-archive` (`work-plugin-package`).
- **Каталог:** публичной витрины `showcase` больше нет — каталог доступен через API `/api/marketplace/*` и клиентскую суб-форму «Маркетплейс» в «Личном кабинете» (`$plugin/$folder/$class/$structure/$role/handlers/pages/form/cabinet/marketplace-client/`; `client_marketplace_catalog` / `client_marketplace_buy`); рабочее место оператора — `$plugin/$folder/$class/$structure/handlers/pages/form/admin/marketplace-hub/`.
- **Зависимости и монетизация:** `requires` / бандлы (`sources/modules/marketplace/dependencies.js`), модели `free`, `one_time`, `subscription`, `usage`, `bundle`, `trial`; потоковые веса моделей (Range, докачка, SHA-256).
- **Распределение доходов:** 70% автору / 30% платформе, 14-дневный холд роялти, возвраты только сторно; расчёты через `billing` и `work-wallet`.
- **Токен владельца `owk1`:** подписывается общим ключом Ed25519 плагина `licensing` (`#system/license-store/authority-key.json`), собственных дублей ключа плагин не хранит.
- **Официальный каталог:** `hub_seed_official` (кнопка «Загрузить официальный каталог ODANT» в форме `marketplace-hub` и шаг миграции WORK HUB) идемпотентно публикует реальные официальные пакеты репозитория по всем 7 видам: плагины `/PLUGINS` с `excludeFromDistro: true`, навыки, субагентов, классы данных, роли, модели и конфигурацию WORK HUB. Плагин уважает `marketplace.price` пакета и `DATA.defaultPrice`: сторонние авторы публикуются по канону от 100 ₽, а официальные пакеты ODANT с флагом `official: true` допускаются бесплатными (0 ₽ при сиде миграции и кнопке формы).
- **Премодерация и ИИ-контроль:** секреты, AST-анализ, финансовые сигналы (`sources/modules/marketplace/moderation.js`).

## HTTP API
`/api/marketplace/catalog`, `publish`, `unpublish`, `my-stats`, `install`, `buy`, `download/:id` (в т.ч. `download/:id/file?path=…` для весов с Range), `/api/wallet/summary|topup|withdraw`.
