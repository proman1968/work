# WORK HUB (`work.odant.org`, `market.odant.org`, `license.odant.org`)

## Назначение

Хозяйские плагины центра экосистемы находятся в проекте `PROJECTS/work_hub`:

- `PROJECTS/work_hub/landing` — публичный лендинг `work.odant.org/` (`$handler`-страница `handlers/pages/landing/`, `public: true`);
- `PROJECTS/work_hub/licensing` — единый Личный кабинет `work.odant.org/cabinet/` (`$handler`-страница `handlers/pages/cabinet/`, `public: true`), лицензии, ключи Ed25519, ЮKassa, заказы, франшизы;
- `PROJECTS/work_hub/billing` — кошельки, двойная запись, роялти, выплаты и рабочее место `billing-desk`;
- `PROJECTS/work_hub/marketplace` — витрина 7 видов товаров `market.odant.org/` и `work.odant.org/market/` (`$handler`-страница `handlers/pages/showcase/`, `public: true`), API Маркетплейса;
- `PROJECTS/work_hub/support` — тикеты, боты MAX/Telegram/VK, удалённый релей (единое хранилище `licensing`);
- `PROJECTS/work_hub/nodes_registry` — публичный каталог сети NODES `work.odant.org/nodes/` (`$handler`-страница `handlers/pages/catalog/`, `public: true`), реестр серверов и аттестация, форма `nodes-desk`.

Единый источник истины проекта — `PROJECTS/work_hub/$project/#system/work.db`. Хозяйские плагины в клиентский дистрибутив не входят (`excludeFromDistro: true`).

## Адреса и предпросмотр

- `license.odant.org` — интерфейс WORK и API Хаба (`/api/*`). Публичные страницы на корне этого хоста не монтируются: каждая страница открывается по своему WORK-адресу `handlers/pages/<page>/` (например, `https://license.odant.org/PROJECTS/work_hub/landing/~/handlers/pages/landing/`), а также из меню `pages` проекта WORK HUB, плагина и профильных ролей (тонкие копии через `ancestor`).
- `work.odant.org/` → `landing` (`page: 'landing'`), `/cabinet` → `licensing` (`page: 'cabinet'`), `/market` → `marketplace` (`page: 'showcase'`), `/nodes` → `nodes_registry` (`page: 'catalog'`).
- `market.odant.org/` → витрина Маркетплейса (`page: 'showcase'`); `support.odant.org/` → кабинет (`page: 'cabinet'`); `billing.odant.org/` → редирект в кабинет (`?tab=wallet`).
- Все маршруты виртуальных хостов записываются в `#system/http-routes.json` действием «Миграция WORK HUB» (или методами `*_activate_routes`) с `isolateSession: true`; публичные страницы открываются тем же `sources/page.html` в публичном режиме, ядро анонимно отдаёт только `public: true` `$handler` и его `$handler/assets/*`.

## Порядок обновления и переключения

1. Обновить WORK на сервере (`odant-work` из npm) и проект `WORK HUB` из архива `dist-plugins/work_hub.$project` («Обновить из архива»).
2. Открыть проект **WORK HUB** → «Система → Действия» → **«Миграция WORK HUB»**:
   - переносит `store.json`, `authority-key.json`, `mail.json` в `PROJECTS/work_hub/licensing/#system/license-store/`;
   - проверяет пару Ed25519, синхронизирует SMTP/ЮKassa в `#system/class.js` плагина `licensing`;
   - идемпотентно наполняет `work.db` проекта и официальный каталог Маркетплейса по 7 видам (нажмите «Проверить (dry-run)», затем «Переехать»);
   - записывает актуальную таблицу маршрутов (старые `workhub-*` заменяются целиком) и возвращает шаблоны reverse-proxy.
3. Установить шаблон reverse-proxy (`deploy/work-hub.nginx.conf` или `deploy/work-hub.Caddyfile`), проверить потоковую отдачу без буферизации (`proxy_buffering off`, `proxy_request_buffering off`, `client_max_body_size 0`) и HTTP→HTTPS редирект.
4. Переключить DNS/прокси `work.odant.org`, `support.odant.org`, `market.odant.org`, `billing.odant.org` на `license.odant.org`.
5. Проверить: `GET https://work.odant.org/`, `GET https://market.odant.org/`, `GET https://work.odant.org/cabinet/`, `GET https://work.odant.org/nodes/`, `GET https://license.odant.org/api/marketplace/catalog`, синхронизацию лицензии, вебхук ЮKassa, вход в кабинет по коду Email.

## Откат

Старый процесс `license-server` сохраняется до подтверждения стабильности:

1. Вернуть DNS/прокси-записи доменов на прежний процесс.
2. При необходимости вернуть исходный `#system/http-routes.json` из резервной копии, созданной действием миграции.
3. Данные `license-server` не изменяются при переносе; для повторного запуска откат не требует обратной миграции.

## Обслуживание

Операции (выпуск и продление лицензий, модерация каталога, холды роялти, тикеты и заявки партнёров `NODES`) выполняют четыре автономные ИИ-роли проекта WORK HUB (`Директор Хаба`, `Модератор Маркетплейса`, `Биллинг и Лицензии`, `Поддержка и Партнёры`).
