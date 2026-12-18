/**
 * Проект «WORK HUB» — автономный центр экосистемы ODANT-WORK.
 * Управление полностью автономное: 4 ИИ-роли проекта (Директор Хаба, Модератор Маркетплейса,
 * Биллинг и Лицензии, Поддержка и Партнёры) работают без операторов-людей.
 */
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
        work_hub_health: 'read',
        work_hub_migrate: 'admin',
        work_hub_sync_work_db: 'admin',
        work_hub_activate_routes: 'admin',
    },
    async work_hub_health(params = {}) {
        const { getWorkHubStatus } = await import('../../../sources/modules/work-hub/index.js');
        return getWorkHubStatus(this, params);
    },
    async work_hub_migrate(params = {}) {
        const { assertRealBoss } = await import('../../../sources/server/class/archive.js');
        await assertRealBoss(this, params);
        const { runWorkHubMigration } = await import('../../../sources/modules/work-hub/index.js');
        return runWorkHubMigration(globalThis.WORK, { ...params, projectPath: this.path });
    },
    async work_hub_sync_work_db(params = {}) {
        const { assertRealBoss } = await import('../../../sources/server/class/archive.js');
        await assertRealBoss(this, params);
        const { syncWorkHubProjectWorkDb } = await import('../../../sources/modules/work-hub/index.js');
        return syncWorkHubProjectWorkDb(this, params);
    },
    async work_hub_activate_routes(params = {}) {
        const { assertRealBoss } = await import('../../../sources/server/class/archive.js');
        await assertRealBoss(this, params);
        const { activateWorkHubRoutes } = await import('../../../sources/modules/work-hub/index.js');
        return activateWorkHubRoutes(globalThis.WORK, this, params);
    },
};
