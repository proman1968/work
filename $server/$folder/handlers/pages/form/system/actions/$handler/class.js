/**
 * Вкладка «Система → Действия» (`form/system/actions`):
 * составной `$handler` с `layout: 'actions'` — отображает свои дочерние `$handler`
 * (унаследованные по цепочке типов `~`) в едином серверном порядке `folder.handlers()`.
 */
export default {
    label: 'Действия',
    description: 'Системные действия и операции обслуживания над текущим узлом',
    icon: 'icons:build',
    order: 30,
    layout: 'actions',
};
