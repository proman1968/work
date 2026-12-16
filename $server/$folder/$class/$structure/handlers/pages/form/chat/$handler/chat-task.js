/**
 * Какая карточка ленты — только что созданная задача (чистые функции, тестируются в Node).
 * Раскрывается строго та, что создали: по имени файла .task; пока путь неизвестен — только запись,
 * которой не было в ленте до отправки. Никаких «ближайших по времени».
 */

/** Обещание с предельным временем: повисший запрос не держит отправку вечно (черновик вернётся по ошибке). */
export function withTimeout(promise, ms, message = 'сервер не ответил') {
    let timer;
    return Promise.race([
        Promise.resolve(promise),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message + ' за ' + Math.round(ms / 1000) + ' с')), ms); }),
    ]).finally(() => clearTimeout(timer));
}

/** Имя файла задачи в конце пути: …/2026-10-08/1790000000000.UID.task → «1790000000000.UID.task». */
export function taskKeyOf(path) {
    const m = String(path ?? '').match(/([^/\\]+\.task)$/);
    return m ? m[1] : '';
}

/** День из пути задачи (YYYY-MM-DD) или ''. */
export function taskDayOf(path) {
    return String(path ?? '').match(/\/(\d{4}-\d{2}-\d{2})\/[^/]+\.task$/)?.[1] || '';
}

/**
 * @param {{ id?: string }} file  файл ленты: .logs-заглушка или сам .task
 * @param {object|null} row       содержимое файла (строка журнала)
 * @param {{ key?: string, known?: Set<string>, uid?: string }} want
 *   key — имя файла созданной задачи (если сервер вернул путь); known — id карточек, бывших до отправки;
 *   uid — автор (для случая, когда путь неизвестен)
 */
export function isCreatedTask(file, row, { key = '', known = new Set(), uid = '' } = {}) {
    const id = String(file?.id || '');
    if (!id || known.has(id) || row?.mainContext)
        return false;
    const isTaskFile = id.endsWith('.task');
    const stubKey = taskKeyOf(row?.path);
    if (!isTaskFile && !(row?.ext === 'task' && stubKey))
        return false;
    if (key)
        return (isTaskFile ? id : stubKey) === key;
    return !row?.sender || !uid || row.sender === uid;
}

export const CREATE_TIMEOUT = 20000;
/** Сколько ждём геопозицию при создании задачи: она не должна задерживать отправку. */
export const LOCATION_WAIT = 250;

const sleep = ms => new Promise(r => setTimeout(r, ms));

/** Имя файла задачи из текста запроса (без символов, запрещённых в именах). */
export function taskNameOf(text) {
    return String(text ?? '').replace(/[<>:"/\\|?*\n\r]/g, ' ').replace(/\s+/g, ' ').trim() || 'task';
}

/** Путь из ответа save_file: logFullPath или path (строка или обещание); с ведущим «/». */
export async function pathOfLog(log) {
    let raw = log?.logFullPath;
    if (!raw && log?.path != null)
        raw = typeof log.path?.then === 'function' ? await log.path : log.path;
    raw = typeof raw === 'string' ? raw : '';
    return raw && !raw.startsWith('/') ? '/' + raw : raw;
}

/** Подпись стадии для человека. */
export function stageText(stage, info = {}) {
    switch (stage) {
        case 'uploading': return info.total > 1 ? 'Загружаю вложения ' + (info.done || 0) + '/' + info.total + '…' : 'Загружаю вложение…';
        case 'saving': return 'Создаю задачу…';
        case 'saved':
        case 'starting': return 'Запускаю агента…';
        default: return 'Готовлю задачу…';
    }
}

const NON_CHAT_MODEL_RE = /(flux|sdxl|stable-?diffusion|z-image|embedding|bge-|rerank|whisper|\basr\b|\btts\b|\bstt\b|voice|kokoro|musicgen|wan2|ltx-video)/i;
const NON_CHAT_MODEL_CAPS = ['tts', 'stt', 'asr', 'voice', 'image', 'text-to-image', 'video', 'music', 'embed', 'embedding', 'rerank'];
const NON_CHAT_MODEL_MODALITIES = ['tts', 'stt', 'asr', 'voice', 'audio', 'image', 'video', 'music', 'embed', 'embedding', 'rerank', 'text-to-image'];

/** Является ли узел моделью ИИ, подходящей для чата (не image/audio/embedding/asr/tts). */
export function isChatModel(item) {
    if (!item)
        return false;
    if (item.isAi === false || item.DATA?.isAi === false)
        return false;
    const hasAiSignal = Boolean(
        item.isAi || item.DATA?.isAi
        || item.DATA?.capabilities || item.capabilities
        || item.DATA?.modality || typeof item.modality === 'string'
        || item.DATA?.model || item.model
    );
    if (!hasAiSignal)
        return false;
    const mod = String(item.DATA?.modality ?? (typeof item.modality === 'string' ? item.modality : '') ?? '').toLowerCase();
    if (NON_CHAT_MODEL_MODALITIES.includes(mod))
        return false;
    const name = String(item.id || item.label || item.DATA?.label || item.path || '').toLowerCase();
    if (NON_CHAT_MODEL_RE.test(name))
        return false;
    const caps = item.DATA?.capabilities ?? item.capabilities;
    if (caps && typeof caps.then !== 'function') {
        const list = (Array.isArray(caps) ? caps : String(caps || '').split(/[\s,]+/))
            .map(c => String(c || '').trim().toLowerCase()).filter(Boolean);
        if (list.length) {
            if (list.includes('chat'))
                return true;
            if (list.some(c => NON_CHAT_MODEL_CAPS.includes(c)))
                return false;
        }
    }
    return true;
}

function userAiStorageKey(suffix = 'model') {
    const uid = globalThis.WORK?.uid
        || globalThis.WORK?.USER?.id
        || globalThis.WORK?.credentials?.uid
        || 'default';
    return `work.user.ai:${uid}:${suffix}`;
}

export function normalizeModelPath(modelPath) {
    const s = String(modelPath || '').trim().replace(/\\/g, '/');
    if (!s)
        return '';
    if (/^\/?MODELS(?:\/|$)/i.test(s)) {
        const clean = s.startsWith('/') ? s : '/' + s;
        const modelsBase = ['MODELS'].join('/');
        return '/' + modelsBase + clean.slice('/MODELS'.length);
    }
    return s;
}

export function getUserPreferredModel() {
    const serverModel = normalizeModelPath(
        globalThis.WORK?.userSettings?.aiModel
        || globalThis.WORK?.USER?.DATA?.settings?.aiModel
        || ''
    );
    if (serverModel && !NON_CHAT_MODEL_RE.test(serverModel))
        return serverModel;
    if (typeof localStorage === 'undefined')
        return '';
    try {
        const raw = localStorage.getItem(userAiStorageKey('model'))
            || localStorage.getItem('work.user.ai:default:model')
            || '';
        const val = normalizeModelPath(raw);
        if (val && NON_CHAT_MODEL_RE.test(val))
            return '';
        return val;
    }
    catch {
        return '';
    }
}

export function setUserPreferredModel(modelPath, { syncServer = true } = {}) {
    const clean = normalizeModelPath(modelPath);
    if (!clean || NON_CHAT_MODEL_RE.test(clean))
        return;
    try {
        if (typeof localStorage !== 'undefined') {
            localStorage.setItem(userAiStorageKey('model'), clean);
            localStorage.setItem('work.user.ai:default:model', clean);
        }
        if (typeof BroadcastChannel !== 'undefined')
            new BroadcastChannel('work-user-ai-model').postMessage({ model: clean });
    }
    catch { /* ignore */ }
    if (syncServer && globalThis.WORK?.uid && typeof globalThis.WORK?.saveUserSettings === 'function') {
        if (normalizeModelPath(globalThis.WORK?.userSettings?.aiModel || '') !== clean)
            globalThis.WORK.saveUserSettings({ aiModel: clean }).catch?.(() => {});
    }
}

/**
 * Создание задачи из чата: [вложения параллельно] → сохранение .task → запуск агента.
 * Запуск — явный prompt по пути из ответа (on_save-триггер для этого сохранения отключён): ничего не ждёт
 * событий ленты и триггеров, а геопозиция не задерживает отправку дольше LOCATION_WAIT.
 * Ошибка помечается стадией (`err.stage`), путь уже созданной задачи — `err.path` (повтор — через resume).
 * @param {object} o
 * @param {string} o.text
 * @param {Array} [o.files]
 * @param {object} [o.params] параметры сохранения (получатели и т.п.)
 * @param {{model?: string, effort?: string}} [o.settings]
 * @param {{path: string, attachments: Array}} [o.resume] задача уже создана — только запуск
 * @param {object} o.deps { upload(file)→путь, save({body,name}, params)→log, start(path, payload)→ответ, location?()→{lat,lon}|null, tz?() }
 * @param {(stage: string, info: object) => void} [o.onStage]
 * @param {(...a) => void} [o.debug]
 * @returns {Promise<{path: string, attachments: Array, ms: number}>}
 */
export async function runCreateTask({ text, files = [], params = {}, settings = {}, resume = null, deps, onStage = () => {}, debug = () => {}, timeout = CREATE_TIMEOUT } = {}) {
    const t0 = Date.now();
    let path = resume?.path || '';
    let attachments = resume?.attachments || [];
    const mark = (stage, info = {}) => {
        debug(stage, Date.now() - t0, 'мс');
        onStage(stage, info);
    };
    const fail = (stage, e) => {
        const err = e instanceof Error ? e : new Error(String(e));
        err.stage = stage;
        err.path = path;
        err.attachments = attachments;
        return err;
    };
    if (!path) {
        if (files.length) {
            let done = 0;
            mark('uploading', { done, total: files.length });
            try {
                attachments = await Promise.all(files.map(async file => {
                    const p = await withTimeout(deps.upload(file), timeout, 'Сервер не принял вложение ' + file.name);
                    mark('uploading', { done: ++done, total: files.length });
                    return { path: p.startsWith('/') ? p : '/' + p, name: file.name };
                }));
            }
            catch (e) {
                throw fail('uploading', e);
            }
        }
        mark('saving');
        const name = taskNameOf(text);
        const body = { name, created: Date.now(), items: [] };
        if (settings.model)
            body.model = settings.model;
        if (settings.effort)
            body.effort = settings.effort;
        // Запуск агента — как всегда, триггером on_save задачи (см. ////triggers/on_save).
        const saveParams = { ...params };
        if (attachments.length)
            saveParams.includes = JSON.stringify(attachments.map(a => a.path));
        try {
            const log = await withTimeout(deps.save({ body, name }, saveParams), timeout, 'Сервер не ответил на создание задачи');
            path = await pathOfLog(log);
        }
        catch (e) {
            throw fail('saving', e);
        }
        if (!path)
            throw fail('saving', new Error('сервер не вернул путь созданной задачи'));
        mark('saved', { path });
    }
    return { path, attachments, ms: Date.now() - t0 };
}