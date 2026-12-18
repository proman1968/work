/**
 * Плагин «Реестр серверов NODES» проекта WORK HUB.
 * Централизованная регистрация серверов WORK, поиск партнёров, подписанная Хабом
 * Ed25519-аттестация ключей и двусторонние заявки на подключение в /NODES.
 */
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
let _hub = null;
let _hubKey = '';

async function loadRegistryModule() {
    const file = path.join(__dirname, 'lib', 'registry.js');
    return import(pathToFileURL(file).href);
}

async function getHub(modItem) {
    const rootDir = globalThis.WORK?.real_dir || process.cwd();
    const metaDir = modItem?.meta_folder?.real_dir || path.join(rootDir, 'PROJECTS', 'work_hub', 'nodes_registry', '$plugin');
    const dataDir = path.join(metaDir, '#system');
    const projectDir = path.resolve(metaDir, '..', '..');
    const authorityKeyFile = String(process.env.WORK_HUB_AUTHORITY_KEY_FILE || '');
    const key = `${dataDir}|${authorityKeyFile}`;
    if (_hub && _hubKey === key)
        return _hub;
    const mod = await loadRegistryModule();
    _hub = mod.createNodesRegistryHub({
        dataDir,
        projectDir,
        authorityKeyFile,
        issuer: String(modItem?.DATA?.issuer || 'license.odant.org'),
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
    color: '#7c3aed',
    excludeFromDistro: true,
    nodesRegistryHub: true,
    workHub: true,
    issuer: 'license.odant.org',
    METADATA: {
        STATIC: [
            { id: 'label', label: 'Название', type: 'String' },
            { id: 'issuer', label: 'Издатель аттестации', type: 'String', default: 'license.odant.org' },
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
        const routes = Array.isArray(cur?.routes) ? [...cur.routes] : [];
        const ensureRoute = (id, host, pathPrefix) => {
            const idx = routes.findIndex(r => r.id === id || (r.host === host && r.pathPrefix === pathPrefix));
            const entry = {
                id,
                host,
                pathPrefix,
                target: this.path,
                handler: 'handlers/http/index.js',
                enabled: true,
                isolateSession: true,
            };
            if (idx >= 0) routes[idx] = { ...routes[idx], ...entry };
            else routes.push(entry);
        };
        ensureRoute('nodes-registry-api', 'license.odant.org', '/api/network');
        ensureRoute('nodes-registry-public-api', 'work.odant.org', '/api/network');
        const saved = await globalThis.WORK.http_routes_save({ ...params, post: { ...cur, routes } });
        return { ok: true, routes: saved?.routes || routes };
    },
};

export { getHub };
