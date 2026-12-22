/**
 * Проекция классов данных установленного плагина в корень `$project`.
 *
 * Канон (п. 5.1, 6):
 *  - классы ветки `$data` (кроме системного `$struct`) из плагина становятся рабочими
 *    классами проекта `<Проект>/<относительный путь>` с единым источником данных в work.db;
 *  - если рабочий класс уже есть, ссылка на шаблон `<Проект>/<Плагин>/<путь>` добавляется
 *    в его `types` (множественное наследование от нескольких плагинов);
 *  - при несовместимости базового типа установка останавливается ошибкой конфликта;
 *  - сами классы внутри плагина остаются шаблонами (в них не создаются рабочие объекты).
 */
import * as fs from 'node:fs';
import path from 'node:path';
import { readMetaClassPropsSync, findRootContainerByFlagSync } from './scaffold.js';
import { isModuleType } from './module-status.js';

const SKIP_DIRS = new Set(['node_modules', '.git', '.svn', 'history', 'logs', 'task']);

function findPluginMetaOfDirSync(dir) {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); }
    catch { return null; }
    for (const ent of entries) {
        if (!ent.isDirectory() || ent.name[0] !== '$' || ent.name === '$folder' || ent.name === '$file')
            continue;
        if (!isModuleType(ent.name))
            continue;
        const metaDir = path.join(dir, ent.name);
        if (fs.existsSync(path.join(metaDir, 'class.js')))
            return { name: ent.name, abs: metaDir };
    }
    return null;
}

function rootClassBranchDir(rootDir) {
    try {
        for (const ent of fs.readdirSync(rootDir, { withFileTypes: true })) {
            if (!ent.isDirectory() || ent.name[0] !== '$' || ent.name === '$folder' || ent.name === '$file')
                continue;
            const candidate = path.join(rootDir, ent.name, '$folder', '$class');
            if (fs.existsSync(candidate))
                return candidate;
        }
    }
    catch { /* ignore */ }
    return '';
}

/** Карта тип -> цепочка наследования типов из `$server/$folder/$class`. */
function readTypeChainsSync(rootDir) {
    const branch = rootClassBranchDir(rootDir);
    const chains = new Map();
    if (!branch || !fs.existsSync(branch))
        return chains;
    const walk = (dir, chain) => {
        let entries = [];
        try { entries = fs.readdirSync(dir, { withFileTypes: true }); }
        catch { return; }
        for (const ent of entries) {
            if (!ent.isDirectory() || ent.name[0] !== '$' || ent.name === '$folder' || ent.name === '$file')
                continue;
            const next = [...chain, ent.name];
            if (!chains.has(ent.name))
                chains.set(ent.name, next);
            walk(path.join(dir, ent.name), next);
        }
    };
    walk(branch, ['$class']);
    return chains;
}

/** Тип является прикладным классом данных (наследует признак objects: true от $data). */
function isDataObjectType(rootDir, type, chains) {
    if (!type)
        return false;
    const chain = chains.get(type) || ['$class', type];
    const branch = rootClassBranchDir(rootDir);
    for (let i = 1; i < chain.length; i++) {
        const segs = chain.slice(1, i + 1);
        const clsFile = path.join(branch, ...segs, 'class.js');
        try {
            if (!fs.existsSync(clsFile))
                continue;
            const txt = fs.readFileSync(clsFile, 'utf-8');
            if (/\bobjects\s*:\s*true\b/.test(txt))
                return true;
        }
        catch { /* ignore */ }
    }
    return false;
}

/** Есть ли признак `flag: true` в типе (самом классе-метапапке или его типе в корневой ветке `$class`). */
function typeHasFlagSync(rootDir, type, flag) {
    if (!type)
        return false;
    const branch = rootClassBranchDir(rootDir);
    const chains = readTypeChainsSync(rootDir);
    const chain = chains.get(type) || [];
    for (let i = 1; i < chain.length; i++) {
        const file = path.join(branch, ...chain.slice(1, i + 1), 'class.js');
        try {
            if (fs.existsSync(file) && new RegExp(`\\b${flag}\\s*:\\s*true\\b`).test(fs.readFileSync(file, 'utf-8')))
                return true;
        }
        catch { /* ignore */ }
    }
    return false;
}

/** Найти метапапку проекта (`isProject: true` в class.js или в типе) в директории. */
function findProjectMetaDirSync(dir, rootDir = process.cwd()) {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); }
    catch { return null; }
    for (const e of entries) {
        if (!e.isDirectory() || e.name[0] !== '$' || e.name === '$folder' || e.name === '$file')
            continue;
        const metaDir = path.join(dir, e.name);
        const props = readMetaClassPropsSync(metaDir);
        if (props?.isProject === true || typeHasFlagSync(rootDir, e.name, 'isProject'))
            return metaDir;
    }
    return null;
}

/** Найти метапапку класса в директории (прямой `$…`-ребёнок, кроме `$folder`/`$file`). */
function classMetaOfDir(dir, chains) {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); }
    catch { return null; }
    const metas = entries
        .filter(e => e.isDirectory() && e.name[0] === '$' && e.name !== '$folder' && e.name !== '$file')
        .map(e => e.name)
        .sort((a, b) => {
            const known = t => (chains.has(t) ? 0 : 1);
            return known(a) - known(b) || a.localeCompare(b);
        });
    if (!metas.length)
        return null;
    return metas[0];
}

function labelFromClassFile(file, fallback) {
    try {
        if (file && fs.existsSync(file)) {
            const txt = fs.readFileSync(file, 'utf-8');
            const m = /\blabel\s*:\s*(['"])((?:\\.|(?!\1).)*)\1/.exec(txt);
            if (m?.[2])
                return m[2];
        }
    }
    catch { /* ignore */ }
    return fallback;
}

function escapeJs(s) {
    return String(s ?? '').replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

function readTypeRefs(text) {
    const m = /\b(?:types|TYPES)\s*:\s*\[([^\]]*)\]/s.exec(text);
    if (!m)
        return { match: null, refs: [] };
    const refs = [];
    for (const q of m[1].matchAll(/(['"])((?:\\.|(?!\1).)*)\1/g))
        refs.push(q[2].replace(/\\(['"\\])/g, '$1'));
    return { match: m, refs };
}

/** Добавить ссылку в `types` class.js (идемпотентно), сохраняя остальные слои. */
export function addTypeRefToClassFileSync(file, ref, { label = '', icon = '', ancestor = '' } = {}) {
    const cleanRef = String(ref || '').trim();
    if (!cleanRef)
        return false;
    const cleanAnc = String(ancestor || '').trim();
    if (!fs.existsSync(file)) {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        const lines = ['export default {'];
        if (label)
            lines.push(`    label: '${escapeJs(label)}',`);
        if (icon)
            lines.push(`    icon: '${escapeJs(icon)}',`);
        if (cleanAnc)
            lines.push(`    ancestor: '${escapeJs(cleanAnc)}',`);
        lines.push(`    types: ['${escapeJs(cleanRef)}'],`);
        lines.push('}\n');
        fs.writeFileSync(file, lines.join('\n'), 'utf-8');
        return true;
    }
    let text = fs.readFileSync(file, 'utf-8');
    let changed = false;
    if (cleanAnc && !/\bancestor\s*:\s*['"]/.test(text)) {
        const objA = /export\s+default\s*\{/.exec(text);
        if (objA) {
            const at = objA.index + objA[0].length;
            text = text.slice(0, at) + `\n    ancestor: '${escapeJs(cleanAnc)}',` + text.slice(at);
            changed = true;
        }
    }
    const { match, refs } = readTypeRefs(text);
    if (!refs.includes(cleanRef)) {
        if (match) {
            const insertAt = match.index + match[0].lastIndexOf(']');
            const before = text.slice(0, insertAt);
            const sep = refs.length ? ', ' : '';
            text = before + sep + `'${escapeJs(cleanRef)}'` + text.slice(insertAt);
            changed = true;
        }
        else {
            const objMatch = /export\s+default\s*\{/.exec(text);
            if (!objMatch)
                throw new Error(`Не удалось добавить types в ${file}: нет export default { ... }`);
            const insertAt = objMatch.index + objMatch[0].length;
            text = text.slice(0, insertAt) + `\n    types: ['${escapeJs(cleanRef)}'],` + text.slice(insertAt);
            changed = true;
        }
    }
    if (changed)
        fs.writeFileSync(file, text, 'utf-8');
    return changed;
}

/**
 * Найти все прикладные классы данных в дереве плагина.
 * @returns {Array<{ rel: string, type: string, metaDir: string, classFile: string }>}
 */
export function listPluginDataClassesSync(pluginDir, { rootDir = process.cwd() } = {}) {
    if (!pluginDir || !fs.existsSync(pluginDir))
        return [];
    const chains = readTypeChainsSync(rootDir);
    const out = [];
    const walk = (absDir, rel) => {
        if (!fs.existsSync(absDir))
            return;
        const meta = classMetaOfDir(absDir, chains);
        if (rel && meta && isDataObjectType(rootDir, meta, chains)) {
            out.push({
                rel: rel.replace(/\\/g, '/'),
                type: meta,
                metaDir: path.join(absDir, meta),
                classFile: path.join(absDir, meta, 'class.js'),
            });
        }
        let entries = [];
        try { entries = fs.readdirSync(absDir, { withFileTypes: true }); }
        catch { return; }
        for (const ent of entries) {
            if (!ent.isDirectory())
                continue;
            const name = ent.name;
            if (name[0] === '$' || name[0] === '.' || name[0] === '#' || SKIP_DIRS.has(name))
                continue;
            walk(path.join(absDir, name), rel ? `${rel}/${name}` : name);
        }
    };
    walk(pluginDir, '');
    return out;
}

/**
 * Спроецировать классы данных плагина в корень проекта.
 * @param {object} opts
 * @param {string} opts.projectDir - абсолютный путь папки `$project`
 * @param {string} opts.projectPath - WORK-путь проекта (например `/PROJECTS/P`)
 * @param {string} opts.pluginId - id папки плагина в проекте
 * @param {string} opts.pluginDir - исходная папка плагина (обычно его копия `<projectDir>/<pluginId>`)
 * @param {string} [opts.rootDir] - корень WORK для определения типов
 * @returns {{ classes: Array<{ rel: string, path: string, template: string, created: boolean }> }}
 */
export function projectPluginDataClassesSync({
    projectDir,
    projectPath,
    pluginId,
    pluginDir,
    pluginTemplatePath = '',
    rootDir = process.cwd(),
} = {}) {
    if (!projectDir || !pluginId || !pluginDir)
        return { classes: [] };
    const baseWork = String(projectPath || '').replace(/\/+$/, '');
    const templateBase = String(pluginTemplatePath || `${baseWork}/${pluginId}`).replace(/\/+$/, '');
    const absRoot = path.resolve(rootDir);
    let parentProjectDir = '';
    let parentProjectPath = '';
    for (let dir = path.dirname(path.resolve(projectDir)); dir.startsWith(absRoot) && dir !== absRoot; dir = path.dirname(dir)) {
        if (findProjectMetaDirSync(dir, rootDir)) {
            parentProjectDir = dir;
            const relParent = path.relative(absRoot, dir).split(path.sep).join('/');
            parentProjectPath = relParent && !relParent.startsWith('..') ? '/' + relParent : '';
            break;
        }
        if (path.dirname(dir) === dir)
            break;
    }
    const entries = listPluginDataClassesSync(pluginDir, { rootDir });
    const pluginAbsLower = path.resolve(pluginDir).toLowerCase();
    const pluginPrefix = pluginAbsLower.endsWith(path.sep) ? pluginAbsLower : pluginAbsLower + path.sep;
    for (const entry of entries) {
        const targetDir = path.join(projectDir, ...entry.rel.split('/'));
        const targetAbsLower = path.resolve(targetDir).toLowerCase();
        // Контейнер данных не должен совпадать с папкой плагина даже без учёта регистра:
        // иначе на Windows проекция ушла бы внутрь копии плагина, а на Linux — в корень проекта.
        if (targetAbsLower === pluginAbsLower || targetAbsLower.startsWith(pluginPrefix))
            throw new Error(`Конфликт имён при установке плагина ${pluginId}: контейнер данных «${entry.rel}» совпадает с папкой плагина (регистронезависимая ФС)`);
    }
    const classes = [];
    for (const entry of entries) {
        const targetDir = path.join(projectDir, ...entry.rel.split('/'));
        const targetMeta = path.join(targetDir, entry.type);
        const existingMeta = classMetaOfDir(targetDir, readTypeChainsSync(rootDir));
        if (existingMeta && existingMeta !== entry.type)
            throw new Error(`Конфликт типов при установке плагина ${pluginId}: класс ${entry.rel} уже имеет тип ${existingMeta}, а плагин поставляет ${entry.type}`);
        const targetFile = path.join(targetMeta, 'class.js');
        const existed = fs.existsSync(targetFile);
        const templatePath = `${templateBase}/${entry.rel}`;
        let ancestorPath = '';
        if (parentProjectPath && parentProjectDir) {
            const parentMeta = classMetaOfDir(path.join(parentProjectDir, ...entry.rel.split('/')), readTypeChainsSync(rootDir));
            if (parentMeta && parentMeta === entry.type)
                ancestorPath = `${parentProjectPath}/${entry.rel}`;
        }
        const label = labelFromClassFile(entry.classFile, entry.rel.split('/').pop());
        const icon = (() => {
            try {
                const txt = fs.readFileSync(entry.classFile, 'utf-8');
                const m = /\bicon\s*:\s*(['"])((?:\\.|(?!\1).)*)\1/.exec(txt);
                return m?.[2] || '';
            }
            catch { return ''; }
        })();
        addTypeRefToClassFileSync(targetFile, templatePath, { label, icon, ancestor: ancestorPath });
        classes.push({
            rel: entry.rel,
            path: `${baseWork}/${entry.rel}`,
            template: templatePath,
            type: entry.type,
            metaDir: entry.metaDir,
            created: !existed,
        });
    }
    return { classes };
}

/**
 * Убрать ссылки на удалённый плагин из `types` рабочих классов проекта.
 * Сами рабочие классы и их данные в work.db сохраняются.
 */
export function removePluginTypeRefsSync({ projectDir, projectPath, pluginId } = {}) {
    if (!projectDir || !pluginId || !fs.existsSync(projectDir))
        return 0;
    const prefix = `${String(projectPath || '').replace(/\/+$/, '')}/${pluginId}/`;
    let changed = 0;
    const walk = (dir) => {
        let entries = [];
        try { entries = fs.readdirSync(dir, { withFileTypes: true }); }
        catch { return; }
        for (const ent of entries) {
            if (ent.isDirectory()) {
                if (ent.name[0] === '.' || ent.name[0] === '#' || SKIP_DIRS.has(ent.name))
                    continue;
                if (dir === projectDir && ent.name === pluginId)
                    continue;
                walk(path.join(dir, ent.name));
                continue;
            }
            if (ent.name !== 'class.js')
                continue;
            const file = path.join(dir, ent.name);
            let text = '';
            try { text = fs.readFileSync(file, 'utf-8'); }
            catch { continue; }
            const m = /\b(?:types|TYPES)\s*:\s*\[([^\]]*)\]/s.exec(text);
            if (!m)
                continue;
            const kept = [];
            let removed = false;
            for (const q of m[1].matchAll(/(['"])((?:\\.|(?!\1).)*)\1/g)) {
                const val = q[2].replace(/\\(['"\\])/g, '$1').trim();
                if (val === prefix.replace(/\/$/, '') || val.startsWith(prefix)) {
                    removed = true;
                    continue;
                }
                kept.push(val);
            }
            if (!removed)
                continue;
            const replacement = kept.length
                ? `types: [${kept.map(v => `'${escapeJs(v)}'`).join(', ')}]`
                : '';
            let end = m.index + m[0].length;
            if (!replacement) {
                // Вместе со свойством убираем и запятую после него, чтобы не оставить висячую запятую.
                const comma = /^[ \t]*,/.exec(text.slice(end));
                if (comma)
                    end += comma[0].length;
            }
            const next = text.slice(0, m.index) + replacement + text.slice(end);
            try {
                fs.writeFileSync(file, next, 'utf-8');
                changed++;
            }
            catch { /* ignore */ }
        }
    };
    walk(projectDir);
    return changed;
}

/**
 * Выгрузить обычные объекты классов-шаблонов плагина из work.db проекта в `seed.json`
 * рядом с метапапкой шаблонного класса (при публикации плагина в /PLUGINS или пакет .$plugin).
 * @returns {Promise<number>} сколько seed.json записано
 */
export async function exportPluginTemplateSeedsFromProject({ projectModuleDir, rootDir = process.cwd() } = {}) {
    if (!projectModuleDir || !fs.existsSync(projectModuleDir))
        return 0;
    const absMod = path.resolve(projectModuleDir);
    const absRoot = path.resolve(rootDir);
    let projDir = '';
    for (let dir = path.dirname(absMod); dir.startsWith(absRoot) && dir !== absRoot; dir = path.dirname(dir)) {
        if (findProjectMetaDirSync(dir, rootDir)) {
            projDir = dir;
            break;
        }
        if (path.dirname(dir) === dir)
            break;
    }
    if (!projDir)
        return 0;
    const relProj = path.relative(absRoot, projDir).split(path.sep).join('/');
    const projectPath = relProj && !relProj.startsWith('..') ? '/' + relProj : '';
    const pluginId = path.basename(absMod);
    if (!projectPath)
        return 0;
    const api = await import('../../data/api.js');
    const db = await api.dataStore(projectPath);
    const prefix = `${projectPath}/${pluginId}/`;
    const rows = db.prepare('SELECT cid, path, type FROM classes WHERE path LIKE ?').all(prefix + '%');
    let written = 0;
    for (const row of rows) {
        const rel = row.path.slice(prefix.length);
        // Шаблонный класс внутри плагина хранит только определение; объекты пользователя
        // лежат в рабочем классе проекта (<Проект>/<отн. путь>), ссылающемся на шаблон через types.
        const workingCid = `${projectPath}/${rel}`;
        const objects = db.prepare('SELECT id, status, time, author, owner, body FROM objects WHERE cid = ? AND status <> ?').all(workingCid, 'deleted');
        if (!objects.length)
            continue;
        const metaDir = path.join(absMod, ...rel.split('/'), row.type);
        if (!fs.existsSync(metaDir))
            continue;
        const seeds = objects.map(o => {
            let body = {};
            try { body = JSON.parse(o.body || '{}'); }
            catch { body = {}; }
            return {
                id: o.id,
                status: o.status,
                time: o.time,
                author: o.author || '',
                owner: o.owner || o.author || '',
                body,
            };
        });
        fs.writeFileSync(path.join(metaDir, 'seed.json'), JSON.stringify(seeds, null, 2) + '\n', 'utf-8');
        written++;
    }
    return written;
}

function readSeedEntries(metaDir) {
    try {
        const file = path.join(metaDir || '', 'seed.json');
        if (!metaDir || !fs.existsSync(file))
            return [];
        const parsed = JSON.parse(fs.readFileSync(file, 'utf-8'));
        const list = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.objects) ? parsed.objects : []);
        return list.filter(x => x && typeof x === 'object');
    }
    catch {
        return [];
    }
}

/**
 * Импорт шаблонных объектов плагина в work.db проекта как обычных объектов рабочего класса.
 * Стабильный id сохраняется; уже существующие объекты (в т. ч. изменённые пользователем) не перезаписываются.
 * @returns {Promise<number>} сколько новых объектов создано
 */
export async function importProjectedSeeds({ projectPath, classes = [], sessionUid = '' } = {}) {
    const entries = [];
    for (const c of classes) {
        const seeds = readSeedEntries(c.metaDir);
        for (const s of seeds)
            entries.push({ c, seed: s });
    }
    if (!entries.length)
        return 0;
    const api = await import('../../data/api.js');
    const objects = await import('../../data/objects.js');
    const db = await api.dataStore(projectPath);
    let created = 0;
    const today = Date.now();
    for (const { c, seed } of entries) {
        const body = seed.body && typeof seed.body === 'object' ? seed.body : seed;
        const id = String(seed.id || '').trim();
        if (id) {
            const exists = db.prepare('SELECT 1 FROM objects WHERE id = ?').get(id);
            if (exists)
                continue;
            const time = Number.isFinite(Number(seed.time)) ? Number(seed.time) : today;
            const status = String(seed.status || 'active');
            const author = String(seed.author || sessionUid || '').trim() || null;
            const owner = String(seed.owner || author || '').trim() || null;
            db.prepare(`INSERT INTO objects (id, cid, status, time, author, owner, place, unit, ext_of, version, created, updated, body)
                VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, NULL, 1, ?, ?, ?)`)
                .run(id, c.path, status, time, author, owner, today, today, JSON.stringify(body));
            const validFrom = String(c.type || '').toLowerCase().includes('operation') ? time : 0;
            db.prepare('INSERT INTO object_versions (id, version, valid_from, author, status, body) VALUES (?, 1, ?, ?, ?, ?)')
                .run(id, validFrom, author, status, JSON.stringify(body));
            created++;
            continue;
        }
        try {
            objects.createObject(db, {
                cid: c.path,
                body,
                author: String(seed.author || sessionUid || '').trim() || undefined,
                owner: String(seed.owner || seed.author || sessionUid || '').trim() || undefined,
            });
            created++;
        }
        catch { /* невалидная шаблонная запись не останавливает установку */ }
    }
    return created;
}

/** Сгенерированный проекцией class.js содержит только label/icon/ancestor/types (без пользовательских полей). */
function isGeneratedProjectionClassText(text) {
    const rest = String(text || '')
        .replace(/export\s+default\s*\{/, '')
        .replace(/\}\s*;?\s*$/, '')
        .replace(/\b(?:label|icon|ancestor)\s*:\s*(['"])(?:\\.|(?!\1).)*\1\s*,?/g, '')
        .replace(/\b(?:types|TYPES)\s*:\s*\[([^\]]*)\]\s*,?/s, '')
        .replace(/[\s,]/g, '');
    return rest === '';
}

function pruneEmptyDirsUpTo(dir, stopDir) {
    let cur = path.resolve(dir);
    const stop = path.resolve(stopDir);
    while (cur !== stop && cur.startsWith(stop + path.sep)) {
        try {
            if (!fs.existsSync(cur)) {
                cur = path.dirname(cur);
                continue;
            }
            if (fs.readdirSync(cur).length === 0) {
                fs.rmdirSync(cur);
                cur = path.dirname(cur);
            }
            else {
                break;
            }
        }
        catch { break; }
    }
}

/** Узел относится к корневому плагину `/PLUGINS` (сам плагин, его метапапка/дети) — по метаданным, без привязки к имени раздела. */
export function isRootPluginRelated(item) {
    for (let cur = item; cur; cur = cur.$parent || cur.parent) {
        if (cur.DATA?.modulesContainer === true)
            return true;
        if (cur.$parent?.DATA?.modulesContainer === true && isModuleType(cur.type))
            return true;
        if (cur.DATA?.isProject === true || cur === globalThis.WORK)
            break;
    }
    return false;
}

/**
 * Убрать из рабочих классов корневого раздела ссылки на шаблоны неактивных/удалённых плагинов.
 * Сгенерированные проекцией классы без оставшихся ссылок удаляются; пользовательские классы
 * (с собственными полями) сохраняются без ссылок на неактивные плагины. Объекты в `.work.db` не трогаем.
 */
function cleanupInactiveRootProjectionSync({ classesRoot, pluginsRoot, activeRefs }) {
    const prefix = `${String(pluginsRoot.path || ('/' + pluginsRoot.id)).replace(/\/+$/, '')}/`;
    const result = { changed: 0, removed: 0 };
    const walk = (dir) => {
        let entries = [];
        try { entries = fs.readdirSync(dir, { withFileTypes: true }); }
        catch { return; }
        for (const ent of entries) {
            if (ent.name[0] === '.' || ent.name[0] === '#' || SKIP_DIRS.has(ent.name))
                continue;
            const full = path.join(dir, ent.name);
            if (ent.isDirectory()) {
                if (path.resolve(full) === path.resolve(classesRoot.metaDir))
                    continue;
                walk(full);
                continue;
            }
            if (ent.name !== 'class.js')
                continue;
            let text = '';
            try { text = fs.readFileSync(full, 'utf-8'); }
            catch { continue; }
            const { match, refs } = readTypeRefs(text);
            if (!match || !refs.length)
                continue;
            const stale = refs.filter(v => v.startsWith(prefix) && !activeRefs.has(v));
            if (!stale.length)
                continue;
            const kept = refs.filter(v => !stale.includes(v));
            try {
                if (kept.length) {
                    const replacement = `types: [${kept.map(v => `'${escapeJs(v)}'`).join(', ')}]`;
                    const next = text.slice(0, match.index) + replacement + text.slice(match.index + match[0].length);
                    fs.writeFileSync(full, next, 'utf-8');
                    result.changed++;
                    continue;
                }
                if (isGeneratedProjectionClassText(text)) {
                    const metaDir = path.dirname(full);
                    let generatedOnly = false;
                    try {
                        const metaEntries = fs.readdirSync(metaDir);
                        generatedOnly = metaEntries.length === 1 && metaEntries[0] === 'class.js';
                    }
                    catch { generatedOnly = false; }
                    if (generatedOnly) {
                        const parentDir = path.dirname(metaDir);
                        fs.rmSync(metaDir, { recursive: true, force: true });
                        pruneEmptyDirsUpTo(parentDir, classesRoot.dir);
                        result.removed++;
                        result.changed++;
                        continue;
                    }
                    // В метапапке есть пользовательские файлы (handlers/, readme и т.п.) — сохраняем её,
                    // убирая только сгенерированную ссылку на неактивный плагин из class.js.
                }
                let end = match.index + match[0].length;
                const comma = /^[ \t]*,/.exec(text.slice(end));
                if (comma)
                    end += comma[0].length;
                fs.writeFileSync(full, text.slice(0, match.index) + text.slice(end), 'utf-8');
                result.changed++;
            }
            catch { /* ignore */ }
        }
    };
    walk(classesRoot.dir);
    return result;
}

/**
 * Синхронизировать проекцию `$data`-классов активных корневых плагинов `/PLUGINS` в корневой
 * раздел-контейнер (`dataClassesContainer: true`, напр. `/CLASSES`). Рабочие классы получают
 * `types` на шаблоны `/PLUGINS/<id>/<отн. путь>`; объекты хранятся в корневой `.data/work.db`.
 * Неактивные (`disabled: true`) и удалённые плагины исключаются из проекции: их рабочие классы
 * удаляются, если не содержат пользовательских полей; объекты в `.data/work.db` сохраняются.
 */
export async function syncRootPluginDataClasses({ rootDir = process.cwd(), sessionUid = '' } = {}) {
    const absRoot = path.resolve(rootDir);
    const classesRoot = findRootContainerByFlagSync(absRoot, 'dataClassesContainer');
    const pluginsRoot = findRootContainerByFlagSync(absRoot, 'modulesContainer');
    if (!classesRoot || !pluginsRoot)
        return { ok: true, classes: [], plugins: [], cleaned: 0, removed: 0 };
    let entries = [];
    try { entries = fs.readdirSync(pluginsRoot.dir, { withFileTypes: true }); }
    catch { entries = []; }
    const projected = [];
    const activePlugins = [];
    const activeRefs = new Set();
    const pluginBase = String(pluginsRoot.path || ('/' + pluginsRoot.id)).replace(/\/+$/, '');
    for (const ent of entries) {
        if (!ent.isDirectory() || ent.name[0] === '$' || ent.name[0] === '.' || ent.name[0] === '#' || SKIP_DIRS.has(ent.name))
            continue;
        const pluginDir = path.join(pluginsRoot.dir, ent.name);
        const meta = findPluginMetaOfDirSync(pluginDir);
        if (!meta)
            continue;
        const props = readMetaClassPropsSync(meta.abs);
        if (props.disabled === true && props.allowDisable !== false)
            continue;
        activePlugins.push(ent.name);
        for (const entry of listPluginDataClassesSync(pluginDir, { rootDir: absRoot }))
            activeRefs.add(`${pluginBase}/${ent.name}/${entry.rel}`.replace(/\/+/g, '/'));
        try {
            const res = projectPluginDataClassesSync({
                projectDir: classesRoot.dir,
                projectPath: classesRoot.path,
                pluginId: ent.name,
                pluginDir,
                pluginTemplatePath: `${pluginBase}/${ent.name}`,
                rootDir: absRoot,
            });
            projected.push(...(res?.classes || []));
        }
        catch (err) {
            console.warn(`[plugins] проекция классов «${ent.name}» в ${classesRoot.path}:`, String(err?.message || err));
        }
    }
    const cleanup = cleanupInactiveRootProjectionSync({ classesRoot, pluginsRoot, activeRefs });
    if (projected.length || cleanup.changed) {
        try {
            const { markClassesDirty } = await import('../../data/api.js');
            markClassesDirty();
        }
        catch { /* ignore */ }
    }
    if (projected.length) {
        try {
            await importProjectedSeeds({ projectPath: '', classes: projected, sessionUid });
        }
        catch { /* ignore */ }
    }
    return {
        ok: true,
        container: classesRoot.path,
        classes: projected,
        plugins: activePlugins,
        cleaned: cleanup.changed,
        removed: cleanup.removed,
    };
}
