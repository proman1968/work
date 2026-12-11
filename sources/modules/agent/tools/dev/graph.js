// @ts-check
/**
 * Инструмент разработчика (граф знаний кода): dev_graph — быстрая readonly-навигация
 * по предварительно собранному AST-графу кода WORK (`graphify-out/graph.json`).
 *
 * Арена: только `work` (корень репозитория WORK) и только корневому BOSS/ADMIN
 * (как `git_*`, `lsp_*`, `run_checks`). Работает на чистом JS без Python, shell,
 * MCP и taint-заражения; при отсутствии `graph.json` мягко подсказывает продолжать
 * обычными `grep`/`glob`/`lsp_*`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { isAdmin } from '../../system.js';
import { clip } from '../../util.js';

const OUT_MAX = 24_000;
const DEFAULT_DEPTH = 2;
const MAX_DEPTH = 4;
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;
const MAX_PATH_DEPTH = 6;
const GIT_STATUS_TTL_MS = 5_000;

const PRIORITY_RELATIONS = new Set([
    'calls',
    'imports',
    'imports_from',
    're_exports',
    'inherits',
    'method',
    'indirect_call',
    'dynamic_import',
    'references',
]);

const STOP_WORDS = new Set([
    'как', 'что', 'где', 'кто', 'куда', 'откуда', 'почему', 'зачем', 'какой', 'какие',
    'или', 'для', 'при', 'без', 'под', 'над', 'через', 'после', 'перед', 'если', 'то',
    'все', 'всё', 'вся', 'это', 'этот', 'эта', 'эти', 'того', 'том', 'при', 'надо',
    'нужно', 'можно', 'the', 'and', 'for', 'with', 'from', 'that', 'this', 'how',
    'what', 'where', 'when', 'which', 'who', 'why', 'into', 'about', 'work',
]);

/** Кэш индекса по (filePath, mtimeMs, size). */
let graphCache = null;
/** Кэш проверки свежести git HEAD. */
let gitFreshCache = null;

/** Сбросить кэш графа (для тестов). */
export function resetGraphCache() {
    graphCache = null;
    gitFreshCache = null;
}

/** Разбить текст/идентификатор/путь на нормализованные поисковые токены (включая целые идентификаторы и их camelCase-части). */
export function tokenizeQuery(text) {
    const raw = String(text ?? '').trim();
    if (!raw)
        return [];
    const out = [];
    const seen = new Set();
    const add = tok => {
        const clean = tok.trim().toLowerCase();
        if (clean.length < 2 || STOP_WORDS.has(clean) || seen.has(clean))
            return;
        seen.add(clean);
        out.push(clean);
    };
    // 1. Цельные слова/идентификаторы (для точного совпадения имён функций/классов)
    for (const part of raw.replace(/[^\p{L}\p{N}_$./-]+/gu, ' ').split(/[\s/._-]+/))
        add(part);
    // 2. Части camelCase / PascalCase
    const split = raw
        .replace(/([a-zа-яё0-9])([A-ZА-ЯЁ])/g, '$1 $2')
        .replace(/[^\p{L}\p{N}_$./-]+/gu, ' ');
    for (const part of split.split(/[\s/._-]+/))
        add(part);
    return out;
}

function normKey(s) {
    return String(s ?? '').toLowerCase().replace(/[^a-z0-9а-яё_$]+/gi, '');
}

/** Загрузить и проиндексировать `graphify-out/graph.json` (с кэшем по mtime+size). */
export function loadGraphIndex(workRoot = process.cwd()) {
    const filePath = path.join(workRoot, 'graphify-out', 'graph.json');
    if (!fs.existsSync(filePath))
        return null;
    const st = fs.statSync(filePath);
    if (graphCache && graphCache.filePath === filePath && graphCache.mtimeMs === st.mtimeMs && graphCache.size === st.size)
        return graphCache.index;

    const raw = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
    const nodes = Array.isArray(raw?.nodes) ? raw.nodes : [];
    const links = Array.isArray(raw?.links) ? raw.links : (Array.isArray(raw?.edges) ? raw.edges : []);

    const nodesById = new Map();
    const nodesByNormLabel = new Map();
    const nodesByFile = new Map();
    const adjOut = new Map();
    const adjIn = new Map();
    const relationStats = new Map();
    const topDirStats = new Map();

    for (const n of nodes) {
        if (!n?.id)
            continue;
        nodesById.set(n.id, n);
        adjOut.set(n.id, []);
        adjIn.set(n.id, []);

        const nl = normKey(n.norm_label || n.label || n.id);
        if (nl) {
            let list = nodesByNormLabel.get(nl);
            if (!list) {
                list = [];
                nodesByNormLabel.set(nl, list);
            }
            list.push(n);
        }

        const sf = String(n.source_file || '').replace(/\\/g, '/');
        if (sf) {
            let fl = nodesByFile.get(sf);
            if (!fl) {
                fl = [];
                nodesByFile.set(sf, fl);
            }
            fl.push(n);
            const top = sf.split('/')[0] || '(root)';
            topDirStats.set(top, (topDirStats.get(top) || 0) + 1);
        }
    }

    let edgeCount = 0;
    for (const e of links) {
        const src = typeof e?.source === 'object' ? e.source?.id : e?.source;
        const dst = typeof e?.target === 'object' ? e.target?.id : e?.target;
        if (!src || !dst || !nodesById.has(src) || !nodesById.has(dst))
            continue;
        const rel = String(e.relation || 'related');
        const edge = {
            source: src,
            target: dst,
            relation: rel,
            source_file: e.source_file || '',
            source_location: e.source_location || '',
            confidence: e.confidence || '',
            weight: Number(e.weight) || 1,
        };
        adjOut.get(src).push(edge);
        adjIn.get(dst).push(edge);
        relationStats.set(rel, (relationStats.get(rel) || 0) + 1);
        edgeCount++;
    }

    const index = {
        filePath,
        workRoot,
        directed: !!raw?.directed,
        builtAtCommit: String(raw?.built_at_commit || '').trim(),
        nodeCount: nodesById.size,
        edgeCount,
        nodes,
        nodesById,
        nodesByNormLabel,
        nodesByFile,
        adjOut,
        adjIn,
        relationStats,
        topDirStats,
    };
    graphCache = { filePath, mtimeMs: st.mtimeMs, size: st.size, index };
    return index;
}

/** Оценить свежесть графа относительно текущего git HEAD (безопасно, если .git нет). */
export function checkGraphFreshness(index) {
    const built = index.builtAtCommit;
    const now = Date.now();
    if (gitFreshCache && gitFreshCache.root === index.workRoot && gitFreshCache.built === built && now - gitFreshCache.at < GIT_STATUS_TTL_MS)
        return gitFreshCache.info;

    const info = { builtAtCommit: built, headCommit: '', stale: false, changedFiles: 0, gitAvailable: false };
    try {
        if (fs.existsSync(path.join(index.workRoot, '.git'))) {
            const head = execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
                cwd: index.workRoot,
                encoding: 'utf-8',
                timeout: 1500,
                stdio: ['ignore', 'pipe', 'ignore'],
            }).trim();
            if (head) {
                info.gitAvailable = true;
                info.headCommit = head;
                if (built && !head.startsWith(built) && !built.startsWith(head)) {
                    info.stale = true;
                    try {
                        const diff = execFileSync('git', ['diff', '--name-only', built, 'HEAD'], {
                            cwd: index.workRoot,
                            encoding: 'utf-8',
                            timeout: 1500,
                            stdio: ['ignore', 'pipe', 'ignore'],
                        }).trim();
                        info.changedFiles = diff ? diff.split(/\r?\n/).filter(Boolean).length : 0;
                    }
                    catch { /* старый коммит может отсутствовать в shallow clone */ }
                }
            }
        }
    }
    catch { /* нет git или таймаут — не мешаем работе */ }

    gitFreshCache = { root: index.workRoot, built, at: now, info };
    return info;
}

function formatHeader(index) {
    const f = checkGraphFreshness(index);
    let freshNote = 'коммит не зафиксирован';
    if (f.builtAtCommit && f.headCommit) {
        if (!f.stale)
            freshNote = `коммит ${f.builtAtCommit} (актуален)`;
        else
            freshNote = `отстаёт от HEAD (${f.builtAtCommit} → ${f.headCommit}`
                + (f.changedFiles ? `, изменено файлов: ${f.changedFiles}` : '')
                + '; обновить: run_checks name="graph:update")';
    }
    else if (f.builtAtCommit) {
        freshNote = `коммит ${f.builtAtCommit}`;
    }
    return `[граф: ${index.nodeCount} узлов, ${index.edgeCount} связей; ${freshNote}]`;
}

function degreeOf(index, id) {
    return (index.adjOut.get(id)?.length || 0) + (index.adjIn.get(id)?.length || 0);
}

function nodeLoc(n) {
    const sf = n?.source_file || '';
    const loc = n?.source_location || '';
    return sf ? (loc ? `${sf}:${loc}` : sf) : '(без файла)';
}

function formatNodeLine(index, n) {
    const deg = degreeOf(index, n.id);
    const comm = n.community_name ? ` [${n.community_name}]` : '';
    return `- ${n.label || n.id} (${nodeLoc(n)}, связей: ${deg})${comm} {id: ${n.id}}`;
}

/** Поиск и ранжирование узлов по текстовому запросу или идентификатору/пути. */
export function rankNodes(index, query, { limit = 10 } = {}) {
    const raw = String(query ?? '').trim();
    if (!raw)
        return [];
    const lowRaw = raw.toLowerCase().replace(/\\/g, '/');
    const nk = normKey(raw);
    const tokens = tokenizeQuery(raw);
    const scored = [];

    for (const n of index.nodes) {
        const label = String(n.label || '');
        const labelLow = label.toLowerCase();
        const idLow = String(n.id || '').toLowerCase();
        const fileLow = String(n.source_file || '').replace(/\\/g, '/').toLowerCase();
        const commLow = String(n.community_name || '').toLowerCase();
        const nNorm = normKey(n.norm_label || label || n.id);

        let score = 0;
        if (idLow === lowRaw || labelLow === lowRaw)
            score += 120;
        else if (nk && nNorm === nk)
            score += 95;
        else if (fileLow && fileLow === lowRaw)
            score += 90;
        else if (fileLow && (fileLow.endsWith('/' + lowRaw) || fileLow.includes(lowRaw)))
            score += 55;
        else if (labelLow.includes(lowRaw) && lowRaw.length >= 3)
            score += 50;

        let tokenHits = 0;
        for (const t of tokens) {
            let hit = false;
            if (labelLow === t) { score += 35; hit = true; }
            else if (labelLow.includes(t)) { score += 20; hit = true; }
            if (idLow.includes(t)) { score += 12; hit = true; }
            if (fileLow.includes(t)) { score += 14; hit = true; }
            if (commLow.includes(t)) { score += 6; hit = true; }
            if (hit)
                tokenHits++;
        }
        if (tokens.length > 1 && tokenHits === tokens.length)
            score += 25;

        if (score > 0) {
            const deg = degreeOf(index, n.id);
            score += Math.min(8, Math.log1p(deg) * 1.5);
            scored.push({ node: n, score, deg });
        }
    }

    scored.sort((a, b) => b.score - a.score || b.deg - a.deg);
    return scored.slice(0, limit);
}

/** Режим query: семена + BFS-подграф. */
export function runGraphQuery(index, { q, depth = DEFAULT_DEPTH, limit = DEFAULT_LIMIT, relation = '' } = {}) {
    const text = String(q ?? '').trim();
    if (!text)
        throw new Error('укажите параметр q (поисковый запрос или символ/путь)');
    const maxDepth = Math.max(1, Math.min(MAX_DEPTH, Number(depth) || DEFAULT_DEPTH));
    const maxItems = Math.max(1, Math.min(MAX_LIMIT, Number(limit) || DEFAULT_LIMIT));
    const relFilter = String(relation ?? '').trim();

    const hits = rankNodes(index, text, { limit: Math.min(8, maxItems) });
    if (!hits.length) {
        return `${formatHeader(index)}\nПо запросу «${text}» совпадений в графе не найдено. Используй grep/glob.`;
    }

    const visited = new Map(); // id -> hop
    const queue = [];
    for (const h of hits) {
        visited.set(h.node.id, 0);
        queue.push({ id: h.node.id, hop: 0 });
    }

    const collectedEdges = [];
    const edgeSeen = new Set();

    while (queue.length && visited.size < maxItems * 2) {
        const cur = queue.shift();
        if (cur.hop >= maxDepth)
            continue;
        const out = index.adjOut.get(cur.id) || [];
        const inc = index.adjIn.get(cur.id) || [];
        const combined = [
            ...out.map(e => ({ e, next: e.target })),
            ...inc.map(e => ({ e, next: e.source })),
        ];
        // Приоритет смысловым связям (calls/imports/inherits) перед contains
        combined.sort((a, b) => {
            const pa = PRIORITY_RELATIONS.has(a.e.relation) ? 1 : 0;
            const pb = PRIORITY_RELATIONS.has(b.e.relation) ? 1 : 0;
            return pb - pa;
        });

        let takenFromNode = 0;
        for (const { e, next } of combined) {
            if (relFilter && e.relation !== relFilter)
                continue;
            const ek = `${e.source}|${e.relation}|${e.target}`;
            if (!edgeSeen.has(ek)) {
                edgeSeen.add(ek);
                collectedEdges.push(e);
            }
            if (!visited.has(next) && takenFromNode < 6 && visited.size < maxItems * 2) {
                visited.set(next, cur.hop + 1);
                queue.push({ id: next, hop: cur.hop + 1 });
                takenFromNode++;
            }
        }
    }

    // Приоритетные связи вверху выдачи
    collectedEdges.sort((a, b) => {
        const pa = PRIORITY_RELATIONS.has(a.relation) ? 1 : 0;
        const pb = PRIORITY_RELATIONS.has(b.relation) ? 1 : 0;
        return pb - pa;
    });

    const filesMap = new Map();
    for (const id of visited.keys()) {
        const n = index.nodesById.get(id);
        if (n?.source_file)
            filesMap.set(n.source_file, (filesMap.get(n.source_file) || 0) + 1);
    }
    const topFiles = [...filesMap.entries()].sort((a, b) => b[1] - a[1]).slice(0, maxItems);

    const lines = [
        formatHeader(index),
        `Запрос: «${text}» (глубина ${maxDepth}, найдено узлов: ${visited.size}, связей: ${collectedEdges.length})`,
        '',
        '### Ключевые узлы',
        ...hits.map(h => formatNodeLine(index, h.node)),
    ];

    if (collectedEdges.length) {
        lines.push('', '### Связи');
        for (const e of collectedEdges.slice(0, maxItems)) {
            const s = index.nodesById.get(e.source);
            const t = index.nodesById.get(e.target);
            const loc = e.source_file ? ` (${e.source_file}${e.source_location ? ':' + e.source_location : ''})` : '';
            lines.push(`- ${s?.label || e.source} —[${e.relation}]→ ${t?.label || e.target}${loc}`);
        }
    }

    if (topFiles.length) {
        lines.push('', '### Затронутые файлы');
        for (const [f, cnt] of topFiles)
            lines.push(`- ${f} (${cnt})`);
    }

    return clip(lines.join('\n'), OUT_MAX);
}

/** Режим explain: паспорт узла + все входящие/исходящие связи. */
export function runGraphExplain(index, { node, limit = DEFAULT_LIMIT, relation = '' } = {}) {
    const target = String(node ?? '').trim();
    if (!target)
        throw new Error('укажите параметр node (id, имя символа или путь файла)');
    const maxItems = Math.max(1, Math.min(MAX_LIMIT, Number(limit) || DEFAULT_LIMIT));
    const relFilter = String(relation ?? '').trim();

    let picked = index.nodesById.get(target) || null;
    let candidates = [];
    if (!picked) {
        candidates = rankNodes(index, target, { limit: 6 }).map(x => x.node);
        picked = candidates[0] || null;
    }
    if (!picked) {
        return `${formatHeader(index)}\nУзел «${target}» в графе не найден.`;
    }

    const out = (index.adjOut.get(picked.id) || []).filter(e => !relFilter || e.relation === relFilter);
    const inc = (index.adjIn.get(picked.id) || []).filter(e => !relFilter || e.relation === relFilter);

    const sortEdges = list => [...list].sort((a, b) => {
        const pa = PRIORITY_RELATIONS.has(a.relation) ? 1 : 0;
        const pb = PRIORITY_RELATIONS.has(b.relation) ? 1 : 0;
        return pb - pa;
    });

    const lines = [
        formatHeader(index),
        `### Узел: ${picked.label || picked.id}`,
        `- ID: ${picked.id}`,
        `- Файл: ${nodeLoc(picked)}`,
        picked.community_name ? `- Сообщество: ${picked.community_name}` : '',
        `- Связей: исходящих ${out.length}, входящих ${inc.length}`,
    ].filter(Boolean);

    if (candidates.length > 1) {
        lines.push('', 'Другие похожие узлы:');
        for (const c of candidates.slice(1, 5))
            lines.push(formatNodeLine(index, c));
    }

    if (inc.length) {
        lines.push('', `### Входящие (кто зависит / вызывает, показано до ${maxItems} из ${inc.length})`);
        for (const e of sortEdges(inc).slice(0, maxItems)) {
            const s = index.nodesById.get(e.source);
            lines.push(`- ${s?.label || e.source} (${nodeLoc(s)}) —[${e.relation}]→`);
        }
    }

    if (out.length) {
        lines.push('', `### Исходящие (кого вызывает / импортирует, показано до ${maxItems} из ${out.length})`);
        for (const e of sortEdges(out).slice(0, maxItems)) {
            const t = index.nodesById.get(e.target);
            lines.push(`- —[${e.relation}]→ ${t?.label || e.target} (${nodeLoc(t)})`);
        }
    }

    return clip(lines.join('\n'), OUT_MAX);
}

/** Режим path: кратчайший путь между двумя узлами (BFS по неориентированной проекции с указанием направлений). */
export function runGraphPath(index, { from, to, depth = MAX_PATH_DEPTH, relation = '' } = {}) {
    const aQuery = String(from ?? '').trim();
    const bQuery = String(to ?? '').trim();
    if (!aQuery || !bQuery)
        throw new Error('укажите оба параметра: from и to');
    const maxHops = Math.max(1, Math.min(MAX_PATH_DEPTH, Number(depth) || MAX_PATH_DEPTH));
    const relFilter = String(relation ?? '').trim();

    const fromCands = index.nodesById.has(aQuery)
        ? [index.nodesById.get(aQuery)]
        : rankNodes(index, aQuery, { limit: 4 }).map(x => x.node);
    const toCands = index.nodesById.has(bQuery)
        ? [index.nodesById.get(bQuery)]
        : rankNodes(index, bQuery, { limit: 4 }).map(x => x.node);

    if (!fromCands.length || !toCands.length) {
        return `${formatHeader(index)}\nНе удалось найти узел: ${!fromCands.length ? `from=«${aQuery}»` : `to=«${bQuery}»`}.`;
    }

    const targetSet = new Set(toCands.map(n => n.id));
    const prev = new Map(); // id -> { parent, edge, dir }
    const queue = [];

    for (const s of fromCands) {
        if (targetSet.has(s.id)) {
            return `${formatHeader(index)}\nНачальный и конечный узел совпадают: ${s.label || s.id} (${nodeLoc(s)}).`;
        }
        prev.set(s.id, null);
        queue.push({ id: s.id, hop: 0 });
    }

    let foundEnd = null;
    while (queue.length && !foundEnd) {
        const cur = queue.shift();
        if (cur.hop >= maxHops)
            continue;
        const steps = [
            ...(index.adjOut.get(cur.id) || []).map(e => ({ e, next: e.target, dir: 'out' })),
            ...(index.adjIn.get(cur.id) || []).map(e => ({ e, next: e.source, dir: 'in' })),
        ];
        // Сначала идём по смысловым связям
        steps.sort((a, b) => (PRIORITY_RELATIONS.has(b.e.relation) ? 1 : 0) - (PRIORITY_RELATIONS.has(a.e.relation) ? 1 : 0));

        for (const step of steps) {
            if (relFilter && step.e.relation !== relFilter)
                continue;
            if (prev.has(step.next))
                continue;
            prev.set(step.next, { parent: cur.id, edge: step.e, dir: step.dir });
            if (targetSet.has(step.next)) {
                foundEnd = step.next;
                break;
            }
            queue.push({ id: step.next, hop: cur.hop + 1 });
        }
    }

    if (!foundEnd) {
        return `${formatHeader(index)}\nПуть длиной ≤ ${maxHops} между «${fromCands[0].label}» и «${toCands[0].label}» не найден.`;
    }

    const chain = [];
    let cur = foundEnd;
    while (cur && prev.get(cur)) {
        const step = prev.get(cur);
        chain.push({ from: step.parent, to: cur, edge: step.edge, dir: step.dir });
        cur = step.parent;
    }
    chain.reverse();

    const startNode = index.nodesById.get(cur);
    const endNode = index.nodesById.get(foundEnd);
    const lines = [
        formatHeader(index),
        `Путь (${chain.length} шаг.): ${startNode?.label || cur} (${nodeLoc(startNode)}) … ${endNode?.label || foundEnd} (${nodeLoc(endNode)})`,
        '',
    ];
    for (let i = 0; i < chain.length; i++) {
        const s = chain[i];
        const n1 = index.nodesById.get(s.from);
        const n2 = index.nodesById.get(s.to);
        const arrow = s.dir === 'out' ? `—[${s.edge.relation}]→` : `←[${s.edge.relation}]—`;
        const loc = s.edge.source_file ? ` (${s.edge.source_file}${s.edge.source_location ? ':' + s.edge.source_location : ''})` : '';
        lines.push(`${i + 1}. ${n1?.label || s.from} ${arrow} ${n2?.label || s.to}${loc}`);
    }
    return clip(lines.join('\n'), OUT_MAX);
}

/** Режим hubs: наиболее связанные узлы (архитектурные центры). */
export function runGraphHubs(index, { q = '', limit = 15 } = {}) {
    const filter = String(q ?? '').trim().toLowerCase().replace(/\\/g, '/');
    const maxItems = Math.max(1, Math.min(MAX_LIMIT, Number(limit) || 15));
    const list = [];
    for (const n of index.nodes) {
        const sf = String(n.source_file || '').replace(/\\/g, '/').toLowerCase();
        if (filter && !sf.includes(filter) && !String(n.label || '').toLowerCase().includes(filter))
            continue;
        const inc = index.adjIn.get(n.id)?.length || 0;
        const out = index.adjOut.get(n.id)?.length || 0;
        list.push({ node: n, deg: inc + out, inc, out });
    }
    list.sort((a, b) => b.deg - a.deg);
    const lines = [
        formatHeader(index),
        `Топ-${Math.min(maxItems, list.length)} архитектурных хабов` + (filter ? ` (фильтр «${filter}»)` : ''),
        '',
        ...list.slice(0, maxItems).map((x, i) =>
            `${i + 1}. ${x.node.label || x.node.id} (${nodeLoc(x.node)}) — связей: ${x.deg} (вх: ${x.inc}, исх: ${x.out})`),
    ];
    return clip(lines.join('\n'), OUT_MAX);
}

/** Режим stats: общая сводка по графу. */
export function runGraphStats(index) {
    const topDirs = [...index.topDirStats.entries()].sort((a, b) => b[1] - a[1]).slice(0, 15);
    const rels = [...index.relationStats.entries()].sort((a, b) => b[1] - a[1]);
    const lines = [
        formatHeader(index),
        `Файл графа: ${path.relative(index.workRoot, index.filePath).replace(/\\/g, '/')}`,
        '',
        '### Узлы по верхним каталогам',
        ...topDirs.map(([d, c]) => `- ${d}: ${c}`),
        '',
        '### Типы связей',
        ...rels.map(([r, c]) => `- ${r}: ${c}`),
    ];
    return clip(lines.join('\n'), OUT_MAX);
}

export const dev_graph = {
    name: 'dev_graph',
    readonly: true,
    description: 'Навигация по предварительно собранному AST-графу кода WORK (graphify-out/graph.json): сквозные связи, входящие/исходящие вызовы, пути между модулями и архитектурные хабы. Работает мгновенно без Python и shell; только для администратора на арене work.',
    parameters: {
        type: 'object',
        properties: {
            where: {
                type: 'string',
                enum: ['work'],
                description: 'Арена: только work (репозиторий WORK)',
            },
            mode: {
                type: 'string',
                enum: ['query', 'explain', 'path', 'hubs', 'stats'],
                description: 'Режим: query — поиск подграфа по вопросу/словам (по умолчанию); explain — разбор узла (кто вызывает и кого вызывает); path — кратчайший путь between from/to; hubs — главные хабы; stats — статистика графа',
            },
            q: {
                type: 'string',
                description: 'Поисковый запрос, символ или путь (для query, а также фильтр пути в hubs)',
            },
            node: {
                type: 'string',
                description: 'ID, имя символа или путь файла (для mode="explain")',
            },
            from: {
                type: 'string',
                description: 'Начальный узел/путь (для mode="path")',
            },
            to: {
                type: 'string',
                description: 'Конечный узел/путь (для mode="path")',
            },
            depth: {
                type: 'integer',
                description: 'Глубина обхода: 1..4 для query (по умолчанию 2), 1..6 для path',
            },
            limit: {
                type: 'integer',
                description: 'Максимум элементов в выдаче (1..50, по умолчанию 20)',
            },
            relation: {
                type: 'string',
                description: 'Необязательный фильтр типа связи (например: calls, imports, imports_from, inherits, method, contains)',
            },
        },
    },
    async run(args, ctx) {
        if (args?.where && args.where !== 'work')
            throw new Error('dev_graph работает только на арене work');
        if (!(await isAdmin(ctx?.session)))
            throw new Error('граф кода WORK (dev_graph) — только администратору в корне /');

        const index = loadGraphIndex(process.cwd());
        if (!index) {
            return 'Граф кода ещё не собран (нет файла graphify-out/graph.json). Продолжай обычными grep/glob/lsp_* или обнови граф через run_checks (name="graph:update").';
        }

        const mode = String(args?.mode || 'query');
        switch (mode) {
            case 'query':
                return runGraphQuery(index, args);
            case 'explain':
                return runGraphExplain(index, args);
            case 'path':
                return runGraphPath(index, args);
            case 'hubs':
                return runGraphHubs(index, args);
            case 'stats':
                return runGraphStats(index);
            default:
                throw new Error('неизвестный mode для dev_graph: ' + mode);
        }
    },
};

export const devGraphTools = [dev_graph];
