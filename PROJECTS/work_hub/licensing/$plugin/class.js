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

async function loadWorkSupportModule(item, relPath) {
    const pathMod = await import('node:path');
    const { pathToFileURL } = await import('node:url');
    const cleanRel = String(relPath || '').replace(/^\/+/, '');
    const raw = await item.get_item('~/' + cleanRel);
    const f = Array.isArray(raw) ? raw.at(-1) : raw;
    if (!f?.real_dir)
        throw new Error(`Файл ~/${cleanRel} не найден`);
    const abs = pathMod.resolve(String(f.real_dir));
    const filePath = pathMod.extname(abs) ? abs : pathMod.join(abs, f.id || pathMod.basename(cleanRel));
    return import(pathToFileURL(filePath).href);
}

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
    icon: 'carbon:certificate',
    excludeFromDistro: true,
    supportHub: true,
    licensingHub: true,
    workHub: true,
    publicHost: 'work.odant.org',
    apiHost: 'license.odant.org',
    METADATA: {
        STATIC: [
            { id: 'label', label: 'Название', type: 'String' },
            { id: 'publicHost', label: 'Домен лендинга и кабинета', type: 'String', default: 'work.odant.org' },
            { id: 'apiHost', label: 'Домен API и сервера поддержки', type: 'String', default: 'license.odant.org' },
            { id: 'yookassaShopId', label: 'ЮKassa Shop ID', type: 'String', isSecret: true, optional: true },
            { id: 'yookassaSecretKey', label: 'ЮKassa Secret Key', type: 'password', isSecret: true, optional: true },
            { id: 'smtpHost', label: 'SMTP-сервер', type: 'String', optional: true },
            { id: 'smtpUser', label: 'SMTP логин', type: 'String', optional: true },
            { id: 'smtpPass', label: 'SMTP пароль', type: 'password', isSecret: true, optional: true },
        ],
    },
    ACCESS: {
        licensing_hub_public_key: 'read',
        licensing_hub_signing_key: 'admin',
        support_overview: 'admin',
        support_activate_routes: 'admin',
        support_confirm_invoice: 'admin',
        support_issue_license: 'admin',
        support_migrate_legacy_store: 'admin',
        support_sync_work_db: 'admin',
        support_bootstrap_autonomy: 'admin',
        support_desk_ingest: 'user',
        support_desk_list: 'user',
        support_desk_take: 'user',
        support_desk_reply: 'user',
        support_desk_close: 'user',
        support_desk_escalate: 'user',
        support_desk_delta: 'user',
        support_desk_media: 'user',
        support_desk_remote: 'user',
        support_desk_ai_analyze: 'user',
        support_desk_ai_config_get: 'admin',
        support_desk_ai_config_save: 'admin',
    },

    /** Публичный ключ Ed25519 Хаба для проверки owk1-токенов и подписанных аттестаций соседними плагинами WORK HUB. */
    async licensing_hub_public_key() {
        const { getWorkSupportHub } = await loadWorkSupportModule(this, 'handlers/http/index.js');
        const hub = await getWorkSupportHub(this);
        return { ok: true, publicKey: String(hub.store.authorityKeys?.publicKey || '') };
    },

    /**
     * Внутренний ключ подписи Хаба для доверенных плагинов проекта WORK HUB (marketplace).
     * В ACCESS не публикуется — вызывается только серверным sibling-плагином, не через RPC.
     */
    async licensing_hub_signing_key() {
        const { getWorkSupportHub } = await loadWorkSupportModule(this, 'handlers/http/index.js');
        const hub = await getWorkSupportHub(this);
        return {
            ok: true,
            privateKey: String(hub.store.authorityKeys?.privateKey || ''),
            publicKey: String(hub.store.authorityKeys?.publicKey || ''),
        };
    },

    /** Сводка лицензий, заказов, клиентов, серверов и обращений (замена /admin/overview). */
    async support_overview(params = {}) {
        await this.assertAccess(params, this.constructor.ACCESS_LEVEL.BOSS);
        const { getWorkSupportHub } = await loadWorkSupportModule(this, 'handlers/http/index.js');
        const hub = await getWorkSupportHub(this);
        const st = hub.store.state || {};
        return {
            ok: true,
            publicHost: this.DATA?.publicHost || 'work.odant.org',
            apiHost: this.DATA?.apiHost || 'support.odant.org',
            counts: {
                accounts: Object.keys(st.accounts || st.users || {}).length,
                servers: Math.max(Object.keys(st.networkServers || st.servers || {}).length, Object.keys(st.licenses || {}).length),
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
        const { getWorkSupportHub } = await loadWorkSupportModule(this, 'handlers/http/index.js');
        const hub = await getWorkSupportHub(this);
        return hub.completeOrderPayment(String(payload.orderId), payload);
    },

    /** Выпустить или обновить лицензию напрямую боссом сервера поддержки. */
    async support_issue_license(params = {}) {
        await this.assertAccess(params, this.constructor.ACCESS_LEVEL.BOSS);
        const payload = parsePostPayload(params);
        const { getWorkSupportHub } = await loadWorkSupportModule(this, 'handlers/http/index.js');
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
        const { migrateLegacyLicenseStore } = await loadWorkSupportModule(this, 'lib/work-db-sync.js');
        return migrateLegacyLicenseStore({
            legacyDir,
            targetDataDir,
            overwrite: Boolean(payload.overwrite),
        });
    },

    /** Выгрузить плоскую проекцию данных для 6 штатных каталогов WORK (`Клиенты`…`Обращения`). */
    async support_sync_work_db(params = {}) {
        await this.assertAccess(params, this.constructor.ACCESS_LEVEL.BOSS);
        const { getWorkSupportHub } = await loadWorkSupportModule(this, 'handlers/http/index.js');
        const { buildCatalogRecordsFromStore } = await loadWorkSupportModule(this, 'lib/work-db-sync.js');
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

        const selfPath = String(this.path || '').replace(/\/+$/, '');
        const projectPath = String(this.DATA?.projectPath || '').trim() || selfPath.replace(/\/[^/]+$/, '');
        const landingTarget = String(this.DATA?.landingTarget || '').trim() || `${projectPath}/landing`;

        const ensureRoute = (id, host, pathPrefix, opts = {}) => {
            const idx = routes.findIndex(r => r.id === id || (r.host === host && r.pathPrefix === pathPrefix));
            const entry = {
                id,
                host,
                pathPrefix,
                target: opts.target || this.path,
                ...(opts.page ? { page: opts.page } : {}),
                handler: 'handlers/http/index.js',
                enabled: true,
                isolateSession: true,
            };
            if (idx >= 0) routes[idx] = { ...routes[idx], ...entry };
            else routes.push(entry);
        };

        ensureRoute('work-landing', landingHost, '/', { target: landingTarget, page: 'landing' });
        ensureRoute('work-cabinet', landingHost, '/cabinet', { page: 'cabinet' });
        ensureRoute('support-root', apiHost, '/', { page: 'cabinet' });
        ensureRoute('support-cabinet', apiHost, '/cabinet', { page: 'cabinet' });
        for (const pfx of ['/api/license', '/api/orders', '/api/payments', '/api/auth', '/api/cabinet', '/api/catalog', '/api/quote', '/api/oferta', '/api/partners', '/pay/sandbox']) {
            const rid = 'support-' + pfx.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '');
            ensureRoute(rid, apiHost, pfx);
            ensureRoute(rid + '-public', landingHost, pfx);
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
        const { AUTONOMOUS_SUPPORT_ROLES } = await loadWorkSupportModule(this, 'lib/autonomy.js');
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

    async support_desk_ingest(p = {}, post) {
        return (await loadWorkSupportModule(this, 'lib/desk.js')).ingestDeskTicket(this, p, post);
    },
    async support_desk_list(p = {}) {
        return (await loadWorkSupportModule(this, 'lib/desk.js')).listDeskTickets(this, p);
    },
    async support_desk_take(p = {}, post) {
        return (await loadWorkSupportModule(this, 'lib/desk.js')).takeDeskTicket(this, p, post);
    },
    async support_desk_reply(p = {}, post) {
        return (await loadWorkSupportModule(this, 'lib/desk.js')).replyDeskTicket(this, p, post);
    },
    async support_desk_close(p = {}, post) {
        return (await loadWorkSupportModule(this, 'lib/desk.js')).closeDeskTicket(this, p, post);
    },
    async support_desk_escalate(p = {}, post) {
        return (await loadWorkSupportModule(this, 'lib/desk.js')).escalateDeskTicket(this, p, post);
    },
    async support_desk_delta(p = {}) {
        return (await loadWorkSupportModule(this, 'lib/desk.js')).getDeskDelta(this, p);
    },
    async support_desk_media(p = {}) {
        return (await loadWorkSupportModule(this, 'lib/desk.js')).getDeskMedia(this, p);
    },
    async support_desk_remote(p = {}, post) {
        return (await loadWorkSupportModule(this, 'lib/desk.js')).deskRemoteSignal(this, p, post);
    },
    async support_desk_ai_analyze(p = {}, post) {
        const d = await loadWorkSupportModule(this, 'lib/desk.js');
        const b = d.parseJsonBody(p, post);
        const t = await d.analyzeTicketWithAi(this, String(b.ticketId || p.ticketId || ''));
        return { ok: true, ticket: d.sanitizeDeskTicket(t) };
    },
    async support_desk_ai_config_get() {
        const d = await loadWorkSupportModule(this, 'lib/desk.js');
        const cfg = d.readDeskAiConfig(this);
        return { ok: true, config: { ...cfg, apiKey: cfg.apiKey ? '***' + cfg.apiKey.slice(-4) : '', hasApiKey: Boolean(cfg.apiKey) } };
    },
    async support_desk_ai_config_save(p = {}, post) {
        const d = await loadWorkSupportModule(this, 'lib/desk.js');
        return { ok: true, config: d.saveDeskAiConfig(this, d.parseJsonBody(p, post)) };
    },
};
