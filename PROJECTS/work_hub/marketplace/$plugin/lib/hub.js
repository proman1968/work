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
} from '../../../../../sources/modules/marketplace/index.js';
import { CLASS_ARCHIVE_MANIFEST, buildArchiveFilename } from '../../../../../sources/server/class/archive.js';
import {
    parseOwnerAccessToken,
    verifyOwnerAccessToken,
    signModuleLicense,
} from '../../../../../sources/modules/license/index.js';
import { verify as verifyNodeSig } from '../../../../../sources/modules/nodes/identity.js';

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

/** Создать экземпляр серверного хранилища Маркетплейса WORK и work-wallet. */
export function createMarketplaceHub({
    dataDir,
    commissionRate = DEFAULT_COMMISSION_RATE,
    minWithdrawal = MIN_WITHDRAWAL_AMOUNT,
    authorityPrivateKey = '',
    authorityPublicKey = '',
    authorityKeyFile = '',
    secretFile = '',
    allowAutoGenerateKey = false,
        aiAutoModeration = false,
    trustedOwnerPublicKey = '',
    trustedPublishers = ['ODANT'],
    requireModeration = false,
    royaltyHoldDays = 0,
    graceDays = 7,
} = {}) {
    if (!dataDir)
        throw new Error('Не указана директория хранения Маркетплейса (dataDir)');
    const absDataDir = path.resolve(dataDir);
    const bundlesDir = path.join(absDataDir, 'bundles');
    fs.mkdirSync(bundlesDir, { recursive: true });
    const trustedSet = new Set(
        (Array.isArray(trustedPublishers) ? trustedPublishers : String(trustedPublishers || '').split(','))
            .map(s => String(s || '').trim())
            .filter(Boolean)
    );
    const moderationEnabled = Boolean(requireModeration);

    const dbPath = path.join(absDataDir, 'marketplace.db');
    const db = new DatabaseSync(dbPath);
    db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');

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
            version TEXT NOT NULL DEFAULT '1.0.0',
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
            UNIQUE(module_id, buyer_account_id)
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
    const purCols = new Set(db.prepare('PRAGMA table_info(purchases)').all().map(c => c.name));
    if (!purCols.has('status'))
        db.exec("ALTER TABLE purchases ADD COLUMN status TEXT NOT NULL DEFAULT 'active'");
    if (!purCols.has('refunded_at'))
        db.exec('ALTER TABLE purchases ADD COLUMN refunded_at INTEGER');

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
        const acc = walletAccount(accountId);
        const cr = db.prepare('SELECT COALESCE(SUM(amount), 0) AS s FROM ledger_entries WHERE credit_account = ?').get(acc)?.s || 0;
        const dr = db.prepare('SELECT COALESCE(SUM(amount), 0) AS s FROM ledger_entries WHERE debit_account = ?').get(acc)?.s || 0;
        return Number(cr) - Number(dr);
    }

    /** Баланс накопленной комиссии платформы. */
    function getPlatformCommissionTotal() {
        const cr = db.prepare('SELECT COALESCE(SUM(amount), 0) AS s FROM ledger_entries WHERE credit_account = ?').get(ACCOUNT_COMMISSION)?.s || 0;
        const dr = db.prepare('SELECT COALESCE(SUM(amount), 0) AS s FROM ledger_entries WHERE debit_account = ?').get(ACCOUNT_COMMISSION)?.s || 0;
        return Number(cr) - Number(dr);
    }

    /** Роялти автора на 14-дневном холде (ещё недоступны к выводу, но уже начислены). */
    function getHeldBalance(accountId) {
        const acc = holdAccount(accountId);
        const cr = db.prepare('SELECT COALESCE(SUM(amount), 0) AS s FROM ledger_entries WHERE credit_account = ?').get(acc)?.s || 0;
        const dr = db.prepare('SELECT COALESCE(SUM(amount), 0) AS s FROM ledger_entries WHERE debit_account = ?').get(acc)?.s || 0;
        return Number(cr) - Number(dr);
    }

    /** Перевести созревшие роялти с холда на доступный баланс кошелька. */
    function releaseRoyaltyHolds({ now = Date.now(), accountId = '' } = {}) {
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
        version = '1.0.0',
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
    }) {
        if (!authorAccountId)
            throw new Error('Требуется аккаунт автора (токен владельца owk1)');
        const cleanId = slugifyModuleId(moduleId || folderName || label);
        const cleanKind = normalizeItemKind(kind);
        const existing = db.prepare('SELECT * FROM modules WHERE module_id = ?').get(cleanId);
        if (existing && existing.author_account_id !== authorAccountId && !official)
            throw new Error(`Модуль «${cleanId}» уже опубликован другим автором`);

        const hasPricing = pricing && typeof pricing === 'object' && !Array.isArray(pricing);
        const nextPricing = hasPricing ? normalizePricingPolicy(pricing, { allowFree: Boolean(official) }) : null;
        if (authorSignature && typeof authorSignature === 'object') {
            if (!verifyPluginAuthorship(authorSignature))
                throw new Error('Подпись авторства плагина недействительна');
            if (authorSignature.pluginId && slugifyModuleId(authorSignature.pluginId) !== cleanId)
                throw new Error('Подпись авторства относится к другому pluginId');
            if (authorSignature.ownerAccountId && authorSignature.ownerAccountId !== authorAccountId)
                throw new Error('Подпись авторства выдана на другой аккаунт владельца');
        }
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
        const safeVer = String(version || '1.0.0').replace(/[^a-zA-Z0-9._-]/g, '_');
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

        const isTrusted = Boolean(official || trustedSet.has(authorAccountId));
        let nextStatus = (moderationEnabled && !isTrusted) ? 'pending' : 'active';
        if (aiAutoModeration && !isTrusted && moderationEnabled) {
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
                official: Boolean(official),
                trusted: isTrusted,
            });
            if (moderation.decision === 'reject')
                throw new Error('Автомодерация отклонила пакет: ' + moderation.reasons.join('; '));
            if (moderation.decision === 'approve')
                nextStatus = 'active';
        }
        const fName = String(folderName || cleanId).replace(/[\\/]+/g, '_');
        const finalArchiveName = String(archiveFilename || buildArchiveFilename({
            type: checked.bundle?.type || '$class',
            id: fName,
            version: String(version || '1.0.0'),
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

        db.exec('BEGIN IMMEDIATE');
        try {
            if (existing) {
                db.prepare(`
                    UPDATE modules
                    SET kind = ?, label = ?, icon = ?, color = ?, category = ?, summary = ?, tags_json = ?,
                        folder_name = ?, archive_filename = ?, author_name = ?, author_node_pubkey = ?, price = ?,
                        version = ?, bundle_sha256 = ?, official = ?, status = ?, updated_at = ?,
                        pricing_json = ?, requires_json = ?, author_signature_json = ?, weights_json = ?
                    WHERE module_id = ?
                `).run(
                    cleanKind,
                    String(label || existing.label),
                    String(icon || existing.icon),
                    String(color || existing.color),
                    String(category || existing.category),
                    String(summary || existing.summary),
                    tagsJson,
                    fName,
                    finalArchiveName,
                    String(authorName || existing.author_name),
                    String(authorNodePubkey || existing.author_node_pubkey),
                    finalPrice,
                    String(version || '1.0.0'),
                    checked.bundleSha256,
                    official ? 1 : existing.official,
                    nextStatus,
                    now,
                    pricingJson,
                    requiresJson,
                    authorSigJson,
                    weightsJson,
                    cleanId,
                );
            }
            else {
                db.prepare(`
                    INSERT INTO modules (
                        module_id, kind, label, icon, color, category, summary, tags_json, folder_name, archive_filename,
                        author_account_id, author_name, author_node_pubkey, price, version,
                        bundle_sha256, official, status, created_at, updated_at,
                        pricing_json, requires_json, author_signature_json, weights_json
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                `).run(
                    cleanId,
                    cleanKind,
                    String(label || cleanId),
                    String(icon || 'odant:module'),
                    String(color || ''),
                    String(category || ''),
                    String(summary || ''),
                    tagsJson,
                    fName,
                    finalArchiveName,
                    authorAccountId,
                    String(authorName || ''),
                    String(authorNodePubkey || ''),
                    finalPrice,
                    String(version || '1.0.0'),
                    checked.bundleSha256,
                    official ? 1 : 0,
                    nextStatus,
                    now,
                    now,
                    pricingJson,
                    requiresJson,
                    authorSigJson,
                    weightsJson,
                );
            }
            db.prepare(`
                INSERT INTO module_versions (module_id, version, bundle_sha256, bundle_path, size_bytes, file_count, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(module_id, version) DO UPDATE SET
                    bundle_sha256 = excluded.bundle_sha256,
                    bundle_path = excluded.bundle_path,
                    size_bytes = excluded.size_bytes,
                    file_count = excluded.file_count,
                    created_at = excluded.created_at
            `).run(cleanId, String(version || '1.0.0'), checked.bundleSha256, bundleFile, checked.gzipBuf.length, checked.fileCount, now);
            db.exec('COMMIT');
        }
        catch (err) {
            db.exec('ROLLBACK');
            throw err;
        }

        return { ok: true, module: formatModuleRow(db.prepare('SELECT * FROM modules WHERE module_id = ?').get(cleanId)) };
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

    /** Модерация публикации стороннего автора: одобрить (active) или отклонить (rejected). */
    function moderateModule({ moduleId, approve = true, note = '' }) {
        const row = db.prepare('SELECT * FROM modules WHERE module_id = ?').get(moduleId);
        if (!row)
            throw new Error('Модуль не найден на витрине');
        const nextStatus = approve ? 'active' : 'rejected';
        db.prepare('UPDATE modules SET status = ?, moderation_note = ?, updated_at = ? WHERE module_id = ?')
            .run(nextStatus, String(note || ''), Date.now(), moduleId);
        // После 3 одобренных публикаций без нарушений автор получает статус доверенного издателя
        if (approve && row.author_account_id && !trustedSet.has(row.author_account_id)) {
            const approved = Number(db.prepare("SELECT COUNT(*) AS n FROM modules WHERE author_account_id = ? AND status = 'active'").get(row.author_account_id)?.n || 0);
            if (approved >= 3)
                trustedSet.add(row.author_account_id);
        }
        return { ok: true, module: formatModuleRow(db.prepare('SELECT * FROM modules WHERE module_id = ?').get(moduleId)) };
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
            .map(formatModuleRow);
        return {
            ok: true,
            authorAccountId,
            walletBalance: getWalletBalance(authorAccountId),
            totalSales: rows.reduce((s, r) => s + r.salesCount, 0),
            totalAuthorRevenue: rows.reduce((s, r) => s + r.authorRevenue, 0),
            items: rows,
        };
    }

    /**
     * Купить модуль из Маркетплейса WORK:
     *  - если уже куплен этим аккаунтом — возвращает имеющуюся лицензию и актуальный пакет без повторного списания;
     *  - атомарно списывает сумму с work-wallet покупателя и расщепляет её:
     *    (1 - commissionRate) → work-wallet автора, commissionRate → platform:commission;
     *  - подписывает Ed25519 лицензию `WORK-MOD-LIC-v1`.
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

        // Если модуль уже куплен этим аккаунтом (или покупатель — сам автор)
        const existingPurchase = db.prepare('SELECT * FROM purchases WHERE module_id = ? AND buyer_account_id = ?')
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

        const license = signModuleLicense(licenseInput, keys.privateKey, keys.publicKey);
        const purchaseId = `PUR-${crypto.randomBytes(6).toString('hex').toUpperCase()}`;

        db.exec('BEGIN IMMEDIATE');
        try {
            if (chargeAmount > 0) {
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
                    author_account_id, price, commission_amount, author_amount, license_json, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `).run(
                purchaseId, moduleId, buyerAccountId, String(buyerNodeFingerprint || ''),
                mod.author_account_id, chargeAmount, commissionAmount, authorAmount,
                JSON.stringify(license), now,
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
            throw err;
        }

        return {
            ok: true,
            alreadyOwned: false,
            purchaseId,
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
    function resolveWeightFile({ moduleId, requesterAccountId = '', filePath = '', version = '' }) {
        const mod = db.prepare('SELECT * FROM modules WHERE module_id = ?').get(moduleId);
        if (!mod)
            throw new Error(`Модуль «${moduleId}» не найден`);
        const isAuthor = requesterAccountId && mod.author_account_id === requesterAccountId;
        const purchase = requesterAccountId
            ? db.prepare('SELECT * FROM purchases WHERE module_id = ? AND buyer_account_id = ?').get(moduleId, requesterAccountId)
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
            ? db.prepare('SELECT * FROM purchases WHERE module_id = ? AND buyer_account_id = ?').get(moduleId, requesterAccountId)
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
     *  - реальные пакеты репозитория: навыки, субагенты, классы данных, роли, модели и конфигурация WORK HUB.
     * Официальные пакеты бесплатные (цена 0 ₽), повторный запуск идемпотентно обновляет витрину.
     */
    async function seedOfficialCatalog({
        modulesRootDir,
        absRepoRoot = process.cwd(),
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

        const publishOne = async ({ absDir, kind, moduleId, label, summary, category, folderName, version = '1.0.0', icon = 'odant:module', provider = '', relLabel = '', price = undefined }) => {
            const findings = scanDirectoryForSecrets(absDir);
            if (findings.length > 0) {
                skipped.push({ rel: relLabel || folderName || moduleId, reason: `Найден секрет в ${findings[0].file}:${findings[0].line}` });
                return null;
            }
            const itemPrice = price !== undefined && price !== null ? Math.max(0, Math.round(Number(price))) : officialPrice;
            const packed = packModuleZip(absDir, {
                kind, moduleId, version, label, icon, color: '', category, summary, price: itemPrice,
                authorAccountId: officialAccountId, authorName: officialAuthorName, official: true, folderName, provider,
            });
            const res = publishModule({
                moduleId, kind, version, label, icon, color: '', category, summary, folderName,
                archiveFilename: packed.archiveFilename, price: itemPrice, bundleBase64: packed.zipBase64,
                authorAccountId: officialAccountId, authorName: officialAuthorName, official: true,
            });
            seeded.push({ moduleId: res.module.moduleId, kind, label: res.module.label, price: res.module.price });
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
                        if (clsObj?.marketplaceHub === true || clsObj?.supportHub === true || clsObj?.billingHub === true || clsObj?.workHub === true) {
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
                        const clsVer = String(clsObj?.version ?? mp.version ?? '1.0.0');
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

        // 2. Навыки (.$skill) из $server/ai/skills и content-factory
        const addSkillDirs = async (baseDir, category = 'Навыки') => {
            if (!fs.existsSync(baseDir))
                return;
            for (const ent of fs.readdirSync(baseDir, { withFileTypes: true })) {
                if (!ent.isDirectory())
                    continue;
                const dir = path.join(baseDir, ent.name);
                const md = path.join(dir, 'SKILL.md');
                if (!fs.existsSync(md))
                    continue;
                const title = readHeading(md) || ent.name;
                const moduleId = 'skill-' + slugifyModuleId(ent.name);
                await publishOne({
                    absDir: dir, kind: 'skill', moduleId, label: title,
                    summary: `Навык ИИ-агентов WORK: ${title}`, category, folderName: ent.name,
                    relLabel: path.relative(absRepoRoot, dir).replace(/\\/g, '/'),
                });
            }
        };
        await addSkillDirs(path.join(absRepoRoot, '$server', 'ai', 'skills'));
        await addSkillDirs(path.join(modulesRootDir, 'content-factory', '$plugin', 'ai', 'skills'));

        // 3. Субагенты (.$agent) из $server/ai/agents и content-factory (одиночный <id>.md)
        const addAgentFiles = async (baseDir, category = 'Субагенты') => {
            if (!fs.existsSync(baseDir))
                return;
            for (const ent of fs.readdirSync(baseDir, { withFileTypes: true })) {
                if (!ent.isFile() || !/\.md$/i.test(ent.name) || /^readme\.md$/i.test(ent.name))
                    continue;
                const id = ent.name.replace(/\.md$/i, '');
                const title = readHeading(path.join(baseDir, ent.name)) || id;
                const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'work-hub-agent-'));
                try {
                    fs.copyFileSync(path.join(baseDir, ent.name), path.join(tmpDir, ent.name));
                    await publishOne({
                        absDir: tmpDir, kind: 'agent', moduleId: 'agent-' + slugifyModuleId(id), label: title,
                        summary: `Субагент ИИ-агентов WORK: ${title}`, category, folderName: id,
                        relLabel: path.relative(absRepoRoot, path.join(baseDir, ent.name)).replace(/\\/g, '/'),
                    });
                }
                finally {
                    fs.rmSync(tmpDir, { recursive: true, force: true });
                }
            }
        };
        await addAgentFiles(path.join(absRepoRoot, '$server', 'ai', 'agents'));
        await addAgentFiles(path.join(modulesRootDir, 'content-factory', '$plugin', 'ai', 'agents'));

        // 4. Классы данных, роли и конфигурация из проекта WORK HUB (реальные пакеты, без #system)
        const hubDir = path.join(absRepoRoot, 'PROJECTS', 'work_hub');
        if (fs.existsSync(hubDir)) {
            const classDefs = [
                ['Клиенты', 'class-clients', 'Классы данных'],
                ['Серверы', 'class-servers', 'Классы данных'],
                ['Лицензии', 'class-licenses', 'Классы данных'],
                ['Заказы', 'class-orders', 'Классы данных'],
                ['Партнёры', 'class-partners', 'Классы данных'],
                ['Обращения', 'class-tickets', 'Классы данных'],
            ];
            for (const [folder, moduleId, category] of classDefs) {
                const dir = path.join(hubDir, folder);
                if (!fs.existsSync(dir) || !findMetaDirName(dir))
                    continue;
                const metaDir = findMetaDirName(dir);
                const clsObj = await readClassObject(path.join(dir, metaDir, 'class.js')) || {};
                await publishOne({
                    absDir: dir, kind: 'class', moduleId,
                    label: clsObj.label || folder,
                    summary: clsObj.description || `Класс данных WORK: ${folder}`,
                    category, folderName: folder,
                    relLabel: `PROJECTS/work_hub/${folder}`,
                });
            }
            const roleDefs = [
                ['Директор Хаба', 'role-hub-director', 'Роли'],
                ['Модератор Маркетплейса', 'role-marketplace-moderator', 'Роли'],
                ['Биллинг и Лицензии', 'role-billing-licensing', 'Роли'],
                ['Поддержка и Партнёры', 'role-support-partners', 'Роли'],
            ];
            for (const [folder, moduleId, category] of roleDefs) {
                const dir = path.join(hubDir, folder);
                if (!fs.existsSync(dir) || !findMetaDirName(dir))
                    continue;
                const metaDir = findMetaDirName(dir);
                const clsObj = await readClassObject(path.join(dir, metaDir, 'class.js')) || {};
                await publishOne({
                    absDir: dir, kind: 'role', moduleId,
                    label: clsObj.label || folder,
                    summary: clsObj.description || `Роль ИИ-агента WORK: ${folder}`,
                    category, folderName: folder,
                    relLabel: `PROJECTS/work_hub/${folder}`,
                });
            }
            const projectMeta = path.join(hubDir, '$project', 'class.js');
            if (fs.existsSync(projectMeta)) {
                const projObj = await readClassObject(projectMeta) || {};
                await publishOne({
                    absDir: hubDir, kind: 'project', moduleId: 'project-work-hub',
                    label: projObj.label || 'WORK HUB',
                    summary: projObj.description || 'Готовая конфигурация центра экосистемы ODANT-WORK: 4 ИИ-роли, 6 плагинов, 6 классов данных',
                    category: 'Конфигурации', folderName: 'work_hub',
                    relLabel: 'PROJECTS/work_hub',
                });
            }
        }

        // 5. Локальные модели ИИ (.$ai) из /MODELS/odant
        const modelsBase = path.join(absRepoRoot, 'MODELS', 'odant');
        if (fs.existsSync(modelsBase)) {
            for (const ent of fs.readdirSync(modelsBase, { withFileTypes: true })) {
                if (!ent.isDirectory() || ent.name.startsWith('$'))
                    continue;
                const dir = path.join(modelsBase, ent.name);
                const metaDir = findMetaDirName(dir);
                if (metaDir !== '$ai')
                    continue;
                const clsObj = await readClassObject(path.join(dir, '$ai', 'class.js')) || {};
                await publishOne({
                    absDir: dir, kind: 'model', moduleId: 'model-' + slugifyModuleId(ent.name),
                    label: clsObj.label || ent.name,
                    summary: clsObj.description || `Локальная модель ИИ ODANT: ${ent.name}`,
                    category: 'ИИ-модели', folderName: ent.name, provider: 'odant',
                    relLabel: `MODELS/odant/${ent.name}`,
                });
            }
        }

        return { ok: true, seededCount: seeded.length, seeded, skipped };
    }

    /** Сводка администратора центрального Маркетплейса WORK. */
    function getAdminDashboard() {
        const modules = listCatalog({ includeHidden: true }).items;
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
                pendingModeration: modules.filter(m => m.status === 'pending').length,
                totalSales: modules.reduce((s, m) => s + m.salesCount, 0),
                grossRevenue: modules.reduce((s, m) => s + m.grossRevenue, 0),
                platformCommission: getPlatformCommissionTotal(),
                pendingWithdrawals: withdrawals.filter(w => w.status === 'pending').length,
            },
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
            const err = new Error('Требуется привязанный токен владельца work.odant.org (owk1)');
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
                return sendJson(200, publishModule({
                    ...body,
                    authorAccountId: auth.accountId,
                    authorName: body.authorName || auth.email || auth.accountId,
                    authorNodePubkey: auth.nodePubkey,
                }));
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
        dbPath,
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
        listCatalog,
        getAuthorStats,
        buyModule,
        refundPurchase,
        installFreeModule,
        downloadModule,
        resolveWeightFile,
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
