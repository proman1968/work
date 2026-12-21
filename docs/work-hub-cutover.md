# WORK HUB (`work.odant.org`, `license.odant.org`)

## Назначение

Хозяйские плагины и «Личный кабинет» находятся в проекте `PROJECTS/work_hub`:

- `PROJECTS/work_hub/landing` — **единственная публичная страница** `work.odant.org/` (`$handler`-страница `$plugin/$folder/$class/$structure/handlers/pages/landing/`, `public: true`);
- **«Личный кабинет»** собирается из профильных плагинов (плагин-прослойка отсутствует): клиентская роль `PROJECTS/work_hub/Клиент` (`portalRole: true`, `allowAllUsers: true`, `LINKS` с правом `read` на `licensing`, `billing`, `marketplace`) получает общий контейнер `cabinet` (`layout: 'sidebar'`) из веток `$plugin/$folder/$class/$structure/$role/handlers/pages/form/cabinet/` этих плагинов. Субформы: `my-servers` (licensing; лицензия открывается вторым слоем внутри сервера, плюс обращение в поддержку), `my-wallet` (billing; плюс обращение в поддержку), `marketplace-client` (marketplace). Методы `client_*` работают только с данными текущей сессии WORK; при первом входе нового пользователя автоматически создаётся пустой клиентский профиль и кошелёк `0 ₽`;
- `PROJECTS/work_hub/licensing` — лицензии, ключи Ed25519, ЮKassa, заказы, франшизы, API `/api/license`, `/api/cabinet` и др., рабочее место `support-desk` в «Админке», клиентская субформа `my-servers`;
- `PROJECTS/work_hub/billing` — кошельки, двойная запись, роялти, выплаты и рабочее место `billing-desk`, API `/api/billing`, `/api/wallet`, клиентская субформа `my-wallet`;
- `PROJECTS/work_hub/marketplace` — API Маркетплейса `/api/marketplace`, рабочее место `marketplace-hub` и клиентская субформа `marketplace-client` (публичной витрины `showcase` больше нет);
- `PROJECTS/work_hub/support` — тикеты, боты MAX/Telegram/VK, удалённый релей (единое хранилище `licensing`);
- `PROJECTS/work_hub/nodes_registry` — API `/api/network`, реестр серверов и аттестация, рабочее место `nodes-desk` (публичного каталога `catalog` больше нет).

Единый источник истины проекта — `PROJECTS/work_hub/$project/#system/work.db`. Хозяйские плагины и «Личный кабинет» в клиентский дистрибутив не входят (`excludeFromDistro: true`).

## Адреса и вход клиента

- `license.odant.org` — интерфейс WORK и API Хаба (`/api/*`).
- `work.odant.org/` — только публичный лендинг (`page: 'landing'`); никаких `/cabinet`, `/market`, `/nodes` больше нет.
- `support.odant.org`, `market.odant.org`, `billing.odant.org` — тихие алиасы **только API-маршрутов** `/api/*` (без публичных HTML-страниц); уже выданные токены `owk1` и вебхуки продолжают работать.
- Вход клиента: пользователь без назначений в дереве структур (`isUnassigned`) входит в explorer на `license.odant.org`; explorer автоматически открывает портальную роль из `portalPath` (`/PROJECTS/work_hub/Клиент`), форма `cabinet` приходит в неё из `$role`-веток профильных плагинов `licensing`, `billing`, `marketplace` по `LINKS` как вкладку, дерево свёрнуто, в левой полосе — кнопка «Личный кабинет» и штатный личный раздел `/USERS/<uid>` («Профиль», «Настройки», «Выйти»). Чужие пользователи в `/USERS` клиенту не видны.
- Все маршруты виртуальных хостов записываются в `#system/http-routes.json` действием «Миграция WORK HUB» (или методами `*_activate_routes`) с `isolateSession: true`. Ядро анонимно отдаёт только `public: true` `$handler` лендинга и его `$handler/assets/*`.

## Порядок обновления и переключения

1. Обновить WORK на сервере (`odant-work` из npm) и проект `WORK HUB` из архива `dist-plugins/work_hub.$project` («Обновить из архива»).
2. Открыть проект **WORK HUB** → «Система → Действия» → **«Миграция WORK HUB»**:
   - переносит `store.json`, `authority-key.json`, `mail.json` в `PROJECTS/work_hub/licensing/#system/license-store/`;
   - проверяет пару Ed25519, синхронизирует SMTP/ЮKassa в `#system/class.js` плагина `licensing`;
   - идемпотентно наполняет `work.db` проекта и официальный каталог Маркетплейса по 7 видам (нажмите «Проверить (dry-run)», затем «Переехать»);
   - удаляет устаревшие узлы (`Клиенты`, `Партнёры`, старую роль `Личный кабинет`, упразднённый плагин-прослойку `cabinet`, публичные страницы `cabinet`/`showcase`/`catalog`, прежние корневые формы плагинов и ручные заглушки `landing`);
   - записывает актуальную таблицу маршрутов (только `landing` + API-алиасы, старые `workhub-*` заменяются целиком), `portalPath: /PROJECTS/work_hub/Клиент`, и возвращает шаблоны reverse-proxy.
3. Установить шаблон reverse-proxy (`deploy/work-hub.nginx.conf` или `deploy/work-hub.Caddyfile`), проверить потоковую отдачу без буферизации (`proxy_buffering off`, `proxy_request_buffering off`, `client_max_body_size 0`) и HTTP→HTTPS редирект.
4. Переключить DNS/прокси `work.odant.org`, `support.odant.org`, `market.odant.org`, `billing.odant.org` на `license.odant.org`.
5. Проверить: `GET https://work.odant.org/` (лендинг), `GET https://license.odant.org/api/marketplace/catalog`, удалённые страницы `/cabinet`, `/market`, `/nodes` на `work.odant.org` больше не отдают публичных страниц, API-алиасы `/api/*` на `support.odant.org`/`market.odant.org`/`billing.odant.org` отвечают, вход клиента на `license.odant.org` сразу открывает «Личный кабинет» с тремя вкладками (Мои серверы с лицензией вторым слоем, Кошелёк, Маркетплейс), синхронизацию лицензии, вебхук ЮKassa.

## Откат

Старый процесс `license-server` сохраняется до подтверждения стабильности:

1. Вернуть DNS/прокси-записи доменов на прежний процесс.
2. При необходимости вернуть исходный `#system/http-routes.json` из резервной копии, созданной действием миграции.
3. Данные `license-server` не изменяются при переносе; для повторного запуска откат не требует обратной миграции.

## Обслуживание

Операции (выпуск и продление лицензий, модерация каталога, холды роялти, тикеты и заявки партнёров `NODES`) выполняют четыре автономные ИИ-роли проекта WORK HUB (`Директор Хаба`, `Модератор Маркетплейса`, `Биллинг и Лицензии`, `Поддержка и Партнёры`). Свободная регистрация клиентов без расхода рабочих мест обеспечена штатной безлимитной Ed25519-лицензией сервера (`unlimited: true`), а разделение данных «только свои» в классах данных — режимом `byOwner` (`owner` объекта).
