/**
 * Тесты WORK HUB: единый проект экосистемы, маршруты, миграция, 7 видов товаров,
 * потоковая Range-отдача весов, реестр серверов NODES и подписанная аттестация.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

import {
    MARKETPLACE_ITEM_KINDS,
    ITEM_KIND_SPECS,
    normalizeItemKind,
    resolveInstallTarget,
    canInstallKind,
    packModuleZip,
    unpackModuleBundle,
    collectWeightFiles,
    stripPrivateRoleFields,
    validateKindPackage,
    parseRangeHeader,
    streamFileWithRange,
    downloadFileWithRange,
    resolveRequiresGraph,
    normalizePricingPolicy,
    computePricingQuote,
    registerPricingStrategy,
    PRICING_STRATEGIES,
} from '../sources/modules/marketplace/index.js';
import { createNodesRegistryHub, verifyNodeAttestation } from '../PROJECTS/work_hub/nodes_registry/$plugin/lib/registry.js';
import {
    buildWorkHubRoutes,
    buildReverseProxyTemplates,
    mapHubStateToWorkDbRecords,
    syncWorkHubProjectWorkDb,
    runWorkHubMigration,
    activateWorkHubRoutes,
    diagnoseWorkHub,
    fetchRemoteLicenseBackup,
    WORK_HUB_PRIMARY_HOST,
    WORK_HUB_ALIAS_HOSTS,
} from '../sources/modules/work-hub/index.js';
import { setHttpRoutesConfigPath, resetHttpRoutesCache } from '../sources/host/http-routes.js';
import { moderateModuleFiles } from '../sources/modules/marketplace/moderation.js';
import { createMarketplaceHub } from '../PROJECTS/work_hub/marketplace/$plugin/lib/hub.js';
import { collectOfficialSeedItems } from '../PROJECTS/work_hub/marketplace/$plugin/class.js';
import { createWorkSupportHub } from '../PROJECTS/work_hub/licensing/$plugin/lib/http-router.js';
import { evaluateModuleStatusSync } from '../sources/server/class/module-status.js';
import { handleHttp as landingHttp } from '../PROJECTS/work_hub/landing/$plugin/handlers/http/index.js';

const hubRoot = path.resolve('PROJECTS/work_hub');

test('1. Проект WORK HUB: 6 плагинов, 4 автономные ИИ-роли, единые классы данных и действие миграции', () => {
    for (const plugin of ['landing', 'licensing', 'billing', 'marketplace', 'support', 'nodes_registry']) {
        const meta = path.join(hubRoot, plugin, '$plugin');
        assert.ok(fs.existsSync(path.join(meta, 'class.js')), `нет class.js плагина ${plugin}`);
        assert.ok(fs.existsSync(path.join(meta, 'handlers', 'http', 'index.js')), `нет HTTP-обработчика ${plugin}`);
    }
    for (const role of ['Директор Хаба', 'Модератор Маркетплейса', 'Биллинг и Лицензии', 'Поддержка и Партнёры']) {
        const cls = fs.readFileSync(path.join(hubRoot, role, '$role', 'class.js'), 'utf-8');
        assert.match(cls, /autonomyMode:\s*'hitl'/);
        assert.ok(fs.existsSync(path.join(hubRoot, role, '$role', 'ai', 'AGENT.md')));
    }
    for (const entity of ['Серверы', 'Лицензии', 'Заказы', 'Обращения']) {
        const file = path.join(hubRoot, entity, '$catalog', 'class.js');
        assert.ok(fs.existsSync(file), `нет класса ${entity}`);
        assert.match(fs.readFileSync(file, 'utf-8'), /FIELDS:/);
        assert.match(fs.readFileSync(file, 'utf-8'), /hubEntity:/);
    }
    const action = path.join(hubRoot, '$project', 'handlers', 'pages', 'form', 'system', 'actions', 'work-hub-migrate', '$handler', 'class.js');
    assert.ok(fs.existsSync(action), 'действие миграции должно жить внутри проекта WORK HUB');
    assert.match(fs.readFileSync(action, 'utf-8'), /work_hub_migrate/);
    const rootAction = path.resolve('$server/$folder/$class/$structure/$server/handlers/pages/form/system/actions/work-hub-migrate/$handler/class.js');
    assert.equal(fs.existsSync(rootAction), false, 'в корне WORK временного действия миграции быть не должно');
    assert.match(fs.readFileSync(path.join(hubRoot, '$project', 'class.js'), 'utf-8'), /work_hub_migrate/);
    // Публичным остаётся только landing — $handler-страница в ветке `$plugin/$folder/...` (приходит в проект/роли через ~).
    const landingPagesDir = path.join(hubRoot, 'landing', '$plugin', '$folder', '$class', '$structure', 'handlers', 'pages', 'landing');
    const landingDir = path.join(landingPagesDir, '$handler');
    const landingClass = path.join(landingDir, 'class.js');
    assert.ok(fs.existsSync(landingClass), 'нет $handler-страницы landing/$handler/class.js');
    const landingSrc = fs.readFileSync(landingClass, 'utf-8');
    assert.ok(landingSrc.includes('Лендинг WORK'), 'страница landing: label «Лендинг WORK»');
    assert.match(landingSrc, /public:\s*true/);
    assert.match(landingSrc, /component:/);
    assert.ok(fs.existsSync(path.join(landingDir, 'page.js')), 'страница landing: нет page.js');
    assert.ok(fs.existsSync(path.join(landingDir, 'assets', 'odant-logo.png')), 'страница landing: нет assets/odant-logo.png');
    assert.equal(fs.existsSync(path.join(landingPagesDir, 'index.html')), false, 'старая статика landing/index.html удалена');
    assert.equal(fs.existsSync(path.join(hubRoot, 'landing', '$plugin', 'handlers', 'pages', 'landing')), false, 'корневая старая страница landing плагина удалена (переехала в $folder)');
    // Публичные страницы cabinet/showcase/catalog и ручные заглушки landing удалены везде (плагины, проект, роли)
    for (const rel of [
        'licensing/$plugin/handlers/pages/cabinet',
        'marketplace/$plugin/handlers/pages/showcase',
        'nodes_registry/$plugin/handlers/pages/catalog',
        '$project/handlers/pages/cabinet', '$project/handlers/pages/catalog', '$project/handlers/pages/showcase',
        '$project/handlers/pages/landing',
        'Директор Хаба/$role/handlers/pages/cabinet', 'Директор Хаба/$role/handlers/pages/catalog', 'Директор Хаба/$role/handlers/pages/showcase',
        'Директор Хаба/$role/handlers/pages/landing',
        'Модератор Маркетплейса/$role/handlers/pages/showcase',
        'Биллинг и Лицензии/$role/handlers/pages/cabinet',
        'Поддержка и Партнёры/$role/handlers/pages/catalog',
    ]) {
        assert.equal(fs.existsSync(path.join(hubRoot, rel)), false, `удалённый/устаревший путь ${rel}`);
    }
    // «Личный кабинет» собирается из профильных плагинов (model: один домен = один плагин):
    // плагин-прослойка cabinet упразднён, клиентские субформы лежат в ветке `$role` своих плагинов.
    assert.equal(fs.existsSync(path.join(hubRoot, 'cabinet')), false, 'плагин-прослойка cabinet упразднён');
    assert.equal(fs.existsSync(path.join(hubRoot, 'Личный кабинет')), false, 'прежняя роль «Личный кабинет» удалена');
    const roleBranch = (plugin, ...rest) => path.join(hubRoot, plugin, '$plugin', '$folder', '$class', '$structure', '$role', 'handlers', 'pages', 'form', ...rest);
    for (const plugin of ['licensing', 'billing', 'marketplace']) {
        const container = path.join(roleBranch(plugin, 'cabinet', '$handler'), 'class.js');
        assert.ok(fs.existsSync(container), `нет контейнера cabinet в ветке $role плагина ${plugin}`);
        const src = fs.readFileSync(container, 'utf-8');
        assert.match(src, /layout:\s*'sidebar'/);
        assert.match(src, /portalRole/);
        assert.doesNotMatch(src, /component:/);
    }
    for (const [plugin, sub] of [['licensing', 'my-servers'], ['billing', 'my-wallet'], ['marketplace', 'marketplace-client']])
        assert.ok(fs.existsSync(path.join(roleBranch(plugin, 'cabinet', sub, '$handler'), 'class.js')), `нет суб-формы cabinet/${sub} в плагине ${plugin}`);
    for (const old of ['my-licenses', 'my-support'])
        assert.ok(!fs.existsSync(path.join(hubRoot, 'licensing', '$plugin', '$folder', '$class', '$structure', '$role', 'handlers', 'pages', 'form', 'cabinet', old)), `устаревшая суб-форма ${old} удалена`);
    // Клиентская роль: allowAllUsers, portalRole и LINKS на профильные плагины; у админ-плагинов — общий контейнер form/admin
    const clientRole = fs.readFileSync(path.join(hubRoot, 'Клиент', '$role', 'class.js'), 'utf-8');
    assert.match(clientRole, /allowAllUsers:\s*true/);
    assert.match(clientRole, /portalRole:\s*true/);
    for (const plugin of ['licensing', 'billing', 'marketplace'])
        assert.match(clientRole, new RegExp(`/PROJECTS/work_hub/${plugin}`), `LINKS роли «Клиент» ведёт на ${plugin}`);
    assert.doesNotMatch(clientRole, /\/PROJECTS\/work_hub\/cabinet(?:['"]|\s|$)/, 'LINKS роли «Клиент» больше не ведёт на удалённый плагин cabinet');
    for (const plugin of ['billing', 'licensing', 'nodes_registry', 'marketplace']) {
        const container = path.join(hubRoot, plugin, '$plugin', '$folder', '$class', '$structure', 'handlers', 'pages', 'form', 'admin', '$handler', 'class.js');
        assert.ok(fs.existsSync(container), `нет контейнера Админки в плагине ${plugin}`);
        const src = fs.readFileSync(container, 'utf-8');
        assert.match(src, /layout:\s*'sidebar'/);
        assert.match(src, /allowUse/, `Админка плагина ${plugin} скрыта от портальной роли через allowUse`);
    }
    // Страница «Сайт» удалена полностью (вместе с site-user/site-loc)
    for (const rel of [
        '$server/$folder/$class/$structure/handlers/pages/site',
        '$server/$folder/$class/$structure/$project/handlers/pages/site',
        '$server/$folder/$class/$structure/$server/handlers/pages/site',
        '$server/$folder/lib/site-user',
        '$server/$folder/lib/site-loc',
    ]) {
        assert.equal(fs.existsSync(path.resolve(rel)), false, `упразднённый путь ${rel} должен быть удалён`);
    }
});

test('2. Маршруты WORK HUB: work.odant.org -> landing, license.odant.org -> API, алиасы прежних доменов', async () => {
    const routes = await buildWorkHubRoutes({ path: '/PROJECTS/work_hub' }, {
        targets: {
            landing: '/PROJECTS/work_hub/landing',
            licensing: '/PROJECTS/work_hub/licensing',
            billing: '/PROJECTS/work_hub/billing',
            marketplace: '/PROJECTS/work_hub/marketplace',
            support: '/PROJECTS/work_hub/support',
            nodes: '/PROJECTS/work_hub/nodes_registry',
        },
    });
    const landing = routes.find(r => r.host === 'work.odant.org' && r.pathPrefix === '/');
    assert.equal(landing?.target, '/PROJECTS/work_hub/landing');
    assert.equal(landing?.isolateSession, true);
    const licenseApi = routes.find(r => r.host === WORK_HUB_PRIMARY_HOST && r.pathPrefix === '/api/license');
    assert.equal(licenseApi?.target, '/PROJECTS/work_hub/licensing');
    const workApi = routes.find(r => r.host === 'work.odant.org' && r.pathPrefix === '/api/marketplace');
    assert.equal(workApi?.target, '/PROJECTS/work_hub/marketplace');
    for (const host of ['support.odant.org', 'market.odant.org', 'billing.odant.org'])
        assert.ok(routes.some(r => r.host === host), `нет маршрутов для алиаса ${host}`);
    assert.ok(WORK_HUB_ALIAS_HOSTS.includes('work.odant.org'));
    assert.equal(routes.find(r => r.host === 'license.odant.org' && r.pathPrefix === '/'), undefined, 'корень license.odant.org остаётся интерфейсом WORK');
    assert.equal(routes.find(r => r.host === 'license.odant.org' && r.pathPrefix === '/market'), undefined, 'на license.odant.org нет публичного костыля /market');
    assert.equal(routes.find(r => r.host === 'license.odant.org' && r.pathPrefix === '/landing'), undefined, 'на license.odant.org нет публичного костыля /landing');
    // Публичным остаётся только landing и тихие API-алиасы /api/*
    for (const r of routes) {
        if (r.page)
            assert.equal(r.page, 'landing', `единственная публичная страница — landing (${r.host}${r.pathPrefix})`);
        if (r.pathPrefix !== '/' || r.host !== 'work.odant.org')
            assert.notEqual(r.page, 'cabinet');
    }
    for (const [host, prefix] of [
        ['work.odant.org', '/cabinet'], ['work.odant.org', '/market'], ['work.odant.org', '/nodes'],
        ['market.odant.org', '/'], ['support.odant.org', '/'], ['support.odant.org', '/cabinet'], ['billing.odant.org', '/'],
    ]) {
        assert.equal(routes.find(r => r.host === host && r.pathPrefix === prefix), undefined, `удалён маршрут публичной страницы ${host}${prefix}`);
    }
    assert.equal(routes.find(r => r.host === 'work.odant.org' && r.pathPrefix === '/')?.page, 'landing');
    for (const [host, prefix] of [
        ['license.odant.org', '/api/license'], ['license.odant.org', '/api/billing'], ['license.odant.org', '/api/wallet'],
        ['license.odant.org', '/api/marketplace'], ['license.odant.org', '/api/network'],
        ['market.odant.org', '/api/marketplace'], ['market.odant.org', '/api/wallet'], ['market.odant.org', '/api/billing'],
        ['support.odant.org', '/api/license'], ['support.odant.org', '/api/support'], ['support.odant.org', '/api/network'],
        ['billing.odant.org', '/api/billing'],
    ]) {
        assert.ok(routes.some(r => r.host === host && r.pathPrefix === prefix), `тихий API-алиас ${host}${prefix}`);
    }
    const proxy = buildReverseProxyTemplates({ upstream: '127.0.0.1:8011' });
    assert.match(proxy.nginx, /proxy_buffering off/);
    assert.match(proxy.nginx, /proxy_request_buffering off/);
    assert.match(proxy.nginx, /work\.odant\.org/);
    assert.match(proxy.nginx, /return 301 https:\/\/\$host\$request_uri/);
    assert.match(proxy.caddy, /reverse_proxy 127\.0\.0\.1:8011/);
    assert.match(proxy.caddy, /redir https:\/\/\{host\}\{uri\} permanent/);
});

test('3. Проекция данных WORK HUB в work.db: клиенты, серверы, лицензии, заказы, партнёры, обращения', () => {
    const records = mapHubStateToWorkDbRecords({
        accounts: { 'ACC-1': { accountId: 'ACC-1', email: 'a@b.ru', organization: 'ООО Тест' } },
        networkServers: { srv1: { serverId: 'srv1', label: 'Сервер 1', publicOrigin: 'https://s1.example', nodeFingerprint: 'AA-BB' } },
        licenses: { lic1: { licenseId: 'lic1', ownerAccountId: 'ACC-1', sku: 'PAK', seats: 10, perpetual: true, status: 'active' } },
        orders: { ord1: { orderId: 'ord1', accountId: 'ACC-1', totalAmount: 5000000, status: 'paid' } },
        partners: { p1: { partnerId: 'p1', company: 'Партнёр', region: 'Рязанская область' } },
        tickets: { t1: { ticketId: 't1', subject: 'Вопрос', channel: 'telegram', status: 'open' } },
    });
    assert.equal(records.clients.length, 1);
    assert.equal(records.servers[0].serverId, 'srv1');
    assert.ok(records.servers.some(s => s.serverId === 'lic1' && s.label === 'lic1'), 'сервер из лицензии попадает в каталог «Серверы»');
    assert.equal(records.licenses[0].seats, 10);
    assert.equal(records.orders[0].amount, 5000000);
    assert.equal(records.partners[0].company, 'Партнёр');
    assert.equal(records.tickets[0].channel, 'telegram');
});

test('3.1. Синхронизация work.db идемпотентна: существующие объекты с полями в body не дублируются', async () => {
    const created = [];
    const makeClass = (entity, existing) => ({
        path: `/PROJECTS/work_hub/${entity}`,
        DATA: { hubEntity: entity },
        children: [],
        async db_query() { return { items: existing }; },
        async db_create(p) { created.push({ entity, p }); return { ok: true }; },
    });
    const project = {
        path: '/PROJECTS/work_hub',
        DATA: { workHub: true },
        children: [
            makeClass('clients', [{ id: 'sys-1', cid: '/PROJECTS/work_hub/Клиенты', body: { accountId: 'ACC-1', email: 'a@b.ru' }, title: 'a@b.ru' }]),
            makeClass('servers', [{ id: 'sys-2', cid: '/PROJECTS/work_hub/Серверы', body: { serverId: 'LIC-1', label: 'Сервер 1' }, title: 'Сервер 1' }]),
        ],
    };
    const report = await syncWorkHubProjectWorkDb(project, {
        state: {
            accounts: { 'ACC-1': { accountId: 'ACC-1', email: 'a@b.ru' } },
            licenses: { 'LIC-1': { licenseId: 'LIC-1', serverName: 'Сервер 1', ownerAccountId: 'ACC-1' } },
        },
    });
    assert.equal(report.collections.clients.created, 0);
    assert.equal(report.collections.clients.existing, 1);
    assert.equal(report.collections.servers.created, 0);
    assert.equal(report.collections.servers.existing, 1);
    assert.equal(created.length, 0, 'повторный проход не должен создавать дубли');
});

test('4. Маркетплейс: 7 видов товаров, матрица прав и целевые пути установки', () => {
    assert.deepEqual([...MARKETPLACE_ITEM_KINDS], ['project', 'plugin', 'class', 'model', 'role', 'skill', 'agent']);
    assert.equal(Object.keys(ITEM_KIND_SPECS).length, 7);
    assert.equal(normalizeItemKind('template'), 'project');
    assert.equal(normalizeItemKind('ai'), 'model');

    const project = resolveInstallTarget('project', { folderName: 'Нотариат' });
    assert.equal(project.targetPath, '/PROJECTS/Нотариат');
    assert.equal(project.requiresRootBoss, true);
    const model = resolveInstallTarget('model', { folderName: 'Qwen3.8-Flash-Next' }, { provider: 'Local' });
    assert.equal(model.targetPath, '/MODELS/Local/Qwen3.8-Flash-Next');
    assert.equal(model.includesWeights, true);
    const skill = resolveInstallTarget('skill', { id: 'legal-check' }, { projectPath: '/PROJECTS/Фирма' });
    assert.equal(skill.targetPath, '/PROJECTS/Фирма/ai/skills/legal-check');
    const agent = resolveInstallTarget('agent', { id: 'reviewer' }, { projectPath: '/PROJECTS/Фирма' });
    assert.equal(agent.targetPath, '/PROJECTS/Фирма/ai/agents/reviewer.md');
    const role = resolveInstallTarget('role', { id: 'Юрист_по_гражданским_делам' }, { projectPath: '/PROJECTS/Фирма' });
    assert.equal(role.targetPath, '/PROJECTS/Фирма/Юрист_по_гражданским_делам');

    assert.equal(canInstallKind('project', { projectBoss: true }), false);
    assert.equal(canInstallKind('project', { rootBoss: true }), true);
    assert.equal(canInstallKind('role', { projectBoss: true }), true);
    assert.equal(canInstallKind('skill', { roleOwner: true }), true);
    assert.equal(canInstallKind('skill', { projectBoss: true, hasHandlers: true }), false);
    assert.equal(canInstallKind('plugin', { projectBoss: true, hasHandlers: true }), false);
});

test('5. Упаковка: роль без #security, модель с перечнем весов, валидация skill/agent', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'work-hub-pack-'));
    try {
        const roleDir = path.join(tmp, 'Бухгалтер');
        fs.mkdirSync(path.join(roleDir, '$role', 'ai'), { recursive: true });
        fs.writeFileSync(path.join(roleDir, '$role', 'class.js'), `export default { label: 'Бухгалтер', "#security": { USER: 'secret-uid', LINKS: [{ id: '/x', access: 'write' }] }, autonomyMode: 'autopilot' };\n`, 'utf-8');
        fs.writeFileSync(path.join(roleDir, '$role', 'ai', 'AGENT.md'), '# Бухгалтер\n', 'utf-8');
        fs.writeFileSync(path.join(roleDir, '$role', 'ai', 'memory.md'), 'private memory', 'utf-8');
        const packedRole = packModuleZip(roleDir, { kind: 'role', moduleId: 'accountant', version: '1.0.0' });
        const unpackDir = path.join(tmp, 'unpacked-role');
        unpackModuleBundle(packedRole.zipBuffer, unpackDir);
        const cls = fs.readFileSync(path.join(unpackDir, '$role', 'class.js'), 'utf-8');
        assert.ok(!cls.includes('secret-uid'));
        assert.ok(!cls.includes('#security'));
        assert.ok(!fs.existsSync(path.join(unpackDir, '$role', 'ai', 'memory.md')));
        assert.ok(fs.readFileSync(path.join(unpackDir, '$role', 'ai', 'AGENT.md'), 'utf-8').includes('Бухгалтер'));
        assert.match(stripPrivateRoleFields(`export default {\n  "#security": { USER: 'x' },\n  label: 'Y'\n}`), /label: 'Y'/);

        const modelDir = path.join(tmp, 'Qwen');
        fs.mkdirSync(path.join(modelDir, '$ai', '#weights'), { recursive: true });
        fs.writeFileSync(path.join(modelDir, '$ai', 'class.js'), `export default { label: 'Qwen', version: '1.0.0' };\n`, 'utf-8');
        fs.writeFileSync(path.join(modelDir, '$ai', '#weights', 'model.gguf'), Buffer.alloc(1024, 7));
        const weights = collectWeightFiles(modelDir);
        assert.equal(weights.length, 1);
        assert.equal(weights[0].path, '$ai/#weights/model.gguf');
        assert.match(weights[0].sha256, /^[0-9a-f]{64}$/);
        const packedModel = packModuleZip(modelDir, { kind: 'model', moduleId: 'qwen', version: '1.0.0' });
        assert.equal(packedModel.manifest.marketplace.weights.length, 1);
        assert.equal(packedModel.manifest.layers.weights, true);
        assert.equal(packedModel.zipBuffer.includes(Buffer.alloc(1024, 7)), false, 'веса не буферизуются в ZIP');

        const skillDir = path.join(tmp, 'Skill');
        fs.mkdirSync(skillDir, { recursive: true });
        fs.writeFileSync(path.join(skillDir, 'SKILL.md'), '# Skill\n', 'utf-8');
        assert.equal(validateKindPackage('skill', ['SKILL.md']).ok, true);
        assert.equal(validateKindPackage('agent', ['README.md']).ok, false);
        const packedSkill = packModuleZip(skillDir, { kind: 'skill', moduleId: 'legal-skill', version: '1.0.0' });
        assert.equal(packedSkill.installTarget.kind, 'skill');
    }
    finally {
        fs.rmSync(tmp, { recursive: true, force: true });
    }
});

test('6. Потоковая Range-отдача и докачка файла весов с проверкой SHA-256', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'work-hub-range-'));
    const filePath = path.join(tmp, 'weights.bin');
    const data = Buffer.from('0123456789abcdef'.repeat(1000), 'utf-8');
    fs.writeFileSync(filePath, data);
    const server = http.createServer(async (req, res) => {
        try {
            await streamFileWithRange(req, res, filePath, { contentType: 'application/octet-stream', downloadName: 'weights.bin' });
        }
        catch (err) {
            res.writeHead(500);
            res.end(String(err?.message || err));
        }
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    try {
        assert.deepEqual(parseRangeHeader('bytes=10-19', 100), { start: 10, end: 19, length: 10 });
        assert.deepEqual(parseRangeHeader('bytes=-5', 100), { start: 95, end: 99, length: 5 });
        const part = await fetch(`${base}/file`, { headers: { Range: 'bytes=100-199' } });
        assert.equal(part.status, 206);
        assert.equal(part.headers.get('content-range'), `bytes 100-199/${data.length}`);
        assert.equal(Buffer.from(await part.arrayBuffer()).toString('utf-8'), data.subarray(100, 200).toString('utf-8'));
        const bad = await fetch(`${base}/file`, { headers: { Range: `bytes=${data.length + 10}-` } });
        assert.equal(bad.status, 416);

        const target = path.join(tmp, 'download', 'weights.bin');
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(`${target}.part`, data.subarray(0, 1234));
        const downloaded = await downloadFileWithRange({
            url: `${base}/file`,
            targetPath: target,
            expectedSha256: (await import('node:crypto')).createHash('sha256').update(data).digest('hex'),
        });
        assert.equal(downloaded.ok, true);
        assert.equal(downloaded.resumed, true);
        assert.equal(downloaded.bytes, data.length);
        assert.equal(fs.readFileSync(target).equals(data), true);
    }
    finally {
        server.close();
        fs.rmSync(tmp, { recursive: true, force: true });
    }
});

test('7. Зависимости requires/бандлы и расширяемые стратегии монетизации', () => {
    const graph = resolveRequiresGraph({
        rootId: 'notary-project',
        requiresById: {
            'notary-project': ['dadata', 'cbr', 'qwen-local'],
            dadata: [],
            cbr: [],
            'qwen-local': [],
        },
        priceById: { dadata: 500, cbr: 0, 'qwen-local': 1500, 'notary-project': 3000 },
        bundleById: { 'notary-project': ['qwen-local'] },
    });
    assert.equal(graph.ok, true);
    assert.equal(graph.order[0], 'dadata');
    assert.ok(graph.order.indexOf('notary-project') === graph.order.length - 1);
    assert.deepEqual(graph.freeAutoInstall, ['cbr']);
    assert.deepEqual(graph.checkoutItems, ['dadata']);
    assert.equal(graph.checkoutTotal, 500);
    assert.equal(graph.items.find(i => i.moduleId === 'qwen-local').bundled, true);

    assert.ok(PRICING_STRATEGIES.includes('usage'));
    const free = normalizePricingPolicy({ model: 'free' }, { allowFree: true });
    assert.equal(free.price, 0);
    const trial = normalizePricingPolicy({ model: 'trial', price: 300, trialDays: 14 });
    assert.equal(trial.trialDays, 14);
    const usage = computePricingQuote({ model: 'usage', unit: 'per_request', unitPrice: 5 }, { usage: 10 });
    assert.equal(usage.amount, 50);
    registerPricingStrategy('seat_plus_usage', (src, base) => ({ model: 'seat_plus_usage', basePrice: base.price, custom: true }));
    const custom = normalizePricingPolicy({ model: 'seat_plus_usage', price: 200 });
    assert.equal(custom.custom, true);
    assert.equal(custom.model, 'seat_plus_usage');
});

test('8. Централизованный реестр серверов NODES: регистрация, видимость, аттестация и handshake', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'work-hub-nodes-'));
    try {
        const hub = createNodesRegistryHub({ dataDir: tmp });
        const keys = await import('node:crypto');
        const pair = keys.generateKeyPairSync('ed25519');
        const publicKey = pair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
        const reg = hub.registerNode({
            nodeId: 'node-a',
            origin: 'https://a.work.example',
            publicKey,
            label: 'Фирма А',
            inn: '7700000001',
            visibility: 'by_invite',
        });
        assert.equal(reg.ok, true);
        assert.equal(reg.node.fingerprint, reg.attestation.fingerprint);
        assert.equal(hub.verifyAttestation(reg.attestation).ok, true);
        const tampered = { ...reg.attestation, origin: 'https://evil.example' };
        assert.equal(hub.verifyAttestation(tampered).ok, false);
        assert.equal(verifyNodeAttestation(reg.attestation, reg.attestation.issuerPublicKey).ok, true);

        const pairB = keys.generateKeyPairSync('ed25519');
        const pubB = pairB.publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
        hub.registerNode({ nodeId: 'node-b', origin: 'https://b.work.example', publicKey: pubB, label: 'Фирма Б', visibility: 'public' });
        assert.equal(hub.searchNodes({ query: 'Фирма Б' }).nodes.length, 1);
        assert.equal(hub.searchNodes({ query: 'Фирма' }).nodes.length, 2);
        assert.throws(() => hub.registerNode({ nodeId: 'bad', origin: 'https://x.example', publicKey: 'not-a-key' }), /публичный ключ/);

        const req = hub.requestConnection({ fromNodeId: 'node-a', toNodeId: 'node-b', message: 'Подключимся' });
        assert.equal(req.request.status, 'pending');
        const approved = hub.confirmConnection({ requestId: req.request.requestId, nodeId: 'node-b', approve: true });
        assert.equal(approved.approve, true);
        assert.equal(approved.link.status, 'active');
        assert.equal(approved.peers.length, 2);
        assert.equal(hub.listLinks({ nodeId: 'node-a' }).links.length, 1);
        assert.equal(hub.heartbeat({ nodeId: 'node-a', publicKey }).ok, true);
        assert.throws(() => hub.heartbeat({ nodeId: 'node-a', publicKey: pubB }), /не совпадает/);
        assert.equal(hub.stats().total, 2);
    }
    finally {
        fs.rmSync(tmp, { recursive: true, force: true });
    }
});

test('9. Маркетплейс-хаб отдаёт файл весов модели потоково с Range и проверяет права', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'work-hub-market-'));
    const hub = createMarketplaceHub({ dataDir: path.join(tmp, 'data'), allowAutoGenerateKey: true, requireModeration: false });
    const server = http.createServer((req, res) => {
        hub.handleHttpRequest(req, res).catch(err => {
            res.writeHead(500);
            res.end(String(err?.message || err));
        });
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    try {
        const modDir = path.join(tmp, 'Qwen');
        fs.mkdirSync(path.join(modDir, '$ai', '#weights'), { recursive: true });
        fs.writeFileSync(path.join(modDir, '$ai', 'class.js'), `export default { label: 'Qwen', version: '1.0.0' };\n`, 'utf-8');
        const weightsBytes = Buffer.from('weights-data-'.repeat(200), 'utf-8');
        const packed = packModuleZip(modDir, {
            kind: 'model',
            moduleId: 'qwen-test',
            version: '1.0.0',
            price: 0,
            official: true,
            weights: [{ path: '$ai/#weights/model.gguf', size: weightsBytes.length, sha256: (await import('node:crypto')).createHash('sha256').update(weightsBytes).digest('hex') }],
        });
        const published = hub.publishModule({
            moduleId: 'qwen-test',
            kind: 'model',
            version: '1.0.0',
            label: 'Qwen',
            price: 0,
            official: true,
            authorAccountId: 'ACC-OFFICIAL',
            bundleBase64: packed.zipBase64,
            weights: [{
                path: '$ai/#weights/model.gguf',
                size: weightsBytes.length,
                sha256: (await import('node:crypto')).createHash('sha256').update(weightsBytes).digest('hex'),
                base64: weightsBytes.toString('base64'),
            }],
        });
        assert.equal(published.module.kind, 'model');
        assert.equal(published.module.weights.length, 1);
        hub.moderateModule({ moduleId: 'qwen-test', approve: true });
        const fileUrl = `${base}/api/marketplace/download/qwen-test/file?path=${encodeURIComponent('$ai/#weights/model.gguf')}&version=1.0.0`;
        const full = await fetch(fileUrl);
        assert.equal(full.status, 200);
        assert.equal(full.headers.get('accept-ranges'), 'bytes');
        assert.equal(Buffer.from(await full.arrayBuffer()).equals(weightsBytes), true);
        const partial = await fetch(fileUrl, { headers: { Range: 'bytes=0-9' } });
        assert.equal(partial.status, 206);
        assert.equal(Buffer.from(await partial.arrayBuffer()).toString('utf-8'), 'weights-da');
    }
    finally {
        server.close();
        hub.close();
        fs.rmSync(tmp, { recursive: true, force: true });
    }
});

test('10. Действие «Миграция WORK HUB»: перенос store/key, маршруты и self-test', async () => {
    const crypto = await import('node:crypto');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'work-hub-migrate-'));
    try {
        const sourceDir = path.join(tmp, 'source');
        fs.mkdirSync(sourceDir, { recursive: true });
        const pair = crypto.generateKeyPairSync('ed25519');
        fs.writeFileSync(path.join(sourceDir, 'authority-key.json'), JSON.stringify({
            privateKey: pair.privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64'),
            publicKey: pair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
        }));
        fs.writeFileSync(path.join(sourceDir, 'store.json'), JSON.stringify({
            accounts: { 'ACC-1': { accountId: 'ACC-1', email: 'client@example.ru' } },
            licenses: { 'LIC-1': { licenseId: 'LIC-1', ownerAccountId: 'ACC-1', seats: 10 } },
            orders: { 'ORD-1': { orderId: 'ORD-1', accountId: 'ACC-1', totalAmount: 100 } },
        }));
        const pluginFlags = [
            ['landing', 'publicPage'],
            ['licensing', 'licensingHub'],
            ['billing', 'billingHub'],
            ['marketplace', 'marketplaceHub'],
            ['support', 'supportHubPlugin'],
            ['nodes_registry', 'nodesRegistryHub'],
        ];
        const projectMeta = path.join(tmp, 'project-meta');
        const children = pluginFlags.map(([folder, flag]) => {
            const metaDir = path.join(tmp, 'project-meta', folder);
            const full = path.join(tmp, 'PROJECTS', 'work_hub', folder);
            fs.mkdirSync(path.join(full, '$plugin', 'handlers', 'http'), { recursive: true });
            fs.writeFileSync(path.join(full, '$plugin', 'handlers', 'http', 'index.js'), 'export async function handleHttp() { return true; }\n');
            return { id: folder, path: `/PROJECTS/work_hub/${folder}`, DATA: { [flag]: true, workHub: true }, meta_folder: { real_dir: metaDir }, children: [] };
        });
        const portalRole = { id: 'Клиент', path: '/PROJECTS/work_hub/Клиент', DATA: { portalRole: true }, meta_folder: { real_dir: path.join(tmp, 'project-meta', 'Клиент') }, children: [], init: Promise.resolve() };
        const project = { id: 'work_hub', path: '/PROJECTS/work_hub', DATA: { workHub: true }, meta_folder: { real_dir: projectMeta }, children: [...children, portalRole] };
        let savedRoutes = null;
        const root = {
            real_dir: tmp,
            DATA: { workHub: false },
            children: [project],
            async get_item(p) {
                if (p === project.path) return project;
                return null;
            },
            async http_routes_get() {
                return {
                    primaryHost: '',
                    routes: [
                        { id: 'work-cabinet', host: 'work.odant.org', pathPrefix: '/cabinet', target: '/PROJECTS/work_hub/licensing', page: 'cabinet', enabled: true, isolateSession: true },
                        { id: 'marketplace-showcase', host: 'market.odant.org', pathPrefix: '/', target: '/PROJECTS/work_hub/marketplace', page: 'showcase', enabled: true, isolateSession: true },
                        { id: 'nodes-registry-catalog', host: 'work.odant.org', pathPrefix: '/nodes', target: '/PROJECTS/work_hub/nodes_registry', page: 'catalog', enabled: true, isolateSession: true },
                        { id: 'billing-host', host: 'billing.odant.org', pathPrefix: '/', target: '/PROJECTS/work_hub/billing', enabled: true, isolateSession: true },
                        { id: 'custom-keep', host: 'example.org', pathPrefix: '/keep', target: '/PROJECTS/work_hub/landing', enabled: true },
                    ],
                };
            },
            async http_routes_save(params) { savedRoutes = params.post; return params.post; },
        };
        const dry = await runWorkHubMigration(root, { sourceDir, dryRun: true });
        assert.equal(dry.ok, true);
        assert.equal(dry.dryRun, true);
        assert.equal(dry.routes.primaryHost, WORK_HUB_PRIMARY_HOST);
        assert.equal(fs.existsSync(path.join(projectMeta, 'licensing', '#system', 'license-store', 'store.json')), false);
        assert.ok(dry.proxy.nginx.includes('proxy_buffering off'));

        const result = await runWorkHubMigration(root, { sourceDir });
        assert.equal(result.ok, true, 'self-test обработчиков должен пройти');
        assert.equal(result.migrated.store, true);
        assert.equal(result.migrated.authorityKey, true);
        assert.equal(result.authorityKeyVerified, true);
        assert.equal(result.counts.clients ?? result.counts.accounts, 1);
        assert.ok(savedRoutes, 'маршруты сохранены');
        assert.equal(savedRoutes.primaryHost, WORK_HUB_PRIMARY_HOST);
        assert.equal(savedRoutes.portalPath, '/PROJECTS/work_hub/Клиент', 'portalPath ведёт клиента в роль «Клиент»');
        assert.ok(savedRoutes.routes.some(r => r.host === 'work.odant.org' && r.pathPrefix === '/'));
        assert.ok(savedRoutes.routes.some(r => r.host === 'license.odant.org' && r.pathPrefix === '/api/license'));
        // Прежние page-маршруты cabinet/showcase/catalog удаляются, посторонние маршруты сохраняются
        for (const id of ['work-cabinet', 'marketplace-showcase', 'nodes-registry-catalog', 'billing-host'])
            assert.equal(savedRoutes.routes.some(r => r.id === id), false, `старый маршрут ${id} удалён активацией`);
        for (const r of savedRoutes.routes) {
            if (r.page)
                assert.equal(r.page, 'landing', `публичной страницей остаётся только landing (${r.id})`);
        }
        assert.ok(savedRoutes.routes.some(r => r.id === 'custom-keep'), 'посторонний маршрут не затронут');
        assert.ok(savedRoutes.routes.some(r => r.pathPrefix === '/api/marketplace'), 'API Маркетплейса сохранён');
        assert.ok(savedRoutes.routes.some(r => r.pathPrefix === '/api/network'), 'API NODES сохранён');
        assert.equal(result.selfTest.ok, true);
        const targetStore = path.join(projectMeta, 'licensing', '#system', 'license-store', 'store.json');
        assert.equal(fs.existsSync(targetStore), true);
        const repeat = await runWorkHubMigration(root, { sourceDir });
        assert.equal(repeat.migrated.store, false);
        assert.ok(repeat.skipped.some(s => s.includes('store.json')));
    }
    finally {
        fs.rmSync(tmp, { recursive: true, force: true });
    }
});

test('10.1. diagnoseWorkHub находит старые маршруты (billing-host и page cabinet/showcase/catalog), а work_hub_activate_routes их устраняет', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'work-hub-diag-routes-'));
    const cfgFile = path.join(tmp, 'http-routes.json');
    const project = { id: 'work_hub', path: '/PROJECTS/work_hub', DATA: { workHub: true }, children: [] };
    const initial = {
        primaryHost: WORK_HUB_PRIMARY_HOST,
        portalPath: '/PROJECTS/work_hub/cabinet',
        routes: [
            { id: 'workhub-work', host: 'work.odant.org', pathPrefix: '/', target: '/PROJECTS/work_hub/landing', page: 'landing', enabled: true, isolateSession: true },
            { id: 'billing-host', host: 'billing.odant.org', pathPrefix: '/', target: '/PROJECTS/work_hub/billing', enabled: true, isolateSession: true },
            { id: 'work-cabinet', host: 'work.odant.org', pathPrefix: '/cabinet', target: '/PROJECTS/work_hub/licensing', page: 'cabinet', enabled: true, isolateSession: true },
        ],
    };
    fs.writeFileSync(cfgFile, JSON.stringify(initial, null, 2), 'utf-8');
    setHttpRoutesConfigPath(cfgFile);
    resetHttpRoutesCache();
    try {
        const before = await diagnoseWorkHub(project, {});
        const finding = before.findings.find(f => f.code === 'hub_old_page_routes');
        assert.ok(finding, 'диагностика видит устаревшие маршруты');
        assert.equal(finding.fix?.method, 'work_hub_activate_routes');
        assert.equal(finding.fix?.safe, true);
        assert.ok(before.findings.some(f => f.code === 'hub_old_portal_path'), 'диагностика видит старый portalPath в cabinet');

        let saved = null;
        const root = {
            async http_routes_get() { return JSON.parse(fs.readFileSync(cfgFile, 'utf-8')); },
            async http_routes_save({ post }) { saved = post; return post; },
        };
        await activateWorkHubRoutes(root, project, {});
        assert.ok(saved, 'маршруты сохранены');
        assert.equal(saved.routes.some(r => r.id === 'billing-host'), false, 'billing-host удалён');
        assert.equal(saved.routes.some(r => r.id === 'work-cabinet'), false, 'старый page-маршрут удалён');
        assert.equal(saved.routes.some(r => r.host === 'billing.odant.org' && r.pathPrefix === '/'), false, 'корень billing.odant.org больше не публикуется');
        assert.ok(saved.routes.some(r => r.host === 'work.odant.org' && r.pathPrefix === '/' && r.page === 'landing'), 'landing сохранён');
        assert.equal(saved.portalPath, undefined, 'устаревший portalPath в cabinet очищен, если роль ещё не найдена');
        fs.writeFileSync(cfgFile, JSON.stringify(saved, null, 2), 'utf-8');
        resetHttpRoutesCache();
        const after = await diagnoseWorkHub(project, {});
        assert.equal(after.findings.some(f => f.code === 'hub_old_page_routes'), false, 'после активации находка исчезает');
        assert.equal(after.findings.some(f => f.code === 'hub_old_portal_path'), false, 'после активации старый portalPath исчезает');
    }
    finally {
        setHttpRoutesConfigPath('');
        resetHttpRoutesCache();
        fs.rmSync(tmp, { recursive: true, force: true });
    }
});

test('11. Миграция через API работающего сервера поддержки (backup/export) и локальный dataDir', async () => {
    const crypto = await import('node:crypto');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'work-hub-remote-'));
    const server = http.createServer((req, res) => {
        const chunks = [];
        req.on('data', c => chunks.push(c));
        req.on('end', () => {
            const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf-8')) : {};
            if (req.method === 'POST' && req.url === '/api/admin/login') {
                if (body.login === 'admin' && body.password === 'secret') {
                    res.writeHead(200, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({ token: 'adm_test_token' }));
                }
                else {
                    res.writeHead(401, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({ error: 'Неверный логин' }));
                }
                return;
            }
            if (req.method === 'GET' && req.url === '/api/admin/backup/export') {
                if (req.headers.authorization !== 'Bearer adm_test_token') {
                    res.writeHead(401, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({ error: 'Требуется авторизация' }));
                    return;
                }
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({
                    schema: 'ODANT-WORK-LICENSE-STORE-BACKUP-v1',
                    dataDir: path.join(tmp, 'remote-data'),
                    state: {
                        accounts: { 'ACC-R': { accountId: 'ACC-R', email: 'remote@example.ru' } },
                        licenses: { 'LIC-R': { licenseId: 'LIC-R', ownerAccountId: 'ACC-R', seats: 3 } },
                    },
                }));
                return;
            }
            res.writeHead(404);
            res.end();
        });
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const remoteUrl = `http://127.0.0.1:${server.address().port}`;
    try {
        const remoteDataDir = path.join(tmp, 'remote-data');
        fs.mkdirSync(remoteDataDir, { recursive: true });
        const pair = crypto.generateKeyPairSync('ed25519');
        fs.writeFileSync(path.join(remoteDataDir, 'authority-key.json'), JSON.stringify({
            privateKey: pair.privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64'),
            publicKey: pair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
        }));
        const backup = await fetchRemoteLicenseBackup({ remoteUrl, adminLogin: 'admin', adminPassword: 'secret' });
        assert.equal(backup.dataDir, remoteDataDir);
        assert.equal(Object.keys(backup.state.accounts).length, 1);
        await assert.rejects(() => fetchRemoteLicenseBackup({ remoteUrl, adminLogin: 'admin', adminPassword: 'bad' }), /Не удалось войти/);

        const projectMeta = path.join(tmp, 'project-meta');
        const licensingMeta = path.join(tmp, 'project-meta', 'licensing');
        const project = {
            id: 'work_hub',
            path: '/PROJECTS/work_hub',
            DATA: { workHub: true },
            meta_folder: { real_dir: projectMeta },
            children: [{
                id: 'licensing',
                path: '/PROJECTS/work_hub/licensing',
                DATA: { licensingHub: true },
                meta_folder: { real_dir: licensingMeta },
                children: [],
            }],
        };
        for (const folder of ['landing', 'licensing', 'billing', 'marketplace', 'support', 'nodes_registry']) {
            const dir = path.join(tmp, 'PROJECTS', 'work_hub', folder, '$plugin', 'handlers', 'http');
            fs.mkdirSync(dir, { recursive: true });
            fs.writeFileSync(path.join(dir, 'index.js'), 'export async function handleHttp(){return true;}\n');
        }
        const root = {
            real_dir: tmp,
            children: [project],
            async get_item(p) { return p === project.path ? project : null; },
            async http_routes_get() { return { primaryHost: '', routes: [] }; },
            async http_routes_save(params) { return params.post; },
        };
        // Source dir намеренно не указываем: миграция идёт через API и забирает store.json с сервера
        const dry = await runWorkHubMigration(root, {
            remoteUrl,
            adminLogin: 'admin',
            adminPassword: 'secret',
            dryRun: true,
            hosts: { supportHost: 'support.odant.org', marketplaceHost: 'market.odant.org', billingHost: 'billing.odant.org' },
        });
        assert.equal(dry.sourceMode, 'remote');
        assert.equal(dry.counts.accounts, 1);
        assert.equal(dry.authorityKeyVerified, true);
        const result = await runWorkHubMigration(root, {
            remoteUrl,
            adminLogin: 'admin',
            adminPassword: 'secret',
            hosts: { supportHost: 'support.odant.org', marketplaceHost: 'market.odant.org', billingHost: 'billing.odant.org' },
        });
        assert.equal(result.ok, true);
        assert.equal(result.migrated.store, true);
        assert.equal(result.migrated.authorityKey, true);
        assert.equal(fs.existsSync(path.join(licensingMeta, '#system', 'license-store', 'store.json')), true);
        assert.equal(fs.existsSync(path.join(licensingMeta, '#system', 'license-store', 'authority-key.json')), true);
    }
    finally {
        server.close();
        fs.rmSync(tmp, { recursive: true, force: true });
    }
});

test('12. class.js проекта WORK HUB и nodes_registry загружаются как data:-модули (сборка через ~)', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'work-hub-dataurl-'));
    try {
        const projectClassFile = path.join(hubRoot, '$project', 'class.js');
        const projectCode = fs.readFileSync(projectClassFile, 'utf-8');
        const projectMod = await import('data:text/javascript;base64,' + Buffer.from(projectCode, 'utf-8').toString('base64'));
        assert.equal(projectMod.default.workHub, true);
        assert.equal(typeof projectMod.default.work_hub_migrate, 'function');
        const fakeThis = { path: '/PROJECTS/mock', DATA: { workHub: true }, _isSysSession: () => true };
        await assert.rejects(
            () => projectMod.default.work_hub_migrate.call(fakeThis, {}),
            /Проект WORK HUB не найден/,
            'динамический импорт ядра из data:-модуля должен работать (ошибка не про резолв модуля)',
        );

        const nodesClassFile = path.join(hubRoot, 'nodes_registry', '$plugin', 'class.js');
        const nodesCode = fs.readFileSync(nodesClassFile, 'utf-8');
        const nodesMod = await import('data:text/javascript;base64,' + Buffer.from(nodesCode, 'utf-8').toString('base64'));
        assert.equal(nodesMod.default.nodesRegistryHub, true);
        const libDir = path.join(hubRoot, 'nodes_registry', '$plugin', 'lib');
        const fakeNodes = {
            meta_folder: { real_dir: tmp },
            DATA: { issuer: 'license.odant.org' },
            async get_item(rel) {
                if (rel === '~/lib/registry.js')
                    return { real_dir: libDir, id: 'registry.js' };
                return null;
            },
        };
        const stats = await nodesMod.default.nodes_registry_stats.call(fakeNodes);
        assert.equal(stats.ok, true);
        assert.equal(stats.protocol, 'WORK-NODES-REGISTRY-v1');
    }
    finally {
        fs.rmSync(tmp, { recursive: true, force: true });
    }
});

test('13. Автоматический ИИ-конвейер модерации: секреты, AST-анализ и финансовые сигналы', () => {
    const clean = moderateModuleFiles({
        kind: 'skill',
        files: [{ path: 'SKILL.md', text: '# Навык\nПолезная инструкция' }],
    });
    assert.equal(clean.decision, 'approve');

    const secret = moderateModuleFiles({
        kind: 'plugin',
        files: [{ path: '$plugin/class.js', text: 'const k = "sk-proj-123456789012345678901234567890";' }],
    });
    assert.equal(secret.decision, 'reject');
    assert.ok(secret.reasons.some(r => r.includes('Секрет')));

    const dangerous = moderateModuleFiles({
        kind: 'plugin',
        files: [{ path: '$plugin/handlers/http/index.js', text: 'import cp from "node:child_process"; export function handleHttp(){ eval("1"); }' }],
    });
    assert.equal(dangerous.decision, 'reject');
    assert.equal(dangerous.checks.serverCode, true);
    assert.ok(dangerous.reasons.some(r => r.includes('Опасный') || r.includes('Запрещённый')));

    const financial = moderateModuleFiles({
        kind: 'plugin',
        files: [{ path: '$plugin/handlers/http/index.js', text: 'export function handleHttp(){ return { privateKey: "x", withdraw: true }; }' }],
    });
    assert.equal(financial.decision, 'escalate');
});

test('14. WORK HUB: цвета плагинов magenta, статус optional, сид Маркетплейса по 7 видам и полный API кабинета', async () => {
    // Плагины WORK HUB не переопределяют color — наследуют magenta базового $plugin
    for (const plugin of ['landing', 'licensing', 'billing', 'marketplace', 'support', 'nodes_registry']) {
        const cls = fs.readFileSync(path.join(hubRoot, plugin, '$plugin', 'class.js'), 'utf-8');
        assert.ok(!/^\s*color:/m.test(cls), `плагин ${plugin} не должен переопределять color (должен наследовать magenta)`);
    }
    // licensing: поля ЮKassa опциональны; marketplace: без дублей ключа Ed25519
    const licCls = fs.readFileSync(path.join(hubRoot, 'licensing', '$plugin', 'class.js'), 'utf-8');
    assert.match(licCls, /id: 'yookassaShopId'[^\n]*optional: true/);
    assert.match(licCls, /id: 'yookassaSecretKey'[^\n]*optional: true/);
    const mpCls = fs.readFileSync(path.join(hubRoot, 'marketplace', '$plugin', 'class.js'), 'utf-8');
    assert.ok(!mpCls.includes("id: 'authorityPrivateKey'"), 'marketplace не дублирует секретное поле ключа в METADATA.STATIC');
    assert.ok(!mpCls.includes("id: 'authorityPublicKey'"), 'marketplace не дублирует публичное поле ключа в METADATA.STATIC');
    // module-status поддерживает декларативный optional: true (поведенческая проверка)
    const tmpOpt = fs.mkdtempSync(path.join(os.tmpdir(), 'work-hub-opt-'));
    try {
        const optItem = {
            type: '$plugin',
            path: '/PROJECTS/work_hub/licensing',
            meta_folder: { real_dir: tmpOpt },
            DATA: { METADATA: { STATIC: [{ id: 'yookassaShopId', label: 'ЮKassa Shop ID', optional: true }] } },
        };
        const st = evaluateModuleStatusSync(optItem, { rootDir: tmpOpt, localEnabled: true });
        assert.equal(st.status, 'green', 'незаполненное optional-поле не делает плагин серым');
    }
    finally {
        fs.rmSync(tmpOpt, { recursive: true, force: true });
    }
    // Полный API кабинета восстановлен в licensing/http-router (а не урезанная обёртка)
    const router = fs.readFileSync(path.join(hubRoot, 'licensing', '$plugin', 'lib', 'http-router.js'), 'utf-8');
    for (const route of ['/api/cabinet/servers/create', '/api/cabinet/profile', '/api/cabinet/orders/draft', '/api/cabinet/franchises/pay-installment', '/api/partners/reserve', '/api/tickets/', '/api/support/tickets/sync']) {
        assert.ok(router.includes(route), `в http-router licensing нет маршрута ${route}`);
    }
    assert.ok(!router.includes('/api/network/servers'), 'дубль /api/network удалён из licensing — его обслуживает nodes_registry');
    // Нет встроенных SMTP-секретов и небезопасных fallback-входов
    assert.ok(!/yandex\.ru[\s\S]*zifeomdqijldyece/i.test(router), 'в роутере не должно быть зашитых SMTP-учёток');
    assert.ok(!router.includes('body.email || body.accountId'), 'нельзя выдавать сессию/токен по одному email из тела запроса');
    assert.ok(!/console\.log\([^)]*code/i.test(router), 'одноразовые коды не должны писаться в лог');

    // Сид официального каталога: все 7 видов, бесплатно, без excludeFromDistro-пропуска дистрибутивных плагинов
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'work-hub-seed-'));
    const mp = createMarketplaceHub({ dataDir: path.join(tmp, 'market'), allowAutoGenerateKey: true, requireModeration: false });
    try {
        // Дерево WORK для сбора официальных товаров по метаданным узлов (реальные пути репозитория)
        const roleNames = ['Директор Хаба', 'Модератор Маркетплейса', 'Биллинг и Лицензии', 'Поддержка и Партнёры'];
        const classNames = ['Клиенты', 'Серверы', 'Лицензии', 'Заказы', 'Партнёры', 'Обращения'];
        const modelNames = ['Qwen3-ASR', 'Qwen3-TTS', 'Qwen3.8 27b'];
        const fakeWork = {
            real_dir: process.cwd(),
            children: [
                { id: '$server', type: '$server', real_dir: path.resolve('$server'), children: [] },
                {
                    id: 'PLUGINS', type: '$domain', DATA: { modulesContainer: true }, real_dir: path.resolve('PLUGINS'),
                    children: [
                        { id: 'content-factory', type: '$plugin', real_dir: path.resolve('PLUGINS', 'content-factory'), meta_folder: { real_dir: path.resolve('PLUGINS', 'content-factory', '$plugin') }, children: [] },
                    ],
                },
                {
                    id: 'PROJECTS', type: '$domain', real_dir: path.resolve('PROJECTS'),
                    children: [
                        {
                            id: 'work_hub', type: '$project', real_dir: hubRoot, DATA: { isProject: true, workHub: true },
                            children: [
                                ...roleNames.map(r => ({ id: r, type: '$role', real_dir: path.join(hubRoot, r), DATA: { isRole: true } })),
                                ...classNames.map(c => ({ id: c, type: '$catalog', real_dir: path.join(hubRoot, c), DATA: { hubEntity: c } })),
                                { id: 'licensing', type: '$plugin', real_dir: path.join(hubRoot, 'licensing'), DATA: { workHub: true } },
                            ],
                        },
                    ],
                },
                {
                    id: 'MODELS', type: '$domain', real_dir: path.resolve('MODELS'),
                    children: [
                        {
                            id: 'odant', type: '$provider', real_dir: path.resolve('MODELS', 'odant'),
                            children: modelNames.map(m => ({ id: m, type: '$ai', real_dir: path.resolve('MODELS', 'odant', m), $parent: { id: 'odant' } })),
                        },
                    ],
                },
            ],
        };
        const extraItems = await collectOfficialSeedItems({ rootDir: process.cwd(), work: fakeWork });
        assert.ok(extraItems.some(i => i.kind === 'role') && extraItems.some(i => i.kind === 'class') && extraItems.some(i => i.kind === 'model') && extraItems.some(i => i.kind === 'project') && extraItems.some(i => i.kind === 'skill') && extraItems.some(i => i.kind === 'agent'), 'сбор по дереву WORK находит все виды');
        assert.equal(extraItems.filter(i => i.kind === 'role').length, 4, 'в каталог попадают все 4 ИИ-роли проекта');
        const res = await mp.seedOfficialCatalog({
            modulesRootDir: path.resolve('PLUGINS'),
            absRepoRoot: process.cwd(),
            extraItems,
            defaultPrice: 0,
        });
        assert.ok(res.seededCount >= 15, `ожидалось не менее 15 официальных товаров, получено ${res.seededCount}`);
        const kinds = new Set(res.seeded.map(s => s.kind));
        for (const kind of MARKETPLACE_ITEM_KINDS)
            assert.ok(kinds.has(kind), `в стартовом каталоге нет ни одного товара вида ${kind}`);
        assert.ok(res.seeded.every(s => s.price === 0), 'официальные товары бесплатные (0 ₽)');
        assert.ok(!res.seeded.some(s => /duckduckgo|^process$|^register$/i.test(s.moduleId)), 'клиентские дистрибутивные плагины не публикуются');
        assert.ok(res.skipped.some(s => s.reason.includes('дистрибутив')), 'excludeFromDistro фильтр работает');
        assert.equal(res.seeded.filter(s => s.kind === 'role').length, 4, 'все 4 роли опубликованы');
        const catalog = mp.listCatalog({});
        assert.ok(catalog.items.length >= 15);
    }
    finally {
        try { mp.close?.(); } catch { /* ignore */ }
        fs.rmSync(tmp, { recursive: true, force: true });
    }
});

test('15. WORK HUB: HTTP-обработчики плагинов обслуживают API, а публичные страницы — это $handler-страницы', async () => {
    // 15.0. Внутренние рабочие места WORK HUB: субформы «Админки» (`$plugin/$folder/.../form/admin/<form>`)
    // с ролью BOSS; от портального клиента их дополнительно скрывает allowUse контейнера.
    for (const [plugin, form] of [['billing', 'billing-desk'], ['nodes_registry', 'nodes-desk'], ['marketplace', 'marketplace-hub']]) {
        const file = path.join(hubRoot, plugin, '$plugin', '$folder', '$class', '$structure', 'handlers', 'pages', 'form', 'admin', form, '$handler', 'class.js');
        assert.ok(fs.existsSync(file), `нет формы ${form} в плагине ${plugin}`);
        const src = fs.readFileSync(file, 'utf-8');
        assert.match(src, /roles:\s*\['BOSS'\]/, `форма ${form} доступна только BOSS`);
        assert.ok(!/<\/oa-icon>|<\/odant-icon>/.test(src), `в форме ${form} корректные парные теги <oda-icon>…</oda-icon>`);
    }

    const listen = async (handler) => {
        const server = http.createServer((req, res) => {
            Promise.resolve(handler(req, res)).catch(e => { res.writeHead(500); res.end(String(e)); });
        });
        await new Promise(r => server.listen(0, '127.0.0.1', r));
        return { server, base: `http://127.0.0.1:${server.address().port}` };
    };

    // 15.1. В handlers/http/index.js плагинов больше нет дублирующей отдачи HTML-страниц и static-pages
    for (const plugin of ['landing', 'marketplace', 'nodes_registry', 'licensing']) {
        const src = fs.readFileSync(path.join(hubRoot, plugin, '$plugin', 'handlers', 'http', 'index.js'), 'utf-8');
        assert.ok(!src.includes('static-pages'), `${plugin}/handlers/http не должен использовать static-pages`);
        assert.ok(!/index\.html/.test(src), `${plugin}/handlers/http не должен отдавать статические index.html`);
    }
    const landingSrv = await listen(landingHttp);
    try {
        assert.equal((await fetch(landingSrv.base + '/')).status, 404, 'страница landing отдаётся только через $handler и http-routes (page: landing)');
    }
    finally { landingSrv.server.close(); }

    // 15.2. Кабинет: API, аутентификация и запрет чужого доступа
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'work-hub-cabinet-'));
    const hub = createWorkSupportHub({ dataDir: path.join(tmp, 'license-store') });
    const srv = await listen((req, res) => hub.handleHttpRequest(req, res));
    try {
        const { base } = srv;
        const jsonHeaders = { 'Content-Type': 'application/json' };

        const cat = await fetch(base + '/api/catalog');
        const catJson = await cat.json();
        assert.equal(cat.status, 200);
        assert.ok(Array.isArray(catJson.regions) && catJson.regions.length > 50);

        // Небезопасные способы входа отключены
        const directLogin = await fetch(base + '/api/auth/login', { method: 'POST', headers: jsonHeaders, body: JSON.stringify({ email: 'owner@example.org' }) });
        assert.equal(directLogin.status, 410, 'прямой вход по одному email отключён');
        const byEmail = await fetch(base + '/api/cabinet/token', { method: 'POST', headers: jsonHeaders, body: JSON.stringify({ email: 'owner@example.org' }) });
        assert.equal(byEmail.status, 401, 'токен owk1 не выдаётся по одному email без сессии');
        const srvNoAuth = await fetch(base + '/api/cabinet/servers/create', { method: 'POST', headers: jsonHeaders, body: JSON.stringify({ email: 'owner@example.org', serverName: 'Чужой' }) });
        assert.equal(srvNoAuth.status, 401);
        const checkoutNoAuth = await fetch(base + '/api/cabinet/orders/draft', { method: 'POST', headers: jsonHeaders, body: JSON.stringify({ email: 'owner@example.org', ofertaAccepted: true, tier: 'business', addonSeats: 5, years: 1, paymentMethod: 'invoice' }) });
        assert.equal(checkoutNoAuth.status, 401, 'заказ без сессии невозможен даже с ofertaAccepted');

        // Два пользователя: владелец и посторонний
        const owner = hub.store.registerOrLoginUser({ email: 'owner@example.org', companyName: 'ООО Владелец', ofertaAccepted: true });
        const other = hub.store.registerOrLoginUser({ email: 'other@example.org', companyName: 'ООО Чужой', ofertaAccepted: true });
        const ownerHeaders = { ...jsonHeaders, Authorization: 'Bearer ' + owner.sessionKey };
        const otherHeaders = { ...jsonHeaders, Authorization: 'Bearer ' + other.sessionKey };

        const me = await fetch(base + '/api/auth/me', { headers: { Authorization: 'Bearer ' + owner.sessionKey } });
        assert.equal(me.status, 200);
        assert.equal((await me.json()).user.email, 'owner@example.org');

        const srvCreate = await fetch(base + '/api/cabinet/servers/create', { method: 'POST', headers: ownerHeaders, body: JSON.stringify({ serverName: 'Главный сервер' }) });
        assert.equal(srvCreate.status, 200);
        assert.equal((await srvCreate.json()).ok, true);

        const owk = await fetch(base + '/api/cabinet/token', { method: 'POST', headers: ownerHeaders, body: JSON.stringify({}) });
        const owkJson = await owk.json();
        assert.equal(owk.status, 200);
        assert.match(String(owkJson.token || owkJson.hubToken || ''), /^owk1\./);

        const draft = await fetch(base + '/api/cabinet/orders/draft', {
            method: 'POST', headers: ownerHeaders,
            body: JSON.stringify({ tier: 'business', addonSeats: 5, years: 1, paymentMethod: 'invoice' }),
        });
        const draftJson = await draft.json();
        assert.equal(draft.status, 200, JSON.stringify(draftJson));
        const orderId = draftJson.order?.orderId;
        assert.ok(orderId, 'черновик заказа создан');

        const foreignPay = await fetch(base + '/api/cabinet/orders/pay', { method: 'POST', headers: otherHeaders, body: JSON.stringify({ orderId, paymentMethod: 'invoice' }) });
        assert.equal(foreignPay.status, 403, 'чужой пользователь не может оплатить заказ владельца');
        const foreignCancel = await fetch(base + '/api/cabinet/orders/cancel', { method: 'POST', headers: otherHeaders, body: JSON.stringify({ orderId }) });
        assert.equal(foreignCancel.status, 403, 'чужой пользователь не может отменить заказ владельца');
        const invoiceNoAuth = await fetch(base + '/api/orders/' + encodeURIComponent(orderId) + '/invoice');
        assert.equal(invoiceNoAuth.status, 401, 'счёт недоступен без сессии');

        // Дубль /api/network в licensing отсутствует
        assert.equal((await fetch(base + '/api/network/stats')).status, 404);
    }
    finally {
        srv.server.close();
        try { hub.store?.close?.(); } catch { /* ignore */ }
        try { hub.yookassa?.close?.(); } catch { /* ignore */ }
        fs.rmSync(tmp, { recursive: true, force: true });
    }
});
