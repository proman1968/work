/**
 * Тесты инструмента dev_graph (граф знаний кода WORK) и его интеграции в контур разработчика.
 */
import '../sources/reactor.js';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { $server } from '../sources/server/server.js';
import { createEnv } from '../sources/modules/agent/index.js';
import { isSystemScopedTool, classifyOutOfScope } from '../sources/modules/agent/scope.js';
import { toolGroupOf, inferInitialGroups } from '../sources/modules/agent/tools/tool-groups.js';
import {
    dev_graph, loadGraphIndex, resetGraphCache,
    runGraphQuery, runGraphExplain, runGraphPath, runGraphHubs, runGraphStats,
} from '../sources/modules/agent/tools/dev/graph.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const ADMIN = 'admin';
const USER = 'DU00000000000001';
let tmp, root, prevCwd, prevWork;

function write(p, data) {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, data, 'utf8');
}

function mkCtx(uid = ADMIN) {
    return {
        entry: {},
        place: null,
        session: { uid },
        host: { mode: 'auto', allowed: new Set() },
        signal: new AbortController().signal,
    };
}

const SAMPLE_GRAPH = {
    directed: true,
    multigraph: false,
    graph: {},
    built_at_commit: 'abc1234',
    nodes: [
        { id: 'n_route', label: 'handlePromptRoute', source_file: 'sources/http-routes.js', source_location: 'L42', community: 1, community_name: 'http' },
        { id: 'n_env', label: 'createEnv', source_file: 'sources/modules/agent/index.js', source_location: 'L503', community: 2, community_name: 'agent' },
        { id: 'n_scope', label: 'classifyOutOfScope', source_file: 'sources/modules/agent/scope.js', source_location: 'L200', community: 2, community_name: 'agent' },
        { id: 'n_sys', label: 'systemAllowed', source_file: 'sources/modules/agent/system.js', source_location: 'L78', community: 2, community_name: 'agent' },
        { id: 'n_audit', label: 'audit', source_file: 'sources/server/access/audit.js', source_location: 'L10', community: 3, community_name: 'security' },
    ],
    links: [
        { source: 'n_route', target: 'n_env', relation: 'calls', source_file: 'sources/http-routes.js', source_location: 'L55' },
        { source: 'n_env', target: 'n_scope', relation: 'imports_from', source_file: 'sources/modules/agent/index.js', source_location: 'L38' },
        { source: 'n_env', target: 'n_sys', relation: 'calls', source_file: 'sources/modules/agent/index.js', source_location: 'L507' },
        { source: 'n_scope', target: 'n_sys', relation: 'imports_from', source_file: 'sources/modules/agent/scope.js', source_location: 'L17' },
        { source: 'n_sys', target: 'n_audit', relation: 'calls', source_file: 'sources/modules/agent/system.js', source_location: 'L95' },
    ],
};

before(async () => {
    prevCwd = process.cwd();
    prevWork = globalThis.WORK;
    const tempRoot = path.join(process.env.TEMP || os.tmpdir(), 'opencode');
    await fsp.mkdir(tempRoot, { recursive: true });
    tmp = await fsp.mkdtemp(path.join(tempRoot, 'dev-graph-'));
    root = path.join(tmp, 'work');
    write(path.join(root, '$server/class.js'), `export default { '#security': { BOSS: ['${ADMIN}'] } }`);
    write(path.join(root, '$server/$folder/class.js'), 'export default {}');
    write(path.join(root, '$server/ai/agents/developer.md'),
        fs.readFileSync(path.join(ROOT, '$server/ai/agents/developer.md'), 'utf-8'));

    process.chdir(root);
    globalThis.WORK = new $server();
    resetGraphCache();
});

after(async () => {
    resetGraphCache();
    globalThis.WORK = prevWork;
    await new Promise(r => setTimeout(r, 150));
    process.chdir(prevCwd);
    try {
        await fsp.rm(tmp, { recursive: true, force: true });
    }
    catch { /* windows lock */ }
});

describe('dev_graph: права, границы и группы инструментов', () => {
    it('входит в группу dev и в ROOT_ONLY_PREFIXES (перенос в /)', async () => {
        assert.equal(toolGroupOf('dev_graph'), 'dev');
        assert.ok(isSystemScopedTool(dev_graph), 'dev_graph должен требовать корень /');
        const move = await classifyOutOfScope(dev_graph, { mode: 'query', q: 'createEnv' }, { contextPath: '/PROJECTS/Demo', session: { uid: ADMIN } });
        assert.equal(move?.targetPath, '/');
        assert.equal(move?.needAdmin, true);

        const groups = inferInitialGroups({ items: [{ type: 'user', content: 'Проверь через dev_graph кто вызывает systemAllowed' }] });
        assert.ok(groups.has('dev'));
    });

    it('отказывает не-администратору и при where != work', async () => {
        await assert.rejects(dev_graph.run({ mode: 'stats' }, mkCtx(USER)), /только администратору/);
        await assert.rejects(dev_graph.run({ mode: 'stats', where: 'sandbox' }, mkCtx(ADMIN)), /только на арене work/);
    });

    it('мягко деградирует при отсутствии graphify-out/graph.json', async () => {
        resetGraphCache();
        const out = await dev_graph.run({ mode: 'query', q: 'createEnv' }, mkCtx(ADMIN));
        assert.match(out, /ещё не собран|grep\/glob/i);
    });

    it('createEnv выдаёт dev_graph в наборе инструментов и субагенту developer', async () => {
        const env = await createEnv({ place: globalThis.WORK, session: { uid: ADMIN }, role: 'BOSS' });
        const allTools = await env.makeTools();
        assert.ok(allTools.some(t => t.name === 'dev_graph'), 'dev_graph есть в makeTools');
        const devDef = env.agents.get('developer');
        assert.ok(devDef, 'субагент developer загружен');
        const devTools = await env.makeTools(devDef, 1, allTools);
        assert.ok(devTools.some(t => t.name === 'dev_graph'), 'dev_graph выдан субагенту developer');
    });
});

describe('dev_graph: режимы query, explain, path, hubs, stats и кэш', () => {
    it('читает graph.json, кэшируется по mtime и выполняет все 5 режимов', async () => {
        write(path.join(root, 'graphify-out', 'graph.json'), JSON.stringify(SAMPLE_GRAPH));
        resetGraphCache();

        const idx1 = loadGraphIndex(root);
        const idx2 = loadGraphIndex(root);
        assert.equal(idx1, idx2, 'повторный loadGraphIndex возвращает закэшированный индекс');
        assert.equal(idx1.nodeCount, 5);
        assert.equal(idx1.edgeCount, 5);

        const qRes = await dev_graph.run({ mode: 'query', q: 'systemAllowed createEnv', depth: 2 }, mkCtx(ADMIN));
        assert.match(qRes, /createEnv/);
        assert.match(qRes, /systemAllowed/);
        assert.match(qRes, /sources\/modules\/agent\/system\.js/);

        const eRes = runGraphExplain(idx1, { node: 'systemAllowed' });
        assert.match(eRes, /Входящие/);
        assert.match(eRes, /createEnv/);
        assert.match(eRes, /Исходящие/);
        assert.match(eRes, /audit/);

        const pRes = runGraphPath(idx1, { from: 'handlePromptRoute', to: 'audit' });
        assert.match(pRes, /Путь \(3 шаг\.\)/);
        assert.match(pRes, /handlePromptRoute/);
        assert.match(pRes, /audit/);

        const hRes = runGraphHubs(idx1, { limit: 3 });
        assert.match(hRes, /Топ-3/);
        assert.match(hRes, /связей:/);

        const sRes = runGraphStats(idx1);
        assert.match(sRes, /5 узлов, 5 связей/);
        assert.match(sRes, /calls: 3/);
    });

    it('отслеживает отставание built_at_commit от git HEAD', async () => {
        execSync('git init -b main', { cwd: root });
        execSync('git config user.email test@work.local', { cwd: root });
        execSync('git config user.name "Test"', { cwd: root });
        execSync('git add $server/class.js', { cwd: root });
        execSync('git commit -m init', { cwd: root });
        const head = execSync('git rev-parse --short HEAD', { cwd: root, encoding: 'utf-8' }).trim();

        write(path.join(root, 'graphify-out', 'graph.json'), JSON.stringify({
            ...SAMPLE_GRAPH,
            built_at_commit: '0000000',
        }));
        resetGraphCache();
        const staleOut = await dev_graph.run({ mode: 'stats' }, mkCtx(ADMIN));
        assert.match(staleOut, /отстаёт от HEAD/);
        assert.match(staleOut, new RegExp(head));

        write(path.join(root, 'graphify-out', 'graph.json'), JSON.stringify({
            ...SAMPLE_GRAPH,
            built_at_commit: head,
        }));
        resetGraphCache();
        const freshOut = await dev_graph.run({ mode: 'stats' }, mkCtx(ADMIN));
        assert.match(freshOut, /\(актуален\)/);
    });
});
