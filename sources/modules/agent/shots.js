// @ts-check
/**
 * Файлы скриншотов задачи (вынос base64 из тела .task).
 *
 * Снимки компьютера/документов раньше хранились data-URL прямо в JSON задачи — тело
 * раздувалось до мегабайт и роняло форму по OOM. Теперь в ленте лежит только WORK-путь
 * (`entry.images[].path`), а байты — обычным файлом в папке задачи (`task.storage_folder`),
 * как вложения и generate_image. В контекст модели они попадают через resolveShotUrls
 * (loop.js) дозагрузкой по пути, в UI — через fileUrl(path).
 *
 * Запись эфемерная: БЕЗ history-снимка и БЕЗ undo-трекинга (снимки не засоряют историю
 * и откат). Поэтому байты пишутся напрямую в подпапку расширения storage_folder, минуя
 * save_file/save_to_history. Удаление (GC) — только файлов снимков этой задачи.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { log } from './log.js';

let shotSeq = 0;

/** Уникальное имя файла снимка (расширение .png — снимки всегда PNG, см. normalizeShots). */
export function shotFileName() {
    return `shot-${Date.now()}-${++shotSeq}-${Math.random().toString(36).slice(2, 6)}.png`;
}

/**
 * Сохранить PNG-снимок в папку задачи (storage_folder) без history и undo.
 * @param {Buffer} buf  байты PNG
 * @param {object} ctx  контекст вызова (нужен ctx.task.storage_folder)
 * @returns {Promise<string|null>} WORK-путь файла или null (нет папки / не удалось) — вызывающий делает fallback на data-URL
 */
export async function saveShotFile(buf, ctx) {
    const storage = ctx?.task?.storage_folder;
    if (!storage?.dir || !Buffer.isBuffer(buf) || !buf.length)
        return null;
    try {
        // подпапка по расширению — тот же маршрут, что у вложений/generate_image (getFolderToSaveFile)
        const target = await storage.getFolderToSaveFile({ filename: 'shot.png' });
        if (!target?.dir)
            return null;
        const name = shotFileName();
        fs.mkdirSync(target.dir, { recursive: true });
        await fsp.writeFile(path.join(target.dir, name), buf);
        // сброс кэшей дерева, чтобы get_item/loadImage/HTTP сразу видели новый файл
        target.reset?.();
        storage.reset?.();
        storage.parent?.reset?.();
        return target.path + '/' + name;
    }
    catch (e) {
        log.debug('shot.save', e?.message || e);
        return null;
    }
}

/**
 * Собрать WORK-пути снимков (images[].path) из ленты, включая вложенные ленты субагентов.
 * data-URL (старый формат) не собирается — удалять нечего.
 * @param {Array} items
 * @returns {string[]}
 */
export function shotPathsOf(items) {
    const out = [];
    const walk = list => {
        for (const it of list || []) {
            if (it?.type !== 'assistant')
                continue;
            for (const t of it.tools || []) {
                for (const s of t?.images || [])
                    if (typeof s?.path === 'string' && s.path)
                        out.push(s.path);
                if (Array.isArray(t?.items))
                    walk(t.items);
            }
        }
    };
    walk(items);
    return out;
}

/**
 * Ленивая миграция старых скриншотов: data-URL в теле задачи → файлы в папке задачи.
 * Тело облегчается ДО возврата клиенту (тяжёлый base64 не едет на клиент — критично для
 * устройств с ограниченной памятью). Идёт рекурсивно по вложенным лентам субагентов.
 * Не удалось сохранить файл — снимок остаётся data-URL (надёжность). Возвращает true, если что-то изменено.
 * @param {object} body  тело задачи
 * @param {object} task  элемент .task (ctx.task.storage_folder для записи)
 * @returns {Promise<boolean>}
 */
export async function migrateShotsToFiles(body, task) {
    const PREFIX = 'data:image/png;base64,';
    const ctx = { task };
    let changed = false;
    const walk = async list => {
        for (const it of list || []) {
            if (it?.type !== 'assistant')
                continue;
            for (const t of it.tools || []) {
                for (const s of t?.images || []) {
                    if (typeof s?.url !== 'string' || !s.url.startsWith(PREFIX) || s.path)
                        continue;
                    try {
                        const buf = Buffer.from(s.url.slice(PREFIX.length), 'base64');
                        const p = await saveShotFile(buf, ctx);
                        if (p) {
                            s.path = p;
                            delete s.url;
                            changed = true;
                        }
                    }
                    catch (e) { log.debug('shot.migrate', e?.message || e); }
                }
                if (Array.isArray(t?.items))
                    await walk(t.items);
            }
        }
    };
    await walk(body?.items);
    return changed;
}

/**
 * GC: удалить файлы снимков этой задачи (только под storage_folder, только .png).
 * Массив `paths` опустошается (drain) — повторный вызов безопасен. Ошибка удаления не роняет цикл.
 * @param {string[]} paths
 * @param {object} task  элемент .task (для границы storage_folder)
 */
export async function deleteShotFiles(paths, task) {
    if (!Array.isArray(paths) || !paths.length)
        return;
    const list = paths.splice(0, paths.length);
    const storagePath = task?.storage_folder?.path || '';
    if (!storagePath)
        return;
    for (const p of list) {
        if (typeof p !== 'string' || !p.startsWith(storagePath + '/') || !/\.png$/i.test(p))
            continue;
        try {
            const item = await globalThis.WORK?.get_item?.(p);
            // defense-in-depth: резолвленный путь должен остаться под storage_folder этой задачи
            // (защита от ~-шага в отредактированном владельцем теле, уводящего в шаблонный слой)
            const resolved = typeof item?.path === 'string' ? item.path : '';
            if (item && !Array.isArray(item) && item.dir && resolved.startsWith(storagePath + '/')) {
                await fsp.rm(item.dir, { force: true });
                item.parent?.reset?.();
            }
        }
        catch (e) { log.debug('shot.gc', p, e?.message || e); }
    }
}
