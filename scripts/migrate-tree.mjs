/**
 * CLI-обёртка для ручного запуска миграции дерева WORK под архитектуру v1.0.93+:
 *   node scripts/migrate-tree.mjs [--dry-run] [--root <dir>]
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    MODULE_GROUP_MAP,
    STANDARD_GROUPS,
    rewriteWorkPaths,
    migrateSqliteDb,
    migrateTreeSync as migrateTree,
} from '../sources/host/tree-migration.js';

export { MODULE_GROUP_MAP, STANDARD_GROUPS, rewriteWorkPaths, migrateSqliteDb, migrateTree };

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
    const args = process.argv.slice(2);
    const dryRun = args.includes('--dry-run');
    const rootIdx = args.indexOf('--root');
    const rootDir = rootIdx >= 0 && args[rootIdx + 1] ? args[rootIdx + 1] : process.cwd();
    const rep = migrateTree(rootDir, { dryRun });
    console.log(JSON.stringify(rep, null, 2));
}
