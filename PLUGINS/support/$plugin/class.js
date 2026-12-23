/**
 * Плагин «Поддержка WORK»: тикеты, ИИ-деск, боты MAX/Telegram/VK, SMS/SMTP и удалённый релей.
 * Использует единое хранилище соседнего плагина licensing; работает из корневого `/PLUGINS`.
 */
export default {
    label: 'Поддержка WORK',
    version: '1.0.0',
    category: 'Сервер поддержки',
    description: 'Служба поддержки WORK: тикеты SLA, ИИ-разбор обращений, боты MAX/Telegram/VK, remote-relay',
    icon: 'carbon:headset',
    excludeFromDistro: true,
    disabled: true,
    supportHubPlugin: true,
    METADATA: {
        STATIC: [
            { id: 'label', label: 'Название', type: 'String' },
        ],
    },
    ACCESS: {
        support_activate_routes: 'admin',
    },
    async support_activate_routes(params = {}) {
        await globalThis.WORK.assertAccess(params, this.constructor.ACCESS_LEVEL.BOSS);
        const cur = await globalThis.WORK.http_routes_get(params);
        const routes = Array.isArray(cur?.routes) ? [...cur.routes] : [];
        const activatedPrefixes = ['/api/support', '/api/tickets', '/api/bots', '/api/remote-relay', '/api/agent'];
        for (const pfx of activatedPrefixes) {
            const id = 'support-plugin-' + pfx.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '');
            for (let i = routes.length - 1; i >= 0; i--) {
                const r = routes[i];
                if (r && (r.id === id || r.pathPrefix === pfx))
                    routes.splice(i, 1);
            }
            routes.push({
                id,
                host: '*',
                pathPrefix: pfx,
                target: this.path,
                handler: 'handlers/http/index.js',
                enabled: true,
                isolateSession: false,
            });
        }
        const saved = await globalThis.WORK.http_routes_save({ ...params, post: { ...cur, routes } });
        return { ok: true, routes: saved?.routes || routes, activatedPrefixes };
    },
};
