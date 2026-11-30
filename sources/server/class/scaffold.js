/**
 * Утилиты создания классов, разбор объявлений дочерних типов и цепочек типов в ветках `$folder`,
 * и развёртывание каркаса модулей (scaffoldModuleTreeSync) внутри организаций ($organization) и проектов ($project).
 */
import * as fs from 'node:fs';
import path from 'node:path';
import { safeNodeName } from '../safe-node-name.js';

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
    if (!metaRealDir)
        return '';
    try {
        const file = path.join(String(metaRealDir), 'class.js');
        if (!fs.existsSync(file))
            return '';
        const src = fs.readFileSync(file, 'utf-8');
        const m = /\bancestor\s*:\s*(['"])((?:\\.|(?!\1).)*)\1/.exec(src);
        return m ? m[2].trim() : '';
    }
    catch {
        return '';
    }
}

/** Найти первое объявление `type` внутри ветки `$folder/$class` на диске (BFS), не заходя в `$folder`/`$file`. */
export function findTypePathOnDisk(classBranchDir, type) {
    if (!classBranchDir || !type || !fs.existsSync(classBranchDir))
        return null;
    const queue = [{ dir: classBranchDir, chain: ['$class'] }];
    while (queue.length) {
        const { dir, chain } = queue.shift();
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
            if (ent.name === type)
                return nextChain;
            queue.push({ dir: path.join(dir, ent.name), chain: nextChain });
        }
    }
    return null;
}

/** Проверить, отмечен ли тип `abstract: true` по пути объявления в ветке `$folder/$class`. */
export function isTypeAbstractInBranch(classBranchDir, chain) {
    if (!classBranchDir || !Array.isArray(chain) || chain.length < 2)
        return false;
    const clsFile = path.join(classBranchDir, ...chain.slice(1), 'class.js');
    return readOwnBoolSync(clsFile, 'abstract') === true;
}

/** Собрать допустимые дочерние $-типы из ветки `$folder/$class` (с `class.js` и без `abstract: true`). */
export function readDeclaredChildTypesSync(branchDir) {
    if (!branchDir || !fs.existsSync(branchDir))
        return [];
    const out = [];
    const walk = (dir) => {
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
            if (fs.existsSync(clsFile) && readOwnBoolSync(clsFile, 'abstract') !== true) {
                if (!out.includes(d.name))
                    out.push(d.name);
            }
            walk(sub);
        }
    };
    walk(branchDir);
    return out;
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
    const label = (fallbackLabel || labelMatch?.[2] || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'");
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

/** Гарантировать наличие домена MODULES/$domain внутри организации ($organization). */
export function ensureBaseModulesDomainSync(baseDir) {
    if (!baseDir)
        return;
    const domFile = path.join(baseDir, 'MODULES', '$domain', 'class.js');
    if (!fs.existsSync(domFile)) {
        fs.mkdirSync(path.dirname(domFile), { recursive: true });
        fs.writeFileSync(domFile, `export default {\n    label: 'Модули',\n    icon: 'odant:folder',\n}\n`, 'utf-8');
    }
    const declFile = path.join(baseDir, 'MODULES', '$domain', '$folder', '$class', '$module', 'class.js');
    if (!fs.existsSync(declFile)) {
        fs.mkdirSync(path.dirname(declFile), { recursive: true });
        fs.writeFileSync(declFile, `export default {\n    label: 'Модуль',\n    icon: 'odant:module',\n}\n`, 'utf-8');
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
