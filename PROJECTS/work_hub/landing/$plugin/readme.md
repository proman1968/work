# Лендинг WORK HUB (`landing`)

Публичный сайт экосистемы ODANT-WORK (`work.odant.org/`).
Не входит в клиентский дистрибутив (`excludeFromDistro: true`, `publicPage: true`).

- Страница-плагин: `$handler/class.js` (`public: true`) в `handlers/pages/landing/`; шаблон и стили в `component`, поведение в `page.js`, ресурсы в `$handler/assets/` (презентации, карта субъектов РФ, логотип).
- Открывается через системный `sources/page.html`: публично `https://work.odant.org/` по маршруту `work.odant.org / → landing` с `page: 'landing'`, по WORK-адресу `PROJECTS/work_hub/landing/~/handlers/pages/landing/` и из меню `pages` проекта/плагина/роли (через `ancestor`).
- Разделы: платформа и приватный ИИ, калькулятор ПАК/лицензий, тарифы SLA, интерактивная карта франшизы, поддержка, презентации, публичная оферта, вход.
- Первый экран показывает живые виджеты Маркетплейса (`/api/marketplace/catalog`) и сети NODES (`/api/network/stats`); ссылки ведут в `cabinet`, `market`, `nodes` (на публичном домене) или к соответствующим страницам-плагинам проекта (по WORK-адресу).
- Серверная склейка HTML не используется: страница-$handler собирается в `sources/page.html`, данные подгружаются из API.
