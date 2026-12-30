/**
 * Клиентское и общее ядро Маркетплейса WORK:
 *  - упаковка и распаковка модулей (детерминированный gzip-бандл с SHA-256);
 *  - сканирование на случайно зашитые секреты;
 *  - публикация разработанного в проекте модуля в корневой реестр и обновление версий;
 *  - взаимодействие с центральным Маркетплейсом WORK и кошельком work-wallet.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import AdmZip from 'adm-zip';
import {
    DEFAULT_LICENSE_HUB_URL,
    loadOwnerTokenBinding,
    loadModuleLicenses,
    saveModuleLicenseFile,
    checkModuleLicenseSync,
} from '../license/index.js';
import { serverKeys, existingServerKeys, verify as verifyNodeSignature, sign as signNodeData, fingerprint as nodeKeyFingerprint } from '../nodes/identity.js';
import { serverId } from '../../host/server-id.js';
import { rootSystemDir } from '../../host/system-dir.js';
import {
    parseClassVersion,
    nextClassVersion,
    patchTopLevelVersion,
    insertTopLevelProperty,
} from '../../server/class/version.js';
import {
    CLASS_ARCHIVE_MANIFEST,
    buildArchiveFilename,
} from '../../server/class/archive.js';
import { isPluginTypeName } from '../../server/class/plugin-layers.js';
import { normalizeRequiresList, resolveRequiresGraph } from './dependencies.js';
import { inspectTopLevelClassScript, setTopLevelPluginDisabled, stripTopLevelPluginDisable } from '../../server/class/scaffold.js';
import { downloadFileWithRange, hashFileSha256 } from './streaming.js';
import {
    MARKETPLACE_ITEM_KINDS,
    ITEM_KIND_SPECS,
    KIND_PERMISSION_MATRIX,
    normalizeItemKind,
    itemKindForMetaDir,
    itemKindForTypeChain,
    packageExtensionForKind,
    getItemKindSpec,
    resolveInstallTarget,
    canInstallKind,
    collectWeightFiles,
    stripPrivateRoleFields,
    validateKindPackage,
    hashFileSha256Sync,
} from './kinds.js';

export * from './streaming.js';
export * from './dependencies.js';
export * from './moderation.js';
export {
    MARKETPLACE_ITEM_KINDS,
    ITEM_KIND_SPECS,
    KIND_PERMISSION_MATRIX,
    normalizeItemKind,
    itemKindForMetaDir,
    itemKindForTypeChain,
    packageExtensionForKind,
    getItemKindSpec,
    resolveInstallTarget,
    canInstallKind,
    collectWeightFiles,
    stripPrivateRoleFields,
    validateKindPackage,
    hashFileSha256Sync,
} from './kinds.js';

export const BUNDLE_FORMAT = 'work-module-bundle-v1';
export const ZIP_BUNDLE_FORMAT = 'work-class-archive';
export const PRICING_STRATEGIES = Object.freeze(['free', 'one_time', 'subscription', 'usage', 'bundle', 'trial']);
const CUSTOM_PRICING_STRATEGIES = new Map();

/** Зарегистрировать дополнительную стратегию монетизации (расширение реестра billing). */
export function registerPricingStrategy(name, handler) {
    const id = String(name || '').trim().toLowerCase();
    if (!id || typeof handler !== 'function')
        throw new Error('Укажите идентификатор и обработчик стратегии ценообразования');
    CUSTOM_PRICING_STRATEGIES.set(id, handler);
    return { ok: true, strategies: listPricingStrategies() };
}

export function listPricingStrategies() {
    return [...new Set([...PRICING_STRATEGIES, ...CUSTOM_PRICING_STRATEGIES.keys()])];
}
/** Переопределения товара из единой формы публикации (Описание, Категория, Цена): payload в params.post/body/data. */
export function parsePublicationOverrides(params = {}) {
    let post = params?.post ?? params?.body ?? params?.data;
    if (typeof post === 'string' && post.trim()) {
        try { post = JSON.parse(post); } catch { post = null; }
    }
    const src = (post && typeof post === 'object' && !Array.isArray(post)) ? post : {};
    const out = {};
    if (src.summary !== undefined)
        out.summary = String(src.summary ?? '');
    if (src.category !== undefined)
        out.category = String(src.category ?? '');
    if (src.price !== undefined && src.price !== null && src.price !== '' && Number.isFinite(Number(src.price)))
        out.price = Number(src.price);
    return out;
}

export const DEFAULT_MODULE_PRICE = 100;
export const MIN_AUTHOR_MODULE_PRICE = 100;
export const DEFAULT_COMMISSION_RATE = 0.30;
export const DEFAULT_FREE_PROJECTS = 1;
export const GRACE_PERIOD_DAYS = 7;
export const ROYALTY_HOLD_DAYS = 14;
export const MIN_WITHDRAWAL_AMOUNT = 1000;
export const PRICING_PROTOCOL = 'WORK-PLUGIN-PRICING-v1';
export const AUTHORSHIP_PROTOCOL = 'WORK-PLUGIN-AUTHOR-v1';
export const CLASS_ORIGIN_PROTOCOL = 'WORK-CLASS-ORIGIN-v1';

const DAY_MS = 24 * 60 * 60 * 1000;

function clampCommissionRate(rate) {
    const n = Number(rate);
    if (!Number.isFinite(n) || n < 0 || n > 0.9)
        return DEFAULT_COMMISSION_RATE;
    return n;
}

/**
 * Нормализовать тарифную политику плагина (блок `pricing` в class.js).
 * Дефолт: подписка 100 ₽/мес за проект, первый проект бесплатно навсегда.
 */
export function normalizePricingPolicy(raw = {}, { allowFree = false } = {}) {
    const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    // Официальность — только из доверенного серверного контекста (allowFree), не из входящего объекта тарифа.
    const official = allowFree === true;
    const requestedModel = String(src.model || '').trim().toLowerCase();
    let model = listPricingStrategies().includes(requestedModel) ? requestedModel : 'subscription';
    // Бесплатный тариф (free) — только у официальных товаров ODANT; авторский free становится разовой покупкой от 100 ₽.
    if (model === 'free' && !official)
        model = 'one_time';
    const period = src.period === 'year' ? 'year' : 'month';
    const allowedUnits = ['per_server', 'per_project', 'per_seat', 'per_request', 'per_token'];
    const unit = allowedUnits.includes(src.unit) ? src.unit : 'per_project';
    let price = Number(src.price);
    if (model === 'free')
        price = 0;
    if (!Number.isFinite(price))
        price = model === 'free' ? 0 : DEFAULT_MODULE_PRICE;
    price = Math.max(0, Math.round(price));
    if (!official && price < MIN_AUTHOR_MODULE_PRICE)
        price = DEFAULT_MODULE_PRICE;
    if (official && price < 0)
        price = 0;
    const freeProjects = unit === 'per_project'
        ? Math.max(0, Math.round(Number.isFinite(Number(src.freeProjects)) ? Number(src.freeProjects) : DEFAULT_FREE_PROJECTS))
        : 0;
    const trialDays = Math.max(0, Math.round(Number.isFinite(Number(src.trialDays)) ? Number(src.trialDays) : (model === 'trial' ? 14 : 0)));
    const yearlyDiscountPercent = Math.min(50, Math.max(0, Math.round(Number(src.yearlyDiscountPercent) || 0)));
    const basePolicy = {
        protocol: PRICING_PROTOCOL,
        model,
        period,
        unit,
        freeProjects,
        trialDays,
        price,
        currency: 'RUB',
        yearlyDiscountPercent,
        paidMajor: src.paidMajor !== false,
        official,
        updatedAt: src.updatedAt || null,
        ...(model === 'trial' ? { baseModel: src.baseModel === 'one_time' ? 'one_time' : 'subscription' } : {}),
        ...(model === 'usage' ? { unitPrice: Number(src.unitPrice ?? price) || 0 } : {}),
        ...(model === 'bundle' ? { components: Array.isArray(src.components) ? src.components : [] } : {}),
    };
    const custom = CUSTOM_PRICING_STRATEGIES.get(model);
    if (custom) {
        try {
            const extra = custom(src, basePolicy);
            if (extra && typeof extra === 'object')
                return { ...basePolicy, ...extra };
        }
        catch { /* стратегия расширения не должна ломать базовую нормализацию */ }
    }
    return basePolicy;
}

/** Разбить сумму на долю автора (70%) и комиссию платформы (30%) с опциональной долей партнёра. */
export function computePricingSplit(amount, commissionRate = DEFAULT_COMMISSION_RATE, partnerShareRate = 0) {
    const gross = Math.max(0, Math.round(Number(amount) || 0));
    const rate = clampCommissionRate(commissionRate);
    const platformShare = Math.round(gross * rate);
    const authorShare = gross - platformShare;
    const partnerRate = Math.min(1, Math.max(0, Number(partnerShareRate) || 0));
    const partnerShare = partnerRate > 0 ? Math.round(platformShare * partnerRate) : 0;
    return {
        gross,
        commissionRate: rate,
        platformShare,
        authorShare,
        partnerShare,
        platformNetShare: platformShare - partnerShare,
    };
}

/** Рассчитать стоимость лицензии плагина на заданное число проектов по его тарифной политике. */
export function computePricingQuote(rawPricing = {}, { projects = 1, allowFree = false, trialActive = false, usage = 0 } = {}) {
    const policy = normalizePricingPolicy(rawPricing, { allowFree });
    const proj = Math.max(0, Math.round(Number(projects) || 0));
    const units = policy.unit === 'per_server' ? (proj > 0 ? 1 : 0) : proj;
    const freeUnits = policy.unit === 'per_project' ? Math.min(units, policy.freeProjects) : 0;
    const billableUnits = trialActive || policy.model === 'free' ? 0 : Math.max(0, units - freeUnits);
    let amount = 0;
    if (policy.model === 'free') {
        amount = 0;
    }
    else if (policy.model === 'usage') {
        amount = Math.max(0, Math.round((Number(usage) || 0) * Number(policy.unitPrice ?? policy.price) || 0));
    }
    else if (policy.model === 'one_time' || policy.model === 'bundle' || policy.model === 'trial') {
        amount = billableUnits * policy.price;
    }
    else {
        const months = policy.period === 'year' ? 12 : 1;
        const gross = billableUnits * policy.price * months;
        const discount = policy.period === 'year' ? Math.round(gross * policy.yearlyDiscountPercent / 100) : 0;
        amount = gross - discount;
    }
    const split = computePricingSplit(amount);
    return {
        ...policy,
        projects: proj,
        units,
        freeUnits,
        billableProjects: billableUnits,
        amount: split.gross,
        ...split,
        nextChargeAt: policy.model === 'subscription' && split.gross > 0
            ? Date.now() + (policy.period === 'year' ? 365 : 30) * DAY_MS
            : null,
    };
}

/**
 * Подпись происхождения класса «при рождении»: класс создан на этом сервере и подписан ключом узла.
 * Хранится верхнеуровневым свойством `origin` в `class.js`; по ней определяется свой класс.
 */
export function signClassOrigin({ classId = '', type = '', rootDir = process.cwd() } = {}) {
    const keys = serverKeys(rootDir);
    const payload = {
        protocol: CLASS_ORIGIN_PROTOCOL,
        classId: String(classId || '').trim(),
        type: String(type || '').trim(),
        nodePublicKey: keys.publicKey,
        nodeFingerprint: nodeKeyFingerprint(keys.publicKey),
    };
    const signature = crypto.sign(null, Buffer.from(JSON.stringify(payload), 'utf8'), keys.private).toString('base64');
    return { ...payload, signedAt: Date.now(), signature };
}

/** Проверить целостность подписи происхождения класса (при указании trustedPublicKey — строго против него). */
export function verifyClassOrigin(origin = {}, trustedPublicKey = '') {
    if (!origin || typeof origin !== 'object' || !origin.signature || !origin.nodePublicKey)
        return false;
    if (origin.protocol && origin.protocol !== CLASS_ORIGIN_PROTOCOL)
        return false;
    const payload = JSON.stringify({
        protocol: origin.protocol || CLASS_ORIGIN_PROTOCOL,
        classId: String(origin.classId || ''),
        type: String(origin.type || ''),
        nodePublicKey: String(origin.nodePublicKey || ''),
        nodeFingerprint: String(origin.nodeFingerprint || nodeKeyFingerprint(origin.nodePublicKey)),
    });
    return verifyNodeSignature(payload, String(origin.signature || ''), trustedPublicKey || String(origin.nodePublicKey));
}

/**
 * Собственный ли класс: создан на этом сервере (подпись происхождения/авторства ключом этого узла) или
 * старый неподписанный свой класс (доподписывается при первой публикации). Купленные и подписанные
 * чужим ключом — не собственные.
 * @returns {{ ok: boolean, signed?: boolean, error?: string }}
 */
export function isOwnClassObject(clsObj, { rootDir = process.cwd() } = {}) {
    if (!clsObj || typeof clsObj !== 'object')
        return { ok: false, error: 'Класс не прочитан' };
    if (clsObj.marketplace && typeof clsObj.marketplace === 'object' && clsObj.marketplace.source === 'purchased')
        return { ok: false, error: 'Купленный чужой модуль нельзя выставлять на продажу' };
    if (clsObj.publishable === false)
        return { ok: false, error: 'Публикация класса из этого раздела недоступна' };
    const ownKey = existingServerKeys(rootDir)?.publicKey || '';
    const origin = clsObj.origin && typeof clsObj.origin === 'object' ? clsObj.origin : null;
    if (origin && origin.signature) {
        if (!ownKey || String(origin.nodePublicKey || '') !== ownKey || !verifyClassOrigin(origin, ownKey))
            return { ok: false, error: 'Публиковать можно только собственный класс: подпись происхождения выдана другим сервером' };
        return { ok: true, signed: true };
    }
    const author = (clsObj.marketplace && clsObj.marketplace.author) || clsObj.author || null;
    if (author && typeof author === 'object' && author.signature) {
        if (!ownKey || String(author.nodePublicKey || '') !== ownKey || !verifyPluginAuthorship(author, ownKey))
            return { ok: false, error: 'Публикация заблокирована: класс уже подписан другим ключом/аккаунтом' };
        return { ok: true, signed: true };
    }
    return { ok: true, signed: false };
}

/** Подписать авторство плагина ключом узла WORK (первая ступень: локально, до публикации в Маркетплейс). */
export function signPluginAuthorship({ pluginId = '', version = '', classObj = {}, rootDir = process.cwd(), ownerAccountId = '' } = {}) {
    const keys = serverKeys(rootDir);
    const pricing = normalizePricingPolicy(classObj?.pricing || classObj?.marketplace?.pricing || {});
    const payloadObj = {
        protocol: AUTHORSHIP_PROTOCOL,
        pluginId: String(pluginId || '').trim(),
        version: String(version ?? ''),
        nodePublicKey: keys.publicKey,
        nodeFingerprint: nodeKeyFingerprint(keys.publicKey),
        ownerAccountId: String(ownerAccountId || '').trim(),
        pricingHash: crypto.createHash('sha256').update(JSON.stringify(pricing)).digest('hex'),
    };
    const signature = crypto.sign(null, Buffer.from(JSON.stringify(payloadObj), 'utf8'), keys.private).toString('base64');
    return { ...payloadObj, signedAt: Date.now(), signature };
}

/** Проверить целостность подписи авторства (при указании trustedPublicKey — строго против него). */
export function verifyPluginAuthorship(author = {}, trustedPublicKey = '') {
    if (!author || typeof author !== 'object' || !author.signature || !author.nodePublicKey)
        return false;
    try {
        const pubB64 = trustedPublicKey || author.nodePublicKey;
        const pub = crypto.createPublicKey({ key: Buffer.from(String(pubB64), 'base64'), format: 'der', type: 'spki' });
        const payload = JSON.stringify({
            protocol: author.protocol || AUTHORSHIP_PROTOCOL,
            pluginId: String(author.pluginId || ''),
            version: String(author.version ?? ''),
            nodePublicKey: String(author.nodePublicKey || ''),
            nodeFingerprint: String(author.nodeFingerprint || nodeKeyFingerprint(author.nodePublicKey)),
            ownerAccountId: String(author.ownerAccountId || ''),
            pricingHash: String(author.pricingHash || ''),
        });
        return crypto.verify(null, Buffer.from(payload, 'utf8'), pub, Buffer.from(String(author.signature), 'base64'));
    }
    catch {
        return false;
    }
}

/**
 * Оценить состояние лицензии плагина с учётом слотов проектов, пробного периода и grace-буфера.
 * После окончания grace-буфера возвращает `allowed: false` (мягкая деградация — данные пользователя сохраняются).
 */
export function evaluatePluginLicenseState({
    pricing = {},
    license = null,
    projectsUsed = 0,
    now = Date.now(),
    trialStartedAt = 0,
    allowFree = false,
} = {}) {
    const policy = normalizePricingPolicy(pricing, { allowFree });
    const used = Math.max(0, Math.floor(Number(projectsUsed) || 0));
    const time = Number(now) || Date.now();
    let trialActive = false;
    let trialUntil = null;
    if (policy.trialDays > 0 && used > 0) {
        // Пробный период якорится к записанному старту (лицензия/явный trialStartedAt),
        // а не к моменту каждой проверки — иначе trial не истекает никогда.
        const anchor = Number(trialStartedAt) > 0 ? Number(trialStartedAt) : Number(license?.issuedAt || 0);
        trialUntil = Number(license?.trialUntil || 0) || (anchor > 0 ? anchor + policy.trialDays * DAY_MS : 0);
        trialActive = trialUntil > 0 && time <= trialUntil;
    }
    const coveredByFree = policy.unit === 'per_project' && used <= policy.freeProjects;
    const base = {
        pricing: policy,
        projectsUsed: used,
        maxProjects: license?.maxProjects != null ? Number(license.maxProjects) : null,
        expiresAt: license?.expiresAt ? Number(license.expiresAt) : null,
        trialDays: policy.trialDays,
        trialUntil,
        trialActive,
    };
    if (coveredByFree && !license)
        return { ...base, state: 'free', allowed: true, valid: true, grace: false, graceUntil: null, message: `Бесплатно в пределах ${policy.freeProjects} проекта(ов)` };
    if (trialActive)
        return { ...base, state: 'trial', allowed: true, valid: true, grace: false, graceUntil: null, message: 'Активен пробный период' };
    if (!license) {
        const needed = policy.unit === 'per_server' ? 1 : Math.max(0, used - policy.freeProjects);
        return { ...base, state: 'payment_required', allowed: false, valid: false, grace: false, graceUntil: null, billableProjects: needed, message: `Требуется лицензия плагина (проектов: ${used})` };
    }
    const expiresAt = license.expiresAt ? Number(license.expiresAt) : 0;
    if (expiresAt > 0 && time > expiresAt) {
        const graceUntil = Number(license.graceUntil || 0) || (expiresAt + GRACE_PERIOD_DAYS * DAY_MS);
        if (time <= graceUntil)
            return { ...base, state: 'grace', allowed: true, valid: true, grace: true, graceUntil, message: `Пробный/оплаченный период истёк — действует grace-период до ${new Date(graceUntil).toISOString().slice(0, 10)}` };
        return { ...base, state: 'expired', allowed: false, valid: false, grace: false, graceUntil, message: 'Лицензия плагина истекла; данные пользователя сохранены и доступны на чтение и экспорт' };
    }
    const maxProjects = license.maxProjects != null ? Number(license.maxProjects) : null;
    if (policy.unit === 'per_project' && maxProjects != null && used > maxProjects)
        return { ...base, state: 'limit_exceeded', allowed: false, valid: false, grace: false, graceUntil: null, message: `Превышен лимит проектов лицензии (${maxProjects}); подключено: ${used}` };
    if (maxProjects != null && maxProjects <= 0 && used > 0)
        return { ...base, state: 'limit_exceeded', allowed: false, valid: false, grace: false, graceUntil: null, message: 'Лицензия не покрывает ни одного проекта' };
    return { ...base, state: 'licensed', allowed: true, valid: true, grace: false, graceUntil: null, message: 'Лицензия активна' };
}

export function isZipBuffer(buf) {
    return Buffer.isBuffer(buf) && buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && (buf[2] === 0x03 || buf[2] === 0x05) && (buf[3] === 0x04 || buf[3] === 0x06);
}

/** Папки, которые никогда не попадают в публикацию и пакет маркетплейса. */
export const EXCLUDED_DIR_NAMES = Object.freeze(new Set([
    '#secret',
    '#system',
    '#weights',
    '#datasets',
    '#adapters',
    'node_modules',
    '.git',
    '.svn',
    '.data',
    '.index',
    '.RAG',
    'logs',
    'history',
]));

/** Файлы, которые никогда не попадают в публикацию и пакет маркетплейса. */
export const EXCLUDED_FILE_RE = /(\.db(-wal|-shm)?$|\.env(\.|$)|\.gguf$|\.safetensors$|\.onnx$|\.bin$|\.pt$|\.ckpt$)/i;

const BASIS_META_SKIP = new Set(['$folder', '$file', '$handler']);

const SECRET_SCAN_RULES = Object.freeze([
    { id: 'private-key', label: 'Приватный криптоключ PEM', re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/ },
    { id: 'owner-token', label: 'Токен владельца WORK (owk1)', re: /\bowk1\.[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{12,}\b/ },
    { id: 'openai-key', label: 'API-ключ sk-...', re: /\bsk-(?:proj-)?[A-Za-z0-9_-]{24,}\b/ },
    { id: 'github-pat', label: 'GitHub токен', re: /\bgh[pousr]_[A-Za-z0-9]{24,}\b/ },
    { id: 'yandex-oauth', label: 'Яндекс OAuth-токен', re: /\by0_[A-Za-z0-9_-]{24,}\b/ },
    { id: 'yandex-api', label: 'Яндекс API-ключ', re: /\bAQVN[A-Za-z0-9_-]{24,}\b/ },
    { id: 'tg-bot-token', label: 'Токен Telegram-бота', re: /\b\d{8,10}:AA[A-Za-z0-9_-]{30,}\b/ },
    { id: 'aws-key', label: 'AWS Access Key', re: /\bAKIA[0-9A-Z]{16}\b/ },
]);

const TEXT_SCAN_EXT_RE = /\.(js|mjs|cjs|json|md|txt|html|css|yml|yaml|xml|env|ini|toml|sh|ps1)$/i;

/** Безопасно нормализовать идентификатор модуля для маркетплейса. */
export function slugifyModuleId(raw = '') {
    const map = {
        а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z',
        и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r',
        с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sch',
        ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya',
    };
    const low = String(raw || '').trim().toLowerCase();
    let out = '';
    for (const ch of low) {
        if (ch in map) out += map[ch];
        else if (/[a-z0-9._-]/.test(ch)) out += ch;
        else if (ch === '/' || ch === '\\' || ch === ' ') out += '-';
    }
    return out.replace(/-+/g, '-').replace(/^-|-$/g, '') || 'module';
}

/** Найти имя метапапки класса внутри директории (по канону — единственная папка `$тип`). */
export function findMetaDirName(dirPath) {
    try {
        if (!dirPath || !fs.existsSync(dirPath))
            return '';
        for (const ent of fs.readdirSync(dirPath, { withFileTypes: true })) {
            if (ent.isDirectory() && ent.name.startsWith('$') && !BASIS_META_SKIP.has(ent.name))
                return ent.name;
        }
    }
    catch { /* ignore */ }
    return '';
}

/** Прочитать объект class.js (или вернуть пустой объект) без побочных эффектов. */
export async function readClassObject(classJsPath) {
    if (!classJsPath || !fs.existsSync(classJsPath))
        return {};
    const raw = fs.readFileSync(classJsPath, 'utf-8');
    if (globalThis.FS?.$class?.importScript) {
        try {
            return (await globalThis.FS.$class.importScript(raw, classJsPath)) || {};
        }
        catch { /* fallback ниже */ }
    }
    try {
        const cleaned = raw
            .replace(/^\s*import\s+[\s\S]*?;\s*/gm, '')
            .replace(/export\s+default\s+/, 'return ');
        const fn = new Function(cleaned);
        return fn() || {};
    }
    catch {
        return {};
    }
}

/** Сериализовать объект в валидный `export default ...` для class.js. */
export function serializeClassObject(obj) {
    if (globalThis.FS?.$class?.toScript)
        return `export default ${globalThis.FS.$class.toScript(obj)}\n`;
    return `export default ${JSON.stringify(obj, null, 2)};\n`;
}

/** Инкремент версии класса/плагина (`0 → 1 → 2…`; для формата `X.Y.Z` поднимает указанную часть). */
export function bumpSemver(version = 0, part = 'patch') {
    const intVer = parseClassVersion(version);
    if (intVer != null)
        return String(intVer + 1);
    const m = String(version || '').trim().match(/^(\d+)\.(\d+)\.(\d+)/);
    if (!m)
        return '1';
    let major = Number(m[1]);
    let minor = Number(m[2]);
    let patch = Number(m[3]);
    if (part === 'major') {
        major += 1; minor = 0; patch = 0;
    }
    else if (part === 'minor') {
        minor += 1; patch = 0;
    }
    else {
        patch += 1;
    }
    return `${major}.${minor}.${patch}`;
}

/** Сравнить две версии (поддерживает целые номера `0, 1, 2…` и формат `X.Y.Z`): -1 (a < b), 0 (a == b), 1 (a > b). */
export function compareSemver(a = '0', b = '0') {
    const ia = parseClassVersion(a);
    const ib = parseClassVersion(b);
    if (ia != null && ib != null)
        return ia > ib ? 1 : (ia < ib ? -1 : 0);
    const pa = String(a ?? '0').split('.').map(n => Number.parseInt(n, 10) || 0);
    const pb = String(b ?? '0').split('.').map(n => Number.parseInt(n, 10) || 0);
    const len = Math.max(3, pa.length, pb.length);
    for (let i = 0; i < len; i++) {
        if ((pa[i] || 0) > (pb[i] || 0)) return 1;
        if ((pa[i] || 0) < (pb[i] || 0)) return -1;
    }
    return 0;
}

/** Нормализовать метаданные блока `marketplace` в `class.js`. */
export function normalizeMarketplaceMeta(raw = {}, fallback = {}) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const allowFree = Boolean(fallback.allowFree || src.official === true);
    const parsedPrice = Number(src.price);
    let price = Number.isFinite(parsedPrice) ? Math.round(parsedPrice) : DEFAULT_MODULE_PRICE;
    if (!allowFree && price < MIN_AUTHOR_MODULE_PRICE)
        price = DEFAULT_MODULE_PRICE;
    if (allowFree && price < 0)
        price = 0;

    const moduleId = String(src.moduleId || fallback.moduleId || slugifyModuleId(fallback.relPath || fallback.id || '')).trim();
    const rawVer = (src.version !== undefined && src.version !== null && src.version !== '')
        ? src.version
        : ((fallback.version !== undefined && fallback.version !== null && fallback.version !== '') ? fallback.version : 0);
    const rawRequires = Array.isArray(src.requires) ? src.requires : (Array.isArray(fallback.requires) ? fallback.requires : []);
    const requires = [...new Set(rawRequires.map(r => slugifyModuleId(r)).filter(Boolean))];
    return {
        forSale: src.forSale === true,
        price,
        version: String(rawVer).trim(),
        summary: String(src.summary ?? fallback.summary ?? '').trim(),
        category: String(src.category || fallback.category || '').trim(),
        moduleId,
        authorAccountId: String(src.authorAccountId || fallback.authorAccountId || '').trim(),
        authorName: String(src.authorName || fallback.authorName || '').trim(),
        source: String(src.source || fallback.source || 'local').trim(), // 'local' | 'purchased' | 'official'
        official: src.official === true || fallback.official === true,
        licenseRequired: src.licenseRequired === true || src.source === 'purchased',
        publishedAt: src.publishedAt || fallback.publishedAt || null,
        updatedAt: src.updatedAt || null,
        tags: Array.isArray(src.tags) ? src.tags.map(t => String(t).trim()).filter(Boolean) : [],
        pricing: normalizePricingPolicy(src.pricing || fallback.pricing || {}, { allowFree }),
        requires,
        author: src.author && typeof src.author === 'object' ? src.author : (fallback.author && typeof fallback.author === 'object' ? fallback.author : null),
        authorSignatureVerified: src.author && typeof src.author === 'object' ? verifyPluginAuthorship(src.author) : false,
        kind: normalizeItemKind(src.kind || fallback.kind || 'plugin'),
        provider: String(src.provider || fallback.provider || '').trim(),
    };
}

/** Проверить, является ли путь/сегмент исключённым из публикации. */
export function isExcludedRelativePath(relPosix = '') {
    const segs = String(relPosix || '').split('/').filter(Boolean);
    for (const seg of segs) {
        if (EXCLUDED_DIR_NAMES.has(seg))
            return true;
    }
    const base = segs.at(-1) || '';
    if (EXCLUDED_FILE_RE.test(base))
        return true;
    return false;
}

/** Просканировать директорию модуля на случайно зашитые токены/ключи. */
export function scanDirectoryForSecrets(dirPath) {
    const findings = [];
    if (!dirPath || !fs.existsSync(dirPath))
        return findings;

    const walk = (curDir, relPrefix) => {
        for (const ent of fs.readdirSync(curDir, { withFileTypes: true })) {
            const rel = relPrefix ? `${relPrefix}/${ent.name}` : ent.name;
            if (ent.isDirectory()) {
                if (EXCLUDED_DIR_NAMES.has(ent.name))
                    continue;
                walk(path.join(curDir, ent.name), rel);
                continue;
            }
            if (!ent.isFile() || EXCLUDED_FILE_RE.test(ent.name) || !TEXT_SCAN_EXT_RE.test(ent.name))
                continue;
            const abs = path.join(curDir, ent.name);
            let st;
            try { st = fs.statSync(abs); } catch { continue; }
            if (st.size > 2 * 1024 * 1024)
                continue;
            let text = '';
            try { text = fs.readFileSync(abs, 'utf-8'); } catch { continue; }
            const lines = text.split(/\r?\n/);
            for (let i = 0; i < lines.length; i++) {
                const line = lines[i];
                for (const rule of SECRET_SCAN_RULES) {
                    if (rule.re.test(line)) {
                        findings.push({
                            file: rel,
                            line: i + 1,
                            rule: rule.id,
                            label: rule.label,
                        });
                    }
                }
            }
        }
    };
    walk(dirPath, '');
    return findings;
}

/** Собрать список всех публикуемых и исключённых файлов модуля. */
export function collectModuleFiles(moduleDir, { includeWeights = false } = {}) {
    const included = [];
    const excluded = [];
    if (!moduleDir || !fs.existsSync(moduleDir))
        return { included, excluded };

    const walk = (curDir, relPrefix) => {
        const entries = fs.readdirSync(curDir, { withFileTypes: true })
            .sort((a, b) => a.name.localeCompare(b.name));
        for (const ent of entries) {
            const rel = relPrefix ? `${relPrefix}/${ent.name}` : ent.name;
            const abs = path.join(curDir, ent.name);
            if (ent.isDirectory()) {
                if (EXCLUDED_DIR_NAMES.has(ent.name) && !(includeWeights && ent.name === '#weights')) {
                    excluded.push({ path: rel + '/', reason: 'Исключённая системная/секретная папка' });
                    continue;
                }
                walk(abs, rel);
                continue;
            }
            if (!ent.isFile())
                continue;
            if (EXCLUDED_FILE_RE.test(ent.name) && !includeWeights) {
                excluded.push({ path: rel, reason: 'Исключённый тип файла (БД/веса/секреты)' });
                continue;
            }
            const buf = fs.readFileSync(abs);
            const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
            included.push({ path: rel, abs, size: buf.length, sha256, buffer: buf });
        }
    };
    walk(moduleDir, '');
    return { included, excluded };
}

/**
 * Для распространяемого плагина убираем верхнеуровневый disabled:true из корневого class.js:
 * в архиве/пакете плагин активен по умолчанию, выключается уже после установки в точке.
 */
function stripPluginDisabledFromIncluded(included, metaDir) {
    if (!isPluginTypeName(metaDir))
        return included;
    const rootClassRel = `${metaDir}/class.js`;
    return (included || []).map(f => {
        if (!f || f.path !== rootClassRel)
            return f;
        const rawText = f.buffer.toString('utf-8');
        const text = stripTopLevelPluginDisable(rawText);
        if (text === rawText)
            return f;
        const buffer = Buffer.from(text, 'utf-8');
        return { ...f, buffer, size: buffer.length, sha256: crypto.createHash('sha256').update(buffer).digest('hex') };
    });
}

/** Упаковать директорию модуля в детерминированный gzip-бандл с контрольными суммами. */
export function packModuleBundle(moduleDir, meta = {}) {
    const { included: rawIncluded, excluded } = collectModuleFiles(moduleDir);
    const metaDir = findMetaDirName(moduleDir) || '';
    const included = stripPluginDisabledFromIncluded(rawIncluded, metaDir);
    if (!included.length)
        throw new Error('Директория модуля пуста — нечего упаковывать');
    const files = included.map(f => ({
        path: f.path,
        size: f.size,
        sha256: f.sha256,
        contentBase64: f.buffer.toString('base64'),
    }));
    const manifestHash = crypto.createHash('sha256')
        .update(JSON.stringify(files.map(f => [f.path, f.sha256])))
        .digest('hex');
    const bundleObj = {
        format: BUNDLE_FORMAT,
        moduleId: String(meta.moduleId || ''),
        version: String(meta.version ?? 1),
        meta: {
            label: String(meta.label || ''),
            icon: String(meta.icon || ''),
            color: String(meta.color || ''),
            category: String(meta.category || ''),
            summary: String(meta.summary || ''),
            price: Number(meta.price ?? DEFAULT_MODULE_PRICE),
            authorAccountId: String(meta.authorAccountId || ''),
            authorName: String(meta.authorName || ''),
            official: Boolean(meta.official),
            folderName: String(meta.folderName || path.basename(moduleDir)),
        },
        bundleSha256: manifestHash,
        packedAt: Date.now(),
        files,
    };
    const jsonBuf = Buffer.from(JSON.stringify(bundleObj), 'utf-8');
    const gzipBuf = zlib.gzipSync(jsonBuf, { level: 9 });
    return {
        gzipBuffer: gzipBuf,
        gzipBase64: gzipBuf.toString('base64'),
        bundleSha256: manifestHash,
        fileCount: files.length,
        sizeBytes: gzipBuf.length,
        excluded,
        bundleObj,
    };
}

/**
 * Упаковать директорию модуля в единый канонический `.zip` (`work-class-archive`)
 * с манифестом `.work-class-archive.json`, SHA-256 и информативным именем файла без секретов.
 */
export function packModuleZip(moduleDir, meta = {}) {
    const kind = normalizeItemKind(meta.kind);
    const includeWeights = meta.includeWeights === true && meta.streamWeights !== true;
    const raw = collectModuleFiles(moduleDir, { includeWeights });
    let included = raw.included;
    const excluded = raw.excluded;
    if (!included.length)
        throw new Error('Директория модуля пуста — нечего упаковывать');
    const metaDir = findMetaDirName(moduleDir) || '';
    included = stripPluginDisabledFromIncluded(included, metaDir);
    if (kind === 'role') {
        included = included
            .filter(f => !/(^|\/)ai\/memory\.md$/i.test(f.path) && !/(^|\/)delegations\.json$/i.test(f.path))
            .map(f => {
                if (!f.path.endsWith('class.js') || !String(f.buffer).includes('#security'))
                    return f;
                const text = stripPrivateRoleFields(f.buffer.toString('utf-8'));
                const buffer = Buffer.from(text, 'utf-8');
                return { ...f, size: buffer.length, buffer, sha256: crypto.createHash('sha256').update(buffer).digest('hex') };
            });
    }
    const validation = validateKindPackage(kind, included);
    if (!validation.ok && (kind === 'skill' || kind === 'agent'))
        throw new Error(validation.errors.join('; '));
    const folderName = String(meta.folderName || path.basename(moduleDir));
    const version = String(meta.version ?? 1);
    const weightFiles = kind === 'model'
        ? collectWeightFiles(moduleDir).map(w => ({ path: w.path, size: w.size, sha256: w.sha256 }))
        : [];
    const filesSha = included.map(f => [f.path, f.sha256]);
    const bundleSha256 = crypto.createHash('sha256')
        .update(JSON.stringify(filesSha))
        .digest('hex');

    const zip = new AdmZip();
    for (const f of included)
        zip.addFile(f.path, f.buffer);

    const installTarget = resolveInstallTarget(kind, {
        folderName,
        moduleId: meta.moduleId,
        provider: meta.provider,
        hasHandlers: included.some(f => /^([^/]+\.md\/)?handlers\//.test(f.path) || /(^|\/)handlers\//.test(f.path)),
    });
    const manifest = {
        format: ZIP_BUNDLE_FORMAT,
        version: 1,
        type: metaDir || '$class',
        id: folderName,
        label: String(meta.label || folderName),
        classVersion: version,
        exportedAt: new Date().toISOString(),
        layers: { code: true, children: true, data: false, secrets: false, memoryLogs: false, weights: weightFiles.length > 0 },
        marketplace: {
            moduleId: String(meta.moduleId || slugifyModuleId(folderName)),
            kind,
            version,
            category: String(meta.category || ''),
            summary: String(meta.summary || ''),
            price: Number(meta.price ?? DEFAULT_MODULE_PRICE),
            pricing: normalizePricingPolicy(meta.pricing || {}, { allowFree: Boolean(meta.official) }),
            requires: Array.isArray(meta.requires) ? [...new Set(meta.requires.map(r => slugifyModuleId(r)).filter(Boolean))] : [],
            authorAccountId: String(meta.authorAccountId || ''),
            authorName: String(meta.authorName || ''),
            author: meta.author && typeof meta.author === 'object' ? meta.author : null,
            official: Boolean(meta.official),
            folderName,
            archiveFormat: 'work-plugin-package',
            bundleSha256,
            filesSha256: Object.fromEntries(filesSha),
            target: installTarget,
            weights: weightFiles,
            dependenciesMode: Array.isArray(meta.requires) && meta.requires.length ? 'resolver' : 'none',
        },
    };
    zip.addFile(CLASS_ARCHIVE_MANIFEST, Buffer.from(JSON.stringify(manifest, null, 2), 'utf-8'));

    const zipBuffer = zip.toBuffer();
    const archiveFilename = buildArchiveFilename({
        type: metaDir || '$class',
        id: folderName,
        version,
        hasSecrets: false,
        hasData: false,
    });
    return {
        zipBuffer,
        zipBase64: zipBuffer.toString('base64'),
        gzipBuffer: zipBuffer,
        gzipBase64: zipBuffer.toString('base64'),
        archiveFilename,
        bundleSha256,
        fileCount: included.length,
        sizeBytes: zipBuffer.length,
        excluded,
        manifest,
        weights: weightFiles,
        kind,
        installTarget,
    };
}

/**
 * Собрать релиз товара на диске: лёгкий ZIP-пакет и отдельные потоковые файлы весов
 * в одном каталоге релиза (без чтения гигабайтных весов в память).
 */
export async function packModuleReleaseToDir(moduleDir, outDir, meta = {}) {
    const packed = packModuleZip(moduleDir, { ...meta, streamWeights: true });
    await fs.promises.mkdir(outDir, { recursive: true });
    const zipFile = path.join(outDir, packed.archiveFilename || 'package.zip');
    await fs.promises.writeFile(zipFile, packed.zipBuffer);
    const weightFiles = [];
    if (packed.kind === 'model') {
        const rawWeights = collectWeightFiles(moduleDir);
        for (const w of rawWeights) {
            const rel = String(w.path || '').replace(/\\/g, '/').replace(/^\/+/, '');
            if (!rel || rel.includes('..'))
                continue;
            const dest = path.join(outDir, 'weights', rel);
            await fs.promises.mkdir(path.dirname(dest), { recursive: true });
            await pipeline(fs.createReadStream(w.abs), fs.createWriteStream(dest));
            weightFiles.push({ path: rel, file: `weights/${rel}`, size: w.size, sha256: w.sha256 });
        }
        packed.manifest.marketplace.weights = weightFiles;
        packed.manifest.marketplace.streaming = { range: true, chunked: true };
        const manifestFile = path.join(outDir, 'release-manifest.json');
        await fs.promises.writeFile(manifestFile, JSON.stringify({
            format: 'work-market-release-v1',
            moduleId: packed.manifest.marketplace.moduleId,
            version: packed.manifest.marketplace.version,
            kind: packed.kind,
            archive: path.basename(zipFile),
            archiveSha256: crypto.createHash('sha256').update(packed.zipBuffer).digest('hex'),
            weights: weightFiles,
        }, null, 2), 'utf-8');
        return { ...packed, zipFile, releaseDir: outDir, weightFiles };
    }
    return { ...packed, zipFile, releaseDir: outDir, weightFiles: [] };
}

function readExistingMarketplaceHashesSync(absTarget) {
    try {
        const metaDir = findMetaDirName(absTarget);
        if (!metaDir)
            return {};
        const clsFile = path.join(absTarget, metaDir, 'class.js');
        if (!fs.existsSync(clsFile))
            return {};
        const raw = fs.readFileSync(clsFile, 'utf-8')
            .replace(/^\s*import\s+[\s\S]*?;\s*/gm, '')
            .replace(/export\s+default\s+/, 'return ');
        const obj = (new Function(raw))() || {};
        return obj?.marketplace?.filesSha256 && typeof obj.marketplace.filesSha256 === 'object'
            ? obj.marketplace.filesSha256
            : {};
    }
    catch {
        return {};
    }
}

function sameBytesFile(filePath, buf) {
    try {
        const st = fs.statSync(filePath);
        if (st.size !== buf.length)
            return false;
        return crypto.timingSafeEqual(crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest(), crypto.createHash('sha256').update(buf).digest());
    }
    catch {
        return false;
    }
}

/** Проверить и распаковать пакет модуля — поддерживает единый `.zip` (`work-class-archive`) и gzip-бандл. */
export function unpackModuleBundle(gzipInput, targetDir, {
    preserveSecrets = true,
    patchMarketplaceMeta = null,
    protectLocalChanges = false,
    stripPluginDisabled = false,
    preserveExistingPluginDisabled = false,
} = {}) {
    const rawBuf = Buffer.isBuffer(gzipInput)
        ? gzipInput
        : Buffer.from(String(gzipInput || ''), 'base64');

    const absTarget = path.resolve(targetDir);
    fs.mkdirSync(absTarget, { recursive: true });
    const written = [];
    const preserved = [];
    let existingPluginDisabled = false;
    if (preserveExistingPluginDisabled) {
        const existingMeta = findMetaDirName(absTarget);
        if (existingMeta && isPluginTypeName(existingMeta)) {
            const existingClass = path.join(absTarget, existingMeta, 'class.js');
            try {
                existingPluginDisabled = fs.existsSync(existingClass)
                    && inspectTopLevelClassScript(fs.readFileSync(existingClass, 'utf-8')).disabled === true;
            }
            catch { existingPluginDisabled = false; }
        }
    }
    const existingHashes = protectLocalChanges ? readExistingMarketplaceHashesSync(absTarget) : {};
    const shouldPreserveLocal = (rel, dest, buf) => {
        if (!protectLocalChanges || !fs.existsSync(dest))
            return false;
        const baseHash = String(existingHashes[rel] || '').toLowerCase();
        if (!baseHash)
            return false;
        const currentSha = crypto.createHash('sha256').update(fs.readFileSync(dest)).digest('hex');
        if (currentSha === baseHash)
            return false;
        // Файл изменён клиентом относительно установленной версии — не затираем молча
        return !sameBytesFile(dest, buf);
    };
    let outModuleId = '';
    let outVersion = '1';
    let outMeta = {};
    let outSha = '';

    if (isZipBuffer(rawBuf)) {
        const zip = new AdmZip(rawBuf);
        const entries = zip.getEntries().filter(e => !e.isDirectory);
        let manifest = null;
        const mEnt = entries.find(e => e.entryName.replace(/\\/g, '/').replace(/^\/+/, '') === CLASS_ARCHIVE_MANIFEST);
        if (mEnt) {
            try { manifest = JSON.parse(mEnt.getData().toString('utf-8')); } catch { manifest = null; }
        }
        const fileShaMap = manifest?.marketplace?.filesSha256 || {};
        const computedPairs = [];
        for (const e of entries) {
            const rel = String(e.entryName || '').replace(/\\/g, '/').replace(/^\/+/, '');
            if (!rel || rel === CLASS_ARCHIVE_MANIFEST)
                continue;
            if (rel.includes('..') || path.isAbsolute(rel))
                throw new Error(`Небезопасный путь в архиве модуля: ${rel}`);
            if (preserveSecrets && isExcludedRelativePath(rel))
                continue;
            const buf = e.getData();
            const actualSha = crypto.createHash('sha256').update(buf).digest('hex');
            if (fileShaMap[rel] && fileShaMap[rel] !== actualSha)
                throw new Error(`Повреждён файл архива модуля: ${rel}`);
            computedPairs.push([rel, actualSha]);
            const dest = path.resolve(absTarget, rel);
            if (!dest.startsWith(absTarget + path.sep) && dest !== absTarget)
                throw new Error(`Выход за пределы каталога модуля: ${rel}`);
            if (shouldPreserveLocal(rel, dest, buf)) {
                preserved.push(rel);
                continue;
            }
            fs.mkdirSync(path.dirname(dest), { recursive: true });
            fs.writeFileSync(dest, buf);
            written.push(rel);
        }
        computedPairs.sort((a, b) => a[0].localeCompare(b[0]));
        const expectedSha = crypto.createHash('sha256').update(JSON.stringify(computedPairs)).digest('hex');
        if (manifest?.marketplace?.bundleSha256 && Object.keys(fileShaMap).length === computedPairs.length && expectedSha !== manifest.marketplace.bundleSha256)
            throw new Error('Нарушена контрольная сумма архива модуля (bundleSha256)');
        outModuleId = String(manifest?.marketplace?.moduleId || manifest?.id || '');
        outVersion = String(manifest?.marketplace?.version || manifest?.classVersion || '1');
        outMeta = manifest?.marketplace || {};
        outSha = manifest?.marketplace?.bundleSha256 || expectedSha;
    }
    else {
        const rawJson = zlib.gunzipSync(rawBuf).toString('utf-8');
        const bundle = JSON.parse(rawJson);
        if (!bundle || bundle.format !== BUNDLE_FORMAT || !Array.isArray(bundle.files))
            throw new Error('Некорректный формат пакета модуля Маркетплейса');

        const expectedHash = crypto.createHash('sha256')
            .update(JSON.stringify(bundle.files.map(f => [f.path, f.sha256])))
            .digest('hex');
        if (bundle.bundleSha256 && expectedHash !== bundle.bundleSha256)
            throw new Error('Нарушена контрольная сумма пакета модуля (bundleSha256)');

        for (const f of bundle.files) {
            const rel = String(f.path || '').replace(/\\/g, '/').replace(/^\/+/, '');
            if (!rel || rel.includes('..') || path.isAbsolute(rel))
                throw new Error(`Небезопасный путь в пакете модуля: ${rel}`);
            if (preserveSecrets && isExcludedRelativePath(rel))
                continue;
            const buf = Buffer.from(String(f.contentBase64 || ''), 'base64');
            const actualSha = crypto.createHash('sha256').update(buf).digest('hex');
            if (f.sha256 && actualSha !== f.sha256)
                throw new Error(`Повреждён файл пакета модуля: ${rel}`);
            const dest = path.resolve(absTarget, rel);
            if (!dest.startsWith(absTarget + path.sep) && dest !== absTarget)
                throw new Error(`Выход за пределы каталога модуля: ${rel}`);
            if (shouldPreserveLocal(rel, dest, buf)) {
                preserved.push(rel);
                continue;
            }
            fs.mkdirSync(path.dirname(dest), { recursive: true });
            fs.writeFileSync(dest, buf);
            written.push(rel);
        }
        outModuleId = String(bundle.moduleId || '');
        outVersion = String(bundle.version || '1');
        outMeta = bundle.meta || {};
        outSha = expectedHash;
    }

    // При необходимости обновляем блок marketplace в корневом class.js установленного модуля
    if (patchMarketplaceMeta && typeof patchMarketplaceMeta === 'object') {
        const metaDir = findMetaDirName(absTarget);
        const classFilePreserved = metaDir && preserved.some(p => p === `${metaDir}/class.js` || p.endsWith(`/${metaDir}/class.js`));
        if (metaDir && !classFilePreserved) {
            const clsFile = path.join(absTarget, metaDir, 'class.js');
            if (fs.existsSync(clsFile)) {
                const raw = fs.readFileSync(clsFile, 'utf-8');
                let obj = {};
                try {
                    const cleaned = raw
                        .replace(/^\s*import\s+[\s\S]*?;\s*/gm, '')
                        .replace(/export\s+default\s+/, 'return ');
                    obj = (new Function(cleaned))() || {};
                }
                catch { obj = {}; }
                if (obj && typeof obj === 'object') {
                    obj.marketplace = {
                        ...(obj.marketplace && typeof obj.marketplace === 'object' ? obj.marketplace : {}),
                        ...patchMarketplaceMeta,
                    };
                    // Если в исходнике были import-строки — сохраняем их наверху
                    const imports = (raw.match(/^\s*import\s+[\s\S]*?;\s*/gm) || []).join('');
                    fs.writeFileSync(clsFile, imports + serializeClassObject(obj), 'utf-8');
                }
            }
        }
    }

    // Состояние активности плагина: свежая установка снимает disabled:true из пакета;
    // обновление существующей копии сохраняет её состояние (включая выключенную BOSS-ом).
    const pluginMeta = findMetaDirName(absTarget);
    if (pluginMeta && isPluginTypeName(pluginMeta) && (stripPluginDisabled || preserveExistingPluginDisabled)) {
        const clsFile = path.join(absTarget, pluginMeta, 'class.js');
        const classPreserved = preserved.some(p => p === `${pluginMeta}/class.js` || p.endsWith(`/${pluginMeta}/class.js`));
        if (fs.existsSync(clsFile) && !classPreserved) {
            const raw = fs.readFileSync(clsFile, 'utf-8');
            let next = stripTopLevelPluginDisable(raw);
            if (preserveExistingPluginDisabled && existingPluginDisabled)
                next = setTopLevelPluginDisabled(next);
            if (next !== raw)
                fs.writeFileSync(clsFile, next, 'utf-8');
        }
    }

    return {
        moduleId: outModuleId,
        version: outVersion,
        meta: outMeta,
        pricing: outMeta?.pricing || null,
        requires: Array.isArray(outMeta?.requires) ? outMeta.requires : [],
        author: outMeta?.author || null,
        bundleSha256: outSha,
        writtenFiles: written,
        preservedFiles: preserved,
        localConflicts: preserved,
        targetDir: absTarget,
    };
}

/** Подготовить предпросмотр публикации проектного модуля в корневой реестр. */
export async function previewPublishModule(projectModuleDir) {
    const metaDir = findMetaDirName(projectModuleDir);
    if (!metaDir)
        throw new Error('В выбранной папке не найдена метапапка класса');
    const clsFile = path.join(projectModuleDir, metaDir, 'class.js');
    const clsObj = await readClassObject(clsFile);
    const { included, excluded } = collectModuleFiles(projectModuleDir);
    const secretFindings = scanDirectoryForSecrets(projectModuleDir);
    const staticFields = Array.isArray(clsObj?.METADATA?.STATIC) ? clsObj.METADATA.STATIC : [];
    const filledStaticValues = [];
    for (const f of staticFields) {
        if (!f?.id || f.secret || f.isSecret === true)
            continue;
        if (['label', 'icon', 'color', 'description'].includes(f.id))
            continue;
        const val = clsObj[f.id];
        if (val != null && String(val).trim() !== '') {
            filledStaticValues.push({
                id: f.id,
                label: f.label || f.id,
                valuePreview: String(val).slice(0, 80),
            });
        }
    }
    const allowFree = Boolean(clsObj?.marketplace?.official === true);
    const pricing = normalizePricingPolicy(clsObj?.pricing || clsObj?.marketplace?.pricing || {}, { allowFree });
    const rawRequires = Array.isArray(clsObj?.requires) ? clsObj.requires : (Array.isArray(clsObj?.marketplace?.requires) ? clsObj.marketplace.requires : []);
    return {
        metaDir,
        label: clsObj.label || path.basename(projectModuleDir),
        icon: clsObj.icon || '',
        ancestor: clsObj.ancestor || '',
        marketplace: clsObj.marketplace || null,
        pricing,
        pricingQuote: computePricingQuote(pricing, { projects: 2, allowFree }),
        requires: [...new Set(rawRequires.map(r => slugifyModuleId(r)).filter(Boolean))],
        version: String(clsObj.version ?? clsObj.marketplace?.version ?? 0),
        readmePresent: fs.existsSync(path.join(projectModuleDir, metaDir, 'readme.md')) || fs.existsSync(path.join(projectModuleDir, 'readme.md')),
        includedFiles: included.map(f => ({ path: f.path, size: f.size })),
        excludedFiles: excluded,
        filledStaticValues,
        secretFindings,
    };
}

/**
 * Опубликовать модуль, разработанный в проекте-песочнице, в корневой реестр модулей
 * (или обновить уже опубликованный оригинал с поднятием версии).
 * Секреты (#secret), системные файлы, БД и логи не переносятся.
 * Проектному модулю прописывается `ancestor` на опубликованный оригинал.
 */
export async function publishProjectModuleToRoot({
    projectModuleDir,
    modulesRootDir,
    modulesRootPath,
    targetGroup = '',
    targetId = '',
    clearStaticValues = true,
    keepStaticFieldIds = [],
    bumpVersion = false,
    versionPart = 'patch',
    marketplaceOverrides = {},
} = {}) {
    if (!projectModuleDir || !fs.existsSync(projectModuleDir))
        throw new Error('Исходная папка модуля в проекте не найдена');
    if (!modulesRootDir)
        throw new Error('Не указан корневой каталог модулей');

    const metaDir = findMetaDirName(projectModuleDir);
    if (!metaDir)
        throw new Error('В исходной папке отсутствует метапапка модуля');

    const srcClassFile = path.join(projectModuleDir, metaDir, 'class.js');
    const srcObj = await readClassObject(srcClassFile);
    if (srcObj?.marketplace?.source === 'purchased')
        throw new Error('Купленный чужой модуль нельзя публиковать как собственный');

    const secretFindings = scanDirectoryForSecrets(projectModuleDir);
    if (secretFindings.length > 0) {
        const first = secretFindings[0];
        throw new Error(`Обнаружен возможный секрет в файле ${first.file}:${first.line} (${first.label}). Перенесите секреты в поля с isSecret: true (#secret/class.js).`);
    }

    const folderId = String(targetId || path.basename(projectModuleDir)).trim();
    const groupClean = String(targetGroup || '').trim().replace(/^\/+|\/+$/g, '');
    const relTarget = groupClean ? `${groupClean}/${folderId}` : folderId;
    const targetDir = path.join(modulesRootDir, ...relTarget.split('/'));
    const rootPathNorm = '/' + String(modulesRootPath || '').replace(/^\/+|\/+$/g, '');
    const ancestorWorkPath = `${rootPathNorm}/${relTarget}`.replace(/\/+/g, '/');

    // Читаем предыдущий оригинал (если обновляем публикацию); единая версия класса = целое число 0, 1, 2…
    const prevTargetClassFile = path.join(targetDir, metaDir, 'class.js');
    const prevTargetExists = fs.existsSync(prevTargetClassFile);
    const prevTargetObj = prevTargetExists ? await readClassObject(prevTargetClassFile) : {};
    const prevVerNum = parseClassVersion(prevTargetObj?.version ?? prevTargetObj?.marketplace?.version);
    const srcVerNum = parseClassVersion(srcObj?.version ?? srcObj?.marketplace?.version);
    const baseVer = prevTargetExists
        ? Math.max(prevVerNum ?? 0, srcVerNum ?? 0)
        : (srcVerNum ?? 0);
    const nextVersion = bumpVersion && prevTargetExists
        ? nextClassVersion(baseVer)
        : (parseClassVersion(marketplaceOverrides.version) ?? baseVer);

    // Шаблонные объекты классов-шаблонов проекта выгружаются в seed.json рядом с классом
    // (прозрачно для разработчика: в UI это обычные объекты плагина).
    const srcRootDir = path.dirname(path.resolve(modulesRootDir));
    try {
        const { exportPluginTemplateSeedsFromProject } = await import('../../server/class/plugin-project.js');
        await exportPluginTemplateSeedsFromProject({ projectModuleDir, rootDir: srcRootDir });
    }
    catch { /* ignore */ }

    // Копируем чистые файлы модуля (без #secret, #system, БД, логов)
    const { included, excluded } = collectModuleFiles(projectModuleDir);
    fs.mkdirSync(targetDir, { recursive: true });
    for (const f of included) {
        const dest = path.join(targetDir, ...f.path.split('/'));
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, f.buffer);
    }

    // Очищаем class.js оригинала от ancestor (оригинал сам корневой), секретных полей и локальных STATIC-значений
    const keepSet = new Set(Array.isArray(keepStaticFieldIds) ? keepStaticFieldIds : []);
    const targetObj = { ...srcObj };
    delete targetObj.ancestor;
    delete targetObj.disabled;

    const staticFields = Array.isArray(targetObj?.METADATA?.STATIC) ? targetObj.METADATA.STATIC : [];
    for (const f of staticFields) {
        if (!f?.id) continue;
        if (f.secret || f.isSecret === true) {
            delete targetObj[f.id];
            continue;
        }
        if (clearStaticValues && !keepSet.has(f.id) && !['label', 'icon', 'color', 'description'].includes(f.id)) {
            delete targetObj[f.id];
        }
    }

    let ownerAccountId = '';
    try {
        ownerAccountId = loadOwnerTokenBinding(rootSystemDir(srcRootDir))?.accountId || '';
    }
    catch { /* аккаунт не привязан */ }
    const allowFree = Boolean(srcObj?.marketplace?.official === true || marketplaceOverrides.official === true);
    const rawPricing = marketplaceOverrides.pricing
        || srcObj?.pricing
        || srcObj?.marketplace?.pricing
        || (marketplaceOverrides.price !== undefined ? { price: marketplaceOverrides.price } : {});
    const nextPricing = normalizePricingPolicy(rawPricing, { allowFree });
    const rawRequires = Array.isArray(marketplaceOverrides.requires)
        ? marketplaceOverrides.requires
        : (Array.isArray(srcObj?.requires) ? srcObj.requires : (Array.isArray(srcObj?.marketplace?.requires) ? srcObj.marketplace.requires : []));
    const nextRequires = [...new Set(rawRequires.map(r => slugifyModuleId(r)).filter(Boolean))];

    const mergedMp = normalizeMarketplaceMeta({
        ...(prevTargetObj.marketplace || {}),
        ...(srcObj.marketplace || {}),
        ...marketplaceOverrides,
        price: nextPricing.price,
        pricing: nextPricing,
        requires: nextRequires,
        version: String(nextVersion),
        category: marketplaceOverrides.category || groupClean || prevTargetObj?.marketplace?.category || '',
        source: 'local',
        official: allowFree,
        publishedAt: prevTargetObj?.marketplace?.publishedAt || Date.now(),
        updatedAt: Date.now(),
    }, {
        relPath: relTarget,
        id: folderId,
        allowFree,
    });
    const authorBlock = signPluginAuthorship({
        pluginId: mergedMp.moduleId,
        version: String(nextVersion),
        classObj: { pricing: nextPricing },
        rootDir: srcRootDir,
        ownerAccountId: ownerAccountId || prevTargetObj?.author?.ownerAccountId || '',
    });
    mergedMp.author = authorBlock;
    targetObj.version = nextVersion;
    targetObj.pricing = nextPricing;
    targetObj.requires = nextRequires;
    targetObj.author = authorBlock;
    targetObj.marketplace = mergedMp;

    const srcRaw = fs.existsSync(srcClassFile) ? fs.readFileSync(srcClassFile, 'utf-8') : '';
    const srcImports = (srcRaw.match(/^\s*import\s+[\s\S]*?;\s*/gm) || []).join('');
    fs.writeFileSync(prevTargetClassFile, srcImports + serializeClassObject(targetObj), 'utf-8');

    // Связываем проектный модуль с опубликованным оригиналом через ancestor (не трогая #secret и локальные поля!)
    const updatedSrcObj = { ...srcObj, version: nextVersion, ancestor: ancestorWorkPath, pricing: nextPricing, requires: nextRequires, author: authorBlock };
    updatedSrcObj.marketplace = {
        ...(srcObj.marketplace || {}),
        moduleId: mergedMp.moduleId,
        version: String(nextVersion),
        publishedPath: ancestorWorkPath,
        pricing: nextPricing,
        requires: nextRequires,
        author: authorBlock,
    };
    fs.writeFileSync(srcClassFile, srcImports + serializeClassObject(updatedSrcObj), 'utf-8');

    return {
        ok: true,
        targetPath: ancestorWorkPath,
        targetDir,
        moduleId: mergedMp.moduleId,
        version: nextVersion,
        marketplace: mergedMp,
        pricing: nextPricing,
        requires: nextRequires,
        author: authorBlock,
        copiedFiles: included.length,
        excludedCount: excluded.length,
    };
}

/**
 * Предпросмотр выгрузки проектного модуля в корневую библиотеку: куда встанет, какая будет версия,
 * состав файлов и результаты проверки на секреты — без копирования и записи файлов.
 */
export async function previewProjectPublication({ projectModuleDir, modulesRootDir = '', modulesRootPath = '', targetGroup = '', targetId = '' } = {}) {
    const preview = await previewPublishModule(projectModuleDir);
    if (preview.secretFindings.length > 0) {
        const first = preview.secretFindings[0];
        throw new Error(`Обнаружен возможный секрет в файле ${first.file}:${first.line} (${first.label}). Перенесите секреты в поля с isSecret: true (#secret/class.js).`);
    }
    const folderId = String(targetId || path.basename(projectModuleDir)).trim();
    const groupClean = String(targetGroup || '').trim().replace(/^\/+|\/+$/g, '');
    const relTarget = groupClean ? `${groupClean}/${folderId}` : folderId;
    const rootPathNorm = '/' + String(modulesRootPath || '').replace(/^\/+|\/+$/g, '');
    const targetPath = `${rootPathNorm}/${relTarget}`.replace(/\/+/g, '/');
    const prevTargetClassFile = modulesRootDir ? path.join(modulesRootDir, ...relTarget.split('/'), preview.metaDir, 'class.js') : '';
    const prevTargetExists = Boolean(prevTargetClassFile && fs.existsSync(prevTargetClassFile));
    const prevTargetObj = prevTargetExists ? await readClassObject(prevTargetClassFile) : {};
    const prevVerNum = parseClassVersion(prevTargetObj?.version ?? prevTargetObj?.marketplace?.version);
    const srcVerNum = parseClassVersion(preview.version);
    const baseVer = prevTargetExists ? Math.max(prevVerNum ?? 0, srcVerNum ?? 0) : (srcVerNum ?? 0);
    const nextVersion = prevTargetExists ? nextClassVersion(baseVer) : baseVer;
    const sizeBytes = (preview.includedFiles || []).reduce((s, f) => s + Number(f.size || 0), 0);
    return {
        ok: true,
        preview: true,
        target: 'library',
        targetPath,
        relPath: relTarget,
        metaDir: preview.metaDir,
        version: String(nextVersion),
        label: preview.label,
        files: (preview.includedFiles || []).length,
        sizeBytes,
        excluded: (preview.excludedFiles || []).length,
        readmePresent: preview.readmePresent,
        pricing: preview.pricing,
        requires: preview.requires,
    };
}

/** Относительный путь для moduleId: внутри корневого контейнера модулей — от него, иначе — полный путь узла. */
export function resolvePublicationRelPath({ workPath = '', containerPath = '' } = {}) {
    const p = String(workPath || '').replace(/\/+$/, '');
    const c = String(containerPath || '').replace(/\/+$/, '');
    if (c && p.startsWith(c + '/'))
        return p.slice(c.length + 1).replace(/^\/+/, '');
    return p.replace(/^\/+/, '');
}

/** Найти корневой контейнер модулей (по метаданным `modulesContainer`), без привязки к имени ветки. */
export async function findRootModulesContainer(work = globalThis.WORK) {
    const kids = (await work?.children) || [];
    for (const k of kids) {
        if (!k)
            continue;
        await k.init?.catch?.(() => null);
        if (k.DATA?.modulesContainer === true)
            return k;
    }
    return null;
}

/**
 * Контекст узла класса для публикации: папка модуля, метапапка, WORK-путь и путь контейнера модулей.
 * @returns {{ ok: boolean, error?: string, realDir?: string, workPath?: string, metaDir?: string, containerPath?: string, clsFile?: string, relPath?: string }}
 */
export async function resolvePublicationHost(item) {
    if (!item)
        return { ok: false, error: 'Класс не выбран' };
    const workPath = String(item.path || '');
    if (!workPath || workPath === '/')
        return { ok: false, error: 'Корень сервера не публикуется' };
    const realDir = String(item.real_dir || '');
    if (!realDir || !fs.existsSync(realDir))
        return { ok: false, error: 'У класса нет папки на диске' };
    const metaDir = findMetaDirName(realDir);
    if (!metaDir)
        return { ok: false, error: 'У класса нет метапапки типа — это не самостоятельный класс' };
    let containerPath = '';
    for (let cur = item.$parent || item.parent; cur; cur = cur.$parent || cur.parent) {
        await cur.init?.catch?.(() => null);
        if (cur.DATA?.modulesContainer === true) {
            containerPath = String(cur.path || '');
            break;
        }
    }
    return {
        ok: true,
        realDir,
        workPath,
        metaDir,
        containerPath,
        clsFile: path.join(realDir, metaDir, 'class.js'),
        relPath: resolvePublicationRelPath({ workPath, containerPath }),
    };
}

/**
 * Описать класс как товар Маркетплейса: вид, цель публикации (маркетплейс/библиотека), свой ли он.
 * @returns {{ ok: boolean, error?: string, kind?: string, target?: 'marketplace'|'library', metaDir?: string, relPath?: string }}
 */
export function describePublishable(clsObj, { type = '', typeChain = [], realDir = '', workPath = '', containerPath = '', rootDir = process.cwd() } = {}) {
    if (!clsObj || typeof clsObj !== 'object')
        return { ok: false, error: 'Класс не прочитан' };
    if (!workPath || workPath === '/')
        return { ok: false, error: 'Корень сервера не публикуется' };
    const metaDir = String(type || (realDir ? findMetaDirName(realDir) : '') || '');
    const declaredKind = clsObj.marketplace && typeof clsObj.marketplace === 'object' ? String(clsObj.marketplace.kind || '') : '';
    // Вид товара — по объявленному kind или по цепочке типов узла ($data и потомки → class, $ai → model, …).
    const kindByType = itemKindForTypeChain(typeChain) || itemKindForMetaDir(metaDir);
    if (!declaredKind && !kindByType)
        return { ok: false, error: 'Этот тип класса не продаётся в Маркетплейсе' };
    const own = isOwnClassObject(clsObj, { rootDir });
    if (!own.ok)
        return { ok: false, error: own.error };
    return {
        ok: true,
        kind: normalizeItemKind(declaredKind || kindByType),
        target: String(clsObj.publishTarget || '') === 'library' ? 'library' : 'marketplace',
        metaDir,
        relPath: resolvePublicationRelPath({ workPath, containerPath }),
    };
}

export const DEFAULT_MARKETPLACE_HUB_URL = process.env.WORK_MARKETPLACE_HUB_URL || '';

/** Вычислить URL центрального хаба Маркетплейса WORK. */
export function resolveMarketplaceHubUrl({ rootDir = process.cwd(), overrideUrl = '' } = {}) {
    if (overrideUrl)
        return String(overrideUrl).trim().replace(/\/+$/, '');
    if (process.env.WORK_MARKETPLACE_HUB_URL)
        return String(process.env.WORK_MARKETPLACE_HUB_URL).trim().replace(/\/+$/, '');
    const sysDir = rootSystemDir(rootDir);
    const binding = loadOwnerTokenBinding(sysDir);
    // Привязка владельца хранит адрес центра (hubUrl); marketplaceHubUrl — возможное переопределение.
    const boundUrl = binding?.marketplaceHubUrl || binding?.hubUrl || '';
    if (boundUrl)
        return String(boundUrl).trim().replace(/\/+$/, '');
    return String(DEFAULT_MARKETPLACE_HUB_URL || '').replace(/\/+$/, '');
}

/** Сформировать заголовки авторизации клиентского сервера WORK к хабу Маркетплейса. */
export function buildMarketplaceAuthHeaders({ rootDir = process.cwd(), payload = '' } = {}) {
    const sysDir = rootSystemDir(rootDir);
    const binding = loadOwnerTokenBinding(sysDir);
    const keys = serverKeys(rootDir);
    const ts = String(Date.now());
    const bodyHash = crypto.createHash('sha256').update(String(payload || '')).digest('hex');
    const sig = signNodeData(`${ts}.${bodyHash}`, rootDir);
    const headers = {
        'Content-Type': 'application/json',
        'x-work-server-id': String(serverId || ''),
        'x-work-node-pubkey': keys.publicKey,
        'x-work-node-fingerprint': nodeKeyFingerprint(keys.publicKey),
        'x-work-ts': ts,
        'x-work-node-sig': sig,
    };
    if (binding?.token)
        headers['x-work-owner-token'] = binding.token;
    if (binding?.accountId)
        headers['x-work-account-id'] = binding.accountId;
    return headers;
}

async function hubJsonRequest(hubUrl, routePath, { method = 'GET', body = null, rootDir = process.cwd() } = {}) {
    const payloadStr = body != null ? JSON.stringify(body) : '';
    const headers = buildMarketplaceAuthHeaders({ rootDir, payload: payloadStr });
    const url = `${String(hubUrl).replace(/\/+$/, '')}${routePath}`;
    const res = await fetch(url, {
        method,
        headers,
        body: method === 'GET' || method === 'HEAD' ? undefined : payloadStr,
    });
    const text = await res.text().catch(() => '');
    let data = null;
    try { data = text ? JSON.parse(text) : {}; } catch { data = { raw: text }; }
    if (!res.ok) {
        const msg = data?.error || data?.message || `HTTP ${res.status}`;
        const err = new Error(msg);
        err.status = res.status;
        err.data = data;
        throw err;
    }
    return data;
}

/** Получить витрину Маркетплейса WORK. */
/**
 * План зависимостей (`requires`) корневого товара по каталогу хаба: топологический порядок,
 * циклы/отсутствующие (ошибка до покупки), бесплатные — автоустановка, платные — отказ со списком.
 */
export async function planModuleRequires({ hubUrl = '', rootDir = process.cwd(), moduleId = '' } = {}) {
    const rootId = slugifyModuleId(moduleId);
    if (!rootId)
        return null;
    let catalog = null;
    try {
        catalog = await fetchMarketplaceCatalog({ hubUrl, rootDir });
    }
    catch {
        return null;
    }
    const list = Array.isArray(catalog?.items) ? catalog.items : [];
    const byId = new Map();
    for (const it of list) {
        const id = slugifyModuleId(it?.moduleId || it?.id || '');
        if (id)
            byId.set(id, it);
    }
    if (!byId.has(rootId))
        return null;
    const requiresById = {};
    const priceById = {};
    for (const [id, it] of byId) {
        requiresById[id] = normalizeRequiresList(it.requires);
        const rawPrice = Number(it?.price);
        if (!Number.isFinite(rawPrice))
            throw new Error(`Каталог Маркетплейса не содержит корректной цены для «${id}»`);
        priceById[id] = Math.max(0, rawPrice);
    }
    const graph = resolveRequiresGraph({ rootId, requiresById, priceById });
    if (graph.cycles.length) {
        const cycle = graph.cycles[0] || [];
        throw new Error(`Циклическая зависимость: ${cycle.join(' → ')}`);
    }
    if (graph.missing.length) {
        const first = graph.missing[0];
        throw new Error(`Не найдена зависимость «${first.requires}» (требуется для «${first.from}»)`);
    }
    const items = graph.items.map(item => {
        const meta = byId.get(item.moduleId) || {};
        return {
            ...item,
            kind: String(meta.kind || ''),
            provider: String(meta.provider || ''),
            folderName: String(meta.folderName || ''),
        };
    });
    return { ...graph, items };
}

export async function fetchMarketplaceCatalog({ hubUrl = '', rootDir = process.cwd(), query = '', category = '', kind = '' } = {}) {
    const base = resolveMarketplaceHubUrl({ rootDir, overrideUrl: hubUrl });
    const qs = new URLSearchParams();
    if (query) qs.set('q', query);
    if (category) qs.set('category', category);
    if (kind) qs.set('kind', kind);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return hubJsonRequest(base, `/api/marketplace/catalog${suffix}`, { method: 'GET', rootDir });
}

/**
 * Подготовить публикацию модуля в Маркетплейс WORK (общая часть предпросмотра и отправки):
 * проверки (свой класс, секреты, readme), целая версия (+1), тариф, подпись автора, упаковка и веса.
 * Ничего не пишет на диск и не отправляет.
 */
async function prepareModulePublication({ moduleDir, relPath = '', hubUrl = '', rootDir = process.cwd(), overrides = {}, sign = true } = {}) {
    const metaDir = findMetaDirName(moduleDir);
    if (!metaDir)
        throw new Error('Метапапка модуля не найдена');
    const clsFile = path.join(moduleDir, metaDir, 'class.js');
    const clsObj = await readClassObject(clsFile);
    const ownCheck = isOwnClassObject(clsObj, { rootDir });
    if (!ownCheck.ok)
        throw new Error(ownCheck.error);

    const secretFindings = scanDirectoryForSecrets(moduleDir);
    if (secretFindings.length > 0) {
        const first = secretFindings[0];
        throw new Error(`Публикация заблокирована: обнаружен секрет в ${first.file}:${first.line} (${first.label})`);
    }

    const label = String(clsObj.label || path.basename(moduleDir)).trim();
    if (!label)
        throw new Error('Публикация заблокирована: у класса не задано название (label)');
    const readmeFound = [
        path.join(moduleDir, 'readme.md'),
        path.join(moduleDir, metaDir, 'readme.md'),
    ].some(f => fs.existsSync(f));
    const kind = normalizeItemKind(overrides.kind || clsObj.marketplace?.kind || itemKindForMetaDir(metaDir) || 'plugin');
    if (!readmeFound && kind === 'plugin')
        throw new Error('Публикация заблокирована: добавьте readme.md с описанием плагина');

    const parts = String(relPath || '').split('/').filter(Boolean);
    const defaultCategory = parts.length > 1 ? parts[0] : '';
    // Версия — одно целое число (канон §5.1.10): при публикации +1; старое нечисловое ('1.0.0') → 1.
    const hasExplicitVersion = overrides.version !== undefined && overrides.version !== null && overrides.version !== '';
    let version;
    if (hasExplicitVersion) {
        version = parseClassVersion(overrides.version);
        if (version == null)
            throw new Error(`Версия модуля должна быть целым числом, получено: ${JSON.stringify(overrides.version)}`);
    }
    else {
        version = nextClassVersion(clsObj.version ?? clsObj.marketplace?.version ?? 0);
    }
    const versionStr = String(version);

    const allowFree = clsObj?.marketplace?.official === true;
    const basePricing = clsObj?.pricing || clsObj?.marketplace?.pricing;
    // Блок pricing уходит на хаб, только если он реально задан (в классе или формой); разовая цена формы без блока — плоская.
    const hasPricingBlock = Boolean(overrides.pricing || basePricing);
    let rawPricing;
    if (overrides.pricing)
        rawPricing = overrides.pricing;
    else if (overrides.price !== undefined) {
        // Явная цена из единой формы применяется и к классам с существующим блоком pricing («Прайс»).
        rawPricing = (basePricing && typeof basePricing === 'object' && !Array.isArray(basePricing))
            ? { ...basePricing, price: overrides.price }
            : { price: overrides.price };
    }
    else if (basePricing)
        rawPricing = basePricing;
    else
        rawPricing = clsObj?.marketplace?.price !== undefined ? { price: clsObj.marketplace.price } : {};
    const pricing = normalizePricingPolicy(rawPricing, { allowFree });
    const rawRequires = Array.isArray(overrides.requires)
        ? overrides.requires
        : (Array.isArray(clsObj?.requires) ? clsObj.requires : (Array.isArray(clsObj?.marketplace?.requires) ? clsObj.marketplace.requires : []));
    const requires = [...new Set(rawRequires.map(r => slugifyModuleId(r)).filter(Boolean))];

    const mp = normalizeMarketplaceMeta({
        ...(clsObj.marketplace || {}),
        ...overrides,
        version: versionStr,
        price: pricing.price,
        pricing,
        requires,
        forSale: true,
    }, {
        relPath,
        id: path.basename(moduleDir),
        category: defaultCategory,
        summary: clsObj.description || '',
        version: versionStr,
        allowFree,
    });

    let ownerAccountId = '';
    try {
        ownerAccountId = loadOwnerTokenBinding(rootSystemDir(rootDir))?.accountId || '';
    }
    catch { /* аккаунт не привязан */ }
    // Предпросмотр (sign: false) не подписывает и не создаёт ключ узла.
    const author = sign
        ? signPluginAuthorship({
            pluginId: mp.moduleId,
            version: versionStr,
            classObj: { pricing },
            rootDir,
            ownerAccountId,
        })
        : null;

    // Единая цена: манифест, payload и подпись используют нормализованный pricing.price.
    const price = pricing.price;
    const packed = packModuleZip(moduleDir, {
        moduleId: mp.moduleId,
        kind,
        version: versionStr,
        label,
        icon: clsObj.icon || '',
        color: clsObj.color || '',
        category: mp.category,
        summary: mp.summary,
        price,
        pricing,
        requires,
        author,
        authorAccountId: ownerAccountId || mp.authorAccountId,
        authorName: mp.authorName,
        official: mp.official,
        provider: mp.provider,
        folderName: path.basename(moduleDir),
    });

    const base = resolveMarketplaceHubUrl({ rootDir, overrideUrl: hubUrl });
    const weightsPayload = [];
    if (kind === 'model') {
        const rawWeights = Array.isArray(packed.weights) ? packed.weights : [];
        for (const w of rawWeights) {
            const abs = path.join(moduleDir, ...String(w.path).split('/'));
            const entry = { path: w.path, size: w.size, sha256: w.sha256 };
            try {
                if (fs.existsSync(abs) && fs.statSync(abs).size <= 8 * 1024 * 1024)
                    entry.base64 = fs.readFileSync(abs).toString('base64');
            }
            catch { /* файл весов передаётся отдельно */ }
            weightsPayload.push(entry);
        }
    }
    const payload = {
        moduleId: mp.moduleId,
        kind,
        version: versionStr,
        label,
        icon: clsObj.icon || '',
        color: clsObj.color || '',
        category: mp.category,
        summary: mp.summary,
        price,
        pricing: hasPricingBlock ? pricing : null,
        requires,
        authorSignature: author,
        tags: mp.tags,
        folderName: path.basename(moduleDir),
        provider: mp.provider || '',
        archiveFilename: packed.archiveFilename,
        bundleFormat: ZIP_BUNDLE_FORMAT,
        bundleSha256: packed.bundleSha256,
        bundleBase64: packed.zipBase64,
        ...(weightsPayload.length ? { weights: weightsPayload } : {}),
    };
    return {
        metaDir,
        clsFile,
        clsObj,
        kind,
        moduleId: mp.moduleId,
        version: versionStr,
        label,
        price,
        pricing,
        hasPricingBlock,
        requires,
        mp,
        author,
        packed,
        weightsPayload,
        payload,
        base,
    };
}

/** Записать в class.js новую версию и (если её нет) подпись происхождения ключом этого сервера. */
function writePublicationToClassFile({ clsFile, clsObj, version, classId = '', type = '', rootDir = process.cwd() }) {
    if (!clsFile || !fs.existsSync(clsFile))
        return false;
    const raw = fs.readFileSync(clsFile, 'utf-8');
    let next = patchTopLevelVersion(raw, Number(version));
    if (!clsObj?.origin) {
        const origin = signClassOrigin({ classId, type, rootDir });
        next = insertTopLevelProperty(next, 'origin', origin);
    }
    if (next !== raw) {
        fs.writeFileSync(clsFile, next, 'utf-8');
        return true;
    }
    return false;
}

/** Предпросмотр публикации в Маркетплейс WORK: пробная сборка без записи файлов и без отправки. */
export async function previewModulePublication({ moduleDir, relPath = '', hubUrl = '', rootDir = process.cwd(), overrides = {} } = {}) {
    const prep = await prepareModulePublication({ moduleDir, relPath, hubUrl, rootDir, overrides, sign: false });
    return {
        ok: true,
        preview: true,
        target: 'marketplace',
        moduleId: prep.moduleId,
        kind: prep.kind,
        version: prep.version,
        label: prep.label,
        price: prep.price,
        pricing: prep.pricing,
        category: prep.mp.category,
        summary: prep.mp.summary,
        provider: prep.mp.provider || '',
        requires: prep.requires,
        archiveFilename: prep.packed.archiveFilename,
        files: prep.packed.fileCount,
        sizeBytes: prep.packed.sizeBytes,
        weights: prep.weightsPayload.map(w => ({ path: w.path, size: w.size, sha256: w.sha256, streaming: !w.base64 })),
    };
}

/** Отправить модуль с флагом «для продажи» на витрину центрального Маркетплейса WORK. */
export async function pushModuleToMarketplace({
    moduleDir,
    relPath = '',
    hubUrl = '',
    rootDir = process.cwd(),
    overrides = {},
} = {}) {
    const prep = await prepareModulePublication({ moduleDir, relPath, hubUrl, rootDir, overrides });
    const published = await hubJsonRequest(prep.base, '/api/marketplace/publish', {
        method: 'POST',
        rootDir,
        body: prep.payload,
    });
    // Версия +1 и подпись происхождения фиксируются в class.js только после успешной отправки:
    // при ошибке сети/отказе хаба версия не «сгорает».
    writePublicationToClassFile({
        clsFile: prep.clsFile,
        clsObj: prep.clsObj,
        version: prep.version,
        classId: path.basename(moduleDir),
        type: prep.metaDir,
        rootDir,
    });

    // Веса > 8 МБ не помещаются inline в publish — загружаем их потоково после публикации.
    if (prep.kind === 'model') {
        const ver = String(published?.version || prep.version);
        for (const w of prep.weightsPayload) {
            if (w.base64)
                continue; // уже передан inline
            const abs = path.join(moduleDir, ...String(w.path).split('/'));
            await uploadModelWeightFile({
                hubUrl: prep.base,
                moduleId: prep.moduleId,
                version: ver,
                rel: w.path,
                absPath: abs,
                sha256: w.sha256,
                size: w.size,
                rootDir,
            });
        }
    }
    return published;
}

/** Снять модуль с витрины Маркетплейса WORK. */
export async function unpublishModuleFromMarketplace({ moduleId, hubUrl = '', rootDir = process.cwd() } = {}) {
    const base = resolveMarketplaceHubUrl({ rootDir, overrideUrl: hubUrl });
    return hubJsonRequest(base, '/api/marketplace/unpublish', {
        method: 'POST',
        rootDir,
        body: { moduleId },
    });
}

/** Получить статистику продаж своих опубликованных модулей. */
export async function fetchMyMarketplaceStats({ hubUrl = '', rootDir = process.cwd() } = {}) {
    const base = resolveMarketplaceHubUrl({ rootDir, overrideUrl: hubUrl });
    return hubJsonRequest(base, '/api/marketplace/my-stats', { method: 'GET', rootDir });
}

/** Получить состояние кошелька `work-wallet` (баланс, журнал операций, заявки на вывод). */
export async function fetchWalletSummary({ hubUrl = '', rootDir = process.cwd() } = {}) {
    const base = resolveMarketplaceHubUrl({ rootDir, overrideUrl: hubUrl });
    return hubJsonRequest(base, '/api/wallet/summary', { method: 'GET', rootDir });
}

/** Запросить пополнение `work-wallet` (через ЮKassa или счёт-договор). */
export async function requestWalletTopup({ hubUrl = '', rootDir = process.cwd(), amount, paymentMethod = 'yookassa' } = {}) {
    const base = resolveMarketplaceHubUrl({ rootDir, overrideUrl: hubUrl });
    return hubJsonRequest(base, '/api/wallet/topup', {
        method: 'POST',
        rootDir,
        body: { amount: Number(amount), paymentMethod },
    });
}

/** Создать заявку на вывод средств из `work-wallet` в фиат (минимум 1 000 ₽). */
export async function requestWalletWithdrawal({ hubUrl = '', rootDir = process.cwd(), amount, requisites = {} } = {}) {
    const base = resolveMarketplaceHubUrl({ rootDir, overrideUrl: hubUrl });
    return hubJsonRequest(base, '/api/wallet/withdraw', {
        method: 'POST',
        rootDir,
        body: { amount: Number(amount), requisites },
    });
}

/**
 * Купить модуль в Маркетплейсе WORK (списание с work-wallet),
 * сохранить подписанную Ed25519 лицензию в `#system/license-plugin-<id>.lic.json`
 * и установить пакет в корневой каталог модулей.
 */
/** Уже установлена ли локальная копия зависимости (папка с метапапкой class.js). */
function isModuleInstalledLocally({ rootDir = process.cwd(), modulesRootDir = '', dep = {}, projectPath = '', provider = '' } = {}) {
    const kind = normalizeItemKind(dep.kind || 'plugin');
    const folder = String(dep.folderName || dep.moduleId || '').trim();
    if (!folder)
        return false;
    let dir = '';
    if (kind === 'plugin' && modulesRootDir) {
        dir = path.join(modulesRootDir, folder);
    }
    else {
        const target = resolveInstallTarget(kind, { folderName: folder, provider: dep.provider || provider }, { projectPath, provider: dep.provider || provider });
        const rel = String(target.relativePath || '').replace(/^\/+/, '');
        if (!rel)
            return false;
        dir = path.join(rootDir, ...rel.split('/'));
    }
    try {
        return fs.readdirSync(dir).some(n => n[0] === '$' && fs.existsSync(path.join(dir, n, 'class.js')));
    }
    catch {
        return false;
    }
}

export async function buyAndInstallModule({
    moduleId,
    hubUrl = '',
    rootDir = process.cwd(),
    modulesRootDir = '',
    trustedPublicKey = '',
    freeOnly = false,
    _visited = null,
    kind = '',
    targetPath = '',
    targetDir: explicitTargetDir = '',
    provider = '',
    projectPath = '',
    rootBoss = false,
    projectBoss = false,
    roleOwner = false,
    enforcePermissions = false,
    downloadWeights = true,
} = {}) {
    if (!moduleId)
        throw new Error('Не указан идентификатор модуля');
    const base = resolveMarketplaceHubUrl({ rootDir, overrideUrl: hubUrl });
    const visited = _visited || new Set();
    visited.add(String(moduleId));
    const installedDependencies = [];
    // Граф requires: циклы, отсутствующие и платные зависимости проверяются ДО покупки корня;
    // бесплатные зависимости ставятся автоматически в топологическом порядке.
    // Fail-closed: без плана из каталога покупка не начинается; пост-покупной рекурсии нет.
    if (!_visited) {
        const plan = await planModuleRequires({ hubUrl: base, rootDir, moduleId });
        if (!plan)
            throw new Error('Не удалось проверить зависимости товара: каталог Маркетплейса недоступен');
        const paidDeps = plan.items.filter(i => !i.isRoot && !i.free);
        if (paidDeps.length) {
            const list = paidDeps.map(i => `${i.moduleId} (${i.price} ₽)`).join(', ');
            const err = new Error(`Для установки требуются платные зависимости: ${list} — итого ${plan.checkoutTotal} ₽; оформите их покупку отдельно`);
            err.code = 'REQUIRES_PAID';
            err.checkoutItems = plan.checkoutItems;
            err.checkoutTotal = plan.checkoutTotal;
            throw err;
        }
        const checkPermissions = enforcePermissions || rootBoss || projectBoss || roleOwner;
        if (checkPermissions) {
            // Права всех зависимостей проверяются до любой установки (hasHandlers дополнительно — при установке самой зависимости).
            for (const dep of plan.items) {
                if (dep.isRoot)
                    continue;
                if (!canInstallKind(dep.kind || 'plugin', { rootBoss, projectBoss, roleOwner, hasHandlers: false }))
                    throw new Error(`Недостаточно прав для установки зависимости «${dep.moduleId}» вида "${dep.kind || 'plugin'}"`);
            }
        }
        for (const dep of plan.items) {
            if (dep.isRoot || !dep.free || visited.has(dep.moduleId))
                continue;
            if (isModuleInstalledLocally({ rootDir, modulesRootDir, dep, projectPath, provider }))
                continue;
            const depRes = await buyAndInstallModule({
                moduleId: dep.moduleId,
                hubUrl,
                rootDir,
                modulesRootDir,
                trustedPublicKey,
                freeOnly: true,
                _visited: visited,
                kind: dep.kind || '',
                provider: dep.provider || provider,
                rootBoss,
                projectBoss,
                roleOwner,
                enforcePermissions,
                projectPath,
                downloadWeights,
            });
            installedDependencies.push({ moduleId: dep.moduleId, relPath: depRes.relPath, version: depRes.version, kind: depRes.kind, dependency: true });
        }
    }
    const endpoint = freeOnly ? '/api/marketplace/install' : '/api/marketplace/buy';
    const res = await hubJsonRequest(base, endpoint, {
        method: 'POST',
        rootDir,
        body: { moduleId, instanceId: String(serverId || '') },
    });
    if (!res?.ok)
        throw new Error(res?.error || 'Не удалось установить модуль');

    const sysDir = rootSystemDir(rootDir);
    let savedLic = null;
    if (res.license) {
        savedLic = saveModuleLicenseFile(res.license, {
            systemDir: sysDir,
            trustedPublicKey,
        });
    }

    let bundleBase64 = res.bundleBase64 || '';
    let meta = res.module || {};
    if (!bundleBase64) {
        const dl = await hubJsonRequest(base, `/api/marketplace/download/${encodeURIComponent(moduleId)}`, {
            method: 'GET',
            rootDir,
        });
        bundleBase64 = dl.bundleBase64 || '';
        meta = { ...meta, ...(dl.module || {}) };
    }
    if (!bundleBase64)
        throw new Error('Сервер Маркетплейса не вернул пакет модуля');

    const effectiveKind = normalizeItemKind(kind || meta.kind || 'plugin');
    const safetyContext = { rootBoss, projectBoss, roleOwner, hasHandlers: meta.hasHandlers === true };
    if (enforcePermissions || rootBoss || projectBoss || roleOwner) {
        if (!canInstallKind(effectiveKind, safetyContext))
            throw new Error(`Недостаточно прав для установки товара вида "${effectiveKind}"`);
    }

    const safeCategory = String(meta.category || 'Маркетплейс').trim().replace(/[\\/]+/g, ' ');
    const safeFolder = String(meta.folderName || moduleId).trim().replace(/[\\/]+/g, '_');
    const installTarget = resolveInstallTarget(effectiveKind, {
        ...meta,
        id: meta.id || meta.folderName || safeFolder,
        folderName: meta.folderName || safeFolder,
        moduleId,
        provider: meta.provider || provider,
        hasHandlers: meta.hasHandlers === true,
    }, { targetPath, projectPath, provider: meta.provider || provider });
    let installDir = explicitTargetDir;
    if (!installDir) {
        if (effectiveKind === 'plugin' && modulesRootDir) {
            installDir = path.join(modulesRootDir, safeFolder);
        }
        else {
            const rawTarget = targetPath || installTarget.relativePath || safeFolder;
            installDir = /^[A-Za-z]:[\\/]/.test(String(rawTarget))
                ? path.resolve(String(rawTarget))
                : path.join(rootDir, ...String(rawTarget).split('/').filter(Boolean));
        }
    }
    if (!modulesRootDir && effectiveKind === 'plugin' && !explicitTargetDir && !targetPath)
        throw new Error('Не указан каталог установки модулей');
    const targetDir = installDir;
    const unpacked = unpackModuleBundle(bundleBase64, targetDir, {
        preserveSecrets: true,
        stripPluginDisabled: true,
        patchMarketplaceMeta: {
            moduleId,
            version: meta.version || 1,
            kind: effectiveKind,
            price: Number(meta.price ?? DEFAULT_MODULE_PRICE),
            pricing: meta.pricing || null,
            requires: Array.isArray(meta.requires) ? meta.requires : [],
            author: meta.author || null,
            category: safeCategory,
            summary: meta.summary || '',
            authorAccountId: meta.authorAccountId || '',
            authorName: meta.authorName || '',
            forSale: false,
            source: 'purchased',
            licenseRequired: Number(meta.price ?? DEFAULT_MODULE_PRICE) > 0,
            installedAt: Date.now(),
            target: installTarget,
            ...(Array.isArray(meta.weights) ? { weights: meta.weights } : {}),
        },
    });

    if (effectiveKind === 'plugin' || effectiveKind === 'model') {
        // Записываем category и version в корень class.js модуля
        try {
            const metaDir = findMetaDirName(targetDir);
            if (metaDir) {
                const clsFile = path.join(targetDir, metaDir, 'class.js');
                if (fs.existsSync(clsFile)) {
                    let raw = fs.readFileSync(clsFile, 'utf-8');
                    if (safeCategory && !/\bcategory\s*:/.test(raw))
                        raw = raw.replace(/export\s+default\s*\{/, `export default {\n    category: ${JSON.stringify(safeCategory)},`);
                    const parsedV = parseClassVersion(meta.version);
                    if (parsedV != null)
                        raw = patchTopLevelVersion(raw, parsedV);
                    else if (!/\bversion\s*:/.test(raw))
                        raw = raw.replace(/export\s+default\s*\{/, `export default {\n    version: ${JSON.stringify(meta.version ?? 0)},`);
                    fs.writeFileSync(clsFile, raw, 'utf-8');
                }
            }
        }
        catch { /* ignore */ }
    }

    let weightsReport = null;
    if (effectiveKind === 'model' && downloadWeights) {
        const weights = Array.isArray(meta.weights) ? meta.weights : (Array.isArray(unpacked.meta?.weights) ? unpacked.meta.weights : []);
        if (weights.length) {
            weightsReport = await downloadModelWeights({
                baseUrl: base,
                moduleId,
                version: meta.version || unpacked.version || '1',
                targetDir,
                weights,
                rootDir,
            });
        }
    }

    const relPath = effectiveKind === 'plugin' ? safeFolder : (installTarget.relativePath || safeFolder);
    return {
        ok: true,
        moduleId,
        kind: effectiveKind,
        version: unpacked.version,
        targetDir: unpacked.targetDir,
        targetPath: installTarget.targetPath,
        relPath,
        license: savedLic?.license || null,
        walletBalance: res.walletBalance,
        alreadyOwned: Boolean(res.alreadyOwned),
        installedDependencies,
        weights: weightsReport,
        pricing: unpacked.pricing || meta.pricing || null,
        requires: unpacked.requires || [],
    };
}

/**
 * Скачать файлы весов модели потоково с докачкой (HTTP Range) и проверкой SHA-256.
 * Неизменённые файлы (SHA-256 совпадает) повторно не перекачиваются.
 */
export async function downloadModelWeights({
    baseUrl = '',
    moduleId,
    version = '1',
    targetDir,
    weights = [],
    rootDir = process.cwd(),
    headers = {},
    fetchImpl = globalThis.fetch,
    onProgress = null,
} = {}) {
    const hub = resolveMarketplaceHubUrl({ rootDir, overrideUrl: baseUrl });
    const authHeaders = { ...headers, ...buildMarketplaceAuthHeaders({ rootDir, payload: '' }) };
    const results = [];
    for (const w of weights) {
        const rel = String(w?.path || w?.file || '').replace(/\\/g, '/').replace(/^\/+/, '');
        if (!rel || rel.includes('..'))
            throw new Error(`Небезопасный путь файла весов: ${rel}`);
        const dest = path.join(targetDir, ...rel.split('/'));
        const expected = String(w.sha256 || '').toLowerCase();
        let skip = false;
        try {
            if (expected && fs.existsSync(dest)) {
                const localSha = await hashFileSha256(dest);
                skip = localSha === expected;
            }
        }
        catch { skip = false; }
        if (skip) {
            results.push({ path: rel, skipped: true, sha256: expected });
            continue;
        }
        const qs = new URLSearchParams({ path: rel, version: String(version) });
        const url = `${String(hub).replace(/\/+$/, '')}/api/marketplace/download/${encodeURIComponent(moduleId)}/file?${qs.toString()}`;
        const res = await downloadFileWithRange({
            url,
            targetPath: dest,
            expectedSha256: expected,
            headers: authHeaders,
            fetchImpl,
            onProgress,
        });
        results.push({ path: rel, skipped: false, ...res });
    }
    return { ok: true, files: results, downloaded: results.filter(r => !r.skipped).length, skipped: results.filter(r => r.skipped).length };
}

/**
 * Потоково загрузить файл весов (> 8 МБ) на хаб после публикации товара `model`.
 * Тело — сырой octet-stream (без base64), авторизация подписью узла по пустому payload.
 */
export async function uploadModelWeightFile({
    hubUrl = '',
    moduleId,
    version = '1',
    rel = '',
    absPath,
    sha256 = '',
    size = 0,
    rootDir = process.cwd(),
    fetchImpl = globalThis.fetch,
} = {}) {
    if (!moduleId || !rel || !absPath)
        throw new Error('uploadModelWeightFile: не указан товар/путь/файл весов');
    const hub = resolveMarketplaceHubUrl({ rootDir, overrideUrl: hubUrl });
    const headers = buildMarketplaceAuthHeaders({ rootDir, payload: '' });
    headers['Content-Type'] = 'application/octet-stream';
    if (sha256) headers['x-work-weight-sha256'] = String(sha256).toLowerCase();
    if (size) headers['x-work-weight-size'] = String(size);
    const qs = new URLSearchParams({ moduleId, version: String(version), path: rel });
    const url = `${String(hub).replace(/\/+$/, '')}/api/marketplace/publish-weight?${qs.toString()}`;
    const res = await fetchImpl(url, {
        method: 'POST',
        headers,
        body: Readable.toWeb(fs.createReadStream(absPath)),
        duplex: 'half',
    });
    const text = await res.text().catch(() => '');
    let data = null;
    try { data = text ? JSON.parse(text) : {}; } catch { data = { raw: text }; }
    if (!res.ok) {
        const err = new Error(data?.error || `Не удалось загрузить файл весов «${rel}» (HTTP ${res.status})`);
        err.status = res.status;
        throw err;
    }
    return data;
}

/** Бесплатно обновить уже купленный/установленный модуль с сохранением `#secret` и проектных копий. */
export async function updateInstalledModule({
    moduleId,
    targetDir,
    hubUrl = '',
    rootDir = process.cwd(),
    kind = '',
    provider = '',
    projectPath = '',
    nextAuthHeaders = null,
    downloadWeights = true,
    protectLocalChanges = undefined,
} = {}) {
    if (!moduleId || !targetDir)
        throw new Error('Не указаны moduleId и путь модуля');
    const base = resolveMarketplaceHubUrl({ rootDir, overrideUrl: hubUrl });
    const dl = await hubJsonRequest(base, `/api/marketplace/download/${encodeURIComponent(moduleId)}`, {
        method: 'GET',
        rootDir,
    });
    if (!dl?.bundleBase64)
        throw new Error('Пакет обновления не получен с сервера Маркетплейса');
    const meta = dl.module || {};
    const effectiveKind = normalizeItemKind(kind || meta.kind || 'plugin');
    const protect = protectLocalChanges === undefined ? effectiveKind !== 'plugin' : protectLocalChanges === true;
    const unpacked = unpackModuleBundle(dl.bundleBase64, targetDir, {
        preserveSecrets: true,
        protectLocalChanges: protect,
        preserveExistingPluginDisabled: true,
        patchMarketplaceMeta: {
            moduleId,
            version: meta.version || dl.version || '1',
            kind: effectiveKind,
            price: Number(meta.price ?? DEFAULT_MODULE_PRICE),
            pricing: meta.pricing || null,
            requires: Array.isArray(meta.requires) ? meta.requires : [],
            author: meta.author || null,
            category: meta.category || '',
            summary: meta.summary || '',
            authorAccountId: meta.authorAccountId || '',
            authorName: meta.authorName || '',
            forSale: false,
            source: 'purchased',
            licenseRequired: Number(meta.price ?? DEFAULT_MODULE_PRICE) > 0,
            updatedAt: Date.now(),
            ...(Array.isArray(meta.weights) ? { weights: meta.weights } : {}),
        },
    });
    let weights = null;
    if (effectiveKind === 'model' && downloadWeights) {
        const list = Array.isArray(meta.weights) ? meta.weights : (Array.isArray(unpacked.meta?.weights) ? unpacked.meta.weights : []);
        if (list.length) {
            weights = await downloadModelWeights({
                baseUrl: base,
                moduleId,
                version: meta.version || unpacked.version || '1',
                targetDir: unpacked.targetDir,
                weights: list,
                rootDir,
                headers: nextAuthHeaders && typeof nextAuthHeaders === 'object' ? nextAuthHeaders : {},
            });
        }
    }
    return {
        ok: true,
        moduleId,
        kind: effectiveKind,
        version: unpacked.version,
        writtenFiles: unpacked.writtenFiles.length,
        preservedFiles: unpacked.preservedFiles || [],
        localConflicts: unpacked.localConflicts || [],
        weights,
        targetDir: unpacked.targetDir,
    };
}

/** Собрать локальный список установленных модулей в корневом каталоге модулей. */
export async function listInstalledModules(modulesRootDir, { rootDir = process.cwd(), trustedPublicKey = '' } = {}) {
    const out = [];
    if (!modulesRootDir || !fs.existsSync(modulesRootDir))
        return out;
    const licenses = loadModuleLicenses({ systemDir: rootSystemDir(rootDir), trustedPublicKey });

    const walk = async (curDir, relPrefix, depth) => {
        if (depth > 4) return;
        let entries = [];
        try { entries = fs.readdirSync(curDir, { withFileTypes: true }); } catch { return; }
        for (const ent of entries) {
            if (!ent.isDirectory() || ent.name.startsWith('$') || ent.name.startsWith('#') || ent.name.startsWith('.'))
                continue;
            const abs = path.join(curDir, ent.name);
            const rel = relPrefix ? `${relPrefix}/${ent.name}` : ent.name;
            const metaDir = findMetaDirName(abs);
            if (metaDir) {
                const clsFile = path.join(abs, metaDir, 'class.js');
                const clsObj = await readClassObject(clsFile);
                const isContainer = clsObj?.container === true || clsObj?.allowTypes === metaDir;
                if (!isContainer) {
                    const mpRaw = clsObj?.marketplace && typeof clsObj.marketplace === 'object' ? clsObj.marketplace : null;
                    const moduleId = mpRaw?.moduleId || slugifyModuleId(rel);
                    const hasLicense = mpRaw?.source === 'purchased'
                        ? (licenses.has(moduleId) || checkModuleLicenseSync(moduleId, { rootDir, trustedPublicKey }).valid)
                        : true;
                    out.push({
                        id: ent.name,
                        relPath: rel,
                        category: clsObj?.category || mpRaw?.category || relPrefix.split('/')[0] || '',
                        label: clsObj?.label || ent.name,
                        icon: clsObj?.icon || 'odant:module',
                        color: clsObj?.color || '',
                        description: clsObj?.description || mpRaw?.summary || '',
                        disabled: clsObj?.disabled === true,
                        moduleId,
                        marketplace: mpRaw,
                        forSale: mpRaw?.forSale === true,
                        price: mpRaw?.price ?? DEFAULT_MODULE_PRICE,
                        version: clsObj?.version ?? mpRaw?.version ?? 0,
                        source: mpRaw?.source || 'local',
                        hasLicense,
                    });
                    continue;
                }
            }
            await walk(abs, rel, depth + 1);
        }
    };
    await walk(modulesRootDir, '', 0);
    return out.sort((a, b) => a.label.localeCompare(b.label, 'ru'));
}

const _excludeDistroDirCache = new Map();

/**
 * Проверить синхронно, помечена ли папка (или один из её предков в дереве)
 * флагом `excludeFromDistro: true` в собственном `class.js`.
 * Позволяет не дублировать списки модулей в коде ядра (канон, инвариант 8).
 */
export function hasExcludeFromDistroFlagSync(absRoot = process.cwd(), relPath = '') {
    const clean = String(relPath || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    if (!clean)
        return false;
    const segs = clean.split('/').filter(Boolean);
    const maxDepth = Math.min(segs.length, 3);
    for (let i = 1; i <= maxDepth; i++) {
        const dirRel = segs.slice(0, i).join('/');
        const dirAbs = path.join(absRoot, dirRel);
        if (_excludeDistroDirCache.has(dirAbs)) {
            if (_excludeDistroDirCache.get(dirAbs) === true)
                return true;
            continue;
        }
        let excluded = false;
        try {
            if (fs.existsSync(dirAbs) && fs.statSync(dirAbs).isDirectory()) {
                const metaDir = findMetaDirName(dirAbs);
                if (metaDir) {
                    const clsPath = path.join(dirAbs, metaDir, 'class.js');
                    if (fs.existsSync(clsPath)) {
                        const raw = fs.readFileSync(clsPath, 'utf-8');
                        if (/\bexcludeFromDistro\s*:\s*true\b/.test(raw))
                            excluded = true;
                    }
                }
            }
        }
        catch { /* ignore */ }
        _excludeDistroDirCache.set(dirAbs, excluded);
        if (excluded)
            return true;
    }
    return false;
}

// ---------------------------------------------------------------------------
// Фоновая и точечная проверка обновлений плагинов в маркетплейсе
// ---------------------------------------------------------------------------

const _pluginUpdatesCache = new Map();
let _pluginUpdatesCheckedAt = 0;
let _pluginUpdatesTimer = null;

export function getCachedPluginUpdateInfo(moduleId) {
    if (!moduleId)
        return null;
    return _pluginUpdatesCache.get(String(moduleId)) || null;
}

export async function checkPluginsUpdates({
    modulesRootDir = path.join(process.cwd(), 'PLUGINS'),
    rootDir = process.cwd(),
    moduleId = '',
    hubUrl = '',
} = {}) {
    const installed = await listInstalledModules(modulesRootDir, { rootDir });
    const targets = installed.filter(m => {
        if (moduleId && m.moduleId !== moduleId && m.id !== moduleId)
            return false;
        if (m.marketplace && (m.marketplace.source === 'purchased' || (m.marketplace.moduleId && m.marketplace.source !== 'authored')))
            return true;
        // Корневые плагины без блока marketplace (например, /PLUGINS/1C) ищем на хабе по ID = slugifyModuleId(folder).
        const rel = String(m.relPath || m.id || '');
        return !m.marketplace && rel && !rel.includes('/');
    });
    if (!targets.length)
        return { ok: true, updates: [], checkedAt: Date.now() };

    const catalog = await fetchMarketplaceCatalog({ hubUrl, rootDir }).catch(() => null);
    const byId = new Map();
    for (const item of (catalog?.items || catalog?.modules || [])) {
        if (item?.id || item?.moduleId)
            byId.set(item.id || item.moduleId, item);
    }

    const updates = [];
    for (const m of targets) {
        const remote = byId.get(m.moduleId);
        const currentVersion = String(m.version ?? 0);
        const latestVersion = remote?.version ? String(remote.version) : currentVersion;
        const hasUpdate = Boolean(remote && compareSemver(latestVersion, currentVersion) > 0);
        const entry = {
            moduleId: m.moduleId,
            id: m.id,
            currentVersion,
            latestVersion,
            hasUpdate,
            hasLicense: m.hasLicense,
            checkedAt: Date.now(),
        };
        _pluginUpdatesCache.set(m.moduleId, entry);
        updates.push(entry);
    }
    _pluginUpdatesCheckedAt = Date.now();
    return { ok: true, updates, checkedAt: _pluginUpdatesCheckedAt };
}

export function startPluginUpdateBackgroundCheck({ modulesRootDir, rootDir = process.cwd() } = {}) {
    if (_pluginUpdatesTimer)
        return;
    const run = () => {
        checkPluginsUpdates({ modulesRootDir, rootDir }).catch(() => {});
    };
    setTimeout(run, 15_000).unref?.();
    _pluginUpdatesTimer = setInterval(run, 6 * 60 * 60 * 1000);
    _pluginUpdatesTimer.unref?.();
}

