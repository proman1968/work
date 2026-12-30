/**
 * Граф зависимостей (`requires`) Маркетплейса при покупке/установке:
 *  - резолвер строит топологический порядок, ловит циклы и отсутствующие зависимости;
 *  - бесплатные зависимости ставятся автоматически ДО покупки корня;
 *  - платные зависимости — явный отказ со списком и итогом ДО списания с кошелька;
 *  - цикл/отсутствующая зависимость отменяют установку до покупки корня.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import {
    resolveRequiresGraph,
    pushModuleToMarketplace,
    buyAndInstallModule,
    planModuleRequires,
} from '../sources/modules/marketplace/index.js';
import { createMarketplaceHub } from '../PLUGINS/marketplace/$plugin/lib/hub.js';
import { saveOwnerTokenBinding } from '../sources/modules/license/index.js';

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

describe('Маркетплейс: граф requires при покупке', () => {
    let tmp = '';
    let hub = null;
    let server = null;
    let hubUrl = '';
    let authorRoot = '';
    let buyerRoot = '';
    let modulesRootDir = '';

    async function publishPlugin(folderName, { requires = [], price = 100, label = folderName } = {}) {
        const dir = path.join(authorRoot, 'PLUGINS', folderName);
        fs.mkdirSync(path.join(dir, '$plugin'), { recursive: true });
        fs.writeFileSync(path.join(dir, '$plugin', 'class.js'), `export default { label: ${JSON.stringify(label)}, version: 0 };\n`, 'utf-8');
        fs.writeFileSync(path.join(dir, '$plugin', 'readme.md'), `# ${label}\n`, 'utf-8');
        const res = await pushModuleToMarketplace({
            moduleDir: dir,
            relPath: folderName,
            hubUrl,
            rootDir: authorRoot,
            overrides: { price, requires },
        });
        assert.equal(res.ok, true);
        return { moduleId: res.module.moduleId, dir };
    }

    before(async () => {
        tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'work-requires-graph-'));
        authorRoot = path.join(tmp, 'author');
        buyerRoot = path.join(tmp, 'buyer');
        modulesRootDir = path.join(buyerRoot, 'PLUGINS');
        fs.mkdirSync(path.join(authorRoot, '#system'), { recursive: true });
        fs.mkdirSync(path.join(buyerRoot, '#system'), { recursive: true });
        fs.mkdirSync(modulesRootDir, { recursive: true });

        hub = createMarketplaceHub({ dataDir: path.join(tmp, 'hub-data'), allowAutoGenerateKey: true, requireModeration: false });
        const keys = hub.getKeys();
        server = http.createServer((req, res) => {
            hub.handleHttpRequest(req, res).catch(err => {
                res.writeHead(err?.status || 500);
                res.end(JSON.stringify({ error: String(err?.message || err) }));
            });
        });
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        hubUrl = `http://127.0.0.1:${server.address().port}`;

        const authorToken = makeSignedOwnerToken({ hubUrl, accountId: 'ACC-AUTHOR', email: 'author@example.org', tokenId: 'TOK-A' }, keys.privateKey);
        const buyerToken = makeSignedOwnerToken({ hubUrl, accountId: 'ACC-BUYER', email: 'buyer@example.org', tokenId: 'TOK-B' }, keys.privateKey);
        saveOwnerTokenBinding(authorToken, { systemDir: path.join(authorRoot, '#system'), trustedPublicKey: keys.publicKey });
        saveOwnerTokenBinding(buyerToken, { systemDir: path.join(buyerRoot, '#system'), trustedPublicKey: keys.publicKey });
        hub.creditWallet({ accountId: 'ACC-BUYER', amount: 5000 });
    });

    after(async () => {
        try { server?.close(); } catch { /* ignore */ }
        try { hub?.close(); } catch { /* ignore */ }
        await new Promise(r => setTimeout(r, 50));
        if (tmp)
            await fsp.rm(tmp, { recursive: true, force: true }).catch(() => {});
    });

    it('1. Резолвер: порядок «зависимости → корень», бесплатные/платные, циклы и отсутствующие', () => {
        const graph = resolveRequiresGraph({
            rootId: 'app',
            requiresById: { app: ['lib-a', 'ui'], 'lib-a': ['core'], ui: [], core: [] },
            priceById: { app: 200, 'lib-a': 0, ui: 300, core: 0 },
        });
        assert.equal(graph.ok, true);
        assert.equal(graph.order.at(-1), 'app', 'корень последним');
        assert.deepEqual(graph.freeAutoInstall.sort(), ['core', 'lib-a'], 'бесплатные — автоустановка');
        assert.deepEqual(graph.checkoutItems, ['ui'], 'платные — в чек');
        assert.equal(graph.checkoutTotal, 300);
        assert.ok(graph.order.indexOf('core') < graph.order.indexOf('lib-a'), 'транзитивная зависимость раньше');

        const cyc = resolveRequiresGraph({ rootId: 'a', requiresById: { a: ['b'], b: ['a'] } });
        assert.equal(cyc.ok, false);
        assert.equal(cyc.cycles.length >= 1, true, 'цикл обнаружен');

        const miss = resolveRequiresGraph({ rootId: 'a', requiresById: { a: ['ghost'] } });
        assert.deepEqual(miss.missing, [{ from: 'a', requires: 'ghost' }], 'отсутствующая зависимость найдена');
    });

    it('2. Бесплатная зависимость ставится автоматически до покупки корня', async () => {
        const depFree = await publishPlugin('DepFree', { price: 100, label: 'Бесплатная база' });
        hub.updateModuleListing({ moduleId: depFree.moduleId, price: 0, isAdmin: true });
        const root = await publishPlugin('RootWithFree', { price: 200, requires: [depFree.moduleId], label: 'Корень с базой' });

        const before = hub.getWalletBalance('ACC-BUYER');
        const res = await buyAndInstallModule({
            moduleId: root.moduleId,
            hubUrl,
            rootDir: buyerRoot,
            modulesRootDir,
            trustedPublicKey: hub.getKeys().publicKey,
        });
        assert.equal(res.ok, true);
        assert.equal(res.kind, 'plugin');
        assert.ok(res.installedDependencies.some(d => d.moduleId === depFree.moduleId && d.dependency === true), 'бесплатная зависимость установлена автоматически');
        assert.ok(fs.existsSync(path.join(modulesRootDir, 'DepFree', '$plugin', 'class.js')), 'папка бесплатной зависимости на диске');
        assert.ok(fs.existsSync(path.join(modulesRootDir, 'RootWithFree', '$plugin', 'class.js')), 'корневой товар установлен');
        assert.equal(hub.getWalletBalance('ACC-BUYER'), before - 200, 'списан только корневой товар (зависимость бесплатна)');
    });

    it('3. Платная зависимость — явный отказ со списком и итогом ДО списания', async () => {
        const depPaid = await publishPlugin('DepPaid', { price: 300, label: 'Платная база' });
        const root = await publishPlugin('RootWithPaid', { price: 200, requires: [depPaid.moduleId], label: 'Корень с платной базой' });
        const before = hub.getWalletBalance('ACC-BUYER');
        let caught = null;
        try {
            await buyAndInstallModule({
                moduleId: root.moduleId,
                hubUrl,
                rootDir: buyerRoot,
                modulesRootDir,
                trustedPublicKey: hub.getKeys().publicKey,
            });
        }
        catch (err) { caught = err; }
        assert.ok(caught, 'установка отклонена');
        assert.equal(caught.code, 'REQUIRES_PAID');
        assert.match(caught.message, new RegExp(depPaid.moduleId));
        assert.match(caught.message, /300\s*₽/);
        assert.deepEqual(caught.checkoutItems, [depPaid.moduleId]);
        assert.equal(caught.checkoutTotal, 300);
        assert.equal(hub.getWalletBalance('ACC-BUYER'), before, 'кошелёк не списан при отказе');
        assert.equal(fs.existsSync(path.join(modulesRootDir, 'RootWithPaid')), false, 'корень не установлен');
    });

    it('4. Цикл и отсутствующая зависимость отменяют установку до покупки', async () => {
        const a = await publishPlugin('CycA', { price: 100, requires: ['cycb'], label: 'Цикл A' });
        await publishPlugin('CycB', { price: 100, requires: ['cyca'], label: 'Цикл B' });
        const rootMiss = await publishPlugin('RootMissing', { price: 100, requires: ['no-such-module'], label: 'Корень с пропажей' });
        const before = hub.getWalletBalance('ACC-BUYER');
        await assert.rejects(() => buyAndInstallModule({
            moduleId: a.moduleId,
            hubUrl,
            rootDir: buyerRoot,
            modulesRootDir,
            trustedPublicKey: hub.getKeys().publicKey,
        }), /Циклическая зависимость/);
        await assert.rejects(() => buyAndInstallModule({
            moduleId: rootMiss.moduleId,
            hubUrl,
            rootDir: buyerRoot,
            modulesRootDir,
            trustedPublicKey: hub.getKeys().publicKey,
        }), /Не найдена зависимость «no-such-module»/);
        assert.equal(hub.getWalletBalance('ACC-BUYER'), before, 'кошелёк не списан');
        assert.equal(fs.existsSync(path.join(modulesRootDir, 'CycA')), false, 'циклический корень не установлен');
        assert.equal(fs.existsSync(path.join(modulesRootDir, 'RootMissing')), false, 'корень с пропажей не установлен');
    });

    it('6. Права зависимостей проверяются до установки, fail-closed без плана, уже установленная зависимость не переустанавливается', async () => {
        // dep-free уже установлен в modulesRootDir тестом 2 — новый корень с ним не переустанавливает зависимость.
        const root2 = await publishPlugin('RootWithFree2', { price: 120, requires: ['depfree'], label: 'Второй корень с базой' });
        const res2 = await buyAndInstallModule({
            moduleId: root2.moduleId,
            hubUrl,
            rootDir: buyerRoot,
            modulesRootDir,
            trustedPublicKey: hub.getKeys().publicKey,
        });
        assert.equal(res2.ok, true);
        assert.equal(res2.installedDependencies.some(d => d.moduleId === 'depfree'), false, 'уже установленная бесплатная зависимость не переустанавливается');

        // Нет прав корня на зависимость (kind=plugin) — отказ до установки/списания.
        const root3 = await publishPlugin('RootPerm', { price: 130, requires: ['depfree'], label: 'Корень с правами' });
        const before = hub.getWalletBalance('ACC-BUYER');
        await assert.rejects(() => buyAndInstallModule({
            moduleId: root3.moduleId,
            hubUrl,
            rootDir: buyerRoot,
            modulesRootDir,
            trustedPublicKey: hub.getKeys().publicKey,
            enforcePermissions: true,
            projectBoss: true,
        }), /Недостаточно прав для установки зависимости «depfree»/);
        assert.equal(hub.getWalletBalance('ACC-BUYER'), before, 'кошелёк не списан при отказе прав');
        assert.equal(fs.existsSync(path.join(modulesRootDir, 'RootPerm')), false, 'корень не установлен');

        // Каталог не содержит корень → план недоступен → fail-closed до покупки.
        await assert.rejects(() => buyAndInstallModule({
            moduleId: 'ghost-not-in-catalog',
            hubUrl,
            rootDir: buyerRoot,
            modulesRootDir,
            trustedPublicKey: hub.getKeys().publicKey,
        }), /Не удалось проверить зависимости товара/);
        assert.equal(hub.getWalletBalance('ACC-BUYER'), before, 'кошелёк не списан без плана');
    });

    it('5. План зависимостей planModuleRequires обогащает элементы каталога видом и провайдером', async () => {
        const dep = await publishPlugin('PlanDep', { price: 100, label: 'План база' });
        hub.updateModuleListing({ moduleId: dep.moduleId, price: 0, isAdmin: true });
        const root = await publishPlugin('PlanRoot', { price: 150, requires: [dep.moduleId], label: 'План корень' });
        const plan = await planModuleRequires({ hubUrl, rootDir: buyerRoot, moduleId: root.moduleId });
        assert.ok(plan, 'план построен');
        assert.equal(plan.rootId, root.moduleId);
        assert.equal(plan.items.find(i => i.moduleId === root.moduleId)?.kind, 'plugin');
        assert.equal(plan.items.find(i => i.moduleId === dep.moduleId)?.free, true);
        assert.equal(plan.items.find(i => i.moduleId === root.moduleId)?.isRoot, true);
    });
});
