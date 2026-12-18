/**
 * Сборка архива проекта WORK HUB (`work_hub.$project`) для переноса на сервер license.odant.org.
 * Формат — `work-class-archive` (манифест `.work-class-archive.json`, type `$project`).
 * Секреты, базы и служебные папки `#system/` в архив не попадают.
 */
import fs from 'node:fs';
import path from 'node:path';
import AdmZip from 'adm-zip';

const root = process.cwd();
const projectDir = path.join(root, 'PROJECTS', 'work_hub');
const outDir = path.join(root, 'dist-plugins');
const outFile = path.join(outDir, 'work_hub.$project');

const EXCLUDED_DIRS = new Set([
    '#system', '#secret', '#weights', '#datasets', '#adapters', '#downloads', '#cache', '#runtime', '#tmp',
    'node_modules', '.git', '.svn', '.RAG', 'logs', 'history',
]);
const EXCLUDED_FILES = /(\.db(-wal|-shm|-journal)?$|\.env(\.|$)|^node-key\.json$|^license.*\.json$|^server\.json$|^run\.pid$|^work\.stopped$)/i;

if (!fs.existsSync(projectDir))
    throw new Error(`Проект WORK HUB не найден: ${projectDir}`);

const zip = new AdmZip();
let fileCount = 0;
const walk = (dir, relPrefix = '') => {
    const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const ent of entries) {
        const rel = relPrefix ? `${relPrefix}/${ent.name}` : ent.name;
        const abs = path.join(dir, ent.name);
        if (ent.isDirectory()) {
            if (EXCLUDED_DIRS.has(ent.name))
                continue;
            walk(abs, rel);
            continue;
        }
        if (!ent.isFile())
            continue;
        if (EXCLUDED_FILES.test(ent.name))
            continue;
        zip.addFile(rel, fs.readFileSync(abs));
        fileCount += 1;
    }
};
walk(projectDir);

const manifest = {
    format: 'work-class-archive',
    version: 1,
    type: '$project',
    id: 'work_hub',
    label: 'WORK HUB',
    classVersion: '',
    exportedAt: new Date().toISOString(),
    layers: { code: true, children: true, data: false, secrets: false, memoryLogs: false },
};
zip.addFile('.work-class-archive.json', Buffer.from(JSON.stringify(manifest, null, 2), 'utf-8'));

fs.mkdirSync(outDir, { recursive: true });
const buf = zip.toBuffer();
fs.writeFileSync(outFile, buf);
console.log(JSON.stringify({ ok: true, outFile, bytes: buf.length, files: fileCount, manifest }, null, 2));
