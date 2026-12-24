/**
 * Безопасная идемпотентная миграция дерева WORK под актуальную архитектуру (v1.0.155+):
 *  - перенос MODULES/Модели -> /MODELS;
 *  - перенос MODULES/[<категория>/]<модуль> -> /PLUGINS/<плагин> с простановкой category и $module/$mcp -> $plugin;
 *  - перенос ORGANIZATIONS -> /PROJECTS, $organization -> $project, <Проект>/MODULES -> <Проект>/PLUGINS;
 *  - объединение /#system -> $server/#system и всех вложенных #secret -> #system;
 *  - переписывание прежних WORK-путей в текстовых файлах и SQLite work.db.
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { repairProjectModuleStubAncestorsSync, repairProjectModuleStubLabelsSync } from '../server/class/scaffold.js';
import { normalizeDelegationRecords } from '../server/access/workplaces.js';

const CFG = JSON.parse(fs.readFileSync(new URL('./tree-migration.json', import.meta.url), 'utf8'));

export const MODULE_GROUP_MAP = Object.freeze(CFG.moduleGroupMap);
export const STANDARD_GROUPS = Object.freeze(CFG.standardGroups);

const R = CFG.roots;
const G = CFG.groups;
const T = CFG.types;
const RUNTIME_SUBDIRS = new Set(CFG.runtimeSubdirs);
const OBSOLETE_TYPIZER_DIRS = Array.isArray(CFG.obsoleteTypizerDirs) ? CFG.obsoleteTypizerDirs : [];
const SKIP_TEXT_DIRS = new Set(['node_modules', '.git', '.svn', '#weights', '#runtime', '#datasets', '#cache', '#tmp', '.RAG', 'logs', 'history']);
/** Прежние имена плагинов, переименованных по канону (конфиг миграции). */
const PLUGIN_RENAME_MAP = Object.freeze(CFG.pluginRenames || {});
const renamedPlugin = (name) => PLUGIN_RENAME_MAP[name] || name;

function isOldPluginDir(dir) {
    try {
        if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory())
            return false;
        return fs.existsSync(path.join(dir, T.plugin)) || fs.existsSync(path.join(dir, T.module));
    }
    catch {
        return false;
    }
}

/** Идемпотентно переименовать лежащие на диске плоские копии переименованных плагинов. */
function renameFlatPluginsInDir(baseDir, relLabel, dryRun, report) {
    if (!fs.existsSync(baseDir))
        return 0;
    let count = 0;
    for (const [oldName, newName] of Object.entries(PLUGIN_RENAME_MAP)) {
        if (oldName === newName || !isOldPluginDir(path.join(baseDir, oldName)))
            continue;
        const oldDir = path.join(baseDir, oldName);
        const newDir = path.join(baseDir, newName);
        if (mergeDirSafe(oldDir, newDir, dryRun, { overwrite: false })) {
            report?.movedModules?.push(`${relLabel}/${oldName} -> ${relLabel}/${newName}`);
            count++;
        }
    }
    return count;
}

const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const STANDARD_GROUPS_RE = STANDARD_GROUPS.map(escapeRe).join('|');
const PLUGIN_GROUPS_RE = STANDARD_GROUPS.filter(g => g !== G.models).map(escapeRe).join('|');

const RE_ORG_PATH = new RegExp(`\\/${escapeRe(R.orgs)}(?=\\/|$|['"\`\\s),;\\]}])`, 'g');
const RE_ORG_TYPE = new RegExp(`(?<![A-Za-z0-9_])${escapeRe(T.organization)}(?![A-Za-z0-9_])`, 'g');
const RE_OLD_MODELS_PATH = new RegExp(`\\/${escapeRe(R.modules)}\\/${escapeRe(G.models)}(?=\\/|$|['"\`\\s),;\\]}])`, 'g');
const RE_PROJ_PLUGINS_OR_MODULES = new RegExp(
    `(\\/${escapeRe(R.projects)}\\/[^'"\`\\s),;\\]}\\r\\n]*?)\\/(?:${escapeRe(R.modules)}|${escapeRe(R.plugins)})(?:\\/(?:${STANDARD_GROUPS_RE})(?=\\/[^/$#]))?(?=\\/|$|['"\`\\s),;\\]}])`,
    'g'
);
const RE_ROOT_MOD_GROUP = new RegExp(
    `(^|['"\`\\s(\\[{,:])\\/${escapeRe(R.modules)}\\/(?:${PLUGIN_GROUPS_RE})\\/(?=[^/$#])`,
    'g'
);
const RE_ROOT_MODULES = new RegExp(
    `(^|['"\`\\s(\\[{,:])\\/${escapeRe(R.modules)}(?=\\/|$|['"\`\\s),;\\]}])`,
    'g'
);

/** Переписать прежние WORK-пути внутри текста в актуальную раскладку (`/MODELS`, `/PLUGINS`, `/PROJECTS/<p>/<плагин>`). */
export function rewriteWorkPaths(text) {
    if (typeof text !== 'string' || !text)
        return text;
    let out = text;
    out = out.replace(RE_ORG_PATH, '/' + R.projects);
    out = out.replace(RE_ORG_TYPE, T.project);
    out = out.replace(RE_OLD_MODELS_PATH, '/' + R.models);
    out = out.replace(RE_PROJ_PLUGINS_OR_MODULES, '$1');
    out = out.replace(RE_ROOT_MOD_GROUP, `$1/${R.plugins}/`);
    out = out.replace(RE_ROOT_MODULES, `$1/${R.plugins}`);
    // Переименование прежнего плагина Register -> Accounting в корне /PLUGINS и в проектах.
    for (const [oldName, newName] of Object.entries(PLUGIN_RENAME_MAP)) {
        const boundary = `(?=\\/|$|['"\`\\s),;\\]}])`;
        out = out.replace(new RegExp(`(\\/${escapeRe(R.plugins)}\\/)${escapeRe(oldName)}${boundary}`, 'g'), `$1${newName}`);
        out = out.replace(new RegExp(`(\\/${escapeRe(R.projects)}\\/[^'"\`\\s),;\\]}\\r\\n]*?\\/)${escapeRe(oldName)}${boundary}`, 'g'), `$1${newName}`);
    }
    return out;
}

function removeIfEmpty(dir, dryRun) {
    if (!fs.existsSync(dir))
        return false;
    try {
        if (fs.readdirSync(dir).length === 0) {
            if (!dryRun)
                fs.rmdirSync(dir);
            return true;
        }
    }
    catch { /* ignore */ }
    return false;
}

function mergeDirSafe(src, dst, dryRun, { overwrite = false, skipNames = null } = {}) {
    if (!fs.existsSync(src) || src === dst)
        return false;
    if (dryRun)
        return true;

    if (!fs.existsSync(dst)) {
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        try {
            fs.renameSync(src, dst);
            return true;
        }
        catch {
            // Занятый процесс (EBUSY/EPERM на Windows, например запущенный bubo.exe) или другой том (EXDEV):
            // не копируем разом десятки гигабайт и не роняем миграцию, а переходим к пофайловому переносу.
            try {
                fs.mkdirSync(dst, { recursive: true });
            }
            catch {
                return false;
            }
        }
    }

    fs.mkdirSync(dst, { recursive: true });
    let movedAny = false;
    let entries = [];
    try {
        entries = fs.readdirSync(src, { withFileTypes: true });
    }
    catch {
        return false;
    }
    for (const e of entries) {
        if (skipNames && skipNames.has(e.name))
            continue;
        const s = path.join(src, e.name);
        const d = path.join(dst, e.name);
        try {
            if (e.isDirectory()) {
                if (mergeDirSafe(s, d, dryRun, { overwrite }))
                    movedAny = true;
                removeIfEmpty(s, dryRun);
            }
            else {
                if (!fs.existsSync(d) || overwrite) {
                    fs.mkdirSync(path.dirname(d), { recursive: true });
                    try {
                        if (fs.existsSync(d))
                            fs.rmSync(d, { force: true });
                        fs.renameSync(s, d);
                        movedAny = true;
                    }
                    catch {
                        try {
                            fs.copyFileSync(s, d);
                            try { fs.rmSync(s, { force: true }); } catch { /* файл занят процессом — останется до следующего прохода */ }
                            movedAny = true;
                        }
                        catch { /* занятый файл другого процесса — пропустим, не прерывая миграцию */ }
                    }
                }
                else {
                    try {
                        const sStat = fs.statSync(s);
                        const dStat = fs.statSync(d);
                        if (sStat.size === dStat.size) {
                            if (sStat.size <= 4 * 1024 * 1024) {
                                const sb = fs.readFileSync(s);
                                const db = fs.readFileSync(d);
                                if (sb.equals(db))
                                    fs.rmSync(s, { force: true });
                            }
                            else {
                                fs.rmSync(s, { force: true });
                            }
                        }
                    }
                    catch { /* оставляем на месте */ }
                }
            }
        }
        catch { /* занятый элемент не должен прерывать перенос остальных файлов */ }
    }
    removeIfEmpty(src, dryRun);
    return movedAny;
}

function migrateLocalProviderDir(srcLocalDir, dstLocalDir, dryRun) {
    if (!fs.existsSync(srcLocalDir) || srcLocalDir === dstLocalDir)
        return false;
    if (dryRun)
        return true;

    fs.mkdirSync(dstLocalDir, { recursive: true });
    let changed = false;

    for (const e of fs.readdirSync(srcLocalDir, { withFileTypes: true })) {
        const s = path.join(srcLocalDir, e.name);
        const d = path.join(dstLocalDir, e.name);
        if (e.name === T.provider) {
            if (fs.existsSync(d)) {
                for (const sub of fs.readdirSync(s, { withFileTypes: true })) {
                    if (sub.isDirectory() && RUNTIME_SUBDIRS.has(sub.name)) {
                        if (mergeDirSafe(path.join(s, sub.name), path.join(d, sub.name), dryRun))
                            changed = true;
                    }
                    else if (sub.isDirectory()) {
                        mergeDirSafe(path.join(s, sub.name), path.join(d, sub.name), dryRun, { overwrite: false });
                    }
                }
                removeIfEmpty(s, dryRun);
            }
            else {
                mergeDirSafe(s, d, dryRun);
                changed = true;
            }
            continue;
        }
        if (e.isDirectory()) {
            if (mergeDirSafe(s, d, dryRun))
                changed = true;
        }
        else if (!fs.existsSync(d)) {
            try { fs.renameSync(s, d); changed = true; } catch { /* ignore */ }
        }
    }
    removeIfEmpty(srcLocalDir, dryRun);
    return changed;
}

function rewriteTextFilesInDir(dir, dryRun) {
    if (!fs.existsSync(dir))
        return 0;
    let changed = 0;
    const walk = (cur) => {
        let entries;
        try { entries = fs.readdirSync(cur, { withFileTypes: true }); }
        catch { return; }
        for (const e of entries) {
            if (SKIP_TEXT_DIRS.has(e.name))
                continue;
            const full = path.join(cur, e.name);
            if (e.isDirectory()) {
                walk(full);
            }
            else if (/\.(js|mjs|json|md|task)$/.test(e.name)) {
                let stat;
                try { stat = fs.statSync(full); }
                catch { continue; }
                if (stat.size > 2 * 1024 * 1024)
                    continue;
                let orig;
                try { orig = fs.readFileSync(full, 'utf8'); }
                catch { continue; }
                const next = rewriteWorkPaths(orig);
                if (next !== orig) {
                    changed++;
                    if (!dryRun)
                        fs.writeFileSync(full, next, 'utf8');
                }
            }
        }
    };
    walk(dir);
    return changed;
}

export function migrateSqliteDb(dbPath, dryRun = false) {
    if (!fs.existsSync(dbPath))
        return 0;
    if (dryRun)
        return 1;
    let db;
    let updatedRows = 0;
    try {
        db = new DatabaseSync(dbPath);
        db.exec('PRAGMA foreign_keys = OFF;');
        const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all()
            .map(r => r.name)
            .filter(n => !n.startsWith('sqlite_') && !n.startsWith('objects_fts'));
        db.exec('BEGIN TRANSACTION;');
        for (const tbl of tables) {
            const cols = db.prepare(`PRAGMA table_info("${tbl}")`).all();
            const textCols = cols.filter(c => /TEXT|CHAR|CLOB/i.test(String(c.type || ''))).map(c => c.name);
            if (!textCols.length)
                continue;
            const pkCols = cols.filter(c => c.pk > 0).sort((a, b) => a.pk - b.pk).map(c => c.name);
            const usePk = pkCols.length > 0;
            const selectCols = usePk
                ? [...new Set([...pkCols, ...textCols])]
                : ['rowid', ...textCols];
            const rows = db.prepare(`SELECT ${selectCols.map(c => c === 'rowid' ? 'rowid' : `"${c}"`).join(', ')} FROM "${tbl}"`).all();
            for (const row of rows) {
                const sets = [];
                const vals = [];
                for (const col of textCols) {
                    const v = row[col];
                    if (typeof v !== 'string' || !v)
                        continue;
                    const next = rewriteWorkPaths(v);
                    if (next !== v) {
                        sets.push(`"${col}" = ?`);
                        vals.push(next);
                    }
                }
                if (sets.length) {
                    try {
                        if (usePk) {
                            const where = pkCols.map(c => `"${c}" = ?`).join(' AND ');
                            for (const c of pkCols) vals.push(row[c]);
                            db.prepare(`UPDATE "${tbl}" SET ${sets.join(', ')} WHERE ${where}`).run(...vals);
                        }
                        else {
                            vals.push(row.rowid);
                            db.prepare(`UPDATE "${tbl}" SET ${sets.join(', ')} WHERE rowid = ?`).run(...vals);
                        }
                        updatedRows++;
                    }
                    catch (e) {
                        if (/UNIQUE/i.test(String(e?.message || ''))) {
                            if (usePk) {
                                const where = pkCols.map(c => `"${c}" = ?`).join(' AND ');
                                db.prepare(`DELETE FROM "${tbl}" WHERE ${where}`).run(...pkCols.map(c => row[c]));
                            }
                            else {
                                db.prepare(`DELETE FROM "${tbl}" WHERE rowid = ?`).run(row.rowid);
                            }
                            updatedRows++;
                        }
                        else {
                            throw e;
                        }
                    }
                }
            }
        }
        db.exec('COMMIT;');
        db.exec('PRAGMA foreign_keys = ON;');
    }
    catch { /* ignore locked sqlite */ }
    finally {
        try { db?.close?.(); } catch { /* ignore */ }
    }
    return updatedRows;
}

/** Привести метапапку плагина (`$module` / `$mcp` -> `$plugin`) и проставить `category` / `mcp: true`. */
function normalizePluginDir(plugDir, categoryHint, dryRun) {
    const oldMcp = path.join(plugDir, T.mcp);
    const oldMod = path.join(plugDir, T.module);
    const newPlug = path.join(plugDir, T.plugin);
    let wasMcp = false;
    if (fs.existsSync(oldMcp)) {
        wasMcp = true;
        mergeDirSafe(oldMcp, newPlug, dryRun, { overwrite: false });
    }
    if (fs.existsSync(oldMod)) {
        mergeDirSafe(oldMod, newPlug, dryRun, { overwrite: false });
    }
    if (dryRun)
        return;
    const clsFile = path.join(newPlug, 'class.js');
    if (!fs.existsSync(clsFile))
        return;
    try {
        let raw = fs.readFileSync(clsFile, 'utf8');
        let changed = false;
        if (categoryHint && !/\bcategory\s*:/.test(raw)) {
            const safeCat = String(categoryHint).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
            raw = raw.replace(/(export\s+default\s*\{)/, `$1\n    category: '${safeCat}',`);
            changed = true;
        }
        if (wasMcp && !/\bmcp\s*:/.test(raw)) {
            raw = raw.replace(/(export\s+default\s*\{)/, `$1\n    mcp: true,`);
            changed = true;
        }
        if (changed)
            fs.writeFileSync(clsFile, raw, 'utf8');
    }
    catch { /* ignore */ }
}

/** Найти и перенести все вложенные папки `#secret` в `#system` внутри указанного поддерева. */
function migrateSecretDirsInTree(dir, dryRun, report, depth = 0) {
    if (!fs.existsSync(dir) || depth > 8)
        return 0;
    let moved = 0;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); }
    catch { return 0; }
    for (const e of entries) {
        if (!e.isDirectory())
            continue;
        if (SKIP_TEXT_DIRS.has(e.name))
            continue;
        const full = path.join(dir, e.name);
        if (e.name === '#secret') {
            const dst = path.join(dir, '#system');
            if (mergeDirSafe(full, dst, dryRun, { overwrite: false })) {
                moved++;
                report?.movedSecrets?.push(path.relative(dir, full) || '#secret');
            }
            continue;
        }
        moved += migrateSecretDirsInTree(full, dryRun, report, depth + 1);
    }
    return moved;
}

/** Проверить наличие хотя бы одной папки `#secret` в дереве (ограниченная глубина). */
function hasAnySecretDir(dir, depth = 0) {
    if (!fs.existsSync(dir) || depth > 6)
        return false;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); }
    catch { return false; }
    for (const e of entries) {
        if (!e.isDirectory() || SKIP_TEXT_DIRS.has(e.name))
            continue;
        if (e.name === '#secret')
            return true;
        if (hasAnySecretDir(path.join(dir, e.name), depth + 1))
            return true;
    }
    return false;
}

const STRUCTURE_META_TYPES = new Set([R.server, T.project, T.role, T.structure]);

/** Разобрать `export default {...}` структуры без выполнения методов (только литерал). */
function parseStructureClassObject(text) {
    const src = String(text || '').trim();
    if (!src || /^\s*import\s/m.test(src))
        return null;
    const expr = src.replace(/^\s*export\s+default\s+/i, '').replace(/;\s*$/, '');
    try {
        const obj = new Function(`return (${expr});`)();
        return obj && typeof obj === 'object' && !Array.isArray(obj) ? obj : null;
    }
    catch {
        return null;
    }
}

/** Сериализовать литерал class.js (функции-методы сохраняются как есть). */
function serializeStructureValue(v, indent = 0) {
    const pad = ' '.repeat(indent);
    const pad2 = ' '.repeat(indent + 2);
    if (v === null)
        return 'null';
    const t = typeof v;
    if (t === 'string' || t === 'number' || t === 'boolean')
        return JSON.stringify(v);
    if (t === 'function') {
        const src = v.toString();
        if (!/^(async\s+)?function\b/.test(src) && !/^(async\s+)?\(?[\w$,\s=]*\)?\s*=>/.test(src))
            return src.replace(/^(async\s+)?[A-Za-z_$][\w$]*\s*\(/, (m, a) => `${a || ''}function (`);
        return src;
    }
    if (Array.isArray(v)) {
        if (!v.length)
            return '[]';
        return '[\n' + v.map(x => pad2 + serializeStructureValue(x, indent + 2)).join(',\n') + '\n' + pad + ']';
    }
    if (t === 'object') {
        const keys = Object.keys(v).filter(k => v[k] !== undefined);
        if (!keys.length)
            return '{}';
        const lines = keys.map(k => `${pad2}${/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k) ? k : JSON.stringify(k)}: ${serializeStructureValue(v[k], indent + 2)}`);
        return '{\n' + lines.join(',\n') + '\n' + pad + '}';
    }
    return 'null';
}

function isOldSubject(v) {
    return typeof v === 'string' && v.startsWith('/');
}

/** Преобразовать `#security` структуры: прежний `USER` → `BOSS`/`USERS`, `DELEGATE` → запись журнала. */
function migrateOldSecurityObject(sec, { isRole = false } = {}) {
    const out = { ...sec };
    let changed = false;
    let delegate = null;
    const clean = (v) => typeof v === 'string' ? v.trim() : '';
    if (Object.prototype.hasOwnProperty.call(out, 'USER')) {
        const raw = out.USER;
        delete out.USER;
        changed = true;
        const list = (Array.isArray(raw) ? raw : [raw]).map(clean).filter(Boolean);
        if (isRole) {
            const cur = Array.isArray(out.USERS)
                ? out.USERS.map(clean).filter(Boolean)
                : (clean(out.USERS) ? [clean(out.USERS)] : []);
            const merged = [...cur];
            for (const v of list) {
                if (isOldSubject(v))
                    continue;
                if (!merged.includes(v))
                    merged.push(v);
            }
            if (merged.length)
                out.USERS = merged;
            else
                delete out.USERS;
        }
        else {
            const curBoss = clean(Array.isArray(out.BOSS) ? out.BOSS.find(Boolean) : out.BOSS);
            const candidate = list.find(v => !isOldSubject(v) && v !== 'USERS' && v !== 'GUESTS');
            if (!curBoss && candidate)
                out.BOSS = candidate;
        }
    }
    if (Object.prototype.hasOwnProperty.call(out, 'BOSS') && Array.isArray(out.BOSS)) {
        const first = out.BOSS.map(clean).find(Boolean);
        if (first)
            out.BOSS = first;
        else
            delete out.BOSS;
        changed = true;
    }
    if (Object.prototype.hasOwnProperty.call(out, 'BOSS') && !clean(out.BOSS)) {
        delete out.BOSS;
        changed = true;
    }
    if (Object.prototype.hasOwnProperty.call(out, 'USERS') && !Array.isArray(out.USERS)) {
        const one = clean(out.USERS);
        if (one)
            out.USERS = [one];
        else
            delete out.USERS;
        changed = true;
    }
    if (Object.prototype.hasOwnProperty.call(out, 'DELEGATE')) {
        const d = out.DELEGATE;
        const user = d && typeof d === 'object' ? clean(d.user) : '';
        if (user && !isOldSubject(user) && user !== 'USERS' && user !== 'GUESTS') {
            delegate = { user };
            for (const k of ['from', 'to', 'by']) {
                const val = clean(d[k]);
                if (val)
                    delegate[k] = val;
            }
        }
        delete out.DELEGATE;
        changed = true;
    }
    return { sec: out, changed, delegate };
}

function writeOldDelegateRecord(metaDir, delegate, dryRun) {
    if (!delegate?.user)
        return;
    const sysDir = path.join(metaDir, '#system');
    const file = path.join(sysDir, 'delegations.json');
    let existing = [];
    try {
        if (fs.existsSync(file))
            existing = JSON.parse(fs.readFileSync(file, 'utf8') || '[]');
    }
    catch { existing = []; }
    if (dryRun)
        return;
    const records = normalizeDelegationRecords(Array.isArray(existing) ? existing : []);
    let id = 'old';
    let n = 1;
    while (records.some(r => r.id === id))
        id = 'old-' + (++n);
    records.push({ ...delegate, id, createdAt: Date.now() });
    fs.mkdirSync(sysDir, { recursive: true });
    fs.writeFileSync(file, JSON.stringify(normalizeDelegationRecords(records), null, 2) + '\n', 'utf8');
}

function migrateOldSecurityFile(file, metaDir, isRole, dryRun) {
    if (!fs.existsSync(file))
        return 0;
    let orig;
    try { orig = fs.readFileSync(file, 'utf8'); }
    catch { return 0; }
    if (!orig.includes('#security'))
        return 0;
    const obj = parseStructureClassObject(orig);
    const sec = obj && obj['#security'];
    if (!sec || typeof sec !== 'object' || Array.isArray(sec))
        return 0;
    const res = migrateOldSecurityObject(sec, { isRole });
    if (!res.changed)
        return 0;
    if (!dryRun) {
        const nextObj = { ...obj };
        if (Object.keys(res.sec).length)
            nextObj['#security'] = res.sec;
        else
            delete nextObj['#security'];
        try {
            fs.writeFileSync(file, `export default ${serializeStructureValue(nextObj)};\n`, 'utf8');
        }
        catch { return 0; }
        if (res.delegate)
            writeOldDelegateRecord(metaDir, res.delegate, dryRun);
    }
    return 1;
}

/** Обойти каталоги метапапок структур (`$server`, `$project`, `$role`, `$structure`) под `baseDir`. */
function forEachStructureMetaDir(baseDir, fn, depth = 0) {
    if (!fs.existsSync(baseDir) || depth > 14)
        return false;
    let entries;
    try { entries = fs.readdirSync(baseDir, { withFileTypes: true }); }
    catch { return false; }
    for (const e of entries) {
        if (!e.isDirectory())
            continue;
        const name = e.name;
        if (name.startsWith('.') || name.startsWith('#') || SKIP_TEXT_DIRS.has(name))
            continue;
        const full = path.join(baseDir, name);
        if (STRUCTURE_META_TYPES.has(name)) {
            if (fn(full, name) === true)
                return true;
            continue;
        }
        if (name.startsWith('$'))
            continue;
        if (forEachStructureMetaDir(full, fn, depth + 1) === true)
            return true;
    }
    return false;
}

function migrateAllOldSecurity(absRoot, serverMetaDir, projsDir, dryRun) {
    let count = 0;
    const handleMeta = (metaDir, metaName) => {
        const isRole = metaName === T.role;
        count += migrateOldSecurityFile(path.join(metaDir, 'class.js'), metaDir, isRole, dryRun);
        count += migrateOldSecurityFile(path.join(metaDir, '#system', 'class.js'), metaDir, isRole, dryRun);
        return false;
    };
    if (fs.existsSync(serverMetaDir))
        handleMeta(serverMetaDir, R.server);
    if (fs.existsSync(projsDir))
        forEachStructureMetaDir(projsDir, handleMeta);
    return count;
}

function fileHasOldSecurity(file, isRole) {
    if (!fs.existsSync(file))
        return false;
    try {
        const text = fs.readFileSync(file, 'utf8');
        if (!text.includes('#security'))
            return false;
        const obj = parseStructureClassObject(text);
        const sec = obj && obj['#security'];
        if (!sec || typeof sec !== 'object' || Array.isArray(sec))
            return false;
        return migrateOldSecurityObject(sec, { isRole }).changed;
    }
    catch {
        return false;
    }
}

function hasOldSecurityMigration(absRoot, serverMetaDir, projsDir) {
    const checkMeta = (metaDir, metaName) => {
        const isRole = metaName === T.role;
        return fileHasOldSecurity(path.join(metaDir, 'class.js'), isRole)
            || fileHasOldSecurity(path.join(metaDir, '#system', 'class.js'), isRole);
    };
    if (fs.existsSync(serverMetaDir) && checkMeta(serverMetaDir, R.server))
        return true;
    return forEachStructureMetaDir(projsDir, (metaDir, metaName) => checkMeta(metaDir, metaName));
}

function hasTopLevelProviderDisabled(raw) {
    if (typeof raw !== 'string' || !/\b(?:disabled|enabled)\b/.test(raw))
        return false;
    return /^[ ]{0,4}(?:"?disabled"?\s*:\s*(?:true|false)|"?enabled"?\s*:\s*false)\s*,?[ \t]*$/m.test(raw);
}

function stripTopLevelProviderDisabled(raw) {
    if (typeof raw !== 'string')
        return raw;
    return raw.replace(/^[ ]{0,4}(?:"?disabled"?\s*:\s*(?:true|false)|"?enabled"?\s*:\s*false)\s*,?\r?\n?/gm, '');
}

function hasProjectMigrationTargets(dir, depth = 0) {
    if (!fs.existsSync(dir) || depth > 5)
        return false;
    try {
        for (const p of fs.readdirSync(dir, { withFileTypes: true })) {
            if (!p.isDirectory() || p.name.startsWith('$') || p.name.startsWith('#') || p.name.startsWith('.'))
                continue;
            const pDir = path.join(dir, p.name);
            if (fs.existsSync(path.join(pDir, T.organization)))
                return true;
            if (fs.existsSync(path.join(pDir, R.modules)) || fs.existsSync(path.join(pDir, R.plugins)))
                return true;
            for (const oldName of Object.keys(PLUGIN_RENAME_MAP)) {
                if (isOldPluginDir(path.join(pDir, oldName)))
                    return true;
            }
            if (fs.existsSync(path.join(pDir, T.project)) && hasProjectMigrationTargets(pDir, depth + 1))
                return true;
        }
    }
    catch { /* ignore */ }
    return false;
}

/** Быстрая проверка — нужна ли миграция раскладки на диске. */
export function needsTreeMigration(rootDir = '.') {
    const absRoot = path.resolve(rootDir);
    if (fs.existsSync(path.join(absRoot, R.orgs)))
        return true;
    if (fs.existsSync(path.join(absRoot, R.modules)))
        return true;

    // Корневая `#system` снаружи `$server` при наличии `$server/`
    if (fs.existsSync(path.join(absRoot, R.server)) && fs.existsSync(path.join(absRoot, '#system'))) {
        try {
            if (fs.readdirSync(path.join(absRoot, '#system')).length > 0)
                return true;
        }
        catch { /* ignore */ }
    }

    for (const rel of OBSOLETE_TYPIZER_DIRS) {
        if (fs.existsSync(path.join(absRoot, rel)))
            return true;
    }

    for (const top of [R.server, R.models, R.plugins, R.projects, R.users]) {
        if (hasAnySecretDir(path.join(absRoot, top)))
            return true;
    }

    const modelsRoot = path.join(absRoot, R.models);
    if (fs.existsSync(modelsRoot)) {
        try {
            for (const p of fs.readdirSync(modelsRoot, { withFileTypes: true })) {
                if (!p.isDirectory() || p.name.startsWith('$') || p.name.startsWith('#'))
                    continue;
                const clsFile = path.join(modelsRoot, p.name, T.provider, 'class.js');
                if (fs.existsSync(clsFile) && hasTopLevelProviderDisabled(fs.readFileSync(clsFile, 'utf8')))
                    return true;
            }
        }
        catch { /* ignore */ }
    }

    for (const oldName of Object.keys(PLUGIN_RENAME_MAP)) {
        if (isOldPluginDir(path.join(absRoot, R.plugins, oldName)))
            return true;
    }
    if (hasProjectMigrationTargets(path.join(absRoot, R.projects)))
        return true;
    if (hasOldSecurityMigration(absRoot, path.join(absRoot, R.server), path.join(absRoot, R.projects)))
        return true;
    return false;
}

/**
 * Безопасная идемпотентная миграция дерева под архитектуру v1.0.155+.
 * Не удаляет пользовательские папки, если они не опустели после переноса.
 */
export function migrateTreeSync(rootDir = '.', { dryRun = false } = {}) {
    const absRoot = path.resolve(rootDir);
    const report = {
        dryRun,
        movedModules: [],
        movedModels: [],
        movedOrgs: [],
        movedSystem: [],
        movedSecrets: [],
        convertedMcp: [],
        rewrittenFiles: 0,
        updatedDbRows: 0,
        migratedSecurity: 0,
    };

    const serverMetaDir = path.join(absRoot, R.server);
    const modelsDir = path.join(absRoot, R.models);
    const modulesDir = path.join(absRoot, R.modules);
    const pluginsDir = path.join(absRoot, R.plugins);
    const projsDir = path.join(absRoot, R.projects);
    const orgsDir = path.join(absRoot, R.orgs);

    // 1. Очистка лишних папок типизатора
    const orgTypeDir = path.join(serverMetaDir, T.folder, T.class, T.structure, T.organization);
    const projTypeDir = path.join(serverMetaDir, T.folder, T.class, T.structure, T.project);
    if (fs.existsSync(orgTypeDir) && fs.existsSync(projTypeDir) && !dryRun) {
        fs.rmSync(orgTypeDir, { recursive: true, force: true });
    }
    if (!dryRun) {
        for (const rel of OBSOLETE_TYPIZER_DIRS) {
            const abs = path.resolve(absRoot, rel);
            if (abs.startsWith(absRoot + path.sep + R.server + path.sep) && fs.existsSync(abs))
                fs.rmSync(abs, { recursive: true, force: true });
        }
    }

    // 2. Перенос корневого `#system` внутрь метапапки корня
    const rootSysSrc = path.join(absRoot, '#system');
    if (fs.existsSync(serverMetaDir) && fs.existsSync(rootSysSrc)) {
        const dstRootSys = path.join(serverMetaDir, '#system');
        if (mergeDirSafe(rootSysSrc, dstRootSys, dryRun, { overwrite: false }))
            report.movedSystem.push(`#system -> ${R.server}/#system`);
    }

    // 2.1. Старые типизаторы моделей, оставшиеся в корне `MODELS/$ai`, переносим в `$server/$folder/$class`.
    const providerTypeDst = path.join(serverMetaDir, T.folder, T.class, T.provider);
    const aiTypeDst = path.join(serverMetaDir, T.folder, T.class, T.ai);
    const oldModelsAiTypeDir = path.join(modelsDir, T.ai);
    if (fs.existsSync(oldModelsAiTypeDir)) {
        const oldProviderType = path.join(oldModelsAiTypeDir, T.folder, T.class, T.provider);
        const oldAiType = path.join(oldModelsAiTypeDir, T.folder, T.class, T.ai);
        if (fs.existsSync(oldProviderType))
            mergeDirSafe(oldProviderType, providerTypeDst, dryRun, { overwrite: false });
        if (fs.existsSync(oldAiType))
            mergeDirSafe(oldAiType, aiTypeDst, dryRun, { overwrite: false });
        removeIfEmpty(oldProviderType, dryRun);
        removeIfEmpty(oldAiType, dryRun);
        removeIfEmpty(path.join(oldModelsAiTypeDir, T.folder, T.class), dryRun);
        removeIfEmpty(path.join(oldModelsAiTypeDir, T.folder), dryRun);
        removeIfEmpty(oldModelsAiTypeDir, dryRun);
    }

    // 3. Миграция `MODULES/` -> `/MODELS/` и плоский `/PLUGINS/`
    if (fs.existsSync(modulesDir)) {
        // 3.1. MODULES/Модели/* -> MODELS/*
        const oldModelsDir = path.join(modulesDir, G.models);
        if (fs.existsSync(oldModelsDir)) {
            if (!dryRun)
                fs.mkdirSync(modelsDir, { recursive: true });
            const dstLocal = path.join(modelsDir, G.local);
            for (const e of fs.readdirSync(oldModelsDir, { withFileTypes: true })) {
                if (!e.isDirectory() || e.name.startsWith('$') || e.name.startsWith('#'))
                    continue;
                const src = path.join(oldModelsDir, e.name);
                if (e.name === G.local || e.name === G.halogen) {
                    if (migrateLocalProviderDir(src, dstLocal, dryRun))
                        report.movedModels.push(`${R.modules}/${G.models}/${e.name} -> ${R.models}/${G.local}`);
                    continue;
                }
                const dst = path.join(modelsDir, e.name);
                if (mergeDirSafe(src, dst, dryRun, { overwrite: false }))
                    report.movedModels.push(`${R.modules}/${G.models}/${e.name} -> ${R.models}/${e.name}`);
            }
            removeIfEmpty(oldModelsDir, dryRun);
        }

        // 3.2. Остальные подпапки и категории в MODULES -> плоский PLUGINS/<плагин>
        if (!dryRun)
            fs.mkdirSync(pluginsDir, { recursive: true });
        for (const e of fs.readdirSync(modulesDir, { withFileTypes: true })) {
            if (!e.isDirectory() || e.name.startsWith('$') || e.name.startsWith('#'))
                continue;
            if (e.name === G.models)
                continue;
            const entryPath = path.join(modulesDir, e.name);
            if (e.name === G.halogen) {
                const dstLocal = path.join(modelsDir, G.local);
                if (migrateLocalProviderDir(entryPath, dstLocal, dryRun))
                    report.movedModels.push(`${R.modules}/${G.halogen} -> ${R.models}/${G.local}`);
                removeIfEmpty(entryPath, dryRun);
                continue;
            }
            if (STANDARD_GROUPS.includes(e.name)) {
                const catName = e.name === G.marketplacesOld ? G.marketplacesNew : e.name;
                for (const sub of fs.readdirSync(entryPath, { withFileTypes: true })) {
                    if (!sub.isDirectory() || sub.name.startsWith('$') || sub.name.startsWith('#'))
                        continue;
                    const src = path.join(entryPath, sub.name);
                    const pluginName = renamedPlugin(sub.name);
                    const dst = path.join(pluginsDir, pluginName);
                    if (mergeDirSafe(src, dst, dryRun, { overwrite: false })) {
                        normalizePluginDir(dst, catName, dryRun);
                        report.movedModules.push(`${R.modules}/${e.name}/${sub.name} -> ${R.plugins}/${pluginName}`);
                    }
                }
                removeIfEmpty(entryPath, dryRun);
            }
            else {
                const pluginName = renamedPlugin(e.name);
                const dst = path.join(pluginsDir, pluginName);
                const catName = MODULE_GROUP_MAP[e.name] || '';
                if (mergeDirSafe(entryPath, dst, dryRun, { overwrite: false })) {
                    normalizePluginDir(dst, catName, dryRun);
                    report.movedModules.push(`${R.modules}/${e.name} -> ${R.plugins}/${pluginName}`);
                }
            }
        }
        // Удаляем MODULES, если кроме метапапки $domain ничего не осталось
        if (!dryRun && fs.existsSync(modulesDir)) {
            const rest = fs.readdirSync(modulesDir).filter(n => !n.startsWith('$'));
            if (rest.length === 0) {
                try { fs.rmSync(modulesDir, { recursive: true, force: true }); }
                catch { /* ignore */ }
            }
        }
    }

    // 3.3. Переименование уже плоских копий плагинов (/PLUGINS/Register -> Accounting)
    renameFlatPluginsInDir(pluginsDir, R.plugins, dryRun, report);

    // 4. Миграция `ORGANIZATIONS/` -> `PROJECTS/`
    if (fs.existsSync(orgsDir)) {
        if (!dryRun)
            fs.mkdirSync(projsDir, { recursive: true });
        for (const e of fs.readdirSync(orgsDir, { withFileTypes: true })) {
            if (e.name === T.domain) {
                if (!dryRun && fs.existsSync(path.join(projsDir, T.domain)))
                    fs.rmSync(path.join(orgsDir, e.name), { recursive: true, force: true });
                continue;
            }
            if (!e.isDirectory() || e.name.startsWith('$') || e.name.startsWith('#'))
                continue;
            const src = path.join(orgsDir, e.name);
            const dst = path.join(projsDir, e.name);
            if (mergeDirSafe(src, dst, dryRun)) {
                report.movedOrgs.push(e.name);
                const oldMeta = path.join(dst, T.organization);
                const newMeta = path.join(dst, T.project);
                if (fs.existsSync(oldMeta))
                    mergeDirSafe(oldMeta, newMeta, dryRun);
            }
        }
        removeIfEmpty(orgsDir, dryRun);
    }

    // 4.1. Очистка случайного disabled у провайдеров /MODELS/*/$provider/class.js
    if (fs.existsSync(modelsDir)) {
        for (const p of fs.readdirSync(modelsDir, { withFileTypes: true })) {
            if (!p.isDirectory() || p.name.startsWith('$') || p.name.startsWith('#'))
                continue;
            const clsFile = path.join(modelsDir, p.name, T.provider, 'class.js');
            if (!fs.existsSync(clsFile))
                continue;
            try {
                const orig = fs.readFileSync(clsFile, 'utf8');
                if (hasTopLevelProviderDisabled(orig)) {
                    const next = stripTopLevelProviderDisabled(orig);
                    if (next !== orig) {
                        report.rewrittenFiles++;
                        if (!dryRun)
                            fs.writeFileSync(clsFile, next, 'utf8');
                    }
                }
            }
            catch { /* ignore */ }
        }
    }

    // 5. Миграция внутри проектов (`$organization` -> `$project`, `MODULES/` и `PLUGINS/` -> напрямую в `<Проект>/<плагин>`)
    const migrateProjectDir = (pDir, relLabel, depth = 0) => {
        if (depth > 5)
            return;
        const oldMeta = path.join(pDir, T.organization);
        const newMeta = path.join(pDir, T.project);
        if (fs.existsSync(oldMeta))
            mergeDirSafe(oldMeta, newMeta, dryRun);

        // Уже плоские копии переименованных плагинов внутри проекта и подпроектов.
        renameFlatPluginsInDir(pDir, relLabel, dryRun, report);

        for (const boxName of [R.modules, R.plugins]) {
            const boxDir = path.join(pDir, boxName);
            if (!fs.existsSync(boxDir))
                continue;
            for (const me of fs.readdirSync(boxDir, { withFileTypes: true })) {
                if (!me.isDirectory() || me.name.startsWith('$') || me.name.startsWith('#'))
                    continue;
                const entryPath = path.join(boxDir, me.name);
                if (STANDARD_GROUPS.includes(me.name)) {
                    for (const sub of fs.readdirSync(entryPath, { withFileTypes: true })) {
                        if (!sub.isDirectory() || sub.name.startsWith('$') || sub.name.startsWith('#'))
                            continue;
                        const pluginName = renamedPlugin(sub.name);
                        const dst = path.join(pDir, pluginName);
                        if (mergeDirSafe(path.join(entryPath, sub.name), dst, dryRun, { overwrite: false })) {
                            normalizePluginDir(dst, me.name === G.marketplacesOld ? G.marketplacesNew : me.name, dryRun);
                            report.movedModules.push(`${relLabel}/${boxName}/${me.name}/${sub.name} -> ${relLabel}/${pluginName}`);
                        }
                    }
                    removeIfEmpty(entryPath, dryRun);
                }
                else {
                    const pluginName = renamedPlugin(me.name);
                    const dst = path.join(pDir, pluginName);
                    if (mergeDirSafe(entryPath, dst, dryRun, { overwrite: false })) {
                        normalizePluginDir(dst, MODULE_GROUP_MAP[me.name] || '', dryRun);
                        report.movedModules.push(`${relLabel}/${boxName}/${me.name} -> ${relLabel}/${pluginName}`);
                    }
                }
            }
            if (!dryRun && fs.existsSync(boxDir)) {
                const rest = fs.readdirSync(boxDir).filter(n => !n.startsWith('$'));
                if (rest.length === 0) {
                    try { fs.rmSync(boxDir, { recursive: true, force: true }); }
                    catch { /* ignore */ }
                }
            }
        }

        const dbPath = path.join(pDir, T.project, '#system', 'work.db');
        report.updatedDbRows += migrateSqliteDb(dbPath, dryRun);

        // Рекурсивный обход вложенных подпроектов ($project)
        for (const sub of fs.readdirSync(pDir, { withFileTypes: true })) {
            if (!sub.isDirectory() || sub.name.startsWith('$') || sub.name.startsWith('#') || sub.name.startsWith('.'))
                continue;
            const subDir = path.join(pDir, sub.name);
            if (fs.existsSync(path.join(subDir, T.project)) || fs.existsSync(path.join(subDir, T.organization)))
                migrateProjectDir(subDir, `${relLabel}/${sub.name}`, depth + 1);
        }
    };

    if (fs.existsSync(projsDir)) {
        for (const proj of fs.readdirSync(projsDir, { withFileTypes: true })) {
            if (!proj.isDirectory() || proj.name.startsWith('$') || proj.name.startsWith('#'))
                continue;
            migrateProjectDir(path.join(projsDir, proj.name), proj.name, 0);
        }
    }

    // 6. Объединение всех `**/#secret/` -> `**/#system/`
    for (const top of [serverMetaDir, modelsDir, pluginsDir, projsDir, path.join(absRoot, R.users)]) {
        migrateSecretDirsInTree(top, dryRun, report);
    }

    // 6.1. Перенос прежних назначений `#security.USER`/`DELEGATE` в `BOSS`/`USERS` и журнал замещений.
    report.migratedSecurity += migrateAllOldSecurity(absRoot, serverMetaDir, projsDir, dryRun);

    // 7. Переписывание прежних путей `/MODULES/...` -> `/PLUGINS/...` и `/MODELS/...`
    report.rewrittenFiles += rewriteTextFilesInDir(pluginsDir, dryRun);
    report.rewrittenFiles += rewriteTextFilesInDir(projsDir, dryRun);
    if (!dryRun) {
        report.repairedStubAncestors = repairProjectModuleStubAncestorsSync(absRoot);
        report.repairedStubLabels = repairProjectModuleStubLabelsSync(absRoot);
    }
    report.rewrittenFiles += rewriteTextFilesInDir(path.join(absRoot, R.users), dryRun);

    const sysSettings = path.join(serverMetaDir, '#system', 'settings.json');
    if (fs.existsSync(sysSettings)) {
        const orig = fs.readFileSync(sysSettings, 'utf8');
        const next = rewriteWorkPaths(orig);
        if (next !== orig) {
            report.rewrittenFiles++;
            if (!dryRun)
                fs.writeFileSync(sysSettings, next, 'utf8');
        }
    }

    const rootDb = path.join(absRoot, '.data', 'work.db');
    if (fs.existsSync(rootDb))
        report.updatedDbRows += migrateSqliteDb(rootDb, dryRun);

    return report;
}
