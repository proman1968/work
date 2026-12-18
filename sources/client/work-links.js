/**
 * Единые WORK-ссылки (канон: docs/architecture.md):
 *  - внутри ссылка всегда ведёт на каноничный WORK API формы:
 *      /путь/~/handlers/pages/form/[?view=...];
 *  - снаружи (текст ссылки) — человекочитаемый label узла/файла;
 *  - если узла нет в клиентском кэше, info() подгружается асинхронно и текст ссылки
 *    обновляется прямо в DOM (включая старые документы и ссылки на пути пользователей);
 *  - клики по WORK-ссылкам в .md перехватываются штатным обработчиком md-link,
 *    а в .html — безопасным postMessage-мостом (см. html preview / http-server).
 *
 * Модуль не зависит от UI-компонентов и пригоден как в браузере, так и в node-тестах.
 */

const LOWER_ROOTS = new Set(['sources', 'oda', 'docs', 'rules', 'scripts', 'tests']);
const TRAIL = /[.,;:!?)»"'…]+$/;
const labelCache = new Map();
const pendingLabels = new Map();
const anchorsByPath = new Map();
const anchorState = new WeakMap();

/** Абсолютный WORK-путь (а не просто «что-то со слешем»): /КЛАСС/…, /$server/…, /sources/… */
export function isWorkPath(s, plain = false) {
    const t = String(s || '').trim();
    if (!t.startsWith('/') || t.startsWith('//') || t.length < 3 || /[<>{}]|→|\n/.test(t))
        return false;
    if (t.includes('/~/handlers/'))
        return false;
    const first = t.slice(1).split('/')[0];
    if (/^\$[\w-]+$/.test(first))
        return true;
    if (/^[A-Z][A-Z0-9_.-]+$/.test(first))
        return true;
    return !plain && LOWER_ROOTS.has(first.toLowerCase());
}

export function splitPathAndView(raw) {
    const s = String(raw || '').trim();
    const qIdx = s.indexOf('?');
    if (qIdx < 0)
        return { path: s.replace(/\/+$/, ''), view: '' };
    const pathPart = s.slice(0, qIdx).replace(/\/+$/, '');
    const qs = new URLSearchParams(s.slice(qIdx + 1));
    return { path: pathPart, view: String(qs.get('view') || '').trim().replace(/^\/+|\/+$/g, '') };
}

/** Каноничная WORK-ссылка на форму элемента: /путь/~/handlers/pages/form/[?view=...]. */
export function workHref(path, view = '') {
    const parsed = splitPathAndView(path);
    const v = String(view || parsed.view || '').trim().replace(/^\/+|\/+$/g, '');
    const base = encodeURI((parsed.path || '') + '/~/handlers/pages/form/');
    return v ? `${base}?view=${encodeURIComponent(v)}` : base;
}

/** Разбор каноничной WORK-ссылки формы: { path, view, nav } (или null). */
export function parseWorkHref(href) {
    try {
        const base = typeof location !== 'undefined' ? location.origin : 'http://localhost';
        const u = new URL(href, base);
        if (u.origin !== base && typeof location !== 'undefined')
            return null;
        if (u.origin !== base && typeof location === 'undefined')
            return null;
        const decoded = decodeURI(u.pathname);
        const m = decoded.match(/^(.*?)\/~\/handlers\/(?:pages\/)?form\/?(?:index\.html)?$/);
        if (!m)
            return null;
        const view = String(u.searchParams.get('view') || '').trim().replace(/^\/+|\/+$/g, '');
        return { path: m[1] || '/', view, nav: view ? { view } : null };
    }
    catch {
        return null;
    }
}

/** Путь из каноничной WORK-ссылки формы (или null). */
export function pathOfWorkHref(href) {
    return parseWorkHref(href)?.path ?? null;
}

/** Разбор как каноничной WORK-ссылки, так и старой абсолютной ссылки на WORK-путь. */
export function parseWorkLinkHref(href) {
    const canonical = parseWorkHref(href);
    if (canonical)
        return canonical;
    let raw = String(href || '').trim();
    if (!raw)
        return null;
    try { raw = decodeURI(raw); } catch { /* как есть */ }
    if (/^(?:https?:|mailto:|data:|javascript:|blob:|#)/i.test(raw))
        return null;
    const qIdx = raw.indexOf('?');
    const view = qIdx >= 0
        ? String(new URLSearchParams(raw.slice(qIdx + 1)).get('view') || '').trim().replace(/^\/+|\/+$/g, '')
        : '';
    raw = raw.split(/[?#]/)[0];
    if (!raw.startsWith('/') || raw.startsWith('//'))
        return null;
    const path = raw.replace(/\/+$/, '') || '/';
    if (path.split('/').includes('..'))
        return null;
    if (!isWorkPath(path))
        return null;
    return { path, view, nav: view ? { view } : null };
}

/** Снимок …/.имя/history/ДЕНЬ/снимок → путь самого живого файла …/имя (иначе путь как есть). */
export function cleanWorkFilePath(p) {
    const s = String(p || '').trim();
    const m = s.match(/^(.*)\/\.([^/]+)\/history\/[^/]+\/[^/]+$/);
    return m ? m[1] + '/' + m[2] : s;
}

export function workPathExt(path) {
    const leaf = String(path || '').split('/').pop() || '';
    const m = leaf.match(/\.([a-z0-9]{1,8})$/i);
    return m && m.index > 0 ? m[1].toLowerCase() : '';
}

/**
 * Короткая подпись файла для Markdown: «<Точка хранения>/<Имя файла>»
 * (например, «Иванов Иван/Отчёт.docx»), без служебных сегментов.
 */
export function workPathLabel(rawPath) {
    const real = cleanWorkFilePath(rawPath);
    if (!workPathExt(real))
        return real;
    const segs = real.split('/').filter(Boolean);
    const fileName = segs.pop() || real;
    const pointSegs = [];
    for (const seg of segs) {
        if (seg[0] === '$' || seg === '~' || seg === 'task' || seg === 'logs' || seg === 'history' || seg[0] === '.')
            break;
        pointSegs.push(seg);
    }
    const pointPath = pointSegs.length ? '/' + pointSegs.join('/') : '/';
    const itemsMap = globalThis.CORE?.$item?.ITEMS || globalThis.top?.CORE?.$item?.ITEMS || null;
    const cached = itemsMap?.[pointPath];
    let pointLabel = cached?.DATA?.label || cached?.label || '';

    if (!pointLabel && pointSegs.length === 0) {
        pointLabel = itemsMap?.['/']?.DATA?.label || itemsMap?.['/']?.label || 'WORK';
    }
    else if (!pointLabel && !cached && pointPath !== '/') {
        const getter = globalThis.WORK?.get_item || globalThis.top?.WORK?.get_item;
        if (typeof getter === 'function')
            getter.call(globalThis.WORK || globalThis.top?.WORK, pointPath);
    }

    if (!pointLabel)
        pointLabel = pointSegs.at(-1) || 'WORK';

    return `${pointLabel}/${fileName}`;
}

/**
 * Markdown → с кликабельными WORK-путями: `/путь` в бэктиках и голые /КЛАСС/… пути
 * превращаются в [label](/путь/~/handlers/pages/form/); markdown-ссылки на абсолютные
 * пути — в WORK-формат. Блоки кода, внешние URL — без изменений.
 */
export function linkifyWork(md, artifacts = new Map()) {
    const src = String(md ?? '');
    if (!src || !src.includes('/'))
        return src;
    const parts = src.split(/(```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$))/);
    return parts.map((part, i) => i % 2 ? part : linkifySegment(part, artifacts)).join('');
}

function linkifySegment(text, artifacts) {
    const keep = [];
    const hold = s => '\u0000' + (keep.push(s) - 1) + '\u0000';
    const formatWorkLink = (rawPath, customLabel = '', codeWrap = false) => {
        const { path, view } = splitPathAndView(rawPath);
        const real = cleanWorkFilePath(path);
        const isFile = Boolean(workPathExt(real));
        const target = isFile ? real : path;
        let label = String(customLabel || '').trim();
        const isRawTechLabel = !label || label.startsWith('/') || label.includes('/task/') || label.includes('.task/') || label.includes('/$');
        if (isFile && isRawTechLabel) {
            label = workPathLabel(real);
            codeWrap = false;
        }
        else if (!label) {
            label = path;
        }
        const disp = codeWrap ? '`' + label + '`' : label;
        return '[' + disp + '](' + workHref(target, view) + ')';
    };
    const artifact = (path, customLabel = '') => {
        if (!artifacts.has(path))
            return null;
        return formatWorkLink(path, customLabel);
    };
    text = text.replace(/\[([^\]\n]*)\]\(([^)\s]+)\)/g, (m, label, href) => {
        let h = href;
        try { h = decodeURI(href); } catch { /* как есть */ }
        const parsedHref = parseWorkHref(h);
        if (parsedHref) {
            const rawWithView = parsedHref.view ? `${parsedHref.path}?view=${parsedHref.view}` : parsedHref.path;
            return hold(artifact(parsedHref.path, label) ?? formatWorkLink(rawWithView, label));
        }
        const fresh = parseWorkLinkHref(h);
        if (fresh) {
            const rawWithView = fresh.view ? `${fresh.path}?view=${fresh.view}` : fresh.path;
            return hold(artifact(fresh.path, label) ?? formatWorkLink(rawWithView, label));
        }
        const cleanSplit = splitPathAndView(String(h).replace(/\/~\/handlers\/(?:pages\/)?form\/?$/, ''));
        const cleanH = cleanSplit.path;
        const rawWithView = cleanSplit.view ? `${cleanH}?view=${cleanSplit.view}` : cleanH;
        return hold(artifact(cleanH, label) ?? (isWorkPath(cleanH) ? formatWorkLink(rawWithView, label) : m));
    });
    text = text.replace(/https?:\/\/[^\s)\]]+/g, m => hold(m));
    text = text.replace(/<[^>\n]+>/g, m => hold(m));
    text = text.replace(/`([^`\n]+)`/g, (m, code) => {
        const c = code.trim();
        const cs = splitPathAndView(c);
        return hold(artifact(cs.path) ?? (isWorkPath(cs.path) ? formatWorkLink(c, '', !workPathExt(cleanWorkFilePath(cs.path))) : m));
    });
    if (artifacts?.size) {
        const knownPaths = [...artifacts.keys()].filter(Boolean).sort((a, b) => b.length - a.length);
        for (const kp of knownPaths) {
            if (text.includes(kp))
                text = text.split(kp).join(hold(formatWorkLink(kp)));
        }
    }
    text = text.replace(/(^|[\s(«"'])(\/[^\s`'"«»()\[\]<>]+)/g, (m, pre, raw) => {
        const tail = (raw.match(TRAIL) || [''])[0];
        const path = tail ? raw.slice(0, -tail.length) : raw;
        const ps = splitPathAndView(path);
        if (!isWorkPath(ps.path, true))
            return m;
        return pre + hold(artifact(ps.path) ?? formatWorkLink(path)) + tail;
    });
    return text.replace(/\u0000(\d+)\u0000/g, (_, n) => keep[+n]);
}

/* ── Человекочитаемые подписи и обновление текста ссылок в DOM ───────────── */

function findCachedItem(path) {
    const p = String(path || '').trim();
    if (!p)
        return null;
    const map = globalThis.CORE?.$item?.ITEMS || globalThis.top?.CORE?.$item?.ITEMS || null;
    if (!map)
        return null;
    if (map[p])
        return map[p];
    if (map[p.replace(/^\/+/, '')])
        return map[p.replace(/^\/+/, '')];
    try {
        const dec = decodeURI(p);
        if (map[dec])
            return map[dec];
        const entries = Object.values(map);
        return entries.find(it => it && (it.path === p || it.short === p || it.path === dec || it.short === dec)) || null;
    }
    catch {
        return null;
    }
}

function humanLabelFromItem(item, path) {
    if (!item)
        return '';
    const raw = item.DATA?.label || item.label || item.title || '';
    let label = String(raw || '').trim();
    if (label && label !== path && !label.startsWith('/') && !label.includes('/~/handlers/'))
        return label;
    try {
        const hist = globalThis.CORE?.$file?.historyEntryLabel?.(path);
        if (hist && !String(hist).startsWith('/'))
            return String(hist);
    }
    catch { /* ignore */ }
    const id = String(item.id || '').trim();
    if (id && id !== path && !id.startsWith('/') && id !== '$folder' && id !== '$file')
        return id;
    const seg = String(path || '').split('/').filter(Boolean).pop() || '';
    return seg || String(path || '');
}

function fallbackWorkLabel(path) {
    const p = String(path || '').trim() || '/';
    if (p.includes('/history/')) {
        try {
            const hist = globalThis.CORE?.$file?.historyEntryLabel?.(p);
            if (hist)
                return String(hist);
        }
        catch { /* ignore */ }
    }
    if (workPathExt(cleanWorkFilePath(p)))
        return workPathLabel(p);
    return p.split('/').filter(Boolean).pop() || 'WORK';
}

/** Синхронная подпись из кэша (или '' если узла ещё нет в кэше). */
export function cachedWorkLabel(path) {
    const p = cleanWorkFilePath(String(path || '').trim()) || '/';
    if (labelCache.has(p))
        return labelCache.get(p);
    const item = findCachedItem(p);
    if (!item)
        return '';
    const label = humanLabelFromItem(item, p);
    if (label) {
        labelCache.set(p, label);
        return label;
    }
    return '';
}

/** Асинхронно получить человекочитаемый label узла/файла (info() при отсутствии в кэше). */
export function resolveWorkLabel(path) {
    const p = cleanWorkFilePath(String(path || '').trim()) || '/';
    const cached = cachedWorkLabel(p);
    if (cached)
        return Promise.resolve(cached);
    if (pendingLabels.has(p))
        return pendingLabels.get(p);
    const root = globalThis.WORK || globalThis.top?.WORK || null;
    const getter = root?.get_item;
    if (typeof getter !== 'function')
        return Promise.resolve(fallbackWorkLabel(p));
    const req = Promise.resolve()
        .then(() => getter.call(root, p, 'info'))
        .then(item => {
            if (Array.isArray(item))
                item = item[item.length - 1];
            const label = humanLabelFromItem(item, p) || fallbackWorkLabel(p);
            labelCache.set(p, label);
            return label;
        })
        .catch(() => fallbackWorkLabel(p))
        .finally(() => pendingLabels.delete(p));
    pendingLabels.set(p, req);
    return req;
}

export function isTechnicalWorkLabel(label, path) {
    const l = String(label || '').trim();
    if (!l)
        return true;
    const p = String(path || '').trim();
    const clean = cleanWorkFilePath(p);
    if (l === p || l === p.replace(/^\/+/, '') || l === clean || l === clean.replace(/^\/+/, ''))
        return true;
    if (l === fallbackWorkLabel(p))
        return true;
    if (l.startsWith('/') || l.includes('/~/handlers/'))
        return true;
    try {
        const dec = decodeURI(p);
        if (l === dec || l === dec.replace(/^\/+/, ''))
            return true;
    }
    catch { /* ignore */ }
    return false;
}

function asDomRoot(root) {
    if (!root)
        return null;
    if (typeof root.querySelectorAll === 'function')
        return root;
    if (typeof root.$ === 'function') {
        for (const sel of ['div', '.markdown-body', '']) {
            try {
                const el = sel ? root.$(sel) : null;
                if (el && typeof el.querySelectorAll === 'function')
                    return el;
            }
            catch { /* ignore */ }
        }
    }
    try {
        if (root.shadowRoot && typeof root.shadowRoot.querySelectorAll === 'function')
            return root.shadowRoot;
    }
    catch { /* closed shadow root */ }
    return null;
}

function rememberAnchor(path, anchor) {
    let set = anchorsByPath.get(path);
    if (!set) {
        set = new Set();
        anchorsByPath.set(path, set);
    }
    set.add(anchor);
    anchorState.set(anchor, { path });
}

function applyLinkLabel(anchor, path, label) {
    if (!anchor || !label)
        return;
    const current = String(anchor.textContent || '').trim();
    if (!isTechnicalWorkLabel(current, path))
        return;
    anchor.textContent = label;
    anchorState.set(anchor, { path, resolved: label });
}

function updateAnchorsForPath(path, label) {
    const set = anchorsByPath.get(path);
    if (!set)
        return;
    for (const anchor of [...set]) {
        if (!anchor || (anchor.isConnected === false)) {
            set.delete(anchor);
            continue;
        }
        applyLinkLabel(anchor, path, label);
    }
    if (!set.size)
        anchorsByPath.delete(path);
}

/**
 * Декорировать WORK-ссылки в DOM: каноничный href остаётся, техническая подпись
 * (путь, старая ссылка на путь, голый путь) заменяется человекочитаемым label из кэша,
 * а при отсутствии в кэше — после асинхронного info().
 */
export function enhanceWorkLinks(root) {
    const dom = asDomRoot(root);
    if (!dom || typeof dom.querySelectorAll !== 'function')
        return dom;
    let anchors;
    try { anchors = dom.querySelectorAll('a[href]'); } catch { return dom; }
    for (const anchor of anchors) {
        const href = anchor.getAttribute?.('href') || '';
        const target = parseWorkLinkHref(href);
        if (!target)
            continue;
        const path = cleanWorkFilePath(target.path) || target.path;
        const canonicalHref = workHref(target.path, target.view);
        if (href !== canonicalHref)
            anchor.setAttribute('href', canonicalHref);
        anchor.dataset && (anchor.dataset.workPath = path);
        if (target.view && anchor.dataset)
            anchor.dataset.workView = target.view;
        try { anchor.classList?.add('work-link'); } catch { /* ignore */ }
        if (!anchor.getAttribute('title'))
            anchor.setAttribute('title', target.path);
        const current = String(anchor.textContent || '').trim();
        if (!isTechnicalWorkLabel(current, target.path))
            continue;
        const cached = cachedWorkLabel(path);
        if (cached) {
            applyLinkLabel(anchor, path, cached);
            continue;
        }
        rememberAnchor(path, anchor);
        resolveWorkLabel(path).then(label => updateAnchorsForPath(path, label)).catch(() => {});
    }
    return dom;
}

/* ── Исправление markdown-ссылок в старых документах ─────────────────────── */

export function mdBaseDir(path = '') {
    if (!path || typeof path !== 'string')
        return '';
    let p = path.replace(/\\/g, '/').replace(/\/+$/, '');
    const last = p.split('/').pop() || '';
    if (last.includes('.'))
        p = p.replace(/\/[^/]+$/, '') || '';
    return p;
}

export function normalizeWorkPath(path = '') {
    const parts = [];
    for (const seg of String(path || '').replace(/\\/g, '/').split('/')) {
        if (!seg || seg === '.')
            continue;
        if (seg === '..') {
            parts.pop();
            continue;
        }
        parts.push(seg);
    }
    return '/' + parts.join('/');
}

export function isWorkPathLike(text) {
    if (!text || typeof text !== 'string')
        return false;
    if (/\s/.test(text) || text.length < 3)
        return false;
    if (/^(https?:|mailto:|data:)/i.test(text))
        return false;
    if (/[<>{}]|→/.test(text))
        return false;
    if (/\b(TIME|USER|YYYY|MM|DD)\b/.test(text))
        return false;
    const t = text.replace(/^\//, '');
    if (t.startsWith('.') || t.startsWith('~/') || t.startsWith('~'))
        return false;
    if (t.startsWith('$') && t.includes('/'))
        return true;
    const first = t.split('/')[0];
    return t.includes('/') && LOWER_ROOTS.has(first.toLowerCase());
}

export function toWorkFormHref(href, baseDir = '') {
    if (!href || typeof href !== 'string')
        return null;
    const raw = href.trim();
    if (/^(https?:|mailto:|data:)/i.test(raw))
        return null;
    if (raw.startsWith('#'))
        return null;
    if (raw.includes('/~/'))
        return null;
    if (/[<>{}]|→/.test(raw))
        return null;
    if (/\b(TIME|USER|YYYY|MM|DD)\b/.test(raw))
        return null;
    const noHash = raw.split('#')[0];
    const qIdx = noHash.indexOf('?');
    const rawPath = qIdx >= 0 ? noHash.slice(0, qIdx) : noHash;
    const view = qIdx >= 0
        ? String(new URLSearchParams(noHash.slice(qIdx + 1)).get('view') || '').trim().replace(/^\/+|\/+$/g, '')
        : '';
    let path = decodeURI(rawPath).replace(/\\/g, '/');
    if (!path)
        return null;
    if (path.startsWith('.') && !path.startsWith('./') && !path.startsWith('../'))
        return null;
    if (path.startsWith('/.'))
        return null;
    if (!path.startsWith('/')) {
        const base = (baseDir || '').replace(/\\/g, '/').replace(/\/+$/, '');
        path = normalizeWorkPath((base ? base + '/' : '/') + path);
    }
    else {
        path = normalizeWorkPath(path);
    }
    if (path === '/' || path.startsWith('/.'))
        return null;
    return workHref(path, view);
}

export function fixWorkMdLinks(md, basePath = '') {
    if (!md || typeof md !== 'string')
        return md;
    const baseDir = mdBaseDir(basePath);
    const parts = md.split(/(```[\s\S]*?```|~~~[\s\S]*?~~~)/);
    return parts.map((part, i) => {
        if (i % 2 === 1)
            return part;
        let text = part.replace(/\[([^\]]*)\]\(([^)]+)\)/g, (match, label, href) => {
            const url = toWorkFormHref(href.trim(), baseDir);
            return url ? `[${label}](${url})` : match;
        });
        text = text.replace(/`([^`\n]+)`/g, (match, code, offset) => {
            const before = text[offset - 1];
            const after = text.slice(offset + match.length, offset + match.length + 2);
            if (before === '[' && after === '](')
                return match;
            if (!isWorkPathLike(code))
                return match;
            const url = toWorkFormHref(code, baseDir);
            return url ? `[${code}](${url})` : match;
        });
        return text;
    }).join('');
}

export function fixMdHistoryLinks(md, labelOf = null) {
    if (!md || typeof md !== 'string')
        return md;
    return md.replace(/\[([^\]]*)\]\((.+?\/~\/[^)]+)\)/g, (match, _text, url) => {
        try {
            const path = decodeURI(url).split('/~/')[0];
            if (!path.includes('/history/'))
                return match;
            const label = typeof labelOf === 'function'
                ? labelOf(path)
                : globalThis.CORE?.$file?.historyEntryLabel?.(path);
            return label ? `[${label}](${url})` : match;
        }
        catch {
            return match;
        }
    });
}

/** Очистить кэш подписей (тесты/смена сессии). */
export function clearWorkLinkCaches() {
    labelCache.clear();
    pendingLabels.clear();
    anchorsByPath.clear();
}

// Глобальный хук для oda-markdown-viewer: после отрисовки markdown обновляет подписи WORK-ссылок.
if (typeof globalThis !== 'undefined') {
    globalThis.WORK_ENHANCE_WORK_LINKS = enhanceWorkLinks;
    globalThis.WORK_LINKS = {
        workHref,
        parseWorkHref,
        parseWorkLinkHref,
        pathOfWorkHref,
        isWorkPath,
        cleanWorkFilePath,
        resolveWorkLabel,
        cachedWorkLabel,
        enhanceWorkLinks,
        linkifyWork,
    };
}
