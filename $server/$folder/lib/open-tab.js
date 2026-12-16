/**
 * Открытие корневой сущности (файла/задачи/класса) в глобальной нижней ленте вкладок проводника.
 * Используется из вложенных форм, чата, задач и ссылок: сам проводник выбирает вкладку/группу.
 */
export async function openInExplorerTab(itemOrPromise, nav = null) {
    const item = await Promise.resolve(itemOrPromise).catch(() => null);
    if (!item)
        return null;
    const selfWin = typeof window !== 'undefined' ? window : null;
    const topWin = selfWin?.top || selfWin;
    try {
        const explorer = topWin?.explorer;
        if (explorer && typeof explorer.openItem === 'function')
            return await explorer.openItem(item, nav || null);
        if (topWin && topWin !== selfWin && typeof topWin.execute === 'function')
            return await topWin.execute(item, nav || null);
        const localExplorer = selfWin?.explorer;
        if (localExplorer && typeof localExplorer.openItem === 'function')
            return await localExplorer.openItem(item, nav || null);
    }
    catch (err) {
        console.warn('[open-tab]', err);
    }
    // Автономная страница вне проводника — открываем стандартную страницу формы в отдельном окне.
    const path = String(item.short || item.path || '').replace(/\/+$/, '');
    if (path && typeof window !== 'undefined') {
        const origin = window.location?.origin || '';
        const url = encodeURI(origin + path + '/~/handlers/pages/form/index.html');
        window.open(url, '_blank');
    }
    return null;
}
