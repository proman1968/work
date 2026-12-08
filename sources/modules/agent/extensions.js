/**
 * Управление внешними расширениями ИИ WORK (`sources/modules/agent/extensions.js`):
 *  1. Внешние навыки (`Skills`):
 *     - поддержка папочного стандарта `<id>/SKILL.md` (OpenCode / Claude Code / AgentSkills.io) и плоского `<id>.md`;
 *     - автообнаружение локально установленных на хосте навыков (`~/.config/opencode/skills`, `~/.claude/skills`, `~/.agents/skills`);
 *     - импорт навыков в 1 клик с хоста, по URL / GitHub-ссылке или из текста `SKILL.md`;
 *     - явная активация навыков по упоминанию `@<skill-id>` в чате / задаче / Консультанте.
 *  2. MCP-серверы и коннекторы в `/MODULES`:
 *     - каталог установленных MCP-серверов и коннекторов `/MODULES`;
 *     - установка из стандартного JSON (`{ "mcpServers": { ... } }` / `{ "mcp": { ... } }`), из пресетов или формы;
 *     - живая проверка `mcp_list_tools`, включение/выключение и удаление MCP-серверов.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parseFrontmatter, stringifyFrontmatter } from './util.js';
import { isAdmin } from './system.js';
import { resetServiceRegistry } from './tools/services.js';
import { ENGINE_AI, loadDocs } from './resources.js';

export const SKILL_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
const SECRET_KEY_NAME = /(key|token|secret|auth|password|bearer|credential)/i;
const MODULE_META = '$module';

/** Пресеты популярных MCP-серверов для быстрой установки в /MODULES (с фокусом на РФ и локальную инфраструктуру). */
export const MCP_PRESETS = [
    {
        id: '1c-mcp',
        label: '1С:Предприятие MCP (OData)',
        description: 'Подключение облачной или локальной базы 1С:Предприятие 8.3 (Бухгалтерия 3.0, УТ 11, УНФ, ERP) через OData-MCP по URL, логину и паролю',
        icon: 'carbon:data-share',
        transport: 'stdio',
        mcp: {
            command: 'node',
            args: ['sources/modules/mcp-1c/server.js'],
            env: {
                ONEC_URL: 'secret?:1c.json#url',
                ONEC_LOGIN: 'secret?:1c.json#login',
                ONEC_PASSWORD: 'secret?:1c.json#password',
            },
        },
    },
    {
        id: 'yandex-tracker',
        label: 'Яндекс.Трекер / Yandex Cloud MCP',
        description: 'Управление задачами, очередями и спринтами в Яндекс.Трекере и ресурсами Yandex Cloud',
        icon: 'carbon:task-complete',
        transport: 'http',
        mcp: {
            url: 'https://mcp.cloud.yandex.net/tracker/mcp',
            headers: {
                Authorization: 'secret:yandex_oauth_token',
                'X-Org-ID': 'secret:yandex_org_id',
            },
        },
    },
    {
        id: 'gitverse',
        label: 'GitVerse / GitFlic MCP (РФ)',
        description: 'Работа с российскими хостингами Git-репозиториев, запросами на слияние и задачами (GitVerse Сбер / GitFlic)',
        icon: 'carbon:branch',
        transport: 'http',
        mcp: {
            url: 'https://api.gitverse.ru/mcp',
            headers: { Authorization: 'secret:gitverse_token' },
        },
    },
    {
        id: 'diadoc-edo',
        label: 'Контур.Диадок / СБИС (ЭДО MCP)',
        description: 'Проверка статуса УПД, актов, счетов-фактур и формализованных документов ЭДО',
        icon: 'carbon:document-signed',
        transport: 'http',
        mcp: {
            url: 'http://localhost:8091/mcp/diadoc',
            headers: { Authorization: 'secret:diadoc_token' },
        },
    },
    {
        id: 'Marketplaces/Ozon',
        label: 'Ozon Seller MCP',
        description: 'Товары, остатки, цены, заказы FBS/FBO, аналитика и финансы Ozon Seller API',
        icon: 'carbon:shopping-bag',
        transport: 'stdio',
        mcp: {
            command: 'node',
            args: ['sources/modules/mcp-marketplaces/ozon.js'],
            env: {
                OZON_CLIENT_ID: 'secret?:ozon_client_id',
                OZON_API_KEY: 'secret?:ozon_api_key',
            },
        },
    },
    {
        id: 'Marketplaces/Wildberries',
        label: 'Wildberries Seller MCP',
        description: 'Карточки товаров, цены, склады, остатки FBS, заказы и статистика продаж Wildberries',
        icon: 'carbon:store',
        transport: 'stdio',
        mcp: {
            command: 'node',
            args: ['sources/modules/mcp-marketplaces/wildberries.js'],
            env: {
                WB_API_TOKEN: 'secret?:wb_api_token',
            },
        },
    },
    {
        id: 'Marketplaces/YandexMarket',
        label: 'Яндекс Маркет MCP',
        description: 'Кампании, товары/офферы, остатки, цены, заказы и отчёты Yandex Market Partner API',
        icon: 'carbon:shopping-catalog',
        transport: 'stdio',
        mcp: {
            command: 'node',
            args: ['sources/modules/mcp-marketplaces/yandex-market.js'],
            env: {
                YANDEX_MARKET_API_KEY: 'secret?:yandex_market_api_key',
                YANDEX_MARKET_CAMPAIGN_ID: 'secret?:yandex_market_campaign_id',
            },
        },
    },
    {
        id: 'postgres',
        label: 'PostgreSQL / PostgresPro MCP',
        description: 'Инспекция схемы и безопасные SQL-запросы к корпоративным БД PostgreSQL и PostgresPro',
        icon: 'carbon:data-base',
        transport: 'stdio',
        mcp: {
            command: 'npx',
            args: ['-y', '@modelcontextprotocol/server-postgres', 'postgresql://localhost/mydb'],
        },
    },
    {
        id: 'filesystem',
        label: 'Filesystem MCP (Локальные файлы)',
        description: 'Доступ к разрешённым локальным каталогам через официальный @modelcontextprotocol/server-filesystem',
        icon: 'carbon:folder-details',
        transport: 'stdio',
        mcp: {
            command: 'npx',
            args: ['-y', '@modelcontextprotocol/server-filesystem', '.'],
        },
    },
    {
        id: 'playwright',
        label: 'Playwright Browser MCP (Браузер)',
        description: 'Управление браузером, снапшоты DOM и автоматизация веб-интерфейсов (@playwright/mcp)',
        icon: 'carbon:application-web',
        transport: 'stdio',
        mcp: {
            command: 'npx',
            args: ['-y', '@playwright/mcp@latest'],
        },
    },
    {
        id: 'git',
        label: 'Git MCP (Репозиторий)',
        description: 'Чтение истории, веток, diff и коммитов локального репозитория через mcp-server-git',
        icon: 'carbon:branch',
        transport: 'stdio',
        mcp: {
            command: 'uvx',
            args: ['mcp-server-git', '--repository', '.'],
        },
    },
    {
        id: 'memory',
        label: 'Knowledge Graph Memory',
        description: 'Графовая долговременная память сущностей и связей (@modelcontextprotocol/server-memory)',
        icon: 'carbon:network-4',
        transport: 'stdio',
        mcp: {
            command: 'npx',
            args: ['-y', '@modelcontextprotocol/server-memory'],
        },
    },
    {
        id: 'fetch',
        label: 'Fetch MCP',
        description: 'Загрузка веб-страниц и конвертация HTML в Markdown для ИИ-агентов',
        icon: 'carbon:earth',
        transport: 'stdio',
        mcp: {
            command: 'uvx',
            args: ['mcp-server-fetch'],
        },
    },
    {
        id: 'github',
        label: 'GitHub MCP',
        description: 'Работа с репозиториями, Issues, Pull Requests и кодом на GitHub (токен через secret:github_token)',
        icon: 'carbon:logo-github',
        transport: 'stdio',
        mcp: {
            command: 'npx',
            args: ['-y', '@modelcontextprotocol/server-github'],
            env: { GITHUB_PERSONAL_ACCESS_TOKEN: 'secret:github_token' },
        },
    },
    {
        id: 'remote-http',
        label: 'Remote HTTP MCP',
        description: 'Подключение любого внешнего MCP-сервера по протоколу Streamable HTTP / SSE',
        icon: 'carbon:cloud-service-management',
        transport: 'http',
        mcp: {
            url: 'https://example.com/mcp',
            headers: { Authorization: 'secret:mcp_token' },
        },
    },
];

/** Каталоги на компьютере пользователя, где живут навыки OpenCode / Claude / AgentSkills. */
export function getHostSkillRoots() {
    const home = os.homedir();
    const roots = [
        { source: 'opencode', label: 'OpenCode', dir: path.join(home, '.config', 'opencode', 'skills') },
        { source: 'opencode', label: 'OpenCode', dir: path.join(home, '.opencode', 'skills') },
        { source: 'claude', label: 'Claude Code', dir: path.join(home, '.claude', 'skills') },
        { source: 'agents', label: 'AgentSkills', dir: path.join(home, '.agents', 'skills') },
    ];
    if (process.env.APPDATA) {
        roots.push({ source: 'opencode', label: 'OpenCode', dir: path.join(process.env.APPDATA, 'opencode', 'skills') });
    }
    const seen = new Set();
    return roots.filter(r => {
        const norm = path.resolve(r.dir).toLowerCase();
        if (seen.has(norm))
            return false;
        seen.add(norm);
        return fs.existsSync(r.dir);
    });
}

/** Прочитать навык из папки `<dir>/<id>/SKILL.md` или файла `<dir>/<id>.md`. */
export function readSkillFromDiskEntry(parentDir, entry) {
    const fullPath = path.join(parentDir, entry.name);
    if (entry.isDirectory()) {
        if (!SKILL_ID_RE.test(entry.name))
            return null;
        const skillFile = ['SKILL.md', 'skill.md', entry.name + '.md']
            .map(f => path.join(fullPath, f))
            .find(p => fs.existsSync(p));
        if (!skillFile)
            return null;
        const raw = fs.readFileSync(skillFile, 'utf-8');
        const { meta, body } = parseFrontmatter(raw);
        const id = String(meta.name || entry.name).trim();
        const extraFiles = [];
        try {
            for (const sub of fs.readdirSync(fullPath)) {
                if (sub.toLowerCase() !== 'skill.md')
                    extraFiles.push(sub);
            }
        }
        catch { /* ignore */ }
        return {
            id,
            name: id,
            description: String(meta.description || '').trim(),
            meta,
            body: String(body || '').trim(),
            raw,
            isFolder: true,
            dirPath: fullPath,
            filePath: skillFile,
            extraFiles,
        };
    }
    if (entry.isFile() && /\.md$/i.test(entry.name) && !/^readme\.md$/i.test(entry.name)) {
        const baseId = entry.name.replace(/\.md$/i, '');
        if (!SKILL_ID_RE.test(baseId))
            return null;
        const raw = fs.readFileSync(fullPath, 'utf-8');
        const { meta, body } = parseFrontmatter(raw);
        const id = String(meta.name || baseId).trim();
        return {
            id,
            name: id,
            description: String(meta.description || '').trim(),
            meta,
            body: String(body || '').trim(),
            raw,
            isFolder: false,
            dirPath: parentDir,
            filePath: fullPath,
            extraFiles: [],
        };
    }
    return null;
}

/** Обнаружить все навыки, установленные на хосте в OpenCode / Claude Code. */
export function discoverHostSkills() {
    const found = [];
    const seenIds = new Set();
    for (const root of getHostSkillRoots()) {
        let entries = [];
        try {
            entries = fs.readdirSync(root.dir, { withFileTypes: true });
        }
        catch { continue; }
        for (const entry of entries) {
            try {
                const parsed = readSkillFromDiskEntry(root.dir, entry);
                if (!parsed || !parsed.body || seenIds.has(parsed.id))
                    continue;
                seenIds.add(parsed.id);
                found.push({
                    id: parsed.id,
                    name: parsed.name,
                    description: parsed.description || 'Внешний навык из ' + root.label,
                    source: root.source,
                    sourceLabel: root.label,
                    isFolder: parsed.isFolder,
                    hostDir: parsed.dirPath,
                    filePath: parsed.filePath,
                    extraFiles: parsed.extraFiles,
                    preview: parsed.body.slice(0, 300),
                });
            }
            catch { /* ignore broken skill */ }
        }
    }
    return found;
}

/** Определить дисковую папку `ai/skills` для `scope` ('global' или WORK-путь класса). */
export async function resolveSkillsTargetDir(scope = 'global', place = null) {
    const clean = String(scope || 'global').trim();
    if (!clean || clean === 'global' || clean === 'engine' || clean === ENGINE_AI) {
        const dir = path.join(process.cwd(), '$server', '$folder', '$class', 'ai', 'skills');
        const classPath = ENGINE_AI.slice(0, -'/ai'.length);
        return {
            dir,
            scope: 'global',
            workPath: ENGINE_AI + '/skills',
            folderItem: await globalThis.WORK?.get_item?.(ENGINE_AI).catch(() => null),
            classItem: await globalThis.WORK?.get_item?.(classPath).catch(() => null),
        };
    }
    const targetCls = (clean === 'place' && place)
        ? place
        : await globalThis.WORK?.get_item?.(clean).catch(() => null);
    const meta = await targetCls?.meta_folder;
    if (!meta?.dir)
        throw new Error('skills: целевой класс не найден или не имеет метапапки: ' + clean);
    return {
        dir: path.join(meta.dir, 'ai', 'skills'),
        scope: targetCls.path,
        workPath: meta.path + '/ai/skills',
        folderItem: meta,
        classItem: targetCls,
    };
}

/** Сбросить кэш папки `ai/skills` в живом дереве WORK. */
async function resetSkillsTree(target) {
    try {
        globalThis.WORK?.reset?.(undefined, { localOnly: true });
        target?.classItem?.reset?.(undefined, { localOnly: true });
        target?.classItem?.meta_folder?.reset?.(undefined, { localOnly: true });
        target?.folderItem?.reset?.(undefined, { localOnly: true });
        const aiFolder = await globalThis.WORK?.get_item?.(ENGINE_AI).catch(() => null);
        aiFolder?.reset?.(undefined, { localOnly: true });
        const skillsFolder = await globalThis.WORK?.get_item?.(target.workPath).catch(() => null);
        skillsFolder?.reset?.(undefined, { localOnly: true });
    }
    catch { /* ignore */ }
}

/** Рекурсивное копирование директории навыка (включая scripts/, references/, SKILL.md). */
async function copyDirRecursive(srcDir, destDir) {
    await fsp.mkdir(destDir, { recursive: true });
    const entries = await fsp.readdir(srcDir, { withFileTypes: true });
    for (const entry of entries) {
        if (entry.name === '.git' || entry.name === 'node_modules')
            continue;
        const s = path.join(srcDir, entry.name);
        const d = path.join(destDir, entry.name);
        if (entry.isDirectory())
            await copyDirRecursive(s, d);
        else if (entry.isFile())
            await fsp.copyFile(s, d);
    }
}

/** Преобразовать GitHub-ссылку на файл или папку навыка в прямую raw-ссылку на SKILL.md. */
export function normalizeSkillUrl(rawUrl) {
    const u = String(rawUrl || '').trim();
    if (!/^https?:\/\//i.test(u))
        throw new Error('Укажите корректный HTTP/HTTPS URL навыка');
    // https://github.com/<owner>/<repo>/blob/<branch>/<path>
    const blobMatch = /^https?:\/\/github\.com\/([^/]+)\/([^/]+)\/blob\/([^/]+)\/(.+)$/i.exec(u);
    if (blobMatch)
        return `https://raw.githubusercontent.com/${blobMatch[1]}/${blobMatch[2]}/${blobMatch[3]}/${blobMatch[4]}`;
    // https://github.com/<owner>/<repo>/tree/<branch>/<path>
    const treeMatch = /^https?:\/\/github\.com\/([^/]+)\/([^/]+)\/tree\/([^/]+)\/(.+?)\/?$/i.exec(u);
    if (treeMatch) {
        const subPath = treeMatch[4].replace(/\/+$/, '');
        return /\.md$/i.test(subPath)
            ? `https://raw.githubusercontent.com/${treeMatch[1]}/${treeMatch[2]}/${treeMatch[3]}/${subPath}`
            : `https://raw.githubusercontent.com/${treeMatch[1]}/${treeMatch[2]}/${treeMatch[3]}/${subPath}/SKILL.md`;
    }
    return u;
}

/**
 * Установить внешний навык в WORK:
 *  - `sourceType: 'host'` (`hostId` — например `'grill-me'` из `~/.config/opencode/skills`)
 *  - `sourceType: 'url'` (`url` — ссылка на `SKILL.md` или папку на GitHub)
 *  - `sourceType: 'content'` (`id`, `description`, `content` — текст Markdown / `SKILL.md`)
 */
export async function installExternalSkill(params = {}, ctx = {}) {
    if (ctx?.session && !(await isAdmin(ctx.session)))
        throw new Error('Доступ запрещён: устанавливать навыки может только руководитель (BOSS)');

    const scope = params.scope || 'global';
    const target = await resolveSkillsTargetDir(scope, params.place || ctx?.env?.place);
    await fsp.mkdir(target.dir, { recursive: true });

    const sourceType = String(params.sourceType || (params.hostId ? 'host' : (params.url ? 'url' : 'content'))).toLowerCase();

    if (sourceType === 'host') {
        const hostId = String(params.hostId || params.id || '').trim();
        const hostSkills = discoverHostSkills();
        const hit = hostSkills.find(s => s.id.toLowerCase() === hostId.toLowerCase());
        if (!hit)
            throw new Error(`Навык «${hostId}» не найден в локальных каталогах OpenCode / Claude`);
        if (!SKILL_ID_RE.test(hit.id))
            throw new Error('Некорректный идентификатор навыка: ' + hit.id);

        const destFolder = path.join(target.dir, hit.id);
        await fsp.rm(destFolder, { recursive: true, force: true }).catch(() => {});
        if (hit.isFolder) {
            await copyDirRecursive(hit.hostDir, destFolder);
        }
        else {
            await fsp.mkdir(destFolder, { recursive: true });
            await fsp.copyFile(hit.filePath, path.join(destFolder, 'SKILL.md'));
        }
        await resetSkillsTree(target);
        return {
            id: hit.id,
            name: hit.name,
            description: hit.description,
            scope: target.scope,
            path: `${target.workPath}/${hit.id}/SKILL.md`,
            source: hit.sourceLabel,
        };
    }

    let rawMd = '';
    let fallbackId = String(params.id || params.name || '').trim();

    if (sourceType === 'url') {
        const fetchUrl = normalizeSkillUrl(params.url);
        const { guardedGet } = await import('../../host/net-guard.js');
        const res = await guardedGet(fetchUrl, { maxBytes: 2 * 1024 * 1024, timeoutMs: 20000 });
        if (res.status < 200 || res.status >= 300)
            throw new Error(`Не удалось скачать навык по адресу ${fetchUrl} (HTTP ${res.status})`);
        rawMd = res.body.toString('utf-8');
        if (!fallbackId) {
            const parts = new URL(fetchUrl).pathname.split('/').filter(Boolean);
            const last = parts.pop() || 'skill';
            fallbackId = /^skill\.md$/i.test(last) ? (parts.pop() || 'skill') : last.replace(/\.md$/i, '');
        }
    }
    else {
        rawMd = String(params.content || params.markdown || '').trim();
    }

    if (!rawMd)
        throw new Error('Пустое содержимое навыка');

    const { meta, body } = parseFrontmatter(rawMd);
    const id = String(meta.name || fallbackId || '').trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
    if (!id || !SKILL_ID_RE.test(id))
        throw new Error('Укажите корректное имя навыка латиницей (например grill-me)');

    const description = String(meta.description || params.description || 'Пользовательский навык ' + id).trim();
    const finalMd = rawMd.startsWith('---')
        ? rawMd
        : stringifyFrontmatter({ name: id, description, created: new Date().toISOString().slice(0, 10) }, body || rawMd);

    const destFolder = path.join(target.dir, id);
    await fsp.mkdir(destFolder, { recursive: true });
    await fsp.writeFile(path.join(destFolder, 'SKILL.md'), finalMd, 'utf-8');
    const savedWorkPath = `${target.workPath}/${id}/SKILL.md`;

    await resetSkillsTree(target);
    return {
        id,
        name: id,
        description,
        scope: target.scope,
        path: savedWorkPath,
        source: sourceType,
    };
}

/** Удалить навык из выбранного слоя. */
export async function removeInstalledSkill(params = {}, ctx = {}) {
    if (ctx?.session && !(await isAdmin(ctx.session)))
        throw new Error('Доступ запрещён: удалять навыки может только руководитель (BOSS)');
    const id = String(params.id || params.name || '').trim();
    if (!id || !SKILL_ID_RE.test(id))
        throw new Error('Некорректное имя навыка');
    const target = await resolveSkillsTargetDir(params.scope || 'global', params.place || ctx?.env?.place);
    const fileTarget = path.join(target.dir, id + '.md');
    const folderTarget = path.join(target.dir, id);
    let removed = false;
    if (fs.existsSync(folderTarget)) {
        await fsp.rm(folderTarget, { recursive: true, force: true });
        removed = true;
    }
    if (fs.existsSync(fileTarget)) {
        await fsp.rm(fileTarget, { force: true });
        removed = true;
    }
    if (!removed)
        throw new Error(`Навык «${id}» не найден в ${target.workPath}`);
    await resetSkillsTree(target);
    return { id, removed: true, scope: target.scope };
}

/** Базовые прикладные инструменты ИИ для быстрого вызова через @ в строке промпта. */
export const PROMPT_TOOLS_CATALOG = [
    { id: 'report', description: 'Построить учётный отчёт: Ведомость (sheet), Обороты (turnovers), Анализ счёта (analysis), Проводки (postings), Журнал (journal)' },
    { id: 'register_operation', description: 'Зарегистрировать и провести хозяйственную операцию с двойной записью' },
    { id: 'find_objects', description: 'Найти объекты в справочниках и документах учётного ядра по фильтрам' },
    { id: 'describe_class', description: 'Прочитать схему класса (METADATA.FIELDS, ANALYTICS, OVERLAY) и доступные виды' },
    { id: 'write_table', description: 'Сохранить таблицу или выгрузку в файл Excel (.xlsx) или .csv' },
    { id: 'read_table', description: 'Прочитать строки и листы из таблицы .xlsx или .csv' },
    { id: 'create_office_file', description: 'Создать офисный документ Word (.docx), таблицу Excel (.xlsx) или презентацию (.pptx)' },
    { id: 'export_presentation', description: 'Сформировать презентацию .pptx или .pdf по списку слайдов' },
    { id: 'export_pdf', description: 'Сформировать защищённый печатный документ .pdf из HTML' },
    { id: 'web_search', description: 'Поиск актуальной информации в интернете через коннекторы /MODULES' },
    { id: 'web_fetch', description: 'Прочитать содержимое веб-страницы по URL' },
    { id: 'install_skill', description: 'Установить внешний навык (SKILL.md) из OpenCode, Claude или GitHub' },
];

/** Полный список установленных в WORK навыков + найденных на хосте навыков OpenCode/Claude. */
export async function listSkillsCatalog(place = null) {
    const docsMap = await loadDocs(place, 'skills');
    const installed = [...docsMap.values()].map(s => ({
        id: s.name,
        name: s.name,
        description: String(s.meta?.description || '').trim(),
        requires: s.meta?.requires || null,
        path: s.path,
        scope: s.scope,
        isFolder: /\/SKILL\.md$/i.test(String(s.path || '')),
        bodyPreview: String(s.body || '').slice(0, 400),
        body: String(s.body || ''),
    }));
    const installedSet = new Set(installed.map(s => s.id.toLowerCase()));
    const hostSkills = discoverHostSkills().map(h => ({
        ...h,
        installedInWork: installedSet.has(h.id.toLowerCase()),
    }));
    return { installed, hostSkills };
}

/**
 * Собрать быстрый каталог автодополнения `@` для `work-prompt-bar` (как в OpenCode):
 *  - `skills` — навыки WORK + внешние навыки OpenCode/Claude на ПК;
 *  - `agents` — субагенты WORK (`analyst`, `explore`, `general`, `auditor`, `developer` и др.);
 *  - `tools`  — прикладные инструменты и подключённые MCP-серверы из `/MODULES`.
 */
export async function getPromptMentionsCatalog(place = null) {
    const [skillsCat, agentsMap, mcpCat] = await Promise.all([
        listSkillsCatalog(place),
        loadDocs(place, 'agents'),
        listMcpCatalog().catch(() => ({ mcpServers: [], connectors: [] })),
    ]);

    const skills = [];
    const seenSkills = new Set();
    // Поднимаем grill-me и недавно добавленные внешние навыки в начало списка
    const sortedInstalled = [...skillsCat.installed].sort((a, b) => {
        if (a.id === 'grill-me') return -1;
        if (b.id === 'grill-me') return 1;
        if (a.isFolder !== b.isFolder) return a.isFolder ? -1 : 1;
        return a.id.localeCompare(b.id);
    });
    for (const s of sortedInstalled) {
        seenSkills.add(s.id.toLowerCase());
        skills.push({
            kind: 'skill',
            id: s.id,
            description: s.description || 'Навык ИИ',
            icon: 'carbon:notebook',
        });
    }
    for (const h of skillsCat.hostSkills) {
        if (seenSkills.has(h.id.toLowerCase()))
            continue;
        seenSkills.add(h.id.toLowerCase());
        skills.push({
            kind: 'skill',
            id: h.id,
            description: h.description || `Навык из ${h.sourceLabel}`,
            icon: 'carbon:notebook',
        });
    }

    const agents = [...agentsMap.values()]
        .sort((a, b) => {
            const prio = ['general', 'explore', 'analyst', 'operator', 'auditor', 'developer', 'builder'];
            const ia = prio.indexOf(a.name);
            const ib = prio.indexOf(b.name);
            if (ia !== -1 || ib !== -1)
                return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
            return a.name.localeCompare(b.name);
        })
        .map(a => ({
            kind: 'agent',
            id: a.name,
            description: String(a.meta?.description || 'Субагент WORK').trim(),
            icon: 'bootstrap:robot',
        }));

    const tools = PROMPT_TOOLS_CATALOG.map(t => ({
        kind: 'tool',
        id: t.id,
        description: t.description,
        icon: 'carbon:tools',
    }));

    for (const srv of (mcpCat.mcpServers || [])) {
        if (!srv.enabled)
            continue;
        tools.unshift({
            kind: 'mcp',
            id: 'mcp_' + srv.id,
            description: `${srv.label}: ${srv.description || 'инструменты MCP-сервера'} (${srv.path})`,
            icon: 'carbon:plug',
        });
    }

    return { skills, agents, tools };
}

/**
 * Найти в сообщении пользователя явные вызовы навыков `@<skill-name>` (например `@grill-me`)
 * и вернуть массив `{ name, description, body, path }` для автоматической подстановки в контекст.
 */
export function extractMentionedSkills(promptText, skillsMap) {
    const text = String(promptText || '');
    if (!text.includes('@'))
        return [];
    const matches = [...text.matchAll(/(?:^|[\s(])@([a-zA-Z0-9][a-zA-Z0-9_-]{1,63})\b/g)];
    if (!matches.length)
        return [];

    const activated = [];
    const seen = new Set();
    let hostCache = null;

    for (const m of matches) {
        const rawId = m[1];
        const keyLower = rawId.toLowerCase();
        if (seen.has(keyLower))
            continue;

        let found = skillsMap?.get?.(rawId) || skillsMap?.get?.(keyLower);
        if (!found && skillsMap instanceof Map) {
            for (const [k, v] of skillsMap.entries()) {
                if (String(k).toLowerCase() === keyLower) {
                    found = v;
                    break;
                }
            }
        }
        // Если навык ещё не скопирован в WORK, но стоит локально в OpenCode / Claude — подхватываем на лету!
        if (!found) {
            hostCache ??= discoverHostSkills();
            const hostHit = hostCache.find(h => h.id.toLowerCase() === keyLower);
            if (hostHit) {
                try {
                    const raw = fs.readFileSync(hostHit.filePath, 'utf-8');
                    const { meta, body } = parseFrontmatter(raw);
                    found = {
                        name: hostHit.id,
                        meta,
                        body,
                        path: hostHit.filePath,
                        baseDir: hostHit.hostDir,
                    };
                }
                catch { /* ignore */ }
            }
        }

        if (found && found.body) {
            seen.add(keyLower);
            activated.push({
                name: found.name || rawId,
                description: found.meta?.description || '',
                body: found.body,
                path: found.path || '',
                baseDir: found.baseDir || '',
            });
        }
    }
    return activated;
}

/** Сформировать блок `<skill_content>` для явно вызванных через `@<skill>` навыков. */
export function formatMentionedSkillsBlock(activatedSkills = []) {
    if (!Array.isArray(activatedSkills) || !activatedSkills.length)
        return '';
    return activatedSkills.map(s => [
        `<skill_content name="${s.name}">`,
        `# Skill: ${s.name}`,
        s.description ? `\n${s.description}\n` : '',
        s.body,
        s.baseDir ? `\nBase directory for this skill: ${s.baseDir}` : '',
        `</skill_content>`,
    ].filter(Boolean).join('\n')).join('\n\n');
}

/**
 * Найти в сообщении пользователя явные упоминания субагентов `@<agent>` и инструментов `@<tool>` / `@mcp_<srv>`
 * и вернуть текстовый блок директив для системного контекста хода.
 */
export function formatMentionedAgentsAndToolsBlock(promptText, agentsMap) {
    const text = String(promptText || '');
    if (!text.includes('@'))
        return '';
    const matches = [...text.matchAll(/(?:^|[\s(])@([a-zA-Z0-9][a-zA-Z0-9_-]{1,63})\b/g)];
    if (!matches.length)
        return '';

    const directives = [];
    const seen = new Set();
    const knownTools = new Map(PROMPT_TOOLS_CATALOG.map(t => [t.id.toLowerCase(), t]));

    for (const m of matches) {
        const rawId = m[1];
        const keyLower = rawId.toLowerCase();
        if (seen.has(keyLower))
            continue;

        let agentDef = agentsMap?.get?.(rawId) || agentsMap?.get?.(keyLower);
        if (!agentDef && agentsMap instanceof Map) {
            for (const [k, v] of agentsMap.entries()) {
                if (String(k).toLowerCase() === keyLower) {
                    agentDef = v;
                    break;
                }
            }
        }
        if (agentDef) {
            seen.add(keyLower);
            directives.push(
                `<agent_directive name="${agentDef.name}">\n`
                + `Пользователь явно вызвал субагента @${agentDef.name} (${agentDef.meta?.description || ''}). `
                + `Поручи выполнение этой задачи субагенту "${agentDef.name}" через инструмент task (agent="${agentDef.name}") либо строго следуй его специализации.\n`
                + `</agent_directive>`
            );
            continue;
        }

        const toolHit = knownTools.get(keyLower);
        if (toolHit) {
            seen.add(keyLower);
            directives.push(
                `<tool_directive name="${toolHit.id}">\n`
                + `Пользователь явно указал инструмент @${toolHit.id} (${toolHit.description}). Приоритетно используй инструмент "${toolHit.id}" при выполнении этого запроса.\n`
                + `</tool_directive>`
            );
            continue;
        }

        if (keyLower.startsWith('mcp_')) {
            seen.add(keyLower);
            directives.push(
                `<tool_directive name="${rawId}">\n`
                + `Пользователь явно указал MCP-инструмент/сервис @${rawId}. Используй соответствующие инструменты с префиксом "${rawId}" для выполнения запроса.\n`
                + `</tool_directive>`
            );
        }
    }
    return directives.join('\n\n');
}

// ============================================================================
// УПРАВЛЕНИЕ MCP-СЕРВЕРАМИ В /MODULES
// ============================================================================

function normalizeMcpServerId(rawId) {
    const parts = String(rawId || '')
        .trim()
        .replace(/\\/g, '/')
        .split('/')
        .map(seg => seg.trim().replace(/[^\p{L}\p{N}_\s-]+/gu, '-').replace(/^-+|-+$/g, ''))
        .filter(Boolean);
    if (!parts.length || parts.length > 2)
        throw new Error(`Недопустимое имя MCP-сервера «${rawId}» (буквы, цифры, дефис, подчёркивание; допускается 1 папка-группа)`);
    for (const seg of parts) {
        if (!/^[\p{L}\p{N}][\p{L}\p{N}_\s-]{0,48}$/u.test(seg))
            throw new Error(`Недопустимое имя MCP-сервера «${rawId}»`);
    }
    return parts.join('/');
}

/**
 * Разобрать входной запрос установки MCP-сервера:
 *  - поддерживает стандартный JSON Claude Desktop / Cursor / OpenCode:
 *    `{ "mcpServers": { "my-mcp": { "command": "npx", "args": [...] } } }`
 *    или `{ "mcp": { "my-mcp": { "type": "remote", "url": "https://..." } } }`
 *  - поддерживает одиночный объект `{ id, label, description, command, args, env, url, headers }`.
 */
export function parseMcpInstallInput(input = {}) {
    let payload = input;
    if (typeof input?.json === 'string' && input.json.trim()) {
        try {
            payload = JSON.parse(input.json.trim());
        }
        catch (e) {
            throw new Error('Ошибка разбора JSON конфигурации MCP: ' + (e.message || e));
        }
    }
    else if (typeof input === 'string' && input.trim()) {
        try {
            payload = JSON.parse(input.trim());
        }
        catch (e) {
            throw new Error('Ошибка разбора JSON конфигурации MCP: ' + (e.message || e));
        }
    }

    const mapCandidate = payload?.mcpServers || (payload?.mcp && !payload.mcp.command && !payload.mcp.url ? payload.mcp : null);
    const items = [];

    if (mapCandidate && typeof mapCandidate === 'object' && !Array.isArray(mapCandidate)) {
        for (const [rawId, srvCfg] of Object.entries(mapCandidate)) {
            if (!srvCfg || typeof srvCfg !== 'object')
                continue;
            items.push({
                id: normalizeMcpServerId(rawId),
                label: srvCfg.label || rawId,
                description: srvCfg.description || `MCP-сервер ${rawId}`,
                icon: srvCfg.icon || 'carbon:plug',
                enabled: srvCfg.enabled !== false,
                cfg: srvCfg,
            });
        }
    }
    else if (payload && typeof payload === 'object') {
        const inner = payload.mcp && typeof payload.mcp === 'object' ? payload.mcp : payload;
        const id = normalizeMcpServerId(payload.id || payload.name || inner.id || inner.name || 'mcp-server');
        items.push({
            id,
            label: String(payload.label || payload.name || id).trim(),
            description: String(payload.description || `MCP-сервер ${id}`).trim(),
            icon: String(payload.icon || 'carbon:plug').trim(),
            enabled: payload.enabled !== false,
            cfg: inner,
        });
    }

    if (!items.length)
        throw new Error('Не найдено описание MCP-сервера (укажите command/args или url, либо вставьте JSON mcpServers)');

    return items.map(item => {
        const c = item.cfg || {};
        const cmd = Array.isArray(c.command) ? String(c.command[0] || '').trim() : String(c.command || '').trim();
        const extraArgs = Array.isArray(c.command) ? c.command.slice(1).map(String) : [];
        const args = [...extraArgs, ...(Array.isArray(c.args) ? c.args.map(String) : (typeof c.args === 'string' && c.args.trim() ? c.args.trim().split(/\s+/) : []))];
        const url = String(c.url || c.serverUrl || '').trim();
        const env = (c.env || c.environment) && typeof (c.env || c.environment) === 'object' ? { ...(c.env || c.environment) } : undefined;
        const headers = c.headers && typeof c.headers === 'object' ? { ...c.headers } : undefined;

        if (!cmd && !url)
            throw new Error(`MCP-сервер «${item.id}»: укажите command (для локального stdio) или url (для удалённого HTTP MCP)`);
        if (url && !/^https?:\/\//i.test(url))
            throw new Error(`MCP-сервер «${item.id}»: url должен начинаться с http:// или https://`);

        return {
            id: item.id,
            label: item.label,
            description: item.description,
            icon: item.icon,
            enabled: item.enabled,
            mcp: url
                ? { url, ...(headers && Object.keys(headers).length ? { headers } : {}) }
                : { command: cmd, ...(args.length ? { args } : {}), ...(env && Object.keys(env).length ? { env } : {}) },
        };
    });
}

/** Список всех модулей-коннекторов и MCP-серверов в /MODULES (до 2 уровней вложенности) + каталог пресетов. */
export async function listMcpCatalog() {
    const modulesDir = path.join(process.cwd(), 'MODULES');
    const mcpServers = [];
    const connectors = [];

    const readServiceData = async (relId) => {
        const workPath = '/MODULES/' + relId;
        let data = null;
        try {
            const item = await globalThis.WORK?.get_item?.(workPath);
            if (item && typeof item.import === 'function')
                data = await item.import();
        }
        catch { /* fallback to reading class.js */ }

        const modDir = path.join(modulesDir, ...relId.split('/'));
        const metaDirs = ['$mcp', MODULE_META];
        if (!data) {
            const clsFile = metaDirs
                .map(m => path.join(modDir, m, 'class.js'))
                .find(f => fs.existsSync(f));
            if (clsFile) {
                try {
                    const raw = await fsp.readFile(clsFile, 'utf-8');
                    const m = raw.match(/export\s+default\s+(\{[\s\S]*\})\s*;?\s*$/);
                    if (m)
                        data = JSON.parse(m[1]);
                }
                catch { /* fallback to dynamic import */ }
                if (!data) {
                    try {
                        const { pathToFileURL } = await import('node:url');
                        const mod = await import(pathToFileURL(clsFile).href + '?t=' + Date.now());
                        data = mod?.default || null;
                    }
                    catch { /* ignore */ }
                }
            }
        }
        let mcpCfg = data?.mcp && typeof data.mcp === 'object' ? data.mcp : null;
        if (!mcpCfg) {
            const mcpFile = metaDirs
                .map(m => path.join(modDir, m, 'ai', 'mcp.json'))
                .find(f => fs.existsSync(f));
            if (mcpFile) {
                try {
                    const parsed = JSON.parse(await fsp.readFile(mcpFile, 'utf-8'));
                    const servers = parsed?.mcpServers && typeof parsed.mcpServers === 'object' ? Object.values(parsed.mcpServers) : [];
                    if (servers.length && typeof servers[0] === 'object')
                        mcpCfg = servers[0];
                }
                catch { /* ignore */ }
            }
        }
        return { workPath, data, mcpCfg };
    };

    const scanDir = async (dirPath, prefix = '', level = 1) => {
        const entries = await fsp.readdir(dirPath, { withFileTypes: true }).catch(() => []);
        for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
            if (!e.isDirectory() || /^[$.#]/.test(e.name))
                continue;
            const relId = prefix ? `${prefix}/${e.name}` : e.name;
            const { workPath, data, mcpCfg } = await readServiceData(relId);

            if (data && typeof data === 'object') {
                if (mcpCfg && typeof mcpCfg === 'object') {
                    const isHttp = Boolean(mcpCfg.url);
                    mcpServers.push({
                        id: relId,
                        path: workPath,
                        label: data.label || e.name,
                        description: data.description || 'MCP-сервер',
                        icon: data.icon || 'carbon:plug',
                        enabled: data.disabled !== true && data.enabled !== false,
                        transport: isHttp ? 'http' : 'stdio',
                        command: mcpCfg.command || '',
                        args: Array.isArray(mcpCfg.args) ? mcpCfg.args : [],
                        url: mcpCfg.url || '',
                        envKeys: mcpCfg.env ? Object.keys(mcpCfg.env) : [],
                        headerKeys: mcpCfg.headers ? Object.keys(mcpCfg.headers) : [],
                        mcp: mcpCfg,
                    });
                }
                else if (data.SCHEMA) {
                    const schemaTools = data.SCHEMA && typeof data.SCHEMA === 'object' ? Object.keys(data.SCHEMA) : [];
                    connectors.push({
                        id: relId,
                        path: workPath,
                        label: data.label || e.name,
                        description: data.description || '',
                        icon: data.icon || 'carbon:api',
                        enabled: data.disabled !== true && data.enabled !== false,
                        capabilities: Array.isArray(data.capabilities) ? data.capabilities : [],
                        tools: schemaTools,
                    });
                }
            }

            if (level < 2)
                await scanDir(path.join(dirPath, e.name), relId, level + 1);
        }
    };

    if (fs.existsSync(modulesDir))
        await scanDir(modulesDir, '', 1);

    return {
        mcpServers,
        connectors,
        presets: MCP_PRESETS,
    };
}

/** Установить один или несколько MCP-серверов в `/MODULES/MCP/<id>/$mcp/class.js`. */
export async function installMcpServers(input = {}, ctx = {}) {
    if (ctx?.session && !(await isAdmin(ctx.session)))
        throw new Error('Доступ запрещён: устанавливать MCP-серверы может только руководитель (BOSS)');

    const specs = parseMcpInstallInput(input);
    const modulesDir = path.join(process.cwd(), 'MODULES');
    await fsp.mkdir(modulesDir, { recursive: true });
    const installed = [];

    for (const spec of specs) {
        const rawSegs = spec.id.split('/');
        // Если группа не указана явно — устанавливаем в домен /MODULES/MCP/
        const segs = rawSegs.length === 1 ? ['MCP', rawSegs[0]] : rawSegs;
        const fullRelId = segs.join('/');
        const srvDir = path.join(modulesDir, ...segs, '$mcp');
        const secretDir = path.join(srvDir, '#secret');
        await fsp.mkdir(srvDir, { recursive: true });

        // Если пользователь передал открытый токен/ключ в env или headers, автоматически прячем его в #secret/
        for (const bagName of ['env', 'headers']) {
            const bag = spec.mcp[bagName];
            if (!bag || typeof bag !== 'object')
                continue;
            for (const [k, v] of Object.entries(bag)) {
                const val = String(v ?? '').trim();
                if (SECRET_KEY_NAME.test(k) && val && !val.startsWith('secret:')) {
                    const secFile = k.toLowerCase().replace(/[^a-z0-9_-]+/g, '_') + '.txt';
                    await fsp.mkdir(secretDir, { recursive: true });
                    await fsp.writeFile(path.join(secretDir, secFile), val, 'utf-8');
                    bag[k] = 'secret:' + secFile;
                }
            }
        }

        const classData = {
            icon: spec.icon || 'carbon:plug',
            label: spec.label,
            description: spec.description,
            ...(spec.enabled === false ? { disabled: true } : { enabled: true }),
        };
        const code = `/** MCP-сервер ${spec.label} (/MODULES/${fullRelId}). */\nexport default ${JSON.stringify(classData, null, 4)};\n`;
        await fsp.writeFile(path.join(srvDir, 'class.js'), code, 'utf-8');
        const aiDir = path.join(srvDir, 'ai');
        await fsp.mkdir(aiDir, { recursive: true });
        const srvKey = segs[segs.length - 1].toLowerCase().replace(/[^a-z0-9_-]+/g, '-') || 'default';
        await fsp.writeFile(path.join(aiDir, 'mcp.json'), JSON.stringify({ mcpServers: { [srvKey]: spec.mcp } }, null, 4) + '\n', 'utf-8');
        installed.push({ id: fullRelId, path: '/MODULES/' + fullRelId, label: spec.label, mcp: spec.mcp });
    }

    resetServiceRegistry();
    try {
        const modRoot = await globalThis.WORK?.get_item?.('/MODULES').catch(() => null);
        modRoot?.reset?.();
    }
    catch { /* ignore */ }

    return { installed };
}

function resolveExistingModuleRelId(rawId) {
    const cleanId = normalizeMcpServerId(rawId);
    const modulesDir = path.join(process.cwd(), 'MODULES');
    const directDir = path.join(modulesDir, ...cleanId.split('/'));
    for (const meta of ['$mcp', MODULE_META, '$provider']) {
        const f = path.join(directDir, meta, 'class.js');
        if (fs.existsSync(f))
            return { cleanId, clsFile: f, meta, targetDir: directDir };
    }
    if (!cleanId.includes('/') && fs.existsSync(modulesDir)) {
        const groups = ['MCP', ...fs.readdirSync(modulesDir).filter(g => g !== 'MCP' && !/^[$.#]/.test(g))];
        for (const g of groups) {
            const candDir = path.join(modulesDir, g, cleanId);
            for (const meta of ['$mcp', MODULE_META, '$provider']) {
                const f = path.join(candDir, meta, 'class.js');
                if (fs.existsSync(f))
                    return { cleanId: `${g}/${cleanId}`, clsFile: f, meta, targetDir: candDir };
            }
        }
    }
    return { cleanId, clsFile: '', meta: '$mcp', targetDir: directDir };
}

/** Включить или выключить модуль-коннектор / MCP-сервер в `/MODULES/<группа>/<id>`. */
export async function setMcpServerEnabled({ id, enabled }, ctx = {}) {
    if (ctx?.session && !(await isAdmin(ctx.session)))
        throw new Error('Доступ запрещён: управлять модулями и MCP может только руководитель (BOSS)');
    const { cleanId, clsFile } = resolveExistingModuleRelId(id);
    if (!clsFile)
        throw new Error(`Модуль /MODULES/${cleanId} не найден`);

    const item = await globalThis.WORK?.get_item?.('/MODULES/' + cleanId).catch(() => null);
    const current = (item && typeof item.import === 'function' ? await item.import().catch(() => null) : null) || {};
    const flag = Boolean(enabled);

    if (!current.mcp) {
        const rawText = await fsp.readFile(clsFile, 'utf-8');
        let nextText = rawText.replace(/^\s*enabled\s*:\s*(true|false)\s*,?\r?\n?/m, '');
        if (/\bdisabled\s*:\s*(true|false)\b/.test(nextText)) {
            nextText = !flag
                ? nextText.replace(/\bdisabled\s*:\s*(true|false)\b/, 'disabled: true')
                : nextText.replace(/^\s*disabled\s*:\s*(true|false)\s*,?\r?\n?/m, '');
        }
        else if (!flag) {
            nextText = nextText.replace(/export\s+default\s*\{/, 'export default {\n    disabled: true,');
        }
        await fsp.writeFile(clsFile, nextText, 'utf-8');
        resetServiceRegistry();
        item?.reset?.();
        return { id: cleanId, enabled: flag, disabled: !flag };
    }

    const updated = {
        icon: current.icon || 'carbon:plug',
        label: current.label || cleanId,
        description: current.description || `MCP-сервер ${cleanId}`,
        ...(!flag ? { disabled: true } : {}),
        mcp: current.mcp || {},
    };
    await fsp.writeFile(clsFile, `/** MCP-сервер ${updated.label} (/MODULES/${cleanId}). */\nexport default ${JSON.stringify(updated, null, 4)};\n`, 'utf-8');
    resetServiceRegistry();
    item?.reset?.();
    return { id: cleanId, enabled: flag, disabled: !flag };
}

/** Удалить MCP-сервер `/MODULES/<группа>/<id>`. */
export async function removeMcpServer({ id }, ctx = {}) {
    if (ctx?.session && !(await isAdmin(ctx.session)))
        throw new Error('Доступ запрещён: удалять MCP-серверы может только руководитель (BOSS)');
    const { cleanId, targetDir } = resolveExistingModuleRelId(id);
    if (!fs.existsSync(targetDir))
        throw new Error(`MCP-сервер /MODULES/${cleanId} не найден`);
    await fsp.rm(targetDir, { recursive: true, force: true });
    resetServiceRegistry();
    try {
        const modRoot = await globalThis.WORK?.get_item?.('/MODULES').catch(() => null);
        modRoot?.reset?.();
    }
    catch { /* ignore */ }
    return { id: cleanId, removed: true };
}

/** Проверить соединение с MCP-сервером `/MODULES/<группа>/<id>` и получить список его инструментов (`mcp_list_tools`). */
export async function inspectMcpServer({ id, place }, ctx = {}) {
    const { cleanId } = resolveExistingModuleRelId(id);
    const modRoot = await globalThis.WORK?.get_item?.('/MODULES').catch(() => null);
    modRoot?.reset?.();
    const workPath = '/MODULES/' + cleanId;
    const item = await globalThis.WORK?.get_item?.(workPath);
    if (!item || Array.isArray(item))
        throw new Error(`MCP-сервер ${workPath} не найден`);
    await item.init;
    const res = await item.mcp_list_tools({
        place: place || workPath,
        session: ctx?.session,
    });
    try {
        const { reportModuleConnect } = await import('../../server/class/module-status.js');
        reportModuleConnect(workPath, !res?.error, res?.error || '');
        item.reset?.();
    }
    catch { /* ignore */ }
    if (res?.error)
        return { id: cleanId, ok: false, error: String(res.error), tools: [] };
    const tools = Array.isArray(res?.tools) ? res.tools.map(t => ({
        name: t.name,
        agentToolName: `mcp_${cleanId}_${t.name}`.replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 64),
        description: t.description || '',
        required: Array.isArray(t.inputSchema?.required) ? t.inputSchema.required : [],
    })) : [];
    return { id: cleanId, ok: true, tools };
}
