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
            { id: 'publicHost', label: 'Домен лендинга (work.odant.org)', type: 'String', default: 'work.odant.org' },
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
        client_profile: 'user',
        client_my_licenses: 'user',
        client_my_servers: 'user',
        client_server_create: 'user',
        client_server_rename: 'user',
        client_server_delete: 'user',
        client_my_tickets: 'user',
        client_ticket_create: 'user',
        client_ticket_reply: 'user',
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

    /**
     * Активировать виртуальные хосты: `work.odant.org/` — только лендинг, `support.odant.org` и
     * `work.odant.org` — тихие API-алиасы `/api/*`; `portalPath` ведёт клиента в «Личный кабинет».
     */
    async support_activate_routes(params = {}) {
        await globalThis.WORK.assertAccess(params, this.constructor.ACCESS_LEVEL.BOSS);
        const cur = await globalThis.WORK.http_routes_get(params);
        // Удаляем устаревшие публичные страницы кабинета/витрины/каталога (остаётся только landing)
        const obsoletePages = new Set(['cabinet', 'showcase', 'catalog']);
        const obsoleteIds = new Set(['work-cabinet', 'support-root', 'support-cabinet']);
        const routes = (Array.isArray(cur?.routes) ? [...cur.routes] : [])
            .filter(r => !obsoleteIds.has(r.id) && !obsoletePages.has(r.page));
        const landingHost = String(this.DATA?.publicHost || 'work.odant.org').trim().toLowerCase();
        const apiHost = String(this.DATA?.apiHost || 'support.odant.org').trim().toLowerCase();

        const selfPath = String(this.path || '').replace(/\/+$/, '');
        const projectPath = String(this.DATA?.projectPath || '').trim() || selfPath.replace(/\/[^/]+$/, '');
        const landingTarget = String(this.DATA?.landingTarget || '').trim() || `${projectPath}/landing`;
        // Портальная точка клиента — роль проекта с признаком portalRole (а не удалённый плагин cabinet).
        let portalRolePath = '';
        try {
            const siblings = (await Promise.resolve(this.$parent?.children || this.$parent?.items || []).catch(() => [])) || [];
            for (const k of siblings) {
                if (!k)
                    continue;
                await k.init?.catch?.(() => null);
                if (k.DATA?.portalRole === true) {
                    portalRolePath = String(k.path || '').trim();
                    break;
                }
            }
        }
        catch { /* роль ещё не создана */ }
        const portalPath = String(this.DATA?.portalPath || portalRolePath || '').trim();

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
        for (const pfx of ['/api/license', '/api/orders', '/api/payments', '/api/auth', '/api/cabinet', '/api/catalog', '/api/quote', '/api/oferta', '/api/partners', '/pay/sandbox']) {
            const rid = 'support-' + pfx.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '');
            ensureRoute(rid, apiHost, pfx);
            ensureRoute(rid + '-public', landingHost, pfx);
        }

        const saved = await globalThis.WORK.http_routes_save({
            ...params,
            post: { ...cur, primaryHost: apiHost, portalPath, routes },
        });
        return { ok: true, primaryHost: apiHost, landingHost, portalPath, routes: saved?.routes || routes };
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

    /** Операторские методы поддержки: только с правом записи в плагин (клиент с read получает отказ; подписанные узлы сети — доверенные). */
    async _assertSupportDeskAccess(params = {}) {
        if (params?.session?.principal?.kind === 'node')
            return;
        await this.assertAccess(params, this.constructor.ACCESS_LEVEL.WRITE);
    },

    async support_desk_ingest(p = {}, post) {
        await this._assertSupportDeskAccess(p);
        return (await loadWorkSupportModule(this, 'lib/desk.js')).ingestDeskTicket(this, p, post);
    },
    async support_desk_list(p = {}) {
        await this._assertSupportDeskAccess(p);
        return (await loadWorkSupportModule(this, 'lib/desk.js')).listDeskTickets(this, p);
    },
    async support_desk_take(p = {}, post) {
        await this._assertSupportDeskAccess(p);
        return (await loadWorkSupportModule(this, 'lib/desk.js')).takeDeskTicket(this, p, post);
    },
    async support_desk_reply(p = {}, post) {
        await this._assertSupportDeskAccess(p);
        return (await loadWorkSupportModule(this, 'lib/desk.js')).replyDeskTicket(this, p, post);
    },
    async support_desk_close(p = {}, post) {
        await this._assertSupportDeskAccess(p);
        return (await loadWorkSupportModule(this, 'lib/desk.js')).closeDeskTicket(this, p, post);
    },
    async support_desk_escalate(p = {}, post) {
        await this._assertSupportDeskAccess(p);
        return (await loadWorkSupportModule(this, 'lib/desk.js')).escalateDeskTicket(this, p, post);
    },
    async support_desk_delta(p = {}) {
        await this._assertSupportDeskAccess(p);
        return (await loadWorkSupportModule(this, 'lib/desk.js')).getDeskDelta(this, p);
    },
    async support_desk_media(p = {}) {
        await this._assertSupportDeskAccess(p);
        return (await loadWorkSupportModule(this, 'lib/desk.js')).getDeskMedia(this, p);
    },
    async support_desk_remote(p = {}, post) {
        await this._assertSupportDeskAccess(p);
        return (await loadWorkSupportModule(this, 'lib/desk.js')).deskRemoteSignal(this, p, post);
    },
    async support_desk_ai_analyze(p = {}, post) {
        await this._assertSupportDeskAccess(p);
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

    // ===== Личный кабинет клиента (роль «Личный кабинет»): только свои данные по сессии WORK =====

    /** Найти клиента по сессии WORK (uid → штатный профиль $user → email/аккаунт Хаба). */
    async _clientContext(params = {}) {
        const uid = String(params?.session?.uid || '').trim();
        if (!uid)
            throw new Error('Требуется вход в учётную запись WORK');
        const usersRel = String(globalThis.WORK?.DATA?.users || 'USERS').replace(/^\/+/, '');
        let email = '';
        let hubAccountId = '';
        const profile = { name: '', companyName: '', inn: '', phone: '' };
        try {
            const found = await globalThis.WORK?.get_item?.(`/${usersRel}/${uid}`);
            const userItem = Array.isArray(found) ? found.at(-1) : found;
            const u = userItem?.DATA || {};
            email = String(u.email || '').trim().toLowerCase();
            hubAccountId = String(u.hubAccountId || '').trim();
            profile.name = [u.name, u.surname].filter(Boolean).join(' ').trim();
            profile.companyName = String(u.organization || u.companyName || '').trim();
            profile.inn = String(u.inn || '').trim();
            profile.phone = String(u.phone || '').trim();
        }
        catch { /* профиль не прочитан */ }
        if (!email && params?.session?.email)
            email = String(params.session.email).trim().toLowerCase();
        if (!hubAccountId && email) {
            const crypto = await import('node:crypto');
            hubAccountId = 'USR-' + crypto.createHash('sha256').update(email).digest('hex').slice(0, 10).toUpperCase();
        }
        const { getWorkSupportHub } = await loadWorkSupportModule(this, 'handlers/http/index.js');
        const hub = await getWorkSupportHub(this);
        const store = hub.store;
        const users = Object.values(store.state.users || {});
        let user = email ? (store.state.users?.[email] || null) : null;
        if (!user && hubAccountId)
            user = users.find(u => String(u.userId || '') === hubAccountId) || null;
        if (!user && email)
            user = users.find(u => String(u.email || '').toLowerCase() === email) || null;
        const accountId = String(user?.userId || hubAccountId || '');
        const resolvedEmail = String(user?.email || email || '').toLowerCase();
        // Первый вход нового пользователя WORK: автоматически создаём пустой клиентский профиль
        // (привязанный по email / hubAccountId), чтобы сразу работали серверы, обращения и кошелёк.
        if (!user && typeof store.ensureClientAccount === 'function') {
            user = store.ensureClientAccount({
                email: resolvedEmail || email,
                hubAccountId,
                name: profile.name,
                companyName: profile.companyName,
                inn: profile.inn,
                phone: profile.phone,
                hubUrl: 'https://work.odant.org',
            });
        }
        return { uid, email: resolvedEmail, accountId: accountId || String(user?.userId || ''), user, store, hub };
    },

    async client_profile(params = {}) {
        const ctx = await this._clientContext(params);
        const u = ctx.user || {};
        return {
            ok: true,
            uid: ctx.uid,
            email: ctx.email,
            accountId: ctx.accountId,
            name: u.name || '',
            companyName: u.companyName || '',
            phone: u.phone || '',
            inn: u.inn || '',
            hubUrl: u.hubUrl || '',
        };
    },

    /** Свои лицензии и серверы (краткая сводка без секретов). API для внешних клиентов: в UI лицензия открывается вторым слоем «Моих серверов». */
    async client_my_licenses(params = {}) {
        const ctx = await this._clientContext(params);
        let servers = [];
        if (ctx.user && typeof ctx.store.listUserServers === 'function')
            servers = ctx.store.listUserServers(ctx.user);
        else {
            const list = Object.values(ctx.store.state.licenses || {}).filter(l => l && ((ctx.accountId && l.ownerAccountId === ctx.accountId) || (ctx.email && String(l.ownerEmail || l.customer?.email || '').toLowerCase() === ctx.email)));
            servers = list.map(l => ctx.store.getLicenseSummary(l.licenseId)).filter(Boolean);
        }
        const licenses = servers.map(s => ({
            licenseId: s.licenseId,
            serverName: s.serverName || '',
            sku: s.baseSku || '',
            baseSeats: Number(s.baseSeats || 0),
            addonSeats: Number(s.addonSeats || 0),
            totalSeats: Number(s.totalSeats || 0),
            baseActivated: s.baseActivated !== false,
            unlimited: s.certificate?.unlimited === true,
            issuedAt: s.issuedAt || 0,
            supportActive: Boolean(s.support?.active),
            supportTier: s.support?.tierName || '',
            supportUntil: s.baseSupportUntil || 0,
            supportRemaining: Number(s.support?.ticketsRemaining || 0),
            customerName: s.customer?.name || '',
        }));
        return { ok: true, email: ctx.email, accountId: ctx.accountId, licenses };
    },

    /** Свои серверы (устройства) и их лицензии — единый источник для «Моих серверов» и второго слоя лицензии. */
    async client_my_servers(params = {}) {
        const ctx = await this._clientContext(params);
        const list = ctx.user ? ctx.store.listUserServers(ctx.user) : [];
        const servers = list.map(s => ({
            licenseId: s.licenseId,
            serverName: s.serverName || '',
            sku: s.baseSku || s.sku || '',
            baseSeats: Number(s.baseSeats || 0),
            addonSeats: Number(s.addonSeats || 0),
            totalSeats: Number(s.totalSeats || 0),
            unlimited: s.certificate?.unlimited === true || s.unlimited === true,
            baseActivated: s.baseActivated !== false,
            issuedAt: s.issuedAt || 0,
            hwid: s.hardware?.hwid || s.hwid || '',
            hwidBound: Boolean(s.hwidBound),
            baseSupportUntil: s.baseSupportUntil || 0,
            supportActive: Boolean(s.support?.active ?? s.supportActive),
            supportTier: s.support?.tierName || s.supportTier || '',
            supportUntil: s.support?.until || s.baseSupportUntil || s.supportUntil || 0,
            supportRemaining: Number(s.support?.ticketsRemaining ?? s.supportRemaining ?? 0),
            customerName: s.customer?.name || s.customerName || '',
            hubUrl: s.hubUrl || '',
            hubToken: s.hubToken || '',
        }));
        return { ok: true, email: ctx.email, accountId: ctx.accountId, servers };
    },

    async client_server_create(params = {}, post = {}) {
        const ctx = await this._clientContext(params);
        if (!ctx.user)
            throw new Error('Аккаунт клиента не найден в лицензионном хранилище Хаба');
        const body = { ...parsePostPayload(params), ...(post && typeof post === 'object' ? post : {}) };
        return ctx.store.createUserServer(ctx.user.email, { serverName: body.serverName || '', hwid: body.hwid || '', hubUrl: body.hubUrl || ctx.user.hubUrl || 'https://work.odant.org' });
    },

    async client_server_rename(params = {}, post = {}) {
        const ctx = await this._clientContext(params);
        if (!ctx.user)
            throw new Error('Аккаунт клиента не найден в лицензионном хранилище Хаба');
        const body = { ...parsePostPayload(params), ...(post && typeof post === 'object' ? post : {}) };
        const owned = ctx.store.listUserServers(ctx.user).some(s => s.licenseId === body.licenseId);
        if (!owned)
            throw new Error('Сервер не найден среди ваших серверов');
        return ctx.store.renameUserServer(ctx.user.email, { licenseId: body.licenseId || '', serverName: body.serverName || '' });
    },

    async client_server_delete(params = {}, post = {}) {
        const ctx = await this._clientContext(params);
        if (!ctx.user)
            throw new Error('Аккаунт клиента не найден в лицензионном хранилище Хаба');
        const body = { ...parsePostPayload(params), ...(post && typeof post === 'object' ? post : {}) };
        const owned = ctx.store.listUserServers(ctx.user).some(s => s.licenseId === body.licenseId);
        if (!owned)
            throw new Error('Сервер не найден среди ваших серверов');
        return ctx.store.deleteUserServer(ctx.user.email, { licenseId: body.licenseId || '' });
    },

    /** Свои обращения в поддержку. API для внешних клиентов: в UI вкладки «Поддержка» нет, обращения создаются контекстно. */
    async client_my_tickets(params = {}) {
        const ctx = await this._clientContext(params);
        const list = ctx.user && typeof ctx.store.listTicketsForCabinet === 'function'
            ? ctx.store.listTicketsForCabinet(ctx.user)
            : Object.values(ctx.store.state.tickets || {}).filter(t => t && ((ctx.accountId && t.ownerAccountId === ctx.accountId) || (ctx.email && String(t.userEmail || '').toLowerCase() === ctx.email)));
        const tickets = (list || []).map(t => ({
            ticketId: t.ticketId,
            subject: t.subject || t.title || '',
            status: t.status || 'open',
            tierName: t.tierName || '',
            createdAt: t.createdAt || 0,
            updatedAt: t.updatedAt || t.lastMessageAt || 0,
            messages: (t.messages || []).map(m => ({ from: m.from || 'client', author: m.author || '', text: m.text || '', time: m.time || 0 })),
        }));
        return { ok: true, email: ctx.email, tickets };
    },

    async client_ticket_create(params = {}, post = {}) {
        const ctx = await this._clientContext(params);
        const body = { ...parsePostPayload(params), ...(post && typeof post === 'object' ? post : {}) };
        const text = String(body.text || body.message || '').trim();
        if (!text)
            throw new Error('Опишите вопрос в обращении');
        const res = ctx.store.createWorkSupportTicket({
            licenseId: String(body.licenseId || ctx.user?.licenseId || ''),
            ownerToken: '',
            userId: ctx.uid,
            userName: ctx.user?.name || ctx.email,
            userEmail: ctx.email,
            customerName: ctx.user?.companyName || ctx.user?.name || ctx.email,
            text,
        });
        const t = res?.ticket || {};
        return { ok: true, ticket: { ticketId: t.ticketId, subject: t.subject || String(body.subject || text.slice(0, 60)), status: t.status || 'open', createdAt: t.createdAt || Date.now() } };
    },

    /** Ответ клиента в своём обращении (API для внешних клиентов; в UI — переписка в «Рабочем месте поддержки»). */
    async client_ticket_reply(params = {}, post = {}) {
        const ctx = await this._clientContext(params);
        const body = { ...parsePostPayload(params), ...(post && typeof post === 'object' ? post : {}) };
        const ticketId = String(body.ticketId || '').trim();
        const ticket = ctx.store.state.tickets?.[ticketId];
        if (!ticket)
            throw new Error('Обращение не найдено');
        const owned = (ctx.accountId && ticket.ownerAccountId === ctx.accountId) || (ctx.email && String(ticket.userEmail || ticket.userEmail || '').toLowerCase() === ctx.email);
        if (!owned)
            throw new Error('Обращение не найдено среди ваших обращений');
        const text = String(body.text || '').trim();
        if (!text)
            throw new Error('Введите текст сообщения');
        ctx.store.addClientTicketMessage(ticketId, { author: ctx.user?.name || ctx.email, userId: ctx.uid, text });
        return { ok: true, ticketId };
    },
};
