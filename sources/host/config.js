import fs from 'node:fs/promises';

const config = await loadConfig();

const truthy = new Set(['1', 'true', 'yes', 'on']);

export function parseDevMode(env = process.env) {
    const v = String(env.WORK_DEV ?? '').toLowerCase();
    // окружение — главный источник; config.json — запасной, когда переменной нет
    if (truthy.has(v))
        return true;
    if (['false', '0', 'no', 'off'].includes(v))
        return false;
    return config.DEV_MODE ?? false;
}

export const DEV_MODE = parseDevMode();

export const HOST = config.HOST ?? (process.env.WORK_HOST || 'localhost');
export const PORT = config.PORT ?? (Number(process.env.WORK_PORT) || 8001);
export const STUN_PORT = config.STUN_PORT ?? (Number(process.env.WORK_STUN_PORT) || 3478);
export const TLSHOST = config.TLSHOST ?? (process.env.WORK_TLSHOST || 'localhost');
export const TLSPORT = config.TLSPORT ?? (Number(process.env.WORK_TLS_PORT) || 8443);
export const LOCAL_ORIGIN = `http://${HOST}:${PORT}`;

/** Challenge TTL for login/register (ms). */
export const CHALLENGE_TTL_MS = config.CHALLENGE_TTL_MS ?? (Number(process.env.WORK_CHALLENGE_TTL_MS) || 5 * 60 * 1000);

/** Лимит тела запроса без multipart (JSON/текст/бинарь), байт. */
export const MAX_BODY_BYTES = config.MAX_BODY_BYTES ?? (Number(process.env.WORK_MAX_BODY_BYTES) || 64 * 1024 * 1024);
/** Лимит загружаемых файлов multipart за запрос, байт. */
export const MAX_UPLOAD_BYTES = config.MAX_UPLOAD_BYTES ?? (Number(process.env.WORK_MAX_UPLOAD_BYTES) || 2 * 1024 * 1024 * 1024);
/** Публичный адрес сервера в сети WORK (https://host), для карточки узла (резервный источник, если не задан publicUrl в карточке WORK). */
export const PUBLIC_ORIGIN = config.PUBLIC_ORIGIN ?? (process.env.WORK_PUBLIC_ORIGIN || '');

/** Привести произвольный URL или домен к origin (https://host[:port]), без пути и хвостового слэша. */
export function normalizePublicOrigin(raw) {
    const s = String(raw || '').trim();
    if (!s)
        return '';
    try {
        const withProto = /^https?:\/\//i.test(s) ? s : `https://${s}`;
        const u = new URL(withProto);
        if (u.protocol !== 'http:' && u.protocol !== 'https:')
            return '';
        return u.origin;
    }
    catch {
        return '';
    }
}

/**
 * Единый источник PUBLIC_ORIGIN:
 *   1) явный аргумент (если передан);
 *   2) свойство `publicUrl` корневого узла WORK (`WORK → Система → Свойства`);
 *   3) `config.json` (`PUBLIC_ORIGIN`) или env `WORK_PUBLIC_ORIGIN` / `PUBLIC_ORIGIN` / `WORK_ORIGIN` (fallback).
 */
export function getPublicOrigin(explicit = '') {
    return normalizePublicOrigin(explicit)
        || normalizePublicOrigin(globalThis.WORK?.DATA?.publicUrl)
        || normalizePublicOrigin(PUBLIC_ORIGIN)
        || normalizePublicOrigin(process.env.PUBLIC_ORIGIN)
        || normalizePublicOrigin(process.env.WORK_ORIGIN)
        || '';
}

/** Optional API token for genApi (AI services). */
export const GEN_API_TOKEN = config.GEN_API_TOKEN ?? (process.env.WORK_GEN_API_TOKEN || '');


async function loadConfig(){
    try{
        const config = await fs.readFile('./config.json', 'utf8').then(JSON.parse);
        return Object.freeze(config);
    }
    catch {
        return Object.freeze({});
    }
}
