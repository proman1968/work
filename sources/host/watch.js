/**
 * Наблюдение за правками кода на диске (SVN update, редактор): сброс серверных кэшей сборки слоёв,
 * чтобы изменённый class.js / модуль UI отдавался свежим без рестарта.
 * Кэши: $server.merges (сборка ~/x.js по списку слоёв), $file.__ext_scripts__/__type_data__ (типизаторы),
 * элементы дерева (reset → клиенты получают {path}). Рабочие данные пользователей (logs, history,
 * файлы профилей) не наблюдаем; контейнер USERS добавлен в наблюдение только ради кода
 * установленных там пользовательских плагинов и классов.
 */
import fs from 'node:fs';
import path from 'node:path';
import { FS } from '../server/index.js';
import { resetMergeCaches } from '../server/folder.js';
import { markClassesDirty } from '../data/api.js';
import { clearModulesScanCache } from '../server/class/module-status.js';
import { findRootContainersByFlagSync } from '../server/class/scaffold.js';
import { metricsInc, metricsTiming } from './metrics.js';

const ROOTS = ['$server', 'sources', 'oda', 'PLUGINS', 'MODELS', 'PROJECTS', 'NODES'];
const watchRootsNow = () => [...new Set([
    ...ROOTS,
    ...findRootContainersByFlagSync(process.cwd(), 'usersContainer').map(c => c.id),
])];
// DATA/INDEX — данные и производные агрегаты: их каждая запись объекта/проводки пишет в *.json,
// и без этого исключения сброс кэшей поднимался бы на каждую проводку (холодные запросы у всех клиентов).
// Но это только зона внутри метапапки ($тип/DATA, $тип/INDEX): корневой класс /DATA под правило не попадает.
const IGNORE = /(^|[\\/])(node_modules|history|logs|\.RAG|\.git|\.svn|#secret|#system)([\\/]|$)|\.tmp$/;
const ZONE_DATA = /(^|[\\/])\$[^\\/]+[\\/](DATA|INDEX)([\\/]|$)/;
const CODE = /\.(m?js|md|json|css|html)$/i;
const DEBOUNCE_MS = 150;

/** Правка кода/текста слоёв (а не данные, индексы, история, секреты) — стоит сбрасывать кэши. */
export function isCodeChange(rel) {
    if (ZONE_DATA.test(rel))
        return false;
    return !IGNORE.test(rel) && CODE.test(rel);
}

const pending = new Set();
let timer = null;

/** Сбросить кэши слоёв и элементов дерева WORK для изменившегося/удалённого WORK-пути (работает и без DEV/watchCode). */
export async function invalidateWorkCaches(workPath) {
    const srv = globalThis.WORK;
    if (!srv)
        return;
    const norm = '/' + String(workPath || '').replace(/\\/g, '/').split('/').filter(Boolean).join('/');
    const rel = norm.slice(1);
    const classRef = srv?.constructor;
    if (typeof classRef?.invalidateMergeCaches === 'function') {
        if (rel)
            classRef.invalidateMergeCaches([path.resolve(process.cwd(), rel)]);
        else
            classRef.invalidateMergeCaches();
    }
    else {
        for (const key of Object.keys(srv.merges || {})) {
            if (!rel || key.includes(rel) || norm.startsWith('/$server') || norm.startsWith('/PLUGINS') || norm.startsWith('/MODELS') || /class\.js$/i.test(norm))
                delete srv.merges[key];
        }
        if (srv.__merge_pairs__ instanceof Map)
            srv.__merge_pairs__.clear();
    }
    // Версия слоёв плагинов: внешние правки/удаления в /PLUGINS, $project, /USERS
    // должны инвалидировать `_tilde_layers` и кэш `~` без рестарта сервера.
    resetMergeCaches({ files: [] });
    if (norm.startsWith('/' + ROOTS[0])) {
        FS.$file.__ext_scripts__ = Object.create(null);
        FS.$file.__type_data__ = Object.create(null);
    }
    markClassesDirty();
    clearModulesScanCache();
    // Состав точек пользователя (findUserPoints) производен от дерева и прав — сбрасываем кэш вместе с деревом.
    import('../modules/notify/index.js').then(m => m.clearFindUserPointsCache?.()).catch(() => {});
    const segs = norm.split('/').filter(Boolean);
    if (segs[0]) {
        const topItem = await srv.get_item('/' + segs[0]).catch(() => null);
        if (topItem?.DATA?.modelsContainer === true) {
            import('../modules/agent/index.js')
                .then(m => m.invalidateAiAvailabilityCache?.({ clearRuntimeError: true }))
                .catch(() => {});
            srv.constructor?.broadcastAiStatusChanged?.({ path: norm });
        }
    }
    // Сбрасываем сам узел и его ближайших существующих предков (чтобы исчезнувшие/добавленные хендры сразу обновились в дереве)
    for (let i = segs.length; i >= 1 && i >= segs.length - 3; i--) {
        const cand = '/' + segs.slice(0, i).join('/');
        try {
            const it = await srv.get_item(cand);
            if (it && !Array.isArray(it))
                it.reset?.();
        }
        catch { /* узел уже удалён — идём к родителю */ }
    }
}

function flush(srv) {
    const startedAt = Date.now();
    timer = null;
    metricsInc('watchFlushes');
    const files = [...pending];
    pending.clear();
    const abs = new Set(files.map(f => path.resolve(f)));
    const classRef = typeof srv?.invalidateMergeCaches === 'function' ? srv : srv?.constructor;
    let dropped = 0;
    if (typeof classRef?.invalidateMergeCaches === 'function') {
        dropped = classRef.invalidateMergeCaches(files);
    }
    else {
        for (const key of Object.keys(srv.merges || {})) {
            if (key.split(';').some(d => abs.has(path.resolve(d)))) {
                delete srv.merges[key];
                dropped++;
            }
        }
    }
    if (files.some(f => /class\.js$/i.test(f))) {
        if (typeof classRef?.invalidateMergeCaches !== 'function' && srv.__merge_pairs__ instanceof Map)
            srv.__merge_pairs__.clear();
        if (files.some(f => {
            const rel = path.relative(process.cwd(), f).replace(/\\/g, '/');
            return rel === ROOTS[0] || rel.startsWith(ROOTS[0] + '/');
        })) {
            FS.$file.__ext_scripts__ = Object.create(null);
            FS.$file.__type_data__ = Object.create(null);
        }
        markClassesDirty();
        clearModulesScanCache();
        Promise.resolve(globalThis.WORK_AGENT_CORE?.()).then(c => c?.voice?.resetVoiceProbes?.()).catch(() => {});
    }
    const topChanged = new Set(files.map(f => f.split(/[\\/]/)[0]).filter(Boolean));
    let subtreeReset = false;
    for (const topId of topChanged) {
        const topNode = globalThis.WORK?.__items__?.[topId];
        if (topNode?.DATA?.modulesContainer === true)
            clearModulesScanCache();
        if (topNode?.DATA?.modelsContainer === true) {
            import('../modules/agent/index.js')
                .then(m => m.invalidateAiAvailabilityCache?.({ clearRuntimeError: true }))
                .catch(() => {});
            globalThis.WORK?.constructor?.broadcastAiStatusChanged?.({ reason: 'models_watch' });
        }
        // Новые/перемещённые файлы внутри дерева: поверхностный сброс не находит
        // закэшированные до появления файла папки-родители, поэтому сбрасываем
        // поддерево корневого раздела целиком (данные подгрузятся лениво).
        if (ROOTS.includes(topId) && topNode && typeof topNode.resetSubtree === 'function') {
            topNode.resetSubtree();
            subtreeReset = true;
        }
    }
    // resetSubtree() сам сбрасывает merge-кэши; второй вызов на тот же батч лишний.
    if (!subtreeReset)
        resetMergeCaches({ files: [] });
    for (const f of files) {
        const norm = f.replace(/\\/g, '/');
        const p = '/' + norm;
        if (!fs.existsSync(f)) {
            // При удалении целого каталога ($handler, builder/...) шагаем вверх до первого существующего предка
            let cur = path.posix.dirname(norm);
            while (cur && cur !== '.' && !fs.existsSync(cur))
                cur = path.posix.dirname(cur);
            if (cur && cur !== '.' && fs.existsSync(cur)) {
                Promise.resolve(globalThis.WORK?.get_item('/' + cur)).then(item => {
                    if (item && !Array.isArray(item))
                        item.reset?.();
                }).catch(() => {});
            }
            continue;
        }
        Promise.resolve(globalThis.WORK?.get_item(p)).then(item => {
            if (item && !Array.isArray(item))
                item.reset?.();
        }).catch(() => {});
        // Если изменился /X/$type/class.js — сбрасываем также сам узел класса /X
        const clsMatch = p.match(/^(\/.*?)\/\$[^/]+\/class\.js$/i);
        if (clsMatch?.[1] && fs.existsSync(clsMatch[1].slice(1))) {
            Promise.resolve(globalThis.WORK?.get_item(clsMatch[1])).then(clsItem => {
                if (clsItem && !Array.isArray(clsItem))
                    clsItem.reset?.();
            }).catch(() => {});
        }
    }
    // Состав точек пользователя (findUserPoints) производен от дерева и прав — сбрасываем кэш вместе с деревом.
    import('../modules/notify/index.js').then(m => m.clearFindUserPointsCache?.()).catch(() => {});
    metricsTiming('watchFlush', Date.now() - startedAt);
    if (process.env.WORK_WATCH_LOG)
        console.log('[watch]', files.length, 'файл(ов), сборок сброшено:', dropped);
}

/** Запустить наблюдение (корень — cwd сервера). Возвращает функцию остановки. */
export function watchCode($server) {
    const watchers = [];
    for (const root of watchRootsNow()) {
        if (!fs.existsSync(root))
            continue;
        try {
            watchers.push(fs.watch(root, { recursive: true }, (_type, name) => {
                metricsInc('watchEvents');
                if (!name)
                    return;
                const rel = path.join(root, String(name));
                if (!isCodeChange(rel))
                    return;
                pending.add(rel);
                clearTimeout(timer);
                timer = setTimeout(() => flush($server), DEBOUNCE_MS);
            }));
        }
        catch (e) {
            console.warn('[watch]', root, e.message);
        }
    }
    return () => watchers.forEach(w => w.close());
}
