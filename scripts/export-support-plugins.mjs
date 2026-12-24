#!/usr/bin/env node
/**
 * Сборка переносимых `.zip`-архивов корневых плагинов сервера поддержки (`PLUGINS/<slug>`)
 * в `dist-plugins/`. По умолчанию: landing, licensing, billing, marketplace, support, nodes_registry, tunnel_hub, Seller, Office, Calls;
 * другие прикладные плагины (например, `content-factory`, `tunnel`) — через `--plugins`.
 *
 * Использование:
 *   node scripts/export-support-plugins.mjs
 *   node scripts/export-support-plugins.mjs --out ./dist-plugins --plugins landing,licensing,billing,marketplace,support,nodes_registry,tunnel_hub,Office,Calls
 */
import fs from 'node:fs';
import path from 'node:path';
import {
    packModuleZip,
    scanDirectoryForSecrets,
    readClassObject,
    findMetaDirName,
} from '../sources/modules/marketplace/index.js';

const args = process.argv.slice(2);
const getArg = (flag, fallback) => {
    const idx = args.indexOf(flag);
    return (idx >= 0 && args[idx + 1]) ? args[idx + 1] : fallback;
};

const rootDir = process.cwd();
const outDir = path.resolve(rootDir, getArg('--out', 'dist-plugins'));
const pluginList = String(getArg('--plugins', 'landing,licensing,billing,marketplace,support,nodes_registry,tunnel_hub,Seller,Office,Calls'))
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);

fs.mkdirSync(outDir, { recursive: true });

const results = [];
for (const slug of pluginList) {
    const candidates = [path.join(rootDir, 'PLUGINS', slug)];
    const pluginDir = candidates.find(p => fs.existsSync(p));
    if (!pluginDir) {
        console.error(`[export-support-plugins] Пропуск: папка не найдена (${candidates.join(' | ')})`);
        continue;
    }
    const findings = scanDirectoryForSecrets(pluginDir);
    if (findings.length > 0) {
        console.error(`[export-support-plugins] ОШИБКА: найден возможный секрет в ${slug}:`, findings[0]);
        process.exitCode = 1;
        continue;
    }
    const metaDir = findMetaDirName(pluginDir);
    const clsObj = metaDir ? await readClassObject(path.join(pluginDir, metaDir, 'class.js')) : {};
    const version = String(clsObj?.version ?? '1.0.0');
    const packed = packModuleZip(pluginDir, {
        moduleId: slug,
        version,
        label: clsObj?.label || slug,
        category: clsObj?.category || '',
        summary: clsObj?.description || '',
        folderName: slug,
        official: true,
    });
    const outFile = path.join(outDir, packed.archiveFilename);
    fs.writeFileSync(outFile, packed.zipBuffer);
    results.push({
        slug,
        version,
        file: path.relative(rootDir, outFile).replace(/\\/g, '/'),
        files: packed.fileCount,
        sizeKb: Math.round(packed.sizeBytes / 1024),
        sha256: packed.bundleSha256.slice(0, 16),
    });
}

console.log(JSON.stringify({ ok: !process.exitCode, outDir: path.relative(rootDir, outDir).replace(/\\/g, '/'), exported: results }, null, 2));
