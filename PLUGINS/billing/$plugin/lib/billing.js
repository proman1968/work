/**
 * Единый расчётный центр экосистемы WORK (хозяйский плагин `work-billing`).
 *
 * Реализует на двойной записи SQLite (исправление только сторно):
 *  - виртуальные кошельки владельцев (`wallet:<accountId>`);
 *  - приём пополнений (ЮKassa / счёт) и заявки на вывод (от 1 000 ₽, HITL);
 *  - сплит 70% автору / 30% платформе (с опциональной долей партнёра-франчайзи из доли платформы);
 *  - 14-дневный холд роялти автора с разблокировкой и возвратом (сторно);
 *  - подписки на плагины, автопродление и 7-дневный grace-буфер при нехватке средств;
 *  - строго предоплатную модель кошелька (без отрицательного баланса).
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import {
    DEFAULT_COMMISSION_RATE,
    MIN_WITHDRAWAL_AMOUNT,
    computePricingQuote,
    computePricingSplit,
    normalizePricingPolicy,
} from '../../../../sources/modules/marketplace/index.js';
import {
    parseOwnerAccessToken,
    verifyOwnerAccessToken,
} from '../../../../sources/modules/license/index.js';
import { verify as verifyNodeSig } from '../../../../sources/modules/nodes/identity.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const ACCOUNT_COMMISSION = 'platform:commission';
const ACCOUNT_PARTNER = 'platform:partner';
// Учёт подаренных лицензий (бесплатная выдача админом): Дт «подарки» → Кт «выручка по подаркам».
// Баланс дебетового счёта = сумма номиналов подаренного за период (отчёт «сколько подарили»).
const ACCOUNT_GIFTS = 'platform:gifts';
const ACCOUNT_GIFT_REVENUE = 'platform:gift_revenue';
const ACCOUNT_TOPUPS = 'topups:external';
const ACCOUNT_PAYOUTS_PENDING = 'payouts:pending';
const ACCOUNT_PAYOUTS_PAID = 'payouts:paid';
const walletAccount = (accountId) => `wallet:${String(accountId || '').trim()}`;
const holdAccount = (accountId) => `royalty_hold:${String(accountId || '').trim()}`;

function clampRate(rate) {
    const n = Number(rate);
    if (!Number.isFinite(n) || n < 0 || n > 0.9)
        return DEFAULT_COMMISSION_RATE;
    return n;
}

/** Оценить grace-буфер подписки после окончания оплаченного периода. */
export function evaluateSubscriptionGrace({ expiresAt = 0, graceUntil = 0, now = Date.now(), graceDays = 7 } = {}) {
    const time = Number(now) || Date.now();
    const exp = Number(expiresAt) || 0;
    if (!exp || time <= exp)
        return { valid: true, grace: false, expired: false, graceUntil: Number(graceUntil) || null };
    const limit = Number(graceUntil) || (exp + Math.max(0, Number(graceDays) || 0) * DAY_MS);
    if (time <= limit)
        return { valid: true, grace: true, expired: false, graceUntil: limit };
    return { valid: false, grace: false, expired: true, graceUntil: limit };
}

const BILLING_TABLES = ['ledger_entries', 'topups', 'withdrawals', 'charges', 'royalty_holds', 'subscriptions'];
const BILLING_INDEXES = ['idx_ledger_debit', 'idx_ledger_credit'];

/** Обёртка DatabaseSync: таблицы и индексы биллинга переписываются с префиксом (единая work.db проекта). */
function namespaceBillingDb(rawDb, prefix) {
    if (!prefix)
        return rawDb;
    const names = [...BILLING_TABLES, ...BILLING_INDEXES].join('|');
    const re = new RegExp(`\\b(${names})\\b`, 'g');
    const rewrite = (sql) => String(sql).replace(re, (m) => prefix + m);
    return {
        prepare: (sql) => rawDb.prepare(rewrite(sql)),
        exec: (sql) => rawDb.exec(rewrite(sql)),
        close: () => rawDb.close(),
    };
}

/** Перенести строки из прежней отдельной billing.db в таблицы единой work.db (идемпотентно). */
function migrateLegacyBillingDb(rawTarget, legacyFile, prefix) {
    if (!legacyFile || !prefix || !fs.existsSync(legacyFile))
        return { rows: 0 };
    let legacy = null;
    let rows = 0;
    try {
        legacy = new DatabaseSync(legacyFile, { readOnly: true });
        const existing = new Set(legacy.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map(r => r.name));
        for (const table of BILLING_TABLES) {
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

/** Создать экземпляр единого расчётного центра `work-billing`. */
export function createBillingHub({
    dataDir,
    dbPath = '',
    tablePrefix = 'hub_billing_',
    commissionRate = DEFAULT_COMMISSION_RATE,
    royaltyHoldDays = 14,
    graceDays = 7,
    minWithdrawal = MIN_WITHDRAWAL_AMOUNT,
    partnerShareRate = 0,
    trustedOwnerPublicKey = '',
    licenseRenewer = null,
} = {}) {
    if (!dataDir && !dbPath)
        throw new Error('Не указана директория хранения биллинга (dataDir)');
    const absDataDir = path.resolve(dataDir || path.dirname(dbPath));
    fs.mkdirSync(absDataDir, { recursive: true });
    const legacyDbFile = path.join(absDataDir, 'billing.db');
    const shared = Boolean(dbPath);
    const absDbPath = shared ? path.resolve(dbPath) : legacyDbFile;
    fs.mkdirSync(path.dirname(absDbPath), { recursive: true });
    const rawDb = new DatabaseSync(absDbPath);
    rawDb.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
    const prefix = shared ? String(tablePrefix || 'hub_billing_') : '';
    const db = namespaceBillingDb(rawDb, prefix);

    db.exec(`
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

        CREATE TABLE IF NOT EXISTS charges (
            charge_id TEXT PRIMARY KEY,
            account_id TEXT NOT NULL,
            module_id TEXT DEFAULT '',
            author_account_id TEXT DEFAULT '',
            partner_account_id TEXT DEFAULT '',
            kind TEXT NOT NULL DEFAULT 'purchase',
            amount INTEGER NOT NULL,
            commission_amount INTEGER NOT NULL DEFAULT 0,
            author_amount INTEGER NOT NULL DEFAULT 0,
            partner_amount INTEGER NOT NULL DEFAULT 0,
            hold_until INTEGER DEFAULT 0,
            status TEXT NOT NULL DEFAULT 'active',
            license_json TEXT DEFAULT '',
            title TEXT DEFAULT '',
            created_at INTEGER NOT NULL,
            refunded_at INTEGER
        );

        CREATE TABLE IF NOT EXISTS royalty_holds (
            hold_id TEXT PRIMARY KEY,
            account_id TEXT NOT NULL,
            charge_id TEXT NOT NULL,
            amount INTEGER NOT NULL,
            status TEXT NOT NULL DEFAULT 'held',
            created_at INTEGER NOT NULL,
            release_at INTEGER NOT NULL,
            released_at INTEGER
        );

        CREATE TABLE IF NOT EXISTS subscriptions (
            subscription_id TEXT PRIMARY KEY,
            account_id TEXT NOT NULL,
            module_id TEXT NOT NULL,
            author_account_id TEXT DEFAULT '',
            pricing_json TEXT NOT NULL,
            projects INTEGER NOT NULL DEFAULT 1,
            status TEXT NOT NULL DEFAULT 'active',
            period_start INTEGER NOT NULL,
            period_end INTEGER NOT NULL,
            next_charge_at INTEGER,
            grace_until INTEGER,
            last_charge_id TEXT DEFAULT '',
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL,
            UNIQUE(account_id, module_id)
        );
    `);

    const subCols = new Set(db.prepare('PRAGMA table_info(subscriptions)').all().map(c => c.name));
    if (!subCols.has('partner_account_id'))
        db.exec("ALTER TABLE subscriptions ADD COLUMN partner_account_id TEXT DEFAULT ''");

    // Разовая идемпотентная миграция данных прежней billing.db в таблицы единой work.db
    if (prefix)
        migrateLegacyBillingDb(rawDb, legacyDbFile, prefix);

    const rate = clampRate(commissionRate);
    const holdDays = Math.max(0, Math.round(Number(royaltyHoldDays) || 0));
    const graceDaysN = Math.max(0, Math.round(Number(graceDays) || 0));
    const minOut = Math.max(100, Math.round(Number(minWithdrawal) || MIN_WITHDRAWAL_AMOUNT));
    const partnerRate = Math.min(1, Math.max(0, Number(partnerShareRate) || 0));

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

    function accountBalance(account) {
        const cr = db.prepare('SELECT COALESCE(SUM(amount), 0) AS s FROM ledger_entries WHERE credit_account = ?').get(account)?.s || 0;
        const dr = db.prepare('SELECT COALESCE(SUM(amount), 0) AS s FROM ledger_entries WHERE debit_account = ?').get(account)?.s || 0;
        return Number(cr) - Number(dr);
    }

    function getWalletBalance(accountId) {
        return accountBalance(walletAccount(accountId));
    }

    function getHeldBalance(accountId) {
        return accountBalance(holdAccount(accountId));
    }

    function getPlatformCommissionTotal() {
        return accountBalance(ACCOUNT_COMMISSION);
    }

    function getPartnerTotal() {
        return accountBalance(ACCOUNT_PARTNER);
    }

    function creditWallet({ accountId, amount, title = 'Пополнение кошелька WORK', refId = '' }) {
        if (!accountId)
            throw new Error('Не указан аккаунт для пополнения кошелька');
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

    function createTopupOrder({ accountId, amount, paymentMethod = 'yookassa' }) {
        if (!accountId)
            throw new Error('Требуется привязанный аккаунт владельца (токен owk1)');
        const sum = Math.round(Number(amount));
        if (!Number.isFinite(sum) || sum < 100)
            throw new Error('Минимальная сумма пополнения кошелька — 100 ₽');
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
                ? `Счёт на пополнение ${sum} ₽ создан (№ ${topupId}). Средства зачислятся в кошелёк после подтверждения оплаты.`
                : `Заказ на пополнение ${sum} ₽ через ЮKassa создан (№ ${topupId}).`,
        };
    }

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
                title: `Пополнение кошелька (${row.payment_method}, № ${topupId})`,
            });
            db.exec('COMMIT');
            return { ok: true, topupId, balance: res.balance };
        }
        catch (err) {
            db.exec('ROLLBACK');
            throw err;
        }
    }

    function createWithdrawal({ accountId, amount, requisites = {} }) {
        if (!accountId)
            throw new Error('Требуется привязанный аккаунт владельца');
        const sum = Math.round(Number(amount));
        if (!Number.isFinite(sum) || sum < minOut)
            throw new Error(`Минимальная сумма вывода — ${minOut} ₽`);
        const reqObj = typeof requisites === 'string' ? { details: requisites } : (requisites || {});
        if (!Object.values(reqObj).some(v => String(v || '').trim()))
            throw new Error('Укажите реквизиты для вывода (карта / СБП / ИНН и расчётный счёт)');
        // Сначала разблокируем созревшие роялти с холда
        releaseRoyaltyHolds();
        db.exec('BEGIN IMMEDIATE');
        try {
            const bal = getWalletBalance(accountId);
            if (bal < sum)
                throw new Error(`Недостаточно средств в кошельке (доступно ${bal} ₽, запрошено ${sum} ₽)`);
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

    /** Провести списание (покупка/подписка) с расщеплением 70/30 и постановкой роялти автора на холд. */
    function charge({
        accountId,
        amount,
        authorAccountId = '',
        partnerAccountId = '',
        moduleId = '',
        kind = 'purchase',
        title = '',
        holdDays: customHoldDays = null,
        license = null,
    } = {}) {
        if (!accountId)
            throw new Error('Не указан аккаунт плательщика');
        const sum = Math.round(Number(amount));
        if (!Number.isFinite(sum) || sum <= 0)
            throw new Error('Сумма списания должна быть положительным целым числом');
        const split = computePricingSplit(sum, rate, partnerRate);
        const chargeId = `CHG-${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
        const now = Date.now();
        const effectiveHoldDays = customHoldDays === null ? holdDays : Math.max(0, Math.round(Number(customHoldDays) || 0));
        const holdUntil = effectiveHoldDays > 0 && authorAccountId ? now + effectiveHoldDays * DAY_MS : 0;

        db.exec('BEGIN IMMEDIATE');
        try {
            const bal = getWalletBalance(accountId);
            if (bal < sum) {
                const err = new Error(`Недостаточно средств в кошельке (баланс ${bal} ₽, требуется ${sum} ₽). Пополните кошелёк.`);
                err.code = 'INSUFFICIENT_FUNDS';
                throw err;
            }
            if (split.authorShare > 0 && authorAccountId) {
                if (holdUntil) {
                    postLedger({
                        debitAccount: walletAccount(accountId),
                        creditAccount: holdAccount(authorAccountId),
                        amount: split.authorShare,
                        kind: `${kind}_author_hold`,
                        refId: chargeId,
                        title: `${title || 'Списание'} (роялти автора на холде)`,
                    });
                    db.prepare(`
                        INSERT INTO royalty_holds (hold_id, account_id, charge_id, amount, status, created_at, release_at)
                        VALUES (?, ?, ?, ?, 'held', ?, ?)
                    `).run(`HLD-${crypto.randomBytes(5).toString('hex').toUpperCase()}`, authorAccountId, chargeId, split.authorShare, now, holdUntil);
                }
                else {
                    postLedger({
                        debitAccount: walletAccount(accountId),
                        creditAccount: walletAccount(authorAccountId),
                        amount: split.authorShare,
                        kind: `${kind}_author`,
                        refId: chargeId,
                        title: `${title || 'Списание'} (выплата автору)`,
                    });
                }
            }
            if (split.platformNetShare > 0) {
                postLedger({
                    debitAccount: walletAccount(accountId),
                    creditAccount: ACCOUNT_COMMISSION,
                    amount: split.platformNetShare,
                    kind: `${kind}_commission`,
                    refId: chargeId,
                    title: `${title || 'Списание'} (комиссия платформы ${Math.round(rate * 100)}%)`,
                });
            }
            if (split.partnerShare > 0) {
                if (partnerAccountId) {
                    postLedger({
                        debitAccount: walletAccount(accountId),
                        creditAccount: walletAccount(partnerAccountId),
                        amount: split.partnerShare,
                        kind: `${kind}_partner`,
                        refId: chargeId,
                        title: `${title || 'Списание'} (доля партнёра-франчайзи)`,
                    });
                }
                else {
                    postLedger({
                        debitAccount: walletAccount(accountId),
                        creditAccount: ACCOUNT_PARTNER,
                        amount: split.partnerShare,
                        kind: `${kind}_partner`,
                        refId: chargeId,
                        title: `${title || 'Списание'} (доля партнёра-франчайзи)`,
                    });
                }
            }
            db.prepare(`
                INSERT INTO charges (
                    charge_id, account_id, module_id, author_account_id, partner_account_id, kind,
                    amount, commission_amount, author_amount, partner_amount, hold_until, status,
                    license_json, title, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?)
            `).run(
                chargeId, accountId, String(moduleId || ''), String(authorAccountId || ''),
                String(partnerAccountId || ''), String(kind || 'purchase'), sum,
                split.platformShare, split.authorShare, split.partnerShare, holdUntil,
                license ? JSON.stringify(license) : '', String(title || ''), now,
            );
            db.exec('COMMIT');
        }
        catch (err) {
            db.exec('ROLLBACK');
            throw err;
        }
        return {
            ok: true,
            chargeId,
            amount: sum,
            ...split,
            holdUntil: holdUntil || null,
            balance: getWalletBalance(accountId),
        };
    }

    /** Разблокировать созревшие роялти автора с холда на доступный баланс кошелька. */
    function releaseRoyaltyHolds({ now = Date.now(), accountId = '' } = {}) {
        return { ok: true, ...releaseRoyaltyHoldsInternal(now, accountId) };
    }

    function releaseRoyaltyHoldsInternal(now = Date.now(), accountId = '') {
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
                title: `Разблокировка роялти после холда (${row.charge_id})`,
            });
            releasedAmount += Number(row.amount);
        }
        return { releasedCount: rows.length, releasedAmount };
    }

    /** Возврат покупки (сторно): покупателю, отзыв роялти автора и комиссии платформы. */
    function refundCharge({ chargeId, reason = '' }) {
        const row = db.prepare('SELECT * FROM charges WHERE charge_id = ?').get(chargeId);
        if (!row)
            throw new Error('Списание не найдено');
        if (row.status === 'refunded')
            return { ok: true, alreadyRefunded: true, chargeId };
        const hold = db.prepare("SELECT * FROM royalty_holds WHERE charge_id = ? AND status = 'held'").get(chargeId);
        const now = Date.now();
        db.exec('BEGIN IMMEDIATE');
        try {
            if (Number(row.author_amount) > 0 && row.author_account_id) {
                if (hold) {
                    postLedger({
                        debitAccount: holdAccount(row.author_account_id),
                        creditAccount: walletAccount(row.account_id),
                        amount: Number(hold.amount),
                        kind: 'charge_refund_hold_storno',
                        refId: chargeId,
                        title: `Возврат ${chargeId} (сторно роялти с холда)`,
                    });
                    db.prepare("UPDATE royalty_holds SET status = 'refunded' WHERE hold_id = ?").run(hold.hold_id);
                }
                else if (getWalletBalance(row.author_account_id) >= Number(row.author_amount)) {
                    postLedger({
                        debitAccount: walletAccount(row.author_account_id),
                        creditAccount: walletAccount(row.account_id),
                        amount: Number(row.author_amount),
                        kind: 'charge_refund_author_storno',
                        refId: chargeId,
                        title: `Возврат ${chargeId} (сторно доли автора)`,
                    });
                }
            }
            if (Number(row.commission_amount) > 0) {
                postLedger({
                    debitAccount: ACCOUNT_COMMISSION,
                    creditAccount: walletAccount(row.account_id),
                    amount: Number(row.commission_amount) - Number(row.partner_amount || 0),
                    kind: 'charge_refund_commission_storno',
                    refId: chargeId,
                    title: `Возврат ${chargeId} (сторно комиссии)`,
                });
            }
            db.prepare("UPDATE charges SET status = 'refunded', refunded_at = ? WHERE charge_id = ?").run(now, chargeId);
            db.exec('COMMIT');
        }
        catch (err) {
            db.exec('ROLLBACK');
            throw err;
        }
        return { ok: true, chargeId, status: 'refunded', reason: String(reason || ''), balance: getWalletBalance(row.account_id) };
    }

    /**
     * Провести подаренную лицензию (финансовый след бесплатной выдачи админом):
     * двойная запись Дт platform:gifts → Кт platform:gift_revenue на номинал; refId — номер заказа-подарка.
     */
    function postGiftEntry({ nominalAmountRub = 0, refId = '', title = '' } = {}) {
        const sum = Math.round(Number(nominalAmountRub));
        if (!Number.isFinite(sum) || sum <= 0)
            throw new Error('Номинал подарка должен быть положительным целым числом');
        // Идемпотентность по номеру заказа-подарка: повторная проводка того же refId не дублируется.
        if (refId) {
            const existing = db.prepare("SELECT * FROM ledger_entries WHERE kind = 'gift' AND ref_id = ?").get(String(refId));
            if (existing) {
                return {
                    ok: true,
                    alreadyPosted: true,
                    entry: {
                        entryId: existing.entry_id,
                        debitAccount: existing.debit_account,
                        creditAccount: existing.credit_account,
                        amount: Number(existing.amount),
                        kind: existing.kind,
                        refId: existing.ref_id,
                        title: existing.title,
                        createdAt: existing.created_at,
                    },
                    giftedTotalRub: getGiftedTotal(),
                };
            }
        }
        const entry = postLedger({
            debitAccount: ACCOUNT_GIFTS,
            creditAccount: ACCOUNT_GIFT_REVENUE,
            amount: sum,
            kind: 'gift',
            refId: String(refId || ''),
            title: String(title || 'Подаренная лицензия'),
        });
        return { ok: true, entry, giftedTotalRub: getGiftedTotal() };
    }

    /** Сколько денег подарили (сумма номиналов подаренных лицензий) за период [from, to]. */
    function getGiftedTotal({ from = 0, to = 0 } = {}) {
        const fromTs = Number(from) || 0;
        const toTs = Number(to) || 0;
        const rows = db.prepare("SELECT amount, created_at FROM ledger_entries WHERE kind = 'gift'").all();
        let total = 0;
        for (const r of rows) {
            const ts = Number(r.created_at) || 0;
            if (fromTs && ts < fromTs) continue;
            if (toTs && ts > toTs) continue;
            total += Number(r.amount) || 0;
        }
        return total;
    }

    /** Реестр подарков (проводки kind='gift') для отчёта — новые сверху. */
    function listGiftEntries({ limit = 200 } = {}) {
        const n = Math.max(1, Math.min(1000, Math.round(Number(limit) || 200)));
        return db.prepare("SELECT * FROM ledger_entries WHERE kind = 'gift' ORDER BY created_at DESC LIMIT ?").all(n).map(r => ({
            entryId: r.entry_id,
            amountRub: Number(r.amount),
            refId: r.ref_id,
            title: r.title,
            createdAt: r.created_at,
        }));
    }

    /**
     * Импорт прежнего ledger маркетплейса в единый ledger billing (идемпотентно: INSERT OR IGNORE по PK).
     * Переносит проводки, топоны, выводы и холды роялти, чтобы балансы и возвраты старых покупок работали.
     */
    function importLegacyLedger({ entries = [], topups = [], withdrawals = [], holds = [] } = {}) {
        let importedEntries = 0;
        db.exec('BEGIN IMMEDIATE');
        try {
            const insEntry = db.prepare('INSERT OR IGNORE INTO ledger_entries (entry_id, debit_account, credit_account, amount, kind, ref_id, title, storno_of, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
            for (const e of entries || []) {
                if (!e || !e.entry_id)
                    continue;
                const r = insEntry.run(e.entry_id, e.debit_account, e.credit_account, Number(e.amount) || 0, e.kind || 'legacy', e.ref_id || '', e.title || '', e.storno_of || '', Number(e.created_at) || 0);
                if (Number(r?.changes || 0) > 0)
                    importedEntries += 1;
            }
            const insTopup = db.prepare('INSERT OR IGNORE INTO topups (topup_id, account_id, amount, payment_method, status, created_at, paid_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
            for (const t of topups || []) {
                if (!t?.topup_id)
                    continue;
                insTopup.run(t.topup_id, t.account_id, Number(t.amount) || 0, t.payment_method || 'yookassa', t.status || 'pending', Number(t.created_at) || 0, t.paid_at ?? null);
            }
            const insWdr = db.prepare('INSERT OR IGNORE INTO withdrawals (withdrawal_id, account_id, amount, requisites_json, status, admin_note, created_at, resolved_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
            for (const w of withdrawals || []) {
                if (!w?.withdrawal_id)
                    continue;
                const rj = typeof w.requisites_json === 'string' ? w.requisites_json : JSON.stringify(w.requisites || {});
                insWdr.run(w.withdrawal_id, w.account_id, Number(w.amount) || 0, rj, w.status || 'pending', w.admin_note || '', Number(w.created_at) || 0, w.resolved_at ?? null);
            }
            const insHold = db.prepare('INSERT OR IGNORE INTO royalty_holds (hold_id, account_id, charge_id, amount, status, created_at, release_at, released_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
            for (const h of holds || []) {
                if (!h?.hold_id)
                    continue;
                insHold.run(h.hold_id, h.account_id || h.author_account_id || '', h.charge_id || h.purchase_id || '', Number(h.amount) || 0, h.status || 'held', Number(h.created_at) || 0, Number(h.release_at) || 0, h.released_at ?? null);
            }
            db.exec('COMMIT');
        }
        catch (err) {
            db.exec('ROLLBACK');
            throw err;
        }
        return { ok: true, importedEntries };
    }

    /**
     * Возврат покупки из прежнего ledger маркетплейса (строки charges нет): сторно холда роялти
     * (если ещё на холде, charge_id = purchaseId) либо доли автора, и сторно комиссии.
     */
    function refundLegacyPurchase({ refId = '', buyerAccountId = '', authorAccountId = '', authorAmount = 0, commissionAmount = 0, reason = '' } = {}) {
        if (!refId || !buyerAccountId)
            throw new Error('Не указаны refId или покупатель');
        const now = Date.now();
        const hold = db.prepare("SELECT * FROM royalty_holds WHERE charge_id = ? AND status = 'held'").get(refId);
        db.exec('BEGIN IMMEDIATE');
        try {
            if (hold) {
                postLedger({
                    debitAccount: holdAccount(hold.account_id || authorAccountId),
                    creditAccount: walletAccount(buyerAccountId),
                    amount: Number(hold.amount),
                    kind: 'purchase_refund_hold_storno',
                    refId,
                    title: `Возврат покупки ${refId} (сторно роялти с холда)`,
                    stornoOf: refId,
                });
                db.prepare("UPDATE royalty_holds SET status = 'refunded', released_at = ? WHERE hold_id = ?").run(now, hold.hold_id);
            }
            else if (Number(authorAmount) > 0 && authorAccountId) {
                postLedger({
                    debitAccount: walletAccount(authorAccountId),
                    creditAccount: walletAccount(buyerAccountId),
                    amount: Number(authorAmount),
                    kind: 'purchase_refund_author_storno',
                    refId,
                    title: `Возврат покупки ${refId} (сторно доли автора)`,
                    stornoOf: refId,
                });
            }
            if (Number(commissionAmount) > 0) {
                postLedger({
                    debitAccount: ACCOUNT_COMMISSION,
                    creditAccount: walletAccount(buyerAccountId),
                    amount: Number(commissionAmount),
                    kind: 'purchase_refund_commission_storno',
                    refId,
                    title: `Возврат покупки ${refId} (сторно комиссии)`,
                    stornoOf: refId,
                });
            }
            db.exec('COMMIT');
        }
        catch (err) {
            db.exec('ROLLBACK');
            throw err;
        }
        return { ok: true, refId, status: 'refunded', reason: String(reason || ''), balance: getWalletBalance(buyerAccountId) };
    }

    /** Создать/обновить подписку на плагин и списать первый период (с grace при нехватке средств). */
    async function subscribe({ accountId, moduleId, authorAccountId = '', pricing = {}, projects = 1, title = '', partnerAccountId = '' } = {}) {
        if (!accountId || !moduleId)
            throw new Error('Не указаны accountId и moduleId подписки');
        const policy = normalizePricingPolicy(pricing);
        const existing = db.prepare('SELECT * FROM subscriptions WHERE account_id = ? AND module_id = ?').get(accountId, moduleId);
        const now = Date.now();
        const quote = computePricingQuote(policy, { projects });
        const periodMs = policy.period === 'year' ? 365 * DAY_MS : 30 * DAY_MS;
        let chargeResult = null;
        let status = 'active';
        let graceUntil = null;
        if (quote.amount > 0) {
            try {
                chargeResult = charge({ accountId, amount: quote.amount, authorAccountId, partnerAccountId, moduleId, kind: 'subscription', title: title || `Подписка ${moduleId}`, license: null });
            }
            catch (err) {
                if (err?.code !== 'INSUFFICIENT_FUNDS')
                    throw err;
                status = 'past_due';
                graceUntil = now + graceDaysN * DAY_MS;
            }
        }
        const subscriptionId = existing?.subscription_id || `SUB-${crypto.randomBytes(5).toString('hex').toUpperCase()}`;
        if (existing) {
            db.prepare(`
                UPDATE subscriptions SET author_account_id = ?, partner_account_id = ?, pricing_json = ?, projects = ?, status = ?,
                    period_start = ?, period_end = ?, next_charge_at = ?, grace_until = ?, updated_at = ?, last_charge_id = ?
                WHERE subscription_id = ?
            `).run(
                String(authorAccountId || existing.author_account_id || ''), String(partnerAccountId || existing.partner_account_id || ''), JSON.stringify(policy), Math.max(1, Math.round(Number(projects) || 1)),
                status, now, now + periodMs, existing.next_charge_at || now + periodMs, graceUntil, now,
                chargeResult?.chargeId || existing.last_charge_id || '', subscriptionId,
            );
        }
        else {
            db.prepare(`
                INSERT INTO subscriptions (
                    subscription_id, account_id, module_id, author_account_id, partner_account_id, pricing_json, projects, status,
                    period_start, period_end, next_charge_at, grace_until, last_charge_id, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `).run(
                subscriptionId, accountId, String(moduleId), String(authorAccountId || ''), String(partnerAccountId || ''), JSON.stringify(policy),
                Math.max(1, Math.round(Number(projects) || 1)), status, now, now + periodMs, now + periodMs,
                graceUntil, chargeResult?.chargeId || '', now, now,
            );
        }
        // Продление/оформление подписки перевыпускает лицензию плагина через маркетплейс (единый выпускател).
        // Только при действующей оплате (active): past_due получает grace, а не оплаченный период.
        let licenseRenewed = false;
        if (licenseRenewer && status === 'active') {
            try {
                const r = await licenseRenewer({ accountId, moduleId, periodEnd: now + periodMs, pricing: policy, projects: Math.max(1, Math.round(Number(projects) || 1)), amount: quote.amount });
                licenseRenewed = r?.ok === true;
            }
            catch { /* сбой перевыпуска не отменяет списание; фиксируется в результате */ }
        }
        return {
            ok: true,
            subscriptionId,
            accountId,
            moduleId,
            status,
            pricing: policy,
            projects: Math.max(1, Math.round(Number(projects) || 1)),
            quote,
            charge: chargeResult,
            graceUntil,
            licenseRenewed,
            nextChargeAt: existing?.next_charge_at || now + periodMs,
        };
    }

    /** Продлить все подписки, у которых подошёл срок оплаты (автосписание с кошелька). */
    let renewalsInFlight = false;
    async function runRenewals({ now = Date.now() } = {}) {
        // Мьютекс: параллельные вызовы (HTTP /renewals + RPC billing-desk) не списывают дважды.
        if (renewalsInFlight)
            return { ok: true, processed: 0, results: [], skipped: 'in_flight' };
        renewalsInFlight = true;
        try {
            return await runRenewalsInner(now);
        }
        finally {
            renewalsInFlight = false;
        }
    }
    async function runRenewalsInner(now) {
        releaseRoyaltyHoldsInternal(now);
        const due = db.prepare("SELECT * FROM subscriptions WHERE status IN ('active', 'past_due') AND next_charge_at IS NOT NULL AND next_charge_at <= ?").all(now);
        const results = [];
        for (const sub of due) {
            let policy;
            try { policy = normalizePricingPolicy(JSON.parse(sub.pricing_json || '{}')); }
            catch { policy = normalizePricingPolicy({}); }
            const quote = computePricingQuote(policy, { projects: Number(sub.projects) || 1 });
            const periodMs = policy.period === 'year' ? 365 * DAY_MS : 30 * DAY_MS;
            if (quote.amount <= 0) {
                db.prepare("UPDATE subscriptions SET status = 'active', period_start = ?, period_end = ?, next_charge_at = ?, grace_until = NULL, updated_at = ? WHERE subscription_id = ?")
                    .run(now, now + periodMs, now + periodMs, now, sub.subscription_id);
                let licenseRenewed = false;
                if (licenseRenewer) {
                    try {
                        const r = await licenseRenewer({ accountId: sub.account_id, moduleId: sub.module_id, periodEnd: now + periodMs, pricing: policy, projects: Number(sub.projects) || 1, amount: 0 });
                        licenseRenewed = r?.ok === true;
                    }
                    catch { /* сбой перевыпуска фиксируется в результате */ }
                }
                results.push({ subscriptionId: sub.subscription_id, status: 'free', amount: 0, licenseRenewed });
                continue;
            }
            try {
                const ch = charge({
                    accountId: sub.account_id,
                    amount: quote.amount,
                    authorAccountId: sub.author_account_id,
                    partnerAccountId: sub.partner_account_id || '',
                    moduleId: sub.module_id,
                    kind: 'subscription',
                    title: `Продление подписки ${sub.module_id}`,
                });
                db.prepare("UPDATE subscriptions SET status = 'active', period_start = ?, period_end = ?, next_charge_at = ?, grace_until = NULL, last_charge_id = ?, updated_at = ? WHERE subscription_id = ?")
                    .run(now, now + periodMs, now + periodMs, ch.chargeId, now, sub.subscription_id);
                let licenseRenewed = false;
                if (licenseRenewer) {
                    try {
                        const r = await licenseRenewer({ accountId: sub.account_id, moduleId: sub.module_id, periodEnd: now + periodMs, pricing: policy, projects: Number(sub.projects) || 1, amount: quote.amount });
                        licenseRenewed = r?.ok === true;
                    }
                    catch { /* сбой перевыпуска не отменяет списание; фиксируется в результате */ }
                }
                results.push({ subscriptionId: sub.subscription_id, status: 'charged', amount: quote.amount, chargeId: ch.chargeId, licenseRenewed });
            }
            catch (err) {
                if (err?.code !== 'INSUFFICIENT_FUNDS')
                    throw err;
                const graceUntil = Number(sub.period_end || now) + graceDaysN * DAY_MS;
                db.prepare("UPDATE subscriptions SET status = 'past_due', grace_until = ?, updated_at = ? WHERE subscription_id = ?")
                    .run(graceUntil, now, sub.subscription_id);
                results.push({ subscriptionId: sub.subscription_id, status: 'past_due', amount: quote.amount, graceUntil });
            }
        }
        return { ok: true, processed: results.length, results };
    }

    /** Полная сводка кошелька и подписок для аккаунта. */
    function getWalletSummary(accountId) {
        releaseRoyaltyHoldsInternal();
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
        const withdrawals = db.prepare('SELECT * FROM withdrawals WHERE account_id = ? ORDER BY created_at DESC LIMIT 50')
            .all(accountId).map(w => ({
                withdrawalId: w.withdrawal_id,
                amount: Number(w.amount),
                status: w.status,
                requisites: JSON.parse(w.requisites_json || '{}'),
                adminNote: w.admin_note,
                createdAt: w.created_at,
                resolvedAt: w.resolved_at,
            }));
        const charges = db.prepare('SELECT * FROM charges WHERE account_id = ? ORDER BY created_at DESC LIMIT 50')
            .all(accountId).map(c => ({
                chargeId: c.charge_id,
                moduleId: c.module_id,
                kind: c.kind,
                amount: Number(c.amount),
                authorAmount: Number(c.author_amount),
                commissionAmount: Number(c.commission_amount),
                status: c.status,
                title: c.title,
                createdAt: c.created_at,
                refundedAt: c.refunded_at,
            }));
        const subscriptions = db.prepare('SELECT * FROM subscriptions WHERE account_id = ? ORDER BY created_at DESC')
            .all(accountId).map(s => ({
                subscriptionId: s.subscription_id,
                moduleId: s.module_id,
                projects: Number(s.projects),
                status: s.status,
                pricing: (() => { try { return JSON.parse(s.pricing_json || '{}'); } catch { return {}; } })(),
                periodStart: s.period_start,
                periodEnd: s.period_end,
                nextChargeAt: s.next_charge_at,
                graceUntil: s.grace_until,
            }));
        return {
            ok: true,
            accountId,
            balance,
            availableBalance: balance,
            heldBalance: getHeldBalance(accountId),
            transactions,
            withdrawals,
            charges,
            subscriptions,
        };
    }

    function getAdminDashboard() {
        const accounts = new Set();
        for (const r of db.prepare("SELECT DISTINCT SUBSTR(acc, 8) AS id FROM (SELECT debit_account AS acc FROM ledger_entries WHERE debit_account LIKE 'wallet:%' UNION SELECT credit_account AS acc FROM ledger_entries WHERE credit_account LIKE 'wallet:%')").all())
            accounts.add(r.id);
        const wallets = [...accounts].map(accountId => ({
            accountId,
            balance: getWalletBalance(accountId),
            heldBalance: getHeldBalance(accountId),
        })).sort((a, b) => b.balance - a.balance);
        return {
            ok: true,
            commissionRate: rate,
            partnerShareRate: partnerRate,
            royaltyHoldDays: holdDays,
            graceDays: graceDaysN,
            minWithdrawal: minOut,
            stats: {
                platformCommission: getPlatformCommissionTotal(),
                partnerTotal: getPartnerTotal(),
                heldTotal: [...accounts].reduce((sum, id) => sum + getHeldBalance(id), 0),
                chargesTotal: Number(db.prepare('SELECT COUNT(*) AS n FROM charges').get()?.n || 0),
                refundedTotal: Number(db.prepare("SELECT COUNT(*) AS n FROM charges WHERE status = 'refunded'").get()?.n || 0),
                activeSubscriptions: Number(db.prepare("SELECT COUNT(*) AS n FROM subscriptions WHERE status = 'active'").get()?.n || 0),
                pastDueSubscriptions: Number(db.prepare("SELECT COUNT(*) AS n FROM subscriptions WHERE status = 'past_due'").get()?.n || 0),
                pendingWithdrawals: Number(db.prepare("SELECT COUNT(*) AS n FROM withdrawals WHERE status = 'pending'").get()?.n || 0),
            },
            wallets,
            charges: db.prepare('SELECT * FROM charges ORDER BY created_at DESC LIMIT 100').all(),
            holds: db.prepare('SELECT * FROM royalty_holds ORDER BY created_at DESC LIMIT 100').all(),
            subscriptions: db.prepare('SELECT * FROM subscriptions ORDER BY created_at DESC LIMIT 100').all(),
            withdrawals: db.prepare('SELECT * FROM withdrawals ORDER BY created_at DESC LIMIT 100').all(),
            topups: db.prepare('SELECT * FROM topups ORDER BY created_at DESC LIMIT 100').all(),
        };
    }

    function authenticateRequest(headers = {}, rawBody = '', { requireAccount = false, allowDevHeaderAccount = false } = {}) {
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
            if (!verifyNodeSig(`${nodeTs}.${bodyHash}`, nodeSig, nodePub)) {
                const err = new Error('Неверная криптографическая подпись узла WORK');
                err.status = 401;
                throw err;
            }
        }
        let accountId = '';
        let email = '';
        if (tokenStr) {
            const ok = verifyOwnerAccessToken(tokenStr, trustedOwnerPublicKey);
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
        if (requireAccount && !accountId) {
            const err = new Error('Требуется привязанный аккаунт владельца (owk1)');
            err.status = 401;
            throw err;
        }
        return { accountId, email, nodePubkey: nodePub, nodeFingerprint: nodeFp };
    }

    function handleHttpRequest(req, res, { allowDevHeaderAccount = false, allowAdminHeader = false } = {}) {
        return (async () => {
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
                const isAdmin = () => allowAdminHeader
                    || (allowDevHeaderAccount && String(req.headers['x-work-admin'] || '') === '1');
                try {
                    if (method === 'GET' && (pathname === '/api/wallet/summary' || pathname === '/api/billing/summary')) {
                        const auth = authenticateRequest(req.headers, '', { requireAccount: true, allowDevHeaderAccount });
                        return sendJson(200, getWalletSummary(auth.accountId));
                    }
                    if (method === 'POST' && pathname === '/api/wallet/topup') {
                        const auth = authenticateRequest(req.headers, rawBody, { requireAccount: true, allowDevHeaderAccount });
                        return sendJson(200, createTopupOrder({ accountId: auth.accountId, amount: body.amount, paymentMethod: body.paymentMethod }));
                    }
                    if (method === 'POST' && pathname === '/api/wallet/withdraw') {
                        const auth = authenticateRequest(req.headers, rawBody, { requireAccount: true, allowDevHeaderAccount });
                        return sendJson(200, createWithdrawal({ accountId: auth.accountId, amount: body.amount, requisites: body.requisites }));
                    }
                    if (method === 'POST' && pathname === '/api/billing/credit') {
                        if (!isAdmin()) { const e = new Error('Требуются права администратора биллинга'); e.status = 403; throw e; }
                        return sendJson(200, creditWallet({ accountId: body.accountId, amount: body.amount, title: body.title }));
                    }
                    if (method === 'POST' && pathname === '/api/billing/charge') {
                        if (!isAdmin()) { const e = new Error('Требуются права администратора биллинга'); e.status = 403; throw e; }
                        return sendJson(200, charge(body));
                    }
                    if (method === 'POST' && pathname === '/api/billing/refund') {
                        if (!isAdmin()) { const e = new Error('Требуются права администратора биллинга'); e.status = 403; throw e; }
                        return sendJson(200, refundCharge({ chargeId: body.chargeId, reason: body.reason }));
                    }
                    if (method === 'POST' && pathname === '/api/billing/release-holds') {
                        if (!isAdmin()) { const e = new Error('Требуются права администратора биллинга'); e.status = 403; throw e; }
                        return sendJson(200, releaseRoyaltyHolds({ now: body.now }));
                    }
                    if (method === 'POST' && pathname === '/api/billing/subscriptions') {
                        const auth = authenticateRequest(req.headers, rawBody, { requireAccount: !body.accountId, allowDevHeaderAccount });
                        const accountId = body.accountId && isAdmin() ? body.accountId : auth.accountId;
                        return sendJson(200, await subscribe({ ...body, accountId }));
                    }
                    if (method === 'POST' && pathname === '/api/billing/renewals') {
                        if (!isAdmin()) { const e = new Error('Требуются права администратора биллинга'); e.status = 403; throw e; }
                        return sendJson(200, await runRenewals({ now: body.now }));
                    }
                    if (method === 'GET' && pathname === '/api/billing/dashboard') {
                        if (!isAdmin()) { const e = new Error('Требуются права администратора биллинга'); e.status = 403; throw e; }
                        return sendJson(200, getAdminDashboard());
                    }
                    return sendJson(404, { ok: false, error: `Маршрут не найден: ${method} ${pathname}` });
                }
                catch (err) {
                    const status = err?.status || (err?.code === 'INSUFFICIENT_FUNDS' ? 402 : 400);
                    return sendJson(status, { ok: false, error: String(err?.message || err), code: err?.code || '' });
                }
            }
            catch (err) {
                return sendJson(500, { ok: false, error: String(err?.message || err) });
            }
        })();
    }

    function close() {
        try { db.close(); } catch { /* ignore */ }
    }

    return {
        dbPath: absDbPath,
        postLedger,
        getWalletBalance,
        getHeldBalance,
        getPlatformCommissionTotal,
        getPartnerTotal,
        creditWallet,
        createTopupOrder,
        confirmTopup,
        createWithdrawal,
        resolveWithdrawal,
        charge,
        releaseRoyaltyHolds,
        refundCharge,
        refundLegacyPurchase,
        importLegacyLedger,
        postGiftEntry,
        getGiftedTotal,
        listGiftEntries,
        subscribe,
        runRenewals,
        getWalletSummary,
        getAdminDashboard,
        authenticateRequest,
        handleHttpRequest,
        close,
    };
}
