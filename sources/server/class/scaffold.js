/**
 * Утилиты создания классов, разбор объявлений дочерних типов и цепочек типов в ветках `$folder`,
 * и развёртывание каркаса модулей (scaffoldModuleTreeSync) внутри организаций ($project) и проектов ($project).
 */
import * as fs from 'node:fs';
import path from 'node:path';
import { parse as parseJsAst } from '@babel/parser';
import { safeNodeName } from '../safe-node-name.js';
import { MODULE_META_NAMES, isModuleType, resolveSystemModuleEntrySync } from './module-status.js';

// var, а не const: scaffold.js участвует в циклическом импорте (module-status → trainer →
// data/classes → scaffold), и функции могут вызываться до выполнения тела модуля.
var _classPropsCache;
var _typeBranchCache;
var EMPTY_CLASS_PROPS;

function classPropsCache() {
    if (!_classPropsCache)
        _classPropsCache = new Map();
    return _classPropsCache;
}

function typeBranchCache() {
    if (!_typeBranchCache)
        _typeBranchCache = new Map();
    return _typeBranchCache;
}

function emptyClassProps() {
    if (!EMPTY_CLASS_PROPS) {
        EMPTY_CLASS_PROPS = Object.freeze({
            exists: false,
            sig: '',
            mtimeMs: 0,
            size: 0,
            disabled: null,
            hasLabel: false,
            ancestor: '',
            order: undefined,
            typeRefs: Object.freeze([]),
            allowDisable: undefined,
            allowAllUsers: undefined,
            modulesContainer: undefined,
            usersContainer: undefined,
            abstract: undefined,
            isStructure: undefined,
            isProject: undefined,
            isServer: undefined,
            isRole: undefined,
            isUser: undefined,
        });
    }
    return EMPTY_CLASS_PROPS;
}

/** Сбросить кэши разбора собственных свойств class.js и снимков веток типов (вызывается из resetMergeCaches). */
export function resetScaffoldCaches() {
    _classPropsCache?.clear();
    _typeBranchCache?.clear();
}

/** Проверить свойства верхнего уровня в `export default { ... }` по AST (без ложных срабатываний на METADATA и вложенные объекты). */
export function inspectTopLevelClassScript(txt) {
    const res = { disabled: null, hasLabel: false };
    if (typeof txt !== 'string' || !txt)
        return res;
    const mayHaveDisable = /\b(?:disabled|enabled|blocked)\b/.test(txt);
    const mayHaveLabel = /\blabel\b/.test(txt);
    if (!mayHaveDisable && !mayHaveLabel)
        return res;
    try {
        const ast = parseJsAst(txt, { sourceType: 'module', errorRecovery: true });
        const body = ast?.program?.body || [];
        const exp = body.find(n => n.type === 'ExportDefaultDeclaration');
        let decl = exp?.declaration;
        while (decl && (decl.type === 'ParenthesizedExpression' || decl.type === 'TSAsExpression'))
            decl = decl.expression;
        if (!decl || decl.type !== 'ObjectExpression')
            return res;
        for (const prop of decl.properties || []) {
            if (prop.type !== 'ObjectProperty' || prop.computed)
                continue;
            const key = prop.key?.type === 'Identifier'
                ? prop.key.name
                : (prop.key?.type === 'StringLiteral' ? prop.key.value : '');
            if (!key)
                continue;
            if (key === 'label') {
                if (prop.value?.type === 'StringLiteral' && prop.value.value.trim())
                    res.hasLabel = true;
                continue;
            }
            if (prop.value?.type !== 'BooleanLiteral')
                continue;
            if (key === 'disabled')
                res.disabled = prop.value.value === true;
            else if (key === 'enabled' && res.disabled === null)
                res.disabled = prop.value.value === false;
            else if (key === 'blocked' && prop.value.value === true && res.disabled === null)
                res.disabled = true;
        }
        return res;
    }
    catch {
        return res;
    }
}

const TOP_LEVEL_DISABLE_MARKERS = new Set(['disabled', 'enabled', 'blocked']);

function findTopLevelExportObject(source) {
    let ast;
    try {
        ast = parseJsAst(source, { sourceType: 'module', errorRecovery: false });
    }
    catch (err) {
        return { error: new Error('class.js: не удалось разобрать скрипт: ' + (err?.message || err)) };
    }
    const exp = (ast?.program?.body || []).find(n => n.type === 'ExportDefaultDeclaration');
    let decl = exp?.declaration;
    while (decl && (decl.type === 'ParenthesizedExpression' || decl.type === 'TSAsExpression'))
        decl = decl.expression;
    if (!decl || decl.type !== 'ObjectExpression')
        return { error: new Error('class.js: верхнеуровневый export default должен быть объектом { ... }') };
    return { decl };
}

function topLevelPropKey(prop) {
    return prop.key?.type === 'Identifier'
        ? prop.key.name
        : (prop.key?.type === 'StringLiteral' ? prop.key.value : '');
}

function removeTopLevelRanges(source, ranges) {
    if (!ranges.length)
        return source;
    let out = source;
    ranges.sort((a, b) => b[0] - a[0]);
    for (const [start0, end0] of ranges) {
        const lineStart = out.lastIndexOf('\n', start0 - 1) + 1;
        const lineEndIdx = out.indexOf('\n', end0);
        const lineEnd = lineEndIdx < 0 ? out.length : lineEndIdx;
        const before = out.slice(lineStart, start0).trim();
        const after = out.slice(end0, lineEnd).replace(/^\s*,?\s*/, '');
        if (!before && !after) {
            const cutEnd = lineEndIdx < 0 ? out.length : lineEndIdx + 1;
            out = out.slice(0, lineStart) + out.slice(cutEnd);
            continue;
        }
        let end = end0;
        while (end < out.length && /[ \t]/.test(out[end]))
            end++;
        if (out[end] === ',')
            end++;
        out = out.slice(0, start0) + out.slice(end);
    }
    return out;
}

/**
 * Нормализовать верхнеуровневые маркеры активности (`disabled`/`enabled`/`blocked`)
 * в `export default { ... }` текста `class.js`. При `strict` бросает явную ошибку,
 * если скрипт не разбирается или `export default` не является объектом.
 */
export function patchTopLevelClassDisabled(source, disabled, { strict = false } = {}) {
    if (typeof source !== 'string' || !source) {
        if (strict)
            throw new Error('class.js: пустой скрипт');
        return source;
    }
    const parsed = findTopLevelExportObject(source);
    if (parsed.error) {
        if (strict)
            throw parsed.error;
        return source;
    }
    const ranges = [];
    for (const prop of parsed.decl.properties || []) {
        if (prop.type !== 'ObjectProperty' || prop.computed)
            continue;
        if (TOP_LEVEL_DISABLE_MARKERS.has(topLevelPropKey(prop)))
            ranges.push([prop.start, prop.end]);
    }
    const out = removeTopLevelRanges(source, ranges);
    if (!disabled)
        return out;
    const nextParsed = findTopLevelExportObject(out);
    if (nextParsed.error) {
        if (strict)
            throw nextParsed.error;
        return source;
    }
    const pos = nextParsed.decl.start + 1;
    const eol = out.includes('\r\n') ? '\r\n' : '\n';
    const after = out.slice(pos);
    const indent = after.match(/^\r?\n([ \t]*)/)?.[1] || '    ';
    return out.slice(0, pos) + `${eol}${indent}disabled: true,` + out.slice(pos);
}

/**
 * Убрать верхнеуровневые признаки деактивации (`disabled: true`, `enabled: false`, `blocked: true`)
 * из `export default { ... }` текста `class.js`. Комментарии, импорты и вложенные свойства не затрагиваются.
 */
export function stripTopLevelPluginDisable(source, opts = {}) {
    return patchTopLevelClassDisabled(source, false, opts);
}

/** Восстановить верхнеуровневый `disabled: true` в тексте `class.js` (обновление существующей выключенной копии). */
export function setTopLevelPluginDisabled(source, opts = {}) {
    return patchTopLevelClassDisabled(source, true, opts);
}

function parseOwnClassProps(txt) {
    const inspect = inspectTopLevelClassScript(txt);
    const boolOf = (key) => {
        const m = new RegExp('\\b' + key + '\\s*:\\s*(true|false)\\b').exec(txt);
        return m ? m[1] === 'true' : undefined;
    };
    let ancestor = '';
    const ancMatch = /\bancestor\s*:\s*(['"])((?:\\.|(?!\1).)*)\1/.exec(txt);
    if (ancMatch)
        ancestor = ancMatch[2].trim();
    let order;
    const orderMatch = /\border\s*:\s*(-?\d+(?:\.\d+)?)\b/.exec(txt);
    if (orderMatch)
        order = Number(orderMatch[1]);
    const typeRefs = [];
    const typesMatch = /\b(?:types|TYPES)\s*:\s*\[([^\]]*)\]/.exec(txt);
    if (typesMatch) {
        for (const q of typesMatch[1].matchAll(/(['"])((?:\\.|(?!\1).)*)\1/g)) {
            const s = q[2].trim();
            if (s && !typeRefs.includes(s))
                typeRefs.push(s);
        }
    }
    return {
        exists: true,
        disabled: inspect.disabled,
        hasLabel: inspect.hasLabel,
        ancestor,
        order,
        typeRefs: Object.freeze(typeRefs),
        allowDisable: boolOf('allowDisable'),
        allowAllUsers: boolOf('allowAllUsers'),
        modulesContainer: boolOf('modulesContainer'),
        usersContainer: boolOf('usersContainer'),
        abstract: boolOf('abstract'),
        isStructure: boolOf('isStructure'),
        isProject: boolOf('isProject'),
        isServer: boolOf('isServer'),
        isRole: boolOf('isRole'),
        isUser: boolOf('isUser'),
    };
}

/** Собственные свойства `class.js` с кэшем по абсолютному пути и (mtimeMs, size). */
export function readClassFilePropsSync(classFile) {
    if (!classFile)
        return emptyClassProps();
    const abs = path.resolve(String(classFile));
    let st;
    try {
        st = fs.statSync(abs);
    }
    catch {
        _classPropsCache?.delete(abs);
        return emptyClassProps();
    }
    if (!st.isFile())
        return emptyClassProps();
    const sig = `${st.mtimeMs}:${st.size}`;
    const cache = classPropsCache();
    const hit = cache.get(abs);
    if (hit && hit.sig === sig)
        return hit.props;
    let txt = '';
    try {
        txt = fs.readFileSync(abs, 'utf-8');
    }
    catch {
        return emptyClassProps();
    }
    const parsed = parseOwnClassProps(txt);
    const props = Object.freeze({
        ...parsed,
        sig,
        mtimeMs: st.mtimeMs,
        size: st.size,
    });
    cache.set(abs, { sig, props });
    return props;
}

/** Собственные свойства `class.js` из метапапки `<metaRealDir>/class.js`. */
export function readMetaClassPropsSync(metaRealDir) {
    if (!metaRealDir)
        return emptyClassProps();
    return readClassFilePropsSync(path.join(String(metaRealDir), 'class.js'));
}

/**
 * Найти корневые разделы-контейнеры по булевому признаку в метаданных их метапапки
 * (`modulesContainer: true`, `usersContainer: true`) — без привязки к имени папки.
 */
export function findRootContainersByFlagSync(rootDir, flag) {
    if (!rootDir || !flag)
        return [];
    let entries = [];
    try { entries = fs.readdirSync(rootDir, { withFileTypes: true }); }
    catch { return []; }
    const out = [];
    for (const ent of entries) {
        if (!ent.isDirectory() || ent.name[0] === '.' || ent.name[0] === '$' || ent.name === 'node_modules')
            continue;
        const dir = path.join(rootDir, ent.name);
        let metas = [];
        try { metas = fs.readdirSync(dir, { withFileTypes: true }); }
        catch { continue; }
        for (const m of metas) {
            if (!m.isDirectory() || m.name[0] !== '$' || m.name === '$folder' || m.name === '$file')
                continue;
            const metaDir = path.join(dir, m.name);
            const props = readMetaClassPropsSync(metaDir);
            if (props.exists && props[flag] === true) {
                out.push({
                    id: ent.name,
                    dir,
                    path: '/' + ent.name,
                    metaName: m.name,
                    metaDir,
                    file: path.join(metaDir, 'class.js'),
                });
                break;
            }
        }
    }
    return out;
}

/** Первый корневой раздел-контейнер с указанным метаданным признаком. */
export function findRootContainerByFlagSync(rootDir, flag) {
    return findRootContainersByFlagSync(rootDir, flag)[0] || null;
}

/** id похож на имя файла (readme.md), а не на класс (MARKET, Exaone3.5 7.8b). */
export function looksLikeFileId(id) {
    const s = String(id ?? '').trim();
    if (!s || s[0] === '$')
        return false;
    if (/\s/.test(s))
        return false;
    return /\.[A-Za-z][A-Za-z0-9]{0,15}$/.test(s);
}

function readOwnBoolSync(classFile, key) {
    try {
        if (!fs.existsSync(classFile))
            return undefined;
        const props = readClassFilePropsSync(classFile);
        if (props.exists && Object.prototype.hasOwnProperty.call(props, key))
            return props[key];
        const src = fs.readFileSync(classFile, 'utf-8');
        const m = new RegExp('\\b' + key + '\\s*:\\s*(true|false)\\b').exec(src);
        return m ? m[1] === 'true' : undefined;
    }
    catch {
        return undefined;
    }
}

/** Прочитать собственное поле ancestor из <metaRealDir>/class.js без вызова init. */
export function readOwnAncestorSync(metaRealDir) {
    return readMetaClassPropsSync(metaRealDir).ancestor || '';
}

function dirSig(absDir) {
    try {
        const st = fs.statSync(absDir);
        return st.isDirectory() ? String(st.mtimeMs) : '-';
    }
    catch {
        return '-';
    }
}

function fileSig(absFile) {
    try {
        const st = fs.statSync(absFile);
        return st.isFile() ? `${st.mtimeMs}:${st.size}` : '-';
    }
    catch {
        return '-';
    }
}

function isSnapshotValid(snap) {
    for (const w of snap.watchedDirs) {
        if (dirSig(w.path) !== w.sig)
            return false;
    }
    for (const w of snap.watchedFiles) {
        if (fileSig(w.path) !== w.sig)
            return false;
    }
    return true;
}

function buildTypeBranchSnapshot(branchDir) {
    const absRoot = path.resolve(String(branchDir));
    const watchedDirsMap = new Map();
    const watchedFilesMap = new Map();
    const findMap = new Map();
    const queue = [{ dir: absRoot, chain: ['$class'] }];
    while (queue.length) {
        const { dir, chain } = queue.shift();
        const mtime = dirSig(dir);
        if (mtime === '-')
            continue;
        watchedDirsMap.set(dir, mtime);
        let entries;
        try {
            entries = fs.readdirSync(dir, { withFileTypes: true });
        }
        catch {
            continue;
        }
        const subDirs = entries
            .filter(e => e.isDirectory() && e.name[0] === '$' && e.name !== '$folder' && e.name !== '$file')
            .sort((a, b) => a.name.localeCompare(b.name));
        for (const ent of subDirs) {
            const nextChain = [...chain, ent.name];
            if (!findMap.has(ent.name))
                findMap.set(ent.name, nextChain);
            queue.push({ dir: path.join(dir, ent.name), chain: nextChain });
        }
    }
    const childTypes = [];
    const walk = (dir) => {
        const mtime = dirSig(dir);
        if (mtime === '-')
            return;
        watchedDirsMap.set(dir, mtime);
        let entries;
        try {
            entries = fs.readdirSync(dir, { withFileTypes: true });
        }
        catch {
            return;
        }
        for (const d of entries.sort((a, b) => a.name.localeCompare(b.name))) {
            if (!d.isDirectory() || d.name[0] !== '$' || d.name === '$class' || d.name === '$file' || d.name === '$folder')
                continue;
            const sub = path.join(dir, d.name);
            const clsFile = path.join(sub, 'class.js');
            const props = readClassFilePropsSync(clsFile);
            if (props.exists) {
                watchedFilesMap.set(clsFile, props.sig);
                if (props.abstract !== true && !childTypes.includes(d.name))
                    childTypes.push(d.name);
            }
            walk(sub);
        }
    };
    walk(absRoot);
    return {
        findMap,
        childTypes,
        watchedDirs: [...watchedDirsMap.entries()].map(([p, sig]) => ({ path: p, sig })),
        watchedFiles: [...watchedFilesMap.entries()].map(([p, sig]) => ({ path: p, sig })),
    };
}

function getTypeBranchSnapshot(branchDir) {
    const abs = path.resolve(String(branchDir));
    const cache = typeBranchCache();
    const hit = cache.get(abs);
    if (hit && isSnapshotValid(hit))
        return hit;
    const snap = buildTypeBranchSnapshot(abs);
    cache.set(abs, snap);
    return snap;
}

/** Найти первое объявление `type` внутри ветки `$folder/$class` на диске (BFS), не заходя в `$folder`/`$file`. */
export function findTypePathOnDisk(classBranchDir, type) {
    if (!classBranchDir || !type)
        return null;
    if (dirSig(classBranchDir) === '-')
        return null;
    const snap = getTypeBranchSnapshot(classBranchDir);
    const chain = snap.findMap.get(type);
    return chain ? [...chain] : null;
}

/** Проверить, отмечен ли тип `abstract: true` по пути объявления в ветке `$folder/$class`. */
export function isTypeAbstractInBranch(classBranchDir, chain) {
    if (!classBranchDir || !Array.isArray(chain) || chain.length < 2)
        return false;
    const clsFile = path.join(classBranchDir, ...chain.slice(1), 'class.js');
    return readClassFilePropsSync(clsFile).abstract === true;
}

/** Собрать допустимые дочерние $-типы из ветки `$folder/$class` (с `class.js` и без `abstract: true`). */
export function readDeclaredChildTypesSync(branchDir) {
    if (!branchDir)
        return [];
    if (dirSig(branchDir) === '-')
        return [];
    const snap = getTypeBranchSnapshot(branchDir);
    return [...snap.childTypes];
}

export function rootClassBranchSync(rootDir = process.cwd()) {
    const base = String(rootDir || process.cwd());
    try {
        for (const ent of fs.readdirSync(base, { withFileTypes: true })) {
            if (!(ent.isDirectory() || ent.isSymbolicLink()) || ent.name[0] !== '$' || ent.name === '$folder' || ent.name === '$file')
                continue;
            const candidate = path.join(base, ent.name, '$folder', '$class');
            if (fs.existsSync(candidate))
                return candidate;
        }
    }
    catch { /* ignore */ }
    return '';
}

/** Прочитать дочерние типы из ветки структуры в корневом типизаторе. */
export function structureSubtypesSync(rootDir = process.cwd()) {
    const baseBranch = rootClassBranchSync(rootDir);
    if (!baseBranch)
        return [];
    try {
        for (const ent of fs.readdirSync(baseBranch, { withFileTypes: true })) {
            if (!ent.isDirectory() || ent.name[0] !== '$' || ent.name === '$folder' || ent.name === '$file')
                continue;
            const subDir = path.join(baseBranch, ent.name);
            const clsFile = path.join(subDir, 'class.js');
            if (readOwnBoolSync(clsFile, 'isStructure') === true)
                return readDeclaredChildTypesSync(subDir);
        }
    }
    catch { /* ignore */ }
    return [];
}

/** Имя метапапки роли (подтипа с `isRole: true` в ветке структур). */
export function roleMetaNameSync(rootDir = process.cwd()) {
    const baseBranch = rootClassBranchSync(rootDir);
    if (!baseBranch)
        return '';
    try {
        for (const ent of fs.readdirSync(baseBranch, { withFileTypes: true })) {
            if (!ent.isDirectory() || ent.name[0] !== '$' || ent.name === '$folder' || ent.name === '$file')
                continue;
            const subDir = path.join(baseBranch, ent.name);
            if (readOwnBoolSync(path.join(subDir, 'class.js'), 'isStructure') !== true)
                continue;
            for (const sub of fs.readdirSync(subDir, { withFileTypes: true })) {
                if (!sub.isDirectory() || sub.name[0] !== '$')
                    continue;
                if (readOwnBoolSync(path.join(subDir, sub.name, 'class.js'), 'isRole') === true)
                    return sub.name;
            }
        }
    }
    catch { /* ignore */ }
    return '';
}

/** Имя метапапки пользователя (подтипа с `isUser: true` в ветке структур). */
export function userMetaNameSync(rootDir = process.cwd()) {
    const baseBranch = rootClassBranchSync(rootDir);
    if (!baseBranch)
        return '';
    try {
        for (const ent of fs.readdirSync(baseBranch, { withFileTypes: true })) {
            if (!ent.isDirectory() || ent.name[0] !== '$' || ent.name === '$folder' || ent.name === '$file')
                continue;
            const subDir = path.join(baseBranch, ent.name);
            if (readOwnBoolSync(path.join(subDir, 'class.js'), 'isStructure') !== true)
                continue;
            for (const sub of fs.readdirSync(subDir, { withFileTypes: true })) {
                if (!sub.isDirectory() || sub.name[0] !== '$')
                    continue;
                if (readOwnBoolSync(path.join(subDir, sub.name, 'class.js'), 'isUser') === true)
                    return sub.name;
            }
        }
    }
    catch { /* ignore */ }
    return '';
}

/** Проверить булево свойство в class.js объявления типа внутри ветки `$folder/$class`. */
export function readTypePropSync(classBranchDir, type, key) {
    const chain = findTypePathOnDisk(classBranchDir, type);
    if (!chain || chain.length < 2)
        return undefined;
    return readOwnBoolSync(path.join(classBranchDir, ...chain.slice(1), 'class.js'), key);
}

/**
 * Одноразовая миграция при старте: папки ролей с метапапкой базовой структуры
 * переводим на выделенный суб-тип ролей (`isRole: true`).
 * Системный типизатор ($server/$folder/$class/...) и ветки $folder не затрагиваются.
 */
export function migrateRoleMetasSync(rootDir = process.cwd()) {
    const roleMeta = roleMetaNameSync(rootDir);
    if (!roleMeta)
        return [];
    const baseBranch = rootClassBranchSync(rootDir);
    if (!baseBranch)
        return [];
    let structMeta = '';
    try {
        for (const ent of fs.readdirSync(baseBranch, { withFileTypes: true })) {
            if (ent.isDirectory() && ent.name[0] === '$' && readOwnBoolSync(path.join(baseBranch, ent.name, 'class.js'), 'isStructure') === true) {
                structMeta = ent.name;
                break;
            }
        }
    }
    catch { /* ignore */ }
    if (!structMeta || structMeta === roleMeta)
        return [];
    const migrated = [];
    const walkProject = (dir) => {
        let entries;
        try {
            entries = fs.readdirSync(dir, { withFileTypes: true });
        }
        catch {
            return;
        }
        for (const ent of entries) {
            if (!ent.isDirectory())
                continue;
            if (ent.name.startsWith('$') || ent.name.startsWith('.') || ent.name.startsWith('#') || ent.name === 'MODULES' || SCAFFOLD_SKIP.has(ent.name))
                continue;
            const childDir = path.join(dir, ent.name);
            const oldMeta = path.join(childDir, structMeta);
            const newMeta = path.join(childDir, roleMeta);
            if (fs.existsSync(oldMeta) && !fs.existsSync(newMeta)) {
                try {
                    fs.renameSync(oldMeta, newMeta);
                    migrated.push(childDir);
                }
                catch { /* ignore */ }
            }
            walkProject(childDir);
        }
    };
    const rootAbs = String(rootDir || process.cwd());
    try {
        for (const top of fs.readdirSync(rootAbs, { withFileTypes: true })) {
            if (!top.isDirectory() || top.name.startsWith('$') || top.name.startsWith('.'))
                continue;
            const containerDir = path.join(rootAbs, top.name);
            const domainDirs = fs.readdirSync(containerDir, { withFileTypes: true }).filter(e => e.isDirectory() && e.name[0] === '$');
            if (!domainDirs.some(d => readOwnBoolSync(path.join(containerDir, d.name, 'class.js'), 'archiveType') !== undefined || /\barchiveType\s*:/.test(fs.existsSync(path.join(containerDir, d.name, 'class.js')) ? fs.readFileSync(path.join(containerDir, d.name, 'class.js'), 'utf-8') : '')))
                continue;
            for (const proj of fs.readdirSync(containerDir, { withFileTypes: true })) {
                if (!proj.isDirectory() || proj.name.startsWith('$') || proj.name.startsWith('.'))
                    continue;
                walkProject(path.join(containerDir, proj.name));
            }
        }
    }
    catch { /* ignore */ }
    return migrated;
}

/** Прочитать собственные объявления дочерних $-типов из `<dir>/<type>/$folder/$class`. */
export function readOwnChildTypesSync(realDir, type) {
    if (!realDir || !type)
        return [];
    return readDeclaredChildTypesSync(path.join(realDir, type, '$folder', '$class'));
}

const SCAFFOLD_SKIP = new Set(['node_modules', 'history', 'logs']);

/**
 * Сформировать тонкий class.js (label, ancestor, icon и $public.form) из эталонного class.js модуля:
 * все поля (FIELDS), правила проводок (POSTINGS), структуры и обработчики наследуются через ancestor.
 */
export function extractStubClassJsSync(srcClassFile, fallbackLabel = '', isModule = false, ancestorPath = '') {
    let text = '';
    try {
        if (srcClassFile && fs.existsSync(srcClassFile))
            text = fs.readFileSync(srcClassFile, 'utf-8');
    }
    catch { /* fallback */ }
    const labelMatch = /\blabel\s*:\s*(['"])((?:\\.|(?!\1).)*)\1/.exec(text);
    const iconMatch = /\bicon\s*:\s*(['"])((?:\\.|(?!\1).)*)\1/.exec(text);
    const formMatch = /\$public\s*:\s*\{[^}]*\bform\s*:\s*(['"])((?:\\.|(?!\1).)*)\1/s.exec(text);
    const label = (labelMatch?.[2] || fallbackLabel || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'");
    const ancestor = String(ancestorPath || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'");
    const icon = isModule ? '' : (iconMatch?.[2] || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'");
    const form = (formMatch?.[2] || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'");
    const lines = ['export default {'];
    if (label)
        lines.push(`    label: '${label}',`);
    if (ancestor)
        lines.push(`    ancestor: '${ancestor}',`);
    if (icon)
        lines.push(`    icon: '${icon}',`);
    if (form)
        lines.push(`    $public: {\n        form: '${form}',\n    },`);
    lines.push('}\n');
    return lines.join('\n');
}

/**
 * Развернуть каркас всех вложенных классов эталонного модуля `/MODULES/<id>`
 * в целевую папку модуля внутри организации (`<base>/MODULES/<id>`).
 */
export function scaffoldModuleTreeSync(srcModuleDir, dstModuleDir, ancestorBase = '') {
    if (!srcModuleDir || !dstModuleDir || !fs.existsSync(srcModuleDir))
        return 0;
    const relFromCwd = path.relative(process.cwd(), path.resolve(srcModuleDir)).split(path.sep).join('/');
    const autoBase = (relFromCwd && !relFromCwd.startsWith('..')) ? '/' + relFromCwd : '';
    const ancRoot = (ancestorBase || autoBase).replace(/\/+$/, '');
    let created = 0;
    function walk(rel) {
        const curSrc = rel ? path.join(srcModuleDir, rel) : srcModuleDir;
        let entries;
        try {
            entries = fs.readdirSync(curSrc, { withFileTypes: true });
        }
        catch {
            return;
        }
        const dirs = entries.filter(e => e.isDirectory()).map(e => e.name);
        const metas = dirs.filter(n => n[0] === '$');
        for (const type of metas) {
            const srcFile = path.join(curSrc, type, 'class.js');
            if (rel && fs.existsSync(srcFile)) {
                const dstFile = path.join(dstModuleDir, rel, type, 'class.js');
                if (!fs.existsSync(dstFile)) {
                    const relPosix = rel.split(path.sep).join('/');
                    const ancPath = ancRoot ? `${ancRoot}/${relPosix}` : '';
                    fs.mkdirSync(path.dirname(dstFile), { recursive: true });
                    fs.writeFileSync(dstFile, extractStubClassJsSync(srcFile, path.basename(rel), false, ancPath), 'utf-8');
                    created++;
                }
                const srcSeed = path.join(curSrc, type, 'seed.json');
                const dstSeed = path.join(dstModuleDir, rel, type, 'seed.json');
                if (fs.existsSync(srcSeed) && !fs.existsSync(dstSeed)) {
                    fs.mkdirSync(path.dirname(dstSeed), { recursive: true });
                    fs.copyFileSync(srcSeed, dstSeed);
                }
            }
        }
        for (const name of dirs) {
            if (name[0] === '$' || name[0] === '.' || name[0] === '#' || SCAFFOLD_SKIP.has(name))
                continue;
            walk(rel ? path.join(rel, name) : name);
        }
    }
    walk('');
    return created;
}

/** Найти class.js метапапки в физической директории (с предпочтением указанного типа). */
function findMetaClassFileInDir(dir, preferredMeta = '') {
    if (!dir || !fs.existsSync(dir))
        return '';
    if (preferredMeta) {
        const direct = path.join(dir, preferredMeta, 'class.js');
        if (fs.existsSync(direct))
            return direct;
    }
    const meta = findFirstMetaDirNameSync(dir);
    if (!meta)
        return '';
    const file = path.join(dir, meta, 'class.js');
    return fs.existsSync(file) ? file : '';
}

/** Найти корневой эталон модуля по имени папки. */
function findRootModuleMetaClassFileSync(rootDir, moduleId) {
    if (!moduleId)
        return { classFile: '', workPath: '' };
    const entry = resolveSystemModuleEntrySync(rootDir, { id: moduleId });
    if (!entry?.metaDir)
        return { classFile: '', workPath: '' };
    const classFile = path.join(entry.metaDir, 'class.js');
    if (!fs.existsSync(classFile))
        return { classFile: '', workPath: '' };
    return { classFile, workPath: entry.workPath || '' };
}

/**
 * Восстановить у проектных копий-заглушек плагинов отсутствующий или битый `ancestor`
 * на корневой эталон. Локальные `label`, `disabled` и другие свойства заглушки
 * сохраняются; файлы с собственной логикой/метаданными не трогаются.
 */
export function repairProjectModuleStubAncestorsSync(rootDir = process.cwd()) {
    const absRoot = path.resolve(rootDir);
    if (!fs.existsSync(absRoot))
        return 0;
    let repaired = 0;
    const rootCache = new Map();
    const rootFor = (moduleId) => {
        if (!rootCache.has(moduleId))
            rootCache.set(moduleId, findRootModuleMetaClassFileSync(absRoot, moduleId));
        return rootCache.get(moduleId);
    };
    const escapeJs = s => String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
    const repairMetaFile = (classFile, moduleId, metaName) => {
        if (!isModuleType(metaName))
            return false;
        let txt = '';
        try { txt = fs.readFileSync(classFile, 'utf-8'); }
        catch { return false; }
        if (!txt || !/export\s+default\s*\{/.test(txt))
            return false;
        // Тонкая заглушка: без собственных METADATA, функций и стрелочных методов.
        if (/\bMETADATA\s*:/.test(txt) || /\bfunction\b/.test(txt) || /=>/.test(txt) || /\basync\s+/.test(txt))
            return false;
        const root = rootFor(moduleId);
        if (!root.classFile || !root.workPath)
            return false;
        const ancMatch = /\bancestor\s*:\s*(['"])((?:\\.|(?!\1).)*)\1/.exec(txt);
        if (ancMatch) {
            const anc = String(ancMatch[2] || '').replace(/\\(['"\\])/g, '$1').trim();
            if (anc) {
                const ancDir = path.resolve(absRoot, ...anc.replace(/^\/+/, '').split('/').filter(Boolean));
                if (ancDir.startsWith(absRoot + path.sep) && findMetaClassFileInDir(ancDir, metaName))
                    return false;
            }
            const nextText = txt.slice(0, ancMatch.index)
                + `ancestor: '${escapeJs(root.workPath)}'`
                + txt.slice(ancMatch.index + ancMatch[0].length);
            if (nextText !== txt) {
                fs.writeFileSync(classFile, nextText, 'utf-8');
                return true;
            }
            return false;
        }
        const eol = txt.includes('\r\n') ? '\r\n' : '\n';
        const nextText = txt.replace(
            /export\s+default\s*\{/,
            `export default {${eol}    ancestor: '${escapeJs(root.workPath)}',`
        );
        if (nextText !== txt) {
            fs.writeFileSync(classFile, nextText, 'utf-8');
            return true;
        }
        return false;
    };
    const walkProjectModule = (pluginDir, moduleId) => {
        const metaName = findFirstMetaDirNameSync(pluginDir);
        if (!metaName)
            return;
        const classFile = path.join(pluginDir, metaName, 'class.js');
        if (!fs.existsSync(classFile))
            return;
        if (repairMetaFile(classFile, moduleId, metaName))
            repaired++;
    };
    try {
        for (const top of fs.readdirSync(absRoot, { withFileTypes: true })) {
            if (!top.isDirectory() || top.name[0] === '$' || top.name[0] === '.' || top.name[0] === '#' || SCAFFOLD_SKIP.has(top.name))
                continue;
            const topDir = path.join(absRoot, top.name);
            for (const proj of fs.readdirSync(topDir, { withFileTypes: true })) {
                if (!proj.isDirectory() || proj.name[0] === '$' || proj.name[0] === '.' || proj.name[0] === '#')
                    continue;
                const projDir = path.join(topDir, proj.name);
                const walk = (dir, depth) => {
                    if (depth > 4)
                        return;
                    let entries = [];
                    try { entries = fs.readdirSync(dir, { withFileTypes: true }); }
                    catch { return; }
                    for (const ent of entries) {
                        if (!ent.isDirectory() || ent.name[0] === '$' || ent.name[0] === '.' || ent.name[0] === '#' || SCAFFOLD_SKIP.has(ent.name))
                            continue;
                        const subDir = path.join(dir, ent.name);
                        const metaName = findFirstMetaDirNameSync(subDir);
                        if (isModuleType(metaName))
                            walkProjectModule(subDir, ent.name);
                        walk(subDir, depth + 1);
                    }
                };
                walk(projDir, 0);
            }
        }
    }
    catch { /* ignore */ }
    return repaired;
}

/**
 * Восстановить у stub-классов подключённых модулей в проектах затёртые при прежнем
 * скаффолдинге `label` (когда `label === id`), взяв их из `ancestor`,
 * и обновить иконку/цвет домена модулей.
 */
export function repairProjectModuleStubLabelsSync(rootDir = process.cwd()) {
    const absRoot = path.resolve(rootDir);
    if (!fs.existsSync(absRoot))
        return 0;
    let repaired = 0;

    const findMetaClassFile = (dir, preferredMeta) => {
        if (!fs.existsSync(dir))
            return '';
        if (preferredMeta) {
            const direct = path.join(dir, preferredMeta, 'class.js');
            if (fs.existsSync(direct))
                return direct;
        }
        try {
            const meta = fs.readdirSync(dir, { withFileTypes: true })
                .find(e => e.isDirectory() && e.name[0] === '$' && e.name !== '$folder' && e.name !== '$file');
            if (meta) {
                const f = path.join(dir, meta.name, 'class.js');
                if (fs.existsSync(f))
                    return f;
            }
        }
        catch { /* ignore */ }
        return '';
    };

    const walkModDir = (curDir, folderId) => {
        let entries;
        try {
            entries = fs.readdirSync(curDir, { withFileTypes: true });
        }
        catch {
            return;
        }
        for (const ent of entries) {
            if (!ent.isDirectory())
                continue;
            const name = ent.name;
            if (name[0] === '.' || name[0] === '#' || SCAFFOLD_SKIP.has(name))
                continue;
            if (name[0] === '$') {
                if (name === '$folder' || name === '$file')
                    continue;
                const clsFile = path.join(curDir, name, 'class.js');
                if (!fs.existsSync(clsFile))
                    continue;
                try {
                    const stubText = fs.readFileSync(clsFile, 'utf-8');
                    const ancMatch = /\bancestor\s*:\s*(['"])((?:\\.|(?!\1).)*)\1/.exec(stubText);
                    if (!ancMatch)
                        continue;
                    const ancRel = ancMatch[2].trim().replace(/^\/+/, '');
                    if (!ancRel)
                        continue;
                    const ownLblMatch = /\blabel\s*:\s*(['"])((?:\\.|(?!\1).)*)\1/.exec(stubText);
                    const ownLbl = ownLblMatch ? ownLblMatch[2] : '';
                    if (ownLbl && ownLbl !== folderId)
                        continue;
                    const ancDir = path.resolve(absRoot, ...ancRel.split('/').filter(Boolean));
                    if (!ancDir.startsWith(absRoot + path.sep))
                        continue;
                    const ancFile = findMetaClassFile(ancDir, name);
                    if (!ancFile)
                        continue;
                    const ancText = fs.readFileSync(ancFile, 'utf-8');
                    const ancLblMatch = /\blabel\s*:\s*(['"])((?:\\.|(?!\1).)*)\1/.exec(ancText);
                    const ancLbl = ancLblMatch ? ancLblMatch[2].trim() : '';
                    if (!ancLbl || ancLbl === ownLbl)
                        continue;
                    const escaped = ancLbl.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
                    let nextText = stubText;
                    if (ownLblMatch) {
                        nextText = stubText.replace(ownLblMatch[0], `label: '${escaped}'`);
                    }
                    else if (/export\s+default\s*\{/.test(stubText)) {
                        nextText = stubText.replace(/export\s+default\s*\{/, `export default {\n    label: '${escaped}',`);
                    }
                    if (nextText !== stubText) {
                        fs.writeFileSync(clsFile, nextText, 'utf-8');
                        repaired++;
                    }
                }
                catch { /* ignore */ }
                continue;
            }
            walkModDir(path.join(curDir, name), name);
        }
    };

    try {
        for (const top of fs.readdirSync(absRoot, { withFileTypes: true })) {
            if (!top.isDirectory() || top.name[0] === '$' || top.name[0] === '.' || top.name[0] === '#' || SCAFFOLD_SKIP.has(top.name))
                continue;
            const topDir = path.join(absRoot, top.name);
            for (const proj of fs.readdirSync(topDir, { withFileTypes: true })) {
                if (!proj.isDirectory() || proj.name[0] === '$' || proj.name[0] === '.' || proj.name[0] === '#')
                    continue;
                const projDir = path.join(topDir, proj.name);
                for (const modEnt of fs.readdirSync(projDir, { withFileTypes: true })) {
                    if (!modEnt.isDirectory() || modEnt.name[0] === '$' || modEnt.name[0] === '.' || modEnt.name[0] === '#')
                        continue;
                    walkModDir(path.join(projDir, modEnt.name), modEnt.name);
                }
            }
        }
    }
    catch { /* ignore */ }
    return repaired;
}

function findFirstMetaDirNameSync(absDir) {
    try {
        if (!absDir || !fs.existsSync(absDir))
            return '';
        const ent = fs.readdirSync(absDir, { withFileTypes: true }).find(e => e.isDirectory() && e.name[0] === '$' && e.name !== '$folder' && e.name !== '$file');
        return ent ? ent.name : '';
    }
    catch {
        return '';
    }
}

/**
 * Гарантировать наличие домена-группы `<baseDir>/MODULES/<group>`
 * с `ancestor`, наследующего название и иконку раздела.
 */
export function ensureBaseModuleGroupDomainSync(baseDir, groupRel = '', modulesRoot = './MODULES', workPrefix = '') {
    if (!baseDir || !groupRel)
        return;
    const segs = String(groupRel).split('/').filter(Boolean);
    if (!segs.length)
        return;
    const rootAbs = path.resolve(modulesRoot);
    const prefix = workPrefix || ('/' + (path.basename(rootAbs) || 'MODULES'));
    let curRel = '';
    for (const seg of segs) {
        curRel = curRel ? `${curRel}/${seg}` : seg;
        const srcGrpDir = path.join(rootAbs, ...curRel.split('/'));
        const metaName = findFirstMetaDirNameSync(srcGrpDir);
        if (!metaName)
            continue;
        const grpDstDir = path.join(baseDir, 'MODULES', ...curRel.split('/'));
        const grpDstClass = path.join(grpDstDir, metaName, 'class.js');
        if (!fs.existsSync(grpDstClass)) {
            const srcClass = path.join(srcGrpDir, metaName, 'class.js');
            const ancPath = `${prefix}/${curRel}`;
            fs.mkdirSync(path.dirname(grpDstClass), { recursive: true });
            const stub = fs.existsSync(srcClass)
                ? extractStubClassJsSync(srcClass, seg, false, ancPath)
                : `export default {\n    label: '${seg.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}',\n    ancestor: '${ancPath.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}',\n}\n`;
            fs.writeFileSync(grpDstClass, stub, 'utf-8');
        }
    }
}

export function parseModuleList(raw) {
    if (!raw)
        return [];
    const list = Array.isArray(raw) ? raw : String(raw).split(',');
    return [...new Set(list.map(x => safeNodeName(String(x ?? '').trim())).filter(Boolean))];
}

/** Подобрать подходящую по смыслу иконку для подразделения ($structure) по его названию или id. */
export function inferStructureIcon(label = '', id = '') {
    const s = `${label || ''} ${id || ''}`.toLowerCase();
    if (/(^|[^a-zа-яё0-9])(ai|ml|llm|ии)([^a-zа-яё0-9]|$)|нейро|искусствен|интеллект|робот/i.test(s))
        return 'carbon:machine-learning-model';
    if (/(^|[^a-zа-яё0-9])(rnd|r&d|lab|research\w*)([^a-zа-яё0-9]|$)|исслед|наук|науч|лабор/i.test(s))
        return 'carbon:chemistry';
    if (/(^|[^a-zа-яё0-9])(fin\w*|acc\w*)([^a-zа-яё0-9]|$)|бухгалт|финанс|казнач|расчет|расчёт|банк/i.test(s))
        return 'icons:account-balance';
    if (/(^|[^a-zа-яё0-9])(warehouse\w*|stock\w*|store\w*)([^a-zа-яё0-9]|$)|склад|хранен|резервуар/i.test(s))
        return 'icons:store';
    if (/(^|[^a-zа-яё0-9])(sale\w*|commerc\w*)([^a-zа-яё0-9]|$)|продаж|сбыт|коммерч|клиент/i.test(s))
        return 'icons:shopping-cart';
    if (/(^|[^a-zа-яё0-9])(purchas\w*|procur\w*|buy\w*)([^a-zа-яё0-9]|$)|закуп|снабж/i.test(s))
        return 'carbon:shopping-bag';
    if (/(^|[^a-zа-яё0-9])(logist\w*|transp\w*|deliver\w*)([^a-zа-яё0-9]|$)|логист|трансп|достав|перевоз/i.test(s))
        return 'lineawesome:shuttle-van-solid';
    if (/(^|[^a-zа-яё0-9])(hr|person\w*|staff\w*)([^a-zа-яё0-9]|$)|кадр|персонал|рекрут/i.test(s))
        return 'icons:assignment-ind';
    if (/(^|[^a-zа-яё0-9])(legal\w*|law\w*)([^a-zа-яё0-9]|$)|юрид|юрист|правов|договор/i.test(s))
        return 'icons:gavel';
    if (/(^|[^a-zа-яё0-9])(it|dev\w*|soft\w*|tech\w*)([^a-zа-яё0-9]|$)|разработ|программ|информац|технолог|автоматиз/i.test(s))
        return 'icons:code';
    if (/(^|[^a-zа-яё0-9])(prod\w*|manufact\w*|factory)([^a-zа-яё0-9]|$)|производств|цех|завод|фасов/i.test(s))
        return 'carbon:industry';
    if (/(^|[^a-zа-яё0-9])(market\w*|pr|advert\w*)([^a-zа-яё0-9]|$)|маркетинг|реклам|продвиж/i.test(s))
        return 'carbon:bullhorn';
    if (/(^|[^a-zа-яё0-9])(sec\w*|guard\w*)([^a-zа-яё0-9]|$)|безопасн|охран/i.test(s))
        return 'icons:security';
    return 'odant:structure';
}

/** Вставить icon в export default, если поля ещё нет. */
export function ensureIconField(post, icon) {
    const raw = String(post || '');
    const clean = String(icon || '').trim();
    if (!clean || /\bicon\s*:/.test(raw))
        return raw;
    const m = raw.match(/export\s+default\s*\{/);
    if (m)
        return raw.slice(0, m.index + m[0].length) + '\n    icon: ' + JSON.stringify(clean) + ',' + raw.slice(m.index + m[0].length);
    if (/^\s*\{/.test(raw))
        return raw.replace(/^\s*\{/, '{ icon: ' + JSON.stringify(clean) + ', ');
    return raw;
}

/** Вставить model в export default, если поля ещё нет. */
export function ensureModelField(post, tag) {
    const raw = String(post || '');
    if (!tag || /\bmodel\s*:/.test(raw))
        return raw;
    const m = raw.match(/export\s+default\s*\{/);
    if (m)
        return raw.slice(0, m.index + m[0].length) + '\n    model: ' + JSON.stringify(tag) + ',' + raw.slice(m.index + m[0].length);
    if (/^\s*\{/.test(raw))
        return raw.replace(/^\s*\{/, '{ model: ' + JSON.stringify(tag) + ', ');
    return raw;
}

/** class.js post → device object (или null). */
export async function parseCreateDevice(post, importScriptFn) {
    const raw = String(post || '').trim();
    if (!raw)
        return null;
    try {
        const script = /export\s+default/.test(raw) ? raw : ('export default ' + raw);
        return await importScriptFn(script);
    }
    catch {
        return null;
    }
}

/** Ребёнок с тем же model в meta/class.js. */
export async function findChildWithModel(parent, modelKey) {
    const key = String(modelKey || '');
    if (!key || !parent)
        return null;
    const kids = (await parent.children) || [];
    for (const child of kids) {
        try {
            const mf = await child.meta_file;
            let data = null;
            if (mf && typeof mf.importScript === 'function')
                data = await mf.importScript();
            else if (typeof child.import === 'function')
                data = await child.import();
            if (data && String(data.model || '') === key)
                return child;
        }
        catch { /* следующий */ }
    }
    return null;
}
