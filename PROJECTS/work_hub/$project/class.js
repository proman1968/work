/**
 * Проект «WORK HUB» — автономный центр экосистемы ODANT-WORK.
 * Управление полностью автономное: 4 ИИ-роли проекта (Директор Хаба, Модератор Маркетплейса,
 * Биллинг и Лицензии, Поддержка и Партнёры) работают без операторов-людей.
 *
 * class.js собирается через `~` и исполняется как data:-модуль, поэтому модули ядра
 * подключаются по абсолютному file-URL от корня WORK, а не относительным путём.
 */
async function loadWorkHubSource(relPath) {
    const path = await import('node:path');
    const { pathToFileURL } = await import('node:url');
    const rootDir = globalThis.WORK?.real_dir || process.cwd();
    const abs = path.join(rootDir, 'sources', ...String(relPath || '').split('/').filter(Boolean));
    return import(pathToFileURL(abs).href);
}

export default {
    label: 'WORK HUB',
    full_name: 'Центр экосистемы ODANT-WORK',
    icon: 'carbon:data-center',
    workHub: true,
    description: 'Автономный хаб лицензирования, биллинга, маркетплейса, поддержки и реестра серверов NODES',
    primaryHost: 'license.odant.org',
    landingHost: 'work.odant.org',
    marketplaceHost: 'market.odant.org',
    supportHost: 'support.odant.org',
    billingHost: 'billing.odant.org',
    ACCESS: {
        diagnose: 'read',
        work_hub_health: 'read',
        work_hub_migrate: 'admin',
        work_hub_sync_work_db: 'admin',
        work_hub_activate_routes: 'admin',
    },
    async work_hub_health(params = {}) {
        const mod = await loadWorkHubSource('modules/work-hub/index.js');
        return mod.getWorkHubStatus(this, params);
    },
    /** Единый контракт диагностики: плагины, маршруты, work.db, пользователи и лишние каталоги. */
    async diagnose(params = {}) {
        const mod = await loadWorkHubSource('modules/work-hub/index.js');
        return mod.diagnoseWorkHub(this, params);
    },
    async work_hub_migrate(params = {}) {
        const archive = await loadWorkHubSource('server/class/archive.js');
        await archive.assertRealBoss(this, params);
        const mod = await loadWorkHubSource('modules/work-hub/index.js');
        return mod.runWorkHubMigration(globalThis.WORK, { ...params, projectPath: this.path });
    },
    async work_hub_sync_work_db(params = {}) {
        const archive = await loadWorkHubSource('server/class/archive.js');
        await archive.assertRealBoss(this, params);
        const mod = await loadWorkHubSource('modules/work-hub/index.js');
        return mod.syncWorkHubProjectWorkDb(this, params);
    },
    async work_hub_activate_routes(params = {}) {
        const archive = await loadWorkHubSource('server/class/archive.js');
        await archive.assertRealBoss(this, params);
        const mod = await loadWorkHubSource('modules/work-hub/index.js');
        return mod.activateWorkHubRoutes(globalThis.WORK, this, params);
    },
};
