/**
 * Сервер поддержки WORK на корневых плагинах `/PLUGINS`:
 *  - корневые плагины landing/licensing/billing/marketplace/support/nodes_registry;
 *  - отсутствие проекта work_hub и прикладных модулей в sources/;
 *  - классы данных внутри плагинов, универсальные API-маршруты, публичные страницы.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createNodesRegistryHub, verifyNodeAttestation } from '../PLUGINS/nodes_registry/$plugin/lib/registry.js';
import { buildCatalogRecordsFromStore } from '../PLUGINS/licensing/$plugin/lib/work-db-sync.js';
import { normalizeHttpRoutesConfig } from '../sources/host/http-routes.js';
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
} from '../sources/modules/marketplace/index.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const PLUGINS = ['landing', 'licensing', 'billing', 'marketplace', 'support', 'nodes_registry', 'tunnel_hub'];

test('1. Плагины сервера поддержки — в /PLUGINS, по умолчанию отключены и исключены из дистрибутива', () => {
    assert.equal(fs.existsSync(path.join(ROOT, 'PROJECTS', 'work_hub')), false, 'проект PROJECTS/work_hub удалён');
    assert.equal(fs.existsSync(path.join(ROOT, 'sources', 'modules', 'work-hub')), false, 'sources/modules/work-hub удалён');
    assert.equal(fs.existsSync(path.join(ROOT, 'CLASSES')), false, 'корневой раздел /CLASSES удалён');
    assert.equal(fs.existsSync(path.join(ROOT, 'USERS', '$user', 'class.js')), true, 'контейнер /USERS существует и принимает плагины/классы');
    for (const plugin of PLUGINS) {
        const dir = path.join(ROOT, 'PLUGINS', plugin, '$plugin');
        assert.ok(fs.existsSync(path.join(dir, 'class.js')), `нет class.js плагина ${plugin}`);
        assert.ok(fs.existsSync(path.join(dir, 'handlers', 'http', 'index.js')), `нет HTTP-обработчика ${plugin}`);
        const src = fs.readFileSync(path.join(dir, 'class.js'), 'utf-8');
        assert.match(src, /excludeFromDistro\s*:\s*true/, `${plugin}: excludeFromDistro`);
        assert.match(src, /disabled\s*:\s*true/, `${plugin}: по умолчанию disabled в репозитории`);
        assert.doesNotMatch(src, /\bworkHub\s*:/, `${plugin}: без привязки к проекту work_hub`);
    }
    // Классы данных живут внутри плагинов-владельцев
    for (const rel of [
        'PLUGINS/licensing/Серверы/$catalog/class.js',
        'PLUGINS/licensing/Лицензии/$catalog/class.js',
        'PLUGINS/licensing/Заказы/$catalog/class.js',
        'PLUGINS/support/Обращения/$catalog/class.js',
        'PLUGINS/marketplace/CATALOGS/Каталог модулей/$catalog/class.js',
        'PLUGINS/marketplace/CATALOGS/Покупки и лицензии/$catalog/class.js',
        'PLUGINS/billing/CATALOGS/Заявки на вывод/$catalog/class.js',
        'PLUGINS/billing/REGISTER/Выплаты авторам/$account/class.js',
        'PLUGINS/billing/OPERATIONS/Покупка модуля/$operation/class.js',
        'PLUGINS/tunnel_hub/Туннели/$catalog/class.js',
    ]) {
        assert.ok(fs.existsSync(path.join(ROOT, ...rel.split('/'))), `нет класса ${rel}`);
    }
    // Публичные страницы корня — в ветке $server; личные вкладки — в ветке $user
    for (const rel of [
        'PLUGINS/landing/$plugin/$folder/$class/$structure/$server/handlers/pages/landing/$handler/class.js',
        'PLUGINS/marketplace/$plugin/$folder/$class/$structure/$server/handlers/pages/marketplace/$handler/class.js',
        'PLUGINS/licensing/$plugin/$folder/$class/$structure/$user/handlers/pages/form/support/my-servers/$handler/class.js',
        'PLUGINS/tunnel_hub/$plugin/$folder/$class/$structure/$user/handlers/pages/form/support/my-tunnels/$handler/class.js',
        'PLUGINS/billing/$plugin/$folder/$class/$structure/$user/handlers/pages/form/support/my-wallet/$handler/class.js',
        'PLUGINS/marketplace/$plugin/$folder/$class/$structure/$user/handlers/pages/form/support/my-products/$handler/class.js',
    ]) {
        assert.ok(fs.existsSync(path.join(ROOT, ...rel.split('/'))), `нет файла ${rel}`);
    }
    assert.match(fs.readFileSync(path.join(ROOT, 'PLUGINS/landing/$plugin/$folder/$class/$structure/$server/handlers/pages/landing/$handler/class.js'), 'utf-8'), /public:\s*true/);
    assert.match(fs.readFileSync(path.join(ROOT, 'PLUGINS/marketplace/$plugin/$folder/$class/$structure/$server/handlers/pages/marketplace/$handler/class.js'), 'utf-8'), /public:\s*true/);
    // Кабинетная роль «Клиент» и контейнеры cabinet упразднены
    assert.equal(fs.existsSync(path.join(ROOT, 'PLUGINS', 'licensing', '$plugin', '$folder', '$class', '$structure', '$role')), false);
    assert.equal(fs.existsSync(path.join(ROOT, 'PLUGINS', 'billing', '$plugin', '$folder', '$class', '$structure', '$role')), false);
    assert.equal(fs.existsSync(path.join(ROOT, 'PLUGINS', 'marketplace', '$plugin', '$folder', '$class', '$structure', '$role')), false);
});

test('2. Активаторы маршрутов плагинов создают универсальные host:* API-маршруты без прикладных доменов и заменяют старые дубли', async () => {
    let currentRoutes = [
        { id: 'workhub-primary-api-license', host: 'license.odant.org', pathPrefix: '/api/license', target: '/PROJECTS/work_hub/licensing', handler: 'handlers/http/index.js', enabled: true, isolateSession: true },
        { id: 'workhub-work-api-license', host: 'work.odant.org', pathPrefix: '/api/license', target: '/PROJECTS/work_hub/licensing', handler: 'handlers/http/index.js', enabled: true, isolateSession: true },
        { id: 'legacy-billing', host: 'license.odant.org', pathPrefix: '/api/billing', target: '/PROJECTS/work_hub/billing', handler: 'handlers/http/index.js', enabled: true, isolateSession: true },
        { id: 'stale-marketplace', host: 'support.odant.org', pathPrefix: '/api/marketplace', target: '/PROJECTS/work_hub/marketplace', handler: 'handlers/http/index.js', enabled: true, isolateSession: true },
    ];
    const prevWork = globalThis.WORK;
    globalThis.WORK = {
        assertAccess: async () => true,
        http_routes_get: async () => ({ routes: currentRoutes.map(r => ({ ...r })) }),
        http_routes_save: async ({ post }) => {
            currentRoutes = normalizeHttpRoutesConfig(post).routes;
            return { routes: currentRoutes };
        },
    };
    const load = async rel => (await import(new URL('../' + rel, import.meta.url).href)).default;
    const ctx = (p, extra = {}) => ({ path: p, DATA: {}, constructor: { ACCESS_LEVEL: { BOSS: 100 } }, ...extra });
    try {
        const licensing = await load('PLUGINS/licensing/$plugin/class.js');
        const billing = await load('PLUGINS/billing/$plugin/class.js');
        const marketplace = await load('PLUGINS/marketplace/$plugin/class.js');
        const support = await load('PLUGINS/support/$plugin/class.js');
        const nodes = await load('PLUGINS/nodes_registry/$plugin/class.js');
        const tunnelHub = await load('PLUGINS/tunnel_hub/$plugin/class.js');
        const supportItem = {
            path: '/PLUGINS/support',
            DATA: { supportHubPlugin: true },
            support_activate_routes: (params) => support.support_activate_routes.call(ctx('/PLUGINS/support'), params),
        };
        const licRes = await licensing.support_activate_routes.call(ctx('/PLUGINS/licensing', {
            $parent: { children: [supportItem] },
        }), {});
        assert.ok(Array.isArray(licRes.activatedPrefixes) && licRes.activatedPrefixes.includes('/api/license'));
        assert.equal(licRes.support?.active, true, 'licensing каскадно активирует активный support');
        assert.deepEqual(licRes.support?.prefixes, ['/api/support', '/api/tickets', '/api/bots', '/api/remote-relay']);
        await billing.billing_activate_routes.call(ctx('/PLUGINS/billing'), {});
        await marketplace.hub_activate_routes.call(ctx('/PLUGINS/marketplace'), {});
        await nodes.nodes_registry_activate_routes.call(ctx('/PLUGINS/nodes_registry'), {});
        await tunnelHub.tunnel_hub_activate_routes.call(ctx('/PLUGINS/tunnel_hub'), {});
        const desk = (await import(new URL('../PLUGINS/licensing/$plugin/$folder/$class/$structure/$server/handlers/pages/form/admin/support-desk/$handler/class.js', import.meta.url).href)).default;
        assert.equal(typeof desk.component.activateRoutes, 'function');
        assert.match(desk.component.template, /@tap="activateRoutes\(\)"[^>]*>Активировать маршруты/);
        assert.doesNotMatch(desk.component.activateRoutes.toString(), /\/PLUGINS\/|\/api\//, 'кнопка не знает путь соседнего плагина и список маршрутов');
        const calls = [];
        const deskCtx = {
            busy: false, error: '', notice: '',
            pluginSource: {
                fetch: async (m) => {
                    calls.push('licensing:' + m);
                    return {
                        ok: true,
                        activatedPrefixes: ['/api/license', '/api/auth'],
                        support: { active: true, prefixes: ['/api/support', '/api/agent'] },
                    };
                },
            },
        };
        await desk.component.activateRoutes.call(deskCtx);
        assert.deepEqual(calls, ['licensing:support_activate_routes']);
        assert.equal(deskCtx.busy, false);
        assert.match(deskCtx.notice, /\/api\/license, \/api\/auth, \/api\/support, \/api\/agent/);
        const deskCtxOff = {
            busy: false, error: '', notice: '',
            pluginSource: {
                fetch: async () => ({ ok: true, activatedPrefixes: ['/api/license'], support: { active: false, prefixes: [] } }),
            },
        };
        await desk.component.activateRoutes.call(deskCtxOff);
        assert.match(deskCtxOff.notice, /не активен/);
    }
    finally {
        globalThis.WORK = prevWork;
    }
    assert.ok(currentRoutes.length >= 10);
    for (const r of currentRoutes) {
        assert.equal(r.host, '*', `маршрут ${r.id}: единый домен`);
        assert.equal(r.isolateSession, false, `маршрут ${r.id}: без жёсткой изоляции сессии`);
        assert.ok(String(r.pathPrefix).startsWith('/api/') || String(r.pathPrefix).startsWith('/pay/'), `маршрут ${r.id}: только API/платёжный префикс`);
        assert.equal(r.page, undefined, `маршрут ${r.id}: публичные страницы — не через таблицу маршрутов`);
    }
    for (const pfx of ['/api/license', '/api/auth', '/api/billing', '/api/wallet', '/api/marketplace', '/api/support', '/api/network', '/api/tunnel']) {
        const matches = currentRoutes.filter(r => r.pathPrefix === pfx);
        assert.equal(matches.length, 1, `есть ровно один маршрут ${pfx} (старые дубли заменены)`);
        assert.equal(matches[0].target.startsWith('/PROJECTS/work_hub'), false, `${pfx}: старый work_hub не остался`);
    }
    assert.equal(currentRoutes.some(r => String(r.target || '').startsWith('/PROJECTS/work_hub')), false, 'старые маршруты work_hub полностью заменены');
});

test('3. Данные licensing: плоская проекция для 6 каталогов и обращений', () => {
    const records = buildCatalogRecordsFromStore({
        accounts: { 'ACC-1': { accountId: 'ACC-1', email: 'a@b.ru', organization: 'ООО Тест' } },
        networkServers: { srv1: { serverId: 'srv1', label: 'Сервер 1', publicOrigin: 'https://s1.example', nodeFingerprint: 'AA-BB' } },
        licenses: { lic1: { licenseId: 'lic1', ownerAccountId: 'ACC-1', sku: 'PAK', seats: 10, perpetual: true, status: 'active' } },
        orders: { ord1: { orderId: 'ord1', accountId: 'ACC-1', totalAmount: 5000000, status: 'paid' } },
        partners: { p1: { partnerId: 'p1', company: 'Партнёр', region: 'Рязанская область' } },
        tickets: { t1: { ticketId: 't1', subject: 'Вопрос', channel: 'telegram', status: 'open' } },
    });
    assert.equal(records['Клиенты'].length, 1);
    assert.equal(records['Серверы'][0].serverId, 'srv1');
    assert.ok(records['Серверы'].some(s => s.serverId === 'lic1' && s.label === 'lic1'));
    assert.equal(records['Лицензии'][0].seats, 10);
    assert.equal(records['Заказы'][0].amount, 5000000);
    assert.equal(records['Партнёры'][0].company, 'Партнёр');
    assert.equal(records['Обращения'][0].channel, 'telegram');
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
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'work-support-pack-'));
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

test('6. Единая «Поддержка» $user и офисный плагин Office: структура, порядок и активность по умолчанию', () => {
    const supportBase = path.join(ROOT, '$server/$folder/$class/$structure/$user/handlers/pages/form/support');
    const containerSrc = fs.readFileSync(path.join(supportBase, '$handler/class.js'), 'utf-8');
    assert.match(containerSrc, /label:\s*'Поддержка WORK'/);
    assert.match(containerSrc, /icon:\s*'odant:logo'/);
    assert.match(containerSrc, /layout:\s*'sidebar'/, 'form/support — контейнер с боковым меню');
    assert.doesNotMatch(containerSrc, /\bhidden\s*:\s*true\b/, 'form/support виден в шапке $user');
    assert.equal(fs.existsSync(path.join(supportBase, 'tickets')), false, 'дублирующая субформа tickets удалена');
    const analyticsSrc = fs.readFileSync(path.join(supportBase, 'analytics/$handler/class.js'), 'utf-8');
    assert.match(analyticsSrc, /\border:\s*10\b/, 'аналитика — единственная вкладка (order 10)');
    assert.match(analyticsSrc, /label:\s*'Обращения в поддержку'/);
    assert.match(analyticsSrc, /icon:\s*'odant:logo'/);
    assert.equal(fs.existsSync(path.join(ROOT, '$server/$folder/$class/$structure/$user/handlers/pages/form/system/support')), false, 'старая папка system/support удалена');
    for (const [rel, order] of [
        ['PLUGINS/licensing/$plugin/$folder/$class/$structure/$user/handlers/pages/form/support/my-servers/$handler/class.js', 20],
        ['PLUGINS/tunnel_hub/$plugin/$folder/$class/$structure/$user/handlers/pages/form/support/my-tunnels/$handler/class.js', 25],
        ['PLUGINS/billing/$plugin/$folder/$class/$structure/$user/handlers/pages/form/support/my-wallet/$handler/class.js', 30],
        ['PLUGINS/marketplace/$plugin/$folder/$class/$structure/$user/handlers/pages/form/support/my-products/$handler/class.js', 40],
    ]) {
        const src = fs.readFileSync(path.join(ROOT, ...rel.split('/')), 'utf-8');
        assert.match(src, new RegExp(`\\border:\\s*${order}\\b`), `${rel}: order ${order}`);
    }

    const officeClass = fs.readFileSync(path.join(ROOT, 'PLUGINS/Office/$plugin/class.js'), 'utf-8');
    assert.match(officeClass, /\blabel:\s*'Офис'/);
    assert.match(officeClass, /\bcategory:\s*'Офис'/);
    assert.match(officeClass, /\bicon:\s*'carbon:calendar'/);
    assert.match(officeClass, /\bexcludeFromDistro:\s*true/);
    assert.doesNotMatch(officeClass, /\bdisabled\s*:\s*true\b/, 'Office активен по умолчанию');
    for (const rel of [
        'PLUGINS/Office/$plugin/$folder/$class/$structure/handlers/pages/form/calendar/$handler/class.js',
        'PLUGINS/Office/$plugin/$folder/$class/$structure/handlers/pages/form/email/$handler/class.js',
        'PLUGINS/Office/$plugin/$folder/$class/$structure/$user/handlers/pages/form/calendar/$handler/class.js',
        'PLUGINS/Office/$plugin/$folder/$class/$structure/$user/handlers/pages/form/email/$handler/class.js',
    ]) {
        assert.ok(fs.existsSync(path.join(ROOT, ...rel.split('/'))), `Office: есть ${rel}`);
    }
    assert.equal(fs.existsSync(path.join(ROOT, '$server/$folder/$class/$structure/handlers/pages/form/calendar')), false, 'calendar перенесён из ядра в Office');
    assert.equal(fs.existsSync(path.join(ROOT, '$server/$folder/$class/$structure/handlers/pages/form/email')), false, 'email перенесён из ядра в Office');
    const mailCore = fs.readFileSync(path.join(ROOT, 'sources/server/class/mail-calendar.js'), 'utf-8');
    assert.doesNotMatch(mailCore, /\$server\/\$folder\/\$class\/\$structure\/handlers\/pages\/form\/email/, 'mailRefresh без жёсткого пути старой формы');
    assert.match(mailCore, /import\('imapflow'\)/, 'IMAP-движок перенесён в ядро mail-calendar.js');
});

test('7. Реестр серверов NODES: регистрация, видимость, аттестация и handshake', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'work-support-nodes-'));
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
        assert.deepEqual(parseRangeHeader('bytes=0-9', 100), { start: 0, end: 9, length: 10 });
    }
    finally {
        fs.rmSync(tmp, { recursive: true, force: true });
    }
});
