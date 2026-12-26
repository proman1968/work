/**
 * MCP-адаптер для 1С:Предприятие (OData) на базе `1c-odata-mcp`.
 *
 * Принимает 3 обязательных параметра подключения (из #system/class.js через mcpEnv):
 *   - ONEC_URL      — адрес базы (принимает как корень OData, так и URL веб-клиента вроде https://1c.example.com/base/ru_RU/)
 *   - ONEC_LOGIN    — логин пользователя 1С (OData)
 *   - ONEC_PASSWORD — пароль пользователя 1С
 *
 * При незаполненных полях не падает: отдаёт один статус-инструмент `1c_status` с подсказкой настройки.
 */
import fs from 'node:fs';
import path from 'node:path';
import https from 'node:https';
import tls from 'node:tls';
import { pathToFileURL } from 'node:url';
import { startMcpStdioServer } from '../../../../sources/modules/mcp/stdio.js';

/**
 * Нормализовать адрес базы 1С (облачной, веб-клиентской или локальной) к корню OData `/odata/standard.odata/`.
 * Пример: `https://1c.example.com/base/ru_RU/` -> `https://1c.example.com/base/odata/standard.odata/`.
 */
export function normalize1COdataUrl(rawUrl) {
    let s = String(rawUrl || '').trim();
    if (!s)
        return '';
    s = s.split('#')[0].split('?')[0].trim();
    // Суффиксы веб-клиента 1С (ru_RU, en_US и т.п.) и стандартные хвосты /hs/... при случайном копировании из браузера
    s = s.replace(/\/(?:ru_RU|en_US|uk_UA|kk_KZ|be_BY|az_AZ|hy_AM|ka_GE|ky_KG|uz_UZ)\/?$/i, '');
    s = s.replace(/\/+$/, '');
    if (!/\/odata\/standard\.odata$/i.test(s))
        s += '/odata/standard.odata';
    return s + '/';
}

/** Прямая проверка доступности OData-публикации 1С (используется в карточке настройки модуля в UI). */
export async function test1COdataConnection({ url, login, password }) {
    const baseUrl = normalize1COdataUrl(url);
    if (!baseUrl)
        return { ok: false, error: 'Не указан URL базы 1С.' };
    if (!String(login || '').trim() || !String(password ?? ''))
        return { ok: false, error: 'Укажите логин и пароль пользователя 1С (OData).' };

    const target = baseUrl + '?$format=json';
    const auth = 'Basic ' + Buffer.from(`${String(login).trim()}:${String(password)}`, 'utf8').toString('base64');
    const caPath = path.resolve(import.meta.dirname, '../../../../sources/host/certs/russian_trusted_root_ca.pem');
    const ca = fs.existsSync(caPath) ? [...tls.rootCertificates, fs.readFileSync(caPath, 'utf-8')] : undefined;

    try {
        const res = await new Promise((resolve, reject) => {
            const u = new URL(target);
            if (u.protocol === 'https:') {
                const req = https.request(u, {
                    method: 'GET',
                    headers: { Accept: 'application/json', Authorization: auth },
                    ca,
                    timeout: 15000,
                }, r => {
                    const chunks = [];
                    r.on('data', c => chunks.push(c));
                    r.on('end', () => resolve({ status: r.statusCode || 0, body: Buffer.concat(chunks).toString('utf-8') }));
                });
                req.on('error', reject);
                req.on('timeout', () => req.destroy(new Error('Таймаут подключения к 1С (15 с)')));
                req.end();
                return;
            }
            fetch(target, {
                headers: { Accept: 'application/json', Authorization: auth },
                signal: AbortSignal.timeout(15000),
            }).then(async r => resolve({ status: r.status, body: await r.text() })).catch(reject);
        });

        if (res.status === 401 || res.status === 403)
            return { ok: false, status: res.status, baseUrl, error: `Ошибка авторизации 1С (HTTP ${res.status}): проверьте логин, пароль и права «Удалённый доступ (OData)» у пользователя.` };
        if (res.status === 404)
            return { ok: false, status: res.status, baseUrl, error: `Точка OData не найдена (HTTP 404 по адресу ${baseUrl}). Убедитесь, что в облачной 1С / панели хостинга включена публикация стандартного интерфейса OData.` };
        if (res.status < 200 || res.status >= 300)
            return { ok: false, status: res.status, baseUrl, error: `Сервер 1С вернул HTTP ${res.status}: ${String(res.body || '').slice(0, 200)}` };

        let collections = 0;
        try {
            const json = JSON.parse(res.body);
            if (Array.isArray(json?.value))
                collections = json.value.length;
        }
        catch { /* XML Atom или иной ответ 200 */ }

        return {
            ok: true,
            status: res.status,
            baseUrl,
            collections,
            message: collections
                ? `Подключение к 1С OData успешно (${baseUrl}). Доступно коллекций: ${collections}.`
                : `Подключение к 1С OData успешно (${baseUrl}).`,
        };
    }
    catch (e) {
        return { ok: false, baseUrl, error: `Не удалось подключиться к 1С (${baseUrl}): ${String(e?.message || e)}` };
    }
}

async function main() {
    const rawUrl = String(process.env.ONEC_URL || process.env.ODATA_BASE_URL || '').trim();
    const login = String(process.env.ONEC_LOGIN || process.env.ODATA_USERNAME || '').trim();
    const password = String(process.env.ONEC_PASSWORD ?? process.env.ODATA_PASSWORD ?? '');
    const normalizedUrl = normalize1COdataUrl(rawUrl);

    if (!normalizedUrl || !login || !password) {
        startMcpStdioServer({
            name: 'work-1c-odata',
            version: '1.0.0',
            tools: [{
                name: '1c_status',
                description: 'Проверить статус настройки коннектора 1С:Предприятие (OData).',
                inputSchema: { type: 'object', properties: {} },
                async handler() {
                    return {
                        configured: false,
                        missing: [
                            ...(!normalizedUrl ? ['url (URL базы 1С)'] : []),
                            ...(!login ? ['login (Логин)'] : []),
                            ...(!password ? ['password (Пароль)'] : []),
                        ],
                        hint: 'Откройте карточку коннектора 1С в разделе «Модули → Коннекторы» и заполните 3 обязательных поля: URL базы 1С (например https://1c.example.com/base/ru_RU/), Логин и Пароль.',
                    };
                },
            }],
        });
        return;
    }

    const caPath = path.resolve(import.meta.dirname, '../../../../sources/host/certs/russian_trusted_root_ca.pem');
    if (!process.env.NODE_EXTRA_CA_CERTS && fs.existsSync(caPath))
        process.env.NODE_EXTRA_CA_CERTS = caPath;

    process.env.ODATA_BASE_URL = normalizedUrl;
    process.env.ODATA_USERNAME = login;
    process.env.ODATA_PASSWORD = password;
    if (!process.env.TOOLS_PROFILE && !process.env.TOOLS_ALLOW)
        process.env.TOOLS_PROFILE = process.env.ONEC_TOOLS_PROFILE || 'read';
    process.env.LOG_LEVEL = 'fatal';
    process.env.MCP_LOG_STDERR = '1';

    await import('1c-odata-mcp/dist/serve.js');
}

const isEntry = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isEntry) {
    main().catch(e => {
        process.stderr.write('[work-1c-mcp] ' + String(e?.stack || e) + '\n');
        process.exit(1);
    });
}
