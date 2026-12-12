#!/usr/bin/env node
/**
 * Публикация локальных прикладных плагинов из `PLUGINS/` в Маркетплейс WORK (`https://market.odant.org`)
 * на общих основаниях через стандартный API публикации (с проверкой секретов и единым `.zip`).
 * Хозяйские плагины (`marketplaceHub: true`, `supportHub: true`) автоматически пропускаются.
 *
 * Использование:
 *   node scripts/publish-plugins-to-market.mjs --dry-run
 *   node scripts/publish-plugins-to-market.mjs --hub https://market.odant.org --price 0
 *   node scripts/publish-plugins-to-market.mjs --only content-factory,Telegram
 */
import fs from 'node:fs';
import path from 'node:path';
import {
    DEFAULT_MARKETPLACE_HUB_URL,
    pushModuleToMarketplace,
    packModuleZip,
    scanDirectoryForSecrets,
    findMetaDirName,
    readClassObject,
} from '../sources/modules/marketplace/index.js';

const args = process.argv.slice(2);
const hasFlag = (f) => args.includes(f);
const getArg = (flag, fallback = '') => {
    const idx = args.indexOf(flag);
    return (idx >= 0 && args[idx + 1] && !args[idx + 1].startsWith('--')) ? args[idx + 1] : fallback;
};

const rootDir = process.cwd();
const pluginsDir = path.join(rootDir, 'PLUGINS');
const dryRun = hasFlag('--dry-run');
const hubUrl = getArg('--hub', process.env.WORK_MARKETPLACE_HUB_URL || DEFAULT_MARKETPLACE_HUB_URL);
const onlyRaw = getArg('--only', '');
const onlySet = onlyRaw ? new Set(onlyRaw.split(',').map(s => s.trim()).filter(Boolean)) : null;
const priceArg = getArg('--price', '');
const explicitPrice = priceArg !== '' ? Number(priceArg) : undefined;

const entries = fs.readdirSync(pluginsDir, { withFileTypes: true })
    .filter(e => e.isDirectory() && !e.name.startsWith('$') && !e.name.startsWith('#') && !e.name.startsWith('.'))
    .sort((a, b) => a.name.localeCompare(b.name));

const published = [];
const skipped = [];

for (const ent of entries) {
    if (onlySet && !onlySet.has(ent.name))
        continue;
    const modDir = path.join(pluginsDir, ent.name);
    const metaDir = findMetaDirName(modDir);
    if (!metaDir) {
        skipped.push({ slug: ent.name, reason: 'Нет метапапки класса' });
        continue;
    }
    const clsObj = await readClassObject(path.join(modDir, metaDir, 'class.js'));
    if (clsObj?.marketplaceHub === true || clsObj?.supportHub === true) {
        skipped.push({ slug: ent.name, reason: 'Хозяйский плагин сервера поддержки' });
        continue;
    }
    const findings = scanDirectoryForSecrets(modDir);
    if (findings.length > 0) {
        skipped.push({ slug: ent.name, reason: `Обнаружен возможный секрет: ${findings[0].file}:${findings[0].line}` });
        continue;
    }

    const overrides = {};
    if (explicitPrice !== undefined && Number.isFinite(explicitPrice))
        overrides.price = explicitPrice;

    if (dryRun) {
        const packed = packModuleZip(modDir, {
            moduleId: ent.name,
            version: String(clsObj?.version ?? clsObj?.marketplace?.version ?? '1.0.0'),
            label: clsObj?.label || ent.name,
            category: clsObj?.category || '',
            price: overrides.price ?? clsObj?.marketplace?.price ?? 0,
            folderName: ent.name,
        });
        published.push({
            slug: ent.name,
            label: clsObj?.label || ent.name,
            archiveFilename: packed.archiveFilename,
            files: packed.fileCount,
            sizeKb: Math.round(packed.sizeBytes / 1024),
            dryRun: true,
        });
        continue;
    }

    try {
        const res = await pushModuleToMarketplace({
            moduleDir: modDir,
            relPath: ent.name,
            hubUrl,
            rootDir,
            overrides,
        });
        published.push({
            slug: ent.name,
            moduleId: res?.module?.moduleId || ent.name,
            version: res?.module?.version,
            status: res?.module?.status,
            price: res?.module?.price,
        });
    }
    catch (err) {
        skipped.push({ slug: ent.name, reason: String(err?.message || err) });
    }
}

console.log(JSON.stringify({ ok: true, hubUrl, dryRun, publishedCount: published.length, skippedCount: skipped.length, published, skipped }, null, 2));
