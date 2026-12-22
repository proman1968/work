/**
 * Автоматическая подпись документов, созданных ИИ-агентом WORK:
 * «Подготовлено в WORK · ДД.ММ.ГГГГ ЧЧ:ММ · Проект / Роль · Пользователь · ИИ: Модель».
 * Контекст берётся из ctx инструмента (сессия, место задачи, модель); пустые сегменты пропускаются.
 */
export const DOC_SIG_START = '<!-- work-doc-signature:start -->';
export const DOC_SIG_END = '<!-- work-doc-signature:end -->';

const SIGN_RE = new RegExp(`\\r?\\n*${DOC_SIG_START}[\\s\\S]*?${DOC_SIG_END}\\r?\\n*`, 'g');

function pad2(n) {
    return String(n).padStart(2, '0');
}

/** Локальная отметка времени: 22.12.2026 13:09. */
export function docStamp(now = new Date()) {
    const d = now instanceof Date ? now : new Date(now);
    if (Number.isNaN(d.getTime()))
        return '';
    return `${pad2(d.getDate())}.${pad2(d.getMonth() + 1)}.${d.getFullYear()} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function escDocHtml(s) {
    return String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

function labelOfNode(node) {
    if (!node)
        return '';
    if (typeof node === 'string') {
        const s = node.trim();
        return s && !s.startsWith('/') ? s : '';
    }
    const d = node.DATA || {};
    const l = d.label ?? node.label ?? node.title ?? '';
    if (l && !String(l).trim().startsWith('/'))
        return String(l).trim();
    const id = String(node.id ?? '').trim();
    return id && !id.startsWith('$') && !id.includes('/') ? id : '';
}

async function getWorkNode(workPath) {
    try {
        const raw = await globalThis.WORK?.get_item?.(workPath);
        return Array.isArray(raw) ? raw.at(-1) : raw;
    }
    catch {
        return null;
    }
}

/** Человекочитаемый контекст «Проект / Роль» (без сырых WORK-путей). */
async function contextLabelOf(ctx = {}) {
    const place = ctx?.place;
    if (!place)
        return '';
    const placePath = String(place.path || (typeof place === 'string' ? place : '') || '');
    const segs = placePath.split('/').filter(Boolean);
    let projectPath = '';
    if (String(segs[0] || '').toLowerCase() === 'projects' && segs[1])
        projectPath = '/' + segs[0] + '/' + segs[1];
    let projectLabel = '';
    let roleLabel = '';
    if (projectPath) {
        if (place?.DATA?.isProject === true)
            projectLabel = labelOfNode(place);
        else {
            for (let p = place?.$parent; p; p = p.$parent) {
                if (p?.DATA?.isProject === true) {
                    projectLabel = labelOfNode(p);
                    break;
                }
            }
        }
        if (!projectLabel) {
            const proj = await getWorkNode(projectPath);
            projectLabel = labelOfNode(proj) || segs[1];
        }
        if (place?.DATA?.isRole === true)
            roleLabel = labelOfNode(place);
        else if (placePath !== projectPath) {
            const own = labelOfNode(place);
            if (own && own !== projectLabel)
                roleLabel = own;
        }
    }
    else if (place?.DATA?.isRole === true) {
        roleLabel = labelOfNode(place);
        for (let p = place?.$parent; p; p = p.$parent) {
            if (p?.DATA?.isProject === true) {
                projectLabel = labelOfNode(p);
                break;
            }
        }
    }
    else if (place && !place?.DATA?.isUser && !place?.DATA?.usersContainer && !place?.DATA?.isServer) {
        const own = labelOfNode(place);
        const top = String(segs[0] || '').toLowerCase();
        if (own && !['users', 'plugins', 'models', 'projects'].includes(top))
            roleLabel = own;
    }
    return [projectLabel, roleLabel].filter((v, i, a) => v && a.indexOf(v) === i).join(' / ');
}

/** Имя пользователя из сессии (ФИО из /USERS или uid как запасной вариант). */
async function userLabelOf(ctx = {}) {
    const session = ctx?.session || {};
    const uid = String(session.uid || session.principal?.id || '').trim();
    if (!uid)
        return '';
    try {
        const user = await globalThis.WORK?.get_$user?.(uid);
        const label = labelOfNode(Array.isArray(user) ? user.at(-1) : user);
        if (label)
            return label;
    }
    catch { /* ignore */ }
    const usersRel = String(globalThis.WORK?.DATA?.users || 'USERS').replace(/^\/+/, '');
    const node = await getWorkNode('/' + usersRel + '/' + uid);
    return labelOfNode(node) || uid;
}

/** Название ИИ-модели/агента (без пути /MODELS/...). */
export function docModelLabel(ctx = {}) {
    const raw = String(ctx?.llm?.used || ctx?.llm?.name || ctx?.model || '').trim();
    if (!raw)
        return '';
    return raw.split('/').filter(Boolean).pop() || raw;
}

/** Собрать строку подписи документа. */
export async function buildDocSignature(ctx = {}, { now = new Date() } = {}) {
    const parts = ['Подготовлено в WORK'];
    const stamp = docStamp(now);
    if (stamp)
        parts.push(stamp);
    const context = await contextLabelOf(ctx).catch(() => '');
    if (context)
        parts.push(context);
    const user = await userLabelOf(ctx).catch(() => '');
    if (user)
        parts.push(user);
    const model = docModelLabel(ctx);
    if (model)
        parts.push('ИИ: ' + model);
    return parts.join(' · ');
}

/** Убрать ранее добавленную подпись (для перезаписи/повторного подписания). */
export function stripDocSignature(text) {
    return String(text ?? '').replace(SIGN_RE, '').replace(/\s+$/, '');
}

/** Нужно ли автоматически подписывать текстовый файл (не код, не системный readme/ai/конфиг). */
export function isSignableDocPath(workPath) {
    const p = String(workPath || '').replace(/\\/g, '/');
    const segs = p.split('/').filter(Boolean);
    const leaf = String(segs[segs.length - 1] || '').toLowerCase();
    const dot = leaf.lastIndexOf('.');
    const ext = dot > 0 ? leaf.slice(dot + 1) : '';
    if (!['md', 'markdown', 'html', 'htm'].includes(ext))
        return false;
    const lower = segs.map(s => s.toLowerCase());
    const skipSegs = new Set(['sources', 'oda', 'ai', '#system', '.git', 'node_modules', 'handlers', 'methods', 'triggers', 'hooks', 'plugins', 'modules']);
    if (lower.some(s => skipSegs.has(s)))
        return false;
    if (lower.some(s => s === '$' + 'server'))
        return false;
    if (['readme', 'agents', 'claude'].includes(leaf.replace(/\.(md|markdown)$/i, '')))
        return false;
    return true;
}

/** Есть ли у вызова инструмента контекст реального запуска агента (сессия/модель) для автоподписи. */
export function hasAgentDocContext(ctx) {
    return Boolean(ctx?.session?.uid || ctx?.session?.principal?.id || ctx?.llm);
}

/** Шаблон render_doc может явно запретить подпись: work-signature: false. */
export function templateDisablesSignature(text) {
    return /work-signature\s*:\s*false/i.test(String(text || ''));
}

/** Подписать текст .md/.html/.htm (видимый блок в конце; повторный вызов заменяет старую подпись). */
export function signDocumentText(content, signature, workPath = '') {
    const sig = String(signature || '').trim();
    let text = String(content ?? '');
    const clean = stripDocSignature(text);
    if (!sig)
        return clean;
    const p = String(workPath || '').toLowerCase();
    const isHtml = /\.html?$/.test(p);
    if (isHtml) {
        const block = `\n${DOC_SIG_START}\n<footer class="work-doc-signature" style="margin-top:24px;padding-top:8px;border-top:1px solid #d0d7de;font:12px/1.4 system-ui,-apple-system,'Segoe UI',Arial,sans-serif;color:#57606a;">${escDocHtml(sig)}</footer>\n${DOC_SIG_END}\n`;
        const idx = clean.toLowerCase().lastIndexOf('</body>');
        if (idx >= 0)
            return clean.slice(0, idx) + block + clean.slice(idx);
        return clean + block;
    }
    const mdSig = sig.replace(/([_*`])/g, '\\$1');
    const block = `\n\n${DOC_SIG_START}\n---\n\n_${mdSig}_\n${DOC_SIG_END}\n`;
    return clean + block;
}

/** Вставить печатный подвал (повторяется на каждой странице PDF) и убрать старую подпись из тела. */
export function withPdfSignature(html, signature) {
    const sig = String(signature || '').trim();
    let text = stripDocSignature(String(html ?? ''));
    if (!sig)
        return text;
    const style = '<style data-work-pdf-signature>'
        + '@media print{@page{margin-bottom:16mm} body{margin-bottom:14mm !important}}'
        + '.work-pdf-signature{position:fixed;left:0;right:0;bottom:0;border-top:1px solid #d0d7de;padding-top:4px;'
        + "font:8pt/1.3 Arial,'Segoe UI',sans-serif;color:#57606a;text-align:right;background:#fff;z-index:99999}"
        + '</style>';
    const block = `\n${style}\n${DOC_SIG_START}\n<div class="work-pdf-signature">${escDocHtml(sig)}</div>\n${DOC_SIG_END}\n`;
    const idx = text.toLowerCase().lastIndexOf('</body>');
    if (idx >= 0)
        return text.slice(0, idx) + block + text.slice(idx);
    return text + block;
}

/** Добавить компактную подпись в нижнюю часть каждого слайда презентации (PPTX/PDF). */
export function addSlideSignature(pptxData, signature) {
    const sig = String(signature || '').trim();
    if (!sig || !pptxData || !Array.isArray(pptxData.slides))
        return pptxData;
    const w = Number(pptxData.slideWidth) || 960;
    const h = Number(pptxData.slideHeight) || 540;
    for (const slide of pptxData.slides) {
        if (!slide || typeof slide !== 'object')
            continue;
        if (!Array.isArray(slide.elements))
            slide.elements = [];
        const existing = slide.elements.findIndex(e => e?.id === 'work_signature');
        const el = {
            id: 'work_signature',
            type: 'text',
            x: 40,
            y: h - 30,
            w: Math.max(200, w - 80),
            h: 16,
            text: sig,
            fontSize: 9,
            bold: false,
            italic: false,
            align: 'right',
            color: '#64748b',
            fill: 'transparent',
        };
        if (existing >= 0)
            slide.elements[existing] = el;
        else
            slide.elements.push(el);
    }
    return pptxData;
}

/** HTML-абзац подписи для видимого низа документа .docx. */
export function docxSignatureParagraph(signature) {
    const sig = String(signature || '').trim();
    if (!sig)
        return '';
    return `<p style="margin-top:18px;padding-top:6px;border-top:1px solid #d0d7de;font-size:9pt;color:#57606a;">${escDocHtml(sig)}</p>`;
}
