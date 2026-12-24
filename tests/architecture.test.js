/**
 * Инварианты канона (docs/architecture.md, п. 10) и «храповик» реестра отклонений.
 * Реестр docs/architecture-deviations.json только сокращается: новое отклонение роняет тест,
 * исправленное вычёркивается командой `node scripts/check-architecture.mjs --prune`.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
    ROOT, CANON, DIGEST, REGISTRY, INVARIANTS, BASIS,
    scanAll, scanCode, scanAiFolders, scanDocs, docPaths, treeFacts, listFiles, diff, total, loadRegistry,
} from '../scripts/check-architecture.mjs';
import { parseFrontmatter } from '../sources/modules/agent/util.js';

const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf-8').replace(/\r\n/g, '\n');
const canon = read(CANON);
const section = (text, head) => {
    const from = text.indexOf('\n## ' + head);
    assert.ok(from >= 0, 'нет раздела «' + head + '»');
    const to = text.indexOf('\n## ', from + 4);
    return text.slice(from, to < 0 ? undefined : to);
};
const typeWords = text => new Set(text.match(/\$[A-Za-z][\w-]*/g) || []);

describe('канон: реестр отклонений только сокращается', () => {
    const scan = scanAll();
    const registry = loadRegistry();
    const skip = scan ? false : 'нет git — список файлов недоступен';

    it('п. 10 канона и сканер перечисляют одни и те же инварианты', () => {
        const listed = [...section(canon, '10. Инварианты').matchAll(/^(\d+)\. (.+)$/gm)].map(m => [m[1], m[2]]);
        assert.deepEqual(Object.fromEntries(listed), Object.fromEntries(Object.entries(INVARIANTS).map(([k, v]) => [String(k), v])));
    });

    it('базис ядра в сканере совпадает с п. 9 канона', () => {
        const m = canon.match(/знает только базис: ([^\n]+?)\.\n/);
        assert.ok(m, 'в п. 9 канона нет перечня базиса');
        assert.deepEqual([...typeWords(m[1])], BASIS);
    });

    it('реестр есть и описывает ровно инварианты канона', () => {
        assert.ok(registry, 'нет ' + REGISTRY);
        assert.deepEqual(Object.keys(registry.invariants), Object.keys(INVARIANTS));
        for (const [id, entry] of Object.entries(registry.invariants)) {
            assert.equal(entry.invariant, INVARIANTS[id]);
            assert.equal(entry.total, total(entry.files), 'итог инварианта ' + id + ' не сходится с записями');
        }
    });

    it('все файлы кода разобраны', { skip }, () => {
        assert.deepEqual(Object.keys(scan[0] || {}), []);
    });

    for (const [id, title] of Object.entries(INVARIANTS)) {
        it(id + '. ' + title, { skip }, () => {
            const { added, stale } = diff(scan[id], registry?.invariants[id]?.files);
            assert.deepEqual(added, [], 'новые отклонения от канона — устранить, в реестр они не добавляются');
            assert.deepEqual(stale, [], 'отклонения исправлены — вычеркнуть: node scripts/check-architecture.mjs --prune');
        });
    }
});

describe('шаблоны ODA: штатный синтаксис', () => {
    const templateFiles = () => {
        const files = listFiles();
        assert.ok(files, 'список файлов репозитория доступен');
        return files.filter(rel => /\.(js|html)$/.test(rel));
    };
    const readTemplate = (rel) => {
        try { return fs.readFileSync(path.join(ROOT, rel), 'utf-8'); } catch { return ''; }
    };

    it('во всех шаблонах нет Vue-синтаксиса ~for="x in/of ..."', () => {
        const bad = [];
        const attr = /~for\s*=\s*(["'])([^"']*)\1/g;
        for (const rel of templateFiles()) {
            const text = readTemplate(rel);
            if (!text.includes('~for'))
                continue;
            for (const m of text.matchAll(attr)) {
                if (/^\s*[\w$]+\s+(in|of)\s+/.test(m[2]))
                    bad.push(rel + ': ~for="' + m[2] + '"');
            }
        }
        assert.deepEqual(bad, [], 'недопустимый ~for: нужен ~for="list" и $for.item');
    });

    it('во всех шаблонах нет Vue-синтаксиса :class= (нужен ~class=)', () => {
        const bad = [];
        for (const rel of templateFiles()) {
            if (rel === 'tests/architecture.test.js') continue;
            const text = readTemplate(rel);
            if (!text.includes(':class'))
                continue;
            const lines = text.split('\n');
            for (let i = 0; i < lines.length; i++) {
                if (/:\s*class\s*=/.test(lines[i]))
                    bad.push(rel + ':' + (i + 1));
            }
        }
        assert.deepEqual(bad, [], 'недопустимый :class=: нужна директива ODA ~class=');
    });
});

describe('канон: выжимка WORK-CANON', () => {
    const digest = parseFrontmatter(read(DIGEST)).body.trim();
    const map = section('\n' + digest, 'Технологическая карта');

    it('AGENTS.md и ai/AGENT.md содержат один и тот же блок', () => {
        const m = read('AGENTS.md').match(/<!-- WORK-CANON:START -->\n([\s\S]*?)\n<!-- WORK-CANON:END -->/);
        assert.ok(m, 'в AGENTS.md нет маркеров WORK-CANON');
        assert.equal(m[1].trim(), digest);
    });

    it('три правила канона приведены дословно', () => {
        const rules = [...section(canon, '1. Модель на одной странице').matchAll(/^\d+\. \*\*.+$/gm)].map(m => m[0]);
        assert.equal(rules.length, 3);
        for (const rule of rules)
            assert.ok(map.includes(rule), 'в выжимке нет правила: ' + rule);
    });

    it('выжимка ссылается на канон и не называет типов и корневых узлов, которых в нём нет', () => {
        assert.ok(map.includes('`' + CANON + '`'));
        const known = typeWords(canon);
        assert.deepEqual([...typeWords(map)].filter(t => !known.has(t)), []);
        const files = listFiles();
        for (const root of files ? treeFacts(files).roots : []) {
            if (map.includes('/' + root))
                assert.ok(canon.includes('/' + root), 'корневой узел /' + root + ' есть в выжимке, но не в каноне');
        }
    });
});

describe('канон: сканер находит то, что должен', () => {
    const facts = treeFacts([
        '$server/$folder/$class/$structure/$base/class.js',
        '$server/$folder/$class/$module/class.js',
        '$server/$folder/$class/$catalog/class.js',
        '$server/$folder/$file/$task/class.js',
        'MODULES/$domain/class.js',
        'MODELS/$ai/class.js',
        'MODELS/GigaChat/$provider/class.js',
        'MODELS/Yandex/$provider/class.js',
        'USERS/$users/class.js',
        'sources/server/folder.js',
        'docs/architecture.md',
        'ORGANIZATIONS/$domain/class.js',
        'ORGANIZATIONS/Маслоторг/$base/class.js',
    ]);
    const core = (code, file = 'sources/x.js') => scanCode(file, code, facts, { core: true });
    const form = code => scanCode('$server/$folder/$class/handlers/pages/form/a/$handler/a.js', code, facts, { typizer: true, form: true });

    it('словарь дерева: типы, корневые узлы, цепочки, сущности', () => {
        assert.ok(facts.nonBasis.has('$base') && !facts.nonBasis.has('$folder'));
        assert.deepEqual([...facts.roots].sort(), ['MODELS', 'MODULES', 'ORGANIZATIONS', 'USERS']);
        assert.deepEqual(facts.chains.get('$base'), ['$class', '$structure', '$base']);
        assert.deepEqual([...facts.entities].sort(), ['gigachat', 'yandex']);
    });

    it('1: имя типа в строке и идентификаторе; базис и комментарии не считаются', () => {
        const r = core("// '$module'\nif (a.type === '$base' || b instanceof FS.$structure || c === '$folder') {}");
        assert.deepEqual(r[1], { 'sources/x.js': { '$base': 1, '$structure (идентификатор)': 1 } });
    });

    it('2: корневой путь считается, хвост конкатенации и имя папки модулей — нет', () => {
        const r = core("get('/MODULES/Register'); get(org + '/MODULES'); get(`${org}/MODULES/x`); x === 'MODULES'; join(root, 'MODELS'); /^\\/USERS\\//.test(p);");
        assert.deepEqual(r[2], { 'sources/x.js': { '/MODULES': 1, '/MODELS': 1, '/USERS': 1 } });
    });

    it('3: перечень типов в массиве, объекте и switch; перечень базиса — нет', () => {
        const r = core("const a = ['$base', '$structure']; const b = { $catalog: 1, $module: 2 }; const c = ['$folder', '$file']; switch (t) { case '$base': case '$task': break; }");
        assert.deepEqual(r[3], { 'sources/x.js': { '$base $structure': 1, '$catalog $module': 1, '$base $task': 1 } });
    });

    it('4: послойные примитивы вне sources/server/folder.js', () => {
        assert.deepEqual(core('await x._tilde_layers(); y.type_chain;')[4], { 'sources/x.js': { _tilde_layers: 1, type_chain: 1 } });
        assert.equal(core('await x._tilde_layers();', 'sources/server/folder.js')[4], undefined);
    });

    it('5: регулярное выражение и строковая проверка пути', () => {
        const r = core("/^\\/MODULES\\/([^/]+)/.exec(p); p.startsWith('/USERS/'); p.includes('/$base/'); p.startsWith('/'); /^\\d+$/.test(p);");
        assert.equal(total(r[5]), 3);
    });

    it('6: memory.md/prompt/chat вне $structure, system.md и плоские skills/*.md — отклонения', () => {
        const r = scanAiFolders([
            'MODULES/Register/Товары/$catalog/ai/memory.md',
            'MODULES/Register/Товары/$catalog/ai/AGENT.md',
            '$server/$folder/$class/ai/system.md',
            '$server/$folder/$class/$structure/ai/AGENT.md',
            '$server/$folder/$class/$structure/ai/skills/grill-me/SKILL.md',
            '$server/$folder/$class/$structure/ai/skills/flat.md',
            'ORGANIZATIONS/Маслоторг/$base/ai/memory.md',
            'MODULES/Register/$module/ai/skills/b/SKILL.md',
        ], facts);
        assert.deepEqual(Object.keys(r[6]).sort(), [
            '$server/$folder/$class/$structure/ai/skills/flat.md',
            '$server/$folder/$class/ai/system.md',
            'MODULES/Register/Товары/$catalog/ai/memory.md',
        ]);
        const fm = scanAiFolders(['$server/$folder/$class/$structure/ai/skills/bad/SKILL.md'], facts, {}, () => '# без frontmatter');
        assert.deepEqual(fm[6], { '$server/$folder/$class/$structure/ai/skills/bad/SKILL.md': { 'невалидный frontmatter (нужны name и description)': 1 } });
    });

    it('7: тип в кавычках в коде и в шаблоне формы; ветвления по виду/расширению/DOM/спец-каналам в формах и lib/', () => {
        const r = form("const t = x.type === '$base'; const h = `<div ~if=\"$item.type === '$module'\"></div>`;");
        assert.equal(total(r[7]), 2);
        assert.equal(r[3], undefined, 'формы считаются инвариантом 7, а не 3');
        const wf = scanCode('$server/$folder/handlers/pages/form/$handler/class.js',
            "if (v.id === 'chat' || it.ext === 'task' || s.endsWith('.task') || ['a'].includes(v.id)) { this.$('form-chat'); } switch (v.id) { case 'chat': break; }",
            facts, { typizer: true, form: true });
        assert.ok(total(wf[7]) >= 6, 'контейнер work-form не должен ветвиться по id вида (включая switch/includes), ext, .task и чужим DOM-компонентам');
        const chatSpecial = scanCode('$server/$folder/$class/$structure/handlers/pages/form/chat/$handler/class.js',
            "if (this.isOwnCabinetChat && this.supportChannelMode) { this.openSupportPanel(); const p = '$support'; }",
            facts, { typizer: true, form: true });
        assert.ok(total(chatSpecial[7]) >= 4, 'общий form/chat не должен содержать спец-каналы поддержки');
        const expSpecial = scanCode('$server/$folder/lib/explorer/explorer.js',
            "if (el.localName === 'item-consultant') this.openSupportPanel('work-support-panel');",
            facts, { typizer: true, uiLib: true });
        assert.ok(total(expSpecial[7]) >= 3, 'lib/explorer не должен хардкодить модалку поддержки и DOM-ветвления по localName');
    });

    it('8: список с именами узлов дерева и константа-набор шаблонов', () => {
        const r = core('const P = { gigachat: {}, yandex: {}, other: {} }; const MCP_PRESETS = []; const Q = { gigachat: 1 };');
        assert.deepEqual(r[8], { 'sources/x.js': { 'P: gigachat yandex': 1, MCP_PRESETS: 1 } });
    });

    it('9: слова о совместимости', () => {
        assert.equal(total(core('// legacy-путь, оставлен для совместимости\nconst a = 1; /** @deprecated */')[9]), 3);
    });

    it('10: лишние встроенные роли; BOSS и маркеры USERS/GUESTS — нет', () => {
        const r = core("const roles = ['BOSS', 'USER', 'USERS', 'GUESTS', 'CLIENT']; const m = { ADMIN: 1 };");
        assert.deepEqual(r[10], { 'sources/x.js': { CLIENT: 1, ADMIN: 1 } });
    });

    it('11: пути документов — от корня и от /ORGANIZATIONS; запрещённые понятия в живой прозе', () => {
        const text = 'См. `sources/none.js:10-20`, `sources/server/folder.js`, `ai/skills/`, `/X/~/class.js`, `Маслоторг/$organization/x`, `Маслоторг/$base/#system/work.db`.\n```\n`sources/in-code-block.js`\n```';
        assert.deepEqual(docPaths(text).sort(), ['ai/skills', 'sources/none.js', 'sources/server/folder.js', 'Маслоторг/$base', 'Маслоторг/$organization']);
        const r = scanDocs(['docs/architecture.md'], facts, () => text);
        assert.deepEqual(r[11], { 'docs/architecture.md': { 'sources/none.js': 1, 'Маслоторг/$organization': 1 } });
        const prose = scanDocs(['docs/use-cases.md'], facts, () => [
            'Должности в `#security.ROLES` и `$organization`.',
            'Без `#security.ROLES` — допустимо.',
            '`form/builder` удалён.',
            'Если нет `#system/mail.json`, используйте `$server/#secret/email.json`.',
        ].join('\n'));
        assert.deepEqual(prose[11], {
            'docs/use-cases.md': {
                'устаревшее #security.ROLES': 1,
                'устаревший тип $organization': 1,
                'устаревший #secret': 1,
            },
        });
    });

    it('12: ядро не содержит прикладных имён, доменов и портальных понятий', () => {
        const r = core("const s = 'work_hub'; const p = '/PROJECTS/work_hub'; const d = 'https://work.odant.org'; const x = { portalPath: '/', portalRole: true };");
        assert.ok(total(r[12]) >= 4, 'инвариант 12 срабатывает на work_hub, *.odant.org, portalPath/portalRole');
        const clean = core("const x = { label: 'WORK', route: { host: '*', pathPrefix: '/api' } };");
        assert.equal(clean[12], undefined, 'чистое ядро не даёт нарушений 12');
    });

    it('сверка: новое отклонение и устаревшая запись', () => {
        const registered = { 'a.js': { $base: 2, $module: 1 } };
        assert.deepEqual(diff({ 'a.js': { $base: 2, $module: 1 } }, registered), { added: [], stale: [] });
        assert.deepEqual(diff({ 'a.js': { $base: 3, $module: 1 } }, registered).added, ['a.js → $base: 2 → 3']);
        assert.deepEqual(diff({ 'a.js': { $base: 2 } }, registered).stale, ['a.js → $module: 1 → 0']);
        assert.deepEqual(diff({ 'b.js': { $base: 1 } }, {}).added, ['b.js → $base: 0 → 1']);
    });
});
