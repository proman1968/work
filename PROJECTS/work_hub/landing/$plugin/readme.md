# Лендинг WORK HUB (`landing`)

Публичный сайт экосистемы ODANT-WORK (`work.odant.org/`).
Не входит в клиентский дистрибутив (`excludeFromDistro: true`, `publicPage: true`).

- Страница-плагин: `handlers/pages/landing/index.html` + относительные `assets/*` (стили, скрипт, презентации, карта субъектов РФ).
- Открывается как `https://work.odant.org/` по маршруту `work.odant.org / → landing` и по WORK-адресу `PROJECTS/work_hub/landing/~/handlers/pages/landing/`.
- Разделы: платформа и приватный ИИ, калькулятор ПАК/лицензий, тарифы SLA, интерактивная карта франшизы, поддержка, презентации, публичная оферта, вход.
- Первый экран показывает живые виджеты Маркетплейса (`/api/marketplace/catalog`) и сети NODES (`/api/network/stats`); ссылки ведут в `cabinet`, `market`, `nodes` (на публичном домене) или к соответствующим страницам-плагинам проекта (по WORK-адресу).
- Серверная склейка HTML не используется: страница статическая, данные подгружаются из API.
