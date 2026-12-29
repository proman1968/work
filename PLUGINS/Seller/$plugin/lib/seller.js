/**
 * Серверная библиотека плагина «Продавец»: экран «Мои публикации» (товары автора, версии, статусы модерации).
 * Публикация — стандартное действие класса «Публиковать» и ядро Маркетплейса, не здесь.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

async function importRoot(rootDir, rel) {
    return import(pathToFileURL(path.join(rootDir, rel)).href);
}

function parsePayload(params = {}) {
    let post = params.post ?? params.body ?? params.data;
    if (typeof post === 'string' && post.trim()) {
        try { post = JSON.parse(post); } catch { /* keep */ }
    }
    return (post && typeof post === 'object' && !Array.isArray(post)) ? { ...params, ...post } : params;
}

async function rootModulesRoot() {
    const kids = (await globalThis.WORK?.children) || [];
    for (const k of kids) {
        await k?.init?.catch?.(() => null);
        if (k?.DATA?.modulesContainer === true)
            return k;
    }
    return null;
}

async function localMarketplaceHub() {
    const root = await rootModulesRoot();
    if (!root)
        return null;
    let kids = [];
    try { kids = (await root.children) || []; } catch { kids = []; }
    for (const k of kids) {
        if (!k)
            continue;
        await k.init?.catch?.(() => null);
        if (k.DATA?.marketplaceHub === true && typeof k.client_my_products === 'function')
            return k;
    }
    return null;
}

export async function resolveAccount({ session = {}, rootDir = process.cwd() } = {}) {
    let email = String(session?.email || '').trim().toLowerCase();
    let accountId = '';
    const uid = String(session?.uid || '').trim();
    const usersRel = String(globalThis.WORK?.DATA?.users || 'USERS').replace(/^\/+/, '');
    if (uid && !accountId) {
        try {
            const file = path.join(rootDir, usersRel, uid, '$' + 'user', 'class.js');
            if (fs.existsSync(file)) {
                const txt = fs.readFileSync(file, 'utf-8');
                const m = /email\s*:\s*["']([^"']+)["']/.exec(txt);
                if (m && !email)
                    email = m[1].trim().toLowerCase();
                const m2 = /hubAccountId\s*:\s*["']([^"']+)["']/.exec(txt);
                if (m2)
                    accountId = m2[1].trim();
            }
        }
        catch { /* профиль не прочитан */ }
    }
    if (!accountId && email) {
        const { createHash } = await import('node:crypto');
        accountId = 'USR-' + createHash('sha256').update(email).digest('hex').slice(0, 10).toUpperCase();
    }
    if (!accountId) {
        try {
            const lic = await importRoot(rootDir, 'sources/modules/license/index.js');
            const sys = await importRoot(rootDir, 'sources/host/system-dir.js');
            const binding = lic.loadOwnerTokenBinding?.(sys.rootSystemDir(rootDir));
            accountId = String(binding?.accountId || '').trim();
            email = email || String(binding?.email || '').trim().toLowerCase();
        }
        catch { /* нет привязки */ }
    }
    if (!accountId)
        throw new Error('Не удалось определить аккаунт продавца: войдите в учётную запись WORK');
    return { accountId, email };
}

/** Список публикаций автора (плагины, версии, статусы, отчёты модерации). */
export async function listPublications({ params = {}, session = {}, rootDir = process.cwd() } = {}) {
    const payload = parsePayload({ ...params, session });
    const account = await resolveAccount({
        session: payload.session || session,
        rootDir,
    });
    const localHub = await localMarketplaceHub();
    if (localHub && typeof localHub.client_my_products === 'function') {
        try {
            return await localHub.client_my_products({
                ...params,
                ...payload,
                session: {
                    ...(payload.session || session || {}),
                    email: payload.session?.email || session?.email || account.email,
                },
            });
        }
        catch { /* пробуем HTTP/каталог ниже */ }
    }
    const mp = await importRoot(rootDir, 'sources/modules/marketplace/index.js');
    const base = mp.resolveMarketplaceHubUrl({ rootDir, overrideUrl: payload.hubUrl || params.hubUrl || '' });
    if (!base)
        return { ok: true, accountId: account.accountId, authored: [], purchases: [], offline: true, error: 'Не настроен адрес Маркетплейса WORK' };
    try {
        const res = await mp.fetchMyMarketplaceStats({ hubUrl: payload.hubUrl || params.hubUrl || '', rootDir });
        const authored = (Array.isArray(res?.items) ? res.items : []).map(m => ({
            moduleId: m.moduleId,
            kind: m.kind,
            label: m.label,
            icon: m.icon || '',
            category: m.category || '',
            summary: m.summary || '',
            price: Number(m.price || 0),
            version: m.version || '',
            status: m.status || '',
            moderationNote: m.moderationNote || '',
            versions: Array.isArray(m.versions) ? m.versions : [],
            salesCount: Number(m.salesCount || 0),
            authorRevenue: Number(m.authorRevenue || 0),
        }));
        return { ok: true, accountId: account.accountId, walletBalance: res?.walletBalance ?? 0, totalSales: res?.totalSales ?? 0, totalAuthorRevenue: res?.totalAuthorRevenue ?? 0, authored, purchases: [] };
    }
    catch (err) {
        return { ok: true, accountId: account.accountId, authored: [], purchases: [], offline: true, error: String(err?.message || err) };
    }
}
