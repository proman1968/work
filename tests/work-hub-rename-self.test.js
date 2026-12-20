/**
 * WORK HUB: роль «Личный кабинет», очистка прежних каталогов миграцией и
 * выдача безлимитной Ed25519-лицензии самому серверу (`#system/license.json`).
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

test('Роль «Личный кабинет»: штатная роль клиента с доступом к 5 плагинам Хаба', () => {
    const roleFile = path.join(hubRoot, 'Личный кабинет', '$role', 'class.js');
    assert.ok(fs.existsSync(roleFile), 'есть роль «Личный кабинет»');
    const src = fs.readFileSync(roleFile, 'utf-8');
    assert.match(src, /label:\s*'Личный кабинет'/);
    assert.match(src, /USER:\s*'USERS'/);
    for (const plugin of ['licensing', 'billing', 'marketplace', 'support', 'nodes_registry'])
        assert.match(src, new RegExp(`/PROJECTS/work_hub/${plugin}`), `роль видит плагин ${plugin}`);
    assert.equal(fs.existsSync(path.join(hubRoot, 'Клиент')), false, 'прежняя роль «Клиент» переименована');
});

test('Клиентские формы роли «Личный кабинет»: 5 форм и клиентские методы плагинов', () => {
    const roleDir = path.join(hubRoot, 'Личный кабинет', '$role');
    const roleSrc = fs.readFileSync(path.join(roleDir, 'class.js'), 'utf-8');
    const forms = [
        ['my-licenses', 'client_my_licenses'],
        ['my-servers', 'client_my_servers'],
        ['my-wallet', 'client_wallet'],
        ['my-support', 'client_my_tickets'],
        ['marketplace-client', 'client_marketplace_catalog'],
    ];
    for (const [name, method] of forms) {
        const file = path.join(roleDir, 'handlers', 'pages', 'form', name, '$handler', 'class.js');
        assert.ok(fs.existsSync(file), `есть клиентская форма ${name}`);
        const src = fs.readFileSync(file, 'utf-8');
        assert.match(src, /component:\s*\{/);
        assert.match(src, new RegExp(`${method}|client_`), `форма ${name} вызывает клиентский метод`);
        assert.match(roleSrc, new RegExp(`client_[a-z_]+:\\s*'user'`), 'методы роли объявлены с доступом user');
    }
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
        for (const rel of ['Клиенты', 'Партнёры', 'Клиент', 'REGISTER/Кошельки work-wallet', 'REGISTER/Комиссия маркетплейса'])
            fs.mkdirSync(path.join(projectDir, ...rel.split('/')), { recursive: true });
        fs.mkdirSync(path.join(projectDir, 'REGISTER', 'Холд роялти авторов'), { recursive: true });
        fs.writeFileSync(path.join(projectDir, 'REGISTER', 'Холд роялти авторов', 'keep.txt'), 'ok');
        let resetCalled = false;
        const projectItem = {
            path: '/PROJECTS/work_hub',
            meta_folder: { real_dir: metaDir },
            reset() { resetCalled = true; },
        };
        const res = await cleanupRemovedHubPaths(projectItem);
        assert.equal(res.ok, true);
        assert.equal(res.removed.length, 5);
        assert.equal(fs.existsSync(path.join(projectDir, 'Клиенты')), false);
        assert.equal(fs.existsSync(path.join(projectDir, 'Клиент')), false);
        assert.equal(fs.existsSync(path.join(projectDir, 'REGISTER', 'Кошельки work-wallet')), false);
        assert.ok(fs.existsSync(path.join(projectDir, 'REGISTER', 'Холд роялти авторов', 'keep.txt')), 'нужные счета остаются');
        assert.equal(resetCalled, true);
    }
    finally {
        fs.rmSync(tmp, { recursive: true, force: true });
    }
});
