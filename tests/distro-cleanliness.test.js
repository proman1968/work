/**
 * Страж чистоты дистрибутива и резолвинга моделей без захардкоженных локальных контуров.
 */
import '../sources/reactor.js';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { $server } from '../sources/server/server.js';
import { collectDistroEntriesSync } from '../sources/server/class/distro.js';
import { createEnv, DEFAULT_MODEL, findFirstAvailableChatModel } from '../sources/modules/agent/index.js';
import { askAgent } from '../sources/modules/agent/twin-bus.js';
import { closeDataDb } from '../sources/data/db.js';
import { closeIndexDb } from '../sources/host/index-db.js';

const ROOT = path.resolve(import.meta.dirname, '..');

const TEXT_EXT = new Set(['.js', '.mjs', '.ts', '.json', '.md', '.html', '.css', '.py', '.sh', '.bat', '.cmd', '.yml', '.yaml']);

// Служебные файлы, где слово 'odant' (как имя исключаемого каталога провайдера) допустимо по логике фильтрации поставки
const ALLOW_ODANT_PROVIDER_CHECK = new Set([
    'sources/server/class/distro.js',
    'sources/host/auto-updater.js',
    'scripts/check-ignored-code.mjs',
]);

// Файлы, где допустимы исторические или нейтральные упоминания (docs/ прогресс/лицензии), не относящиеся к моделям/стенду
const SKIP_SCAN_PREFIXES = ['docs/', 'tests/', 'node_modules/', '.git/', '.svn/', 'license-server/', 'torus/'];

const INTERNAL_DOC_RE = /^(?:docs\/archive(?:\/|$)|docs\/(?:KP-|ODANT-invest|ODANT-WORK-.*-presentation|WORK-presentation|work-scorecard\.pdf|generate-investor-pdf\.mjs))/i;

const FORBIDDEN_PATTERNS = [
    { id: 'odant-model-path', re: /\/MOD(?:ULES\/Модели|ELS)\/odant(?:\/|$)/i },
    { id: 'odant-models-host', re: /models\.odant\.org/i },
    { id: 'odant-qwen27b', re: /Qwen3\.8\s+27b/i },
    { id: 'leaked-1c-url', re: /s12\.oooblako\.ru|east_bp/i },
    { id: 'leaked-uid', re: /CA4E097FF6C1D387/ },
    { id: 'leaked-fio', re: /Перепелкин/ },
    { id: 'leaked-local-disk', re: /D:\\business/i },
    { id: 'leaked-inn', re: /6234049193/ },
    { id: 'maslotorg-code', re: /\/PROJECTS\/Маслоторг|ООО «Маслоторг»|Маслоторг-Ассистент/ },
];

describe('Страж чистоты дистрибутива (без локальных моделей, UID, реальных баз и тестовых организаций)', () => {
    it('1. $server/class.js и системный ai/config.js не содержат личных UID и зашитых моделей', () => {
        const srvCls = fs.readFileSync(path.join(ROOT, '$server/class.js'), 'utf-8');
        assert.doesNotMatch(srvCls, /#security|BOSS|CA4E097FF6C1D387/, '$server/class.js чист от #security.BOSS');

        const aiCfg = fs.readFileSync(path.join(ROOT, '$server/$folder/$class/ai/config.js'), 'utf-8');
        assert.doesNotMatch(aiCfg, /\bmodel\s*:|\bttsModel\s*:|\bsttModel\s*:/, 'базовый ai/config.js не зашивает конкретные модели');

        assert.equal(DEFAULT_MODEL, '', 'DEFAULT_MODEL в ядре агента пуст');
        assert.equal(fs.existsSync(path.join(ROOT, 'root')), false, 'в корне репозитория нет мусорной папки root/');
    });

    it('2. Состав collectDistroEntriesSync (функциональный клон) не содержит запрещённых путей и утечек', () => {
        const entries = collectDistroEntriesSync(ROOT, { includeModels: false, includeNodeModules: false, includeVenv: false });
        assert.ok(entries.length > 50);

        const findings = [];
        for (const e of entries) {
            const rel = e.relPath.replace(/\\/g, '/');
            assert.equal(/^MODELS\/odant(\/|$)/i.test(rel), false, 'odant-провайдер исключён: ' + rel);
            assert.equal(/^MODELS\/(GigaChat|Yandex|T-Bank|MTS-AI)(\/|$)/i.test(rel), false, 'предустановленный облачный провайдер исключён: ' + rel);
            assert.equal(/^MODELS\/(?!\$domain\/|Local\/\$provider\/)/i.test(rel), false, 'в /MODELS/ поставки допустимы только $domain и Local/$provider: ' + rel);
            assert.equal(/^root(\/|$)/i.test(rel), false, 'root/ исключён: ' + rel);
            assert.equal(/^scripts\/(import-.*\.mjs|agent-run\.mjs|dump-svn-chat\.mjs|extract-chat-day\.mjs|restore-chat\.mjs)$/i.test(rel), false, 'служебный скрипт исключён: ' + rel);
            assert.equal(INTERNAL_DOC_RE.test(rel), false, 'внутренний документ исключён: ' + rel);

            if (SKIP_SCAN_PREFIXES.some(p => rel.startsWith(p)))
                continue;
            const ext = path.extname(rel).toLowerCase();
            if (!TEXT_EXT.has(ext))
                continue;

            const text = fs.readFileSync(e.fullPath, 'utf-8');
            for (const { id, re } of FORBIDDEN_PATTERNS) {
                if (id === 'odant-model-path' && ALLOW_ODANT_PROVIDER_CHECK.has(rel))
                    continue;
                // В примерах ui-метаданных ($structure/ai/AGENT.md, messenger-settings.js) не допускаем /PROJECTS/Маслоторг и т.п.
                if (re.test(text))
                    findings.push(`${rel} [${id}]`);
            }
        }
        assert.deepEqual(findings, [], 'в поставляемых файлах distro найдены утечки: ' + findings.join(', '));
        const entryPaths = new Set(entries.map(e => e.relPath.replace(/\\/g, '/')));
        assert.ok(entryPaths.has('docs/architecture.md'), 'канон docs/architecture.md остаётся в distro');
        assert.ok(entryPaths.has('docs/use-cases.md'), 'справочник docs/use-cases.md остаётся в distro');
    });

    it('3. Состав npm pack --dry-run --json не содержит исключённых путей и утечек', () => {
        const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
        const res = spawnSync(npmCmd, ['pack', '--dry-run', '--json'], {
            cwd: ROOT,
            encoding: 'utf-8',
            shell: process.platform === 'win32',
            maxBuffer: 32 * 1024 * 1024,
        });
        assert.equal(res.status, 0, 'npm pack --dry-run должен завершиться успешно: ' + (res.stderr || ''));
        const packJson = JSON.parse(res.stdout);
        const packedFiles = (packJson[0]?.files || []).map(f => String(f.path || '').replace(/\\/g, '/'));
        assert.ok(packedFiles.length > 50);

        const findings = [];
        for (const rel of packedFiles) {
            assert.equal(/^MODELS\/odant(\/|$)/i.test(rel), false, 'odant не должен попадать в npm pack: ' + rel);
            assert.equal(/^MODELS\/(GigaChat|Yandex|T-Bank|MTS-AI)(\/|$)/i.test(rel), false, 'облачный провайдер не должен попадать в npm pack: ' + rel);
            assert.equal(/^MODELS\/(?!\$domain\/|Local\/\$provider\/)/i.test(rel), false, 'в npm pack /MODELS/ допустимы только $domain и Local/$provider: ' + rel);
            assert.equal(/^root(\/|$)/i.test(rel), false, 'root не должен попадать в npm pack: ' + rel);
            assert.equal(/^ORGANIZATIONS(\/|$)/i.test(rel), false, 'ORGANIZATIONS не должен попадать в npm pack: ' + rel);
            assert.equal(/^scripts\/(import-.*\.mjs|agent-run\.mjs|dump-svn-chat\.mjs|extract-chat-day\.mjs|restore-chat\.mjs)$/i.test(rel), false, 'внутренний скрипт не должен попадать в npm pack: ' + rel);
            assert.equal(INTERNAL_DOC_RE.test(rel), false, 'внутренний документ не должен попадать в npm pack: ' + rel);

            if (SKIP_SCAN_PREFIXES.some(p => rel.startsWith(p)))
                continue;
            const ext = path.extname(rel).toLowerCase();
            if (!TEXT_EXT.has(ext))
                continue;

            const abs = path.join(ROOT, rel);
            if (!fs.existsSync(abs))
                continue;
            const text = fs.readFileSync(abs, 'utf-8');
            for (const { id, re } of FORBIDDEN_PATTERNS) {
                if (id === 'odant-model-path' && ALLOW_ODANT_PROVIDER_CHECK.has(rel))
                    continue;
                if (re.test(text))
                    findings.push(`${rel} [${id}]`);
            }
        }
        assert.deepEqual(findings, [], 'в npm-пакете найдены утечки: ' + findings.join(', '));
        const packedSet = new Set(packedFiles);
        assert.ok(packedSet.has('docs/architecture.md'), 'канон docs/architecture.md остаётся в npm pack');
        assert.ok(packedSet.has('docs/use-cases.md'), 'справочник docs/use-cases.md остаётся в npm pack');
    });
});

describe('Резолвинг моделей без зашитого провайдера (чистый стенд с Local и ненастроенными облаками)', () => {
    let tmp, prevCwd, prevWork, prevDev;
    const BOSS = 'U_CLEAN_BOSS';

    const tmpDirs = [];

    function makeTree(withLocal = true, brokenConfig = false) {
        process.chdir(prevCwd);
        tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'work-clean-models-'));
        tmpDirs.push(tmp);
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
            '$server/$folder/$class/$structure/$project',
            '$server/$folder/$class/$plugin', '$server/$folder/$class/$plugin',
            '$server/$folder/$class/$ai',
        ]) {
            const src = path.join(ROOT, p, 'class.js');
            w(p + '/class.js', fs.existsSync(src) ? fs.readFileSync(src, 'utf-8') : 'export default {}');
        }
        copy('$server/$folder/$class/ai/AGENT.md');
        copy('$server/$folder/$class/ai/config.js');
        copy('$server/$folder/$class/$structure/ai/AGENT.md');
        w(`USERS/${BOSS}/$user/class.js`, `export default { label: 'Босс' }`);

        // Модели: неактивный GigaChat (нет ключа) и, опционально, активная Local модель
        w('MODULES/$domain/class.js', `export default { label: 'Модули' }`);
        w('MODELS/$domain/class.js', `export default { label: 'Модели' }`);
        w('MODELS/GigaChat/$provider/class.js', `export default { label: 'GigaChat', protocol: 'gigachat', token: 'secret:gigachat.json' }`);
        w('MODELS/GigaChat/GigaChat 2 Lite/$ai/class.js', `export default {
            label: 'GigaChat 2 Lite',
            capabilities: ['chat', 'stream'],
            aiActive: false,
            async *streamChat() { yield 'giga'; },
        }`);
        if (withLocal) {
            w('MODELS/Local/$provider/class.js', `export default { label: 'Local', protocol: 'local' }`);
            w('MODELS/Local/Qwen3.8-Flash-Next/$ai/class.js', `export default {
                label: 'Qwen3.8-Flash-Next',
                capabilities: ['chat', 'stream', 'functions'],
                protocol: 'halogen',
                aiActive: true,
                async *streamChat() { yield 'ответ от локальной модели'; },
            }`);
        }

        // Модуль 1С без собственного ai/config.js и без model в AGENT.md
        w('MODULES/Коннекторы/$domain/class.js', `export default { label: 'Коннекторы' }`);
        w('PLUGINS/1C/$plugin/class.js', `export default { label: '1С', enabled: true }`);
        w('PLUGINS/1C/$plugin/ai/AGENT.md', `---\nname: 1c-expert\ndescription: Эксперт 1С\n---\nТы эксперт 1С.`);
        w('PLUGINS/1C/$plugin/ai/mcp.json', JSON.stringify({ mcpServers: {} }));

        w('PROJECTS/$domain/class.js', `export default { label: 'Проекты' }`);
        w('PROJECTS/ClientOrg/$project/class.js', `export default { label: 'Клиент', '#security': { BOSS: ['${BOSS}'] } }`);
        if (brokenConfig) {
            w('PROJECTS/ClientOrg/$project/ai/config.js', `export default { model: '/MODELS/nonexistent/Ghost' }`);
        }

        process.chdir(tmp);
        process.env.WORK_DEV = '1';
        globalThis.WORK = new $server();
        return globalThis.WORK.init;
    }

    before(async () => {
        prevCwd = process.cwd();
        prevWork = globalThis.WORK;
        prevDev = process.env.WORK_DEV;
    });

    after(async () => {
        await Promise.resolve(closeDataDb()).catch(() => {});
        await Promise.resolve(closeIndexDb()).catch(() => {});
        process.chdir(prevCwd);
        globalThis.WORK = prevWork;
        if (prevDev === undefined)
            delete process.env.WORK_DEV;
        else
            process.env.WORK_DEV = prevDev;
        for (const d of tmpDirs)
            fs.rmSync(d, { recursive: true, force: true });
    });

    it('на чистом стенде с Local моделью и неактивным GigaChat автоподбор выбирает активную Local-модель', async () => {
        await makeTree(true, false);
        const picked = await findFirstAvailableChatModel();
        assert.equal(picked, '/MODELS/Local/Qwen3.8-Flash-Next');

        const org = await WORK.get_item('/PROJECTS/ClientOrg');
        const env = await createEnv({ place: org, session: { uid: BOSS } });
        assert.equal(await env.defaultModel(), '/MODELS/Local/Qwen3.8-Flash-Next');
        const llm = await env.resolveLlm('');
        assert.equal(llm.name, '/MODELS/Local/Qwen3.8-Flash-Next');
    });

    it('askAgent к эксперту 1С без своей модели наследует callerModel (а без него — автоподбор), никогда не odant', async () => {
        await makeTree(true, false);
        const askRes = await askAgent({
            fromPath: '/PROJECTS/ClientOrg',
            targetPath: '/PLUGINS/1C',
            question: 'Какие справочники 1С доступны?',
            mode: 'ask',
            session: { uid: BOSS },
            callerModel: '/MODELS/Local/Qwen3.8-Flash-Next',
            runner: async ({ place, session }) => {
                const targetEnv = await createEnv({ place, session });
                const llm = await targetEnv.resolveLlm(targetEnv.agentMeta?.model || targetEnv.config?.model || session.callerModel || '');
                return { status: 'done', content: 'model=' + llm.name };
            },
        });
        assert.equal(askRes.ok, true);
        assert.equal(askRes.answer, 'model=/MODELS/Local/Qwen3.8-Flash-Next');

        // Полный путь без runner: askAgent сам резолвит LLM для эксперта 1С
        const realAsk = await askAgent({
            fromPath: '/PROJECTS/ClientOrg',
            targetPath: '/PLUGINS/1C',
            question: 'Проверь работу без runner',
            mode: 'ask',
            session: { uid: BOSS },
            callerModel: '/MODELS/Local/Qwen3.8-Flash-Next',
        });
        assert.equal(realAsk.ok, true);
        assert.match(realAsk.answer, /ответ от локальной модели/);
    });

    it('при отсутствии активных моделей (только ненастроенный GigaChat) падает с понятной ошибкой, без отката в odant', async () => {
        await makeTree(false, false);
        const picked = await findFirstAvailableChatModel();
        assert.equal(picked, '');

        const org = await WORK.get_item('/PROJECTS/ClientOrg');
        const env = await createEnv({ place: org, session: { uid: BOSS } });
        assert.equal(await env.defaultModel(), '');
        await assert.rejects(() => env.resolveLlm(''), /нет доступной чат-модели/);
    });

    it('явная битая настройка model в ai/config.js узла не маскируется автоподбором, а честно репортит ошибку', async () => {
        await makeTree(true, true);
        const org = await WORK.get_item('/PROJECTS/ClientOrg');
        const env = await createEnv({ place: org, session: { uid: BOSS } });
        await assert.rejects(() => env.resolveLlm(''), /Ghost/);
    });
});
