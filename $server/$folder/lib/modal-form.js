/**
 * Вспомогательная проверка «файлового» элемента для ссылок и вложений.
 * Открытие файлов и задач выполняется только в нижней ленте вкладок проводника (`open-tab.js`).
 */
export function isWorkFileItem(item) {
    if (!item)
        return false;
    if (item.DATA?.opensInBottomTabs === true || item.opensInBottomTabs === true)
        return true;
    if (typeof globalThis.CORE?.$file === 'function' && item instanceof globalThis.CORE.$file)
        return true;
    if (item.type === '$file')
        return true;
    const p = String(item.path || item.short || item.id || '');
    return /\.[a-z0-9]{1,8}$/i.test(p.split('/').pop() || '');
}
