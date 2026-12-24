import '../sources/reactor.js';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { $server } from '../sources/server/server.js';
import { createEnv } from '../sources/modules/agent/index.js';
import { resetServiceRegistry, listScopeExperts } from '../sources/modules/agent/tools/services.js';
import { askAgent } from '../sources/modules/agent/twin-bus.js';
import { metaTools } from '../sources/modules/agent/tools/meta.js';
import { reportModuleConnect, clearModuleConnectState } from '../sources/server/class/module-status.js';
import { closeDataDb } from '../sources/data/db.js';
import { closeIndexDb } from '../sources/host/index-db.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const BOSS = 'U_EXP_BOSS';

describe('Местные эксперты узлов: инкапсуляция, статусы, $data-паспорт, ask_agent и save_skill', () => {
    let tmp, prevCwd, prevWork, prevDev;

    before(async () => {
        prevCwd = process.cwd();
        prevWork = globalThis.WORK;
        prevDev = process.env.WORK_DEV;
        tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'work-experts-'));
        const w = (rel, text) => {
            const p = path.join(tmp, rel);
            fs.mkdirSync(path.dirname(p), { recursive: true });
            fs.writeFileSync(p, text, 'utf-8');
        };
        const copy = (rel) => {
            const src = path.join(ROOT, rel);
            if (fs.existsSync(src))
                w(rel, fs.readFileSync(src, 'utf-8'));
        };

        w('$server/class.js', `export default { label: 'WORK', '#security': { BOSS: ['${BOSS}'] } }`);
        for (const p of [
            '$server/$folder', '$server/$folder/$file', '$server/$folder/$class',
            '$server/$folder/$class/$domain', '$server/$folder/$class/$structure',
            '$server/$folder/$class/$structure/$project', '$server/$folder/$class/$structure/$department',
            '$server/$folder/$class/$plugin', '$server/$folder/$class/$plugin',
            '$server/$folder/$class/$data', '$server/$folder/$class/$data/$catalog', '$server/$folder/$class/$data/$operation',
        ]) {
            const src = path.join(ROOT, p, 'class.js');
            if (fs.existsSync(src))
                copy(p + '/class.js');
            else
                w(p + '/class.js', 'export default {}');
        }
        copy('$server/$folder/$class/ai/AGENT.md');
        copy('$server/$folder/$class/ai/config.js');
        copy('$server/$folder/$class/$structure/ai/AGENT.md');
        copy('$server/$folder/$class/$structure/ai/prompt/$method/class.js');
        copy('$server/$folder/$class/$data/ai/AGENT.md');
        copy('$server/$folder/$class/$data/$catalog/ai/AGENT.md');
        copy('$server/$folder/$class/$data/$operation/ai/AGENT.md');

        w(`USERS/${BOSS}/$user/class.js`, `export default { label: 'Босс' }`);

        // Модуль 1C со своим AGENT.md (инкапсулирует MCP) и фиктивным mcp_list_tools
        w('PLUGINS/$domain/class.js', `export default { label: 'Плагины' }`);
        w('PLUGINS/1C/$plugin/class.js', `export default {
            label: '1С Коннектор',
            description: 'Интеграция с 1С',
            category: 'Коннекторы',
            mcp: true,
            enabled: true,
            async mcp_list_tools() {
                return { tools: [{ name: 'read_catalogs', description: 'Чтение справочников 1С', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true } }] };
            },
        }`);
        w('PLUGINS/1C/$plugin/ai/AGENT.md', `---\nname: 1c-expert\ndescription: Эксперт 1С: чтение и сверка с 1С\n---\nТы эксперт 1С.`);
        w('PLUGINS/1C/$plugin/ai/mcp.json', JSON.stringify({ mcpServers: { '1c': { command: 'node', args: ['fake.js'] } } }));

        // Модуль без AGENT.md (инструменты пробрасываются оркестратору)
        w('PLUGINS/PlainMcp/$plugin/class.js', `export default {
            label: 'Обычный MCP',
            category: 'Коннекторы',
            mcp: true,
            enabled: true,
            async mcp_list_tools() {
                return { tools: [{ name: 'ping', description: 'Пинг', inputSchema: { type: 'object', properties: {} } }] };
            },
        }`);
        w('PLUGINS/PlainMcp/$plugin/ai/mcp.json', JSON.stringify({ mcpServers: { plain: { command: 'node', args: ['p.js'] } } }));

        // Ненастроенный серый модуль (требует секрет, которого нет)
        w('PLUGINS/Unconfigured/$plugin/class.js', `export default { label: 'Не настроен', category: 'Коннекторы', mcp: true, enabled: true, async mcp_list_tools() { return { error: 'не настроен' }; } }`);
        w('PLUGINS/Unconfigured/$plugin/ai/mcp.json', JSON.stringify({
            mcpServers: { u: { command: 'node', args: ['u.js'], env: { TOKEN: 'secret:missing.txt' } } },
        }));

        // Проекты и подразделения
        w('PROJECTS/$domain/class.js', `export default { label: 'Организации' }`);
        w('PROJECTS/OrgOne/$project/class.js', `export default { label: 'Альфа', '#security': { BOSS: ['${BOSS}'] } }`);
        w('PROJECTS/OrgOne/Dept/$department/class.js', `export default { label: 'Продажи' }`);
        w('PROJECTS/OrgOne/PrivateDept/$department/class.js', `export default { label: 'Закрытый отдел' }`);
        w('PROJECTS/OrgOne/PrivateDept/$department/ai/config.js', `export default { private: true }`);

        // Справочник и операция внутри проекта
        w('PROJECTS/OrgOne/PLUGINS/$domain/class.js', `export default { label: 'Плагины' }`);
        w('PROJECTS/OrgOne/PLUGINS/Reg/$plugin/class.js', `export default { label: 'Учёт' }`);
        w('PROJECTS/OrgOne/PLUGINS/Reg/ITEMS/$catalog/class.js', `export default {
            label: 'Номенклатура',
            objects: true,
            METADATA: { FIELDS: [{ id: 'title', label: 'Название', type: 'String', required: true }, { id: 'sku', label: 'Артикул', type: 'String' }] },
        }`);

        // Проект OrgTwo, в котором 1С выключен чекбоксом (disabled: true)
        w('PROJECTS/OrgTwo/$project/class.js', `export default { label: 'Бета', '#security': { BOSS: ['${BOSS}'] } }`);
        w('PROJECTS/OrgTwo/PLUGINS/$domain/class.js', `export default { label: 'Плагины' }`);
        w('PROJECTS/OrgTwo/PLUGINS/1C/$plugin/class.js', `export default { label: '1С (выкл)', ancestor: '/PLUGINS/1C', disabled: true }`);

        process.chdir(tmp);
        process.env.WORK_DEV = '1';
        globalThis.WORK = new $server();
        await globalThis.WORK.init;
        resetServiceRegistry();
    });

    after(async () => {
        clearModuleConnectState('/PLUGINS/1C');
        resetServiceRegistry();
        await new Promise(r => setTimeout(r, 80));
        await closeDataDb();
        await closeIndexDb();
        process.chdir(prevCwd);
        globalThis.WORK = prevWork;
        if (prevDev === undefined)
            delete process.env.WORK_DEV;
        else
            process.env.WORK_DEV = prevDev;
        fs.rmSync(tmp, { recursive: true, force: true });
    });

    it('REST prompt объявлен на $structure, а не на $class', async () => {
        const dept = await WORK.get_item('/PROJECTS/OrgOne/Dept');
        const promptMethod = await dept.get_item('~/ai/prompt');
        assert.ok(promptMethod, 'ai/prompt есть на $structure/$department');

        const cat = await WORK.get_item('/PROJECTS/OrgOne/PLUGINS/Reg/ITEMS');
        const catPrompt = await cat.get_item('~/ai/prompt').catch(() => null);
        assert.equal(catPrompt, null, 'на $data нет ai/prompt (только на $structure)');
    });

    it('инкапсуляция MCP: 1C скрывает mcp_1C_* от оркестратора, но видит их внутри себя', async () => {
        resetServiceRegistry();
        const dept = await WORK.get_item('/PROJECTS/OrgOne/Dept');
        const deptEnv = await createEnv({ place: dept, session: { uid: BOSS } });
        const deptTools = (await deptEnv.makeTools()).map(t => t.name);
        assert.ok(!deptTools.some(n => n.startsWith('mcp_1C_')), 'mcp_1C_* инкапсулированы в эксперте 1C');
        assert.ok(deptTools.includes('mcp_PlainMcp_ping'), 'модуль без своего AGENT.md отдаёт MCP-инструменты напрямую');
        assert.ok(deptTools.includes('ask_agent'), 'у оркестратора есть инструмент ask_agent');

        const { stable } = await deptEnv.makeSystemParts();
        assert.match(stable, /Местные эксперты \(обращайся через ask_agent\)/);
        assert.match(stable, /\/PLUGINS\/1C/);
        assert.ok(!stable.includes('Unconfigured'), 'серый ненастроенный модуль скрыт из каталога экспертов');

        // Внутри самого модуля 1С его MCP-инструменты доступны напрямую
        const mod1c = await WORK.get_item('/PLUGINS/1C');
        const modEnv = await createEnv({ place: mod1c, session: { uid: BOSS } });
        const modTools = (await modEnv.makeTools()).map(t => t.name);
        assert.ok(modTools.includes('mcp_1C_read_catalogs'), 'эксперт 1C видит свои mcp_1C_* инструменты');
    });

    it('4-цветные статусы и перекрытие в проекте: yellow скрыт, red виден с пометкой «нет связи»', async () => {
        resetServiceRegistry();
        const orgTwo = await WORK.get_item('/PROJECTS/OrgTwo');
        const twoExperts = await listScopeExperts(orgTwo, { uid: BOSS });
        assert.ok(!twoExperts.some(e => e.label.includes('1С')), 'отключённая в OrgTwo копия 1С (yellow) перекрывает /MODULES и скрыта');

        reportModuleConnect('/PLUGINS/1C', false, 'ECONNREFUSED');
        resetServiceRegistry();
        const orgOne = await WORK.get_item('/PROJECTS/OrgOne');
        const oneEnv = await createEnv({ place: orgOne, session: { uid: BOSS } });
        const { stable } = await oneEnv.makeSystemParts();
        assert.match(stable, /1С Коннектор.*\[статус: Нет связи: ECONNREFUSED\]/);
        clearModuleConnectState('/PLUGINS/1C');
        resetServiceRegistry();
    });

    it('эксперт класса данных $data получает базовый слой и автопаспорт схемы (FIELDS)', async () => {
        const items = await WORK.get_item('/PROJECTS/OrgOne/PLUGINS/Reg/ITEMS');
        const env = await createEnv({ place: items, session: { uid: BOSS } });
        const { stable } = await env.makeSystemParts();
        assert.match(stable, /местный эксперт класса данных/i);
        assert.match(stable, /Правила справочника/i);
        assert.match(stable, /# Паспорт класса данных/);
        assert.match(stable, /title \(«Название»\)/);
        assert.match(stable, /sku \(«Артикул»\)/);
    });

    it('ask_agent: обращение к модулю 1С и классу данных, режимы ask/act и липкий private', async () => {
        const privDept = await WORK.get_item('/PROJECTS/OrgOne/PrivateDept');
        const privEnv = await createEnv({ place: privDept, session: { uid: BOSS } });
        assert.equal(privEnv.private, true);

        // В режиме ask мутирующие инструменты вырезаны, липкий private передаётся эксперту
        const askRes = await askAgent({
            fromPath: '/PROJECTS/OrgOne/PrivateDept',
            targetPath: '/PLUGINS/1C',
            question: 'Какие справочники есть?',
            mode: 'ask',
            session: { uid: BOSS },
            callerEnv: privEnv,
            runner: async ({ place, session, mode }) => {
                assert.equal(place.path, '/PLUGINS/1C');
                assert.equal(mode, 'ask');
                assert.equal(session.privateOverride, true, 'privateOverride липко передан');
                const env = await createEnv({ place, session });
                assert.equal(env.private, true, 'целевой эксперт тоже в режиме private');
                const names = new Set((await env.makeTools()).map(t => t.name));
                assert.ok(!names.has('write') && !names.has('register_operation'), 'в ask-режиме запись вырезана');
                assert.ok(!names.has('mcp_1C_read_catalogs'), 'в private-режиме внешний MCP вырезан');
                return { status: 'done', content: 'Список из локального кэша' };
            },
        });
        assert.equal(askRes.ok, true);

        // В режиме act к классу данных рабочие инструменты записи доступны, а create_class/assign вырезаны
        const dept = await WORK.get_item('/PROJECTS/OrgOne/Dept');
        const actRes = await askAgent({
            fromPath: '/PROJECTS/OrgOne/Dept',
            targetPath: '/PROJECTS/OrgOne/PLUGINS/Reg/ITEMS',
            question: 'Запиши отчёт о сверке',
            mode: 'act',
            session: { uid: BOSS },
            runner: async ({ place, session, mode }) => {
                assert.equal(mode, 'act');
                const env = await createEnv({ place, session });
                const names = new Set((await env.makeTools()).map(t => t.name));
                assert.ok(names.has('write'), 'в act-режиме write доступен');
                assert.ok(!names.has('create_class') && !names.has('assign'), 'конструктор и права вырезаны в act');
                return { status: 'done', content: 'Готово' };
            },
        });
        assert.equal(actRes.ok, true);
    });

    it('save_skill сохраняет навык в <target>/ai/skills/<id>/SKILL.md', async () => {
        const mod1c = await WORK.get_item('/PLUGINS/1C');
        const dept = await WORK.get_item('/PROJECTS/OrgOne/Dept');
        const env = await createEnv({ place: dept, session: { uid: BOSS } });
        const saveSkill = metaTools.find(t => t.name === 'save_skill');
        const out = await saveSkill.run({
            name: 'sync-nomenclature',
            description: 'Сверка номенклатуры с 1С',
            content: '# Шаги\n1. Проверь коды.',
            targetPath: '/PLUGINS/1C',
        }, {
            env,
            session: { uid: BOSS },
            entry: {},
        });
        assert.match(out, /sync-nomenclature\/SKILL\.md/);
        const savedPath = path.join(mod1c.meta_folder.real_dir, 'ai', 'skills', 'sync-nomenclature', 'SKILL.md');
        assert.ok(fs.existsSync(savedPath), 'файл SKILL.md создан в целевом модуле');
    });

    it('METADATA.STATIC с isSecret: static_secrets_get и $class.save хранят секреты в #system/class.js, не изменяя открытый class.js', async () => {
        const mod1c = await WORK.get_item('/PLUGINS/1C');
        const real1cSrc = fs.readFileSync(path.join(ROOT, 'PLUGINS/1C/$plugin/class.js'), 'utf-8');
        fs.writeFileSync(path.join(mod1c.meta_folder.real_dir, 'class.js'), real1cSrc, 'utf-8');
        const clsFile = await mod1c.meta_folder.get_item('class.js').catch(() => null);
        clsFile?.reset?.();
        mod1c.meta_folder?.reset?.();
        mod1c.reset?.();
        mod1c.DATA = await mod1c.import();
        await mod1c.init;

        const beforeCls = fs.readFileSync(path.join(mod1c.meta_folder.real_dir, 'class.js'), 'utf-8');
        await mod1c.save({
            session: { uid: BOSS },
            post: JSON.stringify({
                url: 'https://1c.example.com/base/ru_RU/',
                login: 'Бухгалтер',
                password: 'placeholder-1c-password',
            }),
        });

        const afterCls = fs.readFileSync(path.join(mod1c.meta_folder.real_dir, 'class.js'), 'utf-8');
        assert.equal(afterCls, beforeCls, 'при сохранении только секретных полей открытый class.js не перезаписывается');
        assert.ok(!afterCls.includes('placeholder-1c-password'), 'пароль не попал в открытый class.js');

        const sec = await mod1c.read_secret({ session: { uid: BOSS }, filename: 'class.js' });
        assert.equal(sec.url, 'https://1c.example.com/base/odata/standard.odata/', 'URL нормализован при сохранении');
        assert.equal(sec.login, 'Бухгалтер');
        assert.equal(sec.password, 'placeholder-1c-password');
        assert.equal(fs.existsSync(path.join(mod1c.meta_folder.real_dir, '#system', '1c.json')), false, 'отдельный 1c.json не создаётся');

        const got = await mod1c.static_secrets_get({ session: { uid: BOSS } });
        assert.equal(got.values.url, 'https://1c.example.com/base/odata/standard.odata/');
        assert.equal(got.values.login, 'Бухгалтер');
        assert.equal(got.values.password, 'placeholder-1c-password');
        assert.equal(got.hasTest, true, 'определён метод test_connection');

        await assert.rejects(
            () => mod1c.static_secrets_get({ session: { uid: 'OTHER_USER' } }),
            /Доступ запрещён/
        );
    });
});
