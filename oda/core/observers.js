/**
 * ODA core/observers — ResizeObserver / IntersectionObserver (sleep/wake).
 * Вынесено из oda/oda.js без изменений логики.
 * Вызывается фасадом один раз при старте, до первой регистрации.
 */
export function initObservers() {
    ODA.resizeObserver = new ResizeObserver(entries => {
        for (const entry of entries) {
            if (!entry.target.isConnected) {
                ODA.resizeObserver.unobserve(entry.target);
                continue;
            }
            entry.target.fire('resize', undefined, { bubbles: false, composed: false });
        }
    })

    ODA.intersectionObserver = new IntersectionObserver(entries => {
        let wake;
        for (let i = 0, entry, l = entries.length; i < l; i++) {
            entry = entries[i];
            if (!entry.target.isConnected) {
                // Отсоединённый узел снимаем с наблюдения: observer держит сильную ссылку,
                // без снятия узел не собирается GC → линейный рост памяти в простое (OOM).
                ODA.intersectionObserver.unobserve(entry.target);
                continue;
            }
            const states = entry.target?.[R]?.states;
            if (!states) continue;
            const wasSleeping = states.sleep === true;
            states.sleep = !entry.isIntersecting;
            if (wasSleeping && entry.isIntersecting) {
                wake ??= new Set();
                wake.add(entry.target);
            }
        }
        if (!wake) return;
        for (let t of wake) {
            t.fire('wake', undefined, { bubbles: false, composed: false });
            t.render?.(true);
        }

    }, { rootMargin: '20%', threshold: 0 })
}
