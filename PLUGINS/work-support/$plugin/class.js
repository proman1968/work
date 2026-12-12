/**
 * Хозяйский серверный плагин «Лицензирование и поддержка WORK» (`work-support`).
 * Объединяет боевой контур `license-server` (лендинг work.odant.org, лицензии Ed25519, ЮKassa, счета,
 * партнёры/франшиза, каталог сети, боты MAX/Telegram/VK, remote-relay) и службу поддержки `work-node/2`.
 *
 * Не входит в клиентский дистрибутив (`excludeFromDistro: true`, `supportHub: true`).
 * Администрирование — через штатные формы и классы данных WORK (`Клиенты`, `Серверы`, `Лицензии`,
 * `Заказы`, `Партнёры`, `Обращения`). Консультант — штатный ИИ-агент WORK (`ai/AGENT.md`).
 */
import fs from 'node:fs';
import path from 'node:path';
import { getWorkSupportHub } from './handlers/http/index.js';
import { migrateLegacyLicenseStore, buildCatalogRecordsFromStore } from './lib/work-db-sync.js';
import { AUTONOMOUS_SUPPORT_ROLES } from './lib/autonomy.js';

function parsePostPayload(params = {}) {
    let post = params.post ?? params.body ?? params.data;
    if (typeof post === 'string' && post.trim()) {
        try { post = JSON.parse(post); } catch { /* keep */ }
    }
    return (post && typeof post === 'object' && !Array.isArray(post)) ? { ...params, ...post } : params;
}

export default {
    label: 'Лицензирование и поддержка WORK',
    version: '1.0.0',
    category: 'Сервер поддержки',
    description: 'Хозяйский плагин сервера поддержки ODANT-WORK: лендинг work.odant.org, лицензии Ed25519, биллинг ЮKassa/счета, служба поддержки work-node/2 и автономные роли',
    icon: 'icons:help',
    color: '#2563eb',
    excludeFromDistro: true,
    supportHub: true,
    publicHost: 'work.odant.org',
    apiHost: 'support.odant.org',
    METADATA: {
        STATIC: [
            { id: 'label', label: 'Название', type: 'String' },
            { id: 'publicHost', label: 'Домен лендинга и кабинета', type: 'String', default: 'work.odant.org' },
            { id: 'apiHost', label: 'Домен API и сервера поддержки', type: 'String', default: 'support.odant.org' },
            { id: 'yookassaShopId', label: 'ЮKassa Shop ID', type: 'String', isSecret: true },
            { id: 'yookassaSecretKey', label: 'ЮKassa Secret Key', type: 'password', isSecret: true },
            { id: 'smtpHost', label: 'SMTP-сервер', type: 'String' },
            { id: 'smtpUser', label: 'SMTP логин', type: 'String' },
            { id: 'smtpPass', label: 'SMTP пароль', type: 'password', isSecret: true },
        ],
    },
    ACCESS: {
        support_overview: 'admin',
        support_activate_routes: 'admin',
        support_confirm_invoice: 'admin',
        support_issue_license: 'admin',
        support_migrate_legacy_store: 'admin',
        support_sync_work_db: 'admin',
        support_bootstrap_autonomy: 'admin',
    },

    /** Сводка лицензий, заказов, клиентов, серверов и обращений (замена /admin/overview). */
    async support_overview(params = {}) {
        await this.assertAccess(params, this.constructor.ACCESS_LEVEL.BOSS);
        const hub = await getWorkSupportHub(this);
        const st = hub.store.state || {};
        return {
            ok: true,
            publicHost: this.DATA?.publicHost || 'work.odant.org',
            apiHost: this.DATA?.apiHost || 'support.odant.org',
            counts: {
                accounts: Object.keys(st.accounts || st.users || {}).length,
                servers: Object.keys(st.networkServers || st.servers || {}).length,
                licenses: Object.keys(st.licenses || {}).length,
                orders: Object.keys(st.orders || {}).length,
                partners: Object.keys(st.partners || {}).length,
                tickets: Object.keys(st.tickets || {}).length,
            },
            orders: Object.values(st.orders || {}).slice(-50),
            licenses: Object.values(st.licenses || {}).slice(-50),
            tickets: Object.values(st.tickets || {}).slice(-50),
        };
    },

    /** Подтвердить безналичный счёт юрлица (автовыпуск лицензии или пополнение work-wallet). */
    async support_confirm_invoice(params = {}) {
        await this.assertAccess(params, this.constructor.ACCESS_LEVEL.BOSS);
        const payload = parsePostPayload(params);
        if (!payload.orderId)
            throw new Error('Не указан orderId');
        const hub = await getWorkSupportHub(this);
        return hub.completeOrderPayment(String(payload.orderId), payload);
    },

    /** Выпустить или обновить лицензию напрямую боссом сервера поддержки. */
    async support_issue_license(params = {}) {
        await this.assertAccess(params, this.constructor.ACCESS_LEVEL.BOSS);
        const payload = parsePostPayload(params);
        const hub = await getWorkSupportHub(this);
        return hub.store.issueOrUpdateLicense(payload);
    },

    /** Одноразовая миграция из боевого legacy `license-server` (`store.json` + `authority-key.json`). */
    async support_migrate_legacy_store(params = {}) {
        await this.assertAccess(params, this.constructor.ACCESS_LEVEL.BOSS);
        const payload = parsePostPayload(params);
        const rootDir = globalThis.WORK?.real_dir || process.cwd();
        const legacyDir = payload.legacyDir || path.join(rootDir, 'license-server', 'data');
        const targetDataDir = path.join(this.meta_folder.real_dir, '#system', 'license-store');
        return migrateLegacyLicenseStore({
            legacyDir,
            targetDataDir,
            overwrite: Boolean(payload.overwrite),
        });
    },

    /** Выгрузить плоскую проекцию данных для 6 штатных каталогов WORK (`Клиенты`…`Обращения`). */
    async support_sync_work_db(params = {}) {
        await this.assertAccess(params, this.constructor.ACCESS_LEVEL.BOSS);
        const hub = await getWorkSupportHub(this);
        const records = buildCatalogRecordsFromStore(hub.store.state || {});
        const summary = Object.fromEntries(Object.entries(records).map(([k, v]) => [k, v.length]));
        return { ok: true, summary, records };
    },

    /** Активировать виртуальные хосты `work.odant.org` (лендинг/кабинет) и `support.odant.org` (API) в `#system/http-routes.json`. */
    async support_activate_routes(params = {}) {
        await globalThis.WORK.assertAccess(params, this.constructor.ACCESS_LEVEL.BOSS);
        const cur = await globalThis.WORK.http_routes_get(params);
        const routes = Array.isArray(cur?.routes) ? [...cur.routes] : [];
        const landingHost = String(this.DATA?.publicHost || 'work.odant.org').trim().toLowerCase();
        const apiHost = String(this.DATA?.apiHost || 'support.odant.org').trim().toLowerCase();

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

        ensureRoute('work-landing', landingHost, '/');
        for (const pfx of ['/api/license', '/api/orders', '/api/payments', '/api/auth', '/api/cabinet', '/api/catalog', '/api/quote', '/api/oferta', '/api/network', '/api/partners', '/api/support', '/api/tickets', '/api/bots', '/api/remote-relay', '/api/agent', '/pay/sandbox']) {
            const rid = 'support-' + pfx.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '');
            ensureRoute(rid, apiHost, pfx);
        }

        const saved = await globalThis.WORK.http_routes_save({
            ...params,
            post: { ...cur, primaryHost: apiHost, routes },
        });
        return { ok: true, primaryHost: apiHost, landingHost, routes: saved?.routes || routes };
    },

    /**
     * Развернуть автономный контур сервера поддержки в целевом `$project`:
     * создаёт 4 профильные роли `$role` с `AGENT.md` и переключаемым шлюзом `autonomyMode`.
     */
    async support_bootstrap_autonomy(params = {}) {
        await this.assertAccess(params, this.constructor.ACCESS_LEVEL.BOSS);
        const payload = parsePostPayload(params);
        const projectPath = String(payload.projectPath || '').trim();
        if (!projectPath)
            throw new Error('Не указан путь целевого проекта (projectPath)');
        const projItem = await globalThis.WORK?.get_item?.(projectPath).catch(() => null);
        if (!projItem || !projItem.real_dir)
            throw new Error(`Целевой проект не найден: ${projectPath}`);
        const created = [];
        for (const roleDef of AUTONOMOUS_SUPPORT_ROLES) {
            const roleDir = path.join(projItem.real_dir, roleDef.id);
            const metaDir = path.join(roleDir, '$role');
            const aiDir = path.join(metaDir, 'ai');
            fs.mkdirSync(aiDir, { recursive: true });
            const clsFile = path.join(metaDir, 'class.js');
            if (!fs.existsSync(clsFile) || payload.overwrite === true) {
                const mode = String(payload.autonomyMode || roleDef.autonomyMode || 'hitl');
                fs.writeFileSync(clsFile, `export default {\n    label: ${JSON.stringify(roleDef.label)},\n    icon: ${JSON.stringify(roleDef.icon)},\n    description: ${JSON.stringify(roleDef.description)},\n    autonomyMode: ${JSON.stringify(mode)},\n};\n`, 'utf-8');
            }
            const agentFile = path.join(aiDir, 'AGENT.md');
            if (!fs.existsSync(agentFile) || payload.overwrite === true)
                fs.writeFileSync(agentFile, roleDef.agentMd, 'utf-8');
            created.push({ id: roleDef.id, path: `${projectPath}/${roleDef.id}`, autonomyMode: payload.autonomyMode || roleDef.autonomyMode });
        }
        return { ok: true, projectPath, roles: created };
    },
};
