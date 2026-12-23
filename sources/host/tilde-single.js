/**
 * Свернуть одноимённые совпадения `~` в один элемент: контейнеры представлений
 * (`handlers/pages/form/` из distributive с видами внутри) тоже зовутся `form`,
 * но хендлерами не являются. Брать последний настоящий физический `$handler`
 * (не виртуальную унаследованную копию шаблонного слоя плагина), иначе последний
 * `$handler`, без хендлеров — как раньше (`.last`).
 */
export function pickTildeSingle(items) {
    const list = items || [];
    const handlers = list.filter(f => f?.type === '$handler');
    return handlers.filter(f => !f?.inherit_source && f?.isInherit !== true).last ?? handlers.last ?? list.last;
}
