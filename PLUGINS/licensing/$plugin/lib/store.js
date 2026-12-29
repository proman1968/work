/**
 * Хранилище лицензионного сервера work.odant.org:
 *  - Реестр выпущенных лицензий ПАК (вечные 10 мест + 1 год включённой поддержки + срочные годовые расширения);
 *  - Заказы и платежи ЮKassa;
 *  - Привязки клиентских чатов (MAX, Telegram, VK) по коду привязки или номеру лицензии;
 *  - Тикеты техподдержки с расчётом SLA времени реакции и лимитов обращений по уровням Start / Business / Enterprise.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { isSubscriptionActive } from './tunnel-url.js';
import {
    PAK_PRODUCT,
    BASE_LICENSE_PRODUCT,
    ADDITIONAL_PRODUCTS,
    VENDOR_CONTACTS,
    SLA_TIERS,
    PRICING,
    WORK_PACKS,
    getPackById,
    calculateOrderQuote,
    FRANCHISE_PROGRAM,
    REGIONS_CATALOG,
    PARTNER_TRAINING_TRACKS,
    calculateFranchiseFee,
    calculatePartnerDiscount,
    PUBLIC_OFERTA,
} from './catalog.js';
import {
    DEFAULT_SUPPORT_HUB_URL,
    LEGACY_SUPPORT_HUB_URLS,
    resolveSupportPublicOrigin,
    loadOrCreateAuthorityKeys,
    signCertificate,
    signLicenseFile,
    createOwnerAccessToken,
    parseOwnerAccessToken,
    verifyOwnerAccessToken,
    createSessionToken,
    verifySessionToken,
} from './crypto.js';

const ONE_YEAR_MS = 365 * 24 * 3600_000;
/** Время жизни одноразовой ссылки привязки сервера (код→токен), 5 минут. */
const BINDING_LINK_TTL_MS = 5 * 60_000;
export const FRANCHISE_RESERVATION_TTL_MS = 15 * 60 * 1000; // 15 минут на оплату начального взноса за резерв франшизы

export function normalizeNetworkOrigin(origin = '') {
    const raw = String(origin || '').trim();
    if (!raw)
        return '';
    try {
        const u = new URL(raw);
        if (u.protocol !== 'https:' && u.protocol !== 'http:')
            return '';
        return u.origin;
    }
    catch {
        return '';
    }
}

export function isPublicWorkOrigin(origin = '') {
    const clean = normalizeNetworkOrigin(origin);
    if (!clean)
        return false;
    try {
        const host = new URL(clean).hostname.toLowerCase();
        if (!host || host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '0.0.0.0' || host.endsWith('.local'))
            return false;
        if (host.startsWith('127.'))
            return false;
        return true;
    }
    catch {
        return false;
    }
}

/**
 * Построить 12-месячный график погашения остатка паушального взноса за региональную франшизу (платёж раз в месяц в течение года).
 */
export function buildFranchisePaymentSchedule({
    remainingRub = 0,
    startMs = Date.now(),
    existingSchedule = [],
} = {}) {
    const totalRub = Math.max(0, Math.round(Number(remainingRub || 0)));
    const months = 12;
    const baseMonthly = Math.floor(totalRub / months);
    const schedule = [];
    for (let m = 1; m <= months; m++) {
        const prev = Array.isArray(existingSchedule)
            ? existingSchedule.find(x => Number(x.monthNumber) === m)
            : null;
        const amountRub = (m < months) ? baseMonthly : Math.max(0, totalRub - baseMonthly * (months - 1));
        const d = new Date(Number(startMs || Date.now()));
        d.setMonth(d.getMonth() + m);
        schedule.push({
            monthNumber: m,
            installmentId: prev?.installmentId || `INST-${String(m).padStart(2, '0')}`,
            title: `Платёж №${m} (месяц ${m} из ${months})`,
            dueDate: prev?.status === 'paid' && prev?.dueDate ? prev.dueDate : d.getTime(),
            amountRub: prev?.status === 'paid' && prev?.amountRub ? prev.amountRub : amountRub,
            status: prev?.status === 'paid' ? 'paid' : 'pending',
            paidAt: prev?.paidAt || null,
            orderId: prev?.orderId || '',
            paymentId: prev?.paymentId || '',
        });
    }
    return schedule;
}

/**
 * Проверить, указывает ли путь внутрь временного кэша npx / npm или папки node_modules.
 * Хранить базу данных внутри таких папок недопустимо, так как при обновлении версии npx создаёт новый хэш-каталог.
 */
export function isEphemeralPackagePath(dirPath = '') {
    const norm = String(dirPath || '').replace(/\\/g, '/').toLowerCase();
    return norm.includes('/_npx/') || norm.includes('/node_modules/') || norm.includes('/npm-cache/');
}

/**
 * Проверить, является ли директория изолированной временной папкой автотестов.
 */
export function isTestTempPath(dirPath = '') {
    const full = path.resolve(String(dirPath || ''));
    const norm = full.replace(/\\/g, '/').toLowerCase();
    const tmpNorm = os.tmpdir().replace(/\\/g, '/').toLowerCase();
    if (tmpNorm && norm.startsWith(tmpNorm))
        return true;
    return norm.includes('fake-hub-data')
        || norm.includes('work-lic-')
        || norm.includes('work-npx-test')
        || norm.includes('/temp/opencode/');
}

/**
 * Постоянное зеркало базы данных в профиле пользователя ОС (~/.odant-work-license/data).
 */
export function getHomeMirrorDataDir() {
    if (process.env.WORK_LICENSE_HOME_MIRROR)
        return path.resolve(process.env.WORK_LICENSE_HOME_MIRROR);
    return path.join(os.homedir(), '.odant-work-license', 'data');
}

/**
 * Определить постоянную папку хранения базы данных лицензионного сервера:
 *  1) Явная переменная окружения WORK_LICENSE_DATA_DIR;
 *  2) Явно переданный requestedDir (если он не указывает внутрь временного кэша _npx / node_modules);
 *  3) Постоянная папка внутри рабочей директории запуска (например, <WORK>/data или <WORK>/license-server/data);
 *  4) Защищённое системное хранилище в домашнем профиле ОС (~/.odant-work-license/data).
 */
export function resolvePersistentDataDir({
    requestedDir = '',
    cwd = process.cwd(),
    env = process.env,
} = {}) {
    if (env?.WORK_LICENSE_DATA_DIR && String(env.WORK_LICENSE_DATA_DIR).trim()) {
        return path.resolve(String(env.WORK_LICENSE_DATA_DIR).trim());
    }
    if (requestedDir && requestedDir !== './data' && !isEphemeralPackagePath(requestedDir)) {
        return path.resolve(requestedDir);
    }
    const cleanCwd = path.resolve(cwd || process.cwd());
    if (!isEphemeralPackagePath(cleanCwd)) {
        const lsData = path.join(cleanCwd, 'license-server', 'data');
        if (fs.existsSync(path.join(lsData, 'store.json')))
            return lsData;
        const sysData = path.join(cleanCwd, '#system', 'license-server');
        if (fs.existsSync(path.join(sysData, 'store.json')))
            return sysData;
        return path.join(cleanCwd, 'data');
    }
    return getHomeMirrorDataDir();
}

/**
 * Найти все возможные папки на диске (включая старые хэш-каталоги ~/.npm/_npx/* и %LOCALAPPDATA%/npm-cache/_npx/*),
 * где могли остаться данные от предыдущих запусков через npx.
 */
export function findCandidateRecoveryDirs({
    primaryDir = '',
    cwd = process.cwd(),
    extraSearchRoots = [],
    includeSystemDefaults = true,
} = {}) {
    const seen = new Set();
    const dirs = [];
    const addDir = (d) => {
        if (!d) return;
        try {
            const full = path.resolve(d);
            const key = process.platform === 'win32' ? full.toLowerCase() : full;
            if (seen.has(key)) return;
            seen.add(key);
            if (fs.existsSync(full))
                dirs.push(full);
        }
        catch { /* ignore */ }
    };

    addDir(primaryDir);
    addDir(getHomeMirrorDataDir());

    const npxRoots = new Set();
    const addNpxRoot = (r) => {
        if (!r) return;
        try {
            const full = path.resolve(r);
            if (fs.existsSync(full))
                npxRoots.add(full);
        }
        catch { /* ignore */ }
    };

    for (const root of (extraSearchRoots || [])) {
        addDir(root);
        addNpxRoot(root);
        addNpxRoot(path.join(root, '_npx'));
    }

    if (includeSystemDefaults) {
        const cleanCwd = path.resolve(cwd || process.cwd());
        if (!isEphemeralPackagePath(cleanCwd)) {
            addDir(path.join(cleanCwd, 'data'));
            addDir(path.join(cleanCwd, '#system', 'license-server'));
            addDir(path.join(cleanCwd, 'license-server', 'data'));
        }

        try {
            addDir(fileURLToPath(new URL('../data', import.meta.url)));
        }
        catch { /* ignore */ }

        if (process.env.npm_config_cache)
            addNpxRoot(path.join(process.env.npm_config_cache, '_npx'));
        addNpxRoot(path.join(os.homedir(), '.npm', '_npx'));
        addNpxRoot(path.join(os.homedir(), '.npm-cache', '_npx'));
        addNpxRoot('/root/.npm/_npx');

        if (process.platform !== 'win32' && fs.existsSync('/home')) {
            try {
                for (const entry of fs.readdirSync('/home', { withFileTypes: true })) {
                    if (entry.isDirectory()) {
                        addNpxRoot(path.join('/home', entry.name, '.npm', '_npx'));
                        addDir(path.join('/home', entry.name, '.odant-work-license', 'data'));
                    }
                }
            }
            catch { /* ignore */ }
        }

        if (process.env.LOCALAPPDATA)
            addNpxRoot(path.join(process.env.LOCALAPPDATA, 'npm-cache', '_npx'));
        if (process.env.APPDATA) {
            addNpxRoot(path.join(process.env.APPDATA, 'npm-cache', '_npx'));
            addDir(path.join(process.env.APPDATA, 'npm', 'node_modules', 'work-license-server', 'data'));
        }
        addNpxRoot(path.join(os.homedir(), 'AppData', 'Local', 'npm-cache', '_npx'));
        addNpxRoot(path.join(os.homedir(), 'AppData', 'Roaming', 'npm-cache', '_npx'));

        addDir('/usr/local/lib/node_modules/work-license-server/data');
        addDir('/usr/lib/node_modules/work-license-server/data');
    }

    for (const npxRoot of npxRoots) {
        try {
            const entries = fs.readdirSync(npxRoot, { withFileTypes: true });
            for (const entry of entries) {
                if (!entry.isDirectory()) continue;
                const hashDir = path.join(npxRoot, entry.name);
                addDir(path.join(hashDir, 'node_modules', 'work-license-server', 'data'));
                addDir(path.join(hashDir, 'node_modules', 'odant-work', 'license-server', 'data'));
                addDir(path.join(hashDir, 'node_modules', 'odant-work', 'data'));
            }
        }
        catch { /* ignore */ }
    }

    return dirs;
}

/** Единое имя сервера по умолчанию, если бокс не передал имя устройства: «Сервер <HWID4>». */
function defaultServerNameFromHwid(hwid = '', licenseId = '') {
    const short = String(hwid || licenseId || '').split('-').pop().slice(-4);
    return short ? `Сервер ${short}` : 'Сервер';
}

/** Авто-имя по умолчанию (пустое, «Сервер WORK[ #N]» или «Сервер <HWID4>») — не пользовательское имя. */
function isDefaultAutoServerName(name = '') {
    const s = String(name || '').trim();
    if (!s) return true;
    if (s === 'Сервер WORK') return true;
    if (/^Сервер WORK #\d+$/.test(s)) return true;
    return /^Сервер(?:\s+[0-9A-Fa-f]{4})?$/.test(s);
}

function isAutoPlaceholderLicense(lic, allOrders = {}) {
    if (!lic || typeof lic !== 'object') return false;
    if (lic.revoked) return false;
    if (lic.baseActivated) return false;
    if (lic.hardware?.hwidBound || lic.hardware?.nodeFingerprint) return false;
    if (Array.isArray(lic.addonSubscriptions) && lic.addonSubscriptions.length > 0) return false;
    if (Array.isArray(lic.paidOrderIds) && lic.paidOrderIds.length > 0) return false;
    if (!isDefaultAutoServerName(lic.serverName)) return false;
    const hasOrders = Object.values(allOrders || {}).some(o => o && o.licenseId === lic.licenseId && o.status !== 'canceled');
    return !hasOrders;
}

export function maskSecret(value = '') {
    const s = String(value || '').trim();
    if (!s) return '';
    if (s.length >= 10)
        return `${s.slice(0, 6)}•••••••${s.slice(-4)}`;
    return '•••••••';
}

export function isMaskedSecret(value = '') {
    return String(value || '').includes('•••');
}

export function createDefaultPortalSettings() {
    return {
        smtp: {
            host: process.env.SMTP_HOST || '',
            port: Number(process.env.SMTP_PORT || 465),
            secure: process.env.SMTP_PORT ? Number(process.env.SMTP_PORT) === 465 : true,
            user: process.env.SMTP_USER || '',
            pass: process.env.SMTP_PASS || '',
            fromEmail: process.env.SMTP_FROM || process.env.SMTP_USER || 'support@odant.org',
            senderName: process.env.SMTP_SENDER_NAME || 'ODANT-WORK',
        },
        sms: {
            provider: process.env.SMS_PROVIDER || 'none',
            mode: process.env.SMS_MODE || 'sms',
            apiKey: process.env.SMS_API_KEY || '',
            login: process.env.SMS_LOGIN || '',
            password: process.env.SMS_PASSWORD || '',
            sender: process.env.SMS_SENDER || '',
            webhookUrl: process.env.SMS_WEBHOOK_URL || '',
            webhookToken: process.env.SMS_WEBHOOK_TOKEN || '',
        },
        yookassa: {
            shopId: process.env.YOOKASSA_SHOP_ID || '',
            secretKey: process.env.YOOKASSA_SECRET_KEY || '',
            sendReceipt: true,
        },
        bots: {
            telegramToken: process.env.TELEGRAM_BOT_TOKEN || '',
            telegramUsername: process.env.TELEGRAM_BOT_USERNAME || '',
            maxToken: process.env.MAX_BOT_TOKEN || '',
            maxUsername: process.env.MAX_BOT_USERNAME || '',
            adminChats: [],
        },
        legal: {
            companyName: 'ООО «БИС»',
            authorName: 'Перепелкин Роман Александрович',
            legalStatus: 'Правообладатель и Оператор платформы · Проприетарное ПО (Все права защищены)',
            inn: '6234049193',
            ogrn: '1076234013712',
            supportEmail: 'support@odant.org',
            phone: '+7 (4912) 77-70-21',
            address: VENDOR_CONTACTS.address || '390000, г. Рязань, ул. Ленина, 47',
        },
        supportNode: {
            origin: process.env.WORK_SUPPORT_NODE_URL || '',
            serverId: process.env.WORK_SUPPORT_NODE_ID || '',
            fingerprint: '',
            publicKey: '',
            label: 'Служба поддержки ODANT-WORK',
            verifiedAt: null,
        },
        supportAi: {
            enabled: true,
            autoReply: true,
            apiUrl: process.env.WORK_SUPPORT_AI_URL || '',
            apiKey: process.env.WORK_SUPPORT_AI_KEY || '',
            model: process.env.WORK_SUPPORT_AI_MODEL || '',
        },
    };
}

/**
 * Безопасное объединение (merge без потери записей) двух состояний store.json.
 * Сохраняет всех пользователей, их реквизиты, токены привязки (owk1...), серверы/лицензии,
 * заказы, франшизы, партнёров, тикеты и привязки ботов.
 */
export function mergeStoreStates(baseState = {}, incomingState = {}) {
    const defSettings = createDefaultPortalSettings();
    const baseSet = baseState.settings || {};
    const incSet = incomingState.settings || {};
    const out = {
        licenses: { ...(baseState.licenses || {}) },
        orders: { ...(baseState.orders || {}) },
        tickets: { ...(baseState.tickets || {}) },
        botBindings: { ...(baseState.botBindings || {}) },
        partners: { ...(baseState.partners || {}) },
        reservations: { ...(baseState.reservations || {}) },
        certificates: { ...(baseState.certificates || {}) },
        users: { ...(baseState.users || {}) },
        settings: {
            smtp: { ...defSettings.smtp, ...(baseSet.smtp || {}), ...(incSet.smtp || {}) },
            sms: { ...defSettings.sms, ...(baseSet.sms || {}), ...(incSet.sms || {}) },
            yookassa: { ...defSettings.yookassa, ...(baseSet.yookassa || {}), ...(incSet.yookassa || {}) },
            bots: {
                ...defSettings.bots,
                ...(baseSet.bots || {}),
                ...(incSet.bots || {}),
                adminChats: [
                    ...(Array.isArray(baseSet.bots?.adminChats) ? baseSet.bots.adminChats : []),
                    ...(Array.isArray(incSet.bots?.adminChats) ? incSet.bots.adminChats : []),
                ].filter((c, i, arr) => c && c.chatId && arr.findIndex(x => x && x.channel === c.channel && String(x.chatId) === String(c.chatId)) === i),
            },
            legal: { ...defSettings.legal, ...(baseSet.legal || {}), ...(incSet.legal || {}) },
            supportNode: { ...defSettings.supportNode, ...(baseSet.supportNode || {}), ...(incSet.supportNode || {}) },
            supportAi: { ...defSettings.supportAi, ...(baseSet.supportAi || {}), ...(incSet.supportAi || {}) },
        },
    };

    // 1. Заказы (предпочитаем оплаченные или более свежие)
    for (const [orderId, incOrd] of Object.entries(incomingState.orders || {})) {
        if (!incOrd || !orderId) continue;
        const curOrd = out.orders[orderId];
        if (!curOrd) {
            out.orders[orderId] = structuredClone(incOrd);
            continue;
        }
        if (incOrd.status === 'refunded' && curOrd.status !== 'refunded') {
            out.orders[orderId] = { ...curOrd, ...structuredClone(incOrd) };
        }
        else if (curOrd.status === 'refunded' && incOrd.status !== 'refunded') {
            out.orders[orderId] = { ...structuredClone(incOrd), ...curOrd };
        }
        else if (incOrd.status === 'paid' && curOrd.status !== 'paid') {
            out.orders[orderId] = { ...curOrd, ...structuredClone(incOrd) };
        }
        else if (curOrd.status === 'paid' && incOrd.status !== 'paid') {
            out.orders[orderId] = { ...structuredClone(incOrd), ...curOrd };
        }
        else {
            const incTs = Number(incOrd.paidAt || incOrd.updatedAt || incOrd.createdAt || 0);
            const curTs = Number(curOrd.paidAt || curOrd.updatedAt || curOrd.createdAt || 0);
            out.orders[orderId] = incTs >= curTs
                ? { ...curOrd, ...structuredClone(incOrd) }
                : { ...structuredClone(incOrd), ...curOrd };
        }
    }

    // 2. Серверы / Лицензии
    for (const [licId, incLic] of Object.entries(incomingState.licenses || {})) {
        if (!incLic || !licId) continue;
        const curLic = out.licenses[licId];
        if (!curLic) {
            out.licenses[licId] = structuredClone(incLic);
            continue;
        }
        const incTs = Number(incLic.updatedAt || incLic.issuedAt || 0);
        const curTs = Number(curLic.updatedAt || curLic.issuedAt || 0);
        const [older, newer] = incTs >= curTs ? [curLic, incLic] : [incLic, curLic];

        const mergedAddonsMap = new Map();
        for (const sub of [...(older.addonSubscriptions || []), ...(newer.addonSubscriptions || [])]) {
            if (!sub) continue;
            const key = sub.id || sub.orderId || JSON.stringify(sub);
            const prev = mergedAddonsMap.get(key);
            // Отзыв подписки монотонен: устаревшая активная копия не воскрешает отозванную.
            mergedAddonsMap.set(key, (prev?.status === 'revoked' && sub.status !== 'revoked') ? prev : sub);
        }
        const mergedPaidOrders = Array.from(new Set([
            ...(older.paidOrderIds || []),
            ...(newer.paidOrderIds || []),
        ]));

        const mergedCustomer = { ...(older.customer || {}), ...(newer.customer || {}) };
        for (const k of ['name', 'inn', 'kpp', 'legalAddress', 'email', 'phone']) {
            const vNew = String(newer.customer?.[k] || '').trim();
            const vOld = String(older.customer?.[k] || '').trim();
            mergedCustomer[k] = vNew || vOld;
        }

        const mergedHardware = (newer.hardware?.hwidBound || !older.hardware?.hwidBound)
            ? { ...(older.hardware || {}), ...(newer.hardware || {}) }
            : { ...(newer.hardware || {}), ...(older.hardware || {}) };

        const pickServerName = !isDefaultAutoServerName(newer.serverName)
            ? newer.serverName
            : (older.serverName || newer.serverName || 'Сервер');

        out.licenses[licId] = {
            ...older,
            ...newer,
            serverName: pickServerName,
            baseActivated: Boolean(older.baseActivated || newer.baseActivated) && !(older.revoked || newer.revoked),
            revoked: Boolean(older.revoked || newer.revoked),
            ...((older.revoked || newer.revoked) ? {
                revokedAt: Math.max(Number(older.revokedAt || 0), Number(newer.revokedAt || 0)) || Date.now(),
                revokeReason: newer.revokeReason || older.revokeReason || '',
            } : {}),
            baseOrderId: String(newer.baseOrderId || older.baseOrderId || ''),
            perpetualBase: Boolean(older.perpetualBase || newer.perpetualBase || older.baseActivated || newer.baseActivated),
            baseSeats: Math.max(Number(older.baseSeats || 0), Number(newer.baseSeats || 0), PAK_PRODUCT.baseSeats),
            issuedAt: Math.min(Number(older.issuedAt || Date.now()), Number(newer.issuedAt || Date.now())),
            updatedAt: Math.max(incTs, curTs),
            hubToken: older.hubToken || newer.hubToken || '',
            hubTokenId: older.hubTokenId || newer.hubTokenId || '',
            hubTokenSecret: older.hubTokenSecret || newer.hubTokenSecret || '',
            customer: mergedCustomer,
            hardware: mergedHardware,
            addonSubscriptions: Array.from(mergedAddonsMap.values()),
            paidOrderIds: mergedPaidOrders,
        };
    }

    // 3. Пользователи Личного кабинета и администраторы
    for (const [rawKey, incUser] of Object.entries(incomingState.users || {})) {
        if (!incUser || typeof incUser !== 'object') continue;
        const email = String(incUser.email || rawKey || '').trim().toLowerCase();
        if (!email) continue;
        const curUser = out.users[email];
        if (!curUser) {
            out.users[email] = { ...structuredClone(incUser), email };
            continue;
        }

        const emailPrefix = email.includes('@') ? email.split('@')[0].toLowerCase() : '';
        const isRealName = (val) => {
            const s = String(val || '').trim();
            return Boolean(s && s.toLowerCase() !== emailPrefix && s.toLowerCase() !== email && s !== 'Организация ODANT-WORK' && !s.includes('@'));
        };

        const curCreated = Number(curUser.createdAt || Date.now());
        const incCreated = Number(incUser.createdAt || Date.now());
        const [olderU, newerU] = incCreated >= curCreated ? [curUser, incUser] : [incUser, curUser];

        const isAdm = Boolean(curUser.isAdmin || incUser.isAdmin);
        const isSup = !isAdm && Boolean(curUser.isSupport || incUser.isSupport || curUser.role === 'SUPPORT' || incUser.role === 'SUPPORT');
        const mergedUser = {
            ...olderU,
            ...newerU,
            userId: olderU.userId || newerU.userId,
            email,
            isAdmin: isAdm,
            isSupport: isSup,
            role: isAdm ? 'ADMIN' : (isSup ? 'SUPPORT' : 'CLIENT'),
            assignedSupportIds: Array.from(new Set([
                ...(Array.isArray(curUser.assignedSupportIds) ? curUser.assignedSupportIds : []),
                ...(Array.isArray(incUser.assignedSupportIds) ? incUser.assignedSupportIds : []),
            ])),
            createdAt: Math.min(curCreated, incCreated),
            lastLoginAt: Math.max(Number(curUser.lastLoginAt || 0), Number(incUser.lastLoginAt || 0)),
            name: isRealName(newerU.name) ? newerU.name : (isRealName(olderU.name) ? olderU.name : email),
            companyName: isRealName(newerU.companyName) ? newerU.companyName : (isRealName(olderU.companyName) ? olderU.companyName : (newerU.companyName || olderU.companyName || '')),
            hubToken: olderU.hubToken || newerU.hubToken || '',
            hubTokenId: olderU.hubTokenId || newerU.hubTokenId || '',
            hubTokenSecret: olderU.hubTokenSecret || newerU.hubTokenSecret || '',
            hubUrl: newerU.hubUrl || olderU.hubUrl || DEFAULT_SUPPORT_HUB_URL,
            sessionKey: newerU.sessionKey || olderU.sessionKey || '',
            ofertaAccepted: Boolean(curUser.ofertaAccepted || incUser.ofertaAccepted),
            ofertaAcceptedAt: olderU.ofertaAcceptedAt || newerU.ofertaAcceptedAt || null,
            ofertaVersion: newerU.ofertaVersion || olderU.ofertaVersion || '',
            ofertaSignerName: isRealName(newerU.ofertaSignerName) ? newerU.ofertaSignerName : (olderU.ofertaSignerName || newerU.ofertaSignerName || ''),
            ofertaSignatureId: olderU.ofertaSignatureId || newerU.ofertaSignatureId || '',
        };

        for (const field of ['position', 'inn', 'kpp', 'legalAddress', 'signerName', 'signerPosition', 'bankName', 'bik', 'bankAccount', 'corrAccount', 'phone']) {
            const vNew = String(newerU[field] || '').trim();
            const vOld = String(olderU[field] || '').trim();
            mergedUser[field] = vNew || vOld;
        }

        out.users[email] = mergedUser;
    }

    // 4. Очистка пустых дублей «Сервер WORK #1», автоматически созданных при входе в пустую БД после перезапуска npx
    for (const user of Object.values(out.users)) {
        if (!user) continue;
        const uEmail = String(user.email || '').toLowerCase();
        const userLics = Object.values(out.licenses).filter(l => l && (
            (user.userId && l.ownerAccountId === user.userId)
            || (uEmail && String(l.ownerEmail || l.customer?.email || '').toLowerCase() === uEmail)
        )).sort((a, b) => (a.issuedAt || 0) - (b.issuedAt || 0));

        if (userLics.length > 1) {
            const nonPlaceholders = userLics.filter(l => !isAutoPlaceholderLicense(l, out.orders));
            const keepList = nonPlaceholders.length > 0 ? nonPlaceholders : [userLics[0]];
            const keepIds = new Set(keepList.map(l => l.licenseId));
            for (const l of userLics) {
                if (!keepIds.has(l.licenseId) && isAutoPlaceholderLicense(l, out.orders)) {
                    delete out.licenses[l.licenseId];
                }
            }
            const remaining = userLics.filter(l => out.licenses[l.licenseId]);
            if (remaining.length > 0 && (!user.licenseId || !out.licenses[user.licenseId])) {
                const best = remaining.find(l => l.baseActivated || l.hardware?.hwidBound) || remaining[0];
                user.licenseId = best.licenseId;
            }
        }
        else if (userLics.length === 1) {
            user.licenseId = userLics[0].licenseId;
        }
    }

    // 5. Резервы франшиз и 12-месячные графики платежей
    for (const [resId, incRes] of Object.entries(incomingState.reservations || {})) {
        if (!incRes || !resId) continue;
        const curRes = out.reservations[resId];
        if (!curRes) {
            out.reservations[resId] = structuredClone(incRes);
            continue;
        }
        const mergedSchedule = buildFranchisePaymentSchedule({
            remainingRub: incRes.remainingFranchiseFeeRub ?? curRes.remainingFranchiseFeeRub ?? 0,
            startMs: Math.min(Number(curRes.createdAt || Date.now()), Number(incRes.createdAt || Date.now())),
            existingSchedule: (curRes.paymentSchedule || []).map((item, idx) => {
                const incItem = (incRes.paymentSchedule || [])[idx];
                if (incItem?.status === 'paid' && item.status !== 'paid') return incItem;
                return item;
            }),
        });
        out.reservations[resId] = {
            ...curRes,
            ...incRes,
            depositPaid: Boolean(curRes.depositPaid || incRes.depositPaid),
            paidInstallmentsRub: Math.max(Number(curRes.paidInstallmentsRub || 0), Number(incRes.paidInstallmentsRub || 0)),
            totalPaidRub: Math.max(Number(curRes.totalPaidRub || 0), Number(incRes.totalPaidRub || 0)),
            paymentSchedule: mergedSchedule,
        };
    }

    // 6. Партнёры, тикеты, привязки ботов и сертификаты специалистов
    for (const [pId, incP] of Object.entries(incomingState.partners || {})) {
        if (!incP || !pId) continue;
        const curP = out.partners[pId];
        if (!curP) {
            out.partners[pId] = structuredClone(incP);
            continue;
        }
        const issuedLicenses = Array.from(new Set([...(curP.issuedLicenses || []), ...(incP.issuedLicenses || [])]));
        const certMap = new Map();
        for (const c of [...(curP.certifiedSpecialists || []), ...(incP.certifiedSpecialists || [])]) {
            if (c) certMap.set(c.certificateId || `${c.email}:${c.trackId}`, c);
        }
        out.partners[pId] = {
            ...curP,
            ...incP,
            annualSalesRub: Math.max(Number(curP.annualSalesRub || 0), Number(incP.annualSalesRub || 0)),
            issuedLicenses,
            certifiedSpecialists: Array.from(certMap.values()),
        };
    }

    for (const [tId, incT] of Object.entries(incomingState.tickets || {})) {
        if (!incT || !tId) continue;
        const curT = out.tickets[tId];
        if (!curT) {
            out.tickets[tId] = structuredClone(incT);
            continue;
        }
        const msgMap = new Map();
        for (const m of [...(curT.messages || []), ...(incT.messages || [])]) {
            if (m) msgMap.set(`${m.time}:${m.author}:${m.text}`, m);
        }
        out.tickets[tId] = {
            ...curT,
            ...incT,
            messages: Array.from(msgMap.values()).sort((a, b) => (a.time || 0) - (b.time || 0)),
        };
    }

    Object.assign(out.botBindings, incomingState.botBindings || {});
    Object.assign(out.certificates, incomingState.certificates || {});

    return out;
}

export class LicenseStore {
    constructor({
        dataDir = '',
        dbPath = '',
        adminLogin = '',
        adminPassword = '',
        publicOrigin = resolveSupportPublicOrigin(),
        autoRecover = undefined,
        extraSearchRoots = [],
        moduleLicenseProvider = null,
        serverSyncProvider = null,
    } = {}) {
        this.moduleLicenseProvider = typeof moduleLicenseProvider === 'function' ? moduleLicenseProvider : null;
        // Хук синхронизации сервера с внешним контуром (публичный URL через шлюз туннелей).
        this.serverSyncProvider = typeof serverSyncProvider === 'function' ? serverSyncProvider : null;
        this.publicOrigin = String(publicOrigin || '').trim().replace(/\/+$/, '');
        const isExplicitDir = Boolean(
            dataDir && dataDir !== './data' && (autoRecover === false || !isEphemeralPackagePath(dataDir))
        );
        this.dataDir = isExplicitDir
            ? path.resolve(dataDir)
            : resolvePersistentDataDir({ requestedDir: dataDir });
        this.autoRecover = autoRecover !== undefined
            ? Boolean(autoRecover)
            : !isTestTempPath(this.dataDir);
        this.extraSearchRoots = Array.isArray(extraSearchRoots) ? extraSearchRoots : [];

        fs.mkdirSync(this.dataDir, { recursive: true });
        this.backupDir = path.join(this.dataDir, 'backups');
        this.ticketMediaDir = path.join(this.dataDir, 'ticket-media');
        this.stateFile = path.join(this.dataDir, 'store.json');
        this.prevStateFile = path.join(this.dataDir, 'store.prev.json');
        this.keyFile = path.join(this.dataDir, 'authority-key.json');
        this.mailFile = path.join(this.dataDir, 'mail.json');

        // Единая база сервера поддержки (корневой `.data/work.db`): состояние хранится в таблице
        // hub_licensing_state; store.json в #system плагина остаётся только источником первичной миграции.
        this.dbPath = dbPath ? path.resolve(dbPath) : '';
        this.dbTable = 'hub_licensing_state';
        this.db = null;
        if (this.dbPath) {
            fs.mkdirSync(path.dirname(this.dbPath), { recursive: true });
            this.db = new DatabaseSync(this.dbPath);
            this.db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
            this.db.exec(`CREATE TABLE IF NOT EXISTS ${this.dbTable} (id INTEGER PRIMARY KEY CHECK (id = 1), state_json TEXT NOT NULL, updated_at INTEGER NOT NULL)`);
        }

        // Если в новой постоянной папке ещё нет authority-key.json, восстанавливаем его из прежних папок / кэша npx
        if (this.autoRecover && !fs.existsSync(this.keyFile)) {
            this._recoverAuthorityKeyFromCandidates();
        }

        const isOfficialOrigin = !publicOrigin || String(publicOrigin).includes('localhost');
        const isFakeTestDir = String(this.dataDir).includes('fake-hub-data');
        this.authorityKeys = loadOrCreateAuthorityKeys(this.keyFile, {
            useCanonicalFallback: isOfficialOrigin && !isFakeTestDir,
        });
        this.adminLogin = String(adminLogin || process.env.WORK_ADMIN_LOGIN || 'admin').trim();
        this.adminPassword = String(adminPassword || process.env.WORK_ADMIN_PASSWORD || process.env.WORK_ADMIN_KEY || 'odant-admin');
        this.adminSessions = new Map();
        this.revokedSessions = new Set();
        this._readFailedGuard = false;
        // Одноразовые коды привязки сервера (deep-link инсталляция → ЛК → обратно) — только в памяти, TTL 5 мин.
        this._bindingLinks = new Map();

        this.state = {
            licenses: {},
            orders: {},
            tickets: {},
            botBindings: {},
            partners: {},
            reservations: {},
            certificates: {},
            users: {},
            settings: createDefaultPortalSettings(),
        };
        this._load();
        this._loadOrSyncMailFile();
        this._installSharedStateRefresh();
    }

    /** Закрыть соединение с единой work.db (graceful shutdown и тесты). */
    close() {
        try { this.db?.close(); } catch { /* ignore */ }
        this.db = null;
    }

    /**
     * Авторизация администратора центра лицензирования (/admin).
     */
    loginAdmin({ login = 'admin', password = '' } = {}) {
        const cleanLogin = String(login || 'admin').trim();
        const cleanPass = String(password || '');
        if (cleanLogin !== this.adminLogin || cleanPass !== this.adminPassword) {
            throw new Error('Неверный логин или ключ администратора');
        }
        const token = 'adm_' + crypto.randomBytes(24).toString('hex');
        const now = Date.now();
        const session = {
            token,
            login: cleanLogin,
            createdAt: now,
            expiresAt: now + 7 * 24 * 3600_000,
        };
        this.adminSessions.set(token, session);
        return {
            authenticated: true,
            login: cleanLogin,
            token,
            expiresAt: session.expiresAt,
        };
    }

    logoutAdmin(token = '') {
        const clean = String(token || '').trim();
        if (clean) {
            this.adminSessions.delete(clean);
            this.revokedSessions.add(clean);
        }
        return { ok: true };
    }

    verifyAdminToken(token = '') {
        return Boolean(this.getAdminIdentity(token)?.authenticated);
    }

    verifySupportOrAdminToken(token = '') {
        return Boolean(this.getPortalStaffIdentity(token)?.authenticated);
    }

    getPortalStaffIdentity(token = '') {
        const clean = String(token || '').trim();
        if (!clean || this.revokedSessions.has(clean))
            return null;
        const userFromTok = this._findUser(clean);
        if (userFromTok && (userFromTok.isAdmin || userFromTok.isSupport || userFromTok.role === 'SUPPORT')) {
            const role = userFromTok.isAdmin ? 'ADMIN' : 'SUPPORT';
            return {
                authenticated: true,
                login: userFromTok.email,
                email: userFromTok.email,
                name: userFromTok.name || userFromTok.email,
                userId: userFromTok.userId,
                role,
            };
        }
        if (clean === this.adminPassword && this.adminPassword.length >= 6) {
            return {
                authenticated: true,
                login: this.adminLogin,
                name: 'Администратор портала',
                role: 'ADMIN',
            };
        }
        const sess = this.adminSessions.get(clean);
        if (!sess)
            return null;
        if (sess.expiresAt < Date.now()) {
            this.adminSessions.delete(clean);
            return null;
        }
        return {
            authenticated: true,
            login: sess.login || this.adminLogin,
            name: 'Администратор портала',
            role: 'ADMIN',
        };
    }

    getAdminIdentity(token = '') {
        const staff = this.getPortalStaffIdentity(token);
        if (!staff || staff.role !== 'ADMIN')
            return null;
        return staff;
    }

    /**
     * Гарантировать, что первый зарегистрированный на сервере пользователь является администратором портала.
     */
    _ensureBootstrapAdmin() {
        const allUsers = Object.values(this.state.users || {});
        if (!allUsers.length)
            return null;
        const existingAdmin = allUsers.find(u => u.isAdmin);
        if (existingAdmin) {
            existingAdmin.role = 'ADMIN';
            return existingAdmin;
        }
        const firstUser = [...allUsers].sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0))[0];
        if (firstUser) {
            firstUser.isAdmin = true;
            firstUser.role = 'ADMIN';
        }
        return firstUser || null;
    }

    /**
     * Назначить роль пользователя ('ADMIN' | 'SUPPORT' | 'CLIENT') по Email или userId.
     */
    setUserRole(emailOrUserId = '', role = 'CLIENT') {
        const key = String(emailOrUserId || '').trim();
        let user = Object.values(this.state.users || {}).find(
            u => u.userId === key || String(u.email || '').toLowerCase() === key.toLowerCase()
        );
        if (!user && key.includes('@')) {
            this.registerOrLoginUser({ email: key.toLowerCase() });
            user = this.state.users[key.toLowerCase()] || null;
        }
        if (!user)
            throw new Error('Пользователь не найден');
        const nextRole = ['ADMIN', 'SUPPORT', 'CLIENT'].includes(String(role || '').toUpperCase())
            ? String(role).toUpperCase()
            : 'CLIENT';
        if (nextRole !== 'ADMIN' && user.isAdmin) {
            const otherAdmins = Object.values(this.state.users || {}).filter(u => u.isAdmin && u.userId !== user.userId);
            if (!otherAdmins.length) {
                throw new Error('Нельзя снять права у единственного администратора сервера');
            }
        }
        user.isAdmin = nextRole === 'ADMIN';
        user.isSupport = nextRole === 'SUPPORT';
        user.role = nextRole;
        this._save();
        return this._formatUserResponse(user);
    }

    /**
     * Назначить или снять права администратора у пользователя по Email или userId.
     */
    setUserAdminRole(emailOrUserId = '', isAdmin = true) {
        return this.setUserRole(emailOrUserId, isAdmin ? 'ADMIN' : 'CLIENT');
    }

    /**
     * Закрепить сотрудников поддержки (SUPPORT / ADMIN) за клиентом.
     */
    assignClientSupport(clientEmailOrUserId = '', supportIds = []) {
        const key = String(clientEmailOrUserId || '').trim();
        const client = Object.values(this.state.users || {}).find(
            u => u.userId === key || String(u.email || '').toLowerCase() === key.toLowerCase()
        );
        if (!client)
            throw new Error('Клиент не найден');
        const validSupportIds = new Set(
            Object.values(this.state.users || {})
                .filter(u => u && (u.isSupport || u.role === 'SUPPORT' || u.isAdmin))
                .map(u => u.userId)
        );
        const cleanIds = Array.from(new Set(
            (Array.isArray(supportIds) ? supportIds : [])
                .map(x => String(x || '').trim())
                .filter(id => id && validSupportIds.has(id))
        ));
        client.assignedSupportIds = cleanIds;
        for (const lic of Object.values(this.state.licenses || {})) {
            if (!lic) continue;
            if (lic.ownerAccountId === client.userId || String(lic.ownerEmail || '').toLowerCase() === String(client.email || '').toLowerCase()) {
                lic.assignedSupportIds = [...cleanIds];
            }
        }
        this._save();
        return this._formatUserResponse(client);
    }

    _ensureSettingsObject() {
        const def = createDefaultPortalSettings();
        if (!this.state.settings || typeof this.state.settings !== 'object') {
            this.state.settings = def;
        }
        this.state.settings.smtp = { ...def.smtp, ...(this.state.settings.smtp || {}) };
        this.state.settings.yookassa = { ...def.yookassa, ...(this.state.settings.yookassa || {}) };
        this.state.settings.bots = { ...def.bots, ...(this.state.settings.bots || {}) };
        if (!Array.isArray(this.state.settings.bots.adminChats))
            this.state.settings.bots.adminChats = [];
        this.state.settings.legal = { ...def.legal, ...(this.state.settings.legal || {}) };
        return this.state.settings;
    }

    _loadOrSyncMailFile() {
        const s = this._ensureSettingsObject();
        try {
            if (fs.existsSync(this.mailFile)) {
                const j = JSON.parse(fs.readFileSync(this.mailFile, 'utf8'));
                if (j?.host) s.smtp.host = String(j.host).trim();
                if (j?.port) s.smtp.port = Number(j.port);
                if (typeof j?.secure === 'boolean') s.smtp.secure = j.secure;
                if (j?.auth?.user || j?.user) s.smtp.user = String(j.auth?.user || j.user).trim();
                if (j?.auth?.pass || j?.pass) s.smtp.pass = String(j.auth?.pass || j.pass);
                if (j?.fromEmail) s.smtp.fromEmail = String(j.fromEmail).trim();
                if (j?.senderName) s.smtp.senderName = String(j.senderName).trim();
            }
            else if (!this.db) {
                this._writeMailFile();
            }
        }
        catch { /* ignore */ }
    }

    _writeMailFile() {
        if (this.db)
            return;
        try {
            const smtp = this._ensureSettingsObject().smtp;
            const payload = {
                host: smtp.host,
                port: Number(smtp.port || 465),
                secure: Boolean(smtp.secure),
                fromEmail: smtp.fromEmail || smtp.user,
                senderName: smtp.senderName || 'ODANT-WORK',
                auth: {
                    user: smtp.user,
                    pass: smtp.pass,
                },
            };
            fs.writeFileSync(this.mailFile, JSON.stringify(payload, null, 2), 'utf8');
        }
        catch { /* ignore */ }
    }

    getSmtpConfig() {
        const smtp = this._ensureSettingsObject().smtp;
        return {
            host: String(smtp.host || 'smtp.yandex.ru').trim(),
            port: Number(smtp.port || 465),
            secure: smtp.secure !== undefined ? Boolean(smtp.secure) : Number(smtp.port || 465) === 465,
            user: String(smtp.user || '').trim(),
            pass: String(smtp.pass || ''),
            fromEmail: String(smtp.fromEmail || smtp.user || '').trim(),
            senderName: String(smtp.senderName || 'ODANT-WORK').trim(),
            mailFile: this.mailFile,
        };
    }

    getSmsConfig() {
        const def = createDefaultPortalSettings().sms;
        const s = this._ensureSettingsObject();
        s.sms = { ...def, ...(s.sms || {}) };
        return {
            provider: String(s.sms.provider || 'none').toLowerCase(),
            mode: String(s.sms.mode || 'sms').toLowerCase() === 'flashcall' ? 'flashcall' : 'sms',
            apiKey: String(s.sms.apiKey || '').trim(),
            login: String(s.sms.login || '').trim(),
            password: String(s.sms.password || '').trim(),
            sender: String(s.sms.sender || '').trim(),
            webhookUrl: String(s.sms.webhookUrl || '').trim(),
            webhookToken: String(s.sms.webhookToken || '').trim(),
        };
    }

    getLegalSettings() {
        return { ...this._ensureSettingsObject().legal };
    }

    getAdminSettingsSummary() {
        const s = this._ensureSettingsObject();
        const smtpConnected = Boolean(s.smtp.host && s.smtp.user && s.smtp.pass);
        const smsCfg = this.getSmsConfig();
        const smsConnected = (smsCfg.provider === 'smsru' && Boolean(smsCfg.apiKey))
            || (smsCfg.provider === 'smsc' && Boolean(smsCfg.login && smsCfg.password))
            || (smsCfg.provider === 'webhook' && Boolean(smsCfg.webhookUrl));
        const yookassaLive = Boolean(s.yookassa.shopId && s.yookassa.secretKey);
        return {
            smtp: {
                host: s.smtp.host || '',
                port: Number(s.smtp.port || 465),
                secure: Boolean(s.smtp.secure),
                user: s.smtp.user || '',
                pass: maskSecret(s.smtp.pass),
                fromEmail: s.smtp.fromEmail || s.smtp.user || '',
                senderName: s.smtp.senderName || 'ODANT-WORK',
                connected: smtpConnected,
                mailFile: this.mailFile,
            },
            sms: {
                provider: smsCfg.provider,
                mode: smsCfg.mode,
                apiKey: maskSecret(smsCfg.apiKey),
                login: smsCfg.login,
                password: maskSecret(smsCfg.password),
                sender: smsCfg.sender,
                webhookUrl: smsCfg.webhookUrl,
                webhookToken: maskSecret(smsCfg.webhookToken),
                connected: smsConnected,
            },
            yookassa: {
                shopId: s.yookassa.shopId || '',
                secretKey: maskSecret(s.yookassa.secretKey),
                sendReceipt: Boolean(s.yookassa.sendReceipt),
                live: yookassaLive,
            },
            bots: {
                telegramToken: maskSecret(s.bots.telegramToken),
                telegramUsername: String(s.bots.telegramUsername || '').replace(/^@+/, ''),
                maxToken: maskSecret(s.bots.maxToken),
                maxUsername: String(s.bots.maxUsername || '').replace(/^@+/, ''),
                adminChats: Array.isArray(s.bots.adminChats) ? s.bots.adminChats : [],
            },
            legal: {
                companyName: s.legal.companyName || '',
                authorName: s.legal.authorName || '',
                legalStatus: s.legal.legalStatus || '',
                inn: s.legal.inn || '',
                ogrn: s.legal.ogrn || '',
                supportEmail: s.legal.supportEmail || '',
                phone: s.legal.phone || '',
                address: s.legal.address || '',
            },
            supportNode: {
                origin: s.supportNode?.origin || '',
                serverId: s.supportNode?.serverId || '',
                fingerprint: s.supportNode?.fingerprint || '',
                publicKey: s.supportNode?.publicKey || '',
                label: s.supportNode?.label || 'Служба поддержки ODANT-WORK',
                verifiedAt: s.supportNode?.verifiedAt || null,
            },
            supportAi: {
                enabled: s.supportAi?.enabled !== false,
                autoReply: s.supportAi?.autoReply !== false,
                apiUrl: s.supportAi?.apiUrl || '',
                apiKey: maskSecret(s.supportAi?.apiKey || ''),
                model: s.supportAi?.model || '',
                connected: Boolean(s.supportAi?.apiUrl && s.supportAi?.apiKey),
            },
        };
    }

    getSupportAiRuntimeConfig() {
        const s = this._ensureSettingsObject();
        s.supportAi ??= createDefaultPortalSettings().supportAi;
        return {
            enabled: s.supportAi.enabled !== false,
            autoReply: s.supportAi.autoReply !== false,
            apiUrl: String(s.supportAi.apiUrl || process.env.WORK_SUPPORT_AI_URL || '').trim(),
            apiKey: String(s.supportAi.apiKey || process.env.WORK_SUPPORT_AI_KEY || '').trim(),
            model: String(s.supportAi.model || process.env.WORK_SUPPORT_AI_MODEL || '').trim(),
        };
    }

    updateSupportAiSettings(patch = {}) {
        const s = this._ensureSettingsObject();
        s.supportAi ??= createDefaultPortalSettings().supportAi;
        if (patch.enabled !== undefined) s.supportAi.enabled = Boolean(patch.enabled);
        if (patch.autoReply !== undefined) s.supportAi.autoReply = Boolean(patch.autoReply);
        if (patch.apiUrl !== undefined) s.supportAi.apiUrl = String(patch.apiUrl || '').trim();
        if (patch.apiKey !== undefined && !isMaskedSecret(patch.apiKey)) s.supportAi.apiKey = String(patch.apiKey || '').trim();
        if (patch.model !== undefined) s.supportAi.model = String(patch.model || '').trim();
        this._save();
        return this.getAdminSettingsSummary();
    }

    setCentralSupportNode(card = {}) {
        const s = this._ensureSettingsObject();
        const origin = normalizeNetworkOrigin(card.origin || '');
        s.supportNode = {
            origin,
            serverId: String(card.id || card.serverId || '').toUpperCase(),
            fingerprint: String(card.fingerprint || '').toUpperCase(),
            publicKey: String(card.publicKey || ''),
            label: String(card.label || 'Служба поддержки ODANT-WORK').slice(0, 160),
            verifiedAt: origin ? Date.now() : null,
        };
        this._save();
        return s.supportNode;
    }

    setPartnerSupportNode(partnerId, card = {}) {
        const p = this.state.partners[partnerId];
        if (!p)
            throw new Error(`Партнёр ${partnerId} не найден`);
        const origin = normalizeNetworkOrigin(card.origin || '');
        p.supportNode = origin ? {
            origin,
            serverId: String(card.id || card.serverId || '').toUpperCase(),
            fingerprint: String(card.fingerprint || '').toUpperCase(),
            publicKey: String(card.publicKey || ''),
            label: String(card.label || `Поддержка · ${p.companyName}`).slice(0, 160),
            verifiedAt: Date.now(),
        } : null;
        p.updatedAt = Date.now();
        this._save();
        return this.getPartnerSummary(partnerId);
    }

    resolveSupportNodeForClient({ ownerToken = '', licenseId = '', serverId = '' } = {}) {
        let resolvedOwnerId = '';
        let resolvedLic = null;
        if (ownerToken) {
            try {
                const parsed = verifyOwnerAccessToken(ownerToken, this.authorityKeys.publicKey)
                    ? parseOwnerAccessToken(ownerToken)
                    : null;
                if (parsed?.payload?.accountId)
                    resolvedOwnerId = parsed.payload.accountId;
                if (parsed?.payload?.licenseId && this.state.licenses[parsed.payload.licenseId])
                    resolvedLic = this.state.licenses[parsed.payload.licenseId];
            }
            catch { /* ignore */ }
        }
        if (!resolvedLic && licenseId && this.state.licenses[licenseId])
            resolvedLic = this.state.licenses[licenseId];
        if (!resolvedLic && serverId) {
            const sid = String(serverId).toUpperCase();
            resolvedLic = Object.values(this.state.licenses || {}).find(l => l?.network?.serverId === sid) || null;
        }
        if (!resolvedOwnerId && resolvedLic?.ownerAccountId)
            resolvedOwnerId = resolvedLic.ownerAccountId;

        const partnerId = resolvedLic?.partner?.partnerId || '';
        const partner = partnerId ? this.state.partners[partnerId] : null;
        if (partner && partner.status === 'active' && partner.supportNode?.origin) {
            return {
                isFranchiser: true,
                partnerId: partner.partnerId,
                partnerName: partner.companyName,
                supportNode: { supportPath: '/PLUGINS/work-support', ...partner.supportNode },
            };
        }
        const s = this._ensureSettingsObject();
        if (s.supportNode?.origin) {
            return {
                isFranchiser: false,
                supportNode: { supportPath: '/PLUGINS/work-support', ...s.supportNode },
            };
        }
        return { isFranchiser: false, supportNode: null };
    }

    listTicketsForCabinet(userOrKey) {
        const u = (userOrKey && typeof userOrKey === 'object') ? userOrKey : this._findUser(userOrKey);
        if (!u) return [];
        const uid = String(u.userId || '');
        const email = String(u.email || '').toLowerCase();
        return Object.values(this.state.tickets || {})
            .filter(t => t && (
                (uid && t.ownerAccountId === uid)
                || (email && String(t.userEmail || '').toLowerCase() === email)
            ))
            .sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0))
            .map(t => this._sanitizeTicketForClient(t, { includeAccessKey: false }));
    }

    updateSmtpSettings(patch = {}) {
        const s = this._ensureSettingsObject().smtp;
        if (patch.host !== undefined) s.host = String(patch.host || '').trim();
        if (patch.port !== undefined) s.port = Number(patch.port || 465);
        if (patch.secure !== undefined) s.secure = Boolean(patch.secure);
        if (patch.user !== undefined) s.user = String(patch.user || '').trim();
        if (patch.pass !== undefined && !isMaskedSecret(patch.pass) && String(patch.pass ?? '') !== '') {
            s.pass = String(patch.pass || '');
        }
        if (patch.fromEmail !== undefined) s.fromEmail = String(patch.fromEmail || '').trim();
        if (patch.senderName !== undefined) s.senderName = String(patch.senderName || '').trim();
        this._writeMailFile();
        this._save();
        return this.getAdminSettingsSummary();
    }

    updateSmsSettings(patch = {}) {
        const s = this._ensureSettingsObject();
        s.sms ??= createDefaultPortalSettings().sms;
        const sms = s.sms;
        if (patch.provider !== undefined && ['none', 'smsru', 'smsc', 'webhook', 'exolve'].includes(String(patch.provider).toLowerCase()))
            sms.provider = String(patch.provider).toLowerCase();
        if (patch.mode !== undefined)
            sms.mode = String(patch.mode).toLowerCase() === 'flashcall' ? 'flashcall' : 'sms';
        if (patch.apiKey !== undefined && !isMaskedSecret(patch.apiKey) && String(patch.apiKey ?? '') !== '')
            sms.apiKey = String(patch.apiKey || '').trim();
        if (patch.login !== undefined)
            sms.login = String(patch.login || '').trim();
        if (patch.password !== undefined && !isMaskedSecret(patch.password) && String(patch.password ?? '') !== '')
            sms.password = String(patch.password || '').trim();
        if (patch.sender !== undefined)
            sms.sender = String(patch.sender || '').trim();
        if (patch.webhookUrl !== undefined)
            sms.webhookUrl = String(patch.webhookUrl || '').trim();
        if (patch.webhookToken !== undefined && !isMaskedSecret(patch.webhookToken) && String(patch.webhookToken ?? '') !== '')
            sms.webhookToken = String(patch.webhookToken || '').trim();
        this._save();
        return this.getAdminSettingsSummary();
    }

    updateYooKassaSettings(patch = {}) {
        const y = this._ensureSettingsObject().yookassa;
        if (patch.shopId !== undefined) y.shopId = String(patch.shopId || '').trim();
        if (patch.secretKey !== undefined && !isMaskedSecret(patch.secretKey)) {
            y.secretKey = String(patch.secretKey || '').trim();
        }
        if (patch.sendReceipt !== undefined) y.sendReceipt = Boolean(patch.sendReceipt);
        this._save();
        return this.getAdminSettingsSummary();
    }

    updateBotsSettings(patch = {}) {
        const b = this._ensureSettingsObject().bots;
        if (patch.telegramToken !== undefined && !isMaskedSecret(patch.telegramToken)) {
            b.telegramToken = String(patch.telegramToken || '').trim();
        }
        if (patch.telegramUsername !== undefined) {
            b.telegramUsername = String(patch.telegramUsername || '').trim().replace(/^@+/, '');
        }
        if (patch.maxToken !== undefined && !isMaskedSecret(patch.maxToken)) {
            b.maxToken = String(patch.maxToken || '').trim();
        }
        if (patch.maxUsername !== undefined) {
            b.maxUsername = String(patch.maxUsername || '').trim().replace(/^@+/, '');
        }
        this._save();
        return this.getAdminSettingsSummary();
    }

    /**
     * Сгенерировать одноразовый код привязки администраторского чата MAX / Telegram (команда `/admin <КОД>`).
     */
    createAdminBotBindCode() {
        if (!(this.pendingAdminBindCodes instanceof Map))
            this.pendingAdminBindCodes = new Map();
        const now = Date.now();
        for (const [k, v] of this.pendingAdminBindCodes.entries()) {
            if (!v || now > v.expiresAt)
                this.pendingAdminBindCodes.delete(k);
        }
        const code = 'ADM-' + crypto.randomBytes(3).toString('hex').toUpperCase();
        const expiresAt = now + 15 * 60_000;
        this.pendingAdminBindCodes.set(code, { code, createdAt: now, expiresAt });
        return { code, expiresAt };
    }

    /**
     * Подтвердить одноразовый код привязки и сохранить чат администратора.
     */
    consumeAdminBotBindCode(code = '', { channel = 'telegram', chatId = '', userName = '' } = {}) {
        const cleanCode = String(code || '').trim().toUpperCase();
        if (!(this.pendingAdminBindCodes instanceof Map))
            this.pendingAdminBindCodes = new Map();
        const entry = this.pendingAdminBindCodes.get(cleanCode);
        if (!entry || Date.now() > entry.expiresAt) {
            this.pendingAdminBindCodes.delete(cleanCode);
            throw new Error('Код привязки админ-чата недействителен или истёк. Получите новый код в /admin → Боты.');
        }
        this.pendingAdminBindCodes.delete(cleanCode);
        return this.addAdminBotChat({ channel, chatId, userName });
    }

    /**
     * Добавить или обновить админский чат для мгновенных уведомлений в MAX / Telegram.
     */
    addAdminBotChat({ channel = 'telegram', chatId = '', userName = '' } = {}) {
        const ch = String(channel || '').trim().toLowerCase();
        if (ch !== 'telegram' && ch !== 'max')
            throw new Error('Для уведомлений администратора поддерживаются только каналы telegram и max');
        const cid = String(chatId || '').trim();
        if (!cid)
            throw new Error('Укажите chatId');
        const b = this._ensureSettingsObject().bots;
        if (!Array.isArray(b.adminChats))
            b.adminChats = [];
        const existing = b.adminChats.find(x => x.channel === ch && String(x.chatId) === cid);
        const now = Date.now();
        if (existing) {
            if (userName) existing.userName = String(userName).trim();
            existing.enabled = true;
            existing.updatedAt = now;
        }
        else {
            b.adminChats.push({
                channel: ch,
                chatId: cid,
                userName: String(userName || (ch === 'max' ? 'MAX Admin' : 'Telegram Admin')).trim(),
                boundAt: now,
                enabled: true,
            });
        }
        this._save();
        return this.getAdminBotChats();
    }

    /**
     * Удалить привязанный админ-чат (MAX / Telegram).
     */
    removeAdminBotChat({ channel = '', chatId = '' } = {}) {
        const ch = String(channel || '').trim().toLowerCase();
        const cid = String(chatId || '').trim();
        const b = this._ensureSettingsObject().bots;
        if (Array.isArray(b.adminChats)) {
            b.adminChats = b.adminChats.filter(x => !(x.channel === ch && String(x.chatId) === cid));
            this._save();
        }
        return this.getAdminBotChats();
    }

    /**
     * Список активных админ-чатов MAX и Telegram (из /admin + переменных окружения).
     */
    getAdminBotChats() {
        const b = this._ensureSettingsObject().bots;
        const list = Array.isArray(b.adminChats) ? b.adminChats.filter(x => x && x.enabled !== false) : [];
        const out = list.map(x => ({ ...x }));
        const seen = new Set(out.map(x => `${x.channel}:${x.chatId}`));
        const envTg = String(process.env.ADMIN_TELEGRAM_CHAT_ID || '').trim();
        if (envTg && !seen.has(`telegram:${envTg}`)) {
            out.push({ channel: 'telegram', chatId: envTg, userName: 'ENV Telegram Admin', enabled: true, fromEnv: true });
        }
        const envMax = String(process.env.ADMIN_MAX_CHAT_ID || '').trim();
        if (envMax && !seen.has(`max:${envMax}`)) {
            out.push({ channel: 'max', chatId: envMax, userName: 'ENV MAX Admin', enabled: true, fromEnv: true });
        }
        return out;
    }

    isAdminBotChat(channel = '', chatId = '') {
        const ch = String(channel || '').trim().toLowerCase();
        const cid = String(chatId || '').trim();
        return this.getAdminBotChats().some(x => x.channel === ch && String(x.chatId) === cid);
    }

    updateLegalSettings(patch = {}) {
        const l = this._ensureSettingsObject().legal;
        for (const k of ['companyName', 'authorName', 'legalStatus', 'inn', 'ogrn', 'supportEmail', 'phone', 'address']) {
            if (patch[k] !== undefined) {
                l[k] = String(patch[k] || '').trim();
            }
        }
        this._save();
        return this.getAdminSettingsSummary();
    }

    _recoverAuthorityKeyFromCandidates() {
        const allRoots = [...this.extraSearchRoots];
        const dirs = findCandidateRecoveryDirs({
            primaryDir: this.dataDir,
            extraSearchRoots: allRoots,
            includeSystemDefaults: !(isTestTempPath(this.dataDir) && allRoots.length > 0),
        });
        let bestKeyFile = '';
        let bestWeight = -1;
        let bestMtime = 0;
        for (const d of dirs) {
            const kf = path.join(d, 'authority-key.json');
            if (path.resolve(kf) === path.resolve(this.keyFile)) continue;
            try {
                if (!fs.existsSync(kf)) continue;
                const stat = fs.statSync(kf);
                const parsed = JSON.parse(fs.readFileSync(kf, 'utf8'));
                if (!parsed?.publicKey || !parsed?.privateKey) continue;
                const st = this._tryParseStateFile(path.join(d, 'store.json'));
                const c = st ? this.getStoreCounts(st) : null;
                const weight = c
                    ? (c.orders * 10 + c.licenses * 5 + c.users * 2 + c.reservations * 5 + c.partners * 5)
                    : 0;
                if (weight > bestWeight || (weight === bestWeight && stat.mtimeMs >= bestMtime)) {
                    bestKeyFile = kf;
                    bestWeight = weight;
                    bestMtime = stat.mtimeMs;
                }
            }
            catch { /* ignore */ }
        }
        if (bestKeyFile) {
            try {
                fs.mkdirSync(path.dirname(this.keyFile), { recursive: true });
                fs.copyFileSync(bestKeyFile, this.keyFile);
                console.log(`[work.odant.org] Восстановлен ключ ЦС authority-key.json из: ${bestKeyFile}`);
            }
            catch { /* ignore */ }
        }
    }

    _tryParseStateFile(filePath) {
        try {
            if (!filePath || !fs.existsSync(filePath)) return null;
            const text = fs.readFileSync(filePath, 'utf8').trim();
            if (!text) return null;
            const raw = JSON.parse(text);
            const stateObj = (raw?.state && typeof raw.state === 'object' && (raw.state.users || raw.state.licenses))
                ? raw.state
                : raw;
            if (!stateObj || typeof stateObj !== 'object') return null;
            return {
                licenses: stateObj.licenses || {},
                orders: stateObj.orders || {},
                tickets: stateObj.tickets || {},
                botBindings: stateObj.botBindings || {},
                partners: stateObj.partners || {},
                reservations: stateObj.reservations || {},
                certificates: stateObj.certificates || {},
                users: stateObj.users || {},
                settings: stateObj.settings || {},
            };
        }
        catch {
            return null;
        }
    }

    getStoreCounts(state = this.state) {
        return {
            users: Object.keys(state?.users || {}).length,
            licenses: Object.keys(state?.licenses || {}).length,
            orders: Object.keys(state?.orders || {}).length,
            reservations: Object.keys(state?.reservations || {}).length,
            partners: Object.keys(state?.partners || {}).length,
            tickets: Object.keys(state?.tickets || {}).length,
        };
    }

    _load() {
        let loaded = null;
        let loadedFromDb = false;
        if (this.db) {
            try {
                const row = this.db.prepare(`SELECT state_json, updated_at FROM ${this.dbTable} WHERE id = 1`).get();
                if (row?.state_json) {
                    const parsed = JSON.parse(row.state_json);
                    if (parsed && typeof parsed === 'object') {
                        loaded = parsed;
                        loadedFromDb = true;
                        this._stateStamp = Number(row.updated_at) || 0;
                    }
                }
            }
            catch { loaded = null; loadedFromDb = false; }
        }
        if (!loadedFromDb)
            loaded = this._tryParseStateFile(this.stateFile);
        const mainExistsNonEmpty = fs.existsSync(this.stateFile) && fs.statSync(this.stateFile).size > 50;

        if (!loaded && mainExistsNonEmpty) {
            console.warn(`[work.odant.org] Внимание: не удалось прочитать ${this.stateFile}, проверяем резервные копии...`);
            loaded = this._tryParseStateFile(this.prevStateFile);
            if (!loaded && fs.existsSync(this.backupDir)) {
                try {
                    const bFiles = fs.readdirSync(this.backupDir)
                        .filter(f => f.endsWith('.json'))
                        .sort()
                        .reverse();
                    for (const bf of bFiles) {
                        loaded = this._tryParseStateFile(path.join(this.backupDir, bf));
                        if (loaded) {
                            console.log(`[work.odant.org] Состояние восстановлено из резервной копии: ${bf}`);
                            break;
                        }
                    }
                }
                catch { /* ignore */ }
            }
            if (!loaded) {
                this._readFailedGuard = true;
            }
        }

        if (loaded) {
            this.state = mergeStoreStates(this.state, loaded);
        }

        if (this.db) {
            // Единая work.db — источник истины: внешнее автовосстановление из кэша npx не запускаем.
            if (loaded) {
                this._ensureBootstrapAdmin();
                this._resignAllWithAuthority();
            }
            if (!loadedFromDb && (loaded || fs.existsSync(this.stateFile))) {
                try { this._save(); } catch { /* перенесётся при следующем сохранении */ }
            }
        }
        else if (this.autoRecover) {
            this.recoverFromExternalLocations({ silentIfZero: true });
        }
        else if (loaded) {
            this._ensureBootstrapAdmin();
            this._resignAllWithAuthority();
        }
    }

    /**
     * Просканировать кэш npx (~/.npm/_npx/*, %LOCALAPPDATA%/npm-cache/_npx/*), домашнее зеркало и рабочие папки,
     * и безопасно объединить все найденные записи store.json в текущую постоянную базу данных.
     */
    recoverFromExternalLocations({ extraSearchRoots = [], silentIfZero = false } = {}) {
        const allRoots = [...this.extraSearchRoots, ...(extraSearchRoots || [])];
        const dirs = findCandidateRecoveryDirs({
            primaryDir: this.dataDir,
            extraSearchRoots: allRoots,
            includeSystemDefaults: !(isTestTempPath(this.dataDir) && allRoots.length > 0),
        });

        const candidates = [];
        for (const d of dirs) {
            const sf = path.join(d, 'store.json');
            if (path.resolve(sf) === path.resolve(this.stateFile)) continue;
            try {
                if (!fs.existsSync(sf)) continue;
                const stat = fs.statSync(sf);
                const parsed = this._tryParseStateFile(sf);
                if (!parsed) continue;
                const counts = this.getStoreCounts(parsed);
                const totalItems = counts.users + counts.licenses + counts.orders + counts.reservations + counts.partners + counts.tickets;
                if (totalItems > 0) {
                    candidates.push({ file: sf, dir: d, mtimeMs: stat.mtimeMs, parsed, counts });
                }
            }
            catch { /* ignore */ }
        }

        // Сортируем от более старых к более новым, чтобы более свежие изменения дополняли старые
        candidates.sort((a, b) => a.mtimeMs - b.mtimeMs);

        const beforeCounts = this.getStoreCounts(this.state);
        const mergedSources = [];

        for (const item of candidates) {
            this.state = mergeStoreStates(this.state, item.parsed);
            mergedSources.push({
                file: item.file,
                counts: item.counts,
            });
        }

        this._ensureBootstrapAdmin();
        this._resignAllWithAuthority();

        const afterCounts = this.getStoreCounts(this.state);
        const addedOrMerged = (afterCounts.users > beforeCounts.users)
            || (afterCounts.licenses > beforeCounts.licenses)
            || (afterCounts.orders > beforeCounts.orders)
            || (afterCounts.reservations > beforeCounts.reservations)
            || !fs.existsSync(this.stateFile);

        if (mergedSources.length > 0 && addedOrMerged) {
            this._readFailedGuard = false;
            try { this._save(); } catch { /* ignore */ }
            if (!silentIfZero || afterCounts.users > beforeCounts.users || afterCounts.licenses > beforeCounts.licenses) {
                console.log(
                    `[work.odant.org] Автовосстановление данных (источников: ${mergedSources.length}): `
                    + `пользователей=${afterCounts.users}, серверов/лицензий=${afterCounts.licenses}, `
                    + `заказов=${afterCounts.orders}, франшиз=${afterCounts.reservations}`
                );
            }
        }

        return {
            ok: true,
            dataDir: this.dataDir,
            scannedDirs: dirs,
            mergedSources,
            beforeCounts,
            counts: afterCounts,
        };
    }

    /**
     * Сформировать полный пакет резервной копии базы данных для скачивания из /admin.
     */
    exportBackupBundle() {
        let backups = [];
        try {
            if (fs.existsSync(this.backupDir)) {
                backups = fs.readdirSync(this.backupDir)
                    .filter(f => f.endsWith('.json'))
                    .sort()
                    .reverse()
                    .slice(0, 14);
            }
        }
        catch { /* ignore */ }

        return {
            schema: 'ODANT-WORK-LICENSE-STORE-BACKUP-v1',
            exportedAt: new Date().toISOString(),
            dataDir: this.dataDir,
            authorityPublicKey: this.authorityKeys.publicKey,
            counts: this.getStoreCounts(this.state),
            backups,
            state: this.state,
        };
    }

    /**
     * Восстановить или безопасно объединить (merge) базу данных из резервной копии JSON.
     */
    importBackupBundle(payload = {}, { mode = 'merge' } = {}) {
        const parsed = (payload?.state && typeof payload.state === 'object')
            ? payload.state
            : payload;
        if (!parsed || typeof parsed !== 'object' || (!parsed.users && !parsed.licenses && !parsed.orders)) {
            throw new Error('Некорректный формат файла резервной копии (ожидается JSON с разделами users / licenses / orders)');
        }

        // Перед импортом обязательно сохраняем страховочный снапшот текущего состояния
        try {
            fs.mkdirSync(this.backupDir, { recursive: true });
            const preFile = path.join(this.backupDir, `store-pre-import-${Date.now()}.json`);
            fs.writeFileSync(preFile, JSON.stringify(this.state, null, 2), 'utf8');
        }
        catch { /* ignore */ }

        if (mode === 'replace') {
            this.state = mergeStoreStates({}, parsed);
        }
        else {
            this.state = mergeStoreStates(this.state, parsed);
        }

        this._readFailedGuard = false;
        this._ensureBootstrapAdmin();
        this._resignAllWithAuthority();
        this._save();

        return {
            ok: true,
            mode: mode === 'replace' ? 'replace' : 'merge',
            dataDir: this.dataDir,
            counts: this.getStoreCounts(this.state),
        };
    }

    /** Актуальный адрес сервера поддержки (свойство publicUrl сервера → env → https://license.odant.org; legacy-домены исключаются). */
    getEffectiveHubUrl(explicit = '') {
        const clean = String(explicit || '').trim().replace(/\/+$/, '');
        if (clean && !LEGACY_SUPPORT_HUB_URLS.includes(clean.toLowerCase()))
            return clean;
        const pub = String(this.publicOrigin || '').trim().replace(/\/+$/, '');
        if (pub && !LEGACY_SUPPORT_HUB_URLS.includes(pub.toLowerCase()))
            return pub;
        return DEFAULT_SUPPORT_HUB_URL;
    }

    /**
     * Вычислить целевой hubUrl для записи сервера/пользователя:
     * если у сервера поддержки задан не-legacy publicOrigin — он канонический;
     * если сохранён пустой или устаревший домен (work.odant.org) — переводим на https://license.odant.org.
     */
    _resolveTargetHubUrl(curHubUrl = '') {
        const pub = String(this.publicOrigin || '').trim().replace(/\/+$/, '');
        if (pub && !LEGACY_SUPPORT_HUB_URLS.includes(pub.toLowerCase()))
            return pub;
        const cur = String(curHubUrl || '').trim().replace(/\/+$/, '');
        if (!cur || LEGACY_SUPPORT_HUB_URLS.includes(cur.toLowerCase()))
            return DEFAULT_SUPPORT_HUB_URL;
        return cur;
    }

    /** Нужно ли переподписать owk1-токен (отсутствует, неверная подпись, устаревший hubUrl или расхождение hwid). */
    _tokenNeedsResign(token, expectedHubUrl, expectedHwid = '') {
        if (!token || !verifyOwnerAccessToken(token, this.authorityKeys.publicKey))
            return true;
        try {
            const parsed = parseOwnerAccessToken(token);
            const tokHub = String(parsed?.payload?.hubUrl || '').trim().replace(/\/+$/, '');
            if (tokHub !== String(expectedHubUrl || '').trim().replace(/\/+$/, ''))
                return true;
            const expHw = String(expectedHwid || '').trim();
            if (expHw && String(parsed?.payload?.hwid || '').trim() !== expHw)
                return true;
            return false;
        }
        catch {
            return true;
        }
    }

    /**
     * Гарантировать, что все токены владельцев и сертификаты лицензий в store подписаны текущим каноническим ключом ЦС
     * и содержат актуальный hubUrl сервера поддержки.
     */
    _resignAllWithAuthority() {
        let changed = false;
        for (const [id, lic] of Object.entries(this.state.licenses || {})) {
            if (!lic) continue;
            if (!lic.serverName) {
                lic.serverName = 'Сервер WORK';
                changed = true;
            }
            const targetHubUrl = this._resolveTargetHubUrl(lic.hubUrl);
            const boundHwid = lic.hardware?.hwidBound ? String(lic.hardware?.hwid || '').trim() : '';
            if (lic.hubUrl !== targetHubUrl || this._tokenNeedsResign(lic.hubToken, targetHubUrl, boundHwid)) {
                const tokData = createOwnerAccessToken({
                    hubUrl: targetHubUrl,
                    accountId: lic.ownerAccountId || ('USR-' + id),
                    email: lic.ownerEmail || lic.customer?.email || '',
                    licenseId: lic.licenseId || id,
                    serverName: lic.serverName,
                    hwid: boundHwid,
                    tokenId: lic.hubTokenId || '',
                    secret: lic.hubTokenSecret || '',
                    issuedAt: lic.issuedAt || Date.now(),
                }, this.authorityKeys);
                lic.hubToken = tokData.token;
                lic.hubTokenId = tokData.payload.tokenId;
                lic.hubTokenSecret = tokData.payload.secret;
                lic.hubUrl = tokData.payload.hubUrl;
                changed = true;
            }
            if (lic.issuerPublicKey !== this.authorityKeys.publicKey) {
                this.state.licenses[id] = signCertificate(lic, this.authorityKeys);
                changed = true;
            }
        }
        for (const user of Object.values(this.state.users || {})) {
            if (!user) continue;
            const targetHubUrl = this._resolveTargetHubUrl(user.hubUrl);
            if (user.hubUrl !== targetHubUrl || this._tokenNeedsResign(user.hubToken, targetHubUrl)) {
                const tokData = createOwnerAccessToken({
                    hubUrl: targetHubUrl,
                    accountId: user.userId,
                    email: user.email,
                    licenseId: user.licenseId || '',
                    tokenId: user.hubTokenId || '',
                    secret: user.hubTokenSecret || '',
                    issuedAt: user.createdAt || Date.now(),
                }, this.authorityKeys);
                user.hubToken = tokData.token;
                user.hubTokenId = tokData.payload.tokenId;
                user.hubTokenSecret = tokData.payload.secret;
                user.hubUrl = tokData.payload.hubUrl;
                changed = true;
            }
        }
        if (changed) {
            try { this._save(); } catch { /* ignore */ }
        }
    }

    /**
     * Подтянуть актуальное состояние из единой work.db, если его изменил другой процесс
     * (HTTP-сервер хаба и MCP-сервер держат отдельные экземпляры хранилища над одной БД).
     */
    _refreshFromDb() {
        if (!this.db)
            return false;
        try {
            const row = this.db.prepare(`SELECT state_json, updated_at FROM ${this.dbTable} WHERE id = 1`).get();
            if (!row?.state_json)
                return false;
            const stamp = Number(row.updated_at) || 0;
            if (this._stateStamp !== null && this._stateStamp !== undefined && stamp === this._stateStamp)
                return false;
            const parsed = JSON.parse(row.state_json);
            if (!parsed || typeof parsed !== 'object')
                return false;
            const empty = {
                licenses: {}, orders: {}, tickets: {}, botBindings: {}, partners: {},
                reservations: {}, certificates: {}, users: {}, settings: createDefaultPortalSettings(),
            };
            this.state = mergeStoreStates(empty, parsed);
            this._stateStamp = stamp;
            return true;
        }
        catch { return false; }
    }

    /** Каждый публичный метод хранилища начинается с проверки свежести состояния из БД (межпроцессная согласованность). */
    _installSharedStateRefresh() {
        if (!this.db || this._sharedRefreshInstalled)
            return;
        this._sharedRefreshInstalled = true;
        const proto = Object.getPrototypeOf(this);
        for (const name of Object.getOwnPropertyNames(proto)) {
            if (name === 'constructor' || name.startsWith('_'))
                continue;
            const orig = proto[name];
            if (typeof orig !== 'function')
                continue;
            const self = this;
            this[name] = function (...args) {
                self._refreshFromDb();
                return orig.apply(self, args);
            };
        }
    }

    _save() {
        const counts = this.getStoreCounts(this.state);
        const totalEntities = counts.users + counts.licenses + counts.orders + counts.reservations + counts.partners + counts.tickets;

        // Защита от перезаписи непустого файла пустым состоянием при сбое чтения
        if (this._readFailedGuard && totalEntities === 0) {
            return;
        }

        if (this.db) {
            try {
                // Монотонная метка: даже два сохранения в одну миллисекунду различимы для других процессов.
                const ts = Math.max(Date.now(), Number(this._stateStamp || 0) + 1);
                this.db.prepare(`INSERT INTO ${this.dbTable} (id, state_json, updated_at) VALUES (1, ?, ?) ON CONFLICT(id) DO UPDATE SET state_json = excluded.state_json, updated_at = excluded.updated_at`)
                    .run(JSON.stringify(this.state), ts);
                this._stateStamp = ts;
            }
            catch (err) {
                console.error('[work.odant.org] Не удалось сохранить состояние в work.db:', String(err?.message || err));
            }
            return;
        }

        fs.mkdirSync(this.dataDir, { recursive: true });

        // Сохраняем предыдущую версию (store.prev.json) и ежедневный снапшот (backups/store-YYYY-MM-DD.json)
        try {
            if (fs.existsSync(this.stateFile) && fs.statSync(this.stateFile).size > 50) {
                fs.copyFileSync(this.stateFile, this.prevStateFile);
                if (totalEntities > 0) {
                    fs.mkdirSync(this.backupDir, { recursive: true });
                    const dayKey = new Date().toISOString().slice(0, 10);
                    const dailyBackup = path.join(this.backupDir, `store-${dayKey}.json`);
                    fs.copyFileSync(this.stateFile, dailyBackup);
                }
            }
        }
        catch { /* ignore */ }

        const serialized = JSON.stringify(this.state, null, 2);
        const writeAtomically = (destPath) => {
            const tmp = `${destPath}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
            fs.writeFileSync(tmp, serialized, 'utf8');
            try {
                fs.renameSync(tmp, destPath);
            }
            catch {
                fs.writeFileSync(destPath, serialized, 'utf8');
                try { fs.unlinkSync(tmp); } catch { /* ignore */ }
            }
        };

        writeAtomically(this.stateFile);

        // Дублируем актуальную базу в системное зеркало профиля пользователя ОС (~/.odant-work-license/data),
        // чтобы даже при запуске npx из другой папки данные всегда оставались едиными.
        if (this.autoRecover && totalEntities > 0) {
            try {
                const mirrorDir = getHomeMirrorDataDir();
                if (path.resolve(mirrorDir) !== path.resolve(this.dataDir)) {
                    fs.mkdirSync(mirrorDir, { recursive: true });
                    writeAtomically(path.join(mirrorDir, 'store.json'));
                    if (fs.existsSync(this.keyFile)) {
                        fs.copyFileSync(this.keyFile, path.join(mirrorDir, 'authority-key.json'));
                    }
                }
            }
            catch { /* ignore */ }
        }
    }

    /**
     * Зарегистрировать или обновить базовую лицензию ПАК (10 вечных мест + 1 год включённой поддержки).
     * Если лицензию выдаёт региональный партнёр (partnerId) — фиксируется партнёр-интегратор,
     * привязка оборудования и годовая гарантия на оборудование от партнёра (1 год).
     */
    issueOrUpdateLicense({
        licenseId,
        serverName = '',
        hwid = '',
        nodeFingerprint = '',
        customer = {},
        ownerAccountId = '',
        ownerEmail = '',
        hubUrl = '',
        partnerId = '',
        hardwareWarrantyYears = 1,
        partnerAddons = {},
        baseSeats = PAK_PRODUCT.baseSeats,
        unlimited = undefined,
        baseActivated = undefined,
        baseSku = '',
        includedSupportTier = PAK_PRODUCT.includedSupportTier,
        publicOrigin = '',
        nodePublicKey = '',
        serverId = '',
        discoverable = undefined,
        issuedManually = undefined,
        hostname = '',
        os = '',
    } = {}) {
        const now = Date.now();
        // Единый источник истины о существовании записи: тот же поиск, что и у вызывающих
        // (регистронезависимо, по hwid и bindCode) — иначе варианты licenseId/bindCode
        // создавали бы дубли с активной базой мимо оплаты.
        let existing = licenseId ? this.findLicense(licenseId) : null;
        if (!existing && hwid) {
            const byHwid = this.findLicense(hwid);
            if (byHwid) {
                // Чужой HWID не перехватывается: перенос лицензии на другого владельца — только администратором.
                const inOwner = String(ownerAccountId || '').trim();
                const inEmail = String(ownerEmail || customer?.email || '').trim().toLowerCase();
                const exOwner = String(byHwid.ownerAccountId || '').trim();
                const exEmail = String(byHwid.ownerEmail || byHwid.customer?.email || '').trim().toLowerCase();
                const sameOwner = (inOwner && exOwner && inOwner === exOwner)
                    || (inEmail && exEmail && inEmail === exEmail)
                    || (!inOwner && !inEmail);
                if (!sameOwner) {
                    const err = new Error(`HWID ${byHwid.hardware?.hwid || hwid} уже привязан к лицензии ${byHwid.licenseId} другого владельца; перенос выполняет администратор`);
                    err.statusCode = 409;
                    throw err;
                }
                existing = byHwid;
            }
        }
        if (existing?.revoked === true) {
            const err = new Error(`Лицензия ${existing.licenseId} отозвана; выпуск и синхронизация по ней запрещены. Выпустите новую лицензию.`);
            err.statusCode = 409;
            throw err;
        }

        const partner = partnerId ? this.state.partners[partnerId] : (existing?.partner?.partnerId ? this.state.partners[existing.partner.partnerId] : null);
        const warrantyYears = Math.max(1, Number(hardwareWarrantyYears ?? 1));

        const id = existing?.licenseId || licenseId || ('WORK-PAK-' + crypto.randomBytes(4).toString('hex').toUpperCase());
        const issuedAt = existing?.issuedAt || now;
        const bindCode = existing?.support?.bindCode || ('BIND-' + crypto.randomBytes(3).toString('hex').toUpperCase());

        // Активация базы — только явным решением (оплата, партнёрская выдача или ручной выпуск BOSS);
        // новая лицензия без явного baseActivated создаётся неактивной.
        const isBaseActivated = baseActivated !== undefined
            ? Boolean(baseActivated)
            : (existing?.baseActivated !== undefined ? Boolean(existing.baseActivated) : false);

        const resolvedOwnerEmail = String(ownerEmail || customer.email || existing?.ownerEmail || existing?.customer?.email || '').toLowerCase();
        const matchedUser = resolvedOwnerEmail
            ? (this.state.users?.[resolvedOwnerEmail] || Object.values(this.state.users || {}).find(u => String(u.email || '').toLowerCase() === resolvedOwnerEmail))
            : null;
        const resolvedOwnerAccountId = String(ownerAccountId || existing?.ownerAccountId || matchedUser?.userId || '');
        const resolvedHostname = String(hostname || existing?.hostname || '').trim();
        const resolvedOs = String(os || existing?.os || '').trim();
        // Хаб не выдумывает одинаковые имена «Сервер WORK #N»: имя даёт бокс (hostname устройства),
        // запасной вариант — «Сервер <короткий HWID>».
        const resolvedServerName = String(serverName || existing?.serverName || resolvedHostname || defaultServerNameFromHwid(hwid || existing?.hardware?.hwid, id)).trim();
        const resolvedHubUrl = String(hubUrl ? hubUrl : this._resolveTargetHubUrl(existing?.hubUrl)).replace(/\/+$/, '');

        let hubToken = existing?.hubToken || '';
        const hwidBound = Boolean(hwid || nodeFingerprint || existing?.hardware?.hwidBound);
        const resolvedHwid = hwid || existing?.hardware?.hwid || ('PAK-' + crypto.randomBytes(6).toString('hex').toUpperCase());
        const tokenHwid = hwidBound ? resolvedHwid : '';

        let hubTokenId = existing?.hubTokenId || '';
        let hubTokenSecret = existing?.hubTokenSecret || '';
        if (this._tokenNeedsResign(hubToken, resolvedHubUrl, tokenHwid)) {
            const tokData = createOwnerAccessToken({
                hubUrl: resolvedHubUrl,
                accountId: resolvedOwnerAccountId || ('USR-' + id),
                email: resolvedOwnerEmail,
                licenseId: id,
                serverName: resolvedServerName,
                hwid: tokenHwid,
                tokenId: hubTokenId || '',
                secret: hubTokenSecret || '',
                issuedAt: now,
            }, this.authorityKeys);
            hubToken = tokData.token;
            hubTokenId = tokData.payload.tokenId;
            hubTokenSecret = tokData.payload.secret;
        }

        const record = {
            licenseId: id,
            serverName: resolvedServerName,
            hostname: resolvedHostname,
            os: resolvedOs,
            issuedAt,
            updatedAt: now,
            issuer: 'work.odant.org',
            ownerAccountId: resolvedOwnerAccountId,
            ownerEmail: resolvedOwnerEmail,
            hubToken,
            hubTokenId,
            hubTokenSecret,
            hubUrl: resolvedHubUrl,
            baseActivated: isBaseActivated,
            baseOrderId: String(existing?.baseOrderId || ''),
            baseSku: String(baseSku || existing?.baseSku || PAK_PRODUCT.sku),
            customer: {
                name: customer.name || existing?.customer?.name || matchedUser?.companyName || matchedUser?.name || resolvedOwnerEmail || 'Клиент WORK',
                inn: customer.inn || existing?.customer?.inn || matchedUser?.inn || '',
                email: customer.email || existing?.customer?.email || resolvedOwnerEmail || '',
                phone: customer.phone || existing?.customer?.phone || matchedUser?.phone || '',
            },
            hardware: {
                hwid: resolvedHwid,
                nodeFingerprint: nodeFingerprint || existing?.hardware?.nodeFingerprint || '',
                hwidBound,
                sku: String(baseSku || existing?.hardware?.sku || PAK_PRODUCT.sku),
                cpu: PAK_PRODUCT.hardware.cpu,
                ramGb: PAK_PRODUCT.hardware.ramGb,
                ssdTb: PAK_PRODUCT.hardware.ssdTb,
                warrantyYears,
                warrantyUntil: existing?.hardware?.warrantyUntil || (issuedAt + warrantyYears * ONE_YEAR_MS),
                warrantyProvider: partner ? partner.companyName : (existing?.hardware?.warrantyProvider || 'Партнёр-интегратор WORK'),
            },
            partner: partner ? {
                partnerId: partner.partnerId,
                companyName: partner.companyName,
                regionCode: partner.regionCode,
                regionName: partner.regionName,
                hardwareWarrantyYears: warrantyYears,
                hardwareWarrantyUntil: issuedAt + warrantyYears * ONE_YEAR_MS,
                addons: {
                    nasBackup: Boolean(partnerAddons.nasBackup ?? existing?.partner?.addons?.nasBackup),
                    inferenceHardware: Boolean(partnerAddons.inferenceHardware ?? existing?.partner?.addons?.inferenceHardware),
                    partnerModelApiUrl: String(partnerAddons.partnerModelApiUrl ?? existing?.partner?.addons?.partnerModelApiUrl ?? ''),
                    techSupportContract: Boolean(partnerAddons.techSupportContract ?? existing?.partner?.addons?.techSupportContract ?? true),
                    agentTrainingSkills: Boolean(partnerAddons.agentTrainingSkills ?? existing?.partner?.addons?.agentTrainingSkills),
                },
            } : (existing?.partner || null),
            baseSeats: Number(baseSeats ?? existing?.baseSeats ?? PAK_PRODUCT.baseSeats),
            ...((unlimited !== undefined || existing?.unlimited !== undefined) ? { unlimited: Boolean(unlimited ?? existing?.unlimited) } : {}),
            issuedManually: Boolean(issuedManually ?? existing?.issuedManually),
            manualIssuedAt: Number(existing?.manualIssuedAt || (issuedManually ? now : 0)),
            perpetualBase: true,
            addonSubscriptions: Array.isArray(existing?.addonSubscriptions) ? existing.addonSubscriptions : [],
            support: {
                tier: existing?.support?.tier || includedSupportTier || PAK_PRODUCT.includedSupportTier || 'enterprise',
                includedUntil: existing?.support?.includedUntil || (issuedAt + ONE_YEAR_MS),
                ticketsUsed: Number(existing?.support?.ticketsUsed || 0),
                bindCode,
            },
            network: {
                serverId: String(serverId || existing?.network?.serverId || '').trim().toUpperCase(),
                publicOrigin: isPublicWorkOrigin(publicOrigin)
                    ? normalizeNetworkOrigin(publicOrigin)
                    : (existing?.network?.publicOrigin || ''),
                nodePublicKey: String(nodePublicKey || existing?.network?.nodePublicKey || '').trim(),
                nodeFingerprint: String(nodeFingerprint || existing?.hardware?.nodeFingerprint || existing?.network?.nodeFingerprint || '').trim().toUpperCase(),
                discoverable: discoverable !== undefined
                    ? Boolean(discoverable)
                    : Boolean(existing?.network?.discoverable),
                lastSeenAt: (publicOrigin || nodeFingerprint || serverId)
                    ? now
                    : Number(existing?.network?.lastSeenAt || 0),
                // Публичный URL (шлюз туннелей): slug и последний применённый статус ведёт licensing.
                tunnelSlug: String(existing?.network?.tunnelSlug || ''),
                tunnelStatus: String(existing?.network?.tunnelStatus || ''),
            },
        };

        const signed = signCertificate(record, this.authorityKeys);
        this.state.licenses[id] = signed;
        this._save();
        return this.getLicenseSummary(id);
    }

    /**
     * Сформировать отдельные подписанные файлы лицензий (.lic.json) для размещения в папке #system локальной системы:
     *  - файл первичной постоянной лицензии (10 вечных пользователей + разрешение агентской системы);
     *  - отдельные файлы для каждой активной временной лицензии (на количество конкурентных пользователей и период).
     */
    buildLicenseFiles(licenseIdOrCode, now = Date.now()) {
        const lic = this.findLicense(licenseIdOrCode);
        if (!lic)
            return [];
        // Отозванная лицензия не получает файлов ни при синхронизации, ни при выдаче.
        if (lic.revoked === true)
            return [];

        const files = [];
        const ownerAccountId = lic.ownerAccountId || '';
        const ownerEmail = (lic.ownerEmail || lic.customer?.email || '').toLowerCase();

        if (lic.baseActivated !== false) {
            const baseFileObj = signLicenseFile({
                fileId: `BASE-${lic.licenseId}`,
                kind: 'base',
                licenseId: lic.licenseId,
                ownerAccountId,
                ownerEmail,
                issuer: lic.issuer || 'work.odant.org',
                issuedAt: lic.issuedAt || now,
                expiresAt: null,
                perpetual: true,
                seats: Number(lic.baseSeats ?? PAK_PRODUCT.baseSeats),
                years: 0,
                tier: String(lic.support?.tier || 'enterprise').toLowerCase(),
                aiAgentsEnabled: true,
                orderId: lic.baseOrderId || '',
                hardware: {
                    hwid: String(lic.hardware?.hwid || ''),
                    nodeFingerprint: String(lic.hardware?.nodeFingerprint || ''),
                    sku: String(lic.baseSku || lic.hardware?.sku || PAK_PRODUCT.sku),
                },
                customer: {
                    name: String(lic.customer?.name || ''),
                    inn: String(lic.customer?.inn || ''),
                    email: String(lic.customer?.email || ''),
                },
            }, this.authorityKeys);

            files.push({
                fileName: `license-base-${lic.licenseId}.lic.json`,
                kind: 'base',
                licenseFile: baseFileObj,
            });
        }

        for (const sub of (lic.addonSubscriptions || [])) {
            if (!sub || sub.status === 'canceled' || sub.status === 'revoked')
                continue;
            const addonFileObj = signLicenseFile({
                fileId: sub.id,
                kind: 'addon',
                licenseId: lic.licenseId,
                ownerAccountId,
                ownerEmail,
                issuer: lic.issuer || 'work.odant.org',
                issuedAt: Number(sub.issuedAt || now),
                expiresAt: Number(sub.expiresAt || 0),
                perpetual: false,
                seats: Number(sub.seats || 0),
                years: Number(sub.years || 1),
                tier: String(sub.tier || 'business').toLowerCase(),
                aiAgentsEnabled: true,
                orderId: String(sub.orderId || ''),
                hardware: {
                    hwid: String(lic.hardware?.hwid || ''),
                    nodeFingerprint: String(lic.hardware?.nodeFingerprint || ''),
                    sku: String(lic.hardware?.sku || PAK_PRODUCT.sku),
                },
                customer: {
                    name: String(lic.customer?.name || ''),
                    inn: String(lic.customer?.inn || ''),
                    email: String(lic.customer?.email || ''),
                },
            }, this.authorityKeys);

            files.push({
                fileName: `license-addon-${sub.id}.lic.json`,
                kind: 'addon',
                licenseFile: addonFileObj,
            });
        }

        return files;
    }

    /**
     * Выдача и привязка лицензии ПАК непосредственно региональным партнёром
     * (партнёр сам закупает оборудование, устанавливает стек, привязывает HWID и даёт 1 год гарантии на железо).
     */
    partnerIssueLicense({
        partnerId,
        hwid = '',
        nodeFingerprint = '',
        customer = {},
        hardwareWarrantyYears = 1,
        partnerAddons = {},
        recordSaleAmountRub = PAK_PRODUCT.basePriceRub,
    } = {}) {
        const p = this.state.partners[partnerId];
        if (!p)
            throw new Error(`Партнёр ${partnerId} не найден`);
        const licSummary = this.issueOrUpdateLicense({
            hwid,
            nodeFingerprint,
            customer,
            partnerId: p.partnerId,
            hardwareWarrantyYears,
            partnerAddons,
            baseActivated: true, // партнёрская выдача — явное решение партнёра после продажи
        });
        p.issuedLicenses ??= [];
        if (!p.issuedLicenses.includes(licSummary.licenseId)) {
            p.issuedLicenses.push(licSummary.licenseId);
        }
        if (Number(recordSaleAmountRub) > 0) {
            this.recordPartnerSale(p.partnerId, Number(recordSaleAmountRub));
        }
        this._save();
        return {
            license: this.getLicenseSummary(licSummary.licenseId),
            partner: this.getPartnerSummary(p.partnerId),
        };
    }

    /**
     * Добавить срочную годовую подписку на дополнительные пользовательские места (после оплаты ЮKassa).
     */
    grantAddonSubscription(licenseId, { tier = 'business', seats = 1, years = 1, orderId = '', paymentId = '' } = {}) {
        let lic = this.state.licenses[licenseId];
        if (!lic) {
            this.issueOrUpdateLicense({ licenseId, baseActivated: false });
            lic = this.state.licenses[licenseId];
        }
        const now = Date.now();
        const tierKey = String(tier || 'business').toLowerCase();
        const tierSpec = SLA_TIERS[tierKey] || SLA_TIERS.business;
        const seatsCount = Math.max(0, Number(seats || 0));
        const yearsCount = Math.max(1, Number(years || 1));

        if (seatsCount > 0) {
            // Ищем, не была ли уже выдана подписка по этому orderId (идемпотентность webhook ЮKassa)
            const already = (lic.addonSubscriptions || []).find(s => orderId && s.orderId === orderId);
            if (!already) {
                lic.addonSubscriptions.push({
                    id: 'SUB-' + crypto.randomBytes(4).toString('hex').toUpperCase(),
                    tier: tierSpec.id,
                    seats: seatsCount,
                    years: yearsCount,
                    issuedAt: now,
                    expiresAt: now + yearsCount * ONE_YEAR_MS,
                    orderId: String(orderId || ''),
                    paymentId: String(paymentId || ''),
                    status: 'active',
                });
            }
        }

        // Повышаем активный уровень поддержки, если докуплен более высокий тариф
        const rank = { start: 1, business: 2, enterprise: 3 };
        if ((rank[tierSpec.id] || 0) > (rank[lic.support?.tier] || 0)) {
            lic.support.tier = tierSpec.id;
        }
        lic.updatedAt = now;
        const signed = signCertificate(lic, this.authorityKeys);
        this.state.licenses[licenseId] = signed;
        this._save();
        return this.getLicenseSummary(licenseId);
    }

    /**
     * Продление поддержки (SKU «N мест × тариф × годы»): добавляет запись в lic.supportRenewals
     * (расширяет квоту обращений и уровень SLA), места при этом не добавляются. Идемпотентно по orderId.
     */
    grantSupportRenewal(licenseId, { tier = 'business', seats = 1, years = 1, orderId = '', paymentId = '' } = {}) {
        let lic = this.state.licenses[licenseId];
        if (!lic) {
            this.issueOrUpdateLicense({ licenseId, baseActivated: false });
            lic = this.state.licenses[licenseId];
        }
        const now = Date.now();
        const tierKey = String(tier || 'business').toLowerCase();
        const tierSpec = SLA_TIERS[tierKey] || SLA_TIERS.business;
        const seatsCount = Math.max(0, Math.floor(Number(seats || 0)));
        const yearsCount = Math.max(1, Math.floor(Number(years || 1)));
        if (seatsCount > 0) {
            if (!Array.isArray(lic.supportRenewals)) lic.supportRenewals = [];
            const already = lic.supportRenewals.find(r => orderId && r.orderId === orderId);
            if (!already) {
                lic.supportRenewals.push({
                    id: 'SUP-' + crypto.randomBytes(4).toString('hex').toUpperCase(),
                    tier: tierSpec.id,
                    seats: seatsCount,
                    years: yearsCount,
                    issuedAt: now,
                    expiresAt: now + yearsCount * ONE_YEAR_MS,
                    orderId: String(orderId || ''),
                    paymentId: String(paymentId || ''),
                    status: 'active',
                });
            }
        }
        // Базовый lic.support.tier не меняем: активный уровень SLA вычисляется в getLicenseSummary /
        // evaluateLicenseState по активным supportRenewals и автоматически понижается после их истечения.
        lic.updatedAt = now;
        this.state.licenses[licenseId] = signCertificate(lic, this.authorityKeys);
        this._save();
        return this.getLicenseSummary(licenseId);
    }

    /**
     * Получить развёрнутую сводку по лицензии (с расчётом активных мест, SLA и квоты обращений).
     */
    getLicenseSummary(licenseIdOrCode, now = Date.now()) {
        const lic = this.findLicense(licenseIdOrCode);
        if (!lic)
            return null;

        const isRevoked = lic.revoked === true;
        const baseActive = !isRevoked && lic.baseActivated !== false;
        const baseSeats = Number(lic.baseSeats ?? PAK_PRODUCT.baseSeats);
        const baseSupportUntil = Number(lic.support?.includedUntil || (lic.issuedAt + ONE_YEAR_MS));
        const baseSupportActive = !isRevoked && baseSupportUntil > now;

        let addonSeats = 0;
        let highestTier = baseSupportActive ? (lic.support?.tier || PAK_PRODUCT.includedSupportTier || 'enterprise') : null;
        let ticketsQuota = baseSupportActive
            ? baseSeats * (SLA_TIERS[lic.support?.tier || PAK_PRODUCT.includedSupportTier || 'enterprise']?.ticketsLimitPerSeatYear || 9999)
            : 0;

        const rank = { start: 1, business: 2, enterprise: 3 };
        const activeAddons = [];

        for (const sub of (isRevoked ? [] : (lic.addonSubscriptions || []))) {
            if (sub.status === 'active' && Number(sub.expiresAt) > now && Number(sub.seats) > 0) {
                const tSpec = SLA_TIERS[sub.tier] || SLA_TIERS.start;
                addonSeats += Number(sub.seats);
                ticketsQuota += Number(sub.seats) * tSpec.ticketsLimitPerSeatYear;
                if (!highestTier || (rank[tSpec.id] || 0) > (rank[highestTier] || 0))
                    highestTier = tSpec.id;
                activeAddons.push({ ...sub, tierName: tSpec.name });
            }
        }

        // Продления поддержки (N мест × тариф × годы): квота обращений и уровень SLA.
        const activeSupportRenewals = [];
        for (const r of (isRevoked ? [] : (lic.supportRenewals || []))) {
            if (r && r.status === 'active' && Number(r.expiresAt) > now && Number(r.seats) > 0) {
                const rSpec = SLA_TIERS[r.tier] || SLA_TIERS.start;
                ticketsQuota += Number(r.seats) * rSpec.ticketsLimitPerSeatYear;
                if (!highestTier || (rank[rSpec.id] || 0) > (rank[highestTier] || 0))
                    highestTier = rSpec.id;
                activeSupportRenewals.push({ ...r, tierName: rSpec.name });
            }
        }

        // Нет активных периодов поддержки — уровень SLA не остаётся завышенным (показываем Start, support.active=false).
        const effectiveTierKey = highestTier || (baseSupportActive ? (lic.support?.tier || PAK_PRODUCT.includedSupportTier) : 'start');
        const effectiveTier = SLA_TIERS[effectiveTierKey] || SLA_TIERS.start;
        if (ticketsQuota === 0)
            ticketsQuota = baseSeats * SLA_TIERS.start.ticketsLimitPerSeatYear;

        const ticketsUsed = Number(lic.support?.ticketsUsed || 0);

        return {
            licenseId: lic.licenseId,
            serverName: lic.serverName || lic.hostname || defaultServerNameFromHwid(lic.hardware?.hwid, lic.licenseId),
            hostname: String(lic.hostname || ''),
            os: String(lic.os || ''),
            issuedAt: lic.issuedAt,
            updatedAt: lic.updatedAt,
            ownerAccountId: lic.ownerAccountId || '',
            ownerEmail: lic.ownerEmail || lic.customer?.email || '',
            hubToken: lic.revoked === true ? '' : (lic.hubToken || ''),
            hubTokenId: lic.hubTokenId || '',
            hubUrl: this._resolveTargetHubUrl(lic.hubUrl),
            hwidBound: Boolean(lic.hardware?.hwidBound),
            serverId: String(lic.network?.serverId || ''),
            tunnelSlug: String(lic.network?.tunnelSlug || ''),
            tunnelStatus: String(lic.network?.tunnelStatus || ''),
            baseActivated: baseActive,
            revoked: isRevoked,
            revokedAt: lic.revokedAt || null,
            revokeReason: lic.revokeReason || '',
            issuedManually: lic.issuedManually === true,
            baseSku: lic.baseSku || PAK_PRODUCT.sku,
            customer: lic.customer,
            hardware: lic.hardware,
            partner: lic.partner || null,
            baseSeats: baseActive ? baseSeats : 0,
            perpetualBase: baseActive,
            aiAgentsEnabled: baseActive,
            addonSeats,
            totalSeats: (baseActive ? baseSeats : 1) + addonSeats,
            baseSupportUntil,
            baseSupportActive,
            activeAddons,
            activeSupportRenewals,
            support: {
                active: baseSupportActive || activeAddons.length > 0 || activeSupportRenewals.length > 0,
                tier: effectiveTier.id,
                tierName: effectiveTier.name,
                reactionMinutes: effectiveTier.reactionMinutes,
                reactionLabel: effectiveTier.reactionLabel,
                scheduleLabel: effectiveTier.scheduleLabel,
                ticketsQuota,
                ticketsUsed,
                ticketsRemaining: Math.max(0, ticketsQuota - ticketsUsed),
                bindCode: lic.support?.bindCode || '',
            },
            certificate: lic,
            licenseFiles: this.buildLicenseFiles(lic.licenseId, now),
        };
    }

    /**
     * Найти лицензию по licenseId, HWID или коду привязки бота (bindCode).
     */
    findLicense(query) {
        const q = String(query || '').trim();
        if (!q)
            return null;
        if (this.state.licenses[q])
            return this.state.licenses[q];
        const upper = q.toUpperCase();
        for (const lic of Object.values(this.state.licenses)) {
            if (
                lic.licenseId.toUpperCase() === upper
                || lic.hardware?.hwid?.toUpperCase() === upper
                || lic.support?.bindCode?.toUpperCase() === upper
            ) {
                return lic;
            }
        }
        return null;
    }

    listLicenses() {
        return Object.keys(this.state.licenses).map(id => this.getLicenseSummary(id));
    }

    /**
     * Проверить, что запрос пришёл от подключённого (лицензированного) клиента WORK.
     * Клиент подтверждает себя либо токеном владельца (owk1...), либо парой licenseId + HWID
     * (и, при наличии, отпечатком узла nodeFingerprint).
     *
     * Возвращает данные сервера, от имени которого разрешено отправлять служебные письма.
     */
    authorizeConnectedClient({ licenseId = '', hwid = '', nodeFingerprint = '', token = '' } = {}, { allowInactive = false, allowUnbound = false } = {}) {
        const cleanToken = String(token || '').trim();
        let lic = null;
        let owner = null;

        if (cleanToken) {
            const parsed = parseOwnerAccessToken(cleanToken);
            if (!verifyOwnerAccessToken(cleanToken, this.authorityKeys.publicKey)) {
                const err = new Error('Подпись токена владельца не прошла криптографическую проверку');
                err.statusCode = 401;
                throw err;
            }
            const { accountId, email, tokenId, secret, licenseId: tokenLicenseId } = parsed.payload;
            owner = Object.values(this.state.users || {}).find(
                u => u.userId === accountId || (email && String(u.email || '').toLowerCase() === String(email).toLowerCase())
            ) || null;
            if (!owner) {
                const err = new Error('Владелец, указанный в токене, не найден на сервере поддержки');
                err.statusCode = 404;
                throw err;
            }
            if (tokenLicenseId && this.state.licenses[tokenLicenseId])
                lic = this.state.licenses[tokenLicenseId];
            if (!lic) {
                lic = Object.values(this.state.licenses).find(
                    l => l && l.hubTokenId === tokenId && (l.ownerAccountId === owner.userId || l.ownerEmail === owner.email)
                ) || null;
            }
            if (!lic && owner.licenseId)
                lic = this.state.licenses[owner.licenseId] || null;
            const matchesServerToken = Boolean(lic?.hubTokenId && lic.hubTokenId === tokenId && lic.hubTokenSecret === secret);
            const matchesOwnerToken = Boolean(owner.hubTokenId && owner.hubTokenId === tokenId && owner.hubTokenSecret === secret);
            if (!matchesServerToken && !matchesOwnerToken) {
                const err = new Error('Токен владельца был отозван или перевыпущен в личном кабинете');
                err.statusCode = 401;
                throw err;
            }
            if (!lic) {
                const err = new Error('К токену владельца не привязана лицензия сервера');
                err.statusCode = 404;
                throw err;
            }
            if (lic.revoked === true) {
                const err = new Error('Лицензия сервера отозвана на сервере поддержки');
                err.statusCode = 403;
                throw err;
            }
        }
        else {
            const cleanHwid = String(hwid || '').trim().toUpperCase();
            // Непривязанный клиент (лицензии ещё нет): код входа разрешён по HWID
            // с отдельным лимитом частоты — иначе вход невозможен до привязки (замкнутый круг).
            if (allowUnbound && !licenseId && cleanHwid) {
                return {
                    licenseId: '',
                    serverName: '',
                    unbound: true,
                    hwid: cleanHwid,
                    customer: {},
                    ownerEmail: '',
                };
            }
            if (!licenseId || !cleanHwid) {
                const err = new Error('Для подключения клиента нужны licenseId и hwid (или токен владельца)');
                err.statusCode = 400;
                throw err;
            }
            lic = this.findLicense(licenseId);
            if (!lic) {
                const err = new Error('Лицензия не найдена');
                err.statusCode = 404;
                throw err;
            }
            if (lic.revoked === true) {
                const err = new Error('Лицензия сервера отозвана на сервере поддержки');
                err.statusCode = 403;
                throw err;
            }
            const boundHwid = String(lic.hardware?.hwid || '').trim().toUpperCase();
            if (boundHwid && boundHwid !== cleanHwid) {
                const err = new Error('HWID не совпадает с привязанным к лицензии оборудованием');
                err.statusCode = 403;
                throw err;
            }
            const cleanFp = String(nodeFingerprint || '').trim();
            const boundFp = String(lic.hardware?.nodeFingerprint || '').trim();
            if (cleanFp && boundFp && cleanFp !== boundFp) {
                const err = new Error('Отпечаток узла не совпадает с привязанным к лицензии');
                err.statusCode = 403;
                throw err;
            }
        }

        const now = Date.now();
        const hasActiveAddon = (lic.addonSubscriptions || []).some(
            sub => sub && sub.status === 'active' && Number(sub.expiresAt) > now
        );
        if (!allowInactive && lic.baseActivated === false && !hasActiveAddon) {
            const err = new Error('Лицензия клиента не активирована');
            err.statusCode = 403;
            throw err;
        }

        return {
            licenseId: lic.licenseId,
            serverName: lic.serverName || 'Сервер WORK',
            customerName: lic.customer?.name || '',
            ownerEmail: lic.ownerEmail || lic.customer?.email || '',
            hwid: lic.hardware?.hwid || '',
        };
    }

    /**
     * Создать заказ на покупку ПАК (5 млн ₽), отдельно базовой постоянной лицензии без железа (4 млн ₽),
     * дополнительных годовых лицензий и прочих товаров/услуг (оплата через ЮKassa или по счёту/договору для юрлиц).
     */
    createOrder({
        licenseId = '',
        serverName = '',
        createNewServer = false,
        hwid = '',
        nodeFingerprint = '',
        includeBasePak = false,
        includeBaseLicenseOnly = false,
        packId = '',
        baseMode = '',
        withHardware = null,
        hardwarePriceRub = null,
        includeInstallation = null,
        customSeats = 0,
        tier = 'business',
        addonSeats = 0,
        years = 1,
        perpetualSeats = 0,
        supportRenewalSeats = 0,
        supportTier = '',
        supportYears = 1,
        extraProductIds = [],
        paymentMethod = 'yookassa',
        customer = {},
        ownerAccountId = '',
        partnerId = '',
        returnUrl = '',
    } = {}) {
        // Ценовая целостность: цена железа и инсталляции берётся ТОЛЬКО из серверного прайса каталога
        // (hardwarePriceRub/includeInstallation из тела запроса клиента игнорируются).
        const quote = calculateOrderQuote({
            includeBasePak,
            includeBaseLicenseOnly,
            packId,
            baseMode,
            withHardware,
            hardwarePriceRub: null,
            includeInstallation: null,
            customSeats,
            tier,
            addonSeats,
            years,
            perpetualSeats,
            supportRenewalSeats,
            supportTier,
            supportYears,
            extraProductIds,
        });
        if (quote.totalAmountRub <= 0)
            throw new Error('Сумма заказа должна быть больше 0 ₽');

        const forceNew = Boolean(createNewServer || String(licenseId).toUpperCase() === 'NEW');
        // Обе ступени поиска: неизвестный licenseId не должен скрывать существующую лицензию по hwid.
        let targetLic = forceNew ? null : (this.findLicense(licenseId) || this.findLicense(hwid));
        if (targetLic?.revoked === true) {
            const err = new Error(`Лицензия ${targetLic.licenseId} отозвана; заказ по ней невозможен`);
            err.statusCode = 409;
            throw err;
        }
        // Вечные места докупаются только к активированной базе (пак активирует базу сам при оплате).
        if (quote.perpetualSeats > 0 && !quote.includeBasePak && !quote.includeBaseLicenseOnly && (!targetLic || targetLic.baseActivated === false)) {
            const err = new Error('Вечные места докупаются к активированной базовой лицензии; сначала оплатите пак');
            err.statusCode = 409;
            throw err;
        }
        if (!targetLic) {
            const existingCount = Object.values(this.state.licenses).filter(
                l => (ownerAccountId && l.ownerAccountId === ownerAccountId)
                    || (customer.email && l.ownerEmail === String(customer.email).toLowerCase())
            ).length;
            targetLic = this.issueOrUpdateLicense({
                licenseId: (!forceNew && licenseId) ? licenseId : undefined,
                serverName: serverName || `Сервер WORK #${existingCount + 1}`,
                // База активируется только оплатой (webhook/подтверждение счёта) или явным выпуском админом:
                // создание заказа не должно выдавать активную базовую лицензию до оплаты.
                baseActivated: false,
                hwid,
                nodeFingerprint,
                customer,
                ownerAccountId,
                ownerEmail: customer.email || '',
            });
        }

        const partner = partnerId ? this.getPartnerSummary(partnerId) : null;
        const partnerDiscountPercent = partner ? partner.discountPercent : 0;
        // Партнёрская скидка — только от стоимости лицензий на конкурентные места (лот пака + годовые лицензии + вечные места);
        // железо, инсталляция, поддержка, продление и услуги в базу скидки не входят (см. calculateOrderQuote.licenseAmountRub).
        const licenseAmountRub = Math.max(0, Number(quote.licenseAmountRub || 0));
        const partnerMarginRub = partner ? Math.round(licenseAmountRub * (partnerDiscountPercent / 100)) : 0;

        const now = Date.now();
        const orderId = 'ORD-' + now.toString(36).toUpperCase() + '-' + crypto.randomBytes(2).toString('hex').toUpperCase();
        const method = String(paymentMethod || 'yookassa').toLowerCase() === 'invoice' ? 'invoice' : 'yookassa';
        const dateTag = new Date(now).toISOString().slice(0, 10).replace(/-/g, '');
        const shortRand = crypto.randomBytes(2).toString('hex').toUpperCase();

        const order = {
            orderId,
            licenseId: targetLic.licenseId,
            ownerAccountId: ownerAccountId || targetLic.ownerAccountId || '',
            partnerId: partner ? partner.partnerId : '',
            partnerDiscountPercent,
            partnerMarginRub,
            includeBasePak: quote.includeBasePak,
            includeBaseLicenseOnly: quote.includeBaseLicenseOnly,
            packId: quote.packId,
            packName: quote.packName,
            packPlatform: quote.packPlatform,
            baseMode: quote.baseMode,
            hardwareAmountRub: quote.hardwareAmountRub,
            installationAmountRub: quote.installationAmountRub,
            basePakPriceRub: quote.basePakPriceRub,
            baseLicenseOnlyPriceRub: quote.baseLicenseOnlyPriceRub,
            baseSeats: quote.baseSeats,
            tier: quote.tier,
            tierName: quote.tierName,
            addonSeats: quote.addonSeats,
            years: quote.years,
            perpetualSeats: quote.perpetualSeats || 0,
            perpetualAmountRub: quote.perpetualAmountRub || 0,
            supportRenewalSeats: quote.supportRenewalSeats || 0,
            supportRenewalYears: quote.supportRenewalYears || 1,
            supportRenewalTier: quote.supportRenewalTier || '',
            supportRenewalAmountRub: quote.supportRenewalAmountRub || 0,
            licenseAmountRub,
            extraProductIds: Array.isArray(extraProductIds) ? extraProductIds : [],
            extraAmountRub: quote.extraAmountRub || 0,
            amountRub: quote.totalAmountRub,
            items: quote.items,
            paymentMethod: method,
            invoiceNumber: method === 'invoice' ? `СЧ-${dateTag}-${shortRand}` : '',
            contractNumber: method === 'invoice' ? `ДОГ-${dateTag}-${shortRand}` : '',
            invoiceUrl: method === 'invoice' ? `/api/orders/${orderId}/invoice` : '',
            customer: {
                name: (customer.name && !String(customer.name).includes('@')) ? customer.name : ((targetLic.customer?.name && !String(targetLic.customer.name).includes('@')) ? targetLic.customer.name : ''),
                inn: customer.inn || targetLic.customer?.inn || '',
                kpp: customer.kpp || targetLic.customer?.kpp || '',
                legalAddress: customer.legalAddress || targetLic.customer?.legalAddress || '',
                signerName: customer.signerName || targetLic.customer?.signerName || '',
                signerPosition: customer.signerPosition || targetLic.customer?.signerPosition || '',
                bankName: customer.bankName || targetLic.customer?.bankName || '',
                bik: customer.bik || targetLic.customer?.bik || '',
                bankAccount: customer.bankAccount || targetLic.customer?.bankAccount || '',
                corrAccount: customer.corrAccount || targetLic.customer?.corrAccount || '',
                email: customer.email || targetLic.customer?.email || 'billing@odant.org',
                phone: customer.phone || targetLic.customer?.phone || '',
            },
            status: method === 'invoice' ? 'awaiting_invoice' : 'pending',
            paymentId: '',
            paymentOrderNumber: '',
            confirmationUrl: method === 'invoice' ? `/api/orders/${orderId}/invoice` : '',
            returnUrl: returnUrl || this.getEffectiveHubUrl(),
            createdAt: now,
            paidAt: null,
        };

        this.state.orders[orderId] = order;
        this._save();
        return order;
    }

    getOrder(orderId) {
        return this.state.orders[orderId] || null;
    }

    findOrderByPaymentId(paymentId) {
        if (!paymentId)
            return null;
        return Object.values(this.state.orders).find(o => o.paymentId === paymentId) || null;
    }

    updateOrder(orderId, patch = {}) {
        const ord = this.state.orders[orderId];
        if (!ord)
            return null;
        Object.assign(ord, patch);
        this._save();
        return ord;
    }

    /**
     * Заказ-подарок: бесплатная выдача лицензии админом фиксируется финансово —
     * номинал, скидка 100% типа «подарок», обязательная причина; amountRub = 0 (денег не получено).
     */
    createGiftOrder({ title = '', nominalAmountRub = 0, reason = '', ownerAccountId = '', ownerEmail = '', licenseId = '', moduleId = '', items = [], issuedBy = '', kind = 'license' } = {}) {
        const cleanReason = String(reason || '').trim();
        if (!cleanReason)
            throw new Error('Укажите причину бесплатной выдачи лицензии');
        const nominal = Math.round(Number(nominalAmountRub) || 0);
        if (!Number.isFinite(nominal) || nominal < 0)
            throw new Error('Некорректный номинал подарка');
        const now = Date.now();
        const orderId = 'GFT-' + now.toString(36).toUpperCase() + '-' + crypto.randomBytes(2).toString('hex').toUpperCase();
        const order = {
            orderId,
            kind: 'gift',
            licenseId: String(licenseId || ''),
            moduleId: String(moduleId || ''),
            ownerAccountId: String(ownerAccountId || ''),
            ownerEmail: String(ownerEmail || '').toLowerCase(),
            title: String(title || 'Подаренная лицензия'),
            items: Array.isArray(items) ? items : [],
            nominalAmountRub: nominal,
            discountPercent: 100,
            discountKind: 'gift',
            amountRub: 0,
            paymentMethod: 'gift',
            reason: cleanReason,
            issuedBy: String(issuedBy || ''),
            status: 'paid',
            paidAt: now,
            createdAt: now,
            ledgerPosted: false,
        };
        this.state.orders[orderId] = order;
        this._save();
        return order;
    }

    /** Отметить, что по заказу-подарку проведена финансовая проводка (billing). */
    markGiftOrderPosted(orderId, entry = null) {
        const ord = this.state.orders[orderId];
        if (!ord)
            return null;
        ord.ledgerPosted = Boolean(entry);
        if (entry)
            ord.ledgerEntryId = String(entry.entryId || '');
        this._save();
        return ord;
    }

    /** Сводка подарков: сумма номиналов за период [from, to] и заказы-подарки. */
    getGiftOrdersSummary({ from = 0, to = 0 } = {}) {
        const fromTs = Number(from) || 0;
        const toTs = Number(to) || 0;
        const gifts = Object.values(this.state.orders || {}).filter(o => o && o.kind === 'gift' && o.status !== 'refunded' && o.status !== 'canceled');
        const inRange = gifts.filter(o => (!fromTs || Number(o.createdAt) >= fromTs) && (!toTs || Number(o.createdAt) <= toTs));
        return {
            count: inRange.length,
            nominalTotalRub: inRange.reduce((s, o) => s + Number(o.nominalAmountRub || 0), 0),
            orders: inRange.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)),
        };
    }

    /**
     * Отметить заказ как оплаченный и выпустить/продлить лицензию.
     */
    completePaidOrder(orderId, { paymentId = '' } = {}) {
        const ord = this.state.orders[orderId];
        if (!ord)
            throw new Error(`Заказ ${orderId} не найден`);
        // Сторно терминально: повторный webhook / return-url / подтверждение счёта не реактивируют заказ.
        if (ord.status === 'refunded')
            return { order: ord, alreadyProcessed: true, refunded: true };
        const paidLic = ord.licenseId ? this.state.licenses[ord.licenseId] : null;
        if (paidLic?.revoked === true) {
            const err = new Error(`Лицензия ${ord.licenseId} отозвана; проведение заказа ${orderId} запрещено`);
            err.statusCode = 409;
            throw err;
        }
        if (ord.status === 'paid') {
            if ((ord.kind === 'franchise_reservation' || ord.kind === 'franchise_installment') && ord.reservationId && this.state.reservations[ord.reservationId]) {
                const resv = this.state.reservations[ord.reservationId];
                return {
                    order: ord,
                    reservation: this.getFranchiseSummary(resv.reservationId),
                    regionQuota: this.getRegionPartnerQuotaStatus(resv.regionCode),
                    alreadyProcessed: true,
                };
            }
            return {
                order: ord,
                license: this.getLicenseSummary(ord.licenseId),
                alreadyProcessed: true,
            };
        }
        ord.status = 'paid';
        ord.paidAt = Date.now();
        if (paymentId)
            ord.paymentId = paymentId;

        if (ord.kind === 'franchise_reservation' && ord.reservationId && this.state.reservations[ord.reservationId]) {
            const resv = this.state.reservations[ord.reservationId];
            resv.depositPaid = true;
            resv.paidAt = ord.paidAt;
            resv.paymentId = ord.paymentId;
            // Фиксируем 12-месячный график погашения остатка ровно от даты оплаты невозвратного залога
            const remainingAfterDeposit = Math.max(0, Number(resv.franchiseFeeRub || 0) - Number(resv.nonRefundableDepositRub || 100_000));
            resv.paymentSchedule = buildFranchisePaymentSchedule({
                remainingRub: remainingAfterDeposit,
                startMs: ord.paidAt,
                existingSchedule: resv.paymentSchedule || [],
            });
            resv.paidInstallmentsRub = (resv.paymentSchedule || [])
                .filter(it => it.status === 'paid')
                .reduce((s, it) => s + Number(it.amountRub || 0), 0);
            resv.totalPaidRub = Number(resv.nonRefundableDepositRub || 100_000) + resv.paidInstallmentsRub;
            resv.remainingFranchiseFeeRub = Math.max(0, Number(resv.franchiseFeeRub || 0) - resv.totalPaidRub);
            resv.status = resv.remainingFranchiseFeeRub <= 0 ? 'paid_in_full' : 'deposit_paid';
            // Автоматически активируем партнёра-франчайзера сразу после поступления невозвратного залога
            const partner = this._activatePartnerFromReservation(resv, { now: ord.paidAt });
            this._save();
            return {
                order: ord,
                reservation: this.getFranchiseSummary(resv.reservationId),
                partner,
                regionQuota: this.getRegionPartnerQuotaStatus(resv.regionCode),
                alreadyProcessed: false,
            };
        }

        if (ord.kind === 'franchise_installment' && ord.reservationId && this.state.reservations[ord.reservationId]) {
            const resv = this.state.reservations[ord.reservationId];
            if (!Array.isArray(resv.paymentSchedule) || !resv.paymentSchedule.length) {
                const rem = Math.max(0, Number(resv.franchiseFeeRub || 0) - Number(resv.nonRefundableDepositRub || 100_000));
                resv.paymentSchedule = buildFranchisePaymentSchedule({
                    remainingRub: rem,
                    startMs: resv.paidAt || resv.createdAt || ord.paidAt,
                });
            }
            const targetMonths = Array.isArray(ord.installmentMonths) && ord.installmentMonths.length
                ? new Set(ord.installmentMonths.map(Number))
                : null;
            for (const inst of resv.paymentSchedule) {
                if (inst.status === 'paid') continue;
                if (ord.earlyPayoff || (targetMonths && targetMonths.has(Number(inst.monthNumber)))) {
                    inst.status = 'paid';
                    inst.paidAt = ord.paidAt;
                    inst.orderId = ord.orderId;
                    inst.paymentId = ord.paymentId || '';
                }
            }
            resv.paidInstallmentsRub = resv.paymentSchedule
                .filter(it => it.status === 'paid')
                .reduce((s, it) => s + Number(it.amountRub || 0), 0);
            resv.totalPaidRub = (resv.depositPaid ? Number(resv.nonRefundableDepositRub || 100_000) : 0) + resv.paidInstallmentsRub;
            resv.remainingFranchiseFeeRub = Math.max(0, Number(resv.franchiseFeeRub || 0) - resv.totalPaidRub);
            if (resv.remainingFranchiseFeeRub <= 0) {
                resv.status = 'paid_in_full';
            }
            const partner = this._activatePartnerFromReservation(resv, { now: ord.paidAt, restoreSuspended: true });
            this._save();
            return {
                order: ord,
                reservation: this.getFranchiseSummary(resv.reservationId),
                partner,
                regionQuota: this.getRegionPartnerQuotaStatus(resv.regionCode),
                alreadyProcessed: false,
            };
        }

        // Пак (с железом или лицензия без железа) — активируем базовую постоянную лицензию на лот вечных мест пака.
        if (ord.includeBasePak || ord.includeBaseLicenseOnly) {
            const rawLic = this.state.licenses[ord.licenseId];
            if (rawLic) {
                const pack = getPackById(ord.packId || 'business');
                const packSeats = Math.max(1, Number(ord.baseSeats || pack.seats || PAK_PRODUCT.baseSeats));
                rawLic.baseActivated = true;
                rawLic.baseSeats = packSeats;
                rawLic.perpetualBase = true;
                rawLic.baseSku = ord.includeBasePak ? pack.sku : (pack.licenseSku || BASE_LICENSE_PRODUCT.sku);
                rawLic.baseOrderId = ord.orderId;
                if (ord.ownerAccountId) rawLic.ownerAccountId = ord.ownerAccountId;
                if (ord.customer?.email) rawLic.ownerEmail = String(ord.customer.email).toLowerCase();
                this.state.licenses[ord.licenseId] = signCertificate(rawLic, this.authorityKeys);
            }
        }
        // Доп. вечные места сверх лота пака — увеличивают вечные места лицензии.
        if (Number(ord.perpetualSeats || 0) > 0) {
            const rawLicPerp = this.state.licenses[ord.licenseId];
            if (rawLicPerp) {
                rawLicPerp.baseSeats = Number(rawLicPerp.baseSeats || 0) + Number(ord.perpetualSeats);
                this.state.licenses[ord.licenseId] = signCertificate(rawLicPerp, this.authorityKeys);
            }
        }

        let license = this.grantAddonSubscription(ord.licenseId, {
            tier: ord.tier,
            seats: ord.addonSeats,
            years: ord.years,
            orderId: ord.orderId,
            paymentId: ord.paymentId,
        });
        // Продление поддержки (N мест × тариф × годы) — отдельный SKU без добавления мест.
        if (Number(ord.supportRenewalSeats || 0) > 0) {
            license = this.grantSupportRenewal(ord.licenseId, {
                tier: ord.supportRenewalTier || ord.tier || 'business',
                seats: ord.supportRenewalSeats,
                years: ord.supportRenewalYears || 1,
                orderId: ord.orderId,
                paymentId: ord.paymentId,
            });
        }
        let partner = null;
        if (ord.partnerId && this.state.partners[ord.partnerId]) {
            // В годовой объём партнёра (порог скидки 50 млн) идёт только стоимость лицензий на места.
            // Fallback на ord.amountRub — только для ранее созданных заказов без поля licenseAmountRub (миграция).
            partner = this.recordPartnerSale(ord.partnerId, Number(ord.licenseAmountRub ?? ord.amountRub ?? 0));
        }
        this._save();
        return { order: ord, license, partner, alreadyProcessed: false };
    }

    /**
     * Подтвердить оплату заказа по договору (счёту) для юридических лиц (безналичный расчёт).
     */
    confirmInvoicePayment(orderId, { paymentOrderNumber = '', paidAt = Date.now(), comment = '' } = {}) {
        const ord = this.state.orders[orderId];
        if (!ord)
            throw new Error(`Заказ ${orderId} не найден`);
        ord.paymentOrderNumber = String(paymentOrderNumber || ord.invoiceNumber || `ПП-${orderId}`).trim();
        if (comment)
            ord.invoiceComment = String(comment).trim();
        if (paidAt)
            ord.invoiceConfirmedAt = Number(paidAt) || Date.now();
        return this.completePaidOrder(orderId, { paymentId: ord.paymentOrderNumber });
    }

    /**
     * Сформировать печатную форму Счёта-договора на оплату для юридических лиц.
     */
    renderOrderInvoiceHtml(orderId) {
        const ord = this.state.orders[orderId];
        if (!ord)
            return null;
        const dateStr = new Date(ord.createdAt || Date.now()).toLocaleDateString('ru-RU');
        const c = ord.customer || {};
        const legal = this.getLegalSettings();
        const vendorTitle = legal.companyName || VENDOR_CONTACTS.company || 'ООО «БИС»';
        const vendorAddr = legal.address || VENDOR_CONTACTS.address;
        const vendorPhone = legal.phone || VENDOR_CONTACTS.phones.join(', ');
        const custName = (c.name && !String(c.name).includes('@')) ? c.name : 'Организация (не указана)';
        const rowsHtml = (ord.items || []).map((it, idx) => `
            <tr>
                <td style="text-align:center;">${idx + 1}</td>
                <td>${it.title}</td>
                <td style="text-align:center;font-weight:700;">${it.quantity}</td>
                <td style="text-align:right;">${Number(it.unitPriceRub || 0).toLocaleString('ru-RU')} ₽</td>
                <td style="text-align:right;font-weight:700;">${Number(it.totalRub || 0).toLocaleString('ru-RU')} ₽</td>
            </tr>
        `).join('');

        return `<!DOCTYPE html>
<html lang="ru">
<head>
    <meta charset="utf-8">
    <title>Счёт-договор № ${ord.invoiceNumber || ord.orderId} от ${dateStr}</title>
    <style>
        body { font-family: Arial, sans-serif; color: #111827; max-width: 880px; margin: 20px auto; padding: 20px; line-height: 1.45; }
        h1 { font-size: 20px; margin: 0 0 4px; }
        table { width: 100%; border-collapse: collapse; margin: 16px 0; font-size: 13px; }
        th, td { border: 1px solid #cbd5e1; padding: 8px 10px; }
        th { background: #f1f5f9; text-align: left; }
        .meta { background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 14px 16px; font-size: 13px; }
        .status { display: inline-block; padding: 5px 12px; border-radius: 999px; font-size: 12px; font-weight: 700; background: ${ord.status === 'paid' ? '#dcfce7' : '#fef3c7'}; color: ${ord.status === 'paid' ? '#166534' : '#92400e'}; }
        .toolbar { display: flex; justify-content: space-between; align-items: center; background: #0f172a; color: #f8fafc; padding: 10px 16px; border-radius: 10px; margin-bottom: 18px; }
        .toolbar button { background: #2563eb; color: #fff; border: none; border-radius: 6px; padding: 8px 14px; font-size: 13px; font-weight: 700; cursor: pointer; }
        .toolbar button.sec { background: #334155; margin-left: 8px; }
        .sig-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 24px; margin-top: 28px; font-size: 13px; }
        .sig-box { border-top: 1px solid #cbd5e1; padding-top: 10px; }
        @media print { .no-print { display: none !important; } body { margin: 0; padding: 10px; } }
    </style>
</head>
<body>
    <div class="toolbar no-print">
        <div style="font-size:13.5px;font-weight:700;">Счёт-договор № ${ord.invoiceNumber || ord.orderId} · ODANT-WORK</div>
        <div>
            <button type="button" onclick="window.print()">Печать / Сохранить в PDF</button>
            <button type="button" class="sec" onclick="window.close()">Закрыть вкладку</button>
        </div>
    </div>
    <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:16px;">
        <div>
            <h1>Счёт-договор № ${ord.invoiceNumber || ord.orderId} от ${dateStr}</h1>
            <div style="font-size:13px;color:#475569;">Договор № ${ord.contractNumber || ord.orderId} · Заказ № ${ord.orderId} · Сервер: ${ord.licenseId || '—'}</div>
        </div>
        <span class="status">${ord.status === 'paid' ? 'ОПЛАЧЕН' : 'ОЖИДАЕТ ОПЛАТЫ ПО СЧЁТУ'}</span>
    </div>
    <div class="meta" style="margin-top:14px;">
        <div><strong>Поставщик (Лицензиар):</strong> ${vendorTitle}${legal.inn ? `, ИНН: ${legal.inn}` : ''}${legal.ogrn ? `, ОГРН: ${legal.ogrn}` : ''}, адрес: ${vendorAddr}, тел.: ${vendorPhone}</div>
        <div style="margin-top:8px;">
            <strong>Покупатель (Лицензиат):</strong> ${custName}, ИНН: ${c.inn || '—'}${c.kpp ? ', КПП: ' + c.kpp : ''}
            ${c.legalAddress ? `<br><strong>Юридический адрес:</strong> ${c.legalAddress}` : ''}
            ${c.bankName || c.bankAccount ? `<br><strong>Банковские реквизиты:</strong> р/с ${c.bankAccount || '—'} в ${c.bankName || '—'}${c.bik ? ', БИК ' + c.bik : ''}${c.corrAccount ? ', к/с ' + c.corrAccount : ''}` : ''}
            ${c.signerName ? `<br><strong>Уполномоченное лицо:</strong> ${c.signerPosition ? c.signerPosition + ' ' : ''}${c.signerName}` : ''}
            <br><strong>Контакты:</strong> Email: ${c.email || '—'}${c.phone ? ', тел.: ' + c.phone : ''}
        </div>
    </div>
    <table>
        <thead>
            <tr>
                <th style="width:40px;">№</th>
                <th>Наименование лицензии / программно-аппаратного комплекса / услуги</th>
                <th style="width:85px;text-align:center;">Кол-во мест / шт.</th>
                <th style="width:130px;text-align:right;">Цена за ед.</th>
                <th style="width:140px;text-align:right;">Сумма</th>
            </tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
        <tfoot>
            <tr>
                <td colspan="4" style="text-align:right;font-weight:700;">ИТОГО К ОПЛАТЕ (НДС не облагается на основании пп. 26 п. 2 ст. 149 НК РФ / УСН):</td>
                <td style="text-align:right;font-weight:800;font-size:15px;">${Number(ord.amountRub || 0).toLocaleString('ru-RU')} ₽</td>
            </tr>
        </tfoot>
    </table>
    <p style="font-size:12.5px;color:#475569;">
        1. Оплата настоящего счёта-договора означает акцепт Лицензиатом условий Публичного договора-оферты ODANT-WORK (${PUBLIC_OFERTA.version}).<br>
        2. В назначении платежа обязательно укажите: «Оплата по счёту-договору № ${ord.invoiceNumber || ord.orderId} от ${dateStr} за лицензии ODANT-WORK (заказ ${ord.orderId}). Без НДС».<br>
        3. После зачисления средств файлы лицензий (<code>.lic.json</code>) автоматически активируются в Личном кабинете (${c.email || ''}) для сервера <code>${ord.licenseId || ''}</code>.
    </p>
    <div class="sig-grid">
        <div class="sig-box">
            <strong>От Поставщика (Лицензиара):</strong><br>
            ${vendorTitle}<br><br>
            ______________________ / ${legal.authorName || 'Руководитель'} /
        </div>
        <div class="sig-box">
            <strong>От Покупателя (Лицензиата):</strong><br>
            ${custName}<br><br>
            ______________________ / ${c.signerName || 'Руководитель'} /
        </div>
    </div>
</body>
</html>`;
    }

    /**
     * Отменить неоплаченный заказ (при отмене резерва франшизы также освобождает региональную квоту).
     */
    cancelOrder(orderId) {
        const ord = this.state.orders[orderId];
        if (!ord)
            throw new Error(`Заказ ${orderId} не найден`);
        if (ord.status === 'paid')
            throw new Error(`Заказ ${orderId} уже оплачен и не может быть отменён без возврата`);
        if (ord.status === 'refunded')
            throw new Error(`Заказ ${orderId} сторнирован; отмена недоступна`);
        ord.status = 'canceled';
        ord.canceledAt = Date.now();
        let regionQuota = null;
        if (ord.kind === 'franchise_reservation' && ord.reservationId && this.state.reservations[ord.reservationId]) {
            const resv = this.state.reservations[ord.reservationId];
            if (!resv.convertedToPartnerId) {
                resv.status = 'canceled';
                resv.canceledAt = ord.canceledAt;
            }
            regionQuota = this.getRegionPartnerQuotaStatus(resv.regionCode);
        }
        this._save();
        return { ok: true, orderId: ord.orderId, order: ord, regionQuota };
    }

    /**
     * Отозвать лицензию сервера (решение BOSS сервера поддержки).
     * Отзыв подписывается в сертификате, база деактивируется, выдача файлов прекращается.
     * Токен не гасится: по нему клиент при следующей синхронизации получает подписанный отзыв
     * (пустой список файлов + сертификат с флагом revoked) и переходит в «Солопренер».
     * Отзыв самого токена — отдельная операция revokeHubToken.
     */
    revokeLicense(licenseId, { reason = '' } = {}) {
        const lic = this.findLicense(licenseId);
        if (!lic)
            throw new Error(`Лицензия ${licenseId} не найдена`);
        if (lic.revoked === true)
            return { ok: true, license: this.getLicenseSummary(lic.licenseId), alreadyRevoked: true };
        lic.revoked = true;
        lic.revokedAt = Date.now();
        lic.revokeReason = String(reason || '');
        lic.baseActivated = false;
        for (const sub of (lic.addonSubscriptions || [])) {
            if (sub && sub.status !== 'revoked' && sub.status !== 'canceled') {
                sub.status = 'revoked';
                sub.revokedAt = lic.revokedAt;
            }
        }
        if (lic.network)
            lic.network.discoverable = false;
        this.state.licenses[lic.licenseId] = signCertificate(lic, this.authorityKeys);
        this._save();
        return { ok: true, license: this.getLicenseSummary(lic.licenseId) };
    }

    /**
     * Отозвать токен привязки сервера без отзыва лицензии: старый токен перестаёт проходить проверку,
     * владелец может получить новый в ЛК или администратор перевыпускает его.
     */
    revokeHubToken(licenseId) {
        const lic = this.findLicense(licenseId);
        if (!lic)
            throw new Error(`Лицензия ${licenseId} не найдена`);
        const oldTokenId = lic.hubTokenId || '';
        lic.hubToken = '';
        lic.hubTokenId = '';
        lic.hubTokenSecret = '';
        if (oldTokenId) {
            for (const u of Object.values(this.state.users || {})) {
                if (u.hubTokenId === oldTokenId) {
                    u.hubToken = '';
                    u.hubTokenId = '';
                    u.hubTokenSecret = '';
                }
            }
        }
        this.state.licenses[lic.licenseId] = signCertificate(lic, this.authorityKeys);
        this._save();
        return { ok: true, license: this.getLicenseSummary(lic.licenseId) };
    }

    /**
     * Сторно оплаченного заказа (канон: исправление — сторно): откат активации базы и доп. подписок,
     * сторно продажи партнёра. Денежный возврат выполняется через кабинет ЮKassa (API возврата — этап биллинга).
     */
    reversePaidOrder(orderId, { reason = '' } = {}) {
        const ord = this.state.orders[orderId];
        if (!ord)
            throw new Error(`Заказ ${orderId} не найден`);
        if (ord.kind === 'franchise_reservation' || ord.kind === 'franchise_installment')
            throw new Error('Сторно франшизных заказов выполняется в разделе франшиз (отдельный этап)');
        if (ord.kind === 'wallet_topup')
            throw new Error('Сторно пополнения кошелька требует симметричного списания и выполняется в биллинге (этап 3)');
        if (ord.kind === 'gift')
            throw new Error('Заказ-подарок не сторнируется: для отзыва подаренной лицензии используйте отзыв лицензии (support_revoke_license)');
        if (ord.refundedAt)
            return { ok: true, order: ord, alreadyProcessed: true };
        if (ord.status !== 'paid')
            throw new Error(`Сторно доступно только для оплаченных заказов (текущий статус: ${ord.status})`);
        const now = Date.now();
        const lic = ord.licenseId ? this.state.licenses[ord.licenseId] : null;
        if (lic) {
            for (const sub of (lic.addonSubscriptions || [])) {
                if (sub && sub.orderId === ord.orderId && sub.status !== 'revoked') {
                    sub.status = 'revoked';
                    sub.revokedAt = now;
                }
            }
            if (lic.baseOrderId === ord.orderId) {
                lic.baseActivated = false;
                lic.baseOrderId = '';
            }
            this.state.licenses[lic.licenseId] = signCertificate(lic, this.authorityKeys);
        }
        if (ord.partnerId && this.state.partners[ord.partnerId])
            this.reversePartnerSale(ord.partnerId, ord.amountRub);
        ord.status = 'refunded';
        ord.refundedAt = now;
        ord.refundReason = String(reason || '');
        this._save();
        return { ok: true, order: ord, license: lic ? this.getLicenseSummary(lic.licenseId) : null };
    }

    /** Сторно продажи партнёра (симметрично recordPartnerSale). */
    reversePartnerSale(partnerId, saleAmountRub = 0) {
        const p = this.state.partners[partnerId];
        if (!p)
            throw new Error(`Партнёр ${partnerId} не найден`);
        const removed = Math.max(0, Number(saleAmountRub || 0));
        const newSales = Math.max(0, Number(p.annualSalesRub || 0) - removed);
        const discountInfo = calculatePartnerDiscount(newSales);
        p.annualSalesRub = discountInfo.annualSalesRub;
        p.discountPercent = discountInfo.discountPercent;
        p.statusLevel = discountInfo.statusLevel;
        p.updatedAt = Date.now();
        this._save();
        return this.getPartnerSummary(partnerId);
    }

    /**
     * Привязать чат мессенджера (MAX, Telegram, VK) к лицензии ПАК.
     */
    bindBotChat({ channel, chatId, userName = '', codeOrLicenseId }) {
        const lic = this.findLicense(codeOrLicenseId);
        if (!lic)
            throw new Error('Лицензия или код привязки не найден. Проверьте код в разделе «Лицензия ПАК» вашего сервера WORK.');
        const key = `${String(channel).toLowerCase()}:${String(chatId)}`;
        this.state.botBindings[key] = {
            channel: String(channel).toLowerCase(),
            chatId: String(chatId),
            userName: String(userName || ''),
            licenseId: lic.licenseId,
            boundAt: Date.now(),
        };
        this._save();
        return this.getLicenseSummary(lic.licenseId);
    }

    getBoundLicenseForChat(channel, chatId) {
        const key = `${String(channel).toLowerCase()}:${String(chatId)}`;
        const binding = this.state.botBindings[key];
        if (!binding?.licenseId)
            return null;
        return this.getLicenseSummary(binding.licenseId);
    }

    getBindingsForLicense(licenseId) {
        return Object.values(this.state.botBindings).filter(b => b.licenseId === licenseId);
    }

    /**
     * Создать обращение (тикет) в техподдержку из MAX, Telegram, VK или веб-панели
     * с автоматическим контролем квоты обращений и SLA времени реакции по тарифу (Start / Business / Enterprise).
     */
    createSupportTicket({
        licenseId,
        channel = 'telegram',
        chatId = '',
        userName = 'Клиент',
        text = '',
    }) {
        const summary = this.getLicenseSummary(licenseId);
        if (!summary)
            throw new Error('Лицензия ПАК не найдена');

        if (summary.support.ticketsRemaining <= 0) {
            throw new Error(
                `Исчерпан годовой лимит обращений по тарифу ${summary.support.tierName} `
                + `(${summary.support.ticketsUsed}/${summary.support.ticketsQuota}). `
                + `Для увеличения лимита и ускорения реакции перейдите на тариф Business или Enterprise на ${this.getEffectiveHubUrl()}`
            );
        }

        const rawLic = this.state.licenses[summary.licenseId];
        rawLic.support.ticketsUsed = Number(rawLic.support?.ticketsUsed || 0) + 1;

        const now = Date.now();
        const reactionMinutes = summary.support.reactionMinutes;
        const slaDeadlineAt = now + reactionMinutes * 60_000;
        const ticketId = 'TCK-' + Object.keys(this.state.tickets).length.toString().padStart(4, '0') + '-' + crypto.randomBytes(2).toString('hex').toUpperCase();

        const ticket = {
            ticketId,
            licenseId: summary.licenseId,
            customerName: summary.customer?.name || 'Клиент ПАК WORK',
            channel: String(channel).toLowerCase(),
            chatId: String(chatId),
            userName: String(userName),
            tier: summary.support.tier,
            tierName: summary.support.tierName,
            reactionMinutes,
            reactionLabel: summary.support.reactionLabel,
            slaDeadlineAt,
            status: 'open',
            createdAt: now,
            firstReplyAt: null,
            slaMet: null,
            messages: [
                {
                    from: 'client',
                    author: userName,
                    text: String(text || '').trim(),
                    time: now,
                },
            ],
        };

        this.state.tickets[ticketId] = ticket;
        this._save();
        return {
            ticket,
            license: this.getLicenseSummary(summary.licenseId),
        };
    }

    /**
     * Сохранить прикреплённые медиафайлы (скриншот/видео) обращения на диск.
     */
    _saveTicketAttachments(ticketId, attachments = []) {
        const saved = [];
        if (!Array.isArray(attachments) || !attachments.length)
            return saved;
        const dir = path.join(this.ticketMediaDir, String(ticketId).replace(/[^a-zA-Z0-9_-]/g, '_'));
        fs.mkdirSync(dir, { recursive: true });
        for (let i = 0; i < Math.min(attachments.length, 6); i++) {
            const att = attachments[i];
            if (!att || typeof att !== 'object') continue;
            const rawB64 = String(att.dataBase64 || '');
            if (!rawB64) continue;
            const b64Payload = rawB64.includes(',') ? rawB64.split(',').pop() : rawB64;
            const buf = Buffer.from(b64Payload, 'base64');
            if (!buf.length || buf.length > 22 * 1024 * 1024)
                continue;
            const mime = String(att.mime || 'application/octet-stream').toLowerCase();
            if (!mime.startsWith('image/') && !mime.startsWith('video/'))
                continue;
            const ext = mime.includes('png') ? '.png'
                : mime.includes('jpeg') || mime.includes('jpg') ? '.jpg'
                : mime.includes('webp') ? '.webp'
                : mime.includes('webm') ? '.webm'
                : mime.includes('mp4') ? '.mp4'
                : '.bin';
            const fileId = `${Date.now()}-${i}-${crypto.randomBytes(3).toString('hex')}${ext}`;
            fs.writeFileSync(path.join(dir, fileId), buf);
            saved.push({
                id: fileId,
                name: String(att.name || fileId).slice(0, 120),
                mime,
                kind: mime.startsWith('video/') ? 'video' : 'image',
                size: buf.length,
                url: `/api/support/media/${encodeURIComponent(ticketId)}/${encodeURIComponent(fileId)}`,
            });
        }
        return saved;
    }

    getTicketMediaFile(ticketId, fileName) {
        const safeTicket = String(ticketId || '').replace(/[^a-zA-Z0-9_-]/g, '_');
        const safeFile = path.basename(String(fileName || ''));
        if (!safeTicket || !safeFile)
            return null;
        const full = path.join(this.ticketMediaDir, safeTicket, safeFile);
        if (!fs.existsSync(full))
            return null;
        const ext = path.extname(safeFile).toLowerCase();
        const mime = ext === '.png' ? 'image/png'
            : (ext === '.jpg' || ext === '.jpeg') ? 'image/jpeg'
            : ext === '.webp' ? 'image/webp'
            : ext === '.webm' ? 'video/webm'
            : ext === '.mp4' ? 'video/mp4'
            : 'application/octet-stream';
        return { fullPath: full, mime };
    }

    /**
     * Создать обращение в поддержку напрямую из интерфейса WORK (с поддержкой привязанной лицензии и гостевых/пробных серверов).
     */
    createWorkSupportTicket({
        ownerToken = '',
        licenseId = '',
        serverId = '',
        serverName = '',
        customerName = '',
        userId = '',
        userName = 'Пользователь WORK',
        userEmail = '',
        text = '',
        techContext = null,
        attachments = [],
    } = {}) {
        let resolvedOwnerId = '';
        let resolvedLicId = '';
        let summary = null;

        if (ownerToken) {
            const parsedTok = verifyOwnerToken(ownerToken, this.authorityKeys.publicKey);
            if (parsedTok?.ownerAccountId)
                resolvedOwnerId = parsedTok.ownerAccountId;
        }
        if (licenseId && this.state.licenses[licenseId]) {
            summary = this.getLicenseSummary(licenseId);
            resolvedLicId = summary?.licenseId || '';
        }
        else if (resolvedOwnerId) {
            const ownerLic = Object.values(this.state.licenses || {}).find(
                l => l && l.ownerAccountId === resolvedOwnerId
            );
            if (ownerLic) {
                summary = this.getLicenseSummary(ownerLic.licenseId);
                resolvedLicId = summary?.licenseId || '';
            }
        }

        const now = Date.now();
        let tier = 'trial';
        let tierName = 'Пробное обращение';
        let reactionMinutes = 240;
        let reactionLabel = 'до 4 часов';
        let resolvedCustomerName = String(customerName || '').trim() || 'Сервер WORK';

        if (summary) {
            resolvedOwnerId = resolvedOwnerId || summary.ownerAccountId || '';
            resolvedCustomerName = summary.customer?.name || resolvedCustomerName;
            tier = summary.support.tier;
            tierName = summary.support.tierName;
            reactionMinutes = summary.support.reactionMinutes;
            reactionLabel = summary.support.reactionLabel;
            const rawLic = this.state.licenses[summary.licenseId];
            if (rawLic?.support)
                rawLic.support.ticketsUsed = Number(rawLic.support?.ticketsUsed || 0) + 1;
        }

        // Ищем закреплённого сотрудника поддержки у клиента
        let assignedSupportId = '';
        let assignedSupportName = '';
        const ownerUser = resolvedOwnerId
            ? Object.values(this.state.users || {}).find(u => u.userId === resolvedOwnerId)
            : null;
        const supIds = Array.isArray(ownerUser?.assignedSupportIds) && ownerUser.assignedSupportIds.length
            ? ownerUser.assignedSupportIds
            : (Array.isArray(this.state.licenses[resolvedLicId]?.assignedSupportIds) ? this.state.licenses[resolvedLicId].assignedSupportIds : []);
        if (supIds.length) {
            const supUser = Object.values(this.state.users || {}).find(u => u.userId === supIds[0]);
            if (supUser) {
                assignedSupportId = supUser.userId;
                assignedSupportName = supUser.name || supUser.email;
            }
        }

        const ticketId = 'TCK-' + Object.keys(this.state.tickets).length.toString().padStart(4, '0') + '-' + crypto.randomBytes(2).toString('hex').toUpperCase();
        const ticketAccessKey = 'tck_' + crypto.randomBytes(20).toString('hex');
        const savedAttachments = this._saveTicketAttachments(ticketId, attachments);
        const slaDeadlineAt = now + reactionMinutes * 60_000;

        const ticket = {
            ticketId,
            ticketAccessKey,
            licenseId: resolvedLicId,
            ownerAccountId: resolvedOwnerId,
            serverId: String(serverId || ''),
            serverName: String(serverName || ''),
            customerName: resolvedCustomerName,
            channel: 'work',
            chatId: String(serverId || resolvedLicId || 'work'),
            userId: String(userId || ''),
            userName: String(userName || 'Пользователь WORK'),
            userEmail: String(userEmail || ''),
            tier,
            tierName,
            reactionMinutes,
            reactionLabel,
            slaDeadlineAt,
            status: 'open',
            assignedSupportId,
            assignedSupportName,
            techContext: techContext && typeof techContext === 'object' ? techContext : null,
            attachments: savedAttachments,
            createdAt: now,
            firstReplyAt: null,
            slaMet: null,
            messages: [
                {
                    from: 'client',
                    author: String(userName || 'Пользователь WORK'),
                    text: String(text || '').trim(),
                    attachments: savedAttachments,
                    time: now,
                },
            ],
        };

        this.state.tickets[ticketId] = ticket;
        this._save();
        return {
            ticket: this._sanitizeTicketForClient(ticket, { includeAccessKey: true }),
            license: resolvedLicId ? this.getLicenseSummary(resolvedLicId) : null,
        };
    }

    _sanitizeTicketForClient(ticket, { includeAccessKey = false } = {}) {
        if (!ticket) return null;
        const copy = structuredClone(ticket);
        if (!includeAccessKey)
            delete copy.ticketAccessKey;
        return copy;
    }

    verifyTicketAccessKey(ticketId, accessKey) {
        const t = this.state.tickets[ticketId];
        if (!t || !accessKey)
            return null;
        if (t.ticketAccessKey && t.ticketAccessKey === String(accessKey).trim())
            return t;
        return null;
    }

    canStaffAccessTicket(staff, ticket) {
        if (!staff?.authenticated || !ticket)
            return false;
        if (staff.role === 'ADMIN')
            return true;
        if (staff.role !== 'SUPPORT')
            return false;
        if (ticket.assignedSupportId === staff.userId)
            return true;
        if (!ticket.assignedSupportId)
            return true; // общая очередь нераспределённых обращений
        const owner = ticket.ownerAccountId
            ? Object.values(this.state.users || {}).find(u => u.userId === ticket.ownerAccountId)
            : null;
        if (owner && Array.isArray(owner.assignedSupportIds) && owner.assignedSupportIds.includes(staff.userId))
            return true;
        return false;
    }

    listTicketsForStaff(staff) {
        const all = Object.values(this.state.tickets).sort((a, b) => b.createdAt - a.createdAt);
        const visible = staff?.role === 'ADMIN'
            ? all
            : all.filter(t => this.canStaffAccessTicket(staff, t));
        return visible.map(t => this._sanitizeTicketForClient(t, { includeAccessKey: false }));
    }

    listClientsForStaff(staff) {
        const users = Object.values(this.state.users || {});
        if (staff?.role === 'ADMIN')
            return users.map(u => {
                const f = this._formatUserResponse(u);
                delete f.sessionKey;
                return f;
            });
        if (staff?.role !== 'SUPPORT')
            return [];
        const visibleUsers = users.filter(u =>
            Array.isArray(u.assignedSupportIds) && u.assignedSupportIds.includes(staff.userId)
        );
        return visibleUsers.map(u => {
            const f = this._formatUserResponse(u);
            delete f.sessionKey;
            delete f.hubToken;
            return f;
        });
    }

    /**
     * Взять тикет на контроль (перевести в статус in_progress, назначить ответственного инженера).
     */
    takeTicketInWork(ticketId, { engineerId = '', engineerName = 'Инженер поддержки ODANT' } = {}) {
        const t = this.state.tickets[ticketId];
        if (!t)
            throw new Error(`Тикет ${ticketId} не найден`);
        const now = Date.now();
        if (!t.firstReplyAt) {
            t.firstReplyAt = now;
            t.slaMet = now <= t.slaDeadlineAt;
        }
        if (t.status !== 'closed')
            t.status = 'in_progress';
        if (engineerId)
            t.assignedSupportId = String(engineerId);
        t.assignedSupportName = String(engineerName || t.assignedSupportName || 'Инженер поддержки ODANT');
        t.takenAt = now;
        this._save();
        return this._sanitizeTicketForClient(t);
    }

    /**
     * Переназначить ответственного сотрудника поддержки на тикет (доступно ADMIN).
     */
    assignTicketSupport(ticketId, supportUserId = '') {
        const t = this.state.tickets[ticketId];
        if (!t)
            throw new Error(`Тикет ${ticketId} не найден`);
        if (!supportUserId) {
            t.assignedSupportId = '';
            t.assignedSupportName = '';
        }
        else {
            const sup = Object.values(this.state.users || {}).find(u => u.userId === supportUserId);
            if (!sup)
                throw new Error('Сотрудник поддержки не найден');
            t.assignedSupportId = sup.userId;
            t.assignedSupportName = sup.name || sup.email;
        }
        this._save();
        return this._sanitizeTicketForClient(t);
    }

    /**
     * Добавить ответное сообщение клиента в существующий тикет (из WORK).
     */
    addClientTicketMessage(ticketId, { author = 'Пользователь WORK', userId = '', text = '', attachments = [] } = {}) {
        const t = this.state.tickets[ticketId];
        if (!t)
            throw new Error(`Тикет ${ticketId} не найден`);
        const now = Date.now();
        const savedAttachments = this._saveTicketAttachments(ticketId, attachments);
        const msg = {
            from: 'client',
            author: String(author || t.userName || 'Клиент'),
            userId: String(userId || ''),
            text: String(text || '').trim(),
            ...(savedAttachments.length ? { attachments: savedAttachments } : {}),
            time: now,
        };
        t.messages.push(msg);
        if (t.status === 'answered' || t.status === 'closed')
            t.status = t.assignedSupportId ? 'in_progress' : 'open';
        this._save();
        return this._sanitizeTicketForClient(t);
    }

    /**
     * Ответить на тикет от лица инженера поддержки (и зафиксировать выполнение SLA времени реакции).
     */
    replyToTicket(ticketId, { engineerId = '', engineerName = 'Инженер поддержки ODANT', text = '' } = {}) {
        const t = this.state.tickets[ticketId];
        if (!t)
            throw new Error(`Тикет ${ticketId} не найден`);
        const now = Date.now();
        if (!t.firstReplyAt) {
            t.firstReplyAt = now;
            t.slaMet = now <= t.slaDeadlineAt;
        }
        t.status = 'answered';
        if (engineerId && !t.assignedSupportId) {
            t.assignedSupportId = String(engineerId);
            t.assignedSupportName = String(engineerName || '');
        }
        t.messages.push({
            from: 'support',
            author: engineerName,
            text: String(text || '').trim(),
            time: now,
        });
        this._save();
        return this._sanitizeTicketForClient(t);
    }

    closeTicket(ticketId) {
        const t = this.state.tickets[ticketId];
        if (!t)
            throw new Error(`Тикет ${ticketId} не найден`);
        t.status = 'closed';
        t.closedAt = Date.now();
        this._save();
        return this._sanitizeTicketForClient(t);
    }

    listTickets({ licenseId = '' } = {}) {
        const all = Object.values(this.state.tickets)
            .sort((a, b) => b.createdAt - a.createdAt)
            .map(t => this._sanitizeTicketForClient(t));
        if (licenseId)
            return all.filter(t => t.licenseId === licenseId);
        return all;
    }

    _findUser(sessionKeyOrEmail = '') {
        const key = String(sessionKeyOrEmail || '').trim();
        if (!key || this.revokedSessions.has(key))
            return null;
        let found = Object.values(this.state.users || {}).find(
            u => u.sessionKey === key || u.email === key.toLowerCase() || u.userId === key
        ) || null;
        if (found)
            return found;

        // Если контейнер перезапускался, проверяем криптографическую подпись бессрочного токена сессии wks_1...
        const verifiedPayload = verifySessionToken(key, this.authorityKeys.publicKey);
        if (verifiedPayload?.email) {
            const cleanEmail = String(verifiedPayload.email).toLowerCase();
            let user = this.state.users[cleanEmail];
            if (!user) {
                this.registerOrLoginUser({
                    email: cleanEmail,
                    name: verifiedPayload.name || '',
                    companyName: verifiedPayload.companyName || '',
                    inn: verifiedPayload.inn || '',
                    ofertaAccepted: true,
                });
                user = this.state.users[cleanEmail];
            }
            if (user) {
                if (verifiedPayload.isAdmin) {
                    user.isAdmin = true;
                    user.role = 'ADMIN';
                }
                user.sessionKey = key;
                try { this._save(); } catch { /* ignore */ }
                return user;
            }
        }
        return null;
    }

    /**
     * 1.1 Реестр серверов (устройств) пользователя: каждый сервер со своим токеном (owk1...) и своими лицензиями.
     */
    listUserServers(userOrKey, now = Date.now()) {
        const user = typeof userOrKey === 'object' ? userOrKey : this._findUser(userOrKey);
        if (!user)
            return [];
        const userEmail = String(user.email || '').toLowerCase();
        const serverLics = Object.values(this.state.licenses || {})
            .filter(lic => lic && (
                (user.userId && lic.ownerAccountId === user.userId)
                || (user.licenseId && lic.licenseId === user.licenseId)
                || (userEmail && String(lic.ownerEmail || lic.customer?.email || '').toLowerCase() === userEmail)
            ))
            .sort((a, b) => (a.issuedAt || 0) - (b.issuedAt || 0));

        let hubMigrated = false;
        const result = serverLics.map((lic, idx) => {
            const targetHubUrl = this._resolveTargetHubUrl(lic.hubUrl);
            if (lic.revoked !== true && (lic.hubUrl !== targetHubUrl || this._tokenNeedsResign(lic.hubToken, targetHubUrl))) {
                const tokData = createOwnerAccessToken({
                    hubUrl: targetHubUrl,
                    accountId: lic.ownerAccountId || user.userId || ('USR-' + lic.licenseId),
                    email: lic.ownerEmail || user.email || '',
                    licenseId: lic.licenseId,
                    serverName: lic.serverName || lic.hostname || defaultServerNameFromHwid(lic.hardware?.hwid, lic.licenseId),
                    tokenId: lic.hubTokenId || '',
                    secret: lic.hubTokenSecret || '',
                    issuedAt: lic.issuedAt || Date.now(),
                }, this.authorityKeys);
                lic.hubToken = tokData.token;
                lic.hubTokenId = tokData.payload.tokenId;
                lic.hubTokenSecret = tokData.payload.secret;
                lic.hubUrl = tokData.payload.hubUrl;
                hubMigrated = true;
            }
            const summary = this.getLicenseSummary(lic.licenseId, now);
            const serverOrders = Object.values(this.state.orders || {})
                .filter(o => o.status !== 'canceled'
                    && o.licenseId === lic.licenseId
                    && o.kind !== 'franchise_reservation'
                    && o.kind !== 'franchise_installment'
                )
                .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
            return {
                ...summary,
                serverName: lic.serverName || lic.hostname || defaultServerNameFromHwid(lic.hardware?.hwid, lic.licenseId),
                hubUrl: lic.hubUrl || targetHubUrl,
                hubToken: lic.revoked === true ? '' : (lic.hubToken || user.hubToken || ''),
                hubTokenId: lic.revoked === true ? '' : (lic.hubTokenId || user.hubTokenId || ''),
                orders: serverOrders,
            };
        });
        if (hubMigrated) {
            try { this._save(); } catch { /* ignore */ }
        }
        return result;
    }

    /**
     * Добавить новый лицензируемый сервер (устройство) WORK в Личном кабинете со своим токеном привязки.
     */
    createUserServer(sessionKeyOrEmail = '', {
        serverName = '',
        hwid = '',
        hubUrl = '',
        nodeFingerprint = '',
        nodePublicKey = '',
        hostname = '',
        os = '',
    } = {}) {
        const user = this._findUser(sessionKeyOrEmail);
        if (!user)
            throw new Error('Войдите в Личный кабинет, чтобы добавить сервер');
        const shortHwid = String(hwid || '').split('-').pop().slice(-4);
        const cleanName = String(serverName || '').trim() || String(hostname || '').trim() || (shortHwid ? `Сервер ${shortHwid}` : 'Сервер');
        const summary = this.issueOrUpdateLicense({
            serverName: cleanName,
            hostname: String(hostname || '').trim(),
            os: String(os || '').trim(),
            hwid: hwid || '',
            nodeFingerprint: nodeFingerprint || undefined,
            nodePublicKey: nodePublicKey || undefined,
            baseActivated: false,
            ownerAccountId: user.userId,
            ownerEmail: user.email,
            hubUrl: hubUrl || this._resolveTargetHubUrl(user.hubUrl),
            customer: {
                name: (user.companyName && !String(user.companyName).includes('@')) ? user.companyName : '',
                inn: user.inn || '',
                kpp: user.kpp || '',
                legalAddress: user.legalAddress || '',
                email: user.email,
                phone: user.phone || '',
            },
        });
        if (!user.licenseId) {
            user.licenseId = summary.licenseId;
        }
        this._save();
        return {
            ok: true,
            server: this.getLicenseSummary(summary.licenseId),
            user: this._formatUserResponse(user),
        };
    }

    /**
     * Идемпотентно найти сервер пользователя по HWID или автоматически зарегистрировать новый,
     * сразу привязанный к этому HWID (модель «1 сервер = 1 HWID» при переходе в ЛК со своего сервера WORK).
     */
    ensureUserServerByHwid(sessionKeyOrEmail = '', {
        hwid = '',
        serverName = '',
        hubUrl = '',
        nodeFingerprint = '',
        nodePublicKey = '',
        hostname = '',
        os = '',
    } = {}) {
        const user = this._findUser(sessionKeyOrEmail);
        if (!user)
            throw new Error('Войдите в Личный кабинет, чтобы зарегистрировать сервер');
        const cleanHwid = String(hwid || '').trim();
        if (!cleanHwid)
            throw new Error('Не указан HWID сервера');
        const cleanUpper = cleanHwid.toUpperCase();
        const existingServers = this.listUserServers(user);
        const matched = existingServers.find(s => String(s.hardware?.hwid || s.hwid || '').trim().toUpperCase() === cleanUpper);
        if (matched) {
            const lic = this.state.licenses[matched.licenseId];
            if (lic?.revoked === true) {
                const err = new Error(`Сервер ${matched.licenseId} отозван; привязка недоступна`);
                err.statusCode = 409;
                throw err;
            }
            let changed = false;
            if (lic && lic.hardware && !lic.hardware.hwidBound) {
                lic.hardware.hwidBound = true;
                changed = true;
            }
            // Имя устройства и ОС обновляются при повторной регистрации/привязке (старые «Сервер WORK» получают понятное имя).
            if (lic && (String(serverName || '').trim() || String(hostname || '').trim() || String(os || '').trim())) {
                if (String(serverName || '').trim() && lic.serverName !== String(serverName).trim()) {
                    lic.serverName = String(serverName).trim();
                    changed = true;
                }
                if (String(hostname || '').trim() && lic.hostname !== String(hostname).trim()) {
                    lic.hostname = String(hostname).trim();
                    changed = true;
                }
                if (String(os || '').trim() && lic.os !== String(os).trim()) {
                    lic.os = String(os).trim();
                    changed = true;
                }
            }
            if (changed)
                this._save();
            return {
                ok: true,
                created: false,
                server: this.getLicenseSummary(matched.licenseId),
                user: this._formatUserResponse(user),
            };
        }
        const res = this.createUserServer(sessionKeyOrEmail, {
            serverName,
            hwid: cleanHwid,
            hubUrl: hubUrl || this._resolveTargetHubUrl(user.hubUrl),
            nodeFingerprint,
            nodePublicKey,
            hostname,
            os,
        });
        return { ...res, created: true };
    }

    /**
     * Проверка допустимости привязки сервера по e-mail+HWID БЕЗ побочных эффектов:
     * аккаунт существует, HWID не принадлежит чужой лицензии, лицензия не отозвана.
     * Используется до гашения кода привязки, чтобы ошибки валидации не сжигали код.
     */
    precheckUserServerBinding(email = '', hwid = '') {
        const cleanEmail = String(email || '').trim().toLowerCase();
        const user = Object.values(this.state.users || {}).find(u => String(u.email || '').toLowerCase() === cleanEmail);
        if (!user) {
            const err = new Error('Аккаунт с таким e-mail не найден в личном кабинете портала');
            err.statusCode = 404;
            throw err;
        }
        const cleanHwid = String(hwid || '').trim();
        if (!cleanHwid) {
            const err = new Error('Не указан HWID сервера');
            err.statusCode = 400;
            throw err;
        }
        const existing = this.findLicense(cleanHwid);
        if (existing) {
            const own = (existing.ownerAccountId && existing.ownerAccountId === user.userId)
                || String(existing.ownerEmail || existing.customer?.email || '').toLowerCase() === cleanEmail;
            if (!own) {
                const err = new Error('HWID уже привязан к лицензии другого владельца');
                err.statusCode = 409;
                throw err;
            }
            if (existing.revoked === true) {
                const err = new Error(`Лицензия ${existing.licenseId} отозвана; привязка недоступна`);
                err.statusCode = 409;
                throw err;
            }
        }
        return { ok: true, userId: user.userId };
    }

    /**
     * Переименовать сервер (устройство) в реестре серверов пользователя.
     */
    renameUserServer(sessionKeyOrEmail = '', { licenseId = '', serverName = '' } = {}) {
        const user = this._findUser(sessionKeyOrEmail);
        const lic = this.state.licenses[licenseId];
        if (!lic)
            throw new Error(`Сервер ${licenseId} не найден`);
        if (user && !user.isAdmin && lic.ownerAccountId && lic.ownerAccountId !== user.userId)
            throw new Error('Нет прав на изменение этого сервера');
        if (lic.revoked === true) {
            const err = new Error(`Сервер ${licenseId} отозван; переименование недоступно`);
            err.statusCode = 409;
            throw err;
        }
        const cleanName = String(serverName || '').trim();
        if (!cleanName)
            throw new Error('Укажите название сервера');
        lic.serverName = cleanName;
        lic.updatedAt = Date.now();
        this.state.licenses[licenseId] = signCertificate(lic, this.authorityKeys);
        this._save();
        return {
            ok: true,
            server: this.getLicenseSummary(licenseId),
            user: user ? this._formatUserResponse(user) : null,
        };
    }

    /**
     * Удалить неактивированный сервер из реестра серверов пользователя (если на нём нет оплаченных лицензий).
     */
    deleteUserServer(sessionKeyOrEmail = '', { licenseId = '' } = {}) {
        const user = this._findUser(sessionKeyOrEmail);
        const lic = this.state.licenses[licenseId];
        if (!lic)
            throw new Error(`Сервер ${licenseId} не найден`);
        if (user && !user.isAdmin && lic.ownerAccountId && lic.ownerAccountId !== user.userId)
            throw new Error('Нет прав на удаление этого сервера');
        const hasPaidAddons = Array.isArray(lic.addonSubscriptions) && lic.addonSubscriptions.some(s => s.status === 'active');
        if (lic.baseActivated || hasPaidAddons)
            throw new Error('Нельзя удалить сервер с активированной платной лицензией');
        // Отменяем неоплаченные заказы этого сервера (сторно-историю не затираем)
        for (const ord of Object.values(this.state.orders || {})) {
            if (ord.licenseId === licenseId && ord.status !== 'paid' && ord.status !== 'refunded') {
                ord.status = 'canceled';
                ord.canceledAt = Date.now();
            }
        }
        delete this.state.licenses[licenseId];
        if (user && user.licenseId === licenseId) {
            const remaining = this.listUserServers(user);
            user.licenseId = remaining[0]?.licenseId || '';
        }
        this._save();
        return {
            ok: true,
            deletedLicenseId: licenseId,
            user: user ? this._formatUserResponse(user) : null,
        };
    }

    /**
     * Сбросить привязку оборудования (HWID / nodeFingerprint) у сервера (действие администратора при замене железа).
     */
    resetServerHwid(licenseId = '') {
        const lic = this.state.licenses[licenseId];
        if (!lic)
            throw new Error(`Сервер ${licenseId} не найден`);
        lic.hardware = {
            ...lic.hardware,
            hwid: 'PAK-' + crypto.randomBytes(6).toString('hex').toUpperCase(),
            nodeFingerprint: '',
            hwidBound: false,
        };
        lic.updatedAt = Date.now();
        this.state.licenses[licenseId] = signCertificate(lic, this.authorityKeys);
        this._save();
        return this.getLicenseSummary(licenseId);
    }

    /**
     * Административное управление сервером и лицензией из /admin (активация/отзыв базовой лицензии, переименование, сброс HWID).
     */
    adminManageServer({
        licenseId = '',
        serverName = undefined,
        baseActivated = undefined,
        baseSku = '',
        resetHwid = false,
        addonSeats = 0,
        addonTier = 'business',
        addonYears = 1,
    } = {}) {
        const lic = this.state.licenses[licenseId];
        if (!lic)
            throw new Error(`Сервер ${licenseId} не найден`);
        if (lic.revoked === true) {
            const err = new Error(`Сервер ${licenseId} отозван; управление недоступно. Выпустите новую лицензию.`);
            err.statusCode = 409;
            throw err;
        }
        if (serverName !== undefined && String(serverName).trim()) {
            lic.serverName = String(serverName).trim();
        }
        if (baseActivated !== undefined) {
            lic.baseActivated = Boolean(baseActivated);
            if (lic.baseActivated) {
                lic.baseSeats = PAK_PRODUCT.baseSeats;
                lic.perpetualBase = true;
                if (baseSku) lic.baseSku = baseSku;
            }
        }
        if (resetHwid) {
            lic.hardware = {
                ...lic.hardware,
                hwid: 'PAK-' + crypto.randomBytes(6).toString('hex').toUpperCase(),
                nodeFingerprint: '',
                hwidBound: false,
            };
        }
        lic.updatedAt = Date.now();
        this.state.licenses[licenseId] = signCertificate(lic, this.authorityKeys);
        if (Number(addonSeats) > 0) {
            return this.grantAddonSubscription(licenseId, {
                tier: addonTier,
                seats: Number(addonSeats),
                years: Number(addonYears) || 1,
                orderId: 'ADM-' + Date.now().toString(36).toUpperCase(),
            });
        }
        this._save();
        return this.getLicenseSummary(licenseId);
    }

    _formatUserResponse(user) {
        if (!user)
            return null;
        this._expireStaleReservations();
        const now = Date.now();
        const userEmail = String(user.email || '').toLowerCase();
        const userOrders = Object.values(this.state.orders || {})
            .filter(o => o.status !== 'canceled' && (
                (user.userId && o.ownerAccountId === user.userId)
                || (user.licenseId && o.licenseId === user.licenseId)
                || (userEmail && String(o.customer?.email || '').toLowerCase() === userEmail)
            ))
            .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
        const userFranchises = this.listUserFranchises(user, now);
        const userServers = this.listUserServers(user, now);
        const cleanCompany = (user.companyName && !String(user.companyName).includes('@')) ? user.companyName : '';
        const normRole = user.isAdmin ? 'ADMIN' : ((user.isSupport || user.role === 'SUPPORT') ? 'SUPPORT' : 'CLIENT');
        return {
            userId: user.userId,
            email: user.email,
            isAdmin: Boolean(user.isAdmin),
            isSupport: normRole === 'SUPPORT',
            role: normRole,
            assignedSupportIds: Array.isArray(user.assignedSupportIds) ? user.assignedSupportIds : [],
            authProvider: user.authProvider || 'email',
            name: user.name,
            position: user.position || '',
            companyName: cleanCompany,
            inn: user.inn || '',
            kpp: user.kpp || '',
            legalAddress: user.legalAddress || '',
            signerName: user.signerName || '',
            signerPosition: user.signerPosition || user.position || '',
            bankName: user.bankName || '',
            bik: user.bik || '',
            bankAccount: user.bankAccount || '',
            corrAccount: user.corrAccount || '',
            phone: user.phone || '',
            licenseId: user.licenseId,
            sessionKey: user.sessionKey,
            hubToken: user.hubToken || '',
            hubTokenId: user.hubTokenId || '',
            hubUrl: this._resolveTargetHubUrl(user.hubUrl),
            ofertaAccepted: Boolean(user.ofertaAccepted),
            ofertaAcceptedAt: user.ofertaAcceptedAt || null,
            ofertaVersion: user.ofertaVersion || '',
            ofertaSignerName: user.ofertaSignerName || '',
            ofertaSignatureId: user.ofertaSignatureId || '',
            createdAt: user.createdAt,
            lastLoginAt: user.lastLoginAt,
            license: this.getLicenseSummary(user.licenseId, now),
            servers: userServers,
            franchises: userFranchises,
            orders: userOrders,
            reservations: userFranchises,
            tickets: this.listTicketsForCabinet(user),
        };
    }

    /**
     * Обновить и сохранить реквизиты организации (юридического лица / ИП) в профиле Личного кабинета.
     */
    updateUserProfile(sessionKeyOrEmail = '', {
        companyName = undefined,
        inn = undefined,
        kpp = undefined,
        legalAddress = undefined,
        signerName = undefined,
        signerPosition = undefined,
        bankName = undefined,
        bik = undefined,
        bankAccount = undefined,
        corrAccount = undefined,
        phone = undefined,
    } = {}) {
        const user = this._findUser(sessionKeyOrEmail);
        if (!user)
            throw new Error('Пользователь не найден. Пожалуйста, войдите в Личный кабинет.');
        if (companyName !== undefined) {
            const c = String(companyName || '').trim();
            user.companyName = c.includes('@') ? '' : c;
        }
        if (inn !== undefined) user.inn = String(inn || '').trim();
        if (kpp !== undefined) user.kpp = String(kpp || '').trim();
        if (legalAddress !== undefined) user.legalAddress = String(legalAddress || '').trim();
        if (signerName !== undefined) user.signerName = String(signerName || '').trim();
        if (signerPosition !== undefined) {
            user.signerPosition = String(signerPosition || '').trim();
            user.position = user.signerPosition;
        }
        if (bankName !== undefined) user.bankName = String(bankName || '').trim();
        if (bik !== undefined) user.bik = String(bik || '').trim();
        if (bankAccount !== undefined) user.bankAccount = String(bankAccount || '').trim();
        if (corrAccount !== undefined) user.corrAccount = String(corrAccount || '').trim();
        if (phone !== undefined) user.phone = String(phone || '').trim();

        // Синхронизируем реквизиты со всеми серверами и неоплаченными заказами этого клиента
        for (const lic of Object.values(this.state.licenses || {})) {
            if (!lic) continue;
            if (lic.ownerAccountId === user.userId || String(lic.ownerEmail || '').toLowerCase() === user.email) {
                lic.customer = lic.customer || {};
                if (user.companyName) lic.customer.name = user.companyName;
                if (user.inn) lic.customer.inn = user.inn;
                if (user.kpp !== undefined) lic.customer.kpp = user.kpp;
                if (user.legalAddress !== undefined) lic.customer.legalAddress = user.legalAddress;
                if (user.phone !== undefined) lic.customer.phone = user.phone;
                this.state.licenses[lic.licenseId] = signCertificate(lic, this.authorityKeys);
            }
        }
        for (const ord of Object.values(this.state.orders || {})) {
            if (!ord || ord.status === 'paid') continue;
            if (ord.ownerAccountId === user.userId || String(ord.customer?.email || '').toLowerCase() === user.email) {
                ord.customer = ord.customer || {};
                if (user.companyName) ord.customer.name = user.companyName;
                if (user.inn) ord.customer.inn = user.inn;
                if (user.kpp !== undefined) ord.customer.kpp = user.kpp;
                if (user.legalAddress !== undefined) ord.customer.legalAddress = user.legalAddress;
                if (user.signerName !== undefined) ord.customer.signerName = user.signerName;
                if (user.signerPosition !== undefined) ord.customer.signerPosition = user.signerPosition;
                if (user.bankName !== undefined) ord.customer.bankName = user.bankName;
                if (user.bik !== undefined) ord.customer.bik = user.bik;
                if (user.bankAccount !== undefined) ord.customer.bankAccount = user.bankAccount;
                if (user.corrAccount !== undefined) ord.customer.corrAccount = user.corrAccount;
                if (user.phone !== undefined) ord.customer.phone = user.phone;
            }
        }

        // Обновляем подписанный токен сессии с новыми реквизитами
        user.sessionKey = createSessionToken({
            userId: user.userId,
            email: user.email,
            name: user.name,
            companyName: user.companyName,
            inn: user.inn,
            isAdmin: Boolean(user.isAdmin),
            issuedAt: Date.now(),
        }, this.authorityKeys);

        this._save();
        return this._formatUserResponse(user);
    }

    /**
     * Зарегистрировать или авторизовать пользователя личного кабинета ODANT-WORK
     * (по email, через OAuth или через мессенджеры Telegram / MAX / VK).
     * Акцепт договора-оферты фиксируется по факту регистрации (ofertaAccepted = true по умолчанию).
     */
    registerOrLoginUser({
        email = '',
        provider = 'email',
        providerAccount = '',
        name = '',
        position = '',
        companyName = '',
        inn = '',
        phone = '',
        licenseId = '',
        ofertaAccepted = true,
        hubUrl = '',
    } = {}) {
        const cleanProvider = String(provider || 'email').trim().toLowerCase();
        let cleanEmail = String(email || '').trim().toLowerCase();
        if (!cleanEmail && providerAccount) {
            const safeAcc = String(providerAccount).trim().toLowerCase().replace(/[^a-z0-9._+-]/g, '') || 'user';
            cleanEmail = safeAcc.includes('@') ? safeAcc : `${safeAcc}@${cleanProvider}.id.odant.org`;
        }
        if (!cleanEmail || !cleanEmail.includes('@'))
            throw new Error('Укажите корректный email или войдите через мессенджер / OAuth');

        let user = this.state.users[cleanEmail];
        const now = Date.now();
        const userId = user?.userId || ('USR-' + crypto.createHash('sha256').update(cleanEmail).digest('hex').slice(0, 10).toUpperCase());

        if (!user) {
            const safeCompany = (companyName && !String(companyName).includes('@')) ? String(companyName).trim() : '';
            let lic = licenseId ? this.findLicense(licenseId) : null;
            if (!lic) {
                const summary = this.issueOrUpdateLicense({
                    ownerAccountId: userId,
                    ownerEmail: cleanEmail,
                    baseActivated: false,
                    customer: {
                        name: safeCompany,
                        inn: inn || '',
                        email: cleanEmail,
                        phone: phone || '',
                    },
                });
                lic = summary.certificate;
            }
            const tokData = createOwnerAccessToken({
                hubUrl: hubUrl || this.getEffectiveHubUrl(),
                accountId: userId,
                email: cleanEmail,
                issuedAt: now,
            }, this.authorityKeys);

            user = {
                userId,
                email: cleanEmail,
                authProvider: cleanProvider,
                name: String(name || safeCompany || cleanEmail || '').trim(),
                position: String(position || '').trim(),
                companyName: safeCompany,
                inn: String(inn || '').trim(),
                kpp: '',
                legalAddress: '',
                signerName: '',
                signerPosition: String(position || '').trim(),
                bankName: '',
                bik: '',
                bankAccount: '',
                corrAccount: '',
                phone: String(phone || '').trim(),
                licenseId: lic.licenseId,
                sessionKey: 'wks_' + crypto.randomBytes(16).toString('hex'),
                hubToken: tokData.token,
                hubTokenId: tokData.payload.tokenId,
                hubTokenSecret: tokData.payload.secret,
                hubUrl: tokData.payload.hubUrl,
                ofertaAccepted: false,
                ofertaAcceptedAt: null,
                ofertaVersion: '',
                ofertaSignerName: '',
                ofertaSignatureId: '',
                createdAt: now,
                lastLoginAt: now,
            };
            this.state.users[cleanEmail] = user;
        }
        else {
            user.lastLoginAt = now;
            if (cleanProvider && cleanProvider !== 'email') user.authProvider = cleanProvider;
            if (name) user.name = String(name).trim();
            if (position) user.position = String(position).trim();
            if (companyName) user.companyName = String(companyName).trim();
            if (inn) user.inn = String(inn).trim();
            if (phone) user.phone = String(phone).trim();
            if (licenseId && this.findLicense(licenseId)) {
                user.licenseId = this.findLicense(licenseId).licenseId;
            }
            if (!user.hubToken && this.state.licenses[user.licenseId]?.revoked !== true) {
                const tokData = createOwnerAccessToken({
                    hubUrl: hubUrl || this._resolveTargetHubUrl(user.hubUrl),
                    accountId: user.userId,
                    email: user.email,
                    issuedAt: now,
                }, this.authorityKeys);
                user.hubToken = tokData.token;
                user.hubTokenId = tokData.payload.tokenId;
                user.hubTokenSecret = tokData.payload.secret;
                user.hubUrl = tokData.payload.hubUrl;
            }
        }

        const isFirstAdmin = !Object.values(this.state.users || {}).some(u => u.isAdmin);
        if (isFirstAdmin) {
            user.isAdmin = true;
            user.role = 'ADMIN';
        }

        // Выпускаем криптографически подписанный бессрочный токен сессии (wks_1...), устойчивый к перезапускам сервера
        user.sessionKey = createSessionToken({
            userId: user.userId,
            email: user.email,
            name: user.name,
            companyName: user.companyName,
            inn: user.inn,
            isAdmin: Boolean(user.isAdmin),
            issuedAt: now,
        }, this.authorityKeys);

        if (ofertaAccepted !== false && !user.ofertaAccepted) {
            user.ofertaAccepted = true;
            user.ofertaAcceptedAt = now;
            user.ofertaVersion = PUBLIC_OFERTA.version;
            user.ofertaSignerName = String(name || user.name || user.companyName || user.email).trim();
            user.ofertaSignatureId = 'PEP-' + crypto.randomBytes(4).toString('hex').toUpperCase();
        }

        // Синхронизируем реквизиты клиента и привязку аккаунта владельца с лицензией
        if (user.licenseId && this.state.licenses[user.licenseId]) {
            const rawLic = this.state.licenses[user.licenseId];
            rawLic.ownerAccountId = user.userId;
            rawLic.ownerEmail = user.email;
            if (user.companyName) rawLic.customer.name = user.companyName;
            if (user.inn) rawLic.customer.inn = user.inn;
            if (user.email) rawLic.customer.email = user.email;
            if (user.phone) rawLic.customer.phone = user.phone;
            this.state.licenses[user.licenseId] = signCertificate(rawLic, this.authorityKeys);
        }

        this._save();
        return this._formatUserResponse(user);
    }

    /**
     * Гарантировать минимальный клиентский профиль для вошедшего пользователя WORK
     * (по email / hubAccountId) при первом входе в «Личный кабинет» — без выпуска лицензии
     * и токенов. Существующий профиль возвращается как есть; кошелёк work-wallet
     * для нового аккаунта открывается автоматически с нулевым балансом.
     */
    ensureClientAccount({
        email = '',
        hubAccountId = '',
        name = '',
        companyName = '',
        inn = '',
        phone = '',
        hubUrl = '',
    } = {}) {
        const cleanEmail = String(email || '').trim().toLowerCase();
        const cleanAcc = String(hubAccountId || '').trim();
        if (!cleanEmail && !cleanAcc)
            return null;
        let user = cleanEmail ? (this.state.users?.[cleanEmail] || null) : null;
        if (!user && cleanAcc)
            user = Object.values(this.state.users || {}).find(u => String(u?.userId || '') === cleanAcc) || null;
        if (user)
            return user;
        const userId = cleanAcc || ('USR-' + crypto.createHash('sha256').update(cleanEmail).digest('hex').slice(0, 10).toUpperCase());
        const storeEmail = cleanEmail || `${userId.toLowerCase()}@hub.odant.org`;
        const safeCompany = (companyName && !String(companyName).includes('@')) ? String(companyName).trim() : '';
        const now = Date.now();
        user = {
            userId,
            email: storeEmail,
            authProvider: 'work',
            name: String(name || safeCompany || cleanEmail || userId).trim(),
            position: '',
            companyName: safeCompany,
            inn: String(inn || '').trim(),
            kpp: '',
            legalAddress: '',
            signerName: '',
            signerPosition: '',
            bankName: '',
            bik: '',
            bankAccount: '',
            corrAccount: '',
            phone: String(phone || '').trim(),
            licenseId: '',
            sessionKey: '',
            hubToken: '',
            hubTokenId: '',
            hubTokenSecret: '',
            hubUrl: String(hubUrl || this.getEffectiveHubUrl()).replace(/\/+$/, ''),
            ofertaAccepted: false,
            ofertaAcceptedAt: null,
            ofertaVersion: '',
            ofertaSignerName: '',
            ofertaSignatureId: '',
            isAdmin: false,
            role: 'CLIENT',
            createdAt: now,
            lastLoginAt: now,
        };
        this.state.users[storeEmail] = user;
        this._save();
        return user;
    }

    /**
     * Сгенерировать (или перевыпустить) токен привязки сервера (или владельца) в личном кабинете (содержит URL сервера поддержки и ID сервера).
     */
    generateUserHubToken(sessionKeyOrEmail = '', { licenseId = '', hubUrl = '' } = {}) {
        const user = this._findUser(sessionKeyOrEmail);
        if (!user)
            throw new Error('Аккаунт владельца не найден в личном кабинете');

        const targetLicId = String(licenseId || user.licenseId || '').trim();
        const targetLic = targetLicId ? this.state.licenses[targetLicId] : null;
        if (targetLic?.revoked === true) {
            const err = new Error(`Лицензия ${targetLic.licenseId} отозвана; перевыпуск токена запрещён`);
            err.statusCode = 409;
            throw err;
        }
        const resolvedHubUrl = String(hubUrl || this._resolveTargetHubUrl(targetLic?.hubUrl || user.hubUrl)).replace(/\/+$/, '');

        const tokData = createOwnerAccessToken({
            hubUrl: resolvedHubUrl,
            accountId: user.userId,
            email: user.email,
            licenseId: targetLic ? targetLic.licenseId : (user.licenseId || ''),
            serverName: targetLic ? (targetLic.serverName || 'Сервер WORK') : '',
            issuedAt: Date.now(),
        }, this.authorityKeys);

        if (targetLic) {
            targetLic.hubToken = tokData.token;
            targetLic.hubTokenId = tokData.payload.tokenId;
            targetLic.hubTokenSecret = tokData.payload.secret;
            targetLic.hubUrl = tokData.payload.hubUrl;
            this.state.licenses[targetLic.licenseId] = signCertificate(targetLic, this.authorityKeys);
        }
        if (!licenseId || licenseId === user.licenseId) {
            user.hubToken = tokData.token;
            user.hubTokenId = tokData.payload.tokenId;
            user.hubTokenSecret = tokData.payload.secret;
            user.hubUrl = tokData.payload.hubUrl;
        }
        this._save();

        return {
            ok: true,
            token: tokData.token,
            tokenId: tokData.payload.tokenId,
            accountId: user.userId,
            email: user.email,
            hubUrl: tokData.payload.hubUrl,
            issuedAt: tokData.payload.issuedAt,
            licenseId: targetLic ? targetLic.licenseId : user.licenseId,
            serverName: targetLic ? targetLic.serverName : '',
            user: this._formatUserResponse(user),
        };
    }

    /** Удалить просроченные одноразовые коды привязки сервера. */
    _pruneBindingLinks(now = Date.now()) {
        for (const [code, rec] of this._bindingLinks) {
            if (!rec || rec.expiresAt <= now)
                this._bindingLinks.delete(code);
        }
    }

    /**
     * Выдать одноразовый код ссылки привязки сервера (шаг 1: «Получить лицензию»).
     * Код живёт в памяти хаба 5 минут; привязку к аккаунту делает claim после входа в ЛК,
     * токен owk1 забирает сама инсталляция при exchange (с подписью ключа узла).
     */
    createBindingLink({ hwid = '', serverName = '', hostname = '', os = '', nodeFingerprint = '', nodePublicKey = '', serverId = '', publicOrigin = '' } = {}) {
        const cleanHwid = String(hwid || '').trim();
        const cleanKey = String(nodePublicKey || '').trim();
        if (!cleanHwid || !cleanKey)
            throw new Error('Не указаны HWID или публичный ключ узла');
        const now = Date.now();
        this._pruneBindingLinks(now);
        const code = 'bl1.' + crypto.randomBytes(24).toString('base64url');
        const record = {
            code,
            hwid: cleanHwid,
            serverName: String(serverName || '').trim(),
            hostname: String(hostname || '').trim(),
            os: String(os || '').trim(),
            nodeFingerprint: String(nodeFingerprint || '').trim().toUpperCase(),
            nodePublicKey: cleanKey,
            serverId: String(serverId || '').trim(),
            publicOrigin: String(publicOrigin || '').trim(),
            createdAt: now,
            expiresAt: now + BINDING_LINK_TTL_MS,
            status: 'pending',
            accountId: '',
            licenseId: '',
            token: '',
            boundAt: 0,
        };
        this._bindingLinks.set(code, record);
        return { ok: true, code, expiresAt: record.expiresAt };
    }

    /** Найти действующий код ссылки привязки или бросить 410. */
    _requireBindingLink(code = '') {
        const cleanCode = String(code || '').trim();
        const now = Date.now();
        this._pruneBindingLinks(now);
        const record = this._bindingLinks.get(cleanCode);
        if (!record) {
            const err = new Error('Ссылка привязки недействительна или просрочена');
            err.statusCode = 410;
            throw err;
        }
        return record;
    }

    /**
     * Привязать сервер из кода ссылки к аккаунту вошедшего пользователя (вызывается из ЛК после входа).
     * Идемпотентно: повторный вход тем же аккаунтом возвращает уже привязанный сервер.
     */
    claimBindingLink(code = '', accountEmail = '') {
        const record = this._requireBindingLink(code);
        if (record.status === 'exchanged') {
            const err = new Error('Ссылка привязки уже использована');
            err.statusCode = 410;
            throw err;
        }
        const user = this._findUser(accountEmail);
        if (!user) {
            const err = new Error('Войдите в личный кабинет, чтобы привязать сервер');
            err.statusCode = 401;
            throw err;
        }
        if (record.status === 'bound') {
            // Повторный claim идемпотентен только для того же аккаунта.
            if (record.accountId && record.accountId !== user.userId) {
                const err = new Error('Ссылка привязки уже привязана к другому аккаунту');
                err.statusCode = 409;
                throw err;
            }
            return { ok: true, status: 'bound', licenseId: record.licenseId, serverName: record.serverName, alreadyBound: true };
        }
        // Нельзя привязать чужой зарегистрированный HWID/отозванную лицензию; ключ узла должен совпадать
        // с ключом уже зарегистрированного сервера (если он известен хабу).
        this.precheckUserServerBinding(user.email, record.hwid);
        const existingLic = this.findLicense(record.hwid);
        const knownKey = String(existingLic?.network?.nodePublicKey || '').trim();
        if (knownKey && knownKey !== record.nodePublicKey) {
            const err = new Error('Ключ узла не совпадает с ключом зарегистрированного сервера');
            err.statusCode = 409;
            throw err;
        }
        const ensured = this.ensureUserServerByHwid(user.email, {
            hwid: record.hwid,
            serverName: record.serverName,
            hostname: record.hostname || '',
            os: record.os || '',
            hubUrl: this.getEffectiveHubUrl(),
            nodeFingerprint: record.nodeFingerprint,
            nodePublicKey: record.nodePublicKey,
        });
        const licenseId = String(ensured?.server?.licenseId || '');
        let token = String(ensured?.server?.hubToken || '');
        if (!token)
            token = String(this.generateUserHubToken(user.email, { licenseId }).token || '');
        record.status = 'bound';
        record.accountId = String(user.userId || '');
        record.licenseId = licenseId;
        record.token = token;
        record.boundAt = Date.now();
        return {
            ok: true,
            status: 'bound',
            licenseId,
            serverName: record.serverName || ensured?.server?.serverName || '',
            created: Boolean(ensured?.created),
        };
    }

    /** Состояние кода ссылки привязки (для exchange/диагностики): pending | bound | exchanged. */
    getBindingLinkState(code = '') {
        try {
            const record = this._requireBindingLink(code);
            return { ok: true, status: record.status, expiresAt: record.expiresAt };
        }
        catch (err) {
            return { ok: false, error: String(err?.message || err), statusCode: Number(err?.statusCode) || 410 };
        }
    }

    /**
     * Обмен связанного кода на токен owk1 (вызывает инсталляция, подтверждая владение ключом узла).
     * Одноразово: после успешного обмена токен стирается из записи, код становится exchanged.
     */
    exchangeBindingLink(code = '', { nodePublicKey = '' } = {}) {
        const record = this._requireBindingLink(code);
        if (record.status === 'pending')
            return { ok: false, pending: true, status: 'pending' };
        if (String(nodePublicKey || '').trim() !== record.nodePublicKey) {
            const err = new Error('Ключ узла не совпадает с ключом, запросившим привязку');
            err.statusCode = 403;
            throw err;
        }
        const token = String(record.token || '');
        if (!token) {
            const err = new Error('Токен привязки не выдан');
            err.statusCode = 409;
            throw err;
        }
        // Повторный обмен тем же ключом узла (например, после сетевого сбоя) идемпотентен до истечения TTL:
        // токен выдаётся повторно только владельцу закрытого ключа узла (подпись проверена HTTP-слоем).
        record.status = 'exchanged';
        record.exchangedAt = record.exchangedAt || Date.now();
        return {
            ok: true,
            status: 'exchanged',
            token,
            hubUrl: this.getEffectiveHubUrl(),
            licenseId: record.licenseId,
            accountId: record.accountId,
        };
    }

    /**
     * Запросить код привязки сервера по e-mail (код генерирует и проверяет ХАБ, а не клиент):
     * хэш кода + TTL 10 минут + лимит 5 попыток хранятся в состоянии; письмо отправляет HTTP-слой.
     */
    requestBindingCode({ email = '' } = {}) {
        const cleanEmail = String(email || '').trim().toLowerCase();
        const user = Object.values(this.state.users || {}).find(u => String(u.email || '').toLowerCase() === cleanEmail);
        if (!user)
            throw new Error('Аккаунт с таким e-mail не найден в личном кабинете портала');
        // Эфемерные коды привязки живут в памяти процесса (TTL 10 минут), не в персистентном state.
        this._bindingCodes ??= {};
        const now = Date.now();
        for (const [k, v] of Object.entries(this._bindingCodes)) {
            if (!v || now > Number(v.expiresAt || 0))
                delete this._bindingCodes[k];
        }
        const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
        const salt = crypto.randomBytes(8).toString('hex');
        this._bindingCodes[cleanEmail] = {
            salt,
            hash: crypto.createHash('sha256').update(`${salt}:${code}`).digest('hex'),
            expiresAt: now + 10 * 60_000,
            attempts: 0,
        };
        return { ok: true, email: cleanEmail, code, expiresAt: this._bindingCodes[cleanEmail].expiresAt };
    }

    /** Проверить код привязки (timing-safe сравнение хэша, TTL, лимит 5 попыток); успех гасит код. */
    verifyBindingCode({ email = '', code = '' } = {}) {
        const cleanEmail = String(email || '').trim().toLowerCase();
        const rec = this._bindingCodes?.[cleanEmail];
        const fail = (message) => { throw new Error(message); };
        if (!rec)
            fail('Код привязки не запрашивался — запросите новый');
        if (Date.now() > Number(rec.expiresAt || 0)) {
            delete this._bindingCodes[cleanEmail];
            fail('Срок действия кода истёк — запросите новый');
        }
        const hash = crypto.createHash('sha256').update(`${rec.salt}:${String(code || '').trim()}`).digest();
        const expected = Buffer.from(String(rec.hash || ''), 'hex');
        const matches = expected.length === hash.length && crypto.timingSafeEqual(expected, hash);
        if (!matches) {
            rec.attempts = Number(rec.attempts || 0) + 1;
            if (rec.attempts >= 5)
                delete this._bindingCodes[cleanEmail];
            fail('Неверный код привязки');
        }
        delete this._bindingCodes[cleanEmail];
        return { ok: true, email: cleanEmail };
    }

    /** Сбросить выданный код привязки (например, при сбое отправки письма). */
    dropBindingCode(email = '') {
        const cleanEmail = String(email || '').trim().toLowerCase();
        if (this._bindingCodes)
            delete this._bindingCodes[cleanEmail];
    }

    /**
     * Проверить токен владельца/сервера (owk1...), привязать локальную систему (HWID / nodeFingerprint) к конкретному
     * серверу из реестра владельца и выдать подписанные файлы лицензий (базовую на 10 вечных мест, дополнительные
     * временные и действующие покупки плагинов владельца из маркетплейса) для сохранения в папке #system.
     * `moduleSync: true` — авторитетный список покупок получен успешно (клиент снимает локальные файлы возвращённых
     * покупок); при сбое провайдера флаг false — покупки не доставляются, но и не снимаются.
     */
    async syncByOwnerToken({
        token = '',
        hwid = '',
        nodeFingerprint = '',
        nodePublicKey = '',
        serverId = '',
        publicOrigin = '',
        serverName = '',
        hostname = '',
        os = '',
        discoverable = undefined,
        canonicalHubUrl = '',
    } = {}) {
        const parsed = parseOwnerAccessToken(token);
        if (!verifyOwnerAccessToken(token, this.authorityKeys.publicKey)) {
            const err = new Error('Подпись токена владельца не прошла криптографическую проверку');
            err.statusCode = 401;
            throw err;
        }

        const { accountId, email, tokenId, secret, hubUrl, licenseId: tokLicenseId } = parsed.payload;
        const user = Object.values(this.state.users).find(
            u => u.userId === accountId || (email && u.email === email.toLowerCase())
        );
        if (!user) {
            const err = new Error('Владелец, указанный в токене, не найден на сервере поддержки');
            err.statusCode = 404;
            throw err;
        }

        // Определяем целевой сервер из реестра серверов владельца
        let targetLic = null;
        if (tokLicenseId && this.state.licenses[tokLicenseId]) {
            targetLic = this.state.licenses[tokLicenseId];
        }
        if (!targetLic) {
            targetLic = Object.values(this.state.licenses).find(
                l => l && l.hubTokenId === tokenId && (l.ownerAccountId === user.userId || l.ownerEmail === user.email)
            ) || null;
        }
        if (!targetLic && user.licenseId && this.state.licenses[user.licenseId]) {
            targetLic = this.state.licenses[user.licenseId];
        }

        const matchesServerToken = Boolean(targetLic?.hubTokenId && targetLic.hubTokenId === tokenId && targetLic.hubTokenSecret === secret);
        const matchesUserToken = Boolean(user.hubTokenId && user.hubTokenId === tokenId && user.hubTokenSecret === secret);
        if (!matchesServerToken && !matchesUserToken) {
            const err = new Error('Токен владельца был отозван или перевыпущен в личном кабинете');
            err.statusCode = 401;
            throw err;
        }
        // Лицензии плагинов владельца (покупки маркетплейса) доставляются вместе с базовыми:
        // единый контур синхронизации; провайдер инжектируется из sibling-плагина marketplace.
        // moduleSync=true только при УСПЕШНОМ получении авторитетного списка: при ошибке
        // провайдера покупки не доставляются, но и не снимаются с клиента (консервативно).
        let rawMods = [];
        let moduleSyncOk = false;
        if (this.moduleLicenseProvider) {
            try {
                const mods = await this.moduleLicenseProvider(user.userId);
                moduleSyncOk = true;
                rawMods = Array.isArray(mods) ? mods : [];
            }
            catch { /* сбой маркетплейса не блокирует базовую синхронизацию и не снимает покупки */ }
        }
        // Лицензия плагина tunnel — благо подписки сервера: без активной подписки (активированная база или
        // активный addon) серверу не доставляется — транспортный агент туннеля не получит лицензию.
        const buildModuleFiles = (subscriptionActive) => rawMods.reduce((acc, m) => {
            if (!m || !m.moduleId || !m.signature)
                return acc;
            if (String(m.moduleId) === 'tunnel' && !subscriptionActive)
                return acc;
            const safeId = String(m.moduleId).trim().replace(/[^a-zA-Z0-9._-]/g, '_') || 'unknown';
            acc.push({ fileName: `license-plugin-${safeId}.lic.json`, kind: 'module', licenseFile: m });
            return acc;
        }, []);

        if (targetLic?.revoked === true) {
            const revokedModuleFiles = buildModuleFiles(false);
            // Отзыв доводится до клиента: подписанный сертификат с флагом revoked и пустой
            // список базовых файлов — клиент снимает базовые/addon файлы и переходит в «Солопренер».
            // Покупки плагинов сохраняются и доставляются.
            const summary = this.getLicenseSummary(targetLic.licenseId);
            return {
                ok: true,
                revoked: true,
                moduleSync: moduleSyncOk,
                accountId: user.userId,
                ownerEmail: user.email,
                companyName: user.companyName,
                canonicalHubUrl: String(canonicalHubUrl || this._resolveTargetHubUrl(user.hubUrl || hubUrl)).replace(/\/+$/, ''),
                licenseId: targetLic.licenseId,
                baseActivated: false,
                baseSeats: 0,
                addonSeats: 0,
                totalSeats: 1,
                aiAgentsEnabled: true,
                certificate: summary.certificate,
                licenseFiles: [...summary.licenseFiles, ...revokedModuleFiles],
                license: summary,
            };
        }

        const targetLicenseId = targetLic ? targetLic.licenseId : user.licenseId;
        const incomingHwid = String(hwid || '').trim();
        // Токен — постоянная идентичность сервера: HWID нужен только для первой привязки.
        // Несовпадение HWID (переустановка узла, смена ключа) синхронизацию не блокирует —
        // актуальный HWID/отпечаток узла фиксируется ниже при обновлении лицензии.

        // Обновляем привязку оборудования именно к этому серверу из реестра
        const summary = this.issueOrUpdateLicense({
            licenseId: targetLicenseId,
            serverName: serverName || targetLic?.serverName || hostname || '',
            hostname,
            os,
            hwid: hwid || undefined,
            nodeFingerprint: nodeFingerprint || undefined,
            nodePublicKey: nodePublicKey || undefined,
            serverId: serverId || undefined,
            publicOrigin: publicOrigin || undefined,
            discoverable,
            ownerAccountId: user.userId,
            ownerEmail: user.email,
            customer: {
                name: user.companyName,
                inn: user.inn,
                email: user.email,
                phone: user.phone,
            },
        });

        user.boundNodes ??= [];
        const existingNode = user.boundNodes.find(n => n.hwid === summary.hardware?.hwid);
        if (existingNode) {
            existingNode.nodeFingerprint = nodeFingerprint || existingNode.nodeFingerprint;
            existingNode.serverId = serverId || existingNode.serverId;
            existingNode.lastSyncAt = Date.now();
        }
        else if (hwid || nodeFingerprint) {
            user.boundNodes.push({
                hwid: summary.hardware?.hwid || hwid,
                nodeFingerprint,
                nodePublicKey,
                serverId,
                boundAt: Date.now(),
                lastSyncAt: Date.now(),
            });
        }
        this._save();

        const moduleFiles = buildModuleFiles(isSubscriptionActive(summary));
        if (this.serverSyncProvider) {
            try {
                await this.serverSyncProvider({ store: this, user, license: this.state.licenses[summary.licenseId], summary });
            }
            catch { /* публичный URL обновится при следующей синхронизации */ }
        }

        const resolvedHubUrl = String(canonicalHubUrl || this._resolveTargetHubUrl(user.hubUrl || hubUrl)).replace(/\/+$/, '');
        return {
            ok: true,
            moduleSync: moduleSyncOk,
            accountId: user.userId,
            ownerEmail: user.email,
            companyName: user.companyName,
            canonicalHubUrl: resolvedHubUrl,
            licenseId: summary.licenseId,
            baseActivated: summary.baseActivated,
            baseSeats: summary.baseSeats,
            addonSeats: summary.addonSeats,
            totalSeats: summary.totalSeats,
            aiAgentsEnabled: summary.aiAgentsEnabled,
            certificate: summary.certificate,
            licenseFiles: [...summary.licenseFiles, ...moduleFiles],
            license: summary,
        };
    }

    /**
     * Обновить сетевую карточку и флаг публикации сервера в каталоге сети WORK.
     */
    updateServerNetwork({
        token = '',
        licenseId = '',
        hwid = '',
        nodeFingerprint = '',
        nodePublicKey = '',
        serverId = '',
        publicOrigin = '',
        serverName = '',
        discoverable = undefined,
    } = {}) {
        const client = this.authorizeConnectedClient({ licenseId, hwid, nodeFingerprint, token }, { allowInactive: true });
        const lic = this.state.licenses[client.licenseId];
        if (!lic)
            throw new Error('Лицензия сервера не найдена');
        const cleanOrigin = normalizeNetworkOrigin(publicOrigin);
        if (discoverable === true && !isPublicWorkOrigin(cleanOrigin || lic.network?.publicOrigin)) {
            const err = new Error('Для публикации в каталоге WORK укажите публичный адрес сервера (PUBLIC_ORIGIN, не localhost)');
            err.statusCode = 400;
            throw err;
        }
        const summary = this.issueOrUpdateLicense({
            licenseId: lic.licenseId,
            serverName: serverName || lic.serverName,
            hwid: hwid || undefined,
            nodeFingerprint: nodeFingerprint || undefined,
            nodePublicKey: nodePublicKey || undefined,
            serverId: serverId || undefined,
            publicOrigin: cleanOrigin || undefined,
            discoverable,
        });
        const updated = this.state.licenses[lic.licenseId];
        // Если это лицензия сервера поддержки франчайзера — автоматически обновляем supportNode партнёра
        if (updated?.network?.publicOrigin && updated?.network?.serverId && updated?.network?.nodePublicKey) {
            for (const p of Object.values(this.state.partners || {})) {
                if (p && p.supportLicenseId === lic.licenseId) {
                    p.supportNode = {
                        origin: updated.network.publicOrigin,
                        serverId: updated.network.serverId,
                        fingerprint: updated.network.nodeFingerprint || '',
                        publicKey: updated.network.nodePublicKey,
                        label: updated.serverName || `Поддержка · ${p.companyName}`,
                        verifiedAt: Date.now(),
                    };
                    p.updatedAt = Date.now();
                }
            }
            this._save();
        }
        return {
            ok: true,
            licenseId: lic.licenseId,
            serverId: updated?.network?.serverId || '',
            serverName: updated?.serverName || '',
            origin: updated?.network?.publicOrigin || '',
            fingerprint: updated?.network?.nodeFingerprint || summary?.hardware?.nodeFingerprint || '',
            discoverable: Boolean(updated?.network?.discoverable),
        };
    }

    /**
     * Поиск серверов WORK в каталоге центра поддержки и лицензирования.
     * Публичные серверы (discoverable: true с публичным origin) видны всем WORK;
     * собственные закрытые серверы владельца видны при авторизации токеном или парой licenseId + nodeFingerprint.
     */
    searchNetworkServers({
        query = '',
        token = '',
        licenseId = '',
        nodeFingerprint = '',
        hwid = '',
    } = {}) {
        let callerAccountId = '';
        let callerEmail = '';
        let callerLicenseId = '';
        if (token) {
            try {
                if (String(token).startsWith('owk1')) {
                    const parsed = parseOwnerAccessToken(token);
                    if (verifyOwnerAccessToken(token, this.authorityKeys.publicKey)) {
                        callerAccountId = String(parsed.payload?.accountId || '');
                        callerEmail = String(parsed.payload?.email || '').toLowerCase();
                        callerLicenseId = String(parsed.payload?.licenseId || '');
                    }
                }
                else {
                    const u = this._findUser(token);
                    if (u) {
                        callerAccountId = String(u.userId || '');
                        callerEmail = String(u.email || '').toLowerCase();
                    }
                }
            }
            catch { /* ignore invalid auth, fallback to public catalog */ }
        }
        if (!callerAccountId && !callerEmail && (licenseId || hwid) && nodeFingerprint) {
            try {
                const c = this.authorizeConnectedClient({ licenseId, hwid, nodeFingerprint }, { allowInactive: true });
                callerAccountId = String(c.ownerAccountId || '');
                callerEmail = String(c.ownerEmail || '').toLowerCase();
                callerLicenseId = String(c.licenseId || '');
            }
            catch { /* ignore */ }
        }

        const q = String(query || '').trim().toLowerCase();
        const out = [];
        for (const lic of Object.values(this.state.licenses || {})) {
            if (!lic)
                continue;
            if (lic.revoked === true)
                continue;
            const net = lic.network || {};
            const origin = normalizeNetworkOrigin(net.publicOrigin || '');
            const fp = String(net.nodeFingerprint || lic.hardware?.nodeFingerprint || '').trim().toUpperCase();
            const srvId = String(net.serverId || '').trim().toUpperCase();
            const isOwn = Boolean(
                (callerAccountId && lic.ownerAccountId === callerAccountId)
                || (callerEmail && String(lic.ownerEmail || lic.customer?.email || '').toLowerCase() === callerEmail)
                || (callerLicenseId && lic.licenseId === callerLicenseId)
            );
            const isPublic = Boolean(net.discoverable && isPublicWorkOrigin(origin) && fp);
            if (!isPublic && !(isOwn && (origin || fp)))
                continue;

            const entry = {
                licenseId: lic.licenseId,
                serverId: srvId,
                serverName: lic.serverName || lic.customer?.name || lic.licenseId,
                companyName: lic.customer?.name || '',
                inn: lic.customer?.inn || '',
                origin,
                publicKey: net.nodePublicKey || '',
                fingerprint: fp,
                discoverable: Boolean(net.discoverable),
                own: isOwn,
                lastSeenAt: Number(net.lastSeenAt || lic.updatedAt || 0),
            };
            if (q) {
                const hay = [
                    entry.serverName,
                    entry.companyName,
                    entry.inn,
                    entry.origin,
                    entry.serverId,
                    entry.licenseId,
                    entry.fingerprint,
                ].join(' ').toLowerCase();
                if (!hay.includes(q))
                    continue;
            }
            out.push(entry);
        }
        out.sort((a, b) => (Number(b.own) - Number(a.own)) || ((b.lastSeenAt || 0) - (a.lastSeenAt || 0)));
        return out.slice(0, 100);
    }

    /**
     * Подписать публичную оферту ODANT-WORK простой электронной подписью (ПЭП) в личном кабинете.
     */
    acceptUserOferta(sessionKeyOrEmail = '', {
        signerName = '',
        position = '',
        companyName = '',
        inn = '',
        phone = '',
    } = {}) {
        const key = String(sessionKeyOrEmail || '').trim();
        let user = Object.values(this.state.users).find(u => u.sessionKey === key || u.email === key.toLowerCase());
        if (!user)
            throw new Error('Пользователь не найден. Пожалуйста, войдите или зарегистрируйтесь в личном кабинете.');

        const now = Date.now();
        if (signerName) user.name = String(signerName).trim();
        if (position) user.position = String(position).trim();
        if (companyName) user.companyName = String(companyName).trim();
        if (inn) user.inn = String(inn).trim();
        if (phone) user.phone = String(phone).trim();

        user.ofertaAccepted = true;
        user.ofertaAcceptedAt = user.ofertaAcceptedAt || now;
        user.ofertaVersion = PUBLIC_OFERTA.version;
        user.ofertaSignerName = String(signerName || user.name || user.companyName).trim();
        user.ofertaSignatureId = user.ofertaSignatureId || ('PEP-' + crypto.randomBytes(4).toString('hex').toUpperCase());

        if (user.licenseId && this.state.licenses[user.licenseId]) {
            const rawLic = this.state.licenses[user.licenseId];
            if (user.companyName) rawLic.customer.name = user.companyName;
            if (user.inn) rawLic.customer.inn = user.inn;
            if (user.phone) rawLic.customer.phone = user.phone;
            this.state.licenses[user.licenseId] = signCertificate(rawLic, this.authorityKeys);
        }

        this._save();
        return this._formatUserResponse(user);
    }

    findUserBySessionKey(sessionKey = '') {
        const key = String(sessionKey || '').trim();
        if (!key)
            return null;
        const user = this._findUser(key);
        if (!user)
            return null;
        return this._formatUserResponse(user);
    }

    listUsers() {
        return Object.values(this.state.users)
            .sort((a, b) => (b.lastLoginAt || 0) - (a.lastLoginAt || 0))
            .map(u => {
                const formatted = this._formatUserResponse(u);
                delete formatted.sessionKey;
                return formatted;
            });
    }

    /**
     * Автоматически отменить резервы франшиз, по которым не оплачен начальный взнос (100 000 ₽) в течение 15 минут.
     */
    _expireStaleReservations(now = Date.now()) {
        let changed = false;
        for (const resv of Object.values(this.state.reservations || {})) {
            if (!resv) continue;
            if (
                resv.status === 'reserved_pending_deposit'
                && !resv.depositPaid
                && resv.depositDeadlineAt
                && now > Number(resv.depositDeadlineAt)
            ) {
                resv.status = 'expired';
                resv.expiredAt = now;
                if (resv.orderId && this.state.orders[resv.orderId] && this.state.orders[resv.orderId].status !== 'paid') {
                    this.state.orders[resv.orderId].status = 'canceled';
                    this.state.orders[resv.orderId].canceledAt = now;
                }
                changed = true;
            }
        }
        if (changed) {
            try { this._save(); } catch { /* ignore */ }
        }
        return changed;
    }

    /**
     * Получить развёрнутую карточку региональной франшизы с таймером 15 минут и 12-месячным графиком погашения.
     */
    getFranchiseSummary(reservationId, now = Date.now()) {
        this._expireStaleReservations(now);
        const resv = this.state.reservations[reservationId];
        if (!resv)
            return null;

        const depositRub = Number(resv.nonRefundableDepositRub || FRANCHISE_PROGRAM.reservationDepositRub || 100_000);
        const totalFeeRub = Number(resv.franchiseFeeRub || 500_000);
        const remainingAfterDeposit = Math.max(0, totalFeeRub - depositRub);

        if (!Array.isArray(resv.paymentSchedule) || resv.paymentSchedule.length !== 12) {
            resv.paymentSchedule = buildFranchisePaymentSchedule({
                remainingRub: remainingAfterDeposit,
                startMs: resv.paidAt || resv.createdAt || now,
                existingSchedule: resv.paymentSchedule || [],
            });
        }

        let nextFound = false;
        let paidMonthsCount = 0;
        let overdueMonthsCount = 0;
        let paidInstallmentsRub = 0;
        let nextInstallment = null;

        const schedule = resv.paymentSchedule.map(inst => {
            const isPaid = inst.status === 'paid';
            if (isPaid) {
                paidMonthsCount += 1;
                paidInstallmentsRub += Number(inst.amountRub || 0);
                return { ...inst, displayStatus: 'paid' };
            }
            const isOverdue = Boolean(resv.depositPaid && inst.dueDate && now > Number(inst.dueDate));
            if (isOverdue) overdueMonthsCount += 1;
            let displayStatus = isOverdue ? 'overdue' : 'scheduled';
            if (!nextFound) {
                nextFound = true;
                if (!isOverdue) displayStatus = 'next';
                nextInstallment = { ...inst, displayStatus };
            }
            return { ...inst, displayStatus };
        });

        const totalPaidRub = (resv.depositPaid ? depositRub : 0) + paidInstallmentsRub;
        const remainingFranchiseFeeRub = Math.max(0, totalFeeRub - totalPaidRub);
        const depositDeadlineAt = Number(resv.depositDeadlineAt || ((resv.createdAt || now) + FRANCHISE_RESERVATION_TTL_MS));
        const depositRemainingSeconds = (!resv.depositPaid && resv.status === 'reserved_pending_deposit')
            ? Math.max(0, Math.floor((depositDeadlineAt - now) / 1000))
            : 0;

        const relatedOrders = Object.values(this.state.orders || {})
            .filter(o => o.reservationId === resv.reservationId && o.status !== 'canceled')
            .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));

        const partnerObj = resv.convertedToPartnerId ? this.state.partners[resv.convertedToPartnerId] : null;
        return {
            ...resv,
            partnerId: partnerObj?.partnerId || resv.convertedToPartnerId || '',
            partnerStatus: partnerObj?.status || '',
            partnerDiscountPercent: partnerObj?.discountPercent ?? null,
            partnerLevel: partnerObj?.statusLevel || '',
            certifiedStatus: Boolean(partnerObj?.certifiedStatus),
            supportLicenseId: partnerObj?.supportLicenseId || '',
            supportNode: partnerObj?.supportNode || null,
            depositDeadlineAt,
            depositRemainingSeconds,
            paymentSchedule: schedule,
            paidMonthsCount,
            totalMonthsCount: 12,
            overdueMonthsCount,
            paidInstallmentsRub,
            totalPaidRub,
            remainingFranchiseFeeRub,
            nextInstallment,
            orders: relatedOrders,
        };
    }

    /**
     * 1.2 Реестр франшиз пользователя (несколько франшиз в разных регионах, но не более 1 в одном регионе).
     */
    listUserFranchises(userOrKey, now = Date.now()) {
        this._expireStaleReservations(now);
        const user = typeof userOrKey === 'object' ? userOrKey : this._findUser(userOrKey);
        if (!user)
            return [];
        const userEmail = String(user.email || '').toLowerCase();
        return Object.values(this.state.reservations || {})
            .filter(r => r && r.status !== 'canceled' && r.status !== 'expired' && (
                (user.userId && r.ownerAccountId === user.userId)
                || (userEmail && String(r.email || '').toLowerCase() === userEmail)
            ))
            .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
            .map(r => this.getFranchiseSummary(r.reservationId, now));
    }

    /**
     * Список всех франшиз и резервов для Админ-панели (/admin).
     */
    listAllFranchises(now = Date.now()) {
        this._expireStaleReservations(now);
        return Object.values(this.state.reservations || {})
            .filter(Boolean)
            .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
            .map(r => this.getFranchiseSummary(r.reservationId, now));
    }

    /**
     * Создать заказ на оплату очередного ежемесячного платежа (раз в месяц) или досрочное погашение остатка франшизы.
     */
    createFranchiseInstallmentOrder(sessionKeyOrEmail = '', {
        reservationId = '',
        monthNumber = null,
        earlyPayoff = false,
        paymentMethod = 'yookassa',
        companyName = '',
        inn = '',
        returnUrl = '',
    } = {}) {
        this._expireStaleReservations();
        const user = this._findUser(sessionKeyOrEmail);
        const summary = this.getFranchiseSummary(reservationId);
        if (!summary)
            throw new Error(`Франшиза ${reservationId} не найдена`);
        if (summary.status === 'canceled' || summary.status === 'expired')
            throw new Error('Резерв франшизы истёк или был отменён');
        if (!summary.depositPaid)
            throw new Error('Сначала оплатите невозвратный залог за резервирование франшизы (100 000 ₽)');

        const unpaid = (summary.paymentSchedule || []).filter(it => it.status !== 'paid');
        if (!unpaid.length || summary.remainingFranchiseFeeRub <= 0)
            throw new Error('Все 12 платежей по данной франшизе уже полностью погашены');

        let targetInstallments = [];
        if (earlyPayoff) {
            targetInstallments = unpaid;
        }
        else if (monthNumber != null) {
            const found = unpaid.find(it => Number(it.monthNumber) === Number(monthNumber));
            if (!found)
                throw new Error(`Платёж №${monthNumber} уже оплачен или не найден`);
            targetInstallments = [found];
        }
        else {
            targetInstallments = [unpaid[0]];
        }

        const amountRub = targetInstallments.reduce((s, it) => s + Number(it.amountRub || 0), 0);
        const monthsList = targetInstallments.map(it => Number(it.monthNumber));
        const now = Date.now();
        const method = String(paymentMethod || 'yookassa').toLowerCase() === 'invoice' ? 'invoice' : 'yookassa';
        const orderId = 'ORD-FI-' + now.toString(36).toUpperCase() + '-' + crypto.randomBytes(2).toString('hex').toUpperCase();
        const invoiceNumber = 'СЧ-FI-' + new Date(now).toISOString().slice(0, 10).replace(/-/g, '') + '-' + orderId.slice(-4);
        const contractNumber = summary.contractNumber || ('ДЛ-FR-' + new Date(now).getFullYear() + '-' + summary.reservationId.slice(-6));

        const title = earlyPayoff
            ? `Досрочное погашение остатка паушального взноса по франшизе ODANT-WORK (${summary.regionName}, платежи №${monthsList.join(', ')})`
            : `Ежемесячный платёж №${monthsList[0]}/12 по графику погашения франшизы ODANT-WORK (${summary.regionName})`;

        const order = {
            orderId,
            ownerAccountId: summary.ownerAccountId || user?.userId || '',
            kind: 'franchise_installment',
            reservationId: summary.reservationId,
            licenseId: summary.reservationId,
            regionCode: summary.regionCode,
            regionName: summary.regionName,
            earlyPayoff: Boolean(earlyPayoff),
            installmentMonths: monthsList,
            tierName: earlyPayoff
                ? `Досрочное погашение франшизы (${summary.regionName})`
                : `Платёж №${monthsList[0]}/12 · Франшиза (${summary.regionName})`,
            addonSeats: 1,
            years: 1,
            amountRub,
            paymentMethod: method,
            invoiceNumber,
            contractNumber,
            invoiceUrl: `/api/orders/${encodeURIComponent(orderId)}/invoice`,
            items: [
                {
                    title,
                    quantity: 1,
                    unitPriceRub: amountRub,
                    totalRub: amountRub,
                },
            ],
            customer: {
                name: companyName || summary.companyName || user?.companyName || user?.email || 'Партнёр ODANT-WORK',
                inn: inn || summary.inn || user?.inn || '',
                email: summary.email || user?.email || 'franchise@odant.org',
                phone: summary.phone || user?.phone || '',
            },
            status: method === 'invoice' ? 'awaiting_invoice' : 'pending',
            paymentId: '',
            confirmationUrl: method === 'invoice' ? `/api/orders/${encodeURIComponent(orderId)}/invoice` : '',
            returnUrl: returnUrl || `${this.getEffectiveHubUrl()}/#addons`,
            createdAt: now,
            paidAt: null,
        };

        this.state.orders[orderId] = order;
        this._save();
        return {
            ok: true,
            order,
            franchise: this.getFranchiseSummary(summary.reservationId),
            user: user ? this._formatUserResponse(user) : null,
        };
    }

    /**
     * Зачесть оплату ежемесячного платежа (или полного остатка) по графику франшизы из Админ-панели (/admin).
     */
    adminConfirmFranchiseInstallment(reservationId, {
        monthNumber = null,
        earlyPayoff = false,
        paymentOrderNumber = '',
    } = {}) {
        const resv = this.state.reservations[reservationId];
        if (!resv)
            throw new Error(`Франшиза ${reservationId} не найдена`);
        if (!resv.depositPaid && !earlyPayoff && monthNumber == null) {
            if (resv.orderId && this.state.orders[resv.orderId]) {
                return this.confirmInvoicePayment(resv.orderId, { paymentOrderNumber });
            }
        }
        const created = this.createFranchiseInstallmentOrder(resv.ownerAccountId || resv.email, {
            reservationId,
            monthNumber,
            earlyPayoff,
            paymentMethod: 'invoice',
        });
        return this.confirmInvoicePayment(created.order.orderId, {
            paymentOrderNumber: paymentOrderNumber || `ADM-FI-${Date.now()}`,
        });
    }

    /**
     * Получить статус квоты и вакантных франшиз по региону (макс. число партнёров пропорционально населению).
     */
    getRegionPartnerQuotaStatus(regionCode = 'RU-SVE', customPopulationMillions = null, options = {}) {
        this._expireStaleReservations();
        const info = calculateFranchiseFee(regionCode, customPopulationMillions);
        const ignoreResId = options?.ignoreReservationId || '';
        const existingInRegion = Object.values(this.state.partners).filter(
            p => p.regionCode === info.regionCode && p.status !== 'revoked'
        );
        const reservedInRegion = Object.values(this.state.reservations || {}).filter(
            r => r.regionCode === info.regionCode
                && r.status !== 'canceled'
                && r.status !== 'expired'
                && !r.convertedToPartnerId
                && r.reservationId !== ignoreResId
        );
        const occupied = existingInRegion.length + reservedInRegion.length;
        const vacantFranchises = Math.max(0, info.maxPartnersQuota - occupied);
        return {
            ...info,
            activePartnersCount: existingInRegion.length,
            reservedFranchisesCount: reservedInRegion.length,
            occupiedFranchisesCount: occupied,
            availablePartnerSlots: vacantFranchises,
            vacantFranchises,
        };
    }

    /**
     * Зарезервировать региональную франшизу с выставлением счёта ЮKassa на невозвратный залог 100 000 ₽ (таймер 15 минут).
     * Пользователь может резервировать несколько франшиз в разных регионах, но не более 1 в одном регионе.
     * Полный паушальный взнос (500 000 ₽ × индекс региона) погашается по помесячному графику в течение 1 года (12 мес.).
     */
    reserveFranchiseSlot({
        regionCode = 'RU-SVE',
        ownerAccountId = '',
        companyName = '',
        inn = '',
        email = '',
        phone = '',
        contactPerson = '',
        depositTtlMs = FRANCHISE_RESERVATION_TTL_MS,
        returnUrl = '',
    } = {}) {
        const now = Date.now();
        this._expireStaleReservations(now);
        const effCompanyName = String(companyName || email || 'Партнёр ODANT-WORK').trim();
        const cleanEmail = String(email || '').trim().toLowerCase();
        const cleanOwnerId = String(ownerAccountId || '').trim();

        const quotaStatus = this.getRegionPartnerQuotaStatus(regionCode);

        // Проверка ограничения 1.2.1: более 1 франшизы в одном регионе одному пользователю резервировать нельзя
        if (cleanOwnerId || cleanEmail) {
            const duplicateResv = Object.values(this.state.reservations || {}).find(r =>
                r
                && r.regionCode === quotaStatus.regionCode
                && r.status !== 'canceled'
                && r.status !== 'expired'
                && (
                    (cleanOwnerId && r.ownerAccountId === cleanOwnerId)
                    || (cleanEmail && String(r.email || '').toLowerCase() === cleanEmail)
                )
            );
            const duplicatePartner = Object.values(this.state.partners || {}).find(p =>
                p
                && p.regionCode === quotaStatus.regionCode
                && p.status !== 'revoked'
                && (
                    (cleanOwnerId && p.ownerAccountId === cleanOwnerId)
                    || (cleanEmail && String(p.email || '').toLowerCase() === cleanEmail)
                )
            );
            if (duplicateResv || duplicatePartner) {
                throw new Error(
                    `В регионе «${quotaStatus.regionName}» у вас уже есть зарезервированная или действующая франшиза `
                    + `(нельзя резервировать более 1 франшизы в одном регионе). Вы можете выбрать любой другой регион.`
                );
            }
        }

        if (quotaStatus.vacantFranchises <= 0) {
            throw new Error(
                `В регионе «${quotaStatus.regionName}» нет вакантных франшиз `
                + `(занято ${quotaStatus.occupiedFranchisesCount} из ${quotaStatus.maxPartnersQuota}, пропорционально населению ${quotaStatus.populationMillions} млн чел.)`
            );
        }

        const reservationId = 'RES-' + quotaStatus.regionCode.replace(/^RU-/, '') + '-' + crypto.randomBytes(3).toString('hex').toUpperCase();
        const depositRub = FRANCHISE_PROGRAM.reservationDepositRub;
        const remainingRub = Math.max(0, quotaStatus.franchiseFeeRub - depositRub);
        const ttlMs = Number(depositTtlMs) > 0 ? Number(depositTtlMs) : FRANCHISE_RESERVATION_TTL_MS;
        const depositDeadlineAt = now + ttlMs;
        const orderId = 'ORD-FR-' + Date.now().toString(36).toUpperCase() + '-' + crypto.randomBytes(2).toString('hex').toUpperCase();
        const invoiceNumber = 'СЧ-FR-' + new Date(now).toISOString().slice(0, 10).replace(/-/g, '') + '-' + orderId.slice(-4);
        const contractNumber = 'ДЛ-FR-' + new Date(now).getFullYear() + '-' + orderId.slice(-6);

        const reservation = {
            reservationId,
            orderId,
            ownerAccountId: cleanOwnerId,
            regionCode: quotaStatus.regionCode,
            regionName: quotaStatus.regionName,
            district: quotaStatus.district,
            companyName: effCompanyName,
            inn: String(inn || '').trim(),
            email: String(email || 'franchise@odant.org').trim(),
            phone: String(phone || '').trim(),
            contactPerson: String(contactPerson || '').trim(),
            franchiseFeeRub: quotaStatus.franchiseFeeRub,
            nonRefundableDepositRub: depositRub,
            paidInstallmentsRub: 0,
            totalPaidRub: 0,
            remainingFranchiseFeeRub: remainingRub,
            fullPaymentPeriodMonths: FRANCHISE_PROGRAM.fullPaymentPeriodMonths,
            fullPaymentDeadlineAt: now + 365 * 24 * 3600_000,
            depositDeadlineAt,
            paymentSchedule: buildFranchisePaymentSchedule({
                remainingRub,
                startMs: now,
            }),
            status: 'reserved_pending_deposit',
            depositPaid: false,
            createdAt: now,
            expiresAt: now + 365 * 24 * 3600_000,
        };

        const order = {
            orderId,
            ownerAccountId: cleanOwnerId,
            kind: 'franchise_reservation',
            reservationId,
            licenseId: reservationId,
            regionCode: quotaStatus.regionCode,
            regionName: quotaStatus.regionName,
            tierName: `Невозвратный залог за резерв франшизы (${quotaStatus.regionName})`,
            addonSeats: 1,
            years: 1,
            amountRub: depositRub,
            franchiseFeeRub: quotaStatus.franchiseFeeRub,
            depositDeadlineAt,
            invoiceNumber,
            contractNumber,
            invoiceUrl: `/api/orders/${encodeURIComponent(orderId)}/invoice`,
            items: [
                {
                    title: `Невозвратный залог за резервирование и активацию региональной франшизы ODANT-WORK (${quotaStatus.regionName}, паушальный взнос ${quotaStatus.franchiseFeeRub.toLocaleString('ru-RU')} ₽, график погашения остатка — 12 ежемесячных платежей)`,
                    quantity: 1,
                    unitPriceRub: depositRub,
                    totalRub: depositRub,
                },
            ],
            customer: {
                name: reservation.companyName,
                inn: reservation.inn,
                email: reservation.email,
                phone: reservation.phone,
            },
            status: 'pending',
            paymentId: '',
            confirmationUrl: '',
            returnUrl: returnUrl || `${this.getEffectiveHubUrl()}/#addons`,
            createdAt: now,
            paidAt: null,
        };

        this.state.reservations[reservationId] = reservation;
        this.state.orders[orderId] = order;
        this._save();

        return {
            reservation: this.getFranchiseSummary(reservationId, now),
            order,
            regionQuota: this.getRegionPartnerQuotaStatus(quotaStatus.regionCode),
        };
    }

    /**
     * Обновить способ оплаты и реквизиты юрлица для существующего заказа из Личного кабинета (и запомнить реквизиты в ЛК).
     */
    prepareOrderPayment(orderId, {
        paymentMethod = 'yookassa',
        companyName = '',
        inn = '',
        kpp = '',
        legalAddress = '',
        signerName = '',
        signerPosition = '',
        bankName = '',
        bik = '',
        bankAccount = '',
        corrAccount = '',
        phone = '',
    } = {}) {
        const order = this.state.orders[orderId];
        if (!order)
            throw new Error(`Заказ ${orderId} не найден`);
        order.paymentMethod = paymentMethod === 'invoice' ? 'invoice' : 'yookassa';
        order.customer = order.customer || {};
        const cleanComp = (companyName && !String(companyName).includes('@')) ? String(companyName).trim() : '';
        if (cleanComp) order.customer.name = cleanComp;
        if (inn) order.customer.inn = String(inn).trim();
        if (kpp !== undefined && kpp !== '') order.customer.kpp = String(kpp).trim();
        if (legalAddress !== undefined && legalAddress !== '') order.customer.legalAddress = String(legalAddress).trim();
        if (signerName !== undefined && signerName !== '') order.customer.signerName = String(signerName).trim();
        if (signerPosition !== undefined && signerPosition !== '') order.customer.signerPosition = String(signerPosition).trim();
        if (bankName !== undefined && bankName !== '') order.customer.bankName = String(bankName).trim();
        if (bik !== undefined && bik !== '') order.customer.bik = String(bik).trim();
        if (bankAccount !== undefined && bankAccount !== '') order.customer.bankAccount = String(bankAccount).trim();
        if (corrAccount !== undefined && corrAccount !== '') order.customer.corrAccount = String(corrAccount).trim();
        if (phone !== undefined && phone !== '') order.customer.phone = String(phone).trim();
        if (!order.invoiceNumber) {
            order.invoiceNumber = 'СЧ-' + new Date().toISOString().slice(0, 10).replace(/-/g, '') + '-' + orderId.slice(-4);
        }
        if (!order.contractNumber) {
            order.contractNumber = 'ДЛ-' + new Date().getFullYear() + '-' + orderId.slice(-6);
        }
        if (!order.invoiceUrl) {
            order.invoiceUrl = `/api/orders/${encodeURIComponent(orderId)}/invoice`;
        }
        if (order.reservationId && this.state.reservations[order.reservationId]) {
            if (cleanComp) this.state.reservations[order.reservationId].companyName = cleanComp;
            if (inn) this.state.reservations[order.reservationId].inn = String(inn).trim();
        }
        if (order.ownerAccountId) {
            const u = Object.values(this.state.users).find(usr => usr.userId === order.ownerAccountId);
            if (u) {
                if (cleanComp) u.companyName = cleanComp;
                if (inn) u.inn = String(inn).trim();
                if (kpp) u.kpp = String(kpp).trim();
                if (legalAddress) u.legalAddress = String(legalAddress).trim();
                if (signerName) u.signerName = String(signerName).trim();
                if (signerPosition) {
                    u.signerPosition = String(signerPosition).trim();
                    u.position = u.signerPosition;
                }
                if (bankName) u.bankName = String(bankName).trim();
                if (bik) u.bik = String(bik).trim();
                if (bankAccount) u.bankAccount = String(bankAccount).trim();
                if (corrAccount) u.corrAccount = String(corrAccount).trim();
                if (phone) u.phone = String(phone).trim();
            }
        }
        this._save();
        return order;
    }

    /**
     * Отменить резерв франшизы (до оплаты залога — пользователем, либо в любой момент — администратором).
     */
    cancelFranchiseReservation(reservationId, { byAdmin = false } = {}) {
        const resv = this.state.reservations[reservationId];
        if (!resv)
            throw new Error(`Франшиза ${reservationId} не найдена`);
        if (resv.depositPaid && !byAdmin)
            throw new Error('Залог по франшизе уже оплачен. Для расторжения обратитесь к администратору.');
        const now = Date.now();
        resv.status = 'canceled';
        resv.canceledAt = now;
        for (const ord of Object.values(this.state.orders || {})) {
            if (ord.reservationId === reservationId && ord.status !== 'paid') {
                ord.status = 'canceled';
                ord.canceledAt = now;
            }
        }
        if (resv.convertedToPartnerId && this.state.partners[resv.convertedToPartnerId] && byAdmin) {
            this.state.partners[resv.convertedToPartnerId].status = 'revoked';
        }
        this._save();
        return {
            ok: true,
            reservationId,
            regionQuota: this.getRegionPartnerQuotaStatus(resv.regionCode),
        };
    }

    /**
     * Зарегистрировать регионального партнёра-франчайзи с контролем региональной квоты (по населению)
     * и расчётом фиксированного паушального взноса (пропорционально экономике региона).
     * Если передан reservationId — конвертирует существующий резерв франшизы в действующего партнёра.
     */
    registerPartner({
        partnerId = '',
        reservationId = '',
        companyName = '',
        inn = '',
        regionCode = 'RU-SVE',
        populationMillions = null,
        email = '',
        phone = '',
        contactPerson = '',
        annualSalesRub = 0,
    } = {}) {
        const resv = reservationId ? this.state.reservations[reservationId] : null;
        if (reservationId && !resv)
            throw new Error(`Резерв франшизы ${reservationId} не найден`);
        if (resv?.convertedToPartnerId && this.state.partners[resv.convertedToPartnerId])
            return this.getPartnerSummary(resv.convertedToPartnerId);

        const effCompany = String(companyName || resv?.companyName || '').trim();
        const effRegion = String(regionCode || resv?.regionCode || 'RU-SVE').trim();
        const effInn = String(inn || resv?.inn || '').trim();
        const effEmail = String(email || resv?.email || '').trim();
        const effPhone = String(phone || resv?.phone || '').trim();
        const effContact = String(contactPerson || resv?.contactPerson || '').trim();

        if (!effCompany)
            throw new Error('Укажите наименование компании-партнёра');

        const quotaStatus = this.getRegionPartnerQuotaStatus(effRegion, populationMillions, {
            ignoreReservationId: resv?.reservationId || '',
        });
        const existing = partnerId ? this.state.partners[partnerId] : null;

        if (!existing && quotaStatus.availablePartnerSlots <= 0) {
            throw new Error(
                `В регионе «${quotaStatus.regionName}» исчерпана квота партнёров `
                + `(${quotaStatus.activePartnersCount} из ${quotaStatus.maxPartnersQuota}, `
                + `пропорционально населению ${quotaStatus.populationMillions} млн чел.)`
            );
        }

        const id = existing?.partnerId || partnerId || ('PRT-' + quotaStatus.regionCode.replace(/^RU-/, '') + '-' + crypto.randomBytes(3).toString('hex').toUpperCase());
        const discountInfo = calculatePartnerDiscount(annualSalesRub ?? existing?.annualSalesRub ?? 0);
        const now = Date.now();

        const partner = {
            partnerId: id,
            reservationId: resv?.reservationId || existing?.reservationId || '',
            companyName: effCompany,
            inn: effInn || existing?.inn || '',
            regionCode: quotaStatus.regionCode,
            regionName: quotaStatus.regionName,
            district: quotaStatus.district,
            populationMillions: quotaStatus.populationMillions,
            maxRegionPartnersQuota: quotaStatus.maxPartnersQuota,
            economicIndex: quotaStatus.economicIndex,
            franchiseFeeRub: quotaStatus.franchiseFeeRub,
            email: effEmail || existing?.email || '',
            phone: effPhone || existing?.phone || '',
            contactPerson: effContact || existing?.contactPerson || '',
            annualSalesRub: discountInfo.annualSalesRub,
            discountPercent: discountInfo.discountPercent,
            statusLevel: discountInfo.statusLevel,
            certifiedSpecialists: Array.isArray(existing?.certifiedSpecialists) ? existing.certifiedSpecialists : [],
            certifiedStatus: Boolean(existing?.certifiedStatus),
            status: existing?.status || 'active',
            createdAt: existing?.createdAt || now,
            updatedAt: now,
        };

        this.state.partners[id] = partner;
        this._ensurePartnerSupportLicense(partner, resv);
        if (resv) {
            resv.convertedToPartnerId = id;
            resv.status = 'converted';
            resv.convertedAt = now;
            resv.depositPaid = true;
            if (resv.orderId && this.state.orders[resv.orderId] && this.state.orders[resv.orderId].status === 'pending') {
                this.state.orders[resv.orderId].status = 'paid';
                this.state.orders[resv.orderId].paidAt = now;
            }
        }
        this._save();
        return this.getPartnerSummary(id);
    }

    /**
     * Внутренняя автоактивация партнёра-франчайзера при оплате невозвратного залога (100 000 ₽) или графика.
     * Не затирает статус графика резерва (`deposit_paid` / `paid_in_full`), но гарантирует наличие активного партнёра.
     */
    _activatePartnerFromReservation(resv, { now = Date.now(), restoreSuspended = false } = {}) {
        if (!resv)
            return null;
        const existingId = resv.convertedToPartnerId;
        if (existingId && this.state.partners[existingId]) {
            const p = this.state.partners[existingId];
            if (restoreSuspended && p.status === 'suspended') {
                p.status = 'active';
                p.updatedAt = now;
            }
            return this.getPartnerSummary(existingId);
        }
        const quotaStatus = this.getRegionPartnerQuotaStatus(resv.regionCode, null, {
            ignoreReservationId: resv.reservationId,
        });
        const id = 'PRT-' + quotaStatus.regionCode.replace(/^RU-/, '') + '-' + crypto.randomBytes(3).toString('hex').toUpperCase();
        const discountInfo = calculatePartnerDiscount(0);
        const partner = {
            partnerId: id,
            reservationId: resv.reservationId,
            ownerAccountId: resv.ownerAccountId || '',
            companyName: String(resv.companyName || resv.email || 'Партнёр ODANT-WORK').trim(),
            inn: String(resv.inn || '').trim(),
            regionCode: quotaStatus.regionCode,
            regionName: quotaStatus.regionName,
            district: quotaStatus.district,
            populationMillions: quotaStatus.populationMillions,
            maxRegionPartnersQuota: quotaStatus.maxPartnersQuota,
            economicIndex: quotaStatus.economicIndex,
            franchiseFeeRub: quotaStatus.franchiseFeeRub,
            email: String(resv.email || '').trim(),
            phone: String(resv.phone || '').trim(),
            contactPerson: String(resv.contactPerson || '').trim(),
            annualSalesRub: discountInfo.annualSalesRub,
            discountPercent: discountInfo.discountPercent,
            statusLevel: discountInfo.statusLevel,
            certifiedSpecialists: [],
            certifiedStatus: false,
            status: 'active',
            activatedByPaymentAt: now,
            createdAt: now,
            updatedAt: now,
        };
        this.state.partners[id] = partner;
        this._ensurePartnerSupportLicense(partner, resv);
        resv.convertedToPartnerId = id;
        resv.partnerId = id;
        resv.convertedAt = resv.convertedAt || now;
        return this.getPartnerSummary(id);
    }

    /**
     * Автоматически выпустить базовую вечную лицензию на 10 рабочих мест для сервера поддержки франчайзера.
     */
    _ensurePartnerSupportLicense(partner, resv = null) {
        if (!partner) return null;
        if (partner.supportLicenseId && this.state.licenses[partner.supportLicenseId])
            return this.state.licenses[partner.supportLicenseId];
        const seats = Number(FRANCHISE_PROGRAM.includedSupportSeats || 10);
        const ownerEmail = String(partner.email || resv?.email || '').toLowerCase();
        const ownerAccountId = String(partner.ownerAccountId || resv?.ownerAccountId || '');
        const lic = this.issueOrUpdateLicense({
            serverName: `Сервер поддержки · ${partner.companyName} (${partner.regionName || partner.regionCode})`,
            customer: {
                name: partner.companyName,
                inn: partner.inn || '',
                email: ownerEmail,
                phone: partner.phone || '',
            },
            ownerAccountId,
            ownerEmail,
            partnerId: partner.partnerId,
            baseSeats: seats,
            baseActivated: true,
            baseSku: 'WORK-FRANCHISE-SUPPORT-10',
            includedSupportTier: 'enterprise',
        });
        partner.supportLicenseId = lic.licenseId;
        return lic;
    }

    /**
     * Ручное управление франшизой и статусом партнёра из Админ-панели (/admin) поверх автоматики ЮKassa.
     */
    adminManageFranchise(reservationId, {
        action = '',
        discountPercent = undefined,
        comment = '',
    } = {}) {
        const resv = this.state.reservations[reservationId];
        if (!resv)
            throw new Error(`Франшиза ${reservationId} не найдена`);
        const now = Date.now();
        const act = String(action || '').trim().toLowerCase();

        if (act === 'revoke' || act === 'cancel') {
            return this.cancelFranchiseReservation(reservationId, { byAdmin: true });
        }

        if (act === 'suspend') {
            const partner = resv.convertedToPartnerId
                ? this.state.partners[resv.convertedToPartnerId]
                : null;
            if (partner) {
                partner.status = 'suspended';
                partner.updatedAt = now;
                if (comment) partner.adminComment = String(comment).trim();
            }
            this._save();
            return {
                ok: true,
                action: 'suspend',
                franchise: this.getFranchiseSummary(reservationId),
                partner: partner ? this.getPartnerSummary(partner.partnerId) : null,
                regionQuota: this.getRegionPartnerQuotaStatus(resv.regionCode),
            };
        }

        if (act === 'activate' || act === 'restore') {
            const partner = this._activatePartnerFromReservation(resv, { now, restoreSuspended: true });
            if (partner && this.state.partners[partner.partnerId]) {
                this.state.partners[partner.partnerId].status = 'active';
                this.state.partners[partner.partnerId].updatedAt = now;
                if (comment) this.state.partners[partner.partnerId].adminComment = String(comment).trim();
            }
            if (resv.status === 'canceled' || resv.status === 'expired') {
                resv.status = resv.remainingFranchiseFeeRub <= 0 ? 'paid_in_full' : (resv.depositPaid ? 'deposit_paid' : 'reserved_pending_deposit');
            }
            this._save();
            return {
                ok: true,
                action: 'activate',
                franchise: this.getFranchiseSummary(reservationId),
                partner: partner ? this.getPartnerSummary(partner.partnerId) : null,
                regionQuota: this.getRegionPartnerQuotaStatus(resv.regionCode),
            };
        }

        if (discountPercent !== undefined && discountPercent !== null && discountPercent !== '') {
            const partnerSummary = this._activatePartnerFromReservation(resv, { now, restoreSuspended: false });
            const p = partnerSummary ? this.state.partners[partnerSummary.partnerId] : null;
            if (p) {
                p.discountPercent = Math.max(0, Math.min(60, Number(discountPercent)));
                p.updatedAt = now;
                if (comment) p.adminComment = String(comment).trim();
            }
            this._save();
            return {
                ok: true,
                action: 'update_discount',
                franchise: this.getFranchiseSummary(reservationId),
                partner: p ? this.getPartnerSummary(p.partnerId) : null,
                regionQuota: this.getRegionPartnerQuotaStatus(resv.regionCode),
            };
        }

        throw new Error('Не указано действие ручного управления франшизой');
    }

    /**
     * Зафиксировать продажу партнёра и пересчитать партнёрскую скидку (от 10% до 50% пропорционально годовому объёму).
     */
    recordPartnerSale(partnerId, saleAmountRub = 0) {
        const p = this.state.partners[partnerId];
        if (!p)
            throw new Error(`Партнёр ${partnerId} не найден`);
        const added = Math.max(0, Number(saleAmountRub || 0));
        const newSales = Number(p.annualSalesRub || 0) + added;
        const discountInfo = calculatePartnerDiscount(newSales);
        p.annualSalesRub = discountInfo.annualSalesRub;
        p.discountPercent = discountInfo.discountPercent;
        p.statusLevel = discountInfo.statusLevel;
        p.updatedAt = Date.now();
        this._save();
        return this.getPartnerSummary(partnerId);
    }

    /**
     * Провести аттестацию и выпустить сертификат специалиста партнёра по программе обучения WORK.
     */
    certifyPartnerSpecialist({
        partnerId,
        specialistName = '',
        email = '',
        specialistEmail = '',
        trackId = '',
        trackCode = '',
        score = undefined,
        examScore = undefined,
    } = {}) {
        const p = this.state.partners[partnerId];
        if (!p)
            throw new Error(`Партнёр ${partnerId} не найден`);
        if (!specialistName)
            throw new Error('Укажите ФИО аттестуемого специалиста');

        const requestedTrack = String(trackId || trackCode || '').trim();
        let track = null;
        if (!requestedTrack || requestedTrack === 'next' || requestedTrack === 'TRK-PAK-HW') {
            const passedIds = new Set((p.certifiedSpecialists || []).map(c => c.trackId));
            track = PARTNER_TRAINING_TRACKS.find(t => t.requiredForFranchise && !passedIds.has(t.id))
                || PARTNER_TRAINING_TRACKS.find(t => !passedIds.has(t.id))
                || PARTNER_TRAINING_TRACKS[0];
        }
        else {
            track = PARTNER_TRAINING_TRACKS.find(t => t.id === requestedTrack || t.code === requestedTrack);
        }
        if (!track)
            throw new Error(`Учебный курс ${requestedTrack} не найден в программе обучения`);

        const numericScore = Number(score ?? examScore ?? 100);
        if (numericScore < track.passScore) {
            throw new Error(
                `Балл аттестации (${numericScore}) ниже проходного порога (${track.passScore}) для курса «${track.title}»`
            );
        }

        const certId = `${track.code}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
        const now = Date.now();
        const cert = {
            certificateId: certId,
            partnerId: p.partnerId,
            companyName: p.companyName,
            regionCode: p.regionCode,
            specialistName: String(specialistName).trim(),
            email: String(email || specialistEmail || '').trim(),
            trackId: track.id,
            trackCode: track.code,
            trackTitle: track.title,
            hours: track.hours,
            score: numericScore,
            issuedAt: now,
            validUntil: now + 2 * ONE_YEAR_MS,
        };

        this.state.certificates[certId] = cert;
        p.certifiedSpecialists ??= [];
        p.certifiedSpecialists.push(cert);

        // Проверяем, закрыты ли все обязательные треки для статуса сертифицированного франчайзи
        const requiredTrackIds = PARTNER_TRAINING_TRACKS.filter(t => t.requiredForFranchise).map(t => t.id);
        const passedTrackIds = new Set(p.certifiedSpecialists.map(c => c.trackId));
        p.certifiedStatus = requiredTrackIds.every(reqId => passedTrackIds.has(reqId));
        p.updatedAt = now;

        this._save();
        return {
            certificate: cert,
            partner: this.getPartnerSummary(p.partnerId),
        };
    }

    getPartnerSummary(partnerId) {
        const p = this.state.partners[partnerId];
        if (!p)
            return null;
        const discountInfo = calculatePartnerDiscount(p.annualSalesRub);
        const regionQuota = this.getRegionPartnerQuotaStatus(p.regionCode, p.populationMillions);
        return {
            ...p,
            discountPercent: discountInfo.discountPercent,
            statusLevel: discountInfo.statusLevel,
            nextTargetSalesRub: discountInfo.nextTargetSalesRub,
            regionQuota: {
                populationMillions: regionQuota.populationMillions,
                maxPartnersQuota: regionQuota.maxPartnersQuota,
                activePartnersCount: regionQuota.activePartnersCount,
                availablePartnerSlots: regionQuota.availablePartnerSlots,
            },
        };
    }

    listPartners({ regionCode = '' } = {}) {
        const list = Object.keys(this.state.partners).map(id => this.getPartnerSummary(id));
        if (regionCode)
            return list.filter(p => p.regionCode === regionCode);
        return list;
    }

    listRegionsWithQuotas() {
        return REGIONS_CATALOG.map(r => this.getRegionPartnerQuotaStatus(r.code));
    }
}
