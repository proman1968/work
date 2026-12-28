/**
 * Единый источник предпочитаемой чат-модели пользователя.
 *
 * Канон значений — `WORK.userSettings.aiModel` (поле `settings` в личном `class.js`,
 * запись через `WORK.saveUserSettings` → `writeOwnSettings`: нормализация + WS-синхронизация).
 * `localStorage` — только кэш для быстрого старта; прямая запись в LS без сервера запрещена.
 * Чтение эффективного значения: сервер → кэш LS. Пустое значение = «По умолчанию системы».
 *
 * Чистый модуль (без ODA/DOM): используется prompt-bar, consultant и chat-task,
 * тестируется в Node. Дубли логики в потребителях не заводим.
 */

/** Модели не для чата (image/audio/embedding/asr/tts и т.п.) — в выбор чата не попадают. */
export const NON_CHAT_MODEL_RE = /(flux|sdxl|stable-?diffusion|z-image|embedding|bge-|rerank|whisper|\basr\b|\btts\b|\bstt\b|voice|kokoro|musicgen|wan2|ltx-video)/i;

/** Ключ пользовательских настроек модели ИИ (привязан к пользователю, а не к подразделению/точке). */
function userAiStorageKey(suffix = 'model') {
    const uid = globalThis.WORK?.uid
        || globalThis.WORK?.USER?.id
        || globalThis.WORK?.credentials?.uid
        || 'default';
    return `work.user.ai:${uid}:${suffix}`;
}

/** Нормализация пути модели: ведущий «/», канонический регистр корня моделей. */
export function normalizeModelPath(modelPath) {
    const s = String(modelPath || '').trim().replace(/\\/g, '/');
    if (!s)
        return '';
    const noLead = s.replace(/^\//, '');
    const seg = noLead.split('/')[0];
    if (seg.toLowerCase() === 'models')
        return '/' + seg.toUpperCase() + noLead.slice(seg.length);
    return s;
}

/** Эффективная модель пользователя: сначала серверные настройки, затем кэш LS. */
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

/**
 * Запись предпочитаемой модели: кэш LS + BroadcastChannel, затем сервер
 * (`WORK.saveUserSettings({ aiModel })`), если значение изменилось.
 * `syncServer: false` — только кэш (например, при гидрации из серверной синхронизации).
 */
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
            broadcastUserModel(clean);
    }
    catch { /* ignore */ }
    if (syncServer && globalThis.WORK?.uid && typeof globalThis.WORK?.saveUserSettings === 'function') {
        if (normalizeModelPath(globalThis.WORK?.userSettings?.aiModel || '') !== clean)
            globalThis.WORK.saveUserSettings({ aiModel: clean }).catch?.(() => {});
    }
}

/** Сброс кэша LS при очистке модели (пустое значение = «По умолчанию системы»). */
export function clearUserPreferredModelCache() {
    if (typeof localStorage === 'undefined')
        return;
    try {
        localStorage.removeItem(userAiStorageKey('model'));
        localStorage.removeItem('work.user.ai:default:model');
    }
    catch { /* ignore */ }
}

/** Singleton-канал модели: один открытый порт на контекст, а не новый на каждый вызов (утечка портов). */
let modelChannel = null;
export function broadcastUserModel(model) {
    try {
        if (typeof BroadcastChannel === 'undefined')
            return;
        modelChannel ??= new BroadcastChannel('work-user-ai-model');
        modelChannel.postMessage({ model });
    }
    catch { /* ignore */ }
}
