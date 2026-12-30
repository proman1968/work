/**
 * Группа и стек нижних вкладок проводника (workspace).
 *
 * Декларативные метаданные в `class.js` типа:
 *  - `workspaceGroup: { key, label, icon, order }` — группа полосы вкладок (цвет — из HSV-палитры `oda-tabs`, не в метаданных);
 *  - `workspaceStackLabel` — подпись стека (множественное число) для системных типов.
 * Для файлов (`$file`) стек строится строго по расширению, для классов группы «Данные» —
 * по общему корневому классу данных в дереве (подъём по `parent` до границы группы).
 */

/** Элемент относится к группе данных (`workspaceGroup.key === 'data'` из class.js). */
export async function isDataWorkspaceItem(item) {
    if (!item)
        return false;
    try {
        await Promise.resolve(item.init);
    }
    catch { /* ignore */ }
    return item.DATA?.workspaceGroup?.key === 'data';
}

/** Верхний корневой класс данных в дереве: подъём по `parent`, пока родитель в группе данных. */
export async function resolveDataRootItem(item) {
    let root = item;
    let cur = item?.parent;
    let guard = 0;
    while (cur && guard++ < 64) {
        if (!(await isDataWorkspaceItem(cur)))
            break;
        root = cur;
        cur = cur.parent;
    }
    return root;
}

/** Метаданные стека (вертикального поповера) для узла класса. */
export async function workspaceStackOfClassItem(item, out = null) {
    if (!item)
        return null;
    if (await isDataWorkspaceItem(item)) {
        const root = await resolveDataRootItem(item);
        const label = String(root?.DATA?.label || root?.label || root?.id || '').trim();
        const icon = String(root?.DATA?.icon || out?.icon || '').trim();
        const path = String(root?.path || item.path || item.id || '').trim();
        if (!label || !path)
            return null;
        return { key: `data:${path}`, label, icon };
    }
    const type = String(item.type || '$class');
    const label = String(item.DATA?.workspaceStackLabel || item.DATA?.label || type.replace(/^\$/, '') || 'Вкладки').trim();
    const icon = String(item.DATA?.workspaceStackIcon || item.DATA?.icon || out?.icon || '').trim();
    return { key: `type:${type}`, label, icon };
}

/** Метаданные стека для файла: строго по расширению (без склейки медиа-видов). */
export function workspaceStackOfFile(file, ext = '', out = null) {
    const cleanExt = String(ext || '').toLowerCase();
    const groupLabel = String(file?.DATA?.workspaceGroup?.label || out?.workspaceGroup?.label || 'Файлы').trim() || 'Файлы';
    const label = cleanExt ? `${groupLabel} .${cleanExt}` : `${groupLabel} без расширения`;
    const icon = String(out?.icon || file?.DATA?.icon || '').trim();
    return { key: `file:${cleanExt || 'none'}`, label, icon };
}
