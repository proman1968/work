/**
 * Публичный лендинг WORK HUB (work.odant.org).
 * Публичная $handler-страница `handlers/pages/landing/` открывается через sources/page.html
 * (маршрут http-routes.json с page: 'landing' и меню pages); API проксируются к плагину licensing.
 */
export default {
    label: 'Лендинг WORK',
    version: '1.0.0',
    category: 'Сервер поддержки',
    description: 'Публичный лендинг work.odant.org (единственная публичная страница WORK HUB)',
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
    /** Активировать единственный публичный маршрут work.odant.org/ -> landing (API — через licensing). */
    async landing_activate_routes(params = {}) {
        await globalThis.WORK.assertAccess(params, this.constructor.ACCESS_LEVEL.BOSS);
        const cur = await globalThis.WORK.http_routes_get(params);
        // Публичным остаётся только landing: убираем устаревшие страницы cabinet/showcase/catalog
        const obsoletePages = new Set(['cabinet', 'showcase', 'catalog']);
        const routes = (Array.isArray(cur?.routes) ? [...cur.routes] : [])
            .filter(r => !obsoletePages.has(r.page) && r.id !== 'work-landing');
        const host = String(this.DATA?.publicHost || 'work.odant.org').trim().toLowerCase();
        routes.push({
            id: 'work-landing',
            host,
            pathPrefix: '/',
            target: this.path,
            page: 'landing',
            handler: 'handlers/http/index.js',
            enabled: true,
            isolateSession: true,
        });
        const saved = await globalThis.WORK.http_routes_save({ ...params, post: { ...cur, routes } });
        return { ok: true, host, routes: saved?.routes || routes };
    },
};
