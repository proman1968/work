/**
 * Тесты исправлений:
 *  1. Ложное отключение моделей/провайдера из-за `enabled: false` внутри METADATA.STATIC (`Local`).
 *  2. Запрет отключения на `$provider` (чекбокс скрыт, `set_enabled` запрещён) при свободном переключении `$ai`.
 *  3. Плоские плагины и классы напрямую в `$project` (без контейнера `PLUGINS`/`MODULES`) + автомиграция `migrateTreeSync`.
 *  4. Автономный плагин в проекте и плагин с битым `ancestor` открываются штатно, а `diagnose()` подсвечивает битый `ancestor`.
 *  5. Экземпляр `$plugin` без собственного `label` отображает `id` папки вместо «Плагин», а `diagnose()` сообщает `missing_plugin_label`.
 */
import '../sources/reactor.js';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { $server } from '../sources/server/server.js';
import { $class } from '../sources/server/class.js';
import { invoke } from '../sources/server/access/gateway.js';
import { evaluateAiNodeActivitySync } from '../sources/modules/trainer/providers.js';
import { migrateTreeSync, needsTreeMigration, rewriteWorkPaths } from '../sources/host/tree-migration.js';
import { checkContextCone } from '../sources/modules/agent/tools/work/common.js';
import { listScopeModules } from '../sources/modules/agent/tools/services.js';
import { getCreateInheritCandidates } from '../sources/server/class/create-helpers.js';
import { classifyOutOfScope } from '../sources/modules/agent/scope.js';
import { closeIndexDb } from '../sources/host/index-db.js';
import { closeDataDb } from '../sources/data/db.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ADMIN = 'WA000000000001';
const as = uid => ({ session: { uid, principal: { kind: 'user', id: uid } } });

function copyFileFromRepo(tmpRoot, relPath) {
    const src = path.join(REPO_ROOT, relPath);
    const dst = path.join(tmpRoot, relPath);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
}

describe('Исправления моделей, провайдеров и плоских плагинов в проектах', () => {
    let tmp, prevCwd, prevWork;

    const write = (rel, txt) => {
        const full = path.join(tmp, rel);
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, txt, 'utf-8');
    };

    before(async () => {
        prevCwd = process.cwd();
        prevWork = globalThis.WORK;
        tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'work-plug-models-'));

        write('$server/class.js', `export default { label: 'WORK', '#security': { BOSS: ['${ADMIN}'] } }`);
        for (const rel of [
            '$server/$folder/class.js',
            '$server/$folder/$file/class.js',
            '$server/$folder/$class/class.js',
            '$server/$folder/$class/$plugin/class.js',
            '$server/$folder/$class/$provider/class.js',
            '$server/$folder/$class/$ai/class.js',
            '$server/$folder/$class/$data/class.js',
            '$server/$folder/$class/$data/$catalog/class.js',
            '$server/$folder/$class/$structure/class.js',
            '$server/$folder/$class/$structure/$project/class.js',
            '$server/$folder/$class/$structure/$role/class.js',
            '$server/$folder/$class/$structure/$user/class.js',
            'MODELS/$domain/class.js',
            'MODELS/Local/$provider/class.js',
            'PROJECTS/$domain/class.js',
            'PROJECTS/$domain/$folder/$class/$structure/$project/class.js',
            'PLUGINS/$domain/class.js',
            'USERS/$user/class.js',
        ]) {
            copyFileFromRepo(tmp, rel);
        }

        write(`USERS/${ADMIN}/$user/class.js`, `export default { label: 'Админ' }`);
        // Модель внутри Local
        write('MODELS/Local/TestQwen/$ai/class.js', `export default { label: 'TestQwen', model: 'qwen-test', maxTokens: 8192, maxOutput: 2048, capabilities: ['chat'] }`);
        // Провайдер со случайно сохранившимся disabled: true на верхнем уровне + модель под ним
        write('MODELS/TestCloud/$provider/class.js', `export default { label: 'TestCloud', protocol: 'openai', baseUrl: 'https://example.com/v1', disabled: true }`);
        write('MODELS/TestCloud/CloudModel/$ai/class.js', `export default { label: 'CloudModel', model: 'cloud-1', maxTokens: 8192, maxOutput: 2048, capabilities: ['chat'] }`);
        // Плагин без собственного label
        write('PLUGINS/UnnamedPlug/$plugin/class.js', `export default { category: 'Данные' }`);
        // Проект с прямым автономным плагином (без оригинала в /PLUGINS), плагином с битым ancestor и классом данных
        write('PROJECTS/OrgFlat/$project/class.js', `export default { label: 'Орг Плоская', '#security': { USER: '${ADMIN}' } }`);
        write('PROJECTS/OrgFlat/Autonomous1C/$plugin/class.js', `export default { label: '1С Локальный', category: 'Коннекторы' }`);
        write('PROJECTS/OrgFlat/BrokenAncPlug/$plugin/class.js', `export default { label: 'Сломанный предок', ancestor: '/PLUGINS/NoSuchPlugin' }`);
        write('PROJECTS/OrgFlat/MyCatalog/$catalog/class.js', `export default { label: 'Мой справочник', METADATA: { FIELDS: [{ id: 'name', required: true }] } }`);

        process.chdir(tmp);
        if (globalThis.$server) {
            globalThis.$server.merges = {};
            globalThis.$server.__merge_pairs__?.clear?.();
        }
        globalThis.WORK = new $server();
    });

    after(async () => {
        await new Promise(r => setTimeout(r, 150));
        await closeDataDb();
        closeIndexDb();
        process.chdir(prevCwd);
        globalThis.WORK = prevWork;
        try { await fsp.rm(tmp, { recursive: true, force: true }); } catch { /* windows */ }
    });

    it('1. parseOwnClassDisabledText игнорирует enabled: false внутри METADATA.STATIC (Local)', () => {
        const localRaw = fs.readFileSync(path.join(tmp, 'MODELS/Local/$provider/class.js'), 'utf-8');
        assert.equal($class.parseOwnClassDisabledText(localRaw), null);
        assert.equal($class.parseOwnClassDisabledText(`export default { disabled: true, METADATA: { STATIC: [] } }`), true);
        assert.equal($class.parseOwnClassDisabledText(`export default { enabled: false }`), true);
        assert.equal($class.parseOwnClassDisabledText(`export default { disabled: false }`), false);
    });

    it('2. $provider (Local и TestCloud) не отключается, set_enabled запрещён, а $ai свободно переключается', async () => {
        const localProv = await WORK.get_item('/MODELS/Local');
        const localInfo = await localProv.info();
        assert.equal(localInfo.disabled, false);
        assert.equal(localInfo.allowCheck, false);
        assert.equal(localInfo.allowDisable, false);

        const localAct = evaluateAiNodeActivitySync(localProv, tmp);
        assert.equal(localAct.disabledByCheckbox, false);

        const cloudProv = await WORK.get_item('/MODELS/TestCloud');
        const cloudInfo = await cloudProv.info();
        assert.equal(cloudInfo.disabled, false, 'даже со случайным disabled: true в файле провайдер остаётся включённым');
        assert.equal(cloudInfo.allowCheck, false);
        await assert.rejects(invoke(cloudProv, 'set_enabled', { enabled: false, ...as(ADMIN) }), /не поддерживается/);

        const qwen = await WORK.get_item('/MODELS/Local/TestQwen');
        const qwenInfo = await qwen.info();
        assert.equal(qwenInfo.allowCheck, true);
        assert.equal(qwenInfo.parentDisabled, false);
        assert.equal(qwenInfo.disabled, false);

        const disRes = await invoke(qwen, 'set_enabled', { enabled: false, ...as(ADMIN) });
        assert.equal(disRes.disabled, true);
        const enRes = await invoke(qwen, 'set_enabled', { enabled: true, ...as(ADMIN) });
        assert.equal(enRes.disabled, false);

        const treeMeta = await invoke(localProv, 'structure_tree', { nodePaths: JSON.stringify(['/MODELS/Local', '/MODELS/Local/TestQwen']), ...as(ADMIN) });
        assert.equal(treeMeta.meta['/MODELS/Local'].canToggleEnabled, false);
        assert.equal(treeMeta.meta['/MODELS/Local/TestQwen'].canToggleEnabled, true);
    });

    it('3. Новый $project создаётся без папки PLUGINS; прямые плагины и классы имеют canToggleEnabled в structure_tree', async () => {
        const projects = await WORK.get_item('/PROJECTS');
        await invoke(projects, 'create', { id: 'FreshOrg', label: 'Новая', ...as(ADMIN), post: `export default { label: 'Новая', '#security': { USER: '${ADMIN}' } }` });
        assert.equal(fs.existsSync(path.join(tmp, 'PROJECTS/FreshOrg/PLUGINS')), false, 'внутри нового $project папка PLUGINS не создаётся');

        const orgFlat = await WORK.get_item('/PROJECTS/OrgFlat');
        const res = await invoke(orgFlat, 'structure_tree', {
            nodePaths: JSON.stringify([
                '/PROJECTS/OrgFlat/Autonomous1C',
                '/PROJECTS/OrgFlat/MyCatalog',
            ]),
            ...as(ADMIN),
        });
        assert.equal(res.meta['/PROJECTS/OrgFlat/Autonomous1C']?.canToggleEnabled, true);
        assert.equal(res.meta['/PROJECTS/OrgFlat/MyCatalog']?.canToggleEnabled, true);
    });

    it('4. Автономный плагин и плагин с отсутствующим ancestor открываются, а diagnose() отмечает missing_plugin_ancestor', async () => {
        const auto1c = await WORK.get_item('/PROJECTS/OrgFlat/Autonomous1C');
        assert.ok(auto1c);
        const info1c = await auto1c.info();
        assert.equal(info1c.label, '1С Локальный');

        const broken = await WORK.get_item('/PROJECTS/OrgFlat/BrokenAncPlug');
        assert.ok(broken);
        const infoBroken = await broken.info();
        assert.equal(infoBroken.label, 'Сломанный предок');
        const diag = await broken.diagnose();
        assert.ok(diag.findings.some(f => f.code === 'missing_plugin_ancestor'));
    });

    it('5. Экземпляр $plugin без собственного label отображает id папки и отмечается в diagnose()', async () => {
        const unnamed = await WORK.get_item('/PLUGINS/UnnamedPlug');
        const info = await unnamed.info();
        assert.equal(info.label, 'UnnamedPlug');
        const diag = await unnamed.diagnose();
        assert.ok(diag.findings.some(f => f.code === 'missing_plugin_label'));

        const named = await WORK.get_item('/PROJECTS/OrgFlat/Autonomous1C');
        const namedDiag = await named.diagnose();
        assert.equal(namedDiag.findings.some(f => f.code === 'missing_plugin_label'), false);
    });

    it('6. migrateTreeSync переносит <Проект>/PLUGINS/* и MODULES/* напрямую в <Проект>/* и чистит disabled у провайдеров', async () => {
        const migRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'work-mig-flat-'));
        try {
            const w = (rel, txt) => {
                const f = path.join(migRoot, rel);
                fs.mkdirSync(path.dirname(f), { recursive: true });
                fs.writeFileSync(f, txt, 'utf-8');
            };
            w('MODELS/Local/$provider/class.js', `export default {\n    label: 'Local',\n    disabled: true,\n    METADATA: {\n        STATIC: [{ id: 'baseUrl', enabled: false }]\n    }\n}\n`);
            w('PROJECTS/OldProj/$project/class.js', `export default { label: 'Старый' }\n`);
            w('PROJECTS/OldProj/PLUGINS/$domain/class.js', `export default { label: 'Плагины' }\n`);
            w('PROJECTS/OldProj/PLUGINS/1C/$plugin/class.js', `export default { label: '1С', ancestor: '/PLUGINS/1C' }\n`);
            w('PROJECTS/OldProj/PLUGINS/Accounting/OPERATIONS/Sale/$operation/class.js', `export default { label: 'Продажа', target: '/PROJECTS/OldProj/PLUGINS/Accounting/CATALOGS/Clients' }\n`);
            w('PROJECTS/OldProj/SubProj/$project/class.js', `export default { label: 'Подпроект' }\n`);
            w('PROJECTS/OldProj/SubProj/MODULES/Geo/$module/class.js', `export default { label: 'Гео' }\n`);

            assert.equal(needsTreeMigration(migRoot), true);
            const rep = migrateTreeSync(migRoot);
            assert.ok(rep.movedModules.length >= 3);
            assert.equal(fs.existsSync(path.join(migRoot, 'PROJECTS/OldProj/PLUGINS')), false);
            assert.equal(fs.existsSync(path.join(migRoot, 'PROJECTS/OldProj/1C/$plugin/class.js')), true);
            assert.equal(fs.existsSync(path.join(migRoot, 'PROJECTS/OldProj/SubProj/MODULES')), false);
            assert.equal(fs.existsSync(path.join(migRoot, 'PROJECTS/OldProj/SubProj/Geo/$plugin/class.js')), true);

            const saleTxt = fs.readFileSync(path.join(migRoot, 'PROJECTS/OldProj/Accounting/OPERATIONS/Sale/$operation/class.js'), 'utf-8');
            assert.ok(saleTxt.includes('/PROJECTS/OldProj/Accounting/CATALOGS/Clients'));

            const localTxt = fs.readFileSync(path.join(migRoot, 'MODELS/Local/$provider/class.js'), 'utf-8');
            assert.equal(/^\s*disabled\s*:/m.test(localTxt), false, 'верхнеуровневый disabled удалён');
            assert.equal(/enabled:\s*false/.test(localTxt), true, 'enabled: false внутри METADATA.STATIC сохранён');

            assert.equal(rewriteWorkPaths('/PROJECTS/Demo/PLUGINS/Accounting/CATALOGS/A'), '/PROJECTS/Demo/Accounting/CATALOGS/A');
            assert.equal(rewriteWorkPaths('/PLUGINS/Accounting'), '/PLUGINS/Accounting');
        }
        finally {
            await fsp.rm(migRoot, { recursive: true, force: true }).catch(() => {});
        }
    });

    it('6.1. migrateTreeSync переименовывает уже плоские копии Register -> Accounting в /PLUGINS и проектах (включая подпроекты)', async () => {
        const migRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'work-mig-flat-reg-'));
        try {
            const w = (rel, txt) => {
                const f = path.join(migRoot, rel);
                fs.mkdirSync(path.dirname(f), { recursive: true });
                fs.writeFileSync(f, txt, 'utf-8');
            };
            w('PLUGINS/Register/$plugin/class.js', `export default { label: 'Учёт', isPlugin: true }`);
            w('PROJECTS/FlatProj/$project/class.js', `export default { label: 'Проект', isProject: true }`);
            w('PROJECTS/FlatProj/Register/$plugin/class.js', `export default { label: 'Учёт', ancestor: '/PLUGINS/Register' }`);
            w('PROJECTS/FlatProj/Register/CATALOGS/Товары/$catalog/class.js', `export default { label: 'Товары', ancestor: '/PLUGINS/Register/CATALOGS/Товары' }`);
            w('PROJECTS/FlatProj/SubProj/$project/class.js', `export default { label: 'Подпроект', isProject: true }`);
            w('PROJECTS/FlatProj/SubProj/Register/$plugin/class.js', `export default { label: 'Учёт', ancestor: '/PLUGINS/Register' }`);

            assert.equal(needsTreeMigration(migRoot), true, 'плоские копии Register требуют миграции');
            const rep = migrateTreeSync(migRoot);
            assert.ok(rep.movedModules.length >= 3);
            assert.equal(fs.existsSync(path.join(migRoot, 'PLUGINS/Accounting/$plugin/class.js')), true);
            assert.equal(fs.existsSync(path.join(migRoot, 'PLUGINS/Register')), false);
            assert.equal(fs.existsSync(path.join(migRoot, 'PROJECTS/FlatProj/Accounting/$plugin/class.js')), true);
            assert.equal(fs.existsSync(path.join(migRoot, 'PROJECTS/FlatProj/Register')), false);
            assert.equal(fs.existsSync(path.join(migRoot, 'PROJECTS/FlatProj/SubProj/Accounting/$plugin/class.js')), true);
            assert.equal(fs.existsSync(path.join(migRoot, 'PROJECTS/FlatProj/SubProj/Register')), false);
            const catTxt = fs.readFileSync(path.join(migRoot, 'PROJECTS/FlatProj/Accounting/CATALOGS/Товары/$catalog/class.js'), 'utf-8');
            assert.match(catTxt, /\/PLUGINS\/Accounting\/CATALOGS\/Товары/);
            assert.equal(needsTreeMigration(migRoot), false, 'после миграции повторная не требуется');
        }
        finally {
            await fsp.rm(migRoot, { recursive: true, force: true }).catch(() => {});
        }
    });

    it('6.2. migrateTreeSync переносит legacy #security.USER/DELEGATE в BOSS/USERS и #system/delegations.json', async () => {
        const migRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'work-mig-sec-'));
        try {
            const w = (rel, txt) => {
                const f = path.join(migRoot, rel);
                fs.mkdirSync(path.dirname(f), { recursive: true });
                fs.writeFileSync(f, txt, 'utf-8');
            };
            w('$server/class.js', `export default { label: 'WORK', '#security': { USER: 'BOSS1' } }`);
            w('PROJECTS/Org/$project/class.js', `export default { label: 'Орг', '#security': { USER: 'P1', DELEGATE: { user: 'D1', from: '2026-01-01', to: '2026-12-31' } } }`);
            w('PROJECTS/Org/sales/$role/#system/class.js', `export default { '#security': { USER: 'U1', LINKS: [{ id: '/PROJECTS/Org/CATALOGS', access: 'read' }] } }`);
            w('PROJECTS/Org/boss/$role/class.js', `export default { label: 'BOSS роль', '#security': { BOSS: ['U2'] } }`);

            assert.equal(needsTreeMigration(migRoot), true);
            const rep = migrateTreeSync(migRoot);
            assert.ok(rep.migratedSecurity >= 4, 'миграция #security выполнена для всех узлов');
            const serverTxt = fs.readFileSync(path.join(migRoot, '$server/class.js'), 'utf-8');
            assert.match(serverTxt, /BOSS:\s*"BOSS1"/);
            assert.doesNotMatch(serverTxt, /\bUSER\b/);
            const projTxt = fs.readFileSync(path.join(migRoot, 'PROJECTS/Org/$project/class.js'), 'utf-8');
            assert.match(projTxt, /BOSS:\s*"P1"/);
            assert.doesNotMatch(projTxt, /\bUSER\b|\bDELEGATE\b/);
            const delegFile = path.join(migRoot, 'PROJECTS/Org/$project/#system/delegations.json');
            assert.equal(fs.existsSync(delegFile), true);
            const deleg = JSON.parse(fs.readFileSync(delegFile, 'utf-8'));
            assert.equal(deleg[0].user, 'D1');
            assert.equal(deleg[0].from, '2026-01-01');
            const roleTxt = fs.readFileSync(path.join(migRoot, 'PROJECTS/Org/sales/$role/#system/class.js'), 'utf-8');
            assert.match(roleTxt, /USERS:\s*\[\s*"U1"\s*\]/);
            assert.doesNotMatch(roleTxt, /\bUSER\b/);
            assert.match(roleTxt, /LINKS/);
            const bossTxt = fs.readFileSync(path.join(migRoot, 'PROJECTS/Org/boss/$role/class.js'), 'utf-8');
            assert.match(bossTxt, /BOSS:\s*"U2"/);
            assert.equal(needsTreeMigration(migRoot), false, 'после миграции повторная не требуется');
        }
        finally {
            await fsp.rm(migRoot, { recursive: true, force: true }).catch(() => {});
        }
    });

    it('7. Конус контекста, scope.js, listScopeModules и create_inherit_candidates работают с плоскими плагинами и классами проекта', async () => {
        write('PROJECTS/OrgFlat/sales/$role/class.js', `export default { label: 'Продажи', '#security': { USER: '${ADMIN}', LINKS: [{ id: '/PROJECTS/OrgFlat/MyCatalog', access: 'write' }, { id: '/PROJECTS/OrgFlat/Autonomous1C', access: 'write' }] } }`);
        write('PROJECTS/OrgFlat/warehouse/$role/class.js', `export default { label: 'Склад' }`);
        write('PROJECTS/OrgFlat/Autonomous1C/$plugin/ai/AGENT.md', `---\nname: 1c-local\ndescription: Локальный эксперт 1С\n---\nИнструкция\n`);
        write('PROJECTS/OrgFlat/SubFlat/$project/class.js', `export default { label: 'Дочерний проект', '#security': { USER: '${ADMIN}' } }`);
        (await WORK.get_item('/PROJECTS/OrgFlat/Autonomous1C'))?.meta_folder?.reset?.();
        (await WORK.get_item('/PROJECTS/OrgFlat/Autonomous1C'))?.reset?.();
        (await WORK.get_item('/PROJECTS/OrgFlat'))?.reset?.();
        (await WORK.get_item('/PROJECTS'))?.reset?.();
        globalThis.WORK.reset();

        const sales = await WORK.get_item('/PROJECTS/OrgFlat/sales');
        assert.ok(sales, 'роль sales найдена');
        await sales.init;
        const subProj = await WORK.get_item('/PROJECTS/OrgFlat/SubFlat');
        assert.ok(subProj, 'подпроект SubFlat найден');
        await subProj.init;
        const roleCtx = { place: sales, session: { uid: ADMIN, principal: { kind: 'user', id: ADMIN } } };

        // Конус контекста: плоские плагины и классы проекта доступны роли, соседняя роль — запрещена
        assert.equal(checkContextCone('/PROJECTS/OrgFlat/Autonomous1C', roleCtx).ok, true);
        assert.equal(checkContextCone('/PROJECTS/OrgFlat/MyCatalog', roleCtx).ok, true);
        assert.equal(checkContextCone('/PROJECTS/OrgFlat/warehouse', roleCtx).ok, false);

        // scope.js: делегированный плоский класс и плагин не блокируются
        const clsScope = await classifyOutOfScope(
            { name: 'save_object', risk: 'write' },
            { path: '/PROJECTS/OrgFlat/MyCatalog' },
            roleCtx
        );
        assert.equal(clsScope, null);

        // listScopeModules находит плоский плагин проекта с экспертом
        const mods = await listScopeModules(sales, true);
        assert.ok(mods.some(m => m.path === '/PROJECTS/OrgFlat/Autonomous1C' && m.hasExpert), 'плоский плагин проекта виден в listScopeModules');

        // getCreateInheritCandidates для подпроекта находит плоские плагины родительского проекта
        const cands = await getCreateInheritCandidates(subProj, { type: '$plugin' });
        assert.ok(cands.candidates.some(c => c.path === '/PROJECTS/OrgFlat/Autonomous1C'), 'в подпроекте видны плоские плагины родительского проекта');
    });
});
