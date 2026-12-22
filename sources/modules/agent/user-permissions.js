// @ts-check
/**
 * Долгоиграющие разрешения пользователя (личный кабинет):
 * `USERS/<uid>/$user/#system/permissions.json`.
 *
 * Записи:
 *   { key, kind: 'domain'|'tool'|'scope', resource, label, createdAt }
 * Примеры: доступ к сайту «garant.ru», «все вызовы browser_click в этой задаче» и т.п.
 * Опасные/необратимые действия по-прежнему требуют разового подтверждения (noAlways).
 */
import fsp from 'node:fs/promises';
import path from 'node:path';
import { userSystemDir } from './connections.js';

const UID_RE = /^[\w-]+$/;
const CACHE = new Map();

function file(uid) {
    const u = String(uid || '');
    if (!u || !UID_RE.test(u))
        throw new Error('разрешения доступны только авторизованному пользователю');
    return path.join(userSystemDir(u), 'permissions.json');
}

function normalize(data) {
    if (!data || typeof data !== 'object' || !Array.isArray(data.grants))
        return { version: 1, grants: [] };
    return {
        version: 1,
        grants: data.grants.filter(g => g && typeof g === 'object' && String(g.key || '').trim()),
    };
}

export function normalizeHost(raw) {
    try {
        const u = new URL(String(raw || '').trim());
        return u.hostname.toLowerCase().replace(/^www\./, '');
    }
    catch {
        return String(raw || '').trim().toLowerCase().replace(/^www\./, '').split('/')[0].split(':')[0];
    }
}

/** Два хоста — один сайт (www-вариант или поддомен). */
export function sameSiteHost(a, b) {
    const x = normalizeHost(a);
    const y = normalizeHost(b);
    if (!x || !y) return false;
    return x === y || x.endsWith('.' + y) || y.endsWith('.' + x);
}

export function domainGrantKey(host) {
    return 'domain:' + normalizeHost(host);
}

async function read(uid) {
    try {
        const raw = JSON.parse(await fsp.readFile(file(uid), 'utf-8'));
        return normalize(raw);
    }
    catch {
        return { version: 1, grants: [] };
    }
}

async function write(uid, data) {
    const target = file(uid);
    await fsp.mkdir(path.dirname(target), { recursive: true });
    const tmp = target + '.tmp';
    await fsp.writeFile(tmp, JSON.stringify(normalize(data), null, 2), 'utf-8');
    await fsp.rename(tmp, target);
}

export async function loadGrants(uid) {
    const u = String(uid || '');
    if (!u || !UID_RE.test(u)) return [];
    const data = await read(u);
    CACHE.set(u, data.grants);
    return data.grants;
}

export function cachedGrants(uid) {
    return CACHE.get(String(uid || '')) || [];
}

export async function list(uid) {
    return loadGrants(uid);
}

export async function add(uid, grant = {}) {
    const u = String(uid || '');
    const key = String(grant.key || '').trim();
    if (!key)
        throw new Error('не указан ключ разрешения');
    const data = await read(u);
    const prev = data.grants.find(g => g.key === key);
    if (prev) {
        if (grant.label) prev.label = String(grant.label);
        if (grant.resource) prev.resource = String(grant.resource);
        prev.updatedAt = Date.now();
    }
    else {
        data.grants.push({
            key,
            kind: String(grant.kind || 'tool'),
            resource: String(grant.resource || ''),
            label: String(grant.label || key),
            createdAt: Date.now(),
        });
    }
    await write(u, data);
    CACHE.set(u, data.grants);
    return data.grants;
}

export async function remove(uid, key) {
    const u = String(uid || '');
    const k = String(key || '').trim();
    const data = await read(u);
    const before = data.grants.length;
    data.grants = data.grants.filter(g => g.key !== k);
    if (data.grants.length === before)
        return { ok: false, error: 'разрешение не найдено' };
    await write(u, data);
    CACHE.set(u, data.grants);
    return { ok: true };
}

export async function hasGrant(uid, key) {
    if (!uid || !key)
        return false;
    const grants = await loadGrants(uid);
    return grants.some(g => g.key === key);
}

export async function hasDomain(uid, host) {
    if (!uid || !host)
        return false;
    const grants = await loadGrants(uid);
    return grants.some(g => g.kind === 'domain' && sameSiteHost(g.resource, host));
}

export async function matchingGrant(uid, { toolName, scopeKey, host }) {
    if (!uid)
        return null;
    const grants = await loadGrants(uid);
    for (const g of grants) {
        if (scopeKey && g.key === scopeKey)
            return g;
        if (toolName && g.key === toolName)
            return g;
        if (host && g.kind === 'domain' && sameSiteHost(g.resource, host))
            return g;
    }
    return null;
}
