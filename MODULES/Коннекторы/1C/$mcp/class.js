/**
 * 1С:Предприятие (MCP / OData) — /MODULES/Коннекторы/1C.
 *
 * Работает поверх открытого Node.js MCP-сервера `1c-odata-mcp` через адаптер
 * `sources/modules/mcp-1c/server.js`.
 *
 * 3 обязательных поля подключения (хранятся в `#secret/1c.json`):
 *   - `url`      — URL базы 1С (в т.ч. ссылка веб-клиента вида `https://s12.oooblako.ru/east_bp/ru_RU/`)
 *   - `login`    — логин пользователя 1С (OData)
 *   - `password` — пароль пользователя 1С
 */
export default {
    icon: 'carbon:data-share',
    label: '1С:Предприятие (MCP OData)',
    description: 'Подключение к облачной или локальной 1С (Бухгалтерия 3.0, УТ 11, УНФ, ERP) через MCP OData по URL, логину и паролю.',
    capabilities: ['1c', 'erp', 'odata', 'accounting'],
    enabled: true,

    connection: {
        secretFile: '1c.json',
        title: 'Подключение к базе 1С (облачной или локальной)',
        note: 'Укажите URL вашей базы 1С (можно прямо из адресной строки браузера, например https://s12.oooblako.ru/east_bp/ru_RU/), логин и пароль пользователя 1С с правом «Удалённый доступ (OData)».',
        fields: [
            {
                id: 'url',
                alias: 'baseUrl',
                label: 'URL базы 1С',
                type: 'url',
                required: true,
                placeholder: 'https://s12.oooblako.ru/east_bp/ru_RU/',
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
                type: 'text',
                required: true,
                placeholder: 'odata.user',
            },
            {
                id: 'password',
                label: 'Пароль',
                type: 'password',
                required: true,
                placeholder: 'Пароль пользователя 1С',
            },
        ],
        async test(sec) {
            const { pathToFileURL } = await import('node:url');
            const pathMod = await import('node:path');
            const mod = await import(pathToFileURL(pathMod.join(process.cwd(), 'sources/modules/mcp-1c/server.js')).href);
            return mod.test1COdataConnection({
                url: sec?.url || sec?.baseUrl,
                login: sec?.login || sec?.user || sec?.username,
                password: sec?.password,
            });
        },
    },

    mcp: {
        command: 'node',
        args: ['sources/modules/mcp-1c/server.js'],
        env: {
            ONEC_URL: 'secret?:1c.json#url',
            ONEC_LOGIN: 'secret?:1c.json#login',
            ONEC_PASSWORD: 'secret?:1c.json#password',
        },
    },
};
