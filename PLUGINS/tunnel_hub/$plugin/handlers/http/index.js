/**
 * HTTP API Control-Plane шлюза туннелей WORK (`/PLUGINS/tunnel_hub`):
 *   GET  /api/tunnel/jwks             — публичный ES256 JWKS для кластера Piko в Kubernetes;
 *   GET  /api/tunnel/health           — проверка готовности Control-Plane;
 *   POST /api/tunnel/session          — выпуск короткоживущего JWT Piko + временных TURN-ключей coturn;
 *   POST /api/tunnel/slug             — резервирование или смена поддомена (slug) владельцем;
 *   GET  /api/tunnel/binary/manifest  — манифест версий и SHA-256 бинарников агента piko;
 *   GET  /api/tunnel/binary/:platform — потоковая отдача (или редирект на зеркало) бинарника piko.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';

/** Найти соседний плагин с признаком `licensingHub: true` через штатный контракт метаданных (без чтения чужого `#system`). */
async function findLicensingPlugin(item) {
    const container = item?.$parent || null;
    if (!container)
        return null;
    const kids = (await Promise.resolve(container.children || container.items || []).catch(() => [])) || [];
    for (const kid of kids) {
        if (!kid || kid === item)
            continue;
        await kid.init?.catch?.(() => null);
        if (kid.DATA?.licensingHub === true)
            return kid;
    }
    return null;
}

/** Сопоставить `accountId` / `email` из токена `owk1` с локальным `$user` на сервере поддержки (для `byOwner` в `objects`). */
async function resolveOwnerUidOnServer(ownerAccountId = '', email = '') {
    const cleanEmail = String(email || '').trim().toLowerCase();
    try {
        const usersContainer = await globalThis.WORK?.$users?.catch?.(() => null);
        const list = usersContainer ? ((await Promise.resolve(usersContainer.items || usersContainer.children).catch(() => [])) || []) : [];
        for (const u of list) {
            if (!u || !u.id || u.id[0] === '$')
                continue;
            await u.init?.catch?.(() => null);
            const d = u.DATA || {};
            if (d.usersContainer)
                continue;
            const uEmail = String(d.email || '').trim().toLowerCase();
            let uAcc = String(d.hubAccountId || '').trim();
            if (!uAcc && uEmail)
                uAcc = 'USR-' + crypto.createHash('sha256').update(uEmail).digest('hex').slice(0, 10).toUpperCase();
            if ((ownerAccountId && uAcc === ownerAccountId) || (cleanEmail && uEmail === cleanEmail))
                return String(u.id);
        }
    }
    catch { /* если дерева пользователей нет, используем ownerAccountId */ }
    return '';
}

async function resolveAuthorityAndVerifyOwner(item, rawToken) {
    const token = String(rawToken || '').trim();
    if (!token)
        throw Object.assign(new Error('Требуется токен владельца сервера (owk1…)'), { statusCode: 401 });

    const rootDir = globalThis.WORK?.real_dir || process.cwd();
    const engineDir = fs.existsSync(path.join(rootDir, 'sources')) ? rootDir : process.cwd();
    const licCoreMod = await import(pathToFileURL(path.join(engineDir, 'sources', 'modules', 'license', 'index.js')).href);

    let extraPubKey = '';
    const licensing = await findLicensingPlugin(item);
    if (licensing && typeof licensing.licensing_hub_public_key === 'function') {
        try {
            const res = await licensing.licensing_hub_public_key();
            extraPubKey = String(res?.publicKey || '');
        }
        catch { /* используем стандартные доверенные ключи */ }
    }

    const verified = licCoreMod.verifyOwnerAccessToken(token, extraPubKey);
    if (!verified?.valid || !verified?.payload) {
        throw Object.assign(new Error(verified?.reason || 'Токен владельца owk1 недействителен'), { statusCode: 401 });
    }
    const payload = verified.payload;
    const ownerAccountId = String(payload.accountId || '').trim();
    if (!ownerAccountId)
        throw Object.assign(new Error('В токене владельца отсутствует accountId'), { statusCode: 401 });

    const email = String(payload.email || '').trim().toLowerCase();
    const ownerUid = await resolveOwnerUidOnServer(ownerAccountId, email);
    const authorityKeys = [
        ...(extraPubKey ? [extraPubKey] : []),
        ...(Array.isArray(licCoreMod.TRUSTED_AUTHORITY_PUBLIC_KEYS) ? licCoreMod.TRUSTED_AUTHORITY_PUBLIC_KEYS : []),
    ];
    return { ownerAccountId, ownerUid, email, authorityKeys };
}

function sendJson(res, status, data, extraHeaders = {}) {
    res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        ...extraHeaders,
    });
    res.end(JSON.stringify(data));
    return true;
}

async function readJsonBody(req, ctx) {
    if (typeof ctx?.readBody === 'function') {
        const buf = await ctx.readBody(req, Math.min(ctx.maxBodyBytes || 1024 * 1024, 1024 * 1024));
        const txt = Buffer.isBuffer(buf) ? buf.toString('utf8') : String(buf || '');
        return txt.trim() ? JSON.parse(txt) : {};
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
        size += chunk.length;
        if (size > 1024 * 1024)
            throw Object.assign(new Error('Слишком большое тело запроса'), { statusCode: 413 });
        chunks.push(chunk);
    }
    const txt = Buffer.concat(chunks).toString('utf8');
    return txt.trim() ? JSON.parse(txt) : {};
}

function extractOwnerToken(req, body = {}) {
    const hdr = String(req.headers?.['x-work-owner-token'] || '').trim();
    if (hdr)
        return hdr;
    const auth = String(req.headers?.authorization || '').trim();
    if (/^bearer\s+/i.test(auth))
        return auth.replace(/^bearer\s+/i, '').trim();
    return String(body?.token || body?.ownerToken || '').trim();
}

export async function handleHttp(req, res, ctx) {
    const method = String(req.method || 'GET').toUpperCase();
    const pathname = String(ctx?.pathname || '/').replace(/\/+$/, '') || '/';

    if (method === 'OPTIONS') {
        res.writeHead(204, {
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
            'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Work-Owner-Token',
        });
        res.end();
        return true;
    }

    try {
        const hub = await ctx.item._getTunnelHubInstance();

        if (method === 'GET' && pathname === '/api/tunnel/jwks') {
            return sendJson(res, 200, hub.getJwks(), {
                'Cache-Control': 'public, max-age=300',
            });
        }

        if (method === 'GET' && pathname === '/api/tunnel/health') {
            const pub = hub.getPublicConfig();
            return sendJson(res, 200, {
                ok: true,
                configured: Boolean(pub.tunnelBaseDomain),
                jwksKid: pub.jwksKid,
            });
        }

        if (method === 'GET' && pathname === '/api/tunnel/binary/manifest') {
            return sendJson(res, 200, hub.getBinaryManifest());
        }

        if (method === 'GET' && pathname.startsWith('/api/tunnel/binary/')) {
            const platform = decodeURIComponent(pathname.slice('/api/tunnel/binary/'.length));
            const bin = hub.resolveBinary(platform);
            if (bin.mode === 'redirect') {
                res.writeHead(302, {
                    Location: bin.url,
                    'X-Checksum-Sha256': bin.sha256,
                    'X-Agent-Version': bin.version,
                    'Cache-Control': 'no-store',
                });
                res.end();
                return true;
            }
            const st = fs.statSync(bin.filePath);
            res.writeHead(200, {
                'Content-Type': 'application/octet-stream',
                'Content-Length': st.size,
                'Content-Disposition': `attachment; filename="${bin.fileName}"`,
                'X-Checksum-Sha256': bin.sha256,
                'X-Agent-Version': bin.version,
                'Cache-Control': 'public, max-age=3600',
            });
            fs.createReadStream(bin.filePath).pipe(res);
            return true;
        }

        if (method === 'POST' && pathname === '/api/tunnel/session') {
            const body = await readJsonBody(req, ctx);
            const rawToken = extractOwnerToken(req, body);
            const owner = await resolveAuthorityAndVerifyOwner(ctx.item, rawToken);
            const issued = await hub.issueSession({
                ownerAccountId: owner.ownerAccountId,
                ownerUid: owner.ownerUid,
                serverId: String(body.serverId || ''),
                nodePublicKey: String(body.nodePublicKey || ''),
                timestamp: Number(body.timestamp || 0),
                signature: String(body.signature || ''),
                requestedSlug: String(body.slug || body.requestedSlug || ''),
                label: String(body.label || ''),
                moduleLicense: body.moduleLicense || null,
                platform: String(body.platform || ''),
                agentVersion: String(body.agentVersion || ''),
                authorityKeysOverride: owner.authorityKeys,
            });
            return sendJson(res, 200, issued);
        }

        if (method === 'POST' && pathname === '/api/tunnel/slug') {
            const body = await readJsonBody(req, ctx);
            const rawToken = extractOwnerToken(req, body);
            const owner = await resolveAuthorityAndVerifyOwner(ctx.item, rawToken);
            const action = String(body.action || 'reserve').toLowerCase();
            if (action === 'release') {
                const released = await hub.releaseSlug({
                    ownerAccountId: owner.ownerAccountId,
                    ownerUid: owner.ownerUid,
                    slug: String(body.slug || ''),
                });
                return sendJson(res, 200, released);
            }
            const sigCheck = await hub.issueSession({
                ownerAccountId: owner.ownerAccountId,
                ownerUid: owner.ownerUid,
                serverId: String(body.serverId || ''),
                nodePublicKey: String(body.nodePublicKey || ''),
                timestamp: Number(body.timestamp || 0),
                signature: String(body.signature || ''),
                requestedSlug: String(body.slug || ''),
                label: String(body.label || ''),
                moduleLicense: body.moduleLicense || null,
                authorityKeysOverride: owner.authorityKeys,
            });
            return sendJson(res, 200, {
                ok: true,
                slug: sigCheck.slug,
                publicUrl: sigCheck.publicUrl,
            });
        }

        return sendJson(res, 404, { ok: false, error: `Маршрут ${pathname} не найден` });
    }
    catch (err) {
        const code = Number(err?.statusCode) || 500;
        return sendJson(res, code, {
            ok: false,
            code: err?.code || 'TUNNEL_HUB_ERROR',
            error: String(err?.message || err || 'Внутренняя ошибка шлюза туннелей'),
        });
    }
}
