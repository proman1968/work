/**
 * Хозяйский серверный плагин «Лицензирование и поддержка WORK» (`work-support`).
 * Объединяет боевой контур `license-server` (лицензии Ed25519, ЮKassa, счета,
 * партнёры/франшиза, каталог сети, боты MAX/Telegram/VK, remote-relay) и службу поддержки `work-node/2`.
 *
 * Не входит в клиентский дистрибутив (`excludeFromDistro: true`, `supportHub: true`).
 * Администрирование — через штатные формы и классы данных WORK (`Серверы`, `Лицензии`,
 * `Заказы`; смежные «Обращения», каталог и счета поставляют соседние плагины). Консультант — штатный ИИ-агент WORK (`ai/AGENT.md`).
 */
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

/** Найти активный соседний плагин поддержки в том же контейнере (`/PLUGINS` или проект) по метаданному признаку. */
async function findSiblingSupportPlugin(modItem) {
    const container = modItem?.$parent || null;
    if (!container)
        return null;
    try {
        const kids = (await Promise.resolve(container.children || container.items || []).catch(() => [])) || [];
        for (const k of kids) {
            if (!k || k === modItem)
                continue;
            await k.init?.catch?.(() => null);
            if (k.DATA?.supportHubPlugin === true && k.DATA?.disabled !== true && typeof k.support_activate_routes === 'function')
                return k;
        }
    }
    catch { /* нет доступа */ }
    return null;
}

export default {
    label: 'Лицензирование и поддержка WORK',
    version: '1.0.0',
    category: 'Сервер поддержки',
    description: 'Плагин сервера поддержки ODANT-WORK: лицензии Ed25519, биллинг ЮKassa/счета, служба поддержки work-node/2',
    icon: 'carbon:certificate',
    excludeFromDistro: true,
    disabled: true,
    supportHub: true,
    licensingHub: true,
    METADATA: {
        STATIC: [
            { id: 'label', label: 'Название', type: 'String' },
            { id: 'yookassaShopId', label: 'ЮKassa Shop ID', type: 'String', isSecret: true, optional: true },
            { id: 'yookassaSecretKey', label: 'ЮKassa Secret Key', type: 'password', isSecret: true, optional: true },
            { id: 'smtpHost', label: 'SMTP-сервер', type: 'String', optional: true },
            { id: 'smtpUser', label: 'SMTP логин', type: 'String', optional: true },
            { id: 'smtpPass', label: 'SMTP пароль', type: 'password', isSecret: true, optional: true },
        ],
    },
    ACCESS: {
        licensing_hub_public_key: 'read',
        support_overview: 'admin',
        support_activate_routes: 'admin',
        support_confirm_invoice: 'admin',
        support_issue_license: 'admin',
        support_manage_server: 'admin',
        support_rotate_token: 'admin',
        support_revoke_license: 'admin',
        support_revoke_token: 'admin',
        support_reverse_order: 'admin',
        support_mail_settings_get: 'admin',
        support_mail_settings_save: 'admin',
        support_test_email: 'admin',
        support_test_sms: 'admin',
        support_migrate_legacy_store: 'admin',
        support_sync_work_db: 'admin',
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
        client_server_ensure_by_hwid: 'user',
        client_server_rename: 'user',
        client_server_delete: 'user',
        client_my_tickets: 'user',
        client_ticket_create: 'user',
        client_ticket_reply: 'user',
        client_binding_link_claim: 'user',
        client_server_reserve_url: 'user',
    },

    /** Публичный ключ Ed25519 Хаба для проверки owk1-токенов и подписанных аттестаций соседними плагинами сервера поддержки. */
    async licensing_hub_public_key() {
        const { getWorkSupportHub } = await loadWorkSupportModule(this, 'handlers/http/index.js');
        const hub = await getWorkSupportHub(this);
        return { ok: true, publicKey: String(hub.store.authorityKeys?.publicKey || '') };
    },

    /**
     * Внутренний ключ подписи Хаба для доверенных плагинов сервера поддержки (marketplace).
     * Префикс `_` навсегда закрывает метод от RPC-шлюза, агентских инструментов и ИИ-схемы
     * (в ACCESS не публикуется); вызывается только серверным sibling-плагином напрямую как JS-метод.
     */
    async _licensing_hub_signing_key() {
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
        const gifts = typeof hub.store.getGiftOrdersSummary === 'function'
            ? hub.store.getGiftOrdersSummary()
            : { count: 0, nominalTotalRub: 0 };
        return {
            ok: true,
            publicOrigin: hub.store.getEffectiveHubUrl(),
            giftedCount: gifts.count,
            giftedTotalRub: gifts.nominalTotalRub,
            counts: {
                accounts: Object.keys(st.accounts || st.users || {}).length,
                servers: Math.max(Object.keys(st.networkServers || st.servers || {}).length, Object.keys(st.licenses || {}).length),
                licenses: Object.keys(st.licenses || {}).length,
                orders: Object.keys(st.orders || {}).length,
                partners: Object.keys(st.partners || {}).length,
                tickets: Object.keys(st.tickets || {}).length,
            },
            orders: Object.values(st.orders || {}).slice(-50),
            // Проекции без секретов: токены серверов и ключи доступа обращений в UI не отдаются.
            licenses: Object.values(st.licenses || {}).slice(-50).map(l => {
                const { hubToken, hubTokenSecret, ...rest } = l || {};
                void hubToken; void hubTokenSecret;
                return rest;
            }),
            tickets: Object.values(st.tickets || {}).slice(-50).map(t => hub.store._sanitizeTicketForClient(t, { includeAccessKey: false })),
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

    /** Найти активный соседний плагин шлюза туннелей (tunnel_hub) — только его публичные методы. */
    async _findTunnelSibling() {
        const container = this.$parent || null;
        const kids = (await Promise.resolve(container?.children || container?.items || []).catch(() => [])) || [];
        for (const k of kids) {
            if (!k || k === this)
                continue;
            await k.init?.catch?.(() => null);
            if (k.DATA?.tunnelHub === true && k.DATA?.disabled !== true && typeof k._getTunnelHubInstance === 'function')
                return k;
        }
        return null;
    },

    async _getTunnelHubLite() {
        try {
            const sibling = await this._findTunnelSibling();
            if (!sibling)
                return null;
            return await sibling._getTunnelHubInstance();
        }
        catch {
            return null;
        }
    },

    /** Найти активный соседний плагин billing (для финансовой проводки подарка). */
    async _findBillingSibling() {
        const container = this.$parent || null;
        const kids = (await Promise.resolve(container?.children || container?.items || []).catch(() => [])) || [];
        for (const k of kids) {
            if (!k || k === this)
                continue;
            await k.init?.catch?.(() => null);
            if (k.DATA?.billingHub === true && k.DATA?.disabled !== true && typeof k._billing_post_gift === 'function')
                return k;
        }
        return null;
    },

    /**
     * Зафиксировать бесплатную выдачу лицензии финансово: заказ-подарок (номинал, скидка 100% «подарок»,
     * обязательная причина) + проводка Дт подарки → Кт выручка-подарки в billing (если активен).
     */
    async _recordGiftIssue({ hub, payload = {}, nominalAmountRub = 0, title = '', licenseId = '', moduleId = '', ownerAccountId = '', ownerEmail = '', reason = '' }) {
        const cleanReason = String(reason || payload.reason || payload.giftReason || '').trim();
        if (!cleanReason)
            throw new Error('Для бесплатной выдачи лицензии укажите причину (обоснование подарка)');
        const nominal = Math.max(0, Math.round(Number(nominalAmountRub) || 0));
        const order = hub.store.createGiftOrder({
            title,
            nominalAmountRub: nominal,
            reason: cleanReason,
            ownerAccountId,
            ownerEmail,
            licenseId,
            moduleId,
            issuedBy: String(payload.session?.uid || payload.uid || ''),
            items: [{ title, nominalAmountRub: nominal }],
            kind: moduleId ? 'module' : 'license',
        });
        let ledger = null;
        let ledgerError = '';
        if (nominal > 0) {
            try {
                const billing = await this._findBillingSibling();
                if (billing) {
                    const res = await billing._billing_post_gift({
                        nominalAmountRub: nominal,
                        refId: order.orderId,
                        title: `${title} (подарок: ${cleanReason})`,
                    });
                    ledger = res?.entry || null;
                    if (ledger)
                        hub.store.markGiftOrderPosted(order.orderId, ledger);
                }
                else {
                    ledgerError = 'Плагин billing не активен — проводка подарка не выполнена';
                }
            }
            catch (err) {
                ledgerError = String(err?.message || err);
            }
        }
        return { order, ledger, ledgerError };
    },

    /** Выпустить или обновить лицензию напрямую боссом сервера поддержки (бесплатный ручной выпуск = подарок).
     *  kind:module — лицензия плагина: выпуск через маркетплейс (запись покупки с нулевой суммой).
     *  Обязательно фиксируется заказом-подарком с номиналом и причиной (учёт «сколько подарили»). */
    async support_issue_license(params = {}) {
        await this.assertAccess(params, this.constructor.ACCESS_LEVEL.BOSS);
        const payload = parsePostPayload(params);
        if (!String(payload.reason || payload.giftReason || '').trim())
            throw new Error('Для бесплатной выдачи лицензии укажите причину (обоснование подарка)');
        if (String(payload.kind || '').toLowerCase() !== 'module' && !(Number(payload.nominalAmountRub) > 0))
            throw new Error('Укажите номинал подаренной лицензии в рублях (nominalAmountRub)');
        const { getWorkSupportHub } = await loadWorkSupportModule(this, 'handlers/http/index.js');
        const hub = await getWorkSupportHub(this);
        if (String(payload.kind || '').toLowerCase() === 'module') {
            let buyerAccountId = String(payload.ownerAccountId || payload.buyerAccountId || '').trim();
            if (!buyerAccountId && payload.ownerEmail) {
                const email = String(payload.ownerEmail).trim().toLowerCase();
                const u = hub.store.state.users?.[email] || Object.values(hub.store.state.users || {}).find(x => String(x.email || '').toLowerCase() === email);
                buyerAccountId = String(u?.userId || '');
            }
            if (!buyerAccountId)
                throw new Error('Не найден аккаунт владельца — укажите e-mail зарегистрированного клиента или ID аккаунта');
            const container = this.$parent || null;
            const kids = (await Promise.resolve(container?.children || container?.items || []).catch(() => [])) || [];
            let marketItem = null;
            for (const k of kids) {
                if (!k || k === this)
                    continue;
                await k.init?.catch?.(() => null);
                if (k.DATA?.marketplaceHub === true && k.DATA?.disabled !== true && typeof k._issueManualModuleLicense === 'function') {
                    marketItem = k;
                    break;
                }
            }
            if (!marketItem)
                throw new Error('Плагин Маркетплейс не активен — выпуск лицензий плагинов недоступен');
            const res = await marketItem._issueManualModuleLicense({
                moduleId: payload.moduleId,
                buyerAccountId,
                buyerNodeFingerprint: payload.nodeFingerprint || '',
                years: payload.years,
                unit: payload.unit,
                maxProjects: payload.maxProjects,
            });
            // Номинал: явно указанный админом (> 0) или расчёт по прайсу модуля (UI шлёт 0 = «из прайса»).
            const requestedNominal = Math.max(0, Math.round(Number(payload.nominalAmountRub ?? 0) || 0));
            const nominal = requestedNominal > 0 ? requestedNominal : Math.max(0, Math.round(Number(res?.nominalAmountRub ?? 0) || 0));
            const gift = await this._recordGiftIssue({
                hub,
                payload,
                nominalAmountRub: nominal,
                title: `Лицензия плагина ${payload.moduleId}`,
                moduleId: String(payload.moduleId || ''),
                ownerAccountId: buyerAccountId,
                ownerEmail: payload.ownerEmail || '',
                licenseId: String(res?.purchaseId || ''),
            });
            return { ...res, giftOrderId: gift.order.orderId, nominalAmountRub: nominal, ledgerPosted: Boolean(gift.ledger), ledgerError: gift.ledgerError || '' };
        }
        const summary = hub.store.issueOrUpdateLicense({ ...payload, issuedManually: true });
        const nominal = Math.max(0, Math.round(Number(payload.nominalAmountRub ?? 0) || 0));
        const gift = await this._recordGiftIssue({
            hub,
            payload,
            nominalAmountRub: nominal,
            title: `Лицензия ${summary?.licenseId || payload.licenseId || '(новая)'}`,
            licenseId: String(summary?.licenseId || payload.licenseId || ''),
            ownerAccountId: String(payload.ownerAccountId || summary?.ownerAccountId || ''),
            ownerEmail: payload.ownerEmail || summary?.ownerEmail || '',
        });
        return { ...(summary || {}), ok: true, giftOrderId: gift.order.orderId, nominalAmountRub: nominal, ledgerPosted: Boolean(gift.ledger), ledgerError: gift.ledgerError || '' };
    },

    /** Административное управление сервером/лицензией: активация базы, доп. подписка, сброс HWID. */
    async support_manage_server(params = {}) {
        await this.assertAccess(params, this.constructor.ACCESS_LEVEL.BOSS);
        const payload = parsePostPayload(params);
        if (!payload.licenseId)
            throw new Error('Не указан licenseId');
        const { getWorkSupportHub } = await loadWorkSupportModule(this, 'handlers/http/index.js');
        const hub = await getWorkSupportHub(this);
        return hub.store.adminManageServer(payload);
    },

    /**
     * Внутренний единый выпускател лицензий плагинов для sibling-плагинов (marketplace),
     * ручного выпуска и продлений: протокол v2 (kind в подписи), ключ ЦС хаба.
     * Через RPC не вызывается (префикс `_`).
     */
    async _issueModuleLicense(payload = {}) {
        const { getWorkSupportHub } = await loadWorkSupportModule(this, 'handlers/http/index.js');
        const hub = await getWorkSupportHub(this);
        const { signModuleLicense, MODULE_LICENSE_PROTOCOL_V2 } = await import('../../../sources/modules/license/index.js');
        return signModuleLicense({ ...payload, protocol: MODULE_LICENSE_PROTOCOL_V2 }, hub.store.authorityKeys.privateKey, hub.store.authorityKeys.publicKey);
    },

    /** Перевыпустить токен привязки сервера (BOSS): старый перестаёт работать, новый показывается одноразово. */
    async support_rotate_token(params = {}) {
        await this.assertAccess(params, this.constructor.ACCESS_LEVEL.BOSS);
        const payload = parsePostPayload(params);
        if (!payload.licenseId)
            throw new Error('Не указан licenseId');
        const { getWorkSupportHub } = await loadWorkSupportModule(this, 'handlers/http/index.js');
        const hub = await getWorkSupportHub(this);
        const lic = hub.store.findLicense(String(payload.licenseId));
        if (!lic)
            throw new Error(`Лицензия ${payload.licenseId} не найдена`);
        const email = String(lic.ownerEmail || lic.customer?.email || '').toLowerCase();
        if (!email)
            throw new Error('У лицензии нет владельца (email) — перевыпуск токена невозможен');
        return hub.store.generateUserHubToken(email, { licenseId: lic.licenseId });
    },

    /** Отозвать лицензию сервера (BOSS): отзыв подписывается в сертификате, синхронизация и выдача файлов прекращаются. */
    async support_revoke_license(params = {}) {
        await this.assertAccess(params, this.constructor.ACCESS_LEVEL.BOSS);
        const payload = parsePostPayload(params);
        if (!payload.licenseId)
            throw new Error('Не указан licenseId');
        const { getWorkSupportHub } = await loadWorkSupportModule(this, 'handlers/http/index.js');
        const hub = await getWorkSupportHub(this);
        return hub.store.revokeLicense(String(payload.licenseId), { reason: payload.reason });
    },

    /** Отозвать токен привязки сервера без отзыва лицензии (BOSS). */
    async support_revoke_token(params = {}) {
        await this.assertAccess(params, this.constructor.ACCESS_LEVEL.BOSS);
        const payload = parsePostPayload(params);
        if (!payload.licenseId)
            throw new Error('Не указан licenseId');
        const { getWorkSupportHub } = await loadWorkSupportModule(this, 'handlers/http/index.js');
        const hub = await getWorkSupportHub(this);
        return hub.store.revokeHubToken(String(payload.licenseId));
    },

    /** Сторно оплаченного заказа (BOSS): откат активации базы и доп. подписок, сторно продажи партнёра. */
    async support_reverse_order(params = {}) {
        await this.assertAccess(params, this.constructor.ACCESS_LEVEL.BOSS);
        const payload = parsePostPayload(params);
        if (!payload.orderId)
            throw new Error('Не указан orderId');
        const { getWorkSupportHub } = await loadWorkSupportModule(this, 'handlers/http/index.js');
        const hub = await getWorkSupportHub(this);
        return hub.store.reversePaidOrder(String(payload.orderId), { reason: payload.reason });
    },

    /** Настройки почты и SMS хаба без секретов (только признаки заполненности). */
    async support_mail_settings_get(params = {}) {
        await this.assertAccess(params, this.constructor.ACCESS_LEVEL.BOSS);
        const { getWorkSupportHub } = await loadWorkSupportModule(this, 'handlers/http/index.js');
        const hub = await getWorkSupportHub(this);
        const smtp = hub.store.getSmtpConfig() || {};
        const sms = hub.store.getSmsConfig() || {};
        return {
            ok: true,
            smtp: {
                host: String(smtp.host || ''),
                port: Number(smtp.port || 465),
                secure: smtp.secure !== false,
                user: String(smtp.user || ''),
                passSet: Boolean(smtp.pass),
            },
            sms: {
                provider: String(sms.provider || 'none'),
                mode: String(sms.mode || 'sms'),
                sender: String(sms.sender || ''),
                keySet: Boolean(sms.apiKey || sms.password || sms.webhookToken),
            },
        };
    },

    /** Сохранить настройки почты/SMS хаба; пустой пароль/ключ не затирает сохранённый секрет. */
    async support_mail_settings_save(params = {}) {
        await this.assertAccess(params, this.constructor.ACCESS_LEVEL.BOSS);
        const payload = parsePostPayload(params);
        const { getWorkSupportHub } = await loadWorkSupportModule(this, 'handlers/http/index.js');
        const hub = await getWorkSupportHub(this);
        if (payload.smtp && typeof payload.smtp === 'object')
            hub.store.updateSmtpSettings(payload.smtp);
        if (payload.sms && typeof payload.sms === 'object')
            hub.store.updateSmsSettings(payload.sms);
        return { ok: true };
    },

    /** Тестовое письмо через SMTP хаба (проверка настроек почты). */
    async support_test_email(params = {}) {
        await this.assertAccess(params, this.constructor.ACCESS_LEVEL.BOSS);
        const payload = parsePostPayload(params);
        const to = String(payload.to || '').trim();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to))
            throw new Error('Укажите корректный email для проверки');
        const { getWorkSupportHub } = await loadWorkSupportModule(this, 'handlers/http/index.js');
        const hub = await getWorkSupportHub(this);
        const cfg = hub.store.getSmtpConfig();
        if (!cfg?.host || !cfg?.user || !cfg?.pass)
            throw new Error('SMTP не настроен: заполните настройки почты');
        const nm = await import('nodemailer');
        const nodemailer = nm.default || nm;
        const transporter = nodemailer.createTransport({
            host: cfg.host,
            port: Number(cfg.port || 465),
            secure: cfg.secure !== undefined ? Boolean(cfg.secure) : Number(cfg.port || 465) === 465,
            auth: { user: cfg.user, pass: cfg.pass },
        });
        await transporter.sendMail({
            from: `"${cfg.senderName || 'ODANT-WORK'}" <${cfg.fromEmail || cfg.user}>`,
            to,
            subject: 'Проверка почты ODANT-WORK',
            text: 'Тестовое письмо: SMTP сервера поддержки настроен корректно.',
        });
        return { ok: true, message: `Тестовое письмо отправлено на ${to}` };
    },

    /** Тестовая SMS через настроенного провайдера хаба (всегда SMS-режим). */
    async support_test_sms(params = {}) {
        await this.assertAccess(params, this.constructor.ACCESS_LEVEL.BOSS);
        const payload = parsePostPayload(params);
        const { sendHubOtpSms, normalizePhone } = await loadWorkSupportModule(this, 'lib/sms.js');
        const phone = normalizePhone(payload.to || '');
        if (!phone)
            throw new Error('Укажите корректный номер телефона для проверки');
        const { getWorkSupportHub } = await loadWorkSupportModule(this, 'handlers/http/index.js');
        const hub = await getWorkSupportHub(this);
        const res = await sendHubOtpSms({ phone, code: '000000', mode: 'sms', config: hub.store.getSmsConfig() });
        return { ok: true, message: `Тестовая SMS отправлена на ${phone} (${res.provider})` };
    },

    /** Одноразовая миграция из боевого legacy `license-server` (`store.json` + `authority-key.json`). */
    async support_migrate_legacy_store(params = {}) {
        await this.assertAccess(params, this.constructor.ACCESS_LEVEL.BOSS);
        const path = await import('node:path');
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
     * Активировать универсальные HTTP-маршруты API на основном домене (`host: '*'`).
     * Публичный лендинг и витрина Маркетплейса — штатные страницы `$server` (`pages/landing`,
     * `pages/marketplace`), а не записи таблицы маршрутов.
     */
    async support_activate_routes(params = {}) {
        await globalThis.WORK.assertAccess(params, this.constructor.ACCESS_LEVEL.BOSS);
        const cur = await globalThis.WORK.http_routes_get(params);
        const routes = (Array.isArray(cur?.routes) ? [...cur.routes] : []);
        const ensureRoute = (id, pathPrefix) => {
            // Заменяем все прежние записи с тем же id или префиксом (включая точные хосты
            // вроде license.odant.org / work.odant.org, иначе они перебивают universal host: '*')
            for (let i = routes.length - 1; i >= 0; i--) {
                const r = routes[i];
                if (r && (r.id === id || r.pathPrefix === pathPrefix))
                    routes.splice(i, 1);
            }
            routes.push({
                id,
                host: '*',
                pathPrefix,
                target: this.path,
                handler: 'handlers/http/index.js',
                enabled: true,
                isolateSession: false,
            });
        };

        const activatedPrefixes = ['/api/license', '/api/orders', '/api/payments', '/api/auth', '/api/cabinet', '/api/catalog', '/api/quote', '/api/oferta', '/api/partners', '/pay/sandbox'];
        for (const pfx of activatedPrefixes) {
            const rid = 'support-' + pfx.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '');
            ensureRoute(rid, pfx);
        }

        const saved = await globalThis.WORK.http_routes_save({
            ...params,
            post: { ...cur, routes },
        });

        // Каскадно активируем маршруты соседнего активного плагина support (если он установлен и включён).
        const support = { active: false, prefixes: [] };
        try {
            const supportPlugin = await findSiblingSupportPlugin(this);
            if (supportPlugin) {
                const supportRes = await supportPlugin.support_activate_routes(params);
                support.active = Boolean(supportRes?.ok);
                support.prefixes = Array.isArray(supportRes?.activatedPrefixes) ? supportRes.activatedPrefixes : [];
            }
        }
        catch (err) {
            support.error = String(err?.message || err);
        }

        return {
            ok: true,
            routes: saved?.routes || routes,
            activatedPrefixes,
            support,
        };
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

    // ===== Личный кабинет пользователя `$user`: только свои данные по сессии WORK =====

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
                hubUrl: store.getEffectiveHubUrl(),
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
            revoked: s.revoked === true,
            unlimited: s.revoked !== true && s.certificate?.unlimited === true,
            issuedAt: s.issuedAt || 0,
            supportActive: Boolean(s.support?.active),
            supportTier: s.support?.tierName || '',
            supportUntil: s.baseSupportUntil || 0,
            supportRemaining: Number(s.support?.ticketsRemaining || 0),
            customerName: s.customer?.name || '',
        }));
        return { ok: true, email: ctx.email, accountId: ctx.accountId, licenses };
    },

    /** Свои серверы (устройства) и их лицензии — единый источник для «Серверов» кабинета (только чтение). */
    async client_my_servers(params = {}) {
        const ctx = await this._clientContext(params);
        const { isSubscriptionActive } = await loadWorkSupportModule(this, 'lib/tunnel-url.js');
        const list = ctx.user ? ctx.store.listUserServers(ctx.user) : [];
        const now = Date.now();
        // Модульные лицензии владельца (маркетплейс) — один запрос на список серверов.
        let mods = [];
        if (ctx.user && typeof ctx.store.moduleLicenseProvider === 'function') {
            try {
                const r = await ctx.store.moduleLicenseProvider(ctx.user.userId);
                mods = Array.isArray(r) ? r : [];
            }
            catch { mods = []; }
        }
        // Внешний доступ (шлюз туннелей) — только чтение, если плагин активен.
        const tunnelHub = await this._getTunnelHubLite();
        let tunnels = [];
        let tunnelBaseDomain = '';
        if (tunnelHub) {
            try { tunnels = tunnelHub.listTunnels({ ownerAccountId: ctx.accountId || '' }) || []; }
            catch { tunnels = []; }
            try { tunnelBaseDomain = String(tunnelHub.getPublicConfig?.()?.tunnelBaseDomain || ''); }
            catch { tunnelBaseDomain = ''; }
        }
        const unitLabel = (unit = '', max = 0) => {
            const u = String(unit || '').toLowerCase();
            if (u === 'per_project' || u === 'project' || u === 'projects')
                return max > 0 ? `${max} проектов` : 'проекты';
            if (u === 'per_user' || u === 'user' || u === 'users')
                return max > 0 ? `${max} пользователей` : 'пользователи';
            if (u === 'per_server' || u === 'server' || u === 'servers')
                return 'сервер';
            return u ? String(unit) : '—';
        };
        const describeModule = (m) => {
            const exp = Number(m.expiresAt || 0);
            const trial = Number(m.trialUntil || 0);
            const graceUntil = Number(m.graceUntil || 0) || (exp ? exp + 7 * 86400_000 : 0);
            let status = 'active';
            if (trial && trial <= now)
                status = 'trial_expired';
            else if (trial && !exp)
                status = 'trial';
            else if (exp && exp <= now)
                status = (graceUntil && now <= graceUntil) ? 'grace' : 'expired';
            const maxProjects = Number(m.maxProjects || 0);
            return {
                fileName: `license-plugin-${String(m.moduleId || '').replace(/[^a-zA-Z0-9._-]/g, '_')}.lic.json`,
                kind: 'module',
                moduleId: String(m.moduleId || ''),
                seats: 0,
                unitsText: unitLabel(m.unit, maxProjects),
                tier: '',
                expiresAt: exp,
                perpetual: m.perpetual === true || !exp,
                trialUntil: trial,
                graceUntil: graceUntil || 0,
                unlimited: false,
                supportTier: '',
                supportUntil: 0,
                supportRemaining: 0,
                status,
            };
        };
        const servers = list.map(s => {
            const subActive = isSubscriptionActive({ revoked: s.revoked, baseActivated: s.baseActivated, addonSeats: s.addonSeats });
            const rawFiles = typeof ctx.store.buildLicenseFiles === 'function' ? ctx.store.buildLicenseFiles(s.licenseId) : [];
            const files = rawFiles.map(f => {
                const lf = f.licenseFile || {};
                const isBase = f.kind === 'base';
                const exp = Number(lf.expiresAt || 0);
                const status = s.revoked === true ? 'revoked'
                    : isBase ? (s.baseActivated === true ? 'active' : 'pending')
                        : (exp > now ? 'active' : 'expired');
                return {
                    fileName: String(f.fileName || ''),
                    kind: String(f.kind || ''),
                    seats: Number(lf.seats || 0),
                    tier: String(lf.tier || ''),
                    expiresAt: exp,
                    perpetual: lf.perpetual === true || !exp,
                    unlimited: isBase && s.certificate?.unlimited === true,
                    supportTier: isBase ? String(s.support?.tierName || '') : '',
                    supportUntil: isBase ? Number(s.baseSupportUntil || 0) : 0,
                    supportRemaining: isBase ? Number(s.support?.ticketsRemaining || 0) : 0,
                    status,
                };
            });
            const srvFp = String(s.certificate?.network?.nodeFingerprint || s.hardware?.nodeFingerprint || '').toUpperCase();
            for (const m of mods) {
                if (!m || !m.moduleId)
                    continue;
                const mid = String(m.moduleId);
                // Лицензия плагина tunnel — благо подписки: без неё в дереве сервера не показывается.
                if (mid === 'tunnel' && !subActive)
                    continue;
                const mFp = String(m.nodeFingerprint || '').toUpperCase();
                if (mFp && srvFp && mFp !== srvFp)
                    continue;
                if (mFp && !srvFp)
                    continue;
                files.push(describeModule(m));
            }
            const serverId = String(s.serverId || s.network?.serverId || '').toUpperCase();
            const row = (tunnels || []).find(t => t && ((serverId && String(t.serverId || '').toUpperCase() === serverId) || (s.tunnelSlug && t.slug === s.tunnelSlug))) || null;
            const slug = String(row?.slug || s.tunnelSlug || '');
            const publicUrl = String(row?.publicUrl || (slug && tunnelBaseDomain ? `https://${slug}.${tunnelBaseDomain}` : '') || '');
            const tunnelStatus = String(row?.status || (slug ? (s.tunnelStatus || 'suspended') : ''));
            return {
                licenseId: s.licenseId,
                serverName: s.serverName || '',
                hostname: String(s.hostname || ''),
                os: String(s.os || ''),
                sku: s.baseSku || s.sku || '',
                baseSeats: Number(s.baseSeats || 0),
                addonSeats: Number(s.addonSeats || 0),
                totalSeats: Number(s.totalSeats || 0),
                unlimited: s.revoked !== true && (s.certificate?.unlimited === true || s.unlimited === true),
                baseActivated: s.baseActivated !== false,
                revoked: s.revoked === true,
                issuedAt: s.issuedAt || 0,
                hwid: s.hardware?.hwid || s.hwid || '',
                hwidBound: Boolean(s.hwidBound),
                serverId: s.serverId || s.network?.serverId || '',
                publicUrl,
                tunnelSlug: slug,
                tunnelStatus,
                files,
                baseSupportUntil: s.baseSupportUntil || 0,
                supportActive: Boolean(s.support?.active ?? s.supportActive),
                supportTier: s.support?.tierName || s.supportTier || '',
                supportUntil: s.support?.until || s.baseSupportUntil || s.supportUntil || 0,
                supportRemaining: Number(s.support?.ticketsRemaining ?? s.supportRemaining ?? 0),
                customerName: s.customer?.name || s.customerName || '',
                hubUrl: s.hubUrl || '',
                hubToken: s.revoked === true ? '' : (s.hubToken || ''),
            };
        });
        return { ok: true, email: ctx.email, accountId: ctx.accountId, servers };
    },

    /** Получить (зарезервировать) публичный URL сервера через шлюз туннелей; владелец сервера или BOSS. */
    async client_server_reserve_url(params = {}, post = {}) {
        const ctx = await this._clientContext(params);
        if (!ctx.user)
            throw new Error('Аккаунт клиента не найден в лицензионном хранилище Хаба');
        const body = { ...parsePostPayload(params), ...(post && typeof post === 'object' ? post : {}) };
        const licenseId = String(body.licenseId || '').trim();
        const owned = ctx.store.listUserServers(ctx.user).find(s => s.licenseId === licenseId);
        if (!owned)
            throw new Error('Сервер не найден среди ваших серверов');
        const tunnelHub = await this._getTunnelHubLite();
        if (!tunnelHub)
            throw new Error('Шлюз туннелей WORK не активен на сервере поддержки');
        const { ensureServerTunnelUrl } = await loadWorkSupportModule(this, 'lib/tunnel-url.js');
        const res = await ensureServerTunnelUrl({
            tunnelHub,
            store: ctx.store,
            license: ctx.store.state.licenses?.[licenseId],
            summary: owned,
            requestedSlug: body.slug || '',
        });
        if (!res)
            throw new Error('Не удалось получить публичный URL сервера');
        return res;
    },

    async client_server_create(params = {}, post = {}) {
        const ctx = await this._clientContext(params);
        if (!ctx.user)
            throw new Error('Аккаунт клиента не найден в лицензионном хранилище Хаба');
        const body = { ...parsePostPayload(params), ...(post && typeof post === 'object' ? post : {}) };
        return ctx.store.createUserServer(ctx.user.email, { serverName: body.serverName || '', hwid: body.hwid || '', hubUrl: body.hubUrl || ctx.store.getEffectiveHubUrl() });
    },

    async client_server_ensure_by_hwid(params = {}, post = {}) {
        const ctx = await this._clientContext(params);
        if (!ctx.user)
            throw new Error('Аккаунт клиента не найден в лицензионном хранилище Хаба');
        const body = { ...parsePostPayload(params), ...(post && typeof post === 'object' ? post : {}) };
        return ctx.store.ensureUserServerByHwid(ctx.user.email, {
            hwid: body.hwid || '',
            serverName: body.serverName || '',
            hubUrl: body.hubUrl || ctx.store.getEffectiveHubUrl(),
        });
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

    /** Автопривязка сервера по одноразовому коду ссылки (переход из инсталляции в ЛК: сервер привязывается к вошедшему аккаунту). */
    async client_binding_link_claim(params = {}, post = {}) {
        const ctx = await this._clientContext(params);
        if (!ctx.user)
            throw new Error('Войдите в личный кабинет, чтобы привязать сервер');
        const body = { ...parsePostPayload(params), ...(post && typeof post === 'object' ? post : {}) };
        return ctx.store.claimBindingLink(String(body.code || ''), ctx.user.email);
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
