/**
 * WORK HUB: плагин «Личный кабинет» (общая форма-контейнер + 5 суб-форм), очистка
 * прежних каталогов миграцией и выдача безлимитной Ed25519-лицензии самому серверу (`#system/license.json`).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { cleanupRemovedHubPaths, ensureSelfUnlimitedLicense } from '../sources/modules/work-hub/index.js';
import { evaluateLicenseState, loadLocalLicense } from '../sources/modules/license/index.js';

const hubRoot = path.resolve('PROJECTS/work_hub');

test('Плагин «Личный кабинет»: доступен всем вошедшим, общая форма-контейнер с 5 суб-формами', () => {
    const pluginDir = path.join(hubRoot, 'cabinet', '$plugin');
    const pluginFile = path.join(pluginDir, 'class.js');
    assert.ok(fs.existsSync(pluginFile), 'есть плагин cabinet ($plugin)');
    const src = fs.readFileSync(pluginFile, 'utf-8');
    assert.match(src, /label:\s*'Личный кабинет'/);
    assert.match(src, /allowAllUsers:\s*true/);
    assert.match(src, /cabinetHub:\s*true/);
    const formRoot = path.join(pluginDir, '$folder', '$class', '$structure', 'handlers', 'pages', 'form', 'cabinet');
    const container = path.join(formRoot, '$handler', 'class.js');
    assert.ok(fs.existsSync(container), 'есть форма-контейнер cabinet в ветке $plugin/$folder');
    assert.equal(fs.existsSync(path.join(pluginDir, 'handlers', 'pages', 'form', 'cabinet')), false, 'старая форма в корне плагина удалена');
    const contSrc = fs.readFileSync(container, 'utf-8');
    assert.match(contSrc, /layout:\s*'sidebar'/);
    assert.match(contSrc, /default:\s*true/);
    assert.doesNotMatch(contSrc, /component:/, 'контейнер декларативный (work-subview-container)');
    assert.equal(fs.existsSync(path.join(hubRoot, 'Личный кабинет')), false, 'прежняя общая роль «Личный кабинет» удалена');
    // Роль «Клиент» — новая клиентская точка входа клиента (allowAllUsers + portalRole + LINKS на cabinet)
    const clientRole = fs.readFileSync(path.join(hubRoot, 'Клиент', '$role', 'class.js'), 'utf-8');
    assert.match(clientRole, /allowAllUsers:\s*true/);
    assert.match(clientRole, /portalRole:\s*true/);
    assert.match(clientRole, /\/PROJECTS\/work_hub\/cabinet/);
});

test('Клиентские формы «Личного кабинета»: 5 суб-форм, headerActions и клиентские методы плагинов', () => {
    const pluginDir = path.join(hubRoot, 'cabinet', '$plugin');
    const pluginSrc = fs.readFileSync(path.join(pluginDir, 'class.js'), 'utf-8');
    const forms = [
        ['my-licenses', 'client_my_licenses'],
        ['my-servers', 'client_my_servers'],
        ['my-wallet', 'client_wallet'],
        ['my-support', 'client_my_tickets'],
        ['marketplace-client', 'client_marketplace_catalog'],
    ];
    for (const [name, method] of forms) {
        const file = path.join(pluginDir, '$folder', '$class', '$structure', 'handlers', 'pages', 'form', 'cabinet', name, '$handler', 'class.js');
        assert.ok(fs.existsSync(file), `есть клиентская суб-форма ${name}`);
        const src = fs.readFileSync(file, 'utf-8');
        assert.match(src, /component:\s*\{/);
        assert.match(src, /get headerActions\(\)/, `суб-форма ${name} отдаёт действия в единый заголовок контейнера`);
        assert.doesNotMatch(src, /class="bar"/, `суб-форма ${name} без собственной шапки`);
        assert.match(src, new RegExp(`${method}|client_`), `форма ${name} вызывает клиентский метод`);
    }
    assert.match(pluginSrc, /client_[a-z_]+:\s*'user'/, 'методы плагина объявлены с доступом user');
    for (const method of forms.map(([, m]) => m))
        assert.match(pluginSrc, new RegExp(`async\\s+${method}\\s*\\(`), `плагин cabinet делегирует ${method}`);
    const checks = [
        ['licensing', ['client_my_licenses', 'client_my_servers', 'client_my_tickets', 'client_profile']],
        ['billing', ['client_wallet', 'client_wallet_topup', 'client_wallet_withdraw']],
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
        assert.equal(res.removed.length, 8, 'удалены прежние каталоги/страницы; новая роль «Клиент» не трогается');
        assert.equal(fs.existsSync(path.join(projectDir, 'Клиенты')), false);
        assert.ok(fs.existsSync(path.join(projectDir, 'Клиент')), 'роль «Клиент» (portalRole) остаётся');
        assert.equal(fs.existsSync(path.join(projectDir, 'Личный кабинет')), false, 'старая роль «Личный кабинет» удалена');
        assert.equal(fs.existsSync(path.join(projectDir, '$project', 'handlers', 'pages', 'showcase')), false, 'публичная страница проекта удалена');
        assert.equal(fs.existsSync(path.join(projectDir, 'licensing', '$plugin', 'handlers', 'pages', 'cabinet')), false, 'публичная страница плагина удалена');
        assert.equal(fs.existsSync(path.join(projectDir, 'Директор Хаба', '$role', 'handlers', 'pages', 'cabinet')), false, 'публичная страница $role-копии удалена (метапапка роли определена по дереву)');
        assert.equal(fs.existsSync(path.join(projectDir, 'REGISTER', 'Кошельки work-wallet')), false);
        assert.ok(fs.existsSync(path.join(projectDir, 'REGISTER', 'Холд роялти авторов', 'keep.txt')), 'нужные счета остаются');
        assert.equal(resetCalled, true);
    }
    finally {
        fs.rmSync(tmp, { recursive: true, force: true });
    }
});
