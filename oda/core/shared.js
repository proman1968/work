/**
 * ODA core/shared — чистые хелперы без зависимости от globalThis.ODA.
 * Вынесено из oda/oda.js byte-for-byte, поведение то же.
 * Совместимость: имена и семантика сохранены, только место жизни сменилось.
 */

export const domParser = new DOMParser();

export function componentCounter() {
    return componentCounter.counter++;
}
componentCounter.counter = 0;

export function setAttribute(name, value) {
    if (typeof value !== 'object' && typeof value !== 'function') {
        try {
            if (value || value === 0) {
                this.setAttribute(name, value === true ? '' : value);
            } else {
                this.removeAttribute(name);
            }
        } catch (e) {
            console.warn('setAttribute error:', e);
        }
    }
}

export function unobserveTree(root, includeLightChildren = true) {
    if (!root) return;
    const io = globalThis.ODA?.intersectionObserver;
    const ro = globalThis.ODA?.resizeObserver;
    const stack = [root];
    const seen = new Set();
    while (stack.length) {
        const node = stack.pop();
        if (!node || seen.has(node)) continue;
        seen.add(node);
        if (node.nodeType === 1) {
            if (node.__odaIO || node.isComponent)
                io?.unobserve?.(node);
            if (node.__odaRO || node.$listeners?.resize)
                ro?.unobserve?.(node);
        }
        const repl = node[R]?.cache?.replacer;
        if (repl && typeof repl === 'object') {
            for (const r of Object.values(repl))
                if (r && r !== node) stack.push(r);
        }
        const sr = node.__shadowRoot__ || node.shadowRoot;
        if (sr)
            stack.push(sr);
        if (includeLightChildren || node !== root) {
            const ch = node.childNodes;
            if (ch && ch.length) {
                for (let i = ch.length - 1; i >= 0; i--)
                    stack.push(ch[i]);
            }
        }
    }
}

export function reobserveTree(root, includeLightChildren = false) {
    if (!root) return;
    const io = globalThis.ODA?.intersectionObserver;
    const ro = globalThis.ODA?.resizeObserver;
    const stack = [root];
    const seen = new Set();
    while (stack.length) {
        const node = stack.pop();
        if (!node || seen.has(node)) continue;
        seen.add(node);
        if (node.nodeType === 1) {
            if (node.__odaIO)
                io?.observe?.(node);
            if (node.__odaRO)
                ro?.observe?.(node);
        }
        const sr = node.__shadowRoot__ || node.shadowRoot;
        if (sr)
            stack.push(sr);
        if (includeLightChildren || node !== root) {
            const ch = node.childNodes;
            if (ch && ch.length) {
                for (let i = ch.length - 1; i >= 0; i--)
                    stack.push(ch[i]);
            }
        }
    }
}

export function removeElement() {
    for (let el of Object.values(this[R].cache.replacer || {})) {
        unobserveTree(el, true);
        el.remove();
    }
    unobserveTree(this, true);
    this.remove();
}

export function styleToObject(style = '') {
    if (typeof style !== 'string')
        return style;
    style = style.split(';');
    style = style.reduce((resolve, val) => {
        val = val.split(':');
        if (val.length === 2) {
            let name = val.shift().trim().toKebabCase();
            val = val.shift().trim();
            resolve[name] = val;
        }
        return resolve;
    }, {});
    return style;
}

export function objectToStyle(obj = {}) {
    let style = [];
    for (let key in obj) {
        let val = obj[key];
        if (typeof val === 'object') continue;
        style.push(key.toKebabCase() + ': ' + val);
    }
    return style.join('; ');
}

export const AsyncFunction = (async function () { }).constructor;

export function waitForCustomElement(tagName, timeout = 30000) {
    tagName = String(tagName || '').toLowerCase();
    if (!tagName)
        return Promise.reject(new Error('waitReg: empty tag name'));
    if (typeof customElements !== 'undefined' && customElements.get(tagName))
        return Promise.resolve();
    if (typeof customElements === 'undefined')
        return Promise.reject(new Error('waitReg: customElements unavailable'));
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
            reject(new Error(`waitReg timeout: ${tagName}`));
        }, timeout);
        customElements.whenDefined(tagName).then(() => {
            clearTimeout(timer);
            resolve();
        }, (err) => {
            clearTimeout(timer);
            reject(err);
        });
    });
}

export async function loadJSON(url) {
    const response = await fetch(url);
    if (!response.ok)
        throw new Error(`loadJSON failed (${response.status}): ${url}`);
    const text = await response.text();
    if (!text.trim())
        return null;
    return JSON.parse(text);
}
