/**
 * Плагин «Поддержка WORK» проекта WORK HUB: тикеты, ИИ-деск, боты MAX/Telegram/VK,
 * SMS/SMTP и удалённый релей. Использует единое хранилище licensing (WORK HUB).
 */
export default {
    label: 'Поддержка WORK',
    version: '1.0.0',
    category: 'Сервер поддержки',
    description: 'Служба поддержки WORK HUB: тикеты SLA, ИИ-разбор обращений, боты MAX/Telegram/VK, remote-relay',
    icon: 'carbon:headset',
    color: '#0ea5e9',
    excludeFromDistro: true,
    supportHubPlugin: true,
    workHub: true,
    publicHost: 'license.odant.org',
    METADATA: {
        STATIC: [
            { id: 'label', label: 'Название', type: 'String' },
            { id: 'publicHost', label: 'Публичный домен API', type: 'String', default: 'license.odant.org' },
        ],
    },
    ACCESS: {
        support_activate_routes: 'admin',
    },
    async support_activate_routes(params = {}) {
        await globalThis.WORK.assertAccess(params, this.constructor.ACCESS_LEVEL.BOSS);
        const cur = await globalThis.WORK.http_routes_get(params);
        const routes = Array.isArray(cur?.routes) ? [...cur.routes] : [];
        const host = String(this.DATA?.publicHost || 'license.odant.org').trim().toLowerCase();
        for (const pfx of ['/api/support', '/api/tickets', '/api/bots', '/api/remote-relay', '/api/agent']) {
            const id = 'support-plugin-' + pfx.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '');
            const idx = routes.findIndex(r => r.id === id || (r.host === host && r.pathPrefix === pfx));
            const entry = {
                id,
                host,
                pathPrefix: pfx,
                target: this.path,
                handler: 'handlers/http/index.js',
                enabled: true,
                isolateSession: true,
            };
            if (idx >= 0) routes[idx] = { ...routes[idx], ...entry };
            else routes.push(entry);
        }
        const saved = await globalThis.WORK.http_routes_save({ ...params, post: { ...cur, routes } });
        return { ok: true, host, routes: saved?.routes || routes };
    },
};
