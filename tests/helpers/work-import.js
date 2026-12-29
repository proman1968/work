/**
 * Импорт браузерных модулей WORK в Node-тестах.
 * В браузере пути `/~/lib/...` и `/sources/...` разрешает HTTP-сервер WORK,
 * в Node эти же спецификаторы нужно сопоставить с файлами репозитория.
 */
import module from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = path.resolve(import.meta.dirname, '../..');
const FOLDER_ROOT = path.join(ROOT, '$server', '$folder');
let hooksInstalled = false;

export function installWorkImportHooks() {
    if (hooksInstalled)
        return;
    hooksInstalled = true;
    module.registerHooks({
        resolve(specifier, context, nextResolve) {
            if (specifier.startsWith('/~/')) {
                return {
                    url: pathToFileURL(path.join(FOLDER_ROOT, specifier.slice(3))).href,
                    shortCircuit: true,
                };
            }
            if (specifier.startsWith('/sources/')) {
                return {
                    url: pathToFileURL(path.join(ROOT, specifier.slice(1))).href,
                    shortCircuit: true,
                };
            }
            if (specifier.startsWith('/oda/')) {
                return {
                    url: pathToFileURL(path.join(ROOT, specifier.slice(1))).href,
                    shortCircuit: true,
                };
            }
            // Абсолютные WORK-пути к физическим файлам дерева (браузерные импорты клиентских lib):
            // '/$server/...', '/PLUGINS/...', '/PROJECTS/...' и т.п. → файлы репозитория.
            const TREE_ROOTS = ['/$server/', '/PLUGINS/', '/MODELS/', '/PROJECTS/', '/USERS/', '/ORGANIZATIONS/', '/MODULES/', '/NODES/', '/DATA/'];
            if (TREE_ROOTS.some(p => specifier.startsWith(p))) {
                return {
                    url: pathToFileURL(path.join(ROOT, specifier.slice(1))).href,
                    shortCircuit: true,
                };
            }
            return nextResolve(specifier, context);
        },
    });
}

export async function importWorkModule(relPath) {
    installWorkImportHooks();
    const absPath = path.isAbsolute(relPath) ? relPath : path.resolve(ROOT, relPath);
    return import(pathToFileURL(absPath).href);
}
