/**
 * Публикация плагинов через «Продавца» и модерацию Маркетплейса:
 * версии-целые числа, очередь модерации/отчёты, авторская подпись, автономный режим
 * и фолбэк обновлений для корневых плагинов без блока marketplace (например, /PLUGINS/1C).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {
    createMarketplaceHub,
} from '../PLUGINS/marketplace/$plugin/lib/hub.js';
import {
    packModuleZip,
    signPluginAuthorship,
    verifyPluginAuthorship,
    scanDirectoryForSecrets,
    checkPluginsUpdates,
    updateInstalledModule,
    readClassObject,
    normalizePricingPolicy,
} from '../sources/modules/marketplace/index.js';

function mkTempDir(prefix) {
    return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeFile(file, text) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text, 'utf-8');
}

async function makeSignedBundle({ rootDir, accountId, pluginId = '1c', version, files = {} }) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'seller-plugin-src-'));
    writeFile(path.join(dir, '$plugin', 'class.js'), `export default { label: '1С:Предприятие', version: ${Number(version) || 0}, category: 'Коннекторы', description: 'Коннектор 1С' };\n`);
    writeFile(path.join(dir, '$plugin', 'readme.md'), '# 1С:Предприятие\n\nПодключение к 1С через OData.\n');
    for (const [rel, text] of Object.entries(files))
        writeFile(path.join(dir, rel), text);
    const pricing = normalizePricingPolicy({ price: 100 }, { allowFree: false });
    const author = signPluginAuthorship({
        pluginId,
        version: String(version),
        classObj: { pricing },
        rootDir,
        ownerAccountId: accountId,
    });
    assert.ok(verifyPluginAuthorship(author));
    const packed = packModuleZip(dir, {
        moduleId: pluginId,
        kind: 'plugin',
        version: String(version),
        label: '1С:Предприятие',
        category: 'Коннекторы',
        summary: 'Коннектор 1С',
        price: 100,
        pricing,
        authorSignature: author,
        author,
        authorAccountId: accountId,
        authorName: 'author@example.org',
        folderName: '1C',
    });
    return { author, bundleBase64: packed.zipBase64, pricing, dir };
}

function publishInput({ bundle, version, author, accountId, pluginId = '1c', price = 100, pricing = null }) {
    return {
        moduleId: pluginId,
        kind: 'plugin',
        version: String(version),
        label: '1С:Предприятие',
        category: 'Коннекторы',
        summary: 'Коннектор 1С',
        folderName: '1C',
        price,
        pricing: pricing || bundle.pricing,
        authorSignature: author,
        authorAccountId: accountId,
        authorName: 'author@example.org',
        authorNodePubkey: author.nodePublicKey,
        bundleBase64: bundle.bundleBase64,
    };
}

describe('Продавец и модерация Маркетплейса', () => {
    it('версии целые: pending → одобрение → активная, новая версия не скрывает активную; чужие ключи блокируются', async () => {
        const tmp = mkTempDir('seller-hub-');
        const dataDir = path.join(tmp, 'hub');
        const authorRoot = path.join(tmp, 'author');
        writeFile(path.join(authorRoot, '$server', 'class.js'), 'export default {}');
        const hub = createMarketplaceHub({
            dataDir,
            allowAutoGenerateKey: true,
            requireModeration: true,
            autoApproveModeration: false,
        });
        try {
            const b1 = await makeSignedBundle({ rootDir: authorRoot, accountId: 'USR-1', version: 1 });
            const p1 = hub.publishModule(publishInput({ bundle: b1, version: 1, author: b1.author, accountId: 'USR-1' }));
            assert.equal(p1.status, 'pending', 'первая публикация ждёт модерации');
            assert.equal(p1.version, '1');
            assert.equal(hub.listCatalog().items.some(m => m.moduleId === '1c'), false, 'pending не виден в каталоге');
            assert.equal(hub.getPendingModerationQueue().length, 1, 'версия попала в очередь модерации');
            const stats1 = hub.getAuthorStats('USR-1');
            assert.equal(stats1.items[0].versions[0].status, 'pending');
            const approved1 = hub.moderateModule({ moduleId: '1c', version: '1', approve: true, note: 'ок' });
            assert.equal(approved1.status, 'active');
            assert.equal(hub.listCatalog().items.find(m => m.moduleId === '1c')?.version, '1');

            // Обновление: тот же аккаунт, но новый серверный ключ — разрешено, старая версия остаётся активной до одобрения.
            const authorRoot2 = path.join(tmp, 'author2');
            writeFile(path.join(authorRoot2, '$server', 'class.js'), 'export default {}');
            const b2 = await makeSignedBundle({ rootDir: authorRoot2, accountId: 'USR-1', version: 2, files: { '$plugin/lib/a.js': 'export const x = 2;\n' } });
            assert.notEqual(b2.author.nodePublicKey, b1.author.nodePublicKey);
            const p2 = hub.publishModule(publishInput({ bundle: b2, version: 2, author: b2.author, accountId: 'USR-1' }));
            assert.equal(p2.status, 'pending');
            assert.equal(p2.module.activeVersion, '1');
            assert.equal(hub.listCatalog().items.find(m => m.moduleId === '1c')?.version, '1', 'активная версия не подменяется до одобрения');
            assert.equal(hub.getPendingModerationQueue().length, 1);
            assert.equal(hub.moderateModule({ moduleId: '1c', version: '2', approve: true }).status, 'active');
            assert.equal(hub.listCatalog().items.find(m => m.moduleId === '1c')?.version, '2');

            // Отклонение новой версии не трогает активную.
            const b3 = await makeSignedBundle({ rootDir: authorRoot, accountId: 'USR-1', version: 3 });
            const p3 = hub.publishModule(publishInput({ bundle: b3, version: 3, author: b3.author, accountId: 'USR-1' }));
            assert.equal(p3.status, 'pending');
            const rej = hub.moderateModule({ moduleId: '1c', version: '3', approve: false, note: 'спорная лицензия' });
            assert.equal(rej.status, 'rejected');
            assert.equal(hub.listCatalog().items.find(m => m.moduleId === '1c')?.version, '2');
            const versions = hub.getModuleVersions('1c');
            assert.equal(versions.find(v => v.version === '3')?.status, 'rejected');
            assert.equal(versions.find(v => v.version === '3')?.moderationNote, 'спорная лицензия');

            // Чужой аккаунт не может занять/перезаписать модуль.
            assert.throws(() => hub.publishModule(publishInput({ bundle: b3, version: 4, author: b3.author, accountId: 'USR-2' })), /другим автором/);
        }
        finally {
            hub.close();
            await fsp.rm(tmp, { recursive: true, force: true });
        }
    });

    it('статическая модерация отклоняет опасный пакет с отчётом; автономный режим сам одобряет чистый', async () => {
        const tmp = mkTempDir('seller-hub-2-');
        const authorRoot = path.join(tmp, 'author');
        writeFile(path.join(authorRoot, '$server', 'class.js'), 'export default {}');
        const hub = createMarketplaceHub({ dataDir: path.join(tmp, 'hub'), allowAutoGenerateKey: true, requireModeration: true });
        const autoHub = createMarketplaceHub({
            dataDir: path.join(tmp, 'hub-auto'),
            allowAutoGenerateKey: true,
            requireModeration: true,
            autoApproveModeration: true,
            aiReviewer: async () => ({ approve: true, critical: false, confidence: 0.95, reason: 'рисков не найдено' }),
        });
        try {
            const bad = await makeSignedBundle({
                rootDir: authorRoot,
                accountId: 'USR-1',
                pluginId: 'bad',
                version: 1,
                files: { '$plugin/lib/bad.js': 'export const k = "sk-proj-123456789012345678901234567890123456";\n' },
            });
            const badRes = hub.publishModule(publishInput({ bundle: bad, version: 1, author: bad.author, accountId: 'USR-1', pluginId: 'bad' }));
            assert.equal(badRes.status, 'rejected');
            assert.ok(badRes.moderation?.reasons?.length > 0 || badRes.moderation?.checks?.secrets?.ok === false);
            assert.equal(hub.listModuleVersions('bad')[0].status, 'rejected');

            const clean = await makeSignedBundle({ rootDir: authorRoot, accountId: 'USR-1', pluginId: 'clean', version: 1 });
            const cleanRes = autoHub.publishModule(publishInput({ bundle: clean, version: 1, author: clean.author, accountId: 'USR-1', pluginId: 'clean' }));
            assert.equal(cleanRes.status, 'pending', 'до ИИ-экспертизы версия остаётся pending');
            assert.equal(autoHub.listCatalog().items.some(m => m.moduleId === 'clean'), false);
            const aiRes = await autoHub.runAiModeration({ moduleId: 'clean', version: '1' });
            assert.equal(aiRes.status, 'active', 'автономный режим одобрил чистую версию после ИИ-экспертизы');
            assert.equal(aiRes.ai?.approve, true);
            assert.equal(autoHub.listCatalog().items.some(m => m.moduleId === 'clean'), true);
            assert.equal(autoHub.listModuleVersions('clean')[0].report?.ai?.approve, true);

            // Недоступность ИИ оставляет публикацию в очереди.
            const noAiHub = createMarketplaceHub({ dataDir: path.join(tmp, 'hub-no-ai'), allowAutoGenerateKey: true, requireModeration: true, autoApproveModeration: true });
            const noAi = await makeSignedBundle({ rootDir: authorRoot, accountId: 'USR-1', pluginId: 'noai', version: 1 });
            const noAiRes = noAiHub.publishModule(publishInput({ bundle: noAi, version: 1, author: noAi.author, accountId: 'USR-1', pluginId: 'noai' }));
            assert.equal(noAiRes.status, 'pending');
            const skipped = await noAiHub.runAiModeration({ moduleId: 'noai', version: '1' });
            assert.equal(skipped.status, 'pending');
            assert.equal(skipped.skipped, true);
            noAiHub.close();
        }
        finally {
            hub.close();
            autoHub.close();
            await fsp.rm(tmp, { recursive: true, force: true });
        }
    });

    it('корневой плагин без блока marketplace (1C) получает обновление по ID и обновляется', async () => {
        const tmp = mkTempDir('seller-update-');
        const authorRoot = path.join(tmp, 'author');
        writeFile(path.join(authorRoot, '$server', 'class.js'), 'export default {}');
        const hubDir = path.join(tmp, 'hub');
        const hub = createMarketplaceHub({ dataDir: hubDir, allowAutoGenerateKey: true });
        const server = http.createServer((req, res) => {
            hub.handleHttpRequest(req, res).catch(err => { res.writeHead(500); res.end(String(err?.message || err)); });
        });
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        const hubUrl = `http://127.0.0.1:${server.address().port}`;
        try {
            const b2 = await makeSignedBundle({ rootDir: authorRoot, accountId: 'USR-1', version: 2 });
            hub.publishModule(publishInput({ bundle: b2, version: 2, author: b2.author, accountId: 'USR-1' }));
            hub.updateModuleListing({ moduleId: '1c', price: 0, isAdmin: true });
            assert.equal(hub.listCatalog().items.find(m => m.moduleId === '1c')?.version, '2');

            const rootDir = path.join(tmp, 'client');
            const pluginDir = path.join(rootDir, 'PLUGINS', '1C');
            writeFile(path.join(pluginDir, '$plugin', 'class.js'), "export default { label: '1С:Предприятие', version: 1, category: 'Коннекторы' };\n");
            writeFile(path.join(pluginDir, '$plugin', 'readme.md'), '# 1С\n');
            const modulesRoot = path.join(rootDir, 'PLUGINS');

            const checked = await checkPluginsUpdates({ modulesRootDir: modulesRoot, rootDir, hubUrl });
            const u = checked.updates.find(x => x.moduleId === '1c');
            assert.ok(u, 'несвязанный корневой плагин 1C попал в проверку обновлений');
            assert.equal(u.hasUpdate, true);
            assert.equal(u.currentVersion, '1');
            assert.equal(u.latestVersion, '2');

            const upd = await updateInstalledModule({ moduleId: '1c', targetDir: pluginDir, hubUrl, rootDir });
            assert.equal(upd.ok, true);
            assert.equal(upd.version, '2');
            const cls = await readClassObject(path.join(pluginDir, '$plugin', 'class.js'));
            assert.equal(String(cls.version), '2');
            assert.equal(cls.marketplace?.moduleId, '1c');
            assert.equal(cls.marketplace?.version, '2');
            assert.equal(cls.disabled, undefined, 'disabled:true из пакета не переносится');
        }
        finally {
            await new Promise(resolve => server.close(resolve));
            hub.close();
            await fsp.rm(tmp, { recursive: true, force: true });
        }
    });
});
