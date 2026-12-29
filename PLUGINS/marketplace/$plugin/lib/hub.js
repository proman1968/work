/**
 * Серверный движок центрального модуля «Маркетплейс WORK» и кошелька `work-wallet`.
 *
 * Реализует:
 *  - реестр опубликованных модулей и версий (gzip-архивы + SHA-256);
 *  - двойную запись `work-wallet` в SQLite (счета: wallet:<accountId>, platform:commission,
 *    payouts:pending, payouts:paid, topups:external; исправление только сторно);
 *  - покупку модулей с атомарным расщеплением (70% автору / 30% комиссия платформы);
 *  - выпуск криптографически подписанных Ed25519 лицензий (`WORK-MOD-LIC-v1`);
 *  - заявки на вывод средств в фиат (от 1 000 ₽) с резервированием и сторно при отказе;
 *  - загрузку официального каталога модулей (с флагом `excludeFromDistro: true`) в витрину.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import AdmZip from 'adm-zip';
import { DatabaseSync } from 'node:sqlite';
import {
    BUNDLE_FORMAT,
    ZIP_BUNDLE_FORMAT,
    DEFAULT_MODULE_PRICE,
    MIN_AUTHOR_MODULE_PRICE,
    DEFAULT_COMMISSION_RATE,
    MIN_WITHDRAWAL_AMOUNT,
    normalizeItemKind,
    normalizePricingPolicy,
    computePricingQuote,
    computePricingSplit,
    verifyPluginAuthorship,
    isZipBuffer,
    slugifyModuleId,
    findMetaDirName,
    readClassObject,
    packModuleZip,
    scanDirectoryForSecrets,
    hasExcludeFromDistroFlagSync,
    isExcludedRelativePath,
    moderateModuleFiles,
    streamFileWithRange,
} from '../../../../sources/modules/marketplace/index.js';
import { CLASS_ARCHIVE_MANIFEST, buildArchiveFilename } from '../../../../sources/server/class/archive.js';
import { parseClassVersion } from '../../../../sources/server/class/version.js';
import {
    parseOwnerAccessToken,
    verifyOwnerAccessToken,
    signModuleLicense,
    MODULE_LICENSE_PROTOCOL,
    MODULE_LICENSE_PROTOCOL_V2,
} from '../../../../sources/modules/license/index.js';
import { verify as verifyNodeSig } from '../../../../sources/modules/nodes/identity.js';

const ACCOUNT_COMMISSION = 'platform:commission';
const ACCOUNT_TOPUPS = 'topups:external';
const ACCOUNT_PAYOUTS_PENDING = 'payouts:pending';
const ACCOUNT_PAYOUTS_PAID = 'payouts:paid';
const walletAccount = (accountId) => `wallet:${String(accountId || '').trim()}`;

/** Получить или создать dev/runtime пару ключей Ed25519 для подписи лицензий хаба. */
export function resolveHubAuthorityKeys({
    privateKey = '',
    publicKey = '',
    secretFile = '',
    authorityKeyFile = '',
    allowAutoGenerate = false,
} = {}) {
    const envPriv = process.env.WORK_AUTHORITY_PRIVATE_KEY || '';
    const envPub = process.env.WORK_AUTHORITY_PUBLIC_KEY || '';
    if (privateKey) {
        const pub = publicKey || derivePublicFromPrivate(privateKey);
        return { privateKey, publicKey: pub };
    }
    if (envPriv) {
        const pub = envPub || derivePublicFromPrivate(envPriv);
        return { privateKey: envPriv, publicKey: pub };
    }
    if (authorityKeyFile && fs.existsSync(authorityKeyFile)) {
        try {
            const parsed = JSON.parse(fs.readFileSync(authorityKeyFile, 'utf-8'));
            if (parsed?.privateKey) {
                return {
                    privateKey: parsed.privateKey,
                    publicKey: parsed.publicKey || derivePublicFromPrivate(parsed.privateKey),
                };
            }
        }
        catch { /* ignore */ }
    }
    if (secretFile && fs.existsSync(secretFile)) {
        try {
            const raw = fs.readFileSync(secretFile, 'utf-8').trim();
            const cleaned = secretFile.endsWith('.js')
                ? raw.replace(/^export\s+default\s+/i, '').replace(/;\s*$/, '').trim()
                : raw;
            const parsed = JSON.parse(cleaned);
            if (parsed?.authorityPrivateKey) {
                return {
                    privateKey: parsed.authorityPrivateKey,
                    publicKey: parsed.authorityPublicKey || derivePublicFromPrivate(parsed.authorityPrivateKey),
                };
            }
        }
        catch { /* ignore */ }
    }
    if (allowAutoGenerate) {
        const pair = crypto.generateKeyPairSync('ed25519');
        const privB64 = pair.privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64');
        const pubB64 = pair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
        if (secretFile) {
            fs.mkdirSync(path.dirname(secretFile), { recursive: true });
            const obj = { authorityPrivateKey: privB64, authorityPublicKey: pubB64 };
            const body = secretFile.endsWith('.js')
                ? `export default ${JSON.stringify(obj, null, 2)};\n`
                : JSON.stringify(obj, null, 2);
            fs.writeFileSync(secretFile, body, { encoding: 'utf-8', mode: 0o600 });
        }
        return { privateKey: privB64, publicKey: pubB64 };
    }
    return { privateKey: '', publicKey: '' };
}

function derivePublicFromPrivate(privateKeyB64) {
    const priv = crypto.createPrivateKey({
        key: Buffer.from(String(privateKeyB64), 'base64'),
        format: 'der',
        type: 'pkcs8',
    });
    const pub = crypto.createPublicKey(priv);
    return pub.export({ type: 'spki', format: 'der' }).toString('base64');
}

const MARKETPLACE_TABLES = ['modules', 'module_versions', 'purchases', 'ledger_entries', 'topups', 'withdrawals', 'royalty_holds'];
const MARKETPLACE_INDEXES = ['idx_ledger_debit', 'idx_ledger_credit'];

/** Обёртка DatabaseSync: таблицы и индексы витрины переписываются с префиксом (единая work.db проекта). */
function namespaceMarketplaceDb(rawDb, prefix) {
    if (!prefix)
        return rawDb;
    const names = [...MARKETPLACE_TABLES, ...MARKETPLACE_INDEXES].join('|');
    const re = new RegExp(`\\b(${names})\\b`, 'g');
    const rewrite = (sql) => String(sql).replace(re, (m) => prefix + m);
    return {
        prepare: (sql) => rawDb.prepare(rewrite(sql)),
        exec: (sql) => rawDb.exec(rewrite(sql)),
        close: () => rawDb.close(),
    };
}

/** Перенести строки из прежней отдельной marketplace.db в таблицы единой work.db (идемпотентно). */
function migrateLegacyMarketplaceDb(rawTarget, legacyFile, prefix) {
    if (!legacyFile || !prefix || !fs.existsSync(legacyFile))
        return { rows: 0 };
    let legacy = null;
    let rows = 0;
    try {
        legacy = new DatabaseSync(legacyFile, { readOnly: true });
        const existing = new Set(legacy.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map(r => r.name));
        for (const table of MARKETPLACE_TABLES) {
            if (!existing.has(table))
                continue;
            const targetTable = prefix + table;
            const legacyCols = legacy.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name);
            const targetCols = new Set(rawTarget.prepare(`PRAGMA table_info(${targetTable})`).all().map(c => c.name));
            const cols = legacyCols.filter(c => targetCols.has(c));
            if (!cols.length)
                continue;
            const rowsList = legacy.prepare(`SELECT ${cols.join(', ')} FROM ${table}`).all();
            if (!rowsList.length)
                continue;
            const ins = rawTarget.prepare(`INSERT OR IGNORE INTO ${targetTable} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`);
            for (const row of rowsList) {
                ins.run(...cols.map(c => row[c]));
                rows += 1;
            }
        }
        return { rows };
    }
    catch (err) {
        return { rows, error: String(err?.message || err) };
    }
    finally {
        try { legacy?.close(); } catch { /* ignore */ }
    }
}

/** Создать экземпляр серверного хранилища Маркетплейса WORK и work-wallet. */
export function createMarketplaceHub({
    dataDir,
    dbPath = '',
    tablePrefix = 'hub_marketplace_',
    commissionRate = DEFAULT_COMMISSION_RATE,
    minWithdrawal = MIN_WITHDRAWAL_AMOUNT,
    authorityPrivateKey = '',
    authorityPublicKey = '',
    authorityKeyFile = '',
    secretFile = '',
    allowAutoGenerateKey = false,
    trustedOwnerPublicKey = '',
    requireModeration = false,
    autoApproveModeration = false,
    aiReviewer = null,
    royaltyHoldDays = 0,
    graceDays = 7,
    moduleLicenseProtocol = MODULE_LICENSE_PROTOCOL,
    moduleLicenseIssuer = null,
    // Единый расчётный центр: при активном плагине billing все кошельки/проводки/холды идут через его ledger.
    // Без него маркетплейс использует собственные таблицы (автономный режим/тесты).
    billingLedger = null,
} = {}) {
    if (!dataDir)
        throw new Error('Не указана директория хранения Маркетплейса (dataDir)');
    const absDataDir = path.resolve(dataDir);
    const bundlesDir = path.join(absDataDir, 'bundles');
    fs.mkdirSync(bundlesDir, { recursive: true });
    const moderationEnabled = Boolean(requireModeration);
    const autoApproveEnabled = Boolean(autoApproveModeration);

    const legacyDbFile = path.join(absDataDir, 'marketplace.db');
    const shared = Boolean(dbPath);
    const absDbPath = shared ? path.resolve(dbPath) : legacyDbFile;
    fs.mkdirSync(path.dirname(absDbPath), { recursive: true });
    const rawDb = new DatabaseSync(absDbPath);
    rawDb.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
    const prefix = shared ? String(tablePrefix || 'hub_marketplace_') : '';
    const db = namespaceMarketplaceDb(rawDb, prefix);
    // Внешний ledger billing (единый расчётный центр) — при наличии все операции кошелька делегируются ему.
    const externalLedger = billingLedger && typeof billingLedger.postLedger === 'function' ? billingLedger : null;

    db.exec(`
        CREATE TABLE IF NOT EXISTS modules (
            module_id TEXT PRIMARY KEY,
            label TEXT NOT NULL,
            icon TEXT DEFAULT '',
            color TEXT DEFAULT '',
            category TEXT DEFAULT '',
            summary TEXT DEFAULT '',
            tags_json TEXT DEFAULT '[]',
            folder_name TEXT NOT NULL,
            author_account_id TEXT NOT NULL,
            author_name TEXT DEFAULT '',
            author_node_pubkey TEXT DEFAULT '',
            price INTEGER NOT NULL DEFAULT 100,
            version TEXT NOT NULL DEFAULT '1',
            bundle_sha256 TEXT NOT NULL,
            official INTEGER NOT NULL DEFAULT 0,
            status TEXT NOT NULL DEFAULT 'active',
            sales_count INTEGER NOT NULL DEFAULT 0,
            gross_revenue INTEGER NOT NULL DEFAULT 0,
            author_revenue INTEGER NOT NULL DEFAULT 0,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS module_versions (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            module_id TEXT NOT NULL,
            version TEXT NOT NULL,
            bundle_sha256 TEXT NOT NULL,
            bundle_path TEXT NOT NULL,
            size_bytes INTEGER NOT NULL DEFAULT 0,
            file_count INTEGER NOT NULL DEFAULT 0,
            status TEXT NOT NULL DEFAULT 'active',
            report_json TEXT DEFAULT '',
            meta_json TEXT DEFAULT '',
            moderation_note TEXT DEFAULT '',
            author_node_pubkey TEXT DEFAULT '',
            created_at INTEGER NOT NULL,
            UNIQUE(module_id, version)
        );

        CREATE TABLE IF NOT EXISTS purchases (
            purchase_id TEXT PRIMARY KEY,
            module_id TEXT NOT NULL,
            buyer_account_id TEXT NOT NULL,
            buyer_node_fingerprint TEXT DEFAULT '',
            author_account_id TEXT NOT NULL,
            price INTEGER NOT NULL,
            commission_amount INTEGER NOT NULL,
            author_amount INTEGER NOT NULL,
            license_json TEXT NOT NULL,
            created_at INTEGER NOT NULL,
            charge_id TEXT NOT NULL DEFAULT ''
        );

        CREATE TABLE IF NOT EXISTS ledger_entries (
            entry_id TEXT PRIMARY KEY,
            debit_account TEXT NOT NULL,
            credit_account TEXT NOT NULL,
            amount INTEGER NOT NULL,
            kind TEXT NOT NULL,
            ref_id TEXT DEFAULT '',
            title TEXT DEFAULT '',
            storno_of TEXT DEFAULT '',
            created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_ledger_debit ON ledger_entries(debit_account);
        CREATE INDEX IF NOT EXISTS idx_ledger_credit ON ledger_entries(credit_account);

        CREATE TABLE IF NOT EXISTS topups (
            topup_id TEXT PRIMARY KEY,
            account_id TEXT NOT NULL,
            amount INTEGER NOT NULL,
            payment_method TEXT NOT NULL DEFAULT 'yookassa',
            status TEXT NOT NULL DEFAULT 'pending',
            created_at INTEGER NOT NULL,
            paid_at INTEGER
        );

        CREATE TABLE IF NOT EXISTS withdrawals (
            withdrawal_id TEXT PRIMARY KEY,
            account_id TEXT NOT NULL,
            amount INTEGER NOT NULL,
            requisites_json TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'pending',
            admin_note TEXT DEFAULT '',
            created_at INTEGER NOT NULL,
            resolved_at INTEGER
        );
    `);

    db.exec(`
        CREATE TABLE IF NOT EXISTS royalty_holds (
            hold_id TEXT PRIMARY KEY,
            account_id TEXT NOT NULL,
            author_account_id TEXT NOT NULL,
            purchase_id TEXT NOT NULL,
            amount INTEGER NOT NULL,
            status TEXT NOT NULL DEFAULT 'held',
            created_at INTEGER NOT NULL,
            release_at INTEGER NOT NULL,
            released_at INTEGER
        );
    `);

    if (prefix)
        migrateLegacyMarketplaceDb(rawDb, legacyDbFile, prefix);

    // Безопасная эволюция схемы для уже существующих БД (kind, archive_filename, moderation_note)
    const modCols = new Set(db.prepare('PRAGMA table_info(modules)').all().map(c => c.name));
    if (!modCols.has('kind'))
        db.exec("ALTER TABLE modules ADD COLUMN kind TEXT NOT NULL DEFAULT 'plugin'");
    if (!modCols.has('archive_filename'))
        db.exec("ALTER TABLE modules ADD COLUMN archive_filename TEXT DEFAULT ''");
    if (!modCols.has('moderation_note'))
        db.exec("ALTER TABLE modules ADD COLUMN moderation_note TEXT DEFAULT ''");
    if (!modCols.has('pricing_json'))
        db.exec("ALTER TABLE modules ADD COLUMN pricing_json TEXT DEFAULT ''");
    if (!modCols.has('requires_json'))
        db.exec("ALTER TABLE modules ADD COLUMN requires_json TEXT DEFAULT '[]'");
    if (!modCols.has('author_signature_json'))
        db.exec("ALTER TABLE modules ADD COLUMN author_signature_json TEXT DEFAULT ''");
    if (!modCols.has('weights_json'))
        db.exec("ALTER TABLE modules ADD COLUMN weights_json TEXT DEFAULT '[]'");
    if (!modCols.has('provider'))
        db.exec("ALTER TABLE modules ADD COLUMN provider TEXT DEFAULT ''");
    const purCols = new Set(db.prepare('PRAGMA table_info(purchases)').all().map(c => c.name));
    if (!purCols.has('status'))
        db.exec("ALTER TABLE purchases ADD COLUMN status TEXT NOT NULL DEFAULT 'active'");
    if (!purCols.has('refunded_at'))
        db.exec('ALTER TABLE purchases ADD COLUMN refunded_at INTEGER');
    if (!purCols.has('charge_id'))
        db.exec("ALTER TABLE purchases ADD COLUMN charge_id TEXT NOT NULL DEFAULT ''");
    // Возврат терминален для конкретной покупки, но не запрещает новую сделку:
    // «одна действующая покупка на пару модуль+покупатель» — частичный уникальный индекс,
    // возвращённые строки хранятся как история. Прежнее inline-UNIQUE пересоздаём миграцией.
    const purSql = String(db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'purchases'").get()?.sql || '');
    if (/UNIQUE\s*\(\s*module_id\s*,\s*buyer_account_id\s*\)/i.test(purSql)) {
        db.exec(`
            BEGIN IMMEDIATE;
            CREATE TABLE purchases_migrated (
                purchase_id TEXT PRIMARY KEY,
                module_id TEXT NOT NULL,
                buyer_account_id TEXT NOT NULL,
                buyer_node_fingerprint TEXT DEFAULT '',
                author_account_id TEXT NOT NULL,
                price INTEGER NOT NULL,
                commission_amount INTEGER NOT NULL,
                author_amount INTEGER NOT NULL,
                license_json TEXT NOT NULL,
                created_at INTEGER NOT NULL,
                status TEXT NOT NULL DEFAULT 'active',
                refunded_at INTEGER,
                charge_id TEXT NOT NULL DEFAULT ''
            );
            INSERT INTO purchases_migrated SELECT purchase_id, module_id, buyer_account_id, buyer_node_fingerprint, author_account_id, price, commission_amount, author_amount, license_json, created_at, status, refunded_at, charge_id FROM purchases;
            DROP TABLE purchases;
            ALTER TABLE purchases_migrated RENAME TO purchases;
            COMMIT;
        `);
    }
    db.exec("CREATE UNIQUE INDEX IF NOT EXISTS purchases_active_unique ON purchases(module_id, buyer_account_id) WHERE status != 'refunded'");
    // Единый ledger billing: один раз (идемпотентно) переносим прежние проводки/топоны/выводы/холды маркетплейса в billing.
    if (externalLedger && typeof externalLedger.importLegacyLedger === 'function') {
        try {
            const legacyEntries = db.prepare('SELECT * FROM ledger_entries').all();
            const legacyTopups = db.prepare('SELECT * FROM topups').all();
            const legacyWithdrawals = db.prepare('SELECT * FROM withdrawals').all();
            const legacyHolds = db.prepare('SELECT * FROM royalty_holds').all();
            if (legacyEntries.length || legacyTopups.length || legacyWithdrawals.length || legacyHolds.length)
                externalLedger.importLegacyLedger({ entries: legacyEntries, topups: legacyTopups, withdrawals: legacyWithdrawals, holds: legacyHolds });
        }
        catch { /* импорт не должен блокировать запуск хаба */ }
    }
    const verCols = new Set(db.prepare('PRAGMA table_info(module_versions)').all().map(c => c.name));
    if (!verCols.has('status'))
        db.exec("ALTER TABLE module_versions ADD COLUMN status TEXT NOT NULL DEFAULT 'active'");
    if (!verCols.has('report_json'))
        db.exec("ALTER TABLE module_versions ADD COLUMN report_json TEXT DEFAULT ''");
    if (!verCols.has('meta_json'))
        db.exec("ALTER TABLE module_versions ADD COLUMN meta_json TEXT DEFAULT ''");
    if (!verCols.has('moderation_note'))
        db.exec("ALTER TABLE module_versions ADD COLUMN moderation_note TEXT DEFAULT ''");
    if (!verCols.has('author_node_pubkey'))
        db.exec("ALTER TABLE module_versions ADD COLUMN author_node_pubkey TEXT DEFAULT ''");
    // Перенести статус старых pending/rejected-модулей на их версии (миграция прежней схемы).
    try {
        db.exec(`
            UPDATE module_versions
            SET status = (SELECT m.status FROM modules m WHERE m.module_id = module_versions.module_id)
            WHERE status = 'active'
              AND EXISTS (
                SELECT 1 FROM modules m
                WHERE m.module_id = module_versions.module_id
                  AND m.version = module_versions.version
                  AND m.status IN ('pending', 'rejected')
              )
        `);
    }
    catch { /* ignore */ }

    const keys = resolveHubAuthorityKeys({
        privateKey: authorityPrivateKey,
        publicKey: authorityPublicKey,
        authorityKeyFile,
        secretFile,
        allowAutoGenerate: allowAutoGenerateKey,
    });

    const clampCommissionRate = (r) => {
        const n = Number(r);
        if (!Number.isFinite(n) || n < 0 || n > 0.9)
            return DEFAULT_COMMISSION_RATE;
        return n;
    };
    const rate = clampCommissionRate(commissionRate);
    const minOut = Math.max(100, Math.round(Number(minWithdrawal) || MIN_WITHDRAWAL_AMOUNT));
    const holdDays = Math.max(0, Math.round(Number(royaltyHoldDays) || 0));
    const graceMs = Math.max(0, Math.round(Number(graceDays) || 0)) * 24 * 60 * 60 * 1000;
    const holdAccount = (accountId) => `royalty_hold:${String(accountId || '').trim()}`;

    function getKeys() {
        return keys;
    }

    /** Записать проводку двойной записи (Дт -> Кт). */
    function postLedger({ debitAccount, creditAccount, amount, kind, refId = '', title = '', stornoOf = '' }) {
        if (externalLedger)
            return externalLedger.postLedger({ debitAccount, creditAccount, amount, kind, refId, title, stornoOf });
        const sum = Math.round(Number(amount));
        if (!Number.isFinite(sum) || sum <= 0)
            throw new Error('Сумма проводки должна быть положительным целым числом');
        const entryId = `LED-${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
        const now = Date.now();
        db.prepare(`
            INSERT INTO ledger_entries (entry_id, debit_account, credit_account, amount, kind, ref_id, title, storno_of, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(entryId, debitAccount, creditAccount, sum, kind, String(refId), String(title), String(stornoOf), now);
        return { entryId, debitAccount, creditAccount, amount: sum, kind, refId, title, stornoOf, createdAt: now };
    }

    /** Баланс счёта кошелька `work-wallet` (Кредит - Дебет). */
    function getWalletBalance(accountId) {
        if (externalLedger)
            return externalLedger.getWalletBalance(accountId);
        const acc = walletAccount(accountId);
        const cr = db.prepare('SELECT COALESCE(SUM(amount), 0) AS s FROM ledger_entries WHERE credit_account = ?').get(acc)?.s || 0;
        const dr = db.prepare('SELECT COALESCE(SUM(amount), 0) AS s FROM ledger_entries WHERE debit_account = ?').get(acc)?.s || 0;
        return Number(cr) - Number(dr);
    }

    /** Баланс накопленной комиссии платформы. */
    function getPlatformCommissionTotal() {
        if (externalLedger)
            return externalLedger.getPlatformCommissionTotal();
        const cr = db.prepare('SELECT COALESCE(SUM(amount), 0) AS s FROM ledger_entries WHERE credit_account = ?').get(ACCOUNT_COMMISSION)?.s || 0;
        const dr = db.prepare('SELECT COALESCE(SUM(amount), 0) AS s FROM ledger_entries WHERE debit_account = ?').get(ACCOUNT_COMMISSION)?.s || 0;
        return Number(cr) - Number(dr);
    }

    /** Роялти автора на 14-дневном холде (ещё недоступны к выводу, но уже начислены). */
    function getHeldBalance(accountId) {
        if (externalLedger)
            return externalLedger.getHeldBalance(accountId);
        const acc = holdAccount(accountId);
        const cr = db.prepare('SELECT COALESCE(SUM(amount), 0) AS s FROM ledger_entries WHERE credit_account = ?').get(acc)?.s || 0;
        const dr = db.prepare('SELECT COALESCE(SUM(amount), 0) AS s FROM ledger_entries WHERE debit_account = ?').get(acc)?.s || 0;
        return Number(cr) - Number(dr);
    }

    /** Перевести созревшие роялти с холда на доступный баланс кошелька. */
    function releaseRoyaltyHolds({ now = Date.now(), accountId = '' } = {}) {
        if (externalLedger)
            return externalLedger.releaseRoyaltyHolds({ now, accountId });
        const rows = accountId
            ? db.prepare("SELECT * FROM royalty_holds WHERE status = 'held' AND account_id = ? AND release_at <= ?").all(accountId, now)
            : db.prepare("SELECT * FROM royalty_holds WHERE status = 'held' AND release_at <= ?").all(now);
        let releasedAmount = 0;
        for (const row of rows) {
            db.prepare("UPDATE royalty_holds SET status = 'released', released_at = ? WHERE hold_id = ?").run(now, row.hold_id);
            postLedger({
                debitAccount: holdAccount(row.account_id),
                creditAccount: walletAccount(row.account_id),
                amount: row.amount,
                kind: 'royalty_release',
                refId: row.hold_id,
                title: `Разблокировка роялти после 14-дневного холда (${row.purchase_id})`,
            });
            releasedAmount += Number(row.amount);
        }
        return { ok: true, releasedCount: rows.length, releasedAmount };
    }

    /** Провести пополнение кошелька `work-wallet` (Дт topups:external → Кт wallet:<accountId>). */
    function creditWallet({ accountId, amount, title = 'Пополнение work-wallet', refId = '' }) {
        if (externalLedger)
            return externalLedger.creditWallet({ accountId, amount, title, refId });
        if (!accountId)
            throw new Error('Не указан аккаунт для пополнения work-wallet');
        const entry = postLedger({
            debitAccount: ACCOUNT_TOPUPS,
            creditAccount: walletAccount(accountId),
            amount,
            kind: 'topup',
            refId,
            title,
        });
        return { ok: true, entry, balance: getWalletBalance(accountId) };
    }

    /** Создать заявку на пополнение кошелька (ЮKassa / счёт-договор). */
    function createTopupOrder({ accountId, amount, paymentMethod = 'yookassa' }) {
        if (externalLedger)
            return externalLedger.createTopupOrder({ accountId, amount, paymentMethod });
        if (!accountId)
            throw new Error('Требуется привязанный аккаунт владельца (токен owk1)');
        const sum = Math.round(Number(amount));
        if (!Number.isFinite(sum) || sum < 100)
            throw new Error('Минимальная сумма пополнения work-wallet — 100 ₽');
        const topupId = `TOP-${crypto.randomBytes(5).toString('hex').toUpperCase()}`;
        const now = Date.now();
        db.prepare(`
            INSERT INTO topups (topup_id, account_id, amount, payment_method, status, created_at)
            VALUES (?, ?, ?, ?, 'pending', ?)
        `).run(topupId, accountId, sum, String(paymentMethod || 'yookassa'), now);
        return {
            ok: true,
            topupId,
            amount: sum,
            paymentMethod,
            status: 'pending',
            message: paymentMethod === 'invoice'
                ? `Счёт на пополнение ${sum} ₽ создан (№ ${topupId}). Средства зачислятся в work-wallet после подтверждения оплаты.`
                : `Заказ на пополнение ${sum} ₽ через ЮKassa создан (№ ${topupId}).`,
        };
    }

    /** Подтвердить пополнение по заказу/счёту (администратор или вебхук оплаты). */
    function confirmTopup(topupId) {
        if (externalLedger)
            return externalLedger.confirmTopup(topupId);
        const row = db.prepare('SELECT * FROM topups WHERE topup_id = ?').get(topupId);
        if (!row)
            throw new Error('Заказ на пополнение не найден');
        if (row.status === 'paid')
            return { ok: true, alreadyPaid: true, balance: getWalletBalance(row.account_id) };
        const now = Date.now();
        db.exec('BEGIN IMMEDIATE');
        try {
            db.prepare('UPDATE topups SET status = ?, paid_at = ? WHERE topup_id = ?').run('paid', now, topupId);
            const res = creditWallet({
                accountId: row.account_id,
                amount: row.amount,
                refId: topupId,
                title: `Пополнение work-wallet (${row.payment_method}, № ${topupId})`,
            });
            db.exec('COMMIT');
            return { ok: true, topupId, balance: res.balance };
        }
        catch (err) {
            db.exec('ROLLBACK');
            throw err;
        }
    }

    /** Создать заявку на вывод из work-wallet в фиат (минимум 1 000 ₽, резервирование двойной записью). */
    function createWithdrawal({ accountId, amount, requisites = {} }) {
        if (externalLedger)
            return externalLedger.createWithdrawal({ accountId, amount, requisites });
        if (!accountId)
            throw new Error('Требуется привязанный аккаунт владельца');
        const sum = Math.round(Number(amount));
        if (!Number.isFinite(sum) || sum < minOut)
            throw new Error(`Минимальная сумма вывода из work-wallet — ${minOut} ₽`);
        const reqObj = typeof requisites === 'string' ? { details: requisites } : (requisites || {});
        if (!Object.values(reqObj).some(v => String(v || '').trim()))
            throw new Error('Укажите реквизиты для вывода (карта / СБП / ИНН и расчётный счёт)');

        db.exec('BEGIN IMMEDIATE');
        try {
            const bal = getWalletBalance(accountId);
            if (bal < sum)
                throw new Error(`Недостаточно средств в work-wallet (доступно ${bal} ₽, запрошено ${sum} ₽)`);
            const withdrawalId = `WDR-${crypto.randomBytes(5).toString('hex').toUpperCase()}`;
            const now = Date.now();
            db.prepare(`
                INSERT INTO withdrawals (withdrawal_id, account_id, amount, requisites_json, status, created_at)
                VALUES (?, ?, ?, ?, 'pending', ?)
            `).run(withdrawalId, accountId, sum, JSON.stringify(reqObj), now);
            postLedger({
                debitAccount: walletAccount(accountId),
                creditAccount: ACCOUNT_PAYOUTS_PENDING,
                amount: sum,
                kind: 'withdrawal_reserve',
                refId: withdrawalId,
                title: `Заявка на вывод в фиат № ${withdrawalId}`,
            });
            db.exec('COMMIT');
            return {
                ok: true,
                withdrawalId,
                amount: sum,
                status: 'pending',
                balance: getWalletBalance(accountId),
                message: `Заявка на вывод ${sum} ₽ создана (№ ${withdrawalId}) и передана в обработку.`,
            };
        }
        catch (err) {
            db.exec('ROLLBACK');
            throw err;
        }
    }

    /** Подтвердить или отклонить (со сторно!) заявку на вывод в фиат (администратор хаба). */
    function resolveWithdrawal({ withdrawalId, approve = true, adminNote = '' }) {
        if (externalLedger)
            return externalLedger.resolveWithdrawal({ withdrawalId, approve, adminNote });
        const row = db.prepare('SELECT * FROM withdrawals WHERE withdrawal_id = ?').get(withdrawalId);
        if (!row)
            throw new Error('Заявка на вывод не найдена');
        if (row.status !== 'pending')
            throw new Error(`Заявка ${withdrawalId} уже обработана (статус: ${row.status})`);
        const now = Date.now();
        db.exec('BEGIN IMMEDIATE');
        try {
            if (approve) {
                db.prepare('UPDATE withdrawals SET status = ?, admin_note = ?, resolved_at = ? WHERE withdrawal_id = ?')
                    .run('paid', String(adminNote || ''), now, withdrawalId);
                postLedger({
                    debitAccount: ACCOUNT_PAYOUTS_PENDING,
                    creditAccount: ACCOUNT_PAYOUTS_PAID,
                    amount: row.amount,
                    kind: 'withdrawal_paid',
                    refId: withdrawalId,
                    title: `Выплата по заявке № ${withdrawalId}`,
                });
            }
            else {
                db.prepare('UPDATE withdrawals SET status = ?, admin_note = ?, resolved_at = ? WHERE withdrawal_id = ?')
                    .run('rejected', String(adminNote || ''), now, withdrawalId);
                // Сторно-проводка возвращает зарезервированные средства на work-wallet автора
                postLedger({
                    debitAccount: ACCOUNT_PAYOUTS_PENDING,
                    creditAccount: walletAccount(row.account_id),
                    amount: row.amount,
                    kind: 'withdrawal_storno',
                    refId: withdrawalId,
                    stornoOf: withdrawalId,
                    title: `Сторно отклонённой заявки на вывод № ${withdrawalId}`,
                });
            }
            db.exec('COMMIT');
            return {
                ok: true,
                withdrawalId,
                status: approve ? 'paid' : 'rejected',
                balance: getWalletBalance(row.account_id),
            };
        }
        catch (err) {
            db.exec('ROLLBACK');
            throw err;
        }
    }

    /** Полная сводка кошелька `work-wallet` для аккаунта. */
    function getWalletSummary(accountId) {
        if (externalLedger)
            return externalLedger.getWalletSummary(accountId);
        releaseRoyaltyHolds();
        const acc = walletAccount(accountId);
        const balance = getWalletBalance(accountId);
        const rows = db.prepare(`
            SELECT * FROM ledger_entries
            WHERE debit_account = ? OR credit_account = ?
            ORDER BY created_at DESC LIMIT 100
        `).all(acc, acc);
        const transactions = rows.map(r => ({
            entryId: r.entry_id,
            kind: r.kind,
            refId: r.ref_id,
            title: r.title,
            amount: r.credit_account === acc ? Number(r.amount) : -Number(r.amount),
            createdAt: r.created_at,
        }));
        const withdrawals = db.prepare(`
            SELECT * FROM withdrawals WHERE account_id = ? ORDER BY created_at DESC LIMIT 50
        `).all(accountId).map(w => ({
            withdrawalId: w.withdrawal_id,
            amount: Number(w.amount),
            status: w.status,
            requisites: JSON.parse(w.requisites_json || '{}'),
            adminNote: w.admin_note,
            createdAt: w.created_at,
            resolvedAt: w.resolved_at,
        }));
        return { ok: true, accountId, balance, heldBalance: getHeldBalance(accountId), transactions, withdrawals };
    }

    /** Валидация присланного пакета модуля (единый `.zip` `work-class-archive` или gzip-бандл). */
    function validateIncomingBundle(bundleBase64) {
        const rawBuf = Buffer.isBuffer(bundleBase64)
            ? bundleBase64
            : Buffer.from(String(bundleBase64 || ''), 'base64');
        if (!rawBuf.length || rawBuf.length > 50 * 1024 * 1024)
            throw new Error('Размер пакета модуля некорректен (допустимо до 50 МБ)');

        if (isZipBuffer(rawBuf)) {
            const zip = new AdmZip(rawBuf);
            const entries = zip.getEntries().filter(e => !e.isDirectory);
            if (!entries.length)
                throw new Error('ZIP-архив модуля пуст');
            let manifest = null;
            const mEnt = entries.find(e => e.entryName.replace(/\\/g, '/').replace(/^\/+/, '') === CLASS_ARCHIVE_MANIFEST);
            if (mEnt) {
                try { manifest = JSON.parse(mEnt.getData().toString('utf-8')); } catch { manifest = null; }
            }
            const fileShaMap = manifest?.marketplace?.filesSha256 || {};
            const pairs = [];
            for (const e of entries) {
                const rel = String(e.entryName || '').replace(/\\/g, '/').replace(/^\/+/, '');
                if (!rel || rel === CLASS_ARCHIVE_MANIFEST)
                    continue;
                if (rel.includes('..') || path.isAbsolute(rel))
                    throw new Error(`Недопустимый путь в архиве: ${rel}`);
                if (isExcludedRelativePath(rel))
                    throw new Error(`Архив содержит запрещённый путь/файл: ${rel}`);
                const buf = e.getData();
                const sha = crypto.createHash('sha256').update(buf).digest('hex');
                if (fileShaMap[rel] && fileShaMap[rel] !== sha)
                    throw new Error(`Несовпадение контрольной суммы файла: ${rel}`);
                pairs.push([rel, sha]);
            }
            if (!pairs.length)
                throw new Error('ZIP-архив модуля не содержит файлов');
            pairs.sort((a, b) => a[0].localeCompare(b[0]));
            const expectedHash = crypto.createHash('sha256').update(JSON.stringify(pairs)).digest('hex');
            if (manifest?.marketplace?.bundleSha256 && Object.keys(fileShaMap).length === pairs.length && expectedHash !== manifest.marketplace.bundleSha256)
                throw new Error('Не совпадает контрольная сумма архива (bundleSha256)');
            return {
                rawBuf,
                gzipBuf: rawBuf,
                isZip: true,
                bundle: manifest || { format: ZIP_BUNDLE_FORMAT },
                bundleSha256: expectedHash,
                fileCount: pairs.length,
            };
        }

        const rawJson = zlib.gunzipSync(rawBuf).toString('utf-8');
        const bundle = JSON.parse(rawJson);
        if (!bundle || bundle.format !== BUNDLE_FORMAT || !Array.isArray(bundle.files) || !bundle.files.length)
            throw new Error('Некорректный формат пакета модуля');
        const expectedHash = crypto.createHash('sha256')
            .update(JSON.stringify(bundle.files.map(f => [f.path, f.sha256])))
            .digest('hex');
        if (bundle.bundleSha256 && expectedHash !== bundle.bundleSha256)
            throw new Error('Не совпадает контрольная сумма пакета (bundleSha256)');

        for (const f of bundle.files) {
            const rel = String(f.path || '').replace(/\\/g, '/').replace(/^\/+/, '');
            if (!rel || rel.includes('..') || path.isAbsolute(rel))
                throw new Error(`Недопустимый путь в пакете: ${rel}`);
            if (isExcludedRelativePath(rel))
                throw new Error(`Пакет содержит запрещённый путь/файл: ${rel}`);
            const buf = Buffer.from(String(f.contentBase64 || ''), 'base64');
            const sha = crypto.createHash('sha256').update(buf).digest('hex');
            if (f.sha256 && sha !== f.sha256)
                throw new Error(`Несовпадение контрольной суммы файла: ${rel}`);
        }
        return { rawBuf, gzipBuf: rawBuf, isZip: false, bundle, bundleSha256: expectedHash, fileCount: bundle.files.length };
    }

    /** Опубликовать или обновить модуль на витрине Маркетплейса WORK. */
    function publishModule({
        moduleId,
        kind = 'plugin',
        version = '1',
        label,
        icon = 'odant:module',
        color = '',
        category = '',
        summary = '',
        tags = [],
        folderName = '',
        archiveFilename = '',
        price = undefined,
        pricing = null,
        requires = [],
        authorSignature = null,
        bundleBase64,
        weights = [],
        authorAccountId,
        authorName = '',
        authorNodePubkey = '',
        official = false,
        provider = '',
    }) {
        if (!authorAccountId)
            throw new Error('Требуется аккаунт автора (токен владельца owk1)');
        const cleanId = slugifyModuleId(moduleId || folderName || label);
        const cleanKind = normalizeItemKind(kind);
        const existing = db.prepare('SELECT * FROM modules WHERE module_id = ?').get(cleanId);
        if (existing && existing.author_account_id !== authorAccountId)
            throw new Error(`Модуль «${cleanId}» уже опубликован другим автором`);
        // Версия модуля — одно целое число (канон §5.1.10): проверяется всегда, не только при модерации.
        const verStrInput = String(version ?? '').trim() || '1';
        if (!/^\d+$/.test(verStrInput))
            throw new Error('Версия модуля должна быть целым числом');
        if (existing && Number(verStrInput) <= Number(existing.version))
            throw new Error(`Версия должна быть больше активной (${existing.version})`);
        const sameVer = db.prepare('SELECT 1 AS x FROM module_versions WHERE module_id = ? AND version = ?').get(cleanId, verStrInput);
        if (sameVer)
            throw new Error(`Версия ${verStrInput} уже публиковалась`);

        const hasPricing = pricing && typeof pricing === 'object' && !Array.isArray(pricing);
        const nextPricing = hasPricing ? normalizePricingPolicy(pricing, { allowFree: Boolean(official) }) : null;
        if (moderationEnabled && (!authorSignature || typeof authorSignature !== 'object'))
            throw new Error('Публикация требует подписи автора (authorSignature)');
        if (authorSignature && typeof authorSignature === 'object') {
            if (!verifyPluginAuthorship(authorSignature))
                throw new Error('Подпись авторства плагина недействительна');
            if (authorSignature.pluginId && slugifyModuleId(authorSignature.pluginId) !== cleanId)
                throw new Error('Подпись авторства относится к другому pluginId');
            if (authorSignature.ownerAccountId && authorSignature.ownerAccountId !== authorAccountId)
                throw new Error('Подпись авторства выдана на другой аккаунт владельца');
            if (authorSignature.version && String(authorSignature.version) !== verStrInput)
                throw new Error('Подпись авторства относится к другой версии');
            if (authorSignature.pricingHash) {
                const signedRaw = hasPricing
                    ? pricing
                    : (price !== undefined && price !== null && price !== '' ? { price } : {});
                const expectedPricing = normalizePricingPolicy(signedRaw, { allowFree: false });
                const expectedHash = crypto.createHash('sha256').update(JSON.stringify(expectedPricing)).digest('hex');
                if (String(authorSignature.pricingHash) !== expectedHash)
                    throw new Error('Подпись авторства относится к другому тарифу');
            }
            if (existing) {
                let prevSig = null;
                try { prevSig = existing.author_signature_json ? JSON.parse(existing.author_signature_json) : null; } catch { prevSig = null; }
                if (prevSig?.nodePublicKey && authorSignature.nodePublicKey && prevSig.nodePublicKey !== authorSignature.nodePublicKey) {
                    // Тот же аккаунт-автор выпускает обновление с нового сервера: ключ фиксируется в истории версий.
                    if (prevSig.ownerAccountId && prevSig.ownerAccountId !== authorAccountId)
                        throw new Error('Плагин уже подписан другим ключом/аккаунтом');
                }
            }
        }
        const incomingNodePubkey = authorSignature && typeof authorSignature === 'object'
            ? String(authorSignature.nodePublicKey || authorNodePubkey || '')
            : String(authorNodePubkey || '');
        const nextRequires = [...new Set((Array.isArray(requires) ? requires : [])
            .map(r => slugifyModuleId(r))
            .filter(Boolean))];

        let finalPrice;
        if (hasPricing) {
            finalPrice = nextPricing.price;
        }
        else if (price === undefined || price === null || price === '') {
            finalPrice = DEFAULT_MODULE_PRICE;
        }
        else {
            const parsedPrice = Math.round(Number(price));
            if (!Number.isFinite(parsedPrice) || parsedPrice < 0)
                finalPrice = DEFAULT_MODULE_PRICE;
            else if (parsedPrice === 0)
                finalPrice = 0;
            else if (!official && parsedPrice < MIN_AUTHOR_MODULE_PRICE)
                finalPrice = DEFAULT_MODULE_PRICE;
            else
                finalPrice = parsedPrice;
        }

        const checked = validateIncomingBundle(bundleBase64);
        const modBundlesDir = path.join(bundlesDir, cleanId);
        fs.mkdirSync(modBundlesDir, { recursive: true });
        const safeVer = verStrInput.replace(/[^a-zA-Z0-9._-]/g, '_');
        const ext = checked.isZip ? '.zip' : '.bundle.gz';
        const bundleFile = path.join(modBundlesDir, `${safeVer}${ext}`);
        fs.writeFileSync(bundleFile, checked.rawBuf);
        const manifestWeights = Array.isArray(checked?.bundle?.marketplace?.weights) ? checked.bundle.marketplace.weights : [];
        const incomingWeights = Array.isArray(weights) && weights.length ? weights : manifestWeights;
        const nextWeights = [];
        const weightsDir = path.join(modBundlesDir, `${safeVer}.weights`);
        for (const rawW of incomingWeights) {
            const rel = String(rawW?.path || rawW?.file || '').replace(/\\/g, '/').replace(/^\/+/, '');
            if (!rel || rel.includes('..') || path.isAbsolute(rel))
                continue;
            let entry = { path: rel, size: Number(rawW.size || 0), sha256: String(rawW.sha256 || '').toLowerCase() };
            if (rawW.base64) {
                const buf = Buffer.from(String(rawW.base64), 'base64');
                const dest = path.join(weightsDir, ...rel.split('/'));
                fs.mkdirSync(path.dirname(dest), { recursive: true });
                fs.writeFileSync(dest, buf);
                entry.size = buf.length;
                entry.sha256 = entry.sha256 || crypto.createHash('sha256').update(buf).digest('hex');
            }
            nextWeights.push(entry);
        }

        let versionStatus = moderationEnabled ? 'pending' : 'active';
        let moderationReport = null;
        if (moderationEnabled) {
            let modFiles = [];
            try {
                if (checked.isZip) {
                    const z = new AdmZip(checked.rawBuf);
                    modFiles = z.getEntries().filter(e => !e.isDirectory).map(e => ({ path: String(e.entryName).replace(/\\/g, '/'), buffer: e.getData() }));
                }
                else {
                    const gz = zlib.gunzipSync(checked.rawBuf).toString('utf-8');
                    const parsedBundle = JSON.parse(gz);
                    modFiles = (parsedBundle.files || []).map(f => ({ path: String(f.path || ''), buffer: Buffer.from(String(f.contentBase64 || ''), 'base64') }));
                }
            }
            catch { modFiles = []; }
            const moderation = moderateModuleFiles({
                kind: cleanKind,
                files: modFiles,
                authorSignature,
                verifySignature: verifyPluginAuthorship,
                official: false,
                trusted: false,
            });
            moderationReport = {
                decision: moderation.decision,
                reasons: moderation.reasons,
                checks: moderation.checks,
                serverCode: moderation.serverCode,
                ai: null,
                auto: false,
                at: Date.now(),
            };
            if (moderation.decision === 'reject')
                versionStatus = 'rejected';
            else
                versionStatus = 'pending';
        }
        const fName = String(folderName || cleanId).replace(/[\\/]+/g, '_');
        const finalArchiveName = String(archiveFilename || buildArchiveFilename({
            type: checked.bundle?.type || '$class',
            id: fName,
            version: verStrInput,
            hasSecrets: false,
            hasData: false,
        }));

        const now = Date.now();
        const tagsJson = JSON.stringify(Array.isArray(tags) ? tags.map(String) : []);
        const pricingJson = nextPricing
            ? JSON.stringify(nextPricing)
            : (existing?.pricing_json || '');
        const requiresJson = nextRequires.length
            ? JSON.stringify(nextRequires)
            : (existing?.requires_json || '[]');
        const authorSigJson = authorSignature && typeof authorSignature === 'object'
            ? JSON.stringify(authorSignature)
            : (existing?.author_signature_json || '');
        const weightsJson = nextWeights.length
            ? JSON.stringify(nextWeights)
            : (existing?.weights_json || '[]');
        const finalStatus = versionStatus;
        const applyNow = !moderationEnabled || finalStatus === 'active';
        const note = moderationReport ? String(moderationReport.reasons?.[0] || (moderationReport.decision === 'pending' ? 'Ожидает модерации' : '')) : '';
        const metaSnapshot = {
            kind: cleanKind,
            label: String(label || existing?.label || cleanId),
            icon: String(icon || existing?.icon || 'odant:module'),
            color: String(color || existing?.color || ''),
            category: String(category || existing?.category || ''),
            summary: String(summary || existing?.summary || ''),
            tags: Array.isArray(tags) ? tags.map(String) : [],
            folderName: fName,
            archiveFilename: finalArchiveName,
            price: finalPrice,
            pricing: nextPricing,
            requires: nextRequires,
            authorSignature: authorSignature && typeof authorSignature === 'object' ? authorSignature : (() => { try { return existing?.author_signature_json ? JSON.parse(existing.author_signature_json) : null; } catch { return null; } })(),
            authorName: String(authorName || existing?.author_name || ''),
            authorNodePubkey: incomingNodePubkey || String(existing?.author_node_pubkey || ''),
            weights: nextWeights,
            official: official ? 1 : Number(existing?.official || 0),
            provider: String(provider || existing?.provider || ''),
        };
        const metaJson = JSON.stringify(metaSnapshot);
        const reportJson = moderationReport ? JSON.stringify(moderationReport) : '';
        const verStr = verStrInput;

        db.exec('BEGIN IMMEDIATE');
        try {
            if (moderationEnabled && !applyNow) {
                db.prepare("UPDATE module_versions SET status = 'superseded' WHERE module_id = ? AND status = 'pending' AND version <> ?")
                    .run(cleanId, verStr);
            }
            if (applyNow) {
                if (existing) {
                    db.prepare(`
                        UPDATE modules
                        SET kind = ?, label = ?, icon = ?, color = ?, category = ?, summary = ?, tags_json = ?,
                            folder_name = ?, archive_filename = ?, author_name = ?, author_node_pubkey = ?, price = ?,
                            version = ?, bundle_sha256 = ?, official = ?, status = ?, updated_at = ?,
                            pricing_json = ?, requires_json = ?, author_signature_json = ?, weights_json = ?,
                            moderation_note = ?, provider = ?
                        WHERE module_id = ?
                    `).run(
                        cleanKind,
                        metaSnapshot.label,
                        metaSnapshot.icon,
                        metaSnapshot.color,
                        metaSnapshot.category,
                        metaSnapshot.summary,
                        tagsJson,
                        fName,
                        finalArchiveName,
                        metaSnapshot.authorName,
                        metaSnapshot.authorNodePubkey,
                        finalPrice,
                        verStr,
                        checked.bundleSha256,
                        metaSnapshot.official,
                        finalStatus,
                        now,
                        pricingJson,
                        requiresJson,
                        authorSigJson,
                        weightsJson,
                        note,
                        metaSnapshot.provider,
                        cleanId,
                    );
                }
                else {
                    db.prepare(`
                        INSERT INTO modules (
                            module_id, kind, label, icon, color, category, summary, tags_json, folder_name, archive_filename,
                            author_account_id, author_name, author_node_pubkey, price, version,
                            bundle_sha256, official, status, created_at, updated_at,
                            pricing_json, requires_json, author_signature_json, weights_json, moderation_note, provider
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    `).run(
                        cleanId,
                        cleanKind,
                        metaSnapshot.label,
                        metaSnapshot.icon,
                        metaSnapshot.color,
                        metaSnapshot.category,
                        metaSnapshot.summary,
                        tagsJson,
                        fName,
                        finalArchiveName,
                        authorAccountId,
                        metaSnapshot.authorName,
                        metaSnapshot.authorNodePubkey,
                        finalPrice,
                        verStr,
                        checked.bundleSha256,
                        metaSnapshot.official,
                        finalStatus,
                        now,
                        now,
                        pricingJson,
                        requiresJson,
                        authorSigJson,
                        weightsJson,
                        note,
                        metaSnapshot.provider,
                    );
                }
                db.prepare(`
                    INSERT INTO module_versions (module_id, version, bundle_sha256, bundle_path, size_bytes, file_count, status, report_json, meta_json, moderation_note, author_node_pubkey, created_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(module_id, version) DO UPDATE SET
                        bundle_sha256 = excluded.bundle_sha256,
                        bundle_path = excluded.bundle_path,
                        size_bytes = excluded.size_bytes,
                        file_count = excluded.file_count,
                        status = excluded.status,
                        report_json = excluded.report_json,
                        meta_json = excluded.meta_json,
                        moderation_note = excluded.moderation_note,
                        author_node_pubkey = excluded.author_node_pubkey,
                        created_at = excluded.created_at
                `).run(cleanId, verStr, checked.bundleSha256, bundleFile, checked.gzipBuf.length, checked.fileCount, finalStatus, reportJson, metaJson, note, metaSnapshot.authorNodePubkey, now);
            }
            else {
                db.prepare(`
                    INSERT INTO module_versions (module_id, version, bundle_sha256, bundle_path, size_bytes, file_count, status, report_json, meta_json, moderation_note, author_node_pubkey, created_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(module_id, version) DO UPDATE SET
                        bundle_sha256 = excluded.bundle_sha256,
                        bundle_path = excluded.bundle_path,
                        size_bytes = excluded.size_bytes,
                        file_count = excluded.file_count,
                        status = excluded.status,
                        report_json = excluded.report_json,
                        meta_json = excluded.meta_json,
                        moderation_note = excluded.moderation_note,
                        author_node_pubkey = excluded.author_node_pubkey,
                        created_at = excluded.created_at
                `).run(cleanId, verStr, checked.bundleSha256, bundleFile, checked.gzipBuf.length, checked.fileCount, finalStatus, reportJson, metaJson, note, metaSnapshot.authorNodePubkey, now);
                if (!existing) {
                    db.prepare(`
                        INSERT INTO modules (
                            module_id, kind, label, icon, color, category, summary, tags_json, folder_name, archive_filename,
                            author_account_id, author_name, author_node_pubkey, price, version,
                            bundle_sha256, official, status, created_at, updated_at,
                            pricing_json, requires_json, author_signature_json, weights_json, moderation_note, provider
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    `).run(
                        cleanId, cleanKind, metaSnapshot.label, metaSnapshot.icon, metaSnapshot.color, metaSnapshot.category,
                        metaSnapshot.summary, tagsJson, fName, finalArchiveName, authorAccountId, metaSnapshot.authorName,
                        metaSnapshot.authorNodePubkey, finalPrice, verStr, checked.bundleSha256, metaSnapshot.official,
                        finalStatus, now, now, pricingJson, requiresJson, authorSigJson, weightsJson, note,
                        metaSnapshot.provider,
                    );
                }
                else if (existing.status !== 'active') {
                    // Ранее неопубликованная заявка (pending/rejected) обновляется на новую поданную версию.
                    db.prepare(`
                        UPDATE modules
                        SET kind = ?, label = ?, icon = ?, color = ?, category = ?, summary = ?, tags_json = ?,
                            folder_name = ?, archive_filename = ?, author_name = ?, author_node_pubkey = ?, price = ?,
                            version = ?, bundle_sha256 = ?, official = ?, status = ?, updated_at = ?,
                            pricing_json = ?, requires_json = ?, author_signature_json = ?, weights_json = ?,
                            moderation_note = ?, provider = ?
                        WHERE module_id = ?
                    `).run(
                        cleanKind, metaSnapshot.label, metaSnapshot.icon, metaSnapshot.color, metaSnapshot.category,
                        metaSnapshot.summary, tagsJson, fName, finalArchiveName, metaSnapshot.authorName,
                        metaSnapshot.authorNodePubkey, finalPrice, verStr, checked.bundleSha256, metaSnapshot.official,
                        finalStatus, now, pricingJson, requiresJson, authorSigJson, weightsJson, note, metaSnapshot.provider, cleanId,
                    );
                }
            }
            db.exec('COMMIT');
        }
        catch (err) {
            db.exec('ROLLBACK');
            throw err;
        }

        const rowNow = db.prepare('SELECT * FROM modules WHERE module_id = ?').get(cleanId);
        const moduleOut = formatModuleRow(rowNow);
        if (!applyNow && existing && existing.status === 'active') {
            moduleOut.activeVersion = String(existing.version || '');
            moduleOut.version = verStr;
            moduleOut.status = finalStatus;
            moduleOut.moderationNote = note;
        }
        return { ok: true, module: moduleOut, version: verStr, status: finalStatus, moderation: moderationReport };
    }

    /** Снять модуль с витрины (автор или администратор хаба). */
    function unpublishModule({ moduleId, actorAccountId = '', isAdmin = false }) {
        const row = db.prepare('SELECT * FROM modules WHERE module_id = ?').get(moduleId);
        if (!row)
            throw new Error('Модуль не найден на витрине');
        if (!isAdmin && row.author_account_id !== actorAccountId)
            throw new Error('Снять модуль с витрины может только его автор или администратор');
        db.prepare('UPDATE modules SET status = ?, updated_at = ? WHERE module_id = ?').run('hidden', Date.now(), moduleId);
        return { ok: true, moduleId, status: 'hidden' };
    }

    /** Изменить цену или статус модуля на витрине (автор меняет цену; администратор также статус). */
    function updateModuleListing({ moduleId, price, status, actorAccountId = '', isAdmin = false }) {
        const row = db.prepare('SELECT * FROM modules WHERE module_id = ?').get(moduleId);
        if (!row)
            throw new Error('Модуль не найден на витрине');
        if (!isAdmin && row.author_account_id !== actorAccountId)
            throw new Error('Изменять цену может только автор модуля');
        let nextPrice = row.price;
        if (price !== undefined) {
            const p = Math.round(Number(price));
            if (!Number.isFinite(p))
                throw new Error('Некорректная цена');
            if (!row.official && !isAdmin && p < MIN_AUTHOR_MODULE_PRICE)
                throw new Error(`Минимальная цена авторского модуля — ${MIN_AUTHOR_MODULE_PRICE} ₽`);
            if (p < 0)
                throw new Error('Цена не может быть отрицательной');
            nextPrice = p;
        }
        const nextStatus = (isAdmin && ['active', 'pending', 'hidden', 'blocked', 'rejected'].includes(status)) ? status : row.status;
        db.prepare('UPDATE modules SET price = ?, status = ?, updated_at = ? WHERE module_id = ?')
            .run(nextPrice, nextStatus, Date.now(), moduleId);
        return { ok: true, module: formatModuleRow(db.prepare('SELECT * FROM modules WHERE module_id = ?').get(moduleId)) };
    }

    /** История версий модуля с отчётами модерации. */
    function listModuleVersions(moduleId) {
        const rows = db.prepare('SELECT * FROM module_versions WHERE module_id = ? ORDER BY id DESC').all(moduleId);
        return rows.map(v => {
            let report = null;
            let meta = null;
            try { report = v.report_json ? JSON.parse(v.report_json) : null; } catch { report = null; }
            try { meta = v.meta_json ? JSON.parse(v.meta_json) : null; } catch { meta = null; }
            return {
                version: v.version,
                status: v.status || 'active',
                report,
                meta,
                moderationNote: v.moderation_note || '',
                authorNodePubkey: v.author_node_pubkey || '',
                createdAt: v.created_at,
            };
        });
    }

    /** Очередь премодерации: версии со статусом pending. */
    function getPendingModerationQueue() {
        const rows = db.prepare(`
            SELECT v.*, m.label AS module_label, m.author_name, m.author_account_id, m.status AS module_status
            FROM module_versions v
            JOIN modules m ON m.module_id = v.module_id
            WHERE v.status = 'pending'
            ORDER BY v.created_at DESC
        `).all();
        return rows.map(v => {
            let report = null;
            let meta = null;
            try { report = v.report_json ? JSON.parse(v.report_json) : null; } catch { report = null; }
            try { meta = v.meta_json ? JSON.parse(v.meta_json) : null; } catch { meta = null; }
            return {
                moduleId: v.module_id,
                moduleLabel: v.module_label || meta?.label || v.module_id,
                version: v.version,
                authorName: v.author_name || v.author_account_id,
                authorAccountId: v.author_account_id,
                moduleStatus: v.module_status,
                report,
                meta,
                createdAt: v.created_at,
            };
        });
    }

    /** Извлечь текстовые файлы версии для ИИ-экспертизы (без бинарников и весов). */
    function extractVersionTextFiles(verRow, { maxFiles = 80, maxBytes = 24000 } = {}) {
        if (!verRow?.bundle_path || !fs.existsSync(verRow.bundle_path))
            return [];
        let entries = [];
        try {
            const raw = fs.readFileSync(verRow.bundle_path);
            if (isZipBuffer(raw)) {
                const z = new AdmZip(raw);
                entries = z.getEntries().filter(e => !e.isDirectory).map(e => ({ path: String(e.entryName || '').replace(/\\/g, '/'), buffer: e.getData() }));
            }
            else {
                const parsed = JSON.parse(zlib.gunzipSync(raw).toString('utf-8'));
                entries = (parsed.files || []).map(f => ({ path: String(f.path || ''), buffer: Buffer.from(String(f.contentBase64 || ''), 'base64') }));
            }
        }
        catch { return []; }
        const textRe = /\.(js|mjs|cjs|json|md|txt|html|css|yml|yaml|xml|ini|toml|sh|ps1)$/i;
        let total = 0;
        const out = [];
        for (const e of entries) {
            if (out.length >= maxFiles || total >= maxBytes)
                break;
            if (!e.path || e.path.includes('..') || /(^|\/)(#system|#secret)(\/|$)/i.test(e.path))
                continue;
            if (!textRe.test(e.path))
                continue;
            let text = e.buffer.toString('utf-8');
            const remain = maxBytes - total;
            if (text.length > remain)
                text = text.slice(0, Math.max(0, remain)) + '\n…[обрезано]';
            total += text.length;
            out.push({ path: e.path, text });
        }
        return out;
    }

    /** Запустить ИИ-экспертизу версии (безопасность и авторские права); при автономном режиме одобрить чистую. */
    async function runAiModeration({ moduleId, version, reviewer = aiReviewer } = {}) {
        const verRow = db.prepare('SELECT * FROM module_versions WHERE module_id = ? AND version = ?').get(moduleId, String(version));
        if (!verRow)
            throw new Error('Версия модуля не найдена');
        let report = null;
        try { report = verRow.report_json ? JSON.parse(verRow.report_json) : null; } catch { report = null; }
        if (!report) {
            report = { decision: 'pending', reasons: [], checks: null, ai: null, auto: false, at: Date.now() };
        }
        if (typeof reviewer !== 'function') {
            report.ai = { skipped: true, reason: 'ИИ-агент модерации не подключён' };
            db.prepare('UPDATE module_versions SET report_json = ? WHERE id = ?').run(JSON.stringify(report), verRow.id);
            return { ok: true, skipped: true, status: verRow.status, report };
        }
        let ai = null;
        try {
            const files = extractVersionTextFiles(verRow);
            const meta = (() => { try { return verRow.meta_json ? JSON.parse(verRow.meta_json) : null; } catch { return null; } })();
            ai = await reviewer({ moduleId, version: verRow.version, files, report, meta });
        }
        catch (err) {
            ai = { approve: false, error: String(err?.message || err), unavailable: true };
        }
        if (!ai || typeof ai !== 'object')
            ai = { approve: false, error: 'ИИ-агент не вернул вердикт', unavailable: true };
        report.ai = ai;
        db.prepare('UPDATE module_versions SET report_json = ? WHERE id = ?').run(JSON.stringify(report), verRow.id);
        let nextStatus = verRow.status;
        if (autoApproveEnabled && verRow.status === 'pending' && ai.approve === true && ai.critical !== true && report.decision !== 'reject') {
            moderateModule({ moduleId, version: verRow.version, approve: true, note: String(ai.reason || 'Одобрено ИИ-агентом модерации') });
            nextStatus = 'active';
        }
        return { ok: true, status: nextStatus, ai, report };
    }

    /** Модерация публикации: одобрить (active) или отклонить (rejected) версию. */
    function moderateModule({ moduleId, approve = true, note = '', version = '' }) {
        const row = db.prepare('SELECT * FROM modules WHERE module_id = ?').get(moduleId);
        if (!row)
            throw new Error('Модуль не найден на витрине');
        const now = Date.now();
        let verRow = null;
        if (version)
            verRow = db.prepare('SELECT * FROM module_versions WHERE module_id = ? AND version = ?').get(moduleId, String(version));
        if (!verRow)
            verRow = db.prepare("SELECT * FROM module_versions WHERE module_id = ? AND status IN ('pending','rejected') ORDER BY id DESC LIMIT 1").get(moduleId);
        if (!verRow) {
            const nextStatus = approve ? 'active' : 'rejected';
            db.prepare('UPDATE modules SET status = ?, moderation_note = ?, updated_at = ? WHERE module_id = ?')
                .run(nextStatus, String(note || ''), now, moduleId);
            return { ok: true, module: formatModuleRow(db.prepare('SELECT * FROM modules WHERE module_id = ?').get(moduleId)), status: nextStatus };
        }
        if (approve) {
            let meta = {};
            try { meta = verRow.meta_json ? JSON.parse(verRow.meta_json) : {}; } catch { meta = {}; }
            const pricingJson = meta.pricing ? JSON.stringify(meta.pricing) : row.pricing_json;
            const requiresJson = Array.isArray(meta.requires) ? JSON.stringify(meta.requires) : row.requires_json;
            const sigJson = meta.authorSignature ? JSON.stringify(meta.authorSignature) : row.author_signature_json;
            const weightsJson = Array.isArray(meta.weights) ? JSON.stringify(meta.weights) : row.weights_json;
            const tagsJson = Array.isArray(meta.tags) ? JSON.stringify(meta.tags) : row.tags_json;
            db.exec('BEGIN IMMEDIATE');
            try {
                db.prepare(`
                    UPDATE modules
                    SET kind = ?, label = ?, icon = ?, color = ?, category = ?, summary = ?, tags_json = ?,
                        folder_name = ?, archive_filename = ?, author_name = ?, author_node_pubkey = ?, price = ?,
                        version = ?, bundle_sha256 = ?, official = ?, status = 'active', updated_at = ?,
                        pricing_json = ?, requires_json = ?, author_signature_json = ?, weights_json = ?, moderation_note = ?,
                        provider = ?
                    WHERE module_id = ?
                `).run(
                    meta.kind || row.kind,
                    meta.label || row.label,
                    meta.icon || row.icon,
                    meta.color ?? row.color,
                    meta.category ?? row.category,
                    meta.summary ?? row.summary,
                    tagsJson,
                    meta.folderName || row.folder_name,
                    meta.archiveFilename || row.archive_filename,
                    meta.authorName || row.author_name,
                    meta.authorNodePubkey || verRow.author_node_pubkey || row.author_node_pubkey,
                    meta.price != null ? Number(meta.price) : row.price,
                    verRow.version,
                    verRow.bundle_sha256,
                    meta.official != null ? Number(meta.official) : row.official,
                    now,
                    pricingJson,
                    requiresJson,
                    sigJson,
                    weightsJson,
                    String(note || ''),
                    meta.provider != null ? String(meta.provider) : (row.provider || ''),
                    moduleId,
                );
                db.prepare("UPDATE module_versions SET status = 'active', moderation_note = ? WHERE id = ?").run(String(note || ''), verRow.id);
                db.exec('COMMIT');
            }
            catch (err) {
                db.exec('ROLLBACK');
                throw err;
            }
            return { ok: true, version: verRow.version, status: 'active', module: formatModuleRow(db.prepare('SELECT * FROM modules WHERE module_id = ?').get(moduleId)) };
        }
        db.prepare("UPDATE module_versions SET status = 'rejected', moderation_note = ? WHERE id = ?").run(String(note || ''), verRow.id);
        if (row.status !== 'active' && String(row.version) === String(verRow.version))
            db.prepare("UPDATE modules SET status = 'rejected', moderation_note = ?, updated_at = ? WHERE module_id = ?").run(String(note || ''), now, moduleId);
        return { ok: true, version: verRow.version, status: 'rejected', module: formatModuleRow(db.prepare('SELECT * FROM modules WHERE module_id = ?').get(moduleId)) };
    }

    /** Поиск и листинг витрины Маркетплейса WORK. */
    function listCatalog({ query = '', category = '', kind = '', includeHidden = false } = {}) {
        const sql = includeHidden
            ? 'SELECT * FROM modules ORDER BY sales_count DESC, updated_at DESC'
            : "SELECT * FROM modules WHERE status = 'active' ORDER BY sales_count DESC, updated_at DESC";
        let rows = db.prepare(sql).all().map(formatModuleRow);
        if (kind) {
            const k = normalizeItemKind(kind);
            rows = rows.filter(m => m.kind === k);
        }
        if (category) {
            const c = String(category).trim().toLowerCase();
            rows = rows.filter(m => String(m.category || '').toLowerCase() === c);
        }
        if (query) {
            const q = String(query).trim().toLowerCase();
            rows = rows.filter(m =>
                `${m.label} ${m.summary} ${m.category} ${m.authorName} ${m.moduleId} ${(m.tags || []).join(' ')}`
                    .toLowerCase()
                    .includes(q)
            );
        }
        return { ok: true, items: rows };
    }

    /** Статистика продаж автора по всем его модулям. */
    function getAuthorStats(authorAccountId) {
        const rows = db.prepare('SELECT * FROM modules WHERE author_account_id = ? ORDER BY updated_at DESC')
            .all(authorAccountId)
            .map(r => ({ ...formatModuleRow(r), versions: listModuleVersions(r.module_id) }));
        return {
            ok: true,
            authorAccountId,
            walletBalance: getWalletBalance(authorAccountId),
            totalSales: rows.reduce((s, r) => s + r.salesCount, 0),
            totalAuthorRevenue: rows.reduce((s, r) => s + r.authorRevenue, 0),
            items: rows,
        };
    }

    /** Личные покупки/подписки аккаунта (с карточкой купленного товара). */
    function listUserPurchases(accountId) {
        const rows = db.prepare('SELECT * FROM purchases WHERE buyer_account_id = ? ORDER BY created_at DESC').all(accountId);
        return rows.map(p => {
            const mod = db.prepare('SELECT * FROM modules WHERE module_id = ?').get(p.module_id);
            return {
                purchaseId: p.purchase_id,
                moduleId: p.module_id,
                buyerAccountId: p.buyer_account_id,
                authorAccountId: p.author_account_id,
                price: Number(p.price || 0),
                commissionAmount: Number(p.commission_amount || 0),
                authorAmount: Number(p.author_amount || 0),
                status: p.status || 'active',
                createdAt: p.created_at,
                module: mod ? formatModuleRow(mod) : null,
                license: (() => { try { return JSON.parse(p.license_json || '{}'); } catch { return null; } })(),
            };
        });
    }

    /** Продление подписки: перевыпуск лицензии действующей покупки с новым сроком (единый выпускател хаба). */
    async function renewModuleLicense({ accountId, moduleId, periodEnd, pricing = null, projects = 1, amount = 0 }) {
        const row = db.prepare("SELECT * FROM purchases WHERE module_id = ? AND buyer_account_id = ? AND status != 'refunded'").get(moduleId, accountId);
        if (!row)
            return { ok: false, reason: 'no_purchase', moduleId, accountId };
        let old = {};
        try { old = JSON.parse(row.license_json || '{}'); } catch { old = {}; }
        // Вечные/ручные/разовые лицензии продление не деградирует до срочной подписки.
        if (old.perpetual === true || (old.licenseType && old.licenseType !== 'subscription'))
            return { ok: false, reason: 'not_subscription_license', purchaseId: row.purchase_id };
        const now = Date.now();
        const end = Number(periodEnd) || (now + 30 * 24 * 3600 * 1000);
        const policy = pricing && typeof pricing === 'object' ? pricing : (old.pricing || null);
        const unit = policy?.unit || old.unit || 'per_project';
        const projectCount = Math.max(1, Math.round(Number(projects) || 1));
        const input = {
            ...old,
            moduleId,
            ownerAccountId: accountId,
            nodeFingerprint: old.nodeFingerprint || row.buyer_node_fingerprint || '',
            price: Number(amount) || 0,
            currency: 'RUB',
            perpetual: false,
            issuedAt: now,
            expiresAt: end,
            graceUntil: end + graceMs,
            maxProjects: unit === 'per_server' ? 1 : Math.max(projectCount, Number(policy?.freeProjects) || 0),
            licenseType: 'subscription',
            period: policy?.period || old.period || 'month',
            unit,
            autoRenew: true,
            ...(policy ? { pricing: policy } : {}),
        };
        const license = moduleLicenseIssuer
            ? await moduleLicenseIssuer(input)
            : signModuleLicense({ ...input, protocol: moduleLicenseProtocol }, keys.privateKey, keys.publicKey);
        db.prepare('UPDATE purchases SET license_json = ? WHERE purchase_id = ?').run(JSON.stringify(license), row.purchase_id);
        return { ok: true, purchaseId: row.purchase_id, license };
    }

    /** Ручной выпуск лицензии плагина администратором хаба (без оплаты): покупка с нулевой суммой. */
    async function recordManualModuleLicense({ moduleId, buyerAccountId, buyerNodeFingerprint = '', years = 0, unit = 'per_project', maxProjects = 1, licenseType = 'manual' }) {
        if (!moduleId || !buyerAccountId)
            throw new Error('Для выпуска лицензии плагина нужны moduleId и аккаунт владельца');
        const mod = db.prepare('SELECT * FROM modules WHERE module_id = ?').get(moduleId);
        if (!mod)
            throw new Error(`Модуль «${moduleId}» не найден в каталоге Маркетплейса`);
        const now = Date.now();
        const yearsN = Math.max(0, Math.round(Number(years) || 0));
        const expiresAt = yearsN > 0 ? now + yearsN * 365 * 24 * 3600 * 1000 : null;
        const input = {
            moduleId,
            ownerAccountId: buyerAccountId,
            nodeFingerprint: buyerNodeFingerprint,
            price: 0,
            currency: 'RUB',
            perpetual: !expiresAt,
            issuedAt: now,
            expiresAt,
            graceUntil: expiresAt ? expiresAt + graceMs : null,
            maxProjects: unit === 'per_server' ? 1 : Math.max(1, Math.round(Number(maxProjects) || 1)),
            licenseType,
            period: 'year',
            unit,
            autoRenew: false,
        };
        const license = moduleLicenseIssuer
            ? await moduleLicenseIssuer(input)
            : signModuleLicense({ ...input, protocol: moduleLicenseProtocol }, keys.privateKey, keys.publicKey);
        // Номинальная цена подарка (для финансового учёта «сколько подарили»): из прайса модуля за весь срок.
        let nominalAmountRub = Number(mod.price || 0);
        try {
            const mp = mod.pricing_json ? JSON.parse(mod.pricing_json) : null;
            if (mp && typeof mp === 'object') {
                const quote = computePricingQuote(mp, {
                    projects: unit === 'per_server' ? 1 : Math.max(1, Math.round(Number(maxProjects) || 1)),
                    allowFree: Boolean(mod.official),
                });
                const periodsPerYear = quote?.model === 'subscription' && quote?.period !== 'year' ? 12 : 1;
                const yearsCovered = yearsN > 0 ? yearsN : 1;
                const periods = quote?.model === 'subscription' ? yearsCovered * periodsPerYear : (yearsN > 0 ? yearsN : 1);
                nominalAmountRub = Number(quote?.amount || 0) * periods;
            }
            else {
                nominalAmountRub = nominalAmountRub * (yearsN > 0 ? yearsN : 1);
            }
        }
        catch { /* без прайса — цена модуля */ }
        nominalAmountRub = Math.max(0, Math.round(nominalAmountRub));
        const existing = db.prepare("SELECT * FROM purchases WHERE module_id = ? AND buyer_account_id = ? AND status != 'refunded'").get(moduleId, buyerAccountId);
        if (existing) {
            if (Number(existing.price) > 0)
                throw new Error('Действующая оплаченная покупка уже есть — ручной выпуск не перетирает её лицензию');
            db.prepare('UPDATE purchases SET license_json = ? WHERE purchase_id = ?').run(JSON.stringify(license), existing.purchase_id);
            return { ok: true, purchaseId: existing.purchase_id, license, alreadyOwned: true, nominalAmountRub };
        }
        const purchaseId = `PUR-${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
        db.prepare(`INSERT INTO purchases (purchase_id, module_id, buyer_account_id, buyer_node_fingerprint, author_account_id, price, commission_amount, author_amount, license_json, created_at, status) VALUES (?, ?, ?, ?, ?, 0, 0, 0, ?, ?, 'active')`)
            .run(purchaseId, moduleId, buyerAccountId, buyerNodeFingerprint, mod.author_account_id, JSON.stringify(license), now);
        return { ok: true, purchaseId, license, nominalAmountRub };
    }

    /** Подписанные лицензии плагинов владельца (действующие покупки) — для единой синхронизации через licensing.
     *  Возвращённые покупки (status refunded) не доставляются: сторно терминально. */
    function getOwnerModuleLicenses(accountId) {
        const rows = db.prepare("SELECT license_json FROM purchases WHERE buyer_account_id = ? AND status != 'refunded'").all(String(accountId || ''));
        const out = [];
        for (const row of rows) {
            try {
                const lic = JSON.parse(row.license_json);
                if (lic && lic.moduleId && lic.signature)
                    out.push(lic);
            }
            catch { /* пропускаем битую запись */ }
        }
        return out;
    }

    /**
     * Купить модуль из Маркетплейса WORK:
     *  - если уже куплен этим аккаунтом — возвращает имеющуюся лицензию и актуальный пакет без повторного списания;
     *  - атомарно списывает сумму с work-wallet покупателя и расщепляет её:
     *    (1 - commissionRate) → work-wallet автора, commissionRate → platform:commission;
     *  - подписывает Ed25519 лицензию (WORK-MOD-LIC-v2 при ключе ЦС хаба, иначе v1).
     */
    function buyModule({ moduleId, buyerAccountId, buyerNodeFingerprint = '', projects = 1 }) {
        if (!buyerAccountId)
            throw new Error('Для покупки модуля требуется привязанный аккаунт владельца (токен owk1)');
        const mod = db.prepare("SELECT * FROM modules WHERE module_id = ? AND status = 'active'").get(moduleId);
        if (!mod)
            throw new Error(`Модуль «${moduleId}» не найден на витрине`);

        const verRow = db.prepare('SELECT * FROM module_versions WHERE module_id = ? AND version = ?').get(moduleId, mod.version);
        if (!verRow || !fs.existsSync(verRow.bundle_path))
            throw new Error('Архив актуальной версии модуля отсутствует на сервере');
        const bundleBase64 = fs.readFileSync(verRow.bundle_path).toString('base64');

        // Если модуль уже куплен этим аккаунтом (или покупатель — сам автор); возвращённые покупки не в счёт
        const existingPurchase = db.prepare("SELECT * FROM purchases WHERE module_id = ? AND buyer_account_id = ? AND status != 'refunded'")
            .get(moduleId, buyerAccountId);
        if (existingPurchase) {
            return {
                ok: true,
                alreadyOwned: true,
                module: formatModuleRow(mod),
                license: JSON.parse(existingPurchase.license_json),
                bundleBase64,
                walletBalance: getWalletBalance(buyerAccountId),
            };
        }

        let modPricing = null;
        try { modPricing = mod.pricing_json ? JSON.parse(mod.pricing_json) : null; } catch { modPricing = null; }
        const hasPricing = Boolean(modPricing && typeof modPricing === 'object');
        const isSelfAuthor = mod.author_account_id === buyerAccountId;
        const now = Date.now();
        const projectCount = Math.max(1, Math.round(Number(projects) || 1));
        let chargeAmount;
        let commissionAmount;
        let authorAmount;
        let licenseInput;
        if (hasPricing) {
            const allowFree = Boolean(mod.official);
            const quote = computePricingQuote(modPricing, { projects: projectCount, allowFree });
            const policy = normalizePricingPolicy(modPricing, { allowFree });
            chargeAmount = isSelfAuthor ? 0 : quote.amount;
            const split = computePricingSplit(chargeAmount, rate);
            commissionAmount = split.platformShare;
            authorAmount = split.authorShare;
            const isSubscription = quote.model === 'subscription';
            const billable = isSelfAuthor ? 0 : quote.billableProjects;
            const expiresAt = isSubscription && billable > 0
                ? now + (quote.period === 'year' ? 365 : 30) * 24 * 60 * 60 * 1000
                : null;
            licenseInput = {
                moduleId,
                ownerAccountId: buyerAccountId,
                nodeFingerprint: buyerNodeFingerprint,
                price: chargeAmount,
                currency: 'RUB',
                perpetual: !isSubscription || billable === 0,
                issuedAt: now,
                expiresAt,
                graceUntil: expiresAt ? expiresAt + graceMs : null,
                maxProjects: quote.unit === 'per_server' ? 1 : Math.max(projectCount, policy.freeProjects),
                licenseType: billable === 0 ? 'free' : (isSubscription ? 'subscription' : 'purchase'),
                period: quote.period,
                unit: quote.unit,
                autoRenew: isSubscription && billable > 0,
                pricing: policy,
            };
        }
        else {
            const price = Number(mod.price || 0);
            chargeAmount = isSelfAuthor ? 0 : price;
            commissionAmount = chargeAmount > 0 ? Math.round(chargeAmount * rate) : 0;
            authorAmount = chargeAmount - commissionAmount;
            licenseInput = {
                moduleId,
                ownerAccountId: buyerAccountId,
                nodeFingerprint: buyerNodeFingerprint,
                price: chargeAmount,
                currency: 'RUB',
                perpetual: true,
                issuedAt: now,
            };
        }

        if (!keys.privateKey)
            throw new Error('На сервере Маркетплейса не настроен приватный ключ подписи лицензий Ed25519');

        const license = signModuleLicense({ ...licenseInput, protocol: moduleLicenseProtocol }, keys.privateKey, keys.publicKey);
        const purchaseId = `PUR-${crypto.randomBytes(6).toString('hex').toUpperCase()}`;

        // Единый ledger billing: при активном billing списание, сплит и холд роялти проводит billing.charge;
        // иначе — локальные проводки и royalty_holds маркетплейса (автономный режим/тесты).
        let chargeId = '';
        if (chargeAmount > 0 && externalLedger) {
            const ch = externalLedger.charge({
                accountId: buyerAccountId,
                amount: chargeAmount,
                authorAccountId: mod.author_account_id,
                moduleId,
                kind: 'module_purchase',
                title: `Покупка модуля «${mod.label}»`,
                license,
            });
            chargeId = String(ch?.chargeId || '');
            if (Number.isFinite(Number(ch?.authorShare)))
                authorAmount = Number(ch.authorShare);
            if (Number.isFinite(Number(ch?.platformShare)))
                commissionAmount = Number(ch.platformShare);
        }

        db.exec('BEGIN IMMEDIATE');
        try {
            if (chargeAmount > 0 && !externalLedger) {
                const buyerBal = getWalletBalance(buyerAccountId);
                if (buyerBal < chargeAmount) {
                    const err = new Error(`Недостаточно средств в work-wallet (баланс ${buyerBal} ₽, цена модуля ${chargeAmount} ₽). Пополните кошелёк.`);
                    err.code = 'INSUFFICIENT_FUNDS';
                    throw err;
                }
                if (authorAmount > 0) {
                    if (holdDays > 0) {
                        postLedger({
                            debitAccount: walletAccount(buyerAccountId),
                            creditAccount: holdAccount(mod.author_account_id),
                            amount: authorAmount,
                            kind: 'module_purchase_author_hold',
                            refId: purchaseId,
                            title: `Покупка модуля «${mod.label}» (роялти автора на холде)`,
                        });
                        db.prepare(`
                            INSERT INTO royalty_holds (hold_id, account_id, author_account_id, purchase_id, amount, status, created_at, release_at)
                            VALUES (?, ?, ?, ?, ?, 'held', ?, ?)
                        `).run(`HLD-${crypto.randomBytes(5).toString('hex').toUpperCase()}`, mod.author_account_id, mod.author_account_id, purchaseId, authorAmount, now, now + holdDays * 24 * 60 * 60 * 1000);
                    }
                    else {
                        postLedger({
                            debitAccount: walletAccount(buyerAccountId),
                            creditAccount: walletAccount(mod.author_account_id),
                            amount: authorAmount,
                            kind: 'module_purchase_author',
                            refId: purchaseId,
                            title: `Покупка модуля «${mod.label}» (выплата автору)`,
                        });
                    }
                }
                if (commissionAmount > 0) {
                    postLedger({
                        debitAccount: walletAccount(buyerAccountId),
                        creditAccount: ACCOUNT_COMMISSION,
                        amount: commissionAmount,
                        kind: 'module_purchase_commission',
                        refId: purchaseId,
                        title: `Комиссия Маркетплейса WORK за модуль «${mod.label}» (${Math.round(rate * 100)}%)`,
                    });
                }
            }

            db.prepare(`
                INSERT INTO purchases (
                    purchase_id, module_id, buyer_account_id, buyer_node_fingerprint,
                    author_account_id, price, commission_amount, author_amount, license_json, created_at, charge_id
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `).run(
                purchaseId, moduleId, buyerAccountId, String(buyerNodeFingerprint || ''),
                mod.author_account_id, chargeAmount, commissionAmount, authorAmount,
                JSON.stringify(license), now, chargeId,
            );

            if (!isSelfAuthor) {
                db.prepare(`
                    UPDATE modules
                    SET sales_count = sales_count + 1,
                        gross_revenue = gross_revenue + ?,
                        author_revenue = author_revenue + ?,
                        updated_at = ?
                    WHERE module_id = ?
                `).run(chargeAmount, authorAmount, now, moduleId);
            }
            db.exec('COMMIT');
        }
        catch (err) {
            db.exec('ROLLBACK');
            // Списание в billing прошло, а покупка в маркетплейсе не записалась — возвращаем сторно.
            if (chargeId && externalLedger) {
                try { externalLedger.refundCharge({ chargeId, reason: 'Покупка не оформлена' }); } catch { /* ignore */ }
            }
            throw err;
        }

        return {
            ok: true,
            alreadyOwned: false,
            purchaseId,
            chargeId,
            module: formatModuleRow(db.prepare('SELECT * FROM modules WHERE module_id = ?').get(moduleId)),
            license,
            bundleBase64,
            commissionAmount,
            authorAmount,
            walletBalance: getWalletBalance(buyerAccountId),
        };
    }

    /** Оформить возврат покупки (сторно) в пределах холда: возврат покупателю, отзыв доли автора и комиссии. */
    function refundPurchase({ purchaseId, reason = '' }) {
        const row = db.prepare('SELECT * FROM purchases WHERE purchase_id = ?').get(purchaseId);
        if (!row)
            throw new Error('Покупка не найдена');
        if (row.status === 'refunded')
            return { ok: true, alreadyRefunded: true, purchaseId };
        // Единый ledger: возврат проводит billing (сторно холда/доли автора/комиссии).
        if (externalLedger) {
            if (row.charge_id) {
                const res = externalLedger.refundCharge({ chargeId: String(row.charge_id), reason });
                db.prepare("UPDATE purchases SET status = 'refunded', refunded_at = ? WHERE purchase_id = ?").run(Date.now(), purchaseId);
                return { ok: true, purchaseId, status: 'refunded', reason: String(reason || ''), balance: getWalletBalance(row.buyer_account_id), chargeRefund: res };
            }
            // Старая покупка (до единого ledger, charge_id пуст): сторно в billing по сохранённым суммам покупки.
            if (typeof externalLedger.refundLegacyPurchase === 'function') {
                const res = externalLedger.refundLegacyPurchase({
                    refId: purchaseId,
                    buyerAccountId: row.buyer_account_id,
                    authorAccountId: row.author_account_id,
                    authorAmount: Number(row.author_amount) || 0,
                    commissionAmount: Number(row.commission_amount) || 0,
                    reason,
                });
                db.prepare("UPDATE purchases SET status = 'refunded', refunded_at = ? WHERE purchase_id = ?").run(Date.now(), purchaseId);
                return { ok: true, purchaseId, status: 'refunded', reason: String(reason || ''), balance: getWalletBalance(row.buyer_account_id), chargeRefund: res };
            }
        }
        const hold = db.prepare("SELECT * FROM royalty_holds WHERE purchase_id = ? AND status = 'held'").get(purchaseId);
        db.exec('BEGIN IMMEDIATE');
        try {
            if (hold) {
                postLedger({
                    debitAccount: holdAccount(row.author_account_id),
                    creditAccount: walletAccount(row.buyer_account_id),
                    amount: Number(hold.amount),
                    kind: 'purchase_refund_hold_storno',
                    refId: purchaseId,
                    title: `Возврат покупки ${purchaseId} (сторно роялти с холда)`,
                });
                db.prepare("UPDATE royalty_holds SET status = 'refunded' WHERE hold_id = ?").run(hold.hold_id);
            }
            else if (Number(row.author_amount) > 0) {
                postLedger({
                    debitAccount: walletAccount(row.author_account_id),
                    creditAccount: walletAccount(row.buyer_account_id),
                    amount: Number(row.author_amount),
                    kind: 'purchase_refund_author_storno',
                    refId: purchaseId,
                    title: `Возврат покупки ${purchaseId} (сторно доли автора)`,
                });
            }
            if (Number(row.commission_amount) > 0) {
                postLedger({
                    debitAccount: ACCOUNT_COMMISSION,
                    creditAccount: walletAccount(row.buyer_account_id),
                    amount: Number(row.commission_amount),
                    kind: 'purchase_refund_commission_storno',
                    refId: purchaseId,
                    title: `Возврат покупки ${purchaseId} (сторно комиссии)`,
                });
            }
            db.prepare("UPDATE purchases SET status = 'refunded', refunded_at = ? WHERE purchase_id = ?").run(Date.now(), purchaseId);
            db.exec('COMMIT');
        }
        catch (err) {
            db.exec('ROLLBACK');
            throw err;
        }
        return { ok: true, purchaseId, status: 'refunded', reason: String(reason || ''), balance: getWalletBalance(row.buyer_account_id) };
    }

    /** Бесплатная установка товара (`price === 0`) по анонимному `instanceId` без оплаты и лицензии. */
    function installFreeModule({ moduleId, instanceId = '' }) {
        const mod = db.prepare("SELECT * FROM modules WHERE module_id = ? AND status = 'active'").get(moduleId);
        if (!mod)
            throw new Error(`Модуль «${moduleId}» не найден на витрине`);
        if (Number(mod.price || 0) > 0) {
            const err = new Error('Этот товар платный — для покупки требуется привязанный аккаунт владельца (owk1)');
            err.status = 402;
            throw err;
        }
        const verRow = db.prepare('SELECT * FROM module_versions WHERE module_id = ? AND version = ?').get(moduleId, mod.version);
        if (!verRow || !fs.existsSync(verRow.bundle_path))
            throw new Error('Архив актуальной версии модуля отсутствует на сервере');
        db.prepare('UPDATE modules SET sales_count = sales_count + 1, updated_at = ? WHERE module_id = ?')
            .run(Date.now(), moduleId);
        const updatedMod = db.prepare('SELECT * FROM modules WHERE module_id = ?').get(moduleId);
        return {
            ok: true,
            free: true,
            instanceId: String(instanceId || ''),
            module: formatModuleRow(updatedMod),
            license: null,
            archiveFilename: updatedMod.archive_filename || path.basename(verRow.bundle_path),
            bundleSha256: verRow.bundle_sha256,
            bundleBase64: fs.readFileSync(verRow.bundle_path).toString('base64'),
        };
    }

    /** Скачать актуальный архив модуля (доступно купившему аккаунту, автору или для бесплатных модулей). */
    /**
     * Принять потоковый файл весов опубликованной версии (для весов > 8 МБ, которые не
     * помещаются inline в publish). Пишет во временный файл, сверяет SHA-256 и размер с
     * объявленными в weights_json, затем атомарно переименовывает. Только автор модуля.
     */
    async function receiveWeightFile({ moduleId, version = '', rel = '', req, authorAccountId = '', declaredSha256 = '', declaredSize = 0 }) {
        const mod = db.prepare('SELECT * FROM modules WHERE module_id = ?').get(moduleId);
        if (!mod)
            throw new Error(`Модуль «${moduleId}» не найден`);
        if (!authorAccountId || mod.author_account_id !== authorAccountId) {
            const err = new Error('Загружать файлы весов может только автор модуля');
            err.status = 403;
            throw err;
        }
        const cleanRel = String(rel || '').replace(/\\/g, '/').replace(/^\/+/, '');
        if (!cleanRel || cleanRel.includes('..') || path.isAbsolute(cleanRel))
            throw new Error('Некорректный путь файла весов');
        const ver = String(version || mod.version);
        const safeVer = ver.replace(/[^a-zA-Z0-9._-]/g, '_');
        const verRow = db.prepare('SELECT * FROM module_versions WHERE module_id = ? AND version = ?').get(moduleId, ver);
        if (!verRow)
            throw new Error(`Версия «${ver}» модуля «${moduleId}» не опубликована`);
        let declared = [];
        try {
            const vmeta = verRow?.meta_json ? JSON.parse(verRow.meta_json) : null;
            if (Array.isArray(vmeta?.weights))
                declared = vmeta.weights;
        }
        catch { /* ignore */ }
        if (!declared.length) {
            try { declared = JSON.parse(mod.weights_json || '[]'); } catch { declared = []; }
        }
        const entry = (Array.isArray(declared) ? declared : []).find(w => String(w?.path || '').replace(/\\/g, '/') === cleanRel);
        if (!entry)
            throw new Error(`Файл «${cleanRel}» не объявлен в весах версии ${ver}`);
        const expectSha = String(declaredSha256 || entry.sha256 || '').toLowerCase();
        const expectSize = Number(declaredSize || entry.size || 0);

        const baseDir = path.resolve(bundlesDir, moduleId, `${safeVer}.weights`);
        const dest = path.resolve(baseDir, ...cleanRel.split('/'));
        if (!dest.startsWith(baseDir + path.sep))
            throw new Error('Выход за пределы каталога файлов пакета');
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        const tmp = `${dest}.upload-${crypto.randomBytes(6).toString('hex')}.part`;
        const hash = crypto.createHash('sha256');
        let size = 0;
        try {
            await new Promise((resolve, reject) => {
                const out = fs.createWriteStream(tmp);
                let settled = false;
                const fail = (err) => {
                    if (settled)
                        return;
                    settled = true;
                    out.destroy();
                    try { req.destroy(); } catch { /* ignore */ }
                    reject(err);
                };
                req.on('data', (chunk) => {
                    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
                    size += buf.length;
                    // Ранний стоп: больше объявленного размера — не ждём конца потока.
                    if (expectSize && size > expectSize)
                        return fail(new Error(`Размер потока превышает объявленный (${size} > ${expectSize})`));
                    hash.update(buf);
                    if (!out.write(buf))
                        req.pause();
                });
                out.on('drain', () => req.resume());
                req.on('end', () => out.end());
                req.on('aborted', () => fail(new Error('Клиент прервал загрузку файла весов')));
                req.on('error', fail);
                out.on('error', fail);
                out.on('finish', () => {
                    if (settled)
                        return;
                    settled = true;
                    resolve();
                });
            });
            const sha = hash.digest('hex');
            if (expectSha && sha !== expectSha)
                throw new Error(`SHA-256 загруженного файла не совпадает с объявленным (${sha} ≠ ${expectSha})`);
            if (expectSize && size !== expectSize)
                throw new Error(`Размер загруженного файла не совпадает с объявленным (${size} ≠ ${expectSize})`);
            fs.renameSync(tmp, dest);
            return { ok: true, path: cleanRel, size, sha256: sha };
        }
        catch (err) {
            try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ }
            throw err;
        }
    }

    function resolveWeightFile({ moduleId, requesterAccountId = '', filePath = '', version = '' }) {
        const mod = db.prepare('SELECT * FROM modules WHERE module_id = ?').get(moduleId);
        if (!mod)
            throw new Error(`Модуль «${moduleId}» не найден`);
        const isAuthor = requesterAccountId && mod.author_account_id === requesterAccountId;
        const purchase = requesterAccountId
            ? db.prepare("SELECT * FROM purchases WHERE module_id = ? AND buyer_account_id = ? AND status != 'refunded'").get(moduleId, requesterAccountId)
            : null;
        if (Number(mod.price) > 0 && !isAuthor && !purchase)
            throw new Error('Для скачивания файла платного модуля необходимо сначала приобрести его');
        const ver = String(version || mod.version);
        const safeVer = ver.replace(/[^a-zA-Z0-9._-]/g, '_');
        const rel = String(filePath || '').replace(/\\/g, '/').replace(/^\/+/, '');
        if (!rel || rel.includes('..') || path.isAbsolute(rel))
            throw new Error('Некорректный путь файла пакета');
        const baseDir = path.resolve(bundlesDir, moduleId, `${safeVer}.weights`);
        const abs = path.resolve(baseDir, ...rel.split('/'));
        if (!abs.startsWith(baseDir + path.sep))
            throw new Error('Выход за пределы каталога файлов пакета');
        if (!fs.existsSync(abs))
            throw new Error('Файл пакета не найден');
        return { filePath: abs, module: formatModuleRow(mod), size: fs.statSync(abs).size };
    }

    function downloadModule({ moduleId, requesterAccountId = '', rawBuffer = false }) {
        const mod = db.prepare('SELECT * FROM modules WHERE module_id = ?').get(moduleId);
        if (!mod)
            throw new Error(`Модуль «${moduleId}» не найден`);
        const isAuthor = requesterAccountId && mod.author_account_id === requesterAccountId;
        const purchase = requesterAccountId
            ? db.prepare("SELECT * FROM purchases WHERE module_id = ? AND buyer_account_id = ? AND status != 'refunded'").get(moduleId, requesterAccountId)
            : null;
        if (Number(mod.price) > 0 && !isAuthor && !purchase)
            throw new Error('Для скачивания платного модуля необходимо сначала приобрести его');
        const verRow = db.prepare('SELECT * FROM module_versions WHERE module_id = ? AND version = ?').get(moduleId, mod.version);
        if (!verRow || !fs.existsSync(verRow.bundle_path))
            throw new Error('Файл архива версии не найден');
        const buf = fs.readFileSync(verRow.bundle_path);
        const archiveFilename = mod.archive_filename || path.basename(verRow.bundle_path);
        if (rawBuffer) {
            return { ok: true, buffer: buf, isZip: isZipBuffer(buf), archiveFilename, module: formatModuleRow(mod) };
        }
        return {
            ok: true,
            module: formatModuleRow(mod),
            version: mod.version,
            archiveFilename,
            bundleSha256: verRow.bundle_sha256,
            bundleBase64: buf.toString('base64'),
        };
    }

    /**
     * Загрузить официальный каталог ODANT на витрину по всем 7 видам товаров:
     *  - плагины из корневого /PLUGINS, помеченные `excludeFromDistro: true`;
     *  - реальные пакеты репозитория: навыки, субагенты, классы данных, роли, модели и конфигурация сервера поддержки.
     * Официальные пакеты бесплатные (цена 0 ₽), повторный запуск идемпотентно обновляет витрину.
     */
    async function seedOfficialCatalog({
        modulesRootDir,
        absRepoRoot = process.cwd(),
        extraItems = [],
        officialAccountId = 'ODANT',
        officialAuthorName = 'ODANT',
        defaultPrice = 0,
    } = {}) {
        if (!modulesRootDir || !fs.existsSync(modulesRootDir))
            throw new Error('Корневая папка модулей для загрузки официального каталога не найдена');
        const seeded = [];
        const skipped = [];
        const officialPrice = Math.max(0, Math.round(Number(defaultPrice) || 0));

        const readHeading = (file) => {
            try {
                const raw = fs.readFileSync(file, 'utf-8');
                const m = raw.match(/^\s*#\s+(.+)$/m);
                return m ? m[1].trim() : '';
            }
            catch { return ''; }
        };

        const publishOne = async ({ absDir, kind, moduleId, label, summary, category, folderName, version = '1', icon = 'odant:module', provider = '', relLabel = '', price = undefined }) => {
            const findings = scanDirectoryForSecrets(absDir);
            if (findings.length > 0) {
                skipped.push({ rel: relLabel || folderName || moduleId, reason: `Найден секрет в ${findings[0].file}:${findings[0].line}` });
                return null;
            }
            const itemPrice = price !== undefined && price !== null ? Math.max(0, Math.round(Number(price))) : officialPrice;
            const cleanId = slugifyModuleId(moduleId || `${kind}-${folderName}`);
            const packed = packModuleZip(absDir, {
                kind, moduleId: cleanId, version, label, icon, color: '', category, summary, price: itemPrice,
                authorAccountId: officialAccountId, authorName: officialAuthorName, official: true, folderName, provider,
            });
            const res = publishModule({
                moduleId: cleanId, kind, version, label, icon, color: '', category, summary, folderName,
                archiveFilename: packed.archiveFilename, price: itemPrice, bundleBase64: packed.zipBase64,
                authorAccountId: officialAccountId, authorName: officialAuthorName, official: true,
            });
            seeded.push({ moduleId: res.module.moduleId || cleanId, kind, label: res.module.label, price: res.module.price });
            return res;
        };

        // 1. Официальные плагины из /PLUGINS с флагом excludeFromDistro: true
        const walk = async (curDir, relPrefix, depth) => {
            if (depth > 4) return;
            for (const ent of fs.readdirSync(curDir, { withFileTypes: true })) {
                if (!ent.isDirectory() || ent.name.startsWith('$') || ent.name.startsWith('#') || ent.name.startsWith('.'))
                    continue;
                const abs = path.join(curDir, ent.name);
                const rel = relPrefix ? `${relPrefix}/${ent.name}` : ent.name;
                const relFromRepo = path.relative(absRepoRoot, abs).replace(/\\/g, '/');
                const metaDir = findMetaDirName(abs);
                if (metaDir) {
                    const clsFile = path.join(abs, metaDir, 'class.js');
                    const clsObj = await readClassObject(clsFile);
                    const isContainer = clsObj?.container === true || clsObj?.allowTypes === metaDir;
                    if (!isContainer) {
                        if (clsObj?.marketplaceHub === true || clsObj?.supportHub === true || clsObj?.billingHub === true || clsObj?.supportHubPlugin === true || clsObj?.nodesRegistryHub === true || clsObj?.publicPage === true) {
                            skipped.push({ rel, reason: 'Хозяйский плагин сервера поддержки' });
                            continue;
                        }
                        if (!hasExcludeFromDistroFlagSync(absRepoRoot, relFromRepo)) {
                            skipped.push({ rel, reason: 'Входит в клиентский дистрибутив' });
                            continue;
                        }
                        const category = clsObj?.category || (rel.includes('/') ? rel.split('/')[0] : '');
                        const moduleId = slugifyModuleId(rel);
                        const mp = clsObj?.marketplace || {};
                        const clsVer = String(parseClassVersion(clsObj?.version ?? mp.version) ?? 1);
                        const kind = normalizeItemKind(mp.kind || 'plugin');
                        const itemPrice = mp.price !== undefined ? Number(mp.price) : officialPrice;
                        await publishOne({
                            absDir: abs, kind, moduleId, version: clsVer,
                            label: clsObj?.label || ent.name,
                            icon: clsObj?.icon || 'odant:module',
                            category,
                            summary: mp.summary || clsObj?.description || `Официальный модуль ODANT (${category || 'WORK'})`,
                            folderName: ent.name,
                            relLabel: rel,
                            price: mp.price !== undefined ? Number(mp.price) : officialPrice,
                        });
                        continue;
                    }
                }
                await walk(abs, rel, depth + 1);
            }
        };
        await walk(modulesRootDir, '', 0);

        // 2. Дополнительные официальные виды (навыки, субагенты, классы, роли, модели, конфигурации),
        //    собранные плагином по дереву WORK (метаданным узлов), без корневых путей в движке.
        for (const item of Array.isArray(extraItems) ? extraItems : []) {
            const relLabel = String(item?.relLabel || item?.folderName || item?.moduleId || '');
            let absDir = String(item?.absDir || '');
            let tmpDir = '';
            if (item?.agentFile) {
                try {
                    if (!fs.existsSync(item.agentFile)) {
                        skipped.push({ rel: relLabel, reason: 'Файл субагента не найден' });
                        continue;
                    }
                    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'work-hub-agent-'));
                    fs.copyFileSync(item.agentFile, path.join(tmpDir, path.basename(item.agentFile)));
                    absDir = tmpDir;
                }
                catch (err) {
                    skipped.push({ rel: relLabel, reason: String(err?.message || err) });
                    continue;
                }
            }
            try {
                if (!absDir || !fs.existsSync(absDir)) {
                    skipped.push({ rel: relLabel, reason: 'Папка пакета не найдена' });
                    continue;
                }
                const kind = normalizeItemKind(item.kind || 'plugin');
                const metaDir = findMetaDirName(absDir) || '';
                const clsObj = metaDir ? await readClassObject(path.join(absDir, metaDir, 'class.js')) : {};
                const folderName = String(item.folderName || path.basename(absDir));
                await publishOne({
                    absDir,
                    kind,
                    moduleId: item.moduleId || `${kind}-${folderName}`,
                    version: String(parseClassVersion(item.version ?? clsObj?.version) ?? 1),
                    label: item.label || clsObj?.label || folderName,
                    icon: item.icon || clsObj?.icon || 'odant:module',
                    category: item.category || '',
                    summary: item.summary || clsObj?.description || '',
                    folderName,
                    provider: item.provider || '',
                    relLabel,
                    price: item.price,
                });
            }
            finally {
                if (tmpDir)
                    fs.rmSync(tmpDir, { recursive: true, force: true });
            }
        }

        return { ok: true, seededCount: seeded.length, seeded, skipped };
    }

    /** Сводка администратора центрального Маркетплейса WORK. */
    function getAdminDashboard() {
        const modules = listCatalog({ includeHidden: true }).items;
        const pendingQueue = getPendingModerationQueue();
        // Единый ledger billing: кошельки, выводы, пополнения и комиссия — из billing.
        if (externalLedger && typeof externalLedger.getAdminDashboard === 'function') {
            const billingDash = externalLedger.getAdminDashboard() || {};
            const bStats = billingDash.stats || {};
            return {
                ok: true,
                commissionRate: billingDash.commissionRate ?? rate,
                minWithdrawal: billingDash.minWithdrawal ?? minOut,
                authorityPublicKey: keys.publicKey,
                singleLedger: 'billing',
                stats: {
                    totalModules: modules.length,
                    activeModules: modules.filter(m => m.status === 'active').length,
                    pendingModeration: new Set([...pendingQueue.map(v => v.moduleId), ...modules.filter(m => m.status === 'pending').map(m => m.moduleId)]).size,
                    totalSales: modules.reduce((s, m) => s + m.salesCount, 0),
                    grossRevenue: modules.reduce((s, m) => s + m.grossRevenue, 0),
                    platformCommission: Number(bStats.platformCommission || 0),
                    pendingWithdrawals: Number(bStats.pendingWithdrawals || 0),
                },
                pendingQueue,
                modules,
                wallets: billingDash.wallets || [],
                // Строки billing (snake_case) приводим к формату админки маркетплейса (camelCase).
                withdrawals: (billingDash.withdrawals || []).map(w => ({
                    withdrawalId: w.withdrawalId || w.withdrawal_id || '',
                    accountId: w.accountId || w.account_id || '',
                    amount: Number(w.amount || 0),
                    status: w.status || 'pending',
                    requisites: (() => {
                        if (w.requisites && typeof w.requisites === 'object') return w.requisites;
                        try { return JSON.parse(w.requisites_json || '{}'); } catch { return {}; }
                    })(),
                    adminNote: w.adminNote ?? w.admin_note ?? '',
                    createdAt: w.createdAt ?? w.created_at ?? 0,
                    resolvedAt: w.resolvedAt ?? w.resolved_at ?? null,
                })),
                topups: (billingDash.topups || []).map(t => ({
                    topupId: t.topupId || t.topup_id || '',
                    accountId: t.accountId || t.account_id || '',
                    amount: Number(t.amount || 0),
                    paymentMethod: t.paymentMethod || t.payment_method || '',
                    status: t.status || 'pending',
                    createdAt: t.createdAt ?? t.created_at ?? 0,
                    paidAt: t.paidAt ?? t.paid_at ?? null,
                })),
                charges: billingDash.charges || [],
                holds: billingDash.holds || [],
            };
        }
        const withdrawals = db.prepare('SELECT * FROM withdrawals ORDER BY created_at DESC LIMIT 100').all().map(w => ({
            withdrawalId: w.withdrawal_id,
            accountId: w.account_id,
            amount: Number(w.amount),
            status: w.status,
            requisites: JSON.parse(w.requisites_json || '{}'),
            adminNote: w.admin_note,
            createdAt: w.created_at,
            resolvedAt: w.resolved_at,
        }));
        const topups = db.prepare('SELECT * FROM topups ORDER BY created_at DESC LIMIT 100').all().map(t => ({
            topupId: t.topup_id,
            accountId: t.account_id,
            amount: Number(t.amount),
            paymentMethod: t.payment_method,
            status: t.status,
            createdAt: t.created_at,
            paidAt: t.paid_at,
        }));
        const accountRows = db.prepare(`
            SELECT DISTINCT SUBSTR(acc, 8) AS account_id FROM (
                SELECT debit_account AS acc FROM ledger_entries WHERE debit_account LIKE 'wallet:%'
                UNION
                SELECT credit_account AS acc FROM ledger_entries WHERE credit_account LIKE 'wallet:%'
            )
        `).all();
        const wallets = accountRows.map(r => ({
            accountId: r.account_id,
            balance: getWalletBalance(r.account_id),
        })).sort((a, b) => b.balance - a.balance);

        return {
            ok: true,
            commissionRate: rate,
            minWithdrawal: minOut,
            authorityPublicKey: keys.publicKey,
            stats: {
                totalModules: modules.length,
                activeModules: modules.filter(m => m.status === 'active').length,
                pendingModeration: new Set([...pendingQueue.map(v => v.moduleId), ...modules.filter(m => m.status === 'pending').map(m => m.moduleId)]).size,
                totalSales: modules.reduce((s, m) => s + m.salesCount, 0),
                grossRevenue: modules.reduce((s, m) => s + m.grossRevenue, 0),
                platformCommission: getPlatformCommissionTotal(),
                pendingWithdrawals: withdrawals.filter(w => w.status === 'pending').length,
            },
            pendingQueue,
            modules,
            wallets,
            withdrawals,
            topups,
        };
    }

    /** Извлечь и проверить авторизацию клиентского WORK-сервера из HTTP-заголовков. */
    function authenticateRequest(headers = {}, rawBody = '', { requireOwnerToken = false, allowDevHeaderAccount = false } = {}) {
        const getH = (k) => {
            const v = headers[k] ?? headers[k.toLowerCase()];
            return Array.isArray(v) ? v[0] : String(v || '').trim();
        };
        const tokenStr = getH('x-work-owner-token');
        const nodePub = getH('x-work-node-pubkey');
        const nodeFp = getH('x-work-node-fingerprint');
        const nodeTs = getH('x-work-ts');
        const nodeSig = getH('x-work-node-sig');

        if (nodePub && nodeSig && nodeTs) {
            const bodyHash = crypto.createHash('sha256').update(String(rawBody || '')).digest('hex');
            const ok = verifyNodeSig(`${nodeTs}.${bodyHash}`, nodeSig, nodePub);
            if (!ok) {
                const err = new Error('Неверная криптографическая подпись узла WORK');
                err.status = 401;
                throw err;
            }
        }

        let accountId = '';
        let email = '';
        if (tokenStr) {
            const ok = verifyOwnerAccessToken(tokenStr, trustedOwnerPublicKey || keys.publicKey);
            if (!ok) {
                const err = new Error('Недействительный токен владельца (owk1)');
                err.status = 401;
                throw err;
            }
            const parsed = parseOwnerAccessToken(tokenStr);
            accountId = String(parsed.payload.accountId || '').trim();
            email = String(parsed.payload.email || '').trim();
        }
        else if (allowDevHeaderAccount) {
            accountId = getH('x-work-account-id');
        }

        if (requireOwnerToken && !accountId) {
            const err = new Error('Требуется привязанный токен владельца сервера поддержки (owk1)');
            err.status = 401;
            throw err;
        }
        return { accountId, email, nodePubkey: nodePub, nodeFingerprint: nodeFp };
    }

    /** Универсальный HTTP-роутер для `/api/marketplace/*` и `/api/wallet/*`. */
    async function handleHttpRequest(req, res, { allowDevHeaderAccount = false } = {}) {
        const sendJson = (status, data) => {
            res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify(data));
        };
        const readBody = async () => {
            if (req.method === 'GET' || req.method === 'HEAD')
                return '';
            const chunks = [];
            for await (const ch of req)
                chunks.push(Buffer.isBuffer(ch) ? ch : Buffer.from(ch));
            return Buffer.concat(chunks).toString('utf-8');
        };

        try {
            const url = new URL(`https://localhost${req.url || '/'}`);
            const pathname = decodeURIComponent(url.pathname).replace(/\/+$/, '');
            const method = String(req.method || 'GET').toUpperCase();

            // Потоковая загрузка файла весов (> 8 МБ) — тело НЕ читаем как JSON-строку.
            if (method === 'POST' && pathname === '/api/marketplace/publish-weight') {
                const auth = authenticateRequest(req.headers, '', { requireOwnerToken: true, allowDevHeaderAccount });
                const getH = (k) => {
                    const v = req.headers[k] ?? req.headers[k.toLowerCase()];
                    return Array.isArray(v) ? v[0] : String(v || '').trim();
                };
                const result = await receiveWeightFile({
                    moduleId: url.searchParams.get('moduleId') || '',
                    version: url.searchParams.get('version') || '',
                    rel: url.searchParams.get('path') || '',
                    req,
                    authorAccountId: auth.accountId,
                    declaredSha256: getH('x-work-weight-sha256'),
                    declaredSize: Number(getH('x-work-weight-size')) || 0,
                });
                return sendJson(200, result);
            }

            const rawBody = await readBody();
            const body = rawBody ? JSON.parse(rawBody) : {};

            if (method === 'GET' && pathname === '/api/marketplace/catalog') {
                return sendJson(200, listCatalog({
                    query: url.searchParams.get('q') || '',
                    category: url.searchParams.get('category') || '',
                    kind: url.searchParams.get('kind') || '',
                }));
            }
            if (method === 'POST' && pathname === '/api/marketplace/publish') {
                const auth = authenticateRequest(req.headers, rawBody, { requireOwnerToken: true, allowDevHeaderAccount });
                if (!body.authorSignature || typeof body.authorSignature !== 'object')
                    throw new Error('Публикация требует подписи автора (authorSignature)');
                if (!verifyPluginAuthorship(body.authorSignature))
                    throw new Error('Подпись авторства недействительна');
                const published = publishModule({
                    ...body,
                    authorAccountId: auth.accountId,
                    official: false,
                    authorName: body.authorName || auth.email || auth.accountId,
                    authorNodePubkey: body.authorNodePubkey || body.authorSignature.nodePublicKey || auth.nodePubkey,
                });
                if (moderationEnabled && published?.status === 'pending' && typeof aiReviewer === 'function') {
                    const aiRes = await runAiModeration({ moduleId: published.module?.moduleId || body.moduleId, version: published.version || body.version }).catch(() => null);
                    if (aiRes) {
                        published.ai = aiRes.ai || null;
                        if (aiRes.status) published.status = aiRes.status;
                        if (published.module) published.module.status = aiRes.status || published.module.status;
                    }
                }
                return sendJson(200, published);
            }
            if (method === 'POST' && pathname === '/api/marketplace/unpublish') {
                const auth = authenticateRequest(req.headers, rawBody, { requireOwnerToken: true, allowDevHeaderAccount });
                return sendJson(200, unpublishModule({
                    moduleId: body.moduleId,
                    actorAccountId: auth.accountId,
                }));
            }
            if (method === 'GET' && pathname === '/api/marketplace/my-stats') {
                const auth = authenticateRequest(req.headers, '', { requireOwnerToken: true, allowDevHeaderAccount });
                return sendJson(200, getAuthorStats(auth.accountId));
            }
            if (method === 'POST' && pathname === '/api/marketplace/install') {
                const instId = String(body.instanceId || req.headers['x-work-server-id'] || '').trim();
                return sendJson(200, installFreeModule({
                    moduleId: body.moduleId,
                    instanceId: instId,
                }));
            }
            if (method === 'POST' && pathname === '/api/marketplace/buy') {
                const modRow = db.prepare("SELECT price FROM modules WHERE module_id = ? AND status = 'active'").get(body.moduleId);
                if (modRow && Number(modRow.price || 0) === 0 && !req.headers['x-work-owner-token']) {
                    const instId = String(body.instanceId || req.headers['x-work-server-id'] || '').trim();
                    return sendJson(200, installFreeModule({ moduleId: body.moduleId, instanceId: instId }));
                }
                const auth = authenticateRequest(req.headers, rawBody, { requireOwnerToken: true, allowDevHeaderAccount });
                return sendJson(200, buyModule({
                    moduleId: body.moduleId,
                    buyerAccountId: auth.accountId,
                    buyerNodeFingerprint: auth.nodeFingerprint,
                    projects: body.projects,
                }));
            }
            if (method === 'GET' && pathname.startsWith('/api/marketplace/download/')) {
                const auth = authenticateRequest(req.headers, '', { requireOwnerToken: false, allowDevHeaderAccount });
                const fileMatch = pathname.match(/^\/api\/marketplace\/download\/([^/]+)\/file$/);
                if (fileMatch) {
                    const target = resolveWeightFile({
                        moduleId: decodeURIComponent(fileMatch[1]),
                        requesterAccountId: auth.accountId,
                        filePath: url.searchParams.get('path') || '',
                        version: url.searchParams.get('version') || '',
                    });
                    await streamFileWithRange(req, res, target.filePath, {
                        contentType: 'application/octet-stream',
                        downloadName: path.basename(target.filePath),
                        cacheControl: 'private, max-age=3600',
                    });
                    return;
                }
                const modId = pathname.slice('/api/marketplace/download/'.length);
                const wantRaw = url.searchParams.get('format') === 'zip' || url.searchParams.get('raw') === '1';
                if (wantRaw) {
                    const dl = downloadModule({ moduleId: modId, requesterAccountId: auth.accountId, rawBuffer: true });
                    const safeName = encodeURIComponent(dl.archiveFilename || `${modId}.zip`);
                    res.writeHead(200, {
                        'Content-Type': dl.isZip ? 'application/zip' : 'application/gzip',
                        'Content-Disposition': `attachment; filename*=UTF-8''${safeName}`,
                        'Content-Length': String(dl.buffer.length),
                    });
                    res.end(dl.buffer);
                    return;
                }
                return sendJson(200, downloadModule({
                    moduleId: modId,
                    requesterAccountId: auth.accountId,
                }));
            }
            if (method === 'GET' && pathname === '/api/wallet/summary') {
                const auth = authenticateRequest(req.headers, '', { requireOwnerToken: true, allowDevHeaderAccount });
                return sendJson(200, getWalletSummary(auth.accountId));
            }
            if (method === 'POST' && pathname === '/api/wallet/topup') {
                const auth = authenticateRequest(req.headers, rawBody, { requireOwnerToken: true, allowDevHeaderAccount });
                return sendJson(200, createTopupOrder({
                    accountId: auth.accountId,
                    amount: body.amount,
                    paymentMethod: body.paymentMethod,
                }));
            }
            if (method === 'POST' && pathname === '/api/wallet/withdraw') {
                const auth = authenticateRequest(req.headers, rawBody, { requireOwnerToken: true, allowDevHeaderAccount });
                return sendJson(200, createWithdrawal({
                    accountId: auth.accountId,
                    amount: body.amount,
                    requisites: body.requisites,
                }));
            }
            return sendJson(404, { ok: false, error: `Маршрут не найден: ${method} ${pathname}` });
        }
        catch (err) {
            const status = err?.status || (err?.code === 'INSUFFICIENT_FUNDS' ? 402 : 400);
            return sendJson(status, { ok: false, error: String(err?.message || err), code: err?.code || '' });
        }
    }

    function close() {
        try { db.close(); } catch { /* ignore */ }
    }

    return {
        dbPath: absDbPath,
        getKeys,
        getWalletBalance,
        getHeldBalance,
        releaseRoyaltyHolds,
        getPlatformCommissionTotal,
        creditWallet,
        createTopupOrder,
        confirmTopup,
        createWithdrawal,
        resolveWithdrawal,
        getWalletSummary,
        publishModule,
        unpublishModule,
        updateModuleListing,
        moderateModule,
        runAiModeration,
        listModuleVersions,
        getModuleVersions: listModuleVersions,
        getPendingModerationQueue,
        listCatalog,
        getAuthorStats,
        listUserPurchases,
        buyModule,
        getOwnerModuleLicenses,
        renewModuleLicense,
        recordManualModuleLicense,
        refundPurchase,
        installFreeModule,
        downloadModule,
        resolveWeightFile,
        receiveWeightFile,
        seedOfficialCatalog,
        getAdminDashboard,
        authenticateRequest,
        handleHttpRequest,
        close,
    };
}

function formatModuleRow(r) {
    if (!r) return null;
    let tags = [];
    try { tags = JSON.parse(r.tags_json || '[]'); } catch { tags = []; }
    let pricing = null;
    try { pricing = r.pricing_json ? JSON.parse(r.pricing_json) : null; } catch { pricing = null; }
    let requires = [];
    try { requires = r.requires_json ? JSON.parse(r.requires_json) : []; } catch { requires = []; }
    let authorSignature = null;
    try { authorSignature = r.author_signature_json ? JSON.parse(r.author_signature_json) : null; } catch { authorSignature = null; }
    let weights = [];
    try { weights = r.weights_json ? JSON.parse(r.weights_json) : []; } catch { weights = []; }
    return {
        moduleId: r.module_id,
        kind: normalizeItemKind(r.kind || 'plugin'),
        weights,
        label: r.label,
        icon: r.icon || 'odant:module',
        color: r.color || '',
        category: r.category || '',
        summary: r.summary || '',
        tags,
        folderName: r.folder_name,
        archiveFilename: r.archive_filename || '',
        provider: r.provider || '',
        moderationNote: r.moderation_note || '',
        authorAccountId: r.author_account_id,
        authorName: r.author_name || r.author_account_id,
        price: Number(r.price),
        pricing,
        requires: Array.isArray(requires) ? requires : [],
        authorSignature,
        version: r.version,
        bundleSha256: r.bundle_sha256,
        official: Boolean(r.official),
        status: r.status,
        salesCount: Number(r.sales_count || 0),
        grossRevenue: Number(r.gross_revenue || 0),
        authorRevenue: Number(r.author_revenue || 0),
        createdAt: r.created_at,
        updatedAt: r.updated_at,
    };
}
