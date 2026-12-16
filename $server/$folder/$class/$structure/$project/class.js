export default {
    workspaceGroup: { key: 'projects', label: 'Проекты', color: '#7c3aed', order: 10 },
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
    async computeTreeSubtitle() {
        let roles = 0;
        let tasks = 0;
        try {
            const kids = (await Promise.resolve(this.children).catch(() => [])) || [];
            for (const k of kids) {
                if (k?.DATA?.isRole === true || k?.DATA?.isStructure === true)
                    roles++;
            }
            const metaDir = this.meta_folder?.real_dir || this.meta_folder?.dir
                || (this.real_dir && this.type ? `${this.real_dir}/${this.type}` : '');
            if (metaDir) {
                const fs = await import('node:fs');
                const path = await import('node:path');
                const taskRoot = path.join(metaDir, 'task');
                if (fs.existsSync(taskRoot)) {
                    const walkTasks = (dir, depth = 0) => {
                        if (depth > 3)
                            return;
                        for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
                            if (ent.isDirectory())
                                walkTasks(path.join(dir, ent.name), depth + 1);
                            else if (ent.isFile() && ent.name.endsWith('.task'))
                                tasks++;
                        }
                    };
                    walkTasks(taskRoot, 0);
                }
            }
        }
        catch { /* ignore */ }
        const parts = [];
        if (roles > 0)
            parts.push(`${roles} ${roles === 1 ? 'роль' : roles < 5 ? 'роли' : 'ролей'}`);
        if (tasks > 0)
            parts.push(`${tasks} ${tasks === 1 ? 'задача' : tasks < 5 ? 'задачи' : 'задач'}`);
        return parts.join(' · ') || 'Нет ролей и задач';
    },
    METADATA: {
        STATIC: [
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
