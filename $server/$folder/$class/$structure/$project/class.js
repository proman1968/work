export default {
    workspaceStackLabel: 'Проекты',
    workspaceStackIcon: 'carbon:rocket',
    abstract: false,
    isProject: true,
    icon: 'carbon:rocket',
    iconSize: 'large',
    treeOrder: 30,
    label: 'Проект',
    createLabel: 'проект',
    createKind: 'project',
    createInheritable: true,
    db: true,
    mainTreeChildren: '$role $project',
    allowTypes: '$project $role $plugin $data',
    ACCESS: {
        diagnose: 'read',
        marketplace_catalog: 'read',
        marketplace_installed: 'read',
        marketplace_buy: 'admin',
    },

    /** Найти корневой контейнер плагинов сервера (по метаданным, без привязки к имени пути). */
    async _rootPluginsBox() {
        const kids = (await globalThis.WORK?.children) || [];
        for (const k of kids) {
            if (!k) continue;
            await k.init?.catch?.(() => null);
            if (k.DATA?.modulesContainer === true)
                return k;
        }
        return null;
    },

    /** Каталог Маркетплейса WORK (прокси к корневому контейнеру плагинов). */
    async marketplace_catalog(params = {}) {
        const root = await this._rootPluginsBox();
        if (!root)
            return { ok: false, error: 'Корневой контейнер плагинов не найден', items: [] };
        return root.marketplace_catalog(params);
    },

    /** Локально установленные плагины корневого реестра (для бейджа «установлен»). */
    async marketplace_installed(params = {}) {
        const root = await this._rootPluginsBox();
        if (!root)
            return { ok: true, items: [] };
        return root.marketplace_installed(params);
    },

    /**
     * Сквозная установка плагина из Маркетплейса в проект:
     *  1) покупка/установка релиза в корневой контейнер плагинов (с лицензией и оплатой);
     *  2) создание наследника в этом проекте со ссылкой ancestor на корневой оригинал.
     */
    async marketplace_buy(params = {}) {
        await this.assertAccess(params, this.constructor.ACCESS_LEVEL.BOSS);
        let payload = params.post ?? params.body ?? params.data ?? params;
        if (typeof payload === 'string' && payload.trim()) {
            try { payload = JSON.parse(payload); } catch { payload = {}; }
        }
        const moduleId = String(payload?.moduleId || '').trim();
        if (!moduleId)
            throw new Error('Не указан идентификатор плагина Маркетплейса');
        const root = await this._rootPluginsBox();
        if (!root)
            throw new Error('Корневой контейнер плагинов не найден');
        const res = await root.marketplace_buy(params);
        const relPath = String(res?.relPath || moduleId).replace(/^\/+/, '');
        const insideSelf = relPath.includes('/') ? false : true;
        const rootKids = (await root.children) || [];
        const child = rootKids.find(k => k?.id === relPath || k?.DATA?.marketplace?.moduleId === moduleId);
        if (!child || !insideSelf)
            return { ...res, relPath };
        const myKids = (await this.children) || [];
        if (myKids.some(k => k?.id === child.id))
            return { ...res, relPath: child.id, alreadyInProject: true, ancestor: child.path };
        await this.create({
            type: child.type,
            id: child.id,
            label: child.DATA?.label || child.id,
            ancestor: child.path,
            session: params?.session,
        });
        this.reset?.();
        return {
            ...res,
            relPath: child.id,
            ancestor: child.path,
            projectPath: `${String(this.path || '').replace(/\/+$/, '')}/${child.id}`,
        };
    },

    /**
     * Диагностика проекта: проверяет включённые проектные плагины в статусе «красный»
     * и битые динамические ссылки ролей (`#security.USER` → несуществующий узел).
     */
    async diagnose() {
        const nodePath = this.path || '/';
        if (this.DATA?.disabled === true)
            return { ok: true, path: nodePath, findings: [] };
        const findings = [];
        const walkRoles = async (parent, depth = 0) => {
            if (depth > 6)
                return;
            const kids = (await Promise.resolve(parent?.children).catch(() => [])) || [];
            for (const kid of kids) {
                if (!kid)
                    continue;
                await Promise.resolve(kid.init).catch(() => {});
                if (kid.DATA?.disabled === true)
                    continue;
                if (kid.DATA?.isRole === true) {
                    const rawUser = kid.DATA?.['#security']?.USER;
                    const ref = typeof rawUser === 'string' ? rawUser.trim() : '';
                    if (ref.startsWith('/')) {
                        const target = await globalThis.WORK?.get_item?.(ref).catch(() => null);
                        if (!target || (Array.isArray(target) && !target.length)) {
                            const label = String(kid.DATA?.label || kid.label || kid.id);
                            findings.push({
                                code: 'broken_role_link_' + String(kid.id || 'role').toLowerCase().replace(/[^a-z0-9_]+/g, '_'),
                                kind: 'defect',
                                severity: 'normal',
                                path: kid.path || nodePath,
                                message: `У роли «${label}» назначена ссылка на несуществующий узел «${ref}».`,
                            });
                        }
                    }
                    await walkRoles(kid, depth + 1);
                }
            }
        };
        try {
            await walkRoles(this, 0);
            const kids = (await Promise.resolve(this.children).catch(() => [])) || [];
            const directPlugins = [];
            for (const c of kids) {
                if (!c)
                    continue;
                await Promise.resolve(c.init).catch(() => {});
                if (c.id === 'PLUGINS' || c.DATA?.modulesContainer === true) {
                    const plugs = (await Promise.resolve(c.children).catch(() => [])) || [];
                    directPlugins.push(...plugs);
                }
                else if (c.type === '$plugin' || c.type === '$module' || c.DATA?.category !== undefined || c.DATA?.mcp === true || c.DATA?.isModule === true) {
                    directPlugins.push(c);
                }
            }
            for (const p of directPlugins) {
                if (!p)
                    continue;
                await Promise.resolve(p.init).catch(() => {});
                if (p.DATA?.disabled === true)
                    continue;
                if (p.moduleStatus === 'red') {
                    const label = String(p.DATA?.label || p.label || p.id);
                    const reason = String(p.moduleStatusReason || '').trim();
                    findings.push({
                        code: 'project_plugin_error_' + String(p.id || 'plugin').toLowerCase().replace(/[^a-z0-9_]+/g, '_'),
                        kind: 'defect',
                        severity: 'critical',
                        path: p.path || nodePath,
                        message: `Проектный плагин «${label}» включён, но нет связи или ошибка подключения${reason ? ': ' + reason : ''}.`,
                    });
                }
            }
        }
        catch { /* ignore */ }
        return { ok: true, path: nodePath, findings };
    },
    async computeTreeSubtitle(p = {}) {
        const path = await import('node:path');
        const { pathToFileURL } = await import('node:url');
        const { projectTreeSubtitle } = await import(pathToFileURL(path.join(process.cwd(), 'sources/server/class/tree-subtitle.js')).href);
        return projectTreeSubtitle(this, p);
    },
    METADATA: {
        STATIC: [
            {
                id: 'mcpRemoteAccess',
                label: 'Внешний доступ MCP (только HTTPS)',
                type: 'Boolean',
                description: 'Разрешить внешний HTTPS-доступ к /mcp для токенов с областью этого проекта (и его поддеревьев)',
            },
            { id: 'full_name', label: 'Полное наименование', type: 'string' },
            { id: 'inn', label: 'ИНН', type: 'string' },
            { id: 'kpp', label: 'КПП', type: 'string' },
            { id: 'ogrn', label: 'ОГРН / ОГРНИП', type: 'string' },
            { id: 'okpo', label: 'ОКПО', type: 'string' },
            { id: 'okato', label: 'ОКАТО / ОКТМО', type: 'string' },
            { id: 'address', label: 'Юр. адрес', type: 'string' },
            { id: 'actual_address', label: 'Фактический / почтовый адрес', type: 'string' },
            { id: 'phone', label: 'Телефон', type: 'string' },
            { id: 'email', label: 'E-mail', type: 'string' },
            { id: 'director_title', label: 'Должность руководителя', type: 'string' },
            { id: 'director', label: 'Руководитель (ФИО)', type: 'string' },
            { id: 'chief_accountant', label: 'Главный бухгалтер (ФИО)', type: 'string' },
            {
                id: 'bank_accounts',
                label: 'Расчётные счета',
                type: 'table',
                fields: [
                    { id: 'name', label: 'Назначение', type: 'string', width: 150 },
                    { id: 'bank', label: 'Банк', type: 'string', required: true, width: 220 },
                    { id: 'bik', label: 'БИК', type: 'string', required: true, width: 110 },
                    { id: 'account', label: 'Р/с', type: 'string', required: true, width: 190 },
                    { id: 'corr', label: 'К/с', type: 'string', width: 190 },
                    { id: 'is_default', label: 'Основной', type: 'boolean', width: 80 },
                ],
            },
        ],
        STATIC_LAYOUT: [
            { id: 'label', kind: 'field', span: 5 },
            { id: 'full_name', kind: 'field', span: 7 },
            { id: 'inn', kind: 'field', span: 3 },
            { id: 'kpp', kind: 'field', span: 3 },
            { id: 'ogrn', kind: 'field', span: 3 },
            { id: 'okpo', kind: 'field', span: 3 },
            { id: 'okato', kind: 'field', span: 4 },
            { id: 'phone', kind: 'field', span: 4 },
            { id: 'email', kind: 'field', span: 4 },
            { id: 'address', kind: 'field', span: 12 },
            { id: 'actual_address', kind: 'field', span: 12 },
            { id: 'hdr_signers', kind: 'header', label: 'Подписанты для печатных бланков', span: 12 },
            { id: 'director_title', kind: 'field', span: 4 },
            { id: 'director', kind: 'field', span: 4 },
            { id: 'chief_accountant', kind: 'field', span: 4 },
            { id: 'bank_accounts', kind: 'field', span: 12 },
        ],
    },
};
