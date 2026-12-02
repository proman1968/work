/**
 * Одноразовая миграция дерева WORK под архитектуру:
 *  - ORGANIZATIONS/ + $organization → PROJECTS/ + $project
 *  - MODELS/ → MODULES/Модели/ ($provider — подтип $module, $ai внутри $provider/$folder/$class/$ai)
 *  - /MODULES → 7 обычных папок-групп на русском (Модели, Поиск, Данные, Коннекторы, Маркетплейсы, Учёт и процессы, MCP)
 *  - MCP-модули (с полем `mcp:`) → метапапка $mcp (подтип $module)
 *  - Переписывание путей в *.js, *.json, *.md и SQLite-базах work.db
 *
 * Запуск:
 *   node scripts/migrate-tree.mjs [--dry-run] [--root <dir>]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

export const MODULE_GROUP_MAP = Object.freeze({
    // Поиск
    DuckDuckGo: 'Поиск',
    SearXNG: 'Поиск',
    Yandex: 'Поиск',
    // Данные
    CBR: 'Данные',
    DaData: 'Данные',
    Geo: 'Данные',
    KLADR: 'Данные',
    RuCalendar: 'Данные',
    Weather: 'Данные',
    // Коннекторы
    '1C': 'Коннекторы',
    '2GIS': 'Коннекторы',
    Bitrix24: 'Коннекторы',
    Telegram: 'Коннекторы',
    YandexDisk: 'Коннекторы',
    // Маркетплейсы (раньше лежали в MODULES/Marketplaces/*)
    Ozon: 'Маркетплейсы',
    Wildberries: 'Маркетплейсы',
    YandexMarket: 'Маркетплейсы',
    // Учёт и процессы
    Register: 'Учёт и процессы',
    Process: 'Учёт и процессы',
});

export const STANDARD_GROUPS = Object.freeze([
    'Модели',
    'Поиск',
    'Данные',
    'Коннекторы',
    'Маркетплейсы',
    'Учёт и процессы',
    'MCP',
]);

const SKIP_DIRS = new Set(['node_modules', '.git', '.svn', '#weights', '#runtime', '#datasets', '.RAG', 'logs', 'history']);

/** Переписать старые WORK-пути внутри текста. */
export function rewriteWorkPaths(text) {
    if (typeof text !== 'string' || !text)
        return text;
    let out = text;

    // 1. /ORGANIZATIONS → /PROJECTS и $organization → $project
    out = out.replace(/\/ORGANIZATIONS(?=\/|$|['"`\s),;\]}])/g, '/PROJECTS');
    out = out.replace(/(?<![A-Za-z0-9_])\$organization(?![A-Za-z0-9_])/g, '$project');

    // 2. /MODELS → /MODULES/Модели
    out = out.replace(/\/MODELS(?=\/|$|['"`\s),;\]}])/g, '/MODULES/Модели');

    // 3. /MODULES/Marketplaces/<id> → /MODULES/Маркетплейсы/<id>
    out = out.replace(/\/MODULES\/Marketplaces(?=\/|$|['"`\s),;\]}])/g, '/MODULES/Маркетплейсы');

    // 4. Плоские /MODULES/<modId> → /MODULES/<группа>/<modId> (и внутри PROJECTS/<p>/MODULES/<modId>)
    for (const [modId, group] of Object.entries(MODULE_GROUP_MAP)) {
        const esc = modId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const re = new RegExp(`(\\/MODULES\\/)${esc}(?=\\/|$|['"\`\\s),;\\]}])`, 'g');
        out = out.replace(re, `$1${group}/${modId}`);
    }

    return out;
}

function moveDirSafe(src, dst, dryRun) {
    if (!fs.existsSync(src))
        return false;
    if (src === dst)
        return false;
    if (dryRun) {
        console.log('[dry-run] mv', src, '->', dst);
        return true;
    }
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    if (fs.existsSync(dst)) {
        // Сливаем содержимое рекурсивно, не затирая существующие файлы в dst без нужды
        for (const e of fs.readdirSync(src, { withFileTypes: true })) {
            const s = path.join(src, e.name);
            const d = path.join(dst, e.name);
            if (e.isDirectory())
                moveDirSafe(s, d, dryRun);
            else if (!fs.existsSync(d))
                fs.renameSync(s, d);
        }
        fs.rmSync(src, { recursive: true, force: true });
        return true;
    }
    try {
        fs.renameSync(src, dst);
    }
    catch {
        fs.cpSync(src, dst, { recursive: true });
        fs.rmSync(src, { recursive: true, force: true });
    }
    return true;
}

function rewriteTextFilesInDir(dir, dryRun) {
    if (!fs.existsSync(dir))
        return 0;
    let changed = 0;
    const walk = (cur) => {
        for (const e of fs.readdirSync(cur, { withFileTypes: true })) {
            if (SKIP_DIRS.has(e.name))
                continue;
            const full = path.join(cur, e.name);
            if (e.isDirectory()) {
                walk(full);
            }
            else if (/\.(js|mjs|json|md)$/.test(e.name)) {
                const stat = fs.statSync(full);
                if (stat.size > 2 * 1024 * 1024)
                    continue;
                const orig = fs.readFileSync(full, 'utf8');
                const next = rewriteWorkPaths(orig);
                if (next !== orig) {
                    changed++;
                    if (!dryRun)
                        fs.writeFileSync(full, next, 'utf8');
                    else
                        console.log('[dry-run] rewrite', full);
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
    if (dryRun) {
        console.log('[dry-run] sqlite:', dbPath);
        return 1;
    }
    const db = new DatabaseSync(dbPath);
    let updatedRows = 0;
    try {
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
                            // Строка с мигрированным ключом уже существует — удаляем дубликат со старым путём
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
    catch (e) {
        try { db.exec('ROLLBACK;'); } catch { /* ignore */ }
        throw e;
    }
    finally {
        db.close();
    }
    return updatedRows;
}

function isMcpModuleDir(modDir) {
    const clsFile = path.join(modDir, '$module', 'class.js');
    if (!fs.existsSync(clsFile))
        return false;
    const text = fs.readFileSync(clsFile, 'utf8');
    return /\bmcp\s*:/.test(text);
}

export function migrateTree(rootDir = process.cwd(), { dryRun = false } = {}) {
    const absRoot = path.resolve(rootDir);
    const report = {
        movedOrgs: [],
        movedModules: [],
        movedModels: [],
        convertedMcp: [],
        rewrittenFiles: 0,
        updatedDbRows: 0,
    };

    // 1. Типы: site из $organization → $project (если ещё не перенесён) и удаление $organization
    const orgTypeDir = path.join(absRoot, '$server', '$folder', '$class', '$structure', '$organization');
    const projTypeDir = path.join(absRoot, '$server', '$folder', '$class', '$structure', '$project');
    const orgSite = path.join(orgTypeDir, 'handlers', 'pages', 'site', '$handler', 'class.js');
    const projSite = path.join(projTypeDir, 'handlers', 'pages', 'site', '$handler', 'class.js');
    if (fs.existsSync(orgSite) && !fs.existsSync(projSite)) {
        if (!dryRun) {
            fs.mkdirSync(path.dirname(projSite), { recursive: true });
            let code = fs.readFileSync(orgSite, 'utf8');
            code = code
                .replace(/\$organization/g, '$project')
                .replace(/'организация'/g, "'проект'");
            fs.writeFileSync(projSite, code, 'utf8');
        }
        else {
            console.log('[dry-run] copy site handler to $project');
        }
    }
    if (fs.existsSync(orgTypeDir)) {
        if (!dryRun)
            fs.rmSync(orgTypeDir, { recursive: true, force: true });
        else
            console.log('[dry-run] rm', orgTypeDir);
    }

    // 2. Типы: MODELS/$ai/$folder/$class/$provider и $ai → $server/$folder/$class/$module/$provider
    const modelsDir = path.join(absRoot, 'MODELS');
    const modTypeDir = path.join(absRoot, '$server', '$folder', '$class', '$module');
    const providerTypeDst = path.join(modTypeDir, '$provider');
    const aiTypeDst = path.join(providerTypeDst, '$folder', '$class', '$ai');

    const oldProviderType = path.join(modelsDir, '$ai', '$folder', '$class', '$provider');
    const oldAiType = path.join(modelsDir, '$ai', '$folder', '$class', '$ai');
    if (fs.existsSync(oldProviderType))
        moveDirSafe(oldProviderType, providerTypeDst, dryRun);
    if (fs.existsSync(oldAiType))
        moveDirSafe(oldAiType, aiTypeDst, dryRun);

    // 3. Создаём 7 стандартных обычных папок-групп в /MODULES
    const modulesDir = path.join(absRoot, 'MODULES');
    if (fs.existsSync(modulesDir)) {
        for (const g of STANDARD_GROUPS) {
            const gDir = path.join(modulesDir, g);
            if (!fs.existsSync(gDir) && !dryRun)
                fs.mkdirSync(gDir, { recursive: true });
        }

        // 3a. Marketplaces/* → Маркетплейсы/* (убираем $domain)
        const oldMpDir = path.join(modulesDir, 'Marketplaces');
        if (fs.existsSync(oldMpDir)) {
            for (const e of fs.readdirSync(oldMpDir, { withFileTypes: true })) {
                if (!e.isDirectory() || e.name.startsWith('$'))
                    continue;
                const src = path.join(oldMpDir, e.name);
                const dst = path.join(modulesDir, 'Маркетплейсы', e.name);
                if (moveDirSafe(src, dst, dryRun))
                    report.movedModules.push(`Marketplaces/${e.name} -> Маркетплейсы/${e.name}`);
            }
            if (!dryRun)
                fs.rmSync(oldMpDir, { recursive: true, force: true });
        }

        // 3b. Раскладываем остальные корневые модули в /MODULES по группам
        for (const e of fs.readdirSync(modulesDir, { withFileTypes: true })) {
            if (!e.isDirectory() || e.name.startsWith('$') || e.name.startsWith('#'))
                continue;
            if (STANDARD_GROUPS.includes(e.name))
                continue;
            const src = path.join(modulesDir, e.name);
            let group = MODULE_GROUP_MAP[e.name];
            if (!group) {
                if (e.name.startsWith('plugin-') || isMcpModuleDir(src))
                    group = 'MCP';
                else
                    continue;
            }
            const dst = path.join(modulesDir, group, e.name);
            if (moveDirSafe(src, dst, dryRun))
                report.movedModules.push(`${e.name} -> ${group}/${e.name}`);
        }

        // 3c. Переносим провайдеров из MODELS/* в MODULES/Модели/*
        if (fs.existsSync(modelsDir)) {
            for (const e of fs.readdirSync(modelsDir, { withFileTypes: true })) {
                if (!e.isDirectory() || e.name.startsWith('$') || e.name.startsWith('#'))
                    continue;
                const src = path.join(modelsDir, e.name);
                const dst = path.join(modulesDir, 'Модели', e.name);
                if (moveDirSafe(src, dst, dryRun))
                    report.movedModels.push(`MODELS/${e.name} -> MODULES/Модели/${e.name}`);
            }
            if (!dryRun)
                fs.rmSync(modelsDir, { recursive: true, force: true });
        }

        // 3d. Переводим MCP-модули ($module с полем `mcp:`) на подтип $mcp
        for (const g of STANDARD_GROUPS) {
            const gDir = path.join(modulesDir, g);
            if (!fs.existsSync(gDir))
                continue;
            for (const e of fs.readdirSync(gDir, { withFileTypes: true })) {
                if (!e.isDirectory() || e.name.startsWith('$'))
                    continue;
                const modDir = path.join(gDir, e.name);
                if (isMcpModuleDir(modDir)) {
                    const srcMeta = path.join(modDir, '$module');
                    const dstMeta = path.join(modDir, '$mcp');
                    if (moveDirSafe(srcMeta, dstMeta, dryRun))
                        report.convertedMcp.push(`${g}/${e.name}`);
                }
            }
        }
    }

    // 4. Переносим ORGANIZATIONS/* → PROJECTS/* и меняем $organization → $project
    const orgsDir = path.join(absRoot, 'ORGANIZATIONS');
    const projsDir = path.join(absRoot, 'PROJECTS');
    if (fs.existsSync(orgsDir)) {
        if (!dryRun)
            fs.mkdirSync(projsDir, { recursive: true });
        for (const e of fs.readdirSync(orgsDir, { withFileTypes: true })) {
            if (!e.isDirectory() || e.name.startsWith('$') || e.name.startsWith('#'))
                continue;
            const src = path.join(orgsDir, e.name);
            const dst = path.join(projsDir, e.name);
            if (moveDirSafe(src, dst, dryRun)) {
                report.movedOrgs.push(e.name);
                const oldMeta = path.join(dst, '$organization');
                const newMeta = path.join(dst, '$project');
                if (fs.existsSync(oldMeta))
                    moveDirSafe(oldMeta, newMeta, dryRun);
            }
        }
        if (!dryRun)
            fs.rmSync(orgsDir, { recursive: true, force: true });
    }

    // 5. Внутри каждого проекта в PROJECTS/*/MODULES раскладываем плоские модули по группам
    if (fs.existsSync(projsDir)) {
        for (const proj of fs.readdirSync(projsDir, { withFileTypes: true })) {
            if (!proj.isDirectory() || proj.name.startsWith('$') || proj.name.startsWith('#'))
                continue;
            const pDir = path.join(projsDir, proj.name);
            // Если вдруг осталась метапапка $organization
            const oldMeta = path.join(pDir, '$organization');
            const newMeta = path.join(pDir, '$project');
            if (fs.existsSync(oldMeta))
                moveDirSafe(oldMeta, newMeta, dryRun);

            const pMods = path.join(pDir, 'MODULES');
            if (fs.existsSync(pMods)) {
                for (const me of fs.readdirSync(pMods, { withFileTypes: true })) {
                    if (!me.isDirectory() || me.name.startsWith('$') || me.name.startsWith('#'))
                        continue;
                    if (STANDARD_GROUPS.includes(me.name))
                        continue;
                    const group = MODULE_GROUP_MAP[me.name];
                    if (group) {
                        const src = path.join(pMods, me.name);
                        const dst = path.join(pMods, group, me.name);
                        moveDirSafe(src, dst, dryRun);
                    }
                }
            }

            // Мигрируем SQLite БД проекта
            const dbPath = path.join(pDir, '$project', '#system', 'work.db');
            report.updatedDbRows += migrateSqliteDb(dbPath, dryRun);
        }
    }

    // 6. Переписываем старые пути в файлах внутри MODULES/, PROJECTS/, $server/$folder/$class/$module/$provider, #system/settings.json
    report.rewrittenFiles += rewriteTextFilesInDir(modulesDir, dryRun);
    report.rewrittenFiles += rewriteTextFilesInDir(projsDir, dryRun);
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

    // Системная БД ./.data/work.db (если есть)
    const rootDb = path.join(absRoot, '.data', 'work.db');
    if (fs.existsSync(rootDb))
        report.updatedDbRows += migrateSqliteDb(rootDb, dryRun);

    return report;
}

// CLI запуск
const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
    const args = process.argv.slice(2);
    const dryRun = args.includes('--dry-run');
    const rootIdx = args.indexOf('--root');
    const rootDir = rootIdx >= 0 && args[rootIdx + 1] ? args[rootIdx + 1] : process.cwd();
    const rep = migrateTree(rootDir, { dryRun });
    console.log(JSON.stringify(rep, null, 2));
}
