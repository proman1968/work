import '../sources/reactor.js';
import '../sources/server/index.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';

import { resolveStaticSecretSpec } from '../sources/server/class/security.js';
import { evaluateModuleStatusSync } from '../sources/server/class/module-status.js';
import { isExcludedFromPackageManifest } from '../sources/host/auto-updater.js';
import { isExcludedFromDistro } from '../sources/server/class/distro.js';
import {
    saveOwnerTokenBinding,
    verifyModuleLicense,
    checkModuleLicenseSync,
    moduleLicenseFileName,
} from '../sources/modules/license/index.js';
import {
    DEFAULT_MODULE_PRICE,
    hasExcludeFromDistroFlagSync,
    scanDirectoryForSecrets,
    packModuleBundle,
    unpackModuleBundle,
    previewPublishModule,
    publishProjectModuleToRoot,
    pushModuleToMarketplace,
    buyAndInstallModule,
    updateInstalledModule,
    fetchMarketplaceCatalog,
    fetchWalletSummary,
    requestWalletWithdrawal,
} from '../sources/modules/marketplace/index.js';
import { createMarketplaceHub } from '../PLUGINS/marketplace/$plugin/lib/hub.js';

function mkTempDir(prefix = 'work-mp-test-') {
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

test('1. Открытие форм /MODULES и /MODELS/Local: абсолютный импорт /~/lib/open-tab.js без ../', () => {
    const formCls = fs.readFileSync(
        path.resolve('$server/$folder/handlers/pages/form/$handler/class.js'),
        'utf-8',
    );
    assert.ok(
        formCls.includes("from '/~/lib/open-tab.js'"),
        'Базовый form/$handler/class.js должен импортировать /~/lib/open-tab.js, а не ../../../../lib/open-tab.js',
    );
    assert.ok(!formCls.includes('../../../../lib/open-tab.js'));
});

test('2. Поля METADATA.STATIC с isSecret: true направляются в #system/class.js', () => {
    const s1 = resolveStaticSecretSpec({ id: 'apiKey', isSecret: true });
    assert.deepEqual(s1, { filename: 'class.js', key: 'apiKey', format: 'js' });

    const s2 = resolveStaticSecretSpec({ id: 'token', secret: 'example-conn.json#token' });
    assert.deepEqual(s2, {
        filename: 'class.js',
        key: 'token',
        format: 'js',
        fallback: { filename: 'example-conn.json', key: 'token', format: 'json' },
    });

    const s3 = resolveStaticSecretSpec({ id: 'baseUrl', type: 'String' });
    assert.equal(s3, null);

    // Проверяем evaluateModuleStatusSync с полем isSecret: true в #system/class.js
    const tmp = mkTempDir('work-issecret-');
    try {
        const modDir = path.join(tmp, 'DemoMod');
        const metaDir = path.join(modDir, '$module');
        fs.mkdirSync(path.join(metaDir, '#system'), { recursive: true });
        const mockItem = {
            type: '$module',
            path: '/MODULES/DemoMod',
            meta_folder: { real_dir: metaDir },
            DATA: {
                METADATA: {
                    STATIC: [
                        { id: 'apiKey', label: 'API ключ', isSecret: true, required: true },
                    ],
                },
            },
        };
        const before = evaluateModuleStatusSync(mockItem, { rootDir: tmp, localEnabled: true });
        assert.equal(before.status, 'gray');
        assert.match(before.reason, /API ключ/);

        fs.writeFileSync(
            path.join(metaDir, '#system', 'class.js'),
            `export default {\n  "apiKey": "example-secret-value"\n};\n`,
            'utf-8',
        );
        const after = evaluateModuleStatusSync(mockItem, { rootDir: tmp, localEnabled: true });
        assert.equal(after.status, 'green');
    }
    finally {
        fs.rmSync(tmp, { recursive: true, force: true });
    }
});

test('3. Чистый начальный дистрибутив: ни один дочерний $plugin не попадает в клиентскую поставку и манифест', () => {
    const repoRoot = process.cwd();
    assert.equal(hasExcludeFromDistroFlagSync(repoRoot, 'PLUGINS/1C/$plugin/class.js'), true);
    assert.equal(hasExcludeFromDistroFlagSync(repoRoot, 'PLUGINS/Ozon/$plugin/class.js'), true);
    assert.equal(hasExcludeFromDistroFlagSync(repoRoot, 'PLUGINS/Geo/$plugin/class.js'), true);
    assert.equal(hasExcludeFromDistroFlagSync(repoRoot, 'PLUGINS/content-factory/$plugin/class.js'), true);
    assert.equal(hasExcludeFromDistroFlagSync(repoRoot, 'PLUGINS/SearXNG/$plugin/class.js'), true);
    assert.equal(hasExcludeFromDistroFlagSync(repoRoot, 'PLUGINS/Yandex/$plugin/class.js'), true);
    assert.equal(hasExcludeFromDistroFlagSync(repoRoot, 'PLUGINS/marketplace/$plugin/class.js'), true);
    assert.equal(hasExcludeFromDistroFlagSync(repoRoot, 'PLUGINS/licensing/$plugin/class.js'), true);
    assert.equal(hasExcludeFromDistroFlagSync(repoRoot, 'PLUGINS/billing/$plugin/class.js'), true);

    // В клиентский дистрибутив и package-manifest не попадает ни один дочерний плагин в PLUGINS/*
    assert.equal(isExcludedFromDistro('PLUGINS/marketplace/$plugin/class.js', { rootDir: repoRoot }), true);
    assert.equal(isExcludedFromDistro('PLUGINS/licensing/$plugin/class.js', { rootDir: repoRoot }), true);
    assert.equal(isExcludedFromDistro('PLUGINS/DuckDuckGo/$plugin/class.js', { rootDir: repoRoot }), true);
    assert.equal(isExcludedFromDistro('PLUGINS/Accounting/$plugin/class.js', { rootDir: repoRoot }), true);
    assert.equal(isExcludedFromPackageManifest('PLUGINS/1C/$plugin/class.js', repoRoot), true);
    assert.equal(isExcludedFromPackageManifest('PLUGINS/licensing/$plugin/class.js', repoRoot), true);
    assert.equal(isExcludedFromPackageManifest('PLUGINS/DuckDuckGo/$plugin/class.js', repoRoot), true);

    // Контейнер PLUGINS/$domain и провайдер Local/$provider остаются в базовой поставке, а сторонние/облачные провайдеры исключены
    assert.equal(isExcludedFromDistro('PLUGINS/$domain/class.js', { rootDir: repoRoot }), false);
    assert.equal(isExcludedFromPackageManifest('PLUGINS/$domain/class.js', repoRoot), false);
    assert.equal(hasExcludeFromDistroFlagSync(repoRoot, 'MODELS/Local/$provider/class.js'), false);
    assert.equal(isExcludedFromDistro('MODELS/Local/$provider/class.js', { rootDir: repoRoot }), false);
    assert.equal(isExcludedFromDistro('MODELS/GigaChat/$provider/class.js', { rootDir: repoRoot }), true);
    assert.equal(isExcludedFromPackageManifest('MODELS/GigaChat/$provider/class.js', repoRoot), true);
});

test('4. Разработка в проекте-песочнице, публикация в /MODULES без секретов и выпуск новой версии', async () => {
    const tmp = mkTempDir('work-pub-');
    try {
        const projModDir = path.join(tmp, 'PROJECTS', 'Sandbox', 'MODULES', 'MyCRM');
        const projMeta = path.join(projModDir, '$module');
        fs.mkdirSync(path.join(projMeta, '#secret'), { recursive: true });
        fs.mkdirSync(path.join(projMeta, '#system'), { recursive: true });
        fs.mkdirSync(path.join(projModDir, 'logs'), { recursive: true });

        fs.writeFileSync(path.join(projMeta, 'class.js'), `export default {
  label: 'Моя CRM',
  icon: 'carbon:connect',
  baseUrl: 'http://192.168.1.55:8080',
  METADATA: {
    STATIC: [
      { id: 'baseUrl', label: 'URL сервера', type: 'String' },
      { id: 'apiKey', label: 'Ключ API', isSecret: true },
    ],
  },
};\n`, 'utf-8');
        fs.writeFileSync(path.join(projMeta, '#secret', 'class.js'), `export default { "apiKey": "example-secret-123" };\n`, 'utf-8');
        fs.writeFileSync(path.join(projMeta, '#system', 'work.db'), 'sqlite-dummy', 'utf-8');
        fs.writeFileSync(path.join(projModDir, 'logs', 'run.log'), 'log-line', 'utf-8');
        fs.writeFileSync(path.join(projMeta, 'readme.md'), '# Моя CRM\n', 'utf-8');

        const preview = await previewPublishModule(projModDir);
        assert.equal(preview.secretFindings.length, 0);
        assert.ok(preview.filledStaticValues.some(f => f.id === 'baseUrl'));
        assert.ok(preview.excludedFiles.some(f => f.path.includes('#secret')));

        const rootModsDir = path.join(tmp, 'MODULES');
        const pub1 = await publishProjectModuleToRoot({
            projectModuleDir: projModDir,
            modulesRootDir: rootModsDir,
            modulesRootPath: '/MODULES',
            targetGroup: 'Коннекторы',
            targetId: 'MyCRM',
            clearStaticValues: true,
        });
        assert.equal(pub1.ok, true);
        assert.equal(pub1.targetPath, '/MODULES/Коннекторы/MyCRM');
        assert.equal(pub1.version, 0);

        // В опубликованном оригинале нет #secret, #system, logs и локального baseUrl
        assert.equal(fs.existsSync(path.join(pub1.targetDir, '$module', '#secret')), false);
        assert.equal(fs.existsSync(path.join(pub1.targetDir, '$module', '#system')), false);
        assert.equal(fs.existsSync(path.join(pub1.targetDir, 'logs')), false);
        const targetClassRaw = fs.readFileSync(path.join(pub1.targetDir, '$module', 'class.js'), 'utf-8');
        assert.ok(!targetClassRaw.includes('192.168.1.55'), 'Локальный baseUrl должен быть очищен');

        // В проектной копии появился ancestor, а #secret остался на месте
        const srcClassRaw = fs.readFileSync(path.join(projMeta, 'class.js'), 'utf-8');
        assert.ok(srcClassRaw.includes('/MODULES/Коннекторы/MyCRM'));
        assert.equal(fs.existsSync(path.join(projMeta, '#secret', 'class.js')), true);

        // Повторная публикация с bumpVersion поднимает единую версию класса 0 -> 1
        const pub2 = await publishProjectModuleToRoot({
            projectModuleDir: projModDir,
            modulesRootDir: rootModsDir,
            modulesRootPath: '/MODULES',
            targetGroup: 'Коннекторы',
            targetId: 'MyCRM',
            bumpVersion: true,
        });
        assert.equal(pub2.version, 1);

        // Сканер секретов блокирует случайно зашитый OpenAI/API-ключ в коде
        fs.writeFileSync(path.join(projMeta, 'leak.js'), 'const k = "sk-proj-1234567890abcdefghijklmnop";\n', 'utf-8');
        const leaks = scanDirectoryForSecrets(projModDir);
        assert.ok(leaks.length > 0);
        await assert.rejects(() => publishProjectModuleToRoot({
            projectModuleDir: projModDir,
            modulesRootDir: rootModsDir,
            modulesRootPath: '/MODULES',
            targetGroup: 'Коннекторы',
            targetId: 'MyCRM',
        }), /Обнаружен возможный секрет/);
    }
    finally {
        fs.rmSync(tmp, { recursive: true, force: true });
    }
});

test('5. Сквозной цикл Маркетплейса WORK: seed ODANT, push автора, покупка 80/20, Ed25519-лицензия, обновление, вывод и сторно', async () => {
    const tmp = mkTempDir('work-mp-e2e-');
    const hubDir = path.join(tmp, 'hub-data');
    const authorRoot = path.join(tmp, 'author-server');
    const buyerRoot = path.join(tmp, 'buyer-server');
    fs.mkdirSync(path.join(authorRoot, '#system'), { recursive: true });
    fs.mkdirSync(path.join(buyerRoot, '#system'), { recursive: true });

    const hub = createMarketplaceHub({
        dataDir: hubDir,
        commissionRate: 0.20,
        minWithdrawal: 1000,
        allowAutoGenerateKey: true,
    });
    const hubKeys = hub.getKeys();
    assert.ok(hubKeys.privateKey && hubKeys.publicKey);

    const server = http.createServer((req, res) => {
        hub.handleHttpRequest(req, res).catch(err => {
            res.writeHead(500);
            res.end(String(err?.message || err));
        });
    });

    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    const hubUrl = `http://127.0.0.1:${port}`;

    try {
        // 5.1. Загружаем официальный каталог ODANT прямо из репозитория WORK
        const seedRes = await hub.seedOfficialCatalog({
            modulesRootDir: path.resolve('PLUGINS'),
            absRepoRoot: process.cwd(),
            defaultPrice: DEFAULT_MODULE_PRICE,
        });
        assert.ok(seedRes.seededCount >= 10, `Ожидалось >= 10 официальных модулей, получено ${seedRes.seededCount}`);
        assert.ok(seedRes.seeded.every(m => m.price === 100));
        assert.ok(!seedRes.seeded.some(m => m.label === 'Маркетплейс WORK'));

        // Привязываем подписанные токены владельца owk1 к автору и покупателю
        const authorToken = makeSignedOwnerToken({
            hubUrl,
            accountId: 'ACC-AUTHOR',
            email: 'author@example.org',
            tokenId: 'TOK-A',
        }, hubKeys.privateKey);
        const buyerToken = makeSignedOwnerToken({
            hubUrl,
            accountId: 'ACC-BUYER',
            email: 'buyer@example.org',
            tokenId: 'TOK-B',
        }, hubKeys.privateKey);

        saveOwnerTokenBinding(authorToken, { systemDir: path.join(authorRoot, '#system'), trustedPublicKey: hubKeys.publicKey });
        saveOwnerTokenBinding(buyerToken, { systemDir: path.join(buyerRoot, '#system'), trustedPublicKey: hubKeys.publicKey });

        // 5.2. Автор создаёт модуль и пушит его на витрину Маркетплейса WORK (сначала без цены -> 100 ₽, затем меняет на 500 ₽)
        const authorModDir = path.join(authorRoot, 'MODULES', 'Коннекторы', 'SuperBot');
        fs.mkdirSync(path.join(authorModDir, '$module'), { recursive: true });
        fs.writeFileSync(path.join(authorModDir, '$module', 'class.js'), `export default {
  label: 'СуперБот',
  icon: 'carbon:bot',
  description: 'Умный бот для продаж',
  marketplace: { forSale: true, version: '1.0.0' },
};\n`, 'utf-8');
        fs.writeFileSync(path.join(authorModDir, '$module', 'readme.md'), '# СуперБот v1.0.0\n', 'utf-8');

        const push1 = await pushModuleToMarketplace({
            moduleDir: authorModDir,
            relPath: 'Коннекторы/SuperBot',
            hubUrl,
            rootDir: authorRoot,
        });
        assert.equal(push1.ok, true);
        assert.equal(push1.module.price, 100, 'Если цена не задана — должна быть 100 ₽');

        // Автор видит спрос и корректирует цену на 500 ₽
        const push2 = await pushModuleToMarketplace({
            moduleDir: authorModDir,
            relPath: 'Коннекторы/SuperBot',
            hubUrl,
            rootDir: authorRoot,
            overrides: { price: 500, version: '1.0.1' },
        });
        assert.equal(push2.module.price, 500);

        const catalog = await fetchMarketplaceCatalog({ hubUrl, rootDir: buyerRoot, query: 'СуперБот' });
        assert.equal(catalog.items.length, 1);
        const modId = catalog.items[0].moduleId;

        // 5.3. Покупатель пытается купить без денег -> ошибка INSUFFICIENT_FUNDS
        const buyerModsDir = path.join(buyerRoot, 'MODULES');
        await assert.rejects(() => buyAndInstallModule({
            moduleId: modId,
            hubUrl,
            rootDir: buyerRoot,
            modulesRootDir: buyerModsDir,
            trustedPublicKey: hubKeys.publicKey,
        }), /Недостаточно средств/);

        // 5.4. Пополнение work-wallet покупателя на 1 000 ₽ через заказ + подтверждение
        const topup = hub.createTopupOrder({ accountId: 'ACC-BUYER', amount: 1000, paymentMethod: 'invoice' });
        hub.confirmTopup(topup.topupId);
        assert.equal(hub.getWalletBalance('ACC-BUYER'), 1000);

        // 5.5. Покупатель покупает и устанавливает модуль за 500 ₽
        const bought = await buyAndInstallModule({
            moduleId: modId,
            hubUrl,
            rootDir: buyerRoot,
            modulesRootDir: buyerModsDir,
            trustedPublicKey: hubKeys.publicKey,
        });
        assert.equal(bought.ok, true);
        assert.equal(bought.walletBalance, 500);
        assert.equal(hub.getWalletBalance('ACC-BUYER'), 500);
        assert.equal(hub.getWalletBalance('ACC-AUTHOR'), 400, 'Автору должно зачислиться 80% (400 ₽)');
        assert.equal(hub.getPlatformCommissionTotal(), 100, 'Комиссия платформы должна составить 20% (100 ₽)');

        // Проверяем Ed25519 лицензию в #system
        assert.equal(verifyModuleLicense(bought.license, hubKeys.publicKey), true);
        const licCheck = checkModuleLicenseSync(modId, { rootDir: buyerRoot, trustedPublicKey: hubKeys.publicKey });
        assert.equal(licCheck.valid, true);

        // 5.6. Запрет перепродажи купленного чужого модуля
        await assert.rejects(() => pushModuleToMarketplace({
            moduleDir: bought.targetDir,
            relPath: bought.relPath,
            hubUrl,
            rootDir: buyerRoot,
        }), /Купленный чужой модуль нельзя выставлять на продажу/);

        // 5.7. Если лицензию удалить — evaluateModuleStatusSync блокирует модуль (status: gray, licenseMissing: true)
        const licPath = path.join(buyerRoot, '#system', moduleLicenseFileName(modId));
        const licBackup = fs.readFileSync(licPath, 'utf-8');
        fs.unlinkSync(licPath);
        const statusNoLic = evaluateModuleStatusSync({
            type: '$module',
            path: `/MODULES/${bought.relPath}`,
            meta_folder: { real_dir: path.join(bought.targetDir, '$module') },
            DATA: { marketplace: { source: 'purchased', moduleId: modId, price: 500 } },
        }, { rootDir: buyerRoot, localEnabled: true });
        assert.equal(statusNoLic.status, 'gray');
        assert.equal(statusNoLic.licenseMissing, true);
        fs.writeFileSync(licPath, licBackup, 'utf-8');

        // 5.8. Бесплатное обновление модуля покупателем без потери #secret/class.js и состояния disabled
        const buyerSecretDir = path.join(bought.targetDir, '$module', '#secret');
        fs.mkdirSync(buyerSecretDir, { recursive: true });
        fs.writeFileSync(path.join(buyerSecretDir, 'class.js'), 'export default { "botToken": "keep-me" };\n', 'utf-8');
        const boughtClassFile = path.join(bought.targetDir, '$module', 'class.js');
        const boughtClassRaw = fs.readFileSync(boughtClassFile, 'utf-8');
        fs.writeFileSync(boughtClassFile, boughtClassRaw.replace(/export\s+default\s*\{/, 'export default {\n  disabled: true,'), 'utf-8');

        fs.writeFileSync(path.join(authorModDir, '$module', 'readme.md'), '# СуперБот v1.0.2 (обновление)\n', 'utf-8');
        await pushModuleToMarketplace({
            moduleDir: authorModDir,
            relPath: 'Коннекторы/SuperBot',
            hubUrl,
            rootDir: authorRoot,
            overrides: { price: 700, version: '1.0.2' },
        });
        const upd = await updateInstalledModule({
            moduleId: modId,
            targetDir: bought.targetDir,
            hubUrl,
            rootDir: buyerRoot,
        });
        assert.equal(upd.version, '1.0.2');
        assert.ok(fs.readFileSync(path.join(bought.targetDir, '$module', 'readme.md'), 'utf-8').includes('1.0.2'));
        assert.ok(fs.readFileSync(path.join(buyerSecretDir, 'class.js'), 'utf-8').includes('keep-me'));
        assert.match(fs.readFileSync(boughtClassFile, 'utf-8'), /disabled\s*:\s*true/, 'обновление из Маркетплейса сохраняет disabled: true выключенной копии');
        assert.equal(hub.getWalletBalance('ACC-BUYER'), 500, 'Обновление уже купленного модуля бесплатно');

        // 5.9. Вывод в фиат из work-wallet и сторно при отклонении
        hub.creditWallet({ accountId: 'ACC-AUTHOR', amount: 1100, title: 'Дополнительные продажи' });
        assert.equal(hub.getWalletBalance('ACC-AUTHOR'), 1500);

        const w1 = await requestWalletWithdrawal({
            hubUrl,
            rootDir: authorRoot,
            amount: 1000,
            requisites: { details: 'СБП +79001234567' },
        });
        assert.equal(w1.status, 'pending');
        assert.equal(hub.getWalletBalance('ACC-AUTHOR'), 500);

        // Отклонение заявки -> сторно возвращает 1000 ₽
        const rej = hub.resolveWithdrawal({ withdrawalId: w1.withdrawalId, approve: false, adminNote: 'Уточните ИНН' });
        assert.equal(rej.status, 'rejected');
        assert.equal(hub.getWalletBalance('ACC-AUTHOR'), 1500);

        // Повторная заявка + подтверждение выплаты
        const w2 = await requestWalletWithdrawal({
            hubUrl,
            rootDir: authorRoot,
            amount: 1000,
            requisites: { details: 'Самозанятый ИНН 770012345678, СБП +79001234567' },
        });
        const paid = hub.resolveWithdrawal({ withdrawalId: w2.withdrawalId, approve: true });
        assert.equal(paid.status, 'paid');
        assert.equal(hub.getWalletBalance('ACC-AUTHOR'), 500);

        const walSummary = await fetchWalletSummary({ hubUrl, rootDir: authorRoot });
        assert.equal(walSummary.balance, 500);
        assert.ok(walSummary.transactions.length >= 4);
    }
    finally {
        await new Promise(resolve => server.close(resolve));
        hub.close();
        fs.rmSync(tmp, { recursive: true, force: true });
    }
});

test('6. Товар-модель с весами: публикация + потоковая загрузка >8 МБ, бесплатная установка одним кликом, докачка весов с SHA-256 и пропуск неизменённых', async () => {
    const tmp = mkTempDir('work-mp-model-');
    const hubDir = path.join(tmp, 'hub-data');
    const authorRoot = path.join(tmp, 'author-server');
    const buyerRoot = path.join(tmp, 'buyer-server');
    fs.mkdirSync(path.join(authorRoot, '#system'), { recursive: true });
    fs.mkdirSync(path.join(buyerRoot, '#system'), { recursive: true });

    const hub = createMarketplaceHub({ dataDir: hubDir, allowAutoGenerateKey: true, requireModeration: false });
    const hubKeys = hub.getKeys();
    const server = http.createServer((req, res) => {
        hub.handleHttpRequest(req, res).catch(err => {
            res.writeHead(500);
            res.end(String(err?.message || err));
        });
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const hubUrl = `http://127.0.0.1:${server.address().port}`;

    try {
        const authorToken = makeSignedOwnerToken({ hubUrl, accountId: 'ACC-AUTHOR', email: 'author@example.org', tokenId: 'TOK-A' }, hubKeys.privateKey);
        saveOwnerTokenBinding(authorToken, { systemDir: path.join(authorRoot, '#system'), trustedPublicKey: hubKeys.publicKey });

        // Автор собирает готовую локальную модель: $ai + веса > 8 МБ (потоковая загрузка).
        const modelDir = path.join(authorRoot, 'MODELS', 'Local', 'TestTTS');
        fs.mkdirSync(path.join(modelDir, '$ai', '#weights'), { recursive: true });
        fs.writeFileSync(path.join(modelDir, '$ai', 'class.js'), `export default ${JSON.stringify({
            label: 'Test TTS (MIT)',
            modality: 'audio',
            capabilities: ['tts', 'voice'],
            protocol: 'local',
            primaryFile: 'model.pt',
            voice: 'ru_zhadyra',
            marketplace: { kind: 'model', provider: 'Local', forSale: true, version: '1.0.0', pricing: { model: 'free' } },
        }, null, 4)};\n`, 'utf-8');
        fs.writeFileSync(path.join(modelDir, '$ai', 'readme.md'), '# Test TTS\n', 'utf-8');
        const weightBytes = crypto.randomBytes(9 * 1024 * 1024); // > 8 МБ → не inline
        fs.writeFileSync(path.join(modelDir, '$ai', '#weights', 'model.pt'), weightBytes);
        const weightSha = crypto.createHash('sha256').update(weightBytes).digest('hex');

        const push = await pushModuleToMarketplace({ moduleDir: modelDir, relPath: 'MODELS/Local/TestTTS', hubUrl, rootDir: authorRoot });
        assert.equal(push.ok, true);
        assert.equal(push.module.kind, 'model');
        assert.equal(push.module.price, 0, 'MIT-товар бесплатный');

        // Веса реально загружены на хаб (потоковый приёмник), а не только объявлены.
        const wf = hub.resolveWeightFile({ moduleId: push.module.moduleId, requesterAccountId: 'ACC-AUTHOR', filePath: '$ai/#weights/model.pt', version: '1.0.0' });
        assert.equal(wf.size, weightBytes.length);
        assert.equal(crypto.createHash('sha256').update(fs.readFileSync(wf.filePath)).digest('hex'), weightSha);

        // Покупатель ставит одним кликом (бесплатно): распаковка + докачка весов.
        const installed = await buyAndInstallModule({ moduleId: push.module.moduleId, hubUrl, rootDir: buyerRoot, trustedPublicKey: hubKeys.publicKey });
        assert.equal(installed.ok, true);
        assert.equal(installed.kind, 'model');
        const installedWeight = path.join(buyerRoot, 'MODELS', 'Local', 'TestTTS', '$ai', '#weights', 'model.pt');
        assert.ok(fs.existsSync(installedWeight), 'веса встали в $ai/#weights');
        assert.equal(crypto.createHash('sha256').update(fs.readFileSync(installedWeight)).digest('hex'), weightSha);
        assert.equal(installed.weights.downloaded, 1);

        // Повторная установка: неизменённые веса не перекачиваются.
        const again = await buyAndInstallModule({ moduleId: push.module.moduleId, hubUrl, rootDir: buyerRoot, trustedPublicKey: hubKeys.publicKey });
        assert.equal(again.weights.skipped, 1, 'SHA-256 совпал — файл пропущен');
        assert.equal(again.weights.downloaded, 0);
    }
    finally {
        await new Promise(resolve => server.close(resolve));
        hub.close();
        fs.rmSync(tmp, { recursive: true, force: true });
    }
});
