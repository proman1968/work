/**
 * ODA core/observers — ResizeObserver / IntersectionObserver (sleep/wake).
 * Вынесено из oda/oda.js без изменений логики.
 * Вызывается фасадом один раз при старте, до первой регистрации.
 */
import { unobserveTree } from './shared.js';

export function initObservers() {
    // Реестры наблюдаемых элементов на WeakRef: sweep снимает отсоединённые, не удерживая узлы.
    // IntersectionObserver держит сильную ссылку на цель; спящий (вне вьюпорта) элемент при
    // удалении не даёт entry (isIntersecting false→false), поэтому callback его не снимает.
    // Без реестра такие узлы (в т.ч. в shadow DOM) копятся в простое → OOM. WeakSet дедуплицирует.
    const ioRefs = new Set(), ioSeen = new WeakSet();
    const roRefs = new Set(), roSeen = new WeakSet();
    function track(obs, refs, seen) {
        const o = obs.observe.bind(obs), u = obs.unobserve.bind(obs);
        obs.observe = t => { if (t && !seen.has(t)) { seen.add(t); refs.add(new WeakRef(t)); } return o(t); };
        obs.unobserve = t => { seen.delete(t); return u(t); };
    }
    function sweep(refs, seen, obs) {
        for (const ref of refs) {
            const el = ref.deref();
            if (!el) { refs.delete(ref); continue; }
            if (!el.isConnected) { obs.unobserve(el); refs.delete(ref); seen.delete(el); }
        }
    }

    ODA.resizeObserver = new ResizeObserver(entries => {
        for (const entry of entries) {
            if (!entry.target.isConnected) {
                ODA.resizeObserver.unobserve(entry.target);
                continue;
            }
            entry.target.fire('resize', undefined, { bubbles: false, composed: false });
        }
        sweep(roRefs, roSeen, ODA.resizeObserver);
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
        // Sweep на активность (wake/sleep): чистит отсоединённые, в т.ч. спящие в shadow DOM.
        sweep(ioRefs, ioSeen, ODA.intersectionObserver);
        if (!wake) return;
        for (let t of wake) {
            t.fire('wake', undefined, { bubbles: false, composed: false });
            t.render?.(true);
        }

    }, { rootMargin: '20%', threshold: 0 })

    track(ODA.intersectionObserver, ioRefs, ioSeen);
    track(ODA.resizeObserver, roRefs, roSeen);

    // Детерминированное снятие при удалении из light DOM (shadow DOM покрыт sweep'ом выше).
    if (typeof MutationObserver !== 'undefined' && typeof document !== 'undefined' && document.documentElement) {
        const detachObserver = new MutationObserver(records => {
            for (const rec of records)
                for (const node of rec.removedNodes)
                    if (node.nodeType === 1)
                        unobserveTree(node, true);
        });
        detachObserver.observe(document.documentElement, { childList: true, subtree: true });
    }

    // Редкий fallback для чистого простоя (без wake/resize): только очистка, не рендерит и не растит память.
    if (typeof setInterval !== 'undefined')
        setInterval(() => { sweep(ioRefs, ioSeen, ODA.intersectionObserver); sweep(roRefs, roSeen, ODA.resizeObserver); }, 30000);
}