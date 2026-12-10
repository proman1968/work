# WORK sources

Эта папка содержит код движка WORK: серверный запуск, объектную модель, клиентские proxy-классы и прикладные модули.

Главный принцип структуры: поведение должно жить в классе, которому оно принадлежит. Если метод общий для нескольких классов, он поднимается в ближайший общий базовый класс. Отдельные helper/shared-файлы допустимы только для действительно универсальных функций без владельца.

## Entry Points

- `work.js` — серверный entrypoint. Создает `WORK = new $server()`, запускает HTTP/HTTPS, WebSocket и STUN.
- `client.js` — клиентский entrypoint. Загружает ODA, клиентскую модель `client/`, регистрирует `WORK`, UI-обвязку и браузерные сервисы.
- `page.html` — шаблон страницы handler'а. Сервер подставляет `{item_path}`, `{handler}`, `{view_name}` и другие значения.
- `tester.html` — шаблон тестовой страницы для файлов, которые открываются через серверный test-механизм.

## Core Model

WORK построен вокруг `$item`.

`core.js` — общий абстрактный базовый класс `$item extends Reactor`. Содержит среда-независимый код: `DATA`, путь, признаки типа, `genGUID`, статические реестры `LISTS`/`ITEMS`. От него наследуются обе ветви — серверная и клиентская.

Серверная сторона работает с реальными файлами, папками и данными на диске. Клиентская сторона содержит proxy-классы с теми же базовыми сущностями и обращается к серверным двойникам через `WORK.fetch()`.

`$public` на сервере описывает свойства, которые сериализуются и передаются клиенту как публичный прототип proxy-элемента. Свойства, которых нет в `$public`, клиент добирает лениво через серверные методы.

## `server/`

Серверная объектная модель. Эти классы отвечают за файловую систему, наследование, загрузку и сохранение данных. Каждый файл = один класс (кроме `index.js`).

- `index.js` — сборка серверного `CORE` и registry `FS` (порядок инициализации классов).
- `$server.js` — `$server` (бывший `WorkServer`): корневой серверный `$class`, HTTP-сессии, merge `class.js`, шаблоны страниц.
- `folder.js` — `$folder`: дерево элементов, `children`, `get_item`, `tilde`, manifest, сортировка.
- `class.js` — `$class`: `class.js`, merge/diff, logs, secrets, metadata. Модель наследования: [`../docs/architecture.md`](/docs/architecture.md/~/handlers/pages/form/).
- `file.js` — `$file`: load/save, history, restore, file-specific behavior. Переопределён `_collect_tilde` — для файлов tilde ищет через глобальную цепочку типов (`WORK.$folder → $file → $prompt`), а не через локальные мета-папки.
- `llm.js` — `$llm extends $class`: подключение к внешним языковым моделям. Методы: `chat()` (полный ответ), `streamChat()` (AsyncGenerator). Протоколы: `openai`, `anthropic`, `gigachat` (OAuth + self-signed SSL).
- `user.js` — `$user`: пользовательская storage-сущность.

## `client/`

Клиентская proxy-модель. Классы повторяют серверные сущности, но вместо прямой работы с диском обращаются к серверу.

- `index.js` — сборка клиентского `CORE` и реэкспорт `$item` из `../core.js`.
- `folder.js` — клиентский `$folder extends $item` (из `core.js`): `url`, `open_url`, `fetch`, `get_item`, browser actions, `save_file`, `load`, `save`, `delete`, `create`, `ensure_folder`.
- `class.js` — клиентский `$class`: import/save `class.js`, metadata, fields, data access.
- `file.js` — клиентский `$file`. Переопределён `load()` — возвращает сырые данные через `WORK.fetch()` без `__bind` (для чтения JSON-файлов вроде `ai.task`). `reset()` очищает `body` и кэш.
- `user.js` — клиентский `$user`.
- `handler.js` — клиентская модель handler'а.
- `field.js` — клиентская модель поля/описателя данных.

## `host/`

Серверный runtime и инфраструктура. Эти файлы не являются частью объектной модели, они обеспечивают запуск и протоколы.

- `config.js` — env-конфигурация: host, ports, TLS, dev mode, challenge TTL.
- `http-server.js` — запуск HTTP/HTTPS, разбор запроса, cookies, routing методов.
- `websocket.js` — WebSocket-события.
- `stun.js` — локальный STUN для WebRTC.
- `auth-methods.js` — login/register/session methods (примешиваются в прототип `$server`).
- `mail.js`, `email-utils.js` — почта и EML.
- `push.js`, `vapid.js` — push subscriptions.
- `babel-merge.js` — merge `class.js` по слоям наследования (через Babel AST).
- `package-install.js` — установка npm-пакетов.
- `gen-api.js` — клиент внешнего GenAPI (генерация изображений).

## `modules/`

Прикладные и тяжелые модули, которые не являются ядром объектной модели.

- `embeddings/` — embeddings/RAG support (локальный движок `sources/modules/office/` и эмбеддинги).
- `call/` — WebRTC call support.
- `user-profile/` — клиентский UI профиля пользователя.
- `ai-schema.js` — построение схемы методов элемента для ИИ-агента (см. ниже).

В `modules/` не должны попадать базовые helpers ядра.

## JSDoc методов для ИИ (`get_schema`)

### Назначение

`modules/ai-schema.js` — утилита для построения схемы методов элемента, которая передаётся ИИ-агенту через `get_schema()`. ИИ использует эту схему для выбора подходящих методов при выполнении задач.

### `buildAiSchema(proto)`

Экспортируемая функция, которая:

1. Обходит всю цепочку прототипов (от `$class` до `$folder` и выше)
2. Для каждого слоя парсит исходный файл класса через `constructor.sourceUrl`
3. Извлекает стандартный JSDoc: summary, `@param`, `@returns` / `@return`
4. В схему попадают методы/геттеры с summary и хотя бы одним `@param` или `@returns` (IDE-комментарии без тегов не утекают в LLM)
5. Кэширует результат в `WeakMap` по конструктору

**Критическая особенность:** `Function.prototype.toString()` в V8 НЕ сохраняет JSDoc-комментарии, поэтому парсинг идёт по исходному файлу, а не по функции в рантайме.

### Канон разметки

```js
/**
 * Сохранить файл в текущую папку с записью в историю.
 * @param {object} [params]
 * @param {string} params.filename Имя файла
 * @param {string|Buffer|object} params.post Содержимое
 * @returns {Promise<object>} Объект с путём сохранённого файла и лога истории
 */
async save_file(params = {}) {
    // ...
}
```

Ключи вида `params.filename` в схеме для LLM становятся плоским `filename`. Сам bag `params` не дублируется.

### `static sourceUrl = import.meta.url`

Каждый серверный класс должен содержать это статическое свойство для работы `buildAiSchema`:
- `sources/server/folder.js` — `$folder`
- `sources/server/class.js` — `$class`
- `sources/server/file.js` — `$file`

### `get_schema()` в `$folder`

Метод `get_schema()` на `$folder` вызывает `buildAiSchema(this.constructor.prototype)` и добавляет поднятые `$method` (после `init`). Возвращает:
```json
{
    "className": "$class",
    "properties": [...],
    "methods": [
        {
            "name": "find_text",
            "description": "Поиск текста или регулярного выражения по файлам внутри папки",
            "params": {"text": "строка поиска", "regex": "регулярное выражение"},
            "returns": "Массив найденных совпадений [{path, line, text}]",
            "isAsync": true,
            "isGetter": false
        }
    ],
    "json_model": {...}
}
```

## Public Static

- `manifest.json` — PWA manifest.
- `page.html` — runtime-шаблон handler-страниц.
- `tester.html` — runtime-шаблон тестовых страниц.

Публичные пути должны быть стабильными, потому что на них ссылается сервер и браузерный runtime.

## Placement Rules

1. Метод объекта должен жить в классе этого объекта.
2. Общий метод нескольких объектов поднимается в ближайший общий базовый класс.
3. Серверная инфраструктура живет в `host/`.
4. Серверная доменная модель живет в `server/`.
5. Клиентская proxy-модель живет в `client/`.
6. Прикладные интеграции и тяжелые внешние модули живут в `modules/`.
7. Не создавать новые `helpers`, `shared`, `utils` без явного владельца и причины.
8. Не держать demo/sandbox-файлы внутри `sources`; такие файлы должны быть удалены или вынесены в отдельные examples вне ядра.
9. Имя файла в `server/` и `client/` должно совпадать с именем класса в нём (например, `folder.js` → `$folder`).

## Принципы архитектуры

1. **МИНИМАЛИЗМ через контракты** — код тонкий, потому что опирается на жёсткие контракты платформы (`$context`, `load`/`save`, `~`/merge, методы класса), а не защищается от них. `ai.task` preview — тонкий shell + panel/ribbon/views. Дыра в контракте чинится в ядре, не обходится в точке выхода. Канон для агентов: [`rules/rules.md`](/rules/rules.md/~/handlers/pages/form/) часть C.
2. **Поведение в классе-владельце** — метод живёт в классе объекта, которому принадлежит. Общий метод поднимается в базовый класс.
3. **Методы ядра, не костыли** — использовать существующие методы (`load()`, `get_item()`, `fetch()`), а не прямые HTTP-вызовы или хардкод путей. В DATA / `$trigger` / `$method` (загрузка через `data:` URL): FS — `WORK.fs` / `WORK.fsp`, TLS/HTTPS — `WORK.https`; не `import 'node:fs'` / `import 'node:https'`.
4. **Реактивная модель** — геттеры + события `changed`/`reset()` для автообновления. Не поллинг.
5. **`__bind` только для дерева** — `fetch()` — транспорт, `__bind` — привязка к дереву элементов. `load()` не должен оборачивать результат.

## $llm — внешние языковые модели

`$llm extends $class` (`sources/server/llm.js`) — единый интерфейс для LLM провайдеров.

- `chat(messages, options)` — полный ответ
- `streamChat(messages, options)` — AsyncGenerator для стриминга
- Протоколы: `openai` (Bearer), `anthropic` (x-api-key), `gigachat` (OAuth + self-signed SSL), `custom`

Структура провайдера:
```
services/LLM/$llm/class.js                    — мета-тип (поля настройки)
services/LLM/<Провайдер>/<Модель>/$llm/class.js — конкретная модель
```

## Triggers (~/triggers/on_save)

Триггер `on_save` — реакция на сохранение файла. Ищется через двойную тильду:

```
~/triggers/on_save/~/class.js
```

- **Первая `~`** — `_collect_tilde` для типа файла. Для `$file` переопределён: ищет через глобальную цепочку типов (`WORK.$folder → $file → $prompt`), а не через локальные мета-папки внутри файла.
- **Вторая `~`** — поиск `class.js` внутри мета-папок `on_save` (через `$trigger`).
- **Результат** — массив `class.js`, мерджится через `$server.mergeFiles`, импортируется через `$folder.importScript`.

Структура триггера на диске (через `type_chain`):

```
$server/$folder/$file/$prompt/triggers/on_save/$trigger/class.js
```

- `$folder` — корневой типизатор (начало цепочки `type_chain`)
- `$file/$prompt` — цепочка типов от расширения файла (`.prompt`)
- `triggers/on_save` — папка триггера
- `$trigger` — мета-тип (как `$handler`), содержит `class.js` с методом `execute(params)`

Вызов триггера — в `sources/server/file.js`, метод `save_to_log`, через `queueMicrotask`.

### preview — микрочат для ai.task

Preview (`$file/$task/handlers/preview`) — компонент-превью для `ai.task`.

- shell: `$item.load()` → JSON → `data`/`items`; `$item.listen('changed')` → reload
- panel: tip / composer / `pending` / `send()` / `stop`
- ribbon: лента блоков, scroll, live-stream

### ai.task — носитель микрочата

`ai.task` — файл-контейнер для микрочата с ИИ (тип `$task`). Создаётся из чата / `files.pack`. Содержит JSON с деревом `items` (PDCA/PIPE).

- Типизатор: `$server/$folder/$file/$task/`
- Отсутствие LLM-исполнителя не отменяет создание `ai.task` — он хранит историю для последующего выполнения