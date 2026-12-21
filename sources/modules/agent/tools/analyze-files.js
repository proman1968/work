/**
 * analyze_files — универсальный пакетный разбор файлов (вложений задачи и папок/файлов дерева WORK).
 * Тонкая обёртка над file-pipeline.js: собирает входные файлы по правам пользователя, даёт
 * конвейеру загрузчик и локальный экстрактор текста, а прогресс отдаёт штатными событиями
 * task.delta (field:'tool') — без спец-веток в UI.
 */
import path from 'node:path';
import crypto from 'node:crypto';
import { getItem, callAs, absPath, assertContextCone, markUntrustedByPaths } from './work.js';
import { isSystemDotEntry } from './work/common.js';
import { FS } from '../../../server/index.js';
import { isAccessDenied, clip } from '../util.js';
import { runFilePipeline } from '../file-pipeline.js';

async function collectFileItems(item, ctx, out, seen = new Set()) {
    if (!item || Array.isArray(item))
        return;
    const key = item.path || item.dir;
    if (key && seen.has(key))
        return;
    if (key)
        seen.add(key);
    try { await item.init?.catch?.(() => {}); } catch { /* ignore */ }
    if (item instanceof FS.$file) {
        try { await callAs(item, 'assertAccess', {}, ctx); }
        catch (e) { if (isAccessDenied(e)) return; throw e; }
        out.push(item);
        return;
    }
    let entries = [];
    try { entries = (await item.entries) || []; }
    catch { entries = []; }
    const parentIsDot = String(item.id || '')[0] === '.';
    for (const child of entries) {
        if (!child || !child.id)
            continue;
        if (child.id[0] === '$' || child.id[0] === '#')
            continue;
        if (isSystemDotEntry(child.id) || child.id === 'node_modules')
            continue;
        if (child.id[0] === '.' && !parentIsDot)
            continue;
        try {
            if (!assertContextCone(child.path, ctx).ok)
                continue;
        }
        catch { continue; }
        try { await callAs(child, 'assertAccess', {}, ctx).catch(e => { if (isAccessDenied(e)) { throw e; } }); }
        catch (e) { if (isAccessDenied(e)) continue; throw e; }
        await collectFileItems(child, ctx, out, seen);
    }
}

function attachmentFiles(ctx) {
    const items = Array.isArray(ctx?.items) ? ctx.items : [];
    const out = [];
    const seen = new Set();
    for (const it of items) {
        if (!it || it.type !== 'user' || it.compacted)
            continue;
        for (const a of it.attachments || []) {
            const p = String(a?.path || '');
            if (!p || seen.has(p))
                continue;
            seen.add(p);
            out.push({ path: p, name: String(a?.name || p.split('/').pop() || p) });
        }
    }
    return out;
}

/**
 * Служебный журнал/fallback-кэш конвейера: скрытая `.index`-зона сервера
 * (исключена из дерева/UI и RAG), ключ — хэш задачи/места, без коллизий по хвосту пути.
 */
function resolveJournalDir(ctx) {
    const identity = String(ctx?.task?.path || ctx?.place?.path || ctx?.session?.uid || 'global');
    const key = crypto.createHash('sha1').update(identity).digest('hex').slice(0, 20);
    const root = String(globalThis.WORK?.real_dir || process.cwd());
    return path.join(root, '.index', 'file-pipeline', key);
}

function emitProgress(ctx, p) {
    const text = [p.phase, p.processed + '/' + p.total, p.cached ? 'кэш ' + p.cached : '', p.failed ? 'ошибок ' + p.failed : '', p.batchSize ? 'батч ' + p.batchSize : '', p.profile || '', p.message || '']
        .filter(Boolean).join(' · ');
    try {
        ctx?.host?.emit?.({
            type: 'delta',
            item: ctx?.turn?.id,
            field: 'tool',
            name: 'analyze_files',
            target: clip(text, 220),
            chars: text.length,
        });
    }
    catch { /* прогресс не должен ломать инструмент */ }
}

export const analyzeFilesTool = {
    name: 'analyze_files',
    planSafe: true,
    scopeReadOnly: true, // для границ конуса — чтение файлов/папок (записи только в служебный .index)
    risk: 'write', // служебные записи кэша/журнала + вызов модели (для облака — действие наружу)
    needsPurpose: true,
    outbound: (args, ctx) => ctx?.llm?.local !== true,
    description: 'Пакетный разбор большого набора файлов (вложений задачи или папок/файлов дерева WORK): локально извлекает текст из PDF/Office/текстовых файлов, изображения и сканы PDF распознаёт vision-моделью батчами с адаптивным размером/разрешением, чекпоинтами и кэшем по sha256; по goal возвращает компактную целевую выжимку. Используй для десятков/сотен фото и документов вместо чтения каждого файла по одному.',
    parameters: {
        type: 'object',
        properties: {
            path: { type: 'string', description: 'WORK-путь файла или папки (если не указаны path/paths — берутся вложения текущей задачи)' },
            paths: { type: 'array', items: { type: 'string' }, description: 'Несколько WORK-путей файлов/папок' },
            goal: { type: 'string', description: 'Что именно извлечь/подготовить из материалов (например: «сгруппируй документы по делу 2-2/2026 и выдели ключевые факты и даты»)' },
            detail: { type: 'string', enum: ['auto', 'index', 'full'], description: 'Объём ответа: auto — выжимка/индекс, full — полный текст извлечения, index — только индекс файлов' },
            batch_size: { type: 'integer', description: 'Начальный размер vision-батча (1–8; по умолчанию 4; при сбоях уменьшается автоматически)' },
            force: { type: 'boolean', description: 'Перераспознать заново, не используя контент-кэш' },
        },
    },
    /** Считаем фактические файлы (включая обход папок), а не число аргументов пути.
     *  Для платного облачного API большой пакет — с подтверждением человека; локально — сразу. */
    async permission(args, ctx) {
        const local = ctx?.llm?.local === true;
        if (local)
            return { verdict: 'allow' };
        try {
            let count = 0;
            const explicit = [];
            if (args?.path)
                explicit.push(String(args.path));
            if (Array.isArray(args?.paths))
                for (const p of args.paths)
                    if (p)
                        explicit.push(String(p));
            if (!explicit.length) {
                count = attachmentFiles(ctx).length;
            }
            else {
                const seen = new Set();
                const out = [];
                for (const rawPath of explicit) {
                    const item = await getItem(rawPath, ctx);
                    if (!item)
                        continue;
                    for (const it of (Array.isArray(item) ? item : [item]))
                        await collectFileItems(it, ctx, out, seen);
                }
                count = out.length;
            }
            if (!local && count > 8) {
                return {
                    verdict: 'ask',
                    reason: 'большой пакетный разбор (' + count + ' файлов) на платной облачной модели — подтвердите расход или используйте локальную модель',
                };
            }
            return { verdict: 'allow' };
        }
        catch {
            // Не смогли оценить объём на облачной модели — fail-closed: спрашиваем человека.
            if (!local)
                return { verdict: 'ask', reason: 'не удалось оценить объём пакетного разбора на облачной модели — подтвердите выполнение' };
            return { verdict: 'allow' };
        }
    },
    async run(args, ctx) {
        const explicitPaths = [];
        if (args?.path)
            explicitPaths.push(String(args.path));
        if (Array.isArray(args?.paths))
            for (const p of args.paths)
                if (p)
                    explicitPaths.push(String(p));

        const files = [];
        const seen = new Set();
        const itemCache = new Map();
        const addFile = (f) => {
            if (!f?.path || seen.has(f.path))
                return;
            seen.add(f.path);
            files.push(f);
        };

        if (explicitPaths.length) {
            for (const rawPath of explicitPaths) {
                const p = absPath(rawPath, ctx);
                assertContextCone(p, ctx);
                const item = await getItem(rawPath, ctx);
                if (!item)
                    throw new Error('не найдено: ' + p);
                const itemsList = Array.isArray(item) ? item : [item];
                const found = [];
                for (const it of itemsList)
                    await collectFileItems(it, ctx, found);
                for (const f of found) {
                    itemCache.set(f.path, f);
                    addFile({ path: f.path, name: String(f.id || f.path.split('/').pop()), size: Number(f.stat?.size) || 0 });
                }
            }
        }
        else {
            for (const a of attachmentFiles(ctx))
                addFile(a);
        }

        if (!files.length) {
            return 'analyze_files: не найдено файлов для разбора. Укажи path/paths (файл или папку в дереве WORK) или приложи файлы к сообщению.';
        }

        const loadBuffer = async (p) => {
            let item = itemCache.get(p);
            if (!item) {
                const got = await getItem(p, ctx);
                item = Array.isArray(got) ? got.at(-1) : got;
                if (!item)
                    throw new Error('файл не найден: ' + p);
                await item.init?.catch?.(() => {});
                itemCache.set(p, item);
            }
            const raw = await callAs(item, 'load', {}, ctx);
            return Buffer.isBuffer(raw) ? raw : Buffer.from(raw || '');
        };

        const extractTextFn = async (buf, ext, p) => {
            if (FS.$file?.extractText)
                return FS.$file.extractText(buf, ext, p);
            return buf.toString('utf-8');
        };

        let visionLlm = ctx?.llm || null;
        if (!visionLlm && typeof ctx?.env?.resolveLlm === 'function')
            visionLlm = await ctx.env.resolveLlm('').catch(() => null);
        if (typeof ctx?.env?.visionLlm === 'function') {
            const alt = await ctx.env.visionLlm(visionLlm).catch(() => null);
            if (alt && alt.vision !== false)
                visionLlm = alt;
        }
        if (visionLlm && visionLlm.vision === false)
            visionLlm = null;

        const goalLlm = ctx?.llm || visionLlm || null;
        const journalDir = resolveJournalDir(ctx);
        const res = await runFilePipeline({
            files,
            loadBuffer,
            extractText: extractTextFn,
            visionLlm,
            goalLlm,
            goal: String(args?.goal || '').trim(),
            detail: args?.detail || 'auto',
            journalDir,
            taskPath: ctx?.task?.path || '',
            batchSize: args?.batch_size,
            force: args?.force === true,
            signal: ctx?.signal,
            onProgress: p => emitProgress(ctx, p),
        });

        try {
            if (typeof markUntrustedByPaths === 'function')
                await markUntrustedByPaths(files.map(f => f.path), ctx);
        }
        catch { /* разметка чужого текста не должна ломать разбор */ }
        if (ctx?.entry)
            ctx.entry.analysisStats = res.stats;
        return res.summary;
    },
};
