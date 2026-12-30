/**
 * Клиентский плагин «Публичный доступ (Туннель)» (`/PLUGINS/tunnel`).
 * Публикуется в Маркетплейсе WORK на общих основаниях (`WORK-MOD-LIC-v1`, `per_server`).
 *
 * Обеспечивает внешний HTTPS/WebSocket доступ к локальному серверу WORK за NAT/CGNAT
 * через кластер Kubernetes (`Piko`) и передаёт временные TURN-ключи `coturn` для звонков WebRTC.
 *
 * Управление полностью декларативно в «Система → Свойства» (`METADATA.STATIC`,
 * `requisitesInfoMethod: 'tunnel_status'` и поля-кнопки `Button`: `tunnel_start` / `tunnel_stop`).
 * Идемпотентный метод `tunnel_start` готов к вызову будущей системной подсистемой автозапуска.
 */
const _managers = new Map();
const _reconcileTimers = new Map();

async function loadManagerLib(modItem) {
    const [path, { pathToFileURL }] = await Promise.all([import('node:path'), import('node:url')]);
    const raw = await modItem?.get_item?.('~/lib/manager.js');
    const file = Array.isArray(raw) ? raw.at(-1) : raw;
    if (!file?.real_dir)
        throw new Error('Файл ~/lib/manager.js не найден в плагине tunnel');
    const abs = path.resolve(String(file.real_dir));
    const filePath = path.extname(abs) ? abs : path.join(abs, file.id || 'manager.js');
    return import(pathToFileURL(filePath).href);
}

async function loadCoreModules(rootDir) {
    const [fs, path, { pathToFileURL }] = await Promise.all([import('node:fs'), import('node:path'), import('node:url')]);
    const engineDir = fs.existsSync(path.join(rootDir, 'sources')) ? rootDir : process.cwd();
    const toUrl = rel => pathToFileURL(path.join(engineDir, rel)).href;
    const [cfgMod, sidMod, idMod, licMod, statusMod] = await Promise.all([
        import(toUrl('sources/host/config.js')),
        import(toUrl('sources/host/server-id.js')),
        import(toUrl('sources/modules/nodes/identity.js')),
        import(toUrl('sources/modules/license/index.js')),
        import(toUrl('sources/server/class/module-status.js')),
    ]);
    return { cfgMod, sidMod, idMod, licMod, statusMod };
}

async function readOwnerTokenData(rootDir) {
    const [fs, path] = await Promise.all([import('node:fs'), import('node:path')]);
    const candidates = [
        path.join(rootDir, '$server', '#system', 'owner-token.json'),
        path.join(rootDir, '#system', 'owner-token.json'),
    ];
    for (const file of candidates) {
        try {
            if (fs.existsSync(file)) {
                const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
                if (parsed?.token)
                    return parsed;
            }
        }
        catch { /* следующий путь */ }
    }
    return null;
}

/**
 * Бережно записать выданный URL туннеля в инстанс-локальный `$server/#system/class.js`
 * (не загрязняя версионируемый `$server/class.js` и никогда не затирая чужой ручной домен).
 */
async function syncWorkPublicUrl({ newPublicUrl, prevManaged }) {
    const work = globalThis.WORK;
    if (!work || !work.DATA)
        return false;
    const cur = String(work.DATA.publicUrl || '').trim();
    if (cur && cur !== prevManaged && cur !== newPublicUrl)
        return false;
    work.DATA.publicUrl = newPublicUrl;
    if (typeof work._saveSystemClassPatch === 'function') {
        await work._saveSystemClassPatch({ publicUrl: newPublicUrl }).catch(() => false);
    }
    return true;
}

export default {
    excludeFromDistro: true,
    disabled: true,
    category: 'Сеть и доступ',
    label: 'Публичный доступ (Туннель)',
    version: 1,
    icon: 'carbon:cloud-satellite-link',
    description: 'Внешний HTTPS/WebSocket доступ к локальному серверу WORK за NAT через кластер Kubernetes (Piko) и релей WebRTC-звонков (coturn)',
    capabilities: ['tunnel', 'ice'],
    requisitesInfoMethod: 'tunnel_status',

    pricing: {
        model: 'subscription',
        period: 'month',
        unit: 'per_server',
        price: 500,
        trialDays: 14,
        currency: 'RUB',
    },

    slug: '',
    syncPublicUrl: true,
    hubUrl: '',

    METADATA: {
        STATIC: [
            {
                id: 'slug',
                label: 'Желаемый поддомен (slug)',
                type: 'String',
                optional: true,
                placeholder: 'оставьте пустым для авто-имени или укажите, например, acme-office',
                description: 'От 3 до 32 символов (a-z, 0-9, дефис). Закрепляется за вашим аккаунтом.',
            },
            {
                id: 'syncPublicUrl',
                label: 'Устанавливать как публичный URL сервера',
                type: 'Boolean',
                optional: true,
                default: true,
                description: 'Автоматически записывать адрес туннеля в publicUrl сервера WORK (не затирая чужой ручной домен), чтобы работали вебхуки мессенджеров и сеть /NODES.',
            },
            {
                id: 'hubUrl',
                label: 'URL сервера управления (необязательно)',
                type: 'String',
                optional: true,
                placeholder: 'По умолчанию определяется из токена владельца owk1',
            },
            {
                id: 'statusText',
                label: 'Состояние туннеля',
                type: 'String',
                optional: true,
                readonly: true,
                expression: 'INFO/@statusText',
            },
            {
                id: 'publicUrlView',
                label: 'Активный внешний HTTPS-адрес',
                type: 'String',
                optional: true,
                readonly: true,
                expression: 'INFO/@publicUrl',
            },
            {
                id: 'licenseText',
                label: 'Лицензия плагина',
                type: 'String',
                optional: true,
                readonly: true,
                expression: 'INFO/@licenseText',
            },
            {
                id: 'btnStart',
                label: 'Запустить туннель',
                type: 'Button',
                optional: true,
                icon: 'carbon:play-filled-alt',
                method: 'tunnel_start',
                span: 6,
            },
            {
                id: 'btnStop',
                label: 'Остановить туннель',
                type: 'Button',
                optional: true,
                icon: 'carbon:stop-filled-alt',
                method: 'tunnel_stop',
                span: 6,
            },
        ],
    },

    ACCESS: {
        tunnel_start: 'admin',
        tunnel_stop: 'admin',
        tunnel_reconcile: 'admin',
        tunnel_status: 'read',
        get_ice_servers: 'read',
        diagnose: 'read',
    },

    EFFECTS: {
        tunnel_start: 'outbound',
        tunnel_stop: 'write',
        tunnel_reconcile: 'write',
        tunnel_status: 'read',
        get_ice_servers: 'read',
        diagnose: 'read',
    },

    async _getManager() {
        const path = await import('node:path');
        const rootDir = globalThis.WORK?.real_dir || process.cwd();
        const metaDir = this?.meta_folder?.real_dir || path.join(rootDir, 'PLUGINS', 'tunnel', '$plugin');
        const systemDir = path.join(metaDir, '#system');
        let mgr = _managers.get(systemDir);
        if (mgr)
            return mgr;
        const [{ cfgMod, statusMod }, lib] = await Promise.all([
            loadCoreModules(rootDir),
            loadManagerLib(this),
        ]);
        const itemPath = this?.path || '/PLUGINS/tunnel';
        mgr = lib.createTunnelAgentManager({
            systemDir,
            localOrigin: cfgMod.LOCAL_ORIGIN || 'http://127.0.0.1:8001',
            onPublicUrlSync: syncWorkPublicUrl,
            onStateChange: ({ ok, error }) => {
                statusMod.reportModuleConnect?.(itemPath, ok, error);
            },
        });
        _managers.set(systemDir, mgr);
        // Системная подсистема автозапуска: периодический reconcile + первый прогон при инициализации (boot).
        if (!_reconcileTimers.has(systemDir)) {
            const timer = setInterval(() => { this.tunnel_reconcile().catch(() => {}); }, 60_000);
            timer.unref?.();
            _reconcileTimers.set(systemDir, timer);
            this.tunnel_reconcile().catch(() => {});
        }
        return mgr;
    },

    async _collectLaunchContext() {
        const rootDir = globalThis.WORK?.real_dir || process.cwd();
        const { cfgMod, sidMod, idMod, licMod } = await loadCoreModules(rootDir);
        const ownerBinding = await readOwnerTokenData(rootDir);
        const hubUrl = String(this.DATA?.hubUrl || ownerBinding?.hubUrl || process.env.WORK_LICENSE_HUB_URL || '').trim().replace(/\/+$/, '');
        const ownerToken = String(ownerBinding?.token || '').trim();
        const moduleId = String(this.DATA?.marketplace?.moduleId || this.id || 'tunnel');
        const licCheck = licMod.checkModuleLicenseSync(moduleId, { rootDir });
        return {
            rootDir,
            hubUrl,
            ownerToken,
            licCheck,
            moduleLicense: licCheck?.license || null,
            serverId: sidMod.serverId(),
            nodeKeys: idMod.serverKeys(),
            localOrigin: cfgMod.LOCAL_ORIGIN || 'http://127.0.0.1:8001',
        };
    },

    async _assertRootRealBoss(params = {}) {
        const parent = this.$parent || (this.parent ? await Promise.resolve(this.parent).catch(() => null) : null);
        await parent?.init?.catch?.(() => null);
        if ((parent && parent.DATA?.modulesContainer !== true) || this.DATA?.ancestor) {
            throw new Error('Запуск внешнего туннеля разрешён только на корневом плагине сервера (/PLUGINS)');
        }
        const root = globalThis.WORK;
        if (!root)
            throw new Error('Сервер WORK не инициализирован');
        if (params?.session) {
            await root.assertAccess(params, this.constructor.ACCESS_LEVEL.BOSS);
            if (typeof root.is_real_boss === 'function' && !(await root.is_real_boss(params)))
                throw new Error('Управление внешним туннелем доступно только фактическому владельцу сервера (BOSS корня без заместителей)');
        }
    },

    async tunnel_start(params = {}) {
        await this._assertRootRealBoss(params);
        const mgr = await this._getManager();
        const ctx = await this._collectLaunchContext();
        const st = await mgr.start({
            hubUrl: ctx.hubUrl,
            ownerToken: ctx.ownerToken,
            serverId: ctx.serverId,
            nodeKeys: ctx.nodeKeys,
            moduleLicense: ctx.moduleLicense,
            requestedSlug: String(this.DATA?.slug || ''),
            label: String(globalThis.WORK?.DATA?.label || 'WORK'),
            syncPublicUrl: this.DATA?.syncPublicUrl !== false,
            localOrigin: ctx.localOrigin,
        });
        mgr.setManualIntent('start');
        return this.tunnel_status(params, st, ctx.licCheck);
    },

    async tunnel_stop(params = {}) {
        await this._assertRootRealBoss(params);
        const mgr = await this._getManager();
        const st = await mgr.stop();
        mgr.setManualIntent('stop');
        return this.tunnel_status(params, st);
    },

    /**
     * Системная подсистема автозапуска/автостопа по подписке (без ручной кнопки).
     * Идемпотентна; вызывается при boot, периодически и после синка лицензий.
     * Не требует сессии BOSS (системный вызов); ручные tunnel_start/tunnel_stop задают manualOverride.
     */
    async tunnel_reconcile(params = {}) {
        const mgr = await this._getManager();
        const lib = await loadManagerLib(this);
        const ctx = await this._collectLaunchContext();
        const st = mgr.getStatus();
        const action = lib.decideTunnelAutoAction({
            disabled: this.DATA?.disabled === true,
            licValid: Boolean(ctx.licCheck?.valid),
            manualIntent: mgr.getManualIntent(),
            state: st.state,
        });
        if (action === 'stop') {
            if (st.state !== 'stopped')
                await mgr.stop();
            return this.tunnel_status(params, mgr.getStatus(), ctx.licCheck);
        }
        if (action === 'start') {
            try {
                await mgr.start({
                    hubUrl: ctx.hubUrl,
                    ownerToken: ctx.ownerToken,
                    serverId: ctx.serverId,
                    nodeKeys: ctx.nodeKeys,
                    moduleLicense: ctx.moduleLicense,
                    // Согласованность slug: прежний slug сессии (зарезервированный licensing) либо желаемый;
                    // пусто → хаб переиспользует запись сервера (reserved), а не генерирует второй slug.
                    requestedSlug: String(st.slug || this.DATA?.slug || ''),
                    label: String(globalThis.WORK?.DATA?.label || 'WORK'),
                    syncPublicUrl: this.DATA?.syncPublicUrl !== false,
                    localOrigin: ctx.localOrigin,
                });
            }
            catch { /* автозапуск не роняет сервер: ошибка видна в статусе и диагностике */ }
        }
        return this.tunnel_status(params, mgr.getStatus(), ctx.licCheck);
    },

    async tunnel_status(_params = {}, preloadedStatus = null, preloadedLic = null) {
        const mgr = await this._getManager();
        const st = preloadedStatus || mgr.getStatus();
        const rootDir = globalThis.WORK?.real_dir || process.cwd();
        let licCheck = preloadedLic;
        if (!licCheck) {
            const { licMod } = await loadCoreModules(rootDir);
            const moduleId = String(this.DATA?.marketplace?.moduleId || this.id || 'tunnel');
            licCheck = licMod.checkModuleLicenseSync(moduleId, { rootDir });
        }
        const stateLabels = {
            running: st.grace ? 'Подключён (действует 7-дневный grace-период)' : 'Подключён и принимает трафик',
            starting: 'Подключение к кластеру…',
            error: `Ошибка: ${st.lastError || 'нет связи'}`,
            stopped: 'Остановлен',
        };
        const licenseText = licCheck?.valid
            ? (licCheck.grace ? 'Grace-буфер (продлите подписку)' : 'Активна')
            : (licCheck?.reason || 'Не активирована');
        return {
            ...st,
            statusText: stateLabels[st.state] || st.state,
            licenseValid: Boolean(licCheck?.valid),
            licenseText,
        };
    },

    async get_ice_servers() {
        if (this.DATA?.disabled === true)
            return [];
        const mgr = await this._getManager();
        return mgr.getIceServers();
    },

    async beforeDelete() {
        try {
            const path = await import('node:path');
            const rootDir = globalThis.WORK?.real_dir || process.cwd();
            const metaDir = this?.meta_folder?.real_dir || path.join(rootDir, 'PLUGINS', 'tunnel', '$plugin');
            const systemDir = path.join(metaDir, '#system');
            const mgr = _managers.get(systemDir);
            if (mgr)
                await mgr.stop();
            const timer = _reconcileTimers.get(systemDir);
            if (timer) {
                clearInterval(timer);
                _reconcileTimers.delete(systemDir);
            }
        }
        catch { /* ignore */ }
    },

    async diagnose() {
        const nodePath = this.path || '/';
        const findings = [];
        if (this.DATA?.disabled === true)
            return { ok: true, path: nodePath, findings };
        try {
            const ctx = await this._collectLaunchContext();
            const mgr = await this._getManager();
            const st = mgr.getStatus();

            if (!ctx.ownerToken) {
                findings.push({
                    code: 'tunnel_no_owner_token',
                    kind: 'anomaly',
                    severity: 'normal',
                    path: nodePath,
                    message: 'Не привязан токен владельца сервера (owk1) — привяжите его в разделе «Система → Лицензия» корневого сервера WORK.',
                });
            }
            if (!ctx.licCheck?.valid) {
                findings.push({
                    code: 'tunnel_no_plugin_license',
                    kind: 'access',
                    severity: 'normal',
                    path: nodePath,
                    message: ctx.licCheck?.reason || 'Отсутствует активная лицензия плагина туннеля — оформите подписку в Маркетплейсе WORK.',
                });
            }
            if (ctx.ownerToken && ctx.licCheck?.valid && st.state === 'error') {
                findings.push({
                    code: 'tunnel_process_down',
                    kind: 'defect',
                    severity: 'critical',
                    path: nodePath,
                    message: `Процесс агента туннеля завершился с ошибкой: ${st.lastError || 'нет связи'}.`,
                    fix: {
                        method: 'tunnel_start',
                        args: {},
                        safe: false,
                    },
                });
            }
            if (ctx.licCheck?.valid && mgr.getManualIntent() === 'stop') {
                findings.push({
                    code: 'tunnel_manual_stopped',
                    kind: 'idea',
                    severity: 'normal',
                    path: nodePath,
                    message: 'Туннель остановлен вручную владельцем — автозапуск подавлен до явного запуска (tunnel_start).',
                });
            }
        }
        catch (err) {
            findings.push({
                code: 'tunnel_diagnose_error',
                kind: 'defect',
                severity: 'critical',
                path: nodePath,
                message: `Ошибка диагностики плагина туннеля: ${String(err?.message || err)}`,
            });
        }
        return { ok: true, path: nodePath, findings };
    },
};
