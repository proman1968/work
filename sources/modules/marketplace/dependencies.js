/**
 * Резолвер зависимостей (`requires`) и комплектов (бандлов) Маркетплейса WORK.
 * Строит граф зависимостей, определяет порядок установки, циклы, отсутствующие
 * компоненты и план оплаты (бесплатные — автоматически, платные — единым чеком/бандлом).
 */

export function normalizeRequiresList(raw) {
    const list = Array.isArray(raw) ? raw : (typeof raw === 'string' ? raw.split(',') : []);
    return [...new Set(list.map(v => String(v || '').trim().toLowerCase()).filter(Boolean))];
}

/**
 * Разрешить граф зависимостей.
 * @param {{rootId:string, requiresById:Record<string,string[]>, priceById?:Record<string,number>, bundleById?:Record<string,string[]>}} input
 */
export function resolveRequiresGraph({ rootId, requiresById = {}, priceById = {}, bundleById = {} } = {}) {
    const root = String(rootId || '').trim().toLowerCase();
    if (!root)
        throw new Error('Не указан корневой товар для разрешения зависимостей');
    const order = [];
    const visiting = new Set();
    const visited = new Set();
    const cycles = [];
    const missing = [];
    const bundled = new Set();

    const visit = (id, stack = []) => {
        if (!id)
            return;
        if (visiting.has(id)) {
            cycles.push([...stack.slice(stack.indexOf(id)), id]);
            return;
        }
        if (visited.has(id))
            return;
        visiting.add(id);
        const bundleParts = Array.isArray(bundleById[id]) ? bundleById[id] : [];
        for (const part of bundleParts)
            bundled.add(String(part).toLowerCase());
        const deps = [
            ...normalizeRequiresList(requiresById[id]),
            ...bundleParts.map(p => String(p).toLowerCase()),
        ];
        for (const dep of deps) {
            if (!Object.prototype.hasOwnProperty.call(requiresById, dep) && !bundleParts.includes(dep)) {
                // Компонент может не иметь собственных зависимостей, но существовать в каталоге
                if (!Object.prototype.hasOwnProperty.call(requiresById, dep))
                    missing.push({ from: id, requires: dep });
                continue;
            }
            visit(dep, [...stack, id]);
        }
        visiting.delete(id);
        visited.add(id);
        order.push(id);
    };
    visit(root, []);

    const items = order.map(id => {
        const isRoot = id === root;
        const isBundled = bundled.has(id) && !isRoot;
        const price = Number(priceById[id] || 0);
        return {
            moduleId: id,
            isRoot,
            bundled: isBundled,
            free: price <= 0 || isBundled,
            price: isBundled ? 0 : price,
            action: (price <= 0 || isBundled || isRoot) ? 'install' : 'checkout',
        };
    });
    const checkoutTotal = items.filter(i => i.action === 'checkout' && !i.free).reduce((sum, i) => sum + i.price, 0);
    return {
        ok: cycles.length === 0,
        rootId: root,
        order,
        items,
        cycles,
        missing,
        freeAutoInstall: items.filter(i => i.free && !i.isRoot && !i.bundled).map(i => i.moduleId),
        checkoutItems: items.filter(i => i.action === 'checkout' && !i.free).map(i => i.moduleId),
        checkoutTotal,
    };
}
