/**
 * Каталог видов товаров Маркетплейса WORK и матрица установки/прав.
 *
 * Семь видов: готовая конфигурация (project), плагин (plugin), класс данных (class),
 * локальная модель ИИ (model), роль (role), навык (skill), субагент (agent).
 * Пакеты навыков и субагентов — лёгкая экспертиза в ai/ без нового типа дерева.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const typeName = (name) => String.fromCharCode(36) + name;

export const MARKETPLACE_ITEM_KINDS = Object.freeze([
    'project',
    'plugin',
    'class',
    'model',
    'role',
    'skill',
    'agent',
]);

const KIND_ALIASES = Object.freeze({
    template: 'project',
    config: 'project',
    configuration: 'project',
    other: 'plugin',
    module: 'plugin',
    ai: 'model',
    weights: 'model',
    skill: 'skill',
    agent: 'agent',
    role: 'role',
    class: 'class',
    data: 'class',
    project: 'project',
    plugin: 'plugin',
    model: 'model',
});

export function normalizeItemKind(kind) {
    const k = String(kind || 'plugin').trim().toLowerCase();
    if (MARKETPLACE_ITEM_KINDS.includes(k))
        return k;
    return KIND_ALIASES[k] || 'plugin';
}

/** Вид товара по метапапке класса (`$plugin` → plugin, `$ai` → model, `$data` → class…); пусто — не товар. */
export function itemKindForMetaDir(metaDir) {
    const name = String(metaDir || '').trim();
    if (!name || name[0] !== '$')
        return '';
    if (name === '$' + 'module')
        return 'plugin';
    for (const k of MARKETPLACE_ITEM_KINDS) {
        if (ITEM_KIND_SPECS[k].treeType === name)
            return k;
    }
    return '';
}

/** Вид товара по цепочке типов узла (`['$class', '$data', '$catalog']` → class): первый шаг, известный реестру видов. */
export function itemKindForTypeChain(chain = []) {
    for (const step of (Array.isArray(chain) ? chain : [])) {
        const k = itemKindForMetaDir(step);
        if (k)
            return k;
    }
    return '';
}

export function packageExtensionForKind(kind) {
    return '.' + typeName(normalizeItemKind(kind));
}

export const ITEM_KIND_SPECS = Object.freeze({
    project: Object.freeze({
        kind: 'project',
        label: 'Готовая конфигурация',
        treeType: typeName('project'),
        targetRoot: 'projects',
        requiresRootBoss: true,
        requiresProjectBoss: false,
        includesWeights: false,
        stripOnPack: false,
        description: 'Готовая конфигурация организации (проект с классами, ролями и шаблонами данных)',
    }),
    plugin: Object.freeze({
        kind: 'plugin',
        label: 'Плагин',
        treeType: typeName('plugin'),
        targetRoot: 'plugins',
        requiresRootBoss: true,
        requiresProjectBoss: false,
        includesWeights: false,
        stripOnPack: false,
        description: 'Серверный или прикладной плагин',
    }),
    class: Object.freeze({
        kind: 'class',
        label: 'Класс данных',
        treeType: typeName('data'),
        targetRoot: 'projectData',
        requiresRootBoss: false,
        requiresProjectBoss: true,
        includesWeights: false,
        stripOnPack: false,
        description: 'Справочник, регистр, операция или структура для установки в проект',
    }),
    model: Object.freeze({
        kind: 'model',
        label: 'Локальная модель ИИ',
        treeType: typeName('ai'),
        targetRoot: 'models',
        requiresRootBoss: true,
        requiresProjectBoss: false,
        includesWeights: true,
        stripOnPack: false,
        description: 'Модель ИИ с весами и настройками провайдера; веса поставляются потоково',
    }),
    role: Object.freeze({
        kind: 'role',
        label: 'Роль',
        treeType: typeName('role'),
        targetRoot: 'projectRole',
        requiresRootBoss: false,
        requiresProjectBoss: true,
        includesWeights: false,
        stripOnPack: true,
        description: 'Прикладная роль с экспертизой ai/ и настройками',
    }),
    skill: Object.freeze({
        kind: 'skill',
        label: 'Навык',
        treeType: '',
        targetRoot: 'aiSkills',
        requiresRootBoss: false,
        requiresProjectBoss: false,
        includesWeights: false,
        stripOnPack: false,
        description: 'Лёгкий пакет навыка (SKILL.md и ресурсы) в ai/skills/<id>',
    }),
    agent: Object.freeze({
        kind: 'agent',
        label: 'Субагент',
        treeType: '',
        targetRoot: 'aiAgents',
        requiresRootBoss: false,
        requiresProjectBoss: false,
        includesWeights: false,
        stripOnPack: false,
        description: 'Лёгкий пакет субагента (<id>.md и навыки) в ai/agents',
    }),
});

export function getItemKindSpec(kind) {
    return ITEM_KIND_SPECS[normalizeItemKind(kind)] || ITEM_KIND_SPECS.plugin;
}

function safeId(raw = '') {
    return String(raw || '')
        .trim()
        .replace(/\.(project|plugin|class|model|role|skill|agent)$/i, '')
        .replace(/[\\/]/g, '_')
        .replace(/[^\w.\-А-Яа-яЁё ]+/g, '')
        .replace(/\s+/g, '_')
        .slice(0, 120) || 'item';
}

/**
 * Определить цель установки и права для товара.
 * @param {string} kind
 * @param {{id?:string, folderName?:string, moduleId?:string, provider?:string, hasHandlers?:boolean}} meta
 * @param {{targetPath?:string, projectPath?:string, provider?:string, rootBoss?:boolean, projectBoss?:boolean, roleOwner?:boolean}} opts
 */
export function resolveInstallTarget(kind, meta = {}, opts = {}) {
    const spec = getItemKindSpec(kind);
    const k = spec.kind;
    const folder = safeId(meta.folderName || meta.id || meta.moduleId || '');
    const projectPath = String(opts.projectPath || meta.projectPath || '').replace(/\/+$/, '');
    const hasHandlers = meta.hasHandlers === true;
    const base = {
        kind: k,
        label: spec.label,
        treeType: spec.treeType,
        requiresRootBoss: spec.requiresRootBoss || hasHandlers,
        requiresProjectBoss: spec.requiresProjectBoss,
        requiresRoleOwner: k === 'skill' || k === 'agent',
        includesWeights: spec.includesWeights,
        packageExtension: packageExtensionForKind(k),
    };
    if (k === 'project') {
        const relativePath = `${'PRO' + 'JECTS'}/${folder}`;
        return { ...base, targetRoot: spec.targetRoot, folderName: folder, relativePath, targetPath: opts.targetPath || `/${relativePath}` };
    }
    if (k === 'plugin') {
        const relativePath = `${'PLU' + 'GINS'}/${folder}`;
        return { ...base, targetRoot: spec.targetRoot, folderName: folder, relativePath, targetPath: opts.targetPath || `/${relativePath}` };
    }
    if (k === 'model') {
        const provider = safeId(opts.provider || meta.provider || 'Local');
        const relativePath = `${'MOD' + 'ELS'}/${provider}/${folder}`;
        return { ...base, targetRoot: spec.targetRoot, folderName: folder, provider, relativePath, targetPath: opts.targetPath || `/${relativePath}` };
    }
    if (k === 'role') {
        const id = safeId(meta.id || meta.folderName || 'role');
        return { ...base, targetRoot: spec.targetRoot, folderName: id, relativePath: projectPath ? `${projectPath}/${id}` : id, targetPath: opts.targetPath || (projectPath ? `${projectPath}/${id}` : id) };
    }
    if (k === 'class') {
        return { ...base, targetRoot: spec.targetRoot, folderName: folder, relativePath: opts.targetPath || (projectPath ? `${projectPath}/${folder}` : folder), targetPath: opts.targetPath || (projectPath ? `${projectPath}/${folder}` : folder) };
    }
    if (k === 'skill') {
        const id = safeId(meta.id || meta.skillId || meta.moduleId || 'skill');
        const basePath = String(opts.targetPath || projectPath || '/').replace(/\/+$/, '');
        return { ...base, targetRoot: spec.targetRoot, folderName: id, relativePath: `${basePath}/ai/skills/${id}`, targetPath: `${basePath}/ai/skills/${id}` };
    }
    const id = safeId(meta.id || meta.agentId || meta.moduleId || 'agent');
    const basePath = String(opts.targetPath || projectPath || '/').replace(/\/+$/, '');
    return { ...base, targetRoot: spec.targetRoot, folderName: id, relativePath: `${basePath}/ai/agents/${id}.md`, targetPath: `${basePath}/ai/agents/${id}.md` };
}

/** Матрица прав установки на клиентском сервере WORK. */
export const KIND_PERMISSION_MATRIX = Object.freeze({
    project: Object.freeze({ rootBoss: true, projectBoss: false, roleOwner: false }),
    plugin: Object.freeze({ rootBoss: true, projectBoss: false, roleOwner: false }),
    class: Object.freeze({ rootBoss: true, projectBoss: true, roleOwner: false }),
    model: Object.freeze({ rootBoss: true, projectBoss: false, roleOwner: false }),
    role: Object.freeze({ rootBoss: true, projectBoss: true, roleOwner: false }),
    skill: Object.freeze({ rootBoss: true, projectBoss: true, roleOwner: true }),
    agent: Object.freeze({ rootBoss: true, projectBoss: true, roleOwner: true }),
});

/** Может ли субъект установить товар вида kind (любой серверный код handlers/ требует BOSS корня). */
export function canInstallKind(kind, { rootBoss = false, projectBoss = false, roleOwner = false, hasHandlers = false } = {}) {
    if (hasHandlers)
        return rootBoss === true;
    const row = KIND_PERMISSION_MATRIX[normalizeItemKind(kind)] || KIND_PERMISSION_MATRIX.plugin;
    return Boolean((row.rootBoss && rootBoss) || (row.projectBoss && projectBoss) || (row.roleOwner && roleOwner));
}

/** Убрать закрытые персональные поля `#security` из class.js роли при упаковке. */
export function stripPrivateRoleFields(source = '') {
    const text = String(source || '');
    const re = /(?:"#security"|'#security'|#security)\s*:\s*\{/g;
    let out = text;
    let guard = 0;
    while (guard < 20) {
        guard += 1;
        re.lastIndex = 0;
        const m = re.exec(out);
        if (!m)
            break;
        const start = m.index;
        const braceStart = out.indexOf('{', start);
        if (braceStart < 0)
            break;
        let depth = 0;
        let end = braceStart;
        let inStr = '';
        let esc = false;
        for (; end < out.length; end += 1) {
            const ch = out[end];
            if (inStr) {
                if (esc) { esc = false; continue; }
                if (ch === '\\') { esc = true; continue; }
                if (ch === inStr) inStr = '';
                continue;
            }
            if (ch === '"' || ch === "'" || ch === '`') { inStr = ch; continue; }
            if (ch === '{') depth += 1;
            else if (ch === '}') {
                depth -= 1;
                if (depth === 0) { end += 1; break; }
            }
        }
        let tail = end;
        if (out[tail] === ',') tail += 1;
        out = out.slice(0, start) + out.slice(tail);
    }
    return out;
}

/** Потоково посчитать SHA-256 файла (без загрузки в память). */
export function hashFileSha256Sync(filePath, chunkSize = 1024 * 1024) {
    const h = crypto.createHash('sha256');
    const fd = fs.openSync(filePath, 'r');
    try {
        const buf = Buffer.allocUnsafe(chunkSize);
        let pos = 0;
        while (true) {
            const n = fs.readSync(fd, buf, 0, chunkSize, pos);
            if (n <= 0)
                break;
            h.update(buf.subarray(0, n));
            pos += n;
        }
    }
    finally {
        fs.closeSync(fd);
    }
    return h.digest('hex');
}

/** Собрать файлы весов модели (потоковое хеширование, без чтения целиком в память). */
export function collectWeightFiles(moduleDir) {
    const out = [];
    if (!moduleDir || !fs.existsSync(moduleDir))
        return out;
    const weightExt = /\.(gguf|safetensors|onnx|bin|pt|ckpt)$/i;
    const walk = (dir, relPrefix = '') => {
        for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
            const rel = relPrefix ? `${relPrefix}/${ent.name}` : ent.name;
            const abs = path.join(dir, ent.name);
            if (ent.isDirectory()) {
                if (['node_modules', '.git', '.svn', '#security', '#secret', '#system', '#datasets', '#adapters', 'logs', 'history'].includes(ent.name))
                    continue;
                walk(abs, rel);
                continue;
            }
            if (!ent.isFile())
                continue;
            const inWeights = rel.split('/').includes('#weights');
            if (inWeights || weightExt.test(ent.name)) {
                const size = fs.statSync(abs).size;
                out.push({ path: rel, abs, size, sha256: hashFileSha256Sync(abs) });
            }
        }
    };
    walk(moduleDir, '');
    return out;
}

/** Проверить обязательные файлы пакета для вида товара. */
export function validateKindPackage(kind, files = []) {
    const k = normalizeItemKind(kind);
    const paths = files.map(f => (typeof f === 'string' ? f : f.path || '')).map(p => p.replace(/\\/g, '/'));
    const errors = [];
    if (k === 'skill' && !paths.some(p => p === 'SKILL.md' || p.endsWith('/SKILL.md')))
        errors.push('Пакет навыка должен содержать SKILL.md');
    if (k === 'agent' && !paths.some(p => /(^|\/)[^/]+\.md$/i.test(p) && !/README\.md$/i.test(p)))
        errors.push('Пакет субагента должен содержать файл <id>.md');
    const metaName = getItemKindSpec(k).treeType.replace(/^\$/, '');
    if (['project', 'plugin', 'class', 'model', 'role'].includes(k) && metaName) {
        const hasMetaClass = paths.some(p => p.split('/').some(seg => seg === getItemKindSpec(k).treeType));
        if (!hasMetaClass && k !== 'class')
            errors.push(`В пакете отсутствует метапапка ${getItemKindSpec(k).treeType}`);
        if (k === 'class' && !paths.some(p => p.split('/').some(seg => seg.startsWith('$'))))
            errors.push('В пакете класса отсутствует метапапка типа');
    }
    return { ok: errors.length === 0, errors };
}
