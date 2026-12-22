/**
 * Разовая миграция legacy `license-server/data` (`store.json`, `authority-key.json`, `mail.json`)
 * в закрытую папку `#system/license-store/` плагина `PLUGINS/licensing`.
 *
 *   node scripts/migrate-license-store.mjs [--from <dir>] [--to <dir>] [--overwrite]
 */
import path from 'node:path';
import { migrateLegacyLicenseStore } from '../PLUGINS/licensing/$plugin/lib/work-db-sync.js';

const rootDir = process.cwd();
const argv = process.argv.slice(2);
const getArg = (name, fallback = '') => {
    const i = argv.indexOf(name);
    if (i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--'))
        return argv[i + 1];
    const eq = argv.find(a => a.startsWith(name + '='));
    return eq ? eq.slice(name.length + 1) : fallback;
};

const legacyDir = path.resolve(rootDir, getArg('--from', 'license-server/data'));
const targetDataDir = path.resolve(rootDir, getArg('--to', 'PLUGINS/licensing/$plugin/#system/license-store'));
const overwrite = argv.includes('--overwrite');

try {
    const report = migrateLegacyLicenseStore({ legacyDir, targetDataDir, overwrite });
    console.log(JSON.stringify(report, null, 2));
}
catch (err) {
    console.error(String(err?.message || err));
    process.exitCode = 1;
}
