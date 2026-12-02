# $server/$folder/$class/$domain — тип домен

Домен (`$domain`) — контейнер верхнего уровня в `$server` (или раздел внутри `$project` / `$module`), в котором группируются другие структуры (организации `$project`, модули `$module`, разделы данных `$catalog`, `$struct`, `$operation`, `$register`).

Допустимые дочерние типы внутри конкретного домена объявляются в его метапапке `$domain/$folder/$class/*`.
