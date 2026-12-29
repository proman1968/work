// Общие резолверы инсталляторной раскладки ODANT-WORK (scripts/runtime-config.mjs).
// Чистые функции без зависимостей от autostart/watchdog — используются обоими, чтобы не плодить
// inline-копии и не создавать цикл импортов. Источники истины: bin/node.json, #system/autostart.json.
import fs from 'node:fs';
import path from 'node:path';
import { rootSystemDir } from '../sources/host/system-dir.js';

export const SERVICE_NAME = 'ODANT-WORK';

/** Прочитать JSON-файл, терпимо к UTF-8 BOM (PowerShell 5.1 Set-Content -Encoding UTF8 пишет BOM). */
export function readJsonTolerant(filePath) {
    try {
        let text = fs.readFileSync(filePath, 'utf8');
        if (text.charCodeAt(0) === 0xFEFF)
            text = text.slice(1);
        const cfg = JSON.parse(text);
        return cfg && typeof cfg === 'object' ? cfg : null;
    }
    catch { return null; }
}

/** Каталог bin инсталляторной раскладки: `<workRoot>/../bin`. */
export function runtimeBinDir(workRoot) {
    return path.resolve(workRoot, '..', 'bin');
}

/** Путь к обёртке WinSW (`bin/ODANT-WORK.exe`). */
export function wrapperPathOf(workRoot) {
    return path.join(runtimeBinDir(workRoot), `${SERVICE_NAME}.exe`);
}

/** Путь к конфигу службы WinSW (`bin/ODANT-WORK.xml`). */
export function wrapperXmlPathOf(workRoot) {
    return path.join(runtimeBinDir(workRoot), `${SERVICE_NAME}.xml`);
}

/**
 * Прочитать `bin/node.json` → `{ mode, version, nodeExe, nodeDir, env }`.
 * Нет файла (npm/npx) → `{ mode:'system', nodeExe:'node', nodeDir:null, env:{} }` — прежнее поведение.
 * `env.PATH` для private/system-absoluteprepend каталог node (разрешение npm дочерними процессами).
 */
export function resolveNodeRuntime(workRoot, env = process.env) {
    const binDir = runtimeBinDir(workRoot);
    const cfg = readJsonTolerant(path.join(binDir, 'node.json'));
    if (!cfg)
        return { mode: 'system', version: '', nodeExe: 'node', nodeDir: null, env: {} };
    const version = String(cfg.version || '');
    if (cfg.mode === 'private') {
        const nodeDir = path.resolve(binDir, String(cfg.path || ''));
        const nodeExe = path.join(nodeDir, process.platform === 'win32' ? 'node.exe' : 'node');
        return { mode: 'private', version, nodeExe, nodeDir, env: { PATH: nodeDir + path.delimiter + (env.PATH || '') } };
    }
    const p = String(cfg.path || 'node');
    if (p === 'node' || p === 'node.exe')
        return { mode: 'system', version, nodeExe: 'node', nodeDir: null, env: {} };
    const nodeExe = path.resolve(p);
    const nodeDir = path.dirname(nodeExe);
    return { mode: 'system', version, nodeExe, nodeDir, env: { PATH: nodeDir + path.delimiter + (env.PATH || '') } };
}

/** Прочитать `#system/autostart.json` (или null, если автозапуск не настроен инсталлятором). */
export function resolveAutostartConfig(workRoot) {
    return readJsonTolerant(path.join(rootSystemDir(workRoot), 'autostart.json'));
}
