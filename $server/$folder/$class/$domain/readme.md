# $server/$folder/$class/$domain — тип домен

> Справочник; норма архитектуры — `docs/architecture.md`.

Домен (`$domain`) — контейнер верхнего уровня в `$server` (или раздел внутри `$project` / `$plugin`), в котором группируются узлы одного назначения (проекты `$project`, плагины `$plugin`, разделы данных `$catalog`, `$struct`, `$operation`, `$register`).

Допустимые дочерние типы внутри конкретного домена объявляются в его ветке `$domain/$folder/$class/*` (или свойством `allowTypes` в `class.js`).
