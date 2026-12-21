/**
 * WORK HUB: «Личный кабинет» из профильных плагинов (контейнер cabinet + 3 суб-формы в $role-ветках),
 * очистка прежних каталогов миграцией и выдача безлимитной Ed25519-лицензии самому серверу (`#system/license.json`).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { cleanupRemovedHubPaths, diagnoseWorkHub, ensureSelfUnlimitedLicense, syncHubAccountsToUsers } from '../sources/modules/work-hub/index.js';
import { evaluateLicenseState, loadLocalLicense } from '../sources/modules/license/index.js';
import { setHttpRoutesConfigPath, resetHttpRoutesCache } from '../sources/host/http-routes.js';

const hubRoot = path.resolve('PROJECTS/work_hub');

test('Личный кабинет: плагин-прослойка упразднён, субформы — в $role-ветках профильных плагинов', () => {
    assert.equal(fs.existsSync(path.join(hubRoot, 'cabinet')), false, 'плагин cabinet упразднён');
    assert.equal(fs.existsSync(path.join(hubRoot, 'Личный кабинет')), false, 'прежняя общая роль «Личный кабинет» удалена');
    const roleForm = (plugin, ...rest) => path.join(hubRoot, plugin, '$plugin', '$folder', '$class', '$structure', '$role', 'handlers', 'pages', 'form', 'cabinet', ...rest);
    for (const plugin of ['licensing', 'billing', 'marketplace']) {
        const container = path.join(roleForm(plugin, '$handler'), 'class.js');
        assert.ok(fs.existsSync(container), `есть форма-контейнер cabinet в $role-ветке плагина ${plugin}`);
        const contSrc = fs.readFileSync(container, 'utf-8');
        assert.match(contSrc, /layout:\s*'sidebar'/);
        assert.match(contSrc, /default:\s*true/);
        assert.match(contSrc, /portalRole/, 'контейнер кабинета виден только на портальной роли');
        assert.doesNotMatch(contSrc, /component:/, 'контейнер декларативный (work-subview-container)');
    }
    // Роль «Клиент» — портальная точка входа: allowAllUsers + portalRole + LINKS на профильные плагины
    const clientRole = fs.readFileSync(path.join(hubRoot, 'Клиент', '$role', 'class.js'), 'utf-8');
    assert.match(clientRole, /allowAllUsers:\s*true/);
    assert.match(clientRole, /portalRole:\s*true/);
    for (const plugin of ['licensing', 'billing', 'marketplace'])
        assert.match(clientRole, new RegExp(`/PROJECTS/work_hub/${plugin}`));
    assert.doesNotMatch(clientRole, /\/PROJECTS\/work_hub\/cabinet(?:['"]|\s|$)/);
});

test('Клиентские формы кабинета: 3 суб-формы в профильных плагинах, pluginSource и клиентские методы', () => {
    const forms = [
        ['licensing', 'my-servers', 'client_my_servers'],
        ['billing', 'my-wallet', 'client_wallet'],
        ['marketplace', 'marketplace-client', 'client_marketplace_catalog'],
    ];
    for (const [plugin, name, method] of forms) {
        const file = path.join(hubRoot, plugin, '$plugin', '$folder', '$class', '$structure', '$role', 'handlers', 'pages', 'form', 'cabinet', name, '$handler', 'class.js');
        assert.ok(fs.existsSync(file), `есть клиентская суб-форма ${name} в плагине ${plugin}`);
        const src = fs.readFileSync(file, 'utf-8');
        assert.match(src, /component:\s*\{/);
        assert.match(src, /get headerActions\(\)/, `суб-форма ${name} отдаёт действия в единый заголовок контейнера`);
        assert.doesNotMatch(src, /class="bar"/, `суб-форма ${name} без собственной шапки`);
        assert.match(src, /pluginSource/, `форма ${name} работает через плагин-источник (pluginSource)`);
        assert.match(src, new RegExp(`${method}|client_`), `форма ${name} вызывает клиентский метод`);
    }
    const serversSrc = fs.readFileSync(path.join(hubRoot, 'licensing', '$plugin', '$folder', '$class', '$structure', '$role', 'handlers', 'pages', 'form', 'cabinet', 'my-servers', '$handler', 'class.js'), 'utf-8');
    assert.match(serversSrc, /client_my_servers/);
    assert.match(serversSrc, /client_ticket_create/, '«Мои серверы»: обращение в поддержку по серверу');
    assert.match(serversSrc, /openServer/, '«Мои серверы»: лицензия открывается вторым слоем');
    assert.match(serversSrc, /← Мои серверы/, '«Мои серверы»: возврат на первый слой');
    const walletSrc = fs.readFileSync(path.join(hubRoot, 'billing', '$plugin', '$folder', '$class', '$structure', '$role', 'handlers', 'pages', 'form', 'cabinet', 'my-wallet', '$handler', 'class.js'), 'utf-8');
    assert.match(walletSrc, /client_wallet/);
    assert.match(walletSrc, /client_ticket_create/, '«Кошелёк»: обращение в поддержку по оплате');
    const checks = [
        ['licensing', ['client_profile', 'client_my_servers', 'client_ticket_create', 'client_server_create', 'client_server_rename', 'client_server_delete']],
        ['billing', ['client_wallet', 'client_wallet_topup', 'client_wallet_withdraw', 'client_ticket_create']],
        ['marketplace', ['client_marketplace_catalog', 'client_marketplace_buy']],
    ];
    for (const [plugin, methods] of checks) {
        const src = fs.readFileSync(path.join(hubRoot, plugin, '$plugin', 'class.js'), 'utf-8');
        for (const m of methods) {
            assert.match(src, new RegExp(`${m}:\\s*'user'`), `плагин ${plugin} объявляет ${m} с доступом user`);
            assert.match(src, new RegExp(`async\\s+${m}\\s*\\(`), `плагин ${plugin} реализует ${m}`);
        }
    }
});

test('syncHubAccountsToUsers: обрубок e-mail до @ не попадает в label, существующие профили дочищаются до полного e-mail', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'work-hub-labels-'));
    try {
        const email = 'g.shmonov@example.ru';
        const uid = crypto.createHash('sha256').update(email, 'utf8').digest('hex').slice(0, 16).toUpperCase();
        const dir = path.join(tmp, 'USERS', uid, '$user');
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, 'class.js'), `export default {\n    label: 'g.shmonov',\n    name: 'g.shmonov',\n    email: '${email}',\n};\n`, 'utf-8');
        const root = { real_dir: tmp, DATA: { users: 'USERS' } };
        const res = await syncHubAccountsToUsers(root, {
            accounts: { 'ACC-1': { accountId: 'ACC-1', email, name: 'g.shmonov' } },
        });
        assert.equal(res.updated, 1);
        const txt = fs.readFileSync(path.join(dir, 'class.js'), 'utf-8');
        assert.match(txt, new RegExp(`["']?label["']?\\s*:\\s*["']${email.replace(/\./g, '\\.')}["']`), 'label заменён полным e-mail');
        assert.doesNotMatch(txt, /["']?name["']?\s*:\s*["']g\.shmonov["']/, 'суррогатный name удалён');
        // Новый профиль: контакт-обрубок не становится подписью
        const email2 = 'bpyu@example.ru';
        const uid2 = crypto.createHash('sha256').update(email2, 'utf8').digest('hex').slice(0, 16).toUpperCase();
        await syncHubAccountsToUsers(root, {
            accounts: { 'ACC-2': { accountId: 'ACC-2', email: email2, name: 'bpyu' } },
        });
        const txt2 = fs.readFileSync(path.join(tmp, 'USERS', uid2, '$user', 'class.js'), 'utf-8');
        assert.match(txt2, new RegExp(`["']?label["']?\\s*:\\s*["']${email2.replace(/\./g, '\\.')}["']`), 'новый профиль подписан полным e-mail');
        assert.doesNotMatch(txt2, /["']?name["']?\s*:\s*["']bpyu["']/, 'суррогатный name не записан');
        // Существующий однострочный профиль с keys не ломается при замене label/name
        const email3 = 'one.line@example.ru';
        const uid3 = crypto.createHash('sha256').update(email3, 'utf8').digest('hex').slice(0, 16).toUpperCase();
        const dir3 = path.join(tmp, 'USERS', uid3, '$user');
        fs.mkdirSync(dir3, { recursive: true });
        fs.writeFileSync(path.join(dir3, 'class.js'),
            `export default { label: 'one.line', name: 'one.line', email: '${email3}', keys: { '1': 'PUB' } };\n`, 'utf-8');
        await syncHubAccountsToUsers(root, { accounts: { 'ACC-3': { accountId: 'ACC-3', email: email3, name: 'one.line' } } });
        const txt3 = fs.readFileSync(path.join(dir3, 'class.js'), 'utf-8');
        assert.match(txt3, new RegExp(`["']?label["']?\\s*:\\s*["']${email3.replace(/\./g, '\\.')}["']`));
        assert.match(txt3, /keys\s*:\s*\{\s*'1'\s*:\s*'PUB'\s*\}/, 'keys сохранены');
        const mod = await import('data:text/javascript;base64,' + Buffer.from(txt3, 'utf-8').toString('base64'));
        assert.equal(mod.default.label, email3);
        assert.equal(mod.default.keys['1'], 'PUB');
    }
    finally {
        fs.rmSync(tmp, { recursive: true, force: true });
    }
});

test('diagnoseWorkHub: полный e-mail в label — штатная подпись; синхронизация идемпотентна и снимает находку', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'work-hub-diag-users-'));
    const prevWork = globalThis.WORK;
    const cfgFile = path.join(tmp, 'http-routes.json');
    fs.writeFileSync(cfgFile, JSON.stringify({ primaryHost: 'license.odant.org', routes: [] }), 'utf-8');
    setHttpRoutesConfigPath(cfgFile);
    resetHttpRoutesCache();
    try {
        const email = 'diag.user@example.ru';
        const uid = crypto.createHash('sha256').update(email, 'utf8').digest('hex').slice(0, 16).toUpperCase();
        const userDir = path.join(tmp, 'USERS', uid, '$user');
        fs.mkdirSync(userDir, { recursive: true });
        fs.writeFileSync(path.join(userDir, 'class.js'), `export default {\n    label: 'diag.user',\n    name: 'diag.user',\n    email: '${email}',\n};\n`, 'utf-8');
        const licensingDir = path.join(tmp, 'work_hub', 'licensing', '$plugin');
        const storeDir = path.join(licensingDir, '#system', 'license-store');
        fs.mkdirSync(storeDir, { recursive: true });
        fs.writeFileSync(path.join(storeDir, 'store.json'), JSON.stringify({
            accounts: { 'ACC-DIAG': { accountId: 'ACC-DIAG', email, name: 'diag.user' } },
        }), 'utf-8');
        const licensingItem = {
            id: 'licensing',
            path: '/PROJECTS/work_hub/licensing',
            DATA: { licensingHub: true },
            meta_folder: { real_dir: licensingDir },
        };
        const projectMeta = path.join(tmp, 'work_hub', '$project');
        fs.mkdirSync(path.join(tmp, 'work_hub', '#system'), { recursive: true });
        fs.writeFileSync(path.join(tmp, 'work_hub', '#system', 'work.db'), '');
        const projectItem = {
            id: 'work_hub',
            path: '/PROJECTS/work_hub',
            DATA: { workHub: true },
            meta_folder: { real_dir: projectMeta },
            children: [licensingItem],
        };
        const rootItem = { real_dir: tmp, DATA: { users: 'USERS' } };
        globalThis.WORK = { ...rootItem, get_item: async p => (p === licensingItem.path ? licensingItem : null) };

        const before = await diagnoseWorkHub(projectItem, {});
        assert.ok(before.findings.some(f => f.code === 'hub_users_not_synced'), 'обрезок до @ диагностируется как отсутствие подписи');
        const first = await syncHubAccountsToUsers(rootItem, {
            accounts: { 'ACC-DIAG': { accountId: 'ACC-DIAG', email, name: 'diag.user' } },
        });
        assert.equal(first.updated, 1);
        const profileFile = path.join(userDir, 'class.js');
        const afterSync = fs.readFileSync(profileFile, 'utf-8');
        assert.match(afterSync, new RegExp(`["']?label["']?\\s*:\\s*["']${email.replace(/\./g, '\\.')}["']`));
        const second = await syncHubAccountsToUsers(rootItem, {
            accounts: { 'ACC-DIAG': { accountId: 'ACC-DIAG', email, name: 'diag.user' } },
        });
        assert.equal(second.updated, 0, 'повторная синхронизация не перезаписывает профиль');
        assert.equal(second.created, 0);
        assert.equal(fs.readFileSync(profileFile, 'utf-8'), afterSync, 'профиль после повторной синхронизации не меняется');
        const after = await diagnoseWorkHub(projectItem, {});
        assert.equal(after.findings.some(f => f.code === 'hub_users_not_synced'), false, 'полный e-mail — валидная подпись, находка снята');
    }
    finally {
        globalThis.WORK = prevWork;
        setHttpRoutesConfigPath('');
        resetHttpRoutesCache();
        fs.rmSync(tmp, { recursive: true, force: true });
    }
});

test('ensureSelfUnlimitedLicense: подписывает и сохраняет безлимитную лицензию сервера', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'work-hub-self-'));
    const prev = process.cwd();
    try {
        process.chdir(tmp);
        fs.mkdirSync(path.join(tmp, '#system'), { recursive: true });
        const pair = crypto.generateKeyPairSync('ed25519');
        const publicKey = pair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
        const privateKey = pair.privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64');
        fs.writeFileSync(path.join(tmp, '#system', 'hub-authority.json'), JSON.stringify({ publicKey }), 'utf-8');
        const rootItem = { real_dir: tmp, DATA: { users: 'USERS', '#security': { USER: '' } } };
        const licensingItem = { licensing_hub_signing_key: async () => ({ privateKey, publicKey }) };
        const res = await ensureSelfUnlimitedLicense(rootItem, licensingItem);
        assert.equal(res.ok, true);
        assert.equal(res.written, true);
        const licFile = path.join(tmp, '#system', 'license.json');
        const lic = loadLocalLicense(licFile, { systemDir: path.join(tmp, '#system') });
        assert.equal(lic.unlimited, true);
        assert.equal(lic.signatureValid, true);
        const state = evaluateLicenseState(lic);
        assert.equal(state.baseLicensed, true);
        assert.equal(state.unlimited, true);
        assert.equal(state.totalSeats, Number.MAX_SAFE_INTEGER);
        const again = await ensureSelfUnlimitedLicense(rootItem, licensingItem);
        assert.equal(again.ok, true);
        assert.equal(again.already, true, 'повторная выдача не перезаписывает действующую лицензию');
    }
    finally {
        process.chdir(prev);
        fs.rmSync(tmp, { recursive: true, force: true });
    }
});

test('cleanupRemovedHubPaths: убирает прежние каталоги и папку роли «Клиент»', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'work-hub-cleanup-'));
    try {
        const projectDir = path.join(tmp, 'work_hub');
        const metaDir = path.join(projectDir, '$project');
        fs.mkdirSync(metaDir, { recursive: true });
        for (const rel of [
            'Клиенты', 'Партнёры', 'Клиент', 'REGISTER/Кошельки work-wallet', 'REGISTER/Комиссия маркетплейса',
            // удалённые публичные страницы: проекта, плагина и $role-копия, старая роль «Личный кабинет»
            'Личный кабинет', '$project/handlers/pages/showcase',
            'licensing/$plugin/handlers/pages/cabinet',
            'Директор Хаба/$role/handlers/pages/cabinet',
            // упразднённый плагин-прослойка «Личный кабинет»
            'cabinet/$plugin',
        ])
            fs.mkdirSync(path.join(projectDir, ...rel.split('/')), { recursive: true });
        fs.mkdirSync(path.join(projectDir, 'REGISTER', 'Холд роялти авторов'), { recursive: true });
        fs.writeFileSync(path.join(projectDir, 'REGISTER', 'Холд роялти авторов', 'keep.txt'), 'ok');
        let resetCalled = false;
        const projectItem = {
            path: '/PROJECTS/work_hub',
            meta_folder: { real_dir: metaDir },
            children: [],
            reset() { resetCalled = true; },
        };
        const res = await cleanupRemovedHubPaths(projectItem);
        assert.equal(res.ok, true);
        assert.equal(res.removed.length, 9, 'удалены прежние каталоги/страницы и упразднённый плагин cabinet; новая роль «Клиент» не трогается');
        assert.equal(fs.existsSync(path.join(projectDir, 'Клиенты')), false);
        assert.ok(fs.existsSync(path.join(projectDir, 'Клиент')), 'роль «Клиент» (portalRole) остаётся');
        assert.equal(fs.existsSync(path.join(projectDir, 'Личный кабинет')), false, 'старая роль «Личный кабинет» удалена');
        assert.equal(fs.existsSync(path.join(projectDir, '$project', 'handlers', 'pages', 'showcase')), false, 'публичная страница проекта удалена');
        assert.equal(fs.existsSync(path.join(projectDir, 'licensing', '$plugin', 'handlers', 'pages', 'cabinet')), false, 'публичная страница плагина удалена');
        assert.equal(fs.existsSync(path.join(projectDir, 'cabinet')), false, 'упразднённый плагин cabinet удалён');
        assert.equal(fs.existsSync(path.join(projectDir, 'Директор Хаба', '$role', 'handlers', 'pages', 'cabinet')), false, 'публичная страница $role-копии удалена (метапапка роли определена по дереву)');
        assert.equal(fs.existsSync(path.join(projectDir, 'REGISTER', 'Кошельки work-wallet')), false);
        assert.ok(fs.existsSync(path.join(projectDir, 'REGISTER', 'Холд роялти авторов', 'keep.txt')), 'нужные счета остаются');
        assert.equal(resetCalled, true);
    }
    finally {
        fs.rmSync(tmp, { recursive: true, force: true });
    }
});
