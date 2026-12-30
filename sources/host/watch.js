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
const DEBOUNCE_MAX_MS = 1000;
const DEBOUNCE_BURST_WINDOW_MS = 3000;

/** Правка кода/текста слоёв (а не данные, индексы, история, секреты) — стоит сбрасывать кэши. */
export function isCodeChange(rel) {
    if (ZONE_DATA.test(rel))
        return false;
    return !IGNORE.test(rel) && CODE.test(rel);
}

const pending = new Set();
const pendingStructural = new Set();
let timer = null;
let debounceMs = DEBOUNCE_MS;
let lastFlushAt = 0;
let watchedSrv = null;

/** Поставить WORK-путь в очередь сброса; rename (создание/удаление/перемещение) — структурная правка. */
export function enqueueCodeChange(rel, eventType = 'change') {
    if (!isCodeChange(rel))
        return false;
    pending.add(rel);
    if (eventType === 'rename')
        pendingStructural.add(rel);
    scheduleFlush();
    return true;
}

function scheduleFlush() {
    // Волна правок (SVN update, распаковка, массовый рефакторинг): предыдущий батч был только что —
    // удваиваем паузу до потолка, чтобы не запускать flush на каждые 150 мс.
    if (!timer) {
        debounceMs = lastFlushAt && Date.now() - lastFlushAt < DEBOUNCE_BURST_WINDOW_MS
            ? Math.min(DEBOUNCE_MAX_MS, debounceMs * 2)
            : DEBOUNCE_MS;
    }
    clearTimeout(timer);
    timer = setTimeout(() => flushPending(watchedSrv || globalThis.WORK), debounceMs);
}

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
        if (srv.__merge_pairs__ instanceof Map) {
            const cls = srv.constructor;
            if (typeof cls?.clearMergeCache === 'function')
                cls.clearMergeCache(srv.__merge_pairs__);
            else {
                srv.__merge_pairs__.clear();
                srv.__merge_pairs__.__weights?.clear?.();
                srv.__merge_pairs__.__weight = 0;
            }
        }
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

/** Выполнить накопленный батч правок кода (вызывается по debounce; экспортирован для тестов/интеграций). */
export function flushPending(srv) {
    const startedAt = Date.now();
    if (timer) {
        clearTimeout(timer);
        timer = null;
    }
    lastFlushAt = startedAt;
    const files = [...pending];
    const structuralFiles = [...pendingStructural];
    pending.clear();
    pendingStructural.clear();
    if (!files.length)
        return;
    metricsInc('watchFlushes');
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
        if (typeof classRef?.invalidateMergeCaches !== 'function' && srv.__merge_pairs__ instanceof Map) {
            if (typeof classRef?.clearMergeCache === 'function')
                classRef.clearMergeCache(srv.__merge_pairs__);
            else {
                srv.__merge_pairs__.clear();
                srv.__merge_pairs__.__weights?.clear?.();
                srv.__merge_pairs__.__weight = 0;
            }
        }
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
    // Структурные правки (rename: новый/перемещённый/удалённый файл) требуют глубокого сброса:
    // поверхностный reset() не находит закэшированные до появления файла папки-родители.
    // class.js меняет DATA/методы слоя для потомков (их кэши _methods/свойств) — тоже глубокий сброс.
    // Правка содержимого прочего существующего файла (change) структуру и классы не меняет —
    // достаточно точечного reset() самого элемента (ниже) без обхода поддерева корня.
    const structural = new Set(structuralFiles);
    for (const f of files) {
        if (!fs.existsSync(f) || /(^|[\\/])class\.js$/i.test(f))
            structural.add(f);
    }
    const topStructural = new Set([...structural].map(f => f.split(/[\\/]/)[0]).filter(Boolean));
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
        if (topStructural.has(topId) && ROOTS.includes(topId) && topNode && typeof topNode.resetSubtree === 'function') {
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
    watchedSrv = $server;
    const watchers = [];
    for (const root of watchRootsNow()) {
        if (!fs.existsSync(root))
            continue;
        try {
            watchers.push(fs.watch(root, { recursive: true }, (type, name) => {
                metricsInc('watchEvents');
                if (!name)
                    return;
                enqueueCodeChange(path.join(root, String(name)), type);
            }));
        }
        catch (e) {
            console.warn('[watch]', root, e.message);
        }
    }
    return () => watchers.forEach(w => w.close());
}
