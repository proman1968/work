/**
 * Плагин «Реестр серверов NODES» сервера поддержки WORK.
 * Централизованная регистрация серверов WORK, поиск партнёров, подписанная Хабом
 * Ed25519-аттестация ключей и двусторонние заявки на подключение в /NODES.
 *
 * class.js исполняется как data:-модуль, поэтому модуль lib/registry.js грузится
 * через file-URL из штатного слоя `~/lib/registry.js`, без import.meta.url.
 */
let _hub = null;
let _hubKey = '';

async function loadRegistryModule(modItem) {
    const [path, { pathToFileURL }] = await Promise.all([import('node:path'), import('node:url')]);
    const raw = await modItem?.get_item?.('~/lib/registry.js');
    const file = Array.isArray(raw) ? raw.at(-1) : raw;
    if (!file?.real_dir)
        throw new Error('Файл ~/lib/registry.js не найден');
    const abs = path.resolve(String(file.real_dir));
    const filePath = path.extname(abs) ? abs : path.join(abs, file.id || 'registry.js');
    return import(pathToFileURL(filePath).href);
}

function resolveHubDbPath(modItem, rootDir, path) {
    for (let cur = modItem; cur; cur = cur.$parent || cur.parent) {
        if (cur.DATA?.isProject === true && cur.meta_folder?.real_dir)
            return path.join(cur.meta_folder.real_dir, '#system', 'work.db');
    }
    return path.join(rootDir, '.data', 'work.db');
}

async function getHub(modItem) {
    const path = await import('node:path');
    const rootDir = globalThis.WORK?.real_dir || process.cwd();
    const metaDir = modItem?.meta_folder?.real_dir || path.join(rootDir, 'PLUGINS', 'nodes_registry', '$plugin');
    const dataDir = path.join(metaDir, '#system');
    const projectDir = modItem?.$parent?.real_dir || path.resolve(metaDir, '..', '..');
    const authorityKeyFile = String(process.env.WORK_HUB_AUTHORITY_KEY_FILE || '');
    const key = `${dataDir}|${authorityKeyFile}`;
    if (_hub && _hubKey === key)
        return _hub;
    const mod = await loadRegistryModule(modItem);
    _hub = mod.createNodesRegistryHub({
        dataDir,
        dbPath: resolveHubDbPath(modItem, rootDir, path),
        projectDir,
        authorityKeyFile,
        issuer: String(modItem?.DATA?.issuer || globalThis.WORK?.DATA?.publicUrl || process.env.WORK_PUBLIC_ORIGIN || process.env.PUBLIC_ORIGIN || 'ODANT-WORK'),
    });
    _hubKey = key;
    return _hub;
}

function parsePostPayload(params = {}) {
    let post = params.post ?? params.body ?? params.data;
    if (typeof post === 'string' && post.trim()) {
        try { post = JSON.parse(post); } catch { /* keep */ }
    }
    return (post && typeof post === 'object' && !Array.isArray(post)) ? { ...params, ...post } : params;
}

export default {
    label: 'Реестр серверов NODES',
    version: '1.0.0',
    category: 'Сервер поддержки',
    description: 'Централизованный реестр серверов WORK, видимость организаций, подписанная аттестация ключей и подключение партнёров в NODES',
    icon: 'carbon:network-4',
    excludeFromDistro: true,
    disabled: true,
    nodesRegistryHub: true,
    issuer: '',
    METADATA: {
        STATIC: [
            { id: 'label', label: 'Название', type: 'String' },
            { id: 'issuer', label: 'Издатель аттестации', type: 'String', default: '' },
        ],
    },
    ACCESS: {
        nodes_registry_register: 'admin',
        nodes_registry_heartbeat: 'admin',
        nodes_registry_search: 'read',
        nodes_registry_get: 'read',
        nodes_registry_attest: 'admin',
        nodes_registry_request: 'admin',
        nodes_registry_confirm: 'admin',
        nodes_registry_links: 'read',
        nodes_registry_requests: 'admin',
        nodes_registry_verify: 'read',
        nodes_registry_stats: 'read',
        nodes_registry_activate_routes: 'admin',
    },

    async nodes_registry_register(params = {}) {
        await this.assertAccess(params, this.constructor.ACCESS_LEVEL.BOSS);
        const hub = await getHub(this);
        return hub.registerNode(parsePostPayload(params));
    },
    async nodes_registry_heartbeat(params = {}) {
        const hub = await getHub(this);
        return hub.heartbeat(parsePostPayload(params));
    },
    async nodes_registry_search(params = {}) {
        const hub = await getHub(this);
        return hub.searchNodes(parsePostPayload(params));
    },
    async nodes_registry_get(params = {}) {
        const hub = await getHub(this);
        const p = parsePostPayload(params);
        return hub.getNode(p.nodeId);
    },
    async nodes_registry_attest(params = {}) {
        await this.assertAccess(params, this.constructor.ACCESS_LEVEL.BOSS);
        const hub = await getHub(this);
        const p = parsePostPayload(params);
        const got = hub.getNode(p.nodeId);
        return { ok: true, attestation: got.node.attestation };
    },
    async nodes_registry_request(params = {}) {
        await this.assertAccess(params, this.constructor.ACCESS_LEVEL.BOSS);
        const hub = await getHub(this);
        return hub.requestConnection(parsePostPayload(params));
    },
    async nodes_registry_confirm(params = {}) {
        await this.assertAccess(params, this.constructor.ACCESS_LEVEL.BOSS);
        const hub = await getHub(this);
        return hub.confirmConnection(parsePostPayload(params));
    },
    async nodes_registry_links(params = {}) {
        const hub = await getHub(this);
        return hub.listLinks(parsePostPayload(params));
    },
    async nodes_registry_requests(params = {}) {
        await this.assertAccess(params, this.constructor.ACCESS_LEVEL.BOSS);
        const hub = await getHub(this);
        return hub.listRequests(parsePostPayload(params));
    },
    async nodes_registry_verify(params = {}) {
        const hub = await getHub(this);
        const p = parsePostPayload(params);
        return hub.verifyAttestation(p.attestation || p);
    },
    async nodes_registry_stats() {
        const hub = await getHub(this);
        return hub.stats();
    },

    async nodes_registry_activate_routes(params = {}) {
        await globalThis.WORK.assertAccess(params, this.constructor.ACCESS_LEVEL.BOSS);
        const cur = await globalThis.WORK.http_routes_get(params);
        const routes = (Array.isArray(cur?.routes) ? [...cur.routes] : []);
        const entry = {
            id: 'nodes-registry-api',
            host: '*',
            pathPrefix: '/api/network',
            target: this.path,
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
        return { ok: true, routes: saved?.routes || routes };
    },
};

export { getHub };
