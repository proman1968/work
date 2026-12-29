/**
 * Клиентский модуль лицензирования и автообновления ПАК WORK (sources/modules/license/index.js).
 *
 * Реализует механику автономных машин AMD Ryzen™ AI Max+ PRO 495 (192 ГБ) и бесплатный режим «Солопренер»:
 *  1. Сразу после установки через npm и регистрации первого пользователя (BOSS) система работает
 *     в бесплатном режиме «Солопренер»: доступна 1 одновременная сессия (BOSS), а вся агентская
 *     ИИ-система (чат, субагенты, навыки, роли, расписание, ночной аудит) открыта полностью на
 *     собственных API-ключах или локальных моделях пользователя (без SLA-поддержки ODANT).
 *  2. Командная работа (от 2+ пользователей), 10 вечных мест и SLA-поддержка открываются при
 *     получении первичной постоянной лицензии.
 *  3. Дополнительно могут добавляться временные лицензии (на N конкурентных пользователей кратно годам).
 *  4. Лицензии хранятся подписанными файлами (.lic.json) в папке #system и связаны с аккаунтом владельца.
 *  5. Владелец в личном кабинете на сервере поддержки генерирует токен (owk1...), содержащий URL сервера поддержки,
 *     и привязывает его через хендлер WORK (license_bind_token).
 *  6. Получив токен, WORK автоматически запрашивает и обновляет свои файлы лицензий из личного кабинета.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { serverKeys, fingerprint } from '../nodes/identity.js';
import { serverId } from '../../host/server-id.js';
import { PUBLIC_ORIGIN, getPublicOrigin } from '../../host/config.js';
import { rootSystemDir, rootSystemPath } from '../../host/system-dir.js';
import {
    ensurePackageManifest,
    loadAutoUpdateState,
    saveAutoUpdateState,
    normalizeCheckIntervalMinutes,
    getEffectiveCheckInterval,
    MIN_CHECK_INTERVAL_MINUTES,
    MAX_CHECK_INTERVAL_MINUTES,
    checkForNpmUpdates,
    checkAndApplyNpmUpdate,
} from '../../host/auto-updater.js';

export const LICENSE_PROTOCOL = 'WORK-LIC-v1';
export const LICENSE_FILE_PROTOCOL = 'WORK-LIC-FILE-v1';
export const OWNER_TOKEN_PREFIX = 'owk1';
export const DEFAULT_LICENSE_HUB_URL = process.env.WORK_LICENSE_HUB_URL || '';
export const DEFAULT_LANDING_URL = process.env.WORK_LANDING_URL || '';

/** Издатель лицензии по умолчанию — хост публичного адреса сервера (без прикладного домена в ядре). */
function defaultIssuerHost() {
    try {
        const origin = getPublicOrigin();
        if (origin)
            return new URL(origin).host;
    }
    catch { /* ignore */ }
    return 'ODANT-WORK';
}

/**
 * Жёстко зашитые (pinned) публичные ключи центра сертификации Правообладателя ODANT (Ed25519 SPKI DER base64).
 * Локальный клиент odant-work доверяет ТОЛЬКО этим ключам и никогда не доверяет полю issuerPublicKey
 * внутри пришедшего извне файла лицензии или токена (защита от поддельного/стороннего license-server).
 */
export const ODANT_AUTHORITY_PUBLIC_KEY = 'MCowBQYDK2VwAyEApVwPnoJcmUKLq4CLh7KdVHg1o5hfPiM7Lj9Eyq/VRdU=';
export const ODANT_BACKUP_PUBLIC_KEY = 'MCowBQYDK2VwAyEAdlQSj+pC3IOt60vo3lXkzpd0DFU4ZmADqEYQsW1+mRA=';
export const ODANT_CLOUD_PUBLIC_KEY = 'MCowBQYDK2VwAyEAg2zUcC+DHQ1dr0yo862COe+Yz4xD+xBaFrE5GvLvJEI=';
export const TRUSTED_AUTHORITY_PUBLIC_KEYS = Object.freeze([
    ODANT_AUTHORITY_PUBLIC_KEY,
    ODANT_BACKUP_PUBLIC_KEY,
    ODANT_CLOUD_PUBLIC_KEY,
]);

/**
 * Сформировать список доверенных публичных ключей центра сертификации (без доверия к полям внутри сертификата).
 */
export function resolveTrustedAuthorityKeys(trustedPublicKeyB64 = '') {
    const keys = [];
    if (trustedPublicKeyB64)
        keys.push(String(trustedPublicKeyB64).trim());
    if (process.env.WORK_LICENSE_PUBLIC_KEY)
        keys.push(String(process.env.WORK_LICENSE_PUBLIC_KEY).trim());
    // Ключ установленного локально Хаба (`authority-key.json` плагина licensing, перенесённый миграцией):
    // ядро доверяет подписанным им локальным лицензиям и токенам, не ослабляя пиннинг для клиентов.
    for (const k of readLocalHubAuthorityKeys()) {
        if (!keys.includes(k))
            keys.push(k);
    }
    for (const k of TRUSTED_AUTHORITY_PUBLIC_KEYS) {
        if (!keys.includes(k))
            keys.push(k);
    }
    return keys.filter(Boolean);
}

function readLocalHubAuthorityKeys() {
    const out = [];
    try {
        const file = path.join(rootSystemDir(process.cwd()), 'hub-authority.json');
        if (fs.existsSync(file)) {
            const raw = JSON.parse(fs.readFileSync(file, 'utf-8'));
            const pub = String(raw?.publicKey || '').trim();
            if (pub && !out.includes(pub))
                out.push(pub);
        }
    }
    catch { /* локальный ключ Хаба не установлен */ }
    return out;
}

const defaultSystemDir = () => rootSystemDir(process.cwd());
const defaultLicenseFile = () => rootSystemPath(process.cwd(), 'license.json');

/**
 * Атомарные цены лицензий — ЕДИНЫЙ ИСТОЧНИК ИСТИНЫ лицензионной подсистемы.
 * Годовая лицензия (16 000 ₽, ИИ-система включена), вечное место (25 годовых = 400 000 ₽),
 * инсталляция (100 000 ₽). Витринные метаданные и паки наследуют значения отсюда.
 */
export const LICENSE_PRICING = Object.freeze({
    annualLicensePerSeatRub: 16_000,
    perpetualMultiplierYears: 25,
    perpetualSeatRub: 400_000,
    installationRub: 100_000,
});

/** Лоты вечных мест паков (Старт / Бизнес / Корпорация). */
export const PACK_SEAT_LOTS = Object.freeze({
    start: 3,
    business: 10,
    corporate: 20,
});

/** Рыночные цены платформ паков (Старт / Бизнес / Корпорация) — обновляются ежемесячно. */
export const PACK_HARDWARE_PRICES = Object.freeze({
    start: 400_000,
    business: 600_000,
    corporate: 3_750_000,
});

/** Эталонная спецификация базового комплекса ODANT-WORK (пак «Бизнес»). */
export const PAK_HARDWARE_SPEC = Object.freeze({
    sku: 'WORK-PAK-495-192-4T',
    baseLicenseSku: 'WORK-LIC-BASE-10',
    title: 'ODANT-WORK (Программно-аппаратный комплекс)',
    cpu: 'AMD Ryzen™ AI Max+ PRO 495 (16 ядер / 32 потока Zen 5, до 5.2 ГГц)',
    gpu: 'AMD Radeon™ 8065S Graphics (40 ядер, 3000 МГц, до 61 TFLOPS FP16)',
    npu: 'AMD Ryzen™ AI (до 132 TOPS общий ИИ / 55 TOPS NPU)',
    ram: '192 ГБ 256-bit LPDDR5x-8533 Unified Memory',
    ramGb: 192,
    ssd: 'SSD 4 ТБ NVMe PCIe 4.0 (RAID0/RAID1)',
    ssdTb: 4,
    security: 'AMD PRO Technologies, AMD Memory Guard, AMD Secure Processor',
    // Пак «Бизнес» «от»: рыночная цена платформы + инсталляция + лот вечных мест.
    hardwarePriceRub: PACK_HARDWARE_PRICES.business,
    basePriceRub: PACK_HARDWARE_PRICES.business + LICENSE_PRICING.installationRub + PACK_SEAT_LOTS.business * LICENSE_PRICING.perpetualSeatRub,
    baseLicensePriceRub: PACK_SEAT_LOTS.business * LICENSE_PRICING.perpetualSeatRub,
    baseSeats: PACK_SEAT_LOTS.business,
    unlicensedBossSeats: 1,
    perpetualBase: true,
    includedSupportYears: 1,
    includedSupportTier: 'enterprise',
    postYearPolicy: 'Продление поддержки (N мест × тариф × годы) и докупка годовых или вечных мест — по желанию (вечные лицензии работают бессрочно)',
    modelsPolicy: 'Интегрированные локальные модели предназначены для базовых операций; более мощные ИИ можно подключать через API из любого источника',
    configuration: 'Встроенная система учёта, документооборота, управления процессами и приватный мультимодальный ИИ (справочники, план счетов, двойная запись, ведомости, первичные документы, сквозные процессы и корпоративные коммуникации)',
    preinstalledModels: Object.freeze([
        {
            id: 'Qwen3-30B-A3B',
            category: 'llm',
            title: 'Большая языковая модель (LLM)',
            role: 'Диалог, ведение учёта, документооборот, управление процессами, аналитика и генерация кода',
            path: '/MODELS/Local/Qwen3-30B-A3B',
            ramEstimateGb: 18.5,
        },
        {
            id: 'Qwen3-Voice',
            category: 'voice',
            title: 'Голосовая модель (ASR + TTS)',
            role: 'Полнодуплексный голосовой диалог с перебиванием, распознавание и синтез естественной речи',
            path: '/MODELS/Local/Qwen3-Voice',
            ramEstimateGb: 4.2,
        },
        {
            id: 'Flux-Image',
            category: 'image',
            title: 'Модель генерации изображений',
            role: 'Локальный синтез иллюстраций, карточек товаров, схем и визуальных материалов',
            path: '/MODELS/Local/Flux-Image',
            ramEstimateGb: 12.0,
        },
        {
            id: 'Qwen3-Embedding',
            category: 'embedding',
            title: 'Модель векторного поиска (Embedding / RAG)',
            role: 'Семантический поиск и индексация договоров, первичных документов, проводок и базы знаний',
            path: '/MODELS/Local/Qwen3-Embedding',
            ramEstimateGb: 2.5,
        },
    ]),
});

/**
 * Уровни годовой поддержки на 1 конкурентное место: поддержка (supportPricePerUserYearRub) — отдельный атом;
 * pricePerUserYearRub — годовое место «всё включено» (лицензия LICENSE_PRICING.annualLicensePerSeatRub + поддержка).
 */
export const SUPPORT_TIERS = Object.freeze({
    start: Object.freeze({
        id: 'start',
        name: 'Start',
        licensePricePerUserYearRub: LICENSE_PRICING.annualLicensePerSeatRub,
        supportPricePerUserYearRub: 5_000,
        pricePerUserYearRub: LICENSE_PRICING.annualLicensePerSeatRub + 5_000,
        ticketsPerSeatYear: 12,
        reactionMinutes: 480,
        reactionText: 'до 8 рабочих часов',
        scheduleText: '5/2 (09:00–18:00 МСК)',
        channels: ['MAX', 'Telegram', 'VK'],
        description: 'Базовый уровень поддержки: 5 000 ₽/место/год (лицензия 16 000 ₽ отдельно; всего 21 000 ₽/место/год), до 12 обращений в год на место, время реакции до 8 рабочих часов, обновления релизов.',
    }),
    business: Object.freeze({
        id: 'business',
        name: 'Business',
        licensePricePerUserYearRub: LICENSE_PRICING.annualLicensePerSeatRub,
        supportPricePerUserYearRub: 10_000,
        pricePerUserYearRub: LICENSE_PRICING.annualLicensePerSeatRub + 10_000,
        ticketsPerSeatYear: 48,
        reactionMinutes: 120,
        reactionText: 'до 2 часов',
        scheduleText: '7 дней в неделю (08:00–22:00 МСК)',
        channels: ['MAX', 'Telegram', 'VK'],
        description: 'Бизнес-поддержка: 10 000 ₽/место/год (всего 26 000 ₽/место/год с лицензией), до 48 обращений в год на место, время реакции до 2 часов, помощь по настройке учёта, процессов и моделей ИИ; каналы хаба (SMTP/SMS-релей и 1 поддомен/туннель) включены.',
    }),
    enterprise: Object.freeze({
        id: 'enterprise',
        name: 'Enterprise',
        licensePricePerUserYearRub: LICENSE_PRICING.annualLicensePerSeatRub,
        supportPricePerUserYearRub: 15_000,
        pricePerUserYearRub: LICENSE_PRICING.annualLicensePerSeatRub + 15_000,
        ticketsPerSeatYear: 9999,
        reactionMinutes: 15,
        reactionText: 'до 15 минут (24/7)',
        scheduleText: '24/7/365 (круглосуточно)',
        channels: ['MAX', 'Telegram', 'VK', 'Выделенный инженер'],
        description: 'Приоритетная поддержка 24/7: 15 000 ₽/место/год (всего 31 000 ₽/место/год с лицензией), безлимитные обращения, реакция до 15 минут, персональный инженер и помощь в дообучении моделей; каналы хаба включены.',
    }),
});

/**
 * Каноническая сериализация тела сводного сертификата лицензии для подписи и верификации Ed25519.
 */
export function canonicalLicenseString(lic = {}) {
    const clean = {
        protocol: lic.protocol || LICENSE_PROTOCOL,
        licenseId: String(lic.licenseId || ''),
        issuedAt: Number(lic.issuedAt || 0),
        issuer: String(lic.issuer || defaultIssuerHost()),
        customer: {
            name: String(lic.customer?.name || ''),
            inn: String(lic.customer?.inn || ''),
            email: String(lic.customer?.email || ''),
        },
        hardware: {
            hwid: String(lic.hardware?.hwid || ''),
            nodeFingerprint: String(lic.hardware?.nodeFingerprint || ''),
            sku: String(lic.hardware?.sku || PAK_HARDWARE_SPEC.sku),
        },
        baseSeats: Number(lic.baseSeats ?? PAK_HARDWARE_SPEC.baseSeats),
        ...(lic.unlimited === true ? { unlimited: true } : {}),
        ...(lic.revoked === true ? { revoked: true, revokedAt: Number(lic.revokedAt || 0) } : {}),
        perpetualBase: lic.perpetualBase !== false,
        addonSubscriptions: Array.isArray(lic.addonSubscriptions)
            ? lic.addonSubscriptions.map(sub => ({
                id: String(sub.id || ''),
                tier: String(sub.tier || 'start').toLowerCase(),
                seats: Number(sub.seats || 0),
                issuedAt: Number(sub.issuedAt || 0),
                expiresAt: Number(sub.expiresAt || 0),
                orderId: String(sub.orderId || ''),
                status: String(sub.status || 'active'),
            }))
            : [],
        // Продления поддержки (N мест × тариф × годы) — включаем в подпись только при наличии,
        // чтобы не менять каноническую строку ранее выпущенных сертификатов.
        ...(Array.isArray(lic.supportRenewals) && lic.supportRenewals.length
            ? {
                supportRenewals: lic.supportRenewals.map(r => ({
                    id: String(r.id || ''),
                    tier: String(r.tier || 'start').toLowerCase(),
                    seats: Number(r.seats || 0),
                    issuedAt: Number(r.issuedAt || 0),
                    expiresAt: Number(r.expiresAt || 0),
                    orderId: String(r.orderId || ''),
                    status: String(r.status || 'active'),
                })),
            }
            : {}),
    };
    return JSON.stringify(clean);
}

/**
 * Каноническая сериализация отдельного файла лицензии (.lic.json), размещаемого в #system.
 */
export function canonicalLicenseFileString(fileObj = {}) {
    const clean = {
        protocol: fileObj.protocol || LICENSE_FILE_PROTOCOL,
        fileId: String(fileObj.fileId || ''),
        kind: String(fileObj.kind || 'base'),
        licenseId: String(fileObj.licenseId || ''),
        ownerAccountId: String(fileObj.ownerAccountId || ''),
        ownerEmail: String(fileObj.ownerEmail || '').toLowerCase(),
        issuer: String(fileObj.issuer || defaultIssuerHost()),
        issuedAt: Number(fileObj.issuedAt || 0),
        expiresAt: fileObj.perpetual ? null : Number(fileObj.expiresAt || 0),
        perpetual: Boolean(fileObj.perpetual),
        seats: Number(fileObj.seats || 0),
        years: Number(fileObj.years || (fileObj.perpetual ? 0 : 1)),
        tier: String(fileObj.tier || 'enterprise').toLowerCase(),
        aiAgentsEnabled: fileObj.aiAgentsEnabled !== false,
        orderId: String(fileObj.orderId || ''),
        hardware: {
            hwid: String(fileObj.hardware?.hwid || ''),
            nodeFingerprint: String(fileObj.hardware?.nodeFingerprint || ''),
            sku: String(fileObj.hardware?.sku || PAK_HARDWARE_SPEC.sku),
        },
        customer: {
            name: String(fileObj.customer?.name || ''),
            inn: String(fileObj.customer?.inn || ''),
            email: String(fileObj.customer?.email || ''),
        },
    };
    return JSON.stringify(clean);
}

/**
 * Подписать объект лицензии закрытым ключом Ed25519 (PKCS8 DER base64).
 */
export function signLicenseCertificate(lic, privateKeyB64, publicKeyB64 = '') {
    const priv = crypto.createPrivateKey({
        key: Buffer.from(String(privateKeyB64), 'base64'),
        format: 'der',
        type: 'pkcs8',
    });
    const payload = canonicalLicenseString(lic);
    const sig = crypto.sign(null, Buffer.from(payload, 'utf8'), priv).toString('base64');
    return {
        ...lic,
        protocol: lic.protocol || LICENSE_PROTOCOL,
        issuerPublicKey: publicKeyB64 || lic.issuerPublicKey || '',
        signature: sig,
    };
}

/**
 * Проверить подпись Ed25519 сертификата лицензии строго по вшитым доверенным ключам Правообладателя ODANT.
 * Поле lic.issuerPublicKey внутри сертификата НЕ является источником доверия.
 */
export function verifyLicenseCertificate(lic, trustedPublicKeyB64 = '') {
    if (!lic || typeof lic !== 'object' || !lic.signature)
        return false;
    const trustedKeys = resolveTrustedAuthorityKeys(trustedPublicKeyB64);
    const payload = canonicalLicenseString(lic);
    const sigBuf = Buffer.from(String(lic.signature), 'base64');
    for (const pubB64 of trustedKeys) {
        try {
            const pub = crypto.createPublicKey({
                key: Buffer.from(String(pubB64), 'base64'),
                format: 'der',
                type: 'spki',
            });
            if (crypto.verify(null, Buffer.from(payload, 'utf8'), pub, sigBuf))
                return true;
        }
        catch { /* пробуем следующий доверенный ключ */ }
    }
    return false;
}

/**
 * Проверить подпись Ed25519 отдельного файла лицензии (.lic.json в папке #system)
 * строго по вшитым доверенным ключам Правообладателя ODANT.
 */
export function verifyLicenseFile(fileObj, trustedPublicKeyB64 = '') {
    if (!fileObj || typeof fileObj !== 'object' || !fileObj.signature)
        return false;
    const trustedKeys = resolveTrustedAuthorityKeys(trustedPublicKeyB64);
    const payload = canonicalLicenseFileString(fileObj);
    const sigBuf = Buffer.from(String(fileObj.signature), 'base64');
    for (const pubB64 of trustedKeys) {
        try {
            const pub = crypto.createPublicKey({
                key: Buffer.from(String(pubB64), 'base64'),
                format: 'der',
                type: 'spki',
            });
            if (crypto.verify(null, Buffer.from(payload, 'utf8'), pub, sigBuf))
                return true;
        }
        catch { /* пробуем следующий доверенный ключ */ }
    }
    return false;
}

/** Протокол криптографической лицензии купленного модуля Маркетплейса WORK. */
export const MODULE_LICENSE_PROTOCOL = 'WORK-MOD-LIC-v1';
/** Протокол v2: kind входит в каноническую строку и подпись (единый выпускател хаба). Старые v1-файлы остаются валидными. */
export const MODULE_LICENSE_PROTOCOL_V2 = 'WORK-MOD-LIC-v2';
const MODULE_GRACE_MS = 7 * 24 * 60 * 60 * 1000;

/** Дополнительные поля лицензии плагина (слоты, подписка, grace, пробный период). */
function moduleLicenseExtras(lic = {}) {
    const out = {};
    if (lic.maxProjects !== undefined && lic.maxProjects !== null)
        out.maxProjects = Math.max(0, Math.round(Number(lic.maxProjects) || 0));
    if (lic.licenseType !== undefined)
        out.licenseType = String(lic.licenseType || '');
    if (lic.period !== undefined && lic.period !== null)
        out.period = String(lic.period || 'month');
    if (lic.unit !== undefined && lic.unit !== null)
        out.unit = String(lic.unit || 'per_project');
    if (lic.autoRenew !== undefined)
        out.autoRenew = lic.autoRenew === true;
    if (lic.trialUntil !== undefined && lic.trialUntil !== null)
        out.trialUntil = Number(lic.trialUntil) || 0;
    if (lic.graceUntil !== undefined && lic.graceUntil !== null)
        out.graceUntil = Number(lic.graceUntil) || 0;
    if (lic.pricing !== undefined && lic.pricing !== null && typeof lic.pricing === 'object')
        out.pricing = lic.pricing;
    return out;
}

/** Каноническая строка лицензии модуля для подписи и проверки Ed25519. */
export function canonicalModuleLicenseString(lic = {}) {
    const base = {
        protocol: lic.protocol || MODULE_LICENSE_PROTOCOL,
        ...(lic.protocol === MODULE_LICENSE_PROTOCOL_V2 ? { kind: 'module' } : {}),
        licenseId: String(lic.licenseId || ''),
        moduleId: String(lic.moduleId || ''),
        ownerAccountId: String(lic.ownerAccountId || ''),
        nodeFingerprint: String(lic.nodeFingerprint || ''),
        price: Number(lic.price || 0),
        currency: String(lic.currency || 'RUB'),
        perpetual: lic.perpetual !== false,
        issuedAt: Number(lic.issuedAt || 0),
        expiresAt: lic.expiresAt ? Number(lic.expiresAt) : null,
        ...moduleLicenseExtras(lic),
    };
    return JSON.stringify(base);
}

/** Подписать файл лицензии модуля закрытым ключом Ed25519 (сервер Маркетплейса WORK). */
export function signModuleLicense(lic = {}, privateKeyB64 = '', publicKeyB64 = '') {
    const priv = crypto.createPrivateKey({
        key: Buffer.from(String(privateKeyB64), 'base64'),
        format: 'der',
        type: 'pkcs8',
    });
    const normalized = {
        protocol: lic.protocol === MODULE_LICENSE_PROTOCOL_V2 ? MODULE_LICENSE_PROTOCOL_V2 : MODULE_LICENSE_PROTOCOL,
        kind: 'module',
        licenseId: String(lic.licenseId || `MODLIC-${crypto.randomBytes(6).toString('hex').toUpperCase()}`),
        moduleId: String(lic.moduleId || ''),
        ownerAccountId: String(lic.ownerAccountId || ''),
        nodeFingerprint: String(lic.nodeFingerprint || ''),
        price: Number(lic.price || 0),
        currency: String(lic.currency || 'RUB'),
        perpetual: lic.perpetual !== false,
        issuedAt: Number(lic.issuedAt || Date.now()),
        expiresAt: lic.expiresAt ? Number(lic.expiresAt) : null,
        ...moduleLicenseExtras(lic),
    };
    const payload = canonicalModuleLicenseString(normalized);
    const sig = crypto.sign(null, Buffer.from(payload, 'utf8'), priv).toString('base64');
    return {
        ...normalized,
        issuerPublicKey: String(publicKeyB64 || ''),
        signature: sig,
    };
}

/** Проверить подпись Ed25519 лицензии модуля строго по доверенным публичным ключам ODANT. */
export function verifyModuleLicense(lic, trustedPublicKeyB64 = '') {
    if (!lic || typeof lic !== 'object' || !lic.signature || !lic.moduleId)
        return false;
    const trustedKeys = resolveTrustedAuthorityKeys(trustedPublicKeyB64);
    const payload = canonicalModuleLicenseString(lic);
    const sigBuf = Buffer.from(String(lic.signature), 'base64');
    for (const pubB64 of trustedKeys) {
        try {
            const pub = crypto.createPublicKey({
                key: Buffer.from(String(pubB64), 'base64'),
                format: 'der',
                type: 'spki',
            });
            if (crypto.verify(null, Buffer.from(payload, 'utf8'), pub, sigBuf))
                return true;
        }
        catch { /* пробуем следующий доверенный ключ */ }
    }
    return false;
}

/** Признак файла лицензии плагина в `#system`: префикс `license-plugin-` и прежний `license-module-` (имя до v1.0.184). */
export function isModuleLicenseFileName(name = '') {
    const n = String(name || '');
    return n.endsWith('.lic.json') && (n.startsWith('license-plugin-') || n.startsWith('license-module-'));
}

/** Безопасное имя файла лицензии плагина в `#system` (`license-plugin-<id>.lic.json`). */
export function moduleLicenseFileName(moduleId = '') {
    const safe = String(moduleId || '').trim().replace(/[^a-zA-Z0-9._-]/g, '_');
    return `license-plugin-${safe || 'unknown'}.lic.json`;
}

/** Сохранить проверенный файл лицензии плагина в `#system`. */
export function saveModuleLicenseFile(lic, { systemDir = defaultSystemDir(), trustedPublicKey = '' } = {}) {
    if (!verifyModuleLicense(lic, trustedPublicKey)) {
        const err = new Error(`Лицензия модуля ${lic?.moduleId || '?'} отклонена: неверная подпись центра сертификации ODANT`);
        err.code = 'UNTRUSTED_MODULE_LICENSE';
        throw err;
    }
    fs.mkdirSync(systemDir, { recursive: true });
    const fileName = moduleLicenseFileName(lic.moduleId);
    const fullPath = path.join(systemDir, fileName);
    const tmp = `${fullPath}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(lic, null, 2), 'utf8');
    fs.renameSync(tmp, fullPath);
    return { fileName, path: fullPath, license: lic };
}

/** Загрузить все лицензии плагинов из `#system` (включая истёкшие — для оценки grace-периода). */
export function loadModuleLicenses({ systemDir = defaultSystemDir(), trustedPublicKey = '' } = {}) {
    const out = new Map();
    try {
        if (!fs.existsSync(systemDir))
            return out;
        const names = fs.readdirSync(systemDir)
            .filter(name => isModuleLicenseFileName(name))
            .sort((a, b) => Number(b.startsWith('license-plugin-')) - Number(a.startsWith('license-plugin-')) || a.localeCompare(b));
        for (const name of names) {
            try {
                const parsed = JSON.parse(fs.readFileSync(path.join(systemDir, name), 'utf8'));
                if (!parsed?.moduleId)
                    continue;
                if (!verifyModuleLicense(parsed, trustedPublicKey))
                    continue;
                const id = String(parsed.moduleId);
                if (out.has(id))
                    continue;
                const existing = out.get(id);
                if (!existing || (existing.expiresAt && Number(existing.expiresAt) < Date.now()))
                    out.set(id, parsed);
            }
            catch { /* пропускаем битый файл */ }
        }
    }
    catch { /* ignore */ }
    return out;
}

/**
 * Все файлы лицензий плагинов из `#system` (включая файлы с невалидной подписью) — для таблицы лицензий
 * на странице «Лицензии». Проверка доступа (checkModuleLicenseSync) по-прежнему использует только валидные
 * файлы (loadModuleLicenses) и эти записи не принимает.
 */
export function loadModuleLicenseFilesFromSystem({ systemDir = defaultSystemDir(), trustedPublicKey = '' } = {}) {
    const out = [];
    try {
        if (!fs.existsSync(systemDir))
            return out;
        const names = fs.readdirSync(systemDir)
            .filter(name => isModuleLicenseFileName(name))
            .sort((a, b) => a.localeCompare(b));
        for (const name of names) {
            try {
                const parsed = JSON.parse(fs.readFileSync(path.join(systemDir, name), 'utf8'));
                if (!parsed?.moduleId)
                    continue;
                out.push({
                    fileName: name,
                    path: path.join(systemDir, name),
                    license: parsed,
                    signatureValid: verifyModuleLicense(parsed, trustedPublicKey),
                });
            }
            catch { /* битый файл пропускаем */ }
        }
    }
    catch { /* ignore */ }
    return out;
}

/** Быстрая синхронная проверка наличия валидной лицензии плагина для текущего сервера/владельца. */
export function checkModuleLicenseSync(moduleId = '', { systemDir = '', rootDir = '', trustedPublicKey = '', now = Date.now() } = {}) {
    const cleanId = String(moduleId || '').trim();
    if (!cleanId)
        return { valid: false, reason: 'Не указан идентификатор модуля' };
    const dir = systemDir || (rootDir ? rootSystemDir(rootDir) : defaultSystemDir());
    const map = loadModuleLicenses({ systemDir: dir, trustedPublicKey });
    const lic = map.get(cleanId);
    if (!lic)
        return { valid: false, reason: 'Лицензия модуля не найдена' };
    const binding = loadOwnerTokenBinding(dir);
    if (lic.ownerAccountId && binding?.accountId && lic.ownerAccountId !== binding.accountId) {
        return { valid: false, reason: 'Лицензия принадлежит другому аккаунту владельца' };
    }
    // per_server: лицензия привязана к железу этого сервера; копия на другой сервер не действует.
    if (lic.unit === 'per_server' && lic.nodeFingerprint) {
        const hw = getHardwareIdentity();
        if (hw.nodeFingerprint && lic.nodeFingerprint !== hw.nodeFingerprint) {
            return { valid: false, reason: 'Лицензия плагина привязана к другому серверу (per_server)' };
        }
    }
    const time = Number(now) || Date.now();
    if (lic.expiresAt && Number(lic.expiresAt) <= time) {
        const expiresAt = Number(lic.expiresAt);
        const graceUntil = Number(lic.graceUntil || 0) || (expiresAt + MODULE_GRACE_MS);
        if (time <= graceUntil) {
            return {
                valid: true,
                grace: true,
                graceUntil,
                expiresAt,
                license: lic,
                reason: 'Период лицензии истёк — действует grace-буфер',
            };
        }
        return {
            valid: false,
            grace: false,
            expired: true,
            graceUntil,
            expiresAt,
            license: lic,
            reason: 'Лицензия плагина истекла',
        };
    }
    return {
        valid: true,
        grace: false,
        graceUntil: lic.graceUntil ? Number(lic.graceUntil) : null,
        expiresAt: lic.expiresAt ? Number(lic.expiresAt) : null,
        license: lic,
    };
}

/**
 * Распарсить токен владельца (owk1.<payload_b64url>.<sig_b64url>), содержащий URL сервера поддержки.
 */
export function parseOwnerAccessToken(tokenStr = '') {
    const raw = String(tokenStr || '').trim();
    const parts = raw.split('.');
    if (parts.length !== 3 || parts[0] !== OWNER_TOKEN_PREFIX) {
        throw new Error('Некорректный формат токена владельца (ожидается owk1.<payload>.<signature>)');
    }
    try {
        const json = Buffer.from(parts[1], 'base64url').toString('utf8');
        const payload = JSON.parse(json);
        if (!payload?.hubUrl || !payload?.accountId || !payload?.tokenId) {
            throw new Error('В токене отсутствуют обязательные поля hubUrl / accountId / tokenId');
        }
        return {
            token: raw,
            prefix: parts[0],
            payloadB64: parts[1],
            signatureB64: parts[2],
            payload,
        };
    }
    catch (err) {
        throw new Error(`Не удалось декодировать токен владельца: ${err?.message || err}`);
    }
}

/**
 * Проверить криптографическую подпись Ed25519 токена владельца строго по вшитым доверенным ключам ODANT.
 * Поле payload.issuerPublicKey внутри самого токена НЕ является источником доверия.
 */
export function verifyOwnerAccessToken(tokenStr = '', trustedPublicKeyB64 = '') {
    try {
        const parsed = parseOwnerAccessToken(tokenStr);
        if (!parsed.signatureB64)
            return false;
        const trustedKeys = resolveTrustedAuthorityKeys(trustedPublicKeyB64);
        const signedData = Buffer.from(`${OWNER_TOKEN_PREFIX}.${parsed.payloadB64}`, 'utf8');
        const sigBuf = Buffer.from(parsed.signatureB64, 'base64url');
        for (const pubB64 of trustedKeys) {
            try {
                const pub = crypto.createPublicKey({
                    key: Buffer.from(String(pubB64), 'base64'),
                    format: 'der',
                    type: 'spki',
                });
                if (crypto.verify(null, signedData, pub, sigBuf))
                    return true;
            }
            catch { /* пробуем следующий доверенный ключ */ }
        }
        return false;
    }
    catch {
        return false;
    }
}

/**
 * Сохранить привязанный токен владельца в #system/owner-token.json (с обязательной проверкой подписи центра ODANT).
 */
export function saveOwnerTokenBinding(tokenStr, { systemDir = defaultSystemDir(), canonicalHubUrl = '', trustedPublicKey = '' } = {}) {
    const parsed = parseOwnerAccessToken(tokenStr);
    if (!verifyOwnerAccessToken(tokenStr, trustedPublicKey)) {
        const err = new Error(
            'Токен владельца отклонён: подпись не принадлежит официальному центру сертификации ODANT '
            + '(поддельный или неподтверждённый сервер лицензий).'
        );
        err.code = 'UNTRUSTED_LICENSE_SERVER';
        throw err;
    }
    const hubUrl = String(canonicalHubUrl || parsed.payload.hubUrl || DEFAULT_LICENSE_HUB_URL).replace(/\/+$/, '');
    const record = {
        token: parsed.token,
        hubUrl,
        accountId: parsed.payload.accountId,
        email: parsed.payload.email || '',
        licenseId: parsed.payload.licenseId || '',
        serverName: parsed.payload.serverName || '',
        tokenId: parsed.payload.tokenId,
        issuedAt: parsed.payload.issuedAt || Date.now(),
        boundAt: Date.now(),
    };
    const filePath = path.join(systemDir, 'owner-token.json');
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmp = `${filePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(record, null, 2), 'utf8');
    fs.renameSync(tmp, filePath);
    return record;
}

/**
 * Прочитать привязанный токен владельца из #system/owner-token.json.
 */
export function loadOwnerTokenBinding(systemDir = defaultSystemDir()) {
    try {
        const filePath = path.join(systemDir, 'owner-token.json');
        if (fs.existsSync(filePath)) {
            const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
            if (parsed?.token && parsed?.hubUrl)
                return parsed;
        }
    }
    catch { /* ignore */ }
    return null;
}

/**
 * Сохранить отдельные файлы лицензий (.lic.json) в папку #system (только после проверки подписи ODANT).
 */
export function saveLicenseFilesToSystem(licenseFiles = [], systemDir = defaultSystemDir(), { trustedPublicKey = '', replaceExisting = false } = {}) {
    if (!Array.isArray(licenseFiles))
        return [];
    fs.mkdirSync(systemDir, { recursive: true });
    const saved = [];
    const expectedNames = new Set();
    for (const item of licenseFiles) {
        const fileObj = item?.licenseFile || item;
        if (!fileObj || typeof fileObj !== 'object')
            continue;
        // Лицензии плагинов (kind:module) — свой протокол подписи и имя файла.
        if (fileObj.kind === 'module' || fileObj.moduleId) {
            if (!verifyModuleLicense(fileObj, trustedPublicKey)) {
                const err = new Error(
                    `Лицензия модуля ${fileObj.moduleId || '?'} отклонена: подпись не принадлежит официальному центру сертификации ODANT.`
                );
                err.code = 'UNTRUSTED_MODULE_LICENSE';
                throw err;
            }
            const fileName = moduleLicenseFileName(fileObj.moduleId);
            const fullPath = path.join(systemDir, fileName);
            const tmp = `${fullPath}.${process.pid}.tmp`;
            fs.writeFileSync(tmp, JSON.stringify(fileObj, null, 2), 'utf8');
            fs.renameSync(tmp, fullPath);
            expectedNames.add(fileName);
            saved.push({ fileName, path: fullPath, kind: 'module', fileId: fileObj.licenseId || fileObj.moduleId, seats: 0 });
            continue;
        }
        if (!fileObj.fileId)
            continue;
        if (!verifyLicenseFile(fileObj, trustedPublicKey)) {
            const err = new Error(
                `Файл лицензии ${fileObj.fileId} отклонён: подпись не принадлежит официальному центру сертификации ODANT.`
            );
            err.code = 'UNTRUSTED_LICENSE_FILE';
            throw err;
        }
        const safeName = String(item?.fileName || `license-${fileObj.kind || 'base'}-${fileObj.fileId}.lic.json`)
            .replace(/[^a-zA-Z0-9._-]/g, '_');
        expectedNames.add(safeName);
        const fullPath = path.join(systemDir, safeName);
        const tmp = `${fullPath}.${process.pid}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify(fileObj, null, 2), 'utf8');
        fs.renameSync(tmp, fullPath);
        saved.push({ fileName: safeName, path: fullPath, kind: fileObj.kind, fileId: fileObj.fileId, seats: fileObj.seats });
    }
    if (replaceExisting) {
        try {
            for (const name of fs.readdirSync(systemDir)) {
                // Лицензии плагинов живут отдельно от базовых/addon и не удаляются при синхронизации токена.
                if (name.endsWith('.lic.json') && !isModuleLicenseFileName(name) && !expectedNames.has(name)) {
                    try { fs.unlinkSync(path.join(systemDir, name)); } catch { /* ignore */ }
                }
            }
        }
        catch { /* ignore */ }
    }
    return saved;
}

/**
 * Прочитать все отдельные файлы лицензий (*.lic.json) из папки #system и проверить их подпись Ed25519.
 */
export function loadLicenseFilesFromSystem(systemDir = defaultSystemDir(), { trustedPublicKey = '' } = {}) {
    const result = [];
    try {
        if (!fs.existsSync(systemDir))
            return result;
        const entries = fs.readdirSync(systemDir);
        for (const name of entries) {
            if (!name.endsWith('.lic.json'))
                continue;
            const fullPath = path.join(systemDir, name);
            try {
                const raw = JSON.parse(fs.readFileSync(fullPath, 'utf8'));
                if (raw && typeof raw === 'object' && (raw.kind === 'base' || raw.kind === 'addon')) {
                    result.push({
                        fileName: name,
                        path: fullPath,
                        ...raw,
                        signatureValid: verifyLicenseFile(raw, trustedPublicKey),
                    });
                }
            }
            catch { /* skip broken */ }
        }
    }
    catch { /* ignore */ }
    return result;
}

/**
 * Вычислить аппаратный идентификатор ПАК (HWID + отпечаток узла WORK).
 */
/**
 * Вычислить HWID ПАК из параметров оборудования и ключа узла (та же формула, что в getHardwareIdentity).
 * Хаб пересчитывает HWID по присланным параметрам и ключу узла: так доказывается, что HWID
 * действительно образован от предъявленного nodePublicKey (защита bind-ссылки от подмены ключа).
 */
export function computeHardwareHwid({ cpuModel = '', cpuCores = 0, ramGb = 0, nodePublicKey = '', serverId = '' } = {}) {
    const raw = [String(cpuModel || ''), Number(cpuCores) || 0, Math.round(Number(ramGb) || 0), String(nodePublicKey || ''), String(serverId || '')].join('|');
    const hash = crypto.createHash('sha256').update(raw, 'utf8').digest('hex').slice(0, 16).toUpperCase();
    return 'PAK-' + hash.match(/.{4}/g).join('-');
}

export function getHardwareIdentity() {
    const cpus = os.cpus() || [];
    const cpuModel = cpus[0]?.model?.trim() || PAK_HARDWARE_SPEC.cpu;
    const cpuCores = cpus.length || 32;
    const totalMemGb = Math.round((os.totalmem() / (1024 ** 3)) * 10) / 10;
    const keys = serverKeys();
    const nodeFp = fingerprint(keys.publicKey);
    const srvId = typeof serverId === 'function' ? serverId() : String(serverId || '');
    const hwid = computeHardwareHwid({ cpuModel, cpuCores, ramGb: totalMemGb, nodePublicKey: keys.publicKey, serverId: srvId });
    return {
        hwid,
        serverId: srvId,
        nodeFingerprint: nodeFp,
        nodePublicKey: keys.publicKey,
        detectedCpu: cpuModel,
        detectedCores: cpuCores,
        detectedRamGb: totalMemGb,
        pakSpec: PAK_HARDWARE_SPEC,
    };
}

/**
 * Прочитать локальную лицензию из #system/license.json и файлов *.lic.json в #system.
 * Если ни одного файла лицензии в #system ещё нет — возвращает состояние неактивированной системы
 * (baseActivated: false, 1 сессия для BOSS, агентская система отключена).
 */
export function loadLocalLicense(customPath, { systemDir, trustedPublicKey = '' } = {}) {
    const resolvedSystemDir = systemDir || (customPath && customPath !== defaultLicenseFile() ? path.dirname(customPath) : defaultSystemDir());
    const resolvedCustomPath = customPath || path.join(resolvedSystemDir, 'license.json');
    let certFromJson = null;
    try {
        if (fs.existsSync(resolvedCustomPath)) {
            const parsed = JSON.parse(fs.readFileSync(resolvedCustomPath, 'utf8'));
            if (parsed && typeof parsed === 'object') {
                const sigOk = parsed.signature
                    ? (verifyLicenseCertificate(parsed, trustedPublicKey) || verifyLicenseFile(parsed, trustedPublicKey))
                    : false;
                if (sigOk)
                    certFromJson = parsed;
            }
        }
    }
    catch { /* ignore */ }

    const licFiles = loadLicenseFilesFromSystem(resolvedSystemDir, { trustedPublicKey });
    const baseFile = licFiles.find(f => f.kind === 'base' && f.signatureValid === true);
    const addonFiles = licFiles.filter(f => f.kind === 'addon' && f.signatureValid === true);
    const tokenBinding = loadOwnerTokenBinding(resolvedSystemDir);

    if (certFromJson || baseFile || addonFiles.length > 0) {
        const hw = getHardwareIdentity();
        const now = Date.now();
        const oneYearMs = 365 * 24 * 3600_000;
        // Отзыв, подписанный в сертификате, действует и при персистентном чтении после перезапуска.
        const revoked = certFromJson?.revoked === true;
        const baseActivated = !revoked && Boolean(
            (baseFile && baseFile.aiAgentsEnabled !== false)
            || (certFromJson && certFromJson.baseActivated !== false && certFromJson.signature)
        );

        // Объединяем подписки из сводного сертификата и отдельных файлов license-addon-*.lic.json
        const mergedAddonsMap = new Map();
        if (!revoked) {
            for (const sub of (certFromJson?.addonSubscriptions || [])) {
                if (sub?.id) mergedAddonsMap.set(sub.id, sub);
            }
            for (const af of addonFiles) {
                mergedAddonsMap.set(af.fileId, {
                    id: af.fileId,
                    tier: af.tier || 'business',
                    seats: Number(af.seats || 0),
                    years: Number(af.years || 1),
                    issuedAt: Number(af.issuedAt || now),
                    expiresAt: Number(af.expiresAt || 0),
                    orderId: af.orderId || '',
                    status: 'active',
                    fileName: af.fileName,
                });
            }
        }

        const issuedAt = Number(baseFile?.issuedAt || certFromJson?.issuedAt || now);
        return {
            protocol: LICENSE_PROTOCOL,
            licenseId: baseFile?.licenseId || certFromJson?.licenseId || ('PAK-BASE-' + hw.hwid.replace(/^PAK-/, '')),
            ownerAccountId: baseFile?.ownerAccountId || certFromJson?.ownerAccountId || tokenBinding?.accountId || '',
            ownerEmail: baseFile?.ownerEmail || certFromJson?.ownerEmail || tokenBinding?.email || '',
            baseActivated,
            revoked,
            revokedAt: certFromJson?.revokedAt || null,
            issuedAt,
            issuer: baseFile?.issuer || certFromJson?.issuer || defaultIssuerHost(),
            customer: baseFile?.customer || certFromJson?.customer || { name: 'Владелец ПАК WORK', inn: '', email: '' },
            hardware: baseFile?.hardware || certFromJson?.hardware || {
                hwid: hw.hwid,
                nodeFingerprint: hw.nodeFingerprint,
                sku: PAK_HARDWARE_SPEC.sku,
            },
            baseSeats: baseActivated ? Number(baseFile?.seats ?? certFromJson?.baseSeats ?? PAK_HARDWARE_SPEC.baseSeats) : 0,
            unlimited: !revoked && (certFromJson?.unlimited === true || baseFile?.unlimited === true),
            perpetualBase: baseActivated,
            addonSubscriptions: [...mergedAddonsMap.values()],
            support: certFromJson?.support || {
                tier: baseFile?.tier || PAK_HARDWARE_SPEC.includedSupportTier,
                includedUntil: issuedAt + oneYearMs,
                ticketsUsed: 0,
                bindCode: '',
            },
            issuerPublicKey: certFromJson?.issuerPublicKey || baseFile?.issuerPublicKey || '',
            signature: certFromJson?.signature || baseFile?.signature || '',
            signatureValid: true,
            hubUrl: tokenBinding?.hubUrl || certFromJson?.hubUrl || DEFAULT_LICENSE_HUB_URL,
            licenseFilesCount: licFiles.filter(f => f.signatureValid).length,
        };
    }

    // Состояние сразу после локальной установки системы (до получения командной базовой лицензии):
    // бесплатный режим «Солопренер» — 1 сессия (для первого пользователя BOSS), вся агентская ИИ-система включена.
    const hw = getHardwareIdentity();
    const now = Date.now();
    return {
        protocol: LICENSE_PROTOCOL,
        licenseId: 'PAK-UNLICENSED-' + hw.hwid.replace(/^PAK-/, ''),
        ownerAccountId: tokenBinding?.accountId || '',
        ownerEmail: tokenBinding?.email || '',
        baseActivated: false,
        unlicensed: true,
        issuedAt: now,
        issuer: defaultIssuerHost(),
        customer: {
            name: 'Локальная установка ODANT-WORK (ожидает привязки лицензии)',
            inn: '',
            email: tokenBinding?.email || '',
        },
        hardware: {
            hwid: hw.hwid,
            nodeFingerprint: hw.nodeFingerprint,
            sku: PAK_HARDWARE_SPEC.sku,
            cpu: PAK_HARDWARE_SPEC.cpu,
            ramGb: PAK_HARDWARE_SPEC.ramGb,
            ssdTb: PAK_HARDWARE_SPEC.ssdTb,
        },
        baseSeats: 0,
        perpetualBase: false,
        addonSubscriptions: [],
        support: {
            tier: 'start',
            includedUntil: 0,
            ticketsUsed: 0,
            bindCode: '',
        },
        hubUrl: tokenBinding?.hubUrl || DEFAULT_LICENSE_HUB_URL,
        licenseFilesCount: 0,
    };
}

/**
 * Сохранить лицензию в #system/license.json.
 */
export function saveLocalLicense(lic, customPath = defaultLicenseFile()) {
    const dir = path.dirname(customPath);
    fs.mkdirSync(dir, { recursive: true });
    const tmp = `${customPath}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(lic, null, 2), 'utf8');
    fs.renameSync(tmp, customPath);
    return lic;
}

/**
 * Рассчитать действующие рабочие места, статус агентской системы и активный уровень поддержки на текущий момент.
 */
export function evaluateLicenseState(lic = loadLocalLicense(), now = Date.now(), { trustedPublicKey = '' } = {}) {
    const signed = !!lic.signature;
    const signatureValid = signed
        ? (lic.signatureValid === true || verifyLicenseCertificate(lic, trustedPublicKey) || verifyLicenseFile(lic, trustedPublicKey))
        : false;
    // Если сертификат подписан, но подпись не принадлежит доверенному центру сертификации ODANT — лицензия отвергается
    const unlimited = lic.revoked !== true && (lic.unlimited === true || lic.unlimitedSeats === true);
    const isBaseLicensed = (!signed || signatureValid)
        && lic.revoked !== true
        && lic.baseActivated !== false
        && !lic.unlicensed
        && (unlimited || Number(lic.baseSeats ?? PAK_HARDWARE_SPEC.baseSeats) > 0);
    const baseSeats = unlimited
        ? Number.MAX_SAFE_INTEGER
        : (isBaseLicensed ? Math.max(0, Number(lic.baseSeats ?? PAK_HARDWARE_SPEC.baseSeats)) : 0);
    const unlicensedBossSeats = isBaseLicensed ? 0 : PAK_HARDWARE_SPEC.unlicensedBossSeats;
    const solopreneurMode = !isBaseLicensed;
    const aiAgentsEnabled = true;

    const subs = (lic.revoked === true || !Array.isArray(lic.addonSubscriptions)) ? [] : lic.addonSubscriptions;
    const activeSubs = [];
    const expiredSubs = [];

    let addonSeats = 0;
    let highestTier = null;
    let totalTicketsQuota = 0;
    let nearestExpiry = null;

    const tierRank = { start: 1, business: 2, enterprise: 3 };
    const oneYearMs = 365 * 24 * 3600_000;
    const baseSupportUntil = isBaseLicensed
        ? Number(lic.support?.includedUntil || ((Number(lic.issuedAt) || now) + oneYearMs))
        : 0;
    const baseSupportActive = isBaseLicensed && baseSupportUntil > now;

    if (baseSupportActive) {
        const baseTierKey = String(lic.support?.tier || PAK_HARDWARE_SPEC.includedSupportTier || 'enterprise').toLowerCase();
        const baseTierSpec = SUPPORT_TIERS[baseTierKey] || SUPPORT_TIERS.enterprise;
        highestTier = baseTierKey;
        totalTicketsQuota += baseSeats * baseTierSpec.ticketsPerSeatYear;
        nearestExpiry = baseSupportUntil;
    }

    for (const sub of subs) {
        if (!sub || sub.status === 'canceled' || sub.status === 'revoked')
            continue;
        const exp = Number(sub.expiresAt || 0);
        const seats = Math.max(0, Number(sub.seats || 0));
        const tierKey = String(sub.tier || 'start').toLowerCase();
        const tierSpec = SUPPORT_TIERS[tierKey] || SUPPORT_TIERS.start;
        if (exp > now && seats > 0) {
            activeSubs.push({ ...sub, tierSpec });
            addonSeats += seats;
            totalTicketsQuota += seats * tierSpec.ticketsPerSeatYear;
            if (!highestTier || (tierRank[tierKey] || 0) > (tierRank[highestTier] || 0))
                highestTier = tierKey;
            if (nearestExpiry === null || exp < nearestExpiry)
                nearestExpiry = exp;
        }
        else {
            expiredSubs.push(sub);
        }
    }

    // Продления поддержки (N мест × тариф × годы): расширяют квоту обращений и поднимают уровень SLA.
    const supportRenewalsList = (lic.revoked === true || !Array.isArray(lic.supportRenewals)) ? [] : lic.supportRenewals;
    const activeSupportRenewals = [];
    for (const r of supportRenewalsList) {
        if (!r || r.status === 'canceled' || r.status === 'revoked')
            continue;
        const exp = Number(r.expiresAt || 0);
        const seatsR = Math.max(0, Number(r.seats || 0));
        const tierKeyR = String(r.tier || 'start').toLowerCase();
        const tierSpecR = SUPPORT_TIERS[tierKeyR] || SUPPORT_TIERS.start;
        if (exp > now && seatsR > 0) {
            activeSupportRenewals.push({ ...r, tierSpec: tierSpecR });
            totalTicketsQuota += seatsR * tierSpecR.ticketsPerSeatYear;
            if (!highestTier || (tierRank[tierKeyR] || 0) > (tierRank[highestTier] || 0))
                highestTier = tierKeyR;
            if (nearestExpiry === null || exp < nearestExpiry)
                nearestExpiry = exp;
        }
    }

    // Нет активных периодов поддержки — уровень SLA не остаётся завышенным (Start, support.active=false),
    // симметрично getLicenseSummary хаба.
    const effectiveTierKey = highestTier || (baseSupportActive
        ? String(lic.support?.tier || PAK_HARDWARE_SPEC.includedSupportTier || 'enterprise').toLowerCase()
        : 'start');
    const effectiveTier = SUPPORT_TIERS[effectiveTierKey] || SUPPORT_TIERS.start;
    if (isBaseLicensed && totalTicketsQuota === 0) {
        totalTicketsQuota = baseSeats * SUPPORT_TIERS.start.ticketsPerSeatYear;
    }

    const hw = getHardwareIdentity();
    const hardwareMatch = (!lic.hardware?.hwid || lic.hardware.hwid === hw.hwid)
        && (!lic.hardware?.nodeFingerprint || lic.hardware.nodeFingerprint === hw.nodeFingerprint);

    const totalSeats = unlimited
        ? Number.MAX_SAFE_INTEGER
        : (isBaseLicensed ? (baseSeats + addonSeats) : unlicensedBossSeats);

    return {
        licenseId: lic.licenseId,
        ownerAccountId: lic.ownerAccountId || '',
        ownerEmail: lic.ownerEmail || '',
        baseLicensed: isBaseLicensed,
        revoked: lic.revoked === true,
        unlimited,
        solopreneurMode,
        aiAgentsEnabled,
        issuer: lic.issuer || defaultIssuerHost(),
        issuedAt: lic.issuedAt || now,
        customer: lic.customer || {},
        hardware: lic.hardware || {},
        localHwid: hw.hwid,
        serverName: resolveSelfServerName(),
        hardwareMatch,
        baseSeats,
        unlicensedBossSeats,
        perpetualBase: isBaseLicensed && lic.perpetualBase !== false,
        addonSeats,
        totalSeats,
        activeSubscriptions: activeSubs,
        activeSupportRenewals,
        expiredSubscriptions: expiredSubs,
        nearestExpiry,
        baseSupportUntil,
        baseSupportActive,
        support: {
            active: baseSupportActive || activeSubs.length > 0 || activeSupportRenewals.length > 0,
            tier: effectiveTier.id,
            tierName: effectiveTier.name,
            reactionMinutes: effectiveTier.reactionMinutes,
            reactionText: effectiveTier.reactionText,
            scheduleText: effectiveTier.scheduleText,
            ticketsQuota: totalTicketsQuota,
            ticketsUsed: Number(lic.support?.ticketsUsed || 0),
            ticketsRemaining: Math.max(0, totalTicketsQuota - Number(lic.support?.ticketsUsed || 0)),
            bindCode: lic.support?.bindCode || '',
            channels: effectiveTier.channels,
        },
        signed,
        signatureValid,
        hubUrl: lic.hubUrl || DEFAULT_LICENSE_HUB_URL,
    };
}

/**
 * Проверить, разрешена ли работа агентской ИИ-системы.
 * В бесплатном режиме «Солопренер» (1 пользователь BOSS) и при наличии базовой лицензии
 * агентская ИИ-система полностью открыта (на собственных ключах / локальных моделях).
 */
export function assertAgentSystemLicensed(options = {}) {
    const lic = options.license || loadLocalLicense(options.licensePath, { systemDir: options.systemDir });
    const state = evaluateLicenseState(lic, options.now);
    if (!state.aiAgentsEnabled) {
        const err = new Error(
            'Агентская ИИ-система отключена текущей конфигурацией лицензии. '
            + 'Зарегистрируйтесь в личном кабинете на сервере поддержки, получите токен владельца и привяжите его в разделе «Лицензирование».'
        );
        err.code = 'LICENSE_REQUIRED';
        throw err;
    }
    return true;
}

/**
 * Подсчитать одновременные активные пользовательские сессии (concurrent sessions в $server.sessions).
 */
export function getActiveWorkplaces(sessionsMap = globalThis.$server?.sessions) {
    const map = sessionsMap || {};
    const now = Date.now();
    const list = [];
    for (const [ssid, s] of Object.entries(map)) {
        if (!s?.uid || s.ephemeral || s.principal?.kind === 'node')
            continue;
        const hasOpenSocket = s.sockets && Object.values(s.sockets).some(sock => sock?.ws?.readyState === 1);
        const recentHttp = (now - (s.lastSeen || s.created || 0)) < 30 * 60_000;
        if (!hasOpenSocket && !recentHttp)
            continue;
        list.push({
            ssid: s.ssid || ssid,
            uid: s.uid,
            name: s.credentials?.label || s.credentials?.name || s.$user?.DATA?.label || s.uid,
            email: s.credentials?.email || s.$user?.DATA?.email || '',
            lastSeen: s.lastSeen || s.created || now,
            online: !!hasOpenSocket,
        });
    }
    return list;
}

/**
 * Проверить доступность одновременной пользовательской сессии (рабочего места) перед входом:
 *  - В бесплатном режиме «Солопренер» (без базовой лицензии) доступна 1 сессия (для BOSS).
 *  - После активации базовой лицензии доступно 10 вечных + активные срочные годовые места.
 */
export function assertWorkplaceAvailableForLogin(uid, { sessions, currentSsid = '', license, isAdmin = false, systemDir } = {}) {
    if (!uid)
        return true;
    const licState = evaluateLicenseState(license || loadLocalLicense(defaultLicenseFile(), { systemDir }));
    const activeSessions = getActiveWorkplaces(sessions);
    if (currentSsid && activeSessions.some(s => s.ssid === currentSsid))
        return true;

    if (!licState.baseLicensed) {
        if (!isAdmin && activeSessions.length >= 1) {
            throw new Error(
                'В бесплатном режиме «Солопренер» доступна только 1 одновременная сессия (BOSS). '
                + `Для подключения сотрудников (2+ пользователей) активируйте базовую лицензию в личном кабинете (${licState.hubUrl}) в разделе «Лицензирование».`
            );
        }
        if (activeSessions.length >= licState.totalSeats && !isAdmin) {
            throw new Error(
                'Система работает в бесплатном режиме «Солопренер» (1 сессия BOSS). Для работы сотрудников активируйте базовую лицензию на 10 вечных мест.'
            );
        }
        return true;
    }

    if (isAdmin)
        return true;
    if (activeSessions.length >= licState.totalSeats) {
        throw new Error(
            `Достигнут лимит одновременных сессий (рабочих мест) по лицензии ПАК WORK (${activeSessions.length} из ${licState.totalSeats}: `
            + `${licState.baseSeats} вечных + ${licState.addonSeats} годовых). `
            + `Для подключения дополнительных сотрудников оформите годовую лицензию (Start / Business / Enterprise) на ${licState.hubUrl}`
        );
    }
    return true;
}

/**
 * Проверить наличие предустановленных моделей ПАК в /MODELS/Local.
 */
export function inspectPreinstalledModels(rootDir = '.') {
    return PAK_HARDWARE_SPEC.preinstalledModels.map(m => {
        const rel = m.path.replace(/^\/+/, '');
        const classFile = path.join(rootDir, rel, '$ai', 'class.js');
        const canonicalWeightsDir = path.join(rootDir, rel, '$ai', '#weights');
        const legacyWeightsDir = path.join(rootDir, rel, '#weights');
        const weightsDir = fs.existsSync(canonicalWeightsDir) ? canonicalWeightsDir : legacyWeightsDir;
        const configured = fs.existsSync(classFile);
        let weightsReady = false;
        try {
            if (fs.existsSync(weightsDir)) {
                const files = fs.readdirSync(weightsDir);
                weightsReady = files.some(f => !f.endsWith('.part') && /\.(safetensors|gguf|bin|onnx|hgn|hnpw)$/i.test(f));
            }
        }
        catch { /* ignore */ }
        return {
            ...m,
            configured,
            weightsReady,
        };
    });
}

export const SEAT_VOLUME_DISCOUNTS = Object.freeze([
    { minSeats: 100, discountPercent: 25 },
    { minSeats: 50,  discountPercent: 20 },
    { minSeats: 25,  discountPercent: 15 },
    { minSeats: 10,  discountPercent: 10 },
    { minSeats: 5,   discountPercent: 5 },
    { minSeats: 1,   discountPercent: 0 },
]);

export function getVolumeDiscountPercent(seats = 1) {
    const count = Math.max(0, Math.floor(Number(seats || 0)));
    for (const d of SEAT_VOLUME_DISCOUNTS) {
        if (count >= d.minSeats)
            return d.discountPercent;
    }
    return 0;
}

/**
 * Полная сводка состояния ПАК, файлов лицензий в #system, привязанного токена и автообновления npm.
 */
/** Маска секретного токена для показа в UI/статусе: начало и хвост, середина скрыта. */
export function maskOwnerAccessToken(token) {
    const s = String(token || '');
    if (!s) return '';
    if (s.length <= 12) return '••••';
    return `${s.slice(0, 8)}…${s.slice(-4)}`;
}

export function getFullLicenseStatus(options = {}) {
    const sysDir = options.systemDir || (options.licensePath ? path.dirname(options.licensePath) : defaultSystemDir());
    const trustedPublicKey = options.trustedPublicKey || '';
    const lic = options.license || loadLocalLicense(options.licensePath || defaultLicenseFile(), { systemDir: sysDir, trustedPublicKey });
    const state = evaluateLicenseState(lic, options.now, { trustedPublicKey });
    const hardware = getHardwareIdentity();
    const activeUsers = getActiveWorkplaces(options.sessions);
    const models = inspectPreinstalledModels(options.rootDir || '.');
    const licenseFiles = loadLicenseFilesFromSystem(sysDir, { trustedPublicKey });
    // Лицензии плагинов (kind: module) из #system — для таблицы лицензий на странице «Лицензии» инсталляции:
    // показываем все файлы, включая невалидные по подписи (status invalid_signature; доступ они не дают).
    const nowTs = Date.now();
    const moduleLicenses = loadModuleLicenseFilesFromSystem({ systemDir: sysDir, trustedPublicKey }).map(({ fileName, path: filePath, license: m, signatureValid }) => {
        const expiresAt = Number(m.expiresAt || 0);
        const trialUntil = Number(m.trialUntil || 0);
        const graceUntil = Number(m.graceUntil || 0) || (expiresAt ? expiresAt + MODULE_GRACE_MS : 0);
        const trialExpired = Boolean(trialUntil && trialUntil <= nowTs);
        const expired = Boolean(expiresAt && expiresAt <= nowTs);
        const inGrace = Boolean(expired && graceUntil && nowTs <= graceUntil);
        let status = 'active';
        if (!signatureValid)
            status = 'invalid_signature';
        else if (trialExpired)
            status = 'trial_expired';
        else if (trialUntil && !expiresAt && !expired)
            status = 'trial';
        else if (expired)
            status = inGrace ? 'grace' : 'expired';
        return {
            moduleId: String(m.moduleId || ''),
            fileName,
            path: filePath,
            signatureValid: Boolean(signatureValid),
            licenseType: String(m.licenseType || ''),
            unit: String(m.unit || ''),
            maxProjects: Number(m.maxProjects || 0),
            perpetual: m.perpetual === true || !expiresAt,
            issuedAt: Number(m.issuedAt || 0),
            expiresAt,
            trialUntil,
            graceUntil: graceUntil || null,
            active: Boolean(signatureValid) && (status === 'active' || status === 'trial' || status === 'grace'),
            status,
        };
    });
    const tokenBinding = loadOwnerTokenBinding(sysDir);
    const autoUpdate = loadAutoUpdateState(options.rootDir || '.');

    return {
        ...state,
        activeSeatsCount: activeUsers.length,
        availableSeatsCount: Math.max(0, state.totalSeats - activeUsers.length),
        activeUsers,
        hardware,
        pakSpec: PAK_HARDWARE_SPEC,
        supportTiers: Object.values(SUPPORT_TIERS),
        volumeDiscounts: SEAT_VOLUME_DISCOUNTS,
        preinstalledModels: models,
        licenseFiles,
        moduleLicenses,
        tokenBinding: tokenBinding ? {
            bound: true,
            // Секрет не отдаётся в статусе уровня read: только маска. Полное значение — license_reveal_token (admin).
            token: maskOwnerAccessToken(tokenBinding.token),
            hasToken: Boolean(tokenBinding.token),
            hubUrl: tokenBinding.hubUrl,
            accountId: tokenBinding.accountId,
            email: tokenBinding.email,
            licenseId: tokenBinding.licenseId || '',
            serverName: tokenBinding.serverName || '',
            tokenId: tokenBinding.tokenId,
            boundAt: tokenBinding.boundAt,
        } : { bound: false, token: '' },
        autoUpdate,
    };
}

/**
 * Калькулятор стоимости заказа из атомов (зеркало каталога хаба):
 * пак «Бизнес» с железом «от» 4 700 000 ₽ или лицензия без железа 4 000 000 ₽;
 * годовые места (лицензия 16 000 ₽ + поддержка тарифа = 21 000/26 000/31 000 ₽/место/год);
 * вечные места 400 000 ₽; продление поддержки N мест × тариф × годы; скидка от объёма на докупку мест.
 */
export function calculateLicenseQuote({
    includeBasePak = false,
    includeBaseLicenseOnly = false,
    packId = '',
    baseMode = '',
    customSeats = 0,
    hardwarePriceRub = null,
    includeInstallation = null,
    tier = 'business',
    addonSeats = 1,
    years = 1,
    perpetualSeats = 0,
    supportRenewalSeats = 0,
    supportTier = '',
    supportYears = 1,
} = {}) {
    const tierKey = String(tier || 'business').toLowerCase();
    const tierSpec = SUPPORT_TIERS[tierKey] || SUPPORT_TIERS.business;
    const seatsCount = Math.max(0, Math.floor(Number(addonSeats || 0)));
    const yearsCount = Math.max(1, Math.min(5, Math.floor(Number(years || 1))));
    const perpetualCount = Math.max(0, Math.floor(Number(perpetualSeats || 0)));
    const supportSeats = Math.max(0, Math.floor(Number(supportRenewalSeats || 0)));
    const supportYearsCount = Math.max(1, Math.min(5, Math.floor(Number(supportYears || 1))));
    const supportTierSpec = SUPPORT_TIERS[String(supportTier || tier || 'business').toLowerCase()] || tierSpec;
    const discountPercent = getVolumeDiscountPercent(seatsCount + perpetualCount);

    const explicitPack = String(packId || '').trim().toLowerCase();
    const packKey = PACK_SEAT_LOTS[explicitPack] ? explicitPack : 'business';
    let mode = String(baseMode || '').trim().toLowerCase();
    if (!mode) mode = includeBasePak ? 'with_hardware' : (includeBaseLicenseOnly ? 'license_only' : 'none');
    if (!['with_hardware', 'license_only', 'none'].includes(mode)) mode = 'none';
    const hasFullPak = mode === 'with_hardware';
    const hasBaseLicOnly = mode === 'license_only';
    const hasPack = hasFullPak || hasBaseLicOnly;
    const customLot = Math.max(0, Math.floor(Number(customSeats || 0)));
    const packSeats = hasPack ? (customLot > 0 ? customLot : PACK_SEAT_LOTS[packKey]) : 0;
    const packSeatsRub = packSeats * LICENSE_PRICING.perpetualSeatRub;
    const defaultHardwareRub = PACK_HARDWARE_PRICES[packKey] || 0;
    const hardwareRub = hasFullPak ? Math.max(0, Number(hardwarePriceRub ?? defaultHardwareRub) || 0) : 0;
    const installationRub = (hasFullPak && includeInstallation !== false) ? LICENSE_PRICING.installationRub : 0;
    const baseRub = hasFullPak ? (hardwareRub + installationRub + packSeatsRub) : (hasBaseLicOnly ? packSeatsRub : 0);

    const addonsGrossRub = seatsCount * tierSpec.pricePerUserYearRub * yearsCount;
    const addonsDiscountRub = Math.round(addonsGrossRub * (discountPercent / 100));
    const addonsRub = addonsGrossRub - addonsDiscountRub;
    const addonsLicenseGrossRub = seatsCount * tierSpec.licensePricePerUserYearRub * yearsCount;
    const addonsLicenseRub = seatsCount > 0 ? Math.round(addonsLicenseGrossRub * (1 - discountPercent / 100)) : 0;
    const addonsSupportRub = Math.max(0, addonsRub - addonsLicenseRub);
    const perpetualGrossRub = perpetualCount * LICENSE_PRICING.perpetualSeatRub;
    const perpetualDiscountRub = Math.round(perpetualGrossRub * (discountPercent / 100));
    const perpetualRub = perpetualGrossRub - perpetualDiscountRub;
    const supportRenewalRub = supportSeats * supportTierSpec.supportPricePerUserYearRub * supportYearsCount;
    return {
        includeBasePak: hasFullPak,
        includeBaseLicenseOnly: hasBaseLicOnly,
        packId: packKey,
        baseMode: mode,
        hardwareAmountRub: hardwareRub,
        installationAmountRub: installationRub,
        basePakPriceRub: hasFullPak ? baseRub : 0,
        baseLicenseOnlyPriceRub: hasBaseLicOnly ? packSeatsRub : 0,
        baseSeatsIncluded: packSeats,
        tier: tierSpec.id,
        tierName: tierSpec.name,
        pricePerUserYearRub: tierSpec.pricePerUserYearRub,
        licensePricePerUserYearRub: tierSpec.licensePricePerUserYearRub,
        supportPricePerUserYearRub: tierSpec.supportPricePerUserYearRub,
        addonSeats: seatsCount,
        years: yearsCount,
        volumeDiscountPercent: discountPercent,
        addonsGrossRub,
        addonsDiscountRub,
        addonsTotalRub: addonsRub,
        addonsLicenseRub,
        addonsSupportRub,
        perpetualSeats: perpetualCount,
        perpetualGrossRub,
        perpetualDiscountRub,
        perpetualTotalRub: perpetualRub,
        // База партнёрской скидки — только лицензии на места (лот пака + годовые лицензии + вечные места).
        licenseAmountRub: packSeatsRub + perpetualRub + addonsLicenseRub,
        supportRenewalSeats: supportSeats,
        supportRenewalYears: supportYearsCount,
        supportRenewalTier: supportTierSpec.id,
        supportRenewalRub,
        totalRub: baseRub + addonsRub + perpetualRub + supportRenewalRub,
        reactionText: tierSpec.reactionText,
        ticketsPerYear: seatsCount * tierSpec.ticketsPerSeatYear,
    };
}

function resolvePublishOrigin(explicit = '') {
    const raw = String(explicit || getPublicOrigin() || PUBLIC_ORIGIN || '').trim();
    if (!raw)
        return '';
    try {
        const u = new URL(raw);
        if (u.protocol !== 'https:' && u.protocol !== 'http:')
            return '';
        const h = u.hostname.toLowerCase();
        if (!h || h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '0.0.0.0' || h.endsWith('.local') || h.startsWith('127.'))
            return '';
        return u.origin;
    }
    catch {
        return '';
    }
}

/** Сведения об устройстве (имя хоста и ОС) для регистрации сервера на хабе. */
function resolveSelfOsInfo() {
    try {
        return {
            hostname: String(os.hostname?.() || '').trim(),
            os: String(process.platform || '').trim(),
        };
    }
    catch {
        return { hostname: '', os: '' };
    }
}

/**
 * Понятное имя сервера для кабинета: имя устройства (hostname) → метка WORK → «Сервер <короткий HWID>».
 * Дефолт «Сервер WORK» больше не подставляется — одинаковые имена неразличимы в списке серверов.
 */
function resolveSelfServerName() {
    const info = resolveSelfOsInfo();
    const host = info.hostname;
    if (host && host.toLowerCase() !== 'localhost')
        return host;
    const lbl = String(globalThis.WORK?.label || globalThis.WORK?.DATA?.label || '').trim();
    if (lbl && lbl !== 'WORK')
        return lbl;
    try {
        const hwid = String(getHardwareIdentity()?.hwid || '');
        const tail = hwid.split('-').pop() || hwid.slice(-4);
        if (tail)
            return `Сервер ${tail}`;
    }
    catch { /* ignore */ }
    return 'Сервер';
}

/**
 * Безопасно разобрать JSON-ответ от сервера поддержки: если вернулся HTML (например, редирект на лендинг
 * или заглушка прокси) или невалидный JSON — вернуть понятную ошибку с адресом baseUrl.
 */
async function parseSupportHubJson(res, baseUrl, actionLabel = 'запрос к серверу поддержки') {
    const ct = String(res.headers?.get?.('content-type') || '').toLowerCase();
    const text = typeof res.text === 'function'
        ? await res.text().catch(() => '')
        : JSON.stringify(await res.json());
    const trimmed = String(text || '').trim();
    if (!trimmed) {
        throw new Error(`Сервер поддержки (${baseUrl}) вернул пустой ответ при «${actionLabel}» (HTTP ${res.status || 200}).`);
    }
    try {
        return JSON.parse(trimmed);
    }
    catch {
        const looksLikeHtml = ct.includes('text/html') || /^<!doctype|^<html/i.test(trimmed);
        if (looksLikeHtml) {
            throw new Error(
                `Сервер поддержки (${baseUrl}) вернул HTML-страницу вместо JSON при «${actionLabel}» (HTTP ${res.status || 200}). `
                + `Проверьте, что в токене указан актуальный адрес сервера поддержки и активны маршруты /api/license.`
            );
        }
        throw new Error(
            `Сервер поддержки (${baseUrl}) вернул некорректный JSON при «${actionLabel}» (HTTP ${res.status || 200}): ${trimmed.slice(0, 160)}`
        );
    }
}

/**
 * Поиск серверов WORK в каталоге центра поддержки и лицензирования.
 */
export async function discoverNetworkServers({
    query = '',
    hubUrl = '',
    systemDir = defaultSystemDir(),
    licensePath = defaultLicenseFile(),
    trustedPublicKey = '',
    fetchImpl = globalThis.fetch,
} = {}) {
    const sysDir = systemDir || (licensePath ? path.dirname(licensePath) : defaultSystemDir());
    const tokenBinding = loadOwnerTokenBinding(sysDir);
    const lic = loadLocalLicense(licensePath || path.join(sysDir, 'license.json'), { systemDir: sysDir, trustedPublicKey });
    const hw = getHardwareIdentity();
    const baseUrl = String(hubUrl || tokenBinding?.hubUrl || lic.hubUrl || DEFAULT_LICENSE_HUB_URL).replace(/\/+$/, '');
    const headers = { 'Content-Type': 'application/json' };
    if (tokenBinding?.token)
        headers.Authorization = `Bearer ${tokenBinding.token}`;

    const res = await fetchImpl(`${baseUrl}/api/network/servers`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
            query: String(query || '').trim(),
            token: tokenBinding?.token || '',
            licenseId: lic.unlicensed ? '' : lic.licenseId,
            nodeFingerprint: hw.nodeFingerprint,
            hwid: hw.hwid,
        }),
    });
    if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw new Error(`Сервер поддержки (${baseUrl}) ответил HTTP ${res.status}: ${text.slice(0, 200)}`);
    }
    const data = await parseSupportHubJson(res, baseUrl, 'поиск серверов');
    return {
        hubUrl: baseUrl,
        publicOrigin: resolvePublishOrigin(),
        servers: Array.isArray(data?.servers) ? data.servers : [],
    };
}

/**
 * Обновить статус публикации сервера WORK в каталоге центра поддержки.
 */
export async function publishNetworkServer({
    discoverable = true,
    publicOrigin = '',
    serverName = '',
    hubUrl = '',
    systemDir = defaultSystemDir(),
    licensePath = defaultLicenseFile(),
    trustedPublicKey = '',
    fetchImpl = globalThis.fetch,
} = {}) {
    const sysDir = systemDir || (licensePath ? path.dirname(licensePath) : defaultSystemDir());
    const tokenBinding = loadOwnerTokenBinding(sysDir);
    const lic = loadLocalLicense(licensePath || path.join(sysDir, 'license.json'), { systemDir: sysDir, trustedPublicKey });
    const hw = getHardwareIdentity();
    const baseUrl = String(hubUrl || tokenBinding?.hubUrl || lic.hubUrl || DEFAULT_LICENSE_HUB_URL).replace(/\/+$/, '');
    const effectiveOrigin = resolvePublishOrigin(publicOrigin);
    if (discoverable && !effectiveOrigin) {
        throw new Error('Укажите публичный адрес сервера (PUBLIC_ORIGIN, не localhost) для публикации в каталоге');
    }
    const headers = { 'Content-Type': 'application/json' };
    if (tokenBinding?.token)
        headers.Authorization = `Bearer ${tokenBinding.token}`;

    const res = await fetchImpl(`${baseUrl}/api/network/publish`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
            token: tokenBinding?.token || '',
            licenseId: lic.unlicensed ? '' : lic.licenseId,
            hwid: hw.hwid,
            nodeFingerprint: hw.nodeFingerprint,
            nodePublicKey: hw.nodePublicKey,
            serverId: hw.serverId,
            publicOrigin: effectiveOrigin,
            serverName: String(serverName || resolveSelfServerName()),
            discoverable: Boolean(discoverable),
        }),
    });
    if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw new Error(`Сервер поддержки (${baseUrl}) отклонил публикацию (HTTP ${res.status}): ${text.slice(0, 200)}`);
    }
    return parseSupportHubJson(res, baseUrl, 'публикация сервера');
}

const _moduleAutoInstallAt = new Map();

/**
 * Дистрибутив WORK всегда без плагинов: доставленная синком валидная модульная лицензия означает право
 * владельца на плагин — если каталога плагина ещё нет, ставим его штатным buyAndInstallModule из
 * маркетплейса хаба (без прикладных имён плагинов; общий механизм для любого модуля).
 * Сбой установки не ломает синхронизацию лицензий.
 */
async function ensureModulePluginsInstalled({ systemDir = '', hubUrl = '', moduleIds = [] } = {}) {
    try {
        if (process.env.WORK_PLUGIN_AUTOINSTALL === '0')
            return;
        const rootDir = path.resolve(systemDir, '..', '..');
        // Только реальное дерево WORK (`<root>/<meta>/#system` + `sources/`), не временные каталоги тестов.
        if (path.basename(systemDir) !== '#system' || !fs.existsSync(path.join(rootDir, 'sources')))
            return;
        const pluginsDir = path.join(rootDir, 'PLUGINS');
        for (const rawId of (Array.isArray(moduleIds) ? moduleIds : [])) {
            const moduleId = String(rawId || '').trim();
            if (!moduleId)
                continue;
            if (fs.existsSync(path.join(pluginsDir, moduleId)))
                continue;
            const lastAt = Number(_moduleAutoInstallAt.get(moduleId) || 0);
            if (lastAt && Date.now() - lastAt < 10 * 60_000)
                continue;
            _moduleAutoInstallAt.set(moduleId, Date.now());
            try {
                const mp = await import('../marketplace/index.js');
                if (typeof mp?.buyAndInstallModule !== 'function')
                    return;
                await mp.buyAndInstallModule({
                    moduleId,
                    hubUrl: String(hubUrl || '').replace(/\/+$/, ''),
                    rootDir,
                    modulesRootDir: pluginsDir,
                });
            }
            catch (err) {
                console.warn(`[license] Автоустановка плагина ${moduleId} не выполнена:`, err?.message || err);
            }
        }
    }
    catch { /* ignore */ }
}

/**
 * Привязать токен владельца (owk1...) к локальному WORK и сразу скачать файлы лицензий из личного кабинета в #system.
 */
export async function bindOwnerTokenAndSync({
    token,
    hubUrlOverride = '',
    systemDir = defaultSystemDir(),
    licensePath,
    trustedPublicKey = '',
    fetchImpl = globalThis.fetch,
} = {}) {
    const parsed = parseOwnerAccessToken(token);
    if (!verifyOwnerAccessToken(token, trustedPublicKey)) {
        const err = new Error(
            'Токен владельца отклонён: подпись не принадлежит официальному центру сертификации ODANT '
            + '(поддельный или неподтверждённый сервер лицензий).'
        );
        err.code = 'UNTRUSTED_LICENSE_SERVER';
        throw err;
    }
    let cleanOverride = '';
    if (String(hubUrlOverride || '').trim()) {
        const u = new URL(String(hubUrlOverride).trim());
        if (u.protocol !== 'http:' && u.protocol !== 'https:')
            throw new Error('Некорректный URL сервера поддержки (ожидается http:// или https://)');
        cleanOverride = `${u.origin}${u.pathname}`.replace(/\/+$/, '');
    }
    const hw = getHardwareIdentity();
    // Адрес из сохранённой привязки того же токена важнее адреса внутри payload:
    // привязка обновляется каноническим адресом сервера поддержки при успешном обмене.
    const savedBinding = loadOwnerTokenBinding(systemDir);
    let savedHubUrl = '';
    if (savedBinding?.token === parsed.token && savedBinding?.hubUrl) {
        try {
            const su = new URL(String(savedBinding.hubUrl).trim());
            if (su.protocol === 'http:' || su.protocol === 'https:')
                savedHubUrl = `${su.origin}${su.pathname}`.replace(/\/+$/, '');
        }
        catch { /* некорректный адрес в привязке игнорируем */ }
    }
    // hubUrlOverride — недоверенный ввод из UI/тела запроса: в него уходит Bearer-токен.
    // Разрешаем только origin'ы из доверенных источников: подписанный payload токена,
    // сохранённая привязка того же токена, дефолт/окружение и адрес хаба из настроек корня
    // (свойство supportHubUrl — конфигурация дерева, не ввод запроса).
    // Сравниваем origin целиком (схема+хост+порт): это исключает downgrade доверенного хоста на http.
    const allowedOrigins = new Set();
    const addTrustedOrigin = (raw) => {
        try {
            const tu = new URL(String(raw || '').trim());
            if (tu.protocol === 'http:' || tu.protocol === 'https:')
                allowedOrigins.add(tu.origin.toLowerCase());
        }
        catch { /* некорректный адрес игнорируем */ }
    };
    addTrustedOrigin(DEFAULT_LICENSE_HUB_URL);
    addTrustedOrigin(parsed.payload.hubUrl);
    addTrustedOrigin(savedHubUrl);
    addTrustedOrigin(globalThis.WORK?.DATA?.supportHubUrl);
    if (cleanOverride) {
        const overrideOrigin = new URL(cleanOverride).origin.toLowerCase();
        if (!allowedOrigins.has(overrideOrigin)) {
            const err = new Error(
                `Адрес сервера поддержки ${overrideOrigin} не входит в список доверенных: `
                + 'токен не может быть отправлен на неизвестный адрес.'
            );
            err.code = 'UNTRUSTED_HUB_OVERRIDE';
            throw err;
        }
    }
    let baseUrl = String(cleanOverride || savedHubUrl || parsed.payload.hubUrl || DEFAULT_LICENSE_HUB_URL).replace(/\/+$/, '');
    if (!baseUrl)
        throw new Error('Не указан адрес сервера поддержки (hubUrl)');
    const osInfo = resolveSelfOsInfo();
    const reqBody = JSON.stringify({
        token: parsed.token,
        hwid: hw.hwid,
        nodeFingerprint: hw.nodeFingerprint,
        nodePublicKey: hw.nodePublicKey,
        serverId: hw.serverId,
        publicOrigin: resolvePublishOrigin(),
        serverName: resolveSelfServerName(),
        hostname: osInfo.hostname,
        os: osInfo.os,
    });

    const postSync = async (targetUrl) => {
        const res = await fetchImpl(`${targetUrl}/api/license/sync-by-token`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${parsed.token}`,
            },
            body: reqBody,
        });
        if (!res.ok) {
            const text = await res.text().catch(() => '');
            throw new Error(`Сервер поддержки (${targetUrl}) отклонил привязку токена (HTTP ${res.status}): ${text.slice(0, 200)}`);
        }
        return await parseSupportHubJson(res, targetUrl, 'привязка токена');
    };

    let data;
    try {
        data = await postSync(baseUrl);
    }
    catch (firstErr) {
        // Если адрес в токене вернул HTML вместо JSON, пробуем резервные адреса — только доверенные
        // (origin из allowlist или локальный loopback), чтобы токен не ушёл на посторонний хост.
        const isLoopbackUrl = (raw) => {
            try {
                const h = new URL(raw).hostname.toLowerCase();
                return h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '[::1]';
            }
            catch { return false; }
        };
        const fallbacks = [
            String(DEFAULT_LICENSE_HUB_URL || '').trim().replace(/\/+$/, ''),
            String(resolvePublishOrigin() || '').trim().replace(/\/+$/, ''),
        ].filter((u, i, arr) => {
            if (!u || u === baseUrl || arr.indexOf(u) !== i)
                return false;
            try {
                return allowedOrigins.has(new URL(u).origin.toLowerCase()) || isLoopbackUrl(u);
            }
            catch { return false; }
        });
        let recovered = null;
        for (const fb of fallbacks) {
            try {
                recovered = await postSync(fb);
                baseUrl = fb;
                break;
            }
            catch { /* пробуем следующий */ }
        }
        if (!recovered)
            throw firstErr;
        data = recovered;
    }
    // Сохраняем owner-token.json только после успешного ответа сервера поддержки
    const effectiveHubUrl = String(data.canonicalHubUrl || baseUrl).replace(/\/+$/, '');
    const binding = saveOwnerTokenBinding(token, { systemDir, canonicalHubUrl: effectiveHubUrl, trustedPublicKey });

    if (Array.isArray(data.licenseFiles)) {
        const isModuleEntry = f => {
            const o = f?.licenseFile || f;
            return o?.kind === 'module' || Boolean(o?.moduleId);
        };
        const moduleFiles = data.licenseFiles.filter(isModuleEntry);
        const baseFiles = data.licenseFiles.filter(f => !isModuleEntry(f));
        // Базовые/addon: строгая проверка подписи, файлы вне ответа хаба снимаются.
        saveLicenseFilesToSystem(baseFiles, systemDir, { trustedPublicKey, replaceExisting: true });
        // Покупки плагинов: поштучно, недоверенная подпись не блокирует базовую синхронизацию.
        const deliveredModuleIds = new Set();
        for (const item of moduleFiles) {
            const lic = item?.licenseFile || item;
            try {
                saveModuleLicenseFile(lic, { systemDir, trustedPublicKey });
                deliveredModuleIds.add(String(lic.moduleId));
            }
            catch { /* модульная лицензия с недоверенной подписью пропускается */ }
        }
        // Авторитетный список покупок от хаба (moduleSync): возвращённые покупки снимаем локально.
        if (data.moduleSync === true) {
            try {
                for (const name of fs.readdirSync(systemDir)) {
                    if (!isModuleLicenseFileName(name))
                        continue;
                    try {
                        const raw = JSON.parse(fs.readFileSync(path.join(systemDir, name), 'utf8'));
                        if (raw?.moduleId && !deliveredModuleIds.has(String(raw.moduleId)))
                            fs.unlinkSync(path.join(systemDir, name));
                    }
                    catch { /* битый файл не трогаем */ }
                }
            }
            catch { /* ignore */ }
        }
        await ensureModulePluginsInstalled({ systemDir, hubUrl: effectiveHubUrl, moduleIds: [...deliveredModuleIds] });
    }

    const targetLicPath = licensePath || path.join(systemDir, 'license.json');
    if (data.certificate) {
        if (!verifyLicenseCertificate(data.certificate, trustedPublicKey)) {
            const err = new Error('Сертификат лицензии отклонён: подпись не принадлежит официальному центру сертификации ODANT.');
            err.code = 'UNTRUSTED_LICENSE_CERTIFICATE';
            throw err;
        }
        const updated = {
            ...data.certificate,
            ownerAccountId: data.accountId || data.certificate.ownerAccountId || binding.accountId,
            ownerEmail: data.ownerEmail || data.certificate.ownerEmail || binding.email,
            baseActivated: data.baseActivated !== false,
            hubUrl: effectiveHubUrl,
        };
        saveLocalLicense(updated, targetLicPath);
        return getFullLicenseStatus({ license: updated, licensePath: targetLicPath, systemDir, trustedPublicKey });
    }

    return getFullLicenseStatus({ licensePath: targetLicPath, systemDir, trustedPublicKey });
}

/**
 * Отвязать токен владельца (owk1...) от локального WORK и удалить связанные файлы базовых/addon лицензий из #system.
 * Лицензии плагинов (префиксы license-plugin-* и license-module-*) — покупки владельца, при отвязке не удаляются.
 */
export function unbindOwnerToken({ systemDir = defaultSystemDir(), licensePath } = {}) {
    const tokenFile = path.join(systemDir, 'owner-token.json');
    const targetLicPath = licensePath || path.join(systemDir, 'license.json');
    try { if (fs.existsSync(tokenFile)) fs.unlinkSync(tokenFile); } catch { /* ignore */ }
    try { if (fs.existsSync(targetLicPath)) fs.unlinkSync(targetLicPath); } catch { /* ignore */ }
    try {
        if (fs.existsSync(systemDir)) {
            for (const name of fs.readdirSync(systemDir)) {
                if (name.endsWith('.lic.json') && !isModuleLicenseFileName(name)) {
                    try { fs.unlinkSync(path.join(systemDir, name)); } catch { /* ignore */ }
                }
            }
        }
    }
    catch { /* ignore */ }
    return getFullLicenseStatus({ systemDir, licensePath: targetLicPath });
}

/**
 * Синхронизировать лицензию с сервером поддержки (по привязанному токену владельца или напрямую).
 */
export async function syncWithLicenseHub({ hubUrl, licensePath, systemDir, token, trustedPublicKey = '', fetchImpl = globalThis.fetch } = {}) {
    const sysDir = systemDir || (licensePath ? path.dirname(licensePath) : defaultSystemDir());
    const tokenBinding = loadOwnerTokenBinding(sysDir);
    const activeToken = token || tokenBinding?.token || '';

    if (activeToken) {
        return bindOwnerTokenAndSync({
            token: activeToken,
            hubUrlOverride: hubUrl || '',
            systemDir: sysDir,
            licensePath: licensePath || path.join(sysDir, 'license.json'),
            trustedPublicKey,
            fetchImpl,
        });
    }

    const lic = loadLocalLicense(licensePath || defaultLicenseFile(), { systemDir: sysDir, trustedPublicKey });
    const hw = getHardwareIdentity();
    const baseUrl = String(hubUrl || lic.hubUrl || DEFAULT_LICENSE_HUB_URL).replace(/\/+$/, '');
    const res = await fetchImpl(`${baseUrl}/api/license/sync`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            licenseId: lic.unlicensed ? undefined : lic.licenseId,
            hwid: hw.hwid,
            nodeFingerprint: hw.nodeFingerprint,
            nodePublicKey: hw.nodePublicKey,
            serverId: hw.serverId,
            publicOrigin: resolvePublishOrigin(),
            serverName: resolveSelfServerName(),
            hostname: resolveSelfOsInfo().hostname,
            os: resolveSelfOsInfo().os,
            customer: lic.customer,
        }),
    });
    if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw new Error(`Сервер лицензий (${baseUrl}) ответил HTTP ${res.status}: ${text.slice(0, 200)}`);
    }
    const data = await parseSupportHubJson(res, baseUrl, 'синхронизация лицензии');
    if (Array.isArray(data?.licenseFiles) && data.licenseFiles.length > 0) {
        saveLicenseFilesToSystem(data.licenseFiles, sysDir, { trustedPublicKey });
    }
    if (data?.certificate) {
        if (!verifyLicenseCertificate(data.certificate, trustedPublicKey)) {
            const err = new Error('Сертификат лицензии отклонён: подпись не принадлежит официальному центру сертификации ODANT.');
            err.code = 'UNTRUSTED_LICENSE_CERTIFICATE';
            throw err;
        }
        const updated = {
            ...lic,
            ...data.certificate,
            unlicensed: false,
            baseActivated: data.baseActivated !== false,
            hubUrl: baseUrl,
        };
        const targetPath = licensePath || path.join(sysDir, 'license.json');
        saveLocalLicense(updated, targetPath);
        return getFullLicenseStatus({ license: updated, licensePath: targetPath, systemDir: sysDir, trustedPublicKey });
    }
    return getFullLicenseStatus({ license: lic, licensePath, systemDir: sysDir, trustedPublicKey });
}

/**
 * Запросить код привязки сервера по e-mail аккаунта личного кабинета.
 * Код генерирует и хранит ХАБ (хэш, TTL, лимит попыток) — серверная проверка владения почтой.
 */
export async function requestBindingCode({ email = '', hubUrl = '', fetchImpl = globalThis.fetch } = {}) {
    const cleanEmail = String(email || '').trim().toLowerCase();
    if (!cleanEmail || !cleanEmail.includes('@'))
        throw new Error('Укажите e-mail аккаунта личного кабинета портала');
    const baseUrl = String(hubUrl || DEFAULT_LICENSE_HUB_URL).replace(/\/+$/, '');
    const hw = getHardwareIdentity();
    const res = await fetchImpl(`${baseUrl}/api/license/binding-code/request`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: cleanEmail, hwid: hw.hwid }),
    });
    if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw new Error(`Сервер поддержки (${baseUrl}) отклонил запрос кода (HTTP ${res.status}): ${text.slice(0, 200)}`);
    }
    return parseSupportHubJson(res, baseUrl, 'код привязки');
}

/**
 * Привязать сервер по e-mail и коду из письма (код проверяет хаб): хаб привязывает сервер по HWID
 * и выдаёт owk1-токен, после чего выполняется штатная привязка токена (файлы, сертификат, moduleSync).
 */
export async function bindWithEmailCode({ email = '', code = '', hubUrl = '', systemDir, licensePath, trustedPublicKey = '', fetchImpl = globalThis.fetch } = {}) {
    const cleanEmail = String(email || '').trim().toLowerCase();
    const cleanCode = String(code || '').trim();
    if (!cleanEmail || !cleanCode)
        throw new Error('Укажите e-mail и код из письма');
    const baseUrl = String(hubUrl || DEFAULT_LICENSE_HUB_URL).replace(/\/+$/, '');
    const hw = getHardwareIdentity();
    const res = await fetchImpl(`${baseUrl}/api/license/binding-code/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            email: cleanEmail,
            code: cleanCode,
            hwid: hw.hwid,
            serverName: resolveSelfServerName(),
            hostname: resolveSelfOsInfo().hostname,
            os: resolveSelfOsInfo().os,
            nodeFingerprint: hw.nodeFingerprint,
            nodePublicKey: hw.nodePublicKey,
            serverId: hw.serverId,
            publicOrigin: resolvePublishOrigin(),
        }),
    });
    if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw new Error(`Сервер поддержки (${baseUrl}) отклонил код привязки (HTTP ${res.status}): ${text.slice(0, 200)}`);
    }
    const data = await parseSupportHubJson(res, baseUrl, 'проверка кода привязки');
    if (!data?.token)
        throw new Error('Сервер поддержки не выдал токен привязки');
    return bindOwnerTokenAndSync({ token: data.token, hubUrlOverride: baseUrl, systemDir, licensePath, trustedPublicKey, fetchImpl });
}

/** Подпись строки ключом узла (Ed25519, #system/node-key.json). */
function signNodeRequest(data) {
    return crypto.sign(null, Buffer.from(String(data || '')), serverKeys().private).toString('base64');
}

/**
 * Запросить у хаба одноразовый код ссылки привязки («Получить лицензию»), TTL 5 минут.
 * Код вставляется в deep-link в ЛК; после входа хаб сам привязывает сервер к аккаунту.
 */
export async function requestBindingLink({ hubUrl = '', systemDir = defaultSystemDir(), fetchImpl = globalThis.fetch } = {}) {
    const sysDir = systemDir || defaultSystemDir();
    const tokenBinding = loadOwnerTokenBinding(sysDir);
    const baseUrl = String(hubUrl || tokenBinding?.hubUrl || DEFAULT_LICENSE_HUB_URL || globalThis.WORK?.DATA?.supportHubUrl || '').replace(/\/+$/, '');
    if (!baseUrl)
        throw new Error('Не указан адрес сервера поддержки (hubUrl)');
    const hw = getHardwareIdentity();
    const ts = Date.now();
    const signature = signNodeRequest(`work-binding-link-request|${hw.hwid}|${hw.nodePublicKey}|${ts}`);
    const res = await fetchImpl(`${baseUrl}/api/license/binding-link/request`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            hwid: hw.hwid,
            serverName: resolveSelfServerName(),
            hostname: resolveSelfOsInfo().hostname,
            os: resolveSelfOsInfo().os,
            nodePublicKey: hw.nodePublicKey,
            nodeFingerprint: hw.nodeFingerprint,
            serverId: hw.serverId,
            // Параметры оборудования: хаб пересчитает HWID и убедится, что он образован от этого ключа узла.
            hardware: {
                cpuModel: hw.detectedCpu,
                cpuCores: hw.detectedCores,
                ramGb: hw.detectedRamGb,
                serverId: hw.serverId,
            },
            publicOrigin: resolvePublishOrigin(),
            ts,
            signature,
        }),
    });
    if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw new Error(`Сервер поддержки (${baseUrl}) отклонил запрос ссылки привязки (HTTP ${res.status}): ${text.slice(0, 200)}`);
    }
    const data = await parseSupportHubJson(res, baseUrl, 'ссылка привязки');
    if (!data?.code)
        throw new Error('Сервер поддержки не выдал код привязки');
    return { ok: true, hubUrl: baseUrl, code: String(data.code), expiresAt: Number(data.expiresAt || 0) };
}

/**
 * Завершить автоматическую привязку по коду ссылки: обменять код на токен owk1
 * (подпись ключом узла) и выполнить штатную привязку токена + синхронизацию лицензий.
 * Если хаб ещё не привязал сервер (пользователь не вошёл в ЛК) — возвращает { pending: true }.
 */
export async function bindWithBindingLink({ code = '', hubUrl = '', systemDir = defaultSystemDir(), licensePath, trustedPublicKey = '', fetchImpl = globalThis.fetch } = {}) {
    const cleanCode = String(code || '').trim();
    if (!cleanCode.startsWith('bl1.'))
        throw new Error('Некорректный код ссылки привязки');
    const sysDir = systemDir || (licensePath ? path.dirname(licensePath) : defaultSystemDir());
    const tokenBinding = loadOwnerTokenBinding(sysDir);
    const baseUrl = String(hubUrl || tokenBinding?.hubUrl || DEFAULT_LICENSE_HUB_URL || globalThis.WORK?.DATA?.supportHubUrl || '').replace(/\/+$/, '');
    if (!baseUrl)
        throw new Error('Не указан адрес сервера поддержки (hubUrl)');
    const hw = getHardwareIdentity();
    const ts = Date.now();
    const signature = signNodeRequest(`work-binding-link-exchange|${cleanCode}|${ts}`);
    const res = await fetchImpl(`${baseUrl}/api/license/binding-link/exchange`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: cleanCode, nodePublicKey: hw.nodePublicKey, ts, signature }),
    });
    if (res.status === 202)
        return { ok: false, pending: true, status: 'pending' };
    if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw new Error(`Сервер поддержки (${baseUrl}) отклонил обмен кода привязки (HTTP ${res.status}): ${text.slice(0, 200)}`);
    }
    const data = await parseSupportHubJson(res, baseUrl, 'обмен кода привязки');
    if (data?.pending)
        return { ok: false, pending: true, status: 'pending' };
    if (!data?.token)
        throw new Error('Сервер поддержки не выдал токен привязки');
    return bindOwnerTokenAndSync({
        token: data.token,
        hubUrlOverride: data.hubUrl || baseUrl,
        systemDir: sysDir,
        licensePath,
        trustedPublicKey,
        fetchImpl,
    });
}

/**
 * Отправить одноразовый код входа/регистрации на Email через сервер поддержки,
 * когда на локальном WORK не настроен собственный почтовый сервер (SMTP).
 *
 * Подтверждение: привязанный токен владельца (owk1...), пара licenseId + HWID/отпечаток узла
 * либо — для непривязанного клиента — один HWID (хаб ограничивает частоту по адресу, HWID и IP).
 */
export async function sendLoginCodeViaLicenseHub({
    email = '',
    phone = '',
    channel = '',
    code,
    hubUrl,
    systemDir,
    licensePath,
    trustedPublicKey = '',
    fetchImpl = globalThis.fetch,
} = {}) {
    const sysDir = systemDir || (licensePath ? path.dirname(licensePath) : defaultSystemDir());
    const lic = loadLocalLicense(licensePath || defaultLicenseFile(), { systemDir: sysDir, trustedPublicKey });
    // Непривязанный клиент тоже может получить код через хаб (подтверждение по HWID с лимитами):
    // иначе вход невозможен до привязки лицензии — замкнутый круг.

    const binding = loadOwnerTokenBinding(sysDir);
    const baseUrl = String(hubUrl || binding?.hubUrl || lic.hubUrl || DEFAULT_LICENSE_HUB_URL || globalThis.WORK?.DATA?.supportHubUrl || '').replace(/\/+$/, '');
    const hw = getHardwareIdentity();
    const res = await fetchImpl(`${baseUrl}/api/license/send-login-code`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            ...(binding?.token ? { Authorization: `Bearer ${binding.token}` } : {}),
        },
        signal: typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
            ? AbortSignal.timeout(15000)
            : undefined,
        body: JSON.stringify({
            ...(email ? { email } : {}),
            ...(phone ? { phone } : {}),
            ...(channel ? { channel } : {}),
            ...(code ? { code } : {}),
            licenseId: lic.licenseId,
            hwid: lic.hardware?.hwid || hw.hwid,
            nodeFingerprint: lic.hardware?.nodeFingerprint || hw.nodeFingerprint,
            ...(binding?.token ? { token: binding.token } : {}),
        }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
        throw new Error(data?.error || `Сервер поддержки (${baseUrl}) отклонил отправку кода (HTTP ${res.status})`);
    }
    return data;
}

/**
 * Отправить системное уведомление (например, о назначении на роль или снятии)
 * через сервер поддержки, если на локальном WORK не настроен SMTP.
 */
export async function sendSystemEmailViaLicenseHub({
    email = '',
    subject = '',
    text = '',
    title = '',
    paragraphs = [],
    actionUrl = '',
    actionLabel = '',
    hubUrl,
    systemDir,
    licensePath,
    trustedPublicKey = '',
    fetchImpl = globalThis.fetch,
} = {}) {
    const cleanEmail = String(email || '').trim().toLowerCase();
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail))
        throw new Error('Укажите корректный email получателя');
    const sysDir = systemDir || (licensePath ? path.dirname(licensePath) : defaultSystemDir());
    const lic = loadLocalLicense(licensePath || defaultLicenseFile(), { systemDir: sysDir, trustedPublicKey });
    if (lic.unlicensed) {
        throw new Error('Локальная система не подключена к серверу поддержки и не имеет собственного SMTP');
    }
    const binding = loadOwnerTokenBinding(sysDir);
    const baseUrl = String(hubUrl || binding?.hubUrl || lic.hubUrl || DEFAULT_LICENSE_HUB_URL || globalThis.WORK?.DATA?.supportHubUrl || '').replace(/\/+$/, '');
    const hw = getHardwareIdentity();
    const res = await fetchImpl(`${baseUrl}/api/license/send-system-email`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            ...(binding?.token ? { Authorization: `Bearer ${binding.token}` } : {}),
        },
        signal: typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
            ? AbortSignal.timeout(15000)
            : undefined,
        body: JSON.stringify({
            email: cleanEmail,
            subject,
            text,
            title,
            paragraphs,
            actionUrl,
            actionLabel,
            licenseId: lic.licenseId,
            hwid: lic.hardware?.hwid || hw.hwid,
            nodeFingerprint: lic.hardware?.nodeFingerprint || hw.nodeFingerprint,
            ...(binding?.token ? { token: binding.token } : {}),
        }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
        throw new Error(data?.error || `Сервер поддержки (${baseUrl}) отклонил отправку уведомления (HTTP ${res.status})`);
    }
    return data;
}

/**
 * Создать заказ (через ЮKassa или по договору/счёту для юрлиц) на сервере поддержки.
 */
export async function createHubCheckoutOrder(params = {}) {
    const sysDir = params.systemDir || (params.licensePath ? path.dirname(params.licensePath) : defaultSystemDir());
    const lic = loadLocalLicense(params.licensePath || defaultLicenseFile(), { systemDir: sysDir });
    const tokenBinding = loadOwnerTokenBinding(sysDir);
    const hw = getHardwareIdentity();
    const baseUrl = String(params.hubUrl || tokenBinding?.hubUrl || lic.hubUrl || DEFAULT_LICENSE_HUB_URL).replace(/\/+$/, '');
    const payload = {
        licenseId: lic.unlicensed ? '' : lic.licenseId,
        ownerAccountId: tokenBinding?.accountId || lic.ownerAccountId || '',
        hwid: hw.hwid,
        nodeFingerprint: hw.nodeFingerprint,
        includeBasePak: !!params.includeBasePak,
        includeBaseLicenseOnly: !!params.includeBaseLicenseOnly,
        tier: params.tier || 'business',
        addonSeats: Math.max(0, Number(params.addonSeats ?? 1)),
        years: Math.max(1, Number(params.years || 1)),
        paymentMethod: params.paymentMethod || 'yookassa',
        customer: {
            name: params.customerName || lic.customer?.name || 'Организация WORK',
            inn: params.customerInn || lic.customer?.inn || '',
            kpp: params.customerKpp || '',
            legalAddress: params.customerLegalAddress || '',
            email: params.customerEmail || tokenBinding?.email || lic.customer?.email || '',
        },
        ofertaAccepted: params.ofertaAccepted !== false,
        returnUrl: params.returnUrl || '',
    };
    const res = await fetch(`${baseUrl}/api/orders/checkout`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
    });
    if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw new Error(`Ошибка оформления заказа (${res.status}): ${text.slice(0, 200)}`);
    }
    return parseSupportHubJson(res, baseUrl, 'оформление заказа');
}

/**
 * Методы `license_*` и `updater_*`, подключаемые к классам WORK и в шлюз `gateway.js`.
 */
export const LICENSE_METHODS = Object.freeze({
    license_status: {
        level: 'read',
        fn: async function () {
            return getFullLicenseStatus();
        },
    },
    license_quote: {
        level: 'read',
        fn: async function (p = {}) {
            const body = typeof p.post === 'object' && p.post ? { ...p, ...p.post } : p;
            return calculateLicenseQuote(body);
        },
    },
    license_bind_token: {
        level: 'admin',
        fn: async function (p = {}) {
            const body = typeof p.post === 'object' && p.post ? { ...p, ...p.post } : p;
            const token = String(body.token || '').trim();
            if (!token)
                throw new Error('Укажите токен владельца (owk1...), сгенерированный в личном кабинете');
            const hubUrlOverride = String(body.hubUrl || '').trim();
            return bindOwnerTokenAndSync({ token, hubUrlOverride });
        },
    },
    license_unbind_token: {
        level: 'admin',
        fn: async function () {
            return unbindOwnerToken();
        },
    },
    license_reveal_token: {
        level: 'admin',
        fn: async function () {
            const binding = loadOwnerTokenBinding(defaultSystemDir());
            return { token: binding?.token || '' };
        },
    },
    license_install: {
        level: 'admin',
        fn: async function (p = {}) {
            const body = typeof p.post === 'object' && p.post ? { ...p, ...p.post } : p;
            const raw = body.certificate ?? body.license ?? body;
            const cert = typeof raw === 'string' ? JSON.parse(raw) : raw;
            if (!cert || typeof cert !== 'object' || (!cert.licenseId && !cert.fileId))
                throw new Error('Некорректный формат файла или сертификата лицензии');

            // Если загружен отдельный файл лицензии (.lic.json: base или addon)
            if (cert.protocol === LICENSE_FILE_PROTOCOL || cert.kind === 'base' || cert.kind === 'addon') {
                if (!verifyLicenseFile(cert)) {
                    throw new Error('Подпись файла лицензии не принадлежит официальному центру сертификации ODANT');
                }
                saveLicenseFilesToSystem([cert], defaultSystemDir());
                return getFullLicenseStatus();
            }

            // Лицензия плагина (kind:module): свой протокол подписи и имя файла.
            if (cert.kind === 'module' || cert.protocol === MODULE_LICENSE_PROTOCOL || cert.protocol === MODULE_LICENSE_PROTOCOL_V2) {
                if (!verifyModuleLicense(cert))
                    throw new Error('Подпись лицензии плагина не принадлежит официальному центру сертификации ODANT');
                saveModuleLicenseFile(cert, { systemDir: defaultSystemDir() });
                return getFullLicenseStatus();
            }

            if (!verifyLicenseCertificate(cert)) {
                throw new Error('Подпись сертификата лицензии не принадлежит официальному центру сертификации ODANT');
            }
            const current = loadLocalLicense();
            const merged = {
                ...current,
                ...cert,
                unlicensed: false,
                // Отозванный сертификат не активирует базу; явная деактивация в сертификате сохраняется.
                baseActivated: cert.revoked === true ? false : cert.baseActivated !== false,
                customer: { ...current.customer, ...(cert.customer || {}) },
                support: { ...current.support, ...(cert.support || {}) },
            };
            saveLocalLicense(merged);
            return getFullLicenseStatus({ license: merged });
        },
    },
    license_sync: {
        level: 'admin',
        fn: async function (p = {}) {
            const body = typeof p.post === 'object' && p.post ? { ...p, ...p.post } : p;
            return syncWithLicenseHub({ hubUrl: body.hubUrl, token: body.token });
        },
    },
    license_checkout: {
        level: 'admin',
        fn: async function (p = {}) {
            const body = typeof p.post === 'object' && p.post ? { ...p, ...p.post } : p;
            return createHubCheckoutOrder(body);
        },
    },
    license_request_binding_code: {
        level: 'admin',
        fn: async function (p = {}) {
            const body = typeof p.post === 'object' && p.post ? { ...p, ...p.post } : p;
            return requestBindingCode({ email: body.email, hubUrl: body.hubUrl });
        },
    },
    license_bind_email_code: {
        level: 'admin',
        fn: async function (p = {}) {
            const body = typeof p.post === 'object' && p.post ? { ...p, ...p.post } : p;
            return bindWithEmailCode({ email: body.email, code: body.code, hubUrl: body.hubUrl });
        },
    },
    license_create_binding_link: {
        level: 'admin',
        fn: async function (p = {}) {
            const body = typeof p.post === 'object' && p.post ? { ...p, ...p.post } : p;
            return requestBindingLink({ hubUrl: body.hubUrl || '' });
        },
    },
    license_bind_with_code: {
        level: 'admin',
        fn: async function (p = {}) {
            const body = typeof p.post === 'object' && p.post ? { ...p, ...p.post } : p;
            return bindWithBindingLink({ code: body.code || '', hubUrl: body.hubUrl || '' });
        },
    },
    updater_status: {
        level: 'read',
        fn: async function () {
            ensurePackageManifest('.');
            const state = loadAutoUpdateState('.');
            const effective = getEffectiveCheckInterval('.', { state });
            return {
                ...state,
                checkIntervalMinutes: effective.minutes,
                checkIntervalSource: effective.source,
                configuredCheckIntervalMinutes: state.checkIntervalMinutes,
            };
        },
    },
    updater_check: {
        level: 'admin',
        fn: async function (p = {}) {
            const body = typeof p.post === 'object' && p.post ? { ...p, ...p.post } : p;
            return checkForNpmUpdates({ registryUrl: body.registryUrl });
        },
    },
    updater_apply: {
        level: 'admin',
        fn: async function (p = {}) {
            const body = typeof p.post === 'object' && p.post ? { ...p, ...p.post } : p;
            return checkAndApplyNpmUpdate({ registryUrl: body.registryUrl, installDeps: true });
        },
    },
    updater_configure: {
        level: 'admin',
        fn: async function (p = {}) {
            const body = typeof p.post === 'object' && p.post ? { ...p, ...p.post } : p;
            const patch = {};
            if (body.enabled !== undefined) patch.enabled = Boolean(body.enabled);
            if (body.checkIntervalMinutes !== undefined) {
                const raw = body.checkIntervalMinutes;
                const n = Number(raw);
                if (raw === '' || raw === null || typeof raw === 'boolean' || !Number.isFinite(n)
                    || n < MIN_CHECK_INTERVAL_MINUTES || n > MAX_CHECK_INTERVAL_MINUTES) {
                    throw new Error(`checkIntervalMinutes должен быть числом от ${MIN_CHECK_INTERVAL_MINUTES} до ${MAX_CHECK_INTERVAL_MINUTES} минут`);
                }
                patch.checkIntervalMinutes = normalizeCheckIntervalMinutes(n);
            }
            else if (body.checkIntervalHours !== undefined) {
                const raw = body.checkIntervalHours;
                const n = Number(raw);
                if (raw === '' || raw === null || typeof raw === 'boolean' || !Number.isFinite(n)
                    || n <= 0 || n * 60 > MAX_CHECK_INTERVAL_MINUTES) {
                    throw new Error(`checkIntervalHours должен быть числом больше 0 и не более ${MAX_CHECK_INTERVAL_MINUTES / 60} часов`);
                }
                patch.checkIntervalMinutes = normalizeCheckIntervalMinutes(n * 60);
            }
            if (body.registryUrl) patch.registryUrl = String(body.registryUrl).trim();
            const saved = saveAutoUpdateState(patch, '.');
            const effective = getEffectiveCheckInterval('.', { state: saved });
            return {
                ...saved,
                checkIntervalMinutes: effective.minutes,
                checkIntervalSource: effective.source,
                configuredCheckIntervalMinutes: saved.checkIntervalMinutes,
            };
        },
    },
});
