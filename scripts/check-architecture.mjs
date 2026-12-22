#!/usr/bin/env node
/**
 * Инварианты канона (docs/architecture.md, п. 10): сканер отклонений и «храповик».
 *
 * Сканер считает места, где код и дерево расходятся с каноном, и сверяет их с реестром
 * docs/architecture-deviations.json. Реестр может только сокращаться: новое отклонение — ошибка,
 * исправленное нужно вычеркнуть (`--prune`).
 *
 *   node scripts/check-architecture.mjs           отчёт; код 1, если есть новые или устаревшие записи
 *   node scripts/check-architecture.mjs --prune   вычеркнуть исправленное (добавлять не умеет)
 *   node scripts/check-architecture.mjs --init    создать реестр, если его ещё нет
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import parser from '@babel/parser';

export const ROOT = path.resolve(import.meta.dirname, '..');
export const CANON = 'docs/architecture.md';
export const REGISTRY = 'docs/architecture-deviations.json';
export const DIGEST = '$server/$folder/$class/ai/AGENT.md';

/** Формулировки п. 10 канона; тест сверяет их с документом. */
export const INVARIANTS = {
    1: 'В ядре нет имён типов, кроме базиса.',
    2: 'В коде нет корневых путей дерева.',
    3: 'Поведение определяется свойствами и файлами типа; списков типов нет.',
    4: 'Всё наследуемое собирается одной функцией через `~`.',
    5: 'Ссылки наследования — только `ancestor` и `types` в `class.js`; из пути ничего не вычисляется.',
    6: 'Чат (`form/chat`), REST `prompt` и `ai/memory.md` есть только у структур; пакеты `ai/` соответствуют стандарту.',
    7: 'Представления и вкладки — файлы типа; ветвлений по типу, видам и спец-каналам в формах и UI-библиотеках нет.',
    8: 'У сущности одно описание: списков в коде, дублирующих папки дерева, нет.',
    9: 'Прослоек совместимости и устаревших псевдонимов нет.',
    10: 'Назначение в структурах разделено — `BOSS` (0..1 руководитель точки) и `USERS` (список исполнителей только у `$role`); права владельца вычисляются сверху вниз, встроенных ролей `ADMIN`, `GUEST`, `CLIENT` нет.',
    11: 'Выжимка канона совпадает с каноном; пути в документах существуют, а живая документация и пакеты `ai/` не содержат отменённых понятий.',
    12: 'В ядре нет прикладной логики конкретного сервера/проекта: имён проекта, доменов, портальных ролей и путей прикладного уровня.',
};

/** Что именно считает сканер по каждому инварианту (пишется в реестр рядом с цифрами). */
export const MEASURES = {
    1: 'Ядро: имена типов, кроме базиса, в строках, шаблонах, регулярных выражениях и идентификаторах.',
    2: 'Ядро и системный типизатор: корневые пути дерева в строках и регулярных выражениях.',
    3: 'Ядро и системный типизатор (кроме форм): массивы, объекты и switch, перечисляющие типы.',
    4: 'Ядро вне sources/server/folder.js: обращения к послойным примитивам и собственным сборщикам слоёв.',
    5: 'Ядро: регулярные выражения и строковые проверки путей с именами типов или корневых узлов.',
    6: 'Дерево: memory.md/prompt/chat вне $structure, устаревший system.md, плоские skills/*.md или невалидный frontmatter ai/.',
    7: 'Формы (handlers/pages) и UI-библиотеки ($server/$folder/lib): ветвления по типу, видам, расширениям, DOM и спец-каналам.',
    8: 'Ядро без oda/: списки с именами узлов /MODELS, /SERVICES, /MODULES и константы *_PRESETS, *_TEMPLATES, *_CATALOG.',
    9: 'Ядро и системный типизатор: слова legacy, deprecated, backward, «устаревш», «для совместимости».',
    10: 'Ядро и системный типизатор: роли ADMIN, GUEST, CLIENT как строки и ключи.',
    11: 'Документы и пакеты ai/: битые пути в обратных кавычках и отменённые понятия канона в живой прозе.',
    12: 'Ядро (sources/, run.mjs): прикладные имена проекта/сервера поддержки, конкретные домены, portalPath/portalRole.',
};

/** Базис, известный ядру по имени (канон, п. 9). */
export const BASIS = ['$folder', '$file', '$class', '$handler'];
/** Папка плагинов/модулей внутри структуры (канон, п. 4) и маркеры ролей (п. 4.1) — не корневые пути. */
const NOT_ROOT_WHEN_BARE = ['MODULES', 'PLUGINS', 'USERS'];
/** Роли, которые канон убирает из встроенных (п. 4.1, инвариант 10). USER — поле назначения на $role. */
const EXTRA_ROLES = ['ADMIN', 'GUEST', 'CLIENT'];
/** Дом единственной функции сборки слоёв (канон, п. 3.4). */
const LAYER_HOME = 'sources/server/folder.js';
/** Универсальный контейнер форм (канон, п. 7). */
const FORM_CONTAINER = '$server/$folder/handlers/pages/form/$handler/class.js';
const FORM_FORBIDDEN_DOM = /\b(form-chat|oda-chat|chat-item|microchat-[a-z-]+)\b/;
const LIB_FORBIDDEN_DOM = /\b(form-chat|oda-chat|chat-item|item-consultant|microchat-[a-z-]+)\b/;
const FORM_EXT_LITERAL = /^\.[a-z0-9]{2,8}$/i;
/** Хардкод спец-каналов/модалок поддержки, запрещённый в общих формах и UI-библиотеках вне самой поддержки. */
const SPECIAL_UI_IDS = new Set(['supportChannelMode', 'isOwnCabinetChat', 'openSupportPanel']);
const SPECIAL_UI_STRINGS = new Set(['$support', 'dm:$support|', 'work-support-panel']);
const UI_FORBIDDEN_EXTS = new Set(['task', 'call', 'logs', 'operation']);
const UI_FORBIDDEN_SUFFIXES = new Set(['.task', '.call', '.logs']);
const VIEW_BRANCH_PROPS = new Set(['id', 'view', 'viewId', 'ext']);
const VIEW_BRANCH_BARE_IDS = new Set(['view', 'viewId', 'ext']);
/** Запрещённые отменённые понятия канона в живой прозе (инвариант 11). */
const FORBIDDEN_PROSE_RULES = [
    { key: 'устаревшее #security.ROLES', re: /#security\.ROLES\b/g },
    { key: 'устаревший тип $organization', re: /\$organization\b/g },
    { key: 'устаревший путь /ORGANIZATIONS', re: /\/ORGANIZATIONS\b/g },
    { key: 'устаревший путь /MODULES/', re: /\/MODULES\//g },
    { key: 'устаревший признак external: true', re: /\bexternal\s*:\s*true\b/g },
    { key: 'устаревший #secret', re: /#secret(?![a-z0-9_-])/gi },
    { key: 'устаревший ai/system.md', re: /\bai\/system\.md\b/g },
    { key: 'устаревший ALLOWED_CHILD_TYPES', re: /\bALLOWED_CHILD_TYPES\b/g },
    { key: 'устаревший form/builder', re: /\bform\/builder\b/g, allowAfter: /^[^.,;]{0,30}(?:удалён|удален|заменён|заменен)/i },
];
/** Инвариант 12: прикладной уровень конкретного сервера/проекта в ядре недопустим. */
const CORE_PURITY_RULES = [
    { key: 'work_hub / work-hub / WORK_HUB', re: /work[_/-]?hub/gi },
    { key: 'portalPath', re: /\bportalPath\b/g },
    { key: 'portalRole', re: /\bportalRole\b/g },
    { key: 'домен *.odant.org', re: /\b[a-z0-9-]+\.odant\.org\b/gi },
];
const PROSE_NEGATION_BEFORE = /(?:^|[\s(])(?:без|нет|не\s+использует(?:ся)?|упразднён|упразднен|удалён|удален|вместо)\s+`?[^.,;()]{0,16}$/i;
const PROSE_NEGATION_AFTER = /^`?\s*(?:—|-)?\s*(?:упразднён|упразднен|удалён|удален|не\s+использует(?:ся)?)(?![а-яёa-z0-9_])/i;
/** Послойные примитивы и собственные сборщики слоёв: вне LAYER_HOME всё наследуемое берётся через `~`. */
const LAYER_PRIMITIVES = ['_tilde_layers', 'inherit_ancestor', 'type_chain', 'aiDirs'];
const COMPAT_WORDS = /legacy|deprecated|backward|устаревш|для совместимости|обратн[а-яё]+ совместим/gi;
const PRESET_NAME = /^[A-Z][A-Z0-9_]*(PRESETS?|TEMPLATES?|CATALOG)$/;
/** Сторонние библиотеки внутри oda/ — не код WORK. */
const VENDOR = /\.min\.js$|^oda\/components\/editors\/(code-editor\/src|markdown\/[^/]+\/lib)\//;
const PATH_METHODS = ['startsWith', 'endsWith', 'includes', 'indexOf', 'lastIndexOf', 'split'];
/** Контейнеры, чьи дети — описания сущностей (модели, подключения, плагины). */
const ENTITY_ROOTS = ['MODELS', 'SERVICES', 'MODULES', 'PLUGINS'];
const AST_SKIP = new Set(['loc', 'start', 'end', 'range', 'extra', 'comments', 'leadingComments', 'trailingComments', 'innerComments', 'tokens', 'errors']);

const isJs = f => /\.(js|mjs)$/.test(f);
export const isCore = f => isJs(f) && !VENDOR.test(f) && (/^(sources|oda)\//.test(f) || f === 'run.mjs');
export const isTypizer = f => isJs(f) && f.startsWith('$server/$folder/');
export const isForm = f => isJs(f) && f.includes('/handlers/pages/') && !/^(organizations|users)\//i.test(f);
export const isUiLib = f => isJs(f) && f.startsWith('$server/$folder/lib/');
const isSupportOwnFile = f => /\/(support|support-desk)\//.test(f);
const isDoc = f => f === 'AGENTS.md' || f === 'readme.md' || f === DIGEST || /^docs\/[^/]+\.md$/.test(f);
const isLiveProse = f => (
    !f.startsWith('docs/archive/')
    && !f.startsWith('tests/')
    && !f.includes('/.progress.md/')
    && !/(?:^|\/)progress\.md$/i.test(f)
    && (
        f === 'AGENTS.md'
        || f === 'readme.md'
        || f === 'rules/rules.md'
        || f === 'rules/threats.md'
        || (/^docs\/[^/]+\.md$/.test(f) && f !== CANON)
        || /(?:^|\/)ai\/.+\.md$/i.test(f)
        || (/^(?:sources\/|PLUGINS\/|MODELS\/|PROJECTS\/\$domain\/|\$server\/\$folder\/\$class\/).*readme\.md$/i.test(f))
    )
);

const escapeRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const norm = s => String(s).toLowerCase().replace(/[^a-z0-9а-яё]/g, '');
const clip = s => (s.length > 70 ? s.slice(0, 67) + '…' : s);

/** Файлы репозитория: отслеживаемые и новые неигнорируемые. Нет git — null. */
export function listFiles(root = ROOT) {
    try {
        const out = execFileSync('git', ['-c', 'core.quotepath=false', 'ls-files', '--cached', '--others', '--exclude-standard', '-z'],
            { cwd: root, encoding: 'utf-8', maxBuffer: 256 << 20, stdio: ['ignore', 'pipe', 'ignore'] });
        return out.split('\0').filter(f => f && fs.existsSync(path.join(root, f))).sort();
    }
    catch {
        return null;
    }
}

/** Словарь дерева: имена типов, корневые узлы, цепочки системного типизатора, имена сущностей. */
export function treeFacts(files) {
    const types = new Set();
    const roots = new Set();
    const entities = new Set();
    const chains = new Map();
    const paths = new Set();
    for (const f of files) {
        const segs = f.split('/');
        for (let i = 1; i <= segs.length; i++)
            paths.add(segs.slice(0, i).join('/').toLowerCase());
        const dirs = segs.slice(0, -1);
        for (const s of dirs) {
            if (/^\$[A-Za-z]/.test(s))
                types.add(s);
        }
        if (dirs.length > 1 && !dirs[0].startsWith('$') && dirs[1].startsWith('$'))
            roots.add(dirs[0].toUpperCase());
        if (dirs.length > 1 && ENTITY_ROOTS.includes(dirs[0].toUpperCase()) && !dirs[1].startsWith('$'))
            entities.add(norm(dirs[1]));
        // цепочка типа — путь его первого объявления в ветке $folder корня
        if (dirs[0] === '$server' && dirs[1] === '$folder') {
            for (let i = 2; i < dirs.length && dirs[i].startsWith('$'); i++) {
                if (!chains.has(dirs[i]))
                    chains.set(dirs[i], dirs.slice(2, i + 1));
            }
        }
    }
    entities.delete('');
    const nonBasis = new Set([...types].filter(t => !BASIS.includes(t)));
    return { types, nonBasis, roots, entities, chains, paths };
}

function parse(code) {
    return parser.parse(code, {
        sourceType: 'unambiguous', errorRecovery: true, allowReturnOutsideFunction: true,
        allowAwaitOutsideFunction: true, allowSuperOutsideMethod: true, allowUndeclaredExports: true,
        plugins: ['importAttributes'],
    });
}

function walk(node, visit, stack = [], key = null) {
    visit(node, stack, key);
    stack.push(node);
    for (const k in node) {
        if (AST_SKIP.has(k))
            continue;
        const v = node[k];
        if (Array.isArray(v)) {
            for (const c of v) {
                if (c && typeof c.type === 'string')
                    walk(c, visit, stack, k);
            }
        }
        else if (v && typeof v.type === 'string')
            walk(v, visit, stack, k);
    }
    stack.pop();
}

/** Имена типов в тексте литерала (`$power-point` — с дефисом). */
function typeTokens(text, set) {
    const out = [];
    for (const m of String(text).matchAll(/\$[A-Za-z][\w-]*/g)) {
        let t = m[0];
        while (t && !set.has(t)) {
            const i = t.lastIndexOf('-');
            t = i > 0 ? t.slice(0, i) : '';
        }
        if (t)
            out.push(t);
    }
    return out;
}

/** Куски текста литерала: anchored — кусок начинает значение (не хвост конкатенации или шаблона). */
function pieces(node, parent, key) {
    const tail = parent?.type === 'BinaryExpression' && parent.operator === '+' && key === 'right';
    if (node.type === 'StringLiteral' || node.type === 'DirectiveLiteral')
        return [{ text: node.value, anchored: !tail, kind: 'string' }];
    if (node.type === 'TemplateLiteral')
        return node.quasis.map((q, i) => ({ text: q.value.cooked ?? q.value.raw ?? '', anchored: i === 0 && !tail, kind: 'template' }));
    if (node.type === 'RegExpLiteral')
        return [{ text: node.pattern, anchored: false, kind: 'regex' }];
    return [];
}

const plainRegex = pattern => pattern.replace(/\\(.)/g, '$1').replace(/\(\?[:=!]/g, '(');

/** Корневые пути в куске литерала → ['/MODULES', …]. */
function rootPaths(piece, roots) {
    if (!roots.size)
        return [];
    const names = [...roots].map(escapeRe).join('|');
    const bare = [...roots].filter(r => !NOT_ROOT_WHEN_BARE.includes(r)).map(escapeRe).join('|');
    const out = [];
    if (piece.kind === 'regex') {
        for (const m of plainRegex(piece.text).matchAll(new RegExp('\\^\\(*\\/?\\(*(?:[\\w$-]+\\|)*(' + names + ')(?![\\w-])', 'g')))
            out.push('/' + m[1]);
        return out;
    }
    const text = piece.text;
    if (piece.anchored) {
        let m = text.match(new RegExp('^\\/(' + names + ')(?![\\w-])'));
        if (!m && bare)
            m = text.match(new RegExp('^(' + bare + ')(?=\\/|$)'));
        if (m)
            out.push('/' + m[1]);
    }
    for (const m of text.matchAll(new RegExp('[\\s\'"`(\\[,;=|>]\\/(' + names + ')(?![\\w-])', 'g')))
        out.push('/' + m[1]);
    return out;
}

/** Есть ли в тексте имя типа (кроме базиса) или корневой узел рядом со слэшем. */
function pathVocabulary(text, facts) {
    if (typeTokens(text, facts.nonBasis).length)
        return true;
    if (!facts.roots.size)
        return false;
    const names = [...facts.roots].map(escapeRe).join('|');
    return new RegExp('(?:\\/(?:' + names + ')(?![\\w-])|(?<![\\w-])(?:' + names + ')\\/)').test(text);
}

/** Перечень типов в массиве, объекте или switch → подпись «$a $b» либо ''. */
function typeListing(node, facts) {
    let names = [];
    if (node.type === 'ArrayExpression')
        names = node.elements.map(e => (e?.type === 'StringLiteral' ? e.value : null));
    else if (node.type === 'ObjectExpression')
        names = node.properties.map(p => (p.computed || !p.key ? null : p.key.type === 'Identifier' ? p.key.name : p.key.type === 'StringLiteral' ? p.key.value : null));
    else if (node.type === 'SwitchStatement')
        names = node.cases.map(c => (c.test?.type === 'StringLiteral' ? c.test.value : null));
    names = names.filter(n => n && facts.types.has(n));
    return names.length >= 2 && names.some(n => facts.nonBasis.has(n)) ? [...new Set(names)].sort().join(' ') : '';
}

/** Имя ближайшего объявления, в котором стоит литерал. */
function ownerName(stack) {
    for (let i = stack.length - 1; i >= 0; i--) {
        const n = stack[i];
        if (n.type === 'VariableDeclarator' && n.id?.type === 'Identifier')
            return n.id.name;
        if ((n.type === 'ObjectProperty' || n.type === 'ClassProperty') && !n.computed)
            return n.key.name ?? n.key.value ?? '';
        if (n.type === 'AssignmentExpression')
            return n.left.property?.name ?? n.left.name ?? '';
    }
    return '';
}

/** Список в коде, повторяющий узлы дерева: ≥2 имён сущностей среди ключей или id элементов. */
function entityListing(node, facts) {
    let names = [];
    if (node.type === 'ObjectExpression')
        names = node.properties.map(p => (p.computed || !p.key ? null : p.key.name ?? p.key.value));
    else if (node.type === 'ArrayExpression') {
        names = node.elements.map(e => {
            if (e?.type === 'StringLiteral')
                return e.value;
            if (e?.type !== 'ObjectExpression')
                return null;
            const id = e.properties.find(p => !p.computed && ['id', 'name', 'key', 'provider'].includes(p.key?.name ?? p.key?.value) && p.value?.type === 'StringLiteral');
            return id ? id.value.value : null;
        });
    }
    const hit = [...new Set(names.filter(n => typeof n === 'string').map(norm).filter(n => facts.entities.has(n)))].sort();
    return hit.length >= 2 ? hit.join(' ') : '';
}

function add(result, inv, file, key, n = 1) {
    const byFile = (result[inv] ??= {});
    const byKey = (byFile[file] ??= {});
    byKey[key] = (byKey[key] || 0) + n;
}

/** Инварианты кода для одного файла. scope: { core, typizer, form }. */
export function scanCode(file, code, facts, scope, result = {}) {
    if (scope.core || scope.typizer) {
        for (const m of code.matchAll(COMPAT_WORDS))
            add(result, 9, file, m[0].toLowerCase());
    }
    if (scope.core) {
        for (const rule of CORE_PURITY_RULES) {
            const matches = String(code).match(rule.re);
            if (matches?.length)
                add(result, 12, file, rule.key, matches.length);
        }
    }
    let ast;
    try {
        ast = parse(code);
    }
    catch {
        add(result, 0, file, 'не разобран');
        return result;
    }
    const quotedType = /(['"`])(\$[A-Za-z][\w-]*)\1/g;
    const quotedRole = new RegExp('([\'"`])(' + EXTRA_ROLES.join('|') + ')\\1', 'g');
    walk(ast, (node, stack, key) => {
        const parent = stack[stack.length - 1];
        const lits = pieces(node, parent, key);
        // 1. имена типов в ядре
        if (scope.core) {
            for (const p of lits) {
                for (const t of typeTokens(p.text, facts.nonBasis))
                    add(result, 1, file, t);
            }
            if (node.type === 'Identifier' && facts.nonBasis.has(node.name))
                add(result, 1, file, node.name + ' (идентификатор)');
        }
        // 2. корневые пути
        if (scope.core || scope.typizer) {
            for (const p of lits) {
                for (const r of rootPaths(p, facts.roots))
                    add(result, 2, file, r);
            }
        }
        // 3. списки типов (формы — инвариант 7)
        if ((scope.core || scope.typizer) && !scope.form) {
            const listing = typeListing(node, facts);
            if (listing)
                add(result, 3, file, listing);
        }
        // 4. послойные примитивы вне дома
        if (scope.core && file !== LAYER_HOME) {
            const name = node.type === 'Identifier' ? node.name : node.type === 'StringLiteral' ? node.value : '';
            if (LAYER_PRIMITIVES.includes(name))
                add(result, 4, file, name);
        }
        // 5. вычисления из пути
        if (scope.core) {
            if (node.type === 'RegExpLiteral' && pathVocabulary(plainRegex(node.pattern), facts))
                add(result, 5, file, clip('/' + node.pattern + '/'));
            if (node.type === 'CallExpression' && node.callee?.type?.endsWith('MemberExpression') && PATH_METHODS.includes(node.callee.property?.name)) {
                const arg = node.arguments[0];
                const text = arg ? pieces(arg, node, 'arguments').map(p => p.text).join('…') : '';
                if (arg?.type !== 'RegExpLiteral' && text.includes('/') && pathVocabulary(text, facts))
                    add(result, 5, file, clip('.' + node.callee.property.name + '(' + text + ')'));
            }
        }
        // 7. ветвления по типу в формах и UI-библиотеках (включая виды, расширения, DOM и спец-каналы)
        if (scope.form || scope.uiLib) {
            if (node.type === 'StringLiteral' && facts.nonBasis.has(node.value))
                add(result, 7, file, node.value);
            if (node.type === 'TemplateLiteral') {
                for (const q of lits) {
                    for (const m of q.text.matchAll(quotedType)) {
                        if (facts.nonBasis.has(m[2]))
                            add(result, 7, file, m[2]);
                    }
                }
            }
            if (file === FORM_CONTAINER) {
                if (node.type === 'BinaryExpression' && ['===', '!==', '==', '!='].includes(node.operator)) {
                    const str = node.left?.type === 'StringLiteral' ? node.left : (node.right?.type === 'StringLiteral' ? node.right : null);
                    const other = str === node.left ? node.right : node.left;
                    const propName = other?.type === 'MemberExpression' && !other.computed ? other.property?.name : (other?.type === 'Identifier' ? other.name : '');
                    if (str && str.value && VIEW_BRANCH_PROPS.has(propName))
                        add(result, 7, file, `ветвление по ${propName}=${JSON.stringify(str.value)}`);
                }
                if (node.type === 'SwitchStatement') {
                    const disc = node.discriminant;
                    const propName = disc?.type === 'MemberExpression' && !disc.computed ? disc.property?.name : (disc?.type === 'Identifier' ? disc.name : '');
                    if (VIEW_BRANCH_PROPS.has(propName) && node.cases.some(c => c.test?.type === 'StringLiteral'))
                        add(result, 7, file, `switch по ${propName}`);
                }
                if (node.type === 'CallExpression' && node.callee?.type === 'MemberExpression' && !node.callee.computed && ['includes', 'has'].includes(node.callee.property?.name)) {
                    const arg = node.arguments[0];
                    const propName = arg?.type === 'MemberExpression' && !arg.computed ? arg.property?.name : (arg?.type === 'Identifier' && VIEW_BRANCH_BARE_IDS.has(arg.name) ? arg.name : '');
                    if (VIEW_BRANCH_PROPS.has(propName))
                        add(result, 7, file, `${node.callee.property.name}(${propName})`);
                }
                if (node.type === 'StringLiteral' && (FORM_EXT_LITERAL.test(node.value) || FORM_FORBIDDEN_DOM.test(node.value)))
                    add(result, 7, file, node.value);
            }
            // Запрещённый хардкод спец-каналов/модалок поддержки в общих формах и UI-библиотеках
            if (!isSupportOwnFile(file)) {
                if (node.type === 'Identifier' && SPECIAL_UI_IDS.has(node.name))
                    add(result, 7, file, 'спец-канал UI: ' + node.name);
                if (node.type === 'StringLiteral' && SPECIAL_UI_STRINGS.has(node.value))
                    add(result, 7, file, 'спец-канал UI: ' + node.value);
            }
            // Ветвления по localName чужих UI-компонентов (DOM-привязка)
            if (node.type === 'BinaryExpression' && ['===', '!==', '==', '!='].includes(node.operator)) {
                const str = node.left?.type === 'StringLiteral' ? node.left : (node.right?.type === 'StringLiteral' ? node.right : null);
                const other = str === node.left ? node.right : node.left;
                const propName = other?.type === 'MemberExpression' && !other.computed ? other.property?.name : (other?.type === 'Identifier' ? other.name : '');
                if (str && propName === 'localName' && LIB_FORBIDDEN_DOM.test(str.value))
                    add(result, 7, file, `DOM-ветвление localName=${JSON.stringify(str.value)}`);
                if (file !== FORM_CONTAINER && str && propName === 'ext' && UI_FORBIDDEN_EXTS.has(str.value))
                    add(result, 7, file, `ветвление по ext=${JSON.stringify(str.value)}`);
            }
            // Проверки .endsWith('.task'|'.logs'|'.call') в формах и UI-библиотеках
            if (file !== FORM_CONTAINER && node.type === 'CallExpression' && node.callee?.type?.endsWith('MemberExpression') && node.callee.property?.name === 'endsWith') {
                const arg = node.arguments[0];
                if (arg?.type === 'StringLiteral' && UI_FORBIDDEN_SUFFIXES.has(arg.value))
                    add(result, 7, file, `ветвление по расширению ${JSON.stringify(arg.value)}`);
            }
            // Запрет ручной отрисовки пользователей через <oda-icon ... icons:account-circle|icons:person> в формах и UI-библиотеках (должны использоваться item-icon/item-node)
            if (node.type === 'TemplateLiteral' && (scope.form || scope.uiLib)
                && !file.startsWith('$server/$folder/lib/icon/')
                && !file.startsWith('$server/$folder/lib/explorer/')) {
                for (const q of lits) {
                    if (/<oda-icon\b[^>]*icons:(account-circle|person)\b/.test(q.text))
                        add(result, 7, file, 'ручной рендер пользователя через <oda-icon> вместо <item-icon>/<item-node>');
                }
            }
        }
        // Глобальный перекрывающий прелоадер work-loader запрещён везде
        if (scope.core || scope.typizer) {
            if (node.type === 'StringLiteral' && node.value === 'work-loader')
                add(result, 7, file, 'глобальный оверлей work-loader запрещён');
        }
        // 8. списки, дублирующие дерево (oda/ — библиотека интерфейса, узлов дерева не описывает)
        if (scope.core && !file.startsWith('oda/')) {
            const listing = entityListing(node, facts);
            if (listing)
                add(result, 8, file, (ownerName(stack) || 'список') + ': ' + listing);
            if (node.type === 'VariableDeclarator' && node.id?.type === 'Identifier' && PRESET_NAME.test(node.id.name))
                add(result, 8, file, node.id.name);
        }
        // 10. лишние встроенные роли
        if (scope.core || scope.typizer) {
            if (node.type === 'StringLiteral' && EXTRA_ROLES.includes(node.value))
                add(result, 10, file, node.value);
            if ((node.type === 'ObjectProperty' || node.type === 'ObjectMethod') && !node.computed && node.key?.type === 'Identifier' && EXTRA_ROLES.includes(node.key.name))
                add(result, 10, file, node.key.name);
            if (node.type === 'TemplateLiteral') {
                for (const q of lits) {
                    for (const m of q.text.matchAll(quotedRole))
                        add(result, 10, file, m[2]);
                }
            }
        }
    });
    return result;
}

/** 6. Чат/prompt/memory.md вне $structure, неформатные файлы ai/ и валидность frontmatter. */
export function scanAiFolders(files, facts, result = {}, read = null) {
    const seen = new Set();
    for (const f of files) {
        const segs = f.split('/');
        for (let i = 1; i < segs.length; i++) {
            // 1. form/chat должен быть только у $structure
            if (segs[i] === 'chat' && segs[i - 1] === 'form' && i >= 4 && segs[i - 2] === 'pages' && segs[i - 3] === 'handlers') {
                const ownerType = segs.slice(0, i - 3).reverse().find(s => s.startsWith('$'));
                if (ownerType) {
                    const chain = facts.chains.get(ownerType) || ['$class', ownerType];
                    if (!chain.includes('$structure'))
                        add(result, 6, segs.slice(0, i + 1).join('/'), 'form/chat вне $structure: ' + chain.join('/'));
                }
            }
            if (segs[i] !== 'ai' || !segs[i - 1].startsWith('$'))
                continue;
            const branch = segs.lastIndexOf('$folder', i - 1);
            const declared = branch >= 0 && segs.slice(branch + 1, i).every(s => s.startsWith('$')) ? segs.slice(branch + 1, i) : null;
            const chain = declared?.length ? declared : facts.chains.get(segs[i - 1]) || ['$class', segs[i - 1]];
            const sub = segs[i + 1] || '';
            // 2. memory.md и prompt/ допустимы только у $structure
            if ((sub === 'memory.md' || sub === 'prompt') && !chain.includes('$structure')) {
                const dir = segs.slice(0, i + 2).join('/');
                if (!seen.has(dir)) {
                    seen.add(dir);
                    add(result, 6, dir, sub + ' вне $structure: ' + chain.join('/'));
                }
            }
            // 3. устаревший system.md не допускается
            if (sub === 'system.md') {
                const key = segs.slice(0, i + 2).join('/');
                if (!seen.has(key)) {
                    seen.add(key);
                    add(result, 6, key, 'устаревший system.md (нужен AGENT.md)');
                }
            }
            // 4. плоские skills/*.md (кроме readme.md) не допускаются — стандарт <id>/SKILL.md
            if (sub === 'skills' && segs.length === i + 3 && /\.md$/i.test(segs[i + 2]) && !/^readme\.md$/i.test(segs[i + 2])) {
                add(result, 6, f, 'плоский навык (нужен <id>/SKILL.md)');
            }
            // 5. frontmatter для skills/<id>/SKILL.md и agents/<id>.md
            if (read && ((sub === 'skills' && segs.length === i + 4 && segs[i + 3] === 'SKILL.md')
                || (sub === 'agents' && segs.length === i + 3 && /\.md$/i.test(segs[i + 2]) && !/^readme\.md$/i.test(segs[i + 2])))) {
                const txt = String(read(f) || '').replace(/\r\n/g, '\n');
                const fm = txt.match(/^---\n([\s\S]*?)\n---\n/);
                if (!fm || !/^name:\s*\S+/m.test(fm[1]) || !/^description:\s*\S+/m.test(fm[1]))
                    add(result, 6, f, 'невалидный frontmatter (нужны name и description)');
            }
        }
    }
    return result;
}

/** Пути в обратных кавычках документа (вне блоков кода). */
export function docPaths(text) {
    const out = new Set();
    const plain = text.replace(/```[\s\S]*?```/g, '');
    const pushToken = (raw) => {
        const token = raw.replace(/\\/g, '/').replace(/[.,;:)]+$/, '').replace(/:\d+(-\d+)?$/, '').replace(/^\/+/, '').replace(/\/+$/, '');
        if (!token.includes('/') || /:\/\/|\/\/|[*<>{}…|=,;()"'[\]]|\.\.\./.test(token))
            return false;
        const segs = token.split('/');
        if (segs.includes('~'))
            return false;
        if (segs[segs.length - 1] === 'x') // `…/x` в таблицах канона — «какой-то файл»
            segs.pop();
        const service = segs.findIndex(s => s.startsWith('#')); // #system, #security — служебные области вне git
        const checked = service >= 0 ? segs.slice(0, service) : segs;
        if (checked.length) {
            out.add(checked.join('/'));
            return true;
        }
        return false;
    };
    for (const m of plain.matchAll(/`([^`\n]+)`/g)) {
        const whole = m[1].trim();
        // Цельный путь с пробелом в имени папки (например `/MODULES/Учёт и процессы/Register`)
        if (/^(?:\/)?(?:[A-ZА-ЯЁ$][^/\s]*\/)/.test(whole) && !/^(?:node|git|npm|npx|powershell|bash)\s/i.test(whole) && pushToken(whole))
            continue;
        for (const token of whole.split(/\s+/))
            pushToken(token);
    }
    return [...out];
}

/** 11. Пути документов, которых нет в репозитории, и отменённые понятия канона в живой прозе. */
export function scanDocs(files, facts, read, result = {}) {
    const has = p => facts.paths.has(p.toLowerCase());
    for (const doc of files.filter(isDoc)) {
        for (const p of docPaths(read(doc))) {
            const first = p.split('/')[0];
            const base = has(first) ? '' : has('projects/' + first) ? 'projects/' : has('organizations/' + first) ? 'organizations/' : null;
            if (base !== null && !has(base + p))
                add(result, 11, doc, p);
        }
    }
    for (const doc of files.filter(isLiveProse)) {
        const plain = String(read(doc) || '').replace(/\r\n/g, '\n').replace(/```[\s\S]*?```/g, '');
        for (const line of plain.split('\n')) {
            for (const rule of FORBIDDEN_PROSE_RULES) {
                for (const m of line.matchAll(rule.re)) {
                    const before = line.slice(Math.max(0, m.index - 45), m.index);
                    const after = line.slice(m.index + m[0].length, m.index + m[0].length + 45);
                    if (rule.allowAfter && rule.allowAfter.test(after))
                        continue;
                    if (PROSE_NEGATION_BEFORE.test(before) || PROSE_NEGATION_AFTER.test(after))
                        continue;
                    add(result, 11, doc, rule.key);
                }
            }
        }
    }
    return result;
}

/** Полный проход по репозиторию → { [инвариант]: { [файл]: { [что]: сколько } } }. Нет git — null. */
export function scanAll(root = ROOT) {
    const files = listFiles(root);
    if (!files)
        return null;
    const facts = treeFacts(files);
    const read = f => fs.readFileSync(path.join(root, f), 'utf-8');
    const result = {};
    for (const f of files) {
        const scope = { core: isCore(f), typizer: isTypizer(f), form: isForm(f), uiLib: isUiLib(f) };
        if (scope.core || scope.typizer || scope.form || scope.uiLib)
            scanCode(f, read(f), facts, scope, result);
    }
    scanAiFolders(files, facts, result, read);
    scanDocs(files, facts, read, result);
    return result;
}

const flat = byFile => {
    const out = new Map();
    for (const [file, keys] of Object.entries(byFile || {})) {
        for (const [key, n] of Object.entries(keys))
            out.set(file + ' → ' + key, n);
    }
    return out;
};
export const total = byFile => [...flat(byFile).values()].reduce((a, b) => a + b, 0);

/** Сверка с реестром: added — новые отклонения, stale — записи реестра, которых в коде уже нет. */
export function diff(current, registered) {
    const cur = flat(current);
    const reg = flat(registered);
    const added = [];
    const stale = [];
    for (const [k, n] of cur) {
        if (n > (reg.get(k) || 0))
            added.push(k + ': ' + (reg.get(k) || 0) + ' → ' + n);
    }
    for (const [k, n] of reg) {
        if ((cur.get(k) || 0) < n)
            stale.push(k + ': ' + n + ' → ' + (cur.get(k) || 0));
    }
    return { added, stale };
}

export function loadRegistry(root = ROOT) {
    const file = path.join(root, REGISTRY);
    return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf-8')) : null;
}

const sorted = obj => Object.fromEntries(Object.keys(obj).sort().map(k => [k, obj[k]]));

function buildRegistry(scan) {
    const invariants = {};
    for (const id of Object.keys(INVARIANTS)) {
        const files = sorted(Object.fromEntries(Object.entries(scan[id] || {}).map(([f, keys]) => [f, sorted(keys)])));
        invariants[id] = { invariant: INVARIANTS[id], measure: MEASURES[id], total: total(files), files };
    }
    return {
        about: 'Реестр отклонений кода от канона ' + CANON + ' (п. 10). Только сокращается: новое отклонение роняет tests/architecture.test.js, исправленное вычёркивается командой node scripts/check-architecture.mjs --prune. Вручную не дополняется.',
        invariants,
    };
}

function saveRegistry(scan, root = ROOT) {
    fs.writeFileSync(path.join(root, REGISTRY), JSON.stringify(buildRegistry(scan), null, 2) + '\n', 'utf-8');
}

function main(argv) {
    const scan = scanAll();
    if (!scan) {
        console.error('Нужен git: список файлов берётся из git ls-files.');
        return 2;
    }
    const registry = loadRegistry();
    if (argv.includes('--init')) {
        if (registry) {
            console.error('Реестр уже есть: ' + REGISTRY + '. Он только сокращается (--prune).');
            return 1;
        }
        saveRegistry(scan);
        console.log('Создан ' + REGISTRY);
        return 0;
    }
    if (!registry) {
        console.error('Нет реестра ' + REGISTRY + ' (создать: --init).');
        return 1;
    }
    let bad = 0;
    let fixed = 0;
    for (const id of Object.keys(INVARIANTS)) {
        const { added, stale } = diff(scan[id], registry.invariants[id]?.files);
        console.log(String(id).padStart(2) + '. ' + String(total(scan[id])).padStart(5) + '  (в реестре ' + total(registry.invariants[id]?.files) + ')  ' + INVARIANTS[id]);
        for (const a of added)
            console.log('      новое: ' + a);
        for (const s of stale)
            console.log('      исправлено: ' + s);
        bad += added.length;
        fixed += stale.length;
    }
    if (scan[0])
        console.log('Не разобраны: ' + Object.keys(scan[0]).join(', '));
    if (argv.includes('--prune')) {
        if (bad) {
            console.error('Есть новые отклонения (' + bad + '): реестр не дополняется, их нужно устранить.');
            return 1;
        }
        saveRegistry(scan);
        console.log(fixed ? 'Вычеркнуто записей: ' + fixed : 'Вычёркивать нечего.');
        return 0;
    }
    return bad || fixed ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
    process.exitCode = main(process.argv.slice(2));
