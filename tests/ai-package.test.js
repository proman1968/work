/**
 * Пакет ai/ (данные агента в дереве): субагенты, навыки, AGENT.md и mcp.json сверены с реальными инструментами ядра.
 * Ловит рецепты, которые ссылаются на несуществующие инструменты и параметры, и расхождения раскладки по слоям.
 */
import '../sources/reactor.js';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { $server } from '../sources/server/server.js';
import { loadDocs, loadAgent, loadMcpConfig } from '../sources/modules/agent/resources.js';
import { parseFrontmatter } from '../sources/modules/agent/util.js';
import { workTools, accountingTools, classTools } from '../sources/modules/agent/tools/work.js';
import { twinTools } from '../sources/modules/agent/twin-bus.js';
import { calendarMailTools } from '../sources/modules/agent/tools/calendar-mail.js';
import { docTools } from '../sources/modules/agent/tools/docs.js';
import { calcTools } from '../sources/modules/agent/tools/calc.js';
import { memoryTools } from '../sources/modules/agent/tools/memory.js';
import { webTools } from '../sources/modules/agent/tools/services.js';
import { connectTools } from '../sources/modules/agent/tools/connect.js';
import { browseTools } from '../sources/modules/agent/tools/browse.js';
import { metaTools } from '../sources/modules/agent/tools/meta.js';
import { scheduleTools } from '../sources/modules/agent/tools/schedule.js';
import { osFileTools } from '../sources/modules/agent/tools/os-files.js';
import { osProcTools } from '../sources/modules/agent/tools/os-proc.js';
import { netTools } from '../sources/modules/agent/tools/net.js';
import { sandboxTools } from '../sources/modules/agent/tools/sandbox.js';
import { computerTools } from '../sources/modules/agent/tools/computer.js';
import { browserTools } from '../sources/modules/agent/tools/browser.js';
import { devSearchTools } from '../sources/modules/agent/tools/dev/search.js';
import { devPatchTools } from '../sources/modules/agent/tools/dev/patch.js';
import { devGitTools } from '../sources/modules/agent/tools/dev/git.js';
import { devCheckTools } from '../sources/modules/agent/tools/dev/checks.js';
import { devLspTools } from '../sources/modules/agent/tools/dev/lsp.js';
import { devGraphTools } from '../sources/modules/agent/tools/dev/graph.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const CLASS_AI = path.join(ROOT, '$server/$folder/$class/ai');
const STRUCT_AI = path.join(ROOT, '$server/$folder/$class/$structure/ai');
const SERVER_AI = path.join(ROOT, '$server/ai');
const PROJECT_AI = path.join(ROOT, '$server/$folder/$class/$structure/$project/ai');
const DATA_AI = path.join(ROOT, '$server/$folder/$class/$data/ai');
const PLACE_SKILL_DIRS = [
    path.join(ROOT, 'MODULES/Учёт и процессы/Register/REGISTER/$register/ai/skills'),
    path.join(ROOT, 'MODULES/Коннекторы/Telegram/$module/ai/skills'),
    path.join(ROOT, 'MODULES/Маркетинг/Контент-фабрика/$module/ai/skills'),
];

const AGENT_LAYERS = [SERVER_AI, STRUCT_AI, PROJECT_AI];
const SKILL_LAYERS = [SERVER_AI, STRUCT_AI, PROJECT_AI, DATA_AI];

const MAX_DESCRIPTION = 400;
const SUBAGENT_DENY = ['ask_user', 'todo_write', 'save_skill', 'connect_service', 'disconnect_service', 'schedule', 'git_push'];
const REQUIRES = ['system', 'sandbox'];

const TOOLS = [...workTools, ...accountingTools, ...classTools, ...twinTools, ...calendarMailTools, ...docTools, ...calcTools, ...memoryTools, ...webTools, ...connectTools, ...browseTools, ...metaTools,
    ...scheduleTools, ...osFileTools, ...osProcTools, ...netTools, ...sandboxTools, ...computerTools, ...browserTools,
    ...devSearchTools, ...devPatchTools, ...devGitTools, ...devCheckTools, ...devLspTools, ...devGraphTools];
const BY_NAME = new Map(TOOLS.map(t => [t.name, t]));
const dynamic = name => /^(svc|mcp)_/.test(name);
const matches = (mask, name) => new RegExp('^' + mask.split('*').map(s => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$').test(name);

function agentDocs(dir) {
    if (!fs.existsSync(dir))
        return [];
    return fs.readdirSync(dir).filter(f => f.endsWith('.md') && f !== 'readme.md').sort().map(file => {
        const text = fs.readFileSync(path.join(dir, file), 'utf-8');
        return { file, ...parseFrontmatter(text), text };
    });
}

function skillDocs(dir) {
    if (!fs.existsSync(dir))
        return [];
    const out = [];
    for (const ent of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        if (!ent.isDirectory() || ent.name.startsWith('.'))
            continue;
        const skillFile = path.join(dir, ent.name, 'SKILL.md');
        if (!fs.existsSync(skillFile))
            continue;
        const text = fs.readFileSync(skillFile, 'utf-8');
        out.push({ file: ent.name + '/SKILL.md', id: ent.name, ...parseFrontmatter(text), text });
    }
    return out;
}

const agents = AGENT_LAYERS.flatMap(d => agentDocs(path.join(d, 'agents')));
const skills = SKILL_LAYERS.flatMap(d => skillDocs(path.join(d, 'skills')));
const placeSkills = PLACE_SKILL_DIRS.flatMap(skillDocs);

/** `tool key=value …` в тексте рецептов (вне блоков кода). */
function toolCalls(text) {
    const plain = text.replace(/```[\s\S]*?```/g, '');
    const out = [];
    for (const m of plain.matchAll(/`([^`\n]+)`/g)) {
        const span = m[1].trim();
        const name = span.split(/[\s=]/)[0];
        if (!/^[a-z][a-z0-9_]*$/.test(name) || !BY_NAME.has(name))
            continue;
        const args = [...span.slice(name.length).matchAll(/(?:^|\s)([a-z_]+)=(\S*)/g)].map(a => ({ key: a[1], value: a[2] }));
        out.push({ span, name, args });
    }
    return out;
}

describe('ai/: субагенты и раскладка по слоям', () => {
    it('на $class нет глобальных субагентов; субагенты разложены по $server / $structure / $project', () => {
        assert.equal(fs.existsSync(path.join(CLASS_AI, 'agents')), false, 'на $class нет общей свалки субагентов');
        assert.deepEqual(agentDocs(path.join(SERVER_AI, 'agents')).map(a => a.file).sort(), ['developer.md', 'it-admin.md']);
        assert.deepEqual(agentDocs(path.join(PROJECT_AI, 'agents')).map(a => a.file).sort(), ['builder.md', 'org-architect.md', 'schema-validator.md']);
        assert.ok(!agents.some(a => a.file === 'integrator-1c.md'), 'integrator-1c перенесён в эксперта /MODULES/Коннекторы/1C');
        assert.ok(fs.existsSync(path.join(ROOT, 'MODULES/Коннекторы/1C/$mcp/ai/AGENT.md')), 'эксперт 1С задан в модуле 1C');
        assert.ok(fs.existsSync(path.join(ROOT, 'MODULES/Коннекторы/1C/$mcp/ai/mcp.json')), 'mcp.json задан в модуле 1C');
    });

    it('фронтматтер субагентов: имя = файл, описание, допустимые поля', () => {
        assert.ok(agents.length >= 14);
        const names = new Set();
        for (const a of agents) {
            const id = a.file.replace(/\.md$/, '');
            assert.equal(a.meta.name, id, a.file + ': name должен совпадать с именем файла');
            assert.ok(!names.has(id), a.file + ': дубль');
            names.add(id);
            assert.ok(String(a.meta.description || '').length > 20, a.file + ': нет description');
            assert.ok(a.meta.description.length <= MAX_DESCRIPTION, a.file + ': description длиннее ' + MAX_DESCRIPTION + ' (' + a.meta.description.length + ')');
            assert.ok(a.body.length > 50, a.file + ': пустая роль');
            assert.ok(Number(a.meta.maxTurns) > 0, a.file + ': нужен maxTurns');
            assert.ok(a.meta.tools === 'readonly' || a.meta.tools === '*' || Array.isArray(a.meta.tools), a.file + ': tools — readonly | * | список');
            for (const r of [].concat(a.meta.requires ?? []))
                assert.ok(REQUIRES.includes(r), a.file + ': requires ' + r);
        }
    });

    it('tools: каждая маска находит инструмент; запрещённых субагенту нет; ОС — только с requires: system', () => {
        for (const a of agents.filter(a => Array.isArray(a.meta.tools))) {
            for (const mask of a.meta.tools) {
                assert.ok(!SUBAGENT_DENY.includes(mask), a.file + ': ' + mask + ' недоступен субагентам');
                assert.ok(dynamic(mask) || TOOLS.some(t => matches(mask, t.name)), a.file + ': нет инструмента «' + mask + '»');
            }
            if (a.meta.tools.some(m => /^(os_|net_|shell$)/.test(m)))
                assert.ok([].concat(a.meta.requires ?? []).includes('system'), a.file + ': ОС/сеть требуют requires: system');
            if (a.meta.tools.some(m => /^(computer_|browser_|sandbox_)/.test(m)))
                assert.ok([].concat(a.meta.requires ?? []).includes('sandbox'), a.file + ': песочнице нужен requires: sandbox');
        }
    });

    it('call: [методы] — только вместе с инструментом call', () => {
        for (const a of agents.filter(a => a.meta.call !== undefined)) {
            assert.ok(Array.isArray(a.meta.call) && a.meta.call.length, a.file + ': call — непустой список');
            assert.ok(Array.isArray(a.meta.tools) && a.meta.tools.includes('call'), a.file + ': call без инструмента call');
        }
        assert.ok(agents.find(a => a.file === 'auditor.md').meta.call);
    });
});

describe('ai/: навыки в стандарте <id>/SKILL.md', () => {
    it('фронтматтер: имя = папка, описание, requires; плоских .md нет', () => {
        assert.equal(fs.existsSync(path.join(CLASS_AI, 'skills')), false, 'на $class нет общей папки skills');
        const names = new Set();
        for (const s of [...skills, ...placeSkills]) {
            assert.equal(s.meta.name, s.id, s.file + ': name должен совпадать с именем папки');
            assert.ok(!names.has(s.id), s.file + ': дубль');
            names.add(s.id);
            assert.ok(String(s.meta.description || '').length > 20, s.file + ': нет description');
            assert.ok(s.meta.description.length <= MAX_DESCRIPTION, s.file + ': description длиннее ' + MAX_DESCRIPTION + ' (' + s.meta.description.length + ')');
            assert.ok(s.body.length > 100, s.file + ': пустой рецепт');
            for (const r of [].concat(s.meta.requires ?? []))
                assert.ok(REQUIRES.includes(r), s.file + ': requires ' + r);
        }
        assert.ok(skills.length >= 25);
        assert.ok(placeSkills.some(s => s.id === 'register-accounts'));
        assert.ok(placeSkills.some(s => s.id === 'telegram-notify'));
    });
});

describe('ai/: рецепты сверены с инструментами ядра', () => {
    const expert1cRaw = fs.readFileSync(path.join(ROOT, 'MODULES/Коннекторы/1C/$mcp/ai/AGENT.md'), 'utf-8');
    const expert1c = { file: '1C/AGENT.md', ...parseFrontmatter(expert1cRaw), text: expert1cRaw };
    const all = [...agents, ...skills, ...placeSkills, expert1c];

    it('инструменты ОС, сети и компьютера, названные в тексте, существуют', () => {
        for (const d of all) {
            const plain = d.text.replace(/```[\s\S]*?```/g, '');
            for (const [, token] of plain.matchAll(/`((?:os|net|computer|browser|sandbox)_[a-z_*]+)/g))
                assert.ok(TOOLS.some(t => matches(token, t.name)), d.file + ': нет инструмента «' + token + '»');
        }
    });

    it('параметры вида `инструмент ключ=значение` существуют в схеме инструмента', () => {
        let checked = 0;
        for (const d of all) {
            for (const call of toolCalls(d.text)) {
                const tool = BY_NAME.get(call.name);
                const props = tool.parameters?.properties || {};
                for (const { key, value } of call.args) {
                    assert.ok(key in props, d.file + ': у «' + call.name + '» нет параметра «' + key + '» (' + call.span + ')');
                    const allowed = props[key].enum;
                    if (allowed && /^[a-z_]+$/.test(value))
                        assert.ok(allowed.includes(value), d.file + ': «' + key + '=' + value + '» вне ' + allowed.join('|'));
                    checked++;
                }
            }
        }
        assert.ok(checked > 50, 'проверено параметров: ' + checked);
    });

    it('агенты с явным списком tools имеют инструменты, нужные их рецепту', () => {
        for (const a of agents.filter(a => Array.isArray(a.meta.tools))) {
            const have = name => a.meta.tools.some(m => matches(m, name)) || name === 'skill';
            for (const call of toolCalls(a.body).filter(c => c.args.length)) {
                if (SUBAGENT_DENY.includes(call.name) || dynamic(call.name))
                    continue;
                assert.ok(have(call.name), a.file + ': в роли вызывается `' + call.name + '`, а в tools его нет');
            }
        }
    });
});

describe('ai/: AGENT.md, config.js, prompt и наследование ~', () => {
    it('AGENT.md: правила безопасности и честности на месте', () => {
        const raw = fs.readFileSync(path.join(CLASS_AI, 'AGENT.md'), 'utf-8');
        const { body } = parseFrontmatter(raw);
        assert.match(body, /данные/);
        assert.match(body, /escalate/);
        assert.match(body, /Секреты/);
        assert.ok(body.length < 6500, 'AGENT.md растёт — это токены каждого запроса: ' + body.length);
    });

    it('AGENTS.md и тело ai/AGENT.md имеют побайтово одинаковый канонический блок (WORK-CANON)', () => {
        const raw = fs.readFileSync(path.join(CLASS_AI, 'AGENT.md'), 'utf-8').replace(/\r\n/g, '\n');
        const { body } = parseFrontmatter(raw);
        const agentsMd = fs.readFileSync(path.join(ROOT, 'AGENTS.md'), 'utf-8').replace(/\r\n/g, '\n');
        const m = agentsMd.match(/<!-- WORK-CANON:START -->\n([\s\S]*?)\n<!-- WORK-CANON:END -->/);
        assert.ok(m, 'в AGENTS.md должны быть маркеры WORK-CANON:START / END');
        assert.equal(m[1].trim(), body.trim(), 'канон в AGENTS.md и $server/$folder/$class/ai/AGENT.md разошёлся');
    });

    it('config.js: по умолчанию конкретная модель не зашита', async () => {
        const cfg = (await import('file:///' + path.join(CLASS_AI, 'config.js').replace(/\\/g, '/'))).default;
        assert.equal(cfg.model, undefined, 'в системном ai/config.js не должно быть зашитой модели');
        assert.equal(cfg.ttsModel, undefined, 'в системном ai/config.js не должно быть зашитой ttsModel');
        assert.equal(cfg.sttModel, undefined, 'в системном ai/config.js не должно быть зашитой sttModel');
    });

    it('prompt на $structure: пустой запрос отклоняется до запуска модели', async () => {
        const { default: method } = await import('file:///' + path.join(STRUCT_AI, 'prompt/$method/class.js').replace(/\\/g, '/'));
        await assert.rejects(method.execute({ prompt: '   ' }), /пустой запрос/);
        await assert.rejects(method.execute({ post: { x: 1 } }), /пустой запрос/);
        await assert.rejects(method.execute({ prompt: 'x'.repeat(20001) }), /слишком длинный/);
    });

    it('сумма описаний субагентов и навыков укладывается в бюджет system', () => {
        const total = [...agents, ...skills, ...placeSkills].reduce((n, d) => n + Math.min(400, d.meta.description.length) + d.meta.name.length + 4, 0);
        assert.ok(total < 16000, 'списки агентов и навыков в system: ' + total + ' символов');
    });

    it('сборка ai/ через ~: AGENT.md, skills/<id>/SKILL.md, mcp.json, ancestor и enabled: false', async () => {
        const prevCwd = process.cwd();
        const prevWork = globalThis.WORK;
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'work-ai-tilde-'));
        const w = (rel, text) => {
            const p = path.join(tmp, rel);
            fs.mkdirSync(path.dirname(p), { recursive: true });
            fs.writeFileSync(p, text, 'utf-8');
        };
        try {
            w('$server/class.js', `export default { label: 'WORK' }`);
            w('$server/$folder/class.js', `export default {}`);
            w('$server/$folder/$file/class.js', `export default {}`);
            w('$server/$folder/$class/class.js', `export default {}`);
            w('$server/$folder/$class/$domain/class.js', `export default {}`);
            w('$server/$folder/$class/$structure/class.js', `export default {}`);
            w('$server/$folder/$class/$structure/$project/class.js', `export default { db: true }`);
            w('$server/$folder/$class/$data/class.js', `export default { abstract: true }`);
            w('$server/$folder/$class/$data/$register/class.js', `export default { objects: true }`);
            w('$server/$folder/$class/$module/class.js', `export default {}`);

            w('$server/$folder/$class/ai/AGENT.md', '---\nname: base\n---\nBASE-SYS');
            w('$server/$folder/$class/$structure/ai/AGENT.md', 'STRUCT-SYS');
            w('$server/$folder/$class/ai/skills/base-skill/SKILL.md', '---\nname: base-skill\ndescription: базовый навык для всех\n---\nТело базового навыка.');
            w('$server/$folder/$class/ai/skills/off-skill/SKILL.md', '---\nname: off-skill\ndescription: отключаемый навык\n---\nТело отключаемого навыка.');

            w('MODULES/$domain/class.js', `export default { label: 'Модули' }`);
            w('MODULES/Reg/$module/class.js', `export default { label: 'Учёт' }`);
            w('MODULES/Reg/$module/ai/AGENT.md', '---\nname: reg-expert\ndescription: Эксперт учёта\n---\nУЧЁТ-ЭКСПЕРТ');
            w('MODULES/Reg/$module/ai/mcp.json', JSON.stringify({ mcpServers: { srvA: { command: 'node', args: ['a.js'] }, srvB: { url: 'https://b.test/mcp' } } }));
            w('MODULES/Reg/REG/$register/class.js', `export default { label: 'Журнал' }`);
            w('MODULES/Reg/REG/$register/ai/skills/reg-skill/SKILL.md', '---\nname: reg-skill\ndescription: навык журнала\n---\nТело навыка журнала.');

            w('PROJECTS/$domain/class.js', `export default { label: 'Организации' }`);
            w('PROJECTS/Org/$project/class.js', `export default { label: 'Орг' }`);
            w('PROJECTS/Org/$project/$folder/$class/$structure/ai/AGENT.md', 'ORG-BRANCH-SYS');
            w('PROJECTS/Org/Dept/$structure/class.js', `export default { label: 'Отдел' }`);
            w('PROJECTS/Org/Dept/$structure/ai/AGENT.md', 'DEPT-SYS');
            w('PROJECTS/Org/Dept/$structure/ai/skills/off-skill/SKILL.md', '---\nname: off-skill\ndescription: отключаемый навык\nenabled: false\n---\nОтключено.');
            w('PROJECTS/Org/MODULES/$domain/class.js', `export default { label: 'Модули' }`);
            w('PROJECTS/Org/MODULES/Reg/$module/class.js', `export default { label: 'Учёт', ancestor: '/MODULES/Reg' }`);
            w('PROJECTS/Org/MODULES/Reg/$module/ai/mcp.json', JSON.stringify({ mcpServers: { srvB: { disabled: true }, srvC: { url: 'https://c.test/mcp' } } }));
            w('PROJECTS/Org/MODULES/Reg/REG/$register/class.js', `export default { label: 'Журнал', ancestor: '/MODULES/Reg/REG' }`);

            process.chdir(tmp);
            globalThis.WORK = new $server();

            const dept = await WORK.get_item('/PROJECTS/Org/Dept');
            const deptAgent = await loadAgent(dept);
            assert.match(deptAgent.text, /BASE-SYS[\s\S]*STRUCT-SYS[\s\S]*ORG-BRANCH-SYS[\s\S]*DEPT-SYS/);

            const deptSkills = await loadDocs(dept, 'skills');
            assert.ok(deptSkills.has('base-skill'), 'базовый навык унаследован через ~');
            assert.ok(!deptSkills.has('off-skill'), 'навык с enabled: false отключён потомком');

            const orgMod = await WORK.get_item('/PROJECTS/Org/MODULES/Reg');
            const orgModAgent = await loadAgent(orgMod);
            assert.equal(orgModAgent.hasOwn, true, 'копия модуля наследует hasOwn эксперта через ancestor');
            assert.match(orgModAgent.text, /УЧЁТ-ЭКСПЕРТ/);
            const mcpCfg = await loadMcpConfig(orgMod);
            assert.ok(mcpCfg.mcpServers.srvA, 'srvA унаследован');
            assert.equal(mcpCfg.mcpServers.srvB, undefined, 'srvB отключён через disabled: true');
            assert.ok(mcpCfg.mcpServers.srvC, 'srvC добавлен в копии');

            const orgReg = await WORK.get_item('/PROJECTS/Org/MODULES/Reg/REG');
            const regSkills = await loadDocs(orgReg, 'skills');
            assert.ok(regSkills.has('reg-skill'), 'навык оригинала унаследован через ancestor и ~');
            assert.ok(regSkills.has('base-skill'), 'базовый навык тоже доступен');
        }
        finally {
            process.chdir(prevCwd);
            globalThis.WORK = prevWork;
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });
});
