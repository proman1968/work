import * as markdown from './lib/markdown-wasm/markdown.es.js';
import './lib/highlight.min.js';
await markdown.ready;

let mermaidReadyPromise = null;
async function ensureMermaid() {
    if (globalThis.mermaid)
        return globalThis.mermaid;
    return mermaidReadyPromise ??= import('./lib/mermaid.min.js').then(() => {
        const m = globalThis.mermaid;
        m?.initialize?.({
            startOnLoad: false,
            securityLevel: 'strict',
            suppressErrorRendering: true,
            theme: 'neutral',
        });
        return m;
    });
}

let mathJaxReadyPromise = null;
async function ensureMathJax() {
    if (globalThis.MathJax?.typesetPromise)
        return globalThis.MathJax;
    return mathJaxReadyPromise ??= (async () => {
        await import('./lib/mathjax-config.js');
        await import('./lib/mathjax/tex-mml-chtml.js');
        await globalThis.MathJax?.startup?.promise;
        return globalThis.MathJax;
    })();
}

function escapeHtml(s) {
    return s.replace(/[&<>"']/g, ch => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[ch]));
}

const CODE_HL = 4000;
const CODE_AUTO = 1500;

function fencesClosed(text) {
    const s = String(text || '');
    const openRe = /^(```+|~~~+)/gm;
    let m;
    while ((m = openRe.exec(s))) {
        const mark = m[1].replace(/`/g, '\\`');
        const from = m.index + m[0].length;
        const closeAt = s.slice(from).search(new RegExp('\\n' + mark + '(?:\\s|$)'));
        if (closeAt < 0) return false;
        openRe.lastIndex = from + closeAt + 1 + m[1].length;
    }
    return true;
}

function looksMermaid(raw) {
    return /^(?:graph|flowchart|sequenceDiagram|classDiagram|stateDiagram|erDiagram|journey|gantt|pie|gitGraph|mindmap)\b/i
        .test(String(raw || '').trim());
}

function codeHtml(lang, raw) {
    if (raw.length > CODE_HL)
        return escapeHtml(raw);
    if (String(lang || '').toLowerCase() === 'mermaid' || looksMermaid(raw))
        return `<div class="mermaid">${escapeHtml(raw)}</div>`;
    const hljs = globalThis.hljs;
    if (!hljs)
        return escapeHtml(raw);
    try {
        if (lang && hljs.getLanguage(lang))
            return hljs.highlight(lang, raw).value;
        if (raw.length <= CODE_AUTO)
            return hljs.highlightAuto(raw).value;
    } catch { /* подсветка не обязательна */ }
    return escapeHtml(raw);
}

function parseMarkdown(text) {
    const src = stripDumpMarks(text);
    const live = !fencesClosed(src);
    try {
        return markdown.parse(src, {
            onCodeBlock(lang, buf) {
                const raw = new TextDecoder().decode(buf);
                if (live || raw.length > CODE_HL)
                    return escapeHtml(raw);
                return codeHtml(lang, raw);
            },
        });
    } catch {
        return `<pre>${escapeHtml(src)}</pre>`;
    }
}

function youtubeId(href) {
    try {
        const u = new URL(href);
        const host = u.hostname.replace(/^www\./, '');
        if (host === 'youtu.be') return u.pathname.split('/')[1] || '';
        if (host === 'youtube.com' || host.endsWith('.youtube.com'))
            return u.searchParams.get('v') || (u.pathname.match(/\/(?:embed|shorts|live)\/([^/?]+)/) || [])[1] || '';
    } catch { /* не url */ }
    return '';
}

function videoEmbed(href) {
    const yt = youtubeId(href);
    if (yt)
        return `<iframe src="https://www.youtube-nocookie.com/embed/${escapeHtml(yt)}" allowfullscreen loading="lazy"></iframe>`;
    const vm = String(href).match(/vimeo\.com\/(?:video\/)?(\d+)/);
    if (vm)
        return `<iframe src="https://player.vimeo.com/video/${vm[1]}" allowfullscreen loading="lazy"></iframe>`;
    const rt = String(href).match(/rutube\.ru\/(?:video|play\/embed)\/([a-z0-9]+)/i);
    if (rt)
        return `<iframe src="https://rutube.ru/play/embed/${rt[1]}" allowfullscreen loading="lazy"></iframe>`;
    if (/\.(mp4|webm|ogg)(\?|$)/i.test(href))
        return `<video src="${escapeHtml(href)}" controls preload="metadata"></video>`;
    return '';
}

function decodePct(s) {
    let t = String(s ?? '');
    for (let i = 0; i < 2; i++) {
        if (!/%[0-9A-Fa-f]{2}/.test(t)) break;
        try { t = decodeURIComponent(t.replace(/\+/g, '%20')); }
        catch { break; }
    }
    return t;
}

function isMediaSlug(s) {
    const t = decodePct(s).replace(/[-_]+/g, ' ').trim();
    if (!t) return true;
    const enc = (t.match(/%[0-9A-Fa-f]{2}/g) || []).join('');
    if (enc && enc.length / t.length > 0.4) return true;
    return /\s0\s+1\s+[a-f0-9]{8,}$/i.test(t);
}

function isImageHref(href) {
    try {
        return /\.(?:jpe?g|png|gif|webp|avif)$/i.test(new URL(href).pathname);
    } catch {
        return /\.(?:jpe?g|png|gif|webp|avif)(\?|$)/i.test(href);
    }
}

function mediaCaption(href, text) {
    const t = decodePct(String(text || '').trim());
    if (t && t !== href && !/^https?:/i.test(t) && !/^\[(?:images|video)\]$/i.test(t) && !isMediaSlug(t))
        return t;
    try {
        const name = decodePct(new URL(href).pathname.split('/').pop() || '')
            .replace(/\.[a-z0-9]+$/i, '').replace(/[-_]+/g, ' ').trim();
        return isMediaSlug(name) ? '' : name;
    } catch {
        return '';
    }
}

function stripDumpMarks(s) {
    return String(s || '').replace(/^\s*\[(?:images|video)\]\s*$/gim, '');
}

function hideDumpMarks(root) {
    for (const el of [...root.querySelectorAll('p, li, h1, h2, h3, h4, strong')]) {
        const t = el.textContent.trim();
        if (/^\[(?:images|video)\]$/i.test(t))
            el.remove();
        else if (isMediaSlug(t) && !el.querySelector('img, a[href], figure, video, iframe'))
            el.remove();
    }
}

function decodePctText(root) {
    const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const nodes = [];
    while (walk.nextNode()) {
        if (walk.currentNode.parentElement?.closest('pre, code')) continue;
        if (/%[0-9A-Fa-f]{2}/.test(walk.currentNode.data))
            nodes.push(walk.currentNode);
    }
    for (const n of nodes)
        n.data = decodePct(n.data);
}

function imageFigure(src, cap) {
    const label = cap || mediaCaption(src, '');
    const img = document.createElement('img');
    img.src = src;
    img.alt = label;
    const a = document.createElement('a');
    a.href = src;
    a.target = '_blank';
    a.rel = 'noopener';
    a.append(img);
    const fig = document.createElement('figure');
    fig.className = 'md-img';
    fig.append(a);
    if (label) {
        const c = document.createElement('figcaption');
        c.textContent = label;
        fig.append(c);
    }
    return fig;
}

function embedMedia(root) {
    if (!root) return;
    decodePctText(root);
    hideDumpMarks(root);
    for (const a of [...root.querySelectorAll('a[href]')]) {
        if (a.closest('pre, code, figure.md-img')) continue;
        if (isImageHref(a.href)) {
            a.replaceWith(imageFigure(a.href, mediaCaption(a.href, a.textContent)));
            continue;
        }
        const html = videoEmbed(a.href);
        if (html) {
            const wrap = document.createElement('div');
            wrap.className = 'md-video';
            const cap = mediaCaption(a.href, a.textContent);
            wrap.innerHTML = (cap ? `<div class="md-video-cap">${escapeHtml(cap)}</div>` : '') + html;
            a.replaceWith(wrap);
            continue;
        }
        a.target = '_blank';
        a.rel = 'noopener';
    }
    for (const img of [...root.querySelectorAll('img')]) {
        if (img.closest('figure.md-img, pre, code')) continue;
        img.replaceWith(imageFigure(img.src, mediaCaption(img.src, img.alt)));
    }
}

async function renderMermaid(root) {
    if (!root) return;
    const nodes = root.querySelectorAll('.mermaid');
    if (!nodes.length) return;
    const mermaid = await ensureMermaid();
    if (!mermaid) return;
    for (const node of nodes) {
        const src = node.textContent.trim();
        if (!src) continue;
        try {
            if (await mermaid.parse(src, { suppressErrors: true }) === false) continue;
            const { svg } = await mermaid.render('mmd-' + Math.random().toString(36).slice(2, 10), src);
            if (svg) node.innerHTML = svg;
        } catch { /* неполный / битый — исходник */ }
    }
}

ODA({ is: 'oda-markdown-viewer', 
    template: /*html*/`
        <style>
            
            @import url("/oda/components/editors/markdown/markdown-viewer/lib/preset.css");
            @apply --vertical;
            @media print {
                :host {
                    overflow: visible !important;
                    height: auto !important;
                    max-height: none !important;
                }
            }
        </style>
        <div ~html style="padding: 0px 16px;"></div>
    `,
    value: String,
    /**
     * Клик по ссылке → событие `md-link` { href } на хосте (bubbles, composed, cancelable):
     * хост-приложение может перехватить навигацию (preventDefault). Shadow root закрыт —
     * без события снаружи ссылку не увидеть.
     */
    _bindLinks(root) {
        if (!root || root.__mdLinks)
            return;
        root.__mdLinks = true;
        root.addEventListener('click', e => {
            const a = e.target?.closest?.('a[href]');
            if (!a || e.button !== 0)
                return;
            const ev = new CustomEvent('md-link', {
                detail: { href: a.getAttribute('href'), ctrl: e.ctrlKey || e.metaKey || e.shiftKey },
                bubbles: true, composed: true, cancelable: true,
            });
            this.dispatchEvent(ev);
            if (ev.defaultPrevented)
                e.preventDefault();
        });
    },
    get html(){
        const val = this.value;
        if (val){
            const gen = (this.__mdGen = (this.__mdGen || 0) + 1);
            const hasMath = /(\$\$|\$[^\s$]|\\\(|\\\[|\\begin\{)/.test(val);
            this.async(async ()=>{
                if (gen !== this.__mdGen) return;
                const root = this.$('div');
                if (!root) return;
                this._bindLinks(root);
                try { globalThis.WORK_ENHANCE_WORK_LINKS?.(root); } catch { /* ignore */ }
                try {
                    if (hasMath) {
                        const mj = await ensureMathJax();
                        if (gen !== this.__mdGen) return;
                        mj?.texReset?.();
                        mj?.typesetClear?.();
                        await mj?.typesetPromise?.([root]);
                        if (gen !== this.__mdGen) return;
                    }
                    if (root.querySelector('.mermaid')) {
                        await renderMermaid(root);
                        if (gen !== this.__mdGen) return;
                    }
                    embedMedia(root);
                } catch (err) {
                    console.error(err);
                }
                try { globalThis.WORK_ENHANCE_WORK_LINKS?.(root); } catch { /* ignore */ }
                if (gen === this.__mdGen)
                    this.fire('loaded', undefined, { bubbles: false, composed: false });
            });
            return parseMarkdown(val);
        }
    }
})
