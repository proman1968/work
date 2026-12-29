# `oda-tabs`

## 1. Что это

Полоса вкладок (без содержимого): прокрутка, клавиатура, закрытие, перетаскивание.

## 2. Зачем это нужно

Переключение между открытыми документами.

## 3. Как это работает

Вкладка — `{label, icon, close(), allowClose, count, error, closable, pinned}`; текущая — `focusedIndex`. Группы задаются полями `group`, `groupLabel`, `groupColor`, `groupIcon`, `groupOrder`: соседние группы разделены зазором и лёгким вертикальным разделителем (`divider`); плашка показывает иконку группы (fallback — иконка первой вкладки), вкладки группы — прямоугольные сегменты во всю высоту цветной полосы (неактивные — сплошного цвета группы с белым текстом, активная — белая с тёмным текстом), скруглён только внешний контур группы; у открытой группы в конце крестик закрытия (`group-close`), у свёрнутой — количество. Крестик закрытия у закрываемой вкладки виден всегда (не зависит от наведения или выбора вкладки) и резервирует место в хвосте `.tab-tail`; в хвосте также булавка закреплённой вкладки, точка несохранённых изменений (`dirty`) и предупреждение с подсказкой при `error: true`. Счётчик `count` (стек, вкладка-точка) — постоянный бейдж `.tab-badge`. `pinned`-вкладки образуют отдельную fixed-группу всегда первой; аккордеон её не сворачивает, массовое закрытие недоступно. Раскрытие одной группы или выбор вкладки сворачивает остальные группы. При `allow-list="false"` кнопки списка и «Ещё N» не показываются — переполнение решается горизонтальной прокруткой.

### Контракт для ИИ-агентов

- Тег `oda-tabs`; свойства `items`, `focusedIndex`, `align`, `direction`, `variant` (`bar`/`rail`/`pills`), `buttons`, `defaultIcon`, `allowDrag`, `allowClose`, `allowList`, `allowContextMenu`; элементы: `label`, `title`, `icon`, `minWidth`, `closable`, `pinned`, `dirty`, `error`/`errorTitle`, `count`/`showZeroCount`, `tabColor`, `kind: 'stack'` с `items`/`count`, поля группы `group`, `groupLabel`, `groupColor`, `groupIcon`, `groupOrder`; события `tab-select`, `tab-close`, `close`, `group-close`, `close-others`, `close-right`, `close-all`, `stack-tap`, `stack-contextmenu`, `more-tap`, `tab-contextmenu`, `group-contextmenu`, `reorder`.

## 4. Из чего это состоит

- `tabs.js` — `oda-tabs`, `oda-tabs-tab`
- `index.html`

## 5. В каком это состоянии

✅ используется: нижняя рейка вкладок `explorer` (`$server/$folder/lib/explorer/explorer.js`), полоса вкладок формы (`work-form`) и другие экраны.

## 6. Дальнейшие планы

- По реестру `oda/components/readme.md`.
