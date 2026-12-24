/**
 * Универсальный экспорт и обновление (`export` / `update` / `create_from_archive`) для любого `$class`.
 *
 * Формат архива: `.zip` с манифестом `.work-class-archive.json` (format: 'work-class-archive', version: 1).
 * Имя файла по умолчанию: `<type>-<name>.zip` (например `$plugin-1c-connector.zip`).
 *
 * Безопасность:
 *  - Доступно только реальному боссу (`#security.BOSS` ближайшего `$structure` и вышестоящих структур до `/`, без заместителей).
 *  - Секреты (`#secret/`) при экспорте перешифровываются паролем пользователя (AES-256-GCM + scrypt), при импорте —
 *    перешифровываются локальным `secret-box` целевого сервера.
 *  - Архивы с исполняемым кодом (`handlers/`) на узлах ниже `/` может импортировать только реальный босс корня `/`.
 */
import * as fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import AdmZip from 'adm-zip';
import { safeNodeName } from '../safe-node-name.js';
import { isUpload } from '../upload-mark.js';
import { assertZipSafe, isZip } from '../zip-guard.js';
import { checkpointBaseDb, closeBaseDb } from '../../data/db.js';
import { dataStore, markClassesDirty, resolveBasePath } from '../../data/api.js';
import * as WORKPLACES from '../access/workplaces.js';
import { isSealed, seal, open } from '../../host/secret-box.js';
import { isModuleType } from './module-status.js';
import { isPluginTypeName } from './plugin-layers.js';
import { inspectTopLevelClassScript, setTopLevelPluginDisabled, stripTopLevelPluginDisable } from './scaffold.js';

export const CLASS_ARCHIVE_MANIFEST = '.work-class-archive.json';
export const SECRETS_ENC_FILE = '.work-secrets.enc';
export const DATA_SLICE_FILE = '.work-data-slice.json';
const BASE_ARCHIVE_MANIFEST = '.work-base-archive.json';

const ARCHIVE_ZIP_LIMITS = {
    entries: 50_000,
    entryBytes: 512 * 1024 * 1024,
    totalBytes: 1536 * 1024 * 1024,
    ratio: 500,
};

const SKIP_SYSTEM_FILES = new Set([
    'work.db-wal', 'work.db-shm', 'work.db-journal',
    CLASS_ARCHIVE_MANIFEST, BASE_ARCHIVE_MANIFEST, SECRETS_ENC_FILE, DATA_SLICE_FILE,
]);

const HOST_BOUND_SYSTEM_FILES = new Set([
    'node-key.json', 'vapid_keys.json', 'license.json', 'owner-token.json',
    'server.json', 'run.pid', 'watchdog.pid', 'work.stopped', 'restart-request.json',
    'package-manifest.json', 'auto-update.json', 'push_subscriptions.json',
    'telegram-poll-state.json', 'support-tickets.json',
]);

const HOST_BOUND_SYSTEM_DIRS = new Set(['updates', 'lan', 'certs', 'support-desk', 'marketplace']);

function isHostBoundSystemEntry(name) {
    if (!name) return true;
    if (HOST_BOUND_SYSTEM_FILES.has(name) || HOST_BOUND_SYSTEM_DIRS.has(name))
        return true;
    if (/\.lic\.json$/i.test(name) || /^license-.*\.json$/i.test(name) || /\.tmp$/i.test(name))
        return true;
    return false;
}

/**
 * Удалить опустевшие после синхронизации кода каталоги (например осиротевшие `$handler/`),
 * не заходя в системные, данные и логовые директории и не выходя за пределы узла.
 */
function pruneEmptyCodeDirs(startDir, stopDir) {
    const root = path.resolve(stopDir);
    let cur = path.resolve(startDir);
    const protectedNames = new Set(['logs', 'history', 'DATA', 'INDEX', 'node_modules', '.git', '.svn', '.RAG']);
    while (cur !== root && cur.startsWith(root + path.sep)) {
        const name = path.basename(cur);
        if (!name || name.startsWith('#') || name.startsWith('.') || protectedNames.has(name))
            break;
        let entries;
        try { entries = fs.readdirSync(cur); } catch { break; }
        if (entries.length)
            break;
        try { fs.rmdirSync(cur); } catch { break; }
        cur = path.dirname(cur);
    }
}

function cleanStr(v) {
    return typeof v === 'string' ? v.trim() : '';
}

function parsePost(params = {}) {
    let post = params.post ?? params.body ?? params.data;
    if (typeof post === 'string' && post.trim()) {
        try { post = JSON.parse(post); } catch { /* ignore */ }
    }
    return (post && typeof post === 'object' && !Array.isArray(post)) ? { ...params, ...post } : params;
}

function parseBool(v, def = false) {
    if (v === undefined || v === null || v === '')
        return def;
    if (typeof v === 'boolean')
        return v;
    const s = String(v).trim().toLowerCase();
    if (s === 'true' || s === '1' || s === 'yes')
        return true;
    if (s === 'false' || s === '0' || s === 'no')
        return false;
    return def;
}

/**
 * Проверка реального босса узла (USER ближайшего `$structure` и выше до `/`, БЕЗ заместителей).
 */
export async function assertRealBoss(item, params = {}) {
    if (item._isSysSession?.(params))
        return true;
    const uid = item.constructor.resolveUid(params);
    if (!uid || params?.session?.principal?.kind === 'node')
        throw new Error('Доступ запрещён: требуется реальный владелец (USER)');
    const subject = WORKPLACES.buildSubject(uid, params);
    for (let cur = item; cur; cur = cur.$parent) {
        await cur.init?.catch?.(() => {});
        if (cur._isStructNodeSync?.()) {
            const m = await cur._matchesStructureDirect?.(subject, { includeDelegate: false });
            if (m?.matched)
                return true;
        }
    }
    if (globalThis.WORK && globalThis.WORK !== item) {
        const wm = await globalThis.WORK._matchesStructureDirect?.(subject, { includeDelegate: false });
        if (wm?.matched)
            return true;
    }
    throw new Error('Доступ запрещён: операция доступна только боссу (USER структуры, без замещения)');
}

export async function isRealRootBoss(item, params = {}) {
    if (item._isSysSession?.(params))
        return true;
    const uid = item.constructor.resolveUid(params);
    if (!uid || params?.session?.principal?.kind === 'node')
        return false;
    const subject = WORKPLACES.buildSubject(uid, params);
    const wm = await globalThis.WORK?._matchesStructureDirect?.(subject, { includeDelegate: false });
    return Boolean(wm?.matched);
}

/** Шифрование JSON-словаря секретов паролем (AES-256-GCM + scrypt). */
function encryptSecretsWithPassword(secretsMap, password) {
    const salt = crypto.randomBytes(16);
    const key = crypto.scryptSync(String(password), salt, 32);
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const plain = Buffer.from(JSON.stringify(secretsMap), 'utf-8');
    const enc = Buffer.concat([cipher.update(plain), cipher.final()]);
    const tag = cipher.getAuthTag();
    return JSON.stringify({
        v: 1,
        kdf: 'scrypt',
        alg: 'aes-256-gcm',
        salt: salt.toString('base64'),
        iv: iv.toString('base64'),
        tag: tag.toString('base64'),
        data: enc.toString('base64'),
    });
}

function decryptSecretsWithPassword(rawJson, password) {
    let env;
    try {
        env = JSON.parse(String(rawJson));
    }
    catch {
        throw new Error('Повреждён контейнер секретов в архиве');
    }
    if (!env || env.v !== 1 || !env.salt || !env.iv || !env.tag || !env.data)
        throw new Error('Неподдерживаемый формат контейнера секретов');
    const key = crypto.scryptSync(String(password), Buffer.from(env.salt, 'base64'), 32);
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(env.iv, 'base64'));
    decipher.setAuthTag(Buffer.from(env.tag, 'base64'));
    try {
        const plain = Buffer.concat([
            decipher.update(Buffer.from(env.data, 'base64')),
            decipher.final(),
        ]);
        return JSON.parse(plain.toString('utf-8'));
    }
    catch {
        throw new Error('Неверный пароль для расшифровки секретов архива');
    }
}

/** Собрать файлы узла с разбиением по слоям. */
function collectNodeFiles(rootDir, { includeChildren, includeMemoryLogs, includeSystemDb }) {
    const codeFiles = [];
    const secretFiles = [];
    const otherFiles = [];

    const walk = (relDir, isRootMeta = false) => {
        const absDir = relDir ? path.join(rootDir, relDir) : rootDir;
        if (!fs.existsSync(absDir))
            return;
        for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
            const name = entry.name;
            if (SKIP_SYSTEM_FILES.has(name))
                continue;
            const rel = relDir ? `${relDir}/${name}` : name;
            const full = path.join(absDir, name);

            if (entry.isDirectory()) {
                if (name === 'node_modules' || name === '.git' || name === '.svn' || name === '.RAG')
                    continue;
                if (name === '#secret' || name === '#system') {
                    // В единой папке #system разделяем: work.db -> слой данных, машинный рантайм -> пропускаем, остальное -> слой секретов
                    const walkSys = (subAbs, subRel) => {
                        for (const sf of fs.readdirSync(subAbs, { withFileTypes: true })) {
                            if (SKIP_SYSTEM_FILES.has(sf.name) || isHostBoundSystemEntry(sf.name))
                                continue;
                            const sFull = path.join(subAbs, sf.name);
                            const sRel = `${subRel}/${sf.name}`;
                            if (sf.isDirectory()) {
                                walkSys(sFull, sRel);
                            }
                            else if (sf.isFile()) {
                                if (sf.name === 'work.db') {
                                    if (includeSystemDb)
                                        otherFiles.push({ relPath: sRel, fullPath: sFull });
                                }
                                else {
                                    // Нормализуем прежний #secret/ -> #system/ при упаковке
                                    const normRel = sRel.replace(/(^|\/)#secret\//g, '$1#system/');
                                    secretFiles.push({ relPath: normRel, fullPath: sFull });
                                }
                            }
                        }
                    };
                    walkSys(full, rel);
                    continue;
                }
                if (name === 'logs' || name === 'history') {
                    if (includeMemoryLogs)
                        walk(rel, false);
                    continue;
                }
                // Если это дочерний узел (папка без $ и не внутри метапапки), проверяем includeChildren
                const inMeta = relDir.split('/').some(s => s.startsWith('$'));
                if (!inMeta && !name.startsWith('$') && !includeChildren)
                    continue;
                walk(rel, name.startsWith('$'));
            }
            else if (entry.isFile()) {
                if (name === 'memory.md' && rel.endsWith('/ai/memory.md')) {
                    if (includeMemoryLogs)
                        otherFiles.push({ relPath: rel, fullPath: full });
                    continue;
                }
                codeFiles.push({ relPath: rel, fullPath: full });
            }
        }
    };
    walk('', false);
    return { codeFiles, secretFiles, otherFiles };
}

/** Выгрузить переносимый срез данных work.db для поддерева класса (с относительными путями). */
async function exportSubtreeDataSlice(nodePath) {
    const basePath = resolveBasePath(nodePath);
    if (!basePath)
        return null;
    const db = await dataStore(basePath);
    if (!db)
        return null;

    const normRoot = '/' + String(nodePath || '').split('/').filter(Boolean).join('/');
    const prefixSlash = normRoot + '/';
    const classes = db.prepare(`SELECT cid, path, parent, type, label, own FROM classes WHERE path = ? OR path LIKE ?`).all(normRoot, prefixSlash + '%');
    if (!classes.length)
        return null;

    const cids = classes.map(c => c.cid);
    const placeholders = cids.map(() => '?').join(',');
    const toRel = p => (p === normRoot ? '.' : (p.startsWith(prefixSlash) ? p.slice(prefixSlash.length) : p));

    const objects = db.prepare(`SELECT * FROM objects WHERE cid IN (${placeholders})`).all(...cids);
    const objIds = objects.map(o => o.id);
    let versions = [];
    let refs = [];
    let entries = [];
    let entryAnalytics = [];
    let accountEntries = [];
    if (objIds.length) {
        const oPh = objIds.map(() => '?').join(',');
        versions = db.prepare(`SELECT * FROM object_versions WHERE id IN (${oPh})`).all(...objIds);
        refs = db.prepare(`SELECT * FROM refs WHERE obj_id IN (${oPh})`).all(...objIds);
        entries = db.prepare(`SELECT * FROM entries WHERE op_id IN (${oPh})`).all(...objIds);
        const eIds = entries.map(e => e.id).filter(Boolean);
        if (eIds.length) {
            const ePh = eIds.map(() => '?').join(',');
            entryAnalytics = db.prepare(`SELECT * FROM entry_analytics WHERE entry_id IN (${ePh})`).all(...eIds);
        }
        accountEntries = db.prepare(`SELECT * FROM account_entries WHERE op_id IN (${oPh})`).all(...objIds);
    }

    const cidToRel = new Map(classes.map(c => [c.cid, toRel(c.path)]));
    return {
        version: 1,
        rootPath: normRoot,
        classes: classes.map(c => ({ relPath: toRel(c.path), type: c.type, label: c.label, own: c.own })),
        objects: objects.map(o => ({ ...o, relCidPath: cidToRel.get(o.cid) || '.' })),
        object_versions: versions,
        refs: refs.map(r => ({ ...r, relRefCidPath: r.ref_cid ? (cidToRel.get(r.ref_cid) || '') : '' })),
        entries: entries.map(e => ({
            ...e,
            relDebitCidPath: cidToRel.get(e.debit_cid) || '',
            relCreditCidPath: cidToRel.get(e.credit_cid) || '',
        })),
        entry_analytics: entryAnalytics,
        account_entries: accountEntries.map(a => ({
            ...a,
            relAccountCidPath: cidToRel.get(a.account_cid) || '',
            relCorrCidPath: cidToRel.get(a.corr_cid) || '',
        })),
    };
}

/** Применить переносимый срез данных work.db (upsert по ID). */
async function importSubtreeDataSlice(targetNodePath, slice) {
    if (!slice || !Array.isArray(slice.objects) || !slice.objects.length)
        return 0;
    const basePath = resolveBasePath(targetNodePath);
    if (!basePath)
        return 0;
    const db = await dataStore(basePath);
    if (!db)
        return 0;

    const normTarget = '/' + String(targetNodePath || '').split('/').filter(Boolean).join('/');
    const resolveRelPath = rel => (rel === '.' || !rel) ? normTarget : `${normTarget}/${rel}`;

    const cidByPath = new Map();
    for (const c of (slice.classes || [])) {
        const absP = resolveRelPath(c.relPath);
        const row = db.prepare(`SELECT cid FROM classes WHERE path = ?`).get(absP);
        if (row?.cid)
            cidByPath.set(c.relPath, row.cid);
    }

    const upsertObj = db.prepare(`
        INSERT INTO objects (id, cid, status, time, author, place, unit, ext_of, version, created, updated, body)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
            cid=excluded.cid, status=excluded.status, time=excluded.time, author=excluded.author,
            place=excluded.place, unit=excluded.unit, ext_of=excluded.ext_of, version=excluded.version,
            updated=excluded.updated, body=excluded.body
    `);
    let count = 0;
    db.exec('BEGIN');
    try {
        for (const o of slice.objects) {
            const cid = cidByPath.get(o.relCidPath);
            if (!cid) continue;
            upsertObj.run(o.id, cid, o.status || 'active', o.time || 0, o.author || '', o.place || '', o.unit || '', o.ext_of || '', o.version || 1, o.created || 0, o.updated || 0, o.body || '{}');
            count++;
        }
        db.exec('COMMIT');
    }
    catch (err) {
        db.exec('ROLLBACK');
        throw err;
    }
    return count;
}

/**
 * Сформировать информативное имя архива класса с расширением по типу:
 * `<name>[-v<version>]-<secrets|nosecrets>[-data].<type>` (например `Qwen-3.8-27b-nosecrets.$ai`).
 */
export function buildArchiveFilename({
    type = '$class',
    id = 'export',
    version = '',
    hasSecrets = false,
    hasData = false,
} = {}) {
    const safeType = String(type || '$class').replace(/[\\/:*?"<>|]+/g, '_');
    const safeId = String(id || 'export').replace(/[\\/:*?"<>|]+/g, '_');
    const cleanVer = String(version || '').trim().replace(/^v/i, '').replace(/[^0-9A-Za-z._-]+/g, '_');
    const verPart = cleanVer ? `-v${cleanVer}` : '';
    const secretsPart = hasSecrets ? 'secrets' : 'nosecrets';
    const dataPart = hasData ? '-data' : '';
    return `${safeId}${verPart}-${secretsPart}${dataPart}.${safeType}`;
}

/** Прочитать архив из Buffer или multipart upload, проверить безопасность и извлечь манифест/содержимое. */
function readAndInspectArchiveBuffer(buf, originalFilename = '') {
    if (!Buffer.isBuffer(buf) || buf.length === 0)
        throw new Error('Не передан файл архива (.zip)');
    if (!isZip(buf))
        throw new Error('Файл не является ZIP-архивом');
    assertZipSafe(buf, ARCHIVE_ZIP_LIMITS);

    const zip = new AdmZip(buf);
    const rawEntries = zip.getEntries();
    const fileEntries = [];
    for (const e of rawEntries) {
        if (e.isDirectory) continue;
        const norm = String(e.entryName || '').replace(/\\/g, '/').replace(/^\/+/, '');
        if (!norm) continue;
        const parts = norm.split('/');
        if (parts.some(p => !p || p === '.' || p === '..'))
            throw new Error(`Недопустимый путь в архиве: ${e.entryName}`);
        fileEntries.push({ norm, entry: e });
    }
    if (!fileEntries.length)
        throw new Error('Архив пуст');

    // Определим корневой префикс, если всё лежит в одной подпапке
    let prefix = '';
    let folderFromZip = '';
    const hasDirectMeta = fileEntries.some(f => /^\$[^/]+\/class\.js$/i.test(f.norm) || f.norm === CLASS_ARCHIVE_MANIFEST || f.norm === BASE_ARCHIVE_MANIFEST);
    if (!hasDirectMeta) {
        const firstSegs = new Set(fileEntries.map(f => f.norm.split('/')[0]));
        if (firstSegs.size === 1) {
            const cand = [...firstSegs][0];
            if (fileEntries.some(f => f.norm.startsWith(`${cand}/$`) || f.norm === `${cand}/${CLASS_ARCHIVE_MANIFEST}`)) {
                prefix = `${cand}/`;
                folderFromZip = cand;
            }
        }
    }

    const stripped = fileEntries.map(f => ({
        relPath: prefix && f.norm.startsWith(prefix) ? f.norm.slice(prefix.length) : f.norm,
        entry: f.entry,
    })).filter(f => f.relPath);

    let manifest = null;
    const mEntry = stripped.find(f => f.relPath === CLASS_ARCHIVE_MANIFEST) || stripped.find(f => f.relPath === BASE_ARCHIVE_MANIFEST);
    if (mEntry) {
        try { manifest = JSON.parse(mEntry.entry.getData().toString('utf-8')); } catch { /* ignore */ }
    }

    // Определяем тип по манифесту или корневой метапапке `$тип/class.js`
    let archiveType = cleanStr(manifest?.type);
    if (!archiveType) {
        const metaMatch = stripped.find(f => /^(\$[^/]+)\/class\.js$/i.test(f.relPath));
        if (metaMatch)
            archiveType = metaMatch.relPath.split('/')[0];
    }
    if (!archiveType)
        throw new Error('В архиве не определён тип класса (нет манифеста и метапапки $тип/class.js)');

    const hasHandlers = stripped.some(f => /(?:^|\/)\$[^/]+\/handlers\//i.test(f.relPath) || /^handlers\//i.test(f.relPath));
    const hasSecrets = stripped.some(f => f.relPath === SECRETS_ENC_FILE || /(?:^|\/)#secret\//i.test(f.relPath));
    const hasData = stripped.some(f => f.relPath === DATA_SLICE_FILE || /(?:^|\/)#system\/work\.db$/i.test(f.relPath));
    const hasMemoryLogs = stripped.some(f => /(?:^|\/)(?:ai\/memory\.md|logs\/|history\/)/i.test(f.relPath));
    const hasChildren = stripped.some(f => !f.relPath.startsWith('$') && !f.relPath.startsWith('.') && f.relPath.includes('/$'));

    const rawZipName = cleanStr(originalFilename).replace(/^.*[/\\]/, '').replace(/(?:\.zip|\.\$[A-Za-z0-9_-]+)$/i, '').replace(/\s*\(\d+\)$/, '');
    let suggestedName = cleanStr(manifest?.id) || cleanStr(folderFromZip);
    if (!suggestedName && rawZipName) {
        let strippedName = rawZipName.startsWith(archiveType + '-')
            ? rawZipName.slice(archiveType.length + 1)
            : rawZipName;
        // Срезаем информативные суффиксы состава и версии (-data, -secrets/-nosecrets, -v1.2.3)
        strippedName = strippedName
            .replace(/-data$/i, '')
            .replace(/-(?:no)?secrets$/i, '')
            .replace(/-v\d+(?:\.\d+)*(?:-[0-9A-Za-z._-]+)?$/i, '');
        suggestedName = strippedName || rawZipName;
    }

    return {
        stripped,
        manifest,
        archiveType,
        suggestedName,
        version: cleanStr(manifest?.version) || '',
        hasHandlers,
        hasSecrets,
        hasData,
        hasMemoryLogs,
        hasChildren,
        filesCount: stripped.length,
    };
}

function extractBufferFromParams(params = {}) {
    let buf = null;
    let originalFilename = cleanStr(params.filename);
    const post = params.post;
    if (Buffer.isBuffer(post)) {
        buf = post;
    }
    else if (post && typeof post === 'object') {
        const fileObj = Array.isArray(post.files) ? post.files[0] : post;
        if (Buffer.isBuffer(fileObj?.buffer)) {
            buf = fileObj.buffer;
            originalFilename ||= cleanStr(fileObj.originalFilename || fileObj.name);
        }
        else if (fileObj?.path && isUpload(fileObj)) {
            buf = fs.readFileSync(fileObj.path);
            originalFilename ||= cleanStr(fileObj.originalFilename || fileObj.name);
        }
    }
    return { buf, originalFilename };
}

export const classArchiveMethods = {
    /**
     * Универсальный экспорт любого `$class` в `.zip`-архив (`<type>-<name>.zip`).
     * Доступен только реальному боссу (`USER` структуры, без заместителей).
     */
    async export_class(params = {}) {
        await this.init;
        await assertRealBoss(this, params);

        const opts = parsePost(params);
        const includeChildren = parseBool(opts.includeChildren, true);
        const includeData = parseBool(opts.includeData, this.type === '$project');
        const includeSecrets = parseBool(opts.includeSecrets, false);
        const includeMemoryLogs = parseBool(opts.includeMemoryLogs, false);
        const secretPassword = cleanStr(opts.secretPassword || opts.password);

        if (includeSecrets && !secretPassword)
            throw new Error('Для экспорта с секретами необходимо задать пароль шифрования');

        const baseDir = this.dir;
        if (!baseDir || !fs.existsSync(baseDir))
            throw new Error(`Папка не найдена: ${this.path}`);

        const isProjectFullDb = this.type === '$project' && includeData;
        if (isProjectFullDb)
            await checkpointBaseDb(this.path);

        const { codeFiles, secretFiles, otherFiles } = collectNodeFiles(baseDir, {
            includeChildren,
            includeMemoryLogs,
            includeSystemDb: isProjectFullDb,
        });

        const zip = new AdmZip();

        // Секреты перешифровываем паролем
        let exportedSecretsCount = 0;
        if (includeSecrets && secretFiles.length) {
            const secretsMap = {};
            for (const sf of secretFiles) {
                const raw = fs.readFileSync(sf.fullPath, 'utf-8');
                let plain = raw;
                try {
                    const parsed = JSON.parse(raw);
                    if (isSealed(parsed)) {
                        const unsealed = await open(parsed, { info: 'work:secret', aad: this.id });
                        if (unsealed != null)
                            plain = typeof unsealed === 'string' ? unsealed : JSON.stringify(unsealed);
                    }
                }
                catch { /* обычный текст или json */ }
                secretsMap[sf.relPath] = plain;
                exportedSecretsCount++;
            }
            zip.addFile(SECRETS_ENC_FILE, Buffer.from(encryptSecretsWithPassword(secretsMap, secretPassword), 'utf-8'));
        }

        // Переносимый срез данных work.db для не-$project узлов
        let dataSliceCount = 0;
        if (includeData && !isProjectFullDb) {
            const slice = await exportSubtreeDataSlice(this.path);
            if (slice && slice.objects.length) {
                dataSliceCount = slice.objects.length;
                zip.addFile(DATA_SLICE_FILE, Buffer.from(JSON.stringify(slice), 'utf-8'));
            }
        }

        for (const f of codeFiles)
            zip.addFile(f.relPath, fs.readFileSync(f.fullPath));
        for (const f of otherFiles)
            zip.addFile(f.relPath, fs.readFileSync(f.fullPath));

        const hasExportedSecrets = Boolean(includeSecrets && exportedSecretsCount > 0);
        const hasExportedData = Boolean(includeData && (isProjectFullDb || dataSliceCount > 0));
        const classVersion = cleanStr(this.DATA?.version || '');

        const manifest = {
            format: 'work-class-archive',
            version: 1,
            type: this.type,
            id: this.id,
            label: this.DATA?.label || this.label || this.id,
            classVersion,
            exportedAt: new Date().toISOString(),
            layers: {
                code: true,
                children: includeChildren,
                data: hasExportedData,
                secrets: hasExportedSecrets,
                memoryLogs: includeMemoryLogs,
            },
        };
        zip.addFile(CLASS_ARCHIVE_MANIFEST, Buffer.from(JSON.stringify(manifest, null, 2), 'utf-8'));

        params.filename = buildArchiveFilename({
            type: this.type,
            id: this.id,
            version: classVersion,
            hasSecrets: hasExportedSecrets,
            hasData: hasExportedData,
        });
        return zip.toBuffer();
    },

    /** Совместимый вызов export_archive -> export_class. */
    async export_archive(params = {}) {
        return this.export_class({ ...params, includeData: true, includeChildren: true });
    },

    /** Предпросмотр архива перед update или create_from_archive (только босс). */
    async inspect_archive(params = {}) {
        await this.init;
        await assertRealBoss(this, params);
        const { buf, originalFilename } = extractBufferFromParams(params);
        const info = readAndInspectArchiveBuffer(buf, originalFilename);
        const allowed = await this.allowed_child_types;
        return {
            ok: true,
            type: info.archiveType,
            id: info.suggestedName,
            label: info.manifest?.label || info.suggestedName,
            version: info.version || info.manifest?.classVersion || '',
            compatibleForUpdate: info.archiveType === this.type,
            compatibleForCreate: Array.isArray(allowed) && allowed.includes(info.archiveType),
            allowedChildTypes: allowed,
            hasHandlers: info.hasHandlers,
            hasSecrets: info.hasSecrets,
            hasData: info.hasData,
            hasMemoryLogs: info.hasMemoryLogs,
            hasChildren: info.hasChildren,
            filesCount: info.filesCount,
            layers: info.manifest?.layers || null,
        };
    },

    /**
     * Обновить текущий узел (`$class`) из `.zip`-архива.
     * Сохраняет локальные `#secret/`, `#system/`, `ai/memory.md` и невыбранные слои.
     */
    async update_from_archive(params = {}) {
        await this.init;
        await assertRealBoss(this, params);

        const { buf, originalFilename } = extractBufferFromParams(params);
        const info = readAndInspectArchiveBuffer(buf, originalFilename);
        if (info.archiveType !== this.type)
            throw new Error(`Несовместимый тип архива: ожидается ${this.type}, в архиве ${info.archiveType}`);

        const opts = parsePost(params);
        const applyCode = parseBool(opts.applyCode, true);
        const applyChildren = parseBool(opts.applyChildren, info.hasChildren);
        const applyData = parseBool(opts.applyData, info.hasData);
        const applySecrets = parseBool(opts.applySecrets, false);
        const applyMemoryLogs = parseBool(opts.applyMemoryLogs, false);
        const secretPassword = cleanStr(opts.secretPassword || opts.password);

        // Если узел ниже корня `/` и в архиве есть серверный код handlers/ — нужен босс корня `/`
        if (this.path && this.path !== '/' && info.hasHandlers && !(await isRealRootBoss(this, params)))
            throw new Error('Архив содержит исполняемый код (handlers/); импорт ниже корня доступен только боссу корня /');

        if (applySecrets && info.hasSecrets && !secretPassword)
            throw new Error('Для импорта секретов укажите пароль');

        let decryptedSecrets = null;
        if (applySecrets && info.hasSecrets) {
            const encEntry = info.stripped.find(f => f.relPath === SECRETS_ENC_FILE);
            if (encEntry)
                decryptedSecrets = decryptSecretsWithPassword(encEntry.entry.getData().toString('utf-8'), secretPassword);
        }

        const targetDir = this.dir;
        const backupDir = `${targetDir}.backup-${Date.now()}`;
        let hadPluginDisabled = false;
        if (applyCode && isPluginTypeName(this.type) && this.type) {
            const oldClassFile = path.join(targetDir, this.type, 'class.js');
            try {
                if (fs.existsSync(oldClassFile))
                    hadPluginDisabled = inspectTopLevelClassScript(fs.readFileSync(oldClassFile, 'utf-8')).disabled === true;
            }
            catch { hadPluginDisabled = false; }
        }
        if (this.type === '$project' && applyData)
            await closeBaseDb(this.path);

        // Страховочный бэкап текущего узла
        fs.cpSync(targetDir, backupDir, { recursive: true });
        try {
            if (applyCode) {
                // Синхронизируем слой кода: удаляем старые файлы кода, не входящие в #secret/#system/memory/children
                const archiveCodePaths = new Set(
                    info.stripped
                        .filter(f => !f.relPath.startsWith('.') && !f.relPath.includes('/#secret/') && !f.relPath.includes('/#system/') && !f.relPath.endsWith('/ai/memory.md'))
                        .map(f => f.relPath)
                );
                const { codeFiles } = collectNodeFiles(targetDir, { includeChildren: applyChildren, includeMemoryLogs: false, includeSystemDb: false });
                const changedDirs = new Set();
                for (const oldF of codeFiles) {
                    if (!archiveCodePaths.has(oldF.relPath)) {
                        fs.rmSync(oldF.fullPath, { force: true });
                        changedDirs.add(path.dirname(oldF.fullPath));
                    }
                }
                for (const dir of changedDirs)
                    pruneEmptyCodeDirs(dir, targetDir);
            }

            let written = 0;
            for (const f of info.stripped) {
                if (f.relPath === CLASS_ARCHIVE_MANIFEST || f.relPath === BASE_ARCHIVE_MANIFEST || f.relPath === SECRETS_ENC_FILE || f.relPath === DATA_SLICE_FILE)
                    continue;
                const isSecret = f.relPath.includes('/#secret/') || f.relPath.startsWith('#secret/');
                const isSysDb = f.relPath.includes('/#system/') || f.relPath.startsWith('#system/');
                const isMemLog = f.relPath.endsWith('/ai/memory.md') || f.relPath.includes('/logs/') || f.relPath.includes('/history/');
                const isChild = !f.relPath.startsWith('$') && f.relPath.includes('/$');

                if (isSecret) continue;
                if (isSysDb && !(this.type === '$project' && applyData)) continue;
                if (isMemLog && !applyMemoryLogs) continue;
                if (isChild && !applyChildren) continue;
                if (!isSysDb && !isMemLog && !isChild && !applyCode) continue;

                const dest = path.resolve(targetDir, f.relPath);
                if (!dest.startsWith(path.resolve(targetDir) + path.sep))
                    throw new Error(`Выход за границы папки: ${f.relPath}`);
                fs.mkdirSync(path.dirname(dest), { recursive: true });
                fs.writeFileSync(dest, f.entry.getData());
                written++;
            }

            // Перешифровка секретов локальным ключом целевого сервера (прежний #secret/ -> #system/)
            if (decryptedSecrets && typeof decryptedSecrets === 'object') {
                for (const [rawRelP, plainVal] of Object.entries(decryptedSecrets)) {
                    const relP = String(rawRelP || '').replace(/(^|\/)#secret\//g, '$1#system/');
                    const baseName = path.basename(relP);
                    if (isHostBoundSystemEntry(baseName))
                        continue;
                    const dest = path.resolve(targetDir, relP);
                    if (!dest.startsWith(path.resolve(targetDir) + path.sep)) continue;
                    fs.mkdirSync(path.dirname(dest), { recursive: true });
                    let outContent = String(plainVal);
                    if (relP.endsWith('.json')) {
                        try {
                            const parsed = JSON.parse(outContent);
                            outContent = JSON.stringify(await seal(parsed, { info: 'work:secret', aad: this.id }));
                        }
                        catch { /* keep plain */ }
                    }
                    fs.writeFileSync(dest, outContent, 'utf-8');
                    written++;
                }
            }

            // Обновление существующей копии сохраняет состояние активности цели (`disabled`),
            // даже если в архиве плагин был активен или выключен иначе.
            if (applyCode && isPluginTypeName(this.type) && this.type) {
                const nextClassFile = path.join(targetDir, this.type, 'class.js');
                if (fs.existsSync(nextClassFile)) {
                    let nextText = stripTopLevelPluginDisable(fs.readFileSync(nextClassFile, 'utf-8'));
                    if (hadPluginDisabled)
                        nextText = setTopLevelPluginDisabled(nextText);
                    fs.writeFileSync(nextClassFile, nextText, 'utf-8');
                }
            }

            // Срез данных work.db
            if (applyData && this.type !== '$project') {
                const sliceEntry = info.stripped.find(f => f.relPath === DATA_SLICE_FILE);
                if (sliceEntry) {
                    const slice = JSON.parse(sliceEntry.entry.getData().toString('utf-8'));
                    await importSubtreeDataSlice(this.path, slice);
                }
            }

            this.resetSubtree?.();
            this.reset?.();
            markClassesDirty(this.path);
            try {
                const { syncPluginProjectionForItem } = await import('./plugin-project.js');
                const projected = await syncPluginProjectionForItem(this, { rootDir: globalThis.WORK?.real_dir || process.cwd() });
                if (projected)
                    globalThis.WORK?.reset?.();
            }
            catch { /* ignore */ }
            fs.rmSync(backupDir, { recursive: true, force: true });
            return { ok: true, path: this.path, filesUpdated: written };
        }
        catch (err) {
            // Откат из бэкапа при ошибке
            try {
                fs.rmSync(targetDir, { recursive: true, force: true });
                fs.renameSync(backupDir, targetDir);
            }
            catch { /* ignore */ }
            throw err;
        }
    },

    /**
     * Создать дочерний узел из `.zip`-архива (`<type>-<name>.zip`).
     * Проверяет допустимость типа по `allowed_child_types` текущего узла.
     */
    async create_from_archive(params = {}) {
        await this.init;
        await assertRealBoss(this, params);

        const { buf, originalFilename } = extractBufferFromParams(params);
        const info = readAndInspectArchiveBuffer(buf, originalFilename);
        const allowed = await this.allowed_child_types;
        if (!Array.isArray(allowed) || !allowed.includes(info.archiveType))
            throw new Error(`Внутри ${this.path || '/'} нельзя создать тип ${info.archiveType}; допустимы: ${(allowed || []).join(', ') || 'нет'}`);
        let container = this;
        try {
            const { resolveCreateTargetNode } = await import('./create-helpers.js');
            const target = await resolveCreateTargetNode(this, info.archiveType);
            if (target && target !== this)
                container = target;
        }
        catch { /* создаём на текущем узле */ }
        await container.init?.catch?.(() => {});
        if (container !== this) {
            const containerAllowed = await container.allowed_child_types;
            if (!Array.isArray(containerAllowed) || !containerAllowed.includes(info.archiveType))
                throw new Error(`Внутри ${container.path || '/'} нельзя создать тип ${info.archiveType}`);
        }

        const opts = parsePost(params);
        const rawName = cleanStr(opts.name) || info.suggestedName;
        const nodeName = safeNodeName(rawName);
        if (!nodeName || nodeName[0] === '$')
            throw new Error('Недопустимое имя создаваемого узла');

        const targetDir = path.resolve(container.dir, nodeName);
        if (!targetDir.startsWith(path.resolve(container.dir) + path.sep))
            throw new Error('Недопустимый путь назначения');
        if (fs.existsSync(targetDir))
            throw new Error(`Узел «${nodeName}» уже существует — переименуйте его или используйте «Обновить (Update)»`);

        if (container.path && container.path !== '/' && info.hasHandlers && !(await isRealRootBoss(this, params)))
            throw new Error('Архив содержит исполняемый код (handlers/); импорт ниже корня доступен только боссу корня /');

        const secretPassword = cleanStr(opts.secretPassword || opts.password);
        if (info.hasSecrets && parseBool(opts.applySecrets, false) && !secretPassword)
            throw new Error('Для импорта секретов укажите пароль');

        let decryptedSecrets = null;
        if (info.hasSecrets && parseBool(opts.applySecrets, false)) {
            const encEntry = info.stripped.find(f => f.relPath === SECRETS_ENC_FILE);
            if (encEntry)
                decryptedSecrets = decryptSecretsWithPassword(encEntry.entry.getData().toString('utf-8'), secretPassword);
        }

        fs.mkdirSync(targetDir, { recursive: true });
        try {
            let written = 0;
            for (const f of info.stripped) {
                if (f.relPath === CLASS_ARCHIVE_MANIFEST || f.relPath === BASE_ARCHIVE_MANIFEST || f.relPath === SECRETS_ENC_FILE || f.relPath === DATA_SLICE_FILE)
                    continue;
                if (f.relPath.includes('/#secret/') || f.relPath.startsWith('#secret/'))
                    continue;
                const dest = path.resolve(targetDir, f.relPath);
                if (!dest.startsWith(targetDir + path.sep))
                    throw new Error(`Выход за границы папки: ${f.relPath}`);
                fs.mkdirSync(path.dirname(dest), { recursive: true });
                fs.writeFileSync(dest, f.entry.getData());
                written++;
            }

            if (decryptedSecrets && typeof decryptedSecrets === 'object') {
                for (const [rawRelP, plainVal] of Object.entries(decryptedSecrets)) {
                    const relP = String(rawRelP || '').replace(/(^|\/)#secret\//g, '$1#system/');
                    const baseName = path.basename(relP);
                    if (isHostBoundSystemEntry(baseName))
                        continue;
                    const dest = path.resolve(targetDir, relP);
                    if (!dest.startsWith(targetDir + path.sep)) continue;
                    fs.mkdirSync(path.dirname(dest), { recursive: true });
                    let outContent = String(plainVal);
                    if (relP.endsWith('.json')) {
                        try {
                            const parsed = JSON.parse(outContent);
                            outContent = JSON.stringify(await seal(parsed, { info: 'work:secret', aad: nodeName }));
                        }
                        catch { /* keep plain */ }
                    }
                    fs.writeFileSync(dest, outContent, 'utf-8');
                    written++;
                }
            }

            // Установка плагина из архива — это явное подключение в точке: верхнеуровневый
            // disabled:true из исходной библиотеки/архива не переносим в новую копию.
            if (isPluginTypeName(info.archiveType)) {
                const metaName = fs.readdirSync(targetDir, { withFileTypes: true })
                    .find(e => e.isDirectory() && isPluginTypeName(e.name))?.name || '';
                const pluginClassFile = metaName ? path.join(targetDir, metaName, 'class.js') : '';
                if (pluginClassFile && fs.existsSync(pluginClassFile)) {
                    const rawClass = fs.readFileSync(pluginClassFile, 'utf-8');
                    const nextClass = stripTopLevelPluginDisable(rawClass);
                    if (nextClass !== rawClass)
                        fs.writeFileSync(pluginClassFile, nextClass, 'utf-8');
                }
            }
            container.resetSubtree?.() ?? container.reset?.();
            if (container !== this)
                this.resetSubtree?.() ?? this.reset?.();
            const createdPath = `${container.path === '/' ? '' : container.path}/${nodeName}`;
            const sliceEntry = info.stripped.find(f => f.relPath === DATA_SLICE_FILE);
            if (sliceEntry && info.archiveType !== '$project') {
                const slice = JSON.parse(sliceEntry.entry.getData().toString('utf-8'));
                await importSubtreeDataSlice(createdPath, slice).catch(() => 0);
            }
            markClassesDirty(createdPath);
            try {
                const { syncInstalledPluginProjection, isPluginContainerNode } = await import('./plugin-project.js');
                const isPluginArchive = isModuleType(info.archiveType);
                if (isPluginContainerNode(container) && isPluginArchive) {
                    const createdItem = await Promise.resolve(container._get_next_item?.(nodeName)).catch(() => null)
                        || await globalThis.WORK?.get_item?.(createdPath).catch(() => null);
                    if (createdItem)
                        await syncInstalledPluginProjection(createdItem, { rootDir: globalThis.WORK?.real_dir || process.cwd() });
                }
                globalThis.WORK?.reset?.();
            }
            catch (err) {
                console.warn('[plugins] проекция классов из архива:', String(err?.message || err));
            }
            try {
                const { broadcastNodeChanged } = await import('../../host/websocket.js');
                broadcastNodeChanged(container.path || '/');
            }
            catch { /* вне сервера/без сокетов */ }
            return { ok: true, id: nodeName, path: createdPath, type: info.archiveType, filesCount: written };
        }
        catch (err) {
            fs.rmSync(targetDir, { recursive: true, force: true });
            throw err;
        }
    },

    /** Совместимый вызов import_archive -> create_from_archive. */
    async import_archive(params = {}) {
        await this.init;
        await assertRealBoss(this, params);
        const { buf, originalFilename } = extractBufferFromParams(params);
        const info = readAndInspectArchiveBuffer(buf, originalFilename);
        const opts = parsePost(params);
        const nodeName = safeNodeName(cleanStr(opts.name) || info.suggestedName);
        const targetDir = path.resolve(this.dir, nodeName);
        if (fs.existsSync(targetDir) && opts.overwrite !== false && opts.overwrite !== 'false') {
            const existing = await this._get_next_item?.(nodeName, this.constructor).catch(() => null);
            if (existing)
                return existing.update_from_archive({ ...params, applyData: true, applyChildren: true });
        }
        return this.create_from_archive(params);
    },
};
