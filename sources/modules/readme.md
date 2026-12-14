# sources/modules/ — технические модули платформы

Тяжёлые и внешние модули, не являющиеся ядром объектной модели и не являющиеся прикладной семантикой типов (`$ai`, PDCA и т.п.).

Прикладная модель файла `.task` целиком живёт в типизаторе `$task` (`$server/$folder/$file/$task/class.js`), не здесь. См. [`rules/rules.md`](/rules/rules.md/~/handlers/pages/form/) §1.11.

## Модули

- `ai-schema.js` — построение схемы методов элемента для ИИ-агента (`buildAiSchema`)
- `embeddings/` — embeddings/RAG (локальный движок `sources/modules/office/` и эмбеддинги)
- локальные модели лежат в [`/MODELS/Local/`](/MODELS/Local/~/handlers/pages/form/) (провайдер `Local`, протокол `local` или OpenAI-совместимый endpoint);
- `call/` — WebRTC-звонки
- клиентский UI профиля и токенов вынесен в дерево (`$server/$folder/lib/user-profile/`), расширение Chrome Bridge — в `extras/chrome-extension/`

## ai-schema.js

Утилита `buildAiSchema(proto)` — парсит стандартный JSDoc (`@param` / `@returns`) из исходных файлов классов. Обходит всю цепочку прототипов. Результат кэшируется в `WeakMap`.

**Канон описаний methods для ИИ — обычный JSDoc** (IDE + `get_schema`). В схему — summary плюс `@param` и/или `@returns`. Ключи `params.x` сплющиваются в `x`. Голый `@param {object} [params]` без ключей в FC не отдаётся; у `type: object` всегда есть `properties` (GigaChat).

Критическая особенность: `Function.prototype.toString()` в V8 не сохраняет JSDoc-комментарии, поэтому парсинг идёт по исходному файлу через `constructor.sourceUrl`.
