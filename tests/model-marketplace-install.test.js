/**
 * Покупательская часть Маркетплейса без дублей: стандартные методы контейнера `/PLUGINS` (`$domain`).
 *
 * Проверяется: `marketplace_catalog(kind: 'model')` — витрина моделей из общего каталога; `marketplace_buy`
 * ставит модель (вид `model` из метаданных хаба, а не только из параметра) в `/MODELS/<Провайдер>/<id>`,
 * затем готовит среду Python (`ensureModelPythonRuntime`) под модальность карточки; матрица прав
 * (`enforcePermissions`) требует реального корневого босса; без прав BOSS покупка отклоняется.
 * Реальная установка пакетов Python подменяется хуком `_setAutoProvisionForTest`.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { createMarketplaceHub } from '../PLUGINS/marketplace/$plugin/lib/hub.js';
import { saveOwnerTokenBinding } from '../sources/modules/license/index.js';

const REPO = path.resolve(import.meta.dirname, '..');
const ADMIN = 'ADMIN';
const asAdmin = { session: { uid: ADMIN, principal: { kind: 'user', id: ADMIN } } };

let tmp = '';
let savedCwd = '';
let savedWork = null;
let hub = null;
let hubServer = null;
let hubUrl = '';
let hubKeys = null;
let localEngine = null;
let weightBytes = null;

function write(rel, text) {
    const full = path.join(tmp, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, text, 'utf-8');
}

function copyRepo(rel, filter = null) {
    const opts = filter ? { recursive: true, filter } : { recursive: true };
    fs.cpSync(path.join(REPO, rel), path.join(tmp, rel), opts);
}

function sha256(buf) {
    return crypto.createHash('sha256').update(buf).digest('hex');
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

describe('Модель из Маркетплейса: marketplace_catalog(kind)/marketplace_buy и Python-среда модели', () => {
    before(async () => {
        savedCwd = process.cwd();
        savedWork = globalThis.WORK;
        delete process.env.WORK_DEV;
        tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'work-model-mp-install-'));
        write('$server/class.js', `export default { label: 'WORK', isServer: true, isSystem: true, users: '/USERS', '#security': { BOSS: '${ADMIN}' } };\n`);
        copyRepo('$server/$folder');
        copyRepo('sources');
        copyRepo('PLUGINS/$domain');
        copyRepo('PLUGINS/1C');
        copyRepo('MODELS/$domain');
        // Локальный провайдер — без тяжёлых #runtime/#datasets.
        copyRepo('MODELS/Local/$provider', (src) => !/[\\/](#runtime|#datasets)([\\/]|$)/.test(src));
        write(`USERS/${ADMIN}/$user/class.js`, `export default { label: 'Админ', email: 'admin@example.org' };\n`);
        copyRepo('USERS/$user');
        write('PROJ/$project/class.js', "export default { label: 'Проект', isProject: true, db: true };\n");
        // Готовая локальная модель (вид товара `model`) с маленьким файлом весов.
        write('MODELS/Local/TestTTS/$ai/class.js', `export default ${JSON.stringify({
            label: 'Test TTS (MIT)', version: 0, modality: 'audio', capabilities: ['tts', 'voice'], protocol: 'local',
            primaryFile: 'model.pt', marketplace: { kind: 'model', provider: 'Local', pricing: { model: 'free' } },
        }, null, 4)};\n`);
        write('MODELS/Local/TestTTS/$ai/readme.md', '# Test TTS\n');
        weightBytes = crypto.randomBytes(2048);
        write('MODELS/Local/TestTTS/$ai/#weights/model.pt', '');
        fs.writeFileSync(path.join(tmp, 'MODELS/Local/TestTTS/$ai/#weights/model.pt'), weightBytes);
        fs.copyFileSync(path.join(REPO, 'package.json'), path.join(tmp, 'package.json'));
        try { fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(tmp, 'node_modules'), 'junction'); } catch { /* already linked */ }

        hub = createMarketplaceHub({ dataDir: path.join(tmp, 'hub-data'), allowAutoGenerateKey: true, requireModeration: false });
        hubKeys = hub.getKeys();
        // Клиент доверяет ключу локального хаба (штатный #system/hub-authority.json) — лицензии модулей проверяются.
        write('$server/#system/hub-authority.json', JSON.stringify({ publicKey: hubKeys.publicKey }));
        hubServer = http.createServer((req, res) => {
            hub.handleHttpRequest(req, res).catch(err => {
                res.writeHead(err?.status || 500);
                res.end(JSON.stringify({ error: String(err?.message || err) }));
            });
        });
        await new Promise(resolve => hubServer.listen(0, '127.0.0.1', resolve));
        hubUrl = `http://127.0.0.1:${hubServer.address().port}`;

        process.chdir(tmp);
        await import(pathToFileURL(path.join(tmp, 'sources/reactor.js')).href);
        const { $server } = await import(pathToFileURL(path.join(tmp, 'sources/server/server.js')).href);
        globalThis.WORK = new $server();
        await globalThis.WORK.init;

        const token = makeSignedOwnerToken({ hubUrl, accountId: 'ACC-AUTHOR', email: 'author@example.org', tokenId: 'TOK-A' }, hubKeys.privateKey);
        saveOwnerTokenBinding(token, { systemDir: path.join(tmp, '$server', '#system'), trustedPublicKey: hubKeys.publicKey });
        localEngine = await import(pathToFileURL(path.join(tmp, 'sources/modules/trainer/local-engine.js')).href);
    });

    after(async () => {
        try { localEngine?._setAutoProvisionForTest?.(null); } catch { /* ignore */ }
        try { hubServer?.close(); } catch { /* ignore */ }
        try { hub?.close(); } catch { /* ignore */ }
        await new Promise(r => setTimeout(r, 80));
        if (tmp) {
            try { fs.unlinkSync(path.join(tmp, 'node_modules')); } catch { /* ignore */ }
            await fsp.rm(tmp, { recursive: true, force: true }).catch(() => {});
        }
        process.chdir(savedCwd);
        globalThis.WORK = savedWork;
    });

    it('1. Витрина kind=model и стандартная покупка: установка модели + подготовка Python-среды', async () => {
        const model = await globalThis.WORK.get_item('/MODELS/Local/TestTTS');
        assert.ok(model, 'модель видна в дереве');
        const pub = await model.publish({ ...asAdmin });
        assert.equal(pub.ok, true);
        assert.equal(pub.module.kind, 'model');
        assert.equal(pub.module.provider, 'Local');
        assert.equal(pub.module.status, 'active', 'без модерации товар сразу активен');
        assert.equal(pub.module.price, 100, 'авторский free-тариф приводится к минимуму 100 ₽');
        const moduleId = pub.module.moduleId;
        // Бесплатная раздача — только у официальных товаров: админ хаба открывает товар бесплатно для проверки установки.
        hub.updateModuleListing({ moduleId, price: 0, isAdmin: true });

        // Плагин 1C тоже публикуем — фильтр kind=model не должен показывать его в разделе моделей.
        const onec = await globalThis.WORK.get_item('/PLUGINS/1C');
        const pubPlugin = await onec.publish({ ...asAdmin });
        assert.equal(pubPlugin.module.kind, 'plugin');

        const domain = await globalThis.WORK.get_item('/PLUGINS');
        assert.ok(domain, 'контейнер /PLUGINS ($domain) загружен');
        const models = await domain.marketplace_catalog({ kind: 'model' });
        assert.equal(models.ok, true);
        assert.ok(models.items.length >= 1, 'витрина моделей не пуста');
        assert.ok(models.items.every(x => x.kind === 'model'), 'с фильтром kind=model — только модели');
        assert.ok(models.items.some(x => x.moduleId === moduleId), 'опубликованная модель видна в витрине моделей');
        const all = await domain.marketplace_catalog({});
        assert.equal(all.ok, true);
        assert.ok(all.items.some(x => x.kind === 'plugin'), 'общий каталог без фильтра показывает и плагины');

        // Скрываем локальную копию — покупатель ставит модель с нуля.
        fs.rmSync(path.join(tmp, 'MODELS/Local/TestTTS'), { recursive: true, force: true });

        const calls = [];
        localEngine._setAutoProvisionForTest(async (modality, opts) => {
            calls.push({ modality, ...opts });
            return { ok: true, packages: ['torch'] };
        });

        const bought = await domain.marketplace_buy({ moduleId, kind: 'model', ...asAdmin });
        assert.equal(bought.ok, true);
        assert.equal(bought.kind, 'model');
        const targetDir = path.join(tmp, 'MODELS', 'Local', 'TestTTS');
        assert.equal(path.resolve(bought.targetDir), path.resolve(targetDir), 'модель установлена в /MODELS/Local/TestTTS');
        assert.ok(fs.existsSync(path.join(targetDir, '$ai', 'class.js')), 'карточка модели установлена');
        const weightFile = path.join(targetDir, '$ai', '#weights', 'model.pt');
        assert.ok(fs.existsSync(weightFile), 'веса модели установлены');
        assert.equal(sha256(fs.readFileSync(weightFile)), sha256(weightBytes), 'веса совпадают с оригиналом');
        assert.equal(bought.pythonProvision?.ok, true, 'после установки модели вызвана подготовка среды Python');
        assert.equal(calls.length, 1);
        assert.equal(calls[0].modality, 'tts', 'модальность определена по capabilities карточки модели');
        assert.equal(calls[0].weightsDir, path.join(targetDir, '$ai', '#weights'));

        // Вид товара берётся из метаданных хаба, даже если kind не передан; Python-шаг всё равно срабатывает.
        fs.rmSync(targetDir, { recursive: true, force: true });
        const again = await domain.marketplace_buy({ moduleId, ...asAdmin });
        assert.equal(again.ok, true);
        assert.equal(again.kind, 'model', 'kind=model определён по метаданным хаба без параметра kind');
        assert.equal(again.pythonProvision?.ok, true);
        assert.equal(calls.length, 2);
        assert.equal(calls[1].modality, 'tts');
        assert.ok(fs.existsSync(weightFile), 'модель переустановлена');
    });

    it('2. Права: покупка — только BOSS; матрица не пускает модель-projectBoss, enforcePermissions требует rootBoss', async () => {
        const domain = await globalThis.WORK.get_item('/PLUGINS');
        const moduleId = hub.listCatalog().items.find(m => m.kind === 'model').moduleId;

        // Не-босс: доступ запрещён.
        await assert.rejects(
            () => domain.marketplace_buy({ moduleId, session: { uid: 'GUEST', principal: { kind: 'user', id: 'GUEST' } } }),
            /Доступ запрещён/,
        );

        const mp = await import(pathToFileURL(path.join(tmp, 'sources/modules/marketplace/index.js')).href);
        assert.equal(mp.canInstallKind('model', { rootBoss: true }), true, 'модель ставит BOSS корня');
        assert.equal(mp.canInstallKind('model', { rootBoss: false, projectBoss: true }), false, 'projectBoss модель не ставит');
        await assert.rejects(
            () => mp.buyAndInstallModule({ moduleId, hubUrl, rootDir: tmp, enforcePermissions: true }),
            /Недостаточно прав/,
            'без реального корневого босса установка модели отклоняется матрицей прав',
        );
    });
});
