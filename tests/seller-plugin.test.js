/**
 * Интеграция плагина «Продавец» в дереве WORK: действие «Публиковать» в «Система → Действия»
 * появляется только при активном «Продавце», публикация 1C на локальном хабе создаёт pending-версию
 * с подписью и без секретов, а одобрение модерации публикует её.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import AdmZip from 'adm-zip';

const REPO = path.resolve(import.meta.dirname, '..');
const ADMIN = 'ADMIN';
const asAdmin = { session: { uid: ADMIN, principal: { kind: 'user', id: ADMIN } } };

let tmp = '';
let savedCwd = '';
let savedWork = null;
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

describe('Плагин «Продавец» в WORK', () => {
    before(async () => {
        savedCwd = process.cwd();
        savedWork = globalThis.WORK;
        delete process.env.WORK_DEV;
        tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'work-seller-plugin-'));
        write('$server/class.js', `export default { label: 'WORK', isServer: true, isSystem: true, users: '/USERS', '#security': { BOSS: '${ADMIN}' } };\n`);
        copyRepo('$server/$folder');
        copyRepo('sources');
        copyRepo('PLUGINS/$domain');
        copyRepo('PLUGINS/Seller');
        copyRepo('PLUGINS/marketplace');
        copyRepo('PLUGINS/1C');
        // Горячее обновление: SellerNew — новый Seller (источник архива), а /PLUGINS/Seller
        // в tmp возвращаем к раскладке до 1.0.239 (publish в корне метапапки, seller — в ветке $folder).
        fs.cpSync(path.join(tmp, 'PLUGINS/Seller'), path.join(tmp, 'PLUGINS/SellerNew'), { recursive: true });
        const sellerMeta = path.join(tmp, 'PLUGINS/Seller/$plugin');
        const publishFrom = path.join(sellerMeta, '$folder/$class/$plugin/handlers/pages/form/system/actions/publish');
        const publishTo = path.join(sellerMeta, 'handlers/pages/form/system/actions/publish');
        fs.mkdirSync(path.dirname(publishTo), { recursive: true });
        fs.renameSync(publishFrom, publishTo);
        const sellerFrom = path.join(sellerMeta, 'handlers/pages/form/seller');
        const sellerTo = path.join(sellerMeta, '$folder/$class/$plugin/handlers/pages/form/seller');
        fs.mkdirSync(path.dirname(sellerTo), { recursive: true });
        fs.renameSync(sellerFrom, sellerTo);
        fs.copyFileSync(path.join(REPO, 'package.json'), path.join(tmp, 'package.json'));
        try { fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(tmp, 'node_modules'), 'junction'); } catch { /* already linked */ }
        write(`USERS/${ADMIN}/$user/class.js`, `export default { label: 'Админ', email: 'admin@example.org' };\n`);
        copyRepo('USERS/$user');
        write('PROJ/$project/class.js', "export default { label: 'Проект', isProject: true, db: true };\n");
        write('PROJ/MyP/$plugin/class.js', "export default { label: 'Мой плагин', version: 0 };\n");
        write('USERS/UP/$plugin/class.js', "export default { label: 'Плагин пользователей', version: 0 };\n");
        for (const rel of ['PLUGINS/marketplace/$plugin/class.js', 'PLUGINS/Seller/$plugin/class.js']) {
            const cls = path.join(tmp, rel);
            fs.writeFileSync(cls, fs.readFileSync(cls, 'utf-8').replace(/\bdisabled:\s*true,/, 'disabled: false,'), 'utf-8');
        }
        // Секрет в #system не должен попасть в пакет публикации.
        write('PLUGINS/1C/$plugin/#system/class.js', "export default { password: 'TOP-SECRET-VALUE' };\n");
        process.chdir(tmp);
        await import(pathToFileURL(path.join(tmp, 'sources/reactor.js')).href);
        const { $server } = await import(pathToFileURL(path.join(tmp, 'sources/server/server.js')).href);
        ServerClass = $server;
        globalThis.WORK = new $server();
        await globalThis.WORK.init;
    });

    after(async () => {
        await new Promise(r => setTimeout(r, 80));
        if (tmp) {
            try { fs.unlinkSync(path.join(tmp, 'node_modules')); } catch { try { fs.rmdirSync(path.join(tmp, 'node_modules')); } catch { /* ignore */ } }
            await fsp.rm(tmp, { recursive: true, force: true }).catch(() => {});
        }
        process.chdir(savedCwd);
        globalThis.WORK = savedWork;
    });

    it('действие «Публиковать» и экран «Мои публикации» доступны только при активном «Продавце»; публикация 1C → pending → одобрение', async () => {
        const seller = await globalThis.WORK.get_item('/PLUGINS/Seller');
        const onec = await globalThis.WORK.get_item('/PLUGINS/1C');
        const mp = await globalThis.WORK.get_item('/PLUGINS/marketplace');
        assert.ok(seller && onec && mp, 'плагины Seller, 1C и marketplace загружены');

        // До обновления Seller — в старой раскладке: publish ещё не наследуется, кэш папок прогрет.
        const oldActions = await onec.handlers({ path: '//form/system/actions', role: 'BOSS' });
        assert.equal((oldActions?.items || []).some(x => x.id === 'publish'), false, 'до горячего обновления «Продавца» действия нет');
        await onec.handlers({ path: '', role: 'BOSS' });
        const sellerNew = await globalThis.WORK.get_item('/PLUGINS/SellerNew');
        assert.ok(sellerNew, 'источник новой версии «Продавца» доступен');
        const sellerArchive = await sellerNew.export_class({ ...asAdmin });
        assert.ok(Buffer.isBuffer(sellerArchive) && sellerArchive.length > 0, 'архив новой версии «Продавца» собран');
        await seller.update_from_archive({ ...asAdmin, post: sellerArchive, filename: 'Seller-v1.zip' });

        const actions = await onec.handlers({ path: '//form/system/actions', role: 'BOSS' });
        const publish = (actions?.items || []).find(x => x.id === 'publish');
        assert.ok(publish, 'у плагина 1C есть действие «Публиковать»');
        assert.equal(publish.pluginPath, '/PLUGINS/Seller', 'действие приходит штатным слоем ~ от активного «Продавца»');
        assert.equal(publish.handlerPath, undefined, 'спец-поле handlerPath больше не нужно');
        const menuTree = await onec.handlers({ path: '', role: 'BOSS' });
        const menuPublish = collectNodes(menuTree).find(n => n.id === 'publish');
        assert.ok(menuPublish, 'действие «Публиковать» есть и в контекстном меню (handlers path "")');
        assert.equal(menuPublish.label, 'Публиковать');
        assert.equal(menuPublish.order, publish.order, 'меню и вкладка «Действия» видят один и тот же слой');
        const { $handler: ClientHandler } = await import(pathToFileURL(path.join(tmp, 'sources/client/handler.js')).href);
        const clientPublish = new ClientHandler({ id: publish.id, path: publish.path });
        clientPublish.$context = { short: '/PLUGINS/1C', path: '/PLUGINS/1C' };
        const importBase = clientPublish._baseImportPath();
        assert.equal(importBase, '/PLUGINS/1C/~/handlers/pages/form/system/actions/publish', 'клиент импортирует действие по контексту узла (штатный ~)');
        const publishLayers = await globalThis.WORK.get_item(importBase + '/~/class.js');
        assert.ok(Array.isArray(publishLayers) && publishLayers.length > 0, 'слои class.js действия найдены по штатному пути узла');
        const publishMerged = await ServerClass.mergeFiles(publishLayers);
        assert.ok(publishMerged.includes('seller-publish-dialog'), 'в сборке class.js — диалог публикации «Продавца»');
        const canonicalLayers = await globalThis.WORK.get_item('/PLUGINS/Seller/~/handlers/pages/form/system/actions/publish/~/class.js');
        assert.ok(Array.isArray(canonicalLayers) && canonicalLayers.length > 0, 'канонический путь слоя «Продавца» тоже резолвится');
        const onecInfo = await onec.info();
        assert.equal(onecInfo.marketplaceCheckable, true, 'корневой плагин без marketplace-блока может проверять обновления');
        assert.equal(onecInfo.publishTarget, 'marketplace', 'плагин в /PLUGINS публикуется в Маркетплейс');
        assert.equal(onecInfo.publishable, true, 'корневой плагин публикуем');
        const sellerViews = await seller.handlers({ path: '//form', role: 'BOSS' });
        assert.ok((sellerViews?.items || []).some(x => x.id === 'seller'), 'у плагина «Продавец» есть экран «Мои публикации»');

        // Плагин проекта: действие видно, режим — выгрузка в библиотеку /PLUGINS.
        const projPlugin = await globalThis.WORK.get_item('/PROJ/MyP');
        assert.ok(projPlugin, 'плагин проекта загружен');
        const projInfo = await projPlugin.info();
        assert.equal(projInfo.publishTarget, 'library', 'плагин проекта публикуется в библиотеку /PLUGINS');
        assert.equal(projInfo.publishable, true, 'плагин проекта публикуем');
        assert.ok(collectNodes(await projPlugin.handlers({ path: '', role: 'BOSS' })).some(n => n.id === 'publish'), 'в меню плагина проекта есть «Публиковать»');
        const projRes = await seller.seller_publish({ ...asAdmin, post: { targetPath: '/PROJ/MyP' } });
        assert.equal(projRes.ok, true);
        assert.equal(projRes.target, 'local-root');
        assert.equal(projRes.targetPath, '/PLUGINS/MyP');
        assert.ok(fs.existsSync(path.join(tmp, 'PLUGINS/MyP/$plugin/class.js')), 'плагин проекта выгружен в библиотеку /PLUGINS');

        // Скрытие по декларативным признакам: /USERS (publishable:false) и купленный плагин.
        const userPlugin = await globalThis.WORK.get_item('/USERS/UP');
        assert.ok(userPlugin, 'плагин в /USERS загружен');
        const userInfo = await userPlugin.info();
        assert.equal(userInfo.publishable, false, 'слой /USERS снимает публикуемость плагина');
        assert.equal(collectNodes(await userPlugin.handlers({ path: '', role: 'BOSS' })).some(n => n.id === 'publish'), false, 'в /USERS действия «Публиковать» нет');
        const publishPath = path.join(tmp, 'PLUGINS/Seller/$plugin/$folder/$class/$plugin/handlers/pages/form/system/actions/publish/$handler/class.js');
        const savedODA = globalThis.ODA;
        let publishDialogDef = null;
        globalThis.ODA = def => {
            if (def?.is === 'seller-publish-dialog')
                publishDialogDef = def;
        };
        let publishDef;
        try {
            publishDef = (await import(pathToFileURL(publishPath).href)).default;
        }
        finally {
            globalThis.ODA = savedODA;
        }
        assert.ok(publishDialogDef, 'диалог «Публиковать» зарегистрирован');
        assert.match(publishDialogDef.template, /href="\/~\/handlers\/pages\/form\/\?view=system%2Flicense"/, 'ссылка «Лицензирование» ведёт на каноничную форму корня');
        assert.match(publishDialogDef.template, /class="err-link-wrap"[^>]*@tap\.prevent\.stop="openLicenseForm\(\$event\)"[\s\S]*?<a class="err-link"/, 'обработчик клика — на span-обёртке (у <a> host перекрыт URL-свойством)');
        const licenseErr = 'Ошибка: Не настроен адрес Маркетплейса WORK: привяжите владельца в разделе «Лицензирование»';
        const propGetter = (name) => Object.getOwnPropertyDescriptor(publishDialogDef, name)?.get;
        const hasLicenseLink = propGetter('hasLicenseLink');
        const errorBefore = propGetter('errorBefore');
        const errorAfter = propGetter('errorAfter');
        assert.equal(typeof hasLicenseLink, 'function', 'getter hasLicenseLink объявлен');
        assert.equal(hasLicenseLink.call({ error: licenseErr }), true, 'ошибка про Лицензирование получает ссылку');
        assert.equal(hasLicenseLink.call({ error: 'Другая ошибка' }), false, 'прочие ошибки без ссылки');
        assert.equal(errorBefore.call({ error: licenseErr }), 'Ошибка: Не настроен адрес Маркетплейса WORK: привяжите владельца в разделе «');
        assert.equal(errorAfter.call({ error: licenseErr }), '»');
        let execArgs = null;
        let closed = false;
        const savedWindow = globalThis.window;
        try {
            globalThis.window = { top: { execute: async (...args) => { execArgs = args; } } };
            const ok = await publishDialogDef.openLicenseForm.call({
                parentElement: { close: () => { closed = true; } },
            }, { preventDefault() {}, stopPropagation() {} });
            assert.equal(ok, true, 'openLicenseForm выполняет переход');
            assert.equal(closed, true, 'диалог закрывается перед переходом');
            assert.equal(execArgs?.[0]?.type, '$server', 'переход открывает корневой сервер');
            assert.equal(execArgs?.[1]?.view, 'system/license', 'открывается форма «Лицензирование»');
        }
        finally {
            if (savedWindow === undefined)
                delete globalThis.window;
            else
                globalThis.window = savedWindow;
        }
        assert.equal(await publishDef.allowUse({ DATA: { publishable: false } }), false, 'publishable:false скрывает «Публиковать»');
        assert.equal(await publishDef.allowUse({ DATA: { publishTarget: 'marketplace', marketplace: { source: 'purchased' } } }), false, 'купленный плагин не публикуется');
        assert.equal(await publishDef.allowUse({ DATA: { publishTarget: 'marketplace' } }), true, 'обычный плагин публикуем');

        const res = await seller.seller_publish({
            ...asAdmin,
            post: { targetPath: '/PLUGINS/1C', summary: 'Коннектор 1С', category: 'Коннекторы', price: 100 },
        });
        assert.equal(res.ok, true);
        assert.equal(res.target, 'hub-local');
        assert.equal(res.status, 'pending');
        assert.equal(res.version, 1, 'первая публикация 1C получает версию 1');
        assert.equal(res.moduleId, '1c');
        const clsRaw = fs.readFileSync(path.join(tmp, 'PLUGINS/1C/$plugin/class.js'), 'utf-8');
        assert.match(clsRaw, /version:\s*1\b/, 'версия записана в class.js');

        // Секреты и disabled:true не попадают в пакет публикации.
        const bundlesRoot = path.join(tmp, 'PLUGINS/marketplace/$plugin/#system/marketplace/bundles/1c');
        const bundleFiles = fs.readdirSync(bundlesRoot).filter(f => /\.(zip|gz)$/.test(f));
        assert.ok(bundleFiles.length >= 1, 'пакет версии сохранён на хабе');
        const zip = new AdmZip(path.join(bundlesRoot, bundleFiles[0]));
        const names = zip.getEntries().map(e => e.entryName.replace(/\\/g, '/'));
        assert.equal(names.some(n => n.includes('#system') || n.includes('TOP-SECRET-VALUE')), false, 'секреты не попали в пакет');
        const packedClass = zip.getEntries().find(e => e.entryName.replace(/\\/g, '/') === '$plugin/class.js');
        assert.ok(packedClass, 'в пакете есть class.js');
        assert.doesNotMatch(packedClass.getData().toString('utf-8'), /\bdisabled\s*:\s*true\b/, 'disabled:true снят в пакете');

        const pub1 = await seller.seller_publications({ ...asAdmin });
        assert.equal(pub1.authored?.[0]?.moduleId, '1c');
        assert.equal(pub1.authored[0].status, 'pending');
        assert.equal(pub1.authored[0].versions?.[0]?.status, 'pending');

        const dash = await mp.hub_dashboard({ ...asAdmin });
        assert.ok((dash.pendingQueue || []).some(q => q.moduleId === '1c' && q.version === '1' && q.report?.decision === 'approve'));
        assert.notEqual((dash.modules || []).find(m => m.moduleId === '1c')?.status, 'active', 'pending-версия ещё не активна на витрине');

        const approved = await mp.hub_moderate_listing({ ...asAdmin, post: { moduleId: '1c', version: '1', approve: true } });
        assert.equal(approved.status, 'active');
        const dash2 = await mp.hub_dashboard({ ...asAdmin });
        const listed = (dash2.modules || []).find(m => m.moduleId === '1c');
        assert.equal(listed?.status, 'active');
        assert.equal(listed?.version, '1');
        assert.equal(listed?.authorAccountId, pub1.accountId, 'автор — аккаунт публикующего BOSS');
        assert.equal(listed?.price, 100);

        // Повторная публикация добавляет следующую версию и не подменяет активную до одобрения.
        const res2 = await seller.seller_publish({ ...asAdmin, post: { targetPath: '/PLUGINS/1C' } });
        assert.equal(res2.status, 'pending');
        assert.equal(res2.version, 2);
        const dash3 = await mp.hub_dashboard({ ...asAdmin });
        assert.equal((dash3.modules || []).find(m => m.moduleId === '1c')?.version, '1', 'активная версия остаётся 1');
        assert.ok((dash3.pendingQueue || []).some(q => q.moduleId === '1c' && q.version === '2'));

        // Плагин с чужой подписью публиковать нельзя.
        const mpMod = await import(pathToFileURL(path.join(tmp, 'sources/modules/marketplace/index.js')).href);
        const foreignAuthor = mpMod.signPluginAuthorship({
            pluginId: '1c', version: 2, classObj: {}, rootDir: path.join(tmp, 'foreign-root'), ownerAccountId: 'USR-FOREIGN',
        });
        const c1File = path.join(tmp, 'PLUGINS/1C/$plugin/class.js');
        fs.writeFileSync(c1File, `export default { label: '1С', version: 2, marketplace: { author: ${JSON.stringify(foreignAuthor)} } };\n`);
        await assert.rejects(
            () => seller.seller_publish({ ...asAdmin, post: { targetPath: '/PLUGINS/1C' } }),
            /другим аккаунтом|ключом/,
            'чужую подпись нельзя переопубликовать',
        );
    });
});
