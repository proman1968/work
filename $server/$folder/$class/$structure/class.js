export default {
    abstract: true,
    isStructure: true,
    allowConsultant: false,
    mainTreeChildren: ['$department'],
    allowTypes: '$department',
    ACCESS: {
        sql_databases: 'admin',
        sql_schema: 'admin',
        sql_rows: 'admin',
        sql_update_row: 'admin',
        sql_insert_row: 'admin',
        sql_delete_row: 'admin',
        delete_log_entry: 'write',
        ai_layers: 'read',
        skills_catalog: 'read',
        skill_install: 'write',
        skill_remove: 'write',
    },

    async delete_log_entry(params = {}) {
        const { pathToFileURL } = await import('node:url');
        const path = await import('node:path');
        const LOGS = await import(pathToFileURL(path.join(process.cwd(), 'sources/server/logs.js')).href);
        return LOGS.deleteLogEntry(this, params);
    },

    async _sqlInspector() {
        const { pathToFileURL } = await import('node:url');
        const path = await import('node:path');
        return import(pathToFileURL(path.join(process.cwd(), 'sources/data/sql-inspector.js')).href);
    },

    async sql_databases(params = {}) {
        const mod = await this._sqlInspector();
        return mod.listSqlDatabases(this, params);
    },

    async sql_schema(params = {}) {
        const mod = await this._sqlInspector();
        return mod.getSqlSchema(this, params);
    },

    async sql_rows(params = {}) {
        const mod = await this._sqlInspector();
        return mod.querySqlRows(this, params);
    },

    async sql_update_row(params = {}) {
        const mod = await this._sqlInspector();
        return mod.updateSqlRow(this, params);
    },

    async sql_insert_row(params = {}) {
        const mod = await this._sqlInspector();
        return mod.insertSqlRow(this, params);
    },

    async sql_delete_row(params = {}) {
        const mod = await this._sqlInspector();
        return mod.deleteSqlRows(this, params);
    },

    /**
     * Создать папки ящиков после сохранения секрета email.
     * Вызывается из UI (form/email), не из ядра save_secret.
     */
    async ensure_mailbox_folders(params = {}) {
        let data = params.post;
        if (typeof data === 'string')
            data = JSON.parse(data);
        const mailboxes = data?.mailboxes || data || {};
        const { pathToFileURL } = await import('node:url');
        const path = await import('node:path');
        const { ensureMailboxFolders } = await import(pathToFileURL(path.join(process.cwd(), '$server/$folder/lib/email/settings.js')).href);
        await ensureMailboxFolders(this, mailboxes);
    },

    /** Слои папки ai/ текущего узла по цепочке ~ (от базового слоя к локальному). */
    async ai_layers(params = {}) {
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

    /** Установить внешний навык (SKILL.md) в ai/skills/ текущей структуры. */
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

    get status() {
        return this.supervisors?.then(async supervisors => {
            let status = '';
            if (supervisors.length)
                status += '<b>' + supervisors[0]?.label + '</b>';

            let members = await this.members;
            if (members.length) {
                status += '<br>Users: <b>' + members.length + '</b> [' + members.map(u => u.label).join(', ') + ']';
            }
            return this.status = status;
        });
    }
}
