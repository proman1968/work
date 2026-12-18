/**
 * Публичный лендинг WORK HUB (work.odant.org).
 * Публичная $handler-страница `handlers/pages/landing/` открывается через sources/page.html
 * (маршрут http-routes.json с page: 'landing' и меню pages); API проксируются к плагину licensing.
 */
export default {
    label: 'Лендинг WORK',
    version: '1.0.0',
    category: 'Сервер поддержки',
    description: 'Публичный сайт work.odant.org, личный кабинет и витринный блок Маркетплейса',
    icon: 'carbon:web-services',
    excludeFromDistro: true,
    publicPage: true,
    workHub: true,
    publicHost: 'work.odant.org',
    METADATA: {
        STATIC: [
            { id: 'label', label: 'Название', type: 'String' },
            { id: 'publicHost', label: 'Публичный домен', type: 'String', default: 'work.odant.org' },
        ],
    },
    ACCESS: {
        landing_activate_routes: 'admin',
    },
    /** Активировать маршрут work.odant.org/ -> landing (и совместимые API-префиксы -> licensing). */
    async landing_activate_routes(params = {}) {
        await globalThis.WORK.assertAccess(params, this.constructor.ACCESS_LEVEL.BOSS);
        const cur = await globalThis.WORK.http_routes_get(params);
        const routes = Array.isArray(cur?.routes) ? [...cur.routes] : [];
        const host = String(this.DATA?.publicHost || 'work.odant.org').trim().toLowerCase();
        const idx = routes.findIndex(r => r.id === 'work-landing' || (r.host === host && r.pathPrefix === '/'));
        const entry = {
            id: 'work-landing',
            host,
            pathPrefix: '/',
            target: this.path,
            page: 'landing',
            handler: 'handlers/http/index.js',
            enabled: true,
            isolateSession: true,
        };
        if (idx >= 0) routes[idx] = { ...routes[idx], ...entry };
        else routes.push(entry);
        const saved = await globalThis.WORK.http_routes_save({ ...params, post: { ...cur, routes } });
        return { ok: true, host, routes: saved?.routes || routes };
    },
};
