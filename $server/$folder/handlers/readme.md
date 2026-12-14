# $server/$folder/handlers/ — страницы и формы

Обработчики страниц и форм, доступные каждому элементу через `~/handlers/`.

## Структура

- `methods/` — быстрые контекстные методы (`help`, `download`, `pin`)
- `pages/` — страницы и формы элементов

## pages/

Структура: `pages/form/имя/$handler/class.js`

Каждый `$handler` — ODA-компонент (`component`) или команда-действие (`execute`). Наследуется по цепочке типов `~`.

Примеры:
- `pages/form/$handler/` — форма по умолчанию (`work-form`)
- `pages/form/system/$handler/` — системный раздел (`layout: 'sidebar'`): на `$folder` объявлены `system/actions` (`layout: 'actions'`, дочерние `$handler` действий) и `system/folder` («Файлы», `work-folder-browser`); ниже по дереву типов добавляются свои вкладки и действия
- `pages/form/chat/$handler/` — чат-интерфейс (`$structure`)
- `pages/site/` — сайт точки оргструктуры (WORK — лендинг, `$project` — организация, `$structure` — рабочая зона подразделения); канон — [`$structure/.../site/$handler/readme.md`](/$server/$folder/$class/$structure/handlers/pages/site/$handler/readme.md/~/handlers/pages/form/)

## Вызов

Страница открывается по URL: `/путь/к/элементу/~/handlers/pages/form/имя/`
Сервер подставляет значения в `page.html`, браузер загружает ODA-компонент.