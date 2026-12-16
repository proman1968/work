/**
 * Единый словарь типов полей: канонические типы схемы данных и типы контролов редактора формы.
 * Чистый модуль без Node/DOM-зависимостей — используется sources/data/schema.js, oda-editor-form и редактором полей.
 */

/** Канонические типы полей учётной схемы (sources/data/schema.js FIELD_TYPES). */
export const FIELD_TYPES = Object.freeze([
    'string', 'text', 'number', 'money', 'integer', 'boolean', 'date', 'datetime',
    'link', 'struct', 'table', 'enum', 'file',
]);

/** Типы полей редактора ODA (полный набор для статических свойств/форм). */
export const EDITOR_FIELD_TYPES = Object.freeze([
    'String', 'Password', 'Url', 'Email', 'Tel', 'Text', 'Number', 'Date', 'DateTime',
    'Boolean', 'Color', 'Select', 'Radio', 'Table', 'Link', 'Struct', 'File', 'Button',
]);

/** Типы, допустимые для полей данных METADATA.FIELDS (схема учётного ядра; Enum редактор показывает как Select). */
export const DATA_FIELD_TYPES = Object.freeze([
    'String', 'Text', 'Number', 'Money', 'Integer', 'Boolean', 'Date', 'DateTime',
    'Enum', 'Link', 'Struct', 'Table', 'File',
]);
