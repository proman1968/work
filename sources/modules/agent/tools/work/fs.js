/**
 * Файлы и дерево WORK: ls, read, find, write, append, edit, history, restore, delete.
 * Тела — из прежнего tools/work.js (байт-в-байт); общие вызовы — ./common.js.
 */
import fsp from 'node:fs/promises';
import { absPath, checkContextCone, mustItem, callAs, kindOf, isContainer, lineFor, formatSize, listTree, describeClass, numbered, loadText, writeFile, realPathOf, fileAt, trackWrite, target, markUntrustedByPaths, isSystemDotEntry } from './common.js';
import { extractTaskDigest, isTaskStorageSegment } from '../../task-digest.js';
import { isAccessDenied } from '../../util.js';
import { lineDiff } from '../../diff.js';
import { buildDocSignature, isSignableDocPath, signDocumentText, hasAgentDocContext } from '../../doc-signature.js';
import { beforeWrite, recordDelete } from '../../undo.js';
import { normalizeWorkPath } from '../../permissions.js';
import { invalidateWorkCaches } from '../../../../host/watch.js';
import { IMAGE_EXT_HINT, sniffMediaKind, prepareAttachmentMedia, extractPdfVisionPages, parsePageRange } from '../../media.js';
import { getDocumentProxy } from 'unpdf';

export function shouldInvalidate(p) {
    const n = normalizeWorkPath(p) || '';
    return n.startsWith('/$server') || n.startsWith('/PLUGINS') || n.startsWith('/MODULES') || /class\.js$/i.test(n);
}

/** F30: файл долговременной памяти (system будущих задач) — правится только инструментом
 *  memory (remember/forget: пометки outbound, фильтр секретов, лимиты), не write/append/edit. */
export function assertNotMemory(path) {
    const p = normalizeWorkPath(path) || '';
    if (p.endsWith('/ai/memory.md') || p === '/ai/memory.md')
        throw new Error('файл памяти ai/memory.md правится только инструментом memory (remember/forget) — с подтверждением после чужого текста');
}
import { FS } from '../../../../server/index.js';

async function hasDirOnDisk(folder) {
    const dir = folder?.dir;
    if (!dir)
        return false;
    try {
        const st = await fsp.stat(dir);
        return st.isDirectory();
    }
    catch {
        return false;
    }
}

export const ls = {
        name: 'ls',
        readonly: true,
        description: 'Содержимое класса, папки или вложений файла (.task) WORK: дочерние классы, папки, файлы (с типом и label). Начинай осмотр отсюда.',
        parameters: {
            type: 'object',
            properties: {
                path: { type: 'string', description: 'WORK-путь (например /BASE или путь к .task); по умолчанию — место задачи' },
                depth: { type: 'integer', description: 'Глубина 1–3 (по умолчанию 1)' },
            },
        },
        async run(args, ctx) {
            const item = await mustItem(args.path, ctx);
            if (Array.isArray(item))
                return item.map(i => i.path).join('\n');
            await callAs(item, 'assertAccess', {}, ctx).catch(e => { if (isAccessDenied(e)) throw e; });
            const depth = Math.min(3, Math.max(1, Number(args.depth) || 1));
            if (!isContainer(item)) {
                const lines = [await lineFor(item)];
                const storage = item.storage_folder;
                if (storage && await hasDirOnDisk(storage)) {
                    const sub = [];
                    await listTree(storage, depth, '    ', sub, 300, ctx, { excludeTop: new Set(['history']) });
                    if (sub.length) {
                        lines.push('  [рабочие файлы и вложения в ' + storage.path + ':]');
                        lines.push(...sub);
                    }
                }
                return lines.join('\n');
            }
            if (item.id?.[0] === '.' && isSystemDotEntry(item.id))
                return item.path + '  [' + kindOf(item) + ']\n  (системная служебная папка)';
            const showDotChildren = item.id?.[0] === '.';
            const out = [item.path + '  [' + kindOf(item) + ']'];
            await listTree(item, depth, '  ', out, 300, ctx, { showDotChildren });
            if (out.length === 1)
                out.push('  (пусто)');
            return out.join('\n');
        },
    };

export const read = {
        name: 'read',
        readonly: true,
        description: 'Прочитать файл (текст с номерами строк; для .task по умолчанию — читаемый дайджест диалога и результатов, с raw:true — сырой JSON; docx/xlsx/pdf извлекаются в текст; картинки/GIF/скан-PDF — визуально через vision, для PDF можно указать pages="1-3") или описание класса (тип, свой class.js, собранный readme — контракт места). Путь с ~ (например /BASE/~/readme.md) — сборка слоёв наследования.',
        parameters: {
            type: 'object',
            properties: {
                path: { type: 'string', description: 'WORK-путь файла или класса' },
                offset: { type: 'integer', description: 'Первая строка (с 1)' },
                limit: { type: 'integer', description: 'Сколько строк (по умолчанию 2000)' },
                pages: { type: 'string', description: 'Для PDF: страницы/диапазон для визуального просмотра (например "1-3"), до 3 страниц за вызов' },
                raw: { type: 'boolean', description: 'Для .task: вернуть сырой JSON вместо дайджеста' },
            },
            required: ['path'],
        },
        async run(args, ctx) {
            const item = await mustItem(args.path, ctx);
            if (Array.isArray(item)) {
                const files = item.filter(f => f instanceof FS.$file);
                if (!files.length)
                    return item.map(i => i.path).join('\n');
                const merger = WORK.constructor;
                const isJs = files[0].id.endsWith('.js');
                const text = isJs ? await merger.mergeFiles(files) : await merger.mergeTextFiles(files);
                ctx.entry && (ctx.entry.path = absPath(args.path, ctx));
                return 'Сборка слоёв: ' + files.map(f => f.path).join(' → ') + '\n\n' + numbered(text, args.offset, args.limit);
            }
            if (ctx.entry) {
                ctx.entry.path = item.path;
                // письмо или файл из загрузки/сети — чужой текст: <untrusted> + заражение хода (taint.js)
                await markUntrustedByPaths([item.path], ctx);
            }
            if (isContainer(item))
                return describeClass(item, ctx);

            const ext = String(item.ext || item.path.split('.').pop() || '').toLowerCase();
            const canVision = ctx?.llm?.vision !== false;
            const handleImageBuffer = async (buf) => {
                if (!canVision)
                    return `[изображение ${item.path} (${formatSize(buf.length)}): текущая модель (${ctx?.llm?.name || 'неизвестно'}) не имеет возможности vision — визуальное чтение картинок недоступно; опирайся на данные и схему узла без повторного чтения этого файла]`;
                const med = await prepareAttachmentMedia(buf, item.path, {
                    maxBytes: 2.5 * 1024 * 1024,
                    gifMaxFrames: 3,
                    forcePng: true,
                });
                if (med.images?.length) {
                    return {
                        text: `Изображение ${item.path} (${formatSize(buf.length)})${med.note ? ': ' + med.note : ''}.`,
                        images: med.images.map(im => ({ png: im.buffer, label: im.label, kind: 'document' })),
                    };
                }
                if (med.warning)
                    return `[бинарный файл ${item.path}, ${formatSize(buf.length)}: ${med.warning}]`;
                return null;
            };
            if (IMAGE_EXT_HINT.has(ext)) {
                const raw = await callAs(item, 'load', {}, ctx);
                const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw || '');
                const sniff = sniffMediaKind(buf);
                if (sniff?.startsWith('image/') || IMAGE_EXT_HINT.has(ext)) {
                    const imgRes = await handleImageBuffer(buf);
                    if (imgRes)
                        return imgRes;
                }
            }
            if (args.pages && ext === 'pdf') {
                if (!canVision)
                    throw new Error('Визуальный просмотр страниц PDF недоступен: текущая модель не поддерживает vision');
                const raw = await callAs(item, 'load', {}, ctx);
                const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
                let totalPages;
                const doc = await getDocumentProxy(new Uint8Array(buf));
                try { totalPages = Number(doc?.numPages) || 0; }
                finally { await doc?.destroy?.().catch(() => {}); }
                const pageNumbers = parsePageRange(args.pages, totalPages, 3);
                if (!pageNumbers.length)
                    return `PDF ${item.path}: неверный диапазон страниц "${args.pages}" (всего страниц: ${totalPages}).`;
                const pdfRes = await extractPdfVisionPages(buf, {
                    maxPages: 3,
                    maxBytesPerPage: 2.5 * 1024 * 1024,
                    pageNumbers,
                    force: true,
                    forcePng: true,
                });
                if (!pdfRes.images.length)
                    return `Не удалось отрендерить страницы ${pageNumbers.join(', ')} из PDF ${item.path}.`;
                return {
                    text: `Визуальный просмотр PDF ${item.path} (страницы: ${pageNumbers.join(', ')} из ${pdfRes.totalPages}).`,
                    images: pdfRes.images.map(im => ({ png: im.buffer, label: `${item.id || 'PDF'} · ${im.label}`, kind: 'document' })),
                };
            }

            let text;
            try {
                text = await loadText(item, ctx);
            }
            catch (err) {
                if (ext === 'pdf' && canVision && /текстов|скан|ocr/i.test(String(err?.message || ''))) {
                    const raw = await callAs(item, 'load', {}, ctx);
                    const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
                    const pdfRes = await extractPdfVisionPages(buf, {
                        maxPages: 3,
                        maxBytesPerPage: 2.5 * 1024 * 1024,
                        force: true,
                        forcePng: true,
                    });
                    if (pdfRes.images.length) {
                        const restHint = pdfRes.totalPages > pdfRes.images.length
                            ? ` Для остальных страниц вызови read с pages="4-${Math.min(pdfRes.totalPages, 6)}".`
                            : '';
                        return {
                            text: `PDF ${item.path} не содержит текстового слоя (скан). Показаны страницы 1–${pdfRes.images.length} из ${pdfRes.totalPages}.${restHint}`,
                            images: pdfRes.images.map(im => ({ png: im.buffer, label: `${item.id || 'PDF'} · ${im.label}`, kind: 'document' })),
                        };
                    }
                }
                throw err;
            }

            if (typeof text !== 'string') {
                const raw = await callAs(item, 'load', {}, ctx);
                const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw || '');
                const sniff = sniffMediaKind(buf);
                if (sniff?.startsWith('image/') || IMAGE_EXT_HINT.has(ext)) {
                    const imgRes = await handleImageBuffer(buf);
                    if (imgRes)
                        return imgRes;
                }
                return '[бинарный файл ' + item.path + ', ' + formatSize(item.stat?.size || 0) + ']';
            }
            if (!text.length)
                return '(пустой файл)';
            if (ext === 'task' && !args.raw) {
                const digest = extractTaskDigest(text, { path: item.path, mode: 'read' });
                if (digest?.text)
                    return numbered(digest.text, args.offset, args.limit);
            }
            return numbered(text, args.offset, args.limit);
        },
    };

export const find = {
        name: 'find',
        readonly: true,
        description: 'Поиск внутри поддерева: по содержимому файлов (text или regex) либо по имени элементов (name с * и ?). Проникает в рабочие папки задач (.<id>.task) и явно указанные точечные папки.',
        parameters: {
            type: 'object',
            properties: {
                path: { type: 'string', description: 'Где искать (по умолчанию место задачи)' },
                text: { type: 'string', description: 'Подстрока в содержимом' },
                regex: { type: 'string', description: 'Регулярное выражение по строкам содержимого' },
                name: { type: 'string', description: 'Маска имени элемента, например *.md или отчет*' },
                ext: { type: 'string', description: 'Фильтр расширений через запятую: md,js' },
                limit: { type: 'integer', description: 'Максимум результатов (по умолчанию 100)' },
            },
        },
        async run(args, ctx) {
            const root = await mustItem(args.path, ctx);
            const limit = Math.min(500, Number(args.limit) || 100);
            let searchRoot = root;
            let fromFileStorage = false;
            if (!Array.isArray(root) && !isContainer(root)) {
                const storage = root.storage_folder;
                if (!storage || !(await hasDirOnDisk(storage)))
                    return 'ничего не найдено';
                searchRoot = storage;
                fromFileStorage = true;
            }
            const rootIsDot = Boolean(searchRoot?.id?.[0] === '.');
            if (rootIsDot && isSystemDotEntry(searchRoot.id))
                return 'ничего не найдено';
            if (args.name) {
                const mask = String(args.name);
                const explicitDotMask = mask.startsWith('.');
                const re = new RegExp('^' + mask.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$', 'i');
                const out = [];
                const walk = async (it, level, allowHidden) => {
                    if (out.length >= limit || level > 8)
                        return;
                    let kids;
                    try {
                        kids = (await it.children) || [];
                    }
                    catch { return; }
                    for (const k of kids) {
                        if (out.length >= limit)
                            return;
                        if (!k || !k.id || k.id === 'node_modules' || k.id[0] === '$' || k.id[0] === '#' || isSystemDotEntry(k.id))
                            continue;
                        if (allowHidden && k.id === 'history' && searchRoot?.id !== 'history')
                            continue;
                        const isDot = k.id[0] === '.';
                        const isTaskDot = isDot && isTaskStorageSegment(k.id);
                        if (isDot && !allowHidden && !isTaskDot)
                            continue;
                        if (!checkContextCone(k.path, ctx).ok)
                            continue;
                        if ((!isDot || allowHidden || explicitDotMask) && re.test(k.id))
                            out.push(k.path + (isContainer(k) ? '/' : ''));
                        if (isContainer(k))
                            await walk(k, level + 1, allowHidden || isTaskDot);
                    }
                };
                await walk(searchRoot, 0, rootIsDot || fromFileStorage);
                return out.length ? out.join('\n') : 'ничего не найдено';
            }
            if (!args.text && !args.regex)
                throw new Error('нужен text, regex или name');
            const rawRes = await callAs(searchRoot, 'find_text', {
                text: args.text || args.regex,
                regex: args.regex || undefined,
                ext: args.ext ? String(args.ext).split(',').map(s => s.trim()).filter(Boolean) : undefined,
                limit,
                includeHidden: rootIsDot || fromFileStorage,
                allowDotDir: child => isTaskStorageSegment(child?.id),
                skipDirs: searchRoot?.id === 'history' ? ['node_modules'] : ['history', 'node_modules'],
                filter: child => checkContextCone(child?.path, ctx).ok,
            }, ctx);
            const res = (rawRes || []).filter(r => checkContextCone(r?.path, ctx).ok);
            if (!res.length)
                return 'ничего не найдено';
            // R15 (8.38): найденные строки чужого файла (письмо/загрузка) — чужой текст в контексте
            await markUntrustedByPaths(res.map(r => r?.path), ctx);
            return res.map(r => r.path + ':' + r.line + ': ' + r.text).join('\n');
        },
    };

export const write = {
        name: 'write',
        risk: 'write',
        target: target('path'),
        description: 'Создать или целиком перезаписать файл. Новый рабочий файл внутри задачи (.task) сохраняется в папку этой задачи; прежняя версия остаётся в истории. Большой HTML/текст не помещай в один вызов: создай начало через write и добавляй части через append. Для точечной правки существующего файла используй edit.',
        parameters: {
            type: 'object',
            properties: {
                path: { type: 'string', description: 'WORK-путь файла, например /BASE/doc/отчёт.md' },
                content: { type: 'string', description: 'Полное содержимое' },
            },
            required: ['path', 'content'],
        },
        async run(args, ctx) {
            const req = absPath(args.path, ctx);
            assertNotMemory(req);
            let content = String(args.content ?? '');
            if (isSignableDocPath(req) && hasAgentDocContext(ctx))
                content = signDocumentText(content, await buildDocSignature(ctx), req);
            let before = null;
            const existing = await fileAt(args.path, ctx);
            if (existing)
                before = await callAs(existing, 'load', { encoding: 'utf-8' }, ctx).catch(() => null);
            const pre = await beforeWrite(existing);
            const log = await writeFile(args.path, content, ctx);
            const real = realPathOf(log, req);
            // файл целиком перезаписан своим текстом — внешний источник снимается
            {
                const { unmarkExternal } = await import('../../../../server/external-source.js');
                unmarkExternal(real);
            }
            if (ctx.entry) {
                ctx.entry.path = real;
                ctx.entry.snapshot = log?.logFullPath || log?.path || undefined;
                if (log?.mediaKind)
                    ctx.entry.mediaKind = log.mediaKind;
                ctx.entry.diff = lineDiff(typeof before === 'string' ? before : '', content);
            }
            await trackWrite(ctx, real, log, pre);
            if (shouldInvalidate(real))
                await invalidateWorkCaches(real);
            return (before == null ? 'создан ' : 'перезаписан ') + real + ' (' + content.length + ' символов)'
                + (real !== req ? ' (помещён в папку задачи — в ссылках и дальнейших вызовах используй только этот путь)' : '');
        },
    };

export const append = {
        name: 'append',
        risk: 'write',
        target: target('path'),
        description: 'Добавить текст в конец существующего файла WORK. Для больших файлов: сначала write с началом, затем append частями по несколько тысяч символов. Используй фактический путь, возвращённый write. Каждый вызов сохраняет снимок в истории.',
        parameters: {
            type: 'object',
            properties: {
                path: { type: 'string', description: 'Фактический WORK-путь файла из результата write' },
                content: { type: 'string', description: 'Следующая часть текста, без повторения уже записанного' },
            },
            required: ['path', 'content'],
        },
        async run(args, ctx) {
            assertNotMemory(absPath(args.path, ctx));
            const file = await mustItem(args.path, ctx);
            if (Array.isArray(file) || isContainer(file))
                throw new Error('append — только для существующего файла; ' + absPath(args.path, ctx) + ' не файл');
            const before = await callAs(file, 'load', { encoding: 'utf-8' }, ctx);
            if (typeof before !== 'string')
                throw new Error('append — файл не текстовый');
            const chunk = String(args.content);
            let next = before + chunk;
            if (isSignableDocPath(file.path) && hasAgentDocContext(ctx)) {
                const crlf = before.includes('\r\n');
                next = signDocumentText(next, await buildDocSignature(ctx), file.path);
                if (crlf)
                    next = next.replace(/\n/g, '\r\n');
            }
            const saveParams = { post: next };
            if (ctx?.task?.path)
                saveParams.mainContext = ctx.task.path;
            const pre = await beforeWrite(file);
            const log = await callAs(file, 'save', saveParams, ctx);
            if (ctx.entry) {
                ctx.entry.path = file.path;
                ctx.entry.snapshot = log?.logFullPath || log?.path || undefined;
                if (log?.mediaKind)
                    ctx.entry.mediaKind = log.mediaKind;
                ctx.entry.diff = lineDiff(before, next);
            }
            await trackWrite(ctx, file.path, log, pre);
            if (shouldInvalidate(file.path))
                await invalidateWorkCaches(file.path);
            return 'добавлено ' + chunk.length + ' символов в ' + file.path + ' (всего ' + (before.length + chunk.length) + ')';
        },
    };

export const edit = {
        name: 'edit',
        risk: 'write',
        target: target('path'),
        description: 'Точечная правка текстового файла: заменить old_string на new_string. old_string должен встречаться ровно один раз (или replace_all). Сначала прочитай файл через read.',
        parameters: {
            type: 'object',
            properties: {
                path: { type: 'string', description: 'WORK-путь файла' },
                old_string: { type: 'string', description: 'Точный фрагмент для замены (с отступами)' },
                new_string: { type: 'string', description: 'Новый фрагмент' },
                replace_all: { type: 'boolean', description: 'Заменить все вхождения' },
            },
            required: ['path', 'old_string', 'new_string'],
        },
        async run(args, ctx) {
            assertNotMemory(absPath(args.path, ctx));
            const file = await mustItem(args.path, ctx);
            if (Array.isArray(file) || isContainer(file))
                throw new Error('edit — только для файла; ' + absPath(args.path, ctx) + ' не файл');
            const before = await callAs(file, 'load', { encoding: 'utf-8' }, ctx);
            if (typeof before !== 'string')
                throw new Error('файл не текстовый');
            const text = before.replace(/\r\n/g, '\n');
            const oldS = String(args.old_string).replace(/\r\n/g, '\n');
            if (!oldS)
                throw new Error('old_string пуст — для нового файла используй write');
            const count = text.split(oldS).length - 1;
            if (!count)
                throw new Error('old_string не найден в файле. Прочитай файл (read) и скопируй фрагмент точно, с отступами.');
            if (count > 1 && !args.replace_all)
                throw new Error('old_string встречается ' + count + ' раз — добавь контекста для однозначности или replace_all:true');
            let after = args.replace_all ? text.split(oldS).join(String(args.new_string)) : text.replace(oldS, () => String(args.new_string));
            if (isSignableDocPath(file.path) && hasAgentDocContext(ctx)) {
                const crlf = before.includes('\r\n');
                after = signDocumentText(after, await buildDocSignature(ctx), file.path);
                if (crlf)
                    after = after.replace(/\n/g, '\r\n');
            }
            const out = before.includes('\r\n') && !after.includes('\r\n') ? after.replace(/\n/g, '\r\n') : after;
            const saveParams = { post: out };
            if (ctx?.task?.path)
                saveParams.mainContext = ctx.task.path;
            const pre = await beforeWrite(file);
            const log = await callAs(file, 'save', saveParams, ctx);
            if (ctx.entry) {
                ctx.entry.path = file.path;
                ctx.entry.snapshot = log?.logFullPath || log?.path || undefined;
                if (log?.mediaKind)
                    ctx.entry.mediaKind = log.mediaKind;
                ctx.entry.diff = lineDiff(text, after);
            }
            await trackWrite(ctx, file.path, log, pre);
            if (shouldInvalidate(file.path))
                await invalidateWorkCaches(file.path);
            return 'изменён ' + file.path + ' (замен: ' + (args.replace_all ? count : 1) + ')';
        },
    };

export const history = {
        name: 'history',
        readonly: true,
        description: 'Версии файла (снимки истории) — для сравнения и отката.',
        parameters: {
            type: 'object',
            properties: {
                path: { type: 'string', description: 'WORK-путь файла' },
            },
            required: ['path'],
        },
        async run(args, ctx) {
            const file = await mustItem(args.path, ctx);
            if (isContainer(file))
                throw new Error('история есть у файлов');
            const hist = await file.storage_folder?.get_item?.('history');
            if (!hist)
                return 'истории нет';
            const out = [];
            for (const day of (await hist.children) || []) {
                for (const snap of (await day.children) || [])
                    out.push(snap.path);
            }
            return out.length ? out.sort().reverse().slice(0, 50).join('\n') + '\n(откат: restore с path снимка)' : 'истории нет';
        },
    };

export const restore = {
        name: 'restore',
        risk: 'write',
        target: args => String(args?.snapshot || '').replace(/\/\.([^/]+)\/history\/.*$/, '/$1'),
        description: 'Откатить файл к снимку истории (путь из history).',
        parameters: {
            type: 'object',
            properties: {
                snapshot: { type: 'string', description: 'WORK-путь снимка из history' },
            },
            required: ['snapshot'],
        },
        async run(args, ctx) {
            const snap = await mustItem(args.snapshot, ctx);
            await callAs(snap, 'restore_from_history', {}, ctx);
            return 'восстановлено из ' + snap.path;
        },
    };

export const deleteTool = {
        name: 'delete',
        risk: 'danger',
        target: target('path'),
        permission: (args, ctx) => ({ verdict: 'ask', noAlways: true, reason: 'удаление ' + absPath(args?.path, ctx) + ' необратимо' }),
        description: 'Удалить файл или элемент (необратимо, спросит человека).',
        parameters: {
            type: 'object',
            properties: {
                path: { type: 'string', description: 'WORK-путь' },
            },
            required: ['path'],
        },
        async run(args, ctx) {
            const item = await mustItem(args.path, ctx);
            if (Array.isArray(item))
                throw new Error('путь дал несколько элементов — уточни');
            // файл (не папку) можно вернуть при откате ленты: запоминаем прежнее состояние (undo.js)
            const pre = isContainer(item) ? null : await beforeWrite(item);
            const targetPath = item.path;
            const res = await callAs(item, 'delete', {}, ctx);
            recordDelete(ctx.entry, { item, pre });
            if (shouldInvalidate(targetPath))
                await invalidateWorkCaches(targetPath);
            return res;
        },
    };
