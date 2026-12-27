/**
 * Проекции ленты для доков и контекста (чистые функции, без DOM):
 *   collectDocs(items)  — файлы (записанные/изменённые/картинки/навыки,
 *                          вложения через call → save_files) и отчёты субагентов.
 *                          Реплики агента доками не становятся: они уже видны в чате.
 *   computeStats(body)  — статистика сессии для вкладки «Контекст».
 *   stableDocs(prev, list) — та же выборка без промаргивания: объекты доков переиспользуются,
 *                          ссылка на массив сохраняется, пока набор ключей не изменился.
 *   activityOf(...) — чем занят агент прямо сейчас (для строки состояния вместо «Работаю…»).
 */
import { toolMeta, toolTarget, attachmentName, extOf, fileUrl } from './util.js';

/** Тишина дольше — считаем зависшим ожиданием. */
export const ACTIVITY_STALL_S = 120;
let callSnapshots;
let snapshotName;
try {
    // Абсолютный WORK-путь: работает и из прямого пути файла, и из ~ наследника задачи.
    ({ callSnapshots, snapshotName } = await import('/sources/modules/agent/util.js'));
}
catch {
    // Локальные тесты/старые маршруты без абсолютных WORK-путей.
    ({ callSnapshots, snapshotName } = await import('../../../../../../../../../../sources/modules/agent/util.js'));
}

const FILE_TOOLS = { write: 'carbon:document-add', append: 'carbon:document-add', edit: 'carbon:edit', write_table: 'carbon:table', generate_image: 'carbon:image', save_skill: 'carbon:skill-level' };

/** Иконка дока: mediaKind из info()/метаданных типа, иначе по расширению для офисных/страничных типов. */
function extIcon(snapshot, mediaKind = '') {
    const kind = String(mediaKind || '').toLowerCase();
    if (kind === 'video')
        return 'carbon:video';
    if (kind === 'image')
        return 'carbon:image';
    const ext = String(snapshot || '').split('.').pop().toLowerCase();
    if (ext === 'pdf')
        return 'carbon:document-pdf';
    if (['xlsx', 'xls', 'csv'].includes(ext))
        return 'carbon:table';
    if (['html', 'htm'].includes(ext))
        return 'carbon:application-web';
    return 'carbon:document';
}
function basename(p) {
    return String(p || '').split('/').pop() || String(p || '');
}

function plainTitle(text, max = 48) {
    const s = String(text || '');
    const h = s.match(/^\s{0,3}#{1,4}\s+(.+)$/m);
    let t = (h ? h[1] : s.split('\n').find(l => l.trim()) || '').replace(/[*_`#>\[\]]/g, '').replace(/\(http[^)]*\)/g, '').trim();
    if (t.length > max)
        t = t.slice(0, max - 1) + '…';
    return t || 'Документ';
}

export function collectDocs(items, published) {
    const docs = [];
    const byKey = new Map();
    const pub = new Set(Array.isArray(published) ? published : []);
    const put = d => {
        const prev = byKey.get(d.key);
        if (prev) {
            Object.assign(prev, d);
            return;
        }
        byKey.set(d.key, d);
        docs.push(d);
    };
    const walkFiles = (list, nested) => {
        for (const it of list || []) {
            if (it?.type !== 'assistant')
                continue;
            for (const t of it.tools || []) {
                if (FILE_TOOLS[t.name] && t.status === 'ok' && t.path) {
                    const snapshot = t.snapshot;
                    put({ key: 'file:' + (snapshot || t.id), kind: snapshot ? 'file' : 'text',
                        ...(snapshot ? { path: snapshot } : { text: 'Снимок этой версии не сохранён в задаче.' }),
                        title: basename(t.path), icon: FILE_TOOLS[t.name], time: it.time, source: t.id,
                        ...(snapshot && pub.has(snapshot) ? { published: true } : {}) });
                }
                // универсальное правило: любой инструмент со снимком — файл в WORK
                if (t?.status === 'ok' && t.snapshot && !FILE_TOOLS[t.name] && t.name !== 'call') {
                    const snap = t.snapshot;
                    if (!byKey.has('file:' + snap))
                        put({ key: 'file:' + snap, kind: 'file', path: snap,
                            title: snapshotName(snap), icon: extIcon(snap, t.mediaKind), time: it.time, source: t.id,
                            ...(pub.has(snap) ? { published: true } : {}) });
                }
                // вложения, сохранённые через call → save_files (путь — только в includes результата)
                if (t?.status === 'ok' && t?.name === 'call') {
                    for (const snapshot of callSnapshots(t)) {
                        put({ key: 'file:' + snapshot, kind: 'file', path: snapshot,
                            title: snapshotName(snapshot), icon: extIcon(snapshot), time: it.time, source: t.id,
                            ...(pub.has(snapshot) ? { published: true } : {}) });
                    }
                }
                if (t.name === 'task' && t.status === 'ok' && t.result && !nested)
                    put({ key: 'agent:' + t.id, kind: 'text', text: String(t.result), title: t.args?.description || plainTitle(t.result), icon: 'carbon:bot', time: it.time, source: t.id, subtitle: 'отчёт субагента ' + (t.agent || t.args?.agent || '') });
                if (Array.isArray(t.items))
                    walkFiles(t.items, true);
            }
        }
    };
    walkFiles(items, false);
    return docs;
}

/** Снимок …/.имя/history/ДЕНЬ/снимок → путь самого файла …/имя (иначе путь как есть). */
export function realPathOfSnapshot(p) {
    const s = String(p || '');
    const m = s.match(/^(.*)\/\.([^/]+)\/history\/[^/]+\/[^/]+$/);
    return m ? m[1] + '/' + m[2] : s;
}

/**
 * Все файлы задачи одним списком — для вкладки «Файлы» и карточки задачи в ленте чата:
 * вложения человека, файлы, созданные агентом (запись, правка, таблицы, картинки, PDF, документы по шаблону,
 * выгрузка из песочницы, call → save_files — в том числе у субагентов), опубликованные результаты.
 * Один файл — одна запись: показывается последняя версия (снимок), десять правок одной страницы — одна плитка.
 * @returns {Array<{key, real, path, title, ext, icon, time, source: 'user'|'agent', published?: boolean}>} по возрастанию времени
 */
export function taskFiles(items, published = []) {
    const byReal = new Map();
    const put = (real, f) => {
        if (!real || !f.path)
            return;
        const prev = byReal.get(real);
        if (prev && (prev.time || 0) > (f.time || 0)) {
            if (f.published)
                prev.published = true;
            return;
        }
        byReal.set(real, { ...prev, ...f, ...(f.published || prev?.published ? { published: true } : {}), key: 'f:' + real, real });
    };
    const pubs = (Array.isArray(published) ? published : []).filter(r => r?.snapshot);
    const isPublished = snapshot => pubs.some(r => r.snapshot === snapshot);
    const fileOf = (snapshot, real, time, title, source = 'agent', mediaKind = '') => ({
        path: snapshot, title: title || basename(real), ext: extOf(real) || extOf(snapshot), icon: extIcon(real, mediaKind), time, source,
        ...(mediaKind ? { mediaKind } : {}),
        ...(isPublished(snapshot) ? { published: true } : {}),
    });
    const walk = (list, nested) => {
        for (const it of list || []) {
            if (it?.type === 'user') {
                for (const a of it.attachments || []) {
                    const path = String(a?.path || (typeof a === 'string' ? a : ''));
                    put(realPathOfSnapshot(path), fileOf(path, realPathOfSnapshot(path), it.time, attachmentName(a), 'user', a?.mediaKind));
                }
                continue;
            }
            if (it?.type !== 'assistant')
                continue;
            for (const t of it.tools || []) {
                if (t?.status === 'ok') {
                    if (t.snapshot && t.name !== 'call') {
                        const real = t.path || realPathOfSnapshot(t.snapshot);
                        put(real, fileOf(t.snapshot, real, it.time, '', 'agent', t.mediaKind));
                    }
                    if (t.name === 'call')
                        for (const snapshot of callSnapshots(t))
                            put(realPathOfSnapshot(snapshot), fileOf(snapshot, realPathOfSnapshot(snapshot), it.time, snapshotName(snapshot)));
                }
                if (Array.isArray(t?.items))
                    walk(t.items, true);
            }
        }
    };
    walk(items, false);
    for (const r of pubs) {
        const real = realPathOfSnapshot(r.snapshot);
        put(real, fileOf(r.snapshot, real, Number(r.time) || 0, r.title || snapshotName(r.snapshot)));
    }
    return [...byReal.values()].sort((a, b) => (a.time || 0) - (b.time || 0));
}

const COMPUTER_TOOL = /^(computer_|sandbox_)/;

/**
 * Использовал ли агент встроенный веб-браузер (только реальные browser_* инструменты).
 * HTML-вызовы web_fetch не считаются браузером: страницу из них открывает пользователь по кнопке «Страница».
 * @returns {{ used: boolean, url: string }}
 */
export function browserUse(items) {
    let used = false;
    let url = '';
    const walk = list => {
        for (const it of list || []) {
            if (it?.type !== 'assistant')
                continue;
            for (const t of it.tools || []) {
                const n = String(t?.name || '');
                if (n.startsWith('browser_')) {
                    used = true;
                    const u = t?.browserUrl || t?.args?.url;
                    if (typeof u === 'string' && /^https?:\/\//i.test(u))
                        url = u;
                }
                if (Array.isArray(t?.items))
                    walk(t.items);
            }
        }
    };
    walk(items);
    return { used, url };
}

/**
 * Использовал ли агент компьютер (песочницу, экран) в этой задаче — независимо от того, жив ли он сейчас:
 * вкладка «Монитор» нужна и тогда, когда компьютер уже удалён (скриншоты и команды остаются в ленте).
 * @returns {{ used: boolean, name: string, commands: Array<{label, target, status, time}>, screens: Array<{url, label, time}> }}
 */
export function computerUse(items) {
    const out = { used: false, name: 'main', commands: [], screens: [] };
    const walk = list => {
        for (const it of list || []) {
            if (it?.type !== 'assistant')
                continue;
            for (const t of it.tools || []) {
                if (COMPUTER_TOOL.test(String(t?.name || ''))) {
                    out.used = true;
                    if (/^computer_/.test(t.name) && t.args?.name)
                        out.name = String(t.args.name).trim() || 'main';
                    out.commands.push({ label: toolMeta(t.name, t).label, target: toolTarget(t), status: t.status, time: it.time });
                    for (const s of t.images || [])
                        if (s?.url || s?.path)
                            out.screens.push({ url: s.url || fileUrl(s.path), label: s.label || 'экран', time: it.time });
                }
                if (Array.isArray(t?.items))
                    walk(t.items);
            }
        }
    };
    walk(items);
    return out;
}
/**
 * Стабилизация доков между обновлениями ленты: каждый _reload собирает новые объекты,
 * из-за чего вкладки и iframe/video пересоздаются и моргают. Переиспользуем прежние
 * объекты по key (поля обновляем на месте); ссылку на массив держим, пока набор не изменился.
 * @returns {{ docs: Array, changed: boolean }}
 */
export function stableDocs(prev, list) {
    const prevMap = new Map((prev || []).map(d => [d?.key, d]));
    const out = (list || []).map(d => {
        const cur = d?.key != null ? prevMap.get(d.key) : null;
        if (!cur)
            return d;
        for (const [k, v] of Object.entries(d)) {
            if (cur[k] !== v)
                cur[k] = v;
        }
        return cur;
    });
    const same = Array.isArray(prev) && prev.length === out.length && prev.every((d, i) => d === out[i]);
    return { docs: same ? prev : out, changed: !same };
}

/**
 * Формат строки активности во время генерации аргументов tool_call (напр. запись кода в файл).
 */
export function formatToolStreamActivity(t) {
    if (!t?.name)
        return 'Готовлю вызов инструмента…';
    const label = toolMeta(t.name, { status: 'running' })?.label || t.name;
    const target = String(t.target || '').trim();
    const chars = Number(t.chars) || 0;
    const size = chars >= 1024 ? ` (${(chars / 1024).toFixed(1)} КБ)` : (chars > 0 ? ` (${chars} симв.)` : '');
    return `${label}${target ? ': ' + target : ''}${size}…`;
}

/**
 * Чем занят агент: текст строки состояния. null — виден текст с кареткой или задача не running.
 */
export function activityOf({ status, items, streams, nowMs, lastDeltaMs } = {}) {
    if (status !== 'running')
        return null;
    const last = Array.isArray(items) ? items[items.length - 1] : null;
    const s = last && streams ? streams[last.id] : null;
    if (s?.tool && !last?.durationMs)
        return { kind: 'tool_stream', text: formatToolStreamActivity(s.tool) };
    if (String(s?.content || '').trim())
        return null;
    const tool = last?.tools?.find(t => t?.status === 'running' || t?.status === 'pending');
    if (tool)
        return { kind: 'tool', text: 'Выполняю: ' + (toolMeta(tool.name, tool)?.label || tool.name) + '…' };
    const now = Number(nowMs) || Date.now();
    const elapsed = Math.max(0, Math.round((now - (Number(lastDeltaMs) || now)) / 1000));
    const ago = elapsed > 5 ? ' ' + elapsed + ' с' : '';
    if (elapsed >= ACTIVITY_STALL_S)
        return { kind: 'stalled', text: 'Нет ответа уже ' + elapsed + ' с — если зависло, остановите (Esc) и напишите «продолжай»' };
    if (String(s?.reasoning || '').trim())
        return { kind: 'think', text: 'Думаю…' + ago };
    return { kind: 'wait', text: 'Жду ответ…' + ago };
}

function est(text) {
    return Math.ceil(String(text || '').length / 3.2);
}

function sumUsage(items, acc) {
    for (const it of items || []) {
        if (it?.type !== 'assistant')
            continue;
        acc.assistant++;
        const u = it.usage;
        if (u) {
            acc.input += Number(u.prompt) || 0;
            acc.output += Number(u.completion) || 0;
            acc.total += Number(u.total) || ((Number(u.prompt) || 0) + (Number(u.completion) || 0));
        }
        acc.reasoning += est(it.reasoning);
        for (const t of it.tools || []) {
            acc.calls++;
            if (t.status === 'error')
                acc.callErrors++;
            if (t.clipped)
                acc.clipped++;
            if (Array.isArray(t.items))
                sumUsage(t.items, acc);
        }
    }
}

/** Активная длительность одного элемента ленты (ход модели + листовые инструменты/вложенные ходы). */
export function itemWorkDuration(item) {
    if (!item || typeof item !== 'object')
        return 0;
    if (item.type !== 'assistant')
        return Math.max(0, Number(item.durationMs) || 0);
    let ms = Math.max(0, Number(item.durationMs) || 0);
    for (const t of item.tools || []) {
        if (!t)
            continue;
        if (Array.isArray(t.items) && t.items.length) {
            for (const sub of t.items)
                ms += itemWorkDuration(sub);
        }
        else {
            ms += Math.max(0, Number(t.durationMs) || 0);
        }
    }
    return ms;
}

/** Расчёт чистого активного времени сессии и текущего запуска (с фолбэком по durationMs для старых задач). */
export function computeWorkTiming(body, nowMs = Date.now(), isRunning = false) {
    const items = body?.items || [];
    let modelMs = 0;
    let toolsMs = 0;
    const walk = (list) => {
        for (const it of list || []) {
            if (!it || it.type !== 'assistant')
                continue;
            modelMs += Math.max(0, Number(it.durationMs) || 0);
            for (const t of it.tools || []) {
                if (!t)
                    continue;
                if (Array.isArray(t.items) && t.items.length)
                    walk(t.items);
                else
                    toolsMs += Math.max(0, Number(t.durationMs) || 0);
            }
        }
    };
    walk(items);
    const fallbackActiveMs = modelMs + toolsMs;
    let lastUserIdx = -1;
    for (let i = items.length - 1; i >= 0; i--) {
        if (items[i]?.type === 'user') {
            lastUserIdx = i;
            break;
        }
    }
    let lastRunFallbackMs = 0;
    for (let i = Math.max(0, lastUserIdx + 1); i < items.length; i++)
        lastRunFallbackMs += itemWorkDuration(items[i]);

    const t = body?.timing;
    if (t && typeof t === 'object' && t.activeMs != null) {
        const activeFlag = isRunning || body?.status === 'running';
        const startedAt = Number(t.startedAt) || 0;
        const liveDelta = (activeFlag && body?.status !== 'waiting' && startedAt > 0)
            ? Math.max(0, (Number(nowMs) || Date.now()) - startedAt)
            : 0;
        return {
            activeMs: Math.max(0, Number(t.activeMs) || 0) + liveDelta,
            runActiveMs: Math.max(0, Number(t.runActiveMs) || 0) + liveDelta,
            modelMs,
            toolsMs,
            isFallback: false,
        };
    }
    return {
        activeMs: fallbackActiveMs,
        runActiveMs: lastRunFallbackMs,
        modelMs,
        toolsMs,
        isFallback: true,
    };
}

/** Статистика сессии. model — путь модели; limit — из body.context (сервер) или modelLimit. */
export function computeStats(body, modelLimit = 0, nowMs = Date.now(), isRunning = false) {
    const items = body?.items || [];
    const live = items.filter(i => !i.compacted);
    const acc = { input: 0, output: 0, total: 0, reasoning: 0, calls: 0, callErrors: 0, clipped: 0, assistant: 0 };
    sumUsage(items, acc);
    const retriesRaw = body?.retries && typeof body.retries === 'object' ? body.retries : null;
    const retries = retriesRaw ? {
        count: Math.max(0, Number(retriesRaw.count) || 0),
        durationMs: Math.max(0, Number(retriesRaw.durationMs) || 0),
        input: Math.max(0, Number(retriesRaw.input) || 0),
        output: Math.max(0, Number(retriesRaw.output) || 0),
    } : null;
    const users = items.filter(i => i.type === 'user').length;
    const ctx = body?.context || {};
    const lastAssistant = [...items].reverse().find(i => i.type === 'assistant' && i.usage?.prompt);
    const limit = Number(ctx.limit) || Number(modelLimit) || 0;
    // состав контекста последнего хода: сервер знает system и схемы, диалог — оценка по ленте
    let userT = 0, replyT = 0, toolT = 0, summaryT = 0;
    for (const it of live) {
        if (it.type === 'user')
            userT += est(it.content);
        else if (it.type === 'summary')
            summaryT += est(it.content);
        else if (it.type === 'assistant') {
            replyT += est(it.content);
            for (const t of it.tools || [])
                toolT += est(JSON.stringify(t.args || {})) + est(t.result || t.error || '');
        }
    }
    const parts = [
        { id: 'system', label: 'System и контракт места', tokens: Number(ctx.system) || 0, color: 'var(--muted-color)' },
        { id: 'tools', label: 'Схемы инструментов', tokens: Number(ctx.tools) || 0, color: 'oklch(from var(--accent-color) l c calc(h + 60))' },
        { id: 'user', label: 'Сообщения пользователя', tokens: userT, color: 'var(--accent-color)' },
        { id: 'reply', label: 'Ответы агента', tokens: replyT, color: 'oklch(from var(--accent-color) calc(l + .15) c calc(h - 40))' },
        { id: 'calls', label: 'Вызовы инструментов', tokens: toolT, color: 'orange' },
        { id: 'summary', label: 'Сводка сжатия', tokens: summaryT, color: 'teal' },
    ].filter(p => p.tokens > 0);
    const estTotal = parts.reduce((s, p) => s + p.tokens, 0) || 1;
    const used = Number(lastAssistant?.usage?.prompt) || estTotal;
    for (const p of parts)
        p.pct = Math.round(p.tokens / estTotal * 100);
    const times = items.map(i => Number(i.time) || 0).filter(Boolean);
    const lastItem = items[items.length - 1];
    const workTiming = computeWorkTiming(body, nowMs, isRunning);
    return {
        title: body?.title || body?.name || 'Задача',
        model: String(body?.model || ''),
        modelName: String(body?.model || '').split('/').pop() || '—',
        provider: String(body?.model || '').split('/')[2] || '—',
        limit,
        used,
        pct: limit ? Math.min(100, Math.round(used / limit * 100)) : 0,
        total: acc.total + (retries ? retries.input + retries.output : 0),
        input: acc.input + (retries ? retries.input : 0),
        output: acc.output + (retries ? retries.output : 0),
        reasoning: acc.reasoning,
        users,
        assistant: acc.assistant,
        calls: acc.calls,
        callErrors: acc.callErrors,
        clipped: acc.clipped,
        retries,
        items: items.length,
        compacted: items.filter(i => i.compacted).length,
        created: Number(body?.created) || Number(body?.time) || (times.length ? Math.min(...times) : 0),
        updated: Number(body?.updated) || (lastItem ? (Number(lastItem.time) || 0) + (Number(lastItem.durationMs) || 0) : 0),
        activeMs: workTiming.activeMs,
        runActiveMs: workTiming.runActiveMs,
        modelMs: workTiming.modelMs,
        toolsMs: workTiming.toolsMs,
        timingFallback: workTiming.isFallback,
        parts,
    };
}

export function fmtNum(n) {
    return (Number(n) || 0).toLocaleString('ru-RU');
}

export function fmtDate(ms) {
    const t = Number(ms) || 0;
    if (!t)
        return '—';
    try {
        return new Date(t).toLocaleString('ru-RU', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
    }
    catch {
        return '—';
    }
}
