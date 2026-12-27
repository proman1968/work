/**
 * Всплывающие окна ODA: единый стек поверх нативного popover (top layer).
 * ODA.showPopover(el, params, anchor) → Promise(result); отмена — reject(ODA.CancelError).
 * Тег оболочки — params.tag ?? ODA.popoverTag ('oda-popover'); приложение подменяет ODA.popoverTag своей оболочкой-наследником.
 */
import './popover/popover.js';


/** Типизированная ошибка отмены (отличается от реальной ошибки через instanceof). */
ODA.CancelError ??= class ODA_CancelError extends Error {};
ODA.popoverTag ??= 'oda-popover';
/** Стек открытых окон в порядке открытия. */
ODA.popovers ??= [];
/** pop → {resolve, reject} */
ODA.popoverResolvers ??= new WeakMap();

/** Единый путь закрытия: результат → resolve, пусто → reject(CancelError). Закрывает немодальные окна выше. */
ODA.closePopup = function (pop, result) {
    const idx = ODA.popovers.indexOf(pop);
    if (idx === -1)
        return;
    for (let i = ODA.popovers.length - 1; i > idx; i--) {
        if (ODA.popovers[i].popoverType === 'modal')
            break;
        ODA.closePopup(ODA.popovers[i]);
    }
    ODA.popovers.splice(idx, 1);
    const resolver = ODA.popoverResolvers.get(pop);
    ODA.popoverResolvers.delete(pop);
    pop.remove();
    if (!resolver)
        return;
    if (result)
        resolver.resolve(result);
    else
        resolver.reject(new ODA.CancelError());
};

/** Закрывает с отменой окна сверху стека до stopIdx (не включая его); модальные не трогает. */
ODA.dismissTo = function (stopIdx) {
    for (let i = ODA.popovers.length - 1; i > stopIdx; i--) {
        if (ODA.popovers[i].popoverType === 'modal')
            break;
        ODA.closePopup(ODA.popovers[i]);
    }
};

/** Закрывает с отменой все немодальные окна сверху стека. */
ODA.dismissToModal = function () {
    ODA.dismissTo(-1);
};

/** Закрывает с отменой окна поверх заданного. */
ODA.dismissAbove = function (pop) {
    const idx = ODA.popovers.indexOf(pop);
    if (idx !== -1)
        ODA.dismissTo(idx);
};

/** Окно (элемент с атрибутом popover), внутри которого находится target. */
ODA.findPopover = function (target) {
    let h = target;
    while (h && h.nodeType === 1 && !h.hasAttribute?.('popover'))
        h = h.host || h.parentElement;
    return h;
};

const closeFrames = new WeakSet();
/** Клик во вложенных фреймах закрывает немодальные окна (события фреймов не всплывают в документ). */
function bindCloseFrames() {
    for (let i = 0; i < window.frames.length; i++) {
        const frame = window.frames[i];
        if (closeFrames.has(frame))
            continue;
        closeFrames.add(frame);
        try {
            frame.addEventListener('pointerdown', () => ODA.dismissToModal());
        }
        catch { /* чужой origin — события недоступны */ }
    }
}

/** Клик вне окон закрывает немодальные окна (light dismiss для стека popover="manual"). */
window.addEventListener('pointerdown', e => {
    if (!ODA.popovers.length)
        return;
    const pop = ODA.findPopover(e.target);
    if (pop)
        ODA.dismissAbove(pop);
    else
        ODA.dismissToModal();
});

/** Во фрейме: клик в любом предке (до window.top) закрывает окна этого фрейма. */
{
    let t = window.parent;
    while (t && t !== window) {
        try {
            t.document.addEventListener('pointerdown', () => ODA.dismissToModal());
        }
        catch { /* чужой origin */ }
        if (t === window.top)
            break;
        t = t.parent;
    }
}

/** Отмены окон не считаются ошибками приложения. */
window.addEventListener('unhandledrejection', e => {
    if (e.reason instanceof ODA.CancelError)
        e.preventDefault();
});

ODA.showPopover = function (el, params = {}, e) {
    const { tag = ODA.popoverTag, ...props } = params;
    // до регистрации тега createComponent дал бы необновлённый элемент — ждём define (если уже есть — синхронно)
    if (!customElements.get(tag))
        return customElements.whenDefined(tag).then(() => ODA.showPopover(el, params, e));
    return new Promise((resolve, reject) => {
        const pop = ODA.createComponent(tag, props);
        if (params.popoverType === 'menu' || params.popoverType === 'dropdown') {
            const src = e?.target ?? (e?.nodeType === 1 ? e : undefined);
            if (!ODA.findPopover(src))
                ODA.dismissToModal();
        }
        pop.setAttribute('popover', 'manual');
        pop.position = e;
        pop.control = el;
        ODA.popovers.push(pop);
        ODA.popoverResolvers.set(pop, { resolve, reject });
        pop.addEventListener('close', ev => ODA.closePopup(pop, ev.detail?.value), { once: true });
        pop.addEventListener('beforetoggle', ev => {
            if (ev.newState === 'closed')
                ODA.closePopup(pop);
        });
        bindCloseFrames();
        document.body.appendChild(pop);
        try {
            pop.showPopover();
        }
        catch {
            // элемент отключён до показа (закрыт синхронно) — снять со стека
            ODA.closePopup(pop);
        }
        pop.async?.(() => pop._show?.());
    });
};
ODA.showModal = function (el, params = {}) {
    return ODA.showPopover(el, { ...params, popoverType: 'modal' });
};
ODA.showDialog = function (el, params = {}) {
    return ODA.showPopover(el, { ...params, popoverType: 'dialog' });
};
ODA.showDropdown = function (el, params = {}, e) {
    return ODA.showPopover(el, { ...params, popoverType: 'dropdown' }, e);
};
/** Меню: содержимое — params.menu или ODA.menuTag (по умолчанию oda-menu-list) с params; результат — выбранный пункт. */
ODA.menuTag ??= 'oda-menu-list';
ODA.showMenu = async function (params = {}, e) {
    if (!params.menu && ODA.menuTag === 'oda-menu-list')
        await import('/oda/components/menus/menu-list/menu-list.js');
    await customElements.whenDefined(ODA.menuTag);
    const menu = params.menu ?? ODA.createComponent(ODA.menuTag, params);
    return ODA.showPopover(menu, { ...params, popoverType: 'menu' }, e);
};
ODA.showConfirm = function (textContent = 'Подтвердить?', params = {}) {
    const el = ODA.createElement('p', { textContent, style: 'margin: var(--space-l); max-width: min(440px, 100%); word-break: break-word;' });
    return ODA.showDialog(el, {
        allowClose: true,
        TITLE: { label: 'Подтверждение' },
        OK: { label: 'Да', icon: 'icons:check', colorMode: 'info-invert' },
        CANCEL: { label: 'Нет', icon: 'icons:close', colorMode: 'info' },
        ...params
    });
};
/**
 * Всплывающее сообщение (toast) поверх интерфейса: не сдвигает форму и не перекрывает её.
 * Успех/информация исчезают сами, ошибки держатся дольше и закрываются крестиком.
 * @param {string} text
 * @param {{ kind?: 'success'|'info'|'error', error?: boolean, duration?: number }} [params]
 * @returns {{ close: () => void }}
 */
ODA.toast = function (text, params = {}) {
    const message = String(text ?? '').trim();
    if (!message || typeof document === 'undefined')
        return { close() {} };
    const kind = String(params.kind || (params.error ? 'error' : 'info')).toLowerCase();
    const duration = Number(params.duration ?? (kind === 'error' ? 9000 : (kind === 'success' ? 3500 : 4500)));
    let host = document.getElementById('oda-toast-host');
    if (!host) {
        host = document.createElement('div');
        host.id = 'oda-toast-host';
        host.style.cssText = 'position:fixed;left:50%;transform:translateX(-50%);bottom:max(18px,env(safe-area-inset-bottom));z-index:2147483000;display:flex;flex-direction:column;align-items:center;gap:8px;pointer-events:none;max-width:min(680px,92vw);';
        (document.body || document.documentElement).appendChild(host);
    }
    const palette = kind === 'error'
        ? { bg: 'var(--error-background)', color: 'var(--error-color)', border: 'color-mix(in oklch, var(--error-color) 35%, transparent)' }
        : (kind === 'success'
            ? { bg: 'var(--success-background)', color: 'var(--success-color)', border: 'color-mix(in oklch, var(--success-color) 35%, transparent)' }
            : { bg: 'var(--info-background)', color: 'var(--info-color)', border: 'color-mix(in oklch, var(--info-color) 35%, transparent)' });
    const el = document.createElement('div');
    el.setAttribute('role', kind === 'error' ? 'alert' : 'status');
    el.style.cssText = 'pointer-events:auto;display:flex;align-items:flex-start;gap:10px;box-sizing:border-box;max-width:100%;padding:10px 12px;border-radius:var(--radius-m);font:13px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;box-shadow:var(--elevation-3);border:1px solid;transition:opacity .16s ease,transform .16s ease;opacity:0;transform:translateY(6px);';
    el.style.background = palette.bg;
    el.style.color = palette.color;
    el.style.borderColor = palette.border;
    const msg = document.createElement('span');
    msg.textContent = message;
    msg.style.cssText = 'min-width:0;overflow-wrap:anywhere;white-space:pre-wrap;';
    el.appendChild(msg);
    const close = document.createElement('button');
    close.type = 'button';
    close.setAttribute('aria-label', 'Закрыть');
    close.textContent = '×';
    close.style.cssText = 'flex:none;border:0;background:transparent;color:inherit;font:inherit;font-size:16px;line-height:1;padding:0 2px;cursor:pointer;opacity:.7;';
    el.appendChild(close);
    let removed = false;
    const remove = () => {
        if (removed)
            return;
        removed = true;
        el.style.opacity = '0';
        el.style.transform = 'translateY(6px)';
        setTimeout(() => el.remove(), 180);
    };
    close.addEventListener('click', remove);
    while (host.children.length >= 4)
        host.firstElementChild?.remove();
    host.appendChild(el);
    requestAnimationFrame(() => {
        el.style.opacity = '1';
        el.style.transform = 'translateY(0)';
    });
    if (Number.isFinite(duration) && duration > 0)
        setTimeout(remove, duration);
    return { close: remove };
};
/** Короткие псевдонимы для кода формы и диалогов. */
ODA.notify = (text, params = {}) => ODA.toast(text, { ...params, kind: params.kind || 'success' });
ODA.notifyError = (text, params = {}) => ODA.toast(text, { ...params, kind: 'error' });

/** Ввод строки: результат — введённое значение (пусто → отмена). */
ODA.showPrompt = function (label = '', params = {}) {
    const input = ODA.createElement('input', { value: params.value ?? '', placeholder: params.placeholder ?? '' });
    input.style.cssText = 'margin: var(--space-l); width: min(360px, calc(100% - 32px)); box-sizing: border-box; padding: var(--control-padding); border: 1px solid var(--control-border-color); border-radius: var(--control-radius); font: inherit;';
    queueMicrotask(() => input.focus());
    return ODA.showDialog(input, {
        allowClose: true,
        TITLE: { label: label || 'Ввод' },
        ...params,
        value: undefined,
        placeholder: undefined
    }).then(() => input.value || Promise.reject(new ODA.CancelError()));
};
