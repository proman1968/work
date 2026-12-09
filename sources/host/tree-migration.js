/**
 * Безопасная идемпотентная миграция дерева WORK под актуальную архитектуру (v1.0.93+):
 *  - перенос старых корней и плоских модулей по группам;
 *  - бережное слияние локальных моделей без затирания актуального провайдера;
 *  - переписывание путей в текстовых файлах и SQLite work.db.
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { repairProjectModuleStubLabelsSync } from '../server/class/scaffold.js';

const CFG = JSON.parse(fs.readFileSync(new URL('./tree-migration.json', import.meta.url), 'utf8'));

export const MODULE_GROUP_MAP = Object.freeze(CFG.moduleGroupMap);
export const STANDARD_GROUPS = Object.freeze(CFG.standardGroups);

const R = CFG.roots;
const G = CFG.groups;
const T = CFG.types;
const RUNTIME_SUBDIRS = new Set(CFG.runtimeSubdirs);
const OBSOLETE_TYPIZER_DIRS = Array.isArray(CFG.obsoleteTypizerDirs) ? CFG.obsoleteTypizerDirs : [];
const SKIP_TEXT_DIRS = new Set(['node_modules', '.git', '.svn', '#weights', '#runtime', '#datasets', '#cache', '#tmp', '.RAG', 'logs', 'history']);

const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const RE_ORG_PATH = new RegExp(`\\/${escapeRe(R.orgs)}(?=\\/|$|['"\`\\s),;\\]}])`, 'g');
const RE_ORG_TYPE = new RegExp(`(?<![A-Za-z0-9_])${escapeRe(T.organization)}(?![A-Za-z0-9_])`, 'g');
const RE_MODELS_PATH = new RegExp(`\\/${escapeRe(R.models)}(?=\\/|$|['"\`\\s),;\\]}])`, 'g');
const RE_MP_PATH = new RegExp(`\\/${escapeRe(R.modules)}\\/${escapeRe(G.marketplacesOld)}(?=\\/|$|['"\`\\s),;\\]}])`, 'g');
const MODULE_REWRITE_RULES = Object.entries(MODULE_GROUP_MAP).map(([modId, group]) => ({
    re: new RegExp(`(^|['"\`\\s(\\[{,:])(\\/${escapeRe(R.modules)}\\/)${escapeRe(modId)}(?=\\/|$|['"\`\\s),;\\]}])`, 'g'),
    replacement: `$1$2${group}/${modId}`,
}));
const STANDARD_GROUPS_RE = STANDARD_GROUPS.map(escapeRe).join('|');
const RE_PROJECT_MODULE_GROUP = new RegExp(
    `(\\/${escapeRe(R.projects)}\\/[^/'"\`\\r\\n]+\\/${escapeRe(R.modules)}\\/)(?:${STANDARD_GROUPS_RE})\\/(?=[^/$#])`,
    'g'
);

/** Переписать прежние WORK-пути внутри текста. */
export function rewriteWorkPaths(text) {
    if (typeof text !== 'string' || !text)
        return text;
    let out = text;
    out = out.replace(RE_ORG_PATH, '/' + R.projects);
    out = out.replace(RE_ORG_TYPE, T.project);
    out = out.replace(RE_MODELS_PATH, `/${R.modules}/${G.models}`);
    out = out.replace(RE_MP_PATH, `/${R.modules}/${G.marketplacesNew}`);
    for (const { re, replacement } of MODULE_REWRITE_RULES)
        out = out.replace(re, replacement);
    out = out.replace(RE_PROJECT_MODULE_GROUP, '$1');
    return out;
}

function isDirEmptyOrMetaOnly(dir) {
    if (!fs.existsSync(dir))
        return true;
    return fs.readdirSync(dir, { withFileTypes: true }).length === 0;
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
            fs.cpSync(src, dst, { recursive: true });
            fs.rmSync(src, { recursive: true, force: true });
            return true;
        }
    }

    let movedAny = false;
    for (const e of fs.readdirSync(src, { withFileTypes: true })) {
        if (skipNames && skipNames.has(e.name))
            continue;
        const s = path.join(src, e.name);
        const d = path.join(dst, e.name);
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
                }
                catch {
                    fs.copyFileSync(s, d);
                    fs.rmSync(s, { force: true });
                }
                movedAny = true;
            }
            else {
                try {
                    const sb = fs.readFileSync(s);
                    const db = fs.readFileSync(d);
                    if (sb.equals(db))
                        fs.rmSync(s, { force: true });
                }
                catch { /* оставляем на месте */ }
            }
        }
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
                for (const sub of fs.readdirSync(s, { withFileTypes: true })) {
                    if (!sub.isDirectory() && fs.existsSync(path.join(d, sub.name))) {
                        fs.rmSync(path.join(s, sub.name), { force: true });
                    }
                    else if (sub.name === 'handlers' && fs.existsSync(path.join(d, 'handlers'))) {
                        fs.rmSync(path.join(s, sub.name), { recursive: true, force: true });
                    }
                    else if (sub.name === T.folder && fs.existsSync(path.join(d, T.folder))) {
                        fs.rmSync(path.join(s, sub.name), { recursive: true, force: true });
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
            fs.renameSync(s, d);
            changed = true;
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
        for (const e of fs.readdirSync(cur, { withFileTypes: true })) {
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

function isMcpModuleDir(modDir) {
    const cls = path.join(modDir, T.module, 'class.js');
    if (!fs.existsSync(cls))
        return false;
    try {
        return /\bmcp\s*:\s*\{/.test(fs.readFileSync(cls, 'utf8'));
    }
    catch {
        return false;
    }
}

/** Быстрая O(1) проверка — нужна ли миграция раскладки на диске. */
export function needsTreeMigration(rootDir = '.') {
    const absRoot = path.resolve(rootDir);
    if (fs.existsSync(path.join(absRoot, R.models)))
        return true;
    if (fs.existsSync(path.join(absRoot, R.orgs)))
        return true;
    for (const rel of OBSOLETE_TYPIZER_DIRS) {
        if (fs.existsSync(path.join(absRoot, rel)))
            return true;
    }

    const modulesDir = path.join(absRoot, R.modules);
    if (fs.existsSync(modulesDir)) {
        if (fs.existsSync(path.join(modulesDir, G.marketplacesOld)) || fs.existsSync(path.join(modulesDir, G.halogen)))
            return true;
        if (fs.existsSync(path.join(modulesDir, G.models, G.halogen)))
            return true;
        try {
            for (const e of fs.readdirSync(modulesDir, { withFileTypes: true })) {
                if (e.isDirectory() && MODULE_GROUP_MAP[e.name])
                    return true;
            }
        }
        catch { /* ignore */ }
    }

    const projsDir = path.join(absRoot, R.projects);
    if (fs.existsSync(projsDir)) {
        try {
            for (const p of fs.readdirSync(projsDir, { withFileTypes: true })) {
                if (!p.isDirectory() || p.name.startsWith('$') || p.name.startsWith('#'))
                    continue;
                const pDir = path.join(projsDir, p.name);
                if (fs.existsSync(path.join(pDir, T.organization)))
                    return true;
                const pMods = path.join(pDir, R.modules);
                if (fs.existsSync(pMods)) {
                    for (const me of fs.readdirSync(pMods, { withFileTypes: true })) {
                        if (me.isDirectory() && STANDARD_GROUPS.includes(me.name))
                            return true;
                    }
                }
            }
        }
        catch { /* ignore */ }
    }
    return false;
}

/**
 * Безопасная идемпотентная миграция дерева под архитектуру v1.0.93+.
 * Не удаляет пользовательские папки, если они не опустели после переноса.
 */
export function migrateTreeSync(rootDir = '.', { dryRun = false } = {}) {
    const absRoot = path.resolve(rootDir);
    const report = {
        dryRun,
        movedModules: [],
        movedModels: [],
        movedOrgs: [],
        convertedMcp: [],
        rewrittenFiles: 0,
        updatedDbRows: 0,
    };

    const modelsDir = path.join(absRoot, R.models);
    const modulesDir = path.join(absRoot, R.modules);
    const projsDir = path.join(absRoot, R.projects);
    const orgsDir = path.join(absRoot, R.orgs);

    const orgTypeDir = path.join(absRoot, R.server, T.folder, T.class, T.structure, T.organization);
    const projTypeDir = path.join(absRoot, R.server, T.folder, T.class, T.structure, T.project);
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

    const modTypeDir = path.join(absRoot, R.server, T.folder, T.class, T.module);
    const providerTypeDst = path.join(modTypeDir, T.provider);
    const aiTypeDst = path.join(providerTypeDst, T.folder, T.class, T.ai);
    const oldModelsAiTypeDir = path.join(modelsDir, T.ai);
    if (fs.existsSync(oldModelsAiTypeDir)) {
        const oldProviderType = path.join(oldModelsAiTypeDir, T.folder, T.class, T.provider);
        const oldAiType = path.join(oldModelsAiTypeDir, T.folder, T.class, T.ai);
        if (fs.existsSync(oldProviderType))
            mergeDirSafe(oldProviderType, providerTypeDst, dryRun, { overwrite: false });
        if (fs.existsSync(oldAiType))
            mergeDirSafe(oldAiType, aiTypeDst, dryRun, { overwrite: false });
        if (!dryRun && fs.existsSync(providerTypeDst))
            fs.rmSync(oldModelsAiTypeDir, { recursive: true, force: true });
    }

    if (fs.existsSync(modulesDir) || fs.existsSync(modelsDir)) {
        if (!dryRun)
            fs.mkdirSync(modulesDir, { recursive: true });
        for (const g of STANDARD_GROUPS) {
            const gDir = path.join(modulesDir, g);
            if (!fs.existsSync(gDir) && !dryRun)
                fs.mkdirSync(gDir, { recursive: true });
        }

        const oldMpDir = path.join(modulesDir, G.marketplacesOld);
        if (fs.existsSync(oldMpDir)) {
            for (const e of fs.readdirSync(oldMpDir, { withFileTypes: true })) {
                if (!e.isDirectory() || e.name.startsWith('$'))
                    continue;
                if (mergeDirSafe(path.join(oldMpDir, e.name), path.join(modulesDir, G.marketplacesNew, e.name), dryRun))
                    report.movedModules.push(`${G.marketplacesOld}/${e.name} -> ${G.marketplacesNew}/${e.name}`);
            }
            if (!dryRun && isDirEmptyOrMetaOnly(oldMpDir))
                fs.rmSync(oldMpDir, { recursive: true, force: true });
            else if (!dryRun) {
                const rest = fs.readdirSync(oldMpDir).filter(n => !n.startsWith('$'));
                if (rest.length === 0)
                    fs.rmSync(oldMpDir, { recursive: true, force: true });
            }
        }

        if (fs.existsSync(modulesDir)) {
            for (const e of fs.readdirSync(modulesDir, { withFileTypes: true })) {
                if (!e.isDirectory() || e.name.startsWith('$') || e.name.startsWith('#'))
                    continue;
                if (STANDARD_GROUPS.includes(e.name))
                    continue;
                const src = path.join(modulesDir, e.name);
                let group = MODULE_GROUP_MAP[e.name];
                if (!group && (e.name.startsWith('plugin-') || isMcpModuleDir(src)))
                    group = G.mcp;
                if (!group)
                    continue;
                const dst = path.join(modulesDir, group, e.name);
                if (mergeDirSafe(src, dst, dryRun))
                    report.movedModules.push(`${e.name} -> ${group}/${e.name}`);
            }
        }

        const isLocalModelsProviderDir = (dir) => {
            try {
                for (const sub of fs.readdirSync(dir, { withFileTypes: true })) {
                    if (!sub.isDirectory() || sub.name.startsWith('$') || sub.name.startsWith('#'))
                        continue;
                    const subDir = path.join(dir, sub.name);
                    if (fs.existsSync(path.join(subDir, T.ai, '#weights')) || fs.existsSync(path.join(subDir, '#weights')))
                        return true;
                }
            }
            catch { /* ignore */ }
            return false;
        };
        const dstLocal = path.join(modulesDir, G.models, G.local);
        if (fs.existsSync(modelsDir)) {
            for (const e of fs.readdirSync(modelsDir, { withFileTypes: true })) {
                if (!e.isDirectory() || e.name.startsWith('$') || e.name.startsWith('#'))
                    continue;
                const src = path.join(modelsDir, e.name);
                if (e.name === G.local || e.name === G.halogen || isLocalModelsProviderDir(src)) {
                    if (migrateLocalProviderDir(src, dstLocal, dryRun))
                        report.movedModels.push(`${R.models}/${e.name} -> ${R.modules}/${G.models}/${G.local}`);
                    continue;
                }
                const dst = path.join(modulesDir, G.models, e.name);
                if (mergeDirSafe(src, dst, dryRun))
                    report.movedModels.push(`${R.models}/${e.name} -> ${R.modules}/${G.models}/${e.name}`);
            }
            removeIfEmpty(modelsDir, dryRun);
        }

        for (const oldHal of [path.join(modulesDir, G.halogen), path.join(modulesDir, G.models, G.halogen)]) {
            if (fs.existsSync(oldHal)) {
                if (migrateLocalProviderDir(oldHal, dstLocal, dryRun))
                    report.movedModels.push(`${path.relative(absRoot, oldHal)} -> ${R.modules}/${G.models}/${G.local}`);
                removeIfEmpty(oldHal, dryRun);
            }
        }

        for (const g of STANDARD_GROUPS) {
            const gDir = path.join(modulesDir, g);
            if (!fs.existsSync(gDir))
                continue;
            for (const e of fs.readdirSync(gDir, { withFileTypes: true })) {
                if (!e.isDirectory() || e.name.startsWith('$'))
                    continue;
                const modDir = path.join(gDir, e.name);
                if (isMcpModuleDir(modDir)) {
                    const srcMeta = path.join(modDir, T.module);
                    const dstMeta = path.join(modDir, T.mcp);
                    if (mergeDirSafe(srcMeta, dstMeta, dryRun))
                        report.convertedMcp.push(`${g}/${e.name}`);
                }
            }
        }
    }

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

    if (fs.existsSync(projsDir)) {
        for (const proj of fs.readdirSync(projsDir, { withFileTypes: true })) {
            if (!proj.isDirectory() || proj.name.startsWith('$') || proj.name.startsWith('#'))
                continue;
            const pDir = path.join(projsDir, proj.name);
            const oldMeta = path.join(pDir, T.organization);
            const newMeta = path.join(pDir, T.project);
            if (fs.existsSync(oldMeta))
                mergeDirSafe(oldMeta, newMeta, dryRun);

            const pMods = path.join(pDir, R.modules);
            if (fs.existsSync(pMods)) {
                for (const gName of STANDARD_GROUPS) {
                    const gDir = path.join(pMods, gName);
                    if (!fs.existsSync(gDir))
                        continue;
                    for (const sub of fs.readdirSync(gDir, { withFileTypes: true })) {
                        if (!sub.isDirectory() || sub.name.startsWith('$') || sub.name.startsWith('#'))
                            continue;
                        if (mergeDirSafe(path.join(gDir, sub.name), path.join(pMods, sub.name), dryRun))
                            report.movedModules.push(`${proj.name}/MODULES/${gName}/${sub.name} -> ${proj.name}/MODULES/${sub.name}`);
                    }
                    if (!dryRun) {
                        const rest = fs.readdirSync(gDir).filter(n => !n.startsWith('$'));
                        if (rest.length === 0)
                            fs.rmSync(gDir, { recursive: true, force: true });
                    }
                }
                const domCls = path.join(pMods, T.domain, 'class.js');
                if (!dryRun && fs.existsSync(domCls)) {
                    const orig = fs.readFileSync(domCls, 'utf8');
                    if (!/\ballowTypes\b/.test(orig) || !/\bmainTreeChildren\b/.test(orig) || /icon\s*:\s*['"]odant:folder['"]/.test(orig) || !/\bcolor\s*:/.test(orig)) {
                        fs.writeFileSync(domCls, `export default {\n    label: 'Модули',\n    icon: 'odant:module',\n    color: 'magenta',\n    allowTypes: '${T.module} ${T.mcp}',\n    mainTreeChildren: ['${T.module}', '${T.mcp}', '${T.provider}'],\n}\n`, 'utf8');
                    }
                }
            }

            const dbPath = path.join(pDir, T.project, '#system', 'work.db');
            report.updatedDbRows += migrateSqliteDb(dbPath, dryRun);
        }
    }

    report.rewrittenFiles += rewriteTextFilesInDir(modulesDir, dryRun);
    report.rewrittenFiles += rewriteTextFilesInDir(projsDir, dryRun);
    if (!dryRun)
        report.repairedStubLabels = repairProjectModuleStubLabelsSync(absRoot);
    report.rewrittenFiles += rewriteTextFilesInDir(path.join(absRoot, R.users), dryRun);
    report.rewrittenFiles += rewriteTextFilesInDir(providerTypeDst, dryRun);

    const sysSettings = path.join(absRoot, '#system', 'settings.json');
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
