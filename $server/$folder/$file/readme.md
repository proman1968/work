# $server/$folder/$file/ — тип файлов

Прототип всех файлов в системе. Класс `$file extends $folder` — файл как элемент дерева.

## Структура

- `class.js` — конфигурация базового типа файла
- `$task/` — ИИ-задача (`ai.task`, PDCA/PIPE, preview)
- `$txt/`, `$md/`, `$html/`, `$eml/`, `$ics/` — текстовые типы по расширениям; `$ipynb/` — ноутбуки; `$devs/` (`$js`, `$json`, `$ts`) — исходники и данные
- `$ics` — событие календаря: `when` + `METADATA.FIELDS`; файл данных
- `$image/`, `$video/`, `$audio/` — медиа-типы (`mediaKind` в `class.js` группы; конкретные расширения — вложенные файловые типы)
- `$office/` (`$word`, `$excel`, `$power-point`, `$outlook`) — документы Office
- `$data/`, `$logs/`, `$call/` — файлы данных, журналы и записи вызовов

## Методы `$file`

- `load()` — чтение содержимого
- `read_text()` — текст: sniff байтов (не только расширение), utf-8 / html, локальный движок Office/PDF (`sources/modules/office/`), запасной разбор таблиц
- `save()` — сохранение (перезапись)
- `edit()` — точечное редактирование через SEARCH/REPLACE (deprecated-алиас: `edit_file`)
- `download()` — скачивание как потока
- `get_imports()` — список import-операторов
- `can_write()` — есть ли право записи в файл (включение штатной кнопки «Сохранить»)
- `info().isTextFile`, `info().editorMode`, `info().opensInBottomTabs`, `info().workspaceGroup`, `info().workspaceStack` — метаданные из `$file/class.js` (`textExtensions`, `editorModes`) для универсального редактора и нижних вкладок проводника; `workspaceStack` для файлов строится строго по расширению (`file:<ext>`, подпись `Файлы .<ext>`, без расширения — `Файлы без расширения`)
- `info().mediaKind` (`image` / `video` / `audio`) — декларативные метаданные типов `$image`, `$video`, `$audio` для вложений и медиа; расширения объявлены файловыми типами внутри группы (`$image/$png`, `$video/$mp4`, `$audio/$mp3` и т. п.) и наследуют её по `type_chain`
- `handlers/preview/$handler/class.js`: `chatPreview` — показывать превью в ленте чата, `chatWide` — широкая карточка в ленте, `chatCollapsible` — сворачивать документное превью в карточке чата (`work-collapsible`, 120px) (`info()` обработчика пробрасывает все три признака)

## Файлы данных

Файл данных (`$data` и точечные типы `$file/$ext` с `point: true`: `.eml`, `.ics`, `.task`) — **не живая копия + `history/`**: `save_file` кладёт точку дня в зону роли (`<ext>/…/YYYY-MM-DD/`); день и id — `time` в корне JSON (иначе `params.time` / сейчас); имя на диске `{time}.{uid}.{ext}`. Лог.path = этот файл. `$logs` — тот же закон: журнал класса в `logs/YYYY-MM-DD/`, не `.data.logs/history`. Объекты справочников и операций — не файлы, а учётное ядро (`sources/data`, методы `db_*`).

## История и триггеры

Обычный файл при сохранении копируется в `history/`. Файл данных — нет. Срабатывает триггер `on_save` (если определён для типа).