# `oda-tabs`

## 1. Что это

Полоса вкладок (без содержимого): прокрутка, клавиатура, закрытие, перетаскивание.

## 2. Зачем это нужно

Переключение между открытыми документами.

## 3. Как это работает

Вкладка — `{label, icon, close(), allowClose, count, error, closable, pinned}`; текущая — `focusedIndex`. Группы задаются полями `group`, `groupLabel`, `groupIcon`, `groupOrder`: соседние группы разделены зазором и лёгким вертикальным разделителем (`divider`); плашка показывает иконку группы (fallback — иконка первой вкладки) и постоянную метку количества; вкладки группы — цветные чипы со скруглением 4px (неактивные — сплошного цвета группы, активная — светлая с тёмным текстом); цвета групп — единая HSV-палитра из 12 равных секторов тона (генератор `workspaceGroupTint`, доступен как `ODA.workspaceGroupTint(key)`; известные группы по стабильному порядку, новые — по хешу ключа; входящие `groupColor` палитру не перекрывают, `tabColor` — только статусный акцент). Все пилюли (метка количества `.group-count`, бейдж стека `.tab-badge`, крестик закрытия вкладки `.close-btn` и группы `.group-close`) — одна геометрия: 16px высоты, 4px скругления, одна заливка. У открытой группы в конце крестик закрытия (`group-close`), у закрываемой плашки на ховере количество меняется на `×` (`.group-close-inline`); у fixed-группы его нет. Крестик закрытия у закрываемой вкладки виден всегда в хвосте `.tab-tail`; там же булавка закреплённой вкладки, точка несохранённых изменений (`dirty`) и предупреждение с подсказкой при `error: true`. Счётчик `count` (стек, вкладка-точка) — постоянный бейдж `.tab-badge`. `pinned`-вкладки (и подгруппа «Задачи») образуют отдельную fixed-группу всегда первой; аккордеон её не сворачивает, массовое закрытие недоступно. Раскрытие одной группы или выбор вкладки сворачивает остальные группы. При `allow-list="false"` кнопки списка и «Ещё N» не показываются — переполнение решается горизонтальной прокруткой.

### Контракт для ИИ-агентов

- Тег `oda-tabs`; свойства `items`, `focusedIndex`, `align`, `direction`, `variant` (`bar`/`rail`/`pills`), `buttons`, `defaultIcon`, `allowDrag`, `allowClose`, `allowList`, `allowContextMenu`; элементы: `label`, `title`, `icon`, `minWidth`, `closable`, `pinned`, `dirty`, `error`/`errorTitle`, `count`/`showZeroCount`, `tabColor`, `kind: 'stack'` с `items`/`count`, поля группы `group`, `groupLabel`, `groupIcon`, `groupOrder` (цвет группы вычисляет `ODA.workspaceGroupTint(key)`); события `tab-select`, `tab-close`, `close`, `group-close`, `close-others`, `close-right`, `close-all`, `stack-tap`, `stack-contextmenu`, `more-tap`, `tab-contextmenu`, `group-contextmenu`, `reorder`.

## 4. Из чего это состоит

- `tabs.js` — `oda-tabs`, `oda-tabs-tab`
- `index.html`

## 5. В каком это состоянии

✅ используется: нижняя рейка вкладок `explorer` (`$server/$folder/lib/explorer/explorer.js`), полоса вкладок формы (`work-form`) и другие экраны.

## 6. Дальнейшие планы

- По реестру `oda/components/readme.md`.
