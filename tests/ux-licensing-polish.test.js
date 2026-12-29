/**
 * Регрессионные тесты по доработкам UX дерева, хлебных крошек, действий «Дистрибутив»
 * и потока лицензирования / ЛК («Мои серверы», HWID, legacy hubUrl).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { evaluateModuleStatusSync } from '../sources/server/class/module-status.js';
import { bindOwnerTokenAndSync, syncWithLicenseHub } from '../sources/modules/license/index.js';
import { LicenseStore } from '../PLUGINS/licensing/$plugin/lib/store.js';
import {
    DEFAULT_SUPPORT_HUB_URL,
    parseOwnerAccessToken,
} from '../PLUGINS/licensing/$plugin/lib/crypto.js';

const ROOT = process.cwd();

test('module-status: allowUse === false на $class переводит узел в gray («не настроен»)', () => {
    const fakePlugin = {
        type: '$plugin',
        path: '/PLUGINS/DemoPlugin',
        DATA: { allowUseReason: 'Укажите API-ключ в свойствах' },
    };
    const st = evaluateModuleStatusSync(fakePlugin, {
        rootDir: ROOT,
        localEnabled: true,
        systemBlocked: false,
        allowUse: false,
    });
    assert.equal(st.status, 'gray');
    assert.equal(st.configured, false);
    assert.equal(st.reason, 'Укажите API-ключ в свойствах');
});

test('licensing store: legacy publicOrigin (work.odant.org) переводится на license.odant.org, ensureUserServerByHwid и защита от чужого HWID', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'work-lic-polish-'));
    try {
        const store = new LicenseStore({
            dataDir: tmpDir,
            publicOrigin: 'https://work.odant.org',
        });
        assert.equal(store.getEffectiveHubUrl(), DEFAULT_SUPPORT_HUB_URL);
        assert.equal(store._resolveTargetHubUrl('https://work.odant.org'), DEFAULT_SUPPORT_HUB_URL);

        const reg = store.registerOrLoginUser({ email: 'owner@example.com', companyName: 'ООО Тест' });
        assert.ok((reg?.user?.email || reg?.email) === 'owner@example.com');

        // 1. Авто-регистрация по HWID
        const ens1 = store.ensureUserServerByHwid('owner@example.com', {
            hwid: 'PAK-1111-2222-3333',
            serverName: 'Офис-1',
        });
        assert.equal(ens1.ok, true);
        assert.equal(ens1.created, true);
        assert.equal(ens1.server.hardware.hwid, 'PAK-1111-2222-3333');
        assert.equal(ens1.server.hwidBound, true);
        assert.equal(ens1.server.hubUrl, DEFAULT_SUPPORT_HUB_URL);

        const parsedTok = parseOwnerAccessToken(ens1.server.hubToken);
        assert.equal(parsedTok.payload.hubUrl, DEFAULT_SUPPORT_HUB_URL);
        assert.equal(parsedTok.payload.hwid, 'PAK-1111-2222-3333');

        // 2. Повторный вызов с тем же HWID идемпотентен
        const ens2 = store.ensureUserServerByHwid('owner@example.com', {
            hwid: 'PAK-1111-2222-3333',
            serverName: 'Офис-1',
        });
        assert.equal(ens2.ok, true);
        assert.equal(ens2.created, false);
        assert.equal(ens2.server.licenseId, ens1.server.licenseId);

        // 3. syncByOwnerToken с тем же HWID проходит
        const syncOk = await store.syncByOwnerToken({
            token: ens1.server.hubToken,
            hwid: 'PAK-1111-2222-3333',
            serverName: 'Офис-1',
        });
        assert.equal(syncOk.ok, true);
        assert.equal(syncOk.licenseId, ens1.server.licenseId);

        // 4. Токен — постоянная идентичность: смена HWID (переустановка узла) синхронизацию не блокирует,
        //    актуальный HWID фиксируется в лицензии.
        const syncNewHwid = await store.syncByOwnerToken({
            token: ens1.server.hubToken,
            hwid: 'PAK-9999-8888-7777',
            serverName: 'Переустановленный сервер',
        });
        assert.equal(syncNewHwid.ok, true, 'токен продолжает работать после смены HWID');
        assert.equal(syncNewHwid.license.hardware.hwid, 'PAK-9999-8888-7777', 'HWID обновлён по синхронизации');

        // 5. Синхронизация без HWID не затирает сохранённый HWID
        const syncEmptyHwid = await store.syncByOwnerToken({
            token: ens1.server.hubToken,
            hwid: '',
            serverName: 'Без HWID',
        });
        assert.equal(syncEmptyHwid.ok, true);
        assert.equal(syncEmptyHwid.license.hardware.hwid, 'PAK-9999-8888-7777');
    }
    finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test('bindOwnerTokenAndSync: hubUrlOverride спасает старый токен с прежним hubUrl, возвращающим HTML', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'work-lic-bind-'));
    const prevWork = globalThis.WORK;
    // Адрес хаба из настроек корня ($server supportHubUrl) — доверенный источник для hubUrlOverride.
    globalThis.WORK = { ...(prevWork || {}), DATA: { ...(prevWork?.DATA || {}), supportHubUrl: 'https://license.odant.org' } };
    try {
        const store = new LicenseStore({ dataDir: path.join(tmpDir, 'hub') });
        store.registerOrLoginUser({ email: 'bind@example.com', companyName: 'ООО Бинд' });
        const srv = store.createUserServer('bind@example.com', {
            serverName: 'Мой сервер',
            hubUrl: 'https://work.odant.org',
        });
        const calls = [];
        const fetchImpl = async (url, opts) => {
            calls.push(url);
            if (url.startsWith('https://work.odant.org')) {
                return {
                    ok: true,
                    status: 200,
                    headers: { get: () => 'text/html; charset=utf-8' },
                    text: async () => '<!doctype html><html><body>Landing</body></html>',
                };
            }
            const body = JSON.parse(opts.body);
            const res = await store.syncByOwnerToken({
                ...body,
                canonicalHubUrl: 'https://license.odant.org',
            });
            return {
                ok: true,
                status: 200,
                headers: { get: () => 'application/json' },
                text: async () => JSON.stringify(res),
            };
        };
        const status = await bindOwnerTokenAndSync({
            token: srv.server.hubToken,
            hubUrlOverride: 'https://license.odant.org',
            systemDir: path.join(tmpDir, 'sys'),
            trustedPublicKey: store.authorityKeys.publicKey,
            fetchImpl,
        });
        assert.ok(calls.some(u => u.startsWith('https://license.odant.org/api/license/sync-by-token')));
        assert.equal(status.tokenBinding.hubUrl, 'https://license.odant.org');

        // Невалидный hubUrlOverride (не http/https) отклоняется и не пишет owner-token.json
        const badSysDir = path.join(tmpDir, 'sys-bad');
        await assert.rejects(() => bindOwnerTokenAndSync({
            token: srv.server.hubToken,
            hubUrlOverride: 'javascript:alert(1)',
            systemDir: badSysDir,
            trustedPublicKey: store.authorityKeys.publicKey,
            fetchImpl,
        }));
        assert.equal(fs.existsSync(path.join(badSysDir, 'owner-token.json')), false);

        // Недоверенный хост в hubUrlOverride отклоняется до network-вызова: токен не уходит на чужой хост
        const evilSysDir = path.join(tmpDir, 'sys-evil');
        const evilCalls = [];
        await assert.rejects(() => bindOwnerTokenAndSync({
            token: srv.server.hubToken,
            hubUrlOverride: 'https://evil.example.test',
            systemDir: evilSysDir,
            trustedPublicKey: store.authorityKeys.publicKey,
            fetchImpl: async (url) => { evilCalls.push(url); throw new Error('network must not be called'); },
        }), /доверенных/);
        assert.equal(evilCalls.length, 0, 'запрос на недоверенный хост не выполняется');
        assert.equal(fs.existsSync(path.join(evilSysDir, 'owner-token.json')), false);

        // При ошибке сети/403 owner-token.json не сохраняется на диск
        const failSysDir = path.join(tmpDir, 'sys-fail');
        await assert.rejects(() => bindOwnerTokenAndSync({
            token: srv.server.hubToken,
            hubUrlOverride: 'https://license.odant.org',
            systemDir: failSysDir,
            trustedPublicKey: store.authorityKeys.publicKey,
            fetchImpl: async () => ({ ok: false, status: 403, text: async () => 'HWID mismatch' }),
        }));
        assert.equal(fs.existsSync(path.join(failSysDir, 'owner-token.json')), false);
    }
    finally {
        if (prevWork === undefined) delete globalThis.WORK;
        else globalThis.WORK = prevWork;
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test('«Открыть личный кабинет»: ссылка из лицензирования ведёт на лендинг → «Мои серверы» в explorer с параметрами сервера', async () => {
    const license = (await import('../$server/$folder/$class/$structure/$server/handlers/pages/form/system/license/$handler/class.js')).default;
    const getPortalCabinetUrl = Object.getOwnPropertyDescriptor(license.component, 'portalCabinetUrl').get;
    const portalLink = getPortalCabinetUrl.call({
        portalUrl: 'https://license.odant.org',
        status: { localHwid: 'PAK-1', serverName: 'Офис' },
    });
    const portalUrl = new URL(portalLink);
    assert.equal(portalUrl.origin, 'https://license.odant.org');
    assert.equal(portalUrl.pathname, '/~/handlers/pages/landing/', 'переход идёт на публичную страницу лендинга');
    assert.equal(portalUrl.searchParams.get('view'), 'support/my-servers', 'цель — «Мои серверы»');
    assert.equal(portalUrl.searchParams.get('hwid'), 'PAK-1');
    assert.equal(portalUrl.searchParams.get('serverName'), 'Офис');
    assert.equal(portalUrl.hash, '', 'старый якорь #addons не используется');

    const landingSrc = fs.readFileSync(path.join(ROOT, 'PLUGINS/landing/$plugin/$folder/$class/$structure/$server/handlers/pages/landing/$handler/page.js'), 'utf-8');
    assert.ok(landingSrc.includes('/~/handlers//explorer/index.html'), 'лендинг ведёт в explorer к кабинету');
    assert.ok(landingSrc.includes('goMyServers') && landingSrc.includes('work.pending_cabinet_view'), 'после входа гость попадает на «Мои серверы»');
    assert.ok(landingSrc.includes('viewPath') && landingSrc.includes('/~/handlers/pages/form${viewPath}'), 'explorer открывает вложенное представление формы без query в hash');
    assert.ok(landingSrc.includes('safeCabinetView'), 'view из query валидируется');
});

test('ЛК и вкладка «Действия»: переименование категории «Дистрибутив» и проверка безопасного возврата', async () => {
    const myServers = (await import('../PLUGINS/licensing/$plugin/$folder/$class/$structure/$user/handlers/pages/form/support/my-servers/$handler/class.js')).default;
    assert.equal(myServers.component._isSafeHttpUrl('https://evil.example/steal'), false, 'произвольный внешний URL без WORK-пути отклоняется');
    assert.equal(myServers.component._isSafeHttpUrl('https://my.work.local/#/~/handlers/pages/form'), true, 'валидный WORK-путь формы допускается');

    const prevCE = globalThis.customElements;
    const prevODA = globalThis.ODA;
    if (!globalThis.customElements)
        globalThis.customElements = { get: () => true, define: () => {} };
    if (!globalThis.ODA)
        globalThis.ODA = () => {};
    try {
        const exp = (await import('../$server/$folder/$class/handlers/pages/form/system/actions/export/$handler/class.js')).default;
        const upd = (await import('../$server/$folder/$class/handlers/pages/form/system/actions/update/$handler/class.js')).default;
        const dst = (await import('../$server/$folder/$class/$structure/$server/handlers/pages/form/system/actions/distro/$handler/class.js')).default;
        assert.equal(exp.category, 'Дистрибутив');
        assert.equal(exp.label, 'Сохранить в файл');
        assert.equal(upd.category, 'Дистрибутив');
        assert.equal(upd.label, 'Обновить из файла');
        assert.equal(dst.category, 'Дистрибутив');
    }
    finally {
        if (prevCE === undefined) delete globalThis.customElements;
        else globalThis.customElements = prevCE;
        if (prevODA === undefined) delete globalThis.ODA;
        else globalThis.ODA = prevODA;
    }
});

test('форма «Лицензия»: синхронизация вызывает существующий метод license_sync и передаёт адрес хаба', () => {
    const src = fs.readFileSync(path.join(ROOT, '$server/$folder/$class/$structure/$server/handlers/pages/form/system/license/$handler/class.js'), 'utf-8');
    assert.ok(src.includes("fetch('license_sync', { hubUrl: this.portalUrl || '' })"), 'синхронизация идёт через license_sync с hubUrl');
    assert.ok(!src.includes('license_sync_hub'), 'несуществующий метод license_sync_hub не вызывается');
});

test('форма «Лицензия»: portalUrl заменяет прежний домен хаба и предпочитает сохранённую привязку токену', async () => {
    const license = (await import('../$server/$folder/$class/$structure/$server/handlers/pages/form/system/license/$handler/class.js')).default;
    const getPortalUrl = Object.getOwnPropertyDescriptor(license.component, 'portalUrl').get;
    const getPortalHost = Object.getOwnPropertyDescriptor(license.component, 'portalHost').get;
    const payload = Buffer.from(JSON.stringify({ hubUrl: 'https://work.odant.org', accountId: 'USR-1', tokenId: 'T1' }))
        .toString('base64').replace(/\+/g, '-').replace(/\//g, '_');
    const oldTok = `owk1.${payload}.sig`;
    const base = { ownerTokenInput: '', boundTokenValue: '' };
    const call = (props) => {
        const ctx = Object.create(license.component);
        ctx.ownerTokenInput = props.ownerTokenInput ?? base.ownerTokenInput;
        Object.defineProperty(ctx, 'boundTokenValue', { value: props.boundTokenValue ?? base.boundTokenValue });
        ctx.status = props.status ?? null;
        return getPortalUrl.call(ctx);
    };

    assert.equal(
        call({ status: { tokenBinding: { hubUrl: 'https://work.odant.org' } } }),
        'https://license.odant.org',
        'прежний домен в привязке заменяется каноническим',
    );
    assert.equal(
        call({ boundTokenValue: oldTok, status: { tokenBinding: { hubUrl: 'https://license.odant.org' } } }),
        'https://license.odant.org',
        'сохранённая привязка важнее адреса внутри токена',
    );
    assert.equal(
        call({ boundTokenValue: oldTok, status: null }),
        'https://license.odant.org',
        'прежний домен внутри токена заменяется каноническим',
    );
    assert.equal(
        call({ status: { tokenBinding: { hubUrl: 'https://hub.example.test' } } }),
        'https://hub.example.test',
        'произвольный адрес сервера поддержки сохраняется',
    );
    assert.equal(
        call({ status: null }),
        'https://license.odant.org',
        'без привязки шаг 1 ведёт на официальный сервер поддержки',
    );
    assert.equal(getPortalHost.call({ portalUrl: 'https://license.odant.org' }), 'license.odant.org');
});

test('форма «Лицензия»: привязка нового токена берёт адрес хаба из вставляемого токена, а не из прежней привязки', async () => {
    const license = (await import('../$server/$folder/$class/$structure/$server/handlers/pages/form/system/license/$handler/class.js')).default;
    const payload = Buffer.from(JSON.stringify({ hubUrl: 'https://newhub.example.test', accountId: 'USR-2', tokenId: 'T2' }))
        .toString('base64').replace(/\+/g, '-').replace(/\//g, '_');
    const tok = `owk1.${payload}.sig`;
    const calls = [];
    const prevWindow = globalThis.window;
    globalThis.window = { top: { dispatchEvent: () => {} } };
    try {
        const ctx = Object.create(license.component);
        ctx.ownerTokenInput = tok;
        ctx.busy = false;
        ctx.status = { tokenBinding: { bound: true, hubUrl: 'https://license.odant.org' } };
        ctx.$item = {
            fetch: async (method, params) => {
                calls.push([method, params]);
                return { licenseFiles: [] };
            },
        };
        await ctx.bindOwnerToken();
        assert.equal(calls[0][0], 'license_bind_token');
        assert.equal(calls[0][1].token, tok);
        assert.equal(calls[0][1].hubUrl, 'https://newhub.example.test', 'адрес нового хаба берётся из вставляемого токена');
    }
    finally {
        if (prevWindow === undefined) delete globalThis.window;
        else globalThis.window = prevWindow;
    }
});

test('syncWithLicenseHub передаёт hubUrl в токен-синхронизацию; вылеченная привязка того же токена важнее payload', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'work-lic-sync-'));
    const prevWork = globalThis.WORK;
    globalThis.WORK = { ...(prevWork || {}), DATA: { ...(prevWork?.DATA || {}), supportHubUrl: 'https://license.odant.org' } };
    try {
        const store = new LicenseStore({ dataDir: path.join(tmpDir, 'hub') });
        store.registerOrLoginUser({ email: 'sync@example.com', companyName: 'ООО Синк' });
        const srv = store.createUserServer('sync@example.com', {
            serverName: 'Сервер',
            hubUrl: 'https://work.odant.org',
        });
        const sysDir = path.join(tmpDir, 'sys');
        const calls = [];
        const fetchImpl = async (url, opts) => {
            calls.push(url);
            if (!url.startsWith('https://license.odant.org'))
                throw new Error('прежний адрес хаба недоступен: ' + url);
            const body = JSON.parse(opts.body);
            const res = await store.syncByOwnerToken({ ...body, canonicalHubUrl: 'https://license.odant.org' });
            return {
                ok: true,
                status: 200,
                headers: { get: () => 'application/json' },
                text: async () => JSON.stringify(res),
            };
        };
        const status = await syncWithLicenseHub({
            hubUrl: 'https://license.odant.org',
            token: srv.server.hubToken,
            systemDir: sysDir,
            trustedPublicKey: store.authorityKeys.publicKey,
            fetchImpl,
        });
        assert.ok(calls[0].startsWith('https://license.odant.org/api/license/sync-by-token'), 'hubUrl доходит до токен-синхронизации');
        assert.equal(status.tokenBinding.hubUrl, 'https://license.odant.org', 'привязка вылечена каноническим адресом');

        // Повторная синхронизация без hubUrl (как фоновый таймер): привязка важнее прежнего адреса в токене
        calls.length = 0;
        const again = await syncWithLicenseHub({
            token: srv.server.hubToken,
            systemDir: sysDir,
            trustedPublicKey: store.authorityKeys.publicKey,
            fetchImpl,
        });
        assert.ok(calls[0].startsWith('https://license.odant.org/api/license/sync-by-token'), 'вылеченная привязка важнее payload токена');
        assert.equal(again.tokenBinding.hubUrl, 'https://license.odant.org');
    }
    finally {
        if (prevWork === undefined) delete globalThis.WORK;
        else globalThis.WORK = prevWork;
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});
