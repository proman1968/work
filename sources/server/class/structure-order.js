/**
 * Единый канонический порядок строк в дереве «Система → Структура».
 *
 * Группы: плагины → данные → остальное (роли → проекты/структуры →
 * контейнеры пользователей/модулей → прочие контейнеры → прочие классы).
 * Классификация — только по свойствам метаданных, без списков имён типов.
 * Используется серверным `structure_tree` и отдаётся клиенту в `info` как
 * `structureRank`, чтобы клиент не дублировал классификацию.
 */

export function structureItemRank(item) {
    const d = item?.DATA || item || {};
    const isPlugin = d.isPlugin === true
        || d.mcp === true
        || d.isModule === true
        || d.createKind === 'plugin'
        || d.category !== undefined
        || d.workspaceGroup?.key === 'plugins';
    if (isPlugin)
        return 0;
    const isData = d.objects === true
        || d.isData === true
        || d.createKind === 'data'
        || d.createKind === 'struct'
        || d.workspaceGroup?.key === 'data';
    if (isData)
        return 1;
    if (d.usersContainer === true || d.modulesContainer === true)
        return 4;
    if (d.isRole === true)
        return 2;
    if (d.isProject === true || d.isStructure === true)
        return 3;
    if (d.container === true)
        return 5;
    return 6;
}
