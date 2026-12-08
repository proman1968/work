/**
 * Быстрый подбор похожих прошлых задач текущей точки при старте новой задачи.
 * Работает только по уже открытому индексу (без запуска ONNX-воркера на холодном старте)
 * и с жёстким таймаутом, чтобы никогда не задерживать ответ агента.
 */
import * as store from '../rag/store.js';

const MAX_ITEMS = 5;
const MAX_BLOCK_CHARS = 1500;
const TIMEOUT_MS = 150;

function fmtDay(ms) {
    const n = Number(ms);
    if (!Number.isFinite(n) || n <= 0)
        return '';
    try {
        return new Date(n).toISOString().slice(0, 10);
    }
    catch {
        return '';
    }
}

function snippetOf(text) {
    const cleaned = String(text || '')
        .replace(/^Задача(?:\s*\([^)]*\))?:\s*[^\n]*\n?/i, '')
        .replace(/^Статус:\s*[^\n]*\n?/i, '')
        .replace(/\s+/g, ' ')
        .trim();
    if (cleaned.length <= 140)
        return cleaned;
    return cleaned.slice(0, 139).trimEnd() + '…';
}

function withTimeout(promise, ms) {
    let timer;
    return Promise.race([
        promise,
        new Promise(resolve => {
            timer = setTimeout(() => resolve(null), ms);
            timer.unref?.();
        }),
    ]).finally(() => clearTimeout(timer));
}

/**
 * Подобрать до 5 похожих прошлых .task в текущей точке (rings: 0).
 * @param {object} opts
 * @returns {Promise<string>}
 */
export async function findSimilarPastTasksBlock({ place, session, role, query, currentTaskPath, searchFn } = {}) {
    const q = String(query || '').trim();
    if (!place || q.length < 6)
        return '';

    let runSearch = searchFn;
    if (!runSearch) {
        const rag = globalThis.WORK_RAG;
        if (!rag || typeof rag.search !== 'function')
            return '';
        if (!store.isOpen()) {
            const opened = await store.open().catch(() => null);
            if (!opened)
                return '';
        }
        if (!store.hasKind('task'))
            return '';
        runSearch = rag.search;
    }

    const res = await withTimeout(
        runSearch(place, {
            prompt: q.slice(0, 500),
            k: 8,
            kinds: 'task',
            rings: 0,
            includeCabinet: false,
            fastOnly: true,
            minSim: 0.35,
            contextPoint: place.path,
            session,
            role,
            excludePaths: currentTaskPath ? [currentTaskPath] : undefined,
        }).catch(() => null),
        TIMEOUT_MS,
    );

    const rows = Array.isArray(res?.results) ? res.results : [];
    if (!rows.length)
        return '';

    const unique = [];
    const seen = new Set();
    for (const r of rows) {
        if (!r?.path || seen.has(r.path))
            continue;
        if (currentTaskPath && (r.path === currentTaskPath || r.source === currentTaskPath))
            continue;
        seen.add(r.path);
        unique.push(r);
    }
    if (!unique.length)
        return '';

    // Приоритет завершённым задачам; error/stopped показываем только если завершённых мало
    const okRows = unique.filter(r => r.status !== 'error' && r.status !== 'stopped');
    const badRows = unique.filter(r => r.status === 'error' || r.status === 'stopped');
    const picked = [...okRows, ...badRows].slice(0, MAX_ITEMS);

    const lines = ['# Похожие прошлые задачи в этой точке (опыт — изучи через `read` / `ls`)'];
    let total = lines[0].length;
    for (const r of picked) {
        const day = fmtDay(r.time);
        const title = String(r.title || r.path.split('/').pop() || 'Задача').replace(/\s+/g, ' ').trim();
        const st = r.status === 'error' || r.status === 'stopped' ? ` [статус: ${r.status}]` : '';
        const snip = snippetOf(r.text);
        const line = `- ${day ? day + ' · ' : ''}«${title}»${st} — \`${r.path}\`${snip ? ': ' + snip : ''}`;
        if (total + line.length + 1 > MAX_BLOCK_CHARS)
            break;
        lines.push(line);
        total += line.length + 1;
    }
    return lines.length > 1 ? lines.join('\n') : '';
}
