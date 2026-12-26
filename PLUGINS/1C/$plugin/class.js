/**
 * 1С:Предприятие (MCP / OData) — /PLUGINS/1C.
 *
 * Работает поверх открытого Node.js MCP-сервера `1c-odata-mcp` через собственный
 * адаптер плагина `lib/mcp-server.js`.
 *
 * 3 обязательных поля подключения (описаны в `METADATA.STATIC` как `isSecret: true`,
 * значения хранятся в `#system/class.js`):
 *   - `url`      — URL базы 1С (в т.ч. ссылка веб-клиента вида `https://1c.example.com/base/ru_RU/`)
 *   - `login`    — логин пользователя 1С (OData)
 *   - `password` — пароль пользователя 1С
 */
export default {
    excludeFromDistro: true,
    version: 0,
    category: "Коннекторы",
    mcp: true,
    icon: 'carbon:data-share',
    label: '1С:Предприятие (MCP OData)',
    description: 'Подключение к облачной или локальной 1С (Бухгалтерия 3.0, УТ 11, УНФ, ERP) через MCP OData по URL, логину и паролю.',
    capabilities: ['1c', 'erp', 'odata', 'accounting'],
    // Спящая библиотека: прикладной коннектор включается в проекте копией с ancestor (disabled: false)
    disabled: true,

    METADATA: {
        STATIC: [
            {
                id: 'url',
                alias: 'baseUrl',
                label: 'URL базы 1С',
                type: 'Url',
                required: true,
                isSecret: true,
                secret: '1c.json#url',
                placeholder: 'https://1c.example.com/base/ru_RU/',
                hint: 'При сохранении адрес веб-клиента автоматически приводится к /odata/standard.odata/.',
                normalize: (v) => {
                    let s = String(v || '').trim().split('#')[0].split('?')[0].trim();
                    s = s.replace(/\/(?:ru_RU|en_US|uk_UA|kk_KZ|be_BY)\/?$/i, '').replace(/\/+$/, '');
                    if (s && !/\/odata\/standard\.odata$/i.test(s))
                        s += '/odata/standard.odata';
                    return s ? s + '/' : '';
                },
            },
            {
                id: 'login',
                alias: 'user',
                label: 'Логин',
                type: 'String',
                required: true,
                isSecret: true,
                secret: '1c.json#login',
                placeholder: 'odata.user',
            },
            {
                id: 'password',
                label: 'Пароль',
                type: 'Password',
                required: true,
                isSecret: true,
                secret: '1c.json#password',
                placeholder: 'Пароль пользователя 1С',
            },
        ],
    },

    ACCESS: {
        test_connection: 'admin',
    },

    /** Проверить подключение к базе 1С (OData + MCP tools/list). */
    async test_connection(params = {}) {
        if (typeof this.assertAccess === 'function')
            await this.assertAccess(params, this.constructor.ACCESS_LEVEL?.BOSS);
        const { pathToFileURL } = await import('node:url');
        const pathMod = await import('node:path');
        let sec = {};
        try {
            sec = {
                url: await this.read_static_secret({ ...params, field: 'url' }),
                login: await this.read_static_secret({ ...params, field: 'login' }),
                password: await this.read_static_secret({ ...params, field: 'password' }),
            };
        }
        catch { sec = {}; }
        const rawMcp = await this.get_item('~/lib/mcp-server.js');
        const mcpFile = Array.isArray(rawMcp) ? rawMcp.at(-1) : rawMcp;
        if (!mcpFile?.real_dir)
            throw new Error('Файл ~/lib/mcp-server.js не найден');
        // $file.real_dir — путь к самому файлу, а не к папке: join с id задваивал имя (mcp-server.js/mcp-server.js).
        const mcpAbs = pathMod.resolve(String(mcpFile.real_dir));
        const mcpPath = pathMod.extname(mcpAbs) ? mcpAbs : pathMod.join(mcpAbs, mcpFile.id || 'mcp-server.js');
        const mod = await import(pathToFileURL(mcpPath).href);
        const testRes = await mod.test1COdataConnection({
            url: sec?.url || sec?.baseUrl,
            login: sec?.login || sec?.user || sec?.username,
            password: sec?.password,
        }).catch(e => ({ ok: false, error: String(e?.message || e) }));
        try {
            const stMod = await import(pathToFileURL(pathMod.join(process.cwd(), 'sources/server/class/module-status.js')).href);
            stMod.reportModuleConnect(this.path, Boolean(testRes?.ok), testRes?.error || '');
        }
        catch { /* ignore */ }
        if (!testRes?.ok)
            return testRes;
        if (typeof this.mcp_inspect === 'function')
            return this.mcp_inspect(params);
        return testRes;
    },
};
