#!/usr/bin/env node
/**
 * Сборка и инкрементальное обновление локального AST-графа кода WORK (`graphify-out/graph.json`).
 *
 *   node scripts/graph-update.mjs             инкрементальное обновление (`graphify update .`)
 *   node scripts/graph-update.mjs --rebuild   полная AST-пересборка (`graphify extract . --code-only --no-viz --force --allow-partial`)
 *   node scripts/graph-update.mjs --hook      установить git post-commit хук (`graphify hook install`)
 *   node scripts/graph-update.mjs --strict    завершать с кодом 1, если `graphify` не установлен
 *
 * Работает только в dev-контуре (опционально): если CLI `graphify` не установлен на сервере,
 * выводит предупреждение и завершается с кодом 0 (если не передан `--strict`), так как
 * `dev_graph` мягко деградирует к `grep`/`glob`/`lsp_*`.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const ROOT = path.resolve(import.meta.dirname, '..');
const args = new Set(process.argv.slice(2));
const rebuild = args.has('--rebuild') || args.has('--build');
const installHook = args.has('--hook') || args.has('--install-hook');
const strict = args.has('--strict');

export function resolveGraphifyBin() {
    const exe = process.platform === 'win32' ? 'graphify.exe' : 'graphify';
    const candidates = [
        path.join(os.homedir(), '.local', 'bin', exe),
        path.join(os.homedir(), 'AppData', 'Roaming', 'Python', 'Scripts', exe),
        '/usr/local/bin/graphify',
        '/opt/homebrew/bin/graphify',
    ];
    for (const c of candidates) {
        if (fs.existsSync(c))
            return c;
    }
    const probe = spawnSync(process.platform === 'win32' ? 'where.exe' : 'which', ['graphify'], {
        encoding: 'utf-8',
        stdio: ['ignore', 'pipe', 'ignore'],
    });
    if (probe.status === 0 && probe.stdout) {
        const first = probe.stdout.split(/\r?\n/).map(s => s.trim()).find(Boolean);
        if (first && fs.existsSync(first))
            return first;
    }
    return null;
}

function runGraphify(bin, cliArgs) {
    return spawnSync(bin, cliArgs, {
        cwd: ROOT,
        stdio: 'inherit',
        env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
    });
}

function main() {
    const bin = resolveGraphifyBin();
    if (!bin) {
        console.warn('[graph-update] CLI `graphify` не найден — обновление графа пропущено (`dev_graph` работает в режиме мягкой деградации).');
        process.exit(strict ? 1 : 0);
    }

    if (installHook) {
        const r = runGraphify(bin, ['hook', 'install']);
        process.exit(r.status ?? 1);
    }

    const graphPath = path.join(ROOT, 'graphify-out', 'graph.json');
    const useRebuild = rebuild || !fs.existsSync(graphPath);
    const cliArgs = useRebuild
        ? ['extract', '.', '--code-only', '--no-viz', '--force', '--allow-partial']
        : ['update', '.', '--no-cluster'];

    console.log(`[graph-update] ${bin} ${cliArgs.join(' ')}`);
    const res = runGraphify(bin, cliArgs);
    if (res.status !== 0 && !useRebuild) {
        console.warn('[graph-update] Инкрементальное обновление не удалось — пробую пересборку AST (`extract --code-only --force --allow-partial`)...');
        const fallback = runGraphify(bin, ['extract', '.', '--code-only', '--no-viz', '--force', '--allow-partial']);
        process.exit(fallback.status ?? 1);
    }
    process.exit(res.status ?? 0);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename);
if (isMain)
    main();
