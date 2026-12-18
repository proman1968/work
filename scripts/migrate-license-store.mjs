#!/usr/bin/env node
/**
 * Одноразовая миграция боевого хранилища legacy `license-server` (`store.json`, `authority-key.json`, `mail.json`)
 * в закрытую папку `#system/license-store/` плагина `PROJECTS/work_hub/licensing`.
 *
 * Использование:
 *   node scripts/migrate-license-store.mjs --from ./license-server/data
 *   node scripts/migrate-license-store.mjs --from /var/lib/work-license --overwrite
 */
import path from 'node:path';
import { migrateLegacyLicenseStore } from '../PROJECTS/work_hub/licensing/$plugin/lib/work-db-sync.js';

const args = process.argv.slice(2);
const hasFlag = (f) => args.includes(f);
const getArg = (flag, fallback) => {
    const idx = args.indexOf(flag);
    return (idx >= 0 && args[idx + 1] && !args[idx + 1].startsWith('--')) ? args[idx + 1] : fallback;
};

const rootDir = process.cwd();
const legacyDir = path.resolve(rootDir, getArg('--from', 'license-server/data'));
const targetDataDir = path.resolve(rootDir, getArg('--to', 'PROJECTS/work_hub/licensing/$plugin/#system/license-store'));
const overwrite = hasFlag('--overwrite');

const report = migrateLegacyLicenseStore({ legacyDir, targetDataDir, overwrite });
console.log(JSON.stringify({ ...report, legacyDir, targetDataDir }, null, 2));
