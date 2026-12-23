/**
 * Офисный плагин «Офис» (`Office`).
 * Поставляет штатные формы «Календарь» (`form/calendar`) и «Почта» (`form/email`)
 * в ветке `$structure`; серверное ядро почты/календаря и UI-библиотеки остаются в WORK.
 * Активен по умолчанию и не входит в клиентский дистрибутив (`excludeFromDistro: true`).
 */
export default {
    label: 'Офис',
    version: '1.0.0',
    category: 'Офис',
    description: 'Календарь и почта: офисные формы рабочего пространства WORK',
    icon: 'carbon:calendar',
    excludeFromDistro: true,
};
