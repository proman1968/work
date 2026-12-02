# odant

Провайдер odant (`/MODULES/Модели/odant`, `$provider`). Не модель. Слой выше — [`/MODULES/Модели`](/MODULES/Модели/$ai/readme.md/~/handlers/pages/form/).

## Ходы

1. Дети = подключённые модели `$ai` (`ls` / `info deep=2`).
2. **remote** здесь — список на API по `baseUrl` (канал `$provider/$folder/$class/$ai`).
3. Недостающие = remote − дети → `create` `$ai` только под `/MODULES/Модели/odant` (не `write` файла).
4. `model` в class.js = id с remote; id папки — имя узла. Один `model` — один ребёнок.

## Запреты

- remote / ask на `/MODULES/Модели`
- create моделей под корнем `/MODULES/Модели`

## Из чего состоит

- [`class.js`](/MODULES/Модели/odant/$provider/class.js/~/handlers/pages/form/) — провайдер
- [`$folder/$class/$ai/`](/MODULES/Модели/odant/$provider/$folder/$class/$ai/class.js/~/handlers/pages/form/) — канал/шаблон моделей
- дети — модели `$ai` (список — только ls/info)
