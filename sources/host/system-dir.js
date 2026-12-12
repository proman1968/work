// @ts-check
/**
 * Единый резолвер закрытой служебной папки `#system` внутри метапапки класса
 * (включая корневой узел сервера `<root>/$server/#system`).
 *
 * Не зашивает имя корневого типа (`$server`) в ядро — определяет метапапку корня
 * динамически через `WORK.meta_folder.real_dir` или поиск `$`-подпапки на диске.
 */
import fs from 'node:fs';
import path from 'node:path';

export const SYSTEM_DIR_NAME = '#system';

/** Встроенный каталог публичных корневых сертификатов ядра (`sources/host/certs`). */
export const CORE_CERTS_DIR = path.resolve(import.meta.dirname, 'certs');

/**
 * Найти на диске метапапку корневого узла (`$server` и т.п.).
 * В изолированных unit-тестах без дерева WORK возвращает `null`.
 */
export function resolveRootMetaDir(rootDir = process.cwd()) {
    const absRoot = path.resolve(rootDir);
    try {
        const w = globalThis.WORK;
        const wRoot = w?.real_dir ? path.resolve(w.real_dir) : '';
        const wMeta = w?.meta_folder?.real_dir ? path.resolve(w.meta_folder.real_dir) : '';
        if (wRoot && wMeta && wRoot === absRoot)
            return wMeta;
    }
    catch { /* ignore */ }
    try {
        if (fs.existsSync(absRoot)) {
            const entries = fs.readdirSync(absRoot, { withFileTypes: true });
            const meta = entries.find(e => e.isDirectory() && e.name.startsWith('$') && e.name !== '$folder' && e.name !== '$file');
            if (meta)
                return path.join(absRoot, meta.name);
        }
    }
    catch { /* ignore */ }
    return null;
}

/**
 * Папка `#system` корневого узла (`<root>/<meta>/#system`).
 * В изолированных unit-тестах без `$`-метапапки корня использует `<root>/#system`.
 */
export function rootSystemDir(rootDir = process.cwd()) {
    const absRoot = path.resolve(rootDir);
    const meta = resolveRootMetaDir(absRoot);
    return path.join(meta || absRoot, SYSTEM_DIR_NAME);
}

/** Путь к файлу/подпапке внутри корневой `#system` (`<root>/<meta>/#system/...`). */
export function rootSystemPath(rootDir = process.cwd(), ...parts) {
    return path.join(rootSystemDir(rootDir), ...parts);
}

/**
 * Найти существующий файл в корневой `#system` (приоритет: `<root>/<meta>/#system/...`,
 * запасной путь `<root>/#system/...` до переноса).
 */
export function findRootSystemFile(rootDir = process.cwd(), ...parts) {
    const primary = rootSystemPath(rootDir, ...parts);
    if (fs.existsSync(primary))
        return primary;
    const absRoot = path.resolve(rootDir);
    const alt = path.join(absRoot, SYSTEM_DIR_NAME, ...parts);
    if (alt !== primary && fs.existsSync(alt))
        return alt;
    return primary;
}

/** Папка `#system` внутри метапапки произвольного класса. */
export function classSystemDir(metaDir) {
    if (!metaDir)
        return '';
    return path.join(metaDir, SYSTEM_DIR_NAME);
}

/** Путь к файлу внутри `#system` метапапки произвольного класса. */
export function classSystemPath(metaDir, ...parts) {
    if (!metaDir)
        return '';
    return path.join(metaDir, SYSTEM_DIR_NAME, ...parts);
}
