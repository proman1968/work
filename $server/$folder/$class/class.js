export default {
    workspaceGroup: { key: 'other', label: 'Прочее', color: '#64748b', order: 50 },
    disabled: false,
    allowCheck: false,
    iconSize: 'small',
    treeOrder: 10,
    METADATA: {
        STATIC: [
            { id: 'label', label: 'Название', type: 'string', required: true },
        ],
    },
    ACCESS: {
        diagnose: 'read',
        ai_layers: 'read',
        skills_catalog: 'read',
        skill_install: 'write',
        skill_remove: 'write',
    },

    /**
     * Единый наследуемый контракт диагностики узла: возвращает структурированные находки
     * `{ ok, path, findings: [{ code, kind, severity, message, path?, fix? }] }`.
     * Потомки переопределяют метод для системных или прикладных проверок.
     */
    async diagnose() {
        return { ok: true, path: this.path || '/', findings: [] };
    },

    /** Слои папки ai/ текущего узла по цепочке ~ (от базового слоя к локальному). */
    async ai_layers() {
        const { pathToFileURL } = await import('node:url');
        const path = await import('node:path');
        const res = await import(pathToFileURL(path.join(process.cwd(), 'sources/modules/agent/resources.js')).href);
        const layers = await res.aiLayers(this);
        const ownMetaPath = (this.meta_folder?.path || '') + '/ai';
        return layers.map(l => ({
            path: l.dir?.path || '',
            scope: l.scope || '/',
            isOwn: Boolean(ownMetaPath && l.dir?.path === ownMetaPath),
        })).filter(l => l.path);
    },

    /** Каталог навыков ИИ (ai/skills/) текущего слоя и хост-системы. */
    async skills_catalog(params = {}) {
        const ext = await WORK_EXTENSIONS();
        const place = params.place || this.path || '/';
        const data = await ext.listSkillsCatalog(place);
        return {
            skills: data.installed,
            hostSkills: data.hostSkills,
        };
    },

    /** Установить внешний навык (<id>/SKILL.md) в ai/skills/ текущего узла. */
    async skill_install(params = {}) {
        const ext = await WORK_EXTENSIONS();
        let post = params.post ?? params.body ?? params.data;
        if (typeof post === 'string' && post.trim()) {
            try { post = JSON.parse(post); } catch { /* keep as string */ }
        }
        const payload = (post && typeof post === 'object' && !Array.isArray(post)) ? { ...params, ...post } : params;
        if (!payload.targetPath && !payload.scope)
            payload.targetPath = this.path || '/';
        return ext.installExternalSkill(payload, { session: params.session });
    },

    /** Удалить установленный навык из ai/skills/ слоя. */
    async skill_remove(params = {}) {
        const ext = await WORK_EXTENSIONS();
        let post = params.post ?? params.body ?? params.data;
        if (typeof post === 'string' && post.trim()) {
            try { post = JSON.parse(post); } catch { /* keep as string */ }
        }
        const payload = (post && typeof post === 'object' && !Array.isArray(post)) ? { ...params, ...post } : params;
        return ext.removeInstalledSkill(payload, { session: params.session });
    },

    /**
     * Мета встроенной роли: внешний вид. Поведение единственной встроенной роли
     * (BOSS) — в коде (sources/server/access/policy.js), данными
     * меняется только отображение. Прикладные роли — узлы дерева `$role`.
     */
    ROLES: {
        BOSS: { label: 'Руководитель', icon: 'fontawesome:s-user-tie', color: 'indigo' },
    }
}
