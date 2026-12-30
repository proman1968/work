/**
 * Публикация класса — действие босса «Публиковать» и единая форма плагина «Продавец» (ветка
 * `$folder/$class/handlers/.../actions/publish`, без активного «Продавца» действия нет):
 * предпросмотр `publish_preview` → форма подготовки → метод `publish`.
 *
 * Проверяется: действие (из ветки «Продавца») и серверные методы доступны любому собственному классу (плагин, модель, проектный плагин),
 * allowUse = собственный класс (не купленный, не publishable:false, свой ключ, непродаваемый тип скрыт),
 * предпросмотр ничего не меняет и не отправляет; публикация сама поднимает целую версию на 1, пишет её и
 * подпись происхождения (`origin`) в class.js, упаковывает без секретов, отправляет на хаб (pending → модерация);
 * проектный плагин уходит в библиотеку /PLUGINS; рождение нового класса подписывается ключом узла;
 * экран «Мои публикации» плагина «Продавец» показывает товары автора после стандартной публикации.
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
import AdmZip from 'adm-zip';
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
let ServerClass = null;

function write(rel, text) {
    const full = path.join(tmp, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, text, 'utf-8');
}

function copyRepo(rel) {
    fs.cpSync(path.join(REPO, rel), path.join(tmp, rel), { recursive: true });
}

function collectNodes(node, out = []) {
    if (!node || typeof node !== 'object')
        return out;
    out.push(node);
    for (const ch of node.items || [])
        collectNodes(ch, out);
    return out;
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

describe('Публикация класса: стандартное действие «Публиковать» ($class)', () => {
    before(async () => {
        savedCwd = process.cwd();
        savedWork = globalThis.WORK;
        delete process.env.WORK_DEV;
        tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'work-class-publish-'));
        write('$server/class.js', `export default { label: 'WORK', isServer: true, isSystem: true, users: '/USERS', '#security': { BOSS: '${ADMIN}' } };\n`);
        copyRepo('$server/$folder');
        copyRepo('sources');
        copyRepo('PLUGINS/$domain');
        copyRepo('PLUGINS/Seller');
        // Локальный плагин-хаб сюда не копируем: в этом тесте хаб — отдельный сервер (HTTP), иначе
        // экран «Мои публикации» искал бы локальный хаб в этом дереве и не нашёл бы товаров автора.
        copyRepo('PLUGINS/1C');
        // «Продавец» активен — его ветка поставляет действие/форму «Публиковать» всем $class и экран «Мои публикации».
        {
            const sellerCls = path.join(tmp, 'PLUGINS/Seller/$plugin/class.js');
            fs.writeFileSync(sellerCls, fs.readFileSync(sellerCls, 'utf-8').replace(/\bdisabled:\s*true,/, 'disabled: false,'), 'utf-8');
        }
        write(`USERS/${ADMIN}/$user/class.js`, `export default { label: 'Админ', email: 'admin@example.org' };\n`);
        copyRepo('USERS/$user');
        write('PROJ/$project/class.js', "export default { label: 'Проект', isProject: true, db: true };\n");
        write('PROJ/MyP/$plugin/class.js', "export default { label: 'Мой плагин', version: 0 };\n");
        write('PROJ/MyCat/$catalog/class.js', "export default { label: 'Мой справочник', version: 0 };\n");
        write('USERS/UP/$plugin/class.js', "export default { label: 'Плагин пользователей', version: 0 };\n");
        // Готовая локальная модель (вид товара `model`) с маленьким файлом весов.
        write('MODELS/Local/TestModel/$ai/class.js', `export default ${JSON.stringify({
            label: 'TestModel', version: 0, modality: 'audio', capabilities: ['tts', 'voice'], protocol: 'local',
            primaryFile: 'model.pt', marketplace: { kind: 'model', provider: 'Local', pricing: { model: 'free' } },
        }, null, 4)};\n`);
        write('MODELS/Local/TestModel/$ai/readme.md', '# TestModel\n');
        fs.mkdirSync(path.join(tmp, 'MODELS/Local/TestModel/$ai/#weights'), { recursive: true });
        fs.writeFileSync(path.join(tmp, 'MODELS/Local/TestModel/$ai/#weights/model.pt'), crypto.randomBytes(2048));
        // Секрет в #system не должен попасть в пакет публикации.
        write('PLUGINS/1C/$plugin/#system/class.js', "export default { password: 'TOP-SECRET-VALUE' };\n");
        fs.copyFileSync(path.join(REPO, 'package.json'), path.join(tmp, 'package.json'));
        try { fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(tmp, 'node_modules'), 'junction'); } catch { /* already linked */ }

        hub = createMarketplaceHub({ dataDir: path.join(tmp, 'hub-data'), allowAutoGenerateKey: true, requireModeration: true });
        hubKeys = hub.getKeys();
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
        ServerClass = $server;
        globalThis.WORK = new $server();
        await globalThis.WORK.init;

        const token = makeSignedOwnerToken({ hubUrl, accountId: 'ACC-AUTHOR', email: 'author@example.org', tokenId: 'TOK-A' }, hubKeys.privateKey);
        saveOwnerTokenBinding(token, { systemDir: path.join(tmp, '$server', '#system'), trustedPublicKey: hubKeys.publicKey });
    });

    after(async () => {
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

    it('1. Действие «Публиковать» и методы publish/publish_preview есть у любого класса; allowUse = собственный класс', async () => {
        const onec = await globalThis.WORK.get_item('/PLUGINS/1C');
        const model = await globalThis.WORK.get_item('/MODELS/Local/TestModel');
        const projPlugin = await globalThis.WORK.get_item('/PROJ/MyP');
        const userPlugin = await globalThis.WORK.get_item('/USERS/UP');
        assert.ok(onec && model && projPlugin && userPlugin, 'узлы загружены');

        // Действие и единая форма публикации поставляются веткой активного плагина «Продавец» всем $class.
        for (const node of [onec, model, projPlugin]) {
            const actions = await node.handlers({ path: '//form/system/actions', role: 'BOSS' });
            const publish = (actions?.items || []).find(x => x.id === 'publish');
            assert.ok(publish, `у ${node.path} есть действие «Публиковать»`);
            assert.equal(publish.label, 'Публиковать');
            assert.equal(publish.category, 'Маркетплейс');
            assert.equal(publish.order, 60);
            assert.equal(publish.pluginPath, '/PLUGINS/Seller', 'действие приходит из ветки плагина «Продавец»');
            assert.equal(typeof node.publish, 'function', `метод publish есть у ${node.path}`);
            assert.equal(typeof node.publish_preview, 'function', `метод publish_preview есть у ${node.path}`);
            const menuPublish = collectNodes(await node.handlers({ path: '', role: 'BOSS' })).find(n => n.id === 'publish');
            assert.ok(menuPublish, `«Публиковать» есть в контекстном меню ${node.path}`);
        }

        // /USERS (publishable: false) — действия нет.
        const userActions = await userPlugin.handlers({ path: '//form/system/actions', role: 'BOSS' });
        assert.equal((userActions?.items || []).some(x => x.id === 'publish'), false, 'в /USERS действия «Публиковать» нет');

        // allowUse: декларативные признаки + свой ключ (действие из ветки «Продавца»).
        const publishPath = path.join(tmp, 'PLUGINS/Seller/$plugin/$folder/$class/handlers/pages/form/system/actions/publish/$handler/class.js');
        const publishDef = (await import(pathToFileURL(publishPath).href)).default;
        assert.equal(await publishDef.allowUse({ DATA: { publishable: false } }), false, 'publishable:false скрывает «Публиковать»');
        assert.equal(await publishDef.allowUse({ DATA: { marketplace: { source: 'purchased' } } }), false, 'купленный класс не публикуется');
        assert.equal(await publishDef.allowUse({
            DATA: {}, type: '$provider', real_dir: path.join(tmp, 'MODELS/Local'), path: '/MODELS/Local',
        }), false, 'непродаваемый тип ($provider) скрыт');
        const mpMod = await import(pathToFileURL(path.join(tmp, 'sources/modules/marketplace/index.js')).href);
        const foreignOrigin = mpMod.signClassOrigin({ classId: '1C', type: '$plugin', rootDir: path.join(tmp, 'foreign-root') });
        assert.equal(await publishDef.allowUse({
            DATA: { origin: foreignOrigin }, type: '$plugin', real_dir: path.join(tmp, 'PLUGINS/1C'), path: '/PLUGINS/1C',
        }), false, 'класс с чужой подписью происхождения не публикуется');
        assert.equal(await publishDef.allowUse({
            DATA: {}, type: '$plugin', real_dir: path.join(tmp, 'PLUGINS/1C'), path: '/PLUGINS/1C',
        }), true, 'свой неподписанный класс публикуем (доподпишется при первой публикации)');
        assert.equal(await publishDef.allowUse({
            DATA: {}, type: '$plugin', real_dir: path.join(tmp, 'PLUGINS/1C'), path: '/PLUGINS/1C',
            is_real_boss: async () => false,
        }, { session: { uid: 'X' } }), false, 'для сессии — только реальный босс');

        // Класс данных-потомок ($catalog → цепочка типов $data) — тоже товар Маркетплейса (kind class).
        const myCat = await globalThis.WORK.get_item('/PROJ/MyCat');
        assert.ok(myCat, 'справочник-потомок $catalog загружен');
        const catActions = await myCat.handlers({ path: '//form/system/actions', role: 'BOSS' });
        assert.ok((catActions?.items || []).some(x => x.id === 'publish'), 'у класса данных-потомка есть «Публиковать»');
        assert.equal(typeof myCat.publish, 'function');
    });

    it('2. Предпросмотр publish_preview — пробная сборка: версия +1, состав и веса, без изменений, без отправки и без создания ключа', async () => {
        const keyFile = path.join(tmp, '$server', '#system', 'node-key.json');
        assert.equal(fs.existsSync(keyFile), false, 'до публикации ключ узла ещё не создан');
        const onec = await globalThis.WORK.get_item('/PLUGINS/1C');
        const clsFile = path.join(tmp, 'PLUGINS/1C/$plugin/class.js');
        const before = fs.readFileSync(clsFile, 'utf-8');
        const preview = await onec.publish_preview({ ...asAdmin });
        assert.equal(preview.ok, true);
        assert.equal(preview.preview, true);
        assert.equal(preview.target, 'marketplace');
        assert.equal(preview.kind, 'plugin');
        assert.equal(preview.moduleId, '1c');
        assert.equal(preview.version, '1', 'класс version 0 → следующая версия 1');
        // Единая форма: Описание/Категория/Цена из payload применяются в предпросмотре; 0 ₽ неофициального → 100 ₽.
        const overridden = await onec.publish_preview({ ...asAdmin, post: JSON.stringify({ summary: 'Новое описание', category: 'Коннекторы', price: 250 }) });
        assert.equal(overridden.summary, 'Новое описание');
        assert.equal(overridden.category, 'Коннекторы');
        assert.equal(overridden.price, 250, 'цена из формы применена');
        const clamped = await onec.publish_preview({ ...asAdmin, post: JSON.stringify({ price: 0 }) });
        assert.equal(clamped.price, 100, 'price 0 неофициального приводится к минимуму 100 ₽');
        assert.equal(fs.readFileSync(clsFile, 'utf-8'), before, 'предпросмотр с формой не меняет class.js');
        assert.ok(preview.files >= 1);
        assert.match(String(preview.archiveFilename), /1C-v1/);
        assert.equal(fs.readFileSync(clsFile, 'utf-8'), before, 'предпросмотр не меняет class.js');
        assert.equal(hub.listCatalog({ includeHidden: true }).items.length, 0, 'предпросмотр ничего не отправляет на хаб');
        assert.equal(fs.existsSync(keyFile), false, 'предпросмотр не создаёт ключ узла побочным эффектом');

        // Класс данных-потомок ($catalog) — kind class по цепочке типов, а не plugin.
        const myCat = await globalThis.WORK.get_item('/PROJ/MyCat');
        const cp = await myCat.publish_preview({ ...asAdmin });
        assert.equal(cp.kind, 'class');
        assert.equal(cp.version, '1');

        // Модель: вид model, провайдер, веса с SHA-256/размером.
        const model = await globalThis.WORK.get_item('/MODELS/Local/TestModel');
        const mp = await model.publish_preview({ ...asAdmin });
        assert.equal(mp.kind, 'model');
        assert.equal(mp.provider, 'Local');
        assert.equal(mp.version, '1');
        assert.equal(mp.weights.length, 1);
        assert.equal(mp.weights[0].path, '$ai/#weights/model.pt');
        assert.equal(mp.weights[0].size, 2048);
        assert.match(mp.weights[0].sha256, /^[0-9a-f]{64}$/);
        assert.equal(mp.weights[0].streaming, false, 'маленький файл уходит inline');
        // Цена из формы применяется и при существующем блоке pricing класса (free неофициального → разовая от 100 ₽).
        const mpOver = await model.publish_preview({ ...asAdmin, post: JSON.stringify({ price: 250 }) });
        assert.equal(mpOver.price, 250, 'цена из единой формы применена поверх блока pricing');
        assert.equal(mpOver.pricing.model, 'one_time', 'неофициальный free приводится к разовой покупке');

        // Проектный плагин: цель — библиотека сервера, версия 0 → 0 (оригинала ещё нет).
        const projPlugin = await globalThis.WORK.get_item('/PROJ/MyP');
        const lp = await projPlugin.publish_preview({ ...asAdmin });
        assert.equal(lp.target, 'library');
        assert.equal(lp.targetPath, '/PLUGINS/MyP');
        assert.equal(lp.version, '0');

        // Скрытый класс — отказ.
        const userPlugin = await globalThis.WORK.get_item('/USERS/UP');
        await assert.rejects(() => userPlugin.publish_preview({ ...asAdmin }), /недоступна/);
        await assert.rejects(() => userPlugin.publish({ ...asAdmin }), /недоступна/);
    });

    it('3. Публикация 1C: версия +1 в class.js, подпись происхождения, pending на хабе, секреты не утекают; повтор → 2', async () => {
        const onec = await globalThis.WORK.get_item('/PLUGINS/1C');
        const clsFile = path.join(tmp, 'PLUGINS/1C/$plugin/class.js');
        const res = await onec.publish({ ...asAdmin });
        assert.equal(res.ok, true);
        assert.equal(res.module.moduleId, '1c');
        assert.equal(res.module.kind, 'plugin');
        assert.equal(res.module.version, '1', 'публикация подняла версию 0 → 1');
        assert.equal(res.module.status, 'pending', 'новая публикация ждёт модерации');
        assert.equal(res.module.authorAccountId, 'ACC-AUTHOR');
        assert.equal(res.module.price, 100, 'тариф по умолчанию — 100 ₽');

        const raw = fs.readFileSync(clsFile, 'utf-8');
        assert.match(raw, /version:\s*1\b/, 'новая версия записана в class.js');
        assert.match(raw, /origin:\s*\{/, 'старый свой класс доподписан подписью происхождения при первой публикации');
        const keysFile = path.join(tmp, '$server', '#system', 'node-key.json');
        const ownKey = JSON.parse(fs.readFileSync(keysFile, 'utf-8')).publicKey;
        const clsObj = await (await import(pathToFileURL(path.join(tmp, 'sources/modules/marketplace/index.js')).href)).readClassObject(clsFile);
        assert.equal(clsObj.origin?.nodePublicKey, ownKey, 'подпись происхождения — ключом этого сервера');
        assert.equal(JSON.stringify(clsObj.origin).length > 50, true);

        // Пакет на хабе: без #system и секретов, без disabled:true.
        const bundle = hub.downloadModule({ moduleId: '1c', requesterAccountId: 'ACC-AUTHOR', rawBuffer: true });
        const zip = new AdmZip(bundle.buffer);
        const names = zip.getEntries().map(e => e.entryName.replace(/\\/g, '/'));
        assert.equal(names.some(n => n.includes('#system') || n.includes('TOP-SECRET-VALUE')), false, 'секреты не попали в пакет');
        const packedClass = zip.getEntries().find(e => e.entryName.replace(/\\/g, '/') === '$plugin/class.js');
        assert.ok(packedClass, 'в пакете есть class.js');
        assert.ok(packedClass.getData().toString('utf-8').includes('version'), 'в пакете зафиксирована версия публикации');

        // Модерация: одобрение → active на витрине.
        assert.equal(hub.getPendingModerationQueue().length, 1);
        const approved = hub.moderateModule({ moduleId: '1c', version: '1', approve: true });
        assert.equal(approved.status, 'active');
        assert.equal(hub.listCatalog().items.find(m => m.moduleId === '1c')?.version, '1');

        // Повторная публикация: версия 2, активная 1 не подменяется до одобрения.
        const res2 = await onec.publish({ ...asAdmin });
        assert.equal(res2.module.version, '2');
        assert.equal(res2.module.status, 'pending');
        assert.match(fs.readFileSync(clsFile, 'utf-8'), /version:\s*2\b/);
        assert.equal(hub.listCatalog().items.find(m => m.moduleId === '1c')?.version, '1', 'активная версия остаётся 1');
        assert.ok(hub.getPendingModerationQueue().some(q => q.moduleId === '1c' && q.version === '2'));

        // После публикации origin валиден и класс остаётся собственным для allowUse.
        const publishDef = (await import(pathToFileURL(path.join(tmp, 'PLUGINS/Seller/$plugin/$folder/$class/handlers/pages/form/system/actions/publish/$handler/class.js')).href)).default;
        const freshObj = await (await import(pathToFileURL(path.join(tmp, 'sources/modules/marketplace/index.js')).href)).readClassObject(clsFile);
        assert.equal(await publishDef.allowUse({
            DATA: freshObj, type: '$plugin', real_dir: path.join(tmp, 'PLUGINS/1C'), path: '/PLUGINS/1C',
        }), true, 'свой подписанный класс публикуем');
    });

    it('4. Чужая подпись: действие скрыто, метод отклоняет публикацию', async () => {
        const clsFile = path.join(tmp, 'PLUGINS/1C/$plugin/class.js');
        const original = fs.readFileSync(clsFile, 'utf-8');
        const mpMod = await import(pathToFileURL(path.join(tmp, 'sources/modules/marketplace/index.js')).href);
        const foreignAuthor = mpMod.signPluginAuthorship({
            pluginId: '1c', version: '3', classObj: {}, rootDir: path.join(tmp, 'foreign-root'), ownerAccountId: 'USR-FOREIGN',
        });
        fs.writeFileSync(clsFile, `export default { label: '1С', version: 2, marketplace: { author: ${JSON.stringify(foreignAuthor)} } };\n`, 'utf-8');
        try {
            const onec = await globalThis.WORK.get_item('/PLUGINS/1C');
            onec.reset?.();
            await assert.rejects(() => onec.publish_preview({ ...asAdmin }), /другим ключом|другим сервером/);
            await assert.rejects(() => onec.publish({ ...asAdmin }), /другим ключом|другим сервером/);
        }
        finally {
            fs.writeFileSync(clsFile, original, 'utf-8');
        }
    });

    it('5. Проектный плагин: цель library — выгрузка в библиотеку /PLUGINS; модель: публикация kind=model с весами', async () => {
        const projPlugin = await globalThis.WORK.get_item('/PROJ/MyP');
        const projRes = await projPlugin.publish({ ...asAdmin });
        assert.equal(projRes.ok, true);
        assert.equal(projRes.targetPath, '/PLUGINS/MyP');
        assert.ok(fs.existsSync(path.join(tmp, 'PLUGINS/MyP/$plugin/class.js')), 'плагин проекта выгружен в библиотеку /PLUGINS');
        assert.match(fs.readFileSync(path.join(tmp, 'PROJ/MyP/$plugin/class.js'), 'utf-8'), /["']?ancestor["']?\s*:\s*["']\/PLUGINS\/MyP["']/, 'проектной копии прописан ancestor');

        const model = await globalThis.WORK.get_item('/MODELS/Local/TestModel');
        const res = await model.publish({ ...asAdmin });
        assert.equal(res.ok, true);
        assert.equal(res.module.kind, 'model');
        assert.equal(res.module.provider, 'Local');
        assert.equal(res.module.version, '1', 'версия модели 0 → 1');
        assert.equal(res.module.price, 100, 'авторская free-модель — минимум 100 ₽ (free только у официальных)');
        const wf = hub.resolveWeightFile({ moduleId: res.module.moduleId, requesterAccountId: 'ACC-AUTHOR', filePath: '$ai/#weights/model.pt', version: '1' });
        assert.equal(wf.size, 2048, 'вес модели получен хабом (inline ≤ 8 МБ)');

        // Класс данных-потомок публикуется как kind class.
        const myCat = await globalThis.WORK.get_item('/PROJ/MyCat');
        const catRes = await myCat.publish({ ...asAdmin });
        assert.equal(catRes.module.kind, 'class');
        assert.equal(catRes.module.version, '1');
    });

    it('6. Подпись происхождения при рождении: create пишет origin ключом этого сервера', async () => {
        const proj = await globalThis.WORK.get_item('/PROJ');
        await proj.create({ type: '$plugin', id: 'BirthPlug', label: 'Новый плагин', ...asAdmin });
        const clsFile = path.join(tmp, 'PROJ/BirthPlug/$plugin/class.js');
        assert.ok(fs.existsSync(clsFile), 'класс создан');
        const raw = fs.readFileSync(clsFile, 'utf-8');
        assert.match(raw, /origin:\s*\{/, 'новая class.js несёт подпись происхождения');
        const mpMod = await import(pathToFileURL(path.join(tmp, 'sources/modules/marketplace/index.js')).href);
        const obj = await mpMod.readClassObject(clsFile);
        const ownKey = JSON.parse(fs.readFileSync(path.join(tmp, '$server', '#system', 'node-key.json'), 'utf-8')).publicKey;
        assert.equal(obj.origin?.nodePublicKey, ownKey);
        assert.equal(mpMod.verifyClassOrigin(obj.origin, ownKey), true, 'подпись происхождения валидна ключом этого сервера');
        assert.equal(mpMod.verifyClassOrigin(obj.origin, 'foreign-key'), false);
        const plug = await globalThis.WORK.get_item('/PROJ/BirthPlug');
        assert.ok(plug, 'созданный класс виден в дереве');
    });

    it('7. Экран «Мои публикации» («Продавец»): после стандартной публикации видны товары автора, версии и статусы', async () => {
        const seller = await globalThis.WORK.get_item('/PLUGINS/Seller');
        assert.ok(seller, 'плагин «Продавец» загружен');
        assert.equal(typeof seller.seller_publications, 'function');

        const res = await seller.seller_publications({ ...asAdmin });
        assert.equal(res.ok, true);
        const authored = Array.isArray(res.authored) ? res.authored : [];
        assert.ok(authored.length >= 2, 'в «Моих публикациях» есть опубликованные товары');

        const onec = authored.find(x => x.moduleId === '1c');
        assert.ok(onec, 'публикация 1C видна в «Моих публикациях»');
        assert.equal(onec.kind, 'plugin');
        assert.equal(onec.status, 'active');
        assert.equal(onec.version, '1');
        const versions = Array.isArray(onec.versions) ? onec.versions : [];
        assert.ok(versions.length >= 2, 'видны обе версии: активная 1 и ожидающая 2');
        assert.ok(versions.some(v => String(v.version) === '2' && v.status === 'pending'), 'версия 2 ждёт модерации');

        const model = authored.find(x => x.kind === 'model');
        assert.ok(model, 'опубликованная модель видна в «Моих публикациях»');
        assert.match(model.moduleId, /testmodel/i);
        assert.equal(model.status, 'pending', 'модель ждёт модерации');
        assert.equal(model.version, '1');

        // Доступ к экрану — только BOSS («Продавец» не открывает публикации посторонним).
        await assert.rejects(
            () => seller.seller_publications({ session: { uid: 'GUEST', principal: { kind: 'user', id: 'GUEST' } } }),
            /Доступ запрещён/,
        );
    });
});
