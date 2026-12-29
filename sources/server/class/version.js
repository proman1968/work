/**
 * Автоматическое версионирование классов WORK (`version: 0, 1, 2…`).
 *
 * Правила:
 *  - При создании класса в его собственный `class.js` пишется `version: 0`.
 *  - При каждом изменении определения класса (`class.js` и файлов его метапапки:
 *    `handlers/`, `readme.md`, `ai/`, `$folder/` и т.д.) собственная `version`
 *    инкрементируется на `+1` (нечисловые старые значения вроде `'1.0.0'` переходят в `1`).
 *  - Изменения в `#system/` (секреты, `#security`), `#*`, `.*`, `history/`, `ai/memory.md`,
 *    `.task`, `.db`, `.logs` версию класса не меняют.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

/** Разобрать целую неотрицательную версию класса (иначе `null`). */
export function parseClassVersion(raw) {
    if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0)
        return Math.trunc(raw);
    if (typeof raw === 'string') {
        const s = raw.trim();
        if (/^\d+$/.test(s))
            return Number.parseInt(s, 10);
    }
    return null;
}

/** Вычислить следующую автоматическую версию класса (`0 → 1`, `1 → 2`, старое/пустое → `1`). */
export function nextClassVersion(raw) {
    const cur = parseClassVersion(raw);
    return cur != null ? cur + 1 : 1;
}

/** Проверить, является ли относительный путь внутри метапапки класса частью определения класса. */
export function isClassDefinitionMetaRelPath(relPath) {
    const norm = String(relPath || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    if (!norm || norm === '..' || norm.startsWith('../'))
        return false;
    const segs = norm.split('/').filter(Boolean);
    if (!segs.length)
        return false;
    for (const seg of segs) {
        if (seg.startsWith('#') || seg.startsWith('.') || seg === 'history')
            return false;
    }
    const lower = norm.toLowerCase();
    if (lower === 'ai/memory.md' || lower.endsWith('/memory.md'))
        return false;
    const base = segs[segs.length - 1].toLowerCase();
    if (/\.(task|db|db-wal|db-shm|logs|log)$/.test(base))
        return false;
    return true;
}

/**
 * Пропустить строковый литерал / шаблон / комментарий начиная с позиции `i` в `src`.
 * Возвращает индекс следующего символа после литерала/комментария или `-1`, если в `i` не литерал/комментарий.
 */
function skipTriviaOrString(src, i) {
    const ch = src[i];
    const next = src[i + 1];
    if (ch === '/' && next === '/') {
        const nl = src.indexOf('\n', i + 2);
        return nl < 0 ? src.length : nl + 1;
    }
    if (ch === '/' && next === '*') {
        const end = src.indexOf('*/', i + 2);
        return end < 0 ? src.length : end + 2;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
        let j = i + 1;
        while (j < src.length) {
            if (src[j] === '\\') {
                j += 2;
                continue;
            }
            if (src[j] === ch)
                return j + 1;
            j++;
        }
        return src.length;
    }
    return -1;
}

/**
 * Найти корневой объектный литерал `export default { ... }` и (если есть) свойство `version` верхнего уровня.
 */
export function inspectTopLevelVersion(src) {
    if (typeof src !== 'string')
        return null;
    // Находим `export default {` вне комментариев/строк
    let i = 0;
    let openBraceIdx = -1;
    while (i < src.length) {
        const skipped = skipTriviaOrString(src, i);
        if (skipped >= 0) {
            i = skipped;
            continue;
        }
        if (src.startsWith('export', i) && (i === 0 || !/[\w$]/.test(src[i - 1])) && !/[\w$]/.test(src[i + 6] || '')) {
            let j = i + 6;
            while (j < src.length) {
                const s2 = skipTriviaOrString(src, j);
                if (s2 >= 0) { j = s2; continue; }
                if (/\s/.test(src[j])) { j++; continue; }
                break;
            }
            if (src.startsWith('default', j) && !/[\w$]/.test(src[j + 7] || '')) {
                j += 7;
                while (j < src.length) {
                    const s3 = skipTriviaOrString(src, j);
                    if (s3 >= 0) { j = s3; continue; }
                    if (/\s/.test(src[j])) { j++; continue; }
                    break;
                }
                if (src[j] === '{') {
                    openBraceIdx = j;
                    break;
                }
            }
        }
        i++;
    }
    if (openBraceIdx < 0)
        return null;

    let depth = 1;
    let pos = openBraceIdx + 1;
    let expectKey = true;
    let quotedKeys = false;
    let hasAnyProp = false;
    let closeBraceIdx = -1;
    let found = null;

    while (pos < src.length && depth > 0) {
        const skipped = skipTriviaOrString(src, pos);
        if (skipped >= 0) {
            // Строковый ключ свойства на уровне 1?
            if (depth === 1 && expectKey && (src[pos] === '"' || src[pos] === "'")) {
                const keyQuote = src[pos];
                const keyName = src.slice(pos + 1, skipped - 1);
                let k = skipped;
                while (k < src.length) {
                    const s2 = skipTriviaOrString(src, k);
                    if (s2 >= 0) { k = s2; continue; }
                    if (/\s/.test(src[k])) { k++; continue; }
                    break;
                }
                if (src[k] === ':') {
                    hasAnyProp = true;
                    if (keyQuote === '"')
                        quotedKeys = true;
                    const valInfo = readValueBounds(src, k + 1);
                    if (keyName === 'version' && valInfo) {
                        found = valInfo;
                    }
                    pos = valInfo ? valInfo.end : k + 1;
                    expectKey = false;
                    continue;
                }
            }
            pos = skipped;
            continue;
        }
        const ch = src[pos];
        if (/\s/.test(ch)) {
            pos++;
            continue;
        }
        if (depth === 1) {
            if (ch === '}') {
                closeBraceIdx = pos;
                depth = 0;
                break;
            }
            if (ch === ',') {
                expectKey = true;
                pos++;
                continue;
            }
            if (expectKey && /[A-Za-z_$]/.test(ch)) {
                let endId = pos + 1;
                while (endId < src.length && /[\w$]/.test(src[endId]))
                    endId++;
                const keyName = src.slice(pos, endId);
                let k = endId;
                while (k < src.length) {
                    const s2 = skipTriviaOrString(src, k);
                    if (s2 >= 0) { k = s2; continue; }
                    if (/\s/.test(src[k])) { k++; continue; }
                    break;
                }
                if (src[k] === ':') {
                    hasAnyProp = true;
                    const valInfo = readValueBounds(src, k + 1);
                    if (keyName === 'version' && valInfo) {
                        found = valInfo;
                    }
                    pos = valInfo ? valInfo.end : k + 1;
                    expectKey = false;
                    continue;
                }
                // метод/геттер без `:` (например `async save() {}`)
                hasAnyProp = true;
                expectKey = false;
                pos = endId;
                continue;
            }
        }
        if (ch === '{' || ch === '[' || ch === '(')
            depth++;
        else if (ch === '}' || ch === ']' || ch === ')')
            depth--;
        pos++;
    }

    return {
        openBraceIdx,
        closeBraceIdx,
        quotedKeys,
        hasAnyProp,
        version: found,
    };
}

function readValueBounds(src, fromIdx) {
    let start = fromIdx;
    while (start < src.length) {
        const s = skipTriviaOrString(src, start);
        if (s >= 0 && (src[start] === '/' && (src[start + 1] === '/' || src[start + 1] === '*'))) {
            start = s;
            continue;
        }
        if (/\s/.test(src[start])) {
            start++;
            continue;
        }
        break;
    }
    let pos = start;
    let depth = 0;
    while (pos < src.length) {
        const s = skipTriviaOrString(src, pos);
        if (s >= 0) {
            pos = s;
            continue;
        }
        const ch = src[pos];
        if (ch === '{' || ch === '[' || ch === '(') {
            depth++;
            pos++;
            continue;
        }
        if (ch === '}' || ch === ']' || ch === ')') {
            if (depth === 0)
                break;
            depth--;
            pos++;
            continue;
        }
        if (ch === ',' && depth === 0)
            break;
        pos++;
    }
    let end = pos;
    while (end > start && /\s/.test(src[end - 1]))
        end--;
    const raw = src.slice(start, end);
    let parsed = null;
    if (/^\d+$/.test(raw))
        parsed = Number.parseInt(raw, 10);
    else if (/^(['"])(\d+)\1$/.test(raw))
        parsed = Number.parseInt(raw.slice(1, -1), 10);
    return { start, end, raw, parsed };
}

/** Извлечь текущую верхнеуровневую `version` из текста `class.js` (число или `null`). */
export function extractTopLevelVersion(src) {
    const info = inspectTopLevelVersion(src);
    return info?.version?.parsed ?? null;
}

/**
 * Аккуратно записать или обновить верхнеуровневое числовое свойство `version` в тексте `class.js`,
 * не затрагивая импорты, комментарии, методы и вложенные свойства.
 */
export function patchTopLevelVersion(src, nextVersion) {
    const info = inspectTopLevelVersion(src);
    if (!info)
        return src;
    const verNum = parseClassVersion(nextVersion) ?? 0;
    if (info.version) {
        return src.slice(0, info.version.start) + String(verNum) + src.slice(info.version.end);
    }
    const key = info.quotedKeys ? '"version"' : 'version';
    const afterOpen = src.slice(info.openBraceIdx + 1);
    const isMultiline = afterOpen.includes('\n');
    if (isMultiline) {
        const m = afterOpen.match(/^\r?\n([ \t]*)/);
        const nl = afterOpen.startsWith('\r\n') ? '\r\n' : '\n';
        const indent = (m && m[1]) ? m[1] : '    ';
        const suffix = info.hasAnyProp ? ',' : '';
        return src.slice(0, info.openBraceIdx + 1) + `${nl}${indent}${key}: ${verNum}${suffix}` + afterOpen;
    }
    const suffix = info.hasAnyProp ? ', ' : ' ';
    return src.slice(0, info.openBraceIdx + 1) + ` ${key}: ${verNum}${suffix}` + afterOpen.replace(/^\s*/, '');
}

/**
 * Вставить верхнеуровневое свойство `key: <JSON value>` в текст `class.js`,
 * не затрагивая импорты, комментарии и вложенные свойства.
 * Отсутствие свойства проверяет вызывающий код (по разобранному объекту класса).
 */
export function insertTopLevelProperty(src, key, value) {
    const info = inspectTopLevelVersion(src);
    if (!info || !key)
        return src;
    const afterOpen = src.slice(info.openBraceIdx + 1);
    const isMultiline = afterOpen.includes('\n');
    const serialized = JSON.stringify(value);
    const k = info.quotedKeys ? JSON.stringify(key) : key;
    if (isMultiline) {
        const m = afterOpen.match(/^\r?\n([ \t]*)/);
        const nl = afterOpen.startsWith('\r\n') ? '\r\n' : '\n';
        const indent = (m && m[1]) ? m[1] : '    ';
        return src.slice(0, info.openBraceIdx + 1) + `${nl}${indent}${k}: ${serialized},` + afterOpen;
    }
    return src.slice(0, info.openBraceIdx + 1) + ` ${k}: ${serialized},` + afterOpen;
}

/**
 * Найти класс-владелец, чьё определение (метапапка) было изменено по пути `absFilePath`.
 * Игнорирует `#system/`, `#secret/`, скрытые `.*`, `history/`, `ai/memory.md`, `.task`, `.db`, `.logs`.
 */
export function findOwningClassForMetaChange(item, absFilePath) {
    if (!item || !absFilePath)
        return null;
    const targetAbs = path.resolve(absFilePath);
    let candidate = null;
    let cur = item;
    while (cur) {
        if (typeof cur.bumpClassVersion === 'function' && cur.meta_folder?.real_dir) {
            const metaAbs = path.resolve(cur.meta_folder.real_dir);
            const rel = path.relative(metaAbs, targetAbs);
            if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
                if (!isClassDefinitionMetaRelPath(rel))
                    return null;
                // В корневом `/` ветка `$folder/...` — это системный типизатор, не определение экземпляра сервера
                const relNorm = rel.replace(/\\/g, '/');
                if (cur.path === '/' && relNorm.startsWith('$folder/'))
                    break;
                candidate = cur;
            }
            else if (candidate) {
                break;
            }
        }
        cur = cur.parent;
    }
    return candidate;
}

/** Прочитать текущую собственную версию из файла `class.js` на диске. */
export function readClassVersionFromDiskSync(classJsPath) {
    if (!classJsPath || !fs.existsSync(classJsPath))
        return null;
    try {
        const raw = fs.readFileSync(classJsPath, 'utf-8');
        return extractTopLevelVersion(raw);
    }
    catch {
        return null;
    }
}

/** Инкрементировать собственную `version` в `class.js` класса на диске. */
export async function bumpClassVersionFile(classJsPath) {
    if (!classJsPath || !fs.existsSync(classJsPath))
        return null;
    try {
        const raw = await fsp.readFile(classJsPath, 'utf-8');
        const info = inspectTopLevelVersion(raw);
        if (!info)
            return null;
        const nextVer = nextClassVersion(info.version?.parsed);
        const patched = patchTopLevelVersion(raw, nextVer);
        if (patched !== raw)
            await fsp.writeFile(classJsPath, patched, 'utf-8');
        return nextVer;
    }
    catch {
        return null;
    }
}
