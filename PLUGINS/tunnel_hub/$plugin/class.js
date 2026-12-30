/**
 * Корневой Control-Plane плагин «Шлюз туннелей WORK» (`/PLUGINS/tunnel_hub`) сервера поддержки.
 * Управляет реестром публичных поддоменов (`slug`), 30-дневным карантином, ключами ES256 JWKS
 * для кластера `Piko` в Kubernetes, временными TURN-ключами `coturn` и раздачей бинарников `piko`.
 *
 * Единый источник истины — объекты рабочего класса `$catalog` «Туннели» в корневой `.data/work.db`.
 * Инстанс-локальные настройки подключения к кластеру Kubernetes помечены `isSecret: true` и хранятся
 * единообразно в `#system/class.js` корневого плагина (единый источник для «Свойств» и `tunnels-desk`).
 * Не входит в клиентский дистрибутив (`excludeFromDistro: true`, `tunnelHub: true`).
 */
const _hubInstances = new Map();

async function loadHubLib(modItem) {
    const [path, { pathToFileURL }] = await Promise.all([import('node:path'), import('node:url')]);
    const raw = await modItem?.get_item?.('~/lib/hub.js');
    const file = Array.isArray(raw) ? raw.at(-1) : raw;
    if (!file?.real_dir)
        throw new Error('Файл ~/lib/hub.js не найден в плагине tunnel_hub');
    const abs = path.resolve(String(file.real_dir));
    const filePath = path.extname(abs) ? abs : path.join(abs, file.id || 'hub.js');
    return import(pathToFileURL(filePath).href);
}

/**
 * Разрешить корневой плагин-оригинал по цепочке `ancestor` (чтобы копия `/USERS/tunnel_hub`
 * и оригинал `/PLUGINS/tunnel_hub` работали с единым Control-Plane, единым `jwt-signing-key.json`
 * и едиными настройками из `#system/class.js`).
 */
async function resolveOriginPluginItem(item) {
    let cur = item;
    const visited = new Set();
    while (cur?.DATA?.ancestor && typeof globalThis.WORK?.get_item === 'function') {
        const ancPath = String(cur.DATA.ancestor).trim();
        if (!ancPath || visited.has(ancPath))
            break;
        visited.add(ancPath);
        const found = await globalThis.WORK.get_item(ancPath).catch(() => null);
        const resolved = Array.isArray(found) ? found.at(-1) : found;
        if (!resolved)
            break;
        await resolved.init?.catch?.(() => null);
        cur = resolved;
    }
    return cur || item;
}

/** Найти путь спроецированного рабочего класса «Туннели» (`hubEntity === 'tunnels'`) для единой таблицы `objects`. */
async function resolveProjectedTunnelsCid(fallback = '/USERS/Туннели') {
    try {
        const usersContainer = await globalThis.WORK?.$users?.catch?.(() => null);
        const kids = usersContainer ? ((await Promise.resolve(usersContainer.children || usersContainer.items).catch(() => [])) || []) : [];
        for (const k of kids) {
            if (!k)
                continue;
            await k.init?.catch?.(() => null);
            if (k.DATA?.hubEntity === 'tunnels' && k.path)
                return String(k.path);
        }
    }
    catch { /* используем стандартный путь проекции */ }
    return fallback;
}

/** Проверить права фактического BOSS корня сервера WORK (`/`). */
async function assertRootBoss(item, params = {}) {
    const root = globalThis.WORK;
    const target = root && typeof root.assertAccess === 'function' ? root : item;
    await target.assertAccess(params, item.constructor.ACCESS_LEVEL.BOSS);
}

/** Прочитать профиль клиента через штатное дерево `WORK.get_item` (с учётом наследования `~`). */
async function resolveClientAccount(params = {}) {
    const uid = String(params?.session?.uid || '').trim();
    if (!uid)
        throw new Error('Требуется вход в учётную запись WORK');
    const usersRel = String(globalThis.WORK?.DATA?.users || 'USERS').replace(/^\/+/, '');
    let email = '';
    let hubAccountId = '';
    try {
        const found = await globalThis.WORK?.get_item?.(`/${usersRel}/${uid}`);
        const userItem = Array.isArray(found) ? found.at(-1) : found;
        await userItem?.init?.catch?.(() => null);
        const u = userItem?.DATA || {};
        email = String(u.email || '').trim().toLowerCase();
        hubAccountId = String(u.hubAccountId || '').trim();
    }
    catch { /* профиль не прочитан */ }
    if (!email && params?.session?.email)
        email = String(params.session.email).trim().toLowerCase();
    if (!hubAccountId && email) {
        const crypto = await import('node:crypto');
        hubAccountId = 'USR-' + crypto.createHash('sha256').update(email).digest('hex').slice(0, 10).toUpperCase();
    }
    if (!hubAccountId)
        hubAccountId = uid;
    return { uid, email, accountId: hubAccountId };
}

function parsePostPayload(params = {}) {
    let post = params.post ?? params.body ?? params.data;
    if (typeof post === 'string' && post.trim()) {
        try { post = JSON.parse(post); } catch { /* keep */ }
    }
    return (post && typeof post === 'object' && !Array.isArray(post)) ? { ...params, ...post } : params;
}

export default {
    label: 'Шлюз туннелей WORK',
    version: 1,
    category: 'Сервер поддержки',
    description: 'Control-Plane внешнего доступа через кластер Kubernetes (Piko + coturn): реестр поддоменов, карантин slug, ES256 JWKS, временные TURN-ключи и раздача бинарников агента',
    icon: 'carbon:cloud-satellite-link',
    excludeFromDistro: true,
    disabled: true,
    tunnelHub: true,

    METADATA: {
        STATIC: [
            { id: 'label', label: 'Название', type: 'String', optional: true },
            { id: 'tunnelBaseDomain', label: 'Базовый wildcard-домен туннелей', type: 'String', isSecret: true, placeholder: 'tunnel.example.org' },
            { id: 'pikoConnectUrl', label: 'URL подключения агентов Piko', type: 'String', isSecret: true, optional: true, placeholder: 'https://connect.tunnel.example.org' },
            { id: 'pikoAdminUrl', label: 'Внутренний Admin URL кластера Piko', type: 'String', isSecret: true, optional: true },
            { id: 'pikoAdminToken', label: 'Токен Piko Admin API', type: 'String', isSecret: true, optional: true },
            { id: 'turnHost', label: 'Домен STUN/TURN сервера coturn', type: 'String', isSecret: true, optional: true, placeholder: 'turn.tunnel.example.org' },
            { id: 'turnSharedSecret', label: 'Общий HMAC-секрет coturn', type: 'String', isSecret: true, optional: true },
            { id: 'jwtTtlSec', label: 'Время жизни JWT сессии (сек)', type: 'Number', isSecret: true, optional: true, default: 3600 },
            { id: 'turnTtlSec', label: 'Время жизни ключей TURN (сек)', type: 'Number', isSecret: true, optional: true, default: 43200 },
        ],
    },

    ACCESS: {
        tunnel_hub_overview: 'admin',
        tunnel_hub_configure: 'admin',
        tunnel_hub_grant: 'admin',
        tunnel_hub_set_status: 'admin',
        tunnel_hub_delete: 'admin',
        tunnel_hub_binary_upload: 'admin',
        tunnel_hub_activate_routes: 'admin',
        client_my_tunnels: 'user',
        client_tunnel_rename: 'write',
        client_tunnel_release: 'write',
        diagnose: 'read',
    },

    EFFECTS: {
        tunnel_hub_overview: 'read',
        tunnel_hub_configure: 'write',
        tunnel_hub_grant: 'write',
        tunnel_hub_set_status: 'outbound',
        tunnel_hub_delete: 'outbound',
        tunnel_hub_binary_upload: 'write',
        tunnel_hub_activate_routes: 'write',
        client_my_tunnels: 'read',
        client_tunnel_rename: 'outbound',
        client_tunnel_release: 'outbound',
        diagnose: 'read',
    },

    async _getTunnelHubInstance() {
        const [fs, path, { pathToFileURL }] = await Promise.all([import('node:fs'), import('node:path'), import('node:url')]);
        const origin = await resolveOriginPluginItem(this);
        const rootDir = globalThis.WORK?.real_dir || process.cwd();
        const metaDir = origin?.meta_folder?.real_dir || path.join(rootDir, 'PLUGINS', 'tunnel_hub', '$plugin');
        const dataDir = path.join(metaDir, '#system');
        const catalogCid = await resolveProjectedTunnelsCid();
        const cacheKey = `${dataDir}|${rootDir}|${catalogCid}`;

        let cached = _hubInstances.get(cacheKey);
        if (cached) {
            await cached.refreshSysCache();
            return cached.hub;
        }

        const engineDir = fs.existsSync(path.join(rootDir, 'sources')) ? rootDir : process.cwd();
        const [licCore, dbMod, mod] = await Promise.all([
            import(pathToFileURL(path.join(engineDir, 'sources', 'modules', 'license', 'index.js')).href),
            import(pathToFileURL(path.join(engineDir, 'sources', 'data', 'db.js')).href),
            loadHubLib(origin),
        ]);
        const sharedDb = await dbMod.dataDb('', rootDir);
        let sysCache = (await origin?._loadSystemClassData?.().catch?.(() => ({}))) || {};

        const refreshSysCache = async () => {
            if (typeof origin?._loadSystemClassData === 'function')
                sysCache = (await origin._loadSystemClassData().catch(() => sysCache)) || sysCache;
        };

        const hub = mod.createTunnelHub({
            dataDir,
            db: sharedDb,
            catalogCid,
            authorityPublicKeys: licCore.TRUSTED_AUTHORITY_PUBLIC_KEYS || [],
            issuer: String(globalThis.WORK?.DATA?.publicUrl || process.env.WORK_PUBLIC_ORIGIN || process.env.PUBLIC_ORIGIN || 'ODANT-WORK-TUNNEL-HUB'),
            readSettings: () => ({ ...(sysCache || {}) }),
            writeSettings: async (next) => {
                const patch = {
                    tunnelBaseDomain: next.tunnelBaseDomain,
                    pikoConnectUrl: next.pikoConnectUrl,
                    pikoAdminUrl: next.pikoAdminUrl,
                    pikoAdminToken: next.pikoAdminToken,
                    turnHost: next.turnHost,
                    turnSharedSecret: next.turnSharedSecret,
                    jwtTtlSec: next.jwtTtlSec,
                    turnTtlSec: next.turnTtlSec,
                    binaries: next.binaries,
                };
                sysCache = { ...sysCache, ...patch };
                if (typeof origin?._saveSystemClassPatch === 'function')
                    await origin._saveSystemClassPatch(patch);
            },
        });
        _hubInstances.set(cacheKey, { hub, refreshSysCache });
        return hub;
    },

    async tunnel_hub_overview(params = {}) {
        await assertRootBoss(this, params);
        const hub = await this._getTunnelHubInstance();
        return {
            ok: true,
            stats: hub.stats(),
            config: hub.getAdminConfig(),
            jwks: hub.getJwks(),
            tunnels: hub.listTunnels(),
        };
    },

    async tunnel_hub_configure(params = {}) {
        await assertRootBoss(this, params);
        const hub = await this._getTunnelHubInstance();
        const p = parsePostPayload(params);
        await hub.writeConfig(p);
        return { ok: true, config: hub.getAdminConfig() };
    },

    async tunnel_hub_grant(params = {}) {
        await assertRootBoss(this, params);
        const hub = await this._getTunnelHubInstance();
        const p = parsePostPayload(params);
        return hub.grantOperatorTunnel({
            slug: p.slug,
            serverId: p.serverId,
            ownerAccountId: p.ownerAccountId,
            ownerUid: p.ownerUid || '',
            label: p.label,
        });
    },

    async tunnel_hub_set_status(params = {}) {
        await assertRootBoss(this, params);
        const hub = await this._getTunnelHubInstance();
        const p = parsePostPayload(params);
        return hub.setTunnelStatus({
            slug: p.slug,
            status: p.status,
            operatorOverride: p.operatorOverride,
            operatorBlocked: p.operatorBlocked,
            quarantineDays: p.quarantineDays,
        });
    },

    async tunnel_hub_delete(params = {}) {
        await assertRootBoss(this, params);
        const hub = await this._getTunnelHubInstance();
        const p = parsePostPayload(params);
        return hub.releaseSlug({ slug: p.slug, isAdmin: true });
    },

    async tunnel_hub_binary_upload(params = {}) {
        await assertRootBoss(this, params);
        const hub = await this._getTunnelHubInstance();
        const p = parsePostPayload(params);
        return hub.uploadBinary({
            platform: p.platform,
            version: p.version,
            dataB64: p.dataB64,
        });
    },

    async tunnel_hub_activate_routes(params = {}) {
        await assertRootBoss(this, params);
        const origin = await resolveOriginPluginItem(this);
        const cur = await globalThis.WORK.http_routes_get(params);
        const routes = Array.isArray(cur?.routes) ? [...cur.routes] : [];
        const entry = {
            id: 'tunnel-hub-api',
            host: '*',
            pathPrefix: '/api/tunnel',
            target: origin?.path || this.path,
            handler: 'handlers/http/index.js',
            enabled: true,
            isolateSession: false,
        };
        for (let i = routes.length - 1; i >= 0; i--) {
            const r = routes[i];
            if (r && (r.id === entry.id || r.pathPrefix === entry.pathPrefix))
                routes.splice(i, 1);
        }
        routes.push(entry);
        const saved = await globalThis.WORK.http_routes_save({ ...params, post: { ...cur, routes } });
        return { ok: true, route: entry, routes: saved?.routes || routes };
    },

    async client_my_tunnels(params = {}) {
        const { uid, accountId, email } = await resolveClientAccount(params);
        const hub = await this._getTunnelHubInstance();
        const cfg = hub.getPublicConfig();
        return {
            ok: true,
            accountId,
            email,
            tunnelBaseDomain: cfg.tunnelBaseDomain,
            tunnels: hub.listTunnels({ ownerAccountId: accountId, ownerUid: uid }),
        };
    },

    async client_tunnel_rename(params = {}) {
        const { uid, accountId } = await resolveClientAccount(params);
        const hub = await this._getTunnelHubInstance();
        const p = parsePostPayload(params);
        const row = await hub.reserveOrSwitchSlug({
            ownerAccountId: accountId,
            ownerUid: uid,
            serverId: String(p.serverId || ''),
            requestedSlug: String(p.newSlug || p.slug || ''),
            label: String(p.label || ''),
        });
        return { ok: true, tunnel: row };
    },

    async client_tunnel_release(params = {}) {
        const { uid, accountId } = await resolveClientAccount(params);
        const hub = await this._getTunnelHubInstance();
        const p = parsePostPayload(params);
        return hub.releaseSlug({
            ownerAccountId: accountId,
            ownerUid: uid,
            slug: String(p.slug || ''),
        });
    },

    async diagnose() {
        const nodePath = this.path || '/';
        const findings = [];
        if (this.DATA?.disabled === true)
            return { ok: true, path: nodePath, findings };
        try {
            const hub = await this._getTunnelHubInstance();
            const cfg = hub.getPublicConfig();
            if (!cfg.tunnelBaseDomain) {
                findings.push({
                    code: 'tunnel_hub_no_domain',
                    kind: 'anomaly',
                    severity: 'normal',
                    path: nodePath,
                    message: 'Не задан базовый wildcard-домен туннелей (tunnelBaseDomain) — укажите его в рабочем месте «Админка → Шлюз туннелей».',
                });
            }
            if (!cfg.turnConfigured) {
                findings.push({
                    code: 'tunnel_hub_no_turn',
                    kind: 'idea',
                    severity: 'normal',
                    path: nodePath,
                    message: 'Не настроен общий секрет coturn для WebRTC — для гарантированных звонков через симметричный NAT укажите turnHost и turnSharedSecret.',
                });
            }
        }
        catch (err) {
            findings.push({
                code: 'tunnel_hub_init_error',
                kind: 'defect',
                severity: 'critical',
                path: nodePath,
                message: `Ошибка инициализации шлюза туннелей: ${String(err?.message || err)}`,
            });
        }
        return { ok: true, path: nodePath, findings };
    },
};
