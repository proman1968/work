# Офис (`Office`)

Офисный плагин рабочего пространства WORK: поставляет формы «Календарь» (`form/calendar`) и «Почта» (`form/email`) в ветке `$structure` для всех структурных узлов.

- Плагин активен по умолчанию (`disabled` не задан) и исключён из клиентского дистрибутива (`excludeFromDistro: true`).
- Серверное ядро почты и календаря (`sources/server/class/mail-calendar.js`, `sources/host/email-utils.js`), типизаторы файлов `.ics`/`.eml`, UI-библиотеки (`lib/calendar-form`, `lib/email`) и ИИ-инструменты остаются в ядре WORK.
- Формы `$plugin/$folder/$class/$structure/handlers/pages/form/calendar/` и `.../email/` используют `allowUse`-слой `$structure/$user` (владелец кабинета или `BOSS` корня).
