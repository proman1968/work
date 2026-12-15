/**
 * Единый модальный оверлей `work-form` для открытия `.task` и любых файлов поверх текущей формы/чата.
 * Поддерживает вложенное наложение (например, из чата -> .task -> файл -> закрытие возвращает обратно в .task).
 */

const MODAL_STACK = [];
let escBound = false;

function ensureEscListener() {
    if (escBound || typeof window === 'undefined')
        return;
    escBound = true;
    window.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape' || e.defaultPrevented || !MODAL_STACK.length)
            return;
        const topEntry = MODAL_STACK[MODAL_STACK.length - 1];
        if (!topEntry?.overlay?.isConnected) {
            MODAL_STACK.pop();
            return;
        }
        e.preventDefault();
        e.stopPropagation();
        topEntry.close();
    });
}

export async function openModalForm(itemOrPromise, { view = '', openDockTab = '', browserUrl = '', onClose = null } = {}) {
    const resolved = await Promise.resolve(itemOrPromise).catch(() => null);
    if (!resolved)
        return null;
    if (!customElements.get('work-form')) {
        await import('/$server/$folder/handlers/pages/form/$handler/class.js');
        await ODA.waitReg?.('work-form');
    }
    const overlay = document.createElement('div');
    overlay.className = 'work-modal-form-overlay';
    overlay.style.cssText = [
        'position: fixed',
        'inset: 0',
        `z-index: ${1200 + MODAL_STACK.length * 10}`,
        'display: flex',
        'flex-direction: column',
        'background: var(--content-background, #ffffff)',
        'min-width: 0',
        'min-height: 0',
    ].join(';');

    const wf = document.createElement('work-form');
    wf.setAttribute('flex', '');
    wf.setAttribute('modal', '');
    wf.style.cssText = 'flex: 1 1 auto; min-width: 0; min-height: 0; width: 100%; height: 100%;';
    wf.modal = true;
    if (view || openDockTab || browserUrl) {
        wf._pendingInitialNav = {
            ...(view ? { view } : {}),
            ...(openDockTab ? { openDockTab } : {}),
            ...(browserUrl ? { browserUrl } : {}),
        };
    }

    let closed = false;
    const entry = {
        overlay,
        wf,
        close: () => {
            if (closed)
                return;
            closed = true;
            const idx = MODAL_STACK.indexOf(entry);
            if (idx >= 0)
                MODAL_STACK.splice(idx, 1);
            overlay.remove();
            if (typeof onClose === 'function')
                onClose();
        },
    };
    ensureEscListener();
    MODAL_STACK.push(entry);

    wf.addEventListener('close-view', (e) => {
        e?.stopPropagation?.();
        entry.close();
    });

    overlay.appendChild(wf);
    document.body.appendChild(overlay);
    wf.$item = resolved;
    return entry;
}

export function isWorkFileItem(item) {
    if (!item)
        return false;
    if (typeof globalThis.CORE?.$file === 'function' && item instanceof globalThis.CORE.$file)
        return true;
    if (item.type === '$file')
        return true;
    const p = String(item.path || item.short || item.id || '');
    return /\.[a-z0-9]{1,8}$/i.test(p.split('/').pop() || '');
}
