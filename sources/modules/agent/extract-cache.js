/**
 * Контент-кэш базового распознавания файлов (sha256 + версия экстрактора).
 * Живёт в общей служебной БД индексов `.index/work.db` рядом с RAG:
 * одинаковые фото/сканы, переложенные в другую папку или задачу, не распознаются заново.
 *
 * Таблица намеренно отделена от rag_docs: это не документы индекса, а сырой
 * текст/описание, полученные локальным экстрактором или vision-моделью.
 *
 * Если node:sqlite недоступен, вызывающая сторона использует файловый fallback
 * в служебной папке задачи (см. file-pipeline.js).
 */
import { indexDb, registerSchema } from '../../host/index-db.js';
import { log } from './log.js';

export const EXTRACTOR_VERSION = 'file-pipeline-v1';

registerSchema(`
CREATE TABLE IF NOT EXISTS file_extract_cache(
    sha256 TEXT NOT NULL,
    extractor TEXT NOT NULL,
    kind TEXT,
    text TEXT NOT NULL,
    meta TEXT,
    updated_at INTEGER,
    PRIMARY KEY (sha256, extractor)
);
`);

/** Прочитать кэш по sha256 (null — нет записи/БД недоступна). */
export async function getCachedExtraction(sha256, extractor = EXTRACTOR_VERSION) {
    const key = String(sha256 || '').trim();
    const version = String(extractor || EXTRACTOR_VERSION);
    if (!key)
        return null;
    try {
        const db = await indexDb();
        if (!db)
            return null;
        const row = db.prepare('SELECT sha256, extractor, kind, text, meta, updated_at FROM file_extract_cache WHERE sha256 = ? AND extractor = ?').get(key, version);
        if (!row)
            return null;
        let meta = null;
        try {
            meta = row.meta ? JSON.parse(String(row.meta)) : null;
        }
        catch { /* ignore */ }
        return {
            sha256: String(row.sha256),
            extractor: String(row.extractor),
            kind: String(row.kind || ''),
            text: String(row.text || ''),
            meta,
            updatedAt: Number(row.updated_at) || 0,
        };
    }
    catch (e) {
        log.debug('extract-cache.get', e);
        return null;
    }
}

export const EXTRACT_CACHE_MAX_ROWS = Math.max(100, Number(process.env.WORK_EXTRACT_CACHE_MAX_ROWS) || 20_000);
let putsSincePrune = 0;

/** Удалить самые старые записи при переполнении (кэш — производные данные, не архив). */
export async function pruneExtractCache(maxRows = EXTRACT_CACHE_MAX_ROWS) {
    try {
        const db = await indexDb();
        if (!db)
            return 0;
        const limit = Math.max(10, Number(maxRows) || EXTRACT_CACHE_MAX_ROWS);
        const row = db.prepare('SELECT COUNT(*) AS n FROM file_extract_cache').get();
        const total = Number(row?.n) || 0;
        if (total <= limit)
            return 0;
        const remove = Math.min(total - limit, Math.max(100, Math.floor(limit * 0.1)));
        db.prepare(`DELETE FROM file_extract_cache WHERE rowid IN (
            SELECT rowid FROM file_extract_cache ORDER BY updated_at ASC LIMIT ?
        )`).run(remove);
        return remove;
    }
    catch (e) {
        log.debug('extract-cache.prune', e);
        return 0;
    }
}

/** Записать кэш (идемпотентно по sha256 + extractor). */
export async function putCachedExtraction(sha256, { kind = 'text', text = '', meta = null, extractor = EXTRACTOR_VERSION } = {}) {
    const key = String(sha256 || '').trim();
    const version = String(extractor || EXTRACTOR_VERSION);
    if (!key)
        return false;
    try {
        const db = await indexDb();
        if (!db)
            return false;
        db.prepare(`INSERT INTO file_extract_cache(sha256, extractor, kind, text, meta, updated_at)
            VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT(sha256, extractor) DO UPDATE SET kind=excluded.kind, text=excluded.text,
                meta=excluded.meta, updated_at=excluded.updated_at`)
            .run(key, version, String(kind || 'text'), String(text || ''), meta ? JSON.stringify(meta) : null, Date.now());
        if (++putsSincePrune >= 256) {
            putsSincePrune = 0;
            await pruneExtractCache();
        }
        return true;
    }
    catch (e) {
        log.debug('extract-cache.put', e);
        return false;
    }
}

/** Удалить запись (например, при force-повторе). */
export async function dropCachedExtraction(sha256, extractor = EXTRACTOR_VERSION) {
    const key = String(sha256 || '').trim();
    if (!key)
        return false;
    try {
        const db = await indexDb();
        if (!db)
            return false;
        db.prepare('DELETE FROM file_extract_cache WHERE sha256 = ? AND extractor = ?').run(key, String(extractor || EXTRACTOR_VERSION));
        return true;
    }
    catch (e) {
        log.debug('extract-cache.drop', e);
        return false;
    }
}

/** Проверка кэша без БД (для тестов/диагностики). */
export async function extractCacheStats() {
    try {
        const db = await indexDb();
        if (!db)
            return { available: false, rows: 0 };
        const row = db.prepare('SELECT COUNT(*) AS n FROM file_extract_cache').get();
        return { available: true, rows: Number(row?.n) || 0 };
    }
    catch (e) {
        log.debug('extract-cache.stats', e);
        return { available: false, rows: 0 };
    }
}
