/**
 * Серверная библиотека плагина «Продавец»: подготовка пакета, подпись, публикация и «Мои публикации».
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
        if (k.DATA?.marketplaceHub === true && typeof k.hub_publish_from_seller === 'function')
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

async function isRootPlugin(item) {
    const root = await rootModulesRoot();
    const rootPath = String(root?.path || '');
    const myPath = String(item?.path || '');
    if (rootPath && myPath.startsWith(rootPath + '/'))
        return true;
    try {
        if (root && item?.parent === root)
            return true;
    }
    catch { /* ignore */ }
    return Boolean(root?.DATA?.modulesContainer && item?.parent?.DATA?.modulesContainer);
}

async function nextVersionAndWrite(classFile, obj) {
    const ver = await importRoot(globalThis.WORK?.real_dir || process.cwd(), 'sources/server/class/version.js');
    const raw = fs.readFileSync(classFile, 'utf-8');
    const cur = ver.parseClassVersion(obj?.version ?? obj?.marketplace?.version)
        ?? ver.extractTopLevelVersion(raw)
        ?? 0;
    const next = ver.nextClassVersion(cur);
    const patched = ver.patchTopLevelVersion(raw, next);
    if (patched !== raw)
        fs.writeFileSync(classFile, patched, 'utf-8');
    return next;
}

async function preparePublication(item, params, account, rootDir) {
    const mp = await importRoot(rootDir, 'sources/modules/marketplace/index.js');
    const moduleDir = item?.real_dir;
    if (!moduleDir)
        throw new Error('Папка плагина не найдена');
    const metaDir = mp.findMetaDirName(moduleDir) || item.type || '$plugin';
    const classFile = path.join(moduleDir, metaDir, 'class.js');
    if (!fs.existsSync(classFile))
        throw new Error('Не найден class.js плагина');
    const obj = await mp.readClassObject(classFile);
    if (obj?.marketplace?.source === 'purchased')
        throw new Error('Купленный чужой плагин нельзя публиковать как собственный');
    const findings = mp.scanDirectoryForSecrets(moduleDir);
    if (findings.length > 0)
        throw new Error(`Публикация заблокирована: обнаружен секрет в ${findings[0].file}:${findings[0].line} (${findings[0].label})`);
    const readmeFound = [
        path.join(moduleDir, 'readme.md'),
        path.join(moduleDir, metaDir, 'readme.md'),
    ].some(f => fs.existsSync(f));
    if (!readmeFound)
        throw new Error('Публикация заблокирована: добавьте readme.md с описанием плагина');
    const label = String(obj?.label || item?.DATA?.label || item.id || '').trim();
    if (!label)
        throw new Error('Публикация заблокирована: у плагина не задано название (label)');

    const prevAuthor = obj?.marketplace?.author || obj?.author || null;
    if (prevAuthor && typeof prevAuthor === 'object' && prevAuthor.signature) {
        if (!mp.verifyPluginAuthorship(prevAuthor))
            throw new Error('Публикация заблокирована: существующая подпись авторства недействительна');
        if (prevAuthor.ownerAccountId && String(prevAuthor.ownerAccountId) !== account.accountId)
            throw new Error('Публикация заблокирована: плагин уже подписан другим аккаунтом/ключом');
    }

    const nextVersion = await nextVersionAndWrite(classFile, obj);
    const rawId = String(obj?.marketplace?.moduleId || item.id || path.basename(moduleDir)).trim();
    const moduleId = mp.slugifyModuleId(rawId);
    const pricing = mp.normalizePricingPolicy(
        params.pricing
        || obj?.pricing
        || obj?.marketplace?.pricing
        || (params.price !== undefined ? { price: params.price } : (obj?.marketplace?.price !== undefined ? { price: obj.marketplace.price } : {})),
        { allowFree: false },
    );
    const rawRequires = Array.isArray(params.requires)
        ? params.requires
        : (Array.isArray(obj?.requires) ? obj.requires : (Array.isArray(obj?.marketplace?.requires) ? obj.marketplace.requires : []));
    const requires = [...new Set(rawRequires.map(r => mp.slugifyModuleId(r)).filter(Boolean))];
    const meta = mp.normalizeMarketplaceMeta({
        ...(obj?.marketplace || {}),
        version: String(nextVersion),
        summary: params.summary !== undefined ? String(params.summary) : (obj?.marketplace?.summary || obj?.description || ''),
        category: params.category || obj?.marketplace?.category || obj?.category || '',
        price: pricing.price,
        pricing,
        requires,
        kind: 'plugin',
        forSale: true,
        official: false,
    }, {
        relPath: item.id || path.basename(moduleDir),
        id: item.id || path.basename(moduleDir),
        category: params.category || obj?.category || '',
        summary: params.summary || obj?.description || '',
        version: nextVersion,
        allowFree: false,
    });
    const author = mp.signPluginAuthorship({
        pluginId: meta.moduleId,
        version: String(nextVersion),
        classObj: { pricing },
        rootDir,
        ownerAccountId: account.accountId,
    });
    const packed = mp.packModuleZip(moduleDir, {
        moduleId: meta.moduleId,
        kind: 'plugin',
        version: String(nextVersion),
        label,
        icon: obj?.icon || '',
        color: obj?.color || '',
        category: meta.category,
        summary: meta.summary,
        price: pricing.price,
        pricing,
        requires,
        author,
        authorAccountId: account.accountId,
        authorName: account.email || account.accountId,
        official: false,
        folderName: item.id || path.basename(moduleDir),
    });
    return {
        moduleId: meta.moduleId,
        version: nextVersion,
        payload: {
            moduleId: meta.moduleId,
            kind: 'plugin',
            version: String(nextVersion),
            label,
            icon: obj?.icon || '',
            color: obj?.color || '',
            category: meta.category,
            summary: meta.summary,
            price: pricing.price,
            pricing,
            requires,
            tags: meta.tags || [],
            authorSignature: author,
            authorName: account.email || account.accountId,
            authorAccountId: account.accountId,
            folderName: item.id || path.basename(moduleDir),
            archiveFilename: packed.archiveFilename,
            bundleFormat: mp.ZIP_BUNDLE_FORMAT,
            bundleSha256: packed.bundleSha256,
            bundleBase64: packed.zipBase64,
        },
    };
}

async function publishRoot(item, params, account, rootDir) {
    const prepared = await preparePublication(item, params, account, rootDir);
    const localHub = await localMarketplaceHub();
    if (localHub) {
        const res = await localHub.hub_publish_from_seller({
            ...params,
            session: params.session,
            post: { ...prepared.payload, authorAccountId: account.accountId, authorEmail: account.email },
        });
        return { ...res, ok: true, target: 'hub-local', version: prepared.version, moduleId: prepared.moduleId };
    }
    const mp = await importRoot(rootDir, 'sources/modules/marketplace/index.js');
    const base = mp.resolveMarketplaceHubUrl({ rootDir, overrideUrl: params.hubUrl || '' });
    if (!base)
        throw new Error('Не настроен адрес Маркетплейса WORK: привяжите владельца в разделе «Лицензирование»');
    const body = JSON.stringify(prepared.payload);
    const headers = mp.buildMarketplaceAuthHeaders({ rootDir, payload: body });
    const res = await fetch(`${base}/api/marketplace/publish`, { method: 'POST', headers, body });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data?.ok === false) {
        const err = new Error(data?.error || `HTTP ${res.status}`);
        err.status = res.status;
        throw err;
    }
    return { ...data, ok: true, target: 'hub-http', version: prepared.version, moduleId: prepared.moduleId };
}

async function publishProject(item, params, rootDir) {
    const mp = await importRoot(rootDir, 'sources/modules/marketplace/index.js');
    const rootMods = await rootModulesRoot();
    if (!rootMods?.real_dir)
        throw new Error('Корневой контейнер модулей не найден');
    const res = await mp.publishProjectModuleToRoot({
        projectModuleDir: item.real_dir,
        modulesRootDir: rootMods.real_dir,
        modulesRootPath: rootMods.path,
        targetGroup: params.targetGroup || '',
        targetId: params.targetId || item.id,
        clearStaticValues: params.clearStaticValues !== false,
        keepStaticFieldIds: Array.isArray(params.keepStaticFieldIds) ? params.keepStaticFieldIds : [],
        bumpVersion: params.bumpVersion !== false,
        versionPart: 'patch',
        marketplaceOverrides: {
            summary: params.summary,
            price: params.price,
            pricing: params.pricing,
            requires: params.requires,
            category: params.targetGroup || params.category || '',
        },
    });
    rootMods.reset?.();
    return { ...res, ok: true, target: 'local-root' };
}

/** Опубликовать целевой плагин (корневой — в Маркетплейс, проектная копия — в /PLUGINS). */
export async function publishPlugin({ item, params = {}, session = {}, rootDir = process.cwd() } = {}) {
    if (!item)
        throw new Error('Плагин для публикации не найден');
    if (item?.DATA?.publishable === false)
        throw new Error('Публикация плагина из этого раздела недоступна');
    const payload = parsePayload({ ...params, session });
    const account = await resolveAccount({
        session: payload.session || session,
        rootDir,
    });
    const isRoot = await isRootPlugin(item);
    const res = isRoot
        ? await publishRoot(item, { ...params, ...payload, session }, account, rootDir)
        : await publishProject(item, { ...params, ...payload }, rootDir);
    try { item.reset?.(); item.DATA = await item.import(); } catch { /* ignore */ }
    return res;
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
