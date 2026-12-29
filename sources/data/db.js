/**
 * БД прикладных данных WORK (`./.data/work.db`, node:sqlite).
 * Источник истины для объектов справочников и операций, их версий и проводок
 * единого журнала. Метаданные (class.js) остаются файлами дерева; здесь — только
 * их кэш (`classes`, `class_tree`). В отличие от `.index/work.db` (RAG, ленты —
 * пересобираемые индексы) эту БД обязательно включать в резервную копию.
 *
 * Миграции — по `PRAGMA user_version`: каждый элемент MIGRATIONS выполняется один раз.
 */
import fs from 'node:fs';
import path from 'node:path';
import { importSqlite } from '../host/index-db.js';

export const DATA_DIR = '.data';
export const DATA_FILE = 'work.db';

/** Схема по версиям. Новая версия — новый элемент в конце; старые не правятся. */
export const MIGRATIONS = [
    // 1 — классы, объекты, версии, ссылки, полнотекстовый поиск, проводки, настройки
    `
    CREATE TABLE classes (
        cid    TEXT PRIMARY KEY,           -- стабильный id класса (CID в class.js, иначе путь)
        path   TEXT NOT NULL UNIQUE,       -- путь в дереве WORK (для показа и поиска)
        parent TEXT,                       -- cid ближайшего класса-предка по пути
        type   TEXT NOT NULL,              -- метапапка: $catalog, $operation, $account, $organization, ...
        label  TEXT NOT NULL,
        own    TEXT NOT NULL DEFAULT '{}', -- собственный слой class.js (JSON без функций и геттеров)
        hash   TEXT NOT NULL DEFAULT ''    -- хеш own: обнаружение изменений
    );
    CREATE INDEX classes_parent ON classes(parent);

    CREATE TABLE class_tree (
        ancestor   TEXT NOT NULL,
        descendant TEXT NOT NULL,
        depth      INTEGER NOT NULL,       -- 0 — сам класс
        PRIMARY KEY (ancestor, descendant)
    ) WITHOUT ROWID;
    CREATE INDEX class_tree_descendant ON class_tree(descendant, depth);

    CREATE TABLE objects (
        id      TEXT PRIMARY KEY,
        cid     TEXT NOT NULL,             -- класс-лист, в котором создан объект
        status  TEXT NOT NULL,             -- справочник: active|deleted; операция: draft|registered|cancelled
        time    INTEGER NOT NULL,          -- дата объекта (для операции — дата факта), мс
        author  TEXT,
        place   TEXT,                      -- рабочее место регистрации
        unit    TEXT,                      -- подразделение регистрации (cid структуры)
        ext_of  TEXT,                      -- запись-расширение виртуального справочника: id реального объекта
        version INTEGER NOT NULL DEFAULT 1,
        created INTEGER NOT NULL,
        updated INTEGER NOT NULL,
        body    TEXT NOT NULL DEFAULT '{}'
    );
    CREATE INDEX objects_cid_time  ON objects(cid, time);
    CREATE INDEX objects_unit_time ON objects(unit, time);
    CREATE INDEX objects_ext_of    ON objects(ext_of);

    CREATE TABLE object_versions (
        id         TEXT NOT NULL,
        version    INTEGER NOT NULL,
        valid_from INTEGER NOT NULL,       -- с какого момента действует версия, мс
        author     TEXT,
        status     TEXT NOT NULL,
        body       TEXT NOT NULL,
        PRIMARY KEY (id, version)
    ) WITHOUT ROWID;
    CREATE INDEX object_versions_valid ON object_versions(id, valid_from);

    CREATE TABLE refs (
        obj_id  TEXT NOT NULL,
        field   TEXT NOT NULL,             -- поле (для табличной части — 'таблица.поле')
        row     INTEGER NOT NULL DEFAULT -1,
        ref_id  TEXT NOT NULL,
        ref_cid TEXT
    );
    CREATE INDEX refs_obj ON refs(obj_id);
    CREATE INDEX refs_ref ON refs(ref_id);

    -- rowid строки поиска = rowid объекта (удаление и замена — по ключу, без прохода таблицы)
    CREATE VIRTUAL TABLE objects_fts USING fts5(
        text,
        tokenize = 'unicode61 remove_diacritics 2'
    );

    CREATE TABLE entries (
        id         INTEGER PRIMARY KEY,
        op_id      TEXT NOT NULL,
        op_version INTEGER NOT NULL,
        op_cid     TEXT NOT NULL,
        rule       TEXT NOT NULL,
        row        INTEGER NOT NULL DEFAULT -1, -- строка табличной части (each) или -1
        time       INTEGER NOT NULL,
        debit_cid  TEXT NOT NULL,
        credit_cid TEXT NOT NULL,
        amount     INTEGER NOT NULL DEFAULT 0,  -- копейки; сторно — с обратным знаком
        qty        REAL NOT NULL DEFAULT 0,     -- в базовой единице
        qty2       REAL NOT NULL DEFAULT 0,     -- второе измерение (масса/объём)
        doc_qty    REAL,
        doc_unit   TEXT,
        author     TEXT,
        place      TEXT,
        unit       TEXT,
        storno     INTEGER NOT NULL DEFAULT 0,
        created    INTEGER NOT NULL
    );
    CREATE INDEX entries_debit  ON entries(debit_cid, time);
    CREATE INDEX entries_credit ON entries(credit_cid, time);
    CREATE INDEX entries_unit   ON entries(unit, time);
    CREATE INDEX entries_op     ON entries(op_id);
    CREATE INDEX entries_time   ON entries(time);

    CREATE TABLE entry_analytics (
        entry_id INTEGER NOT NULL,
        side     TEXT NOT NULL CHECK (side IN ('D', 'C')),
        slot     TEXT NOT NULL,
        ref_id   TEXT NOT NULL,
        ref_cid  TEXT,
        PRIMARY KEY (entry_id, side, slot)
    ) WITHOUT ROWID;
    CREATE INDEX entry_analytics_ref ON entry_analytics(ref_id, entry_id);

    CREATE TABLE settings (
        key   TEXT PRIMARY KEY,
        value TEXT
    );
    `,
    // 2 — явная двойная запись по классам счетов ($account): отдельная запись в счёте Дебета
    //     со своими аналитиками и отдельная запись в счёте Кредита со своими аналитиками
    `
    CREATE TABLE account_entries (
        id          INTEGER PRIMARY KEY,
        entry_id    INTEGER NOT NULL,          -- общий ключ проводки (связка Дт и Кт)
        side        TEXT NOT NULL CHECK (side IN ('D', 'C')),
        account_cid TEXT NOT NULL,             -- класс счёта ($account), владеющий записью
        corr_cid    TEXT NOT NULL,             -- корреспондирующий счёт
        op_id       TEXT NOT NULL,
        op_version  INTEGER NOT NULL,
        op_cid      TEXT NOT NULL,
        rule        TEXT NOT NULL,
        row         INTEGER NOT NULL DEFAULT -1,
        time        INTEGER NOT NULL,
        debit       INTEGER NOT NULL DEFAULT 0, -- копейки
        credit      INTEGER NOT NULL DEFAULT 0, -- копейки
        qty_in      REAL NOT NULL DEFAULT 0,
        qty_out     REAL NOT NULL DEFAULT 0,
        qty2        REAL NOT NULL DEFAULT 0,
        doc_qty     REAL,
        doc_unit    TEXT,
        analytics   TEXT NOT NULL DEFAULT '{}', -- JSON аналитик ИМЕННО этого счёта { слот: ref_id }
        author      TEXT,
        place       TEXT,
        unit        TEXT,
        storno      INTEGER NOT NULL DEFAULT 0,
        created     INTEGER NOT NULL
    );
    CREATE INDEX account_entries_acc_time ON account_entries(account_cid, time);
    CREATE INDEX account_entries_entry    ON account_entries(entry_id);
    CREATE INDEX account_entries_op       ON account_entries(op_id);
    `,
    // 3 — журнал событий и лент ($class, $user, $structure, $organization) в SQLite вместо файлов .logs
    `
    CREATE TABLE IF NOT EXISTS logs (
        id        INTEGER PRIMARY KEY AUTOINCREMENT,
        feed_path TEXT NOT NULL,
        day       TEXT NOT NULL,
        time      INTEGER NOT NULL,
        sender    TEXT NOT NULL DEFAULT '',
        ext       TEXT NOT NULL DEFAULT '',
        path      TEXT NOT NULL DEFAULT '',
        stub_path TEXT NOT NULL DEFAULT '',
        body      TEXT NOT NULL DEFAULT '{}'
    );
    CREATE INDEX IF NOT EXISTS logs_feed_day_time ON logs(feed_path, day, time DESC);
    CREATE INDEX IF NOT EXISTS logs_feed_path     ON logs(feed_path, path);
    CREATE INDEX IF NOT EXISTS logs_stub_path     ON logs(stub_path);
    CREATE INDEX IF NOT EXISTS logs_path          ON logs(path);
    `,
    // 4 — покрывающие индексы для мгновенного подсчёта объектов и проводок по классам (getDbSummary)
    `
    CREATE INDEX IF NOT EXISTS objects_cid_status_ext     ON objects(cid, status, ext_of);
    CREATE INDEX IF NOT EXISTS account_entries_acc_storno ON account_entries(account_cid, storno);
    `,
    // 5 — подшивка операций (связи «Основание → Следствие» между документами, например Счёт → Платёжное поручение)
    `
    CREATE TABLE IF NOT EXISTS doc_links (
        source_id TEXT NOT NULL,
        target_id TEXT NOT NULL,
        kind      TEXT NOT NULL DEFAULT 'basis',
        note      TEXT NOT NULL DEFAULT '',
        author    TEXT,
        created   INTEGER NOT NULL,
        PRIMARY KEY (source_id, target_id)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS doc_links_source ON doc_links(source_id);
    CREATE INDEX IF NOT EXISTS doc_links_target ON doc_links(target_id);
    `,
    // 6 — ядро бесед мессенджера (DM 1:1, диалоги с Агентами $structure и группы) с непрочитанным
    `
    CREATE TABLE IF NOT EXISTS chat_threads (
        id         TEXT PRIMARY KEY,
        kind       TEXT NOT NULL,                 -- 'twin' | 'dm' | 'group'
        node_path  TEXT NOT NULL DEFAULT '',
        title      TEXT NOT NULL DEFAULT '',
        created_by TEXT NOT NULL DEFAULT '',
        created    INTEGER NOT NULL,
        updated    INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS chat_threads_kind_node ON chat_threads(kind, node_path);
    CREATE INDEX IF NOT EXISTS chat_threads_updated   ON chat_threads(updated DESC);

    CREATE TABLE IF NOT EXISTS chat_participants (
        thread_id    TEXT NOT NULL,
        uid          TEXT NOT NULL,
        role         TEXT NOT NULL DEFAULT 'member',
        last_read_id INTEGER NOT NULL DEFAULT 0,
        joined       INTEGER NOT NULL,
        PRIMARY KEY (thread_id, uid)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS chat_participants_uid ON chat_participants(uid, thread_id);

    CREATE TABLE IF NOT EXISTS chat_messages (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        thread_id   TEXT NOT NULL,
        sender      TEXT NOT NULL,
        kind        TEXT NOT NULL DEFAULT 'text',
        content     TEXT NOT NULL DEFAULT '',
        reply_to    INTEGER,
        mentions    TEXT NOT NULL DEFAULT '[]',
        attachments TEXT NOT NULL DEFAULT '[]',
        task_path   TEXT NOT NULL DEFAULT '',
        meta        TEXT NOT NULL DEFAULT '{}',
        created     INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS chat_messages_thread_id ON chat_messages(thread_id, id DESC);
    `,
    // 7 — кэш ветки $folder/$class каждого класса для сборки схемы по единому механизму наследования
    `
    ALTER TABLE classes ADD COLUMN branch TEXT NOT NULL DEFAULT '{}';
    `,
    // 8 — индекс ленты логов по времени для курсорной пагинации мессенджера (limit/before/after без скана дней)
    `
    CREATE INDEX IF NOT EXISTS logs_feed_time ON logs(feed_path, time DESC, id DESC);
    `,
    // 9 — очередь отложенной межсерверной доставки (/NODES Outbox), транзитный Relay Mailbox (для узлов за NAT) и архив обращений поддержки
    `
    CREATE TABLE IF NOT EXISTS node_outbox (
        id          TEXT PRIMARY KEY,
        target_id   TEXT NOT NULL,
        target_origin TEXT NOT NULL DEFAULT '',
        target_path TEXT NOT NULL DEFAULT '/',
        method      TEXT NOT NULL,
        params      TEXT NOT NULL DEFAULT '{}',
        body        TEXT NOT NULL DEFAULT '',
        actor       TEXT NOT NULL DEFAULT '',
        actor_label TEXT NOT NULL DEFAULT '',
        roles       TEXT NOT NULL DEFAULT '[]',
        status      TEXT NOT NULL DEFAULT 'queued',
        attempts    INTEGER NOT NULL DEFAULT 0,
        next_try_at INTEGER NOT NULL DEFAULT 0,
        last_error  TEXT NOT NULL DEFAULT '',
        meta        TEXT NOT NULL DEFAULT '{}',
        created     INTEGER NOT NULL,
        updated     INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS node_outbox_pending ON node_outbox(status, next_try_at);

    CREATE TABLE IF NOT EXISTS node_relay_mailbox (
        id           TEXT PRIMARY KEY,
        to_node      TEXT NOT NULL,
        from_node    TEXT NOT NULL,
        kind         TEXT NOT NULL DEFAULT 'envelope',
        payload      TEXT NOT NULL,
        signature    TEXT NOT NULL DEFAULT '',
        created      INTEGER NOT NULL,
        delivered_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS node_relay_to ON node_relay_mailbox(to_node, delivered_at, created);

    CREATE TABLE IF NOT EXISTS support_tickets (
        ticket_id      TEXT PRIMARY KEY,
        owner_uid      TEXT NOT NULL,
        owner_name     TEXT NOT NULL DEFAULT '',
        owner_email    TEXT NOT NULL DEFAULT '',
        target_node_id TEXT NOT NULL DEFAULT '',
        target_origin  TEXT NOT NULL DEFAULT '',
        hub_url        TEXT NOT NULL DEFAULT '',
        access_key     TEXT NOT NULL DEFAULT '',
        status         TEXT NOT NULL DEFAULT 'open',
        category       TEXT NOT NULL DEFAULT '',
        severity       TEXT NOT NULL DEFAULT '',
        ai_summary     TEXT NOT NULL DEFAULT '{}',
        tech_context   TEXT NOT NULL DEFAULT '{}',
        messages       TEXT NOT NULL DEFAULT '[]',
        remote_state   TEXT NOT NULL DEFAULT '{}',
        unread_count   INTEGER NOT NULL DEFAULT 0,
        last_read_at   INTEGER NOT NULL DEFAULT 0,
        created_at     INTEGER NOT NULL,
        updated_at     INTEGER NOT NULL,
        synced_at      INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS support_tickets_owner  ON support_tickets(owner_uid, updated_at DESC);
    CREATE INDEX IF NOT EXISTS support_tickets_status ON support_tickets(status, updated_at DESC);
    `,
    // 10 — общие закрепления задач (.task) в чате узла ($structure)
    `
    CREATE TABLE IF NOT EXISTS task_pins (
        node_path TEXT NOT NULL,
        task_path TEXT NOT NULL,
        pinned_by TEXT NOT NULL DEFAULT '',
        title     TEXT NOT NULL DEFAULT '',
        created   INTEGER NOT NULL,
        PRIMARY KEY (node_path, task_path)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS task_pins_node ON task_pins(node_path, created DESC);
    `,
    // 11 — владелец объекта (режим byOwner классов данных): отдельный от автора атрибут owner
    `
    ALTER TABLE objects ADD COLUMN owner TEXT;
    UPDATE objects SET owner = author WHERE owner IS NULL;
    CREATE INDEX IF NOT EXISTS objects_cid_owner ON objects(cid, owner);
    `,
    // 12 — точечный доступ к конкретному объекту (владелец делится своим объектом с другим пользователем)
    `
    CREATE TABLE IF NOT EXISTS object_shares (
        oid     TEXT NOT NULL,
        uid     TEXT NOT NULL,
        access  TEXT NOT NULL CHECK (access IN ('read', 'write')),
        by      TEXT,
        created INTEGER NOT NULL,
        expires TEXT,
        PRIMARY KEY (oid, uid)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS object_shares_uid ON object_shares(uid, access);
    `,
    // 13 — журнал изменений данных/классов БД (ядро): авторитетный источник событий для событийного gate
    `
    CREATE TABLE IF NOT EXISTS change_journal (
        seq    INTEGER PRIMARY KEY AUTOINCREMENT,
        at     INTEGER NOT NULL,
        kind   TEXT NOT NULL DEFAULT 'data',
        path   TEXT NOT NULL DEFAULT '/',
        detail TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS change_journal_path_at ON change_journal(path, at);
    `,
];

/** Применить недостающие миграции. @returns {number} версия схемы после миграции */
export function migrate(db) {
    const current = db.prepare('PRAGMA user_version').get().user_version;
    for (let v = current; v < MIGRATIONS.length; v++) {
        tx(db, () => {
            db.exec(MIGRATIONS[v]);
            db.exec(`PRAGMA user_version = ${v + 1}`);
        });
    }
    return MIGRATIONS.length;
}

/**
 * Открыть БД данных и привести схему к текущей версии.
 * @param {string} [file] Путь к файлу или ':memory:' (тесты). По умолчанию `./.data/work.db`.
 * @param {string} [basePath] WORK-путь проекта (для журнала изменений); пусто — корневая БД.
 * @returns {Promise<import('node:sqlite').DatabaseSync>}
 */
export async function openDataDb(file = path.resolve(DATA_DIR, DATA_FILE), basePath = '') {
    const { DatabaseSync } = await importSqlite();
    if (file !== ':memory:')
        fs.mkdirSync(path.dirname(file), { recursive: true });
    const db = new DatabaseSync(file);
    db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000; PRAGMA temp_store = MEMORY; PRAGMA cache_size = -32000; PRAGMA mmap_size = 268435456;');
    migrate(db);
    dbPaths.set(db, normalizeDbBase(basePath));
    journalReady.add(db);
    return db;
}

/** Нормализовать WORK-путь БД для журнала: пусто/корень → '/'. */
function normalizeDbBase(basePath) {
    const clean = String(basePath ?? '').trim().replace(/\\/g, '/').replace(/\/+$/, '');
    return clean || '/';
}

const dbPaths = new WeakMap();
const journalReady = new WeakSet();
const journalWrites = new WeakMap();
const JOURNAL_MAX_ROWS = 5000;

/**
 * Записать изменение данных/классов в журнал БД (ядро). Журнал — источник значимых событий
 * для событийного gate обзоров: авторитетная запись «что и когда изменилось», без LLM.
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{ kind?: 'data'|'classes'|string, path?: string, detail?: string, at?: number }} [change]
 * @returns {boolean}
 */
export function recordChange(db, { kind = 'data', path: p = '', detail = '', at = Date.now() } = {}) {
    if (!db || !journalReady.has(db))
        return false;
    try {
        db.prepare('INSERT INTO change_journal(at, kind, path, detail) VALUES(?, ?, ?, ?)').run(
            Number(at) || Date.now(),
            String(kind || 'data').slice(0, 40),
            String(p || dbPaths.get(db) || '/').slice(0, 400),
            String(detail || '').slice(0, 300),
        );
    }
    catch {
        return false;
    }
    const n = (journalWrites.get(db) || 0) + 1;
    journalWrites.set(db, n);
    if (n % 500 === 0) {
        try { db.prepare('DELETE FROM change_journal WHERE seq <= (SELECT MAX(seq) FROM change_journal) - ?').run(JOURNAL_MAX_ROWS); }
        catch { /* ignore */ }
    }
    return true;
}

/** Сколько изменений журнала записано для базы/пути после `since` (мс). */
export function countChangesSince(db, basePath, since = 0) {
    if (!db)
        return 0;
    try {
        const row = db.prepare('SELECT COUNT(*) AS n FROM change_journal WHERE path = ? AND at > ?').get(normalizeDbBase(basePath), Number(since) || 0);
        return Number(row?.n || 0);
    }
    catch {
        return 0;
    }
}

let opened = null;
let openedFile = '';
const openedByBase = new Map();

/**
 * Путь к файлу БД конкретного проекта (`db: true`):
 * `<Проект>/$project/#system/work.db`.
 * Для пустого basePath (режим по умолчанию) — `./.data/work.db`.
 */
const DB_META_DIR = '$project';

export function baseDbFile(rootDir = process.cwd(), basePath = '') {
    const norm = String(basePath ?? '').trim().replace(/\/+$/, '');
    if (norm && norm !== '/') {
        const rel = norm.replace(/^\/+/, '');
        return path.resolve(rootDir, rel, DB_META_DIR, '#system', DATA_FILE);
    }
    return path.resolve(rootDir, DATA_DIR, DATA_FILE);
}

/**
 * Найти путь ближайшего вверх проекта (узла с БД) для `pathStr` на диске `rootDir`.
 * Поддерживает вложенные подпроекты любой глубины.
 */
export function findNearestDbRootSync(pathStr, rootDir = process.cwd()) {
    const clean = String(pathStr ?? '').trim().replace(/\\/g, '/').replace(/\/+$/, '');
    if (!clean || clean === '/')
        return '';
    const segs = clean.split('/').filter(Boolean);
    for (let i = segs.length; i >= 1; i--) {
        if (segs[i - 1].startsWith('$'))
            continue;
        const candidate = path.resolve(rootDir, ...segs.slice(0, i), DB_META_DIR);
        try {
            if (fs.existsSync(candidate))
                return '/' + segs.slice(0, i).join('/');
        }
        catch { /* ignore */ }
    }
    return '';
}

/**
 * Список путей всех предков-проектов от корневого к ближайшему (включая `basePath`).
 */
export function ancestorDbRootsSync(basePath, rootDir = process.cwd()) {
    const clean = String(basePath ?? '').trim().replace(/\\/g, '/').replace(/\/+$/, '');
    if (!clean || clean === '/')
        return [];
    const segs = clean.split('/').filter(Boolean);
    const out = [];
    for (let i = 1; i <= segs.length; i++) {
        if (segs[i - 1].startsWith('$'))
            continue;
        const p = '/' + segs.slice(0, i).join('/');
        const candidate = path.resolve(rootDir, ...segs.slice(0, i), DB_META_DIR);
        try {
            if (fs.existsSync(candidate) || p === clean)
                out.push(p);
        }
        catch {
            if (p === clean)
                out.push(p);
        }
    }
    return out;
}

/**
 * БД данных проекта ($project) или сервера по умолчанию.
 * @param {string} [basePath] Путь проекта (например, '/PROJECTS/Demo'); пусто — дефолтная БД
 * @param {string} [rootDir] Корневая директория сервера (по умолчанию process.cwd())
 */
export async function dataDb(basePath = '', rootDir = process.cwd()) {
    const key = String(basePath ?? '').trim().replace(/\/+$/, '');
    const file = baseDbFile(rootDir, key);
    if (!key) {
        if (opened && openedFile === file)
            return opened;
        const existing = openedByBase.get(file);
        if (existing) {
            openedFile = file;
            opened = existing;
            return opened;
        }
        openedFile = file;
        opened = openDataDb(file, '');
        openedByBase.set(file, opened);
        return opened;
    }
    let p = openedByBase.get(file) || openedByBase.get(key);
    if (!p) {
        p = openDataDb(file, key);
        openedByBase.set(key, p);
        openedByBase.set(file, p);
    }
    return p;
}

/**
 * Сбросить WAL-журнал БД организации в основной файл `work.db` перед архивацией.
 * @param {string} basePath Путь организации (например, '/ORGANIZATIONS/Деловая сфера')
 */
export async function checkpointBaseDb(basePath = '', rootDir = process.cwd()) {
    const key = String(basePath ?? '').trim().replace(/\/+$/, '');
    const file = baseDbFile(rootDir, key);
    if (!fs.existsSync(file))
        return;
    const p = openedByBase.get(file) || openedByBase.get(key);
    if (p) {
        const db = await p;
        try { db.exec('PRAGMA wal_checkpoint(TRUNCATE);'); } catch { /* ignore */ }
        return;
    }
    if (fs.existsSync(file + '-wal')) {
        const db = await openDataDb(file);
        try { db.exec('PRAGMA wal_checkpoint(TRUNCATE);'); } catch { /* ignore */ }
        try { db.close(); } catch { /* ignore */ }
    }
}

/**
 * Закрыть соединение с БД конкретной организации (перед перезаписью из архива).
 * @param {string} basePath Путь организации
 */
export async function closeBaseDb(basePath = '', rootDir = process.cwd()) {
    const key = String(basePath ?? '').trim().replace(/\/+$/, '');
    const file = baseDbFile(rootDir, key);
    const p = openedByBase.get(file) || openedByBase.get(key);
    if (!p)
        return;
    openedByBase.delete(key);
    openedByBase.delete(file);
    try {
        const db = await p;
        try { db.exec('PRAGMA wal_checkpoint(TRUNCATE);'); } catch { /* ignore */ }
        db.close();
    }
    catch { /* ignore */ }
}

/** Закрыть открытые БД данных (тесты, остановка сервера). */
export async function closeDataDb() {
    const p = opened;
    opened = null;
    openedFile = '';
    const list = new Set(openedByBase.values());
    if (p)
        list.add(p);
    openedByBase.clear();
    for (const dbPromise of list) {
        try { (await dbPromise).close(); } catch { /* ignore */ }
    }
}

/** Значение настройки (JSON) или undefined. */
export function getSetting(db, key) {
    const r = db.prepare('SELECT value FROM settings WHERE key = ?').get(String(key));
    return r ? JSON.parse(r.value) : undefined;
}

/** Записать настройку; null/undefined — удалить. */
export function setSetting(db, key, value) {
    if (value === undefined || value === null)
        db.prepare('DELETE FROM settings WHERE key = ?').run(String(key));
    else
        db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
            .run(String(key), JSON.stringify(value));
}

const depth = new WeakMap();
const dataGenerations = new WeakMap();

/** Поколение прикладных данных БД: растёт при каждом успешном COMMIT транзакции. */
export function dataGeneration(db) {
    return dataGenerations.get(db) || 0;
}

/** Принудительно увеличить поколение прикладных данных БД. */
export function bumpDataGeneration(db) {
    const next = (dataGenerations.get(db) || 0) + 1;
    dataGenerations.set(db, next);
    return next;
}

/**
 * Выполнить fn в транзакции. Вложенный вызов — точка сохранения (SAVEPOINT),
 * поэтому владельцы могут вызывать друг друга, не заботясь о внешней транзакции.
 * Успешный COMMIT верхнего уровня пишется в журнал изменений (change_journal) —
 * если не отключено `journal: false` (например, синхронизация кэша классов пишет свой вид).
 * @template T
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {() => T} fn Синхронная функция (node:sqlite синхронный)
 * @param {{ journal?: boolean }} [opts]
 * @returns {T}
 */
export function tx(db, fn, opts = {}) {
    const level = depth.get(db) || 0;
    const sp = 'sp' + level;
    db.exec(level ? `SAVEPOINT ${sp}` : 'BEGIN IMMEDIATE');
    depth.set(db, level + 1);
    try {
        const res = fn();
        if (typeof res?.then === 'function')
            throw new Error('tx: функция транзакции должна быть синхронной');
        db.exec(level ? `RELEASE ${sp}` : 'COMMIT');
        if (!level) {
            bumpDataGeneration(db);
            if (opts.journal !== false)
                recordChange(db, { kind: 'data' });
        }
        return res;
    }
    catch (e) {
        db.exec(level ? `ROLLBACK TO ${sp}; RELEASE ${sp}` : 'ROLLBACK');
        throw e;
    }
    finally {
        depth.set(db, level);
    }
}
