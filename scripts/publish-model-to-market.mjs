#!/usr/bin/env node
/**
 * Публикация готовой локальной модели (`$ai` с весами) в Маркетплейс WORK на общих основаниях:
 * стандартный API публикации, проверка секретов, единый `.zip` + потоковая загрузка весов > 8 МБ.
 * Товар встаёт в `/MODELS/<provider>/<folder>` и ставится покупателем одним кликом (веса + обвязка).
 *
 * Использование:
 *   node scripts/publish-model-to-market.mjs --model Silero-TTS-RU --dry-run
 *   node scripts/publish-model-to-market.mjs --model Silero-TTS-RU --hub https://market.odant.org
 *   node scripts/publish-model-to-market.mjs --model Silero-TTS-RU --provider Local
 *
 * Требует привязанного токена владельца (owk1) в `#system` (продавец, напр. license.odant.org).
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
    collectWeightFiles,
} from '../sources/modules/marketplace/index.js';

const args = process.argv.slice(2);
const hasFlag = (f) => args.includes(f);
const getArg = (flag, fallback = '') => {
    const idx = args.indexOf(flag);
    return (idx >= 0 && args[idx + 1] && !args[idx + 1].startsWith('--')) ? args[idx + 1] : fallback;
};

const rootDir = process.cwd();
const modelName = getArg('--model', '');
const provider = getArg('--provider', 'Local');
const dryRun = hasFlag('--dry-run');
const hubUrl = getArg('--hub', process.env.WORK_MARKETPLACE_HUB_URL || DEFAULT_MARKETPLACE_HUB_URL);

if (!modelName) {
    console.error('Укажите модель: --model <ИмяПапки> (например --model Silero-TTS-RU)');
    process.exit(1);
}

const modDir = path.join(rootDir, 'MODELS', provider, modelName);
if (!fs.existsSync(modDir)) {
    console.error(`Папка модели не найдена: ${modDir}`);
    process.exit(1);
}
const metaDir = findMetaDirName(modDir);
if (!metaDir) {
    console.error(`В папке модели нет метапапки типа ($ai): ${modDir}`);
    process.exit(1);
}
const clsObj = await readClassObject(path.join(modDir, metaDir, 'class.js'));
const findings = scanDirectoryForSecrets(modDir);
if (findings.length > 0) {
    console.error(`Публикация заблокирована: возможный секрет ${findings[0].file}:${findings[0].line}`);
    process.exit(1);
}

const relPath = `MODELS/${provider}/${modelName}`;
const weights = collectWeightFiles(modDir);

if (dryRun) {
    const packed = packModuleZip(modDir, {
        kind: 'model',
        provider,
        moduleId: modelName,
        version: String(clsObj?.version ?? clsObj?.marketplace?.version ?? '1.0.0'),
        label: clsObj?.label || modelName,
        category: clsObj?.category || '',
        folderName: modelName,
    });
    console.log(JSON.stringify({
        ok: true, dryRun: true, hubUrl, relPath,
        label: clsObj?.label || modelName,
        archiveFilename: packed.archiveFilename,
        files: packed.fileCount,
        sizeKb: Math.round(packed.sizeBytes / 1024),
        weights: weights.map(w => ({ path: w.path, sizeMb: +(w.size / 1048576).toFixed(1), sha256: w.sha256 })),
    }, null, 2));
    process.exit(0);
}

try {
    const res = await pushModuleToMarketplace({ moduleDir: modDir, relPath, hubUrl, rootDir });
    console.log(JSON.stringify({
        ok: true, hubUrl, relPath,
        moduleId: res?.module?.moduleId || modelName,
        version: res?.module?.version,
        status: res?.module?.status,
        price: res?.module?.price,
        weightsUploaded: weights.length,
    }, null, 2));
}
catch (err) {
    console.error(`Публикация не выполнена: ${String(err?.message || err)}`);
    process.exit(1);
}
