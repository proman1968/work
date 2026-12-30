import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';

import { collectDistroEntriesSync, isExcludedFromDistro } from '../sources/server/class/distro.js';
import { isExcludedFromPackageManifest, isCoreEnginePath, ensurePackageManifest, applyUpdateFromDirectory } from '../sources/host/auto-updater.js';
import { buildArchiveFilename } from '../sources/server/class/archive.js';
import {
    DEFAULT_MARKETPLACE_HUB_URL,
    packModuleZip,
    unpackModuleBundle,
    isZipBuffer,
    pushModuleToMarketplace,
    buyAndInstallModule,
} from '../sources/modules/marketplace/index.js';
import { createMarketplaceHub } from '../PLUGINS/marketplace/$plugin/lib/hub.js';
import {
    DEFAULT_LICENSE_HUB_URL,
    DEFAULT_LANDING_URL,
    saveOwnerTokenBinding,
} from '../sources/modules/license/index.js';
import { createWorkSupportHub } from '../PLUGINS/licensing/$plugin/lib/http-router.js';
import { migrateLegacyLicenseStore, buildCatalogRecordsFromStore } from '../PLUGINS/licensing/$plugin/lib/work-db-sync.js';

function mkTempDir(prefix = 'work-dms-') {
    return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeSignedOwnerToken(payload, privateKeyB64) {
    const priv = crypto.createPrivateKey({
        key: Buffer.from(privateKeyB64, 'base64'),
        format: 'der',
        type: 'pkcs8',
    });
    const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf-8').toString('base64url');
    const sigB64 = crypto.sign(null, Buffer.from(`owk1.${payloadB64}`, 'utf-8'), priv).toString('base64url');
    return `owk1.${payloadB64}.${sigB64}`;
}

test('1. Чистый дистрибутив содержит PLUGINS/$domain, но ноль дочерних $plugin, и актуальные URL по умолчанию', () => {
    const entries = collectDistroEntriesSync(process.cwd(), {
        includeNodeModules: false,
        includeModels: false,
    });
    const paths = entries.map(e => e.relPath);
    assert.ok(paths.some(p => p.startsWith('PLUGINS/$domain/')), 'В дистрибутиве должен остаться контейнер PLUGINS/$domain/');
    assert.equal(paths.includes('CLASSES/$domain/class.js'), false, 'раздел /CLASSES удалён');
    assert.ok(paths.includes('USERS/$user/class.js'), 'В дистрибутиве должен остаться системный контейнер USERS/$user');
    assert.deepEqual(paths.filter(p => p.startsWith('USERS/') && !p.startsWith('USERS/$user/')), [], 'Пользовательские плагины и классы /USERS не входят в клиентский дистрибутив');
    assert.equal(isExcludedFromDistro('USERS/Серверы/$catalog/class.js', { rootDir: process.cwd() }), true, 'рабочий класс /USERS исключается из дистрибутива');
    assert.equal(isExcludedFromDistro('USERS/$user/class.js', { rootDir: process.cwd() }), false, 'системный контейнер /USERS входит в дистрибутив');
    assert.equal(isExcludedFromPackageManifest('USERS/Серверы/$catalog/class.js', process.cwd()), true, 'рабочий класс /USERS исключается из манифеста поставки');
    assert.equal(isExcludedFromPackageManifest('USERS/$user/class.js', process.cwd()), false, 'системный контейнер /USERS входит в манифест');
    assert.equal(isExcludedFromPackageManifest('USERS/PluginA/$plugin/class.js', process.cwd()), true, 'плагин в /USERS исключается из манифеста поставки');
    assert.equal(isCoreEnginePath('USERS/$user/class.js', process.cwd()), true, 'системный контейнер /USERS обновляется как ядро');
    assert.equal(isCoreEnginePath('USERS/Серверы/$catalog/class.js', process.cwd()), false, 'рабочие классы /USERS не обновляются как ядро');
    const leakedPlugins = paths.filter(p => p.startsWith('PLUGINS/') && !p.startsWith('PLUGINS/$domain/'));
    assert.deepEqual(leakedPlugins, [], `В клиентском дистрибутиве не должно быть дочерних плагинов, найдено: ${leakedPlugins.slice(0, 5).join(', ')}`);

    assert.equal(DEFAULT_MARKETPLACE_HUB_URL, process.env.WORK_MARKETPLACE_HUB_URL || '');
    assert.equal(DEFAULT_LICENSE_HUB_URL, process.env.WORK_LICENSE_HUB_URL || '');
    assert.equal(DEFAULT_LANDING_URL, process.env.WORK_LANDING_URL || '');
});

test('1b. Автообновление обновляет метапапку контейнера /USERS и не ставит пользовательские классы из источника', () => {
    const tmp = mkTempDir('work-users-update-');
    try {
        const root = path.join(tmp, 'work');
        const src = path.join(tmp, 'src');
        const write = (base, rel, content) => {
            const full = path.join(base, rel);
            fs.mkdirSync(path.dirname(full), { recursive: true });
            fs.writeFileSync(full, content, 'utf-8');
        };
        write(root, 'package.json', JSON.stringify({ name: 'odant-work', version: '1.0.0' }, null, 2));
        write(root, 'USERS/$user/class.js', "export default { label: 'Пользователи', usersContainer: true };\n");
        ensurePackageManifest(root);

        write(src, 'package.json', JSON.stringify({ name: 'odant-work', version: '1.0.1' }, null, 2));
        write(src, 'USERS/$user/class.js', "export default { label: 'Пользователи', usersContainer: true, icon: 'carbon:group' };\n");
        write(src, 'USERS/Серверы/$catalog/class.js', "export default { label: 'Серверы', types: ['/USERS/licensing/Серверы'] };\n");

        const report = applyUpdateFromDirectory({ sourceDir: src, rootDir: root, newVersion: '1.0.1' });
        assert.match(fs.readFileSync(path.join(root, 'USERS/$user/class.js'), 'utf-8'), /carbon:group/, 'системная метапапка контейнера пользователей обновлена');
        assert.equal(fs.existsSync(path.join(root, 'USERS', 'Серверы')), false, 'пользовательский рабочий класс из источника не установлен');
        assert.ok((report.updatedCore || []).includes('USERS/$user/class.js'));
        assert.ok(!(report.added || []).some(r => r.startsWith('USERS/Серверы')));
    }
    finally {
        fs.rmSync(tmp, { recursive: true, force: true });
    }
});

test('2. Информативное имя архива (buildArchiveFilename) отражает имя, версию, секреты, данные и расширение по типу', () => {
    assert.equal(
        buildArchiveFilename({ type: '$plugin', id: 'work-market', version: '1.0.0', hasSecrets: false, hasData: false }),
        'work-market-v1.0.0-nosecrets.$plugin',
    );
    assert.equal(
        buildArchiveFilename({ type: '$plugin', id: 'work-support', version: '2.3.1', hasSecrets: true, hasData: true }),
        'work-support-v2.3.1-secrets-data.$plugin',
    );
    assert.equal(
        buildArchiveFilename({ type: '$project', id: 'ODANT', version: '', hasSecrets: false, hasData: true }),
        'ODANT-nosecrets-data.$project',
    );
});

test('3. work-market: единый .zip, kind, премодерация сторонних, автопубликация доверенных, бесплатная установка по instanceId и showcase/index.html', async () => {
    const tmp = mkTempDir('work-market-v2-');
    const hubDir = path.join(tmp, 'hub');
    const authorRoot = path.join(tmp, 'author');
    const indieRoot = path.join(tmp, 'indie');
    const clientRoot = path.join(tmp, 'client');
    fs.mkdirSync(path.join(authorRoot, '#system'), { recursive: true });
    fs.mkdirSync(path.join(indieRoot, '#system'), { recursive: true });
    fs.mkdirSync(path.join(clientRoot, '#system'), { recursive: true });

    const hub = createMarketplaceHub({
        dataDir: hubDir,
        allowAutoGenerateKey: true,
        requireModeration: true,
        trustedPublishers: ['ODANT'],
    });
    const keys = hub.getKeys();
    const server = http.createServer((req, res) => {
        hub.handleHttpRequest(req, res).catch(err => {
            res.writeHead(500);
            res.end(String(err?.message || err));
        });
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const hubUrl = `http://127.0.0.1:${server.address().port}`;

    try {
        // 3.1. Проверка упаковки в единый .zip
        const sampleDir = path.join(tmp, 'FreeHelper');
        fs.mkdirSync(path.join(sampleDir, '$plugin'), { recursive: true });
        fs.writeFileSync(path.join(sampleDir, '$plugin', 'class.js'), `export default { label: 'Бесплатный помощник', version: '1.1.0', category: 'Утилиты', marketplace: { price: 0, kind: 'plugin' } };\n`, 'utf-8');
        fs.writeFileSync(path.join(sampleDir, '$plugin', 'readme.md'), '# FreeHelper\n', 'utf-8');
        const packed = packModuleZip(sampleDir, { moduleId: 'free-helper', version: '1.1.0', price: 0, kind: 'plugin', folderName: 'FreeHelper' });
        assert.ok(isZipBuffer(packed.zipBuffer), 'Пакет должен быть валидным ZIP');
        assert.equal(packed.archiveFilename, 'FreeHelper-v1.1.0-nosecrets.$plugin');

        // 3.2. Сторонний автор публикует -> попадает в премодерацию (status: 'pending')
        const indieToken = makeSignedOwnerToken({ hubUrl, accountId: 'ACC-INDIE', email: 'indie@example.org', tokenId: 'T1' }, keys.privateKey);
        saveOwnerTokenBinding(indieToken, { systemDir: path.join(indieRoot, '#system'), trustedPublicKey: keys.publicKey });

        const pushed = await pushModuleToMarketplace({
            moduleDir: sampleDir,
            relPath: 'FreeHelper',
            hubUrl,
            rootDir: indieRoot,
            // Авторский free-тариф приводится к минимуму 100 ₽; бесплатно — только у официальных товаров (ниже админ открывает цену 0).
            overrides: { pricing: { model: 'free' }, version: '1', kind: 'plugin' },
        });
        assert.equal(pushed.ok, true);
        assert.equal(pushed.module.status, 'pending', 'Сторонняя публикация должна попадать в премодерацию');
        assert.equal(pushed.module.price, 100, 'авторский free-тариф приводится к минимуму 100 ₽');
        assert.equal(pushed.module.kind, 'plugin');

        // Пока в премодерации — на публичной витрине не виден
        const catBefore = hub.listCatalog({});
        assert.equal(catBefore.items.length, 0);

        // Админ одобряет публикацию и открывает товар бесплатно (официальная раздача).
        const modRes = hub.moderateModule({ moduleId: pushed.module.moduleId, approve: true, note: 'OK' });
        assert.equal(modRes.module.status, 'active');
        hub.updateModuleListing({ moduleId: pushed.module.moduleId, price: 0, isAdmin: true });

        // 3.3. Клиент без токена owk1 (анонимный instanceId) устанавливает бесплатный плагин в один клик
        const clientPluginsDir = path.join(clientRoot, 'PLUGINS');
        const installed = await buyAndInstallModule({
            moduleId: pushed.module.moduleId,
            hubUrl,
            rootDir: clientRoot,
            modulesRootDir: clientPluginsDir,
            freeOnly: true,
        });
        assert.equal(installed.ok, true);
        assert.equal(installed.license, null, 'Для бесплатного плагина лицензия не требуется');
        assert.ok(fs.existsSync(path.join(clientPluginsDir, 'FreeHelper', '$plugin', 'readme.md')));

        // 3.4. Прямое скачивание .zip по ?format=zip для витрины showcase/index.html
        const rawZipRes = await fetch(`${hubUrl}/api/marketplace/download/${encodeURIComponent(pushed.module.moduleId)}?format=zip`);
        assert.equal(rawZipRes.status, 200);
        assert.equal(rawZipRes.headers.get('content-type'), 'application/zip');
        const rawBuf = Buffer.from(await rawZipRes.arrayBuffer());
        assert.ok(isZipBuffer(rawBuf));

        // 3.5. Проверка распаковки ZIP-архива напрямую
        const unpackDir = path.join(tmp, 'unpacked');
        const unp = unpackModuleBundle(rawBuf, unpackDir);
        assert.ok(unp.writtenFiles.includes('$plugin/class.js'));

        // 3.6. Публичная витрина showcase удалена: каталог доступен только через API Маркетплейса
        assert.equal(fs.existsSync(path.resolve('PLUGINS/marketplace/$plugin/handlers/pages/showcase')), false, 'старая страница showcase удалена');
        assert.ok(fs.existsSync(path.resolve('PLUGINS/marketplace/$plugin/handlers/http/index.js')), 'API Маркетплейса на месте');
    }
    finally {
        server.close();
        hub.close();
        fs.rmSync(tmp, { recursive: true, force: true });
    }
});

test('4. work-support: лендинг, ЮKassa -> автозачисление work-wallet, миграция store.json и 4 автономные роли', async () => {
    const tmp = mkTempDir('work-support-v1-');
    const supportDataDir = path.join(tmp, 'support-data');
    const marketDataDir = path.join(tmp, 'market-data');

    const marketHub = createMarketplaceHub({ dataDir: marketDataDir, allowAutoGenerateKey: true });
    const supportHub = createWorkSupportHub({
        dataDir: supportDataDir,
        publicOrigin: 'https://work.odant.org',
        supportOrigin: 'https://support.odant.org',
        onWalletTopupPaid: async ({ accountId, amount, orderId }) => {
            return marketHub.creditWallet({ accountId, amount, title: `ЮKassa ${orderId}` });
        },
    });

    const server = http.createServer((req, res) => {
        supportHub.handleHttpRequest(req, res).catch(err => {
            res.writeHead(500);
            res.end(String(err?.message || err));
        });
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const baseUrl = `http://127.0.0.1:${server.address().port}`;

    try {
        // 4.1. Корень support-хоста ведёт на публичный лендинг (сама страница — $handler landing)
        const homeRes = await fetch(`${baseUrl}/`, { redirect: 'manual' });
        assert.equal(homeRes.status, 302);
        assert.equal(homeRes.headers.get('location'), 'https://work.odant.org/');
        assert.ok(fs.existsSync(path.resolve('PLUGINS/landing/$plugin/$folder/$class/$structure/$server/handlers/pages/landing/$handler/class.js')));

        // 4.2. Каталог отдаёт publicOrigin и supportOrigin
        const catRes = await fetch(`${baseUrl}/api/catalog`);
        const catJson = await catRes.json();
        assert.equal(catJson.ok, true);
        // Каноническая миграция домена: work.odant.org (legacy) -> license.odant.org (getEffectiveHubUrl).
        assert.equal(catJson.publicOrigin, 'https://license.odant.org');
        assert.equal(catJson.supportOrigin, 'https://support.odant.org');

        // 4.3. Сквозная связка: пополнение work-wallet через work-support (ЮKassa sandbox) -> зачисление в work-market
        const topupRes = await fetch(`${baseUrl}/api/orders/wallet-topup`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ accountId: 'ACC-CLIENT-1', amount: 1500, paymentMethod: 'yookassa' }),
        });
        const topupJson = await topupRes.json();
        assert.equal(topupJson.ok, true);
        const orderId = topupJson.order.orderId;

        const whRes = await fetch(`${baseUrl}/api/payments/yookassa/webhook`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ event: 'payment.succeeded', object: { id: 'yk_sandbox_1', metadata: { orderId } } }),
        });
        const whJson = await whRes.json();
        assert.equal(whJson.ok, true);
        assert.equal(marketHub.getWalletBalance('ACC-CLIENT-1'), 1500, 'Оплата ЮKassa в work-support должна автоматически зачисляться в work-wallet');

        // 4.4. Разовая миграция из legacy store.json + authority-key.json с проверкой Ed25519
        const legacyDir = path.join(tmp, 'legacy');
        fs.mkdirSync(legacyDir, { recursive: true });
        const pair = crypto.generateKeyPairSync('ed25519');
        const privB64 = pair.privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64');
        const pubB64 = pair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
        fs.writeFileSync(path.join(legacyDir, 'authority-key.json'), JSON.stringify({ privateKey: privB64, publicKey: pubB64 }), 'utf-8');
        fs.writeFileSync(path.join(legacyDir, 'store.json'), JSON.stringify({
            accounts: { 'ACC-1': { accountId: 'ACC-1', email: 'boss@acme.ru', organization: 'ООО Акме' } },
            licenses: { 'LIC-1': { licenseId: 'LIC-1', ownerAccountId: 'ACC-1', sku: 'WORK-LIC-BASE-10', seats: 10, perpetual: true } },
            orders: { 'ORD-1': { orderId: 'ORD-1', accountId: 'ACC-1', totalAmount: 4000000, status: 'paid' } },
            tickets: { 'TKT-1': { ticketId: 'TKT-1', accountId: 'ACC-1', subject: 'Тест', status: 'open' } },
        }), 'utf-8');

        const migTarget = path.join(tmp, 'migrated-store');
        const mig = migrateLegacyLicenseStore({ legacyDir, targetDataDir: migTarget });
        assert.equal(mig.ok, true);
        assert.equal(mig.migratedStore, true);
        assert.equal(mig.migratedAuthorityKey, true);
        assert.equal(mig.authorityKeyVerified, true);
        assert.equal(mig.counts.licenses, 1);
        assert.equal(mig.counts.servers, 1, 'серверы считаются из лицензий, а не из отсутствующего networkServers');

        const records = buildCatalogRecordsFromStore(JSON.parse(fs.readFileSync(path.join(migTarget, 'store.json'), 'utf-8')));
        assert.equal(records['Клиенты'].length, 1);
        assert.equal(records['Серверы'].length, 1);
        assert.equal(records['Лицензии'].length, 1);
        assert.equal(records['Заказы'].length, 1);
        assert.equal(records['Обращения'].length, 1);
    }
    finally {
        server.close();
        marketHub.close();
        fs.rmSync(tmp, { recursive: true, force: true });
    }
});
