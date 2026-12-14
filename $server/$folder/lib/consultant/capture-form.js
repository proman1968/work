/**
 * Бесшовный DOM-снимок видимой области формы (включая вложенный ODA Shadow DOM, <slot>
 * и спрайтовые SVG-иконки oda-icon <use href="blob:...#id">)
 * через сериализацию вычисленных стилей → SVG <foreignObject> → <canvas> → PNG/JPEG Blob.
 *
 * Гарантии безопасности и надёжности:
 * - Маскирует значения <input type="password"> и помеченных секретных полей (data-secret / secret).
 * - Инлайнит same-origin <img>, <canvas> и <use href="blob:...#id">, чтобы избежать tainted canvas.
 * - Не зависит от конкретных типов/view.id форм и внешних библиотек.
 * - При любой ошибке или таймауте тихо возвращает null.
 */

const SVG_NS = 'http://www.w3.org/2000/svg';
const XHTML_NS = 'http://www.w3.org/1999/xhtml';

const MAX_NODES = 8000;
const MAX_WIDTH_PX = 1440;
const MAX_HEIGHT_PX = 2000;
const MAX_PNG_BYTES = 1500 * 1024;
const DEFAULT_TIMEOUT_MS = 3000;

const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'LINK', 'META', 'NOSCRIPT', 'TEMPLATE', 'HEAD', 'TITLE']);

/**
 * Точные дефолты по каждому CSS-свойству (НЕ пропускаем 0px для inset/min-size/flex-basis/opacity!).
 * Если значение свойства в `getComputedStyle` не равно дефолту из таблицы — оно сериализуется.
 */
const PROP_DEFAULTS = {
    'display': null,
    'position': 'static',
    'top': 'auto',
    'right': 'auto',
    'bottom': 'auto',
    'left': 'auto',
    'z-index': 'auto',
    'box-sizing': null,
    'width': 'auto',
    'height': 'auto',
    'min-width': 'auto',
    'min-height': 'auto',
    'max-width': 'none',
    'max-height': 'none',
    'margin-top': '0px',
    'margin-right': '0px',
    'margin-bottom': '0px',
    'margin-left': '0px',
    'padding-top': '0px',
    'padding-right': '0px',
    'padding-bottom': '0px',
    'padding-left': '0px',
    'flex-direction': 'row',
    'flex-wrap': 'nowrap',
    'flex-grow': '0',
    'flex-shrink': '1',
    'flex-basis': 'auto',
    'justify-content': 'normal',
    'align-items': 'normal',
    'align-self': 'auto',
    'align-content': 'normal',
    'grid-template-columns': 'none',
    'grid-template-rows': 'none',
    'grid-auto-flow': 'row',
    'grid-column-start': 'auto',
    'grid-column-end': 'auto',
    'grid-row-start': 'auto',
    'grid-row-end': 'auto',
    'row-gap': 'normal',
    'column-gap': 'normal',
    'order': '0',
    'overflow-x': 'visible',
    'overflow-y': 'visible',
    'visibility': 'visible',
    'opacity': '1',
    'color': null,
    'background-color': 'rgba(0, 0, 0, 0)',
    'background-image': 'none',
    'background-size': 'auto',
    'background-position': '0% 0%',
    'background-repeat': 'repeat',
    'border-top-width': '0px',
    'border-top-style': 'none',
    'border-top-color': null,
    'border-right-width': '0px',
    'border-right-style': 'none',
    'border-right-color': null,
    'border-bottom-width': '0px',
    'border-bottom-style': 'none',
    'border-bottom-color': null,
    'border-left-width': '0px',
    'border-left-style': 'none',
    'border-left-color': null,
    'border-top-left-radius': '0px',
    'border-top-right-radius': '0px',
    'border-bottom-right-radius': '0px',
    'border-bottom-left-radius': '0px',
    'outline-width': '0px',
    'outline-style': 'none',
    'outline-color': null,
    'outline-offset': '0px',
    'box-shadow': 'none',
    'transform': 'none',
    'transform-origin': null,
    'filter': 'none',
    'font-family': null,
    'font-size': null,
    'font-weight': '400',
    'font-style': 'normal',
    'line-height': 'normal',
    'letter-spacing': 'normal',
    'text-align': 'start',
    'text-decoration-line': 'none',
    'text-transform': 'none',
    'text-overflow': 'clip',
    'white-space': 'normal',
    'word-break': 'normal',
    'overflow-wrap': 'normal',
    'vertical-align': 'baseline',
    'list-style-type': 'disc',
    'border-collapse': 'separate',
    'table-layout': 'auto',
    'object-fit': 'fill',
    'object-position': '50% 50%',
    'fill': null,
    'stroke': 'none',
    'stroke-width': '1px',
};

const STYLE_PROPS = Object.keys(PROP_DEFAULTS);

function getShadowRoot(el) {
    return el?.shadowRoot || el?.__shadowRoot__ || null;
}

function isSecretElement(el) {
    if (!el || el.nodeType !== 1)
        return false;
    const tag = el.tagName?.toUpperCase();
    if (tag === 'INPUT' && String(el.type || '').toLowerCase() === 'password')
        return true;
    if (el.hasAttribute?.('data-secret') && el.getAttribute('data-secret') !== 'false')
        return true;
    if (el.hasAttribute?.('secret') && el.getAttribute('secret') !== 'false')
        return true;
    if (el.dataset?.secret === 'true' || el.secret === true)
        return true;
    if (el.textType === 'password' || el.field?.isSecret === true || el.field?.secret === true)
        return true;
    const ac = String(el.getAttribute?.('autocomplete') || '').toLowerCase();
    if (ac.includes('password'))
        return true;
    return false;
}

function serializeComputedStyle(cs, { isSvg = false, isRoot = false, isFormControl = false, hasBorderTop, hasBorderRight, hasBorderBottom, hasBorderLeft, hasOutline } = {}) {
    const bt = hasBorderTop ?? (cs.getPropertyValue('border-top-style') !== 'none');
    const br = hasBorderRight ?? (cs.getPropertyValue('border-right-style') !== 'none');
    const bb = hasBorderBottom ?? (cs.getPropertyValue('border-bottom-style') !== 'none');
    const bl = hasBorderLeft ?? (cs.getPropertyValue('border-left-style') !== 'none');
    const ol = hasOutline ?? (cs.getPropertyValue('outline-style') !== 'none');
    const hasTransform = cs.getPropertyValue('transform') !== 'none';

    const parts = [];
    if (isFormControl) {
        if (!bt) parts.push('border-top:none');
        if (!br) parts.push('border-right:none');
        if (!bb) parts.push('border-bottom:none');
        if (!bl) parts.push('border-left:none');
    }
    for (const prop of STYLE_PROPS) {
        if (isSvg && (prop.startsWith('margin-') || prop.startsWith('padding-') || prop.startsWith('flex-') || prop.startsWith('grid-')))
            continue;
        if (!isSvg && (prop === 'fill' || prop === 'stroke' || prop === 'stroke-width'))
            continue;
        if (prop === 'transform-origin' && !hasTransform)
            continue;
        if (prop.startsWith('border-top-') && prop !== 'border-top-left-radius' && prop !== 'border-top-right-radius' && !bt)
            continue;
        if (prop.startsWith('border-right-') && !br)
            continue;
        if (prop.startsWith('border-bottom-') && prop !== 'border-bottom-left-radius' && prop !== 'border-bottom-right-radius' && !bb)
            continue;
        if (prop.startsWith('border-left-') && !bl)
            continue;
        if (prop.startsWith('outline-') && !ol)
            continue;
        if (isRoot && (prop === 'position' || prop === 'top' || prop === 'left' || prop === 'right' || prop === 'bottom' || prop.startsWith('margin-')))
            continue;

        const val = cs.getPropertyValue(prop);
        if (!val)
            continue;
        // Внешние url(...) в background-image способны затайнтить canvas внутри <foreignObject>
        if (prop === 'background-image' && /url\(/i.test(val) && !/url\(\s*["']?data:/i.test(val))
            continue;
        const def = PROP_DEFAULTS[prop];
        if (prop === 'background-color') {
            if (!isFormControl && (val === 'rgba(0, 0, 0, 0)' || val === 'transparent'))
                continue;
            parts.push(`background-color:${val}`);
            continue;
        }
        if (def !== null && val === def)
            continue;
        parts.push(`${prop}:${val}`);
    }
    return parts.join(';');
}

function imageToDataUrl(img, doc) {
    try {
        const src = img.currentSrc || img.getAttribute('src') || '';
        if (!src)
            return '';
        if (src.startsWith('data:'))
            return src;
        if (!img.complete || !img.naturalWidth || !img.naturalHeight)
            return '';
        const c = doc.createElement('canvas');
        c.width = img.naturalWidth;
        c.height = img.naturalHeight;
        const ctx = c.getContext('2d');
        if (!ctx)
            return '';
        ctx.drawImage(img, 0, 0);
        return c.toDataURL('image/png');
    }
    catch {
        return '';
    }
}

function buildPseudoNode(el, pseudo, doc, win) {
    try {
        const cs = win.getComputedStyle(el, pseudo);
        const content = cs.getPropertyValue('content');
        if (!content || content === 'none' || content === 'normal')
            return null;
        const clean = content.replace(/^["']|["']$/g, '');
        const hasBox = parseFloat(cs.width) > 0 && parseFloat(cs.height) > 0 && cs.backgroundColor !== 'rgba(0, 0, 0, 0)';
        if (!clean && !hasBox)
            return null;
        const span = doc.createElementNS(XHTML_NS, 'span');
        const css = serializeComputedStyle(cs);
        if (css)
            span.setAttribute('style', css);
        if (clean)
            span.textContent = clean;
        return span;
    }
    catch {
        return null;
    }
}

function getEffectiveBackground(el, win) {
    let cur = el;
    while (cur && cur.nodeType === 1) {
        const bg = win.getComputedStyle(cur).backgroundColor;
        if (bg && bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent')
            return bg;
        const root = cur.getRootNode?.();
        cur = cur.parentElement || (root && root.host ? root.host : null);
    }
    return '#ffffff';
}

function cloneSvgTree(svgEl, doc, win, state) {
    const clone = svgEl.cloneNode(true);
    const rect = svgEl.getBoundingClientRect();
    const cs = win.getComputedStyle(svgEl);
    if (rect.width > 0)
        clone.setAttribute('width', String(rect.width));
    if (rect.height > 0)
        clone.setAttribute('height', String(rect.height));
    clone.setAttribute('xmlns', SVG_NS);
    const css = serializeComputedStyle(cs, { isSvg: true });
    if (css)
        clone.setAttribute('style', css);

    // Собираем внешние <use href="blob:...#id"> / <use href="/...svg#id"> для последующего инлайнинга
    for (const useEl of clone.querySelectorAll('use')) {
        const href = useEl.getAttribute('href') || useEl.getAttribute('xlink:href') || '';
        if (!href || href.startsWith('#'))
            continue;
        const hashIdx = href.indexOf('#');
        if (hashIdx > 0 && (href.startsWith('blob:') || href.startsWith('/') || href.startsWith(win.location?.origin || ''))) {
            const url = href.slice(0, hashIdx);
            const symbolId = href.slice(hashIdx + 1);
            state.pendingUses.push({ svg: clone, useEl, url, symbolId });
        }
        else {
            useEl.remove();
        }
    }
    // Внешние <image href="http..."> убираем, чтобы не затайнтить canvas
    for (const badImg of clone.querySelectorAll('image')) {
        const href = badImg.getAttribute('href') || badImg.getAttribute('xlink:href') || '';
        if (href && !href.startsWith('data:'))
            badImg.remove();
    }
    return clone;
}

async function resolvePendingSvgUses(pendingUses, doc, win, timeoutMs = DEFAULT_TIMEOUT_MS) {
    if (!pendingUses.length || typeof win.fetch !== 'function')
        return;
    const urlSet = new Set(pendingUses.map(u => u.url));
    const parsedByUrl = new Map();
    const parser = new win.DOMParser();

    await Promise.all([...urlSet].map(async url => {
        const ctrl = typeof win.AbortController === 'function' ? new win.AbortController() : null;
        const timer = ctrl ? setTimeout(() => ctrl.abort(), Math.min(timeoutMs, 1500)) : null;
        try {
            const res = await win.fetch(url, ctrl ? { signal: ctrl.signal } : undefined);
            if (!res.ok) return;
            const text = await res.text();
            if (!text || !text.includes('<svg')) return;
            const svgDoc = parser.parseFromString(text, 'image/svg+xml');
            parsedByUrl.set(url, svgDoc);
        }
        catch { /* ignore */ }
        finally {
            if (timer) clearTimeout(timer);
        }
    }));

    for (const { svg, useEl, url, symbolId } of pendingUses) {
        const svgDoc = parsedByUrl.get(url);
        let sym = null;
        if (svgDoc) {
            try {
                sym = svgDoc.getElementById(symbolId) || svgDoc.querySelector(`[id="${CSS.escape(symbolId)}"]`);
            }
            catch {
                sym = svgDoc.getElementById(symbolId);
            }
        }
        if (!sym) {
            useEl.remove();
            continue;
        }
        const symViewBox = sym.getAttribute?.('viewBox');
        if (symViewBox && (!svg.getAttribute('viewBox') || svg.getAttribute('viewBox') === '0 0 0 0'))
            svg.setAttribute('viewBox', symViewBox);
        const g = doc.createElementNS(SVG_NS, 'g');
        const fill = useEl.getAttribute('fill');
        const stroke = useEl.getAttribute('stroke');
        if (fill) g.setAttribute('fill', fill);
        if (stroke) g.setAttribute('stroke', stroke);
        if (sym.tagName?.toLowerCase() === 'symbol' || sym.tagName?.toLowerCase() === 'g') {
            for (const ch of sym.childNodes)
                g.appendChild(doc.importNode(ch, true));
        }
        else {
            g.appendChild(doc.importNode(sym, true));
        }
        useEl.replaceWith(g);
    }
}

function createClonedElement(el, doc, win, state, { isRoot = false, inSecret = false } = {}) {
    if (!el || el.nodeType !== 1)
        return null;
    if (state.count >= MAX_NODES)
        return null;
    const tag = el.tagName?.toUpperCase();
    if (!tag || SKIP_TAGS.has(tag))
        return null;

    const cs = win.getComputedStyle(el);
    if (cs.display === 'none')
        return null;

    const secretHere = inSecret || isSecretElement(el);

    if (el.namespaceURI === SVG_NS && tag === 'SVG') {
        state.count++;
        return cloneSvgTree(el, doc, win, state);
    }

    if (tag === 'CANVAS') {
        state.count++;
        const img = doc.createElementNS(XHTML_NS, 'img');
        const css = serializeComputedStyle(cs);
        if (css)
            img.setAttribute('style', css);
        try {
            img.setAttribute('src', el.toDataURL('image/png'));
        }
        catch { /* ignore tainted canvas */ }
        return img;
    }

    if (tag === 'IMG') {
        state.count++;
        const img = doc.createElementNS(XHTML_NS, 'img');
        const css = serializeComputedStyle(cs);
        if (css)
            img.setAttribute('style', css);
        const dataUrl = imageToDataUrl(el, doc);
        if (dataUrl)
            img.setAttribute('src', dataUrl);
        return img;
    }

    if (tag === 'IFRAME') {
        state.count++;
        const box = doc.createElementNS(XHTML_NS, 'div');
        const rect = el.getBoundingClientRect();
        const css = serializeComputedStyle(cs);
        box.setAttribute('style', `${css};overflow:hidden;width:${rect.width}px;height:${rect.height}px;`);
        if (state.frameDepth < 2) {
            try {
                const subDoc = el.contentDocument;
                const subWin = el.contentWindow;
                if (subDoc?.body && subWin) {
                    state.frameDepth++;
                    const inner = createClonedElement(subDoc.body, doc, subWin, state, { isRoot: true, inSecret: secretHere });
                    state.frameDepth--;
                    if (inner)
                        box.appendChild(inner);
                }
            }
            catch { /* ignore cross-origin iframe */ }
        }
        return box;
    }

    state.count++;

    const isCustom = tag.includes('-');
    const outTag = isCustom ? 'div' : tag.toLowerCase();
    let clone;
    try {
        clone = doc.createElementNS(XHTML_NS, outTag);
    }
    catch {
        clone = doc.createElementNS(XHTML_NS, 'div');
    }

    const isFormControl = tag === 'BUTTON' || tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA';
    let css = serializeComputedStyle(cs, { isRoot, isFormControl });
    if (isRoot) {
        const r = el.getBoundingClientRect();
        const bg = getEffectiveBackground(el, win);
        css = `${css};position:relative;margin:0;width:${r.width}px;height:${r.height}px;overflow:hidden;background-color:${bg};`;
    }
    if (css)
        clone.setAttribute('style', css);

    if (tag === 'INPUT') {
        const inputType = String(el.type || 'text').toLowerCase();
        if (secretHere) {
            clone.setAttribute('type', 'text');
            clone.setAttribute('value', el.value ? '••••••••' : '');
        }
        else {
            clone.setAttribute('type', inputType);
            if (inputType === 'checkbox' || inputType === 'radio') {
                if (el.checked)
                    clone.setAttribute('checked', 'checked');
            }
            else {
                clone.setAttribute('value', String(el.value ?? ''));
            }
        }
        if (el.placeholder)
            clone.setAttribute('placeholder', el.placeholder);
        if (el.disabled)
            clone.setAttribute('disabled', 'disabled');
        return clone;
    }

    if (tag === 'TEXTAREA') {
        clone.textContent = secretHere ? (el.value ? '••••••••' : '') : String(el.value ?? '');
        if (el.placeholder)
            clone.setAttribute('placeholder', el.placeholder);
        return clone;
    }

    if (tag === 'SELECT') {
        const curVal = el.value;
        for (const opt of el.options || []) {
            const o = doc.createElementNS(XHTML_NS, 'option');
            o.setAttribute('value', opt.value);
            o.textContent = secretHere ? '••••••••' : opt.textContent;
            if (opt.selected || opt.value === curVal)
                o.setAttribute('selected', 'selected');
            clone.appendChild(o);
        }
        return clone;
    }

    const sr = getShadowRoot(el);
    if (secretHere && !sr && el.childElementCount === 0) {
        const txt = String(el.textContent || '').trim();
        clone.textContent = txt ? '••••••••' : '';
        return clone;
    }

    const beforeNode = buildPseudoNode(el, '::before', doc, win);
    if (beforeNode)
        clone.appendChild(beforeNode);

    let childTarget = clone;
    const scrollX = el.scrollLeft || 0;
    const scrollY = el.scrollTop || 0;
    if ((scrollX > 0 || scrollY > 0) && (cs.overflowX !== 'visible' || cs.overflowY !== 'visible')) {
        const inner = doc.createElementNS(XHTML_NS, 'div');
        inner.setAttribute('style', `transform:translate(${-scrollX}px,${-scrollY}px);width:100%;height:100%;display:${cs.display};flex-direction:${cs.flexDirection};gap:${cs.gap};`);
        clone.appendChild(inner);
        childTarget = inner;
    }

    const sourceNodes = sr ? sr.childNodes : el.childNodes;
    appendClonedChildren(sourceNodes, childTarget, doc, win, state, secretHere);

    const afterNode = buildPseudoNode(el, '::after', doc, win);
    if (afterNode)
        clone.appendChild(afterNode);

    return clone;
}

function appendClonedChildren(nodeList, target, doc, win, state, inSecret) {
    for (const node of nodeList) {
        if (state.count >= MAX_NODES)
            break;
        if (node.nodeType === 3) {
            const txt = node.nodeValue;
            if (txt)
                target.appendChild(doc.createTextNode(inSecret && txt.trim() ? '••••••••' : txt));
            continue;
        }
        if (node.nodeType === 42 || node.tagName?.toUpperCase() === 'FOR-CONTENTS') {
            appendClonedChildren(node.childNodes, target, doc, win, state, inSecret);
            continue;
        }
        if (node.nodeType !== 1)
            continue;
        if (node.tagName?.toUpperCase() === 'SLOT') {
            const assigned = typeof node.assignedNodes === 'function' ? node.assignedNodes({ flatten: true }) : [];
            const slotNodes = assigned.length ? assigned : node.childNodes;
            appendClonedChildren(slotNodes, target, doc, win, state, inSecret);
            continue;
        }
        const cloned = createClonedElement(node, doc, win, state, { inSecret });
        if (cloned)
            target.appendChild(cloned);
    }
}

function canvasToBlob(canvas, type, quality) {
    return new Promise(resolve => {
        try {
            canvas.toBlob(blob => resolve(blob || null), type, quality);
        }
        catch {
            resolve(null);
        }
    });
}

function loadImage(src, timeoutMs) {
    return new Promise((resolve, reject) => {
        const img = new Image();
        let settled = false;
        const timer = setTimeout(() => {
            if (settled) return;
            settled = true;
            reject(new Error('screenshot image load timeout'));
        }, timeoutMs);
        img.onload = () => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve(img);
        };
        img.onerror = (err) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            reject(err || new Error('screenshot image load error'));
        };
        img.src = src;
    });
}

/**
 * Сериализовать видимое дерево элемента (включая Shadow DOM, <slot> и <use> SVG-иконок)
 * в XHTML-строку с вычисленными стилями и маскировкой секретных полей.
 * @param {HTMLElement} element
 * @returns {Promise<{ xhtml: string, width: number, height: number, bg: string } | null>}
 */
export async function serializeFormToXhtml(element, opts = {}) {
    if (!element || typeof element.getBoundingClientRect !== 'function')
        return null;
    const doc = element.ownerDocument || document;
    const win = doc.defaultView || window;
    if (!doc || !win)
        return null;
    const rect = element.getBoundingClientRect();
    const w = Math.round(rect.width);
    const h = Math.round(rect.height);
    if (w < 8 || h < 8)
        return null;
    const state = { count: 0, frameDepth: 0, pendingUses: [] };
    const clonedRoot = createClonedElement(element, doc, win, state, { isRoot: true });
    if (!clonedRoot)
        return null;
    const timeoutMs = Number(opts.timeoutMs) || DEFAULT_TIMEOUT_MS;
    await resolvePendingSvgUses(state.pendingUses, doc, win, timeoutMs);
    const serializer = new win.XMLSerializer();
    return {
        xhtml: serializer.serializeToString(clonedRoot),
        width: w,
        height: h,
        bg: getEffectiveBackground(element, win),
    };
}

/**
 * Снять видимую область DOM-элемента формы в PNG/JPEG Blob.
 * @param {HTMLElement} element — корневой элемент (например, work-form)
 * @param {object} [opts]
 * @param {number} [opts.maxWidth=1440]
 * @param {number} [opts.maxHeight=2000]
 * @param {number} [opts.timeoutMs=3000]
 * @returns {Promise<{ blob: Blob, name: string, type: string, width: number, height: number } | null>}
 */
export async function captureFormScreenshot(element, opts = {}) {
    if (!element || typeof element.getBoundingClientRect !== 'function')
        return null;
    const doc = element.ownerDocument || document;
    const win = doc.defaultView || window;
    if (!doc || !win)
        return null;

    const maxWidth = Number(opts.maxWidth) || MAX_WIDTH_PX;
    const maxHeight = Number(opts.maxHeight) || MAX_HEIGHT_PX;
    const timeoutMs = Number(opts.timeoutMs) || DEFAULT_TIMEOUT_MS;

    try {
        const snap = await serializeFormToXhtml(element, { timeoutMs });
        if (!snap)
            return null;
        const { xhtml, width: w, height: h, bg } = snap;
        const svg = `<svg xmlns="${SVG_NS}" width="${w}" height="${h}"><foreignObject x="0" y="0" width="100%" height="100%">${xhtml}</foreignObject></svg>`;
        const dataUrl = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);

        const img = await loadImage(dataUrl, timeoutMs);

        const dpr = Math.min(win.devicePixelRatio || 1, 2);
        const scale = Math.min(dpr, maxWidth / w, maxHeight / h);
        const outW = Math.max(1, Math.round(w * scale));
        const outH = Math.max(1, Math.round(h * scale));

        const canvas = doc.createElement('canvas');
        canvas.width = outW;
        canvas.height = outH;
        const ctx = canvas.getContext('2d');
        if (!ctx)
            return null;

        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, outW, outH);
        ctx.drawImage(img, 0, 0, outW, outH);

        let blob = await canvasToBlob(canvas, 'image/png');
        let name = 'form-screenshot.png';
        let type = 'image/png';
        if (blob && blob.size > MAX_PNG_BYTES) {
            const jpg = await canvasToBlob(canvas, 'image/jpeg', 0.86);
            if (jpg && jpg.size < blob.size) {
                blob = jpg;
                name = 'form-screenshot.jpg';
                type = 'image/jpeg';
            }
        }
        if (!blob || blob.size < 100)
            return null;

        return { blob, name, type, width: outW, height: outH };
    }
    catch (err) {
        console.warn('[capture-form] screenshot failed, fallback to text-only:', err?.message || err);
        return null;
    }
}
