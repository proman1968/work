#!/usr/bin/env node
/**
 * A/B-замер (offline-бенчмарк) 5 контрольных задач саморазработки WORK:
 * сравнивает выдачу `dev_graph` поверх `graphify-out/graph.json` и прямой поиск
 * (`grep`-сканирование ключевых слов по репозиторию) по:
 *   1. Покрытию эталонных файлов задачи (recall %);
 *   2. Объёму контекста (символы / оценка токенов);
 *   3. Затраченному времени (мс).
 *
 * Запуск: node scripts/graph-benchmark.mjs [--json]
 */
import fs from 'node:fs';
import path from 'node:path';
import {
    loadGraphIndex, runGraphQuery, runGraphExplain, runGraphPath,
} from '../sources/modules/agent/tools/dev/graph.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const asJson = process.argv.includes('--json');

export const BENCH_TASKS = [
    {
        id: '1-root-scope-flow',
        title: 'Сквозная трассировка: права и ограничения ROOT_ONLY-инструментов в ядре агента',
        graphCalls: [
            () => runGraphQuery(INDEX, { q: 'isSystemScopedTool classifyOutOfScope systemAllowed', depth: 2, limit: 20 }),
            () => runGraphPath(INDEX, { from: 'createEnv', to: 'classifyOutOfScope', depth: 5 }),
        ],
        grepTerms: ['isSystemScopedTool', 'classifyOutOfScope', 'systemAllowed'],
        expectedFiles: [
            'sources/modules/agent/index.js',
            'sources/modules/agent/scope.js',
            'sources/modules/agent/system.js',
        ],
    },
    {
        id: '2-blast-radius',
        title: 'Blast radius: последствия изменения collectActiveGroups (tool-groups.js) и indexPath (rag/indexer.js)',
        graphCalls: [
            () => runGraphExplain(INDEX, { node: 'collectActiveGroups', limit: 25 }),
            () => runGraphExplain(INDEX, { node: 'indexPath', limit: 25 }),
        ],
        grepTerms: ['collectActiveGroups', 'indexPath'],
        expectedFiles: [
            'sources/modules/agent/tools/tool-groups.js',
            'sources/modules/agent/loop.js',
            'sources/modules/rag/indexer.js',
            'tests/xls-and-scope.test.js',
        ],
    },
    {
        id: '3-form-subview-meta',
        title: 'Стык ядра и UI: подключение суб-представлений work-form и чтение allowSave/detailView',
        graphCalls: [
            () => runGraphQuery(INDEX, { q: 'work-form allowSave detailView allowConsultant $handler', depth: 2, limit: 20 }),
            () => runGraphQuery(INDEX, { q: 'handlers/pages/form/$handler/class.js', depth: 2, limit: 15 }),
        ],
        grepTerms: ['allowSave', 'detailView', 'allowConsultant'],
        expectedFiles: [
            '$server/$folder/handlers/pages/form/$handler/class.js',
        ],
    },
    {
        id: '4-rag-to-search-bug',
        title: 'Поиск причины бага на стыке RAG-индексатора и инструмента search агента',
        graphCalls: [
            () => runGraphQuery(INDEX, { q: 'excludeRoots excludeNames search rag', depth: 2, limit: 20 }),
            () => runGraphPath(INDEX, { from: 'sources/modules/rag/search.js', to: 'sources/modules/agent/tools/work/data.js', depth: 5 }),
        ],
        grepTerms: ['excludeRoots', 'excludeNames'],
        expectedFiles: [
            'sources/modules/rag/config.js',
            'sources/modules/rag/search.js',
            'sources/modules/agent/tools/work/data.js',
        ],
    },
    {
        id: '5-targeted-anti-case',
        title: 'Анти-кейс (точечная правка taint.js): проверка, что узел находится напрямую, но grep/read достаточно',
        graphCalls: [
            () => runGraphExplain(INDEX, { node: 'taintSources', limit: 15 }),
        ],
        grepTerms: ['taintSources'],
        expectedFiles: [
            'sources/modules/agent/taint.js',
        ],
    },
];

let INDEX = null;

function walkCodeFiles(dir, out = []) {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        if (ent.name === 'node_modules' || ent.name === '.git' || ent.name === 'graphify-out' || ent.name.startsWith('#'))
            continue;
        const p = path.join(dir, ent.name);
        if (ent.isDirectory())
            walkCodeFiles(p, out);
        else if (/\.(js|mjs|ts)$/i.test(ent.name) && !/\.min\.js$/i.test(ent.name))
            out.push(p);
    }
    return out;
}

function naiveGrepBaseline(files, terms) {
    const hits = new Map(); // rel -> lines[]
    let totalBytes = 0;
    for (const abs of files) {
        const rel = path.relative(ROOT, abs).replace(/\\/g, '/');
        if (rel.startsWith('oda/components/editors/code-editor/src/') || rel.startsWith('oda/components/editors/markdown/'))
            continue;
        let text;
        try { text = fs.readFileSync(abs, 'utf-8'); } catch { continue; }
        const lines = text.split(/\r?\n/);
        for (let i = 0; i < lines.length; i++) {
            const line = lines[i];
            if (terms.some(t => line.includes(t))) {
                const entry = `${rel}:${i + 1}: ${line.trim().slice(0, 140)}`;
                totalBytes += entry.length + 1;
                if (!hits.has(rel))
                    hits.set(rel, []);
                hits.get(rel).push(entry);
            }
        }
    }
    return { files: [...hits.keys()], bytes: totalBytes, matches: [...hits.values()].reduce((s, a) => s + a.length, 0) };
}

function main() {
    INDEX = loadGraphIndex(ROOT);
    if (!INDEX) {
        console.error('graphify-out/graph.json не найден. Сначала выполните `npm run graph:build`.');
        process.exit(1);
    }
    const allFiles = walkCodeFiles(ROOT);
    const results = [];

    for (const task of BENCH_TASKS) {
        const t0 = performance.now();
        const outputs = task.graphCalls.map(fn => fn());
        const graphMs = +(performance.now() - t0).toFixed(2);
        const graphText = outputs.join('\n\n');
        const graphTokens = Math.ceil(graphText.length / 4);
        const graphFound = task.expectedFiles.filter(f => graphText.includes(f));

        const t1 = performance.now();
        const grepRes = naiveGrepBaseline(allFiles, task.grepTerms);
        const grepMs = +(performance.now() - t1).toFixed(2);
        const grepTokens = Math.ceil(grepRes.bytes / 4);
        const grepFound = task.expectedFiles.filter(f => grepRes.files.includes(f));

        results.push({
            id: task.id,
            title: task.title,
            graph: {
                ms: graphMs,
                tokens: graphTokens,
                recall: `${graphFound.length}/${task.expectedFiles.length}`,
                missed: task.expectedFiles.filter(f => !graphFound.includes(f)),
            },
            grep: {
                ms: grepMs,
                tokens: grepTokens,
                matches: grepRes.matches,
                files: grepRes.files.length,
                recall: `${grepFound.length}/${task.expectedFiles.length}`,
            },
        });
    }

    if (asJson) {
        console.log(JSON.stringify({ nodes: INDEX.nodeCount, edges: INDEX.edgeCount, results }, null, 2));
        return;
    }

    console.log(`Бенчмарк dev_graph (${INDEX.nodeCount} узлов, ${INDEX.edgeCount} связей) vs naive grep (${allFiles.length} файлов):`);
    console.log('');
    for (const r of results) {
        console.log(`[${r.id}] ${r.title}`);
        console.log(`  dev_graph : recall ${r.graph.recall}, ~${r.graph.tokens} tok, ${r.graph.ms} ms` + (r.graph.missed.length ? ` (нет: ${r.graph.missed.join(', ')})` : ''));
        console.log(`  naive grep: recall ${r.grep.recall}, ~${r.grep.tokens} tok (${r.grep.matches} строк в ${r.grep.files} файлах), ${r.grep.ms} ms`);
    }
}

main();
