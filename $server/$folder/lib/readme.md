# $server/$folder/lib/ — библиотеки компонентов

Многоразовые библиотечные компоненты, доступные каждому элементу через `~/lib/`.

## Структура

- `dot/` — `work-dot`: персонаж агента (голосовой режим, шапка задачи, превью)
- `chat-item/` — карточка файла/сообщения в чате
- `collapsible/` — `work-collapsible`: сворачиваемый контейнер превью («Показать больше…» / «Свернуть», отключается в `full-height`)
- `prompt-bar/` — `work-prompt-bar`: composer; модель/effort/TTS/mic — в баре; хост `send` / `stop` и `::model` / `::effort`
- `tree/` — дерево элементов (item-tree); опциональный `hideFiles`
- `node/` — узел дерева (item-node); «?» в дереве открывает контекстный `readme.md` уровня
- `node-explorer/` — навигатор по системе
- `explorer/` — главная страница-исследователь
- `icon/` — компонент иконки
- `menu/` — контекстное меню; `hide-files` + «?» на родителе (тот же `item-node`, что дерево)
- `dialogs/` — диалоговые окна; `popover/` — `item-popover` (наследник `oda-popover`, `ODA.popoverTag`): заголовок-навигатор по `$item`
- `item-form/` — `item-form` (oda-form по METADATA.FIELDS класса) и `item-link-input` (ссылочные поля: тип — путь класса)
- `item-data-grid/` — `item-data-grid` (oda-table, колонки — METADATA.FIELDS класса)
- `pack/` — работа с пакетами файлов
- `security/` — компоненты безопасности
- `tools/` — вспомогательные инструменты
- `email/` — библиотека работы с почтой
- `site-loc/` — helpers локации `#ctx=…` для site
- `open-tab.js` — открытие корневой сущности в нижней ленте вкладок проводника из вложенных форм и чата
- `text-file-viewer.js` — универсальный редактор текстовых файлов на `oda-code-editor` (штатная кнопка «Сохранить» формы, проверка конфликта на диске)
- `text-file-state.js` — общее состояние текстового файла (чтение, `can_write`, конфликт на диске, сохранение) для `oda-text-file-viewer` и `oda-md-viewer`

## Использование

Компоненты подключаются через `imports` в handler'ах:
- `~/lib//chat-item` — карточка чата
- `~/lib//tree` — дерево элементов
- `~/lib//node` — узел дерева

Каждая папка содержит `class.js` с ODA-компонентом. `readme.md` на уровне — контекстная документация: в меню handlers файлы (в т.ч. `readme.md`) убираются из списка (`hide-files`, кнопка «?»), в explorer файлы видны.