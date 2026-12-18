# Переключение WORK HUB (`work.odant.org` → `license.odant.org`)

## Назначение

Хозяйские плагины центра экосистемы находятся в проекте `PROJECTS/work_hub`:

- `PROJECTS/work_hub/landing` — публичный лендинг и личный кабинет `work.odant.org`;
- `PROJECTS/work_hub/licensing` — лицензии, ключи Ed25519, ЮKassa, заказы, кабинеты;
- `PROJECTS/work_hub/billing` — кошельки, двойная запись, роялти и выплаты;
- `PROJECTS/work_hub/marketplace` — витрина и API Маркетплейса;
- `PROJECTS/work_hub/support` — тикеты, боты MAX/Telegram/VK и удалённый релей;
- `PROJECTS/work_hub/nodes_registry` — реестр серверов и аттестация для `/NODES`.

Единый источник истины проекта — `PROJECTS/work_hub/$project/#system/work.db`; каталоги `Клиенты`, `Серверы`, `Лицензии`, `Заказы`, `Партнёры`, `Обращения`, счета и операции биллинга/маркетплейса переносятся в неё.

## Порядок переключения

1. Развернуть обновлённый WORK на хосте `license.odant.org`.
2. Открыть проект WORK HUB под владельцем корня `/` → «Система → Действия» → **«Миграция WORK HUB»** (действие находится внутри проекта).
3. Действие автоматически:
   - переносит `store.json`, `authority-key.json`, `mail.json` из `license-server` (или `WORK_LICENSE_DATA_DIR`) в `PROJECTS/work_hub/licensing`;
   - проверяет пару Ed25519 и сохраняет действующие ключи, чтобы выданные лицензии продолжили проверяться;
   - идемпотентно наполняет `work.db` проекта и выводит отчёт сверки;
   - записывает `#system/http-routes.json`: основной хост `license.odant.org`, `work.odant.org/` → `landing`, API-префиксы → профильные плагины, алиасы `support/market/billing.odant.org`;
   - выполняет self-test обработчиков и возвращает шаблоны reverse-proxy.
   Для предварительного просмотра можно передать `dryRun: true`.
4. Установить шаблон reverse-proxy на сервер: `deploy/work-hub.nginx.conf` или `deploy/work-hub.Caddyfile`, проверить потоковую отдачу без буферизации (`proxy_buffering off`, `proxy_request_buffering off`, `client_max_body_size 0`).
5. Переключить DNS/прокси `work.odant.org`, `support.odant.org`, `market.odant.org`, `billing.odant.org` на `license.odant.org`.
6. Проверить: `GET https://work.odant.org/`, `GET https://license.odant.org/api/marketplace/catalog`, синхронизацию лицензии, вебхук ЮKassa и вход в личный кабинет.

## Откат

Старый процесс `license-server` сохраняется до подтверждения стабильности:

1. Вернуть DNS/прокси-записи доменов на прежний процесс.
2. При необходимости вернуть исходный `#system/http-routes.json` из резервной копии, созданной действием миграции.
3. Данные `license-server` не изменяются при переносе; для повторного запуска откат не требует обратной миграции.

## Обновления и обслуживание

Все операции (выпуск и продление лицензий, модерация каталога, холды роялти, тикеты и заявки партнёров `NODES`) выполняют четыре автономные ИИ-роли проекта WORK HUB (`Директор Хаба`, `Модератор Маркетплейса`, `Биллинг и Лицензии`, `Поддержка и Партнёры`) в режиме `autopilot`.
