# Маркетплейс WORK (`work-market`)

Хозяйский серверный плагин для сервера поддержки (`https://market.odant.org`, переносится на `https://support.odant.org` через `.zip`).
Не входит в клиентский дистрибутив (`excludeFromDistro: true`, `marketplaceHub: true`).

## Возможности
- **Публичная витрина:** `handlers/pages/showcase/index.html` (обслуживается на `https://market.odant.org/` и напрямую по `/PLUGINS/work-market/~/handlers/pages/showcase/index.html`).
- **Единый формат `.zip`:** хранит и раздаёт плагины в каноническом формате `work-class-archive` с информативными именами файлов (`$plugin-<name>-v<version>-nosecrets.zip`), автопроверкой SHA-256 и отсутствия `#system/`.
- **Типы товаров (`kind`):** `plugin` (полный цикл на 1-м этапе), `skill`, `template`, `other`.
- **Открытая публикация и премодерация:** сторонние авторы публикуют плагины со своих серверов WORK по `owk1` + `node-key.json` через премодерацию (`pending` → `hub_moderate_listing` → `active`); доверенные издатели (`ODANT`) публикуются сразу.
- **Бесплатные и платные товары:** бесплатные (`0 ₽`) устанавливаются и скачиваются сразу по `instanceId` без оплаты и лицензии; платные оплачиваются через `work-wallet` (пополнение через ЮKassa / счёт `work-support`, единый биллинг `work-billing`, сплит **70/30** — 70% автору / 30% платформе, 14-дневный холд роялти автора) с выпуском Ed25519-лицензии `WORK-MOD-LIC-v1`.

## Активация маршрутов
Вызовите `hub_activate_routes` на узле `/PLUGINS/work-market` — в `#system/http-routes.json` пропишутся маршруты виртуального хоста `market.odant.org` (`/`), `/api/marketplace` и `/api/wallet` (`isolateSession: true`).
