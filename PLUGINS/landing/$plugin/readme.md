# Лендинг WORK (`landing`)

Публичный лендинг экосистемы ODANT-WORK на корне сервера WORK.
Не входит в клиентский дистрибутив (`excludeFromDistro: true`, `publicPage: true`), по умолчанию отключён (`disabled: true`).

- Страница-плагин: `$handler/class.js` (`public: true`) в `$plugin/$folder/$class/$structure/$server/handlers/pages/landing/`; шаблон и стили в `component`, поведение в `page.js`, ресурсы в `$handler/assets/`.
- Гость на `/` получает эту страницу от ядра (если плагин активен); авторизованный пользователь идёт в WORK, пользователь без ролей — в свой личный кабинет `$user` (`/USERS/<uid>`).
- Ссылки «Личный кабинет» ведут на `/index.html` (интерфейс WORK), «Маркетплейс» — на публичную витрину `pages/marketplace` корня `$server`.
- Первый экран показывает виджеты Маркетплейса (`/api/marketplace/catalog`) и сети NODES (`/api/network/stats`); данные подгружаются из API.
